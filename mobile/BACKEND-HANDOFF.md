# Walklin backend handoff for Maher

The mobile client sends typed and transcribed questions to the owner-authenticated Application Backend. A camera publisher works without a dashboard viewer in the local compatibility test. Production acceptance depends on remote HTTPS, cross-network WebRTC and representative AI results.

## Deploy HTTPS and verify handset connectivity

Provide the exact HTTPS Application Backend base URL ending in `/api/v1` for staging and production. Keep the OCR, detection, transcription and any cloud credentials on the backend side. The dashboard can use a same-origin API proxy. For separate origins, configure specific dashboard origins and verify CORS preflights for authorization, JSON and viewer teardown. The compatibility test exercises a preflight that currently returns 405 on the unconfigured app.

Accept when a standalone phone can exchange the six-digit code, receive a token, create and end an owned session, and reach health over Wi-Fi and mobile data. Verify the browser separately from its intended origin.

## Verify WebRTC through NAT and relay fallback

The mobile publisher, browser viewer and FastAPI aiortc peer currently use empty ICE server lists. The existing `POST /api/v1/webrtc/offer` exchange negotiates both roles. At minimum, the deployed aiortc instance needs advertised UDP candidates and an actual reachable media path. If deployment testing requires TURN, coordinate an authenticated, short-lived ICE configuration that works for both roles. Keep long-lived relay credentials server-side.

Accept when the phone publishes from mobile data to the backend, the backend samples its first frame without a viewer, and an authorized browser on a separate network receives live video. Verify relay fallback and viewer closure after revocation.

## Extend local question coverage

`POST /api/v1/sessions/{session_id}/transcribe` accepts the current multipart recording. `POST /api/v1/sessions/{session_id}/questions` accepts the recognized or typed text and uses the current session’s sampled frame. `backend/app/api/questions.py` recognizes a bounded vocabulary and restricts presence and count label matching to cup, laptop and person. Scene questions such as “What’s in front of me?” may reach the unsupported branch, and chair questions need expanded coverage. Preserve the useful uncertainty fields and avoid turning weak detections into claims about absence or safety.

Discuss extending the existing question contract to cover natural English and French scene, OCR, presence and counting prompts. The backend should select the capability and return a concise answer based on a fresh frame. Accept with a controlled set of visible text, people and common objects, including stale-frame, ambiguous-scene and unsupported-language cases. Verify each answer and its uncertainty against the known frame.

## Preserve explicit cloud consent

The existing `POST /api/v1/sessions/{session_id}/visual-questions` handles a separately authorized request using `cloud_consent`. The frontend normally uses `/questions` and calls the visual route only after explicit one-request opt-in. If both routes are eventually unified, coordinate the consent and response contract before changing clients.

Accept when outbound Gemini requests occur only for authorized visual requests, missing consent uses local capabilities, cloud failures preserve local fallback, and the backend reports whether cloud processing occurred.

## Preserve revocation and shutdown

Dashboard authorization is discovered through the linked phone and active session lists. Existing dashboard revocation closes matching viewers server-side and the web client also clears media when discovery detects removal. Keep that behavior under deployment. Coordinate an authenticated event channel only if the UI needs a faster reason than the existing poll and peer state changes provide. The phone locally clears its token when unpaired. The current client has no server-side phone-token invalidation operation.

Accept when ending a session closes all attached media, revocation closes only the affected dashboard and a revoked browser cannot reconnect. Confirm what server-side phone unpair should do to outstanding tokens and links before adding that contract.

## Measure response latency

The client can log opt-in turn durations using `EXPO_PUBLIC_WALKLIN_TIMING=1` in development. Use the existing request processing durations and agree on how to measure camera ingest, queueing and provider latency before adding response fields. Record cold and warm timings using the same scene and utterance. Compare Wi-Fi with mobile data and leave raw media and credentials out of logs.
