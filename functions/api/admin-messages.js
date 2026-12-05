// functions/api/admin-messages.js
// 잠금해제 신청 쪽지 등록(비로그인 허용) 및 관리자 쪽지함 조회/읽음/잠금해제 메일 발송·임시 비밀번호 발급(ADMIN 전용)
import { convertKorToEngKey, hashPassword } from '../_utils/password.js';
import { getKstDateTimeString, isValidEmail, sendTempPasswordEmail } from '../_utils/mail.js';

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

async function verifyAdminActor(request, db) {
    const auth = verifySession(request);
    if (!auth.valid) return { ok: false, status: auth.status, error: auth.error };

    const dbUser = await db.prepare(
        "SELECT user_id, role, status, is_locked FROM users WHERE user_id = ?"
    ).bind(auth.session.user_id).first();

    if (!dbUser) return { ok: false, status: 401, error: '유효하지 않은 사용자 세션입니다.' };
    if (dbUser.status === 'BLOCKED' || dbUser.status === 'LOCKED' || Number(dbUser.is_locked || 0) === 1) {
        return { ok: false, status: 403, error: '정지 또는 잠금된 계정입니다.' };
    }

    const isAdmin = dbUser.role === 'ADMIN' || dbUser.user_id === 'antmaster84';
    if (!isAdmin) {
        return { ok: false, status: 403, error: '관리자 전용 기능입니다.' };
    }

    return { ok: true, user: dbUser };
}

// 1. 잠금해제 신청 쪽지 등록 (POST - 비로그인 허용)
export async function onRequestPost(context) {
    const { request, env } = context;

    try {
        const db = env.DB;
        const body = await request.json().catch(() => ({}));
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
            ? await db.prepare("SELECT user_id, nickname, status, is_locked, email, auth_provider FROM users WHERE LOWER(email) = ?").bind(rawIdentifier.toLowerCase()).first()
            : await db.prepare("SELECT user_id, nickname, status, is_locked, email, auth_provider FROM users WHERE user_id = ?").bind(rawIdentifier).first();

        if (!targetUser) {
            return jsonResponse({
                success: false,
                error: '존재하지 않는 사용자 아이디입니다.'
            }, 404);
        }

        const userId = targetUser.user_id;

        if ((targetUser.auth_provider || 'local') === 'google') {
            return jsonResponse({
                success: false,
                error: '구글 계정으로 로그인 중입니다. 구글 연동 계정은 임시 비밀번호 발급 대상이 아닙니다.'
            }, 400);
        }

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

        await db.prepare(`
            INSERT INTO admin_messages (user_id, msg_type, title, content, is_read, is_resolved, created_at)
            VALUES (?, 'UNLOCK_REQUEST', ?, ?, 0, 0, ?)
        `).bind(userId, title, content, kstTime).run();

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

// 2. 관리자 쪽지함 목록 조회 (GET - ADMIN 전용)
export async function onRequestGet(context) {
    const { request, env } = context;

    try {
        const db = env.DB;
        const actor = await verifyAdminActor(request, db);
        if (!actor.ok) {
            return jsonResponse({ success: false, error: actor.error }, actor.status);
        }

        const url = new URL(request.url);
        const targetUserId = url.searchParams.get('user_id');

        const result = targetUserId
            ? await db.prepare(`
                SELECT msg_id, user_id, msg_type, title, content, is_read, is_resolved, created_at
                FROM admin_messages
                WHERE user_id = ?
                ORDER BY msg_id DESC
            `).bind(targetUserId).all()
            : await db.prepare(`
                SELECT msg_id, user_id, msg_type, title, content, is_read, is_resolved, created_at
                FROM admin_messages
                ORDER BY msg_id DESC
            `).all();

        return jsonResponse({
            success: true,
            messages: result.results || []
        }, 200);

    } catch (err) {
        return jsonResponse({ success: false, error: '쪽지 조회 실패: ' + err.message }, 500);
    }
}

// 3. 쪽지 읽음 처리 (PATCH - ADMIN 전용)
export async function onRequestPatch(context) {
    const { request, env } = context;

    try {
        const db = env.DB;
        const actor = await verifyAdminActor(request, db);
        if (!actor.ok) {
            return jsonResponse({ success: false, error: actor.error }, actor.status);
        }

        const body = await request.json().catch(() => ({}));
        const { msg_id, user_id } = body;

        if (msg_id) {
            await db.prepare("UPDATE admin_messages SET is_read = 1 WHERE msg_id = ?").bind(msg_id).run();
        } else if (user_id) {
            await db.prepare("UPDATE admin_messages SET is_read = 1 WHERE user_id = ?").bind(user_id).run();
        } else {
            return jsonResponse({ success: false, error: 'msg_id 또는 user_id가 필요합니다.' }, 400);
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
            "SELECT user_id, email, auth_provider FROM users WHERE user_id = ?"
        ).bind(userId).first();

        if (!targetUser) {
            return jsonResponse({ success: false, error: '존재하지 않는 회원입니다.' }, 404);
        }

        if ((targetUser.auth_provider || 'local') === 'google') {
            return jsonResponse({
                success: false,
                error: '구글 계정으로 로그인 중입니다. 임시 비밀번호 발송 대상이 아니므로 개인 이메일 발송을 진행하지 않습니다.'
            }, 400);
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
