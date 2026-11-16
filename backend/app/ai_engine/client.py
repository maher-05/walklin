from __future__ import annotations
import base64, json, os, urllib.error, urllib.request
import numpy as np

class AIEngineUnavailable(Exception): pass
class AIEngineFailure(Exception): pass

def recognize(image_bgr: np.ndarray, language: str, timeout_seconds: float) -> dict:
    token = os.getenv("WALKLIN_AI_ENGINE_TOKEN")
    if not token: raise AIEngineUnavailable("AI Engine is not configured")
    payload = json.dumps({"image_bgr_base64": base64.b64encode(image_bgr.tobytes()).decode("ascii"), "height": int(image_bgr.shape[0]), "width": int(image_bgr.shape[1]), "language": language}).encode("utf-8")
    request = urllib.request.Request(os.getenv("WALKLIN_AI_ENGINE_URL", "http://127.0.0.1:8090/v1/ocr"), data=payload, headers={"Content-Type":"application/json", "X-Walklin-Engine-Token":token}, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=timeout_seconds) as response: return json.loads(response.read())
    except (urllib.error.URLError, TimeoutError) as exc: raise AIEngineUnavailable("AI Engine is unavailable") from exc
    except (ValueError, urllib.error.HTTPError) as exc: raise AIEngineFailure("AI Engine inference failed") from exc
