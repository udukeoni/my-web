-- trade_logs 거래 당시 USD/KRW 환율(fx_rate) 컬럼 추가
-- SQLite/D1은 ADD COLUMN IF NOT EXISTS를 지원하지 않으므로 원격 D1에서 1회 실행 (이미 존재 시 runtime ensureTradeLogsFxRateColumn은 자동 건너뜀)
ALTER TABLE trade_logs ADD COLUMN fx_rate REAL;
