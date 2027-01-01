// functions/api/trend-history.js
// 상세 자산 변동 장부 조회 전용 (1W / 1M / 3M / ALL - 일간 스냅샷 기반)
import { getKstDateParts, refreshUserTodayAllSnapshot } from '../_utils/valuation.js';
import { requireAuthenticatedUser, jsonResponse } from '../_utils/auth.js';

export async function onRequestGet(context) {
    const { request, env } = context;
    const url = new URL(request.url);
    
    const period = url.searchParams.get('period') || '1W';
    const accountFilter = url.searchParams.get('account') || 'ALL';

    const authActor = await requireAuthenticatedUser(context);
    if (!authActor.ok) {
        return jsonResponse({ success: false, error: authActor.error }, authActor.status);
    }
    const sessionUser = authActor.user.user_id;

    try {
        const db = env.DB;

        // 1. 전체 계좌 목록 및 한글명 맵핑
        const accountsResult = await db.prepare(
            "SELECT account_id, account_name, account_type FROM accounts WHERE user_id = ? OR (user_id IS NULL AND ? = 'antmaster84') ORDER BY account_id ASC"
        ).bind(sessionUser, sessionUser).all();
        const accounts = accountsResult.results || [];
        const accountNameMap = { 'ALL': '전체 계좌 종합', [`${sessionUser}_ALL`]: '전체 계좌 종합' };
        const accountCurrencyMap = { 'ALL': 'KRW', [`${sessionUser}_ALL`]: 'KRW' };
        accounts.forEach(a => {
            accountNameMap[a.account_id] = a.account_name;
            const rawType = String(a.account_type || '').trim();
            accountCurrencyMap[a.account_id] = (rawType === '해외주식' || rawType === '해외주식계좌') ? 'USD' : 'KRW';
        });

        // 2. 전체 계좌 종합 조회 시 {sessionUser}_ALL 단일 표준 키 적용 (+ 오늘 KST 스냅샷 최신화, 과거 이력 보존)
        let targetKey = accountFilter;
        if (accountFilter === 'ALL') {
            targetKey = `${sessionUser}_ALL`;
            try {
                await refreshUserTodayAllSnapshot(db, sessionUser, { ctx: context });
            } catch (syncSnapErr) {
                console.error("trend-history 오늘 ALL 스냅샷 갱신 예외:", syncSnapErr.message);
            }
        } else {
            const ownsAccount = accounts.some(a => String(a.account_id) === String(accountFilter));
            if (!ownsAccount) {
                return jsonResponse({ success: false, error: '본인 소유의 계좌만 조회할 수 있습니다.' }, 403);
            }
        }

        let query = `
            SELECT snapshot_date as time_label, account_id, net_worth, invested 
            FROM daily_snapshots 
            WHERE account_id = ?
        `;
        const params = [targetKey];

        if (period === '1W') {
            const cutoff = getKstDateParts(new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)).dateStr;
            query += " AND snapshot_date >= ?";
            params.push(cutoff);
        } else if (period === '1M') {
            const cutoff = getKstDateParts(new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)).dateStr;
            query += " AND snapshot_date >= ?";
            params.push(cutoff);
        } else if (period === '3M') {
            const cutoff = getKstDateParts(new Date(Date.now() - 90 * 24 * 60 * 60 * 1000)).dateStr;
            query += " AND snapshot_date >= ?";
            params.push(cutoff);
        }

        query += " ORDER BY snapshot_date DESC";

        const stmt = db.prepare(query);
        const res = await stmt.bind(...params).all();
        const rows = res.results || [];

        // 3. 손익금 및 수익률 계산 매핑
        const viewCurrency = accountCurrencyMap[accountFilter] || 'KRW';
        const formattedList = rows.map(item => {
            const profit = (item.net_worth || 0) - (item.invested || 0);
            const profitRate = item.invested > 0 ? Number(((profit / item.invested) * 100).toFixed(2)) : 0;
            return {
                ...item,
                account_name: accountNameMap[item.account_id] || item.account_id,
                currency: accountCurrencyMap[item.account_id] || viewCurrency,
                profit_amount: profit,
                profit_rate: profitRate
            };
        });

        return new Response(JSON.stringify({
            success: true,
            period,
            accountFilter,
            currency: viewCurrency,
            count: formattedList.length,
            data: formattedList
        }), {
            headers: { "Content-Type": "application/json; charset=UTF-8", "Cache-Control": "no-cache" }
        });

    } catch (err) {
        return new Response(JSON.stringify({ success: false, error: err.message }), {
            status: 500,
            headers: { "Content-Type": "application/json; charset=UTF-8" }
        });
    }
}