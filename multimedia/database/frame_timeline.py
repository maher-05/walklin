"""Timeline of stored frames for one session (newest first), with evidence.

Used by the web dashboard's "Stored frames" timeline. Read-only.
"""
from database.connection import get_connection


def list_session_frames(session_id, limit=30):
    if not isinstance(session_id, str) or not session_id.strip():
        raise ValueError("Session ID cannot be empty.")
    if type(limit) is not int or not 1 <= limit <= 200:
        raise ValueError("Limit must be between 1 and 200.")

    connection = get_connection()
    try:
        with connection.cursor() as cursor:
            cursor.execute("""
                SELECT
                    f.frame_id,
                    f.session_id,
                    f.captured_at,
                    f.image_width,
                    f.image_height,
                    f.blur_score,
                    COALESCE(
                        (SELECT array_agg(DISTINCT o.recognized_text)
                         FROM frame_ocr o WHERE o.frame_id = f.frame_id),
                        ARRAY[]::text[]
                    ) AS ocr_texts,
                    COALESCE(
                        (SELECT array_agg(DISTINCT obj.label)
                         FROM frame_objects obj
                         WHERE obj.frame_id = f.frame_id AND obj.confidence >= 0.5),
                        ARRAY[]::text[]
                    ) AS object_labels
                FROM frames f
                WHERE f.session_id = %s
                ORDER BY f.captured_at DESC NULLS LAST, f.frame_id DESC
                LIMIT %s
            """, (session_id, limit))
            rows = cursor.fetchall()
    finally:
        connection.close()

    return [
        {
            "frame_id": row[0],
            "session_id": row[1],
            "captured_at": row[2],
            "width": row[3],
            "height": row[4],
            "blur_score": row[5],
            "ocr_texts": list(row[6] or []),
            "object_labels": list(row[7] or []),
        }
        for row in rows
    ]
