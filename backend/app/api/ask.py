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

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import BaseModel, Field

from app.api.questions import QuestionRequest, _intent, answer_question
from app.api.visual_questions import VisualQuestionRequest, visual_question
from app.api.memory import MemorySearchRequest, _owner, ask_memory
from app.api.sessions import lookup_session
from app.core.auth import PairedClient, get_current_client
from app.conversation.manager import conversation_manager
from app.conversation.models import ConversationExchange

router = APIRouter(prefix="/sessions", tags=["Unified assistant"])
# Uvicorn config already enables this logger at INFO in the hybrid console.
logger = logging.getLogger("uvicorn.error")


class AskRequest(BaseModel):
    question: str = Field(min_length=1, max_length=300)
    cloud_consent: bool = False
    route: Literal["auto", "live", "history"] = "auto"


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


def _conversation_failure(status_code: int) -> str:
    if status_code == 429:
        return "The assistant is busy. Please try again."
    if status_code == 504:
        return "The assistant timed out while processing the question."
    if status_code == 503:
        return "The assistant is temporarily unavailable."
    if status_code == 502:
        return "The assistant could not complete visual inference."
    if status_code == 409:
        return "The assistant could not complete the request because the session or camera frame is unavailable."
    return "The assistant could not complete the request."


def _safe_begin(session_id: str, question: str) -> ConversationExchange:
    try:
        return conversation_manager.begin_exchange(session_id, question)
    except Exception:
        logger.exception("Conversation user-event publication failed")
        return ConversationExchange(exchange_id=str(uuid4()), session_id=session_id)


def _safe_complete(exchange: ConversationExchange, **kwargs) -> None:
    try:
        conversation_manager.complete_exchange(exchange, **kwargs)
    except Exception:
        logger.exception("Conversation assistant-event publication failed")


def _safe_failure(exchange: ConversationExchange, text: str) -> None:
    try:
        conversation_manager.fail_exchange(exchange, text)
    except Exception:
        logger.exception("Conversation failure-event publication failed")

# Broad temporal task indicators, not a list of complete spoken questions.
_HISTORY_TIME = re.compile(
    r"\b(?:earlier|previous|previously|before|yesterday|ago|remember|"
    r"last (?:time|seen|saw|scene|frame|picture|image|night|week|month|year)|when did|where did|"
    r"have i (?:ever )?seen|used to|"
    r"hier|auparavant|avant|dernierement|la derniere fois|"
    r"quand (?:est ce que )?j ai|ou (?:est ce que )?j ai|"
    r"qu est ce que j ai (?:vu|lu|entendu)|ou ai je vu)\b"
)
_HISTORY_CONTENT = re.compile(
    r"\bwhat (?:was|were) (?:written|on|the (?:number|text|label))\b|"
    r"\bwhat did (?:i|we|you|that) (?:see|read|hear|say)|"
    r"\bwhat did (?:was )?(?:written|say|read)\b|"
    r"\bwhat did .* (?:say|read|see)\b|"
    r"\bqu est ce qui etait ecrit\b|\bque disait\b|"
    r"\bqu est ce que j ai lu\b|\bquel (?:etait )?(?:le )?(?:numero|texte|nom)\b"
)


def _is_historical(question: str) -> bool:
    from app.api.questions import _normalize_question
    normalized = _normalize_question(question)
    if re.search(r"\b(?:now|currently|today|maintenant|actuellement)\b", normalized):
        return False
    return bool(_HISTORY_TIME.search(normalized) or _HISTORY_CONTENT.search(normalized))



def _route(question: str, cloud_consent: bool = False, route: Literal["auto", "live", "history"] = "auto") -> str:
    """Explicit opt-in makes Gemini first for *every* current-frame question.

    With cloud disabled, task-based routing uses OCR for reading, YOLO
    for object/count/presence and any otherwise-unclassified scene question.
    Explicitly unsupported categories still use the honest local refusal.
    """
    if route == "history":
        return "history"
    if route == "live":
        return "visual" if cloud_consent else "grounded"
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
    memory_owner_id: Annotated[str | None, Header(alias="X-Walklin-Memory-Id")] = None,
    memory_secret: Annotated[str | None, Header(alias="X-Walklin-Memory-Secret")] = None,
) -> AskResponse:
    question = request.question.strip()
    intent = _intent(question)
    route = _route(question, request.cloud_consent, request.route)
    # Only log the intent and selected engine. Spoken text and visual data stay private.
    logger.info("ask routing intent=%s route=%s cloud_consent=%s", intent, route, request.cloud_consent)
    session = None
    try:
        session = lookup_session(session_id)
    except HTTPException:
        # The delegated compatibility handlers retain their own validation;
        # this also keeps direct unit-level routing tests independent of the
        # process-global session registry. Historical routing needs a session
        # because it is explicitly tied to the owning phone.
        if route == "history":
            raise
    if session is not None:
        if client.client_type != "mobile" or session.device_id != client.device_id:
            raise HTTPException(403, "Only the owning phone can ask questions.")
        if getattr(session, "status", "active") != "active":
            raise HTTPException(409, "Session has ended")
    exchange = _safe_begin(session_id, question)
    try:
        if route == "history":
            started = time.perf_counter()
            assert session is not None
            owner = await _owner(client, memory_owner_id, memory_secret)
            history_language = session.language if session.language in {"en", "fr"} else "en"
            found = await ask_memory(
                MemorySearchRequest(query_text=question, language=history_language), owner
            )
            first = found.results[0] if found.results else None
            response = AskResponse(
                request_id=str(uuid4()),
                session_id=session_id,
                question=question,
                answer=found.answer,
                language=session.language,
                capability="history_search",
                provider="local_history",
                uncertainty=found.status,
                cloud_used=False,
                processing_ms=round((time.perf_counter() - started) * 1000, 2),
                source_frame_captured_at=first.captured_at if first else None,
                history_results=[item.model_dump(mode="json") for item in found.results],
            )
        elif route == "grounded":
            with conversation_manager.suppress_capture():
                result = await answer_question(session_id, QuestionRequest(question=question), client)
            capability: Literal["object_detection", "ocr", "visual_question", "local_fallback", "unsupported"] = (
                "ocr" if result.capability == "ocr"
                else "object_detection" if result.capability == "object_detection"
                else "unsupported"
            )
            provider = "local_ocr" if capability == "ocr" else "local_yolo" if capability == "object_detection" else "local_fallback"
            response = AskResponse(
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
        else:
            with conversation_manager.suppress_capture():
                result = await visual_question(
                    session_id,
                    VisualQuestionRequest(question=question, cloud_consent=request.cloud_consent),
                    client,
                )
            capability = (
                "visual_question" if result.cloud_used
                else "ocr" if result.provider == "local_ocr"
                else "object_detection" if result.provider == "local_yolo"
                else "local_fallback"
            )
            response = AskResponse(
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
    except HTTPException as exc:
        _safe_failure(exchange, _conversation_failure(exc.status_code))
        raise
    _safe_complete(
        exchange,
        text=response.answer,
        request_id=response.request_id,
        provider=response.provider,
        capability=response.capability,
        uncertainty=response.uncertainty,
        processing_ms=response.processing_ms,
        cloud_used=response.cloud_used,
    )
    return response
