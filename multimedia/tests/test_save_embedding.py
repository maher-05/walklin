
import sys
from pathlib import Path

MULTIMEDIA_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(MULTIMEDIA_DIR))

from processing.image_embeddings import generate_image_embedding
from database.database_operations import save_embedding
from database.connection import get_connection

# Existing test frame
frame_id = 28

# Test image
image_path = Path(__file__).resolve().parent / "test.jpg"

# Generate a 512-dimensional embedding
embedding = generate_image_embedding(image_path)

print("Embedding dimensions:", len(embedding))

# Save embedding to PostgreSQL
embedding_id = save_embedding(frame_id, embedding)

print("Saved embedding ID:", embedding_id)

# Verify the saved vector
connection = get_connection()

try:
    with connection.cursor() as cursor:
        cursor.execute("""
            SELECT embedding_id, frame_id,
                   embedding_type,
                   vector_dims(embedding)
            FROM frame_embeddings
            WHERE embedding_id = %s
        """, (embedding_id,))

        result = cursor.fetchone()

    assert result is not None, "Embedding was not found!"
    assert result[1] == frame_id, "Incorrect frame ID!"
    assert result[2] == "openclip", "Incorrect embedding type!"
    assert result[3] == 512, "Incorrect vector dimensions!"

    print("Database result:", result)
    print("SUCCESS: OpenCLIP embedding saved to PostgreSQL!")

finally:
    connection.close()
