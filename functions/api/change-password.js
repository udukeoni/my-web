// functions/api/change-password.js
// 임시 비밀번호 로그인 후 새 비밀번호 변경 및 must_change_password 플래그 해제 API
import { convertKorToEngKey, hashPassword } from '../_utils/password.js';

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

function verifySession(request) {
    const cookieHeader = request.headers.get('Cookie') || '';
    const cookies = Object.fromEntries(
        cookieHeader.split(';').map(c => {
            const [k, ...v] = c.trim().split('=');
            return [k, v.join('=')];
        })
    );

    const token = cookies['auth_token'];
    if (!token) return { valid: false, error: '인증 세션이 없습니다. 다시 로그인해 주세요.', status: 401 };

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

export async function onRequestPost(context) {
    const { request, env } = context;

    const auth = verifySession(request);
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
            "SELECT user_id, nickname, role, status, auth_provider, password_hash, is_locked, must_change_password FROM users WHERE user_id = ?"
        ).bind(auth.session.user_id).first();

        if (!user) {
            return jsonResponse({ success: false, error: '존재하지 않는 사용자입니다.' }, 404);
        }

        if (user.status === 'BLOCKED' || user.status === 'LOCKED' || Number(user.is_locked || 0) === 1) {
            return jsonResponse({ success: false, error: '정지 또는 잠금 상태인 계정은 비밀번호를 변경할 수 없습니다.' }, 403);
        }

        if ((user.auth_provider || 'local') === 'google' && String(user.password_hash || '').startsWith('GOOGLE_OAUTH_ONLY:')) {
            return jsonResponse({
                success: false,
                error: 'Google 전용 연동 계정은 자체 비밀번호를 변경할 수 없습니다.'
            }, 400);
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

        // 세션 쿠키 갱신 (must_change_password: false 반영)
        const refreshedPayload = JSON.stringify({
            user_id: user.user_id,
            nickname: user.nickname,
            role: user.role,
            auth_provider: user.auth_provider || 'local',
            must_change_password: false,
            timestamp: Date.now()
        });
        const refreshedToken = btoa(unescape(encodeURIComponent(refreshedPayload)));
        const cookieHeader = `auth_token=${refreshedToken}; Path=/; Max-Age=3600; SameSite=Lax; Secure; HttpOnly`;

        return jsonResponse({
            success: true,
            mustChangePassword: false,
            message: '새 비밀번호로 변경되었습니다. 서비스를 계속 이용해 주세요.'
        }, 200, { 'Set-Cookie': cookieHeader });

    } catch (err) {
        return jsonResponse({ success: false, error: '비밀번호 변경 처리 오류: ' + err.message }, 500);
    }
}
