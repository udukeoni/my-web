// functions/api/sync-dividends.js
// ------------------------------------------------------------------
// 전체 종목 배당/분배금 이력 정기 동기화 엔드포인트
//   - GitHub Actions(sync-prices.yml)에서 주기적 호출용
//   - 기본 TTL(20시간) 내 이미 갱신된 종목은 D1 캐시를 재사용하여 과도한 외부 호출 방지
//   - 외부 장애 시 기존 D1 캐시 유지(stale-cache) 및 정상 응답
// ------------------------------------------------------------------
import { getDividends } from '../_utils/dividends.js';
import { normalizeTickers } from '../_utils/quotes.js';
import { verifyCronOrAdmin } from '../_utils/auth.js';

const SYNC_TTL_SEC = 20 * 60 * 60; // 20시간 (1일 2회 워크플로우 실행 시 일 1회 수준만 외부 호출)

const json = (body, status = 200) => new Response(JSON.stringify(body), {
    status,
    headers: {
        'Content-Type': 'application/json; charset=UTF-8',
        'Cache-Control': 'no-cache'
    }
});

export async function onRequestPost(context) {
    const { env, request } = context;
    const cronAuth = await verifyCronOrAdmin(context);
    if (!cronAuth.ok) {
        return json({ success: false, error: cronAuth.error }, cronAuth.status);
    }
    try {
        const db = env.DB;
        const url = new URL(request.url);
        let body = {};
        try { body = await request.json(); } catch (_) {}

        const force = ['1', 'true'].includes(String(url.searchParams.get('force') || '').toLowerCase()) || Boolean(body.force);
        const ttlSec = body.ttlSec !== undefined && Number.isFinite(Number(body.ttlSec))
            ? Number(body.ttlSec)
            : SYNC_TTL_SEC;

        const assetsRes = await db.prepare('SELECT ticker FROM assets').all();
        const assets = assetsRes.results || [];
        if (assets.length === 0) {
            return json({ success: true, totalCount: 0, message: '등록된 종목이 없습니다.' });
        }

        const { valid } = normalizeTickers(assets.map(a => a.ticker));
        const result = await getDividends({
            db,
            tickers: valid,
            force,
            ttlSec
        });

        return json({
            success: true,
            totalCount: valid.length,
            updatedAtKst: result.updatedAtKst,
            cacheStats: result.stats,
            failedCount: result.failed.length,
            failed: result.failed
        });
    } catch (err) {
        console.error('[api/sync-dividends] 예외:', err.message);
        return json({ success: false, error: err.message }, 500);
    }
}
