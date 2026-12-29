
import psycopg

from backend.config import (
    POSTGRES_HOST,
    POSTGRES_PORT,
    POSTGRES_DB,
    POSTGRES_USER,
    POSTGRES_PASSWORD,
)


def test_postgres_connection():
    connection = None

    try:
        connection = psycopg.connect(
            host=POSTGRES_HOST,
            port=POSTGRES_PORT,
            dbname=POSTGRES_DB,
            user=POSTGRES_USER,
            password=POSTGRES_PASSWORD,
            connect_timeout=10,
        )

        print("PostgreSQL connection successful!")

        with connection.cursor() as cursor:
            cursor.execute("SELECT version();")
            version = cursor.fetchone()[0]
            print(f"PostgreSQL server: {version.split(',')[0]}")

            cursor.execute(
                "SELECT extversion FROM pg_extension WHERE extname = 'vector';"
            )
            result = cursor.fetchone()

            if result:
                print(f"pgvector extension: {result[0]}")
            else:
                print("ERROR: pgvector extension not found.")

    except Exception as error:
        print(f"PostgreSQL connection failed: {error}")

    finally:
        if connection:
            connection.close()
            print("Database connection closed.")


if __name__ == "__main__":
    test_postgres_connection()
