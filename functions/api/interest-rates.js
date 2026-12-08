// functions/api/interest-rates.js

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

function getKstNow() {
    return new Date(Date.now() + 9 * 60 * 60 * 1000);
}

function getKstDateString() {
    return getKstNow().toISOString().slice(0, 10);
}

function getKstDateTimeString() {
    return getKstNow().toISOString().slice(0, 19).replace('T', ' ');
}

async function ensureInterestRatesTable(db) {
    await db.prepare(`
        CREATE TABLE IF NOT EXISTS account_interest_rates (
            account_id TEXT PRIMARY KEY,
            product_name TEXT,
            annual_rate REAL NOT NULL,
            base_rate REAL,
            tax_rate REAL DEFAULT 15.4,
            source_type TEXT,
            rate_as_of TEXT,
            updated_at TEXT
        )
    `).run();

    const todayKst = getKstDateString();
    const nowKst = getKstDateTimeString();

    await db.batch([
        db.prepare(`
            INSERT INTO account_interest_rates (
                account_id, product_name, annual_rate, base_rate, tax_rate, source_type, rate_as_of, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(account_id) DO NOTHING
        `).bind('SAMSUNG_CMA', '삼성증권 CMA-MMW', 3.07, null, 15.4, 'manual', todayKst, nowKst),
        db.prepare(`
            INSERT INTO account_interest_rates (
                account_id, product_name, annual_rate, base_rate, tax_rate, source_type, rate_as_of, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(account_id) DO NOTHING
        `).bind('WELCOME_PARK', '웰컴 주거래통장', 3.30, 0.80, 15.4, 'manual', todayKst, nowKst)
    ]);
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
    if (!token) {
        return { valid: false, error: '인증 세션이 없습니다. 로그인해 주세요.', status: 401 };
    }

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

// 1. 계좌별 현재 적용 금리 조회 (GET /api/interest-rates?account_id=...)
export async function onRequestGet(context) {
    const { request, env } = context;

    try {
        const db = env.DB;
        await ensureInterestRatesTable(db);

        const url = new URL(request.url);
        const accountId = String(url.searchParams.get('account_id') || '').trim();

        const rowsRes = await db.prepare(`
            SELECT account_id, product_name, annual_rate, base_rate,
                   COALESCE(tax_rate, 15.4) AS tax_rate,
                   source_type, rate_as_of, updated_at
            FROM account_interest_rates
            ORDER BY account_id ASC
        `).all();

        const rates = rowsRes.results || [];
        const matched = accountId
            ? rates.find(r => r.account_id === accountId) || null
            : null;

        return jsonResponse({
            success: true,
            rates,
            rate: matched,
            serverTimeKst: getKstDateTimeString()
        });
    } catch (err) {
        return jsonResponse({
            success: false,
            error: '금리 정보 조회 오류: ' + err.message
        }, 500);
    }
}

// 2. 계좌 금리 수동 등록/수정 (PUT /api/interest-rates) - 신규 예금/CMA 계좌 확장용
export async function onRequestPut(context) {
    const { request, env } = context;
    const auth = verifySession(request);
    if (!auth.valid) {
        return jsonResponse({ success: false, error: auth.error }, auth.status);
    }

    try {
        const db = env.DB;
        const dbUser = await db.prepare(
            "SELECT user_id, status FROM users WHERE user_id = ?"
        ).bind(auth.session.user_id).first();

        if (!dbUser) {
            return jsonResponse({ success: false, error: '유효하지 않은 사용자 세션입니다.' }, 401);
        }
        if (dbUser.status === 'BLOCKED') {
            return jsonResponse({ success: false, error: '정지(차단)된 계정은 접근할 수 없습니다.' }, 403);
        }

        await ensureInterestRatesTable(db);

        const body = await request.json().catch(() => ({}));
        const accountId = String(body.account_id || '').trim();
        const productName = body.product_name !== undefined ? String(body.product_name || '').trim() : null;
        const annualRate = Number(body.annual_rate);
        const baseRate = (body.base_rate !== undefined && body.base_rate !== null && body.base_rate !== '')
            ? Number(body.base_rate)
            : null;
        const taxRate = (body.tax_rate !== undefined && body.tax_rate !== null && body.tax_rate !== '')
            ? Number(body.tax_rate)
            : 15.4;
        const sourceType = String(body.source_type || 'manual').trim() || 'manual';
        const rateAsOf = String(body.rate_as_of || getKstDateString()).trim();
        const updatedAt = getKstDateTimeString();

        if (!accountId) {
            return jsonResponse({ success: false, error: 'account_id가 필요합니다.' }, 400);
        }
        if (!Number.isFinite(annualRate) || annualRate <= 0 || annualRate > 50) {
            return jsonResponse({ success: false, error: 'annual_rate는 0 초과 50 이하의 숫자여야 합니다.' }, 400);
        }
        if (baseRate !== null && (!Number.isFinite(baseRate) || baseRate < 0 || baseRate > 50)) {
            return jsonResponse({ success: false, error: 'base_rate가 올바르지 않습니다.' }, 400);
        }
        if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate >= 100) {
            return jsonResponse({ success: false, error: 'tax_rate가 올바르지 않습니다.' }, 400);
        }

        await db.prepare(`
            INSERT INTO account_interest_rates (
                account_id, product_name, annual_rate, base_rate, tax_rate, source_type, rate_as_of, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(account_id) DO UPDATE SET
                product_name = COALESCE(excluded.product_name, account_interest_rates.product_name),
                annual_rate = excluded.annual_rate,
                base_rate = excluded.base_rate,
                tax_rate = excluded.tax_rate,
                source_type = excluded.source_type,
                rate_as_of = excluded.rate_as_of,
                updated_at = excluded.updated_at
        `).bind(accountId, productName, annualRate, baseRate, taxRate, sourceType, rateAsOf, updatedAt).run();

        const saved = await db.prepare(`
            SELECT account_id, product_name, annual_rate, base_rate,
                   COALESCE(tax_rate, 15.4) AS tax_rate,
                   source_type, rate_as_of, updated_at
            FROM account_interest_rates
            WHERE account_id = ?
        `).bind(accountId).first();

        return jsonResponse({
            success: true,
            message: `'${accountId}' 금리 정보가 저장되었습니다.`,
            rate: saved
        });
    } catch (err) {
        return jsonResponse({
            success: false,
            error: '금리 정보 저장 오류: ' + err.message
        }, 500);
    }
}
