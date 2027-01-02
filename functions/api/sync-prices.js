// functions/api/sync-prices.js
// ------------------------------------------------------------------
// [하위 호환 유지] 전체 종목 현재가 동기화 (GitHub Actions 6시간 배치 / 수동 호출용)
//   - 응답 형식(success, totalCount, updatedCount, updatedAt, dailyRates)은 기존과 동일
//   - 내부적으로 /api/prices 와 같은 공용 캐시 모듈을 사용하므로
//     price_cache(D1)·assets.current_price 가 함께 갱신되어 두 경로의 값이 어긋나지 않음
//   - force 모드: 10초 이내에 받아온 값만 재사용하고 나머지는 네이버에서 새로 조회
// ------------------------------------------------------------------
import { getQuotes, getUsdKrwRate, normalizeTickers } from '../_utils/quotes.js';
import { verifyCronOrAdmin, jsonResponse } from '../_utils/auth.js';

export async function onRequestPost(context) {
    const { env } = context;
    const cronAuth = await verifyCronOrAdmin(context);
    if (!cronAuth.ok) {
        return jsonResponse({ success: false, error: cronAuth.error }, cronAuth.status);
    }

    try {
        const db = env.DB;

        // 1. 등록된 주식/ETF 종목 조회
        const assetsResult = await db.prepare("SELECT ticker, asset_name, current_price FROM assets").all();
        const assets = assetsResult.results;

        if (!assets || assets.length === 0) {
            return new Response(JSON.stringify({ success: false, error: "등록된 종목이 없습니다." }), {
                headers: { "Content-Type": "application/json; charset=UTF-8" }
            });
        }

        // 2. 공용 시세 모듈로 일괄 조회 (assets.current_price 및 USD/KRW 환율 동기 반영)
        const { valid } = normalizeTickers(assets.map(a => a.ticker));
        const [{ quotes, failed }, fxRateObj] = await Promise.all([
            getQuotes({ db, tickers: valid, force: true, ttlSec: 30, ctx: null, persistAssets: true }),
            getUsdKrwRate({ db, force: true, ttlSec: 30, ctx: null }).catch(() => null)
        ]);

        const updatedList = Object.values(quotes)
            .filter(q => !q.stale)
            .map(q => ({ ticker: q.ticker, current_price: q.price, dailyRate: q.changeRate }));

        return new Response(JSON.stringify({
            success: true,
            totalCount: assets.length,
            updatedCount: updatedList.length,
            failedCount: failed.length,
            failedTickers: failed,
            fxRate: fxRateObj ? fxRateObj.rate : null,
            updatedAt: new Date().toISOString(),
            dailyRates: updatedList.reduce((acc, cur) => {
                acc[cur.ticker] = cur.dailyRate;
                return acc;
            }, {})
        }), {
            headers: { "Content-Type": "application/json; charset=UTF-8", "Cache-Control": "no-cache" }
        });

    } catch (err) {
        console.error('[api/sync-prices] 예외:', err.message);
        return new Response(JSON.stringify({ success: false, error: err.message }), {
            status: 500,
            headers: { "Content-Type": "application/json; charset=UTF-8" }
        });
    }
}
