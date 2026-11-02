
from connection import get_connection


def create_session(session_id):

    connection = get_connection()
    cursor = connection.cursor()

    cursor.execute(
        """
        INSERT INTO sessions (session_id)
        VALUES (%s)
        ON CONFLICT (session_id) DO NOTHING
        """,
        (session_id,)
    )

    connection.commit()

    cursor.close()
    connection.close()

    print("Session saved successfully!")


def save_frame(
    session_id,
    image_path,
    captured_at,
    image_width,
    image_height,
    blur_score,
    is_good
):

    connection = get_connection()
    cursor = connection.cursor()

    cursor.execute(
        """
        INSERT INTO frames (
            session_id,
            image_path,
            captured_at,
            image_width,
            image_height,
            blur_score,
            is_good
        )
        VALUES (%s, %s, %s, %s, %s, %s, %s)
        RETURNING frame_id
        """,
        (
            session_id,
            image_path,
            captured_at,
            image_width,
            image_height,
            blur_score,
            is_good
        )
    )

    frame_id = cursor.fetchone()[0]

    connection.commit()

    cursor.close()
    connection.close()

    print("Frame saved successfully!")

    return frame_id


def save_object(frame_id, label, confidence, bbox):

    connection = get_connection()
    cursor = connection.cursor()

    cursor.execute(
        """
        INSERT INTO frame_objects (
            frame_id,
            label,
            confidence,
            bbox_x1,
            bbox_y1,
            bbox_x2,
            bbox_y2
        )
        VALUES (%s, %s, %s, %s, %s, %s, %s)
        """,
        (
            frame_id,
            label,
            confidence,
            bbox[0],
            bbox[1],
            bbox[2],
            bbox[3]
        )
    )

    connection.commit()

    cursor.close()
    connection.close()

    print("Object saved successfully!")


def save_ocr(frame_id, recognized_text, confidence, bbox):

    connection = get_connection()
    cursor = connection.cursor()

    cursor.execute(
        """
        INSERT INTO frame_ocr (
            frame_id,
            recognized_text,
            confidence,
            bbox_x1,
            bbox_y1,
            bbox_x2,
            bbox_y2
        )
        VALUES (%s, %s, %s, %s, %s, %s, %s)
        """,
        (
            frame_id,
            recognized_text,
            confidence,
            bbox[0],
            bbox[1],
            bbox[2],
            bbox[3]
        )
    )

    connection.commit()

    cursor.close()
    connection.close()

    print("OCR text saved successfully!")
