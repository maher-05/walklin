
from datetime import datetime, timezone
from enum import Enum
from uuid import uuid4

from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field


router = APIRouter(prefix="/sessions", tags=["Sessions"])


class SessionStatus(str, Enum):
    ACTIVE = "active"
    ENDED = "ended"


class SessionCreate(BaseModel):
    device_id: str = Field(min_length=1)
    language: str = Field(pattern="^(en|fr)$")
    source_type: str = "phone"


class SessionResponse(BaseModel):
    session_id: str
    device_id: str
    language: str
    source_type: str
    status: SessionStatus
    started_at: datetime
    ended_at: datetime | None = None


# Temporary storage until Zeinab's database is integrated.
sessions: dict[str, SessionResponse] = {}


@router.post(
    "",
    response_model=SessionResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_session(data: SessionCreate):
    session = SessionResponse(
        session_id=str(uuid4()),
        device_id=data.device_id,
        language=data.language,
        source_type=data.source_type,
        status=SessionStatus.ACTIVE,
        started_at=datetime.now(timezone.utc),
    )

    sessions[session.session_id] = session
    return session


@router.get("/{session_id}", response_model=SessionResponse)
def get_session(session_id: str):
    session = sessions.get(session_id)

    if session is None:
        raise HTTPException(
            status_code=404,
            detail="Session not found",
        )

    return session


@router.post("/{session_id}/end", response_model=SessionResponse)
def end_session(session_id: str):
    session = sessions.get(session_id)

    if session is None:
        raise HTTPException(
            status_code=404,
            detail="Session not found",
        )

    if session.status == SessionStatus.ENDED:
        return session

    session.status = SessionStatus.ENDED
    session.ended_at = datetime.now(timezone.utc)

    return session
