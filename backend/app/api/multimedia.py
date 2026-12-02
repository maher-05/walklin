"""Authorized historical multimedia search over persisted frame evidence."""
from __future__ import annotations

import asyncio
import math
from datetime import datetime, timezone
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field

from app.api.sessions import lookup_session
from app.core.auth import PairedClient, get_current_client
from app.core.dashboard_links import dashboard_link_service
from app.multimedia.runtime import multimedia_runtime

router = APIRouter(prefix="/multimedia", tags=["Multimedia retrieval"])


class MultimediaSearchRequest(BaseModel):
    query_text: str = Field(min_length=1, max_length=500)
    session_id: str = Field(min_length=1)
    start_time: datetime | None = None
    end_time: datetime | None = None
    limit: int = Field(default=3, ge=1, le=20)


class MultimediaResult(BaseModel):
    frame_id: str
    session_id: str
    captured_at: datetime
    semantic_similarity: float | None = None
    ocr_texts: list[str] = Field(default_factory=list)
    object_labels: list[str] = Field(default_factory=list)
    ocr_match: bool
    object_match: bool
    combined_score: float
    status: Literal["confirmed", "uncertain", "no_evidence"] = "uncertain"
    verified: bool = False
    supporting_ocr_texts: list[str] = Field(default_factory=list)
    associated_ocr_texts: list[str] = Field(default_factory=list)
    supporting_object_labels: list[str] = Field(default_factory=list)
    ocr_evidence: list[dict[str, object]] = Field(default_factory=list)
    yolo_evidence: list[dict[str, object]] = Field(default_factory=list)
    explanation: str = ""


class MultimediaSearchResponse(BaseModel):
    results: list[MultimediaResult]
    status: Literal["confirmed", "uncertain", "no_evidence"] = "no_evidence"
    explanation: str = ""


def _utc(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    if value.tzinfo is None or value.utcoffset() != timezone.utc.utcoffset(value):
        raise HTTPException(422, "Timestamps must be timezone-aware UTC values")
    return value.astimezone(timezone.utc)


@router.post("/search", response_model=MultimediaSearchResponse)
async def search_multimedia(
    body: MultimediaSearchRequest,
    client: Annotated[PairedClient, Depends(get_current_client)],
) -> MultimediaSearchResponse:
    query_text = body.query_text.strip()
    if not query_text:
        raise HTTPException(422, "query_text must not be empty")
    start_time = _utc(body.start_time)
    end_time = _utc(body.end_time)
    if start_time is not None and end_time is not None and start_time > end_time:
        raise HTTPException(422, "start_time cannot be after end_time")

    session = lookup_session(body.session_id)
    if client.client_type == "mobile":
        if session.device_id != client.device_id:
            raise HTTPException(403, "Not allowed to search this session")
    elif client.client_type == "dashboard":
        if not dashboard_link_service.authorized(client, session.device_id):
            raise HTTPException(404, "Session not found")
    else:
        raise HTTPException(403, "A paired mobile or dashboard client is required")

    indexer = multimedia_runtime.embedding_indexer
    coordinator = multimedia_runtime.coordinator
    if indexer is None or coordinator is None:
        raise HTTPException(503, "Multimedia semantic search is unavailable")
    repository = coordinator.repository
    if not hasattr(repository, "search_multimedia_frames"):
        raise HTTPException(503, "Multimedia retrieval is unavailable")
    try:
        query_embedding = await indexer.text_embedding(query_text)
        rows = await asyncio.to_thread(
            repository.search_multimedia_frames,
            query_embedding,
            query_text,
            body.limit,
            body.session_id,
            start_time,
            end_time,
        )
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(503, "Multimedia retrieval is unavailable") from exc

    results: list[MultimediaResult] = []
    for row in rows:
        # Defense in depth: the repository must apply the filter, but a
        # malformed adapter result must never widen the caller's scope.
        if str(row.get("session_id", "")) != body.session_id:
            continue
        score = row.get("combined_score")
        if not isinstance(score, (int, float)) or not math.isfinite(float(score)):
            continue
        similarity = row.get("semantic_similarity")
        similarity_value = (
            float(similarity)
            if isinstance(similarity, (int, float)) and math.isfinite(float(similarity))
            else None
        )
        ocr_texts = [str(item) for item in row.get("ocr_texts", [])]
        object_labels = [str(item) for item in row.get("object_labels", [])]
        verified = bool(row.get("verified", row.get("ocr_match", False) or row.get("object_match", False)))
        candidate_status = row.get("status")
        if candidate_status not in {"confirmed", "uncertain", "no_evidence"}:
            candidate_status = "confirmed" if verified else "uncertain"
        results.append(
            MultimediaResult(
                frame_id=str(row["frame_id"]),
                session_id=str(row["session_id"]),
                captured_at=row["captured_at"],
                semantic_similarity=similarity_value,
                ocr_texts=ocr_texts,
                object_labels=object_labels,
                ocr_match=bool(row.get("ocr_match", False)),
                object_match=bool(row.get("object_match", False)),
                combined_score=float(score),
                status=candidate_status,
                verified=verified,
                supporting_ocr_texts=[str(item) for item in row.get("supporting_ocr_texts", ocr_texts if row.get("ocr_match", False) else [])],
                associated_ocr_texts=[str(item) for item in row.get("associated_ocr_texts", [])],
                supporting_object_labels=[str(item) for item in row.get("supporting_object_labels", object_labels if row.get("object_match", False) else [])],
                ocr_evidence=[item for item in row.get("ocr_evidence", []) if isinstance(item, dict)],
                yolo_evidence=[item for item in row.get("object_evidence", []) if isinstance(item, dict)],
                explanation=(
                    "The frame has matching OCR or object-label evidence."
                    if verified
                    else "This is a semantic candidate without independent confirmation."
                ),
            )
        )
    if any(item.status == "confirmed" for item in results):
        status: Literal["confirmed", "uncertain", "no_evidence"] = "confirmed"
        explanation = "Matching OCR or YOLO evidence supports at least one retrieved frame."
    elif results:
        status = "uncertain"
        explanation = "Potentially relevant frames were retrieved, but independent evidence was insufficient."
    else:
        status = "no_evidence"
        explanation = f"I couldn't find reliable evidence of {query_text} in the frames I've analyzed."
    return MultimediaSearchResponse(results=results, status=status, explanation=explanation)


# --------------------------------------------------------------------------
# Dashboard timeline of stored frames (brief: "timeline of stored frames").
# Read-only; thumbnails are small and face-blurred, and fail closed.
# --------------------------------------------------------------------------
class TimelineFrame(BaseModel):
    frame_id: str
    captured_at: datetime
    width: int | None = None
    height: int | None = None
    ocr_texts: list[str] = Field(default_factory=list)
    object_labels: list[str] = Field(default_factory=list)


class TimelineResponse(BaseModel):
    session_id: str
    frames: list[TimelineFrame]


def _authorize_session(client: PairedClient, session_id: str) -> None:
    session = lookup_session(session_id)
    if client.client_type == "mobile":
        if session.device_id != client.device_id:
            raise HTTPException(403, "Not allowed to view this session")
    elif client.client_type == "dashboard":
        if not dashboard_link_service.authorized(client, session.device_id):
            raise HTTPException(404, "Session not found")
    else:
        raise HTTPException(403, "A paired mobile or dashboard client is required")


def _timeline_repository():
    coordinator = multimedia_runtime.coordinator
    repository = coordinator.repository if coordinator is not None else None
    if repository is None or not hasattr(repository, "list_session_frames"):
        raise HTTPException(503, "Frame timeline is unavailable")
    return repository


@router.get("/sessions/{session_id}/timeline", response_model=TimelineResponse)
async def session_timeline(
    session_id: str,
    client: Annotated[PairedClient, Depends(get_current_client)],
    limit: int = 30,
) -> TimelineResponse:
    _authorize_session(client, session_id)
    if not 1 <= limit <= 100:
        raise HTTPException(422, "limit must be between 1 and 100")
    repository = _timeline_repository()
    try:
        rows = await asyncio.to_thread(repository.list_session_frames, session_id, limit)
    except Exception as exc:
        raise HTTPException(503, "Frame timeline is unavailable") from exc
    frames = [
        TimelineFrame(
            frame_id=str(row["frame_id"]),
            captured_at=row["captured_at"],
            width=row.get("width"),
            height=row.get("height"),
            ocr_texts=[str(item) for item in row.get("ocr_texts", [])],
            object_labels=[str(item) for item in row.get("object_labels", [])],
        )
        for row in rows
        if str(row.get("session_id", session_id)) == session_id
    ]
    return TimelineResponse(session_id=session_id, frames=frames)


@router.get("/sessions/{session_id}/frames/{frame_id}/thumbnail")
async def frame_thumbnail(
    session_id: str,
    frame_id: str,
    client: Annotated[PairedClient, Depends(get_current_client)],
) -> Response:
    _authorize_session(client, session_id)
    repository = _timeline_repository()
    try:
        retrieved = await asyncio.to_thread(repository.get_frame, frame_id)
    except Exception as exc:
        raise HTTPException(404, "Frame not found") from exc
    if retrieved.stored.session_id != session_id:
        raise HTTPException(404, "Frame not found")
    try:
        import cv2

        from app.privacy.redaction import redact_image

        image = await asyncio.to_thread(redact_image, retrieved.image_bgr)
        height, width = image.shape[:2]
        if width > 320:
            image = cv2.resize(image, (320, max(1, round(height * 320 / width))), interpolation=cv2.INTER_AREA)
        ok, encoded = cv2.imencode(".jpg", image, [cv2.IMWRITE_JPEG_QUALITY, 80])
        if not ok:
            raise ValueError("JPEG encoding failed")
    except Exception as exc:
        # Fail closed: never return an un-redacted frame.
        raise HTTPException(503, "Thumbnail is unavailable") from exc
    return Response(encoded.tobytes(), media_type="image/jpeg", headers={"Cache-Control": "no-store"})
