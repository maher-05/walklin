# Walklin backend handoff for Maher

The mobile client sends typed and transcribed questions to the owner-authenticated Application Backend. A camera publisher works without a dashboard viewer in the local compatibility test. The approved demonstration topology is a standalone phone and dashboard on the same trusted Wi-Fi as Maher's backend. Representative AI results still require device acceptance.

## Start the approved LAN backend

Use a backend host reachable from the phone and dashboard on the same trusted
Wi-Fi. Backend port 8000 is the project default; select another available port
with `-BackendPort` when needed. Read the current host address from the
launcher and enter `http://<BACKEND-LAN-IP>:<BACKEND-PORT>/api/v1` in the
phone's Backend Connection settings. Never bake a developer-specific LAN IP
into the standalone APK.

Maher controls the existing hybrid launcher from the repository root:

```powershell
.\scripts\start-hybrid.ps1 -Mode Restart
.\scripts\start-hybrid.ps1 -Mode Status
```

The hybrid runtime uses the persistent PostgreSQL multimedia store. Automatic
OCR/YOLO analysis is bounded and controlled by
`WALKLIN_AUTO_ANALYSIS_ENABLED`; OpenCLIP indexing is separately controlled
by worker availability, the Image Retrieval owner setting, and runtime
configuration. Verify current settings before a demonstration. LAN HTTP is
unencrypted and intended only for trusted Wi-Fi. The API transport restricts
HTTP to literal private IPv4 hosts and rejects redirects.

Accept when the installed standalone phone pairs, creates and ends an owned session, reaches health and `/ask`, and publishes video over the same Wi-Fi without USB, ADB reverse, Metro or an Expo server.

## Preserve existing same-LAN WebRTC

Keep the existing mobile publisher, aiortc backend signaling and authorized web viewer. Maher reports this topology previously passed Samsung LAN tests. Do not add STUN/TURN or alter signaling without a reproduced regression. Verify camera switching, reconnect, session shutdown and dashboard revocation on the same Wi-Fi.

## Unified Ask Walklin integration

The mobile production conversation now sends typed questions and Faster-Whisper transcripts through the authenticated `POST /api/v1/sessions/{session_id}/ask` endpoint. It submits `{ question, cloud_consent }`, defaults consent to false, and validates/preserves request ID, session ID, question, answer, language, capability, provider, uncertainty, cloud usage, processing duration and source-frame timestamp. It does not fall back to `/questions` or `/visual-questions` when `/ask` fails.

The frontend handles documented authentication, stale/missing frame, busy, inference unavailable and timeout statuses. Please confirm the deployed service exposes the documented `/ask` contract and returns stable error details for session-ended versus frame-unavailable 409 responses. Real inference acceptance still requires representative local YOLO, OCR, unsupported-scene and consented cloud cases, including worker timeout investigation.

Cloud consent is a one-question opt-in, sent only as `cloud_consent: true` after explicit user action. The backend keeps object detection and OCR local and uses Gemini only with consent.

## Historical Memory mobile contract

The mobile client registers or re-authenticates the persistent identity via
`POST /api/v1/memory/identity`. The high-entropy secret and owner ID remain in
Android secure storage and are scoped to the backend origin; normal bearer
renewal does not replace them. New sessions carry the memory owner headers.
Settings are read and written through `/api/v1/memory/settings`; Image
Retrieval defaults off. Historical `/memory/search` and `/memory/ask` work
without an active camera and present backend evidence, timestamps and
uncertainty without invented image previews or locations.

The setting controls retrieval/indexing, not captured-image deletion. Real
multimedia mode can persist accepted sampled JPEGs and derived OCR/YOLO data
while retrieval is off. Face blurring is best-effort privacy protection, not
an anonymity guarantee; retention/deletion remains a separate operational
policy. Do not reset the database or replace an existing memory identity.

## Preserve revocation and shutdown

Dashboard authorization is discovered through the linked phone and active session lists. Existing dashboard revocation closes matching viewers server-side and the web client also clears media when discovery detects removal. Keep that behavior under deployment. Coordinate an authenticated event channel only if the UI needs a faster reason than the existing poll and peer state changes provide. The phone locally clears its token when unpaired. The current client has no server-side phone-token invalidation operation.

Accept when ending a session closes all attached media, revocation closes only the affected dashboard and a revoked browser cannot reconnect. Confirm what server-side phone unpair should do to outstanding tokens and links before adding that contract.

## Measure response latency

The client can log opt-in turn durations using `EXPO_PUBLIC_WALKLIN_TIMING=1` in development. Use the existing request processing durations and agree on how to measure camera ingest, queueing and provider latency before adding response fields. Record cold and warm timings using the same scene and utterance on the demonstration Wi-Fi, and leave raw media and credentials out of logs.
