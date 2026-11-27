# Walklin: automatic mobile enrollment; dashboard approval unchanged

## Final design

**Phone:** Start Walklin without a pairing code or laptop operator. The native
Android app connects to the configured private-LAN backend and automatically
obtains a mobile-only bearer credential. The user still controls when the camera
session begins; automatic enrollment must **not** turn on camera/microphone.

**Dashboard:** Keep ALL existing pairing, authorization and revocation logic:
- Browser's six-digit backend pairing exchange at
  `POST /api/v1/pairing/exchange`, with `client_type: "dashboard"`.
- Dashboard-generated eight-digit link approval code at
  `POST /api/v1/dashboard/link-requests`.
- Phone preview and explicit approval at
  `POST /api/v1/mobile/dashboard-links/preview` and `/approve`.
- Revocation at `DELETE /api/v1/mobile/dashboard-links/{link_id}`,
  closing the dashboard's live viewer.

This redesign **does not** auto-approve dashboards. Access to a phone's
camera still requires an explicit approved dashboard link.

## Backend phone API — ready for Mario

`POST /api/v1/pairing/mobile/auto-enroll`

JSON request (no bearer, code or operator action):

```json
{"device_name":"Walklin Samsung"}
```

Success HTTP 201:

```json
{
  "access_token": "<opaque-random-token>",
  "token_type": "bearer",
  "expires_in_seconds": 28800,
  "device_id": "dev_<random-id>"
}
```

Use the returned credentials **exactly as** the old `pairMobile()`
exchange result in existing `createSession`, camera publisher, OCR, YOLO,
`/ask`, speech and phone-side dashboard approvals. A token can never
have `client_type=dashboard` from this endpoint.

The backend still creates a distinct mobile token with an eight-hour
expiration. Reuse an unexpired credential rather than repeatedly enrolling.
When the backend restarts or returns 401, discard the old credential,
clean up any old camera/WebRTC session safely, automatically enroll again,
and let the user explicitly start a **new** camera session. Do not
automatically restore a previous camera feed.

## Mario's required frontend integration

1. **Remove** the mandatory phone six-digit pairing modal and operator
   approval screens. Do not modify the existing dashboard linking screens.
2. On app launch or once the configured backend passes health and the API
   connection is ready, use the new auto-enroll endpoint. If backend URL is
   missing, open the accessible Backend Connection settings; save/reuse the
   existing URL as implemented. No backend IP discovery is provided yet.
3. Keep the mobile-only `access_token`, `device_id`, and expiration
   in the existing session owner state. Never log token, send it to
   dashboard, or expose it in UI. Guard simultaneous enroll requests to
   one flight. Cancel/ignore stale replies on URL change or unmount.
4. The Start Assistant action remains a deliberate button/wake action:
   **enrolling the phone MUST NOT start streaming, camera or mic**.
5. When voice feedback is enabled, announce a short localized
   "Walklin is connected" once. On failure show/speak actionable
   "Can't connect to the Walklin backend; check Wi-Fi and server".
6. Retain all browser/dashboard pairing request, phone approval and
   revocation code, and the server's role enforcement unchanged.
7. Change frontend pairing tests to check auto-enrollment, expired
   credentials, backend switch and preserved dashboard authorization.

## Security boundary

Auto-enrollment is a **trusted-local-network** convenience, not proof that
the caller is the legitimate device. Any native client on the same trusted
Wi-Fi could request **its own** mobile credential. Its credential must not
grant dashboard privileges or reveal another phone's media. Therefore:

- Backend default is disabled unless
  `WALKLIN_MOBILE_AUTO_ENROLL_ENABLED=1`. The hybrid Windows launcher enables
  this for a trusted LAN demo **only when the ignored config value is blank**.
  Set `WALKLIN_MOBILE_AUTO_ENROLL_ENABLED=0` in
  `docker/.env.docker` to explicitly disable it.
- Enrollment accepts direct RFC1918 private IPv4 and loopback clients only,
  rejecting public/reserved peers and requests with a browser Origin header.
  It does not trust a forwarded client IP.
- In-memory throttling: 5 enrollments per IP per minute, 30 global enrollments
  per minute, 256 outstanding token entries. Tokens expire after eight hours.
- Use only a trusted, isolated Wi-Fi network. Existing LAN HTTP transports
  are **unencrypted**, so a person able to intercept LAN traffic could
  obtain a mobile bearer token. For broader deployment, use trusted TLS and
  stronger device enrollment rather than relying only on private-IP filtering.
- Do not publicly expose port 8000 or put this enrollment route behind an
  untrusted proxy; network address alone cannot strongly authenticate a phone.
- Six-digit dashboard exchange continues during transition, including its
  legacy `client_type: mobile` compatibility for older APKs. After Mario's
  new APK passes acceptance tests, separately consider restricting that
  endpoint to dashboard clients.

## Other Mario Settings changes (separate from pairing)

- Gemini consent is persistent and configured **only in Settings**. Default
  OFF, explain cloud transfer clearly, let the user revoke any time. When ON,
  typed/manual/hands-free visual requests each send
  `{"cloud_consent":true}` to unified `/ask`; no per-question consent toggle.
  Backend tries Gemini first for each consented visual query and local YOLO/OCR
  if cloud inference cannot complete; OFF never calls Gemini.
- Hands-Free Mode is persistent and configured **only in Settings**. Default
  OFF. ON arms local "Hey Walklin" only while an authenticated camera session
  is active, the app is foregrounded, permissions are granted, and microphone
  and speech are idle. Stop listening on stop, background and revocation.
  Never capture media automatically just because the toggle is ON.
- Keep Mario's entire `mobile/` and `web/` tree authoritative.

## Testing

From repo root:
```powershell
cd backend
.\.venv\Scripts\python.exe -m pytest tests -q
cd ..
```

In a trusted hybrid Windows environment, start the services and run:
```powershell
$api = "http://127.0.0.1:8000/api/v1"
$enrolled = Invoke-RestMethod -Method POST `
  -Uri "$api/pairing/mobile/auto-enroll" `
  -ContentType "application/json" `
  -Body '{"device_name":"Walklin Backend Smoke Test"}'
[PSCustomObject]@{ HasToken = [bool]$enrolled.access_token; DeviceId = $enrolled.device_id }
```
**Never paste or log the access token.** The test verifies mobile bootstrap,
not the full Android integration. The existing APK still needs Mario's change
before it can start without the old six-digit pairing UI.
