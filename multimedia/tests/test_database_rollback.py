
import sys
from pathlib import Path
from datetime import datetime, timezone
import uuid

MULTIMEDIA_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(MULTIMEDIA_DIR))

from database.database_operations import save_frame

# Use a session ID that does not exist
session_id = "missing-" + str(uuid.uuid4())

try:
    save_frame(
        session_id=session_id,
        image_path="storage/frames/nonexistent.jpg",
        captured_at=datetime.now(timezone.utc),
        image_width=640,
        image_height=473,
        blur_score=150.0,
        is_good=True
    )

    raise AssertionError("Expected PostgreSQL to reject this frame!")

except Exception as error:
    if isinstance(error, AssertionError):
        raise

    print("Expected database error:", type(error).__name__)
    print("SUCCESS: Invalid frame insertion was rejected!")
