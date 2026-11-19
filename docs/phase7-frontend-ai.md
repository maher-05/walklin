# Walklin V3 — Phase 7 frontend AI integration

The contract is the Application Backend at `b8ec5b5`. Each route below is
a bearer-authenticated POST under `/api/v1/sessions/{session_id}` and
requires the owning mobile device and an active session. Camera actions
use the latest backend sample, limited to a five-second age. Audio
transcription requires an active session but does not use a camera frame.

| Route | Submission | Frontend result | Runtime dependency |
| --- | --- | --- | --- |
| `/ocr` | No body | Recognized text or empty state, with local Expo Speech in the response language when enabled | Private PaddleOCR worker, Latin OCR models and shared engine token |
| `/objects` | No body | Accessible label and model-confidence list, or empty state | Private YOLO worker, model weights and shared engine token |
| `/questions` | JSON `question`, 1–300 characters | Grounded answer about text or supported objects, including deterministic object descriptions | OCR or YOLO, depending on the question |
| `/visual-questions` | JSON `question` and per-request `cloud_consent` | Visual answer or scene description with image-only limitations | Configured local visual provider/model, or Gemini SDK, key, model and explicit per-request consent |
| `/transcribe` | Multipart `audio`, native M4A sent as `audio/mp4` | Transcript or no-speech state. Copy into the question field, edit, and submit separately | Private Faster-Whisper worker, decodable audio, model and shared engine token |

The mobile view shares the existing camera session and local recorder.
Instance identity, request identity, bearer ownership, session identity
and background handling fence late results. Requests have client deadlines
of 25 seconds for OCR, objects and grounded questions, 50 seconds for
visual inference and 60 seconds for transcription, including upload.
Cancellation stops the client from waiting. Retries are explicit. Visual
requests resubmit through their action buttons so Gemini consent is
collected again. Session language is fixed when the phone starts the session.
The UI keeps English and French wording, and labels without a known French
equivalent retain the model's label.
Automatic OCR speech is transient and leaves the local speech replay buffer
unchanged.

The dashboard continues to show the authorized live camera and session
language. The backend offers no dashboard AI results route, model readiness
endpoint, inference cancellation endpoint or idempotency key. General
health only confirms Application Backend reachability. The phone reports
worker/provider unavailability when the backend returns it. No frontend
configuration contains worker URLs or credentials.

## Deployment and device checks

The [Phase 7.5 Samsung runbook](./phase75-samsung-test.md) covers LAN startup
and the on-device smoke test.

- Maher owns worker startup, tokens, models/weights, Gemini configuration
  and quota, and worker readiness. Follow the repository README for the
  runtime setup. The two legacy backend compatibility cases also need
  dashboard-link approval fixtures.
- Verify Samsung/Android WebRTC sample freshness and image quality, native
  multipart M4A decode, actual English and French voice output, TalkBack
  announcements, and stopping or backgrounding during requests.
- Verify the configured real providers with representative English and
  French images, questions and recordings. Backend tests can mock the
  worker boundary. Optional database-backed streaming uses its separate
  PostgreSQL integration environment.
