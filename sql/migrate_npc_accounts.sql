-- sql/migrate_npc_accounts.sql
-- NPC 권한 체계 도입 및 bf_ant(BF개미), cm_ant(CM개미) 멱등성 생성 + 초기 50,000,000원 현금 계좌 / {user_id}_ALL 스냅샷 초기화
-- 적용 방법:
--   로컬 D1: npx wrangler d1 execute portfolio-db --local --file=sql/migrate_npc_accounts.sql
--   원격 D1: npx wrangler d1 execute portfolio-db --remote --file=sql/migrate_npc_accounts.sql

-- 1. NPC 계정 2종 멱등 생성 (일반 로그인/OAuth 차단용 auth_provider='npc', 사용 불가 password_hash)
INSERT INTO users (
    user_id, password_hash, nickname, email, email_verified,
    google_id, auth_provider, role, status, failed_attempts,
    is_locked, locked_at, must_change_password, terms_agreed, terms_agreed_at,
    terms_version, created_at
)
VALUES (
    'bf_ant',
    '!NPC_LOGIN_DISABLED!',
    'BF개미',
    NULL,
    1,
    NULL,
    'npc',
    'NPC',
    'ACTIVE',
    0,
    0,
    NULL,
    0,
    1,
    datetime('now', '+9 hours'),
    '2026-12-05',
    datetime('now', '+9 hours')
)
ON CONFLICT(user_id) DO UPDATE SET
    password_hash = excluded.password_hash,
    nickname = excluded.nickname,
    email = NULL,
    google_id = NULL,
    auth_provider = 'npc',
    role = 'NPC',
    status = 'ACTIVE',
    failed_attempts = 0,
    is_locked = 0,
    locked_at = NULL,
    must_change_password = 0;

INSERT INTO users (
    user_id, password_hash, nickname, email, email_verified,
    google_id, auth_provider, role, status, failed_attempts,
    is_locked, locked_at, must_change_password, terms_agreed, terms_agreed_at,
    terms_version, created_at
)
VALUES (
    'cm_ant',
    '!NPC_LOGIN_DISABLED!',
    'CM개미',
    NULL,
    1,
    NULL,
    'npc',
    'NPC',
    'ACTIVE',
    0,
    0,
    NULL,
    0,
    1,
    datetime('now', '+9 hours'),
    '2026-12-05',
    datetime('now', '+9 hours')
)
ON CONFLICT(user_id) DO UPDATE SET
    password_hash = excluded.password_hash,
    nickname = excluded.nickname,
    email = NULL,
    google_id = NULL,
    auth_provider = 'npc',
    role = 'NPC',
    status = 'ACTIVE',
    failed_attempts = 0,
    is_locked = 0,
    locked_at = NULL,
    must_change_password = 0;

-- 2. NPC 초기 50,000,000원 현금 계좌 멱등 개설 (이미 계좌가 존재하면 중복/덮어쓰기 방지)
INSERT INTO accounts (account_id, account_name, broker, account_type, strategy, cash_balance, user_id)
SELECT 'BF_ANT_MAIN', 'BF개미 기본계좌', '증권사', '일반계좌', '밴드 리밸런싱', 50000000, 'bf_ant'
WHERE NOT EXISTS (SELECT 1 FROM accounts WHERE user_id = 'bf_ant')
ON CONFLICT(account_id) DO NOTHING;

INSERT INTO accounts (account_id, account_name, broker, account_type, strategy, cash_balance, user_id)
SELECT 'CM_ANT_MAIN', 'CM개미 기본계좌', '증권사', '일반계좌', '밴드 리밸런싱', 50000000, 'cm_ant'
WHERE NOT EXISTS (SELECT 1 FROM accounts WHERE user_id = 'cm_ant')
ON CONFLICT(account_id) DO NOTHING;

-- 3. 리밸런싱 기본 현금 비중 설정 멱등 등록
INSERT INTO rebalance_settings (account_id, ticker, target_weight, band_min, band_max)
SELECT 'BF_ANT_MAIN', 'CASH', 10.0, 8.0, 12.0
WHERE EXISTS (SELECT 1 FROM accounts WHERE account_id = 'BF_ANT_MAIN')
ON CONFLICT(account_id, ticker) DO NOTHING;

INSERT INTO rebalance_settings (account_id, ticker, target_weight, band_min, band_max)
SELECT 'CM_ANT_MAIN', 'CASH', 10.0, 8.0, 12.0
WHERE EXISTS (SELECT 1 FROM accounts WHERE account_id = 'CM_ANT_MAIN')
ON CONFLICT(account_id, ticker) DO NOTHING;

-- 4. {user_id}_ALL 기준 및 기본 계좌 초기 스냅샷(KST) 멱등 생성 (기존 스냅샷 이력이 없을 때만 초기화)
INSERT INTO daily_snapshots (snapshot_date, account_id, invested, net_worth, updated_at)
SELECT date('now', '+9 hours'), 'bf_ant_ALL', 50000000, 50000000, datetime('now', '+9 hours')
WHERE NOT EXISTS (SELECT 1 FROM daily_snapshots WHERE account_id = 'bf_ant_ALL')
ON CONFLICT(snapshot_date, account_id) DO NOTHING;

INSERT INTO daily_snapshots (snapshot_date, account_id, invested, net_worth, updated_at)
SELECT date('now', '+9 hours'), 'cm_ant_ALL', 50000000, 50000000, datetime('now', '+9 hours')
WHERE NOT EXISTS (SELECT 1 FROM daily_snapshots WHERE account_id = 'cm_ant_ALL')
ON CONFLICT(snapshot_date, account_id) DO NOTHING;

INSERT INTO daily_snapshots (snapshot_date, account_id, invested, net_worth, updated_at)
SELECT date('now', '+9 hours'), 'BF_ANT_MAIN', 50000000, 50000000, datetime('now', '+9 hours')
WHERE EXISTS (SELECT 1 FROM accounts WHERE account_id = 'BF_ANT_MAIN')
  AND NOT EXISTS (SELECT 1 FROM daily_snapshots WHERE account_id = 'BF_ANT_MAIN')
ON CONFLICT(snapshot_date, account_id) DO NOTHING;

INSERT INTO daily_snapshots (snapshot_date, account_id, invested, net_worth, updated_at)
SELECT date('now', '+9 hours'), 'CM_ANT_MAIN', 50000000, 50000000, datetime('now', '+9 hours')
WHERE EXISTS (SELECT 1 FROM accounts WHERE account_id = 'CM_ANT_MAIN')
  AND NOT EXISTS (SELECT 1 FROM daily_snapshots WHERE account_id = 'CM_ANT_MAIN')
ON CONFLICT(snapshot_date, account_id) DO NOTHING;
