"""Image Retrieval Settings, private history and live-assistant routing."""
from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import HTTPException

from app.api import ask, history
from app.core.auth import PairedClient
from app.multimedia.history import HistoryStore
from app.multimedia.runtime import MultimediaRuntime

OWNER = PairedClient(
    "dev-phone", "Samsung", "mobile",
    datetime.max.replace(tzinfo=timezone.utc), history_id="11111111-1111-4111-8111-111111111111",
)
OTHER = PairedClient(
    "dev-other", "Other", "mobile",
    datetime.max.replace(tzinfo=timezone.utc), history_id="22222222-2222-4222-8222-222222222222",
)
DASHBOARD = PairedClient(
    "dash-test", "Dashboard", "dashboard",
    datetime.max.replace(tzinfo=timezone.utc),
)


@pytest.mark.parametrize("question", [
    "Where did I last see my bottle?",
    "What did I see earlier?",
    "Show me the previous scene.",
    "Where was the laptop in my last image?",
    "Do you remember the scene from before?",
    "What was here yesterday?",
    "Qu'est-ce que j'ai vu hier ?",
])
def test_temporal_questions_route_to_history_before_gemini(question):
    assert ask._route(question, cloud_consent=False) == "history"
    assert ask._route(question, cloud_consent=True) == "history"


@pytest.mark.parametrize("question", [
    "What can you see right now?",
    "What objects are ahead?",
    "Read the text on the table.",
])
def test_current_questions_still_use_live_perception(question):
    assert ask._route(question, cloud_consent=False) == "grounded"
    assert ask._route(question, cloud_consent=True) == "visual"


def test_history_search_requires_phone_owner_even_without_assistant_session(monkeypatch):
    async def check():
        with pytest.raises(HTTPException) as error:
            await history.search_history(history.HistorySearchRequest(query_text="bottle"), DASHBOARD)
        assert error.value.status_code == 403
    asyncio.run(check())


def test_settings_are_persistent_database_source_not_env(monkeypatch):
    monkeypatch.setattr(history.multimedia_runtime, "embedding_indexer", Mock())
    enabled_values = {}
    monkeypatch.setattr(history.history_store, "set_enabled", lambda identity, enabled: enabled_values.setdefault(identity, enabled))
    monkeypatch.setattr(history.history_store, "enabled", lambda identity: enabled_values.get(identity, False))
    result = asyncio.run(history.set_history_settings(history.HistorySettingsUpdate(enabled=True), OWNER))
    assert result.enabled is True
    assert result.applies_to == "new_sessions"
    read = asyncio.run(history.history_settings(OWNER))
    assert read.enabled is True
    assert enabled_values[OWNER.history_id] is True


def test_disabled_history_cannot_be_queried(monkeypatch):
    monkeypatch.setattr(history.multimedia_runtime, "coordinator", Mock())
    monkeypatch.setattr(history.history_store, "enabled", lambda _: False)
    called = Mock()
    monkeypatch.setattr(history.history_store, "search", called)
    async def check():
        with pytest.raises(HTTPException) as error:
            await history.search_history(history.HistorySearchRequest(query_text="bottle"), OWNER)
        assert error.value.status_code == 403
        called.assert_not_called()
    asyncio.run(check())


def test_history_search_is_session_free_and_degrades_to_object_evidence(monkeypatch):
    monkeypatch.setattr(history.multimedia_runtime, "coordinator", Mock())
    monkeypatch.setattr(history.multimedia_runtime, "embedding_indexer", SimpleNamespace(
        text_embedding=AsyncMock(side_effect=RuntimeError("OpenCLIP unavailable"))
    ))
    monkeypatch.setattr(history.history_store, "enabled", lambda _: True)
    search = Mock(return_value=[{
        "frame_id": "44", "session_id": "previous-session",
        "captured_at": datetime(2026, 11, 27, tzinfo=timezone.utc),
        "similarity": None, "object_labels": ["bottle"], "ocr_texts": [],
        "verified": True, "status": "confirmed", "combined_score": 0.4,
    }])
    monkeypatch.setattr(history.history_store, "search", search)
    result = asyncio.run(history.search_history(history.HistorySearchRequest(
        query_text="Where did I last see my bottle?", latest_first=True
    ), OWNER))
    assert result.status == "confirmed"
    assert result.results[0].image_path.endswith("/frames/44/image")
    assert search.call_args.args[:3] == (OWNER.history_id, None, "Where did I last see my bottle?")
    assert search.call_args.kwargs["latest_first"] is True


def test_session_indexer_requires_explicit_opt_in():
    runtime = MultimediaRuntime()
    recorder = Mock(return_value=True)
    runtime.embedding_indexer = SimpleNamespace(submit=recorder)
    frame = SimpleNamespace(session_id="session-a")
    assert runtime._submit_history_embedding(frame) is False
    recorder.assert_not_called()
    runtime.allow_history_indexing("session-a")
    assert runtime._submit_history_embedding(frame) is True
    recorder.assert_called_once_with(frame)
    runtime.disallow_history_indexing("session-a")
    assert runtime._submit_history_embedding(frame) is False


def test_history_ask_provides_grounded_timestamp_not_live_camera(monkeypatch):
    from app.api.history import HistoryScene, HistorySearchResponse
    monkeypatch.setattr(ask, "lookup_session", lambda _: SimpleNamespace(
        device_id=OWNER.device_id, language="en"
    ))
    result = HistorySearchResponse(
        status="confirmed", explanation="YOLO evidence",
        results=[HistoryScene(
            frame_id="44", session_id="old", image_path="/api/v1/mobile/history/frames/44/image",
            captured_at=datetime(2026, 11, 27, tzinfo=timezone.utc),
            object_labels=["bottle"], verified=True,
            status="confirmed", combined_score=0.8,
        )],
    )
    search = AsyncMock(return_value=result)
    local = AsyncMock()
    visual = AsyncMock()
    monkeypatch.setattr(ask, "search_history", search)
    monkeypatch.setattr(ask, "answer_question", local)
    monkeypatch.setattr(ask, "visual_question", visual)
    reply = asyncio.run(ask.ask(
        "current", ask.AskRequest(question="Where did I last see my bottle?", cloud_consent=True),
        OWNER,
    ))
    assert reply.provider == "local_history"
    assert reply.cloud_used is False
    assert reply.capability == "history_search"
    assert reply.history_results[0]["frame_id"] == "44"
    assert "bottle" in reply.answer
    local.assert_not_awaited()
    visual.assert_not_awaited()


def test_history_ask_rejects_unrelated_phone_session(monkeypatch):
    monkeypatch.setattr(ask, "lookup_session", lambda _: SimpleNamespace(device_id=OTHER.device_id))
    async def check():
        with pytest.raises(HTTPException) as error:
            await ask.ask("another-session", ask.AskRequest(question="What did I see earlier?"), OWNER)
        assert error.value.status_code == 403
    asyncio.run(check())


def test_explicit_legacy_import_requires_live_phone_ownership(monkeypatch):
    from app.api.sessions import SessionStatus
    monkeypatch.setattr(history.history_store, "enabled", lambda _: True)
    binding = Mock()
    monkeypatch.setattr(history.history_store, "bind_session", binding)
    monkeypatch.setattr(
        "app.api.sessions.lookup_session",
        lambda _: SimpleNamespace(device_id=OWNER.device_id, status=SessionStatus.ENDED),
    )
    result = asyncio.run(
        history.import_known_session(history.HistoryImportRequest(session_id="prior"), OWNER)
    )
    assert result.status == "imported"
    binding.assert_called_once_with("prior", OWNER.history_id)


def test_legacy_import_cannot_claim_another_phones_session(monkeypatch):
    monkeypatch.setattr(
        "app.api.sessions.lookup_session",
        lambda _: SimpleNamespace(device_id=OTHER.device_id)
    )
    binding = Mock()
    monkeypatch.setattr(history.history_store, "bind_session", binding)
    async def check():
        with pytest.raises(HTTPException) as err:
            await history.import_known_session(
                history.HistoryImportRequest(session_id="other-phone"), OWNER
            )
        assert err.value.status_code == 404
        binding.assert_not_called()
    asyncio.run(check())


def test_no_historical_frame_leak_when_toggle_off(monkeypatch):
    monkeypatch.setattr(history.history_store, "enabled", lambda _: False)
    monkeypatch.setattr(history.history_store, "owns_frame", Mock())
    async def check():
        with pytest.raises(HTTPException) as error:
            await history.get_historical_image("44", OWNER)
        assert error.value.status_code == 403
        history.history_store.owns_frame.assert_not_called()
    asyncio.run(check())


def test_historical_image_denies_unowned_frame(monkeypatch):
    monkeypatch.setattr(history.history_store, "enabled", lambda _: True)
    monkeypatch.setattr(history.history_store, "owns_frame", lambda identity, frame_id: False)
    async def check():
        with pytest.raises(HTTPException) as error:
            await history.get_historical_image("44", OWNER)
        assert error.value.status_code == 404
    asyncio.run(check())


def test_history_sql_scoped_by_identity_before_fetch(monkeypatch):
    store = HistoryStore()
    store._schema_ready = True
    queries = []

    class Cursor:
        def __enter__(self): return self
        def __exit__(self, *args): pass
        def execute(self, query, params):
            queries.append((query, params))
        def fetchall(self): return []

    class Conn:
        def __enter__(self): return self
        def __exit__(self, *args): pass
        def cursor(self): return Cursor()

    monkeypatch.setattr(store, "_connection", lambda: Conn())
    assert store.search(OWNER.history_id, None, "bottle") == []
    assert "owner.identity_id=%s" in queries[0][0]
    assert queries[0][1][1] == OWNER.history_id
