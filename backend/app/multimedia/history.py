"""Phone-owned, opt-in historical image retrieval.

Never search frames by an arbitrary untrusted device name or session ID.
History identity survives server restarts through a phone-held recovery secret
and PostgreSQL mapping. Existing unowned records are NOT automatically claimed.
"""
from __future__ import annotations

import hashlib
import math
import re
import secrets
from datetime import datetime, timezone
from threading import RLock
from uuid import uuid4

from fastapi import HTTPException

from app.multimedia.postgres_repository import load_multimedia_environment

_SCHEMA = """
CREATE TABLE IF NOT EXISTS walklin_history_identities (
    identity_id UUID PRIMARY KEY,
    recovery_hash CHAR(64) NOT NULL,
    retrieval_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS walklin_history_sessions (
    session_id VARCHAR(100) PRIMARY KEY REFERENCES sessions(session_id) ON DELETE CASCADE,
    identity_id UUID NOT NULL REFERENCES walklin_history_identities(identity_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS walklin_history_sessions_owner
ON walklin_history_sessions(identity_id);
"""
_STOP = frozenset({
    "what", "where", "when", "did", "i", "you", "we", "my", "the", "a", "an",
    "see", "saw", "earlier", "before", "last", "time", "find", "was", "were",
    "have", "has", "seen", "remember", "look", "for", "tell", "me", "about",
    "yesterday", "today", "image", "scene", "scenes", "pictures",
    "at", "on", "in", "of", "to", "from", "and", "or", "with",
    "is", "are", "there", "that", "this", "it", "do", "does", "put",
    "left", "lost", "something", "somewhere", "again", "now",
    "je", "tu", "vous", "ai", "vu", "ou", "quand", "dernier", "avant",
    "retrouve", "souviens", "moi", "de", "la", "le", "les", "un", "une",
})


def search_terms(value: str) -> set[str]:
    return set(re.findall(r"\w+", value.casefold())) - _STOP


class HistoryStore:
    def __init__(self) -> None:
        self._lock = RLock()
        self._schema_ready = False

    def _connection(self):
        load_multimedia_environment()
        try:
            from database.connection import get_connection
        except ImportError:
            # The real multimedia adapter loads its package lazily and places
            # multimedia/ on sys.path; never attempt history in mock mode.
            from app.multimedia.postgres_repository import load_postgres_functions
            load_postgres_functions()
            from database.connection import get_connection
        return get_connection()

    def _ensure_schema(self, conn) -> None:
        with self._lock:
            if self._schema_ready:
                return
            with conn.cursor() as cursor:
                # Execute individual DDL statements for psycopg3 compatibility:
                # a prepared query must contain a single SQL command.
                for statement in _SCHEMA.split(";"):
                    if statement.strip():
                        cursor.execute(statement)
            conn.commit()
            self._schema_ready = True

    def create_or_resume(
        self, identity_id: str | None = None, recovery_secret: str | None = None
    ) -> tuple[str, str | None]:
        """Return durable ID and new secret (only on first enrollment).

        A matching pair restores the same identity without revealing its
        secret. Invalid credentials fail closed, never silently reset memory.
        """
        if bool(identity_id) != bool(recovery_secret):
            raise HTTPException(422, "Both history_id and history_secret are required.")
        with self._connection() as conn:
            self._ensure_schema(conn)
            with conn.cursor() as cursor:
                if identity_id is not None:
                    try:
                        from uuid import UUID
                        identity_id = str(UUID(identity_id))
                    except ValueError as exc:
                        raise HTTPException(403, "Invalid history recovery credentials.") from exc
                    cursor.execute(
                        "SELECT recovery_hash FROM walklin_history_identities WHERE identity_id=%s",
                        (identity_id,),
                    )
                    row = cursor.fetchone()
                    if row is None or not secrets.compare_digest(
                        str(row[0]), hashlib.sha256(recovery_secret.encode()).hexdigest()
                    ):
                        raise HTTPException(403, "Invalid history recovery credentials.")
                    return identity_id, None

                identity_id = str(uuid4())
                recovery_secret = secrets.token_urlsafe(48)
                cursor.execute(
                    "INSERT INTO walklin_history_identities(identity_id, recovery_hash) VALUES (%s,%s)",
                    (identity_id, hashlib.sha256(recovery_secret.encode()).hexdigest()),
                )
            conn.commit()
            return identity_id, recovery_secret

    def enabled(self, identity_id: str) -> bool:
        with self._connection() as conn:
            self._ensure_schema(conn)
            with conn.cursor() as cursor:
                cursor.execute(
                    "SELECT retrieval_enabled FROM walklin_history_identities WHERE identity_id=%s",
                    (identity_id,),
                )
                row = cursor.fetchone()
                if row is None:
                    raise HTTPException(404, "History identity unavailable.")
                return bool(row[0])

    def set_enabled(self, identity_id: str, enabled: bool) -> bool:
        with self._connection() as conn:
            self._ensure_schema(conn)
            with conn.cursor() as cursor:
                cursor.execute(
                    "UPDATE walklin_history_identities SET retrieval_enabled=%s WHERE identity_id=%s RETURNING retrieval_enabled",
                    (enabled, identity_id),
                )
                row = cursor.fetchone()
                if row is None:
                    raise HTTPException(404, "History identity unavailable.")
            conn.commit()
            return bool(row[0])

    def bind_session(self, session_id: str, identity_id: str) -> None:
        """Bind only a session created by this authenticated phone.

        Must be called server-side at session creation, never from an
        endpoint accepting arbitrary session IDs.
        """
        with self._connection() as conn:
            self._ensure_schema(conn)
            with conn.cursor() as cursor:
                # The multimedia coordinator only inserts 'sessions' when
                # the FIRST frame is persisted. Create the parent row now,
                # otherwise the owner foreign key would reject this mapping.
                cursor.execute(
                    "INSERT INTO sessions(session_id) VALUES (%s) ON CONFLICT (session_id) DO NOTHING",
                    (session_id,),
                )
                cursor.execute(
                    "INSERT INTO walklin_history_sessions(session_id,identity_id) VALUES (%s,%s) ON CONFLICT (session_id) DO NOTHING",
                    (session_id, identity_id),
                )
                cursor.execute(
                    "SELECT identity_id FROM walklin_history_sessions WHERE session_id=%s",
                    (session_id,),
                )
                bound = cursor.fetchone()
                if bound is None or str(bound[0]) != str(identity_id):
                    raise HTTPException(409, "Session is already assigned to another history identity.")
            conn.commit()

    def owns_frame(self, identity_id: str, frame_id: str) -> bool:
        """Authorization is checked in PostgreSQL before loading any image."""
        if not frame_id.isdigit():
            return False
        with self._connection() as conn:
            self._ensure_schema(conn)
            with conn.cursor() as cursor:
                cursor.execute(
                    """
                    SELECT 1
                    FROM walklin_history_sessions h
                    JOIN frames f ON f.session_id=h.session_id
                    WHERE h.identity_id=%s AND f.frame_id=%s
                    LIMIT 1
                    """,
                    (identity_id, int(frame_id)),
                )
                return cursor.fetchone() is not None

    def search(
        self, identity_id: str, embedding: list[float] | None, query: str, limit: int = 3,
        *, latest_first: bool = False
    ) -> list[dict]:
        if embedding is not None and (
            len(embedding) != 512 or any(
                not isinstance(v, (int, float)) or isinstance(v, bool)
                or not math.isfinite(v) for v in embedding
            )
        ):
            raise ValueError("Invalid query embedding.")
        if not 1 <= limit <= 10:
            raise ValueError("Invalid search limit.")
        vector = (
            "[" + ",".join(str(float(v)) for v in embedding) + "]"
            if embedding is not None else None
        )
        with self._connection() as conn:
            self._ensure_schema(conn)
            with conn.cursor() as cursor:
                # Enforce owner scope in SQL, before any result is returned.
                # No unscoped query is permitted, including when embeddings
                # are missing and matching OCR/YOLO labels are used.
                cursor.execute(
                    """
                    SELECT f.frame_id, f.session_id, f.captured_at,
                           1 - (e.embedding <=> %s::vector) AS similarity,
                           COALESCE(obj.labels, ARRAY[]::text[]) AS labels,
                           COALESCE(ocr.texts, ARRAY[]::text[]) AS texts
                    FROM walklin_history_sessions owner
                    JOIN frames f ON f.session_id=owner.session_id
                    LEFT JOIN frame_embeddings e
                      ON e.frame_id=f.frame_id AND e.embedding_type='openclip'
                    LEFT JOIN LATERAL (
                      SELECT array_agg(DISTINCT label)::text[] AS labels
                      FROM frame_objects WHERE frame_id=f.frame_id
                    ) obj ON TRUE
                    LEFT JOIN LATERAL (
                      SELECT array_agg(DISTINCT recognized_text)::text[] AS texts
                      FROM frame_ocr WHERE frame_id=f.frame_id
                    ) ocr ON TRUE
                    WHERE owner.identity_id=%s
                      AND f.captured_at IS NOT NULL
                      AND (e.embedding IS NOT NULL
                           OR COALESCE(array_length(obj.labels,1),0)>0
                           OR COALESCE(array_length(ocr.texts,1),0)>0)
                    ORDER BY f.captured_at DESC
                    LIMIT 500
                    """,
                    (vector, identity_id),
                )
                rows = cursor.fetchall()
        terms = search_terms(query)
        candidates = []
        for frame_id, session_id, at, similarity, labels, texts in rows:
            label_match = any(terms & set(re.findall(r"\w+", label.casefold())) for label in labels)
            text_match = any(terms & set(re.findall(r"\w+", text.casefold())) for text in texts)
            sim = float(similarity) if similarity is not None and math.isfinite(float(similarity)) else None
            # Semantic similarity alone is a candidate, not verified evidence.
            if not (label_match or text_match or (sim is not None and sim >= 0.25)):
                continue
            verified = bool(label_match or text_match)
            score = max(0.0, min(1.0, sim or 0.0)) * 0.6 + (0.4 if verified else 0.0)
            candidates.append({
                "frame_id": str(frame_id), "session_id": str(session_id),
                "captured_at": at, "similarity": sim, "object_labels": list(labels),
                "ocr_texts": list(texts), "verified": verified,
                "status": "confirmed" if verified else "uncertain",
                "combined_score": round(score, 4),
            })
        if latest_first:
            # Last seen: only claim an actual detection/text match; semantic
            # candidates do not prove an object was there.
            candidates = [item for item in candidates if item["verified"]]
            candidates.sort(key=lambda item: item["captured_at"], reverse=True)
        else:
            # Prefer independently verified evidence over semantic-only guesses.
            candidates.sort(key=lambda item: (item["verified"], item["combined_score"]), reverse=True)
        return candidates[:limit]


history_store = HistoryStore()
