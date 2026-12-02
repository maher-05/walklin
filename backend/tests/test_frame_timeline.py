"""Dashboard timeline of stored frames + face-blurred thumbnails."""
from __future__ import annotations

import types
from datetime import datetime, timedelta, timezone

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient

import app.api.multimedia as multimedia_api
from app.multimedia.contracts import FrameNotFoundError
from tests.conftest import pair_client

T0 = datetime(2026, 12, 2, 9, 0, tzinfo=timezone.utc)


class FakeRepository:
    def __init__(self, session_id: str) -> None:
        self.session_id = session_id
        self.image = np.full((480, 640, 3), 120, np.uint8)

    def list_session_frames(self, session_id, limit=30):
        rows = [{"frame_id": f"f{i}", "session_id": session_id, "captured_at": T0 + timedelta(seconds=i),
                 "width": 640, "height": 480, "ocr_texts": ["EXIT"] if i == 2 else [], "object_labels": ["chair"]}
                for i in range(3)]
        return list(reversed(rows))[:limit]

    def get_frame(self, frame_id):
        if frame_id == "missing":
            raise FrameNotFoundError("missing")
        owner = self.session_id if frame_id != "other" else "someone-else"
        return types.SimpleNamespace(stored=types.SimpleNamespace(session_id=owner), image_bgr=self.image)


def fake_runtime(coordinator):
    """Stand-in seen only by the multimedia API module.

    The real application runtime is left alone, so its own background
    workers are started and shut down normally inside each test client,
    whatever WALKLIN_MULTIMEDIA_MODE the machine has configured.
    """
    return types.SimpleNamespace(coordinator=coordinator, embedding_indexer=None)


@pytest.fixture
def phone(client: TestClient, monkeypatch: pytest.MonkeyPatch):
    headers, device = pair_client(client, "mobile", "test-phone")
    created = client.post("/api/v1/sessions", headers=headers, json={"device_id": device, "language": "en"})
    session_id = created.json()["session_id"]
    repository = FakeRepository(session_id)
    monkeypatch.setattr(multimedia_api, "multimedia_runtime", fake_runtime(types.SimpleNamespace(repository=repository)))
    return headers, session_id


def test_timeline_lists_newest_first_with_evidence(client: TestClient, phone) -> None:
    headers, session_id = phone
    response = client.get(f"/api/v1/multimedia/sessions/{session_id}/timeline?limit=2", headers=headers)
    assert response.status_code == 200
    frames = response.json()["frames"]
    assert [f["frame_id"] for f in frames] == ["f2", "f1"]
    assert frames[0]["ocr_texts"] == ["EXIT"] and frames[0]["object_labels"] == ["chair"]


def test_thumbnail_is_small_redacted_jpeg(client: TestClient, phone, monkeypatch: pytest.MonkeyPatch) -> None:
    headers, session_id = phone
    calls = []
    import app.privacy.redaction as redaction
    monkeypatch.setattr(redaction, "redact_image", lambda image: calls.append(1) or image.copy())
    response = client.get(f"/api/v1/multimedia/sessions/{session_id}/frames/f1/thumbnail", headers=headers)
    assert response.status_code == 200 and response.headers["content-type"] == "image/jpeg"
    assert response.headers["cache-control"] == "no-store"
    decoded = cv2.imdecode(np.frombuffer(response.content, np.uint8), cv2.IMREAD_COLOR)
    assert decoded.shape[1] == 320 and calls == [1]


def test_thumbnail_fails_closed_when_redaction_fails(client: TestClient, phone, monkeypatch: pytest.MonkeyPatch) -> None:
    headers, session_id = phone
    import app.privacy.redaction as redaction

    def broken(image):
        raise redaction.PrivacyProcessingError("no detector")
    monkeypatch.setattr(redaction, "redact_image", broken)
    assert client.get(f"/api/v1/multimedia/sessions/{session_id}/frames/f1/thumbnail", headers=headers).status_code == 503


def test_thumbnail_rejects_other_sessions_frames(client: TestClient, phone) -> None:
    headers, session_id = phone
    for frame_id in ("other", "missing"):
        assert client.get(f"/api/v1/multimedia/sessions/{session_id}/frames/{frame_id}/thumbnail", headers=headers).status_code == 404


def test_unlinked_dashboard_cannot_see_timeline(client: TestClient, phone) -> None:
    _, session_id = phone
    dashboard, _ = pair_client(client, "dashboard", "test-dashboard")
    assert client.get(f"/api/v1/multimedia/sessions/{session_id}/timeline", headers=dashboard).status_code == 404


def test_timeline_unavailable_without_storage(client: TestClient, phone, monkeypatch: pytest.MonkeyPatch) -> None:
    headers, session_id = phone
    monkeypatch.setattr(multimedia_api, "multimedia_runtime", fake_runtime(None))
    assert client.get(f"/api/v1/multimedia/sessions/{session_id}/timeline", headers=headers).status_code == 503
