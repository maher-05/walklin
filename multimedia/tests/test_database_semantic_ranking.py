
import sys
import uuid
from pathlib import Path
from datetime import datetime, timezone, timedelta

MULTIMEDIA_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(MULTIMEDIA_DIR))

from processing.image_embeddings import (
    generate_image_embedding,
    generate_text_embedding
)

from database.database_operations import (
    save_session_and_frame,
    save_embedding,
    search_similar_frames
)

# Folder containing our test images
image_folder = Path(__file__).resolve().parent / "semantic_images"

# Test images and questions
tests = {
    "a red chair": "chair.jpg",
    "a blue backpack": "backpack.jpg",
    "a coffee mug": "coffee.jpg"
}

# Create one unique test session
session_id = "semantic-test-" + str(uuid.uuid4())

# Store each image and its embedding
frame_ids = {}

for index, filename in enumerate(tests.values()):

    image_path = image_folder / filename

    if not image_path.is_file():
        raise FileNotFoundError(image_path)

    # Generate the image embedding
    embedding = generate_image_embedding(image_path)

    # Create a unique frame timestamp
    captured_at = (
        datetime.now(timezone.utc)
        + timedelta(seconds=index)
    )

    # Create the frame database record
    frame_id, saved_path, is_new = save_session_and_frame(
        session_id=session_id,
        image_path=str(image_path.resolve()),
        captured_at=captured_at,
        image_width=640,
        image_height=480,
        blur_score=150.0,
        is_good=True
    )

    # Save its OpenCLIP embedding
    embedding_id = save_embedding(frame_id, embedding)

    frame_ids[filename] = frame_id

    print(
        f"Saved {filename}: "
        f"frame_id={frame_id}, embedding_id={embedding_id}"
    )

print("\nStarting PostgreSQL semantic ranking tests...")

# Search for each image
for question, expected_filename in tests.items():

    query_embedding = generate_text_embedding(question)

    results = search_similar_frames(
        query_embedding,
        limit=10
    )

    # Keep only frames belonging to this test
    test_results = [
        frame for frame in results
        if frame["session_id"] == session_id
    ]

    if not test_results:
        raise AssertionError("No test frames returned!")

    best_match = test_results[0]

    expected_frame_id = frame_ids[expected_filename]

    print("\nQuestion:", question)
    print("Expected frame ID:", expected_frame_id)
    print("Best frame ID:", best_match["frame_id"])
    print("Similarity:", best_match["similarity"])

    assert best_match["frame_id"] == expected_frame_id, (
        f"Expected {expected_filename} to rank first!"
    )

    print("PASS: Correct image ranked first!")

print("\nSUCCESS: PostgreSQL semantic ranking works!")
