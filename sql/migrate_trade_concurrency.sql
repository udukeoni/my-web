-- sql/migrate_trade_concurrency.sql
-- 5단계: 중복 요청 멱등성(trade_idempotency_keys) 및 동시 거래 낙관적 제어(accounts.ledger_version + trade_ledger_locks)

ALTER TABLE accounts ADD COLUMN ledger_version INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS trade_idempotency_keys (
    user_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    response_json TEXT NOT NULL,
    status_code INTEGER NOT NULL DEFAULT 200,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    PRIMARY KEY (user_id, request_id)
);

CREATE INDEX IF NOT EXISTS idx_trade_idempotency_expires
ON trade_idempotency_keys (expires_at);

CREATE TABLE IF NOT EXISTS trade_ledger_locks (
    account_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (account_id, version)
);
