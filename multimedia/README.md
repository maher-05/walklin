
# Walklin — Multimedia Module

This module handles image processing, JPEG storage, and PostgreSQL frame metadata for Walklin.

## 1. Requirements

- Python 3.11
- Docker Desktop
- PostgreSQL with pgvector (provided by Docker)

## 2. Install Python Dependencies

From the Walklin project root:

```powershell
python -m venv backend/.venv
.\backend\.venv\Scripts\Activate.ps1
python -m pip install -r multimedia/requirements.txt
```

If the virtual environment already exists, activate it instead of recreating it.

## 3. Configure Database Settings

Copy the example configuration:

```powershell
Copy-Item multimedia/.env.example multimedia/.env
```

Edit `multimedia/.env` and replace the password placeholder with your own local database password.

The current Python connection code reads environment variables directly. Before running tests, set them in PowerShell:

```powershell
$env:DB_HOST = "127.0.0.1"
$env:DB_PORT = "5433"
$env:DB_NAME = "walklin"
$env:DB_USER = "walklin_user"
$env:DB_PASSWORD = "YOUR_LOCAL_PASSWORD"
```

Use the same password for Docker and Python.

Do not commit `.env` or real passwords.

## 4. Start PostgreSQL

Make sure Docker Desktop is running.

For a fresh installation:

```powershell
docker compose -f multimedia/docker-compose.yml up -d
```

Do not use `docker compose down -v` because it removes database volumes.

## 5. Initialize the Database

For a fresh database, run:

```powershell
Get-Content multimedia/database/schema.sql -Raw | docker exec -i walklin-postgres psql -v ON_ERROR_STOP=1 -U walklin_user -d walklin
```

Before applying the timestamp uniqueness migration, check for duplicates:

```powershell
docker exec walklin-postgres psql -U walklin_user -d walklin -c "SELECT session_id, captured_at, COUNT(*) FROM frames WHERE captured_at IS NOT NULL GROUP BY session_id, captured_at HAVING COUNT(*) > 1;"
```

If duplicate rows are found, stop and investigate. Do not delete or overwrite existing records.

If no duplicates are found, apply the migration:

```powershell
Get-Content multimedia/database/migrations/001_unique_frame_timestamp.sql -Raw | docker exec -i walklin-postgres psql -v ON_ERROR_STOP=1 -U walklin_user -d walklin
```

The migration adds a uniqueness constraint on `(session_id, captured_at)`.

## 6. Run Tests

From the Walklin project root:

```powershell
python multimedia/tests/test_store_frame.py
python multimedia/tests/test_duplicate_frame.py
python multimedia/tests/test_concurrent_frames.py
python multimedia/tests/test_store_frame_failure.py
```

These tests check frame storage, sequential retries, concurrent duplicate requests, and cleanup after simulated database failures.

## 7. Integration Interfaces

### Evaluate a frame

```python
processed_image_bgr, blur_score, accepted = evaluate_frame(image_bgr)
```

- `image_bgr`: OpenCV BGR NumPy image
- `processed_image_bgr`: resized BGR image
- `blur_score`: numeric sharpness score
- `accepted`: boolean

### Store a frame

```python
frame_id, image_path = store_frame(
    session_id,
    captured_at,
    processed_image_bgr,
    blur_score
)
```

- `session_id`: nonempty string
- `captured_at`: timezone-aware Python datetime
- `processed_image_bgr`: uint8 BGR NumPy array
- `blur_score`: finite number
- Returns: database frame ID and relative JPEG path

The original capture timestamp must be preserved across retries, including microseconds.

A repeated `(session_id, captured_at)` returns the existing frame ID and image path without retaining another JPEG.

### Retrieve frame metadata

```python
frame = get_frame(frame_id)
```

Returns a metadata dictionary, or `None` if the frame does not exist.

### Load a JPEG

```python
image = load_image(image_path)
```

Returns an OpenCV BGR NumPy array.

## 8. Important Notes

- The multimedia functions use synchronous file and database operations.
- Database uniqueness prevents duplicate frame records.
- Existing database records and images must be preserved.
- Do not commit `.env`, virtual environments, or generated JPEGs.
- Full Samsung WebRTC integration has not yet been verified.
- Unexpected process interruption and recovery need additional testing.
