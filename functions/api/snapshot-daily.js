// functions/api/snapshot-daily.js
import { DEFAULT_FALLBACK_USD_KRW, getUsdKrwRate } from '../_utils/quotes.js';
import { normalizeAccountType, getKstDateParts, computeAccountValuation } from '../_utils/valuation.js';
import { verifyCronOrAdmin, jsonResponse } from '../_utils/auth.js';

export async function onRequestPost(context) {
    const { env } = context;
    const cronAuth = await verifyCronOrAdmin(context);
    if (!cronAuth.ok) {
        return jsonResponse({ success: false, error: cronAuth.error }, cronAuth.status);
    }

    try {
        const db = env.DB;
        const { dateStr, dateTimeStr: kstDateTimeStr } = getKstDateParts();

        // 1. 등록된 모든 계좌 목록 및 소유주(user_id) 조회
        const accountsResult = await db.prepare("SELECT account_id, account_type, cash_balance, user_id FROM accounts").all();
        const accounts = (accountsResult.results || []).map(acc => {
            const normalizedType = normalizeAccountType(acc.account_type);
            return {
                ...acc,
                account_type: normalizedType,
                currency: normalizedType === '해외주식' ? 'USD' : 'KRW'
            };
        });

        // 해외주식 계좌가 하나라도 있으면 실시간 USD/KRW 환율 조회 (ALL 원화 합산용)
        let fxRate = DEFAULT_FALLBACK_USD_KRW;
        if (accounts.some(a => a.currency === 'USD')) {
            try {
                const fxObj = await getUsdKrwRate({ db, force: false, ttlSec: 60, ctx: context });
                if (fxObj && Number(fxObj.rate) > 0) {
                    fxRate = Number(fxObj.rate);
                }
            } catch (_) {}
        }

        // 2. 전체 계좌별 보유 주식의 매입원가 및 현재 평가금 집계
        const accHoldings = await db.prepare(`
            SELECT 
                h.account_id,
                SUM(
                    CASE 
                        WHEN h.total_buy_amount > 0 THEN h.total_buy_amount 
                        ELSE (
                            CASE WHEN ac.account_type IN ('해외주식', '해외주식계좌')
                                THEN ROUND(h.quantity * h.avg_buy_price, 2)
                                ELSE ROUND(h.quantity * h.avg_buy_price)
                            END
                        )
                    END
                ) as invested,
                SUM(
                    CASE WHEN ac.account_type IN ('해외주식', '해외주식계좌')
                        THEN ROUND(h.quantity * a.current_price, 2)
                        ELSE ROUND(h.quantity * a.current_price)
                    END
                ) as stock_eval
            FROM holdings h
            JOIN accounts ac ON h.account_id = ac.account_id
            JOIN assets a ON h.ticker = a.ticker
            GROUP BY h.account_id
        `).all();

        const holdingsMap = {};
        (accHoldings.results || []).forEach(h => {
            holdingsMap[h.account_id] = {
                invested: Number(h.invested || 0),
                stock_eval: Number(h.stock_eval || 0)
            };
        });

        // 3. 계정주(user_id)별 독립 집계 맵 구성 (공통 원화 환산 규칙 적용)
        const userSummaryMap = {}; // { 'antmaster84': { invested, net_worth }, 'workerant01': { ... } }
        const statements = [];

        for (const acc of accounts) {
            const userId = acc.user_id || 'antmaster84';
            const h = holdingsMap[acc.account_id] || { invested: 0, stock_eval: 0 };
            const val = computeAccountValuation({
                account: acc,
                holdings: [{ buy_amount: h.invested, eval_amount: h.stock_eval }],
                fxRate
            });

            // (A) 개별 계좌 고유 스냅샷 기록 (USD 계좌는 USD, KRW 계좌는 KRW)
            statements.push(
                db.prepare(`
                    INSERT INTO daily_snapshots (snapshot_date, account_id, invested, net_worth, updated_at)
                    VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT(snapshot_date, account_id) DO UPDATE SET
                        invested = excluded.invested,
                        net_worth = excluded.net_worth,
                        updated_at = excluded.updated_at
                `).bind(dateStr, String(acc.account_id), Number(val.native.totalAssetInvested), Number(val.native.netWorth), String(kstDateTimeStr))
            );

            // (B) 해당 계정주(user_id)의 원화(KRW) 환산 총합 누적
            if (!userSummaryMap[userId]) {
                userSummaryMap[userId] = { invested: 0, net_worth: 0 };
            }
            userSummaryMap[userId].invested += val.krw.totalAssetInvested;
            userSummaryMap[userId].net_worth += val.krw.netWorth;
        }

        // 4. 모든 사용자(antmaster84, workerant01 등)별 고유 전체 종합 스냅샷 생성 ({user_id}_ALL 단일 표준)
        for (const [userId, summary] of Object.entries(userSummaryMap)) {
            const userTotalKey = `${userId}_ALL`;

            statements.push(
                db.prepare(`
                    INSERT INTO daily_snapshots (snapshot_date, account_id, invested, net_worth, updated_at)
                    VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT(snapshot_date, account_id) DO UPDATE SET
                        invested = excluded.invested,
                        net_worth = excluded.net_worth,
                        updated_at = excluded.updated_at
                `).bind(dateStr, userTotalKey, Math.round(summary.invested), Math.round(summary.net_worth), String(kstDateTimeStr))
            );
        }

        if (statements.length > 0) {
            await db.batch(statements);
        }

        return new Response(JSON.stringify({
            success: true,
            message: `${dateStr} 사용자별 {user_id}_ALL 독립 일별 자산 스냅샷 집계 완료`,
            date: dateStr,
            updatedAt: kstDateTimeStr,
            fxRate,
            users: Object.keys(userSummaryMap)
        }), {
            headers: { "Content-Type": "application/json; charset=UTF-8", "Cache-Control": "no-cache" }
        });

    } catch (err) {
        console.error("일별 스냅샷 생성 오류:", err);
        return new Response(JSON.stringify({ success: false, error: err.message }), {
            status: 500,
            headers: { "Content-Type": "application/json; charset=UTF-8" }
        });
    }
}