"""Phone-controlled dashboard access without six- or eight-digit codes."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException, Request
from fastapi.testclient import TestClient

from app.api.dashboard_access import _require_local_dashboard
from app.api.sessions import sessions
from app.core.auth import pairing_service
from app.core.dashboard_access import dashboard_access_service
from app.streaming.manager import stream_manager


@pytest.fixture
def prepared(client: TestClient, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("WALKLIN_MOBILE_AUTO_ENROLL_ENABLED", "1")
    monkeypatch.setenv("WALKLIN_DASHBOARD_CODE_FREE_ENABLED", "1")
    # TestClient's special "testclient" peer is not a real RFC1918 address.
    # Test the real LAN gate independently below, but don't bypass roles.
    monkeypatch.setattr("app.api.pairing._require_trusted_phone_peer", lambda _: "127.0.0.1")
    monkeypatch.setattr("app.api.dashboard_access._require_local_dashboard", lambda _: "127.0.0.1")

    def enroll(name: str) -> tuple[dict[str, str], str]:
        response = client.post(
            "/api/v1/pairing/mobile/auto-enroll", json={"device_name": name}
        )
        assert response.status_code == 201, response.text
        data = response.json()
        return {"Authorization": f"Bearer {data['access_token']}"}, data["device_id"]

    return client, enroll


def request_connection(client: TestClient, target: str, name: str = "Mario Dashboard"):
    return client.post(
        "/api/v1/dashboard/connection-requests",
        json={"mobile_device_id": target, "dashboard_name": name},
    )


def test_no_code_flow_creates_credential_only_after_phone_approval(prepared, monkeypatch):
    client, enroll = prepared
    phone_headers, mobile_id = enroll("Samsung")
    second_headers, second_id = enroll("Other phone")
    session = client.post(
        "/api/v1/sessions", headers=phone_headers,
        json={"device_id": mobile_id, "language": "en"},
    )
    assert session.status_code == 201
    session_id = session.json()["session_id"]

    phones = client.get("/api/v1/dashboard/available-phones")
    assert phones.status_code == 200
    available = phones.json()["phones"]
    assert {item["device_id"] for item in available} == {mobile_id, second_id}
    assert all("access_token" not in item for item in available)
    assert next(item for item in available if item["device_id"] == mobile_id)["session_active"] is True

    requested = request_connection(client, mobile_id)
    assert requested.status_code == 201, requested.text
    data = requested.json()
    assert data["status"] == "pending"
    assert "approval_code" not in data and "pairing_code" not in data
    assert len(data["claim_secret"]) > 32  # browser-private, not a person-facing code

    claim_path = f"/api/v1/dashboard/connection-requests/{data['request_id']}/claim"
    claim_body = {"claim_secret": data["claim_secret"]}
    before = client.post(claim_path, json=claim_body)
    assert before.status_code == 200
    assert before.json()["status"] == "pending"
    assert before.json()["credentials"] is None

    phone_inbox = client.get("/api/v1/mobile/dashboard-connection-requests", headers=phone_headers)
    assert phone_inbox.status_code == 200
    assert phone_inbox.json()["requests"][0]["dashboard_name"] == "Mario Dashboard"
    assert "claim_secret" not in str(phone_inbox.json())
    assert client.get(
        "/api/v1/mobile/dashboard-connection-requests", headers=second_headers
    ).json() == {"requests": []}

    # The wrong phone cannot approve an otherwise valid request.
    denied = client.post(
        f"/api/v1/mobile/dashboard-connection-requests/{data['request_id']}/approve",
        headers=second_headers,
    )
    assert denied.status_code == 404
    assert client.post(claim_path, json=claim_body).json()["status"] == "pending"

    approved = client.post(
        f"/api/v1/mobile/dashboard-connection-requests/{data['request_id']}/approve",
        headers=phone_headers,
    )
    assert approved.status_code == 201
    link_id = approved.json()["link_id"]

    claimed = client.post(claim_path, json=claim_body)
    assert claimed.status_code == 200
    credential = claimed.json()["credentials"]
    assert claimed.json()["status"] == "approved"
    assert claimed.json()["link_id"] == link_id
    assert credential["token_type"] == "bearer"
    assert pairing_service.authenticate(credential["access_token"]).client_type == "dashboard"
    dashboard_headers = {"Authorization": f"Bearer {credential['access_token']}"}

    assert client.post(claim_path, json=claim_body).status_code == 409
    assert client.get("/api/v1/dashboard/active-sessions", headers=dashboard_headers).json()["sessions"][0]["session_id"] == session_id
    assert client.get(f"/api/v1/sessions/{session_id}", headers=dashboard_headers).status_code == 200

    viewer = client.post(
        "/api/v1/webrtc/offer", headers=dashboard_headers,
        json={"session_id": session_id, "role": "viewer", "sdp": "m=video", "type": "offer"},
    )
    # Authorization succeeds; intentionally invalid SDP is then rejected by WebRTC.
    assert viewer.status_code == 400

    close = AsyncMock()
    monkeypatch.setattr(stream_manager, "close_viewers_for_dashboard", close)
    revoked = client.delete(
        f"/api/v1/mobile/dashboard-links/{link_id}", headers=phone_headers
    )
    assert revoked.status_code == 204
    close.assert_awaited_once()
    assert client.get("/api/v1/dashboard/active-sessions", headers=dashboard_headers).json() == {"sessions": []}
    assert client.get(f"/api/v1/sessions/{session_id}", headers=dashboard_headers).status_code == 404


def test_phone_rejects_and_browser_cannot_claim(prepared):
    client, enroll = prepared
    phone, device_id = enroll("Samsung")
    data = request_connection(client, device_id).json()
    response = client.post(
        f"/api/v1/mobile/dashboard-connection-requests/{data['request_id']}/reject",
        headers=phone,
    )
    assert response.status_code == 204
    polled = client.post(
        f"/api/v1/dashboard/connection-requests/{data['request_id']}/claim",
        json={"claim_secret": data["claim_secret"]},
    )
    assert polled.json()["status"] == "rejected"
    assert polled.json()["credentials"] is None
    assert client.post(
        f"/api/v1/mobile/dashboard-connection-requests/{data['request_id']}/approve",
        headers=phone,
    ).status_code == 409


def test_wrong_claim_secret_or_requester_peer_rejected(prepared, monkeypatch):
    client, enroll = prepared
    phone, device_id = enroll("Samsung")
    data = request_connection(client, device_id).json()
    path = f"/api/v1/dashboard/connection-requests/{data['request_id']}/claim"
    assert client.post(path, json={"claim_secret": "x" * 40}).status_code == 403
    monkeypatch.setattr("app.api.dashboard_access._require_local_dashboard", lambda _: "192.168.1.22")
    assert client.post(path, json={"claim_secret": data["claim_secret"]}).status_code == 403


def test_expired_request_is_not_approvable(prepared, monkeypatch):
    client, enroll = prepared
    phone, device_id = enroll("Samsung")
    data = request_connection(client, device_id).json()
    now = datetime.now(timezone.utc)
    monkeypatch.setattr(dashboard_access_service, "_now", lambda: now + timedelta(minutes=3))
    assert client.get("/api/v1/mobile/dashboard-connection-requests", headers=phone).json() == {"requests": []}
    assert client.post(
        f"/api/v1/mobile/dashboard-connection-requests/{data['request_id']}/approve",
        headers=phone,
    ).status_code == 409
    claim = client.post(
        f"/api/v1/dashboard/connection-requests/{data['request_id']}/claim",
        json={"claim_secret": data["claim_secret"]},
    )
    assert claim.json()["status"] == "expired"


def test_abandoned_approved_request_expires_and_removes_unused_link(prepared, monkeypatch):
    client, enroll = prepared
    phone, mobile_id = enroll("Samsung")
    created = request_connection(client, mobile_id).json()
    approval = client.post(
        f"/api/v1/mobile/dashboard-connection-requests/{created['request_id']}/approve",
        headers=phone,
    )
    assert approval.status_code == 201
    link_id = approval.json()["link_id"]
    assert client.get(
        "/api/v1/mobile/dashboard-links", headers=phone
    ).json()["links"][0]["link_id"] == link_id
    now = datetime.now(timezone.utc)
    monkeypatch.setattr(dashboard_access_service, "_now", lambda: now + timedelta(minutes=3))
    claimed = client.post(
        f"/api/v1/dashboard/connection-requests/{created['request_id']}/claim",
        json={"claim_secret": created["claim_secret"]},
    )
    assert claimed.status_code == 200
    assert claimed.json()["status"] == "expired"
    assert claimed.json()["credentials"] is None
    assert client.get(
        "/api/v1/mobile/dashboard-links", headers=phone
    ).json()["links"] == []


def test_browser_can_cancel_pending_request(prepared):
    client, enroll = prepared
    phone, device_id = enroll("Samsung")
    data = request_connection(client, device_id).json()
    cancelled = client.post(
        f"/api/v1/dashboard/connection-requests/{data['request_id']}/cancel",
        json={"claim_secret": data["claim_secret"]},
    )
    assert cancelled.status_code == 204
    assert client.get("/api/v1/mobile/dashboard-connection-requests", headers=phone).json() == {"requests": []}


def test_unauthenticated_and_unlinked_clients_cannot_view_phone(prepared):
    client, enroll = prepared
    phone, mobile_id = enroll("Samsung")
    response = client.post("/api/v1/sessions", headers=phone, json={"device_id": mobile_id, "language": "en"})
    assert response.status_code == 201
    session_id = response.json()["session_id"]
    assert client.get(f"/api/v1/sessions/{session_id}").status_code in (401, 403)
    assert client.get(f"/api/v1/dashboard/active-sessions").status_code in (401, 403)
    assert client.get("/api/v1/mobile/dashboard-connection-requests").status_code in (401, 403)


def test_dashboard_requests_are_rate_limited(prepared):
    client, enroll = prepared
    _, device_id = enroll("Samsung")
    for _ in range(4):
        assert request_connection(client, device_id).status_code == 201
    assert request_connection(client, device_id).status_code == 429


@pytest.mark.parametrize("address", ["127.0.0.1", "::1", "192.168.0.10", "172.18.0.5", "10.0.0.4"])
def test_trusted_lan_dashboard_peer(address, monkeypatch):
    monkeypatch.setenv("WALKLIN_DASHBOARD_CODE_FREE_ENABLED", "1")
    request = Request({
        "type": "http", "method": "GET", "path": "/dashboard/available-phones",
        "client": (address, 52115), "headers": [],
    })
    assert _require_local_dashboard(request) == address


@pytest.mark.parametrize("address", ["8.8.8.8", "203.0.113.10", "169.254.1.1", "not-an-ip"])
def test_untrusted_dashboard_peer_rejected(address, monkeypatch):
    monkeypatch.setenv("WALKLIN_DASHBOARD_CODE_FREE_ENABLED", "1")
    request = Request({
        "type": "http", "method": "GET", "path": "/dashboard/available-phones",
        "client": (address, 52115), "headers": [(b"x-forwarded-for", b"192.168.1.2")],
    })
    with pytest.raises(HTTPException) as denied:
        _require_local_dashboard(request)
    assert denied.value.status_code == 403


def test_disable_switch_refuses_public_request(monkeypatch):
    monkeypatch.setenv("WALKLIN_DASHBOARD_CODE_FREE_ENABLED", "0")
    request = Request({
        "type": "http", "method": "GET", "path": "/dashboard/available-phones",
        "client": ("127.0.0.1", 52115), "headers": [],
    })
    with pytest.raises(HTTPException) as denied:
        _require_local_dashboard(request)
    assert denied.value.status_code == 403


def test_code_free_routes_registered(prepared):
    client, _ = prepared
    paths = client.get("/openapi.json").json()["paths"]
    for route in (
        "/api/v1/dashboard/available-phones",
        "/api/v1/dashboard/connection-requests",
        "/api/v1/dashboard/connection-requests/{request_id}/claim",
        "/api/v1/dashboard/connection-requests/{request_id}/cancel",
        "/api/v1/mobile/dashboard-connection-requests",
        "/api/v1/mobile/dashboard-connection-requests/{request_id}/approve",
        "/api/v1/mobile/dashboard-connection-requests/{request_id}/reject",
    ):
        assert route in paths
