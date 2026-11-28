
import asyncio
import logging
from datetime import datetime, timezone
from enum import Enum
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import (
    APIRouter,
    Depends,
    HTTPException,
    status,
)
from pydantic import BaseModel, Field

from app.core.auth import (
    PairedClient,
    get_current_client,
)
from app.core.dashboard_links import dashboard_link_service
from app.multimedia.runtime import multimedia_runtime
from app.multimedia.history import history_store

logger = logging.getLogger("walklin.history")
from app.streaming.manager import stream_manager


router = APIRouter(
    prefix="/sessions",
    tags=["Sessions"],
)


class SessionStatus(str, Enum):
    ACTIVE = "active"
    ENDED = "ended"


class SessionCreate(BaseModel):
    device_id: str = Field(min_length=1)
    language: Literal["en", "fr"]
    source_type: Literal["phone"] = "phone"


class SessionResponse(BaseModel):
    session_id: str
    device_id: str
    language: str
    source_type: str
    status: SessionStatus
    started_at: datetime
    ended_at: datetime | None = None


sessions: dict[str, SessionResponse] = {}


def lookup_session(
    session_id: str,
) -> SessionResponse:

    session = sessions.get(session_id)

    if session is None:
        raise HTTPException(
            status_code=404,
            detail="Session not found",
        )

    return session


@router.post(
    "",
    response_model=SessionResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_session(
    data: SessionCreate,
    client: Annotated[
        PairedClient,
        Depends(get_current_client),
    ],
) -> SessionResponse:

    if (
        client.client_type != "mobile"
        or client.device_id != data.device_id
    ):
        raise HTTPException(
            status_code=403,
            detail=(
                "Only the paired mobile device "
                "can create its own session"
            ),
        )

    session = SessionResponse(
        session_id=str(uuid4()),
        device_id=client.device_id,
        language=data.language,
        source_type=data.source_type,
        status=SessionStatus.ACTIVE,
        started_at=datetime.now(timezone.utc),
    )

    sessions[session.session_id] = session
    await multimedia_runtime.session_created(session.session_id)

    # Only an explicitly enabled, recoverable phone identity can ever index
    # or search this session. Bind after session creation, not from a client-
    # submitted arbitrary session ID. Storage/network failure never breaks
    # the accessible camera session, but memory stays disabled.
    if client.history_id and multimedia_runtime.embedding_indexer is not None:
        try:
            opted_in = await asyncio.to_thread(history_store.enabled, client.history_id)
            if opted_in:
                await asyncio.to_thread(
                    history_store.bind_session, session.session_id, client.history_id
                )
                multimedia_runtime.allow_history_indexing(session.session_id)
        except Exception as exc:
            logger.warning("Image history unavailable for new session (%s)", type(exc).__name__)

    return session


@router.get(
    "/{session_id}",
    response_model=SessionResponse,
)
def get_session(
    session_id: str,
    client: Annotated[
        PairedClient,
        Depends(get_current_client),
    ],
) -> SessionResponse:

    session = lookup_session(session_id)

    if client.client_type == "dashboard":
        if not dashboard_link_service.authorized(client, session.device_id):
            # Deliberately non-enumerating for unrelated dashboards.
            raise HTTPException(status_code=404, detail="Session not found")
    elif session.device_id != client.device_id:
        raise HTTPException(
            status_code=403,
            detail="Not allowed to access this session",
        )

    return session


@router.post(
    "/{session_id}/end",
    response_model=SessionResponse,
)
async def end_session(
    session_id: str,
    client: Annotated[
        PairedClient,
        Depends(get_current_client),
    ],
) -> SessionResponse:

    session = lookup_session(session_id)

    if (
        client.client_type != "mobile"
        or session.device_id != client.device_id
    ):
        raise HTTPException(
            status_code=403,
            detail=(
                "Only the owning mobile device "
                "can end this session"
            ),
        )

    if session.status != SessionStatus.ENDED:
        session.status = SessionStatus.ENDED
        session.ended_at = datetime.now(timezone.utc)

    # Stop the actual video connection as well.
    await stream_manager.close(session_id)
    await multimedia_runtime.session_ended(session_id)

    return session
