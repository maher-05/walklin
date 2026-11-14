
from .connection import get_connection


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

    connection = get_connection()

    try:
        with connection.cursor() as cursor:
            cursor.execute("""
                INSERT INTO frame_objects (
                    frame_id, label, confidence,
                    bbox_x1, bbox_y1, bbox_x2, bbox_y2
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s)
            """, (
                frame_id, label, confidence,
                bbox[0], bbox[1], bbox[2], bbox[3]
            ))

        connection.commit()
        print("Object saved successfully!")

    except Exception:
        connection.rollback()
        raise

    finally:
        connection.close()


def save_ocr(frame_id, recognized_text, confidence, bbox):

    connection = get_connection()

    try:
        with connection.cursor() as cursor:
            cursor.execute("""
                INSERT INTO frame_ocr (
                    frame_id, recognized_text, confidence,
                    bbox_x1, bbox_y1, bbox_x2, bbox_y2
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s)
            """, (
                frame_id, recognized_text, confidence,
                bbox[0], bbox[1], bbox[2], bbox[3]
            ))

        connection.commit()
        print("OCR text saved successfully!")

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
