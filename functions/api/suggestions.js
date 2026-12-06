// functions/api/suggestions.js
// 건의 게시판 API (관리자·매니저·일반 유저 공용, 순수 텍스트 전용, 닉네임만 노출·사용자 ID 완전 숨김)
import { getKstDateTimeString } from '../_utils/mail.js';
import { validateBoardText } from '../_utils/board-filter.js';

const ALLOWED_CATEGORIES = new Set(['건의', '기능개선', '오류신고', '질문']);
const ALLOWED_STATUSES = new Set(['OPEN', 'IN_PROGRESS', 'ANSWERED', 'CLOSED']);
const PATCH_TARGET_STATUSES = new Set(['IN_PROGRESS', 'ANSWERED', 'CLOSED']);
const ROLE_PATCH_ALLOWED_STATUSES = {
    ADMIN: new Set(['IN_PROGRESS', 'ANSWERED', 'CLOSED']),
    MNG: new Set(['IN_PROGRESS', 'ANSWERED']),
    USER: new Set()
};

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

async function resolveActiveUser(db, session) {
    const dbUser = await db.prepare(
        'SELECT user_id, nickname, role, status, is_locked FROM users WHERE user_id = ?'
    ).bind(session.user_id).first();

    if (!dbUser) {
        return { ok: false, status: 401, error: '유효하지 않은 사용자 세션입니다.' };
    }
    if (dbUser.status === 'BLOCKED' || dbUser.status === 'LOCKED' || Number(dbUser.is_locked || 0) === 1) {
        return { ok: false, status: 403, error: '정지 또는 잠금된 계정은 이용할 수 없습니다.' };
    }

    const normalizedRole = (dbUser.role === 'ADMIN' || dbUser.user_id === 'antmaster84')
        ? 'ADMIN'
        : (String(dbUser.role || 'USER').toUpperCase() === 'MNG' ? 'MNG' : 'USER');

    const safeNickname = String(dbUser.nickname || '').trim() || '익명개미';

    return {
        ok: true,
        user: {
            user_id: dbUser.user_id,
            nickname: safeNickname,
            role: normalizedRole,
            isAdmin: normalizedRole === 'ADMIN',
            isManager: normalizedRole === 'MNG'
        }
    };
}

async function checkSuggestionsAccess(db, actorUser) {
    if (actorUser.isAdmin) {
        return { ok: true };
    }

    let suggestionsEnabled = true;
    let suggestionsScope = 'USER';

    try {
        const result = await db.prepare(
            "SELECT setting_key, setting_value FROM site_settings WHERE setting_key IN ('suggestions_enabled', 'suggestions_scope')"
        ).all();

        (result.results || []).forEach(row => {
            if (row.setting_key === 'suggestions_enabled') {
                const v = String(row.setting_value ?? '').trim().toLowerCase();
                if (v === 'false' || v === '0' || v === 'off') suggestionsEnabled = false;
            } else if (row.setting_key === 'suggestions_scope') {
                const s = String(row.setting_value ?? '').trim().toUpperCase();
                if (s === 'MNG' || s === 'USER') suggestionsScope = s;
            }
        });
    } catch (_) {
        // site_settings 테이블이 아직 없는 초기 상태는 기본값(공개) 유지
    }

    if (!suggestionsEnabled) {
        return { ok: false, status: 403, error: '현재 건의 게시판이 비활성화되어 있습니다.' };
    }
    if (suggestionsScope === 'MNG' && actorUser.role !== 'MNG') {
        return { ok: false, status: 403, error: '현재 건의 게시판은 매니저 이상만 이용할 수 있습니다.' };
    }

    return { ok: true };
}

async function ensureSuggestionsTables(db) {
    await db.prepare(`
        CREATE TABLE IF NOT EXISTS suggestion_posts (
            post_id INTEGER PRIMARY KEY AUTOINCREMENT,
            author_user_id TEXT NOT NULL,
            author_nickname TEXT NOT NULL,
            author_role TEXT NOT NULL DEFAULT 'USER',
            category TEXT NOT NULL DEFAULT '건의',
            title TEXT NOT NULL,
            content TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'OPEN',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
    `).run();

    await db.prepare(`
        CREATE INDEX IF NOT EXISTS idx_suggestion_posts_created_at
        ON suggestion_posts (post_id DESC)
    `).run();

    await db.prepare(`
        CREATE TABLE IF NOT EXISTS suggestion_comments (
            comment_id INTEGER PRIMARY KEY AUTOINCREMENT,
            post_id INTEGER NOT NULL,
            author_user_id TEXT NOT NULL,
            author_nickname TEXT NOT NULL,
            author_role TEXT NOT NULL DEFAULT 'USER',
            content TEXT NOT NULL,
            created_at TEXT NOT NULL
        )
    `).run();

    await db.prepare(`
        CREATE INDEX IF NOT EXISTS idx_suggestion_comments_post_id
        ON suggestion_comments (post_id, comment_id ASC)
    `).run();

    const postInfo = await db.prepare('PRAGMA table_info(suggestion_posts)').all();
    const postCols = new Set((postInfo.results || []).map(c => String(c.name || '').toLowerCase()));
    const postMigrations = [
        ['is_deleted', 'ALTER TABLE suggestion_posts ADD COLUMN is_deleted INTEGER NOT NULL DEFAULT 0'],
        ['deleted_at', 'ALTER TABLE suggestion_posts ADD COLUMN deleted_at TEXT'],
        ['deleted_by_role', 'ALTER TABLE suggestion_posts ADD COLUMN deleted_by_role TEXT']
    ];
    for (const [col, sql] of postMigrations) {
        if (!postCols.has(col)) {
            await db.prepare(sql).run();
        }
    }

    const commentInfo = await db.prepare('PRAGMA table_info(suggestion_comments)').all();
    const commentCols = new Set((commentInfo.results || []).map(c => String(c.name || '').toLowerCase()));
    const commentMigrations = [
        ['updated_at', 'ALTER TABLE suggestion_comments ADD COLUMN updated_at TEXT'],
        ['is_deleted', 'ALTER TABLE suggestion_comments ADD COLUMN is_deleted INTEGER NOT NULL DEFAULT 0'],
        ['deleted_at', 'ALTER TABLE suggestion_comments ADD COLUMN deleted_at TEXT'],
        ['deleted_by_role', 'ALTER TABLE suggestion_comments ADD COLUMN deleted_by_role TEXT']
    ];
    for (const [col, sql] of commentMigrations) {
        if (!commentCols.has(col)) {
            await db.prepare(sql).run();
        }
    }
}

function sanitizePostRow(row, currentUserId) {
    if (!row) return null;
    return {
        post_id: Number(row.post_id),
        category: String(row.category || '건의'),
        title: String(row.title || ''),
        content: String(row.content || ''),
        status: String(row.status || 'OPEN'),
        author_nickname: String(row.author_nickname || '익명개미'),
        author_role: String(row.author_role || 'USER').toUpperCase(),
        comment_count: Number(row.comment_count ?? 0),
        is_mine: Boolean(currentUserId && row.author_user_id === currentUserId),
        is_deleted: Number(row.is_deleted || 0) === 1,
        deleted_at: String(row.deleted_at || ''),
        deleted_by_role: String(row.deleted_by_role || ''),
        created_at: String(row.created_at || ''),
        updated_at: String(row.updated_at || '')
    };
}

function sanitizeCommentRow(row, currentUserId) {
    if (!row) return null;
    return {
        comment_id: Number(row.comment_id),
        post_id: Number(row.post_id),
        content: String(row.content || ''),
        author_nickname: String(row.author_nickname || '익명개미'),
        author_role: String(row.author_role || 'USER').toUpperCase(),
        is_mine: Boolean(currentUserId && row.author_user_id === currentUserId),
        is_deleted: Number(row.is_deleted || 0) === 1,
        deleted_at: String(row.deleted_at || ''),
        deleted_by_role: String(row.deleted_by_role || ''),
        created_at: String(row.created_at || ''),
        updated_at: String(row.updated_at || '')
    };
}

// 1. 게시글 목록 또는 상세+댓글 조회 (GET /api/suggestions)
export async function onRequestGet(context) {
    const { request, env } = context;
    const auth = verifySession(request);
    if (!auth.valid) {
        return jsonResponse({ success: false, error: auth.error }, auth.status);
    }

    try {
        const db = env.DB;
        const actor = await resolveActiveUser(db, auth.session);
        if (!actor.ok) {
            return jsonResponse({ success: false, error: actor.error }, actor.status);
        }

        const access = await checkSuggestionsAccess(db, actor.user);
        if (!access.ok) {
            return jsonResponse({ success: false, error: access.error }, access.status);
        }

        await ensureSuggestionsTables(db);
        const url = new URL(request.url);
        const postIdParam = url.searchParams.get('post_id');
        const currentUserId = actor.user.user_id;

        if (postIdParam !== null && postIdParam !== '') {
            const postId = Number(postIdParam);
            if (!Number.isInteger(postId) || postId <= 0) {
                return jsonResponse({ success: false, error: '올바른 게시글 번호가 아닙니다.' }, 400);
            }

            const postDeletedFilter = actor.user.isAdmin ? '' : 'AND COALESCE(p.is_deleted, 0) = 0';
            const commentDeletedFilter = actor.user.isAdmin ? '' : 'AND COALESCE(c.is_deleted, 0) = 0';

            const postRow = await db.prepare(`
                SELECT
                    p.post_id,
                    p.author_user_id,
                    COALESCE(u.nickname, p.author_nickname) AS author_nickname,
                    CASE
                        WHEN u.user_id = 'antmaster84' OR UPPER(COALESCE(u.role, p.author_role)) = 'ADMIN' THEN 'ADMIN'
                        WHEN UPPER(COALESCE(u.role, p.author_role)) = 'MNG' THEN 'MNG'
                        ELSE 'USER'
                    END AS author_role,
                    p.category,
                    p.title,
                    p.content,
                    p.status,
                    p.is_deleted,
                    p.deleted_at,
                    p.deleted_by_role,
                    p.created_at,
                    p.updated_at,
                    (SELECT COUNT(*) FROM suggestion_comments c WHERE c.post_id = p.post_id ${commentDeletedFilter}) AS comment_count
                FROM suggestion_posts p
                LEFT JOIN users u ON u.user_id = p.author_user_id
                WHERE p.post_id = ? ${postDeletedFilter}
            `).bind(postId).first();

            if (!postRow) {
                return jsonResponse({ success: false, error: '게시글을 찾을 수 없습니다.' }, 404);
            }

            const commentsResult = await db.prepare(`
                SELECT
                    c.comment_id,
                    c.post_id,
                    c.author_user_id,
                    COALESCE(u.nickname, c.author_nickname) AS author_nickname,
                    CASE
                        WHEN u.user_id = 'antmaster84' OR UPPER(COALESCE(u.role, c.author_role)) = 'ADMIN' THEN 'ADMIN'
                        WHEN UPPER(COALESCE(u.role, c.author_role)) = 'MNG' THEN 'MNG'
                        ELSE 'USER'
                    END AS author_role,
                    c.content,
                    c.is_deleted,
                    c.deleted_at,
                    c.deleted_by_role,
                    c.created_at,
                    c.updated_at
                FROM suggestion_comments c
                LEFT JOIN users u ON u.user_id = c.author_user_id
                WHERE c.post_id = ? ${commentDeletedFilter}
                ORDER BY c.comment_id ASC
            `).bind(postId).all();

            const comments = (commentsResult.results || []).map(row => sanitizeCommentRow(row, currentUserId));

            return jsonResponse({
                success: true,
                post: sanitizePostRow(postRow, currentUserId),
                comments
            });
        }

        const page = Math.max(1, Number.parseInt(url.searchParams.get('page') || '1', 10) || 1);
        const pageSize = 10;
        const offset = (page - 1) * pageSize;
        const category = String(url.searchParams.get('category') || '').trim();
        const keyword = String(url.searchParams.get('q') || '').trim();

        const whereClauses = [];
        const bindings = [];

        if (!actor.user.isAdmin) {
            whereClauses.push('COALESCE(p.is_deleted, 0) = 0');
        }

        if (category && ALLOWED_CATEGORIES.has(category)) {
            whereClauses.push('p.category = ?');
            bindings.push(category);
        }

        if (keyword) {
            whereClauses.push('(p.title LIKE ? OR p.content LIKE ? OR COALESCE(u.nickname, p.author_nickname) LIKE ?)');
            const likeVal = `%${keyword}%`;
            bindings.push(likeVal, likeVal, likeVal);
        }

        const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
        const listCommentDeletedFilter = actor.user.isAdmin ? '' : 'AND COALESCE(c.is_deleted, 0) = 0';

        const countRow = await db.prepare(`
            SELECT COUNT(*) AS total
            FROM suggestion_posts p
            LEFT JOIN users u ON u.user_id = p.author_user_id
            ${whereSql}
        `).bind(...bindings).first();

        const total = Number(countRow?.total || 0);

        const listResult = await db.prepare(`
            SELECT
                p.post_id,
                p.author_user_id,
                COALESCE(u.nickname, p.author_nickname) AS author_nickname,
                CASE
                    WHEN u.user_id = 'antmaster84' OR UPPER(COALESCE(u.role, p.author_role)) = 'ADMIN' THEN 'ADMIN'
                    WHEN UPPER(COALESCE(u.role, p.author_role)) = 'MNG' THEN 'MNG'
                    ELSE 'USER'
                END AS author_role,
                p.category,
                p.title,
                p.content,
                p.status,
                p.is_deleted,
                p.deleted_at,
                p.deleted_by_role,
                p.created_at,
                p.updated_at,
                (SELECT COUNT(*) FROM suggestion_comments c WHERE c.post_id = p.post_id ${listCommentDeletedFilter}) AS comment_count
            FROM suggestion_posts p
            LEFT JOIN users u ON u.user_id = p.author_user_id
            ${whereSql}
            ORDER BY p.post_id DESC
            LIMIT ? OFFSET ?
        `).bind(...bindings, pageSize, offset).all();

        const posts = (listResult.results || []).map(row => sanitizePostRow(row, currentUserId));

        return jsonResponse({
            success: true,
            posts,
            total,
            page,
            pageSize
        });
    } catch (err) {
        return jsonResponse({ success: false, error: '건의 게시판 조회 실패: ' + err.message }, 500);
    }
}

// 2. 게시글 및 댓글 등록 (POST /api/suggestions - 순수 JSON 텍스트만 허용)
export async function onRequestPost(context) {
    const { request, env } = context;
    const auth = verifySession(request);
    if (!auth.valid) {
        return jsonResponse({ success: false, error: auth.error }, auth.status);
    }

    const contentType = (request.headers.get('Content-Type') || '').toLowerCase();
    if (!contentType.includes('application/json')) {
        return jsonResponse({
            success: false,
            error: '순수 텍스트(JSON) 요청만 허용됩니다. 파일 업로드는 지원하지 않습니다.'
        }, 415);
    }

    try {
        const db = env.DB;
        const actor = await resolveActiveUser(db, auth.session);
        if (!actor.ok) {
            return jsonResponse({ success: false, error: actor.error }, actor.status);
        }

        const access = await checkSuggestionsAccess(db, actor.user);
        if (!access.ok) {
            return jsonResponse({ success: false, error: access.error }, access.status);
        }

        await ensureSuggestionsTables(db);
        const body = await request.json().catch(() => null);
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return jsonResponse({ success: false, error: '요청 본문이 올바르지 않습니다.' }, 400);
        }

        const action = String(body.action || (body.post_id ? 'create_comment' : 'create_post')).trim();
        const nowKst = getKstDateTimeString();

        if (action === 'create_comment') {
            const postId = Number(body.post_id);
            if (!Number.isInteger(postId) || postId <= 0) {
                return jsonResponse({ success: false, error: '올바른 게시글 번호가 아닙니다.' }, 400);
            }

            const targetPost = await db.prepare(
                'SELECT post_id, status FROM suggestion_posts WHERE post_id = ? AND COALESCE(is_deleted, 0) = 0'
            ).bind(postId).first();
            if (!targetPost) {
                return jsonResponse({ success: false, error: '댓글을 작성할 게시글이 존재하지 않습니다.' }, 404);
            }

            const contentCheck = validateBoardText(body.content, {
                fieldLabel: '댓글 내용',
                minLength: 1,
                maxLength: 1000
            });
            if (!contentCheck.ok) {
                return jsonResponse({ success: false, error: contentCheck.error }, 400);
            }

            const insertResult = await db.prepare(`
                INSERT INTO suggestion_comments (post_id, author_user_id, author_nickname, author_role, content, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
            `).bind(
                postId,
                actor.user.user_id,
                actor.user.nickname,
                actor.user.role,
                contentCheck.value,
                nowKst
            ).run();

            const nextStatus = ((actor.user.isAdmin || actor.user.isManager) && targetPost.status === 'OPEN')
                ? 'ANSWERED'
                : targetPost.status;

            await db.prepare(`
                UPDATE suggestion_posts
                SET status = ?, updated_at = ?
                WHERE post_id = ?
            `).bind(nextStatus, nowKst, postId).run();

            const createdId = insertResult?.meta?.last_row_id || 0;
            return jsonResponse({
                success: true,
                message: '댓글이 등록되었습니다.',
                post_status: nextStatus,
                comment: {
                    comment_id: Number(createdId),
                    post_id: postId,
                    content: contentCheck.value,
                    author_nickname: actor.user.nickname,
                    author_role: actor.user.role,
                    is_mine: true,
                    created_at: nowKst
                }
            }, 201);
        }

        // 게시글 작성
        const category = ALLOWED_CATEGORIES.has(String(body.category || '').trim())
            ? String(body.category).trim()
            : '건의';

        const titleCheck = validateBoardText(body.title, {
            fieldLabel: '제목',
            minLength: 2,
            maxLength: 100
        });
        if (!titleCheck.ok) {
            return jsonResponse({ success: false, error: titleCheck.error }, 400);
        }

        const contentCheck = validateBoardText(body.content, {
            fieldLabel: '본문',
            minLength: 2,
            maxLength: 2000
        });
        if (!contentCheck.ok) {
            return jsonResponse({ success: false, error: contentCheck.error }, 400);
        }

        const insertResult = await db.prepare(`
            INSERT INTO suggestion_posts (
                author_user_id, author_nickname, author_role, category, title, content, status, created_at, updated_at
            )
            VALUES (?, ?, ?, ?, ?, ?, 'OPEN', ?, ?)
        `).bind(
            actor.user.user_id,
            actor.user.nickname,
            actor.user.role,
            category,
            titleCheck.value,
            contentCheck.value,
            nowKst,
            nowKst
        ).run();

        const createdPostId = insertResult?.meta?.last_row_id || 0;
        return jsonResponse({
            success: true,
            message: '건의 글이 등록되었습니다.',
            post: {
                post_id: Number(createdPostId),
                category,
                title: titleCheck.value,
                content: contentCheck.value,
                status: 'OPEN',
                author_nickname: actor.user.nickname,
                author_role: actor.user.role,
                comment_count: 0,
                is_mine: true,
                created_at: nowKst,
                updated_at: nowKst
            }
        }, 201);
    } catch (err) {
        return jsonResponse({ success: false, error: '등록 처리 실패: ' + err.message }, 500);
    }
}

// 3. 게시글 상태 변경 (PATCH /api/suggestions - 역할별 상태 변경 권한 차등)
export async function onRequestPatch(context) {
    const { request, env } = context;
    const auth = verifySession(request);
    if (!auth.valid) {
        return jsonResponse({ success: false, error: auth.error }, auth.status);
    }

    try {
        const db = env.DB;
        const actor = await resolveActiveUser(db, auth.session);
        if (!actor.ok) {
            return jsonResponse({ success: false, error: actor.error }, actor.status);
        }

        const access = await checkSuggestionsAccess(db, actor.user);
        if (!access.ok) {
            return jsonResponse({ success: false, error: access.error }, access.status);
        }

        await ensureSuggestionsTables(db);
        const body = await request.json().catch(() => ({}));
        const action = String(body.action || '').trim().toLowerCase();

        if (action === 'restore_post' || action === 'restore_comment') {
            if (!actor.user.isAdmin) {
                return jsonResponse({ success: false, error: '관리자(ADMIN)만 삭제된 항목을 복원할 수 있습니다.' }, 403);
            }

            const nowKst = getKstDateTimeString();

            if (action === 'restore_comment') {
                const commentId = Number(body.comment_id);
                if (!Number.isInteger(commentId) || commentId <= 0) {
                    return jsonResponse({ success: false, error: '올바른 댓글 번호가 아닙니다.' }, 400);
                }

                const commentRow = await db.prepare(
                    'SELECT comment_id, post_id, is_deleted FROM suggestion_comments WHERE comment_id = ?'
                ).bind(commentId).first();
                if (!commentRow) {
                    return jsonResponse({ success: false, error: '댓글을 찾을 수 없습니다.' }, 404);
                }
                if (Number(commentRow.is_deleted || 0) !== 1) {
                    return jsonResponse({ success: false, error: '삭제된 댓글만 복원할 수 있습니다.' }, 400);
                }

                await db.prepare(
                    'UPDATE suggestion_comments SET is_deleted = 0, deleted_at = NULL, deleted_by_role = NULL WHERE comment_id = ?'
                ).bind(commentId).run();

                return jsonResponse({
                    success: true,
                    message: '댓글이 복원되었습니다.',
                    comment_id: commentId,
                    post_id: Number(commentRow.post_id)
                });
            }

            const postId = Number(body.post_id);
            if (!Number.isInteger(postId) || postId <= 0) {
                return jsonResponse({ success: false, error: '올바른 게시글 번호가 아닙니다.' }, 400);
            }

            const postRow = await db.prepare(
                'SELECT post_id, is_deleted FROM suggestion_posts WHERE post_id = ?'
            ).bind(postId).first();
            if (!postRow) {
                return jsonResponse({ success: false, error: '게시글을 찾을 수 없습니다.' }, 404);
            }
            if (Number(postRow.is_deleted || 0) !== 1) {
                return jsonResponse({ success: false, error: '삭제된 게시글만 복원할 수 있습니다.' }, 400);
            }

            await db.prepare(
                'UPDATE suggestion_posts SET is_deleted = 0, deleted_at = NULL, deleted_by_role = NULL, updated_at = ? WHERE post_id = ?'
            ).bind(nowKst, postId).run();

            return jsonResponse({
                success: true,
                message: '게시글이 복원되었습니다.',
                post_id: postId
            });
        }

        if (actor.user.role === 'USER') {
            return jsonResponse({ success: false, error: '일반 회원은 게시글 상태를 변경할 수 없습니다.' }, 403);
        }

        const postId = Number(body.post_id);
        const nextStatus = String(body.status || '').trim().toUpperCase();

        if (!Number.isInteger(postId) || postId <= 0 || !PATCH_TARGET_STATUSES.has(nextStatus)) {
            return jsonResponse({ success: false, error: '유효하지 않은 게시글 또는 상태 값입니다.' }, 400);
        }

        const allowedForRole = ROLE_PATCH_ALLOWED_STATUSES[actor.user.role] || ROLE_PATCH_ALLOWED_STATUSES.USER;
        if (!allowedForRole.has(nextStatus)) {
            return jsonResponse({ success: false, error: '해당 권한으로는 이 상태로 변경할 수 없습니다.' }, 403);
        }

        const existing = await db.prepare('SELECT post_id, status FROM suggestion_posts WHERE post_id = ? AND COALESCE(is_deleted, 0) = 0').bind(postId).first();
        if (!existing) {
            return jsonResponse({ success: false, error: '게시글을 찾을 수 없습니다.' }, 404);
        }

        if (!actor.user.isAdmin && String(existing.status || '').toUpperCase() === 'CLOSED') {
            return jsonResponse({ success: false, error: '종료된 게시글은 관리자만 상태를 변경할 수 있습니다.' }, 403);
        }

        const nowKst = getKstDateTimeString();
        await db.prepare(
            'UPDATE suggestion_posts SET status = ?, updated_at = ? WHERE post_id = ?'
        ).bind(nextStatus, nowKst, postId).run();

        return jsonResponse({
            success: true,
            message: '처리 상태가 변경되었습니다.',
            post_id: postId,
            status: nextStatus
        });
    } catch (err) {
        return jsonResponse({ success: false, error: '상태 변경 실패: ' + err.message }, 500);
    }
}

// 4. 게시글/댓글 수정 (PUT /api/suggestions - 본인 또는 관리자, 순수 텍스트 검증 동일 적용)
export async function onRequestPut(context) {
    const { request, env } = context;
    const auth = verifySession(request);
    if (!auth.valid) {
        return jsonResponse({ success: false, error: auth.error }, auth.status);
    }

    const contentType = (request.headers.get('Content-Type') || '').toLowerCase();
    if (!contentType.includes('application/json')) {
        return jsonResponse({
            success: false,
            error: '순수 텍스트(JSON) 요청만 허용됩니다.'
        }, 415);
    }

    try {
        const db = env.DB;
        const actor = await resolveActiveUser(db, auth.session);
        if (!actor.ok) {
            return jsonResponse({ success: false, error: actor.error }, actor.status);
        }

        const access = await checkSuggestionsAccess(db, actor.user);
        if (!access.ok) {
            return jsonResponse({ success: false, error: access.error }, access.status);
        }

        await ensureSuggestionsTables(db);
        const body = await request.json().catch(() => null);
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return jsonResponse({ success: false, error: '요청 본문이 올바르지 않습니다.' }, 400);
        }

        const action = String(body.action || (body.comment_id ? 'edit_comment' : 'edit_post')).trim();
        const nowKst = getKstDateTimeString();

        if (action === 'edit_comment') {
            const commentId = Number(body.comment_id);
            if (!Number.isInteger(commentId) || commentId <= 0) {
                return jsonResponse({ success: false, error: '올바른 댓글 번호가 아닙니다.' }, 400);
            }

            const commentRow = await db.prepare(
                'SELECT comment_id, author_user_id, is_deleted FROM suggestion_comments WHERE comment_id = ?'
            ).bind(commentId).first();

            if (!commentRow || Number(commentRow.is_deleted || 0) === 1) {
                return jsonResponse({ success: false, error: '수정할 댓글을 찾을 수 없습니다.' }, 404);
            }
            if (!actor.user.isAdmin && commentRow.author_user_id !== actor.user.user_id) {
                return jsonResponse({ success: false, error: '본인 댓글 또는 관리자만 수정할 수 있습니다.' }, 403);
            }

            const contentCheck = validateBoardText(body.content, {
                fieldLabel: '댓글 내용',
                minLength: 1,
                maxLength: 1000
            });
            if (!contentCheck.ok) {
                return jsonResponse({ success: false, error: contentCheck.error }, 400);
            }

            await db.prepare(
                'UPDATE suggestion_comments SET content = ?, updated_at = ? WHERE comment_id = ?'
            ).bind(contentCheck.value, nowKst, commentId).run();

            return jsonResponse({
                success: true,
                message: '댓글이 수정되었습니다.',
                comment_id: commentId,
                content: contentCheck.value,
                updated_at: nowKst
            });
        }

        const postId = Number(body.post_id);
        if (!Number.isInteger(postId) || postId <= 0) {
            return jsonResponse({ success: false, error: '올바른 게시글 번호가 아닙니다.' }, 400);
        }

        const postRow = await db.prepare(
            'SELECT post_id, author_user_id, category, is_deleted FROM suggestion_posts WHERE post_id = ?'
        ).bind(postId).first();

        if (!postRow || Number(postRow.is_deleted || 0) === 1) {
            return jsonResponse({ success: false, error: '수정할 게시글을 찾을 수 없습니다.' }, 404);
        }
        if (!actor.user.isAdmin && postRow.author_user_id !== actor.user.user_id) {
            return jsonResponse({ success: false, error: '본인 게시글 또는 관리자만 수정할 수 있습니다.' }, 403);
        }

        const rawCategory = String(body.category || postRow.category || '건의').trim();
        const category = ALLOWED_CATEGORIES.has(rawCategory) ? rawCategory : (postRow.category || '건의');

        const titleCheck = validateBoardText(body.title, {
            fieldLabel: '제목',
            minLength: 2,
            maxLength: 100
        });
        if (!titleCheck.ok) {
            return jsonResponse({ success: false, error: titleCheck.error }, 400);
        }

        const contentCheck = validateBoardText(body.content, {
            fieldLabel: '본문',
            minLength: 2,
            maxLength: 2000
        });
        if (!contentCheck.ok) {
            return jsonResponse({ success: false, error: contentCheck.error }, 400);
        }

        await db.prepare(`
            UPDATE suggestion_posts
            SET category = ?, title = ?, content = ?, updated_at = ?
            WHERE post_id = ?
        `).bind(category, titleCheck.value, contentCheck.value, nowKst, postId).run();

        return jsonResponse({
            success: true,
            message: '게시글이 수정되었습니다.',
            post_id: postId,
            category,
            title: titleCheck.value,
            content: contentCheck.value,
            updated_at: nowKst
        });
    } catch (err) {
        return jsonResponse({ success: false, error: '수정 처리 실패: ' + err.message }, 500);
    }
}

// 5. 게시글/댓글 소프트 삭제 (DELETE /api/suggestions - 본인 또는 관리자, DB 보존 및 관리자 작성자삭제 표시)
export async function onRequestDelete(context) {
    const { request, env } = context;
    const auth = verifySession(request);
    if (!auth.valid) {
        return jsonResponse({ success: false, error: auth.error }, auth.status);
    }

    try {
        const db = env.DB;
        const actor = await resolveActiveUser(db, auth.session);
        if (!actor.ok) {
            return jsonResponse({ success: false, error: actor.error }, actor.status);
        }

        const access = await checkSuggestionsAccess(db, actor.user);
        if (!access.ok) {
            return jsonResponse({ success: false, error: access.error }, access.status);
        }

        await ensureSuggestionsTables(db);
        const url = new URL(request.url);
        const commentIdParam = url.searchParams.get('comment_id');
        const postIdParam = url.searchParams.get('post_id');
        const nowKst = getKstDateTimeString();

        if (commentIdParam) {
            const commentId = Number(commentIdParam);
            if (!Number.isInteger(commentId) || commentId <= 0) {
                return jsonResponse({ success: false, error: '올바른 댓글 번호가 아닙니다.' }, 400);
            }

            const commentRow = await db.prepare(
                'SELECT comment_id, author_user_id, is_deleted FROM suggestion_comments WHERE comment_id = ?'
            ).bind(commentId).first();
            if (!commentRow || Number(commentRow.is_deleted || 0) === 1) {
                return jsonResponse({ success: false, error: '댓글을 찾을 수 없습니다.' }, 404);
            }

            if (!actor.user.isAdmin && commentRow.author_user_id !== actor.user.user_id) {
                return jsonResponse({ success: false, error: '본인 댓글 또는 관리자만 삭제할 수 있습니다.' }, 403);
            }

            await db.prepare(
                'UPDATE suggestion_comments SET is_deleted = 1, deleted_at = ?, deleted_by_role = ? WHERE comment_id = ?'
            ).bind(nowKst, actor.user.role, commentId).run();
            return jsonResponse({ success: true, message: '댓글이 삭제되었습니다.' });
        }

        if (postIdParam) {
            const postId = Number(postIdParam);
            if (!Number.isInteger(postId) || postId <= 0) {
                return jsonResponse({ success: false, error: '올바른 게시글 번호가 아닙니다.' }, 400);
            }

            const postRow = await db.prepare(
                'SELECT post_id, author_user_id, is_deleted FROM suggestion_posts WHERE post_id = ?'
            ).bind(postId).first();
            if (!postRow || Number(postRow.is_deleted || 0) === 1) {
                return jsonResponse({ success: false, error: '게시글을 찾을 수 없습니다.' }, 404);
            }

            if (!actor.user.isAdmin && postRow.author_user_id !== actor.user.user_id) {
                return jsonResponse({ success: false, error: '본인 게시글 또는 관리자만 삭제할 수 있습니다.' }, 403);
            }

            await db.prepare(
                'UPDATE suggestion_posts SET is_deleted = 1, deleted_at = ?, deleted_by_role = ? WHERE post_id = ?'
            ).bind(nowKst, actor.user.role, postId).run();
            return jsonResponse({ success: true, message: '게시글이 삭제되었습니다.' });
        }

        return jsonResponse({ success: false, error: '삭제할 대상(post_id 또는 comment_id)을 지정해 주세요.' }, 400);
    } catch (err) {
        return jsonResponse({ success: false, error: '삭제 처리 실패: ' + err.message }, 500);
    }
}
