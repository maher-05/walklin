
import sys
from pathlib import Path
from datetime import datetime, timezone
import uuid
import cv2

MULTIMEDIA_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(MULTIMEDIA_DIR))

from storage.frame_storage import store_frame
from database.database_operations import get_frame
from storage.image_storage import load_image
from processing.image_processing import evaluate_frame

# Load a real image
image_path = Path(__file__).parent / "test.jpg"
image = cv2.imread(str(image_path))

if image is None:
    raise ValueError("Could not load test.jpg")

# Process the image
processed_image, blur_score, accepted = evaluate_frame(image)

if accepted:
    frame_id, saved_path = store_frame(
        session_id="store-test-" + str(uuid.uuid4()),
        captured_at=datetime.now(timezone.utc),
        processed_image_bgr=processed_image,
        blur_score=blur_score
    )

    print("Frame ID:", frame_id)
    print("Saved path:", saved_path)


    # Retrieve the frame from PostgreSQL
    frame = get_frame(frame_id)

    if frame is None:
        raise ValueError("Frame not found in PostgreSQL!")

    # Load the saved JPEG
    loaded_image = load_image(frame["image_path"])

    # Check image dimensions
    height, width = loaded_image.shape[:2]

    assert frame["frame_id"] == frame_id
    assert frame["image_path"].replace("\\", "/") == saved_path
    assert frame["image_width"] == width
    assert frame["image_height"] == height
    assert frame["captured_at"].utcoffset().total_seconds() == 0

    print("\n--- Store Frame Verification ---")
    print("Frame ID:", frame_id)
    print("Database dimensions:",
          frame["image_width"], "x", frame["image_height"])
    print("JPEG dimensions:", width, "x", height)
    print("SUCCESS: store_frame() and readback work!")

else:
    print("Frame rejected by quality check.")
