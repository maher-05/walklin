from pathlib import Path

from app.main import app


def test_vision_routes_and_ai_packages_are_not_registered() -> None:
    paths = set(app.openapi()["paths"])

    assert not any(path.startswith("/api/v1/vision") for path in paths)
    assert "/api/v1/health" in paths
    assert "/api/v1/webrtc/offer" in paths


def test_active_backend_source_has_no_ai_provider_imports() -> None:
    app_root = Path(__file__).resolve().parents[1] / "app"
    source = "\n".join(path.read_text(encoding="utf-8") for path in app_root.rglob("*.py"))

    forbidden_import_fragments = (
        "ultralytics",
        "paddleocr",
        "paddle",
        "torch",
        "ollama",
        "qwen",
        "google.genai",
        "google_genai",
    )

    assert all(fragment not in source.lower() for fragment in forbidden_import_fragments)
