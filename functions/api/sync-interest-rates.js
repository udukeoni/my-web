// functions/api/sync-interest-rates.js
import { verifyCronOrAdmin } from '../_utils/auth.js';

function jsonResponse(body, status = 200) {
    return new Response(JSON.stringify(body), {
        status,
        headers: {
            'Content-Type': 'application/json; charset=UTF-8',
            'Cache-Control': 'no-cache'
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

function isValidRate(val, min = 0.01, max = 20.0) {
    return typeof val === 'number' && Number.isFinite(val) && val >= min && val <= max;
}

async function fetchHtmlWithTimeout(url, timeoutMs = 8000) {
    const res = await fetch(url, {
        headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            'Accept': 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
            'Accept-Language': 'ko-KR,ko;q=0.9,en-US;q=0.8'
        },
        signal: AbortSignal.timeout(timeoutMs)
    });

    if (!res.ok) {
        throw new Error(`HTTP ${res.status} (${url})`);
    }
    return await res.text();
}

// 삼성증권 CMA-MMW 금리 스크래핑 시도 (실패 시 예외 발생 -> stale-cache 유지)
async function fetchSamsungCmaRate() {
    const html = await fetchHtmlWithTimeout('https://www.samsungpop.com/mbw/cs/cmaRate.do');
    const match = html.match(/MMW[^0-9]{0,80}?(\d{1,2}\.\d{1,2})\s*%/i);
    if (!match) {
        throw new Error('삼성증권 CMA-MMW 금리 패턴을 찾지 못했습니다.');
    }
    const annualRate = Number(match[1]);
    if (!isValidRate(annualRate)) {
        throw new Error(`유효하지 않은 CMA 금리 값: ${match[1]}`);
    }
    return {
        annual_rate: annualRate,
        base_rate: null,
        source_type: 'samsungpop'
    };
}

// 웰컴저축은행 웰컴 주거래통장 금리 스크래핑 시도 (실패 시 예외 발생 -> stale-cache 유지)
async function fetchWelcomeParkRate() {
    const html = await fetchHtmlWithTimeout('https://www.welcomebank.co.kr/ib20/mnu/WBKPRD010101');
    const maxMatch = html.match(/최고[^0-9]{0,40}?연?\s*(\d{1,2}\.\d{1,2})\s*%/);
    const baseMatch = html.match(/기본[^0-9]{0,40}?연?\s*(\d{1,2}\.\d{1,2})\s*%/);
    if (!maxMatch) {
        throw new Error('웰컴 주거래통장 최고금리 패턴을 찾지 못했습니다.');
    }
    const annualRate = Number(maxMatch[1]);
    const baseRate = baseMatch ? Number(baseMatch[1]) : null;
    if (!isValidRate(annualRate)) {
        throw new Error(`유효하지 않은 웰컴 주거래통장 금리 값: ${maxMatch[1]}`);
    }
    return {
        annual_rate: annualRate,
        base_rate: isValidRate(baseRate, 0, 20) ? baseRate : null,
        source_type: 'welcomebank'
    };
}

// 계좌 ID별 외부 금리 수집 전략 레지스트리 (추후 예금/CMA 계좌 추가 시 확장)
const RATE_FETCHERS = {
    SAMSUNG_CMA: fetchSamsungCmaRate,
    WELCOME_PARK: fetchWelcomeParkRate
};

async function ensureTableAndDefaults(db) {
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

// 1일 1회 정기 금리 동기화 (POST /api/sync-interest-rates)
export async function onRequestPost(context) {
    const { env } = context;
    const cronAuth = await verifyCronOrAdmin(context);
    if (!cronAuth.ok) {
        return jsonResponse({ success: false, error: cronAuth.error }, cronAuth.status);
    }

    try {
        const db = env.DB;
        await ensureTableAndDefaults(db);

        const existingRes = await db.prepare(`
            SELECT account_id, product_name, annual_rate, base_rate,
                   COALESCE(tax_rate, 15.4) AS tax_rate,
                   source_type, rate_as_of, updated_at
            FROM account_interest_rates
            ORDER BY account_id ASC
        `).all();

        const rows = existingRes.results || [];
        const todayKst = getKstDateString();
        const nowKst = getKstDateTimeString();
        const results = [];
        const errors = [];

        for (const row of rows) {
            const fetcher = RATE_FETCHERS[row.account_id];
            if (!fetcher) {
                // 외부 스크래핑 전략이 없는 수동/신규 계좌는 기존 D1 금리 그대로 유지
                results.push({
                    account_id: row.account_id,
                    status: 'kept_manual',
                    annual_rate: row.annual_rate,
                    rate_as_of: row.rate_as_of
                });
                continue;
            }

            try {
                const fetched = await fetcher();
                await db.prepare(`
                    UPDATE account_interest_rates
                    SET annual_rate = ?,
                        base_rate = COALESCE(?, base_rate),
                        source_type = ?,
                        rate_as_of = ?,
                        updated_at = ?
                    WHERE account_id = ?
                `).bind(
                    fetched.annual_rate,
                    fetched.base_rate,
                    fetched.source_type,
                    todayKst,
                    nowKst,
                    row.account_id
                ).run();

                results.push({
                    account_id: row.account_id,
                    status: 'updated',
                    annual_rate: fetched.annual_rate,
                    base_rate: fetched.base_rate ?? row.base_rate,
                    source_type: fetched.source_type,
                    rate_as_of: todayKst,
                    updated_at: nowKst
                });
            } catch (fetchErr) {
                // 외부 조회 실패/야간 접속 불가 시 기존 D1 금리 유지(stale-cache) 및 오류 로그만 기록
                console.error(`[sync-interest-rates] ${row.account_id} 동기화 실패 (기존 금리 유지):`, fetchErr.message);
                errors.push({
                    account_id: row.account_id,
                    message: fetchErr.message
                });
                results.push({
                    account_id: row.account_id,
                    status: 'stale_cached',
                    annual_rate: row.annual_rate,
                    base_rate: row.base_rate,
                    rate_as_of: row.rate_as_of,
                    updated_at: row.updated_at
                });
            }
        }

        return jsonResponse({
            success: true,
            stale: errors.length > 0,
            syncedAtKst: nowKst,
            results,
            errors
        });
    } catch (err) {
        console.error('[sync-interest-rates] 치명적 오류:', err.message);
        return jsonResponse({
            success: false,
            error: err.message
        }, 200);
    }
}
