"""Proactive (unprompted) obstacle warnings: engine rules and HTTP contract."""
from __future__ import annotations

import types
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock

import numpy as np
import pytest
from fastapi.testclient import TestClient

from app.api import alerts as alerts_api
from app.ai_engine.client import AIEngineBusy
from app.perception.proactive import FORBIDDEN_WORDS, ProactiveAlertEngine, alert_text, proactive_alerts
from app.streaming.manager import stream_manager
from tests.conftest import pair_client

W, H = 640, 480
CHAIR_CENTER = {"label": "chair", "confidence": 0.82, "bbox_xyxy": [220, 200, 420, 470]}


def test_large_central_obstacle_triggers_hedged_warning() -> None:
    engine = ProactiveAlertEngine()
    alert = engine.evaluate("s1", [CHAIR_CENTER], W, H, "en")
    assert alert is not None
    assert alert.label == "chair"
    assert "possibly" in alert.text.lower()
    assert "can't confirm" in alert.text


@pytest.mark.parametrize("detection", [
    {"label": "chair", "confidence": 0.3, "bbox_xyxy": [220, 200, 420, 470]},   # low confidence
    {"label": "chair", "confidence": 0.9, "bbox_xyxy": [300, 400, 330, 430]},   # tiny / far away
    {"label": "chair", "confidence": 0.9, "bbox_xyxy": [0, 200, 100, 470]},     # off to the side
    {"label": "chair", "confidence": 0.9, "bbox_xyxy": [220, 0, 420, 200]},     # upper half only
    {"label": "cup", "confidence": 0.95, "bbox_xyxy": [220, 200, 420, 470]},    # not an obstacle class
    {"label": "chair", "confidence": "bad", "bbox_xyxy": [1, 2, 3]},            # malformed
])
def test_non_qualifying_detections_are_ignored(detection: dict) -> None:
    assert ProactiveAlertEngine().evaluate("s1", [detection], W, H, "en") is None


def test_cooldown_prevents_repeating_the_same_warning() -> None:
    engine = ProactiveAlertEngine(cooldown_seconds=8)
    now = datetime.now(timezone.utc)
    assert engine.evaluate("s1", [CHAIR_CENTER], W, H, now=now) is not None
    assert engine.evaluate("s1", [CHAIR_CENTER], W, H, now=now + timedelta(seconds=3)) is None
    assert engine.evaluate("s1", [CHAIR_CENTER], W, H, now=now + timedelta(seconds=9)) is not None
    # Another session is independent.
    assert engine.evaluate("s2", [CHAIR_CENTER], W, H, now=now) is not None


def test_most_prominent_obstacle_wins_and_proximity_is_graded() -> None:
    engine = ProactiveAlertEngine()
    person_big = {"label": "person", "confidence": 0.9, "bbox_xyxy": [100, 0, 560, 480]}
    alert = engine.evaluate("s1", [CHAIR_CENTER, person_big], W, H)
    assert alert is not None and alert.label == "person" and alert.proximity == "very_near"


@pytest.mark.parametrize("language", ["en", "fr"])
@pytest.mark.parametrize("label", ["person", "chair", "car", "bench", "dog", "suitcase"])
def test_wording_never_claims_safety(language: str, label: str) -> None:
    for proximity in ("near", "very_near"):
        text = alert_text(label, language, proximity).lower()
        assert not any(word in text for word in FORBIDDEN_WORDS)


def test_recent_and_forget() -> None:
    engine = ProactiveAlertEngine()
    first = engine.evaluate("s1", [CHAIR_CENTER], W, H)
    assert first is not None
    assert [a.alert_id for a in engine.recent("s1")] == [first.alert_id]
    assert engine.recent("s1", after_id=first.alert_id) == []
    engine.forget("s1")
    assert engine.recent("s1") == []


# --- HTTP contract -----------------------------------------------------------

def _session(client: TestClient, language: str = "en") -> tuple[dict[str, str], str]:
    headers, device = pair_client(client, "mobile", "test-phone")
    started = client.post("/api/v1/sessions", headers=headers, json={"device_id": device, "language": language})
    assert started.status_code == 201
    return headers, started.json()["session_id"]


@pytest.fixture(autouse=True)
def _fresh_engine(monkeypatch: pytest.MonkeyPatch):
    engine = ProactiveAlertEngine(check_interval_seconds=0)
    monkeypatch.setattr(alerts_api, "proactive_alerts", engine)
    yield engine


def _frame(monkeypatch: pytest.MonkeyPatch, age_seconds: float = 0) -> None:
    captured = datetime.now(timezone.utc) - timedelta(seconds=age_seconds)
    monkeypatch.setattr(stream_manager, "get_samples", lambda _: [
        types.SimpleNamespace(captured_at=captured, image_bgr=np.zeros((H, W, 3), dtype=np.uint8))
    ])


def test_poll_returns_warning_once_then_nothing_new(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    headers, session_id = _session(client, "fr")
    _frame(monkeypatch)
    detector = AsyncMock(return_value={"detections": [CHAIR_CENTER], "image_width": W, "image_height": H})
    monkeypatch.setattr(alerts_api.detection_flight_gate, "run", detector)
    first = client.get(f"/api/v1/sessions/{session_id}/alerts", headers=headers)
    assert first.status_code == 200
    body = first.json()
    assert body["check"] == "checked"
    assert len(body["alerts"]) == 1
    assert body["alerts"][0]["text"].startswith("Attention : chaise possible")
    assert "safe" in body["limitation"]  # the limitation says no warning != safe
    last_id = body["alerts"][0]["alert_id"]
    again = client.get(f"/api/v1/sessions/{session_id}/alerts?after={last_id}", headers=headers)
    assert again.status_code == 200 and again.json()["alerts"] == []  # cooldown + cursor


def test_poll_reports_stale_frame_and_busy_engine(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    headers, session_id = _session(client)
    _frame(monkeypatch, age_seconds=10)
    assert client.get(f"/api/v1/sessions/{session_id}/alerts", headers=headers).json()["check"] == "stale_frame"
    _frame(monkeypatch)
    monkeypatch.setattr(alerts_api.detection_flight_gate, "run", AsyncMock(side_effect=AIEngineBusy("busy")))
    assert client.get(f"/api/v1/sessions/{session_id}/alerts", headers=headers).json()["check"] == "busy"


def test_only_owning_phone_can_poll(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    _, session_id = _session(client)
    dashboard_headers, _ = pair_client(client, "dashboard", "test-dashboard")
    assert client.get(f"/api/v1/sessions/{session_id}/alerts", headers=dashboard_headers).status_code == 403


def test_module_singleton_is_available() -> None:
    assert isinstance(proactive_alerts, ProactiveAlertEngine)
