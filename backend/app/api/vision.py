
import asyncio
import logging

from datetime import datetime, timezone
from time import perf_counter
from typing import Annotated, Literal

import numpy as np

from fastapi import (
    APIRouter,
    Depends,
    HTTPException,
)
from pydantic import BaseModel

from app.ai.object_detector import object_detector
from app.ai.text_recognizer import text_recognizer
from app.ai.scene_narrator import build_scene_description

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

inference_lock = asyncio.Lock()


# ==========================================
# Response models
# ==========================================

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


class SceneDetectionResponse(BaseModel):
    model: str
    inference_ms: float
    objects: list[ObjectResponse]


class SceneTextResponse(BaseModel):
    detection_model: str
    recognition_model: str
    inference_ms: float
    lines: list[TextLineResponse]
    combined_text: str


class SceneAnalysisResponse(BaseModel):
    session_id: str
    captured_at: datetime
    image_width: int
    image_height: int
    total_ms: float

    status: Literal["complete", "partial"]

    # NEW: Ready for text-to-speech.
    description: str

    object_detection: SceneDetectionResponse | None
    text_recognition: SceneTextResponse | None

    warnings: list[str]


# ==========================================
# Shared frame retrieval
# ==========================================

def get_session_frame(
    session_id: str,
    client: PairedClient,
) -> tuple[np.ndarray, datetime]:
    """
    Validate access to the session and return
    a copy of the latest WebRTC camera frame.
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

    samples = stream_manager.get_samples(
        session_id
    )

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


def check_inference_availability() -> None:
    """
    Avoid overlapping expensive vision requests.
    """

    if inference_lock.locked():
        raise HTTPException(
            status_code=429,
            detail="Vision processing is already running.",
        )


# ==========================================
# Existing YOLO endpoint
# ==========================================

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
        session_id,
        client,
    )

    check_inference_availability()

    try:
        async with inference_lock:
            result = await asyncio.to_thread(
                object_detector.detect,
                image,
            )

    except Exception:
        logger.exception(
            "YOLO detection failed."
        )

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


# ==========================================
# Existing OCR endpoint
# ==========================================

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
        session_id,
        client,
    )

    check_inference_availability()

    try:
        async with inference_lock:
            result = await asyncio.to_thread(
                text_recognizer.recognize,
                image,
            )

    except Exception:
        logger.exception(
            "OCR recognition failed."
        )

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


# ==========================================
# Unified Scene Analysis + Description
# ==========================================

@router.post(
    "/sessions/{session_id}/analyze",
    response_model=SceneAnalysisResponse,
)
async def analyze_scene(
    session_id: str,
    client: Annotated[
        PairedClient,
        Depends(get_current_client),
    ],
) -> SceneAnalysisResponse:
    """
    Run YOLO and OCR on one camera frame.

    Generate a short, evidence-based description
    suitable for mobile text-to-speech.
    """

    # 1. Retrieve one frame for both models.
    image, captured_at = get_session_frame(
        session_id,
        client,
    )

    height, width = image.shape[:2]

    check_inference_availability()

    started_at = perf_counter()

    detection_result = None
    ocr_result = None

    warnings: list[str] = []

    # 2. Process the frame with both models.
    async with inference_lock:

        try:
            detection_result = await asyncio.to_thread(
                object_detector.detect,
                image,
            )

        except Exception:
            logger.exception(
                "Scene analysis: YOLO failed."
            )

            warnings.append(
                "Object detection was unavailable."
            )

        try:
            ocr_result = await asyncio.to_thread(
                text_recognizer.recognize,
                image,
            )

        except Exception:
            logger.exception(
                "Scene analysis: OCR failed."
            )

            warnings.append(
                "Text recognition was unavailable."
            )

    # 3. Both models failed.
    if (
        detection_result is None
        and ocr_result is None
    ):
        raise HTTPException(
            status_code=503,
            detail=(
                "Scene analysis is unavailable. "
                "Both vision models failed."
            ),
        )

    # 4. Prepare the object detection response.
    detection_response = None

    if detection_result is not None:
        detection_response = SceneDetectionResponse(
            model=detection_result.model_name,
            inference_ms=detection_result.inference_ms,
            objects=[
                ObjectResponse(
                    label=obj.label,
                    confidence=obj.confidence,
                    bbox_xyxy=obj.bbox_xyxy,
                )
                for obj in detection_result.objects
            ],
        )

    # 5. Prepare the OCR response.
    text_response = None

    if ocr_result is not None:
        text_response = SceneTextResponse(
            detection_model=(
                ocr_result.detection_model
            ),
            recognition_model=(
                ocr_result.recognition_model
            ),
            inference_ms=ocr_result.inference_ms,
            lines=[
                TextLineResponse(
                    text=line.text,
                    confidence=line.confidence,
                    bbox_xyxy=line.bbox_xyxy,
                )
                for line in ocr_result.lines
            ],
            combined_text=ocr_result.combined_text,
        )

    # 6. NEW: Generate the natural-language
    #    description from available visual evidence.
    detected_objects = (
        detection_result.objects
        if detection_result is not None
        else []
    )

    recognized_text = (
        ocr_result.combined_text
        if ocr_result is not None
        else ""
    )

    description = build_scene_description(
        objects=detected_objects,
        combined_text=recognized_text,
    )

    # Make partial analysis explicit in speech.
    if warnings:
        description += (
            " Some visual analysis was unavailable."
        )

    # 7. Calculate the processing time.
    total_ms = (
        perf_counter() - started_at
    ) * 1000

    status: Literal["complete", "partial"] = (
        "complete"
        if (
            detection_result is not None
            and ocr_result is not None
        )
        else "partial"
    )

    # 8. Return raw evidence and its description.
    return SceneAnalysisResponse(
        session_id=session_id,
        captured_at=captured_at,
        image_width=width,
        image_height=height,
        total_ms=round(total_ms, 2),
        status=status,
        description=description,
        object_detection=detection_response,
        text_recognition=text_response,
        warnings=warnings,
    )
