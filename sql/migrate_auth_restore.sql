-- sql/migrate_auth_restore.sql
-- ID/PW 회원가입, 이메일 인증, 4회차 잠금(is_locked/locked_at), 임시 비밀번호 변경(must_change_password) 복원용 마이그레이션
-- 적용 방법:
--   로컬 D1: npx wrangler d1 execute portfolio-db --local --file=sql/migrate_auth_restore.sql
--   원격 D1: npx wrangler d1 execute portfolio-db --remote --file=sql/migrate_auth_restore.sql

-- 1. 이메일 인증 완료 여부 (기존 회원 호환을 위해 기본값 1)
ALTER TABLE users ADD COLUMN email_verified INTEGER DEFAULT 1;

-- 2. 계정 잠금 플래그 및 잠금 시각 (KST: YYYY-MM-DD HH:mm:ss)
ALTER TABLE users ADD COLUMN is_locked INTEGER DEFAULT 0;
ALTER TABLE users ADD COLUMN locked_at TEXT;

-- 3. 임시 비밀번호 로그인 후 비밀번호 변경 필요 플래그
ALTER TABLE users ADD COLUMN must_change_password INTEGER DEFAULT 0;

-- 4. 기존 레코드 정합성 보정
UPDATE users SET email_verified = 1 WHERE email_verified IS NULL;
UPDATE users SET is_locked = CASE WHEN status = 'LOCKED' THEN 1 ELSE 0 END WHERE is_locked IS NULL;
UPDATE users SET must_change_password = 0 WHERE must_change_password IS NULL;

-- 5. 관리자 쪽지함 및 이메일 인증 테이블 보장 (이미 존재하면 유지)
CREATE TABLE IF NOT EXISTS admin_messages (
    msg_id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    msg_type TEXT DEFAULT 'UNLOCK_REQUEST',
    title TEXT NOT NULL,
    content TEXT NOT NULL,
    is_read INTEGER DEFAULT 0,
    is_resolved INTEGER DEFAULT 0,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS email_verifications (
    verify_id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL,
    code TEXT NOT NULL,
    verified INTEGER DEFAULT 0,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
);

-- 6. 조회 성능용 인덱스
CREATE INDEX IF NOT EXISTS idx_admin_messages_user_resolved ON admin_messages(user_id, msg_type, is_resolved);
CREATE INDEX IF NOT EXISTS idx_email_verifications_email ON email_verifications(email, verify_id);
