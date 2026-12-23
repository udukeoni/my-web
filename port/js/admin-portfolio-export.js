// port/js/admin-portfolio-export.js
// 관리자 전용 사용자 포트폴리오 전체(ALL) 멀티 시트 .xlsx 생성 및 다운로드 유틸리티

(function (global) {
  'use strict';

  const downloadingUsers = new Set();

  function getKstParts(date = new Date()) {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Seoul',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    });
    const parts = {};
    formatter.formatToParts(date).forEach(p => {
      if (p.type !== 'literal') parts[p.type] = p.value;
    });
    const hour = parts.hour === '24' ? '00' : parts.hour;
    return {
      year: parts.year,
      month: parts.month,
      day: parts.day,
      hour,
      minute: parts.minute,
      second: parts.second,
      dateTimeStr: `${parts.year}-${parts.month}-${parts.day} ${hour}:${parts.minute}:${parts.second}`,
      fileStamp: `${parts.year}${parts.month}${parts.day}_${hour}${parts.minute}`
    };
  }

  function sanitizeFilenamePart(name) {
    return String(name || '사용자')
      .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
      .trim() || '사용자';
  }

  function roundByCurrency(val, currency) {
    const num = Number(val || 0);
    if (!Number.isFinite(num)) return 0;
    return currency === 'USD'
      ? Math.round(num * 100) / 100
      : Math.round(num);
  }

  function roundRate(val) {
    const num = Number(val || 0);
    if (!Number.isFinite(num)) return 0;
    return Math.round(num * 100) / 100;
  }

  function buildSheet(headers, rows, colWidths) {
    const ws = global.XLSX.utils.aoa_to_sheet([headers, ...rows]);
    if (Array.isArray(colWidths) && colWidths.length > 0) {
      ws['!cols'] = colWidths.map(wch => ({ wch }));
    }
    return ws;
  }

  function buildPortfolioWorkbook(data, kst) {
    const XLSX = global.XLSX;
    const wb = XLSX.utils.book_new();

    const summary = data.summary || {};
    const accounts = Array.isArray(data.accounts) ? data.accounts : [];
    const holdings = Array.isArray(data.holdings) ? data.holdings : [];
    const logs = Array.isArray(data.logs) ? data.logs : [];

    // 1) 자산요약
    const summaryHeaders = ['총 순자산', '주식 평가금', '총 매입원가', '예수금(현금)', '평가손익', '수익률', '기준시각(KST)'];
    const summaryRate = roundRate(summary.netProfitRate ?? summary.stockProfitRate ?? 0);
    const summaryTime = data.lastSyncTime || summary.lastUpdated || kst.dateTimeStr;
    const summaryRows = [[
      roundByCurrency(summary.netWorth, 'KRW'),
      roundByCurrency(summary.totalStockEval, 'KRW'),
      roundByCurrency(summary.invested, 'KRW'),
      roundByCurrency(summary.cashBalance, 'KRW'),
      roundByCurrency(summary.profitAmount, 'KRW'),
      summaryRate,
      summaryTime
    ]];
    XLSX.utils.book_append_sheet(
      wb,
      buildSheet(summaryHeaders, summaryRows, [16, 16, 16, 16, 16, 10, 20]),
      '자산요약'
    );

    // 2) 계좌별
    const accountHeaders = ['계좌명', '유형', '통화', '예수금', '매입원가', '평가금', '손익', '수익률'];
    const accountRows = accounts.map(acc => {
      const cur = acc.currency || 'KRW';
      const accHoldings = holdings.filter(h => h.account_id === acc.account_id);
      const invested = accHoldings.reduce((sum, h) => sum + Number(h.buy_amount || 0), 0);
      const evalAmt = accHoldings.reduce((sum, h) => sum + Number(h.eval_amount || 0), 0);
      const profit = evalAmt - invested;
      const profitRate = invested > 0 ? roundRate((profit / invested) * 100) : 0;
      return [
        acc.account_name || acc.account_id || '-',
        acc.account_type || '-',
        cur,
        roundByCurrency(acc.cash_balance, cur),
        roundByCurrency(invested, cur),
        roundByCurrency(evalAmt, cur),
        roundByCurrency(profit, cur),
        profitRate
      ];
    });
    XLSX.utils.book_append_sheet(
      wb,
      buildSheet(accountHeaders, accountRows, [20, 12, 8, 15, 15, 15, 15, 10]),
      '계좌별'
    );

    // 3) 종목별
    const holdingHeaders = ['계좌명', '종목명', '티커', '시장', '수량', '평균단가', '현재가', '매입금액', '평가금액', '손익', '수익률', '비중'];
    const holdingRows = holdings.map(h => {
      const cur = h.currency || 'KRW';
      const market = h.market || (cur === 'USD' ? 'US' : 'KR');
      return [
        h.account_name || h.account_id || '-',
        h.asset_name || h.ticker || '-',
        h.ticker || '-',
        market,
        Number(h.quantity || 0),
        roundByCurrency(h.avg_buy_price, cur),
        roundByCurrency(h.current_price, cur),
        roundByCurrency(h.buy_amount, cur),
        roundByCurrency(h.eval_amount, cur),
        roundByCurrency(h.profit_amount, cur),
        roundRate(h.profit_rate),
        roundRate(h.weight)
      ];
    });
    XLSX.utils.book_append_sheet(
      wb,
      buildSheet(holdingHeaders, holdingRows, [18, 22, 12, 8, 10, 14, 14, 15, 15, 15, 10, 10]),
      '종목별'
    );

    // 4) 거래내역
    const logHeaders = ['거래일시(KST)', '계좌명', '종목명', '티커', '구분', '수량', '단가', '수수료/세금', '금액', '통화', '메모'];
    const logRows = logs.map(item => {
      const cur = item.currency || 'KRW';
      const qty = Number(item.quantity || 0);
      const unitPrice = Number(item.unit_price ?? item.price ?? 0);
      const feeAndTax = Number(item.fee || 0) + Number(item.tax || 0);
      const amount = item.settle_amount ?? item.total_amount ?? item.amount ?? (qty * unitPrice);
      return [
        item.trade_date || item.created_at || '-',
        item.account_name || item.account_id || '-',
        item.display_asset_name || item.asset_name || item.ticker || '-',
        item.ticker || '-',
        item.trade_type || '-',
        qty,
        roundByCurrency(unitPrice, cur),
        roundByCurrency(feeAndTax, cur),
        roundByCurrency(amount, cur),
        cur,
        item.memo || item.note || ''
      ];
    });
    XLSX.utils.book_append_sheet(
      wb,
      buildSheet(logHeaders, logRows, [18, 18, 22, 12, 10, 10, 14, 14, 15, 8, 24]),
      '거래내역'
    );

    return wb;
  }

  function setButtonLoadingState(userId, isLoading) {
    const buttons = document.querySelectorAll(`[data-download-user-id="${CSS.escape(userId)}"]`);
    buttons.forEach(btn => {
      if (isLoading) {
        if (!btn.dataset.origText) {
          btn.dataset.origText = btn.textContent.trim() || '다운로드';
        }
        btn.disabled = true;
        btn.textContent = '생성 중...';
        btn.classList.add('opacity-60', 'cursor-not-allowed');
      } else {
        btn.disabled = false;
        btn.textContent = btn.dataset.origText || '다운로드';
        btn.classList.remove('opacity-60', 'cursor-not-allowed');
      }
    });
  }

  async function downloadAdminPortfolioXlsx(userId, triggerBtn) {
    const hasAdminAuth = typeof isCurrentUserAdmin !== 'undefined'
      ? Boolean(isCurrentUserAdmin)
      : Boolean(global.isCurrentUserAdmin);
    if (!hasAdminAuth) {
      global.alert('관리자(ADMIN) 권한이 필요합니다.');
      return;
    }
    const targetUserId = String(userId || '').trim();
    if (!targetUserId) return;

    if (downloadingUsers.has(targetUserId)) {
      return;
    }

    if (typeof global.XLSX === 'undefined') {
      global.alert('엑셀 생성 라이브러리(SheetJS)가 로드되지 않았습니다. 새로고침 후 다시 시도해 주세요.');
      return;
    }

    downloadingUsers.add(targetUserId);
    setButtonLoadingState(targetUserId, true);
    if (triggerBtn) {
      triggerBtn.disabled = true;
    }

    try {
      const params = new URLSearchParams({
        targetUserId,
        account: 'ALL',
        view: 'HOLDINGS',
        t: String(Date.now())
      });
      const res = await fetch(`/api/portfolio?${params.toString()}`, { cache: 'no-cache' });
      const data = await res.json().catch(() => ({}));

      if (res.status === 401 || res.status === 403 || !res.ok || !data.success) {
        throw new Error(data.error || `포트폴리오 조회 실패 (${res.status})`);
      }

      const kst = getKstParts(new Date());
      const wb = buildPortfolioWorkbook(data, kst);

      const rawUserList = typeof cachedUsersList !== 'undefined'
        ? cachedUsersList
        : global.cachedUsersList;
      const userList = Array.isArray(rawUserList) ? rawUserList : [];
      const userObj = userList.find(u => u.user_id === targetUserId) || data.targetUser || {};
      const nickname = sanitizeFilenamePart(userObj.nickname || targetUserId);
      const filename = `포트폴리오_${nickname}_${kst.fileStamp}.xlsx`;

      global.XLSX.writeFile(wb, filename, { bookType: 'xlsx' });
    } catch (err) {
      const msg = err?.message || '포트폴리오 엑셀 파일 생성에 실패했습니다.';
      global.alert(msg);
    } finally {
      downloadingUsers.delete(targetUserId);
      setButtonLoadingState(targetUserId, false);
    }
  }

  global.downloadAdminPortfolioXlsx = downloadAdminPortfolioXlsx;
})(window);
