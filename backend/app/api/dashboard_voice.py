"""Speech-only dashboard approval; requires no active camera/assistant session."""
from __future__ import annotations

import asyncio
import hashlib
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from pydantic import BaseModel

from app.ai_engine.client import AIEngineFailure, AIEngineTimeout, AIEngineUnavailable
from app.ai_engine.speech_client import transcribe_audio
from app.api.dashboard_links import domain_error
from app.api.transcribe import SUPPORTED_AUDIO_TYPES, normalize_audio_type
from app.core.auth import PairedClient, get_current_client
from app.core.dashboard_links import LinkDomainError
from app.core.dashboard_voice import (
    VoiceAction,
    classify,
    dashboard_voice_service,
    sufficient_evidence,
)

router = APIRouter(prefix="/mobile/dashboard-connection-requests", tags=["Voice dashboard approval"])
MAX_DECISION_AUDIO_BYTES = 4 * 1024 * 1024
MAX_STT_CONCURRENCY = asyncio.Semaphore(2)


class VoiceIntentResponse(BaseModel):
    request_id: str
    status: Literal["awaiting_confirmation", "uncertain"]
    recognized_action: VoiceAction | None = None
    confirmation_id: str | None = None
    confirmation_expires_at: datetime | None = None
    reason: Literal["low_evidence", "unrecognized"] | None = None
    transcript: str = ""
    # NO dashboard access credentials are issued by this endpoint.


class VoiceConfirmationResponse(BaseModel):
    request_id: str
    status: Literal["approved", "rejected", "uncertain"]
    recognized_action: VoiceAction | None = None
    link_id: str | None = None
    reason: Literal["low_evidence", "unrecognized", "mismatched_confirmation", "reused_audio"] | None = None
    transcript: str = ""


async def _transcribe(audio: UploadFile, language: str) -> dict:
    media_type = normalize_audio_type(audio.content_type)
    if media_type not in SUPPORTED_AUDIO_TYPES:
        raise HTTPException(415, "Unsupported voice decision audio type.")
    data = await audio.read(MAX_DECISION_AUDIO_BYTES + 1)
    if not data or len(data) > MAX_DECISION_AUDIO_BYTES:
        raise HTTPException(413, "Voice decision audio must be between 1 byte and 4 MB.")
    # Use an innocuous server-side filename; the STT worker uses MIME + PyAV
    # to validate the real container. Never log or persist speech or tokens.
    async with MAX_STT_CONCURRENCY:
        try:
            result = await asyncio.to_thread(
                transcribe_audio, data, media_type, "dashboard-decision.webm",
                language, 25.0
            )
            if not isinstance(result, dict):
                raise HTTPException(502, "Invalid voice recognition response.")
            result["_voice_audio_digest"] = hashlib.sha256(data).hexdigest()
            return result
        except AIEngineTimeout as exc:
            raise HTTPException(504, "Voice recognition timed out.") from exc
        except AIEngineUnavailable as exc:
            raise HTTPException(503, "Voice recognition worker unavailable.") from exc
        except AIEngineFailure as exc:
            raise HTTPException(502, "Voice recognition failed.") from exc


@router.post("/{request_id}/voice/interpret", response_model=VoiceIntentResponse)
async def interpret_dashboard_voice(
    request_id: str,
    audio: Annotated[UploadFile, File(...)],
    client: Annotated[PairedClient, Depends(get_current_client)],
    language: Annotated[Literal["en", "fr"], Form()] = "en",
) -> VoiceIntentResponse:
    """First explicit utterance, *never* an authorization decision."""
    try:
        dashboard_voice_service.start_attempt(client, request_id)
    except LinkDomainError as exc:
        raise domain_error(exc) from exc
    result = await _transcribe(audio, language)
    transcript = str(result.get("text", ""))[:300]
    if not sufficient_evidence(result, language):
        return VoiceIntentResponse(
            request_id=request_id, status="uncertain", reason="low_evidence",
            transcript=transcript,
        )
    action = classify(transcript, stage="intent", language=language)
    if action is None:
        return VoiceIntentResponse(
            request_id=request_id, status="uncertain", reason="unrecognized",
            transcript=transcript,
        )
    try:
        challenge = dashboard_voice_service.begin(
            client, request_id, action, language, result["_voice_audio_digest"]
        )
    except LinkDomainError as exc:
        raise domain_error(exc) from exc
    return VoiceIntentResponse(
        request_id=request_id, status="awaiting_confirmation",
        recognized_action=action, confirmation_id=challenge.confirmation_id,
        confirmation_expires_at=challenge.expires_at,
        transcript=transcript,
    )


@router.post("/{request_id}/voice/confirm", response_model=VoiceConfirmationResponse)
async def confirm_dashboard_voice(
    request_id: str,
    audio: Annotated[UploadFile, File(...)],
    confirmation_id: Annotated[str, Form(min_length=16, max_length=128)],
    client: Annotated[PairedClient, Depends(get_current_client)],
    language: Annotated[Literal["en", "fr"], Form()] = "en",
) -> VoiceConfirmationResponse:
    """Second independent, matching utterance; then a one-time phone decision."""
    try:
        pending = dashboard_voice_service.require_confirmation(
            client, request_id, confirmation_id, language
        )
        dashboard_voice_service.start_attempt(client, request_id)
    except LinkDomainError as exc:
        raise domain_error(exc) from exc
    result = await _transcribe(audio, language)
    transcript = str(result.get("text", ""))[:300]
    if not sufficient_evidence(result, language):
        return VoiceConfirmationResponse(
            request_id=request_id, status="uncertain", reason="low_evidence",
            transcript=transcript,
        )
    if result["_voice_audio_digest"] == pending.first_audio_digest:
        return VoiceConfirmationResponse(
            request_id=request_id, status="uncertain", reason="reused_audio",
            transcript=transcript,
        )
    action = classify(transcript, stage="confirmation", language=language)
    if action is None:
        return VoiceConfirmationResponse(
            request_id=request_id, status="uncertain", reason="unrecognized",
            transcript=transcript,
        )
    if action != pending.action:
        return VoiceConfirmationResponse(
            request_id=request_id, status="uncertain", reason="mismatched_confirmation",
            transcript=transcript,
        )
    try:
        committed, link = dashboard_voice_service.commit(client, request_id, pending)
    except LinkDomainError as exc:
        raise domain_error(exc) from exc
    return VoiceConfirmationResponse(
        request_id=request_id,
        status="approved" if committed == "approve" else "rejected",
        recognized_action=committed,
        link_id=link.link_id if link is not None else None,
        transcript=transcript,
    )
