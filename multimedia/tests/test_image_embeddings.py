
import sys
from pathlib import Path

MULTIMEDIA_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(MULTIMEDIA_DIR))

from processing.image_embeddings import generate_image_embedding

# Use our existing test image
image_path = Path(__file__).resolve().parent / "test.jpg"

# Generate the embedding
embedding = generate_image_embedding(image_path)

print("Embedding generated successfully!")
print("Embedding dimensions:", len(embedding))
print("First 5 values:", embedding[:5])

# Check the dimensions
assert len(embedding) == 512, "Embedding must have 512 dimensions!"

print("SUCCESS: OpenCLIP image embedding works!")
