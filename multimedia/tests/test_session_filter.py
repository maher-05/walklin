
import sys
from pathlib import Path

MULTIMEDIA_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(MULTIMEDIA_DIR))

from processing.image_embeddings import generate_text_embedding
from database.database_operations import (
    get_frame,
    search_similar_frames
)

# Get the session ID of our existing chair frame
frame = get_frame(29)
session_id = frame["session_id"]

print("Test session:", session_id)

# Generate a query embedding
query_embedding = generate_text_embedding("a red chair")

# Test 1: Search within the correct session
results = search_similar_frames(
    query_embedding,
    limit=3,
    session_id=session_id
)

print("\nResults in the correct session:")

for result in results:
    print(
        "Frame:", result["frame_id"],
        "Similarity:", result["similarity"]
    )

assert len(results) == 3
assert results[0]["frame_id"] == 29
assert all(result["session_id"] == session_id for result in results)

print("PASS: Correct session returns the expected frames!")

# Test 2: Search within a nonexistent session
wrong_results = search_similar_frames(
    query_embedding,
    limit=3,
    session_id="nonexistent-semantic-session"
)

assert len(wrong_results) == 0

print("PASS: Nonexistent session returns no frames!")

# Test 3: Verify the original search still works
global_results = search_similar_frames(
    query_embedding,
    limit=10
)

assert len(global_results) >= 3

print("PASS: Global search still works!")

print("\nSUCCESS: Session filtering works correctly!")
