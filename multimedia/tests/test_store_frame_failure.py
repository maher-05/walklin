
import sys
from pathlib import Path
from datetime import datetime, timezone
from unittest.mock import patch
import numpy as np

MULTIMEDIA_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(MULTIMEDIA_DIR))

from storage.frame_storage import store_frame
from storage.image_storage import FRAMES_DIR

# Create a simple image
image = np.zeros((100, 100, 3), dtype=np.uint8)

# Record existing JPEG files
before = set(FRAMES_DIR.glob("*.jpg"))

# Simulate a database failure
try:
    with patch(
      "storage.frame_storage.save_session_and_frame",
        side_effect=RuntimeError("Simulated database failure")
    ):
        store_frame(
            session_id="failure-test",
            captured_at=datetime.now(timezone.utc),
            processed_image_bgr=image,
            blur_score=150.0
        )

except RuntimeError as error:
    print("Expected error:", error)

# Check whether any new JPEG remains
after = set(FRAMES_DIR.glob("*.jpg"))

assert before == after, "A JPEG was left behind after failure!"

print("SUCCESS: Failed database operation left no new JPEG!")
