"""Fail-closed adapter for Zeinab's face-redaction implementation."""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np


class PrivacyProcessingError(RuntimeError):
    """The configured privacy processor is unavailable or rejected a frame."""


def _load_blur_faces():
    root = Path(__file__).resolve().parents[3] / "multimedia"
    if not root.is_dir():
        raise PrivacyProcessingError("Privacy processor is unavailable")
    root_text = str(root)
    if root_text not in sys.path:
        sys.path.insert(0, root_text)
    try:
        from processing.face_redaction import blur_faces

        return blur_faces
    except (ImportError, AttributeError) as exc:
        raise PrivacyProcessingError("Privacy processor is unavailable") from exc


def redact_image(image_bgr: np.ndarray) -> np.ndarray:
    """Return a validated redacted copy, never the original input."""
    try:
        blur_faces = _load_blur_faces()
        result = blur_faces(image_bgr)
    except PrivacyProcessingError:
        raise
    except Exception as exc:
        # Do not expose detector errors or image-related details to callers.
        raise PrivacyProcessingError("Privacy processing failed") from exc
    if (
        not isinstance(result, np.ndarray)
        or result.dtype != np.uint8
        or result.ndim != 3
        or result.shape != image_bgr.shape
        or result.shape[2] != 3
    ):
        raise PrivacyProcessingError("Privacy processor returned an invalid image")
    return np.array(result, dtype=np.uint8, copy=True, order="C")
