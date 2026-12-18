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
 * 단일 계좌의 원통화(native) 및 원화 환산(krw) 평가 요약 계산
 * - 해외주식(USD) 계좌는 종목별 native 금액(소수점 2자리) 합산 후
 *   주식 평가금 / 총 매입원가 / 예수금을 각각 1원 단위 반올림 환산하고,
 *   순자산 = 주식 평가금(KRW) + 예수금(KRW)으로 정의하여
 *   단일 계좌 화면과 전체 계좌 종합(ALL) 간 1원 오차도 발생하지 않도록 통일한다.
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
    const investedKrw = convertToKrw(investedNative, currency, fxRate);
    const cashKrw = convertToKrw(cashNative, currency, fxRate);
    const profitKrw = stockEvalKrw - investedKrw;
    const netWorthKrw = stockEvalKrw + cashKrw;
    const totalAssetInvestedKrw = investedKrw + cashKrw;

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
            totalAssetInvested: totalAssetInvestedKrw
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
                totalAssetInvested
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

    const holdings = holdingsRes.results || [];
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
