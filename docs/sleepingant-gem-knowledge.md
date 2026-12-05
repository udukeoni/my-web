# sleepingant (`my-web`) 통합 프로젝트 지식 문서 (Gemini Gem Knowledge)

- **프로젝트명**: `my-web` (서비스명: `sleepingant`)
- **운영 URL**: `https://sleepingant.pages.dev`
- **로컬 워크스페이스**: `D:\my-web`
- **인프라 스택**: Cloudflare Pages + Cloudflare Pages Functions + Cloudflare D1 (`portfolio-db`) + GitHub Actions
- **프론트엔드 스택**: Vanilla HTML/JS, Tailwind CSS (CDN), Pretendard 폰트, ApexCharts, Tesseract.js (OCR), Google Identity Services (GSI), 인라인 SVG (FontAwesome CDN 폴백 병행)
- **문서 기준 시점**: 2026-12-05 (최신 커밋 `0643afb` / `2026-12-05-010` 기준)

---

## 1. `my-web` 최종 수정 내역 (최근 반영 핵심 변경사항)

2026-12-05 기준 `2026-12-05-001` ~ `2026-12-05-010` 커밋을 통해 해외주식 지원, 실시간 환율/원화 환산, 상단 UI 정리, 아이콘 SVG 교체, Google OAuth 단일 인증 전환이 완료되었습니다.

### 1.1 해외주식 계좌·환율·수량 6자리 정밀도·예수금·ALL 원화 환산 합산
- **해외주식 계좌 유형 신설 및 자동 리밸런싱 연동** (`0bec5b1`):
  - `functions/api/accounts.js`, `port/portfolio.html`, `port/js/app.js`, `port/js/components/assetListTable.js`에 증권사 계좌 유형 `해외주식` 추가 (`해외주식계좌` 레거시 표기는 `해외주식`으로 정규화).
  - 증권사 투자 계좌(`일반계좌`, `ISA`, `연금저축`, `IRP`, `해외주식`)는 개설 시 `rebalance_settings`에 `CASH` 기본 목표비중(10.0%)이 자동 생성되며 밴드 리밸런싱 대상에 포함됨.
  - 해외 티커(예: `VOO`, `SCHD`, `JEPQ`, `SPMO`, `SPYG` 등)에 대해 `functions/_utils/quotes.js`에서 네이버 자동완성(`ac.stock.naver.com`) 및 해외 거래소 접미사 폴백(`.O`, `.N`, `.K` 등)을 통해 실시간 시세 조회 지원.
- **실시간 USD/KRW 환율 연동 및 달러/원화 전환** (`90b8edf`, `8d159ab`):
  - `functions/_utils/quotes.js`에 네이버 환율 API(`https://api.stock.naver.com/marketindex/exchange/FX_USDKRW`) 조회 및 4계층 캐시(메모리 → Edge Cache → D1 `price_cache` `ticker='FX_USDKRW'` → 네이버 원본, 실패 시 stale 또는 기본 폴백 `1350`) 구현.
  - `GET /api/fx-rate` 엔드포인트 신설 및 `GET /api/prices?fx=1` 연동.
  - 해외주식 계좌 선택 시 상단 툴바에 `$` / `₩` 통화 토글(`#usdCurrencyToggle`, `localStorage` 키 `USD_DISPLAY_MODE` 저장) 및 동기화 상태 옆 간결 환율(`환율 1,318원` 형식, `#fxLiveSyncBadge`) 표시.
  - `summaryCard.js` 총 순자산 아래 1줄 병기(`≈ ₩...` 또는 `≈ $...`)로 중복 환산 줄 간소화, `trend-history.html`에는 쿼리스트링(`fx`, `curMode`)을 전달해 장부에서도 환산 표시 지원.
- **소수점 6자리 수량 정밀도 및 양수/음수 예수금 연동** (`ea9081e`, `0bec5b1`):
  - `port/portfolio.html` 수량 입력 `<input id="txQuantity" step="0.000001">`, `functions/api/trade.js`에서 수량은 `Number(Number(qty || 0).toFixed(6))`로 저장/계산(해외 소수점 거래 지원).
  - `summaryCard.js`의 `formatQuantity(qty)` (`maximumFractionDigits: 6`) 및 `assetListTable.js` 적용으로 소수점 3자리 초과 수량 잘림 방지.
  - `trade.js`의 `calculateDeltaCash` 및 `accounts.cash_balance` 업데이트는 해외계좌 소수점 2자리(`ROUND(cash_balance +/- ?, 2)`), 국내계좌 정수 단위로 처리하며, 입금 전 매수 등으로 예수금이 음수가 되는 경우도 `formatMoney`에서 음수 부호(`-$...`, `-₩...`)로 정상 표시.
  - 보유종목 상세(`appendCashRow`)에서는 예수금이 양수(`cashBalance > 0`)일 때 해외주식 계좌에 `'예수금 (달러)'`, 국내 계좌에 `'예수금 (원화)'` 가상 행(`holding_id: 'CASH_VIRTUAL'`, `ticker: 'CASH'`)을 추가하여 비중 및 리밸런싱 합산 정합성 반영.
- **`전체 계좌 종합(ALL)` 원화 환산 합산** (`2068fd4`):
  - `functions/api/portfolio.js`와 `port/js/app.js`(`computeLivePortfolio`)에서 `account === 'ALL'` 조회 시 해외주식 계좌의 보유종목 평가금/매입원가/일간손익 및 달러 예수금에 실시간 `USD/KRW` 환율을 곱해 원화(`KRW`) 기준으로 통합 합산.
  - `port/js/livePrices.js`에서 `ALL` 뷰에 해외주식 계좌가 포함된 경우(`needsFxSync()`)에도 환율을 함께 동기화하며, 장 상태 배지 문구를 `실시간`, `해외장중`, `프리장`, `장마감`, `휴장` 등으로 축약.
  - 거래내역 모달 종목 검색 버튼 라벨을 `'네이버 검색'` → `'종목 검색'`으로 변경.

### 1.2 상단 컨트롤 바 1줄 정렬 및 스크롤바·툴팁 클리핑 수정
- **커밋 `2068fd4`, `e101f08`**:
  - `port/portfolio.html` 상단 컨트롤 바를 `flex-col xl:flex-row xl:items-center justify-between gap-2.5 overflow-visible`로 조정하고, 우측 6개 뷰 탭(`#viewTabs`)에 `w-full xl:w-auto shrink-0` 적용.
  - 좌측 컨트롤 영역에서 기존 `flex-nowrap overflow-x-auto`를 제거하고 `flex-wrap min-w-0 overflow-visible`로 변경.
  - 계좌 드롭다운(`#selectAccount`)에 `max-w-[160px] sm:max-w-none` 최대폭 보완 및 계좌 추가 버튼(`#btnOpenAddAccountModal`)을 드롭다운 바로 우측에 고정.
  - `#btnSyncPrices`(시세 강제 새로고침) 감싸는 래퍼에 `overflow-visible` 적용하여 `토스-해외`, `토스_국내`, `전체 계좌 종합` 상태에서 발생하던 가로·세로 스크롤바 및 `#syncTooltip` 툴팁 클리핑 현상 완전 해소.

### 1.3 주요 페이지 아이콘 인라인 SVG 교체
- **커밋 `8d159ab`, `88a2ded`**:
  - FontAwesome 웹폰트 로드 실패 시 깨진 사각형(`☒`)이 표시되는 문제를 방지하기 위해 주요 페이지의 핵심 아이콘을 인라인 `<svg>`로 전면 교체하고, 보조 아이콘용 FontAwesome `<link>`에는 jsDelivr → cdnjs `onerror` 폴백 적용.
  - 대상 페이지/컴포넌트:
    - `index.html`: 상단 동기화·포트폴리오 버튼, 모달 닫기 버튼
    - `port/portfolio.html`: 상단 내비게이션(공포탐욕지수/포트폴리오/사용자관리/로그아웃), 계좌 추가 `+`, 시세 동기화 아이콘
    - `port/js/components/assetListTable.js`: 리밸런싱/확장 관련 주요 아이콘
    - `port/admin-users.html`: 상단 내비게이션, 회원 목록/감사 로그 헤더, 새로고침, 검색, 페이지네이션 화살표 아이콘

### 1.4 D1 `users` 테이블 확장 및 Google OAuth (GSI) 단일 인증 전환
- **커밋 `18dba57` → `1eff1e3` → `0643afb`** (단계적 하이브리드 → 전면 단일화):
  - **DB 스키마 확장** (`sql/migrate_google_oauth.sql`, `sql/create_users.sql`):
    - `users` 테이블에 `google_id TEXT`, `auth_provider TEXT DEFAULT 'local'` 컬럼 추가.
    - `CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_id ON users(google_id) WHERE google_id IS NOT NULL;` 생성.
  - **Google OAuth 통합 인증 (`functions/api/auth/google.js`)**:
    - 기존 관리자(`antmaster84` / `silencewood@gmail.com`)와 기존 일반 회원(`workerant01` / `tgyh20150320@gmail.com`) 모두 Google 이메일 매칭 시 기존 `user_id`·`role`·보유 계좌 데이터를 유지한 채 `google_id`와 `auth_provider = 'google'`로 자동 연동.
    - 미등록 신규 Google 계정 로그인 시 영문/숫자 4~16자 `user_id`를 자동 생성(`generateUniqueUserId`)하여 `role = 'USER'`, `auth_provider = 'google'`, `status = 'ACTIVE'`로 자동 가입 및 즉시 세션 발급.
  - **로그인 UI 및 백엔드 단일화** (`0643afb`):
    - `index.html` 로그인 탭의 기존 ID/PW 입력 폼, 제출 버튼, 한영 자동변환 스크립트 전면 제거 → 로그인/회원가입 탭 모두 Google Identity Services(GSI) 버튼(`signin_with`, `signup_with`) 전용 UI로 구성.
    - `functions/api/auth.js`: `POST /api/auth`를 `410 Gone`으로 비활성화하고, 세션 확인(`GET /api/auth`)과 로그아웃(`DELETE /api/auth`)만 유지.
    - `port/admin-users.html` 및 `functions/api/admin-users.js`: Google 연동 계정(`auth_provider = 'google'`)은 자체 비밀번호 변경 UI/API 비활성화 및 소셜 로그인 상태 배지 표시.

### 1.5 개인 Gmail 발송 스크립트 의존성 제거 및 구 엔드포인트 정리
- **커밋 `18dba57`, `1eff1e3`, `0643afb`**:
  - 기존 회원가입 5자리 이메일 인증 발송(`MAIL_WEBHOOK_URL` / Google Apps Script Gmail 웹훅) 의존성 제거.
  - 비활성화(`410 Gone`) 처리된 엔드포인트:
    - `POST /api/auth` (`functions/api/auth.js`)
    - `POST /api/register` (`functions/api/register.js`)
    - `POST /api/email-verify` (`functions/api/email-verify.js`)
  - `functions/api/admin-messages.js`에는 레거시 `local` 계정 잠금 해제용 메일 발송 로직이 남아 있으나, `auth_provider === 'google'`인 계정에 대해서는 `POST`/`PUT` 모두 400으로 차단하여 개인 이메일 발송이 실행되지 않도록 보호됨.

---

## 2. 현재 `my-web` 구성 및 웹페이지·DB 구축 설정

### 2.1 전체 디렉토리 및 주요 파일 구조

```text
D:\my-web
├── index.html                           # 메인: 시장 공포탐욕지수(S&P500·코인) + Google OAuth 로그인/가입 모달
├── wrangler.toml                        # Cloudflare Pages & D1 바인딩 설정
├── .gitignore                           # backups/, .wrangler/, .dev.vars 제외
├── .vscode/launch.json                  # 로컬 Chrome 디버그 설정 (http://127.0.0.1:8788)
├── .github/workflows/
│   ├── daily_fgi.yml                    # 6시간 주기 CNN 공포탐욕지수 동기화 (/api/sync-fgi)
│   └── sync-prices.yml                  # 6시간 주기 주가 종가 동기화 + 일별 스냅샷 (/api/sync-prices → /api/snapshot-daily)
├── port/                                # 인증 보호 영역 (/port/* -> functions/port/_middleware.js 적용)
│   ├── portfolio.html                   # 자산 포트폴리오 대시보드 (6대 뷰 탭, 계좌/거래 모달, OCR)
│   ├── admin-users.html                 # 사용자 관리 (ADMIN: 전체 회원/로그/쪽지함, USER: 본인 정보/로그)
│   ├── trend-history.html               # 일별 자산 변동 기록 장부 (1W/1M/3M/ALL, USD/KRW 환산 지원)
│   ├── css/dashboard.css                # 실시간 시세 플래시/요약 펄스 애니메이션
│   └── js/
│       ├── app.js                       # 대시보드 메인 상태 관리, 실시간 재계산, 계좌/거래/OCR 제어
│       ├── livePrices.js                # KST 장 상태별 실시간 시세·환율 자동 폴링 컨트롤러
│       └── components/
│           ├── summaryCard.js           # 총 순자산·3대 지표·자산 추이 ApexCharts, 통화/수량 포맷터
│           ├── treemapChart.js          # 자산 비중 트리맵(일간/누적, 1.5% 미만 기타 그룹화)
│           ├── dividendChart.js         # 분배/배당금 연도별 월간 추이 차트(접기/펼치기 지원)
│           └── assetListTable.js        # 보유종목 상세(밴드 리밸런싱·목표비중 편집) 및 거래원장 테이블/모바일 카드
├── functions/                           # Cloudflare Pages Functions (서버리스 API & 미들웨어)
│   ├── port/_middleware.js              # /port/* 경로 세션 쿠키(auth_token) 검증 게이트웨이
│   ├── _utils/
│   │   ├── quotes.js                    # 국내/해외 시세 & USD/KRW 환율 4계층 캐시 공용 모듈
│   │   └── password.js                  # (레거시/관리자용) 두벌식 한영 변환 + SHA-256 해시 유틸
│   └── api/
│       ├── auth.js                      # GET(세션확인), DELETE(로그아웃), POST(410 비활성)
│       ├── auth/google.js               # GET(Client ID 반환), POST(GSI ID 토큰 검증·연동·자동가입·쿠키발급)
│       ├── register.js                  # POST(410 비활성)
│       ├── email-verify.js              # POST(410 비활성)
│       ├── portfolio.js                 # GET(사용자별 격리 계좌·잔고·원장·리밸런싱·스냅샷·환율 조회)
│       ├── accounts.js                  # POST(신규 계좌 개설 + 리밸런싱 CASH 기본값 생성)
│       ├── trade.js                     # POST/PUT/DELETE(거래 원장 CRUD + 예수금/holdings 원자적 배치 갱신)
│       ├── rebalance.js                 # PUT(목표비중 및 밴드 일괄 저장)
│       ├── prices.js                    # GET/POST(배치 시세 + 환율 + 장 상태/폴링 주기 안내)
│       ├── fx-rate.js                   # GET(실시간 USD/KRW 환율 조회)
│       ├── search-stock.js              # GET(네이버 증권 종목 자동완성 프록시)
│       ├── sync-prices.js               # POST(전체 assets 현재가 강제 동기화, GitHub Actions 호출용)
│       ├── snapshot-daily.js            # POST(계좌별 + {user_id}_ALL 일별 스냅샷 저장, GitHub Actions 호출용)
│       ├── trend-history.js             # GET(일별 스냅샷 기간별 조회)
│       ├── fgi.js                       # GET(D1 최신 공포탐욕지수 조회)
│       ├── sync-fgi.js                  # POST(CNN 공포탐욕지수 수집 → D1 저장, GitHub Actions 호출용)
│       ├── admin-users.js               # GET/PUT/DELETE(회원 목록·감사로그·정보수정·계정 연쇄삭제)
│       └── admin-messages.js            # POST/GET/PATCH/PUT(관리자 쪽지함, 구글 계정은 메일/임시비번 차단)
├── sql/
│   ├── schema.sql                       # 기본 통합 스키마 정의서
│   ├── create_users.sql                 # users, login_logs, admin_messages, email_verifications DDL + 관리자 시드
│   ├── create_rebalance.sql             # rebalance_settings DDL + MIRAE_PENSION 기준값
│   ├── migrate_google_oauth.sql         # users 테이블 google_id, auth_provider 확장 마이그레이션
│   ├── seed.sql                         # 초기 계좌/종목/보유잔고 시드
│   └── seed_snapshots.sql               # 스냅샷 시드
├── scripts/
│   ├── sync-d1.ps1                      # 원격 D1 export → 로컬 D1 초기화/적용 → 14일 초과 백업 정리
│   └── register-d1-sync-task.ps1        # Windows 작업 스케줄러(`MyWeb-D1-Daily-Sync`, 매일 23:30) 등록
└── backups/d1/                          # (.gitignore 제외) 원격 D1 덤프 .sql 및 sync.log
```

### 2.2 Cloudflare Pages + Functions 및 환경변수 설정

#### `wrangler.toml`
```toml
name = "my-web"
pages_build_output_dir = "."

[[d1_databases]]
binding = "DB"
database_name = "portfolio-db"
database_id = "bbb7a8ae-a9bb-4bd8-a639-f63a04696070"
```

- **배포 방식**: 정적 빌드 단계 없이 루트(`.`)를 그대로 배포하며, `functions/` 디렉토리가 Cloudflare Pages Functions로 자동 라우팅됨.
- **환경변수 / 시크릿 구조**:
  - `GOOGLE_CLIENT_ID`: **필수**. Google OAuth 클라이언트 ID.
    - 운영(Cloudflare Pages 대시보드 → Settings → Environment variables): Production 및 Preview에 등록.
    - 로컬 개발(`npx wrangler pages dev .`): 프로젝트 루트 `.dev.vars` 파일에 `GOOGLE_CLIENT_ID=...` 형식으로 설정 (`.dev.vars`는 `.gitignore`에 등록됨).
    - `GET /api/auth/google`가 이 값을 프론트엔드(`index.html`)에 전달하고, `POST /api/auth/google`가 Google ID 토큰의 `aud` 클레임 검증에 사용함.
  - `MAIL_WEBHOOK_URL`, `MAIL_WEBHOOK_TOKEN`, `RESEND_API_KEY`, `MAIL_FROM`: (레거시) `admin-messages.js`의 `local` 계정 잠금 해제 메일 발송용 예비 변수이나, Google OAuth 단일 인증 전환 이후 신규/연동 계정에서는 사용되지 않음.

#### GitHub Actions 무인 배치 워크플로우
1. **`.github/workflows/daily_fgi.yml`**:
   - 스케줄: UTC `0 3,9,15,21 * * *` (KST 06:00, 12:00, 18:00, 24:00) + `workflow_dispatch`
   - 동작: `POST https://sleepingant.pages.dev/api/sync-fgi`
2. **`.github/workflows/sync-prices.yml`**:
   - 스케줄: UTC `17 0,6,12,18 * * *` (KST 09:17, 15:17, 21:17, 03:17) + `workflow_dispatch`
   - 동작: `POST https://sleepingant.pages.dev/api/sync-prices` → 이어서 `POST https://sleepingant.pages.dev/api/snapshot-daily`

### 2.3 Cloudflare D1 (`portfolio-db`) 스키마 및 동기화 방식

- **데이터베이스명**: `portfolio-db`
- **Database ID**: `bbb7a8ae-a9bb-4bd8-a639-f63a04696070`
- **바인딩명**: `env.DB`

#### 실제 운영 D1 테이블 구조 (최신 백업 `portfolio-db_2026-12-05_01-48.sql` 기준)
> 참고: `sql/schema.sql`은 초기 스키마 기준이며, 실제 운영 D1에는 이후 `ALTER TABLE`로 추가된 컬럼(`accounts.user_id`, `assets.daily_change_rate`, `users.email`, `users.failed_attempts`, `users.google_id`, `users.auth_provider` 등)이 반영되어 있습니다.

| 테이블명 | 주요 컬럼 | 비고 |
|---|---|---|
| `accounts` | `account_id` (PK), `account_name`, `broker`, `account_type`, `strategy`, `cash_balance`, `user_id` (DEFAULT `'antmaster84'`) | 사용자별 계좌 격리 기준 테이블. 해외주식은 `cash_balance`에 소수점 2자리 USD 저장(SQLite 동적 타이핑). |
| `assets` | `ticker` (PK), `asset_name`, `sector`, `current_price`, `daily_change_rate` | 국내 6자리 종목코드 및 해외 티커(`VOO`, `SCHD` 등) 공용 마스터. |
| `holdings` | `holding_id` (PK), `account_id`, `ticker`, `quantity`, `avg_buy_price`, `target_weight`, `total_buy_amount`, UNIQUE(`account_id`, `ticker`) | 해외주식 소수점 6자리 `quantity` 및 소수점 2자리 `total_buy_amount` / 4자리 `avg_buy_price` 저장. |
| `trade_logs` | `trade_id` (PK), `account_id`, `trade_date`, `trade_type`, `ticker`, `quantity` (REAL), `unit_price` (REAL), `settle_amount` (REAL), `fee` (REAL), `tax` (REAL), `memo` | `trade_type`: `매수`, `매도`, `분배금`, `배당금`, `이자`, `입금`, `출금`. API에서 세금/수수료는 `fee` 컬럼에 기록. |
| `rebalance_settings` | `account_id`, `ticker`, `target_weight`, `band_min`, `band_max`, PK(`account_id`, `ticker`) | `ticker='CASH'`로 예수금 목표비중 저장. |
| `daily_snapshots` | `id` (PK), `snapshot_date`, `account_id`, `invested`, `net_worth`, `updated_at`, UNIQUE(`snapshot_date`, `account_id`) | 개별 `account_id` 외에 사용자별 종합 키 `{user_id}_ALL` 저장. |
| `price_cache` | `ticker` (PK), `name`, `price`, `prev_close`, `change_amount`, `change_rate`, `market_status`, `traded_at`, `fetched_at` | `functions/_utils/quotes.js`가 lazy 생성. `ticker='FX_USDKRW'`로 실시간 환율도 함께 캐싱. |
| `fgi_data` | `date` (PK), `score`, `rating`, `updated_at` | CNN S&P500 공포탐욕지수. |
| `users` | `user_no` (PK), `user_id` (UNIQUE), `password_hash`, `nickname`, `email`, `google_id`, `auth_provider` (DEFAULT `'local'`), `role` (`ADMIN`/`USER`), `status` (`ACTIVE`/`BLOCKED`/`LOCKED`), `failed_attempts`, `created_at` | 부분 고유 인덱스 `idx_users_google_id ON users(google_id) WHERE google_id IS NOT NULL`. |
| `login_logs` | `log_id` (PK), `user_id`, `ip_address`, `user_agent`, `login_status` (`SUCCESS`/`FAIL`), `attempt_time` | 접속 감사 로그. Google 로그인 시 `user_agent` 앞에 `[Google OAuth] ` 접두어 기록. |
| `admin_messages` | `msg_id` (PK), `user_id`, `msg_type`, `title`, `content`, `is_read`, `is_resolved`, `created_at` | 관리자 쪽지함(레거시 잠금 해제 요청 등). |
| `email_verifications` | `verify_id` (PK), `email`, `code`, `verified`, `expires_at`, `created_at` | 구 5자리 이메일 인증 테이블(현재 미사용). |

#### 마이그레이션 및 로컬/원격 동기화 (`scripts/sync-d1.ps1`)
- **마이그레이션 적용 명령**:
  - 로컬: `npx wrangler d1 execute portfolio-db --local --file=sql/migrate_google_oauth.sql`
  - 원격: `npx wrangler d1 execute portfolio-db --remote --file=sql/migrate_google_oauth.sql`
- **자동 백업·로컬 동기화 파이프라인 (`scripts/sync-d1.ps1`)**:
  1. `D:\my-web\backups\d1` 폴더에 `npx.cmd --yes wrangler d1 export portfolio-db --remote --output=...`로 원격 전체 덤프(`portfolio-db_YYYY-MM-DD_HH-mm.sql`) 생성.
  2. 로컬 D1(`--local`)의 사용자 테이블/뷰 목록을 `sqlite_master`에서 조회 후 `PRAGMA foreign_keys = OFF; PRAGMA defer_foreign_keys = ON;`으로 안전하게 전체 DROP.
  3. 최신 원격 덤프 파일을 `npx.cmd --yes wrangler d1 execute portfolio-db --local --file=...`로 로컬 SQLite에 반영.
  4. 생성일 기준 14일(`$RetentionDays = 14`) 경과한 오래된 `.sql` 파일 자동 삭제 및 `backups\d1\sync.log` 기록.
- **스케줄러 등록 (`scripts/register-d1-sync-task.ps1`)**:
  - 작업명 `MyWeb-D1-Daily-Sync`, 기본 매일 `23:30` 실행 (`StartWhenAvailable` 옵션으로 PC가 꺼져 있었다면 부팅 시 자동 실행).

---

## 3. 소스 및 DB 실제 연동 구조

### 3.1 프론트엔드 ↔ Pages Functions API 엔드포인트 매핑

| 페이지 / 모듈 | 호출 엔드포인트 | 메서드 | 주요 역할 |
|---|---|---|---|
| `index.html` | `/api/fgi` | `GET` | D1 최신 S&P500 공포탐욕지수 로드 (코인은 클라이언트에서 `api.alternative.me/fng/?limit=1` 직접 호출) |
| `index.html` | `/api/sync-fgi` | `POST` | 수동 동기화 버튼 클릭 시 CNN API → D1 갱신 |
| `index.html` | `/api/auth` | `GET` | 포트폴리오 버튼 클릭 시 로그인 세션 여부 확인 |
| `index.html` | `/api/auth/google` | `GET` / `POST` | GSI용 `GOOGLE_CLIENT_ID` 조회 / ID 토큰 검증 및 세션 쿠키 발급 |
| `port/portfolio.html`, `port/js/app.js` | `/api/auth` | `GET` / `DELETE` | 관리자 메뉴(`#navAdminUsers`) 권한 확인 / 로그아웃 |
| `port/js/app.js` | `/api/portfolio?account=...&view=...` | `GET` | 사용자별 계좌, 보유잔고, 거래원장, 리밸런싱 설정, 일별 스냅샷, 환율 일괄 조회 |
| `port/js/app.js` | `/api/accounts` | `POST` | 신규 계좌 개설 (리밸런싱 대상은 `CASH` 10% 설정 동시 생성) |
| `port/js/app.js` | `/api/trade` | `POST` / `PUT` / `DELETE` | 거래내역 등록·수정(롤백 후 재적용)·삭제 + `accounts.cash_balance`·`holdings`·`assets` 일괄 갱신 |
| `port/js/app.js` | `/api/search-stock?q=...` | `GET` | 네이버 증권 자동완성 종목 검색 |
| `port/js/app.js` / `assetListTable.js` | `/api/rebalance` | `PUT` | 계좌별 목표비중 일괄 저장 |
| `port/js/livePrices.js` / `app.js` | `/api/prices?tickers=...&fx=1[&force=1]` | `GET` | 실시간 시세·환율 배치 조회 및 장 상태/폴링 주기 수신 |
| `port/js/livePrices.js` / `app.js` | `/api/fx-rate[?force=1]` | `GET` | 보유종목이 없는 해외주식 계좌 또는 환율 단독 갱신 시 USD/KRW 조회 |
| `port/trend-history.html` | `/api/trend-history?period=...&account=...` | `GET` | `1W`/`1M`/`3M`/`ALL` 일별 자산 변동 장부 조회 |
| `port/admin-users.html` | `/api/admin-users` | `GET` / `PUT` / `DELETE` | 회원 목록·감사 로그 조회(ADMIN 전체 / USER 본인), 정보 수정, 회원 및 연관 데이터 영구 삭제 |
| `port/admin-users.html` | `/api/admin-messages` | `GET` / `PATCH` / `PUT` | 관리자 쪽지함 조회·읽음 처리·(레거시 local 계정) 잠금 해제 |

### 3.2 인증·세션 쿠키·미들웨어·Google ID 토큰 검증 흐름

1. **Google OAuth 로그인 / 간편 가입 흐름 (`index.html` → `functions/api/auth/google.js`)**:
   - 모달 오픈 시 `GET /api/auth/google` 호출 → `env.GOOGLE_CLIENT_ID` 획득 → `google.accounts.id.initialize()` 및 `renderButton()` 실행.
   - 사용자가 Google 계정 선택 → GSI 콜백(`handleGoogleCredentialResponse`)이 `credential`(JWT ID 토큰)을 `POST /api/auth/google`로 전송.
   - 서버 검증 단계:
     1. `https://oauth2.googleapis.com/tokeninfo?id_token=...` 호출로 토큰 서명 및 페이로드 검증.
     2. `sub`, `email` 존재 여부 및 `email_verified === true` 확인.
     3. `env.GOOGLE_CLIENT_ID`가 설정된 경우 `tokenInfo.aud === expectedClientId` 일치 여부 검증.
     4. `tokenInfo.exp` 만료 시각 검증.
   - DB 매칭 및 처리 단계:
     1. `SELECT * FROM users WHERE google_id = ?` 조회 → 미존재 시 `SELECT * FROM users WHERE LOWER(email) = ?` 조회.
     2. **미등록 계정**: `generateUniqueUserId(db, email)`로 영문/숫자 4~16자 `user_id` 생성, `password_hash = 'GOOGLE_OAUTH_ONLY:' + crypto.randomUUID()`, `role = 'USER'`, `auth_provider = 'google'`, `status = 'ACTIVE'`로 `INSERT`.
     3. **기존 회원**: `status`가 `BLOCKED` 또는 `LOCKED`면 `login_logs`에 `FAIL` 기록 후 403 반환. 이미 다른 `google_id`가 연동된 경우 충돌 차단(403). 정상인 경우 `UPDATE users SET google_id = ?, auth_provider = 'google', failed_attempts = 0 WHERE user_id = ?` 실행 (관리자 `ADMIN` 권한 유지).
   - **감사 로그(`login_logs`) 기록**: `CF-Connecting-IP`(또는 `x-real-ip`), `[Google OAuth] ${User-Agent}`, `SUCCESS`/`FAIL`, KST 시각(`YYYY-MM-DD HH:mm:ss`) 기록.
   - **세션 쿠키 발급**:
     - 페이로드 `{ user_id, nickname, role, auth_provider: 'google', timestamp }`를 UTF-8 Base64(`btoa(unescape(encodeURIComponent(...)))`) 인코딩.
     - 쿠키 속성: `auth_token=<token>; Path=/; Max-Age=3600; SameSite=Lax; Secure; HttpOnly` (유효기간 1시간).

2. **보호 경로 접근 제어 및 실시간 상태 확인**:
   - `functions/port/_middleware.js`: `/port/*` 요청마다 `auth_token` 쿠키 존재 및 JSON 파싱(`session.user_id`) 검증.
   - `GET /api/auth`: 쿠키 디코딩 후 D1 `users` 테이블에서 실시간 `status`를 재확인하며, `BLOCKED`/`LOCKED` 상태면 즉시 `Max-Age=0`으로 쿠키를 만료시킴.
   - 데이터 격리: `portfolio.js`, `accounts.js`, `trend-history.js`, `admin-users.js` 모두 세션의 `user_id` 기준으로 본인 소유 계좌·스냅샷(`{user_id}_ALL`)·로그만 접근하도록 격리.

### 3.3 D1 쿼리/바인딩 및 실시간 시세 4계층 캐시 구조
- **D1 바인딩 패턴**: 모든 API가 `env.DB.prepare("... ? ...").bind(...params)` 파라미터 바인딩(SQL Injection 방지)을 사용하며, 복수 테이블 갱신(`trade.js`, `accounts.js`, `rebalance.js`, `snapshot-daily.js`, `admin-users.js` 회원 삭제)은 `await db.batch(statements)`로 원자적 일괄 실행.
- **실시간 시세·환율 4계층 캐시 (`functions/_utils/quotes.js`)**:
  - `L0`: Worker isolate 메모리 `Map`
  - `L1`: Cloudflare Edge Cache API (`caches.default`, `*.pages.dev` 미지원 시 자동 무시)
  - `L2`: D1 `price_cache` 테이블 (영속 캐시 + 외부 장애 시 stale 폴백)
  - `L3`: 네이버 증권 모바일/해외/환율 API (`inflight` Map으로 동시 중복 요청 병합, `MAX_CONCURRENCY = 8`, 타임아웃 4500ms)
  - KST 장 상태별 TTL/폴링 정책(`SESSION_POLICY`): `OPEN`(09:00~15:30, TTL 30s / 폴링 30s), `PRE`(08:30~09:00, 60s/60s), `POST`(15:30~16:00, 60s/120s), `CLOSED`/`HOLIDAY`(1800s/0), `WEEKEND`(3600s/0). 해외 종목 중 `marketStatus === 'OPEN'`이 있으면 `해외 장중`으로 간주해 30초 폴링 활성화.

---

## 4. 기타 중요 설정·계정 정보 및 운영/검증 주의사항

### 4.1 Google Cloud Console OAuth 설정 정보
- **클라이언트 유형**: 웹 애플리케이션 (Google Identity Services)
- **OAuth 클라이언트 ID (`GOOGLE_CLIENT_ID`)**:
  `900157883009-gjn3bqa2gc67b6mchmjuqhd3r82vmvge.apps.googleusercontent.com`
- **승인된 자바스크립트 원본 (Authorized JavaScript origins)**:
  - 운영: `https://sleepingant.pages.dev`
  - 로컬 개발(테스트 시): `http://127.0.0.1:8788`, `http://localhost:8788`
  - *(참고: GSI ID 토큰 팝업 방식은 Redirect URI가 아닌 JavaScript Origins 검증을 사용함)*
- **OAuth 동의 화면 / 테스트 사용자 관리**:
  - 게시 상태가 **테스트(Testing)** 모드인 경우, Google Cloud Console → OAuth 동의 화면 → **테스트 사용자(Test users)** 목록에 등록된 Google 이메일(`silencewood@gmail.com`, `tgyh20150320@gmail.com` 등)만 로그인 가능.
  - 불특정 신규 Google 계정의 자동 가입을 외부에 개방하려면 OAuth 동의 화면을 **프로덕션(In production)**으로 게시해야 함 (일반 프로필/이메일 기본 범위만 사용하므로 민감 범위 심사 불필요).

### 4.2 주요 기준 계정 및 계좌 식별자 요약

#### 기준 회원 계정 (`users`)
| `user_no` | `user_id` | 닉네임 | 연동 이메일 | 권한 (`role`) | 비고 |
|---:|---|---|---|---|---|
| 1 | `antmaster84` | 일개미 | `silencewood@gmail.com` | `ADMIN` | 최고 관리자 (정지/삭제 보호 대상, 전체 회원·로그·쪽지함 조회 가능) |
| 2 | `workerant01` | 잠자리 | `tgyh20150320@gmail.com` | `USER` | 일반 사용자 기준 계정 (국내+해외주식 혼합 포트폴리오 테스트 기준) |

#### 주요 계좌 식별자 (`accounts`)
- **`antmaster84` (7개 계좌, 모두 KRW)**:
  - `MIRAE_01` (`미래에셋`, 일반위탁→일반계좌)
  - `SAMSUNG_GEN` (`삼성-일반`, 일반위탁→일반계좌)
  - `SAMSUNG_ISA` (`삼성-ISA`, ISA(절세)→ISA)
  - `SAMSUNG_PENSION` (`삼성-연금저축`, 연금저축)
  - `MIRAE_PENSION` (`미래-연금`, 연금저축)
  - `WELCOME_PARK` (`웰컴저축은행`, 파킹통장)
  - `SAMSUNG_CMA` (`삼성-CMA`, 수시입출금)
  - *(OCR 계좌번호 패턴 매핑 `ACCOUNT_OCR_MAP`: `80-0`→`MIRAE_PENSION`, `40-0`→`MIRAE_01`, `-14`→`SAMSUNG_ISA`, `-01`→`SAMSUNG_GEN`, `-15`→`SAMSUNG_PENSION`, `-05`→`SAMSUNG_CMA`)*
- **`workerant01` (2개 계좌, KRW + USD 혼합)**:
  - `WORKERANT01_ACC_MWAXZKN9` (`토스_국내`, 토스증권, 일반위탁→일반계좌, `KRW`)
  - `WORKERANT01_ACC_MX94A7FJ` (`토스-해외`, 증권사, `해외주식`, `USD` — 보유종목: `JEPQ`, `SCHD`, `SPMO`, `SPYG`, `VOO`)

### 4.3 개발·배포·검증 시 주의사항 및 운영 팁
1. **로컬 실행 시 `.dev.vars` 및 로컬 D1 상태 확인**:
   - `npx wrangler pages dev .` 실행 전 루트 `.dev.vars`에 `GOOGLE_CLIENT_ID`가 설정되어 있어야 GSI 버튼이 활성화됨 (미설정 시 모달에 `GOOGLE_CLIENT_ID 필요` 안내 표시).
   - 로컬 테스트 전 `.\scripts\sync-d1.ps1`을 실행하면 운영 D1 최신 스냅샷을 로컬 `--local` DB에 안전하게 동기화할 수 있음.
2. **세션 쿠키 `Secure` 속성 주의**:
   - `auth_token` 쿠키에 `Secure; HttpOnly; SameSite=Lax`가 지정되어 있음. 최신 Chrome/Edge는 `http://localhost`·`http://127.0.0.1`에서 `Secure` 쿠키를 허용하지만, 사설 LAN IP(`http://192.168.x.x`)에서는 쿠키가 저장되지 않을 수 있음.
3. **`functions/port/_middleware.js` 리다이렉트 경로 참고**:
   - 비로그인 상태에서 `/port/*` 직접 접근 시 현재 코드가 `/login.html`로 302 리다이렉트하도록 작성되어 있으나 루트에는 `index.html`(로그인 모달 내장)만 존재함. 비로그인 직접 URL 접근 시나리오 수정 시 `/` 또는 `/index.html`로 정리하는 것을 권장.
4. **리밸런싱 밴드 계산식 차이 인지**:
   - `functions/api/rebalance.js`는 DB 저장 시 `band_min = target - 2`, `band_max = target + 2`(±2%p)를 기록하지만, 실제 화면 조회/계산(`functions/api/portfolio.js` 및 `port/js/app.js`)에서는 **목표비중의 ±20% (`target * 0.8` ~ `target * 1.2`)** 규칙으로 동적 계산하여 표시함.
5. **`snapshot-daily.js`의 `{user_id}_ALL` 해외계좌 합산 유의**:
   - 실시간 대시보드(`portfolio.js`, `app.js`)는 `ALL` 조회 시 해외계좌를 실시간 `USD/KRW` 환율로 환산해 합산하지만, 배치 스냅샷(`functions/api/snapshot-daily.js`)은 현재 계좌별 `accNetWorth`를 환율 곱셈 없이 단순 합산하고 있음. 해외계좌 보유 사용자의 `ALL` 일별 자산 추이 차트 고도화 시 `getUsdKrwRate` 반영을 검토할 것.
6. **정적 스크립트 캐시 버스팅**:
   - `port/portfolio.html` 하단 `<script src="js/...js?v=...">` 쿼리 버전 파라미터를 JS 수정 배포 시 함께 올려 브라우저 캐시 충돌을 방지할 것.
7. **보안 및 Git 관리**:
   - `backups/`, `.wrangler/`, `.dev.vars`는 `.gitignore`에 포함되어 있으므로 커밋 금지.
   - 코드 수정 후 배포 전 `node --check <js파일>` 문법 검증을 습관화할 것.
