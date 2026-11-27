
import sys
from pathlib import Path

MULTIMEDIA_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(MULTIMEDIA_DIR))

from processing.image_embeddings import generate_text_embedding
from database.multimedia_retrieval import search_multimedia_frames
from database.database_operations import get_frame

# Get the session containing frame 4
frame = get_frame(4)
session_id = frame["session_id"]

# Query matches OCR text and YOLO object label
question = "STOP person"
query_embedding = generate_text_embedding(question)

results = search_multimedia_frames(
    query_embedding=query_embedding,
    query_text=question,
    limit=10,
    session_id=session_id
)

print("\nResults:")

for result in results:
    print(
        "Frame:", result["frame_id"],
        "Semantic:", result["semantic_similarity"],
        "OCR:", result["ocr_texts"],
        "YOLO:", result["object_labels"],
        "Score:", result["combined_score"]
    )

# Find frame 4
result_4 = next(
    (result for result in results if result["frame_id"] == 4),
    None
)

assert result_4 is not None, "Frame 4 was not retrieved!"

# Verify no embedding exists
assert result_4["semantic_similarity"] is None

# Verify OCR and YOLO both matched
assert result_4["ocr_match"] is True
assert result_4["object_match"] is True

# Expected score: 0.6*0 + 0.2*1 + 0.2*1
assert abs(result_4["combined_score"] - 0.4) < 0.000001

print("\nPASS: Frame 4 retrieved without an embedding!")
print("PASS: OCR and YOLO matched!")
print("PASS: Combined score is correct!")

print("\nSUCCESS: Retrieval without OpenCLIP works!")
