-- Persistent phone memory identity and privacy setting.
-- Existing sessions intentionally remain unowned (NULL) and are never claimed.
CREATE TABLE IF NOT EXISTS memory_owners (
    owner_id VARCHAR(100) PRIMARY KEY,
    secret_salt BYTEA NOT NULL,
    secret_verifier BYTEA NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS memory_settings (
    owner_id VARCHAR(100) PRIMARY KEY REFERENCES memory_owners(owner_id) ON DELETE CASCADE,
    image_retrieval_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE sessions ADD COLUMN IF NOT EXISTS memory_owner_id VARCHAR(100);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'sessions_memory_owner_fk'
    ) THEN
        ALTER TABLE sessions
            ADD CONSTRAINT sessions_memory_owner_fk
            FOREIGN KEY (memory_owner_id) REFERENCES memory_owners(owner_id);
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS sessions_memory_owner_idx ON sessions(memory_owner_id);
CREATE INDEX IF NOT EXISTS frames_owner_capture_idx
    ON frames(session_id, captured_at DESC);
