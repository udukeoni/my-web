// port/js/components/summaryCard.js

function getAccountCurrency(accountId) {
    const targetAcc = accountId || (typeof currentAccount !== 'undefined' ? currentAccount : 'ALL');
    if (!targetAcc || targetAcc === 'ALL') return 'KRW';
    const list = (typeof cachedAccounts !== 'undefined' && Array.isArray(cachedAccounts)) ? cachedAccounts : [];
    const found = list.find(a => a.account_id === targetAcc);
    if (!found) return 'KRW';
    if (found.currency) return found.currency;
    const t = String(found.account_type || '').trim();
    return (t === '해외주식' || t === '해외주식계좌') ? 'USD' : 'KRW';
}

function formatMoney(amount, currency, { showSign = false, convertUsd = true } = {}) {
    const cur = currency || getAccountCurrency();
    const num = Number(amount || 0);
    const fx = (typeof getActiveUsdKrwRate === 'function') ? Number(getActiveUsdKrwRate() || 0) : 0;
    const mode = (typeof getUsdDisplayMode === 'function') ? getUsdDisplayMode() : 'USD';

    if (cur === 'USD' && convertUsd && mode === 'KRW' && fx > 0) {
        const krwVal = num * fx;
        const absKrw = Math.abs(krwVal);
        const prefix = showSign ? (krwVal >= 0 ? '+' : '-') : (krwVal < 0 ? '-' : '');
        return `${prefix}₩${Math.round(absKrw).toLocaleString('ko-KR')}`;
    }

    const abs = Math.abs(num);
    const prefix = showSign ? (num >= 0 ? '+' : '-') : (num < 0 ? '-' : '');
    if (cur === 'USD') {
        return `${prefix}$${abs.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    }
    return `${prefix}₩${Math.round(abs).toLocaleString('ko-KR')}`;
}

function formatSubConvertedMoney(amount, currency, { showSign = false } = {}) {
    const cur = currency || getAccountCurrency();
    if (cur !== 'USD') return '';
    const fx = (typeof getActiveUsdKrwRate === 'function') ? Number(getActiveUsdKrwRate() || 0) : 0;
    if (!(fx > 0)) return '';
    const mode = (typeof getUsdDisplayMode === 'function') ? getUsdDisplayMode() : 'USD';
    const num = Number(amount || 0);
    if (mode === 'KRW') {
        const abs = Math.abs(num);
        const prefix = showSign ? (num >= 0 ? '+' : '-') : (num < 0 ? '-' : '');
        return `≈ ${prefix}$${abs.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    }
    const krwVal = num * fx;
    const absKrw = Math.abs(krwVal);
    const prefix = showSign ? (krwVal >= 0 ? '+' : '-') : (krwVal < 0 ? '-' : '');
    return `≈ ${prefix}₩${Math.round(absKrw).toLocaleString('ko-KR')}`;
}

function formatQuantity(qty) {
    const num = Number(qty || 0);
    return num.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 6 });
}

let assetTrendChartInstance = null;
// 기본 탭을 '1주(주간)'로 설정: '1W'(1주) | '1M'(1개월) | '3M'(3개월) | 'ALL'(전체)
let currentTrendPeriod = '1W';
let cachedChartData = null;

function buildSummaryMetricsHtml(data) {
    const cur = data.currency || getAccountCurrency();
    const fx = (typeof getActiveUsdKrwRate === 'function') ? Number(getActiveUsdKrwRate() || 0) : 0;
    const mode = (typeof getUsdDisplayMode === 'function') ? getUsdDisplayMode() : 'USD';
    const useCanonicalKrw = cur === 'USD' && mode === 'KRW' && fx > 0 && data.krw;

    const profitAmount = data.profitAmount || 0;
    const netProfitRate = data.netProfitRate || 0;     // 총자산 손익률
    const stockProfitRate = data.stockProfitRate || 0; // 주식 손익률

    const isPositive = profitAmount >= 0;
    const profitColorClass = isPositive ? 'text-red-500' : 'text-blue-500';
    const sign = isPositive ? '+' : '';

    const hasDaily = data.dailyProfit !== null && data.dailyProfit !== undefined;
    const dailyProfit = Number(data.dailyProfit || 0);
    const dailyRate = Number(data.dailyProfitRate || 0);
    const isDailyPos = dailyProfit >= 0;
    const dailySign = isDailyPos ? '+' : '';
    const dailyColor = dailyProfit === 0 ? 'text-slate-400' : (isDailyPos ? 'text-red-500' : 'text-blue-500');

    const formatSummaryVal = (field, { showSign = false } = {}) => {
        if (useCanonicalKrw && data.krw && data.krw[field] !== undefined && data.krw[field] !== null) {
            return formatMoney(data.krw[field], 'KRW', { showSign, convertUsd: false });
        }
        return formatMoney(data[field] || 0, cur, { showSign });
    };

    const dailyHtml = hasDaily
        ? `<div class="mt-1 text-[11px] font-semibold ${dailyColor}">일간 ${formatSummaryVal('dailyProfit', { showSign: true })} (${dailySign}${dailyRate}%)</div>`
        : '';

    const netWorthSub = (cur === 'USD' && mode === 'USD' && fx > 0 && data.krw && data.krw.netWorth !== undefined)
        ? `≈ ${formatMoney(data.krw.netWorth, 'KRW', { convertUsd: false })}`
        : formatSubConvertedMoney(data.netWorth || 0, cur);

    return `
                <!-- 상단: 총순자산(좌측) + 시인성을 대폭 높인 손익 블록(우측) -->
                <div class="flex items-center justify-between mb-3">
                    <div>
                        <span class="text-xs text-slate-500 font-medium block mb-1">총 순자산 (Net Worth)</span>
                        <div class="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight leading-none">
                            ${formatSummaryVal('netWorth')}
                        </div>
                        ${netWorthSub ? `<div class="mt-1 text-[11px] font-medium text-slate-400">${netWorthSub}</div>` : ''}
                        ${dailyHtml}
                    </div>
                    <!-- 우측: 큼직한 손익금액 + 둥근 손익률 뱃지 -->
                    <div class="text-right flex flex-col items-end">
                        <div class="text-sm sm:text-base font-extrabold ${profitColorClass} tracking-tight leading-tight">
                            ${formatSummaryVal('profitAmount', { showSign: true })}
                        </div>
                        <div class="mt-1">
                            <span class="inline-block text-xs font-bold px-2 py-0.5 rounded-md ${isPositive ? 'bg-red-50 text-red-600' : 'bg-blue-50 text-blue-600'}">
                                ${sign}${netProfitRate}%
                            </span>
                        </div>
                    </div>
                </div>
                
                <!-- 하단 3대 지표: [주식 평가금] -> [총 매입원가] -> [예수금 (현금)] -->
                <div class="grid grid-cols-3 gap-2 py-2 px-2.5 bg-slate-50/80 rounded-lg text-xs border border-slate-100">
                    <!-- 1. 주식 평가금 -->
                    <div>
                        <span class="text-slate-400 block text-[10px]">주식 평가금</span>
                        <span class="font-bold text-slate-800 text-xs block">${formatSummaryVal('totalStockEval')}</span>
                        <span class="text-[10px] font-semibold ${profitColorClass}">${sign}${stockProfitRate}%</span>
                    </div>
                    <!-- 2. 총 매입원가 -->
                    <div>
                        <span class="text-slate-400 block text-[10px]">총 매입원가</span>
                        <span class="font-bold text-slate-800 text-xs block">${formatSummaryVal('invested')}</span>
                        <span class="text-[10px] text-slate-400">주식 원가</span>
                    </div>
                    <!-- 3. 예수금 (현금) -->
                    <div>
                        <span class="text-slate-400 block text-[10px]">예수금 (현금)</span>
                        <span class="font-bold text-slate-800 text-xs block">${formatSummaryVal('cashBalance')}</span>
                        <span class="text-[10px] text-slate-400">비중 ${data.cashWeight || 0}%</span>
                    </div>
                </div>
    `;
}

function updateSummaryMetrics(data, { flash = false } = {}) {
    const metricsEl = document.getElementById('summaryMetrics');
    if (!metricsEl || !data) return;
    metricsEl.innerHTML = buildSummaryMetricsHtml(data);
    if (flash) {
        metricsEl.classList.remove('live-summary-flash');
        void metricsEl.offsetWidth;
        metricsEl.classList.add('live-summary-flash');
    }
}

function renderSummaryCard(data, chartData) {
    const container = document.getElementById('summarySection');
    if (!container || !data) return;
    if (chartData) cachedChartData = chartData;
    
    container.innerHTML = `
        <div class="bg-white p-5 rounded-xl shadow-sm border border-slate-100 h-full flex flex-col justify-between">
            <!-- 1. 상단 순자산 및 3대 지표 -->
            <div id="summaryMetrics">
                ${buildSummaryMetricsHtml(data)}
            </div>

            <!-- 2. 하단 자산 추이 영역 (일간 스냅샷 기반 1주 / 1개월 / 3개월 / 전체) -->
            <div class="pt-3 mt-2 border-t border-slate-100 flex-grow flex flex-col justify-between">
                <div class="flex justify-between items-center mb-1.5">
                    <span id="btnSecretTrendHistory" class="font-bold text-slate-700 text-xs select-none cursor-pointer hover:text-slate-900 transition">자산 추이</span>
                    <!-- 기간 필터 탭: 1주(주간) / 1개월 / 3개월 / 전체 -->
                    <div id="trendPeriodTabs" class="flex gap-1 text-[10px] bg-slate-100 p-0.5 rounded-md">
                        <button data-period="1W" class="trend-btn ${currentTrendPeriod === '1W' ? 'bg-white font-bold text-slate-800 shadow-sm' : 'text-slate-500'} px-1.5 py-0.5 rounded transition">1주</button>
                        <button data-period="1M" class="trend-btn ${currentTrendPeriod === '1M' ? 'bg-white font-bold text-slate-800 shadow-sm' : 'text-slate-500'} px-1.5 py-0.5 rounded transition">1개월</button>
                        <button data-period="3M" class="trend-btn ${currentTrendPeriod === '3M' ? 'bg-white font-bold text-slate-800 shadow-sm' : 'text-slate-500'} px-1.5 py-0.5 rounded transition">3개월</button>
                        <button data-period="ALL" class="trend-btn ${currentTrendPeriod === 'ALL' ? 'bg-white font-bold text-slate-800 shadow-sm' : 'text-slate-500'} px-1.5 py-0.5 rounded transition">전체</button>
                    </div>
                </div>

                <div class="flex justify-end gap-3 text-[10px] mb-1">
                    <span class="flex items-center gap-1 text-slate-600 font-medium">
                        <span class="w-2.5 h-0.5 bg-[#e11d48] rounded-full inline-block"></span> 순자산
                    </span>
                    <span class="flex items-center gap-1 text-slate-400">
                        <span class="w-2.5 h-0.5 bg-slate-400 border-b border-dashed inline-block"></span> 총 원금
                    </span>
                </div>

                <div id="assetTrendChart" class="w-full h-[160px]"></div>
            </div>
        </div>
    `;

    renderAssetTrendChart();
    setupTrendPeriodTabs();
}

function formatTrendShortDate(dateStr) {
    const parts = String(dateStr || '').split('-');
    return parts.length === 3 ? `${parts[1]}.${parts[2]}` : String(dateStr || '');
}

function buildTrendXAxisLabelMap(filtered, categories, dailyLabels, period) {
    const labelMap = {};
    const n = filtered.length;
    if (n === 0) return labelMap;

    if (period === '1W') {
        for (let i = 0; i < n; i++) {
            labelMap[categories[i]] = dailyLabels[i];
        }
        return labelMap;
    }

    // 1개월 이상 기간: 일별 포인트는 유지하되 X축 하단은 월 전환/기준 라벨 위주로 간격 배치
    const minGap = Math.max(2, Math.ceil(n / 6));
    const labelByIdx = new Array(n).fill('');
    const getYearMonth = (idx) => {
        const parts = String((filtered[idx] && filtered[idx].snapshot_date) || '').split('-');
        return parts.length === 3 ? `${parts[0]}-${parts[1]}` : '';
    };
    const getMonthLabel = (idx) => {
        const parts = String((filtered[idx] && filtered[idx].snapshot_date) || '').split('-');
        const m = parts.length === 3 ? Number(parts[1]) : NaN;
        return Number.isFinite(m) && m >= 1 && m <= 12 ? `${m}월` : dailyLabels[idx];
    };

    let lastPlaced = -Infinity;
    let firstTransitionIdx = -1;
    for (let i = 1; i < n; i++) {
        const ym = getYearMonth(i);
        const prevYm = getYearMonth(i - 1);
        if (ym && prevYm && ym !== prevYm && (i - lastPlaced) >= minGap) {
            labelByIdx[i] = getMonthLabel(i);
            lastPlaced = i;
            if (firstTransitionIdx === -1) firstTransitionIdx = i;
        }
    }

    if (firstTransitionIdx === -1 || firstTransitionIdx >= minGap) {
        labelByIdx[0] = getMonthLabel(0);
        if (lastPlaced < 0) lastPlaced = 0;
    }

    if (n > 1 && (n - 1 - lastPlaced) >= minGap) {
        labelByIdx[n - 1] = dailyLabels[n - 1];
    }

    for (let i = 0; i < n; i++) {
        labelMap[categories[i]] = labelByIdx[i];
    }
    return labelMap;
}

function renderAssetTrendChart() {
    const chartEl = document.getElementById('assetTrendChart');
    if (!chartEl || typeof ApexCharts === 'undefined') return;

    let netWorthSeries = [];
    let costSeries = [];

    const dailyData = (cachedChartData && cachedChartData.daily) ? cachedChartData.daily : [];

    // 일별/주별 실제 과거 데이터 (D1 daily_snapshots 기반)
    if (dailyData.length === 0) {
        chartEl.innerHTML = `<div class="h-[160px] flex items-center justify-center text-slate-400 text-xs bg-slate-50 rounded-lg border border-dashed border-slate-200">기록된 자산 데이터가 없습니다.</div>`;
        return;
    }

    let filtered = [...dailyData];
    if (currentTrendPeriod === '1W') {
        // [1주] 최근 7개 영업일(데이터)
        filtered = dailyData.slice(-7);
    } else if (currentTrendPeriod === '1M') {
        // [1개월] 최근 30일 이내
        const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
        filtered = dailyData.filter(d => d.snapshot_date >= cutoff);
        if (filtered.length < 2) filtered = dailyData.slice(-5); // 데이터 적을 때 최소 5개 보장
    } else if (currentTrendPeriod === '3M') {
        // [3개월] 최근 90일 이내
        const cutoff = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
        filtered = dailyData.filter(d => d.snapshot_date >= cutoff);
    }

    // 고유 날짜 키(YYYY-MM-DD) 유지 + 툴팁용 일별 MM.DD 포맷 + X축 라벨 맵 분리
    const categories = filtered.map((d, idx) => d.snapshot_date || `pt-${idx}`);
    const dailyLabels = filtered.map(d => formatTrendShortDate(d.snapshot_date));
    const xAxisLabelMap = buildTrendXAxisLabelMap(filtered, categories, dailyLabels, currentTrendPeriod);

    netWorthSeries = filtered.map(d => d.net_worth);
    costSeries = filtered.map(d => d.invested);

    const cur = getAccountCurrency();
    const fx = (typeof getActiveUsdKrwRate === 'function') ? Number(getActiveUsdKrwRate() || 0) : 0;
    const mode = (typeof getUsdDisplayMode === 'function') ? getUsdDisplayMode() : 'USD';
    const showKrwOnUsd = cur === 'USD' && mode === 'KRW' && fx > 0;

    // Y축 단위 표기 (USD: $, K, M / KRW 또는 원화 환산: 억, 만)
    const yAxisFormatter = (val) => {
        if (cur === 'USD' && !showKrwOnUsd) {
            if (val >= 1000000) return '$' + (val / 1000000).toFixed(1) + 'M';
            if (val >= 1000) return '$' + (val / 1000).toFixed(1) + 'K';
            return '$' + Number(val).toLocaleString('en-US', { maximumFractionDigits: 0 });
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
            { name: '순자산', data: netWorthSeries },
            { name: '총 원금', data: costSeries }
        ],
        chart: {
            type: 'line',
            height: 160,
            toolbar: { show: false },
            zoom: { enabled: false },
            fontFamily: 'Pretendard, sans-serif'
        },
        colors: ['#e11d48', '#94a3b8'],
        stroke: {
            curve: 'smooth',
            width: [2.5, 1.8],
            dashArray: [0, 4]
        },
        grid: {
            borderColor: '#f1f5f9',
            strokeDashArray: 3,
            xaxis: { lines: { show: false } },
            yaxis: { lines: { show: true } },
            padding: { top: 0, right: 8, bottom: 0, left: 8 }
        },
        xaxis: {
            categories: categories,
            labels: {
                rotate: 0,
                rotateAlways: false,
                hideOverlappingLabels: true,
                trim: false,
                formatter: (val) => Object.prototype.hasOwnProperty.call(xAxisLabelMap, val) ? xAxisLabelMap[val] : '',
                style: { colors: '#94a3b8', fontSize: '10px' }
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
            shared: true,
            theme: 'dark',
            x: {
                formatter: (val, opts) => {
                    const idx = opts && typeof opts.dataPointIndex === 'number' ? opts.dataPointIndex : -1;
                    return (idx >= 0 && dailyLabels[idx]) ? dailyLabels[idx] : formatTrendShortDate(val);
                }
            },
            y: {
                formatter: (val) => formatMoney(val, cur)
            }
        }
    };

    if (assetTrendChartInstance) {
        assetTrendChartInstance.destroy();
    }
    chartEl.innerHTML = '';
    assetTrendChartInstance = new ApexCharts(chartEl, options);
    assetTrendChartInstance.render();
}

function setupTrendPeriodTabs() {
    const buttons = document.querySelectorAll('.trend-btn');
    buttons.forEach(btn => {
        btn.addEventListener('click', () => {
            currentTrendPeriod = btn.getAttribute('data-period');
            buttons.forEach(b => {
                b.className = 'trend-btn text-slate-500 px-1.5 py-0.5 rounded transition';
            });
            btn.className = 'trend-btn bg-white font-bold text-slate-800 shadow-sm px-1.5 py-0.5 rounded transition';
            renderAssetTrendChart();
        });
    });
}

// 아는 사람만 누를 수 있는 '자산 추이' 히든 상세 이동 이벤트 보존
document.addEventListener('click', (e) => {
    if (e.target && e.target.id === 'btnSecretTrendHistory') {
        const activeAccount = (typeof currentAccount !== 'undefined') ? currentAccount : 'ALL';
        const fx = (typeof getActiveUsdKrwRate === 'function') ? Number(getActiveUsdKrwRate() || 0) : 0;
        const mode = (typeof getUsdDisplayMode === 'function') ? getUsdDisplayMode() : 'USD';
        const fxParam = (getAccountCurrency(activeAccount) === 'USD' && fx > 0) ? `&fx=${fx}&curMode=${mode}` : '';
        window.location.href = `trend-history.html?period=${currentTrendPeriod}&account=${activeAccount}${fxParam}`;
    }
});