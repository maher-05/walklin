import os
from pathlib import Path
import re

from datetime import datetime, timedelta, timezone

from .connection import get_connection

RETENTION_HOURS = 24


def preview_expired_frames():
    """
    Preview frames older than 24 hours.
    This function does NOT delete anything.
    """

    cutoff = datetime.now(timezone.utc) - timedelta(
        hours=RETENTION_HOURS
    )

    connection = get_connection()

    try:
        with connection.cursor() as cursor:
            cursor.execute("""
                SELECT
                    frame_id,
                    session_id,
                    image_path,
                    captured_at
                FROM frames
                WHERE captured_at IS NOT NULL
                  AND captured_at < %s
                ORDER BY captured_at
            """, (cutoff,))

            rows = cursor.fetchall()

        return [
            {
                "frame_id": row[0],
                "session_id": row[1],
                "image_path": row[2],
                "captured_at": row[3],
            }
            for row in rows
        ]

    finally:
        connection.close()


def count_image_references(image_path):
    """
    Count how many database frames reference an image.
    Treat Windows and Unix path separators equally.
    This function does NOT delete anything.
    """

    normalized_path = image_path.replace("\\", "/")

    connection = get_connection()

    try:
        with connection.cursor() as cursor:
            cursor.execute("""
                SELECT COUNT(*)
                FROM frames
                WHERE REPLACE(image_path, CHR(92), '/') = %s
            """, (normalized_path,))

            return cursor.fetchone()[0]

    finally:
        connection.close()



def get_safe_frame_path(image_path):
    """
    Validate an image path inside Walklin's frame storage.

    This function does not delete or modify files.
    """

    if not isinstance(image_path, str):
        return None

    normalized = image_path.replace("\\", "/")

    # Accept only relative JPG paths.
    if not re.fullmatch(
        r"storage/frames/[A-Za-z0-9_-]+\.jpg",
        normalized,
        flags=re.IGNORECASE
    ):
        return None

    project_root = Path(__file__).resolve().parents[2]

    storage_root = (
        project_root / "multimedia" / "storage" / "frames"
    ).resolve()

    candidate = (
        project_root / "multimedia" / normalized
    )

    # Reject symbolic links.
    if candidate.is_symlink():
        return None

    resolved_candidate = candidate.resolve()

    # Prevent access outside the managed storage folder.
    if not resolved_candidate.is_relative_to(storage_root):
        return None

    return resolved_candidate



def preview_file_cleanup():
    """
    Preview image cleanup eligibility.
    Does not delete database records or files.
    """

    expired_frames = preview_expired_frames()
    expired_ids = {frame["frame_id"] for frame in expired_frames}

    connection = get_connection()

    try:
        with connection.cursor() as cursor:
            cursor.execute("""
                SELECT frame_id, image_path
                FROM frames
            """)
            all_frames = cursor.fetchall()
    finally:
        connection.close()

    # Map normalized paths to their referencing frame IDs
    references = {}

    for frame_id, image_path in all_frames:
        normalized = image_path.replace("\\", "/")
        references.setdefault(normalized, set()).add(frame_id)

    # Process each image path once
    checked_paths = set()

    for frame in expired_frames:
        image_path = frame["image_path"]
        normalized = image_path.replace("\\", "/")

        if normalized in checked_paths:
            continue

        checked_paths.add(normalized)

        safe_path = get_safe_frame_path(image_path)
        referencing_ids = references.get(normalized, set())

        if safe_path is None:
            status = "BLOCKED: outside managed storage"
        elif not referencing_ids.issubset(expired_ids):
            status = "PROTECTED: referenced by retained frames"
        else:
            status = "CANDIDATE: requires further verification"

        print(
            f"{status} | "
            f"Frames: {sorted(referencing_ids)} | "
            f"Path: {normalized}"
        )


def preview_file_existence():
    """
    Check whether expired frame image files exist.
    Does not delete or modify anything.
    """

    expired_frames = preview_expired_frames()
    checked_paths = set()

    for frame in expired_frames:
        image_path = frame["image_path"]
        normalized = image_path.replace("\\", "/")

        if normalized in checked_paths:
            continue

        checked_paths.add(normalized)

        safe_path = get_safe_frame_path(image_path)

        if safe_path is None:
            status = "BLOCKED"
        elif safe_path.is_file():
            status = "EXISTS"
        else:
            status = "MISSING"

        print(f"{status} | {normalized}")

def require_test_database():
    """
    Allow cleanup experiments only on the isolated test database.
    """

    database_name = os.environ.get("DB_NAME")

    if database_name != "walklin_retention_test":
        raise RuntimeError(
            "Cleanup test blocked! "
            "Database must be walklin_retention_test."
        )

    connection = get_connection()

    try:
        with connection.cursor() as cursor:
            cursor.execute("SELECT current_database()")
            actual_database = cursor.fetchone()[0]

        if actual_database != "walklin_retention_test":
            raise RuntimeError(
                "Cleanup test blocked! "
                f"Connected to unexpected database: {actual_database}"
            )

    finally:
        connection.close()

    print("Safety check passed: connected to walklin_retention_test.")

def preview_test_cleanup():
    require_test_database()

    expired_frames = preview_expired_frames()

    print("\n=== ISOLATED CLEANUP PREVIEW ===")

    for frame in expired_frames:
        frame_id = frame["frame_id"]
        image_path = frame["image_path"]

        safe_path = get_test_frame_path(image_path)

        if safe_path is None:
            print(f"BLOCKED: Frame {frame_id} has an unsafe path.")
            continue

        references = count_image_references(image_path)

        if references > 1:
            print(f"PROTECTED: Frame {frame_id} shares its image.")
            continue

        print(f"EXPIRED FRAME: {frame_id}")
        print(f"TEST IMAGE: {safe_path}")
        print(f"FILE EXISTS: {safe_path.is_file()}")

    print("\nPreview finished. Nothing was deleted.")


def get_test_frame_path(image_path):
    if not isinstance(image_path, str):
        return None

    normalized = image_path.replace("\\", "/")

    if not re.fullmatch(
       r"storage/frames/retention_(old|recent|unknown|shared|cleanup)\.jpg",
        normalized,
        flags=re.IGNORECASE
    ):
        return None

    project_root = Path(__file__).resolve().parents[2]

    test_folder = (
        project_root / "multimedia" / "tests" / "retention_test_files"
    ).resolve()

    filename = Path(normalized).name
    candidate = (test_folder / filename).resolve()

    if not candidate.is_relative_to(test_folder):
        return None

    return candidate


def delete_expired_test_records():
    """
    Delete expired records from the isolated test database.
    Does not delete JPEG files.
    """

    require_test_database()

    connection = get_connection()

    try:
        with connection.cursor() as cursor:
            # Verify the actual database on this connection.
            cursor.execute("SELECT current_database()")

            if cursor.fetchone()[0] != "walklin_retention_test":
                raise RuntimeError("Unexpected database. Cleanup blocked.")

            # Lock the test rows while checking expiration.
            cursor.execute("""
                SELECT frame_id, image_path
                FROM frames
                WHERE captured_at IS NOT NULL
                  AND captured_at < NOW() - INTERVAL '24 hours'
                FOR UPDATE
            """)

            expired_frames = cursor.fetchall()

            # Restrict this experiment to our artificial test frames.
            allowed_paths = {
    "storage/frames/retention_old.jpg",
    "storage/frames/retention_recent.jpg",
    "storage/frames/retention_unknown.jpg",
    "storage/frames/retention_shared.jpg"
}
            for frame_id, image_path in expired_frames:
                if image_path.replace("\\", "/") not in allowed_paths:
                    raise RuntimeError(
                        f"Unexpected frame {frame_id}. Cleanup blocked."
                    )

            # Delete only rows that are still expired.
            for frame_id, image_path in expired_frames:
                cursor.execute("""
                    DELETE FROM frames
                    WHERE frame_id = %s
                      AND captured_at IS NOT NULL
                      AND captured_at < NOW() - INTERVAL '24 hours'
                    RETURNING frame_id
                """, (frame_id,))

                deleted = cursor.fetchone()

                if deleted:
                    print("Deleted test frame:", deleted[0], image_path)

        connection.commit()
        print("Test database cleanup committed successfully.")

    except Exception:
        connection.rollback()
        raise

    finally:
        connection.close()


def cleanup_test_frame_and_file():
    """
    Cleanup experiment for frame 6 only.
    Uses the isolated test database and test-image folder.
    """

    require_test_database()

    image_path = "storage/frames/retention_cleanup.jpg"
    safe_path = get_test_frame_path(image_path)

    if safe_path is None:
        raise RuntimeError("Unsafe test image path.")

    connection = get_connection()

    try:
        with connection.cursor() as cursor:
            cursor.execute("SELECT current_database()")

            if cursor.fetchone()[0] != "walklin_retention_test":
                raise RuntimeError("Wrong database. Cleanup blocked.")

            # Prevent concurrent test cleanup from changing references.
            cursor.execute("LOCK TABLE frames IN SHARE ROW EXCLUSIVE MODE")

            # Verify frame 6 is still expired.
            cursor.execute("""
                SELECT frame_id
                FROM frames
                WHERE frame_id = 6
                  AND image_path = %s
                  AND captured_at IS NOT NULL
                  AND captured_at < NOW() - INTERVAL '24 hours'
                FOR UPDATE
            """, (image_path,))

            if cursor.fetchone() is None:
                raise RuntimeError("Expected expired test frame not found.")

            # Delete the expired database record.
            cursor.execute("""
                DELETE FROM frames
                WHERE frame_id = 6
                RETURNING frame_id
            """)

            if cursor.fetchone() is None:
                raise RuntimeError("Database deletion failed.")

            # Check for remaining references.
            cursor.execute("""
                SELECT COUNT(*)
                FROM frames
                WHERE REPLACE(image_path, CHR(92), '/') = %s
            """, (image_path,))

            remaining = cursor.fetchone()[0]

            if remaining != 0:
                raise RuntimeError(
                    "Image is still referenced. Cleanup blocked."
                )

        connection.commit()
        print("Expired test database record deleted.")

    except Exception:
        connection.rollback()
        raise

    finally:
        connection.close()

    # Only remove the explicitly allowed artificial JPEG.
    if safe_path.is_file():
        safe_path.unlink()
        print("Expired test JPEG deleted:", safe_path)
    else:
        print("Test JPEG already missing.")

    print("Integrated cleanup test finished.")


def preview_general_cleanup():
    """
    Preview all expired frames in the isolated test database.
    No database records or image files are deleted.
    """

    require_test_database()

    connection = get_connection()

    try:
        with connection.cursor() as cursor:
            cursor.execute("SELECT current_database()")

            if cursor.fetchone()[0] != "walklin_retention_test":
                raise RuntimeError("Unexpected database.")

            cursor.execute("""
                SELECT frame_id, image_path, captured_at
                FROM frames
                WHERE captured_at IS NOT NULL
                  AND captured_at < NOW() - INTERVAL '24 hours'
                ORDER BY frame_id
            """)

            expired_frames = cursor.fetchall()

            print("Expired frames found:", len(expired_frames))

            for frame_id, image_path, captured_at in expired_frames:
                safe_path = get_test_frame_path(image_path)

                if safe_path is None:
                    print("BLOCKED unsafe path:", image_path)
                    continue

                cursor.execute("""
                    SELECT COUNT(*)
                    FROM frames
                    WHERE REPLACE(image_path, CHR(92), '/') = %s
                """, (image_path.replace("\\", "/"),))

                references = cursor.fetchone()[0]

                print(
                    "Frame:", frame_id,
                    "| References:", references,
                    "| File exists:", safe_path.is_file()
                )

    finally:
        connection.close()

    print("Preview finished. Nothing deleted.")


def cleanup_expired_test_frames():
    """
    Delete expired frame records from the isolated test database.
    Does not delete JPEG files.
    """

    require_test_database()
    connection = get_connection()

    try:
        with connection.cursor() as cursor:
            cursor.execute("SELECT current_database()")

            if cursor.fetchone()[0] != "walklin_retention_test":
                raise RuntimeError("Wrong database. Cleanup blocked.")

            # Lock the table to prevent concurrent changes
            # to frame references during this transaction.
            cursor.execute(
                "LOCK TABLE frames IN SHARE ROW EXCLUSIVE MODE"
            )

            cursor.execute("""
                SELECT frame_id, image_path
                FROM frames
                WHERE captured_at IS NOT NULL
                  AND captured_at < NOW() - INTERVAL '24 hours'
                ORDER BY frame_id
                FOR UPDATE
            """)

            expired_frames = cursor.fetchall()

            # Validate every path before deleting anything.
            for frame_id, image_path in expired_frames:
                if get_test_frame_path(image_path) is None:
                    raise RuntimeError(
                        f"Unsafe image path for frame {frame_id}"
                    )

            # Delete expired records.
            for frame_id, image_path in expired_frames:
                cursor.execute("""
                    DELETE FROM frames
                    WHERE frame_id = %s
                      AND captured_at IS NOT NULL
                      AND captured_at < NOW() - INTERVAL '24 hours'
                    RETURNING frame_id
                """, (frame_id,))

                deleted = cursor.fetchone()

                if deleted:
                    print("Deleted expired test frame:", deleted[0])

        connection.commit()
        print("Test database cleanup committed successfully.")

    except Exception:
        connection.rollback()
        raise

    finally:
        connection.close()


def cleanup_expired_test_frames_and_files():
    """
    Clean expired records and matching test JPEG files.
    Runs only on the isolated retention test database.
    """

    require_test_database()
    connection = get_connection()
    

    try:
        with connection.cursor() as cursor:
            cursor.execute("SELECT current_database()")

            if cursor.fetchone()[0] != "walklin_retention_test":
                raise RuntimeError("Wrong database. Cleanup blocked.")

            # Prevent concurrent changes to frame references.
            cursor.execute(
                "LOCK TABLE frames IN SHARE ROW EXCLUSIVE MODE"
            )

            cursor.execute("""
                SELECT frame_id, image_path
                FROM frames
                WHERE captured_at IS NOT NULL
                  AND captured_at < NOW() - INTERVAL '24 hours'
                ORDER BY frame_id
                FOR UPDATE
            """)

            expired_frames = cursor.fetchall()

            # Validate every path before changing the database.
            for frame_id, image_path in expired_frames:
                if get_test_frame_path(image_path) is None:
                    raise RuntimeError(
                        f"Unsafe image path for frame {frame_id}"
                    )

            # Delete expired database records.
            for frame_id, image_path in expired_frames:
                cursor.execute(
                    "DELETE FROM frames WHERE frame_id = %s",
                    (frame_id,)
                )
                print("Deleted expired test frame:", frame_id)

            # Only remove files with no remaining DB references.
            
            # Only queue files with no remaining DB references.
            for image_path in set(
                image_path for _, image_path in expired_frames
            ):
                cursor.execute("""
                    SELECT COUNT(*)
                    FROM frames
                    WHERE REPLACE(image_path, CHR(92), '/') = %s
                """, (image_path.replace("\\", "/"),))

                references = cursor.fetchone()[0]

                if references == 0:
                    queue_test_image_deletion(cursor, image_path)
                else:
                    print("Preserved shared image:", image_path)

        connection.commit()
        print("Database cleanup committed.")

    except Exception:
        connection.rollback()
        raise

    finally:
        connection.close()

    print("Generalized test cleanup finished.")



def queue_test_image_deletion(cursor, image_path):
    """
    Queue a test image for deletion using the current
    database transaction.
    """

    safe_path = get_test_frame_path(image_path)

    if safe_path is None:
        raise RuntimeError(
            f"Unsafe image path. Cannot queue: {image_path}"
        )

    cursor.execute("""
        INSERT INTO retention_file_deletions (image_path)
        VALUES (%s)
        ON CONFLICT (image_path) DO NOTHING
    """, (image_path.replace("\\", "/"),))

    print("Queued test image for deletion:", safe_path.name)



def process_test_deletion_queue():
    """
    Retry pending JPEG deletions in the isolated test environment.
    """

    require_test_database()

    connection = get_connection()

    try:
        with connection.cursor() as cursor:
            cursor.execute("SELECT current_database()")

            if cursor.fetchone()[0] != "walklin_retention_test":
                raise RuntimeError("Wrong database. Cleanup blocked.")

            # Prevent concurrent frame reference changes.
            cursor.execute(
                "LOCK TABLE frames IN SHARE ROW EXCLUSIVE MODE"
            )

            cursor.execute("""
                SELECT deletion_id, image_path
                FROM retention_file_deletions
                ORDER BY deletion_id
                FOR UPDATE
            """)

            pending_files = cursor.fetchall()

            print("Pending image deletions:", len(pending_files))

            for deletion_id, image_path in pending_files:

                safe_path = get_test_frame_path(image_path)

                if safe_path is None:
                    print("Blocked unsafe path:", image_path)
                    continue

                # Never delete a file still referenced by a frame.
                cursor.execute("""
                    SELECT COUNT(*)
                    FROM frames
                    WHERE REPLACE(image_path, CHR(92), '/') = %s
                """, (image_path.replace("\\", "/"),))

                references = cursor.fetchone()[0]

                if references > 0:
                    print("Preserved referenced image:", image_path)
                    continue

                try:
                    if safe_path.is_file():
                        safe_path.unlink()
                        print("Deleted test image:", safe_path.name)
                    elif safe_path.exists():
                        print("Blocked non-file path:", safe_path.name)
                        continue
                    else:
                        print("Image already missing:", safe_path.name)

                    # Remove successfully processed queue entry.
                    cursor.execute("""
                        DELETE FROM retention_file_deletions
                        WHERE deletion_id = %s
                    """, (deletion_id,))

                except OSError as error:
                    print("File deletion failed:", error)
                    print("Keeping queue entry for retry.")

        connection.commit()
        print("Deletion queue processing finished.")

    except Exception:
        connection.rollback()
        raise

    finally:
        connection.close()

def preview_production_cleanup():
    """
    Read-only preview of expired frames in the real Walklin database.
    Does not delete records or image files.
    """

    connection = get_connection()

    try:
        with connection.cursor() as cursor:

            cursor.execute("SELECT current_database()")
            database_name = cursor.fetchone()[0]

            if database_name != "walklin":
                raise RuntimeError(
                    "Production preview blocked. "
                    "Connected database: " + database_name
                )

            cursor.execute("""
                SELECT frame_id, image_path, captured_at
                FROM frames
                WHERE captured_at IS NOT NULL
                  AND captured_at < NOW() - INTERVAL '24 hours'
                ORDER BY frame_id
            """)

            expired_frames = cursor.fetchall()

            print("PRODUCTION CLEANUP PREVIEW")
            print("Expired frames:", len(expired_frames))

            for frame_id, image_path, captured_at in expired_frames:

                safe_path = get_safe_frame_path(image_path)

                if safe_path is None:
                    print(
                        "Frame:", frame_id,
                        "| BLOCKED unsafe path:", image_path
                    )
                    continue

                cursor.execute("""
                    SELECT COUNT(*)
                    FROM frames
                    WHERE REPLACE(image_path, CHR(92), '/') = %s
                """, (image_path.replace("\\", "/"),))

                references = cursor.fetchone()[0]

                print(
                    "Frame:", frame_id,
                    "| References:", references,
                    "| File exists:", safe_path.is_file()
                )

            print("Preview finished. Nothing deleted.")

    finally:
        connection.close()

def dry_run_production_cleanup():
    """
    Read-only preview of production cleanup.
    """

    connection = get_connection()

    try:
        with connection.cursor() as cursor:

            cursor.execute("SET TRANSACTION READ ONLY")

            cursor.execute("SELECT current_database()")
            database_name = cursor.fetchone()[0]

            if database_name != "walklin":
                raise RuntimeError(
                    "Production dry run blocked. "
                    "Connected database: " + database_name
                )

            cursor.execute("""
                SELECT
                    REPLACE(image_path, CHR(92), '/') AS normalized_path,
                    COUNT(*) FILTER (
                        WHERE captured_at IS NOT NULL
                          AND captured_at < NOW() - INTERVAL '24 hours'
                    ) AS expired_count,
                    COUNT(*) FILTER (
                        WHERE captured_at IS NULL
                           OR captured_at >= NOW() - INTERVAL '24 hours'
                    ) AS protected_count
                FROM frames
                GROUP BY REPLACE(image_path, CHR(92), '/')
                ORDER BY normalized_path
            """)

            results = cursor.fetchall()

            expired_total = 0
            eligible_images = 0

            print("\nPRODUCTION DRY RUN")
            print("------------------")

            for image_path, expired, protected in results:

                expired_total += expired

                if expired == 0:
                    continue

                safe_path = get_safe_frame_path(image_path)

                if safe_path is None:
                    print("BLOCKED unsafe path:", image_path)
                    continue

                if protected > 0:
                    print(
                        "KEEP image:", image_path,
                        "| Expired:", expired,
                        "| Protected:", protected
                    )
                else:
                    eligible_images += 1

                    print(
                        "ELIGIBLE image:", image_path,
                        "| Expired:", expired,
                        "| File exists:", safe_path.is_file()
                    )

            print("\nSUMMARY")
            print("Expired frame records:", expired_total)
            print("Potentially unreferenced images:", eligible_images)
            print("Nothing deleted.")

    finally:
        connection.close()
