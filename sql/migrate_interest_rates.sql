-- migrate_interest_rates.sql
-- SAMSUNG_CMA, WELCOME_PARK 및 예금/CMA 계좌 현재 적용 금리 관리 테이블
-- 금리 변동 이력은 남기지 않고 계좌별 현재 적용 금리 1건만 관리 (account_id PRIMARY KEY)

CREATE TABLE IF NOT EXISTS account_interest_rates (
    account_id TEXT PRIMARY KEY,
    product_name TEXT,
    annual_rate REAL NOT NULL,
    base_rate REAL,
    tax_rate REAL DEFAULT 15.4,
    source_type TEXT,
    rate_as_of TEXT,
    updated_at TEXT
);

INSERT INTO account_interest_rates (
    account_id,
    product_name,
    annual_rate,
    base_rate,
    tax_rate,
    source_type,
    rate_as_of,
    updated_at
) VALUES
    ('SAMSUNG_CMA', '삼성증권 CMA-MMW', 3.07, NULL, 15.4, 'manual', '2026-12-08', '2026-12-08 09:00:00'),
    ('WELCOME_PARK', '웰컴 주거래통장', 3.30, 0.80, 15.4, 'manual', '2026-12-08', '2026-12-08 09:00:00')
ON CONFLICT(account_id) DO NOTHING;
