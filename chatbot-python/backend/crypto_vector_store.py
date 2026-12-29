
import threading
from typing import Any

import psycopg
from pgvector import Vector
from pgvector.psycopg import register_vector
from psycopg.types.json import Jsonb
from psycopg_pool import ConnectionPool

from backend.config import (
    POSTGRES_HOST,
    POSTGRES_PORT,
    POSTGRES_DB,
    POSTGRES_USER,
    POSTGRES_PASSWORD,
)


EMBEDDING_DIMENSION = 384

_pool: ConnectionPool | None = None
_pool_lock = threading.Lock()


def _build_conninfo() -> str:
    return (
        f"host={POSTGRES_HOST} "
        f"port={POSTGRES_PORT} "
        f"dbname={POSTGRES_DB} "
        f"user={POSTGRES_USER} "
        f"password={POSTGRES_PASSWORD} "
        f"connect_timeout=10"
    )


def _configure_connection(connection: psycopg.Connection) -> None:
    """Register pgvector types once when a connection is created in the pool."""
    register_vector(connection)


def init_pool(min_size: int = 1, max_size: int = 10) -> ConnectionPool:
    """Initialize the global PostgreSQL connection pool if not already created."""
    global _pool
    if _pool is None:
        with _pool_lock:
            if _pool is None:
                _pool = ConnectionPool(
                    conninfo=_build_conninfo(),
                    min_size=min_size,
                    max_size=max_size,
                    configure=_configure_connection,
                    open=True,
                )
    return _pool


def close_pool() -> None:
    """Close the global PostgreSQL connection pool cleanly."""
    global _pool
    with _pool_lock:
        if _pool is not None:
            _pool.close()
            _pool = None


def get_connection():
    """Borrow a pooled PostgreSQL connection (use as a context manager)."""
    return init_pool().connection()


def check_database_health() -> bool:
    """Verify PostgreSQL connectivity and pgvector availability."""
    try:
        with get_connection() as connection:
            with connection.cursor() as cursor:
                cursor.execute("SELECT 1;")
                cursor.fetchone()
        return True
    except Exception:
        return False


def validate_embedding(embedding: list[float]) -> None:
    """Check that an embedding has the expected dimensions."""
    if len(embedding) != EMBEDDING_DIMENSION:
        raise ValueError(
            f"Expected {EMBEDDING_DIMENSION} embedding dimensions, "
            f"received {len(embedding)}."
        )




def upsert_source(
    title: str,
    source_type: str = "document",
    category: str | None = None,
    source_url: str | None = None,
    file_path: str | None = None,
    last_reviewed: Any = None,
    metadata: dict | None = None,
) -> int:
    """Insert a new source or update an existing source by file path."""

    with get_connection() as connection:
        with connection.cursor() as cursor:

            if file_path:
                cursor.execute(
                    """
                    SELECT id
                    FROM crypto_sources
                    WHERE file_path = %s
                    ORDER BY id
                    LIMIT 1;
                    """,
                    (file_path,),
                )

                existing_source = cursor.fetchone()
            else:
                existing_source = None

            if existing_source:
                source_id = existing_source[0]

                cursor.execute(
                    """
                    UPDATE crypto_sources
                    SET
                        title = %s,
                        source_type = %s,
                        category = %s,
                        source_url = %s,
                        last_reviewed = %s,
                        metadata = %s,
                        updated_at = NOW()
                    WHERE id = %s;
                    """,
                    (
                        title,
                        source_type,
                        category,
                        source_url,
                        last_reviewed,
                        Jsonb(metadata or {}),
                        source_id,
                    ),
                )

            else:
                cursor.execute(
                    """
                    INSERT INTO crypto_sources (
                        title,
                        source_type,
                        category,
                        source_url,
                        file_path,
                        last_reviewed,
                        metadata
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s)
                    RETURNING id;
                    """,
                    (
                        title,
                        source_type,
                        category,
                        source_url,
                        file_path,
                        last_reviewed,
                        Jsonb(metadata or {}),
                    ),
                )

                source_id = cursor.fetchone()[0]

    return source_id

def replace_chunks(
    source_id: int,
    chunks: list[dict],
) -> int:
    """Replace all existing chunks for a source document."""

    # Validate embeddings before changing the database
    for chunk in chunks:
        validate_embedding(chunk["embedding"])

    with get_connection() as connection:
        with connection.cursor() as cursor:

            # Remove previous chunks for this document
            cursor.execute(
                """
                DELETE FROM crypto_chunks
                WHERE source_id = %s;
                """,
                (source_id,),
            )

            # Insert the new chunks
            for chunk in chunks:
                cursor.execute(
                    """
                    INSERT INTO crypto_chunks (
                        source_id,
                        chunk_index,
                        content,
                        embedding,
                        metadata
                    )
                    VALUES (%s, %s, %s, %s, %s);
                    """,
                    (
                        source_id,
                        chunk["chunk_index"],
                        chunk["content"],
                        Vector(chunk["embedding"]),
                        Jsonb(chunk.get("metadata", {})),
                    ),
                )

    return len(chunks)


def search_similar(
    query_embedding: list[float],
    limit: int = 5,
    category: str | None = None,
) -> list[dict]:
    """Find the most relevant knowledge chunks using cosine distance."""

    validate_embedding(query_embedding)

    if limit < 1:
        raise ValueError("Search limit must be at least 1.")

    query_vector = Vector(query_embedding)

    sql = """
        SELECT
            c.id AS chunk_id,
            c.source_id,
            c.chunk_index,
            c.content,
            s.title,
            s.category,
            s.source_type,
            s.source_url,
            1 - (c.embedding <=> %s) AS similarity
        FROM crypto_chunks AS c
        JOIN crypto_sources AS s
            ON c.source_id = s.id
    """

    params = [query_vector]

    if category:
        sql += " WHERE s.category = %s"
        params.append(category)

    sql += """
        ORDER BY c.embedding <=> %s
        LIMIT %s;
    """

    params.extend([query_vector, limit])

    with get_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(sql, params)
            rows = cursor.fetchall()

            columns = [
                description.name
                for description in cursor.description
            ]

    return [
        dict(zip(columns, row))
        for row in rows
    ]


def get_database_stats() -> dict:
    """Return the number of stored sources and chunks."""

    with get_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT COUNT(*) FROM crypto_sources;"
            )
            source_count = cursor.fetchone()[0]

            cursor.execute(
                "SELECT COUNT(*) FROM crypto_chunks;"
            )
            chunk_count = cursor.fetchone()[0]

    return {
        "sources": source_count,
        "chunks": chunk_count,
    }


if __name__ == "__main__":
    print("Cryptocurrency PostgreSQL vector store")

    stats = get_database_stats()

    print(f"Database sources: {stats['sources']}")
    print(f"Database chunks: {stats['chunks']}")

