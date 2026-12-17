// functions/api/ip-blocks.js
// 관리자 전용 IP 차단 목록 조회(GET), 등록(POST), 영구차단 전환(PATCH), 삭제/해제(DELETE) API
import { getKstDateTimeString } from '../_utils/mail.js';
import { ensureBlockedIpsTable, getIpBlockExpiresAtKst, purgeExpiredBlockedIps } from '../_utils/ip-blocks.js';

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
        return { ok: false, status: 403, error: '관리자만 IP 차단 설정을 관리할 수 있습니다.' };
    }

    return { ok: true, user: dbUser };
}

const BLOCKED_IP_SELECT_COLUMNS =
    'block_id, ip_address, user_id, attempt_time, reason, blocked_by, blocked_at, COALESCE(is_permanent, 0) AS is_permanent, expires_at';

// 1. 차단 IP 목록 조회 (GET /api/ip-blocks)
export async function onRequestGet(context) {
    const { request, env } = context;
    const auth = verifySession(request);
    if (!auth.valid) {
        return jsonResponse({ success: false, error: auth.error }, auth.status);
    }

    try {
        const db = env.DB;
        const actor = await resolveAdminUser(db, auth.session);
        if (!actor.ok) {
            return jsonResponse({ success: false, error: actor.error }, actor.status);
        }

        await ensureBlockedIpsTable(db);
        await purgeExpiredBlockedIps(db);
        const result = await db.prepare(`
            SELECT ${BLOCKED_IP_SELECT_COLUMNS}
            FROM blocked_ips
            ORDER BY block_id DESC
        `).all();

        return jsonResponse({
            success: true,
            blockedIps: result.results || []
        });
    } catch (err) {
        return jsonResponse({ success: false, error: '차단 IP 목록 조회 실패: ' + err.message }, 500);
    }
}

// 2. IP 차단 등록 (POST /api/ip-blocks)
export async function onRequestPost(context) {
    const { request, env } = context;
    const auth = verifySession(request);
    if (!auth.valid) {
        return jsonResponse({ success: false, error: auth.error }, auth.status);
    }

    try {
        const db = env.DB;
        const actor = await resolveAdminUser(db, auth.session);
        if (!actor.ok) {
            return jsonResponse({ success: false, error: actor.error }, actor.status);
        }

        await ensureBlockedIpsTable(db);
        await purgeExpiredBlockedIps(db);
        const body = await request.json().catch(() => ({}));
        const ipAddress = String(body.ip_address || '').trim();
        const userId = String(body.user_id || '').trim() || null;
        const attemptTime = String(body.attempt_time || '').trim() || null;
        const reason = String(body.reason || '').trim() || '로그인 실패 기록에서 차단';
        const isPermanent = body.is_permanent === true || Number(body.is_permanent) === 1 ? 1 : 0;

        if (!ipAddress || ipAddress === '-' || ipAddress.length > 64) {
            return jsonResponse({ success: false, error: '유효한 IP 주소가 아닙니다.' }, 400);
        }

        const existing = await db.prepare(`
            SELECT ${BLOCKED_IP_SELECT_COLUMNS}
            FROM blocked_ips
            WHERE ip_address = ?
            LIMIT 1
        `).bind(ipAddress).first();

        if (existing) {
            return jsonResponse({
                success: true,
                alreadyBlocked: true,
                message: `[${ipAddress}] IP는 이미 차단 목록에 등록되어 있습니다.`,
                blockedIp: existing
            });
        }

        const kstTime = getKstDateTimeString();
        const expiresAt = isPermanent ? null : getIpBlockExpiresAtKst();
        await db.prepare(`
            INSERT INTO blocked_ips (ip_address, user_id, attempt_time, reason, blocked_by, blocked_at, is_permanent, expires_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).bind(ipAddress, userId, attemptTime, reason, actor.user.user_id, kstTime, isPermanent, expiresAt).run();

        const inserted = await db.prepare(`
            SELECT ${BLOCKED_IP_SELECT_COLUMNS}
            FROM blocked_ips
            WHERE ip_address = ?
            LIMIT 1
        `).bind(ipAddress).first();

        return jsonResponse({
            success: true,
            alreadyBlocked: false,
            message: isPermanent
                ? `[${ipAddress}] IP가 영구차단 목록에 등록되었습니다.`
                : `[${ipAddress}] IP가 12시간 차단 목록에 등록되었습니다.`,
            blockedIp: inserted
        });
    } catch (err) {
        return jsonResponse({ success: false, error: 'IP 차단 등록 실패: ' + err.message }, 500);
    }
}

// 3. 차단 IP 영구차단 전환 / 12시간 타이머 전환 (PATCH /api/ip-blocks)
export async function onRequestPatch(context) {
    const { request, env } = context;
    const auth = verifySession(request);
    if (!auth.valid) {
        return jsonResponse({ success: false, error: auth.error }, auth.status);
    }

    try {
        const db = env.DB;
        const actor = await resolveAdminUser(db, auth.session);
        if (!actor.ok) {
            return jsonResponse({ success: false, error: actor.error }, actor.status);
        }

        await ensureBlockedIpsTable(db);
        await purgeExpiredBlockedIps(db);

        const body = await request.json().catch(() => ({}));
        const blockId = Number(body.block_id);
        if (!Number.isInteger(blockId) || blockId <= 0) {
            return jsonResponse({ success: false, error: '유효한 block_id가 필요합니다.' }, 400);
        }

        const existing = await db.prepare(`
            SELECT ${BLOCKED_IP_SELECT_COLUMNS}
            FROM blocked_ips
            WHERE block_id = ?
            LIMIT 1
        `).bind(blockId).first();

        if (!existing) {
            return jsonResponse({ success: false, error: '해당 차단 IP 기록을 찾을 수 없습니다.' }, 404);
        }

        const toPermanent = body.is_permanent === undefined
            ? true
            : (body.is_permanent === true || Number(body.is_permanent) === 1);

        if (toPermanent) {
            await db.prepare(`
                UPDATE blocked_ips
                SET is_permanent = 1, expires_at = NULL
                WHERE block_id = ?
            `).bind(blockId).run();
        } else {
            const nextExpiresAt = getIpBlockExpiresAtKst();
            await db.prepare(`
                UPDATE blocked_ips
                SET is_permanent = 0, expires_at = ?
                WHERE block_id = ?
            `).bind(nextExpiresAt, blockId).run();
        }

        const updated = await db.prepare(`
            SELECT ${BLOCKED_IP_SELECT_COLUMNS}
            FROM blocked_ips
            WHERE block_id = ?
            LIMIT 1
        `).bind(blockId).first();

        return jsonResponse({
            success: true,
            message: toPermanent
                ? `[${existing.ip_address}] IP가 영구차단 상태로 전환되었습니다.`
                : `[${existing.ip_address}] IP가 12시간 타이머 차단 상태로 전환되었습니다.`,
            blockedIp: updated
        });
    } catch (err) {
        return jsonResponse({ success: false, error: 'IP 차단 상태 변경 실패: ' + err.message }, 500);
    }
}

// 4. 차단 IP 삭제 및 재허용 (DELETE /api/ip-blocks)
export async function onRequestDelete(context) {
    const { request, env } = context;
    const auth = verifySession(request);
    if (!auth.valid) {
        return jsonResponse({ success: false, error: auth.error }, auth.status);
    }

    try {
        const db = env.DB;
        const actor = await resolveAdminUser(db, auth.session);
        if (!actor.ok) {
            return jsonResponse({ success: false, error: actor.error }, actor.status);
        }

        await ensureBlockedIpsTable(db);
        const url = new URL(request.url);
        const blockId = url.searchParams.get('block_id');
        const ipAddress = url.searchParams.get('ip_address');

        if (!blockId && !ipAddress) {
            return jsonResponse({ success: false, error: '삭제할 block_id 또는 ip_address 파라미터가 필요합니다.' }, 400);
        }

        const result = blockId
            ? await db.prepare('DELETE FROM blocked_ips WHERE block_id = ?').bind(Number(blockId)).run()
            : await db.prepare('DELETE FROM blocked_ips WHERE ip_address = ?').bind(String(ipAddress).trim()).run();

        const changes = result?.meta?.changes || 0;
        if (changes === 0) {
            return jsonResponse({ success: false, error: '해당 차단 IP 기록을 찾을 수 없습니다.' }, 404);
        }

        return jsonResponse({
            success: true,
            message: '차단된 IP 기록이 삭제되어 다시 로그인이 허용됩니다.'
        });
    } catch (err) {
        return jsonResponse({ success: false, error: 'IP 차단 해제 실패: ' + err.message }, 500);
    }
}
