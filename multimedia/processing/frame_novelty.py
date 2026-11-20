"""Simple frame novelty scoring for Walklin.

This module only compares frames; it does not write to PostgreSQL or disk.
Scores are 0.0 (same appearance) to 1.0 (very different).
"""

import cv2
import numpy as np


def novelty_score(current_frame, previous_frame, size=64):
    """Compare two BGR uint8 frames using mean grayscale pixel difference.

    Frames are resized and lightly blurred to reduce sensitivity to noise.
    This is a practical baseline, not a motion-compensated/perceptual model.
    """
    for label, frame in (("current_frame", current_frame),
                         ("previous_frame", previous_frame)):
        if (not isinstance(frame, np.ndarray)
                or frame.ndim != 3
                or frame.shape[2] != 3
                or frame.dtype != np.uint8
                or frame.shape[0] == 0
                or frame.shape[1] == 0):
            raise ValueError(f"{label} must be a non-empty uint8 BGR image")

    if not isinstance(size, int) or size < 8:
        raise ValueError("size must be an integer of at least 8")

    def prepare(frame):
        small = cv2.resize(frame, (size, size), interpolation=cv2.INTER_AREA)
        gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
        return cv2.GaussianBlur(gray, (3, 3), 0).astype(np.float32)

    current = prepare(current_frame)
    previous = prepare(previous_frame)
    return float(np.mean(np.abs(current - previous)) / 255.0)


def is_novel_frame(current_frame, previous_frame, threshold=0.06):
    """Return (accepted, score). No previous frame means accept first frame."""
    if not isinstance(threshold, (int, float)) or not (0 <= threshold <= 1):
        raise ValueError("threshold must be between 0 and 1")
    if previous_frame is None:
        return True, 1.0
    score = novelty_score(current_frame, previous_frame)
    return score >= threshold, score
