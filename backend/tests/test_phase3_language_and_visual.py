from __future__ import annotations

import importlib
import types

import cv2
import numpy as np
import pytest
import asyncio

from app.ai_engine import visual_client
from app.ai_engine.client import AIEngineAuthFailure, AIEngineInvalidModel, AIEngineInvalidRequest, AIEngineRateLimited, AIEngineTimeout, AIEngineUnavailable


def _fake_sdk(monkeypatch: pytest.MonkeyPatch, error: Exception | None = None) -> None:
    class FakePart:
        @staticmethod
        def from_bytes(*, data: bytes, mime_type: str) -> object:
            assert data and mime_type == "image/jpeg"
            return object()

    class FakeModels:
        def generate_content(self, **kwargs: object) -> object:
            assert kwargs["model"] == "configured-model"
            assert isinstance(kwargs["contents"], list)
            if error:
                raise error
            return types.SimpleNamespace(text="A real model answer")

    fake_genai = types.SimpleNamespace(Client=lambda **kwargs: types.SimpleNamespace(models=FakeModels()))
    fake_types = types.SimpleNamespace(Part=FakePart)

    def fake_import(name: str) -> object:
        return fake_genai if name == "google.genai" else fake_types

    monkeypatch.setattr(importlib, "import_module", fake_import)


def test_gemini_sends_image_and_returns_provider_metadata(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", "test-only-key")
    monkeypatch.setenv("WALKLIN_GEMINI_MODEL", "configured-model")
    _fake_sdk(monkeypatch)

    result = visual_client._ask_gemini(np.zeros((8, 8, 3), dtype=np.uint8), "What is shown?", "fr")

    assert result == {
        "answer": "A real model answer",
        "model": "configured-model",
        "provider": "gemini",
        "cloud_used": True,
    }


@pytest.mark.parametrize(
    ("status", "expected"),
    [(400, AIEngineInvalidRequest), (401, AIEngineAuthFailure), (404, AIEngineInvalidModel), (429, AIEngineRateLimited), (503, AIEngineUnavailable), (504, AIEngineTimeout)],
)
def test_gemini_provider_errors_are_classified(monkeypatch: pytest.MonkeyPatch, status: int, expected: type[Exception]) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", "test-only-key")
    monkeypatch.setenv("WALKLIN_GEMINI_MODEL", "configured-model")
    class FakeProviderError(Exception):
        status_code = status

    _fake_sdk(monkeypatch, FakeProviderError("provider failure"))

    with pytest.raises(expected):
        visual_client._ask_gemini(np.zeros((8, 8, 3), dtype=np.uint8), "Question", "en")


def test_gemini_model_must_be_explicitly_configured(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", "test-only-key")
    monkeypatch.delenv("WALKLIN_GEMINI_MODEL", raising=False)

    with pytest.raises(AIEngineInvalidModel):
        visual_client._ask_gemini(np.zeros((8, 8, 3), dtype=np.uint8), "Question", "en")


def test_speech_worker_preserves_language_and_transcription_task() -> None:
    source = open(__import__("pathlib").Path(__file__).parents[2] / "ai_engine" / "stt_worker.py", encoding="utf-8").read()
    assert "language=request.language" in source
    assert 'task="transcribe"' in source
    assert "task=\"translate\"" not in source


@pytest.mark.parametrize(
    ("question", "expected"),
    [
        ("What objects can you see?", "objects"),
        ("What objects do you see?", "objects"),
        ("Is there a laptop?", "presence"),
        ("Read the text.", "text"),
    ],
)
def test_grounded_question_intent_matches_user_phrasing(question: str, expected: str) -> None:
    from app.api.questions import _intent

    assert _intent(question) == expected


def test_local_fallback_uses_yolo_for_presence_without_cloud() -> None:
    from app.api import visual_questions

    class Gate:
        async def run(self, *_args: object) -> dict:
            return {"model": "yolo26n", "detections": [{"label": "laptop", "confidence": 0.82, "bbox_xyxy": [1, 2, 3, 4]}]}

    original = visual_questions.detection_flight_gate
    visual_questions.detection_flight_gate = Gate()
    try:
        result = asyncio.run(visual_questions._local_fallback(np.zeros((4, 4, 3), dtype=np.uint8), "Can you see my laptop?", "en"))
    finally:
        visual_questions.detection_flight_gate = original

    assert result["cloud_used"] is False
    assert result["uncertainty"] == "confirmed_detection"
    assert "laptop" in result["answer"]


def test_local_fallback_does_not_claim_absence_for_low_confidence_detection() -> None:
    from app.api import visual_questions

    class Gate:
        async def run(self, *_args: object) -> dict:
            return {"model": "yolo26n", "detections": [{"label": "cup", "confidence": 0.31, "bbox_xyxy": [1, 2, 3, 4]}]}

    original = visual_questions.detection_flight_gate
    visual_questions.detection_flight_gate = Gate()
    try:
        result = asyncio.run(visual_questions._local_fallback(np.zeros((4, 4, 3), dtype=np.uint8), "Is there a cup?", "en"))
    finally:
        visual_questions.detection_flight_gate = original

    assert result["uncertainty"] == "low_confidence"
    assert "not" not in result["answer"].lower()


def test_gemini_failure_uses_one_local_fallback() -> None:
    from app.perception.orchestrator import run_gemini_first

    calls: list[str] = []

    async def cloud() -> dict[str, object]:
        calls.append("cloud")
        raise AIEngineInvalidRequest("bad request")

    async def local() -> dict[str, object]:
        calls.append("local")
        return {"answer": "local evidence"}

    result, fallback, reason = __import__("asyncio").run(
        run_gemini_first(provider="gemini", cloud_consent=True, cloud_runner=cloud, local_runner=local)
    )
    assert result["answer"] == "local evidence"
    assert fallback is True
    assert reason == "AIEngineInvalidRequest"
    assert calls == ["cloud", "local"]


def test_gemini_success_preserves_cloud_metadata_without_fallback() -> None:
    from app.perception.orchestrator import run_gemini_first

    async def cloud() -> dict[str, object]:
        return {"answer": "cloud answer", "provider": "gemini", "cloud_used": True}

    async def local() -> dict[str, object]:
        raise AssertionError("local fallback must not run after Gemini success")

    result, fallback, reason = asyncio.run(
        run_gemini_first(provider="gemini", cloud_consent=True, cloud_runner=cloud, local_runner=local)
    )
    assert result["provider"] == "gemini"
    assert result["cloud_used"] is True
    assert fallback is False
    assert reason is None


def test_gemini_consent_denial_skips_cloud() -> None:
    from app.perception.orchestrator import run_gemini_first

    async def cloud() -> dict[str, object]:
        raise AssertionError("cloud runner must not run without consent")

    async def local() -> dict[str, object]:
        return {"answer": "local answer", "provider": "local_yolo", "cloud_used": False}

    result, fallback, reason = asyncio.run(
        run_gemini_first(provider="gemini", cloud_consent=False, cloud_runner=cloud, local_runner=local)
    )
    assert result["cloud_used"] is False
    assert fallback is True
    assert reason == "consent_not_granted"
