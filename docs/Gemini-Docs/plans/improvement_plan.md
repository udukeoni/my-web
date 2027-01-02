# SleepingAnt 코드 재분석 및 개선방향 계획서 (개정판)

- **기준 커밋**: `870039d` (`main`, `git rev-parse --short HEAD` 일치 확인, 작업 트리 클린)
- **작성일**: 2027-01-02
- **검증 범위**: 소스코드 정적 분석, 기존 단위 테스트 실행(`node --test`), `trade-engine.js` 로컬 함수 재현 실행
- **미실행 범위(명시)**: 원격 D1 조회·마이그레이션, Cloudflare Pages 실배포(Production/Preview) 런타임 검증, 실브라우저 E2E 검증은 **미실행**
- **환경변수 확인 사실(1회 기록)**: 사용자 제공 Cloudflare Pages 설정 화면에서 `SESSION_SECRET`과 `CRON_SECRET`이 각각 별도 암호화 비밀(Secret)로 등록되어 있음을 확인했습니다. 다만 설정 화면만으로 Production·Preview 양쪽의 런타임 동작까지 입증된 것은 아니므로, 향후 배포 후 로그인·세션 유지·배치 인증 동작으로 최종 검증합니다.

---

## 1. 기존 계획의 오류·누락 및 수정안 비교표

기존 초안(`improvement_plan.md`)과 외부 재분석(`docs/antigravity-reanalysis.md`)을 실제 소스코드와 대조하여 확인한 오류·누락 및 개선안입니다.

| # | 항목 | 기존 계획의 오류·누락 | 실제 코드 근거 (파일·행) | 영향 | 개정 수정안 |
|---|---|---|---|---|---|
| 1 | **기초잔고 미확정 상태에서 `POST` 전면 전환** | Phase 2-A에서 `holding_baselines` 확정 전에 `POST /api/trade`를 `recomputeHoldingWithBaseline()`으로 먼저 전환하도록 설계 | [trade.js](file:///d:/my-web/functions/api/trade.js#L156-L165), [trade-engine.js](file:///d:/my-web/functions/_utils/trade-engine.js#L236-L252) | **치명적 회귀 위험**: 초기 보유분에서 이미 매도가 있었던 종목에 신규 매수(`POST`) 시 기존 매도가 이중 차감되어 **정상 7주가 3주로 파괴됨** (로컬 재현 확인) | **기초잔고 확정(3단계) 이전 `POST` 전면 전환 금지.** 진단(2단계) → `holding_baselines` 확정(3단계) → 확정 범위만 `POST`·`PUT`·`DELETE` 통합(4단계) 순서로 재배치 |
| 2 | **세션 시크릿 폴백 및 설정 오류 응답 미분리** | `AUTH_SECRET` 보조 허용, 로컬 예외 모호, 설정 오류와 일반 401 미구분, 문서 내 확인 완료/확인 필요 모순 | [auth.js](file:///d:/my-web/functions/_utils/auth.js#L7-L49), [api/auth.js](file:///d:/my-web/functions/api/auth.js#L328-L331), [_middleware.js](file:///d:/my-web/functions/port/_middleware.js#L23-L30) | 시크릿 누락 시 공개 문자열 서명 또는 `401`/`200 {loggedIn:false}`로 장애 은폐 | **`SESSION_SECRET` 단일 키 전용**(`AUTH_SECRET`·`CRON_SECRET`·`JWT_SECRET`·하드코딩 기본값 제거). 로컬은 `.dev.vars`의 `SESSION_SECRET` 사용. 누락·공백 시 발급·검증 모두 `500 AUTH_CONFIG_ERROR`로 중단(`401`과 분리). `GET /api/auth`·`_middleware.js`도 `500` 전파 |
| 3 | **배치 엔드포인트 HTTP 200 실패 응답 누락** | `sync-prices.yml`의 `\|\| true` 제거와 Job 분리만 언급하고, API 자체의 HTTP 200 에러 반환을 놓침 | [sync-prices.js](file:///d:/my-web/functions/api/sync-prices.js#L59-L63), [sync-dividends.js](file:///d:/my-web/functions/api/sync-dividends.js#L61-L64), [sync-prices.yml](file:///d:/my-web/.github/workflows/sync-prices.yml#L28-L31) | `\|\| true`를 없애도 `sync-prices.js`·`sync-dividends.js`가 `catch` 시 **HTTP 200 + `{success:false}`**를 반환해 `curl -fsS`가 성공(0) 처리됨 | 두 API의 `catch` 응답을 HTTP `500`으로 수정하고, 워크플로에서도 응답 JSON의 `.success == true` 검증 추가. `sync-dividends`는 `assets`만 조회하므로 독립 Job으로 분리 (`sync-prices` → `snapshot-daily` 순서 의존성 유지) |
| 4 | **`import.js` 사용자 상태·계산 차이 미비교** | `import.js`의 `resolveCurrentUser` 차이와 `computeNextHoldingState` 초과매도 동작 차이를 구체 비교하지 않음 | [import.js](file:///d:/my-web/functions/api/anon-portfolio/import.js#L150-L175), [import.js](file:///d:/my-web/functions/api/anon-portfolio/import.js#L224-L243), [auth.js](file:///d:/my-web/functions/_utils/auth.js#L181-L209) | `import.js`는 `LOCKED`/`is_locked` 검증이 누락되어 있고, 매도 시 초과/미보유 매도를 오류 대신 `null`(조용한 삭제)로 처리하며 `QTY_EPSILON`이 없음 | 1단계에서 `auth.js`의 `resolveCurrentUser`에 `email` 컬럼을 포함해 `import.js`까지 상태 검증 통일. 4단계에서 동일 입력 비교 테스트 후 `trade-engine.js`로 통합 |
| 5 | **동시성 제어(`ledger_version`) 증가·정리 절차 누락** | `accounts.ledger_version` 실제 증가 쿼리, 계좌 간 이동 시 양쪽 검증, 버전 테이블 무한 증가 및 멱등 키 충돌(409) 설계가 불완전 | [trade.js](file:///d:/my-web/functions/api/trade.js#L156-L195), [trade.js](file:///d:/my-web/functions/api/trade.js#L322-L387) | 조건부 `UPDATE` 0건은 D1 `db.batch()`를 롤백하지 못하며, 단순 이력 테이블은 무한 증가함 | 5단계에 **`trade_ledger_locks` 1행 유지 방식**(`INSERT (acc, v+1)` → `DELETE < v+1` → `UPDATE accounts SET ledger_version = v+1`)과 `request_hash` 기반 멱등성(`200` 재응답 vs `409` 내용 불일치)을 명시 |
| 6 | **문서 단계 번호 불일치 및 불필요한 옵션 분기** | 본문 Phase 2-B/Phase 4와 로드맵 표 1단계/3단계 번호 불일치, 옵션 1·2 분기 및 시크릿 확인 질문 잔존 | 기존 초안 전반 | 실행 순서 혼선 | **1단계~6단계 단일 체계**로 전면 통일하고, 옵션 분기 및 시크릿 확인 질문 전면 제거 |

---

## 2. 검증 결과표 (기존 테스트 + 로컬 재현 + 미실행 항목)

구분 범례: **[로컬 실행]** 실제 명령 실행 완료 / **[코드상 확인]** 정적 코드 확인 / **[운영 관측]** 미실행

| # | 검증 시나리오 | 입력 조건 | 기대값 | 실제값 | 검증 상태 |
|---|---|---|---|---|---|
| 1 | 기존 자동화 단위 테스트 12건 | `node --test tests/core-security-and-trade.test.mjs` | 12/12 통과 | **12/12 통과** (130ms) | **[로컬 실행]** |
| 2 | **사례 1**: 과거 날짜 매수 추가 (`POST` 현재 방식) | 1일 매수 10주×100원 → 2일 매도 4주 → 1일 매수 10주×300원 추가 | 16주, 원금 3,200원, 평단 200원 | 현재 `POST`(`computeNextHoldingState`): **16주, 원금 3,600원, 평단 225원** (원금 +400원 오차) / 시간순 재생: 16주, 3,200원, 200원 | **[로컬 실행]** 재현됨 |
| 3 | **사례 2**: 초기 보유분 일부 매도 후 삭제 (`DELETE`) | 기초 10주·1,000원 → 4주 매도(현재 6주·600원) → 해당 매도 삭제 | 10주, 원금 1,000원, 평단 100원 | `recomputeHoldingWithBaseline`: **6주, 원금 600원, 평단 100원** (4주·400원 복원 실패) | **[로컬 실행]** 재현됨 |
| 4 | **사례 3 (제안 변경의 회귀 위험)**: 초기 보유분 일부 매도 후 익일 1주 매수 (`POST`에 추정 함수 확대 시) | 기초 10주·1,000원 → 2일 4주 매도(현재 6주·600원) → 3일 1주·100원 매수 | 7주, 원금 700원, 평단 100원 | 현재 `POST`: **7주, 700원, 100원(정상)** / 추정 함수(`recomputeHoldingWithBaseline`) 적용 시: **3주, 원금 300원, 평단 100원** | **[로컬 실행]** 회귀 재현됨 |
| 5 | **사례 4**: 초기 보유분 전량 매도 후 삭제 (`DELETE`) | 기초 10주·1,000원 → 10주 전량 매도(`currentHolding = null`) → 해당 매도 삭제 | 10주, 원금 1,000원, 평단 100원 | `recomputeHoldingWithBaseline`: **0주 (`exists: false`)** (초기 보유분 영구 소실) | **[로컬 실행]** 재현됨 |
| 6 | **사례 5**: 초기 보유분 매도→재매수 후 신규 매수 (추정 함수 확대 시) | 기초 10주·1,000원 → 4주 매도 → 4주×200원 매수(현재 10주·1,400원) → 1주×100원 매수 | 11주, 원금 1,500원, 평단 136원 | 추정 함수 적용 시: `beforeReplay`=4주·800원 → `baseline`=6주·600원 오추정 → **7주, 원금 1,100원, 평단 157원** | **[로컬 실행]** 회귀 재현됨 |
| 7 | `PUT /api/admin-users` 본인 수정 시 세션 유지 | 본인 닉네임/이메일/비번 수정 | HMAC 서명 쿠키 재발급 | `btoa(...)` 구형 Base64 쿠키 발급 → 다음 요청 `verifySession`에서 `401` 거부 | **[코드상 확인]** ([admin-users.js](file:///d:/my-web/functions/api/admin-users.js#L374-L385)) |
| 8 | `sync-prices`/`sync-dividends` 예외 시 HTTP 상태 | 내부 예외 발생 | HTTP `500` 반환 | **HTTP `200`** + `{success: false}` 반환 (`curl -fsS` 통과) | **[코드상 확인]** ([sync-prices.js](file:///d:/my-web/functions/api/sync-prices.js#L60), [sync-dividends.js](file:///d:/my-web/functions/api/sync-dividends.js#L63)) |
| 9 | 운영 D1 기초잔고 현황 및 실서비스 로그인·배치 | 원격 D1 / Cloudflare Pages | 정상 정합성 | - | **[미실행]** |

### 사례 3 (7주 → 3주 회귀 오류) 중간값 추적

> **주의**: 이 오류는 현재 운영 `POST`에서 발생 중인 장애가 아니라, **기초잔고 확정 없이 `POST`를 `recomputeHoldingWithBaseline()`으로 성급하게 전환할 때 발생하는 회귀 위험**입니다.

1. **입력 상태**:
   - 실제 초기 보유분(DB에 별도 저장 없음): `10주 / 1,000원`
   - `trade_logs` 기존 기록(`logsBefore`): `[{ trade_id: 10, trade_date: '2027-01-02', trade_type: '매도', quantity: 4, settle_amount: 480 }]`
   - `holdings` 현재 행(`currentHolding`): `{ quantity: 6, total_buy_amount: 600, avg_buy_price: 100 }`
   - 신규 매수(`POST`): `{ trade_id: MAX_SAFE_INTEGER, trade_date: '2027-01-03', trade_type: '매수', quantity: 1, settle_amount: 100 }`
2. **중간 계산 1 — `beforeReplay = replayHoldingFromLogs(logsBefore, { strict: false })`**:
   - 시작값 `qty = 0, totalBuy = 0`에서 `2027-01-02 매도 4주`를 적용 → `qty = Math.max(0, 0 - 4) = 0`, `totalBuy = 0`
   - 결과: `beforeQty = 0, beforeBuy = 0`
3. **중간 계산 2 — 기초잔고 역추정**:
   - `diffQty = curQty(6) - beforeQty(0) = 6`
   - `diffBuy = curBuy(600) - beforeBuy(0) = 600`
   - 오추정된 `baseline = { quantity: 6, total_buy_amount: 600 }` (실제 10주·1,000원이 아닌 매도 후 잔고 6주를 기초잔고로 착각)
4. **중간 계산 3 — `replayHoldingFromLogs(logsAfter, { baseline: {6, 600}, strict: true })`**:
   - 시작값: `qty = 6, totalBuy = 600`
   - `2027-01-02 매도 4주` 재적용 → `costBasis = 100 × 4 = 400` → **`qty = 2, totalBuy = 200`** (이미 반영된 매도 4주 이중 차감!)
   - `2027-01-03 매수 1주(100원)` 적용 → **`qty = 3, totalBuy = 300, avg_buy_price = 100`**
5. **결론**: 기대 결과 `7주 / 700원` 대신 **`3주 / 300원`**이 저장됩니다. 따라서 **원장 완전성이 입증된 종목**(매수 합계 ≥ 누적 매도이며 기초잔고 0이 증명된 경우) 또는 **`holding_baselines`가 확정된 종목** 외에는 `POST`를 시간순 재생으로 전환해서는 안 됩니다. (단순히 `현재 수량 == 재생 수량`인 것만으로는 과거 원금 유실 여부를 보장하지 못하므로 전환 근거로 삼지 않습니다.)

---

## 3. 단계별 실행 계획 (1단계 ~ 6단계)

### 계정 상태별 기대 응답 매트릭스 (1단계 공용 인증 기준)

| 계정 상태 | `auth.js` (`resolveCurrentUser`) | `accounts.js` (현재) | `admin-users.js` (현재) | `import.js` (현재) | **1단계 통일 후 기대 응답** |
|---|---|---|---|---|---|
| 정상 (`ACTIVE`, `email_verified=1`, `is_locked=0`) | `200 OK` (`ok: true`) | 허용 | 허용 (소유권/ADMIN 분기 유지) | 허용 | **`200 OK`** (기존 소유권·ADMIN·본인 제한 유지) |
| 세션 없음/만료/서명 변조 | `401` | `401` | `401` | `401` | **`401 Unauthorized`** |
| `SESSION_SECRET` 누락·공백 | 현재 기본값 폴백(오류) | 기본값 폴백 | 기본값 폴백 | 기본값 폴백 | **`500 Internal Server Error`** (`AUTH_CONFIG_ERROR`, 401과 구분) |
| 정지 (`status='BLOCKED'`) | `403` | `403` | `403` | `403` | **`403 Forbidden`** |
| 잠금 (`status='LOCKED'` 또는 `is_locked=1`) | `403` | **누락(통과)** | **누락(통과)** | **누락(통과)** | **`403 Forbidden`** |
| 이메일 미인증 (`status='PENDING'` 또는 `email_verified=0`) | `403` | **누락(통과)** | **누락(통과)** | `403` | **`403 Forbidden`** |
| NPC (`role='NPC'`) | `403` | `403` | `403` | `403` | **`403 Forbidden`** |
| DB에 없는 사용자 | `401` | `401` | `401` | `401` | **`401 Unauthorized`** |

> **설계 보강**: `functions/_utils/auth.js`의 `resolveCurrentUser()` `SELECT` 목록에 `email` 컬럼을 추가하면, [import.js](file:///d:/my-web/functions/api/anon-portfolio/import.js#L224)도 별도 `users` 쿼리 없이 `requireAuthenticatedUser(context)`를 재사용할 수 있습니다.

---

### 단계별 상세 계획표

#### 1단계 — 인증·세션 및 배치 독립 개선 (DB 변경 없음)
- **대상 파일**:
  - [functions/_utils/auth.js](file:///d:/my-web/functions/_utils/auth.js)
  - [functions/api/auth.js](file:///d:/my-web/functions/api/auth.js), [functions/port/_middleware.js](file:///d:/my-web/functions/port/_middleware.js)
  - [functions/api/admin-users.js](file:///d:/my-web/functions/api/admin-users.js), [functions/api/accounts.js](file:///d:/my-web/functions/api/accounts.js), [functions/api/anon-portfolio/import.js](file:///d:/my-web/functions/api/anon-portfolio/import.js)
  - [functions/api/sync-prices.js](file:///d:/my-web/functions/api/sync-prices.js), [functions/api/sync-dividends.js](file:///d:/my-web/functions/api/sync-dividends.js), [.github/workflows/sync-prices.yml](file:///d:/my-web/.github/workflows/sync-prices.yml)
- **선행 조건**: 없음 (Cloudflare Pages 시크릿 등록 확인 완료. 로컬 개발자는 `.dev.vars`에 `SESSION_SECRET` 설정)
- **DB 변경 여부**: 없음
- **세부 작업**:
  1. `auth.js`: `getSessionSecret(env)`가 `env?.SESSION_SECRET`만 읽도록 제한(`AUTH_SECRET`, `CRON_SECRET`, `JWT_SECRET`, `DEV_FALLBACK_SECRET` 제거). 누락·공백 시 `createSignedSessionToken`은 `SessionConfigError`(500) throw, `verifySession`은 `{ valid: false, status: 500, code: 'AUTH_CONFIG_ERROR', error: ... }` 반환. `GET /api/auth`와 `_middleware.js`에서 `status === 500`을 `401`/`loggedIn:false`로 덮지 않고 `500` 그대로 반환.
  2. `admin-users.js`: L374~385의 구형 Base64 쿠키 발급을 `createSignedSessionToken` + `buildAuthCookieHeader`로 교체. **타인 수정(`user_id !== actor.user.user_id`) 시 `Set-Cookie`를 보내지 않음**을 유지·검증.
  3. `accounts.js`·`admin-users.js`·`import.js`: 중복 `resolveCurrentUser`/사용자 조회를 제거하고 `auth.js`의 `requireAuthenticatedUser(context)`로 통일 (`accounts.js`의 소유권 검사, `admin-users.js`의 `isAdmin`/본인 수정 제한 100% 보존).
  4. 배치 개선: `sync-prices.js` L60, `sync-dividends.js` L63의 `catch` 응답 상태를 `200` → `500`으로 수정. `sync-prices.yml`에서 `|| true` 제거, `sync-dividends`를 독립 Job으로 분리(`sync-prices` → `snapshot-daily`는 `assets.current_price`·`price_cache` 의존성 때문에 `sync-daily` Job 내 순차 유지), 각 단계에서 `jq -e '.success == true'`로 본문 실패까지 검사.
- **완료 기준**:
  - `SESSION_SECRET` 누락·공백 시 발급/검증 모두 `500` 반환, `CRON_SECRET`만 있을 때도 세션 검증 실패
  - 일반 회원·관리자 본인 수정 후 재발급 쿠키로 다음 인증 API 호출 성공, 관리자가 타인 수정 시 관리자 세션 쿠키 미변경
  - 잠금(`LOCKED`/`is_locked=1`)·정지(`BLOCKED`)·미인증(`PENDING`/`email_verified=0`)·NPC 계정이 `accounts`·`admin-users`·`import`에서 `403` 차단
  - `sync-prices`/`sync-dividends` 예외 시 HTTP `500` 반환 및 워크플로 YAML 문법/본문 검증 통과
- **실패 시 복구 방법**: 코드 변경 커밋 `git revert` 및 재배포 (DB 변경 없음).

---

#### 2단계 — 회귀 테스트 체계 구축 및 읽기 전용 D1 진단 설계 (DB 변경 없음)
- **대상 파일**:
  - [tests/core-security-and-trade.test.mjs](file:///d:/my-web/tests/core-security-and-trade.test.mjs) (및 로컬 SQLite/D1 API 통합 테스트 파일 신설 검토)
  - `sql/diagnose_holding_baselines.sql` (읽기 전용 진단 쿼리 파일, 실제 실행은 승인 후)
- **선행 조건**: 1단계 완료
- **DB 변경 여부**: 없음 (읽기 전용 진단 쿼리 설계)
- **세부 작업**:
  1. **순수 함수 단위 테스트**와 **실제 API 핸들러 + 로컬 SQLite(in-memory/miniflare) DB 결과 테스트**를 분리 작성.
  2. 필수 테스트 케이스:
     - 사례 1(과거 날짜 매수 추가), 사례 2(초기 보유분 일부 매도 삭제), 사례 3(초기 보유분 매도 후 익일 매수 회귀 차단), 사례 4(초기 보유분 전량 매도 삭제)
     - 최초 매수 이전 날짜 매도 차단, 같은 날짜 거래 순서(보조 정렬 키), USD 소수점 수량·원금·평단 반올림
     - 수수료·세금·예수금(`cash_balance`) 등록/수정/삭제 복원 정확성
     - `PUT`으로 계좌 또는 종목 변경 시 이전·신규 양쪽 원장 검증 및 예수금 이동 정확성
     - 1단계 인증/세션 회귀 케이스 전체
  3. 아래 **4절의 D1 사전 진단 쿼리**로 운영 DB 상태를 읽기 전용으로 진단하고 4개 분류표 작성 (원격 D1 실행은 사용자 승인 후 수행).
- **완료 기준**: 순수 함수 테스트 + 로컬 DB API 테스트 분리 통과, 운영 D1 진단 결과표(4분류) 확정.
- **실패 시 복구 방법**: 테스트·진단 쿼리만 포함되므로 운영 영향 없음.

---

#### 3단계 — 기초잔고(`holding_baselines`) 보존 구조 및 마이그레이션 (DB 변경 — 승인 필요)
- **대상 파일**:
  - `sql/migrate_holding_baselines.sql` (신규 마이그레이션)
  - [functions/api/accounts.js](file:///d:/my-web/functions/api/accounts.js) (`DELETE` 연쇄 삭제에 `holding_baselines` 추가)
  - [functions/api/admin-users.js](file:///d:/my-web/functions/api/admin-users.js) (`DELETE` 연쇄 삭제에 `holding_baselines` 추가)
  - [docs/knowledge/db-schema.md](file:///d:/my-web/docs/knowledge/db-schema.md)
- **선행 조건**: 2단계 진단 완료 및 사용자 DB 마이그레이션 승인 + 원격 D1 백업·복원 검증 완료
- **DB 변경 여부**: **있음 (`holding_baselines` 테이블 신설 + 백필)**
- **세부 설계**:
  ```sql
  CREATE TABLE IF NOT EXISTS holding_baselines (
      account_id TEXT NOT NULL,
      ticker TEXT NOT NULL,
      baseline_status TEXT NOT NULL CHECK (baseline_status IN ('CONFIRMED_ZERO', 'CONFIRMED_SEED', 'UNVERIFIED')),
      initial_quantity REAL NOT NULL DEFAULT 0,
      initial_total_buy_amount REAL NOT NULL DEFAULT 0,
      baseline_date TEXT NOT NULL,        -- YYYY-MM-DD (해당일 장 시작 전 = 00:00:00 KST 직전 개시잔고)
      evidence_source TEXT NOT NULL,      -- 예: 'LEDGER_COMPLETE', 'USER_STATEMENT_2026-12', 'MIGRATION_HOLD'
      evidence_note TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (account_id, ticker)
  );
  ```
  - **기준 시점 및 경계 규칙**:
    - `baseline_date`는 **해당일 장 시작 전(개시 잔고)**을 의미합니다. 따라서 `trade_date = baseline_date`인 거래는 기초잔고 **이후**에 적용됩니다.
    - `trade_date < baseline_date`인 과거 거래가 입력되려 하면 `400`으로 차단(또는 관리자 기준일 재확정 절차로 안내)하여 기초잔고 이전 구간 왜곡을 방지합니다.
  - **미확정 vs 기초잔고 0 구분**:
    - `CONFIRMED_ZERO`: 원장 완전성 입증 또는 신규 생성 종목 (`initial_quantity = 0, initial_total_buy_amount = 0`).
    - `CONFIRMED_SEED`: 별도 증빙으로 초기 수량·원금이 확정된 종목.
    - `UNVERIFIED`: 복원 근거 부족/불일치 종목 — **복원 불가능한 원금을 임의로 채우지 않으며**, 4단계 시간순 전환 대상에서 보류(기존 안전 경로 유지 또는 수정 시 경고).
  - **전량 매도·삭제 연동**:
    - 전량 매도 시 `holdings` 행이 삭제되어도 `holding_baselines` 행은 영구 유지(매도 삭제 시 완벽 복원).
    - 계좌 삭제(`accounts.js`)·회원 삭제(`admin-users.js`) 시 `DELETE FROM holding_baselines WHERE account_id ...`를 동일 `db.batch()`에 포함.
  - **운영 적용·검증 절차**:
    1. 적용 직전 원격 D1 백업 생성 및 로컬 임시 DB에 복원 테스트로 백업 유효성 검증.
    2. 진단 시점과 마이그레이션 시점 사이에 추가된 `trade_logs`(기준 시각 이후 `trade_id > max_diagnosed_trade_id`)가 있는지 확인하여 백필 대상 재검증.
    3. `INSERT ... ON CONFLICT(account_id, ticker) DO NOTHING` 기반의 **재실행 가능한(멱등) 백필 SQL** 적용.
    4. 전후 비교: 계좌별 `cash_balance`·`trade_logs` 건수, 종목별 `quantity`·`total_buy_amount`·`avg_buy_price`를 전후 비교해 승인된 정정 외 차이가 1건이라도 있으면 즉시 중단.
- **완료 기준**: `holding_baselines` 생성 및 멱등 백필 완료, 전후 비교 0건 오차 확인, 삭제 연쇄 동작 검증.
- **실패 시 복구 방법**: `holding_baselines`는 신규 독립 테이블이므로 코드 미전환 상태에서는 `DROP TABLE holding_baselines` 또는 사전 백업본으로 무손실 원복 가능.

---

#### 4단계 — 거래 계산 엔진 통합 및 비회원 이관 통합 (DB 변경 없음)
- **대상 파일**:
  - [functions/_utils/trade-engine.js](file:///d:/my-web/functions/_utils/trade-engine.js)
  - [functions/api/trade.js](file:///d:/my-web/functions/api/trade.js)
  - [functions/api/anon-portfolio/import.js](file:///d:/my-web/functions/api/anon-portfolio/import.js)
- **선행 조건**: 3단계 완료 (`holding_baselines` 확정)
- **DB 변경 여부**: 없음
- **세부 작업**:
  1. **확정 범위 전환 정책**:
     - `(account_id, ticker)`의 `holding_baselines.baseline_status`가 `CONFIRMED_ZERO` 또는 `CONFIRMED_SEED`이거나, `holdings`·`trade_logs` 모두 비어 있는 완전 신규 종목인 경우에만 `POST`/`PUT`/`DELETE` 모두 `replayHoldingFromLogs(logsAfter, { isUsd, baseline, strict: true })`로 통합 실행.
     - `UNVERIFIED` 종목은 임의 추정을 차단하고, 운영자/사용자 기초잔고 확정 전까지 안전 보류 정책 적용.
  2. **보조 정렬 키 및 검증**:
     - 정렬 키: `(trade_date ASC, trade_id ASC)`. 신규 `POST` 가상 로그는 `trade_id: Number.MAX_SAFE_INTEGER`를 부여해 실제 `AUTOINCREMENT`로 부여될 ID와 동일한 "당일 기존 거래 이후" 순서를 보장.
     - 매도 시점마다 `strict: true`로 누적 보유량 대비 초과 매도 검증.
     - `PUT`으로 계좌 또는 종목이 변경되면 이전 `(oldAccount, oldTicker)`와 신규 `(newAccount, newTicker)` 양쪽 원장을 모두 검증한 뒤 단일 `db.batch()`로 반영.
  3. **`import.js` 통합 전 비교 검증**:
     - 회원 거래(`trade-engine.js`)와 비회원 이관(`import.js`)에 동일 입력(KRW/USD 매수·매도·배당·수수료·초과매도)을 넣어 잔고·예수금·반올림 차이를 먼저 테스트로 기록.
     - `import.js`의 중복 함수를 제거하고 `trade-engine.js`의 `calculateDeltaCash`·`replayHoldingFromLogs`를 호출하도록 통합.
     - 실패 시 `db.batch()` 전체 롤백으로 부분 반영 0건 보장.
  4. **오류 응답 보안 정리**: `trade.js`의 `catch (err)`에서 `err.message`를 클라이언트에 직접 노출하지 않고 `console.error`로 기록 후 안전한 사용자 메시지 반환. `PUT`/`DELETE`의 방어 규칙(`BASE_FIXED_TRADE_ID` 등) 일관화.
- **완료 기준**: 2단계 전체 회귀 테스트(사례 1~5 포함) 100% 통과, `import.js` ↔ `trade.js` 계산 일치 확인, 오류 시 부분 반영 0건.
- **실패 시 복구 방법**: 코드 커밋 `git revert` (`holding_baselines` 데이터는 그대로 보존).

---

#### 5단계 — 중복 요청 멱등성 및 동시 거래 낙관적 제어 (DB 변경 — 승인 필요)
- **대상 파일**:
  - `sql/migrate_trade_concurrency.sql` (신규 마이그레이션)
  - [functions/api/trade.js](file:///d:/my-web/functions/api/trade.js)
  - [functions/api/accounts.js](file:///d:/my-web/functions/api/accounts.js), [functions/api/admin-users.js](file:///d:/my-web/functions/api/admin-users.js) (계좌/회원 삭제 시 락 행 정리)
  - [port/js/app.js](file:///d:/my-web/port/js/app.js), [port/portfolio.html](file:///d:/my-web/port/portfolio.html) (`?v=` 캐시 버스팅)
- **선행 조건**: 4단계 완료 및 사용자 DB 마이그레이션 승인 + 원격 D1 백업
- **DB 변경 여부**: **있음 (`accounts.ledger_version` 컬럼 추가, `trade_idempotency_keys`, `trade_ledger_locks` 테이블 신설)**
- **세부 설계 (D1 `db.batch()` 원자성 보장 프로토콜)**:
  1. **중복 요청 멱등성 (`trade_idempotency_keys`)**:
     - 스키마: `(user_id, request_id)` PK, `request_hash`(메서드+정규화 페이로드 SHA-256), `response_json`, `status_code`, `created_at`, `expires_at`(기본 24시간 TTL).
     - 프론트엔드([app.js](file:///d:/my-web/port/js/app.js#L1437-L1480)): `isSubmittingTrade` 메모리 락 추가 + 모달 오픈/저장 의도별 `client_request_id = crypto.randomUUID()` 생성(네트워크 오류 재시도 시 동일 ID 유지, 입력값 수정 또는 모달 재오픈 시 신규 ID 발급).
     - 서버 처리:
       - 요청 수신 시 `(user_id, request_id)` 선조회:
         - 존재 + `request_hash` 일치 → 저장된 `response_json`을 그대로 반환(`200`, 응답 유실 재시도 안전 복구).
         - 존재 + `request_hash` 불일치 → **`409 Conflict`** 반환.
       - 미존재 시 `db.batch()` 첫 구문에 `INSERT INTO trade_idempotency_keys ...` 포함. 동시 동일 요청 경합 시 PK 충돌로 후속 배치 전체 롤백 → 재조회하여 동일 해시면 `200` 재응답, 다른 해시면 `409`.
     - 보관/정리 정책: 24시간 경과 키는 거래 처리 시 경량 삭제(`DELETE FROM trade_idempotency_keys WHERE expires_at < ? LIMIT 50`) 또는 일일 배치에서 정리.
  2. **동시 거래 충돌 방지 (`accounts.ledger_version` + `trade_ledger_locks` 1행 유지 방식)**:
     - **왜 조건부 `UPDATE`만 쓰지 않는가**: Cloudflare D1 `db.batch()`에서 `UPDATE accounts ... WHERE ledger_version = ?`가 0건을 갱신해도 SQLite 에러가 나지 않아 후속 `INSERT`/`UPDATE`가 그대로 커밋됩니다.
     - **원자적 롤백 + 무한 증가 방지 프로토콜** (`expectedVersion` 읽기 후 `nextVersion = expectedVersion + 1`):
       1. `INSERT INTO trade_ledger_locks (account_id, version, updated_at) VALUES (?, ?, ?)` (`PRIMARY KEY (account_id, version)` — 동시 요청 2건이 같은 `expectedVersion`을 읽으면 나중 요청이 PK 충돌로 **배치 전체 즉시 롤백** → `409 Conflict` 반환)
       2. `DELETE FROM trade_ledger_locks WHERE account_id = ? AND version < ?` (동일 트랜잭션 내에서 이전 버전 락 행 즉시 삭제 → **계좌당 최대 1행 유지, 무한 증가 방지**)
       3. `UPDATE accounts SET ledger_version = ?, cash_balance = ... WHERE account_id = ? AND ledger_version = ?` (`accounts.ledger_version` 실제 증가)
       4. `holdings` 갱신 + `trade_logs` 기록
     - **계좌 간 이동(`PUT`)**: `[oldAccountId, newAccountId]`를 문자열 오름차순으로 정렬한 뒤 두 계좌 모두에 대해 1~3단계를 단일 `db.batch()`에 포함(교차 갱신 경합 및 부분 반영 방지).
     - **계좌 삭제 시**: `accounts` 삭제와 함께 `DELETE FROM trade_ledger_locks WHERE account_id = ?` 수행.
- **완료 기준**: 로컬 DB 통합 테스트에서 (a) 동시 서로 다른 거래 2건 중 1건 성공·1건 `409` 및 부분 반영 0건, (b) 동일 `request_id`+동일 내용 재전송 시 중복 저장 없이 `200` 반환, (c) 동일 `request_id`+다른 내용 시 `409` 반환, (d) 계좌 간 이동 중 한쪽 버전 충돌 시 양쪽 롤백 검증.
- **실패 시 복구 방법**: `trade.js`/`app.js` 코드 `git revert` (추가된 `ledger_version` 컬럼과 보조 테이블은 기존 쿼리에 무해).

---

#### 6단계 — 통합 검증 및 배포 판단 (DB 변경 없음)
- **대상 범위**: 전체 단위·로컬 DB 통합 테스트 + 실브라우저 흐름 점검
- **세부 점검 항목**:
  1. 1~5단계 전체 자동화 회귀 테스트 실행.
  2. 실브라우저 흐름 검증: 비회원 로컬 포트폴리오 작성 → 로그인 → 이관 확인 모달 → 회원 포트폴리오 진입.
  3. 예외 흐름 검증: 이관 취소 / 이관 실패(네트워크·차단) / 이관 재시도 시 `localStorage` 원본 보존 여부 및 `anon_import_batches` 중복 생성 여부 확인.
  4. 배포 후 운영 관측 검증: 로그인·세션 유지·본인 정보 수정 후 세션 유지·GitHub Actions 배치(`sync-daily`, `sync-dividends`) 성공 여부 확인.
- **완료 기준**: 전 항목 통과 및 치명/높음 결함 0건 시 운영 배포 승인.

---

## 4. D1 사전 진단 쿼리 초안 및 미확정 데이터 처리 기준

### 4-1. 읽기 전용 D1 사전 진단 쿼리 초안

`holdings`에만 있는 종목(원장 0건), `trade_logs`에만 있는 종목(전량 매도 완료), 양쪽 모두 있는 종목을 **합집합(`UNION`)**으로 빠짐없이 추출하고, 시간순 누적 수량 최저점(`min_running_qty`)을 계산해 **과거 초기 보유분 매도 이력 여부**를 탐지합니다.

```sql
-- [진단 쿼리 1] holdings ∪ trade_logs 전체 (account_id, ticker) 대상 기초잔고 사전 진단 (읽기 전용)
WITH all_pairs AS (
    SELECT account_id, ticker FROM holdings
    UNION
    SELECT DISTINCT account_id, ticker
    FROM trade_logs
    WHERE trade_type IN ('매수', '매도')
      AND ticker NOT IN ('CASH', 'INTEREST')
),
ordered_logs AS (
    SELECT
        account_id,
        ticker,
        trade_id,
        trade_date,
        trade_type,
        quantity,
        settle_amount,
        SUM(CASE WHEN trade_type = '매수' THEN quantity ELSE -quantity END)
            OVER (PARTITION BY account_id, ticker ORDER BY trade_date ASC, trade_id ASC) AS running_qty
    FROM trade_logs
    WHERE trade_type IN ('매수', '매도')
      AND ticker NOT IN ('CASH', 'INTEREST')
),
log_summary AS (
    SELECT
        account_id,
        ticker,
        COUNT(*) AS log_count,
        SUM(CASE WHEN trade_type = '매수' THEN quantity ELSE 0 END) AS total_buy_qty,
        SUM(CASE WHEN trade_type = '매도' THEN quantity ELSE 0 END) AS total_sell_qty,
        MIN(running_qty) AS min_running_qty,
        MIN(trade_date) AS first_trade_date,
        MAX(trade_date) AS last_trade_date
    FROM ordered_logs
    GROUP BY account_id, ticker
)
SELECT
    p.account_id,
    COALESCE(a.user_id, 'antmaster84') AS owner_user_id,
    a.account_type,
    p.ticker,
    COALESCE(h.quantity, 0) AS cur_holding_qty,
    COALESCE(h.total_buy_amount, 0) AS cur_holding_buy_amt,
    COALESCE(h.avg_buy_price, 0) AS cur_holding_avg,
    COALESCE(ls.log_count, 0) AS log_count,
    COALESCE(ls.total_buy_qty, 0) AS log_buy_qty,
    COALESCE(ls.total_sell_qty, 0) AS log_sell_qty,
    ROUND(COALESCE(ls.total_buy_qty, 0) - COALESCE(ls.total_sell_qty, 0), 6) AS net_log_qty,
    COALESCE(ls.min_running_qty, 0) AS min_running_qty,
    ls.first_trade_date,
    ls.last_trade_date
FROM all_pairs p
LEFT JOIN accounts a ON p.account_id = a.account_id
LEFT JOIN holdings h ON p.account_id = h.account_id AND p.ticker = h.ticker
LEFT JOIN log_summary ls ON p.account_id = ls.account_id AND p.ticker = ls.ticker
ORDER BY owner_user_id, p.account_id, p.ticker;
```

> **보조 진단(원금 정합성 교차 검증)**: 위 SQL은 수량(`min_running_qty`, `net_log_qty`)을 빠르게 1차 판별하며, **수량 차이가 0이더라도 과거 원금이 유실되었을 수 있으므로** 2단계에서 `trade_logs` 전체 행을 내려받아 로컬 `replayHoldingFromLogs(logs, { baseline: null, strict: true })`로 산출한 `(replayed_qty, replayed_total_buy_amount)`와 `holdings.(quantity, total_buy_amount)`를 **수량·원금 양쪽 모두** 교차 비교합니다.

### 4-2. 4개 분류 판정 기준 및 보류 정책

| 분류 코드 | 판정 근거 | `holding_baselines` 처리 | 4단계 시간순 전환 가능 여부 |
|---|---|---|---|
| **① 원장 완전성 확인** (`LEDGER_COMPLETE`) | `min_running_qty >= 0` 이고, `replay(logs, baseline=0)`의 **수량 및 매입원금**이 `holdings`와 허용오차(수량 `1e-6`, KRW `±1원`/USD `±0.01`) 내 일치하며, 전량 매도 종목도 `min_running_qty >= 0` 및 최종 `qty = 0` | `baseline_status = 'CONFIRMED_ZERO'` (`0주 / 0원`) | ✅ **전환 가능** |
| **② 별도 자료로 기초잔고 확인** (`SEED_VERIFIED`) | `holdings`에 초기 시드 잔고가 존재(`log_count = 0` 또는 `min_running_qty < 0` 또는 `cur_qty > net_log_qty`)하고, 사용자 증권사 잔고 내역/과거 백업 SQL로 초기 수량·원금·기준일이 검증됨 | `baseline_status = 'CONFIRMED_SEED'` (검증된 수량·원금·기준일·근거 기록) | ✅ **전환 가능** |
| **③ 복원 근거 부족** (`INSUFFICIENT_EVIDENCE`) | `min_running_qty < 0`(초기 보유분 매도 발생) 또는 전량 매도 후 원장 불완전 상태이나, 초기 원금을 확인할 별도 증빙이 없음 | `baseline_status = 'UNVERIFIED'` (**원금 임의 추정·채우기 금지**) | ⏸️ **전환 보류** (사용자 확인 후 확정 시 전환) |
| **④ 불일치** (`MISMATCH`) | `min_running_qty >= 0`인데도 `replay(logs)`와 `holdings`의 수량 또는 매입원금이 허용오차를 초과함 (과거 수동 수정·버그 누적 등) | `baseline_status = 'UNVERIFIED'` (원인 분석·사용자 정정 승인 대기) | ⏸️ **전환 보류** (원인 해소 전 자동 덮어쓰기 금지) |

### 4-3. 진단 결과표 양식 (2단계 실행 시 채울 템플릿)

| 소유자 | 계좌 ID | 종목 | 현재 잔고 (수량/원금) | 원장 재생 (수량/원금) | `min_running_qty` | 분류 (①~④) | 기초잔고 후보 (수량/원금/기준일) | 증빙 근거 / 조치 |
|---|---|---|---|---|---:|---|---|---|
| *(예시)* | `MIRAE_01` | `005930` | - | - | - | - | - | *(2단계 진단 실행 후 기입)* |

---

## 5. 단일 권장 실행안 (독립 가능 작업 vs 운영 승인 후 작업)

### A. 지금 바로 독립적으로 진행 가능한 작업 (운영 DB 변경 없음)
1. **1단계 전체**: `auth.js` `SESSION_SECRET` 단일화 및 `500`/`401` 분리, `admin-users.js` 본인 수정 서명 쿠키 통일, `accounts.js`·`admin-users.js`·`import.js` 공용 인증 일원화, `sync-prices.js`·`sync-dividends.js` HTTP `500` 에러 반환 수정 및 `sync-prices.yml` 배당 Job 분리·응답 본문 검증.
2. **2단계 테스트 구축**: `trade-engine.js` 순수 함수 회귀 테스트(사례 1~5 포함) 및 로컬 SQLite 기반 API 통합 테스트 구축, 읽기 전용 D1 진단 쿼리 파일 준비.

### B. 사용자 승인·백업 후 순차 진행할 작업 (운영 DB 접근·변경 포함)
3. **2단계 원격 D1 읽기 전용 진단 실행**: 승인 후 운영 D1에 진단 쿼리 실행 → 4-3 결과표 작성 및 ①~④ 분류 확정.
4. **3단계 `holding_baselines` 마이그레이션**: 원격 D1 백업·복원 검증 → 멱등 백필 실행 → 전후 수치 비교 검증(오차 0건 확인).
5. **4단계 거래 계산 및 `import.js` 통합**: 확정된(`CONFIRMED_ZERO`/`CONFIRMED_SEED`) 범위에 한해 `POST`/`PUT`/`DELETE` 시간순 재생 통합 및 `import.js` 엔진 통일.
6. **5단계 멱등성·동시성 제어 도입**: `accounts.ledger_version` + `trade_ledger_locks`(1행 유지) + `trade_idempotency_keys` 마이그레이션 및 프론트엔드 `client_request_id` 반영.
7. **6단계 통합 검증 및 배포**: 전체 회귀 테스트, 실브라우저 로그인·이관 예외 흐름 점검, 배포 후 운영 로그인·배치 동작 확인.

> **권장 착수 순서**: 본 계획서 승인 시 **A(1단계 + 2단계 테스트·진단 쿼리 준비)**부터 먼저 구현·검증한 뒤, B(원격 D1 진단 및 3~6단계)를 단계별 승인 하에 순차 진행합니다.
