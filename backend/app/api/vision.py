"""Walklin vision API: detection, OCR, scene analysis and routed questions."""

import asyncio
import logging
from datetime import datetime, timezone
from time import perf_counter
from typing import Annotated, Literal

import numpy as np
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from app.ai.object_detector import DetectionResult, object_detector
from app.ai.question_router import answer_from_ocr, route_question
from app.ai.scene_narrator import build_scene_description
from app.ai.text_recognizer import OCRResult, text_recognizer
from app.ai.vision_language_model import VLMObject, vision_language_model
from app.api.sessions import SessionStatus, lookup_session
from app.core.auth import PairedClient, get_current_client
from app.streaming.manager import stream_manager

logger = logging.getLogger("walklin.vision")

router = APIRouter(prefix="/vision", tags=["Computer Vision"])

# A single lock protects heavy local YOLO/OCR processing. The VLM
# has a separate lock so an Ollama request won't block a simple OCR query.
inference_lock = asyncio.Lock()
vlm_lock = asyncio.Lock()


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
    description: str
    object_detection: SceneDetectionResponse | None
    text_recognition: SceneTextResponse | None
    warnings: list[str]


class AskSceneRequest(BaseModel):
    question: str = Field(
        min_length=1,
        max_length=300,
        description="Natural-language question about the current camera frame.",
    )


class AskSceneResponse(BaseModel):
    session_id: str
    captured_at: datetime
    image_width: int
    image_height: int
    total_ms: float
    question: str
    answer: str
    answer_source: Literal["ocr", "objects", "vlm"]
    model: str
    # None: VLM was not invoked; bool: whether CPU was forced for VLM.
    used_cpu_fallback: bool | None
    # For fast routes, 'complete' means the selected model completed;
    # the omitted model was intentionally not run.
    evidence_status: Literal["complete", "partial", "none"]
    description: str
    object_detection: SceneDetectionResponse | None
    text_recognition: SceneTextResponse | None
    warnings: list[str]


def get_session_frame(
    session_id: str,
    client: PairedClient,
) -> tuple[np.ndarray, datetime]:
    """Authorize access and take one copy of the latest sampled frame."""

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
        datetime.now(timezone.utc) - latest_frame.captured_at
    ).total_seconds()

    if frame_age > 5:
        raise HTTPException(
            status_code=409,
            detail="The latest camera frame is too old.",
        )

    return latest_frame.image_bgr.copy(), latest_frame.captured_at


def check_inference_availability() -> None:
    if inference_lock.locked():
        raise HTTPException(
            status_code=429,
            detail="Vision processing is already running.",
        )


async def run_scene_evidence(
    image: np.ndarray,
) -> tuple[DetectionResult | None, OCRResult | None, list[str]]:
    """Run YOLO and OCR sequentially, permitting independent failures.

    Caller holds inference_lock.
    """
    detection_result: DetectionResult | None = None
    ocr_result: OCRResult | None = None
    warnings: list[str] = []

    try:
        detection_result = await asyncio.to_thread(object_detector.detect, image)
    except Exception:
        logger.exception("Scene evidence: YOLO failed.")
        warnings.append("Object detection was unavailable.")

    try:
        ocr_result = await asyncio.to_thread(text_recognizer.recognize, image)
    except Exception:
        logger.exception("Scene evidence: OCR failed.")
        warnings.append("Text recognition was unavailable.")

    return detection_result, ocr_result, warnings


def build_scene_outputs(
    detection_result: DetectionResult | None,
    ocr_result: OCRResult | None,
) -> tuple[
    Literal["complete", "partial", "none"],
    str,
    SceneDetectionResponse | None,
    SceneTextResponse | None,
]:
    """Convert model results to API representations and a short narration."""
    detection_response: SceneDetectionResponse | None = None
    text_response: SceneTextResponse | None = None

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

    if ocr_result is not None:
        text_response = SceneTextResponse(
            detection_model=ocr_result.detection_model,
            recognition_model=ocr_result.recognition_model,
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

    detected_objects = (
        detection_result.objects if detection_result is not None else []
    )
    recognized_text = (
        ocr_result.combined_text if ocr_result is not None else ""
    )
    description = build_scene_description(
        objects=detected_objects,
        combined_text=recognized_text,
    )

    evidence_status: Literal["complete", "partial", "none"]
    if detection_result is not None and ocr_result is not None:
        evidence_status = "complete"
    elif detection_result is not None or ocr_result is not None:
        evidence_status = "partial"
    else:
        evidence_status = "none"

    return evidence_status, description, detection_response, text_response


@router.post(
    "/sessions/{session_id}/detect",
    response_model=VisionResponse,
)
async def detect_objects(
    session_id: str,
    client: Annotated[PairedClient, Depends(get_current_client)],
) -> VisionResponse:
    image, captured_at = get_session_frame(session_id, client)
    check_inference_availability()

    try:
        async with inference_lock:
            result = await asyncio.to_thread(object_detector.detect, image)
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
    client: Annotated[PairedClient, Depends(get_current_client)],
) -> OCRResponse:
    image, captured_at = get_session_frame(session_id, client)
    check_inference_availability()

    try:
        async with inference_lock:
            result = await asyncio.to_thread(text_recognizer.recognize, image)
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


@router.post(
    "/sessions/{session_id}/analyze",
    response_model=SceneAnalysisResponse,
)
async def analyze_scene(
    session_id: str,
    client: Annotated[PairedClient, Depends(get_current_client)],
) -> SceneAnalysisResponse:
    """Preserved: YOLO+OCR on one frame, with deterministic narration."""
    image, captured_at = get_session_frame(session_id, client)
    height, width = image.shape[:2]
    check_inference_availability()
    started_at = perf_counter()

    async with inference_lock:
        detection_result, ocr_result, warnings = await run_scene_evidence(image)

    if detection_result is None and ocr_result is None:
        raise HTTPException(
            status_code=503,
            detail="Scene analysis is unavailable. Both vision models failed.",
        )

    evidence_status, description, detection_response, text_response = (
        build_scene_outputs(detection_result, ocr_result)
    )

    if warnings:
        description += " Some visual analysis was unavailable."

    status: Literal["complete", "partial"] = (
        "complete" if evidence_status == "complete" else "partial"
    )
    return SceneAnalysisResponse(
        session_id=session_id,
        captured_at=captured_at,
        image_width=width,
        image_height=height,
        total_ms=round((perf_counter() - started_at) * 1000, 2),
        status=status,
        description=description,
        object_detection=detection_response,
        text_recognition=text_response,
        warnings=warnings,
    )


@router.post(
    "/sessions/{session_id}/ask",
    response_model=AskSceneResponse,
)
async def ask_scene_question(
    session_id: str,
    payload: AskSceneRequest,
    client: Annotated[PairedClient, Depends(get_current_client)],
) -> AskSceneResponse:
    """Choose OCR, YOLO, or the full VLM based on a conservative rule.

    The route is selected *before* running heavy inference. Every model
    receives the same single captured frame for its invocation.
    """
    question = payload.question.strip()
    if not question:
        raise HTTPException(status_code=422, detail="Question must not be empty.")

    image, captured_at = get_session_frame(session_id, client)
    height, width = image.shape[:2]
    route = route_question(question)
    started_at = perf_counter()

    logger.info("Walklin /ask selected route: %s", route)

    # FAST ROUTE A: plain text reading requires only OCR.
    if route == "ocr":
        check_inference_availability()
        try:
            async with inference_lock:
                ocr_result = await asyncio.to_thread(
                    text_recognizer.recognize, image
                )
        except Exception:
            logger.exception("Fast OCR question failed.")
            raise HTTPException(
                status_code=503,
                detail="Text recognition is unavailable.",
            )

        _, description, _, text_response = build_scene_outputs(None, ocr_result)
        return AskSceneResponse(
            session_id=session_id,
            captured_at=captured_at,
            image_width=width,
            image_height=height,
            total_ms=round((perf_counter() - started_at) * 1000, 2),
            question=question,
            answer=answer_from_ocr(ocr_result.combined_text),
            answer_source="ocr",
            model=ocr_result.recognition_model,
            used_cpu_fallback=None,
            evidence_status="complete",
            description=description,
            object_detection=None,
            text_recognition=text_response,
            warnings=[],
        )

    # FAST ROUTE B: explicitly listing objects needs YOLO only.
    if route == "objects":
        check_inference_availability()
        try:
            async with inference_lock:
                detection_result = await asyncio.to_thread(
                    object_detector.detect, image
                )
        except Exception:
            logger.exception("Fast object-list question failed.")
            raise HTTPException(
                status_code=503,
                detail="Object detection is unavailable.",
            )

        _, description, detection_response, _ = build_scene_outputs(
            detection_result, None
        )
        return AskSceneResponse(
            session_id=session_id,
            captured_at=captured_at,
            image_width=width,
            image_height=height,
            total_ms=round((perf_counter() - started_at) * 1000, 2),
            question=question,
            answer=description,
            answer_source="objects",
            model=detection_result.model_name,
            used_cpu_fallback=None,
            evidence_status="complete",
            description=description,
            object_detection=detection_response,
            text_recognition=None,
            warnings=[],
        )

    # FULL ROUTE: ambiguous/interpretive questions use the VLM.
    # Retain the existing YOLO+OCR evidence behavior.
    check_inference_availability()
    async with inference_lock:
        detection_result, ocr_result, warnings = await run_scene_evidence(image)

    evidence_status, description, detection_response, text_response = (
        build_scene_outputs(detection_result, ocr_result)
    )
    if warnings:
        description += " Some visual analysis was unavailable."

    vlm_objects: list[VLMObject] = []
    if detection_result is not None:
        vlm_objects = [
            VLMObject(label=obj.label, confidence=obj.confidence)
            for obj in detection_result.objects
        ]

    recognized_text = ocr_result.combined_text if ocr_result is not None else ""

    # Don't hold inference_lock for a lengthy GPU Ollama request;
    # other camera requests can still access YOLO/OCR in the meantime.
    if vlm_lock.locked():
        raise HTTPException(
            status_code=429,
            detail="A visual question is already being answered.",
        )

    try:
        async with vlm_lock:
            vlm_result = await asyncio.to_thread(
                vision_language_model.ask,
                image,
                question,
                description,
                recognized_text,
                vlm_objects,
            )
    except Exception:
        logger.exception("Visual question answering failed.")
        raise HTTPException(
            status_code=503,
            detail=(
                "Visual question answering is unavailable. "
                "Check that Ollama is running and qwen3-vl:2b is installed."
            ),
        )

    return AskSceneResponse(
        session_id=session_id,
        captured_at=captured_at,
        image_width=width,
        image_height=height,
        total_ms=round((perf_counter() - started_at) * 1000, 2),
        question=question,
        answer=vlm_result.answer,
        answer_source="vlm",
        model=vlm_result.model_name,
        used_cpu_fallback=vlm_result.used_cpu_fallback,
        evidence_status=evidence_status,
        description=description,
        object_detection=detection_response,
        text_recognition=text_response,
        warnings=warnings,
    )
