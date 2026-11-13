# Multimedia integration adapter (Phase 3.4)

## Purpose

This is Maher's optional Application Backend boundary for the future Zeinab
multimedia package. It is **disabled by default** and currently supports only
an in-memory mock repository. It creates no database records and writes no
image files.

```text
WebRTC video frame
  -> existing StreamManager sample (BGR, <= 640x480, max once/second)
  -> optional non-blocking submission
  -> bounded coordinator queue
  -> background worker / synchronous repository adapter
  -> mock StoredFrame metadata
```

The existing sample deque, WebRTC relay, viewer behavior, and public REST API
are unchanged. `consume_video()` never awaits evaluation or persistence.

## Models and protocol

`FrameCandidate` contains a nonempty application session ID, UTC capture time,
an independent HxWx3 `uint8` NumPy BGR image, and a deterministic candidate
key. `FrameEvaluation` holds the candidate, processed BGR image, blur score,
acceptance decision, and a rejection reason when rejected. `StoredFrame` holds
opaque frame metadata, a safe relative media key, dimensions, and quality data.

The synchronous repository protocol is intentionally compatible with Zeinab's
current OpenCV/DB helpers:

```python
evaluate_frame(candidate) -> FrameEvaluation
store_frame(evaluation) -> StoredFrame
get_frame(frame_id) -> RetrievedFrame
```

The coordinator invokes those blocking calls with `asyncio.to_thread`; Zeinab
does not need to make her package async.

## Queue and lifecycle

The default capacity is 16 candidates and the default worker count is one. A
full queue drops the newest candidate deterministically and increments internal
statistics. Samples already have a bounded rate, but this second bound prevents
slow multimedia work from consuming unbounded memory.

On session end, queued candidates for that session are skipped. Storage commits
are serialized with session closure: after `end_session()` returns, no new
repository storage operation can start for that session. A synchronous storage
operation that began first is allowed to finish before closure returns.

On application shutdown, queued candidates are discarded and worker tasks are
cancelled. `asyncio.to_thread()` cancellation **does not stop** an already
running synchronous Python thread, so that operation can finish after shutdown
returns. The shutdown flag prevents completed evaluations from starting new
storage operations. No frame is ever reassigned to another session. The
coordinator tracks received, accepted, rejected, stored, failed, dropped,
cancelled, duplicate, and queue-size counts internally. `cancelled` means the
worker task was cancelled while a synchronous operation may still be running.

`source_id` is not required in V1 because Walklin currently permits one active
publisher per session.

## Mock versus real persistence

`MockMultimediaRepository` uses only bounded process memory and returns keys
under `mock/sessions/...`. A successful mock result is **not** PostgreSQL or
durable media persistence. Its simple variance score is deterministic test
behavior, not Zeinab's approved blur/quality policy.

No production repository mode exists. Future work may adapt Zeinab's
`process_frame`, `save_image`, `create_session`, and `save_frame` helpers after
the team agrees on transaction, storage-key, idempotency, retrieval, and
retention behavior. A real persistence adapter must additionally provide a
durable transaction or deletion fence: session deletion/shutdown must prevent
an in-flight database or media write from becoming visible after the session is
considered deleted.

## Enabling mock processing

PowerShell, before starting the backend:

```powershell
$env:WALKLIN_MULTIMEDIA_MODE = "mock"
# Optional positive integers:
$env:WALKLIN_MULTIMEDIA_QUEUE_CAPACITY = "16"
$env:WALKLIN_MULTIMEDIA_WORKERS = "1"
python -m uvicorn app.main:app --app-dir backend
```

Unset the variables or set `WALKLIN_MULTIMEDIA_MODE=disabled` to restore the
default no-op behavior. Unknown values also remain disabled. These controls do
not expose any public debug endpoint or change mobile/dashboard payloads.

## First physical-phone test plan

1. Start FastAPI with mock mode enabled and pair/start the normal phone stream.
2. Confirm publisher/viewer behavior is unchanged.
3. Inspect only internal test instrumentation or a debugger for mock metadata;
   no public media endpoint exists yet.
4. Stop the session, start a new session, and confirm that session identifiers
   do not mix in coordinator/mock data.
5. Repeat with the default disabled mode and confirm the normal stream remains
   identical.

Before a real Zeinab adapter is connected, agree on DB connection ownership,
relative JPEG key layout, atomic file/DB behavior, retrieval authorization,
retention, and cleanup. No schema migration is part of this adapter.
