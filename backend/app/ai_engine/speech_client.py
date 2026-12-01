from __future__ import annotations
import base64, json, os, socket, urllib.error, urllib.request
from app.ai_engine.client import AIEngineFailure, AIEngineTimeout, AIEngineUnavailable

def transcribe_audio(data: bytes, content_type: str, filename: str, language: str,
                     timeout_seconds: float = 45, model: str | None = None) -> dict:
    token = os.getenv("WALKLIN_AI_ENGINE_TOKEN")
    if not token: raise AIEngineUnavailable("Speech worker is not configured")
    payload_data = {"audio_base64": base64.b64encode(data).decode("ascii"), "content_type": content_type, "filename": filename, "language": language}
    if model is not None:
        payload_data["model"] = model
    payload = json.dumps(payload_data).encode()
    request = urllib.request.Request(os.getenv("WALKLIN_STT_ENGINE_URL", "http://127.0.0.1:8092/v1/transcribe"), data=payload, headers={"Content-Type":"application/json", "X-Walklin-Engine-Token":token}, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=timeout_seconds) as response: return json.loads(response.read())
    except urllib.error.HTTPError as exc: raise AIEngineFailure("Speech transcription failed") from exc
    except (socket.timeout, TimeoutError) as exc: raise AIEngineTimeout("Speech transcription timed out") from exc
    except urllib.error.URLError as exc: raise AIEngineUnavailable("Speech worker is unavailable") from exc
    except (ValueError, json.JSONDecodeError) as exc: raise AIEngineFailure("Speech worker returned an invalid response") from exc
