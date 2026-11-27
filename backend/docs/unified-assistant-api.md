# Unified assistant API

The mobile client may use the authenticated endpoint below after it has an
active camera session. This is a backend-owned contract; the existing OCR,
objects, questions, visual-questions, transcription and multimedia-search
routes remain available for compatibility.

## `POST /api/v1/sessions/{session_id}/ask`

Requires the owning mobile client's bearer token:

```json
{
  "question": "What objects do you see?",
  "cloud_consent": false
}
```

`cloud_consent` defaults to `false`. A frame may be sent to the configured
Gemini provider only when it is explicitly `true`. Object and text questions
remain local and do not require cloud consent. No background inference is
started merely because a session is active.

Successful response:

```json
{
  "request_id": "...",
  "session_id": "...",
  "question": "What objects do you see?",
  "answer": "I can detect: laptop, cup.",
  "language": "en",
  "capability": "object_detection",
  "provider": "local_yolo",
  "uncertainty": "detections",
  "cloud_used": false,
  "processing_ms": 1234.5,
  "source_frame_captured_at": "2026-01-01T12:00:00Z"
}
```

Capabilities are `object_detection`, `ocr`, `visual_question`,
`local_fallback`, or `unsupported`. A cloud-denied general scene question is
handled by the existing honest local fallback; it does not fabricate a VLM
answer. Answers include uncertainty and must not be treated as navigation or
safety guarantees.

Common errors:

- `401`: bearer token missing, expired, or invalid.
- `403`: token is not the owning mobile client.
- `409`: session ended, no sampled frame, or the latest frame is stale.
- `429`: the selected inference flight gate is busy.
- `502`: inference failed.
- `503`: required worker/provider is unavailable.
- `504`: inference timed out.

The recommended mobile state flow is `idle → submitting → success`, with
separate `busy`, `timeout`, `unauthorized`, `stale_frame`, and `unavailable`
messages. Cancelled requests should be ignored by the client; cancellation
does not authorize a stale response to update a newer session.
