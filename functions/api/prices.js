// functions/api/prices.js
// ------------------------------------------------------------------
// 배치 시세 조회 엔드포인트
//
//   GET  /api/prices?tickers=005930,069500[&force=1]
//   POST /api/prices   { "tickers": ["005930", "069500"], "force": false }
//
//   - tickers 생략 시 assets 테이블의 전체 종목을 조회
//   - 캐시 계층: 메모리 → Cache API → D1(price_cache) → 네이버 (functions/_utils/quotes.js)
//   - 응답의 market.pollIntervalSec 로 클라이언트 폴링 주기를 안내 (0 = 폴링 중지)
//   - dailyRates 필드는 기존 /api/sync-prices 응답과 동일한 형식 (하위 호환)
// ------------------------------------------------------------------
import {
    getQuotes,
    getUsdKrwRate,
    getMarketSession,
    getUsMarketSession,
    isKrxTicker,
    isOverseasOpenStatus,
    kstDateTimeString,
    normalizeTickers,
    SESSION_POLICY
} from '../_utils/quotes.js';

const MAX_TICKERS = 60;

const json = (body, status = 200, extraHeaders = {}) => new Response(JSON.stringify(body), {
    status,
    headers: {
        'Content-Type': 'application/json; charset=UTF-8',
        'Cache-Control': 'no-store',
        ...extraHeaders
    }
});

async function handle(context, rawTickers, force, includeFx = false) {
    const { env } = context;
    const db = env.DB;
    const now = new Date();

    let { valid, invalid } = normalizeTickers(rawTickers);

    // tickers 미지정 → 종목 마스터 전체
    if (valid.length === 0 && invalid.length === 0 && db) {
        const res = await db.prepare('SELECT ticker FROM assets').all();
        ({ valid, invalid } = normalizeTickers((res.results || []).map(r => r.ticker)));
    }

    if (valid.length > MAX_TICKERS) {
        return json({ success: false, error: `한 번에 최대 ${MAX_TICKERS}개 종목까지 조회할 수 있습니다.` }, 400);
    }

    let session = getMarketSession(now);
    const policy = SESSION_POLICY[session];
    const krxTickers = valid.filter(t => isKrxTicker(t));
    const overseasTickers = valid.filter(t => !isKrxTicker(t));
    const hasOverseasTicker = overseasTickers.length > 0;
    const usSession = hasOverseasTicker ? getUsMarketSession(now) : 'CLOSED';
    const overseasTtl = usSession === 'OPEN' ? 30 : (usSession === 'EXTENDED' ? 60 : policy.ttl);
    const shouldFetchFx = includeFx || hasOverseasTicker;

    const emptyQuoteRes = { quotes: {}, sources: {}, stats: {}, failed: [] };
    const [krxRes, overseasRes, fxRate] = await Promise.all([
        krxTickers.length > 0
            ? getQuotes({ db, tickers: krxTickers, force, ttlSec: policy.ttl, ctx: context })
            : Promise.resolve(emptyQuoteRes),
        overseasTickers.length > 0
            ? getQuotes({ db, tickers: overseasTickers, force, ttlSec: overseasTtl, ctx: context })
            : Promise.resolve(emptyQuoteRes),
        shouldFetchFx
            ? getUsdKrwRate({ db, force, ttlSec: Math.min(policy.ttl || 60, 60), ctx: context })
            : Promise.resolve(null)
    ]);
    const quotes = { ...krxRes.quotes, ...overseasRes.quotes };
    const sources = { ...krxRes.sources, ...overseasRes.sources };
    const stats = {
        memory: (krxRes.stats.memory || 0) + (overseasRes.stats.memory || 0),
        edge: (krxRes.stats.edge || 0) + (overseasRes.stats.edge || 0),
        d1: (krxRes.stats.d1 || 0) + (overseasRes.stats.d1 || 0),
        live: (krxRes.stats.live || 0) + (overseasRes.stats.live || 0),
        stale: (krxRes.stats.stale || 0) + (overseasRes.stats.stale || 0),
        failed: (krxRes.stats.failed || 0) + (overseasRes.stats.failed || 0)
    };
    const failed = [...krxRes.failed, ...overseasRes.failed];

    // 평일 장중/마감정리 시간대인데 국내 종목의 체결일이 오늘이 아니고 장 상태가 CLOSE → 공휴일(휴장)로 판단
    // (PRE 구간 및 해외 종목은 판단에서 제외)
    const quoteList = Object.values(quotes);
    const krxQuotes = quoteList.filter(q => isKrxTicker(q.ticker));
    if (['OPEN', 'POST'].includes(session) && krxQuotes.length > 0) {
        const todayKst = kstDateTimeString(now).slice(0, 10);
        const allClosed = krxQuotes.every(q =>
            q.marketStatus && q.marketStatus !== 'OPEN' &&
            q.tradedAt && String(q.tradedAt).slice(0, 10) !== todayKst
        );
        if (allClosed) session = 'HOLIDAY';
    }
    const finalPolicy = SESSION_POLICY[session];
    const overseasQuotes = quoteList.filter(q => !isKrxTicker(q.ticker));
    const hasOverseasOpenQuote = overseasQuotes.some(q => isOverseasOpenStatus(q.marketStatus));
    const effectivePollSec = hasOverseasOpenQuote
        ? Math.min(finalPolicy.poll || 30, 30)
        : (hasOverseasTicker && usSession !== 'CLOSED' ? Math.max(finalPolicy.poll || 0, 60) : finalPolicy.poll);

    const latestFetchedAt = quoteList.reduce((max, q) => Math.max(max, q.fetchedAt || 0), 0);

    return json({
        success: true,
        serverTime: now.toISOString(),
        updatedAt: latestFetchedAt ? new Date(latestFetchedAt).toISOString() : null,
        updatedAtKst: latestFetchedAt ? kstDateTimeString(new Date(latestFetchedAt)) : null,
        market: {
            session: hasOverseasOpenQuote && session !== 'OPEN' ? 'OPEN' : session,
            label: hasOverseasOpenQuote && session !== 'OPEN' ? '해외 장중' : finalPolicy.label,
            isOpen: session === 'OPEN' || hasOverseasOpenQuote,
            cacheTtlSec: hasOverseasTicker ? Math.min(finalPolicy.ttl, overseasTtl) : finalPolicy.ttl,
            pollIntervalSec: effectivePollSec
        },
        requested: valid.length,
        quotes,
        sources,
        cacheStats: stats,
        failed,
        unsupported: invalid,
        ...(fxRate ? { fxRate } : {}),
        // 기존 /api/sync-prices 의 dailyRates 와 동일 포맷 (프론트 DAILY_RATES_CACHE 호환)
        dailyRates: quoteList.reduce((acc, q) => { acc[q.ticker] = q.changeRate; return acc; }, {})
    });
}

export async function onRequestGet(context) {
    try {
        const url = new URL(context.request.url);
        const tickers = url.searchParams.get('tickers') || '';
        const force = ['1', 'true'].includes(String(url.searchParams.get('force') || '').toLowerCase());
        const includeFx = ['1', 'true'].includes(String(url.searchParams.get('fx') || '').toLowerCase());
        return await handle(context, tickers, force, includeFx);
    } catch (err) {
        return json({ success: false, error: err.message }, 500);
    }
}

export async function onRequestPost(context) {
    try {
        let body = {};
        try { body = await context.request.json(); } catch (_) {}
        return await handle(context, body.tickers || [], Boolean(body.force), Boolean(body.includeFx));
    } catch (err) {
        return json({ success: false, error: err.message }, 500);
    }
}
