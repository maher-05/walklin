
import math
import re

from database.database_operations import get_connection


def search_multimedia_frames(
    query_embedding,
    query_text,
    limit=3,
    session_id=None,
    start_time=None,
    end_time=None
):
    # Validate input
    if len(query_embedding) != 512:
        raise ValueError("Embedding must contain 512 values.")

    if not isinstance(query_text, str) or not query_text.strip():
        raise ValueError("Query text cannot be empty.")

    if type(limit) is not int or limit < 1:
        raise ValueError("Limit must be a positive integer.")

    if start_time is not None and end_time is not None:
        if start_time > end_time:
            raise ValueError("Invalid time range.")

    if any(
        not isinstance(value, (int, float))
        or not math.isfinite(value)
        for value in query_embedding
    ):
        raise ValueError("Embedding contains invalid values.")

    # Convert embedding to pgvector format
    embedding_string = "[" + ",".join(
        str(value) for value in query_embedding
    ) + "]"

    # Extract query words for OCR and YOLO matching
    words = set(re.findall(r"\w+", query_text.lower()))

    connection = get_connection()

    try:
        with connection.cursor() as cursor:
            cursor.execute("""
                SELECT
                    f.frame_id,
                    f.session_id,
                    f.image_path,
                    f.captured_at,
                    1 - (e.embedding <=> %s::vector)
                        AS semantic_similarity,
                    o.recognized_text,
                    obj.label
                FROM frames f
                LEFT JOIN frame_embeddings e
                    ON e.frame_id = f.frame_id
                    AND e.embedding_type = 'openclip'
                LEFT JOIN frame_ocr o
                    ON o.frame_id = f.frame_id
                LEFT JOIN frame_objects obj
                    ON obj.frame_id = f.frame_id
                WHERE (%s::text IS NULL OR f.session_id = %s)
                  AND (%s::timestamptz IS NULL
                       OR f.captured_at >= %s)
                  AND (%s::timestamptz IS NULL
                       OR f.captured_at <= %s)
                  AND (
                      e.embedding IS NOT NULL
                      OR o.ocr_id IS NOT NULL
                      OR obj.object_id IS NOT NULL
                  )
            """, (
                embedding_string,
                session_id,
                session_id,
                start_time,
                start_time,
                end_time,
                end_time
            ))

            rows = cursor.fetchall()

        # Group all evidence by frame
        frames = {}

        for row in rows:
            frame_id = row[0]

            if frame_id not in frames:
                frames[frame_id] = {
                    "frame_id": frame_id,
                    "session_id": row[1],
                    "image_path": row[2],
                    "captured_at": row[3],
                    "semantic_similarity": row[4],
                    "ocr_texts": set(),
                    "object_labels": set()
                }

            if row[5]:
                frames[frame_id]["ocr_texts"].add(row[5])

            if row[6]:
                frames[frame_id]["object_labels"].add(row[6])

        # Calculate combined scores
        results = []

        for frame in frames.values():

            similarity = frame["semantic_similarity"]

            semantic_score = (
                max(0.0, min(1.0, similarity))
                if similarity is not None
                else 0.0
            )

            ocr_words = set()
            for text in frame["ocr_texts"]:
                ocr_words.update(
                    re.findall(r"\w+", text.lower())
                )

            object_words = set()
            for label in frame["object_labels"]:
                object_words.update(
                    re.findall(r"\w+", label.lower())
                )

            ocr_score = int(bool(words & ocr_words))
            object_score = int(bool(words & object_words))

            combined_score = (
                0.6 * semantic_score
                + 0.2 * ocr_score
                + 0.2 * object_score
            )

            frame["ocr_texts"] = sorted(frame["ocr_texts"])
            frame["object_labels"] = sorted(
                frame["object_labels"]
            )

            frame["ocr_match"] = bool(ocr_score)
            frame["object_match"] = bool(object_score)
            frame["combined_score"] = combined_score

            results.append(frame)

        results.sort(
            key=lambda frame: frame["combined_score"],
            reverse=True
        )

        return results[:limit]

    finally:
        connection.close()
