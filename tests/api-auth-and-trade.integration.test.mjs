// tests/api-auth-and-trade.integration.test.mjs
// 로컬 인메모리 SQLite(node:sqlite) D1 어댑터를 사용한 실제 API 핸들러 통합 회귀 테스트
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import { createSignedSessionToken, verifySession, AUTH_CONFIG_ERROR_CODE } from '../functions/_utils/auth.js';
import { onRequestGet as authGet } from '../functions/api/auth.js';
import { onRequest as portMiddleware } from '../functions/port/_middleware.js';
import { onRequestGet as accountsGet, onRequestDelete as accountsDelete } from '../functions/api/accounts.js';
import { onRequestGet as adminUsersGet, onRequestPut as adminUsersPut } from '../functions/api/admin-users.js';
import { onRequestPost as anonImportPost } from '../functions/api/anon-portfolio/import.js';
import { onRequestPost as syncPricesPost } from '../functions/api/sync-prices.js';
import { onRequestPost as syncDividendsPost } from '../functions/api/sync-dividends.js';
import {
    onRequestPost as tradePost,
    onRequestPut as tradePut,
    onRequestDelete as tradeDelete
} from '../functions/api/trade.js';

const TEST_SECRET = 'integration-test-session-secret-2027-01-02';

function createLocalD1() {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(`
        CREATE TABLE users (
            user_no INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL DEFAULT 'hash',
            nickname TEXT NOT NULL,
            email TEXT,
            email_verified INTEGER DEFAULT 1,
            role TEXT DEFAULT 'USER',
            status TEXT DEFAULT 'ACTIVE',
            failed_attempts INTEGER DEFAULT 0,
            is_locked INTEGER DEFAULT 0,
            locked_at TEXT,
            must_change_password INTEGER DEFAULT 0,
            created_at TEXT DEFAULT '2027-01-01 00:00:00'
        );
        CREATE TABLE accounts (
            account_id TEXT PRIMARY KEY,
            account_name TEXT NOT NULL,
            broker TEXT NOT NULL DEFAULT '증권사',
            account_type TEXT NOT NULL DEFAULT '일반계좌',
            strategy TEXT DEFAULT '밴드 리밸런싱',
            cash_balance REAL DEFAULT 0,
            user_id TEXT DEFAULT 'antmaster84',
            ledger_version INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE trade_idempotency_keys (
            user_id TEXT NOT NULL,
            request_id TEXT NOT NULL,
            request_hash TEXT NOT NULL,
            response_json TEXT NOT NULL,
            status_code INTEGER NOT NULL DEFAULT 200,
            created_at TEXT NOT NULL,
            expires_at TEXT NOT NULL,
            PRIMARY KEY (user_id, request_id)
        );
        CREATE TABLE trade_ledger_locks (
            account_id TEXT NOT NULL,
            version INTEGER NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (account_id, version)
        );
        CREATE TABLE assets (
            ticker TEXT PRIMARY KEY,
            asset_name TEXT NOT NULL,
            sector TEXT DEFAULT '기타',
            current_price REAL DEFAULT 0,
            daily_change_rate REAL DEFAULT 0
        );
        CREATE TABLE holdings (
            holding_id INTEGER PRIMARY KEY AUTOINCREMENT,
            account_id TEXT NOT NULL,
            ticker TEXT NOT NULL,
            quantity REAL NOT NULL,
            avg_buy_price REAL NOT NULL,
            target_weight REAL DEFAULT 0.0,
            total_buy_amount REAL DEFAULT 0,
            UNIQUE (account_id, ticker)
        );
        CREATE TABLE holding_baselines (
            account_id TEXT NOT NULL,
            ticker TEXT NOT NULL,
            baseline_status TEXT NOT NULL CHECK (baseline_status IN ('CONFIRMED_ZERO', 'CONFIRMED_SEED', 'UNVERIFIED')),
            initial_quantity REAL NOT NULL DEFAULT 0,
            initial_total_buy_amount REAL NOT NULL DEFAULT 0,
            baseline_date TEXT NOT NULL,
            evidence_source TEXT NOT NULL,
            evidence_note TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (account_id, ticker)
        );
        CREATE TABLE rebalance_settings (
            account_id TEXT NOT NULL,
            ticker TEXT NOT NULL,
            target_weight REAL DEFAULT 0,
            band_min REAL DEFAULT 0,
            band_max REAL DEFAULT 0,
            PRIMARY KEY (account_id, ticker)
        );
        CREATE TABLE daily_snapshots (
            snapshot_id INTEGER PRIMARY KEY AUTOINCREMENT,
            snapshot_date TEXT NOT NULL,
            account_id TEXT NOT NULL,
            invested REAL DEFAULT 0,
            net_worth REAL DEFAULT 0,
            updated_at TEXT
        );
        CREATE TABLE trade_logs (
            trade_id INTEGER PRIMARY KEY AUTOINCREMENT,
            account_id TEXT NOT NULL,
            trade_date TEXT NOT NULL,
            trade_type TEXT NOT NULL,
            ticker TEXT NOT NULL,
            quantity REAL DEFAULT 0,
            unit_price REAL DEFAULT 0,
            settle_amount REAL NOT NULL,
            fee REAL DEFAULT 0,
            tax REAL DEFAULT 0,
            memo TEXT,
            fx_rate REAL
        );
        CREATE TABLE admin_messages (
            msg_id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id TEXT NOT NULL,
            msg_type TEXT DEFAULT 'UNLOCK_REQUEST',
            is_read INTEGER DEFAULT 0
        );
        CREATE TABLE login_logs (
            log_id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id TEXT,
            ip_address TEXT,
            user_agent TEXT,
            login_status TEXT,
            attempt_time TEXT
        );
    `);

    const makeStmt = (sql, bound = []) => ({
        sql,
        bound,
        bind(...args) {
            return makeStmt(sql, args);
        },
        async first() {
            const row = sqlite.prepare(sql).get(...bound);
            return row === undefined ? null : row;
        },
        async all() {
            const results = sqlite.prepare(sql).all(...bound);
            return { results };
        },
        async run() {
            const info = sqlite.prepare(sql).run(...bound);
            return { success: true, meta: { changes: info.changes, last_row_id: info.lastInsertRowid } };
        }
    });

    return {
        sqlite,
        prepare(sql) {
            return makeStmt(sql, []);
        },
        async batch(stmts) {
            sqlite.exec('BEGIN');
            try {
                const out = [];
                for (const st of stmts) {
                    const info = sqlite.prepare(st.sql).run(...st.bound);
                    out.push({ success: true, meta: { changes: info.changes, last_row_id: info.lastInsertRowid } });
                }
                sqlite.exec('COMMIT');
                return out;
            } catch (err) {
                sqlite.exec('ROLLBACK');
                throw err;
            }
        }
    };
}

function seedUsers(db) {
    const insert = db.sqlite.prepare(`
        INSERT INTO users (user_id, nickname, email, email_verified, role, status, is_locked)
        VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    insert.run('antmaster84', '관리자개미', 'admin@example.com', 1, 'ADMIN', 'ACTIVE', 0);
    insert.run('worker01', '일개미', 'worker01@example.com', 1, 'USER', 'ACTIVE', 0);
    insert.run('locked01', '잠김개미', 'locked@example.com', 1, 'USER', 'LOCKED', 1);
    insert.run('blocked01', '정지개미', 'blocked@example.com', 1, 'USER', 'BLOCKED', 0);
    insert.run('pending01', '미인증개미', 'pending@example.com', 0, 'USER', 'PENDING', 0);
    insert.run('bf_ant', 'BF개미', null, 1, 'NPC', 'ACTIVE', 0);
}

async function makeAuthedCookie(userId, role = 'USER', env = { SESSION_SECRET: TEST_SECRET }) {
    const token = await createSignedSessionToken({ user_id: userId, nickname: userId, role }, env, 3600);
    return `auth_token=${token}`;
}

function extractAuthCookie(setCookieHeader) {
    assert.ok(setCookieHeader, 'Set-Cookie 헤더가 존재해야 합니다.');
    const match = String(setCookieHeader).match(/auth_token=[^;]+/);
    assert.ok(match, 'auth_token 쿠키 값이 포함되어야 합니다.');
    return match[0];
}

test('PUT /api/admin-users: 일반 회원·관리자 본인 수정 시 서명 쿠키 재발급 및 다음 인증 통과, 타인 수정 시 관리자 세션 미변경', async () => {
    const db = createLocalD1();
    seedUsers(db);
    const env = { DB: db, SESSION_SECRET: TEST_SECRET };

    // 1) 일반 회원 본인 닉네임 수정 -> 재발급 쿠키로 /api/accounts 호출 통과
    const userCookie = await makeAuthedCookie('worker01', 'USER', env);
    const userPutRes = await adminUsersPut({
        request: new Request('https://sleepingant.pages.dev/api/admin-users', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', Cookie: userCookie },
            body: JSON.stringify({ user_id: 'worker01', nickname: '새일개미' })
        }),
        env
    });
    assert.equal(userPutRes.status, 200);
    const refreshedUserCookie = extractAuthCookie(userPutRes.headers.get('Set-Cookie'));

    const verifiedUser = await verifySession(
        new Request('https://sleepingant.pages.dev/api/accounts', { headers: { Cookie: refreshedUserCookie } }),
        env
    );
    assert.equal(verifiedUser.valid, true);
    assert.equal(verifiedUser.session.nickname, '새일개미');

    const accountsAfterEdit = await accountsGet({
        request: new Request('https://sleepingant.pages.dev/api/accounts', { headers: { Cookie: refreshedUserCookie } }),
        env
    });
    assert.equal(accountsAfterEdit.status, 200);

    // 2) 관리자 본인 닉네임 수정 -> 재발급 쿠키로 /api/admin-users 호출 통과
    const adminCookie = await makeAuthedCookie('antmaster84', 'ADMIN', env);
    const adminSelfPutRes = await adminUsersPut({
        request: new Request('https://sleepingant.pages.dev/api/admin-users', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
            body: JSON.stringify({ user_id: 'antmaster84', nickname: '최고관리자' })
        }),
        env
    });
    assert.equal(adminSelfPutRes.status, 200);
    const refreshedAdminCookie = extractAuthCookie(adminSelfPutRes.headers.get('Set-Cookie'));

    const adminGetAfterSelf = await adminUsersGet({
        request: new Request('https://sleepingant.pages.dev/api/admin-users', { headers: { Cookie: refreshedAdminCookie } }),
        env
    });
    assert.equal(adminGetAfterSelf.status, 200);

    // 3) 관리자가 타인(worker01) 수정 -> Set-Cookie 미발급 (관리자 세션 유지)
    const adminOtherPutRes = await adminUsersPut({
        request: new Request('https://sleepingant.pages.dev/api/admin-users', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', Cookie: refreshedAdminCookie },
            body: JSON.stringify({ user_id: 'worker01', nickname: '관리자변경닉' })
        }),
        env
    });
    assert.equal(adminOtherPutRes.status, 200);
    assert.equal(adminOtherPutRes.headers.get('Set-Cookie'), null);
});

test('잠금·정지·미인증·NPC 계정은 accounts, admin-users, anon-portfolio/import 모두 403 차단', async () => {
    const db = createLocalD1();
    seedUsers(db);
    const env = { DB: db, SESSION_SECRET: TEST_SECRET };

    for (const [uid, role] of [
        ['locked01', 'USER'],
        ['blocked01', 'USER'],
        ['pending01', 'USER'],
        ['bf_ant', 'NPC']
    ]) {
        const cookie = await makeAuthedCookie(uid, role, env);

        const accRes = await accountsGet({
            request: new Request('https://sleepingant.pages.dev/api/accounts', { headers: { Cookie: cookie } }),
            env
        });
        assert.equal(accRes.status, 403, `accounts.js should block ${uid}`);

        const admRes = await adminUsersGet({
            request: new Request('https://sleepingant.pages.dev/api/admin-users', { headers: { Cookie: cookie } }),
            env
        });
        assert.equal(admRes.status, 403, `admin-users.js should block ${uid}`);

        const impRes = await anonImportPost({
            request: new Request('https://sleepingant.pages.dev/api/anon-portfolio/import', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Cookie: cookie },
                body: JSON.stringify({ anon_import_batch_id: 'batch_test_01' })
            }),
            env
        });
        assert.equal(impRes.status, 403, `import.js should block ${uid}`);
    }
});

test('SESSION_SECRET 누락 시 GET /api/auth 및 /port/_middleware 모두 500 반환 (401/리다이렉트 은폐 방지)', async () => {
    const db = createLocalD1();
    const envMissing = { DB: db, CRON_SECRET: 'only-cron-secret' };

    const authRes = await authGet({
        request: new Request('https://sleepingant.pages.dev/api/auth'),
        env: envMissing
    });
    assert.equal(authRes.status, 500);
    const authJson = await authRes.json();
    assert.equal(authJson.code, AUTH_CONFIG_ERROR_CODE);

    const mwRes = await portMiddleware({
        request: new Request('https://sleepingant.pages.dev/port/portfolio.html'),
        env: envMissing,
        next: async () => new Response('ok', { status: 200 })
    });
    assert.equal(mwRes.status, 500);
});

test('sync-prices 및 sync-dividends 내부 DB 예외 시 HTTP 500 반환', async () => {
    const brokenDb = {
        prepare() {
            return {
                async all() {
                    throw new Error('simulated D1 outage');
                }
            };
        }
    };
    const env = { DB: brokenDb, CRON_SECRET: 'cron-key-123' };
    const makeReq = (path) => new Request(`https://sleepingant.pages.dev${path}`, {
        method: 'POST',
        headers: { 'x-cron-secret': 'cron-key-123' }
    });

    const priceRes = await syncPricesPost({ request: makeReq('/api/sync-prices'), env });
    assert.equal(priceRes.status, 500);
    assert.equal((await priceRes.json()).success, false);

    const divRes = await syncDividendsPost({ request: makeReq('/api/sync-dividends'), env });
    assert.equal(divRes.status, 500);
    assert.equal((await divRes.json()).success, false);
});

test('로컬 DB 기준 /api/trade POST·PUT(계좌·종목 변경)·DELETE 예수금 및 보유잔고 정합성 검증', async () => {
    const db = createLocalD1();
    seedUsers(db);
    db.sqlite.prepare(`
        INSERT INTO accounts (account_id, account_name, account_type, cash_balance, user_id)
        VALUES ('ACC_KRW_1', '일반1', '일반계좌', 100000, 'worker01'),
               ('ACC_KRW_2', '일반2', '일반계좌', 50000, 'worker01')
    `).run();

    const env = { DB: db, SESSION_SECRET: TEST_SECRET };
    const cookie = await makeAuthedCookie('worker01', 'USER', env);

    // 1) POST 매수: 10주 × 1,000원 = 10,000원, 세금/수수료 100원 -> 예수금 89,900원, 보유 10주/10,000원
    const postRes = await tradePost({
        request: new Request('https://sleepingant.pages.dev/api/trade', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
            body: JSON.stringify({
                trade_date: '2027-01-01',
                account_id: 'ACC_KRW_1',
                trade_type: '매수',
                ticker: '005930',
                stock_name: '삼성전자',
                quantity: 10,
                unit_price: 1000,
                settle_amount: 10000,
                tax: 100
            })
        }),
        env
    });
    assert.equal(postRes.status, 200);

    const acc1AfterPost = db.sqlite.prepare('SELECT cash_balance FROM accounts WHERE account_id = ?').get('ACC_KRW_1');
    const hold1AfterPost = db.sqlite.prepare('SELECT quantity, total_buy_amount, avg_buy_price FROM holdings WHERE account_id = ? AND ticker = ?').get('ACC_KRW_1', '005930');
    const tradeRow = db.sqlite.prepare('SELECT trade_id FROM trade_logs LIMIT 1').get();
    assert.equal(acc1AfterPost.cash_balance, 89900);
    assert.equal(hold1AfterPost.quantity, 10);
    assert.equal(hold1AfterPost.total_buy_amount, 10000);
    assert.equal(hold1AfterPost.avg_buy_price, 1000);

    // 2) PUT으로 계좌(ACC_KRW_1 -> ACC_KRW_2) 및 종목(005930 -> 000660) 변경
    const putRes = await tradePut({
        request: new Request('https://sleepingant.pages.dev/api/trade', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
            body: JSON.stringify({
                trade_id: tradeRow.trade_id,
                trade_date: '2027-01-01',
                account_id: 'ACC_KRW_2',
                trade_type: '매수',
                ticker: '000660',
                stock_name: 'SK하이닉스',
                quantity: 5,
                unit_price: 2000,
                settle_amount: 10000,
                tax: 50
            })
        }),
        env
    });
    assert.equal(putRes.status, 200);

    assert.equal(db.sqlite.prepare('SELECT cash_balance FROM accounts WHERE account_id = ?').get('ACC_KRW_1').cash_balance, 100000);
    assert.equal(db.sqlite.prepare('SELECT * FROM holdings WHERE account_id = ? AND ticker = ?').get('ACC_KRW_1', '005930'), undefined);
    assert.equal(db.sqlite.prepare('SELECT cash_balance FROM accounts WHERE account_id = ?').get('ACC_KRW_2').cash_balance, 39950);
    const hold2 = db.sqlite.prepare('SELECT quantity, total_buy_amount, avg_buy_price FROM holdings WHERE account_id = ? AND ticker = ?').get('ACC_KRW_2', '000660');
    assert.equal(hold2.quantity, 5);
    assert.equal(hold2.total_buy_amount, 10000);

    // 3) DELETE -> ACC_KRW_2 예수금 50,000원 복원 및 보유 행 삭제
    const delRes = await tradeDelete({
        request: new Request(`https://sleepingant.pages.dev/api/trade?id=${tradeRow.trade_id}`, {
            method: 'DELETE',
            headers: { Cookie: cookie }
        }),
        env
    });
    assert.equal(delRes.status, 200);
    assert.equal(db.sqlite.prepare('SELECT cash_balance FROM accounts WHERE account_id = ?').get('ACC_KRW_2').cash_balance, 50000);
    assert.equal(db.sqlite.prepare('SELECT * FROM holdings WHERE account_id = ? AND ticker = ?').get('ACC_KRW_2', '000660'), undefined);
});

test('3~4단계 통합: 과거 날짜 POST 매수 재계산(사례1) 및 CONFIRMED_SEED 일부·전량 매도 삭제·익일 매수(사례2~4) 검증', async () => {
    const db = createLocalD1();
    seedUsers(db);
    db.sqlite.prepare(`
        INSERT INTO accounts (account_id, account_name, account_type, cash_balance, user_id)
        VALUES ('ACC_HIST', '이력계좌', '일반계좌', 100000, 'worker01'),
               ('ACC_SEED', '시드계좌', '일반계좌', 100000, 'worker01')
    `).run();
    db.sqlite.prepare(`
        INSERT INTO assets (ticker, asset_name, sector, current_price)
        VALUES ('005930', '삼성전자', 'IT', 100), ('035420', 'NAVER', 'IT', 100)
    `).run();

    // 시드 계좌 초기 보유분 10주 / 1,000원 (2027-01-01 장 시작 전 확정)
    db.sqlite.prepare(`
        INSERT INTO holdings (account_id, ticker, quantity, avg_buy_price, total_buy_amount)
        VALUES ('ACC_SEED', '035420', 10, 100, 1000)
    `).run();
    db.sqlite.prepare(`
        INSERT INTO holding_baselines (account_id, ticker, baseline_status, initial_quantity, initial_total_buy_amount, baseline_date, evidence_source, created_at, updated_at)
        VALUES ('ACC_SEED', '035420', 'CONFIRMED_SEED', 10, 1000, '2027-01-01', 'TEST_SEED', '2027-01-01 00:00:00', '2027-01-01 00:00:00')
    `).run();

    const env = { DB: db, SESSION_SECRET: TEST_SECRET };
    const cookie = await makeAuthedCookie('worker01', 'USER', env);
    const postTrade = (payload) => tradePost({
        request: new Request('https://sleepingant.pages.dev/api/trade', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
            body: JSON.stringify(payload)
        }),
        env
    });

    // [사례 1] 1일 10주x100 매수 -> 2일 4주 매도 -> 1일 10주x300 매수 추가 => 16주, 3,200원, 평단 200원
    assert.equal((await postTrade({ trade_date: '2027-01-01', account_id: 'ACC_HIST', trade_type: '매수', ticker: '005930', quantity: 10, unit_price: 100, settle_amount: 1000, tax: 0 })).status, 200);
    assert.equal((await postTrade({ trade_date: '2027-01-02', account_id: 'ACC_HIST', trade_type: '매도', ticker: '005930', quantity: 4, unit_price: 120, settle_amount: 480, tax: 0 })).status, 200);
    assert.equal((await postTrade({ trade_date: '2027-01-01', account_id: 'ACC_HIST', trade_type: '매수', ticker: '005930', quantity: 10, unit_price: 300, settle_amount: 3000, tax: 0 })).status, 200);

    const histHold = db.sqlite.prepare('SELECT quantity, total_buy_amount, avg_buy_price FROM holdings WHERE account_id = ? AND ticker = ?').get('ACC_HIST', '005930');
    assert.equal(histHold.quantity, 16);
    assert.equal(histHold.total_buy_amount, 3200);
    assert.equal(histHold.avg_buy_price, 200);

    // [사례 3] 기초 10주·1,000원 -> 2일 4주 매도(6주·600원) -> 3일 1주·100원 매수 => 7주·700원 (3주 회귀 차단!)
    assert.equal((await postTrade({ trade_date: '2027-01-02', account_id: 'ACC_SEED', trade_type: '매도', ticker: '035420', quantity: 4, unit_price: 120, settle_amount: 480, tax: 0 })).status, 200);
    assert.equal((await postTrade({ trade_date: '2027-01-03', account_id: 'ACC_SEED', trade_type: '매수', ticker: '035420', quantity: 1, unit_price: 100, settle_amount: 100, tax: 0 })).status, 200);

    const seedAfterNextBuy = db.sqlite.prepare('SELECT quantity, total_buy_amount, avg_buy_price FROM holdings WHERE account_id = ? AND ticker = ?').get('ACC_SEED', '035420');
    assert.equal(seedAfterNextBuy.quantity, 7);
    assert.equal(seedAfterNextBuy.total_buy_amount, 700);
    assert.equal(seedAfterNextBuy.avg_buy_price, 100);

    // [사례 2] 3일 매수 삭제 -> 2일 4주 매도 삭제 => 기초 10주·1,000원 완벽 복원
    const seedLogs = db.sqlite.prepare('SELECT trade_id FROM trade_logs WHERE account_id = ? ORDER BY trade_id DESC').all('ACC_SEED');
    for (const row of seedLogs) {
        const dRes = await tradeDelete({
            request: new Request(`https://sleepingant.pages.dev/api/trade?id=${row.trade_id}`, { method: 'DELETE', headers: { Cookie: cookie } }),
            env
        });
        assert.equal(dRes.status, 200);
    }
    const seedRestored = db.sqlite.prepare('SELECT quantity, total_buy_amount, avg_buy_price FROM holdings WHERE account_id = ? AND ticker = ?').get('ACC_SEED', '035420');
    assert.equal(seedRestored.quantity, 10);
    assert.equal(seedRestored.total_buy_amount, 1000);
    assert.equal(seedRestored.avg_buy_price, 100);

    // [사례 4] 기초 10주 전량 매도(holdings 행 삭제) 후 해당 매도 삭제 => 기초 10주·1,000원 완벽 복원
    assert.equal((await postTrade({ trade_date: '2027-01-05', account_id: 'ACC_SEED', trade_type: '매도', ticker: '035420', quantity: 10, unit_price: 150, settle_amount: 1500, tax: 0 })).status, 200);
    assert.equal(db.sqlite.prepare('SELECT * FROM holdings WHERE account_id = ? AND ticker = ?').get('ACC_SEED', '035420'), undefined);
    const fullSellLog = db.sqlite.prepare('SELECT trade_id FROM trade_logs WHERE account_id = ? ORDER BY trade_id DESC LIMIT 1').get('ACC_SEED');
    assert.equal((await tradeDelete({
        request: new Request(`https://sleepingant.pages.dev/api/trade?id=${fullSellLog.trade_id}`, { method: 'DELETE', headers: { Cookie: cookie } }),
        env
    })).status, 200);
    const seedRestoredFull = db.sqlite.prepare('SELECT quantity, total_buy_amount FROM holdings WHERE account_id = ? AND ticker = ?').get('ACC_SEED', '035420');
    assert.equal(seedRestoredFull.quantity, 10);
    assert.equal(seedRestoredFull.total_buy_amount, 1000);

    // [경계 검증] CONFIRMED_SEED 기준일(2027-01-01) 이전 날짜 거래 입력 차단(400)
    const beforeBaselineRes = await postTrade({ trade_date: '2026-12-31', account_id: 'ACC_SEED', trade_type: '매수', ticker: '035420', quantity: 1, unit_price: 100, settle_amount: 100, tax: 0 });
    assert.equal(beforeBaselineRes.status, 400);

    // [UNVERIFIED 차단] 미확정 기초잔고 종목은 거래 변경 보류(400)
    db.sqlite.prepare(`
        INSERT INTO holding_baselines (account_id, ticker, baseline_status, initial_quantity, initial_total_buy_amount, baseline_date, evidence_source, created_at, updated_at)
        VALUES ('ACC_SEED', '000660', 'UNVERIFIED', 0, 0, '2027-01-01', 'HOLD', '2027-01-01 00:00:00', '2027-01-01 00:00:00')
    `).run();
    const unverifiedRes = await postTrade({ trade_date: '2027-01-05', account_id: 'ACC_SEED', trade_type: '매수', ticker: '000660', quantity: 1, unit_price: 100, settle_amount: 100, tax: 0 });
    assert.equal(unverifiedRes.status, 400);

    // [계좌 삭제 연쇄] DELETE /api/accounts 시 holding_baselines 함께 정리
    const delAccRes = await accountsDelete({
        request: new Request('https://sleepingant.pages.dev/api/accounts?account_id=ACC_SEED', { method: 'DELETE', headers: { Cookie: cookie } }),
        env
    });
    assert.equal(delAccRes.status, 200);
    const remainingBaselines = db.sqlite.prepare('SELECT COUNT(*) AS cnt FROM holding_baselines WHERE account_id = ?').get('ACC_SEED');
    assert.equal(remainingBaselines.cnt, 0);
});

test('4단계 통합: anon-portfolio/import.js와 trade-engine.js의 KRW/USD 계산 결과 일치 검증', async () => {
    const db = createLocalD1();
    seedUsers(db);
    const env = { DB: db, SESSION_SECRET: TEST_SECRET };
    const cookie = await makeAuthedCookie('worker01', 'USER', env);

    const impRes = await anonImportPost({
        request: new Request('https://sleepingant.pages.dev/api/anon-portfolio/import', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
            body: JSON.stringify({
                anon_import_batch_id: 'batch_sync_compare_01',
                portfolio: {
                    accounts: [
                        { account_id: 'L_KRW', account_type: '일반계좌', currency: 'KRW' },
                        { account_id: 'L_USD', account_type: '해외주식', currency: 'USD' }
                    ],
                    trade_logs: [
                        { account_id: 'L_KRW', trade_date: '2027-01-01', trade_type: '입금', ticker: 'CASH', settle_amount: 10000, tax: 0 },
                        { account_id: 'L_KRW', trade_date: '2027-01-01', trade_type: '매수', ticker: '005930', quantity: 10, unit_price: 100, settle_amount: 1000, tax: 10 },
                        { account_id: 'L_KRW', trade_date: '2027-01-02', trade_type: '매도', ticker: '005930', quantity: 4, unit_price: 120, settle_amount: 480, tax: 5 },
                        { account_id: 'L_KRW', trade_date: '2027-01-01', trade_type: '매수', ticker: '005930', quantity: 10, unit_price: 300, settle_amount: 3000, tax: 30 },
                        { account_id: 'L_USD', trade_date: '2027-01-01', trade_type: '입금', ticker: 'CASH', settle_amount: 500, tax: 0 },
                        { account_id: 'L_USD', trade_date: '2027-01-01', trade_type: '매수', ticker: 'VOO', quantity: 1.5, unit_price: 100, settle_amount: 150, tax: 0.25 },
                        { account_id: 'L_USD', trade_date: '2027-01-02', trade_type: '매수', ticker: 'VOO', quantity: 0.5, unit_price: 120, settle_amount: 60, tax: 0.15 },
                        { account_id: 'L_USD', trade_date: '2027-01-03', trade_type: '매도', ticker: 'VOO', quantity: 0.5, unit_price: 130, settle_amount: 65, tax: 0.10 }
                    ]
                }
            })
        }),
        env
    });
    assert.equal(impRes.status, 200);
    const impJson = await impRes.json();
    assert.equal(impJson.success, true);

    const krwAcc = db.sqlite.prepare("SELECT cash_balance FROM anon_accounts WHERE account_type = '일반계좌'").get();
    const krwHold = db.sqlite.prepare("SELECT quantity, total_buy_amount, avg_buy_price FROM anon_holdings WHERE ticker = '005930'").get();
    assert.equal(krwAcc.cash_balance, 6435); // 10000 - 1010 + 475 - 3030
    assert.equal(krwHold.quantity, 16);
    assert.equal(krwHold.total_buy_amount, 3200);
    assert.equal(krwHold.avg_buy_price, 200);

    const usdAcc = db.sqlite.prepare("SELECT cash_balance FROM anon_accounts WHERE account_type = '해외주식'").get();
    const usdHold = db.sqlite.prepare("SELECT quantity, total_buy_amount, avg_buy_price FROM anon_holdings WHERE ticker = 'VOO'").get();
    assert.equal(usdAcc.cash_balance, 354.5); // 500 - 150.25 - 60.15 + 64.90
    assert.equal(usdHold.quantity, 1.5);
    assert.equal(usdHold.total_buy_amount, 157.5);
    assert.equal(usdHold.avg_buy_price, 105);
});

test('5단계 통합: 동일 request_id 재전송 멱등 처리(200), 내용 변경 충돌(409), 동시 거래 경합(409·부분 반영 0건) 및 락 1행 유지 검증', async () => {
    const db = createLocalD1();
    seedUsers(db);
    db.sqlite.prepare(`
        INSERT INTO accounts (account_id, account_name, account_type, cash_balance, user_id, ledger_version)
        VALUES ('ACC_OCC_1', '경합계좌1', '일반계좌', 100000, 'worker01', 0),
               ('ACC_OCC_2', '경합계좌2', '일반계좌', 50000, 'worker01', 0)
    `).run();

    const env = { DB: db, SESSION_SECRET: TEST_SECRET };
    const cookie = await makeAuthedCookie('worker01', 'USER', env);

    const buyPayload = {
        client_request_id: 'tx_idem_key_0001',
        trade_date: '2027-01-02',
        account_id: 'ACC_OCC_1',
        trade_type: '매수',
        ticker: '005930',
        stock_name: '삼성전자',
        quantity: 10,
        unit_price: 1000,
        settle_amount: 10000,
        tax: 0
    };

    // 1) 최초 요청 성공 -> ledger_version = 1, trade_ledger_locks 1행
    const r1 = await tradePost({
        request: new Request('https://sleepingant.pages.dev/api/trade', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
            body: JSON.stringify(buyPayload)
        }),
        env
    });
    assert.equal(r1.status, 200);
    assert.equal(db.sqlite.prepare('SELECT ledger_version, cash_balance FROM accounts WHERE account_id = ?').get('ACC_OCC_1').ledger_version, 1);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS cnt FROM trade_ledger_locks WHERE account_id = ?').get('ACC_OCC_1').cnt, 1);

    // 2) 동일 request_id + 동일 내용 재전송 -> 200 idempotent_replay, 중복 반영 0건
    const r2 = await tradePost({
        request: new Request('https://sleepingant.pages.dev/api/trade', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
            body: JSON.stringify(buyPayload)
        }),
        env
    });
    assert.equal(r2.status, 200);
    const r2Json = await r2.json();
    assert.equal(r2Json.idempotent_replay, true);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS cnt FROM trade_logs WHERE account_id = ?').get('ACC_OCC_1').cnt, 1);
    assert.equal(db.sqlite.prepare('SELECT cash_balance FROM accounts WHERE account_id = ?').get('ACC_OCC_1').cash_balance, 90000);

    // 3) 동일 request_id + 다른 내용 -> 409 IDEMPOTENCY_CONFLICT, DB 변경 0건
    const r3 = await tradePost({
        request: new Request('https://sleepingant.pages.dev/api/trade', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
            body: JSON.stringify({ ...buyPayload, quantity: 20, settle_amount: 20000 })
        }),
        env
    });
    assert.equal(r3.status, 409);
    assert.equal((await r3.json()).code, 'IDEMPOTENCY_CONFLICT');
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS cnt FROM trade_logs WHERE account_id = ?').get('ACC_OCC_1').cnt, 1);

    // 4) 동시 서로 다른 거래 2건 경합 시뮬레이션 (양쪽 모두 ledger_version=1을 읽은 뒤 batch 진입)
    let firstReadCount = 0;
    let releaseBarrier;
    const barrier = new Promise((resolve) => { releaseBarrier = resolve; });
    const origPrepare = db.prepare.bind(db);
    const raceDb = {
        ...db,
        prepare(sql) {
            const stmt = origPrepare(sql);
            if (sql.includes('COALESCE(ledger_version, 0) AS ledger_version')) {
                const origBind = stmt.bind.bind(stmt);
                return {
                    ...stmt,
                    bind(...args) {
                        const bound = origBind(...args);
                        const origFirst = bound.first.bind(bound);
                        return {
                            ...bound,
                            async first() {
                                const row = await origFirst();
                                firstReadCount += 1;
                                if (firstReadCount === 2) releaseBarrier();
                                await barrier;
                                return row;
                            }
                        };
                    }
                };
            }
            return stmt;
        }
    };

    const raceEnv = { DB: raceDb, SESSION_SECRET: TEST_SECRET };
    const [raceA, raceB] = await Promise.all([
        tradePost({
            request: new Request('https://sleepingant.pages.dev/api/trade', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Cookie: cookie },
                body: JSON.stringify({ ...buyPayload, client_request_id: 'tx_race_A_0001', quantity: 5, settle_amount: 5000 })
            }),
            env: raceEnv
        }),
        tradePost({
            request: new Request('https://sleepingant.pages.dev/api/trade', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Cookie: cookie },
                body: JSON.stringify({ ...buyPayload, client_request_id: 'tx_race_B_0001', quantity: 3, settle_amount: 3000 })
            }),
            env: raceEnv
        })
    ]);

    const statuses = [raceA.status, raceB.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409]);
    // 정확히 1건만 반영되고 실패한 1건은 부분 반영 0건, 락 행은 여전히 최대 1행 유지
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS cnt FROM trade_logs WHERE account_id = ?').get('ACC_OCC_1').cnt, 2);
    assert.equal(db.sqlite.prepare('SELECT ledger_version FROM accounts WHERE account_id = ?').get('ACC_OCC_1').ledger_version, 2);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS cnt FROM trade_ledger_locks WHERE account_id = ?').get('ACC_OCC_1').cnt, 1);

    // 5) 계좌 간 이동(PUT) 중 대상 계좌(ACC_OCC_2) 버전 충돌 시 양쪽 계좌 모두 롤백(부분 반영 0건)
    db.sqlite.prepare("INSERT INTO trade_ledger_locks (account_id, version, updated_at) VALUES ('ACC_OCC_2', 1, '2027-01-02 14:00:00')").run();
    const firstLogId = db.sqlite.prepare('SELECT trade_id FROM trade_logs WHERE account_id = ? ORDER BY trade_id ASC LIMIT 1').get('ACC_OCC_1').trade_id;
    const beforeAcc1Cash = db.sqlite.prepare('SELECT cash_balance FROM accounts WHERE account_id = ?').get('ACC_OCC_1').cash_balance;
    const beforeAcc2Cash = db.sqlite.prepare('SELECT cash_balance FROM accounts WHERE account_id = ?').get('ACC_OCC_2').cash_balance;

    const crossPutRes = await tradePut({
        request: new Request('https://sleepingant.pages.dev/api/trade', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
            body: JSON.stringify({
                client_request_id: 'tx_cross_conflict_01',
                trade_id: firstLogId,
                trade_date: '2027-01-02',
                account_id: 'ACC_OCC_2',
                trade_type: '매수',
                ticker: '005930',
                quantity: 10,
                unit_price: 1000,
                settle_amount: 10000,
                tax: 0
            })
        }),
        env
    });
    assert.equal(crossPutRes.status, 409);
    assert.equal(db.sqlite.prepare('SELECT cash_balance FROM accounts WHERE account_id = ?').get('ACC_OCC_1').cash_balance, beforeAcc1Cash);
    assert.equal(db.sqlite.prepare('SELECT cash_balance FROM accounts WHERE account_id = ?').get('ACC_OCC_2').cash_balance, beforeAcc2Cash);
    assert.equal(db.sqlite.prepare('SELECT ledger_version FROM accounts WHERE account_id = ?').get('ACC_OCC_1').ledger_version, 2);
});
