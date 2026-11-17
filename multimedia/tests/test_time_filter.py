
import sys
from pathlib import Path
from datetime import datetime, timezone

MULTIMEDIA_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(MULTIMEDIA_DIR))

from processing.image_embeddings import generate_text_embedding
from database.database_operations import (
    get_frame,
    search_similar_frames
)

# Get the existing test session
frame = get_frame(29)
session_id = frame["session_id"]

# Generate a text embedding
query_embedding = generate_text_embedding("a blue backpack")

# Define the time interval (UTC)
start_time = datetime(
    2026, 11, 17, 14, 48, 51,
    tzinfo=timezone.utc
)

end_time = datetime(
    2026, 11, 17, 14, 48, 53,
    tzinfo=timezone.utc
)

# Search within the session and time interval
results = search_similar_frames(
    query_embedding,
    limit=3,
    session_id=session_id,
    start_time=start_time,
    end_time=end_time
)

print("\nResults within the time interval:")

for result in results:
    print(
        "Frame:", result["frame_id"],
        "Time:", result["captured_at"],
        "Similarity:", result["similarity"]
    )

# Verify only backpack and coffee are returned
returned_ids = {result["frame_id"] for result in results}

assert returned_ids == {30, 31}, (
    f"Expected frames 30 and 31, got {returned_ids}"
)

# Verify backpack ranks first
assert results[0]["frame_id"] == 30

print("\nPASS: Correct frames returned!")
print("PASS: Backpack ranked first!")

# Verify an empty time interval
empty_results = search_similar_frames(
    query_embedding,
    session_id=session_id,
    start_time=datetime(
        2026, 11, 18, 0, 0,
        tzinfo=timezone.utc
    ),
    end_time=datetime(
        2026, 11, 18, 1, 0,
        tzinfo=timezone.utc
    )
)

assert len(empty_results) == 0

print("PASS: Empty time interval returns no frames!")

print("\nSUCCESS: Time-based semantic retrieval works!")
