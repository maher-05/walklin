"""Private localhost PaddleOCR service for Walklin's application backend."""
from __future__ import annotations
import base64, os, time
import numpy as np
from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel, Field

app = FastAPI(title="Walklin private AI Engine")
_engine = None

class OCRRequest(BaseModel):
    image_bgr_base64: str = Field(min_length=1)
    height: int = Field(gt=0); width: int = Field(gt=0)
    language: str = "en"

def engine():
    global _engine
    if _engine is None:
        from paddleocr import PaddleOCR
        _engine = PaddleOCR(device="cpu", use_doc_orientation_classify=False, use_doc_unwarping=False, use_textline_orientation=False, text_detection_model_name="PP-OCRv5_mobile_det", text_recognition_model_name="latin_PP-OCRv5_mobile_rec")
    return _engine

def _text(image: np.ndarray) -> str:
    values = []
    for result in engine().predict(image):
        data = result.json() if callable(getattr(result, "json", None)) else result
        if isinstance(data, dict):
            found = data.get("rec_texts") or data.get("res", {}).get("rec_texts", [])
            values.extend([found] if isinstance(found, str) else found or [])
    return "\n".join(str(value) for value in values)

@app.post("/v1/ocr")
def ocr(request: OCRRequest, x_walklin_engine_token: str | None = Header(default=None)) -> dict:
    token = os.getenv("WALKLIN_AI_ENGINE_TOKEN")
    if not token or x_walklin_engine_token != token:
        raise HTTPException(401, "Private engine authentication failed")
    try:
        raw = base64.b64decode(request.image_bgr_base64, validate=True)
        image = np.frombuffer(raw, dtype=np.uint8).reshape(request.height, request.width, 3).copy()
    except (ValueError, TypeError):
        raise HTTPException(422, "Invalid in-memory BGR frame")
    started = time.perf_counter(); text = _text(image)
    return {"text": text, "language": request.language, "text_found": bool(text.strip()), "processing_ms": round((time.perf_counter()-started)*1000, 2)}
