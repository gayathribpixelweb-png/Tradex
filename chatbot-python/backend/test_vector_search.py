
from sentence_transformers import SentenceTransformer

from backend.config import EMBEDDING_MODEL_PATH
from backend.crypto_vector_store import (
    add_source,
    add_chunks,
    search_similar,
    get_connection,
)


def test_vector_search():
    source_id = None

    try:
        # Load the existing local embedding model
        print("Loading embedding model...")

        model = SentenceTransformer(
            str(EMBEDDING_MODEL_PATH),
            local_files_only=True,
            device="cpu",
        )

        # Sample cryptocurrency knowledge
        sample_text = (
            "Bitcoin is a decentralized digital currency. "
            "It operates using blockchain technology, "
            "which records transactions on a distributed ledger. "
            "Bitcoin transactions are verified by network participants "
            "through a consensus mechanism called proof of work."
        )

        # Generate the document embedding
        document_embedding = model.encode(
            sample_text,
            normalize_embeddings=True,
        ).tolist()

        print(f"Embedding dimensions: {len(document_embedding)}")

        # Save a temporary source
        source_id = add_source(
            title="Temporary Bitcoin Test Document",
            source_type="test",
            category="blockchain",
            metadata={"temporary": True},
        )

        # Save the sample text and embedding
        add_chunks(
            source_id,
            [
                {
                    "chunk_index": 0,
                    "content": sample_text,
                    "embedding": document_embedding,
                    "metadata": {"temporary": True},
                }
            ],
        )

        print("Sample document inserted successfully.")

        # Generate an embedding for a related question
        question = "How does Bitcoin work and verify transactions?"

        query_embedding = model.encode(
            question,
            normalize_embeddings=True,
        ).tolist()

        # Search PostgreSQL
        results = search_similar(
            query_embedding=query_embedding,
            limit=3,
            category="blockchain",
        )

        print("\nSearch results:")

        for result in results:
            print(f"Title: {result['title']}")
            print(f"Content: {result['content']}")
            print(f"Similarity: {result['similarity']:.4f}")

        if not any(result["source_id"] == source_id for result in results):
            raise RuntimeError("The temporary test document was not retrieved.")

        print("\nVector insertion and semantic search successful!")

    finally:
        # Remove the temporary test record
        if source_id is not None:
            with get_connection() as connection:
                with connection.cursor() as cursor:
                    cursor.execute(
                        "DELETE FROM crypto_sources WHERE id = %s;",
                        (source_id,),
                    )

            print("Temporary test document removed.")


if __name__ == "__main__":
    test_vector_search()
