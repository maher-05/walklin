
from pathlib import Path
import cv2


# Get the multimedia folder location
BASE_DIR = Path(__file__).resolve().parent.parent

# Folder where images will be stored
FRAMES_DIR = BASE_DIR / "storage" / "frames"


def save_image(image, filename):

    # Create the folder if it does not exist
    FRAMES_DIR.mkdir(parents=True, exist_ok=True)

    # Build the complete image path
    image_path = FRAMES_DIR / filename

    # Save the image
    success = cv2.imwrite(str(image_path), image)

    if not success:
        raise ValueError("Could not save the image.")

    # Return the relative path
    return str(image_path.relative_to(BASE_DIR))
