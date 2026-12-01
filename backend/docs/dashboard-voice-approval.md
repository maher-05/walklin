# Dashboard voice approval — session-free backend contract

Applies to branch `feature/maher-backend-ai`. This is an **explicit
two-utterance phone-controlled** dashboard approval/rejection API. It works
without an assistant session, camera stream, or `session_id`. It **never**
grants dashboard access based only on a single transcription.

## Prerequisites

1. The phone obtains a **mobile-only bearer token** using
   `POST /api/v1/pairing/mobile/auto-enroll`.
2. A dashboard requests access using the code-free flow documented in
   `backend/docs/accessible-pairing-handoff.md`.
3. The phone polls `GET /api/v1/mobile/dashboard-connection-requests`, finds
   the *specific* request ID and dashboard name, and announces or displays
   that request. It must explicitly start a microphone recording for that
   pending request (NOT a background ambient listener).

Each request expires after **2 minutes**. The phone's authenticated
`device_id` must match the selected request's `target_mobile_id`. No
browser request secret, camera session or dashboard token may be passed to
these endpoints.

## 1. Interpret an explicit decision phrase (never authorizes)

`POST /api/v1/mobile/dashboard-connection-requests/{request_id}/voice/interpret`

- Authentication: `Authorization: Bearer <MOBILE_ACCESS_TOKEN>`.
- Content-Type: `multipart/form-data`.
- Multipart fields:
  - `audio`: a recorded voice command, an audio file, 1 byte to 4 MiB.
  - `language`: `en` (default) or `fr`.
- Accepted audio MIME: `audio/webm`, `audio/wav`, `audio/x-wav`,
  `audio/wave`, `audio/ogg`, `audio/mpeg`, `audio/mp4`.
- No `session_id` and **no camera activation**.

Example (voice transcript after processing: *"Approve this dashboard request"*):
```json
{
  "request_id": "dar_...",
  "status": "awaiting_confirmation",
  "recognized_action": "approve",
  "confirmation_id": "vc_<opaque-random>",
  "confirmation_expires_at": "2026-11-28T12:00:30Z",
  "reason": null,
  "transcript": "Approve this dashboard request."
}
```

No link is created, and the dashboard's claim still returns
`{"status":"pending","credentials":null,"link_id":null}`.

If speech is ambiguous, unknown, unsupported, has weak Whisper evidence or
is missing worker quality metadata, return **HTTP 200**:
```json
{
  "request_id": "dar_...",
  "status": "uncertain",
  "recognized_action": null,
  "confirmation_id": null,
  "confirmation_expires_at": null,
  "reason": "low_evidence",
  "transcript": "..."
}
```
`reason` is `low_evidence` or `unrecognized`. The phone must **not**
approve or reject the request when `status="uncertain"`. Offer a retry or
accessible buttons instead.

### Recognized intent grammar (explicit commands only)

Examples: "Approve this dashboard request", "Reject this dashboard request",
"Accept the connection request", "Deny dashboard access"; French: "J'autorise
cette demande", "Je refuse cette demande". Natural pronunciation variants
can be included, but **generic "yes", "okay", "no", silence, mixed approval and
rejection, negations, unrelated or multiple-action speech must never
authorize**.

The backend matches the complete normalized utterance, not just a keyword
substring; e.g., "don't approve this dashboard request" is NOT approval.

## 2. Confirm with a *second independent recording*

`POST /api/v1/mobile/dashboard-connection-requests/{request_id}/voice/confirm`

- Authentication: **same owning mobile bearer token**.
- Content-Type: `multipart/form-data`.
- Multipart fields:
  - `audio`: **new** recording of a matching confirmation command,
    1 byte to 4 MiB. The exact same audio bytes as the first command
    are rejected as `reused_audio` (this is not full replay protection).
  - `language`: same `en` or `fr` as first recording.
  - `confirmation_id`: opaque value returned from step 1. It is not
    human-readable, and the user never types/speaks it.
- Confirmation expires after **60 seconds** to accommodate CPU speech-recognition latency.
- Only explicit matching statements count:
  - Approval: "Confirm dashboard approval", "Confirm approval",
    "Je confirme l'autorisation".
  - Rejection: "Confirm dashboard rejection", "Confirm rejection",
    "Je confirme le refus".

Successful **approval**, HTTP 200:
```json
{
  "request_id":"dar_...",
  "status":"approved",
  "recognized_action":"approve",
  "link_id":"link_...",
  "reason":null,
  "transcript":"Confirm dashboard approval"
}
```

Successful **rejection**, HTTP 200:
```json
{
  "request_id":"dar_...",
  "status":"rejected",
  "recognized_action":"reject",
  "link_id":null,
  "reason":null,
  "transcript":"Confirm dashboard rejection"
}
```

The backend revalidates the phone owner, pending request and unexpired
confirmation **after** speech recognition, then calls the existing atomic
`approve` or `reject` method. Dashboard access is created only after
the second strong, matching utterance.

If confirmation is ambiguous, is byte-identical to the original audio or
does not match the first decision, it returns HTTP 200
`status="uncertain"` with `reason` equal to `low_evidence`,
`unrecognized`, `mismatched_confirmation`, or `reused_audio`. No
authorization or rejection occurs. The user may retry while the challenge
remains valid or use accessible Approve/Reject controls.

After a confirmed approval, the browser continues its normal
`POST /api/v1/dashboard/connection-requests/{request_id}/claim` with
its **private** `claim_secret` (never shown to phone), and may then view the
phone only through existing authorized WebRTC links. A duplicate voice
confirmation cannot authorize twice.

## Recognition evidence and uncertainty policy

The updated Faster-Whisper STT worker returns an optional additive field:
```json
{
  "text":"Approve this dashboard request",
  "language":"en",
  "status":"text_found",
  "model":"small",
  "recognition_evidence":{
    "segment_count":1,
    "min_avg_logprob":-0.15,
    "max_no_speech_prob":0.04,
    "max_compression_ratio":1.1,
    "duration_seconds":2.0
  }
}
```
The five metrics come from the STT engine. They are **NOT a calibrated
probability of correct transcription, NOT voice identity verification and
NOT a claim of certainty**. Each request must satisfy:
- `status=text_found` and nonempty text;
- expected `en`/`fr` language;
- 1 or 2 Whisper segments;
- dashboard voice uses the multilingual `small` model on CPU/int8; ordinary
  session transcription continues to use the configured default model;
- min segment `avg_logprob >= -0.70` for dashboard voice (ordinary routes and
  the model's own decoding fallback remain unchanged);
- max `no_speech_prob <= 0.25`;
- max compression ratio `<= 2.2`;
- audio duration between 0.4 and 12 seconds;
- all metrics present, finite and valid;
- full-utterance explicit intent/confirmation match.

These scores are heuristics, not calibrated correctness probabilities. The
`-0.70` dashboard-voice floor is a provisional value based on one labeled
Samsung recording: `small` transcribed the explicit command exactly at
`-0.637` while passing the other gates. The `base` model produced a false
transcription on that same clip. This one sample does not establish false
acceptance rates; retain the two independent utterances and exact phrase
classifier, and collect negative speech examples before treating this floor
as broadly calibrated. **Old worker images without the model override and
`recognition_evidence` fail closed.** No Gemini, YOLO or camera frame is
involved.

## Error codes

| HTTP | Condition | UI behavior |
| --- | --- | --- |
| 200 | `awaiting_confirmation`, `uncertain`, `approved` or `rejected` | Use returned state; never infer approval from the HTTP code alone |
| 401/403 | Mobile bearer missing/invalid, wrong role | Re-authenticate; do not authorize |
| 404 | Unknown request or request belongs to a different phone | Close prompt; do not reveal target phone |
| 409 | Request expired, rejected or already decided; invalid/expired confirmation | Close or refresh request; do not reuse recording |
| 413 | Empty audio or file larger than 4 MiB | Re-record shorter audio |
| 415 | Unsupported MIME | Record supported format |
| 422 | Invalid multipart fields or missing audio/form input | Correct client request |
| 429 | Too many voice attempts (6 per phone per minute) | Cooldown; keep buttons accessible |
| 502 | STT worker failed, including undecodable or invalid container | Offer retry/button |
| 503 | STT worker unavailable | Offer button, no automatic decision |
| 504 | STT timed out | Offer button, no automatic decision |

The existing phone-only touch endpoints remain the accessible fallback:
`POST /api/v1/mobile/dashboard-connection-requests/{request_id}/approve`
and `/reject` (no audio needed).

## Security and accessibility

- Keep everything on the **trusted LAN**; this project currently uses
  plaintext HTTP on LAN. Production needs HTTPS and stronger device identity.
- Whisper cannot prove **who** spoke. Nearby people, replayed recordings
  and compromised devices remain threats. The mobile app must initiate
  capture only when the **authenticated owner** is interacting with the
  **named** pending dashboard request. Two distinct commands and explicit
  confirmation reduce accidental activation but are not speaker authentication.
- Never allow ambient background microphone speech to authorize a dashboard.
  The app must display/speak the dashboard name and decision, then explicitly
  prompt for the second phrase. Do not infer "yes" from a conversational turn.
- Do not log/transmit audio, transcript, `confirmation_id`, browser claim
  secrets or bearer tokens to the dashboard or analytics. The authenticated
  phone response includes `transcript` only for local confirmation/accessibility.
- Do not silently resume camera/assistant sessions after any approval. The
  user controls camera activation, and link revocation always applies.
- Do not call the regular `/sessions/{session_id}/transcribe` endpoint for
  dashboard authorization. This voice flow is independent of assistant state.

## Build and test on Windows

From the repository root after pulling the branch:

```powershell
git pull --ff-only origin feature/maher-backend-ai
cd backend
.\.venv\Scripts\python.exe -m pytest tests -q
cd ..

# Required once because the STT worker's response schema was extended:
docker compose -f docker-compose.yml -f multimedia/docker-compose.yml --env-file docker/.env.docker build stt

.\scripts\start-hybrid.ps1 -Mode Restart
```

Tests: `backend/tests/test_dashboard_voice.py`. The voice endpoint and
router are backend-implemented; the physical phone recording UX and end-to-end
speech confidence acceptance must still be validated with Mario.
