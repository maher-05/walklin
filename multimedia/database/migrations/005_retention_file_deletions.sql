-- Stage 8. Run once on each database (production already has this table).
CREATE TABLE IF NOT EXISTS retention_file_deletions (
    deletion_id BIGSERIAL PRIMARY KEY,
    image_path TEXT NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
