# Cryptocurrency Chatbot - Deployment Guide

## 1. Project Overview

This project is a Retrieval-Augmented Generation (RAG) cryptocurrency
knowledge-base chatbot.

Technologies:
- Python 3.12
- FastAPI
- React and Vite
- PostgreSQL 16 with pgvector
- Ollama with llama3.2:3b
- Sentence Transformers with all-MiniLM-L6-v2

## 2. Prerequisites

Install the following on Ubuntu/Linux:

- Python 3.12
- Node.js 24 and npm
- Docker Engine
- Docker Compose plugin
- Ollama

## 3. Configure Environment

Navigate to the project directory:

    cd cryptocurrency-chatbot-deployment

Create the environment file:

    cp .env.example .env

Edit the environment file:

    nano .env

Change POSTGRES_PASSWORD to a strong private password.

Keep the other paths relative to the project root unless
your deployment requires different locations.

Do not share the actual .env file.

## 4. Install and Start PostgreSQL

Start the PostgreSQL container:

    docker compose up -d postgres

Check its status:

    docker compose ps

Wait until PostgreSQL reports healthy.

## 5. Configure Ollama

Install Ollama if it is not already installed.

Start the Ollama service:

    ollama serve

In another terminal, download the required model:

    ollama pull llama3.2:3b

Verify:

    ollama list

## 6. Set Up Python Backend

Create a virtual environment:

    python3 -m venv venv

Activate it:

    source venv/bin/activate

Upgrade pip:

    python -m pip install --upgrade pip

Install CPU-compatible PyTorch:

    pip install torch --index-url https://download.pytorch.org/whl/cpu

Install project dependencies:

    pip install -r requirements.txt

## 7. Initialize Database

From the project root, run:

    python -m backend.init_database

This creates the required PostgreSQL tables and pgvector indexes.

## 8. Ingest Knowledge Documents

Run:

    python -m backend.ingest_documents

This loads the 25 knowledge documents, generates embeddings
using the bundled all-MiniLM-L6-v2 model, and stores the
document chunks in PostgreSQL.

## 9. Start Backend API

Activate the virtual environment if necessary:

    source venv/bin/activate

Start FastAPI:

    uvicorn backend.api:app --host 127.0.0.1 --port 8000

Check the API:

    http://127.0.0.1:8000/

Check readiness:

    http://127.0.0.1:8000/ready

The readiness endpoint checks PostgreSQL and the selected LLM provider.

### Select an LLM provider

Ollama remains the default. To use Gemini Flash, edit the existing `.env`
file and set:

    LLM_PROVIDER=gemini
    GEMINI_API_KEY=your_google_ai_studio_api_key

Keep the API key private and do not commit `.env`. Restart the Python backend
after changing provider settings. To switch back to Ollama, set
`LLM_PROVIDER=ollama`; the existing `OLLAMA_BASE_URL` and `OLLAMA_MODEL`
settings remain in use.

### Compare streaming response speed

Run this after starting the backend. Use the same question and knowledge base
for each provider. Change `LLM_PROVIDER` in `.env` and restart the backend
between provider runs. The first-token measurement includes retrieval time;
the total is the complete `/chat/stream` request duration.

    python - <<'PY'
    import json
    import time
    import httpx

    payload = {"question": "What is Bitcoin?", "top_k": 4}
    start = time.perf_counter()
    first_token = None

    with httpx.stream(
        "POST",
        "http://127.0.0.1:8000/chat/stream",
        json=payload,
        timeout=None,
    ) as response:
        response.raise_for_status()
        for line in response.iter_lines():
            if not line:
                continue
            event = json.loads(line)
            if event.get("type") == "error":
                raise RuntimeError(event.get("message", "Chat request failed"))
            if event.get("type") == "token" and first_token is None:
                first_token = time.perf_counter()

    end = time.perf_counter()
    if first_token is None:
        raise RuntimeError("The response contained no token events")
    print(f"Time to first token: {(first_token - start) * 1000:.1f} ms")
    print(f"Total response time: {(end - start) * 1000:.1f} ms")
    PY

Run several trials per provider and compare the averages. For fairer
comparisons, perform one warm-up request first and do not change the question,
`top_k`, or knowledge base between measured runs.

## 10. Start Chatbot Frontend

Open another terminal:

    cd cryptocurrency-chatbot-deployment/frontend

Install frontend dependencies:

    npm ci

Configure the API URL:

    cp .env.example .env

The default URL is:

    VITE_API_URL=http://127.0.0.1:8000

Start the frontend:

    npm run dev -- --host 127.0.0.1

Open the local Vite URL displayed in the terminal.

## 11. Production Frontend Build

For a production build:

    cd frontend

    npm ci

    npm run build

The generated production files will be placed in frontend/dist.

Configure VITE_API_URL before building.

## 12. API Endpoints

| Method | Endpoint | Purpose |
|--------|----------|---------|
| GET | / | API status |
| GET | /health | Liveness check |
| GET | /ready | Dependency readiness |
| POST | /chat | Chat response |
| POST | /chat/stream | Streaming response |
| POST | /guides/ingest | Authenticated internal screenshot and guide ingestion |

### Visual guide screenshot storage

The additive migration is
`backend/migrations/001_visual_guides.sql`. It creates the `visual_guides`,
`visual_guide_versions`, and `visual_guide_steps` tables without changing the
existing vector-search tables. The API does not run this migration at startup.
Apply it manually from the project root after PostgreSQL is available:

    docker compose exec -T postgres sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < backend/migrations/001_visual_guides.sql

Set `GUIDE_INGEST_API_KEY` in the backend's server-side `.env` to a strong,
random secret before starting the API. For example, generate one with:

    python -c "import secrets; print(secrets.token_urlsafe(32))"

Keep the value only in the backend environment and trusted server-side
ingestion tooling. Do not put it in `VITE_*` variables, browser code, or a
browser request. The API expects it in the `X-Guide-Ingest-Key` header. If the
setting is absent, ingestion returns `503`; a missing or incorrect key returns
`401`.

The endpoint accepts `multipart/form-data` with these fields:

- `guide_id`: stable lowercase identifier, such as `dashboard`,
  `spot-trading`, or `withdrawal`.
- `title`, `route`, and positive integer `version`.
- `instructions`: a non-empty JSON array. Each step has an `instruction` and
  may include all four normalized `highlight_x`, `highlight_y`,
  `highlight_width`, and `highlight_height` values in the 0..1 range.
- `image`: a PNG upload (maximum 10 MiB). The API verifies PNG contents,
  computes SHA-256, and saves the bytes in PostgreSQL `BYTEA`.

Example request (run only from trusted server-side tooling; the key is read
from the local environment and is not included literally):

    curl --fail-with-body -X POST http://127.0.0.1:8000/guides/ingest \
      -H "X-Guide-Ingest-Key: $GUIDE_INGEST_API_KEY" \
      -F guide_id=dashboard \
      -F title="Dashboard guide" \
      -F route=/dashboard \
      -F version=1 \
      -F 'instructions=[{"instruction":"Open the dashboard","highlight_x":0.1,"highlight_y":0.2,"highlight_width":0.3,"highlight_height":0.2}]' \
      -F "image=@/path/to/dashboard.png;type=image/png"

Retrying an identical guide/version upload is safe and returns
`already_exists`; reusing a version number with different content returns
`409`. Inserting a newer version keeps earlier screenshot bytes and activates
the new version. Chat and streaming response formats are unchanged; these
endpoints include matching guide metadata when an active screenshot is available.

Verify stored versions and binary lengths with PostgreSQL:

    docker compose exec postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT g.guide_id, v.version, v.filename, v.mime_type, v.sha256, octet_length(v.image_data) AS image_bytes, v.is_active FROM visual_guides g JOIN visual_guide_versions v USING (guide_id) ORDER BY g.guide_id, v.version;"'

Compare the stored SHA-256 with the original PNG's `sha256sum` output. Verify
instructions and optional coordinates with:

    docker compose exec postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT g.guide_id, v.version, s.step_order, s.instruction, s.highlight_x, s.highlight_y, s.highlight_width, s.highlight_height FROM visual_guides g JOIN visual_guide_versions v USING (guide_id) JOIN visual_guide_steps s ON s.version_id = v.id ORDER BY g.guide_id, v.version, s.step_order;"'

### Upload selected manifest guides directly to PostgreSQL

From the project root, validate and upload only the registration and login
screenshots (the upload command prompts for the PostgreSQL password):

    python scripts/upload_visual_guides_direct_db.py --dry-run --guide-ids register login
    python scripts/upload_visual_guides_direct_db.py --guide-ids register login

Using `--guide-ids` skips screenshot processing for all other manifest entries.
Without this option, the uploader processes every guide in the manifest.

## 13. Database Verification

Check document count:

    docker exec crypto-postgres psql -U crypto_app -d crypto_chatbot -c "SELECT COUNT(*) FROM crypto_sources;"

Check chunk count:

    docker exec crypto-postgres psql -U crypto_app -d crypto_chatbot -c "SELECT COUNT(*) FROM crypto_chunks;"

Expected initial knowledge-base counts:

- Sources: 25
- Chunks: 604

## 14. Important Deployment Notes

- Do not transfer the original developer .env file.
- Do not transfer the Python virtual environment.
- Do not transfer frontend node_modules.
- Keep Ollama running while using the chatbot.
- Keep PostgreSQL running while using the chatbot.
- Configure CORS_ORIGINS with the actual website origin
  when integrating with the existing website.
- The chatbot should use its own PostgreSQL database and
  credentials, separate from the existing website database.
- Website integration requires configuring the website
  frontend/backend to communicate with the chatbot API.
