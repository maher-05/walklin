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

`cloud_consent` defaults to `false`. When set to `true`, every
camera-based `/ask` request attempts Gemini **first** (when that provider is
configured); if cloud inference fails, local YOLO/OCR is attempted. When
`cloud_consent` is `false`, no image is sent to Gemini and the local
intent router chooses a supported capability. No background inference is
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
`local_fallback`, or `unsupported`.

### Local intent policy

The local router **does not match a growing list of full spoken questions**.
It recognizes limited *tasks*:

- Read visible writing: `local_ocr`.
- Count or check the presence of a supported named object: `local_yolo`.
- Other camera-scene questions, regardless of wording: **grounded YOLO
  object summary**. This is the *default*, including questions like
  "What's happening around me?" or "What can you see in front of me now?"
- Safety, identity, navigation, distance and clearly nonvisual
  knowledge requests are explicitly unsupported locally. They must not be
  answered by inventing details from YOLO bounding boxes.

A general scene reply only lists detected objects; it is **not** a visual
language model interpretation and cannot establish actions, safety, identity,
precise distance or navigation. The `uncertainty` field describes the evidence
available, and `cloud_used` is accurate for each request.

The app should persist the user's cloud consent choice in Settings (default
OFF) and pass it for every typed, manual-voice or hands-free question; this
frontend integration is Mario's responsibility.

### Previous scenes / Image Retrieval

Historical temporal questions such as "Where did I last see my bottle?"
or "What did I see earlier?" are handled **before** Gemini/live-frame
routing. Responses use `capability="history_search"`,
`provider="local_history"`, `cloud_used=false`,
`uncertainty="confirmed|uncertain|no_evidence"` and a
`history_results` array with protected historical JPEG paths.

This requires the phone's persistent **Image Retrieval** Settings toggle
to be enabled and the authenticated phone to own indexed earlier sessions.
It does **not** consult an unrelated phone's frames. When the camera/session
is inactive, clients should use `POST /api/v1/mobile/history/search` instead.

See [Image Retrieval contract](image-memory-handoff.md).
Only new opt-in sessions are automatically indexed; legacy data remains
unowned unless explicitly verified and imported.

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
