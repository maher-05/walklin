
import sys
import uuid
from pathlib import Path
from datetime import datetime, timezone

import cv2

MULTIMEDIA_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(MULTIMEDIA_DIR))

from processing.image_processing import evaluate_frame
from storage.frame_storage import store_frame
from storage.image_storage import FRAMES_DIR, load_image

# Load the test image
image = cv2.imread(str(Path(__file__).parent / "test.jpg"))

if image is None:
    raise ValueError("Could not load test.jpg")

processed_image, blur_score, accepted = evaluate_frame(image)

assert accepted, "Test image was rejected!"

# Use exactly the same session and timestamp for both requests
session_id = "duplicate-test-" + str(uuid.uuid4())
captured_at = datetime.now(timezone.utc)

# Count JPEGs before the test
before = set(FRAMES_DIR.glob("*.jpg"))

print("--- First request ---")

frame_id_1, path_1 = store_frame(
    session_id,
    captured_at,
    processed_image,
    blur_score
)

print("Frame ID:", frame_id_1)
print("Image path:", path_1)

print("\n--- Second request (retry) ---")

frame_id_2, path_2 = store_frame(
    session_id,
    captured_at,
    processed_image,
    blur_score
)

print("Frame ID:", frame_id_2)
print("Image path:", path_2)

# Verify both requests returned the same result
assert frame_id_1 == frame_id_2
assert path_1 == path_2

# Verify only one new JPEG remains
after = set(FRAMES_DIR.glob("*.jpg"))
new_files = after - before

assert len(new_files) == 1, (
    "Expected exactly one new JPEG, found " + str(len(new_files))
)

# Verify the original JPEG still loads
loaded_image = load_image(path_1)

assert loaded_image is not None

print("\nSUCCESS: Duplicate retry returned the original frame!")
print("New JPEG files remaining:", len(new_files))
