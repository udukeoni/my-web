// port/js/anon-portfolio.js
// 익명개미 전용 로컬 포트폴리오 CRUD 및 실시간 시세/환율(읽기 전용) 대시보드

(() => {
    'use strict';

    const ANON_STORAGE_KEY = 'sleepingant_anon_portfolio_v1';
    const ANON_USD_MODE_KEY = 'sleepingant_anon_usd_mode';
    const DEFAULT_FALLBACK_FX = 1350;

    const ACCOUNT_TYPE_OPTIONS_BY_BROKER = {
        '증권사': ['일반계좌', 'ISA', '연금저축', 'IRP', '해외주식', 'CMA'],
        '은행': ['일반예금', '정기예금', '정기적금'],
        '저축은행': ['일반예금', '정기예금', '정기적금']
    };

    let currentAccount = 'ALL';
    let currentView = 'OVERVIEW';
    let currentTxSubTab = 'ALL_LOGS';
    let usdDisplayMode = localStorage.getItem(ANON_USD_MODE_KEY) === 'KRW' ? 'KRW' : 'USD';

    let anonState = loadAnonState();
    let livePriceMap = {};
    let liveFxRate = { rate: DEFAULT_FALLBACK_FX, updatedAtKst: null, fallback: true };
    let allocationChart = null;
    let searchTimer = null;

    function getTodayKstDate() {
        return new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Asia/Seoul',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit'
        }).format(new Date());
    }

    function getKstDateTimeString() {
        const kst = new Date(Date.now() + 9 * 3600 * 1000);
        const pad = (n) => String(n).padStart(2, '0');
        return `${kst.getUTCFullYear()}-${pad(kst.getUTCMonth() + 1)}-${pad(kst.getUTCDate())} ${pad(kst.getUTCHours())}:${pad(kst.getUTCMinutes())}:${pad(kst.getUTCSeconds())}`;
    }

    function normalizeAccountType(rawType) {
        const raw = String(rawType || '').trim();
        if (raw === '일반위탁') return '일반계좌';
        if (raw === 'ISA(절세)') return 'ISA';
        if (raw === '해외주식계좌') return '해외주식';
        return raw || '일반계좌';
    }

    function isUsdAccount(acc) {
        if (!acc) return false;
        if (String(acc.currency || '').toUpperCase() === 'USD') return true;
        return normalizeAccountType(acc.account_type) === '해외주식';
    }

    function createDefaultAnonState() {
        return {
            version: 1,
            updatedAt: getKstDateTimeString(),
            accounts: [
                {
                    account_id: 'ANON_ACC_DEFAULT',
                    account_name: '내 익명 계좌',
                    broker: '증권사',
                    account_type: '일반계좌',
                    currency: 'KRW',
                    cash_balance: 0
                }
            ],
            assets: {},
            trade_logs: []
        };
    }

    function seedDefaultAnonState() {
        const seeded = createDefaultAnonState();
        try {
            localStorage.setItem(ANON_STORAGE_KEY, JSON.stringify(seeded));
        } catch (_) {}
        return seeded;
    }

    function loadAnonState() {
        try {
            const raw = localStorage.getItem(ANON_STORAGE_KEY);
            if (!raw) return seedDefaultAnonState();
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object') return seedDefaultAnonState();

            const accounts = Array.isArray(parsed.accounts) ? parsed.accounts.map((a, idx) => {
                const accountType = normalizeAccountType(a.account_type);
                return {
                    account_id: String(a.account_id || `ANON_ACC_${idx + 1}`).trim(),
                    account_name: String(a.account_name || `익명 계좌 ${idx + 1}`).trim(),
                    broker: String(a.broker || '증권사').trim(),
                    account_type: accountType,
                    currency: accountType === '해외주식' ? 'USD' : 'KRW',
                    cash_balance: Number(a.cash_balance) || 0
                };
            }) : [];

            const tradeLogs = Array.isArray(parsed.trade_logs) ? parsed.trade_logs : [];
            const assets = (parsed.assets && typeof parsed.assets === 'object') ? parsed.assets : {};

            if (accounts.length === 0) {
                const seeded = seedDefaultAnonState();
                seeded.assets = assets;
                seeded.trade_logs = tradeLogs;
                try {
                    localStorage.setItem(ANON_STORAGE_KEY, JSON.stringify(seeded));
                } catch (_) {}
                return seeded;
            }

            return {
                version: 1,
                updatedAt: parsed.updatedAt || getKstDateTimeString(),
                accounts,
                assets,
                trade_logs: tradeLogs
            };
        } catch (_) {
            return seedDefaultAnonState();
        }
    }

    function saveAnonState() {
        anonState.updatedAt = getKstDateTimeString();
        localStorage.setItem(ANON_STORAGE_KEY, JSON.stringify(anonState));
    }

    function calculateDeltaCash(tradeType, settleAmount, tax, isUsd) {
        const settle = Number(settleAmount) || 0;
        const fee = Number(tax) || 0;
        const roundVal = (v) => isUsd ? Number(v.toFixed(2)) : Math.round(v);

        if (['분배금', '배당금', '이자', '입금', '매도'].includes(tradeType)) {
            return roundVal(settle - fee);
        }
        if (['출금', '매수'].includes(tradeType)) {
            return roundVal(-(settle + fee));
        }
        return 0;
    }

    function computeDerivedPortfolio() {
        const accountsMap = new Map();
        anonState.accounts.forEach(acc => {
            accountsMap.set(acc.account_id, {
                ...acc,
                currency: isUsdAccount(acc) ? 'USD' : 'KRW',
                computed_cash: 0
            });
        });

        const sortedLogs = [...anonState.trade_logs].sort((a, b) => {
            const d1 = String(a.trade_date || '');
            const d2 = String(b.trade_date || '');
            if (d1 !== d2) return d1.localeCompare(d2);
            return String(a.local_id || '').localeCompare(String(b.local_id || ''));
        });

        const holdingsMap = new Map();

        for (const log of sortedLogs) {
            const acc = accountsMap.get(log.account_id);
            if (!acc) continue;
            const isUsd = acc.currency === 'USD';
            const tradeType = String(log.trade_type || '').trim();
            const ticker = String(log.ticker || '').trim().toUpperCase();
            const qty = Number(log.quantity) || 0;
            const settle = Number(log.settle_amount) || 0;
            const tax = Number(log.tax ?? log.fee) || 0;

            acc.computed_cash = isUsd
                ? Number((acc.computed_cash + calculateDeltaCash(tradeType, settle, tax, true)).toFixed(2))
                : Math.round(acc.computed_cash + calculateDeltaCash(tradeType, settle, tax, false));

            if (['CASH', 'INTEREST', acc.account_id].includes(ticker)) continue;
            if (!['매수', '매도'].includes(tradeType)) continue;

            const hKey = `${acc.account_id}::${ticker}`;
            const cur = holdingsMap.get(hKey) || {
                account_id: acc.account_id,
                account_name: acc.account_name,
                currency: acc.currency,
                ticker,
                asset_name: log.asset_name || anonState.assets?.[ticker]?.asset_name || ticker,
                quantity: 0,
                total_buy_amount: 0,
                total_buy_krw: 0,
                avg_buy_price: 0
            };

            const roundQty = (v) => Number(Number(v || 0).toFixed(6));
            const roundAmt = (v) => isUsd ? Number(Number(v || 0).toFixed(2)) : Math.round(Number(v || 0));
            const fx = Number(log.fx_rate) > 0 ? Number(log.fx_rate) : (liveFxRate.rate || DEFAULT_FALLBACK_FX);

            if (tradeType === '매수' && qty > 0) {
                cur.quantity = roundQty(cur.quantity + qty);
                cur.total_buy_amount = roundAmt(cur.total_buy_amount + settle);
                cur.total_buy_krw += isUsd ? (settle * fx) : settle;
                cur.avg_buy_price = cur.quantity > 0 ? (cur.total_buy_amount / cur.quantity) : 0;
                holdingsMap.set(hKey, cur);
            } else if (tradeType === '매도' && qty > 0 && cur.quantity > 0) {
                const sellRatio = Math.min(1, qty / cur.quantity);
                cur.total_buy_amount = roundAmt(Math.max(0, cur.total_buy_amount * (1 - sellRatio)));
                cur.total_buy_krw = Math.max(0, cur.total_buy_krw * (1 - sellRatio));
                cur.quantity = roundQty(Math.max(0, cur.quantity - qty));
                cur.avg_buy_price = cur.quantity > 0 ? (cur.total_buy_amount / cur.quantity) : 0;
                if (cur.quantity <= 1e-8) {
                    holdingsMap.delete(hKey);
                } else {
                    holdingsMap.set(hKey, cur);
                }
            }
        }

        // 거래내역이 없는 계좌에 수동 cash_balance가 있으면 유지
        for (const acc of accountsMap.values()) {
            const hasLogs = sortedLogs.some(l => l.account_id === acc.account_id);
            if (!hasLogs && acc.cash_balance !== 0) {
                acc.computed_cash = acc.cash_balance;
            } else {
                acc.cash_balance = acc.computed_cash;
            }
        }

        const fxRate = Number(liveFxRate.rate) > 0 ? Number(liveFxRate.rate) : DEFAULT_FALLBACK_FX;
        const holdings = Array.from(holdingsMap.values()).map(h => {
            const quote = livePriceMap[h.ticker];
            const assetMeta = anonState.assets?.[h.ticker] || {};
            const currentPrice = quote && Number(quote.price) > 0
                ? Number(quote.price)
                : (Number(assetMeta.current_price) > 0 ? Number(assetMeta.current_price) : h.avg_buy_price);
            const dailyChangeRate = quote ? (Number(quote.changeRate) || 0) : 0;
            const prevClose = quote && Number(quote.prevClose) > 0 ? Number(quote.prevClose) : null;
            const evalAmount = h.currency === 'USD'
                ? Number((h.quantity * currentPrice).toFixed(2))
                : Math.round(h.quantity * currentPrice);
            const buyAmount = h.total_buy_amount;
            const profitAmount = h.currency === 'USD'
                ? Number((evalAmount - buyAmount).toFixed(2))
                : Math.round(evalAmount - buyAmount);
            const profitRate = buyAmount > 0 ? Number(((profitAmount / buyAmount) * 100).toFixed(2)) : 0;
            const dailyPnl = prevClose ? (currentPrice - prevClose) * h.quantity : 0;

            return {
                ...h,
                asset_name: (quote && quote.name) ? quote.name : (assetMeta.asset_name || h.asset_name || h.ticker),
                current_price: currentPrice,
                daily_change_rate: dailyChangeRate,
                daily_pnl: dailyPnl,
                buy_amount: buyAmount,
                eval_amount: evalAmount,
                profit_amount: profitAmount,
                profit_rate: profitRate,
                eval_krw: h.currency === 'USD' ? Math.round(evalAmount * fxRate) : evalAmount,
                buy_krw: h.currency === 'USD' ? Math.round(h.total_buy_krw) : buyAmount
            };
        });

        const accounts = Array.from(accountsMap.values());
        return { accounts, holdings, logs: [...sortedLogs].reverse(), fxRate };
    }

    function escapeHtml(str) {
        return String(str ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function formatMoney(amount, currency = 'KRW') {
        const num = Number(amount) || 0;
        if (currency === 'USD') {
            return '$' + num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        }
        return Math.round(num).toLocaleString('ko-KR') + '원';
    }

    function formatQty(qty, currency = 'KRW') {
        const n = Number(qty) || 0;
        if (currency === 'USD' && !Number.isInteger(n)) {
            return n.toLocaleString('en-US', { maximumFractionDigits: 6 });
        }
        return n.toLocaleString('ko-KR', { maximumFractionDigits: 4 });
    }

    function getActiveAccountObj(accounts) {
        if (currentAccount === 'ALL') return null;
        return accounts.find(a => a.account_id === currentAccount) || null;
    }

    function updateAccountSelector(accounts) {
        const sel = document.getElementById('anonSelectAccount');
        if (!sel) return;
        const prev = currentAccount;
        sel.innerHTML = '<option value="ALL">전체 계좌 종합</option>';
        accounts.forEach(acc => {
            const opt = document.createElement('option');
            opt.value = acc.account_id;
            opt.textContent = `${acc.account_name} (${acc.account_type})`;
            sel.appendChild(opt);
        });
        if (prev !== 'ALL' && accounts.some(a => a.account_id === prev)) {
            sel.value = prev;
        } else {
            currentAccount = 'ALL';
            sel.value = 'ALL';
        }

        const manageBtn = document.getElementById('btnManageAnonAccount');
        if (manageBtn) {
            manageBtn.classList.toggle('hidden', currentAccount === 'ALL');
        }
    }

    function updateFxAndCurrencyControls(accounts) {
        const activeAcc = getActiveAccountObj(accounts);
        const isUsdView = activeAcc && activeAcc.currency === 'USD';
        const hasAnyUsd = accounts.some(a => a.currency === 'USD');

        const fxGroup = document.getElementById('anonFxControlGroup');
        if (fxGroup) fxGroup.classList.toggle('hidden', !isUsdView);

        const fxBadge = document.getElementById('anonFxBadge');
        const fxText = document.getElementById('anonFxText');
        if (fxBadge && fxText) {
            if (isUsdView || (currentAccount === 'ALL' && hasAnyUsd)) {
                fxBadge.classList.remove('hidden');
                fxText.textContent = `USD/KRW ${Number(liveFxRate.rate || DEFAULT_FALLBACK_FX).toLocaleString('ko-KR', { maximumFractionDigits: 2 })}원`;
            } else {
                fxBadge.classList.add('hidden');
            }
        }

        document.querySelectorAll('.anon-usd-mode-btn').forEach(btn => {
            const mode = btn.getAttribute('data-currency-mode');
            if (mode === usdDisplayMode) {
                btn.className = 'anon-usd-mode-btn px-2 py-0.5 rounded-md bg-white text-blue-600 shadow-sm transition';
            } else {
                btn.className = 'anon-usd-mode-btn px-2 py-0.5 rounded-md text-slate-500 hover:text-slate-800 transition';
            }
        });
    }

    function renderOverview(derived) {
        const { accounts, holdings, fxRate } = derived;
        const filteredAccounts = currentAccount === 'ALL'
            ? accounts
            : accounts.filter(a => a.account_id === currentAccount);
        const filteredHoldings = currentAccount === 'ALL'
            ? holdings
            : holdings.filter(h => h.account_id === currentAccount);

        const activeAcc = getActiveAccountObj(accounts);
        const isUsdAccountView = Boolean(activeAcc && activeAcc.currency === 'USD');
        const displayCurrency = isUsdAccountView ? usdDisplayMode : 'KRW';

        let totalInvested = 0;
        let totalEval = 0;
        let totalCash = 0;
        let totalDailyPnl = 0;

        filteredAccounts.forEach(acc => {
            const c = acc.computed_cash || 0;
            if (currentAccount === 'ALL') {
                totalCash += acc.currency === 'USD' ? Math.round(c * fxRate) : Math.round(c);
            } else if (isUsdAccountView && usdDisplayMode === 'KRW') {
                totalCash += Math.round(c * fxRate);
            } else {
                totalCash += c;
            }
        });

        filteredHoldings.forEach(h => {
            if (currentAccount === 'ALL') {
                totalInvested += h.buy_krw;
                totalEval += h.eval_krw;
                totalDailyPnl += h.currency === 'USD' ? Math.round(h.daily_pnl * fxRate) : Math.round(h.daily_pnl);
            } else if (isUsdAccountView && usdDisplayMode === 'KRW') {
                totalInvested += h.buy_krw;
                totalEval += h.eval_krw;
                totalDailyPnl += Math.round(h.daily_pnl * fxRate);
            } else {
                totalInvested += h.buy_amount;
                totalEval += h.eval_amount;
                totalDailyPnl += h.daily_pnl;
            }
        });

        const netWorth = totalEval + totalCash;
        const profitAmount = totalEval - totalInvested;
        const profitRate = totalInvested > 0 ? ((profitAmount / totalInvested) * 100) : 0;
        const pnlColor = profitAmount >= 0 ? 'text-rose-600' : 'text-blue-600';
        const pnlSign = profitAmount > 0 ? '+' : '';
        const dailyColor = totalDailyPnl >= 0 ? 'text-rose-600' : 'text-blue-600';
        const dailySign = totalDailyPnl > 0 ? '+' : '';

        const summaryEl = document.getElementById('anonSummarySection');
        if (summaryEl) {
            summaryEl.innerHTML = `
              <div class="bg-white p-5 rounded-xl shadow-sm border border-slate-100 space-y-4">
                <div>
                  <p class="text-xs font-semibold text-slate-500">총 순자산 (예수금 포함)</p>
                  <p class="text-2xl sm:text-3xl font-black text-slate-900 mt-1 tabular-nums">${formatMoney(netWorth, displayCurrency)}</p>
                </div>
                <div class="grid grid-cols-2 gap-3 pt-3 border-t border-slate-100 text-xs">
                  <div>
                    <p class="text-slate-400 font-medium">총 투자원금</p>
                    <p class="text-sm font-bold text-slate-800 mt-0.5 tabular-nums">${formatMoney(totalInvested, displayCurrency)}</p>
                  </div>
                  <div>
                    <p class="text-slate-400 font-medium">예수금</p>
                    <p class="text-sm font-bold text-slate-800 mt-0.5 tabular-nums">${formatMoney(totalCash, displayCurrency)}</p>
                  </div>
                  <div>
                    <p class="text-slate-400 font-medium">총 평가손익</p>
                    <p class="text-sm font-bold ${pnlColor} mt-0.5 tabular-nums">${pnlSign}${formatMoney(profitAmount, displayCurrency)} (${pnlSign}${profitRate.toFixed(2)}%)</p>
                  </div>
                  <div>
                    <p class="text-slate-400 font-medium">일간 평가변동</p>
                    <p class="text-sm font-bold ${dailyColor} mt-0.5 tabular-nums">${dailySign}${formatMoney(totalDailyPnl, displayCurrency)}</p>
                  </div>
                </div>
              </div>
              <div class="bg-white p-4 rounded-xl shadow-sm border border-slate-100 space-y-2">
                <div class="flex items-center justify-between text-xs font-bold text-slate-700">
                  <span>로컬 계좌 목록 (${filteredAccounts.length}개)</span>
                </div>
                <div class="divide-y divide-slate-100 text-xs">
                  ${filteredAccounts.map(acc => `
                    <div class="py-2 flex items-center justify-between gap-2">
                      <div class="min-w-0">
                        <span class="font-bold text-slate-800">${escapeHtml(acc.account_name)}</span>
                        <span class="text-[11px] text-slate-400 ml-1">${escapeHtml(acc.account_type)}</span>
                      </div>
                      <span class="font-semibold text-slate-700 tabular-nums shrink-0">예수금 ${formatMoney(acc.computed_cash, acc.currency)}</span>
                    </div>
                  `).join('')}
                </div>
              </div>
            `;
        }

        renderAllocationChart(filteredHoldings, totalCash, displayCurrency, isUsdAccountView, fxRate);
    }

    function renderAllocationChart(holdings, totalCash, displayCurrency, isUsdAccountView, fxRate) {
        const container = document.getElementById('anonAllocationChart');
        if (!container) return;

        const labels = [];
        const series = [];

        const grouped = new Map();
        holdings.forEach(h => {
            let val = h.eval_amount;
            if (currentAccount === 'ALL' || (isUsdAccountView && usdDisplayMode === 'KRW')) {
                val = h.eval_krw;
            }
            if (val <= 0) return;
            const prev = grouped.get(h.asset_name) || 0;
            grouped.set(h.asset_name, prev + val);
        });

        for (const [name, val] of grouped.entries()) {
            labels.push(name);
            series.push(Math.round(val * 100) / 100);
        }
        if (totalCash > 0) {
            labels.push('예수금(현금)');
            series.push(Math.round(totalCash * 100) / 100);
        }

        if (series.length === 0 || typeof ApexCharts === 'undefined') {
            if (allocationChart) {
                allocationChart.destroy();
                allocationChart = null;
            }
            container.innerHTML = '<div class="py-12 text-center text-slate-400 text-xs">보유 종목이나 예수금을 입력하면 자산 비중 차트가 표시됩니다.</div>';
            return;
        }

        if (allocationChart) {
            allocationChart.destroy();
            allocationChart = null;
        }
        container.innerHTML = '';

        allocationChart = new ApexCharts(container, {
            chart: { type: 'donut', height: 290, fontFamily: 'Pretendard, sans-serif' },
            labels,
            series,
            legend: { position: 'bottom', fontSize: '12px' },
            dataLabels: { enabled: true, formatter: (val) => `${val.toFixed(1)}%` },
            tooltip: {
                y: {
                    formatter: (val) => formatMoney(val, displayCurrency)
                }
            }
        });
        allocationChart.render();
    }

    function renderHoldingsTable(derived) {
        const { accounts, holdings, fxRate } = derived;
        const filtered = currentAccount === 'ALL'
            ? holdings
            : holdings.filter(h => h.account_id === currentAccount);

        const activeAcc = getActiveAccountObj(accounts);
        const isUsdAccountView = Boolean(activeAcc && activeAcc.currency === 'USD');

        document.getElementById('anonTableTitle').textContent = '보유 종목 상세';
        document.getElementById('anonDataCountBadge').textContent = `${filtered.length}건`;

        const head = document.getElementById('anonTableHead');
        const body = document.getElementById('anonTableBody');
        const mobile = document.getElementById('anonMobileCardList');

        head.innerHTML = `
          <tr>
            <th class="px-4 py-3">종목</th>
            <th class="px-3 py-3">계좌</th>
            <th class="px-3 py-3 text-right">수량</th>
            <th class="px-3 py-3 text-right">평균단가</th>
            <th class="px-3 py-3 text-right">현재가</th>
            <th class="px-3 py-3 text-right">평가금액</th>
            <th class="px-4 py-3 text-right">평가손익</th>
          </tr>
        `;

        if (filtered.length === 0) {
            body.innerHTML = '<tr><td colspan="7" class="py-10 text-center text-slate-400">보유 중인 종목이 없습니다. 상단 [거래내역 입력]으로 매수 내역을 추가해 보세요.</td></tr>';
            mobile.innerHTML = '<div class="py-10 text-center text-slate-400 text-xs">보유 중인 종목이 없습니다.</div>';
            return;
        }

        body.innerHTML = filtered.map(h => {
            const cur = (isUsdAccountView && usdDisplayMode === 'KRW') ? 'KRW' : h.currency;
            const factor = (cur === 'KRW' && h.currency === 'USD') ? fxRate : 1;
            const pnlColor = h.profit_amount >= 0 ? 'text-rose-600' : 'text-blue-600';
            const pnlSign = h.profit_amount > 0 ? '+' : '';
            const dayColor = h.daily_change_rate >= 0 ? 'text-rose-600' : 'text-blue-600';
            const daySign = h.daily_change_rate > 0 ? '+' : '';

            return `
              <tr class="hover:bg-slate-50/70 transition">
                <td class="px-4 py-3">
                  <div class="font-bold text-slate-800">${escapeHtml(h.asset_name)}</div>
                  <div class="text-[11px] text-slate-400 font-mono">${escapeHtml(h.ticker)}</div>
                </td>
                <td class="px-3 py-3 text-slate-600">${escapeHtml(h.account_name)}</td>
                <td class="px-3 py-3 text-right tabular-nums">${formatQty(h.quantity, h.currency)}</td>
                <td class="px-3 py-3 text-right tabular-nums">${formatMoney(h.avg_buy_price * factor, cur)}</td>
                <td class="px-3 py-3 text-right tabular-nums">
                  <div class="font-semibold text-slate-800">${formatMoney(h.current_price * factor, cur)}</div>
                  <div class="text-[10px] ${dayColor}">${daySign}${Number(h.daily_change_rate || 0).toFixed(2)}%</div>
                </td>
                <td class="px-3 py-3 text-right font-bold text-slate-800 tabular-nums">${formatMoney(h.eval_amount * factor, cur)}</td>
                <td class="px-4 py-3 text-right font-bold ${pnlColor} tabular-nums">
                  <div>${pnlSign}${formatMoney(h.profit_amount * factor, cur)}</div>
                  <div class="text-[10px]">(${pnlSign}${h.profit_rate.toFixed(2)}%)</div>
                </td>
              </tr>
            `;
        }).join('');

        mobile.innerHTML = filtered.map(h => {
            const cur = (isUsdAccountView && usdDisplayMode === 'KRW') ? 'KRW' : h.currency;
            const factor = (cur === 'KRW' && h.currency === 'USD') ? fxRate : 1;
            const pnlColor = h.profit_amount >= 0 ? 'text-rose-600' : 'text-blue-600';
            const pnlSign = h.profit_amount > 0 ? '+' : '';
            return `
              <div class="p-3 space-y-1.5 text-xs">
                <div class="flex items-center justify-between">
                  <div>
                    <span class="font-bold text-slate-800">${escapeHtml(h.asset_name)}</span>
                    <span class="text-[11px] text-slate-400 font-mono ml-1">${escapeHtml(h.ticker)}</span>
                  </div>
                  <span class="font-bold text-slate-900 tabular-nums">${formatMoney(h.eval_amount * factor, cur)}</span>
                </div>
                <div class="flex items-center justify-between text-[11px] text-slate-500">
                  <span>${escapeHtml(h.account_name)} · ${formatQty(h.quantity, h.currency)}주</span>
                  <span class="font-bold ${pnlColor} tabular-nums">${pnlSign}${formatMoney(h.profit_amount * factor, cur)} (${pnlSign}${h.profit_rate.toFixed(2)}%)</span>
                </div>
              </div>
            `;
        }).join('');
    }

    function renderTransactionsTable(derived) {
        const { accounts, logs } = derived;
        const accMap = new Map(accounts.map(a => [a.account_id, a]));

        let filtered = currentAccount === 'ALL'
            ? logs
            : logs.filter(l => l.account_id === currentAccount);

        if (currentTxSubTab === 'TRADE') {
            filtered = filtered.filter(l => ['매수', '매도'].includes(l.trade_type));
        } else if (currentTxSubTab === 'DIVIDEND') {
            filtered = filtered.filter(l => ['분배금', '배당금'].includes(l.trade_type));
        } else if (currentTxSubTab === 'TRANSFER') {
            filtered = filtered.filter(l => ['입금', '출금', '이자'].includes(l.trade_type));
        }

        document.getElementById('anonTableTitle').textContent = '로컬 거래원장';
        document.getElementById('anonDataCountBadge').textContent = `${filtered.length}건`;

        const head = document.getElementById('anonTableHead');
        const body = document.getElementById('anonTableBody');
        const mobile = document.getElementById('anonMobileCardList');

        head.innerHTML = `
          <tr>
            <th class="px-4 py-3">거래일</th>
            <th class="px-3 py-3">계좌</th>
            <th class="px-3 py-3">구분</th>
            <th class="px-3 py-3">종목</th>
            <th class="px-3 py-3 text-right">수량</th>
            <th class="px-3 py-3 text-right">단가</th>
            <th class="px-3 py-3 text-right">정산금액</th>
            <th class="px-3 py-3">메모</th>
            <th class="px-4 py-3 text-center">관리</th>
          </tr>
        `;

        if (filtered.length === 0) {
            body.innerHTML = '<tr><td colspan="9" class="py-10 text-center text-slate-400">등록된 거래내역이 없습니다.</td></tr>';
            mobile.innerHTML = '<div class="py-10 text-center text-slate-400 text-xs">등록된 거래내역이 없습니다.</div>';
            return;
        }

        body.innerHTML = filtered.map(item => {
            const acc = accMap.get(item.account_id);
            const cur = acc ? acc.currency : 'KRW';
            const displayName = item.ticker === 'CASH'
                ? (cur === 'USD' ? '달러 현금' : '원화 현금')
                : (item.asset_name || anonState.assets?.[item.ticker]?.asset_name || item.ticker);

            return `
              <tr class="hover:bg-slate-50/70 transition">
                <td class="px-4 py-3 tabular-nums text-slate-600">${escapeHtml(item.trade_date)}</td>
                <td class="px-3 py-3 text-slate-700">${escapeHtml(acc ? acc.account_name : item.account_id)}</td>
                <td class="px-3 py-3 font-bold text-slate-800">${escapeHtml(item.trade_type)}</td>
                <td class="px-3 py-3">
                  <span class="font-semibold text-slate-800">${escapeHtml(displayName)}</span>
                  <span class="text-[10px] text-slate-400 font-mono ml-1">${escapeHtml(item.ticker)}</span>
                </td>
                <td class="px-3 py-3 text-right tabular-nums">${item.quantity ? formatQty(item.quantity, cur) : '-'}</td>
                <td class="px-3 py-3 text-right tabular-nums">${item.unit_price ? formatMoney(item.unit_price, cur) : '-'}</td>
                <td class="px-3 py-3 text-right font-bold text-slate-800 tabular-nums">${formatMoney(item.settle_amount, cur)}</td>
                <td class="px-3 py-3 text-slate-500 max-w-[160px] truncate">${escapeHtml(item.memo || '')}</td>
                <td class="px-4 py-3 text-center">
                  <button type="button" data-edit-tx="${escapeHtml(item.local_id)}" class="px-2 py-1 rounded border border-slate-200 hover:bg-slate-100 text-[11px] font-semibold text-slate-700 cursor-pointer">수정</button>
                </td>
              </tr>
            `;
        }).join('');

        mobile.innerHTML = filtered.map(item => {
            const acc = accMap.get(item.account_id);
            const cur = acc ? acc.currency : 'KRW';
            const displayName = item.ticker === 'CASH'
                ? (cur === 'USD' ? '달러 현금' : '원화 현금')
                : (item.asset_name || anonState.assets?.[item.ticker]?.asset_name || item.ticker);
            return `
              <div class="p-3 space-y-1.5 text-xs">
                <div class="flex items-center justify-between">
                  <div class="font-bold text-slate-800">
                    <span>[${escapeHtml(item.trade_type)}]</span>
                    <span>${escapeHtml(displayName)}</span>
                  </div>
                  <span class="font-bold text-slate-900 tabular-nums">${formatMoney(item.settle_amount, cur)}</span>
                </div>
                <div class="flex items-center justify-between text-[11px] text-slate-500">
                  <span>${escapeHtml(item.trade_date)} · ${escapeHtml(acc ? acc.account_name : item.account_id)}</span>
                  <button type="button" data-edit-tx="${escapeHtml(item.local_id)}" class="px-2 py-0.5 rounded border border-slate-200 text-slate-700 font-semibold">수정</button>
                </div>
              </div>
            `;
        }).join('');

        document.querySelectorAll('[data-edit-tx]').forEach(btn => {
            btn.addEventListener('click', () => openTxDialog(btn.getAttribute('data-edit-tx')));
        });
    }

    function renderAll() {
        const derived = computeDerivedPortfolio();
        updateAccountSelector(derived.accounts);
        updateFxAndCurrencyControls(derived.accounts);

        const overviewEl = document.getElementById('anonOverviewContainer');
        const txSubTabsEl = document.getElementById('anonTxSubTabsContainer');
        const tableEl = document.getElementById('anonTableContainer');

        overviewEl.classList.toggle('hidden', currentView !== 'OVERVIEW');
        txSubTabsEl.classList.toggle('hidden', currentView !== 'TRANSACTIONS');
        tableEl.classList.toggle('hidden', currentView === 'OVERVIEW');

        document.querySelectorAll('.anon-tab-btn').forEach(btn => {
            const v = btn.getAttribute('data-view');
            if (v === currentView) {
                btn.className = 'anon-tab-btn w-full sm:w-auto text-center px-2.5 sm:px-3.5 py-1.5 rounded-lg transition bg-white shadow-sm text-blue-600 font-bold whitespace-nowrap cursor-pointer';
            } else {
                btn.className = 'anon-tab-btn w-full sm:w-auto text-center px-2.5 sm:px-3.5 py-1.5 rounded-lg transition text-slate-500 hover:text-slate-800 whitespace-nowrap cursor-pointer';
            }
        });

        document.querySelectorAll('.anon-tx-subtab-btn').forEach(btn => {
            const st = btn.getAttribute('data-tx-subtab');
            if (st === currentTxSubTab) {
                btn.className = 'anon-tx-subtab-btn w-full sm:w-auto text-center px-3 py-1.5 rounded-lg transition bg-white shadow-sm text-blue-600 font-bold whitespace-nowrap cursor-pointer';
            } else {
                btn.className = 'anon-tx-subtab-btn w-full sm:w-auto text-center px-3 py-1.5 rounded-lg transition text-slate-500 hover:text-slate-800 whitespace-nowrap cursor-pointer';
            }
        });

        if (currentView === 'OVERVIEW') {
            renderOverview(derived);
        } else if (currentView === 'HOLDINGS') {
            renderHoldingsTable(derived);
        } else {
            renderTransactionsTable(derived);
        }
    }

    async function refreshLiveMarketData() {
        const badge = document.getElementById('anonLiveBadge');
        if (badge) {
            badge.className = 'inline-flex items-center gap-1 text-[10px] font-semibold text-blue-600 whitespace-nowrap select-none';
            badge.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-blue-500 animate-pulse"></span><span>조회 중</span>';
        }

        const derived = computeDerivedPortfolio();
        const tickers = [...new Set(derived.holdings.map(h => h.ticker))];
        const hasUsd = derived.accounts.some(a => a.currency === 'USD');

        try {
            if (tickers.length > 0) {
                const res = await fetch(`/api/prices?tickers=${encodeURIComponent(tickers.join(','))}${hasUsd ? '&fx=1' : ''}`);
                if (res.ok) {
                    const data = await res.json();
                    if (data && data.quotes) {
                        livePriceMap = { ...livePriceMap, ...data.quotes };
                        Object.values(data.quotes).forEach(q => {
                            if (q && q.ticker) {
                                anonState.assets[q.ticker] = {
                                    ...(anonState.assets[q.ticker] || {}),
                                    ticker: q.ticker,
                                    asset_name: q.name || anonState.assets[q.ticker]?.asset_name || q.ticker,
                                    current_price: Number(q.price) || 0
                                };
                            }
                        });
                    }
                    if (data && data.fxRate && Number(data.fxRate.rate) > 0) {
                        liveFxRate = data.fxRate;
                    }
                    if (badge && data?.market) {
                        const isOpen = Boolean(data.market.isOpen);
                        badge.className = `inline-flex items-center gap-1 text-[10px] font-semibold whitespace-nowrap select-none ${isOpen ? 'text-emerald-600' : 'text-slate-400'}`;
                        badge.innerHTML = `<span class="w-1.5 h-1.5 rounded-full ${isOpen ? 'bg-emerald-500 animate-pulse' : 'bg-slate-300'}"></span><span>${escapeHtml(data.market.label || '대기')}</span>`;
                    }
                    const updatedEl = document.getElementById('anonChartUpdatedAt');
                    if (updatedEl && data?.updatedAtKst) {
                        updatedEl.textContent = `시세 기준: ${data.updatedAtKst}`;
                    }
                }
            } else if (hasUsd) {
                const fxRes = await fetch('/api/fx-rate');
                if (fxRes.ok) {
                    const fxData = await fxRes.json();
                    if (fxData && Number(fxData.rate) > 0) liveFxRate = fxData;
                }
                if (badge) {
                    badge.className = 'inline-flex items-center gap-1 text-[10px] font-semibold text-slate-400 whitespace-nowrap select-none';
                    badge.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-slate-300"></span><span>대기</span>';
                }
            } else if (badge) {
                badge.className = 'inline-flex items-center gap-1 text-[10px] font-semibold text-slate-400 whitespace-nowrap select-none';
                badge.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-slate-300"></span><span>대기</span>';
            }
        } catch (_) {
            if (badge) {
                badge.className = 'inline-flex items-center gap-1 text-[10px] font-semibold text-amber-600 whitespace-nowrap select-none';
                badge.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-amber-500"></span><span>오프라인</span>';
            }
        }

        renderAll();
    }

    // ---------- 계좌 추가/수정/삭제 모달 ----------
    function syncAccountTypeOptions(broker, selectedType) {
        const sel = document.getElementById('anonNewAccountType');
        if (!sel) return;
        const list = ACCOUNT_TYPE_OPTIONS_BY_BROKER[broker] || ACCOUNT_TYPE_OPTIONS_BY_BROKER['증권사'];
        sel.innerHTML = list.map(t => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join('');
        if (selectedType && list.includes(selectedType)) sel.value = selectedType;
    }

    function openAccountDialog(editAccountId = '') {
        const dialog = document.getElementById('anonAccountDialog');
        const idEl = document.getElementById('anonEditAccountId');
        const nameEl = document.getElementById('anonNewAccountName');
        const brokerEl = document.getElementById('anonNewAccountBroker');
        const typeEl = document.getElementById('anonNewAccountType');
        const delBtn = document.getElementById('btnDeleteAnonAccount');
        const errEl = document.getElementById('anonAccountError');
        const headingEl = document.getElementById('anonAccountDialogHeadingText');

        errEl.classList.add('hidden');
        errEl.textContent = '';

        if (editAccountId) {
            const acc = anonState.accounts.find(a => a.account_id === editAccountId);
            if (!acc) return;
            idEl.value = acc.account_id;
            nameEl.value = acc.account_name;
            brokerEl.value = acc.broker || '증권사';
            syncAccountTypeOptions(brokerEl.value, acc.account_type);
            brokerEl.disabled = true;
            typeEl.disabled = true;
            headingEl.textContent = '익명 계좌 관리';
            delBtn.classList.toggle('hidden', anonState.accounts.length <= 1);
        } else {
            idEl.value = '';
            nameEl.value = '';
            brokerEl.value = '증권사';
            syncAccountTypeOptions('증권사', '일반계좌');
            brokerEl.disabled = false;
            typeEl.disabled = false;
            headingEl.textContent = '새 익명 계좌 추가';
            delBtn.classList.add('hidden');
        }

        dialog.showModal();
    }

    function handleAccountFormSubmit(e) {
        e.preventDefault();
        const editId = document.getElementById('anonEditAccountId').value.trim();
        const name = document.getElementById('anonNewAccountName').value.trim();
        const broker = document.getElementById('anonNewAccountBroker').value;
        const accountType = document.getElementById('anonNewAccountType').value;
        const errEl = document.getElementById('anonAccountError');

        if (!name) {
            errEl.textContent = '계좌명을 입력해 주세요.';
            errEl.classList.remove('hidden');
            return;
        }

        if (editId) {
            const target = anonState.accounts.find(a => a.account_id === editId);
            if (target) target.account_name = name;
        } else {
            const newId = `ANON_ACC_${Date.now().toString(36).toUpperCase()}`;
            anonState.accounts.push({
                account_id: newId,
                account_name: name,
                broker,
                account_type: accountType,
                currency: accountType === '해외주식' ? 'USD' : 'KRW',
                cash_balance: 0
            });
            currentAccount = newId;
        }

        saveAnonState();
        document.getElementById('anonAccountDialog').close();
        refreshLiveMarketData();
    }

    function handleDeleteAnonAccount() {
        const editId = document.getElementById('anonEditAccountId').value.trim();
        if (!editId || anonState.accounts.length <= 1) return;
        const acc = anonState.accounts.find(a => a.account_id === editId);
        if (!confirm(`'${acc?.account_name || editId}' 계좌와 해당 계좌의 거래내역을 모두 삭제하시겠습니까?`)) return;

        anonState.accounts = anonState.accounts.filter(a => a.account_id !== editId);
        anonState.trade_logs = anonState.trade_logs.filter(t => t.account_id !== editId);
        if (currentAccount === editId) currentAccount = 'ALL';
        saveAnonState();
        document.getElementById('anonAccountDialog').close();
        refreshLiveMarketData();
    }

    // ---------- 거래내역 입력/수정/삭제 모달 ----------
    function syncTxModalFields() {
        const accId = document.getElementById('anonTxAccount').value;
        const acc = anonState.accounts.find(a => a.account_id === accId);
        const isUsd = isUsdAccount(acc);
        const tradeType = document.getElementById('anonTxType').value;

        const priceLabel = document.getElementById('anonLabelTxPrice');
        const amountLabel = document.getElementById('anonLabelTxAmount');
        const taxLabel = document.getElementById('anonLabelTxTax');
        const fxWrapper = document.getElementById('anonTxFxWrapper');
        const tickerInput = document.getElementById('anonTxTicker');
        const qtyInput = document.getElementById('anonTxQuantity');
        const priceInput = document.getElementById('anonTxPrice');

        if (priceLabel) priceLabel.textContent = isUsd ? '단가 (USD)' : '단가 (원)';
        if (amountLabel) amountLabel.innerHTML = isUsd ? '정산금액 (USD) <span class="text-red-500">*</span>' : '정산금액 (원) <span class="text-red-500">*</span>';
        if (taxLabel) taxLabel.textContent = isUsd ? '세금/수수료 (USD)' : '세금/수수료 (원)';
        if (fxWrapper) fxWrapper.classList.toggle('hidden', !isUsd);

        const isCashOnly = ['입금', '출금', '이자'].includes(tradeType);
        if (isCashOnly) {
            if (!tickerInput.value || ['매수', '매도'].includes(tradeType) === false) {
                tickerInput.value = tradeType === '이자' ? accId : 'CASH';
            }
            qtyInput.value = '';
            priceInput.value = '';
            qtyInput.disabled = true;
            priceInput.disabled = true;
        } else {
            if (tickerInput.value === 'CASH' || tickerInput.value === accId) {
                tickerInput.value = '';
            }
            qtyInput.disabled = false;
            priceInput.disabled = false;
        }
    }

    function openTxDialog(editLocalId = '') {
        const dialog = document.getElementById('anonTxDialog');
        const accSelect = document.getElementById('anonTxAccount');
        const localIdEl = document.getElementById('anonTxLocalId');
        const dateEl = document.getElementById('anonTxDate');
        const typeEl = document.getElementById('anonTxType');
        const tickerEl = document.getElementById('anonTxTicker');
        const assetNameEl = document.getElementById('anonTxAssetName');
        const hintEl = document.getElementById('anonTxTickerNameHint');
        const qtyEl = document.getElementById('anonTxQuantity');
        const priceEl = document.getElementById('anonTxPrice');
        const amountEl = document.getElementById('anonTxAmount');
        const taxEl = document.getElementById('anonTxTax');
        const fxEl = document.getElementById('anonTxFxRate');
        const memoEl = document.getElementById('anonTxMemo');
        const delBtn = document.getElementById('btnDeleteAnonTx');
        const errEl = document.getElementById('anonTxError');
        const headingEl = document.getElementById('anonTxModalHeadingText');

        errEl.classList.add('hidden');
        errEl.textContent = '';
        document.getElementById('anonStockSearchPanel').classList.add('hidden');

        accSelect.innerHTML = anonState.accounts.map(a =>
            `<option value="${escapeHtml(a.account_id)}">${escapeHtml(a.account_name)} (${escapeHtml(a.account_type)})</option>`
        ).join('');

        if (editLocalId) {
            const item = anonState.trade_logs.find(t => t.local_id === editLocalId);
            if (!item) return;
            localIdEl.value = item.local_id;
            dateEl.value = item.trade_date || getTodayKstDate();
            accSelect.value = item.account_id;
            typeEl.value = item.trade_type;
            tickerEl.value = item.ticker || '';
            assetNameEl.value = item.asset_name || '';
            hintEl.textContent = item.asset_name ? `종목명: ${item.asset_name}` : '';
            qtyEl.value = item.quantity || '';
            priceEl.value = item.unit_price || '';
            amountEl.value = item.settle_amount || '';
            taxEl.value = item.tax ?? item.fee ?? 0;
            fxEl.value = item.fx_rate || '';
            memoEl.value = item.memo || '';
            headingEl.textContent = '거래내역 수정';
            delBtn.classList.remove('hidden');
        } else {
            localIdEl.value = '';
            dateEl.value = getTodayKstDate();
            accSelect.value = currentAccount !== 'ALL' ? currentAccount : (anonState.accounts[0]?.account_id || '');
            typeEl.value = '매수';
            tickerEl.value = '';
            assetNameEl.value = '';
            hintEl.textContent = '';
            qtyEl.value = '';
            priceEl.value = '';
            amountEl.value = '';
            taxEl.value = '0';
            fxEl.value = '';
            memoEl.value = '';
            headingEl.textContent = '거래내역 입력';
            delBtn.classList.add('hidden');
        }

        syncTxModalFields();
        dialog.showModal();
    }

    function handleTxFormSubmit(e) {
        e.preventDefault();
        const localId = document.getElementById('anonTxLocalId').value.trim();
        const tradeDate = document.getElementById('anonTxDate').value;
        const accountId = document.getElementById('anonTxAccount').value;
        const tradeType = document.getElementById('anonTxType').value;
        const rawTicker = document.getElementById('anonTxTicker').value.trim().toUpperCase();
        const assetName = document.getElementById('anonTxAssetName').value.trim();
        const quantity = Number(document.getElementById('anonTxQuantity').value) || 0;
        const unitPrice = Number(document.getElementById('anonTxPrice').value) || 0;
        const settleAmount = Number(document.getElementById('anonTxAmount').value) || 0;
        const tax = Number(document.getElementById('anonTxTax').value) || 0;
        const rawFx = Number(document.getElementById('anonTxFxRate').value) || 0;
        const memo = document.getElementById('anonTxMemo').value.trim();
        const errEl = document.getElementById('anonTxError');

        const acc = anonState.accounts.find(a => a.account_id === accountId);
        const isUsd = isUsdAccount(acc);

        if (!tradeDate || !accountId || !rawTicker) {
            errEl.textContent = '거래일자, 계좌, 종목코드를 모두 입력해 주세요.';
            errEl.classList.remove('hidden');
            return;
        }
        if (['매수', '매도'].includes(tradeType) && quantity <= 0) {
            errEl.textContent = '매수/매도 수량은 0보다 커야 합니다.';
            errEl.classList.remove('hidden');
            return;
        }
        if (settleAmount < 0) {
            errEl.textContent = '정산금액은 0 이상이어야 합니다.';
            errEl.classList.remove('hidden');
            return;
        }

        const entry = {
            local_id: localId || `ANON_TX_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
            account_id: accountId,
            trade_date: tradeDate,
            trade_type: tradeType,
            ticker: rawTicker,
            asset_name: assetName || anonState.assets?.[rawTicker]?.asset_name || rawTicker,
            quantity,
            unit_price: unitPrice,
            settle_amount: settleAmount,
            fee: tax,
            tax,
            fx_rate: isUsd ? (rawFx > 0 ? Number(rawFx.toFixed(2)) : Number((liveFxRate.rate || DEFAULT_FALLBACK_FX).toFixed(2))) : null,
            memo
        };

        if (!['CASH', 'INTEREST', accountId].includes(rawTicker)) {
            anonState.assets[rawTicker] = {
                ...(anonState.assets[rawTicker] || {}),
                ticker: rawTicker,
                asset_name: entry.asset_name,
                current_price: anonState.assets[rawTicker]?.current_price || unitPrice || 0
            };
        }

        if (localId) {
            const idx = anonState.trade_logs.findIndex(t => t.local_id === localId);
            if (idx >= 0) anonState.trade_logs[idx] = entry;
            else anonState.trade_logs.push(entry);
        } else {
            anonState.trade_logs.push(entry);
        }

        saveAnonState();
        document.getElementById('anonTxDialog').close();
        refreshLiveMarketData();
    }

    function handleDeleteAnonTx() {
        const localId = document.getElementById('anonTxLocalId').value.trim();
        if (!localId) return;
        if (!confirm('이 거래내역을 삭제하시겠습니까?')) return;
        anonState.trade_logs = anonState.trade_logs.filter(t => t.local_id !== localId);
        saveAnonState();
        document.getElementById('anonTxDialog').close();
        refreshLiveMarketData();
    }

    // ---------- 종목 자동완성 검색 (읽기 전용 /api/search-stock) ----------
    async function runAnonStockSearch(keyword) {
        const resultsEl = document.getElementById('anonSearchResults');
        if (!resultsEl) return;
        const q = String(keyword || '').trim();
        if (q.length < 2) {
            resultsEl.innerHTML = '<div class="py-4 text-center text-slate-400 text-[11px]">종목명 2글자 이상 입력하세요</div>';
            return;
        }
        resultsEl.innerHTML = '<div class="py-4 text-center text-slate-400 text-[11px]">검색 중...</div>';
        try {
            const res = await fetch(`/api/search-stock?q=${encodeURIComponent(q)}`);
            const data = await res.json();
            const items = Array.isArray(data?.items) ? data.items.slice(0, 15) : [];
            if (items.length === 0) {
                resultsEl.innerHTML = '<div class="py-4 text-center text-slate-400 text-[11px]">검색 결과가 없습니다.</div>';
                return;
            }
            resultsEl.innerHTML = items.map(it => `
              <button type="button" data-pick-ticker="${escapeHtml(it.ticker)}" data-pick-name="${escapeHtml(it.name)}"
                      class="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-blue-50 flex items-center justify-between gap-2 transition cursor-pointer">
                <span class="font-semibold text-slate-800 truncate">${escapeHtml(it.name)}</span>
                <span class="text-[11px] font-mono text-slate-500 shrink-0">${escapeHtml(it.ticker)} · ${escapeHtml(it.market)}</span>
              </button>
            `).join('');

            resultsEl.querySelectorAll('[data-pick-ticker]').forEach(btn => {
                btn.addEventListener('click', () => {
                    const t = btn.getAttribute('data-pick-ticker');
                    const n = btn.getAttribute('data-pick-name');
                    document.getElementById('anonTxTicker').value = t;
                    document.getElementById('anonTxAssetName').value = n;
                    document.getElementById('anonTxTickerNameHint').textContent = `종목명: ${n}`;
                    document.getElementById('anonStockSearchPanel').classList.add('hidden');
                });
            });
        } catch (_) {
            resultsEl.innerHTML = '<div class="py-4 text-center text-red-500 text-[11px]">종목 검색 중 오류가 발생했습니다.</div>';
        }
    }

    // ---------- JSON 내보내기 / 가져오기 ----------
    function handleExportJson() {
        const exportObj = {
            version: 1,
            exportedAt: getKstDateTimeString(),
            storageKey: ANON_STORAGE_KEY,
            accounts: anonState.accounts,
            assets: anonState.assets,
            trade_logs: anonState.trade_logs
        };
        const blob = new Blob([JSON.stringify(exportObj, null, 2)], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `sleepingant_anon_portfolio_${getTodayKstDate()}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
    }

    function handleImportJsonFile(e) {
        const file = e.target?.files?.[0];
        e.target.value = '';
        if (!file) return;

        const reader = new FileReader();
        reader.onload = () => {
            try {
                const parsed = JSON.parse(String(reader.result || ''));
                if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.accounts) || !Array.isArray(parsed.trade_logs)) {
                    alert('올바른 익명 포트폴리오 JSON 형식이 아닙니다.');
                    return;
                }
                if (anonState.trade_logs.length > 0 && !confirm('현재 브라우저에 저장된 익명 포트폴리오 데이터를 가져온 JSON으로 덮어쓰시겠습니까?')) {
                    return;
                }
                localStorage.setItem(ANON_STORAGE_KEY, JSON.stringify({
                    version: 1,
                    updatedAt: getKstDateTimeString(),
                    accounts: parsed.accounts,
                    assets: (parsed.assets && typeof parsed.assets === 'object') ? parsed.assets : {},
                    trade_logs: parsed.trade_logs
                }));
                anonState = loadAnonState();
                currentAccount = 'ALL';
                refreshLiveMarketData();
                alert('JSON 가져오기가 완료되었습니다.');
            } catch (err) {
                alert('JSON 파일을 읽는 중 오류가 발생했습니다: ' + err.message);
            }
        };
        reader.readAsText(file, 'utf-8');
    }

    function handleResetLocalData() {
        if (!confirm('이 브라우저에 저장된 익명 포트폴리오 데이터를 모두 초기화하시겠습니까?')) return;
        localStorage.removeItem(ANON_STORAGE_KEY);
        anonState = loadAnonState();
        currentAccount = 'ALL';
        livePriceMap = {};
        renderAll();
        refreshLiveMarketData();
    }

    function bindEvents() {
        document.getElementById('anonSelectAccount')?.addEventListener('change', (e) => {
            currentAccount = e.target.value || 'ALL';
            renderAll();
        });

        document.querySelectorAll('.anon-tab-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                currentView = btn.getAttribute('data-view') || 'OVERVIEW';
                renderAll();
            });
        });

        document.querySelectorAll('.anon-tx-subtab-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                currentTxSubTab = btn.getAttribute('data-tx-subtab') || 'ALL_LOGS';
                renderAll();
            });
        });

        document.querySelectorAll('.anon-usd-mode-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                usdDisplayMode = btn.getAttribute('data-currency-mode') === 'KRW' ? 'KRW' : 'USD';
                localStorage.setItem(ANON_USD_MODE_KEY, usdDisplayMode);
                renderAll();
            });
        });

        document.getElementById('btnRefreshAnonPrices')?.addEventListener('click', refreshLiveMarketData);
        document.getElementById('btnOpenAnonAccountModal')?.addEventListener('click', () => openAccountDialog(''));
        document.getElementById('btnManageAnonAccount')?.addEventListener('click', () => openAccountDialog(currentAccount));
        document.getElementById('btnCloseAnonAccountDialog')?.addEventListener('click', () => document.getElementById('anonAccountDialog').close());
        document.getElementById('btnCancelAnonAccount')?.addEventListener('click', () => document.getElementById('anonAccountDialog').close());
        document.getElementById('anonNewAccountBroker')?.addEventListener('change', (e) => syncAccountTypeOptions(e.target.value));
        document.getElementById('anonAccountForm')?.addEventListener('submit', handleAccountFormSubmit);
        document.getElementById('btnDeleteAnonAccount')?.addEventListener('click', handleDeleteAnonAccount);

        document.getElementById('btnOpenAnonTxModal')?.addEventListener('click', () => openTxDialog(''));
        document.getElementById('btnCloseAnonTxDialog')?.addEventListener('click', () => document.getElementById('anonTxDialog').close());
        document.getElementById('btnCancelAnonTx')?.addEventListener('click', () => document.getElementById('anonTxDialog').close());
        document.getElementById('anonTxAccount')?.addEventListener('change', syncTxModalFields);
        document.getElementById('anonTxType')?.addEventListener('change', syncTxModalFields);
        document.getElementById('anonTxForm')?.addEventListener('submit', handleTxFormSubmit);
        document.getElementById('btnDeleteAnonTx')?.addEventListener('click', handleDeleteAnonTx);

        const autoCalcSettle = () => {
            const q = Number(document.getElementById('anonTxQuantity').value) || 0;
            const p = Number(document.getElementById('anonTxPrice').value) || 0;
            if (q > 0 && p > 0) {
                const accId = document.getElementById('anonTxAccount').value;
                const acc = anonState.accounts.find(a => a.account_id === accId);
                const val = isUsdAccount(acc) ? (q * p).toFixed(2) : Math.round(q * p);
                document.getElementById('anonTxAmount').value = val;
            }
        };
        document.getElementById('anonTxQuantity')?.addEventListener('input', autoCalcSettle);
        document.getElementById('anonTxPrice')?.addEventListener('input', autoCalcSettle);

        document.getElementById('btnToggleAnonSearch')?.addEventListener('click', () => {
            const panel = document.getElementById('anonStockSearchPanel');
            panel.classList.toggle('hidden');
            if (!panel.classList.contains('hidden')) {
                document.getElementById('anonSearchKeyword')?.focus();
            }
        });
        document.getElementById('btnCloseAnonSearch')?.addEventListener('click', () => {
            document.getElementById('anonStockSearchPanel').classList.add('hidden');
        });
        document.getElementById('anonSearchKeyword')?.addEventListener('input', (e) => {
            clearTimeout(searchTimer);
            searchTimer = setTimeout(() => runAnonStockSearch(e.target.value), 250);
        });

        document.getElementById('btnExportAnonJson')?.addEventListener('click', handleExportJson);
        document.getElementById('btnImportAnonJson')?.addEventListener('click', () => {
            document.getElementById('anonJsonFileInput')?.click();
        });
        document.getElementById('anonJsonFileInput')?.addEventListener('change', handleImportJsonFile);
        document.getElementById('btnResetAnonLocal')?.addEventListener('click', handleResetLocalData);
    }

    document.addEventListener('DOMContentLoaded', () => {
        bindEvents();
        renderAll();
        refreshLiveMarketData();
    });
})();
