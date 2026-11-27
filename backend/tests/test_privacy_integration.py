from __future__ import annotations

import importlib
import sys
import types
from pathlib import Path

import cv2
import numpy as np
import pytest

from app.ai_engine import visual_client
from app.ai_engine.client import AIEngineUnavailable
from app.privacy.redaction import PrivacyProcessingError, redact_image


def _storage_module(monkeypatch: pytest.MonkeyPatch):
    multimedia_root = Path(__file__).parents[2] / "multimedia"
    monkeypatch.syspath_prepend(str(multimedia_root))
    sys.modules.pop("storage.image_storage", None)
    return importlib.import_module("storage.image_storage")


def test_redaction_returns_independent_validated_copy() -> None:
    image = np.zeros((12, 16, 3), dtype=np.uint8)
    result = redact_image(image)
    assert result.shape == image.shape
    assert result.dtype == np.uint8
    assert result is not image
    result[0, 0] = 255
    assert not np.array_equal(result, image)


def test_storage_encodes_redacted_image_and_leaves_input_unchanged(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    storage = _storage_module(monkeypatch)
    original = np.zeros((8, 8, 3), dtype=np.uint8)
    redacted = np.full_like(original, 17)
    captured: list[np.ndarray] = []
    monkeypatch.setattr(storage, "BASE_DIR", tmp_path.parent)
    monkeypatch.setattr(storage, "FRAMES_DIR", tmp_path)
    monkeypatch.setattr(storage, "blur_faces", lambda image: redacted.copy())

    real_encode = cv2.imencode

    def capture_encode(extension: str, image: np.ndarray, *args: object):
        captured.append(image.copy())
        return real_encode(extension, image, *args)

    monkeypatch.setattr(storage.cv2, "imencode", capture_encode)
    relative_path = storage.save_image(original, "safe.jpg")

    assert relative_path.endswith("safe.jpg")
    assert np.array_equal(captured[0], redacted)
    assert np.count_nonzero(original) == 0
    assert (tmp_path / "safe.jpg").is_file()


def test_storage_fails_closed_before_creating_files(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    storage = _storage_module(monkeypatch)
    monkeypatch.setattr(storage, "FRAMES_DIR", tmp_path / "frames")

    def fail(_image: np.ndarray) -> np.ndarray:
        raise RuntimeError("detector unavailable")

    monkeypatch.setattr(storage, "blur_faces", fail)
    with pytest.raises(RuntimeError):
        storage.save_image(np.zeros((8, 8, 3), dtype=np.uint8), "blocked.jpg")
    assert not (tmp_path / "frames").exists()


@pytest.mark.parametrize(
    "invalid",
    [
        np.zeros((7, 8, 3), dtype=np.uint8),
        np.zeros((8, 8, 3), dtype=np.int16),
        np.zeros((8, 8), dtype=np.uint8),
        np.zeros((8, 8, 4), dtype=np.uint8),
        "not-an-image",
    ],
)
def test_storage_rejects_malformed_redaction_before_directory_creation(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, invalid: object
) -> None:
    storage = _storage_module(monkeypatch)
    frames_dir = tmp_path / "frames"
    monkeypatch.setattr(storage, "FRAMES_DIR", frames_dir)
    monkeypatch.setattr(storage, "blur_faces", lambda _image: invalid)

    with pytest.raises(ValueError, match="invalid image"):
        storage.save_image(np.zeros((8, 8, 3), dtype=np.uint8), "blocked.jpg")
    assert not frames_dir.exists()


def test_gemini_receives_only_redacted_bytes(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", "test-only-key")
    monkeypatch.setenv("WALKLIN_GEMINI_MODEL", "configured-model")
    sent: list[bytes] = []
    encoded_pixels: list[np.ndarray] = []

    class Part:
        @staticmethod
        def from_bytes(*, data: bytes, mime_type: str) -> object:
            assert mime_type == "image/jpeg"
            sent.append(data)
            return object()

    class Models:
        def generate_content(self, **_: object) -> object:
            return types.SimpleNamespace(text="redacted answer")

    fake_genai = types.SimpleNamespace(Client=lambda **_: types.SimpleNamespace(models=Models()))
    monkeypatch.setattr(
        visual_client.importlib,
        "import_module",
        lambda name: fake_genai if name == "google.genai" else types.SimpleNamespace(Part=Part),
    )
    source = np.zeros((10, 10, 3), dtype=np.uint8)
    safe = np.full_like(source, 31)
    monkeypatch.setattr(visual_client, "redact_image", lambda image: safe.copy())
    real_encode = visual_client.cv2.imencode

    def capture_encode(extension: str, image: np.ndarray, *args: object):
        encoded_pixels.append(image.copy())
        return real_encode(extension, image, *args)

    monkeypatch.setattr(visual_client.cv2, "imencode", capture_encode)

    result = visual_client._ask_gemini(source, "What is visible?", "en")
    assert result["provider"] == "gemini"
    assert result["cloud_used"] is True
    assert sent and sent[0]
    assert np.array_equal(encoded_pixels[0], safe)


def test_gemini_encoding_failure_does_not_call_provider(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", "test-only-key")
    monkeypatch.setenv("WALKLIN_GEMINI_MODEL", "configured-model")
    monkeypatch.setattr(visual_client, "redact_image", lambda image: image.copy())
    monkeypatch.setattr(
        visual_client.cv2,
        "imencode",
        lambda *_args: (_ for _ in ()).throw(cv2.error("encoding failed")),
    )
    monkeypatch.setattr(
        visual_client.importlib,
        "import_module",
        lambda _name: (_ for _ in ()).throw(AssertionError("provider must not be called")),
    )

    from app.ai_engine.client import AIEngineFailure

    with pytest.raises(AIEngineFailure, match="encode"):
        visual_client._ask_gemini(np.zeros((8, 8, 3), dtype=np.uint8), "Question", "en")


def test_gemini_does_not_call_provider_when_redaction_fails(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", "test-only-key")
    monkeypatch.setenv("WALKLIN_GEMINI_MODEL", "configured-model")
    monkeypatch.setattr(
        visual_client,
        "redact_image",
        lambda _image: (_ for _ in ()).throw(PrivacyProcessingError("unavailable")),
    )
    monkeypatch.setattr(
        visual_client.importlib,
        "import_module",
        lambda _name: (_ for _ in ()).throw(AssertionError("provider must not be called")),
    )

    with pytest.raises(AIEngineUnavailable, match="Safe cloud image processing"):
        visual_client._ask_gemini(np.zeros((8, 8, 3), dtype=np.uint8), "Question", "en")
