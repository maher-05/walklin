from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from types import SimpleNamespace

import numpy as np
import pytest

from app.api import memory
from app.core.auth import PairedClient
from app.memory.store import MemoryOwner, MemorySettings
from app.multimedia.coordinator import MultimediaCoordinator
from app.multimedia.contracts import StoredFrame
from app.multimedia.mock_repository import MockMultimediaRepository
from app.multimedia.runtime import AutomaticAnalysis, MultimediaRuntime, multimedia_runtime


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


def test_bottle_yolo_evidence_confirms_the_matching_historical_frame(monkeypatch: pytest.MonkeyPatch) -> None:
    class Repository:
        def search_multimedia_frames(self, *args, **kwargs):
            return [{
                "frame_id": "39", "session_id": "old-session",
                "captured_at": datetime(2026, 11, 29, 23, 50, 55, tzinfo=timezone.utc),
                "semantic_similarity": 0.279, "ocr_texts": [],
                "object_labels": ["bottle"], "ocr_match": False, "object_match": True,
                "combined_score": 0.278, "verified": True, "status": "confirmed",
                "supporting_ocr_texts": [], "supporting_object_labels": ["bottle"],
                "ocr_evidence": [],
                "object_evidence": [{"label": "bottle", "confidence": 0.553}],
            }]

    original = multimedia_runtime.coordinator
    original_indexer = multimedia_runtime.embedding_indexer
    multimedia_runtime.coordinator = SimpleNamespace(repository=Repository())
    multimedia_runtime.embedding_indexer = None
    monkeypatch.setattr(memory.memory_store, "get_settings", lambda owner_id: MemorySettings(True))
    try:
        async def scenario():
            return await memory._search(OWNER, memory.MemorySearchRequest(query_text="Where did I last see my bottle?"))

        response = asyncio.run(scenario())
    finally:
        multimedia_runtime.coordinator = original
        multimedia_runtime.embedding_indexer = original_indexer

    assert response.status == "confirmed"
    assert response.results[0].frame_id == "39"
    assert response.results[0].object_match is True
    assert response.results[0].yolo_evidence[0]["confidence"] == 0.553


def test_object_question_confirms_matching_yolo_without_ocr(monkeypatch: pytest.MonkeyPatch) -> None:
    class Repository:
        def search_multimedia_frames(self, *args, **kwargs):
            return [{
                "frame_id": "chair-1", "session_id": "old-session",
                "captured_at": datetime(2026, 11, 29, tzinfo=timezone.utc),
                "semantic_similarity": None, "ocr_texts": [], "object_labels": ["chair"],
                "ocr_match": False, "object_match": True, "combined_score": 0.8,
                "verified": True, "status": "confirmed", "supporting_ocr_texts": [],
                "supporting_object_labels": ["chair"], "ocr_evidence": [],
                "object_evidence": [{"label": "chair", "confidence": 0.91}],
            }]

    original = multimedia_runtime.coordinator
    original_indexer = multimedia_runtime.embedding_indexer
    multimedia_runtime.coordinator = SimpleNamespace(repository=Repository())
    multimedia_runtime.embedding_indexer = None
    monkeypatch.setattr(memory.memory_store, "get_settings", lambda owner_id: MemorySettings(True))
    try:
        async def scenario():
            return await memory.ask_memory(
                memory.MemorySearchRequest(query_text="Did I previously see a chair?"), OWNER
            )

        response = asyncio.run(scenario())
    finally:
        multimedia_runtime.coordinator = original
        multimedia_runtime.embedding_indexer = original_indexer

    assert response.status == "confirmed"
    assert "chair" in response.answer


def test_text_only_question_can_confirm_ocr_without_yolo(monkeypatch: pytest.MonkeyPatch) -> None:
    class Repository:
        def search_multimedia_frames(self, *args, **kwargs):
            return [{
                "frame_id": "ocr-1", "session_id": "old-session",
                "captured_at": datetime(2026, 11, 29, tzinfo=timezone.utc),
                "semantic_similarity": None, "ocr_texts": ["OPEN 24 HOURS"], "object_labels": [],
                "ocr_match": True, "object_match": False, "combined_score": 0.9,
                "verified": True, "status": "confirmed", "supporting_ocr_texts": ["OPEN 24 HOURS"],
                "supporting_object_labels": [], "ocr_evidence": [{"text": "OPEN 24 HOURS", "confidence": 0.96}],
                "object_evidence": [],
            }]

    original = multimedia_runtime.coordinator
    original_indexer = multimedia_runtime.embedding_indexer
    multimedia_runtime.coordinator = SimpleNamespace(repository=Repository())
    multimedia_runtime.embedding_indexer = None
    monkeypatch.setattr(memory.memory_store, "get_settings", lambda owner_id: MemorySettings(True))
    try:
        async def scenario():
            return await memory.ask_memory(
                memory.MemorySearchRequest(query_text="What did I read earlier?"), OWNER
            )

        response = asyncio.run(scenario())
    finally:
        multimedia_runtime.coordinator = original
        multimedia_runtime.embedding_indexer = original_indexer

    assert response.status == "confirmed"
    assert "OPEN 24 HOURS" in response.answer


def test_semantically_similar_frame_without_object_or_ocr_evidence_stays_uncertain(monkeypatch: pytest.MonkeyPatch) -> None:
    class Repository:
        def search_multimedia_frames(self, *args, **kwargs):
            return [{
                "frame_id": "29", "session_id": "old-session",
                "captured_at": datetime(2026, 11, 29, 23, 50, tzinfo=timezone.utc),
                "semantic_similarity": 0.293, "ocr_texts": [], "object_labels": [],
                "ocr_match": False, "object_match": False, "combined_score": 0.176,
                "verified": False, "status": "uncertain", "supporting_ocr_texts": [],
                "supporting_object_labels": [], "ocr_evidence": [], "object_evidence": [],
            }]

    original = multimedia_runtime.coordinator
    original_indexer = multimedia_runtime.embedding_indexer
    multimedia_runtime.coordinator = SimpleNamespace(repository=Repository())
    multimedia_runtime.embedding_indexer = None
    monkeypatch.setattr(memory.memory_store, "get_settings", lambda owner_id: MemorySettings(True))
    try:
        async def scenario():
            return await memory._search(OWNER, memory.MemorySearchRequest(query_text="Where did I last see my bottle?"))

        response = asyncio.run(scenario())
    finally:
        multimedia_runtime.coordinator = original
        multimedia_runtime.embedding_indexer = original_indexer

    assert response.status == "uncertain"
    assert response.results[0].verified is False


def test_text_query_requires_spatially_associated_ocr(monkeypatch: pytest.MonkeyPatch) -> None:
    class Repository:
        def search_multimedia_frames(self, *args, **kwargs):
            return [{
                "frame_id": "text-1", "session_id": "old-session",
                "captured_at": datetime(2026, 11, 29, tzinfo=timezone.utc),
                "semantic_similarity": 0.8, "ocr_texts": ["HELLO"],
                "object_labels": ["bin"], "ocr_match": False, "object_match": True,
                "combined_score": 0.4, "verified": True, "status": "confirmed",
                "supporting_ocr_texts": [], "supporting_object_labels": ["bin"],
                "ocr_evidence": [{"text": "HELLO", "confidence": 0.95, "bbox": [12, 12, 18, 18]}],
                "object_evidence": [{"label": "bin", "confidence": 0.9, "bbox": [0, 0, 5, 5]}],
            }]

    original = multimedia_runtime.coordinator
    original_indexer = multimedia_runtime.embedding_indexer
    multimedia_runtime.coordinator = SimpleNamespace(repository=Repository())
    multimedia_runtime.embedding_indexer = None
    monkeypatch.setattr(memory.memory_store, "get_settings", lambda owner_id: MemorySettings(True))
    try:
        async def scenario():
            return await memory.ask_memory(
                memory.MemorySearchRequest(query_text="What was written on the bin?"), OWNER
            )

        response = asyncio.run(scenario())
    finally:
        multimedia_runtime.coordinator = original
        multimedia_runtime.embedding_indexer = original_indexer

    assert response.status == "uncertain"
    assert response.results[0].verified is False
    assert "couldn't reliably read" in response.answer


def test_text_query_uses_only_overlapping_ocr_evidence(monkeypatch: pytest.MonkeyPatch) -> None:
    class Repository:
        def search_multimedia_frames(self, *args, **kwargs):
            return [{
                "frame_id": "text-2", "session_id": "old-session",
                "captured_at": datetime(2026, 11, 29, tzinfo=timezone.utc),
                "semantic_similarity": 0.8, "ocr_texts": ["OPEN"],
                "object_labels": ["bin"], "ocr_match": False, "object_match": True,
                "combined_score": 0.4, "verified": True, "status": "confirmed",
                "supporting_ocr_texts": [], "supporting_object_labels": ["bin"],
                "associated_ocr_texts": ["OPEN"],
                "ocr_evidence": [{"text": "OPEN", "confidence": 0.95, "bbox": [0, 0, 5, 5]}],
                "object_evidence": [{"label": "bin", "confidence": 0.9, "bbox": [0, 0, 8, 8]}],
            }]

    original = multimedia_runtime.coordinator
    original_indexer = multimedia_runtime.embedding_indexer
    multimedia_runtime.coordinator = SimpleNamespace(repository=Repository())
    multimedia_runtime.embedding_indexer = None
    monkeypatch.setattr(memory.memory_store, "get_settings", lambda owner_id: MemorySettings(True))
    try:
        async def scenario():
            return await memory.ask_memory(
                memory.MemorySearchRequest(query_text="What was written on the bin?"), OWNER
            )

        response = asyncio.run(scenario())
    finally:
        multimedia_runtime.coordinator = original
        multimedia_runtime.embedding_indexer = original_indexer

    assert response.status == "confirmed"
    assert response.results[0].associated_ocr_texts == ["OPEN"]
    assert "OPEN" in response.answer


def test_automatic_yolo_evidence_is_retrievable_after_camera_session_ends(monkeypatch: pytest.MonkeyPatch) -> None:
    class Gate:
        def __init__(self, response):
            self.response = response

        async def run(self, *args):
            return self.response

    class HistoricalRepository(MockMultimediaRepository):
        def search_multimedia_frames(self, embedding, query, limit, session_id, start, end, *, owner_id):
            assert owner_id == OWNER.owner_id
            matching = []
            for stored_id, stored in self._by_id.items():
                if session_id and stored.stored.session_id != session_id:
                    continue
                objects = list(self._objects_by_frame.get(stored_id, []))
                labels = [str(item["label"]) for item in objects]
                bottle = "bottle" in query.lower() and "bottle" in labels
                matching.append({
                    "frame_id": stored_id,
                    "session_id": stored.stored.session_id,
                    "captured_at": stored.stored.captured_at,
                    "semantic_similarity": None,
                    "ocr_texts": [],
                    "object_labels": labels,
                    "ocr_match": False,
                    "object_match": bottle,
                    "combined_score": 0.5 if bottle else 0.1,
                    "verified": bottle,
                    "status": "confirmed" if bottle else "uncertain",
                    "supporting_ocr_texts": [],
                    "supporting_object_labels": ["bottle"] if bottle else [],
                    "ocr_evidence": [],
                    "object_evidence": objects,
                })
            return sorted(matching, key=lambda item: item["combined_score"], reverse=True)[:limit]

    async def scenario():
        repository = HistoricalRepository()
        coordinator = MultimediaCoordinator(repository)
        await coordinator.start()
        await coordinator.session_created("camera-session")
        automatic = AutomaticAnalysis(coordinator, cooldown_seconds=0)
        monkeypatch.setattr("app.api.ocr.ocr_flight_gate", Gate({"text": ""}))
        monkeypatch.setattr("app.api.objects.detection_flight_gate", Gate({
            "image_width": 16,
            "image_height": 16,
            "detections": [{"label": "bottle", "confidence": 0.8, "bbox_xyxy": [1, 2, 8, 12]}],
        }))
        monkeypatch.setattr("app.api.sessions.lookup_session", lambda _session_id: SimpleNamespace(language="en"))
        await automatic.start()
        coordinator.set_frame_stored_callback(automatic.submit)
        image = np.zeros((16, 16, 3), dtype=np.uint8)
        image[::2, ::2] = 255
        captured = datetime(2026, 11, 30, 12, 0, tzinfo=timezone.utc)
        assert coordinator.submit_sample("camera-session", captured, image)
        await coordinator.queue.join()
        await automatic.queue.join()
        source = coordinator.get_source_frame("camera-session", captured)
        assert source is not None
        assert repository._objects_by_frame[source.frame_id][0]["label"] == "bottle"
        await coordinator.end_session("camera-session")

        original_coordinator = multimedia_runtime.coordinator
        original_indexer = multimedia_runtime.embedding_indexer
        multimedia_runtime.coordinator = coordinator
        multimedia_runtime.embedding_indexer = None
        monkeypatch.setattr(memory.memory_store, "get_settings", lambda owner_id: MemorySettings(True))
        try:
            answer = await memory._search(OWNER, memory.MemorySearchRequest(query_text="Where did I see my bottle?"))
        finally:
            multimedia_runtime.coordinator = original_coordinator
            multimedia_runtime.embedding_indexer = original_indexer
            await automatic.shutdown()
            await coordinator.shutdown()

        assert answer.status == "confirmed"
        assert answer.results[0].frame_id == source.frame_id
        assert answer.results[0].session_id == "camera-session"
        assert answer.results[0].yolo_evidence[0]["label"] == "bottle"

    asyncio.run(scenario())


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
        return error.value.status_code, error.value.detail["code"]

    assert asyncio.run(scenario()) == (401, "invalid_memory_identity")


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
