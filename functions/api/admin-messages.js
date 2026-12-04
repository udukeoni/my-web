// functions/api/admin-messages.js
// 잠금해제 신청 쪽지 등록(비로그인 허용) 및 관리자 쪽지함 조회/읽음/잠금해제 처리(ADMIN 전용)
import { convertKorToEngKey, hashPassword } from '../_utils/password.js';

function getKstDateTimeString() {
    const now = new Date();
    const kst = new Date(now.getTime() + (9 * 60 * 60 * 1000));
    const pad = (n) => String(n).padStart(2, '0');
    return `${kst.getUTCFullYear()}-${pad(kst.getUTCMonth() + 1)}-${pad(kst.getUTCDate())} ${pad(kst.getUTCHours())}:${pad(kst.getUTCMinutes())}:${pad(kst.getUTCSeconds())}`;
}

function isValidEmail(email) {
    return /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(email);
}

function generateFiveDigitTempPassword() {
    const array = new Uint32Array(1);
    crypto.getRandomValues(array);
    return String(10000 + (array[0] % 90000));
}

async function sendTempPasswordEmail(env, email, userId, tempPassword) {
    const subject = '[sleepingant] 계정 잠금 해제 및 5자리 임시 비밀번호 안내';
    const text = `[${userId}] 계정의 잠금이 해제되었습니다. 임시 비밀번호는 [${tempPassword}] 입니다. 로그인 후 사용자 관리 화면에서 원하는 비밀번호로 변경해 주세요.`;
    const html = `
        <div style="font-family: sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; border: 1px solid #e2e8f0; border-radius: 12px;">
            <h2 style="margin: 0 0 12px; color: #0f172a; font-size: 18px;">sleepingant 계정 잠금 해제 안내</h2>
            <p style="margin: 0 0 16px; color: #475569; font-size: 14px;">
                <strong>${userId}</strong> 계정의 잠금이 해제되었습니다.<br>
                아래 5자리 임시 비밀번호로 로그인한 뒤, 사용자 관리 화면에서 비밀번호를 변경해 주세요.
            </p>
            <div style="background: #f1f5f9; padding: 16px; text-align: center; border-radius: 8px; font-size: 28px; font-weight: bold; letter-spacing: 6px; color: #059669;">
                ${tempPassword}
            </div>
            <p style="margin: 16px 0 0; color: #94a3b8; font-size: 12px;">보안을 위해 로그인 후 반드시 새 비밀번호로 변경하시기 바랍니다.</p>
        </div>
    `;

    // 1) 기존 구축된 MAIL_WEBHOOK_URL (Google Apps Script Gmail 웹훅) 우선 사용
    if (env.MAIL_WEBHOOK_URL) {
        const headers = { 'Content-Type': 'application/json' };
        if (env.MAIL_WEBHOOK_TOKEN) {
            headers['Authorization'] = `Bearer ${env.MAIL_WEBHOOK_TOKEN}`;
        }
        const res = await fetch(env.MAIL_WEBHOOK_URL, {
            method: 'POST',
            headers,
            body: JSON.stringify({ to: email, subject, text, html, code: tempPassword })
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
                if (parseErr instanceof SyntaxError) {
                    // JSON이 아닌 200 OK 응답은 정상 처리로 간주
                } else {
                    throw parseErr;
                }
            }
        }
        return { delivered: true, provider: 'webhook' };
    }

    // 2) Resend API 예비 연동 (환경변수 RESEND_API_KEY 사용)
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

    throw new Error('메일 발송 환경변수(MAIL_WEBHOOK_URL)가 설정되지 않았습니다. 관리자에게 문의하세요.');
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
        "SELECT user_id, role, status FROM users WHERE user_id = ?"
    ).bind(auth.session.user_id).first();

    if (!dbUser) return { ok: false, status: 401, error: '유효하지 않은 사용자 세션입니다.' };
    if (dbUser.status === 'BLOCKED' || dbUser.status === 'LOCKED') {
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
        const body = await request.json();
        const userId = String(body.user_id || '').trim();
        const customContent = String(body.content || '').trim();

        const idRegex = /^[a-zA-Z0-9]{4,16}$/;
        if (!userId || !idRegex.test(userId)) {
            return new Response(JSON.stringify({
                success: false,
                error: '올바른 사용자 아이디를 입력해 주세요.'
            }), { status: 400, headers: { 'Content-Type': 'application/json; charset=UTF-8' } });
        }

        const targetUser = await db.prepare(
            "SELECT user_id, nickname, status, email, auth_provider FROM users WHERE user_id = ?"
        ).bind(userId).first();

        if (!targetUser) {
            return new Response(JSON.stringify({
                success: false,
                error: '존재하지 않는 사용자 아이디입니다.'
            }), { status: 404, headers: { 'Content-Type': 'application/json; charset=UTF-8' } });
        }

        if ((targetUser.auth_provider || 'local') === 'google') {
            return new Response(JSON.stringify({
                success: false,
                error: '구글 계정으로 로그인 중입니다. 구글 연동 계정은 임시 비밀번호 발급 대상이 아닙니다.'
            }), { status: 400, headers: { 'Content-Type': 'application/json; charset=UTF-8' } });
        }

        if (targetUser.status === 'BLOCKED') {
            return new Response(JSON.stringify({
                success: false,
                error: '관리자에 의해 이용이 정지된 계정입니다. 직접 관리자에게 문의해 주세요.'
            }), { status: 403, headers: { 'Content-Type': 'application/json; charset=UTF-8' } });
        }

        if (targetUser.status !== 'LOCKED') {
            return new Response(JSON.stringify({
                success: false,
                error: '잠금 상태인 계정만 잠금해제 신청이 가능합니다.'
            }), { status: 400, headers: { 'Content-Type': 'application/json; charset=UTF-8' } });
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
            return new Response(JSON.stringify({
                success: true,
                alreadyRequested: true,
                message: `이미 잠금해제 신청이 접수되어 관리자 확인 대기 중입니다. (신청시각: ${pending.created_at})`
            }), { headers: { 'Content-Type': 'application/json; charset=UTF-8' } });
        }

        const kstTime = getKstDateTimeString();
        const title = '계정 잠금 해제 및 임시 비밀번호 요청';
        const content = customContent || `[${userId}] 회원이 로그인 4회 실패로 계정이 잠겨 잠금 해제 및 임시 비밀번호 발급을 요청했습니다.`;

        await db.prepare(`
            INSERT INTO admin_messages (user_id, msg_type, title, content, is_read, is_resolved, created_at)
            VALUES (?, 'UNLOCK_REQUEST', ?, ?, 0, 0, ?)
        `).bind(userId, title, content, kstTime).run();

        return new Response(JSON.stringify({
            success: true,
            message: '관리자에게 잠금해제 및 임시 비밀번호 요청 쪽지를 발송했습니다.'
        }), {
            headers: { 'Content-Type': 'application/json; charset=UTF-8' }
        });

    } catch (err) {
        return new Response(JSON.stringify({
            success: false,
            error: '쪽지 발송 실패: ' + err.message
        }), { status: 500, headers: { 'Content-Type': 'application/json; charset=UTF-8' } });
    }
}

// 2. 관리자 쪽지함 목록 조회 (GET - ADMIN 전용)
export async function onRequestGet(context) {
    const { request, env } = context;

    try {
        const db = env.DB;
        const actor = await verifyAdminActor(request, db);
        if (!actor.ok) {
            return new Response(JSON.stringify({ success: false, error: actor.error }), {
                status: actor.status,
                headers: { 'Content-Type': 'application/json; charset=UTF-8' }
            });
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

        return new Response(JSON.stringify({
            success: true,
            messages: result.results || []
        }), {
            headers: { 'Content-Type': 'application/json; charset=UTF-8', 'Cache-Control': 'no-cache' }
        });

    } catch (err) {
        return new Response(JSON.stringify({ success: false, error: '쪽지 조회 실패: ' + err.message }), {
            status: 500,
            headers: { 'Content-Type': 'application/json; charset=UTF-8' }
        });
    }
}

// 3. 쪽지 읽음 처리 (PATCH - ADMIN 전용)
export async function onRequestPatch(context) {
    const { request, env } = context;

    try {
        const db = env.DB;
        const actor = await verifyAdminActor(request, db);
        if (!actor.ok) {
            return new Response(JSON.stringify({ success: false, error: actor.error }), {
                status: actor.status,
                headers: { 'Content-Type': 'application/json; charset=UTF-8' }
            });
        }

        const body = await request.json();
        const { msg_id, user_id } = body;

        if (msg_id) {
            await db.prepare("UPDATE admin_messages SET is_read = 1 WHERE msg_id = ?").bind(msg_id).run();
        } else if (user_id) {
            await db.prepare("UPDATE admin_messages SET is_read = 1 WHERE user_id = ?").bind(user_id).run();
        } else {
            return new Response(JSON.stringify({ success: false, error: 'msg_id 또는 user_id가 필요합니다.' }), {
                status: 400,
                headers: { 'Content-Type': 'application/json; charset=UTF-8' }
            });
        }

        return new Response(JSON.stringify({ success: true, message: '읽음 처리되었습니다.' }), {
            headers: { 'Content-Type': 'application/json; charset=UTF-8' }
        });

    } catch (err) {
        return new Response(JSON.stringify({ success: false, error: '읽음 처리 실패: ' + err.message }), {
            status: 500,
            headers: { 'Content-Type': 'application/json; charset=UTF-8' }
        });
    }
}

// 4. 잠금 해제 및 임시 비밀번호 초기화 처리 (PUT - ADMIN 전용)
export async function onRequestPut(context) {
    const { request, env } = context;

    try {
        const db = env.DB;
        const actor = await verifyAdminActor(request, db);
        if (!actor.ok) {
            return new Response(JSON.stringify({ success: false, error: actor.error }), {
                status: actor.status,
                headers: { 'Content-Type': 'application/json; charset=UTF-8' }
            });
        }

        const body = await request.json();
        const userId = String(body.user_id || '').trim();

        if (!userId) {
            return new Response(JSON.stringify({ success: false, error: '대상 사용자 ID가 누락되었습니다.' }), {
                status: 400,
                headers: { 'Content-Type': 'application/json; charset=UTF-8' }
            });
        }

        const targetUser = await db.prepare("SELECT user_id, email, auth_provider FROM users WHERE user_id = ?").bind(userId).first();
        if (!targetUser) {
            return new Response(JSON.stringify({ success: false, error: '존재하지 않는 회원입니다.' }), {
                status: 404,
                headers: { 'Content-Type': 'application/json; charset=UTF-8' }
            });
        }

        if ((targetUser.auth_provider || 'local') === 'google') {
            return new Response(JSON.stringify({
                success: false,
                error: '구글 계정으로 로그인 중입니다. 임시 비밀번호 발송 대상이 아니므로 개인 이메일 발송을 진행하지 않습니다.'
            }), {
                status: 400,
                headers: { 'Content-Type': 'application/json; charset=UTF-8' }
            });
        }

        const targetEmail = String(targetUser.email || '').trim().toLowerCase();
        if (!targetEmail || !isValidEmail(targetEmail)) {
            return new Response(JSON.stringify({
                success: false,
                error: `[${userId}] 회원에게 등록된 유효한 이메일 주소가 없어 임시 비밀번호를 발송할 수 없습니다.`
            }), {
                status: 400,
                headers: { 'Content-Type': 'application/json; charset=UTF-8' }
            });
        }

        const tempPassword = generateFiveDigitTempPassword();
        const normalizedTempPw = convertKorToEngKey(tempPassword);
        const hashedTempPw = await hashPassword(normalizedTempPw);

        // 메일 발송 성공 시에만 비밀번호 초기화 및 잠금 해제 확정
        try {
            await sendTempPasswordEmail(env, targetEmail, userId, tempPassword);
        } catch (mailErr) {
            return new Response(JSON.stringify({
                success: false,
                error: `임시 비밀번호 메일 발송 실패: ${mailErr.message}`
            }), {
                status: 502,
                headers: { 'Content-Type': 'application/json; charset=UTF-8' }
            });
        }

        await db.batch([
            db.prepare("UPDATE users SET password_hash = ?, status = 'ACTIVE', failed_attempts = 0 WHERE user_id = ?")
                .bind(hashedTempPw, userId),
            db.prepare("UPDATE admin_messages SET is_read = 1, is_resolved = 1 WHERE user_id = ? AND is_resolved = 0")
                .bind(userId)
        ]);

        return new Response(JSON.stringify({
            success: true,
            email: targetEmail,
            message: `[${userId}] 계정의 잠금이 해제되고 ${targetEmail}로 5자리 임시 비밀번호가 발송되었습니다.`
        }), {
            headers: { 'Content-Type': 'application/json; charset=UTF-8' }
        });

    } catch (err) {
        return new Response(JSON.stringify({ success: false, error: '잠금 해제 처리 실패: ' + err.message }), {
            status: 500,
            headers: { 'Content-Type': 'application/json; charset=UTF-8' }
        });
    }
}
