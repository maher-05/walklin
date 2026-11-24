import os
import uuid
from pathlib import Path
import cv2
import numpy as np

from processing.face_redaction import blur_faces


# Get the multimedia folder location
BASE_DIR = Path(__file__).resolve().parent.parent

# Folder where images will be stored
FRAMES_DIR = BASE_DIR / "storage" / "frames"


def _validate_redacted_image(original, redacted) -> np.ndarray:
    """Reject malformed redaction output before any storage side effect."""
    if not isinstance(original, np.ndarray) or original.ndim != 3 or original.shape[2] != 3:
        raise ValueError("Image must be a three-channel array.")
    if (
        not isinstance(redacted, np.ndarray)
        or redacted.dtype != np.uint8
        or redacted.ndim != 3
        or redacted.shape != original.shape
        or redacted.shape[2] != 3
        or redacted.shape[0] == 0
        or redacted.shape[1] == 0
    ):
        raise ValueError("Face redaction returned an invalid image.")
    return np.array(redacted, dtype=np.uint8, copy=True, order="C")

def save_image(image, filename):

    # Validate the filename
    if not isinstance(filename, str) or not filename:
        raise ValueError("Invalid filename.")

    if "/" in filename or "\\" in filename or filename in (".", ".."):
        raise ValueError("Filename must not contain folders.")

    if not filename.lower().endswith(".jpg"):
        raise ValueError("Only JPG filenames are allowed.")

    # Redaction is the final storage boundary: every JPEG-writing caller,
    # including process_and_save_frame(), receives only the safe copy.
    safe_image = _validate_redacted_image(image, blur_faces(image))

    FRAMES_DIR.mkdir(parents=True, exist_ok=True)

    image_path = FRAMES_DIR / filename
    temp_path = FRAMES_DIR / (str(uuid.uuid4()) + ".tmp")

    try:
        # Encode the JPEG in memory
        success, encoded_image = cv2.imencode(".jpg", safe_image)

        if not success:
            raise ValueError("Could not encode the image.")

        # Write the complete JPEG to a temporary file
        with open(temp_path, "xb") as file:
            file.write(encoded_image.tobytes())
            file.flush()
            os.fsync(file.fileno())

        # Publish only when the final filename doesn't exist.
        # Hard-link creation fails rather than overwriting an existing file.
        os.link(temp_path, image_path)

        return str(image_path.relative_to(BASE_DIR))

    except FileExistsError:
        raise ValueError("Image already exists: " + filename)

    finally:
        # Remove the temporary file.
        # A successfully published image remains in place.
        temp_path.unlink(missing_ok=True)

def load_image(image_path):

    # Convert Windows backslashes to forward slashes
    image_path = image_path.replace("\\", "/")

    # Make sure the path is relative
    relative_path = Path(image_path)

    if relative_path.is_absolute() or ".." in relative_path.parts:
        raise ValueError("Invalid image path.")

    # Resolve the full image path
    full_path = (BASE_DIR / relative_path).resolve()

    # Ensure the file stays inside the frames folder
    frames_root = FRAMES_DIR.resolve()

    if not full_path.is_relative_to(frames_root):
        raise ValueError("Image path is outside the frames folder.")

    # Load the JPEG
    image = cv2.imread(str(full_path))

    if image is None:
        raise FileNotFoundError("Image could not be loaded: " + image_path)

    return image
