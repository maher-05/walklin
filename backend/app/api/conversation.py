from __future__ import annotations

import asyncio
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, ConfigDict, Field

from app.api.sessions import SessionStatus, lookup_session
from app.api.questions import QuestionRequest, QuestionResponse, _answer_question
from app.conversation.manager import conversation_manager
from app.conversation.models import ConversationEvent
from app.core.auth import PairedClient, get_current_client
from app.core.dashboard_links import dashboard_link_service

router = APIRouter(tags=["Live conversation sharing"])
MAX_POLL_LIMIT = 100
_dashboard_question_lock = asyncio.Lock()
_dashboard_questions_in_flight: set[tuple[str, str, str]] = set()


class ConversationSharingItem(BaseModel):
    link_id: str
    dashboard_device_id: str
    dashboard_name: str
    enabled: bool
    interactive_enabled: bool = False


class ConversationSharingResponse(BaseModel):
    session_id: str
    links: list[ConversationSharingItem]


class ConversationSharingUpdate(BaseModel):
    link_id: str = Field(min_length=1, max_length=200)
    enabled: bool
    interactive_enabled: bool | None = None


class ConversationSharingUpdateResponse(BaseModel):
    session_id: str
    link_id: str
    enabled: bool
    interactive_enabled: bool = False


class ConversationPage(BaseModel):
    session_id: str
    events: list[ConversationEvent]
    next_cursor: int | None = None
    has_more: bool = False


class DashboardQuestionRequest(QuestionRequest):
    """Dashboard questions are intentionally local-only and accept no consent fields."""

    model_config = ConfigDict(extra="forbid")


def _require_mobile_session(session_id: str, client: PairedClient):
    session = lookup_session(session_id)
    if client.client_type != "mobile" or client.device_id != session.device_id:
        raise HTTPException(403, "Only the owning mobile device can manage conversation sharing")
    if session.status != SessionStatus.ACTIVE:
        raise HTTPException(409, "Session has ended")
    return session


@router.get(
    "/mobile/sessions/{session_id}/conversation-sharing",
    response_model=ConversationSharingResponse,
)
def get_conversation_sharing(
    session_id: str,
    client: Annotated[PairedClient, Depends(get_current_client)],
) -> ConversationSharingResponse:
    _require_mobile_session(session_id, client)
    links = dashboard_link_service.list_for_mobile(client)
    states = conversation_manager.sharing_states(
        session_id, [link.link_id for link in links]
    )
    return ConversationSharingResponse(
        session_id=session_id,
        links=[
            ConversationSharingItem(
                link_id=link.link_id,
                dashboard_device_id=link.dashboard_device_id,
                dashboard_name=link.dashboard_name,
                enabled=states[link.link_id],
                interactive_enabled=conversation_manager.chat_enabled(session_id, link.link_id),
            )
            for link in links
        ],
    )


@router.put(
    "/mobile/sessions/{session_id}/conversation-sharing",
    response_model=ConversationSharingUpdateResponse,
)
def update_conversation_sharing(
    session_id: str,
    body: ConversationSharingUpdate,
    client: Annotated[PairedClient, Depends(get_current_client)],
) -> ConversationSharingUpdateResponse:
    _require_mobile_session(session_id, client)
    link = next(
        (
            item
            for item in dashboard_link_service.list_for_mobile(client)
            if item.link_id == body.link_id
        ),
        None,
    )
    if link is None:
        raise HTTPException(404, "Dashboard link not found")
    conversation_manager.set_sharing(session_id, link.link_id, body.enabled)
    if body.interactive_enabled is not None:
        conversation_manager.set_chat_permission(session_id, link.link_id, body.interactive_enabled)
    return ConversationSharingUpdateResponse(
        session_id=session_id,
        link_id=link.link_id,
        enabled=body.enabled,
        interactive_enabled=conversation_manager.chat_enabled(session_id, link.link_id),
    )


@router.get(
    "/dashboard/sessions/{session_id}/conversation",
    response_model=ConversationPage,
    responses={
        403: {"description": "Conversation sharing is disabled"},
        404: {"description": "Session or link not found"},
    },
)
def get_dashboard_conversation(
    session_id: str,
    client: Annotated[PairedClient, Depends(get_current_client)],
    response: Response,
    after: int | None = Query(default=None, ge=0),
    limit: int = Query(default=50, ge=1, le=MAX_POLL_LIMIT),
) -> ConversationPage:
    response.headers["Cache-Control"] = "no-store"
    if client.client_type != "dashboard":
        raise HTTPException(403, "Dashboard access is required")
    session = lookup_session(session_id)
    link = dashboard_link_service.link_for(client, session.device_id)
    if link is None:
        raise HTTPException(404, "Session not found")
    if session.status != SessionStatus.ACTIVE:
        raise HTTPException(409, "Session has ended")
    if not conversation_manager.sharing_enabled(session_id, link.link_id):
        raise HTTPException(403, "Conversation sharing is disabled")
    events, next_cursor, has_more = conversation_manager.poll(
        session_id, link.link_id, after, limit
    )
    return ConversationPage(
        session_id=session_id,
        events=events,
        next_cursor=next_cursor,
        has_more=has_more,
    )


@router.post(
    "/dashboard/sessions/{session_id}/ask",
    response_model=QuestionResponse,
    responses={403: {"description": "Interactive dashboard questions are disabled"}},
)
async def ask_from_dashboard(
    session_id: str,
    body: DashboardQuestionRequest,
    client: Annotated[PairedClient, Depends(get_current_client)],
) -> QuestionResponse:
    """Run the existing local grounded assistant on behalf of an authorized dashboard.

    Dashboard questions are deliberately local-only. They cannot provide cloud
    consent, memory credentials, or a phone bearer token.
    """
    if client.client_type != "dashboard":
        raise HTTPException(403, "Dashboard access is required")
    session = lookup_session(session_id)
    link = dashboard_link_service.link_for(client, session.device_id)
    if link is None:
        raise HTTPException(404, "Session not found")
    if session.status != SessionStatus.ACTIVE:
        raise HTTPException(409, "Session has ended")
    if not conversation_manager.chat_enabled(session_id, link.link_id):
        raise HTTPException(403, "Interactive dashboard questions are disabled")
    key = (session_id, link.link_id, body.question.strip().casefold())
    async with _dashboard_question_lock:
        if key in _dashboard_questions_in_flight:
            raise HTTPException(409, "An identical dashboard question is already processing")
        if len(_dashboard_questions_in_flight) >= 128:
            raise HTTPException(429, "Too many dashboard questions are processing")
        _dashboard_questions_in_flight.add(key)
    try:
        return await _answer_question(
            session_id,
            body,
            client,
            capture_conversation=True,
            authorized_device_id=session.device_id,
            authorized_link_id=link.link_id,
        )
    finally:
        async with _dashboard_question_lock:
            _dashboard_questions_in_flight.discard(key)
