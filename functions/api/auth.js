// functions/api/auth.js
// 세션 상태 확인(GET) 및 로그아웃(DELETE) 엔드포인트
// 모든 로그인 인증은 Google OAuth(/api/auth/google)로 통합되어 로컬 ID/PW POST 로그인은 비활성화됨

// 1. 로컬 ID/PW 로그인 비활성화 (POST)
export async function onRequestPost() {
    return new Response(JSON.stringify({
        success: false,
        deprecated: true,
        error: '아이디/비밀번호 로그인은 종료되었습니다. Google 계정으로 로그인해 주세요.'
    }), {
        status: 410,
        headers: { 'Content-Type': 'application/json; charset=UTF-8' }
    });
}

// 2. 현재 로그인 상태 및 내 정보 확인 (GET)
export async function onRequestGet(context) {
    const { request, env } = context;
    const cookieHeader = request.headers.get('Cookie') || '';

    const cookies = Object.fromEntries(
        cookieHeader.split(';').map(c => {
            const [k, ...v] = c.trim().split('=');
            return [k, v.join('=')];
        })
    );

    const token = cookies['auth_token'];
    if (!token) {
        return new Response(JSON.stringify({ loggedIn: false }), {
            headers: { 'Content-Type': 'application/json; charset=UTF-8' }
        });
    }

    try {
        const decoded = decodeURIComponent(escape(atob(token)));
        const session = JSON.parse(decoded);

        // 실시간 계정 정지 여부 확인
        let authProvider = session.auth_provider || 'google';
        if (session && session.user_id) {
            const db = env.DB;
            const currentUser = await db.prepare("SELECT status, auth_provider FROM users WHERE user_id = ?").bind(session.user_id).first();
            if (currentUser && (currentUser.status === 'BLOCKED' || currentUser.status === 'LOCKED')) {
                const expireCookie = 'auth_token=; Path=/; Max-Age=0; SameSite=Lax; Secure; HttpOnly';
                const errMsg = currentUser.status === 'LOCKED' ? '계정이 잠겼습니다.' : '계정이 정지되었습니다.';
                return new Response(JSON.stringify({ loggedIn: false, error: errMsg }), {
                    headers: {
                        'Content-Type': 'application/json; charset=UTF-8',
                        'Set-Cookie': expireCookie
                    }
                });
            }
            if (currentUser && currentUser.auth_provider) {
                authProvider = currentUser.auth_provider;
            }
        }

        return new Response(JSON.stringify({
            loggedIn: true,
            user: {
                user_id: session.user_id,
                nickname: session.nickname,
                role: session.role,
                auth_provider: authProvider
            }
        }), {
            headers: { 'Content-Type': 'application/json; charset=UTF-8' }
        });
    } catch (_) {
        return new Response(JSON.stringify({ loggedIn: false }), {
            headers: { 'Content-Type': 'application/json; charset=UTF-8' }
        });
    }
}

// 3. 로그아웃 처리 (DELETE) - 쿠키를 즉시 만료시켜 삭제
export async function onRequestDelete() {
    const expireCookie = 'auth_token=; Path=/; Max-Age=0; SameSite=Lax; Secure; HttpOnly';
    return new Response(JSON.stringify({ success: true, message: '로그아웃 되었습니다.' }), {
        headers: {
            'Content-Type': 'application/json; charset=UTF-8',
            'Set-Cookie': expireCookie
        }
    });
}
