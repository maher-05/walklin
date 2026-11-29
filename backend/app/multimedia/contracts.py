from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import PurePosixPath
from typing import Literal, Mapping, Protocol

import numpy as np
from numpy.typing import NDArray


class MultimediaError(Exception):
    """Base class for internal multimedia integration errors."""


class InvalidFrameError(MultimediaError):
    """A candidate does not meet the in-memory image contract."""


class RepositoryError(MultimediaError):
    """A repository could not evaluate, store, or retrieve a frame."""


class FrameNotFoundError(RepositoryError):
    """A requested mock frame does not exist."""


class SessionClosedError(MultimediaError):
    """A candidate belongs to a session that has ended."""


FrameAssociationStatus = Literal[
    "pending",
    "stored",
    "rejected",
    "dropped",
    "failed",
]


def _validated_bgr(image_bgr: NDArray[np.uint8]) -> NDArray[np.uint8]:
    if not isinstance(image_bgr, np.ndarray):
        raise InvalidFrameError("Frame image must be a NumPy array.")
    if image_bgr.dtype != np.uint8:
        raise InvalidFrameError("Frame image must use uint8 pixels.")
    if image_bgr.ndim != 3 or image_bgr.shape[2] != 3:
        raise InvalidFrameError("Frame image must have HxWx3 BGR dimensions.")
    if image_bgr.shape[0] < 1 or image_bgr.shape[1] < 1:
        raise InvalidFrameError("Frame dimensions must be positive.")
    return np.array(image_bgr, dtype=np.uint8, copy=True, order="C")


def _require_utc(value: datetime) -> datetime:
    if value.tzinfo is None or value.utcoffset() != timedelta(0):
        raise InvalidFrameError("Frame timestamps must be timezone-aware UTC.")
    return value.astimezone(timezone.utc)


def candidate_key_for(session_id: str, captured_at: datetime) -> str:
    """Return the canonical identity for one sampled frame.

    The key deliberately contains the application session UUID and the exact
    normalized UTC capture instant.  It is an internal identity only; it is
    never used to select a nearest or otherwise different frame.
    """
    if not isinstance(session_id, str) or not session_id.strip():
        raise InvalidFrameError("Frame session_id must not be empty.")
    normalized = _require_utc(captured_at)
    return f"{session_id}:{normalized.isoformat()}"


@dataclass(frozen=True)
class FrameCandidate:
    session_id: str
    captured_at: datetime
    image_bgr: NDArray[np.uint8]
    candidate_key: str
    generation: int = 0

    def __post_init__(self) -> None:
        if not self.session_id.strip():
            raise InvalidFrameError("Frame session_id must not be empty.")
        if not self.candidate_key.strip():
            raise InvalidFrameError("Frame candidate_key must not be empty.")
        if self.generation < 0:
            raise InvalidFrameError("Frame generation must not be negative.")
        object.__setattr__(self, "captured_at", _require_utc(self.captured_at))
        object.__setattr__(self, "image_bgr", _validated_bgr(self.image_bgr))


@dataclass(frozen=True)
class SourceFrameReference:
    """Exact persisted identity handed to future AI-result persistence."""

    session_id: str
    captured_at: datetime
    candidate_key: str
    frame_id: str
    width: int
    height: int

    def __post_init__(self) -> None:
        if not self.session_id.strip() or not self.frame_id.strip():
            raise InvalidFrameError("Source frame identifiers must not be empty.")
        object.__setattr__(self, "captured_at", _require_utc(self.captured_at))
        if self.width < 1 or self.height < 1:
            raise InvalidFrameError("Source frame dimensions must be positive.")
        expected = candidate_key_for(self.session_id, self.captured_at)
        if self.candidate_key != expected:
            raise InvalidFrameError("Source frame candidate key does not match its identity.")


@dataclass(frozen=True)
class FrameAssociation:
    """Bounded lifecycle record for one exact candidate."""

    session_id: str
    captured_at: datetime
    candidate_key: str
    status: FrameAssociationStatus
    source: SourceFrameReference | None = None
    generation: int = 0

    def __post_init__(self) -> None:
        object.__setattr__(self, "captured_at", _require_utc(self.captured_at))
        if self.generation < 0:
            raise InvalidFrameError("Frame association generation must not be negative.")
        if self.candidate_key != candidate_key_for(self.session_id, self.captured_at):
            raise InvalidFrameError("Frame association key does not match its identity.")
        if self.status == "stored" and self.source is None:
            raise InvalidFrameError("Stored associations require a source reference.")
        if self.status != "stored" and self.source is not None:
            raise InvalidFrameError("Only stored associations may contain a source reference.")


@dataclass(frozen=True)
class FrameEvaluation:
    candidate: FrameCandidate
    processed_image_bgr: NDArray[np.uint8]
    blur_score: float
    accepted: bool
    rejection_reason: str | None = None

    def __post_init__(self) -> None:
        object.__setattr__(
            self, "processed_image_bgr", _validated_bgr(self.processed_image_bgr)
        )
        if self.accepted and self.rejection_reason is not None:
            raise InvalidFrameError("Accepted frames cannot have a rejection reason.")
        if not self.accepted and not self.rejection_reason:
            raise InvalidFrameError("Rejected frames require a rejection reason.")


@dataclass(frozen=True)
class StoredFrame:
    frame_id: str
    session_id: str
    captured_at: datetime
    media_key: str
    width: int
    height: int
    quality: Mapping[str, float | bool | str] = field(default_factory=dict)
    generation: int = 0

    def __post_init__(self) -> None:
        if not self.frame_id or not self.session_id:
            raise InvalidFrameError("Stored frame identifiers must not be empty.")
        if self.width < 1 or self.height < 1:
            raise InvalidFrameError("Stored frame dimensions must be positive.")
        if self.generation < 0:
            raise InvalidFrameError("Stored frame generation must not be negative.")
        key = PurePosixPath(self.media_key)
        if key.is_absolute() or ".." in key.parts or not self.media_key:
            raise InvalidFrameError("media_key must be a safe relative path.")
        object.__setattr__(self, "captured_at", _require_utc(self.captured_at))


@dataclass(frozen=True)
class RetrievedFrame:
    stored: StoredFrame
    image_bgr: NDArray[np.uint8]

    def __post_init__(self) -> None:
        object.__setattr__(self, "image_bgr", _validated_bgr(self.image_bgr))


class MultimediaRepository(Protocol):
    """Synchronous protocol compatible with the multimedia package helpers."""

    def evaluate_frame(self, candidate: FrameCandidate) -> FrameEvaluation: ...

    def store_frame(self, evaluation: FrameEvaluation) -> StoredFrame: ...

    def get_frame(self, frame_id: str) -> RetrievedFrame: ...
