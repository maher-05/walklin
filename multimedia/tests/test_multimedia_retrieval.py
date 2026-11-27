
import sys
from pathlib import Path

MULTIMEDIA_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(MULTIMEDIA_DIR))

from processing.image_embeddings import generate_text_embedding
from database.multimedia_retrieval import search_multimedia_frames
from database.database_operations import get_frame

# Get the existing test session
frame = get_frame(28)
session_id = frame["session_id"]

# Search using OCR text and YOLO labels
question = "Welcome to Walklin chair"

query_embedding = generate_text_embedding(question)

results = search_multimedia_frames(
    query_embedding=query_embedding,
    query_text=question,
    limit=5,
    session_id=session_id
)

print("\nCombined retrieval results:")

for result in results:
    print("\nFrame ID:", result["frame_id"])
    print("Semantic similarity:", result["semantic_similarity"])
    print("OCR texts:", result["ocr_texts"])
    print("YOLO objects:", result["object_labels"])
    print("OCR match:", result["ocr_match"])
    print("Object match:", result["object_match"])
    print("Combined score:", result["combined_score"])

# Verify frame 28 was found
assert any(
    result["frame_id"] == 28
    for result in results
), "Frame 28 was not found!"

# Verify both OCR and YOLO matched
result_28 = next(
    result for result in results
    if result["frame_id"] == 28
)

assert result_28["ocr_match"] is True
assert result_28["object_match"] is True

print("\nPASS: Frame 28 retrieved successfully!")
print("PASS: OCR keyword matching works!")
print("PASS: YOLO object matching works!")
print("\nSUCCESS: Combined multimedia retrieval works!")
