
import sys
import uuid
from pathlib import Path
from datetime import datetime, timezone

MULTIMEDIA_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(MULTIMEDIA_DIR))

from database.database_operations import (
    save_ocr,
    save_session_and_frame
)
from database.connection import get_connection

# Create a unique session for this test
session_id = "ocr-test-" + str(uuid.uuid4())
captured_at = datetime.now(timezone.utc)

# Create a test frame in PostgreSQL
frame_id, saved_path, is_new = save_session_and_frame(
    session_id=session_id,
    image_path="storage/frames/ocr-test-placeholder.jpg",
    captured_at=captured_at,
    image_width=640,
    image_height=480,
    blur_score=150.0,
    is_good=True
)

print("Test frame ID:", frame_id)

# First OCR request
ocr_id_1 = save_ocr(
    frame_id,
    "Welcome to Walklin",
    confidence=None,
    bbox=None
)

# Second OCR request for the same frame
ocr_id_2 = save_ocr(
    frame_id,
    "Welcome to Walklin",
    confidence=None,
    bbox=None
)

print("First OCR ID:", ocr_id_1)
print("Second OCR ID:", ocr_id_2)

assert ocr_id_1 == ocr_id_2, "Duplicate OCR IDs are different!"

# Verify exactly one OCR record exists
connection = get_connection()

try:
    with connection.cursor() as cursor:
        cursor.execute("""
            SELECT COUNT(*)
            FROM frame_ocr
            WHERE frame_id = %s
        """, (frame_id,))

        count = cursor.fetchone()[0]

        cursor.execute("""
            SELECT confidence, bbox_x1, bbox_y1, bbox_x2, bbox_y2
            FROM frame_ocr
            WHERE frame_id = %s
        """, (frame_id,))

        values = cursor.fetchone()

    assert count == 1, "Expected exactly one OCR record!"
    assert values == (None, None, None, None, None), (
        "Expected NULL confidence and bounding box!"
    )

    print("OCR records found:", count)
    print("SUCCESS: OCR duplicate prevention works!")

finally:
    connection.close()
