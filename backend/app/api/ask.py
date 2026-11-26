"""Canonical on-demand assistant endpoint.

This adapter deliberately delegates to the established grounded-question and
Gemini-first handlers so their authorization, fresh-frame checks and shared
flight gates remain the single implementation of inference.
"""
from __future__ import annotations

import re
from datetime import datetime
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from app.api.questions import QuestionRequest, _intent, answer_question
from app.api.visual_questions import VisualQuestionRequest, visual_question
from app.core.auth import PairedClient, get_current_client

router = APIRouter(prefix="/sessions", tags=["Unified assistant"])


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


_SCENE_WORDS = re.compile(
    r"\b(scene|describe|surroundings|around me|in front of me|what is happening)\b"
    r"|\b(d[eé]cris|sc[eè]ne|autour de moi|devant moi)\b",
    re.IGNORECASE,
)


def _route(question: str) -> str:
    """Choose one existing capability without starting inference."""
    if _SCENE_WORDS.search(question):
        return "visual"
    intent = _intent(question)
    return "grounded" if intent in {"objects", "presence", "count", "text"} else "visual"


@router.post("/{session_id}/ask", response_model=AskResponse)
async def ask(
    session_id: str,
    request: AskRequest,
    client: Annotated[PairedClient, Depends(get_current_client)],
) -> AskResponse:
    question = request.question.strip()
    if _route(question) == "grounded":
        result = await answer_question(session_id, QuestionRequest(question=question), client)
        capability: Literal["object_detection", "ocr", "visual_question", "local_fallback", "unsupported"] = (
            "ocr" if result.capability == "ocr" else "object_detection"
        )
        provider = "local_ocr" if capability == "ocr" else "local_yolo"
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
        "visual_question" if result.cloud_used else "local_fallback"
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
