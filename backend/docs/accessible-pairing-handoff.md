# Walklin code-free connection: backend handoff to Mario

## Final user experience — no PINs, no six- or eight-digit codes

**Phone:** On app launch, auto-enroll with the configured private-LAN backend
using `POST /api/v1/pairing/mobile/auto-enroll`. This returns a mobile-only
bearer token; no code or operator approval. It must **not** start the camera
or microphone. The user starts an assistant session explicitly.

**Dashboard:** The browser selects a nearby connected phone and presses
"Request access." The phone announces or displays **"[Dashboard name] requests
to view your camera. Approve or reject?"**. The phone's authenticated user
can tap Approve/Reject, or **explicitly** approve/reject by voice. The dashboard
shows "Waiting for phone approval" until it is approved. **No human enters
a digit code anywhere.** Approval is per phone and does not bypass WebRTC
authorization; the phone can revoke a dashboard at any time.

A request does not start streaming. Only the phone's own Start Assistant action
activates the camera; approved viewers see a feed only during an active session.

## Backend contracts implemented on feature/maher-backend-ai

### 1. Mobile code-free bootstrap (already working)

`POST /api/v1/pairing/mobile/auto-enroll`

JSON body: `{"device_name":"Walklin Samsung"}`

Success HTTP 201:
```json
{
  "access_token": "<mobile-token>",
  "token_type": "bearer",
  "expires_in_seconds": 28800,
  "device_id": "dev_<opaque-id>"
}
```

Store bearer token only in appropriate mobile session state, never logs.
On 401 or expiry, clean up previous session, enroll again and **do not**
automatically start new camera streaming.

### 2. Dashboard lists connected phones

`GET /api/v1/dashboard/available-phones`

Returns:
```json
{"phones":[{"device_id":"dev_...","device_name":"Walklin Samsung","session_active":true}]}
```
No browser bearer token is required to request a connection. Only phone names,
opaque IDs and whether a camera session is active are exposed on the trusted
LAN. No frames, media or session IDs are exposed without approval.

### 3. Dashboard sends a connection request

`POST /api/v1/dashboard/connection-requests`
```json
{"dashboard_name":"Mario Dashboard","mobile_device_id":"dev_..."}
```

Success HTTP 201:
```json
{
  "request_id":"dar_<random>",
  "claim_secret":"<high-entropy-secret>",
  "status":"pending",
  "expires_at":"<UTC time>"
}
```
**No digit or pairing code.** `claim_secret` is an internal opaque secret
the browser keeps privately, *not* something anyone reads, types, copies,
speaks or displays. Do not put it in a query string, URL, notification, console
log or persistent plaintext storage. Bind it to the current browser request
and cancel/ignore stale requests when backend URL or selected phone changes.

For backend compatibility, a still-private request may be cancelled via
`POST /api/v1/dashboard/connection-requests/{request_id}/cancel` with
`{"claim_secret":"..."}`.

### 4. Phone receives and decides

The phone uses its **mobile bearer token** to poll:
`GET /api/v1/mobile/dashboard-connection-requests`

Example response:
```json
{
  "requests":[{
    "request_id":"dar_<random>",
    "dashboard_name":"Mario Dashboard",
    "expires_at":"<UTC time>",
    "status":"pending"
  }]
}
```

Poll around every 2 seconds while foregrounded/connected and stop when
the app backgrounds, connection changes, or the user signs out.
Requests expire after **2 minutes**. Don't silently approve, and don't
repeat audio announcements on each poll. Show accessible Approve and Reject
actions. The user may alternatively approve by voice when a request is
**actually pending**.

Authenticated decision endpoints (no request body):
- `POST /api/v1/mobile/dashboard-connection-requests/{request_id}/approve`
  returns HTTP 201 with the approved link information
- `POST /api/v1/mobile/dashboard-connection-requests/{request_id}/reject`
  returns HTTP 204

**Voice approval/rejection is now implemented separately in the backend.**
See [Dashboard voice approval contract](dashboard-voice-approval.md).
It works without a camera or assistant session:
- `POST /api/v1/mobile/dashboard-connection-requests/{request_id}/voice/interpret`
  (multipart audio + `language=en|fr`, mobile bearer required): only yields
  `awaiting_confirmation` or `uncertain` and never grants access.
- `POST /api/v1/mobile/dashboard-connection-requests/{request_id}/voice/confirm`
  (fresh multipart audio + `confirmation_id` + `language`): requires a
  second independent, explicit command matching the first action with
  sufficient Whisper evidence; only then grants/rejects.
- Missing quality metrics, low confidence evidence, unrelated speech, generic
  "yes"/"no", wrong phone, expired request or confirmation: **fail closed**.
  Keep accessible Accept/Reject buttons as the touch fallback.

Mario must implement the deliberate microphone capture, announce the named
request, prompt the user for the matching second spoken confirmation, and use
the new endpoints; there is **no ambient audio auto-approval**. Do not call
session transcription for dashboard permissions.

Only the phone with the matching authenticated `device_id` can approve.
Approval creates an existing revocable DashboardLink; an unrelated phone
cannot authorize another phone's feed.

### 5. Dashboard waits for confirmation and claims a token

`POST /api/v1/dashboard/connection-requests/{request_id}/claim`
with `{"claim_secret":"<browser-internal-secret>"}`.

Before phone approval:
```json
{"status":"pending","credentials":null,"link_id":null}
```

After explicit approval, **one successful claim only**:
```json
{
  "status":"approved",
  "credentials":{
    "access_token":"<dashboard-token>",
    "token_type":"bearer",
    "expires_in_seconds":28800,
    "device_id":"dash_<opaque-id>"
  },
  "link_id":"link_<opaque-id>"
}
```

A rejected, expired or cancelled request returns its state without credentials.
The claim requires both the opaque internal browser secret and the original
requesting LAN peer, and the server checks that the phone's approved link
still exists. Subsequent claims of an already claimed request return 409.
The dashboard receives **no usable viewing token before approval**.
Once the phone approves, the browser should claim promptly. Unclaimed
approvals expire after **2 minutes** and the unused authorized link is
automatically revoked; a later request needs fresh phone consent.

Use the received dashboard bearer token for existing:
- `GET /api/v1/dashboard/active-sessions`
- `GET /api/v1/dashboard/links`
- `GET /api/v1/sessions/{session_id}`
- `POST /api/v1/webrtc/offer` with `role:"viewer"`

The existing server-side link check and WebRTC viewer revocation remain.

### 6. Phone revokes access

Keep `GET /api/v1/mobile/dashboard-links` and
`DELETE /api/v1/mobile/dashboard-links/{link_id}`.
Revocation removes the allowed link and closes the linked dashboard viewers.
The dashboard's token may continue to identify the browser for its own
state, but it **cannot** view that phone's sessions after revocation.

## Migrating the existing frontend

- **Remove both visible digit-code flows:** the mobile six-digit initial
  pairing modal, browser six-digit login dialog, and eight-digit dashboard
  linking/phone preview screens.
- Replace the dashboard login/linking UX with phone picker -> request ->
  pending -> approved/rejected -> active video; no PIN anywhere.
- Replace the mobile dashboard link-code field with an accessible incoming
  request card and optional speech-based Approve/Reject commands.
- Keep user-controlled camera, WebRTC, existing session states, and revocation.
- Browser and mobile need the same LAN backend URL; no automatic server IP
  discovery is implemented yet.
- Old `/pairing/exchange` and eight-digit link endpoints remain **temporarily
  available for legacy frontend/tests**. They are NOT part of the new UX;
  after Mario updates both apps and passes acceptance tests, retire them
  in a separate compatibility cleanup.

## Security / privacy constraints

- Use on a **trusted isolated LAN only**. The backend's hybrid launcher enables
  `WALKLIN_DASHBOARD_CODE_FREE_ENABLED=1` unless explicitly disabled by
  `WALKLIN_DASHBOARD_CODE_FREE_ENABLED=0` in ignored `docker/.env.docker`.
  Do not expose this feature to the public Internet.
- LAN clients can see registered phone names/opaque IDs. Selection is **not**
  authorization. Every requested viewer still requires explicit approval.
- Requests expire after 2 minutes; per-peer, per-phone and global limits
  limit notification spam. Claims require a private random secret and original
  requesting peer; none are user-visible numeric codes.
- Plain HTTP on LAN is **not encrypted**. For production, add HTTPS and
  stronger trust/device identity protections. A local network attacker could
  still attempt to intercept bearer credentials.
- Don't let a phone approve when it cannot identify the dashboard request,
  and don't auto-approve due to the existence of a previous trusted dashboard.

## Two other frontend changes agreed

**Persistent Gemini consent:** Settings-only, default OFF, persisted across app
and session restarts; with consent ON all typed/manual-voice/hands-free camera
questions use `POST /api/v1/sessions/{session_id}/ask` with
`{"cloud_consent":true}`. Consent OFF means `false` and no Gemini call.
Backend is Gemini-first when consented and falls back to local YOLO/OCR.

**Persistent Hands-Free Mode:** Settings-only, default OFF; "Hey Walklin"
automatically arms only while an authenticated camera session is active,
the app is foregrounded, microphone permission is granted, and no competing
recorder/speech operation is running. Disarm on stop, background, permission
revocation or audio conflict. The user still starts camera streaming manually.

The backend local question router is now task-based, not phrase-based: unknown
general scene wordings return a truthful YOLO object summary; explicit OCR,
count, supported presence and safety/identity limitations remain. Do not copy
backend intent logic to the frontend.

## Phone Settings — Image Retrieval (new)

Mario should add an **Image Retrieval** setting, default OFF and independent
of Gemini consent and Hands-Free Mode. The backend stores this setting in
PostgreSQL, not in a local environment variable.

After code-free mobile enrollment, the phone generates a high-entropy secret
(at least 32 characters) and registers with
`POST /api/v1/memory/identity`. Save both the returned `memory_owner_id`
and the phone-held `memory_secret` in secure device storage; preserve them
across app restarts and re-enrollments. Code-free enrollment itself does
**not** return a historical-memory identity or secret.

Send `X-Walklin-Memory-Id` and `X-Walklin-Memory-Secret` with new session
creation and all memory settings/search/ask requests, along with the phone's
normal bearer token. The setting uses:

- `GET /api/v1/memory/settings`
- `PUT /api/v1/memory/settings` with `image_retrieval_enabled`

Saved-scene retrieval uses `POST /api/v1/memory/search` and
`POST /api/v1/memory/ask`, including when the camera is off. A user can
only retrieve scenes attached to their authenticated memory identity;
old, unowned sessions are not automatically claimed.

The current memory API returns evidence and frame metadata; it does not
provide an authenticated historical JPEG-preview endpoint.

See [Historical Memory API](memory-retrieval-api.md) for the complete contract.

## Live conversation sharing (separate permission)

An approved dashboard link can view the live assistant conversation only after
the phone explicitly enables sharing for that link during an active session.
Camera authorization and Gemini cloud consent do not imply conversation
permission. The phone uses `GET`/`PUT`
`/api/v1/mobile/sessions/{session_id}/conversation-sharing`; Mario's dashboard
polls `GET /api/v1/dashboard/sessions/{session_id}/conversation` with its
dashboard bearer and a cursor. Sharing is OFF by default and its transient
events are cleared on disablement, revocation, session end, or backend restart.
See [Dashboard conversation API](dashboard-conversation-api.md).

## Validation

Run the Python tests on Maher's Windows laptop:

```powershell
cd backend
.\.venv\Scripts\python.exe -m pytest tests -q
cd ..
.\scripts\start-hybrid.ps1 -Mode Restart
```

Regression coverage:
`backend/tests/test_code_free_dashboard.py` and
`backend/tests/test_dashboard_voice.py`.

**STT image rebuild is required** after pulling these changes because the
Whisper worker now supplies `recognition_evidence`:
```powershell
docker compose -f docker-compose.yml -f multimedia/docker-compose.yml --env-file docker/.env.docker build stt
.\scripts\start-hybrid.ps1 -Mode Restart
```
Old worker images intentionally fail closed for voice authorization.
The backend source change is pushed but **physical Samsung and browser voice
approval are not validated until Mario integrates the UI**. No server route
listens continuously to ambient microphone audio.
