
import sys
from pathlib import Path

MULTIMEDIA_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(MULTIMEDIA_DIR))

from processing.image_embeddings import generate_text_embedding
from database.multimedia_retrieval import search_multimedia_frames
from database.database_operations import get_frame

# Use the existing semantic test session
frame = get_frame(29)
session_id = frame["session_id"]

question = "a blue backpack"
query_embedding = generate_text_embedding(question)

results = search_multimedia_frames(
    query_embedding=query_embedding,
    query_text=question,
    limit=3,
    session_id=session_id
)

print("\nResults:")

for result in results:
    print(
        "Frame:", result["frame_id"],
        "OCR:", result["ocr_texts"],
        "YOLO:", result["object_labels"],
        "Score:", result["combined_score"]
    )

# All three frames should be returned
assert {r["frame_id"] for r in results} == {29, 30, 31}

# The backpack should rank first
assert results[0]["frame_id"] == 30

# Missing OCR and YOLO should not cause errors
for result in results:
    assert result["ocr_texts"] == []
    assert result["object_labels"] == []
    assert result["ocr_match"] is False
    assert result["object_match"] is False

print("\nPASS: All three frames retrieved!")
print("PASS: Backpack ranked first!")
print("PASS: Missing OCR and YOLO handled correctly!")
print("\nSUCCESS: Missing-evidence retrieval works!")
