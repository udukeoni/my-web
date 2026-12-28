// functions/_utils/trusted-devices.js
// 관리자 신뢰 기기(Trusted Device) 쿠키 발급 및 검증 유틸리티
// - Wi-Fi 등 기존 환경에서 관리자 로그인 성공 시 HttpOnly 장기 쿠키를 발급하여
//   이후 LTE 등 유동 IP 환경에서도 포트폴리오 아이콘 노출을 허용한다.

export const TRUSTED_DEVICE_COOKIE_NAME = 'portfolio_device_token';
export const TRUSTED_DEVICE_MAX_AGE_SEC = 60 * 60 * 24 * 90; // 90일

export function isAdminAccount(user) {
    if (!user) return false;
    if (String(user.status || '').toUpperCase() === 'BLOCKED') return false;
    return user.role === 'ADMIN' || user.user_id === 'antmaster84';
}

export async function ensureTrustedDevicesTable(db) {
    await db.prepare(`
        CREATE TABLE IF NOT EXISTS trusted_devices (
            token_hash TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            user_agent TEXT,
            created_ip TEXT,
            created_at TEXT NOT NULL,
            last_used_at TEXT,
            expires_at_ms INTEGER NOT NULL
        )
    `).run();
}

function bytesToHex(bytes) {
    return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(value) {
    const encoded = new TextEncoder().encode(String(value));
    const digest = await crypto.subtle.digest('SHA-256', encoded);
    return bytesToHex(new Uint8Array(digest));
}

function parseCookies(cookieHeader) {
    const cookies = {};
    if (!cookieHeader) return cookies;
    for (const part of cookieHeader.split(';')) {
        const idx = part.indexOf('=');
        if (idx === -1) continue;
        const k = part.slice(0, idx).trim();
        const v = part.slice(idx + 1).trim();
        if (k) cookies[k] = v;
    }
    return cookies;
}

/**
 * 관리자 로그인 성공 시 신뢰 기기 토큰을 DB에 저장하고 Set-Cookie 문자열을 반환한다.
 */
export async function issueTrustedDeviceCookie(db, userId, clientIP, userAgent, kstTime) {
    await ensureTrustedDevicesTable(db);

    const nowMs = Date.now();
    const expiresAtMs = nowMs + TRUSTED_DEVICE_MAX_AGE_SEC * 1000;

    // 만료된 기기 토큰 정리
    await db.prepare('DELETE FROM trusted_devices WHERE expires_at_ms <= ?')
        .bind(nowMs)
        .run();

    const randomBytes = new Uint8Array(32);
    crypto.getRandomValues(randomBytes);
    const rawToken = bytesToHex(randomBytes);
    const tokenHash = await sha256Hex(rawToken);

    await db.prepare(`
        INSERT INTO trusted_devices (token_hash, user_id, user_agent, created_ip, created_at, last_used_at, expires_at_ms)
        VALUES (?, ?, ?, ?, ?, ?, ?)
    `).bind(
        tokenHash,
        userId,
        String(userAgent || '').slice(0, 255),
        String(clientIP || '').slice(0, 64),
        kstTime,
        kstTime,
        expiresAtMs
    ).run();

    return `${TRUSTED_DEVICE_COOKIE_NAME}=${rawToken}; Path=/; Max-Age=${TRUSTED_DEVICE_MAX_AGE_SEC}; SameSite=Lax; Secure; HttpOnly`;
}

/**
 * 요청 쿠키의 신뢰 기기 토큰이 유효한 관리자 기기인지 검증한다.
 */
export async function verifyTrustedDeviceCookie(db, request) {
    try {
        const cookies = parseCookies(request.headers.get('Cookie') || '');
        const rawToken = cookies[TRUSTED_DEVICE_COOKIE_NAME];
        if (!rawToken || !/^[0-9a-f]{64}$/i.test(rawToken)) {
            return false;
        }

        await ensureTrustedDevicesTable(db);
        const tokenHash = await sha256Hex(rawToken);
        const nowMs = Date.now();

        const row = await db.prepare(`
            SELECT td.token_hash, u.user_id, u.role, u.status
            FROM trusted_devices td
            JOIN users u ON u.user_id = td.user_id
            WHERE td.token_hash = ?
              AND td.expires_at_ms > ?
            LIMIT 1
        `).bind(tokenHash, nowMs).first();

        if (!row || !isAdminAccount(row)) {
            return false;
        }

        return true;
    } catch (_) {
        return false;
    }
}
