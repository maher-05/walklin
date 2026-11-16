from __future__ import annotations

import ast
from pathlib import Path

from app.main import app


ROOT = Path(__file__).resolve().parents[2]
BACKEND_APP = ROOT / "backend" / "app"


def test_legacy_vision_routes_are_absent_and_current_ai_routes_are_registered() -> None:
    paths = set(app.openapi()["paths"])

    assert not any(path.startswith("/api/v1/vision") for path in paths)
    assert "/api/v1/health" in paths
    assert "/api/v1/webrtc/offer" in paths
    assert "/api/v1/sessions/{session_id}/ocr" in paths
    assert "/api/v1/sessions/{session_id}/transcribe" in paths
    assert "/api/v1/sessions/{session_id}/visual-questions" in paths


def test_application_backend_has_no_heavy_model_runtime_imports() -> None:
    """Inference packages remain process-isolated from the FastAPI app."""

    forbidden = {
        "torch",
        "torchvision",
        "paddle",
        "paddleocr",
        "ultralytics",
        "faster_whisper",
        "ctranslate2",
    }
    imported: set[str] = set()

    for path in BACKEND_APP.rglob("*.py"):
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                imported.update(alias.name.split(".", 1)[0] for alias in node.names)
            elif isinstance(node, ast.ImportFrom) and node.module:
                imported.add(node.module.split(".", 1)[0])

    assert imported.isdisjoint(forbidden)


def test_model_workers_and_provider_dependencies_are_declared() -> None:
    detection = (ROOT / "ai_engine" / "detection_worker.py").read_text(encoding="utf-8")
    ocr = (ROOT / "ai_engine" / "app.py").read_text(encoding="utf-8")
    speech = (ROOT / "ai_engine" / "stt_worker.py").read_text(encoding="utf-8")
    backend_requirements = (ROOT / "backend" / "requirements.txt").read_text(encoding="utf-8")
    detection_requirements = (ROOT / "ai_engine" / "requirements-detection.txt").read_text(encoding="utf-8")
    speech_requirements = (ROOT / "ai_engine" / "requirements-stt.txt").read_text(encoding="utf-8")
    ocr_requirements = (ROOT / "ai_engine" / "requirements.txt").read_text(encoding="utf-8")

    assert "YOLO" in detection and "ultralytics" in detection_requirements
    assert "PaddleOCR" in ocr and "paddleocr" in ocr_requirements
    assert "WhisperModel" in speech and "faster-whisper" in speech_requirements
    assert "google-genai" in backend_requirements
    assert "opencv-python-headless" in backend_requirements
