// functions/_utils/mail.js
// 환경변수 기반 공용 이메일 발송 유틸리티 (MAIL_WEBHOOK_URL -> RESEND_API_KEY -> 개발 테스트 폴백)

export function isValidEmail(email) {
    return /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(String(email || '').trim());
}

export function getKstDateTimeString(offsetMinutes = 0) {
    const now = new Date(Date.now() + offsetMinutes * 60 * 1000);
    const kst = new Date(now.getTime() + (9 * 60 * 60 * 1000));
    const pad = (n) => String(n).padStart(2, '0');
    return `${kst.getUTCFullYear()}-${pad(kst.getUTCMonth() + 1)}-${pad(kst.getUTCDate())} ${pad(kst.getUTCHours())}:${pad(kst.getUTCMinutes())}:${pad(kst.getUTCSeconds())}`;
}

export async function dispatchMail(env, { to, subject, text, html, code }) {
    // 1) MAIL_WEBHOOK_URL (Google Apps Script Gmail 웹훅 / SMTP 중계 API) 우선 사용
    if (env.MAIL_WEBHOOK_URL) {
        const headers = { 'Content-Type': 'application/json' };
        if (env.MAIL_WEBHOOK_TOKEN) {
            headers['Authorization'] = `Bearer ${env.MAIL_WEBHOOK_TOKEN}`;
        }
        const res = await fetch(env.MAIL_WEBHOOK_URL, {
            method: 'POST',
            headers,
            body: JSON.stringify({ to, subject, text, html, code })
        });
        if (!res.ok) {
            const errText = await res.text().catch(() => '');
            throw new Error(`메일 Webhook 발송 오류 (${res.status}): ${errText}`);
        }
        const rawText = await res.text().catch(() => '');
        if (rawText) {
            try {
                const parsed = JSON.parse(rawText);
                if (parsed && parsed.success === false) {
                    throw new Error(parsed.error || '메일 Webhook 응답에서 실패를 반환했습니다.');
                }
            } catch (parseErr) {
                if (!(parseErr instanceof SyntaxError)) {
                    throw parseErr;
                }
            }
        }
        return { delivered: true, provider: 'webhook' };
    }

    // 2) Resend API 예비 연동 (RESEND_API_KEY 사용)
    if (env.RESEND_API_KEY) {
        const res = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${env.RESEND_API_KEY}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                from: env.MAIL_FROM || 'sleepingant <onboarding@resend.dev>',
                to: [to],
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

    // 3) 환경변수 미설정 시 개발 테스트 모드 확인 (ALLOW_DEV_EMAIL_CODE=true)
    if (String(env.ALLOW_DEV_EMAIL_CODE || '').toLowerCase() === 'true') {
        console.warn(`[DEV MAIL FALLBACK] to=${to} subject=${subject} code=${code || ''}`);
        return { delivered: false, devMode: true, devCode: code, provider: 'dev' };
    }

    return {
        delivered: false,
        configMissing: true,
        error: '메일 발송 환경변수(MAIL_WEBHOOK_URL 또는 RESEND_API_KEY)가 설정되지 않았습니다. 관리자에게 문의하세요.'
    };
}

export async function sendVerificationEmail(env, email, code) {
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
    return dispatchMail(env, { to: email, subject, text, html, code });
}

export async function sendTempPasswordEmail(env, email, userId, tempPassword) {
    const subject = '[sleepingant] 계정 잠금 해제 및 임시 비밀번호 안내';
    const text = `[${userId}] 계정의 잠금이 해제되었습니다. 임시 비밀번호는 [${tempPassword}] 입니다. 로그인 후 새 비밀번호로 반드시 변경해 주세요.`;
    const html = `
        <div style="font-family: sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px;">
            <h2 style="margin: 0 0 12px; color: #0f172a; font-size: 18px;">sleepingant 계정 잠금 해제 안내</h2>
            <p style="margin: 0 0 16px; color: #475569; font-size: 14px;">
                <strong>${userId}</strong> 계정의 잠금이 해제되었습니다.<br>
                아래 임시 비밀번호로 로그인하시면 즉시 새 비밀번호 변경 화면으로 안내됩니다.
            </p>
            <div style="background: #f1f5f9; padding: 16px; text-align: center; border-radius: 8px; font-size: 26px; font-weight: bold; letter-spacing: 4px; color: #059669; font-family: monospace;">
                ${tempPassword}
            </div>
            <p style="margin: 16px 0 0; color: #94a3b8; font-size: 12px;">보안을 위해 로그인 직후 본인만 아는 새 비밀번호로 변경해 주세요.</p>
        </div>
    `;
    return dispatchMail(env, { to: email, subject, text, html, code: tempPassword });
}
