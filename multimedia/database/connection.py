import os
import psycopg


def get_connection():
    connection = psycopg.connect(
        host=os.getenv("DB_HOST", "127.0.0.1"),
        port=int(os.getenv("DB_PORT", "5433")),
        dbname=os.getenv("DB_NAME", "walklin"),
        user=os.getenv("DB_USER", "walklin_user"),
        password=os.environ["DB_PASSWORD"]
    )

    return connection