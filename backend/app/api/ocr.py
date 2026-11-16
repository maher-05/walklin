from __future__ import annotations
import asyncio, time
from datetime import datetime, timezone
from typing import Annotated
from uuid import uuid4
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from app.ai_engine.client import AIEngineFailure, AIEngineUnavailable, recognize
from app.api.sessions import SessionStatus, lookup_session
from app.core.auth import PairedClient, get_current_client
from app.streaming.manager import stream_manager

router = APIRouter(prefix="/sessions", tags=["OCR"])
_lock = asyncio.Semaphore(1)
MAX_FRAME_AGE_SECONDS = 5.0
TIMEOUT_SECONDS = 20.0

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
        async with _lock:
            result = await asyncio.wait_for(asyncio.to_thread(recognize, image, session.language, TIMEOUT_SECONDS), timeout=TIMEOUT_SECONDS + 1)
    except asyncio.TimeoutError: raise HTTPException(504, "OCR inference timed out")
    except AIEngineUnavailable: raise HTTPException(503, "AI Engine is unavailable")
    except AIEngineFailure: raise HTTPException(502, "OCR inference failed")
    if lookup_session(session_id).status != SessionStatus.ACTIVE:
        raise HTTPException(409, "Session ended while OCR was processing")
    text = str(result.get("text", ""))
    return OCRResponse(request_id=str(uuid4()), session_id=session_id, source_frame_captured_at=sample.captured_at, text=text, language=str(result.get("language", session.language)), processing_ms=round((time.perf_counter()-started)*1000,2), status="text_found" if text.strip() else "no_text")
