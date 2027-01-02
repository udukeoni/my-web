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
