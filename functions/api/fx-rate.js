// functions/api/fx-rate.js
// 실시간 원/달러(USD/KRW) 환율 조회 엔드포인트
// GET /api/fx-rate[?force=1]
import { getUsdKrwRate } from '../_utils/quotes.js';

export async function onRequestGet(context) {
    const { request, env } = context;
    const url = new URL(request.url);
    const force = ['1', 'true'].includes(String(url.searchParams.get('force') || '').toLowerCase());

    try {
        const fx = await getUsdKrwRate({
            db: env.DB,
            force,
            ttlSec: 60,
            ctx: context
        });

        return new Response(JSON.stringify({
            success: true,
            ...fx
        }), {
            headers: {
                'Content-Type': 'application/json; charset=UTF-8',
                'Cache-Control': 'no-store'
            }
        });
    } catch (err) {
        return new Response(JSON.stringify({
            success: false,
            error: err.message
        }), {
            status: 500,
            headers: { 'Content-Type': 'application/json; charset=UTF-8' }
        });
    }
}
