
import ipaddress
import os
from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from app.core.auth import pairing_service


router = APIRouter(
    prefix="/pairing",
    tags=["Pairing"],
)


class PairingRequest(BaseModel):
    pairing_code: str = Field(
        pattern=r"^\d{6}$"
    )
    device_name: str = Field(
        min_length=1,
        max_length=80,
    )
    client_type: Literal[
        "mobile",
        "dashboard",
    ]


class PairingResponse(BaseModel):
    access_token: str
    token_type: str
    expires_in_seconds: int
    device_id: str


@router.post(
    "/exchange",
    response_model=PairingResponse,
    deprecated=True,  # Older APK/dashboard only; new flow is entirely code-free.
)
def exchange_pairing_code(
    request: PairingRequest,
) -> PairingResponse:

    token, client = pairing_service.exchange(
        code=request.pairing_code,
        device_name=request.device_name,
        client_type=request.client_type,
    )

    return PairingResponse(
        access_token=token,
        token_type="bearer",
        expires_in_seconds=8 * 60 * 60,
        device_id=client.device_id,
    )


# The dashboard keeps its existing pairing exchange and its separate
# eight-digit dashboard-link approval process. Only phone onboarding changes.
class AutoEnrollMobileRequest(BaseModel):
    device_name: str = Field(min_length=1, max_length=80)


_PRIVATE_PHONE_NETWORKS = tuple(
    ipaddress.ip_network(value) for value in (
        "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16",
        "127.0.0.0/8", "::1/128",
    )
)


def _require_trusted_phone_peer(connection: Request) -> str:
    if connection.client is None:
        raise HTTPException(status_code=403, detail="Mobile enrollment requires a trusted local network.")
    try:
        address = ipaddress.ip_address(connection.client.host)
    except ValueError as exc:
        raise HTTPException(403, "Mobile enrollment requires a trusted local network.") from exc
    if not any(address in network for network in _PRIVATE_PHONE_NETWORKS):
        raise HTTPException(403, "Mobile enrollment requires a trusted local network.")
    # Do not use X-Forwarded-For: only the actual peer address is considered.
    # Reject browser-origin registration; mobile native HTTP has no Origin.
    if connection.headers.get("origin"):
        raise HTTPException(403, "Mobile enrollment is available only to the native phone app.")
    return str(address)


@router.post("/mobile/auto-enroll", response_model=PairingResponse, status_code=201)
def auto_enroll_mobile(
    body: AutoEnrollMobileRequest, connection: Request
) -> PairingResponse:
    """Code-free trusted-LAN mobile bootstrap; never issues dashboard privileges."""
    if os.getenv("WALKLIN_MOBILE_AUTO_ENROLL_ENABLED", "0") != "1":
        raise HTTPException(403, "Mobile auto-enrollment is disabled on this backend.")
    peer_address = _require_trusted_phone_peer(connection)
    token, client = pairing_service.enroll_mobile(body.device_name, peer_address)
    return PairingResponse(
        access_token=token,
        token_type="bearer",
        expires_in_seconds=8 * 60 * 60,
        device_id=client.device_id,
    )
