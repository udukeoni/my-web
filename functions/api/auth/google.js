// functions/api/auth/google.js
// Google Identity Services (GSI) ID 토큰 검증 및 세션 발급 엔드포인트
// 정책: 사전 등록된 테스트 2계정(antmaster84 관리자, workerant01 일반유저)만 Google OAuth 허용
import { getKstDateTimeString } from '../../_utils/mail.js';

const ALLOWED_GOOGLE_TEST_USERS = new Set(['antmaster84', 'workerant01']);
const DEFAULT_ALLOWED_GOOGLE_EMAILS = new Set([
    'silencewood@gmail.com',
    'tgyh20150320@gmail.com'
]);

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

function getAllowedGoogleEmails(env) {
    const raw = String(env.GOOGLE_ALLOWED_EMAILS || '').trim();
    if (!raw) return DEFAULT_ALLOWED_GOOGLE_EMAILS;
    const list = raw
        .split(',')
        .map(v => v.trim().toLowerCase())
        .filter(Boolean);
    return list.length > 0 ? new Set(list) : DEFAULT_ALLOWED_GOOGLE_EMAILS;
}

async function insertGoogleLoginLog(db, userId, clientIP, userAgent, status, kstTime) {
    try {
        await db.prepare(`
            INSERT INTO login_logs (user_id, ip_address, user_agent, login_status, attempt_time)
            VALUES (?, ?, ?, ?, ?)
        `).bind(userId, clientIP, userAgent, status, kstTime).run();
    } catch (logErr) {
        console.error('구글 로그인 감사 로그 예외:', logErr);
    }
}

// 1. 프론트엔드용 Google Client ID 설정 조회 (GET /api/auth/google)
export async function onRequestGet(context) {
    const clientId = String(context.env.GOOGLE_CLIENT_ID || '').trim();
    return jsonResponse({
        configured: Boolean(clientId),
        clientId,
        restrictedToTestAccounts: true
    });
}

// 2. Google ID 토큰 검증 및 허용된 테스트 2계정(antmaster84, workerant01) 연동·세션 발급 (POST /api/auth/google)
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

        // 2) 테스트 2계정 한정 허용 정책 검증 (이메일 1차 체크)
        const allowedEmails = getAllowedGoogleEmails(env);
        if (!allowedEmails.has(googleEmail)) {
            await insertGoogleLoginLog(db, googleEmail, clientIP, userAgent, 'FAIL', kstTime);
            return jsonResponse({
                success: false,
                error: 'Google 로그인은 사전 등록된 테스트 계정(antmaster84, workerant01)만 이용할 수 있습니다. 일반 아이디/비밀번호 회원가입 및 로그인을 이용해 주세요.'
            }, 403);
        }

        // 3) D1 users 테이블에서 기존 등록 회원 조회 (신규 자동 가입 차단)
        let user = await db.prepare(
            "SELECT * FROM users WHERE google_id = ?"
        ).bind(googleSub).first();

        if (!user) {
            user = await db.prepare(
                "SELECT * FROM users WHERE LOWER(email) = ?"
            ).bind(googleEmail).first();
        }

        if (!user || !ALLOWED_GOOGLE_TEST_USERS.has(user.user_id)) {
            await insertGoogleLoginLog(db, user ? user.user_id : googleEmail, clientIP, userAgent, 'FAIL', kstTime);
            return jsonResponse({
                success: false,
                error: 'Google 로그인은 사전 등록된 테스트 계정(antmaster84, workerant01)만 허용됩니다. 일반 회원가입을 이용해 주세요.'
            }, 403);
        }

        // 4) 기존 회원 상태(BLOCKED / LOCKED) 검증
        if (user.status === 'BLOCKED') {
            await insertGoogleLoginLog(db, user.user_id, clientIP, userAgent, 'FAIL', kstTime);
            return jsonResponse({
                success: false,
                error: '관리자에 의해 이용이 정지(차단)된 계정입니다. 관리자에게 문의하세요.'
            }, 403);
        }

        if (user.status === 'LOCKED' || Number(user.is_locked || 0) === 1) {
            await insertGoogleLoginLog(db, user.user_id, clientIP, userAgent, 'FAIL', kstTime);
            return jsonResponse({
                success: false,
                error: '계정이 잠겨 있습니다. 관리자에게 문의하세요.'
            }, 403);
        }

        // 5) 이미 다른 google_id가 연동되어 있는 경우 충돌 차단
        if (user.google_id && user.google_id !== googleSub) {
            await insertGoogleLoginLog(db, user.user_id, clientIP, userAgent, 'FAIL', kstTime);
            return jsonResponse({
                success: false,
                error: '이미 다른 Google 계정에 연동된 회원입니다. 관리자에게 문의하세요.'
            }, 403);
        }

        // 6) 허용된 테스트 계정(antmaster84 / workerant01) google_id 연동 및 실패 카운트 초기화
        await db.prepare(`
            UPDATE users
            SET google_id = ?, auth_provider = 'google', email_verified = 1, failed_attempts = 0, is_locked = 0, locked_at = NULL
            WHERE user_id = ?
        `).bind(googleSub, user.user_id).run();

        // 7) 감사 로그 기록 ([Google OAuth] SUCCESS)
        await insertGoogleLoginLog(db, user.user_id, clientIP, userAgent, 'SUCCESS', kstTime);

        // 8) 기존 로그인(/api/auth)과 동일한 세션 쿠키 발급 (role: ADMIN / USER 및 데이터 격리 그대로 유지)
        const sessionPayload = JSON.stringify({
            user_id: user.user_id,
            nickname: user.nickname,
            role: user.role,
            auth_provider: 'google',
            must_change_password: false,
            timestamp: Date.now()
        });
        const sessionToken = btoa(unescape(encodeURIComponent(sessionPayload)));
        const cookieHeader = `auth_token=${sessionToken}; Path=/; Max-Age=3600; SameSite=Lax; Secure; HttpOnly`;

        return jsonResponse({
            success: true,
            isNewUser: false,
            mustChangePassword: false,
            user: {
                user_id: user.user_id,
                nickname: user.nickname,
                role: user.role,
                email: user.email,
                auth_provider: 'google',
                must_change_password: false
            }
        }, 200, { 'Set-Cookie': cookieHeader });

    } catch (err) {
        return jsonResponse({
            success: false,
            error: 'Google 로그인 처리 중 오류가 발생했습니다: ' + err.message
        }, 500);
    }
}
