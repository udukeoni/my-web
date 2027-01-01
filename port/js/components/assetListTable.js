// port/js/components/assetListTable.js
const BASE_FIXED_TRADE_ID = 0;

function escapeHtmlCell(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

let currentPage = 1;
let pageSize = 10;
let currentViewType = 'HOLDINGS';
let currentDataList = [];

let isRebalanceExpanded = false;
let isTargetWeightEditMode = false;

let isMobileDetailAltMode = false;

// 모바일 툴팁 타이머 전역 관리
let mobileTooltipTimer = null;

function hideMobileTooltip() {
    const existing = document.getElementById('mobileRebalanceTooltip');
    if (existing) existing.remove();
    if (mobileTooltipTimer) {
        clearTimeout(mobileTooltipTimer);
        mobileTooltipTimer = null;
    }
}

function showMobileTooltip(triggerElem, text) {
    hideMobileTooltip();
    if (!text) return;

    const tooltip = document.createElement('div');
    tooltip.id = 'mobileRebalanceTooltip';
    tooltip.className = 'fixed z-[9999] bg-slate-900/95 text-white text-[11px] font-medium py-1.5 px-3 rounded-lg shadow-xl pointer-events-none transition-all duration-200 border border-slate-700/60 max-w-[260px] text-center leading-snug animate-in fade-in zoom-in-95';
    tooltip.textContent = text;
    document.body.appendChild(tooltip);

    const rect = triggerElem.getBoundingClientRect();
    const tooltipRect = tooltip.getBoundingClientRect();

    let left = rect.left + (rect.width / 2) - (tooltipRect.width / 2);
    let top = rect.top - tooltipRect.height - 6;

    // 화면 좌우 넘침 방지
    if (left < 10) left = 10;
    if (left + tooltipRect.width > window.innerWidth - 10) {
        left = window.innerWidth - tooltipRect.width - 10;
    }

    // 화면 상단 넘침 시 아래에 표시
    if (top < 10) {
        top = rect.bottom + 6;
    }

    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;

    // 3초 후 자동 소멸
    mobileTooltipTimer = setTimeout(() => {
        hideMobileTooltip();
    }, 3000);
}

// 화면 다른 곳 터치/클릭 시 툴팁 닫기
if (typeof window !== 'undefined' && !window.__mobileTooltipBound) {
    window.__mobileTooltipBound = true;
    document.addEventListener('touchstart', (e) => {
        if (!e.target.closest('.mobile-rebalance-status-badge')) {
            hideMobileTooltip();
        }
    }, { passive: true });
    document.addEventListener('click', (e) => {
        if (!e.target.closest('.mobile-rebalance-status-badge')) {
            hideMobileTooltip();
        }
    });
}

const REBALANCE_ELIGIBLE_TYPES = ['일반계좌', 'ISA', '연금저축', 'IRP', '해외주식'];

function normalizeAccountType(accountType) {
    const raw = String(accountType || '').trim();
    if (raw === '일반위탁') return '일반계좌';
    if (raw === 'ISA(절세)') return 'ISA';
    if (raw === '해외주식계좌') return '해외주식';
    return raw;
}

function isRebalanceSupportedAccount(accId) {
    const acc = accId || (typeof currentAccount !== 'undefined' ? currentAccount : 'ALL');
    if (!acc || acc === 'ALL') return false;

    const accountsList = (typeof cachedAccounts !== 'undefined' && Array.isArray(cachedAccounts))
        ? cachedAccounts
        : [];
    const accountObj = accountsList.find(a => a.account_id === acc);

    if (accountObj) {
        const broker = String(accountObj.broker || '').trim();
        const normalizedType = normalizeAccountType(accountObj.account_type);

        // 은행, 저축은행 계좌는 리밸런싱 제외 (CMA와 동일한 단순 상세 구조 유지)
        if (broker === '은행' || broker === '저축은행' || broker.includes('은행')) {
            return false;
        }

        // 증권사 투자 계좌(일반계좌/일반위탁, ISA/ISA(절세), 연금저축, IRP)만 리밸런싱 지원
        return REBALANCE_ELIGIBLE_TYPES.includes(normalizedType);
    }

    // fallback: 계좌 메타데이터 미로드 시 기존 계좌 하위 호환
    return acc === 'MIRAE_PENSION' ||
           acc === 'SAMSUNG_ISA' ||
           acc === 'MIRAE_01' || acc === '미래에셋' ||
           acc === 'SAMSUNG_GEN' || acc === '삼성-일반' ||
           acc === 'SAMSUNG_PENSION' || acc === '삼성-연금저축';
}

// 동일 ticker 중복 집계 방지 단일 합산 헬퍼
function calculateTotalTargetWeight() {
    const mobileContainer = document.getElementById('mobileCardList');
    const tableContainer = document.getElementById('tableBody');
    
    let inputs = [];
    if (mobileContainer && window.getComputedStyle(mobileContainer).display !== 'none') {
        inputs = mobileContainer.querySelectorAll('.target-weight-input');
    }
    if (!inputs || inputs.length === 0) {
        if (tableContainer) {
            inputs = tableContainer.querySelectorAll('.target-weight-input');
        }
    }
    if (!inputs || inputs.length === 0) {
        inputs = document.querySelectorAll('.target-weight-input');
    }

    let total = 0;
    if (inputs.length > 0) {
        const tickerMap = new Map();
        inputs.forEach(inp => {
            const ticker = inp.dataset.ticker || Math.random().toString();
            const val = parseFloat(inp.value);
            if (!isNaN(val)) {
                tickerMap.set(ticker, val);
            }
        });
        tickerMap.forEach(val => {
            total += val;
        });
    } else {
        currentDataList.forEach(item => {
            const val = parseFloat(item.target_weight);
            if (!isNaN(val)) total += val;
        });
    }
    return parseFloat(total.toFixed(1));
}

function updateTargetHeaderLiveSum() {
    const total = calculateTotalTargetWeight();

    const btn = document.getElementById('btnToggleTargetEdit');
    if (btn && isTargetWeightEditMode) {
        btn.textContent = `목표비중(${total})`;
        if (Math.abs(total - 100) < 0.05) {
            btn.className = 'py-2 px-2 text-right cursor-pointer transition select-none bg-emerald-200 text-emerald-950 font-black ring-1 ring-inset ring-emerald-500';
            btn.title = `합계: ${total}% (클릭 시 비중 저장 및 적용)`;
        } else {
            btn.className = 'py-2 px-2 text-right cursor-pointer transition select-none bg-amber-200 text-amber-950 font-black ring-1 ring-inset ring-amber-500';
            btn.title = `현재 합계: ${total}% (100%에 맞춰 조절 후 클릭하여 저장)`;
        }
    }

    const mobileSaveBtn = document.getElementById('btnMobileSaveTargetWeight');
    const mobileSumSpan = document.getElementById('mobileTargetWeightSum');
    if (mobileSumSpan) mobileSumSpan.textContent = `${total}%`;
    if (mobileSaveBtn) {
        if (Math.abs(total - 100) < 0.05) {
            mobileSaveBtn.className = 'w-full py-2 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs flex items-center justify-between shadow-sm active:scale-95 transition';
            mobileSaveBtn.disabled = false;
        } else {
            mobileSaveBtn.className = 'w-full py-2 px-3 rounded-lg bg-amber-500 hover:bg-amber-600 text-white font-bold text-xs flex items-center justify-between shadow-sm active:scale-95 transition';
            mobileSaveBtn.disabled = false;
        }
    }
}

function calculateSmartRebalance(items) {
    let totalNetWorth = 0;
    if (typeof cachedSummary !== 'undefined' && cachedSummary && cachedSummary.netWorth) {
        totalNetWorth = Number(cachedSummary.netWorth);
    } else {
        totalNetWorth = items.reduce((sum, item) => sum + (Number(item.eval_amount) || 0), 0);
    }

    const buyCandidates = [];

    const activeCur = (typeof getAccountCurrency === 'function') ? getAccountCurrency() : 'KRW';
    const roundDiff = (v) => activeCur === 'USD' ? Number(Number(v || 0).toFixed(2)) : Math.round(Number(v || 0));

    items.forEach(item => {
        const hasTarget = (item.target_weight !== null && item.target_weight !== undefined && !isNaN(item.target_weight) && Number(item.target_weight) > 0);
        const targetW = hasTarget ? Number(item.target_weight) : null;
        const dynamicBandMin = targetW !== null ? Number((targetW * 0.8).toFixed(2)) : null;
        const dynamicBandMax = targetW !== null ? Number((targetW * 1.2).toFixed(2)) : null;
        const curWeight = Number(item.weight) || 0;
        const curEval = Number(item.eval_amount) || 0;
        const profitAmt = Number(item.profit_amount || 0);

        let initialStatus = '-';

        if (targetW !== null && dynamicBandMin !== null && dynamicBandMax !== null) {
            if (curWeight < dynamicBandMin) {
                initialStatus = '매수';
            } else if (curWeight > dynamicBandMax) {
                if (item.isCash || profitAmt >= 0) {
                    initialStatus = '매도';
                } else {
                    initialStatus = '유지';
                }
            } else {
                initialStatus = '유지';
            }
        }

        item._calculatedStatus = initialStatus;
        item._buyPriority = null;
        item._rescueCost = 0;
        item._rescueShares = 0;
        item._sellExcessCost = 0;
        item._sellExcessShares = 0;

        // 💡 밴드하한 복귀 최소매수필요액 및 최소매수주수
        if (initialStatus === '매수' && dynamicBandMin !== null) {
            const minRequiredEval = totalNetWorth * (dynamicBandMin / 100.0);
            const rescueCost = Math.max(0, roundDiff(minRequiredEval - curEval));
            item._rescueCost = rescueCost;

            if (!item.isCash && item.current_price > 0) {
                item._rescueShares = Math.ceil(rescueCost / item.current_price);
            } else {
                item._rescueShares = 0;
            }
            buyCandidates.push(item);
        }

        // 💡 밴드상한 복귀 최소매도액 및 최소매도주수
        if (initialStatus === '매도' && dynamicBandMax !== null) {
            const maxAllowedEval = totalNetWorth * (dynamicBandMax / 100.0);
            const excessCost = Math.max(0, roundDiff(curEval - maxAllowedEval));
            item._sellExcessCost = excessCost;

            if (!item.isCash && item.current_price > 0) {
                item._sellExcessShares = Math.ceil(excessCost / item.current_price);
            } else {
                item._sellExcessShares = 0;
            }
        }
    });

    buyCandidates.sort((a, b) => a._rescueCost - b._rescueCost);

    buyCandidates.forEach((item, idx) => {
        item._buyPriority = idx + 1;
    });
}

function renderDataTable(viewType, dataList) {
    const thead = document.getElementById('tableHead');
    const tbody = document.getElementById('tableBody');
    const mobileList = document.getElementById('mobileCardList');
    const badge = document.getElementById('dataCountBadge');
    const title = document.getElementById('tableTitle');

    if (!thead || !tbody || !mobileList) return;

    if (currentViewType !== viewType) {
        currentPage = 1;
        currentViewType = viewType;
        isRebalanceExpanded = false;
        isTargetWeightEditMode = false;
    }
    pageSize = 10;
    currentDataList = dataList || [];

    const headerContainer = title ? title.closest('.flex.items-center.justify-between') : null;
    let btnOpenModal = document.getElementById('btnOpenTxModal');
    if (headerContainer && !btnOpenModal) {
        btnOpenModal = document.createElement('button');
        btnOpenModal.id = 'btnOpenTxModal';
        btnOpenModal.type = 'button';
        btnOpenModal.className = 'hidden items-center gap-1.5 px-2.5 py-1 bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-bold rounded-md transition shadow-sm active:scale-95';
        btnOpenModal.innerHTML = '<i class="fa-solid fa-plus text-[10px]"></i> 거래내역 입력';
        headerContainer.appendChild(btnOpenModal);
    }

    if (viewType === 'HOLDINGS') {
        const selectedAcc = (typeof currentAccount !== 'undefined') ? currentAccount : 'ALL';
        const isSupported = isRebalanceSupportedAccount(selectedAcc);
        if (!isSupported) {
            isRebalanceExpanded = false;
            isTargetWeightEditMode = false;
        }
        const showWideRebalance = isSupported && isRebalanceExpanded;

        if (title) title.textContent = showWideRebalance ? '밴드리밸런싱' : '보유종목상세';

        if (badge) {
            const countText = `${currentDataList.length}종목`;
            if (isSupported) {
                const iconHtml = showWideRebalance 
                    ? '<svg class="w-3 h-3 ml-1" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>' 
                    : '<svg class="w-3 h-3 ml-1" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>';
                const actionTitle = showWideRebalance ? '기본 종목 상세로 축소' : '자산배분 밴드리밸런싱 모드로 확장';
                
                badge.innerHTML = `
                    <span>${countText}</span>
                    <button type="button" id="btnBadgeToggleRebalance" title="${actionTitle}" class="ml-1 px-1.5 py-0.5 rounded bg-blue-100 hover:bg-blue-200 text-blue-700 font-bold text-[10px] inline-flex items-center active:scale-95 transition">
                        ${iconHtml}
                    </button>
                `;

                const btnBadge = badge.querySelector('#btnBadgeToggleRebalance');
                if (btnBadge) {
                    btnBadge.addEventListener('click', (e) => {
                        e.stopPropagation();
                        isRebalanceExpanded = !isRebalanceExpanded;
                        if (!isRebalanceExpanded) isTargetWeightEditMode = false;
                        renderDataTable('HOLDINGS', currentDataList);
                    });
                }
            } else {
                badge.textContent = countText;
            }
        }

        if (btnOpenModal) {
            btnOpenModal.classList.add('hidden');
            btnOpenModal.classList.remove('inline-flex');
        }

        if (showWideRebalance) {
            const initialTotal = calculateTotalTargetWeight();
            const targetWeightBtnTitle = isTargetWeightEditMode ? `합계: ${initialTotal}% (클릭 시 비중 저장 및 적용)` : '클릭 시 목표비중 설정/수정';
            
            let targetHeaderBg = 'bg-emerald-50/80 hover:bg-emerald-100 text-emerald-900';
            let targetHeaderText = '목표비중';

            if (isTargetWeightEditMode) {
                targetHeaderText = `목표비중(${initialTotal})`;
                if (Math.abs(initialTotal - 100) < 0.05) {
                    targetHeaderBg = 'bg-emerald-200 text-emerald-950 font-black ring-1 ring-inset ring-emerald-500';
                } else {
                    targetHeaderBg = 'bg-amber-200 text-amber-950 font-black ring-1 ring-inset ring-amber-500';
                }
            }

            thead.innerHTML = `
                <tr class="bg-slate-100 text-slate-700 text-[11px] font-bold border-b border-slate-200 select-none whitespace-nowrap">
                  <th class="py-2 px-3 text-left">종목명</th>
                  <th class="py-2 px-2 text-center">코드</th>
                  <th class="py-2 px-2.5 text-right bg-slate-200/40">매입금액</th>
                  <th class="py-2 px-2.5 text-right">평균단가</th>
                  <th class="py-2 px-2.5 text-right">수량</th>
                  <th class="py-2 px-2.5 text-right">현재가</th>
                  <th class="py-2 px-3 text-right bg-slate-200/50">평가금액</th>
                  <th class="py-2 px-3 text-right">평가손익</th>
                  <th class="py-2 px-2.5 text-right">수익률</th>
                  <th id="thToggleRebalance" title="클릭 시 기본 테이블로 축소" class="py-2 px-2.5 text-right bg-blue-100 hover:bg-blue-200 text-blue-900 border-l border-blue-200 cursor-pointer transition select-none">
                    <span class="inline-flex items-center justify-end gap-1">현재비중 <svg class="w-2.5 h-2.5 opacity-75" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg></span>
                  </th>
                  <th id="btnToggleTargetEdit" title="${targetWeightBtnTitle}" class="py-2 px-2 text-right cursor-pointer transition select-none ${targetHeaderBg}">
                    ${targetHeaderText}
                  </th>
                  <th class="py-2 px-2 text-right text-slate-500">밴드하한</th>
                  <th class="py-2 px-2 text-right text-slate-500">밴드상한</th>
                  <th class="py-2 px-2.5 text-center bg-slate-200/60">상태 확인</th>
                  <th class="py-2 px-3 text-right bg-slate-50 text-slate-700 border-l border-slate-200">매수/매도액</th>
                  <th class="py-2 px-2.5 text-right bg-slate-50 text-slate-700">조정 주식 수</th>
                </tr>
            `;

            const btnToggleTargetEdit = thead.querySelector('#btnToggleTargetEdit');
            if (btnToggleTargetEdit) {
                btnToggleTargetEdit.addEventListener('click', async (e) => {
                    e.stopPropagation();
                    if (!isTargetWeightEditMode) {
                        isTargetWeightEditMode = true;
                        renderDataTable('HOLDINGS', currentDataList);
                    } else {
                        await saveTargetWeightsAndRecalculate();
                    }
                });
            }

        } else {
            const weightHeaderHtml = isSupported 
                ? `<th id="thToggleRebalance" title="클릭 시 자산배분 밴드리밸런싱 분석 확장" class="py-2.5 pl-2.5 pr-4 text-right bg-blue-50/80 hover:bg-blue-100 text-blue-800 cursor-pointer transition select-none min-w-[68px]">
                    <span class="inline-flex items-center justify-end gap-1">비중 <svg class="w-3 h-3 opacity-75" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg></span>
                   </th>`
                : `<th class="py-2.5 pl-2.5 pr-4 text-right bg-blue-50/60 text-blue-800 min-w-[68px]">비중</th>`;

            thead.innerHTML = `
                <tr class="bg-slate-100 text-slate-700 text-xs font-bold border-b border-slate-200 select-none whitespace-nowrap">
                  <th class="py-2.5 pl-4 pr-2 text-left min-w-[180px]">종목명</th>
                  <th class="py-2.5 px-2 text-center w-[72px]">코드</th>
                  <th class="py-2.5 px-2.5 text-right bg-slate-200/40 min-w-[104px]">매입금액</th>
                  <th class="py-2.5 px-2.5 text-right min-w-[88px]">평균단가</th>
                  <th class="py-2.5 px-2 text-right min-w-[60px]">수량</th>
                  <th class="py-2.5 px-2.5 text-right min-w-[88px]">현재가</th>
                  <th class="py-2.5 px-3 text-right bg-slate-200/50 min-w-[108px]">평가금액</th>
                  <th class="py-2.5 px-3 text-right min-w-[108px]">평가손익</th>
                  <th class="py-2.5 px-2.5 text-right min-w-[80px]">수익률</th>
                  ${weightHeaderHtml}
                </tr>
            `;
        }

        const toggleBtn = thead.querySelector('#thToggleRebalance');
        if (toggleBtn) {
            toggleBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                isRebalanceExpanded = !isRebalanceExpanded;
                if (!isRebalanceExpanded) isTargetWeightEditMode = false;
                renderDataTable('HOLDINGS', currentDataList);
            });
        }

    } else {
        const titles = {
            ALL_LOGS: '전체 거래 내역',
            TRADE: '매수 / 매도 내역',
            DIVIDEND: '분배금 내역',
            TRANSFER: '입금 / 출금 / 이자 내역'
        };
        if (title) title.textContent = titles[viewType] || '원장 거래 내역';
        if (badge) badge.textContent = `${currentDataList.length}건`;

        if (btnOpenModal) {
            btnOpenModal.classList.remove('hidden');
            btnOpenModal.classList.add('inline-flex');
        }

        if (viewType === 'DIVIDEND') {
            thead.innerHTML = `
                <tr class="bg-slate-100 text-slate-700 text-[11px] font-bold border-b border-slate-200 select-none whitespace-nowrap">
                  <th class="py-2 px-3 text-left w-[100px]">거래일자</th>
                  <th class="py-2 px-2.5 text-left w-[110px]">계좌</th>
                  <th class="py-2 px-2 text-center w-[72px]">구분</th>
                  <th class="py-2 px-3 text-left min-w-[180px]">종목</th>
                  <th class="py-2 px-3 text-right w-[110px]">정산금액</th>
                  <th class="py-2 px-3 text-right w-[84px]">세금</th>
                  <th class="py-2 px-3 text-left min-w-[200px]">메모</th>
                </tr>
            `;
        } else {
            thead.innerHTML = `
                <tr class="bg-slate-100 text-slate-700 text-[11px] font-bold border-b border-slate-200 select-none whitespace-nowrap">
                  <th class="py-2 px-3 text-left">거래일자</th>
                  <th class="py-2 px-2.5 text-left">계좌</th>
                  <th class="py-2 px-2 text-center">구분</th>
                  <th class="py-2 px-3 text-left">종목</th>
                  <th class="py-2 px-2.5 text-right">수량</th>
                  <th class="py-2 px-2.5 text-right">단가</th>
                  <th class="py-2 px-3 text-right">정산금액</th>
                  <th class="py-2 px-2.5 text-right">세금</th>
                  <th class="py-2 px-3 text-left">메모</th>
                </tr>
            `;
        }
    }

    renderPaginatedRows();
    updatePaginationControls();

    if (isTargetWeightEditMode) {
        const inputs = document.querySelectorAll('.target-weight-input');
        inputs.forEach(inp => {
            inp.addEventListener('input', () => {
                updateTargetHeaderLiveSum();
            });
        });
        updateTargetHeaderLiveSum();
    }
}

async function saveTargetWeightsAndRecalculate() {
    const mobileContainer = document.getElementById('mobileCardList');
    const tableContainer = document.getElementById('tableBody');
    
    let inputs = [];
    if (mobileContainer && window.getComputedStyle(mobileContainer).display !== 'none') {
        inputs = mobileContainer.querySelectorAll('.target-weight-input');
    }
    if (!inputs || inputs.length === 0) {
        if (tableContainer) {
            inputs = tableContainer.querySelectorAll('.target-weight-input');
        }
    }
    if (!inputs || inputs.length === 0) {
        inputs = document.querySelectorAll('.target-weight-input');
    }

    const updates = [];
    const updatedMap = new Map();

    inputs.forEach(input => {
        const ticker = input.dataset.ticker;
        const val = parseFloat(input.value);
        if (ticker && !isNaN(val) && val >= 0) {
            if (!updatedMap.has(ticker)) {
                updates.push({ ticker, target_weight: val });
                updatedMap.set(ticker, val);
            }
        }
    });

    const activeAccount = (typeof currentAccount !== 'undefined') ? currentAccount : 'SAMSUNG_ISA';

    try {
        const res = await fetch('/api/rebalance', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                account_id: activeAccount,
                updates: updates
            })
        });
        const result = await res.json();
        if (!result.success) throw new Error(result.error || '목표비중 저장 실패');

        let totalNetWorth = 0;
        if (typeof cachedSummary !== 'undefined' && cachedSummary && cachedSummary.netWorth) {
            totalNetWorth = Number(cachedSummary.netWorth);
        } else {
            totalNetWorth = currentDataList.reduce((sum, item) => sum + (Number(item.eval_amount) || 0), 0);
        }

        currentDataList.forEach(item => {
            if (updatedMap.has(item.ticker)) {
                const newTarget = updatedMap.get(item.ticker);
                const newBandMin = Number((newTarget * 0.8).toFixed(2));
                const newBandMax = Number((newTarget * 1.2).toFixed(2));
                const currentEval = Number(item.eval_amount) || 0;

                const activeCur = (typeof getAccountCurrency === 'function') ? getAccountCurrency(activeAccount) : 'KRW';
                const targetEval = totalNetWorth * (newTarget / 100);
                const diffAmount = activeCur === 'USD'
                    ? Number((targetEval - currentEval).toFixed(2))
                    : Math.round(targetEval - currentEval);
                let adjustShares = 0;
                if (!item.isCash && item.current_price > 0) {
                    adjustShares = Math.round(diffAmount / item.current_price);
                }

                item.target_weight = newTarget;
                item.band_min = newBandMin;
                item.band_max = newBandMax;
                item.diff_amount = diffAmount;
                item.adjust_shares = adjustShares;
            }
        });

        isTargetWeightEditMode = false;
        renderDataTable('HOLDINGS', currentDataList);

    } catch (err) {
        alert('목표비중 수정 중 오류가 발생했습니다: ' + err.message);
    }
}

function renderPaginatedRows() {
    const tbody = document.getElementById('tableBody');
    const mobileList = document.getElementById('mobileCardList');
    if (!tbody || !mobileList) return;

    if (!currentDataList || currentDataList.length === 0) {
        tbody.innerHTML = `<tr><td colspan="16" class="py-8 text-center text-slate-400 text-xs">데이터가 없습니다.</td></tr>`;
        mobileList.innerHTML = `<div class="py-8 text-center text-slate-400 text-xs">데이터가 없습니다.</div>`;
        return;
    }

    const totalPages = Math.ceil(currentDataList.length / pageSize) || 1;
    if (currentPage > totalPages) currentPage = 1;

    const startIndex = (currentPage - 1) * pageSize;
    const pageItems = currentDataList.slice(startIndex, startIndex + pageSize);

    if (currentViewType === 'HOLDINGS') {
        const selectedAcc = (typeof currentAccount !== 'undefined') ? currentAccount : 'ALL';
        const isSupported = isRebalanceSupportedAccount(selectedAcc);

        const resolveHoldingDisplay = (item, itemCur) => {
            const fmtCur = (v, cur = itemCur, showSign = false, convertUsd = true) => (typeof formatMoney === 'function')
                ? formatMoney(v, cur, { showSign, convertUsd })
                : ((showSign && v >= 0 ? '+' : '') + '₩' + Number(v || 0).toLocaleString());

            const mode = (typeof getUsdDisplayMode === 'function') ? getUsdDisplayMode() : 'USD';
            const fx = (typeof getActiveUsdKrwRate === 'function') ? Number(getActiveUsdKrwRate() || 0) : 0;
            const hasBuyKrw = item.buy_amount_krw !== undefined && item.buy_amount_krw !== null && Number.isFinite(Number(item.buy_amount_krw));
            const useBuyKrw = !item.isCash && itemCur === 'USD' && mode === 'KRW' && hasBuyKrw && fx > 0;

            if (!useBuyKrw) {
                const profitAmount = Number(item.profit_amount || 0);
                return {
                    buyText: fmtCur(item.buy_amount || 0),
                    avgText: fmtCur(item.avg_buy_price || 0),
                    priceText: fmtCur(item.current_price),
                    evalText: fmtCur(item.eval_amount),
                    profitText: item.isCash ? fmtCur(0) : fmtCur(profitAmount, itemCur, true),
                    profitRate: item.profit_rate,
                    isPositive: profitAmount >= 0
                };
            }

            const qty = Number(item.quantity) || 0;
            const buyKrw = Math.round(Number(item.buy_amount_krw));
            const avgKrw = qty > 0 ? Math.round(buyKrw / qty) : Math.round((Number(item.avg_buy_price) || 0) * fx);
            const evalKrw = Math.round((Number(item.eval_amount) || 0) * fx);
            const profitKrw = evalKrw - buyKrw;
            const profitRateKrw = buyKrw > 0 ? Number(((profitKrw * 100) / buyKrw).toFixed(2)) : 0;

            return {
                buyText: fmtCur(buyKrw, 'KRW', false, false),
                avgText: fmtCur(avgKrw, 'KRW', false, false),
                priceText: fmtCur(item.current_price),
                evalText: fmtCur(evalKrw, 'KRW', false, false),
                profitText: fmtCur(profitKrw, 'KRW', true, false),
                profitRate: profitRateKrw,
                isPositive: profitKrw >= 0
            };
        };

        if (isSupported && isRebalanceExpanded) {
            calculateSmartRebalance(currentDataList);

            // PC 테이블 행 렌더링
            tbody.innerHTML = pageItems.map(item => {
                const itemCur = item.currency || ((typeof getAccountCurrency === 'function') ? getAccountCurrency(item.account_id) : 'KRW');
                const fmt = (v, showSign = false) => (typeof formatMoney === 'function')
                    ? formatMoney(v, itemCur, { showSign })
                    : ((showSign && v >= 0 ? '+' : '') + '₩' + Number(v || 0).toLocaleString());

                const disp = resolveHoldingDisplay(item, itemCur);
                const profitColor = disp.isPositive ? 'text-red-600' : 'text-blue-600';
                const sign = disp.isPositive ? '+' : '';

                const hasTarget = (item.target_weight !== null && item.target_weight !== undefined && !isNaN(item.target_weight) && Number(item.target_weight) > 0);
                const targetW = hasTarget ? Number(item.target_weight) : null;
                const dynamicBandMin = targetW !== null ? Number((targetW * 0.8).toFixed(2)) : null;
                const dynamicBandMax = targetW !== null ? Number((targetW * 1.2).toFixed(2)) : null;

                const calculatedStatus = item._calculatedStatus || '-';
                const buyPriority = item._buyPriority;

                // 💡 [PC 툴팁] 매수 시 최소필요액 + 주수, 매도 시 최소매도액 + 주수
                let statusBadge = '<span class="text-slate-400 font-bold">-</span>';
                if (calculatedStatus === '유지') {
                    statusBadge = '<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">✅ 유지</span>';
                } else if (calculatedStatus === '매수') {
                    const priorityText = buyPriority ? `🔵 매수 ${buyPriority}` : '🔵 매수';
                    const buySharesText = (!item.isCash && item._rescueShares > 0) ? ` (최소 ${item._rescueShares.toLocaleString()}주)` : '';
                    const rescueTip = item._rescueCost ? ` title="밴드하한 복귀 최소필요액: ${fmt(item._rescueCost)}${buySharesText}"` : '';
                    statusBadge = `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200 animate-pulse cursor-help"${rescueTip}>${priorityText}</span>`;
                } else if (calculatedStatus === '매도') {
                    const sellSharesText = (!item.isCash && item._sellExcessShares > 0) ? ` (최소 ${item._sellExcessShares.toLocaleString()}주)` : '';
                    const sellTip = item._sellExcessCost ? ` title="밴드상한 복귀 최소매도액: ${fmt(item._sellExcessCost)}${sellSharesText}"` : '';
                    statusBadge = `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-rose-50 text-rose-700 border border-rose-200 animate-pulse cursor-help"${sellTip}>🔴 매도</span>`;
                }

                let diffText = fmt(0);
                let adjText = '-';

                if (hasTarget) {
                    const diffAmt = Number(item.diff_amount || 0);
                    diffText = diffAmt !== 0 ? fmt(diffAmt, true) : fmt(0);

                    const adjShares = Number(item.adjust_shares || 0);
                    if (!item.isCash && item.current_price > 0) {
                        if (adjShares > 0) adjText = `+${adjShares.toLocaleString()}주`;
                        else if (adjShares < 0) adjText = `-${Math.abs(adjShares).toLocaleString()}주`;
                        else adjText = '0주';
                    }
                }

                let targetWeightDisplay = '';
                if (isTargetWeightEditMode) {
                    const currentTargetVal = targetW !== null ? targetW : '';
                    targetWeightDisplay = `
                        <div class="inline-flex items-center justify-end">
                          <input type="number" step="0.1" min="0" max="100" 
                                 data-ticker="${item.ticker}" 
                                 value="${currentTargetVal}" 
                                 placeholder="0"
                                 class="target-weight-input w-11 border border-emerald-400 rounded px-1 py-0.5 text-right font-mono tabular-nums font-bold text-emerald-900 bg-white focus:outline-none focus:ring-1 focus:ring-emerald-500 text-xs" />
                          <span class="text-emerald-700 font-bold ml-0.5">%</span>
                        </div>
                    `;
                } else {
                    targetWeightDisplay = targetW !== null ? `${targetW}%` : '-';
                }

                const displayBandMinText = dynamicBandMin !== null ? dynamicBandMin.toFixed(2) + '%' : '-';
                const displayBandMaxText = dynamicBandMax !== null ? dynamicBandMax.toFixed(2) + '%' : '-';

                return `
                    <tr ${!item.isCash ? `data-live-ticker="${item.ticker}"` : ''} class="hover:bg-blue-50/40 transition-colors border-b border-slate-100 text-xs leading-snug whitespace-nowrap">
                      <td class="py-2 px-3 font-semibold text-slate-900">${item.asset_name}</td>
                      <td class="py-2 px-2 text-center font-mono tabular-nums text-[10px] text-slate-400">${item.ticker}</td>
                      <td class="py-2 px-2.5 text-right font-mono tabular-nums text-slate-600 bg-slate-50/50">${disp.buyText}</td>
                      <td class="py-2 px-2.5 text-right font-mono tabular-nums text-slate-600">${disp.avgText}</td>
                      <td class="py-2 px-2 text-right font-mono tabular-nums text-slate-700">${item.isCash ? '1' : (typeof formatQuantity === 'function' ? formatQuantity(item.quantity) : Number(item.quantity).toLocaleString('en-US', { maximumFractionDigits: 6 }))}</td>
                      <td class="py-2 px-2.5 text-right font-mono tabular-nums font-medium text-slate-800">${disp.priceText}</td>
                      <td class="py-2 px-3 text-right font-mono tabular-nums font-bold text-slate-900 bg-slate-50/70">${disp.evalText}</td>
                      <td class="py-2 px-3 text-right font-mono tabular-nums font-semibold ${profitColor}">${disp.profitText}</td>
                      <td class="py-2 px-2.5 text-right font-mono tabular-nums font-bold ${profitColor}">${item.isCash ? '0.00%' : `${sign}${disp.profitRate}%`}</td>
                      <td class="py-2 px-2.5 text-right font-mono tabular-nums font-bold text-slate-800 bg-slate-50/40 border-l border-slate-200/60">${item.weight}%</td>
                      <td class="py-2 px-2 text-right font-mono tabular-nums font-bold text-emerald-700 bg-emerald-50/30">${targetWeightDisplay}</td>
                      <td class="py-2 px-2 text-right font-mono tabular-nums text-slate-500">${displayBandMinText}</td>
                      <td class="py-2 px-2 text-right font-mono tabular-nums text-slate-500">${displayBandMaxText}</td>
                      <td class="py-2 px-2.5 text-center bg-slate-50/60">${statusBadge}</td>
                      <td class="py-2 px-3 text-right font-mono tabular-nums font-medium text-slate-500 border-l border-slate-100">${diffText}</td>
                      <td class="py-2 px-2.5 text-right font-mono tabular-nums font-medium text-slate-500">${adjText}</td>
                    </tr>
                `;
            }).join('');

            // 모바일 밴드리밸런싱 카드 뷰
            const initialTotal = calculateTotalTargetWeight();
            let mobileHeaderHtml = '';
            
            if (isTargetWeightEditMode) {
                const isTargetComplete = Math.abs(initialTotal - 100) < 0.05;
                const btnBg = isTargetComplete ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-amber-500 hover:bg-amber-600';
                
                mobileHeaderHtml = `
                    <div class="p-2.5 bg-emerald-50 border border-emerald-200 rounded-xl mb-2 flex flex-col gap-2">
                        <button type="button" id="btnMobileSaveTargetWeight" class="w-full py-2 px-3 rounded-lg ${btnBg} text-white font-bold text-xs flex items-center justify-between shadow-sm active:scale-95 transition">
                            <span class="flex items-center gap-1.5"><i class="fa-solid fa-floppy-disk"></i> 목표비중 저장 및 적용</span>
                            <span id="mobileTargetWeightSum" class="font-mono bg-black/20 px-2 py-0.5 rounded text-[11px]">${initialTotal}%</span>
                        </button>
                    </div>
                `;
            }

            const mobileCardsHtml = pageItems.map(item => {
                const itemCur = item.currency || ((typeof getAccountCurrency === 'function') ? getAccountCurrency(item.account_id) : 'KRW');
                const fmt = (v, showSign = false) => (typeof formatMoney === 'function')
                    ? formatMoney(v, itemCur, { showSign })
                    : ((showSign && v >= 0 ? '+' : '') + '₩' + Number(v || 0).toLocaleString());

                const hasTarget = (item.target_weight !== null && item.target_weight !== undefined && !isNaN(item.target_weight) && Number(item.target_weight) > 0);
                const targetW = hasTarget ? Number(item.target_weight) : null;
                const dynamicBandMin = targetW !== null ? Number((targetW * 0.8).toFixed(1)) : 0;
                const dynamicBandMax = targetW !== null ? Number((targetW * 1.2).toFixed(1)) : 0;

                const calculatedStatus = item._calculatedStatus || '-';
                const buyPriority = item._buyPriority;

                // 💡 [모바일 툴팁 데이터 구성]
                let statusBadge = '<span class="text-slate-400 text-[10px] font-bold">-</span>';
                if (calculatedStatus === '유지') {
                    statusBadge = '<span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-50 text-emerald-700">✅ 유지</span>';
                } else if (calculatedStatus === '매수') {
                    const priorityText = buyPriority ? `🔵 매수 ${buyPriority}` : '🔵 매수';
                    const buySharesText = (!item.isCash && item._rescueShares > 0) ? ` (최소 ${item._rescueShares.toLocaleString()}주)` : '';
                    const rescueMsg = item._rescueCost ? `밴드하한 복귀 최소필요액: ${fmt(item._rescueCost)}${buySharesText}` : '';
                    statusBadge = `<button type="button" class="mobile-rebalance-status-badge px-1.5 py-0.5 rounded text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200 active:scale-95 transition cursor-pointer" data-tooltip="${rescueMsg}">${priorityText}</button>`;
                } else if (calculatedStatus === '매도') {
                    const sellSharesText = (!item.isCash && item._sellExcessShares > 0) ? ` (최소 ${item._sellExcessShares.toLocaleString()}주)` : '';
                    const sellMsg = item._sellExcessCost ? `밴드상한 복귀 최소매도액: ${fmt(item._sellExcessCost)}${sellSharesText}` : '';
                    statusBadge = `<button type="button" class="mobile-rebalance-status-badge px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-50 text-rose-700 border border-rose-200 active:scale-95 transition cursor-pointer" data-tooltip="${sellMsg}">🔴 매도</button>`;
                }

                let diffText = fmt(0);
                let adjText = '';
                if (hasTarget) {
                    const diffAmt = Number(item.diff_amount || 0);
                    diffText = diffAmt !== 0 ? fmt(diffAmt, true) : fmt(0);

                    const adjShares = Number(item.adjust_shares || 0);
                    if (!item.isCash && item.current_price > 0) {
                        if (adjShares > 0) adjText = `(+${adjShares.toLocaleString()}주)`;
                        else if (adjShares < 0) adjText = `(-${Math.abs(adjShares).toLocaleString()}주)`;
                    }
                }

                const bandText = hasTarget ? `밴드 ${dynamicBandMin}% ~ ${dynamicBandMax}%` : '밴드 미설정';

                let mobileTargetArea = '';
                if (isTargetWeightEditMode) {
                    const currentTargetVal = targetW !== null ? targetW : '';
                    mobileTargetArea = `
                        <div class="flex items-center gap-1 bg-emerald-50 px-2 py-1 rounded-lg border border-emerald-300">
                            <span class="text-[10px] text-emerald-800 font-bold">목표:</span>
                            <input type="number" step="0.1" min="0" max="100" 
                                   data-ticker="${item.ticker}" 
                                   value="${currentTargetVal}" 
                                   placeholder="0"
                                   class="target-weight-input w-12 border border-emerald-400 rounded px-1 py-0.5 text-right font-mono font-bold text-emerald-950 bg-white focus:outline-none focus:ring-1 focus:ring-emerald-500 text-xs" />
                            <span class="text-[10px] text-emerald-700 font-bold">%</span>
                        </div>
                    `;
                } else {
                    mobileTargetArea = `
                        <button type="button" class="mobile-target-edit-trigger font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 px-2 py-0.5 rounded text-[11px] flex items-center gap-1 transition active:scale-95" title="터치 시 목표비중 편집">
                            <span>목표 ${hasTarget ? item.target_weight + '%' : '-'}</span>
                            <i class="fa-solid fa-pen text-[9px] opacity-60"></i>
                        </button>
                    `;
                }

                return `
                    <div ${!item.isCash ? `data-live-ticker="${item.ticker}"` : ''} class="py-2.5 px-3 bg-white border-b border-slate-100 text-xs">
                        <div class="flex justify-between items-center mb-1.5">
                            <div class="font-bold text-slate-900 truncate max-w-[170px]">${item.asset_name}</div>
                            <div class="flex items-center gap-1.5">
                                <span class="font-mono font-bold text-blue-700 bg-blue-50 px-2 py-0.5 rounded text-[11px]">
                                    ${item.weight}%
                                </span>
                                <div>${statusBadge}</div>
                            </div>
                        </div>
                        <div class="flex justify-between items-center text-[11px] mb-1">
                            <span class="text-slate-500">평가 ${fmt(item.eval_amount)}</span>
                            ${mobileTargetArea}
                        </div>
                        <div class="flex justify-between items-center text-[11px] pt-1 border-t border-slate-50">
                            <span class="text-slate-400">${bandText}</span>
                            <span class="font-medium text-slate-500">조정 ${diffText} ${adjText}</span>
                        </div>
                    </div>
                `;
            }).join('');

            mobileList.innerHTML = mobileHeaderHtml + mobileCardsHtml;

            // 💡 [모바일 배지 터치 이벤트 바인딩]
            const statusBadges = mobileList.querySelectorAll('.mobile-rebalance-status-badge');
            statusBadges.forEach(btn => {
                btn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const tooltipMsg = btn.dataset.tooltip;
                    showMobileTooltip(btn, tooltipMsg);
                });
            });

            const editTriggers = mobileList.querySelectorAll('.mobile-target-edit-trigger');
            editTriggers.forEach(btn => {
                btn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    isTargetWeightEditMode = true;
                    renderDataTable('HOLDINGS', currentDataList);
                });
            });

            const mobileSaveBtn = document.getElementById('btnMobileSaveTargetWeight');
            if (mobileSaveBtn) {
                mobileSaveBtn.addEventListener('click', async (e) => {
                    e.stopPropagation();
                    await saveTargetWeightsAndRecalculate();
                });
            }

        } else {
            tbody.innerHTML = pageItems.map(item => {
                const itemCur = item.currency || ((typeof getAccountCurrency === 'function') ? getAccountCurrency(item.account_id) : 'KRW');
                const disp = resolveHoldingDisplay(item, itemCur);
                const profitColor = disp.isPositive ? 'text-red-600' : 'text-blue-600';
                const sign = disp.isPositive ? '+' : '';

                return `
                    <tr ${!item.isCash ? `data-live-ticker="${item.ticker}"` : ''} class="hover:bg-blue-50/40 transition-colors border-b border-slate-100 text-xs leading-snug whitespace-nowrap">
                      <td class="py-2.5 pl-4 pr-2 font-bold text-slate-900">${item.asset_name}</td>
                      <td class="py-2.5 px-2 text-center font-mono tabular-nums text-[11px] font-medium text-slate-400">${item.ticker}</td>
                      <td class="py-2.5 px-2.5 text-right tabular-nums font-medium text-slate-700 bg-slate-50/40">${disp.buyText}</td>
                      <td class="py-2.5 px-2.5 text-right tabular-nums font-medium text-slate-700">${disp.avgText}</td>
                      <td class="py-2.5 px-2 text-right tabular-nums font-medium text-slate-700">${item.isCash ? '1' : (typeof formatQuantity === 'function' ? formatQuantity(item.quantity) : Number(item.quantity).toLocaleString('en-US', { maximumFractionDigits: 6 }))}</td>
                      <td class="py-2.5 px-2.5 text-right tabular-nums font-semibold text-slate-800">${disp.priceText}</td>
                      <td class="py-2.5 px-3 text-right tabular-nums font-bold text-slate-900 bg-slate-50/60">${disp.evalText}</td>
                      <td class="py-2.5 px-3 text-right tabular-nums font-bold ${profitColor}">${disp.profitText}</td>
                      <td class="py-2.5 px-2.5 text-right tabular-nums font-bold ${profitColor}">${item.isCash ? '0.00%' : `${sign}${disp.profitRate}%`}</td>
                      <td class="py-2.5 pl-2.5 pr-4 text-right tabular-nums font-bold text-slate-800">${item.weight}%</td>
                    </tr>
                `;
            }).join('');

            mobileList.innerHTML = pageItems.map(item => {
                const itemCur = item.currency || ((typeof getAccountCurrency === 'function') ? getAccountCurrency(item.account_id) : 'KRW');
                const disp = resolveHoldingDisplay(item, itemCur);
                const profitColor = disp.isPositive ? 'text-red-500' : 'text-blue-500';
                const sign = disp.isPositive ? '+' : '';

                let priceHtml = '';
                if (!isMobileDetailAltMode) {
                    priceHtml = `<span>매입 ${disp.buyText} · 평가 ${disp.evalText}</span>`;
                } else {
                    const qtyFmt = typeof formatQuantity === 'function' ? formatQuantity(item.quantity) : Number(item.quantity).toLocaleString('en-US', { maximumFractionDigits: 6 });
                    const qtyStr = item.isCash ? '1주' : `${qtyFmt}주`;
                    priceHtml = `<span>평균단가: ${disp.avgText} · 현재가: ${disp.priceText} (${qtyStr})</span>`;
                }

                let profitHtml = '';
                if (item.isCash) {
                    profitHtml = `<span class="font-bold ${profitColor}">+0%</span>`;
                } else if (!isMobileDetailAltMode) {
                    profitHtml = `<span class="font-bold ${profitColor}">${sign}${disp.profitRate}%</span>`;
                } else {
                    profitHtml = `<span class="font-bold ${profitColor}">${disp.profitText}</span>`;
                }

                return `
                    <div ${!item.isCash ? `data-live-ticker="${item.ticker}"` : ''} class="mobile-holding-card-toggle py-2 px-2.5 bg-white border-b border-slate-100 text-xs select-none cursor-pointer active:opacity-75 transition">
                        <div class="flex justify-between items-center mb-1">
                            <div class="font-bold text-slate-900 truncate max-w-[190px]">${item.asset_name}</div>
                            <div class="font-mono font-bold text-slate-800 bg-slate-100 px-2 py-0.5 rounded text-[11px]">${item.weight}%</div>
                        </div>
                        <div class="flex justify-between items-center text-[11px] text-slate-600">
                            <div class="py-0.5">
                                ${priceHtml}
                            </div>
                            <div class="py-0.5">
                                ${profitHtml}
                            </div>
                        </div>
                    </div>
                `;
            }).join('');

            const holdingCards = mobileList.querySelectorAll('.mobile-holding-card-toggle');
            holdingCards.forEach(card => {
                card.addEventListener('click', (e) => {
                    e.stopPropagation();
                    isMobileDetailAltMode = !isMobileDetailAltMode;
                    renderPaginatedRows();
                });
            });
        }

    } else {
        tbody.innerHTML = pageItems.map(item => {
            const itemCur = item.currency || ((typeof getAccountCurrency === 'function') ? getAccountCurrency(item.account_id) : 'KRW');
            const fmt = (v) => (typeof formatMoney === 'function')
                ? formatMoney(v, itemCur)
                : ('₩' + Number(v || 0).toLocaleString());

            let badgeStyle = "bg-slate-100 text-slate-700";
            if (item.trade_type === '매수') badgeStyle = "bg-red-50 text-red-600";
            if (item.trade_type === '매도') badgeStyle = "bg-blue-50 text-blue-600";
            if (item.trade_type === '분배금' || item.trade_type === '배당금') badgeStyle = "bg-emerald-50 text-emerald-600";
            if (item.trade_type === '이자') badgeStyle = "bg-amber-50 text-amber-700";
            if (item.trade_type === '입금') badgeStyle = "bg-purple-50 text-purple-600";
            if (item.trade_type === '출금') badgeStyle = "bg-gray-100 text-gray-600";

            let itemDisplayName = item.display_asset_name || item.ticker;
            if (item.ticker === 'CASH') itemDisplayName = itemCur === 'USD' ? '달러 현금' : '원화 현금';
            else if (item.trade_type === '이자') itemDisplayName = `${item.account_name || item.account_id} 이자`;

            const isTransfer = (item.trade_type === '출금' || item.trade_type === '입금');
            const taxVal = (item.fee !== undefined && item.fee !== null) ? item.fee : (item.tax || 0);
            const taxText = isTransfer ? fmt(0) : (taxVal ? fmt(taxVal) : fmt(0));

            const itemJson = escapeHtmlCell(JSON.stringify(item));
            const safeTradeDate = escapeHtmlCell(item.trade_date || '');
            const safeAccountName = escapeHtmlCell(item.account_name || item.account_id || '');
            const safeTradeType = escapeHtmlCell(item.trade_type || '');
            const safeDisplayName = escapeHtmlCell(itemDisplayName || '');
            const safeMemo = escapeHtmlCell(item.memo || '');

            const isDividendView = (currentViewType === 'DIVIDEND');

            if (isDividendView) {
                return `
                    <tr class="transition border-b border-slate-100 text-xs leading-snug cursor-pointer hover:bg-blue-50/40 tx-editable-row" data-tx="${itemJson}">
                      <td class="py-2 px-3 font-mono tabular-nums text-slate-600 whitespace-nowrap">${safeTradeDate}</td>
                      <td class="py-2 px-2.5 font-medium text-slate-800 whitespace-nowrap">${safeAccountName}</td>
                      <td class="py-2 px-2 text-center whitespace-nowrap">
                        <span class="px-1.5 py-0.5 rounded text-[10px] font-semibold whitespace-nowrap inline-block ${badgeStyle}">${safeTradeType}</span>
                      </td>
                      <td class="py-2 px-3">
                        <div class="font-bold text-slate-900 whitespace-nowrap">${safeDisplayName}</div>
                      </td>
                      <td class="py-2 px-3 text-right font-mono tabular-nums font-bold text-slate-900 whitespace-nowrap">${fmt(item.settle_amount || 0)}</td>
                      <td class="py-2 px-3 text-right font-mono tabular-nums text-slate-500 whitespace-nowrap">${taxText}</td>
                      <td class="py-2 px-3 text-slate-500 max-w-[260px] lg:max-w-[380px] truncate whitespace-nowrap" title="${safeMemo}">${safeMemo || '-'}</td>
                    </tr>
                `;
            }

            return `
                <tr class="transition border-b border-slate-100 text-xs leading-snug cursor-pointer hover:bg-blue-50/40 tx-editable-row" data-tx="${itemJson}">
                  <td class="py-2 px-3 font-mono tabular-nums text-slate-600 whitespace-nowrap">${safeTradeDate}</td>
                  <td class="py-2 px-2.5 font-medium text-slate-800 whitespace-nowrap">${safeAccountName}</td>
                  <td class="py-2 px-2 text-center whitespace-nowrap">
                    <span class="px-1.5 py-0.5 rounded text-[10px] font-semibold whitespace-nowrap inline-block ${badgeStyle}">${safeTradeType}</span>
                  </td>
                  <td class="py-2 px-3">
                    <div class="font-bold text-slate-900 whitespace-nowrap">${safeDisplayName}</div>
                  </td>
                  <td class="py-2 px-2.5 text-right font-mono tabular-nums whitespace-nowrap">${item.quantity ? (typeof formatQuantity === 'function' ? formatQuantity(item.quantity) : Number(item.quantity).toLocaleString('en-US', { maximumFractionDigits: 6 })) : '-'}</td>
                  <td class="py-2 px-2.5 text-right font-mono tabular-nums whitespace-nowrap">${item.unit_price ? fmt(item.unit_price) : '-'}</td>
                  <td class="py-2 px-3 text-right font-mono tabular-nums font-bold text-slate-900 whitespace-nowrap">${fmt(item.settle_amount || 0)}</td>
                  <td class="py-2 px-2.5 text-right font-mono tabular-nums text-slate-500 whitespace-nowrap">${taxText}</td>
                  <td class="py-2 px-3 text-slate-400 truncate max-w-[140px] whitespace-nowrap" title="${safeMemo}">${safeMemo}</td>
                </tr>
            `;
        }).join('');

        mobileList.innerHTML = pageItems.map(item => {
            const itemCur = item.currency || ((typeof getAccountCurrency === 'function') ? getAccountCurrency(item.account_id) : 'KRW');
            const fmt = (v) => (typeof formatMoney === 'function')
                ? formatMoney(v, itemCur)
                : ('₩' + Number(v || 0).toLocaleString());

            let badgeStyle = "bg-slate-100 text-slate-700";
            if (item.trade_type === '매수') badgeStyle = "bg-red-50 text-red-600";
            if (item.trade_type === '매도') badgeStyle = "bg-blue-50 text-blue-600";
            if (item.trade_type === '분배금' || item.trade_type === '배당금') badgeStyle = "bg-emerald-50 text-emerald-600";
            if (item.trade_type === '이자') badgeStyle = "bg-amber-50 text-amber-700";
            if (item.trade_type === '입금') badgeStyle = "bg-purple-50 text-purple-600";
            if (item.trade_type === '출금') badgeStyle = "bg-gray-100 text-gray-600";

            let itemDisplayName = item.display_asset_name || item.ticker;
            if (item.ticker === 'CASH') itemDisplayName = itemCur === 'USD' ? '달러 현금' : '원화 현금';
            else if (item.trade_type === '이자') itemDisplayName = `${item.account_name || item.account_id} 이자`;

            const isTransfer = (item.trade_type === '출금' || item.trade_type === '입금');
            const taxVal = (item.fee !== undefined && item.fee !== null) ? item.fee : (item.tax || 0);
            const mobileTaxText = currentViewType === 'DIVIDEND'
                ? '세금 ' + fmt(taxVal || 0)
                : ((!isTransfer && taxVal) ? '세금 ' + fmt(taxVal) : '');
            const itemJson = escapeHtmlCell(JSON.stringify(item));
            const safeTradeDate = escapeHtmlCell(item.trade_date || '');
            const safeAccountName = escapeHtmlCell(item.account_name || item.account_id || '');
            const safeTradeType = escapeHtmlCell(item.trade_type || '');
            const safeDisplayName = escapeHtmlCell(itemDisplayName || '');
            const safeMemo = escapeHtmlCell(item.memo || '');

            return `
                <div class="py-2 px-2.5 bg-white border-b border-slate-100 text-xs cursor-pointer hover:bg-slate-50 tx-editable-row" data-tx="${itemJson}">
                    <div class="flex justify-between items-center mb-1">
                        <div class="flex items-center gap-1.5">
                            <span class="font-bold text-slate-800">${safeAccountName}</span>
                            <span class="px-1.5 py-0.5 rounded font-bold text-[10px] whitespace-nowrap ${badgeStyle}">${safeTradeType}</span>
                        </div>
                        <div class="font-mono text-slate-400 text-[10px]">${safeTradeDate}</div>
                    </div>
                    <div class="flex justify-between items-center gap-2 font-medium">
                        <span class="font-bold text-slate-900 truncate">${safeDisplayName}</span>
                        <span class="font-mono font-bold text-slate-900 shrink-0">${fmt(item.settle_amount || 0)}</span>
                    </div>
                    <div class="text-[10px] text-slate-400 flex justify-between items-center gap-2 pt-1 border-t border-slate-50 mt-1">
                        <span class="truncate">${safeMemo || '-'}</span>
                        <span class="shrink-0 font-mono">${mobileTaxText}</span>
                    </div>
                </div>
            `;
        }).join('');
    }
}

function updatePaginationControls() {
    const totalPages = Math.ceil(currentDataList.length / pageSize) || 1;
    const select = document.getElementById('selectPage');
    const totalText = document.getElementById('totalPageText');
    const btnPrev = document.getElementById('btnPrevPage');
    const btnNext = document.getElementById('btnNextPage');
    const paginationBar = document.getElementById('paginationBar');

    if (!select || !totalText || !btnPrev || !btnNext) return;

    if (paginationBar) {
        const pageInfoContainer = paginationBar.querySelector('.flex.items-center.gap-1\\.5');
        if (pageInfoContainer) pageInfoContainer.innerHTML = '';
    }

    totalText.textContent = `/ ${totalPages} 페이지`;
    select.innerHTML = '';
    for (let i = 1; i <= totalPages; i++) {
        const opt = document.createElement('option');
        opt.value = i;
        opt.textContent = i;
        if (i === currentPage) opt.selected = true;
        select.appendChild(opt);
    }

    btnPrev.disabled = (currentPage <= 1);
    btnNext.disabled = (currentPage >= totalPages);

    if (!select.dataset.bound) {
        select.dataset.bound = "true";
        select.addEventListener('change', (e) => {
            currentPage = Number(e.target.value);
            renderPaginatedRows();
            updatePaginationControls();
        });

        btnPrev.addEventListener('click', () => {
            if (currentPage > 1) {
                currentPage--;
                renderPaginatedRows();
                updatePaginationControls();
            }
        });

        btnNext.addEventListener('click', () => {
            const maxPage = Math.ceil(currentDataList.length / pageSize) || 1;
            if (currentPage < maxPage) {
                currentPage++;
                renderPaginatedRows();
                updatePaginationControls();
            }
        });
    }
}