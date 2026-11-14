
import sys
from pathlib import Path
from datetime import datetime, timezone
import uuid
import psycopg

MULTIMEDIA_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(MULTIMEDIA_DIR))

from database.database_operations import save_session_and_frame
from database.connection import get_connection

# Create a unique session ID
session_id = "rollback-test-" + str(uuid.uuid4())

# Force the frame insertion to fail
try:
    save_session_and_frame(
        session_id=session_id,
        image_path=None,
        captured_at=datetime.now(timezone.utc),
        image_width=640,
        image_height=473,
        blur_score=150.0,
        is_good=True
    )

    raise AssertionError("Expected the frame insertion to fail!")

except psycopg.errors.NotNullViolation:
    print("Expected error: Frame image_path cannot be NULL")

# Check whether the session was rolled back
connection = get_connection()

try:
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT COUNT(*) FROM sessions WHERE session_id = %s",
            (session_id,)
        )

        count = cursor.fetchone()[0]

finally:
    connection.close()

print("Sessions found:", count)

assert count == 0, "Rollback failed: Session still exists!"

print("SUCCESS: Both operations were rolled back!")

