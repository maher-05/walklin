from __future__ import annotations

import asyncio
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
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


def test_cloud_denied_scene_uses_yolo_object_summary(monkeypatch) -> None:
    """An open-ended scene query is locally grounded, not rejected for wording."""
    grounded = AsyncMock(return_value=result(
        capability="object_detection", provider="local_yolo", cloud_used=False,
        answer="I can detect: laptop.", uncertainty="detections",
    ))
    visual = AsyncMock()
    monkeypatch.setattr(ask, "answer_question", grounded)
    monkeypatch.setattr(ask, "visual_question", visual)
    response = invoke(ask.AskRequest(question="What is happening around me?", cloud_consent=False))
    grounded.assert_awaited_once()
    visual.assert_not_awaited()
    assert response.capability == "object_detection"
    assert response.provider == "local_yolo"
    assert response.cloud_used is False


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
    assert ask._route("Describe the scene") == "grounded"
    assert ask._route("Describe the scene", cloud_consent=True) == "visual"
    assert ask._route("What objects do you see?", cloud_consent=True) == "visual"
    assert ask._route("Read the text in front of me") == "grounded"
    assert ask._route("Que voyez-vous ?") == "grounded"


@pytest.mark.parametrize(
    "question",
    [
        "What was written on the garbage bin?",
        "What did was written on the garbage bin?",
        "What did the sign say earlier?",
        "What was the number on that bus?",
        "What did I read a few minutes ago?",
        "Qu'est-ce qui était écrit sur le panneau ?",
        "Qu'est-ce que j'ai vu avant ?",
    ],
)
def test_past_content_questions_use_historical_memory(question: str) -> None:
    assert ask._is_historical(question) is True
    assert ask._route(question, cloud_consent=False) == "history"
    assert ask._route(question, cloud_consent=True) == "history"


def test_present_content_question_stays_live() -> None:
    question = "What is written on the bin now?"
    assert ask._is_historical(question) is False
    assert ask._route(question, cloud_consent=False) == "grounded"
    assert ask._route(question, cloud_consent=True) == "visual"


def test_explicit_route_mode_overrides_automatic_classification() -> None:
    historical = "What objects do you see?"
    live = "What was written on the sign earlier?"
    assert ask._route(historical, route="history") == "history"
    assert ask._route(live, route="live") == "grounded"
    assert ask._route(live, cloud_consent=True, route="live") == "visual"


def test_unified_route_is_published_in_openapi() -> None:
    assert "/api/v1/sessions/{session_id}/ask" in app.openapi()["paths"]


def test_consented_object_question_tries_gemini_instead_of_short_circuiting_to_yolo(monkeypatch) -> None:
    visual = AsyncMock(return_value=result(provider="gemini", cloud_used=True, language="en"))
    grounded = AsyncMock()
    monkeypatch.setattr(ask, "visual_question", visual)
    monkeypatch.setattr(ask, "answer_question", grounded)
    response = invoke(ask.AskRequest(question="What objects do you see?", cloud_consent=True))
    visual.assert_awaited_once()
    grounded.assert_not_awaited()
    assert visual.await_args.args[1].cloud_consent is True
    assert response.provider == "gemini"
    assert response.cloud_used is True
    assert response.capability == "visual_question"


def test_consented_ocr_question_can_fallback_to_local_ocr(monkeypatch) -> None:
    visual = AsyncMock(return_value=result(provider="local_ocr", cloud_used=False, capability="ocr"))
    monkeypatch.setattr(ask, "visual_question", visual)
    response = invoke(ask.AskRequest(question="Read the text in front of me", cloud_consent=True))
    assert visual.await_args.args[1].cloud_consent is True
    assert response.capability == "ocr"
    assert response.provider == "local_ocr"
    assert response.cloud_used is False


def test_consented_presence_question_can_fallback_to_yolo(monkeypatch) -> None:
    visual = AsyncMock(return_value=result(provider="local_yolo", cloud_used=False))
    monkeypatch.setattr(ask, "visual_question", visual)
    response = invoke(ask.AskRequest(question="Is there a bottle?", cloud_consent=True))
    assert response.capability == "object_detection"
    assert response.cloud_used is False


def test_unconsented_text_in_scene_uses_ocr_even_with_scene_phrase(monkeypatch) -> None:
    grounded = AsyncMock(return_value=result(provider="local_ocr", capability="ocr", cloud_used=False))
    visual = AsyncMock()
    monkeypatch.setattr(ask, "answer_question", grounded)
    monkeypatch.setattr(ask, "visual_question", visual)
    response = invoke(ask.AskRequest(question="Read the text in front of me", cloud_consent=False))
    grounded.assert_awaited_once()
    visual.assert_not_awaited()
    assert response.capability == "ocr"


# Spoken-question regression coverage: Whisper often returns a natural phrase
# rather than the exact typed "What objects do you see?" wording.
@pytest.mark.parametrize(
    ("transcript", "expected_intent"),
    [
        ("What can you see?", "objects"),
        ("What can you see in front of me now?", "objects"),
        ("What do you see in front of me right now?", "objects"),
        ("What are you seeing right now?", "objects"),
        ("What can I see in front of me?", "objects"),
        ("What you can see in front of me now?", "objects"),
        ("Can you see what's in front of me now?", "objects"),
        ("Could you tell me what is in front of me?", "objects"),
        ("What do you see around me?", "objects"),
        ("Tell me what you can see.", "objects"),
        ("Can you tell me what you see?", "objects"),
        ("What's in front of me?", "objects"),
        ("What’s around me?", "objects"),
        ("Can you see anything?", "objects"),
        ("What objects can you see?", "objects"),
        ("Describe the scene.", "objects"),
        ("Describe my surroundings.", "objects"),
        ("Que voyez-vous ?", "objects"),
        ("Qu'est-ce que tu vois ?", "objects"),
        ("Qu’est-ce qu’il y a devant moi ?", "objects"),
        ("Décris la scène.", "objects"),
        ("Is there a bottle?", "presence"),
        ("Can you see a chair?", "presence"),
        ("How many bottles do you see?", "count"),
        ("Combien de bouteilles vois-tu ?", "count"),
        ("Read the text in front of me.", "text"),
        ("What words are on this sign?", "text"),
        ("What words are printed on the page?", "text"),
        ("Can you read these words?", "text"),
        ("Quels mots sont sur le panneau ?", "text"),
        ("Lisez le texte devant moi.", "text"),
        ("What is happening around me?", "objects"),
        ("Could you describe whatever is ahead of us?", "objects"),
        ("Give me an overview of this place.", "objects"),
        ("Tell me about my immediate surroundings in your own words.", "objects"),
        ("Describe the room using your own words.", "objects"),
        ("Please explain the scene in your own words.", "objects"),
        ("Décris la scène avec tes propres mots.", "objects"),
        ("Anything notable nearby at the moment?", "objects"),
        ("What sort of environment am I in?", "objects"),
        ("Are you able to describe this?", "objects"),
        ("Is there anything visible here?", "objects"),
        ("What is the weather?", "unsupported"),
        ("Who is that person?", "unsupported"),
        ("What color is that car?", "unsupported"),
        ("What is that person doing?", "unsupported"),
        ("What should I do next?", "unsupported"),
        ("What time is it?", "unsupported"),
        ("Is it safe to cross the road?", "unsupported"),
    ],
)
def test_spoken_intent_classification(transcript: str, expected_intent: str) -> None:
    from app.api.questions import _intent

    assert _intent(transcript) == expected_intent
    expected_route = "visual" if expected_intent == "unsupported" else "grounded"
    assert ask._route(transcript, cloud_consent=False) == expected_route
    assert ask._route(transcript, cloud_consent=True) == "visual"


@pytest.mark.parametrize(
    "transcript",
    [
        "What can you see?",
        "What can you see in front of me now?",
        "What are you seeing right now?",
        "Can you see what's in front of me now?",
        "Could you describe whatever is ahead of us?",
        "Anything notable nearby at the moment?",
        "What is happening around me?",
        "Describe the room using your own words.",
        "Tell me what you can see.",
        "What's in front of me?",
        "Describe my surroundings.",
        "Qu'est-ce que tu vois ?",
    ],
)
def test_spoken_object_question_reaches_yolo_without_gemini(
    monkeypatch, transcript: str
) -> None:
    grounded = AsyncMock(return_value=result(
        provider="local_yolo", capability="object_detection", language="en",
        answer="I can detect: laptop, bottle.",
    ))
    visual = AsyncMock()
    monkeypatch.setattr(ask, "answer_question", grounded)
    monkeypatch.setattr(ask, "visual_question", visual)

    response = invoke(ask.AskRequest(question=transcript, cloud_consent=False))
    grounded.assert_awaited_once()
    visual.assert_not_awaited()
    assert response.capability == "object_detection"
    assert response.provider == "local_yolo"
    assert response.cloud_used is False


@pytest.mark.parametrize("transcript", [
    "What can you see around me?",
    "What can you see in front of me now?",
    "Can you see what's in front of me now?",
])
def test_cloud_off_local_visual_fallback_uses_yolo_for_spoken_scene(monkeypatch, transcript: str) -> None:
    """The visual-question endpoint also shares the corrected intent classifier."""
    from app.api import visual_questions

    yolo = AsyncMock(return_value={
        "model": "yolo26n",
        "detections": [{"label": "laptop", "confidence": 0.94, "bbox_xyxy": [1, 2, 3, 4]}],
    })
    ocr = AsyncMock()
    monkeypatch.setattr(visual_questions.detection_flight_gate, "run", yolo)
    monkeypatch.setattr(visual_questions.ocr_flight_gate, "run", ocr)

    answer = asyncio.run(
        visual_questions._local_fallback(
            image=__import__("numpy").zeros((8, 8, 3), dtype="uint8"),
            question=transcript,
            language="en",
        )
    )
    yolo.assert_awaited_once()
    ocr.assert_not_awaited()
    assert answer["provider"] == "local_yolo"
    assert answer["cloud_used"] is False
    assert "laptop" in answer["answer"]


@pytest.mark.parametrize("question", [
    "Can you read what's printed on this?",
    "How many bottles do you see?",
    "Is there a laptop?",
    "Is it safe to cross the street?",
    "Who is that person?",
    "What's the weather today?",
    "What color is that car?",
    "What is that person doing?",
    "What should I do next?",
    "What time is it?",
])
def test_sensitive_tasks_do_not_default_to_object_summary(question: str) -> None:
    from app.api.questions import _intent

    intent = _intent(question)
    if question.startswith("Can you read"):
        assert intent == "text"
    elif question.startswith("How many"):
        assert intent == "count"
    elif question.startswith("Is there"):
        assert intent == "presence"
    else:
        assert intent == "unsupported"


@pytest.mark.parametrize("question", [
    "I wonder what's around us today.",
    "Anything remarkable in the picture at the moment?",
    "Could you give me a sense of this room?",
    "Just tell me whatever is visible.",
])
def test_unrecognized_natural_camera_wording_still_uses_yolo(question: str) -> None:
    from app.api.questions import _intent

    assert _intent(question) == "objects"
    assert ask._route(question, cloud_consent=False) == "grounded"
    assert ask._route(question, cloud_consent=True) == "visual"
