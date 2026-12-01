from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Response, status
from pydantic import BaseModel, Field

from app.api.sessions import SessionStatus, sessions
from app.core.auth import PairedClient, get_current_client
from app.core.dashboard_links import (
    DashboardLink,
    LinkDomainError,
    LinkRequestState,
    dashboard_link_service,
)
from app.streaming.manager import stream_manager
from app.conversation.manager import conversation_manager


router = APIRouter(tags=["Dashboard authorization"])


class ApprovalCodeRequest(BaseModel):
    approval_code: str = Field(min_length=1, max_length=32)


class ErrorDetail(BaseModel):
    code: str
    message: str


class LinkRequestCreated(BaseModel):
    request_id: str
    approval_code: str
    expires_in_seconds: int
    expires_at: datetime
    status: Literal["pending"]


class LinkRequestStatus(BaseModel):
    request_id: str
    status: LinkRequestState
    expires_at: datetime
    link_id: str | None = None


class LinkPreview(BaseModel):
    request_id: str
    dashboard_device_id: str
    dashboard_name: str
    expires_at: datetime
    status: Literal["pending"]


class LinkItem(BaseModel):
    link_id: str
    dashboard_device_id: str | None = None
    dashboard_name: str | None = None
    phone_device_id: str | None = None
    phone_name: str | None = None
    approved_at: datetime
    status: Literal["active"] = "active"


class LinksResponse(BaseModel):
    links: list[LinkItem]


class ActiveSessionItem(BaseModel):
    session_id: str
    link_id: str
    phone_name: str
    started_at: datetime
    language: str
    stream_state: Literal["ready", "waiting_for_publisher"]


class ActiveSessionsResponse(BaseModel):
    sessions: list[ActiveSessionItem]


def domain_error(error: LinkDomainError) -> HTTPException:
    return HTTPException(
        status_code=error.status_code,
        detail={"code": error.code, "message": error.message},
    )


def mobile_link_item(link: DashboardLink) -> LinkItem:
    return LinkItem(
        link_id=link.link_id,
        dashboard_device_id=link.dashboard_device_id,
        dashboard_name=link.dashboard_name,
        approved_at=link.approved_at,
    )


def dashboard_link_item(link: DashboardLink) -> LinkItem:
    return LinkItem(
        link_id=link.link_id,
        phone_device_id=link.mobile_device_id,
        phone_name=link.mobile_name,
        approved_at=link.approved_at,
    )


@router.post(
    "/dashboard/link-requests",
    deprecated=True,  # Legacy eight-digit linking for previous frontend builds.
    response_model=LinkRequestCreated,
    status_code=status.HTTP_201_CREATED,
    responses={403: {"model": ErrorDetail}, 429: {"model": ErrorDetail}},
)
def create_link_request(
    client: Annotated[PairedClient, Depends(get_current_client)],
) -> LinkRequestCreated:
    try:
        request, approval_code = dashboard_link_service.create_request(client)
    except LinkDomainError as error:
        raise domain_error(error) from error
    return LinkRequestCreated(
        request_id=request.request_id,
        approval_code=approval_code,
        expires_in_seconds=int((request.expires_at - request.created_at).total_seconds()),
        expires_at=request.expires_at,
        status="pending",
    )


@router.get(
    "/dashboard/link-requests/{request_id}",
    response_model=LinkRequestStatus,
    responses={403: {"model": ErrorDetail}, 404: {"model": ErrorDetail}},
)
def get_link_request(
    request_id: str,
    client: Annotated[PairedClient, Depends(get_current_client)],
) -> LinkRequestStatus:
    try:
        request = dashboard_link_service.get_request(client, request_id)
    except LinkDomainError as error:
        raise domain_error(error) from error
    return LinkRequestStatus(
        request_id=request.request_id,
        status=request.status,
        expires_at=request.expires_at,
        link_id=request.link_id,
    )


@router.post(
    "/mobile/dashboard-links/preview",
    response_model=LinkPreview,
    responses={400: {"model": ErrorDetail}, 403: {"model": ErrorDetail}, 429: {"model": ErrorDetail}},
)
def preview_dashboard_link(
    body: ApprovalCodeRequest,
    client: Annotated[PairedClient, Depends(get_current_client)],
) -> LinkPreview:
    try:
        request = dashboard_link_service.preview(client, body.approval_code)
    except LinkDomainError as error:
        raise domain_error(error) from error
    return LinkPreview(
        request_id=request.request_id,
        dashboard_device_id=request.dashboard_device_id,
        dashboard_name=request.dashboard_name,
        expires_at=request.expires_at,
        status="pending",
    )


@router.post(
    "/mobile/dashboard-links/approve",
    response_model=LinkItem,
    response_model_exclude_none=True,
    status_code=status.HTTP_201_CREATED,
    responses={400: {"model": ErrorDetail}, 403: {"model": ErrorDetail}, 409: {"model": ErrorDetail}, 429: {"model": ErrorDetail}},
)
def approve_dashboard_link(
    body: ApprovalCodeRequest,
    client: Annotated[PairedClient, Depends(get_current_client)],
) -> LinkItem:
    try:
        link = dashboard_link_service.approve(client, body.approval_code)
    except LinkDomainError as error:
        raise domain_error(error) from error
    return mobile_link_item(link)


@router.get(
    "/mobile/dashboard-links",
    response_model=LinksResponse,
    response_model_exclude_none=True,
)
def list_mobile_dashboard_links(
    client: Annotated[PairedClient, Depends(get_current_client)],
) -> LinksResponse:
    try:
        links = dashboard_link_service.list_for_mobile(client)
    except LinkDomainError as error:
        raise domain_error(error) from error
    return LinksResponse(links=[mobile_link_item(link) for link in links])


@router.get(
    "/dashboard/links",
    response_model=LinksResponse,
    response_model_exclude_none=True,
)
def list_dashboard_links(
    client: Annotated[PairedClient, Depends(get_current_client)],
) -> LinksResponse:
    try:
        links = dashboard_link_service.list_for_dashboard(client)
    except LinkDomainError as error:
        raise domain_error(error) from error
    return LinksResponse(links=[dashboard_link_item(link) for link in links])


@router.delete(
    "/mobile/dashboard-links/{link_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    responses={403: {"model": ErrorDetail}, 404: {"model": ErrorDetail}},
)
async def revoke_dashboard_link(
    link_id: str,
    client: Annotated[PairedClient, Depends(get_current_client)],
) -> Response:
    try:
        link = dashboard_link_service.revoke(client, link_id)
    except LinkDomainError as error:
        raise domain_error(error) from error
    await stream_manager.close_viewers_for_dashboard(
        {session_id for session_id, item in sessions.items() if item.device_id == link.mobile_device_id},
        link.dashboard_device_id,
    )
    conversation_manager.revoke_link(link.link_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get(
    "/dashboard/active-sessions",
    response_model=ActiveSessionsResponse,
    responses={403: {"model": ErrorDetail}},
)
def discover_active_sessions(
    client: Annotated[PairedClient, Depends(get_current_client)],
) -> ActiveSessionsResponse:
    if client.client_type != "dashboard":
        raise HTTPException(
            status_code=403,
            detail={"code": "wrong_client_role", "message": "Dashboard access is required."},
        )
    discovered: list[ActiveSessionItem] = []
    for session in sessions.values():
        if session.status != SessionStatus.ACTIVE:
            continue
        link = dashboard_link_service.link_for(client, session.device_id)
        if link is None:
            continue
        discovered.append(
            ActiveSessionItem(
                session_id=session.session_id,
                link_id=link.link_id,
                phone_name=link.mobile_name,
                started_at=session.started_at,
                language=session.language,
                stream_state=stream_manager.publisher_state(session.session_id),
            )
        )
    discovered.sort(key=lambda item: (item.started_at, item.session_id), reverse=True)
    return ActiveSessionsResponse(sessions=discovered)
