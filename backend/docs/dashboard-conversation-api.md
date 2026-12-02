# Live dashboard conversation sharing

This feature lets an explicitly authorized dashboard read the live question and
answer timeline and, when separately enabled by the phone, submit local
grounded questions for one active assistant session. It is separate from
camera viewing authorization, Gemini cloud consent, and Historical Memory.

Conversation data is transient in-memory data. It is bounded and is cleared on
session end, link revocation, sharing disablement, backend restart, or process
failure. It is never written to PostgreSQL and does not contain audio, images,
memory secrets, bearer tokens, prompts beyond the submitted question, or
internal exception details.

## Authorization model

1. The dashboard first completes the existing phone-approved dashboard-link
   flow and uses its dashboard bearer token.
2. The phone explicitly enables conversation sharing for a specific approved
   `link_id` during an active session.
3. Camera access does not enable conversation access.
4. Only the owning mobile bearer can change sharing. A dashboard cannot grant
   itself access.
5. Revoking a link immediately removes its conversation buffer and access.
6. Disabling and re-enabling sharing does not replay messages recorded before
   the new enablement.

## Phone sharing endpoints

All endpoints require the owning mobile bearer in:

`Authorization: Bearer <mobile-token>`

### `GET /api/v1/mobile/sessions/{session_id}/conversation-sharing`

Returns the approved dashboard links and their current per-session state:

```json
{
  "session_id": "session_example",
  "links": [
    {
      "link_id": "link_example",
      "dashboard_device_id": "dash_example",
      "dashboard_name": "Mario Dashboard",
      "enabled": false,
      "interactive_enabled": false
    }
  ]
}
```

The default is `enabled: false`.

### `PUT /api/v1/mobile/sessions/{session_id}/conversation-sharing`

Request:

```json
{"link_id": "link_example", "enabled": true, "interactive_enabled": true}
```

Response:

```json
{"session_id": "session_example", "link_id": "link_example", "enabled": true, "interactive_enabled": true}
```

The session must be active, belong to the bearer device, and the link must be
an approved link owned by that phone. A missing link returns `404`; a wrong
client or wrong phone returns `403`; an ended session returns `409`.

`interactive_enabled` is a separate, phone-controlled permission for the
dashboard question box. Both `enabled` and `interactive_enabled` default to
`false`; a dashboard cannot enable either permission. Setting either field to
`false` revokes only that permission. The interactive question endpoint is
local-only: it cannot submit Gemini consent, memory credentials, or a mobile
bearer token.

### `POST /api/v1/dashboard/sessions/{session_id}/ask`

Required header:

`Authorization: Bearer <dashboard-token>`

Request:

```json
{"question": "What objects do you see?"}
```

The dashboard must be linked to the phone and the phone must have enabled
`interactive_enabled` for this active session. The endpoint reuses the
existing grounded local OCR/YOLO question service and returns the normal
`QuestionResponse` shape:

```json
{
  "request_id": "request_example",
  "session_id": "session_example",
  "source_frame_captured_at": "2026-12-01T10:42:17Z",
  "answer": "I detect a laptop.",
  "language": "en",
  "capability": "object_detection",
  "uncertainty": "detections",
  "detections": [{"label": "laptop", "confidence": 0.91}],
  "ocr_text": null,
  "processing_ms": 1800.0
}
```

This route never performs Gemini or Historical Memory retrieval. A missing
permission returns `403`; an unlinked dashboard returns `404`; an ended
session returns `409`; a duplicate in-flight question returns `409`; and a
bounded concurrency overflow returns `429`. A stale or missing sampled frame
uses the existing `409` response from the grounded question service. The
question is captured in the transient timeline only for links with live
conversation sharing enabled.

The dashboard request schema rejects cloud-consent or memory-credential
fields with `422`; those capabilities remain phone-owned and are not part of
this route.

## Dashboard polling endpoint

`GET /api/v1/dashboard/sessions/{session_id}/conversation`

Required header:

`Authorization: Bearer <dashboard-token>`

Query parameters:

- `after`: optional non-negative integer cursor. Only events with a larger
  `event_id` are returned.
- `limit`: optional integer from 1 through 100; default 50.

The response always includes `Cache-Control: no-store`:

```json
{
  "session_id": "session_example",
  "events": [
    {
      "event_id": 1,
      "exchange_id": "ex_example",
      "session_id": "session_example",
      "role": "user",
      "text": "What objects are in front of me?",
      "timestamp": "2026-12-01T10:42:15Z",
      "provider": null,
      "capability": null,
      "uncertainty": null,
      "processing_ms": null,
      "cloud_used": null,
      "request_id": null,
      "status": "submitted"
    },
    {
      "event_id": 2,
      "exchange_id": "ex_example",
      "session_id": "session_example",
      "role": "assistant",
      "text": "I can detect a bottle and a laptop.",
      "timestamp": "2026-12-01T10:42:17Z",
      "provider": "local_yolo",
      "capability": "object_detection",
      "uncertainty": "detections",
      "processing_ms": 1800.0,
      "cloud_used": false,
      "request_id": "request_example",
      "status": "completed"
    }
  ],
  "next_cursor": 2,
  "has_more": false
}
```

`role` is `user` or `assistant`. `status` is `submitted`, `completed`, or
`failed`. A failed assistant event contains a safe user-facing message and
never a traceback, provider response, API key, token, or private path.
`exchange_id` is the correlation key for one phone question and its answer.
Assistant metadata is copied from the real backend response; no second AI call
is made for the dashboard.

Poll about once per second while the active-session view is visible. Store the
latest `next_cursor`, pass it as `after` on the next request, append only new
events, and ignore a response for an ended/replaced session. Stop polling on
`403`, `404`, `409`, logout, link revocation, or session end. Do not put bearer
tokens in URLs.

## HTTP status meanings

- `200`: page returned, including an empty `events` list.
- `401`: missing, invalid, or expired bearer.
- `403`: wrong client role or sharing is disabled.
- `404`: unknown session or dashboard is not linked to that phone.
- `409`: session has ended.
- `422`: invalid cursor or limit.

For the dashboard question route, `403` also means the phone has not enabled
interactive questions, and `429` means the bounded dashboard-question limit
was reached.

## Which questions are captured

The canonical `POST /api/v1/sessions/{session_id}/ask` endpoint and the legacy
compatibility endpoints `/questions` and `/visual-questions` publish the actual
submitted question and the existing inference response. The canonical handler
suppresses capture in its delegated inner handler, so one request produces one
user event and one assistant event. Historical responses routed through the
canonical `/ask` endpoint are included when sharing is enabled. Standalone
`/api/v1/memory/ask` and `/memory/search` calls are not published.

Questions are captured only after normal mobile session/frame authorization
has succeeded. If inference fails, a sanitized failed assistant event may be
published. If consent is disabled, no events are created. A slow inference
does not block polling of earlier events.

## Rendering and accessibility

Render `user` and `assistant` as distinct chat bubbles, using the event
timestamp in the phone/dashboard locale while retaining the UTC value for
ordering. Display provider, capability, uncertainty, and processing latency
only for assistant events. Announce new content accessibly without reading
tokens or hidden metadata. English and French text must be rendered exactly as
returned; do not translate or fabricate responses.

## Samsung/dashboard test plan

1. Start the hybrid backend and workers on the trusted private LAN.
2. Enroll the Samsung phone and complete the existing dashboard request and
   explicit phone approval.
3. Start a phone assistant session and verify the dashboard video works.
4. Confirm the sharing endpoint reports `enabled: false` and dashboard polling
   returns `403`.
5. Enable sharing for the approved dashboard link on the phone.
6. Submit a real English question through the phone. Confirm one user event
   followed by one real answer with the same `exchange_id`.
7. Submit a French question and verify ordering, language, provider, and
   latency metadata.
8. Disable sharing and confirm polling is immediately denied.
9. Re-enable it and confirm pre-disable events are not replayed.
10. Revoke the dashboard link and confirm polling returns `404` and WebRTC
    access is removed.
11. End the session and confirm conversation access returns `409` and the
    transient buffer is gone.
12. Separately verify Historical Memory using its own identity/settings API;
    it is independent of live conversation sharing.

Never print bearer tokens, claim secrets, memory secrets, recorded speech, or
camera data during this procedure.
