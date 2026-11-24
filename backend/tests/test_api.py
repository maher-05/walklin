from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock

from fastapi.testclient import TestClient

from app.core import auth
from app.streaming.manager import stream_manager
from tests.conftest import pair_client


def create_mobile_session(client: TestClient) -> tuple[dict[str, str], str, str]:
    headers, device_id = pair_client(client, "mobile", "test-phone")
    response = client.post(
        "/api/v1/sessions",
        json={"device_id": device_id, "language": "en"},
        headers=headers,
    )
    assert response.status_code == 201
    return headers, device_id, response.json()["session_id"]


def authorize_dashboard(
    client: TestClient, mobile_headers: dict[str, str], dashboard_headers: dict[str, str]
) -> None:
    request = client.post("/api/v1/dashboard/link-requests", headers=dashboard_headers)
    assert request.status_code == 201
    code = request.json()["approval_code"]
    assert client.post(
        "/api/v1/mobile/dashboard-links/preview",
        json={"approval_code": code},
        headers=mobile_headers,
    ).status_code == 200
    assert client.post(
        "/api/v1/mobile/dashboard-links/approve",
        json={"approval_code": code},
        headers=mobile_headers,
    ).status_code == 201


def test_lifespan_health_and_development_pages(client: TestClient) -> None:
    health = client.get("/api/v1/health")

    assert health.status_code == 200
    assert health.json() == {
        "service": "walklin-backend",
        "status": "ok",
        "version": "0.1.0",
    }
    assert client.get("/dev/webrtc-test").status_code == 200
    assert client.get("/api/v1/webrtc/viewer-test").status_code == 200


def test_pairing_accepts_roles_and_rejects_bad_code(client: TestClient) -> None:
    bad_response = client.post(
        "/api/v1/pairing/exchange",
        json={
            "pairing_code": "000000",
            "device_name": "bad-client",
            "client_type": "mobile",
        },
    )

    assert bad_response.status_code == 401
    mobile_headers, mobile_device = pair_client(client, "mobile", "test-phone")
    dashboard_headers, dashboard_device = pair_client(
        client, "dashboard", "test-dashboard"
    )

    assert mobile_headers["Authorization"].startswith("Bearer ")
    assert dashboard_headers["Authorization"].startswith("Bearer ")
    assert mobile_device != dashboard_device


def test_pairing_rejects_consumed_and_expired_codes(client: TestClient, monkeypatch) -> None:
    monkeypatch.setattr(auth.secrets, "randbelow", lambda _: 654321)
    path = "/api/v1/pairing/exchange"
    payload = {"pairing_code": "123456", "device_name": "test-phone", "client_type": "mobile"}
    assert client.post(path, json=payload).status_code == 200
    reused = client.post(path, json=payload)
    assert reused.status_code == 401
    assert reused.json()["detail"] == "Invalid pairing code."

    monkeypatch.setattr(auth.pairing_service, "_code_expires_at", datetime.now(timezone.utc) - timedelta(seconds=1))
    expired = client.post(path, json={**payload, "pairing_code": "654321"})
    assert expired.status_code == 401
    assert "Pairing code expired" in expired.json()["detail"]


def test_session_authentication_ownership_and_termination(client: TestClient) -> None:
    missing_token = client.post(
        "/api/v1/sessions", json={"device_id": "unknown", "language": "en"}
    )
    assert missing_token.status_code == 401

    mobile_headers, device_id, session_id = create_mobile_session(client)
    invalid_token = client.get(
        f"/api/v1/sessions/{session_id}",
        headers={"Authorization": "Bearer invalid"},
    )
    assert invalid_token.status_code == 401

    wrong_device = client.post(
        "/api/v1/sessions",
        json={"device_id": "other-device", "language": "en"},
        headers=mobile_headers,
    )
    assert wrong_device.status_code == 403
    assert device_id

    dashboard_headers, _ = pair_client(client, "dashboard", "test-dashboard")
    authorize_dashboard(client, mobile_headers, dashboard_headers)
    assert client.get(
        f"/api/v1/sessions/{session_id}", headers=dashboard_headers
    ).status_code == 200
    assert client.post(
        f"/api/v1/sessions/{session_id}/end", headers=dashboard_headers
    ).status_code == 403

    ended = client.post(
        f"/api/v1/sessions/{session_id}/end", headers=mobile_headers
    )
    assert ended.status_code == 200
    assert ended.json()["status"] == "ended"
    assert ended.json()["ended_at"] is not None


def test_webrtc_routes_enforce_roles_and_validate_sdp(client: TestClient) -> None:
    mobile_headers, _, session_id = create_mobile_session(client)
    dashboard_headers, _ = pair_client(client, "dashboard", "test-dashboard")
    offer = {"session_id": session_id, "sdp": "v=0", "type": "offer"}

    assert client.post(
        "/api/v1/webrtc/offer", json={**offer, "role": "publisher"}
    ).status_code == 401
    assert client.post(
        "/api/v1/webrtc/offer",
        json={**offer, "role": "publisher"},
        headers=dashboard_headers,
    ).status_code == 403
    assert client.post(
        "/api/v1/webrtc/offer",
        json={**offer, "role": "viewer"},
        headers=mobile_headers,
    ).status_code == 403
    assert client.post(
        "/api/v1/webrtc/offer",
        json={**offer, "role": "publisher"},
        headers=mobile_headers,
    ).status_code == 422


def test_stream_stats_and_viewer_disconnect_authorization(
    client: TestClient,
    monkeypatch,
) -> None:
    mobile_headers, _, session_id = create_mobile_session(client)
    dashboard_headers, dashboard_device = pair_client(
        client, "dashboard", "test-dashboard"
    )
    authorize_dashboard(client, mobile_headers, dashboard_headers)

    assert client.get(
        f"/api/v1/webrtc/sessions/{session_id}/stats", headers=dashboard_headers
    ).status_code == 404
    assert client.delete(
        f"/api/v1/webrtc/sessions/{session_id}/viewers/viewer-1",
        headers=mobile_headers,
    ).status_code == 403

    close_viewer = AsyncMock()
    monkeypatch.setattr(stream_manager, "close_viewer", close_viewer)
    response = client.delete(
        f"/api/v1/webrtc/sessions/{session_id}/viewers/viewer-1",
        headers=dashboard_headers,
    )

    assert response.status_code == 204
    close_viewer.assert_awaited_once_with(
        session_id,
        "viewer-1",
        requester_device_id=dashboard_device,
    )
