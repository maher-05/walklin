"""Durable history recovery and immutable phone-owned session membership."""
from __future__ import annotations

import hashlib
from uuid import UUID

import pytest
from fastapi import HTTPException

from app.multimedia.history import HistoryStore


class MemoryDb:
    def __init__(self):
        self.identities = {}
        self.sessions = {}
        self.bindings = {}
        self.query_log = []
        self.pending = None

    def __enter__(self): return self
    def __exit__(self, *args): pass
    def commit(self): pass
    def cursor(self): return self

    def execute(self, query, params=None):
        self.query_log.append((query, params))
        normalized = " ".join(query.split()).lower()
        if "insert into walklin_history_identities" in normalized:
            identity, digest = params
            self.identities[identity] = {"hash": digest, "enabled": False}
        elif "select recovery_hash" in normalized:
            identity = params[0]
            found = self.identities.get(identity)
            self.pending = (found["hash"],) if found else None
        elif "select retrieval_enabled" in normalized:
            found = self.identities.get(params[0])
            self.pending = (found["enabled"],) if found else None
        elif "update walklin_history_identities" in normalized:
            value, identity = params
            if identity in self.identities:
                self.identities[identity]["enabled"] = value
                self.pending = (value,)
            else:
                self.pending = None
        elif normalized.startswith("insert into sessions"):
            self.sessions[params[0]] = True
        elif "insert into walklin_history_sessions" in normalized:
            sid, identity = params
            self.bindings.setdefault(sid, identity)
        elif "select identity_id from walklin_history_sessions" in normalized:
            identity = self.bindings.get(params[0])
            self.pending = (identity,) if identity else None
        else:
            if params is not None:
                raise AssertionError(f"Unexpected SQL: {normalized[:120]}")

    def fetchone(self):
        return self.pending


def test_recovery_secret_is_never_stored_in_plaintext(monkeypatch):
    db = MemoryDb()
    store = HistoryStore()
    store._schema_ready = True
    monkeypatch.setattr(store, "_connection", lambda: db)
    identity, secret = store.create_or_resume()
    UUID(identity)
    assert secret and len(secret) > 40
    assert secret not in repr(db.identities)
    assert db.identities[identity]["hash"] == hashlib.sha256(secret.encode()).hexdigest()
    resumed, new_secret = store.create_or_resume(identity, secret)
    assert resumed == identity
    assert new_secret is None

    with pytest.raises(HTTPException) as denied:
        store.create_or_resume(identity, "x" * 64)
    assert denied.value.status_code == 403
    with pytest.raises(HTTPException) as incomplete:
        store.create_or_resume(identity, None)
    assert incomplete.value.status_code == 422


def test_persisted_toggle_and_immutable_history_owner(monkeypatch):
    db = MemoryDb()
    store = HistoryStore()
    store._schema_ready = True
    monkeypatch.setattr(store, "_connection", lambda: db)
    first, _ = store.create_or_resume()
    second, _ = store.create_or_resume()
    assert store.enabled(first) is False
    assert store.set_enabled(first, True) is True
    assert store.enabled(first) is True
    assert store.enabled(second) is False
    store.bind_session("session-one", first)
    assert db.sessions["session-one"]
    assert db.bindings["session-one"] == first
    store.bind_session("session-one", first)
    assert db.bindings["session-one"] == first
    with pytest.raises(HTTPException) as denied:
        store.bind_session("session-one", second)
    assert denied.value.status_code == 409
    assert db.bindings["session-one"] == first
