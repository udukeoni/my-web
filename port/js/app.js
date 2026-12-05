// port/js/app.js
let currentAccount = 'ALL';
let currentView = 'OVERVIEW';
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

const ACCOUNT_OCR_MAP = [
    { pattern: '80-0', accountId: 'MIRAE_PENSION', name: '미래-연금' },
    { pattern: '40-0', accountId: 'MIRAE_01', name: '미래에셋' },
    { pattern: '-14', accountId: 'SAMSUNG_ISA', name: '삼성-ISA' },
    { pattern: '-01', accountId: 'SAMSUNG_GEN', name: '삼성-일반' },
    { pattern: '-15', accountId: 'SAMSUNG_PENSION', name: '삼성-연금' },
    { pattern: '-05', accountId: 'SAMSUNG_CMA', name: '삼성-CMA' }
];

function getStoredDailyRates() {
    try {
        return JSON.parse(localStorage.getItem('DAILY_RATES_CACHE') || '{}');
    } catch (_) {
        return {};
    }
}

function formatKstDateTime(isoString) {
    const d = isoString ? new Date(isoString) : new Date();
    const pad = (n) => String(n).padStart(2, '0');
    
    const year = d.getFullYear();
    const month = pad(d.getMonth() + 1);
    const day = pad(d.getDate());
    const hours = pad(d.getHours());
    const minutes = pad(d.getMinutes());
    const seconds = pad(d.getSeconds());
    
    return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
}

function updateSyncTooltipDisplay(serverTime) {
    const timeEl = document.getElementById('syncTooltipTime');
    if (!timeEl) return;
    if (serverTime) {
        timeEl.textContent = serverTime;
        localStorage.setItem('PORTFOLIO_LAST_SYNC', serverTime);
    } else {
        timeEl.textContent = localStorage.getItem('PORTFOLIO_LAST_SYNC') || '확인 중...';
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
    const addAccountNative = (accountId, cur, evalVal, buyVal, dailyVal) => {
        const entry = accountNativeMap.get(accountId) || { currency: cur, stockEval: 0, invested: 0, dailyProfit: 0 };
        entry.stockEval += evalVal;
        entry.invested += buyVal;
        entry.dailyProfit += dailyVal;
        accountNativeMap.set(accountId, entry);
    };

    const holdings = baseHoldings.map(h => {
        const q = livePriceMap[h.ticker];
        const qty = Number(h.quantity) || 0;
        const nativePrice = (q && Number(q.price) > 0) ? Number(q.price) : (Number(h.current_price) || 0);
        const hCur = h.currency || ((typeof getAccountCurrency === 'function') ? getAccountCurrency(h.account_id) : viewCur);
        const nativeBuyAmount = roundCurrencyValue(Number(h.buy_amount) || 0, hCur);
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

        addAccountNative(h.account_id, hCur, nativeEval, nativeBuyAmount, nativeDailyProfit);

        const convertToKrw = isAllView && hCur === 'USD';
        const displayCur = convertToKrw ? 'KRW' : hCur;
        const roundH = (v) => roundCurrencyValue(v, displayCur);

        const price = convertToKrw ? Math.round(nativePrice * activeFx) : nativePrice;
        const avgBuyPrice = convertToKrw ? Math.round(nativeAvgPrice * activeFx) : nativeAvgPrice;
        const buyAmount = convertToKrw ? convertCurrencyToKrw(nativeBuyAmount, 'USD', activeFx) : nativeBuyAmount;
        const evalAmount = convertToKrw ? convertCurrencyToKrw(nativeEval, 'USD', activeFx) : nativeEval;
        const profitAmount = roundH(evalAmount - buyAmount);
        const profitRate = nativeBuyAmount > 0 ? Number((((nativeEval - nativeBuyAmount) * 100) / nativeBuyAmount).toFixed(2)) : 0;
        const dailyProfit = convertToKrw ? convertCurrencyToKrw(nativeDailyProfit, 'USD', activeFx) : nativeDailyProfit;

        return {
            ...h,
            currency: displayCur,
            avg_buy_price: avgBuyPrice,
            buy_amount: buyAmount,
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
            const nativeAgg = accountNativeMap.get(acc.account_id) || { stockEval: 0, invested: 0, dailyProfit: 0 };
            const accStockEvalNative = roundCurrencyValue(nativeAgg.stockEval, accCur);
            const accInvestedNative = roundCurrencyValue(nativeAgg.invested, accCur);
            const accCashNative = roundCurrencyValue(acc.cash_balance || 0, accCur);
            const accDailyNative = roundCurrencyValue(nativeAgg.dailyProfit, accCur);

            totalStockEval += convertCurrencyToKrw(accStockEvalNative, accCur, activeFx);
            invested += convertCurrencyToKrw(accInvestedNative, accCur, activeFx);
            cashBalance += convertCurrencyToKrw(accCashNative, accCur, activeFx);
            dailyProfit += convertCurrencyToKrw(accDailyNative, accCur, activeFx);
        }

        // cachedAccounts에 없는 계좌가 holdings에만 있는 경우 방어적 합산
        for (const [accId, nativeAgg] of accountNativeMap.entries()) {
            if (seenAccIds.has(accId)) continue;
            const accCur = nativeAgg.currency || 'KRW';
            totalStockEval += convertCurrencyToKrw(roundCurrencyValue(nativeAgg.stockEval, accCur), accCur, activeFx);
            invested += convertCurrencyToKrw(roundCurrencyValue(nativeAgg.invested, accCur), accCur, activeFx);
            dailyProfit += convertCurrencyToKrw(roundCurrencyValue(nativeAgg.dailyProfit, accCur), accCur, activeFx);
        }

        profitAmount = totalStockEval - invested;
        netWorth = totalStockEval + cashBalance;
        krwSummary = { netWorth, totalStockEval, cashBalance, invested, profitAmount, dailyProfit };
    } else {
        const nativeAgg = accountNativeMap.get(currentAccount) || { stockEval: 0, invested: 0, dailyProfit: 0 };
        cashBalance = roundView(baseSummary.cashBalance || 0);
        totalStockEval = roundView(nativeAgg.stockEval);
        invested = roundView(nativeAgg.invested);
        profitAmount = roundView(totalStockEval - invested);
        netWorth = roundView(totalStockEval + cashBalance);
        dailyProfit = roundView(nativeAgg.dailyProfit);

        const stockEvalKrw = convertCurrencyToKrw(totalStockEval, viewCur, activeFx);
        const investedKrw = convertCurrencyToKrw(invested, viewCur, activeFx);
        const cashKrw = convertCurrencyToKrw(cashBalance, viewCur, activeFx);
        const dailyProfitKrw = convertCurrencyToKrw(dailyProfit, viewCur, activeFx);
        krwSummary = {
            totalStockEval: stockEvalKrw,
            invested: investedKrw,
            cashBalance: cashKrw,
            profitAmount: stockEvalKrw - investedKrw,
            netWorth: stockEvalKrw + cashKrw,
            dailyProfit: dailyProfitKrw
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

    // 2) 트리맵
    if (typeof renderTreemapChart === 'function') {
        renderTreemapChart(holdings);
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
        const apiView = currentView === 'OVERVIEW' ? 'HOLDINGS' : currentView;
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

        if (!hasInitialPriceLoad) {
            if (data.lastSyncTime) {
                updateSyncTooltipDisplay(formatKstDateTime(data.lastSyncTime));
            } else if (data.summary && data.summary.lastUpdated) {
                updateSyncTooltipDisplay(formatKstDateTime(data.summary.lastUpdated));
            }
        }

        populateAccountOptions(cachedAccounts);
        populateModalOptions(cachedAccounts, data.holdings || []);
        updateFxStatusUI();

        renderPortfolioView('full');

        if (isCurrentAccountUsd()) {
            ensureFxRateLoaded();
        }

        // 최초 진입 또는 아직 시세를 받지 않은 종목이 생기면(계좌 전환 등) 즉시 시세 조회
        if (!skipPriceRefresh && typeof LivePrice !== 'undefined') {
            const missing = getLiveTickers().some(t => !livePriceMap[t]);
            if (!hasInitialPriceLoad || missing || (needsFxSync() && getActiveUsdKrwRate() <= 0)) {
                LivePrice.refresh(hasInitialPriceLoad ? 'tickers-changed' : 'initial');
            }
        }

    } catch (err) {
        console.error("D1 API 호출 에러:", err);
        const tbody = document.getElementById('tableBody');
        const mobileList = document.getElementById('mobileCardList');
        if (tbody) tbody.innerHTML = `<tr><td colspan="14" class="py-8 text-center text-red-500">DB 연동 오류: ${err.message}</td></tr>`;
        if (mobileList) mobileList.innerHTML = `<div class="py-8 text-center text-red-500 text-sm">DB 연동 오류: ${err.message}</div>`;
    }
}

function applyViewSwitching(holdingsData) {
    const overviewBox = document.getElementById('overviewContainer');
    const dividendTrendBox = document.getElementById('dividendTrendSection');
    const interestTrendBox = document.getElementById('interestTrendSection');
    const tableBox = document.getElementById('tableContainer');

    if (currentView === 'OVERVIEW') {
        if (overviewBox) overviewBox.classList.remove('hidden');
        if (dividendTrendBox) dividendTrendBox.classList.add('hidden');
        if (interestTrendBox) interestTrendBox.classList.add('hidden');
        if (tableBox) tableBox.classList.add('hidden');
    } else {
        if (overviewBox) overviewBox.classList.add('hidden');
        if (tableBox) tableBox.classList.remove('hidden');

        if (dividendTrendBox) {
            if (currentView === 'DIVIDEND') {
                dividendTrendBox.classList.remove('hidden');
                if (typeof renderDividendTrendCard === 'function') {
                    renderDividendTrendCard(cachedLogs);
                }
            } else {
                dividendTrendBox.classList.add('hidden');
            }
        }

        if (interestTrendBox) {
            if (currentView === 'TRANSFER') {
                interestTrendBox.classList.remove('hidden');
                if (typeof renderInterestTrendCard === 'function') {
                    renderInterestTrendCard(cachedLogs);
                }
            } else {
                interestTrendBox.classList.add('hidden');
            }
        }

        if (typeof renderDataTable === 'function') {
            const listToRender = currentView === 'HOLDINGS' ? holdingsData : cachedLogs;
            renderDataTable(currentView, listToRender);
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
        } else if ((txTypeSelect.value === '입금' || txTypeSelect.value === '출금') && txStockSelect) {
            txStockSelect.value = 'CASH';
        }
    } else {
        inputQty.disabled = false;
        inputPrice.disabled = false;
    }
}

function setupTabButtons() {
    const tabButtons = document.querySelectorAll('.tab-btn');
    tabButtons.forEach(btn => {
        btn.addEventListener('click', () => {
            tabButtons.forEach(b => {
                b.className = 'tab-btn w-full text-center px-1 sm:px-2.5 py-1.5 rounded-lg transition text-slate-500 hover:text-slate-800 whitespace-nowrap';
            });
            btn.className = 'tab-btn w-full text-center px-1 sm:px-2.5 py-1.5 rounded-lg transition bg-white shadow-sm text-blue-600 font-bold whitespace-nowrap';

            currentView = btn.getAttribute('data-view');
            fetchD1Portfolio();
        });
    });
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
    const inputMemo = document.getElementById('txMemo');

    const btnModalOcr = document.getElementById('btnModalOcrUpload');
    const fileInput = document.getElementById('ocrFileInput');

    if (btnModalOcr && fileInput) {
        btnModalOcr.addEventListener('click', () => {
            if (!window.isAdminUser) return;
            fileInput.click();
        });
    }

    const closeModal = () => {
        if (modal) modal.classList.add('hidden');
        if (selectAcc) selectAcc.disabled = false;
        const searchPanel = document.getElementById('stockSearchPanel');
        if (searchPanel) searchPanel.classList.add('hidden');
    };
    if (btnClose) btnClose.addEventListener('click', closeModal);
    if (btnCancel) btnCancel.addEventListener('click', closeModal);

    document.addEventListener('click', (e) => {
        if (e.target.closest('#btnOpenTxModal')) {
            if (form) form.reset();
            if (inputId) inputId.value = '';
            if (hiddenStockName) hiddenStockName.value = '';
            if (inputDate) inputDate.value = new Date().toISOString().split('T')[0];
            if (inputTax) inputTax.value = '0';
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
            if (btnModalOcr) btnModalOcr.classList.toggle('hidden', !window.isAdminUser);
            updateTxModalCurrencyUI();
            toggleQtyAndPriceFields();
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

                if (inputMemo) inputMemo.value = item.memo || '';

                if (modalTitle) modalTitle.textContent = '거래내역 수정 / 삭제';
                if (submitBtn) submitBtn.textContent = '수정 완료';
                if (btnDelete) btnDelete.classList.remove('hidden');
                if (btnModalOcr) btnModalOcr.classList.add('hidden');

                updateTxModalCurrencyUI();
                toggleQtyAndPriceFields();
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

    if (form) {
        form.addEventListener('submit', async (e) => {
            e.preventDefault();

            const isEdit = Boolean(inputId && inputId.value);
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
                memo: inputMemo.value || ''
            };

            try {
                const res = await fetch('/api/trade', {
                    method: isEdit ? 'PUT' : 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload)
                });
                const result = await res.json();

                if (result.success) {
                    closeModal();
                    await fetchD1Portfolio();
                } else {
                    alert('처리 실패: ' + (result.error || '알 수 없는 오류'));
                }
            } catch (err) {
                alert('서버 통신 오류: ' + err.message);
            } finally {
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
            if (!tradeId) return;

            if (!confirm('정말 이 거래내역을 삭제하시겠습니까?\n삭제 시 계좌 예수금도 이전 상태로 복구됩니다.')) {
                return;
            }

            btnDelete.disabled = true;
            btnDelete.textContent = '삭제 중...';

            try {
                const res = await fetch(`/api/trade?id=${tradeId}`, {
                    method: 'DELETE'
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

function setupOcrEngine() {
    const fileInput = document.getElementById('ocrFileInput');
    if (!fileInput) return;

    fileInput.addEventListener('change', async (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;

        const overlay = document.getElementById('ocrLoadingOverlay');
        const progressText = document.getElementById('ocrProgressText');
        const progressBar = document.getElementById('ocrProgressBar');

        if (overlay) overlay.classList.remove('hidden');
        if (progressText) progressText.textContent = '이미지 분석 엔진 준비 중...';
        if (progressBar) progressBar.style.width = '10%';

        try {
            if (typeof Tesseract === 'undefined') {
                throw new Error('OCR 엔진 라이브러리를 불러오지 못했습니다. 새로고침 후 다시 시도해 주세요.');
            }

            const { data: { text } } = await Tesseract.recognize(
                file,
                'kor+eng',
                {
                    logger: m => {
                        if (m.status === 'recognizing text' && progressBar) {
                            const pct = Math.round(m.progress * 100);
                            progressBar.style.width = `${pct}%`;
                            progressText.textContent = `글자를 판독하는 중입니다... (${pct}%)`;
                        }
                    }
                }
            );

            populateFieldsFromOcr(text);

        } catch (err) {
            console.error('OCR 실패:', err);
            alert('이미지 인식 중 오류가 발생했습니다: ' + err.message);
        } finally {
            if (overlay) overlay.classList.add('hidden');
            fileInput.value = '';
        }
    });
}

function populateFieldsFromOcr(rawText) {
    const cleanText = rawText.replace(/\s+/g, ' ');
    const noSpaceText = rawText.replace(/[\s\r\n\t]/g, '');

    let detectedAccountId = '';
    if (/[-*]01\b|[-*]01\D/.test(cleanText) || noSpaceText.includes('-01') || noSpaceText.includes('*****01')) {
        detectedAccountId = 'SAMSUNG_GEN';
    } else if (/[-*]14\b|[-*]14\D/.test(cleanText) || noSpaceText.includes('-14') || noSpaceText.includes('*****14')) {
        detectedAccountId = 'SAMSUNG_ISA';
    } else if (/[-*]15\b|[-*]15\D/.test(cleanText) || noSpaceText.includes('-15') || noSpaceText.includes('*****15')) {
        detectedAccountId = 'SAMSUNG_PENSION';
    } else if (/[-*]05\b|[-*]05\D/.test(cleanText) || noSpaceText.includes('-05') || noSpaceText.includes('*****05')) {
        detectedAccountId = 'SAMSUNG_CMA';
    } else if (/80-0/.test(cleanText) || noSpaceText.includes('80-0')) {
        detectedAccountId = 'MIRAE_PENSION';
    } else if (/40-0/.test(cleanText) || noSpaceText.includes('40-0')) {
        detectedAccountId = 'MIRAE_01';
    }

    let detectedDate = new Date().toISOString().split('T')[0];
    const dateMatch = cleanText.match(/(\d{4})년\s*(\d{1,2})월\s*(\d{1,2})일/);
    if (dateMatch) {
        const y = dateMatch[1];
        const m = String(dateMatch[2]).padStart(2, '0');
        const d = String(dateMatch[3]).padStart(2, '0');
        detectedDate = `${y}-${m}-${d}`;
    }

    let detectedTicker = '';
    let detectedName = '';
    const stockSelect = document.getElementById('txStock');

    const codeMatch = cleanText.match(/A([0-9A-Z]{6})\b/i) || noSpaceText.match(/A([0-9A-Z]{6})/i);
    let strippedTicker = codeMatch ? codeMatch[1].toUpperCase() : '';

    if (stockSelect) {
        if (strippedTicker) {
            for (let i = 0; i < stockSelect.options.length; i++) {
                if (stockSelect.options[i].value.toUpperCase() === strippedTicker) {
                    detectedTicker = stockSelect.options[i].value;
                    detectedName = stockSelect.options[i].text.split('(')[0].trim();
                    break;
                }
            }
        }

        if (!detectedTicker) {
            let rawTargetName = '';
            const nameBlockMatch = cleanText.match(/(?:종목명|ETF분배금)\s*[:：]?\s*([^\n\r]+)/);
            if (nameBlockMatch) {
                rawTargetName = nameBlockMatch[1].replace(/[\s\r\n\t\-_:：]/g, '');
            } else {
                rawTargetName = noSpaceText;
            }

            const searchSlice13 = rawTargetName.substring(0, 13);
            const searchSlice8 = rawTargetName.substring(0, 8);

            for (let i = 0; i < stockSelect.options.length; i++) {
                const optVal = stockSelect.options[i].value;
                const optRawText = stockSelect.options[i].text;
                const optCleanName = optRawText.split('(')[0].replace(/[\s\r\n\t\-_:：]/g, '');

                if (optVal === 'CASH' || optVal === 'INTEREST') continue;

                const isMatch = (
                    (searchSlice13.length >= 6 && optCleanName.includes(searchSlice13)) ||
                    (optCleanName.length >= 6 && searchSlice13.includes(optCleanName.substring(0, 13))) ||
                    (searchSlice8.length >= 6 && optCleanName.includes(searchSlice8)) ||
                    noSpaceText.includes(optCleanName.substring(0, 8))
                );

                if (isMatch) {
                    detectedTicker = optVal;
                    detectedName = optRawText.split('(')[0].trim();
                    break;
                }
            }
        }
    }

    const extractAmount = (regex) => {
        const match = cleanText.match(regex);
        if (!match) return 0;
        const numStr = match[1].replace(/[^0-9]/g, '');
        return Number(numStr) || 0;
    };

    let totalTax = 0;
    const singleTax = extractAmount(/(?:^|\s)세\s*금\s*[:：]?\s*([0-9,]+)\s*원/);
    if (singleTax > 0) {
        totalTax = singleTax;
    } else {
        const incTax = extractAmount(/소득세\s*[:：]?\s*([0-9,]+)\s*원/);
        const locTax = extractAmount(/지방소득세\s*[:：]?\s*([0-9,]+)\s*원/);
        totalTax = incTax + locTax;
    }

    let grossAmount = 0;
    const grossPatternMatch = cleanText.match(/(?:배정금액|세전\s*분배금액)[^0-9]*([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)\s*원/);
    if (grossPatternMatch) {
        grossAmount = Number(grossPatternMatch[1].replace(/[^0-9]/g, '')) || 0;
    } else {
        grossAmount = extractAmount(/(?:배정금액|세전\s*분배금액)\s*[:：]?\s*([0-9,]+)\s*원/);
    }

    const inputDate = document.getElementById('txDate');
    const selectAcc = document.getElementById('txAccount');
    const selectType = document.getElementById('txType');
    const inputAmount = document.getElementById('txAmount');
    const inputTax = document.getElementById('txTax');
    const inputMemo = document.getElementById('txMemo');
    const modalTitle = document.getElementById('txModalTitle');

    if (inputDate) inputDate.value = detectedDate;
    if (selectAcc && detectedAccountId) selectAcc.value = detectedAccountId;
    if (selectType) selectType.value = '분배금';
    
    if (stockSelect && detectedTicker) {
        stockSelect.value = detectedTicker;
    }
    
    if (inputAmount) inputAmount.value = grossAmount || '';
    if (inputTax) inputTax.value = totalTax;

    const monthStr = detectedDate.split('-')[1] || '';
    const cleanMonth = monthStr ? Number(monthStr) + '월 ' : '';
    if (inputMemo) {
        inputMemo.value = detectedName ? `${detectedName} ${cleanMonth}분배금` : '분배금 입금';
    }

    if (modalTitle) {
        modalTitle.innerHTML = '<i class="fa-solid fa-wand-magic-sparkles text-emerald-600 mr-1.5"></i> 이미지 인식 완료 (확인 후 저장)';
    }

    toggleQtyAndPriceFields();
}

function setupSyncPriceButton() {
    const btn = document.getElementById('btnSyncPrices');
    const icon = document.getElementById('syncIcon');
    const tooltip = document.getElementById('syncTooltip');
    const timeEl = document.getElementById('syncTooltipTime');
    if (!btn || !tooltip) return;

    let tooltipTimeout = null;
    let isTooltipVisible = false;

    const updateTooltipText = (savedTime) => {
        updateSyncTooltipDisplay(savedTime);
    };

    updateTooltipText();

    const positionTooltip = () => {
        const parent = tooltip.offsetParent;
        if (!parent) return;

        const btnRect = btn.getBoundingClientRect();
        const parentRect = parent.getBoundingClientRect();
        const tooltipWidth = tooltip.offsetWidth;
        const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
        const edgePadding = 12;

        const btnCenterX = btnRect.left + (btnRect.width / 2);
        const maxLeft = Math.max(edgePadding, viewportWidth - tooltipWidth - edgePadding);
        const clampedLeft = Math.min(Math.max(btnCenterX - (tooltipWidth / 2), edgePadding), maxLeft);

        tooltip.style.left = `${clampedLeft - parentRect.left}px`;
        tooltip.style.transform = 'translateX(0)';

        const arrow = document.getElementById('syncTooltipArrow');
        if (arrow && tooltipWidth > 0) {
            const arrowCenter = Math.max(14, Math.min(tooltipWidth - 14, btnCenterX - clampedLeft));
            arrow.style.marginLeft = `${arrowCenter - 5}px`;
            arrow.style.marginRight = '0';
        }
    };

    const showTooltip = () => {
        updateTooltipText();
        tooltip.classList.remove('hidden');
        positionTooltip();
        isTooltipVisible = true;

        if (tooltipTimeout) clearTimeout(tooltipTimeout);
        tooltipTimeout = setTimeout(() => {
            hideTooltip();
        }, 2000);
    };

    const hideTooltip = () => {
        tooltip.classList.add('hidden');
        isTooltipVisible = false;
        if (tooltipTimeout) {
            clearTimeout(tooltipTimeout);
            tooltipTimeout = null;
        }
    };

    const executeSyncAction = async () => {
        if (btn.disabled) return;
        btn.disabled = true;
        if (icon) icon.classList.add('fa-spin', 'text-blue-500');
        const spinStart = Date.now();

        try {
            const tickers = getLiveTickers();
            if (typeof LivePrice !== 'undefined' && (tickers.length > 0 || isCurrentAccountUsd())) {
                const resData = await LivePrice.refresh('manual', { force: true });
                fetch('/api/snapshot-daily', { method: 'POST' }).catch(() => {});
                await fetchD1Portfolio({ skipPriceRefresh: true });
                if (resData && resData.updatedAtKst) {
                    updateSyncTooltipDisplay(resData.updatedAtKst);
                }
                showTooltip();
            } else {
                const res = await fetch('/api/sync-prices', { method: 'POST' });
                const result = await res.json();

                fetch('/api/snapshot-daily', { method: 'POST' }).catch(() => {});

                if (result.success) {
                    if (result.dailyRates) {
                        localStorage.setItem('DAILY_RATES_CACHE', JSON.stringify(result.dailyRates));
                    }
                    const currentSyncTime = formatKstDateTime(result.updatedAt);
                    updateSyncTooltipDisplay(currentSyncTime);

                    await fetchD1Portfolio({ skipPriceRefresh: true });
                    showTooltip();
                }
            }
        } catch (err) {
            console.error("동기화 중 오류:", err);
        } finally {
            const elapsed = Date.now() - spinStart;
            if (elapsed < 350) {
                await new Promise(r => setTimeout(r, 350 - elapsed));
            }
            btn.disabled = false;
            if (icon) icon.classList.remove('fa-spin', 'text-blue-500');
        }
    };

    btn.addEventListener('mouseenter', () => {
        if (!window.matchMedia('(pointer: coarse)').matches) {
            showTooltip();
        }
    });

    btn.addEventListener('mouseleave', () => {
        if (!window.matchMedia('(pointer: coarse)').matches) {
            hideTooltip();
        }
    });

    btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (!isTooltipVisible) {
            showTooltip();
            return;
        }
        await executeSyncAction();
    });

    document.addEventListener('click', (e) => {
        if (!btn.contains(e.target) && !tooltip.contains(e.target)) {
            hideTooltip();
        }
    });

    window.addEventListener('resize', () => {
        if (isTooltipVisible) {
            positionTooltip();
        }
    });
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
            fetchD1Portfolio();
        });
    }

    setupTabButtons();
    setupUsdCurrencyToggle();
    setupSyncPriceButton();
    setupStockSearchEngine(); // 💡 네이버 실시간 종목 검색 엔진 유지
    setupTxModal();
    setupAddAccountModal();   // 💡 신규 계좌 직접 추가 모달 연동
    setupOcrEngine();
    if (typeof LivePrice !== 'undefined') {
        LivePrice.start({
            getTickers: getLiveTickers,
            needsFx: needsFxSync,
            onUpdate: handleLivePriceUpdate
        });
    }
    fetchD1Portfolio();
});