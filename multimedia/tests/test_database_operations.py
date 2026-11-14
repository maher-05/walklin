import sys
from pathlib import Path

# Get the multimedia folder
MULTIMEDIA_DIR = Path(__file__).resolve().parent.parent

# Add the database folder to Python's search path
sys.path.insert(0, str(MULTIMEDIA_DIR / "database"))
from database_operations import (
    create_session,
    save_frame,
    save_object,
    save_ocr
)
session_id = "python-test-session"

create_session(session_id)

frame_id = save_frame(
    session_id=session_id,
    image_path="storage/frames/test_frame.jpg",
    captured_at=None,
    image_width=640,
    image_height=473,
    blur_score=2351.17,
    is_good=True
)

print("Generated frame ID:", frame_id)
print("Test completed!")

save_object(
    frame_id=frame_id,
    label="person",
    confidence=0.95,
    bbox=[100, 50, 250, 400]
)

print("Object test completed!")
save_ocr(
    frame_id=frame_id,
    recognized_text="STOP",
    confidence=0.98,
    bbox=[300, 100, 380, 150]
)

print("OCR test completed!")