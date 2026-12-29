from collections import defaultdict, deque
from contextlib import asynccontextmanager
from hashlib import sha256
import hmac
from io import BytesIO
import json
import logging
import re
import threading
import time
import warnings

from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response, StreamingResponse
from PIL import Image, UnidentifiedImageError
from pydantic import BaseModel, Field, ValidationError, field_validator, model_validator

from backend.config import (
    CORS_ORIGINS,
    DEFAULT_TOP_K,
    GUIDE_INGEST_API_KEY,
    LOG_LEVEL,
    RATE_LIMIT_REQUESTS,
    RATE_LIMIT_WINDOW_SECONDS,
)
from backend import visual_guide_repository
from backend.visual_guide_repository import VisualGuideVersionConflict
from backend.visual_guide_matcher import match_visual_guide
from backend.crypto_answer_engine import answer_question, answer_question_stream
from backend.crypto_retriever import get_embedding_model
from backend.crypto_vector_store import check_database_health, close_pool, init_pool
from backend.llm_service import check_llm_health, close_http_client


logging.basicConfig(
    level=getattr(logging, LOG_LEVEL, logging.INFO),
    format="%(asctime)s | %(levelname)s | %(name)s | %(message)s",
)
logger = logging.getLogger("crypto_chatbot.api")
MAX_GUIDE_IMAGE_BYTES = 10 * 1024 * 1024
MAX_GUIDE_IMAGE_PIXELS = 40_000_000


class SlidingWindowRateLimiter:
    """Thread-safe per-IP sliding-window rate limiter."""

    def __init__(self, max_requests: int, window_seconds: int) -> None:
        self.max_requests = max_requests
        self.window_seconds = window_seconds
        self._hits: dict[str, deque[float]] = defaultdict(deque)
        self._lock = threading.Lock()

    def check(self, client_ip: str) -> tuple[bool, int]:
        if self.max_requests <= 0 or self.window_seconds <= 0:
            return True, 0

        now = time.monotonic()
        cutoff = now - self.window_seconds

        with self._lock:
            timestamps = self._hits[client_ip]
            while timestamps and timestamps[0] <= cutoff:
                timestamps.popleft()

            if len(timestamps) >= self.max_requests:
                retry_after = max(1, int(self.window_seconds - (now - timestamps[0])) + 1)
                return False, retry_after

            timestamps.append(now)
            return True, 0

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()


rate_limiter = SlidingWindowRateLimiter(
    max_requests=RATE_LIMIT_REQUESTS,
    window_seconds=RATE_LIMIT_WINDOW_SECONDS,
)


def _get_client_ip(request: Request) -> str:
    forwarded_for = request.headers.get("x-forwarded-for")
    if forwarded_for:
        return forwarded_for.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def enforce_rate_limit(request: Request) -> None:
    client_ip = _get_client_ip(request)
    allowed, retry_after = rate_limiter.check(client_ip)
    if not allowed:
        logger.warning("rate_limit_exceeded | client_ip=%s | retry_after=%ds", client_ip, retry_after)
        raise HTTPException(
            status_code=429,
            detail="Too many requests. Please wait a moment before trying again.",
            headers={"Retry-After": str(retry_after)},
        )


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """Pre-warm database pool and embedding model on startup; close resources on shutdown."""
    logger.info("Starting Cryptocurrency Chatbot API...")
    try:
        init_pool()
        logger.info("PostgreSQL connection pool initialized.")
    except Exception as error:
        logger.warning("Could not initialize PostgreSQL pool at startup: %s", error)

    try:
        get_embedding_model()
        logger.info("Embedding model pre-warmed.")
    except Exception as error:
        logger.warning("Could not pre-warm embedding model at startup: %s", error)

    yield

    close_http_client()
    close_pool()
    logger.info("HTTP client and PostgreSQL connection pool closed.")


app = FastAPI(
    title="Cryptocurrency Knowledge Base Chatbot",
    description="AI chatbot powered by PostgreSQL, pgvector and Ollama",
    version="1.1.0",
    lifespan=lifespan,
)

allow_credentials = "*" not in CORS_ORIGINS
app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_credentials=allow_credentials,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization"],
)


class ChatRequest(BaseModel):
    question: str = Field(
        ...,
        min_length=1,
        max_length=2000,
    )
    top_k: int = Field(default=DEFAULT_TOP_K, ge=1, le=10)
    session_id: str | None = Field(default=None, min_length=1, max_length=128)

    @field_validator("question")
    @classmethod
    def validate_question_not_blank(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("Question cannot be empty or whitespace only.")
        return stripped


class ChatResponse(BaseModel):
    question: str
    answer: str
    sources: list[dict]
    visual_guide: dict | None = None


class VisualGuideStepInput(BaseModel):
    instruction: str = Field(min_length=1, max_length=2000)
    highlight_x: float | None = Field(default=None, ge=0, le=1)
    highlight_y: float | None = Field(default=None, ge=0, le=1)
    highlight_width: float | None = Field(default=None, gt=0, le=1)
    highlight_height: float | None = Field(default=None, gt=0, le=1)

    @field_validator("instruction")
    @classmethod
    def validate_instruction(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("Instruction cannot be blank.")
        return stripped

    @model_validator(mode="after")
    def validate_highlight(self):
        coordinates = (
            self.highlight_x,
            self.highlight_y,
            self.highlight_width,
            self.highlight_height,
        )
        if any(value is None for value in coordinates) and not all(
            value is None for value in coordinates
        ):
            raise ValueError("All highlight coordinates must be supplied together.")
        if (
            self.highlight_x is not None
            and self.highlight_width is not None
            and self.highlight_x + self.highlight_width > 1
        ):
            raise ValueError("Highlight x and width must fit within 0..1.")
        if (
            self.highlight_y is not None
            and self.highlight_height is not None
            and self.highlight_y + self.highlight_height > 1
        ):
            raise ValueError("Highlight y and height must fit within 0..1.")
        return self


def require_guide_ingest_auth(
    supplied_key: str | None = Header(default=None, alias="X-Guide-Ingest-Key"),
) -> None:
    if not GUIDE_INGEST_API_KEY:
        raise HTTPException(
            status_code=503,
            detail="Visual guide ingestion is not configured.",
        )

    if supplied_key is None or not hmac.compare_digest(
        supplied_key.encode("utf-8"),
        GUIDE_INGEST_API_KEY.encode("utf-8"),
    ):
        raise HTTPException(
            status_code=401,
            detail="Invalid or missing guide ingestion credentials.",
        )


def _validate_png(image_data: bytes) -> None:
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(BytesIO(image_data)) as image:
                if image.format != "PNG":
                    raise ValueError("Uploaded image is not a PNG.")
                if image.width * image.height > MAX_GUIDE_IMAGE_PIXELS:
                    raise ValueError("PNG dimensions exceed the supported limit.")
                image.verify()
    except (
        Image.DecompressionBombError,
        Image.DecompressionBombWarning,
        UnidentifiedImageError,
        OSError,
        ValueError,
    ) as error:
        raise HTTPException(
            status_code=422,
            detail="The uploaded file must be a valid PNG image.",
        ) from error


@app.post(
    "/guides/ingest",
    status_code=201,
    dependencies=[Depends(require_guide_ingest_auth)],
)
def ingest_visual_guide(
    guide_id: str = Form(..., min_length=1, max_length=80),
    title: str = Form(..., min_length=1, max_length=200),
    route: str = Form(..., min_length=1, max_length=500),
    version: int = Form(..., gt=0),
    instructions: str = Form(..., max_length=50_000),
    image: UploadFile = File(...),
):
    normalized_guide_id = guide_id.strip()
    normalized_title = title.strip()
    normalized_route = route.strip()
    if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", normalized_guide_id):
        raise HTTPException(
            status_code=422,
            detail="guide_id must be a lowercase, hyphen-separated identifier.",
        )
    if not normalized_title or not normalized_route or any(
        ord(character) < 32 for character in normalized_route
    ):
        raise HTTPException(status_code=422, detail="Invalid guide metadata.")

    filename = image.filename or ""
    if (
        not filename
        or len(filename) > 255
        or "/" in filename
        or "\\" in filename
        or filename in {".", ".."}
        or not filename.lower().endswith(".png")
    ):
        raise HTTPException(
            status_code=422,
            detail="The uploaded filename must be a plain PNG filename.",
        )
    if (image.content_type or "").lower() != "image/png":
        raise HTTPException(
            status_code=422,
            detail="The uploaded image MIME type must be image/png.",
        )

    try:
        raw_steps = json.loads(instructions)
        if not isinstance(raw_steps, list) or not raw_steps:
            raise ValueError("Instructions must be a non-empty JSON array.")
        steps = [
            VisualGuideStepInput.model_validate(step).model_dump()
            for step in raw_steps
        ]
    except (json.JSONDecodeError, ValidationError, ValueError, TypeError) as error:
        raise HTTPException(
            status_code=422,
            detail="instructions must be a non-empty JSON array of valid guide steps.",
        ) from error

    try:
        image_data = image.file.read(MAX_GUIDE_IMAGE_BYTES + 1)
    finally:
        image.file.close()

    if len(image_data) > MAX_GUIDE_IMAGE_BYTES:
        raise HTTPException(
            status_code=413,
            detail="The uploaded PNG exceeds the 10 MiB size limit.",
        )
    if not image_data:
        raise HTTPException(status_code=422, detail="The uploaded PNG is empty.")
    _validate_png(image_data)

    image_sha256 = sha256(image_data).hexdigest()
    try:
        result = visual_guide_repository.save_visual_guide_version(
            guide_id=normalized_guide_id,
            title=normalized_title,
            route=normalized_route,
            version=version,
            filename=filename,
            mime_type="image/png",
            sha256=image_sha256,
            image_data=image_data,
            steps=steps,
        )
    except VisualGuideVersionConflict as error:
        raise HTTPException(status_code=409, detail=str(error)) from error

    return JSONResponse(
        status_code=201 if result["created"] else 200,
        content={
            "guide_id": normalized_guide_id,
            "version": version,
            "version_id": result["version_id"],
            "sha256": image_sha256,
            "status": "created" if result["created"] else "already_exists",
        },
    )


def _visual_guide_for_question(question: str) -> dict | None:
    guide_id = None
    try:
        guide_id = match_visual_guide(question)
        logger.info("visual_guide_match | guide_id=%s", guide_id)
        if guide_id is None:
            return None

        guide = visual_guide_repository.get_visual_guide(guide_id)
        if guide is None:
            logger.warning("visual_guide_not_found | guide_id=%s", guide_id)
            return None
        if guide.get("guide_id") != guide_id:
            logger.error(
                "visual_guide_id_mismatch | requested=%s | returned=%s",
                guide_id,
                guide.get("guide_id"),
            )
            return None
        if guide.get("screenshot") is None:
            logger.warning(
                "visual_guide_active_screenshot_missing | guide_id=%s",
                guide_id,
            )
            return None

        screenshot = guide["screenshot"]
        steps = guide["steps"]
        logger.info(
            "visual_guide_loaded | guide_id=%s | active_version=%s | mime_type=%s",
            guide_id,
            screenshot.get("version"),
            screenshot.get("mime_type"),
        )
        return {
            "guide_id": guide["guide_id"],
            "title": guide["title"],
            "route": guide["route"],
            "screenshot_url": f"/guides/{guide_id}/screenshot",
            "mime_type": screenshot["mime_type"],
            "instructions": [step["instruction"] for step in steps],
            "steps": steps,
        }
    except Exception:
        logger.exception(
            "Visual guide resolution failed for %s; continuing without guide metadata.",
            guide_id,
        )
        return None


@app.get("/guides/{guide_id}/screenshot")
def get_visual_guide_screenshot(guide_id: str):
    screenshot = visual_guide_repository.get_active_screenshot(guide_id)
    if screenshot is None:
        raise HTTPException(status_code=404, detail="Visual guide screenshot not found.")
    return Response(
        content=screenshot["image_data"],
        media_type=screenshot["mime_type"],
    )


@app.get("/")
def home():
    return {"message": "Cryptocurrency Chatbot API is running."}


@app.get("/health")
def health():
    return {
        "status": "healthy",
        "service": "cryptocurrency-chatbot",
    }


@app.get("/ready")
def ready():
    db_ok = check_database_health()
    llm_ok = check_llm_health()
    status_code = 200 if (db_ok and llm_ok) else 503
    return JSONResponse(
        status_code=status_code,
        content={
            "status": "ready" if status_code == 200 else "degraded",
            "database": "up" if db_ok else "down",
            "llm": "up" if llm_ok else "down",
        },
    )


@app.post(
    "/chat",
    response_model=ChatResponse,
    response_model_exclude_unset=True,
    dependencies=[Depends(enforce_rate_limit)],
)
def chat(request: ChatRequest):
    start_time = time.perf_counter()
    try:
        result = answer_question(
            question=request.question,
            top_k=request.top_k,
            session_id=request.session_id,
        )
        visual_guide = _visual_guide_for_question(request.question)
        if visual_guide is not None:
            result["visual_guide"] = visual_guide
        elapsed_ms = round((time.perf_counter() - start_time) * 1000, 1)
        logger.info(
            "chat_completed | duration_ms=%.1f | sources=%d",
            elapsed_ms,
            len(result.get("sources", [])),
        )
        return result
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except Exception as error:
        logger.exception("Chatbot error during /chat: %s", error)
        raise HTTPException(
            status_code=500,
            detail="Unable to generate an answer. Please try again.",
        ) from error


@app.post("/chat/stream", dependencies=[Depends(enforce_rate_limit)])
def chat_stream(request: ChatRequest):
    def event_generator():
        start_time = time.perf_counter()
        try:
            visual_guide = _visual_guide_for_question(request.question)
            if visual_guide is not None:
                yield json.dumps(
                    {"type": "guide", "guide": visual_guide}
                ) + "\n"
            for event in answer_question_stream(
                question=request.question,
                top_k=request.top_k,
                session_id=request.session_id,
            ):
                yield json.dumps(event) + "\n"
            elapsed_ms = round((time.perf_counter() - start_time) * 1000, 1)
            logger.info("chat_stream_completed | duration_ms=%.1f", elapsed_ms)
        except Exception as error:
            logger.exception("Chatbot error during /chat/stream: %s", error)
            yield json.dumps({
                "type": "error",
                "message": "Unable to generate an answer right now. Please try again.",
            }) + "\n"

    return StreamingResponse(
        event_generator(),
        media_type="application/x-ndjson",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        },
    )
