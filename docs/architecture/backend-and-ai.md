# Backend and AI architecture

The FastAPI Application Backend is the only public API boundary. It owns
pairing, bearer authentication, sessions, dashboard linking, WebRTC
signaling, frame freshness checks, authorization, and coordination with
private inference workers.

## Services

| Service | Development location | Responsibility |
| --- | --- | --- |
| FastAPI | Windows, port 8000 | Public REST/WebRTC APIs and orchestration |
| PaddleOCR | Docker hybrid or Windows fallback, 8090 | OCR on an explicitly requested sampled frame |
| YOLO26n | Windows isolated environment, 8091 | Local object detection |
| Faster-Whisper | Docker hybrid or Windows environment, 8092 | Explicit audio transcription |
| Gemini | Server-side optional provider | Image question only with cloud_consent=true |

Mobile and dashboard clients never call private workers directly. Worker
tokens are server-side and shared between the corresponding client and
worker. Google Colab is a Qwen3-VL benchmarking environment only, not a
persistent application endpoint. Local Ollama remains optional.

## Gemini-first visual questions

The authenticated owning mobile submits a question with a fresh sampled frame.
When WALKLIN_VLM_PROVIDER=gemini and cloud_consent=true, the backend sends one
JPEG plus the submitted question to the configured official Google Gen AI SDK.
Successful responses report provider=gemini and cloud_used=true. Missing
consent never uploads an image; local OCR/YOLO fallback is used instead.
Provider failures are surfaced diagnostically and may use the existing local
fallback without fabricating an answer.

Answers remain image-grounded and must express uncertainty. They cannot claim
safety, distance, navigation, identity, or face-recognition guarantees.

## Current public AI routes

- POST /api/v1/sessions/{session_id}/ocr
- POST /api/v1/sessions/{session_id}/objects
- POST /api/v1/sessions/{session_id}/questions
- POST /api/v1/sessions/{session_id}/visual-questions
- POST /api/v1/sessions/{session_id}/transcribe

All routes enforce session ownership, active-session/fresh-frame rules, and
appropriate mobile authorization. See the generated FastAPI OpenAPI page and
the [dashboard linking reference](../../backend/docs/dashboard-linking.md).

## Boundaries

Frame sampling and multimedia persistence remain separate from inference
algorithms. A selected frame keeps its exact session and capture timestamp;
future OCR/YOLO persistence must use the committed frame ID, never a nearest
frame. The multimedia contract is documented in
[multimedia-database.md](multimedia-database.md).
