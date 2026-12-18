-- sql/migrate_village_ants.sql
-- 전설개미마을 NPC(bf_ant, cm_ant) 턴 로그 및 4단계 타임테이블 테이블 추가
-- 적용 방법:
--   로컬 D1: npx wrangler d1 execute portfolio-db --local --file=sql/migrate_village_ants.sql
--   원격 D1: npx wrangler d1 execute portfolio-db --remote --file=sql/migrate_village_ants.sql

CREATE TABLE IF NOT EXISTS legend_ant_logs (
    log_id INTEGER PRIMARY KEY AUTOINCREMENT,
    ant_id TEXT NOT NULL,
    turn_id TEXT NOT NULL,
    action_type TEXT NOT NULL,          -- '매수' | '매도' | '관망'
    ticker TEXT,
    asset_name TEXT,
    quantity INTEGER DEFAULT 0,
    unit_price INTEGER DEFAULT 0,
    settle_amount INTEGER DEFAULT 0,
    headline TEXT NOT NULL,             -- 최신 말풍선 헤드라인
    reason TEXT,                        -- 전략 판단 근거 요약
    tier TEXT,                          -- 현재 개미 티어
    net_worth INTEGER DEFAULT 0,        -- 턴 종료 시점 순자산(KRW)
    profit_rate REAL DEFAULT 0,         -- 턴 종료 시점 수익률(%)
    created_at TEXT NOT NULL            -- KST 'YYYY-MM-DD HH:mm:ss'
);

CREATE INDEX IF NOT EXISTS idx_legend_ant_logs_ant_created
    ON legend_ant_logs (ant_id, created_at DESC, log_id DESC);

CREATE INDEX IF NOT EXISTS idx_legend_ant_logs_turn
    ON legend_ant_logs (turn_id, ant_id);

CREATE TABLE IF NOT EXISTS legend_ant_timetables (
    step_id INTEGER PRIMARY KEY AUTOINCREMENT,
    turn_id TEXT NOT NULL,
    ant_id TEXT NOT NULL,
    step_order INTEGER NOT NULL,        -- 1: 시황 분석, 2: 종목 선택, 3: 금액·비중 조절, 4: 매매 실행
    step_key TEXT NOT NULL,             -- 'MARKET_ANALYSIS' | 'STOCK_SELECTION' | 'ALLOCATION_SIZING' | 'TRADE_EXECUTION'
    step_title TEXT NOT NULL,           -- '시황 분석' | '종목 선택' | '금액·비중 조절' | '매매 실행'
    status TEXT NOT NULL DEFAULT 'DONE',
    summary TEXT NOT NULL,
    detail_json TEXT,
    created_at TEXT NOT NULL,           -- KST 'YYYY-MM-DD HH:mm:ss'
    UNIQUE (turn_id, ant_id, step_order)
);

CREATE INDEX IF NOT EXISTS idx_legend_ant_timetables_ant_created
    ON legend_ant_timetables (ant_id, created_at DESC, step_order ASC);
