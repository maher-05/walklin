
BEGIN;

-- Stop safely if any frame already has multiple OCR records
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM frame_ocr
        GROUP BY frame_id
        HAVING COUNT(*) > 1
    ) THEN
        RAISE EXCEPTION
            'Duplicate OCR records found. Migration stopped.';
    END IF;
END
$$;

-- Add the uniqueness constraint only if it does not exist
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'unique_frame_ocr'
          AND conrelid = 'frame_ocr'::regclass
    ) THEN
        ALTER TABLE frame_ocr
        ADD CONSTRAINT unique_frame_ocr
        UNIQUE (frame_id);
    END IF;
END
$$;

COMMIT;
