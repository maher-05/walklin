
BEGIN;

-- Stop if duplicate embeddings already exist
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM frame_embeddings
        GROUP BY frame_id, embedding_type
        HAVING COUNT(*) > 1
    ) THEN
        RAISE EXCEPTION
            'Duplicate embeddings found. Migration stopped.';
    END IF;
END
$$;

-- Allow one embedding per frame and type
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'unique_frame_embedding'
          AND conrelid = 'frame_embeddings'::regclass
    ) THEN
        ALTER TABLE frame_embeddings
        ADD CONSTRAINT unique_frame_embedding
        UNIQUE (frame_id, embedding_type);
    END IF;
END
$$;

COMMIT;
