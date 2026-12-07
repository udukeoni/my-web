// functions/_utils/quotes.js
// ------------------------------------------------------------------
// 시세 조회 공용 모듈 (Pages Functions 전용, 라우트 아님)
//
//  ┌ L0  isolate 메모리 Map      : 같은 워커 인스턴스 내 초고속 재사용 (TTL 동일)
//  ├ L1  Cloudflare Cache API    : 데이터센터(colo) 단위 공유 캐시
//  │                               (*.pages.dev 등 Cache API 미지원 환경에서는 자동 무시)
//  ├ L2  D1 price_cache 테이블    : 전 세계 공통 영속 캐시 + 외부 장애 시 stale 대체값
//  └ L3  네이버 증권 모바일 API   : 캐시 미스일 때만 호출 (동일 종목 동시요청은 1회로 병합)
//
// TTL 은 KST 장 운영 상태에 따라 차등 적용 (getMarketSession 참고)
// ------------------------------------------------------------------

const NAVER_BASIC_URL = (ticker) => `https://m.stock.naver.com/api/stock/${ticker}/basic`;
const NAVER_AC_URL = (query) => `https://ac.stock.naver.com/ac?q=${encodeURIComponent(query)}&target=stock,index,ipo&q_enc=utf-8&r_enc=utf-8&st=111`;
const NAVER_FX_URL = 'https://api.stock.naver.com/marketindex/exchange/FX_USDKRW';
const EDGE_CACHE_ORIGIN = 'https://price-cache.internal/quote/';
const TICKER_RE = /^[0-9A-Z.\-]{1,12}$/;
export const KRX_TICKER_RE = /^[0-9]{5}[0-9A-Z]$/;
const OVERSEAS_OPEN_STATUSES = new Set(['OPEN', 'PRE', 'PRE_MARKET', 'AFTER', 'AFTER_MARKET']);
const FETCH_TIMEOUT_MS = 4500;
const MAX_CONCURRENCY = 8;

export const FX_TICKER = 'FX_USDKRW';
export const DEFAULT_FALLBACK_USD_KRW = 1350;

const overseasEndpointCache = new Map(); // ticker -> resolved Naver basic URL

// 강제 새로고침 시 연타 방지를 위한 최소 보호 시간(초) — 2초 이후 클릭은 즉시 외부 시세 재조회
export const FORCE_MIN_AGE_SEC = 2;

// 장 상태별 서버 캐시 TTL(초) 및 클라이언트 권장 폴링 주기(초, 0 = 폴링 중지)
export const SESSION_POLICY = {
    OPEN:    { ttl: 30,   poll: 30,   label: '장중' },
    PRE:     { ttl: 60,   poll: 60,   label: '장 시작 전' },
    POST:    { ttl: 60,   poll: 120,  label: '장 마감 정리' },
    CLOSED:  { ttl: 1800, poll: 0,    label: '장 마감' },
    WEEKEND: { ttl: 3600, poll: 0,    label: '주말 휴장' },
    HOLIDAY: { ttl: 1800, poll: 0,    label: '휴장일' }
};

const memoryCache = new Map();   // ticker -> quote
const inflight = new Map();      // ticker -> Promise<quote|null>
let priceCacheTableReady = false;

// ---------------------------------------------------------------
// 1. 시장 운영 시간 (KST, UTC+9 고정 / 서머타임 없음)
//    OPEN    : 평일 09:00 ~ 15:30
//    PRE     : 평일 08:30 ~ 09:00 (동시호가)
//    POST    : 평일 15:30 ~ 16:00 (종가 확정 구간)
//    CLOSED  : 평일 그 외 시간
//    WEEKEND : 토/일
// ---------------------------------------------------------------
export function isKrxTicker(ticker) {
    return KRX_TICKER_RE.test(String(ticker || '').trim().toUpperCase());
}

export function isOverseasOpenStatus(status) {
    return OVERSEAS_OPEN_STATUSES.has(String(status || '').trim().toUpperCase());
}

// 미국 동부시간(ET, 서머타임 자동 반영) 기준 미장 운영 구간 판별
//   OPEN     : 평일 09:30 ~ 16:00 ET (정규장)
//   EXTENDED : 평일 04:00 ~ 09:30, 16:00 ~ 20:00 ET (프리/애프터마켓)
//   CLOSED   : 그 외 시간 및 주말
export function getUsMarketSession(now = new Date()) {
    try {
        const parts = new Intl.DateTimeFormat('en-US', {
            timeZone: 'America/New_York',
            weekday: 'short',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false
        }).formatToParts(now);
        const get = (type) => (parts.find(p => p.type === type) || {}).value || '';
        const weekday = get('weekday');
        if (weekday === 'Sat' || weekday === 'Sun') return 'CLOSED';
        const hour = Number(get('hour')) % 24;
        const minute = Number(get('minute'));
        const totalMin = hour * 60 + minute;
        if (totalMin >= 9 * 60 + 30 && totalMin < 16 * 60) return 'OPEN';
        if ((totalMin >= 4 * 60 && totalMin < 9 * 60 + 30) || (totalMin >= 16 * 60 && totalMin < 20 * 60)) {
            return 'EXTENDED';
        }
        return 'CLOSED';
    } catch (_) {
        return 'CLOSED';
    }
}

export function getMarketSession(now = new Date()) {
    const kst = new Date(now.getTime() + 9 * 3600 * 1000);
    const day = kst.getUTCDay();
    const minutes = kst.getUTCHours() * 60 + kst.getUTCMinutes();

    if (day === 0 || day === 6) return 'WEEKEND';
    if (minutes >= 9 * 60 && minutes < 15 * 60 + 30) return 'OPEN';
    if (minutes >= 8 * 60 + 30 && minutes < 9 * 60) return 'PRE';
    if (minutes >= 15 * 60 + 30 && minutes < 16 * 60) return 'POST';
    return 'CLOSED';
}

export function kstDateTimeString(date = new Date()) {
    const kst = new Date(date.getTime() + 9 * 3600 * 1000);
    const pad = (n) => String(n).padStart(2, '0');
    return `${kst.getUTCFullYear()}-${pad(kst.getUTCMonth() + 1)}-${pad(kst.getUTCDate())} ${pad(kst.getUTCHours())}:${pad(kst.getUTCMinutes())}:${pad(kst.getUTCSeconds())}`;
}

export function normalizeTickers(input) {
    const list = Array.isArray(input) ? input : String(input || '').split(',');
    const valid = [];
    const invalid = [];
    const seen = new Set();
    for (const raw of list) {
        const t = String(raw || '').trim().toUpperCase();
        if (!t || seen.has(t)) continue;
        seen.add(t);
        if (t !== 'CASH' && t !== 'INTEREST' && TICKER_RE.test(t)) valid.push(t);
        else invalid.push(t);
    }
    return { valid, invalid };
}

// ---------------------------------------------------------------
// 2. D1 캐시 테이블 (최초 1회 lazy 생성, 별도 마이그레이션 불필요)
// ---------------------------------------------------------------
export async function ensurePriceCacheTable(db) {
    if (priceCacheTableReady || !db) return;
    await db.prepare(`
        CREATE TABLE IF NOT EXISTS price_cache (
            ticker TEXT PRIMARY KEY,
            name TEXT,
            price INTEGER NOT NULL,
            prev_close INTEGER,
            change_amount INTEGER DEFAULT 0,
            change_rate REAL DEFAULT 0,
            market_status TEXT,
            traded_at TEXT,
            fetched_at INTEGER NOT NULL
        )
    `).run();
    priceCacheTableReady = true;
}

function rowToQuote(row) {
    if (!row) return null;
    return {
        ticker: row.ticker,
        name: row.name || null,
        price: Number(row.price),
        prevClose: row.prev_close !== null && row.prev_close !== undefined ? Number(row.prev_close) : null,
        change: Number(row.change_amount || 0),
        changeRate: Number(row.change_rate || 0),
        marketStatus: row.market_status || null,
        tradedAt: row.traded_at || null,
        fetchedAt: Number(row.fetched_at)
    };
}

// ---------------------------------------------------------------
// 3. 네이버 증권 원본 조회 + 파싱
// ---------------------------------------------------------------
const toNumber = (v) => {
    if (v === null || v === undefined || v === '') return NaN;
    return Number(String(v).replace(/,/g, ''));
};

export function parseNaverBasic(ticker, data) {
    if (!data) return null;
    const price = [data.nowPrice, data.closePrice, data.overMarketPriceInfo?.overPrice]
        .map(toNumber)
        .find(v => Number.isFinite(v) && v > 0);
    if (!price) return null;

    const code = data.compareToPreviousPrice ? String(data.compareToPreviousPrice.code || '') : '';
    const isDown = code === '4' || code === '5';
    const isFlat = code === '3';

    let change = toNumber(data.compareToPreviousClosePrice);
    if (!Number.isFinite(change)) change = 0;
    let changeRate = parseFloat(data.fluctuationsRatio);
    if (!Number.isFinite(changeRate)) changeRate = 0;

    // 네이버 응답은 부호가 빠지는 경우가 있어 등락 코드 기준으로 부호 보정
    if (isDown) {
        change = -Math.abs(change);
        changeRate = -Math.abs(changeRate);
    } else if (isFlat) {
        change = 0;
        changeRate = 0;
    } else if (code === '1' || code === '2') {
        change = Math.abs(change);
        changeRate = Math.abs(changeRate);
    }

    const prevClose = Number((price - change).toFixed(4));
    const rawStatus = String(data.marketStatus || '').trim().toUpperCase();
    const overStatus = String(data.overMarketPriceInfo?.overMarketStatus || '').trim().toUpperCase();
    let marketStatus = rawStatus || null;
    if (!isKrxTicker(ticker) && !isOverseasOpenStatus(rawStatus) && isOverseasOpenStatus(overStatus)) {
        marketStatus = overStatus;
    }

    return {
        ticker,
        name: data.stockName || null,
        price,
        prevClose: prevClose > 0 ? prevClose : null,
        change: Number(change.toFixed(4)),
        changeRate: Number(changeRate.toFixed(2)),
        marketStatus,
        tradedAt: data.localTradedAt || null,
        fetchedAt: Date.now()
    };
}

async function fetchJsonWithTimeout(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
        const res = await fetch(url, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                'Accept': 'application/json',
                'Referer': 'https://m.stock.naver.com/'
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

async function resolveOverseasUrls(ticker) {
    const cached = overseasEndpointCache.get(ticker);
    if (cached) return [cached];

    const candidates = [];
    try {
        const acRes = await fetchJsonWithTimeout(NAVER_AC_URL(ticker));
        if (acRes.ok && acRes.data && Array.isArray(acRes.data.items)) {
            const rawList = Array.isArray(acRes.data.items[0]) ? acRes.data.items[0] : acRes.data.items;
            const exact = rawList.find(item => {
                if (!item) return false;
                if (Array.isArray(item)) {
                    const code = String(item[1] || '').trim().toUpperCase();
                    return code === ticker || code.split('.')[0] === ticker;
                }
                if (typeof item !== 'object') return false;
                const code = String(item.code || '').trim().toUpperCase();
                const reuters = String(item.reutersCode || '').trim().toUpperCase();
                return code === ticker || reuters === ticker || reuters.split('.')[0] === ticker;
            });
            if (exact) {
                const reutersCode = Array.isArray(exact)
                    ? String(exact[1] || ticker).trim()
                    : String(exact.reutersCode || exact.code || ticker).trim();
                const itemUrl = Array.isArray(exact) ? '' : String(exact.url || '');
                if (itemUrl.includes('/worldstock/etf/')) {
                    candidates.push(`https://api.stock.naver.com/etf/${encodeURIComponent(reutersCode)}/basic`);
                } else if (itemUrl.includes('/worldstock/stock/')) {
                    candidates.push(`https://api.stock.naver.com/stock/${encodeURIComponent(reutersCode)}/basic`);
                } else if (itemUrl.includes('/domestic/')) {
                    candidates.push(NAVER_BASIC_URL(ticker));
                } else if (reutersCode) {
                    candidates.push(`https://api.stock.naver.com/stock/${encodeURIComponent(reutersCode)}/basic`);
                    candidates.push(`https://api.stock.naver.com/etf/${encodeURIComponent(reutersCode)}/basic`);
                }
            }
        }
    } catch (_) {}

    // 자동완성 미매칭 시 주요 미국 거래소 접미사 폴백
    const fallbacks = [
        `https://api.stock.naver.com/stock/${encodeURIComponent(ticker)}.O/basic`,
        `https://api.stock.naver.com/stock/${encodeURIComponent(ticker)}.N/basic`,
        `https://api.stock.naver.com/stock/${encodeURIComponent(ticker)}.K/basic`,
        `https://api.stock.naver.com/stock/${encodeURIComponent(ticker)}.A/basic`,
        `https://api.stock.naver.com/etf/${encodeURIComponent(ticker)}.K/basic`,
        `https://api.stock.naver.com/etf/${encodeURIComponent(ticker)}.O/basic`,
        `https://api.stock.naver.com/etf/${encodeURIComponent(ticker)}.N/basic`,
        `https://api.stock.naver.com/etf/${encodeURIComponent(ticker)}/basic`,
        `https://api.stock.naver.com/stock/${encodeURIComponent(ticker)}/basic`
    ];
    for (const u of fallbacks) {
        if (!candidates.includes(u)) candidates.push(u);
    }
    return candidates;
}

async function fetchNaverQuote(ticker) {
    if (KRX_TICKER_RE.test(ticker)) {
        const res = await fetchJsonWithTimeout(NAVER_BASIC_URL(ticker));
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const quote = parseNaverBasic(ticker, res.data);
        if (!quote) throw new Error('가격 파싱 실패');
        return quote;
    }

    const urls = await resolveOverseasUrls(ticker);
    let lastErr = '해외 시세 조회 실패';
    for (const url of urls) {
        try {
            const res = await fetchJsonWithTimeout(url);
            if (!res.ok) {
                lastErr = `HTTP ${res.status}`;
                continue;
            }
            const quote = parseNaverBasic(ticker, res.data);
            if (quote) {
                overseasEndpointCache.set(ticker, url);
                return quote;
            }
        } catch (err) {
            lastErr = err.message;
        }
    }
    throw new Error(lastErr);
}

// ---------------------------------------------------------------
// 4. Edge Cache API (환경 미지원 시 조용히 무시)
// ---------------------------------------------------------------
function getEdgeCache() {
    try {
        return (typeof caches !== 'undefined' && caches.default) ? caches.default : null;
    } catch (_) {
        return null;
    }
}

async function edgeGet(ticker) {
    const cache = getEdgeCache();
    if (!cache) return null;
    try {
        const res = await cache.match(new Request(EDGE_CACHE_ORIGIN + ticker));
        return res ? await res.json() : null;
    } catch (_) {
        return null;
    }
}

async function edgePut(quote, ttlSec) {
    const cache = getEdgeCache();
    if (!cache) return;
    try {
        await cache.put(
            new Request(EDGE_CACHE_ORIGIN + quote.ticker),
            new Response(JSON.stringify(quote), {
                headers: {
                    'Content-Type': 'application/json',
                    'Cache-Control': `public, max-age=${Math.max(1, ttlSec)}`
                }
            })
        );
    } catch (_) {}
}

// ---------------------------------------------------------------
// 5. 배치 시세 조회 (캐시 계층 순회 → 미스만 원본 호출 → 저장)
// ---------------------------------------------------------------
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

/**
 * @param {object} opts
 * @param {D1Database} opts.db
 * @param {string[]} opts.tickers    검증된 6자리 종목코드 목록
 * @param {boolean} [opts.force]     캐시 무시(단, FORCE_MIN_AGE_SEC 이내 값은 재사용)
 * @param {number} [opts.ttlSec]     캐시 TTL(초)
 * @param {object} [opts.ctx]        Pages context (waitUntil 용)
 * @param {boolean} [opts.persistAssets] 신규 시세를 assets.current_price 에 반영할지 여부
 */
export async function getQuotes({ db, tickers, force = false, ttlSec = 30, ctx = null, persistAssets = true }) {
    const now = Date.now();
    const maxAgeMs = (force ? FORCE_MIN_AGE_SEC : ttlSec) * 1000;
    const isFresh = (q) => q && Number.isFinite(q.fetchedAt) && (now - q.fetchedAt) < maxAgeMs;

    const quotes = {};
    const sources = {};
    const stats = { memory: 0, edge: 0, d1: 0, live: 0, stale: 0, failed: 0 };
    const staleCandidates = {};

    // L0 : 메모리
    let pending = [];
    for (const t of tickers) {
        const m = memoryCache.get(t);
        if (isFresh(m)) { quotes[t] = m; sources[t] = 'memory'; stats.memory++; }
        else { if (m) staleCandidates[t] = m; pending.push(t); }
    }

    // L1 : Edge Cache API
    if (pending.length > 0) {
        const edgeResults = await Promise.all(pending.map(t => edgeGet(t)));
        const next = [];
        pending.forEach((t, i) => {
            const q = edgeResults[i];
            if (isFresh(q)) {
                quotes[t] = q; sources[t] = 'edge'; stats.edge++;
                memoryCache.set(t, q);
            } else {
                if (q && (!staleCandidates[t] || q.fetchedAt > staleCandidates[t].fetchedAt)) staleCandidates[t] = q;
                next.push(t);
            }
        });
        pending = next;
    }

    // L2 : D1 price_cache
    if (pending.length > 0 && db) {
        try {
            await ensurePriceCacheTable(db);
            const placeholders = pending.map(() => '?').join(',');
            const res = await db.prepare(`SELECT * FROM price_cache WHERE ticker IN (${placeholders})`).bind(...pending).all();
            const rowMap = new Map((res.results || []).map(r => [r.ticker, rowToQuote(r)]));
            const next = [];
            for (const t of pending) {
                const q = rowMap.get(t);
                if (isFresh(q)) {
                    quotes[t] = q; sources[t] = 'd1'; stats.d1++;
                    memoryCache.set(t, q);
                    const remain = Math.ceil((maxAgeMs - (now - q.fetchedAt)) / 1000);
                    if (remain > 0) {
                        const p = edgePut(q, remain);
                        if (ctx && ctx.waitUntil) ctx.waitUntil(p);
                    }
                } else {
                    if (q && (!staleCandidates[t] || q.fetchedAt > staleCandidates[t].fetchedAt)) staleCandidates[t] = q;
                    next.push(t);
                }
            }
            pending = next;
        } catch (err) {
            console.error('[price_cache 조회 실패]', err.message);
        }
    }

    // L3 : 네이버 원본 (동일 종목 동시 요청 병합 + 동시성 제한)
    const freshQuotes = [];
    const failed = [];
    if (pending.length > 0) {
        await runWithConcurrency(pending, MAX_CONCURRENCY, async (t) => {
            let p = inflight.get(t);
            if (!p) {
                p = fetchNaverQuote(t).finally(() => inflight.delete(t));
                inflight.set(t, p);
            }
            try {
                const q = await p;
                quotes[t] = q; sources[t] = 'live'; stats.live++;
                memoryCache.set(t, q);
                freshQuotes.push(q);
            } catch (err) {
                console.error(`[시세 조회 실패] ${t}:`, err.message);
                const stale = staleCandidates[t];
                if (stale) {
                    quotes[t] = { ...stale, stale: true }; sources[t] = 'stale'; stats.stale++;
                } else {
                    stats.failed++;
                }
                failed.push(t);
            }
        });
    }

    // 저장 (D1 캐시 + assets.current_price 동기화 + Edge 캐시)
    if (freshQuotes.length > 0) {
        const persist = async () => {
            const edgeWrites = freshQuotes.map(q => edgePut(q, ttlSec));
            if (db) {
                try {
                    await ensurePriceCacheTable(db);
                    const stmts = [];
                    for (const q of freshQuotes) {
                        stmts.push(db.prepare(`
                            INSERT INTO price_cache (ticker, name, price, prev_close, change_amount, change_rate, market_status, traded_at, fetched_at)
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                            ON CONFLICT(ticker) DO UPDATE SET
                                name = COALESCE(excluded.name, price_cache.name),
                                price = excluded.price,
                                prev_close = excluded.prev_close,
                                change_amount = excluded.change_amount,
                                change_rate = excluded.change_rate,
                                market_status = excluded.market_status,
                                traded_at = excluded.traded_at,
                                fetched_at = excluded.fetched_at
                        `).bind(q.ticker, q.name, q.price, q.prevClose, q.change, q.changeRate, q.marketStatus, q.tradedAt, q.fetchedAt));
                        if (persistAssets) {
                            // 기존 sync-prices 와 동일하게 종목 마스터 현재가도 갱신 (값이 바뀐 경우에만)
                            stmts.push(db.prepare('UPDATE assets SET current_price = ? WHERE ticker = ? AND (current_price IS NULL OR current_price != ?)')
                                .bind(q.price, q.ticker, q.price));
                        }
                    }
                    await db.batch(stmts);
                } catch (err) {
                    console.error('[price_cache 저장 실패]', err.message);
                }
            }
            await Promise.all(edgeWrites);
        };
        // 응답 지연을 줄이기 위해 가능하면 백그라운드로 저장
        if (ctx && ctx.waitUntil) ctx.waitUntil(persist());
        else await persist();
    }

    return { quotes, sources, stats, failed };
}

// ---------------------------------------------------------------
// 6. 실시간 원/달러 환율 (USD/KRW) 조회 및 4계층 캐시
// ---------------------------------------------------------------
export function parseNaverFx(data) {
    const info = (data && (data.exchangeInfo || data.result)) || data;
    if (!info) return null;

    const rate = toNumber(info.calcPrice || info.closePrice);
    if (!Number.isFinite(rate) || rate <= 0) return null;

    const code = info.fluctuationsType ? String(info.fluctuationsType.code || '') : '';
    const isDown = code === '4' || code === '5';
    const isFlat = code === '3';

    let change = toNumber(info.fluctuations);
    if (!Number.isFinite(change)) change = 0;
    let changeRate = parseFloat(info.fluctuationsRatio);
    if (!Number.isFinite(changeRate)) changeRate = 0;

    if (isDown) {
        change = -Math.abs(change);
        changeRate = -Math.abs(changeRate);
    } else if (isFlat) {
        change = 0;
        changeRate = 0;
    } else if (code === '1' || code === '2') {
        change = Math.abs(change);
        changeRate = Math.abs(changeRate);
    }

    const prevClose = Number((rate - change).toFixed(2));
    return {
        ticker: FX_TICKER,
        name: info.name || '미국 USD',
        price: Number(rate.toFixed(2)),
        rate: Number(rate.toFixed(2)),
        prevClose: prevClose > 0 ? prevClose : null,
        change: Number(change.toFixed(2)),
        changeRate: Number(changeRate.toFixed(2)),
        marketStatus: 'OPEN',
        tradedAt: info.localTradedAt || null,
        fetchedAt: Date.now()
    };
}

export async function getUsdKrwRate({ db = null, force = false, ttlSec = 60, ctx = null } = {}) {
    const now = Date.now();
    const maxAgeMs = (force ? FORCE_MIN_AGE_SEC : ttlSec) * 1000;
    const isFresh = (q) => q && Number.isFinite(q.fetchedAt) && Number(q.rate || q.price) > 0 && (now - q.fetchedAt) < maxAgeMs;
    const normalizeFx = (q, source, extras = {}) => ({
        ticker: FX_TICKER,
        pair: 'USD/KRW',
        name: q.name || '미국 USD',
        rate: Number(q.rate || q.price),
        prevClose: q.prevClose ?? null,
        change: Number(q.change || 0),
        changeRate: Number(q.changeRate || 0),
        tradedAt: q.tradedAt || null,
        fetchedAt: Number(q.fetchedAt || now),
        updatedAtKst: kstDateTimeString(new Date(Number(q.fetchedAt || now))),
        source,
        ...extras
    });

    let staleCandidate = null;

    // L0: 메모리
    const mem = memoryCache.get(FX_TICKER);
    if (isFresh(mem)) return normalizeFx(mem, 'memory');
    if (mem && Number(mem.rate || mem.price) > 0) staleCandidate = mem;

    // L1: Edge Cache
    const edge = await edgeGet(FX_TICKER);
    if (isFresh(edge)) {
        memoryCache.set(FX_TICKER, edge);
        return normalizeFx(edge, 'edge');
    }
    if (edge && Number(edge.rate || edge.price) > 0 && (!staleCandidate || edge.fetchedAt > staleCandidate.fetchedAt)) {
        staleCandidate = edge;
    }

    // L2: D1 price_cache
    if (db) {
        try {
            await ensurePriceCacheTable(db);
            const row = await db.prepare('SELECT * FROM price_cache WHERE ticker = ?').bind(FX_TICKER).first();
            const q = rowToQuote(row);
            if (q && Number(q.price) > 0) {
                q.rate = q.price;
                if (isFresh(q)) {
                    memoryCache.set(FX_TICKER, q);
                    const remain = Math.ceil((maxAgeMs - (now - q.fetchedAt)) / 1000);
                    if (remain > 0) {
                        const p = edgePut(q, remain);
                        if (ctx && ctx.waitUntil) ctx.waitUntil(p);
                    }
                    return normalizeFx(q, 'd1');
                }
                if (!staleCandidate || q.fetchedAt > staleCandidate.fetchedAt) staleCandidate = q;
            }
        } catch (err) {
            console.error('[FX D1 조회 실패]', err.message);
        }
    }

    // L3: 네이버 환율 API (동시 요청 병합)
    try {
        let p = inflight.get(FX_TICKER);
        if (!p) {
            p = (async () => {
                const res = await fetchJsonWithTimeout(NAVER_FX_URL);
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const fx = parseNaverFx(res.data);
                if (!fx) throw new Error('환율 파싱 실패');
                return fx;
            })().finally(() => inflight.delete(FX_TICKER));
            inflight.set(FX_TICKER, p);
        }
        const freshFx = await p;
        memoryCache.set(FX_TICKER, freshFx);

        const persistFx = async () => {
            if (db) {
                try {
                    await ensurePriceCacheTable(db);
                    await db.prepare(`
                        INSERT INTO price_cache (ticker, name, price, prev_close, change_amount, change_rate, market_status, traded_at, fetched_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                        ON CONFLICT(ticker) DO UPDATE SET
                            name = COALESCE(excluded.name, price_cache.name),
                            price = excluded.price,
                            prev_close = excluded.prev_close,
                            change_amount = excluded.change_amount,
                            change_rate = excluded.change_rate,
                            market_status = excluded.market_status,
                            traded_at = excluded.traded_at,
                            fetched_at = excluded.fetched_at
                    `).bind(freshFx.ticker, freshFx.name, freshFx.rate, freshFx.prevClose, freshFx.change, freshFx.changeRate, freshFx.marketStatus, freshFx.tradedAt, freshFx.fetchedAt).run();
                } catch (err) {
                    console.error('[FX D1 저장 실패]', err.message);
                }
            }
            await edgePut(freshFx, ttlSec);
        };
        if (ctx && ctx.waitUntil) ctx.waitUntil(persistFx());
        else await persistFx();

        return normalizeFx(freshFx, 'live');
    } catch (err) {
        console.error('[FX 실시간 조회 실패]', err.message);
        if (staleCandidate) {
            return normalizeFx(staleCandidate, 'stale', { stale: true });
        }
        return normalizeFx({
            ticker: FX_TICKER,
            name: '미국 USD',
            rate: DEFAULT_FALLBACK_USD_KRW,
            prevClose: DEFAULT_FALLBACK_USD_KRW,
            change: 0,
            changeRate: 0,
            tradedAt: null,
            fetchedAt: now
        }, 'fallback', { fallback: true });
    }
}
