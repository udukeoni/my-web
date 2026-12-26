-- sql/anon-tables.sql
-- 익명 포트폴리오 전용 D1 테이블 분리 스키마 (portfolio-db 내 기존 users/accounts/holdings/trade_logs 테이블과 완전 분리)

-- 1. 익명 이관 회원 메타 테이블
CREATE TABLE IF NOT EXISTS anon_members (
    anon_member_id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL UNIQUE,
    email TEXT,
    nickname TEXT,
    anon_session_id TEXT,
    status TEXT NOT NULL DEFAULT 'ACTIVE',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_anon_members_session
    ON anon_members (anon_session_id);

-- 2. 익명 이관 계좌 테이블
CREATE TABLE IF NOT EXISTS anon_accounts (
    account_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    account_name TEXT NOT NULL,
    broker TEXT NOT NULL DEFAULT '증권사',
    account_type TEXT NOT NULL,
    strategy TEXT,
    cash_balance REAL NOT NULL DEFAULT 0,
    anon_session_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_anon_accounts_user
    ON anon_accounts (user_id, created_at DESC);

-- 3. 익명 이관 보유 종목 테이블
CREATE TABLE IF NOT EXISTS anon_holdings (
    holding_id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id TEXT NOT NULL,
    ticker TEXT NOT NULL,
    asset_name TEXT,
    quantity REAL NOT NULL DEFAULT 0,
    avg_buy_price REAL NOT NULL DEFAULT 0,
    target_weight REAL NOT NULL DEFAULT 0.0,
    total_buy_amount REAL NOT NULL DEFAULT 0,
    updated_at TEXT,
    UNIQUE (account_id, ticker)
);

CREATE INDEX IF NOT EXISTS idx_anon_holdings_account
    ON anon_holdings (account_id);

-- 4. 익명 이관 거래 원장 테이블
CREATE TABLE IF NOT EXISTS anon_trade_logs (
    trade_id INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id TEXT NOT NULL,
    trade_date TEXT NOT NULL,
    trade_type TEXT NOT NULL,
    ticker TEXT NOT NULL,
    asset_name TEXT,
    quantity REAL DEFAULT 0,
    unit_price REAL DEFAULT 0,
    settle_amount REAL NOT NULL DEFAULT 0,
    fee REAL DEFAULT 0,
    tax REAL DEFAULT 0,
    memo TEXT,
    fx_rate REAL,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_anon_trade_logs_account_date
    ON anon_trade_logs (account_id, trade_date DESC, trade_id DESC);

-- 5. 익명 이관 배치 멱등성 테이블 (anon_import_batch_id 유니크 제약)
CREATE TABLE IF NOT EXISTS anon_import_batches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    anon_import_batch_id TEXT NOT NULL UNIQUE,
    user_id TEXT NOT NULL,
    anon_session_id TEXT,
    account_id TEXT NOT NULL,
    imported_accounts INTEGER NOT NULL DEFAULT 0,
    imported_holdings INTEGER NOT NULL DEFAULT 0,
    imported_trades INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_anon_import_batches_user
    ON anon_import_batches (user_id, created_at DESC);
