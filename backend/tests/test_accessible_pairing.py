"""No-code phone onboarding and unchanged dashboard pairing."""
from __future__ import annotations

import hashlib
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException, Request

from app.api.pairing import (
    AutoEnrollMobileRequest,
    _require_trusted_phone_peer,
    auto_enroll_mobile,
)
from app.core.auth import PairingService
from app.main import app


def request(ip: str, *, origin: str | None = None, xff: str | None = None) -> Request:
    headers = []
    if origin is not None:
        headers.append((b"origin", origin.encode()))
    if xff is not None:
        headers.append((b"x-forwarded-for", xff.encode()))
    return Request({
        "type": "http", "method": "POST",
        "path": "/api/v1/pairing/mobile/auto-enroll",
        "client": (ip, 54221), "headers": headers,
    })


def test_mobile_enrollment_issues_mobile_only_bearer_without_code() -> None:
    service = PairingService()
    token, client = service.enroll_mobile("Samsung Walklin", "192.168.1.105")
    assert token and len(token) > 32
    assert client.device_name == "Samsung Walklin"
    assert client.device_id.startswith("dev_")
    assert client.client_type == "mobile"
    assert client.expires_at > datetime.now(timezone.utc)
    assert service.authenticate(token) == client


@pytest.mark.parametrize("ip", ["127.0.0.1", "::1", "192.168.1.12", "10.2.3.4", "172.20.3.4"])
def test_local_peer_allowed(ip: str) -> None:
    assert _require_trusted_phone_peer(request(ip)) == ip


@pytest.mark.parametrize("ip", ["8.8.8.8", "169.254.5.1", "172.32.5.1", "203.0.113.55", "not-an-ip"])
def test_public_and_untrusted_peers_denied(ip: str) -> None:
    with pytest.raises(HTTPException) as denied:
        _require_trusted_phone_peer(request(ip))
    assert denied.value.status_code == 403


def test_forwarded_ip_is_not_trusted() -> None:
    with pytest.raises(HTTPException) as denied:
        _require_trusted_phone_peer(request("8.8.8.8", xff="192.168.1.5"))
    assert denied.value.status_code == 403


def test_web_browser_origin_is_denied() -> None:
    with pytest.raises(HTTPException) as denied:
        _require_trusted_phone_peer(request("192.168.1.5", origin="https://example.org"))
    assert denied.value.status_code == 403


def test_auto_enrollment_flag_blocks_non_hybrid_installations(monkeypatch) -> None:
    monkeypatch.setenv("WALKLIN_MOBILE_AUTO_ENROLL_ENABLED", "0")
    with pytest.raises(HTTPException) as denied:
        auto_enroll_mobile(AutoEnrollMobileRequest(device_name="Phone"), request("127.0.0.1"))
    assert denied.value.status_code == 403


def test_phone_auto_enrollment_api_response(monkeypatch) -> None:
    service = PairingService()
    monkeypatch.setenv("WALKLIN_MOBILE_AUTO_ENROLL_ENABLED", "1")
    monkeypatch.setattr("app.api.pairing.pairing_service", service)
    result = auto_enroll_mobile(AutoEnrollMobileRequest(device_name="Samsung"), request("192.168.1.5"))
    assert result.token_type == "bearer"
    assert result.expires_in_seconds == 8 * 3600
    assert service.authenticate(result.access_token).client_type == "mobile"
    assert result.device_id.startswith("dev_")


def test_rapid_enrollment_is_limited_per_peer() -> None:
    service = PairingService()
    for _ in range(5):
        service.enroll_mobile("Samsung", "192.168.1.5")
    with pytest.raises(HTTPException) as denied:
        service.enroll_mobile("Samsung", "192.168.1.5")
    assert denied.value.status_code == 429
    # Different LAN devices can still enroll within the global bound.
    token, _ = service.enroll_mobile("Second phone", "192.168.1.6")
    assert token


def test_global_enrollment_bound() -> None:
    service = PairingService()
    for last_octet in range(1, 31):
        service.enroll_mobile("Phone", f"192.168.2.{last_octet}")
    with pytest.raises(HTTPException) as denied:
        service.enroll_mobile("Phone", "192.168.2.31")
    assert denied.value.status_code == 429


def test_backend_restart_revokes_enrolled_credentials() -> None:
    service = PairingService()
    token, _ = service.enroll_mobile("Phone", "192.168.1.5")
    service.start()
    with pytest.raises(HTTPException) as denied:
        service.authenticate(token)
    assert denied.value.status_code == 401


def test_dashboard_six_digit_exchange_still_works() -> None:
    service = PairingService()
    with service._lock:
        service._code_hash = hashlib.sha256(b"123456").digest()
        service._code_expires_at = datetime.now(timezone.utc) + timedelta(minutes=10)
    token, client = service.exchange("123456", "Dashboard browser", "dashboard")
    assert client.client_type == "dashboard"
    assert service.authenticate(token) == client


def test_dashboard_link_approval_and_revocation_routes_unchanged() -> None:
    paths = app.openapi()["paths"]
    assert "/api/v1/pairing/exchange" in paths
    assert "/api/v1/pairing/mobile/auto-enroll" in paths
    assert "/api/v1/dashboard/link-requests" in paths
    assert "/api/v1/mobile/dashboard-links/preview" in paths
    assert "/api/v1/mobile/dashboard-links/approve" in paths
    assert "/api/v1/mobile/dashboard-links/{link_id}" in paths
    assert "/api/v1/pairing/requests" not in paths
    assert "/api/v1/pairing/admin/requests" not in paths
