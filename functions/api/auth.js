// functions/api/auth.js
// ID/PW 로그인(POST), 세션 상태 확인(GET), 로그아웃(DELETE) 엔드포인트
// - 비밀번호 3회 실패 후 4회차 로그인 시도에서 계정 잠금(is_locked=1, status='LOCKED', locked_at KST) 및 관리자 잠금해제 요청 쪽지 자동 생성
// - 이메일 미인증(email_verified=0 / status='PENDING') 계정 로그인 차단
// - 임시 비밀번호 로그인 시 must_change_password 플래그 반환
import { convertKorToEngKey, hashPassword } from '../_utils/password.js';
import { getKstDateTimeString } from '../_utils/mail.js';
import { ensureBlockedIpsTable, getIpBlockExpiresAtKst, purgeExpiredBlockedIps } from '../_utils/ip-blocks.js';
import { isAdminAccount, issueTrustedDeviceCookie } from '../_utils/trusted-devices.js';

function jsonResponse(body, status = 200, extraHeaders = {}) {
    const headers = new Headers({
        'Content-Type': 'application/json; charset=UTF-8',
        'Cache-Control': 'no-cache'
    });
    if (extraHeaders instanceof Headers) {
        extraHeaders.forEach((value, key) => headers.append(key, value));
    } else {
        for (const [key, value] of Object.entries(extraHeaders || {})) {
            if (Array.isArray(value)) {
                value.forEach(v => headers.append(key, v));
            } else if (value !== undefined && value !== null) {
                headers.set(key, value);
            }
        }
    }
    return new Response(JSON.stringify(body), { status, headers });
}

async function autoBlockIpIfNeeded(db, clientIP, userId, kstTime) {
    if (!clientIP || clientIP === '-' || clientIP.length > 64) {
        return;
    }

    try {
        const fiveMinutesAgo = getKstDateTimeString(-5);
        const failStats = await db.prepare(`
            SELECT COUNT(*) AS fail_count
            FROM login_logs
            WHERE ip_address = ?
              AND login_status = 'FAIL'
              AND attempt_time >= ?
        `).bind(clientIP, fiveMinutesAgo).first();

        if (Number(failStats?.fail_count || 0) < 5) {
            return;
        }

        await ensureBlockedIpsTable(db);
        await purgeExpiredBlockedIps(db);

        const existing = await db.prepare(
            'SELECT block_id FROM blocked_ips WHERE ip_address = ? LIMIT 1'
        ).bind(clientIP).first();

        if (!existing) {
            const expiresAt = getIpBlockExpiresAtKst();
            await db.prepare(`
                INSERT OR IGNORE INTO blocked_ips (ip_address, user_id, attempt_time, reason, blocked_by, blocked_at, is_permanent, expires_at)
                VALUES (?, ?, ?, ?, ?, ?, 0, ?)
            `).bind(
                clientIP,
                userId || null,
                kstTime,
                '5분 내 로그인 5회 이상 실패로 자동 차단',
                'SYSTEM_AUTO',
                kstTime,
                expiresAt
            ).run();
        }
    } catch (blockErr) {
        console.error('자동 IP 차단 등록 예외:', blockErr);
    }
}

async function insertLoginLog(db, userId, clientIP, userAgent, status, kstTime, options = {}) {
    try {
        await db.prepare(`
            INSERT INTO login_logs (user_id, ip_address, user_agent, login_status, attempt_time)
            VALUES (?, ?, ?, ?, ?)
        `).bind(userId, clientIP, userAgent, status, kstTime).run();

        if (status === 'FAIL' && !options.skipAutoBlock) {
            await autoBlockIpIfNeeded(db, clientIP, userId, kstTime);
        }
    } catch (logErr) {
        console.error('로그인 감사 로그 기록 예외:', logErr);
    }
}

async function ensureUnlockRequestMessage(db, userId, kstTime) {
    try {
        const pending = await db.prepare(`
            SELECT msg_id
            FROM admin_messages
            WHERE user_id = ? AND msg_type = 'UNLOCK_REQUEST' AND is_resolved = 0
            ORDER BY msg_id DESC
            LIMIT 1
        `).bind(userId).first();

        if (pending) {
            return { created: false, msg_id: pending.msg_id };
        }

        const title = '계정 잠금 해제 및 임시 비밀번호 요청';
        const content = `[${userId}] 회원이 비밀번호 3회 오류 후 4회차 시도로 계정이 자동 잠금되었습니다. (${kstTime} KST) 잠금 해제 및 임시 비밀번호 메일 발송을 확인해 주세요.`;

        await db.prepare(`
            INSERT INTO admin_messages (user_id, msg_type, title, content, is_read, is_resolved, created_at)
            VALUES (?, 'UNLOCK_REQUEST', ?, ?, 0, 0, ?)
        `).bind(userId, title, content, kstTime).run();

        return { created: true };
    } catch (msgErr) {
        console.error('자동 잠금해제 요청 쪽지 생성 예외:', msgErr);
        return { created: false, error: msgErr.message };
    }
}

// 1. ID/PW 로그인 처리 (POST /api/auth)
export async function onRequestPost(context) {
    const { request, env } = context;
    const clientIP = request.headers.get('CF-Connecting-IP') || request.headers.get('x-real-ip') || '127.0.0.1';
    const userAgent = request.headers.get('User-Agent') || 'Unknown';
    const kstTime = getKstDateTimeString();

    try {
        const db = env.DB;
        const body = await request.json().catch(() => ({}));
        const rawIdentifier = String(body.user_id || body.email || '').trim();
        const password = body.password;

        // 0) 차단된 IP 확인 (만료된 12시간 차단은 자동 삭제 후 통과, 영구차단/미만료 차단은 차단 유지)
        try {
            await ensureBlockedIpsTable(db);
            await purgeExpiredBlockedIps(db);
            const blockedIp = await db.prepare(
                "SELECT block_id, ip_address FROM blocked_ips WHERE ip_address = ? LIMIT 1"
            ).bind(clientIP).first();

            if (blockedIp) {
                return jsonResponse({
                    success: false,
                    locked: false,
                    error: '아이디 또는 비밀번호가 일치하지 않습니다.'
                }, 401);
            }
        } catch (ipCheckErr) {
            console.error('IP 차단 조회 예외:', ipCheckErr);
        }

        const isEmailInput = rawIdentifier.includes('@');
        const idRegex = /^[a-zA-Z0-9]{4,16}$/;
        if (!rawIdentifier || (!isEmailInput && !idRegex.test(rawIdentifier))) {
            return jsonResponse({
                success: false,
                error: '아이디(영문/숫자 4~16자리)를 올바르게 입력해 주세요.'
            }, 400);
        }

        const normalizedPassword = convertKorToEngKey(password);
        if (!normalizedPassword) {
            return jsonResponse({
                success: false,
                error: '비밀번호를 입력해 주세요.'
            }, 400);
        }

        const hashedInputPw = await hashPassword(normalizedPassword);

        // 1) DB에서 사용자 조회 (아이디 또는 이메일)
        const user = isEmailInput
            ? await db.prepare("SELECT * FROM users WHERE LOWER(email) = ?").bind(rawIdentifier.toLowerCase()).first()
            : await db.prepare("SELECT * FROM users WHERE user_id = ?").bind(rawIdentifier).first();

        if (!user) {
            await insertLoginLog(db, rawIdentifier, clientIP, userAgent, 'FAIL', kstTime);
            return jsonResponse({
                success: false,
                locked: false,
                error: '아이디 또는 비밀번호가 일치하지 않습니다.'
            }, 401);
        }

        const targetUserId = user.user_id;

        // 1-1) NPC 계정은 일반 로그인 및 OAuth 로그인 원천 차단
        if (String(user.role || '').toUpperCase() === 'NPC' || String(user.auth_provider || '').toLowerCase() === 'npc') {
            await insertLoginLog(db, targetUserId, clientIP, userAgent, 'FAIL', kstTime);
            return jsonResponse({
                success: false,
                locked: false,
                error: 'NPC 계정은 일반 로그인 및 OAuth 로그인이 차단되어 있습니다.'
            }, 403);
        }

        // 2) 관리자 정지(BLOCKED) 상태 차단
        if (user.status === 'BLOCKED') {
            await insertLoginLog(db, targetUserId, clientIP, userAgent, 'FAIL', kstTime);
            return jsonResponse({
                success: false,
                locked: false,
                error: '관리자에 의해 이용이 정지(차단)된 계정입니다. 관리자에게 문의하세요.'
            }, 403);
        }

        // 3) 이메일 미인증(PENDING / email_verified = 0) 계정 로그인 차단
        if (user.status === 'PENDING' || Number(user.email_verified ?? 1) === 0) {
            await insertLoginLog(db, targetUserId, clientIP, userAgent, 'FAIL', kstTime);
            return jsonResponse({
                success: false,
                locked: false,
                emailUnverified: true,
                email: user.email || '',
                error: '이메일 인증이 완료되지 않은 계정입니다. 이메일 인증을 완료한 후 로그인해 주세요.'
            }, 403);
        }

        // 4) 이미 잠긴(LOCKED / is_locked = 1) 상태 차단
        if (user.status === 'LOCKED' || Number(user.is_locked || 0) === 1) {
            await insertLoginLog(db, targetUserId, clientIP, userAgent, 'FAIL', kstTime);
            await ensureUnlockRequestMessage(db, targetUserId, kstTime);
            return jsonResponse({
                success: false,
                locked: true,
                unlockRequestSent: true,
                error: '계정이 잠겼습니다. 관리자에게 잠금해제 요청 쪽지가 전달되었으며, 관리자의 잠금해제 메일 발송 후 임시 비밀번호로 로그인해 주세요.'
            }, 403);
        }

        // 5) 비밀번호 검증 및 3회 오류 후 4회차 잠금 처리
        const currentFailCount = Number(user.failed_attempts || 0);
        if (user.password_hash !== hashedInputPw) {
            const nextFailCount = currentFailCount + 1;
            const shouldLock = nextFailCount >= 4;

            await insertLoginLog(db, targetUserId, clientIP, userAgent, 'FAIL', kstTime);

            if (shouldLock) {
                await db.prepare(`
                    UPDATE users
                    SET failed_attempts = ?, status = 'LOCKED', is_locked = 1, locked_at = ?
                    WHERE user_id = ?
                `).bind(nextFailCount, kstTime, targetUserId).run();

                await ensureUnlockRequestMessage(db, targetUserId, kstTime);

                return jsonResponse({
                    success: false,
                    locked: true,
                    unlockRequestSent: true,
                    failedAttempts: nextFailCount,
                    error: '비밀번호 3회 오류 후 4회차 시도로 계정이 잠겼습니다. 관리자에게 잠금해제 요청 쪽지가 자동 발송되었습니다.'
                }, 403);
            }

            await db.prepare(
                "UPDATE users SET failed_attempts = ? WHERE user_id = ?"
            ).bind(nextFailCount, targetUserId).run();

            return jsonResponse({
                success: false,
                locked: false,
                failedAttempts: nextFailCount,
                error: `아이디 또는 비밀번호가 일치하지 않습니다. (${nextFailCount}/3회 실패, 4회차 실패 시 계정 잠금)`
            }, 401);
        }

        // 6) 로그인 성공 -> 실패 횟수 및 잠금 상태 초기화 + 감사 로그 기록
        if (currentFailCount > 0 || Number(user.is_locked || 0) !== 0 || user.locked_at) {
            await db.prepare(`
                UPDATE users
                SET failed_attempts = 0, is_locked = 0, locked_at = NULL
                WHERE user_id = ?
            `).bind(targetUserId).run();
        }
        await insertLoginLog(db, targetUserId, clientIP, userAgent, 'SUCCESS', kstTime);

        const mustChangePassword = Number(user.must_change_password || 0) === 1;

        // 7) 보안 세션 쿠키 발급 (기존 규격 유지: 1시간, HttpOnly, Secure, SameSite=Lax)
        const sessionPayload = JSON.stringify({
            user_id: user.user_id,
            nickname: user.nickname,
            role: user.role,
            must_change_password: mustChangePassword,
            timestamp: Date.now()
        });
        const sessionToken = btoa(unescape(encodeURIComponent(sessionPayload)));
        const cookieHeaders = [
            `auth_token=${sessionToken}; Path=/; Max-Age=3600; SameSite=Lax; Secure; HttpOnly`
        ];

        // 관리자 로그인 성공 시 LTE 등 유동 IP에서도 포트폴리오 아이콘을 볼 수 있도록 신뢰 기기 쿠키(90일) 발급
        if (isAdminAccount(user)) {
            try {
                const trustedCookie = await issueTrustedDeviceCookie(db, user.user_id, clientIP, userAgent, kstTime);
                if (trustedCookie) {
                    cookieHeaders.push(trustedCookie);
                }
            } catch (_) {}
        }

        return jsonResponse({
            success: true,
            mustChangePassword,
            user: {
                user_id: user.user_id,
                nickname: user.nickname,
                role: user.role,
                must_change_password: mustChangePassword
            }
        }, 200, { 'Set-Cookie': cookieHeaders });

    } catch (err) {
        return jsonResponse({ success: false, error: err.message }, 500);
    }
}

// 2. 현재 로그인 상태 및 내 정보 확인 (GET /api/auth)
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
        return jsonResponse({ loggedIn: false }, 200);
    }

    try {
        const decoded = decodeURIComponent(escape(atob(token)));
        const session = JSON.parse(decoded);

        let mustChangePassword = Boolean(session.must_change_password);
        let nickname = session.nickname;
        let role = session.role;

        if (session && session.user_id) {
            const db = env.DB;
            const currentUser = await db.prepare(`
                SELECT nickname, role, status, email_verified, is_locked, must_change_password
                FROM users
                WHERE user_id = ?
            `).bind(session.user_id).first();

            if (!currentUser) {
                const expireCookie = 'auth_token=; Path=/; Max-Age=0; SameSite=Lax; Secure; HttpOnly';
                return jsonResponse({ loggedIn: false, error: '유효하지 않은 사용자입니다.' }, 200, { 'Set-Cookie': expireCookie });
            }

            if (String(currentUser.role || '').toUpperCase() === 'NPC') {
                const expireCookie = 'auth_token=; Path=/; Max-Age=0; SameSite=Lax; Secure; HttpOnly';
                return jsonResponse({ loggedIn: false, error: 'NPC 계정은 로그인할 수 없습니다.' }, 200, { 'Set-Cookie': expireCookie });
            }

            if (
                currentUser.status === 'BLOCKED' ||
                currentUser.status === 'LOCKED' ||
                Number(currentUser.is_locked || 0) === 1 ||
                currentUser.status === 'PENDING' ||
                Number(currentUser.email_verified ?? 1) === 0
            ) {
                const expireCookie = 'auth_token=; Path=/; Max-Age=0; SameSite=Lax; Secure; HttpOnly';
                let errMsg = '접근이 제한된 계정입니다.';
                if (currentUser.status === 'LOCKED' || Number(currentUser.is_locked || 0) === 1) {
                    errMsg = '계정이 잠겼습니다.';
                } else if (currentUser.status === 'BLOCKED') {
                    errMsg = '계정이 정지되었습니다.';
                } else {
                    errMsg = '이메일 인증이 완료되지 않은 계정입니다.';
                }
                return jsonResponse({ loggedIn: false, error: errMsg }, 200, { 'Set-Cookie': expireCookie });
            }

            if (currentUser.nickname) nickname = currentUser.nickname;
            if (currentUser.role) role = currentUser.role;
            mustChangePassword = Number(currentUser.must_change_password || 0) === 1;
        }

        return jsonResponse({
            loggedIn: true,
            user: {
                user_id: session.user_id,
                nickname,
                role,
                must_change_password: mustChangePassword
            }
        }, 200);
    } catch (_) {
        return jsonResponse({ loggedIn: false }, 200);
    }
}

// 3. 로그아웃 처리 (DELETE /api/auth) - 접속자 존재(presence) 제거 후 쿠키를 즉시 만료시켜 삭제
export async function onRequestDelete(context) {
    try {
        const request = context?.request;
        const db = context?.env?.DB;
        if (request && db) {
            const cookieHeader = request.headers.get('Cookie') || '';
            const cookies = Object.fromEntries(
                cookieHeader.split(';').map(c => {
                    const [k, ...v] = c.trim().split('=');
                    return [k, v.join('=')];
                })
            );
            const token = cookies['auth_token'];
            if (token) {
                const decoded = decodeURIComponent(escape(atob(token)));
                const session = JSON.parse(decoded);
                const userId = String(session?.user_id || '').trim();
                if (userId) {
                    await db.prepare('DELETE FROM legend_ant_presence WHERE user_id = ?')
                        .bind(userId)
                        .run();
                }
            }
        }
    } catch (_) {}

    const expireCookie = 'auth_token=; Path=/; Max-Age=0; SameSite=Lax; Secure; HttpOnly';
    return jsonResponse({ success: true, message: '로그아웃 되었습니다.' }, 200, { 'Set-Cookie': expireCookie });
}
