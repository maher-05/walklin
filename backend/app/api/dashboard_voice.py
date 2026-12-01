"""Speech-only dashboard approval; requires no active camera/assistant session."""
from __future__ import annotations

import asyncio
import hashlib
import logging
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
    evidence_rejection_reason,
)

router = APIRouter(prefix="/mobile/dashboard-connection-requests", tags=["Voice dashboard approval"])
MAX_DECISION_AUDIO_BYTES = 4 * 1024 * 1024
MAX_STT_CONCURRENCY = asyncio.Semaphore(2)
DASHBOARD_VOICE_MODEL = "small"
# One real Samsung utterance was transcribed exactly by small at -0.637.
# This bounded model-specific floor allows that observed speech while retaining
# the remaining acoustic gates, exact command grammar, and second recording.
# It is a provisional calibration point, not a statistically calibrated score.
DASHBOARD_VOICE_LOGPROB_FLOOR = -0.70
# Uvicorn attaches its console handler to this logger. The root logger is not
# configured by Uvicorn's default logging config, so a child custom logger
# would silently drop INFO diagnostics in the real backend console.
logger = logging.getLogger("uvicorn.error")


def _safe_quality_fields(result: dict) -> dict[str, int | float | bool | str]:
    """Return only bounded, non-text STT evidence suitable for diagnostic logs."""
    evidence = result.get("recognition_evidence")
    if not isinstance(evidence, dict):
        return {"quality_metadata_present": False}
    fields: dict[str, int | float | bool | str] = {"quality_metadata_present": True}
    count = evidence.get("segment_count")
    if type(count) is int:
        fields["segment_count"] = max(0, min(count, 1000))
    for source, target in (
        ("min_avg_logprob", "min_avg_logprob"),
        ("max_no_speech_prob", "max_no_speech_prob"),
        ("max_compression_ratio", "max_compression_ratio"),
        ("duration_seconds", "duration_seconds"),
    ):
        try:
            value = float(evidence[source])
        except (KeyError, TypeError, ValueError, OverflowError):
            continue
        if value == value and abs(value) != float("inf"):
            fields[target] = round(value, 3)
    return fields


def _log_evidence(stage: str, result: dict, expected_language: str) -> str | None:
    reason = evidence_rejection_reason(result, expected_language, DASHBOARD_VOICE_LOGPROB_FLOOR)
    try:
        returned_language = result.get("language")
        language_match = returned_language == expected_language
        raw_status = result.get("status")
        stt_status = raw_status if raw_status in {"text_found", "no_speech"} else "other"
        raw_model = result.get("model")
        model = raw_model if raw_model in {"base", "small"} else "other"
    except (AttributeError, TypeError):
        language_match = False
        stt_status = "invalid_response"
        model = "invalid_response"
    logger.info(
        "dashboard_voice outcome=stt_completed stage=%s model=%s stt_status=%s language_match=%s evidence_result=%s %s",
        stage, model, stt_status, language_match, reason or "accepted", _safe_quality_fields(result),
    )
    return reason


def _domain_reason(error: LinkDomainError) -> str:
    # Map only known enum-like codes. Never log exception messages or identifiers.
    return {
        "voice_confirmation_expired": "confirmation_invalid_or_expired",
        "voice_rate_limited": "rate_limited",
        "request_not_found": "request_unavailable",
        "request_not_pending": "request_unavailable",
        "wrong_client_role": "authorization_rejected",
    }.get(error.code, "request_unavailable")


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


async def _transcribe(audio: UploadFile, language: str, stage: str) -> dict:
    media_type = normalize_audio_type(audio.content_type)
    if media_type not in SUPPORTED_AUDIO_TYPES:
        logger.info("dashboard_voice outcome=audio_rejected stage=%s reason=unsupported_media_type", stage)
        raise HTTPException(415, "Unsupported voice decision audio type.")
    data = await audio.read(MAX_DECISION_AUDIO_BYTES + 1)
    if not data or len(data) > MAX_DECISION_AUDIO_BYTES:
        logger.info("dashboard_voice outcome=audio_rejected stage=%s reason=invalid_size", stage)
        raise HTTPException(413, "Voice decision audio must be between 1 byte and 4 MB.")
    logger.info("dashboard_voice outcome=audio_validated stage=%s media_type=%s bytes=%d", stage, media_type, len(data))
    # Use an innocuous server-side filename; the STT worker uses MIME + PyAV
    # to validate the real container. Never log or persist speech or tokens.
    async with MAX_STT_CONCURRENCY:
        try:
            result = await asyncio.to_thread(
                transcribe_audio, data, media_type, "dashboard-decision.webm",
                language, 25.0, DASHBOARD_VOICE_MODEL,
            )
            if not isinstance(result, dict):
                logger.warning("dashboard_voice outcome=stt_failed category=invalid_response")
                raise HTTPException(502, "Invalid voice recognition response.")
            if result.get("model") != DASHBOARD_VOICE_MODEL:
                logger.warning("dashboard_voice outcome=stt_failed category=requested_model_unavailable")
                raise HTTPException(503, "Dashboard speech model unavailable.")
            result["_voice_audio_digest"] = hashlib.sha256(data).hexdigest()
            return result
        except AIEngineTimeout as exc:
            logger.warning("dashboard_voice outcome=stt_failed category=timeout")
            raise HTTPException(504, "Voice recognition timed out.") from exc
        except AIEngineUnavailable as exc:
            logger.warning("dashboard_voice outcome=stt_failed category=unavailable")
            raise HTTPException(503, "Voice recognition worker unavailable.") from exc
        except AIEngineFailure as exc:
            logger.warning("dashboard_voice outcome=stt_failed category=worker_error")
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
        logger.info("dashboard_voice outcome=interpretation_rejected reason=%s", _domain_reason(exc))
        raise domain_error(exc) from exc
    result = await _transcribe(audio, language, "interpret")
    transcript = str(result.get("text", ""))[:300]
    rejection = _log_evidence("interpret", result, language)
    if rejection:
        logger.info("dashboard_voice outcome=interpretation_rejected reason=%s", rejection)
        return VoiceIntentResponse(
            request_id=request_id, status="uncertain", reason="low_evidence",
            transcript=transcript,
        )
    action = classify(transcript, stage="intent", language=language)
    if action is None:
        logger.info("dashboard_voice outcome=interpretation_rejected reason=unrecognized_command")
        return VoiceIntentResponse(
            request_id=request_id, status="uncertain", reason="unrecognized",
            transcript=transcript,
        )
    try:
        challenge = dashboard_voice_service.begin(
            client, request_id, action, language, result["_voice_audio_digest"]
        )
    except LinkDomainError as exc:
        logger.info("dashboard_voice outcome=interpretation_rejected reason=%s", _domain_reason(exc))
        raise domain_error(exc) from exc
    logger.info("dashboard_voice outcome=challenge_created decision=%s", action)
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
        logger.info("dashboard_voice outcome=confirmation_rejected reason=%s", _domain_reason(exc))
        raise domain_error(exc) from exc
    result = await _transcribe(audio, language, "confirm")
    transcript = str(result.get("text", ""))[:300]
    rejection = _log_evidence("confirm", result, language)
    if rejection:
        logger.info("dashboard_voice outcome=confirmation_rejected reason=%s", rejection)
        return VoiceConfirmationResponse(
            request_id=request_id, status="uncertain", reason="low_evidence",
            transcript=transcript,
        )
    if result["_voice_audio_digest"] == pending.first_audio_digest:
        logger.info("dashboard_voice outcome=confirmation_rejected reason=reused_audio")
        return VoiceConfirmationResponse(
            request_id=request_id, status="uncertain", reason="reused_audio",
            transcript=transcript,
        )
    action = classify(transcript, stage="confirmation", language=language)
    if action is None:
        logger.info("dashboard_voice outcome=confirmation_rejected reason=unrecognized_command")
        return VoiceConfirmationResponse(
            request_id=request_id, status="uncertain", reason="unrecognized",
            transcript=transcript,
        )
    if action != pending.action:
        logger.info("dashboard_voice outcome=confirmation_rejected reason=mismatched_action")
        return VoiceConfirmationResponse(
            request_id=request_id, status="uncertain", reason="mismatched_confirmation",
            transcript=transcript,
        )
    try:
        committed, link = dashboard_voice_service.commit(client, request_id, pending)
    except LinkDomainError as exc:
        logger.info("dashboard_voice outcome=confirmation_rejected reason=%s", _domain_reason(exc))
        raise domain_error(exc) from exc
    logger.info("dashboard_voice outcome=confirmation_succeeded decision=%s", committed)
    return VoiceConfirmationResponse(
        request_id=request_id,
        status="approved" if committed == "approve" else "rejected",
        recognized_action=committed,
        link_id=link.link_id if link is not None else None,
        transcript=transcript,
    )
