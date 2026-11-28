-- Stage 10: opt-in phone-owned scene history (non-destructive migration).
-- Does not automatically associate legacy sessions with any phone.
-- A secret is issued only to the native phone and the SHA-256 hash stored here.
CREATE TABLE IF NOT EXISTS walklin_history_identities (
    identity_id UUID PRIMARY KEY,
    recovery_hash CHAR(64) NOT NULL,
    retrieval_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS walklin_history_sessions (
    session_id VARCHAR(100) PRIMARY KEY
        REFERENCES sessions(session_id) ON DELETE CASCADE,
    identity_id UUID NOT NULL
        REFERENCES walklin_history_identities(identity_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS walklin_history_sessions_owner
ON walklin_history_sessions(identity_id);

-- Existing frames retain their original retention/novelty constraints.
-- Unowned legacy rows remain invisible to phone history search.
