
from pathlib import Path

from sentence_transformers import SentenceTransformer

from backend.config import (
    DOCUMENTS_PATH,
    EMBEDDING_MODEL_PATH,
)
from backend.document_loader import load_all_documents
from backend.chunking import split_text
from backend.crypto_vector_store import (
    upsert_source,
    replace_chunks,
    get_database_stats,
)


def ingest_documents():
    print("\n========== DOCUMENT INGESTION ==========")

    # Step 1: Load documents
    print("\nLoading documents...")

    documents = load_all_documents()

    if not documents:
        print("No documents found.")
        print(f"Add PDF, DOCX or TXT files to: {DOCUMENTS_PATH}")
        return

    print(f"Documents found: {len(documents)}")

    # Step 2: Load embedding model once
    print("\nLoading embedding model...")

    model = SentenceTransformer(
        str(EMBEDDING_MODEL_PATH),
        local_files_only=True,
        device="cpu",
    )

    print("Embedding model loaded.")

    # Step 3: Process each document
    for document in documents:
        title = document["source"]
        content = document["content"]
        file_path = document["file_path"]

        print(f"\nProcessing: {title}")

        # Split document into chunks
        text_chunks = split_text(
            content,
            chunk_size=800,
            overlap=150,
        )

        if not text_chunks:
            print("No usable text chunks. Skipping.")
            continue

        print(f"Chunks created: {len(text_chunks)}")

        # Generate embeddings in batches
        embeddings = model.encode(
            text_chunks,
            batch_size=32,
            normalize_embeddings=True,
            show_progress_bar=False,
        )

        # Identify category from the parent folder
        category = Path(file_path).parent.name

        # Save source information
        source_id = upsert_source(
            title=title,
            source_type="document",
            category=category,
            file_path=file_path,
            metadata={
                "filename": title,
                "chunk_count": len(text_chunks),
            },
        )

        # Prepare chunks for PostgreSQL
        chunk_records = []

        for index, (chunk_text, embedding) in enumerate(
            zip(text_chunks, embeddings)
        ):
            chunk_records.append({
                "chunk_index": index,
                "content": chunk_text,
                "embedding": embedding.tolist(),
                "metadata": {
                    "filename": title,
                },
            })

        # Replace existing chunks
        saved_count = replace_chunks(
            source_id=source_id,
            chunks=chunk_records,
        )

        print(f"Source ID: {source_id}")
        print(f"Chunks saved: {saved_count}")

    # Step 4: Display database statistics
    print("\n========== DATABASE STATISTICS ==========")

    stats = get_database_stats()

    print(f"Total sources: {stats['sources']}")
    print(f"Total chunks: {stats['chunks']}")

    print("\nDocument ingestion completed.")


if __name__ == "__main__":
    ingest_documents()