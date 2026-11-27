"""Private, CPU-only YOLO detection worker for Walklin.

Run this with an environment containing the benchmark-validated Ultralytics
stack.  It intentionally has a separate localhost process boundary from the
PaddleOCR worker so the two native runtimes do not interfere with one another.
"""
from __future__ import annotations

import base64
import logging
import os
import threading
import time
from pathlib import Path

import numpy as np
from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel, Field
from ultralytics import YOLO  # pyright: ignore[reportPrivateImportUsage]
from ultralytics.engine.results import Results

logger = logging.getLogger(__name__)
app = FastAPI(title="Walklin private detection worker")
_model: YOLO | None = None
_model_load_ms: float | None = None
_inference_lock = threading.Lock()
_model_load_lock = threading.Lock()


class DetectionRequest(BaseModel):
    image_bgr_base64: str = Field(min_length=1)
    height: int = Field(gt=0)
    width: int = Field(gt=0)


def _model_path() -> Path:
    return Path(
        os.getenv(
            "WALKLIN_DETECTION_MODEL_PATH",
            str(Path(__file__).with_name("models") / "yolo26n.pt"),
        )
    )


def model() -> YOLO:
    global _model, _model_load_ms
    # Docker readiness and inference can request the model concurrently.
    if _model is None:
        with _model_load_lock:
            if _model is None:
                path = _model_path()
                if not path.is_file():
                    raise RuntimeError("Configured YOLO checkpoint is unavailable")
                started = time.perf_counter()
                loaded = YOLO(str(path))
                _model_load_ms = round((time.perf_counter() - started) * 1000, 2)
                _model = loaded
                logger.info("YOLO model loaded in %.2f ms", _model_load_ms)
    return _model


@app.get("/health")
def health() -> dict[str, str]:
    """Readiness is real checkpoint load, not just an available HTTP port."""
    try:
        model()
    except Exception as exc:
        logger.error("YOLO readiness failed: %s", type(exc).__name__)
        raise HTTPException(503, "YOLO checkpoint is not ready") from exc
    return {"status": "ok", "model": "yolo26n", "device": "cpu"}


@app.post("/v1/detect")
def detect(
    request: DetectionRequest,
    x_walklin_engine_token: str | None = Header(default=None),
) -> dict:
    expected_token = os.getenv("WALKLIN_DETECTION_ENGINE_TOKEN") or os.getenv(
        "WALKLIN_AI_ENGINE_TOKEN"
    )
    if not expected_token or x_walklin_engine_token != expected_token:
        raise HTTPException(401, "Private engine authentication failed")
    try:
        raw = base64.b64decode(request.image_bgr_base64, validate=True)
        image = np.frombuffer(raw, dtype=np.uint8).reshape(
            request.height, request.width, 3
        ).copy()
    except (ValueError, TypeError):
        raise HTTPException(422, "Invalid in-memory BGR frame")
    if not _inference_lock.acquire(blocking=False):
        raise HTTPException(429, "Detection engine is busy")
    started = time.perf_counter()
    try:
        predictions = model().predict(
            image,
            device="cpu",
            verbose=False,
            stream=False,
        )
        # Ultralytics' stubs allow a list or an iterator containing Results or
        # Tensor values. Materialize it and accept only a genuine Results item.
        if isinstance(predictions, Results):
            candidates = [predictions]
        else:
            candidates = list(predictions)
        result = next(
            (candidate for candidate in candidates if isinstance(candidate, Results)),
            None,
        )
        if result is None:
            raise RuntimeError("YOLO returned no Results prediction")
        names = result.names
        boxes = result.boxes
        detections = [] if boxes is None else [
            {
                "label": str(names[int(box.cls[0])]),
                "confidence": round(float(box.conf[0]), 6),
                "bbox_xyxy": [round(float(value), 3) for value in box.xyxy[0].tolist()],
            }
            for box in boxes
        ]
    except Exception as exc:
        logger.error("YOLO inference failed: %s", type(exc).__name__)
        raise HTTPException(500, "Object detection failed") from exc
    finally:
        _inference_lock.release()
    processing_ms = round((time.perf_counter() - started) * 1000, 2)
    logger.debug("YOLO detection completed in %.2f ms; count=%s", processing_ms, len(detections))
    return {
        "model": "yolo26n",
        "image_width": request.width,
        "image_height": request.height,
        "detections": detections,
        "processing_ms": processing_ms,
        "model_load_ms": _model_load_ms,
    }
