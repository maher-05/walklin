
import sys
import uuid
from pathlib import Path
from datetime import datetime, timezone
from concurrent.futures import ThreadPoolExecutor

import cv2

MULTIMEDIA_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(MULTIMEDIA_DIR))

from processing.image_processing import evaluate_frame
from storage.frame_storage import store_frame
from storage.image_storage import FRAMES_DIR, load_image

# Load a real test image
image = cv2.imread(str(Path(__file__).parent / "test.jpg"))

if image is None:
    raise ValueError("Could not load test.jpg")

processed_image, blur_score, accepted = evaluate_frame(image)

assert accepted, "Test image was rejected!"

# Both requests use the SAME session and timestamp
session_id = "concurrent-test-" + str(uuid.uuid4())
captured_at = datetime.now(timezone.utc)

# Count existing JPEG files
before = set(FRAMES_DIR.glob("*.jpg"))


def save_same_frame():
    return store_frame(
        session_id,
        captured_at,
        processed_image,
        blur_score
    )


# Start two requests concurrently
with ThreadPoolExecutor(max_workers=2) as executor:
    results = list(executor.map(lambda _: save_same_frame(), range(2)))

print("\n--- Concurrent Results ---")

for frame_id, image_path in results:
    print("Frame ID:", frame_id)
    print("Image path:", image_path)

# Both requests must return the same frame and path
assert results[0] == results[1], "Concurrent requests returned different frames!"

# Exactly one new JPEG should remain
after = set(FRAMES_DIR.glob("*.jpg"))
new_files = after - before

assert len(new_files) == 1, (
    "Expected one JPEG, found " + str(len(new_files))
)

# Confirm the saved JPEG can still be loaded
loaded_image = load_image(results[0][1])

assert loaded_image is not None

print("\nSUCCESS: Concurrent duplicate requests handled correctly!")
print("New JPEG files remaining:", len(new_files))
