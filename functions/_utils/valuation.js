// functions/_utils/valuation.js
// 원화(KRW) 환산·반올림 및 오늘(KST) {user_id}_ALL 스냅샷 갱신 단일 표준 헬퍼

import { DEFAULT_FALLBACK_USD_KRW, getUsdKrwRate } from './quotes.js';

export const NPC_INITIAL_CASH_BALANCE = 50000000;
export const USER_INITIAL_CASH_BALANCE = 0;
export const NPC_USER_IDS = ['bf_ant', 'cm_ant'];

export function getInitialCashBalanceByRole(role) {
    return String(role || '').trim().toUpperCase() === 'NPC'
        ? NPC_INITIAL_CASH_BALANCE
        : USER_INITIAL_CASH_BALANCE;
}

export function normalizeAccountType(accountType) {
    const raw = String(accountType || '').trim();
    if (raw === '일반위탁') return '일반계좌';
    if (raw === 'ISA(절세)') return 'ISA';
    if (raw === '해외주식계좌') return '해외주식';
    return raw;
}

export function getAccountCurrencyFromType(accountType) {
    return normalizeAccountType(accountType) === '해외주식' ? 'USD' : 'KRW';
}

export function roundCurrency(value, currency = 'KRW') {
    const num = Number(value || 0);
    if (!Number.isFinite(num)) return 0;
    return currency === 'USD' ? Number(num.toFixed(2)) : Math.round(num);
}

export function convertToKrw(value, currency = 'KRW', fxRate = DEFAULT_FALLBACK_USD_KRW) {
    const num = Number(value || 0);
    if (!Number.isFinite(num)) return 0;
    if (currency === 'USD') {
        const rate = Number(fxRate) > 0 ? Number(fxRate) : DEFAULT_FALLBACK_USD_KRW;
        return Math.round(num * rate);
    }
    return Math.round(num);
}

export function getKstDateParts(date = new Date()) {
    const kst = new Date(date.getTime() + 9 * 60 * 60 * 1000);
    const pad = (n) => String(n).padStart(2, '0');
    const year = kst.getUTCFullYear();
    const month = pad(kst.getUTCMonth() + 1);
    const day = pad(kst.getUTCDate());
    const hours = pad(kst.getUTCHours());
    const minutes = pad(kst.getUTCMinutes());
    const seconds = pad(kst.getUTCSeconds());
    return {
        dateStr: `${year}-${month}-${day}`,
        dateTimeStr: `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`
    };
}

/**
 * 거래 원장(trade_logs)의 fx_rate를 반영한 이동평균 기준 원화 매입원가(buy_amount_krw) 누적 상태 계산
 * - 매수 시: 달러 정산금액(settle_amount > 0 ? settle_amount : quantity * unit_price) * (fx_rate > 0 ? fx_rate : fallbackFxRate) 누적
 * - 매도 시: 보유 수량 비율만큼 누적 원화 원가 차감
 */
export function buildUsdBuyAmountKrwMap(tradeLogs = [], fallbackFxRate = DEFAULT_FALLBACK_USD_KRW) {
    const safeFallback = Number(fallbackFxRate) > 0 ? Number(fallbackFxRate) : DEFAULT_FALLBACK_USD_KRW;
    const stateMap = new Map();

    for (const log of tradeLogs) {
        const accountId = log?.account_id;
        const ticker = log?.ticker;
        if (!accountId || !ticker || ticker === 'CASH') continue;

        const key = `${accountId}::${ticker}`;
        const state = stateMap.get(key) || { qty: 0, costKrw: 0 };
        const tradeType = String(log.trade_type || '').trim();
        const q = Number(log.quantity) || 0;

        if (tradeType === '매수') {
            if (q > 0) {
                const settle = Number(log.settle_amount);
                const unitPrice = Number(log.unit_price) || 0;
                const usdAmount = (Number.isFinite(settle) && settle > 0) ? settle : (q * unitPrice);
                const rawFx = Number(log.fx_rate);
                const rate = (Number.isFinite(rawFx) && rawFx > 0) ? rawFx : safeFallback;
                state.qty += q;
                state.costKrw += usdAmount * rate;
            }
        } else if (tradeType === '매도') {
            if (state.qty > 0 && q > 0) {
                const sellRatio = Math.min(1, q / state.qty);
                state.costKrw = Math.max(0, state.costKrw * (1 - sellRatio));
                state.qty = Math.max(0, state.qty - q);
                if (state.qty <= 1e-9) {
                    state.qty = 0;
                    state.costKrw = 0;
                }
            }
        }

        stateMap.set(key, state);
    }

    return stateMap;
}

/**
 * 보유 종목 목록에 종목별 원화 매입원가(buy_amount_krw)를 부여한다.
 * - 해외주식(USD) 계좌는 trade_logs.fx_rate 기반 이동평균 원화 원가를 적용하고,
 *   과거 거래에 fx_rate가 없거나 거래 이력이 없는 경우 fallback 환율(fxRate)로 보완한다.
 */
export async function attachBuyAmountKrwToHoldings(db, holdings = [], { accounts = [], fxRate = DEFAULT_FALLBACK_USD_KRW } = {}) {
    if (!Array.isArray(holdings) || holdings.length === 0) return holdings;

    const accCurrencyMap = new Map();
    for (const acc of accounts) {
        if (acc?.account_id) {
            accCurrencyMap.set(acc.account_id, acc.currency || getAccountCurrencyFromType(acc.account_type));
        }
    }

    const usdAccountIds = [...new Set(
        holdings
            .map(h => h.account_id)
            .filter(id => id && accCurrencyMap.get(id) === 'USD')
    )];

    let stateMap = new Map();
    if (db && usdAccountIds.length > 0) {
        try {
            const placeholders = usdAccountIds.map(() => '?').join(',');
            const logsRes = await db.prepare(`
                SELECT account_id, ticker, trade_type, quantity, unit_price, settle_amount, fx_rate
                FROM trade_logs
                WHERE account_id IN (${placeholders})
                  AND trade_type IN ('매수', '매도')
                  AND ticker != 'CASH'
                ORDER BY trade_date ASC, trade_id ASC
            `).bind(...usdAccountIds).all();
            stateMap = buildUsdBuyAmountKrwMap(logsRes.results || [], fxRate);
        } catch (err) {
            console.error('buy_amount_krw trade_logs 조회 예외:', err.message);
        }
    }

    return holdings.map(h => {
        const cur = h.currency || accCurrencyMap.get(h.account_id) || 'KRW';
        if (cur !== 'USD') {
            return {
                ...h,
                buy_amount_krw: Math.round(Number(h.buy_amount || 0))
            };
        }

        const key = `${h.account_id}::${h.ticker}`;
        const state = stateMap.get(key);
        const holdingQty = Number(h.quantity) || 0;
        let buyAmountKrw;

        if (state && state.qty > 0 && state.costKrw > 0 && holdingQty > 0) {
            buyAmountKrw = Math.round((state.costKrw / state.qty) * holdingQty);
        } else {
            buyAmountKrw = convertToKrw(h.buy_amount || 0, 'USD', fxRate);
        }

        return {
            ...h,
            buy_amount_krw: buyAmountKrw
        };
    });
}

/**
 * 단일 계좌의 원통화(native) 및 원화 환산(krw) 평가 요약 계산
 * - 해외주식(USD) 계좌의 원화 매입원가(investedKrw)는 종목별 buy_amount_krw(거래 시점 fx_rate 누적) 합계를 우선 사용한다.
 * - 주식 평가금 / 예수금은 현재 환율(fxRate)로 1원 단위 반올림 환산하고,
 *   순자산 = 주식 평가금(KRW) + 예수금(KRW), 원화 평가손익 = 주식 평가금(KRW) - 원화 매입원가(KRW)로 정의한다.
 */
export function computeAccountValuation({ account, holdings = [], fxRate = DEFAULT_FALLBACK_USD_KRW }) {
    const currency = account?.currency || getAccountCurrencyFromType(account?.account_type);
    const stockEvalNative = roundCurrency(
        holdings.reduce((sum, h) => sum + roundCurrency(h.eval_amount || 0, currency), 0),
        currency
    );
    const investedNative = roundCurrency(
        holdings.reduce((sum, h) => sum + roundCurrency(h.buy_amount || 0, currency), 0),
        currency
    );
    const cashNative = roundCurrency(account?.cash_balance || 0, currency);
    const profitNative = roundCurrency(stockEvalNative - investedNative, currency);
    const netWorthNative = roundCurrency(stockEvalNative + cashNative, currency);
    const totalAssetInvestedNative = roundCurrency(investedNative + cashNative, currency);

    const stockEvalKrw = convertToKrw(stockEvalNative, currency, fxRate);
    const investedKrw = currency === 'USD'
        ? Math.round(holdings.reduce((sum, h) => {
            if (h.buy_amount_krw !== undefined && h.buy_amount_krw !== null && Number.isFinite(Number(h.buy_amount_krw))) {
                return sum + Number(h.buy_amount_krw);
            }
            return sum + convertToKrw(h.buy_amount || 0, currency, fxRate);
        }, 0))
        : convertToKrw(investedNative, currency, fxRate);
    const cashKrw = convertToKrw(cashNative, currency, fxRate);
    const profitKrw = stockEvalKrw - investedKrw;
    const netWorthKrw = stockEvalKrw + cashKrw;
    const totalAssetInvestedKrw = investedKrw + cashKrw;
    const stockProfitRateKrw = investedKrw > 0 ? Number(((profitKrw / investedKrw) * 100).toFixed(2)) : 0;
    const netProfitRateKrw = totalAssetInvestedKrw > 0 ? Number(((profitKrw / totalAssetInvestedKrw) * 100).toFixed(2)) : 0;

    return {
        account_id: account?.account_id,
        currency,
        native: {
            totalStockEval: stockEvalNative,
            invested: investedNative,
            cashBalance: cashNative,
            profitAmount: profitNative,
            netWorth: netWorthNative,
            totalAssetInvested: totalAssetInvestedNative
        },
        krw: {
            totalStockEval: stockEvalKrw,
            invested: investedKrw,
            cashBalance: cashKrw,
            profitAmount: profitKrw,
            netWorth: netWorthKrw,
            totalAssetInvested: totalAssetInvestedKrw,
            stockProfitRate: stockProfitRateKrw,
            netProfitRate: netProfitRateKrw
        }
    };
}

/**
 * 전체(ALL) 또는 개별 계좌 요약 금액 산출
 */
export function computeSummaryValuation({ accounts = [], holdings = [], accountFilter = 'ALL', fxRate = DEFAULT_FALLBACK_USD_KRW }) {
    const holdingsByAccount = new Map();
    for (const h of holdings) {
        const list = holdingsByAccount.get(h.account_id) || [];
        list.push(h);
        holdingsByAccount.set(h.account_id, list);
    }

    if (accountFilter === 'ALL') {
        let totalStockEval = 0;
        let invested = 0;
        let cashBalance = 0;

        for (const acc of accounts) {
            const val = computeAccountValuation({
                account: acc,
                holdings: holdingsByAccount.get(acc.account_id) || [],
                fxRate
            });
            totalStockEval += val.krw.totalStockEval;
            invested += val.krw.invested;
            cashBalance += val.krw.cashBalance;
        }

        const profitAmount = totalStockEval - invested;
        const netWorth = totalStockEval + cashBalance;
        const totalAssetInvested = invested + cashBalance;
        const stockProfitRate = invested > 0 ? Number(((profitAmount / invested) * 100).toFixed(2)) : 0;
        const netProfitRate = totalAssetInvested > 0 ? Number(((profitAmount / totalAssetInvested) * 100).toFixed(2)) : 0;
        const cashWeight = netWorth > 0 ? Number(((cashBalance / netWorth) * 100).toFixed(1)) : 0;

        return {
            currency: 'KRW',
            netWorth,
            totalStockEval,
            cashBalance,
            invested,
            profitAmount,
            totalAssetInvested,
            stockProfitRate,
            netProfitRate,
            cashWeight,
            krw: {
                netWorth,
                totalStockEval,
                cashBalance,
                invested,
                profitAmount,
                totalAssetInvested,
                stockProfitRate,
                netProfitRate
            }
        };
    }

    const targetAccount = accounts.find(a => a.account_id === accountFilter) || null;
    const cur = targetAccount ? (targetAccount.currency || getAccountCurrencyFromType(targetAccount.account_type)) : 'KRW';
    const val = computeAccountValuation({
        account: targetAccount || { account_id: accountFilter, account_type: '일반계좌', cash_balance: 0, currency: cur },
        holdings: holdingsByAccount.get(accountFilter) || [],
        fxRate
    });

    const { totalStockEval, invested, cashBalance, profitAmount, netWorth, totalAssetInvested } = val.native;
    const stockProfitRate = invested > 0 ? Number(((profitAmount / invested) * 100).toFixed(2)) : 0;
    const netProfitRate = totalAssetInvested > 0 ? Number(((profitAmount / totalAssetInvested) * 100).toFixed(2)) : 0;
    const cashWeight = netWorth > 0 ? Number(((cashBalance / netWorth) * 100).toFixed(1)) : 0;

    return {
        currency: cur,
        netWorth,
        totalStockEval,
        cashBalance,
        invested,
        profitAmount,
        totalAssetInvested,
        stockProfitRate,
        netProfitRate,
        cashWeight,
        krw: val.krw
    };
}

/**
 * 오늘(KST) 날짜의 {user_id}_ALL 스냅샷만 갱신 (과거 snapshot_date < 오늘 이력은 보존)
 */
export async function upsertUserTodayAllSnapshot(db, userId, { accountsCount, investedKrw, netWorthKrw, dateStr, dateTimeStr }) {
    const userTotalKey = `${userId}_ALL`;
    if (accountsCount <= 0) {
        await db.prepare(
            "DELETE FROM daily_snapshots WHERE account_id = ? AND snapshot_date = ?"
        ).bind(userTotalKey, dateStr).run();
        return;
    }

    await db.prepare(`
        INSERT INTO daily_snapshots (snapshot_date, account_id, invested, net_worth, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(snapshot_date, account_id) DO UPDATE SET
            invested = excluded.invested,
            net_worth = excluded.net_worth,
            updated_at = excluded.updated_at
    `).bind(
        dateStr,
        userTotalKey,
        Math.round(Number(investedKrw || 0)),
        Math.round(Number(netWorthKrw || 0)),
        dateTimeStr
    ).run();
}

/**
 * 특정 사용자의 현재 남은 계좌 기준으로 오늘(KST) {user_id}_ALL 스냅샷을 재계산·갱신
 * - snapshot_date < 오늘(KST) 과거 이력은 일절 건드리지 않는다.
 */
export async function refreshUserTodayAllSnapshot(db, userId, { fxRate = null, ctx = null } = {}) {
    if (!db || !userId) return null;
    const { dateStr, dateTimeStr } = getKstDateParts();

    const accountsRes = await db.prepare(`
        SELECT account_id, account_name, account_type, cash_balance, COALESCE(user_id, 'antmaster84') AS user_id
        FROM accounts
        WHERE user_id = ? OR (user_id IS NULL AND ? = 'antmaster84')
        ORDER BY account_id ASC
    `).bind(userId, userId).all();

    const accounts = (accountsRes.results || []).map(acc => {
        const normalizedType = normalizeAccountType(acc.account_type);
        return {
            ...acc,
            account_type: normalizedType,
            currency: normalizedType === '해외주식' ? 'USD' : 'KRW'
        };
    });

    if (accounts.length === 0) {
        await upsertUserTodayAllSnapshot(db, userId, {
            accountsCount: 0,
            investedKrw: 0,
            netWorthKrw: 0,
            dateStr,
            dateTimeStr
        });
        return { dateStr, dateTimeStr, accountsCount: 0, summary: null };
    }

    const accIds = accounts.map(a => a.account_id);
    const placeholders = accIds.map(() => '?').join(',');
    const holdingsRes = await db.prepare(`
        SELECT
            h.account_id,
            h.ticker,
            h.quantity,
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
            END AS eval_amount
        FROM holdings h
        JOIN accounts ac ON h.account_id = ac.account_id
        JOIN assets a ON h.ticker = a.ticker
        WHERE h.account_id IN (${placeholders})
    `).bind(...accIds).all();

    let holdings = holdingsRes.results || [];
    const hasUsd = accounts.some(a => a.currency === 'USD');

    let effectiveFxRate = Number(fxRate) > 0 ? Number(fxRate) : DEFAULT_FALLBACK_USD_KRW;
    if (hasUsd && !(Number(fxRate) > 0)) {
        try {
            const fxObj = await getUsdKrwRate({ db, force: false, ttlSec: 60, ctx });
            if (fxObj && Number(fxObj.rate) > 0) {
                effectiveFxRate = Number(fxObj.rate);
            }
        } catch (_) {}
    }

    if (holdings.length > 0) {
        holdings = await attachBuyAmountKrwToHoldings(db, holdings, {
            accounts,
            fxRate: effectiveFxRate
        });
    }

    const summary = computeSummaryValuation({
        accounts,
        holdings,
        accountFilter: 'ALL',
        fxRate: effectiveFxRate
    });

    await upsertUserTodayAllSnapshot(db, userId, {
        accountsCount: accounts.length,
        investedKrw: summary.totalAssetInvested,
        netWorthKrw: summary.netWorth,
        dateStr,
        dateTimeStr
    });

    return {
        dateStr,
        dateTimeStr,
        accountsCount: accounts.length,
        fxRate: effectiveFxRate,
        summary
    };
}

/**
 * NPC 계정(bf_ant, cm_ant)의 초기 현금 계좌(50,000,000원) 및 {user_id}_ALL 스냅샷 멱등 초기화
 * - 일반 사용자(USER/MNG)는 대상에서 제외되며 초기자본 0원 기준을 유지한다.
 */
export async function ensureNpcInitialAccountsAndSnapshots(db, { userIds = NPC_USER_IDS, fxRate = null, ctx = null } = {}) {
    if (!db) return [];
    const results = [];

    for (const rawUserId of userIds) {
        const userId = String(rawUserId || '').trim();
        if (!userId) continue;

        const user = await db.prepare(
            "SELECT user_id, nickname, role FROM users WHERE user_id = ?"
        ).bind(userId).first();

        if (!user || String(user.role || '').toUpperCase() !== 'NPC') {
            continue;
        }

        const existingAcc = await db.prepare(
            "SELECT account_id FROM accounts WHERE user_id = ? LIMIT 1"
        ).bind(userId).first();

        let createdAccount = false;
        const defaultAccountId = `${userId.toUpperCase()}_MAIN`;
        if (!existingAcc) {
            const initialCash = getInitialCashBalanceByRole(user.role);
            const accountName = `${String(user.nickname || userId).trim()} 기본계좌`;
            await db.batch([
                db.prepare(`
                    INSERT INTO accounts (account_id, account_name, broker, account_type, strategy, cash_balance, user_id)
                    VALUES (?, ?, '증권사', '일반계좌', '밴드 리밸런싱', ?, ?)
                    ON CONFLICT(account_id) DO NOTHING
                `).bind(defaultAccountId, accountName, initialCash, userId),
                db.prepare(`
                    INSERT INTO rebalance_settings (account_id, ticker, target_weight, band_min, band_max)
                    VALUES (?, 'CASH', 10.0, 8.0, 12.0)
                    ON CONFLICT(account_id, ticker) DO NOTHING
                `).bind(defaultAccountId)
            ]);
            createdAccount = true;
        }

        const userTotalKey = `${userId}_ALL`;
        const existingSnap = await db.prepare(
            "SELECT 1 AS ok FROM daily_snapshots WHERE account_id = ? LIMIT 1"
        ).bind(userTotalKey).first();

        let initializedSnapshot = false;
        if (!existingSnap) {
            await refreshUserTodayAllSnapshot(db, userId, { fxRate, ctx });
            initializedSnapshot = true;
        }

        results.push({
            user_id: userId,
            createdAccount,
            initializedSnapshot
        });
    }

    return results;
}
