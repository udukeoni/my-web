// functions/api/change-password.js
// 임시 비밀번호 로그인 후 새 비밀번호 변경 및 must_change_password 플래그 해제 API
import { convertKorToEngKey, hashPassword } from '../_utils/password.js';
import {
    AUTH_SESSION_MAX_AGE_SEC,
    buildAuthCookieHeader,
    createSignedSessionToken,
    verifySession
} from '../_utils/auth.js';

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

export async function onRequestPost(context) {
    const { request, env } = context;

    const auth = await verifySession(request, env);
    if (!auth.valid) {
        return jsonResponse({ success: false, error: auth.error }, auth.status);
    }

    try {
        const db = env.DB;
        const body = await request.json().catch(() => ({}));
        const currentPasswordRaw = body.current_password;
        const newPasswordRaw = body.new_password;
        const confirmPasswordRaw = body.confirm_password;

        const user = await db.prepare(
            "SELECT user_id, nickname, role, status, password_hash, is_locked, must_change_password FROM users WHERE user_id = ?"
        ).bind(auth.session.user_id).first();

        if (!user) {
            return jsonResponse({ success: false, error: '존재하지 않는 사용자입니다.' }, 404);
        }

        if (String(user.role || '').toUpperCase() === 'NPC') {
            return jsonResponse({ success: false, error: 'NPC 계정은 비밀번호를 변경할 수 없습니다.' }, 403);
        }

        if (user.status === 'BLOCKED' || user.status === 'LOCKED' || Number(user.is_locked || 0) === 1) {
            return jsonResponse({ success: false, error: '정지 또는 잠금 상태인 계정은 비밀번호를 변경할 수 없습니다.' }, 403);
        }

        // 현재(임시) 비밀번호 확인
        const normalizedCurrent = convertKorToEngKey(String(currentPasswordRaw || '').trim());
        if (!normalizedCurrent) {
            return jsonResponse({ success: false, error: '현재(임시) 비밀번호를 입력해 주세요.' }, 400);
        }

        const hashedCurrent = await hashPassword(normalizedCurrent);
        if (hashedCurrent !== user.password_hash) {
            return jsonResponse({ success: false, error: '현재(임시) 비밀번호가 일치하지 않습니다.' }, 400);
        }

        // 새 비밀번호 검증
        const normalizedNew = convertKorToEngKey(String(newPasswordRaw || '').trim());
        if (!normalizedNew || normalizedNew.length < 4) {
            return jsonResponse({ success: false, error: '새 비밀번호는 4자 이상 입력해 주세요.' }, 400);
        }

        if (confirmPasswordRaw !== undefined) {
            const normalizedConfirm = convertKorToEngKey(String(confirmPasswordRaw || '').trim());
            if (normalizedNew !== normalizedConfirm) {
                return jsonResponse({ success: false, error: '새 비밀번호와 비밀번호 확인이 일치하지 않습니다.' }, 400);
            }
        }

        const hashedNew = await hashPassword(normalizedNew);
        if (hashedNew === user.password_hash) {
            return jsonResponse({ success: false, error: '임시(기존) 비밀번호와 다른 새 비밀번호를 입력해 주세요.' }, 400);
        }

        // 새 비밀번호 저장 및 must_change_password 플래그 해제
        await db.prepare(`
            UPDATE users
            SET password_hash = ?, must_change_password = 0, failed_attempts = 0, is_locked = 0, locked_at = NULL
            WHERE user_id = ?
        `).bind(hashedNew, user.user_id).run();

        // 세션 쿠키 갱신 (HMAC-SHA256 서명, must_change_password: false 반영)
        const refreshedToken = await createSignedSessionToken({
            user_id: user.user_id,
            nickname: user.nickname,
            role: user.role,
            must_change_password: false
        }, env, AUTH_SESSION_MAX_AGE_SEC);
        const cookieHeader = buildAuthCookieHeader(request, refreshedToken, AUTH_SESSION_MAX_AGE_SEC);

        return jsonResponse({
            success: true,
            mustChangePassword: false,
            message: '새 비밀번호로 변경되었습니다. 서비스를 계속 이용해 주세요.'
        }, 200, { 'Set-Cookie': cookieHeader });

    } catch (err) {
        return jsonResponse({ success: false, error: '비밀번호 변경 처리 오류: ' + err.message }, 500);
    }
}
