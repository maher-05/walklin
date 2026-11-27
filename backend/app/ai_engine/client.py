from __future__ import annotations

import base64
import json
import logging
import os
import socket
import urllib.error
import urllib.request

import numpy as np

logger = logging.getLogger(__name__)


class AIEngineUnavailable(Exception):
    """The private engine could not be reached."""


class AIEngineTimeout(Exception):
    """The private engine did not answer before the request timeout."""


class AIEngineBusy(Exception):
    """The engine is still processing an earlier inference."""


class AIEngineFailure(Exception):
    """The reachable private engine rejected or failed the inference."""


class AIEngineInvalidRequest(AIEngineFailure):
    """The provider rejected the request as invalid (HTTP 400)."""


class AIEngineAuthFailure(AIEngineFailure):
    """Provider credentials were rejected."""

class AIEngineInvalidModel(AIEngineFailure):
    """The configured provider model is unavailable or invalid."""

class AIEngineRateLimited(AIEngineFailure):
    """The provider rejected the request due to quota or rate limits."""

def _request_engine(
    image_bgr: np.ndarray,
    timeout_seconds: float,
    url: str,
    extra_payload: dict[str, object] | None = None,
) -> dict:
    token = os.getenv("WALKLIN_AI_ENGINE_TOKEN")
    if not token:
        raise AIEngineUnavailable("AI Engine is not configured")
    payload_data: dict[str, object] = {
        "image_bgr_base64": base64.b64encode(image_bgr.tobytes()).decode("ascii"),
        "height": int(image_bgr.shape[0]),
        "width": int(image_bgr.shape[1]),
    }
    if extra_payload:
        payload_data.update(extra_payload)
    payload = json.dumps(payload_data).encode("utf-8")
    request = urllib.request.Request(url, data=payload, headers={"Content-Type":"application/json", "X-Walklin-Engine-Token":token}, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=timeout_seconds) as response:
            return json.loads(response.read())
    except urllib.error.HTTPError as exc:
        # HTTPError subclasses URLError, so it must be handled first.
        logger.warning("AI Engine returned HTTP %s", exc.code)
        if exc.code == 429:
            raise AIEngineBusy("AI Engine is busy") from exc
        raise AIEngineFailure("AI Engine inference failed") from exc
    except (socket.timeout, TimeoutError) as exc:
        logger.warning("AI Engine request timed out")
        raise AIEngineTimeout("AI Engine request timed out") from exc
    except urllib.error.URLError as exc:
        logger.warning("AI Engine connection failed: %s", type(exc.reason).__name__)
        raise AIEngineUnavailable("AI Engine is unavailable") from exc
    except (ValueError, json.JSONDecodeError) as exc:
        logger.warning("AI Engine returned an invalid response: %s", type(exc).__name__)
        raise AIEngineFailure("AI Engine returned an invalid response") from exc


def recognize(image_bgr: np.ndarray, language: str, timeout_seconds: float) -> dict:
    return _request_engine(
        image_bgr,
        timeout_seconds,
        os.getenv("WALKLIN_AI_ENGINE_URL", "http://127.0.0.1:8090/v1/ocr"),
        {"language": language},
    )


def detect_objects(image_bgr: np.ndarray, timeout_seconds: float) -> dict:
    return _request_engine(
        image_bgr,
        timeout_seconds,
        os.getenv("WALKLIN_DETECTION_ENGINE_URL", "http://127.0.0.1:8091/v1/detect"),
    )
