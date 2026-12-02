from __future__ import annotations

import sys
from pathlib import Path

import pytest
from pydantic import ValidationError

AI_ENGINE = Path(__file__).resolve().parents[2] / "ai_engine"
sys.path.insert(0, str(AI_ENGINE))
import stt_worker


def request(model: str | None = None) -> stt_worker.TranscriptionRequest:
    return stt_worker.TranscriptionRequest(audio_base64="YQ==", model=model)


def test_stt_model_override_is_allowlisted_and_default_remains_environment_model(monkeypatch):
    monkeypatch.setenv("WALKLIN_WHISPER_MODEL", "base")
    assert stt_worker._configured_model(request()) == "base"
    assert stt_worker._configured_model(request("small")) == "small"
    with pytest.raises(ValidationError):
        request("large")


def test_stt_models_are_loaded_once_per_name(monkeypatch):
    stt_worker._models.clear()
    calls = []

    class FakeModel:
        pass

    monkeypatch.setattr(stt_worker, "_create_model", lambda name: calls.append(name) or FakeModel())
    try:
        base_a = stt_worker._get_model("base")
        base_b = stt_worker._get_model("base")
        small = stt_worker._get_model("small")
        assert base_a is base_b
        assert small is not base_a
        assert calls == ["base", "small"]
    finally:
        stt_worker._models.clear()


def test_startup_warmup_materializes_both_model_generators(monkeypatch):
    stt_worker._models.clear()
    calls: list[tuple[str, str, str]] = []

    class FakeModel:
        def __init__(self, name: str):
            self.name = name

        def transcribe(self, path, *, language, task, vad_filter):
            calls.append((self.name, language, task))
            assert path.endswith(".wav")
            assert vad_filter is True
            return (iter(()), object())

    monkeypatch.setattr(stt_worker, "_create_model", lambda name: FakeModel(name))
    stt_worker._warm_models()
    try:
        assert calls == [("base", "en", "transcribe"), ("small", "en", "transcribe")]
        assert stt_worker._warmup_ready is True
        assert set(stt_worker._warmup_ms) == {"base", "small"}
    finally:
        stt_worker._models.clear()
        stt_worker._warmup_ready = False


def test_speech_client_sends_optional_model_override_without_changing_default(monkeypatch):
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    from app.ai_engine import speech_client
    captured = []

    class Response:
        def __enter__(self): return self
        def __exit__(self, *_args): return None
        def read(self): return b'{"text":"","model":"small"}'

    def open_request(req, timeout):
        import json
        captured.append(json.loads(req.data))
        return Response()

    monkeypatch.setenv("WALKLIN_AI_ENGINE_TOKEN", "test-only-token")
    monkeypatch.setattr(speech_client.urllib.request, "urlopen", open_request)
    speech_client.transcribe_audio(b"audio", "audio/mp4", "private.webm", "en")
    speech_client.transcribe_audio(b"audio", "audio/mp4", "private.webm", "en", 25, "small")
    assert "model" not in captured[0]
    assert captured[1]["model"] == "small"
    assert all(item["filename"] == "private.webm" for item in captured)
