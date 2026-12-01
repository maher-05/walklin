# Testing and validation

Automated tests validate contracts quickly; model and phone checks validate
runtime integration. They are different kinds of evidence.

## Automated checks

Run backend tests from backend so app is importable:

~~~powershell
cd backend
.\.venv312\Scripts\python.exe -m pytest -q
cd ..
~~~

Run client and web checks when node_modules are installed:

~~~powershell
node --test tests/*.test.mjs
cd mobile
npm.cmd run typecheck
npm.cmd run lint
cd ..
cd web
npm.cmd run lint
npm.cmd run build
cd ..
~~~

Run the compatibility suite from the repository root. It starts an isolated
backend and exercises synthetic WebRTC without a database.

~~~powershell
$env:WALKLIN_MULTIMEDIA_MODE = 'disabled'
& .\backend\.venv312\Scripts\python.exe tests/backend_compatibility.py
~~~

The backend suite includes authentication, session ownership, WebRTC
signaling, frame association, OCR/error handling, provider consent, and
multimedia coordinator tests. PostgreSQL tests are opt-in:

~~~powershell
$env:WALKLIN_RUN_POSTGRES_INTEGRATION = '1'
cd backend
.\.venv312\Scripts\python.exe -m pytest -q tests/test_postgres_repository.py tests/test_postgres_coordinator_integration.py
cd ..
~~~

Do not enable this without a disposable/test database configuration. Do not
run retention cleanup as part of ordinary tests.

## Multimedia Stage 8/9

Run Zeinab's package tests according to multimedia/README.md and inspect the
database target before any test that writes. Stage 8 retention preview/dry-run
is read-only. Destructive cleanup is a separately authorized operation and is
not part of startup or CI.

## Service checks

~~~powershell
.scripts/start-hybrid.ps1 -Mode Status
Invoke-WebRequest http://127.0.0.1:8000/api/v1/health
Invoke-WebRequest http://127.0.0.1:8090/docs
Invoke-WebRequest http://127.0.0.1:8091/docs
Invoke-WebRequest http://127.0.0.1:8092/docs
Invoke-WebRequest http://127.0.0.1:5173
~~~

The dashboard request should use its Vite proxy, not a browser call to a
private worker. A 200 health response does not prove model inference.

## Samsung acceptance sequence

1. Start hybrid mode and verify all ports.
2. Open the existing native Expo development client.
3. Pair the phone and link the dashboard.
4. Start a session and confirm moving dashboard video.
5. Check authenticated WebRTC statistics for received/sampled frames.
6. Run OCR on a clear printed scene and record actual text/latency.
7. Run YOLO on a visible object and inspect label, confidence, and box.
8. Record English and French audio and verify genuine transcription.
9. Ask a supported grounded question without cloud consent and verify local
   evidence/fallback.
10. Enable cloud consent explicitly, ask a visual question, and expect
    provider=gemini and cloud_used=true only after a successful provider call.
11. Stop the phone session, verify dashboard cleanup, then start a second
    session and verify reconnection.

Never claim a physical test from a unit-test result. Do not log tokens,
recordings, images, prompts, or transcripts.

## Validation snapshot

The project has previously demonstrated backend regression coverage,
Samsung WebRTC/dashboard streaming, PostgreSQL frame persistence, OCR, YOLO,
Faster-Whisper, and Gemini with the account-available model
gemini-3-flash-preview. These are dated development snapshots, not a promise
that a fresh checkout has models, credentials, devices, or network access.

The Stage 8 retention decision is also part of the current safety contract:
frame JPEG creation and database insertion coordinate through a PostgreSQL
advisory lock; retention uses a queue and read-only preview/dry-run; unsafe or
missing historical image paths are preserved for review; migration 005 adds
the deletion queue; and automatic/destructive cleanup is not enabled by
startup. Earlier frontend phase reports recorded Expo SDK 58/native WebRTC
constraints and automated test snapshots, but their branch-specific commands
and pre-AI limitations are superseded by this guide and the current manifests.
