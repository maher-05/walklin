
import sys
from pathlib import Path

MULTIMEDIA_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(MULTIMEDIA_DIR))

from processing.image_embeddings import (
    generate_image_embedding,
    generate_text_embedding
)

# Folder containing our three images
image_folder = Path(__file__).resolve().parent / "semantic_images"

# Images and their corresponding search questions
tests = {
    "a red chair": "chair.jpg",
    "a blue backpack": "backpack.jpg",
    "a coffee mug": "coffee.jpg"
}

# Generate image embeddings once
image_embeddings = {}

for filename in tests.values():
    image_path = image_folder / filename

    image_embeddings[filename] = generate_image_embedding(image_path)

    print("Generated embedding for:", filename)

print("\nStarting semantic ranking tests...")

# Test each question
for question, expected_image in tests.items():

    print("\nQuestion:", question)

    text_embedding = generate_text_embedding(question)

    similarities = {}

    for filename, image_embedding in image_embeddings.items():

        # Dot product of normalized embeddings
        similarity = sum(
            a * b for a, b in zip(text_embedding, image_embedding)
        )

        similarities[filename] = similarity

    # Rank images from most similar to least similar
    ranked = sorted(
        similarities.items(),
        key=lambda item: item[1],
        reverse=True
    )

    for filename, score in ranked:
        print(f"{filename}: {score:.4f}")

    best_match = ranked[0][0]

    print("Best match:", best_match)

    assert best_match == expected_image, (
        f"Expected {expected_image}, but got {best_match}"
    )

    print("PASS: Correct image ranked first!")

print("\nSUCCESS: All semantic ranking tests passed!")
