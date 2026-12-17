// functions/_utils/ip-blocks.js
// IP 차단 테이블 스키마 보장(12시간 타이머/영구차단 컬럼 자동 마이그레이션) 및 만료 항목 정리(KST 기준)
import { getKstDateTimeString } from './mail.js';

export const IP_BLOCK_TTL_MINUTES = 12 * 60;

export function getIpBlockExpiresAtKst(offsetMinutes = IP_BLOCK_TTL_MINUTES) {
    return getKstDateTimeString(offsetMinutes);
}

/**
 * blocked_ips 테이블 생성 및 기존 테이블에 is_permanent, expires_at 컬럼이 없는 경우 안전하게 확장합니다.
 */
export async function ensureBlockedIpsTable(db) {
    await db.prepare(`
        CREATE TABLE IF NOT EXISTS blocked_ips (
            block_id INTEGER PRIMARY KEY AUTOINCREMENT,
            ip_address TEXT NOT NULL UNIQUE,
            user_id TEXT,
            attempt_time TEXT,
            reason TEXT,
            blocked_by TEXT,
            blocked_at TEXT NOT NULL,
            is_permanent INTEGER NOT NULL DEFAULT 0,
            expires_at TEXT
        )
    `).run();

    const tableInfo = await db.prepare('PRAGMA table_info(blocked_ips)').all();
    const columns = new Set((tableInfo.results || []).map((col) => col.name));

    if (!columns.has('is_permanent')) {
        await db.prepare('ALTER TABLE blocked_ips ADD COLUMN is_permanent INTEGER NOT NULL DEFAULT 0').run();
    }
    if (!columns.has('expires_at')) {
        await db.prepare('ALTER TABLE blocked_ips ADD COLUMN expires_at TEXT').run();
    }

    await db.prepare(`
        UPDATE blocked_ips
        SET expires_at = datetime(blocked_at, '+12 hours')
        WHERE COALESCE(is_permanent, 0) = 0
          AND (expires_at IS NULL OR TRIM(expires_at) = '')
          AND blocked_at IS NOT NULL
          AND TRIM(blocked_at) != ''
    `).run();
}

/**
 * 영구차단(is_permanent = 1)이 아닌 항목 중 KST 만료 시각이 지난 IP 차단을 자동 삭제합니다.
 */
export async function purgeExpiredBlockedIps(db) {
    const nowKst = getKstDateTimeString(0);
    await db.prepare(`
        DELETE FROM blocked_ips
        WHERE COALESCE(is_permanent, 0) = 0
          AND expires_at IS NOT NULL
          AND TRIM(expires_at) != ''
          AND expires_at <= ?
    `).bind(nowKst).run();
}
