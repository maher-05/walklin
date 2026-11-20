WALKLIN — Stage 8 safety patch (prepared from the user's multimedia.zip)

CHANGED/NEW FILES:
  multimedia/storage/frame_storage.py         (shared lock around JPEG + DB insert)
  multimedia/database/database_operations.py (shared lock on frame insert transactions)
  multimedia/database/retention_lock.py       (new shared advisory lock utility)
  multimedia/database/production_retention.py (new dry-run-first worker)
  multimedia/database/migrations/005_retention_file_deletions.sql
  multimedia/tests/test_retention_stage8_safety.py (offline consolidated checks)
  multimedia/requirements.txt                 (adds python-dotenv)

NOT INCLUDED: .env, saved camera JPEGs, your test JPEGs, database contents,
retention_cleanup.py or its backup. We did not alter them.

HOW TO INSTALL:
  1. Back up your current Walklin project (or commit your work).
  2. Extract the patch ZIP INTO THE WALKLIN PROJECT ROOT, preserving its
     multimedia/ subfolder and allowing the listed files to be replaced.
  3. From the project root with your activated .venv, run:
       python -m unittest discover -s multimedia/tests -p test_retention_stage8_safety.py -v
  4. Production READ-ONLY preview:
       $env:PYTHONPATH="multimedia"
       python -m database.production_retention
     The module loads multimedia/.env itself. It checks current_database().

IMPORTANT:
  - Production database deletion is DISABLED by default. Only the explicit
    --execute mode PLUS an exact confirmation PLUS an environment opt-in
    permits it. DO NOT ENABLE BEFORE FINAL INTEGRATION/CONCURRENCY TESTING.
  - The 4 bundled tests are offline unit tests, NOT a live database integration
    or crash/fault-injection certification.
  - Existing image writers and new writers MUST obey the advisory lock protocol.
    External/uncoordinated writers can break the lock guarantees.
  - Preview and execution refuse paths outside multimedia/storage/frames,
    but real deletion must not be deployed against attacker-writable storage.
  - Unsafe expired image paths are SKIPPED and preserved for manual review.
  - New frame inserts use cooperative advisory locks. The outer store_frame
    lock covers the interval BEFORE its database insertion commits.
  - The database queue migration is included for repeatable deployment.
  - Automatic scheduling is NOT included or enabled yet. This is intentional.
  - These changes do not delete any actual frames or files upon installation.

CAVEAT:
  Other code may write frames, including scripts running older versions of
  Walklin. All running processes must be upgraded/paused before deployment.
  Do not run --execute without a database backup, live integration tests and
  reviewing storage filesystem permissions and symlink/hardlink policy.
