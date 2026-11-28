"""Phone-authenticated, persistent, opt-in image memory controls and search."""
from __future__ import annotations

import asyncio
import logging
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field

from app.core.auth import PairedClient, get_current_client
from app.multimedia.history import history_store
from app.multimedia.runtime import multimedia_runtime

router = APIRouter(prefix="/mobile/history", tags=["Phone image retrieval"])
logger = logging.getLogger("walklin.history")


class HistorySettingsResponse(BaseModel):
    enabled: bool
    available: bool
    applies_to: Literal["new_sessions"] = "new_sessions"
    note: str = "Enabling indexes new assistant sessions only. Disabling prevents retrieval and future indexing; it does not delete existing multimedia files."


class HistorySettingsUpdate(BaseModel):
    enabled: bool


class HistorySearchRequest(BaseModel):
    query_text: str = Field(min_length=1, max_length=300)
    limit: int = Field(default=3, ge=1, le=10)
    latest_first: bool = False


class HistoryScene(BaseModel):
    frame_id: str
    image_path: str | None = None
    session_id: str
    captured_at: datetime
    similarity: float | None = None
    object_labels: list[str] = Field(default_factory=list)
    ocr_texts: list[str] = Field(default_factory=list)
    verified: bool
    status: Literal["confirmed", "uncertain"]
    combined_score: float


class HistorySearchResponse(BaseModel):
    status: Literal["confirmed", "uncertain", "no_evidence"]
    results: list[HistoryScene]
    explanation: str


def _history_owner(client: PairedClient) -> str:
    if client.client_type != "mobile":
        raise HTTPException(403, "Image history is restricted to the owning phone.")
    if not client.history_id:
        raise HTTPException(
            409, "Phone has no persistent history identity. Re-enroll with a recovery secret."
        )
    return client.history_id


def _indexing_available() -> bool:
    indexer = multimedia_runtime.embedding_indexer
    if indexer is None:
        return False
    check_paths = getattr(indexer, "_paths", None)
    if callable(check_paths):
        try:
            return check_paths() is not None
        except (OSError, ValueError):
            return False
    return True


@router.get("/settings", response_model=HistorySettingsResponse)
async def history_settings(
    client: Annotated[PairedClient, Depends(get_current_client)]
) -> HistorySettingsResponse:
    owner = _history_owner(client)
    try:
        enabled = await asyncio.to_thread(history_store.enabled, owner)
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(503, "History settings database is unavailable.") from exc
    return HistorySettingsResponse(
        enabled=enabled, available=_indexing_available()
    )


@router.patch("/settings", response_model=HistorySettingsResponse)
async def set_history_settings(
    body: HistorySettingsUpdate,
    client: Annotated[PairedClient, Depends(get_current_client)],
) -> HistorySettingsResponse:
    owner = _history_owner(client)
    if body.enabled and not _indexing_available():
        raise HTTPException(503, "Multimedia storage/indexing is unavailable.")
    try:
        enabled = await asyncio.to_thread(history_store.set_enabled, owner, body.enabled)
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(503, "Could not persist image retrieval setting.") from exc
    if not enabled:
        # Immediately stop admitting new image embeddings for this phone's
        # active sessions. In-flight embeddings may complete.
        from app.api.sessions import sessions
        for item in sessions.values():
            if item.device_id == client.device_id:
                multimedia_runtime.disallow_history_indexing(item.session_id)
    return HistorySettingsResponse(
        enabled=enabled, available=_indexing_available()
    )


class HistoryImportRequest(BaseModel):
    session_id: str = Field(min_length=1, max_length=100)


class HistoryImportResponse(BaseModel):
    status: Literal["imported"] = "imported"
    session_id: str


@router.post("/import-known-session", response_model=HistoryImportResponse)
async def import_known_session(
    body: HistoryImportRequest,
    client: Annotated[PairedClient, Depends(get_current_client)],
) -> HistoryImportResponse:
    """Explicitly adopt a previous session ONLY if still provably phone-owned.

    Legacy sessions from before restart cannot be claimed this way because
    their in-memory bearer owner no longer exists. Never accept the claimed
    session ID as proof on its own.
    """
    owner = _history_owner(client)
    from app.api.sessions import lookup_session, SessionStatus
    session = lookup_session(body.session_id)
    if session.device_id != client.device_id:
        raise HTTPException(404, "Session not found.")
    try:
        if not await asyncio.to_thread(history_store.enabled, owner):
            raise HTTPException(403, "Enable Image Retrieval before importing a session.")
        await asyncio.to_thread(history_store.bind_session, body.session_id, owner)
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(503, "Could not import historical session.") from exc
    if session.status == SessionStatus.ACTIVE:
        multimedia_runtime.allow_history_indexing(body.session_id)
    return HistoryImportResponse(session_id=body.session_id)


@router.get("/frames/{frame_id}/image", response_class=Response)
async def get_historical_image(
    frame_id: str,
    client: Annotated[PairedClient, Depends(get_current_client)],
) -> Response:
    owner = _history_owner(client)
    try:
        enabled = await asyncio.to_thread(history_store.enabled, owner)
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(503, "History settings unavailable.") from exc
    if not enabled:
        raise HTTPException(403, "Image Retrieval is OFF.")
    try:
        permitted = await asyncio.to_thread(history_store.owns_frame, owner, frame_id)
    except Exception as exc:
        raise HTTPException(503, "Historical image permission check unavailable.") from exc
    if not permitted:
        # Same response for an unknown frame and another phone's frame.
        raise HTTPException(404, "Historical frame not found.")
    coordinator = multimedia_runtime.coordinator
    if coordinator is None:
        raise HTTPException(503, "Stored image retrieval unavailable.")
    try:
        import cv2
        retrieved = await asyncio.to_thread(coordinator.repository.get_frame, frame_id)
        ok, encoded = await asyncio.to_thread(cv2.imencode, ".jpg", retrieved.image_bgr)
        if not ok:
            raise RuntimeError("Stored frame cannot be encoded.")
    except Exception as exc:
        raise HTTPException(404, "Stored image is no longer available.") from exc
    return Response(
        content=encoded.tobytes(),
        media_type="image/jpeg",
        headers={"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"},
    )


@router.post("/search", response_model=HistorySearchResponse)
async def search_history(
    body: HistorySearchRequest,
    client: Annotated[PairedClient, Depends(get_current_client)],
) -> HistorySearchResponse:
    owner = _history_owner(client)
    if multimedia_runtime.coordinator is None:
        raise HTTPException(503, "Historical multimedia storage is unavailable.")
    try:
        enabled = await asyncio.to_thread(history_store.enabled, owner)
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(503, "History settings database is unavailable.") from exc
    if not enabled:
        raise HTTPException(403, "Image Retrieval is OFF. Enable it in phone Settings.")
    query = body.query_text.strip()
    if not query:
        raise HTTPException(422, "Historical query is empty.")
    indexer = multimedia_runtime.embedding_indexer
    embedding = None
    if indexer is not None:
        try:
            embedding = await indexer.text_embedding(query)
        except Exception as exc:
            # Still allow grounded stored YOLO/OCR search if the OpenCLIP
            # interpreter or worker is absent; do not fabricate similarity.
            logger.warning("OpenCLIP query unavailable; searching object/OCR evidence (%s)", type(exc).__name__)
    try:
        rows = await asyncio.to_thread(
            history_store.search, owner, embedding, query, body.limit,
            latest_first=body.latest_first
        )
    except Exception as exc:
        raise HTTPException(503, "Historical scene search is unavailable.") from exc
    results = [
        HistoryScene(
            **row,
            image_path=f"/api/v1/mobile/history/frames/{row['frame_id']}/image"
        )
        for row in rows
    ]
    if any(item.verified for item in results):
        return HistorySearchResponse(
            status="confirmed", results=results,
            explanation="Retrieved frames include matching recorded object or text evidence.",
        )
    if results:
        return HistorySearchResponse(
            status="uncertain", results=results,
            explanation="Only visual-similarity candidates were found; their contents are not independently verified.",
        )
    return HistorySearchResponse(
        status="no_evidence", results=[],
        explanation="No matching evidence was found in this phone's indexed and retained history.",
    )
