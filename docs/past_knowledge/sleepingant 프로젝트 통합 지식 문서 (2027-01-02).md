<!-- ===== sleepingant-gem-knowledge.md ===== -->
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

---

<!-- ===== architecture.md ===== -->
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

---

<!-- ===== db-schema.md ===== -->
# my-web (`portfolio-db`) D1 데이터베이스 스키마 명세

- **데이터베이스명**: `portfolio-db` (바인딩: `env.DB`)
- **Database ID**: `bbb7a8ae-a9bb-4bd8-a639-f63a04696070`
- **기준 출처**: `sql/schema.sql`, `sql/create_*.sql`, `sql/migrate_*.sql` 전체 및 최신 원격 D1 백업(`backups/d1/portfolio-db_2026-12-18_23-48.sql`)
- **스키마 관리 주의**: `sql/schema.sql`은 초기 통합 스키마로 실제 운영 D1과 일부 차이(예: `rebalance_settings.setting_id` 미존재, `ALTER TABLE` 확장 컬럼 등)가 있습니다. 운영 기준은 아래 마이그레이션 반영 스키마입니다.

---

## 1. 포트폴리오 · 시세 · 자산 스냅샷 테이블

### 1.1 `accounts` (사용자별 계좌)
| 컬럼 | 타입 | 제약/기본값 | 설명 |
|---|---|---|---|
| `account_id` | TEXT | `PRIMARY KEY` | 계좌 식별자 (`MIRAE_01`, `BF_ANT_MAIN` 등) |
| `account_name` | TEXT | `NOT NULL` | 계좌 표시명 |
| `broker` | TEXT | `NOT NULL` | 증권사/은행명 |
| `account_type` | TEXT | `NOT NULL` | `일반계좌`, `ISA`, `연금저축`, `IRP`, `해외주식`, `파킹통장`, `수시입출금` |
| `strategy` | TEXT | | 계좌 투자 전략 메모 |
| `cash_balance` | INTEGER | `DEFAULT 0` | 예수금/잔액 (해외주식은 SQLite 동적 타이핑으로 소수점 2자리 USD 저장) |
| `user_id` | TEXT | `DEFAULT 'antmaster84'` | 소유 사용자 ID (`users.user_id`) |
| `ledger_version` | INTEGER | `NOT NULL DEFAULT 0` | (`sql/migrate_trade_concurrency.sql`) 계좌별 거래 낙관적 동시성 제어 버전 |

### 1.2 `assets` (종목 마스터 및 현재가)
| 컬럼 | 타입 | 제약/기본값 | 설명 |
|---|---|---|---|
| `ticker` | TEXT | `PRIMARY KEY` | 국내 6자리 종목코드 또는 해외 티커(`VOO`, `SCHD` 등) |
| `asset_name` | TEXT | `NOT NULL` | 종목명 |
| `sector` | TEXT | | 섹터/테마 분류 |
| `current_price` | INTEGER | `DEFAULT 0` | 최근 동기화 현재가 (해외 종목은 소수점 USD) |
| `daily_change_rate` | REAL | `DEFAULT 0` | 전일 대비 등락률(%) |

### 1.3 `holdings` (계좌별 보유 잔고)
| 컬럼 | 타입 | 제약/기본값 | 설명 |
|---|---|---|---|
| `holding_id` | INTEGER | `PRIMARY KEY AUTOINCREMENT` | 보유 행 ID |
| `account_id` | TEXT | `NOT NULL`, FK → `accounts` | 계좌 ID |
| `ticker` | TEXT | `NOT NULL`, FK → `assets` | 종목 코드 |
| `quantity` | INTEGER | `NOT NULL` | 보유 수량 (해외 소수점 거래 시 최대 6자리 REAL 저장) |
| `avg_buy_price` | INTEGER | `NOT NULL` | 평균 매입단가 |
| `target_weight` | REAL | `DEFAULT 0.0` | 목표 비중(%) |
| `total_buy_amount` | INT | `DEFAULT 0` | 총 매입원가 |
- **제약**: `UNIQUE (account_id, ticker)`

### 1.3.1 `holding_baselines` (`sql/migrate_holding_baselines.sql`, 계좌·종목별 영구 기초잔고)
| 컬럼 | 타입 | 제약/기본값 | 설명 |
|---|---|---|---|
| `account_id` | TEXT | `PRIMARY KEY (1)` | 계좌 ID |
| `ticker` | TEXT | `PRIMARY KEY (2)` | 종목 코드 |
| `baseline_status` | TEXT | `NOT NULL`, CHECK (`CONFIRMED_ZERO` \| `CONFIRMED_SEED` \| `UNVERIFIED`) | 기초잔고 확정 상태 (`0` 확정 vs 시드 확정 vs 미확정 보류) |
| `initial_quantity` | REAL | `NOT NULL DEFAULT 0` | 기준일 장 시작 전 기초 보유 수량 |
| `initial_total_buy_amount` | REAL | `NOT NULL DEFAULT 0` | 기준일 장 시작 전 기초 매입원금 |
| `baseline_date` | TEXT | `NOT NULL` | 기준일 (`YYYY-MM-DD`, 해당일 장 시작 전 개시잔고) |
| `evidence_source` | TEXT | `NOT NULL` | 확정 근거 출처 (`LEDGER_COMPLETE`, `USER_APPROVED_SEED_2027-01-02` 등) |
| `evidence_note` | TEXT | | 상세 비고 |
| `created_at` | TEXT | `NOT NULL` | 생성 시각 (KST) |
| `updated_at` | TEXT | `NOT NULL` | 수정 시각 (KST) |
- **인덱스**: `idx_holding_baselines_account ON holding_baselines (account_id)`
- **보존 정책**: 전량 매도로 `holdings` 행이 삭제되어도 유지되며, 계좌 삭제(`accounts.js`)·회원 삭제(`admin-users.js`) 시 함께 삭제된다.

### 1.4 `trade_logs` (거래 원장)
| 컬럼 | 타입 | 제약/기본값 | 설명 |
|---|---|---|---|
| `trade_id` | INTEGER | `PRIMARY KEY AUTOINCREMENT` | 거래 ID |
| `account_id` | TEXT | `NOT NULL`, FK → `accounts` | 계좌 ID |
| `trade_date` | TEXT | `NOT NULL` | 거래일 (`YYYY-MM-DD`) |
| `trade_type` | TEXT | `NOT NULL` | `매수`, `매도`, `분배금`, `배당금`, `이자`, `입금`, `출금` |
| `ticker` | TEXT | `NOT NULL` | 종목코드, 계좌ID(이자), 또는 `CASH`(입출금) |
| `quantity` | REAL | | 거래 수량 |
| `unit_price` | REAL | | 거래 단가 |
| `settle_amount` | REAL | `NOT NULL` | 정산 금액 |
| `fee` | REAL | `DEFAULT 0` | 수수료/세금 합산 기록 |
| `tax` | REAL | `DEFAULT 0` | 원천징수세 |
| `memo` | TEXT | | 비고 |
| `fx_rate` | REAL | | (`migrate_trade_logs_fx_rate.sql`) 거래일 기준 USD/KRW 환율 (해외주식 계좌용, 달러 원장 유지) |

### 1.4.1 `trade_idempotency_keys` & `trade_ledger_locks` (`sql/migrate_trade_concurrency.sql`)
- **`trade_idempotency_keys`**: `user_id` (PK 1), `request_id` (PK 2), `request_hash` (SHA-256), `response_json`, `status_code`, `created_at`, `expires_at` (24시간 TTL; 인덱스 `idx_trade_idempotency_expires`). 동일 요청 재전송 시 `200` 재응답, 동일 ID·다른 내용 시 `409 Conflict`.
- **`trade_ledger_locks`**: `account_id` (PK 1), `version` (PK 2), `updated_at`. 거래 `db.batch()` 첫 구문에 `(account_id, nextVersion)` 삽입 + `version < nextVersion` 즉시 삭제로 계좌당 최대 1행 유지 및 동시 충돌 시 전체 배치 원자적 롤백(`409 Conflict`).

### 1.5 `rebalance_settings` (`sql/create_rebalance.sql`)
- 컬럼: `account_id` (PK 1), `ticker` (PK 2, 예수금은 `'CASH'`), `target_weight` (`REAL NOT NULL DEFAULT 0.0`), `band_min` (`REAL NOT NULL DEFAULT 0.0`), `band_max` (`REAL NOT NULL DEFAULT 0.0`)
- 시드: `MIRAE_PENSION` 계좌 8대 자산(ETF 7종 + `CASH` 10.0%) 기준값 포함.

### 1.6 `daily_snapshots` & `intraday_snapshots`
- **`daily_snapshots`**: `snapshot_id` (PK), `snapshot_date`, `account_id` (개별 계좌 또는 `{user_id}_ALL`), `invested`, `net_worth`, `updated_at`, `UNIQUE(snapshot_date, account_id)`
- **`intraday_snapshots`**: `id` (PK), `recorded_at`, `account_id`, `net_worth`, `invested`

### 1.7 `price_cache`, `fgi_data`, `account_interest_rates`, `dividend_history`
- **`price_cache`**: `ticker` (PK, 환율은 `'FX_USDKRW'`), `name`, `price`, `prev_close`, `change_amount`, `change_rate`, `market_status`, `traded_at`, `fetched_at`
- **`fgi_data`**: `date` (PK), `score`, `rating`, `updated_at`
- **`account_interest_rates`** (`sql/migrate_interest_rates.sql`): `account_id` (PK), `product_name`, `annual_rate`, `base_rate`, `tax_rate` (`DEFAULT 15.4`), `source_type`, `rate_as_of`, `updated_at`
  - 시드: `SAMSUNG_CMA` (`3.07%`), `WELCOME_PARK` (`3.30%`, `base_rate 0.80%`) 기본 삽입(`ON CONFLICT DO NOTHING`).
- **`dividend_history`** (`sql/migrate_dividend_history.sql`): `id` (PK), `ticker`, `market` (`KR`\|`US`), `pay_month` (`1`~`12`), `ex_date`, `pay_date`, `event_date`, `dps`, `currency` (`KRW`\|`USD`), `source` (`naver`\|`yahoo`\|`trade_logs`), `updated_at`, `UNIQUE (ticker, event_date, source)`
  - 인덱스: `idx_dividend_history_ticker_month ON dividend_history (ticker, pay_month)`

---

## 2. 사용자 · 인증 · 보안 · 커뮤니티 테이블

### 2.1 `users` (`create_users.sql` + `migrate_google_oauth.sql` + `migrate_auth_restore.sql` + `migrate_terms_consent.sql`)
| 컬럼 | 타입 | 제약/기본값 | 설명 |
|---|---|---|---|
| `user_no` | INTEGER | `PRIMARY KEY AUTOINCREMENT` | 내부 순번 |
| `user_id` | TEXT | `UNIQUE NOT NULL` | 사용자 ID |
| `password_hash` | TEXT | `NOT NULL` | SHA-256 해시 (NPC는 로그인 차단 마커) |
| `nickname` | TEXT | `NOT NULL` | 표시 닉네임 |
| `role` | TEXT | `DEFAULT 'USER'` | `ADMIN` \| `MNG` \| `USER` \| `NPC` |
| `status` | TEXT | `DEFAULT 'ACTIVE'` | `ACTIVE` \| `BLOCKED` \| `LOCKED` \| `PENDING` |
| `created_at` | TEXT | `DEFAULT (datetime('now', 'localtime'))` | 가입 일시 |
| `email` | TEXT | | 인증 이메일 |
| `failed_attempts` | INTEGER | `DEFAULT 0` | 연속 로그인 실패 횟수 |
| `google_id` | TEXT | | (`migrate_google_oauth.sql`) Google ID (하위 호환용) |
| `auth_provider` | TEXT | `DEFAULT 'local'` | (`migrate_google_oauth.sql`) `local` \| `google` \| `npc` |
| `email_verified` | INTEGER | `DEFAULT 1` | (`migrate_auth_restore.sql`) 이메일 인증 여부 |
| `is_locked` | INTEGER | `DEFAULT 0` | (`migrate_auth_restore.sql`) 계정 잠금 여부 |
| `locked_at` | TEXT | | (`migrate_auth_restore.sql`) 잠금 시각 (KST) |
| `must_change_password` | INTEGER | `DEFAULT 0` | (`migrate_auth_restore.sql`) 임시 비번 로그인 후 변경 강제 |
| `terms_agreed` | INTEGER | `DEFAULT 0` | (`migrate_terms_consent.sql`) 약관 동의 여부 |
| `terms_agreed_at` | TEXT | | (`migrate_terms_consent.sql`) 약관 동의 시각 (KST) |
| `terms_version` | TEXT | | (`migrate_terms_consent.sql`) 동의 약관 버전 |
- **인덱스**: `CREATE UNIQUE INDEX idx_users_google_id ON users(google_id) WHERE google_id IS NOT NULL;`

### 2.2 `login_logs` & `blocked_ips` (`migrate_ip_blocks_permanent.sql`)
- **`login_logs`**: `log_id` (PK), `user_id`, `ip_address`, `user_agent`, `login_status` (`SUCCESS` \| `FAIL`), `attempt_time`
- **`blocked_ips`**: `block_id` (PK), `ip_address` (`UNIQUE NOT NULL`), `user_id`, `attempt_time`, `reason`, `blocked_by`, `blocked_at`, `is_permanent` (`0`: 12시간 만료, `1`: 영구), `expires_at`

### 2.3 `email_verifications`, `site_settings`, `admin_messages`
- **`email_verifications`** (`migrate_auth_restore.sql`): `verify_id` (PK), `email`, `code`, `verified`, `expires_at`, `created_at`
  - 인덱스: `idx_email_verifications_email ON email_verifications(email, verify_id)`
- **`site_settings`**: `setting_key` (PK), `setting_value`, `updated_by`, `updated_at`
  - 주요 설정 키: `signup_enabled` (`true`/`false`), `suggestions_enabled` (`true`/`false`), `suggestions_scope` (`MNG`/`USER`), `admin_portfolio_enabled` (`true`/`false`), `admin_portfolio_scope` (`MNG`/`USER`), `anon_board_enabled` (`true`/`false`)
- **`admin_messages`** (`migrate_auth_restore.sql` + 런타임 확장): `msg_id` (PK), `user_id`, `msg_type` (`DEFAULT 'UNLOCK_REQUEST'`), `title`, `content`, `is_read`, `is_resolved`, `created_at`, `sender_user_id`, `sender_nickname`, `recipient_user_id`, `recipient_nickname`, `prefix`, `parent_msg_id`, `is_deleted`, `deleted_at`, `sender_deleted_at`, `recipient_deleted_at`
  - 인덱스: `idx_admin_messages_user_resolved`, `idx_admin_messages_recipient`, `idx_admin_messages_sender`

### 2.4 `suggestion_posts` & `suggestion_comments` (`create_suggestions.sql` + 런타임 확장)
- **`suggestion_posts`**: `post_id` (PK), `author_user_id`, `author_nickname`, `author_role`, `category`, `title`, `content`, `status` (`OPEN` \| `IN_PROGRESS` \| `ANSWERED` \| `CLOSED`), `created_at`, `updated_at`, `is_deleted`, `deleted_at`, `deleted_by_role`
  - 인덱스: `idx_suggestion_posts_created_at ON suggestion_posts (post_id DESC)`
- **`suggestion_comments`**: `comment_id` (PK), `post_id`, `author_user_id`, `author_nickname`, `author_role`, `content`, `created_at`, `updated_at`, `is_deleted`, `deleted_at`, `deleted_by_role`
  - 인덱스: `idx_suggestion_comments_post_id ON suggestion_comments (post_id, comment_id ASC)`

---

## 3. 개미빌리지 NPC 시뮬레이션 (`migrate_npc_accounts.sql`, `migrate_village_ants.sql`)

- **시드 (`migrate_npc_accounts.sql`)**: `bf_ant`(BF개미, `BF_ANT_MAIN`)와 `cm_ant`(CM개미, `CM_ANT_MAIN`) 계정을 `role='NPC'`, `auth_provider='npc'`로 멱등 생성하고, 각 초기 예수금 `50,000,000`원 및 `{user_id}_ALL` 당일 스냅샷을 초기화.
- **`legend_ant_logs`**: `log_id` (PK), `ant_id`, `turn_id`, `action_type` (`매수`\|`매도`\|`관망`), `ticker`, `asset_name`, `quantity`, `unit_price`, `settle_amount`, `headline`, `reason`, `tier`, `net_worth`, `profit_rate`, `created_at`
  - 인덱스: `idx_legend_ant_logs_ant_created (ant_id, created_at DESC, log_id DESC)`, `idx_legend_ant_logs_turn (turn_id, ant_id)`
- **`legend_ant_timetables`**: `step_id` (PK), `turn_id`, `ant_id`, `step_order` (`1`~`4`), `step_key` (`MARKET_ANALYSIS`, `STOCK_SELECTION`, `ALLOCATION_SIZING`, `TRADE_EXECUTION`), `step_title`, `status`, `summary`, `detail_json`, `created_at`
  - 제약/인덱스: `UNIQUE (turn_id, ant_id, step_order)`, `idx_legend_ant_timetables_ant_created (ant_id, created_at DESC, step_order ASC)`
- **`legend_ant_preferences`** (`functions/api/village-ants.js` 런타임 보장): `target_id` (PK, NPC ID 또는 `user_id`), `gender` (`'male'`\|`'female'`), `sprite_row` (INTEGER, 프리셋 `0`~`4` 또는 `NULL`), `custom_image` (TEXT, 현재 미사용 `NULL` 유지), `updated_by`, `updated_at`
- **`legend_ant_presence`** (`functions/api/village-ants.js` 런타임 보장): `user_id` (PK), `nickname`, `last_seen_at` (KST 문자열; `GET /api/village-ants` 조회 시 90초 TTL 초과 행 자동 정리, 로그아웃·이탈 시 즉시 삭제)
- **`legend_ant_advice_logs`** (`functions/api/village-ants.js` 런타임 보장): `advice_id` (`INTEGER PRIMARY KEY AUTOINCREMENT`), `user_id` (`TEXT NOT NULL`), `ant_id` (`TEXT NOT NULL`), `verdict` (`TEXT NOT NULL`), `target_ticker` (`TEXT`), `target_asset_name` (`TEXT`), `headline` (`TEXT NOT NULL`), `summary` (`TEXT NOT NULL`), `rationale` (`TEXT NOT NULL`), `check_points_json` (`TEXT`), `metrics_json` (`TEXT`), `portfolio_fingerprint` (`TEXT`), `created_at` (`TEXT NOT NULL`)
  - 인덱스: `idx_legend_ant_advice_logs_user_ant_created ON legend_ant_advice_logs (user_id, ant_id, created_at DESC, advice_id DESC)`
- **`legend_ant_auto_locks`** (`functions/api/village-ants.js` 런타임 보장): `kst_date` (`TEXT PRIMARY KEY`), `turn_id` (`TEXT NOT NULL`), `locked_at` (`TEXT NOT NULL`) — `action=auto_turn` 일일 1회 원자적 멱등 락(`INSERT OR IGNORE`, 실패 시 삭제 롤백)
- **`legend_ant_advice_locks`** (`functions/api/village-ants.js` 런타임 보장): `kst_date` (`TEXT PRIMARY KEY`), `batch_id` (`TEXT NOT NULL`), `locked_at` (`TEXT NOT NULL`) — `action=batch_advice` 장중 1일 1회 원자적 멱등 락(`INSERT OR IGNORE`, 실패 시 삭제 롤백)

---

## 4. 익명 게시판 및 로컬 포트폴리오 분리 이관 테이블 (`anon-board.js`, `sql/anon-tables.sql`)

- **`anon_sessions`** (`functions/api/anon-board.js` 런타임 보장): `session_id` (`TEXT PRIMARY KEY`), `nickname`, `is_blocked` (`INTEGER DEFAULT 0`), `blocked_reason`, `blocked_by`, `blocked_at`, `last_post_ts`, `last_post_at`, `ip_address`, `created_at`, `updated_at`
  - 인덱스: `idx_anon_sessions_blocked (is_blocked, updated_at DESC)`
- **`anon_posts`** (`functions/api/anon-board.js` 런타임 보장): `post_id` (PK), `session_id`, `author_nickname`, `content`, `is_blinded`, `blinded_reason`, `blinded_by`, `blinded_at`, `ip_address`, `created_at`, `updated_at`
  - 인덱스: `idx_anon_posts_public (is_blinded, post_id DESC)`, `idx_anon_posts_session (session_id, post_id DESC)`
- **`anon_members`** (`sql/anon-tables.sql` 및 `anon-portfolio/import.js` 런타임 보장): `anon_member_id` (PK), `user_id` (`UNIQUE NOT NULL`), `email`, `nickname`, `anon_session_id`, `status` (`DEFAULT 'ACTIVE'`), `created_at`, `updated_at`
  - 인덱스: `idx_anon_members_session (anon_session_id)`
- **`anon_accounts`**: `account_id` (`TEXT PRIMARY KEY`), `user_id`, `account_name`, `broker` (`DEFAULT '증권사'`), `account_type`, `strategy`, `cash_balance` (`REAL DEFAULT 0`), `anon_session_id`, `created_at`, `updated_at`
  - 인덱스: `idx_anon_accounts_user (user_id, created_at DESC)`
- **`anon_holdings`**: `holding_id` (PK), `account_id`, `ticker`, `asset_name`, `quantity`, `avg_buy_price`, `target_weight`, `total_buy_amount`, `updated_at`, `UNIQUE (account_id, ticker)`
  - 인덱스: `idx_anon_holdings_account (account_id)`
- **`anon_trade_logs`**: `trade_id` (PK), `account_id`, `trade_date`, `trade_type`, `ticker`, `asset_name`, `quantity`, `unit_price`, `settle_amount`, `fee`, `tax`, `memo`, `fx_rate`, `created_at`
  - 인덱스: `idx_anon_trade_logs_account_date (account_id, trade_date DESC, trade_id DESC)`
- **`anon_import_batches`**: `id` (PK), `anon_import_batch_id` (`TEXT NOT NULL UNIQUE`), `user_id`, `anon_session_id`, `account_id`, `imported_accounts`, `imported_holdings`, `imported_trades`, `created_at`
  - 인덱스: `idx_anon_import_batches_user (user_id, created_at DESC)`

---

<!-- ===== changelog-recent.md ===== -->
# my-web (`sleepingant`) 최근 변경 이력

- **기준 기간**: 2026-12-06 ~ 2027-01-02 (최신 코드 커밋: `88bf8c4` / `2027-01-02-004`)
- 과거 통합 지식 문서(2026-12-05 기준 등)는 `docs/past_knowledge/`에 보관되어 있습니다.

---

## 2026-12-29 ~ 2027-01-02 (인증·세션 Fail-Closed · 영구 기초잔고 · 거래 엔진 통합 · 동시성 제어)

| 날짜 | 커밋 / 버전 | 요약 | 주요 변경 파일 | 주의사항 |
|---|---|---|---|---|
| 2027-01-02 | `88bf8c4` (`2027-01-02-004`) | 거래 중복 요청 멱등성(`trade_idempotency_keys`, 24시간 TTL) 및 계좌별 낙관적 동시성 제어(`accounts.ledger_version` + `trade_ledger_locks` 1행 유지) 도입, 프론트 `client_request_id` 및 중복 전송 가드 추가 | `sql/migrate_trade_concurrency.sql`, `functions/api/trade.js`, `functions/api/accounts.js`, `functions/api/admin-users.js`, `port/js/app.js`, `port/portfolio.html`, `tests/api-auth-and-trade.integration.test.mjs`, `docs/knowledge/db-schema.md` | `app.js?v=49`, 원격 D1 적용 완료, 24/24 테스트 통과 |
| 2027-01-02 | `b698849` (`2027-01-02-003`) | 영구 기초잔고(`holding_baselines`) 신설·42건 멱등 백필(`CONFIRMED_SEED` 31건, `CONFIRMED_ZERO` 11건, 오차 0건), `trade.js` `POST`·`PUT`·`DELETE` 시간순 원장 재계산 단일화, `import.js` 공용 `trade-engine.js` 통합 | `sql/migrate_holding_baselines.sql`, `functions/_utils/trade-engine.js`, `functions/api/trade.js`, `functions/api/anon-portfolio/import.js`, `functions/api/accounts.js`, `functions/api/admin-users.js`, `tests/api-auth-and-trade.integration.test.mjs`, `docs/knowledge/db-schema.md` | 원격 D1 백업 및 마이그레이션 적용 완료 |
| 2027-01-02 | `8b02e93` (`2027-01-02-002`) | `docs/` 폴더 구조 정리(`docs/knowledge/` 4종 이동, `docs/Gemini-Docs/plans/`, `docs/GPT-Docs/`) 및 `RULES.md` 경로 현행화 | `RULES.md`, `docs/knowledge/*`, `docs/Gemini-Docs/plans/improvement_plan.md`, `docs/GPT-Docs/antigravity-reanalysis.md` | - |
| 2027-01-02 | `b377c44` (`2027-01-02-001`) | `auth.js` `SESSION_SECRET` 단일 키 Fail-Closed(`500 AUTH_CONFIG_ERROR`), `admin-users.js` 본인 수정 서명 쿠키 통일, `accounts.js`·`admin-users.js`·`import.js` 공용 `requireAuthenticatedUser` 일원화, `sync-prices`/`sync-dividends` HTTP 500 수정·독립 Job 분리·JSON 검증, 로컬 SQLite 통합 테스트 및 D1 진단 쿼리 추가 | `functions/_utils/auth.js`, `functions/api/auth.js`, `functions/port/_middleware.js`, `functions/api/admin-users.js`, `functions/api/accounts.js`, `functions/api/anon-portfolio/import.js`, `functions/api/sync-prices.js`, `functions/api/sync-dividends.js`, `.github/workflows/sync-prices.yml`, `tests/*`, `sql/diagnose_holding_baselines.sql` | Cloudflare Pages `SESSION_SECRET`·`CRON_SECRET` 별도 등록 확인 완료 |
| 2027-01-01 | `870039d` (`2027-01-01-003`) | 로컬 포트폴리오 상단 로그인 버튼 라벨 `'로그인'` 통일 | `port/anon-portfolio.html` | - |
| 2027-01-01 | `e30efdb` (`2027-01-01-002`) | 로컬 포트폴리오 로그인·이관 진입 시 `?login=1` 로그인 모달 미오픈 오류 수정 및 `_middleware.js` `next` 쿼리 보존 | `index.html`, `port/anon-portfolio.html`, `port/js/anon-portfolio.js`, `functions/port/_middleware.js` | `anon-portfolio.js?v=4` |
| 2027-01-01 | `929c138` (`2027-01-01-001`) | 공용 HMAC-SHA256 인증 모듈(`functions/_utils/auth.js`) 및 거래 계산 엔진(`functions/_utils/trade-engine.js`) 분리, 계좌 소유권·배치 보안 강화, 초기 단위 테스트(12건) 도입 | `functions/_utils/auth.js`, `functions/_utils/trade-engine.js`, `functions/api/*`, `tests/core-security-and-trade.test.mjs` | - |
| 2026-12-30 | `c455b3e` (`2026-12-30-001`) | 개미 빌리지 정기 스케줄 Cloudflare Workers Cron 이관 | `functions/api/village-ants.js`, `.github/workflows/*` | - |
| 2026-12-29 | `407b8b8` (`2026-12-29-001`) | 관리자 신뢰 기기 쿠키(90일) 기반 LTE 포트폴리오 아이콘 노출 지원 | `functions/_utils/trusted-devices.js`, `functions/api/auth.js`, `functions/api/site-settings.js` | - |

---

## 2026-12-26 (로컬 포트폴리오 · `anon_*` 분리 이관 · 미들웨어 정적 자산 허용 · 관리자 뷰 개편)

| 날짜 | 커밋 / 버전 | 요약 | 주요 변경 파일 | 주의사항 |
|---|---|---|---|---|
| 2026-12-26 | `501a5f2` (`2026-12-26-008`) | 로컬 포트폴리오 '익명' 문구 제거·기본 계좌명 `'일반계좌'`·상단 배지 `'로컬'` 축약·JSON 버튼 제거 및 회원 첫 진입 로컬 가져오기 팝업(`#localPortfolioImportDialog`, KST 기준 오늘 하루 숨김)·정적 JS 버전 상향 | `index.html`, `port/anon-portfolio.html`, `port/js/anon-portfolio.js`, `port/js/app.js`, `port/portfolio.html` | - |
| 2026-12-26 | `88c869a` (`2026-12-26-007`) | 미들웨어 공개 허용 목록에 `/port/css/dashboard.css`, `/port/js/anon-portfolio.js` 추가 및 `port/anon-portfolio.html` 절대경로(`/port/...`) 통일 | `functions/port/_middleware.js`, `port/anon-portfolio.html` | - |
| 2026-12-26 | `e2e7a6a` (`2026-12-26-006`) | 로컬 포트폴리오 상단 안내 문구 정리·스토리지 키 노출 제거, `index.html` 개미포트폴리오 상단 아이콘화 및 미초기화 시 기본 계좌 자동 시드 | `index.html`, `port/anon-portfolio.html`, `port/js/anon-portfolio.js` | - |
| 2026-12-26 | `ff54404` (`2026-12-26-005`) | `sql/anon-tables.sql`(`anon_members`·`anon_accounts`·`anon_holdings`·`anon_trade_logs`·`anon_import_batches`) 분리 스키마 및 `POST /api/anon-portfolio/import` 신설(구형 `import-anon.js` 제거), `anon_sessions` 차단 시 HTTP 403 거절 및 차단 사유 표시 | `sql/anon-tables.sql`, `functions/api/anon-portfolio/import.js`, `functions/api/anon-board.js`, `index.html` | 기존 회원 테이블 비오염 보장 |
| 2026-12-26 | `2e3588c` (`2026-12-26-004`) | 비로그인 전용 `port/anon-portfolio.html`·`port/js/anon-portfolio.js`(`localStorage` `sleepingant_anon_portfolio_v1`) 신설 및 미들웨어 예외 추가 | `port/anon-portfolio.html`, `port/js/anon-portfolio.js`, `functions/port/_middleware.js`, `index.html` | - |
| 2026-12-26 | `7f017ab` (`2026-12-26-003`) | 관리자 익명 게시판 `tdReason` 미선언 참조 오류 제거 및 소스 구조 탭 5건 단위 `<details>` 페이징 정합성 수정 | `port/admin-users.html` | - |
| 2026-12-26 | `fc235fc` (`2026-12-26-002`) | 좌측 사이드바 '사이트 관리'를 '클라우드플레어 관리'로 개명하고 소스 구조·DB 테이블 탭 5건 페이징 및 페이지네이션 UI 통일 | `port/admin-users.html` | - |
| 2026-12-26 | `2a39fe5` (`2026-12-26-001`) | 상단 내비게이션 사이트관리/사용자관리 분리(`?view=manager` 매니저 뷰 추가) 및 익명 세션 테이블 차단 사유(`blocked_reason`) 컬럼 추가 | `port/portfolio.html`, `port/admin-users.html` | - |

---

## 2026-12-25 (메인 익명 게시판 · 해외주식 `fx_rate` 누적 매입원가 · `?login=1` 조건부 모달)

| 날짜 | 커밋 / 버전 | 요약 | 주요 변경 파일 | 주의사항 |
|---|---|---|---|---|
| 2026-12-25 | `ee03a5b` (`2026-12-25-008`) | 단일 해외주식 계좌 원화 모드 종목잔고 `buy_amount_krw` 우선 반영 | `port/js/components/assetListTable.js` | - |
| 2026-12-25 | `fdb6ed9` (`2026-12-25-007`) | 해외주식 원화 매입원가 누적형(`fx_rate` 이동평균) 계산 전환 | `functions/api/portfolio.js`, `port/js/app.js` | - |
| 2026-12-25 | `f99e15f` (`2026-12-25-006`) | `trade_logs.fx_rate` 거래일 기준 환율 기록 구조 추가 및 거래 모달 적용 환율 자동 프리필 | `sql/migrate_trade_logs_fx_rate.sql`, `functions/api/trade.js`, `port/portfolio.html`, `port/js/app.js`, `docs/db-schema.md` | `trade_logs.fx_rate` 컬럼 필요 |
| 2026-12-25 | `221e006` (`2026-12-25-005`) | `?login=1` 접속 시 관리자 IP·세션 검증 후 로그인 모달 조건부 오픈 | `index.html` | - |
| 2026-12-25 | `f7083a4` (`2026-12-25-004`) | `site_settings.anon_board_enabled` 토글 및 관리자 IP(`login_logs`)·ADMIN 세션 기반 포트폴리오 아이콘 노출(`canShowPortfolioIcon`) 제어 | `functions/api/anon-board.js`, `functions/api/site-settings.js`, `index.html`, `port/admin-users.html` | - |
| 2026-12-25 | `d0160e3` (`2026-12-25-003`) | 비회원 서명 쿠키 기반 메인 익명 게시판(`anon-board.js`)·ADMIN 관리(`admin-anon-board.js`) 신설 및 이용약관(`port/policy.html`) 개정 | `functions/api/anon-board.js`, `functions/api/admin-anon-board.js`, `index.html`, `port/admin-users.html`, `port/policy.html` | `anon_sessions`, `anon_posts` 런타임 자동 보장 |
| 2026-12-25 | `abb1550` (`2026-12-25-002`) | `[DOCS]` `RULES.md` 커밋 메시지 상세 본문 규격(제목 1줄 + 빈 줄 + 불릿 3~5개) 추가 | `RULES.md` | - |
| 2026-12-25 | `26acced` (`2026-12-25-001`) | `[DOCS]` 전체 통합 지식 최신화(2026-12-25 기준 재검증) 및 통합 문서 아카이브 | `docs/*`, `docs/past_knowledge/sleepingant 프로젝트 통합 지식 문서 (2026-12-25).md` | - |

---

## 2026-12-24 (사이트관리 4서브탭·CF Pages 월간 빌드 연동 · 포폴관리 인라인 상세보기 복원)

| 날짜 | 커밋 / 버전 | 요약 | 주요 변경 파일 | 주의사항 |
|---|---|---|---|---|
| 2026-12-24 | `52c102d` (`2026-12-24-008`) | 포폴관리 서브탭(`목록·내보내기` / `상세 뷰어`) UI·전환 로직 제거 및 목록 테이블 하단 인라인 상세보기·닫기 버튼 복원 (검색·10줄 페이지네이션·`.xlsx` 다운로드 유지) | `port/admin-users.html` | - |
| 2026-12-24 | `cf459b1` (`2026-12-24-007`) | Cloudflare Pages 월간 빌드 API 진단정보(`cf_builds_diag`) 및 상태별 오류 UI 분리 (운영 반영 후 `2026-12` 기준 `152/500회 (30.40%)` 확인 완료) | `functions/api/admin-site-stats.js`, `port/admin-users.html` | 토큰/시크릿 원문 미노출 |
| 2026-12-24 | `f82745d` (`2026-12-24-006`) | 사이트관리 Cloudflare Pages 월간 빌드 수 API 연동 및 상태 배지 표시 | `functions/api/admin-site-stats.js`, `port/admin-users.html` | - |
| 2026-12-24 | `cb7e37c` (`2026-12-24-005`) | 포폴관리 상세 종목잔고·거래내역 검색 및 10줄 페이지네이션 추가 | `port/admin-users.html` | - |
| 2026-12-24 | `1ea122e` (`2026-12-24-004`) | 사용자관리 포트폴리오 메뉴를 `포폴관리`로 개명 및 10줄 페이지네이션·검색 적용 | `port/admin-users.html` | 서브탭은 `52c102d`에서 제거 |
| 2026-12-24 | `29579b9` (`2026-12-24-003`) | 사이트관리 4개 서브탭 분리, 무료 vs 유료(Workers Paid) 플랜 비교·70%/85% 임계치 경고 배너, 10줄 페이지네이션·검색 공통화 | `port/admin-users.html` | - |
| 2026-12-24 | `094f93b` (`2026-12-24-002`) | 장중 웹 접속·탭 복귀 시 본인 조언 1회 보완 생성(`ensure_my_advice`) 연동 | `functions/api/village-ants.js`, `port/js/village-ants-ui.js` | `village-ants-ui.js?v=10` |
| 2026-12-24 | `9b5addd` (`2026-12-24-001`) | 장중 탭 활성화·복귀 시 NPC 자동 턴 보완 호출 및 중복 가드 추가 | `port/js/village-ants-ui.js` | `village-ants-ui.js?v=9` |

---

## 2026-12-23 (개미빌리지 장중 하드 잠금 · 8시트 `.xlsx` 내보내기 · 2단 권한 체계)

| 날짜 | 커밋 / 버전 | 요약 | 주요 변경 파일 | 주의사항 |
|---|---|---|---|---|
| 2026-12-23 | `b31e418` (`2026-12-23-010`) | `site_settings`에 `admin_portfolio_enabled`·`admin_portfolio_scope`(`MNG`/`USER`) 2단 권한 신설, 비관리자 본인(`SELF`) 포트폴리오 조회·8시트 `.xlsx` 다운로드 허용 및 프론트/백엔드 403 타인 스코프 차단 | `functions/api/portfolio.js`, `functions/api/site-settings.js`, `port/admin-users.html`, `port/js/admin-portfolio-export.js` | `admin-portfolio-export.js?v=3` |
| 2026-12-23 | `b720509` (`2026-12-23-009`) | 관리자 포트폴리오 조회 테이블 `조회`/`다운로드` 컬럼 분리·이메일 폭 제한·우측 메뉴 간격 조정, 멀티 시트 8종(`자산요약`·`계좌별`·`종목별`·`자산비중_섹터테마`·`거래내역` 4분할) 및 수식/서식 고도화 | `port/admin-users.html`, `port/js/admin-portfolio-export.js` | `admin-portfolio-export.js?v=2` |
| 2026-12-23 | `efd14ac` (`2026-12-23-008`) | 사용자관리-포트폴리오 조회 전체 계좌 멀티 시트 `.xlsx` 다운로드 기능 신설(SheetJS CDN 폴백, 중복 클릭 방지, ADMIN 가드) | `port/admin-users.html`, `port/js/admin-portfolio-export.js` | `admin-portfolio-export.js?v=1` |
| 2026-12-23 | `11dadfd` (`2026-12-23-007`) | 대가개미 조언 `GET` 조회를 `loadUserAntAdvice` 읽기 전용으로 전환해 자동 INSERT 제거, `legend_ant_advice_locks` 기반 장중 1일 1회 하드 잠금, `#btnVillageAdviceRefresh`·`refresh_advice` 수동 갱신 제거 | `functions/api/village-ants.js`, `port/admin-users.html`, `port/js/village-ants-ui.js` | `village-ants-ui.js?v=8`, `legend_ant_advice_locks` 런타임 자동 보장 |
| 2026-12-23 | `e5798d8` (`2026-12-23-006`) | 대가개미 KRX 장외 자동 턴 하드 차단(`legend_ant_auto_locks` 원자적 멱등 락·DB 미기록), `village-ants-intraday.yml` 평일 `10:17`·`11:03`·`13:17`·`14:47` KST 4회 체크포인트 전환, NPC 타이머 0 도달 시 `auto_turn` 1회 트리거 및 `localStorage` 탭 중복 방지 가드 연동 | `.github/workflows/village-ants-intraday.yml`, `functions/api/village-ants.js`, `port/js/village-ants-ui.js` | `legend_ant_auto_locks` 런타임 자동 보장 |
| 2026-12-23 | `51f55a6` (`2026-12-23-005`) | `[DOCS]` 지식 최신화(개미빌리지 11:00 자동 턴·10:00 일괄 조언·FOUC 제거·KST 카운트다운) 및 통합 문서 아카이브 | `docs/*`, `docs/past_knowledge/sleepingant 프로젝트 통합 지식 문서 (2026-12-23).md` | - |
| 2026-12-23 | `0aeec12` (`2026-12-23-004`) | 개미 빌리지 요약카드 하단 KST 실시간 카운트다운 타이머(BF·CM 평일 11:00 다음 거래까지, 내 카드 평일 10:00 다음 조언까지), 0 도달 시 자동 갱신·롤오버 및 탭 비활성화 시 정리 | `port/admin-users.html`, `port/css/village-ants.css`, `port/js/village-ants-ui.js` | `village-ants-ui.js?v=7` |
| 2026-12-23 | `9fe6f74` (`2026-12-23-003`) | 개미 빌리지 초기 폴백 깜빡임(FOUC) 제거, `village-bg.png`·남/여 스프라이트 `decode()` 게이트·스켈레톤 오버레이 및 `admin-users.html` preload·유휴 선로딩(`scheduleAssetPrewarm`) 적용 | `port/admin-users.html`, `port/css/village-ants.css`, `port/js/village-ants-ui.js` | `village-ants-ui.js?v=6` |
| 2026-12-23 | `cae3be0` (`2026-12-23-002`) | 사용자 포트폴리오 대가개미 조언 평일 10:00 KST(`'0 1 * * 1-5'`) 일괄 실행 워크플로우 신설, `action=batch_advice`(50건 배치 적재) 및 당일 멱등 가드·호출자 검증 추가 | `.github/workflows/village-ants-advice.yml`, `functions/api/village-ants.js` | `CRON_SECRET` 시크릿 필요 |
| 2026-12-23 | `f747214` (`2026-12-23-001`) | 대가개미 자동 턴 평일 11:00 KST(`'0 2 * * 1-5'`) 고정, 4단계 요약 중복 `'한국장(KRX) '` 접두어 정리, `auto_turn` 멱등 가드에서 `KRX_OFF_HOURS`·`KRX_WEEKEND_CLOSED` 턴 제외 | `.github/workflows/village-ants-intraday.yml`, `functions/api/village-ants.js` | - |

---

## 2026-12-22 (개미빌리지 KRX 전용화 · 전략/조언 팝업 · 노출 차단 · `trade` 배치 수정)

| 날짜 | 커밋 / 버전 | 요약 | 주요 변경 파일 | 주의사항 |
|---|---|---|---|---|
| 2026-12-22 | `f67e0db` (`2026-12-22-006`) | 로그인 사용자 요약카드 하단 BF/CM 판정 배지·한 줄 조언 프리뷰, `#villageAdviceDialog` 타임테이블 팝업(필터·`refresh_advice`), `legend_ant_advice_logs` 테이블·인덱스 추가 | `functions/api/village-ants.js`, `port/admin-users.html`, `port/css/village-ants.css`, `port/js/village-ants-ui.js` | `village-ants-ui.js?v=5`, `legend_ant_advice_logs` 런타임 자동 보장 |
| 2026-12-22 | `4523640` (`2026-12-22-005`) | `isKrxSixDigitTicker` 기반 KRX 6자리 전용 거래 전환·환율 쇼크 제거, 평일 14:07 KST 자동 턴(`action=auto_turn` 멱등 가드), 모달 개별 1턴 버튼 제거 및 관망 사유 기록 강화 | `.github/workflows/village-ants-intraday.yml`, `functions/api/village-ants.js`, `port/admin-users.html`, `port/js/village-ants-ui.js` | `village-ants-ui.js?v=4` |
| 2026-12-22 | `3af824a` (`2026-12-22-004`) | 네임택·요약카드·모달 티어/아바타 텍스트 제거 및 인라인 대시보드·차트·테이블·초기화 모달 내 `user_id`·`account_id`·`*_ALL` 내부 키 화면 노출 차단 | `port/admin-users.html`, `port/js/village-ants-ui.js` | `village-ants-ui.js?v=3` |
| 2026-12-22 | `0e5dc88` (`2026-12-22-003`) | BF개미 현금버퍼 20% 미달 차단·매수 기준 40점·보합 관망 및 CM개미 과열(`FGI>=78`)·역검증 `BLOCKED` 즉시 관망 처리, `hold_reason`·`inversion_result` 기록 | `functions/api/village-ants.js` | 관망 시 `trade_logs` 미기록 유지 |
| 2026-12-22 | `72dcb85` (`2026-12-22-002`) | BF개미 안전마진·분할매수·저회전 리밸런싱 및 CM개미 내재 FGI·소수 3종목 집중·4단계 역검증 전략 재설계 | `functions/api/village-ants.js` | - |
| 2026-12-22 | `ba293b7` (`2026-12-22-001`) | `PUT /api/trade` 배치 내 동일 `(account_id, ticker)` `holdings` 1회 조회·순차 계산(`computeNextHoldingState`, `buildHoldingStatement`)으로 이중 차감 수정 및 원격 D1 `SPYG`(`holding_id=51`, 17주, `1211.93`) 복구 | `functions/api/trade.js` | - |

---

## 2026-12-19 (개미빌리지 NPC · 수면 A* 길찾기 · 접속자 아바타 · 권한 제어)

| 날짜 | 커밋 / 버전 | 요약 | 주요 변경 파일 | 주의사항 |
|---|---|---|---|---|
| 2026-12-19 | `5f9ad7f` (`2026-12-19-020`) | 개미빌리지 로그아웃·이탈 시 `leave_presence` 및 `DELETE /api/auth` 즉시 퇴장, 접속자 90초 TTL 적용 | `functions/api/auth.js`, `functions/api/village-ants.js`, `port/js/village-ants-ui.js`, `port/admin-users.html`, `port/portfolio.html` | `legend_ant_presence` 테이블 런타임 자동 보장 |
| 2026-12-19 | `ad48f86` (`2026-12-19-019`) | 폴링 시 접속자 rAF 좌표 덮어쓰기 방지, 정체(`stuckTimer`) 재탐색 및 동일 좌표 겹침 회피 | `port/css/village-ants.css`, `port/js/village-ants-ui.js` | - |
| 2026-12-19 | `293f797` (`2026-12-19-018`) | KST 최근 접속자 아바타 맵 합류·`접속중 N명` 배지, 로그인 사용자 말풍선 간소화 및 비관리자 모달 성별 토글 숨김 | `functions/api/village-ants.js`, `port/admin-users.html`, `port/css/village-ants.css`, `port/js/village-ants-ui.js` | 내부 식별자 미노출 |
| 2026-12-19 | `65a25a9` (`2026-12-19-017`) | 아바타 커스텀 업로드 제거(프리셋 5종·복원 전용화), 썸네일 클릭 선택기 및 비관리자 NPC 요약카드 숨김 | `functions/api/village-ants.js`, `port/css/village-ants.css`, `port/js/village-ants-ui.js` | - |
| 2026-12-19 | `2f691eb` (`2026-12-19-016`) | 수면 충돌·분수대 마스크 및 18개 순찰 노드 보정, `set_avatar` API·ADMIN/USER 성별·이미지 변경 권한 제어 | `functions/api/village-ants.js`, `port/css/village-ants.css`, `port/js/village-ants-ui.js` | `legend_ant_preferences` `sprite_row` 등 런타임 확장 |
| 2026-12-19 | `e0e2597` (`2026-12-19-015`) | 호수 수면 충돌·4개 다리 경유 2D 그리드 A* 길찾기, 로그인 사용자 아바타 합류 및 `set_gender` API 연동 | `functions/api/village-ants.js`, `port/css/village-ants.css`, `port/js/village-ants-ui.js` | `legend_ant_preferences` 테이블 런타임 자동 보장 |
| 2026-12-19 | `a960596` (`2026-12-19-014`) | 개미빌리지 배경 PNG 단일화·기존 이미지 `images/village/OLD/` 이관, 워터마크 블러 제거 및 모바일 축소 | `images/village/*`, `images/village/OLD/*`, `port/css/village-ants.css`, `port/js/village-ants-ui.js` | - |
| 2026-12-19 | `2499131` (`2026-12-19-010`) | 개미빌리지 상단 버튼 정리 및 타임테이블 모달 초기화 추가 | `port/admin-users.html`, `port/js/village-ants-ui.js` | - |
| 2026-12-19 | `372b7cb` (`2026-12-19-009`) | 개미빌리지 배경 비율 보정 및 랜드마크 오버레이 제거 | `port/css/village-ants.css`, `port/js/village-ants-ui.js` | - |
| 2026-12-19 | `df29bbe`, `657ba58`, `7c4be83` (`007`~`008`) | 개미빌리지 배경·남여 5종 스프라이트 시트 리뉴얼 및 `images/village/` 정적 에셋 서빙 경로/폴백 보강 | `images/village/*`, `port/css/village-ants.css`, `port/js/village-ants-ui.js` | Pages 루트 정적 서빙 경로(`images/village/`) 기준 유지 |
| 2026-12-19 | `5b35c43` (`2026-12-19-006`) | `trade_logs` 컬럼 오류 수정 및 카드 ID 노출 숨김 | `functions/api/village-ants.js`, `port/js/village-ants-ui.js` | - |
| 2026-12-19 | `84c0eb7` (`2026-12-19-005`) | 개미빌리지 내 포트폴리오 팝업 및 NPC 초기상태 리셋 기능 추가 | `functions/api/village-ants.js`, `port/admin-users.html`, `port/css/village-ants.css`, `port/js/village-ants-ui.js` | - |
| 2026-12-19 | `8f132f9` (`2026-12-19-004`) | 관리자용 포트폴리오 인라인 대시보드 메뉴 추가 | `functions/api/portfolio.js`, `port/admin-users.html` | ADMIN 전용 타 계정 조회 |
| 2026-12-19 | `a3f3acb`, `cad017c`, `11d03bf` (`001`~`003`) | NPC(`bf_ant`, `cm_ant`) 권한 체계·계좌 초기화, 1턴 매매 엔진·4단계 타임테이블 API 및 개미빌리지 UI 신설 | `functions/_utils/valuation.js`, `functions/api/village-ants.js`, `functions/api/auth.js`, `functions/api/admin-users.js`, `sql/migrate_npc_accounts.sql`, `sql/migrate_village_ants.sql`, `port/admin-users.html`, `port/css/village-ants.css`, `port/js/village-ants-ui.js` | 원격/로컬 D1에 `migrate_npc_accounts.sql`, `migrate_village_ants.sql` 적용 필요 |

---

## 2026-12-18 (사이트 관리 · IP 영구차단 · OCR 제거 및 텍스트 빠른 입력)

| 날짜 | 커밋 / 버전 | 요약 | 주요 변경 파일 | 주의사항 |
|---|---|---|---|---|
| 2026-12-18 | `0c02a4d`, `171eb6b` (`006`~`007`) | 관리자 전용 사이트 관리 메뉴(운영 계기판, 무료 한도·유료 전환 판별, 구조도 탐색기) 추가 | `functions/api/admin-site-stats.js`, `port/admin-users.html` | ADMIN 전용 |
| 2026-12-18 | `f6ad5eb` (`2026-12-18-005`) | IP 차단 12시간 자동 만료 및 영구차단 전환 기능 추가 | `functions/_utils/ip-blocks.js`, `functions/api/auth.js`, `functions/api/ip-blocks.js`, `port/admin-users.html`, `sql/migrate_ip_blocks_permanent.sql` | `blocked_ips` 테이블 `is_permanent`, `expires_at` 컬럼 필요 |
| 2026-12-18 | `e4f108d` (`2026-12-18-004`) | 보유종목상세·밴드리밸런싱·거래내역 세부 탭 기본 폰트 12px 통일 | `port/js/components/assetListTable.js`, `port/portfolio.html` | - |
| 2026-12-18 | `65d0498`, `0867a51`, `d33e1dc` (`001`~`003`) | 거래내역 텍스트 빠른 입력·예수금 차액 자동 연동 추가 및 기존 이미지 업로드·OCR 코드 완전 제거 | `port/js/app.js`, `port/portfolio.html` | Tesseract OCR 의존 제거됨 |

---

## 2026-12-09 ~ 2026-12-13 (배당 이력 캐시 · UI 개선)

| 날짜 | 커밋 / 버전 | 요약 | 주요 변경 파일 | 주의사항 |
|---|---|---|---|---|
| 2026-12-13 | `e1c7782` (`2026-12-13-001`) | PC 종목잔고 테이블 폰트 크기 및 열 균형 개선 | `port/js/components/assetListTable.js`, `port/portfolio.html` | - |
| 2026-12-12 | `f1961d4` (`2026-12-12-001`) | 모바일 종목잔고 클릭 토글 전체 종목 일괄 전환으로 수정 | `port/js/components/assetListTable.js` | - |
| 2026-12-10 | `f76d47c` (`2026-12-10-001`) | 배당 이력 캐시 API 및 분배금 추이 실제·예상 하이브리드 차트 구현 | `.github/workflows/sync-prices.yml`, `functions/_utils/dividends.js`, `functions/api/dividends.js`, `functions/api/sync-dividends.js`, `port/js/components/dividendChart.js`, `sql/migrate_dividend_history.sql` | `dividend_history` 테이블 필요 |
| 2026-12-09 | `bedbdf9` (`2026-12-09-001`) | 자산요약카드 `(Net Worth)` 영어 표기 제거 | `port/js/components/summaryCard.js` | - |

---

## 2026-12-06 ~ 2026-12-08 (인증 복원 · 건의/쪽지 · 예상이자 · 탭 개편)

| 날짜 | 커밋 / 버전 | 요약 | 주요 변경 파일 | 주의사항 |
|---|---|---|---|---|
| 2026-12-08 | `5d33722` (`2026-12-08-008`) | 상단 3탭 통합 및 거래내역 4개 하위 탭 세분화 | `port/js/app.js`, `port/portfolio.html` | - |
| 2026-12-08 | `0ef8c5a` (`2026-12-08-007`) | 예상이자 탭 및 D1 금리 연동·정기 동기화 구현 | `.github/workflows/sync-interest-rates.yml`, `functions/api/interest-rates.js`, `functions/api/sync-interest-rates.js`, `port/js/components/expectedInterestView.js`, `sql/migrate_interest_rates.sql` | `account_interest_rates` 테이블 필요 |
| 2026-12-07 ~ 12-08 | `138404e`, `d35093e`, `f4424aa`, `18448c8` | 자산비중·섹터테마·자산구성 3탭 확장 및 차트 개편 | `port/js/components/sectorThemeView.js`, `port/js/app.js`, `port/portfolio.html` | - |
| 2026-12-07 | `761af77` (`2026-12-07-009`) | 국장·미장 마감 후 1일 2회(KST 06:17, 15:47) 스냅샷 스케줄 전환 | `.github/workflows/sync-prices.yml`, `functions/api/snapshot-daily.js` | - |
| 2026-12-06 ~ 12-07 | `da90d6b` ~ `1616567` | 순수 텍스트 건의 게시판, 쪽지 발송/회신/소프트삭제, `MNG` 권한 및 `site_settings` 제어 추가 | `functions/api/suggestions.js`, `functions/api/admin-messages.js`, `functions/api/site-settings.js`, `sql/create_suggestions.sql`, `port/admin-users.html` | - |
| 2026-12-06 | `1f79cc6` ~ `fc0f4f3` | 로그인 실패 시 자동 IP 차단(5분 내 5회) 및 IP 차단 관리 기능 추가 | `functions/api/ip-blocks.js`, `functions/api/auth.js`, `port/admin-users.html` | - |
| 2026-12-06 | `931d10e` (`2026-12-06-011`) | 홈페이지 내 Google OAuth 인증 코드 및 안내 문구 완전 제거 (ID/PW + 이메일 인증 단일화) | `index.html`, `functions/api/auth/google.js`(삭제) | `9ce4dda`로 복원된 ID/PW·이메일 인증 체계 사용 |
