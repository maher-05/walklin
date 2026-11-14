
import sys
from pathlib import Path
from datetime import datetime, timezone
import uuid

MULTIMEDIA_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(MULTIMEDIA_DIR))

from database.database_operations import save_session_and_frame, get_frame

# Create a unique test session
session_id = "atomic-test-" + str(uuid.uuid4())

# Save session and frame together
frame_id, saved_path, is_new = save_session_and_frame(
    session_id=session_id,
    image_path="storage/frames/atomic-test.jpg",
    captured_at=datetime.now(timezone.utc),
    image_width=640,
    image_height=473,
    blur_score=150.0,
    is_good=True
)

print("Frame ID:", frame_id)

# Retrieve the frame
frame = get_frame(frame_id)

assert frame is not None
assert frame["session_id"] == session_id
assert frame["image_width"] == 640
assert frame["image_height"] == 473

print("SUCCESS: Session and frame saved in one transaction!")
print("Frame ID:", frame_id)
print("Saved path:", saved_path)
print("Is new:", is_new)
