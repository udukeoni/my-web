// functions/api/accounts.js
import { refreshUserTodayAllSnapshot } from '../_utils/valuation.js';

const ALLOWED_BROKERS = ['증권사', '은행', '저축은행'];

const ACCOUNT_TYPES_BY_BROKER = {
    '증권사': ['일반계좌', 'ISA', '연금저축', 'IRP', '해외주식', 'CMA'],
    '은행': ['일반예금', '정기예금', '정기적금'],
    '저축은행': ['일반예금', '정기예금', '정기적금']
};

const REBALANCE_ELIGIBLE_TYPES = ['일반계좌', 'ISA', '연금저축', 'IRP', '해외주식'];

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

function normalizeAccountType(accountType) {
    const raw = String(accountType || '').trim();
    if (raw === '일반위탁') return '일반계좌';
    if (raw === 'ISA(절세)') return 'ISA';
    if (raw === '해외주식계좌') return '해외주식';
    return raw;
}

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

// 1. 사용자별 개설 계좌 목록 조회 (GET /api/accounts?user_id=...)
export async function onRequestGet(context) {
    const { request, env } = context;
    const auth = verifySession(request);
    if (!auth.valid) {
        return jsonResponse({ success: false, error: auth.error }, auth.status);
    }

    try {
        const db = env.DB;
        const actor = await resolveCurrentUser(db, auth.session);
        if (!actor.ok) {
            return jsonResponse({ success: false, error: actor.error }, actor.status);
        }

        const url = new URL(request.url);
        const requestedUserId = String(url.searchParams.get('user_id') || actor.user.user_id).trim();

        if (!actor.isAdmin && requestedUserId !== actor.user.user_id) {
            return jsonResponse({ success: false, error: '본인의 계좌 목록만 조회할 수 있습니다.' }, 403);
        }

        const accountsResult = await db.prepare(`
            SELECT account_id, account_name, broker, account_type, strategy, cash_balance,
                   COALESCE(user_id, 'antmaster84') AS user_id
            FROM accounts
            WHERE user_id = ? OR (user_id IS NULL AND ? = 'antmaster84')
            ORDER BY account_id ASC
        `).bind(requestedUserId, requestedUserId).all();

        const accounts = (accountsResult.results || []).map(acc => {
            const normalizedType = normalizeAccountType(acc.account_type);
            return {
                ...acc,
                account_type: normalizedType,
                currency: normalizedType === '해외주식' ? 'USD' : 'KRW'
            };
        });

        return jsonResponse({
            success: true,
            user_id: requestedUserId,
            accounts
        });
    } catch (err) {
        return jsonResponse({ success: false, error: '계좌 목록 조회 오류: ' + err.message }, 500);
    }
}

// 2. 신규 계좌 개설 (POST /api/accounts)
export async function onRequestPost(context) {
    const { request, env } = context;

    // 1. 세션 쿠키에서 user_id 추출
    const cookieHeader = request.headers.get('Cookie') || '';
    const cookies = Object.fromEntries(
        cookieHeader.split(';').map(c => {
            const [k, ...v] = c.trim().split('=');
            return [k, v.join('=')];
        })
    );

    const token = cookies['auth_token'];
    if (!token) {
        return new Response(JSON.stringify({ success: false, error: '로그인이 필요합니다.' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json; charset=UTF-8' }
        });
    }

    let currentUserId = '';
    try {
        const decoded = decodeURIComponent(escape(atob(token)));
        const session = JSON.parse(decoded);
        currentUserId = session.user_id;
    } catch (_) {
        return new Response(JSON.stringify({ success: false, error: '세션 정보가 올바르지 않습니다.' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json; charset=UTF-8' }
        });
    }

    try {
        const db = env.DB;
        const body = await request.json();
        const { account_name, broker, account_type } = body;

        // 2. 계좌명 유효성 검사 (텍스트 직접 입력 필수)
        if (!account_name || !account_name.trim()) {
            return new Response(JSON.stringify({ success: false, error: '계좌명을 입력해 주세요.' }), {
                status: 400,
                headers: { 'Content-Type': 'application/json; charset=UTF-8' }
            });
        }

        const trimmedName = account_name.trim();
        const rawBroker = (broker && broker.trim()) ? broker.trim() : '증권사';
        const inputBroker = ALLOWED_BROKERS.includes(rawBroker) ? rawBroker : '증권사';

        const validTypes = ACCOUNT_TYPES_BY_BROKER[inputBroker] || ACCOUNT_TYPES_BY_BROKER['증권사'];
        const normalizedType = normalizeAccountType(account_type);
        const inputType = validTypes.includes(normalizedType) ? normalizedType : validTypes[0];

        // 3. 리밸런싱 자동 연동 대상 판별 (증권사의 일반계좌, ISA, 연금저축, IRP)
        const isRebalanceEligible = (inputBroker === '증권사') && REBALANCE_ELIGIBLE_TYPES.includes(inputType);
        const strategy = isRebalanceEligible
            ? '밴드 리밸런싱'
            : (inputType === 'CMA' ? 'CMA 현금 관리' : '예수금/예적금 관리');

        // 4. 고유한 account_id 생성 (사용자ID_고유시간값)
        const account_id = `${currentUserId.toUpperCase()}_ACC_${Date.now().toString(36).toUpperCase()}`;

        // 5. accounts 테이블에 신규 계좌 영구 등록 (+ 리밸런싱 대상은 기본 rebalance_settings 자동 생성)
        const statements = [
            db.prepare(`
                INSERT INTO accounts (account_id, account_name, broker, account_type, strategy, cash_balance, user_id)
                VALUES (?, ?, ?, ?, ?, 0, ?)
            `).bind(account_id, trimmedName, inputBroker, inputType, strategy, currentUserId)
        ];

        if (isRebalanceEligible) {
            statements.push(
                db.prepare(`
                    INSERT INTO rebalance_settings (account_id, ticker, target_weight, band_min, band_max)
                    VALUES (?, 'CASH', 10.0, 8.0, 12.0)
                    ON CONFLICT(account_id, ticker) DO NOTHING
                `).bind(account_id)
            );
        }

        await db.batch(statements);

        return new Response(JSON.stringify({
            success: true,
            message: `'${trimmedName}' 계좌가 성공적으로 개설되었습니다!`,
            account: {
                account_id,
                account_name: trimmedName,
                broker: inputBroker,
                account_type: inputType,
                currency: inputType === '해외주식' ? 'USD' : 'KRW',
                strategy,
                rebalance_enabled: isRebalanceEligible,
                cash_balance: 0
            }
        }), {
            headers: { 'Content-Type': 'application/json; charset=UTF-8' }
        });

    } catch (err) {
        return new Response(JSON.stringify({ success: false, error: '계좌 추가 오류: ' + err.message }), {
            status: 500,
            headers: { 'Content-Type': 'application/json; charset=UTF-8' }
        });
    }
}

// 3. 계좌명 수정 (PUT /api/accounts)
export async function onRequestPut(context) {
    const { request, env } = context;
    const auth = verifySession(request);
    if (!auth.valid) {
        return jsonResponse({ success: false, error: auth.error }, auth.status);
    }

    try {
        const db = env.DB;
        const actor = await resolveCurrentUser(db, auth.session);
        if (!actor.ok) {
            return jsonResponse({ success: false, error: actor.error }, actor.status);
        }

        const body = await request.json().catch(() => ({}));
        const accountId = String(body.account_id || '').trim();
        const trimmedName = String(body.account_name || '').trim();
        const targetUserId = body.user_id ? String(body.user_id).trim() : '';

        if (!accountId) {
            return jsonResponse({ success: false, error: '수정할 계좌 ID가 누락되었습니다.' }, 400);
        }
        if (!trimmedName) {
            return jsonResponse({ success: false, error: '계좌명을 입력해 주세요.' }, 400);
        }
        if (trimmedName.length > 60) {
            return jsonResponse({ success: false, error: '계좌명은 60자 이내로 입력해 주세요.' }, 400);
        }

        const account = await db.prepare(`
            SELECT account_id, account_name, broker, account_type, strategy, cash_balance,
                   COALESCE(user_id, 'antmaster84') AS owner_user_id
            FROM accounts
            WHERE account_id = ?
        `).bind(accountId).first();

        if (!account) {
            return jsonResponse({ success: false, error: '존재하지 않는 계좌입니다.' }, 404);
        }

        if (!actor.isAdmin && account.owner_user_id !== actor.user.user_id) {
            return jsonResponse({ success: false, error: '본인 소유의 계좌만 수정할 수 있습니다.' }, 403);
        }
        if (targetUserId && account.owner_user_id !== targetUserId) {
            return jsonResponse({ success: false, error: '계좌 소유자 정보가 일치하지 않습니다.' }, 403);
        }

        await db.prepare(
            "UPDATE accounts SET account_name = ? WHERE account_id = ?"
        ).bind(trimmedName, accountId).run();

        const normalizedType = normalizeAccountType(account.account_type);
        return jsonResponse({
            success: true,
            message: `계좌명이 '${trimmedName}'(으)로 수정되었습니다.`,
            account: {
                account_id: account.account_id,
                account_name: trimmedName,
                broker: account.broker,
                account_type: normalizedType,
                currency: normalizedType === '해외주식' ? 'USD' : 'KRW',
                strategy: account.strategy,
                cash_balance: account.cash_balance,
                user_id: account.owner_user_id
            }
        });
    } catch (err) {
        return jsonResponse({ success: false, error: '계좌명 수정 오류: ' + err.message }, 500);
    }
}

// 4. 계좌 및 연관 데이터 일괄 삭제 (DELETE /api/accounts?account_id=...&user_id=...)
export async function onRequestDelete(context) {
    const { request, env } = context;
    const auth = verifySession(request);
    if (!auth.valid) {
        return jsonResponse({ success: false, error: auth.error }, auth.status);
    }

    try {
        const db = env.DB;
        const actor = await resolveCurrentUser(db, auth.session);
        if (!actor.ok) {
            return jsonResponse({ success: false, error: actor.error }, actor.status);
        }

        const url = new URL(request.url);
        const accountId = String(url.searchParams.get('account_id') || '').trim();
        const targetUserId = String(url.searchParams.get('user_id') || '').trim();

        if (!accountId) {
            return jsonResponse({ success: false, error: '삭제할 account_id 파라미터가 누락되었습니다.' }, 400);
        }

        const account = await db.prepare(`
            SELECT account_id, account_name, COALESCE(user_id, 'antmaster84') AS owner_user_id
            FROM accounts
            WHERE account_id = ?
        `).bind(accountId).first();

        if (!account) {
            return jsonResponse({ success: false, error: '존재하지 않는 계좌입니다.' }, 404);
        }

        if (!actor.isAdmin && account.owner_user_id !== actor.user.user_id) {
            return jsonResponse({ success: false, error: '본인 소유의 계좌만 삭제할 수 있습니다.' }, 403);
        }
        if (targetUserId && account.owner_user_id !== targetUserId) {
            return jsonResponse({ success: false, error: '계좌 소유자 정보가 일치하지 않습니다.' }, 403);
        }

        const statements = [
            db.prepare("DELETE FROM holdings WHERE account_id = ?").bind(accountId),
            db.prepare("DELETE FROM trade_logs WHERE account_id = ?").bind(accountId),
            db.prepare("DELETE FROM rebalance_settings WHERE account_id = ?").bind(accountId),
            db.prepare("DELETE FROM daily_snapshots WHERE account_id = ?").bind(accountId),
            db.prepare("DELETE FROM accounts WHERE account_id = ?").bind(accountId)
        ];

        await db.batch(statements);

        // 계좌 삭제 직후 오늘(KST) {owner_user_id}_ALL 스냅샷을 남은 계좌 기준으로 재계산·갱신 (과거 이력 보존)
        try {
            await refreshUserTodayAllSnapshot(db, account.owner_user_id, { ctx: context });
        } catch (snapErr) {
            console.error('계좌 삭제 후 오늘 ALL 스냅샷 갱신 오류:', snapErr.message);
        }

        return jsonResponse({
            success: true,
            message: `'${account.account_name}' 계좌 및 관련 데이터(보유 종목, 거래 기록, 리밸런싱 설정, 일별 스냅샷)가 모두 삭제되었습니다.`,
            deleted_account_id: accountId,
            owner_user_id: account.owner_user_id
        });
    } catch (err) {
        return jsonResponse({ success: false, error: '계좌 삭제 오류: ' + err.message }, 500);
    }
}