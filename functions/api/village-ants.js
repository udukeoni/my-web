// functions/api/village-ants.js
// 전설개미마을 NPC(bf_ant, cm_ant) 상태 조회 및 1턴 시뮬레이션 실행 API

import {
    NPC_INITIAL_CASH_BALANCE,
    NPC_USER_IDS,
    computeAccountValuation,
    computeSummaryValuation,
    ensureNpcInitialAccountsAndSnapshots,
    getKstDateParts,
    normalizeAccountType,
    refreshUserTodayAllSnapshot,
    roundCurrency
} from '../_utils/valuation.js';
import {
    DEFAULT_FALLBACK_USD_KRW,
    FX_TICKER,
    getUsdKrwRate,
    isKrxTicker
} from '../_utils/quotes.js';

const ANT_PROFILES = {
    bf_ant: {
        ant_id: 'bf_ant',
        nickname: 'BF개미',
        strategy_name: '안전마진·저회전 가치분할 전략',
        persona: '20% 현금 버퍼를 지키며 안전마진이 확보된 우량주를 분할 매수하고 저회전 리밸런싱하는 가치투자 개미',
        minCashRatio: 0.20,
        targetOrderRatio: 0.11,
        maxSingleWeight: 0.30,
        rebalanceWeightPct: 32.0,
        takeProfitPct: 18.0,
        stopLossPct: -18.0
    },
    cm_ant: {
        ant_id: 'cm_ant',
        nickname: 'CM개미',
        strategy_name: '다원적 역발상·소수 집중 전략',
        persona: '시장 공포(FGI)·낙폭 구간에서 역발상 기회를 포착하고 리스크 역검증(Inversion)으로 소수 핵심 종목에 집중하는 개미',
        minCashRatio: 0.15,
        overheatCashRatio: 0.25,
        targetOrderRatio: 0.22,
        maxConcentrationCount: 3,
        maxSingleWeight: 0.40,
        takeProfitPct: 15.0,
        stopLossPct: -12.0
    }
};

function jsonResponse(data, status = 200) {
    return new Response(JSON.stringify(data), {
        status,
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store'
        }
    });
}

function verifySession(request) {
    const cookieHeader = request.headers.get('Cookie') || '';
    const cookies = Object.fromEntries(
        cookieHeader.split(';').map(c => {
            const [k, ...v] = c.trim().split('=');
            return [k, v.join('=')];
        })
    );

    const token = cookies['auth_token'];
    if (!token) {
        return { valid: false, error: '인증 세션이 없습니다. 로그인해 주세요.', status: 401 };
    }

    try {
        const decoded = decodeURIComponent(escape(atob(token)));
        const session = JSON.parse(decoded);
        if (!session || !session.user_id) {
            return { valid: false, error: '세션 정보가 올바르지 않습니다.', status: 401 };
        }
        return { valid: true, session };
    } catch (_) {
        return { valid: false, error: '세션 정보가 올바르지 않습니다.', status: 401 };
    }
}

async function resolveSessionActor(db, request) {
    const auth = verifySession(request);
    if (!auth.valid) {
        return { ok: false, status: auth.status, error: auth.error };
    }

    const dbUser = await db.prepare(
        'SELECT user_id, nickname, role, status FROM users WHERE user_id = ?'
    ).bind(auth.session.user_id).first();

    if (!dbUser) {
        return { ok: false, status: 401, error: '유효하지 않은 사용자 세션입니다.' };
    }
    if (dbUser.status === 'BLOCKED') {
        return { ok: false, status: 403, error: '정지(차단)된 계정은 접근할 수 없습니다.' };
    }
    if (String(dbUser.role || '').toUpperCase() === 'NPC') {
        return { ok: false, status: 403, error: 'NPC 계정은 접근할 수 없습니다.' };
    }

    const isAdmin = dbUser.role === 'ADMIN' || dbUser.user_id === 'antmaster84';
    return { ok: true, user: dbUser, isAdmin };
}

async function resolveAdminActor(db, request) {
    const actor = await resolveSessionActor(db, request);
    if (!actor.ok) return actor;
    if (!actor.isAdmin) {
        return { ok: false, status: 403, error: '관리자(ADMIN) 권한이 필요합니다.' };
    }
    return { ok: true, user: actor.user };
}

export async function ensureVillageAntTables(db) {
    await db.batch([
        db.prepare(`
            CREATE TABLE IF NOT EXISTS legend_ant_logs (
                log_id INTEGER PRIMARY KEY AUTOINCREMENT,
                ant_id TEXT NOT NULL,
                turn_id TEXT NOT NULL,
                action_type TEXT NOT NULL,
                ticker TEXT,
                asset_name TEXT,
                quantity INTEGER DEFAULT 0,
                unit_price INTEGER DEFAULT 0,
                settle_amount INTEGER DEFAULT 0,
                headline TEXT NOT NULL,
                reason TEXT,
                tier TEXT,
                net_worth INTEGER DEFAULT 0,
                profit_rate REAL DEFAULT 0,
                created_at TEXT NOT NULL
            )
        `),
        db.prepare(`
            CREATE INDEX IF NOT EXISTS idx_legend_ant_logs_ant_created
            ON legend_ant_logs (ant_id, created_at DESC, log_id DESC)
        `),
        db.prepare(`
            CREATE INDEX IF NOT EXISTS idx_legend_ant_logs_turn
            ON legend_ant_logs (turn_id, ant_id)
        `),
        db.prepare(`
            CREATE TABLE IF NOT EXISTS legend_ant_timetables (
                step_id INTEGER PRIMARY KEY AUTOINCREMENT,
                turn_id TEXT NOT NULL,
                ant_id TEXT NOT NULL,
                step_order INTEGER NOT NULL,
                step_key TEXT NOT NULL,
                step_title TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'DONE',
                summary TEXT NOT NULL,
                detail_json TEXT,
                created_at TEXT NOT NULL,
                UNIQUE (turn_id, ant_id, step_order)
            )
        `),
        db.prepare(`
            CREATE INDEX IF NOT EXISTS idx_legend_ant_timetables_ant_created
            ON legend_ant_timetables (ant_id, created_at DESC, step_order ASC)
        `),
        db.prepare(`
            CREATE TABLE IF NOT EXISTS legend_ant_preferences (
                target_id TEXT PRIMARY KEY,
                gender TEXT NOT NULL CHECK (gender IN ('male', 'female')),
                sprite_row INTEGER,
                custom_image TEXT,
                updated_by TEXT,
                updated_at TEXT NOT NULL
            )
        `),
        db.prepare(`
            CREATE TABLE IF NOT EXISTS legend_ant_auto_locks (
                kst_date TEXT PRIMARY KEY,
                turn_id TEXT NOT NULL,
                locked_at TEXT NOT NULL
            )
        `),
        db.prepare(`
            CREATE TABLE IF NOT EXISTS legend_ant_presence (
                user_id TEXT PRIMARY KEY,
                nickname TEXT NOT NULL,
                last_seen_at TEXT NOT NULL
            )
        `),
        db.prepare(`
            CREATE TABLE IF NOT EXISTS legend_ant_advice_logs (
                advice_id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id TEXT NOT NULL,
                ant_id TEXT NOT NULL,
                verdict TEXT NOT NULL,
                target_ticker TEXT,
                target_asset_name TEXT,
                headline TEXT NOT NULL,
                summary TEXT NOT NULL,
                rationale TEXT NOT NULL,
                check_points_json TEXT,
                metrics_json TEXT,
                portfolio_fingerprint TEXT,
                created_at TEXT NOT NULL
            )
        `),
        db.prepare(`
            CREATE INDEX IF NOT EXISTS idx_legend_ant_advice_logs_user_ant_created
            ON legend_ant_advice_logs (user_id, ant_id, created_at DESC, advice_id DESC)
        `),
        db.prepare(`
            CREATE TABLE IF NOT EXISTS legend_ant_advice_locks (
                kst_date TEXT PRIMARY KEY,
                batch_id TEXT NOT NULL,
                locked_at TEXT NOT NULL
            )
        `)
    ]);

    const prefColsRes = await db.prepare('PRAGMA table_info(legend_ant_preferences)').all();
    const prefCols = new Set((prefColsRes.results || []).map(c => c.name));
    const alterStmts = [];
    if (!prefCols.has('sprite_row')) {
        alterStmts.push(db.prepare('ALTER TABLE legend_ant_preferences ADD COLUMN sprite_row INTEGER'));
    }
    if (!prefCols.has('custom_image')) {
        alterStmts.push(db.prepare('ALTER TABLE legend_ant_preferences ADD COLUMN custom_image TEXT'));
    }
    if (alterStmts.length > 0) {
        await db.batch(alterStmts);
    }
}

export function computeAntTier(netWorth, profitRate) {
    const nw = Number(netWorth || 0);
    const pr = Number(profitRate || 0);
    if (pr >= 25 || nw >= 70000000) return '전설 개미';
    if (pr >= 12 || nw >= 58000000) return '슈퍼 개미';
    if (pr >= 4 || nw >= 52000000) return '베테랑 개미';
    if (pr >= -3) return '성실 개미';
    if (pr >= -12) return '고민 개미';
    return '동면 개미';
}

async function getEffectiveFxRate(db, ctx) {
    try {
        const cachedFx = await db.prepare(
            'SELECT price, prev_close, change_rate, traded_at FROM price_cache WHERE ticker = ?'
        ).bind(FX_TICKER).first();
        if (cachedFx && Number(cachedFx.price) > 0) {
            return {
                rate: Number(cachedFx.price),
                prevClose: Number(cachedFx.prev_close || cachedFx.price),
                changeRate: Number(cachedFx.change_rate || 0),
                tradedAt: cachedFx.traded_at || null,
                source: 'price_cache'
            };
        }
    } catch (_) {}

    try {
        const fxObj = await getUsdKrwRate({ db, force: false, ttlSec: 60, ctx });
        if (fxObj && Number(fxObj.rate) > 0) {
            return {
                rate: Number(fxObj.rate),
                prevClose: Number(fxObj.prev_close || fxObj.rate),
                changeRate: Number(fxObj.change_rate || 0),
                tradedAt: fxObj.traded_at || null,
                source: 'quotes'
            };
        }
    } catch (_) {}

    return {
        rate: DEFAULT_FALLBACK_USD_KRW,
        prevClose: DEFAULT_FALLBACK_USD_KRW,
        changeRate: 0,
        tradedAt: null,
        source: 'fallback'
    };
}

async function loadAntState(db, antId, fxRate) {
    const profile = ANT_PROFILES[antId] || {
        ant_id: antId,
        nickname: antId,
        strategy_name: '기본 전략',
        persona: ''
    };

    const userRow = await db.prepare(
        'SELECT user_id, nickname, role, status FROM users WHERE user_id = ?'
    ).bind(antId).first();

    const accountsRes = await db.prepare(`
        SELECT account_id, account_name, broker, account_type, strategy, cash_balance, user_id
        FROM accounts
        WHERE user_id = ?
        ORDER BY account_id ASC
    `).bind(antId).all();

    const accounts = (accountsRes.results || []).map(acc => {
        const normalizedType = normalizeAccountType(acc.account_type);
        return {
            ...acc,
            account_type: normalizedType,
            currency: normalizedType === '해외주식' ? 'USD' : 'KRW'
        };
    });

    let holdings = [];
    if (accounts.length > 0) {
        const accIds = accounts.map(a => a.account_id);
        const placeholders = accIds.map(() => '?').join(',');
        const holdingsRes = await db.prepare(`
            SELECT
                h.holding_id,
                h.account_id,
                h.ticker,
                h.quantity,
                h.avg_buy_price,
                h.total_buy_amount,
                h.target_weight,
                a.asset_name,
                a.sector,
                CASE
                    WHEN COALESCE(pc.price, 0) > 0 THEN pc.price
                    ELSE COALESCE(a.current_price, 0)
                END AS current_price,
                COALESCE(pc.change_rate, 0) AS change_rate,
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
                    THEN ROUND(h.quantity * (CASE WHEN COALESCE(pc.price, 0) > 0 THEN pc.price ELSE COALESCE(a.current_price, 0) END), 2)
                    ELSE ROUND(h.quantity * (CASE WHEN COALESCE(pc.price, 0) > 0 THEN pc.price ELSE COALESCE(a.current_price, 0) END))
                END AS eval_amount
            FROM holdings h
            JOIN accounts ac ON h.account_id = ac.account_id
            JOIN assets a ON h.ticker = a.ticker
            LEFT JOIN price_cache pc ON h.ticker = pc.ticker
            WHERE h.account_id IN (${placeholders}) AND h.quantity > 0
            ORDER BY eval_amount DESC, h.ticker ASC
        `).bind(...accIds).all();
        holdings = holdingsRes.results || [];
    }

    const summary = computeSummaryValuation({
        accounts,
        holdings,
        accountFilter: 'ALL',
        fxRate
    });

    const totalReturnRate = NPC_INITIAL_CASH_BALANCE > 0
        ? Number((((summary.netWorth - NPC_INITIAL_CASH_BALANCE) / NPC_INITIAL_CASH_BALANCE) * 100).toFixed(2))
        : 0;
    const tier = computeAntTier(summary.netWorth, totalReturnRate);

    const enrichedHoldings = holdings.map(h => {
        const buyAmt = Number(h.buy_amount || 0);
        const evalAmt = Number(h.eval_amount || 0);
        const profitAmt = evalAmt - buyAmt;
        const profitRate = buyAmt > 0 ? Number(((profitAmt / buyAmt) * 100).toFixed(2)) : 0;
        const weight = summary.netWorth > 0 ? Number(((evalAmt / summary.netWorth) * 100).toFixed(2)) : 0;
        return {
            ...h,
            profit_amount: profitAmt,
            profit_rate: profitRate,
            weight
        };
    });

    return {
        ant_id: antId,
        nickname: userRow?.nickname || profile.nickname,
        strategy_name: profile.strategy_name,
        persona: profile.persona,
        tier,
        cash_balance: summary.cashBalance,
        stock_eval: summary.totalStockEval,
        invested: summary.invested,
        net_worth: summary.netWorth,
        profit_amount: summary.netWorth - NPC_INITIAL_CASH_BALANCE,
        profit_rate: totalReturnRate,
        stock_profit_rate: summary.stockProfitRate,
        cash_weight: summary.cashWeight,
        accounts,
        holdings: enrichedHoldings
    };
}

function isKrxSixDigitTicker(ticker) {
    const t = String(ticker || '').trim();
    return /^\d{6}$/.test(t) && isKrxTicker(t);
}

function getKrxMarketStatus(date = new Date()) {
    const kst = new Date(date.getTime() + 9 * 60 * 60 * 1000);
    const day = kst.getUTCDay();
    const hour = kst.getUTCHours();
    const minute = kst.getUTCMinutes();
    const minutesOfDay = hour * 60 + minute;
    const hhmm = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;

    if (day === 0 || day === 6) {
        return {
            isOpen: false,
            code: 'KRX_WEEKEND_CLOSED',
            label: `한국장(KRX) 주말 휴장 (${hhmm} KST)`
        };
    }
    if (minutesOfDay < 9 * 60 || minutesOfDay > 15 * 60 + 30) {
        return {
            isOpen: false,
            code: 'KRX_OFF_HOURS',
            label: `한국장(KRX) 정규장(09:00~15:30 KST) 외 시간 (${hhmm} KST)`
        };
    }
    return {
        isOpen: true,
        code: 'KRX_REGULAR_OPEN',
        label: `한국장(KRX) 정규장 운영 중 (${hhmm} KST)`
    };
}

function withHoldReasonSteps(steps, { holdCode, holdLabel }) {
    return steps.map(step => {
        const prevDetail = step.detail && typeof step.detail === 'object' ? step.detail : {};
        const nextDetail = {
            ...prevDetail,
            market_scope: 'KRX_ONLY',
            currency: 'KRW',
            hold_reason: prevDetail.hold_reason || holdCode,
            hold_reason_label: prevDetail.hold_reason_label || holdLabel
        };
        const nextSummary = step.step_key === 'MARKET_ANALYSIS' && holdLabel && !String(step.summary || '').includes(holdLabel)
            ? `${step.summary} | 관망 사유: ${holdLabel}`
            : step.summary;
        return {
            ...step,
            summary: nextSummary,
            detail: nextDetail
        };
    });
}

async function loadMarketUniverse(db) {
    const res = await db.prepare(`
        SELECT
            a.ticker,
            a.asset_name,
            COALESCE(a.sector, '기타') AS sector,
            COALESCE(a.current_price, 0) AS asset_price,
            COALESCE(pc.price, 0) AS cache_price,
            COALESCE(pc.prev_close, 0) AS prev_close,
            COALESCE(pc.change_amount, 0) AS change_amount,
            COALESCE(pc.change_rate, 0) AS change_rate,
            pc.market_status,
            pc.traded_at
        FROM assets a
        LEFT JOIN price_cache pc ON a.ticker = pc.ticker
        WHERE a.ticker NOT IN ('CASH', 'FX_USDKRW')
          AND COALESCE(pc.price, a.current_price, 0) > 0
    `).all();

    return (res.results || [])
        .map(row => {
            const effectivePrice = Number(row.cache_price) > 0
                ? Number(row.cache_price)
                : Number(row.asset_price);
            return {
                ticker: String(row.ticker || '').trim(),
                asset_name: row.asset_name || row.ticker,
                sector: row.sector,
                price: effectivePrice,
                prev_close: Number(row.prev_close || effectivePrice),
                change_amount: Number(row.change_amount || 0),
                change_rate: Number(row.change_rate || 0),
                market_status: row.market_status || null,
                traded_at: row.traded_at || null,
                is_krx: isKrxSixDigitTicker(row.ticker)
            };
        })
        .filter(item => item.price > 0 && item.is_krx);
}

function computeMarketSentiment({ universe, fxRate }) {
    const avgChangeRate = universe.length > 0
        ? Number((universe.reduce((s, u) => s + Number(u.change_rate || 0), 0) / universe.length).toFixed(2))
        : 0;
    const advancers = universe.filter(u => u.change_rate > 0).length;
    const decliners = universe.filter(u => u.change_rate < 0).length;
    const fxRegime = fxRate >= 1420 ? '고환율 방어 국면' : (fxRate <= 1320 ? '원화 강세 우호 국면' : '환율 중립 국면');
    const breadthRatio = universe.length > 0 ? advancers / universe.length : 0.5;
    const fxPenalty = fxRate >= 1420 ? 8 : (fxRate <= 1320 ? -5 : 0);
    const fgiScore = Math.max(
        0,
        Math.min(100, Math.round(50 + (breadthRatio - 0.5) * 55 + avgChangeRate * 6 - fxPenalty))
    );

    let fgiRegime = '중립';
    if (fgiScore <= 25) fgiRegime = '극단적 공포';
    else if (fgiScore <= 45) fgiRegime = '공포';
    else if (fgiScore >= 80) fgiRegime = '극단적 탐욕';
    else if (fgiScore >= 65) fgiRegime = '탐욕';

    return {
        fxRate,
        fxRegime,
        avgChangeRate,
        advancers,
        decliners,
        fgiScore,
        fgiRegime,
        overheatFiltered: fgiScore >= 78
    };
}

function decideBfAntStrategy({ antState, profile, universe, primaryAccount, market, step1 }) {
    const krxHoldings = antState.holdings.filter(
        h => Number(h.quantity || 0) > 0 && isKrxSixDigitTicker(h.ticker) && h.currency !== 'USD'
    );
    const holdingsMap = new Map(krxHoldings.map(h => [h.ticker, h]));
    const activeHoldings = krxHoldings;
    const cashBalance = Number(primaryAccount.cash_balance || 0);
    const netWorth = Math.max(1, Number(antState.net_worth || cashBalance));
    const minCashBuffer = Math.round(netWorth * profile.minCashRatio);
    const cashWeightPct = Number(((cashBalance / netWorth) * 100).toFixed(1));

    // 1순위: 저회전 리밸런싱 및 가치 훼손 방어 매도 점검
    let sellCandidate = null;
    for (const h of activeHoldings) {
        const profitRate = Number(h.profit_rate || 0);
        const weight = Number(h.weight || 0);
        const isStopLoss = profitRate <= profile.stopLossPct;
        const isTakeProfit = profitRate >= profile.takeProfitPct;
        const isOverweight = weight >= profile.rebalanceWeightPct && profitRate >= 5.0;
        const isCashRecovery = cashBalance < minCashBuffer * 0.75 && profitRate >= 3.0;

        if (!isStopLoss && !isTakeProfit && !isOverweight && !isCashRecovery) continue;

        const marketItem = universe.find(u => u.ticker === h.ticker);
        const execPrice = marketItem ? marketItem.price : Number(h.current_price || 0);
        if (execPrice <= 0) continue;

        const priority = isStopLoss ? 4 : (isTakeProfit ? 3 : (isOverweight ? 2 : 1));
        if (!sellCandidate || priority > sellCandidate.priority) {
            sellCandidate = {
                holding: h,
                price: execPrice,
                priority,
                isStopLoss,
                isTakeProfit,
                isOverweight,
                isCashRecovery
            };
        }
    }

    if (sellCandidate) {
        const { holding, price, isStopLoss, isTakeProfit, isOverweight } = sellCandidate;
        const trimRatio = (isOverweight && !isStopLoss && !isTakeProfit) ? 0.30 : 0.40;
        const sellQty = Math.max(1, Math.floor(holding.quantity * trimRatio));
        const settleAmount = Math.round(sellQty * price);
        const triggerType = isStopLoss
            ? 'STOP_LOSS_DEFENSE'
            : (isTakeProfit ? 'TARGET_REBALANCE' : (isOverweight ? 'WEIGHT_REBALANCE' : 'CASH_BUFFER_RECOVERY'));
        const triggerLabel = isStopLoss
            ? `가치 훼손 방어선(${holding.profit_rate}%) 도달 일부 축소`
            : (isTakeProfit
                ? `장기 목표 수익(${holding.profit_rate}%) 도달 저회전 익절 리밸런싱`
                : (isOverweight
                    ? `단일 비중(${holding.weight}%) 과다에 따른 저회전 리밸런싱`
                    : `현금 버퍼(20%) 복구를 위한 소량 이익 실현`));

        return {
            action_type: '매도',
            account: primaryAccount,
            selected: { ticker: holding.ticker, asset_name: holding.asset_name, price, change_rate: holding.change_rate },
            quantity: sellQty,
            unit_price: Math.round(price),
            settle_amount: settleAmount,
            headline: isStopLoss
                ? `${holding.asset_name} ${sellQty}주 방어 축소로 안전마진을 재정비했어요.`
                : `${holding.asset_name} ${sellQty}주 저회전 리밸런싱으로 현금 버퍼를 보강했어요.`,
            reason: triggerLabel,
            steps: [
                step1,
                {
                    step_order: 2,
                    step_key: 'STOCK_SELECTION',
                    step_title: '종목 선택',
                    status: 'DONE',
                    summary: `${holding.asset_name}(${holding.ticker}) 선택 — ${triggerLabel}`,
                    detail: {
                        ticker: holding.ticker,
                        asset_name: holding.asset_name,
                        profit_rate: holding.profit_rate,
                        holding_weight_pct: holding.weight,
                        trigger: triggerType
                    }
                },
                {
                    step_order: 3,
                    step_key: 'ALLOCATION_SIZING',
                    step_title: '금액·비중 조절',
                    status: 'DONE',
                    summary: `저회전 원칙(${Math.round(trimRatio * 100)}% 부분 매도) 적용: ${holding.quantity}주 중 ${sellQty}주 매도, 현금 비중 ${cashWeightPct}% → 목표 20% 이상 확보`,
                    detail: {
                        sell_qty: sellQty,
                        trim_ratio: trimRatio,
                        unit_price: Math.round(price),
                        settle_amount: settleAmount,
                        cash_buffer_target_pct: 20
                    }
                },
                {
                    step_order: 4,
                    step_key: 'TRADE_EXECUTION',
                    step_title: '매매 실행',
                    status: 'DONE',
                    summary: `${holding.asset_name} ${sellQty}주 @ ${Math.round(price).toLocaleString()}원 저회전 리밸런싱 매도 체결`,
                    detail: {
                        action_type: '매도',
                        ticker: holding.ticker,
                        asset_name: holding.asset_name,
                        quantity: sellQty,
                        unit_price: Math.round(price),
                        settle_amount: settleAmount
                    }
                }
            ]
        };
    }

    // 2순위: 안전마진 점수 기반 분할매수 (현금 버퍼 20% 미만 시 매수 전면 차단 → 관망)
    const availableToSpend = Math.max(0, cashBalance - minCashBuffer);
    const trancheBudget = Math.round(netWorth * profile.targetOrderRatio);
    const MIN_SAFETY_SCORE = 40;

    if (cashBalance < minCashBuffer || availableToSpend <= 0) {
        const cashHoldReason = `현금 버퍼 20%(${minCashBuffer.toLocaleString()}원) 미만(현재 ${cashWeightPct}%, ${cashBalance.toLocaleString()}원)으로 신규·분할 매수를 전면 차단하고 관망합니다.`;
        return {
            action_type: '관망',
            account: primaryAccount,
            selected: null,
            quantity: 0,
            unit_price: 0,
            settle_amount: 0,
            headline: `${antState.nickname}: 현금 버퍼 20% 보호를 위해 매수를 멈추고 관망해요.`,
            reason: cashHoldReason,
            steps: withHoldReasonSteps([
                step1,
                {
                    step_order: 2,
                    step_key: 'STOCK_SELECTION',
                    step_title: '종목 선택',
                    status: 'SKIPPED',
                    summary: '한국장(KRX) 현금 버퍼(20%) 미달로 매수 후보 탐색 생략 (현금 보호 우선)',
                    detail: {
                        strategy: 'margin_of_safety',
                        hold_reason: 'CASH_BUFFER_BELOW_TARGET',
                        min_safety_score: MIN_SAFETY_SCORE
                    }
                },
                {
                    step_order: 3,
                    step_key: 'ALLOCATION_SIZING',
                    step_title: '금액·비중 조절',
                    status: 'DONE',
                    summary: cashHoldReason,
                    detail: {
                        hold_reason: 'CASH_BUFFER_BELOW_TARGET',
                        cash_balance: cashBalance,
                        cash_weight_pct: cashWeightPct,
                        cash_buffer_target_pct: 20,
                        min_cash_buffer: minCashBuffer,
                        available_to_spend: 0,
                        tranche_budget: trancheBudget
                    }
                },
                {
                    step_order: 4,
                    step_key: 'TRADE_EXECUTION',
                    step_title: '매매 실행',
                    status: 'DONE',
                    summary: '한국장(KRX) 현금 보호 원칙에 따라 관망 확정 (주문 미실행)',
                    detail: { action_type: '관망', hold_reason: 'CASH_BUFFER_BELOW_TARGET' }
                }
            ], { holdCode: 'CASH_BUFFER_BELOW_TARGET', holdLabel: cashHoldReason })
        };
    }

    const scoredCandidates = universe
        .map(u => {
            const existing = holdingsMap.get(u.ticker);
            const currentWeight = existing ? Number(existing.weight || 0) : 0;
            const currentEval = existing ? Number(existing.eval_amount || (existing.quantity * u.price)) : 0;
            const maxTickerCap = Math.round(netWorth * profile.maxSingleWeight);
            const remainingTickerRoom = Math.max(0, maxTickerCap - currentEval);

            // 안전마진 점수 계산 (보합·중립 구간은 관망 유도를 위해 낮은 점수 부여)
            let safetyScore = 0;
            if (u.change_rate >= -8.0 && u.change_rate <= -1.0) {
                safetyScore += 32 + Math.min(28, Math.abs(u.change_rate) * 4);
            } else if (u.change_rate > -1.0 && u.change_rate <= 0.5) {
                safetyScore += 12; // 애매한 보합·중립 구간은 기준점수(40점) 미달 유도
            } else {
                safetyScore -= 50; // 급락(-8% 미만) 또는 상승(+0.5% 초과) 배제
            }

            if (!existing) {
                safetyScore += 15; // 신규 분산 보너스
            } else if (currentWeight >= profile.maxSingleWeight * 100) {
                safetyScore -= 100; // 단일 종목 비중 상한(30%) 도달
            } else if (Number(existing.avg_buy_price || 0) > u.price) {
                safetyScore += 18; // 평단가 하회 분할매수 안전마진
            } else {
                safetyScore -= 10; // 평단가 상회 추격 매수 억제(저회전)
            }

            const maxBudgetForTicker = Math.min(availableToSpend, trancheBudget, remainingTickerRoom);
            return {
                ...u,
                safetyScore: Number(safetyScore.toFixed(1)),
                currentWeight,
                maxBudgetForTicker
            };
        })
        .filter(c => c.safetyScore >= MIN_SAFETY_SCORE && c.price <= availableToSpend && c.maxBudgetForTicker >= c.price)
        .sort((a, b) => b.safetyScore - a.safetyScore || a.change_rate - b.change_rate);

    const picked = scoredCandidates[0] || null;
    if (!picked) {
        const holdReason = `안전마진 기준점수(${MIN_SAFETY_SCORE}점 이상) 및 1회 분할매수 한도를 완벽히 충족하는 종목이 없어 보합·중립 구간 관망합니다.`;

        return {
            action_type: '관망',
            account: primaryAccount,
            selected: null,
            quantity: 0,
            unit_price: 0,
            settle_amount: 0,
            headline: `${antState.nickname}: 현금 비중 ${cashWeightPct}%를 지키며 확실한 안전마진 기회를 기다려요.`,
            reason: holdReason,
            steps: withHoldReasonSteps([
                step1,
                {
                    step_order: 2,
                    step_key: 'STOCK_SELECTION',
                    step_title: '종목 선택',
                    status: 'SKIPPED',
                    summary: `한국장(KRX) 안전마진 기준점수(${MIN_SAFETY_SCORE}점 이상·뚜렷한 눌림목·비중 30% 이하) 충족 후보 없음`,
                    detail: {
                        strategy: 'margin_of_safety',
                        hold_reason: 'SCORE_BELOW_THRESHOLD',
                        min_safety_score: MIN_SAFETY_SCORE,
                        candidate_count: scoredCandidates.length
                    }
                },
                {
                    step_order: 3,
                    step_key: 'ALLOCATION_SIZING',
                    step_title: '금액·비중 조절',
                    status: 'DONE',
                    summary: holdReason,
                    detail: {
                        hold_reason: 'SCORE_BELOW_THRESHOLD',
                        cash_balance: cashBalance,
                        cash_weight_pct: cashWeightPct,
                        cash_buffer_target_pct: 20,
                        min_cash_buffer: minCashBuffer,
                        available_to_spend: availableToSpend,
                        tranche_budget: trancheBudget
                    }
                },
                {
                    step_order: 4,
                    step_key: 'TRADE_EXECUTION',
                    step_title: '매매 실행',
                    status: 'DONE',
                    summary: '한국장(KRX) 관망 우선 원칙에 따라 주문 미실행 (저회전 유지)',
                    detail: { action_type: '관망', hold_reason: 'SCORE_BELOW_THRESHOLD' }
                }
            ], { holdCode: 'SCORE_BELOW_THRESHOLD', holdLabel: holdReason })
        };
    }

    const buyQty = Math.max(1, Math.floor(picked.maxBudgetForTicker / picked.price));
    const unitPrice = Math.round(picked.price);
    const settleAmount = buyQty * unitPrice;

    return {
        action_type: '매수',
        account: primaryAccount,
        selected: picked,
        quantity: buyQty,
        unit_price: unitPrice,
        settle_amount: settleAmount,
        headline: `${picked.asset_name} ${buyQty}주 안전마진 분할 매수 완료!`,
        reason: `${profile.strategy_name} 기준 ${picked.asset_name}(안전마진 ${picked.safetyScore}점, 등락 ${picked.change_rate >= 0 ? '+' : ''}${picked.change_rate}%) 분할 매수`,
        steps: [
            step1,
            {
                step_order: 2,
                step_key: 'STOCK_SELECTION',
                step_title: '종목 선택',
                status: 'DONE',
                summary: `${picked.asset_name}(${picked.ticker}) 선정 — 안전마진 점수 ${picked.safetyScore}점, 등락 ${picked.change_rate >= 0 ? '+' : ''}${picked.change_rate}%`,
                detail: {
                    ticker: picked.ticker,
                    asset_name: picked.asset_name,
                    price: unitPrice,
                    change_rate: picked.change_rate,
                    safety_score: picked.safetyScore
                }
            },
            {
                step_order: 3,
                step_key: 'ALLOCATION_SIZING',
                step_title: '금액·비중 조절',
                status: 'DONE',
                summary: `현금 버퍼 20%(${minCashBuffer.toLocaleString()}원) 보존 후 1회 분할 한도(${Math.round(profile.targetOrderRatio * 100)}%) 내 ${settleAmount.toLocaleString()}원(${buyQty}주) 배분`,
                detail: {
                    cash_balance: cashBalance,
                    cash_buffer_target_pct: 20,
                    min_cash_buffer: minCashBuffer,
                    tranche_budget: trancheBudget,
                    order_budget: picked.maxBudgetForTicker,
                    quantity: buyQty,
                    settle_amount: settleAmount
                }
            },
            {
                step_order: 4,
                step_key: 'TRADE_EXECUTION',
                step_title: '매매 실행',
                status: 'DONE',
                summary: `${picked.asset_name} ${buyQty}주 @ ${unitPrice.toLocaleString()}원 분할 매수 체결`,
                detail: {
                    action_type: '매수',
                    ticker: picked.ticker,
                    asset_name: picked.asset_name,
                    quantity: buyQty,
                    unit_price: unitPrice,
                    settle_amount: settleAmount
                }
            }
        ]
    };
}

function decideCmAntStrategy({ antState, profile, universe, primaryAccount, market, step1 }) {
    const krxHoldings = antState.holdings.filter(
        h => Number(h.quantity || 0) > 0 && isKrxSixDigitTicker(h.ticker) && h.currency !== 'USD'
    );
    const holdingsMap = new Map(krxHoldings.map(h => [h.ticker, h]));
    const activeHoldings = krxHoldings;
    const cashBalance = Number(primaryAccount.cash_balance || 0);
    const netWorth = Math.max(1, Number(antState.net_worth || cashBalance));
    const effectiveCashRatio = market.overheatFiltered ? profile.overheatCashRatio : profile.minCashRatio;
    const minCashBuffer = Math.round(netWorth * effectiveCashRatio);
    const cashWeightPct = Number(((cashBalance / netWorth) * 100).toFixed(1));

    const cmStep1 = {
        ...step1,
        summary: `${step1.summary} | 내재 FGI ${market.fgiScore}점(${market.fgiRegime}, 과열필터 ${market.overheatFiltered ? '발동' : '정상'})`,
        detail: {
            ...step1.detail,
            fgi_score: market.fgiScore,
            fgi_regime: market.fgiRegime,
            overheat_filter: market.overheatFiltered,
            concentration_limit: profile.maxConcentrationCount,
            current_holding_count: activeHoldings.length
        }
    };

    // 1순위: 리스크 역검증(Inversion) 기반 과열 축소 / 손익 관리 매도
    let sellCandidate = null;
    for (const h of activeHoldings) {
        const profitRate = Number(h.profit_rate || 0);
        const isStopLoss = profitRate <= profile.stopLossPct;
        const isTakeProfit = profitRate >= profile.takeProfitPct;
        const isOverheatTrim = market.overheatFiltered && profitRate >= 8.0;

        if (!isStopLoss && !isTakeProfit && !isOverheatTrim) continue;

        const marketItem = universe.find(u => u.ticker === h.ticker);
        const execPrice = marketItem ? marketItem.price : Number(h.current_price || 0);
        if (execPrice <= 0) continue;

        const priority = isStopLoss ? 3 : (isTakeProfit ? 2 : 1);
        if (!sellCandidate || priority > sellCandidate.priority) {
            sellCandidate = { holding: h, price: execPrice, priority, isStopLoss, isTakeProfit, isOverheatTrim };
        }
    }

    if (sellCandidate) {
        const { holding, price, isStopLoss, isTakeProfit } = sellCandidate;
        const sellQty = Math.max(1, Math.floor(holding.quantity * 0.5));
        const settleAmount = Math.round(sellQty * price);
        const inversionTrigger = isStopLoss
            ? 'FAILSAFE_STOP_LOSS'
            : (isTakeProfit ? 'CONTRARIAN_TAKE_PROFIT' : 'FGI_OVERHEAT_TRIM');
        const triggerLabel = isStopLoss
            ? `역검증 손실 한도(${holding.profit_rate}%) 도달 리스크 차단`
            : (isTakeProfit
                ? `역발상 목표 수익(+${holding.profit_rate}%) 달성 이익 실현`
                : `FGI ${market.fgiScore}점(${market.fgiRegime}) 과열 구간 비중 축소`);

        return {
            action_type: '매도',
            account: primaryAccount,
            selected: { ticker: holding.ticker, asset_name: holding.asset_name, price, change_rate: holding.change_rate },
            quantity: sellQty,
            unit_price: Math.round(price),
            settle_amount: settleAmount,
            headline: isStopLoss
                ? `${holding.asset_name} ${sellQty}주 역검증 손절로 하방 리스크를 차단했어요.`
                : `${holding.asset_name} ${sellQty}주 과열·목표 구간 분할 익절로 현금을 확보했어요.`,
            reason: triggerLabel,
            steps: [
                cmStep1,
                {
                    step_order: 2,
                    step_key: 'STOCK_SELECTION',
                    step_title: '종목 선택',
                    status: 'DONE',
                    summary: `${holding.asset_name}(${holding.ticker}) 선택 — ${triggerLabel}`,
                    detail: {
                        ticker: holding.ticker,
                        asset_name: holding.asset_name,
                        profit_rate: holding.profit_rate,
                        fgi_score: market.fgiScore,
                        inversion_trigger: inversionTrigger
                    }
                },
                {
                    step_order: 3,
                    step_key: 'ALLOCATION_SIZING',
                    step_title: '금액·비중 조절',
                    status: 'DONE',
                    summary: `보유 ${holding.quantity}주 중 50%(${sellQty}주) 매도로 ${settleAmount.toLocaleString()}원 회수 (목표 현금 버퍼 ${Math.round(effectiveCashRatio * 100)}%)`,
                    detail: {
                        sell_qty: sellQty,
                        unit_price: Math.round(price),
                        settle_amount: settleAmount,
                        effective_cash_ratio_pct: Math.round(effectiveCashRatio * 100),
                        inversion_check: 'RISK_OFF_EXECUTED'
                    }
                },
                {
                    step_order: 4,
                    step_key: 'TRADE_EXECUTION',
                    step_title: '매매 실행',
                    status: 'DONE',
                    summary: `${holding.asset_name} ${sellQty}주 @ ${Math.round(price).toLocaleString()}원 리스크 역검증 매도 체결`,
                    detail: {
                        action_type: '매도',
                        ticker: holding.ticker,
                        asset_name: holding.asset_name,
                        quantity: sellQty,
                        unit_price: Math.round(price),
                        settle_amount: settleAmount,
                        inversion_trigger: inversionTrigger
                    }
                }
            ]
        };
    }

    // 2순위: 다원적 역발상(FGI / 낙폭·과열 필터) + 소수 집중 한도 + 리스크 역검증(Inversion)
    const availableToSpend = Math.max(0, cashBalance - minCashBuffer);
    const concentrationBudget = Math.round(netWorth * profile.targetOrderRatio);
    const MIN_CONTRARIAN_SCORE = 45;

    // 현금 버퍼 미만 또는 FGI 과열 필터 발동 시 예외 없이 추가 매수 차단 → 관망
    if (cashBalance < minCashBuffer || availableToSpend <= 0 || market.overheatFiltered) {
        const isCashShort = cashBalance < minCashBuffer || availableToSpend <= 0;
        const holdCode = isCashShort ? 'CASH_BUFFER_BLOCKED' : 'FGI_OVERHEAT_BLOCKED';
        const blockReasons = [];
        if (isCashShort) {
            blockReasons.push(`현금 버퍼 ${Math.round(effectiveCashRatio * 100)}%(${minCashBuffer.toLocaleString()}원) 미달 — 현재 ${cashWeightPct}%`);
        }
        if (market.overheatFiltered) {
            blockReasons.push(`시장 FGI ${market.fgiScore}점(${market.fgiRegime}) 과열 필터 발동`);
        }
        const holdReason = `관망 우선 차단(${holdCode}): ${blockReasons.join(', ')}`;

        return {
            action_type: '관망',
            account: primaryAccount,
            selected: null,
            quantity: 0,
            unit_price: 0,
            settle_amount: 0,
            headline: `${antState.nickname}: ${isCashShort ? '현금 버퍼 보호' : '시장 과열 경계'}로 매수를 차단하고 관망합니다.`,
            reason: holdReason,
            steps: withHoldReasonSteps([
                cmStep1,
                {
                    step_order: 2,
                    step_key: 'STOCK_SELECTION',
                    step_title: '종목 선택',
                    status: 'SKIPPED',
                    summary: `한국장(KRX) 신규 진입 보류 — ${blockReasons.join(', ')}`,
                    detail: {
                        hold_reason: holdCode,
                        fgi_score: market.fgiScore,
                        fgi_regime: market.fgiRegime,
                        overheat_filter: market.overheatFiltered,
                        concentration_limit: profile.maxConcentrationCount,
                        current_holding_count: activeHoldings.length,
                        inversion_result: 'BLOCKED',
                        inversion_failures: blockReasons
                    }
                },
                {
                    step_order: 3,
                    step_key: 'ALLOCATION_SIZING',
                    step_title: '금액·비중 조절',
                    status: 'DONE',
                    summary: `${holdReason} (목표 현금 버퍼 ${Math.round(effectiveCashRatio * 100)}% 유지)`,
                    detail: {
                        hold_reason: holdCode,
                        cash_balance: cashBalance,
                        cash_weight_pct: cashWeightPct,
                        effective_cash_ratio_pct: Math.round(effectiveCashRatio * 100),
                        min_cash_buffer: minCashBuffer,
                        available_to_spend: availableToSpend,
                        concentration_budget: concentrationBudget
                    }
                },
                {
                    step_order: 4,
                    step_key: 'TRADE_EXECUTION',
                    step_title: '매매 실행',
                    status: 'DONE',
                    summary: `한국장(KRX) ${isCashShort ? '현금 보호' : '과열 필터'} 관망 확정 (주문 미실행)`,
                    detail: {
                        action_type: '관망',
                        hold_reason: holdCode,
                        inversion_result: 'BLOCKED',
                        block_reasons: blockReasons
                    }
                }
            ], { holdCode, holdLabel: holdReason })
        };
    }

    const evaluated = universe.map(u => {
        const existing = holdingsMap.get(u.ticker);
        const currentWeight = existing ? Number(existing.weight || 0) : 0;
        const currentEval = existing ? Number(existing.eval_amount || (existing.quantity * u.price)) : 0;
        const maxTickerCap = Math.round(netWorth * profile.maxSingleWeight);
        const remainingTickerRoom = Math.max(0, maxTickerCap - currentEval);
        const maxBudgetForTicker = Math.min(availableToSpend, concentrationBudget, remainingTickerRoom);

        // 다원적 역발상 점수 (FGI 중립·보합 구간은 기준점수 미달 유도)
        let contrarianScore = 0;
        if (u.change_rate <= -1.5 && u.change_rate >= -8.5) {
            contrarianScore += 32 + Math.abs(u.change_rate) * 5;
        } else if (u.change_rate > -1.5 && u.change_rate <= 0.5) {
            contrarianScore += 12; // 보합·약세 중립 구간
        } else {
            contrarianScore -= 40;
        }

        if (market.fgiScore <= 25) contrarianScore += 30;
        else if (market.fgiScore <= 45) contrarianScore += 20;
        else if (market.fgiScore >= 65) contrarianScore -= 35;

        if (existing && currentWeight < profile.maxSingleWeight * 100) {
            contrarianScore += 10; // 소수 핵심 종목 추가 집중
        }

        // 리스크 역검증(Inversion): 실패 시나리오 3종 점검 (1개라도 미충족 시 BLOCKED)
        const overheatOrFomoPass = !market.overheatFiltered && u.change_rate < 5.0;
        const concentrationAndKnifePass = u.change_rate >= -10.0
            && (Boolean(existing) || activeHoldings.length < profile.maxConcentrationCount)
            && currentWeight < profile.maxSingleWeight * 100;
        const liquidityPass = availableToSpend >= u.price && maxBudgetForTicker >= u.price;

        const inversionFailures = [];
        if (!overheatOrFomoPass) inversionFailures.push('FGI·단기급등 과열 추격 위험');
        if (!concentrationAndKnifePass) inversionFailures.push(`소수집중 한도(${profile.maxConcentrationCount}종목/40%) 또는 폭락 리스크`);
        if (!liquidityPass) inversionFailures.push('현금버퍼·주문예산 부족');

        const hasClearContrarianEdge = market.fgiScore <= 45 || u.change_rate <= -2.5;

        return {
            ...u,
            contrarianScore: Number(contrarianScore.toFixed(1)),
            currentWeight,
            maxBudgetForTicker,
            hasClearContrarianEdge,
            inversionPassed: inversionFailures.length === 0,
            inversionFailures
        };
    });

    const passedCandidates = evaluated
        .filter(c => c.inversionPassed && c.hasClearContrarianEdge && c.contrarianScore >= MIN_CONTRARIAN_SCORE)
        .sort((a, b) => b.contrarianScore - a.contrarianScore || a.change_rate - b.change_rate);

    const picked = passedCandidates[0] || null;
    if (!picked) {
        const bestBlocked = [...evaluated].sort((a, b) => b.contrarianScore - a.contrarianScore)[0] || null;
        const hasInversionFailure = Boolean(bestBlocked && bestBlocked.inversionFailures.length > 0);
        const holdCode = hasInversionFailure
            ? 'INVERSION_BLOCKED'
            : (market.fgiScore > 45 ? 'FGI_NEUTRAL_NO_EDGE' : 'CONTRARIAN_SCORE_LOW');
        const blockReasons = hasInversionFailure
            ? bestBlocked.inversionFailures
            : [`FGI ${market.fgiScore}점(${market.fgiRegime}) 구간에서 뚜렷한 역발상 기회(${MIN_CONTRARIAN_SCORE}점 이상) 미달`];
        const holdReason = hasInversionFailure
            ? `역검증(Inversion) 차단: ${blockReasons.join(', ')}`
            : `관망 우선: ${blockReasons.join(', ')}`;

        return {
            action_type: '관망',
            account: primaryAccount,
            selected: null,
            quantity: 0,
            unit_price: 0,
            settle_amount: 0,
            headline: `${antState.nickname}: 역발상·역검증 기준 미달로 현금 ${cashWeightPct}%를 지키며 관망합니다.`,
            reason: holdReason,
            steps: withHoldReasonSteps([
                cmStep1,
                {
                    step_order: 2,
                    step_key: 'STOCK_SELECTION',
                    step_title: '종목 선택',
                    status: 'SKIPPED',
                    summary: `한국장(KRX) 다원적 역발상·소수집중(${activeHoldings.length}/${profile.maxConcentrationCount}종목) 및 역검증 통과 후보 없음`,
                    detail: {
                        hold_reason: holdCode,
                        fgi_score: market.fgiScore,
                        fgi_regime: market.fgiRegime,
                        overheat_filter: market.overheatFiltered,
                        min_contrarian_score: MIN_CONTRARIAN_SCORE,
                        concentration_limit: profile.maxConcentrationCount,
                        current_holding_count: activeHoldings.length,
                        inversion_result: 'BLOCKED',
                        inversion_failures: blockReasons
                    }
                },
                {
                    step_order: 3,
                    step_key: 'ALLOCATION_SIZING',
                    step_title: '금액·비중 조절',
                    status: 'DONE',
                    summary: `${holdReason} (현금 버퍼 ${Math.round(effectiveCashRatio * 100)}% 유지)`,
                    detail: {
                        hold_reason: holdCode,
                        cash_balance: cashBalance,
                        cash_weight_pct: cashWeightPct,
                        effective_cash_ratio_pct: Math.round(effectiveCashRatio * 100),
                        min_cash_buffer: minCashBuffer,
                        available_to_spend: availableToSpend,
                        concentration_budget: concentrationBudget
                    }
                },
                {
                    step_order: 4,
                    step_key: 'TRADE_EXECUTION',
                    step_title: '매매 실행',
                    status: 'DONE',
                    summary: '한국장(KRX) 관망 우선 원칙(FGI 중립·역검증 BLOCKED)에 따라 주문 미실행',
                    detail: {
                        action_type: '관망',
                        hold_reason: holdCode,
                        inversion_result: 'BLOCKED',
                        block_reasons: blockReasons
                    }
                }
            ], { holdCode, holdLabel: holdReason })
        };
    }

    const buyQty = Math.max(1, Math.floor(picked.maxBudgetForTicker / picked.price));
    const unitPrice = Math.round(picked.price);
    const settleAmount = buyQty * unitPrice;

    return {
        action_type: '매수',
        account: primaryAccount,
        selected: picked,
        quantity: buyQty,
        unit_price: unitPrice,
        settle_amount: settleAmount,
        headline: `${picked.asset_name} ${buyQty}주 역발상·소수집중 매수 실행!`,
        reason: `${profile.strategy_name} 기준 FGI ${market.fgiScore}점(${market.fgiRegime})·역발상 ${picked.contrarianScore}점·역검증 통과`,
        steps: [
            cmStep1,
            {
                step_order: 2,
                step_key: 'STOCK_SELECTION',
                step_title: '종목 선택',
                status: 'DONE',
                summary: `${picked.asset_name}(${picked.ticker}) 선정 — 역발상 ${picked.contrarianScore}점(등락 ${picked.change_rate}%), 소수집중(${activeHoldings.length}/${profile.maxConcentrationCount}종목) 및 역검증 통과`,
                detail: {
                    ticker: picked.ticker,
                    asset_name: picked.asset_name,
                    price: unitPrice,
                    change_rate: picked.change_rate,
                    contrarian_score: picked.contrarianScore,
                    fgi_score: market.fgiScore,
                    inversion_result: 'PASS'
                }
            },
            {
                step_order: 3,
                step_key: 'ALLOCATION_SIZING',
                step_title: '금액·비중 조절',
                status: 'DONE',
                summary: `현금 버퍼 ${Math.round(effectiveCashRatio * 100)}%(${minCashBuffer.toLocaleString()}원) 및 단일종목 40% 한도 내 ${settleAmount.toLocaleString()}원(${buyQty}주) 집중 배분`,
                detail: {
                    cash_balance: cashBalance,
                    effective_cash_ratio_pct: Math.round(effectiveCashRatio * 100),
                    min_cash_buffer: minCashBuffer,
                    concentration_limit: profile.maxConcentrationCount,
                    max_single_weight_pct: Math.round(profile.maxSingleWeight * 100),
                    order_budget: picked.maxBudgetForTicker,
                    quantity: buyQty,
                    settle_amount: settleAmount
                }
            },
            {
                step_order: 4,
                step_key: 'TRADE_EXECUTION',
                step_title: '매매 실행',
                status: 'DONE',
                summary: `${picked.asset_name} ${buyQty}주 @ ${unitPrice.toLocaleString()}원 역발상 집중 매수 체결 (역검증 PASS)`,
                detail: {
                    action_type: '매수',
                    ticker: picked.ticker,
                    asset_name: picked.asset_name,
                    quantity: buyQty,
                    unit_price: unitPrice,
                    settle_amount: settleAmount,
                    inversion_result: 'PASS'
                }
            }
        ]
    };
}

function decideAntStrategy({ antState, universe, fxInfo, enforceMarketHours = false }) {
    const profile = ANT_PROFILES[antState.ant_id] || ANT_PROFILES.bf_ant;
    const primaryAccount = antState.accounts.find(a => a.currency === 'KRW') || antState.accounts[0] || null;
    const fxRate = Number(fxInfo.rate || DEFAULT_FALLBACK_USD_KRW);
    const market = computeMarketSentiment({ universe, fxRate });
    const krxMarketStatus = getKrxMarketStatus();

    const step1 = {
        step_order: 1,
        step_key: 'MARKET_ANALYSIS',
        step_title: '시황 분석',
        status: 'DONE',
        summary: `한국장(KRX·KRW) 감시 ${universe.length}종목 평균 ${market.avgChangeRate >= 0 ? '+' : ''}${market.avgChangeRate}% (상승 ${market.advancers} / 하락 ${market.decliners}) · ${krxMarketStatus.label}`,
        detail: {
            market_scope: 'KRX_ONLY',
            currency: 'KRW',
            krx_market_open: krxMarketStatus.isOpen,
            krx_market_status: krxMarketStatus.code,
            fx_rate: fxRate,
            fx_regime: market.fxRegime,
            universe_count: universe.length,
            avg_change_rate: market.avgChangeRate,
            advancers: market.advancers,
            decliners: market.decliners,
            fgi_score: market.fgiScore,
            fgi_regime: market.fgiRegime
        }
    };

    if (enforceMarketHours && !krxMarketStatus.isOpen) {
        const closedReason = `${krxMarketStatus.label}이므로 한국장(KRX) 매매를 실행하지 않고 관망합니다.`;
        const baseStep1 = antState.ant_id === 'cm_ant'
            ? {
                ...step1,
                summary: `${step1.summary} | 내재 FGI ${market.fgiScore}점(${market.fgiRegime})`,
                detail: { ...step1.detail, overheat_filter: market.overheatFiltered }
            }
            : step1;

        return {
            action_type: '관망',
            account: primaryAccount,
            selected: null,
            quantity: 0,
            unit_price: 0,
            settle_amount: 0,
            headline: `${antState.nickname}: ${krxMarketStatus.label}에 따라 관망합니다.`,
            reason: closedReason,
            steps: withHoldReasonSteps([
                baseStep1,
                {
                    step_order: 2,
                    step_key: 'STOCK_SELECTION',
                    step_title: '종목 선택',
                    status: 'SKIPPED',
                    summary: `${krxMarketStatus.label}으로 한국장(KRX) 종목 탐색 생략`,
                    detail: { hold_reason: krxMarketStatus.code }
                },
                {
                    step_order: 3,
                    step_key: 'ALLOCATION_SIZING',
                    step_title: '금액·비중 조절',
                    status: 'DONE',
                    summary: `장외/휴장 관망 — 현금 ${Number(antState.cash_balance || 0).toLocaleString()}원(${Number(antState.cash_weight || 0)}%) 유지`,
                    detail: {
                        hold_reason: krxMarketStatus.code,
                        cash_balance: Number(antState.cash_balance || 0),
                        cash_weight_pct: Number(antState.cash_weight || 0)
                    }
                },
                {
                    step_order: 4,
                    step_key: 'TRADE_EXECUTION',
                    step_title: '매매 실행',
                    status: 'DONE',
                    summary: `${krxMarketStatus.label}으로 관망 확정 (주문 미실행)`,
                    detail: { action_type: '관망', hold_reason: krxMarketStatus.code }
                }
            ], { holdCode: krxMarketStatus.code, holdLabel: closedReason })
        };
    }

    if (!primaryAccount || primaryAccount.currency !== 'KRW' || universe.length === 0) {
        const holdCode = !primaryAccount || primaryAccount.currency !== 'KRW'
            ? 'NO_KRW_ACCOUNT'
            : 'EMPTY_KRX_UNIVERSE';
        const reason = holdCode === 'NO_KRW_ACCOUNT'
            ? '거래 가능한 한국장(KRW) 기본 계좌가 없어 관망합니다.'
            : '유효한 시세 데이터가 있는 한국장(KRX 6자리) 종목이 없어 관망합니다.';
        const emptyStep1 = antState.ant_id === 'cm_ant'
            ? {
                ...step1,
                summary: `${step1.summary} | 내재 FGI ${market.fgiScore}점(${market.fgiRegime})`,
                detail: { ...step1.detail, overheat_filter: market.overheatFiltered }
            }
            : step1;

        return {
            action_type: '관망',
            account: primaryAccount,
            selected: null,
            quantity: 0,
            unit_price: 0,
            settle_amount: 0,
            headline: `${antState.nickname}: 시장을 지켜보며 현금을 보존 중입니다.`,
            reason,
            steps: withHoldReasonSteps([
                emptyStep1,
                { step_order: 2, step_key: 'STOCK_SELECTION', step_title: '종목 선택', status: 'SKIPPED', summary: reason, detail: { hold_reason: holdCode } },
                { step_order: 3, step_key: 'ALLOCATION_SIZING', step_title: '금액·비중 조절', status: 'SKIPPED', summary: `체결 대상 없음 — ${reason}`, detail: { hold_reason: holdCode } },
                { step_order: 4, step_key: 'TRADE_EXECUTION', step_title: '매매 실행', status: 'DONE', summary: '한국장(KRX) 관망 완료 (주문 미실행)', detail: { action_type: '관망', hold_reason: holdCode } }
            ], { holdCode, holdLabel: reason })
        };
    }

    if (antState.ant_id === 'bf_ant') {
        return decideBfAntStrategy({ antState, profile, universe, primaryAccount, market, step1 });
    }
    return decideCmAntStrategy({ antState, profile, universe, primaryAccount, market, step1 });
}

async function getTradeLogsSchema(db) {
    try {
        const res = await db.prepare('PRAGMA table_info(trade_logs)').all();
        const cols = new Set((res.results || []).map(r => String(r.name || '').trim()).filter(Boolean));
        return {
            exists: cols.size > 0,
            cols
        };
    } catch (_) {
        return { exists: false, cols: new Set() };
    }
}

function buildTradeLogInsertStmt(db, tradeLogSchema, {
    tradeDate,
    accountId,
    tradeType,
    ticker,
    quantity,
    unitPrice,
    settleAmount,
    memo,
    dateTimeStr
}) {
    if (!tradeLogSchema || !tradeLogSchema.exists) return null;
    const cols = tradeLogSchema.cols;
    const candidateFields = [
        ['trade_date', tradeDate],
        ['account_id', accountId],
        ['trade_type', tradeType],
        ['ticker', ticker],
        ['quantity', quantity],
        ['unit_price', unitPrice],
        ['settle_amount', settleAmount],
        ['fee', 0],
        ['tax', 0],
        ['memo', memo],
        ['created_at', dateTimeStr],
        ['updated_at', dateTimeStr],
        ['logged_at', dateTimeStr],
        ['traded_at', dateTimeStr]
    ];

    const activeFields = candidateFields.filter(([col]) => cols.has(col));
    if (activeFields.length === 0) return null;

    const colNames = activeFields.map(([col]) => col).join(', ');
    const placeholders = activeFields.map(() => '?').join(', ');
    const values = activeFields.map(([, val]) => val);
    return db.prepare(`INSERT INTO trade_logs (${colNames}) VALUES (${placeholders})`).bind(...values);
}

async function applyTradeToLedger(db, { antId, decision, dateStr, dateTimeStr, tradeLogSchema }) {
    if (decision.action_type === '관망' || !decision.account || !decision.selected || decision.quantity <= 0) {
        return;
    }

    const resolvedTradeLogSchema = tradeLogSchema || await getTradeLogsSchema(db);
    const accountId = decision.account.account_id;
    const ticker = decision.selected.ticker;
    const qty = decision.quantity;
    const unitPrice = decision.unit_price;
    const settleAmount = decision.settle_amount;
    const memo = `[전설개미마을 턴] ${decision.reason}`;

    if (decision.action_type === '매수') {
        const existing = await db.prepare(
            'SELECT holding_id, quantity, avg_buy_price, total_buy_amount FROM holdings WHERE account_id = ? AND ticker = ?'
        ).bind(accountId, ticker).first();

        const statements = [
            db.prepare('UPDATE accounts SET cash_balance = cash_balance - ? WHERE account_id = ?')
                .bind(settleAmount, accountId)
        ];

        const tradeLogStmt = buildTradeLogInsertStmt(db, resolvedTradeLogSchema, {
            tradeDate: dateStr,
            accountId,
            tradeType: '매수',
            ticker,
            quantity: qty,
            unitPrice,
            settleAmount,
            memo,
            dateTimeStr
        });
        if (tradeLogStmt) {
            statements.push(tradeLogStmt);
        }

        if (existing) {
            const oldQty = Number(existing.quantity || 0);
            const oldTotal = Number(existing.total_buy_amount || 0) > 0
                ? Number(existing.total_buy_amount)
                : Math.round(oldQty * Number(existing.avg_buy_price || 0));
            const newQty = oldQty + qty;
            const newTotal = oldTotal + settleAmount;
            const newAvg = newQty > 0 ? Number((newTotal / newQty).toFixed(2)) : unitPrice;

            statements.push(
                db.prepare('UPDATE holdings SET quantity = ?, avg_buy_price = ?, total_buy_amount = ? WHERE holding_id = ?')
                    .bind(newQty, newAvg, newTotal, existing.holding_id)
            );
        } else {
            statements.push(
                db.prepare(`
                    INSERT INTO holdings (account_id, ticker, quantity, avg_buy_price, total_buy_amount, target_weight)
                    VALUES (?, ?, ?, ?, ?, 0.0)
                `).bind(accountId, ticker, qty, unitPrice, settleAmount)
            );
        }

        await db.batch(statements);
        return;
    }

    if (decision.action_type === '매도') {
        const existing = await db.prepare(
            'SELECT holding_id, quantity, avg_buy_price, total_buy_amount FROM holdings WHERE account_id = ? AND ticker = ?'
        ).bind(accountId, ticker).first();

        if (!existing || Number(existing.quantity || 0) < qty) {
            return;
        }

        const oldQty = Number(existing.quantity);
        const oldTotal = Number(existing.total_buy_amount || 0) > 0
            ? Number(existing.total_buy_amount)
            : Math.round(oldQty * Number(existing.avg_buy_price || 0));

        const statements = [
            db.prepare('UPDATE accounts SET cash_balance = cash_balance + ? WHERE account_id = ?')
                .bind(settleAmount, accountId)
        ];

        const tradeLogStmt = buildTradeLogInsertStmt(db, resolvedTradeLogSchema, {
            tradeDate: dateStr,
            accountId,
            tradeType: '매도',
            ticker,
            quantity: qty,
            unitPrice,
            settleAmount,
            memo,
            dateTimeStr
        });
        if (tradeLogStmt) {
            statements.push(tradeLogStmt);
        }

        if (qty >= oldQty) {
            statements.push(
                db.prepare('DELETE FROM holdings WHERE holding_id = ?').bind(existing.holding_id)
            );
        } else {
            const newQty = oldQty - qty;
            const newTotal = Math.max(0, Math.round(oldTotal * (newQty / oldQty)));
            statements.push(
                db.prepare('UPDATE holdings SET quantity = ?, total_buy_amount = ? WHERE holding_id = ?')
                    .bind(newQty, newTotal, existing.holding_id)
            );
        }

        await db.batch(statements);
    }
}

async function upsertPrimaryAccountSnapshot(db, antState, fxRate, dateStr, dateTimeStr) {
    const primary = antState.accounts[0];
    if (!primary) return;

    const accHoldings = antState.holdings.filter(h => h.account_id === primary.account_id);
    const val = computeAccountValuation({ account: primary, holdings: accHoldings, fxRate });

    await db.prepare(`
        INSERT INTO daily_snapshots (snapshot_date, account_id, invested, net_worth, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(snapshot_date, account_id) DO UPDATE SET
            invested = excluded.invested,
            net_worth = excluded.net_worth,
            updated_at = excluded.updated_at
    `).bind(
        dateStr,
        primary.account_id,
        roundCurrency(val.krw.totalAssetInvested, 'KRW'),
        roundCurrency(val.krw.netWorth, 'KRW'),
        dateTimeStr
    ).run();
}

async function loadUserPortfolioForAdvice(db, userId, fxRate) {
    const accountsRes = await db.prepare(`
        SELECT account_id, account_name, broker, account_type, strategy, cash_balance, user_id
        FROM accounts
        WHERE user_id = ?
        ORDER BY account_id ASC
    `).bind(userId).all();

    const accounts = (accountsRes.results || []).map(acc => {
        const normalizedType = normalizeAccountType(acc.account_type);
        return {
            ...acc,
            account_type: normalizedType,
            currency: normalizedType === '해외주식' ? 'USD' : 'KRW'
        };
    });

    let holdings = [];
    if (accounts.length > 0) {
        const accIds = accounts.map(a => a.account_id);
        const placeholders = accIds.map(() => '?').join(',');
        const holdingsRes = await db.prepare(`
            SELECT
                h.ticker,
                h.quantity,
                h.avg_buy_price,
                h.total_buy_amount,
                h.target_weight,
                ac.account_type,
                a.asset_name,
                COALESCE(a.sector, '기타') AS sector,
                CASE
                    WHEN COALESCE(pc.price, 0) > 0 THEN pc.price
                    ELSE COALESCE(a.current_price, 0)
                END AS current_price,
                COALESCE(pc.change_rate, 0) AS change_rate,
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
                    THEN ROUND(h.quantity * (CASE WHEN COALESCE(pc.price, 0) > 0 THEN pc.price ELSE COALESCE(a.current_price, 0) END), 2)
                    ELSE ROUND(h.quantity * (CASE WHEN COALESCE(pc.price, 0) > 0 THEN pc.price ELSE COALESCE(a.current_price, 0) END))
                END AS eval_amount
            FROM holdings h
            JOIN accounts ac ON h.account_id = ac.account_id
            JOIN assets a ON h.ticker = a.ticker
            LEFT JOIN price_cache pc ON h.ticker = pc.ticker
            WHERE h.account_id IN (${placeholders}) AND h.quantity > 0
            ORDER BY h.ticker ASC
        `).bind(...accIds).all();
        holdings = holdingsRes.results || [];
    }

    const summary = computeSummaryValuation({
        accounts,
        holdings,
        accountFilter: 'ALL',
        fxRate
    });

    const byTicker = new Map();
    for (const h of holdings) {
        const isUsd = normalizeAccountType(h.account_type) === '해외주식';
        const mult = isUsd ? fxRate : 1;
        const evalKrw = Number(h.eval_amount || 0) * mult;
        const buyKrw = Number(h.buy_amount || 0) * mult;
        const ticker = String(h.ticker || '').trim();
        if (!ticker) continue;
        if (!byTicker.has(ticker)) {
            byTicker.set(ticker, {
                ticker,
                asset_name: h.asset_name || ticker,
                sector: h.sector || '기타',
                eval_krw: 0,
                buy_krw: 0,
                change_rate: Number(h.change_rate || 0)
            });
        }
        const agg = byTicker.get(ticker);
        agg.eval_krw += evalKrw;
        agg.buy_krw += buyKrw;
    }

    const netWorth = Number(summary.netWorth || 0);
    const aggregatedHoldings = Array.from(byTicker.values())
        .map(item => {
            const profitAmt = item.eval_krw - item.buy_krw;
            const profitRate = item.buy_krw > 0 ? Number(((profitAmt / item.buy_krw) * 100).toFixed(2)) : 0;
            const weight = netWorth > 0 ? Number(((item.eval_krw / netWorth) * 100).toFixed(2)) : 0;
            return {
                ...item,
                profit_rate: profitRate,
                weight
            };
        })
        .sort((a, b) => b.eval_krw - a.eval_krw);

    return {
        netWorth,
        cashBalance: Number(summary.cashBalance || 0),
        cashWeight: Number(summary.cashWeight || 0),
        stockEval: Number(summary.totalStockEval || 0),
        stockProfitRate: Number(summary.stockProfitRate || 0),
        holdings: aggregatedHoldings
    };
}

function buildBfUserAdvice({ portfolio, fxInfo, market }) {
    const profile = ANT_PROFILES.bf_ant;
    const holdings = portfolio.holdings || [];
    const cashWeight = Number(portfolio.cashWeight || 0);
    const netWorth = Number(portfolio.netWorth || 0);
    const fxRate = Number(fxInfo.rate || DEFAULT_FALLBACK_USD_KRW);
    const topHolding = holdings[0] || null;
    const overweightHolding = holdings.find(h => h.weight >= profile.rebalanceWeightPct) || null;
    const takeProfitHolding = holdings.find(h => h.profit_rate >= profile.takeProfitPct && h.weight >= 15) || null;
    const stopCheckHolding = holdings.find(h => h.profit_rate <= profile.stopLossPct) || null;
    const dipValueHolding = holdings
        .filter(h => (h.profit_rate <= -6 || h.change_rate <= -2.0) && h.weight < 25)
        .sort((a, b) => a.profit_rate - b.profit_rate)[0] || null;

    let verdict = '관망';
    let target = topHolding;
    let headline = '';
    let rationale = '';

    if (netWorth <= 0 || holdings.length === 0) {
        verdict = holdings.length === 0 && portfolio.cashBalance > 0 ? '분할검토' : '관망';
        target = null;
        headline = portfolio.cashBalance > 0
            ? `현금 ${Math.round(portfolio.cashBalance).toLocaleString('ko-KR')}원 대기 중 · 안전마진 우량주 10% 내외 분할 검토`
            : '등록된 보유 종목·예수금이 없어 자산 입력 후 안전마진 진단을 시작하세요.';
        rationale = 'BF개미 기준 20% 현금 버퍼를 유지하면서 내재가치 대비 할인된 우량주에 소액 분할 진입하는 전략을 권장합니다.';
    } else if (cashWeight < 20) {
        const trimCandidate = overweightHolding || takeProfitHolding || topHolding;
        target = trimCandidate;
        if (trimCandidate && (trimCandidate.weight >= 30 || trimCandidate.profit_rate >= 15)) {
            verdict = '비중축소';
            headline = `현금 ${cashWeight.toFixed(1)}%로 20% 버퍼 미달 · ${trimCandidate.asset_name} 일부 익절·축소 권장`;
            rationale = `현금 비중(${cashWeight.toFixed(1)}%)이 안전마진 최소 버퍼(20%)보다 낮습니다. 비중 ${trimCandidate.weight.toFixed(1)}%·수익률 ${trimCandidate.profit_rate >= 0 ? '+' : ''}${trimCandidate.profit_rate.toFixed(1)}%인 ${trimCandidate.asset_name} 일부 축소로 하락 방어 여력을 확보하세요.`;
        } else {
            verdict = '현금확보';
            headline = `현금 버퍼 ${cashWeight.toFixed(1)}% (20% 미만) · 신규 매수 보류 및 현금 보충 권장`;
            rationale = `현재 현금 비중이 ${cashWeight.toFixed(1)}%로 안전 버퍼(20%)에 못 미칩니다. 추가 매수를 멈추고 배당·이자·추가 입금으로 현금 완충 지대를 먼저 복원하세요.`;
        }
    } else if (overweightHolding) {
        verdict = '리밸런싱';
        target = overweightHolding;
        headline = `${overweightHolding.asset_name} 비중 ${overweightHolding.weight.toFixed(1)}% 과다 · 30% 이하 리밸런싱 검토`;
        rationale = `단일 종목 비중이 ${overweightHolding.weight.toFixed(1)}%로 BF개미 리밸런싱 기준(32%)을 상회합니다. 초과 비중을 덜어내어 포트폴리오 변동성을 낮추세요.`;
    } else if (takeProfitHolding) {
        verdict = '비중축소';
        target = takeProfitHolding;
        headline = `${takeProfitHolding.asset_name} +${takeProfitHolding.profit_rate.toFixed(1)}% 수익 · 분할 익절로 안전마진 확보`;
        rationale = `목표 익절 기준(+18%)에 도달한 ${takeProfitHolding.asset_name}의 일부 차익을 실현해 현금 버퍼(${cashWeight.toFixed(1)}%)를 두텁게 유지하는 저회전 전략이 유효합니다.`;
    } else if (stopCheckHolding) {
        verdict = '비중점검';
        target = stopCheckHolding;
        headline = `${stopCheckHolding.asset_name} ${stopCheckHolding.profit_rate.toFixed(1)}% 손실 · 기업 펀더멘털 재점검 필요`;
        rationale = `손실 폭이 -18% 기준에 도달했습니다. 단순 물타기 대신 실적·배당·부채비율 훼손 여부를 확인한 뒤 보유 또는 축소를 결정하세요.`;
    } else if (cashWeight >= 25 && (dipValueHolding || market.fgiScore <= 45)) {
        verdict = '분할검토';
        target = dipValueHolding || holdings[holdings.length - 1] || topHolding;
        const targetName = target ? target.asset_name : '우량 저평가주';
        headline = `현금 ${cashWeight.toFixed(1)}% 여유 · ${targetName} 안전마진 분할 매수 검토`;
        rationale = `현금 버퍼(${cashWeight.toFixed(1)}%)가 충분하고 시장 심리(FGI ${market.fgiScore}점) 또는 단기 낙폭으로 안전마진이 확대되었습니다. 1회 10% 내외 분할 매수를 검토할 수 있습니다.`;
    } else {
        verdict = '관망';
        target = topHolding;
        headline = `현금 ${cashWeight.toFixed(1)}%·최대비중 ${(topHolding?.weight || 0).toFixed(1)}% 균형 양호 · 저회전 관망 유지`;
        rationale = `현금 버퍼(20% 이상)와 단일 종목 분산 기준(30% 이하)이 모두 안정적입니다. 불필요한 매매를 줄이고 기업 가치 성장을 기다리세요.`;
    }

    const checkPoints = [
        `현금 버퍼: ${cashWeight.toFixed(1)}% (권장 20.0% 이상)`,
        topHolding
            ? `최대 비중: ${topHolding.asset_name} ${topHolding.weight.toFixed(1)}% (상한 30.0%)`
            : '최대 비중: 보유 종목 없음',
        `환율·심리: USD/KRW ${Math.round(fxRate).toLocaleString('ko-KR')}원 · FGI ${market.fgiScore}점(${market.fgiRegime})`
    ];

    return {
        ant_id: 'bf_ant',
        ant_nickname: profile.nickname,
        strategy_name: profile.strategy_name,
        verdict,
        target_ticker: target ? target.ticker : null,
        target_asset_name: target ? target.asset_name : null,
        headline,
        summary: headline,
        rationale,
        check_points: checkPoints,
        metrics: {
            cash_weight: Number(cashWeight.toFixed(1)),
            top_weight: topHolding ? Number(topHolding.weight.toFixed(1)) : 0,
            holdings_count: holdings.length,
            fgi_score: market.fgiScore,
            fgi_regime: market.fgiRegime,
            fx_rate: Math.round(fxRate)
        }
    };
}

function buildCmUserAdvice({ portfolio, fxInfo, market }) {
    const profile = ANT_PROFILES.cm_ant;
    const holdings = portfolio.holdings || [];
    const cashWeight = Number(portfolio.cashWeight || 0);
    const netWorth = Number(portfolio.netWorth || 0);
    const fxRate = Number(fxInfo.rate || DEFAULT_FALLBACK_USD_KRW);
    const topHolding = holdings[0] || null;
    const top3WeightSum = holdings.slice(0, 3).reduce((sum, h) => sum + Number(h.weight || 0), 0);
    const maxWeightHolding = holdings.find(h => h.weight >= 40) || null;
    const surgeHolding = holdings.find(h => h.change_rate >= 4.0 || h.profit_rate >= profile.takeProfitPct) || null;
    const drawdownHolding = holdings.find(h => h.profit_rate <= profile.stopLossPct) || null;
    const contrarianCandidate = holdings
        .filter(h => (h.change_rate <= -2.5 || (h.profit_rate <= -4 && h.profit_rate > -12)) && h.weight < 30)
        .sort((a, b) => a.change_rate - b.change_rate)[0] || null;

    let verdict = '관망';
    let target = topHolding;
    let headline = '';
    let rationale = '';

    if (netWorth <= 0 || holdings.length === 0) {
        verdict = '관망';
        target = null;
        headline = `FGI ${market.fgiScore}점(${market.fgiRegime}) · 역검증 통과 핵심 종목 출현 시까지 현금 대기`;
        rationale = 'CM개미는 확실한 역발상 우위(공포 구간·낙폭 과대)와 리스크 역검증(Inversion)을 통과한 소수 핵심 종목에만 자본을 배치합니다.';
    } else if (market.overheatFiltered || (market.fgiScore >= 68 && surgeHolding)) {
        verdict = '비중축소';
        target = surgeHolding || topHolding;
        const targetName = target ? target.asset_name : '상승 종목';
        headline = `FGI ${market.fgiScore}점(${market.fgiRegime}) 과열 필터 · 추격 금지 및 ${targetName} 일부 익절`;
        rationale = `시장 탐욕 과열 구간(과열 기준 FGI 78점)에서는 FOMO 추격을 차단하고, 과열 시 현금 기준(25%) 이상 확보를 위해 ${targetName} 일부 비중 축소를 권장합니다.`;
    } else if (drawdownHolding) {
        verdict = '역검증경고';
        target = drawdownHolding;
        headline = `${drawdownHolding.asset_name} ${drawdownHolding.profit_rate.toFixed(1)}% 낙폭 · 실패 시나리오 역검증 필요`;
        rationale = `손절 임계치(-12%)를 하회했습니다. "이 투자가 실패한다면 이유는 무엇인가?"를 역검증해 구조적 악재라면 비중을 축소하고, 일시적 공포라면 근거를 재확인하세요.`;
    } else if (maxWeightHolding) {
        verdict = '비중축소';
        target = maxWeightHolding;
        headline = `${maxWeightHolding.asset_name} 비중 ${maxWeightHolding.weight.toFixed(1)}% · 40% 집중 상한 초과 점검`;
        rationale = `소수 집중 전략이라도 단일 종목 40% 상한을 넘기면 오판 시 타격이 큽니다. 초과분을 정리해 리스크 대비 보상 비율을 개선하세요.`;
    } else if (holdings.length > 6) {
        verdict = '집중정리';
        target = holdings[holdings.length - 1] || topHolding;
        headline = `보유 ${holdings.length}종목 분산 과다 · 확신도 높은 3~5개 핵심 종목으로 압축 검토`;
        rationale = `CM개미는 평균 회귀성 분산보다 확신도 높은 소수 핵심 종목(상위 3종목 집중)을 선호합니다. 소액 분산 종목을 정리해 관리 집중도를 높이세요.`;
    } else if ((market.fgiScore <= 45 || contrarianCandidate) && cashWeight >= 15) {
        verdict = '분할검토';
        target = contrarianCandidate || topHolding;
        const targetName = target ? target.asset_name : '낙폭 우량주';
        headline = `FGI ${market.fgiScore}점(${market.fgiRegime}) · ${targetName} 역발상 분할 기회 점검`;
        rationale = `공포 또는 단기 낙폭 구간에서 현금(${cashWeight.toFixed(1)}%) 여력이 확보되어 있습니다. 역검증(과도한 부채·밸류 부담 제외) 통과 시 분할 대응이 유리합니다.`;
    } else {
        verdict = '관망';
        target = topHolding;
        headline = `FGI ${market.fgiScore}점(${market.fgiRegime}) 중립 · 조급한 매매 자제 및 역검증 대기`;
        rationale = `뚜렷한 공포(FGI 45 이하)나 과열(FGI 78 이상) 신호가 없는 중립 구간입니다. 섣부른 회전보다 핵심 종목의 펀더멘털 추이에 집중하세요.`;
    }

    const checkPoints = [
        `시장 심리(FGI): ${market.fgiScore}점 (${market.fgiRegime}) · 과열필터 ${market.overheatFiltered ? '발동' : '정상'}`,
        `집중도: 보유 ${holdings.length}종목 · 상위 3종목 합산 ${top3WeightSum.toFixed(1)}%`,
        `현금 여유: ${cashWeight.toFixed(1)}% (과열 시 25%·평시 15% 기준)`
    ];

    return {
        ant_id: 'cm_ant',
        ant_nickname: profile.nickname,
        strategy_name: profile.strategy_name,
        verdict,
        target_ticker: target ? target.ticker : null,
        target_asset_name: target ? target.asset_name : null,
        headline,
        summary: headline,
        rationale,
        check_points: checkPoints,
        metrics: {
            cash_weight: Number(cashWeight.toFixed(1)),
            top3_weight: Number(top3WeightSum.toFixed(1)),
            holdings_count: holdings.length,
            fgi_score: market.fgiScore,
            fgi_regime: market.fgiRegime,
            overheat_filtered: Boolean(market.overheatFiltered)
        }
    };
}

function formatAdviceLogRow(row) {
    if (!row) return null;
    const antId = String(row.ant_id || '').trim();
    const profile = ANT_PROFILES[antId] || {};
    const checkPoints = safeParseJson(row.check_points_json);
    const metrics = safeParseJson(row.metrics_json);
    return {
        advice_id: Number(row.advice_id || 0),
        ant_id: antId,
        ant_nickname: profile.nickname || antId,
        strategy_name: profile.strategy_name || '',
        verdict: row.verdict || '관망',
        target_ticker: row.target_ticker || null,
        target_asset_name: row.target_asset_name || null,
        headline: row.headline || '',
        summary: row.summary || row.headline || '',
        rationale: row.rationale || '',
        check_points: Array.isArray(checkPoints) ? checkPoints : [],
        metrics: metrics && typeof metrics === 'object' ? metrics : {},
        created_at: row.created_at || ''
    };
}

function buildAdviceFingerprint({ dateStr, adv, market }) {
    return [
        dateStr,
        adv.verdict,
        adv.target_ticker || 'ALL',
        Math.round(adv.metrics?.cash_weight || 0),
        Math.round(adv.metrics?.top_weight ?? adv.metrics?.top3_weight ?? 0),
        market.fgiScore
    ].join('|');
}

function prepareAdviceLogInsert(db, { userId, adv, fingerprint, dateTimeStr }) {
    return db.prepare(`
        INSERT INTO legend_ant_advice_logs
            (user_id, ant_id, verdict, target_ticker, target_asset_name, headline, summary, rationale,
             check_points_json, metrics_json, portfolio_fingerprint, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
        userId,
        adv.ant_id,
        adv.verdict,
        adv.target_ticker,
        adv.target_asset_name,
        adv.headline,
        adv.summary,
        adv.rationale,
        JSON.stringify(adv.check_points || []),
        JSON.stringify(adv.metrics || {}),
        fingerprint,
        dateTimeStr
    );
}

async function loadUserAntAdvice(db, { userId }) {
    const historyRes = await db.prepare(`
        SELECT advice_id, ant_id, verdict, target_ticker, target_asset_name, headline, summary, rationale,
               check_points_json, metrics_json, created_at
        FROM legend_ant_advice_logs
        WHERE user_id = ?
        ORDER BY created_at DESC, advice_id DESC
        LIMIT 30
    `).bind(userId).all();

    const history = (historyRes.results || []).map(formatAdviceLogRow).filter(Boolean);
    const latestByAnt = {
        bf_ant: history.find(h => h.ant_id === 'bf_ant') || null,
        cm_ant: history.find(h => h.ant_id === 'cm_ant') || null
    };

    return {
        latest_by_ant: latestByAnt,
        history
    };
}

export async function onRequestGet(context) {
    try {
        const db = context.env.DB;
        await ensureVillageAntTables(db);

        const fxInfo = await getEffectiveFxRate(db, context);
        await ensureNpcInitialAccountsAndSnapshots(db, {
            userIds: NPC_USER_IDS,
            fxRate: fxInfo.rate,
            ctx: context
        });

        const { dateStr, dateTimeStr } = getKstDateParts();
        const auth = verifySession(context.request);
        const sessionUserId = auth.valid ? String(auth.session.user_id || '').trim() : '';

        if (sessionUserId) {
            const sessionUser = await db.prepare(
                'SELECT user_id, nickname, role, status FROM users WHERE user_id = ?'
            ).bind(sessionUserId).first();
            if (
                sessionUser &&
                sessionUser.status !== 'BLOCKED' &&
                String(sessionUser.role || '').toUpperCase() !== 'NPC'
            ) {
                const displayNick = String(sessionUser.nickname || '').trim() || '개미';
                await db.prepare(`
                    INSERT INTO legend_ant_presence (user_id, nickname, last_seen_at)
                    VALUES (?, ?, ?)
                    ON CONFLICT(user_id) DO UPDATE SET
                        nickname = excluded.nickname,
                        last_seen_at = excluded.last_seen_at
                `).bind(sessionUserId, displayNick, dateTimeStr).run();
            }
        }

        const PRESENCE_TTL_MS = 90 * 1000;
        const kstCutoff = new Date(Date.now() + 9 * 3600 * 1000 - PRESENCE_TTL_MS)
            .toISOString()
            .replace('T', ' ')
            .slice(0, 19);

        try {
            await db.prepare('DELETE FROM legend_ant_presence WHERE last_seen_at < ?').bind(kstCutoff).run();
        } catch (_) {}

        const onlineRes = await db.prepare(`
            SELECT p.user_id, u.user_no,
                   COALESCE(NULLIF(TRIM(u.nickname), ''), p.nickname, '개미') AS nickname,
                   p.last_seen_at,
                   pref.gender, pref.sprite_row, pref.custom_image
            FROM legend_ant_presence p
            JOIN users u ON u.user_id = p.user_id
            LEFT JOIN legend_ant_preferences pref ON pref.target_id = p.user_id
            WHERE p.last_seen_at >= ?
              AND COALESCE(u.status, 'ACTIVE') != 'BLOCKED'
              AND UPPER(COALESCE(u.role, 'USER')) != 'NPC'
            ORDER BY CASE WHEN p.user_id = ? THEN 0 ELSE 1 END, p.last_seen_at DESC
            LIMIT 30
        `).bind(kstCutoff, sessionUserId).all();

        const onlineRows = onlineRes.results || [];
        const allAccountIds = onlineRows.map(r => `${r.user_id}_ALL`);
        const profitRateByAccountId = {};
        if (allAccountIds.length > 0) {
            const snapPlaceholders = allAccountIds.map(() => '?').join(',');
            const snapRes = await db.prepare(`
                SELECT account_id, invested, net_worth
                FROM daily_snapshots
                WHERE account_id IN (${snapPlaceholders})
                ORDER BY snapshot_date DESC, snapshot_id DESC
            `).bind(...allAccountIds).all();
            for (const s of (snapRes.results || [])) {
                if (profitRateByAccountId[s.account_id] !== undefined) continue;
                const inv = Number(s.invested || 0);
                const nw = Number(s.net_worth || 0);
                profitRateByAccountId[s.account_id] = inv > 0
                    ? Number((((nw - inv) / inv) * 100).toFixed(2))
                    : 0;
            }
        }

        const onlineUsers = onlineRows.map((r, idx) => {
            const isSelf = Boolean(sessionUserId && r.user_id === sessionUserId);
            return {
                actor_key: isSelf ? 'self_user' : `member_${r.user_no ?? idx}`,
                is_self: isSelf,
                nickname: String(r.nickname || '개미'),
                profit_rate: profitRateByAccountId[`${r.user_id}_ALL`] ?? 0,
                gender: (r.gender === 'male' || r.gender === 'female') ? r.gender : null,
                sprite_row: r.sprite_row !== null && r.sprite_row !== undefined && Number.isInteger(Number(r.sprite_row))
                    ? Number(r.sprite_row)
                    : null,
                custom_image: r.custom_image ? String(r.custom_image) : null
            };
        });

        const prefIds = sessionUserId ? [...NPC_USER_IDS, sessionUserId] : [...NPC_USER_IDS];
        const prefPlaceholders = prefIds.map(() => '?').join(',');
        const prefRes = await db.prepare(
            `SELECT target_id, gender, sprite_row, custom_image FROM legend_ant_preferences WHERE target_id IN (${prefPlaceholders})`
        ).bind(...prefIds).all();
        const charPrefs = {};
        (prefRes.results || []).forEach(r => {
            charPrefs[r.target_id] = {
                gender: (r.gender === 'male' || r.gender === 'female') ? r.gender : null,
                sprite_row: r.sprite_row !== null && r.sprite_row !== undefined && Number.isInteger(Number(r.sprite_row))
                    ? Number(r.sprite_row)
                    : null,
                custom_image: r.custom_image ? String(r.custom_image) : null
            };
        });

        const ants = [];

        for (const antId of NPC_USER_IDS) {
            const state = await loadAntState(db, antId, fxInfo.rate);

            const logsRes = await db.prepare(`
                SELECT log_id, ant_id, turn_id, action_type, ticker, asset_name, quantity, unit_price, settle_amount,
                       headline, reason, tier, net_worth, profit_rate, created_at
                FROM legend_ant_logs
                WHERE ant_id = ?
                ORDER BY created_at DESC, log_id DESC
                LIMIT 10
            `).bind(antId).all();
            const recentLogs = logsRes.results || [];
            const latestLog = recentLogs[0] || null;

            let latestTimetable = [];
            if (latestLog?.turn_id) {
                const ttRes = await db.prepare(`
                    SELECT step_id, turn_id, ant_id, step_order, step_key, step_title, status, summary, detail_json, created_at
                    FROM legend_ant_timetables
                    WHERE ant_id = ? AND turn_id = ?
                    ORDER BY step_order ASC
                `).bind(antId, latestLog.turn_id).all();
                latestTimetable = (ttRes.results || []).map(r => ({
                    ...r,
                    detail: safeParseJson(r.detail_json)
                }));
            }

            const recentTtRes = await db.prepare(`
                SELECT step_id, turn_id, ant_id, step_order, step_key, step_title, status, summary, detail_json, created_at
                FROM legend_ant_timetables
                WHERE ant_id = ?
                ORDER BY created_at DESC, step_order ASC
                LIMIT 20
            `).bind(antId).all();

            ants.push({
                ...state,
                gender: charPrefs[antId]?.gender || (antId === 'cm_ant' ? 'female' : 'male'),
                sprite_row: charPrefs[antId]?.sprite_row ?? null,
                custom_image: charPrefs[antId]?.custom_image || null,
                latest_bubble: latestLog ? {
                    headline: latestLog.headline,
                    action_type: latestLog.action_type,
                    ticker: latestLog.ticker,
                    asset_name: latestLog.asset_name,
                    reason: latestLog.reason,
                    created_at: latestLog.created_at,
                    turn_id: latestLog.turn_id
                } : {
                    headline: `${state.nickname}: 첫 턴 실행을 기다리고 있어요!`,
                    action_type: '대기',
                    ticker: null,
                    asset_name: null,
                    reason: '아직 실행된 턴이 없습니다.',
                    created_at: dateTimeStr,
                    turn_id: null
                },
                latest_timetable: latestTimetable,
                recent_timetables: (recentTtRes.results || []).map(r => ({
                    ...r,
                    detail: safeParseJson(r.detail_json)
                })),
                recent_logs: recentLogs
            });
        }

        const universe = await loadMarketUniverse(db);
        const market = computeMarketSentiment({ universe, fxRate: fxInfo.rate });

        let myAdvice = null;
        if (sessionUserId) {
            const sessionUserRow = await db.prepare(
                'SELECT user_id, role, status FROM users WHERE user_id = ?'
            ).bind(sessionUserId).first();
            if (
                sessionUserRow &&
                sessionUserRow.status !== 'BLOCKED' &&
                String(sessionUserRow.role || '').toUpperCase() !== 'NPC'
            ) {
                myAdvice = await loadUserAntAdvice(db, {
                    userId: sessionUserId
                });
            }
        }

        return jsonResponse({
            success: true,
            kst_date: dateStr,
            kst_now: dateTimeStr,
            fx_rate: fxInfo.rate,
            fx_info: fxInfo,
            market_sentiment: {
                fgi_score: market.fgiScore,
                fgi_regime: market.fgiRegime,
                fx_regime: market.fxRegime,
                overheat_filtered: market.overheatFiltered
            },
            my_gender: sessionUserId ? (charPrefs[sessionUserId]?.gender || null) : null,
            my_sprite_row: sessionUserId ? (charPrefs[sessionUserId]?.sprite_row ?? null) : null,
            my_custom_image: sessionUserId ? (charPrefs[sessionUserId]?.custom_image || null) : null,
            my_advice: myAdvice,
            online_count: onlineUsers.length,
            online_users: onlineUsers,
            ants
        });
    } catch (e) {
        return jsonResponse({ success: false, error: e.message }, 500);
    }
}

async function resetNpcStates(db, { targetAntIds, fxRate, dateStr, dateTimeStr, ctx, tradeLogSchema }) {
    const resetResults = [];
    const resolvedTradeLogSchema = tradeLogSchema || await getTradeLogsSchema(db);

    for (const antId of targetAntIds) {
        const accRes = await db.prepare(
            'SELECT account_id FROM accounts WHERE user_id = ? ORDER BY account_id ASC'
        ).bind(antId).all();
        const accountIds = (accRes.results || []).map(r => r.account_id);

        const cleanupStmts = [];
        if (accountIds.length > 0) {
            const placeholders = accountIds.map(() => '?').join(',');
            cleanupStmts.push(
                db.prepare(`DELETE FROM holdings WHERE account_id IN (${placeholders})`).bind(...accountIds)
            );
            if (resolvedTradeLogSchema.exists && resolvedTradeLogSchema.cols.has('account_id')) {
                cleanupStmts.push(
                    db.prepare(`DELETE FROM trade_logs WHERE account_id IN (${placeholders})`).bind(...accountIds)
                );
            }
            cleanupStmts.push(
                db.prepare(`DELETE FROM daily_snapshots WHERE account_id IN (${placeholders}, ?)`).bind(...accountIds, `${antId}_ALL`),
                db.prepare('UPDATE accounts SET cash_balance = ? WHERE account_id = ?').bind(NPC_INITIAL_CASH_BALANCE, accountIds[0])
            );

            if (accountIds.length > 1) {
                const restIds = accountIds.slice(1);
                const restPlaceholders = restIds.map(() => '?').join(',');
                cleanupStmts.push(
                    db.prepare(`UPDATE accounts SET cash_balance = 0 WHERE account_id IN (${restPlaceholders})`).bind(...restIds)
                );
            }
        } else {
            cleanupStmts.push(
                db.prepare('DELETE FROM daily_snapshots WHERE account_id = ?').bind(`${antId}_ALL`)
            );
        }

        cleanupStmts.push(
            db.prepare('DELETE FROM legend_ant_logs WHERE ant_id = ?').bind(antId),
            db.prepare('DELETE FROM legend_ant_timetables WHERE ant_id = ?').bind(antId)
        );

        await db.batch(cleanupStmts);

        await refreshUserTodayAllSnapshot(db, antId, { fxRate, ctx });
        const afterState = await loadAntState(db, antId, fxRate);
        await upsertPrimaryAccountSnapshot(db, afterState, fxRate, dateStr, dateTimeStr);

        resetResults.push({
            ant_id: antId,
            nickname: afterState.nickname,
            cash_balance: afterState.cash_balance,
            net_worth: afterState.net_worth,
            profit_rate: afterState.profit_rate,
            tier: afterState.tier,
            holdings_count: afterState.holdings.length
        });
    }

    return resetResults;
}

export async function onRequestPost(context) {
    try {
        const { request, env } = context;
        const db = env.DB;

        let body = {};
        try {
            const text = await request.text();
            if (text) body = JSON.parse(text);
        } catch (_) {
            return jsonResponse({ success: false, error: '요청 JSON 본문이 올바르지 않습니다.' }, 400);
        }

        const url = new URL(request.url);
        const action = String(body.action || url.searchParams.get('action') || 'run_turn').trim();

        if (action === 'batch_advice') {
            const configuredCronSecret = String(env.CRON_SECRET || '').trim();
            const headerCronSecret = String(
                request.headers.get('x-cron-secret') ||
                request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ||
                ''
            ).trim();
            const isCronSecretValid = Boolean(
                configuredCronSecret &&
                headerCronSecret &&
                headerCronSecret === configuredCronSecret
            );
            const hasSessionCookie = Boolean(verifySession(request).valid);

            let executedBy = 'github_actions_cron';
            if (!isCronSecretValid) {
                if (hasSessionCookie) {
                    const actor = await resolveAdminActor(db, request);
                    if (!actor.ok) {
                        return jsonResponse({ success: false, error: actor.error }, actor.status);
                    }
                    executedBy = actor.user.user_id;
                } else if (configuredCronSecret) {
                    return jsonResponse({ success: false, error: '관리자 세션 또는 유효한 CRON 시크릿이 필요합니다.' }, 401);
                }
            }

            await ensureVillageAntTables(db);
            const { dateStr, dateTimeStr } = getKstDateParts();

            const krxMarketStatus = getKrxMarketStatus();
            if (!krxMarketStatus.isOpen) {
                return jsonResponse({
                    ok: true,
                    success: true,
                    action: 'batch_advice',
                    skipped: true,
                    reason: krxMarketStatus.code,
                    kst_date: dateStr,
                    kst_now: dateTimeStr,
                    message: `조언 적재는 KST 평일 09:00~15:30 정규장 시간 내에만 허용됩니다. (${krxMarketStatus.label})`
                });
            }

            const existingLock = await db.prepare(`
                SELECT kst_date, batch_id, locked_at
                FROM legend_ant_advice_locks
                WHERE kst_date = ?
                LIMIT 1
            `).bind(dateStr).first();

            if (existingLock) {
                return jsonResponse({
                    ok: true,
                    success: true,
                    action: 'batch_advice',
                    skipped: true,
                    reason: 'ALREADY_EXECUTED_TODAY',
                    kst_date: dateStr,
                    kst_now: dateTimeStr,
                    existing_batch_id: existingLock.batch_id,
                    existing_locked_at: existingLock.locked_at,
                    message: `금일(${dateStr} KST) 일괄 조언 배치가 이미 완료되어 중복 실행을 건너뛰었습니다.`
                });
            }

            const batchId = `ADVICE_${dateTimeStr.replace(/[: ]/g, '')}_${Math.random().toString(36).slice(2, 8)}`;
            const lockRes = await db.prepare(`
                INSERT OR IGNORE INTO legend_ant_advice_locks (kst_date, batch_id, locked_at)
                VALUES (?, ?, ?)
            `).bind(dateStr, batchId, dateTimeStr).run();

            if (!lockRes?.meta?.changes) {
                return jsonResponse({
                    ok: true,
                    success: true,
                    action: 'batch_advice',
                    skipped: true,
                    reason: 'ALREADY_EXECUTED_TODAY',
                    kst_date: dateStr,
                    kst_now: dateTimeStr,
                    message: `금일(${dateStr} KST) 일괄 조언 멱등 락이 이미 잠겨 있어 중복 실행을 건너뛰었습니다.`
                });
            }

            try {
                const fxInfo = await getEffectiveFxRate(db, context);
                const universe = await loadMarketUniverse(db);
                const market = computeMarketSentiment({ universe, fxRate: fxInfo.rate });

                const activeUsersRes = await db.prepare(`
                    SELECT user_id, nickname, role, status
                    FROM users
                    WHERE COALESCE(status, 'ACTIVE') != 'BLOCKED'
                      AND UPPER(COALESCE(role, 'USER')) != 'NPC'
                    ORDER BY user_id ASC
                `).all();
                const activeUsers = activeUsersRes.results || [];

                const existingTodayRes = await db.prepare(`
                    SELECT user_id, ant_id
                    FROM legend_ant_advice_logs
                    WHERE created_at LIKE ?
                `).bind(`${dateStr}%`).all();

                const existingTodayByUser = new Map();
                for (const row of (existingTodayRes.results || [])) {
                    if (!existingTodayByUser.has(row.user_id)) {
                        existingTodayByUser.set(row.user_id, new Set());
                    }
                    existingTodayByUser.get(row.user_id).add(row.ant_id);
                }

                const insertStmts = [];
                let processedUsers = 0;
                let skippedUsers = 0;

                for (const user of activeUsers) {
                    const existingAnts = existingTodayByUser.get(user.user_id) || new Set();
                    if (existingAnts.has('bf_ant') && existingAnts.has('cm_ant')) {
                        skippedUsers += 1;
                        continue;
                    }

                    const portfolio = await loadUserPortfolioForAdvice(db, user.user_id, fxInfo.rate);
                    const candidates = [
                        buildBfUserAdvice({ portfolio, fxInfo, market }),
                        buildCmUserAdvice({ portfolio, fxInfo, market })
                    ];

                    let insertedForUser = 0;
                    for (const adv of candidates) {
                        if (existingAnts.has(adv.ant_id)) continue;
                        const fingerprint = buildAdviceFingerprint({ dateStr, adv, market });
                        insertStmts.push(
                            prepareAdviceLogInsert(db, {
                                userId: user.user_id,
                                adv,
                                fingerprint,
                                dateTimeStr
                            })
                        );
                        insertedForUser += 1;
                    }

                    if (insertedForUser > 0) {
                        processedUsers += 1;
                    } else {
                        skippedUsers += 1;
                    }
                }

                const BATCH_CHUNK_SIZE = 50;
                for (let i = 0; i < insertStmts.length; i += BATCH_CHUNK_SIZE) {
                    await db.batch(insertStmts.slice(i, i + BATCH_CHUNK_SIZE));
                }

                return jsonResponse({
                    ok: true,
                    success: true,
                    action: 'batch_advice',
                    skipped: false,
                    executed_by: executedBy,
                    batch_id: batchId,
                    kst_date: dateStr,
                    kst_now: dateTimeStr,
                    fx_rate: fxInfo.rate,
                    market_sentiment: {
                        fgi_score: market.fgiScore,
                        fgi_regime: market.fgiRegime,
                        fx_regime: market.fxRegime,
                        overheat_filtered: market.overheatFiltered
                    },
                    total_active_users: activeUsers.length,
                    processed_users: processedUsers,
                    skipped_users: skippedUsers,
                    inserted_logs: insertStmts.length
                });
            } catch (batchErr) {
                try {
                    await db.prepare('DELETE FROM legend_ant_advice_locks WHERE kst_date = ? AND batch_id = ?')
                        .bind(dateStr, batchId)
                        .run();
                } catch (_) {}
                throw batchErr;
            }
        }

        if (action === 'ensure_my_advice') {
            const auth = verifySession(request);
            const sessionUserId = auth.valid ? String(auth.session.user_id || '').trim() : '';
            if (!sessionUserId) {
                return jsonResponse({ success: false, error: '로그인이 필요합니다.' }, 401);
            }

            const sessionUser = await db.prepare(
                'SELECT user_id, nickname, role, status FROM users WHERE user_id = ?'
            ).bind(sessionUserId).first();
            if (
                !sessionUser ||
                sessionUser.status === 'BLOCKED' ||
                String(sessionUser.role || '').toUpperCase() === 'NPC'
            ) {
                return jsonResponse({ success: false, error: '조언 대상 계정이 아닙니다.' }, 403);
            }

            await ensureVillageAntTables(db);
            const { dateStr, dateTimeStr } = getKstDateParts();
            const krxMarketStatus = getKrxMarketStatus();
            if (!krxMarketStatus.isOpen) {
                return jsonResponse({
                    ok: true,
                    success: true,
                    action: 'ensure_my_advice',
                    skipped: true,
                    reason: krxMarketStatus.code,
                    kst_date: dateStr,
                    kst_now: dateTimeStr,
                    message: `조언 보완 생성은 KST 평일 09:00~15:30 정규장 시간 내에만 허용됩니다. (${krxMarketStatus.label})`
                });
            }

            const existingTodayRes = await db.prepare(`
                SELECT ant_id
                FROM legend_ant_advice_logs
                WHERE user_id = ? AND created_at LIKE ?
            `).bind(sessionUserId, `${dateStr}%`).all();
            const existingAnts = new Set((existingTodayRes.results || []).map(row => row.ant_id));

            if (existingAnts.has('bf_ant') && existingAnts.has('cm_ant')) {
                return jsonResponse({
                    ok: true,
                    success: true,
                    action: 'ensure_my_advice',
                    skipped: true,
                    reason: 'ALREADY_EXISTS_TODAY',
                    kst_date: dateStr,
                    kst_now: dateTimeStr,
                    inserted_logs: 0
                });
            }

            const fxInfo = await getEffectiveFxRate(db, context);
            const universe = await loadMarketUniverse(db);
            const market = computeMarketSentiment({ universe, fxRate: fxInfo.rate });
            const portfolio = await loadUserPortfolioForAdvice(db, sessionUserId, fxInfo.rate);
            const candidates = [
                buildBfUserAdvice({ portfolio, fxInfo, market }),
                buildCmUserAdvice({ portfolio, fxInfo, market })
            ];

            const insertStmts = [];
            for (const adv of candidates) {
                if (existingAnts.has(adv.ant_id)) continue;
                const fingerprint = buildAdviceFingerprint({ dateStr, adv, market });
                insertStmts.push(
                    prepareAdviceLogInsert(db, {
                        userId: sessionUserId,
                        adv,
                        fingerprint,
                        dateTimeStr
                    })
                );
            }

            if (insertStmts.length > 0) {
                await db.batch(insertStmts);
            }

            const myAdvice = await loadUserAntAdvice(db, { userId: sessionUserId });
            return jsonResponse({
                ok: true,
                success: true,
                action: 'ensure_my_advice',
                skipped: false,
                kst_date: dateStr,
                kst_now: dateTimeStr,
                inserted_logs: insertStmts.length,
                my_advice: myAdvice
            });
        }

        if (action === 'leave_presence') {
            const auth = verifySession(request);
            const sessionUserId = auth.valid ? String(auth.session.user_id || '').trim() : '';
            if (sessionUserId) {
                try {
                    await db.prepare('DELETE FROM legend_ant_presence WHERE user_id = ?')
                        .bind(sessionUserId)
                        .run();
                } catch (_) {}
            }
            return jsonResponse({
                success: true,
                action: 'leave_presence',
                removed: Boolean(sessionUserId)
            });
        }

        if (action === 'set_gender') {
            const actor = await resolveSessionActor(db, request);
            if (!actor.ok) {
                return jsonResponse({ success: false, error: actor.error }, actor.status);
            }

            const rawTarget = String(body.target_id || 'self_user').trim();
            const isSelfTarget = !rawTarget || rawTarget === 'self_user' || rawTarget === actor.user.user_id;
            const resolvedTargetId = isSelfTarget ? actor.user.user_id : rawTarget;

            if (!isSelfTarget && !NPC_USER_IDS.includes(resolvedTargetId)) {
                return jsonResponse({ success: false, error: `유효하지 않은 대상입니다: ${resolvedTargetId}` }, 400);
            }
            if (!isSelfTarget && !actor.isAdmin) {
                return jsonResponse({ success: false, error: '일반 사용자는 본인 아바타 성별만 변경할 수 있습니다.' }, 403);
            }

            const gender = String(body.gender || '').trim().toLowerCase();
            if (gender !== 'male' && gender !== 'female') {
                return jsonResponse({ success: false, error: '성별 값은 male 또는 female이어야 합니다.' }, 400);
            }

            await ensureVillageAntTables(db);
            const { dateTimeStr } = getKstDateParts();

            await db.prepare(`
                INSERT INTO legend_ant_preferences (target_id, gender, updated_by, updated_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(target_id) DO UPDATE SET
                    gender = excluded.gender,
                    updated_by = excluded.updated_by,
                    updated_at = excluded.updated_at
            `).bind(resolvedTargetId, gender, actor.user.user_id, dateTimeStr).run();

            return jsonResponse({
                success: true,
                action: 'set_gender',
                target_id: isSelfTarget ? 'self_user' : resolvedTargetId,
                gender,
                updated_at: dateTimeStr
            });
        }

        if (action === 'set_avatar') {
            const actor = await resolveSessionActor(db, request);
            if (!actor.ok) {
                return jsonResponse({ success: false, error: actor.error }, actor.status);
            }

            const rawTarget = String(body.target_id || 'self_user').trim();
            const isSelfTarget = !rawTarget || rawTarget === 'self_user' || rawTarget === actor.user.user_id;
            const resolvedTargetId = isSelfTarget ? actor.user.user_id : rawTarget;

            if (!isSelfTarget && !NPC_USER_IDS.includes(resolvedTargetId)) {
                return jsonResponse({ success: false, error: `유효하지 않은 대상입니다: ${resolvedTargetId}` }, 400);
            }
            if (!isSelfTarget && !actor.isAdmin) {
                return jsonResponse({ success: false, error: '일반 사용자는 본인 아바타 이미지만 변경할 수 있습니다.' }, 403);
            }

            const mode = String(body.mode || '').trim().toLowerCase();
            let nextSpriteRow = null;
            let nextCustomImage = null;

            if (mode === 'preset') {
                const row = Number(body.sprite_row);
                if (!Number.isInteger(row) || row < 0 || row > 4) {
                    return jsonResponse({ success: false, error: '프리셋 번호(sprite_row)는 0~4 사이의 정수여야 합니다.' }, 400);
                }
                nextSpriteRow = row;
                nextCustomImage = null;
            } else if (mode === 'reset') {
                nextSpriteRow = null;
                nextCustomImage = null;
            } else {
                return jsonResponse({ success: false, error: 'mode는 preset 또는 reset 중 하나여야 합니다.' }, 400);
            }

            await ensureVillageAntTables(db);
            const { dateTimeStr } = getKstDateParts();
            const fallbackGender = resolvedTargetId === 'cm_ant' ? 'female' : 'male';

            await db.prepare(`
                INSERT INTO legend_ant_preferences (target_id, gender, sprite_row, custom_image, updated_by, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(target_id) DO UPDATE SET
                    sprite_row = excluded.sprite_row,
                    custom_image = excluded.custom_image,
                    updated_by = excluded.updated_by,
                    updated_at = excluded.updated_at
            `).bind(resolvedTargetId, fallbackGender, nextSpriteRow, nextCustomImage, actor.user.user_id, dateTimeStr).run();

            return jsonResponse({
                success: true,
                action: 'set_avatar',
                target_id: isSelfTarget ? 'self_user' : resolvedTargetId,
                sprite_row: nextSpriteRow,
                custom_image: nextCustomImage,
                updated_at: dateTimeStr
            });
        }

        const isAutoTurn = action === 'auto_turn';
        if (isAutoTurn) {
            const krxMarketStatus = getKrxMarketStatus();
            if (!krxMarketStatus.isOpen) {
                return jsonResponse({
                    ok: true,
                    skipped: true,
                    reason: krxMarketStatus.code
                });
            }
        }

        let executedBy = 'github_actions_cron';
        if (!isAutoTurn) {
            const actor = await resolveAdminActor(db, request);
            if (!actor.ok) {
                return jsonResponse({ success: false, error: actor.error }, actor.status);
            }
            executedBy = actor.user.user_id;
        }

        if (action !== 'run_turn' && action !== 'reset_npc' && action !== 'auto_turn') {
            return jsonResponse({ success: false, error: `지원하지 않는 action입니다: ${action}` }, 400);
        }

        const requestedAntId = isAutoTurn
            ? ''
            : String(body.ant_id || url.searchParams.get('ant_id') || '').trim();
        if (requestedAntId && !NPC_USER_IDS.includes(requestedAntId)) {
            return jsonResponse({ success: false, error: `유효하지 않은 ant_id입니다: ${requestedAntId}` }, 400);
        }

        const targetAntIds = requestedAntId ? [requestedAntId] : [...NPC_USER_IDS];

        await ensureVillageAntTables(db);
        const { dateStr, dateTimeStr } = getKstDateParts();

        const baseTurnId = `${dateTimeStr.replace(/[: ]/g, '')}_${Math.random().toString(36).slice(2, 8)}`;
        const turnId = isAutoTurn ? `AUTO_${baseTurnId}` : baseTurnId;
        let acquiredAutoLock = false;

        if (isAutoTurn) {
            const autoTurnPrefix = `AUTO_${dateStr.replace(/-/g, '')}_%`;
            const existingAutoRes = await db.prepare(`
                SELECT l.turn_id, l.ant_id, l.created_at, t.detail_json
                FROM legend_ant_logs l
                LEFT JOIN legend_ant_timetables t
                    ON t.turn_id = l.turn_id
                    AND t.ant_id = l.ant_id
                    AND t.step_order = 4
                WHERE l.turn_id LIKE ?
                ORDER BY l.log_id DESC
            `).bind(autoTurnPrefix).all();

            const NON_COUNTED_HOLD_REASONS = new Set(['KRX_OFF_HOURS', 'KRX_WEEKEND_CLOSED']);
            const existingAuto = (existingAutoRes.results || []).find(row => {
                const detail = safeParseJson(row.detail_json);
                const holdReason = detail && detail.hold_reason ? String(detail.hold_reason) : '';
                return !NON_COUNTED_HOLD_REASONS.has(holdReason);
            });

            if (existingAuto) {
                return jsonResponse({
                    ok: true,
                    success: true,
                    action: 'auto_turn',
                    skipped: true,
                    reason: 'ALREADY_EXECUTED_TODAY',
                    kst_date: dateStr,
                    kst_now: dateTimeStr,
                    existing_turn_id: existingAuto.turn_id,
                    existing_created_at: existingAuto.created_at,
                    message: `금일(${dateStr} KST) 장중 자동 턴이 이미 실행되어 중복 실행을 건너뛰었습니다.`
                });
            }

            const lockRes = await db.prepare(`
                INSERT OR IGNORE INTO legend_ant_auto_locks (kst_date, turn_id, locked_at)
                VALUES (?, ?, ?)
            `).bind(dateStr, turnId, dateTimeStr).run();

            if (!lockRes?.meta?.changes) {
                return jsonResponse({
                    ok: true,
                    success: true,
                    action: 'auto_turn',
                    skipped: true,
                    reason: 'ALREADY_EXECUTED_TODAY',
                    kst_date: dateStr,
                    kst_now: dateTimeStr,
                    message: `금일(${dateStr} KST) 장중 자동 턴 멱등 락이 이미 잠겨 있어 중복 실행을 건너뛰었습니다.`
                });
            }
            acquiredAutoLock = true;
        }

        try {
            const fxInfo = await getEffectiveFxRate(db, context);
            await ensureNpcInitialAccountsAndSnapshots(db, {
                userIds: targetAntIds,
                fxRate: fxInfo.rate,
                ctx: context
            });

            const tradeLogSchema = await getTradeLogsSchema(db);

            if (action === 'reset_npc') {
                const resetResults = await resetNpcStates(db, {
                    targetAntIds,
                    fxRate: fxInfo.rate,
                    dateStr,
                    dateTimeStr,
                    ctx: context,
                    tradeLogSchema
                });

                return jsonResponse({
                    success: true,
                    action: 'reset_npc',
                    executed_by: executedBy,
                    kst_now: dateTimeStr,
                    fx_rate: fxInfo.rate,
                    results: resetResults
                });
            }

            const universe = await loadMarketUniverse(db);

            const results = [];
            for (const antId of targetAntIds) {
                const beforeState = await loadAntState(db, antId, fxInfo.rate);
                const decision = decideAntStrategy({
                    antState: beforeState,
                    universe,
                    fxInfo,
                    enforceMarketHours: isAutoTurn
                });

                await applyTradeToLedger(db, {
                    antId,
                    decision,
                    dateStr,
                    dateTimeStr,
                    tradeLogSchema
                });

                await refreshUserTodayAllSnapshot(db, antId, { fxRate: fxInfo.rate, ctx: context });
                const afterState = await loadAntState(db, antId, fxInfo.rate);
                await upsertPrimaryAccountSnapshot(db, afterState, fxInfo.rate, dateStr, dateTimeStr);

                const timetableStmts = decision.steps.map(step =>
                    db.prepare(`
                        INSERT INTO legend_ant_timetables
                            (turn_id, ant_id, step_order, step_key, step_title, status, summary, detail_json, created_at)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                        ON CONFLICT(turn_id, ant_id, step_order) DO UPDATE SET
                            status = excluded.status,
                            summary = excluded.summary,
                            detail_json = excluded.detail_json,
                            created_at = excluded.created_at
                    `).bind(
                        turnId,
                        antId,
                        step.step_order,
                        step.step_key,
                        step.step_title,
                        step.status,
                        step.summary,
                        JSON.stringify(step.detail || {}),
                        dateTimeStr
                    )
                );

                const logStmt = db.prepare(`
                    INSERT INTO legend_ant_logs
                        (ant_id, turn_id, action_type, ticker, asset_name, quantity, unit_price, settle_amount,
                         headline, reason, tier, net_worth, profit_rate, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                `).bind(
                    antId,
                    turnId,
                    decision.action_type,
                    decision.selected ? decision.selected.ticker : null,
                    decision.selected ? decision.selected.asset_name : null,
                    decision.quantity,
                    decision.unit_price,
                    decision.settle_amount,
                    decision.headline,
                    decision.reason,
                    afterState.tier,
                    afterState.net_worth,
                    afterState.profit_rate,
                    dateTimeStr
                );

                await db.batch([...timetableStmts, logStmt]);

                results.push({
                    ant_id: antId,
                    nickname: afterState.nickname,
                    turn_id: turnId,
                    action_type: decision.action_type,
                    ticker: decision.selected ? decision.selected.ticker : null,
                    asset_name: decision.selected ? decision.selected.asset_name : null,
                    quantity: decision.quantity,
                    unit_price: decision.unit_price,
                    settle_amount: decision.settle_amount,
                    headline: decision.headline,
                    reason: decision.reason,
                    tier: afterState.tier,
                    net_worth: afterState.net_worth,
                    profit_rate: afterState.profit_rate,
                    cash_balance: afterState.cash_balance,
                    steps: decision.steps,
                    created_at: dateTimeStr
                });
            }

            return jsonResponse({
                ok: true,
                success: true,
                action,
                skipped: false,
                executed_by: executedBy,
                turn_id: turnId,
                kst_now: dateTimeStr,
                fx_rate: fxInfo.rate,
                results
            });
        } catch (turnErr) {
            if (acquiredAutoLock) {
                try {
                    await db.prepare(`DELETE FROM legend_ant_auto_locks WHERE kst_date = ? AND turn_id = ?`)
                        .bind(dateStr, turnId)
                        .run();
                } catch (_) {}
            }
            throw turnErr;
        }
    } catch (e) {
        return jsonResponse({ success: false, error: e.message }, 500);
    }
}

function safeParseJson(raw) {
    if (!raw) return null;
    try {
        return JSON.parse(raw);
    } catch (_) {
        return null;
    }
}
