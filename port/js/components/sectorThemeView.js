// port/js/components/sectorThemeView.js

// ============================================================================
// 1순위 분류 필드 및 2순위 키워드 규칙 상수 (추후 매핑 데이터 주입 용이 구조)
// ============================================================================
const PRIMARY_CLASSIFICATION_FIELDS = {
    sector: ['sector', 'theme', 'sector_name', 'category'],
    marketCap: ['marketCapTier', 'market_cap_tier', 'capSize', 'sizeTier'],
    etfType: ['etfType', 'etf_type', 'productType', 'assetClass', 'asset_class']
};

// 종목별 1순위 수동 매핑 주입용 상수 (ticker 또는 종목명 기준)
const HOLDING_CLASSIFICATION_OVERRIDES = {
    // 예: '005930': { sector: '반도체·AI', marketCap: '대형주', etfType: '개별주' }
};

const DEFAULT_SECTOR_LABEL = '기타';
const DEFAULT_MARKET_CAP_LABEL = '기타';
const DEFAULT_ETF_TYPE_LABEL = '개별주';

const UNCLASSIFIED_SECTOR_COLOR = '#94a3b8';
const SECTOR_PALETTE = [
    '#14b8a6', // teal
    '#2563eb', // blue
    '#4f46e5', // indigo
    '#7c3aed', // violet
    '#e11d48', // rose/crimson
    '#f59e0b', // amber
    '#10b981', // emerald
    '#06b6d4', // cyan
    '#ea580c', // orange
    '#0ea5e9', // sky
    '#a855f7', // purple
    '#84cc16'  // lime
];

const SECTOR_RULES = [
    {
        label: '반도체·AI',
        color: '#4f46e5',
        tickers: ['005930', '000660', '042700', 'NVDA', 'TSM', 'AVGO', 'AMD', 'ASML', 'MU', 'INTC', 'QCOM', 'SOXX', 'SMH', '396500', '381170', '456600', '465610'],
        keywords: ['반도체', 'AI', '인공지능', 'HBM', '필라델피아반도체', '테크TOP10', 'AI테크', 'SOXX', 'SMH']
    },
    {
        label: '미국 대표지수',
        color: '#2563eb',
        tickers: ['SPY', 'VOO', 'IVV', 'SPLG', 'QQQ', 'QQQM', 'DIA', '360750', '379800', '133690', '379810', '360200', '368590', '449180'],
        keywords: ['S&P500', 'S&P 500', '나스닥100', '나스닥 100', '미국나스닥', '미국S&P', '다우존스', '미국테크', 'QQQ', 'SPY', 'VOO', 'IVV', 'SPLG']
    },
    {
        label: '배당·커버드콜',
        color: '#0ea5e9',
        tickers: ['SCHD', 'JEPI', 'JEPQ', 'DIVO', 'O', '458730', '441640', '472160', '476800', '480030', '491620', '453850'],
        keywords: ['배당', '커버드콜', '고배당', '배당다우존스', '배당귀족', '배당성장', '타겟위클리', '타겟데일리', '데일리고정', '프리미엄', '월배당', 'SCHD', 'JEPI', 'JEPQ']
    },
    {
        label: '빅테크·소프트웨어',
        color: '#7c3aed',
        tickers: ['AAPL', 'MSFT', 'GOOGL', 'GOOG', 'AMZN', 'META', 'NFLX', 'PLTR', 'CRM', 'NOW', '035420', '035720'],
        keywords: ['빅테크', '매그니피센트', 'M7', '클라우드', '소프트웨어', '플랫폼', '인터넷', '애플', '마이크로소프트', '아마존', '구글', '메타', '네이버', '카카오']
    },
    {
        label: '2차전지·모빌리티',
        color: '#10b981',
        tickers: ['TSLA', '373220', '006400', '051910', '247540', '086520', '305720'],
        keywords: ['2차전지', '이차전지', '배터리', '전기차', '자율주행', '모빌리티', '테슬라', '에코프로', 'LG에너지']
    },
    {
        label: '바이오·헬스케어',
        color: '#e11d48',
        tickers: ['LLY', 'NVO', 'UNH', 'JNJ', '207940', '068270', '196170'],
        keywords: ['바이오', '헬스케어', '제약', '의약품', '비만치료제', '의료기기']
    },
    {
        label: '금융·리츠',
        color: '#f59e0b',
        tickers: ['JPM', 'BAC', 'BRK.B', '105560', '055550', '086790', '138040', '329200'],
        keywords: ['금융', '은행', '보험', '증권', '지주', '리츠', 'REITs', 'KB금융', '신한지주', '하나금융', '메리츠']
    },
    {
        label: '채권·금리·현금성',
        color: '#06b6d4',
        tickers: ['TLT', 'TMF', 'SGOV', 'BIL', 'SHY', 'IEF', '459580', '423160', '449170', '305080', '453810'],
        keywords: ['채권', '국채', '회사채', '금리', 'CD금리', 'KOFR', '머니마켓', 'MMF', '단기채', '초단기', '미국채', 'TLT', 'SGOV']
    },
    {
        label: '원자재·에너지·방산',
        color: '#ea580c',
        tickers: ['GLD', 'IAU', 'SLV', 'XLE', '411060', '132030', '012450', '329180', '267260'],
        keywords: ['원자재', '금현물', '골드', '원유', '에너지', '방산', '조선', '전력', '원전', '인프라']
    },
    {
        label: '국내 대표지수',
        color: '#14b8a6',
        tickers: ['069500', '102110', '229200', '278530'],
        keywords: ['코스피', 'KOSPI', '코스닥', 'KOSDAQ', '코리아밸류업', '밸류업', '200']
    }
];

const ETF_BRAND_REGEX = /^(KODEX|TIGER|RISE|SOL|ACE|TIMEFOLIO|TIME|KIWOOM|HANARO|PLUS|WON|ARIRANG|KBSTAR|KOSEF)\b/i;
const US_ETF_TICKERS = new Set(['SPY', 'VOO', 'IVV', 'SPLG', 'QQQ', 'QQQM', 'DIA', 'SCHD', 'JEPI', 'JEPQ', 'DIVO', 'SOXX', 'SMH', 'TLT', 'TMF', 'SGOV', 'BIL', 'SHY', 'IEF', 'GLD', 'IAU', 'SLV', 'XLE']);

const MARKET_CAP_RULES = [
    {
        label: '채권·원자재',
        tickers: ['TLT', 'TMF', 'SGOV', 'BIL', 'SHY', 'IEF', 'GLD', 'IAU', 'SLV', '459580', '423160', '449170', '305080', '453810', '411060', '132030'],
        keywords: ['채권', '국채', '금리', 'CD금리', 'KOFR', '머니마켓', 'MMF', '단기채', '금현물', '골드', '원유']
    },
    {
        label: '중소형주',
        tickers: ['229200', 'IWM'],
        keywords: ['코스닥', 'KOSDAQ', '중소형', '스몰캡', '러셀2000', '소형주']
    },
    {
        label: '대형주',
        tickers: ['005930', '000660', '035420', '035720', '373220', '207940', '068270', '105560', '055550', 'AAPL', 'MSFT', 'NVDA', 'GOOGL', 'GOOG', 'AMZN', 'META', 'TSLA', 'AVGO', 'TSM', 'SPY', 'VOO', 'IVV', 'SPLG', 'QQQ', 'QQQM', 'DIA', 'SCHD', '069500', '102110', '360750', '379800', '133690'],
        keywords: ['S&P500', 'S&P 500', '나스닥100', '나스닥 100', '코스피200', 'KOSPI200', '다우존스', '빅테크', 'TOP10', '대형']
    }
];

const ETF_TYPE_RULES = [
    {
        label: '커버드콜',
        tickers: ['JEPI', 'JEPQ', '472160', '476800', '480030', '491620', '441640', '453850'],
        keywords: ['커버드콜', '타겟위클리', '타겟데일리', '데일리고정', '프리미엄', 'JEPI', 'JEPQ']
    },
    {
        label: '배당형',
        tickers: ['SCHD', 'DIVO', '458730'],
        keywords: ['배당', '고배당', '배당다우존스', '배당귀족', '배당성장', 'SCHD', 'DIVO']
    },
    {
        label: '채권·금리형',
        tickers: ['TLT', 'TMF', 'SGOV', 'BIL', 'SHY', 'IEF', '459580', '423160', '449170', '305080', '453810'],
        keywords: ['채권', '국채', '회사채', '금리', 'CD금리', 'KOFR', '머니마켓', 'MMF', '단기채', '초단기', '미국채']
    },
    {
        label: '지수추종',
        tickers: ['SPY', 'VOO', 'IVV', 'SPLG', 'QQQ', 'QQQM', 'DIA', '360750', '379800', '133690', '379810', '360200', '069500', '102110', '229200'],
        keywords: ['S&P500', 'S&P 500', '나스닥100', '나스닥 100', '코스피', '코스닥', '다우존스', '밸류업']
    },
    {
        label: '액티브',
        tickers: [],
        keywords: ['액티브', 'ACTIVE']
    },
    {
        label: '섹터·테마형',
        tickers: ['SOXX', 'SMH', 'GLD', 'IAU', 'SLV', 'XLE', '396500', '381170', '456600', '465610', '305720', '411060', '132030'],
        keywords: ['반도체', 'AI', '2차전지', '이차전지', '빅테크', '바이오', '헬스케어', '방산', '조선', '전력', '원전', '금현물', '골드', '테크']
    }
];

let currentAllocationTab = 'ALLOCATION'; // 'ALLOCATION' | 'SECTOR' | 'COMPOSITION'
let lastSectorHoldings = null;
let lastCompositionHoldings = null;
let lastCompositionSummary = null;

const COMPOSITION_COLORS = [
    '#3b82f6', '#6366f1', '#0ea5e9', '#8b5cf6', '#ec4899',
    '#f59e0b', '#14b8a6', '#f97316', '#ef4444', '#84cc16',
    '#06b6d4', '#a855f7'
];
const CASH_COMPOSITION_COLOR = '#10b981';

function resolvePrimaryField(holding, fieldKeys) {
    if (!holding || typeof holding !== 'object') return null;
    for (const key of fieldKeys) {
        const val = holding[key];
        if (typeof val === 'string') {
            const trimmed = val.trim();
            if (trimmed && trimmed !== '미분류' && trimmed !== '-' && trimmed !== '기타') {
                return trimmed;
            }
        }
    }
    return null;
}

function matchRuleList(holding, rules) {
    const tickerUpper = String(holding.ticker || '').trim().toUpperCase();
    const nameUpper = String(holding.asset_name || holding.name || '').trim().toUpperCase();

    for (const rule of rules) {
        if (Array.isArray(rule.tickers) && tickerUpper && rule.tickers.includes(tickerUpper)) {
            return rule;
        }
        if (Array.isArray(rule.keywords) && nameUpper) {
            const hit = rule.keywords.some(kw => nameUpper.includes(String(kw).toUpperCase()));
            if (hit) return rule;
        }
    }
    return null;
}

function isEtfHolding(holding) {
    const name = String(holding.asset_name || holding.name || '').trim();
    const tickerUpper = String(holding.ticker || '').trim().toUpperCase();
    if (resolvePrimaryField(holding, PRIMARY_CLASSIFICATION_FIELDS.etfType)) return true;
    if (ETF_BRAND_REGEX.test(name) || /\bETF\b/i.test(name)) return true;
    if (US_ETF_TICKERS.has(tickerUpper)) return true;
    return false;
}

function isUnclassifiedSectorLabel(label) {
    const normalized = String(label || '').trim();
    return !normalized || normalized === DEFAULT_SECTOR_LABEL || normalized === '미분류';
}

function getFallbackSectorColor(label) {
    if (isUnclassifiedSectorLabel(label)) return UNCLASSIFIED_SECTOR_COLOR;
    const text = String(label);
    let hash = 0;
    for (let i = 0; i < text.length; i++) {
        hash = ((hash << 5) - hash) + text.charCodeAt(i);
        hash |= 0;
    }
    return SECTOR_PALETTE[Math.abs(hash) % SECTOR_PALETTE.length];
}

function classifyHolding(holding) {
    const tickerKey = String(holding.ticker || '').trim().toUpperCase();
    const nameKey = String(holding.asset_name || holding.name || '').trim();
    const override = HOLDING_CLASSIFICATION_OVERRIDES[tickerKey] || HOLDING_CLASSIFICATION_OVERRIDES[nameKey] || null;

    // 1순위: 오버라이드 또는 종목 객체의 직접 분류 필드
    const primarySector = (override && override.sector) || resolvePrimaryField(holding, PRIMARY_CLASSIFICATION_FIELDS.sector);
    const primaryMarketCap = (override && override.marketCap) || resolvePrimaryField(holding, PRIMARY_CLASSIFICATION_FIELDS.marketCap);
    const primaryEtfType = (override && override.etfType) || resolvePrimaryField(holding, PRIMARY_CLASSIFICATION_FIELDS.etfType);

    // 2순위: 키워드·티커 규칙표, 미분류는 안전하게 기본값('기타' 등)
    const sectorMatch = !primarySector ? matchRuleList(holding, SECTOR_RULES) : null;
    const sector = primarySector || (sectorMatch ? sectorMatch.label : DEFAULT_SECTOR_LABEL);
    const matchedColorRule = sectorMatch || SECTOR_RULES.find(r => r.label === sector);
    const sectorColor = isUnclassifiedSectorLabel(sector)
        ? UNCLASSIFIED_SECTOR_COLOR
        : (matchedColorRule ? matchedColorRule.color : getFallbackSectorColor(sector));

    const capMatch = !primaryMarketCap ? matchRuleList(holding, MARKET_CAP_RULES) : null;
    const marketCap = primaryMarketCap || (capMatch ? capMatch.label : DEFAULT_MARKET_CAP_LABEL);

    let etfType = primaryEtfType;
    if (!etfType) {
        if (isEtfHolding(holding)) {
            const etfMatch = matchRuleList(holding, ETF_TYPE_RULES);
            etfType = etfMatch ? etfMatch.label : '일반 ETF';
        } else {
            etfType = DEFAULT_ETF_TYPE_LABEL;
        }
    }

    return { sector, sectorColor, marketCap, etfType };
}

function escapeHtmlSafe(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function aggregateSectorThemeData(holdings) {
    const validHoldings = (holdings || []).filter(h => !h.isCash && Number(h.eval_amount || 0) > 0);
    if (validHoldings.length === 0) return null;

    // 중복 종목(다른 계좌 동일 티커) 합산
    const mergedMap = new Map();
    validHoldings.forEach(h => {
        const key = h.ticker || h.asset_name;
        const evalAmt = Number(h.eval_amount || 0);
        if (!mergedMap.has(key)) {
            mergedMap.set(key, {
                ...h,
                name: h.asset_name || h.ticker,
                evalAmount: 0
            });
        }
        const entry = mergedMap.get(key);
        entry.evalAmount += evalAmt;
        // 1순위 필드가 뒤쪽 행에만 있을 경우 보완
        PRIMARY_CLASSIFICATION_FIELDS.sector.forEach(f => {
            if (!entry[f] && h[f]) entry[f] = h[f];
        });
        PRIMARY_CLASSIFICATION_FIELDS.marketCap.forEach(f => {
            if (!entry[f] && h[f]) entry[f] = h[f];
        });
        PRIMARY_CLASSIFICATION_FIELDS.etfType.forEach(f => {
            if (!entry[f] && h[f]) entry[f] = h[f];
        });
    });

    const mergedList = Array.from(mergedMap.values()).sort((a, b) => b.evalAmount - a.evalAmount);
    const totalEval = mergedList.reduce((sum, item) => sum + item.evalAmount, 0);
    if (totalEval <= 0) return null;

    // 1) 상위 3종목 합산 비중
    const top3 = mergedList.slice(0, 3);
    const top3Eval = top3.reduce((sum, item) => sum + item.evalAmount, 0);
    const top3Weight = Number(((top3Eval / totalEval) * 100).toFixed(1));
    const top3Names = top3.map(item => item.name).join(' · ');

    let top3Badge = { text: '분산 양호', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' };
    if (top3Weight >= 70) {
        top3Badge = { text: '집중 주의', cls: 'bg-rose-50 text-rose-600 border-rose-200' };
    } else if (top3Weight >= 50) {
        top3Badge = { text: '집중 보통', cls: 'bg-amber-50 text-amber-700 border-amber-200' };
    }

    // 2) 섹터·테마 / 기업 규모 / ETF 유형 집계
    const sectorMap = new Map();
    const capMap = new Map();
    const etfTypeMap = new Map();

    mergedList.forEach(item => {
        const cls = classifyHolding(item);

        if (!sectorMap.has(cls.sector)) {
            sectorMap.set(cls.sector, { label: cls.sector, color: cls.sectorColor, evalAmount: 0, count: 0 });
        }
        const sec = sectorMap.get(cls.sector);
        sec.evalAmount += item.evalAmount;
        sec.count += 1;

        if (!capMap.has(cls.marketCap)) {
            capMap.set(cls.marketCap, { label: cls.marketCap, evalAmount: 0, count: 0 });
        }
        const cap = capMap.get(cls.marketCap);
        cap.evalAmount += item.evalAmount;
        cap.count += 1;

        if (!etfTypeMap.has(cls.etfType)) {
            etfTypeMap.set(cls.etfType, { label: cls.etfType, evalAmount: 0, count: 0 });
        }
        const etf = etfTypeMap.get(cls.etfType);
        etf.evalAmount += item.evalAmount;
        etf.count += 1;
    });

    const toSortedList = (map) => Array.from(map.values())
        .map(item => ({
            ...item,
            weight: Number(((item.evalAmount / totalEval) * 100).toFixed(1))
        }))
        .sort((a, b) => b.evalAmount - a.evalAmount);

    const sectors = toSortedList(sectorMap).sort((a, b) => {
        const aUnclassified = isUnclassifiedSectorLabel(a.label);
        const bUnclassified = isUnclassifiedSectorLabel(b.label);
        if (aUnclassified !== bUnclassified) {
            return aUnclassified ? 1 : -1;
        }
        return b.evalAmount - a.evalAmount;
    });

    const usedColors = new Set();
    let paletteIdx = 0;
    sectors.forEach(sec => {
        if (isUnclassifiedSectorLabel(sec.label)) {
            sec.color = UNCLASSIFIED_SECTOR_COLOR;
            return;
        }
        const matchedRule = SECTOR_RULES.find(r => r.label === sec.label);
        if (matchedRule && !usedColors.has(matchedRule.color)) {
            sec.color = matchedRule.color;
            usedColors.add(matchedRule.color);
            return;
        }
        let nextColor = null;
        for (let i = 0; i < SECTOR_PALETTE.length; i++) {
            const candidate = SECTOR_PALETTE[(paletteIdx + i) % SECTOR_PALETTE.length];
            if (!usedColors.has(candidate)) {
                nextColor = candidate;
                paletteIdx = (paletteIdx + i + 1) % SECTOR_PALETTE.length;
                break;
            }
        }
        if (!nextColor) {
            nextColor = SECTOR_PALETTE[paletteIdx % SECTOR_PALETTE.length];
            paletteIdx = (paletteIdx + 1) % SECTOR_PALETTE.length;
        }
        sec.color = nextColor;
        usedColors.add(nextColor);
    });

    const marketCaps = toSortedList(capMap);
    const etfTypes = toSortedList(etfTypeMap);

    const topSector = sectors[0] || { label: DEFAULT_SECTOR_LABEL, weight: 0, count: 0 };
    let topSectorBadge = { text: '균형 분포', cls: 'bg-blue-50 text-blue-700 border-blue-200' };
    if (topSector.weight >= 50) {
        topSectorBadge = { text: '편중 주의', cls: 'bg-rose-50 text-rose-600 border-rose-200' };
    } else if (topSector.weight >= 30) {
        topSectorBadge = { text: '핵심 비중', cls: 'bg-indigo-50 text-indigo-700 border-indigo-200' };
    }

    return {
        totalEval,
        top3Weight,
        top3Names,
        top3Badge,
        topSector,
        topSectorBadge,
        sectors,
        marketCaps,
        etfTypes
    };
}

function renderSectorThemeView(holdings) {
    lastSectorHoldings = holdings;
    const container = document.getElementById('sectorThemeView');
    if (!container) return;

    const stats = aggregateSectorThemeData(holdings);
    if (!stats) {
        container.innerHTML = `
            <div class="h-[310px] flex items-center justify-center text-slate-400 text-sm bg-slate-50 rounded-lg border border-dashed border-slate-200">
                보유 주식이 없어 섹터·테마 분석을 표시할 수 없습니다.
            </div>`;
        return;
    }

    const stackedSegmentsHtml = stats.sectors.map(sec => {
        const exactPct = stats.totalEval > 0 ? (sec.evalAmount / stats.totalEval) * 100 : 0;
        if (exactPct <= 0) return '';
        return `<div class="h-full transition-all duration-300 first:rounded-l-full last:rounded-r-full" style="width:${exactPct.toFixed(2)}%; background-color:${sec.color}" title="${escapeHtmlSafe(sec.label)} ${sec.weight}%"></div>`;
    }).join('');

    const sectorLegendHtml = stats.sectors.map(sec => `
        <div class="flex items-center justify-between gap-2 min-w-0 py-0.5">
            <div class="flex items-center gap-1.5 min-w-0">
                <span class="w-2.5 h-2.5 rounded-full shrink-0" style="background-color:${sec.color}"></span>
                <span class="text-xs font-medium text-slate-700 truncate">${escapeHtmlSafe(sec.label)}</span>
            </div>
            <span class="text-xs font-bold text-slate-900 tabular-nums shrink-0">${sec.weight}%</span>
        </div>
    `).join('');

    const renderTagPills = (list, toneClass) => list.map(item => `
        <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border ${toneClass}">
            <span>${escapeHtmlSafe(item.label)}</span>
            <span class="font-bold tabular-nums">${item.weight}%</span>
        </span>
    `).join('');

    container.innerHTML = `
        <div class="flex flex-col justify-between h-full min-h-[310px] gap-3">
            <!-- 상단 요약 2칸 -->
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div class="bg-slate-50/80 border border-slate-100 rounded-lg px-3 py-2.5">
                    <div class="flex items-center justify-between gap-2 mb-1">
                        <span class="text-[11px] font-medium text-slate-500">상위 3종목</span>
                        <span class="text-[10px] font-bold px-1.5 py-0.5 rounded-md border ${stats.top3Badge.cls}">${stats.top3Badge.text}</span>
                    </div>
                    <div class="text-lg font-extrabold text-slate-900 tabular-nums leading-tight">${stats.top3Weight}%</div>
                    <div class="text-[10px] text-slate-400 truncate mt-0.5" title="${escapeHtmlSafe(stats.top3Names)}">${escapeHtmlSafe(stats.top3Names)}</div>
                </div>

                <div class="bg-slate-50/80 border border-slate-100 rounded-lg px-3 py-2.5">
                    <div class="flex items-center justify-between gap-2 mb-1">
                        <span class="text-[11px] font-medium text-slate-500">최대 섹터·테마</span>
                        <span class="text-[10px] font-bold px-1.5 py-0.5 rounded-md border ${stats.topSectorBadge.cls}">${stats.topSectorBadge.text}</span>
                    </div>
                    <div class="flex items-baseline gap-1.5 leading-tight">
                        <span class="text-base font-extrabold text-slate-900 truncate">${escapeHtmlSafe(stats.topSector.label)}</span>
                        <span class="text-sm font-extrabold text-blue-600 tabular-nums shrink-0">${stats.topSector.weight}%</span>
                    </div>
                    <div class="text-[10px] text-slate-400 mt-0.5">${stats.topSector.count}개 종목 집중</div>
                </div>
            </div>

            <!-- 중앙: 가로 누적 스택 바 + 범례 목록 -->
            <div class="flex flex-col gap-3 my-auto">
                <div class="w-full h-3 bg-slate-100 rounded-full overflow-hidden flex gap-[1px]">
                    ${stackedSegmentsHtml}
                </div>
                <div class="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-1.5 max-h-[120px] overflow-y-auto pr-1">
                    ${sectorLegendHtml}
                </div>
            </div>

            <!-- 하단: ETF 유형 태그 -->
            <div class="pt-2.5 border-t border-slate-100">
                <div class="text-[11px] font-semibold text-slate-500 mb-1.5">ETF 유형</div>
                <div class="flex flex-wrap gap-1.5">
                    ${renderTagPills(stats.etfTypes, 'bg-blue-50/80 text-blue-700 border-blue-200/70')}
                </div>
            </div>
        </div>
    `;
}

function aggregateAssetCompositionData(holdings, summary) {
    const resolvedSummary = summary || (typeof cachedSummary !== 'undefined' ? cachedSummary : null);
    const mergedMap = new Map();
    let fallbackCash = 0;

    (holdings || []).forEach(h => {
        const evalAmt = Number(h.eval_amount || 0);
        if (evalAmt <= 0) return;
        if (h.isCash) {
            fallbackCash += evalAmt;
            return;
        }
        const key = h.ticker || h.asset_name;
        if (!mergedMap.has(key)) {
            mergedMap.set(key, {
                label: h.asset_name || h.ticker || '기타',
                evalAmount: 0,
                isCash: false
            });
        }
        mergedMap.get(key).evalAmount += evalAmt;
    });

    const cashBalance = resolvedSummary && resolvedSummary.cashBalance !== undefined
        ? Number(resolvedSummary.cashBalance || 0)
        : fallbackCash;
    const currency = (resolvedSummary && resolvedSummary.currency) || 'KRW';

    const items = Array.from(mergedMap.values());
    if (cashBalance > 0) {
        items.push({
            label: currency === 'USD' ? '현금 (USD)' : '현금 (KRW)',
            evalAmount: cashBalance,
            isCash: true
        });
    }

    const sumItems = items.reduce((sum, item) => sum + item.evalAmount, 0);
    const totalAsset = (resolvedSummary && Number(resolvedSummary.netWorth) > 0)
        ? Number(resolvedSummary.netWorth)
        : sumItems;

    if (items.length === 0 || totalAsset <= 0) return null;

    items.sort((a, b) => b.evalAmount - a.evalAmount);

    let colorIdx = 0;
    const enriched = items.map(item => {
        const color = item.isCash
            ? CASH_COMPOSITION_COLOR
            : COMPOSITION_COLORS[colorIdx++ % COMPOSITION_COLORS.length];
        const ratio = item.evalAmount / totalAsset;
        const weight = Number((ratio * 100).toFixed(1));
        return {
            ...item,
            color,
            ratio,
            weight
        };
    });

    return {
        totalAsset,
        currency,
        items: enriched
    };
}

function formatCompactUnit(value, decimals = 1) {
    const rounded = Number(value.toFixed(decimals));
    return rounded.toLocaleString('ko-KR');
}

function formatDonutTotalAsset(amount, currency = 'KRW') {
    const num = Number(amount || 0);
    if (!Number.isFinite(num)) return currency === 'USD' ? '$0' : '0원';

    const sign = num < 0 ? '-' : '';
    const abs = Math.abs(num);

    if (currency === 'USD') {
        if (abs >= 1_000_000) return `${sign}$${formatCompactUnit(abs / 1_000_000, 1)}M`;
        if (abs >= 1_000) return `${sign}$${formatCompactUnit(abs / 1_000, 1)}K`;
        return `${sign}$${Math.round(abs).toLocaleString('en-US')}`;
    }

    if (abs >= 100_000_000) {
        return `${sign}${formatCompactUnit(abs / 100_000_000, 1)}억`;
    }
    if (abs >= 10_000_000) {
        return `${sign}${formatCompactUnit(abs / 1_000_000, 1)}백만`;
    }
    if (abs >= 10_000) {
        return `${sign}${Math.round(abs / 10_000).toLocaleString('ko-KR')}만`;
    }
    return `${sign}${Math.round(abs).toLocaleString('ko-KR')}원`;
}

function renderAssetCompositionView(holdings, summary) {
    lastCompositionHoldings = holdings;
    if (summary !== undefined) {
        lastCompositionSummary = summary;
    }

    const container = document.getElementById('assetCompositionView');
    if (!container) return;

    const data = aggregateAssetCompositionData(holdings, lastCompositionSummary);
    if (!data) {
        container.innerHTML = `
            <div class="h-[310px] flex items-center justify-center text-slate-400 text-sm bg-slate-50 rounded-lg border border-dashed border-slate-200">
                보유 자산이 없어 자산구성을 표시할 수 없습니다.
            </div>`;
        return;
    }

    const fullTotalAssetText = (typeof formatMoney === 'function')
        ? formatMoney(data.totalAsset, data.currency)
        : `${data.currency === 'USD' ? '$' : '₩'}${Math.round(data.totalAsset).toLocaleString('ko-KR')}`;
    const compactTotalAssetText = formatDonutTotalAsset(data.totalAsset, data.currency);

    const radius = 64;
    const circumference = 2 * Math.PI * radius;
    let cumulativeOffset = 0;

    const donutSegmentsHtml = data.items.map(item => {
        const dashLen = Math.max(0, item.ratio * circumference);
        const segment = `
            <circle
                cx="88" cy="88" r="${radius}"
                fill="none"
                stroke="${item.color}"
                stroke-width="20"
                stroke-dasharray="${dashLen.toFixed(2)} ${circumference.toFixed(2)}"
                stroke-dashoffset="${(-cumulativeOffset).toFixed(2)}"
                transform="rotate(-90 88 88)"
            >
                <title>${escapeHtmlSafe(item.label)} ${item.weight}%</title>
            </circle>`;
        cumulativeOffset += dashLen;
        return segment;
    }).join('');

    const legendHtml = data.items.map(item => `
        <div class="flex items-center justify-between gap-2.5 min-w-0 w-full py-1">
            <div class="flex items-center gap-2 min-w-0 flex-1">
                <span class="w-2.5 h-2.5 rounded-full shrink-0" style="background-color:${item.color}"></span>
                <span class="text-xs sm:text-[13px] font-medium text-slate-700 truncate min-w-0" title="${escapeHtmlSafe(item.label)}">${escapeHtmlSafe(item.label)}</span>
            </div>
            <span class="text-xs sm:text-[13px] font-bold text-slate-900 tabular-nums shrink-0 whitespace-nowrap">${item.weight}%</span>
        </div>
    `).join('');

    container.innerHTML = `
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-5 items-center h-full min-h-[310px]">
            <div class="flex items-center justify-center min-w-0 py-1">
                <div class="relative w-[184px] h-[184px] sm:w-[200px] sm:h-[200px] shrink-0">
                    <svg viewBox="0 0 176 176" class="block w-full h-full">
                        <circle cx="88" cy="88" r="${radius}" fill="none" stroke="#f1f5f9" stroke-width="20"></circle>
                        ${donutSegmentsHtml}
                    </svg>
                    <div class="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none px-4">
                        <span class="text-[11px] font-medium text-slate-400">총 자산</span>
                        <span class="text-base sm:text-lg font-extrabold text-slate-900 tabular-nums leading-tight mt-0.5 truncate max-w-[118px]" title="${escapeHtmlSafe(fullTotalAssetText)}">${escapeHtmlSafe(compactTotalAssetText)}</span>
                    </div>
                </div>
            </div>

            <div class="min-w-0 w-full border-t border-slate-100 pt-3 sm:border-t-0 sm:pt-0 sm:border-l sm:pl-5">
                <div class="flex flex-col gap-0.5 max-h-[250px] sm:max-h-[290px] overflow-y-auto pr-1">
                    ${legendHtml}
                </div>
            </div>
        </div>
    `;
}

function getAllocationPanelTab() {
    return currentAllocationTab;
}

function setAllocationPanelTab(tabName) {
    if (tabName === 'INTEREST') {
        if (typeof syncRightPanelInterestMode === 'function') {
            syncRightPanelInterestMode(true);
        }
        return;
    }

    const nextTab = (tabName === 'SECTOR' || tabName === 'COMPOSITION') ? tabName : 'ALLOCATION';
    currentAllocationTab = nextTab;

    if (typeof syncRightPanelInterestMode === 'function') {
        syncRightPanelInterestMode(false);
    }

    const buttons = document.querySelectorAll('#allocationPanelTabs .allocation-tab-btn[data-panel-tab="ALLOCATION"], #allocationPanelTabs .allocation-tab-btn[data-panel-tab="SECTOR"], #allocationPanelTabs .allocation-tab-btn[data-panel-tab="COMPOSITION"]');
    buttons.forEach(btn => {
        const isActive = btn.getAttribute('data-panel-tab') === nextTab;
        btn.className = isActive
            ? 'allocation-tab-btn bg-white px-2.5 py-1 rounded shadow-sm font-bold text-slate-800 transition'
            : 'allocation-tab-btn px-2.5 py-1 rounded font-semibold text-slate-500 hover:text-slate-800 transition';
    });

    const treemapTabs = document.getElementById('treemapModeTabs');
    const treemapChart = document.getElementById('treemapChart');
    const sectorView = document.getElementById('sectorThemeView');
    const compositionView = document.getElementById('assetCompositionView');

    if (nextTab === 'SECTOR') {
        if (treemapTabs) treemapTabs.classList.add('hidden');
        if (treemapChart) treemapChart.classList.add('hidden');
        if (compositionView) compositionView.classList.add('hidden');
        if (sectorView) sectorView.classList.remove('hidden');
        const sourceHoldings = (typeof cachedHoldings !== 'undefined' && Array.isArray(cachedHoldings))
            ? cachedHoldings
            : (lastSectorHoldings || []);
        renderSectorThemeView(sourceHoldings);
    } else if (nextTab === 'COMPOSITION') {
        if (treemapTabs) treemapTabs.classList.add('hidden');
        if (treemapChart) treemapChart.classList.add('hidden');
        if (sectorView) sectorView.classList.add('hidden');
        if (compositionView) compositionView.classList.remove('hidden');
        const sourceHoldings = (typeof cachedHoldings !== 'undefined' && Array.isArray(cachedHoldings))
            ? cachedHoldings
            : (lastCompositionHoldings || []);
        const sourceSummary = (typeof cachedSummary !== 'undefined' && cachedSummary)
            ? cachedSummary
            : lastCompositionSummary;
        renderAssetCompositionView(sourceHoldings, sourceSummary);
    } else {
        if (treemapTabs) treemapTabs.classList.remove('hidden');
        if (treemapChart) treemapChart.classList.remove('hidden');
        if (sectorView) sectorView.classList.add('hidden');
        if (compositionView) compositionView.classList.add('hidden');
        const sourceHoldings = (typeof cachedHoldings !== 'undefined' && Array.isArray(cachedHoldings))
            ? cachedHoldings
            : (typeof lastTreemapHoldings !== 'undefined' ? lastTreemapHoldings : []);
        if (typeof renderTreemapChart === 'function') {
            renderTreemapChart(sourceHoldings);
        }
    }
}

function setupAllocationPanelTabs() {
    const buttons = document.querySelectorAll('.allocation-tab-btn');
    if (!buttons.length) return;
    buttons.forEach(btn => {
        btn.addEventListener('click', () => {
            setAllocationPanelTab(btn.getAttribute('data-panel-tab'));
        });
    });
}

window.SECTOR_RULES = SECTOR_RULES;
window.MARKET_CAP_RULES = MARKET_CAP_RULES;
window.ETF_TYPE_RULES = ETF_TYPE_RULES;
window.HOLDING_CLASSIFICATION_OVERRIDES = HOLDING_CLASSIFICATION_OVERRIDES;
window.classifyHolding = classifyHolding;
window.renderSectorThemeView = renderSectorThemeView;
window.renderAssetCompositionView = renderAssetCompositionView;
window.getAllocationPanelTab = getAllocationPanelTab;
window.setAllocationPanelTab = setAllocationPanelTab;
window.setupAllocationPanelTabs = setupAllocationPanelTabs;

document.addEventListener('DOMContentLoaded', setupAllocationPanelTabs);
