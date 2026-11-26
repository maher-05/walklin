from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock

from fastapi import HTTPException

from app.api import ask
from app.core.auth import PairedClient
from app.main import app


OWNER = PairedClient("device-a", "phone", "mobile", datetime.max.replace(tzinfo=timezone.utc))


def result(**values: object) -> SimpleNamespace:
    defaults = {
        "request_id": "request-1",
        "session_id": "session-1",
        "source_frame_captured_at": datetime(2026, 1, 1, tzinfo=timezone.utc),
        "answer": "answer",
        "language": "fr",
        "capability": "object_detection",
        "uncertainty": "detections",
        "processing_ms": 12.5,
        "provider": "local_yolo",
        "cloud_used": False,
    }
    defaults.update(values)
    return SimpleNamespace(**defaults)


def invoke(request: ask.AskRequest):
    async def scenario():
        return await ask.ask("session-1", request, OWNER)

    return asyncio.run(scenario())


def test_object_question_uses_existing_grounded_handler(monkeypatch) -> None:
    grounded = AsyncMock(return_value=result(language="en"))
    monkeypatch.setattr(ask, "answer_question", grounded)
    response = invoke(ask.AskRequest(question="What objects do you see?"))
    grounded.assert_awaited_once()
    assert response.capability == "object_detection"
    assert response.provider == "local_yolo"
    assert response.cloud_used is False
    assert response.question == "What objects do you see?"


def test_read_text_routes_to_local_ocr(monkeypatch) -> None:
    grounded = AsyncMock(return_value=result(capability="ocr", provider="local_ocr", language="fr"))
    monkeypatch.setattr(ask, "answer_question", grounded)
    response = invoke(ask.AskRequest(question="Lisez le texte"))
    assert response.capability == "ocr"
    assert response.provider == "local_ocr"
    assert response.language == "fr"


def test_scene_question_forwards_explicit_cloud_consent(monkeypatch) -> None:
    visual = AsyncMock(return_value=result(
        capability="visual_question", provider="gemini", cloud_used=True, language="en"
    ))
    monkeypatch.setattr(ask, "visual_question", visual)
    response = invoke(ask.AskRequest(question="Describe the scene", cloud_consent=True))
    request = visual.await_args.args[1]
    assert request.cloud_consent is True
    assert response.capability == "visual_question"
    assert response.provider == "gemini"
    assert response.cloud_used is True


def test_cloud_denied_scene_uses_existing_local_fallback(monkeypatch) -> None:
    visual = AsyncMock(return_value=result(
        capability="local_fallback", provider="local_fallback", cloud_used=False,
        answer="This question is outside the current local perception capabilities.",
        uncertainty="not_available",
    ))
    monkeypatch.setattr(ask, "visual_question", visual)
    response = invoke(ask.AskRequest(question="What is happening around me?", cloud_consent=False))
    request = visual.await_args.args[1]
    assert request.cloud_consent is False
    assert response.capability == "local_fallback"
    assert response.cloud_used is False
    assert response.uncertainty == "not_available"


def test_handler_authorization_and_worker_errors_are_preserved(monkeypatch) -> None:
    grounded = AsyncMock(side_effect=HTTPException(403, "Only the owning mobile device can ask questions"))
    monkeypatch.setattr(ask, "answer_question", grounded)
    try:
        invoke(ask.AskRequest(question="Is there a laptop?"))
    except HTTPException as error:
        assert error.status_code == 403
    else:
        raise AssertionError("authorization error was swallowed")


def test_routing_does_not_start_inference_until_called() -> None:
    assert ask._route("What objects do you see?") == "grounded"
    assert ask._route("Can you read the text?") == "grounded"
    assert ask._route("Describe the scene") == "visual"
    assert ask._route("Que voyez-vous ?") == "grounded"


def test_unified_route_is_published_in_openapi() -> None:
    assert "/api/v1/sessions/{session_id}/ask" in app.openapi()["paths"]
