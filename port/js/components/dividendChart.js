// port/js/components/dividendChart.js

let dividendTrendChartInstance = null;
// 기본 기간: '6M'(6개월) | '3M'(3개월) | '1Y'(1년) | 'ALL'(전체)
let currentDividendPeriod = '6M';
let cachedDividendLogs = [];

function renderDividendTrendCard(logs) {
    const container = document.getElementById('dividendTrendSection');
    if (!container) return;

    cachedDividendLogs = (logs || []).filter(
        (item) => item.trade_type === '분배금' || item.trade_type === '배당금'
    );

    const { categories, monthlySeries, totalAmount, avgMonthlyAmount, monthCount } =
        aggregateMonthlyDividends(cachedDividendLogs, currentDividendPeriod);

    const periodLabelMap = {
        '3M': '최근 3개월',
        '6M': '최근 6개월',
        '1Y': '최근 1년',
        'ALL': '전체 기간'
    };

    container.innerHTML = `
        <div class="bg-white p-5 rounded-xl shadow-sm border border-slate-100">
            <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-3">
                <div>
                    <div class="flex items-center gap-2">
                        <span class="font-bold text-slate-800 text-sm sm:text-base">분배금 추이</span>
                        <span class="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-600">월별 합계</span>
                    </div>
                    <div class="flex flex-wrap items-center gap-x-4 gap-y-1 mt-1.5 text-xs text-slate-500">
                        <span>${periodLabelMap[currentDividendPeriod] || '선택 기간'} 누적 <strong class="text-slate-900 font-extrabold text-sm">₩${totalAmount.toLocaleString()}</strong></span>
                        <span>월 평균 <strong class="text-emerald-600 font-bold">₩${avgMonthlyAmount.toLocaleString()}</strong> <span class="text-[11px] text-slate-400">(${monthCount}개월)</span></span>
                    </div>
                </div>
                <div id="dividendPeriodTabs" class="flex gap-1 text-[11px] bg-slate-100 p-1 rounded-lg self-start sm:self-auto">
                    <button data-period="3M" class="div-trend-btn ${currentDividendPeriod === '3M' ? 'bg-white font-bold text-slate-800 shadow-sm' : 'text-slate-500 hover:text-slate-800'} px-2.5 py-1 rounded transition">3개월</button>
                    <button data-period="6M" class="div-trend-btn ${currentDividendPeriod === '6M' ? 'bg-white font-bold text-slate-800 shadow-sm' : 'text-slate-500 hover:text-slate-800'} px-2.5 py-1 rounded transition">6개월</button>
                    <button data-period="1Y" class="div-trend-btn ${currentDividendPeriod === '1Y' ? 'bg-white font-bold text-slate-800 shadow-sm' : 'text-slate-500 hover:text-slate-800'} px-2.5 py-1 rounded transition">1년</button>
                    <button data-period="ALL" class="div-trend-btn ${currentDividendPeriod === 'ALL' ? 'bg-white font-bold text-slate-800 shadow-sm' : 'text-slate-500 hover:text-slate-800'} px-2.5 py-1 rounded transition">전체</button>
                </div>
            </div>
            <div id="dividendTrendChart" class="w-full h-[190px]"></div>
        </div>
    `;

    renderDividendApexChart(categories, monthlySeries);
    setupDividendPeriodTabs();
}

function getKstCurrentYearMonth() {
    const now = new Date();
    const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
    const y = kst.getUTCFullYear();
    const m = String(kst.getUTCMonth() + 1).padStart(2, '0');
    return `${y}-${m}`;
}

function shiftYearMonth(ym, deltaMonths) {
    const [yStr, mStr] = ym.split('-');
    const date = new Date(Date.UTC(Number(yStr), Number(mStr) - 1 + deltaMonths, 1));
    const y = date.getUTCFullYear();
    const m = String(date.getUTCMonth() + 1).padStart(2, '0');
    return `${y}-${m}`;
}

function buildMonthRange(startYm, endYm) {
    const months = [];
    let cur = startYm;
    let guard = 0;
    while (cur <= endYm && guard < 120) {
        months.push(cur);
        cur = shiftYearMonth(cur, 1);
        guard++;
    }
    return months;
}

function aggregateMonthlyDividends(logs, period) {
    if (!logs || logs.length === 0) {
        return { categories: [], monthlySeries: [], totalAmount: 0, avgMonthlyAmount: 0, monthCount: 0 };
    }

    const monthMap = new Map();
    let minYm = null;
    let maxYm = null;

    logs.forEach((item) => {
        const dateStr = (item.trade_date || '').trim();
        if (dateStr.length < 7) return;
        const ym = dateStr.slice(0, 7); // YYYY-MM
        const amount = Number(item.settle_amount || 0);

        monthMap.set(ym, (monthMap.get(ym) || 0) + amount);
        if (!minYm || ym < minYm) minYm = ym;
        if (!maxYm || ym > maxYm) maxYm = ym;
    });

    if (!minYm || !maxYm) {
        return { categories: [], monthlySeries: [], totalAmount: 0, avgMonthlyAmount: 0, monthCount: 0 };
    }

    const currentKstYm = getKstCurrentYearMonth();
    const endYm = maxYm > currentKstYm ? maxYm : currentKstYm;
    let startYm = minYm;

    if (period === '3M') {
        startYm = shiftYearMonth(endYm, -2);
    } else if (period === '6M') {
        startYm = shiftYearMonth(endYm, -5);
    } else if (period === '1Y') {
        startYm = shiftYearMonth(endYm, -11);
    }

    const monthKeys = buildMonthRange(startYm, endYm);
    const categories = monthKeys.map((ym) => {
        const [y, m] = ym.split('-');
        return `${y.slice(2)}.${m}`;
    });
    const monthlySeries = monthKeys.map((ym) => Math.round(monthMap.get(ym) || 0));

    const totalAmount = monthlySeries.reduce((acc, v) => acc + v, 0);
    const monthCount = monthKeys.length || 1;
    const avgMonthlyAmount = Math.round(totalAmount / monthCount);

    return { categories, monthlySeries, totalAmount, avgMonthlyAmount, monthCount };
}

function renderDividendApexChart(categories, monthlySeries) {
    const chartEl = document.getElementById('dividendTrendChart');
    if (!chartEl || typeof ApexCharts === 'undefined') return;

    if (dividendTrendChartInstance) {
        dividendTrendChartInstance.destroy();
        dividendTrendChartInstance = null;
    }

    if (!categories || categories.length === 0) {
        chartEl.innerHTML = `<div class="h-[190px] flex items-center justify-center text-slate-400 text-xs bg-slate-50 rounded-lg border border-dashed border-slate-200">기록된 분배/배당금 내역이 없습니다.</div>`;
        return;
    }

    const yAxisFormatter = (val) => {
        if (val >= 100000000) {
            return (val / 100000000).toFixed(1) + '억';
        } else if (val >= 10000) {
            return Math.round(val / 10000) + '만';
        }
        return Number(val).toLocaleString();
    };

    const options = {
        series: [
            { name: '월별 수령액', data: monthlySeries }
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
                columnWidth: categories.length <= 4 ? '32%' : '48%'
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
                formatter: (val) => '₩' + Number(val || 0).toLocaleString()
            }
        }
    };

    chartEl.innerHTML = '';
    dividendTrendChartInstance = new ApexCharts(chartEl, options);
    dividendTrendChartInstance.render();
}

function setupDividendPeriodTabs() {
    const buttons = document.querySelectorAll('.div-trend-btn');
    buttons.forEach((btn) => {
        btn.addEventListener('click', () => {
            currentDividendPeriod = btn.getAttribute('data-period') || '6M';
            renderDividendTrendCard(cachedDividendLogs);
        });
    });
}
