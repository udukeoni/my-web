// functions/api/admin-site-stats.js
// 관리자(ADMIN) 전용 사이트 관리 계기판 통계·DB 용량·트래픽·소스/DB 구조 트리 API
import { getKstDateTimeString } from '../_utils/mail.js';

const TABLE_AVG_ROW_BYTES = {
    users: 340,
    login_logs: 240,
    accounts: 180,
    holdings: 160,
    trade_logs: 220,
    daily_snapshots: 140,
    assets: 150,
    price_cache: 220,
    fgi_data: 110,
    admin_messages: 380,
    suggestions: 420,
    rebalance_settings: 120,
    site_settings: 140,
    ip_blocks: 180,
    email_verifications: 150,
    dividend_history: 180,
    interest_rates: 150
};

const TABLE_DESCRIPTIONS = {
    users: '회원 계정 및 Google OAuth 연동',
    login_logs: '로그인 감사 로그 (성공/실패/IP)',
    accounts: '사용자별 증권/은행 계좌',
    holdings: '계좌별 보유 종목 및 수량',
    trade_logs: '매수/매도/배당/입출금 거래 원장',
    daily_snapshots: '일별 계좌·종합 자산 스냅샷',
    assets: '국내/해외 종목 마스터 및 현재가',
    price_cache: '실시간 시세 및 환율 L2 영속 캐시',
    fgi_data: 'CNN S&P500 공포탐욕지수',
    admin_messages: '관리자/사용자 쪽지함',
    suggestions: '건의 게시판 게시글',
    rebalance_settings: '계좌별 목표비중 및 리밸런싱 밴드',
    site_settings: '전역 권한/기능 노출 설정',
    ip_blocks: '차단된 IP 목록 및 사유',
    email_verifications: '구 이메일 인증 기록(레거시)'
};

const PRIORITY_TABLES = [
    'users',
    'login_logs',
    'accounts',
    'holdings',
    'trade_logs',
    'daily_snapshots',
    'assets',
    'price_cache',
    'fgi_data',
    'admin_messages',
    'suggestions',
    'rebalance_settings',
    'site_settings',
    'ip_blocks'
];

// 정적 소스 구조 매니페스트 (Workers 런타임은 로컬 FS 접근 불가하므로 주요 모듈 규모/역할 메타데이터 유지)
const SOURCE_TREE_MANIFEST = [
    {
        id: 'pages',
        name: 'HTML 페이지',
        path: '/*.html, /port/*.html',
        description: '사용자 대면 정적 페이지',
        items: [
            { name: 'index.html', path: 'index.html', bytes: 50283, role: '메인 공포탐욕지수 및 Google OAuth 로그인' },
            { name: 'portfolio.html', path: 'port/portfolio.html', bytes: 36046, role: '자산 포트폴리오 대시보드(6대 뷰 탭)' },
            { name: 'admin-users.html', path: 'port/admin-users.html', bytes: 236634, role: '사용자·로그인·권한·사이트 통합 관리' },
            { name: 'trend-history.html', path: 'port/trend-history.html', bytes: 8818, role: '일별 자산 변동 기록 장부' },
            { name: 'policy.html', path: 'port/policy.html', bytes: 28229, role: '이용약관 및 개인정보 처리방침' }
        ]
    },
    {
        id: 'frontend-js',
        name: '프론트엔드 JS/CSS',
        path: 'port/js/, port/css/',
        description: '대시보드 상태·차트·실시간 시세 컨트롤러',
        items: [
            { name: 'app.js', path: 'port/js/app.js', bytes: 83177, role: '포트폴리오 메인 상태 및 CRUD/OCR 제어' },
            { name: 'livePrices.js', path: 'port/js/livePrices.js', bytes: 12392, role: 'KST 장 상태별 실시간 시세·환율 폴링' },
            { name: 'assetListTable.js', path: 'port/js/components/assetListTable.js', bytes: 60827, role: '보유종목·리밸런싱·거래원장 UI' },
            { name: 'sectorThemeView.js', path: 'port/js/components/sectorThemeView.js', bytes: 33771, role: '섹터/테마 분석 뷰 컴포넌트' },
            { name: 'dividendChart.js', path: 'port/js/components/dividendChart.js', bytes: 24273, role: '분배/배당금 월간 추이 차트' },
            { name: 'summaryCard.js', path: 'port/js/components/summaryCard.js', bytes: 19009, role: '총 순자산·3대 지표·자산 추이 차트' },
            { name: 'treemapChart.js', path: 'port/js/components/treemapChart.js', bytes: 17818, role: '자산 비중 트리맵 차트' },
            { name: 'expectedInterestView.js', path: 'port/js/components/expectedInterestView.js', bytes: 14533, role: '예상 이자·배당 수익률 뷰' },
            { name: 'dashboard.css', path: 'port/css/dashboard.css', bytes: 726, role: '실시간 시세 플래시/펄스 스타일' }
        ]
    },
    {
        id: 'functions-api',
        name: 'Cloudflare Pages Functions (API)',
        path: 'functions/api/',
        description: 'D1 연동 서버리스 API 엔드포인트',
        items: [
            { name: 'suggestions.js', path: 'functions/api/suggestions.js', bytes: 36666, role: '건의 게시판 CRUD 및 필터링' },
            { name: 'admin-messages.js', path: 'functions/api/admin-messages.js', bytes: 31068, role: '관리자/사용자 쪽지함' },
            { name: 'admin-users.js', path: 'functions/api/admin-users.js', bytes: 22275, role: '회원 목록·감사 로그·계정 관리' },
            { name: 'portfolio.js', path: 'functions/api/portfolio.js', bytes: 21176, role: '계좌·잔고·원장·스냅샷 통합 조회' },
            { name: 'accounts.js', path: 'functions/api/accounts.js', bytes: 15632, role: '계좌 개설 및 기본 설정' },
            { name: 'auth.js', path: 'functions/api/auth.js', bytes: 15420, role: '세션 검증 및 로그아웃' },
            { name: 'trade.js', path: 'functions/api/trade.js', bytes: 15274, role: '거래내역 CRUD 및 예수금 원자적 갱신' },
            { name: 'ip-blocks.js', path: 'functions/api/ip-blocks.js', bytes: 10582, role: 'IP 차단 목록 및 해제 관리' },
            { name: 'sync-interest-rates.js', path: 'functions/api/sync-interest-rates.js', bytes: 7971, role: '기준/시장 금리 동기화' },
            { name: 'interest-rates.js', path: 'functions/api/interest-rates.js', bytes: 7962, role: '금리 데이터 조회' },
            { name: 'register.js', path: 'functions/api/register.js', bytes: 7619, role: '구 회원가입(410 비활성)' },
            { name: 'site-settings.js', path: 'functions/api/site-settings.js', bytes: 7576, role: '전역 권한설정 조회/저장' },
            { name: 'prices.js', path: 'functions/api/prices.js', bytes: 6883, role: '배치 시세·환율·장 상태 조회' },
            { name: 'email-verify.js', path: 'functions/api/email-verify.js', bytes: 6660, role: '구 이메일 인증(410 비활성)' },
            { name: 'snapshot-daily.js', path: 'functions/api/snapshot-daily.js', bytes: 6404, role: '일별 자산 스냅샷 배치 저장' },
            { name: 'change-password.js', path: 'functions/api/change-password.js', bytes: 5283, role: '레거시 비밀번호 변경' },
            { name: 'trend-history.js', path: 'functions/api/trend-history.js', bytes: 4891, role: '일별 자산 변동 장부 조회' },
            { name: 'search-stock.js', path: 'functions/api/search-stock.js', bytes: 3419, role: '네이버 증권 종목 검색 프록시' },
            { name: 'dividends.js', path: 'functions/api/dividends.js', bytes: 3305, role: '배당/분배금 내역 조회' },
            { name: 'sync-prices.js', path: 'functions/api/sync-prices.js', bytes: 2841, role: '전체 종목 종가 배치 동기화' },
            { name: 'rebalance.js', path: 'functions/api/rebalance.js', bytes: 2748, role: '목표비중 및 밴드 일괄 저장' },
            { name: 'sync-dividends.js', path: 'functions/api/sync-dividends.js', bytes: 2393, role: '배당 이력 동기화' },
            { name: 'sync-fgi.js', path: 'functions/api/sync-fgi.js', bytes: 1821, role: 'CNN 공포탐욕지수 동기화' },
            { name: 'fgi.js', path: 'functions/api/fgi.js', bytes: 1290, role: 'D1 최신 공포탐욕지수 조회' },
            { name: 'fx-rate.js', path: 'functions/api/fx-rate.js', bytes: 1077, role: '실시간 USD/KRW 환율 조회' },
            { name: 'admin-site-stats.js', path: 'functions/api/admin-site-stats.js', bytes: 12800, role: '관리자 전용 사이트 운영 계기판 API' }
        ]
    },
    {
        id: 'functions-utils',
        name: '공용 유틸 · 미들웨어',
        path: 'functions/_utils/, functions/port/',
        description: '인증 게이트웨이, 4계층 시세 캐시, KST·보안 유틸',
        items: [
            { name: 'quotes.js', path: 'functions/_utils/quotes.js', bytes: 28774, role: '국내/해외 시세·환율 4계층 캐시' },
            { name: 'dividends.js', path: 'functions/_utils/dividends.js', bytes: 20521, role: '배당금 계산 및 동기화 유틸' },
            { name: 'valuation.js', path: 'functions/_utils/valuation.js', bytes: 11556, role: '계좌 평가금·수익률 계산 유틸' },
            { name: 'mail.js', path: 'functions/_utils/mail.js', bytes: 6053, role: 'KST 시각 포맷터 및 메일 유틸' },
            { name: 'board-filter.js', path: 'functions/_utils/board-filter.js', bytes: 5333, role: '게시판 스팸·금칙어 필터' },
            { name: 'password.js', path: 'functions/_utils/password.js', bytes: 2840, role: '한영 키 변환 및 SHA-256 해시' },
            { name: 'ip-blocks.js', path: 'functions/_utils/ip-blocks.js', bytes: 2230, role: 'IP 차단 검증 유틸' },
            { name: '_middleware.js', path: 'functions/port/_middleware.js', bytes: 1774, role: '/port/* 경로 auth_token 세션 게이트' }
        ]
    },
    {
        id: 'infra-sql',
        name: '인프라 · SQL · 배치',
        path: 'wrangler.toml, sql/, scripts/, .github/',
        description: 'D1 바인딩, 스키마, 동기화 스크립트, GitHub Actions',
        items: [
            { name: 'wrangler.toml', path: 'wrangler.toml', bytes: 167, role: 'Cloudflare Pages & D1(portfolio-db) 바인딩' },
            { name: 'sync-prices.yml', path: '.github/workflows/sync-prices.yml', bytes: 1184, role: '6시간 주기 주가·스냅샷 배치' },
            { name: 'daily_fgi.yml', path: '.github/workflows/daily_fgi.yml', bytes: 510, role: '6시간 주기 공포탐욕지수 배치' },
            { name: 'sync-interest-rates.yml', path: '.github/workflows/sync-interest-rates.yml', bytes: 527, role: '시장 금리 동기화 배치' },
            { name: 'sync-d1.ps1', path: 'scripts/sync-d1.ps1', bytes: 7167, role: '원격 D1 백업 및 로컬 동기화' },
            { name: 'schema.sql', path: 'sql/schema.sql', bytes: 5273, role: '기본 통합 DB 스키마' },
            { name: 'create_users.sql', path: 'sql/create_users.sql', bytes: 3810, role: 'users/login_logs/admin_messages DDL' }
        ]
    }
];

function jsonResponse(body, status = 200) {
    return new Response(JSON.stringify(body), {
        status,
        headers: {
            'Content-Type': 'application/json; charset=UTF-8',
            'Cache-Control': 'no-cache'
        }
    });
}

function verifySession(request) {
    const cookieHeader = request.headers.get('Cookie') || '';
    const cookies = Object.fromEntries(
        cookieHeader.split(';').map(c => {
            const [k, ...v] = c.trim().split('=');
            return [k, v.join('=')];
        })
    );

    const token = cookies['auth_token'];
    if (!token) return { valid: false, error: '인증 세션이 없습니다. 로그인해 주세요.', status: 401 };

    try {
        const decoded = decodeURIComponent(escape(atob(token)));
        const session = JSON.parse(decoded);
        if (!session || !session.user_id) {
            return { valid: false, error: '세션 정보가 올바르지 않습니다.', status: 401 };
        }
        return { valid: true, session };
    } catch (_) {
        return { valid: false, error: '세션 정보가 올바르지 않습니다.', status: 401 };
    }
}

async function resolveAdminUser(db, session) {
    const dbUser = await db.prepare(
        'SELECT user_id, nickname, role, status FROM users WHERE user_id = ?'
    ).bind(session.user_id).first();

    if (!dbUser) {
        return { ok: false, status: 401, error: '유효하지 않은 사용자 세션입니다.' };
    }
    if (dbUser.status === 'BLOCKED') {
        return { ok: false, status: 403, error: '정지(차단)된 계정은 접근할 수 없습니다.' };
    }

    const isAdmin = dbUser.role === 'ADMIN' || dbUser.user_id === 'antmaster84';
    if (!isAdmin) {
        return { ok: false, status: 403, error: '관리자(ADMIN)만 사이트 관리 통계를 조회할 수 있습니다.' };
    }

    return { ok: true, user: dbUser };
}

function pickDateColumn(columns) {
    const colSet = new Set(columns.map(c => String(c.name || '').toLowerCase()));
    const candidates = [
        'attempt_time',
        'created_at',
        'updated_at',
        'fetched_at',
        'blocked_at',
        'snapshot_date',
        'trade_date'
    ];
    return candidates.find(c => colSet.has(c)) || null;
}

function buildLast7DaysList(todayKst) {
    const [y, m, d] = todayKst.split('-').map(Number);
    const baseUtc = Date.UTC(y, m - 1, d);
    const days = [];
    for (let i = 6; i >= 0; i--) {
        const dt = new Date(baseUtc - i * 86400000);
        const yy = dt.getUTCFullYear();
        const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
        const dd = String(dt.getUTCDate()).padStart(2, '0');
        days.push(`${yy}-${mm}-${dd}`);
    }
    return days;
}

function toKstYearMonth(isoString) {
    if (!isoString) return null;
    const ms = Date.parse(isoString);
    if (!Number.isFinite(ms)) return null;
    const kstDate = new Date(ms + 9 * 3600 * 1000);
    const y = kstDate.getUTCFullYear();
    const m = String(kstDate.getUTCMonth() + 1).padStart(2, '0');
    return `${y}-${m}`;
}

function extractCfErrorDiag(httpStatus, payload, apiToken, accountId, extra = {}) {
    const rawErrors = Array.isArray(payload?.errors) ? payload.errors : [];
    const sanitize = (text) => {
        let s = String(text ?? '');
        if (apiToken) s = s.split(apiToken).join('[REDACTED]');
        if (accountId) s = s.split(accountId).join('[REDACTED]');
        s = s.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]');
        return s;
    };
    const errors = rawErrors.map(e => ({
        code: e?.code ?? null,
        message: sanitize(e?.message || '')
    }));
    if (errors.length === 0 && extra.rawText) {
        errors.push({
            code: null,
            message: sanitize(String(extra.rawText).slice(0, 200))
        });
    }
    let category = 'HTTP_ERROR';
    if (httpStatus === 401) category = '401_UNAUTHORIZED';
    else if (httpStatus === 403) category = '403_FORBIDDEN';
    else if (httpStatus === 404) category = '404_NOT_FOUND';
    else if (httpStatus >= 500) category = '5XX_UPSTREAM_ERROR';
    return {
        http_status: httpStatus,
        category,
        errors,
        ...(extra.projectName ? { project_name: extra.projectName } : {}),
        ...(extra.page ? { page: extra.page } : {})
    };
}

async function fetchCloudflareMonthlyPagesBuilds(env, targetYearMonth) {
    const apiToken = typeof env?.CF_API_TOKEN === 'string' ? env.CF_API_TOKEN.trim() : '';
    const accountId = typeof env?.CF_ACCOUNT_ID === 'string' ? env.CF_ACCOUNT_ID.trim() : '';
    const projectName = (typeof env?.CF_PAGES_PROJECT_NAME === 'string' && env.CF_PAGES_PROJECT_NAME.trim())
        ? env.CF_PAGES_PROJECT_NAME.trim()
        : 'sleepingant';

    if (!apiToken || !accountId) {
        const missing = [];
        if (!apiToken) missing.push('CF_API_TOKEN');
        if (!accountId) missing.push('CF_ACCOUNT_ID');
        return {
            status: 'UNCONFIGURED',
            monthly_builds: null,
            year_month_kst: targetYearMonth,
            diag: {
                http_status: null,
                category: 'UNCONFIGURED',
                missing,
                errors: []
            }
        };
    }

    const perPage = 25;
    const maxPages = 25;
    let monthlyBuilds = 0;
    let pagesFetched = 0;

    try {
        for (let page = 1; page <= maxPages; page++) {
            const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/pages/projects/${encodeURIComponent(projectName)}/deployments?per_page=${perPage}&page=${page}`;
            const res = await fetch(url, {
                method: 'GET',
                headers: {
                    'Authorization': `Bearer ${apiToken}`,
                    'Content-Type': 'application/json'
                }
            });

            const rawText = await res.text().catch(() => '');
            let payload = null;
            try {
                payload = rawText ? JSON.parse(rawText) : null;
            } catch (_) {
                payload = null;
            }

            if (!res.ok) {
                const diag = extractCfErrorDiag(res.status, payload, apiToken, accountId, {
                    projectName,
                    page,
                    rawText: payload ? '' : rawText
                });
                let status = 'ERROR';
                if (res.status === 401 || res.status === 403) status = 'UNAUTHORIZED';
                else if (res.status === 404) status = 'NOT_FOUND';
                return {
                    status,
                    monthly_builds: null,
                    year_month_kst: targetYearMonth,
                    diag
                };
            }

            if (!payload || payload.success !== true || !Array.isArray(payload.result)) {
                return {
                    status: 'ERROR',
                    monthly_builds: null,
                    year_month_kst: targetYearMonth,
                    diag: extractCfErrorDiag(res.status, payload, apiToken, accountId, {
                        projectName,
                        page,
                        rawText: payload ? '' : rawText
                    })
                };
            }

            pagesFetched += 1;
            const deployments = payload.result;
            if (deployments.length === 0) break;

            let reachedOlderMonth = false;
            for (const dep of deployments) {
                const depYm = toKstYearMonth(dep?.created_on);
                if (!depYm) continue;
                if (depYm === targetYearMonth) {
                    monthlyBuilds += 1;
                } else if (depYm < targetYearMonth) {
                    reachedOlderMonth = true;
                    break;
                }
            }

            if (reachedOlderMonth) break;

            const totalPages = Number(payload?.result_info?.total_pages || 0);
            const effectivePerPage = Number(payload?.result_info?.per_page || perPage);
            if (totalPages > 0) {
                if (page >= totalPages) break;
            } else if (deployments.length < effectivePerPage) {
                break;
            }
        }

        return {
            status: 'OK',
            monthly_builds: monthlyBuilds,
            year_month_kst: targetYearMonth,
            diag: {
                http_status: 200,
                category: 'OK',
                project_name: projectName,
                pages_fetched: pagesFetched,
                errors: []
            }
        };
    } catch (err) {
        return {
            status: 'ERROR',
            monthly_builds: null,
            year_month_kst: targetYearMonth,
            diag: {
                http_status: null,
                category: 'NETWORK_OR_PARSE_ERROR',
                project_name: projectName,
                errors: err?.message ? [{ code: null, message: String(err.message).slice(0, 200) }] : []
            }
        };
    }
}

export async function onRequestGet(context) {
    const { request, env } = context;
    const auth = verifySession(request);
    if (!auth.valid) {
        return jsonResponse({ success: false, error: auth.error }, auth.status);
    }

    try {
        const db = env.DB;
        const actor = await resolveAdminUser(db, auth.session);
        if (!actor.ok) {
            return jsonResponse({ success: false, error: actor.error }, actor.status);
        }

        const nowKst = getKstDateTimeString();
        const todayKst = nowKst.slice(0, 10);
        const currentMonthKst = nowKst.slice(0, 7);
        const cfBuildsPromise = fetchCloudflareMonthlyPagesBuilds(env, currentMonthKst);
        const last7Days = buildLast7DaysList(todayKst);
        const sevenDaysStartDate = last7Days[0];
        const sevenDaysStartDt = `${sevenDaysStartDate} 00:00:00`;
        const todayStartDt = `${todayKst} 00:00:00`;

        // 1. 실제 존재하는 D1 테이블 목록 조회
        const tablesRes = await db.prepare(`
            SELECT name
            FROM sqlite_master
            WHERE type = 'table'
              AND name NOT LIKE 'sqlite_%'
              AND name NOT LIKE '_cf_%'
            ORDER BY name ASC
        `).all();

        const existingTableNames = (tablesRes.results || []).map(r => r.name).filter(Boolean);
        const existingSet = new Set(existingTableNames);

        // 우선순위 테이블 먼저 정렬, 나머지 동적 테이블 뒤에 배치
        const orderedTables = [
            ...PRIORITY_TABLES.filter(name => existingSet.has(name)),
            ...existingTableNames.filter(name => !PRIORITY_TABLES.includes(name))
        ];

        // 2. DB 실제 페이지 크기 조회 (가능한 경우)
        let dbPageCount = null;
        let dbPageSize = null;
        let dbActualBytes = null;
        try {
            const pageCountRow = await db.prepare('PRAGMA page_count').first();
            const pageSizeRow = await db.prepare('PRAGMA page_size').first();
            const pc = Number(pageCountRow?.page_count ?? 0);
            const ps = Number(pageSizeRow?.page_size ?? 0);
            if (pc > 0 && ps > 0) {
                dbPageCount = pc;
                dbPageSize = ps;
                dbActualBytes = pc * ps;
            }
        } catch (_) {
            // D1 환경에 따라 PRAGMA가 제한될 수 있으므로 추정치 폴백 유지
        }

        // 3. 테이블별 행 수, 스키마, 최근 증가량(오늘/7일) 수집
        const tableStats = [];
        let totalRows = 0;
        let totalEstimatedBytes = 0;

        for (const tableName of orderedTables) {
            // tableName은 sqlite_master에서 검증된 식별자만 사용
            const safeIdent = `"${tableName.replace(/"/g, '""')}"`;

            let columns = [];
            try {
                const infoRes = await db.prepare(`PRAGMA table_info(${safeIdent})`).all();
                columns = (infoRes.results || []).map(col => ({
                    name: col.name,
                    type: col.type || 'TEXT',
                    pk: Number(col.pk || 0) > 0,
                    notnull: Number(col.notnull || 0) > 0
                }));
            } catch (_) {
                columns = [];
            }

            let rowCount = 0;
            try {
                const countRow = await db.prepare(`SELECT COUNT(*) AS cnt FROM ${safeIdent}`).first();
                rowCount = Number(countRow?.cnt || 0);
            } catch (_) {
                rowCount = 0;
            }

            let todayNew = null;
            let recent7dNew = null;
            const dateCol = pickDateColumn(columns);
            if (dateCol) {
                const safeCol = `"${dateCol.replace(/"/g, '""')}"`;
                try {
                    const growthRow = await db.prepare(`
                        SELECT
                            SUM(CASE WHEN substr(${safeCol}, 1, 10) = ? THEN 1 ELSE 0 END) AS today_cnt,
                            SUM(CASE WHEN substr(${safeCol}, 1, 10) >= ? THEN 1 ELSE 0 END) AS week_cnt
                        FROM ${safeIdent}
                        WHERE ${safeCol} IS NOT NULL
                    `).bind(todayKst, sevenDaysStartDate).first();
                    todayNew = Number(growthRow?.today_cnt || 0);
                    recent7dNew = Number(growthRow?.week_cnt || 0);
                } catch (_) {
                    todayNew = null;
                    recent7dNew = null;
                }
            }

            const avgBytes = TABLE_AVG_ROW_BYTES[tableName] || 180;
            const estimatedBytes = rowCount * avgBytes;
            totalRows += rowCount;
            totalEstimatedBytes += estimatedBytes;

            tableStats.push({
                name: tableName,
                description: TABLE_DESCRIPTIONS[tableName] || '기타 D1 테이블',
                row_count: rowCount,
                today_new: todayNew,
                recent_7d_new: recent7dNew,
                date_column: dateCol,
                avg_row_bytes: avgBytes,
                estimated_bytes: estimatedBytes,
                column_count: columns.length,
                columns
            });
        }

        // 4. 트래픽 / 로그인 / 주요 테이블 활동 추이
        let traffic = {
            today_logins: 0,
            today_success: 0,
            today_fail: 0,
            recent_7d_logins: 0,
            recent_7d_success: 0,
            recent_7d_fail: 0,
            recent_7d_unique_users: 0,
            recent_7d_unique_ips: 0,
            daily_trend: last7Days.map(day => ({ day, total: 0, success: 0, fail: 0 })),
            hourly_today: [],
            hourly_7d_peak: null,
            recent_logins: []
        };

        if (existingSet.has('login_logs')) {
            const summaryRow = await db.prepare(`
                SELECT
                    SUM(CASE WHEN attempt_time >= ? THEN 1 ELSE 0 END) AS today_total,
                    SUM(CASE WHEN attempt_time >= ? AND login_status = 'SUCCESS' THEN 1 ELSE 0 END) AS today_success,
                    SUM(CASE WHEN attempt_time >= ? AND login_status != 'SUCCESS' THEN 1 ELSE 0 END) AS today_fail,
                    COUNT(*) AS week_total,
                    SUM(CASE WHEN login_status = 'SUCCESS' THEN 1 ELSE 0 END) AS week_success,
                    SUM(CASE WHEN login_status != 'SUCCESS' THEN 1 ELSE 0 END) AS week_fail,
                    COUNT(DISTINCT user_id) AS unique_users,
                    COUNT(DISTINCT ip_address) AS unique_ips
                FROM login_logs
                WHERE attempt_time >= ?
            `).bind(todayStartDt, todayStartDt, todayStartDt, sevenDaysStartDt).first();

            const dailyRes = await db.prepare(`
                SELECT
                    substr(attempt_time, 1, 10) AS day,
                    COUNT(*) AS total,
                    SUM(CASE WHEN login_status = 'SUCCESS' THEN 1 ELSE 0 END) AS success,
                    SUM(CASE WHEN login_status != 'SUCCESS' THEN 1 ELSE 0 END) AS fail
                FROM login_logs
                WHERE attempt_time >= ?
                GROUP BY substr(attempt_time, 1, 10)
                ORDER BY day ASC
            `).bind(sevenDaysStartDt).all();

            const dailyMap = new Map((dailyRes.results || []).map(r => [r.day, r]));
            const dailyTrend = last7Days.map(day => {
                const row = dailyMap.get(day);
                return {
                    day,
                    total: Number(row?.total || 0),
                    success: Number(row?.success || 0),
                    fail: Number(row?.fail || 0)
                };
            });

            const hourlyTodayRes = await db.prepare(`
                SELECT
                    substr(attempt_time, 12, 2) AS hour,
                    COUNT(*) AS total
                FROM login_logs
                WHERE attempt_time >= ?
                GROUP BY substr(attempt_time, 12, 2)
                ORDER BY hour ASC
            `).bind(todayStartDt).all();

            const hourly7dPeakRow = await db.prepare(`
                SELECT
                    substr(attempt_time, 12, 2) AS hour,
                    COUNT(*) AS total
                FROM login_logs
                WHERE attempt_time >= ?
                GROUP BY substr(attempt_time, 12, 2)
                ORDER BY total DESC, hour ASC
                LIMIT 1
            `).bind(sevenDaysStartDt).first();

            const recentLogsRes = await db.prepare(`
                SELECT log_id, user_id, ip_address, login_status, attempt_time
                FROM login_logs
                ORDER BY log_id DESC
                LIMIT 30
            `).all();

            traffic = {
                today_logins: Number(summaryRow?.today_total || 0),
                today_success: Number(summaryRow?.today_success || 0),
                today_fail: Number(summaryRow?.today_fail || 0),
                recent_7d_logins: Number(summaryRow?.week_total || 0),
                recent_7d_success: Number(summaryRow?.week_success || 0),
                recent_7d_fail: Number(summaryRow?.week_fail || 0),
                recent_7d_unique_users: Number(summaryRow?.unique_users || 0),
                recent_7d_unique_ips: Number(summaryRow?.unique_ips || 0),
                daily_trend: dailyTrend,
                hourly_today: (hourlyTodayRes.results || []).map(r => ({
                    hour: `${r.hour}시`,
                    total: Number(r.total || 0)
                })),
                hourly_7d_peak: hourly7dPeakRow
                    ? { hour: `${hourly7dPeakRow.hour}시`, total: Number(hourly7dPeakRow.total || 0) }
                    : null,
                recent_logins: recentLogsRes.results || []
            };
        }

        // 주요 활동 건수 요약 (테이블 통계 재사용)
        const tableByName = Object.fromEntries(tableStats.map(t => [t.name, t]));
        const activitySummary = [
            { key: 'login_logs', label: '로그인 시도' },
            { key: 'trade_logs', label: '거래 원장' },
            { key: 'daily_snapshots', label: '일별 스냅샷' },
            { key: 'suggestions', label: '건의 게시판' },
            { key: 'admin_messages', label: '쪽지함' }
        ]
            .filter(item => Boolean(tableByName[item.key]))
            .map(item => ({
                table: item.key,
                label: item.label,
                total: tableByName[item.key].row_count,
                today: tableByName[item.key].today_new ?? 0,
                recent_7d: tableByName[item.key].recent_7d_new ?? 0
            }));

        // 5. Cloudflare D1 무료 한도 & 월간 추정 사용량 계산
        // 배치(FGI 4회/일, 주가·스냅샷 4회/일) + 사용자 조회/로그인 기반 보수적 추정치
        const effectiveBytes = dbActualBytes && dbActualBytes > 0 ? dbActualBytes : totalEstimatedBytes;
        const avgDailyLogins = Math.max(traffic.today_logins, Math.ceil(traffic.recent_7d_logins / 7));
        const dailyTrades = Math.ceil(((tableByName.trade_logs?.recent_7d_new || 0)) / 7);
        const assetCount = tableByName.assets?.row_count || 20;
        const accountCount = tableByName.accounts?.row_count || 10;

        // 일일 예상 Row Read / Write (배치 + 사용자 트래픽 기준)
        const estimatedDailyReads =
            (avgDailyLogins * 450) +
            (dailyTrades * 120) +
            (assetCount * 24) +
            (accountCount * 30) +
            2000;
        const estimatedDailyWrites =
            (avgDailyLogins * 4) +
            (dailyTrades * 5) +
            (assetCount * 4) +
            (accountCount * 4) +
            20;

        // 일일 예상 Pages Functions (서버리스 API) 요청 수 추정
        // 사용자 세션당 API 호출(인증·포트폴리오·시세폴링·FGI 등 ~35회) + 거래/활동 + 배치 호출(FGI/주가/금리)
        const estimatedDailyFunctionsRequests =
            (avgDailyLogins * 35) +
            (dailyTrades * 4) +
            50;

        const d1FreeLimits = {
            storage_bytes: 5 * 1024 * 1024 * 1024, // 5 GB
            daily_reads: 5_000_000,
            daily_writes: 100_000,
            monthly_reads: 5_000_000 * 30,
            monthly_writes: 100_000 * 30
        };

        const d1PaidPlan = {
            base_monthly_usd: 5.0,
            included_storage_bytes: 5 * 1024 * 1024 * 1024, // 5 GB
            included_monthly_reads: 25_000_000_000, // 25B
            included_monthly_writes: 50_000_000, // 50M
            overage_storage_per_gb_usd: 0.75,
            overage_reads_per_1m_usd: 0.001,
            overage_writes_per_1m_usd: 1.0
        };

        const functionsFreeLimits = {
            daily_requests: 100_000, // Workers 무료 기준 일 100,000건 (00:00 UTC 리셋)
            cpu_ms_per_invocation: 10
        };

        const functionsPaidPlan = {
            base_monthly_usd: 5.0,
            included_monthly_requests: 10_000_000, // Workers Paid($5/월) 기본 포함 월 1,000만건
            included_monthly_cpu_ms: 30_000_000, // 월 3,000만 CPU ms 포함
            overage_requests_per_1m_usd: 0.30,
            overage_cpu_ms_per_1m_usd: 0.02
        };

        const pagesFreeLimits = {
            monthly_builds: 500,
            max_files: 20_000,
            max_file_bytes: 25 * 1024 * 1024
        };

        // 소스 트리 요약 계산
        const sourceCategories = SOURCE_TREE_MANIFEST.map(cat => {
            const totalBytes = cat.items.reduce((sum, item) => sum + item.bytes, 0);
            return {
                ...cat,
                file_count: cat.items.length,
                total_bytes: totalBytes
            };
        });
        const totalSourceFiles = sourceCategories.reduce((sum, c) => sum + c.file_count, 0);
        const totalSourceBytes = sourceCategories.reduce((sum, c) => sum + c.total_bytes, 0);
        const cfBuilds = await cfBuildsPromise;

        return jsonResponse({
            success: true,
            generated_at_kst: nowKst,
            today_kst: todayKst,
            seven_days_start_kst: sevenDaysStartDate,
            traffic,
            activity_summary: activitySummary,
            db: {
                database_name: 'portfolio-db',
                binding: 'DB',
                table_count: tableStats.length,
                total_rows: totalRows,
                estimated_bytes: totalEstimatedBytes,
                actual_bytes: dbActualBytes,
                effective_bytes: effectiveBytes,
                page_count: dbPageCount,
                page_size: dbPageSize,
                tables: tableStats
            },
            quota: {
                estimated_daily_reads: estimatedDailyReads,
                estimated_daily_writes: estimatedDailyWrites,
                estimated_monthly_reads: estimatedDailyReads * 30,
                estimated_monthly_writes: estimatedDailyWrites * 30,
                estimated_daily_functions_requests: estimatedDailyFunctionsRequests,
                estimated_monthly_functions_requests: estimatedDailyFunctionsRequests * 30,
                d1_free: d1FreeLimits,
                d1_paid: d1PaidPlan,
                functions_free: functionsFreeLimits,
                functions_paid: functionsPaidPlan,
                pages_free: pagesFreeLimits,
                cf_builds_status: cfBuilds.status,
                cf_monthly_builds: cfBuilds.monthly_builds,
                cf_builds_month_kst: cfBuilds.year_month_kst,
                cf_builds_diag: cfBuilds.diag || null
            },
            structure: {
                html_page_count: sourceCategories.find(c => c.id === 'pages')?.file_count || 0,
                api_endpoint_count: sourceCategories.find(c => c.id === 'functions-api')?.file_count || 0,
                total_source_files: totalSourceFiles,
                total_source_bytes: totalSourceBytes,
                source_categories: sourceCategories
            }
        });
    } catch (err) {
        return jsonResponse({
            success: false,
            error: '사이트 관리 통계를 불러오는 중 오류가 발생했습니다: ' + err.message
        }, 500);
    }
}
