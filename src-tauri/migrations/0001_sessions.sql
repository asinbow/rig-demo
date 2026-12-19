CREATE TABLE IF NOT EXISTS sessions (
    id         text PRIMARY KEY,
    title      text NOT NULL,
    model      text NOT NULL,
    created_at bigint NOT NULL,
    updated_at bigint NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
    id         text PRIMARY KEY,
    session_id text NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
    seq        bigint NOT NULL,
    role       text NOT NULL,
    content    text NOT NULL,
    status     text NOT NULL,
    error      text,
    created_at bigint NOT NULL,
    UNIQUE (session_id, seq)
);

CREATE INDEX IF NOT EXISTS messages_session_seq
    ON messages (session_id, seq);

CREATE INDEX IF NOT EXISTS sessions_updated_at
    ON sessions (updated_at DESC);
