# Walklin

Walklin is a university prototype that gives a paired phone and dashboard a
camera-based accessibility assistant. It is not a navigation, collision-
avoidance, or safety-guarantee system. Camera detections, OCR, transcription,
and visual answers can be wrong and must be treated as advisory.

## Team ownership

| Owner | Scope |
| --- | --- |
| Maher | FastAPI Application Backend, authentication, sessions, WebRTC, AI Engine clients/workers, integration |
| Mario | React Native mobile app, React/Vite dashboard, accessibility, local speech output |
| Zeinab | PostgreSQL multimedia schema, frame quality, JPEG storage, retrieval and retention |

## Current architecture

```text
Phone/dashboard --authenticated WebRTC and REST--> Application Backend :8000
                                                    |
                                                    +--> sampled frames
                                                    +--> PaddleOCR worker :8090
                                                    +--> YOLO worker :8091
                                                    +--> Faster-Whisper worker :8092
                                                    +--> optional PostgreSQL multimedia adapter
                                                    +--> optional consent-gated Gemini VLM
```

The Application Backend owns public APIs, authentication, session ownership,
WebRTC signaling, fresh-frame checks, consent, and worker coordination. Heavy
model inference runs in isolated Python environments. Mobile and dashboard
clients communicate with the Application Backend only.

Implemented public operations include pairing, sessions, dashboard linking,
WebRTC signaling/statistics, OCR, object detection, deterministic grounded
questions, transcription, and consent-gated visual questions. See the
[dashboard-linking guide](backend/docs/dashboard-linking.md),
[multimedia adapter guide](docs/multimedia-integration-adapter.md), and
[documentation index](docs/README.md).

## Service ports

| Service | Port | Environment |
| --- | ---: | --- |
| Application Backend | 8000 | `backend/.venv` |
| PaddleOCR | 8090 | `ai_engine/.venv` |
| YOLO26n | 8091 | `ai_engine/.venv_detection` |
| Faster-Whisper | 8092 | `ai_engine/.venv_stt` |

Gemini is the configured cloud VLM provider when explicitly enabled. Local
Ollama remains optional. The launcher does not require either provider to run
the core backend, OCR, or detection services.

## Windows setup

Use Python 3.11. Create each environment once; do not merge them because
Paddle, Torch/Ultralytics, and Faster-Whisper have different native/runtime
requirements.

```powershell
py -3.11 -m venv backend\.venv
backend\.venv\Scripts\python.exe -m pip install -r backend\requirements-dev.txt

py -3.11 -m venv ai_engine\.venv
ai_engine\.venv\Scripts\python.exe -m pip install -r ai_engine\requirements.txt

py -3.11 -m venv ai_engine\.venv_detection
ai_engine\.venv_detection\Scripts\python.exe -m pip install -r ai_engine\requirements-detection.txt

py -3.11 -m venv ai_engine\.venv_stt
ai_engine\.venv_stt\Scripts\python.exe -m pip install -r ai_engine\requirements-stt.txt
```

Model weights are local runtime artifacts and are not committed. Faster-
Whisper downloads its configured checkpoint on first use. A YOLO model must be
available at the path configured by `WALKLIN_DETECTION_MODEL_PATH` (or the
worker's documented default).

## Configuration

Never commit or print secrets. The service manager creates one temporary
per-run worker token and passes it through inherited environment variables.

Common variables are:

```text
WALKLIN_AI_ENGINE_URL=http://127.0.0.1:8090/v1/ocr
WALKLIN_DETECTION_ENGINE_URL=http://127.0.0.1:8091/v1/detect
WALKLIN_STT_ENGINE_URL=http://127.0.0.1:8092/v1/transcribe
WALKLIN_VLM_PROVIDER=gemini
WALKLIN_GEMINI_MODEL=<image-capable model available to your account>
GEMINI_API_KEY=<server-side secret, never committed>
WALKLIN_MULTIMEDIA_MODE=disabled|mock|real
PADDLE_PDX_ENABLE_MKLDNN_BYDEFAULT=False
```

Real multimedia mode additionally reads database settings from
`multimedia/.env`; use `multimedia/.env.example` as the safe template. Cloud
visual questions require `cloud_consent=true` for each request. No camera
frame is sent to Gemini automatically.

## One-command startup

From any PowerShell directory:

```powershell
.\start-walklin.ps1 -Mode Start
.\start-walklin.ps1 -Mode Status
.\start-walklin.ps1 -Mode Restart
.\start-walklin.ps1 -Mode Stop
```

The launcher opens separate service windows, checks required ports, preserves
unknown processes, and skips Faster-Whisper with a warning if its environment
is unavailable. The YOLO benchmark-environment fallback is retained
temporarily. Open the development assistant at:

`http://localhost:8000/dev/webrtc-test`

The assistant supports authenticated WebRTC, OCR, detection, English/French
transcription, explicit visual-question submission, and browser speech output.

For Samsung testing, opt into LAN exposure and Expo Metro with an explicit
address when the laptop has more than one network adapter:

```powershell
.\start-walklin.ps1 -Mode Start -Phone
.\start-walklin.ps1 -Mode Status -Phone
.\start-walklin.ps1 -Mode Restart -Phone
.\start-walklin.ps1 -Mode Stop -Phone
.\start-walklin.ps1 -Mode Start -Phone -LanIp 192.168.1.25
```

Phone mode binds only FastAPI to `0.0.0.0`; the OCR, YOLO and speech workers
remain on `127.0.0.1`. It launches Metro from `mobile/` with the existing
native development-client workflow and passes its public API URL directly to
that process. Expo Go is not supported because the app uses native WebRTC.
Windows Firewall access, if requested, should be limited to the private Wi-Fi
network. The launcher never creates a firewall rule automatically.

## Manual backend startup

```powershell
cd backend
.\.venv\Scripts\Activate.ps1
python -m uvicorn app.main:app --host 0.0.0.0 --port 8000
```

Useful endpoints are `/api/v1/health`, `/docs`, and the development page above.
Pairing and session state are in memory and are lost when the backend restarts.
The current WebRTC configuration is intended for local/same-LAN development;
production identity, durable sessions, TURN, and deployment hardening remain
unfinished.

## Tests

Run backend tests from the backend directory so `app` is on the import path:

```powershell
cd backend
.\.venv\Scripts\python.exe -m pytest -q
```

Run cross-client tests from the repository root:

```powershell
node --test tests/client-integration.test.mjs
node --test tests/frontend-v2.test.mjs
node --test tests/mobile-phase2.test.mjs
node --test tests/web-phase3.test.mjs
```

The optional PostgreSQL integration test requires local Docker and an explicit
`WALKLIN_RUN_POSTGRES_INTEGRATION=1`. Multimedia tests are owned by Zeinab and
should be run using `multimedia/README.md`; do not collect them through an
unconfigured root `pytest` invocation.

## Verification status and limitations

Automated backend, client, and compatibility tests cover the contracts and
mocked worker boundaries. Real Samsung WebRTC-to-PostgreSQL persistence has
been demonstrated previously. Real OCR, YOLO, Faster-Whisper, Gemini, and
browser speech require their corresponding local model, service, credentials,
and device/runtime checks; this repository does not claim every combination
is continuously verified. Google Colab is a benchmarking environment only,
not a persistent Walklin inference service.

The optional CORS proposal at `docs/maher-cors-proposal.patch` remains
unapplied; local Vite proxying is the supported dashboard development path.
