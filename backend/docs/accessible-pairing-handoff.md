# Accessible phone pairing: backend to Mario handoff

## Purpose

The user must not need to see or type a six-digit code to start Walklin.
This implementation is **operator-approved onboarding for the trusted university LAN demo**.
It still needs a local backend operator and a configured backend URL; it does
not yet provide fully independent first-use network discovery.

The original `POST /api/v1/pairing/exchange` is kept during migration and
for existing dashboard pairing. **Do not remove authentication.** A mobile
session, camera publisher, AI request and dashboard authorization still need
the standard paired bearer token.

## New phone flow

1. The unpaired phone, after connecting to the backend, invokes
   `POST /api/v1/pairing/requests` with JSON:
   `{"device_name":"Walklin Android"}`.
2. Response HTTP 201:
   `{"request_id":"<random hex>","poll_secret":"<secret>","expires_at":"<UTC>","status":"pending"}`.
   Treat `poll_secret` as confidential. Do not log it or persist it as a
   permanent pairing credential.
3. Tell the user via accessible UI and TalkBack/voice: **"Pairing request sent.
   Waiting for your backend operator to approve this phone."** Provide
   Cancel/Retry controls. Poll every ~2 seconds, stopping at expiry.
4. Poll via `POST /api/v1/pairing/requests/{request_id}/claim`, JSON
   `{"poll_secret":"<secret>"}`. Pending response:
   `{"status":"pending","credentials":null}`.
5. The operator approves or rejects the request on **the backend laptop**.
   When approved, a claim returns:
   `{"status":"approved","credentials":{"access_token":"...",
   "token_type":"bearer","expires_in_seconds":28800,"device_id":"..."}}`.
   Pass `credentials` into the existing authenticated phone lifecycle, the
   same as the legacy `/pairing/exchange` result.
6. A claimed request is consumed once. If polling loses the approved response,
   restart the pairing request. Expired, rejected or consumed request IDs get
   404. Wrong poll secret gets 403. Too many new requests get 429.

Only a **mobile** credential is issued by this path. The browser's existing
dashboard pairing and separate dashboard-link approval remain unchanged.

## Operator procedure

From a PowerShell window at the repo root, on the machine running the backend:

```powershell
.\scripts\approve-mobile-pairing.ps1
```

The backend still prints its short-lived **six-digit operator code** in the
server terminal on startup. The operator, not the blind phone user, types it
into the PowerShell prompt (input is hidden). The script lists pending request
IDs and their supplied device names, then confirms the operator's Approve or
Reject action. Each successful decision rotates the code and a new one
appears in the backend log. The existing 10-minute code expiry remains; restart
the backend if it expires (this invalidates in-memory pairing and sessions).
Do not approve a request unless the person initiating it is present and the
request matches the expected phone.

Operator endpoints are **localhost-only** and separately require the backend
operator code:

- `POST /api/v1/pairing/admin/requests`
- `POST /api/v1/pairing/admin/requests/{request_id}/approve`
- `POST /api/v1/pairing/admin/requests/{request_id}/reject`

The operator JSON body is `{"operator_code":"<current six-digit code>"}`.
Never expose these admin endpoints over a public proxy or treat forwarded
client IP headers as authorization.

## Following work: persistent mobile settings

These settings changes belong to Mario's frontend **after accessible pairing
works end-to-end**; do not revive Maher's older frontend files.

- **Gemini cloud mode:** user enables it once in Settings, with a clear
  explanation that current camera images and the submitted visual question
  may be sent to Google's Gemini service on each on-demand visual query.
  Persist explicit opt-in across app launches and assistant sessions;
  default OFF, allow turning OFF any time. Every typed, manual voice or
  hands-free `/ask` request sends `cloud_consent: true` while enabled,
  otherwise false. Never silently enable cloud processing on behalf of the
  user. Existing in-flight cloud requests might not be retractable after
  submission.
- **Hands-Free Mode:** persistent Settings toggle, default OFF. When ON,
  automatically arm "Hey Walklin" once an authenticated camera session
  is active, the application is in the foreground, the user granted microphone
  permission and other audio operations are idle. Disable listening on
  session stop, background, permission revocation, or recorder/speech conflict.
  No per-session enable switch on the camera screen.
- **Backend AI policy:** with consent ON, `/ask` attempts Gemini first for
  **all visual camera questions**, and after provider failure honestly falls
  back to local YOLO/OCR where supported. With consent OFF, no cloud request
  happens. Historical multimedia memory is an independent consent and
  authorization capability, not a reason to upload frames to Gemini.
- Do not change the currently functioning WebRTC signaling, camera publisher,
  dashboard viewer or unrelated mobile components.

## Remaining gaps before release

The backend needs the new unit tests and physical integration checks on
Maher's laptop. Mario's current APK still shows the old six-digit pairing
modal; it will not use these new endpoints until his frontend is updated.
Network discovery is a later improvement because the user still has to set
the server's IP address on first launch. Approval-based onboarding requires a
local backend operator; a later independent onboarding mode must keep
equivalent authentication.
