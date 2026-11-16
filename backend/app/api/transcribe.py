from __future__ import annotations
import asyncio, time
from datetime import datetime, timezone
from typing import Annotated
from uuid import uuid4
from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from pydantic import BaseModel
from app.ai_engine.client import AIEngineFailure, AIEngineTimeout, AIEngineUnavailable
from app.ai_engine.speech_client import transcribe_audio
from app.api.sessions import SessionStatus, lookup_session
from app.core.auth import PairedClient, get_current_client

router = APIRouter(prefix="/sessions", tags=["Speech recognition"])
MAX_AUDIO_BYTES = 25 * 1024 * 1024
SUPPORTED_AUDIO_TYPES = {"audio/webm", "audio/wav", "audio/ogg", "audio/mpeg", "audio/mp4", "audio/x-wav", "audio/wave"}

def normalize_audio_type(value: str | None) -> str:
    return (value or "").split(";", 1)[0].strip().lower()

class TranscriptionResponse(BaseModel):
    request_id: str; session_id: str; text: str; language: str; model: str; processing_ms: float; status: str

@router.post("/{session_id}/transcribe", response_model=TranscriptionResponse)
async def transcribe(session_id: str, audio: Annotated[UploadFile, File(...)], client: Annotated[PairedClient, Depends(get_current_client)]) -> TranscriptionResponse:
    session = lookup_session(session_id)
    if client.client_type != "mobile" or client.device_id != session.device_id: raise HTTPException(403, "Only the owning mobile device can transcribe audio")
    if session.status != SessionStatus.ACTIVE: raise HTTPException(409, "Session has ended")
    content_type = normalize_audio_type(audio.content_type)
    if content_type not in SUPPORTED_AUDIO_TYPES: raise HTTPException(415, "Unsupported audio format")
    filename = audio.filename or "recording.webm"
    data = await audio.read(MAX_AUDIO_BYTES + 1)
    if len(data) > MAX_AUDIO_BYTES or not data: raise HTTPException(413, "Audio is empty or too large")
    started = time.perf_counter()
    try: result = await asyncio.to_thread(transcribe_audio, data, content_type, filename, session.language)
    except AIEngineTimeout: raise HTTPException(504, "Speech transcription timed out")
    except AIEngineUnavailable: raise HTTPException(503, "Speech worker is unavailable")
    except AIEngineFailure: raise HTTPException(502, "Speech transcription failed")
    if lookup_session(session_id).status != SessionStatus.ACTIVE: raise HTTPException(409, "Session ended while transcription was processing")
    return TranscriptionResponse(request_id=str(uuid4()), session_id=session_id, text=str(result.get("text", "")), language=str(result.get("language", session.language)), model=str(result.get("model", "unknown")), processing_ms=round((time.perf_counter()-started)*1000, 2), status=str(result.get("status", "no_speech")))
