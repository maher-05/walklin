from __future__ import annotations
import base64, os, tempfile, time
from pathlib import Path
from threading import Lock
import av
from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel, Field
from typing import Literal

app = FastAPI(title="Walklin private speech worker")
_models = {}
_model_lock = Lock()

class TranscriptionRequest(BaseModel):
    audio_base64: str = Field(min_length=1, max_length=35_000_000)
    content_type: str = "audio/webm"
    filename: str = "recording.webm"
    language: str = "en"
    # Internal authenticated override for dashboard voice only. Other callers
    # keep using WALKLIN_WHISPER_MODEL (base in the current deployment).
    model: Literal["base", "small"] | None = None

def _configured_model(request: TranscriptionRequest) -> str:
    return request.model or os.getenv("WALKLIN_WHISPER_MODEL", "base")

def _create_model(name: str):
    from faster_whisper import WhisperModel
    return WhisperModel(name, device=os.getenv("WALKLIN_WHISPER_DEVICE", "cpu"),
                        compute_type=os.getenv("WALKLIN_WHISPER_COMPUTE_TYPE", "int8"))

def _get_model(name: str):
    # Loading each model once also serializes lazy initialization if base and
    # dashboard small-model requests arrive at the same time.
    with _model_lock:
        if name not in _models:
            _models[name] = _create_model(name)
        return _models[name]

def transcribe(request: TranscriptionRequest, x_walklin_engine_token: str | None = Header(default=None)) -> dict:
    token = os.getenv("WALKLIN_STT_ENGINE_TOKEN") or os.getenv("WALKLIN_AI_ENGINE_TOKEN")
    if not token or token != x_walklin_engine_token:
        raise HTTPException(401, "Private speech worker authentication failed")
    try:
        normalized_type = request.content_type.split(";", 1)[0].strip().lower()
        suffix = {"audio/webm": ".webm", "audio/ogg": ".ogg", "audio/mp4": ".mp4", "audio/mpeg": ".mp3", "audio/wav": ".wav", "audio/x-wav": ".wav", "audio/wave": ".wav"}.get(normalized_type)
        if suffix is None:
            raise HTTPException(415, "Unsupported audio format")
        data = base64.b64decode(request.audio_base64, validate=True)
        with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as handle:
            handle.write(data); path = Path(handle.name)
        started = time.perf_counter()
        try:
            # PyAV validates the actual container/header; the extension is only
            # a decoder hint and is never used to rename one format as another.
            with av.open(str(path)) as container:
                if not any(stream.type == "audio" for stream in container.streams):
                    raise HTTPException(422, "Recording contains no audio stream")
                if container.duration is not None and container.duration / 1_000_000 > 120:
                    raise HTTPException(413, "Recording is too long")
            model_name = _configured_model(request)
            model = _get_model(model_name)
            segments, info = model.transcribe(str(path), language=request.language, task="transcribe", vad_filter=True)
            if info.duration is not None and info.duration > 120:
                raise HTTPException(413, "Recording is too long")
            # Materialize the generator exactly once so voice authorization
            # can evaluate recognition quality. These are *heuristic evidence*,
            # not a calibrated confidence percentage or speaker verification.
            recognized = list(segments)
            text = " ".join(segment.text.strip() for segment in recognized).strip()
            avg_logprobs = [float(segment.avg_logprob) for segment in recognized]
            no_speech_probs = [float(segment.no_speech_prob) for segment in recognized]
            compression_ratios = [float(segment.compression_ratio) for segment in recognized]
        finally:
            path.unlink(missing_ok=True)
        return {
            "text": text,
            "language": info.language,
            "model": model_name,
            "processing_ms": round((time.perf_counter()-started)*1000, 2),
            "status": "text_found" if text else "no_speech",
            "recognition_evidence": {
                "segment_count": len(recognized),
                "min_avg_logprob": min(avg_logprobs) if avg_logprobs else None,
                "max_no_speech_prob": max(no_speech_probs) if no_speech_probs else None,
                "max_compression_ratio": max(compression_ratios) if compression_ratios else None,
                "duration_seconds": float(info.duration) if info.duration is not None else None,
            },
        }
    except HTTPException:
        raise
    except av.error.FFmpegError as exc:
        raise HTTPException(422, "Recording is not a valid decodable audio container") from exc
    except Exception as exc:
        raise HTTPException(500, "Speech transcription failed") from exc

app.post("/v1/transcribe")(transcribe)
