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

from app.ai_engine.client import AIEngineBusy, AIEngineFailure, AIEngineTimeout, AIEngineUnavailable
from app.api.objects import _flight_gate as detection_flight_gate
from app.api.ocr import _flight_gate as ocr_flight_gate
from app.api.questions import _asked_label, _intent
from app.perception.grounded import FRENCH_LABELS, matches_label, summary
from app.perception.orchestrator import run_gemini_first
from app.ai_engine.visual_client import ask_local_vision
from app.api.sessions import SessionStatus, lookup_session
from app.core.auth import PairedClient, get_current_client
from app.streaming.manager import stream_manager
from app.conversation.manager import conversation_manager
from app.conversation.models import ConversationExchange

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
    fallback_used: bool = False
    fallback_reason: str | None = None
    detections: list[dict] = Field(default_factory=list)
    ocr_text: str | None = None
    uncertainty: str = "model_answer"


async def _local_fallback(image: np.ndarray, question: str, language: str) -> dict:
    """Answer supported questions with the existing local engines only."""
    intent = _intent(question)
    if intent == "text":
        result = await ocr_flight_gate.run(image, language, 20.0)
        text = str(result.get("text", ""))
        return {
            "answer": text or ("Je ne peux lire aucun texte." if language == "fr" else "I cannot read any text."),
            "provider": "local_ocr",
            "model": "paddleocr",
            "cloud_used": False,
            "ocr_text": text or None,
            "uncertainty": "text_found" if text else "no_text",
        }
    if intent not in {"objects", "presence", "count"}:
        return {
            "answer": ("La question dépasse les capacités locales actuelles." if language == "fr" else "This question is outside the current local perception capabilities."),
            "provider": "local_fallback",
            "model": "none",
            "cloud_used": False,
            "uncertainty": "not_available",
        }
    result = await detection_flight_gate.run(image)
    detections = list(result.get("detections", []))
    if intent == "objects":
        answer, uncertainty = summary(detections, language)
    else:
        label = _asked_label(question, language)
        if label is None:
            answer = ("Je ne peux vérifier que les objets pris en charge." if language == "fr" else "I can only verify supported detected objects.")
            uncertainty = "unsupported_object"
        else:
            matching = [item for item in detections if matches_label(label, item.get("label"))]
            count = sum(1 for item in matching if float(item.get("confidence", 0)) >= 0.5)
            display = FRENCH_LABELS.get(label, label) if language == "fr" else label
            if intent == "presence":
                if count:
                    answer = f"Oui, je détecte {display}." if language == "fr" else f"Yes, I detect a {display}."
                    uncertainty = "confirmed_detection"
                elif matching:
                    answer = f"Je vois peut-être {display}, mais la confiance est faible." if language == "fr" else f"I may detect {display}, but the confidence is low."
                    uncertainty = "low_confidence"
                else:
                    answer = f"Je n'ai pas de preuve suffisante pour confirmer {display}." if language == "fr" else f"I do not have enough evidence to confirm {display}."
                    uncertainty = "insufficient_evidence"
            else:
                answer = f"Je détecte {count} {display}." if language == "fr" else f"I detect {count} {display}{'' if count == 1 else 's'}."
                uncertainty = "detections"
    return {
        "answer": answer,
        "provider": "local_yolo",
        "model": str(result.get("model", "yolo26n")),
        "cloud_used": False,
        "detections": detections,
        "uncertainty": uncertainty,
    }


async def _visual_question(
    session_id: str,
    request: VisualQuestionRequest,
    client: Annotated[PairedClient, Depends(get_current_client)],
    *,
    capture_conversation: bool = True,
) -> VisualQuestionResponse:
    request_id = str(uuid4())
    session = lookup_session(session_id)
    if client.client_type != "mobile" or client.device_id != session.device_id:
        raise HTTPException(403, "Only the owning mobile device can ask visual questions")
    provider = os.getenv("WALKLIN_VLM_PROVIDER", "gemini").strip().lower()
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
    exchange: ConversationExchange | None = (
        conversation_manager.begin_exchange(session_id, request.question)
        if capture_conversation else None
    )
    try:
        result, fallback_used, fallback_reason = await run_gemini_first(
            provider=provider,
            cloud_consent=request.cloud_consent,
            cloud_runner=lambda: _flight.run(image, request.question, session.language),
            local_runner=lambda: _local_fallback(image, request.question, session.language),
        )
    except asyncio.TimeoutError:
        if exchange is not None:
            conversation_manager.fail_exchange(exchange, "The assistant timed out while processing the question.")
        raise HTTPException(504, "Visual and local perception timed out")
    except AIEngineBusy:
        if exchange is not None:
            conversation_manager.fail_exchange(exchange, "The assistant is busy. Please try again.")
        raise HTTPException(429, "Local perception engine is busy")
    except AIEngineTimeout:
        if exchange is not None:
            conversation_manager.fail_exchange(exchange, "The assistant timed out while processing the question.")
        raise HTTPException(504, "Local perception engine timed out")
    except AIEngineUnavailable:
        if exchange is not None:
            conversation_manager.fail_exchange(exchange, "The assistant is temporarily unavailable.")
        raise HTTPException(503, "Visual provider and local perception are unavailable")
    except AIEngineFailure:
        if exchange is not None:
            conversation_manager.fail_exchange(exchange, "The assistant could not complete visual inference.")
        raise HTTPException(502, "Visual provider and local perception failed")
    if fallback_used:
        logger.warning("visual fallback request_id=%s reason=%s", request_id, fallback_reason)
    if lookup_session(session_id).status != SessionStatus.ACTIVE:
        if exchange is not None:
            conversation_manager.fail_exchange(exchange, "The assistant session ended before the answer was ready.")
        raise HTTPException(409, "Session ended while visual question was processing")
    response = VisualQuestionResponse(request_id=request_id, session_id=session_id, source_frame_captured_at=sample.captured_at, answer=result["answer"], language=session.language, provider=result["provider"], model=result["model"], processing_ms=round((time.perf_counter()-started)*1000,2), limitation="Image-grounded answer only; it cannot establish safety, distance, navigation, or identity.", cloud_used=bool(result.get("cloud_used", False)), fallback_used=fallback_used, fallback_reason=fallback_reason, detections=list(result.get("detections", [])), ocr_text=result.get("ocr_text"), uncertainty=str(result.get("uncertainty", "model_answer")))
    if exchange is not None:
        conversation_manager.complete_exchange(
            exchange,
            text=response.answer,
            request_id=response.request_id,
            provider=response.provider,
            capability="visual_question" if response.cloud_used else response.provider,
            uncertainty=response.uncertainty,
            processing_ms=response.processing_ms,
            cloud_used=response.cloud_used,
        )
    return response


@router.post("/{session_id}/visual-questions", response_model=VisualQuestionResponse)
async def visual_question(
    session_id: str,
    request: VisualQuestionRequest,
    client: Annotated[PairedClient, Depends(get_current_client)],
) -> VisualQuestionResponse:
    session = lookup_session(session_id)
    if client.client_type != "mobile" or client.device_id != session.device_id:
        raise HTTPException(403, "Only the owning mobile device can ask visual questions")
    if session.status != SessionStatus.ACTIVE:
        raise HTTPException(409, "Session has ended")
    exchange = conversation_manager.begin_exchange(session_id, request.question)
    try:
        result = await _visual_question(
            session_id, request, client, capture_conversation=False
        )
    except HTTPException as exc:
        conversation_manager.fail_exchange(
            exchange,
            "The assistant timed out while processing the question."
            if exc.status_code == 504
            else "The assistant is busy. Please try again."
            if exc.status_code == 429
            else "The assistant is temporarily unavailable."
            if exc.status_code == 503
            else "The assistant could not complete visual inference."
            if exc.status_code == 502
            else "The assistant could not complete the request.",
        )
        raise
    conversation_manager.complete_exchange(
        exchange,
        text=result.answer,
        request_id=result.request_id,
        provider=result.provider,
        capability="visual_question" if result.cloud_used else result.provider,
        uncertainty=result.uncertainty,
        processing_ms=result.processing_ms,
        cloud_used=result.cloud_used,
    )
    return result
