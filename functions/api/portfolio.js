// functions/api/portfolio.js
import { DEFAULT_FALLBACK_USD_KRW, FX_TICKER, ensurePriceCacheTable, getUsdKrwRate, kstDateTimeString } from '../_utils/quotes.js';
import {
    normalizeAccountType,
    roundCurrency,
    getKstDateParts,
    attachBuyAmountKrwToHoldings,
    computeSummaryValuation,
    upsertUserTodayAllSnapshot
} from '../_utils/valuation.js';

async function checkAdminPortfolioAccess(db, actorRole) {
    let enabled = true;
    let scope = 'USER';

    try {
        const result = await db.prepare(
            "SELECT setting_key, setting_value FROM site_settings WHERE setting_key IN ('admin_portfolio_enabled', 'admin_portfolio_scope')"
        ).all();

        (result.results || []).forEach(row => {
            if (row.setting_key === 'admin_portfolio_enabled') {
                const v = String(row.setting_value ?? '').trim().toLowerCase();
                if (v === 'false' || v === '0' || v === 'off') enabled = false;
            } else if (row.setting_key === 'admin_portfolio_scope') {
                const s = String(row.setting_value ?? '').trim().toUpperCase();
                if (s === 'MNG' || s === 'USER') scope = s;
            }
        });
    } catch (_) {
        // site_settings 테이블이 아직 없는 초기 상태는 기본값(공개) 유지
    }

    if (!enabled) {
        return { ok: false, status: 403, error: '현재 포트폴리오 조회·내보내기 권한이 비활성화되어 있습니다.' };
    }
    if (scope === 'MNG' && actorRole !== 'MNG') {
        return { ok: false, status: 403, error: '현재 포트폴리오 조회·내보내기는 매니저 이상만 이용할 수 있습니다.' };
    }

    return { ok: true };
}

export async function onRequestGet(context) {
    const { request, env } = context;
    const url = new URL(request.url);
    
    const accountFilter = url.searchParams.get('account') || 'ALL';
    const viewType = url.searchParams.get('view') || 'HOLDINGS';
    const requestedTargetUserId = (url.searchParams.get('targetUserId') || url.searchParams.get('user_id') || '').trim();

    // 1. 세션 쿠키에서 현재 로그인한 사용자(user_id) 식별
    const cookieHeader = request.headers.get('Cookie') || '';
    const cookies = Object.fromEntries(
        cookieHeader.split(';').map(c => {
            const [k, ...v] = c.trim().split('=');
            return [k, v.join('=')];
        })
    );

    const token = cookies['auth_token'];
    let sessionUserId = null;
    if (token) {
        try {
            const decoded = decodeURIComponent(escape(atob(token)));
            const session = JSON.parse(decoded);
            if (session && session.user_id) {
                sessionUserId = String(session.user_id).trim();
            }
        } catch (_) {}
    }

    let currentUserId = sessionUserId || 'antmaster84'; // 기본값 (일반 조회 시 세션 미존재 기본값 유지)
    let targetUserInfo = null;

    try {
        const db = env.DB;

        // 1-1. 관리자(ADMIN) 타인/NPC 포트폴리오 읽기 전용 조회 요청 시 세션 및 ADMIN 권한 엄격 검증
        if (requestedTargetUserId) {
            if (!token || !sessionUserId) {
                return new Response(JSON.stringify({ success: false, error: '인증 세션이 없습니다. 로그인해 주세요.' }), {
                    status: 401,
                    headers: { 'Content-Type': 'application/json; charset=UTF-8' }
                });
            }

            const actor = await db.prepare(
                "SELECT user_id, nickname, role, status FROM users WHERE user_id = ?"
            ).bind(sessionUserId).first();

            if (!actor) {
                return new Response(JSON.stringify({ success: false, error: '유효하지 않은 사용자 세션입니다.' }), {
                    status: 401,
                    headers: { 'Content-Type': 'application/json; charset=UTF-8' }
                });
            }

            if (actor.status === 'BLOCKED') {
                return new Response(JSON.stringify({ success: false, error: '정지(차단)된 계정은 접근할 수 없습니다.' }), {
                    status: 403,
                    headers: { 'Content-Type': 'application/json; charset=UTF-8' }
                });
            }

            if (String(actor.role || '').toUpperCase() === 'NPC') {
                return new Response(JSON.stringify({ success: false, error: 'NPC 계정은 접근할 수 없습니다.' }), {
                    status: 403,
                    headers: { 'Content-Type': 'application/json; charset=UTF-8' }
                });
            }

            const actorRole = String(actor.role || '').toUpperCase();
            const isAdmin = actorRole === 'ADMIN' || actor.user_id === 'antmaster84';
            if (!isAdmin) {
                if (requestedTargetUserId !== actor.user_id) {
                    return new Response(JSON.stringify({ success: false, error: '관리자(ADMIN) 권한이 필요합니다. 본인의 포트폴리오만 조회할 수 있습니다.' }), {
                        status: 403,
                        headers: { 'Content-Type': 'application/json; charset=UTF-8' }
                    });
                }

                const access = await checkAdminPortfolioAccess(db, actorRole);
                if (!access.ok) {
                    return new Response(JSON.stringify({ success: false, error: access.error }), {
                        status: access.status,
                        headers: { 'Content-Type': 'application/json; charset=UTF-8' }
                    });
                }
            }

            const targetUser = await db.prepare(
                "SELECT user_id, nickname, role, status FROM users WHERE user_id = ?"
            ).bind(requestedTargetUserId).first();

            if (!targetUser) {
                return new Response(JSON.stringify({ success: false, error: '대상 사용자를 찾을 수 없습니다.' }), {
                    status: 404,
                    headers: { 'Content-Type': 'application/json; charset=UTF-8' }
                });
            }

            currentUserId = targetUser.user_id;
            targetUserInfo = {
                user_id: targetUser.user_id,
                nickname: targetUser.nickname || '',
                role: targetUser.role || 'USER',
                status: targetUser.status || 'ACTIVE'
            };
        }

        // 2. 계정주(user_id)에 귀속된 본인 계좌 목록만 조회 (사용자별 완벽 격리)
        const accountsResult = await db.prepare(
            "SELECT * FROM accounts WHERE user_id = ? OR (user_id IS NULL AND ? = 'antmaster84') ORDER BY account_id ASC"
        ).bind(currentUserId, currentUserId).all();
        const accounts = (accountsResult.results || []).map(acc => {
            const normalizedType = normalizeAccountType(acc.account_type);
            return {
                ...acc,
                account_type: normalizedType,
                currency: normalizedType === '해외주식' ? 'USD' : 'KRW'
            };
        });

        const myAccountIds = accounts.map(a => a.account_id);
        const accountNameMap = {};
        const accountCurrencyMap = {};
        accounts.forEach(a => {
            if (a.account_id) {
                accountNameMap[a.account_id] = a.account_name;
                accountCurrencyMap[a.account_id] = a.currency;
            }
        });

        // 3. 종목 마스터 조회
        const assetsResult = await db.prepare("SELECT ticker, asset_name FROM assets").all();
        const assetNameMap = {};
        (assetsResult.results || []).forEach(ast => {
            if (ast.ticker) assetNameMap[ast.ticker] = ast.asset_name;
        });

        // 4. 본인 계좌의 보유 종목 잔고만 조회
        let holdings = [];
        if (myAccountIds.length > 0) {
            let holdingsQuery = `
                SELECT 
                    h.holding_id,
                    h.account_id,
                    ac.account_name,
                    h.ticker,
                    a.asset_name,
                    a.sector,
                    h.quantity,
                    CASE 
                        WHEN h.quantity > 0 AND h.total_buy_amount > 0 THEN (h.total_buy_amount * 1.0 / h.quantity)
                        ELSE h.avg_buy_price 
                    END AS avg_buy_price,
                    a.current_price,
                    0 AS daily_change_rate,
                    CASE 
                        WHEN h.total_buy_amount > 0 THEN h.total_buy_amount 
                        ELSE (
                            CASE WHEN ac.account_type IN ('해외주식', '해외주식계좌')
                                THEN ROUND(h.quantity * h.avg_buy_price, 2)
                                ELSE ROUND(h.quantity * h.avg_buy_price)
                            END
                        )
                    END AS buy_amount,
                    CASE WHEN ac.account_type IN ('해외주식', '해외주식계좌')
                        THEN ROUND(h.quantity * a.current_price, 2)
                        ELSE ROUND(h.quantity * a.current_price)
                    END AS eval_amount,
                    (
                        CASE WHEN ac.account_type IN ('해외주식', '해외주식계좌')
                            THEN ROUND(h.quantity * a.current_price, 2)
                            ELSE ROUND(h.quantity * a.current_price)
                        END
                    ) - (
                        CASE 
                            WHEN h.total_buy_amount > 0 THEN h.total_buy_amount 
                            ELSE (
                                CASE WHEN ac.account_type IN ('해외주식', '해외주식계좌')
                                    THEN ROUND(h.quantity * h.avg_buy_price, 2)
                                    ELSE ROUND(h.quantity * h.avg_buy_price)
                                END
                            )
                        END
                    ) AS profit_amount,
                    ROUND(
                        (
                            (h.quantity * a.current_price) - (
                                CASE 
                                    WHEN h.total_buy_amount > 0 THEN h.total_buy_amount 
                                    ELSE (h.quantity * h.avg_buy_price) 
                                END
                            )
                        ) * 100.0 / (
                            CASE 
                                WHEN h.total_buy_amount > 0 THEN h.total_buy_amount 
                                ELSE (h.quantity * h.avg_buy_price) 
                            END
                        ), 2
                    ) AS profit_rate
                FROM holdings h
                JOIN accounts ac ON h.account_id = ac.account_id
                JOIN assets a ON h.ticker = a.ticker
            `;

            const holdingsConditions = [];
            const holdingsParams = [];

            if (accountFilter === 'ALL') {
                const placeholders = myAccountIds.map(() => '?').join(',');
                holdingsConditions.push(`h.account_id IN (${placeholders})`);
                holdingsParams.push(...myAccountIds);
            } else {
                if (myAccountIds.includes(accountFilter)) {
                    holdingsConditions.push("h.account_id = ?");
                    holdingsParams.push(accountFilter);
                } else {
                    holdingsConditions.push("1 = 0");
                }
            }

            if (holdingsConditions.length > 0) {
                holdingsQuery += " WHERE " + holdingsConditions.join(" AND ");
            }
            holdingsQuery += " ORDER BY eval_amount DESC";

            const holdingsStmt = db.prepare(holdingsQuery);
            const holdingsResult = holdingsParams.length > 0 
                ? await holdingsStmt.bind(...holdingsParams).all() 
                : await holdingsStmt.all();
            holdings = holdingsResult.results || [];

            // 4-1. 시세 캐시(price_cache)의 전일대비 정보를 병합 → 최초 화면부터 일간 등락률/일간 손익 표시
            //      (테이블이 아직 없거나 조회 실패 시 기존처럼 0 유지)
            if (holdings.length > 0) {
                try {
                    await ensurePriceCacheTable(db);
                    const tickers = [...new Set(holdings.map(h => h.ticker))];
                    const ph = tickers.map(() => '?').join(',');
                    const pcRes = await db.prepare(
                        `SELECT ticker, price, prev_close, change_rate, fetched_at FROM price_cache WHERE ticker IN (${ph})`
                    ).bind(...tickers).all();
                    const pcMap = new Map((pcRes.results || []).map(r => [r.ticker, r]));
                    holdings = holdings.map(h => {
                        const pc = pcMap.get(h.ticker);
                        // 캐시 가격이 종목 마스터 현재가와 같을 때만 일간 정보 사용 (정합성 보장)
                        if (!pc || Number(pc.price) !== Number(h.current_price)) return h;
                        return {
                            ...h,
                            daily_change_rate: Number(pc.change_rate || 0),
                            prev_close: pc.prev_close !== null ? Number(pc.prev_close) : null,
                            price_fetched_at: Number(pc.fetched_at) || null
                        };
                    });
                } catch (pcErr) {
                    console.error("price_cache 병합 예외:", pcErr.message);
                }
            }
        }

        // 5. 본인 계좌의 거래 원장 장부만 조회
        let rawLogs = [];
        if (myAccountIds.length > 0) {
            let logQuery = "SELECT * FROM trade_logs";
            const logConditions = [];
            const logParams = [];

            if (accountFilter === 'ALL') {
                const placeholders = myAccountIds.map(() => '?').join(',');
                logConditions.push(`account_id IN (${placeholders})`);
                logParams.push(...myAccountIds);
            } else {
                if (myAccountIds.includes(accountFilter)) {
                    logConditions.push("account_id = ?");
                    logParams.push(accountFilter);
                } else {
                    logConditions.push("1 = 0");
                }
            }

            if (viewType === 'TRADE') {
                logConditions.push("trade_type IN ('매수', '매도')");
            } else if (viewType === 'DIVIDEND') {
                logConditions.push("trade_type IN ('분배금', '배당금')");
            } else if (viewType === 'TRANSFER') {
                logConditions.push("trade_type IN ('입금', '출금', '이자')");
            }

            if (logConditions.length > 0) {
                logQuery += " WHERE " + logConditions.join(" AND ");
            }
            logQuery += " ORDER BY trade_date DESC, trade_id DESC LIMIT 1000";

            try {
                const logStmt = db.prepare(logQuery);
                const logResult = logParams.length > 0 
                    ? await logStmt.bind(...logParams).all() 
                    : await logStmt.all();
                rawLogs = logResult.results || [];
            } catch (logErr) {
                console.error("trade_logs 조회 예외:", logErr.message);
                rawLogs = [];
            }
        }

        const logs = rawLogs.map(item => {
            const accName = accountNameMap[item.account_id] || item.account_id || '계좌';
            const accCurrency = accountCurrencyMap[item.account_id] || 'KRW';
            let displayAssetName = assetNameMap[item.ticker] || item.ticker || '-';

            if (item.ticker === 'CASH') {
                displayAssetName = accCurrency === 'USD' ? '달러 현금' : '원화 현금';
            } else if (item.trade_type === '이자') {
                displayAssetName = `${accName} 이자`;
            }

            return {
                ...item,
                account_name: accName,
                currency: accCurrency,
                display_asset_name: displayAssetName
            };
        });

        // 6. 요약 금액 산출 (공통 valuation 헬퍼 기반: 단일 계좌와 ALL 종합 간 원화 환산 1원 오차 제거)
        const isUsdView = accountFilter !== 'ALL' && accountCurrencyMap[accountFilter] === 'USD';
        const hasUsdAccount = accounts.some(a => a.currency === 'USD');
        const roundMoney = (val) => roundCurrency(val, isUsdView ? 'USD' : 'KRW');

        let fxRateObj = null;
        let fxRate = DEFAULT_FALLBACK_USD_KRW;
        if (hasUsdAccount && (accountFilter === 'ALL' || isUsdView)) {
            try {
                fxRateObj = await getUsdKrwRate({ db, force: false, ttlSec: 60, ctx: context });
                if (fxRateObj && Number(fxRateObj.rate) > 0) {
                    fxRate = Number(fxRateObj.rate);
                }
            } catch (_) {}
        }

        if (holdings.length > 0) {
            holdings = await attachBuyAmountKrwToHoldings(db, holdings, {
                accounts,
                fxRate
            });
        }

        const toViewMoney = (val, cur) => {
            const n = Number(val || 0);
            if (accountFilter === 'ALL' && cur === 'USD') return n * fxRate;
            return n;
        };

        const summaryCalc = computeSummaryValuation({
            accounts,
            holdings,
            accountFilter,
            fxRate
        });

        const targetCash = summaryCalc.cashBalance;
        const totalStockEval = summaryCalc.totalStockEval;
        const totalInvested = summaryCalc.invested;
        const totalProfit = summaryCalc.profitAmount;
        const netWorth = summaryCalc.netWorth;
        const stockProfitRate = summaryCalc.stockProfitRate;
        const totalAssetInvested = summaryCalc.totalAssetInvested;
        const netProfitRate = summaryCalc.netProfitRate;
        const cashWeight = summaryCalc.cashWeight;

        // 7. 리밸런싱 설정 조회
        let rebalanceSettingsMap = new Map();
        let rebalanceCashSetting = null;

        if (myAccountIds.length > 0) {
            try {
                let rebQuery = "SELECT account_id, ticker, target_weight, band_min, band_max FROM rebalance_settings";
                const rebParams = [];
                if (accountFilter === 'ALL') {
                    const placeholders = myAccountIds.map(() => '?').join(',');
                    rebQuery += ` WHERE account_id IN (${placeholders})`;
                    rebParams.push(...myAccountIds);
                } else {
                    rebQuery += " WHERE account_id = ?";
                    rebParams.push(accountFilter);
                }

                const rebStmt = db.prepare(rebQuery);
                const rebRes = rebParams.length > 0 ? await rebStmt.bind(...rebParams).all() : await rebStmt.all();
                
                (rebRes.results || []).forEach(r => {
                    rebalanceSettingsMap.set(`${r.account_id}_${r.ticker}`, r);
                    if (r.ticker === 'CASH') {
                        const cTarget = Number(r.target_weight);
                        rebalanceCashSetting = {
                            ...r,
                            band_min: Number((cTarget * 0.8).toFixed(2)),
                            band_max: Number((cTarget * 1.2).toFixed(2))
                        };
                    }
                });
            } catch (rebErr) {
                console.error("리밸런싱 설정 조회 예외:", rebErr.message);
            }
        }

        const holdingsWithWeight = holdings.map(item => {
            const itemCur = accountCurrencyMap[item.account_id] || 'KRW';
            const currentEval = toViewMoney(item.eval_amount || 0, itemCur);
            const currentWeight = netWorth > 0 ? Number(((currentEval / netWorth) * 100).toFixed(2)) : 0;

            const settingKey = `${item.account_id}_${item.ticker}`;
            const setting = rebalanceSettingsMap.get(settingKey);

            let targetWeight = null;
            let bandMin = null;
            let bandMax = null;
            let status = '미설정';
            let diffAmount = 0;
            let adjustShares = 0;

            if (setting) {
                targetWeight = Number(setting.target_weight);
                bandMin = Number((targetWeight * 0.8).toFixed(2));
                bandMax = Number((targetWeight * 1.2).toFixed(2));

                if (currentWeight < bandMin) {
                    status = '매수';
                } else if (currentWeight > bandMax) {
                    status = '매도';
                } else {
                    status = '유지';
                }

                const targetEval = netWorth * (targetWeight / 100);
                diffAmount = roundMoney(targetEval - currentEval);

                if (item.current_price > 0) {
                    adjustShares = Math.round(diffAmount / item.current_price);
                }
            }

            return {
                ...item,
                currency: accountCurrencyMap[item.account_id] || 'KRW',
                weight: currentWeight,
                target_weight: targetWeight,
                band_min: bandMin,
                band_max: bandMax,
                rebalance_status: status,
                diff_amount: diffAmount,
                adjust_shares: adjustShares
            };
        });

        // 8. 차트 스냅샷 데이터 계정주(user_id) 완전 격리 조회 ({currentUserId}_ALL 표준 적용)
        let dailyHistory = [];
        try {
            if (accountFilter === 'ALL') {
                // 오늘(KST) {currentUserId}_ALL 스냅샷만 현재 남은 계좌 기준으로 최신화 (과거 이력 보존)
                const { dateStr, dateTimeStr } = getKstDateParts();
                try {
                    await upsertUserTodayAllSnapshot(db, currentUserId, {
                        accountsCount: accounts.length,
                        investedKrw: totalAssetInvested,
                        netWorthKrw: netWorth,
                        dateStr,
                        dateTimeStr
                    });
                } catch (syncSnapErr) {
                    console.error("오늘 ALL 스냅샷 갱신 예외:", syncSnapErr.message);
                }

                // 관리자와 일반 회원 모두 예외 없이 {currentUserId}_ALL 단일 키로만 조회
                const userTotalKey = `${currentUserId}_ALL`;
                const dailyStmt = db.prepare(
                    "SELECT snapshot_date, net_worth, invested FROM daily_snapshots WHERE account_id = ? ORDER BY snapshot_date ASC"
                ).bind(userTotalKey);
                const dailyRes = await dailyStmt.all();
                dailyHistory = dailyRes.results || [];
            } else {
                // 개별 계좌 조회 시 본인 소유 계좌만 조회
                if (myAccountIds.includes(accountFilter)) {
                    const dailyStmt = db.prepare(
                        "SELECT snapshot_date, net_worth, invested FROM daily_snapshots WHERE account_id = ? ORDER BY snapshot_date ASC"
                    ).bind(accountFilter);
                    const dailyRes = await dailyStmt.all();
                    dailyHistory = dailyRes.results || [];
                }
            }
        } catch (chartErr) {
            console.error("차트 데이터 조회 에러:", chartErr.message);
        }

        // 9. 단일 시스템 시세·환율 동기화 시각 추출 (스냅샷 updated_at 제외, price_cache 기준)
        let serverSyncTime = null;
        try {
            let latestFetchedAt = 0;
            await ensurePriceCacheTable(db);
            const pcTimeRes = await db.prepare(
                "SELECT MAX(fetched_at) AS latest_fetched_at FROM price_cache"
            ).first();
            if (pcTimeRes && Number(pcTimeRes.latest_fetched_at) > 0) {
                latestFetchedAt = Number(pcTimeRes.latest_fetched_at);
            }
            if (!latestFetchedAt) {
                latestFetchedAt = holdings.reduce(
                    (max, h) => Math.max(max, Number(h.price_fetched_at) || 0),
                    0
                );
            }
            if (latestFetchedAt > 0) {
                serverSyncTime = kstDateTimeString(new Date(latestFetchedAt));
            }
        } catch (_) {}

        return new Response(JSON.stringify({
            success: true,
            accountFilter,
            viewType,
            currentUser: currentUserId,
            ...(targetUserInfo ? { targetUser: targetUserInfo, readOnly: true } : {}),
            lastSyncTime: serverSyncTime,
            ...(fxRateObj ? { fxRate: fxRateObj } : {}),
            summary: {
                currency: isUsdView ? 'USD' : 'KRW',
                netWorth,
                totalStockEval,
                cashBalance: targetCash,
                invested: totalInvested,
                profitAmount: totalProfit,
                stockProfitRate,
                netProfitRate,
                cashWeight,
                krw: summaryCalc.krw,
                lastUpdated: serverSyncTime
            },
            accounts,
            holdings: holdingsWithWeight,
            rebalanceCashSetting,
            logs,
            chartData: {
                daily: dailyHistory
            }
        }), {
            headers: { "Content-Type": "application/json; charset=UTF-8", "Cache-Control": "no-cache" }
        });

    } catch (err) {
        return new Response(JSON.stringify({ success: false, error: err.message }), {
            status: 200,
            headers: { "Content-Type": "application/json; charset=UTF-8" }
        });
    }
}