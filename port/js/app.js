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
            if (inputDate) inputDate.value = getTodayKstDate();
            if (inputTax) inputTax.value = '0';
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
                if (quickTextWrapper) quickTextWrapper.classList.add('hidden');
                setQuickTextStatus('');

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
                await submitTradeRecord(payload, isEdit);
                closeModal();
                await fetchD1Portfolio();
            } catch (err) {
                alert('처리 실패: ' + err.message);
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

async function setupOcrEngine() {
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

            await populateFieldsFromOcr(text);

        } catch (err) {
            console.error('OCR 실패:', err);
            await populateFieldsFromOcr('', err?.message || '이미지 인식 중 오류가 발생했습니다.');
        } finally {
            if (overlay) overlay.classList.add('hidden');
            fileInput.value = '';
        }
    });
}

function parseOcrAmountToken(rawToken, isUsd = false) {
    if (!rawToken) return null;
    let cleaned = String(rawToken).trim().replace(/\s+/g, '');
    if (!cleaned) return null;

    if (isUsd) {
        cleaned = cleaned.replace(/,/g, '');
        const val = Number(cleaned);
        return Number.isFinite(val) ? Number(val.toFixed(2)) : null;
    }

    // 한국어 OCR에서 쉼표(,)가 마침표(.)로 오인식되는 경우(예: 1.234.567) 보정
    if (/^\d{1,3}(?:[.,]\d{3})+$/.test(cleaned)) {
        cleaned = cleaned.replace(/[.,]/g, '');
    } else {
        cleaned = cleaned.replace(/,/g, '');
    }

    const val = Number(cleaned);
    return Number.isFinite(val) ? Math.round(val) : null;
}

function extractAmountByRegexList(text, regexList, isUsd = false, preferNonZero = false) {
    let zeroFallback = null;
    for (const regex of regexList) {
        const flags = regex.flags.includes('g') ? regex.flags : `${regex.flags}g`;
        const globalRegex = new RegExp(regex.source, flags);
        let match;
        while ((match = globalRegex.exec(text)) !== null) {
            const parsed = parseOcrAmountToken(match[1], isUsd);
            if (parsed === null) continue;
            if (!preferNonZero || parsed > 0) {
                return parsed;
            }
            if (zeroFallback === null) {
                zeroFallback = parsed;
            }
        }
    }
    return zeroFallback;
}

function isValidKrwBalanceCandidate(rawToken, immediateTrailing = '', isUsd = false) {
    if (!rawToken) return false;
    if (/%|pt\b/i.test(immediateTrailing)) {
        return false;
    }
    const compact = String(rawToken).trim().replace(/\s+/g, '');
    if (!isUsd && /\.\d{1,2}$/.test(compact)) {
        return false;
    }
    return true;
}

function extractSamsungCmaMmwAmount(normalizedText, cleanText, isUsd = false) {
    const texts = [normalizedText, cleanText];
    const anchorRegexes = [/CMA\s*MMW\s*개인/gi, /CMA\s*MMW/gi];
    const tokenRegex = /([0-9][0-9.,]*)(\s*(?:원|KRW)?\s*(?:\([^)\n]*\)|%|pt\b)?)/gi;

    for (const text of texts) {
        if (!text) continue;
        for (const anchorRegex of anchorRegexes) {
            anchorRegex.lastIndex = 0;
            let anchorMatch;
            while ((anchorMatch = anchorRegex.exec(text)) !== null) {
                const windowText = text.slice(anchorMatch.index, anchorMatch.index + 160);
                let fallbackUnformatted = null;

                tokenRegex.lastIndex = 0;
                let tokenMatch;
                while ((tokenMatch = tokenRegex.exec(windowText)) !== null) {
                    const rawToken = tokenMatch[1];
                    const immediateTrailing = tokenMatch[2] || '';
                    if (!isValidKrwBalanceCandidate(rawToken, immediateTrailing, isUsd)) continue;

                    const parsed = parseOcrAmountToken(rawToken, isUsd);
                    if (parsed === null || parsed <= 0) continue;

                    // 쉼표(또는 OCR 마침표 보정) 3자리 구분 금액 최우선 채택
                    if (/^\d{1,3}(?:[.,]\d{3})+$/.test(rawToken.trim())) {
                        return parsed;
                    }
                    if (fallbackUnformatted === null) {
                        fallbackUnformatted = parsed;
                    }
                }

                if (fallbackUnformatted !== null) {
                    return fallbackUnformatted;
                }
            }
        }
    }
    return null;
}

function extractSamsungCmaAssetAmount(cleanText, isUsd = false) {
    // 1순위: CMA 또는 계좌번호 패턴이 나타난 상단 영역 이후의 '자산' 금액
    const cmaHeaderMatch = /(?:CMA|\d{2,}-\d{2,}(?:-\d+)?)/i.exec(cleanText);
    const searchScopes = cmaHeaderMatch
        ? [cleanText.slice(cmaHeaderMatch.index), cleanText]
        : [cleanText];

    const assetRegex = /(?:^|[\s\n])(?:총\s*)?자산[\s:：\-]*([0-9][0-9.,]*)(\s*(?:원|KRW)?\s*(?:\([^)\n]*\)|%|pt\b)?)/gi;

    for (const scope of searchScopes) {
        assetRegex.lastIndex = 0;
        let match;
        while ((match = assetRegex.exec(scope)) !== null) {
            const rawToken = match[1];
            const immediateTrailing = match[2] || '';
            if (!isValidKrwBalanceCandidate(rawToken, immediateTrailing, isUsd)) continue;
            const parsed = parseOcrAmountToken(rawToken, isUsd);
            if (parsed !== null && parsed > 0) {
                return parsed;
            }
        }
    }
    return null;
}

function extractSamsungPensionMmfAmount(normalizedText, cleanText, isUsd = false) {
    const texts = [normalizedText, cleanText];
    const anchorRegexes = [
        /삼성\s*신종\s*종류형\s*MMF(?:\s*제\s*4\s*호(?:\s*-\s*CP)?)?/gi,
        /MMF\s*제\s*4\s*호(?:\s*-\s*CP)?/gi,
        /(?:^|[\s\n])MMF(?:\b|[\s\n\-]|제)/gi
    ];
    const tokenRegex = /([0-9][0-9.,]*)(\s*(?:원|KRW)?\s*(?:\([^)\n]*\)|%|pt\b)?)/gi;

    for (const text of texts) {
        if (!text) continue;
        for (const anchorRegex of anchorRegexes) {
            anchorRegex.lastIndex = 0;
            let anchorMatch;
            while ((anchorMatch = anchorRegex.exec(text)) !== null) {
                let startIdx = anchorMatch.index + anchorMatch[0].length;
                let windowText = text.slice(startIdx, startIdx + 240);
                // 줄바꿈 분리된 '제4호-CP' 접미사 및 다음 행('현금잔고') 이전으로 탐색 범위 제한
                windowText = windowText.replace(/^\s*(?:제\s*\d+\s*호)?(?:\s*-\s*CP)?/i, '');
                const nextRowIdx = windowText.search(/현금\s*잔고/i);
                if (nextRowIdx !== -1) {
                    windowText = windowText.slice(0, nextRowIdx);
                }

                const explicitEval = extractAmountByRegexList(windowText, [
                    /평가\s*금액[\s:：\-]*([0-9][0-9.,]*)\s*(?:원|KRW)?/i
                ], isUsd, true);
                if (explicitEval !== null && explicitEval > 0) {
                    return explicitEval;
                }

                let fallbackUnformatted = null;
                tokenRegex.lastIndex = 0;
                let tokenMatch;
                while ((tokenMatch = tokenRegex.exec(windowText)) !== null) {
                    const rawToken = tokenMatch[1];
                    const immediateTrailing = tokenMatch[2] || '';
                    if (!isValidKrwBalanceCandidate(rawToken, immediateTrailing, isUsd)) continue;

                    const parsed = parseOcrAmountToken(rawToken, isUsd);
                    if (parsed === null || parsed <= 0) continue;

                    if (/^\d{1,3}(?:[.,]\d{3})+$/.test(rawToken.trim())) {
                        return parsed;
                    }
                    if (fallbackUnformatted === null) {
                        fallbackUnformatted = parsed;
                    }
                }

                if (fallbackUnformatted !== null) {
                    return fallbackUnformatted;
                }
            }
        }
    }
    return null;
}

function extractSamsungPensionCashRowAmount(normalizedText, cleanText, isUsd = false) {
    const texts = [normalizedText, cleanText];
    const anchorRegex = /현금\s*잔고(?:\s*\(\s*예수금\s*\))?/gi;
    const tokenRegex = /([0-9][0-9.,]*)(\s*(?:원|KRW)?\s*(?:\([^)\n]*\)|%|pt\b)?)/gi;

    for (const text of texts) {
        if (!text) continue;
        anchorRegex.lastIndex = 0;
        let anchorMatch;
        while ((anchorMatch = anchorRegex.exec(text)) !== null) {
            const startIdx = anchorMatch.index + anchorMatch[0].length;
            const windowText = text.slice(startIdx, startIdx + 120);

            const explicitDeposit = extractAmountByRegexList(windowText, [
                /예수금[\s:：\-]*([0-9][0-9.,]*)\s*(?:원|KRW)?/i
            ], isUsd, false);
            if (explicitDeposit !== null) {
                return explicitDeposit;
            }

            tokenRegex.lastIndex = 0;
            let tokenMatch;
            while ((tokenMatch = tokenRegex.exec(windowText)) !== null) {
                const rawToken = tokenMatch[1];
                const immediateTrailing = tokenMatch[2] || '';
                if (!isValidKrwBalanceCandidate(rawToken, immediateTrailing, isUsd)) continue;

                const parsed = parseOcrAmountToken(rawToken, isUsd);
                if (parsed !== null && parsed >= 0) {
                    return parsed;
                }
            }
        }
    }
    return null;
}

function extractCashBalanceFromOcr(rawText, accountInfo, isUsd = false) {
    console.log('[OCR] Raw text:', rawText);
    const normalizedText = String(rawText || '').replace(/\r/g, '\n');
    const cleanText = normalizedText.replace(/[ \t]+/g, ' ');
    const accountId = String(accountInfo?.account_id || '');
    const accountName = String(accountInfo?.account_name || '');
    const accountType = String(accountInfo?.account_type || '');

    const isMirae = accountName.includes('미래') || /(?:D|0)\s*\+\s*2\s*추정\s*현금성\s*자산|미래에셋/i.test(cleanText);
    const isSamsungPension = accountId === 'SAMSUNG_PENSION'
        || (accountName.includes('삼성') && (accountName.includes('연금') || accountType === '연금저축'))
        || (/연금\s*저축|삼성\s*신종\s*종류형/i.test(cleanText) && !/CMA\s*MMW/i.test(cleanText));
    const isSamsungCma = !isSamsungPension && (
        accountName.includes('삼성')
        || accountName.toUpperCase().includes('CMA')
        || accountType === 'CMA'
        || /삼성증권|CMA|MMW|현금잔고/i.test(cleanText)
    );

    // 1. 미래에셋: D+2 추정현금성자산 최우선 추출
    if (isMirae) {
        const miraeVal = extractAmountByRegexList(cleanText, [
            /(?:D|0)\s*\+\s*2\s*추정\s*현금성\s*자산[\s:：\-]*([0-9][0-9.,]*)\s*(?:원|KRW|USD|\$)?/i,
            /추정\s*현금성\s*자산[\s:：\-]*([0-9][0-9.,]*)\s*(?:원|KRW|USD|\$)?/i
        ], isUsd, true);
        if (miraeVal !== null) {
            const res = { amount: miraeVal, sourceLabel: 'D+2 추정현금성자산' };
            console.log('[OCR] Extracted balance:', res);
            return res;
        }
    }

    // 2. 삼성증권 연금저축: 종합잔고(MMF 평가금액 + 현금잔고) 또는 예수금 탭(출금가능)
    if (isSamsungPension) {
        const mmfVal = extractSamsungPensionMmfAmount(normalizedText, cleanText, isUsd);
        const cashRowVal = extractSamsungPensionCashRowAmount(normalizedText, cleanText, isUsd);
        if (mmfVal !== null) {
            const totalAmount = mmfVal + (cashRowVal !== null ? cashRowVal : 0);
            const res = {
                amount: totalAmount,
                sourceLabel: cashRowVal !== null ? 'MMF 평가금액 + 현금잔고' : 'MMF 평가금액'
            };
            console.log('[OCR] Extracted balance:', res);
            return res;
        }

        const withdrawableVal = extractAmountByRegexList(cleanText, [
            /출금\s*가능(?:\s*금액)?(?:\s*\([^)]*\))?[\s:：\-]*([0-9][0-9.,]*)\s*(?:원|KRW|USD|\$)?/i
        ], isUsd, true);
        if (withdrawableVal !== null) {
            const res = { amount: withdrawableVal, sourceLabel: '출금가능' };
            console.log('[OCR] Extracted balance:', res);
            return res;
        }

        if (cashRowVal !== null) {
            const res = { amount: cashRowVal, sourceLabel: '현금잔고(예수금)' };
            console.log('[OCR] Extracted balance:', res);
            return res;
        }
    }

    // 3. 삼성증권 CMA: 'CMA MMW 개인' 행 평가금액 최우선 추출 후 기존 CMA 자산/평가금액 폴백
    if (isSamsungCma) {
        const mmwVal = extractSamsungCmaMmwAmount(normalizedText, cleanText, isUsd);
        if (mmwVal !== null) {
            const res = { amount: mmwVal, sourceLabel: 'CMA MMW 개인 평가금액' };
            console.log('[OCR] Extracted balance:', res);
            return res;
        }

        const cmaAssetVal = extractSamsungCmaAssetAmount(cleanText, isUsd);
        if (cmaAssetVal !== null) {
            const res = { amount: cmaAssetVal, sourceLabel: 'CMA 자산' };
            console.log('[OCR] Extracted balance:', res);
            return res;
        }

        const cmaEvalVal = extractAmountByRegexList(cleanText, [
            /CMA[^\n]{0,40}평가\s*금액[\s:：\-]*([0-9][0-9.,]*)\s*(?:원|KRW)?/i,
            /평가\s*금액[\s:：\-]*([0-9][0-9.,]*)\s*(?:원|KRW)?/i
        ], isUsd, true);
        if (cmaEvalVal !== null) {
            const res = { amount: cmaEvalVal, sourceLabel: 'CMA 평가금액' };
            console.log('[OCR] Extracted balance:', res);
            return res;
        }
    }

    // 3. 기타/폴백: 출금가능금액 또는 예수금
    const fallbackVal = extractAmountByRegexList(cleanText, [
        /출금\s*가능\s*금액[\s:：\-]*([0-9][0-9.,]*)\s*(?:원|KRW|USD|\$)?/i,
        /예수금(?:\s*\([^)]*\))?[\s:：\-]*([0-9][0-9.,]*)\s*(?:원|KRW|USD|\$)?/i
    ], isUsd, true);
    if (fallbackVal !== null) {
        const res = { amount: fallbackVal, sourceLabel: '예수금/출금가능금액' };
        console.log('[OCR] Extracted balance:', res);
        return res;
    }

    console.warn('[OCR] Failed to extract cash balance. Raw text:', rawText, 'Account:', accountInfo);
    return null;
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

    const tradeDate = extractOcrTradeDate(cleanText);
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
    if (/(?:^|[\s/])분배금(?=$|[\s/0-9])/i.test(cleanText)) tradeType = '분배금';
    else if (/(?:^|[\s/])배당금?(?=$|[\s/0-9])/i.test(cleanText)) tradeType = '배당금';
    else if (/분배금액/i.test(cleanText)) tradeType = '분배금';
    else if (/배당금액/i.test(cleanText)) tradeType = '배당금';
    else if (/매수/i.test(cleanText)) tradeType = '매수';
    else if (/매도/i.test(cleanText)) tradeType = '매도';
    else if (/출금/i.test(cleanText)) tradeType = '출금';
    else if (/입금/i.test(cleanText)) tradeType = '입금';
    else if (/이자|예수금\s*이용료/i.test(cleanText)) tradeType = '이자';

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
        if (!matched.ticker) matched = matchStockOptionFromText(cleanText, selectStock);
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
        cashBalance,
        isCashBalanceMode
    };
}

function extractOcrTradeDate(rawText) {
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

function extractTradeDetailsFromOcr(rawText, accountInfo, isUsd = false) {
    const normalizedText = String(rawText || '').replace(/\r/g, '\n');
    const cleanText = normalizedText.replace(/[ \t]+/g, ' ');
    const cashExtracted = rawText ? extractCashBalanceFromOcr(rawText, accountInfo, isUsd) : null;

    const tradeDate = extractOcrTradeDate(cleanText);
    const qty = extractAmountByRegexList(cleanText, [
        /(?:체결\s*수량|거래\s*수량|매매\s*수량|수량)[\s:：\-]*([0-9][0-9.,]*)/i
    ], true, true);
    const unitPrice = extractAmountByRegexList(cleanText, [
        /(?:체결\s*단가|거래\s*단가|매매\s*단가|단가)[\s:：\-]*([0-9][0-9.,]*)\s*(?:원|KRW|USD|\$)?/i
    ], isUsd, true);
    const settleAmount = extractAmountByRegexList(cleanText, [
        /(?:정산\s*금액|체결\s*금액|거래\s*금액|매매\s*금액|입금\s*금액|출금\s*금액|분배금|배당금)[\s:：\-]*([0-9][0-9.,]*)\s*(?:원|KRW|USD|\$)?/i
    ], isUsd, true);
    const tax = extractAmountByRegexList(cleanText, [
        /(?:세금\s*[/·]\s*수수료|제세금|세금|수수료)[\s:：\-]*([0-9][0-9.,]*)\s*(?:원|KRW|USD|\$)?/i
    ], isUsd, false);

    let tradeType = '';
    if (/분배금/i.test(cleanText)) tradeType = '분배금';
    else if (/배당금?/i.test(cleanText)) tradeType = '배당금';
    else if (/매수/i.test(cleanText)) tradeType = '매수';
    else if (/매도/i.test(cleanText)) tradeType = '매도';
    else if (/출금/i.test(cleanText)) tradeType = '출금';
    else if (/입금/i.test(cleanText)) tradeType = '입금';
    else if (/이자/i.test(cleanText)) tradeType = '이자';
    else if (qty !== null || unitPrice !== null) tradeType = '매수';
    else if (cashExtracted !== null) tradeType = '이자';

    let matchedTicker = '';
    let matchedStockName = '';
    if (tradeType === '이자') {
        matchedTicker = 'INTEREST';
        matchedStockName = '이자 (예수금 이용료)';
    } else if (tradeType === '입금' || tradeType === '출금') {
        matchedTicker = 'CASH';
        matchedStockName = isUsd ? '달러 현금' : '원화 현금';
    } else if (cleanText) {
        const lowerRaw = cleanText.toLowerCase();
        const candidates = [];
        const txStock = document.getElementById('txStock');
        if (txStock) {
            Array.from(txStock.options).forEach(opt => {
                if (!opt.value || opt.value === 'CASH' || opt.value === 'INTEREST') return;
                const namePart = opt.text.split('(')[0].replace('[신규]', '').trim();
                candidates.push({ ticker: opt.value, name: namePart });
            });
        }
        for (const item of candidates) {
            if ((item.ticker && lowerRaw.includes(item.ticker.toLowerCase())) ||
                (item.name && item.name.length >= 2 && lowerRaw.includes(item.name.toLowerCase()))) {
                matchedTicker = item.ticker;
                matchedStockName = item.name;
                break;
            }
        }
        if (!matchedStockName) {
            const nameMatch = normalizedText.match(/(?:종목명|종목)[\s:：\-]+([^\n\r]+)/i);
            if (nameMatch && nameMatch[1]) {
                matchedStockName = nameMatch[1].trim().slice(0, 40);
            }
        }
    }

    return {
        cashExtracted,
        tradeDate,
        tradeType,
        ticker: matchedTicker,
        stockName: matchedStockName,
        quantity: qty,
        unitPrice,
        settleAmount,
        tax
    };
}

function resolveOcrReviewStock(rawInput, tradeType, isUsd) {
    const val = String(rawInput || '').trim();
    if (tradeType === '이자' && (!val || val === 'INTEREST' || val.includes('이자'))) {
        return { ticker: 'INTEREST', stock_name: '이자 (예수금 이용료)' };
    }
    if ((tradeType === '입금' || tradeType === '출금') && (!val || val === 'CASH' || val.includes('현금'))) {
        return { ticker: 'CASH', stock_name: isUsd ? '달러 현금' : '원화 현금' };
    }
    if (!val) return { ticker: '', stock_name: '' };

    const txStock = document.getElementById('txStock');
    if (txStock) {
        const lowerVal = val.toLowerCase();
        for (const opt of Array.from(txStock.options)) {
            const optName = opt.text.split('(')[0].replace('[신규]', '').trim();
            if (opt.value.toLowerCase() === lowerVal ||
                optName.toLowerCase() === lowerVal ||
                opt.text.toLowerCase() === lowerVal ||
                lowerVal === `${optName.toLowerCase()} (${opt.value.toLowerCase()})`) {
                return { ticker: opt.value, stock_name: optName };
            }
        }
    }
    const parenMatch = val.match(/^(.+?)\s*\(([A-Za-z0-9._-]+)\)$/);
    if (parenMatch) {
        return { ticker: parenMatch[2].trim(), stock_name: parenMatch[1].trim() };
    }
    return { ticker: val, stock_name: val };
}

function updateOcrReviewAccountHint(accountId) {
    const hintEl = document.getElementById('ocrRevDbCashHint');
    if (!hintEl) return;
    const acc = (Array.isArray(cachedAccounts) ? cachedAccounts : []).find(a => a.account_id === accountId);
    const isUsd = (typeof getAccountCurrency === 'function')
        ? getAccountCurrency(accountId) === 'USD'
        : (acc?.currency === 'USD');
    const dbCash = roundCurrencyValue(acc?.cash_balance || 0, isUsd ? 'USD' : 'KRW');
    const unit = isUsd ? '$' : '원';
    const fmt = (v) => isUsd
        ? Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
        : Math.round(v).toLocaleString('ko-KR');
    hintEl.textContent = `현재 DB 예수금: ${fmt(dbCash)}${unit} (이자 입력 시 차액 자동 계산)`;
    return { acc, isUsd, dbCash };
}

async function populateFieldsFromOcr(rawText, ocrErrorMsg = '') {
    const reviewModal = document.getElementById('ocrReviewModal');
    const revAccount = document.getElementById('ocrRevAccount');
    const revCash = document.getElementById('ocrRevCashBalance');
    const revDate = document.getElementById('ocrRevDate');
    const revType = document.getElementById('ocrRevType');
    const revStock = document.getElementById('ocrRevStock');
    const revStockList = document.getElementById('ocrRevStockList');
    const revQty = document.getElementById('ocrRevQty');
    const revPrice = document.getElementById('ocrRevPrice');
    const revAmount = document.getElementById('ocrRevAmount');
    const revTax = document.getElementById('ocrRevTax');
    const revMemo = document.getElementById('ocrRevMemo');
    const revRaw = document.getElementById('ocrRevRawText');
    const revBanner = document.getElementById('ocrRevStatusBanner');
    const revError = document.getElementById('ocrRevError');
    const selectAcc = document.getElementById('txAccount');
    const txStock = document.getElementById('txStock');

    if (!reviewModal) return;

    const selectedAccountId = (selectAcc && selectAcc.value)
        ? selectAcc.value
        : ((currentAccount && currentAccount !== 'ALL')
            ? currentAccount
            : (cachedAccounts[0]?.account_id || ''));

    const accountInfo = selectedAccountId ? await fetchLatestAccountRecord(selectedAccountId) : null;
    if (accountInfo && Array.isArray(cachedAccounts)) {
        const idx = cachedAccounts.findIndex(a => a.account_id === selectedAccountId);
        if (idx >= 0) cachedAccounts[idx] = { ...cachedAccounts[idx], ...accountInfo };
    }

    const isUsd = (typeof getAccountCurrency === 'function')
        ? getAccountCurrency(selectedAccountId) === 'USD'
        : (accountInfo?.currency === 'USD');

    if (revAccount) {
        revAccount.innerHTML = '';
        (Array.isArray(cachedAccounts) ? cachedAccounts : []).forEach(acc => {
            const opt = document.createElement('option');
            opt.value = acc.account_id;
            opt.textContent = acc.account_name;
            if (acc.account_id === selectedAccountId) opt.selected = true;
            revAccount.appendChild(opt);
        });
        revAccount.disabled = Boolean(currentAccount && currentAccount !== 'ALL');
    }

    if (revStockList && txStock) {
        revStockList.innerHTML = '';
        Array.from(txStock.options).forEach(opt => {
            const dOpt = document.createElement('option');
            dOpt.value = (opt.value === 'CASH' || opt.value === 'INTEREST') ? opt.text : `${opt.text.split('(')[0].trim()} (${opt.value})`;
            revStockList.appendChild(dOpt);
        });
    }

    const extracted = extractTradeDetailsFromOcr(rawText, accountInfo, isUsd);
    const dbCashBalance = roundCurrencyValue(accountInfo?.cash_balance || 0, isUsd ? 'USD' : 'KRW');
    updateOcrReviewAccountHint(selectedAccountId);

    const extractedCash = extracted.cashExtracted
        ? roundCurrencyValue(extracted.cashExtracted.amount, isUsd ? 'USD' : 'KRW')
        : null;
    if (revCash) revCash.value = extractedCash !== null ? String(extractedCash) : '';

    const resolvedType = extracted.tradeType || '이자';
    if (revType) revType.value = resolvedType;
    if (revDate) revDate.value = extracted.tradeDate || getTodayKstDate();

    if (revStock) {
        if (extracted.ticker && extracted.stockName && !['INTEREST', 'CASH'].includes(extracted.ticker)) {
            revStock.value = `${extracted.stockName} (${extracted.ticker})`;
        } else {
            revStock.value = extracted.stockName || '';
        }
    }

    if (revQty) revQty.value = extracted.quantity !== null ? String(extracted.quantity) : '';
    if (revPrice) revPrice.value = extracted.unitPrice !== null ? String(extracted.unitPrice) : '';

    let defaultAmount = '';
    if (extracted.settleAmount !== null) {
        defaultAmount = String(roundCurrencyValue(extracted.settleAmount, isUsd ? 'USD' : 'KRW'));
    } else if (resolvedType === '이자' && extractedCash !== null) {
        defaultAmount = String(roundCurrencyValue(Math.abs(extractedCash - dbCashBalance), isUsd ? 'USD' : 'KRW'));
    } else if (extracted.quantity !== null && extracted.unitPrice !== null) {
        defaultAmount = String(roundCurrencyValue(extracted.quantity * extracted.unitPrice, isUsd ? 'USD' : 'KRW'));
    }
    if (revAmount) revAmount.value = defaultAmount;
    if (revTax) revTax.value = extracted.tax !== null ? String(extracted.tax) : '0';

    const accountName = (accountInfo?.account_name || '').trim();
    const isSamsungPensionAccount = selectedAccountId === 'SAMSUNG_PENSION'
        || (accountName.includes('삼성') && (accountName.includes('연금') || accountInfo?.account_type === '연금저축'));
    if (revMemo) {
        if (resolvedType === '이자') {
            revMemo.value = isSamsungPensionAccount
                ? '이자 삼성 연금저축'
                : (accountName ? `${accountName} 이자` : '이자');
        } else {
            revMemo.value = '';
        }
    }

    if (revRaw) revRaw.textContent = rawText ? rawText.trim() : '(인식된 텍스트 없음)';
    if (revError) {
        revError.textContent = '';
        revError.classList.add('hidden');
    }

    if (revBanner) {
        const hasMissing = ocrErrorMsg || (!extracted.cashExtracted && extracted.settleAmount === null);
        if (ocrErrorMsg) {
            revBanner.className = 'rounded-lg px-3 py-2 text-[11px] font-medium bg-amber-50 text-amber-800 border border-amber-200';
            revBanner.textContent = `${ocrErrorMsg} 아래 입력란에서 값을 직접 입력한 뒤 저장해 주세요.`;
        } else if (hasMissing) {
            revBanner.className = 'rounded-lg px-3 py-2 text-[11px] font-medium bg-amber-50 text-amber-800 border border-amber-200';
            revBanner.textContent = '일부 필수 항목이 인식되지 않았습니다. 비어 있거나 잘못된 값을 수정 후 저장하세요.';
        } else {
            revBanner.className = 'rounded-lg px-3 py-2 text-[11px] font-medium bg-emerald-50 text-emerald-800 border border-emerald-200';
            const src = extracted.cashExtracted?.sourceLabel ? ` (${extracted.cashExtracted.sourceLabel})` : '';
            revBanner.textContent = `인식 완료${src}. 값을 확인·수정하고 저장하기를 누르세요.`;
        }
    }

    reviewModal.classList.remove('hidden');
}

function setupOcrReviewModal() {
    const modal = document.getElementById('ocrReviewModal');
    const form = document.getElementById('ocrReviewForm');
    const btnClose = document.getElementById('btnCloseOcrReview');
    const btnCancel = document.getElementById('btnCancelOcrReview');
    const btnSave = document.getElementById('btnSaveOcrReview');
    const revAccount = document.getElementById('ocrRevAccount');
    const revCash = document.getElementById('ocrRevCashBalance');
    const revDate = document.getElementById('ocrRevDate');
    const revType = document.getElementById('ocrRevType');
    const revStock = document.getElementById('ocrRevStock');
    const revQty = document.getElementById('ocrRevQty');
    const revPrice = document.getElementById('ocrRevPrice');
    const revAmount = document.getElementById('ocrRevAmount');
    const revTax = document.getElementById('ocrRevTax');
    const revMemo = document.getElementById('ocrRevMemo');
    const revError = document.getElementById('ocrRevError');

    if (!modal || !form) return;

    const closeReviewModal = () => {
        modal.classList.add('hidden');
        if (revAccount) revAccount.disabled = false;
    };
    if (btnClose) btnClose.addEventListener('click', closeReviewModal);
    if (btnCancel) btnCancel.addEventListener('click', closeReviewModal);

    const recalcFromCashOrQty = () => {
        const accId = revAccount ? revAccount.value : '';
        const info = updateOcrReviewAccountHint(accId);
        const isUsd = info ? info.isUsd : false;
        const dbCash = info ? info.dbCash : 0;
        const tType = revType ? revType.value : '이자';

        if (tType === '이자' && revCash && revAmount) {
            const c = parseFlexibleNumericText(revCash.value);
            if (c !== null) {
                revAmount.value = String(roundCurrencyValue(Math.abs(c - dbCash), isUsd ? 'USD' : 'KRW'));
            }
        } else if (['매수', '매도'].includes(tType) && revQty && revPrice && revAmount) {
            const q = parseFlexibleNumericText(revQty.value);
            const p = parseFlexibleNumericText(revPrice.value);
            if (q !== null && q > 0 && p !== null && p > 0) {
                revAmount.value = String(roundCurrencyValue(q * p, isUsd ? 'USD' : 'KRW'));
            }
        }
    };

    if (revAccount) revAccount.addEventListener('change', recalcFromCashOrQty);
    if (revCash) revCash.addEventListener('input', recalcFromCashOrQty);
    if (revQty) revQty.addEventListener('input', recalcFromCashOrQty);
    if (revPrice) revPrice.addEventListener('input', recalcFromCashOrQty);

    if (revType) {
        revType.addEventListener('change', () => {
            const accId = revAccount ? revAccount.value : '';
            const isUsd = (typeof getAccountCurrency === 'function') ? getAccountCurrency(accId) === 'USD' : false;
            if (revType.value === '이자' && revStock) {
                revStock.value = '이자 (예수금 이용료)';
            } else if ((revType.value === '입금' || revType.value === '출금') && revStock) {
                revStock.value = isUsd ? '달러 현금' : '원화 현금';
            }
            recalcFromCashOrQty();
        });
    }

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (revError) {
            revError.textContent = '';
            revError.classList.add('hidden');
        }

        const showErr = (msg) => {
            if (revError) {
                revError.textContent = msg;
                revError.classList.remove('hidden');
            }
        };

        const accountId = revAccount ? revAccount.value : '';
        const tradeDate = revDate ? revDate.value.trim() : '';
        const tradeType = revType ? revType.value : '';
        const isUsd = (typeof getAccountCurrency === 'function') ? getAccountCurrency(accountId) === 'USD' : false;

        if (!accountId) return showErr('대상 계좌를 선택해 주세요.');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(tradeDate)) return showErr('거래일자를 YYYY-MM-DD 형식으로 입력해 주세요.');
        if (!tradeType) return showErr('거래종류를 선택해 주세요.');

        const resolvedStock = resolveOcrReviewStock(revStock ? revStock.value : '', tradeType, isUsd);
        if (!resolvedStock.ticker) return showErr('종목명(또는 티커)을 입력해 주세요.');

        const settleAmount = parseFlexibleNumericText(revAmount ? revAmount.value : '');
        if (settleAmount === null || settleAmount < 0) return showErr('거래/정산금액을 올바르게 입력해 주세요.');

        const qty = parseFlexibleNumericText(revQty ? revQty.value : '');
        const unitPrice = parseFlexibleNumericText(revPrice ? revPrice.value : '');
        const tax = parseFlexibleNumericText(revTax ? revTax.value : '');

        if (['매수', '매도'].includes(tradeType) && (qty === null || qty <= 0)) {
            return showErr('매수/매도 거래는 수량을 0보다 크게 입력해 주세요.');
        }

        const payload = {
            trade_date: tradeDate,
            account_id: accountId,
            trade_type: tradeType,
            ticker: resolvedStock.ticker,
            stock_name: resolvedStock.stock_name,
            quantity: qty !== null ? Number(qty.toFixed(6)) : 0,
            unit_price: unitPrice !== null ? unitPrice : 0,
            settle_amount: settleAmount,
            tax: tax !== null ? tax : 0,
            memo: revMemo ? revMemo.value.trim() : ''
        };

        if (btnSave) {
            btnSave.disabled = true;
            btnSave.textContent = '저장 중...';
        }

        try {
            await submitTradeRecord(payload, false);
            closeReviewModal();
            const txModal = document.getElementById('txModal');
            if (txModal) txModal.classList.add('hidden');
            const selectAcc = document.getElementById('txAccount');
            if (selectAcc) selectAcc.disabled = false;
            await fetchD1Portfolio();
        } catch (err) {
            showErr('저장 실패: ' + err.message);
        } finally {
            if (btnSave) {
                btnSave.disabled = false;
                btnSave.textContent = '저장하기';
            }
        }
    });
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
    setupOcrEngine();
    setupOcrReviewModal();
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