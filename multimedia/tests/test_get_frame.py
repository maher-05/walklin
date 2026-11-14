
import sys
from pathlib import Path

MULTIMEDIA_DIR = Path(__file__).resolve().parent.parent

sys.path.insert(0, str(MULTIMEDIA_DIR / "database"))

from database_operations import get_frame

frame = get_frame(6)

if frame is None:
    print("Frame not found!")
else:
    print("Frame found successfully!")
    print("Frame ID:", frame["frame_id"])
    print("Session ID:", frame["session_id"])
    print("Image path:", frame["image_path"])
    print("Captured at:", frame["captured_at"])
    print("Dimensions:", frame["image_width"], "x", frame["image_height"])
    print("Blur score:", frame["blur_score"])
    print("Good frame:", frame["is_good"])

# Import image loading function
sys.path.insert(0, str(MULTIMEDIA_DIR / "storage"))

from image_storage import load_image

if frame is not None:
    try:
        image = load_image(frame["image_path"])

        print("\n--- Image Readback ---")
        print("Image loaded successfully!")
        print("Image dimensions:", image.shape)

    except FileNotFoundError as e:
        print("Image file missing:", e)
