from __future__ import annotations
import asyncio
import logging
import time
from datetime import datetime, timezone
from typing import Annotated
from uuid import uuid4
from fastapi import APIRouter, Depends, HTTPException
import numpy as np
from pydantic import BaseModel
from app.ai_engine.client import (
    AIEngineBusy,
    AIEngineFailure,
    AIEngineTimeout,
    AIEngineUnavailable,
    recognize,
)
from app.api.sessions import SessionStatus, lookup_session
from app.core.auth import PairedClient, get_current_client
from app.streaming.manager import stream_manager
from app.multimedia.runtime import multimedia_runtime

router = APIRouter(prefix="/sessions", tags=["OCR"])
logger = logging.getLogger(__name__)
MAX_FRAME_AGE_SECONDS = 5.0
TIMEOUT_SECONDS = 20.0


class OCRFlightGate:
    """Keep one inference registered until its synchronous worker has finished."""

    def __init__(self) -> None:
        self._lock = asyncio.Lock()
        self._task: asyncio.Task[dict] | None = None

    async def run(
        self, image: np.ndarray, language: str, timeout_seconds: float
    ) -> dict:
        async with self._lock:
            if self._task is not None and not self._task.done():
                raise AIEngineBusy("AI Engine is busy")
            task = asyncio.create_task(
                asyncio.to_thread(recognize, image, language, timeout_seconds)
            )
            self._task = task
            task.add_done_callback(self._finished)
        # wait_for cancellation cannot stop a running to_thread call. Shield it
        # and keep the task as the active flight until it actually completes.
        return await asyncio.wait_for(asyncio.shield(task), timeout=timeout_seconds)

    def _finished(self, task: asyncio.Task[dict]) -> None:
        if not task.cancelled():
            try:
                task.exception()  # consume a late exception after request timeout
            except asyncio.CancelledError:
                pass
        if self._task is task:
            self._task = None


_flight_gate = OCRFlightGate()
# Shared with the optional automatic analyzer.  Keeping one gate ensures a
# timed-out manual request and a background request cannot overlap CPU OCR.
ocr_flight_gate = _flight_gate

class OCRResponse(BaseModel):
    request_id: str; session_id: str; source_frame_captured_at: datetime
    text: str; language: str; processing_ms: float; status: str

@router.post("/{session_id}/ocr", response_model=OCRResponse)
async def run_ocr(session_id: str, client: Annotated[PairedClient, Depends(get_current_client)]) -> OCRResponse:
    session = lookup_session(session_id)
    if client.client_type != "mobile" or client.device_id != session.device_id:
        raise HTTPException(403, "Only the owning mobile device can request OCR")
    if session.status != SessionStatus.ACTIVE:
        raise HTTPException(409, "Session has ended")
    samples = stream_manager.get_samples(session_id)
    if not samples: raise HTTPException(409, "No sampled camera frame is available")
    sample = samples[-1]; age = (datetime.now(timezone.utc) - sample.captured_at).total_seconds()
    if age > MAX_FRAME_AGE_SECONDS: raise HTTPException(409, "The latest camera frame is stale")
    image = sample.image_bgr.copy(); started = time.perf_counter()
    try:
        result = await _flight_gate.run(image, session.language, TIMEOUT_SECONDS)
    except asyncio.TimeoutError:
        logger.warning("OCR request timed out for session %s", session_id)
        raise HTTPException(504, "OCR inference timed out")
    except AIEngineBusy:
        raise HTTPException(429, "AI Engine is busy; wait for the previous request")
    except AIEngineTimeout:
        logger.warning("AI Engine transport timed out for session %s", session_id)
        raise HTTPException(504, "AI Engine request timed out")
    except AIEngineUnavailable:
        logger.warning("AI Engine unavailable for session %s", session_id)
        raise HTTPException(503, "AI Engine is unavailable")
    except AIEngineFailure:
        logger.warning("AI Engine inference failed for session %s", session_id)
        raise HTTPException(502, "OCR inference failed")
    if lookup_session(session_id).status != SessionStatus.ACTIVE:
        raise HTTPException(409, "Session ended while OCR was processing")
    text = str(result.get("text", ""))
    if text.strip():
        multimedia_runtime.schedule_ocr_persistence(
            session_id, sample.captured_at, text
        )
    return OCRResponse(request_id=str(uuid4()), session_id=session_id, source_frame_captured_at=sample.captured_at, text=text, language=str(result.get("language", session.language)), processing_ms=round((time.perf_counter()-started)*1000,2), status="text_found" if text.strip() else "no_text")
