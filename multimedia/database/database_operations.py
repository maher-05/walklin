
import logging

from .connection import get_connection
from .retention_lock import RETENTION_LOCK_KEY

logger = logging.getLogger("walklin.multimedia")


def create_session(session_id):

    connection = get_connection()

    try:
        with connection.cursor() as cursor:
            cursor.execute("""
                INSERT INTO sessions (session_id)
                VALUES (%s)
                ON CONFLICT (session_id) DO NOTHING
            """, (session_id,))

        connection.commit()
        print("Session saved successfully!")

    except Exception:
        connection.rollback()
        raise

    finally:
        connection.close()


def save_frame(session_id, image_path, captured_at,
               image_width, image_height, blur_score, is_good):

    connection = get_connection()

    try:
        with connection.cursor() as cursor:
            # Coordinate with production retention cleanup.
            cursor.execute(
                "SELECT pg_advisory_xact_lock_shared(%s)",
                (RETENTION_LOCK_KEY,),
            )
            cursor.execute("""
                INSERT INTO frames (
                    session_id, image_path, captured_at,
                    image_width, image_height, blur_score, is_good
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s)
                RETURNING frame_id
            """, (
                session_id, image_path, captured_at,
                image_width, image_height, blur_score, is_good
            ))

            frame_id = cursor.fetchone()[0]

        connection.commit()
        print("Frame saved successfully!")
        return frame_id

    except Exception:
        connection.rollback()
        raise

    finally:
        connection.close()


def save_object(frame_id, label, confidence, bbox):

    # 1. Validate the label
    if not isinstance(label, str) or not label.strip():
        raise ValueError("Object label cannot be empty.")

    # 2. Validate confidence
    if (
        not isinstance(confidence, (int, float))
        or isinstance(confidence, bool)
        or not 0 <= confidence <= 1
    ):
        raise ValueError("Confidence must be between 0 and 1.")

    # 3. Validate bounding box
    if not isinstance(bbox, (list, tuple)) or len(bbox) != 4:
        raise ValueError("Bounding box must contain 4 coordinates.")

    if any(type(value) is not int for value in bbox):
        raise ValueError("Bounding box coordinates must be integers.")

    x1, y1, x2, y2 = bbox

    # 4. Get frame dimensions
    frame = get_frame(frame_id)

    if frame is None:
        raise ValueError("Frame does not exist.")

    width = frame["image_width"]
    height = frame["image_height"]

    if width is None or height is None:
        raise ValueError("Frame dimensions are missing.")

    # 5. Check coordinate boundaries
    if not (0 <= x1 < x2 <= width):
        raise ValueError("Invalid horizontal bounding-box coordinates.")

    if not (0 <= y1 < y2 <= height):
        raise ValueError("Invalid vertical bounding-box coordinates.")

    # 6. Insert detection or retrieve existing ID
    connection = get_connection()

    try:
        with connection.cursor() as cursor:
            cursor.execute("""
                INSERT INTO frame_objects (
                    frame_id, label, confidence,
                    bbox_x1, bbox_y1, bbox_x2, bbox_y2
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT ON CONSTRAINT unique_frame_object
                DO NOTHING
                RETURNING object_id
            """, (
                frame_id, label, confidence,
                x1, y1, x2, y2
            ))

            result = cursor.fetchone()

            if result is not None:
                object_id = result[0]
                print("New YOLO object saved!")

            else:
                cursor.execute("""
                    SELECT object_id
                    FROM frame_objects
                    WHERE frame_id = %s
                      AND label = %s
                      AND bbox_x1 = %s
                      AND bbox_y1 = %s
                      AND bbox_x2 = %s
                      AND bbox_y2 = %s
                """, (
                    frame_id, label,
                    x1, y1, x2, y2
                ))

                existing = cursor.fetchone()

                if existing is None:
                    raise RuntimeError(
                        "Existing YOLO detection could not be found."
                    )

                object_id = existing[0]
                print("Duplicate YOLO detection. Returning existing record.")

        connection.commit()
        return object_id

    except Exception:
        connection.rollback()
        raise

    finally:
        connection.close()


def save_ocr(frame_id, recognized_text, confidence=None, bbox=None):

    if not isinstance(recognized_text, str):
        raise ValueError("recognized_text must be a string.")

    if bbox is None:
        x1 = y1 = x2 = y2 = None
    else:
        if not isinstance(bbox, (list, tuple)) or len(bbox) != 4:
            raise ValueError("Bounding box must contain 4 coordinates.")

        x1, y1, x2, y2 = bbox

    connection = get_connection()

    try:
        with connection.cursor() as cursor:

            cursor.execute("""
                INSERT INTO frame_ocr (
                    frame_id, recognized_text, confidence,
                    bbox_x1, bbox_y1, bbox_x2, bbox_y2
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT ON CONSTRAINT unique_frame_ocr
                DO NOTHING
                RETURNING ocr_id
            """, (
                frame_id, recognized_text, confidence,
                x1, y1, x2, y2
            ))

            result = cursor.fetchone()

            if result is not None:
                ocr_id = result[0]
                print("New OCR record saved!")

            else:
                cursor.execute("""
                    SELECT ocr_id
                    FROM frame_ocr
                    WHERE frame_id = %s
                """, (frame_id,))

                existing = cursor.fetchone()

                if existing is None:
                    raise RuntimeError(
                        "Existing OCR record could not be found."
                    )

                ocr_id = existing[0]
                print("Duplicate OCR request. Returning existing record.")

        connection.commit()
        return ocr_id

    except Exception:
        connection.rollback()
        raise

    finally:
        connection.close()


def get_frame(frame_id):

    connection = get_connection()

    try:
        with connection.cursor() as cursor:
            cursor.execute("""
                SELECT
                    frame_id, session_id, image_path, captured_at,
                    image_width, image_height, blur_score, is_good
                FROM frames
                WHERE frame_id = %s
            """, (frame_id,))

            result = cursor.fetchone()

        if result is None:
            return None

        return {
            "frame_id": result[0],
            "session_id": result[1],
            "image_path": result[2],
            "captured_at": result[3],
            "image_width": result[4],
            "image_height": result[5],
            "blur_score": result[6],
            "is_good": result[7]
        }

    finally:
        connection.close()


def save_session_and_frame(session_id, image_path, captured_at,
                           image_width, image_height, blur_score, is_good):

    connection = get_connection()

    try:
        with connection.cursor() as cursor:
            # Coordinate with production retention cleanup.
            cursor.execute(
                "SELECT pg_advisory_xact_lock_shared(%s)",
                (RETENTION_LOCK_KEY,),
            )

            # Create session if it does not exist
            cursor.execute("""
                INSERT INTO sessions (session_id)
                VALUES (%s)
                ON CONFLICT (session_id) DO NOTHING
            """, (session_id,))

            # Insert frame, unless it already exists
            cursor.execute("""
                INSERT INTO frames (
                    session_id, image_path, captured_at,
                    image_width, image_height, blur_score, is_good
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT ON CONSTRAINT unique_session_capture
                DO NOTHING
                RETURNING frame_id
            """, (
                session_id, image_path, captured_at,
                image_width, image_height, blur_score, is_good
            ))

            result = cursor.fetchone()

            if result is not None:
                # New frame inserted
                frame_id = result[0]
                saved_path = image_path
                is_new = True

            else:
                # Duplicate frame: retrieve original information
                cursor.execute("""
                    SELECT frame_id, image_path
                    FROM frames
                    WHERE session_id = %s
                      AND captured_at = %s
                """, (session_id, captured_at))

                existing_frame = cursor.fetchone()

                if existing_frame is None:
                    raise RuntimeError(
                        "Existing frame could not be found."
                    )

                frame_id = existing_frame[0]
                saved_path = existing_frame[1]
                is_new = False

        connection.commit()

        return frame_id, saved_path, is_new

    except Exception:
        connection.rollback()
        raise

    finally:
        connection.close()

def save_embedding(frame_id, embedding):

    # 1. Validate embedding dimensions
    if len(embedding) != 512:
        raise ValueError("Embedding must contain 512 values.")

    # 2. Convert embedding to pgvector format
    embedding_string = "[" + ",".join(
        str(value) for value in embedding
    ) + "]"

    connection = get_connection()

    try:
        with connection.cursor() as cursor:

            # 3. Insert embedding if it does not exist
            cursor.execute("""
                INSERT INTO frame_embeddings (
                    frame_id,
                    embedding_type,
                    embedding
                )
                VALUES (%s, %s, %s::vector)
                ON CONFLICT ON CONSTRAINT unique_frame_embedding
                DO NOTHING
                RETURNING embedding_id
            """, (
                frame_id,
                "openclip",
                embedding_string
            ))

            result = cursor.fetchone()

            if result is not None:
                embedding_id = result[0]
                logger.debug("New OpenCLIP embedding saved for frame_id=%s", frame_id)

            else:
                # 4. Retrieve existing embedding ID
                cursor.execute("""
                    SELECT embedding_id
                    FROM frame_embeddings
                    WHERE frame_id = %s
                      AND embedding_type = %s
                """, (frame_id, "openclip"))

                existing = cursor.fetchone()

                if existing is None:
                    raise RuntimeError(
                        "Existing embedding could not be found."
                    )

                embedding_id = existing[0]
                print(
                    "Duplicate embedding request. "
                    "Returning existing record."
                )

        connection.commit()
        return embedding_id

    except Exception:
        connection.rollback()
        raise

    finally:
        connection.close()


def search_similar_frames(
    query_embedding,
    limit=3,
    session_id=None,
    start_time=None,
    end_time=None
):

    # Validate embedding dimensions
    if len(query_embedding) != 512:
        raise ValueError("Query embedding must contain 512 values.")

    # Validate result limit
    if type(limit) is not int or limit < 1:
        raise ValueError("Limit must be a positive integer.")

    # Validate time range
    if start_time is not None and end_time is not None:
        if start_time > end_time:
            raise ValueError("Start time cannot be after end time.")

    # Convert embedding to pgvector format
    embedding_string = "[" + ",".join(
        str(value) for value in query_embedding
    ) + "]"

    connection = get_connection()

    try:
        with connection.cursor() as cursor:
            cursor.execute("""
                SELECT
                    f.frame_id,
                    f.session_id,
                    f.image_path,
                    f.captured_at,
                    1 - (e.embedding <=> %s::vector) AS similarity
                FROM frame_embeddings e
                JOIN frames f ON f.frame_id = e.frame_id
                WHERE e.embedding_type = 'openclip'
                  AND e.embedding IS NOT NULL
                  AND (%s::text IS NULL OR f.session_id = %s)
                  AND (%s::timestamptz IS NULL OR f.captured_at >= %s)
                  AND (%s::timestamptz IS NULL OR f.captured_at <= %s)
                ORDER BY e.embedding <=> %s::vector
                LIMIT %s
            """, (
                embedding_string,
                session_id,
                session_id,
                start_time,
                start_time,
                end_time,
                end_time,
                embedding_string,
                limit
            ))

            rows = cursor.fetchall()

        return [
            {
                "frame_id": row[0],
                "session_id": row[1],
                "image_path": row[2],
                "captured_at": row[3],
                "similarity": row[4]
            }
            for row in rows
        ]

    finally:
        connection.close()
