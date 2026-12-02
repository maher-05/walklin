# Walklin

Walklin is a university accessibility prototype. A paired phone and dashboard stream camera frames to a FastAPI backend for OCR, object detection, speech transcription, grounded questions, multimedia storage, and optional consent-gated Gemini visual questions. Results are advisory; Walklin is not a navigation, collision-avoidance, safety, or identity-guarantee system.

## Team ownership

| Owner | Responsibility |
| --- | --- |
| Maher | FastAPI, authentication, sessions, WebRTC, AI services, integration, deployment |
| Mario | React Native mobile, WebRTC streaming, React/Vite dashboard, accessibility, client speech |
| Zeinab | Multimedia processing, PostgreSQL/pgvector, JPEG storage, retrieval, novelty, retention |

## Project deliverables

| Deliverable | Where |
| --- | --- |
| Presentation (design, stack, what we built, what we learned) | Claude artifact deck, see [docs/final-submission.md](docs/final-submission.md) |
| Test results: speed, search quality, answer accuracy, feedback | [docs/test-results.md](docs/test-results.md), raw data in [benchmarks/](benchmarks/README.md) |
| User feedback protocol and results | [docs/user-feedback.md](docs/user-feedback.md) |
| Live demo script | [docs/demo-guide.md](docs/demo-guide.md) |
| Team responsibilities | [docs/team-responsibilities.md](docs/team-responsibilities.md) |

### Bonus features

- **Proactive warnings.** While streaming, the phone checks the newest frame every 2 seconds and speaks a short hedged warning when a large obstacle (person, chair, door-like object, bicycle…) is in the walking path, for example "Caution: possibly a chair ahead of you. I can't confirm the way is clear." It never says "safe" and never interrupts the user: warnings stay silent while a question is being asked or answered, and a warning check never makes a question fail (the question waits for it). It runs only the local YOLO model, never the cloud. Endpoint: `GET /sessions/{id}/alerts`. Users can turn it off in Settings.
- **Stored-frames timeline.** The dashboard lists the session's stored frames with time, OCR text and object labels, and face-redacted thumbnails: `GET /multimedia/sessions/{id}/timeline` and `/frames/{frame_id}/thumbnail`.

## Features and architecture

- Authenticated pairing, dashboard linking, sessions, WebRTC signaling, and sampled frames.
- PaddleOCR, YOLO26n, Faster-Whisper, grounded local questions, PostgreSQL/pgvector retrieval.
- Optional Gemini image questions; every cloud upload requires explicit per-request consent.
- Voice selection: English and French voices chosen in Settings, with preview and automatic fallback if a voice disappears.
- Historical memory confirms a result only with evidence: object questions by YOLO, text questions by OCR; image meaning alone stays "uncertain".

```mermaid
flowchart LR
  Phone[React Native phone] -->|REST + WebRTC| API[FastAPI backend]
  Dashboard[React dashboard] -->|REST + WebRTC| API
  API --> OCR[PaddleOCR :8090]
  API --> YOLO[YOLO26n :8091]
  API --> STT[Faster-Whisper :8092]
  API --> DB[(PostgreSQL + pgvector)]
  API -->|consent only| Gemini[Gemini VLM]
```

The project is dockerized with Docker Compose: `docker-compose.yml` defines PostgreSQL + pgvector, the PaddleOCR, YOLO26n and Faster-Whisper workers, the dashboard, and (profile `full`) the FastAPI backend, each with its own Dockerfile in `docker/`. The recommended setup is hybrid: `scripts/start-hybrid.ps1` starts PostgreSQL, OCR, YOLO, STT and the dashboard in Docker, while FastAPI and Expo Metro run on Windows (`-YoloRuntime Windows` runs YOLO natively instead). Fully containerized WebRTC is experimental.

## Structure

```text
backend/       FastAPI routes, clients, and tests
ai_engine/     OCR, YOLO, and speech workers
mobile/        React Native Expo development client
web/           React/Vite dashboard
multimedia/    PostgreSQL schema, storage, retrieval, novelty, retention
docker/        Dockerfiles and environment template
scripts/       Service managers
docs/          Current guides and historical records
```

## Prerequisites

- Windows, PowerShell, Git, Python 3.12, Node/npm, and Docker Desktop.
- A native Expo development build for `react-native-webrtc`; Expo Go is not supported.
- `ai_engine/models/yolo26n.pt`, disk space for model caches, and Gemini access only if cloud questions are needed.

For first installation, follow [docs/getting-started/installation.md](docs/getting-started/installation.md). See [docs/getting-started/environment-configuration.md](docs/getting-started/environment-configuration.md) for variables and secrets.

## Fresh installation (Windows PowerShell)

The following is the complete first-run path. Run it from a clean clone; it
does not assume local environments, Docker images, database data, model
weights, or a Samsung APK already exist.

```powershell
git clone <repository-url> walklin
cd walklin
py -3.12 --version
node --version
npm --version
docker version
docker compose version
Copy-Item docker/.env.docker.example docker/.env.docker
Copy-Item multimedia/.env.example multimedia/.env
Copy-Item mobile/.env.example mobile/.env
```

Run the idempotent setup helper. It creates one cryptographically secure
worker token and writes the same value to
`WALKLIN_AI_ENGINE_TOKEN`, `WALKLIN_DETECTION_ENGINE_TOKEN`, and
`WALKLIN_STT_ENGINE_TOKEN`. Matching tokens are required because the backend
authenticates each private worker with its corresponding shared secret. The
helper prompts without echoing for `DB_PASSWORD` only when the template still
contains a placeholder; it never rotates an existing password or generates a
Gemini key.

```powershell
.\scripts\setup-local.ps1
# Optional: set the mobile fallback URL for a known laptop LAN address.
# .\scripts\setup-local.ps1 -LanIp 192.168.1.25
```

Use `-InstallDependencies` only when you explicitly want the helper to create
the Windows backend/YOLO environments and run the declared pip/npm installs:

```powershell
.\scripts\setup-local.ps1 -InstallDependencies
```

Without that switch, install the Windows environments explicitly:

```powershell
py -3.12 -m venv backend/.venv312
backend/.venv312/Scripts/python.exe -m pip install -r backend/requirements-dev.txt
py -3.11 -m venv ai_engine/.venv_detection
ai_engine/.venv_detection/Scripts/python.exe -m pip install -r ai_engine/requirements-detection.txt
cd mobile; npm.cmd ci; cd ..
cd web; npm.cmd ci; cd ..
```

Place the approved `ai_engine/models/yolo26n.pt` checkpoint at that exact
path. Obtain it from the project's trusted model handoff; weights are not
downloaded or committed automatically.

For a new database only, start PostgreSQL and apply the schema and migrations
once, in order. This is intentionally separate from normal startup:

```powershell
docker compose --env-file docker/.env.docker -f multimedia/docker-compose.yml up -d postgres
docker inspect walklin-postgres --format '{{.State.Health.Status}}'
Get-Content multimedia/database/schema.sql -Raw | docker exec -i walklin-postgres psql -v ON_ERROR_STOP=1 -U walklin_user -d walklin
Get-ChildItem multimedia/database/migrations/*.sql | Sort-Object Name | ForEach-Object {
  Get-Content $_.FullName -Raw | docker exec -i walklin-postgres psql -v ON_ERROR_STOP=1 -U walklin_user -d walklin
}
```

This applies migrations 001--006: frame/OCR/object/embedding uniqueness,
retention-queue constraints, and persistent Historical Memory identity/settings.
Inspect an existing database and migration state first; never reapply blindly
and never use `docker compose down -v`.

Prepare the native Expo development client (Expo Go is not supported):

```powershell
cd mobile
# With Android SDK and USB debugging:
npx.cmd expo run:android
# Or, with an Expo/EAS account, build/install the APK first:
# npx.cmd eas-cli build --profile development --platform android
npx.cmd expo start --dev-client --port 8081
cd ..
```

Then start the recommended hybrid deployment:

```powershell
.\scripts\start-hybrid.ps1
.\scripts\start-hybrid.ps1 -Mode Status
```

If the laptop has multiple adapters, use
`.\scripts\start-hybrid.ps1 -LanIp <LAN-IP>`. The script prints the Samsung
API URL, starts the Docker services, Windows YOLO/FastAPI, and Metro, and
refuses unknown port owners.

## Quick start: hybrid Docker

```powershell
Copy-Item docker/.env.docker.example docker/.env.docker
# Edit docker/.env.docker with local credentials and private tokens.
.\scripts\start-hybrid.ps1
.\scripts\start-hybrid.ps1 -Mode Status
```

For Samsung testing, pass the laptop address when necessary:

```powershell
.\scripts\start-hybrid.ps1 -LanIp 192.168.1.25
```

The manager starts/reuses PostgreSQL, OCR, STT, and the dashboard in Docker, then starts Windows YOLO, FastAPI, and Metro. It uses `backend/.venv312` for FastAPI; pass `-BackendPython` to select another verified Python 3.12 environment. Backend port 8000 is the default; use `-BackendPort` for another available port. It refuses unknown port owners and never creates firewall rules. Stop with `-Mode Stop`; never use `docker compose down -v`.

## Samsung and dashboard

See the [Phase 7.5 Samsung runbook](docs/phase75-samsung-test.md) for the
physical-device results, the Windows LAN test setup, and the final
regression checklist. Live Gemini inference and TalkBack remain unverified.

Use the printed `http://<LAN-IP>:<BACKEND-PORT>/api/v1` URL in the native Expo development client; port 8000 is the default. Allow the selected backend TCP port in Windows Firewall if prompted. Pair the phone and dashboard, start a session, and confirm dashboard video before testing AI. Open the dashboard at `http://localhost:5173`.

## First-run validation

```powershell
Invoke-WebRequest http://127.0.0.1:8000/api/v1/health
Invoke-WebRequest http://127.0.0.1:8090/docs
Invoke-WebRequest http://127.0.0.1:8091/docs
Invoke-WebRequest http://127.0.0.1:8092/docs
Invoke-WebRequest http://127.0.0.1:5173
.\scripts\start-hybrid.ps1 -Mode Status
```

Expect healthy containers for PostgreSQL, OCR, STT, and the dashboard, plus
transport-ready Windows YOLO, FastAPI, and Metro. These checks do not prove
inference or WebRTC media. With an authenticated Samsung session, verify
moving dashboard video, increasing backend frame statistics, OCR text, YOLO
detections, English/French Whisper transcription, and a PostgreSQL frame row.
Ask a Gemini visual question only after explicitly enabling cloud consent; a
successful cloud response reports `provider=gemini` and `cloud_used=true`.

Stop safely when finished:

```powershell
.\scripts\start-hybrid.ps1 -Mode Stop
```

## Tests

Latest results: backend 428 passed (1 opt-in skipped), Node suites 195 passed, mobile typecheck, web lint and build clean. Benchmarks: [docs/test-results.md](docs/test-results.md).

```powershell
cd backend; .\.venv312\Scripts\python.exe -m pytest -q; cd ..
node --test tests/client-integration.test.mjs
cd mobile; npm.cmd run typecheck; npm.cmd run lint; cd ..
cd web; npm.cmd run lint; npm.cmd run build; cd ..
```

See [docs/development/testing.md](docs/development/testing.md) for Docker, PostgreSQL, and physical-device validation.

## Startup modes

- `scripts/start-hybrid.ps1`: recommended hybrid Docker/Windows workflow.
- `start-walklin.ps1`: legacy all-Windows fallback.
- Compose `full` profile: experimental containerized FastAPI/WebRTC.

## Security and limitations

Never commit `.env`, `docker/.env.docker`, tokens, Gemini keys, recordings, JPEGs, weights, caches, logs, or database dumps. Private workers bind to localhost in hybrid mode. Gemini is server-side, optional, and consent-gated. Google Colab is for Qwen3-VL benchmarking only, not a persistent inference endpoint. Sessions are in memory and reset when FastAPI restarts; TURN and production hardening are unfinished.

## Documentation

[Getting started](docs/getting-started/installation.md) · [Environment configuration](docs/getting-started/environment-configuration.md) · [Architecture](docs/architecture/system-overview.md) · [Hybrid Docker](docs/getting-started/docker-compose.md) · [Testing](docs/development/testing.md) · [Troubleshooting](docs/development/troubleshooting.md) · [Documentation index](docs/README.md) · [Dashboard linking](backend/docs/dashboard-linking.md) · [Multimedia guide](multimedia/README.md)
