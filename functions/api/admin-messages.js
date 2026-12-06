// functions/api/admin-messages.js
// 잠금해제 신청 쪽지 등록(비로그인 허용), 일반 쪽지 발송/수신/회신(로그인 사용자), 및 관리자 쪽지함 조회/읽음/잠금해제 메일 발송·임시 비밀번호 발급
import { convertKorToEngKey, hashPassword } from '../_utils/password.js';
import { getKstDateTimeString, isValidEmail, sendTempPasswordEmail } from '../_utils/mail.js';
import { validateBoardText } from '../_utils/board-filter.js';

const ALLOWED_ADMIN_PREFIXES = new Set(['', '긴급', '공지']);

function jsonResponse(body, status = 200) {
    return new Response(JSON.stringify(body), {
        status,
        headers: {
            'Content-Type': 'application/json; charset=UTF-8',
            'Cache-Control': 'no-cache'
        }
    });
}

// 안전한 8자리 임시 비밀번호 생성 (혼동 문자 0/O/1/I/l 제외, 영문+숫자 조합 보장)
function generateSecureTempPassword() {
    const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz';
    const digits = '23456789';
    const all = letters + digits;
    const rand = new Uint32Array(10);
    crypto.getRandomValues(rand);

    const chars = [
        letters[rand[0] % letters.length],
        digits[rand[1] % digits.length]
    ];
    for (let i = 2; i < 8; i++) {
        chars.push(all[rand[i] % all.length]);
    }
    // Fisher-Yates 셔플
    for (let i = chars.length - 1; i > 0; i--) {
        const j = rand[i] % (i + 1);
        [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    return chars.join('');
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
        "SELECT user_id, nickname, role, status, is_locked FROM users WHERE user_id = ?"
    ).bind(session.user_id).first();

    if (!dbUser) return { ok: false, status: 401, error: '유효하지 않은 사용자 세션입니다.' };
    if (dbUser.status === 'BLOCKED' || dbUser.status === 'LOCKED' || Number(dbUser.is_locked || 0) === 1) {
        return { ok: false, status: 403, error: '정지 또는 잠금된 계정입니다.' };
    }

    const normalizedRole = (dbUser.role === 'ADMIN' || dbUser.user_id === 'antmaster84')
        ? 'ADMIN'
        : (String(dbUser.role || 'USER').toUpperCase() === 'MNG' ? 'MNG' : 'USER');

    return {
        ok: true,
        user: {
            user_id: dbUser.user_id,
            nickname: String(dbUser.nickname || '').trim() || '익명개미',
            role: normalizedRole,
            isAdmin: normalizedRole === 'ADMIN'
        }
    };
}

async function verifyAdminActor(request, db) {
    const auth = verifySession(request);
    if (!auth.valid) return { ok: false, status: auth.status, error: auth.error };

    const actor = await resolveActiveUser(db, auth.session);
    if (!actor.ok) return actor;

    if (!actor.user.isAdmin) {
        return { ok: false, status: 403, error: '관리자 전용 기능입니다.' };
    }

    return actor;
}

async function ensureMessagesSchema(db) {
    const info = await db.prepare("PRAGMA table_info(admin_messages)").all();
    const existingCols = new Set((info.results || []).map(c => String(c.name || '').toLowerCase()));

    const migrations = [
        ['sender_user_id', "ALTER TABLE admin_messages ADD COLUMN sender_user_id TEXT"],
        ['sender_nickname', "ALTER TABLE admin_messages ADD COLUMN sender_nickname TEXT"],
        ['recipient_user_id', "ALTER TABLE admin_messages ADD COLUMN recipient_user_id TEXT"],
        ['recipient_nickname', "ALTER TABLE admin_messages ADD COLUMN recipient_nickname TEXT"],
        ['prefix', "ALTER TABLE admin_messages ADD COLUMN prefix TEXT DEFAULT ''"],
        ['parent_msg_id', "ALTER TABLE admin_messages ADD COLUMN parent_msg_id INTEGER"],
        ['is_deleted', "ALTER TABLE admin_messages ADD COLUMN is_deleted INTEGER NOT NULL DEFAULT 0"],
        ['deleted_at', "ALTER TABLE admin_messages ADD COLUMN deleted_at TEXT"],
        ['sender_deleted_at', "ALTER TABLE admin_messages ADD COLUMN sender_deleted_at TEXT"],
        ['recipient_deleted_at', "ALTER TABLE admin_messages ADD COLUMN recipient_deleted_at TEXT"]
    ];

    for (const [col, sql] of migrations) {
        if (!existingCols.has(col)) {
            await db.prepare(sql).run();
        }
    }

    await db.prepare("CREATE INDEX IF NOT EXISTS idx_admin_messages_recipient ON admin_messages(recipient_user_id, msg_id DESC)").run();
    await db.prepare("CREATE INDEX IF NOT EXISTS idx_admin_messages_sender ON admin_messages(sender_user_id, msg_id DESC)").run();
}

function sanitizeUserMessageRow(row, box) {
    const senderNick = String(row.resolved_sender_nickname || row.sender_nickname || '익명개미').trim() || '익명개미';
    const recipientNick = String(row.resolved_recipient_nickname || row.recipient_nickname || '관리자').trim() || '관리자';
    const senderRole = String(row.resolved_sender_role || 'USER').toUpperCase();
    const recipientRole = String(row.resolved_recipient_role || 'USER').toUpperCase();

    return {
        msg_id: Number(row.msg_id),
        msg_type: String(row.msg_type || 'GENERAL'),
        box,
        prefix: String(row.prefix || ''),
        title: String(row.title || ''),
        content: String(row.content || ''),
        sender_nickname: senderNick,
        sender_role: senderRole,
        recipient_nickname: recipientNick,
        recipient_role: recipientRole,
        is_read: Number(row.is_read || 0),
        is_resolved: Number(row.is_resolved || 0),
        parent_msg_id: row.parent_msg_id ? Number(row.parent_msg_id) : null,
        can_reply: box === 'received' && Boolean(row.sender_user_id || row.user_id),
        is_deleted: Number(row.is_deleted || 0) === 1 || Boolean(row.sender_deleted_at) || Boolean(row.recipient_deleted_at),
        deleted_at: String(row.deleted_at || row.sender_deleted_at || row.recipient_deleted_at || ''),
        sender_deleted_at: String(row.sender_deleted_at || ''),
        recipient_deleted_at: String(row.recipient_deleted_at || ''),
        created_at: String(row.created_at || '')
    };
}

// 1. 쪽지 발송/회신(로그인 사용자) 및 잠금해제 신청 쪽지 등록(비로그인 허용) (POST)
export async function onRequestPost(context) {
    const { request, env } = context;

    try {
        const db = env.DB;
        await ensureMessagesSchema(db);
        const body = await request.json().catch(() => ({}));
        const action = String(body.action || '').trim().toLowerCase();

        if (action === 'send' || action === 'reply') {
            const auth = verifySession(request);
            if (!auth.valid) {
                return jsonResponse({ success: false, error: auth.error }, auth.status);
            }

            const actor = await resolveActiveUser(db, auth.session);
            if (!actor.ok) {
                return jsonResponse({ success: false, error: actor.error }, actor.status);
            }

            const titleCheck = validateBoardText(body.title, { fieldLabel: '쪽지 제목', minLength: 1, maxLength: 100 });
            if (!titleCheck.ok) {
                return jsonResponse({ success: false, error: titleCheck.error }, 400);
            }

            const contentCheck = validateBoardText(body.content, { fieldLabel: '쪽지 내용', minLength: 1, maxLength: 2000 });
            if (!contentCheck.ok) {
                return jsonResponse({ success: false, error: contentCheck.error }, 400);
            }

            const rawPrefix = String(body.prefix || '').trim();
            if (!actor.user.isAdmin && rawPrefix !== '') {
                return jsonResponse({ success: false, error: '말머리(긴급, 공지)는 관리자만 선택할 수 있습니다.' }, 403);
            }
            if (actor.user.isAdmin && !ALLOWED_ADMIN_PREFIXES.has(rawPrefix)) {
                return jsonResponse({ success: false, error: '올바른 말머리를 선택해 주세요.' }, 400);
            }
            const prefix = actor.user.isAdmin ? rawPrefix : '';

            let targetUser = null;
            let parentMsgId = null;

            if (action === 'reply') {
                const parsedParentId = Number(body.parent_msg_id);
                if (!Number.isInteger(parsedParentId) || parsedParentId <= 0) {
                    return jsonResponse({ success: false, error: '회신할 원본 쪽지 정보가 올바르지 않습니다.' }, 400);
                }

                const parentMsg = await db.prepare(`
                    SELECT msg_id, user_id, msg_type, sender_user_id, recipient_user_id
                    FROM admin_messages
                    WHERE msg_id = ?
                `).bind(parsedParentId).first();

                if (!parentMsg) {
                    return jsonResponse({ success: false, error: '원본 쪽지를 찾을 수 없습니다.' }, 404);
                }

                const isRecipient = parentMsg.recipient_user_id === actor.user.user_id
                    || (actor.user.isAdmin && parentMsg.msg_type === 'UNLOCK_REQUEST' && !parentMsg.recipient_user_id);
                if (!isRecipient) {
                    return jsonResponse({ success: false, error: '수신받은 쪽지에 대해서만 회신할 수 있습니다.' }, 403);
                }

                const replyTargetUserId = parentMsg.sender_user_id || parentMsg.user_id;
                if (!replyTargetUserId) {
                    return jsonResponse({ success: false, error: '발신자 정보를 확인할 수 없습니다.' }, 400);
                }

                targetUser = await db.prepare(
                    "SELECT user_id, nickname, status FROM users WHERE user_id = ?"
                ).bind(replyTargetUserId).first();
                parentMsgId = parsedParentId;
            } else {
                const sourceType = String(body.source_type || '').trim().toLowerCase();
                const sourceId = Number(body.source_id);
                const recipientNickname = String(body.recipient_nickname || '').trim();

                let resolvedUserId = '';
                if (sourceType === 'post' && Number.isInteger(sourceId) && sourceId > 0) {
                    const postAuthor = await db.prepare(
                        "SELECT author_user_id FROM suggestion_posts WHERE post_id = ?"
                    ).bind(sourceId).first();
                    if (postAuthor?.author_user_id) resolvedUserId = postAuthor.author_user_id;
                } else if (sourceType === 'comment' && Number.isInteger(sourceId) && sourceId > 0) {
                    const commentAuthor = await db.prepare(
                        "SELECT author_user_id FROM suggestion_comments WHERE comment_id = ?"
                    ).bind(sourceId).first();
                    if (commentAuthor?.author_user_id) resolvedUserId = commentAuthor.author_user_id;
                }

                if (resolvedUserId) {
                    targetUser = await db.prepare(
                        "SELECT user_id, nickname, status FROM users WHERE user_id = ?"
                    ).bind(resolvedUserId).first();
                } else if (recipientNickname) {
                    targetUser = await db.prepare(
                        "SELECT user_id, nickname, status FROM users WHERE nickname = ? LIMIT 1"
                    ).bind(recipientNickname).first();
                } else {
                    return jsonResponse({ success: false, error: '받는 사람 정보가 누락되었습니다.' }, 400);
                }
            }

            if (!targetUser) {
                return jsonResponse({ success: false, error: '받는 사람을 찾을 수 없습니다.' }, 404);
            }
            if (targetUser.status === 'BLOCKED') {
                return jsonResponse({ success: false, error: '이용이 정지된 회원에게는 쪽지를 보낼 수 없습니다.' }, 403);
            }

            const kstTime = getKstDateTimeString();
            const safeRecipientNick = String(targetUser.nickname || '').trim() || '익명개미';

            await db.prepare(`
                INSERT INTO admin_messages (
                    user_id, msg_type, sender_user_id, sender_nickname,
                    recipient_user_id, recipient_nickname, prefix, parent_msg_id,
                    title, content, is_read, is_resolved, created_at
                )
                VALUES (?, 'GENERAL', ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?)
            `).bind(
                targetUser.user_id,
                actor.user.user_id,
                actor.user.nickname,
                targetUser.user_id,
                safeRecipientNick,
                prefix,
                parentMsgId,
                titleCheck.value,
                contentCheck.value,
                kstTime
            ).run();

            return jsonResponse({
                success: true,
                message: action === 'reply' ? '회신 쪽지를 발송했습니다.' : '쪽지를 발송했습니다.'
            }, 200);
        }

        const rawIdentifier = String(body.user_id || '').trim();
        const customContent = String(body.content || '').trim();

        const isEmailInput = rawIdentifier.includes('@');
        const idRegex = /^[a-zA-Z0-9]{4,16}$/;
        if (!rawIdentifier || (!isEmailInput && !idRegex.test(rawIdentifier))) {
            return jsonResponse({
                success: false,
                error: '올바른 사용자 아이디를 입력해 주세요.'
            }, 400);
        }

        const targetUser = isEmailInput
            ? await db.prepare("SELECT user_id, nickname, status, is_locked, email FROM users WHERE LOWER(email) = ?").bind(rawIdentifier.toLowerCase()).first()
            : await db.prepare("SELECT user_id, nickname, status, is_locked, email FROM users WHERE user_id = ?").bind(rawIdentifier).first();

        if (!targetUser) {
            return jsonResponse({
                success: false,
                error: '존재하지 않는 사용자 아이디입니다.'
            }, 404);
        }

        const userId = targetUser.user_id;

        if (targetUser.status === 'BLOCKED') {
            return jsonResponse({
                success: false,
                error: '관리자에 의해 이용이 정지된 계정입니다. 직접 관리자에게 문의해 주세요.'
            }, 403);
        }

        if (targetUser.status !== 'LOCKED' && Number(targetUser.is_locked || 0) !== 1) {
            return jsonResponse({
                success: false,
                error: '잠금 상태인 계정만 잠금해제 신청이 가능합니다.'
            }, 400);
        }

        // 미처리 중복 요청 방지
        const pending = await db.prepare(`
            SELECT msg_id, created_at
            FROM admin_messages
            WHERE user_id = ? AND msg_type = 'UNLOCK_REQUEST' AND is_resolved = 0
            ORDER BY msg_id DESC
            LIMIT 1
        `).bind(userId).first();

        if (pending) {
            return jsonResponse({
                success: true,
                alreadyRequested: true,
                message: `이미 잠금해제 신청이 접수되어 관리자 확인 대기 중입니다. (신청시각: ${pending.created_at})`
            }, 200);
        }

        const kstTime = getKstDateTimeString();
        const title = '계정 잠금 해제 및 임시 비밀번호 요청';
        const content = customContent || `[${userId}] 회원이 비밀번호 3회 오류 후 4회차 시도로 계정이 잠겨 잠금 해제 및 임시 비밀번호 메일 발송을 요청했습니다.`;
        const safeSenderNick = String(targetUser.nickname || '').trim() || '회원';

        await db.prepare(`
            INSERT INTO admin_messages (
                user_id, msg_type, sender_user_id, sender_nickname,
                recipient_user_id, recipient_nickname, prefix,
                title, content, is_read, is_resolved, created_at
            )
            VALUES (?, 'UNLOCK_REQUEST', ?, ?, 'antmaster84', '관리자', '', ?, ?, 0, 0, ?)
        `).bind(userId, userId, safeSenderNick, title, content, kstTime).run();

        return jsonResponse({
            success: true,
            message: '관리자에게 잠금해제 및 임시 비밀번호 요청 쪽지를 발송했습니다.'
        }, 200);

    } catch (err) {
        return jsonResponse({
            success: false,
            error: '쪽지 발송 실패: ' + err.message
        }, 500);
    }
}

// 2. 쪽지함 목록 조회 (GET - 내 받은/보낸 쪽지함은 로그인 사용자 공용, ?user_id= 조회는 ADMIN 전용)
export async function onRequestGet(context) {
    const { request, env } = context;

    try {
        const db = env.DB;
        const auth = verifySession(request);
        if (!auth.valid) {
            return jsonResponse({ success: false, error: auth.error }, auth.status);
        }

        const actor = await resolveActiveUser(db, auth.session);
        if (!actor.ok) {
            return jsonResponse({ success: false, error: actor.error }, actor.status);
        }

        await ensureMessagesSchema(db);
        const url = new URL(request.url);
        const targetUserId = url.searchParams.get('user_id');

        if (targetUserId !== null && targetUserId !== '') {
            if (!actor.user.isAdmin) {
                return jsonResponse({ success: false, error: '관리자 전용 기능입니다.' }, 403);
            }
            const result = await db.prepare(`
                SELECT msg_id, user_id, msg_type, sender_nickname, recipient_nickname, prefix, title, content, is_read, is_resolved,
                       is_deleted, deleted_at, sender_deleted_at, recipient_deleted_at, created_at
                FROM admin_messages
                WHERE user_id = ? OR sender_user_id = ? OR recipient_user_id = ?
                ORDER BY msg_id DESC
            `).bind(targetUserId, targetUserId, targetUserId).all();

            return jsonResponse({
                success: true,
                messages: result.results || []
            }, 200);
        }

        const box = String(url.searchParams.get('box') || 'received').trim().toLowerCase() === 'sent' ? 'sent' : 'received';
        const page = Math.max(1, Number.parseInt(url.searchParams.get('page') || '1', 10) || 1);
        const pageSize = 5;
        const offset = (page - 1) * pageSize;
        const keyword = String(url.searchParams.get('q') || '').trim();
        const currentUserId = actor.user.user_id;

        const unreadRow = actor.user.isAdmin
            ? await db.prepare(`
                SELECT COUNT(*) AS cnt
                FROM admin_messages
                WHERE is_read = 0
                  AND recipient_deleted_at IS NULL
                  AND (recipient_user_id = ? OR (msg_type = 'UNLOCK_REQUEST' AND recipient_user_id IS NULL))
            `).bind(currentUserId).first()
            : await db.prepare(`
                SELECT COUNT(*) AS cnt
                FROM admin_messages
                WHERE is_read = 0 AND recipient_deleted_at IS NULL AND recipient_user_id = ?
            `).bind(currentUserId).first();

        const unreadCount = Number(unreadRow?.cnt || 0);

        const whereClauses = [];
        const bindings = [];

        if (box === 'sent') {
            whereClauses.push('m.sender_user_id = ?');
            bindings.push(currentUserId);
            if (!actor.user.isAdmin) {
                whereClauses.push('m.sender_deleted_at IS NULL');
            }
        } else {
            if (actor.user.isAdmin) {
                whereClauses.push("(m.recipient_user_id = ? OR (m.msg_type = 'UNLOCK_REQUEST' AND m.recipient_user_id IS NULL))");
                bindings.push(currentUserId);
            } else {
                whereClauses.push('m.recipient_user_id = ?');
                bindings.push(currentUserId);
                whereClauses.push('m.recipient_deleted_at IS NULL');
            }
        }

        if (keyword) {
            whereClauses.push("(m.title LIKE ? OR m.content LIKE ? OR COALESCE(su.nickname, m.sender_nickname) LIKE ? OR COALESCE(ru.nickname, m.recipient_nickname) LIKE ?)");
            const likeVal = `%${keyword}%`;
            bindings.push(likeVal, likeVal, likeVal, likeVal);
        }

        const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
        const joinSql = box === 'sent'
            ? `FROM admin_messages m
               LEFT JOIN users su ON su.user_id = m.sender_user_id
               LEFT JOIN users ru ON ru.user_id = m.recipient_user_id`
            : `FROM admin_messages m
               LEFT JOIN users su ON su.user_id = COALESCE(m.sender_user_id, m.user_id)
               LEFT JOIN users ru ON ru.user_id = m.recipient_user_id`;

        const countRow = await db.prepare(`
            SELECT COUNT(*) AS total
            ${joinSql}
            ${whereSql}
        `).bind(...bindings).first();
        const total = Number(countRow?.total || 0);

        const listResult = await db.prepare(`
            SELECT m.*,
                   COALESCE(su.nickname, m.sender_nickname) AS resolved_sender_nickname,
                   COALESCE(su.role, 'USER') AS resolved_sender_role,
                   COALESCE(ru.nickname, m.recipient_nickname) AS resolved_recipient_nickname,
                   COALESCE(ru.role, 'USER') AS resolved_recipient_role
            ${joinSql}
            ${whereSql}
            ORDER BY m.msg_id DESC
            LIMIT ? OFFSET ?
        `).bind(...bindings, pageSize, offset).all();

        const messages = (listResult.results || []).map(row => sanitizeUserMessageRow(row, box));

        return jsonResponse({
            success: true,
            box,
            unreadCount,
            messages,
            total,
            page,
            pageSize
        }, 200);

    } catch (err) {
        return jsonResponse({ success: false, error: '쪽지 조회 실패: ' + err.message }, 500);
    }
}

// 3. 쪽지 읽음 처리 (PATCH - 본인이 수신한 쪽지 또는 관리자)
export async function onRequestPatch(context) {
    const { request, env } = context;

    try {
        const db = env.DB;
        const auth = verifySession(request);
        if (!auth.valid) {
            return jsonResponse({ success: false, error: auth.error }, auth.status);
        }

        const actor = await resolveActiveUser(db, auth.session);
        if (!actor.ok) {
            return jsonResponse({ success: false, error: actor.error }, actor.status);
        }

        await ensureMessagesSchema(db);
        const body = await request.json().catch(() => ({}));
        const { msg_id, user_id } = body;

        if (actor.user.isAdmin) {
            if (msg_id) {
                await db.prepare("UPDATE admin_messages SET is_read = 1 WHERE msg_id = ?").bind(msg_id).run();
            } else if (user_id) {
                await db.prepare("UPDATE admin_messages SET is_read = 1 WHERE user_id = ?").bind(user_id).run();
            } else {
                return jsonResponse({ success: false, error: 'msg_id 또는 user_id가 필요합니다.' }, 400);
            }
        } else {
            if (!msg_id) {
                return jsonResponse({ success: false, error: 'msg_id가 필요합니다.' }, 400);
            }
            await db.prepare(
                "UPDATE admin_messages SET is_read = 1 WHERE msg_id = ? AND recipient_user_id = ?"
            ).bind(msg_id, actor.user.user_id).run();
        }

        return jsonResponse({ success: true, message: '읽음 처리되었습니다.' }, 200);

    } catch (err) {
        return jsonResponse({ success: false, error: '읽음 처리 실패: ' + err.message }, 500);
    }
}

// 4. 잠금 해제 메일 발송 + 임시 비밀번호 발급 + must_change_password 설정 (PUT - ADMIN 전용)
export async function onRequestPut(context) {
    const { request, env } = context;

    try {
        const db = env.DB;
        const actor = await verifyAdminActor(request, db);
        if (!actor.ok) {
            return jsonResponse({ success: false, error: actor.error }, actor.status);
        }

        const body = await request.json().catch(() => ({}));
        const userId = String(body.user_id || '').trim();

        if (!userId) {
            return jsonResponse({ success: false, error: '대상 사용자 ID가 누락되었습니다.' }, 400);
        }

        const targetUser = await db.prepare(
            "SELECT user_id, email FROM users WHERE user_id = ?"
        ).bind(userId).first();

        if (!targetUser) {
            return jsonResponse({ success: false, error: '존재하지 않는 회원입니다.' }, 404);
        }

        const targetEmail = String(targetUser.email || '').trim().toLowerCase();
        if (!targetEmail || !isValidEmail(targetEmail)) {
            return jsonResponse({
                success: false,
                error: `[${userId}] 회원에게 등록된 유효한 이메일 주소가 없어 임시 비밀번호를 발송할 수 없습니다.`
            }, 400);
        }

        const tempPassword = generateSecureTempPassword();
        const normalizedTempPw = convertKorToEngKey(tempPassword);
        const hashedTempPw = await hashPassword(normalizedTempPw);

        // 메일 발송 성공(또는 개발 테스트 모드) 시에만 DB 잠금 해제 및 임시 비밀번호 반영 (원자성 보장)
        let mailResult;
        try {
            mailResult = await sendTempPasswordEmail(env, targetEmail, userId, tempPassword);
        } catch (mailErr) {
            console.error('[admin-messages] 잠금해제 메일 발송 실패:', mailErr);
            return jsonResponse({
                success: false,
                error: `임시 비밀번호 메일 발송 실패: ${mailErr.message}`
            }, 502);
        }

        if (mailResult.configMissing) {
            console.warn('[admin-messages] 메일 환경변수 미설정:', mailResult.error);
            return jsonResponse({
                success: false,
                configMissing: true,
                error: mailResult.error
            }, 503);
        }

        await db.batch([
            db.prepare(`
                UPDATE users
                SET password_hash = ?,
                    status = 'ACTIVE',
                    is_locked = 0,
                    locked_at = NULL,
                    failed_attempts = 0,
                    must_change_password = 1
                WHERE user_id = ?
            `).bind(hashedTempPw, userId),
            db.prepare(
                "UPDATE admin_messages SET is_read = 1, is_resolved = 1 WHERE user_id = ? AND is_resolved = 0"
            ).bind(userId)
        ]);

        const responseBody = {
            success: true,
            email: targetEmail,
            mustChangePassword: true,
            provider: mailResult.provider,
            message: mailResult.delivered
                ? `[${userId}] 계정의 잠금이 해제되고 ${targetEmail}로 임시 비밀번호 메일이 발송되었습니다. (다음 로그인 시 비밀번호 변경 필수)`
                : `[개발 테스트 모드] [${userId}] 계정 잠금이 해제되었습니다. 임시 비밀번호: ${tempPassword}`
        };
        if (mailResult.devMode) {
            responseBody.devTempPassword = tempPassword;
        }

        return jsonResponse(responseBody, 200);

    } catch (err) {
        return jsonResponse({ success: false, error: '잠금 해제 처리 실패: ' + err.message }, 500);
    }
}

// 5. 쪽지 소프트 삭제 (DELETE - 보낸/받은 쪽지함에서 삭제 시 DB 보존 및 관리자 작성자삭제 표시)
export async function onRequestDelete(context) {
    const { request, env } = context;

    try {
        const db = env.DB;
        const auth = verifySession(request);
        if (!auth.valid) {
            return jsonResponse({ success: false, error: auth.error }, auth.status);
        }

        const actor = await resolveActiveUser(db, auth.session);
        if (!actor.ok) {
            return jsonResponse({ success: false, error: actor.error }, actor.status);
        }

        await ensureMessagesSchema(db);
        const url = new URL(request.url);
        const msgId = Number(url.searchParams.get('msg_id'));
        const box = String(url.searchParams.get('box') || 'received').trim().toLowerCase() === 'sent' ? 'sent' : 'received';

        if (!Number.isInteger(msgId) || msgId <= 0) {
            return jsonResponse({ success: false, error: '올바른 쪽지 번호가 아닙니다.' }, 400);
        }

        const msgRow = await db.prepare(`
            SELECT msg_id, msg_type, sender_user_id, recipient_user_id
            FROM admin_messages
            WHERE msg_id = ?
        `).bind(msgId).first();

        if (!msgRow) {
            return jsonResponse({ success: false, error: '쪽지를 찾을 수 없습니다.' }, 404);
        }

        const isSender = msgRow.sender_user_id === actor.user.user_id;
        const isRecipient = msgRow.recipient_user_id === actor.user.user_id
            || (actor.user.isAdmin && msgRow.msg_type === 'UNLOCK_REQUEST' && !msgRow.recipient_user_id);

        if (box === 'sent') {
            if (!isSender && !actor.user.isAdmin) {
                return jsonResponse({ success: false, error: '본인이 보낸 쪽지만 삭제할 수 있습니다.' }, 403);
            }
            const kstTime = getKstDateTimeString();
            await db.prepare(`
                UPDATE admin_messages
                SET sender_deleted_at = COALESCE(sender_deleted_at, ?),
                    is_deleted = 1,
                    deleted_at = COALESCE(deleted_at, ?)
                WHERE msg_id = ?
            `).bind(kstTime, kstTime, msgId).run();
        } else {
            if (!isRecipient && !actor.user.isAdmin) {
                return jsonResponse({ success: false, error: '본인이 받은 쪽지만 삭제할 수 있습니다.' }, 403);
            }
            const kstTime = getKstDateTimeString();
            await db.prepare(`
                UPDATE admin_messages
                SET recipient_deleted_at = COALESCE(recipient_deleted_at, ?),
                    is_deleted = 1,
                    deleted_at = COALESCE(deleted_at, ?)
                WHERE msg_id = ?
            `).bind(kstTime, kstTime, msgId).run();
        }

        return jsonResponse({
            success: true,
            message: '쪽지가 삭제되었습니다.'
        }, 200);
    } catch (err) {
        return jsonResponse({ success: false, error: '쪽지 삭제 실패: ' + err.message }, 500);
    }
}
