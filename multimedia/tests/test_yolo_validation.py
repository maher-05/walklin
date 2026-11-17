
import sys
from pathlib import Path

MULTIMEDIA_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(MULTIMEDIA_DIR))

from database.database_operations import save_object

# Existing test frame: 640 x 480
frame_id = 28

# Invalid bounding boxes
invalid_boxes = [
    (-5, 80, 200, 300),       # Negative coordinate
    (50, 80, 700, 300),       # Outside image width
    (200, 80, 50, 300),       # Incorrect x order
    (50.5, 80, 200, 300),     # Float coordinate
    (50, 80, 200),            # Missing coordinate
    (50, 80, 200, 500)        # Outside image height
]

for bbox in invalid_boxes:
    try:
        save_object(frame_id, "person", 0.95, bbox)
        raise AssertionError(f"Invalid box was accepted: {bbox}")

    except ValueError as error:
        print(f"PASS: Rejected {bbox} -> {error}")

# Test a valid bounding box
valid_bbox = (50, 80, 200, 300)

save_object(frame_id, "person", 0.95, valid_bbox)

print("PASS: Valid bounding box accepted!")
print("SUCCESS: YOLO bounding-box validation works!")
