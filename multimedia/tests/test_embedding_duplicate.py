
import sys
from pathlib import Path

MULTIMEDIA_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(MULTIMEDIA_DIR))

from processing.image_embeddings import generate_image_embedding
from database.database_operations import save_embedding
from database.connection import get_connection

# Existing test frame
frame_id = 28

# Existing test image
image_path = Path(__file__).resolve().parent / "test.jpg"

# Generate the image embedding
embedding = generate_image_embedding(image_path)

print("Embedding dimensions:", len(embedding))

# First request
embedding_id_1 = save_embedding(frame_id, embedding)

# Second request for the same frame
embedding_id_2 = save_embedding(frame_id, embedding)

print("First embedding ID:", embedding_id_1)
print("Second embedding ID:", embedding_id_2)

assert embedding_id_1 == embedding_id_2, (
    "Duplicate requests returned different IDs!"
)

# Verify PostgreSQL contains only one OpenCLIP embedding
connection = get_connection()

try:
    with connection.cursor() as cursor:
        cursor.execute("""
            SELECT COUNT(*)
            FROM frame_embeddings
            WHERE frame_id = %s
              AND embedding_type = %s
        """, (frame_id, "openclip"))

        count = cursor.fetchone()[0]

    print("Matching embedding records:", count)

    assert count == 1, (
        "Expected exactly one OpenCLIP embedding!"
    )

    print("SUCCESS: Embedding duplicate prevention works!")

finally:
    connection.close()
