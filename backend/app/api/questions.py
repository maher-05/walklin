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
from app.perception.grounded import FRENCH_LABELS, summary
from app.streaming.manager import stream_manager

router = APIRouter(prefix="/sessions", tags=["Grounded questions"])
MAX_FRAME_AGE_SECONDS = 5.0
# Common spoken camera questions from Faster-Whisper, including contractions
# and French phrases. These request a *list of detectable objects*, not a
# free-form VLM explanation. Local answers must remain grounded in YOLO.
_GENERAL_OBJECT_PATTERNS = (
    r"\bwhat (?:objects?|items?|things?) (?:can|do|could) you see\b",
    r"\bwhat (?:can|do|could) you see\b",
    # Flexible word orders that speech recognition often returns.
    r"\bwhat (?:are you seeing|can i see|is visible)\b",
    r"\bwhat you (?:can|do|could) see\b",
    r"\b(?:can|could|would) you see what(?: is| s) (?:in front of me|around me|near me|here)\b",
    r"\b(?:can|could|would) you (?:tell me|show me) what(?: is| s) (?:in front of me|around me|near me|here)\b",
    r"\b(?:could|can) you tell me (?:the )?(?:things?|objects?|items?) (?:you see|in front of me|around me)\b",
    r"\bwhat (?:is|are) (?:you )?(?:seeing|visible) (?:in front of me|around me|here|now|right now)\b",
    r"\b(?:what is|what s|what are) (?:right )?(?:in front of me|around me) (?:now|right now)?\b",
    r"\b(?:show|tell) me (?:what you see|what is in front of me|what is around me)\b",
    r"\bwhat(?: is| s) (?:there |right )?(?:in front of me|around me|near me|here|in (?:this|the) room)\b",
    r"\b(?:tell me|show me|describe|list|name|identify) (?:the |all |some )?"
    r"(?:objects?|things?|items?|scene|surroundings|environment|room|what you (?:can )?see|what(?: is| s) (?:in front of me|around me))\b",
    r"\b(?:can|could|would) you (?:tell me|describe|list|name) "
    r"(?:what you (?:can )?see|what(?: is| s) (?:in front of me|around me)|the (?:scene|objects?|surroundings))\b",
    r"\b(?:can|do) you see (?:anything|something)\b",
    r"\b(?:que vois tu|que voyez vous|que tu vois|que vous voyez)\b",
    r"\bqu est ce que (?:tu vois|vous voyez)\b",
    r"\bqu est ce qu il y a (?:devant moi|autour de moi|ici)\b",
    r"\b(?:decris|decrivez|decrire|dis moi|dites moi) "
    r"(?:ce que (?:tu vois|vous voyez)|la scene|les objets|mon environnement|autour de moi|devant moi)\b",
    r"\b(?:quels objets|quelles choses|des objets)\b",
)
_GENERAL_OBJECT_QUESTION = tuple(re.compile(pattern) for pattern in _GENERAL_OBJECT_PATTERNS)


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
    text = _normalize_question(question)
    # OCR wins even when the question also mentions the scene or surroundings.
    if re.search(r"\b(?:text|read|reading|words|written|texte|lire|lis|lisez|ecrit|ecriture)\b", text):
        return "text"
    if re.search(r"\b(?:how many|combien)\b", text):
        return "count"
    if any(pattern.search(text) for pattern in _GENERAL_OBJECT_QUESTION):
        return "objects"
    if re.search(r"\b(?:what objects|describe|decri\w*|objets)\b", text):
        return "objects"
    if re.search(
        r"\b(?:is there|are there|do you see|can you see|y a t il|vois tu|voyez vous)\b",
        text,
    ):
        return "presence"
    return "unsupported"


def _asked_label(question: str, language: str) -> str | None:
    text = question.casefold()
    labels = {
        "cup", "laptop", "person", "backpack", "notebook", "book", "bottle",
        "chair", "table", "phone", "keyboard", "mouse", "monitor",
    }
    for label in labels:
        if label in text or FRENCH_LABELS.get(label, "") in text:
            return label
    return None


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
                    matching = [item for item in detections if item.get("label") == label]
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
        raise HTTPException(504, "Perception request timed out")
    except AIEngineBusy:
        raise HTTPException(429, "Perception engine is busy")
    except AIEngineTimeout:
        raise HTTPException(504, "Perception engine request timed out")
    except AIEngineUnavailable:
        raise HTTPException(503, "Perception engine is unavailable")
    except AIEngineFailure:
        raise HTTPException(502, "Perception inference failed")
    if lookup_session(session_id).status != SessionStatus.ACTIVE:
        raise HTTPException(409, "Session ended while perception was processing")
    return QuestionResponse(request_id=str(uuid4()), session_id=session_id, source_frame_captured_at=sample.captured_at, answer=answer, language=language, capability=capability, uncertainty=uncertainty, detections=detections, ocr_text=text, processing_ms=round((time.perf_counter() - started) * 1000, 2))
