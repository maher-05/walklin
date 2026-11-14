
import sys
from pathlib import Path
import cv2

# Get the multimedia folder
MULTIMEDIA_DIR = Path(__file__).resolve().parent.parent

# Add multimedia to Python's search path
sys.path.insert(0, str(MULTIMEDIA_DIR))

# Import functions
from processing.image_processing import (
    resize_image,
    calculate_blur,
    is_good_frame,
    process_frame,
    process_and_save_frame,
    evaluate_frame
)

# Load the real image
image_path = Path(__file__).parent / "test.jpg"
image = cv2.imread(str(image_path))

# Check if the image was loaded
if image is None:
    print("Could not load the image!")
    exit()

# Display original dimensions
print("Original dimensions:", image.shape)

# Resize the image
resized = resize_image(image)

print("Resized dimensions:", resized.shape)

# Calculate blur score
score = calculate_blur(resized)

print("Blur score:", score)

# Check if the frame is good
good_frame = is_good_frame(resized)

print("Is this a good frame?", good_frame)

# Test the complete processing function
processed_image, score, good = process_frame(image)

print("\n--- Complete Processing Results ---")
print("Processed dimensions:", processed_image.shape)
print("Processed blur score:", score)
print("Keep this frame?", good)
# Test processing and saving
path, score, saved = process_and_save_frame(image, "walklin_frame.jpg")

print("\n--- Save Results ---")
print("Blur score:", score)
print("Saved:", saved)
print("Image path:", path)

# Test evaluate_frame function
processed_image, blur_score, accepted = evaluate_frame(image)

print("\n--- Evaluate Frame Results ---")
print("Processed dimensions:", processed_image.shape)
print("Blur score:", blur_score)
print("Accepted:", accepted)