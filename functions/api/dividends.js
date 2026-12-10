// functions/api/dividends.js
// ------------------------------------------------------------------
// 종목별 배당/분배금 이력 조회 및 온디맨드 캐싱 엔드포인트
//
//   GET  /api/dividends?tickers=005930,SCHD[&force=1][&ttlSec=86400]
//   POST /api/dividends { "tickers": ["005930", "SCHD"], "force": false }
//
//   - tickers 생략 시 assets 테이블 전체 종목 대상 조회
//   - 외부 API 장애 시 기존 D1 캐시(stale-cache)를 유지·반환하고 오류 로그만 기록
// ------------------------------------------------------------------
import { DEFAULT_DIVIDEND_TTL_SEC, getDividends } from '../_utils/dividends.js';
import { normalizeTickers } from '../_utils/quotes.js';

const MAX_TICKERS = 60;

const json = (body, status = 200) => new Response(JSON.stringify(body), {
    status,
    headers: {
        'Content-Type': 'application/json; charset=UTF-8',
        'Cache-Control': 'no-store'
    }
});

async function handle(context, rawTickers, force = false, ttlSec = DEFAULT_DIVIDEND_TTL_SEC) {
    const { env } = context;
    const db = env.DB;

    let { valid, invalid } = normalizeTickers(rawTickers);

    if (valid.length === 0 && invalid.length === 0 && db) {
        const res = await db.prepare('SELECT ticker FROM assets').all();
        ({ valid, invalid } = normalizeTickers((res.results || []).map(r => r.ticker)));
    }

    if (valid.length > MAX_TICKERS) {
        return json({ success: false, error: `한 번에 최대 ${MAX_TICKERS}개 종목까지 조회할 수 있습니다.` }, 400);
    }

    const effectiveTtl = Number.isFinite(ttlSec) && ttlSec >= 0 ? ttlSec : DEFAULT_DIVIDEND_TTL_SEC;
    const result = await getDividends({
        db,
        tickers: valid,
        force,
        ttlSec: effectiveTtl
    });

    return json({
        success: true,
        serverTime: new Date().toISOString(),
        updatedAtKst: result.updatedAtKst,
        requested: result.requested,
        unsupported: [...invalid, ...result.unsupported],
        dividends: result.dividends,
        summary: result.summary,
        cacheStats: result.stats,
        failed: result.failed
    });
}

export async function onRequestGet(context) {
    try {
        const url = new URL(context.request.url);
        const tickers = url.searchParams.get('tickers') || '';
        const force = ['1', 'true'].includes(String(url.searchParams.get('force') || '').toLowerCase());
        const ttlParam = url.searchParams.get('ttlSec');
        const ttlSec = ttlParam !== null ? Number(ttlParam) : DEFAULT_DIVIDEND_TTL_SEC;
        return await handle(context, tickers, force, ttlSec);
    } catch (err) {
        console.error('[api/dividends] GET 예외:', err.message);
        return json({ success: false, error: err.message }, 500);
    }
}

export async function onRequestPost(context) {
    try {
        let body = {};
        try { body = await context.request.json(); } catch (_) {}
        const ttlSec = body.ttlSec !== undefined ? Number(body.ttlSec) : DEFAULT_DIVIDEND_TTL_SEC;
        return await handle(context, body.tickers || [], Boolean(body.force), ttlSec);
    } catch (err) {
        console.error('[api/dividends] POST 예외:', err.message);
        return json({ success: false, error: err.message }, 500);
    }
}
