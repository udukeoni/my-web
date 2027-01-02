// functions/_utils/auth.js
// 공용 HMAC-SHA256 서명 세션 쿠키 발급·검증, 사용자 상태/권한 확인, CRON 시크릿 검증 유틸리티

export const AUTH_COOKIE_NAME = 'auth_token';
export const AUTH_SESSION_MAX_AGE_SEC = 3600; // 1시간
export const AUTH_CONFIG_ERROR_CODE = 'AUTH_CONFIG_ERROR';

export class SessionConfigError extends Error {
    constructor(message = '서버 인증 설정(SESSION_SECRET)이 구성되지 않았습니다.') {
        super(message);
        this.name = 'SessionConfigError';
        this.status = 500;
        this.code = AUTH_CONFIG_ERROR_CODE;
    }
}

export function jsonResponse(body, status = 200, extraHeaders = {}) {
    const headers = new Headers({
        'Content-Type': 'application/json; charset=UTF-8',
        'Cache-Control': 'no-cache'
    });
    if (extraHeaders instanceof Headers) {
        extraHeaders.forEach((value, key) => headers.append(key, value));
    } else {
        for (const [key, value] of Object.entries(extraHeaders || {})) {
            if (Array.isArray(value)) {
                value.forEach(v => headers.append(key, v));
            } else if (value !== undefined && value !== null) {
                headers.set(key, value);
            }
        }
    }
    return new Response(JSON.stringify(body), { status, headers });
}

export function parseCookies(cookieHeader) {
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

function getSessionSecret(env) {
    const raw = String(env?.SESSION_SECRET || '').trim();
    if (!raw) {
        throw new SessionConfigError();
    }
    return raw;
}

function bytesToHex(bytes) {
    return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

function encodeBase64UrlUtf8(str) {
    const bytes = new TextEncoder().encode(str);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeBase64UrlUtf8(b64url) {
    const normalized = String(b64url || '').replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (normalized.length % 4)) % 4;
    const binary = atob(normalized + '='.repeat(padLen));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
}

async function hmacSha256Hex(message, secret) {
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey(
        'raw',
        enc.encode(secret),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign']
    );
    const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
    return bytesToHex(new Uint8Array(sig));
}

export function timingSafeEqual(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) {
        return false;
    }
    let diff = 0;
    for (let i = 0; i < a.length; i++) {
        diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    }
    return diff === 0;
}

export function buildAuthCookieHeader(request, token, maxAgeSec = AUTH_SESSION_MAX_AGE_SEC) {
    let isHttps = true;
    try {
        isHttps = new URL(request.url).protocol === 'https:';
    } catch (_) {
        isHttps = true;
    }
    const secureAttr = isHttps ? '; Secure' : '';
    return `${AUTH_COOKIE_NAME}=${token}; Path=/; Max-Age=${maxAgeSec}; SameSite=Lax; HttpOnly${secureAttr}`;
}

export function buildExpiredAuthCookieHeader(request) {
    return buildAuthCookieHeader(request, '', 0);
}

/**
 * HMAC-SHA256 서명된 auth_token 문자열을 생성한다.
 * 형식: <base64url(payloadJson)>.<hex(hmacSha256)>
 */
export async function createSignedSessionToken(payload, env, maxAgeSec = AUTH_SESSION_MAX_AGE_SEC) {
    const nowMs = Date.now();
    const fullPayload = {
        ...payload,
        iat: nowMs,
        exp: nowMs + maxAgeSec * 1000,
        timestamp: nowMs
    };
    const encodedPayload = encodeBase64UrlUtf8(JSON.stringify(fullPayload));
    const secret = getSessionSecret(env);
    const sigHex = await hmacSha256Hex(encodedPayload, secret);
    return `${encodedPayload}.${sigHex}`;
}

/**
 * 요청 쿠키의 auth_token 서명과 만료시간을 검증한다.
 */
export async function verifySession(request, env) {
    let secret;
    try {
        secret = getSessionSecret(env);
    } catch (err) {
        return {
            valid: false,
            status: 500,
            code: AUTH_CONFIG_ERROR_CODE,
            error: err.message
        };
    }

    const cookies = parseCookies(request.headers.get('Cookie') || '');
    const token = cookies[AUTH_COOKIE_NAME];
    if (!token) {
        return { valid: false, status: 401, error: '인증 세션이 없습니다. 로그인해 주세요.' };
    }

    const dotIdx = token.lastIndexOf('.');
    if (dotIdx <= 0) {
        return { valid: false, status: 401, error: '세션 서명이 유효하지 않습니다. 다시 로그인해 주세요.' };
    }

    const encodedPayload = token.slice(0, dotIdx);
    const sigHex = token.slice(dotIdx + 1);
    if (!/^[0-9a-f]{64}$/i.test(sigHex)) {
        return { valid: false, status: 401, error: '세션 서명 형식이 올바르지 않습니다.' };
    }

    try {
        const expectedSig = await hmacSha256Hex(encodedPayload, secret);
        if (!timingSafeEqual(sigHex.toLowerCase(), expectedSig)) {
            return { valid: false, status: 401, error: '세션 서명 검증에 실패했습니다. 다시 로그인해 주세요.' };
        }

        const decodedJson = decodeBase64UrlUtf8(encodedPayload);
        const session = JSON.parse(decodedJson);

        if (!session || !session.user_id || typeof session.user_id !== 'string') {
            return { valid: false, status: 401, error: '세션 정보가 올바르지 않습니다.' };
        }

        const expMs = Number(session.exp || 0);
        if (!Number.isFinite(expMs) || Date.now() > expMs) {
            return { valid: false, status: 401, error: '로그인 세션이 만료되었습니다. 다시 로그인해 주세요.' };
        }

        return { valid: true, session };
    } catch (_) {
        return { valid: false, status: 401, error: '세션 정보가 올바르지 않습니다.' };
    }
}

/**
 * DB 기준 현재 사용자 존재·상태·권한을 실시간 검증한다.
 */
export async function resolveCurrentUser(db, session) {
    const dbUser = await db.prepare(
        'SELECT user_id, email, nickname, role, status, email_verified, is_locked, must_change_password FROM users WHERE user_id = ?'
    ).bind(session.user_id).first();

    if (!dbUser) {
        return { ok: false, status: 401, error: '유효하지 않은 사용자 세션입니다.' };
    }

    if (String(dbUser.role || '').toUpperCase() === 'NPC') {
        return { ok: false, status: 403, error: 'NPC 계정은 접근할 수 없습니다.' };
    }

    if (dbUser.status === 'BLOCKED') {
        return { ok: false, status: 403, error: '정지(차단)된 계정은 접근할 수 없습니다.' };
    }

    if (dbUser.status === 'LOCKED' || Number(dbUser.is_locked || 0) === 1) {
        return { ok: false, status: 403, error: '잠긴 계정은 접근할 수 없습니다.' };
    }

    if (dbUser.status === 'PENDING' || Number(dbUser.email_verified ?? 1) === 0) {
        return { ok: false, status: 403, error: '이메일 인증이 완료되지 않은 계정입니다.' };
    }

    const roleUpper = String(dbUser.role || '').toUpperCase();
    const isAdmin = roleUpper === 'ADMIN' || dbUser.user_id === 'antmaster84';
    return { ok: true, user: dbUser, isAdmin, role: roleUpper };
}

/**
 * 요청의 세션 검증 + DB 사용자 검증을 한 번에 수행한다.
 */
export async function requireAuthenticatedUser(context) {
    const { request, env } = context;
    const auth = await verifySession(request, env);
    if (!auth.valid) {
        return { ok: false, status: auth.status, code: auth.code, error: auth.error };
    }
    return await resolveCurrentUser(env.DB, auth.session);
}

/**
 * 배치·크론 엔드포인트용 시크릿 또는 관리자 세션 검증.
 * - env.CRON_SECRET 이 설정되어 있으면 x-cron-secret / Authorization: Bearer 헤더와 상수시간 비교
 * - 시크릿이 없거나 일치하지 않으면 로그인된 ADMIN 세션인지 확인
 * - 둘 다 충족하지 않으면 401/403 거부 (CRON_SECRET 미설정 시 무인증 통과 방지)
 */
export async function verifyCronOrAdmin(context) {
    const { request, env } = context;
    const configuredSecret = String(env?.CRON_SECRET || '').trim();
    const headerSecret = String(
        request.headers.get('x-cron-secret') ||
        request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ||
        ''
    ).trim();

    if (configuredSecret && headerSecret && timingSafeEqual(headerSecret, configuredSecret)) {
        return { ok: true, via: 'cron_secret', actorId: 'cron' };
    }

    const cookies = parseCookies(request.headers.get('Cookie') || '');
    if (cookies[AUTH_COOKIE_NAME]) {
        const auth = await verifySession(request, env);
        if (auth.valid) {
            const actor = await resolveCurrentUser(env.DB, auth.session);
            if (!actor.ok) {
                return { ok: false, status: actor.status, error: actor.error };
            }
            if (!actor.isAdmin) {
                return { ok: false, status: 403, error: '관리자(ADMIN) 권한이 필요합니다.' };
            }
            return { ok: true, via: 'admin_session', actorId: actor.user.user_id, actor };
        }
        if (auth.status === 500) {
            return { ok: false, status: 500, code: auth.code, error: auth.error };
        }
    }

    return {
        ok: false,
        status: 401,
        error: '유효한 CRON 시크릿 또는 관리자(ADMIN) 세션이 필요합니다.'
    };
}
