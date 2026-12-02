
import asyncio
from datetime import datetime, timezone
from enum import Enum
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import (
    APIRouter,
    Depends,
    Header,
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
from app.streaming.manager import stream_manager
from app.memory.store import MemoryStoreUnavailable, memory_store
from app.conversation.manager import conversation_manager
from app.perception.proactive import proactive_alerts


router = APIRouter(
    prefix="/sessions",
    tags=["Sessions"],
)


def _memory_error(status_code: int, code: str, message: str) -> HTTPException:
    return HTTPException(status_code, detail={"code": code, "message": message})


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
    memory_owner_id: Annotated[str | None, Header(alias="X-Walklin-Memory-Id")] = None,
    memory_secret: Annotated[str | None, Header(alias="X-Walklin-Memory-Secret")] = None,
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
    session_memory_owner_id: str | None = None
    if memory_owner_id or memory_secret:
        if not memory_owner_id or not memory_secret:
            sessions.pop(session.session_id, None)
            raise _memory_error(401, "memory_headers_missing", "Persistent memory credentials are required together")
        try:
            owner = await asyncio.to_thread(memory_store.authenticate, memory_owner_id, memory_secret)
            await asyncio.to_thread(memory_store.attach_session, session.session_id, owner.owner_id)
            session_memory_owner_id = owner.owner_id
        except PermissionError as exc:
            sessions.pop(session.session_id, None)
            raise _memory_error(401, "invalid_memory_identity", "Invalid persistent memory credentials") from exc
        except ValueError as exc:
            sessions.pop(session.session_id, None)
            raise HTTPException(422, str(exc)) from exc
        except MemoryStoreUnavailable as exc:
            sessions.pop(session.session_id, None)
            raise HTTPException(503, "Persistent memory storage is unavailable") from exc
    await multimedia_runtime.session_created(session.session_id, session_memory_owner_id)
    conversation_manager.session_started(session.session_id)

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
    conversation_manager.session_ended(session_id)
    proactive_alerts.forget(session_id)

    return session
