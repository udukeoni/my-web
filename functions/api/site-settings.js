// functions/api/site-settings.js
// 사이트 전역 설정 조회(GET: 공개) 및 관리자 수정(PUT: ADMIN 전용)
import { getKstDateTimeString } from '../_utils/mail.js';
import { verifyTrustedDeviceCookie } from '../_utils/trusted-devices.js';

const DEFAULT_SETTINGS = {
    signup_enabled: true,
    anon_board_enabled: true,
    suggestions_enabled: true,
    suggestions_scope: 'USER',
    admin_portfolio_enabled: true,
    admin_portfolio_scope: 'USER'
};

const PORTFOLIO_ICON_OWNER_ID = 'antmaster84';

const ALLOWED_ROLE_SCOPES = new Set(['MNG', 'USER']);

function jsonResponse(body, status = 200) {
    return new Response(JSON.stringify(body), {
        status,
        headers: {
            'Content-Type': 'application/json; charset=UTF-8',
            'Cache-Control': 'no-cache'
        }
    });
}

function verifySession(request) {
    const cookieHeader = request.headers.get('Cookie') || '';
    const cookies = Object.fromEntries(
        cookieHeader.split(';').map(c => {
            const [k, ...v] = c.trim().split('=');
            return [k, v.join('=')];
        })
    );

    const token = cookies['auth_token'];
    if (!token) return { valid: false, error: '인증 세션이 없습니다. 로그인해 주세요.', status: 401 };

    try {
        const decoded = decodeURIComponent(escape(atob(token)));
        const session = JSON.parse(decoded);
        if (!session || !session.user_id) {
            return { valid: false, error: '세션 정보가 올바르지 않습니다.', status: 401 };
        }
        return { valid: true, session };
    } catch (_) {
        return { valid: false, error: '세션 정보가 올바르지 않습니다.', status: 401 };
    }
}

async function resolveAdminUser(db, session) {
    const dbUser = await db.prepare(
        'SELECT user_id, role, status FROM users WHERE user_id = ?'
    ).bind(session.user_id).first();

    if (!dbUser) {
        return { ok: false, status: 401, error: '유효하지 않은 사용자 세션입니다.' };
    }
    if (dbUser.status === 'BLOCKED') {
        return { ok: false, status: 403, error: '정지(차단)된 계정은 접근할 수 없습니다.' };
    }

    const isAdmin = dbUser.role === 'ADMIN' || dbUser.user_id === 'antmaster84';
    if (!isAdmin) {
        return { ok: false, status: 403, error: '관리자만 권한 설정을 변경할 수 있습니다.' };
    }

    return { ok: true, user: dbUser };
}

async function ensureSettingsTable(db) {
    await db.prepare(`
        CREATE TABLE IF NOT EXISTS site_settings (
            setting_key TEXT PRIMARY KEY,
            setting_value TEXT NOT NULL,
            updated_by TEXT,
            updated_at TEXT
        )
    `).run();
}

function parseBoolSetting(rawValue, fallback = true) {
    if (rawValue === undefined || rawValue === null) return fallback;
    const normalized = String(rawValue).trim().toLowerCase();
    if (normalized === 'false' || normalized === '0' || normalized === 'off') return false;
    if (normalized === 'true' || normalized === '1' || normalized === 'on') return true;
    return fallback;
}

function parseRoleScope(rawValue, fallback = 'USER') {
    const normalized = String(rawValue || '').trim().toUpperCase();
    return ALLOWED_ROLE_SCOPES.has(normalized) ? normalized : fallback;
}

async function readAllSettings(db) {
    await ensureSettingsTable(db);
    const result = await db.prepare(
        'SELECT setting_key, setting_value, updated_by, updated_at FROM site_settings'
    ).all();

    const settings = { ...DEFAULT_SETTINGS };
    const meta = {};

    (result.results || []).forEach(row => {
        if (row.setting_key === 'signup_enabled') {
            settings.signup_enabled = parseBoolSetting(row.setting_value, true);
        } else if (row.setting_key === 'anon_board_enabled') {
            settings.anon_board_enabled = parseBoolSetting(row.setting_value, true);
        } else if (row.setting_key === 'suggestions_enabled') {
            settings.suggestions_enabled = parseBoolSetting(row.setting_value, true);
        } else if (row.setting_key === 'suggestions_scope') {
            settings.suggestions_scope = parseRoleScope(row.setting_value, 'USER');
        } else if (row.setting_key === 'admin_portfolio_enabled') {
            settings.admin_portfolio_enabled = parseBoolSetting(row.setting_value, true);
        } else if (row.setting_key === 'admin_portfolio_scope') {
            settings.admin_portfolio_scope = parseRoleScope(row.setting_value, 'USER');
        }
        meta[row.setting_key] = {
            updated_by: row.updated_by || null,
            updated_at: row.updated_at || null
        };
    });

    return { settings, meta };
}

function getClientIP(request) {
    return (request.headers.get('CF-Connecting-IP') || request.headers.get('x-real-ip') || '127.0.0.1').trim();
}

async function resolveCanShowPortfolioIcon(db, request) {
    try {
        // 1) 안전장치: 이미 ADMIN 세션으로 로그인된 경우 IP와 무관하게 허용
        const auth = verifySession(request);
        if (auth.valid) {
            const adminCheck = await resolveAdminUser(db, auth.session);
            if (adminCheck.ok) {
                return true;
            }
        }

        // 2) 관리자 신뢰 기기(Trusted Device) 쿠키가 유효한 경우 LTE 등 유동 IP에서도 허용
        const hasTrustedDevice = await verifyTrustedDeviceCookie(db, request);
        if (hasTrustedDevice) {
            return true;
        }

        // 3) 관리자 로그인 성공 이력이 있는 IP와 현재 요청 IP가 일치하는지 확인
        const clientIP = getClientIP(request);
        if (!clientIP || clientIP === '-') {
            return false;
        }

        const matchedLog = await db.prepare(`
            SELECT 1 AS matched
            FROM login_logs
            WHERE user_id = ?
              AND login_status = 'SUCCESS'
              AND ip_address = ?
            LIMIT 1
        `).bind(PORTFOLIO_ICON_OWNER_ID, clientIP).first();

        return Boolean(matchedLog && matchedLog.matched);
    } catch (_) {
        return false;
    }
}

export async function onRequestGet(context) {
    try {
        const db = context.env.DB;
        const [{ settings, meta }, canShowPortfolioIcon] = await Promise.all([
            readAllSettings(db),
            resolveCanShowPortfolioIcon(db, context.request)
        ]);
        return jsonResponse({
            success: true,
            settings,
            meta,
            canShowPortfolioIcon
        });
    } catch (err) {
        return jsonResponse({
            success: false,
            error: '설정 조회 실패: ' + err.message
        }, 500);
    }
}

export async function onRequestPut(context) {
    const { request, env } = context;
    const auth = verifySession(request);
    if (!auth.valid) {
        return jsonResponse({ success: false, error: auth.error }, auth.status);
    }

    try {
        const db = env.DB;
        const adminCheck = await resolveAdminUser(db, auth.session);
        if (!adminCheck.ok) {
            return jsonResponse({ success: false, error: adminCheck.error }, adminCheck.status);
        }

        const body = await request.json().catch(() => ({}));
        const updates = [];

        if (body.signup_enabled !== undefined) {
            if (typeof body.signup_enabled !== 'boolean') {
                return jsonResponse({
                    success: false,
                    error: 'signup_enabled(boolean) 값이 올바르지 않습니다.'
                }, 400);
            }
            updates.push(['signup_enabled', body.signup_enabled ? 'true' : 'false']);
        }

        if (body.anon_board_enabled !== undefined) {
            if (typeof body.anon_board_enabled !== 'boolean') {
                return jsonResponse({
                    success: false,
                    error: 'anon_board_enabled(boolean) 값이 올바르지 않습니다.'
                }, 400);
            }
            updates.push(['anon_board_enabled', body.anon_board_enabled ? 'true' : 'false']);
        }

        if (body.suggestions_enabled !== undefined) {
            if (typeof body.suggestions_enabled !== 'boolean') {
                return jsonResponse({
                    success: false,
                    error: 'suggestions_enabled(boolean) 값이 올바르지 않습니다.'
                }, 400);
            }
            updates.push(['suggestions_enabled', body.suggestions_enabled ? 'true' : 'false']);
        }

        if (body.suggestions_scope !== undefined) {
            const scopeVal = String(body.suggestions_scope || '').trim().toUpperCase();
            if (!ALLOWED_ROLE_SCOPES.has(scopeVal)) {
                return jsonResponse({
                    success: false,
                    error: 'suggestions_scope 값은 MNG 또는 USER만 허용됩니다.'
                }, 400);
            }
            updates.push(['suggestions_scope', scopeVal]);
        }

        if (body.admin_portfolio_enabled !== undefined) {
            if (typeof body.admin_portfolio_enabled !== 'boolean') {
                return jsonResponse({
                    success: false,
                    error: 'admin_portfolio_enabled(boolean) 값이 올바르지 않습니다.'
                }, 400);
            }
            updates.push(['admin_portfolio_enabled', body.admin_portfolio_enabled ? 'true' : 'false']);
        }

        if (body.admin_portfolio_scope !== undefined) {
            const scopeVal = String(body.admin_portfolio_scope || '').trim().toUpperCase();
            if (!ALLOWED_ROLE_SCOPES.has(scopeVal)) {
                return jsonResponse({
                    success: false,
                    error: 'admin_portfolio_scope 값은 MNG 또는 USER만 허용됩니다.'
                }, 400);
            }
            updates.push(['admin_portfolio_scope', scopeVal]);
        }

        if (updates.length === 0) {
            return jsonResponse({
                success: false,
                error: '저장할 설정 항목이 없습니다.'
            }, 400);
        }

        await ensureSettingsTable(db);
        const kstNow = getKstDateTimeString();

        for (const [key, valueStr] of updates) {
            await db.prepare(`
                INSERT INTO site_settings (setting_key, setting_value, updated_by, updated_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(setting_key) DO UPDATE SET
                    setting_value = excluded.setting_value,
                    updated_by = excluded.updated_by,
                    updated_at = excluded.updated_at
            `).bind(key, valueStr, adminCheck.user.user_id, kstNow).run();
        }

        const { settings, meta } = await readAllSettings(db);
        return jsonResponse({
            success: true,
            message: '권한설정이 저장되었습니다.',
            settings,
            meta
        });
    } catch (err) {
        return jsonResponse({
            success: false,
            error: '설정 저장 실패: ' + err.message
        }, 500);
    }
}
