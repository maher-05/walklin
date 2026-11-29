from __future__ import annotations

import hashlib
import hmac
import importlib
import secrets
from dataclasses import dataclass

from app.multimedia.postgres_repository import load_multimedia_environment


class MemoryStoreUnavailable(RuntimeError):
    """The persistent multimedia database is not available."""


@dataclass(frozen=True)
class MemoryOwner:
    owner_id: str


@dataclass(frozen=True)
class MemorySettings:
    image_retrieval_enabled: bool = False


def _connection():
    load_multimedia_environment()
    try:
        connection_module = importlib.import_module("database.connection")
        return connection_module.get_connection()
    except Exception as exc:
        raise MemoryStoreUnavailable("Persistent memory storage is unavailable") from exc


def _derive(secret: str, salt: bytes) -> bytes:
    return hashlib.pbkdf2_hmac("sha256", secret.encode("utf-8"), salt, 310_000)


def _validate_secret(secret: str) -> None:
    if not isinstance(secret, str) or not 32 <= len(secret) <= 256:
        raise ValueError("memory_secret must contain 32 to 256 characters")


class MemoryStore:
    """Small synchronous adapter used through ``asyncio.to_thread`` by routes."""

    def register(self, secret: str, owner_id: str | None = None) -> MemoryOwner:
        _validate_secret(secret)
        connection = _connection()
        try:
            with connection.cursor() as cursor:
                if owner_id:
                    cursor.execute(
                        "SELECT secret_salt, secret_verifier FROM memory_owners WHERE owner_id = %s",
                        (owner_id,),
                    )
                    row = cursor.fetchone()
                    if row is None:
                        raise ValueError("memory_owner_id was not found")
                    if not hmac.compare_digest(_derive(secret, bytes(row[0])), bytes(row[1])):
                        raise PermissionError("Invalid memory identity secret")
                    result = MemoryOwner(owner_id)
                else:
                    new_owner_id = f"mem_{secrets.token_urlsafe(24)}"
                    salt = secrets.token_bytes(16)
                    cursor.execute(
                        "INSERT INTO memory_owners (owner_id, secret_salt, secret_verifier) VALUES (%s, %s, %s)",
                        (new_owner_id, salt, _derive(secret, salt)),
                    )
                    cursor.execute(
                        "INSERT INTO memory_settings (owner_id, image_retrieval_enabled) VALUES (%s, FALSE) ON CONFLICT DO NOTHING",
                        (new_owner_id,),
                    )
                    result = MemoryOwner(new_owner_id)
            connection.commit()
            return result
        except (PermissionError, ValueError):
            connection.rollback()
            raise
        except Exception as exc:
            connection.rollback()
            raise MemoryStoreUnavailable("Persistent memory storage is unavailable") from exc
        finally:
            connection.close()

    def authenticate(self, owner_id: str, secret: str) -> MemoryOwner:
        _validate_secret(secret)
        connection = _connection()
        try:
            with connection.cursor() as cursor:
                cursor.execute(
                    "SELECT secret_salt, secret_verifier FROM memory_owners WHERE owner_id = %s",
                    (owner_id,),
                )
                row = cursor.fetchone()
            if row is None or not hmac.compare_digest(_derive(secret, bytes(row[0])), bytes(row[1])):
                raise PermissionError("Invalid memory identity credentials")
            return MemoryOwner(owner_id)
        except PermissionError:
            raise
        except Exception as exc:
            raise MemoryStoreUnavailable("Persistent memory storage is unavailable") from exc
        finally:
            connection.close()

    def attach_session(self, session_id: str, owner_id: str) -> None:
        connection = _connection()
        try:
            with connection.cursor() as cursor:
                cursor.execute(
                    "INSERT INTO sessions (session_id, memory_owner_id) VALUES (%s, %s) "
                    "ON CONFLICT (session_id) DO UPDATE SET memory_owner_id = COALESCE(sessions.memory_owner_id, EXCLUDED.memory_owner_id)",
                    (session_id, owner_id),
                )
            connection.commit()
        except Exception as exc:
            connection.rollback()
            raise MemoryStoreUnavailable("Persistent memory storage is unavailable") from exc
        finally:
            connection.close()

    def get_settings(self, owner_id: str) -> MemorySettings:
        connection = _connection()
        try:
            with connection.cursor() as cursor:
                cursor.execute(
                    "SELECT image_retrieval_enabled FROM memory_settings WHERE owner_id = %s",
                    (owner_id,),
                )
                row = cursor.fetchone()
            if row is None:
                return MemorySettings()
            return MemorySettings(bool(row[0]))
        except Exception as exc:
            raise MemoryStoreUnavailable("Persistent memory storage is unavailable") from exc
        finally:
            connection.close()

    def set_settings(self, owner_id: str, enabled: bool) -> MemorySettings:
        connection = _connection()
        try:
            with connection.cursor() as cursor:
                cursor.execute(
                    "INSERT INTO memory_settings (owner_id, image_retrieval_enabled) VALUES (%s, %s) "
                    "ON CONFLICT (owner_id) DO UPDATE SET image_retrieval_enabled = EXCLUDED.image_retrieval_enabled, updated_at = CURRENT_TIMESTAMP",
                    (owner_id, enabled),
                )
            connection.commit()
            return MemorySettings(enabled)
        except Exception as exc:
            connection.rollback()
            raise MemoryStoreUnavailable("Persistent memory storage is unavailable") from exc
        finally:
            connection.close()

    def any_enabled(self) -> bool:
        connection = _connection()
        try:
            with connection.cursor() as cursor:
                cursor.execute(
                    "SELECT EXISTS (SELECT 1 FROM memory_settings WHERE image_retrieval_enabled = TRUE)"
                )
                return bool(cursor.fetchone()[0])
        except Exception as exc:
            raise MemoryStoreUnavailable("Persistent memory storage is unavailable") from exc
        finally:
            connection.close()

    def enabled_owner_ids(self) -> set[str]:
        """Return owners whose persisted setting currently permits indexing."""
        connection = _connection()
        try:
            with connection.cursor() as cursor:
                cursor.execute(
                    "SELECT owner_id FROM memory_settings WHERE image_retrieval_enabled = TRUE"
                )
                return {str(row[0]) for row in cursor.fetchall()}
        except Exception as exc:
            raise MemoryStoreUnavailable("Persistent memory storage is unavailable") from exc
        finally:
            connection.close()


memory_store = MemoryStore()
