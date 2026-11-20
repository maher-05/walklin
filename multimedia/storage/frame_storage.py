
import logging
import uuid
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

from storage.image_storage import save_image, BASE_DIR
from database.database_operations import save_session_and_frame
from database.retention_lock import frame_write_lock

logger = logging.getLogger(__name__)


def store_frame(session_id, captured_at, processed_image_bgr, blur_score):

    # 1. Check the session ID
    if not isinstance(session_id, str) or not session_id.strip():
        raise ValueError("Session ID cannot be empty.")

    # 2. Check the timestamp
    if not isinstance(captured_at, datetime):
        raise ValueError("captured_at must be a datetime.")

    if captured_at.tzinfo is None or captured_at.utcoffset() is None:
        raise ValueError("captured_at must include a timezone.")

    # Convert to UTC without changing the capture moment
    captured_at = captured_at.astimezone(timezone.utc)

    # 3. Check the image
    if not isinstance(processed_image_bgr, np.ndarray):
        raise ValueError("Image must be a NumPy array.")

    if (
        processed_image_bgr.ndim != 3
        or processed_image_bgr.shape[2] != 3
        or processed_image_bgr.dtype != np.uint8
    ):
        raise ValueError("Image must be a uint8 BGR image with 3 channels.")

    if processed_image_bgr.shape[0] == 0 or processed_image_bgr.shape[1] == 0:
        raise ValueError("Image cannot be empty.")

    # 4. Check the blur score
    if not isinstance(blur_score, (int, float, np.integer, np.floating)):
        raise ValueError("Blur score must be a number.")

    if not np.isfinite(blur_score):
        raise ValueError("Blur score must be finite.")

    logger.debug("Frame storage input validation succeeded session=%s", session_id)

    # Keep the lock until BOTH the JPEG and PostgreSQL commit are finished.
    with frame_write_lock():
        # 5. Generate a unique filename
        filename = str(uuid.uuid4()) + ".jpg"

        # 6. Save the JPEG
        image_path = save_image(processed_image_bgr, filename)

        # This path belongs only to the current request
        new_file = BASE_DIR / image_path

        try:
            height, width = processed_image_bgr.shape[:2]

            # 7. Insert the frame or retrieve the existing frame
            frame_id, saved_path, is_new = save_session_and_frame(
                session_id=session_id,
                image_path=image_path,
                captured_at=captured_at,
                image_width=width,
                image_height=height,
                blur_score=float(blur_score),
                is_good=True
            )

        except Exception:
            # Database failed: remove only this request's JPEG
            new_file.unlink(missing_ok=True)
            raise

        if not is_new:
            # Duplicate frame: remove only the extra JPEG
            new_file.unlink(missing_ok=True)

            logger.debug(
                "Duplicate frame reused session=%s frame_id=%s",
                session_id,
                frame_id,
            )

        else:
            logger.debug("New frame stored session=%s frame_id=%s", session_id, frame_id)

        # Always return the path stored in PostgreSQL
        return frame_id, saved_path.replace("\\", "/")
