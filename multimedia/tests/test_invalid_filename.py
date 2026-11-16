
import sys
from pathlib import Path
import numpy as np

MULTIMEDIA_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(MULTIMEDIA_DIR))

from storage.image_storage import save_image

image = np.zeros((100, 100, 3), dtype=np.uint8)

invalid_filenames = [
    "../outside.jpg",
    "folder/image.jpg",
    "folder\\image.jpg",
    "test.png",
    "",
    None
]

for filename in invalid_filenames:
    try:
        save_image(image, filename)
    except ValueError:
        print("Rejected:", repr(filename))
    else:
        raise AssertionError("Unsafe filename accepted: " + repr(filename))

print("\nSUCCESS: All invalid filenames were rejected!")
