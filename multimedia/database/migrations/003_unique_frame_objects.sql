
BEGIN;

-- Stop if duplicate YOLO detections exist
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM frame_objects
        GROUP BY frame_id, label,
                 bbox_x1, bbox_y1, bbox_x2, bbox_y2
        HAVING COUNT(*) > 1
    ) THEN
        RAISE EXCEPTION
            'Duplicate YOLO detections found. Migration stopped.';
    END IF;
END
$$;

-- Add a unique constraint for YOLO detections
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'unique_frame_object'
          AND conrelid = 'frame_objects'::regclass
    ) THEN
        ALTER TABLE frame_objects
        ADD CONSTRAINT unique_frame_object
        UNIQUE (
            frame_id,
            label,
            bbox_x1,
            bbox_y1,
            bbox_x2,
            bbox_y2
        );
    END IF;
END
$$;

COMMIT;
