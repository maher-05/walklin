
import ipaddress
import os
import logging
from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from app.core.auth import pairing_service
from app.multimedia.history import history_store

logger = logging.getLogger("walklin.history")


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
    history_id: str | None = None
    history_secret: str | None = None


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


# Code-free phone enrollment; persistent history recovery is optional.
class AutoEnrollMobileRequest(BaseModel):
    device_name: str = Field(min_length=1, max_length=80)
    # Persist both in Android secure storage; send both after a backend restart.
    history_id: str | None = Field(default=None, min_length=36, max_length=36)
    history_secret: str | None = Field(default=None, min_length=32, max_length=128)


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
    history_id = None
    new_secret = None
    if bool(body.history_id) != bool(body.history_secret):
        raise HTTPException(422, "Provide both history_id and history_secret to recover saved scenes.")
    try:
        history_id, new_secret = history_store.create_or_resume(
            body.history_id, body.history_secret
        )
    except HTTPException:
        raise  # Never silently replace an inaccessible identity.
    except Exception as exc:
        if body.history_id:
            raise HTTPException(503, "History recovery is unavailable.") from exc
        # Preserve the established code-free mobile bootstrap when PostgreSQL
        # or history schema is unavailable; no history permission is granted.
        logger.warning("History enrollment unavailable (%s)", type(exc).__name__)
    token, client = pairing_service.enroll_mobile(
        body.device_name, peer_address, history_id=history_id
    )
    return PairingResponse(
        access_token=token,
        token_type="bearer",
        expires_in_seconds=8 * 60 * 60,
        device_id=client.device_id,
        history_id=history_id,
        history_secret=new_secret,
    )
