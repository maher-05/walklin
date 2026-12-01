# Environment configuration

Walklin has separate runtime environments because Paddle, Ultralytics/Torch,
Faster-Whisper, and the FastAPI process have incompatible native dependencies.

## Configuration files

| File | Status | Use |
| --- | --- | --- |
| `docker/.env.docker.example` | committed template | Copy once; never put secrets here |
| `docker/.env.docker` | ignored | Authoritative hybrid Docker/Windows configuration |
| `multimedia/.env.example` | committed template | Direct multimedia tooling; use only when running that package directly |
| `multimedia/.env` | ignored | Local multimedia credentials |
| `mobile/.env` | ignored/client-visible | Public API URL and Expo client settings only |

The hybrid manager imports `docker/.env.docker` into its PowerShell process,
then derives localhost worker/database URLs for Windows services. Docker
Compose receives the same file with `--env-file`. Explicit process
environment values are therefore overwritten by the hybrid file when the
manager starts. The legacy `start-walklin.ps1` has its own all-Windows
startup behavior.

## Required server variables

At minimum, set these in the ignored hybrid file:

```text
WALKLIN_AI_ENGINE_TOKEN=<one long random local token>
DB_NAME=walklin
DB_USER=walklin_user
DB_PASSWORD=<password for the existing PostgreSQL role>
```

Detection and STT tokens may be left blank; hybrid startup makes them inherit
the base token. If supplied, they must match it. Do not expose any of these
values to the phone or dashboard.

## Service variables

```text
WALKLIN_AI_ENGINE_URL=http://127.0.0.1:8090/v1/ocr
WALKLIN_DETECTION_ENGINE_URL=http://127.0.0.1:8091/v1/detect
WALKLIN_STT_ENGINE_URL=http://127.0.0.1:8092/v1/transcribe
WALKLIN_MULTIMEDIA_MODE=real
WALKLIN_MULTIMEDIA_EMBEDDINGS=0
WALKLIN_MULTIMEDIA_PYTHON=<optional absolute path to multimedia/.venv Python>
WALKLIN_AUTO_ANALYSIS_ENABLED=0
WALKLIN_AUTO_ANALYSIS_QUEUE_CAPACITY=4
WALKLIN_AUTO_ANALYSIS_WORKERS=1
WALKLIN_AUTO_ANALYSIS_MAX_CONCURRENT=1
WALKLIN_AUTO_ANALYSIS_COOLDOWN_SECONDS=1.0
WALKLIN_AUTO_ANALYSIS_TIMEOUT_SECONDS=20
WALKLIN_WHISPER_MODEL=base
WALKLIN_BACKEND_PROXY_TARGET=http://host.docker.internal:8000
PADDLE_PDX_ENABLE_MKLDNN_BYDEFAULT=False
```

The backend uses one OpenCV distribution (`opencv-python-headless`) and NumPy
1.26.x for the face-redaction cascade compatibility validated by the
multimedia package. Do not install `opencv-python` alongside the headless
package in this environment. PaddleOCR and YOLO remain isolated in their own
environments.

For a local real-multimedia backend, create or update the backend environment
from the repository root (PowerShell):

```powershell
py -3.12 -m venv backend/.venv312
backend/.venv312/Scripts/python.exe -m pip install -r backend/requirements-dev.txt
backend/.venv312/Scripts/python.exe -m pip check
```

The direct multimedia package has a separate environment. Use it only when
running the package or its optional OpenCLIP indexing tools directly; do not
install its requirements into `backend/.venv312`:

```powershell
py -3.12 -m venv multimedia/.venv
multimedia/.venv/Scripts/python.exe -m pip install -r multimedia/requirements.txt
multimedia/.venv/Scripts/python.exe -m pip check
```

The two environments intentionally use the same headless OpenCV 4.10.0.84 and
NumPy 1.26-compatible line. PaddleOCR, YOLO/Torch and Faster-Whisper remain in
their own worker environments.

The hybrid script supplies `DB_HOST=127.0.0.1`, `DB_PORT=5433`, the YOLO
checkpoint path, and worker URLs for the Windows backend. In the full Compose
profile, service names and PostgreSQL port 5432 are used instead.

OpenCLIP indexing is opt-in. After installing `multimedia/.venv`, set
`WALKLIN_MULTIMEDIA_EMBEDDINGS=1` in the ignored hybrid environment file. The
hybrid launcher preserves that explicit value; when it is absent, indexing stays
disabled. The backend starts a reusable worker with
`multimedia/.venv/Scripts/python.exe` (or the path in
`WALKLIN_MULTIMEDIA_PYTHON`) and never installs OpenCLIP into `backend/.venv312`.
The first worker start may load/download the configured OpenCLIP weights into
the multimedia user's model cache; verify disk space first and keep the cache
outside Git.

## Gemini

```text
WALKLIN_VLM_PROVIDER=gemini
WALKLIN_GEMINI_MODEL=<image-capable model available to your account>
GEMINI_API_KEY=<server-side secret>
```

The account-verified example `gemini-3-flash-preview` has worked during
development, but model availability is account- and time-dependent. The API
key stays in the backend environment. A camera image is sent only for a
request carrying `cloud_consent=true`; Gemini is never a continuous frame
stream. Local fallback remains available when consent is absent or Gemini
fails.

## Client-visible values

The mobile app may receive a public API base URL such as
`http://192.168.x.x:8000/api/v1`. It must not receive worker tokens,
`DB_PASSWORD`, `GEMINI_API_KEY`, or internal Docker hostnames. The dashboard
uses its Vite proxy for same-origin API requests. `mobile/.env` is a local
fallback template; phone mode passes `EXPO_PUBLIC_API_BASE_URL` directly to
Metro so the selected LAN address takes precedence.

PostgreSQL credentials must match the actual role and database. Editing an
environment file does not change an existing PostgreSQL user's password or
volume; inspect the running container before changing credentials.

Automatic OCR/YOLO analysis is opt-in. `WALKLIN_MULTIMEDIA_MODE=real` persists
accepted JPEGs independently of the automatic-analysis flag. When enabled,
stored frames are processed through bounded background queues and results are
written against the exact stored `frame_id`; Gemini is never called
automatically. Queue capacity, worker count, cooldown and timeout values bound
CPU work, and full/closed-session jobs are dropped rather than accumulated.

## Historical Memory and stored-image privacy

The mobile Image Retrieval setting is off by default and is synchronized with
`GET/PUT /api/v1/memory/settings`. It controls historical search and memory
indexing; it is not a deletion switch. When real multimedia storage is enabled,
accepted sampled frames may be written as JPEGs with timestamps, session/owner
association and derived OCR/YOLO evidence even while retrieval is off. Embedding
indexing additionally requires the owner setting and an available OpenCLIP
worker. The phone stores its persistent memory secret and owner ID in Android
secure storage, scoped to the backend; bearer renewal does not replace that
identity. Secrets never belong in AsyncStorage, URLs, logs, screenshots or
analytics.

Stored frames pass through the face-blurring boundary, which fails closed when
processing fails. The Haar-cascade blur can miss faces and is not anonymization.
Retention is not an automatic user deletion guarantee. Preserve database and
JPEG data; use the reviewed retention procedure only with explicit authorization.
For an existing database, inspect its migration state before any migration.
Migration 006 is required on new databases for persistent owners/settings and
session ownership; never reapply the fresh-database migration sequence blindly.
