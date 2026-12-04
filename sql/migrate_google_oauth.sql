-- sql/migrate_google_oauth.sql
-- 하이브리드 인증(로컬 ID/PW + Google OAuth) 전환을 위한 users 테이블 스키마 마이그레이션
-- 적용 방법:
--   로컬 D1: npx wrangler d1 execute portfolio-db --local --file=sql/migrate_google_oauth.sql
--   원격 D1: npx wrangler d1 execute portfolio-db --remote --file=sql/migrate_google_oauth.sql

-- 1. Google 고유 식별자(sub) 컬럼 추가 (SQLite ALTER TABLE 제약으로 UNIQUE는 인덱스로 부여)
ALTER TABLE users ADD COLUMN google_id TEXT;

-- 2. 인증 제공자 컬럼 추가 ('local' | 'google')
ALTER TABLE users ADD COLUMN auth_provider TEXT DEFAULT 'local';

-- 3. 기존 레코드의 auth_provider 기본값 보정
UPDATE users SET auth_provider = 'local' WHERE auth_provider IS NULL;

-- 4. google_id 고유 인덱스 생성 (NULL 제외 중복 방지)
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_id ON users(google_id) WHERE google_id IS NOT NULL;
