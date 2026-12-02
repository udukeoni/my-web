// functions/api/email-verify.js
// 회원가입 5자리 숫자 이메일 인증 발송 및 검증 API

function getKstDateTimeString(offsetMinutes = 0) {
    const now = new Date(Date.now() + offsetMinutes * 60 * 1000);
    const kst = new Date(now.getTime() + (9 * 60 * 60 * 1000));
    const pad = (n) => String(n).padStart(2, '0');
    return `${kst.getUTCFullYear()}-${pad(kst.getUTCMonth() + 1)}-${pad(kst.getUTCDate())} ${pad(kst.getUTCHours())}:${pad(kst.getUTCMinutes())}:${pad(kst.getUTCSeconds())}`;
}

function isValidEmail(email) {
    return /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(email);
}

async function sendVerificationEmail(env, email, code) {
    const subject = '[sleepingant] 회원가입 이메일 인증번호 안내';
    const text = `요청하신 회원가입 인증번호는 [${code}] 입니다. (10분 이내 입력)`;
    const html = `
        <div style="font-family: sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px;">
            <h2 style="margin: 0 0 12px; color: #0f172a; font-size: 18px;">sleepingant 이메일 인증</h2>
            <p style="margin: 0 0 16px; color: #475569; font-size: 14px;">아래 5자리 인증번호를 회원가입 화면에 입력해 주세요.</p>
            <div style="background: #f1f5f9; padding: 16px; text-align: center; border-radius: 8px; font-size: 28px; font-weight: bold; letter-spacing: 6px; color: #2563eb;">
                ${code}
            </div>
            <p style="margin: 16px 0 0; color: #94a3b8; font-size: 12px;">인증번호는 발급 시점부터 10분간 유효합니다.</p>
        </div>
    `;

    // 1) Resend API 연동 (환경변수 RESEND_API_KEY 사용)
    if (env.RESEND_API_KEY) {
        const res = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${env.RESEND_API_KEY}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                from: env.MAIL_FROM || 'sleepingant <onboarding@resend.dev>',
                to: [email],
                subject,
                html,
                text
            })
        });

        if (!res.ok) {
            const errText = await res.text().catch(() => '');
            throw new Error(`메일 발송 서비스 오류 (${res.status}): ${errText}`);
        }
        return { delivered: true, provider: 'resend' };
    }

    // 2) 범용 메일 Webhook / SMTP 중계 API 연동 (환경변수 MAIL_WEBHOOK_URL 사용)
    if (env.MAIL_WEBHOOK_URL) {
        const headers = { 'Content-Type': 'application/json' };
        if (env.MAIL_WEBHOOK_TOKEN) {
            headers['Authorization'] = `Bearer ${env.MAIL_WEBHOOK_TOKEN}`;
        }
        const res = await fetch(env.MAIL_WEBHOOK_URL, {
            method: 'POST',
            headers,
            body: JSON.stringify({ to: email, subject, text, html, code })
        });
        if (!res.ok) {
            const errText = await res.text().catch(() => '');
            throw new Error(`메일 Webhook 발송 오류 (${res.status}): ${errText}`);
        }
        return { delivered: true, provider: 'webhook' };
    }

    // 3) 환경변수 미설정 시 개발용 테스트 플래그 확인
    if (env.ALLOW_DEV_EMAIL_CODE === 'true') {
        return { delivered: false, devCode: code, provider: 'dev' };
    }

    return {
        delivered: false,
        configMissing: true,
        error: '메일 발송 환경변수(RESEND_API_KEY 또는 MAIL_WEBHOOK_URL)가 설정되지 않았습니다. 관리자에게 문의하세요.'
    };
}

export async function onRequestPost(context) {
    const { request, env } = context;

    try {
        const db = env.DB;
        const body = await request.json();
        const action = body.action;
        const email = String(body.email || '').trim().toLowerCase();

        if (!email || !isValidEmail(email)) {
            return new Response(JSON.stringify({
                success: false,
                error: '올바른 이메일 주소를 입력해 주세요.'
            }), { status: 400, headers: { 'Content-Type': 'application/json; charset=UTF-8' } });
        }

        if (action === 'send') {
            // 이미 가입된 이메일인지 확인
            const dupUser = await db.prepare(
                "SELECT user_id FROM users WHERE LOWER(email) = ?"
            ).bind(email).first();

            if (dupUser) {
                return new Response(JSON.stringify({
                    success: false,
                    error: '이미 가입된 이메일 주소입니다.'
                }), { status: 409, headers: { 'Content-Type': 'application/json; charset=UTF-8' } });
            }

            // 5자리 숫자 인증코드 생성 (10000 ~ 99999)
            const code = String(Math.floor(10000 + Math.random() * 90000));
            const createdAt = getKstDateTimeString(0);
            const expiresAt = getKstDateTimeString(10); // 10분 유효

            await db.prepare(`
                INSERT INTO email_verifications (email, code, verified, expires_at, created_at)
                VALUES (?, ?, 0, ?, ?)
            `).bind(email, code, expiresAt, createdAt).run();

            const mailResult = await sendVerificationEmail(env, email, code);
            if (mailResult.configMissing) {
                return new Response(JSON.stringify({
                    success: false,
                    configMissing: true,
                    error: mailResult.error
                }), { status: 503, headers: { 'Content-Type': 'application/json; charset=UTF-8' } });
            }

            const payload = {
                success: true,
                message: mailResult.delivered
                    ? `[${email}] 주소로 5자리 인증번호를 발송했습니다. (10분 이내 입력)`
                    : `[개발 테스트 모드] 인증번호가 발급되었습니다: ${mailResult.devCode}`
            };
            if (mailResult.devCode) payload.devCode = mailResult.devCode;

            return new Response(JSON.stringify(payload), {
                headers: { 'Content-Type': 'application/json; charset=UTF-8' }
            });
        }

        if (action === 'verify') {
            const code = String(body.code || '').trim();
            if (!/^\d{5}$/.test(code)) {
                return new Response(JSON.stringify({
                    success: false,
                    error: '인증번호는 5자리 숫자로 입력해 주세요.'
                }), { status: 400, headers: { 'Content-Type': 'application/json; charset=UTF-8' } });
            }

            const latest = await db.prepare(`
                SELECT verify_id, code, expires_at, verified
                FROM email_verifications
                WHERE LOWER(email) = ?
                ORDER BY verify_id DESC
                LIMIT 1
            `).bind(email).first();

            if (!latest) {
                return new Response(JSON.stringify({
                    success: false,
                    error: '발급된 인증번호가 없습니다. [이메일 인증] 버튼을 먼저 눌러주세요.'
                }), { status: 400, headers: { 'Content-Type': 'application/json; charset=UTF-8' } });
            }

            const nowKst = getKstDateTimeString(0);
            if (nowKst > latest.expires_at) {
                return new Response(JSON.stringify({
                    success: false,
                    error: '인증번호 유효시간(10분)이 만료되었습니다. 다시 발송해 주세요.'
                }), { status: 400, headers: { 'Content-Type': 'application/json; charset=UTF-8' } });
            }

            if (latest.code !== code) {
                return new Response(JSON.stringify({
                    success: false,
                    error: '인증번호가 일치하지 않습니다.'
                }), { status: 400, headers: { 'Content-Type': 'application/json; charset=UTF-8' } });
            }

            await db.prepare(
                "UPDATE email_verifications SET verified = 1 WHERE verify_id = ?"
            ).bind(latest.verify_id).run();

            return new Response(JSON.stringify({
                success: true,
                message: '이메일 인증이 완료되었습니다.'
            }), {
                headers: { 'Content-Type': 'application/json; charset=UTF-8' }
            });
        }

        return new Response(JSON.stringify({
            success: false,
            error: '지원하지 않는 요청(action)입니다.'
        }), { status: 400, headers: { 'Content-Type': 'application/json; charset=UTF-8' } });

    } catch (err) {
        return new Response(JSON.stringify({
            success: false,
            error: '이메일 인증 처리 오류: ' + err.message
        }), { status: 500, headers: { 'Content-Type': 'application/json; charset=UTF-8' } });
    }
}
