-- sql/migrate_terms_consent.sql
-- 회원가입 시 이용약관 · 개인정보 처리방침 동의 기록을 저장하기 위한 users 테이블 스키마 마이그레이션
-- 적용 방법:
--   로컬 D1: npx wrangler d1 execute portfolio-db --local --file=sql/migrate_terms_consent.sql
--   원격 D1: npx wrangler d1 execute portfolio-db --remote --file=sql/migrate_terms_consent.sql

-- 1. 약관 동의 여부, 동의 시각(KST), 동의 정책 버전 컬럼 추가
ALTER TABLE users ADD COLUMN terms_agreed INTEGER DEFAULT 0;
ALTER TABLE users ADD COLUMN terms_agreed_at TEXT;
ALTER TABLE users ADD COLUMN terms_version TEXT;

-- 2. 기존 레코드 정합성 보정
UPDATE users SET terms_agreed = 0 WHERE terms_agreed IS NULL;
