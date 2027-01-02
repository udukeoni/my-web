// port/js/app.js
let currentAccount = 'ALL';
let currentView = 'OVERVIEW';
let currentTxSubTab = 'ALL_LOGS';
let cachedAccounts = [];
let cachedHoldings = [];
let cachedLogs = [];
let cachedSummary = null;

const ACCOUNT_TYPE_OPTIONS_BY_BROKER = {
    '증권사': ['일반계좌', 'ISA', '연금저축', 'IRP', '해외주식', 'CMA'],
    '은행': ['일반예금', '정기예금', '정기적금'],
    '저축은행': ['일반예금', '정기예금', '정기적금']
};

function normalizeLegacyAccountType(accountType) {
    if (typeof normalizeAccountType === 'function') {
        return normalizeAccountType(accountType);
    }
    const raw = String(accountType || '').trim();
    if (raw === '일반위탁') return '일반계좌';
    if (raw === 'ISA(절세)') return 'ISA';
    if (raw === '해외주식계좌') return '해외주식';
    return raw;
}

function getStoredDailyRates() {
    try {
        return JSON.parse(localStorage.getItem('DAILY_RATES_CACHE') || '{}');
    } catch (_) {
        return {};
    }
}

function getTodayKstDate() {
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Seoul',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).format(new Date());
}

function formatKstDateTime(isoString) {
    if (typeof isoString === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(isoString.trim())) {
        return isoString.trim();
    }
    const d = isoString ? new Date(isoString) : new Date();
    if (Number.isNaN(d.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    
    const year = d.getFullYear();
    const month = pad(d.getMonth() + 1);
    const day = pad(d.getDate());
    const hours = pad(d.getHours());
    const minutes = pad(d.getMinutes());
    const seconds = pad(d.getSeconds());
    
    return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
}

function updateSyncTooltipDisplay(serverTime, userId) {
    const timeEl = document.getElementById('syncTooltipTime');
    if (!timeEl) return;
    if (userId) {
        const prevUser = localStorage.getItem('PORTFOLIO_LAST_SYNC_USER');
        if (prevUser && prevUser !== userId) {
            localStorage.removeItem('PORTFOLIO_LAST_SYNC');
        }
        localStorage.setItem('PORTFOLIO_LAST_SYNC_USER', userId);
    }
    if (serverTime) {
        timeEl.textContent = serverTime;
        localStorage.setItem('PORTFOLIO_LAST_SYNC', serverTime);
    } else if (serverTime === null) {
        localStorage.removeItem('PORTFOLIO_LAST_SYNC');
        timeEl.textContent = '확인 중...';
    } else {
        timeEl.textContent = localStorage.getItem('PORTFOLIO_LAST_SYNC') || '확인 중...';
    }
    if (typeof LivePrice !== 'undefined' && typeof LivePrice.setLastUpdatedKst === 'function') {
        LivePrice.setLastUpdatedKst(timeEl.textContent);
    }
}

// ------------------------------------------------------------------
// 💡 실시간 시세 상태
//   cachedPortfolioData : /api/portfolio 원본 응답 (보유수량·매입금액·목표비중·현금 등 구조 데이터)
//   livePriceMap        : /api/prices 로 받은 최신 시세 (ticker → quote)
//   → 두 데이터를 합쳐 평가금액/손익/비중/리밸런싱 값을 클라이언트에서 즉시 재계산
// ------------------------------------------------------------------
let cachedPortfolioData = null;
let livePriceMap = {};
let portfolioRequestSeq = 0;
let hasInitialPriceLoad = false;

// ------------------------------------------------------------------
// 💡 해외주식 계좌 전용 실시간 환율(USD/KRW) 및 표기 통화 상태
// ------------------------------------------------------------------
let liveFxRate = {
    rate: 0,
    change: 0,
    changeRate: 0,
    updatedAtKst: null,
    source: null,
    fallback: false
};
let usdDisplayMode = (typeof localStorage !== 'undefined' && localStorage.getItem('USD_DISPLAY_MODE')) || 'USD';
if (usdDisplayMode !== 'USD' && usdDisplayMode !== 'KRW') usdDisplayMode = 'USD';

function getActiveUsdKrwRate() {
    return Number(liveFxRate.rate) > 0 ? Number(liveFxRate.rate) : 0;
}

function getUsdDisplayMode() {
    return usdDisplayMode;
}

function isCurrentAccountUsd() {
    return (typeof getAccountCurrency === 'function') ? getAccountCurrency(currentAccount) === 'USD' : false;
}

function hasAnyUsdAccount() {
    return Array.isArray(cachedAccounts) && cachedAccounts.some(a => {
        if (a.currency === 'USD') return true;
        const t = String(a.account_type || '').trim();
        return t === '해외주식' || t === '해외주식계좌';
    });
}

function needsFxSync() {
    return isCurrentAccountUsd() || (currentAccount === 'ALL' && hasAnyUsdAccount());
}

function applyFxRateData(fxData) {
    if (!fxData || !(Number(fxData.rate) > 0)) return;
    liveFxRate = {
        rate: Number(fxData.rate),
        change: Number(fxData.change || 0),
        changeRate: Number(fxData.changeRate || 0),
        updatedAtKst: fxData.updatedAtKst || formatKstDateTime(),
        source: fxData.source || 'live',
        fallback: Boolean(fxData.fallback)
    };
}

function updateFxStatusUI() {
    const controlGroup = document.getElementById('fxAccountControlGroup');
    const liveSyncBadge = document.getElementById('fxLiveSyncBadge');
    const liveSyncText = document.getElementById('fxLiveSyncText');

    const isUsd = isCurrentAccountUsd();
    if (!isUsd) {
        if (controlGroup) controlGroup.classList.add('hidden');
        if (liveSyncBadge) liveSyncBadge.classList.add('hidden');
        return;
    }

    if (controlGroup) controlGroup.classList.remove('hidden');
    if (liveSyncBadge) liveSyncBadge.classList.remove('hidden');

    const rate = getActiveUsdKrwRate();
    if (liveSyncText) {
        if (rate > 0) {
            liveSyncText.textContent = `환율 ${Math.round(rate).toLocaleString('ko-KR')}원`;
        } else {
            liveSyncText.textContent = '환율 확인 중';
        }
    }

    document.querySelectorAll('#usdCurrencyToggle .usd-mode-btn').forEach(btn => {
        const active = btn.dataset.currencyMode === usdDisplayMode;
        btn.className = active
            ? 'usd-mode-btn px-2 py-0.5 rounded-md bg-white text-blue-600 shadow-sm transition'
            : 'usd-mode-btn px-2 py-0.5 rounded-md text-slate-500 hover:text-slate-800 transition';
    });
}

async function ensureFxRateLoaded({ force = false } = {}) {
    if (!isCurrentAccountUsd()) return null;
    if (!force && getActiveUsdKrwRate() > 0) {
        updateFxStatusUI();
        return liveFxRate;
    }
    try {
        const res = await fetch(`/api/fx-rate${force ? '?force=1' : ''}`, { cache: 'no-store' });
        if (!res.ok) return null;
        const data = await res.json();
        if (data && data.success && Number(data.rate) > 0) {
            applyFxRateData(data);
            updateFxStatusUI();
            if (cachedPortfolioData) renderPortfolioView('live');
            return liveFxRate;
        }
    } catch (_) {}
    return null;
}

function setupUsdCurrencyToggle() {
    const toggle = document.getElementById('usdCurrencyToggle');
    if (!toggle) return;
    toggle.addEventListener('click', (e) => {
        const btn = e.target.closest('.usd-mode-btn');
        if (!btn) return;
        const nextMode = btn.dataset.currencyMode;
        if (nextMode !== 'USD' && nextMode !== 'KRW') return;
        usdDisplayMode = nextMode;
        try { localStorage.setItem('USD_DISPLAY_MODE', usdDisplayMode); } catch (_) {}
        updateFxStatusUI();
        if (cachedPortfolioData) {
            renderPortfolioView('full');
        }
    });
}

function getDisplayedPrice(ticker) {
    const q = livePriceMap[ticker];
    if (q && Number(q.price) > 0) return Number(q.price);
    const h = (cachedPortfolioData && cachedPortfolioData.holdings || []).find(x => x.ticker === ticker);
    return h ? Number(h.current_price) || 0 : 0;
}

function getLiveTickers() {
    const holdings = (cachedPortfolioData && cachedPortfolioData.holdings) || [];
    return [...new Set(holdings.map(h => h.ticker).filter(t => t && t !== 'CASH'))];
}

// 공통 통화 반올림 및 원화 환산 헬퍼 (서버 functions/_utils/valuation.js 와 1:1 동일 규칙)
function roundCurrencyValue(val, currency = 'KRW') {
    const num = Number(val || 0);
    if (!Number.isFinite(num)) return 0;
    return currency === 'USD' ? Number(num.toFixed(2)) : Math.round(num);
}

function convertCurrencyToKrw(val, currency = 'KRW', fxRate = 1350) {
    const num = Number(val || 0);
    if (!Number.isFinite(num)) return 0;
    if (currency === 'USD') {
        const rate = Number(fxRate) > 0 ? Number(fxRate) : 1350;
        return Math.round(num * rate);
    }
    return Math.round(num);
}

// 보유 종목 + 최신 시세 → 평가금액/손익/비중/리밸런싱 재계산 (서버 valuation.js 계산식과 1원 단위 일치)
function computeLivePortfolio() {
    const data = cachedPortfolioData || {};
    const baseHoldings = data.holdings || [];
    const baseSummary = data.summary || {};
    const storedRates = getStoredDailyRates();

    const isAllView = currentAccount === 'ALL';
    const viewCur = isAllView ? 'KRW' : ((typeof getAccountCurrency === 'function') ? getAccountCurrency() : (baseSummary.currency || 'KRW'));
    const roundView = (v) => roundCurrencyValue(v, viewCur);
    const activeFx = getActiveUsdKrwRate() || (data.fxRate && Number(data.fxRate.rate)) || 1350;

    const accountNativeMap = new Map();
    const addAccountNative = (accountId, cur, evalVal, buyVal, buyKrwVal, dailyVal) => {
        const entry = accountNativeMap.get(accountId) || { currency: cur, stockEval: 0, invested: 0, investedKrw: 0, dailyProfit: 0 };
        entry.stockEval += evalVal;
        entry.invested += buyVal;
        entry.investedKrw += buyKrwVal;
        entry.dailyProfit += dailyVal;
        accountNativeMap.set(accountId, entry);
    };

    const holdings = baseHoldings.map(h => {
        const q = livePriceMap[h.ticker];
        const qty = Number(h.quantity) || 0;
        const nativePrice = (q && Number(q.price) > 0) ? Number(q.price) : (Number(h.current_price) || 0);
        const hCur = h.currency || ((typeof getAccountCurrency === 'function') ? getAccountCurrency(h.account_id) : viewCur);
        const nativeBuyAmount = roundCurrencyValue(Number(h.buy_amount) || 0, hCur);
        const nativeBuyAmountKrw = (h.buy_amount_krw !== undefined && h.buy_amount_krw !== null && Number.isFinite(Number(h.buy_amount_krw)))
            ? Math.round(Number(h.buy_amount_krw))
            : convertCurrencyToKrw(nativeBuyAmount, hCur, activeFx);
        const nativeAvgPrice = Number(h.avg_buy_price) || 0;
        const nativeEval = roundCurrencyValue(qty * nativePrice, hCur);

        let prevClose = null;
        let dailyRate = 0;
        if (q) {
            prevClose = (q.prevClose !== null && q.prevClose !== undefined) ? Number(q.prevClose) : null;
            dailyRate = Number(q.changeRate) || 0;
        } else {
            prevClose = (h.prev_close !== null && h.prev_close !== undefined) ? Number(h.prev_close) : null;
            dailyRate = storedRates[h.ticker] !== undefined ? Number(storedRates[h.ticker]) : (Number(h.daily_change_rate) || 0);
        }
        const nativeDailyProfit = (prevClose && prevClose > 0)
            ? roundCurrencyValue(qty * (nativePrice - prevClose), hCur)
            : 0;

        addAccountNative(h.account_id, hCur, nativeEval, nativeBuyAmount, nativeBuyAmountKrw, nativeDailyProfit);

        const convertToKrw = isAllView && hCur === 'USD';
        const displayCur = convertToKrw ? 'KRW' : hCur;
        const roundH = (v) => roundCurrencyValue(v, displayCur);

        const price = convertToKrw ? Math.round(nativePrice * activeFx) : nativePrice;
        const avgBuyPrice = convertToKrw
            ? (qty > 0 ? Math.round(nativeBuyAmountKrw / qty) : Math.round(nativeAvgPrice * activeFx))
            : nativeAvgPrice;
        const buyAmount = convertToKrw ? nativeBuyAmountKrw : nativeBuyAmount;
        const evalAmount = convertToKrw ? convertCurrencyToKrw(nativeEval, 'USD', activeFx) : nativeEval;
        const profitAmount = roundH(evalAmount - buyAmount);
        const profitRate = convertToKrw
            ? (buyAmount > 0 ? Number((((evalAmount - buyAmount) * 100) / buyAmount).toFixed(2)) : 0)
            : (nativeBuyAmount > 0 ? Number((((nativeEval - nativeBuyAmount) * 100) / nativeBuyAmount).toFixed(2)) : 0);
        const dailyProfit = convertToKrw ? convertCurrencyToKrw(nativeDailyProfit, 'USD', activeFx) : nativeDailyProfit;

        return {
            ...h,
            currency: displayCur,
            avg_buy_price: avgBuyPrice,
            buy_amount: buyAmount,
            buy_amount_krw: nativeBuyAmountKrw,
            current_price: price,
            eval_amount: evalAmount,
            profit_amount: profitAmount,
            profit_rate: profitRate,
            daily_change_rate: dailyRate,
            prev_close: prevClose ? (convertToKrw ? Math.round(prevClose * activeFx) : prevClose) : null,
            daily_profit: dailyProfit
        };
    });

    let cashBalance = 0;
    let totalStockEval = 0;
    let invested = 0;
    let profitAmount = 0;
    let netWorth = 0;
    let dailyProfit = 0;
    let krwSummary = null;

    if (isAllView) {
        const accountList = (Array.isArray(cachedAccounts) && cachedAccounts.length > 0) ? cachedAccounts : [];
        const seenAccIds = new Set();

        for (const acc of accountList) {
            seenAccIds.add(acc.account_id);
            const accCur = acc.currency || ((typeof getAccountCurrency === 'function') ? getAccountCurrency(acc.account_id) : 'KRW');
            const nativeAgg = accountNativeMap.get(acc.account_id) || { stockEval: 0, invested: 0, investedKrw: 0, dailyProfit: 0 };
            const accStockEvalNative = roundCurrencyValue(nativeAgg.stockEval, accCur);
            const accInvestedNative = roundCurrencyValue(nativeAgg.invested, accCur);
            const accCashNative = roundCurrencyValue(acc.cash_balance || 0, accCur);
            const accDailyNative = roundCurrencyValue(nativeAgg.dailyProfit, accCur);

            totalStockEval += convertCurrencyToKrw(accStockEvalNative, accCur, activeFx);
            invested += accCur === 'USD'
                ? Math.round(nativeAgg.investedKrw)
                : convertCurrencyToKrw(accInvestedNative, accCur, activeFx);
            cashBalance += convertCurrencyToKrw(accCashNative, accCur, activeFx);
            dailyProfit += convertCurrencyToKrw(accDailyNative, accCur, activeFx);
        }

        // cachedAccounts에 없는 계좌가 holdings에만 있는 경우 방어적 합산
        for (const [accId, nativeAgg] of accountNativeMap.entries()) {
            if (seenAccIds.has(accId)) continue;
            const accCur = nativeAgg.currency || 'KRW';
            totalStockEval += convertCurrencyToKrw(roundCurrencyValue(nativeAgg.stockEval, accCur), accCur, activeFx);
            invested += accCur === 'USD'
                ? Math.round(nativeAgg.investedKrw)
                : convertCurrencyToKrw(roundCurrencyValue(nativeAgg.invested, accCur), accCur, activeFx);
            dailyProfit += convertCurrencyToKrw(roundCurrencyValue(nativeAgg.dailyProfit, accCur), accCur, activeFx);
        }

        profitAmount = totalStockEval - invested;
        netWorth = totalStockEval + cashBalance;
        const stockProfitRateKrw = invested > 0 ? Number(((profitAmount / invested) * 100).toFixed(2)) : 0;
        const netProfitRateKrw = (invested + cashBalance) > 0 ? Number(((profitAmount / (invested + cashBalance)) * 100).toFixed(2)) : 0;
        krwSummary = {
            netWorth,
            totalStockEval,
            cashBalance,
            invested,
            profitAmount,
            dailyProfit,
            stockProfitRate: stockProfitRateKrw,
            netProfitRate: netProfitRateKrw
        };
    } else {
        const nativeAgg = accountNativeMap.get(currentAccount) || { stockEval: 0, invested: 0, investedKrw: 0, dailyProfit: 0 };
        cashBalance = roundView(baseSummary.cashBalance || 0);
        totalStockEval = roundView(nativeAgg.stockEval);
        invested = roundView(nativeAgg.invested);
        profitAmount = roundView(totalStockEval - invested);
        netWorth = roundView(totalStockEval + cashBalance);
        dailyProfit = roundView(nativeAgg.dailyProfit);

        const stockEvalKrw = convertCurrencyToKrw(totalStockEval, viewCur, activeFx);
        const investedKrw = viewCur === 'USD'
            ? Math.round(nativeAgg.investedKrw)
            : convertCurrencyToKrw(invested, viewCur, activeFx);
        const cashKrw = convertCurrencyToKrw(cashBalance, viewCur, activeFx);
        const dailyProfitKrw = convertCurrencyToKrw(dailyProfit, viewCur, activeFx);
        const profitKrw = stockEvalKrw - investedKrw;
        const netWorthKrw = stockEvalKrw + cashKrw;
        const stockProfitRateKrw = investedKrw > 0 ? Number(((profitKrw / investedKrw) * 100).toFixed(2)) : 0;
        const netProfitRateKrw = (investedKrw + cashKrw) > 0 ? Number(((profitKrw / (investedKrw + cashKrw)) * 100).toFixed(2)) : 0;
        krwSummary = {
            totalStockEval: stockEvalKrw,
            invested: investedKrw,
            cashBalance: cashKrw,
            profitAmount: profitKrw,
            netWorth: netWorthKrw,
            dailyProfit: dailyProfitKrw,
            stockProfitRate: stockProfitRateKrw,
            netProfitRate: netProfitRateKrw
        };
    }

    const prevNetWorth = netWorth - dailyProfit;
    const hasDailyData = holdings.some(h => h.prev_close && h.prev_close > 0);

    const summary = {
        ...baseSummary,
        currency: viewCur,
        netWorth,
        totalStockEval,
        cashBalance,
        invested,
        profitAmount,
        krw: krwSummary,
        stockProfitRate: invested > 0 ? Number(((profitAmount / invested) * 100).toFixed(2)) : 0,
        netProfitRate: (invested + cashBalance) > 0 ? Number(((profitAmount / (invested + cashBalance)) * 100).toFixed(2)) : 0,
        cashWeight: netWorth > 0 ? Number(((cashBalance / netWorth) * 100).toFixed(1)) : 0,
        dailyProfit: hasDailyData ? dailyProfit : null,
        dailyProfitRate: (hasDailyData && prevNetWorth > 0) ? Number(((dailyProfit / prevNetWorth) * 100).toFixed(2)) : null
    };

    // 비중 및 밴드 리밸런싱 지표 (목표비중 ±20% 밴드)
    const holdingsWithWeight = holdings.map(item => {
        const currentEval = item.eval_amount || 0;
        const weight = netWorth > 0 ? Number(((currentEval / netWorth) * 100).toFixed(2)) : 0;
        const hasTarget = item.target_weight !== null && item.target_weight !== undefined && !isNaN(item.target_weight);
        if (!hasTarget) {
            return { ...item, weight };
        }
        const targetWeight = Number(item.target_weight);
        const bandMin = Number((targetWeight * 0.8).toFixed(2));
        const bandMax = Number((targetWeight * 1.2).toFixed(2));
        const status = weight < bandMin ? '매수' : (weight > bandMax ? '매도' : '유지');
        const diffAmount = roundView(netWorth * (targetWeight / 100) - currentEval);
        const adjustShares = item.current_price > 0 ? Math.round(diffAmount / item.current_price) : 0;
        return {
            ...item,
            weight,
            band_min: bandMin,
            band_max: bandMax,
            rebalance_status: status,
            diff_amount: diffAmount,
            adjust_shares: adjustShares
        };
    });

    return { holdings: holdingsWithWeight, summary };
}

// 현금(예수금) 가상 행 추가 (리밸런싱 대상 계좌만 현금 목표비중 반영)
function appendCashRow(holdings, summary) {
    const rows = [...holdings];
    const totalNetWorth = Number(summary.netWorth) || 0;
    const cashBalance = Number(summary.cashBalance) || 0;
    if (cashBalance <= 0) return rows;

    const cashWeight = totalNetWorth > 0 ? Number(((cashBalance / totalNetWorth) * 100).toFixed(2)) : 0;

    let accName = '전체 계좌';
    if (currentAccount !== 'ALL') {
        const found = cachedAccounts.find(a => a.account_id === currentAccount);
        if (found) accName = found.account_name;
    }

    const cashCurrency = (typeof getAccountCurrency === 'function') ? getAccountCurrency(currentAccount) : (summary.currency || 'KRW');
    const isUsdCash = cashCurrency === 'USD';

    // 💡 금융사/계좌유형 메타데이터 기반 리밸런싱 지원 계좌 판별 (기존 일반위탁/ISA(절세) 하위 호환 포함)
    const isRebalanceAccount = (typeof isRebalanceSupportedAccount === 'function')
        ? isRebalanceSupportedAccount(currentAccount)
        : false;

    let cashTargetWeight = null;
    let cashBandMin = null;
    let cashBandMax = null;
    let cashStatus = '유지';
    let cashDiffAmount = 0;

    if (isRebalanceAccount) {
        const cashDbSetting = (cachedPortfolioData && cachedPortfolioData.rebalanceCashSetting) || {};
        if (cashDbSetting.target_weight !== undefined && cashDbSetting.target_weight !== null) {
            cashTargetWeight = Number(cashDbSetting.target_weight);
            cashBandMin = Number((cashTargetWeight * 0.8).toFixed(2));
            cashBandMax = Number((cashTargetWeight * 1.2).toFixed(2));
            if (cashWeight < cashBandMin) cashStatus = '매수';
            else if (cashWeight > cashBandMax) cashStatus = '매도';
            else cashStatus = '유지';
            const rawDiff = totalNetWorth * (cashTargetWeight / 100.0) - cashBalance;
            cashDiffAmount = isUsdCash ? Number(rawDiff.toFixed(2)) : Math.round(rawDiff);
        }
    }

    rows.push({
        holding_id: 'CASH_VIRTUAL',
        account_id: currentAccount,
        account_name: accName,
        currency: cashCurrency,
        ticker: 'CASH',
        asset_name: isUsdCash ? '예수금 (달러)' : '예수금 (원화)',
        sector: '현금자산',
        quantity: 1,
        avg_buy_price: cashBalance,
        current_price: cashBalance,
        buy_amount: cashBalance,
        eval_amount: cashBalance,
        profit_amount: 0,
        profit_rate: 0.00,
        daily_change_rate: 0,
        weight: cashWeight,
        target_weight: cashTargetWeight,
        band_min: cashBandMin,
        band_max: cashBandMax,
        rebalance_status: cashStatus,
        diff_amount: cashDiffAmount,
        adjust_shares: 0,
        isCash: true
    });
    return rows;
}

/**
 * 화면 렌더링 (전체 / 실시간 부분 갱신)
 * @param {'full'|'live'} mode  live: 시세만 바뀐 경우 → 차트 재생성/탭 전환 없이 값만 갱신
 * @param {Object} changedTickers  { ticker: 'up' | 'down' } 하이라이트 대상
 */
function renderPortfolioView(mode = 'full', changedTickers = {}) {
    if (!cachedPortfolioData) return;
    const { holdings, summary } = computeLivePortfolio();
    cachedSummary = summary;
    cachedHoldings = holdings;

    // 1) 요약 카드
    if (mode === 'live' && typeof updateSummaryMetrics === 'function' && document.getElementById('summaryMetrics')) {
        updateSummaryMetrics(summary, { flash: true });
    } else if (typeof renderSummaryCard === 'function') {
        renderSummaryCard(summary, cachedPortfolioData.chartData);
    }

    // 2) 우측 자산비중 / 섹터·테마 / 자산구성 / 예상이자 패널
    const isInterestMode = (typeof isInterestRateAccount === 'function')
        && isInterestRateAccount(currentAccount, cachedAccounts);

    if (isInterestMode && typeof renderExpectedInterestView === 'function') {
        const currentAccObj = cachedAccounts.find(a => a.account_id === currentAccount) || null;
        renderExpectedInterestView({
            accountId: currentAccount,
            account: currentAccObj,
            summary
        });
    } else {
        const activeAllocTab = (typeof getAllocationPanelTab === 'function') ? getAllocationPanelTab() : 'ALLOCATION';
        const interestViewEl = document.getElementById('expectedInterestView');
        const wasInterestVisible = Boolean(interestViewEl && !interestViewEl.classList.contains('hidden'));

        if (wasInterestVisible && typeof setAllocationPanelTab === 'function') {
            setAllocationPanelTab(activeAllocTab);
        } else {
            if (typeof syncRightPanelInterestMode === 'function') {
                syncRightPanelInterestMode(false);
            }
            if (activeAllocTab === 'SECTOR' && typeof renderSectorThemeView === 'function') {
                renderSectorThemeView(holdings);
            } else if (activeAllocTab === 'COMPOSITION' && typeof renderAssetCompositionView === 'function') {
                renderAssetCompositionView(holdings, summary);
            } else if (typeof renderTreemapChart === 'function') {
                renderTreemapChart(holdings);
            }
        }
    }

    // 3) 보유 종목 / 리밸런싱 테이블
    const tableDisplayHoldings = appendCashRow(holdings, summary);
    if (mode === 'live') {
        const editing = (typeof isTargetWeightEditMode !== 'undefined') && isTargetWeightEditMode;
        // 목표비중 입력 중에는 사용자의 입력값 보호를 위해 테이블 재렌더링 보류 (값은 다음 갱신 때 반영)
        if (currentView === 'HOLDINGS' && !editing && typeof renderDataTable === 'function') {
            renderDataTable('HOLDINGS', tableDisplayHoldings);
        }
    } else {
        applyViewSwitching(tableDisplayHoldings);
    }

    if (Object.keys(changedTickers).length > 0) {
        applyPriceFlash(changedTickers);
    }
}

// 시세 변경 종목 하이라이트 (테이블 행 / 모바일 카드 / 트리맵 타일)
function applyPriceFlash(changedTickers) {
    requestAnimationFrame(() => {
        document.querySelectorAll('[data-live-ticker]').forEach(el => {
            const dir = changedTickers[el.dataset.liveTicker];
            if (!dir) return;
            el.classList.remove('live-flash-up', 'live-flash-down');
            void el.offsetWidth; // 애니메이션 재시작
            el.classList.add(dir === 'up' ? 'live-flash-up' : 'live-flash-down');
        });
    });
}

// /api/prices 응답 반영
function handleLivePriceUpdate(data, reason) {
    const quotes = data.quotes || {};
    const changed = {};

    Object.values(quotes).forEach(q => {
        if (!q || !q.ticker || !(Number(q.price) > 0)) return;
        const prev = getDisplayedPrice(q.ticker);
        const next = Number(q.price);
        if (prev > 0 && prev !== next) changed[q.ticker] = next > prev ? 'up' : 'down';
        livePriceMap[q.ticker] = q;
    });

    if (data.fxRate && Number(data.fxRate.rate) > 0) {
        applyFxRateData(data.fxRate);
    }
    if (data.dailyRates) {
        // 기존 DAILY_RATES_CACHE 포맷 유지 (다른 화면/구버전 호환)
        const merged = { ...getStoredDailyRates(), ...data.dailyRates };
        localStorage.setItem('DAILY_RATES_CACHE', JSON.stringify(merged));
    }
    if (data.updatedAtKst) {
        updateSyncTooltipDisplay(data.updatedAtKst);
    }

    hasInitialPriceLoad = true;
    updateFxStatusUI();
    renderPortfolioView('live', changed);
}

async function fetchD1Portfolio({ skipPriceRefresh = false } = {}) {
    const requestSeq = ++portfolioRequestSeq;
    try {
        const apiView = currentView === 'OVERVIEW'
            ? 'HOLDINGS'
            : (currentView === 'TRANSACTIONS' ? 'ALL_LOGS' : currentView);
        const res = await fetch(`/api/portfolio?account=${currentAccount}&view=${apiView}`);
        if (!res.ok) throw new Error(`HTTP Error: ${res.status}`);
        
        const data = await res.json();
        if (!data.success) throw new Error(data.error);
        if (requestSeq !== portfolioRequestSeq) return; // 계좌/탭을 빠르게 바꾼 경우 이전 응답 폐기

        cachedAccounts = (data.accounts || []).map(acc => ({
            ...acc,
            account_type: normalizeLegacyAccountType(acc.account_type)
        }));
        cachedLogs = data.logs || [];
        cachedPortfolioData = data;

        if (data.fxRate && Number(data.fxRate.rate) > 0 && getActiveUsdKrwRate() <= 0) {
            applyFxRateData(data.fxRate);
        }

        const rawSyncTime = data.lastSyncTime || (data.summary && data.summary.lastUpdated) || '';
        const formattedSyncTime = rawSyncTime ? formatKstDateTime(rawSyncTime) : '';
        if (formattedSyncTime) {
            updateSyncTooltipDisplay(formattedSyncTime, data.currentUser);
        } else {
            updateSyncTooltipDisplay(undefined, data.currentUser);
        }

        populateAccountOptions(cachedAccounts);
        populateModalOptions(cachedAccounts, data.holdings || []);
        updateFxStatusUI();

        renderPortfolioView('full');
        maybePromptLocalPortfolioImport(data);

        if (isCurrentAccountUsd()) {
            ensureFxRateLoaded();
        }

        if (!skipPriceRefresh && typeof LivePrice !== 'undefined') {
            LivePrice.refresh('initial');
        }

    } catch (err) {
        console.error("D1 API 호출 에러:", err);
        const tbody = document.getElementById('tableBody');
        const mobileList = document.getElementById('mobileCardList');
        if (tbody) tbody.innerHTML = `<tr><td colspan="14" class="py-8 text-center text-red-500">DB 연동 오류: ${err.message}</td></tr>`;
        if (mobileList) mobileList.innerHTML = `<div class="py-8 text-center text-red-500 text-sm">DB 연동 오류: ${err.message}</div>`;
    }
}

function filterTransactionLogs(logs, subTab) {
    const list = Array.isArray(logs) ? logs : [];
    if (subTab === 'TRADE') {
        return list.filter(item => item.trade_type === '매수' || item.trade_type === '매도');
    }
    if (subTab === 'DIVIDEND') {
        return list.filter(item => item.trade_type === '분배금' || item.trade_type === '배당금');
    }
    if (subTab === 'TRANSFER') {
        return list.filter(item => item.trade_type === '입금' || item.trade_type === '출금' || item.trade_type === '이자');
    }
    return list;
}

function applyViewSwitching(holdingsData) {
    const overviewBox = document.getElementById('overviewContainer');
    const txSubTabsBox = document.getElementById('txSubTabsContainer');
    const dividendTrendBox = document.getElementById('dividendTrendSection');
    const interestTrendBox = document.getElementById('interestTrendSection');
    const tableBox = document.getElementById('tableContainer');

    if (currentView === 'OVERVIEW') {
        if (overviewBox) overviewBox.classList.remove('hidden');
        if (txSubTabsBox) txSubTabsBox.classList.add('hidden');
        if (dividendTrendBox) dividendTrendBox.classList.add('hidden');
        if (interestTrendBox) interestTrendBox.classList.add('hidden');
        if (tableBox) tableBox.classList.add('hidden');
        return;
    }

    if (overviewBox) overviewBox.classList.add('hidden');
    if (tableBox) tableBox.classList.remove('hidden');

    const isTransactions = currentView === 'TRANSACTIONS';
    if (txSubTabsBox) {
        txSubTabsBox.classList.toggle('hidden', !isTransactions);
    }

    if (dividendTrendBox) {
        if (isTransactions && currentTxSubTab === 'DIVIDEND') {
            dividendTrendBox.classList.remove('hidden');
            if (typeof renderDividendTrendCard === 'function') {
                renderDividendTrendCard(cachedLogs);
            }
        } else {
            dividendTrendBox.classList.add('hidden');
        }
    }

    if (interestTrendBox) {
        if (isTransactions && currentTxSubTab === 'TRANSFER') {
            interestTrendBox.classList.remove('hidden');
            if (typeof renderInterestTrendCard === 'function') {
                renderInterestTrendCard(cachedLogs);
            }
        } else {
            interestTrendBox.classList.add('hidden');
        }
    }

    if (typeof renderDataTable === 'function') {
        if (isTransactions) {
            renderDataTable(currentTxSubTab, filterTransactionLogs(cachedLogs, currentTxSubTab));
        } else {
            renderDataTable(currentView, holdingsData);
        }
    }
}

// 💡 [수정] 새 계좌 추가 후 즉시 재렌더링되도록 콤보박스 갱신 로직 유연화
function populateAccountOptions(accounts) {
    const select = document.getElementById('selectAccount');
    if (!select) return;

    const currentVal = currentAccount || select.value || 'ALL';
    select.innerHTML = '<option value="ALL">전체 계좌 종합</option>';

    accounts.forEach(acc => {
        const opt = document.createElement('option');
        opt.value = acc.account_id;
        opt.textContent = acc.account_name;
        if (acc.account_id === currentVal) opt.selected = true;
        select.appendChild(opt);
    });
}

function populateModalOptions(accounts, holdings) {
    const accountSelect = document.getElementById('txAccount');
    const stockSelect = document.getElementById('txStock');

    if (accountSelect) {
        const curVal = accountSelect.value;
        accountSelect.innerHTML = '';
        accounts.forEach(acc => {
            const opt = document.createElement('option');
            opt.value = acc.account_id;
            opt.textContent = acc.account_name;
            if (acc.account_id === curVal) opt.selected = true;
            accountSelect.appendChild(opt);
        });
    }

    if (stockSelect) {
        const prevStock = stockSelect.value;
        const existingValues = new Set(Array.from(stockSelect.options).map(o => o.value));

        if (stockSelect.children.length <= 2) {
            stockSelect.innerHTML = '';
            existingValues.clear();
            const defaultOptions = [
                { ticker: 'CASH', name: '원화 현금' },
                { ticker: 'INTEREST', name: '이자 (예수금 이용료)' }
            ];
            defaultOptions.forEach(item => {
                const opt = document.createElement('option');
                opt.value = item.ticker;
                opt.textContent = item.name;
                stockSelect.appendChild(opt);
                existingValues.add(item.ticker);
            });
        }

        const uniqueStocks = new Map();
        holdings.forEach(h => {
            if (h.ticker && h.ticker !== 'CASH' && h.ticker !== '현금' && !uniqueStocks.has(h.ticker)) {
                uniqueStocks.set(h.ticker, h.asset_name);
            }
        });

        uniqueStocks.forEach((name, ticker) => {
            if (!existingValues.has(ticker)) {
                const opt = document.createElement('option');
                opt.value = ticker;
                opt.textContent = `${name} (${ticker})`;
                stockSelect.appendChild(opt);
                existingValues.add(ticker);
            }
        });

        if (prevStock && existingValues.has(prevStock)) {
            stockSelect.value = prevStock;
        }
    }
}

function updateTxModalCurrencyUI() {
    const selectAcc = document.getElementById('txAccount');
    const selectStock = document.getElementById('txStock');
    const labelPrice = document.getElementById('labelTxPrice');
    const labelAmount = document.getElementById('labelTxAmount');
    const labelTax = document.getElementById('labelTxTax');
    const inputPrice = document.getElementById('txPrice');
    const inputAmount = document.getElementById('txAmount');
    const inputTax = document.getElementById('txTax');
    const inputKeyword = document.getElementById('inputStockKeyword');
    const fxRateWrapper = document.getElementById('txFxRateWrapper');
    const inputFxRate = document.getElementById('txFxRate');

    const accId = selectAcc ? selectAcc.value : '';
    const isUsd = (typeof getAccountCurrency === 'function')
        ? getAccountCurrency(accId) === 'USD'
        : false;

    if (labelPrice) labelPrice.textContent = isUsd ? '단가 ($)' : '단가 (원)';
    if (labelAmount) {
        labelAmount.innerHTML = isUsd
            ? '정산금액 ($ · 세전 분배금/총액) <span class="text-red-500">*</span>'
            : '정산금액 (세전 분배금/총액) <span class="text-red-500">*</span>';
    }
    if (labelTax) labelTax.textContent = isUsd ? '세금/수수료 ($)' : '세금/수수료 (원)';

    if (inputPrice) {
        inputPrice.placeholder = isUsd ? '예: 123.45' : '예: 15000';
        inputPrice.step = isUsd ? 'any' : '1';
    }
    if (inputAmount) {
        inputAmount.placeholder = isUsd ? '예: 1234.50' : '예: 150000';
        inputAmount.step = isUsd ? 'any' : '1';
    }
    if (inputTax) {
        inputTax.placeholder = isUsd ? '예: 1.50' : '0';
        inputTax.step = isUsd ? 'any' : '1';
    }
    if (selectStock) {
        const cashOpt = Array.from(selectStock.options).find(o => o.value === 'CASH');
        if (cashOpt) cashOpt.textContent = isUsd ? '달러 현금' : '원화 현금';
    }
    if (inputKeyword) {
        inputKeyword.placeholder = isUsd
            ? '종목명 또는 티커 입력 (예: AAPL, VOO)...'
            : '종목명 2글자 이상 입력...';
    }
    if (fxRateWrapper) {
        fxRateWrapper.classList.toggle('hidden', !isUsd);
    }
    if (inputFxRate) {
        inputFxRate.disabled = !isUsd;
        if (!isUsd) {
            inputFxRate.value = '';
        } else if (!inputFxRate.value) {
            const activeFx = getActiveUsdKrwRate();
            if (activeFx > 0) {
                inputFxRate.value = Number(activeFx.toFixed(2));
            } else if (typeof ensureFxRateLoaded === 'function') {
                ensureFxRateLoaded().then((fx) => {
                    if (inputFxRate && !inputFxRate.disabled && !inputFxRate.value && fx && Number(fx.rate) > 0) {
                        inputFxRate.value = Number(Number(fx.rate).toFixed(2));
                    }
                });
            }
        }
    }
    return isUsd;
}

function toggleQtyAndPriceFields() {
    const txTypeSelect = document.getElementById('txType');
    const txStockSelect = document.getElementById('txStock');
    const inputQty = document.getElementById('txQuantity');
    const inputPrice = document.getElementById('txPrice');
    if (!txTypeSelect || !inputQty || !inputPrice) return;

    const noQtyTypes = ['분배금', '배당금', '이자', '입금', '출금'];
    if (noQtyTypes.includes(txTypeSelect.value)) {
        inputQty.disabled = true;
        inputPrice.disabled = true;
        inputQty.value = '';
        inputPrice.value = '';

        if (txTypeSelect.value === '이자' && txStockSelect) {
            txStockSelect.value = 'INTEREST';
            const hiddenStockName = document.getElementById('txStockName');
            if (hiddenStockName) hiddenStockName.value = '이자 (예수금 이용료)';
        } else if ((txTypeSelect.value === '입금' || txTypeSelect.value === '출금') && txStockSelect) {
            txStockSelect.value = 'CASH';
            const hiddenStockName = document.getElementById('txStockName');
            if (hiddenStockName) hiddenStockName.value = '';
        }
    } else {
        inputQty.disabled = false;
        inputPrice.disabled = false;
    }
}

function setupTabButtons() {
    const tabButtons = document.querySelectorAll('.tab-btn');
    const baseClass = 'tab-btn w-full sm:w-auto text-center px-2.5 sm:px-3.5 py-1.5 rounded-lg transition whitespace-nowrap';
    const inactiveClass = `${baseClass} text-slate-500 hover:text-slate-800`;
    const activeClass = `${baseClass} bg-white shadow-sm text-blue-600 font-bold`;

    tabButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            tabButtons.forEach(b => {
                b.className = inactiveClass;
            });
            btn.className = activeClass;

            currentView = btn.getAttribute('data-view');
            if (typeof loadInterestRates === 'function') {
                loadInterestRates().then(() => {
                    if (cachedPortfolioData && typeof isInterestRateAccount === 'function' && isInterestRateAccount(currentAccount, cachedAccounts)) {
                        renderPortfolioView('full');
                    }
                });
            }
            fetchD1Portfolio();
        });
    });
}

function syncTxSubTabButtons() {
    const subTabButtons = document.querySelectorAll('.tx-subtab-btn');
    const baseClass = 'tx-subtab-btn w-full sm:w-auto text-center px-3 py-1.5 rounded-lg transition whitespace-nowrap';
    const inactiveClass = `${baseClass} text-slate-500 hover:text-slate-800`;
    const activeClass = `${baseClass} bg-white shadow-sm text-blue-600 font-bold`;

    subTabButtons.forEach(btn => {
        const isActive = btn.getAttribute('data-tx-subtab') === currentTxSubTab;
        btn.className = isActive ? activeClass : inactiveClass;
    });
}

function setupTxSubTabButtons() {
    const subTabButtons = document.querySelectorAll('.tx-subtab-btn');
    subTabButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            const nextSubTab = btn.getAttribute('data-tx-subtab') || 'ALL_LOGS';
            if (currentTxSubTab === nextSubTab && currentView === 'TRANSACTIONS') return;
            currentTxSubTab = nextSubTab;
            syncTxSubTabButtons();
            applyViewSwitching(cachedHoldings);
        });
    });
    syncTxSubTabButtons();
}

// 💡 네이버 증권 종목 실시간 검색 및 콤보박스 연동 엔진 (최신 원본 100% 보존)
function setupStockSearchEngine() {
    const btnToggle = document.getElementById('btnToggleStockSearch');
    const searchPanel = document.getElementById('stockSearchPanel');
    const btnClose = document.getElementById('btnCloseStockSearch');
    const inputKeyword = document.getElementById('inputStockKeyword');
    const resultsContainer = document.getElementById('stockSearchResults');
    const stockSelect = document.getElementById('txStock');
    const hiddenStockName = document.getElementById('txStockName');

    if (!btnToggle || !searchPanel || !inputKeyword || !resultsContainer || !stockSelect) return;

    let debounceTimer = null;

    const openSearchPanel = () => {
        searchPanel.classList.remove('hidden');
        inputKeyword.value = '';
        resultsContainer.innerHTML = '<div class="py-4 text-center text-slate-400 text-[11px]">한글 종목명을 2글자 이상 입력하세요</div>';
        setTimeout(() => inputKeyword.focus(), 100);
    };

    const closeSearchPanel = () => {
        searchPanel.classList.add('hidden');
    };

    btnToggle.addEventListener('click', (e) => {
        e.stopPropagation();
        if (searchPanel.classList.contains('hidden')) {
            openSearchPanel();
        } else {
            closeSearchPanel();
        }
    });

    if (btnClose) {
        btnClose.addEventListener('click', (e) => {
            e.stopPropagation();
            closeSearchPanel();
        });
    }

    document.addEventListener('click', (e) => {
        if (!searchPanel.contains(e.target) && !btnToggle.contains(e.target)) {
            closeSearchPanel();
        }
    });

    inputKeyword.addEventListener('input', () => {
        const query = inputKeyword.value.trim();

        if (debounceTimer) clearTimeout(debounceTimer);

        if (query.length < 2) {
            resultsContainer.innerHTML = '<div class="py-4 text-center text-slate-400 text-[11px]">한글 종목명을 2글자 이상 입력하세요</div>';
            return;
        }

        debounceTimer = setTimeout(async () => {
            resultsContainer.innerHTML = '<div class="py-4 text-center text-blue-600 text-[11px]"><i class="fa-solid fa-spinner fa-spin mr-1"></i>네이버에서 검색 중...</div>';

            try {
                const res = await fetch(`/api/search-stock?q=${encodeURIComponent(query)}`);
                const data = await res.json();

                if (!data.success) {
                    throw new Error(data.error || '검색 실패');
                }

                const items = data.items || [];
                if (items.length === 0) {
                    resultsContainer.innerHTML = '<div class="py-4 text-center text-slate-400 text-[11px]">검색 결과가 없습니다.</div>';
                    return;
                }

                resultsContainer.innerHTML = items.map(item => `
                    <div class="stock-search-item px-2.5 py-2 hover:bg-blue-50 cursor-pointer rounded-lg flex items-center justify-between transition"
                         data-ticker="${item.ticker}" data-name="${item.name}">
                        <div class="flex items-center gap-1.5 overflow-hidden">
                            <span class="font-bold text-slate-800 truncate">${item.name}</span>
                            <span class="text-[10px] text-slate-400 font-mono">(${item.ticker})</span>
                        </div>
                        <span class="text-[10px] bg-slate-100 text-slate-600 px-1.5 py-0.5 rounded font-medium">${item.market}</span>
                    </div>
                `).join('');

                const itemElements = resultsContainer.querySelectorAll('.stock-search-item');
                itemElements.forEach(el => {
                    el.addEventListener('click', () => {
                        const ticker = el.dataset.ticker;
                        const name = el.dataset.name;

                        if (hiddenStockName) hiddenStockName.value = name;

                        let foundOption = false;
                        for (let i = 0; i < stockSelect.options.length; i++) {
                            if (stockSelect.options[i].value === ticker) {
                                stockSelect.selectedIndex = i;
                                foundOption = true;
                                break;
                            }
                        }

                        if (!foundOption) {
                            const newOption = document.createElement('option');
                            newOption.value = ticker;
                            newOption.textContent = `${name} (${ticker}) [신규]`;
                            stockSelect.appendChild(newOption);
                            stockSelect.value = ticker;
                        }

                        closeSearchPanel();
                    });
                });

            } catch (err) {
                resultsContainer.innerHTML = `<div class="py-4 text-center text-red-500 text-[11px]">검색 오류: ${err.message}</div>`;
            }
        }, 300);
    });
}

function setupTxModal() {
    const modal = document.getElementById('txModal');
    const btnClose = document.getElementById('btnCloseTxModal');
    const btnCancel = document.getElementById('btnCancelTx');
    const btnDelete = document.getElementById('btnDeleteTx');
    const form = document.getElementById('txForm');
    const modalTitle = document.getElementById('txModalTitle');
    const submitBtn = document.getElementById('btnSubmitTx');

    const inputId = document.getElementById('txId');
    const hiddenStockName = document.getElementById('txStockName');
    const inputDate = document.getElementById('txDate');
    const selectAcc = document.getElementById('txAccount');
    const selectType = document.getElementById('txType');
    const selectStock = document.getElementById('txStock');
    const inputQty = document.getElementById('txQuantity');
    const inputPrice = document.getElementById('txPrice');
    const inputAmount = document.getElementById('txAmount');
    const inputTax = document.getElementById('txTax');
    const inputFxRate = document.getElementById('txFxRate');
    const inputMemo = document.getElementById('txMemo');
    const quickTextWrapper = document.getElementById('txQuickTextWrapper');
    const quickTextInput = document.getElementById('txQuickText');
    const btnApplyQuickText = document.getElementById('btnApplyQuickText');
    const quickTextStatus = document.getElementById('txQuickTextStatus');

    const setQuickTextStatus = (msg = '', tone = 'info') => {
        if (!quickTextStatus) return;
        if (!msg) {
            quickTextStatus.textContent = '';
            quickTextStatus.classList.add('hidden');
            return;
        }
        const toneClass = tone === 'error'
            ? 'text-red-600'
            : (tone === 'warn' ? 'text-amber-600' : 'text-blue-700');
        quickTextStatus.className = `text-[11px] leading-snug font-medium ${toneClass}`;
        quickTextStatus.textContent = msg;
    };

    let currentTradeRequestId = null;
    let isSubmittingTrade = false;
    let isDeletingTrade = false;

    const generateClientRequestId = () => {
        if (window.crypto && typeof window.crypto.randomUUID === 'function') {
            return `tx_${window.crypto.randomUUID().replace(/-/g, '')}`;
        }
        return `tx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
    };

    const resetTradeRequestId = () => {
        currentTradeRequestId = generateClientRequestId();
    };

    const closeModal = () => {
        if (modal) modal.classList.add('hidden');
        if (selectAcc) selectAcc.disabled = false;
        const searchPanel = document.getElementById('stockSearchPanel');
        if (searchPanel) searchPanel.classList.add('hidden');
        currentTradeRequestId = null;
    };
    if (btnClose) btnClose.addEventListener('click', closeModal);
    if (btnCancel) btnCancel.addEventListener('click', closeModal);

    document.addEventListener('click', (e) => {
        if (e.target.closest('#btnOpenTxModal')) {
            if (form) form.reset();
            if (inputId) inputId.value = '';
            if (hiddenStockName) hiddenStockName.value = '';
            if (inputDate) inputDate.value = getTodayKstDate();
            if (inputTax) inputTax.value = '0';
            if (inputFxRate) inputFxRate.value = '';
            if (quickTextWrapper) quickTextWrapper.classList.remove('hidden');
            if (quickTextInput) quickTextInput.value = '';
            setQuickTextStatus('');
            const isFixedAccount = Boolean(currentAccount && currentAccount !== 'ALL');
            if (selectAcc) {
                selectAcc.disabled = isFixedAccount;
                if (isFixedAccount) {
                    selectAcc.value = currentAccount;
                }
            }
            if (modalTitle) modalTitle.textContent = '거래내역 직접 입력';
            if (submitBtn) submitBtn.textContent = '내역 저장';
            if (btnDelete) btnDelete.classList.add('hidden');
            updateTxModalCurrencyUI();
            toggleQtyAndPriceFields();
            resetTradeRequestId();
            if (modal) modal.classList.remove('hidden');
        }
    });

    document.addEventListener('click', (e) => {
        const row = e.target.closest('.tx-editable-row');
        if (row && row.dataset.tx) {
            try {
                const item = JSON.parse(row.dataset.tx);
                if (inputId) inputId.value = item.trade_id;
                if (hiddenStockName) hiddenStockName.value = item.display_asset_name || '';
                if (inputDate) inputDate.value = item.trade_date || '';
                if (selectAcc) {
                    selectAcc.disabled = false;
                    selectAcc.value = item.account_id || '';
                }
                if (selectType) selectType.value = item.trade_type || '매수';
                if (selectStock) {
                    if (item.ticker && !Array.from(selectStock.options).some(o => o.value === item.ticker)) {
                        const opt = document.createElement('option');
                        opt.value = item.ticker;
                        opt.textContent = `${item.display_asset_name || item.ticker} (${item.ticker})`;
                        selectStock.appendChild(opt);
                    }
                    selectStock.value = item.ticker || 'CASH';
                }
                if (inputQty) inputQty.value = (item.quantity !== undefined && item.quantity !== null && Number(item.quantity) > 0) ? Number(Number(item.quantity).toFixed(6)) : '';
                if (inputPrice) inputPrice.value = item.unit_price || '';
                if (inputAmount) inputAmount.value = item.settle_amount || '';

                const loadedTax = (item.fee !== undefined && item.fee !== null) ? item.fee : (item.tax || 0);
                if (inputTax) inputTax.value = Number(loadedTax);

                if (inputFxRate) {
                    inputFxRate.value = (item.fx_rate !== undefined && item.fx_rate !== null && Number(item.fx_rate) > 0)
                        ? Number(item.fx_rate)
                        : '';
                }

                if (inputMemo) inputMemo.value = item.memo || '';

                if (modalTitle) modalTitle.textContent = '거래내역 수정 / 삭제';
                if (submitBtn) submitBtn.textContent = '수정 완료';
                if (btnDelete) btnDelete.classList.remove('hidden');
                if (quickTextWrapper) quickTextWrapper.classList.add('hidden');
                setQuickTextStatus('');

                updateTxModalCurrencyUI();
                toggleQtyAndPriceFields();
                resetTradeRequestId();
                if (modal) modal.classList.remove('hidden');
            } catch (err) {
                console.error("데이터 파싱 에러:", err);
            }
        }
    });

    const autoCalcAmount = () => {
        if (['매수', '매도'].includes(selectType.value)) {
            const q = Number(inputQty.value) || 0;
            const p = Number(inputPrice.value) || 0;
            if (q > 0 && p > 0) {
                const isUsd = selectAcc && (typeof getAccountCurrency === 'function')
                    ? getAccountCurrency(selectAcc.value) === 'USD'
                    : false;
                inputAmount.value = isUsd ? Number((q * p).toFixed(2)) : Math.round(q * p);
            }
        }
    };
    if (inputQty) inputQty.addEventListener('input', autoCalcAmount);
    if (inputPrice) inputPrice.addEventListener('input', autoCalcAmount);

    if (selectAcc) {
        selectAcc.addEventListener('change', () => {
            updateTxModalCurrencyUI();
            autoCalcAmount();
        });
    }

    if (selectType) {
        selectType.addEventListener('change', toggleQtyAndPriceFields);
    }

    if (selectStock) {
        selectStock.addEventListener('change', () => {
            if (hiddenStockName) {
                hiddenStockName.value = selectStock.selectedOptions.length > 0
                    ? selectStock.selectedOptions[0].text.split('(')[0].replace('[신규]', '').trim()
                    : '';
            }
        });
    }

    const applyQuickTextToTxForm = async () => {
        if (!quickTextInput) return;
        const rawText = quickTextInput.value.trim();
        if (!rawText) {
            setQuickTextStatus('파싱할 거래내역 텍스트를 입력해 주세요.', 'warn');
            return;
        }

        const accId = (selectAcc && selectAcc.value)
            ? selectAcc.value
            : ((currentAccount && currentAccount !== 'ALL') ? currentAccount : (cachedAccounts[0]?.account_id || ''));
        const isUsd = (typeof getAccountCurrency === 'function') ? getAccountCurrency(accId) === 'USD' : false;
        const curCode = isUsd ? 'USD' : 'KRW';
        const unit = isUsd ? '$' : '원';
        const fmt = (v) => isUsd
            ? Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
            : Math.round(v).toLocaleString('ko-KR');

        const parsed = parseQuickTradeText(rawText, isUsd, selectStock);

        if (parsed.tradeDate && inputDate) {
            inputDate.value = parsed.tradeDate;
        }

        if (parsed.isCashBalanceMode && parsed.cashBalance !== null) {
            if (!accId) {
                setQuickTextStatus('대상 계좌를 먼저 선택해 주세요.', 'warn');
                return;
            }
            const accountInfo = await fetchLatestAccountRecord(accId);
            if (accountInfo && Array.isArray(cachedAccounts)) {
                const idx = cachedAccounts.findIndex(a => a.account_id === accId);
                if (idx >= 0) cachedAccounts[idx] = { ...cachedAccounts[idx], ...accountInfo };
            }
            const dbCash = roundCurrencyValue(accountInfo?.cash_balance || 0, curCode);
            const newCash = roundCurrencyValue(parsed.cashBalance, curCode);
            const diff = roundCurrencyValue(newCash - dbCash, curCode);

            if (diff === 0) {
                setQuickTextStatus(`기존 예수금(${fmt(dbCash)}${unit})과 동일하여 변동이 없습니다.`, 'warn');
                return;
            }

            if (diff > 0) {
                parsed.tradeType = '이자';
                parsed.ticker = 'INTEREST';
                parsed.stockName = '이자 (예수금 이용료)';
                parsed.settleAmount = diff;
                setQuickTextStatus(`기존 예수금 ${fmt(dbCash)}${unit} → 새 예수금 ${fmt(newCash)}${unit} (차액 +${fmt(diff)}${unit} → 이자 자동 입력)`);
            } else {
                const absDiff = roundCurrencyValue(Math.abs(diff), curCode);
                parsed.tradeType = '출금';
                parsed.ticker = 'CASH';
                parsed.stockName = isUsd ? '달러 현금' : '원화 현금';
                parsed.settleAmount = absDiff;
                setQuickTextStatus(`기존 예수금 ${fmt(dbCash)}${unit} → 새 예수금 ${fmt(newCash)}${unit} (차액 -${fmt(absDiff)}${unit} → 출금 자동 입력)`);
            }
        }

        if (parsed.tradeType && selectType) {
            selectType.value = parsed.tradeType;
            toggleQtyAndPriceFields();
        }

        const effectiveType = selectType ? selectType.value : (parsed.tradeType || '매수');
        let stockMissingNote = '';

        if (selectStock) {
            if (parsed.ticker && Array.from(selectStock.options).some(o => o.value === parsed.ticker)) {
                selectStock.value = parsed.ticker;
                if (hiddenStockName) hiddenStockName.value = parsed.stockName || '';
            } else if (effectiveType === '이자') {
                selectStock.value = 'INTEREST';
                if (hiddenStockName) hiddenStockName.value = '이자 (예수금 이용료)';
            } else if (effectiveType === '입금' || effectiveType === '출금') {
                selectStock.value = 'CASH';
                if (hiddenStockName) hiddenStockName.value = isUsd ? '달러 현금' : '원화 현금';
            } else if (parsed.stockQuery) {
                try {
                    const res = await fetch(`/api/search-stock?q=${encodeURIComponent(parsed.stockQuery)}`);
                    const data = await res.json();
                    if (data && data.success && Array.isArray(data.results) && data.results.length > 0) {
                        const first = data.results[0];
                        if (!Array.from(selectStock.options).some(o => o.value === first.ticker)) {
                            const opt = document.createElement('option');
                            opt.value = first.ticker;
                            opt.textContent = `[신규] ${first.name} (${first.ticker})`;
                            selectStock.appendChild(opt);
                        }
                        selectStock.value = first.ticker;
                        if (hiddenStockName) hiddenStockName.value = first.name;
                    } else {
                        stockMissingNote = ` (종목 "${parsed.stockQuery}" 미매칭 - 직접 선택 필요)`;
                    }
                } catch (_) {
                    stockMissingNote = ` (종목 "${parsed.stockQuery}" 미매칭 - 직접 선택 필요)`;
                }
            }
        }

        const noQtyTypes = ['분배금', '배당금', '이자', '입금', '출금'];
        if (!noQtyTypes.includes(effectiveType)) {
            if (parsed.quantity !== null && inputQty) {
                inputQty.value = Number(Number(parsed.quantity).toFixed(6));
            }
            if (parsed.unitPrice !== null && inputPrice) {
                inputPrice.value = parsed.unitPrice;
            }
        }

        if (parsed.settleAmount !== null && inputAmount) {
            inputAmount.value = parsed.settleAmount;
        } else if (['매수', '매도'].includes(effectiveType)) {
            autoCalcAmount();
        }

        if (parsed.tax !== null && inputTax) {
            inputTax.value = parsed.tax;
        }

        if (parsed.memo && inputMemo) {
            inputMemo.value = parsed.memo;
        }

        if (!parsed.isCashBalanceMode) {
            const stockLabel = selectStock && selectStock.selectedOptions.length > 0
                ? selectStock.selectedOptions[0].text
                : '';
            const amtLabel = inputAmount && inputAmount.value ? `${fmt(Number(inputAmount.value))}${unit}` : '미입력';
            setQuickTextStatus(
                `자동 입력 완료: 구분 [${effectiveType}], 종목 [${stockLabel}], 정산금액 [${amtLabel}]${stockMissingNote}`,
                stockMissingNote ? 'warn' : 'info'
            );
        }
    };

    if (btnApplyQuickText) {
        btnApplyQuickText.addEventListener('click', applyQuickTextToTxForm);
    }
    if (quickTextInput) {
        quickTextInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                applyQuickTextToTxForm();
            }
        });
    }

async function submitTradeRecord(payload, isEdit = false) {
    const res = await fetch('/api/trade', {
        method: isEdit ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
    });
    const result = await res.json();
    if (!result.success) {
        throw new Error(result.error || '알 수 없는 오류');
    }
    return result;
}

    if (form) {
        form.addEventListener('input', resetTradeRequestId);
        form.addEventListener('change', resetTradeRequestId);

        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            if (isSubmittingTrade) return;
            isSubmittingTrade = true;

            const isEdit = Boolean(inputId && inputId.value);
            if (!currentTradeRequestId) {
                resetTradeRequestId();
            }
            if (submitBtn) {
                submitBtn.disabled = true;
                submitBtn.textContent = isEdit ? '수정 중...' : '저장 중...';
            }

            let selectedStockName = '';
            if (hiddenStockName && hiddenStockName.value) {
                selectedStockName = hiddenStockName.value;
            } else if (selectStock && selectStock.selectedOptions.length > 0) {
                selectedStockName = selectStock.selectedOptions[0].text.split('(')[0].trim();
            }

            const payload = {
                client_request_id: currentTradeRequestId,
                trade_id: inputId.value ? Number(inputId.value) : undefined,
                trade_date: inputDate.value,
                account_id: selectAcc.value,
                trade_type: selectType.value,
                ticker: selectStock.value,
                stock_name: selectedStockName,
                quantity: inputQty.value ? Number(Number(inputQty.value).toFixed(6)) : 0,
                unit_price: inputPrice.value ? Number(inputPrice.value) : 0,
                settle_amount: Number(inputAmount.value || 0),
                tax: Number(inputTax.value || 0),
                fx_rate: (inputFxRate && !inputFxRate.disabled && inputFxRate.value && Number(inputFxRate.value) > 0)
                    ? Number(Number(inputFxRate.value).toFixed(2))
                    : null,
                memo: inputMemo.value || ''
            };

            try {
                await submitTradeRecord(payload, isEdit);
                currentTradeRequestId = null;
                closeModal();
                await fetchD1Portfolio();
            } catch (err) {
                alert('처리 실패: ' + err.message);
            } finally {
                isSubmittingTrade = false;
                if (submitBtn) {
                    submitBtn.disabled = false;
                    submitBtn.textContent = isEdit ? '수정 완료' : '내역 저장';
                }
            }
        });
    }

    if (btnDelete) {
        btnDelete.addEventListener('click', async () => {
            const tradeId = inputId.value;
            if (!tradeId || isDeletingTrade) return;

            if (!confirm('정말 이 거래내역을 삭제하시겠습니까?\n삭제 시 계좌 예수금도 이전 상태로 복구됩니다.')) {
                return;
            }

            isDeletingTrade = true;
            btnDelete.disabled = true;
            btnDelete.textContent = '삭제 중...';
            const deleteRequestId = generateClientRequestId();

            try {
                const res = await fetch(`/api/trade?id=${tradeId}`, {
                    method: 'DELETE',
                    headers: { 'x-idempotency-key': deleteRequestId }
                });
                const result = await res.json();

                if (result.success) {
                    closeModal();
                    await fetchD1Portfolio();
                } else {
                    alert('삭제 실패: ' + (result.error || '알 수 없는 오류'));
                }
            } catch (err) {
                alert('서버 통신 오류: ' + err.message);
            } finally {
                isDeletingTrade = false;
                btnDelete.disabled = false;
                btnDelete.innerHTML = '<i class="fa-solid fa-trash-can"></i> 삭제하기';
            }
        });
    }
}

// 💡 [신규 추가] 계좌 직접 추가 모달 제어 및 API 통신 엔진
function setupAddAccountModal() {
    const modal = document.getElementById('addAccountModal');
    const btnOpen = document.getElementById('btnOpenAddAccountModal');
    const btnClose = document.getElementById('btnCloseAddAccountModal');
    const btnCancel = document.getElementById('btnCancelAddAccount');
    const form = document.getElementById('addAccountForm');
    const inputName = document.getElementById('newAccountName');
    const selectBroker = document.getElementById('newAccountBroker');
    const selectType = document.getElementById('newAccountType');
    const errBox = document.getElementById('addAccountError');
    const btnSubmit = document.getElementById('btnSubmitAddAccount');

    if (!modal) return;

    const updateAccountTypeOptions = (brokerValue) => {
        if (!selectType) return;
        const options = ACCOUNT_TYPE_OPTIONS_BY_BROKER[brokerValue] || ACCOUNT_TYPE_OPTIONS_BY_BROKER['증권사'];
        selectType.innerHTML = '';
        options.forEach(typeLabel => {
            const opt = document.createElement('option');
            opt.value = typeLabel;
            opt.textContent = typeLabel;
            selectType.appendChild(opt);
        });
    };

    if (selectBroker) {
        selectBroker.addEventListener('change', () => {
            updateAccountTypeOptions(selectBroker.value);
        });
        updateAccountTypeOptions(selectBroker.value || '증권사');
    }

    const openModal = () => {
        if (form) form.reset();
        if (selectBroker) {
            selectBroker.value = '증권사';
            updateAccountTypeOptions('증권사');
        }
        if (errBox) errBox.classList.add('hidden');
        modal.classList.remove('hidden');
        setTimeout(() => inputName && inputName.focus(), 100);
    };

    const closeModal = () => {
        modal.classList.add('hidden');
    };

    if (btnOpen) btnOpen.addEventListener('click', openModal);
    if (btnClose) btnClose.addEventListener('click', closeModal);
    if (btnCancel) btnCancel.addEventListener('click', closeModal);

    modal.addEventListener('click', (e) => {
        if (e.target === modal) closeModal();
    });

    if (form) {
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            const account_name = inputName.value.trim();
            const broker = selectBroker ? selectBroker.value : '증권사';
            const account_type = selectType ? selectType.value : '일반계좌';

            if (!account_name) {
                if (errBox) {
                    errBox.textContent = '계좌명을 입력해 주세요.';
                    errBox.classList.remove('hidden');
                }
                return;
            }

            if (btnSubmit) {
                btnSubmit.disabled = true;
                btnSubmit.textContent = '개설 중...';
            }
            if (errBox) errBox.classList.add('hidden');

            try {
                const res = await fetch('/api/accounts', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ account_name, broker, account_type })
                });
                const result = await res.json();

                if (result.success) {
                    closeModal();
                    if (result.account && result.account.account_id) {
                        currentAccount = result.account.account_id;
                    }
                    await fetchD1Portfolio();
                    alert(result.message || '새 계좌가 등록되었습니다!');
                } else {
                    if (errBox) {
                        errBox.textContent = result.error || '계좌 등록 실패';
                        errBox.classList.remove('hidden');
                    }
                }
            } catch (err) {
                if (errBox) {
                    errBox.textContent = '통신 에러: ' + err.message;
                    errBox.classList.remove('hidden');
                }
            } finally {
                if (btnSubmit) {
                    btnSubmit.disabled = false;
                    btnSubmit.textContent = '계좌 개설';
                }
            }
        });
    }
}

async function fetchLatestAccountRecord(accountId) {
    const cached = (Array.isArray(cachedAccounts) ? cachedAccounts : []).find(a => a.account_id === accountId) || null;
    try {
        const res = await fetch('/api/accounts', { cache: 'no-store' });
        if (!res.ok) return cached;
        const data = await res.json();
        if (data && data.success && Array.isArray(data.accounts)) {
            const found = data.accounts.find(a => a.account_id === accountId);
            if (found) return found;
        }
    } catch (_) {}
    return cached;
}

function parseFlexibleNumericText(raw) {
    if (raw === null || raw === undefined) return null;
    const cleaned = String(raw).replace(/[,원$\s]/g, '').replace(/[^0-9.-]/g, '');
    if (!cleaned || cleaned === '-' || cleaned === '.') return null;
    const num = Number(cleaned);
    return Number.isFinite(num) ? num : null;
}

function matchStockOptionFromText(text, selectStock) {
    if (!text || !selectStock) return { ticker: '', stockName: '' };
    const lowerText = text.toLowerCase();
    const compactText = lowerText.replace(/\s+/g, '');

    const candidates = Array.from(selectStock.options)
        .filter(opt => opt.value && opt.value !== 'CASH' && opt.value !== 'INTEREST')
        .map(opt => {
            const name = opt.text.split('(')[0].replace('[신규]', '').trim();
            return {
                ticker: opt.value,
                name,
                tickerLower: opt.value.toLowerCase(),
                nameLower: name.toLowerCase(),
                nameCompact: name.toLowerCase().replace(/\s+/g, '')
            };
        })
        .sort((a, b) => Math.max(b.name.length, b.ticker.length) - Math.max(a.name.length, a.ticker.length));

    for (const item of candidates) {
        if (item.tickerLower) {
            const escapedTicker = item.tickerLower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const tickerRegex = new RegExp(`(?:^|[\\s/,(\\[\\-])${escapedTicker}(?:$|[\\s/,)\\]\\-])`, 'i');
            if (tickerRegex.test(text)) {
                return { ticker: item.ticker, stockName: item.name };
            }
        }
        if (item.nameLower.length >= 2 && lowerText.includes(item.nameLower)) {
            return { ticker: item.ticker, stockName: item.name };
        }
        if (item.nameCompact.length >= 2 && compactText.includes(item.nameCompact)) {
            return { ticker: item.ticker, stockName: item.name };
        }
    }

    return { ticker: '', stockName: '' };
}

function parseQuickTradeText(rawText, isUsd = false, selectStock = null) {
    const cleanText = String(rawText || '').replace(/\r/g, '\n').replace(/[ \t]+/g, ' ').trim();
    let working = cleanText;

    let memo = '';
    const memoMatch = working.match(/(?:^|[\s/])(메모[\s:：\-=]+([^\n\r/]+))/i);
    if (memoMatch && memoMatch[2]) {
        memo = memoMatch[2].trim();
        working = working.replace(memoMatch[1], ' ');
    }
    const textWithoutMemo = working;

    const tradeDate = extractTradeDateFromText(textWithoutMemo);
    if (tradeDate) {
        working = working
            .replace(/(20\d{2})\s*[.\-\/년]\s*(\d{1,2})\s*[.\-\/월]\s*(\d{1,2})\s*일?/g, ' ')
            .replace(/(?:^|[^\d])(\d{2})[.\-\/](\d{2})[.\-\/](\d{2})(?=[^\d]|$)/g, ' ');
    }

    const extractAndStrip = (regex, roundCurrency = false) => {
        const m = working.match(regex);
        if (!m || !m[1]) return null;
        const val = parseFlexibleNumericText(m[1]);
        if (val === null) return null;
        working = working.replace(m[0], ' ');
        return roundCurrency ? roundCurrencyValue(val, isUsd ? 'USD' : 'KRW') : val;
    };

    const cashBalance = extractAndStrip(
        /(?:예수금\s*잔고|예수금액|예수금|현금\s*잔액|현금\s*잔고)[\s:：\-=]*([0-9][0-9.,]*)\s*(?:원|KRW|USD|\$)?/i,
        true
    );
    const quantity = extractAndStrip(
        /(?:체결\s*수량|거래\s*수량|매매\s*수량|수량)[\s:：\-=]*([0-9][0-9.,]*)\s*주?/i,
        false
    );
    const unitPrice = extractAndStrip(
        /(?:체결\s*단가|거래\s*단가|매매\s*단가|단가)[\s:：\-=]*([0-9][0-9.,]*)\s*(?:원|KRW|USD|\$)?/i,
        false
    );
    let settleAmount = extractAndStrip(
        /(?:정산\s*금액|체결\s*금액|거래\s*금액|매매\s*금액|분배\s*금액|분배금액|배당\s*금액|배당금액|입금\s*금액|입금액|출금\s*금액|출금액|이자\s*금액|이자금액|금액)[\s:：\-=]*([0-9][0-9.,]*)\s*(?:원|KRW|USD|\$)?/i,
        true
    );

    let tax = extractAndStrip(
        /(?:세금\s*[/·]\s*수수료|제세금)[\s:：\-=]*([0-9][0-9.,]*)\s*(?:원|KRW|USD|\$)?/i,
        true
    );
    if (tax === null) {
        const feeVal = extractAndStrip(/(?:수수료)[\s:：\-=]*([0-9][0-9.,]*)\s*(?:원|KRW|USD|\$)?/i, false);
        const taxVal = extractAndStrip(/(?:세금)[\s:：\-=]*([0-9][0-9.,]*)\s*(?:원|KRW|USD|\$)?/i, false);
        if (feeVal !== null || taxVal !== null) {
            tax = roundCurrencyValue((feeVal || 0) + (taxVal || 0), isUsd ? 'USD' : 'KRW');
        }
    }

    let tradeType = '';
    if (/(?:^|[\s/])분배금(?=$|[\s/0-9])/i.test(textWithoutMemo)) tradeType = '분배금';
    else if (/(?:^|[\s/])배당금?(?=$|[\s/0-9])/i.test(textWithoutMemo)) tradeType = '배당금';
    else if (/분배금액/i.test(textWithoutMemo)) tradeType = '분배금';
    else if (/배당금액/i.test(textWithoutMemo)) tradeType = '배당금';
    else if (/매수/i.test(textWithoutMemo)) tradeType = '매수';
    else if (/매도/i.test(textWithoutMemo)) tradeType = '매도';
    else if (/출금/i.test(textWithoutMemo)) tradeType = '출금';
    else if (/입금/i.test(textWithoutMemo)) tradeType = '입금';
    else if (/이자|예수금\s*이용료/i.test(textWithoutMemo)) tradeType = '이자';

    const isCashBalanceMode = (
        cashBalance !== null &&
        settleAmount === null &&
        quantity === null &&
        unitPrice === null &&
        (!tradeType || tradeType === '이자')
    );

    if (!tradeType && !isCashBalanceMode && (quantity !== null || unitPrice !== null)) {
        tradeType = '매수';
    }

    let ticker = '';
    let stockName = '';
    let stockQuery = '';

    const explicitStockMatch = working.match(/(?:종목명|종목)[\s:：\-=]+([^\n\r/]+)/i);
    if (explicitStockMatch && explicitStockMatch[1]) {
        const explicitText = explicitStockMatch[1].trim();
        const matchedExplicit = matchStockOptionFromText(explicitText, selectStock);
        if (matchedExplicit.ticker) {
            ticker = matchedExplicit.ticker;
            stockName = matchedExplicit.stockName;
        } else {
            stockQuery = explicitText;
        }
        working = working.replace(explicitStockMatch[0], ' ');
    }

    if (!ticker && !isCashBalanceMode) {
        let matched = matchStockOptionFromText(working, selectStock);
        if (!matched.ticker) matched = matchStockOptionFromText(textWithoutMemo, selectStock);
        if (matched.ticker) {
            ticker = matched.ticker;
            stockName = matched.stockName;
            const escapedTicker = ticker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            working = working.replace(new RegExp(escapedTicker, 'ig'), ' ');
            if (stockName) {
                const escapedName = stockName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                working = working.replace(new RegExp(escapedName, 'ig'), ' ');
            }
        }
    }

    if (!isCashBalanceMode && settleAmount === null && ['분배금', '배당금', '이자', '입금', '출금'].includes(tradeType)) {
        const numMatch = working.match(/(?:^|[\s/:：\-])([0-9][0-9.,]*)\s*(?:원|KRW|USD|\$)?(?=$|[\s/,])/i);
        if (numMatch && numMatch[1]) {
            const parsedNum = parseFlexibleNumericText(numMatch[1]);
            if (parsedNum !== null && parsedNum >= 0) {
                settleAmount = roundCurrencyValue(parsedNum, isUsd ? 'USD' : 'KRW');
                working = working.replace(numMatch[0], ' ');
            }
        }
    }

    if (!ticker && !stockQuery && !isCashBalanceMode && ['매수', '매도', '분배금', '배당금'].includes(tradeType)) {
        const cleanedTokens = working
            .replace(/(?:분배금액|분배금|배당금액|배당금|매수|매도|입금|출금|이자|예수금\s*이용료|예수금|원|KRW|USD|\$)/gi, ' ')
            .split(/[\s/,]+/)
            .map(t => t.trim())
            .filter(t => t && !/^[0-9.,\-]+$/.test(t) && t.length >= 2);
        if (cleanedTokens.length > 0) {
            stockQuery = cleanedTokens.join(' ').slice(0, 40);
        }
    }

    if (tradeType === '이자' && !ticker) {
        ticker = 'INTEREST';
        stockName = '이자 (예수금 이용료)';
    } else if ((tradeType === '입금' || tradeType === '출금') && !ticker && !stockQuery) {
        ticker = 'CASH';
        stockName = isUsd ? '달러 현금' : '원화 현금';
    }

    return {
        tradeDate,
        tradeType,
        ticker,
        stockName,
        stockQuery,
        quantity: quantity !== null ? Number(Number(quantity).toFixed(6)) : null,
        unitPrice,
        settleAmount,
        tax,
        memo,
        cashBalance,
        isCashBalanceMode
    };
}

function extractTradeDateFromText(rawText) {
    const text = String(rawText || '');
    const ymdMatch = text.match(/(20\d{2})\s*[.\-\/년]\s*(\d{1,2})\s*[.\-\/월]\s*(\d{1,2})\s*일?/);
    if (ymdMatch) {
        const y = ymdMatch[1];
        const m = String(Number(ymdMatch[2])).padStart(2, '0');
        const d = String(Number(ymdMatch[3])).padStart(2, '0');
        if (Number(m) >= 1 && Number(m) <= 12 && Number(d) >= 1 && Number(d) <= 31) {
            return `${y}-${m}-${d}`;
        }
    }
    const shortMatch = text.match(/(?:^|[^\d])(\d{2})[.\-\/](\d{2})[.\-\/](\d{2})(?:[^\d]|$)/);
    if (shortMatch) {
        const y = `20${shortMatch[1]}`;
        const m = shortMatch[2];
        const d = shortMatch[3];
        if (Number(m) >= 1 && Number(m) <= 12 && Number(d) >= 1 && Number(d) <= 31) {
            return `${y}-${m}-${d}`;
        }
    }
    return '';
}

function setupLiveStatusTooltip() {
    const badge = document.getElementById('liveStatusBadge');
    const tooltip = document.getElementById('syncTooltip');
    if (!badge || !tooltip) return;

    let tooltipTimeout = null;
    let isTooltipVisible = false;

    updateSyncTooltipDisplay();

    const positionTooltip = () => {
        const parent = tooltip.offsetParent;
        if (!parent) return;

        const badgeRect = badge.getBoundingClientRect();
        const parentRect = parent.getBoundingClientRect();
        const tooltipWidth = tooltip.offsetWidth;
        const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
        const edgePadding = 12;

        const badgeCenterX = badgeRect.left + (badgeRect.width / 2);
        const maxLeft = Math.max(edgePadding, viewportWidth - tooltipWidth - edgePadding);
        const clampedLeft = Math.min(Math.max(badgeCenterX - (tooltipWidth / 2), edgePadding), maxLeft);

        tooltip.style.left = `${clampedLeft - parentRect.left}px`;
        tooltip.style.transform = 'translateX(0)';

        const arrow = document.getElementById('syncTooltipArrow');
        if (arrow && tooltipWidth > 0) {
            const arrowCenter = Math.max(14, Math.min(tooltipWidth - 14, badgeCenterX - clampedLeft));
            arrow.style.marginLeft = `${arrowCenter - 5}px`;
            arrow.style.marginRight = '0';
        }
    };

    const showTooltip = () => {
        updateSyncTooltipDisplay();
        tooltip.classList.remove('hidden');
        positionTooltip();
        isTooltipVisible = true;

        if (tooltipTimeout) clearTimeout(tooltipTimeout);
        tooltipTimeout = setTimeout(() => {
            hideTooltip();
        }, 2500);
    };

    const hideTooltip = () => {
        tooltip.classList.add('hidden');
        isTooltipVisible = false;
        if (tooltipTimeout) {
            clearTimeout(tooltipTimeout);
            tooltipTimeout = null;
        }
    };

    badge.addEventListener('mouseenter', () => {
        if (!window.matchMedia('(pointer: coarse)').matches) {
            showTooltip();
        }
    });

    badge.addEventListener('mouseleave', () => {
        if (!window.matchMedia('(pointer: coarse)').matches) {
            hideTooltip();
        }
    });

    badge.addEventListener('click', (e) => {
        e.stopPropagation();
        if (isTooltipVisible) hideTooltip();
        else showTooltip();
    });

    badge.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            if (isTooltipVisible) hideTooltip();
            else showTooltip();
        }
    });

    document.addEventListener('click', (e) => {
        if (!badge.contains(e.target) && !tooltip.contains(e.target)) {
            hideTooltip();
        }
    });

    window.addEventListener('resize', () => {
        if (isTooltipVisible) {
            positionTooltip();
        }
    });
}

const LOCAL_ANON_PORTFOLIO_KEY = 'sleepingant_anon_portfolio_v1';
const LOCAL_ANON_IMPORT_BATCH_KEY = 'sleepingant_anon_import_batch_v1';
const LOCAL_IMPORT_HIDE_DATE_KEY = 'sleepingant_local_import_hide_kst_date';
let hasCheckedLocalPortfolioImport = false;

function readLocalPortfolioForImport() {
    try {
        const raw = localStorage.getItem(LOCAL_ANON_PORTFOLIO_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object') return null;
        const accounts = Array.isArray(parsed.accounts) ? parsed.accounts : [];
        const tradeLogs = Array.isArray(parsed.trade_logs) ? parsed.trade_logs : [];
        const assets = (parsed.assets && typeof parsed.assets === 'object') ? parsed.assets : {};
        const hasMeaningfulAccount = accounts.some(a =>
            (Number(a?.cash_balance) || 0) !== 0 ||
            (a?.account_name && a.account_name !== '내 익명 계좌' && a.account_name !== '일반계좌') ||
            (a?.account_type && a.account_type !== '일반계좌' && a.account_type !== '일반위탁') ||
            (a?.broker && a.broker !== '증권사') ||
            accounts.length > 1
        );
        if (tradeLogs.length === 0 && Object.keys(assets).length === 0 && !hasMeaningfulAccount) return null;
        return { accounts, trade_logs: tradeLogs, assets };
    } catch (_) {
        return null;
    }
}

function getOrCreateLocalImportBatchId() {
    try {
        const existing = localStorage.getItem(LOCAL_ANON_IMPORT_BATCH_KEY);
        if (existing && /^[a-zA-Z0-9_-]{6,80}$/.test(existing)) return existing;
        const batchId = `anon_batch_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
        localStorage.setItem(LOCAL_ANON_IMPORT_BATCH_KEY, batchId);
        return batchId;
    } catch (_) {
        return `anon_batch_${Date.now().toString(36)}`;
    }
}

function maybePromptLocalPortfolioImport(serverData) {
    if (hasCheckedLocalPortfolioImport) return;
    hasCheckedLocalPortfolioImport = true;

    const accounts = Array.isArray(serverData?.accounts) ? serverData.accounts : [];
    const holdings = Array.isArray(serverData?.holdings) ? serverData.holdings : [];
    const logs = Array.isArray(serverData?.logs) ? serverData.logs : [];
    if (accounts.length > 0 || holdings.length > 0 || logs.length > 0) return;

    try {
        if (localStorage.getItem(LOCAL_IMPORT_HIDE_DATE_KEY) === getTodayKstDate()) return;
    } catch (_) {}

    const localData = readLocalPortfolioForImport();
    const dialog = document.getElementById('localPortfolioImportDialog');
    if (!localData || !dialog || typeof dialog.showModal !== 'function') return;

    const summaryEl = document.getElementById('localPortfolioImportSummary');
    const errEl = document.getElementById('localPortfolioImportError');
    const hideCheckbox = document.getElementById('localImportHideTodayCheckbox');
    const closeBtn = document.getElementById('btnCloseLocalImportDialog');
    const noBtn = document.getElementById('btnLocalImportNo');
    const yesBtn = document.getElementById('btnLocalImportYes');

    if (summaryEl) {
        summaryEl.textContent = `계좌 ${localData.accounts.length}개, 거래내역 ${localData.trade_logs.length}건이 저장되어 있습니다.`;
    }
    if (errEl) {
        errEl.textContent = '';
        errEl.classList.add('hidden');
    }
    if (hideCheckbox) hideCheckbox.checked = false;

    let importedSuccess = false;

    const handleClose = () => {
        if (!importedSuccess && hideCheckbox?.checked) {
            try {
                localStorage.setItem(LOCAL_IMPORT_HIDE_DATE_KEY, getTodayKstDate());
            } catch (_) {}
        }
        dialog.removeEventListener('close', handleClose);
    };
    dialog.addEventListener('close', handleClose);

    if (!('closedBy' in HTMLDialogElement.prototype) && !dialog.dataset.lightDismissBound) {
        dialog.dataset.lightDismissBound = '1';
        const outside = (e) => {
            const r = dialog.getBoundingClientRect();
            return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
        };
        let pressedOutside = false;
        dialog.addEventListener('pointerdown', (e) => { pressedOutside = outside(e); });
        dialog.addEventListener('pointerup', (e) => { if (pressedOutside && outside(e) && dialog.open) dialog.close(); });
    }

    if (closeBtn) closeBtn.onclick = () => dialog.close();
    if (noBtn) noBtn.onclick = () => dialog.close();

    if (yesBtn) {
        yesBtn.disabled = false;
        yesBtn.textContent = '예';
        if (noBtn) noBtn.disabled = false;

        yesBtn.onclick = async () => {
            if (errEl) errEl.classList.add('hidden');
            yesBtn.disabled = true;
            if (noBtn) noBtn.disabled = true;
            yesBtn.textContent = '가져오는 중...';

            try {
                const anon_import_batch_id = getOrCreateLocalImportBatchId();
                const res = await fetch('/api/anon-portfolio/import', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    credentials: 'same-origin',
                    body: JSON.stringify({
                        anon_import_batch_id,
                        portfolio: localData
                    })
                });
                const result = await res.json().catch(() => ({}));
                if (res.status === 403) {
                    const reason = String(result.blocked_reason || '').trim();
                    const baseMsg = result.error || '차단된 세션은 DB 이관이 허용되지 않습니다.';
                    const displayMsg = reason && !baseMsg.includes(reason)
                        ? `${baseMsg} (차단 사유: ${reason})`
                        : baseMsg;
                    throw new Error(displayMsg);
                }
                if (!res.ok || !result.success) {
                    throw new Error(result.error || '로컬 데이터 가져오기에 실패했습니다.');
                }

                importedSuccess = true;
                try {
                    localStorage.removeItem(LOCAL_ANON_PORTFOLIO_KEY);
                    localStorage.removeItem(LOCAL_ANON_IMPORT_BATCH_KEY);
                } catch (_) {}

                if (dialog.open) dialog.close();
                await fetchD1Portfolio();
            } catch (err) {
                if (errEl) {
                    errEl.textContent = err.message || '가져오기 중 오류가 발생했습니다.';
                    errEl.classList.remove('hidden');
                }
                yesBtn.disabled = false;
                if (noBtn) noBtn.disabled = false;
                yesBtn.textContent = '예';
            }
        };
    }

    dialog.showModal();
}

document.addEventListener('DOMContentLoaded', () => {
    const select = document.getElementById('selectAccount');
    if (select) {
        select.addEventListener('change', (e) => {
            currentAccount = e.target.value;
            const txAcc = document.getElementById('txAccount');
            if (txAcc) {
                const isFixed = Boolean(currentAccount && currentAccount !== 'ALL');
                txAcc.disabled = isFixed;
                if (isFixed) {
                    txAcc.value = currentAccount;
                }
            }
            if (typeof LivePrice !== 'undefined' && typeof LivePrice.resetMarketState === 'function') {
                LivePrice.resetMarketState();
            }
            if (typeof loadInterestRates === 'function') {
        loadInterestRates().then(() => {
            if (cachedPortfolioData && typeof isInterestRateAccount === 'function' && isInterestRateAccount(currentAccount, cachedAccounts)) {
                renderPortfolioView('full');
            }
        });
    }
    fetchD1Portfolio();
        });
    }

    setupTabButtons();
    setupTxSubTabButtons();
    setupUsdCurrencyToggle();
    setupLiveStatusTooltip();
    setupStockSearchEngine(); // 💡 네이버 실시간 종목 검색 엔진 유지
    setupTxModal();
    setupAddAccountModal();   // 💡 신규 계좌 직접 추가 모달 연동
    if (typeof LivePrice !== 'undefined') {
        LivePrice.start({
            getTickers: getLiveTickers,
            needsFx: needsFxSync,
            onUpdate: handleLivePriceUpdate
        });
    }
    if (typeof loadInterestRates === 'function') {
        loadInterestRates().then(() => {
            if (cachedPortfolioData && typeof isInterestRateAccount === 'function' && isInterestRateAccount(currentAccount, cachedAccounts)) {
                renderPortfolioView('full');
            }
        });
    }
    fetchD1Portfolio();
});