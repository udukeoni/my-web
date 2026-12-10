-- migrate_dividend_history.sql
-- 종목별 배당/분배금 이력 캐시 테이블 (dividend_history)
-- 1단계: 네이버 증권(국내), Yahoo Finance(해외), trade_logs 역산 폴백 데이터 통합 캐싱

CREATE TABLE IF NOT EXISTS dividend_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticker TEXT NOT NULL,
    market TEXT NOT NULL,          -- 'KR' (국내) | 'US' (해외)
    pay_month INTEGER NOT NULL,    -- 1~12 (지급월 또는 배당락월 기준)
    ex_date TEXT,                  -- YYYY-MM-DD (배당락일/기준일)
    pay_date TEXT,                 -- YYYY-MM-DD (지급일)
    event_date TEXT NOT NULL,      -- YYYY-MM-DD (pay_date 우선, 없으면 ex_date — UNIQUE 키용)
    dps REAL NOT NULL,             -- 주당 배당/분배금
    currency TEXT NOT NULL,        -- 'KRW' | 'USD'
    source TEXT NOT NULL,          -- 'naver' | 'yahoo' | 'trade_logs'
    updated_at TEXT NOT NULL,      -- KST 'YYYY-MM-DD HH:mm:ss'
    UNIQUE (ticker, event_date, source)
);

CREATE INDEX IF NOT EXISTS idx_dividend_history_ticker_month
    ON dividend_history (ticker, pay_month);
