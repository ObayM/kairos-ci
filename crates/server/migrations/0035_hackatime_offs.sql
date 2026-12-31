-- When a synced project was turned off, so the time spent on it then isn't sent once it's on again. end_ts is NULL while it's off.
CREATE TABLE hackatime_offs (
    user_id BIGINT NOT NULL,
    project TEXT NOT NULL,
    start_ts DOUBLE PRECISION NOT NULL,
    end_ts DOUBLE PRECISION,
    PRIMARY KEY (user_id, project, start_ts),
    FOREIGN KEY (user_id, project) REFERENCES hackatime_sync ON DELETE CASCADE
);
INSERT INTO hackatime_offs (user_id, project, start_ts) SELECT user_id, project, extract(epoch FROM now()) FROM hackatime_sync WHERE NOT enabled;
