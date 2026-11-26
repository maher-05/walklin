"""Code-free phone pairing keeps explicit, local-only operator approval."""
from __future__ import annotations

import hashlib
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException, Request

from app.api.pairing import _only_backend_operator
from app.core.auth import PairingService
from app.main import app


def service_with_code() -> PairingService:
    service = PairingService()
    with service._lock:
        service._code_hash = hashlib.sha256(b"123456").digest()
        service._code_expires_at = datetime.now(timezone.utc) + timedelta(minutes=10)
    return service


def test_phone_never_needs_to_enter_operator_code() -> None:
    service = service_with_code()
    request_id, secret, expires_at = service.request_mobile_pairing("Walklin phone")
    assert expires_at > datetime.now(timezone.utc)
    status, token, client = service.claim_mobile_pairing(request_id, secret)
    assert (status, token, client) == ("pending", None, None)

    with pytest.raises(HTTPException) as denied:
        service.claim_mobile_pairing(request_id, "not-the-phone-secret")
    assert denied.value.status_code == 403

    listed = service.list_mobile_pairing_requests("123456")
    assert listed[0]["request_id"] == request_id
    assert listed[0]["status"] == "pending"

    service.approve_mobile_pairing(request_id, "123456")
    status, token, client = service.claim_mobile_pairing(request_id, secret)
    assert status == "approved" and token is not None and client is not None
    assert client.client_type == "mobile"
    assert client.device_name == "Walklin phone"
    assert service.authenticate(token) == client

    with pytest.raises(HTTPException) as reused:
        service.claim_mobile_pairing(request_id, secret)
    assert reused.value.status_code == 404


def test_invalid_operator_code_cannot_approve() -> None:
    service = service_with_code()
    request_id, secret, _ = service.request_mobile_pairing("Samsung")
    with pytest.raises(HTTPException) as denied:
        service.approve_mobile_pairing(request_id, "000000")
    assert denied.value.status_code == 401
    assert service.claim_mobile_pairing(request_id, secret)[0] == "pending"


def test_reject_prevents_claim() -> None:
    service = service_with_code()
    request_id, secret, _ = service.request_mobile_pairing("Samsung")
    service.reject_mobile_pairing(request_id, "123456")
    with pytest.raises(HTTPException) as denied:
        service.claim_mobile_pairing(request_id, secret)
    assert denied.value.status_code == 404


def test_requests_are_bounded_and_expire() -> None:
    service = service_with_code()
    first_id = ""
    first_secret = ""
    for i in range(6):
        request_id, secret, _ = service.request_mobile_pairing(f"Phone {i}")
        if i == 0:
            first_id, first_secret = request_id, secret
    with pytest.raises(HTTPException) as limited:
        service.request_mobile_pairing("spam")
    assert limited.value.status_code == 429
    service._pending_mobile[first_id].expires_at = (
        datetime.now(timezone.utc) - timedelta(seconds=1)
    )
    with pytest.raises(HTTPException) as expired:
        service.claim_mobile_pairing(first_id, first_secret)
    assert expired.value.status_code == 404


def test_operator_routes_do_not_trust_remote_lan_clients() -> None:
    remote = Request({
        "type": "http", "method": "POST",
        "path": "/api/v1/pairing/admin/requests", "client": ("192.168.1.55", 54321),
        "headers": [],
    })
    with pytest.raises(HTTPException) as denied:
        _only_backend_operator(remote)
    assert denied.value.status_code == 403
    local = Request({
        "type": "http", "method": "POST",
        "path": "/api/v1/pairing/admin/requests", "client": ("127.0.0.1", 12345),
        "headers": [],
    })
    _only_backend_operator(local)


def test_accessible_pairing_routes_are_registered() -> None:
    paths = app.openapi()["paths"]
    assert "/api/v1/pairing/requests" in paths
    assert "/api/v1/pairing/requests/{request_id}/claim" in paths
    assert "/api/v1/pairing/admin/requests" in paths
    assert "/api/v1/pairing/admin/requests/{request_id}/approve" in paths
    assert "/api/v1/pairing/admin/requests/{request_id}/reject" in paths
