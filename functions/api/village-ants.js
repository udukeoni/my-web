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
        strategy_name: '가치·저점 분할매수 전략',
        persona: '변동성 구간에서 눌림목 우량주를 차분히 모으는 가치투자 개미',
        minCashRatio: 0.20,
        targetOrderRatio: 0.14,
        takeProfitPct: 8.0,
        stopLossPct: -10.0
    },
    cm_ant: {
        ant_id: 'cm_ant',
        nickname: 'CM개미',
        strategy_name: '모멘텀·추세 돌파 전략',
        persona: '수급이 몰리는 상승 추세 종목에 기민하게 올라타는 스윙 개미',
        minCashRatio: 0.15,
        targetOrderRatio: 0.16,
        takeProfitPct: 5.0,
        stopLossPct: -5.0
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
            CREATE TABLE IF NOT EXISTS legend_ant_presence (
                user_id TEXT PRIMARY KEY,
                nickname TEXT NOT NULL,
                last_seen_at TEXT NOT NULL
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
                ticker: row.ticker,
                asset_name: row.asset_name || row.ticker,
                sector: row.sector,
                price: effectivePrice,
                prev_close: Number(row.prev_close || effectivePrice),
                change_amount: Number(row.change_amount || 0),
                change_rate: Number(row.change_rate || 0),
                market_status: row.market_status || null,
                traded_at: row.traded_at || null,
                is_krx: isKrxTicker(row.ticker)
            };
        })
        .filter(item => item.price > 0 && item.is_krx);
}

function decideAntStrategy({ antState, universe, fxInfo }) {
    const profile = ANT_PROFILES[antState.ant_id] || ANT_PROFILES.bf_ant;
    const primaryAccount = antState.accounts[0] || null;
    const fxRate = Number(fxInfo.rate || DEFAULT_FALLBACK_USD_KRW);

    const avgChangeRate = universe.length > 0
        ? Number((universe.reduce((s, u) => s + Number(u.change_rate || 0), 0) / universe.length).toFixed(2))
        : 0;
    const advancers = universe.filter(u => u.change_rate > 0).length;
    const decliners = universe.filter(u => u.change_rate < 0).length;
    const fxRegime = fxRate >= 1420 ? '고환율 방어 국면' : (fxRate <= 1320 ? '원화 강세 우호 국면' : '환율 중립 국면');

    const step1 = {
        step_order: 1,
        step_key: 'MARKET_ANALYSIS',
        step_title: '시황 분석',
        status: 'DONE',
        summary: `USD/KRW ${Math.round(fxRate).toLocaleString()}원(${fxRegime}), 국내 감시 ${universe.length}종목 평균 ${avgChangeRate >= 0 ? '+' : ''}${avgChangeRate}% (상승 ${advancers} / 하락 ${decliners})`,
        detail: {
            fx_rate: fxRate,
            fx_regime: fxRegime,
            universe_count: universe.length,
            avg_change_rate: avgChangeRate,
            advancers,
            decliners
        }
    };

    if (!primaryAccount || universe.length === 0) {
        const reason = !primaryAccount
            ? '거래 가능한 기본 계좌가 없어 관망합니다.'
            : '유효한 시세 데이터가 있는 국내 종목이 없어 관망합니다.';
        return {
            action_type: '관망',
            account: primaryAccount,
            selected: null,
            quantity: 0,
            unit_price: 0,
            settle_amount: 0,
            headline: `${antState.nickname}: 시장을 지켜보며 현금을 보존 중입니다.`,
            reason,
            steps: [
                step1,
                { step_order: 2, step_key: 'STOCK_SELECTION', step_title: '종목 선택', status: 'SKIPPED', summary: reason, detail: {} },
                { step_order: 3, step_key: 'ALLOCATION_SIZING', step_title: '금액·비중 조절', status: 'SKIPPED', summary: '체결 대상 없음 (현금 비중 유지)', detail: {} },
                { step_order: 4, step_key: 'TRADE_EXECUTION', step_title: '매매 실행', status: 'DONE', summary: '관망 완료 (주문 미실행)', detail: { action_type: '관망' } }
            ]
        };
    }

    const holdingsMap = new Map(antState.holdings.map(h => [h.ticker, h]));
    const cashBalance = Number(primaryAccount.cash_balance || 0);
    const netWorth = Math.max(1, Number(antState.net_worth || cashBalance));
    const minCashBuffer = Math.round(netWorth * profile.minCashRatio);

    // 1순위: 보유 종목 익절/손절 조건 점검
    let sellCandidate = null;
    for (const h of antState.holdings) {
        if (h.quantity <= 0) continue;
        if (h.profit_rate >= profile.takeProfitPct || h.profit_rate <= profile.stopLossPct) {
            const marketItem = universe.find(u => u.ticker === h.ticker);
            const execPrice = marketItem ? marketItem.price : Number(h.current_price || 0);
            if (execPrice > 0) {
                sellCandidate = { holding: h, price: execPrice, marketItem };
                break;
            }
        }
    }

    if (sellCandidate) {
        const { holding, price } = sellCandidate;
        const sellQty = Math.max(1, Math.floor(holding.quantity * 0.5));
        const settleAmount = Math.round(sellQty * price);
        const isTakeProfit = holding.profit_rate >= profile.takeProfitPct;
        const triggerLabel = isTakeProfit ? `목표 수익(+${holding.profit_rate}%) 도달 익절` : `손절 기준(${holding.profit_rate}%) 도달 리스크 관리`;

        return {
            action_type: '매도',
            account: primaryAccount,
            selected: { ticker: holding.ticker, asset_name: holding.asset_name, price, change_rate: holding.change_rate },
            quantity: sellQty,
            unit_price: Math.round(price),
            settle_amount: settleAmount,
            headline: isTakeProfit
                ? `${holding.asset_name} ${sellQty}주 익절! 수익을 현금화했어요.`
                : `${holding.asset_name} ${sellQty}주 비중 축소로 리스크를 줄였어요.`,
            reason: triggerLabel,
            steps: [
                step1,
                {
                    step_order: 2,
                    step_key: 'STOCK_SELECTION',
                    step_title: '종목 선택',
                    status: 'DONE',
                    summary: `${holding.asset_name}(${holding.ticker}) 선택 — ${triggerLabel}`,
                    detail: { ticker: holding.ticker, profit_rate: holding.profit_rate, trigger: isTakeProfit ? 'TAKE_PROFIT' : 'STOP_LOSS' }
                },
                {
                    step_order: 3,
                    step_key: 'ALLOCATION_SIZING',
                    step_title: '금액·비중 조절',
                    status: 'DONE',
                    summary: `보유 ${holding.quantity}주 중 50%인 ${sellQty}주 매도 (${settleAmount.toLocaleString()}원 회수)`,
                    detail: { sell_qty: sellQty, unit_price: Math.round(price), settle_amount: settleAmount }
                },
                {
                    step_order: 4,
                    step_key: 'TRADE_EXECUTION',
                    step_title: '매매 실행',
                    status: 'DONE',
                    summary: `${holding.asset_name} ${sellQty}주 @ ${Math.round(price).toLocaleString()}원 매도 체결`,
                    detail: { action_type: '매도', ticker: holding.ticker, quantity: sellQty, unit_price: Math.round(price), settle_amount: settleAmount }
                }
            ]
        };
    }

    // 2순위: 매수 후보 선별
    const availableToSpend = Math.max(0, cashBalance - minCashBuffer);
    const maxBudget = Math.min(availableToSpend, Math.round(netWorth * profile.targetOrderRatio));

    let rankedCandidates = [];
    if (antState.ant_id === 'bf_ant') {
        // 가치/눌림목: 하락폭이 크지 않은 조정(-8% ~ +0.5%) 또는 저평가 우선, 환율 고점 시 방어적
        rankedCandidates = [...universe]
            .filter(u => u.change_rate >= -8 && u.change_rate <= 1.5 && u.price <= availableToSpend)
            .sort((a, b) => {
                const aHeld = holdingsMap.has(a.ticker) ? 1 : 0;
                const bHeld = holdingsMap.has(b.ticker) ? 1 : 0;
                if (aHeld !== bHeld) return aHeld - bHeld; // 신규 분산 우선
                return a.change_rate - b.change_rate; // 눌림목 우선
            });
    } else {
        // 모멘텀: 상승 탄력(+0.2% ~ +12%) 종목 우선
        rankedCandidates = [...universe]
            .filter(u => u.change_rate >= 0.2 && u.change_rate <= 12 && u.price <= availableToSpend)
            .sort((a, b) => b.change_rate - a.change_rate);
    }

    // 조건에 딱 맞는 후보가 없으면 매수 가능한 종목 중 가장 전략에 근접한 1종목 선택
    if (rankedCandidates.length === 0) {
        rankedCandidates = [...universe]
            .filter(u => u.price <= availableToSpend)
            .sort((a, b) => antState.ant_id === 'bf_ant'
                ? a.change_rate - b.change_rate
                : b.change_rate - a.change_rate);
    }

    const picked = rankedCandidates[0] || null;
    if (!picked || maxBudget < (picked ? picked.price : Infinity)) {
        const holdReason = !picked
            ? `현금 안전버퍼(${minCashBuffer.toLocaleString()}원) 확보 후 매수 가능 종목이 없어 관망합니다.`
            : `선호 종목 ${picked.asset_name}(${Math.round(picked.price).toLocaleString()}원)이 목표 주문 예산(${maxBudget.toLocaleString()}원)을 초과해 관망합니다.`;

        return {
            action_type: '관망',
            account: primaryAccount,
            selected: picked,
            quantity: 0,
            unit_price: picked ? Math.round(picked.price) : 0,
            settle_amount: 0,
            headline: `${antState.nickname}: 현금 비중 ${antState.cash_weight}%를 지키며 다음 기회를 노려요.`,
            reason: holdReason,
            steps: [
                step1,
                {
                    step_order: 2,
                    step_key: 'STOCK_SELECTION',
                    step_title: '종목 선택',
                    status: picked ? 'DONE' : 'SKIPPED',
                    summary: picked ? `관심 후보 ${picked.asset_name}(${picked.ticker}, 등락 ${picked.change_rate}%) 포착` : '적합한 매수 후보 없음',
                    detail: picked ? { ticker: picked.ticker, price: picked.price, change_rate: picked.change_rate } : {}
                },
                {
                    step_order: 3,
                    step_key: 'ALLOCATION_SIZING',
                    step_title: '금액·비중 조절',
                    status: 'DONE',
                    summary: holdReason,
                    detail: { cash_balance: cashBalance, min_cash_buffer: minCashBuffer, max_budget: maxBudget }
                },
                {
                    step_order: 4,
                    step_key: 'TRADE_EXECUTION',
                    step_title: '매매 실행',
                    status: 'DONE',
                    summary: '관망 확정 (체결 없음)',
                    detail: { action_type: '관망' }
                }
            ]
        };
    }

    const buyQty = Math.max(1, Math.floor(maxBudget / picked.price));
    const unitPrice = Math.round(picked.price);
    const settleAmount = buyQty * unitPrice;

    return {
        action_type: '매수',
        account: primaryAccount,
        selected: picked,
        quantity: buyQty,
        unit_price: unitPrice,
        settle_amount: settleAmount,
        headline: antState.ant_id === 'bf_ant'
            ? `${picked.asset_name} ${buyQty}주 눌림목 분할 매수 완료!`
            : `${picked.asset_name} ${buyQty}주 모멘텀 추세 진입!`,
        reason: `${profile.strategy_name} 기준 ${picked.asset_name}(등락 ${picked.change_rate >= 0 ? '+' : ''}${picked.change_rate}%) 매수 조건 충족`,
        steps: [
            step1,
            {
                step_order: 2,
                step_key: 'STOCK_SELECTION',
                step_title: '종목 선택',
                status: 'DONE',
                summary: `${picked.asset_name}(${picked.ticker}, 현재가 ${unitPrice.toLocaleString()}원, ${picked.change_rate >= 0 ? '+' : ''}${picked.change_rate}%) 선정`,
                detail: { ticker: picked.ticker, asset_name: picked.asset_name, price: unitPrice, change_rate: picked.change_rate }
            },
            {
                step_order: 3,
                step_key: 'ALLOCATION_SIZING',
                step_title: '금액·비중 조절',
                status: 'DONE',
                summary: `현금 버퍼(${Math.round(profile.minCashRatio * 100)}%) 유지 후 ${settleAmount.toLocaleString()}원(${buyQty}주) 배분`,
                detail: { cash_balance: cashBalance, min_cash_buffer: minCashBuffer, order_budget: maxBudget, quantity: buyQty, settle_amount: settleAmount }
            },
            {
                step_order: 4,
                step_key: 'TRADE_EXECUTION',
                step_title: '매매 실행',
                status: 'DONE',
                summary: `${picked.asset_name} ${buyQty}주 @ ${unitPrice.toLocaleString()}원 매수 체결`,
                detail: { action_type: '매수', ticker: picked.ticker, quantity: buyQty, unit_price: unitPrice, settle_amount: settleAmount }
            }
        ]
    };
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

        return jsonResponse({
            success: true,
            kst_date: dateStr,
            kst_now: dateTimeStr,
            fx_rate: fxInfo.rate,
            fx_info: fxInfo,
            my_gender: sessionUserId ? (charPrefs[sessionUserId]?.gender || null) : null,
            my_sprite_row: sessionUserId ? (charPrefs[sessionUserId]?.sprite_row ?? null) : null,
            my_custom_image: sessionUserId ? (charPrefs[sessionUserId]?.custom_image || null) : null,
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

        const actor = await resolveAdminActor(db, request);
        if (!actor.ok) {
            return jsonResponse({ success: false, error: actor.error }, actor.status);
        }

        if (action !== 'run_turn' && action !== 'reset_npc') {
            return jsonResponse({ success: false, error: `지원하지 않는 action입니다: ${action}` }, 400);
        }

        const requestedAntId = String(body.ant_id || url.searchParams.get('ant_id') || '').trim();
        if (requestedAntId && !NPC_USER_IDS.includes(requestedAntId)) {
            return jsonResponse({ success: false, error: `유효하지 않은 ant_id입니다: ${requestedAntId}` }, 400);
        }

        const targetAntIds = requestedAntId ? [requestedAntId] : [...NPC_USER_IDS];

        await ensureVillageAntTables(db);
        const fxInfo = await getEffectiveFxRate(db, context);
        await ensureNpcInitialAccountsAndSnapshots(db, {
            userIds: targetAntIds,
            fxRate: fxInfo.rate,
            ctx: context
        });

        const { dateStr, dateTimeStr } = getKstDateParts();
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
                executed_by: actor.user.user_id,
                kst_now: dateTimeStr,
                fx_rate: fxInfo.rate,
                results: resetResults
            });
        }

        const universe = await loadMarketUniverse(db);
        const turnId = `${dateTimeStr.replace(/[: ]/g, '')}_${Math.random().toString(36).slice(2, 8)}`;

        const results = [];
        for (const antId of targetAntIds) {
            const beforeState = await loadAntState(db, antId, fxInfo.rate);
            const decision = decideAntStrategy({ antState: beforeState, universe, fxInfo });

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
            success: true,
            executed_by: actor.user.user_id,
            turn_id: turnId,
            kst_now: dateTimeStr,
            fx_rate: fxInfo.rate,
            results
        });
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
