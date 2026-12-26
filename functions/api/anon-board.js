// functions/api/anon-board.js
// 메인 화면 익명 게시판 공개 API (비회원 HttpOnly 서명 쿠키 세션 기반 닉네임 발급·조회·작성, 30초 쿨다운, 순수 텍스트 검증)
import { getKstDateTimeString } from '../_utils/mail.js';
import { validateBoardText } from '../_utils/board-filter.js';

const ANON_COOKIE_NAME = 'anon_session';
const ANON_COOKIE_MAX_AGE = 60 * 60 * 24 * 30; // 30일
const COOLDOWN_MS = 30 * 1000; // 30초 쿨다운
const DEFAULT_LIMIT = 8;
const MAX_LIMIT = 20;

function jsonResponse(body, status = 200, extraHeaders = {}) {
    return new Response(JSON.stringify(body), {
        status,
        headers: {
            'Content-Type': 'application/json; charset=UTF-8',
            'Cache-Control': 'no-cache',
            ...extraHeaders
        }
    });
}

function parseCookies(request) {
    const cookieHeader = request.headers.get('Cookie') || '';
    const map = {};
    for (const part of cookieHeader.split(';')) {
        const idx = part.indexOf('=');
        if (idx === -1) continue;
        const k = part.slice(0, idx).trim();
        const v = part.slice(idx + 1).trim();
        if (k) map[k] = v;
    }
    return map;
}

function getSigningSecret(env) {
    return String(env?.ANON_SESSION_SECRET || env?.JWT_SECRET || 'sleepingant-anon-board-hmac-v1');
}

async function signSessionId(sessionId, secret) {
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey(
        'raw',
        enc.encode(secret),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign']
    );
    const sig = await crypto.subtle.sign('HMAC', key, enc.encode(sessionId));
    return Array.from(new Uint8Array(sig))
        .map(b => b.toString(16).padStart(2, '0'))
        .join('');
}

function timingSafeEqualHex(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) {
        return false;
    }
    let diff = 0;
    for (let i = 0; i < a.length; i++) {
        diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    }
    return diff === 0;
}

async function verifySignedCookie(cookieValue, secret) {
    if (!cookieValue || typeof cookieValue !== 'string') return null;
    const dotIdx = cookieValue.indexOf('.');
    if (dotIdx <= 0) return null;
    const sessionId = cookieValue.slice(0, dotIdx);
    const sigHex = cookieValue.slice(dotIdx + 1);
    if (!/^[a-f0-9-]{16,64}$/i.test(sessionId) || !/^[a-f0-9]{64}$/i.test(sigHex)) {
        return null;
    }
    const expected = await signSessionId(sessionId, secret);
    if (!timingSafeEqualHex(sigHex.toLowerCase(), expected)) {
        return null;
    }
    return sessionId;
}

function buildAnonCookieHeader(request, signedToken) {
    let isHttps = true;
    try {
        isHttps = new URL(request.url).protocol === 'https:';
    } catch (_) {
        isHttps = true;
    }
    const secureAttr = isHttps ? '; Secure' : '';
    return `${ANON_COOKIE_NAME}=${signedToken}; Path=/; Max-Age=${ANON_COOKIE_MAX_AGE}; SameSite=Lax; HttpOnly${secureAttr}`;
}

function generateAnonNickname() {
    const arr = new Uint32Array(1);
    crypto.getRandomValues(arr);
    const num = 1000 + (arr[0] % 9000);
    return `개미_${num}`;
}

function generateSessionId() {
    if (typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('');
}

export async function ensureAnonBoardTables(db) {
    await db.prepare(`
        CREATE TABLE IF NOT EXISTS anon_sessions (
            session_id TEXT PRIMARY KEY,
            nickname TEXT NOT NULL,
            is_blocked INTEGER NOT NULL DEFAULT 0,
            blocked_reason TEXT,
            blocked_by TEXT,
            blocked_at TEXT,
            last_post_ts INTEGER NOT NULL DEFAULT 0,
            last_post_at TEXT,
            ip_address TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
    `).run();

    await db.prepare(`
        CREATE INDEX IF NOT EXISTS idx_anon_sessions_blocked
        ON anon_sessions (is_blocked, updated_at DESC)
    `).run();

    await db.prepare(`
        CREATE TABLE IF NOT EXISTS anon_posts (
            post_id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            author_nickname TEXT NOT NULL,
            content TEXT NOT NULL,
            is_blinded INTEGER NOT NULL DEFAULT 0,
            blinded_reason TEXT,
            blinded_by TEXT,
            blinded_at TEXT,
            ip_address TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
    `).run();

    await db.prepare(`
        CREATE INDEX IF NOT EXISTS idx_anon_posts_public
        ON anon_posts (is_blinded, post_id DESC)
    `).run();

    await db.prepare(`
        CREATE INDEX IF NOT EXISTS idx_anon_posts_session
        ON anon_posts (session_id, post_id DESC)
    `).run();
}

export async function verifyAnonSessionCookie(request, env) {
    const secret = getSigningSecret(env);
    const cookies = parseCookies(request);
    const rawCookie = cookies[ANON_COOKIE_NAME];
    return await verifySignedCookie(rawCookie, secret);
}

async function resolveOrCreateAnonSession(db, request, env) {
    const secret = getSigningSecret(env);
    const cookies = parseCookies(request);
    const rawCookie = cookies[ANON_COOKIE_NAME];
    const verifiedId = await verifySignedCookie(rawCookie, secret);

    if (verifiedId) {
        const existing = await db.prepare(`
            SELECT session_id, nickname, is_blocked, blocked_reason, last_post_ts, last_post_at
            FROM anon_sessions
            WHERE session_id = ?
            LIMIT 1
        `).bind(verifiedId).first();

        if (existing) {
            return { session: existing, setCookieHeader: null };
        }
    }

    const sessionId = generateSessionId();
    const nickname = generateAnonNickname();
    const kstNow = getKstDateTimeString();
    const clientIP = request.headers.get('CF-Connecting-IP') || request.headers.get('x-real-ip') || '127.0.0.1';

    await db.prepare(`
        INSERT INTO anon_sessions (session_id, nickname, is_blocked, last_post_ts, ip_address, created_at, updated_at)
        VALUES (?, ?, 0, 0, ?, ?, ?)
    `).bind(sessionId, nickname, clientIP, kstNow, kstNow).run();

    const sig = await signSessionId(sessionId, secret);
    const setCookieHeader = buildAnonCookieHeader(request, `${sessionId}.${sig}`);

    return {
        session: {
            session_id: sessionId,
            nickname,
            is_blocked: 0,
            blocked_reason: null,
            last_post_ts: 0,
            last_post_at: null
        },
        setCookieHeader
    };
}

function getCooldownRemainingSec(lastPostTs) {
    const ts = Number(lastPostTs || 0);
    if (!Number.isFinite(ts) || ts <= 0) return 0;
    const elapsed = Date.now() - ts;
    if (elapsed >= COOLDOWN_MS) return 0;
    return Math.ceil((COOLDOWN_MS - elapsed) / 1000);
}

async function isAnonBoardEnabled(db) {
    try {
        const row = await db.prepare(
            "SELECT setting_value FROM site_settings WHERE setting_key = 'anon_board_enabled' LIMIT 1"
        ).first();
        if (!row || row.setting_value === undefined || row.setting_value === null) {
            return true;
        }
        const normalized = String(row.setting_value).trim().toLowerCase();
        return !(normalized === 'false' || normalized === '0' || normalized === 'off');
    } catch (_) {
        return true;
    }
}

// 1. 익명 게시판 목록 조회 및 비회원 익명 세션 발급 (GET /api/anon-board)
export async function onRequestGet(context) {
    const { request, env } = context;

    try {
        const db = env.DB;
        await ensureAnonBoardTables(db);

        const { session, setCookieHeader } = await resolveOrCreateAnonSession(db, request, env);
        const url = new URL(request.url);
        const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1);
        const limit = Math.min(MAX_LIMIT, Math.max(1, parseInt(url.searchParams.get('limit') || String(DEFAULT_LIMIT), 10) || DEFAULT_LIMIT));
        const offset = (page - 1) * limit;

        const countRow = await db.prepare(`
            SELECT COUNT(*) AS total
            FROM anon_posts
            WHERE is_blinded = 0
        `).first();

        const totalCount = Number(countRow?.total || 0);
        const totalPages = Math.max(1, Math.ceil(totalCount / limit));

        const rowsRes = await db.prepare(`
            SELECT post_id, session_id, author_nickname, content, created_at
            FROM anon_posts
            WHERE is_blinded = 0
            ORDER BY post_id DESC
            LIMIT ? OFFSET ?
        `).bind(limit, offset).all();

        const posts = (rowsRes.results || []).map(row => ({
            post_id: Number(row.post_id),
            author_nickname: String(row.author_nickname || '익명개미'),
            content: String(row.content || ''),
            created_at: String(row.created_at || ''),
            is_mine: row.session_id === session.session_id
        }));

        const extraHeaders = setCookieHeader ? { 'Set-Cookie': setCookieHeader } : {};

        return jsonResponse({
            success: true,
            viewer: {
                nickname: String(session.nickname),
                is_blocked: Number(session.is_blocked || 0) === 1,
                cooldown_remaining_sec: getCooldownRemainingSec(session.last_post_ts)
            },
            posts,
            pagination: {
                page,
                limit,
                total_count: totalCount,
                total_pages: totalPages
            }
        }, 200, extraHeaders);
    } catch (err) {
        return jsonResponse({ success: false, error: '익명 게시판 조회 중 오류가 발생했습니다.' }, 500);
    }
}

// 2. 익명 게시글 작성 (POST /api/anon-board)
export async function onRequestPost(context) {
    const { request, env } = context;

    try {
        const db = env.DB;
        const boardEnabled = await isAnonBoardEnabled(db);
        if (!boardEnabled) {
            return jsonResponse({
                success: false,
                disabled: true,
                error: '현재 익명 게시판 사용이 중지되어 글을 작성할 수 없습니다.'
            }, 403);
        }

        await ensureAnonBoardTables(db);

        const { session, setCookieHeader } = await resolveOrCreateAnonSession(db, request, env);
        const extraHeaders = setCookieHeader ? { 'Set-Cookie': setCookieHeader } : {};

        if (Number(session.is_blocked || 0) === 1) {
            return jsonResponse({
                success: false,
                error: '운영 정책에 의해 글 작성이 제한된 세션입니다.'
            }, 403, extraHeaders);
        }

        const cooldownSec = getCooldownRemainingSec(session.last_post_ts);
        if (cooldownSec > 0) {
            return jsonResponse({
                success: false,
                cooldown_remaining_sec: cooldownSec,
                error: `도배 방지를 위해 30초마다 작성할 수 있습니다. (${cooldownSec}초 후 다시 시도해 주세요.)`
            }, 429, extraHeaders);
        }

        const body = await request.json().catch(() => ({}));
        const contentCheck = validateBoardText(body.content, {
            fieldLabel: '내용',
            minLength: 2,
            maxLength: 300
        });

        if (!contentCheck.ok) {
            return jsonResponse({
                success: false,
                error: contentCheck.error
            }, 400, extraHeaders);
        }

        const kstNow = getKstDateTimeString();
        const nowTs = Date.now();
        const clientIP = request.headers.get('CF-Connecting-IP') || request.headers.get('x-real-ip') || '127.0.0.1';

        const insertRes = await db.prepare(`
            INSERT INTO anon_posts (session_id, author_nickname, content, is_blinded, ip_address, created_at, updated_at)
            VALUES (?, ?, ?, 0, ?, ?, ?)
        `).bind(
            session.session_id,
            session.nickname,
            contentCheck.value,
            clientIP,
            kstNow,
            kstNow
        ).run();

        await db.prepare(`
            UPDATE anon_sessions
            SET last_post_ts = ?, last_post_at = ?, ip_address = ?, updated_at = ?
            WHERE session_id = ?
        `).bind(nowTs, kstNow, clientIP, kstNow, session.session_id).run();

        const newPostId = Number(insertRes?.meta?.last_row_id || 0);

        return jsonResponse({
            success: true,
            message: '익명 글이 등록되었습니다.',
            cooldown_remaining_sec: 30,
            post: {
                post_id: newPostId,
                author_nickname: String(session.nickname),
                content: contentCheck.value,
                created_at: kstNow,
                is_mine: true
            }
        }, 201, extraHeaders);
    } catch (err) {
        return jsonResponse({ success: false, error: '익명 글 등록 중 오류가 발생했습니다.' }, 500);
    }
}
