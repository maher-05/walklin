"""Canonical on-demand assistant endpoint.

This adapter deliberately delegates to the established grounded-question and
Gemini-first handlers so their authorization, fresh-frame checks and shared
flight gates remain the single implementation of inference.
"""
from __future__ import annotations

import logging
from datetime import datetime
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from app.api.questions import QuestionRequest, _intent, answer_question
from app.api.visual_questions import VisualQuestionRequest, visual_question
from app.core.auth import PairedClient, get_current_client

router = APIRouter(prefix="/sessions", tags=["Unified assistant"])
# Uvicorn config already enables this logger at INFO in the hybrid console.
logger = logging.getLogger("uvicorn.error")


class AskRequest(BaseModel):
    question: str = Field(min_length=1, max_length=300)
    cloud_consent: bool = False


class AskResponse(BaseModel):
    request_id: str
    session_id: str
    question: str
    answer: str
    language: str
    capability: Literal["object_detection", "ocr", "visual_question", "local_fallback", "unsupported"]
    provider: str
    uncertainty: str
    cloud_used: bool
    processing_ms: float
    source_frame_captured_at: datetime | None = None


_GROUNDED_INTENTS = {"objects", "presence", "count", "text"}


def _route(question: str, cloud_consent: bool = False) -> str:
    """Explicit opt-in makes Gemini first for *every* current-frame question.

    With cloud disabled, task-based routing uses OCR for reading, YOLO
    for object/count/presence and any otherwise-unclassified scene question.
    Explicitly unsupported categories still use the honest local refusal.
    """
    if cloud_consent:
        return "visual"
    return "grounded" if _intent(question) in _GROUNDED_INTENTS else "visual"


@router.post("/{session_id}/ask", response_model=AskResponse)
async def ask(
    session_id: str,
    request: AskRequest,
    client: Annotated[PairedClient, Depends(get_current_client)],
) -> AskResponse:
    question = request.question.strip()
    intent = _intent(question)
    route = _route(question, request.cloud_consent)
    # Only log the intent and selected engine. Spoken text and visual data stay private.
    logger.info("ask routing intent=%s route=%s cloud_consent=%s", intent, route, request.cloud_consent)
    if route == "grounded":
        result = await answer_question(session_id, QuestionRequest(question=question), client)
        capability: Literal["object_detection", "ocr", "visual_question", "local_fallback", "unsupported"] = (
            "ocr" if result.capability == "ocr"
            else "object_detection" if result.capability == "object_detection"
            else "unsupported"
        )
        provider = "local_ocr" if capability == "ocr" else "local_yolo" if capability == "object_detection" else "local_fallback"
        return AskResponse(
            request_id=result.request_id,
            session_id=result.session_id,
            question=question,
            answer=result.answer,
            language=result.language,
            capability=capability,
            provider=provider,
            uncertainty=result.uncertainty,
            cloud_used=False,
            processing_ms=result.processing_ms,
            source_frame_captured_at=result.source_frame_captured_at,
        )

    result = await visual_question(
        session_id,
        VisualQuestionRequest(question=question, cloud_consent=request.cloud_consent),
        client,
    )
    capability: Literal["object_detection", "ocr", "visual_question", "local_fallback", "unsupported"] = (
        "visual_question" if result.cloud_used
        else "ocr" if result.provider == "local_ocr"
        else "object_detection" if result.provider == "local_yolo"
        else "local_fallback"
    )
    return AskResponse(
        request_id=result.request_id or str(uuid4()),
        session_id=result.session_id,
        question=question,
        answer=result.answer,
        language=result.language,
        capability=capability,
        provider=result.provider,
        uncertainty=result.uncertainty,
        cloud_used=result.cloud_used,
        processing_ms=result.processing_ms,
        source_frame_captured_at=result.source_frame_captured_at,
    )
