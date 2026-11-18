
import sys
from pathlib import Path

MULTIMEDIA_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(MULTIMEDIA_DIR))

from database.database_operations import save_object
from database.connection import get_connection

# Existing test frame: 640 x 480
frame_id = 28

# Use a new bounding box for this test
bbox = (100, 120, 250, 350)

# First request
object_id_1 = save_object(
    frame_id, "chair", 0.95, bbox
)

# Duplicate request
object_id_2 = save_object(
    frame_id, "chair", 0.95, bbox
)

print("First object ID:", object_id_1)
print("Second object ID:", object_id_2)

assert object_id_1 == object_id_2, (
    "Duplicate requests returned different IDs!"
)

# Check the database
connection = get_connection()

try:
    with connection.cursor() as cursor:
        cursor.execute("""
            SELECT COUNT(*)
            FROM frame_objects
            WHERE frame_id = %s
              AND label = %s
              AND bbox_x1 = %s
              AND bbox_y1 = %s
              AND bbox_x2 = %s
              AND bbox_y2 = %s
        """, (frame_id, "chair", *bbox))

        count = cursor.fetchone()[0]

    print("Matching YOLO records:", count)

    assert count == 1, (
        "Expected exactly one YOLO detection!"
    )

    print("SUCCESS: YOLO duplicate prevention works!")

finally:
    connection.close()
