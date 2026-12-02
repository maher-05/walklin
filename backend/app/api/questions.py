"""Small deterministic question layer; it is not a visual-language model."""
from __future__ import annotations

import asyncio
import re
import unicodedata
import time
from datetime import datetime, timezone
from typing import Annotated
from uuid import uuid4

import numpy as np
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from app.ai_engine.client import AIEngineBusy, AIEngineFailure, AIEngineTimeout, AIEngineUnavailable, recognize
from app.api.objects import _flight_gate as detection_flight_gate
from app.api.ocr import _flight_gate as ocr_flight_gate
from app.api.sessions import SessionStatus, lookup_session
from app.core.auth import PairedClient, get_current_client
from app.core.dashboard_links import dashboard_link_service
from app.perception.grounded import FRENCH_LABELS, matches_label, summary
from app.streaming.manager import stream_manager
from app.conversation.manager import conversation_manager
from app.conversation.models import ConversationExchange

router = APIRouter(prefix="/sessions", tags=["Grounded questions"])
MAX_FRAME_AGE_SECONDS = 5.0
# Deliberately classify *tasks*, not memorized question sentences.
# Most unclassified camera questions fall back to a grounded YOLO object
# summary. Local YOLO cannot infer identity, actions, navigation or safety.
#
# Block questions that would turn a list of objects into unsafe conclusions
# or that clearly ask for knowledge not present in the current image.
_UNSUPPORTED_TASK = re.compile(
    r"\b(?:safe|safely|safety|unsafe|danger|dangerous|hazard|"
    r"cross(?:ing)?|traffic|navigate|navigation|directions|"
    r"distance|how far|how fast|speed|identity|identify (?:the )?person|"
    r"who is|who are|how old|age of|emotion|feelings|"
    r"securite|dangereux|dangereuse|danger|traverser|"
    r"itineraire|distance|qui est|quel age|"
    r"weather|forecast|temperature|joke|capital|president|"
    r"news|actualites|meteo|blague|what time|quelle heure|"
    r"color|colour|couleur|doing|activity|action|behavior|behaviour|"
    r"should|ought|advice|conseil)\b"
)
# A request to use "your own words" is NOT a request to read writing
# from the camera. Only route "words"/"mots" to OCR in a text-on-surface
# context; keep the other explicit reading indicators unchanged.
_TEXT_TASK = re.compile(
    r"\b(?:text|read|reading|written|letter|letters|"
    r"texte|lire|lis|lisez|ecrit|ecriture|panneau|"
    r"sign says|says on|written on|"
    # "What does the sign say?", "What does this say?", "What did it say?"
    r"(?:does|do|did) (?:(?:the|that|this|these|those|it) )?(?:\w+ )?say|"
    r"words? (?:on|in|from|under|above|printed|displayed|written)|"
    r"words? (?:are|is) (?:written|printed|on|in|shown)|"
    r"(?:printed|visible|displayed) words?|"
    r"mots? (?:sur|dans|ecrits?|affiches?|imprimes?)|"
    r"(?:quels|quel) mots?)\b"
)
_COUNT_TASK = re.compile(r"\b(?:how many|combien)\b")
_PRESENCE_TASK = re.compile(
    r"\b(?:is there|are there|do you see|can you see|"
    r"y a t il|vois tu|voyez vous)\b"
)


def _normalize_question(question: str) -> str:
    """Normalize Whisper punctuation, contractions and French accents."""
    plain = unicodedata.normalize("NFKD", question.casefold().replace("’", "'"))
    plain = "".join(char for char in plain if not unicodedata.combining(char))
    return " ".join(re.sub(r"[^\w\s]", " ", plain).split())


class QuestionRequest(BaseModel):
    question: str = Field(min_length=1, max_length=300)


class QuestionResponse(BaseModel):
    request_id: str
    session_id: str
    source_frame_captured_at: datetime
    answer: str
    language: str
    capability: str
    uncertainty: str
    detections: list[dict] = []
    ocr_text: str | None = None
    processing_ms: float


def _intent(question: str) -> str:
    """Select a local *capability*, independent of how a question is phrased.

    A camera-scene request with no recognizable task should report only
    detections, never invent visual reasoning. Guarded requests are refused.
    """
    text = _normalize_question(question)
    if _UNSUPPORTED_TASK.search(text):
        return "unsupported"
    if _TEXT_TASK.search(text):
        return "text"
    if _COUNT_TASK.search(text):
        return "count"
    # A yes/no detector check only makes sense with a named supported object.
    # "Can you see anything?" should produce a general object summary.
    if _PRESENCE_TASK.search(text) and _asked_label(question, "en") is not None:
        return "presence"
    return "objects"


def _asked_label(question: str, language: str) -> str | None:
    text = question.casefold()
    labels = {
        "cup", "laptop", "person", "backpack", "notebook", "book", "bottle",
        "chair", "table", "phone", "keyboard", "mouse", "monitor",
    }
    for label in labels:
        if label in text or FRENCH_LABELS.get(label, "") in text or (label == "person" and "people" in text):
            return label
    return None


async def _answer_question(
    session_id: str,
    request: QuestionRequest,
    client: Annotated[PairedClient, Depends(get_current_client)],
    *,
    capture_conversation: bool = True,
    authorized_device_id: str | None = None,
    authorized_link_id: str | None = None,
) -> QuestionResponse:
    session = lookup_session(session_id)
    if authorized_device_id is None and (client.client_type != "mobile" or client.device_id != session.device_id):
        raise HTTPException(403, "Only the owning mobile device can ask questions")
    if authorized_device_id is not None and session.device_id != authorized_device_id:
        raise HTTPException(403, "Dashboard is not linked to this phone session")
    if authorized_link_id is not None:
        if client.client_type != "dashboard" or dashboard_link_service.link_for(client, session.device_id) is None:
            raise HTTPException(404, "Session not found")
        if not conversation_manager.chat_enabled(session_id, authorized_link_id):
            raise HTTPException(403, "Interactive dashboard questions are disabled")
    if session.status != SessionStatus.ACTIVE:
        raise HTTPException(409, "Session has ended")
    samples = stream_manager.get_samples(session_id)
    if not samples:
        raise HTTPException(409, "No sampled camera frame is available")
    sample = samples[-1]
    if (datetime.now(timezone.utc) - sample.captured_at).total_seconds() > MAX_FRAME_AGE_SECONDS:
        raise HTTPException(409, "The latest camera frame is stale")
    image: np.ndarray = sample.image_bgr.copy()
    language = session.language
    intent = _intent(request.question)
    started = time.perf_counter()
    exchange: ConversationExchange | None = (
        conversation_manager.begin_exchange(session_id, request.question)
        if capture_conversation else None
    )
    try:
        if intent == "text":
            result = await ocr_flight_gate.run(image, language, 20.0)
            text = str(result.get("text", ""))
            answer = text or ("Je ne peux lire aucun texte." if language == "fr" else "I cannot read any text.")
            capability, uncertainty, detections = "ocr", "text_found" if text else "no_text", []
        elif intent == "unsupported":
            answer = ("Le système actuel ne peut pas répondre à cette question avec la détection d’objets et la lecture de texte." if language == "fr" else "The current perception system cannot determine that from object detection and text reading.")
            capability, uncertainty, text, detections = "unsupported", "not_available", None, []
        else:
            result = await detection_flight_gate.run(image)
            detections = list(result.get("detections", []))
            text = None
            capability = "object_detection"
            if intent == "objects":
                answer, uncertainty = summary(detections, language)
            else:
                label = _asked_label(request.question, language)
                if label is None:
                    answer = ("Je ne peux compter ou vérifier que les objets détectés pris en charge." if language == "fr" else "I can only count or check supported detected objects.")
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
                        answer = (f"Je détecte {count} {display}." if language == "fr" else f"I detect {count} {display}{'' if count == 1 else 's'}.")
                        uncertainty = "detections"
    except asyncio.TimeoutError:
        if exchange is not None:
            conversation_manager.fail_exchange(exchange, "The assistant timed out while processing the question.")
        raise HTTPException(504, "Perception request timed out")
    except AIEngineBusy:
        if exchange is not None:
            conversation_manager.fail_exchange(exchange, "The assistant is busy. Please try again.")
        raise HTTPException(429, "Perception engine is busy")
    except AIEngineTimeout:
        if exchange is not None:
            conversation_manager.fail_exchange(exchange, "The assistant timed out while processing the question.")
        raise HTTPException(504, "Perception engine request timed out")
    except AIEngineUnavailable:
        if exchange is not None:
            conversation_manager.fail_exchange(exchange, "The assistant is temporarily unavailable.")
        raise HTTPException(503, "Perception engine is unavailable")
    except AIEngineFailure:
        if exchange is not None:
            conversation_manager.fail_exchange(exchange, "The assistant could not complete visual inference.")
        raise HTTPException(502, "Perception inference failed")
    if lookup_session(session_id).status != SessionStatus.ACTIVE:
        if exchange is not None:
            conversation_manager.fail_exchange(exchange, "The assistant session ended before the answer was ready.")
        raise HTTPException(409, "Session ended while perception was processing")
    if authorized_link_id is not None:
        if dashboard_link_service.link_for(client, session.device_id) is None:
            if exchange is not None:
                conversation_manager.fail_exchange(exchange, "The dashboard authorization was revoked before the answer was ready.")
            raise HTTPException(404, "Session not found")
        if not conversation_manager.chat_enabled(session_id, authorized_link_id):
            if exchange is not None:
                conversation_manager.fail_exchange(exchange, "Dashboard questions were disabled before the answer was ready.")
            raise HTTPException(403, "Interactive dashboard questions are disabled")
    result = QuestionResponse(request_id=str(uuid4()), session_id=session_id, source_frame_captured_at=sample.captured_at, answer=answer, language=language, capability=capability, uncertainty=uncertainty, detections=detections, ocr_text=text, processing_ms=round((time.perf_counter() - started) * 1000, 2))
    if exchange is not None:
        conversation_manager.complete_exchange(
            exchange,
            text=result.answer,
            request_id=result.request_id,
            provider="local_ocr" if result.capability == "ocr" else "local_yolo" if result.capability == "object_detection" else "local_fallback",
            capability=result.capability,
            uncertainty=result.uncertainty,
            processing_ms=result.processing_ms,
            cloud_used=False,
        )
    return result


@router.post("/{session_id}/questions", response_model=QuestionResponse)
async def answer_question(
    session_id: str,
    request: QuestionRequest,
    client: Annotated[PairedClient, Depends(get_current_client)],
) -> QuestionResponse:
    session = lookup_session(session_id)
    if client.client_type != "mobile" or client.device_id != session.device_id:
        raise HTTPException(403, "Only the owning mobile device can ask questions")
    if session.status != SessionStatus.ACTIVE:
        raise HTTPException(409, "Session has ended")
    exchange = conversation_manager.begin_exchange(session_id, request.question)
    try:
        result = await _answer_question(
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
            else "The assistant could not complete the request.",
        )
        raise
    conversation_manager.complete_exchange(
        exchange,
        text=result.answer,
        request_id=result.request_id,
        provider="local_ocr" if result.capability == "ocr" else "local_yolo" if result.capability == "object_detection" else "local_fallback",
        capability=result.capability,
        uncertainty=result.uncertainty,
        processing_ms=result.processing_ms,
        cloud_used=False,
    )
    return result
