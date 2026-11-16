CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS sessions (
    session_id VARCHAR(100) PRIMARY KEY,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);


CREATE TABLE IF NOT EXISTS frames (
    frame_id BIGSERIAL PRIMARY KEY,
    session_id VARCHAR(100) NOT NULL,
    image_path TEXT NOT NULL,
    captured_at TIMESTAMPTZ,
    image_width INTEGER,
    image_height INTEGER,
    blur_score DOUBLE PRECISION,
    is_good BOOLEAN,

    FOREIGN KEY (session_id)
        REFERENCES sessions(session_id)
);

CREATE TABLE IF NOT EXISTS frame_objects (
    object_id BIGSERIAL PRIMARY KEY,
    frame_id BIGINT NOT NULL,
    label VARCHAR(100) NOT NULL,
    confidence DOUBLE PRECISION,
    bbox_x1 INTEGER,
    bbox_y1 INTEGER,
    bbox_x2 INTEGER,
    bbox_y2 INTEGER,

    FOREIGN KEY (frame_id)
        REFERENCES frames(frame_id)
        ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS frame_ocr (
    ocr_id BIGSERIAL PRIMARY KEY,
    frame_id BIGINT NOT NULL,
    recognized_text TEXT NOT NULL,
    confidence DOUBLE PRECISION,
    bbox_x1 INTEGER,
    bbox_y1 INTEGER,
    bbox_x2 INTEGER,
    bbox_y2 INTEGER,

    FOREIGN KEY (frame_id)
        REFERENCES frames(frame_id)
        ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS frame_embeddings (
    embedding_id BIGSERIAL PRIMARY KEY,
    frame_id BIGINT NOT NULL,
    embedding_type VARCHAR(20) NOT NULL,
    embedding vector(512),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,

    FOREIGN KEY (frame_id)
        REFERENCES frames(frame_id)
        ON DELETE CASCADE
);
