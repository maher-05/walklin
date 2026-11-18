
import sys
from pathlib import Path

MULTIMEDIA_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(MULTIMEDIA_DIR))

from processing.image_embeddings import generate_text_embedding
from database.database_operations import search_similar_frames

# Question asked by the user
question = "Where did I see a red chair?"

print("Question:", question)

# Convert question into a 512-dimensional vector
query_embedding = generate_text_embedding(question)

print("Text embedding generated!")
print("Embedding dimensions:", len(query_embedding))

# Search PostgreSQL for similar images
results = search_similar_frames(query_embedding, limit=3)

print("\nSearch results:")

for frame in results:
    print("-----------------------------")
    print("Frame ID:", frame["frame_id"])
    print("Session ID:", frame["session_id"])
    print("Image path:", frame["image_path"])
    print("Captured at:", frame["captured_at"])
    print("Similarity:", frame["similarity"])

# Verify our existing test frame was retrieved
assert any(
    frame["frame_id"] == 28 for frame in results
), "Expected test frame 28 in search results!"

print("\nSUCCESS: Semantic image search works!")
