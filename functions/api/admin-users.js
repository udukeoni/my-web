// functions/api/admin-users.js
import { convertKorToEngKey, hashPassword } from '../_utils/password.js';
import { getKstDateTimeString } from '../_utils/mail.js';

// 로그인 세션 검증 공통 함수 (ADMIN / 일반 USER 공용)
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

// DB 기준 현재 사용자 권한/상태 확인
async function resolveCurrentUser(db, session) {
    const dbUser = await db.prepare(
        "SELECT user_id, nickname, role, status FROM users WHERE user_id = ?"
    ).bind(session.user_id).first();

    if (!dbUser) {
        return { ok: false, status: 401, error: '유효하지 않은 사용자 세션입니다.' };
    }

    if (dbUser.status === 'BLOCKED') {
        return { ok: false, status: 403, error: '정지(차단)된 계정은 접근할 수 없습니다.' };
    }

    if (String(dbUser.role || '').toUpperCase() === 'NPC') {
        return { ok: false, status: 403, error: 'NPC 계정은 접근할 수 없습니다.' };
    }

    const isAdmin = dbUser.role === 'ADMIN' || dbUser.user_id === 'antmaster84';
    return { ok: true, user: dbUser, isAdmin };
}

// 1. 회원 목록 및 감사 로그 조회 (GET)
export async function onRequestGet(context) {
    const { request, env } = context;
    const auth = verifySession(request);
    if (!auth.valid) {
        return new Response(JSON.stringify({ success: false, error: auth.error }), {
            status: auth.status,
            headers: { 'Content-Type': 'application/json; charset=UTF-8' }
        });
    }

    try {
        const db = env.DB;
        const actor = await resolveCurrentUser(db, auth.session);
        if (!actor.ok) {
            return new Response(JSON.stringify({ success: false, error: actor.error }), {
                status: actor.status,
                headers: { 'Content-Type': 'application/json; charset=UTF-8' }
            });
        }

        const isAdmin = actor.isAdmin;
        const currentUserId = actor.user.user_id;

        const usersResult = isAdmin
            ? await db.prepare(`
                SELECT user_no, user_id, nickname, email, email_verified, role, status, failed_attempts, is_locked, locked_at, must_change_password, created_at
                FROM users
                ORDER BY user_no ASC
            `).all()
            : await db.prepare(`
                SELECT user_no, user_id, nickname, email, email_verified, role, status, failed_attempts, is_locked, locked_at, must_change_password, created_at
                FROM users
                WHERE user_id = ?
            `).bind(currentUserId).all();
        const users = usersResult.results || [];

        const accountsResult = isAdmin
            ? await db.prepare(`
                SELECT COALESCE(user_id, 'antmaster84') as user_id, COUNT(account_id) as acc_count, SUM(cash_balance) as total_cash
                FROM accounts
                GROUP BY COALESCE(user_id, 'antmaster84')
            `).all()
            : await db.prepare(`
                SELECT COALESCE(user_id, 'antmaster84') as user_id, COUNT(account_id) as acc_count, SUM(cash_balance) as total_cash
                FROM accounts
                WHERE user_id = ? OR (user_id IS NULL AND ? = 'antmaster84')
                GROUP BY COALESCE(user_id, 'antmaster84')
            `).bind(currentUserId, currentUserId).all();

        const accMap = {};
        (accountsResult.results || []).forEach(row => {
            if (row.user_id) accMap[row.user_id.toLowerCase()] = row;
        });

        const msgMap = {};
        if (isAdmin) {
            const msgResult = await db.prepare(`
                SELECT user_id,
                       COUNT(msg_id) as total_count,
                       SUM(CASE WHEN is_read = 0 AND msg_type = 'UNLOCK_REQUEST' THEN 1 ELSE 0 END) as unread_count
                FROM admin_messages
                GROUP BY user_id
            `).all();
            (msgResult.results || []).forEach(row => {
                if (row.user_id) msgMap[row.user_id.toLowerCase()] = row;
            });
        }

        const enrichedUsers = users.map(u => {
            const lowId = (u.user_id || '').toLowerCase();
            return {
                ...u,
                account_count: accMap[lowId] ? accMap[lowId].acc_count : 0,
                cash_total: accMap[lowId] ? (accMap[lowId].total_cash || 0) : 0,
                unread_msg_count: msgMap[lowId] ? Number(msgMap[lowId].unread_count || 0) : 0,
                total_msg_count: msgMap[lowId] ? Number(msgMap[lowId].total_count || 0) : 0
            };
        });

        const logsResult = isAdmin
            ? await db.prepare(`
                SELECT log_id, user_id, ip_address, user_agent, login_status, attempt_time
                FROM login_logs
                ORDER BY log_id DESC
            `).all()
            : await db.prepare(`
                SELECT log_id, user_id, ip_address, user_agent, login_status, attempt_time
                FROM login_logs
                WHERE user_id = ?
                ORDER BY log_id DESC
            `).bind(currentUserId).all();

        return new Response(JSON.stringify({
            success: true,
            currentUser: currentUserId,
            currentNickname: String(actor.user.nickname || '').trim() || '익명개미',
            isAdmin,
            role: isAdmin ? 'ADMIN' : String(actor.user.role || 'USER').toUpperCase(),
            users: enrichedUsers,
            loginLogs: logsResult.results || []
        }), {
            headers: { 'Content-Type': 'application/json; charset=UTF-8', 'Cache-Control': 'no-cache' }
        });

    } catch (err) {
        return new Response(JSON.stringify({ success: false, error: 'DB 조회 실패: ' + err.message }), {
            status: 500,
            headers: { 'Content-Type': 'application/json; charset=UTF-8' }
        });
    }
}

// 2. 회원 정보 수정 및 상태 변경(정지/해제) (PUT)
export async function onRequestPut(context) {
    const { request, env } = context;
    const auth = verifySession(request);
    if (!auth.valid) {
        return new Response(JSON.stringify({ success: false, error: auth.error }), {
            status: auth.status,
            headers: { 'Content-Type': 'application/json; charset=UTF-8' }
        });
    }

    try {
        const db = env.DB;
        const actor = await resolveCurrentUser(db, auth.session);
        if (!actor.ok) {
            return new Response(JSON.stringify({ success: false, error: actor.error }), {
                status: actor.status,
                headers: { 'Content-Type': 'application/json; charset=UTF-8' }
            });
        }

        const isAdmin = actor.isAdmin;
        const body = await request.json();
        const { user_id, nickname, email, password, status, role } = body;

        if (!user_id) {
            return new Response(JSON.stringify({ success: false, error: '수정할 사용자 ID가 누락되었습니다.' }), {
                status: 400,
                headers: { 'Content-Type': 'application/json; charset=UTF-8' }
            });
        }

        // 일반 USER 권한 검증: 본인 계정만, 닉네임/비밀번호만 수정 가능
        if (!isAdmin) {
            if (user_id !== actor.user.user_id) {
                return new Response(JSON.stringify({ success: false, error: '본인의 계정 정보만 수정할 수 있습니다.' }), {
                    status: 403,
                    headers: { 'Content-Type': 'application/json; charset=UTF-8' }
                });
            }
            if (role !== undefined || status !== undefined) {
                return new Response(JSON.stringify({ success: false, error: '권한 및 계정 상태 변경은 관리자 전용 기능입니다.' }), {
                    status: 403,
                    headers: { 'Content-Type': 'application/json; charset=UTF-8' }
                });
            }
        }

        // 대상 회원 존재 확인
        const targetUser = await db.prepare("SELECT * FROM users WHERE user_id = ?").bind(user_id).first();
        if (!targetUser) {
            return new Response(JSON.stringify({ success: false, error: '존재하지 않는 회원입니다.' }), {
                status: 404,
                headers: { 'Content-Type': 'application/json; charset=UTF-8' }
            });
        }

        const isTargetNpc = String(targetUser.role || '').toUpperCase() === 'NPC';

        // 최고 관리자 계정(antmaster84) 및 NPC 계정 정지 방지 보호
        if (targetUser.user_id === 'antmaster84' && status === 'BLOCKED') {
            return new Response(JSON.stringify({ success: false, error: '최고 관리자 계정은 정지할 수 없습니다.' }), {
                status: 403,
                headers: { 'Content-Type': 'application/json; charset=UTF-8' }
            });
        }
        if (isTargetNpc && status === 'BLOCKED') {
            return new Response(JSON.stringify({ success: false, error: 'NPC 계정은 정지할 수 없습니다.' }), {
                status: 403,
                headers: { 'Content-Type': 'application/json; charset=UTF-8' }
            });
        }

        const updates = [];
        const params = [];
        let updatedNickname = targetUser.nickname;

        if (nickname !== undefined && nickname !== null) {
            updatedNickname = String(nickname).trim() || targetUser.user_id;
            updates.push("nickname = ?");
            params.push(updatedNickname);
        }

        if (email !== undefined && email !== null) {
            const trimmedEmail = String(email).trim().toLowerCase();
            const currentEmail = String(targetUser.email || '').trim().toLowerCase();
            const isSelfEdit = (user_id === actor.user.user_id);

            if (trimmedEmail !== currentEmail) {
                if (isSelfEdit) {
                    if (!trimmedEmail) {
                        return new Response(JSON.stringify({ success: false, error: '이메일을 비워둘 수 없습니다.' }), {
                            status: 400,
                            headers: { 'Content-Type': 'application/json; charset=UTF-8' }
                        });
                    }
                    if (!/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(trimmedEmail)) {
                        return new Response(JSON.stringify({ success: false, error: '올바른 이메일 형식이 아닙니다.' }), {
                            status: 400,
                            headers: { 'Content-Type': 'application/json; charset=UTF-8' }
                        });
                    }
                    const latestVerify = await db.prepare(`
                        SELECT verify_id, verified, expires_at
                        FROM email_verifications
                        WHERE LOWER(email) = ?
                        ORDER BY verify_id DESC
                        LIMIT 1
                    `).bind(trimmedEmail).first();
                    const nowKst = getKstDateTimeString(0);
                    const isVerified = Boolean(
                        latestVerify &&
                        Number(latestVerify.verified) === 1 &&
                        nowKst <= latestVerify.expires_at
                    );
                    if (!isVerified) {
                        const expired = Boolean(latestVerify && Number(latestVerify.verified) === 1 && nowKst > latestVerify.expires_at);
                        return new Response(JSON.stringify({
                            success: false,
                            error: expired
                                ? '이메일 인증 유효시간이 만료되었습니다. 다시 인증해 주세요.'
                                : '이메일 인증을 완료해야 이메일을 변경할 수 있습니다.'
                        }), {
                            status: 400,
                            headers: { 'Content-Type': 'application/json; charset=UTF-8' }
                        });
                    }
                }

                if (trimmedEmail.length > 0) {
                    if (!/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(trimmedEmail)) {
                        return new Response(JSON.stringify({ success: false, error: '올바른 이메일 형식이 아닙니다.' }), {
                            status: 400,
                            headers: { 'Content-Type': 'application/json; charset=UTF-8' }
                        });
                    }
                    const dupEmail = await db.prepare(
                        "SELECT user_id FROM users WHERE LOWER(email) = ? AND user_id != ?"
                    ).bind(trimmedEmail, user_id).first();
                    if (dupEmail) {
                        return new Response(JSON.stringify({ success: false, error: '이미 다른 회원이 사용 중인 이메일입니다.' }), {
                            status: 409,
                            headers: { 'Content-Type': 'application/json; charset=UTF-8' }
                        });
                    }
                    updates.push("email = ?");
                    params.push(trimmedEmail);
                    if (isSelfEdit) {
                        updates.push("email_verified = 1");
                    }
                } else {
                    updates.push("email = ?");
                    params.push(null);
                }
            }
        }

        if (isAdmin && role !== undefined && role !== null) {
            const normalizedRole = String(role).trim().toUpperCase();
            if (targetUser.user_id === 'antmaster84' || String(targetUser.role || '').toUpperCase() === 'ADMIN') {
                if (normalizedRole !== 'ADMIN') {
                    return new Response(JSON.stringify({ success: false, error: '관리자 계정의 권한은 변경할 수 없습니다.' }), {
                        status: 403,
                        headers: { 'Content-Type': 'application/json; charset=UTF-8' }
                    });
                }
            } else if (isTargetNpc) {
                if (normalizedRole !== 'NPC') {
                    return new Response(JSON.stringify({ success: false, error: 'NPC 계정의 권한은 변경할 수 없습니다.' }), {
                        status: 403,
                        headers: { 'Content-Type': 'application/json; charset=UTF-8' }
                    });
                }
            } else if (normalizedRole === 'USER' || normalizedRole === 'MNG') {
                updates.push("role = ?");
                params.push(normalizedRole);
            } else {
                return new Response(JSON.stringify({ success: false, error: '유효하지 않은 권한입니다. (USER 또는 MNG만 선택 가능)' }), {
                    status: 400,
                    headers: { 'Content-Type': 'application/json; charset=UTF-8' }
                });
            }
        }

        if (isAdmin && user_id !== actor.user.user_id && status && (status === 'ACTIVE' || status === 'BLOCKED')) {
            updates.push("status = ?");
            params.push(status);
            if (status === 'ACTIVE') {
                updates.push("failed_attempts = 0");
                updates.push("is_locked = 0");
                updates.push("locked_at = NULL");
                updates.push("email_verified = 1");
            }
        }

        let passwordChanged = false;
        if (password && String(password).trim().length > 0) {
            if (isTargetNpc) {
                return new Response(JSON.stringify({ success: false, error: 'NPC 계정의 비밀번호는 초기화하거나 변경할 수 없습니다.' }), {
                    status: 403,
                    headers: { 'Content-Type': 'application/json; charset=UTF-8' }
                });
            }
            const trimmedPw = convertKorToEngKey(String(password).trim());
            if (trimmedPw.length < 4) {
                return new Response(JSON.stringify({ success: false, error: '비밀번호는 4자 이상이어야 합니다.' }), {
                    status: 400,
                    headers: { 'Content-Type': 'application/json; charset=UTF-8' }
                });
            }
            const hashed = await hashPassword(trimmedPw);
            updates.push("password_hash = ?");
            params.push(hashed);
            updates.push("must_change_password = 0");
            passwordChanged = true;
        }

        if (updates.length === 0) {
            return new Response(JSON.stringify({ success: false, error: '변경할 정보가 없습니다.' }), {
                status: 400,
                headers: { 'Content-Type': 'application/json; charset=UTF-8' }
            });
        }

        params.push(user_id);
        const updateQuery = `UPDATE users SET ${updates.join(', ')} WHERE user_id = ?`;
        await db.prepare(updateQuery).bind(...params).run();

        const responseHeaders = {
            'Content-Type': 'application/json; charset=UTF-8',
            'Cache-Control': 'no-cache'
        };

        // 본인 계정 수정 시 세션 쿠키의 닉네임·비밀번호 변경 상태 동기화
        if (user_id === actor.user.user_id) {
            const nextMustChange = passwordChanged ? false : (Number(targetUser.must_change_password || 0) === 1);
            const refreshedPayload = JSON.stringify({
                user_id: actor.user.user_id,
                nickname: updatedNickname,
                role: actor.user.role,
                must_change_password: nextMustChange,
                timestamp: Date.now()
            });
            const refreshedToken = btoa(unescape(encodeURIComponent(refreshedPayload)));
            responseHeaders['Set-Cookie'] = `auth_token=${refreshedToken}; Path=/; Max-Age=3600; SameSite=Lax; Secure; HttpOnly`;
        }

        return new Response(JSON.stringify({
            success: true,
            message: `[${user_id}] 회원 정보가 성공적으로 수정되었습니다.`
        }), {
            headers: responseHeaders
        });

    } catch (err) {
        return new Response(JSON.stringify({ success: false, error: '수정 실패: ' + err.message }), {
            status: 500,
            headers: { 'Content-Type': 'application/json; charset=UTF-8' }
        });
    }
}

// 3. 회원 계정 및 연관 데이터 영구 삭제 (DELETE)
export async function onRequestDelete(context) {
    const { request, env } = context;
    const auth = verifySession(request);
    if (!auth.valid) {
        return new Response(JSON.stringify({ success: false, error: auth.error }), {
            status: auth.status,
            headers: { 'Content-Type': 'application/json; charset=UTF-8' }
        });
    }

    try {
        const db = env.DB;
        const actor = await resolveCurrentUser(db, auth.session);
        if (!actor.ok) {
            return new Response(JSON.stringify({ success: false, error: actor.error }), {
                status: actor.status,
                headers: { 'Content-Type': 'application/json; charset=UTF-8' }
            });
        }

        if (!actor.isAdmin) {
            return new Response(JSON.stringify({ success: false, error: '회원 삭제는 관리자 전용 기능입니다.' }), {
                status: 403,
                headers: { 'Content-Type': 'application/json; charset=UTF-8' }
            });
        }

        const url = new URL(request.url);
        const targetUserId = url.searchParams.get('user_id');

        if (!targetUserId) {
            return new Response(JSON.stringify({ success: false, error: '삭제할 user_id 파라미터가 없습니다.' }), {
                status: 400,
                headers: { 'Content-Type': 'application/json; charset=UTF-8' }
            });
        }

        const targetUser = await db.prepare("SELECT user_id, role FROM users WHERE user_id = ?").bind(targetUserId).first();

        // 최고 관리자 계정 및 NPC 계정 삭제 방지 보호
        if (targetUserId === 'antmaster84' || String(targetUser?.role || '').toUpperCase() === 'ADMIN') {
            return new Response(JSON.stringify({ success: false, error: '최고 관리자 계정(antmaster84)은 삭제할 수 없습니다.' }), {
                status: 403,
                headers: { 'Content-Type': 'application/json; charset=UTF-8' }
            });
        }
        if (String(targetUser?.role || '').toUpperCase() === 'NPC' || targetUserId === 'bf_ant' || targetUserId === 'cm_ant') {
            return new Response(JSON.stringify({ success: false, error: 'NPC 계정은 삭제할 수 없습니다.' }), {
                status: 403,
                headers: { 'Content-Type': 'application/json; charset=UTF-8' }
            });
        }

        // 해당 사용자의 계좌 목록 조회
        const userAccounts = await db.prepare("SELECT account_id FROM accounts WHERE user_id = ?").bind(targetUserId).all();
        const accIds = (userAccounts.results || []).map(a => a.account_id);

        const statements = [];

        // 연쇄 삭제 처리 (종목 잔고, 거래 원장, 스냅샷, 계좌)
        if (accIds.length > 0) {
            const placeholders = accIds.map(() => '?').join(',');
            statements.push(db.prepare(`DELETE FROM holdings WHERE account_id IN (${placeholders})`).bind(...accIds));
            statements.push(db.prepare(`DELETE FROM trade_logs WHERE account_id IN (${placeholders})`).bind(...accIds));
            statements.push(db.prepare(`DELETE FROM daily_snapshots WHERE account_id IN (${placeholders})`).bind(...accIds));
        }

        // 종합 스냅샷({USER_ID}_ALL) 및 쪽지·계좌·회원 삭제
        statements.push(db.prepare("DELETE FROM daily_snapshots WHERE account_id IN (?, ?)").bind(`${targetUserId.toUpperCase()}_ALL`, `${targetUserId.toLowerCase()}_ALL`));
        statements.push(db.prepare("DELETE FROM admin_messages WHERE user_id = ?").bind(targetUserId));
        statements.push(db.prepare("DELETE FROM accounts WHERE user_id = ?").bind(targetUserId));
        statements.push(db.prepare("DELETE FROM users WHERE user_id = ?").bind(targetUserId));

        await db.batch(statements);

        return new Response(JSON.stringify({
            success: true,
            message: `[${targetUserId}] 회원 및 연관 데이터가 성공적으로 영구 삭제되었습니다.`
        }), {
            headers: { 'Content-Type': 'application/json; charset=UTF-8', 'Cache-Control': 'no-cache' }
        });

    } catch (err) {
        return new Response(JSON.stringify({ success: false, error: '삭제 실패: ' + err.message }), {
            status: 500,
            headers: { 'Content-Type': 'application/json; charset=UTF-8' }
        });
    }
}