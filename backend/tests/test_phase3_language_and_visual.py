from __future__ import annotations

import importlib
import types

import cv2
import numpy as np
import pytest

from app.ai_engine import visual_client
from app.ai_engine.client import AIEngineAuthFailure, AIEngineInvalidModel, AIEngineRateLimited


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
    [(401, AIEngineAuthFailure), (404, AIEngineInvalidModel), (429, AIEngineRateLimited)],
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
