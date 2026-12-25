// functions/api/admin-anon-board.js
// 관리자(ADMIN) 전용 익명 게시판 관리 API (게시물 조회/블라인드/복원/영구삭제, 익명 세션 차단/해제)
import { getKstDateTimeString } from '../_utils/mail.js';
import { ensureAnonBoardTables } from './anon-board.js';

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
        'SELECT user_id, nickname, role, status, is_locked FROM users WHERE user_id = ?'
    ).bind(session.user_id).first();

    if (!dbUser) {
        return { ok: false, status: 401, error: '유효하지 않은 사용자 세션입니다.' };
    }
    if (dbUser.status === 'BLOCKED' || dbUser.status === 'LOCKED' || Number(dbUser.is_locked || 0) === 1) {
        return { ok: false, status: 403, error: '정지 또는 잠금된 계정은 접근할 수 없습니다.' };
    }

    const isAdmin = dbUser.role === 'ADMIN' || dbUser.user_id === 'antmaster84';
    if (!isAdmin) {
        return { ok: false, status: 403, error: '관리자(ADMIN)만 익명 게시판을 관리할 수 있습니다.' };
    }

    return { ok: true, user: dbUser };
}

function cleanReason(rawReason, fallback = '') {
    const s = String(rawReason ?? '').trim().slice(0, 120);
    return s || fallback;
}

// 1. 관리자용 익명 게시물 및 세션 목록 조회 (GET /api/admin-anon-board)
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

        await ensureAnonBoardTables(db);

        const url = new URL(request.url);
        const mode = (url.searchParams.get('mode') || 'posts').trim();
        const q = (url.searchParams.get('q') || '').trim();
        const filter = (url.searchParams.get('filter') || 'all').trim();
        const page = Math.max(1, parseInt(url.searchParams.get('page') || '1', 10) || 1);
        const limit = Math.min(50, Math.max(1, parseInt(url.searchParams.get('limit') || '15', 10) || 15));
        const offset = (page - 1) * limit;

        const statsRow = await db.prepare(`
            SELECT
                (SELECT COUNT(*) FROM anon_posts) AS total_posts,
                (SELECT COUNT(*) FROM anon_posts WHERE is_blinded = 1) AS blinded_posts,
                (SELECT COUNT(*) FROM anon_sessions WHERE is_blocked = 1) AS blocked_sessions
        `).first();

        if (mode === 'sessions') {
            const whereClauses = [];
            const binds = [];

            if (filter === 'blocked') {
                whereClauses.push('s.is_blocked = 1');
            } else if (filter === 'active') {
                whereClauses.push('s.is_blocked = 0');
            }

            if (q) {
                whereClauses.push('(s.nickname LIKE ? OR s.session_id LIKE ? OR COALESCE(s.ip_address, \'\') LIKE ?)');
                const likeQ = `%${q}%`;
                binds.push(likeQ, likeQ, likeQ);
            }

            const whereSql = whereClauses.length ? `WHERE ${whereClauses.join(' AND ')}` : '';

            const countRow = await db.prepare(`
                SELECT COUNT(*) AS total
                FROM anon_sessions s
                ${whereSql}
            `).bind(...binds).first();

            const totalCount = Number(countRow?.total || 0);
            const totalPages = Math.max(1, Math.ceil(totalCount / limit));

            const rowsRes = await db.prepare(`
                SELECT
                    s.session_id,
                    s.nickname,
                    s.is_blocked,
                    s.blocked_reason,
                    s.blocked_by,
                    s.blocked_at,
                    s.last_post_at,
                    s.ip_address,
                    s.created_at,
                    (SELECT COUNT(*) FROM anon_posts p WHERE p.session_id = s.session_id) AS post_count
                FROM anon_sessions s
                ${whereSql}
                ORDER BY s.is_blocked DESC, s.updated_at DESC
                LIMIT ? OFFSET ?
            `).bind(...binds, limit, offset).all();

            return jsonResponse({
                success: true,
                mode: 'sessions',
                stats: {
                    total_posts: Number(statsRow?.total_posts || 0),
                    blinded_posts: Number(statsRow?.blinded_posts || 0),
                    blocked_sessions: Number(statsRow?.blocked_sessions || 0)
                },
                sessions: (rowsRes.results || []).map(row => ({
                    session_id: String(row.session_id),
                    nickname: String(row.nickname || '익명개미'),
                    is_blocked: Number(row.is_blocked || 0) === 1,
                    blocked_reason: String(row.blocked_reason || ''),
                    blocked_by: String(row.blocked_by || ''),
                    blocked_at: String(row.blocked_at || ''),
                    last_post_at: String(row.last_post_at || ''),
                    ip_address: String(row.ip_address || ''),
                    created_at: String(row.created_at || ''),
                    post_count: Number(row.post_count || 0)
                })),
                pagination: {
                    page,
                    limit,
                    total_count: totalCount,
                    total_pages: totalPages
                }
            });
        }

        // mode === 'posts'
        const whereClauses = [];
        const binds = [];

        if (filter === 'blinded') {
            whereClauses.push('p.is_blinded = 1');
        } else if (filter === 'active') {
            whereClauses.push('p.is_blinded = 0');
        }

        if (q) {
            whereClauses.push('(p.content LIKE ? OR p.author_nickname LIKE ? OR p.session_id LIKE ?)');
            const likeQ = `%${q}%`;
            binds.push(likeQ, likeQ, likeQ);
        }

        const whereSql = whereClauses.length ? `WHERE ${whereClauses.join(' AND ')}` : '';

        const countRow = await db.prepare(`
            SELECT COUNT(*) AS total
            FROM anon_posts p
            ${whereSql}
        `).bind(...binds).first();

        const totalCount = Number(countRow?.total || 0);
        const totalPages = Math.max(1, Math.ceil(totalCount / limit));

        const rowsRes = await db.prepare(`
            SELECT
                p.post_id,
                p.session_id,
                p.author_nickname,
                p.content,
                p.is_blinded,
                p.blinded_reason,
                p.blinded_by,
                p.blinded_at,
                p.ip_address,
                p.created_at,
                COALESCE(s.is_blocked, 0) AS session_blocked
            FROM anon_posts p
            LEFT JOIN anon_sessions s ON s.session_id = p.session_id
            ${whereSql}
            ORDER BY p.post_id DESC
            LIMIT ? OFFSET ?
        `).bind(...binds, limit, offset).all();

        return jsonResponse({
            success: true,
            mode: 'posts',
            stats: {
                total_posts: Number(statsRow?.total_posts || 0),
                blinded_posts: Number(statsRow?.blinded_posts || 0),
                blocked_sessions: Number(statsRow?.blocked_sessions || 0)
            },
            posts: (rowsRes.results || []).map(row => ({
                post_id: Number(row.post_id),
                session_id: String(row.session_id || ''),
                author_nickname: String(row.author_nickname || '익명개미'),
                content: String(row.content || ''),
                is_blinded: Number(row.is_blinded || 0) === 1,
                blinded_reason: String(row.blinded_reason || ''),
                blinded_by: String(row.blinded_by || ''),
                blinded_at: String(row.blinded_at || ''),
                ip_address: String(row.ip_address || ''),
                created_at: String(row.created_at || ''),
                session_blocked: Number(row.session_blocked || 0) === 1
            })),
            pagination: {
                page,
                limit,
                total_count: totalCount,
                total_pages: totalPages
            }
        });
    } catch (err) {
        return jsonResponse({ success: false, error: '관리자 익명 게시판 조회 중 오류가 발생했습니다.' }, 500);
    }
}

// 2. 게시물 블라인드/복원 및 익명 세션 차단/해제 (PATCH /api/admin-anon-board)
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

        await ensureAnonBoardTables(db);
        const body = await request.json().catch(() => ({}));
        const action = String(body.action || '').trim();
        const kstNow = getKstDateTimeString();

        if (action === 'blind' || action === 'restore') {
            const postId = parseInt(body.post_id, 10);
            if (!Number.isFinite(postId) || postId <= 0) {
                return jsonResponse({ success: false, error: '올바른 게시물 번호가 필요합니다.' }, 400);
            }

            const existing = await db.prepare('SELECT post_id FROM anon_posts WHERE post_id = ?').bind(postId).first();
            if (!existing) {
                return jsonResponse({ success: false, error: '해당 게시물을 찾을 수 없습니다.' }, 404);
            }

            if (action === 'blind') {
                const reason = cleanReason(body.reason, '운영 기준 위반');
                await db.prepare(`
                    UPDATE anon_posts
                    SET is_blinded = 1, blinded_reason = ?, blinded_by = ?, blinded_at = ?, updated_at = ?
                    WHERE post_id = ?
                `).bind(reason, actor.user.user_id, kstNow, kstNow, postId).run();

                return jsonResponse({ success: true, message: '게시물이 블라인드 처리되었습니다.' });
            }

            await db.prepare(`
                UPDATE anon_posts
                SET is_blinded = 0, blinded_reason = NULL, blinded_by = NULL, blinded_at = NULL, updated_at = ?
                WHERE post_id = ?
            `).bind(kstNow, postId).run();

            return jsonResponse({ success: true, message: '게시물이 복원되었습니다.' });
        }

        if (action === 'block_session' || action === 'unblock_session') {
            const sessionId = String(body.session_id || '').trim();
            if (!sessionId) {
                return jsonResponse({ success: false, error: '대상 익명 세션 ID가 필요합니다.' }, 400);
            }

            const existingSession = await db.prepare(
                'SELECT session_id FROM anon_sessions WHERE session_id = ?'
            ).bind(sessionId).first();

            if (!existingSession) {
                return jsonResponse({ success: false, error: '해당 익명 세션을 찾을 수 없습니다.' }, 404);
            }

            if (action === 'block_session') {
                const reason = cleanReason(body.reason, '스팸·운영 기준 위반');
                await db.prepare(`
                    UPDATE anon_sessions
                    SET is_blocked = 1, blocked_reason = ?, blocked_by = ?, blocked_at = ?, updated_at = ?
                    WHERE session_id = ?
                `).bind(reason, actor.user.user_id, kstNow, kstNow, sessionId).run();

                return jsonResponse({ success: true, message: '익명 세션이 차단되었습니다.' });
            }

            await db.prepare(`
                UPDATE anon_sessions
                SET is_blocked = 0, blocked_reason = NULL, blocked_by = NULL, blocked_at = NULL, updated_at = ?
                WHERE session_id = ?
            `).bind(kstNow, sessionId).run();

            return jsonResponse({ success: true, message: '익명 세션 차단이 해제되었습니다.' });
        }

        return jsonResponse({ success: false, error: '지원하지 않는 관리 작업입니다.' }, 400);
    } catch (err) {
        return jsonResponse({ success: false, error: '익명 게시판 관리 처리 중 오류가 발생했습니다.' }, 500);
    }
}

// 3. 게시물 영구 삭제 (DELETE /api/admin-anon-board?post_id=...)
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

        await ensureAnonBoardTables(db);
        const url = new URL(request.url);
        const postId = parseInt(url.searchParams.get('post_id') || '', 10);
        if (!Number.isFinite(postId) || postId <= 0) {
            return jsonResponse({ success: false, error: '삭제할 게시물 번호가 올바르지 않습니다.' }, 400);
        }

        const existing = await db.prepare('SELECT post_id FROM anon_posts WHERE post_id = ?').bind(postId).first();
        if (!existing) {
            return jsonResponse({ success: false, error: '해당 게시물을 찾을 수 없습니다.' }, 404);
        }

        await db.prepare('DELETE FROM anon_posts WHERE post_id = ?').bind(postId).run();

        return jsonResponse({ success: true, message: '게시물이 영구 삭제되었습니다.' });
    } catch (err) {
        return jsonResponse({ success: false, error: '게시물 영구 삭제 중 오류가 발생했습니다.' }, 500);
    }
}
