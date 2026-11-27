"""Walklin 24-hour production retention.

Default CLI mode is READ ONLY. Real deletion requires ALL three gates:
--execute, --confirm DELETE_EXPIRED_WALKLIN_FRAMES, and the environment
variable WALKLIN_ENABLE_PRODUCTION_CLEANUP=YES.

All image-writing/database-insertion processes must follow retention_lock.py.
Do not enable with uncoordinated external writers or untrusted storage users.
"""
import argparse
import os

from .connection import get_connection
from .retention_cleanup import get_safe_frame_path
from .retention_lock import RETENTION_LOCK_KEY

EXPECTED_DB = "walklin"
CONFIRMATION = "DELETE_EXPIRED_WALKLIN_FRAMES"
EXPIRY = "captured_at IS NOT NULL AND captured_at < NOW() - INTERVAL '24 hours'"


def normalized(path):
    return path.replace("\\", "/")


def assert_production(cursor):
    cursor.execute("SELECT current_database()")
    actual = cursor.fetchone()[0]
    if actual != EXPECTED_DB:
        raise RuntimeError(f"Expected database {EXPECTED_DB!r}, got {actual!r}")


def safe_image(path):
    """Refuse strange paths, symlinks, or paths outside managed storage."""
    result = get_safe_frame_path(path)
    if result is None or result.is_symlink():
        return None
    return result


def preview():
    """Read-only production report. Counts are a snapshot, not deletion approval."""
    connection = get_connection()
    try:
        with connection.cursor() as cursor:
            cursor.execute("SET TRANSACTION READ ONLY")
            assert_production(cursor)
            cursor.execute(f"""
                SELECT image_path,
                       COUNT(*) FILTER (WHERE {EXPIRY}) AS expired,
                       COUNT(*) FILTER (WHERE NOT ({EXPIRY})) AS protected
                FROM frames
                GROUP BY image_path
                ORDER BY image_path
            """)
            rows = cursor.fetchall()
            # Counting with normalized, case-folded paths avoids missing
            # references across slash and case differences on Windows.
            grouped = {}
            for path, expired, protected in rows:
                key = normalized(path).casefold()
                rec = grouped.setdefault(key, [path, 0, 0])
                rec[1] += expired
                rec[2] += protected
            total = eligible = blocked = kept = 0
            for path, expired, protected in grouped.values():
                if not expired:
                    continue
                total += expired
                dest = safe_image(path)
                if dest is None:
                    blocked += expired
                    print(f"BLOCKED path: {path} ({expired} expired frames)")
                elif protected:
                    kept += 1
                    print(f"KEEP shared: {path} ({protected} protected references)")
                else:
                    eligible += 1
                    print(f"CANDIDATE: {path} (exists={dest.is_file()})")
            print(f"SUMMARY expired={total} candidate_paths={eligible} "
                  f"blocked_frames={blocked} protected_paths={kept}")
            print("READ-ONLY PREVIEW. No changes made.")
    finally:
        connection.close()


def execute(*, confirm):
    """Destructive operation: intentionally disabled unless explicitly gated."""
    if confirm != CONFIRMATION or os.environ.get("WALKLIN_ENABLE_PRODUCTION_CLEANUP") != "YES":
        raise RuntimeError("Production deletion disabled. Both confirmation and environment gate required.")

    # Phase 1: delete only valid expired rows; enqueue newly unreferenced paths
    # in the SAME transaction as row deletion.
    connection = get_connection()
    try:
        with connection.cursor() as cursor:
            cursor.execute("SET LOCAL lock_timeout = '5s'")
            assert_production(cursor)
            cursor.execute("SELECT pg_advisory_xact_lock(%s)", (RETENTION_LOCK_KEY,))
            cursor.execute("LOCK TABLE frames IN SHARE ROW EXCLUSIVE MODE")
            cursor.execute(f"""
                SELECT frame_id, image_path FROM frames
                WHERE {EXPIRY}
                ORDER BY frame_id FOR UPDATE
            """)
            expired = cursor.fetchall()
            paths = {}
            skipped = 0
            for frame_id, image_path in expired:
                validated = safe_image(image_path)
                if validated is None:
                    skipped += 1
                    print(f"SKIP unsafe path for frame {frame_id}: {image_path}")
                    continue
                key = normalized(image_path).casefold()
                paths.setdefault(key, normalized(image_path))
                cursor.execute(f"DELETE FROM frames WHERE frame_id = %s AND {EXPIRY}", (frame_id,))
            for key, path in paths.items():
                cursor.execute("""
                    SELECT COUNT(*) FROM frames
                    WHERE LOWER(REPLACE(image_path, CHR(92), '/')) = %s
                """, (key,))
                if cursor.fetchone()[0] == 0:
                    cursor.execute("""
                        INSERT INTO retention_file_deletions (image_path)
                        VALUES (%s) ON CONFLICT (image_path) DO NOTHING
                    """, (path,))
                else:
                    print("KEEP referenced image:", path)
        connection.commit()
        print(f"Frame cleanup committed. Unsafe rows preserved: {skipped}")
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()

    # Phase 2: process queued paths under the same exclusive lock, and
    # recheck references immediately before unlinking. Failed file deletion
    # retains the queue row and can be retried safely.
    connection = get_connection()
    try:
        with connection.cursor() as cursor:
            cursor.execute("SET LOCAL lock_timeout = '5s'")
            assert_production(cursor)
            cursor.execute("SELECT pg_advisory_xact_lock(%s)", (RETENTION_LOCK_KEY,))
            cursor.execute("LOCK TABLE frames IN SHARE ROW EXCLUSIVE MODE")
            cursor.execute("""
                SELECT deletion_id, image_path FROM retention_file_deletions
                ORDER BY deletion_id FOR UPDATE
            """)
            for deletion_id, image_path in cursor.fetchall():
                dest = safe_image(image_path)
                if dest is None:
                    print("SKIP unsafe queued path:", image_path)
                    continue
                cursor.execute("""
                    SELECT COUNT(*) FROM frames
                    WHERE LOWER(REPLACE(image_path, CHR(92), '/')) = %s
                """, (normalized(image_path).casefold(),))
                if cursor.fetchone()[0]:
                    # A referenced file must not remain queued for deletion.
                    cursor.execute("DELETE FROM retention_file_deletions WHERE deletion_id = %s", (deletion_id,))
                    print("CANCEL referenced path:", image_path)
                    continue
                try:
                    # Recheck path immediately before unlink. Filesystem-level
                    # adversarial races still require OS-level isolation.
                    if safe_image(image_path) is None:
                        print("SKIP changed/symlink path:", image_path)
                        continue
                    if dest.is_file():
                        dest.unlink()
                        print("Deleted expired image:", image_path)
                    elif dest.exists():
                        print("SKIP non-file:", image_path)
                        continue
                    else:
                        print("Already absent:", image_path)
                    cursor.execute("DELETE FROM retention_file_deletions WHERE deletion_id = %s", (deletion_id,))
                except OSError as exc:
                    print(f"Retry later: {image_path}: {exc}")
        connection.commit()
        print("Production cleanup cycle finished.")
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


def main():
    # Load local configuration when called from VS Code / PowerShell.
    from dotenv import load_dotenv
    from pathlib import Path
    load_dotenv(Path(__file__).resolve().parents[1] / ".env")
    parser = argparse.ArgumentParser(description="Walklin 24-hour retention (dry-run by default)")
    parser.add_argument("--execute", action="store_true", help="Request actual cleanup (requires extra gates)")
    parser.add_argument("--confirm", default="", help="Explicit destructive-operation confirmation")
    args = parser.parse_args()
    if args.execute:
        execute(confirm=args.confirm)
    else:
        preview()


if __name__ == "__main__":
    main()
