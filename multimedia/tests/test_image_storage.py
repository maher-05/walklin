
import sys
from pathlib import Path
import numpy as np

# Get the multimedia folder
MULTIMEDIA_DIR = Path(__file__).resolve().parent.parent

# Add multimedia to Python's search path
sys.path.insert(0, str(MULTIMEDIA_DIR))

# Import our function
from storage.image_storage import save_image

# Create a test image
image = np.zeros((300, 400, 3), dtype=np.uint8)

# Save the image
path = save_image(image, "test_frame.jpg")

print("Image saved successfully!")
print("Image location:", path)
