
BEGIN;

-- Stop if duplicate session/timestamp pairs exist
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM frames
        WHERE captured_at IS NOT NULL
        GROUP BY session_id, captured_at
        HAVING COUNT(*) > 1
    ) THEN
        RAISE EXCEPTION
            'Duplicate frame timestamps found. Migration stopped.';
    END IF;
END
$$;

-- Add the unique constraint only if it does not already exist
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'unique_session_capture'
          AND conrelid = 'frames'::regclass
    ) THEN
        ALTER TABLE frames
        ADD CONSTRAINT unique_session_capture
        UNIQUE (session_id, captured_at);
    END IF;
END
$$;

COMMIT;
