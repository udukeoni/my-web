// port/js/components/dividendChart.js

let dividendTrendChartInstance = null;
let selectedDividendYear = null;
let isDividendChartCollapsed = false;
let dividendYearWarningTimer = null;
let cachedDividendLogs = [];

function getKstCurrentYear() {
    const now = new Date();
    const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
    return kst.getUTCFullYear();
}

function getAvailableDividendYears(logs) {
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

function aggregateYearMonthlyDividends(logs, targetYear) {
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

function renderDividendTrendCard(logs) {
    const container = document.getElementById('dividendTrendSection');
    if (!container) return;

    cachedDividendLogs = (logs || []).filter(
        (item) => item.trade_type === '분배금' || item.trade_type === '배당금'
    );

    const availableYears = getAvailableDividendYears(cachedDividendLogs);
    const currentKstYear = getKstCurrentYear();

    if (availableYears.length > 0) {
        if (!selectedDividendYear || !availableYears.includes(selectedDividendYear)) {
            selectedDividendYear = availableYears[availableYears.length - 1];
        }
    } else {
        selectedDividendYear = currentKstYear;
    }

    const hasPrevYear = availableYears.includes(selectedDividendYear - 1);
    const hasNextYear = availableYears.includes(selectedDividendYear + 1);

    const { categories, monthlySeries, totalAmount, avgMonthlyAmount } =
        aggregateYearMonthlyDividends(cachedDividendLogs, selectedDividendYear);

    const cur = (typeof getAccountCurrency === 'function') ? getAccountCurrency() : 'KRW';
    const fmt = (v) => (typeof formatMoney === 'function') ? formatMoney(v, cur) : ('₩' + Number(v || 0).toLocaleString());

    if (isDividendChartCollapsed) {
        if (dividendTrendChartInstance) {
            dividendTrendChartInstance.destroy();
            dividendTrendChartInstance = null;
        }

        container.innerHTML = `
            <div class="bg-white px-5 py-3.5 rounded-xl shadow-sm border border-slate-100">
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <div class="flex items-center gap-2">
                            <span class="font-bold text-slate-800 text-sm sm:text-base">분배금 추이</span>
                            <span class="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-600">${selectedDividendYear}년</span>
                        </div>
                        <div class="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-500">
                            <span>연간 누적 <strong class="text-slate-900 font-extrabold">${fmt(totalAmount)}</strong></span>
                            <span>월 평균 <strong class="text-emerald-600 font-bold">${fmt(avgMonthlyAmount)}</strong></span>
                        </div>
                    </div>
                    <button id="btnToggleDividendChart" type="button" class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-600 text-xs font-semibold transition">
                        <i class="fa-solid fa-chevron-down text-[10px]"></i> 펼치기
                    </button>
                </div>
            </div>
        `;

        setupDividendCollapseToggle();
        return;
    }

    container.innerHTML = `
        <div class="bg-white p-5 rounded-xl shadow-sm border border-slate-100">
            <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3">
                <div>
                    <div class="flex items-center gap-2">
                        <span class="font-bold text-slate-800 text-sm sm:text-base">분배금 추이</span>
                        <span class="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-600">월별 합계</span>
                    </div>
                    <div class="flex flex-wrap items-center gap-x-4 gap-y-1 mt-1.5 text-xs text-slate-500">
                        <span>${selectedDividendYear}년 누적 <strong class="text-slate-900 font-extrabold text-sm">${fmt(totalAmount)}</strong></span>
                        <span>월 평균 <strong class="text-emerald-600 font-bold">${fmt(avgMonthlyAmount)}</strong></span>
                    </div>
                </div>
                <div class="flex items-center gap-2 self-start sm:self-auto">
                    <div class="inline-flex items-center bg-slate-100 p-1 rounded-lg text-xs font-bold text-slate-700 select-none">
                        <button id="btnPrevDividendYear" type="button" title="이전 연도" class="px-2 py-1 rounded transition ${hasPrevYear ? 'hover:bg-white hover:text-slate-900 text-slate-600' : 'text-slate-300 cursor-not-allowed'}">
                            <i class="fa-solid fa-chevron-left text-[10px]"></i>
                        </button>
                        <span class="px-2.5 py-0.5 font-mono text-slate-800">${selectedDividendYear}</span>
                        <button id="btnNextDividendYear" type="button" title="다음 연도" class="px-2 py-1 rounded transition ${hasNextYear ? 'hover:bg-white hover:text-slate-900 text-slate-600' : 'text-slate-300 cursor-not-allowed'}">
                            <i class="fa-solid fa-chevron-right text-[10px]"></i>
                        </button>
                    </div>
                    <button id="btnToggleDividendChart" type="button" class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-600 text-xs font-semibold transition">
                        <i class="fa-solid fa-chevron-up text-[10px]"></i> 축소
                    </button>
                </div>
            </div>
            <div id="dividendYearAlert" class="hidden mb-2.5 px-3 py-2 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-xs font-medium flex items-center gap-2">
                <i class="fa-solid fa-circle-exclamation text-amber-500"></i>
                <span id="dividendYearAlertText"></span>
            </div>
            <div id="dividendTrendChart" class="w-full h-[190px]"></div>
        </div>
    `;

    renderDividendApexChart(categories, monthlySeries, availableYears.length > 0);
    setupDividendYearNavigation(availableYears);
    setupDividendCollapseToggle();
}

function showDividendYearWarning(message) {
    const alertBox = document.getElementById('dividendYearAlert');
    const alertText = document.getElementById('dividendYearAlertText');
    if (!alertBox || !alertText) return;

    alertText.textContent = message;
    alertBox.classList.remove('hidden');

    if (dividendYearWarningTimer) {
        clearTimeout(dividendYearWarningTimer);
    }
    dividendYearWarningTimer = setTimeout(() => {
        const box = document.getElementById('dividendYearAlert');
        if (box) box.classList.add('hidden');
    }, 2600);
}

function setupDividendYearNavigation(availableYears) {
    const btnPrev = document.getElementById('btnPrevDividendYear');
    const btnNext = document.getElementById('btnNextDividendYear');

    if (btnPrev) {
        btnPrev.addEventListener('click', () => {
            const targetYear = selectedDividendYear - 1;
            if (!availableYears.includes(targetYear)) {
                showDividendYearWarning(`${targetYear}년에는 분배금 데이터가 없어 이동할 수 없습니다.`);
                return;
            }
            selectedDividendYear = targetYear;
            renderDividendTrendCard(cachedDividendLogs);
        });
    }

    if (btnNext) {
        btnNext.addEventListener('click', () => {
            const targetYear = selectedDividendYear + 1;
            if (!availableYears.includes(targetYear)) {
                showDividendYearWarning(`${targetYear}년에는 분배금 데이터가 없어 이동할 수 없습니다.`);
                return;
            }
            selectedDividendYear = targetYear;
            renderDividendTrendCard(cachedDividendLogs);
        });
    }
}

function setupDividendCollapseToggle() {
    const btnToggle = document.getElementById('btnToggleDividendChart');
    if (!btnToggle) return;

    btnToggle.addEventListener('click', () => {
        isDividendChartCollapsed = !isDividendChartCollapsed;
        renderDividendTrendCard(cachedDividendLogs);
    });
}

function renderDividendApexChart(categories, monthlySeries, hasAnyData) {
    const chartEl = document.getElementById('dividendTrendChart');
    if (!chartEl || typeof ApexCharts === 'undefined') return;

    if (dividendTrendChartInstance) {
        dividendTrendChartInstance.destroy();
        dividendTrendChartInstance = null;
    }

    if (!hasAnyData) {
        chartEl.innerHTML = `<div class="h-[190px] flex items-center justify-center text-slate-400 text-xs bg-slate-50 rounded-lg border border-dashed border-slate-200">기록된 분배/배당금 내역이 없습니다.</div>`;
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
            { name: `${selectedDividendYear}년 월별 수령액`, data: monthlySeries }
        ],
        chart: {
            type: 'bar',
            height: 190,
            toolbar: { show: false },
            zoom: { enabled: false },
            fontFamily: 'Pretendard, sans-serif'
        },
        colors: ['#10b981'],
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
    dividendTrendChartInstance = new ApexCharts(chartEl, options);
    dividendTrendChartInstance.render();
}
