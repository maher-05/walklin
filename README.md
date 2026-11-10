# Walklin

Walklin is a university prototype for camera-based visual assistance. This
recovered milestone deliberately contains a stable backend foundation only:
authenticated pairing, sessions, WebRTC streaming, frame buffering, and
development test pages.

It is not a navigation or collision-avoidance system. It must never claim that
a route or walking path is safe from camera data.

## Current architecture

```text
Phone/browser publisher --WebRTC--> FastAPI backend --WebRTC--> viewer page
                                      |
                                      +--> recent sampled-frame buffer
```

The backend keeps in-memory pairing credentials, sessions, and stream state for
local development. The publisher can send one video stream per session, and up
to three viewers can relay it. Recent frames are sampled at most once per second,
downscaled to no more than 640x480, and held only in a five-frame memory buffer.

## Implemented backend features

- FastAPI health and Swagger endpoints.
- Six-digit, single-use pairing codes and bearer-token authentication.
- Mobile-owned session creation and termination.
- Dashboard access to paired sessions.
- Authenticated WebRTC publisher/viewer signaling and stream statistics.
- Development-only publisher and viewer pages.

## Intentionally absent AI features

YOLO, PaddleOCR, scene narration, question routing, Ollama/Qwen3-VL, Gemini,
cloud consent handling, embeddings, database retrieval, and model downloads are
not part of this recovered backend. Model selection is pending. No vision API
routes are currently registered.

The future design will keep API handlers independent of model packages, with
providers introduced behind small interfaces after the non-AI backend and test
baseline are stable.

## Windows / PowerShell setup

Python 3.11 is the supported development version.

```powershell
cd backend
py -3.11 -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install --upgrade pip
python -m pip install -r requirements-dev.txt
```

The runtime dependencies are intentionally limited to FastAPI/Uvicorn, WebRTC
support, and NumPy. They do not include AI frameworks or model providers.

## Run the backend

From `walklin/backend` with the virtual environment activated:

```powershell
python -m uvicorn app.main:app --reload
```

Useful local URLs:

- Health: `http://127.0.0.1:8000/api/v1/health`
- Swagger: `http://127.0.0.1:8000/docs`
- Publisher test page: `http://127.0.0.1:8000/dev/webrtc-test`
- Viewer test page: `http://127.0.0.1:8000/api/v1/webrtc/viewer-test`

## Run automated tests

From `walklin/backend`:

```powershell
python -m pytest
```

The tests use FastAPI's in-process test client and mocks. They do not need a
camera, mobile device, database, GPU, AI weights, Ollama server, Gemini key, or
external AI service.

## Current API

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `GET` | `/api/v1/health` | Backend health status |
| `POST` | `/api/v1/pairing/exchange` | Exchange a pairing code for a bearer token |
| `POST` | `/api/v1/sessions` | Create a mobile-owned session |
| `GET` | `/api/v1/sessions/{session_id}` | Read an authorized session |
| `POST` | `/api/v1/sessions/{session_id}/end` | End a mobile-owned session |
| `POST` | `/api/v1/webrtc/offer` | Submit publisher or viewer signaling offer |
| `GET` | `/api/v1/webrtc/sessions/{session_id}/stats` | Read authorized stream stats |
| `DELETE` | `/api/v1/webrtc/sessions/{session_id}/viewers/{viewer_id}` | Disconnect an authorized viewer |

## WebRTC limitations

This is a local-development prototype. Pairing state, tokens, sessions, and
stream state are in memory and are lost on restart. The signaling implementation
uses no configured ICE servers, so it is suitable for local testing rather than
internet deployment. The test pages are developer tools, not final mobile or
dashboard interfaces.

## Team scope

- Maher: backend, authentication, WebRTC, stream processing, future AI integration.
- Mario: React Native mobile app, dashboard, accessibility, speech interaction.
- Zeinab: multimedia database, frame-quality work, embeddings, and retrieval.

Do not add model providers, database implementations, or cloud inference to
this recovered baseline until the architecture and benchmark decisions are
approved.
