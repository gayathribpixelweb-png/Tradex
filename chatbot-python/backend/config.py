
import os
from pathlib import Path

from dotenv import load_dotenv

# Project root directory
PROJECT_ROOT = Path(__file__).resolve().parent.parent

# Load environment variables
ENV_FILE = PROJECT_ROOT / ".env"
load_dotenv(ENV_FILE)


def get_required_env(name: str) -> str:
    value = os.getenv(name)
    if not value:
        raise ValueError(f"Missing required environment variable: {name}")
    return value


# LLM provider settings
LLM_PROVIDER = os.getenv("LLM_PROVIDER", "ollama").strip().lower()
if LLM_PROVIDER not in {"ollama", "gemini"}:
    raise ValueError("LLM_PROVIDER must be either 'ollama' or 'gemini'.")

GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "").strip()
GEMINI_MODEL = "gemini-3.5-flash-lite"

# Keep Ollama configuration optional when Gemini is selected.
OLLAMA_BASE_URL = os.getenv(
    "OLLAMA_BASE_URL",
    "http://127.0.0.1:11434",
).rstrip("/")
OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "llama3.2:3b")
if LLM_PROVIDER == "ollama":
    OLLAMA_BASE_URL = get_required_env("OLLAMA_BASE_URL").rstrip("/")
    OLLAMA_MODEL = get_required_env("OLLAMA_MODEL")

# Embedding model settings
EMBEDDING_MODEL_PATH = Path(
    get_required_env("EMBEDDING_MODEL_PATH")
).expanduser()

# Resolve relative model paths from the project root.
if not EMBEDDING_MODEL_PATH.is_absolute():
    EMBEDDING_MODEL_PATH = PROJECT_ROOT / EMBEDDING_MODEL_PATH

EMBEDDING_MODEL_PATH = EMBEDDING_MODEL_PATH.resolve()
# PostgreSQL settings
POSTGRES_HOST = get_required_env("POSTGRES_HOST")
POSTGRES_PORT = int(get_required_env("POSTGRES_PORT"))
POSTGRES_DB = get_required_env("POSTGRES_DB")
POSTGRES_USER = get_required_env("POSTGRES_USER")
POSTGRES_PASSWORD = get_required_env("POSTGRES_PASSWORD")

# Optional: the visual-guide ingestion route stays disabled until configured.
GUIDE_INGEST_API_KEY = os.getenv("GUIDE_INGEST_API_KEY", "")

# ChromaDB settings (temporarily retained during migration)
CHROMA_DB_PATH = PROJECT_ROOT / get_required_env("CHROMA_DB_PATH")
CHROMA_COLLECTION_NAME = get_required_env("CHROMA_COLLECTION_NAME")

# Knowledge document settings
DOCUMENTS_PATH = PROJECT_ROOT / get_required_env("DOCUMENTS_PATH")

# API & Runtime settings (optional with production-safe defaults)
LOG_LEVEL = os.getenv("LOG_LEVEL", "INFO").upper()
CORS_ORIGINS = [
    origin.strip()
    for origin in os.getenv("CORS_ORIGINS", "*").split(",")
    if origin.strip()
]
DEFAULT_TOP_K = int(os.getenv("DEFAULT_TOP_K", "4"))
RATE_LIMIT_REQUESTS = int(os.getenv("RATE_LIMIT_REQUESTS", "30"))
RATE_LIMIT_WINDOW_SECONDS = int(os.getenv("RATE_LIMIT_WINDOW_SECONDS", "60"))

# Prepare project directories
CHROMA_DB_PATH.mkdir(parents=True, exist_ok=True)
DOCUMENTS_PATH.mkdir(parents=True, exist_ok=True)


def validate_config():
    if not ENV_FILE.is_file():
        raise FileNotFoundError(f".env file not found: {ENV_FILE}")

    if not EMBEDDING_MODEL_PATH.is_dir():
        raise FileNotFoundError(
            f"Embedding model directory not found: {EMBEDDING_MODEL_PATH}"
        )

    print("Configuration loaded successfully.")
    print(f"Project directory: {PROJECT_ROOT}")
    print(f"LLM provider: {LLM_PROVIDER}")
    if LLM_PROVIDER == "ollama":
        print(f"Ollama model: {OLLAMA_MODEL}")
    else:
        print(f"Gemini model: {GEMINI_MODEL}")
    print(f"Embedding model: {EMBEDDING_MODEL_PATH}")
    print(f"PostgreSQL host: {POSTGRES_HOST}")
    print(f"PostgreSQL port: {POSTGRES_PORT}")
    print(f"PostgreSQL database: {POSTGRES_DB}")
    print(f"PostgreSQL user: {POSTGRES_USER}")
    print(f"ChromaDB directory: {CHROMA_DB_PATH}")
    print(f"Collection name: {CHROMA_COLLECTION_NAME}")
    print(f"Documents directory: {DOCUMENTS_PATH}")


if __name__ == "__main__":
    validate_config()

