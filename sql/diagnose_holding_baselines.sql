-- sql/diagnose_holding_baselines.sql
-- [읽기 전용] holdings ∪ trade_logs 전체 (account_id, ticker) 대상 기초잔고 사전 진단 쿼리
-- 주의: 이 파일은 SELECT 전용이며 DB를 수정하지 않습니다.
-- 실행 예시 (사용자 승인 후):
--   npx wrangler d1 execute portfolio-db --remote --file=sql/diagnose_holding_baselines.sql

WITH all_pairs AS (
    SELECT account_id, ticker FROM holdings
    UNION
    SELECT DISTINCT account_id, ticker
    FROM trade_logs
    WHERE trade_type IN ('매수', '매도')
      AND ticker NOT IN ('CASH', 'INTEREST')
),
ordered_logs AS (
    SELECT
        account_id,
        ticker,
        trade_id,
        trade_date,
        trade_type,
        quantity,
        settle_amount,
        SUM(CASE WHEN trade_type = '매수' THEN quantity ELSE -quantity END)
            OVER (PARTITION BY account_id, ticker ORDER BY trade_date ASC, trade_id ASC) AS running_qty
    FROM trade_logs
    WHERE trade_type IN ('매수', '매도')
      AND ticker NOT IN ('CASH', 'INTEREST')
),
log_summary AS (
    SELECT
        account_id,
        ticker,
        COUNT(*) AS log_count,
        SUM(CASE WHEN trade_type = '매수' THEN quantity ELSE 0 END) AS total_buy_qty,
        SUM(CASE WHEN trade_type = '매도' THEN quantity ELSE 0 END) AS total_sell_qty,
        MIN(running_qty) AS min_running_qty,
        MIN(trade_date) AS first_trade_date,
        MAX(trade_date) AS last_trade_date
    FROM ordered_logs
    GROUP BY account_id, ticker
)
SELECT
    p.account_id,
    COALESCE(a.user_id, 'antmaster84') AS owner_user_id,
    a.account_type,
    p.ticker,
    COALESCE(h.quantity, 0) AS cur_holding_qty,
    COALESCE(h.total_buy_amount, 0) AS cur_holding_buy_amt,
    COALESCE(h.avg_buy_price, 0) AS cur_holding_avg,
    COALESCE(ls.log_count, 0) AS log_count,
    COALESCE(ls.total_buy_qty, 0) AS log_buy_qty,
    COALESCE(ls.total_sell_qty, 0) AS log_sell_qty,
    ROUND(COALESCE(ls.total_buy_qty, 0) - COALESCE(ls.total_sell_qty, 0), 6) AS net_log_qty,
    COALESCE(ls.min_running_qty, 0) AS min_running_qty,
    ls.first_trade_date,
    ls.last_trade_date
FROM all_pairs p
LEFT JOIN accounts a ON p.account_id = a.account_id
LEFT JOIN holdings h ON p.account_id = h.account_id AND p.ticker = h.ticker
LEFT JOIN log_summary ls ON p.account_id = ls.account_id AND p.ticker = ls.ticker
ORDER BY owner_user_id, p.account_id, p.ticker;
