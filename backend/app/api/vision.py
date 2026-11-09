
import asyncio
import logging

from datetime import datetime, timezone
from typing import Annotated

import numpy as np

from fastapi import (
    APIRouter,
    Depends,
    HTTPException,
)
from pydantic import BaseModel

from app.ai.object_detector import object_detector
from app.ai.text_recognizer import text_recognizer

from app.api.sessions import (
    SessionStatus,
    lookup_session,
)

from app.core.auth import (
    PairedClient,
    get_current_client,
)

from app.streaming.manager import stream_manager


logger = logging.getLogger("walklin.vision")

router = APIRouter(
    prefix="/vision",
    tags=["Computer Vision"],
)

# Only one CPU-heavy vision request at a time.
inference_lock = asyncio.Lock()


class ObjectResponse(BaseModel):
    label: str
    confidence: float
    bbox_xyxy: tuple[int, int, int, int]


class VisionResponse(BaseModel):
    session_id: str
    captured_at: datetime
    model: str
    inference_ms: float
    image_width: int
    image_height: int
    objects: list[ObjectResponse]


class TextLineResponse(BaseModel):
    text: str
    confidence: float
    bbox_xyxy: tuple[int, int, int, int] | None


class OCRResponse(BaseModel):
    session_id: str
    captured_at: datetime
    detection_model: str
    recognition_model: str
    inference_ms: float
    image_width: int
    image_height: int
    lines: list[TextLineResponse]
    combined_text: str


def get_session_frame(
    session_id: str,
    client: PairedClient,
) -> tuple[np.ndarray, datetime]:
    """
    Validate access and return a copy of the
    latest camera frame and its timestamp.
    """

    session = lookup_session(session_id)

    if (
        client.client_type != "dashboard"
        and session.device_id != client.device_id
    ):
        raise HTTPException(
            status_code=403,
            detail="Not allowed to access this session.",
        )

    if session.status != SessionStatus.ACTIVE:
        raise HTTPException(
            status_code=409,
            detail="The session is not active.",
        )

    samples = stream_manager.get_samples(session_id)

    if not samples:
        raise HTTPException(
            status_code=409,
            detail="No video frames are available yet.",
        )

    latest_frame = samples[-1]

    frame_age = (
        datetime.now(timezone.utc)
        - latest_frame.captured_at
    ).total_seconds()

    if frame_age > 5:
        raise HTTPException(
            status_code=409,
            detail="The latest camera frame is too old.",
        )

    return (
        latest_frame.image_bgr.copy(),
        latest_frame.captured_at,
    )


@router.post(
    "/sessions/{session_id}/detect",
    response_model=VisionResponse,
)
async def detect_objects(
    session_id: str,
    client: Annotated[
        PairedClient,
        Depends(get_current_client),
    ],
) -> VisionResponse:

    image, captured_at = get_session_frame(
        session_id, client
    )

    if inference_lock.locked():
        raise HTTPException(
            status_code=429,
            detail="Vision processing is already running.",
        )

    try:
        async with inference_lock:
            result = await asyncio.to_thread(
                object_detector.detect,
                image,
            )
    except Exception:
        logger.exception("YOLO detection failed.")

        raise HTTPException(
            status_code=503,
            detail="Object detection is unavailable.",
        )

    height, width = image.shape[:2]

    return VisionResponse(
        session_id=session_id,
        captured_at=captured_at,
        model=result.model_name,
        inference_ms=result.inference_ms,
        image_width=width,
        image_height=height,
        objects=[
            ObjectResponse(
                label=obj.label,
                confidence=obj.confidence,
                bbox_xyxy=obj.bbox_xyxy,
            )
            for obj in result.objects
        ],
    )


@router.post(
    "/sessions/{session_id}/ocr",
    response_model=OCRResponse,
)
async def recognize_text(
    session_id: str,
    client: Annotated[
        PairedClient,
        Depends(get_current_client),
    ],
) -> OCRResponse:

    image, captured_at = get_session_frame(
        session_id, client
    )

    if inference_lock.locked():
        raise HTTPException(
            status_code=429,
            detail="Vision processing is already running.",
        )

    try:
        async with inference_lock:
            result = await asyncio.to_thread(
                text_recognizer.recognize,
                image,
            )
    except Exception:
        logger.exception("OCR recognition failed.")

        raise HTTPException(
            status_code=503,
            detail="Text recognition is unavailable.",
        )

    height, width = image.shape[:2]

    return OCRResponse(
        session_id=session_id,
        captured_at=captured_at,
        detection_model=result.detection_model,
        recognition_model=result.recognition_model,
        inference_ms=result.inference_ms,
        image_width=width,
        image_height=height,
        lines=[
            TextLineResponse(
                text=line.text,
                confidence=line.confidence,
                bbox_xyxy=line.bbox_xyxy,
            )
            for line in result.lines
        ],
        combined_text=result.combined_text,
    )
