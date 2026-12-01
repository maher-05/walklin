from __future__ import annotations

from datetime import datetime, timezone
from typing import Literal

from pydantic import BaseModel, Field, field_validator


ConversationRole = Literal["user", "assistant"]
ConversationStatus = Literal["submitted", "completed", "failed"]


class ConversationEvent(BaseModel):
    event_id: int
    exchange_id: str
    session_id: str
    role: ConversationRole
    text: str
    timestamp: datetime
    provider: str | None = None
    capability: str | None = None
    uncertainty: str | None = None
    processing_ms: float | None = None
    cloud_used: bool | None = None
    request_id: str | None = None
    status: ConversationStatus

    @field_validator("timestamp")
    @classmethod
    def timestamp_must_be_utc(cls, value: datetime) -> datetime:
        if value.tzinfo is None or value.utcoffset() != timezone.utc.utcoffset(value):
            raise ValueError("timestamp must be timezone-aware UTC")
        return value.astimezone(timezone.utc)

    @field_validator("text")
    @classmethod
    def text_is_bounded(cls, value: str) -> str:
        value = value.strip()
        if not value or len(value) > 4000:
            raise ValueError("conversation text must contain 1 to 4000 characters")
        return value


class ConversationExchange(BaseModel):
    exchange_id: str
    session_id: str
    recipient_link_ids: tuple[str, ...] = Field(default_factory=tuple)
