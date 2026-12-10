// functions/_utils/dividends.js
// ------------------------------------------------------------------
// 배당/분배금 이력 수집 및 D1 캐시 공용 모듈 (Pages Functions 전용)
//
//  - 국내 종목/ETF: 네이버 증권 API 우선 -> Yahoo(.KS/.KQ) 보조 -> trade_logs 역산 폴백
//  - 해외 종목/ETF: Yahoo Finance (events=div) -> trade_logs 역산 폴백
//  - 외부 장애/실패 시: 오류 로그만 남기고 기존 D1 캐시(stale-cache)를 유지·반환
// ------------------------------------------------------------------
import { isKrxTicker, kstDateTimeString, normalizeTickers } from './quotes.js';

const FETCH_TIMEOUT_MS = 6000;
const MAX_CONCURRENCY = 4;
export const DEFAULT_DIVIDEND_TTL_SEC = 24 * 60 * 60; // 24시간

let dividendTableReady = false;

export async function ensureDividendHistoryTable(db) {
    if (dividendTableReady || !db) return;
    await db.prepare(`
        CREATE TABLE IF NOT EXISTS dividend_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ticker TEXT NOT NULL,
            market TEXT NOT NULL,
            pay_month INTEGER NOT NULL,
            ex_date TEXT,
            pay_date TEXT,
            event_date TEXT NOT NULL,
            dps REAL NOT NULL,
            currency TEXT NOT NULL,
            source TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            UNIQUE (ticker, event_date, source)
        )
    `).run();
    await db.prepare(`
        CREATE INDEX IF NOT EXISTS idx_dividend_history_ticker_month
        ON dividend_history (ticker, pay_month)
    `).run();
    dividendTableReady = true;
}

function parseDateStr(val) {
    if (val === null || val === undefined || val === '') return null;
    if (typeof val === 'number' && Number.isFinite(val)) {
        const ms = val > 1e12 ? val : val * 1000;
        const kst = new Date(ms + 9 * 3600 * 1000);
        if (!Number.isNaN(kst.getTime())) return kst.toISOString().slice(0, 10);
        return null;
    }
    const raw = String(val).trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
    if (/^\d{4}[./]\d{1,2}[./]\d{1,2}$/.test(raw)) {
        const [y, m, d] = raw.split(/[./]/);
        return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
    }
    if (/^\d{8}$/.test(raw)) {
        return `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
    }
    return null;
}

function parsePositiveNumber(val) {
    if (val === null || val === undefined || val === '') return null;
    if (typeof val === 'number') return Number.isFinite(val) && val > 0 ? val : null;
    const cleaned = String(val).replace(/[,원$\s]/g, '');
    const num = Number(cleaned);
    return Number.isFinite(num) && num > 0 ? num : null;
}

function parseKstUpdatedAtMs(str) {
    if (!str) return 0;
    const iso = String(str).trim().replace(' ', 'T') + '+09:00';
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? ms : 0;
}

function buildRecord({ ticker, market, exDate, payDate, dps, currency, source }) {
    const ex = parseDateStr(exDate);
    const pay = parseDateStr(payDate);
    const eventDate = pay || ex;
    const val = parsePositiveNumber(dps);
    if (!eventDate || !val) return null;

    const payMonth = Number(eventDate.slice(5, 7));
    if (!Number.isInteger(payMonth) || payMonth < 1 || payMonth > 12) return null;

    return {
        ticker,
        market,
        pay_month: payMonth,
        ex_date: ex,
        pay_date: pay,
        event_date: eventDate,
        dps: Number(val.toFixed(6)),
        currency,
        source
    };
}

async function fetchJsonWithTimeout(url, headers = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
        const res = await fetch(url, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                'Accept': 'application/json, text/plain, */*',
                ...headers
            },
            signal: controller.signal
        });
        if (!res.ok) return { ok: false, status: res.status, data: null };
        const data = await res.json();
        return { ok: true, status: res.status, data };
    } finally {
        clearTimeout(timer);
    }
}

// ------------------------------------------------------------------
// 1. 국내 종목/ETF: 네이버 증권 분배금/배당 이력
// ------------------------------------------------------------------
function extractNaverDividendList(data) {
    if (!data) return [];
    if (Array.isArray(data)) return data;
    const candidates = [
        data.dividendInfos,
        data.etfDividendInfos,
        data.distributions,
        data.list,
        data.datas,
        data.result?.dividendInfos,
        data.result?.list
    ];
    for (const arr of candidates) {
        if (Array.isArray(arr) && arr.length > 0) return arr;
    }
    return [];
}

export async function fetchNaverDividends(ticker) {
    const endpoints = [
        `https://m.stock.naver.com/api/stock/${encodeURIComponent(ticker)}/dividend`,
        `https://m.stock.naver.com/api/etf/${encodeURIComponent(ticker)}/dividend`
    ];
    const headers = { 'Referer': 'https://m.stock.naver.com/' };

    let lastError = null;
    for (const url of endpoints) {
        try {
            const res = await fetchJsonWithTimeout(url, headers);
            if (!res.ok) {
                if (res.status >= 500) lastError = new Error(`Naver HTTP ${res.status}`);
                continue;
            }
            const rawList = extractNaverDividendList(res.data);
            const records = [];
            for (const item of rawList) {
                if (!item || typeof item !== 'object') continue;
                const rec = buildRecord({
                    ticker,
                    market: 'KR',
                    exDate: item.exDividendDate ?? item.exDate ?? item.baseDate ?? item.stdDate ?? item.recordDate ?? item.lockDate,
                    payDate: item.payDate ?? item.paymentDate ?? item.dividendPayDate ?? item.payDt,
                    dps: item.dividend ?? item.cashDividend ?? item.dps ?? item.distribution ?? item.amt ?? item.amount ?? item.dividendAmount,
                    currency: 'KRW',
                    source: 'naver'
                });
                if (rec) records.push(rec);
            }
            if (records.length > 0) return records;
        } catch (err) {
            lastError = err;
        }
    }

    if (lastError) throw lastError;
    return [];
}

// ------------------------------------------------------------------
// 2. 해외(및 국내 보조): Yahoo Finance events=div
// ------------------------------------------------------------------
function toYahooSymbols(ticker, market) {
    const clean = String(ticker || '').trim().toUpperCase();
    if (market === 'KR') {
        return [`${clean}.KS`, `${clean}.KQ`];
    }
    return [clean.replace(/\./g, '-')];
}

export async function fetchYahooDividends(ticker, { market = 'US', years = 3 } = {}) {
    const nowSec = Math.floor(Date.now() / 1000);
    const period1 = nowSec - years * 365 * 24 * 3600;
    const symbols = toYahooSymbols(ticker, market);
    const hosts = ['query1.finance.yahoo.com', 'query2.finance.yahoo.com'];

    let lastError = null;
    for (const symbol of symbols) {
        for (const host of hosts) {
            const url = `https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?period1=${period1}&period2=${nowSec}&interval=1d&events=div`;
            try {
                const res = await fetchJsonWithTimeout(url);
                if (!res.ok) {
                    if (res.status !== 404) lastError = new Error(`Yahoo HTTP ${res.status} (${symbol})`);
                    continue;
                }
                const result = res.data?.chart?.result?.[0];
                if (!result) continue;

                const divMap = result.events?.dividends;
                if (!divMap || typeof divMap !== 'object') {
                    // 정상 응답이지만 배당 이력이 없는 종목 (무배당 등)
                    return [];
                }

                const metaCurrency = String(result.meta?.currency || '').trim().toUpperCase();
                const currency = metaCurrency || (market === 'KR' ? 'KRW' : 'USD');

                const records = [];
                for (const entry of Object.values(divMap)) {
                    if (!entry) continue;
                    const rec = buildRecord({
                        ticker,
                        market,
                        exDate: entry.date,
                        payDate: null,
                        dps: entry.amount,
                        currency,
                        source: 'yahoo'
                    });
                    if (rec) records.push(rec);
                }
                return records;
            } catch (err) {
                lastError = err;
            }
        }
    }

    if (lastError) throw lastError;
    return [];
}

// ------------------------------------------------------------------
// 3. D1 trade_logs 역산 폴백 (신규·특수·외부 미제공 종목용)
// ------------------------------------------------------------------
export async function deriveDividendsFromTradeLogs(db, ticker) {
    if (!db) return [];
    const market = isKrxTicker(ticker) ? 'KR' : 'US';

    const divRes = await db.prepare(`
        SELECT trade_date, quantity, unit_price, settle_amount
        FROM trade_logs
        WHERE UPPER(ticker) = ?
          AND trade_type IN ('분배금', '배당금')
        ORDER BY trade_date DESC
    `).bind(ticker).all();

    const divRows = divRes.results || [];
    if (divRows.length === 0) return [];

    // 보유 수량 미기재 배당건 역산을 위해 매수/매도 원장 및 현재 보유 수량 조회
    const [txRes, holdRes] = await Promise.all([
        db.prepare(`
            SELECT trade_date, trade_type, quantity
            FROM trade_logs
            WHERE UPPER(ticker) = ?
              AND trade_type IN ('매수', '매도')
            ORDER BY trade_date ASC
        `).bind(ticker).all(),
        db.prepare(`
            SELECT COALESCE(SUM(quantity), 0) AS total_qty
            FROM holdings
            WHERE UPPER(ticker) = ?
        `).bind(ticker).first()
    ]);

    const txRows = txRes.results || [];
    const currentHoldingQty = Number(holdRes?.total_qty || 0);

    const calcQtyAtDate = (targetDate) => {
        let qty = 0;
        for (const tx of txRows) {
            if (String(tx.trade_date) > targetDate) break;
            const q = Number(tx.quantity || 0);
            if (tx.trade_type === '매수') qty += q;
            else if (tx.trade_type === '매도') qty -= q;
        }
        return qty > 0 ? qty : currentHoldingQty;
    };

    const records = [];
    for (const row of divRows) {
        const tradeDate = parseDateStr(row.trade_date);
        if (!tradeDate) continue;

        let dps = parsePositiveNumber(row.unit_price);
        if (!dps) {
            const settle = parsePositiveNumber(row.settle_amount);
            const rowQty = parsePositiveNumber(row.quantity);
            const effectiveQty = rowQty || calcQtyAtDate(tradeDate);
            if (settle && effectiveQty > 0) {
                dps = settle / effectiveQty;
            }
        }
        if (!dps) continue;

        const rec = buildRecord({
            ticker,
            market,
            exDate: null,
            payDate: tradeDate,
            dps,
            currency: 'KRW',
            source: 'trade_logs'
        });
        if (rec) records.push(rec);
    }

    return records;
}

// ------------------------------------------------------------------
// 4. D1 Upsert & 조회/요약
// ------------------------------------------------------------------
async function upsertDividendRows(db, rows, updatedAt) {
    if (!db || !rows || rows.length === 0) return;
    const stmt = db.prepare(`
        INSERT INTO dividend_history (
            ticker, market, pay_month, ex_date, pay_date, event_date, dps, currency, source, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(ticker, event_date, source) DO UPDATE SET
            market = excluded.market,
            pay_month = excluded.pay_month,
            ex_date = COALESCE(excluded.ex_date, dividend_history.ex_date),
            pay_date = COALESCE(excluded.pay_date, dividend_history.pay_date),
            dps = excluded.dps,
            currency = excluded.currency,
            updated_at = excluded.updated_at
    `);

    const batchSize = 50;
    for (let i = 0; i < rows.length; i += batchSize) {
        const chunk = rows.slice(i, i + batchSize);
        await db.batch(chunk.map(r => stmt.bind(
            r.ticker,
            r.market,
            r.pay_month,
            r.ex_date,
            r.pay_date,
            r.event_date,
            r.dps,
            r.currency,
            r.source,
            updatedAt
        )));
    }
}

async function runWithConcurrency(items, limit, worker) {
    const results = new Array(items.length);
    let cursor = 0;
    const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (cursor < items.length) {
            const idx = cursor++;
            results[idx] = await worker(items[idx], idx);
        }
    });
    await Promise.all(runners);
    return results;
}

async function refreshTickerDividends(db, ticker, cachedRows, updatedAt) {
    const isKrx = isKrxTicker(ticker);
    let externalError = null;
    let fetched = [];

    if (isKrx) {
        try {
            fetched = await fetchNaverDividends(ticker);
        } catch (err) {
            externalError = err;
            console.error(`[dividends] Naver 조회 실패 (${ticker}):`, err.message);
        }

        if (fetched.length === 0) {
            try {
                const yahooKr = await fetchYahooDividends(ticker, { market: 'KR' });
                if (yahooKr.length > 0) {
                    fetched = yahooKr;
                    externalError = null;
                }
            } catch (err) {
                externalError = externalError || err;
                console.error(`[dividends] Yahoo KR 보조 조회 실패 (${ticker}):`, err.message);
            }
        }
    } else {
        try {
            fetched = await fetchYahooDividends(ticker, { market: 'US' });
        } catch (err) {
            externalError = err;
            console.error(`[dividends] Yahoo US 조회 실패 (${ticker}):`, err.message);
        }
    }

    // 외부 데이터가 부족/없거나 실패 시 trade_logs 역산 폴백 시도
    if (fetched.length === 0) {
        // 외부 호출 장애 발생 + 기존 D1 캐시가 이미 있으면 stale-cache 그대로 유지
        if (externalError && cachedRows.length > 0) {
            return { rows: cachedRows, status: 'stale', error: externalError.message };
        }

        try {
            const fallbackRows = await deriveDividendsFromTradeLogs(db, ticker);
            if (fallbackRows.length > 0) {
                await upsertDividendRows(db, fallbackRows, updatedAt);
                return {
                    rows: fallbackRows.map(r => ({ ...r, updated_at: updatedAt })),
                    status: 'fallback',
                    error: externalError ? externalError.message : null
                };
            }
        } catch (err) {
            console.error(`[dividends] trade_logs 역산 실패 (${ticker}):`, err.message);
        }

        if (cachedRows.length > 0) {
            return { rows: cachedRows, status: 'stale', error: externalError ? externalError.message : null };
        }
        return {
            rows: [],
            status: externalError ? 'failed' : 'empty',
            error: externalError ? externalError.message : null
        };
    }

    await upsertDividendRows(db, fetched, updatedAt);
    return {
        rows: fetched.map(r => ({ ...r, updated_at: updatedAt })),
        status: 'live',
        error: null
    };
}

function summarizeTickerRows(ticker, rows, stale = false) {
    const sorted = [...rows].sort((a, b) => String(b.event_date).localeCompare(String(a.event_date)));
    const byMonth = {};
    const sources = new Set();

    for (const r of sorted) {
        sources.add(r.source);
        const m = Number(r.pay_month);
        if (!byMonth[m]) {
            byMonth[m] = { count: 0, sumDps: 0, latestDps: r.dps, latestDate: r.event_date };
        }
        byMonth[m].count += 1;
        byMonth[m].sumDps += Number(r.dps);
    }

    for (const m of Object.keys(byMonth)) {
        const entry = byMonth[m];
        entry.avgDps = Number((entry.sumDps / entry.count).toFixed(6));
        delete entry.sumDps;
    }

    const latest = sorted[0] || null;
    return {
        ticker,
        market: latest ? latest.market : (isKrxTicker(ticker) ? 'KR' : 'US'),
        currency: latest ? latest.currency : (isKrxTicker(ticker) ? 'KRW' : 'USD'),
        totalRecords: sorted.length,
        latestEventDate: latest ? latest.event_date : null,
        latestDps: latest ? latest.dps : null,
        sources: [...sources],
        stale,
        updatedAt: latest ? latest.updated_at : null,
        byMonth
    };
}

export async function getDividends({
    db,
    tickers,
    force = false,
    ttlSec = DEFAULT_DIVIDEND_TTL_SEC
}) {
    await ensureDividendHistoryTable(db);

    const { valid, invalid } = normalizeTickers(tickers);
    const now = new Date();
    const nowMs = now.getTime();
    const updatedAt = kstDateTimeString(now);

    const cachedByTicker = new Map();
    if (db && valid.length > 0) {
        const chunkSize = 50;
        for (let i = 0; i < valid.length; i += chunkSize) {
            const chunk = valid.slice(i, i + chunkSize);
            const placeholders = chunk.map(() => '?').join(',');
            const res = await db.prepare(`
                SELECT ticker, market, pay_month, ex_date, pay_date, event_date, dps, currency, source, updated_at
                FROM dividend_history
                WHERE ticker IN (${placeholders})
                ORDER BY event_date DESC
            `).bind(...chunk).all();

            for (const row of (res.results || [])) {
                if (!cachedByTicker.has(row.ticker)) cachedByTicker.set(row.ticker, []);
                cachedByTicker.get(row.ticker).push(row);
            }
        }
    }

    const toRefresh = [];
    const dividends = {};
    const summary = {};
    const stats = { cache: 0, live: 0, fallback: 0, stale: 0, empty: 0, failed: 0 };
    const failed = [];

    for (const t of valid) {
        const rows = cachedByTicker.get(t) || [];
        const latestUpdatedMs = rows.reduce((max, r) => Math.max(max, parseKstUpdatedAtMs(r.updated_at)), 0);
        const isFresh = !force && rows.length > 0 && (nowMs - latestUpdatedMs) < ttlSec * 1000;

        if (isFresh) {
            dividends[t] = rows;
            summary[t] = summarizeTickerRows(t, rows, false);
            stats.cache++;
        } else {
            toRefresh.push(t);
        }
    }

    if (toRefresh.length > 0) {
        const refreshed = await runWithConcurrency(toRefresh, MAX_CONCURRENCY, async (t) => {
            const cachedRows = cachedByTicker.get(t) || [];
            const outcome = await refreshTickerDividends(db, t, cachedRows, updatedAt);
            return { ticker: t, ...outcome };
        });

        for (const item of refreshed) {
            const { ticker, rows, status, error } = item;
            dividends[ticker] = rows;
            summary[ticker] = summarizeTickerRows(ticker, rows, status === 'stale');

            if (status === 'live') stats.live++;
            else if (status === 'fallback') stats.fallback++;
            else if (status === 'stale') {
                stats.stale++;
                if (error) failed.push({ ticker, error, staleUsed: true });
            } else if (status === 'failed') {
                stats.failed++;
                failed.push({ ticker, error: error || '조회 실패', staleUsed: false });
            } else {
                stats.empty++;
            }
        }
    }

    return {
        requested: valid.length,
        unsupported: invalid,
        dividends,
        summary,
        stats,
        failed,
        updatedAtKst: updatedAt
    };
}
