from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException

from app.api import ask, memory
from app.core.auth import PairedClient
from app.memory.store import MemoryOwner

PHONE = PairedClient(
    "phone-a",
    "Samsung",
    "mobile",
    datetime.max.replace(tzinfo=timezone.utc),
)

def mock_session(monkeypatch, device_id="phone-a"):
    monkeypatch.setattr(
        ask,
        "lookup_session",
        lambda _: SimpleNamespace(
            device_id=device_id,
            language="en",
        ),
    )

@pytest.mark.parametrize("question", [
    "What did I see earlier?",
    "Where did I last see my bottle?",
    "Show me the previous scene.",
    "Qu'est-ce que j'ai vu hier ?",
])
def test_historical_routing_precedes_gemini(question):
    assert ask._route(question, False) == "history"
    assert ask._route(question, True) == "history"

def test_historical_question_uses_official_memory_api(monkeypatch):
    mock_session(monkeypatch)

    monkeypatch.setattr(
        memory.memory_store,
        "authenticate",
        lambda owner_id, secret: MemoryOwner(owner_id),
    )

    frame = SimpleNamespace(
        captured_at=datetime(2026, 11, 29, tzinfo=timezone.utc),
        model_dump=lambda mode: {"frame_id": "44"},
    )

    historical_answer = AsyncMock(return_value=SimpleNamespace(
        answer="I found historical evidence.",
        status="confirmed",
        results=[frame],
    ))

    live_answer = AsyncMock()
    gemini_answer = AsyncMock()

    monkeypatch.setattr(ask, "ask_memory", historical_answer)
    monkeypatch.setattr(ask, "answer_question", live_answer)
    monkeypatch.setattr(ask, "visual_question", gemini_answer)

    response = asyncio.run(ask.ask(
        "session-a",
        ask.AskRequest(
            question="What did I see earlier?",
            cloud_consent=True,
        ),
        PHONE,
        "mem_test",
        "phone-held-secret",
    ))

    assert response.capability == "history_search"
    assert response.provider == "local_history"
    assert response.cloud_used is False
    assert response.uncertainty == "confirmed"
    assert response.history_results[0]["frame_id"] == "44"

    historical_answer.assert_awaited_once()
    assert historical_answer.call_args.args[1].owner_id == "mem_test"
    live_answer.assert_not_awaited()
    gemini_answer.assert_not_awaited()


def test_historical_question_forwards_session_language(monkeypatch):
    monkeypatch.setattr(
        ask,
        "lookup_session",
        lambda _: SimpleNamespace(device_id="phone-a", language="fr"),
    )
    monkeypatch.setattr(
        memory.memory_store,
        "authenticate",
        lambda owner_id, secret: MemoryOwner(owner_id),
    )
    frame = SimpleNamespace(
        captured_at=datetime(2026, 11, 29, tzinfo=timezone.utc),
        model_dump=lambda mode: {"frame_id": "44"},
    )
    historical_answer = AsyncMock(return_value=SimpleNamespace(
        answer="Je n'ai pas trouvé de preuve fiable.", status="no_evidence", results=[frame]
    ))
    monkeypatch.setattr(ask, "ask_memory", historical_answer)

    response = asyncio.run(ask.ask(
        "session-a",
        ask.AskRequest(question="Qu'est-ce que j'ai vu avant ?"),
        PHONE,
        "mem_test",
        "phone-held-secret",
    ))

    assert response.language == "fr"
    assert historical_answer.call_args.args[0].language == "fr"

def test_missing_memory_credentials_are_rejected(monkeypatch):
    mock_session(monkeypatch)

    historical_answer = AsyncMock()
    monkeypatch.setattr(ask, "ask_memory", historical_answer)

    async def scenario():
        with pytest.raises(HTTPException) as error:
            await ask.ask(
                "session-a",
                ask.AskRequest(question="What did I see earlier?"),
                PHONE,
                None,
                None,
            )
        assert error.value.status_code == 401
        assert error.value.detail["code"] == "memory_headers_missing"

    asyncio.run(scenario())
    historical_answer.assert_not_awaited()

def test_unrelated_phone_is_rejected(monkeypatch):
    mock_session(monkeypatch, device_id="another-phone")

    historical_answer = AsyncMock()
    monkeypatch.setattr(ask, "ask_memory", historical_answer)

    async def scenario():
        with pytest.raises(HTTPException) as error:
            await ask.ask(
                "session-a",
                ask.AskRequest(question="What did I see earlier?"),
                PHONE,
                "mem_test",
                "phone-held-secret",
            )
        assert error.value.status_code == 403

    asyncio.run(scenario())
    historical_answer.assert_not_awaited()

def test_current_scene_keeps_live_ocr(monkeypatch):
    mock_session(monkeypatch)

    live_answer = AsyncMock(return_value=SimpleNamespace(
        request_id="request-a",
        session_id="session-a",
        answer="Notebook",
        language="en",
        capability="ocr",
        uncertainty="text_found",
        processing_ms=12.0,
        source_frame_captured_at=datetime.now(timezone.utc),
    ))

    historical_answer = AsyncMock()
    gemini_answer = AsyncMock()

    monkeypatch.setattr(ask, "answer_question", live_answer)
    monkeypatch.setattr(ask, "ask_memory", historical_answer)
    monkeypatch.setattr(ask, "visual_question", gemini_answer)

    response = asyncio.run(ask.ask(
        "session-a",
        ask.AskRequest(
            question="Read the text on the table.",
            cloud_consent=False,
        ),
        PHONE,
    ))

    assert response.capability == "ocr"
    assert response.cloud_used is False
    assert response.answer == "Notebook"

    live_answer.assert_awaited_once()
    historical_answer.assert_not_awaited()
    gemini_answer.assert_not_awaited()

def test_only_official_memory_routes_are_registered():
    from app.main import app

    routes = app.openapi()["paths"]

    for path in (
        "/api/v1/memory/identity",
        "/api/v1/memory/settings",
        "/api/v1/memory/search",
        "/api/v1/memory/ask",
    ):
        assert path in routes

    assert not any(
        path.startswith("/api/v1/mobile/history")
        for path in routes
    )
