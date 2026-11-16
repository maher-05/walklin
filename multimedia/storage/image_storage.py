
from pathlib import Path
import cv2


# Get the multimedia folder location
BASE_DIR = Path(__file__).resolve().parent.parent

# Folder where images will be stored
FRAMES_DIR = BASE_DIR / "storage" / "frames"


def save_image(image, filename):

    # Make sure the filename is safe
    if not isinstance(filename, str) or not filename:
        raise ValueError("Invalid filename.")

    if "/" in filename or "\\" in filename or filename in (".", ".."):
        raise ValueError("Filename must not contain folders.")

    if not filename.lower().endswith(".jpg"):
        raise ValueError("Only JPG filenames are allowed.")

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
