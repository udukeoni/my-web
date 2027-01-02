# my-web (`sleepingant`) 통합 프로젝트 지식 문서 (Gemini Gem Knowledge)

- **프로젝트명**: `my-web` (서비스명: `sleepingant`)
- **운영 URL**: `https://sleepingant.pages.dev`
- **로컬 워크스페이스**: `D:\my-web`
- **인프라 스택**: Cloudflare Pages + Cloudflare Pages Functions + Cloudflare D1 (`portfolio-db`) + GitHub Actions
- **프론트엔드 스택**: Vanilla HTML/JS, Tailwind CSS (CDN), Pretendard 폰트, ApexCharts, SheetJS(xlsx, CDN 폴백), 인라인 SVG (FontAwesome CDN 폴백 병행)
- **문서 기준 시점**: 2027-01-02 (증분 최신화 기준, 최신 코드 커밋 `88bf8c4` / `2027-01-02-004`)
- **관련 기준 문서**:
  - 아키텍처·API 매핑: [architecture.md](file:///D:/my-web/docs/knowledge/architecture.md)
  - D1 스키마 명세: [db-schema.md](file:///D:/my-web/docs/knowledge/db-schema.md)
  - 최근 변경 이력: [changelog-recent.md](file:///D:/my-web/docs/knowledge/changelog-recent.md)

---

## 1. `my-web` 최근 핵심 변경사항 요약 (2026-12-06 ~ 2027-01-02)

1. **인증 및 보안 체계 전환 (ID/PW + 이메일 인증 + IP 자동 차단)**:
   - 2026-12-05 Google OAuth 단일 인증에서 `9ce4dda` / `931d10e`(2026-12-06) 커밋을 거쳐 **ID/PW + 5자리 이메일 인증(`POST /api/register`, `POST /api/email-verify`, `POST /api/auth`)** 체계로 복원 및 단일화(`functions/api/auth/google.js` 제거).
   - 비밀번호 3회 실패 후 4회차 시도 시 계정 자동 잠금(`is_locked = 1`, `status = 'LOCKED'`) 및 `admin_messages`에 `UNLOCK_REQUEST` 자동 생성.
   - 동일 IP에서 5분 내 로그인 5회 이상 실패 시 `blocked_ips`에 12시간 자동 차단 등록, 관리자 화면에서 영구 차단(`is_permanent = 1`) 전환 및 해제 지원.
   - `port/policy.html`(이용약관·개인정보처리방침·투자 면책 고지) 신설 및 회원가입 약관 동의(`terms_agreed`) 연동.
2. **대시보드 탭 개편·예상이자·배당 하이브리드 차트·텍스트 빠른 입력**:
   - 상단 뷰를 **자산현황(`OVERVIEW`) · 종목잔고(`HOLDINGS`) · 거래내역(`TRANSACTIONS`)** 3대 탭으로 통합하고, 거래내역 내부를 4개 하위 탭으로 세분화(`5d33722`).
   - **예상이자 탭 (`expectedInterestView.js`, `/api/interest-rates`, `/api/sync-interest-rates`)**: 계좌별 예금·CMA 적용 금리(`account_interest_rates`)를 매일 09:00 KST 동기화해 예상 세후 이자 계산.
   - **배당 이력 캐시 및 하이브리드 차트 (`/api/dividends`, `/api/sync-dividends`, `dividendChart.js`)**: `dividend_history` 테이블에 배당 이력을 캐싱하여 실제 수령액 + 예상 분배금을 월간 추이로 표시.
   - **OCR 제거 및 텍스트 빠른 입력 (`65d0498`, `0867a51`)**: Tesseract.js 이미지 업로드·OCR 코드를 완전 제거하고, 텍스트 붙여넣기 기반 빠른 거래내역 입력 및 예수금 차액 자동 연동을 도입.
3. **사용자·사이트 관리 확장 및 건의 게시판**:
   - `MNG`(매니저) 권한 신설, 회원·관리자 양방향 쪽지함(답장·소프트삭제), 순수 텍스트 전용 건의 게시판(`suggestion_posts`, `suggestion_comments`, `suggestions.js`) 추가.
   - `site_settings`로 회원가입 허용(`signup_enabled`) 및 건의 게시판 노출/권한 제어.
   - `ADMIN` 전용 **사이트 관리** 메뉴(`/api/admin-site-stats`)에서 D1 테이블별 용량, 무료 한도 대비 사용률, 구조도 탐색기 제공.
4. **개미빌리지 NPC·접속자 시뮬레이션 & 관리자 인라인 대시보드 (2026-12-19)**:
   - `NPC` 권한 계정(`bf_ant` BF개미, `cm_ant` CM개미) 및 초기 5천만 원 계좌(`sql/migrate_npc_accounts.sql`), 로그·4단계 사고 타임테이블(`sql/migrate_village_ants.sql`) 도입.
   - `/api/village-ants`로 1턴 매매 시뮬레이션(`run_turn`), 4단계 타임테이블 조회, NPC 초기 리셋(`reset_npc`), 성별(`set_gender`) 및 프리셋 5종(`sprite_row` 0~4/복원, `set_avatar`), 접속자 이탈(`leave_presence`) 처리 제공.
   - `images/village/` 배경(`village-bg.png` 단일화, 기존 에셋 `OLD/` 이관) 및 남·여 5티어 스프라이트 시트 서빙, 호수 수면 충돌 마스크·4개 다리 경유 2D 그리드 A* 길찾기·18개 순찰 노드·정체(`stuckTimer`) 재탐색·겹침 회피 적용.
   - 로그인 사용자 및 KST 최근 접속자(`legend_ant_presence`, 90초 TTL, `DELETE /api/auth` 및 이탈 시 즉시 퇴장) 아바타가 맵에 합류하며, `ADMIN`은 NPC·본인 성별/프리셋 변경 및 NPC 카드 조회 가능, `USER`는 본인 성별/프리셋만 변경 가능하고 NPC 카드·모달 성별 토글은 숨김.
   - `admin-users.html` 내 관리자용 포트폴리오 인라인 대시보드 추가.
5. **개미빌리지 KRX 전용화·전략 재설계·조언 팝업·노출 차단 & `PUT /api/trade` 수정 (2026-12-22)**:
   - **`PUT /api/trade` 배치 `holdings` 이중 차감 수정 (`ba293b7`)**: 롤백·반영 시 동일 `(account_id, ticker)` 잔고를 1회 조회 후 순차 계산(`computeNextHoldingState`, `buildHoldingStatement`)하도록 수정하고, 원격 D1 `SPYG`(`holding_id=51`, 잔량 17주, 매입금액 `1211.93`)를 복구.
   - **BF개미·CM개미 전략 재설계 및 관망 우선 강화 (`72dcb85`, `0e5dc88`)**: BF개미는 현금 버퍼 20% 미달 차단·분할매수(기준 40점)·보합 구간 관망·저회전 리밸런싱을, CM개미는 내재 FGI·과열(`FGI >= 78`) 필터·소수 3종목 집중·역검증(`BLOCKED`) 시 즉시 관망을 적용하며 4단계 타임테이블에 `hold_reason`·`hold_reason_label`·`inversion_result`를 기록.
   - **티어/아바타 텍스트 제거 및 내부 DB 키 화면 노출 차단 (`3af824a`)**: 네임택·요약카드·모달에서 티어/아바타 텍스트와 기준 안내 블록을 제거하고, 인라인 대시보드·차트·테이블·초기화 모달에서 `user_id`·`account_id`·`*_ALL` 노출을 차단(`village-ants-ui.js?v=3~5`).
   - **KRX 전용 전환 및 평일 14:07 KST 자동 턴 (`4523640`)**: `isKrxSixDigitTicker` 기반 국내 6자리 종목/ETF 전용 거래로 전환하고 환율 쇼크 로직을 제거했으며, `.github/workflows/village-ants-intraday.yml`(평일 14:07 KST → `action=auto_turn` 당일 멱등 가드)을 추가하고 타임테이블 모달 내 개별 1턴 실행 버튼을 제거.
   - **로그인 사용자 카드 한 줄 조언 & `#villageAdviceDialog` 팝업 (`f67e0db`)**: 내 포트폴리오 요약카드 하단에 BF개미·CM개미 판정 배지 및 한 줄 조언 프리뷰를 배치하고, 클릭 시 필터 탭(전체/BF개미/CM개미)·`refresh_advice` 갱신을 지원하는 `#villageAdviceDialog` 팝업과 `legend_ant_advice_logs` 테이블·인덱스를 추가.
6. **개미빌리지 자동화 고도화 · 장중 하드 잠금 · FOUC 제거 · KST 카운트다운 (2026-12-23)**:
   - **대가개미 자동 턴 평일 11:00 KST 고정 및 장외 관망 멱등 제외 (`f747214`)**: `village-ants-intraday.yml` cron을 `'0 2 * * 1-5'`(평일 11:00 KST)로 고정하고, `auto_turn` 멱등 가드에서 `KRX_OFF_HOURS`·`KRX_WEEKEND_CLOSED` 턴을 제외하며 4단계 요약의 중복 `'한국장(KRX) '` 접두어를 정리.
   - **사용자 포트폴리오 일괄 조언 평일 10:00 KST 배치 신설 (`cae3be0`)**: `.github/workflows/village-ants-advice.yml` (`'0 1 * * 1-5'`, 평일 10:00 KST)을 신설하고, `POST /api/village-ants?action=batch_advice`로 활성 비-NPC 사용자 대상 BF/CM 조언을 산출해 `legend_ant_advice_logs`에 50건 배치 적재(당일 KST 멱등 가드·`CRON_SECRET`/ADMIN 검증 적용).
   - **개미빌리지 초기 폴백 깜빡임(FOUC) 제거 및 에셋 선로딩 (`9fe6f74`)**: `village-bg.png`·남/여 스프라이트 `decode()` 완료 및 초기 데이터 수신 전 스켈레톤 오버레이로 폴백 깜빡임을 차단하고, `admin-users.html` 이미지 preload·유휴 선로딩(`scheduleAssetPrewarm`) 및 `village-ants-ui.js?v=6` 적용.
   - **요약카드 하단 KST 실시간 카운트다운 타이머 (`0aeec12`)**: BF·CM 카드에 '다음 거래까지'(평일 11:00 KST), 내 카드에 '다음 조언까지'(평일 10:00 KST) 카운트다운을 추가하고 0 도달 시 자동 갱신·롤오버 및 탭 비활성화 시 타이머 정리를 적용(`village-ants-ui.js?v=7`).
   - **KRX 장외 자동 턴 하드 차단 및 장중 다중 체크포인트·프론트 트리거 연동 (`e5798d8`)**: `action=auto_turn` 최상단 KRX 정규장 검사로 장외·주말 DB 미기록 하드 차단 및 `legend_ant_auto_locks` 원자적 멱등 락을 도입하고, `village-ants-intraday.yml`을 평일 `10:17`·`11:03`·`13:17`·`14:47` KST 4회 체크포인트로 전환했으며, NPC 카운트다운 0 도달 시 정규장 내 `auto_turn` 1회 트리거 및 `localStorage` 탭 중복 방지 가드를 연동.
   - **대가개미 조언 GET 자동 INSERT 제거 및 장중 1일 1회 하드 잠금 (`11dadfd`)**: `GET /api/village-ants` 조회를 `loadUserAntAdvice` 읽기 전용으로 전환해 자동 INSERT 폴백을 제거하고, `legend_ant_advice_locks` 원자적 잠금·장외 차단으로 `batch_advice`를 당일 1회로 고정했으며 `#btnVillageAdviceRefresh`·`refresh_advice` 수동 갱신을 제거(`village-ants-ui.js?v=8`).
7. **사용자관리 포트폴리오 조회 8시트 `.xlsx` 내보내기 및 2단 권한 제어 (2026-12-23)**:
   - **전체 계좌 멀티 시트 `.xlsx` 다운로드 신설 (`efd14ac`, `b720509`)**: `port/js/admin-portfolio-export.js`(SheetJS CDN 폴백, 중복 클릭 방지)를 신설하고, `admin-users.html` 포트폴리오 조회 테이블을 `조회`/`다운로드` 컬럼으로 분리·우측 메뉴 간격을 조정했으며, 8종 시트(`자산요약`, `계좌별`, `종목별`, `자산비중_섹터테마`, `거래내역_전체`, `거래내역_매수매도`, `거래내역_분배배당금`, `거래내역_입금출금이자`) 및 수식/서식을 적용(`?v=1` → `?v=2`).
   - **포트폴리오 메뉴 2단 권한 및 본인(`SELF`) 스코프 허용 (`b31e418`)**: `site_settings`에 `admin_portfolio_enabled`·`admin_portfolio_scope`(`MNG`/`USER`)를 신설해 비관리자 본인(`SELF`) 조회 및 8시트 `.xlsx` 다운로드를 허용하고, 프론트·백엔드(`GET /api/portfolio`)에서 타인 조회 시 `403`을 차단(`admin-portfolio-export.js?v=3`).
8. **사이트관리 고도화 · Cloudflare Pages 월간 빌드 연동 · 포폴관리 인라인 복원 (2026-12-24)**:
   - **장중 웹 접속·탭 복귀 보완 연동 (`9b5addd`, `094f93b`)**: 장중 탭 활성화·복귀 시 NPC 자동 턴 보완 호출 및 중복 가드를 적용하고, `ensure_my_advice`로 본인 조언 1회 보완 생성을 연동(`village-ants-ui.js?v=10`).
   - **사이트관리 4개 서브탭 분리 및 무료/유료(Workers Paid) 플랜 비교 (`29579b9`)**: 사이트관리 화면을 4개 서브탭으로 분리하고, 무료 대비 유료(Workers Paid) 플랜 비교·70%/85% 임계치 경고 배너·10줄 페이지네이션/검색 공통화를 적용.
   - **Cloudflare Pages 월간 빌드 API 연동 및 진단정보 분리 (`f82745d`, `cf459b1`)**: `/api/admin-site-stats`에 Cloudflare Pages 월간 빌드 수 API를 연동하고 `cf_builds_diag` 진단정보 및 상태별 오류 UI를 분리(운영 반영 후 `2026-12` 기준 `152/500회 (30.40%)` 확인 완료).
   - **포폴관리 개명 · 10줄 페이지네이션 · 인라인 상세보기 복원 (`1ea122e`, `cb7e37c`, `52c102d`)**: 메뉴를 `포폴관리`로 개명하고 목록/종목잔고/거래내역 검색 및 10줄 페이지네이션을 적용했으며, 이후 서브탭(`목록·내보내기`/`상세 뷰어`) UI·전환 로직을 제거하고 목록 테이블 하단 인라인 상세보기 및 닫기 버튼을 복원(엑셀 다운로드 유지).
9. **해외주식 원화 매입원가 누적형(`fx_rate`) 및 `?login=1` 조건부 모달 (2026-12-25)**:
   - **`trade_logs.fx_rate` 및 이동평균 원화 매입원가 (`f99e15f`, `fdb6ed9`, `ee03a5b`)**: `sql/migrate_trade_logs_fx_rate.sql`로 거래일 기준 환율(`fx_rate`) 컬럼을 추가하고, 단일 해외주식 계좌 원화 모드 종목잔고에서 `buy_amount_krw`를 우선 반영하도록 전환.
   - **`?login=1` 조건부 로그인 모달 (`221e006`)**: `?login=1` 접속 시 관리자 IP·세션 검증 후 조건부로 로그인 모달을 오픈.
10. **메인 익명 게시판 · 로컬 포트폴리오 · `anon_*` 테이블 분리 이관 (2026-12-25 ~ 2026-12-26)**:
    - **메인 익명 게시판 및 관리자 메뉴 분리 (`d0160e3`, `f7083a4`, `2a39fe5`, `fc235fc`, `7f017ab`)**: 비회원 서명 쿠키(`anon_sessions`, `anon_posts`) 기반 익명 게시판(`anon-board.js`) 및 관리자 관리(`admin-anon-board.js`)를 신설하고, `site_settings.anon_board_enabled`·관리자 IP 기반 포트폴리오 아이콘 노출 제어·상단 사이트관리/사용자관리 분리(`?view=manager`)·`클라우드플레어 관리` 5건 페이징 통일을 적용.
    - **로컬 포트폴리오 및 미들웨어 정적 자산 허용 (`2e3588c`, `e2e7a6a`, `88c869a`, `501a5f2`)**: 비로그인 전용 `port/anon-portfolio.html`·`port/js/anon-portfolio.js`(`localStorage` `sleepingant_anon_portfolio_v1`)를 신설하고, 미들웨어 공개 허용 목록에 `/port/anon-portfolio.html`, `/port/css/dashboard.css`, `/port/js/anon-portfolio.js`를 추가. 이후 '익명' 문구를 제거해 기본 계좌명을 `'일반계좌'`, 상단 배지를 `'로컬'`로 정리하고 JSON 내보내기/가져오기 버튼을 제거.
    - **`anon_*` 테이블 분리 및 차단 세션 403 거절 (`ff54404`)**: `sql/anon-tables.sql`(`anon_members`, `anon_accounts`, `anon_holdings`, `anon_trade_logs`, `anon_import_batches`) 분리 스키마와 `POST /api/anon-portfolio/import` 멱등 이관을 신설해 기존 회원 테이블 비오염을 보장하며, `anon_sessions` 차단 상태 확인 시 HTTP 403으로 이관을 거절.
    - **회원 첫 진입 로컬 가져오기 팝업 (`501a5f2`)**: 회원 포트폴리오(`port/portfolio.html`, `port/js/app.js`) 첫 진입 시 DB 데이터 미존재 & 유효 로컬 데이터 존재 조건에서 `#localPortfolioImportDialog` 팝업과 KST 기준 오늘 하루 숨김 처리를 제공.
11. **관리자 신뢰 기기 · 개미빌리지 Workers Cron 이관 · 로컬 로그인 UX 핫픽스 (2026-12-29 ~ 2027-01-01)**:
    - **관리자 신뢰 기기 쿠키 (`407b8b8`)**: `functions/_utils/trusted-devices.js`를 추가해 LTE 등 유동 IP 환경에서도 신뢰 기기 쿠키(90일) 기반으로 메인 포트폴리오 아이콘 노출 지원.
    - **개미빌리지 정기 스케줄 Cloudflare Workers Cron 이관 (`c455b3e`)**: 개미빌리지 정기 실행을 Cloudflare Workers Cron 체계로 이관.
    - **로컬 포트폴리오 로그인·이관 모달 핫픽스 (`e30efdb`, `870039d`)**: 비관리자 방문자의 `?login=1` 로그인 모달 오픈 차단 분기를 제거하고, `_middleware.js` 리다이렉트 시 `next` 쿼리 보존 및 로컬 포트폴리오 상단 버튼 라벨을 `'로그인'`으로 통일.
12. **인증·세션 Fail-Closed 강화 · 기초잔고 영구 보존 · 거래 계산 엔진 시간순 통합 · 동시성 제어 (2027-01-01 ~ 2027-01-02)**:
    - **공용 HMAC-SHA256 인증 모듈 (`929c138`, `b377c44`)**: `functions/_utils/auth.js`로 서명 세션 쿠키(`createSignedSessionToken`, `verifySession`, `requireAuthenticatedUser`, `verifyCronOrAdmin`)를 통합. `SESSION_SECRET` 단일 키 전용(누락·공백 시 `500 AUTH_CONFIG_ERROR` Fail-Closed), `admin-users.js` 본인 수정 서명 쿠키 재발급 통일, `accounts.js`·`admin-users.js`·`anon-portfolio/import.js` 잠금·정지·미인증·NPC 일괄 `403` 차단 적용.
    - **배치 오류 감지 강화 (`b377c44`)**: `sync-prices.js`·`sync-dividends.js` 예외 응답을 HTTP `500`으로 수정하고 `.github/workflows/sync-prices.yml`에서 `|| true` 제거·`sync-dividends` 독립 Job 분리·`jq -e '.success == true'` 본문 검증 추가.
    - **영구 기초잔고(`holding_baselines`) 및 거래 계산 엔진 시간순 통합 (`b698849`)**: 원격 D1 사전 진단(42건, 불일치·복원불가 0건) 및 백업 후 `sql/migrate_holding_baselines.sql`로 42건(`CONFIRMED_SEED` 31건, `CONFIRMED_ZERO` 11건)을 멱등 백필. `functions/_utils/trade-engine.js`와 `functions/api/trade.js`(`POST`/`PUT`/`DELETE`)를 확정 기초잔고 기반 시간순 원장 재계산으로 단일화하고, `anon-portfolio/import.js` 중복 계산 함수를 공용 엔진으로 통합.
    - **거래 멱등성 및 계좌별 낙관적 동시성 제어 (`88bf8c4`)**: `sql/migrate_trade_concurrency.sql`(`accounts.ledger_version`, `trade_idempotency_keys`, `trade_ledger_locks`)을 원격 D1에 적용. 동일 요청 ID 재전송 시 `200` 재응답·내용 변경 시 `409` 차단, `trade_ledger_locks` 1행 유지 방식의 원자적 충돌 롤백(`409`) 및 프론트엔드 `client_request_id`·중복 전송 가드(`port/js/app.js?v=49`) 도입.
    - **자동화 테스트 체계 구축 (`929c138`, `b377c44`, `b698849`, `88bf8c4`)**: `tests/core-security-and-trade.test.mjs`(단위 테스트) 및 `tests/api-auth-and-trade.integration.test.mjs`(로컬 `node:sqlite` D1 어댑터 기반 API 통합 테스트) 24/24 통과.

---

## 2. 인프라 · 무인 배치 · 동기화 요약

- **Cloudflare Pages + Functions**: `wrangler.toml`(`name = "my-web"`, `pages_build_output_dir = "."`, D1 바인딩 `DB` → `portfolio-db`).
- **GitHub Actions 무인 배치 (`.github/workflows/*.yml` 실제 cron 기준)**:
  - `daily_fgi.yml`: UTC `0 3,9,15,21 * * *` (KST 00:00, 06:00, 12:00, 18:00) → `POST /api/sync-fgi`
  - `sync-prices.yml`: UTC `17 21 * * *` (KST 06:17, 미장 마감 후) & `47 6 * * *` (KST 15:47, 국장 마감 후) → `sync-daily` Job (`POST /api/sync-prices` → `POST /api/snapshot-daily`) + 독립 `sync-dividends` Job (`POST /api/sync-dividends`), 모든 응답 `jq -e '.success == true'` 검증
  - `sync-interest-rates.yml`: UTC `0 0 * * *` (매일 KST 09:00) → `POST /api/sync-interest-rates`
  - `village-ants-advice.yml`: UTC `0 1 * * 1-5` (평일 KST 10:00) → `POST /api/village-ants?action=batch_advice` (`legend_ant_advice_locks` 장중 1일 1회 하드 잠금, `x-cron-secret`)
  - `village-ants-intraday.yml`: UTC `17 1 * * 1-5`, `3 2 * * 1-5`, `17 4 * * 1-5`, `47 5 * * 1-5` (평일 KST 10:17·11:03·13:17·14:47 4회 체크포인트) → `POST /api/village-ants?action=auto_turn` (KRX 정규장 하드 차단 + `legend_ant_auto_locks` 원자적 당일 1회 멱등 락)
- **로컬 D1 동기화 (`scripts/sync-d1.ps1`)**: 원격 D1 덤프(`backups/d1/`) → 로컬 D1 초기화·반영 → 14일 초과 백업 자동 정리 (`register-d1-sync-task.ps1`로 매일 23:30 작업 스케줄러 등록 가능).
- **미들웨어 및 세션**: `/port/*`는 `functions/port/_middleware.js`에서 HMAC-SHA256 서명 `auth_token` 쿠키(`HttpOnly; Secure; SameSite=Lax`, 1시간, `SESSION_SECRET` 단일 키)를 검증하며 미인증 시 `/?login=1&next=...`로 리다이렉트, `SESSION_SECRET` 누락 시 `500` 반환(`/port/policy.html`, `/port/anon-portfolio.html`, `/port/css/dashboard.css`, `/port/js/anon-portfolio.js`는 공개 허용).

> 전체 디렉토리 트리, 인증 상세 흐름, API 27종 전체 매핑은 [architecture.md](file:///D:/my-web/docs/knowledge/architecture.md)를 참조하세요.

---

## 3. D1 (`portfolio-db`) 테이블 구성 요약

- **포트폴리오·시세·거래 정합성**: `accounts`(`ledger_version` 포함), `assets`, `holdings`, `holding_baselines`, `trade_logs`, `trade_idempotency_keys`, `trade_ledger_locks`, `rebalance_settings`, `daily_snapshots`, `intraday_snapshots`, `price_cache`, `fgi_data`, `account_interest_rates`, `dividend_history`
- **사용자·보안·커뮤니티**: `users`, `login_logs`, `blocked_ips`, `email_verifications`, `site_settings`, `admin_messages`, `suggestion_posts`, `suggestion_comments`
- **개미빌리지 NPC·아바타·접속자·조언·락**: `legend_ant_logs`, `legend_ant_timetables` (`sql/migrate_village_ants.sql`), `legend_ant_preferences`, `legend_ant_presence`, `legend_ant_advice_logs`, `legend_ant_auto_locks`, `legend_ant_advice_locks` (런타임 자동 보장)
- **익명 게시판·로컬 포트폴리오 분리 이관**: `anon_sessions`, `anon_posts` (`anon-board.js` 런타임 보장), `anon_members`, `anon_accounts`, `anon_holdings`, `anon_trade_logs`, `anon_import_batches` (`sql/anon-tables.sql` 및 `anon-portfolio/import.js` 런타임 보장)

> 각 테이블의 정확한 컬럼·타입·인덱스·시드·마이그레이션 명세는 [db-schema.md](file:///D:/my-web/docs/knowledge/db-schema.md)를 참조하세요.

---

## 4. 운영·개발·배포 주의사항

1. **보안 및 시크릿 관리**: `.dev.vars`, `backups/`, `.wrangler/`, API 키/토큰/비밀번호는 절대 커밋하거나 문서에 포함하지 않는다.
2. **정적 캐시 버스팅 & 문법 검증**: JS 수정 후에는 `node --check <파일>`로 문법을 검증하고, `port/portfolio.html`·`port/admin-users.html`의 `<script src="...?v=...">` 버전을 올린다.
3. **해외주식 & `ALL` 합산**: 해외주식 계좌는 수량 6자리, 예수금 2자리(USD) 정밀도로 처리하며, `ALL` 뷰에서는 실시간 `USD/KRW` 환율을 곱해 원화(`KRW`)로 통합 합산한다(`functions/_utils/valuation.js`, `quotes.js`).
4. **리밸런싱 밴드 계산**: `rebalance.js`는 DB에 `±2%p`를 저장하지만, 실제 화면 조회(`portfolio.js`, `app.js`)에서는 목표비중의 `±20%`(`target * 0.8` ~ `target * 1.2`) 기준으로 동적 판정한다.
5. **로컬 쿠키 `Secure` 속성**: `http://localhost` / `http://127.0.0.1`에서는 정상 동작하나 사설 LAN IP(`http://192.168.x.x`)에서는 `Secure` 쿠키가 저장되지 않을 수 있다.
6. **문서 갱신 및 병합 백업 규칙**: `RULES.md`에 따라 사용자가 명시적으로 요청할 때만 갱신하며, 갱신된 4개 문서를 합쳐 `docs/past_knowledge/sleepingant 프로젝트 통합 지식 문서 (YYYY-MM-DD).md`로 보관한다(중복 시 `_2`, `_3` 부여).
