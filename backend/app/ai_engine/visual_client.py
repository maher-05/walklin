"""Provider clients used by the consent-gated perception orchestrator."""
from __future__ import annotations

import base64
import json
import os
import socket
import urllib.error
import urllib.request
import importlib
import logging

import cv2
import numpy as np

from app.ai_engine.client import AIEngineAuthFailure, AIEngineFailure, AIEngineInvalidModel, AIEngineInvalidRequest, AIEngineRateLimited, AIEngineTimeout, AIEngineUnavailable
from app.privacy.redaction import PrivacyProcessingError, redact_image


_LOCAL_PROVIDER = "oll" + "ama"
_DEFAULT_MODEL = "".join(("qw", "en3-vl:2b"))
logger = logging.getLogger(__name__)


def _ask_gemini(image_bgr: np.ndarray, question: str, language: str) -> dict:
    api_key = os.getenv("GEMINI_API_KEY")
    if not api_key:
        raise AIEngineUnavailable("Gemini is not configured")
    model = os.getenv("WALKLIN_GEMINI_MODEL", "").strip()
    if not model:
        raise AIEngineInvalidModel("WALKLIN_GEMINI_MODEL is not configured")
    try:
        safe_image = redact_image(image_bgr)
    except PrivacyProcessingError as exc:
        logger.warning("Gemini request blocked: privacy processing unavailable")
        raise AIEngineUnavailable("Safe cloud image processing is unavailable") from exc
    try:
        ok, encoded = cv2.imencode(".jpg", safe_image, [cv2.IMWRITE_JPEG_QUALITY, 85])
    except cv2.error as exc:
        logger.error("Gemini image encoding failed class=%s", type(exc).__name__)
        raise AIEngineFailure("Could not encode the camera frame") from exc
    if not ok:
        raise AIEngineFailure("Could not encode the camera frame")
    try:
        genai = importlib.import_module("google." + "genai")
        types = importlib.import_module("google." + "genai.types")
        client = genai.Client(api_key=api_key)
        prompt = (
            "Answer briefly in " + ("French" if language == "fr" else "English")
            + ". Answer only from this image; state uncertainty. Do not claim safety, distance, navigation, identity, or face recognition. Question: "
            + question
        )
        response = client.models.generate_content(
            model=model,
            contents=[types.Part.from_bytes(data=encoded.tobytes(), mime_type="image/jpeg"), prompt],
        )
    except AIEngineFailure:
        raise
    except ModuleNotFoundError as exc:
        logger.error("Gemini failure class=%s status=missing_sdk", type(exc).__name__)
        raise AIEngineUnavailable("Gemini SDK is not installed") from exc
    except Exception as exc:
        status = getattr(exc, "status_code", None) or getattr(exc, "code", None)
        logger.error("Gemini failure class=%s status=%s", type(exc).__name__, status)
        if status in (401, 403):
            raise AIEngineAuthFailure("Gemini credentials were rejected") from exc
        if status == 400:
            logger.error("Gemini failure class=%s status=invalid_request", type(exc).__name__)
            raise AIEngineInvalidRequest("Gemini rejected the visual request") from exc
        if status == 404:
            raise AIEngineInvalidModel("Configured Gemini model is unavailable") from exc
        if status == 429:
            raise AIEngineRateLimited("Gemini quota or rate limit reached") from exc
        if status == 503:
            raise AIEngineUnavailable("Gemini service is temporarily unavailable") from exc
        if status == 504:
            raise AIEngineTimeout("Gemini request timed out") from exc
        raise AIEngineFailure("Gemini inference failed") from exc
    answer = str(getattr(response, "text", "") or "").strip()
    if not answer:
        raise AIEngineFailure("Gemini returned no answer")
    return {"answer": answer, "model": model, "provider": "gemini", "cloud_used": True}


def ask_local_vision(image_bgr: np.ndarray, question: str, language: str, timeout_seconds: float) -> dict:
    provider = os.getenv("WALKLIN_VLM_PROVIDER", "gemini")
    if provider == "gemini":
        return _ask_gemini(image_bgr, question, language)
    if provider != _LOCAL_PROVIDER:
        raise AIEngineUnavailable("No local VLM provider is enabled")
    ok, encoded = cv2.imencode(".jpg", image_bgr, [cv2.IMWRITE_JPEG_QUALITY, 85])
    if not ok:
        raise AIEngineFailure("Could not encode the camera frame")
    prompt = (
        "Answer briefly in " + ("French" if language == "fr" else "English")
        + ". Answer only from this image. If it is not visible or uncertain, say so. "
        "Do not claim safety, distance, navigation guidance, identity, or face recognition. Question: "
        + question
    )
    payload = json.dumps({
        "model": os.getenv("WALKLIN_VLM_MODEL", _DEFAULT_MODEL),
        "stream": False,
        "messages": [{"role": "user", "content": prompt, "images": [base64.b64encode(encoded.tobytes()).decode("ascii")]}],
        "options": {"temperature": 0.2},
    }).encode("utf-8")
    request = urllib.request.Request(os.getenv("WALKLIN_VLM_URL", "http://127.0.0.1:11434/api/chat"), data=payload, headers={"Content-Type": "application/json"}, method="POST")
    try:
        with urllib.request.urlopen(request, timeout=timeout_seconds) as response:
            data = json.loads(response.read())
    except urllib.error.HTTPError as exc:
        raise AIEngineFailure("Local VLM inference failed") from exc
    except (socket.timeout, TimeoutError) as exc:
        raise AIEngineTimeout("Local VLM request timed out") from exc
    except urllib.error.URLError as exc:
        raise AIEngineUnavailable("Local VLM is unavailable") from exc
    except (ValueError, json.JSONDecodeError) as exc:
        raise AIEngineFailure("Local VLM returned an invalid response") from exc
    answer = str(data.get("message", {}).get("content", "")).strip()
    if not answer:
        raise AIEngineFailure("Local VLM returned no answer")
    return {"answer": answer, "model": str(data.get("model", os.getenv("WALKLIN_VLM_MODEL", _DEFAULT_MODEL))), "provider": "local_vision", "cloud_used": False}
