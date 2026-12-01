# Walklin multimedia package

This package owns image quality evaluation, JPEG storage, PostgreSQL/pgvector
metadata, retrieval, novelty filtering, and read-only-first retention. The
Application Backend calls it through the adapter described in
[docs/architecture/multimedia-database.md](../docs/architecture/multimedia-database.md).
Use [docs/getting-started/installation.md](../docs/getting-started/installation.md)
for the repository-wide setup; this file covers package-specific work only.

## Requirements and configuration

- Python 3.12 for backend integration and Docker Desktop with the pgvector image.
- `multimedia/.env` copied from `.env.example`, with credentials matching the
  actual PostgreSQL role and database.
- Hybrid development uses host port 5433 and database `walklin`.

Direct package commands should be run from the repository root with the
appropriate Python environment:

```powershell
Copy-Item multimedia/.env.example multimedia/.env
$env:DB_HOST = '127.0.0.1'
$env:DB_PORT = '5433'
$env:DB_NAME = 'walklin'
$env:DB_USER = 'walklin_user'
# Set DB_PASSWORD without printing it.
```

## Database initialization

For a genuinely new database, use the canonical sequence in
[the installation guide](../docs/getting-started/installation.md): start
`multimedia/docker-compose.yml`, apply `database/schema.sql`, then apply
migrations `001_unique_frame_timestamp.sql` through
`006_persistent_memory_identity.sql` in filename order.

For an existing database, inspect the current database, constraints, volume,
and image paths first. Never reapply migrations blindly and never use
`docker compose down -v`; the PostgreSQL volume and stored JPEGs must remain.

## Frame and retrieval interfaces

```python
processed_image_bgr, blur_score, accepted = evaluate_frame(image_bgr)
frame_id, image_path = store_frame(
    session_id, captured_at, processed_image_bgr, blur_score
)
frame = get_frame(frame_id)
image = load_image(image_path)
```

Inputs use NumPy BGR images and timezone-aware UTC timestamps. Storage preserves
the original `(session_id, captured_at)` identity and returns an existing frame
for an idempotent duplicate. JPEG paths are relative portable paths. Stored
dimensions and bounding-box coordinates must describe the stored image; do not
associate AI results with a nearest frame.

The package also provides `save_ocr`, `save_object`, `save_embedding`, and
`search_similar_frames`/combined retrieval operations. OpenCLIP embeddings are
512-dimensional and optional in hybrid startup (`WALKLIN_MULTIMEDIA_EMBEDDINGS=0` by default).

## Retention safety

Stage 8 uses a cooperative PostgreSQL advisory lock and a deletion queue. The
production preview/dry-run is read-only and reports missing or unsafe JPEG
paths without deleting them. Retention execution is not automatic and must be
explicitly authorized after backup, path review, and integration testing.

## Tests

Run package tests only against an intentional test database or offline fixture:

```powershell
python -m unittest discover -s multimedia/tests -p 'test_*.py' -v
```

PostgreSQL integration tests are opt-in. Never point destructive retention
tests at a working `walklin` database, and never treat a health check as proof
that frame persistence or Samsung WebRTC has been exercised.
