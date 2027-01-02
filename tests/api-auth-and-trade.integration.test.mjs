// tests/api-auth-and-trade.integration.test.mjs
// 로컬 인메모리 SQLite(node:sqlite) D1 어댑터를 사용한 실제 API 핸들러 통합 회귀 테스트
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import { createSignedSessionToken, verifySession, AUTH_CONFIG_ERROR_CODE } from '../functions/_utils/auth.js';
import { onRequestGet as authGet } from '../functions/api/auth.js';
import { onRequest as portMiddleware } from '../functions/port/_middleware.js';
import { onRequestGet as accountsGet } from '../functions/api/accounts.js';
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
            user_id TEXT DEFAULT 'antmaster84'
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
