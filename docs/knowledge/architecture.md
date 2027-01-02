# my-web (`sleepingant`) 아키텍처 기준 문서

- **최종 갱신일**: 2027-01-02 (증분 최신화 기준, 최신 코드 커밋: `88bf8c4` / `2027-01-02-004`)
- **운영 URL**: `https://sleepingant.pages.dev`
- **로컬 워크스페이스**: `D:\my-web`

---

## 1. 인프라 및 기술 스택

| 구분 | 구성 요소 | 비고 |
|---|---|---|
| **호스팅 / 런타임** | Cloudflare Pages + Cloudflare Pages Functions | 별도 빌드 단계 없이 루트(`.`) 정적 배포 + `functions/` 서버리스 라우팅 |
| **데이터베이스** | Cloudflare D1 (`portfolio-db`, 바인딩 `env.DB`) | SQLite 기반. `scripts/sync-d1.ps1`로 원격→로컬 백업/동기화 |
| **무인 배치** | GitHub Actions (`.github/workflows/*.yml`) | 공포탐욕지수(6시간), 주가·스냅샷·배당(1일 2회 KST), 예금·CMA 금리(매일 09:00 KST), 개미빌리지 일괄 조언(평일 10:00 KST)·장중 1턴(평일 10:17·11:03·13:17·14:47 KST 다중 체크포인트) |
| **프론트엔드** | Vanilla HTML/JS, Tailwind CSS (CDN), Pretendard, ApexCharts, SheetJS(CDN 폴백), 인라인 SVG | `port/portfolio.html`·`port/admin-users.html` `<script src="...?v=...">` 쿼리 캐시 버스팅 |
| **외부 데이터 소스** | 네이버 증권(국내/해외 시세·자동완성·USD/KRW 환율·배당), Yahoo Finance(해외 배당), CNN FGI, Alternative.me(코인 FGI), 은행연합회/네이버 금리 | `functions/_utils/quotes.js`, `dividends.js` 캐시/TTL 적용 |

---

## 2. 디렉토리 구조

```text
D:\my-web
├── index.html                           # 메인: 공포탐욕지수(S&P500·코인) + 익명 게시판 + ID/PW 로그인·회원가입 모달 + 개미포트폴리오 아이콘
├── wrangler.toml                        # Cloudflare Pages & D1(portfolio-db) 바인딩 설정
├── RULES.md                             # 프로젝트 작업·문서·배포 규칙
├── .github/workflows/
│   ├── daily_fgi.yml                    # 6시간 주기 CNN FGI 동기화 (/api/sync-fgi)
│   ├── sync-prices.yml                  # KST 06:17, 15:47 종가 동기화 → 일별 스냅샷 → 배당 동기화
│   ├── sync-interest-rates.yml          # KST 09:00 예금·CMA 적용 금리 동기화 (/api/sync-interest-rates)
│   ├── village-ants-advice.yml          # 평일 KST 10:00 전체 활성 사용자 BF/CM 일괄 조언 (/api/village-ants?action=batch_advice)
│   └── village-ants-intraday.yml        # 평일 KST 10:17·11:03·13:17·14:47 대가개미 KRX 장중 1회 자동 턴 체크포인트 (/api/village-ants?action=auto_turn)
├── images/village/                      # 개미빌리지 배경(village-bg.png), 남/여 5티어 스프라이트 시트, OLD/ 백업
├── port/                                # 인증 보호 영역 (/port/* -> functions/port/_middleware.js)
│   ├── portfolio.html                   # 자산 포트폴리오 대시보드 (자산현황·종목잔고·거래내역 3탭 + 첫 진입 로컬 가져오기 팝업)
│   ├── anon-portfolio.html              # 비로그인 로컬 포트폴리오 (localStorage 기반 CRUD·읽기 전용 시세/환율)
│   ├── admin-users.html                 # 사용자/사이트 관리(회원·로그인/IP차단·쪽지함·건의·익명게시판 관리·클라우드플레어 관리 4서브탭/CF Pages 빌드 연동·개미빌리지·#villageAdviceDialog·포폴관리 10줄 페이지네이션/인라인 상세보기/8시트 다운로드)
│   ├── trend-history.html               # 일별 자산 변동 기록 장부 (1W/1M/3M/ALL, USD/KRW 환산)
│   ├── policy.html                      # 이용약관·개인정보처리방침·투자 면책 고지 (비로그인 열람 허용)
│   ├── css/
│   │   ├── dashboard.css                # 시세 플래시·요약 펄스 애니메이션
│   │   └── village-ants.css             # 개미빌리지 맵·스켈레톤·스프라이트·타임테이블·카운트다운·조언 팝업(#villageAdviceDialog) 스타일
│   └── js/
│       ├── app.js                       # 대시보드 상태 관리, 실시간 재계산, 계좌/거래/텍스트 빠른 입력·로컬 가져오기 팝업 제어
│       ├── anon-portfolio.js            # 비로그인 로컬 포트폴리오(sleepingant_anon_portfolio_v1) CRUD·기본 계좌('일반계좌') 시드
│       ├── livePrices.js                # KST 장 상태별 실시간 시세·환율 폴링 컨트롤러
│       ├── village-ants-ui.js           # 개미빌리지 UI(?v=10)·decode() 게이트/선로딩·수면 A* 길찾기·접속자 아바타·한 줄 조언·KST 카운트다운(auto_turn 트리거)·장중 탭 복귀 보완(auto_turn·ensure_my_advice)·#villageAdviceDialog·티어/내부 키 미노출
│       ├── admin-portfolio-export.js    # 포트폴리오 조회 8시트 .xlsx 다운로드(?v=3)·SheetJS CDN 폴백·ADMIN 전체/비관리자 본인 스코프 검증
│       └── components/
│           ├── summaryCard.js           # 총 순자산·평가손익·자산 추이 ApexCharts, 통화/수량 포맷터
│           ├── treemapChart.js          # 자산 비중 트리맵
│           ├── dividendChart.js         # 분배/배당금 연도별 월간 실제·예상 하이브리드 차트
│           ├── sectorThemeView.js       # 섹터·테마 분석 뷰
│           ├── expectedInterestView.js  # 예상이자 탭 뷰 (D1 금리 연동)
│           └── assetListTable.js        # 보유종목 상세(밴드 리밸런싱) 및 거래원장 테이블/모바일 카드
├── functions/                           # Cloudflare Pages Functions
│   ├── port/_middleware.js              # /port/* 세션 쿠키(auth_token) 검증 게이트웨이 (/port/policy.html, /port/anon-portfolio.html, /port/css/dashboard.css, /port/js/anon-portfolio.js 예외)
│   ├── _utils/
│   │   ├── auth.js                      # HMAC-SHA256 서명 세션 발급·검증(SESSION_SECRET 단일 키 Fail-Closed), DB 사용자 상태·권한 검증, CRON 시크릿 검증
│   │   ├── trade-engine.js              # 거래 입력 검증, 예수금 증감 계산, 확정 기초잔고 기반 시간순 원장 재계산 공용 엔진
│   │   ├── trusted-devices.js           # 관리자 신뢰 기기 쿠키(90일) 발급·검증 유틸
│   │   ├── quotes.js                    # 국내/해외 시세 & USD/KRW 환율 4계층 캐시
│   │   ├── valuation.js                 # 계좌·종합 자산 평가 및 NPC 초기 계좌/스냅샷 보장 공용 로직
│   │   ├── dividends.js                 # 배당 이력 수집/캐시/예상 분배금 계산
│   │   ├── password.js                  # 두벌식 한영 변환 + SHA-256 해시 유틸
│   │   ├── mail.js                      # KST 시각 포맷 및 이메일 발송(인증번호·임시비밀번호)
│   │   ├── ip-blocks.js                 # IP 차단 테이블 보장·만료(12시간) 정리 유틸
│   │   └── board-filter.js              # 건의 게시판 순수 텍스트·보안 필터링
│   └── api/                             # 서버리스 API 엔드포인트 (아래 4절 참조)
├── sql/                                 # 스키마 및 마이그레이션 SQL (create_*, migrate_*, diagnose_holding_baselines.sql 등)
├── tests/                               # Node 내장 테스트(node --test): core-security-and-trade.test.mjs, api-auth-and-trade.integration.test.mjs
├── scripts/
│   ├── sync-d1.ps1                      # 원격 D1 export → 로컬 D1 초기화·반영 → 14일 초과 백업 정리
│   └── register-d1-sync-task.ps1        # Windows 작업 스케줄러(MyWeb-D1-Daily-Sync, 매일 23:30) 등록
└── docs/                                # 프로젝트 문서(knowledge/ 최신 4종, Gemini-Docs/plans/, GPT-Docs/, past_knowledge/ 아카이브)
```

---

## 3. 인증 및 미들웨어 실제 동작

> **참고**: 2026-12-05에 Google OAuth 단일 인증으로 전환한 적이 있으나, `9ce4dda`(2026-12-05) 및 `931d10e`(2026-12-06) 커밋으로 **Google OAuth(`functions/api/auth/google.js`)는 제거**되고 **ID/PW + 5자리 이메일 인증 방식**으로 복원되었습니다.

1. **ID/PW 로그인 (`POST /api/auth`)**:
   - `blocked_ips` 확인(12시간 자동 만료 IP 정리 포함) 후 차단된 IP는 즉시 거부.
   - 두벌식 한영 오타 보정(`convertKorToEngKey`) + SHA-256 해시(`hashPassword`) 검증.
   - `email_verified = 0` 또는 `status = 'PENDING'` 미인증 계정은 로그인 차단.
   - 비밀번호 3회 실패 후 4회차 시도 시 `is_locked = 1`, `status = 'LOCKED'` 전환 및 `admin_messages`에 `UNLOCK_REQUEST` 쪽지 자동 생성.
   - 동일 IP에서 5분 내 로그인 5회 이상 실패 시 `blocked_ips`에 12시간 자동 차단 등록(`SYSTEM_AUTO`).
   - NPC 계정(`role = 'NPC'`)은 로그인 원천 차단.
2. **세션 쿠키 & 미들웨어 (`functions/_utils/auth.js`, `functions/port/_middleware.js`, `GET /api/auth`)**:
   - 로그인·비밀번호 변경·본인 정보 수정 시 `createSignedSessionToken()`으로 `{ user_id, nickname, role, must_change_password, iat, exp, timestamp }` 페이로드에 `SESSION_SECRET` 기반 HMAC-SHA256 서명을 붙여 `auth_token` 쿠키 발급 (`Path=/; Max-Age=3600; SameSite=Lax; Secure; HttpOnly`).
   - `SESSION_SECRET` 누락·공백 시 발급과 검증 모두 `500 AUTH_CONFIG_ERROR`로 중단(Fail-Closed)하며 `GET /api/auth`와 `_middleware.js`도 `500`을 그대로 전파.
   - `/port/*` 요청은 `_middleware.js`에서 `verifySession()` 검증 후 미인증 시 `/?login=1&next=...`로 302 리다이렉트(`/port/policy.html`, `/port/policy`, `/port/anon-portfolio.html`, `/port/anon-portfolio`, `/port/css/dashboard.css`, `/port/js/anon-portfolio.js`는 공개 허용).
   - `requireAuthenticatedUser()`가 D1 `users`의 실시간 `status`, `is_locked`, `email_verified`, `role`을 재확인하며 `BLOCKED`/`LOCKED`/`PENDING`/`NPC`는 일괄 `403` 차단.
3. **회원가입·이메일 인증·비밀번호 변경**:
   - `POST /api/register`: `site_settings.signup_enabled` 확인 후 약관 동의(`terms_agreed`), ID/닉네임/이메일/비밀번호 검증 및 등록.
   - `POST /api/email-verify`: 5자리 난수 인증코드 발송 및 검증(`email_verifications`).
   - `POST /api/change-password`: 로그인 사용자의 비밀번호 변경(`must_change_password` 해제 포함, NPC 차단).

---

## 4. API 엔드포인트 매핑 (`functions/api/*`)

| 엔드포인트 | 메서드 | 주요 역할 |
|---|---|---|
| `/api/auth` | `POST` / `GET` / `DELETE` | ID/PW 로그인(잠금·IP차단 연동) / 세션·권한 실시간 확인 / 로그아웃(`legend_ant_presence` 즉시 제거 포함) |
| `/api/register` | `POST` | ID/PW 회원가입 (`signup_enabled` 설정 및 약관 동의 검증) |
| `/api/email-verify` | `POST` | 5자리 이메일 인증코드 발송 및 검증 |
| `/api/change-password` | `POST` | 본인 비밀번호 변경 (`must_change_password` 해제) |
| `/api/portfolio` | `GET` | 사용자별 격리 계좌·보유잔고·원장·리밸런싱·스냅샷·환율 조회 (ADMIN은 NPC·전체 타 유저 조회, 비관리자는 `site_settings` 2단 권한 내 본인(`SELF`)만 허용·타인 403 차단) |
| `/api/accounts` | `POST` | 신규 계좌 개설 (투자 계좌는 `rebalance_settings`에 `CASH` 10% 기본값 생성) |
| `/api/trade` | `POST` / `PUT` / `DELETE` | 거래원장 CRUD + 확정 기초잔고(`holding_baselines`) 기반 시간순 원장 재계산(`trade-engine.js`) + `client_request_id` 멱등성(`trade_idempotency_keys`) + 계좌별 낙관적 동시성 제어(`accounts.ledger_version`, `trade_ledger_locks`) (`fx_rate` 기록 지원) |
| `/api/rebalance` | `PUT` | 계좌별 목표비중 및 리밸런싱 밴드 저장 |
| `/api/prices` | `GET` / `POST` | 국내/해외 실시간 시세·환율 배치 조회 및 장 상태·폴링 주기 반환 |
| `/api/fx-rate` | `GET` | 실시간 `USD/KRW` 환율 단독 조회 |
| `/api/search-stock` | `GET` | 네이버 증권 종목 자동완성 프록시 |
| `/api/dividends` | `GET` | 종목별 배당·분배금 이력 및 예상 배당 조회 |
| `/api/interest-rates` | `GET` / `PUT` | 계좌별 예금·CMA 적용 금리 조회 및 수동 수정 |
| `/api/trend-history` | `GET` | `1W`/`1M`/`3M`/`ALL` 일별 자산 변동 스냅샷 조회 |
| `/api/fgi` | `GET` | D1 최신 S&P500 공포탐욕지수 조회 |
| `/api/sync-fgi` | `POST` | CNN 공포탐욕지수 수집 → D1 저장 (GitHub Actions / 수동) |
| `/api/sync-prices` | `POST` | 전체 `assets` 현재가 강제 동기화 (GitHub Actions) |
| `/api/snapshot-daily` | `POST` | 계좌별 및 `{user_id}_ALL` 일별 자산 스냅샷 저장 (GitHub Actions) |
| `/api/sync-dividends` | `POST` | 보유 종목 배당·분배금 이력 동기화 (GitHub Actions) |
| `/api/sync-interest-rates` | `POST` | 예금·CMA 금리 D1 동기화 (GitHub Actions) |
| `/api/admin-users` | `GET` / `PUT` / `DELETE` | 회원 목록·감사로그 조회(ADMIN/MNG/USER 분기), 권한(`ADMIN`/`MNG`/`USER`)·상태 수정, 연쇄 삭제 |
| `/api/admin-messages` | `GET` / `POST` / `PATCH` / `PUT` | 회원/관리자 쪽지함, 답장·소프트삭제, 잠금 해제 및 임시 비밀번호 메일 발송 |
| `/api/ip-blocks` | `GET` / `POST` / `PATCH` / `DELETE` | 차단 IP 목록 조회, 수동 차단, 12시간↔영구차단 전환, 차단 해제 |
| `/api/suggestions` | `GET` / `POST` / `PATCH` / `PUT` / `DELETE` | 건의 게시판 글·댓글 CRUD (닉네임 전용, 순수 텍스트 필터) |
| `/api/site-settings` | `GET` / `PUT` | 회원가입·건의게시판·익명게시판(`anon_board_enabled`)·포트폴리오 조회 메뉴(`admin_portfolio_enabled`, `admin_portfolio_scope`) 전역 설정 조회/수정(ADMIN) 및 `canShowPortfolioIcon` 응답 |
| `/api/anon-board` | `GET` / `POST` | 비회원 서명 쿠키 세션(`anon_sessions`) 기반 메인 익명 게시판 조회·작성(30초 쿨다운, 차단 시 거부) |
| `/api/admin-anon-board` | `GET` / `PATCH` / `DELETE` | ADMIN 전용 익명 게시판 게시물 블라인드/삭제 및 익명 세션 차단·사유 관리 |
| `/api/anon-portfolio/import` | `POST` | 로그인 회원의 `localStorage` 로컬 포트폴리오를 분리된 `anon_*` 테이블로 멱등(`anon_import_batch_id`) 이관 (`anon_sessions` 차단 시 403 거절) |
| `/api/admin-site-stats` | `GET` | ADMIN 전용 사이트 운영 통계·무료 한도·DB 테이블 용량·구조 정보 및 Cloudflare Pages 월간 빌드 수(`cf_builds_diag` 진단정보 포함) |
| `/api/village-ants` | `GET` / `POST` | 개미빌리지 NPC·접속자(90초 TTL)·조언(`loadUserAntAdvice` 읽기 전용) 조회, KRX 정규장 전용 1턴 매매(`run_turn`·`auto_turn`, `legend_ant_auto_locks` 원자적 락), 일괄 조언(`batch_advice`·`ensure_my_advice`, `legend_ant_advice_locks` 장중 1일 1회 하드 잠금), 성별(`set_gender`)·프리셋(`set_avatar`), 이탈(`leave_presence`), 초기 리셋(`reset_npc`) |

---

## 5. 주요 비즈니스 로직 요약

1. **국내·해외 혼합 포트폴리오 및 실시간 시세 4계층 캐시 (`quotes.js`, `valuation.js`)**:
   - 시세·환율은 `L0(메모리 Map)` → `L1(Edge Cache)` → `L2(D1 price_cache)` → `L3(네이버 증권 API)` 순으로 조회하며, 실패 시 L2 stale 값 또는 기본 폴백(`1350`원)을 사용.
   - `해외주식` 계좌는 수량 소수점 6자리, 예수금(USD) 소수점 2자리로 계산하며, `ALL` 종합 뷰에서는 실시간 `USD/KRW` 환율을 곱해 원화(`KRW`)로 통합 합산.
2. **예상이자 및 배당 하이브리드 차트 (`interest-rates.js`, `dividends.js`)**:
   - 파킹통장/CMA/예수금 계좌별 적용 금리(`account_interest_rates`)를 D1에 일일 동기화해 세후 예상 이자를 산출.
   - 배당금은 `trade_logs` 실제 수령 내역과 `dividend_history` 기반 예상 분배금을 결합해 월간 추이 차트를 렌더링.
3. **권한 체계 (`ADMIN` / `MNG` / `USER` / `NPC`)**:
   - `ADMIN`: 전체 회원/로그/IP차단/쪽지/사이트관리/개미빌리지 제어(NPC·본인 성별/프리셋 변경 포함) 및 전체 타 계좌 인라인 대시보드 조회·8시트 `.xlsx` 다운로드.
   - `MNG`: 매니저 권한(건의 게시판 답변·진행상태 변경 등 제한적 관리) 및 `site_settings`(`admin_portfolio_enabled`, `admin_portfolio_scope`) 허용 시 본인(`SELF`) 포트폴리오 조회·8시트 `.xlsx` 다운로드.
   - `USER`: 본인 포트폴리오·내 정보·내 로그·내 쪽지함·건의 게시판 이용, 개미빌리지 본인 아바타 성별/프리셋 변경(NPC 카드·모달 성별 토글 숨김), `site_settings`(`admin_portfolio_enabled=true`, `admin_portfolio_scope='USER'`) 시 본인(`SELF`) 포트폴리오 조회·8시트 `.xlsx` 다운로드.
   - `NPC` (`bf_ant`, `cm_ant`): 로그인 불가 가상 투자자. KRX 6자리 종목/ETF 전용 1턴 시뮬레이션(BF 현금버퍼 20%·분할매수·저회전, CM 내재 FGI·과열>=78 필터·역검증 `BLOCKED` 관망)으로 실제 `trade_logs`/`holdings`/`accounts`를 갱신하며 4단계 타임테이블(`legend_ant_timetables`) 및 사용자 조언(`legend_ant_advice_logs`)을 기록.
