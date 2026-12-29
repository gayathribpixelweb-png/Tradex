from pathlib import Path

from backend.crypto_vector_store import get_connection


def initialize_database():
    schema_file = Path(__file__).resolve().parent / "schema.sql"
    schema_sql = schema_file.read_text(encoding="utf-8")

    with get_connection() as connection:
        with connection.cursor() as cursor:
            cursor.execute(schema_sql)
        connection.commit()

    print("Database schema initialized successfully.")


if __name__ == "__main__":
    initialize_database()
