# Historical memory API

The memory identity is independent of the expiring pairing bearer token. The
phone generates a high-entropy `memory_secret` once and stores it in secure
device storage. The backend stores only a salted verifier.

## Register or re-authenticate an identity

`POST /api/v1/memory/identity` with the normal mobile bearer token:

```json
{ "memory_secret": "at-least-32-random-characters" }
```

The response contains only `memory_owner_id`. On later pairings, send both the
same owner ID and secret to authenticate memory operations. Never log or show
the secret.

## Associate a new session

When creating `POST /api/v1/sessions`, include:

```text
X-Walklin-Memory-Id: <memory_owner_id>
X-Walklin-Memory-Secret: <device-held-secret>
```

The session and all frames saved for it are then associated with that owner.
Sessions created without these headers remain legacy unowned data and are not
claimed later.

## Settings

`GET` and `PUT /api/v1/memory/settings` require the normal mobile bearer token
plus both memory headers. PUT accepts:

```json
{ "image_retrieval_enabled": true }
```

The default is `false`. Enabling is persisted in PostgreSQL and activates the
existing bounded OpenCLIP indexer in a running real multimedia backend when its
dedicated environment is available. Disabling stops new indexing and blocks
search; existing frames and embeddings are retained for normal retention.

## Search and historical questions

`POST /api/v1/memory/search` and `POST /api/v1/memory/ask` use the same memory
headers and accept:

```json
{ "query_text": "Where did I last see my keys?", "limit": 5 }
```

They work without an active camera session. Results include source session and
frame IDs, UTC capture timestamps, semantic similarity, OCR/YOLO evidence,
verification state and uncertainty. `confirmed` requires matching OCR or YOLO
evidence; semantic-only candidates are `uncertain`; no candidates are
`no_evidence`. Legacy unowned sessions are never returned.
