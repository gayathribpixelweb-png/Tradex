
-- Enable pgvector
CREATE EXTENSION IF NOT EXISTS vector;

-- Store original knowledge document information
CREATE TABLE IF NOT EXISTS crypto_sources (
    id BIGSERIAL PRIMARY KEY,
    title TEXT NOT NULL,
    source_type VARCHAR(50) NOT NULL DEFAULT 'document',
    category VARCHAR(100),
    source_url TEXT,
    file_path TEXT,
    last_reviewed DATE,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Store text chunks and their vector embeddings
CREATE TABLE IF NOT EXISTS crypto_chunks (
    id BIGSERIAL PRIMARY KEY,
    source_id BIGINT NOT NULL
        REFERENCES crypto_sources(id)
        ON DELETE CASCADE,
    chunk_index INTEGER NOT NULL,
    content TEXT NOT NULL,
    embedding VECTOR(384) NOT NULL,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    UNIQUE (source_id, chunk_index)
);

-- Index for finding chunks belonging to a source
CREATE INDEX IF NOT EXISTS idx_crypto_chunks_source_id
ON crypto_chunks(source_id);

-- Index for filtering sources by category
CREATE INDEX IF NOT EXISTS idx_crypto_sources_category
ON crypto_sources(category);

-- Vector similarity index using cosine distance
CREATE INDEX IF NOT EXISTS idx_crypto_chunks_embedding
ON crypto_chunks
USING hnsw (embedding vector_cosine_ops);

