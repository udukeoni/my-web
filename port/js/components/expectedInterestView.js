// port/js/components/expectedInterestView.js

const INTEREST_ELIGIBLE_ACCOUNT_TYPES = new Set(['CMA', '일반예금', '정기예금', '정기적금']);

const FALLBACK_INTEREST_RATES = {
    SAMSUNG_CMA: {
        account_id: 'SAMSUNG_CMA',
        product_name: '삼성증권 CMA-MMW',
        annual_rate: 3.07,
        base_rate: null,
        tax_rate: 15.4,
        source_type: 'manual',
        rate_as_of: '',
        updated_at: ''
    },
    WELCOME_PARK: {
        account_id: 'WELCOME_PARK',
        product_name: '웰컴 주거래통장',
        annual_rate: 3.30,
        base_rate: 0.80,
        tax_rate: 15.4,
        source_type: 'manual',
        rate_as_of: '',
        updated_at: ''
    }
};

let cachedInterestRatesMap = new Map();
let interestRatesLoaded = false;
let interestRatesFetchPromise = null;

function escapeInterestHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function getKstMonthMeta() {
    const kstNow = new Date(Date.now() + 9 * 60 * 60 * 1000);
    const year = kstNow.getUTCFullYear();
    const month = kstNow.getUTCMonth() + 1;
    const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return { year, month, daysInMonth };
}

function calculateExpectedInterest({ cashBalance = 0, annualRate = 0, taxRate = 15.4 } = {}) {
    const principal = Math.max(0, Number(cashBalance) || 0);
    const rate = Math.max(0, Number(annualRate) || 0);
    const tax = Math.min(99.99, Math.max(0, Number(taxRate) ?? 15.4));
    const { year, month, daysInMonth } = getKstMonthMeta();

    const dailyPreTax = principal * (rate / 100) / 365;
    const monthlyPreTax = dailyPreTax * daysInMonth;
    const afterTaxFactor = 1 - (tax / 100);
    const dailyAfterTax = dailyPreTax * afterTaxFactor;
    const monthlyAfterTax = monthlyPreTax * afterTaxFactor;

    return {
        principal,
        annualRate: rate,
        taxRate: tax,
        year,
        month,
        daysInMonth,
        dailyPreTax,
        dailyAfterTax,
        monthlyPreTax,
        monthlyAfterTax
    };
}

function formatKrwWon(amount) {
    const rounded = Math.round(Number(amount) || 0);
    return `${rounded.toLocaleString('ko-KR')}원`;
}

function formatRateSourceLabel(sourceType) {
    const map = {
        samsungpop: '삼성증권 공시',
        welcomebank: '웰컴저축은행 공시',
        finuts: 'Finuts',
        google_search: 'Google 검색',
        manual: '기준 금리'
    };
    return map[sourceType] || (sourceType ? String(sourceType) : '기준 금리');
}

async function loadInterestRates({ force = false } = {}) {
    if (interestRatesFetchPromise && !force) {
        return interestRatesFetchPromise;
    }

    interestRatesFetchPromise = (async () => {
        try {
            const res = await fetch('/api/interest-rates', { cache: 'no-store' });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const data = await res.json();
            if (!data.success || !Array.isArray(data.rates)) {
                throw new Error(data.error || '금리 응답 형식이 올바르지 않습니다.');
            }
            const nextMap = new Map();
            data.rates.forEach(item => {
                if (item && item.account_id) {
                    nextMap.set(item.account_id, item);
                }
            });
            cachedInterestRatesMap = nextMap;
            interestRatesLoaded = true;
            return nextMap;
        } catch (err) {
            console.warn('금리 정보 조회 실패 (기본값/캐시 유지):', err.message);
            return cachedInterestRatesMap;
        } finally {
            interestRatesFetchPromise = null;
        }
    })();

    return interestRatesFetchPromise;
}

function getInterestRateForAccount(accountId) {
    if (!accountId || accountId === 'ALL') return null;
    if (cachedInterestRatesMap.has(accountId)) {
        return cachedInterestRatesMap.get(accountId);
    }
    if (FALLBACK_INTEREST_RATES[accountId]) {
        return FALLBACK_INTEREST_RATES[accountId];
    }
    return null;
}

function isInterestRateAccount(accountId, accountsList = []) {
    if (!accountId || accountId === 'ALL') return false;
    if (cachedInterestRatesMap.has(accountId)) return true;
    if (Object.prototype.hasOwnProperty.call(FALLBACK_INTEREST_RATES, accountId)) return true;

    const list = Array.isArray(accountsList) && accountsList.length > 0
        ? accountsList
        : (typeof cachedAccounts !== 'undefined' && Array.isArray(cachedAccounts) ? cachedAccounts : []);

    const matched = list.find(a => a && a.account_id === accountId);
    if (!matched) return false;

    const accType = String(matched.account_type || '').trim();
    return INTEREST_ELIGIBLE_ACCOUNT_TYPES.has(accType);
}

function syncRightPanelInterestMode(isInterestMode) {
    const stockTabButtons = document.querySelectorAll('#allocationPanelTabs .allocation-tab-btn[data-panel-tab="ALLOCATION"], #allocationPanelTabs .allocation-tab-btn[data-panel-tab="SECTOR"], #allocationPanelTabs .allocation-tab-btn[data-panel-tab="COMPOSITION"]');
    const interestTabBtn = document.getElementById('interestPanelTabBtn');
    const treemapTabs = document.getElementById('treemapModeTabs');
    const treemapChart = document.getElementById('treemapChart');
    const sectorView = document.getElementById('sectorThemeView');
    const compositionView = document.getElementById('assetCompositionView');
    const interestView = document.getElementById('expectedInterestView');

    if (isInterestMode) {
        stockTabButtons.forEach(btn => btn.classList.add('hidden'));
        if (interestTabBtn) {
            interestTabBtn.classList.remove('hidden');
            interestTabBtn.className = 'allocation-tab-btn bg-white px-2.5 py-1 rounded shadow-sm font-bold text-slate-800 transition';
        }
        if (treemapTabs) treemapTabs.classList.add('hidden');
        if (treemapChart) treemapChart.classList.add('hidden');
        if (sectorView) sectorView.classList.add('hidden');
        if (compositionView) compositionView.classList.add('hidden');
        if (interestView) interestView.classList.remove('hidden');
        return;
    }

    stockTabButtons.forEach(btn => btn.classList.remove('hidden'));
    if (interestTabBtn) interestTabBtn.classList.add('hidden');
    if (interestView) interestView.classList.add('hidden');
}

function renderExpectedInterestView({ accountId, account = null, summary = null } = {}) {
    const container = document.getElementById('expectedInterestView');
    if (!container) return;

    syncRightPanelInterestMode(true);

    const rateInfo = getInterestRateForAccount(accountId);
    const cashBalance = Number(summary?.cashBalance ?? account?.cash_balance ?? 0) || 0;
    const accountLabel = account?.account_name || accountId || '예금·CMA 계좌';

    if (!rateInfo) {
        container.innerHTML = `
            <div class="h-full min-h-[310px] flex flex-col justify-between bg-slate-50 rounded-xl border border-slate-200 p-5">
                <div>
                    <div class="flex items-center justify-between gap-2 mb-3">
                        <div>
                            <p class="text-xs font-semibold text-slate-400">예상이자 계산</p>
                            <h4 class="text-base font-bold text-slate-800">${escapeInterestHtml(accountLabel)}</h4>
                        </div>
                        <span class="px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-50 text-amber-700 border border-amber-200">
                            금리 미등록
                        </span>
                    </div>
                    <div class="bg-white rounded-lg border border-slate-200 p-4 mb-3">
                        <p class="text-xs text-slate-500 mb-1">현재 예수금</p>
                        <p class="text-xl font-bold text-slate-800 tabular-nums">${formatKrwWon(cashBalance)}</p>
                    </div>
                </div>
                <p class="text-xs text-slate-500 bg-white rounded-lg border border-dashed border-slate-200 p-3">
                    이 계좌의 적용 금리가 아직 D1 DB(<code class="text-slate-700">account_interest_rates</code>)에 등록되지 않았습니다. 금리를 등록하면 일·월 예상이자가 자동 산출됩니다.
                </p>
            </div>
        `;
        return;
    }

    const productName = rateInfo.product_name || accountLabel;
    const annualRate = Number(rateInfo.annual_rate) || 0;
    const baseRate = (rateInfo.base_rate !== null && rateInfo.base_rate !== undefined && rateInfo.base_rate !== '')
        ? Number(rateInfo.base_rate)
        : null;
    const taxRate = (rateInfo.tax_rate !== null && rateInfo.tax_rate !== undefined)
        ? Number(rateInfo.tax_rate)
        : 15.4;

    const calc = calculateExpectedInterest({
        cashBalance,
        annualRate,
        taxRate
    });

    const updatedDisplay = rateInfo.updated_at || rateInfo.rate_as_of || (interestRatesLoaded ? '-' : '동기화 중...');
    const sourceLabel = formatRateSourceLabel(rateInfo.source_type);
    const hasBaseRate = baseRate !== null && Number.isFinite(baseRate);
    const rateConditionNote = hasBaseRate
        ? `세전 최고 연 ${annualRate.toFixed(2)}% (기본 ${baseRate.toFixed(2)}% + 우대금리 포함 기준) · 이자소득세 ${taxRate.toFixed(1)}% 적용 · 연 365일 일할 계산`
        : `세전 연 ${annualRate.toFixed(2)}% 기준 · 이자소득세 ${taxRate.toFixed(1)}% 적용 · 연 365일 일할 계산`;

    container.innerHTML = `
        <div class="h-full min-h-[310px] flex flex-col justify-between gap-3.5">
            <!-- 상단: 계좌/상품명, 적용 금리 배지, 마지막 업데이트 시각(KST) -->
            <div class="flex flex-wrap items-start justify-between gap-2 pb-3 border-b border-slate-100">
                <div>
                    <div class="flex items-center gap-1.5 text-xs text-slate-400 font-medium mb-0.5">
                        <span>${escapeInterestHtml(accountLabel)}</span>
                        <span>·</span>
                        <span>${escapeInterestHtml(sourceLabel)}</span>
                    </div>
                    <h4 class="text-base sm:text-lg font-bold text-slate-800">${escapeInterestHtml(productName)}</h4>
                </div>
                <div class="flex flex-col items-end gap-1">
                    <div class="flex items-center gap-1.5">
                        <span class="inline-flex items-center px-2.5 py-1 rounded-full text-xs font-bold bg-blue-50 text-blue-700 border border-blue-100 tabular-nums">
                            연 ${annualRate.toFixed(2)}%
                        </span>
                        ${hasBaseRate ? `
                            <span class="inline-flex items-center px-2 py-1 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-600 tabular-nums">
                                기본 ${baseRate.toFixed(2)}%
                            </span>
                        ` : ''}
                    </div>
                    <span class="text-[11px] text-slate-400 tabular-nums">업데이트(KST): ${escapeInterestHtml(updatedDisplay)}</span>
                </div>
            </div>

            <!-- 중단: 현재 예수금 카드 + 일 예상 수령액 카드(세후/세전) -->
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div class="bg-slate-50 rounded-xl border border-slate-100 p-4 flex flex-col justify-between">
                    <span class="text-xs font-semibold text-slate-500 mb-1.5">현재 예수금</span>
                    <div class="text-xl sm:text-2xl font-extrabold text-slate-800 tabular-nums">
                        ${formatKrwWon(calc.principal)}
                    </div>
                    <span class="text-[11px] text-slate-400 mt-1.5">이자 산출 원금 기준</span>
                </div>

                <div class="bg-slate-50 rounded-xl border border-slate-100 p-4 flex flex-col justify-between">
                    <span class="text-xs font-semibold text-slate-500 mb-1.5">일 예상 수령액 (세후)</span>
                    <div class="text-xl sm:text-2xl font-extrabold text-blue-600 tabular-nums">
                        +${formatKrwWon(calc.dailyAfterTax)}
                    </div>
                    <span class="text-[11px] text-slate-500 mt-1.5 tabular-nums">
                        세전 일 이자: ${formatKrwWon(calc.dailyPreTax)}
                    </span>
                </div>
            </div>

            <!-- 하단: 이번 달 총 예상이자 (세후 강조 + 세전 병기, 세율 및 금리 조건 안내) -->
            <div class="bg-gradient-to-br from-blue-50 to-indigo-50/70 rounded-xl border border-blue-100 p-4">
                <div class="flex flex-wrap items-baseline justify-between gap-2 mb-1.5">
                    <span class="text-xs sm:text-sm font-bold text-slate-700">
                        ${calc.month}월 총 예상이자 (${calc.daysInMonth}일 기준)
                    </span>
                    <span class="text-xs font-semibold text-slate-500 tabular-nums">
                        세전 ${formatKrwWon(calc.monthlyPreTax)}
                    </span>
                </div>
                <div class="flex items-baseline justify-between gap-2">
                    <span class="text-2xl sm:text-3xl font-extrabold text-blue-700 tabular-nums">
                        +${formatKrwWon(calc.monthlyAfterTax)}
                    </span>
                    <span class="text-xs font-bold text-blue-600 bg-white/80 px-2 py-0.5 rounded-md border border-blue-100">
                        세후 실수령 예상
                    </span>
                </div>
                <p class="text-[11px] text-slate-500 mt-2.5 leading-relaxed">
                    ${escapeInterestHtml(rateConditionNote)}
                </p>
            </div>
        </div>
    `;
}

window.loadInterestRates = loadInterestRates;
window.isInterestRateAccount = isInterestRateAccount;
window.getInterestRateForAccount = getInterestRateForAccount;
window.calculateExpectedInterest = calculateExpectedInterest;
window.syncRightPanelInterestMode = syncRightPanelInterestMode;
window.renderExpectedInterestView = renderExpectedInterestView;
