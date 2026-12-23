// port/js/admin-portfolio-export.js
// 관리자 전용 사용자 포트폴리오 전체(ALL) 멀티 시트 .xlsx 생성 및 다운로드 유틸리티

(function (global) {
  'use strict';

  const downloadingUsers = new Set();

  const INT_FMT = '#,##0';
  const USD_FMT = '#,##0.00';
  const QTY_FMT = '#,##0.####';
  const PCT_FMT = '0.00%';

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

  function moneyFmt(currency) {
    return currency === 'USD' ? USD_FMT : INT_FMT;
  }

  function numCell(val, fmt = INT_FMT) {
    const num = Number(val || 0);
    return {
      t: 'n',
      v: Number.isFinite(num) ? num : 0,
      z: fmt
    };
  }

  function formulaCell(formula, fmt = INT_FMT, fallbackVal = 0) {
    const num = Number(fallbackVal || 0);
    return {
      t: 'n',
      f: formula,
      v: Number.isFinite(num) ? num : 0,
      z: fmt
    };
  }

  function buildSheetFromAoa(aoa, colWidths, merges) {
    const ws = global.XLSX.utils.aoa_to_sheet(aoa);
    if (Array.isArray(colWidths) && colWidths.length > 0) {
      ws['!cols'] = colWidths.map(wch => ({ wch }));
    }
    if (Array.isArray(merges) && merges.length > 0) {
      ws['!merges'] = merges;
    }
    return ws;
  }

  function resolveAssetGroup(h) {
    const explicit = String(h.asset_class || h.asset_type || '').trim();
    if (explicit) return explicit;
    const cur = h.currency || 'KRW';
    const market = String(h.market || (cur === 'USD' ? 'US' : 'KR')).toUpperCase();
    return (market === 'US' || cur === 'USD') ? '해외주식' : '국내주식';
  }

  function resolveSectorTheme(h) {
    const candidate = h.sector || h.sector_name || h.theme || h.theme_name || h.industry || h.category;
    const text = String(candidate || '').trim();
    if (text) return text;
    const cur = h.currency || 'KRW';
    const market = String(h.market || (cur === 'USD' ? 'US' : 'KR')).toUpperCase();
    return (market === 'US' || cur === 'USD') ? '해외주식(미분류)' : '국내주식(미분류)';
  }

  function buildSummarySheet(data, kst, displayNick) {
    const summary = data.summary || {};
    const accounts = Array.isArray(data.accounts) ? data.accounts : [];
    const holdings = Array.isArray(data.holdings) ? data.holdings : [];
    const logs = Array.isArray(data.logs) ? data.logs : [];

    const cur = summary.currency || 'KRW';
    const fmt = moneyFmt(cur);
    const summaryTime = data.lastSyncTime || summary.lastUpdated || kst.dateTimeStr;

    const netWorth = roundByCurrency(summary.netWorth, cur);
    const totalStockEval = roundByCurrency(summary.totalStockEval, cur);
    const invested = roundByCurrency(summary.invested, cur);
    const cashBalance = roundByCurrency(summary.cashBalance, cur);
    const profitAmount = roundByCurrency(summary.profitAmount, cur);
    const summaryRateRatio = roundRate(summary.netProfitRate ?? summary.stockProfitRate ?? 0) / 100;

    const stockWeight = netWorth > 0 ? totalStockEval / netWorth : 0;
    const cashWeight = netWorth > 0 ? cashBalance / netWorth : 0;

    const aoa = [
      [`포트폴리오 자산 요약 (${displayNick})`, '', ''],
      ['기준시각(KST)', summaryTime, `기준통화: ${cur}`],
      [],
      ['[핵심 자산 요약]', '', ''],
      ['항목', '금액 / 수치', '비고 / 비중'],
      ['총 순자산', numCell(netWorth, fmt), '주식 평가금 + 예수금(현금)'],
      ['주식 평가금', numCell(totalStockEval, fmt), formulaCell('IF(B6=0,0,B7/B6)', PCT_FMT, stockWeight)],
      ['총 매입원가', numCell(invested, fmt), '보유 종목 매입원가 합계'],
      ['예수금(현금)', numCell(cashBalance, fmt), formulaCell('IF(B6=0,0,B9/B6)', PCT_FMT, cashWeight)],
      ['평가손익', numCell(profitAmount, fmt), '총 순자산 기준 평가손익'],
      ['수익률', numCell(summaryRateRatio, PCT_FMT), '서버 집계 기준'],
      [],
      ['[보유 현황 요약]', '', ''],
      ['항목', '건수 / 수량', '단위'],
      ['개설 계좌 수', numCell(accounts.length, INT_FMT), '개'],
      ['보유 종목 수', numCell(holdings.length, INT_FMT), '종목'],
      ['전체 거래내역', numCell(logs.length, INT_FMT), '건']
    ];

    const merges = [
      { s: { r: 0, c: 0 }, e: { r: 0, c: 2 } },
      { s: { r: 3, c: 0 }, e: { r: 3, c: 2 } },
      { s: { r: 12, c: 0 }, e: { r: 12, c: 2 } }
    ];

    return buildSheetFromAoa(aoa, [22, 20, 28], merges);
  }

  function buildAccountsSheet(data, kst, displayNick) {
    const summary = data.summary || {};
    const accounts = Array.isArray(data.accounts) ? data.accounts : [];
    const holdings = Array.isArray(data.holdings) ? data.holdings : [];
    const summaryTime = data.lastSyncTime || summary.lastUpdated || kst.dateTimeStr;

    const aoa = [
      [`계좌별 자산 현황 (${displayNick})`, '', '', '', '', '', '', ''],
      [`계좌 수: ${accounts.length}개`, `기준시각(KST): ${summaryTime}`, '', '', '', '', '', ''],
      [],
      ['계좌명', '유형', '통화', '예수금', '매입원가', '평가금', '손익', '수익률']
    ];

    const startRow = 5; // 1-based Excel row for first account
    let sumCash = 0;
    let sumInvested = 0;
    let sumEval = 0;

    accounts.forEach((acc, idx) => {
      const r = startRow + idx;
      const cur = acc.currency || 'KRW';
      const fmt = moneyFmt(cur);
      const accHoldings = holdings.filter(h => h.account_id === acc.account_id);
      const cash = roundByCurrency(acc.cash_balance, cur);
      const invested = roundByCurrency(accHoldings.reduce((s, h) => s + Number(h.buy_amount || 0), 0), cur);
      const evalAmt = roundByCurrency(accHoldings.reduce((s, h) => s + Number(h.eval_amount || 0), 0), cur);
      const profit = evalAmt - invested;
      const rateRatio = invested > 0 ? profit / invested : 0;

      sumCash += cash;
      sumInvested += invested;
      sumEval += evalAmt;

      aoa.push([
        acc.account_name || acc.account_id || '-',
        acc.account_type || '-',
        cur,
        numCell(cash, fmt),
        numCell(invested, fmt),
        numCell(evalAmt, fmt),
        formulaCell(`F${r}-E${r}`, fmt, profit),
        formulaCell(`IF(E${r}=0,0,G${r}/E${r})`, PCT_FMT, rateRatio)
      ]);
    });

    if (accounts.length > 0) {
      const endRow = startRow + accounts.length - 1;
      const totRow = endRow + 1;
      const totProfit = sumEval - sumInvested;
      const totRate = sumInvested > 0 ? totProfit / sumInvested : 0;
      const totFmt = accounts.every(a => (a.currency || 'KRW') === 'USD') ? USD_FMT : INT_FMT;

      aoa.push([
        '합계',
        `${accounts.length}개 계좌`,
        '-',
        formulaCell(`SUM(D${startRow}:D${endRow})`, totFmt, sumCash),
        formulaCell(`SUM(E${startRow}:E${endRow})`, totFmt, sumInvested),
        formulaCell(`SUM(F${startRow}:F${endRow})`, totFmt, sumEval),
        formulaCell(`F${totRow}-E${totRow}`, totFmt, totProfit),
        formulaCell(`IF(E${totRow}=0,0,G${totRow}/E${totRow})`, PCT_FMT, totRate)
      ]);
    }

    const merges = [
      { s: { r: 0, c: 0 }, e: { r: 0, c: 7 } }
    ];

    return buildSheetFromAoa(aoa, [22, 14, 8, 16, 16, 16, 16, 12], merges);
  }

  function buildHoldingsSheet(data, kst, displayNick) {
    const summary = data.summary || {};
    const holdings = Array.isArray(data.holdings) ? data.holdings : [];
    const summaryTime = data.lastSyncTime || summary.lastUpdated || kst.dateTimeStr;

    const aoa = [
      [`보유 종목 현황 (${displayNick})`, '', '', '', '', '', '', '', '', '', '', '', ''],
      [`보유 종목 수: ${holdings.length}종목`, `기준시각(KST): ${summaryTime}`, '', '', '', '', '', '', '', '', '', '', ''],
      [],
      ['계좌명', '종목명', '티커', '시장', '통화', '수량', '평균단가', '현재가', '매입금액', '평가금액', '손익', '수익률', '비중']
    ];

    const startRow = 5;
    let sumBuy = 0;
    let sumEval = 0;
    let sumProfit = 0;
    let sumWeight = 0;

    holdings.forEach((h, idx) => {
      const r = startRow + idx;
      const cur = h.currency || 'KRW';
      const fmt = moneyFmt(cur);
      const market = h.market || (cur === 'USD' ? 'US' : 'KR');
      const buyAmt = roundByCurrency(h.buy_amount, cur);
      const evalAmt = roundByCurrency(h.eval_amount, cur);
      const profitAmt = roundByCurrency(h.profit_amount, cur);
      const profitRateRatio = roundRate(h.profit_rate) / 100;
      const weightRatio = roundRate(h.weight) / 100;

      sumBuy += buyAmt;
      sumEval += evalAmt;
      sumProfit += profitAmt;
      sumWeight += weightRatio;

      aoa.push([
        h.account_name || h.account_id || '-',
        h.asset_name || h.ticker || '-',
        h.ticker || '-',
        market,
        cur,
        numCell(Number(h.quantity || 0), QTY_FMT),
        numCell(roundByCurrency(h.avg_buy_price, cur), fmt),
        numCell(roundByCurrency(h.current_price, cur), fmt),
        numCell(buyAmt, fmt),
        numCell(evalAmt, fmt),
        formulaCell(`J${r}-I${r}`, fmt, evalAmt - buyAmt),
        numCell(profitRateRatio, PCT_FMT),
        numCell(weightRatio, PCT_FMT)
      ]);
    });

    if (holdings.length > 0) {
      const endRow = startRow + holdings.length - 1;
      const totRow = endRow + 1;
      const totFmt = holdings.every(h => (h.currency || 'KRW') === 'USD') ? USD_FMT : INT_FMT;
      const totRate = sumBuy > 0 ? sumProfit / sumBuy : 0;

      aoa.push([
        '합계',
        `${holdings.length}종목`,
        '-',
        '-',
        '-',
        '',
        '',
        '',
        formulaCell(`SUM(I${startRow}:I${endRow})`, totFmt, sumBuy),
        formulaCell(`SUM(J${startRow}:J${endRow})`, totFmt, sumEval),
        formulaCell(`SUM(K${startRow}:K${endRow})`, totFmt, sumProfit),
        formulaCell(`IF(I${totRow}=0,0,K${totRow}/I${totRow})`, PCT_FMT, totRate),
        formulaCell(`SUM(M${startRow}:M${endRow})`, PCT_FMT, sumWeight)
      ]);
    }

    const merges = [
      { s: { r: 0, c: 0 }, e: { r: 0, c: 12 } }
    ];

    return buildSheetFromAoa(
      aoa,
      [18, 24, 12, 8, 8, 12, 14, 14, 16, 16, 16, 11, 11],
      merges
    );
  }

  function buildAllocationSectorSheet(data, kst, displayNick) {
    const summary = data.summary || {};
    const accounts = Array.isArray(data.accounts) ? data.accounts : [];
    const holdings = Array.isArray(data.holdings) ? data.holdings : [];
    const summaryTime = data.lastSyncTime || summary.lastUpdated || kst.dateTimeStr;
    const baseCur = summary.currency || 'KRW';
    const baseFmt = moneyFmt(baseCur);

    const aoa = [
      [`자산비중 및 섹터·테마 집계 (${displayNick})`, '', '', '', '', '', ''],
      [`기준시각(KST): ${summaryTime}`, `기준통화: ${baseCur}`, '', '', '', '', ''],
      []
    ];
    const merges = [
      { s: { r: 0, c: 0 }, e: { r: 0, c: 6 } }
    ];

    // 1. 자산군별 비중
    aoa.push(['[1. 자산군별 비중]', '', '']);
    merges.push({ s: { r: aoa.length - 1, c: 0 }, e: { r: aoa.length - 1, c: 2 } });
    aoa.push(['자산군', '평가금액', '비중']);

    const assetGroupMap = new Map();
    holdings.forEach(h => {
      const grp = resolveAssetGroup(h);
      const evalAmt = roundByCurrency(h.eval_amount, h.currency || baseCur);
      assetGroupMap.set(grp, (assetGroupMap.get(grp) || 0) + evalAmt);
    });
    const totalCash = roundByCurrency(summary.cashBalance, baseCur);
    if (totalCash > 0 || assetGroupMap.size === 0) {
      assetGroupMap.set('현금(예수금)', totalCash);
    }

    const assetGroupEntries = Array.from(assetGroupMap.entries()).sort((a, b) => b[1] - a[1]);
    const agStartRow = aoa.length + 1;
    const agTotalRow = agStartRow + assetGroupEntries.length;
    const agSum = assetGroupEntries.reduce((s, [, v]) => s + v, 0);

    assetGroupEntries.forEach(([grp, val], idx) => {
      const r = agStartRow + idx;
      aoa.push([
        grp,
        numCell(val, baseFmt),
        formulaCell(`IF($B$${agTotalRow}=0,0,B${r}/$B$${agTotalRow})`, PCT_FMT, agSum > 0 ? val / agSum : 0)
      ]);
    });
    if (assetGroupEntries.length > 0) {
      const agEndRow = agStartRow + assetGroupEntries.length - 1;
      aoa.push([
        '합계',
        formulaCell(`SUM(B${agStartRow}:B${agEndRow})`, baseFmt, agSum),
        formulaCell(`SUM(C${agStartRow}:C${agEndRow})`, PCT_FMT, agSum > 0 ? 1 : 0)
      ]);
    }

    aoa.push([]);

    // 2. 계좌별 비중
    aoa.push(['[2. 계좌별 비중]', '', '', '', '', '', '']);
    merges.push({ s: { r: aoa.length - 1, c: 0 }, e: { r: aoa.length - 1, c: 6 } });
    aoa.push(['계좌명', '유형', '통화', '주식평가금', '예수금', '계좌총액', '비중']);

    const accStartRow = aoa.length + 1;
    const accTotalRow = accStartRow + accounts.length;
    const accTotals = accounts.map(acc => {
      const cur = acc.currency || 'KRW';
      const accHoldings = holdings.filter(h => h.account_id === acc.account_id);
      const stockEval = roundByCurrency(accHoldings.reduce((s, h) => s + Number(h.eval_amount || 0), 0), cur);
      const cash = roundByCurrency(acc.cash_balance, cur);
      return { acc, cur, stockEval, cash, total: stockEval + cash };
    });
    const accGrandTotal = accTotals.reduce((s, item) => s + item.total, 0);
    const accGrandStock = accTotals.reduce((s, item) => s + item.stockEval, 0);
    const accGrandCash = accTotals.reduce((s, item) => s + item.cash, 0);

    accTotals.forEach((item, idx) => {
      const r = accStartRow + idx;
      const fmt = moneyFmt(item.cur);
      aoa.push([
        item.acc.account_name || item.acc.account_id || '-',
        item.acc.account_type || '-',
        item.cur,
        numCell(item.stockEval, fmt),
        numCell(item.cash, fmt),
        formulaCell(`D${r}+E${r}`, fmt, item.total),
        formulaCell(`IF($F$${accTotalRow}=0,0,F${r}/$F$${accTotalRow})`, PCT_FMT, accGrandTotal > 0 ? item.total / accGrandTotal : 0)
      ]);
    });
    if (accounts.length > 0) {
      const accEndRow = accStartRow + accounts.length - 1;
      aoa.push([
        '합계',
        `${accounts.length}개 계좌`,
        '-',
        formulaCell(`SUM(D${accStartRow}:D${accEndRow})`, baseFmt, accGrandStock),
        formulaCell(`SUM(E${accStartRow}:E${accEndRow})`, baseFmt, accGrandCash),
        formulaCell(`SUM(F${accStartRow}:F${accEndRow})`, baseFmt, accGrandTotal),
        formulaCell(`SUM(G${accStartRow}:G${accEndRow})`, PCT_FMT, accGrandTotal > 0 ? 1 : 0)
      ]);
    }

    aoa.push([]);

    // 3. 섹터·테마별 합계·비중
    aoa.push(['[3. 섹터·테마별 합계 및 비중]', '', '', '', '', '', '']);
    merges.push({ s: { r: aoa.length - 1, c: 0 }, e: { r: aoa.length - 1, c: 6 } });
    aoa.push(['섹터/테마', '종목수', '매입금액', '평가금액', '손익', '수익률', '비중']);

    const sectorMap = new Map();
    holdings.forEach(h => {
      const key = resolveSectorTheme(h);
      const cur = h.currency || baseCur;
      const buyAmt = roundByCurrency(h.buy_amount, cur);
      const evalAmt = roundByCurrency(h.eval_amount, cur);
      const prev = sectorMap.get(key) || { count: 0, buyAmt: 0, evalAmt: 0 };
      prev.count += 1;
      prev.buyAmt += buyAmt;
      prev.evalAmt += evalAmt;
      sectorMap.set(key, prev);
    });

    const sectorEntries = Array.from(sectorMap.entries()).sort((a, b) => b[1].evalAmt - a[1].evalAmt);
    const secStartRow = aoa.length + 1;
    const secTotalRow = secStartRow + sectorEntries.length;
    const secTotalBuy = sectorEntries.reduce((s, [, v]) => s + v.buyAmt, 0);
    const secTotalEval = sectorEntries.reduce((s, [, v]) => s + v.evalAmt, 0);
    const secTotalCount = sectorEntries.reduce((s, [, v]) => s + v.count, 0);

    sectorEntries.forEach(([secName, info], idx) => {
      const r = secStartRow + idx;
      const profit = info.evalAmt - info.buyAmt;
      const rate = info.buyAmt > 0 ? profit / info.buyAmt : 0;
      const weight = secTotalEval > 0 ? info.evalAmt / secTotalEval : 0;
      aoa.push([
        secName,
        numCell(info.count, INT_FMT),
        numCell(info.buyAmt, baseFmt),
        numCell(info.evalAmt, baseFmt),
        formulaCell(`D${r}-C${r}`, baseFmt, profit),
        formulaCell(`IF(C${r}=0,0,E${r}/C${r})`, PCT_FMT, rate),
        formulaCell(`IF($D$${secTotalRow}=0,0,D${r}/$D$${secTotalRow})`, PCT_FMT, weight)
      ]);
    });
    if (sectorEntries.length > 0) {
      const secEndRow = secStartRow + sectorEntries.length - 1;
      const totProfit = secTotalEval - secTotalBuy;
      const totRate = secTotalBuy > 0 ? totProfit / secTotalBuy : 0;
      aoa.push([
        '합계',
        formulaCell(`SUM(B${secStartRow}:B${secEndRow})`, INT_FMT, secTotalCount),
        formulaCell(`SUM(C${secStartRow}:C${secEndRow})`, baseFmt, secTotalBuy),
        formulaCell(`SUM(D${secStartRow}:D${secEndRow})`, baseFmt, secTotalEval),
        formulaCell(`D${secTotalRow}-C${secTotalRow}`, baseFmt, totProfit),
        formulaCell(`IF(C${secTotalRow}=0,0,E${secTotalRow}/C${secTotalRow})`, PCT_FMT, totRate),
        formulaCell(`SUM(G${secStartRow}:G${secEndRow})`, PCT_FMT, secTotalEval > 0 ? 1 : 0)
      ]);
    }

    aoa.push([]);

    // 4. 종목별 비중
    aoa.push(['[4. 종목별 비중]', '', '', '', '', '']);
    merges.push({ s: { r: aoa.length - 1, c: 0 }, e: { r: aoa.length - 1, c: 5 } });
    aoa.push(['종목명', '티커', '계좌명', '섹터/테마', '평가금액', '비중']);

    const sortedHoldings = [...holdings].sort((a, b) => Number(b.eval_amount || 0) - Number(a.eval_amount || 0));
    const hStartRow = aoa.length + 1;
    const hTotalRow = hStartRow + sortedHoldings.length;
    const hTotalEval = sortedHoldings.reduce((s, h) => s + roundByCurrency(h.eval_amount, h.currency || baseCur), 0);

    sortedHoldings.forEach((h, idx) => {
      const r = hStartRow + idx;
      const cur = h.currency || baseCur;
      const evalAmt = roundByCurrency(h.eval_amount, cur);
      const weight = hTotalEval > 0 ? evalAmt / hTotalEval : 0;
      aoa.push([
        h.asset_name || h.ticker || '-',
        h.ticker || '-',
        h.account_name || h.account_id || '-',
        resolveSectorTheme(h),
        numCell(evalAmt, moneyFmt(cur)),
        formulaCell(`IF($E$${hTotalRow}=0,0,E${r}/$E$${hTotalRow})`, PCT_FMT, weight)
      ]);
    });
    if (sortedHoldings.length > 0) {
      const hEndRow = hStartRow + sortedHoldings.length - 1;
      aoa.push([
        '합계',
        `${sortedHoldings.length}종목`,
        '-',
        '-',
        formulaCell(`SUM(E${hStartRow}:E${hEndRow})`, baseFmt, hTotalEval),
        formulaCell(`SUM(F${hStartRow}:F${hEndRow})`, PCT_FMT, hTotalEval > 0 ? 1 : 0)
      ]);
    }

    return buildSheetFromAoa(aoa, [24, 16, 16, 18, 16, 16, 12], merges);
  }

  function buildLogsSheet(filteredLogs) {
    const logHeaders = ['거래일시(KST)', '계좌명', '종목명', '티커', '구분', '수량', '단가', '수수료/세금', '금액', '통화', '메모'];
    const aoa = [logHeaders];

    filteredLogs.forEach(item => {
      const cur = item.currency || 'KRW';
      const fmt = moneyFmt(cur);
      const qty = Number(item.quantity || 0);
      const unitPrice = Number(item.unit_price ?? item.price ?? 0);
      const feeAndTax = Number(item.fee || 0) + Number(item.tax || 0);
      const amount = item.settle_amount ?? item.total_amount ?? item.amount ?? (qty * unitPrice);

      aoa.push([
        item.trade_date || item.created_at || '-',
        item.account_name || item.account_id || '-',
        item.display_asset_name || item.asset_name || item.ticker || '-',
        item.ticker || '-',
        item.trade_type || '-',
        numCell(qty, QTY_FMT),
        numCell(roundByCurrency(unitPrice, cur), fmt),
        numCell(roundByCurrency(feeAndTax, cur), fmt),
        numCell(roundByCurrency(amount, cur), fmt),
        cur,
        item.memo || item.note || ''
      ]);
    });

    return buildSheetFromAoa(aoa, [20, 18, 22, 12, 10, 12, 14, 14, 16, 8, 26]);
  }

  function buildPortfolioWorkbook(data, kst, displayNick) {
    const XLSX = global.XLSX;
    const wb = XLSX.utils.book_new();
    const logs = Array.isArray(data.logs) ? data.logs : [];

    // 1) 자산요약
    XLSX.utils.book_append_sheet(wb, buildSummarySheet(data, kst, displayNick), '자산요약');

    // 2) 계좌별
    XLSX.utils.book_append_sheet(wb, buildAccountsSheet(data, kst, displayNick), '계좌별');

    // 3) 종목별
    XLSX.utils.book_append_sheet(wb, buildHoldingsSheet(data, kst, displayNick), '종목별');

    // 4) 자산비중_섹터테마
    XLSX.utils.book_append_sheet(wb, buildAllocationSectorSheet(data, kst, displayNick), '자산비중_섹터테마');

    // 5) 거래내역_전체
    XLSX.utils.book_append_sheet(wb, buildLogsSheet(logs), '거래내역_전체');

    // 6) 거래내역_매수매도
    const tradeLogs = logs.filter(item => {
      const t = String(item.trade_type || '').trim();
      return t === '매수' || t === '매도';
    });
    XLSX.utils.book_append_sheet(wb, buildLogsSheet(tradeLogs), '거래내역_매수매도');

    // 7) 거래내역_분배배당금
    const dividendLogs = logs.filter(item => {
      const t = String(item.trade_type || '').trim();
      return t === '분배금' || t === '배당금';
    });
    XLSX.utils.book_append_sheet(wb, buildLogsSheet(dividendLogs), '거래내역_분배배당금');

    // 8) 거래내역_입금출금이자
    const transferLogs = logs.filter(item => {
      const t = String(item.trade_type || '').trim();
      return t === '입금' || t === '출금' || t === '이자';
    });
    XLSX.utils.book_append_sheet(wb, buildLogsSheet(transferLogs), '거래내역_입금출금이자');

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
    const targetUserId = String(userId || '').trim();
    if (!targetUserId) return;

    if (!hasAdminAuth) {
      const canAccessPortfolio = typeof canCurrentUserAccessAdminPortfolio === 'function'
        ? Boolean(canCurrentUserAccessAdminPortfolio())
        : (typeof global.canCurrentUserAccessAdminPortfolio === 'function'
          ? Boolean(global.canCurrentUserAccessAdminPortfolio())
          : false);
      if (!canAccessPortfolio) {
        global.alert('포트폴리오 내보내기 권한이 없습니다.');
        return;
      }

      const loginUserId = typeof currentLoginUserId !== 'undefined'
        ? String(currentLoginUserId || '').trim()
        : String(global.currentLoginUserId || '').trim();
      if (!loginUserId || targetUserId !== loginUserId) {
        global.alert('본인의 포트폴리오만 다운로드할 수 있습니다.');
        return;
      }
    }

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

      const rawUserList = typeof cachedUsersList !== 'undefined'
        ? cachedUsersList
        : global.cachedUsersList;
      const userList = Array.isArray(rawUserList) ? rawUserList : [];
      const userObj = userList.find(u => u.user_id === targetUserId) || data.targetUser || {};
      const displayNick = userObj.nickname || targetUserId;
      const nickname = sanitizeFilenamePart(displayNick);

      const kst = getKstParts(new Date());
      const wb = buildPortfolioWorkbook(data, kst, displayNick);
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
