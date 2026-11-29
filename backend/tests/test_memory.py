from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest

from app.api import memory
from app.core.auth import PairedClient
from app.memory.store import MemoryOwner, MemorySettings
from app.multimedia.contracts import StoredFrame
from app.multimedia.runtime import MultimediaRuntime, multimedia_runtime


OWNER = MemoryOwner("mem_test")
CLIENT = PairedClient("device-a", "phone", "mobile", datetime.max.replace(tzinfo=timezone.utc))


def test_identity_secret_is_not_returned(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(memory.memory_store, "register", lambda secret, owner_id=None: OWNER)

    async def scenario():
        response = await memory.register_identity(memory.IdentityRequest(memory_secret="x" * 32), CLIENT)
        return response

    response = asyncio.run(scenario())
    assert response.memory_owner_id == "mem_test"
    assert not hasattr(response, "memory_secret")


def test_disabled_memory_rejects_search(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(memory.memory_store, "get_settings", lambda owner_id: MemorySettings(False))

    async def scenario():
        with pytest.raises(memory.HTTPException) as error:
            await memory._search(OWNER, memory.MemorySearchRequest(query_text="laptop"))
        return error.value.status_code

    assert asyncio.run(scenario()) == 403


def test_search_uses_owner_filter_and_supports_camera_off(monkeypatch: pytest.MonkeyPatch) -> None:
    captured: dict[str, object] = {}

    class Repository:
        def search_multimedia_frames(self, *args, **kwargs):
            captured.update(kwargs)
            return [{
                "frame_id": "42", "session_id": "old-session",
                "captured_at": datetime(2026, 1, 1, tzinfo=timezone.utc),
                "semantic_similarity": None, "ocr_texts": ["laptop"],
                "object_labels": [], "ocr_match": True, "object_match": False,
                "combined_score": 0.2, "verified": True, "status": "confirmed",
                "supporting_ocr_texts": ["laptop"], "supporting_object_labels": [],
            }]

    original = multimedia_runtime.coordinator
    original_indexer = multimedia_runtime.embedding_indexer
    multimedia_runtime.coordinator = SimpleNamespace(repository=Repository())
    multimedia_runtime.embedding_indexer = None
    monkeypatch.setattr(memory.memory_store, "get_settings", lambda owner_id: MemorySettings(True))
    try:
        async def scenario():
            return await memory._search(OWNER, memory.MemorySearchRequest(query_text="Where did I see my laptop?"))

        response = asyncio.run(scenario())
    finally:
        multimedia_runtime.coordinator = original
        multimedia_runtime.embedding_indexer = original_indexer
    assert response.status == "confirmed"
    assert captured["owner_id"] == "mem_test"
    assert response.results[0].session_id == "old-session"


def test_enable_setting_requires_runtime_indexing(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(memory.memory_store, "set_settings", lambda owner_id, enabled: MemorySettings(enabled))
    monkeypatch.setattr(multimedia_runtime, "enable_embedding_indexing", lambda: asyncio.sleep(0, result=False))

    async def scenario():
        with pytest.raises(memory.HTTPException) as error:
            await memory.update_settings(memory.MemorySettingsUpdate(image_retrieval_enabled=True), OWNER)
        return error.value.status_code

    assert asyncio.run(scenario()) == 503


def test_toggle_persists_and_disabling_stops_runtime(monkeypatch: pytest.MonkeyPatch) -> None:
    state = {"enabled": False}
    monkeypatch.setattr(memory.memory_store, "set_settings", lambda owner_id, enabled: (state.update(enabled=enabled) or MemorySettings(enabled)))
    monkeypatch.setattr(memory.memory_store, "any_enabled", lambda: False)
    monkeypatch.setattr(multimedia_runtime, "enable_embedding_indexing", lambda: asyncio.sleep(0, result=True))
    disabled = asyncio.run(memory.update_settings(memory.MemorySettingsUpdate(image_retrieval_enabled=True), OWNER))
    assert disabled.image_retrieval_enabled is True
    assert state["enabled"] is True

    stopped = False

    async def disable():
        nonlocal stopped
        stopped = True

    monkeypatch.setattr(multimedia_runtime, "disable_embedding_indexing", disable)
    disabled = asyncio.run(memory.update_settings(memory.MemorySettingsUpdate(image_retrieval_enabled=False), OWNER))
    assert disabled.image_retrieval_enabled is False
    assert stopped is True


def test_disabling_one_owner_keeps_shared_indexer_for_another_owner(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(memory.memory_store, "set_settings", lambda owner_id, enabled: MemorySettings(enabled))
    monkeypatch.setattr(memory.memory_store, "any_enabled", lambda: True)

    async def unexpected_disable() -> None:
        raise AssertionError("shared indexer must remain active for another enabled owner")

    monkeypatch.setattr(multimedia_runtime, "disable_embedding_indexing", unexpected_disable)

    response = asyncio.run(
        memory.update_settings(memory.MemorySettingsUpdate(image_retrieval_enabled=False), OWNER)
    )
    assert response.image_retrieval_enabled is False


def test_empty_search_without_embeddings_is_honest(monkeypatch: pytest.MonkeyPatch) -> None:
    class Repository:
        def search_multimedia_frames(self, *args, **kwargs):
            return []

    original = multimedia_runtime.coordinator
    original_indexer = multimedia_runtime.embedding_indexer
    multimedia_runtime.coordinator = SimpleNamespace(repository=Repository())
    multimedia_runtime.embedding_indexer = None
    monkeypatch.setattr(memory.memory_store, "get_settings", lambda owner_id: MemorySettings(True))
    try:
        async def scenario():
            return await memory._search(OWNER, memory.MemorySearchRequest(query_text="backpack"))

        response = asyncio.run(scenario())
    finally:
        multimedia_runtime.coordinator = original
        multimedia_runtime.embedding_indexer = original_indexer
    assert response.status == "no_evidence"
    assert response.results == []


def test_invalid_memory_secret_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(memory.memory_store, "authenticate", lambda owner_id, secret: (_ for _ in ()).throw(PermissionError()))

    async def scenario():
        with pytest.raises(memory.HTTPException) as error:
            await memory._owner(CLIENT, "mem_test", "x" * 32)
        return error.value.status_code

    assert asyncio.run(scenario()) == 401


def test_runtime_owner_indexing_is_strict_and_generation_safe() -> None:
    runtime = MultimediaRuntime()

    async def create_sessions() -> None:
        await runtime.session_created("session-a", "owner-a")
        await runtime.session_created("session-b", "owner-b")
        await runtime.session_created("legacy-session")

    asyncio.run(create_sessions())
    runtime.set_owner_indexing("owner-a", True)
    runtime.set_owner_indexing("owner-b", False)

    timestamp = datetime(2026, 1, 1, tzinfo=timezone.utc)
    frame_a = StoredFrame("frame-a", "session-a", timestamp, "storage/frames/a.jpg", 16, 16, generation=1)
    frame_b = StoredFrame("frame-b", "session-b", timestamp, "storage/frames/b.jpg", 16, 16, generation=2)
    legacy = StoredFrame("frame-legacy", "legacy-session", timestamp, "storage/frames/l.jpg", 16, 16, generation=3)
    assert runtime.frame_indexing_allowed(frame_a) is True
    assert runtime.frame_indexing_allowed(frame_b) is False
    assert runtime.frame_indexing_allowed(legacy) is False

    runtime.set_owner_indexing("owner-b", True)
    assert runtime.frame_indexing_allowed(frame_b) is True
    runtime.set_owner_indexing("owner-a", False)
    assert runtime.frame_indexing_allowed(frame_a) is False
    assert runtime.frame_indexing_allowed(frame_b) is True

    runtime.set_owner_indexing("owner-b", False)
    assert runtime.frame_indexing_allowed(frame_a) is False
    assert runtime.frame_indexing_allowed(frame_b) is False

    asyncio.run(runtime.session_ended("session-a"))
    runtime.set_owner_indexing("owner-a", True)
    assert runtime.frame_indexing_allowed(frame_a) is True

    # Reusing the same session ID creates a new generation; the old queued
    # frame must not cross into that new session.
    asyncio.run(runtime.session_created("session-a", "owner-a"))
    assert runtime.frame_indexing_allowed(frame_a) is False
