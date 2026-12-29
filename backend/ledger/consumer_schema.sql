-- Consumer usage ledger (optional): LLM usage of NON-Hermes services
-- (Hindsight, future consumers). One row per traced request as reported by
-- the consumer's own usage API; written ONLY by the ledger daemon.

PRAGMA journal_mode=WAL;

CREATE TABLE IF NOT EXISTS consumer_requests (
    request_id TEXT PRIMARY KEY,
    consumer_id TEXT NOT NULL,
    started_at REAL NOT NULL,        -- epoch seconds (from the source timestamp)
    provider TEXT NOT NULL DEFAULT '',
    model TEXT NOT NULL DEFAULT '',
    scope TEXT NOT NULL DEFAULT '',
    operation TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT '',
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cached_tokens INTEGER NOT NULL DEFAULT 0,
    thoughts_tokens INTEGER NOT NULL DEFAULT 0,
    total_tokens INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_consumer_requests_cs
    ON consumer_requests(consumer_id, started_at);

-- Per-consumer bookkeeping (last successful poll, last error).
CREATE TABLE IF NOT EXISTS consumers_meta (
    consumer_id TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT,
    PRIMARY KEY (consumer_id, key)
);
