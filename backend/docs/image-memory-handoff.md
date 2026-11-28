# Walklin Image Retrieval — backend to Mario handoff

**Goal:** The phone user controls a persistent **Image Retrieval** toggle in
Settings. The assistant can answer questions about *previously recorded*
scenes, including those from earlier sessions, without sending historical
images to Gemini or activating the camera.

Backend branch: `feature/maher-backend-ai`.
Mobile/web frontends are owned by Mario and have not been changed.

## Critical ownership and privacy design

The original `frames`, `sessions` and `frame_embeddings` tables had no
durable owner identity. Old bearer tokens and in-memory session mappings are
lost at a backend restart. Therefore historical search must **never** simply
search all frames or guess ownership from a device name/IP address.

The backend now maintains:
- `walklin_history_identities` (durable UUID, SHA-256 recovery-secret hash,
  per-phone persisted retrieval_enabled flag, default OFF).
- `walklin_history_sessions` (each opted-in session bound to that identity).

The migration is `multimedia/database/migrations/006_phone_owned_history.sql`.
It is non-destructive and automatically applied if the PostgreSQL user has
CREATE TABLE permissions. It may also be applied by a database admin.
**Existing unowned frames are NOT automatically migrated or exposed.**
They remain under existing retention policy and can only be associated after
separate verifiable ownership/migration work.

## 1. Initial phone enrollment / identity recovery

Existing endpoint:
`POST /api/v1/pairing/mobile/auto-enroll`

First enrollment body:
```json
{"device_name":"Walklin Samsung"}
```
Success includes all earlier fields plus:
```json
{
  "access_token": "<short-lived-mobile-bearer>",
  "token_type": "bearer",
  "expires_in_seconds": 28800,
  "device_id": "dev_<new-per-enrollment-ID>",
  "history_id": "<persistent-UUID>",
  "history_secret": "<high-entropy-secret-only-returned-on-first-enrollment>"
}
```
**Mario must securely persist `history_id` and `history_secret` on
the phone, for example Android Keystore-backed secure storage**, not
AsyncStorage/plaintext, logs, web dashboard, or URLs. The app must never
show/speak the secret or upload it to third-party services.

On next app enrollment or after backend restart, send:
```json
{
  "device_name":"Walklin Samsung",
  "history_id":"<stored-UUID>",
  "history_secret":"<stored-secret>"
}
```
The backend validates the secret hash and links the NEW short-lived bearer
to the SAME private historical identity. The response's `history_secret`
will be null on successful recovery; **retain the originally saved secret**.
A missing or unavailable PostgreSQL database may allow ordinary phone
enrollment with `history_id=null`, but Image Retrieval is then unavailable.
Invalid recovery credentials return 403 and must **not** be silently
replaced with a new identity. The user must explicitly choose whether to
reset/re-enroll without the previous history.

The history UUID itself is not a secret, but it never establishes ownership
without the recovery secret or an authenticated bearer issued after recovery.
The phone's `device_id` remains ephemeral and MUST NOT be used as a durable
history key.

## 2. Settings switch (the requested UI change)

`GET /api/v1/mobile/history/settings`
`Authorization: Bearer <mobile-access-token>`

Response:
```json
{
  "enabled": false,
  "available": true,
  "applies_to": "new_sessions",
  "note": "Enabling indexes new assistant sessions only. Disabling prevents retrieval and future indexing; it does not delete existing multimedia files."
}
```

`PATCH /api/v1/mobile/history/settings`
`Authorization: Bearer <mobile-access-token>`
`Content-Type: application/json`
```json
{"enabled":true}
```
Same response model. The setting is stored in PostgreSQL and survives app
and backend restarts; **no `.env` editing and no backend restart required**.

- Default OFF, independent of Gemini consent and Hands-Free Mode.
- If unavailable, show **Image Retrieval unavailable** with an explanation,
  not a switch that appears active but silently fails. Enabling requires
  the local OpenCLIP Python worker `multimedia/.venv/Scripts/python.exe`
  to be installed.
- Enable BEFORE starting an assistant session. Only **new sessions**
  created while enabled are associated with the phone history and indexed.
- When OFF, history search and historical image retrieval are denied, and
  new indexing submissions for active sessions stop. Indexing already in
  flight may finish. This toggle does **not** delete base multimedia frames
  or previously indexed data. Use separate deletion/retention workflows for
  true erasure.
- Automatically persisted Settings toggle is phone-owned; never let
  a browser/dashboard change it.
- Do NOT auto-enable this toggle merely because a user enabled Gemini.

**Privacy:** Automatic OCR/YOLO scanning of every stored frame remains
separately disabled by default pending approval of the redaction/privacy
policy. The toggle enables OpenCLIP indexing of the project's processed
stored frames. Scene search can fall back to stored OCR/YOLO evidence
from earlier on-demand questions when embeddings are unavailable. If only
visual similarity matches, the result remains **uncertain**.

## 3. Search old scenes — no camera/session needed

`POST /api/v1/mobile/history/search`
Mobile bearer required. JSON:
```json
{"query_text":"Where did I last see my bottle?", "latest_first":true, "limit":3}
```
Response:
```json
{
  "status":"confirmed",
  "explanation":"Retrieved frames include matching recorded object or text evidence.",
  "results":[{
    "frame_id":"44",
    "session_id":"previous-session",
    "captured_at":"2026-11-28T12:34:56Z",
    "image_path":"/api/v1/mobile/history/frames/44/image",
    "similarity":0.43,
    "object_labels":["bottle","chair"],
    "ocr_texts":[],
    "verified":true,
    "status":"confirmed",
    "combined_score":0.7
  }]
}
```

Possible top-level statuses: `confirmed`, `uncertain`, `no_evidence`.
A match is `confirmed` only when stored object-label or OCR evidence
matches the question's content terms; **OpenCLIP semantic similarity alone
never proves the object was there**. With `latest_first=true`, only verified
matches are returned, sorted by capture timestamp newest-first. The current
prototype searches the latest **500 indexed/evidenced frames per phone**.

Use a spoken answer such as:
- Confirmed: "I have a recorded detection of a bottle at [time]."
- Uncertain: "I found a possibly relevant scene at [time], but can't verify it."
- No evidence: "I couldn't find matching evidence in your retained history."

Do not infer a room, person's identity, possession, precise position,
safety, or a definitive "last seen" fact from semantic similarity alone.

## Optional import of a previously created *provably owned* session

`POST /api/v1/mobile/history/import-known-session`
```json
{"session_id":"<previous-session-id>"}
```

This is explicitly user initiated, requires Image Retrieval ON and the same
owning phone's authenticated `device_id` still present in the live backend's
session registry. The server validates that the session belongs to that phone
**before** binding it to the durable history identity. The endpoint returns
`{"status":"imported","session_id":"..."}`.

This can bring in earlier frames that already have embeddings or YOLO/OCR
evidence. It cannot safely import sessions from before a backend restart,
because their previous in-memory ownership proof is gone. Do not create an
"import any session ID" UI or auto-claim unowned legacy data.

## 4. Fetch actual historical JPEG

`GET /api/v1/mobile/history/frames/{frame_id}/image`

- Requires the SAME owning mobile bearer and Image Retrieval enabled.
- The backend checks the frame's session-to-history-owner mapping in
  PostgreSQL before it opens the JPEG.
- Returns `image/jpeg`, `Cache-Control: private, no-store`.
- Returns 404 for an unknown frame, another phone's frame or deleted media.

For the React Native image preview, do an authenticated fetch and render
the returned blob/file safely. A bare `<Image uri>` without Authorization
will not pass the phone's bearer check.

## 5. Regular assistant voice questions

Existing `POST /api/v1/sessions/{session_id}/ask` now recognizes broad
historical time intent (e.g., "earlier", "yesterday", "last seen",
"where did...", "remember...", "avant", "hier") **before** Gemini-first
routing. Historical answers are local and include:
- `capability: "history_search"`
- `provider: "local_history"`
- `cloud_used: false`
- `history_results`: array with historical scene metadata and protected
  image paths
- `source_frame_captured_at`: historical time if a candidate exists
- `uncertainty`: `confirmed`, `uncertain` or `no_evidence`

This works for a current owned session, including an ended session still
known to this backend. If the app needs history while the camera is
inactive **or after backend restart**, call `/mobile/history/search`
directly; it requires neither session ID nor camera activation.
The current general speech transcription endpoint still needs an active
session; support for inactive-session speech queries is a **separate**
frontend/backend integration task.

## Common errors

| HTTP | Explanation |
| --- | --- |
| 401/403 | Missing/invalid mobile token, wrong role or Image Retrieval OFF |
| 403 | History recovery secret invalid during enrollment |
| 404 | No authenticated ownership of requested frame/image |
| 409 | Mobile bearer has no persistent history identity |
| 422 | Invalid settings payload, incomplete recovery credential pair or query |
| 503 | PostgreSQL/history schema/real multimedia indexing unavailable |

History is bound to local LAN phone enrollment. The current LAN transport
uses **unencrypted HTTP**; for broader deployment, use TLS, secure
device authentication, and encrypted device credential storage.

## Test and launch

```powershell
git pull --ff-only origin feature/maher-backend-ai

cd backend
.\.venv\Scripts\python.exe -m pytest tests -q
cd ..

.\scripts\start-hybrid.ps1 -Mode Restart
```

No Docker YOLO/STT rebuild is required for this change. PostgreSQL must
already be healthy. The history migration is initialized lazily by the backend
when creating/recovering a history identity. If your database user cannot
create tables, apply
`multimedia/database/migrations/006_phone_owned_history.sql` using
Navicat or psql with suitable database privileges.

To inspect existing data (no secret information returned):
```sql
SELECT COUNT(*) AS frames, COUNT(DISTINCT session_id) AS sessions FROM frames;
SELECT COUNT(*) AS indexed_frames FROM frame_embeddings;
SELECT COUNT(*) AS owned_sessions FROM walklin_history_sessions;
```

New tests: `backend/tests/test_phone_image_history.py`. Real-device UI,
OpenCLIP worker availability, backfilling legacy scenes and retention
compatibility need acceptance validation on the Windows/Samsung environment.
