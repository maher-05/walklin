"""Code-free dashboard authorization: browser requests, owning phone decides."""
from __future__ import annotations

import ipaddress
import os
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from pydantic import BaseModel, Field

from app.api.dashboard_links import LinkItem, domain_error, mobile_link_item
from app.api.pairing import PairingResponse
from app.core.auth import PairedClient, get_current_client, pairing_service
from app.core.dashboard_access import dashboard_access_service
from app.core.dashboard_links import LinkDomainError

router = APIRouter(tags=["Code-free dashboard authorization"])
_TRUSTED_LAN = tuple(ipaddress.ip_network(item) for item in (
    "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "127.0.0.0/8", "::1/128"
))


def _require_local_dashboard(request: Request) -> str:
    """Only trusted LAN callers can discover phones or request connections."""
    if os.getenv("WALKLIN_DASHBOARD_CODE_FREE_ENABLED", "0") != "1":
        raise HTTPException(403, "Code-free dashboard access is disabled on this backend.")
    try:
        address = ipaddress.ip_address(request.client.host if request.client else "")
    except ValueError as exc:
        raise HTTPException(403, "Dashboard connection requires a trusted LAN.") from exc
    if not any(address in subnet for subnet in _TRUSTED_LAN):
        raise HTTPException(403, "Dashboard connection requires a trusted LAN.")
    # No X-Forwarded-For trust: proxies must be explicitly secured.
    # Unlike native enrollment, dashboards are browsers and send Origin.
    return str(address)


class PhoneItem(BaseModel):
    device_id: str
    device_name: str
    session_active: bool


class AvailablePhones(BaseModel):
    phones: list[PhoneItem]


class DashboardConnectBody(BaseModel):
    mobile_device_id: str = Field(min_length=1, max_length=100)
    dashboard_name: str = Field(min_length=1, max_length=80)


class DashboardConnectCreated(BaseModel):
    request_id: str
    claim_secret: str
    status: Literal["pending"] = "pending"
    expires_at: datetime


class DashboardConnectClaimBody(BaseModel):
    claim_secret: str = Field(min_length=32, max_length=128)


class DashboardConnectResult(BaseModel):
    status: Literal["pending", "approved", "rejected", "expired", "cancelled"]
    credentials: PairingResponse | None = None
    link_id: str | None = None


class IncomingDashboardRequest(BaseModel):
    request_id: str
    dashboard_name: str
    expires_at: datetime
    status: Literal["pending"] = "pending"


class IncomingDashboardRequests(BaseModel):
    requests: list[IncomingDashboardRequest]


@router.get("/dashboard/available-phones", response_model=AvailablePhones)
def available_phones(connection: Request) -> AvailablePhones:
    _require_local_dashboard(connection)
    # Phone names/opaque IDs only; NEVER expose a phone token, frame, session
    # identifier or stream content to an unapproved dashboard.
    from app.api.sessions import SessionStatus, sessions
    active = {
        item.device_id for item in sessions.values()
        if item.status == SessionStatus.ACTIVE
    }
    return AvailablePhones(phones=[
        PhoneItem(
            device_id=client.device_id,
            device_name=client.device_name,
            session_active=client.device_id in active,
        )
        for client in pairing_service.list_active_mobile_clients()
    ])


@router.post(
    "/dashboard/connection-requests", response_model=DashboardConnectCreated,
    status_code=status.HTTP_201_CREATED,
)
def request_dashboard_connection(
    body: DashboardConnectBody, connection: Request
) -> DashboardConnectCreated:
    peer = _require_local_dashboard(connection)
    mobile = pairing_service.mobile_client_for(body.mobile_device_id)
    if mobile is None:
        # Unknown and expired phones are indistinguishable.
        raise HTTPException(404, "Phone is unavailable.")
    try:
        req, secret = dashboard_access_service.create(
            peer=peer, dashboard_name=body.dashboard_name, mobile=mobile
        )
    except LinkDomainError as error:
        raise domain_error(error) from error
    return DashboardConnectCreated(
        request_id=req.request_id, claim_secret=secret, expires_at=req.expires_at
    )


@router.post(
    "/dashboard/connection-requests/{request_id}/claim",
    response_model=DashboardConnectResult,
)
def claim_dashboard_connection(
    request_id: str, body: DashboardConnectClaimBody, connection: Request
) -> DashboardConnectResult:
    peer = _require_local_dashboard(connection)
    try:
        state, token, dashboard, link_id = dashboard_access_service.claim(
            request_id, body.claim_secret, peer
        )
    except LinkDomainError as error:
        raise domain_error(error) from error
    credentials = None
    if token is not None and dashboard is not None:
        credentials = PairingResponse(
            access_token=token, token_type="bearer",
            expires_in_seconds=8 * 60 * 60, device_id=dashboard.device_id,
        )
    return DashboardConnectResult(status=state, credentials=credentials, link_id=link_id)


@router.post(
    "/dashboard/connection-requests/{request_id}/cancel",
    status_code=status.HTTP_204_NO_CONTENT,
)
def cancel_dashboard_connection(
    request_id: str, body: DashboardConnectClaimBody, connection: Request
) -> Response:
    peer = _require_local_dashboard(connection)
    try:
        dashboard_access_service.cancel(request_id, body.claim_secret, peer)
    except LinkDomainError as error:
        raise domain_error(error) from error
    return Response(status_code=204)


@router.get(
    "/mobile/dashboard-connection-requests",
    response_model=IncomingDashboardRequests,
)
def incoming_dashboard_connections(
    client: Annotated[PairedClient, Depends(get_current_client)]
) -> IncomingDashboardRequests:
    try:
        pending = dashboard_access_service.incoming(client)
    except LinkDomainError as error:
        raise domain_error(error) from error
    return IncomingDashboardRequests(requests=[
        IncomingDashboardRequest(
            request_id=req.request_id,
            dashboard_name=req.dashboard.device_name,
            expires_at=req.expires_at,
        )
        for req in pending
    ])


@router.post(
    "/mobile/dashboard-connection-requests/{request_id}/approve",
    response_model=LinkItem, status_code=status.HTTP_201_CREATED,
)
def approve_dashboard_connection(
    request_id: str,
    client: Annotated[PairedClient, Depends(get_current_client)],
) -> LinkItem:
    # A voice confirmation must be interpreted by the app and then call THIS
    # authenticated endpoint. The backend never infers approval from ambient audio.
    try:
        link = dashboard_access_service.approve(client, request_id)
    except LinkDomainError as error:
        raise domain_error(error) from error
    return mobile_link_item(link)


@router.post(
    "/mobile/dashboard-connection-requests/{request_id}/reject",
    status_code=status.HTTP_204_NO_CONTENT,
)
def reject_dashboard_connection(
    request_id: str,
    client: Annotated[PairedClient, Depends(get_current_client)],
) -> Response:
    try:
        dashboard_access_service.reject(client, request_id)
    except LinkDomainError as error:
        raise domain_error(error) from error
    return Response(status_code=204)
