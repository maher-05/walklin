# Secure phone-to-dashboard linking

This is the backend API reference for the central
[Walklin documentation index](../../docs/README.md). Use the repository
[installation guide](../../docs/getting-started/installation.md) for setup;
the contracts below are implementation-specific.

Server pairing and phone-to-dashboard linking are separate controls.

- Server pairing exchanges a six-digit server code for an eight-hour mobile or
  dashboard bearer token.
- Linking is a phone-owner approval which authorizes one paired dashboard to
  view sessions owned by that paired phone.

Both are in-memory local-development state. Restarting the backend invalidates
tokens, pending requests, and active links. Distributed deployments require a
shared persistent authorization store and shared rate limiting.

## Link flow

1. A paired dashboard calls `POST /api/v1/dashboard/link-requests`.
2. It receives an opaque request ID and a randomly generated, single-use,
   eight-digit approval code valid for three minutes.
3. The mobile owner calls `POST /api/v1/mobile/dashboard-links/preview` with
   that code and shows the dashboard display name for confirmation.
4. The same authenticated mobile calls
   `POST /api/v1/mobile/dashboard-links/approve` with the same code.
5. The new active link authorizes only that dashboard and phone pair.

Preview does not grant access. Approval without a successful preview by the
same mobile is rejected. New requests invalidate that dashboard's earlier
pending request. Approval codes and bearer tokens are never logged.

## API examples

Create a dashboard request:

```json
POST /api/v1/dashboard/link-requests
Authorization: Bearer <dashboard-token>

{
  "request_id": "lr_<opaque-id>",
  "approval_code": "58371942",
  "expires_in_seconds": 180,
  "expires_at": "2026-11-13T19:30:00Z",
  "status": "pending"
}
```

Preview and approve use this request body:

```json
{ "approval_code": "58371942" }
```

The mobile preview returns the requesting dashboard device ID and unverified
display name. Approval returns an active `link_<opaque-id>` record. Mobile and
dashboard list their own links at `GET /api/v1/mobile/dashboard-links` and
`GET /api/v1/dashboard/links`; the mobile owner revokes with
`DELETE /api/v1/mobile/dashboard-links/{link_id}`.

New endpoint failures use `{ "detail": { "code": "...", "message": "..." } }`.
Invalid, expired, and consumed approval codes intentionally share the same
generic 400 response. Request creation and invalid preview/approval attempts
have bounded per-device in-memory rate limits.

## Discovery and access control

A dashboard polls:

```text
GET /api/v1/dashboard/active-sessions
Authorization: Bearer <dashboard-token>
```

Only active sessions whose phone has an active link to that dashboard are
returned. Each result contains its session ID, link ID, phone display name,
timestamp, language, and `stream_state`:

- `ready`: a usable publisher exists now.
- `waiting_for_publisher`: the session remains active but no usable publisher
  currently exists.

An ended session is not returned. A publisher disconnect moves an otherwise
active session to `waiting_for_publisher`; it does not fabricate a session or
open a viewer.

The existing session-detail, viewer-offer, and stream-stats routes now require
the same active link for dashboard callers. Unlinked dashboards receive a
non-enumerating 404 for another phone's session, even if they know its UUID.
Revocation immediately prevents discovery and new viewer registration, then
closes only the revoked dashboard's existing viewers for the owner's sessions.
It never ends the phone publisher or other dashboards' viewers.

## Frontend integration sequence

Keep the dashboard bearer token in memory. Create and display a link request,
let the owner preview and approve it on the mobile app, then poll discovery
every three seconds while the dashboard is visible. Automatically use the
existing viewer offer flow only for a chosen `ready` session. Close the viewer
and return to waiting when discovery removes the session, the link is revoked,
or the peer closes. A 401 requires new server pairing; a 403/404 requires link
state refresh. Do not store bearer tokens or approval codes in URLs or logs.
