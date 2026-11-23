"""Privacy-oriented face blurring for OpenCV BGR frames.

This is face *detection*, not recognition. Detection can miss faces; a
successful call does not certify that a frame contains no recognizable face.
Callers must not save/send the input image after a FaceRedactionError.
"""

from __future__ import annotations

import cv2
import numpy as np


class FaceRedactionError(RuntimeError):
    """Face detector or redaction failed; caller must skip storage/transmission."""


def _create_detector():
    """Use OpenCV's bundled frontal-face Haar cascade (no new dependency)."""
    cascade_path = cv2.data.haarcascades + "haarcascade_frontalface_default.xml"
    detector = cv2.CascadeClassifier(cascade_path)
    if detector.empty():
        raise FaceRedactionError("Face detector failed to load")
    return detector


def blur_faces(image_bgr: np.ndarray) -> np.ndarray:
    """Return a **new** BGR uint8 image with detected faces strongly blurred.

    Preserves shape and dtype. Never alters the input array. Raises
    FaceRedactionError on detector errors or processing errors. Does not
    write to disk, access the network, or identify people.

    Important: a detector returning zero faces does not guarantee that no
    faces are visible, particularly in profiles, low light or occlusion.
    """
    if (
        not isinstance(image_bgr, np.ndarray)
        or image_bgr.dtype != np.uint8
        or image_bgr.ndim != 3
        or image_bgr.shape[2] != 3
        or image_bgr.shape[0] == 0
        or image_bgr.shape[1] == 0
    ):
        raise FaceRedactionError("Expected a nonempty uint8 HxWx3 BGR image")

    try:
        detector = _create_detector()
        gray = cv2.cvtColor(image_bgr, cv2.COLOR_BGR2GRAY)
        detected = detector.detectMultiScale(
            gray, scaleFactor=1.1, minNeighbors=5, minSize=(20, 20)
        )
        if detected is None:
            raise FaceRedactionError("Face detector returned no valid result")

        result = image_bgr.copy()
        height, width = result.shape[:2]
        for rectangle in detected:
            if len(rectangle) != 4:
                raise FaceRedactionError("Face detector returned an invalid rectangle")
            x, y, w, h = (int(value) for value in rectangle)
            if x < 0 or y < 0 or w <= 0 or h <= 0 or x + w > width or y + h > height:
                raise FaceRedactionError("Face detector returned out-of-bounds coordinates")
            face = result[y:y + h, x:x + w]
            # Strong, size-scaled blur. Processing happens only in memory.
            sigma = max(8.0, max(w, h) / 3.0)
            result[y:y + h, x:x + w] = cv2.GaussianBlur(face, (0, 0), sigmaX=sigma, sigmaY=sigma)
        return result
    except FaceRedactionError:
        raise
    except (cv2.error, ValueError, TypeError, OverflowError) as exc:
        raise FaceRedactionError("Face redaction processing failed") from exc
    except Exception as exc:
        # Fail closed even when a detector implementation raises unexpectedly.
        raise FaceRedactionError("Face detection failed") from exc
