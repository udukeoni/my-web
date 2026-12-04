// functions/api/auth/google.js
// Google Identity Services (GSI) ID 토큰 검증, 기존 회원(관리자 포함) 연동 및 신규 Google 회원 자동 가입 엔드포인트

function getKstDateTimeString() {
    const now = new Date();
    const kst = new Date(now.getTime() + (9 * 60 * 60 * 1000));
    const pad = (n) => String(n).padStart(2, '0');
    return `${kst.getUTCFullYear()}-${pad(kst.getUTCMonth() + 1)}-${pad(kst.getUTCDate())} ${pad(kst.getUTCHours())}:${pad(kst.getUTCMinutes())}:${pad(kst.getUTCSeconds())}`;
}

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

// 신규 Google 회원용 영문/숫자 user_id(4~16자) 자동 생성
async function generateUniqueUserId(db, email) {
    const localPart = String(email.split('@')[0] || '')
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '');

    let base = localPart.slice(0, 12);
    if (base.length < 4) {
        base = (`ant${base}`).slice(0, 12);
        while (base.length < 4) base += '0';
    }

    // 1차: 기본 후보 중복 확인
    const firstCheck = await db.prepare("SELECT user_id FROM users WHERE user_id = ?").bind(base).first();
    if (!firstCheck) return base;

    // 2차: 숫자 접미사 부여하여 충돌 해소
    const prefix = base.slice(0, 11);
    for (let i = 0; i < 10; i++) {
        const rand = new Uint32Array(1);
        crypto.getRandomValues(rand);
        const suffix = String(1000 + (rand[0] % 9000));
        const candidate = `${prefix}${suffix}`;
        const exists = await db.prepare("SELECT user_id FROM users WHERE user_id = ?").bind(candidate).first();
        if (!exists) return candidate;
    }

    return `gant${Date.now().toString(36).slice(-8)}`;
}

// 1. 프론트엔드용 Google Client ID 설정 조회 (GET /api/auth/google)
export async function onRequestGet(context) {
    const clientId = String(context.env.GOOGLE_CLIENT_ID || '').trim();
    return jsonResponse({
        configured: Boolean(clientId),
        clientId
    });
}

// 2. Google ID 토큰 검증, 기존 회원(관리자/일반) 연동 및 신규 가입·세션 발급 (POST /api/auth/google)
export async function onRequestPost(context) {
    const { request, env } = context;
    const clientIP = request.headers.get('CF-Connecting-IP') || request.headers.get('x-real-ip') || '127.0.0.1';
    const rawUserAgent = request.headers.get('User-Agent') || 'Unknown';
    const userAgent = `[Google OAuth] ${rawUserAgent}`;
    const kstTime = getKstDateTimeString();

    try {
        const db = env.DB;
        const body = await request.json().catch(() => ({}));
        const credential = String(body.credential || '').trim();

        if (!credential) {
            return jsonResponse({
                success: false,
                error: 'Google 인증 토큰(credential)이 누락되었습니다.'
            }, 400);
        }

        // 1) Google tokeninfo API로 ID 토큰 검증
        const verifyUrl = `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`;
        const verifyRes = await fetch(verifyUrl);
        if (!verifyRes.ok) {
            return jsonResponse({
                success: false,
                error: '유효하지 않거나 만료된 Google 로그인 토큰입니다. 다시 시도해 주세요.'
            }, 401);
        }

        const tokenInfo = await verifyRes.json();
        const googleSub = String(tokenInfo.sub || '').trim();
        const googleEmail = String(tokenInfo.email || '').trim().toLowerCase();
        const googleName = String(tokenInfo.name || tokenInfo.given_name || '').trim();
        const isEmailVerified = tokenInfo.email_verified === true || tokenInfo.email_verified === 'true';

        if (!googleSub || !googleEmail) {
            return jsonResponse({
                success: false,
                error: 'Google 계정 정보(이메일/고유 ID)를 확인할 수 없습니다.'
            }, 401);
        }

        if (!isEmailVerified) {
            return jsonResponse({
                success: false,
                error: '이메일 인증이 완료되지 않은 Google 계정입니다.'
            }, 401);
        }

        // 환경변수 GOOGLE_CLIENT_ID가 설정된 경우 aud(대상 클라이언트 ID) 일치 여부 검증
        const expectedClientId = String(env.GOOGLE_CLIENT_ID || '').trim();
        if (expectedClientId && tokenInfo.aud !== expectedClientId) {
            return jsonResponse({
                success: false,
                error: '허용되지 않은 Google OAuth 클라이언트 토큰입니다.'
            }, 401);
        }

        // 토큰 만료 시간(exp) 검증
        if (tokenInfo.exp && Number(tokenInfo.exp) * 1000 <= Date.now()) {
            return jsonResponse({
                success: false,
                error: '만료된 Google 로그인 토큰입니다. 다시 로그인해 주세요.'
            }, 401);
        }

        // 2) D1 users 테이블에서 google_id 또는 등록 이메일로 기존 회원 조회 (관리자 포함)
        let user = await db.prepare(
            "SELECT * FROM users WHERE google_id = ?"
        ).bind(googleSub).first();

        if (!user) {
            user = await db.prepare(
                "SELECT * FROM users WHERE LOWER(email) = ?"
            ).bind(googleEmail).first();
        }

        let isNewUser = false;

        if (!user) {
            // 3) 미등록 Google 계정 -> 신규 일반 회원(role = 'USER', auth_provider = 'google') 자동 생성
            const newUserId = await generateUniqueUserId(db, googleEmail);
            const newNickname = googleName ? googleName.slice(0, 20) : `개미_${newUserId.slice(0, 4)}`;
            const placeholderHash = `GOOGLE_OAUTH_ONLY:${crypto.randomUUID()}`;

            await db.prepare(`
                INSERT INTO users (user_id, password_hash, nickname, email, google_id, auth_provider, role, status, failed_attempts, created_at)
                VALUES (?, ?, ?, ?, ?, 'google', 'USER', 'ACTIVE', 0, ?)
            `).bind(newUserId, placeholderHash, newNickname, googleEmail, googleSub, kstTime).run();

            user = await db.prepare("SELECT * FROM users WHERE user_id = ?").bind(newUserId).first();
            isNewUser = true;
        } else {
            // 4) 기존 회원 상태(BLOCKED / LOCKED) 검증
            if (user.status === 'BLOCKED') {
                try {
                    await db.prepare(`
                        INSERT INTO login_logs (user_id, ip_address, user_agent, login_status, attempt_time)
                        VALUES (?, ?, ?, 'FAIL', ?)
                    `).bind(user.user_id, clientIP, userAgent, kstTime).run();
                } catch (logErr) {
                    console.error('정지 계정 구글 로그인 로그 예외:', logErr);
                }

                return jsonResponse({
                    success: false,
                    error: '관리자에 의해 이용이 정지(차단)된 계정입니다. 관리자에게 문의하세요.'
                }, 403);
            }

            if (user.status === 'LOCKED') {
                try {
                    await db.prepare(`
                        INSERT INTO login_logs (user_id, ip_address, user_agent, login_status, attempt_time)
                        VALUES (?, ?, ?, 'FAIL', ?)
                    `).bind(user.user_id, clientIP, userAgent, kstTime).run();
                } catch (logErr) {
                    console.error('잠금 계정 구글 로그인 로그 예외:', logErr);
                }

                return jsonResponse({
                    success: false,
                    error: '계정이 잠겨 있습니다. 관리자에게 문의하세요.'
                }, 403);
            }

            // 5) 이미 다른 google_id가 연동되어 있는 경우 충돌 차단
            if (user.google_id && user.google_id !== googleSub) {
                try {
                    await db.prepare(`
                        INSERT INTO login_logs (user_id, ip_address, user_agent, login_status, attempt_time)
                        VALUES (?, ?, ?, 'FAIL', ?)
                    `).bind(user.user_id, clientIP, userAgent, kstTime).run();
                } catch (logErr) {
                    console.error('구글 ID 불일치 로그 예외:', logErr);
                }

                return jsonResponse({
                    success: false,
                    error: '이미 다른 Google 계정에 연동된 회원입니다. 관리자에게 문의하세요.'
                }, 403);
            }

            // 6) 기존 회원(관리자 antmaster84 및 일반 회원 workerant01 등) google_id 및 auth_provider = 'google' 갱신
            await db.prepare(`
                UPDATE users
                SET google_id = ?, auth_provider = 'google', failed_attempts = 0
                WHERE user_id = ?
            `).bind(googleSub, user.user_id).run();
        }

        // 7) 감사 로그 기록 ([Google OAuth] SUCCESS)
        try {
            await db.prepare(`
                INSERT INTO login_logs (user_id, ip_address, user_agent, login_status, attempt_time)
                VALUES (?, ?, ?, 'SUCCESS', ?)
            `).bind(user.user_id, clientIP, userAgent, kstTime).run();
        } catch (logErr) {
            console.error('구글 로그인 성공 로그 기록 예외:', logErr);
        }

        // 8) 기존 로그인(/api/auth)과 동일한 세션 쿠키 발급 (role: ADMIN / USER 그대로 유지)
        const sessionPayload = JSON.stringify({
            user_id: user.user_id,
            nickname: user.nickname,
            role: user.role,
            auth_provider: 'google',
            timestamp: Date.now()
        });
        const sessionToken = btoa(unescape(encodeURIComponent(sessionPayload)));
        const cookieHeader = `auth_token=${sessionToken}; Path=/; Max-Age=3600; SameSite=Lax; Secure; HttpOnly`;

        return jsonResponse({
            success: true,
            isNewUser,
            user: {
                user_id: user.user_id,
                nickname: user.nickname,
                role: user.role,
                email: user.email,
                auth_provider: 'google'
            }
        }, 200, { 'Set-Cookie': cookieHeader });

    } catch (err) {
        return jsonResponse({
            success: false,
            error: 'Google 로그인 처리 중 오류가 발생했습니다: ' + err.message
        }, 500);
    }
}
