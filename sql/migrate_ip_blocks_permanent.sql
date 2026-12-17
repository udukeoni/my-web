-- blocked_ips 테이블 영구차단(is_permanent) 및 12시간 만료 시각(expires_at, KST) 컬럼 확장 마이그레이션

ALTER TABLE blocked_ips ADD COLUMN is_permanent INTEGER NOT NULL DEFAULT 0;
ALTER TABLE blocked_ips ADD COLUMN expires_at TEXT;

-- 기존 12시간 타이머 차단 행에 대해 blocked_at + 12시간(KST) 만료 시각 보정
UPDATE blocked_ips
SET expires_at = datetime(blocked_at, '+12 hours')
WHERE COALESCE(is_permanent, 0) = 0
  AND (expires_at IS NULL OR TRIM(expires_at) = '')
  AND blocked_at IS NOT NULL
  AND TRIM(blocked_at) != '';
