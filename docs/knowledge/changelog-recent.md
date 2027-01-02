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
