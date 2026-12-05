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
        seriesName: (year) => `${year}년 월별 수령액`,
        badgeClass: 'bg-emerald-50 text-emerald-600',
        avgClass: 'text-emerald-600',
        barColor: '#10b981'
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

function getKstCurrentYear() {
    const now = new Date();
    const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
    return kst.getUTCFullYear();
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

function aggregateYearMonthlyTrend(logs, targetYear) {
    const monthlySeries = new Array(12).fill(0);
    const categories = Array.from({ length: 12 }, (_, idx) => `${idx + 1}월`);
    const prefix = `${targetYear}-`;

    let activeMonths = 0;
    const monthHasData = new Array(12).fill(false);

    (logs || []).forEach((item) => {
        const dateStr = (item.trade_date || '').trim();
        if (!dateStr.startsWith(prefix) || dateStr.length < 7) return;

        const monthNum = Number(dateStr.slice(5, 7));
        if (monthNum >= 1 && monthNum <= 12) {
            const amount = Number(item.settle_amount || 0);
            monthlySeries[monthNum - 1] += amount;
            monthHasData[monthNum - 1] = true;
        }
    });

    const cur = (typeof getAccountCurrency === 'function') ? getAccountCurrency() : 'KRW';
    const roundVal = (v) => cur === 'USD' ? Number(Number(v || 0).toFixed(2)) : Math.round(Number(v || 0));

    for (let i = 0; i < 12; i++) {
        monthlySeries[i] = roundVal(monthlySeries[i]);
        if (monthHasData[i]) activeMonths++;
    }

    const totalAmount = roundVal(monthlySeries.reduce((acc, v) => acc + v, 0));
    const currentKstYear = getKstCurrentYear();
    const nowKst = new Date(Date.now() + 9 * 60 * 60 * 1000);
    const elapsedMonths = targetYear === currentKstYear ? (nowKst.getUTCMonth() + 1) : 12;
    const divisor = activeMonths > 0 ? Math.max(elapsedMonths, activeMonths) : 12;
    const avgMonthlyAmount = roundVal(totalAmount / divisor);

    return { categories, monthlySeries, totalAmount, avgMonthlyAmount };
}

function renderTrendCard(kind, logs) {
    const cfg = TREND_CHART_CONFIGS[kind];
    const state = trendChartStates[kind];
    if (!cfg || !state) return;

    const container = document.getElementById(cfg.containerId);
    if (!container) return;

    state.cachedLogs = (logs || []).filter(cfg.filterFn);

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

    const { categories, monthlySeries, totalAmount, avgMonthlyAmount } =
        aggregateYearMonthlyTrend(state.cachedLogs, state.selectedYear);

    const cur = (typeof getAccountCurrency === 'function') ? getAccountCurrency() : 'KRW';
    const fmt = (v) => (typeof formatMoney === 'function') ? formatMoney(v, cur) : ('₩' + Number(v || 0).toLocaleString());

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

    renderTrendApexChart(kind, categories, monthlySeries, availableYears.length > 0);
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

function renderTrendApexChart(kind, categories, monthlySeries, hasAnyData) {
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

    const options = {
        series: [
            { name: cfg.seriesName(state.selectedYear), data: monthlySeries }
        ],
        chart: {
            type: 'bar',
            height: 190,
            toolbar: { show: false },
            zoom: { enabled: false },
            fontFamily: 'Pretendard, sans-serif'
        },
        colors: [cfg.barColor],
        plotOptions: {
            bar: {
                borderRadius: 6,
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
        legend: { show: false },
        tooltip: {
            theme: 'dark',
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
