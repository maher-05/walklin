"""Cooperative PostgreSQL lock shared by frame writers and retention cleanup.

Every code path that creates a frame reference must follow this protocol.
"""
from contextlib import contextmanager
from .connection import get_connection

# Identical key across all Walklin processes using the same database.
RETENTION_LOCK_KEY = 20261202


@contextmanager
def frame_write_lock():
    """Hold a shared lock across JPEG creation AND the frame DB commit.

    A separate connection is needed because save_session_and_frame() owns its
    own transaction. The lock stays held until this outer context exits.
    """
    connection = get_connection()
    try:
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT pg_advisory_xact_lock_shared(%s)",
                (RETENTION_LOCK_KEY,),
            )
        yield
    finally:
        try:
            connection.rollback()  # Releases the transaction-level lock.
        finally:
            connection.close()
