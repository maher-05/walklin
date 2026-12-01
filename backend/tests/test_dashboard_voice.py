"""Voice approval/rejection without any camera or assistant session."""
from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from app.api.sessions import sessions
from app.core.dashboard_access import dashboard_access_service
from app.core.dashboard_voice import classify, dashboard_voice_service, sufficient_evidence


def recognized(text: str, *, language: str = "en", logprob: float = -0.15, model: str = "small", **changes) -> dict:
    evidence = {
        "segment_count": 1,
        "min_avg_logprob": logprob,
        "max_no_speech_prob": 0.04,
        "max_compression_ratio": 1.15,
        "duration_seconds": 2.0,
    }
    evidence.update(changes)
    return {
        "text": text,
        "language": language,
        "status": "text_found" if text else "no_speech",
        "model": model,
        "recognition_evidence": evidence,
    }


@pytest.fixture
def setup_phone(client: TestClient, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("WALKLIN_MOBILE_AUTO_ENROLL_ENABLED", "1")
    monkeypatch.setenv("WALKLIN_DASHBOARD_CODE_FREE_ENABLED", "1")
    monkeypatch.setattr("app.api.pairing._require_trusted_phone_peer", lambda _: "127.0.0.1")
    monkeypatch.setattr("app.api.dashboard_access._require_local_dashboard", lambda _: "127.0.0.1")

    def enroll(name="Samsung") -> tuple[dict[str, str], str]:
        response = client.post(
            "/api/v1/pairing/mobile/auto-enroll", json={"device_name": name}
        )
        assert response.status_code == 201, response.text
        item = response.json()
        return {"Authorization": f"Bearer {item['access_token']}"}, item["device_id"]

    def request(mobile_id: str) -> dict:
        response = client.post(
            "/api/v1/dashboard/connection-requests",
            json={"mobile_device_id": mobile_id, "dashboard_name": "Mario Dashboard"},
        )
        assert response.status_code == 201, response.text
        return response.json()

    return client, enroll, request


def speak(client, request_id, headers, *, text: str, stage="interpret", extra=None):
    data = {"language": "en"}
    if extra:
        data.update(extra)
    return client.post(
        f"/api/v1/mobile/dashboard-connection-requests/{request_id}/voice/{stage}",
        headers=headers, data=data,
        files={"audio": ("utterance.webm", b"confirm-audio" if stage == "confirm" else b"intent-audio", "audio/webm")},
    )


@pytest.fixture
def voice_diagnostics(caplog):
    # Uvicorn's configured error logger has propagate=False, so attach pytest's
    # capture handler directly while retaining the same logger used in prod.
    logger = logging.getLogger("uvicorn.error")
    previous_level = logger.level
    logger.setLevel(logging.INFO)
    logger.addHandler(caplog.handler)
    try:
        yield caplog
    finally:
        logger.removeHandler(caplog.handler)
        logger.setLevel(previous_level)


def test_approval_is_two_independent_recordings_and_no_session(setup_phone, monkeypatch):
    client, enroll, request = setup_phone
    owner, device_id = enroll()
    item = request(device_id)
    assert sessions == {}  # No assistant or camera started.
    words = iter(["approve this dashboard request", "confirm dashboard approval"])
    monkeypatch.setattr(
        "app.api.dashboard_voice.transcribe_audio",
        lambda *args: recognized(next(words)),
    )

    interpreted = speak(client, item["request_id"], owner, text="unused")
    assert interpreted.status_code == 200, interpreted.text
    first = interpreted.json()
    assert first["status"] == "awaiting_confirmation"
    assert first["recognized_action"] == "approve"
    assert first["confirmation_id"]
    assert "access_token" not in interpreted.text
    assert client.post(
        f"/api/v1/dashboard/connection-requests/{item['request_id']}/claim",
        json={"claim_secret": item["claim_secret"]},
    ).json()["credentials"] is None

    confirmed = speak(
        client, item["request_id"], owner, text="unused", stage="confirm",
        extra={"confirmation_id": first["confirmation_id"]},
    )
    assert confirmed.status_code == 200, confirmed.text
    assert confirmed.json()["status"] == "approved"
    assert confirmed.json()["link_id"]
    assert sessions == {}
    claimed = client.post(
        f"/api/v1/dashboard/connection-requests/{item['request_id']}/claim",
        json={"claim_secret": item["claim_secret"]},
    )
    assert claimed.json()["credentials"]["access_token"]
    assert speak(
        client, item["request_id"], owner, text="unused", stage="confirm",
        extra={"confirmation_id": first["confirmation_id"]},
    ).status_code == 409


def test_voice_rejection_issues_no_dashboard_token(setup_phone, monkeypatch):
    client, enroll, request = setup_phone
    owner, device_id = enroll()
    item = request(device_id)
    words = iter(["reject this dashboard request", "confirm dashboard rejection"])
    monkeypatch.setattr("app.api.dashboard_voice.transcribe_audio", lambda *args: recognized(next(words)))
    first = speak(client, item["request_id"], owner, text="unused").json()
    assert first["recognized_action"] == "reject"
    result = speak(
        client, item["request_id"], owner, text="unused", stage="confirm",
        extra={"confirmation_id": first["confirmation_id"]},
    )
    assert result.status_code == 200
    assert result.json()["status"] == "rejected"
    assert result.json()["link_id"] is None
    claim = client.post(
        f"/api/v1/dashboard/connection-requests/{item['request_id']}/claim",
        json={"claim_secret": item["claim_secret"]},
    )
    assert claim.json()["status"] == "rejected"
    assert claim.json()["credentials"] is None


def test_voice_diagnostics_report_safe_success_stages_without_private_values(setup_phone, monkeypatch, voice_diagnostics):
    client, enroll, request = setup_phone
    owner, device_id = enroll()
    item = request(device_id)
    words = iter(["approve this dashboard request", "confirm dashboard approval"])
    worker_calls = []
    def transcribe(*args):
        worker_calls.append(args)
        return recognized(next(words))
    monkeypatch.setattr(
        "app.api.dashboard_voice.transcribe_audio",
        transcribe,
    )

    first = speak(client, item["request_id"], owner, text="unused")
    assert first.status_code == 200
    confirmation_id = first.json()["confirmation_id"]
    result = speak(
        client, item["request_id"], owner, text="unused", stage="confirm",
        extra={"confirmation_id": confirmation_id},
    )
    assert result.status_code == 200
    assert result.json()["status"] == "approved"
    assert [call[5] for call in worker_calls] == ["small", "small"]

    output = "\n".join(record.getMessage() for record in voice_diagnostics.records if "dashboard_voice" in record.getMessage())
    assert "outcome=audio_validated stage=interpret media_type=audio/webm" in output
    assert "outcome=audio_validated stage=confirm" in output
    assert "outcome=stt_completed stage=interpret" in output
    assert "evidence_result=accepted" in output
    assert "outcome=challenge_created decision=approve" in output
    assert "outcome=confirmation_succeeded decision=approve" in output
    assert "approve this dashboard request" not in output
    assert "confirm dashboard approval" not in output
    assert item["request_id"] not in output
    assert confirmation_id not in output
    assert owner["Authorization"].removeprefix("Bearer ") not in output


def test_voice_diagnostics_record_non_authorizing_confirmation_rejection(setup_phone, monkeypatch, voice_diagnostics):
    client, enroll, request = setup_phone
    owner, device_id = enroll()
    item = request(device_id)
    words = iter(["approve this dashboard request", "confirm dashboard rejection"])
    monkeypatch.setattr("app.api.dashboard_voice.transcribe_audio", lambda *args: recognized(next(words)))

    first = speak(client, item["request_id"], owner, text="unused").json()
    response = speak(
        client, item["request_id"], owner, text="unused", stage="confirm",
        extra={"confirmation_id": first["confirmation_id"]},
    )

    assert response.status_code == 200
    assert response.json()["status"] == "uncertain"
    output = "\n".join(record.getMessage() for record in voice_diagnostics.records if "dashboard_voice" in record.getMessage())
    assert "outcome=confirmation_rejected reason=mismatched_action" in output
    assert item["request_id"] not in output
    assert first["confirmation_id"] not in output
    assert "confirm dashboard rejection" not in output


@pytest.mark.parametrize(("result", "category"), [
    ({"text": "approve this dashboard request", "status": "text_found", "language": "en", "model": "small"}, "missing_quality_metadata"),
    (recognized("approve this dashboard request", duration_seconds=0.2), "insufficient_audio_duration"),
    (recognized("approve this dashboard request", language="fr"), "language_mismatch"),
    (recognized("approve this dashboard request", logprob=-0.95), "confidence_or_speech_quality_rejected"),
    (recognized("no thanks"), "unrecognized_command"),
])
def test_voice_diagnostics_explain_non_authorizing_interpretation(setup_phone, monkeypatch, voice_diagnostics, result, category):
    client, enroll, request = setup_phone
    owner, device_id = enroll()
    item = request(device_id)
    monkeypatch.setattr("app.api.dashboard_voice.transcribe_audio", lambda *args: result)

    response = speak(client, item["request_id"], owner, text="unused")

    assert response.status_code == 200
    assert response.json()["status"] == "uncertain"
    output = "\n".join(record.getMessage() for record in voice_diagnostics.records if "dashboard_voice" in record.getMessage())
    assert f"outcome=interpretation_rejected reason={category}" in output
    assert "outcome=stt_completed stage=interpret" in output
    assert "outcome=challenge_created" not in output


@pytest.mark.parametrize("invalid_result", [
    recognized("approve this dashboard request", logprob=-0.95),
    recognized("approve this dashboard request", max_no_speech_prob=0.8),
    recognized("approve this dashboard request", min_avg_logprob=float("nan")),
    recognized("approve this dashboard request", segment_count=3),
    recognized("approve this dashboard request", duration_seconds=20),
    {"text": "approve this dashboard request", "status": "text_found", "language": "en", "model": "small"},
    recognized("yes"),
    recognized("don't approve this dashboard request"),
    recognized("approve or reject this dashboard request"),
    recognized(""),
])
def test_ambiguous_or_unverifiable_speech_fails_closed(setup_phone, monkeypatch, invalid_result):
    client, enroll, request = setup_phone
    owner, device_id = enroll()
    item = request(device_id)
    monkeypatch.setattr("app.api.dashboard_voice.transcribe_audio", lambda *args: invalid_result)
    result = speak(client, item["request_id"], owner, text="unused")
    assert result.status_code == 200, result.text
    assert result.json()["status"] == "uncertain"
    assert result.json()["confirmation_id"] is None
    assert client.post(
        f"/api/v1/dashboard/connection-requests/{item['request_id']}/claim",
        json={"claim_secret": item["claim_secret"]},
    ).json()["status"] == "pending"


def test_mismatched_confirmation_does_not_authorize(setup_phone, monkeypatch):
    client, enroll, request = setup_phone
    owner, device_id = enroll()
    item = request(device_id)
    words = iter(["approve this dashboard request", "confirm dashboard rejection"])
    monkeypatch.setattr("app.api.dashboard_voice.transcribe_audio", lambda *args: recognized(next(words)))
    first = speak(client, item["request_id"], owner, text="unused").json()
    result = speak(
        client, item["request_id"], owner, text="unused", stage="confirm",
        extra={"confirmation_id": first["confirmation_id"]},
    )
    assert result.status_code == 200
    assert result.json()["status"] == "uncertain"
    assert result.json()["reason"] == "mismatched_confirmation"
    assert client.post(
        f"/api/v1/dashboard/connection-requests/{item['request_id']}/claim",
        json={"claim_secret": item["claim_secret"]},
    ).json()["credentials"] is None


def test_confirmation_rejects_same_audio_recording_replay(setup_phone, monkeypatch):
    client, enroll, request = setup_phone
    owner, device_id = enroll()
    item = request(device_id)
    words = iter(["approve this dashboard request", "confirm dashboard approval"])
    monkeypatch.setattr("app.api.dashboard_voice.transcribe_audio", lambda *args: recognized(next(words)))
    first = speak(client, item["request_id"], owner, text="unused").json()
    replay = client.post(
        f"/api/v1/mobile/dashboard-connection-requests/{item['request_id']}/voice/confirm",
        headers=owner,
        data={"language": "en", "confirmation_id": first["confirmation_id"]},
        files={"audio": ("replay.webm", b"intent-audio", "audio/webm")},
    )
    assert replay.status_code == 200
    assert replay.json()["status"] == "uncertain"
    assert replay.json()["reason"] == "reused_audio"
    state = client.post(
        f"/api/v1/dashboard/connection-requests/{item['request_id']}/claim",
        json={"claim_secret": item["claim_secret"]},
    ).json()
    assert state["status"] == "pending" and state["credentials"] is None


def test_wrong_phone_and_unauthed_request_fail_before_stt(setup_phone, monkeypatch):
    client, enroll, request = setup_phone
    owner, device_id = enroll("Owner")
    other, _ = enroll("Other")
    item = request(device_id)
    called = []
    monkeypatch.setattr(
        "app.api.dashboard_voice.transcribe_audio", lambda *args: called.append(True)
    )
    assert speak(client, item["request_id"], other, text="unused").status_code == 404
    assert speak(client, item["request_id"], {}, text="unused").status_code in (401, 403)
    assert not called
    assert client.get(
        "/api/v1/mobile/dashboard-connection-requests", headers=owner
    ).json()["requests"][0]["request_id"] == item["request_id"]


def test_request_expires_during_transcription_and_cannot_approve(setup_phone, monkeypatch):
    client, enroll, request = setup_phone
    owner, device_id = enroll()
    item = request(device_id)
    now = datetime.now(timezone.utc)

    def complete(*args):
        monkeypatch.setattr(dashboard_access_service, "_now", lambda: now + timedelta(minutes=3))
        return recognized("approve this dashboard request")

    monkeypatch.setattr("app.api.dashboard_voice.transcribe_audio", complete)
    response = speak(client, item["request_id"], owner, text="unused")
    assert response.status_code == 409
    assert client.post(
        f"/api/v1/dashboard/connection-requests/{item['request_id']}/claim",
        json={"claim_secret": item["claim_secret"]},
    ).json()["status"] == "expired"


def test_wrong_confirmation_id_and_expired_challenge_fail(setup_phone, monkeypatch):
    client, enroll, request = setup_phone
    owner, device_id = enroll()
    item = request(device_id)
    monkeypatch.setattr(
        "app.api.dashboard_voice.transcribe_audio",
        lambda *args: recognized("approve this dashboard request"),
    )
    first = speak(client, item["request_id"], owner, text="unused").json()
    assert speak(
        client, item["request_id"], owner, text="unused", stage="confirm",
        extra={"confirmation_id": "vc_" + "z"*40},
    ).status_code == 409
    # A failed confirmation invalidates its challenge: fresh recording required.
    assert speak(
        client, item["request_id"], owner, text="unused", stage="confirm",
        extra={"confirmation_id": first["confirmation_id"]},
    ).status_code == 409


def test_invalid_media_type_and_oversized_audio_rejected(setup_phone, monkeypatch):
    client, enroll, request = setup_phone
    owner, device_id = enroll()
    item = request(device_id)
    mime = client.post(
        f"/api/v1/mobile/dashboard-connection-requests/{item['request_id']}/voice/interpret",
        headers=owner, data={"language": "en"},
        files={"audio": ("evil.txt", b"oops", "text/plain")},
    )
    assert mime.status_code == 415
    too_big = client.post(
        f"/api/v1/mobile/dashboard-connection-requests/{item['request_id']}/voice/interpret",
        headers=owner, data={"language": "en"},
        files={"audio": ("a.webm", b"x"*(4*1024*1024+1), "audio/webm")},
    )
    assert too_big.status_code == 413


def test_french_explicit_commands_and_generic_yes_rejected():
    assert classify("J'autorise cette demande", stage="intent", language="fr") == "approve"
    assert classify("Je refuse cette demande", stage="intent", language="fr") == "reject"
    assert classify("Je confirme l'autorisation", stage="confirmation", language="fr") == "approve"
    assert classify("Je confirme le refus", stage="confirmation", language="fr") == "reject"
    for utterance in ("oui", "yes", "okay", "non", "maybe", "approve or reject"):
        assert classify(utterance, stage="intent", language="en") is None
    assert sufficient_evidence(recognized("approve this dashboard request"), "en")
    assert not sufficient_evidence(recognized("approve this dashboard request", language="fr"), "en")


def test_dashboard_voice_model_floor_accepts_observed_human_score_without_weakening_other_gates():
    from app.api.dashboard_voice import DASHBOARD_VOICE_LOGPROB_FLOOR

    sample = recognized(
        "Approve this dashboard request", logprob=-0.637,
        max_no_speech_prob=0.023, max_compression_ratio=0.789,
        duration_seconds=4.117,
    )
    assert sufficient_evidence(sample, "en", DASHBOARD_VOICE_LOGPROB_FLOOR)
    assert classify(sample["text"], stage="intent", language="en") == "approve"
    assert not sufficient_evidence(recognized("approve this dashboard request", logprob=-0.701), "en", DASHBOARD_VOICE_LOGPROB_FLOOR)
    assert not sufficient_evidence(recognized("approve this dashboard request", max_no_speech_prob=0.8), "en", DASHBOARD_VOICE_LOGPROB_FLOOR)
    assert classify("yes", stage="intent", language="en") is None
    assert classify("don't approve this dashboard request", stage="intent", language="en") is None


def test_voice_rejects_worker_that_did_not_use_the_requested_small_model(setup_phone, monkeypatch):
    client, enroll, request = setup_phone
    owner, device_id = enroll()
    item = request(device_id)
    wrong_model = recognized("approve this dashboard request", model="base")
    monkeypatch.setattr("app.api.dashboard_voice.transcribe_audio", lambda *args: wrong_model)
    response = speak(client, item["request_id"], owner, text="unused")
    assert response.status_code == 503
    assert speak(
        client, item["request_id"], owner, text="unused", stage="confirm",
        extra={"confirmation_id": "x" * 32},
    ).status_code == 409


def test_routes_are_published_with_multipart_and_no_session_dependency(setup_phone):
    client, _, _ = setup_phone
    paths = client.get("/openapi.json").json()["paths"]
    for suffix in ("interpret", "confirm"):
        path = f"/api/v1/mobile/dashboard-connection-requests/{{request_id}}/voice/{suffix}"
        assert path in paths
        method = paths[path]["post"]
        assert "multipart/form-data" in method["requestBody"]["content"]
        # Voice approval has only mobile bearer auth and no session parameter.
        assert all(param["name"] != "session_id" for param in method.get("parameters", []))
