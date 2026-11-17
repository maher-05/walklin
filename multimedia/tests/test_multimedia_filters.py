
import sys
from pathlib import Path
from datetime import datetime, timezone

MULTIMEDIA_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(MULTIMEDIA_DIR))

from processing.image_embeddings import generate_text_embedding
from database.multimedia_retrieval import search_multimedia_frames
from database.database_operations import get_frame

# Get our existing semantic test session
frame = get_frame(29)
session_id = frame["session_id"]

# Search for a backpack
question = "a blue backpack"
query_embedding = generate_text_embedding(question)

# Define the time interval in UTC
start_time = datetime(
    2026, 11, 17, 14, 48, 51,
    tzinfo=timezone.utc
)

end_time = datetime(
    2026, 11, 17, 14, 48, 53,
    tzinfo=timezone.utc
)

# Test 1: Session and time filtering
results = search_multimedia_frames(
    query_embedding=query_embedding,
    query_text=question,
    limit=5,
    session_id=session_id,
    start_time=start_time,
    end_time=end_time
)

print("\nFiltered results:")

for result in results:
    print(
        "Frame:", result["frame_id"],
        "Time:", result["captured_at"],
        "Score:", result["combined_score"]
    )

returned_ids = {r["frame_id"] for r in results}

assert returned_ids == {30, 31}, (
    f"Expected frames 30 and 31, got {returned_ids}"
)

assert results[0]["frame_id"] == 30

print("\nPASS: Correct frames returned!")
print("PASS: Backpack ranked first!")

# Test 2: Nonexistent session
wrong_session_results = search_multimedia_frames(
    query_embedding=query_embedding,
    query_text=question,
    session_id="nonexistent-multimedia-session"
)

assert wrong_session_results == []

print("PASS: Nonexistent session returns no frames!")

# Test 3: Empty time interval
empty_results = search_multimedia_frames(
    query_embedding=query_embedding,
    query_text=question,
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

assert empty_results == []

print("PASS: Empty time interval returns no frames!")

print("\nSUCCESS: Combined retrieval filtering works!")
