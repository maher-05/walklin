"""Canonical on-demand assistant endpoint.

This adapter deliberately delegates to the established grounded-question and
Gemini-first handlers so their authorization, fresh-frame checks and shared
flight gates remain the single implementation of inference.
"""
from __future__ import annotations

import logging
import re
import time
from datetime import datetime
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from app.api.questions import QuestionRequest, _intent, answer_question
from app.api.visual_questions import VisualQuestionRequest, visual_question
from app.api.history import HistorySearchRequest, search_history
from app.api.sessions import lookup_session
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
    capability: Literal["object_detection", "ocr", "visual_question", "local_fallback", "unsupported", "history_search"]
    provider: str
    uncertainty: str
    cloud_used: bool
    processing_ms: float
    source_frame_captured_at: datetime | None = None
    history_results: list[dict] = Field(default_factory=list)


_GROUNDED_INTENTS = {"objects", "presence", "count", "text"}

# Broad temporal task indicators, not a list of complete spoken questions.
_HISTORY_TIME = re.compile(
    r"\b(?:earlier|previous|previously|before|yesterday|ago|remember|"
    r"last (?:time|seen|saw|scene|frame|picture|image|night|week|month|year)|when did|where did|what did|"
    r"have i (?:ever )?seen|used to|"
    r"hier|auparavant|avant|dernierement|la derniere fois|"
    r"quand (?:est ce que )?j ai|ou (?:est ce que )?j ai)\b"
)


def _is_historical(question: str) -> bool:
    from app.api.questions import _normalize_question
    return bool(_HISTORY_TIME.search(_normalize_question(question)))



def _route(question: str, cloud_consent: bool = False) -> str:
    """Explicit opt-in makes Gemini first for *every* current-frame question.

    With cloud disabled, task-based routing uses OCR for reading, YOLO
    for object/count/presence and any otherwise-unclassified scene question.
    Explicitly unsupported categories still use the honest local refusal.
    """
    if _is_historical(question):
        return "history"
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
    if route == "history":
        started = time.perf_counter()
        session = lookup_session(session_id)
        if client.client_type != "mobile" or session.device_id != client.device_id:
            raise HTTPException(403, "Only the owning phone can search its visual history.")
        latest = bool(re.search(r"\b(?:last|most recent|latest|derniere|dernier)\b", question.casefold()))
        found = await search_history(
            HistorySearchRequest(query_text=question, latest_first=latest),
            client,
        )
        first = found.results[0] if found.results else None
        if first is not None and first.verified:
            labels = ", ".join(first.object_labels[:5])
            detail = f" Recorded objects include: {labels}." if labels else ""
            answer = (
                f"I found recorded evidence matching your question at "
                f"{first.captured_at.isoformat()}.{detail}"
            )
        elif first is not None:
            answer = (
                f"I found a potentially related earlier scene at "
                f"{first.captured_at.isoformat()}, but I cannot verify its contents."
            )
        else:
            answer = "I could not find matching evidence in your indexed and retained visual history."
        return AskResponse(
            request_id=str(uuid4()),
            session_id=session_id,
            question=question,
            answer=answer,
            language=session.language,
            capability="history_search",
            provider="local_history",
            uncertainty=found.status,
            cloud_used=False,
            processing_ms=round((time.perf_counter() - started) * 1000, 2),
            source_frame_captured_at=first.captured_at if first else None,
            history_results=[item.model_dump(mode="json") for item in found.results],
        )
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
