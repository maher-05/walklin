# Walklin AI integration contract discussion

**For Maher — 14 November 2026. Status: requirements awaiting approval.**

Phase 7 uses the five implemented Application Backend routes in commit
`b8ec5b5`. See [Phase 7 frontend AI integration](./phase7-frontend-ai.md)
for the current contracts and deployment dependencies. The proposal below
records the earlier state of the project.

This document distinguishes existing public API contracts from missing AI capabilities. Sections B–D are **PROPOSED — NOT IMPLEMENTED**. They are not an OpenAPI specification, approved JSON schema, endpoint reservation or promise of available AI functionality. No frontend calls those capabilities, and no backend/AI Engine code was changed in this preparation.

## A. Existing implemented behavior

Source of truth: `backend/app/main.py`, `backend/app/api/{pairing,sessions,dashboard_links,webrtc}.py`, `backend/app/core/{auth,dashboard_links}.py`, `backend/docs/dashboard-linking.md`, and the existing frontend API clients. All routes below have the `/api/v1` prefix.

| Method and path | Existing input/output | Existing access |
| --- | --- | --- |
| GET `/health` | `service`, `status`, `version` | No bearer required; reachability only |
| POST `/pairing/exchange` | `pairing_code`, `device_name`, `client_type`; returns `access_token`, `token_type`, `expires_in_seconds`, `device_id` | Fresh six-digit single-use server pairing code; mobile/dashboard roles |
| POST `/sessions` | `device_id`, `language` (`en`/`fr`), `source_type: phone`; session record | Mobile bearer; device must match authenticated owner |
| GET `/sessions/{session_id}` | Session record: session/device IDs, language, source, status, start/end timestamps | Owning mobile or actively linked dashboard; unrelated dashboard receives non-enumerating 404 |
| POST `/sessions/{session_id}/end` | Ends session and streaming; returns session record | Owning mobile only |
| POST `/webrtc/offer` | `session_id`, `role` (`publisher`/`viewer`), `type: offer`, `sdp`; returns `type: answer`, `sdp`, optional `viewer_id` | Mobile owner publishes; linked dashboard views; active session required |
| GET `/webrtc/sessions/{session_id}/stats` | Connection state, received/sampled/buffered frame counts, viewers, latest frame timestamp | Owner or authorized dashboard |
| DELETE `/webrtc/sessions/{session_id}/viewers/{viewer_id}` | Disconnects this viewer; 204 | Dashboard bearer; cannot remove another dashboard's viewer |
| POST `/dashboard/link-requests` | Request ID, eight-digit approval code, expiry and pending status; 201 | Dashboard bearer |
| GET `/dashboard/link-requests/{request_id}` | Request ID, status, expiry, optional link ID | Requesting dashboard |
| POST `/mobile/dashboard-links/preview` | `approval_code`; returns request/dashboard IDs, unverified dashboard name, expiry, pending status | Mobile bearer; **does not authorize** |
| POST `/mobile/dashboard-links/approve` | Same code; active link record; 201 | Same mobile must have successfully previewed and explicitly approved |
| GET `/mobile/dashboard-links` | `links` containing dashboard identity labels, link IDs, approval timestamps and active status | Owning mobile |
| GET `/dashboard/links` | `links` containing phone identity labels, link IDs, approval timestamps and active status | Dashboard's own links |
| DELETE `/mobile/dashboard-links/{link_id}` | Revokes link and closes affected viewers; 204 | Owning mobile; does not end publisher or other dashboards' viewers |
| GET `/dashboard/active-sessions` | `sessions`: session/link IDs, phone name, start time, language, `stream_state` (`ready`/`waiting_for_publisher`) | Dashboard; only actively linked phones' active sessions |

Development-only HTML viewer pages also exist. They are not AI/media upload endpoints.

Authentication is bearer-based, not a login/account system. Server pairing codes expire after ten minutes; tokens after eight hours. Eight-digit dashboard approval codes expire after three minutes. These registries, sessions and links are in-memory; a server restart invalidates them. Current link lists contain active authorizations; revocation removes them. Current request statuses are pending/approved/expired/cancelled, not a new invented AI status model. Existing errors use both string `detail` values and structured link errors; there is no universal AI error schema yet.

The mobile publisher captures video only (rear camera initially, 640×480 at 15fps constraints) and can switch the same live track between lenses. The backend relays video and maintains bounded sampled frames internally. `docs/multimedia-integration-adapter.md` describes an optional, disabled-by-default internal adapter and mock repository; neither is an AI implementation or a public frame-fetch API. Current sampling is bounded to at most once per second and no larger than 640×480. Whether that image quality is adequate for OCR must be measured, not assumed.

Microphone recording is a separate local Expo tool, not a WebRTC audio publisher. Questions are local persisted drafts; there is no submitted-question or answer history. Expo speech reads caller-supplied real text locally.

## B. Missing capabilities

There is no implemented public OCR request/result, detection request/result, visual question submission/answer, audio upload/transcription, AI progress transport, AI job cancellation or backend speech endpoint. There is no approved AI JSON schema, job identifier, frame identifier exposed to clients, inference timeout, retry/idempotency policy or AI result retention contract. The frontend must not derive any of these from private-engine internals.

The existing session ID is application session context, the link ID is dashboard authorization context, and the viewer ID owns one media viewer. None is an AI request/job ID. Approval request IDs must never be reused as inference IDs.

## C. Proposed requirements — NOT IMPLEMENTED

These recommendations intentionally do not assign public URLs or invent concrete request/response objects. Maher should choose routes, Pydantic models and status codes, then provide validated examples/OpenAPI before frontend adapters are connected.

### OCR

- **Initiation:** explicit owner action, associated with the current application session. Decide whether OCR is one-shot or a separately consented continuous mode; do not run continuous inference by default.
- **Image source:** prefer backend selection from the already authorized stream if adequate. Define fresh-frame age, selection timestamp, orientation, dimensions and behavior when no frame exists. If full-resolution still upload is necessary, define content type, size/resolution limits, upload transport and ownership; no upload exists today.
- **Auth/ownership:** mobile bearer plus owning active session. Decide whether dashboards may initiate OCR or merely read permitted results; existing camera-view permission is not automatic AI/media-storage consent.
- **Result requirements:** recognized text, result language (if detected), source capture time and session correlation. Decide whether layout regions, reading order and confidence are supported. Empty text must differ from inference failure. Units/coordinate origin must be specified if regions are returned.
- **States/errors:** distinguish no publisher/frame, stale frame, poor image quality, no text, ended session, denied/expired access, rate limit, service unavailable and inference failure.
- **Timeout:** specify a bounded processing deadline. Current mobile general requests time out after 20s; use a confirmed asynchronous job contract if inference can exceed that budget. Decide retry safety and cancellation semantics before enabling buttons.

### Object detection

- **Request:** explicit action or approved sampling mode tied to the owning active session; specify single-frame versus temporal behavior and work limits.
- **Frame/context:** reuse backend frames if suitable; return or otherwise correlate the precise frame used. Define orientation, coordinate space, frame age, and session-end behavior.
- **Result requirements:** object labels, label language, bounding regions if supported, confidence scale/range and model/version metadata only if available. Define whether absent/low-confidence detections are returned and whether thresholds are backend-owned.
- **Honesty/errors:** no detections is a valid result; distinguish it from no frame, overload, timeout and engine failure. Do not describe confidence as certainty or infer distances/hazards from unsupported model output. Decide rate limits and authorization as for OCR.

### Visual question answering

- **Submission:** send an explicitly submitted typed question through the Application Backend, associated with an authorized session and selected/fresh frame. Local saving must never submit automatically. Specify text length, whitespace/empty validation and supported languages.
- **Correlation:** decide the request identifier, session/frame association, timestamps and how retries are deduplicated. It must be possible to reject a late answer for a stopped/replaced session or cancelled operation.
- **Response:** actual answer text and its language; define whether OCR/detection context is attached and how uncertainty/no-answer is represented. Do not invent confidence scores if the model does not provide calibrated ones.
- **Delivery:** choose bounded synchronous response or an asynchronous job with approved status/result retrieval. If using SSE/WebSocket/polling, specify authentication, event ordering, terminal states, reconnection, expiry and access revocation.
- **Cancellation:** define whether the backend stops compute, abandons delivery, or only acknowledges client abandonment. Client `AbortController` cancels waiting; it cannot promise server inference cancellation. Define any cancel-vs-complete race, idempotency and resource cleanup.
- **Errors:** distinguish validation, unauthorized ownership, expired/revoked access, unavailable frame, busy/rate limit, service unavailable, timeout and model failure. Specify which requests may be retried without duplicate processing.

### Speech-to-text

- **Transport:** recommend bounded file upload for the first implementation, rather than new live audio streaming. Existing WebRTC is video only. Confirm whether audio is uploaded multipart or another approved encoding; no frontend upload should be added before approval.
- **Formats:** confirm MIME, codec, extension, sample rate, channel count and size. The current local recorder uses Expo HIGH_QUALITY; Android preset configuration uses M4A/AAC, but effective device output should be verified. Backend acceptance must not be assumed from that preset.
- **Limits:** agree on duration and bytes. The local UI currently stops at 120s; that is not an accepted server limit. Specify server enforcement and invalid/truncated/unsupported audio behavior.
- **Languages:** explicit `en`/`fr` preferences; decide auto-detection, supported regional variants and how language mismatch is reported.
- **Auth:** owning mobile bearer; decide whether an active camera session is mandatory. Do not authorize uploads just because a dashboard can view video.
- **Transcript:** text, result language, final/partial distinction and timestamps only if supported. Empty/silent audio must be distinguished from errors. Decide whether transcript editing produces a local draft or an explicit question submission; transcription must not silently invoke VQA.
- **Failures/retention:** denied microphone is local feedback; server must define invalid audio, silence, duration/size rejection, unavailable language/model, timeout and deletion/retention. No transcript or recording upload is currently sent.

### Text-to-speech

Recommend retaining local Expo speech initially. It already supports available English/French voice selection, speed, Stop, replay, native-length-bounded text chunks and interruption fencing. No network voice API is needed for those tools.

Frontend should speak actual received answer text only after current session/request checks and according to voice-feedback settings. Returned answer language must be explicit; UI language changes must not silently relabel an answer. Missing local voices should remain an honest unavailable state. Preserve audio recording/playback conflict guards.

If backend-generated audio is necessary later, agree on consent, formats, streaming/download, authenticated URLs (no tokens in URLs), retention, playback cancellation and voice preferences. This is a separate capability, not implicitly authorized here.

### Security and lifecycle requirements

| Topic | Proposed requirement awaiting approval |
| --- | --- |
| Authentication | Reuse Application Backend bearer validation; never expose private AI credentials to either frontend |
| Session ownership | Validate ownership/session state at submission and result retrieval; never trust submitted device IDs alone |
| Dashboard permissions | Explicitly decide initiate/read/download permissions and consent; retain non-enumerating access failures and immediate revocation checks |
| Token expiry | Define behavior if credentials expire during processing; no bypass, automatic token creation or unauthorized result delivery |
| Rate limits | Bound requests, concurrency, queued work, uploaded bytes and inference time per authenticated owner; document retry-after semantics |
| Media handling | Keep engine access server-side; validate media content and avoid logging raw frames/audio, sensitive text, codes, tokens or private media URLs |
| Storage | Define transient vs durable storage, retention/deletion timing, encryption/access policy, and handling of work finishing after session closure |
| Errors | Stable machine-readable classification plus safe display information; do not echo secrets or raw engine traces. Agree on retryability and diagnostics IDs |
| Retry/idempotency | Agree on submission deduplication before frontend retry; timeout is not proof that a mutation was not processed |
| Cancellation | Distinguish UI cancellation, HTTP disconnect and confirmed server job cancellation; fence stale results by request/session identity |
| Session end/revocation | Define whether pending work is cancelled and results discarded; never reassign results to another session or newly paired browser |

No bearer refresh or AI job cleanup endpoint is assumed. Existing in-memory development auth is not production identity/storage.

## D. Questions for Maher and delivery checklist

1. Which first capability will be delivered, and which client roles may submit/read its results?
2. Can inference use the sampled WebRTC frames, or is an approved still-image upload required? What frame quality/age/coordinate rules apply?
3. Synchronous or asynchronous delivery? What are the routes, request/result/error models, time budgets and terminal states?
4. How are request/session/frame identity, duplicate submission, retries, cancellation and late completion represented?
5. Which audio formats, English/French variants, duration/byte limits and transcript behaviors will STT support?
6. Does the backend return plain answer text for local Expo speech, or is remote audio truly necessary?
7. What consent, retention, media deletion, rate limiting, access revocation and token-expiry behavior will apply?
8. Can Maher supply OpenAPI plus sanitized successful/empty/error examples and a local integration test environment? Include ownership denial, expiry, revocation, no publisher, stale frame, timeout/cancellation and duplicate-request cases.

After approval, connect a frontend adapter to the Application Backend only, map actual responses into presentation states, keep local drafts distinct from submitted questions/results, and enable each feature only after integration/security tests. Do not activate `OperationFeedback` as an AI screen until real processing exists. Never ship test fixtures as assistant answers.
