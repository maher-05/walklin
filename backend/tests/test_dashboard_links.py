from datetime import datetime, timedelta, timezone
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import AsyncMock

from fastapi.testclient import TestClient

from app.api.sessions import SessionResponse, SessionStatus, sessions
from app.core.dashboard_links import dashboard_link_service
from app.streaming.manager import stream_manager
from tests.conftest import pair_client


def create_session(client: TestClient, headers: dict[str, str], device_id: str) -> str:
    response = client.post(
        "/api/v1/sessions",
        headers=headers,
        json={"device_id": device_id, "language": "en", "source_type": "phone"},
    )
    assert response.status_code == 201
    return response.json()["session_id"]


def link_dashboard(
    client: TestClient, mobile_headers: dict[str, str], dashboard_headers: dict[str, str]
) -> dict:
    requested = client.post("/api/v1/dashboard/link-requests", headers=dashboard_headers)
    assert requested.status_code == 201
    code = requested.json()["approval_code"]
    preview = client.post(
        "/api/v1/mobile/dashboard-links/preview",
        headers=mobile_headers,
        json={"approval_code": code},
    )
    assert preview.status_code == 200
    approved = client.post(
        "/api/v1/mobile/dashboard-links/approve",
        headers=mobile_headers,
        json={"approval_code": code},
    )
    assert approved.status_code == 201
    return approved.json()


def test_link_request_roles_privacy_and_regeneration(client: TestClient) -> None:
    mobile_headers, _ = pair_client(client, "mobile", "phone")
    dashboard_headers, _ = pair_client(client, "dashboard", "dashboard-a")
    other_dashboard_headers, _ = pair_client(client, "dashboard", "dashboard-b")

    assert client.post("/api/v1/dashboard/link-requests", headers=mobile_headers).status_code == 403
    first = client.post("/api/v1/dashboard/link-requests", headers=dashboard_headers)
    assert first.status_code == 201
    assert first.json()["approval_code"].isdigit()
    assert len(first.json()["approval_code"]) == 8
    assert client.get(
        f"/api/v1/dashboard/link-requests/{first.json()['request_id']}",
        headers=other_dashboard_headers,
    ).status_code == 404
    second = client.post("/api/v1/dashboard/link-requests", headers=dashboard_headers)
    assert second.status_code == 201
    expired = client.post(
        "/api/v1/mobile/dashboard-links/preview",
        headers=mobile_headers,
        json={"approval_code": first.json()["approval_code"]},
    )
    assert expired.status_code == 400
    assert expired.json()["detail"]["code"] == "invalid_or_expired_approval_code"


def test_preview_then_approval_grants_only_linked_dashboard_discovery(client: TestClient) -> None:
    mobile_headers, mobile_id = pair_client(client, "mobile", "phone-a")
    dashboard_headers, dashboard_id = pair_client(client, "dashboard", "dashboard-a")
    other_dashboard_headers, _ = pair_client(client, "dashboard", "dashboard-b")
    session_id = create_session(client, mobile_headers, mobile_id)

    request = client.post("/api/v1/dashboard/link-requests", headers=dashboard_headers).json()
    assert client.post(
        "/api/v1/mobile/dashboard-links/approve",
        headers=mobile_headers,
        json={"approval_code": request["approval_code"]},
    ).status_code == 400
    assert client.get("/api/v1/dashboard/active-sessions", headers=dashboard_headers).json() == {"sessions": []}

    preview = client.post(
        "/api/v1/mobile/dashboard-links/preview",
        headers=mobile_headers,
        json={"approval_code": request["approval_code"]},
    )
    assert preview.status_code == 200
    assert preview.json()["dashboard_device_id"] == dashboard_id
    approved = client.post(
        "/api/v1/mobile/dashboard-links/approve",
        headers=mobile_headers,
        json={"approval_code": request["approval_code"]},
    )
    assert approved.status_code == 201
    assert client.post(
        "/api/v1/mobile/dashboard-links/approve",
        headers=mobile_headers,
        json={"approval_code": request["approval_code"]},
    ).status_code == 400

    discovery = client.get("/api/v1/dashboard/active-sessions", headers=dashboard_headers)
    assert discovery.status_code == 200
    assert discovery.json()["sessions"][0]["session_id"] == session_id
    assert discovery.json()["sessions"][0]["stream_state"] == "waiting_for_publisher"
    assert client.get("/api/v1/dashboard/active-sessions", headers=other_dashboard_headers).json() == {"sessions": []}
    assert client.get("/api/v1/dashboard/active-sessions", headers=mobile_headers).status_code == 403


def test_existing_session_routes_hide_unlinked_sessions(client: TestClient) -> None:
    mobile_headers, mobile_id = pair_client(client, "mobile", "phone")
    dashboard_headers, _ = pair_client(client, "dashboard", "linked")
    other_headers, _ = pair_client(client, "dashboard", "unlinked")
    session_id = create_session(client, mobile_headers, mobile_id)
    viewer_offer = {"session_id": session_id, "role": "viewer", "type": "offer", "sdp": "m=video"}

    assert client.get(f"/api/v1/sessions/{session_id}", headers=other_headers).status_code == 404
    assert client.get(f"/api/v1/webrtc/sessions/{session_id}/stats", headers=other_headers).status_code == 404
    assert client.post("/api/v1/webrtc/offer", headers=other_headers, json=viewer_offer).status_code == 404

    link_dashboard(client, mobile_headers, dashboard_headers)
    assert client.get(f"/api/v1/sessions/{session_id}", headers=dashboard_headers).status_code == 200
    # Authorization passed; this deliberately malformed SDP now reaches the
    # existing WebRTC validation path rather than being hidden as a 404.
    assert client.post("/api/v1/webrtc/offer", headers=dashboard_headers, json=viewer_offer).status_code == 400


def test_link_lists_ordering_and_expiration(client: TestClient, monkeypatch) -> None:
    mobile_headers, _ = pair_client(client, "mobile", "phone")
    dashboard_headers, _ = pair_client(client, "dashboard", "dashboard")
    link = link_dashboard(client, mobile_headers, dashboard_headers)
    assert client.get("/api/v1/mobile/dashboard-links", headers=mobile_headers).json()["links"][0]["link_id"] == link["link_id"]
    assert client.get("/api/v1/dashboard/links", headers=dashboard_headers).json()["links"][0]["link_id"] == link["link_id"]

    pending = client.post("/api/v1/dashboard/link-requests", headers=dashboard_headers).json()
    now = datetime.now(timezone.utc)
    monkeypatch.setattr(dashboard_link_service, "_now", lambda: now + timedelta(minutes=4))
    response = client.post(
        "/api/v1/mobile/dashboard-links/preview",
        headers=mobile_headers,
        json={"approval_code": pending["approval_code"]},
    )
    assert response.status_code == 400
    assert response.json()["detail"]["code"] == "invalid_or_expired_approval_code"


def test_preview_is_bound_to_one_phone_and_approval_is_atomic(client: TestClient) -> None:
    first_headers, _ = pair_client(client, "mobile", "phone-a")
    second_headers, _ = pair_client(client, "mobile", "phone-b")
    dashboard_headers, _ = pair_client(client, "dashboard", "dashboard")
    requested = client.post("/api/v1/dashboard/link-requests", headers=dashboard_headers).json()
    code = requested["approval_code"]
    assert client.post(
        "/api/v1/mobile/dashboard-links/preview",
        headers=first_headers,
        json={"approval_code": code},
    ).status_code == 200
    # A second device cannot inherit the first phone's preview authorization.
    assert client.post(
        "/api/v1/mobile/dashboard-links/approve",
        headers=second_headers,
        json={"approval_code": code},
    ).status_code == 400

    def approve() -> int:
        return client.post(
            "/api/v1/mobile/dashboard-links/approve",
            headers=first_headers,
            json={"approval_code": code},
        ).status_code

    with ThreadPoolExecutor(max_workers=2) as executor:
        statuses = list(executor.map(lambda _: approve(), range(2)))
    assert statuses.count(201) == 1
    assert statuses.count(400) == 1


def test_invalid_code_attempts_are_throttled(client: TestClient) -> None:
    mobile_headers, _ = pair_client(client, "mobile", "phone")
    for _ in range(8):
        response = client.post(
            "/api/v1/mobile/dashboard-links/preview",
            headers=mobile_headers,
            json={"approval_code": "00000000"},
        )
        assert response.status_code == 400
    blocked = client.post(
        "/api/v1/mobile/dashboard-links/preview",
        headers=mobile_headers,
        json={"approval_code": "00000000"},
    )
    assert blocked.status_code == 429


def test_revocation_removes_access_and_closes_only_target_dashboard_viewers(client: TestClient, monkeypatch) -> None:
    mobile_headers, mobile_id = pair_client(client, "mobile", "phone")
    dashboard_headers, dashboard_id = pair_client(client, "dashboard", "dashboard")
    session_id = create_session(client, mobile_headers, mobile_id)
    link = link_dashboard(client, mobile_headers, dashboard_headers)
    close = AsyncMock()
    monkeypatch.setattr(stream_manager, "close_viewers_for_dashboard", close)

    revoked = client.delete(
        f"/api/v1/mobile/dashboard-links/{link['link_id']}", headers=mobile_headers
    )
    assert revoked.status_code == 204
    close.assert_awaited_once_with({session_id}, dashboard_id)
    assert client.get("/api/v1/dashboard/active-sessions", headers=dashboard_headers).json() == {"sessions": []}
    assert client.get(f"/api/v1/sessions/{session_id}", headers=dashboard_headers).status_code == 404
    assert mobile_id not in dashboard_link_service._mobile_links
    assert dashboard_id not in dashboard_link_service._dashboard_links
    assert client.delete(
        f"/api/v1/mobile/dashboard-links/{link['link_id']}", headers=mobile_headers
    ).status_code == 404


def test_discovery_ready_ordering_and_ended_sessions(client: TestClient, monkeypatch) -> None:
    mobile_headers, mobile_id = pair_client(client, "mobile", "phone")
    dashboard_headers, _ = pair_client(client, "dashboard", "dashboard")
    first = create_session(client, mobile_headers, mobile_id)
    second = create_session(client, mobile_headers, mobile_id)
    sessions[first].started_at = datetime(2026, 1, 1, tzinfo=timezone.utc)
    sessions[second].started_at = datetime(2026, 1, 2, tzinfo=timezone.utc)
    link_dashboard(client, mobile_headers, dashboard_headers)
    monkeypatch.setattr(
        stream_manager,
        "publisher_state",
        lambda session_id: "ready" if session_id == second else "waiting_for_publisher",
    )
    response = client.get("/api/v1/dashboard/active-sessions", headers=dashboard_headers)
    assert [item["session_id"] for item in response.json()["sessions"]] == [second, first]
    assert response.json()["sessions"][0]["stream_state"] == "ready"
    sessions[first].status = SessionStatus.ENDED
    assert [item["session_id"] for item in client.get("/api/v1/dashboard/active-sessions", headers=dashboard_headers).json()["sessions"]] == [second]


def test_link_service_openapi_routes_are_registered(client: TestClient) -> None:
    paths = client.get("/openapi.json").json()["paths"]
    for path in (
        "/api/v1/dashboard/link-requests",
        "/api/v1/mobile/dashboard-links/preview",
        "/api/v1/mobile/dashboard-links/approve",
        "/api/v1/dashboard/active-sessions",
    ):
        assert path in paths
