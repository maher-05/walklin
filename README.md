# Walklin — An AI That Describes the World Out Loud

Walklin is a university prototype of a camera-based visual assistance system. Its goal is to help users understand what a phone camera sees through object detection, text recognition, and, as development continues, spoken interaction and questions about previously observed scenes.

**Course:** Multimedia Database and Image Processing  
**University:** Université Antonine  
**Project deadline:** December 2, 2026  
**Status:** In development — WebRTC streaming, object detection, and OCR have been tested; the complete mobile-to-database-to-speech experience is not yet integrated.

> **Safety:** Walklin is an experimental assistant, not a navigation or collision-avoidance system. Object detections and recognized text can be inaccurate. It must never claim that a route or walking path is safe based on a camera image.

## Team and responsibilities

| Member | Primary responsibility                                                                                                            |
| ------ | --------------------------------------------------------------------------------------------------------------------------------- |
| Maher  | FastAPI backend, pairing/session authentication, WebRTC streaming, AI/vision processing and API integration                       |
| Mario  | React Native mobile app, React/Vite dashboard, accessibility, mobile text-to-speech and foreground wake-word integration          |
| Zeinab | PostgreSQL/pgvector multimedia data model, OpenCV frame selection/quality checks, CLIP embeddings, visual/text/temporal retrieval |

These are primary ownership areas; integration and testing are shared responsibilities.

## Current implementation

The following features have been implemented and manually tested on the backend:

- **FastAPI service** with versioned REST endpoints and interactive Swagger documentation.
- **Local pairing and authenticated sessions** using short-lived, single-use pairing codes and bearer tokens. The current in-memory pairing/session implementation is for development; it is not a production account or internet-facing security system.
- **WebRTC camera publishing** from a browser test client to the Python backend.
- **Live video relay** to a separate browser viewer for validating dashboard reception.
- **Frame sampling** from the active stream, retaining a small buffer of recent frames for AI processing.
- **YOLO11 Medium object detection** (`yolo11m.pt`) with object labels, confidence scores and pixel bounding boxes.
- **PaddleOCR multilingual text recognition** using `PP-OCRv5_mobile_det` and `latin_PP-OCRv5_mobile_rec`, tested on English/French text, an instruction manual, and a product label.
- **Basic OCR postprocessing** to exclude low-confidence regions from `combined_text` and improve reading order for simple two-column documents. Raw detected lines remain in the response.

### Still under development

- Production mobile and dashboard integration, including accessibility and text-to-speech.
- Voice input, wake-word behavior, and visual question answering.
- Multimedia persistence, embeddings, search, and retrospective/temporal queries.
- More robust OCR layout handling, performance optimization, automatic tests, retention/deletion controls, and deployment hardening.

## Mobile/web integration update — November 11, 2026

See [the integration report and setup guide](docs/mobile-web-integration.md) for configuration, automated results, Architecture V2 coordination, and the physical Android/browser checklist. The clients use only the Application Backend. Same-origin Vite development proxying is configured; direct cross-origin FastAPI access still needs Maher's approval of [the proposed CORS patch](docs/maher-cors-proposal.patch).

Synthetic backend video relay has passed automated testing. Physical-phone-to-browser moving video has **not** been verified in this integration pass.

## Architecture

```text
Phone app / browser test publisher
             |
             | WebRTC video
             v
       FastAPI backend
             |
     Stream management
       /           \
      v             v
Live viewer      Sampled frames
 / dashboard       /       \
                 v         v
              YOLO11    PaddleOCR
                 \         /
                  v       v
               JSON metadata
                     |
             Future multimedia DB,
             retrieval and speech layer
```

YOLO and OCR run on demand against recent sampled frames. Slow model inference is dispatched outside the FastAPI event loop; it can still compete for CPU resources. The current frame buffer is optimized for testing rather than small-print document capture.

## Technology stack

- **Backend:** Python 3.11, FastAPI, Uvicorn, aiortc, PyAV, NumPy
- **Object detection:** Ultralytics YOLO11 Medium, PyTorch (CPU tested)
- **OCR:** PaddlePaddle 3.2.0, PaddleOCR 3.x, CPU inference
- **Mobile (in progress):** React Native
- **Dashboard (in progress):** React + Vite
- **Multimedia layer (in progress):** PostgreSQL, pgvector, OpenCV, OpenCLIP

Ultralytics and other model/tool licenses must be reviewed before redistribution or commercial use. Model weights may require a download on first use.

## Development setup — Windows / PowerShell

The backend has been tested locally with **Python 3.11**. Open a terminal at the repository root.

### 1. Create and activate a virtual environment

```powershell
cd backend
py -3.11 -m venv .venv
.\.venv\Scripts\Activate.ps1
python --version
```

If a valid `backend/.venv` already exists, activate it instead of recreating it.

### 2. Install backend dependencies

The repository contains `backend/requirements-lock.txt`, generated from the working Windows virtual environment with `pip freeze`. It is a **platform-specific environment snapshot**, not yet a tested cross-platform lockfile.

```powershell
python -m pip install --upgrade pip
python -m pip install -r requirements-lock.txt
python -m pip check
```

PaddlePaddle CPU and PyTorch CPU wheels can have platform/index-specific installation requirements. If the lockfile installation fails, match Python 3.11 and the appropriate official CPU wheel source rather than silently switching to unrelated versions. The existing development machine installed PaddlePaddle CPU with:

```powershell
python -m pip install paddlepaddle==3.2.0 -i https://www.paddlepaddle.org.cn/packages/stable/cpu/
```

Do not commit `.venv`, generated model weights, credentials, or downloaded model caches.

### 3. Start the backend

From the `backend` directory, with the virtual environment activated:

```powershell
python -m uvicorn app.main:app --reload
```

Useful local URLs:

- Health check: `http://127.0.0.1:8000/api/v1/health`
- Swagger API: `http://127.0.0.1:8000/docs`
- Development camera publisher: `http://127.0.0.1:8000/dev/webrtc-test`

The development test pages are **not** the final mobile app or dashboard. Additional viewer test routes, when enabled in the backend, are only for relay debugging.

### 4. Pair a client and start a camera session

1. Locate the current pairing code in the FastAPI terminal. Codes are single use and expire.
2. Open the development camera page, pair as the publisher, allow camera access and start a session.
3. Keep the camera streaming. Confirm that the frame counters increase and copy the current `session_id`.
4. In Swagger, use `POST /api/v1/pairing/exchange` with a **new** pairing code to obtain a dashboard bearer token, and click **Authorize**.
5. Use the active session ID with the vision endpoints below.

A backend restart clears the current in-memory sessions and pairing credentials. After changing Python files with `--reload`, reconnect and pair again.

## Vision API

Both endpoints require an authenticated client and an **active** session with a recent sampled frame. Test them using Swagger after pairing.

| Method | Endpoint                                      | Purpose                                        |
| ------ | --------------------------------------------- | ---------------------------------------------- |
| `POST` | `/api/v1/vision/sessions/{session_id}/detect` | Detect objects in a recent video frame         |
| `POST` | `/api/v1/vision/sessions/{session_id}/ocr`    | Recognize visible text in a recent video frame |

### Object detection response

YOLO11 Medium returns metadata including:

```json
{
  "session_id": "<active-session-id>",
  "captured_at": "2026-11-01T16:00:00Z",
  "model": "yolo11m.pt",
  "inference_ms": 1100.0,
  "image_width": 640,
  "image_height": 480,
  "objects": [
    { "label": "person", "confidence": 0.92, "bbox_xyxy": [80, 120, 560, 470] }
  ]
}
```

The sample values are illustrative. Confidence scores are **model scores, not a guarantee of correctness**. The detector recognizes a limited set of pretrained categories and may produce false positives.

### OCR response

PaddleOCR returns line-level text and a best-effort reading-order string:

```json
{
  "session_id": "<active-session-id>",
  "captured_at": "2026-11-01T16:00:00Z",
  "detection_model": "PP-OCRv5_mobile_det",
  "recognition_model": "latin_PP-OCRv5_mobile_rec",
  "inference_ms": 1500.0,
  "image_width": 640,
  "image_height": 480,
  "lines": [
    {
      "text": "BIBLIOTHÈQUE",
      "confidence": 0.99,
      "bbox_xyxy": [90, 80, 370, 125]
    }
  ],
  "combined_text": "BIBLIOTHÈQUE"
}
```

`lines` keeps the extracted OCR predictions, while `combined_text` applies confidence filtering and a simple positional reading-order heuristic. The latter is **not a complete document-layout engine**, and text may be misread even at high confidence.

### Current CPU performance observations

Measured on one development laptop; these are not latency guarantees:

| Task                                        | Observed approximate warm inference |
| ------------------------------------------- | ----------------------------------- |
| YOLO11 Medium, single frame                 | ~1.1–1.2 seconds                    |
| Optimized OCR, simple synthetic image       | ~0.52 seconds                       |
| OCR, product packaging through webcam       | ~1.4–1.5 seconds                    |
| OCR, dense two-column manual through webcam | ~7–15 seconds                       |

First requests may be slower because models initialize or download. Detailed OCR can also be limited by image resolution, motion blur, lighting, and document layout.

## Manual tests

From the `backend` directory:

```powershell
python tests/manual/test_ocr.py
```

This creates a temporary image with English and French text, runs PaddleOCR several times, and prints initialization and inference timings. The test currently uses a Windows Arial font path.

For end-to-end video testing, start the backend, pair the development WebRTC publisher, and use `/docs` to call the object detection and OCR endpoints while the webcam is streaming.

The `app/static/` HTML pages are temporary developer test interfaces; they are not intended to ship as a user-facing feature.

## Privacy, security, and accessibility

- The current implementation is **local-development-first**. Do not expose pairing, camera, or vision routes publicly without stronger authentication, authorization, transport encryption, and configuration review.
- Frames and recognized content can contain personal or sensitive information. Database storage, a 24-hour default retention policy, and manual deletion are planned but must not be described as implemented until tested.
- Detection output is assistive context only. Never use it to make definitive safety or obstacle-clearance claims.
- The final user experience should support accessible controls, spoken output, explicit consent for any optional cloud processing, and English/French interaction.

## Collaboration and branches

We use **GitHub Desktop** for everyday Git operations.

- `main` — stable reviewed milestone/demo branch (two required approvals configured where repository enforcement is supported).
- `develop` — shared integration branch.
- `feature/maher-backend-ai` — backend and AI work.
- `feature/mario-mobile-web` — mobile and dashboard work.
- `feature/zeinab-multimedia` — multimedia database and image processing work.

Work on your feature branch, test it, commit, and merge into `develop` for integration. Keep `main` reserved for stable, reviewed work. Avoid committing local settings, `.env` files, tokens, caches, Python environments, or model weights.

## Development notes

This README describes the implementation as of **November 1, 2026**. Update it when an endpoint, model, setup requirement, or integration status changes. The source code and `/docs` are the reference for the latest API parameter schemas.
