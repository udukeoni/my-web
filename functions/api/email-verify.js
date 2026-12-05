// functions/api/email-verify.js
// 회원가입 5자리 숫자 이메일 인증번호 발송 및 검증 API (미인증 계정 활성화 포함)
import { getKstDateTimeString, isValidEmail, sendVerificationEmail } from '../_utils/mail.js';

function jsonResponse(body, status = 200) {
    return new Response(JSON.stringify(body), {
        status,
        headers: {
            'Content-Type': 'application/json; charset=UTF-8',
            'Cache-Control': 'no-cache'
        }
    });
}

function generateFiveDigitCode() {
    const arr = new Uint32Array(1);
    crypto.getRandomValues(arr);
    return String(10000 + (arr[0] % 90000));
}

export async function onRequestPost(context) {
    const { request, env } = context;

    try {
        const db = env.DB;
        const body = await request.json().catch(() => ({}));
        const action = String(body.action || '').trim();
        const email = String(body.email || '').trim().toLowerCase();

        if (!email || !isValidEmail(email)) {
            return jsonResponse({
                success: false,
                error: '올바른 이메일 주소를 입력해 주세요.'
            }, 400);
        }

        if (action === 'send') {
            // 이미 인증 완료된 회원 이메일 중복 확인 (미인증 계정은 재발송 허용)
            const dupUser = await db.prepare(
                "SELECT user_id, status, email_verified FROM users WHERE LOWER(email) = ?"
            ).bind(email).first();

            if (dupUser && Number(dupUser.email_verified ?? 1) === 1 && dupUser.status !== 'PENDING') {
                return jsonResponse({
                    success: false,
                    error: '이미 가입된 이메일 주소입니다.'
                }, 409);
            }

            const code = generateFiveDigitCode();
            const createdAt = getKstDateTimeString(0);
            const expiresAt = getKstDateTimeString(10); // KST 10분 유효

            // 메일 발송 먼저 시도 (실패/환경변수 누락 시 DB 오염 방지)
            let mailResult;
            try {
                mailResult = await sendVerificationEmail(env, email, code);
            } catch (mailErr) {
                console.error('[email-verify] 메일 발송 실패:', mailErr);
                return jsonResponse({
                    success: false,
                    error: `인증 메일 발송에 실패했습니다: ${mailErr.message}`
                }, 502);
            }

            if (mailResult.configMissing) {
                console.warn('[email-verify] 메일 환경변수 미설정:', mailResult.error);
                return jsonResponse({
                    success: false,
                    configMissing: true,
                    error: mailResult.error
                }, 503);
            }

            await db.prepare(`
                INSERT INTO email_verifications (email, code, verified, expires_at, created_at)
                VALUES (?, ?, 0, ?, ?)
            `).bind(email, code, expiresAt, createdAt).run();

            const payload = {
                success: true,
                provider: mailResult.provider,
                message: mailResult.delivered
                    ? `[${email}] 주소로 5자리 인증번호를 발송했습니다. (10분 이내 입력)`
                    : `[개발 테스트 모드] 메일 발송 대신 인증번호가 발급되었습니다: ${mailResult.devCode}`
            };
            if (mailResult.devCode) payload.devCode = mailResult.devCode;

            return jsonResponse(payload, 200);
        }

        if (action === 'verify') {
            const code = String(body.code || '').trim();
            if (!/^\d{5}$/.test(code)) {
                return jsonResponse({
                    success: false,
                    error: '인증번호는 5자리 숫자로 입력해 주세요.'
                }, 400);
            }

            const latest = await db.prepare(`
                SELECT verify_id, code, expires_at, verified
                FROM email_verifications
                WHERE LOWER(email) = ?
                ORDER BY verify_id DESC
                LIMIT 1
            `).bind(email).first();

            if (!latest) {
                return jsonResponse({
                    success: false,
                    error: '발급된 인증번호가 없습니다. [이메일 인증] 버튼을 먼저 눌러주세요.'
                }, 400);
            }

            const nowKst = getKstDateTimeString(0);
            if (nowKst > latest.expires_at) {
                return jsonResponse({
                    success: false,
                    error: '인증번호 유효시간(10분)이 만료되었습니다. 다시 발송해 주세요.'
                }, 400);
            }

            if (latest.code !== code) {
                return jsonResponse({
                    success: false,
                    error: '인증번호가 일치하지 않습니다.'
                }, 400);
            }

            // 인증 기록 완료 + 미인증 대기(PENDING / email_verified=0) 계정이 있으면 함께 활성화
            const pendingUser = await db.prepare(
                "SELECT user_id FROM users WHERE LOWER(email) = ? AND (email_verified = 0 OR status = 'PENDING')"
            ).bind(email).first();

            const stmts = [
                db.prepare("UPDATE email_verifications SET verified = 1 WHERE verify_id = ?").bind(latest.verify_id)
            ];
            if (pendingUser) {
                stmts.push(
                    db.prepare(`
                        UPDATE users
                        SET email_verified = 1,
                            status = CASE WHEN status = 'PENDING' THEN 'ACTIVE' ELSE status END
                        WHERE user_id = ?
                    `).bind(pendingUser.user_id)
                );
            }
            await db.batch(stmts);

            return jsonResponse({
                success: true,
                activatedAccount: Boolean(pendingUser),
                message: pendingUser
                    ? '이메일 인증이 완료되어 계정이 활성화되었습니다. 이제 로그인할 수 있습니다.'
                    : '이메일 인증이 완료되었습니다.'
            }, 200);
        }

        return jsonResponse({
            success: false,
            error: '지원하지 않는 요청(action)입니다.'
        }, 400);

    } catch (err) {
        return jsonResponse({
            success: false,
            error: '이메일 인증 처리 오류: ' + err.message
        }, 500);
    }
}
