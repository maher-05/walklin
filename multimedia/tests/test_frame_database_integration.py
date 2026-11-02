
import sys
from pathlib import Path
from datetime import datetime, timezone
import uuid
import cv2

# Get the multimedia folder
MULTIMEDIA_DIR = Path(__file__).resolve().parent.parent

# Add folders to Python's search path
sys.path.insert(0, str(MULTIMEDIA_DIR / "database"))
sys.path.insert(0, str(MULTIMEDIA_DIR))

# Import our functions
from database_operations import create_session, save_frame
from processing.image_processing import process_frame
from storage.image_storage import save_image


# Load a real image
image_path = Path(__file__).parent / "test.jpg"
image = cv2.imread(str(image_path))

if image is None:
    raise ValueError("Could not load test.jpg")

# Process the image
processed_image, blur_score, good_frame = process_frame(image)

print("Blur score:", blur_score)
print("Is this a good frame?", good_frame)

if good_frame:

    # Create a unique session
    session_id = "integration-" + str(uuid.uuid4())

    create_session(session_id)

    # Save the processed image
    filename = session_id + ".jpg"
    saved_path = save_image(processed_image, filename)

    # Get image dimensions
    height, width = processed_image.shape[:2]

    # Save frame information in PostgreSQL
    frame_id = save_frame(
        session_id=session_id,
        image_path=saved_path,
        captured_at=datetime.now(timezone.utc),
        image_width=width,
        image_height=height,
        blur_score=float(blur_score),
        is_good=good_frame
    )

    print("\nReal image successfully saved!")
    print("Frame ID:", frame_id)
    print("Image path:", saved_path)

else:
    print("Image was not saved because it did not pass the quality check.")
