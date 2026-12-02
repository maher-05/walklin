"""Authenticated, on-demand object detection over the latest sampled frame."""
from __future__ import annotations

import asyncio
import logging
import time
from datetime import datetime, timezone
from typing import Annotated
from uuid import uuid4

import numpy as np
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from app.ai_engine.client import (
    AIEngineBusy,
    AIEngineFailure,
    AIEngineTimeout,
    AIEngineUnavailable,
    detect_objects,
)
from app.api.sessions import SessionStatus, lookup_session
from app.core.auth import PairedClient, get_current_client
from app.streaming.manager import stream_manager
from app.multimedia.runtime import multimedia_runtime

router = APIRouter(prefix="/sessions", tags=["Object detection"])
logger = logging.getLogger(__name__)
MAX_FRAME_AGE_SECONDS = 5.0
TIMEOUT_SECONDS = 20.0


class Detection(BaseModel):
    label: str
    confidence: float = Field(ge=0, le=1)
    bbox_xyxy: list[float] = Field(min_length=4, max_length=4)


class ObjectsResponse(BaseModel):
    request_id: str
    session_id: str
    source_frame_captured_at: datetime
    model: str
    image_width: int
    image_height: int
    detections: list[Detection]
    processing_ms: float


class DetectionFlightGate:
    """One active worker protects a single CPU model after HTTP cancellation."""

    def __init__(self) -> None:
        self._lock = asyncio.Lock()
        self._task: asyncio.Task[dict] | None = None
        self._background = False

    async def run(
        self, image: np.ndarray, timeout_seconds: float = TIMEOUT_SECONDS,
        background: bool = False,
    ) -> dict:
        """Run one detection. A background check (proactive warnings) never
        makes a user's question fail: the question waits for the short
        background run to finish instead of getting "busy"."""
        loop = asyncio.get_running_loop()
        deadline = loop.time() + timeout_seconds
        while True:
            async with self._lock:
                pending = self._task if self._task is not None and not self._task.done() else None
                if pending is None:
                    task = asyncio.create_task(
                        asyncio.to_thread(detect_objects, image, timeout_seconds)
                    )
                    self._task = task
                    self._background = background
                    task.add_done_callback(self._finished)
                    break
                if background or not self._background:
                    raise AIEngineBusy("Detection engine is busy")
            remaining = deadline - loop.time()
            if remaining <= 0:
                raise AIEngineBusy("Detection engine is busy")
            await asyncio.wait({pending}, timeout=remaining)
        return await asyncio.wait_for(asyncio.shield(task), timeout=timeout_seconds)

    def _finished(self, task: asyncio.Task[dict]) -> None:
        if not task.cancelled():
            try:
                task.exception()
            except asyncio.CancelledError:
                pass
        if self._task is task:
            self._task = None


_flight_gate = DetectionFlightGate()
# Shared with the optional automatic analyzer.  Keeping one gate protects the
# single CPU YOLO worker from overlapping manual/background inference.
detection_flight_gate = _flight_gate


@router.post("/{session_id}/objects", response_model=ObjectsResponse)
async def detect_session_objects(
    session_id: str,
    client: Annotated[PairedClient, Depends(get_current_client)],
) -> ObjectsResponse:
    session = lookup_session(session_id)
    if client.client_type != "mobile" or client.device_id != session.device_id:
        raise HTTPException(403, "Only the owning mobile device can request detection")
    if session.status != SessionStatus.ACTIVE:
        raise HTTPException(409, "Session has ended")
    samples = stream_manager.get_samples(session_id)
    if not samples:
        raise HTTPException(409, "No sampled camera frame is available")
    sample = samples[-1]
    if (datetime.now(timezone.utc) - sample.captured_at).total_seconds() > MAX_FRAME_AGE_SECONDS:
        raise HTTPException(409, "The latest camera frame is stale")
    image = sample.image_bgr.copy()
    started = time.perf_counter()
    try:
        result = await _flight_gate.run(image)
    except asyncio.TimeoutError:
        logger.warning("Detection request timed out for session %s", session_id)
        raise HTTPException(504, "Object detection timed out")
    except AIEngineBusy:
        raise HTTPException(429, "Detection engine is busy; wait for the previous request")
    except AIEngineTimeout:
        logger.warning("Detection transport timed out for session %s", session_id)
        raise HTTPException(504, "Detection engine request timed out")
    except AIEngineUnavailable:
        logger.warning("Detection engine unavailable for session %s", session_id)
        raise HTTPException(503, "Detection engine is unavailable")
    except AIEngineFailure:
        logger.warning("Detection engine failed for session %s", session_id)
        raise HTTPException(502, "Object detection failed")
    if lookup_session(session_id).status != SessionStatus.ACTIVE:
        raise HTTPException(409, "Session ended while object detection was processing")
    detections = [Detection.model_validate(item) for item in result.get("detections", [])]
    multimedia_runtime.schedule_object_persistence(
        session_id,
        sample.captured_at,
        int(result.get("image_width", image.shape[1])),
        int(result.get("image_height", image.shape[0])),
        [item.model_dump() for item in detections],
    )
    return ObjectsResponse(
        request_id=str(uuid4()),
        session_id=session_id,
        source_frame_captured_at=sample.captured_at,
        model=str(result.get("model", "yolo26n")),
        image_width=int(result.get("image_width", image.shape[1])),
        image_height=int(result.get("image_height", image.shape[0])),
        detections=detections,
        processing_ms=round((time.perf_counter() - started) * 1000, 2),
    )
