from __future__ import annotations

import asyncio
import logging
import os
import time
from datetime import datetime, timezone
from typing import Annotated
from uuid import uuid4

import numpy as np
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from app.ai_engine.client import AIEngineAuthFailure, AIEngineBusy, AIEngineFailure, AIEngineInvalidModel, AIEngineRateLimited, AIEngineTimeout, AIEngineUnavailable
from app.ai_engine.visual_client import ask_local_vision
from app.api.sessions import SessionStatus, lookup_session
from app.core.auth import PairedClient, get_current_client
from app.streaming.manager import stream_manager

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/sessions", tags=["Visual questions"])
MAX_FRAME_AGE_SECONDS = 5.0
TIMEOUT_SECONDS = 45.0


class _VisualFlight:
    def __init__(self) -> None:
        self.lock = asyncio.Lock()
        self.task: asyncio.Task[dict] | None = None

    async def run(self, image: np.ndarray, question: str, language: str) -> dict:
        async with self.lock:
            if self.task is not None and not self.task.done():
                raise AIEngineBusy("Visual model is busy")
            self.task = asyncio.create_task(asyncio.to_thread(ask_local_vision, image, question, language, TIMEOUT_SECONDS))
            task = self.task
            task.add_done_callback(self._finished)
        return await asyncio.wait_for(asyncio.shield(task), timeout=TIMEOUT_SECONDS)

    def _finished(self, task: asyncio.Task[dict]) -> None:
        if self.task is task:
            self.task = None


_flight = _VisualFlight()


class VisualQuestionRequest(BaseModel):
    question: str = Field(min_length=1, max_length=300)
    cloud_consent: bool = False


class VisualQuestionResponse(BaseModel):
    request_id: str
    session_id: str
    source_frame_captured_at: datetime
    answer: str
    language: str
    provider: str
    model: str
    processing_ms: float
    limitation: str
    cloud_used: bool


@router.post("/{session_id}/visual-questions", response_model=VisualQuestionResponse)
async def visual_question(session_id: str, request: VisualQuestionRequest, client: Annotated[PairedClient, Depends(get_current_client)]) -> VisualQuestionResponse:
    request_id = str(uuid4())
    session = lookup_session(session_id)
    if client.client_type != "mobile" or client.device_id != session.device_id:
        raise HTTPException(403, "Only the owning mobile device can ask visual questions")
    provider = os.getenv("WALKLIN_VLM_PROVIDER", "gemini")
    if provider == "gemini" and not request.cloud_consent:
        raise HTTPException(403, "Explicit cloud consent is required for Gemini visual inference")
    if session.status != SessionStatus.ACTIVE:
        raise HTTPException(409, "Session has ended")
    samples = stream_manager.get_samples(session_id)
    if not samples:
        raise HTTPException(409, "No sampled camera frame is available")
    sample = samples[-1]
    if (datetime.now(timezone.utc) - sample.captured_at).total_seconds() > MAX_FRAME_AGE_SECONDS:
        raise HTTPException(409, "The latest camera frame is stale")
    image: np.ndarray = sample.image_bgr.copy()
    started = time.perf_counter()
    try:
        result = await _flight.run(image, request.question, session.language)
    except asyncio.TimeoutError:
        logger.warning("visual failure request_id=%s class=TimeoutError status=timeout", request_id)
        raise HTTPException(504, "Visual model timed out")
    except AIEngineBusy:
        logger.warning("visual failure request_id=%s class=AIEngineBusy status=busy", request_id)
        raise HTTPException(429, "Visual model is busy")
    except AIEngineTimeout:
        logger.warning("visual failure request_id=%s class=AIEngineTimeout status=timeout", request_id)
        raise HTTPException(504, "Visual model request timed out")
    except AIEngineAuthFailure:
        logger.warning("visual failure request_id=%s class=AIEngineAuthFailure status=auth", request_id)
        raise HTTPException(502, "Visual provider authentication failed")
    except AIEngineInvalidModel:
        logger.warning("visual failure request_id=%s class=AIEngineInvalidModel status=model", request_id)
        raise HTTPException(502, "Configured visual model is unavailable")
    except AIEngineRateLimited:
        logger.warning("visual failure request_id=%s class=AIEngineRateLimited status=rate_limited", request_id)
        raise HTTPException(429, "Visual provider quota or rate limit reached")
    except AIEngineUnavailable:
        logger.warning("visual failure request_id=%s class=AIEngineUnavailable status=unavailable", request_id)
        raise HTTPException(503, "Visual model is unavailable")
    except AIEngineFailure:
        logger.warning("visual failure request_id=%s class=AIEngineFailure status=inference", request_id)
        raise HTTPException(502, "Visual model inference failed")
    if lookup_session(session_id).status != SessionStatus.ACTIVE:
        raise HTTPException(409, "Session ended while visual question was processing")
    return VisualQuestionResponse(request_id=request_id, session_id=session_id, source_frame_captured_at=sample.captured_at, answer=result["answer"], language=session.language, provider=result["provider"], model=result["model"], processing_ms=round((time.perf_counter()-started)*1000,2), limitation="Image-grounded answer only; it cannot establish safety, distance, navigation, or identity.", cloud_used=bool(result.get("cloud_used", False)))
