# Multimedia integration adapter (Phase 3.4)

## Purpose

This is the Application Backend boundary for the root V1 multimedia package.
It is **disabled by default**. It supports a bounded
in-memory mock repository for normal tests and an opt-in real repository that
uses its OpenCV, JPEG-storage, and PostgreSQL helpers.

```text
WebRTC video frame
  -> existing StreamManager sample (BGR, <= 640x480, max once/second)
  -> optional non-blocking submission
  -> bounded coordinator queue
  -> background worker / synchronous repository adapter
  -> mock metadata or JPEG + PostgreSQL metadata
```

The existing sample deque, WebRTC relay, viewer behavior, and public REST API
are unchanged. `consume_video()` never awaits evaluation or persistence.

## Component ownership and names

- `backend/app/multimedia/` is the Application Backend integration boundary. It
  owns queueing, lifecycle fencing, and the `PostgresMultimediaRepository`
  adapter in `postgres_repository.py`.
- Root `multimedia/` is the independently maintained multimedia package. It
  owns OpenCV quality evaluation, JPEG storage, PostgreSQL operations, schema,
  and migrations.

The adapter calls only the package's public frame functions. It does not
duplicate image processing, storage, or database SQL.

## Models and protocol

`FrameCandidate` contains a nonempty application session ID, UTC capture time,
an independent HxWx3 `uint8` NumPy BGR image, and a deterministic candidate
key. `FrameEvaluation` holds the candidate, processed BGR image, blur score,
acceptance decision, and a rejection reason when rejected. `StoredFrame` holds
opaque frame metadata, a safe relative media key, dimensions, and quality data.

The synchronous repository protocol wraps the multimedia package's current
public helpers:

```python
evaluate_frame(candidate) -> FrameEvaluation
store_frame(evaluation) -> StoredFrame
get_frame(frame_id) -> RetrievedFrame
```

`evaluate_frame(image_bgr)` returns `(processed_image_bgr, blur_score,
accepted)`. `store_frame(session_id, captured_at, processed_image_bgr,
blur_score)` returns `(frame_id, relative_image_path)`. `get_frame(frame_id)`
returns metadata or `None`, and `load_image(relative_image_path)` returns BGR
pixels. The coordinator invokes all blocking calls with `asyncio.to_thread`;
the multimedia package remains synchronous.

The backend validates readback metadata at this external boundary. Frame IDs
must be strings or integers; session IDs and paths must be nonempty strings;
timestamps must be `datetime` values; dimensions must be positive integers;
blur scores must be finite numeric values; and `is_good` must be a boolean.
Python and NumPy integer/float/boolean scalars are supported. A malformed row
or a JPEG whose dimensions disagree with its metadata becomes a controlled
repository readback failure; it cannot crash the WebRTC relay.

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
behavior, not the production blur/quality policy.

`WALKLIN_MULTIMEDIA_MODE=real` selects `PostgresMultimediaRepository`. It lazily
imports `multimedia/` only in that mode, so the normal backend does not import
OpenCV or psycopg. The adapter preserves the candidate's original UTC timestamp
(including microseconds), delegates duplicate safety to Zeinab's database
constraint on `(session_id, captured_at)`, and uses Zeinab's atomic duplicate
cleanup to avoid retaining an extra JPEG. Database, filesystem, OpenCV, or
readback failures become repository failures in a background worker; they do
not interrupt the WebRTC relay or fabricate a frame result.

The backend intentionally exposes no new public frame-read endpoint in V1.
`get_frame()` is an internal repository operation until retrieval authorization
and retention policy are agreed. The current session-close fence guarantees
that no *new* store begins after `end_session()` returns. It cannot cancel a
synchronous write that already began in a worker thread; durable deletion and
transaction fencing remain a requirement for a future retention/delete API.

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

## Enabling real V1 storage locally

Use the verified Python 3.12 backend environment and install the maintained requirements from both packages
into the same local backend environment. This does not install AI models.

```powershell
cd walklin
py -3.12 -m venv backend/.venv312
.\backend\.venv312\Scripts\Activate.ps1
python -m pip install -r backend/requirements-dev.txt
python -m pip install -r multimedia/requirements.txt

Copy-Item multimedia/.env.example multimedia/.env
$env:DB_HOST = "127.0.0.1"
$env:DB_PORT = "5433"
$env:DB_NAME = "walklin"
$env:DB_USER = "walklin_user"
$env:DB_PASSWORD = "Choose-a-local-password"
docker compose -f multimedia/docker-compose.yml up -d
Get-Content multimedia/database/schema.sql -Raw | docker exec -i walklin-postgres psql -v ON_ERROR_STOP=1 -U walklin_user -d walklin
Get-Content multimedia/database/migrations/001_unique_frame_timestamp.sql -Raw | docker exec -i walklin-postgres psql -v ON_ERROR_STOP=1 -U walklin_user -d walklin

$env:WALKLIN_MULTIMEDIA_MODE = "real"
$env:WALKLIN_MULTIMEDIA_QUEUE_CAPACITY = "16"
$env:WALKLIN_MULTIMEDIA_WORKERS = "1"
python -m uvicorn app.main:app --app-dir backend
```

Set the same `DB_PASSWORD` in Docker's environment before its first startup
(for example in a local, ignored `multimedia/.env`). Do not put a real password
in a committed file. A missing optional dependency disables the real adapter at
startup; an unavailable database is reported by the worker while streaming
continues. Do not run `docker compose down -v`, which destroys the database
volume.

## First physical-phone test plan

1. Initialize a fresh local database using the commands above, then start the
   backend with `WALKLIN_MULTIMEDIA_MODE=real`.
2. Pair/start the normal phone stream and confirm publisher/viewer behavior is
   unchanged.
3. Stop the session, use a local database query and `load_image()` only to
   confirm the stored row points to a readable JPEG with the expected session
   and UTC timestamp. No public retrieval endpoint exists.
4. Start a second session and confirm its rows and images do not use the first
   session identifier.
5. Repeat with disabled mode; it must create no frame records or JPEGs.

The V1 package owns frame quality, JPEG writes, and PostgreSQL persistence.
The Application Backend owns WebRTC sampling, queueing, session authorization,
and lifecycle calls. Optional OpenCLIP indexing and automatic OCR/YOLO analysis
consume the existing stored-frame callback and exact `frame_id`; they never
create a second storage pipeline. Automatic analysis is disabled by default
until Zeinab's face-redaction boundary is validated. Retention/deletion and
public historical retrieval remain separately controlled features.

## Privacy boundary (post-Phase 10)

The storage boundary calls Zeinab's `multimedia.processing.face_redaction`
implementation before JPEG encoding. The Gemini client applies the same
redaction boundary before constructing a cloud request. Both paths fail closed:
if the redaction processor is unavailable or returns an invalid image, the
operation is rejected and no unredacted fallback is written or uploaded.

This is a lightweight Haar-cascade blur, not an anonymity guarantee. Profiles,
occlusion, low light, small faces, and detector failures still require review.
No raw frames are logged. The live WebRTC viewer is intentionally unchanged, and
automatic OCR/YOLO remains opt-in until the team approves redaction quality and
retention policy.

## Automatic OCR/YOLO analysis (opt-in)

When `WALKLIN_AUTO_ANALYSIS_ENABLED=1`, the runtime submits each accepted,
persisted `StoredFrame` to a bounded queue. Workers read that exact frame by
ID, use the same OCR and YOLO flight gates as manual endpoints, and re-check
session generation before every `store_ocr` or `store_object` write. Empty OCR
and zero detections are valid; failures, timeouts, busy workers, queue drops,
and closed sessions are counted without interrupting WebRTC. The cooldown and
queue/worker limits in the environment template prevent unbounded CPU work.
No automatic Gemini request is made.

## Validation status

Backend unit tests exercise the adapter through injected package-function
doubles and do not require PostgreSQL. A genuine persistence test additionally
requires Docker Desktop (or an equivalent reachable PostgreSQL service),
`opencv-python`, `psycopg[binary]`, a local DB password, and the schema plus
uniqueness migration. Physical Samsung validation additionally requires a
paired phone and the existing mobile/dashboard setup. Do not describe either
as complete until a real JPEG, matching database row, and BGR readback have
been observed.
