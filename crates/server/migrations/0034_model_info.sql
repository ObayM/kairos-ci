-- What OpenRouter's public list says about each model, refreshed daily. Keyed by the bare name with dashes for dots.
CREATE TABLE model_info (
    model TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    provider TEXT NOT NULL,
    provider_name TEXT NOT NULL,
    about TEXT NOT NULL,
    context BIGINT,
    max_output BIGINT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
