
import sys
from pathlib import Path

MULTIMEDIA_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(MULTIMEDIA_DIR))

from processing.image_embeddings import generate_text_embedding

# Example question
question = "Where did I see a red chair?"

# Generate text embedding
embedding = generate_text_embedding(question)

print("Question:", question)
print("Embedding dimensions:", len(embedding))
print("First 5 values:", embedding[:5])

# Verify embedding dimensions
assert len(embedding) == 512, (
    "Text embedding must contain 512 values!"
)

# Test invalid input
try:
    generate_text_embedding("")
except ValueError:
    print("PASS: Empty text rejected!")
else:
    raise AssertionError("Empty text should be rejected!")

print("SUCCESS: OpenCLIP text embedding works!")
