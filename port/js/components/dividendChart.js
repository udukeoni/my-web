// port/js/components/dividendChart.js

const TREND_CHART_CONFIGS = {
    dividend: {
        containerId: 'dividendTrendSection',
        chartElId: 'dividendTrendChart',
        btnPrevId: 'btnPrevDividendYear',
        btnNextId: 'btnNextDividendYear',
        btnToggleId: 'btnToggleDividendChart',
        alertBoxId: 'dividendYearAlert',
        alertTextId: 'dividendYearAlertText',
        title: '분배금 추이',
        filterFn: (item) => item.trade_type === '분배금' || item.trade_type === '배당금',
        emptyText: '기록된 분배/배당금 내역이 없습니다.',
        noYearDataText: (year) => `${year}년에는 분배금 데이터가 없어 이동할 수 없습니다.`,
        seriesName: (year) => `${year}년 실제 수령`,
        expectedSeriesName: (year) => `${year}년 예상 분배금`,
        badgeClass: 'bg-emerald-50 text-emerald-600',
        avgClass: 'text-emerald-600',
        barColor: '#10b981',
        expectedBarColor: '#a7f3d0'
    },
    interest: {
        containerId: 'interestTrendSection',
        chartElId: 'interestTrendChart',
        btnPrevId: 'btnPrevInterestYear',
        btnNextId: 'btnNextInterestYear',
        btnToggleId: 'btnToggleInterestChart',
        alertBoxId: 'interestYearAlert',
        alertTextId: 'interestYearAlertText',
        title: '이자 추이',
        filterFn: (item) => item.trade_type === '이자',
        emptyText: '기록된 이자 내역이 없습니다.',
        noYearDataText: (year) => `${year}년에는 이자 데이터가 없어 이동할 수 없습니다.`,
        seriesName: (year) => `${year}년 월별 이자`,
        badgeClass: 'bg-amber-50 text-amber-600',
        avgClass: 'text-amber-600',
        barColor: '#f59e0b'
    }
};

const trendChartStates = {
    dividend: { chartInstance: null, selectedYear: null, isCollapsed: false, warningTimer: null, cachedLogs: [] },
    interest: { chartInstance: null, selectedYear: null, isCollapsed: false, warningTimer: null, cachedLogs: [] }
};

const dividendApiCache = {
    byTicker: {},
    fetchedTickers: new Set(),
    inflightTickers: new Set()
};

function getKstNowParts() {
    const kst = new Date(Date.now() + 9 * 60 * 60 * 1000);
    return {
        year: kst.getUTCFullYear(),
        month: kst.getUTCMonth() + 1
    };
}

function getKstCurrentYear() {
    return getKstNowParts().year;
}

function getAvailableTrendYears(logs) {
    const yearSet = new Set();
    (logs || []).forEach((item) => {
        const dateStr = (item.trade_date || '').trim();
        if (dateStr.length >= 4) {
            const y = Number(dateStr.slice(0, 4));
            if (!isNaN(y) && y > 1900) {
                yearSet.add(y);
            }
        }
    });
    return Array.from(yearSet).sort((a, b) => a - b);
}

function getScopedHoldingsForDividend() {
    const rawHoldings = (typeof cachedPortfolioData !== 'undefined' && cachedPortfolioData && Array.isArray(cachedPortfolioData.holdings))
        ? cachedPortfolioData.holdings
        : (typeof cachedHoldings !== 'undefined' && Array.isArray(cachedHoldings) ? cachedHoldings : []);

    const accId = (typeof currentAccount !== 'undefined') ? currentAccount : 'ALL';
    return rawHoldings.filter((h) => {
        if (!h || !h.ticker) return false;
        const ticker = String(h.ticker).trim().toUpperCase();
        if (!ticker || ticker === 'CASH' || ticker === 'INTEREST') return false;
        if (Number(h.quantity || 0) <= 0) return false;
        if (accId !== 'ALL' && h.account_id !== accId) return false;
        return true;
    });
}

function getAccountTypeById(accountId) {
    const list = (typeof cachedAccounts !== 'undefined' && Array.isArray(cachedAccounts)) ? cachedAccounts : [];
    const found = list.find(a => a.account_id === accountId);
    const raw = found ? String(found.account_type || '').trim() : '';
    if (typeof normalizeLegacyAccountType === 'function') {
        return normalizeLegacyAccountType(raw);
    }
    if (raw === '일반위탁') return '일반계좌';
    if (raw === 'ISA(절세)') return 'ISA';
    if (raw === '해외주식계좌') return '해외주식';
    return raw;
}

function getDividendTaxRate(accountType, market) {
    if (accountType === 'ISA' || accountType === '연금저축' || accountType === 'IRP') {
        return 0; // 비과세 또는 과세이연 계좌
    }
    if (market === 'US' || accountType === '해외주식') {
        return 0.15; // 해외주식 배당소득세 15%
    }
    return 0.154; // 국내 일반/CMA 배당소득세 15.4%
}

function convertDividendToViewCurrency(amount, divCurrency, viewCurrency) {
    const val = Number(amount || 0);
    if (!Number.isFinite(val) || val <= 0 || divCurrency === viewCurrency) return val;
    const fx = (typeof getActiveUsdKrwRate === 'function' && getActiveUsdKrwRate() > 0)
        ? Number(getActiveUsdKrwRate())
        : 1350;
    if (divCurrency === 'USD' && viewCurrency === 'KRW') return val * fx;
    if (divCurrency === 'KRW' && viewCurrency === 'USD') return val / fx;
    return val;
}

async function ensureDividendHistoryLoaded(holdings) {
    const uniqueTickers = [];
    const seen = new Set();
    for (const h of holdings) {
        const t = String(h.ticker || '').trim().toUpperCase();
        if (!t || seen.has(t)) continue;
        seen.add(t);
        if (!dividendApiCache.fetchedTickers.has(t) && !dividendApiCache.inflightTickers.has(t)) {
            uniqueTickers.push(t);
        }
    }
    if (uniqueTickers.length === 0) return;

    uniqueTickers.forEach(t => dividendApiCache.inflightTickers.add(t));
    try {
        const res = await fetch(`/api/dividends?tickers=${encodeURIComponent(uniqueTickers.join(','))}`);
        if (!res.ok) return;
        const data = await res.json();
        if (!data || !data.success || !data.summary) return;

        Object.entries(data.summary).forEach(([ticker, sum]) => {
            dividendApiCache.byTicker[ticker] = sum;
            dividendApiCache.fetchedTickers.add(ticker);
        });
        uniqueTickers.forEach(t => dividendApiCache.fetchedTickers.add(t));

        // 분배금 탭이 열려 있으면 최신 예상치로 즉시 재렌더링
        const box = document.getElementById(TREND_CHART_CONFIGS.dividend.containerId);
        if (box && !box.classList.contains('hidden')) {
            renderTrendCard('dividend', trendChartStates.dividend.cachedLogs);
        }
    } catch (err) {
        console.warn('[dividendChart] 배당 이력 조회 실패:', err.message);
    } finally {
        uniqueTickers.forEach(t => dividendApiCache.inflightTickers.delete(t));
    }
}

function aggregateYearMonthlyTrend(logs, targetYear, kind = 'dividend') {
    const monthlySeries = new Array(12).fill(0);
    const expectedSeries = new Array(12).fill(0);
    const categories = Array.from({ length: 12 }, (_, idx) => `${idx + 1}월`);
    const prefix = `${targetYear}-`;

    let activeMonths = 0;
    const monthHasData = new Array(12).fill(false);
    const actualKeysByMonth = Array.from({ length: 12 }, () => new Set());

    (logs || []).forEach((item) => {
        const dateStr = (item.trade_date || '').trim();
        if (!dateStr.startsWith(prefix) || dateStr.length < 7) return;

        const monthNum = Number(dateStr.slice(5, 7));
        if (monthNum >= 1 && monthNum <= 12) {
            const amount = Number(item.settle_amount || 0);
            monthlySeries[monthNum - 1] += amount;
            monthHasData[monthNum - 1] = true;

            const ticker = String(item.ticker || '').trim().toUpperCase();
            if (ticker && ticker !== 'CASH' && ticker !== 'INTEREST') {
                actualKeysByMonth[monthNum - 1].add(ticker);
                if (item.account_id) {
                    actualKeysByMonth[monthNum - 1].add(`${item.account_id}:${ticker}`);
                }
            }
        }
    });

    const cur = (typeof getAccountCurrency === 'function') ? getAccountCurrency() : 'KRW';
    const roundVal = (v) => cur === 'USD' ? Number(Number(v || 0).toFixed(2)) : Math.round(Number(v || 0));

    // 분배금 추이: 과거 배당 이력 + 현재 보유 수량 기반 예상 분배금 산출 (현재 연도 당월 이후 및 미래 연도)
    if (kind === 'dividend') {
        const nowParts = getKstNowParts();
        if (targetYear >= nowParts.year) {
            const startMonth = targetYear === nowParts.year ? nowParts.month : 1;
            const holdings = getScopedHoldingsForDividend();

            for (const h of holdings) {
                const ticker = String(h.ticker).trim().toUpperCase();
                const divSum = dividendApiCache.byTicker[ticker];
                if (!divSum || !divSum.byMonth) continue;

                const qty = Number(h.quantity || 0);
                if (!(qty > 0)) continue;

                const accType = getAccountTypeById(h.account_id);
                const taxRate = getDividendTaxRate(accType, divSum.market);
                const divCur = divSum.currency || (divSum.market === 'US' ? 'USD' : 'KRW');

                for (let m = startMonth; m <= 12; m++) {
                    const mInfo = divSum.byMonth[m];
                    if (!mInfo) continue;

                    // 해당 월·종목(또는 계좌:종목)에 실제 배당/분배금 내역이 이미 존재하면 예상치 제외 (중복 합산 방지)
                    const actualSet = actualKeysByMonth[m - 1];
                    if (actualSet.has(`${h.account_id}:${ticker}`) || actualSet.has(ticker)) {
                        continue;
                    }

                    const dps = Number(mInfo.latestDps || mInfo.avgDps || 0);
                    if (!(dps > 0)) continue;

                    const grossNative = dps * qty;
                    const netNative = grossNative * (1 - taxRate);
                    const netView = convertDividendToViewCurrency(netNative, divCur, cur);
                    expectedSeries[m - 1] += netView;
                }
            }
        }
    }

    let expectedActiveMonths = 0;
    for (let i = 0; i < 12; i++) {
        monthlySeries[i] = roundVal(monthlySeries[i]);
        expectedSeries[i] = roundVal(expectedSeries[i]);
        if (monthHasData[i]) activeMonths++;
        if (monthHasData[i] || expectedSeries[i] > 0) expectedActiveMonths++;
    }

    const totalAmount = roundVal(monthlySeries.reduce((acc, v) => acc + v, 0));
    const expectedTotal = roundVal(expectedSeries.reduce((acc, v) => acc + v, 0));
    const combinedTotal = roundVal(totalAmount + expectedTotal);

    const currentKstYear = getKstCurrentYear();
    const nowKst = new Date(Date.now() + 9 * 60 * 60 * 1000);
    const elapsedMonths = targetYear === currentKstYear ? (nowKst.getUTCMonth() + 1) : 12;
    const divisor = expectedTotal > 0
        ? Math.max(elapsedMonths, expectedActiveMonths, 12)
        : (activeMonths > 0 ? Math.max(elapsedMonths, activeMonths) : 12);
    const avgMonthlyAmount = roundVal(combinedTotal / divisor);

    return {
        categories,
        monthlySeries,
        expectedSeries,
        totalAmount,
        expectedTotal,
        combinedTotal,
        avgMonthlyAmount
    };
}

function renderTrendCard(kind, logs) {
    const cfg = TREND_CHART_CONFIGS[kind];
    const state = trendChartStates[kind];
    if (!cfg || !state) return;

    const container = document.getElementById(cfg.containerId);
    if (!container) return;

    state.cachedLogs = (logs || []).filter(cfg.filterFn);

    if (kind === 'dividend') {
        const scopedHoldings = getScopedHoldingsForDividend();
        ensureDividendHistoryLoaded(scopedHoldings);
    }

    const availableYears = getAvailableTrendYears(state.cachedLogs);
    const currentKstYear = getKstCurrentYear();

    if (availableYears.length > 0) {
        if (!state.selectedYear || !availableYears.includes(state.selectedYear)) {
            state.selectedYear = availableYears[availableYears.length - 1];
        }
    } else {
        state.selectedYear = currentKstYear;
    }

    const hasPrevYear = availableYears.includes(state.selectedYear - 1);
    const hasNextYear = availableYears.includes(state.selectedYear + 1);

    const {
        categories,
        monthlySeries,
        expectedSeries,
        totalAmount,
        expectedTotal,
        combinedTotal,
        avgMonthlyAmount
    } = aggregateYearMonthlyTrend(state.cachedLogs, state.selectedYear, kind);

    const cur = (typeof getAccountCurrency === 'function') ? getAccountCurrency() : 'KRW';
    const fmt = (v) => (typeof formatMoney === 'function') ? formatMoney(v, cur) : ('₩' + Number(v || 0).toLocaleString());
    const hasExpected = kind === 'dividend' && expectedTotal > 0;
    const hasAnyData = availableYears.length > 0 || hasExpected;

    if (state.isCollapsed) {
        if (state.chartInstance) {
            state.chartInstance.destroy();
            state.chartInstance = null;
        }

        container.innerHTML = `
            <div class="bg-white px-5 py-3.5 rounded-xl shadow-sm border border-slate-100">
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <div class="flex items-center gap-2">
                            <span class="font-bold text-slate-800 text-sm sm:text-base">${cfg.title}</span>
                            <span class="text-[11px] font-semibold px-2 py-0.5 rounded-full ${cfg.badgeClass}">${state.selectedYear}년</span>
                        </div>
                        <div class="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-500">
                            <span>연간 누적 <strong class="text-slate-900 font-extrabold">${fmt(totalAmount)}</strong></span>
                            ${hasExpected ? `<span>예상 잔여 <strong class="text-emerald-500 font-bold">+${fmt(expectedTotal)}</strong></span>` : ''}
                            <span>월 평균 <strong class="${cfg.avgClass} font-bold">${fmt(avgMonthlyAmount)}</strong></span>
                        </div>
                    </div>
                    <button id="${cfg.btnToggleId}" type="button" class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-600 text-xs font-semibold transition">
                        <i class="fa-solid fa-chevron-down text-[10px]"></i> 펼치기
                    </button>
                </div>
            </div>
        `;

        setupTrendCollapseToggle(kind);
        return;
    }

    container.innerHTML = `
        <div class="bg-white p-5 rounded-xl shadow-sm border border-slate-100">
            <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3">
                <div>
                    <div class="flex items-center gap-2">
                        <span class="font-bold text-slate-800 text-sm sm:text-base">${cfg.title}</span>
                        <span class="text-[11px] font-semibold px-2 py-0.5 rounded-full ${cfg.badgeClass}">월별 합계</span>
                    </div>
                    <div class="flex flex-wrap items-center gap-x-4 gap-y-1 mt-1.5 text-xs text-slate-500">
                        <span>${state.selectedYear}년 누적 <strong class="text-slate-900 font-extrabold text-sm">${fmt(totalAmount)}</strong></span>
                        ${hasExpected ? `<span>예상 잔여 <strong class="text-emerald-500 font-bold">+${fmt(expectedTotal)}</strong> <span class="text-slate-400">(연간 ${fmt(combinedTotal)})</span></span>` : ''}
                        <span>월 평균 <strong class="${cfg.avgClass} font-bold">${fmt(avgMonthlyAmount)}</strong></span>
                    </div>
                </div>
                <div class="flex items-center gap-2 self-start sm:self-auto">
                    <div class="inline-flex items-center bg-slate-100 p-1 rounded-lg text-xs font-bold text-slate-700 select-none">
                        <button id="${cfg.btnPrevId}" type="button" title="이전 연도" class="px-2 py-1 rounded transition ${hasPrevYear ? 'hover:bg-white hover:text-slate-900 text-slate-600' : 'text-slate-300 cursor-not-allowed'}">
                            <i class="fa-solid fa-chevron-left text-[10px]"></i>
                        </button>
                        <span class="px-2.5 py-0.5 font-mono text-slate-800">${state.selectedYear}</span>
                        <button id="${cfg.btnNextId}" type="button" title="다음 연도" class="px-2 py-1 rounded transition ${hasNextYear ? 'hover:bg-white hover:text-slate-900 text-slate-600' : 'text-slate-300 cursor-not-allowed'}">
                            <i class="fa-solid fa-chevron-right text-[10px]"></i>
                        </button>
                    </div>
                    <button id="${cfg.btnToggleId}" type="button" class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-600 text-xs font-semibold transition">
                        <i class="fa-solid fa-chevron-up text-[10px]"></i> 축소
                    </button>
                </div>
            </div>
            <div id="${cfg.alertBoxId}" class="hidden mb-2.5 px-3 py-2 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-xs font-medium flex items-center gap-2">
                <i class="fa-solid fa-circle-exclamation text-amber-500"></i>
                <span id="${cfg.alertTextId}"></span>
            </div>
            <div id="${cfg.chartElId}" class="w-full h-[190px]"></div>
        </div>
    `;

    renderTrendApexChart(kind, categories, monthlySeries, expectedSeries, hasAnyData);
    setupTrendYearNavigation(kind, availableYears);
    setupTrendCollapseToggle(kind);
}

function showTrendYearWarning(kind, message) {
    const cfg = TREND_CHART_CONFIGS[kind];
    const state = trendChartStates[kind];
    if (!cfg || !state) return;

    const alertBox = document.getElementById(cfg.alertBoxId);
    const alertText = document.getElementById(cfg.alertTextId);
    if (!alertBox || !alertText) return;

    alertText.textContent = message;
    alertBox.classList.remove('hidden');

    if (state.warningTimer) {
        clearTimeout(state.warningTimer);
    }
    state.warningTimer = setTimeout(() => {
        const box = document.getElementById(cfg.alertBoxId);
        if (box) box.classList.add('hidden');
    }, 2600);
}

function setupTrendYearNavigation(kind, availableYears) {
    const cfg = TREND_CHART_CONFIGS[kind];
    const state = trendChartStates[kind];
    if (!cfg || !state) return;

    const btnPrev = document.getElementById(cfg.btnPrevId);
    const btnNext = document.getElementById(cfg.btnNextId);

    if (btnPrev) {
        btnPrev.addEventListener('click', () => {
            const targetYear = state.selectedYear - 1;
            if (!availableYears.includes(targetYear)) {
                showTrendYearWarning(kind, cfg.noYearDataText(targetYear));
                return;
            }
            state.selectedYear = targetYear;
            renderTrendCard(kind, state.cachedLogs);
        });
    }

    if (btnNext) {
        btnNext.addEventListener('click', () => {
            const targetYear = state.selectedYear + 1;
            if (!availableYears.includes(targetYear)) {
                showTrendYearWarning(kind, cfg.noYearDataText(targetYear));
                return;
            }
            state.selectedYear = targetYear;
            renderTrendCard(kind, state.cachedLogs);
        });
    }
}

function setupTrendCollapseToggle(kind) {
    const cfg = TREND_CHART_CONFIGS[kind];
    const state = trendChartStates[kind];
    if (!cfg || !state) return;

    const btnToggle = document.getElementById(cfg.btnToggleId);
    if (!btnToggle) return;

    btnToggle.addEventListener('click', () => {
        state.isCollapsed = !state.isCollapsed;
        renderTrendCard(kind, state.cachedLogs);
    });
}

function renderTrendApexChart(kind, categories, monthlySeries, expectedSeries, hasAnyData) {
    const cfg = TREND_CHART_CONFIGS[kind];
    const state = trendChartStates[kind];
    if (!cfg || !state) return;

    const chartEl = document.getElementById(cfg.chartElId);
    if (!chartEl || typeof ApexCharts === 'undefined') return;

    if (state.chartInstance) {
        state.chartInstance.destroy();
        state.chartInstance = null;
    }

    if (!hasAnyData) {
        chartEl.innerHTML = `<div class="h-[190px] flex items-center justify-center text-slate-400 text-xs bg-slate-50 rounded-lg border border-dashed border-slate-200">${cfg.emptyText}</div>`;
        return;
    }

    const cur = (typeof getAccountCurrency === 'function') ? getAccountCurrency() : 'KRW';
    const fx = (typeof getActiveUsdKrwRate === 'function') ? Number(getActiveUsdKrwRate() || 0) : 0;
    const mode = (typeof getUsdDisplayMode === 'function') ? getUsdDisplayMode() : 'USD';
    const showKrwOnUsd = cur === 'USD' && mode === 'KRW' && fx > 0;

    const yAxisFormatter = (val) => {
        if (cur === 'USD' && !showKrwOnUsd) {
            if (val >= 1000000) return '$' + (val / 1000000).toFixed(1) + 'M';
            if (val >= 1000) return '$' + (val / 1000).toFixed(1) + 'K';
            return '$' + Number(val).toLocaleString('en-US', { maximumFractionDigits: 2 });
        }
        const effectiveVal = showKrwOnUsd ? (val * fx) : val;
        if (effectiveVal >= 100000000) {
            return (effectiveVal / 100000000).toFixed(1) + '억';
        } else if (effectiveVal >= 10000) {
            return Math.round(effectiveVal / 10000) + '만';
        }
        return Math.round(Number(effectiveVal)).toLocaleString();
    };

    const hasExpectedSeries = kind === 'dividend' && Array.isArray(expectedSeries) && expectedSeries.some(v => v > 0);
    const series = hasExpectedSeries
        ? [
            { name: '실제 수령', data: monthlySeries },
            { name: '예상 분배금', data: expectedSeries }
        ]
        : [
            { name: cfg.seriesName(state.selectedYear), data: monthlySeries }
        ];
    const colors = hasExpectedSeries
        ? [cfg.barColor, cfg.expectedBarColor]
        : [cfg.barColor];

    const options = {
        series,
        chart: {
            type: 'bar',
            height: 190,
            stacked: hasExpectedSeries,
            toolbar: { show: false },
            zoom: { enabled: false },
            fontFamily: 'Pretendard, sans-serif'
        },
        colors,
        plotOptions: {
            bar: {
                borderRadius: hasExpectedSeries ? 4 : 6,
                columnWidth: '48%'
            }
        },
        dataLabels: {
            enabled: false
        },
        grid: {
            borderColor: '#f1f5f9',
            strokeDashArray: 3,
            xaxis: { lines: { show: false } },
            yaxis: { lines: { show: true } },
            padding: { top: 4, right: 8, bottom: 0, left: 8 }
        },
        xaxis: {
            categories: categories,
            labels: {
                style: { colors: '#94a3b8', fontSize: '11px' }
            },
            axisBorder: { show: false },
            axisTicks: { show: false }
        },
        yaxis: {
            labels: {
                formatter: yAxisFormatter,
                style: { colors: '#94a3b8', fontSize: '10px' }
            }
        },
        legend: {
            show: hasExpectedSeries,
            position: 'top',
            horizontalAlign: 'right',
            fontSize: '11px',
            markers: { radius: 3 }
        },
        tooltip: {
            theme: 'dark',
            shared: hasExpectedSeries,
            intersect: false,
            y: {
                formatter: (val) => (typeof formatMoney === 'function') ? formatMoney(val, cur) : ('₩' + Number(val || 0).toLocaleString())
            }
        }
    };

    chartEl.innerHTML = '';
    state.chartInstance = new ApexCharts(chartEl, options);
    state.chartInstance.render();
}

function renderDividendTrendCard(logs) {
    renderTrendCard('dividend', logs);
}

function renderInterestTrendCard(logs) {
    renderTrendCard('interest', logs);
}
