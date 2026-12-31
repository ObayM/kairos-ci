CREATE TABLE missing_reports (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users ON DELETE CASCADE,
    device_id BIGINT REFERENCES devices ON DELETE SET NULL,
    at TIMESTAMPTZ NOT NULL DEFAULT now(),
    kind TEXT NOT NULL,
    day DATE NOT NULL,
    note TEXT,
    facts JSONB NOT NULL,
    seen_at TIMESTAMPTZ
);
CREATE INDEX missing_reports_user_at ON missing_reports (user_id, at);
