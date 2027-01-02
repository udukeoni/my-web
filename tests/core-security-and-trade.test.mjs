// tests/core-security-and-trade.test.mjs
// 핵심 보안(HMAC 세션·CRON 검증), 거래 계산 엔진(전량 매도 취소 원금 복원·초과 매도 차단), 비밀번호 유틸 단위 테스트
import test from 'node:test';
import assert from 'node:assert/strict';

import {
    AUTH_CONFIG_ERROR_CODE,
    SessionConfigError,
    createSignedSessionToken,
    verifySession,
    verifyCronOrAdmin
} from '../functions/_utils/auth.js';
import {
    calculateDeltaCash,
    computeNextHoldingState,
    recomputeHoldingWithBaseline,
    replayHoldingFromLogs,
    validateTradeInput
} from '../functions/_utils/trade-engine.js';
import { convertKorToEngKey, hashPassword } from '../functions/_utils/password.js';

function makeRequestWithCookie(cookieValue, headers = {}) {
    return new Request('https://sleepingant.pages.dev/api/test', {
        headers: {
            ...(cookieValue ? { Cookie: cookieValue } : {}),
            ...headers
        }
    });
}

test('HMAC auth_token 발급 및 정상 검증', async () => {
    const env = { SESSION_SECRET: 'test-super-secret-key-2027' };
    const token = await createSignedSessionToken(
        { user_id: 'workerant01', nickname: '일개미', role: 'USER', must_change_password: false },
        env,
        3600
    );
    const req = makeRequestWithCookie(`auth_token=${token}`);
    const result = await verifySession(req, env);
    assert.equal(result.valid, true);
    assert.equal(result.session.user_id, 'workerant01');
    assert.equal(result.session.role, 'USER');
});

test('서명 없는 구형 Base64 위조 쿠키(antmaster84) 거부', async () => {
    const env = { SESSION_SECRET: 'test-super-secret-key-2027' };
    const forged = btoa(JSON.stringify({ user_id: 'antmaster84', role: 'ADMIN' }));
    const req = makeRequestWithCookie(`auth_token=${forged}`);
    const result = await verifySession(req, env);
    assert.equal(result.valid, false);
    assert.equal(result.status, 401);
});

test('페이로드가 변조된 HMAC 서명 쿠키 거부', async () => {
    const env = { SESSION_SECRET: 'test-super-secret-key-2027' };
    const token = await createSignedSessionToken({ user_id: 'workerant01', role: 'USER' }, env, 3600);
    const [, sig] = token.split('.');
    const tamperedPayload = btoa(JSON.stringify({ user_id: 'antmaster84', role: 'ADMIN', exp: Date.now() + 60000 }))
        .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const req = makeRequestWithCookie(`auth_token=${tamperedPayload}.${sig}`);
    const result = await verifySession(req, env);
    assert.equal(result.valid, false);
    assert.equal(result.status, 401);
});

test('만료된 auth_token 거부', async () => {
    const env = { SESSION_SECRET: 'test-super-secret-key-2027' };
    const expiredToken = await createSignedSessionToken({ user_id: 'workerant01' }, env, -10);
    const req = makeRequestWithCookie(`auth_token=${expiredToken}`);
    const result = await verifySession(req, env);
    assert.equal(result.valid, false);
    assert.equal(result.status, 401);
});

test('verifyCronOrAdmin: CRON_SECRET 일치 시 허용, 미설정/불일치 시 거부', async () => {
    const envWithSecret = { CRON_SECRET: 'cron-secret-xyz' };
    const okRes = await verifyCronOrAdmin({
        request: makeRequestWithCookie('', { 'x-cron-secret': 'cron-secret-xyz' }),
        env: envWithSecret
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.via, 'cron_secret');

    const badRes = await verifyCronOrAdmin({
        request: makeRequestWithCookie('', { 'x-cron-secret': 'wrong-secret' }),
        env: envWithSecret
    });
    assert.equal(badRes.ok, false);
    assert.equal(badRes.status, 401);

    const noSecretEnvRes = await verifyCronOrAdmin({
        request: makeRequestWithCookie(''),
        env: {}
    });
    assert.equal(noSecretEnvRes.ok, false);
    assert.equal(noSecretEnvRes.status, 401);
});

test('거래 입력값 검증: 음수 수량·0주 매수·잘못된 거래구분 차단', () => {
    assert.equal(validateTradeInput({
        trade_date: '2027-01-01', account_id: 'ACC1', trade_type: '매수', ticker: '005930',
        quantity: 10, unit_price: 70000, settle_amount: 700000, tax: 100
    }).ok, true);

    assert.equal(validateTradeInput({
        trade_date: '2027-01-01', account_id: 'ACC1', trade_type: '매수', ticker: '005930',
        quantity: 0, unit_price: 70000, settle_amount: 0, tax: 0
    }).ok, false);

    assert.equal(validateTradeInput({
        trade_date: '2027-01-01', account_id: 'ACC1', trade_type: '매도', ticker: '005930',
        quantity: -5, unit_price: 70000, settle_amount: 350000, tax: 0
    }).ok, false);

    assert.equal(validateTradeInput({
        trade_date: '2027-01-01', account_id: 'ACC1', trade_type: '공매도', ticker: '005930',
        quantity: 5, unit_price: 70000, settle_amount: 350000, tax: 0
    }).ok, false);
});

test('초과 매도 및 미보유 종목 매도 차단', () => {
    const unheld = computeNextHoldingState(null, '005930', '매도', 1, 70000, false, false);
    assert.ok(unheld.error);

    const current = { quantity: 10, total_buy_amount: 1000, avg_buy_price: 100 };
    const oversell = computeNextHoldingState(current, '005930', '매도', 11, 1100, false, false);
    assert.ok(oversell.error);

    const exactFullSell = computeNextHoldingState(current, '005930', '매도', 10, 1200, false, false);
    assert.equal(exactFullSell.error, undefined);
    assert.equal(exactFullSell.exists, false);
});

test('전량 매도 후 매도 기록 삭제 시 매입원금·평균단가 완벽 복원', () => {
    const buyLog = { trade_id: 1, trade_date: '2027-01-01', trade_type: '매수', quantity: 10, settle_amount: 1000 };
    const sellLog = { trade_id: 2, trade_date: '2027-01-02', trade_type: '매도', quantity: 10, settle_amount: 1200 };

    // 전량 매도 직후 holdings 테이블에는 행이 없음(currentHolding = null)
    const recomputed = recomputeHoldingWithBaseline({
        currentHolding: null,
        logsBefore: [buyLog, sellLog],
        logsAfter: [buyLog],
        isUsd: false
    });

    assert.equal(recomputed.ok, true);
    assert.equal(recomputed.state.exists, true);
    assert.equal(recomputed.state.quantity, 10);
    assert.equal(recomputed.state.total_buy_amount, 1000);
    assert.equal(recomputed.state.avg_buy_price, 100);
});

test('초기 시드 보유분(baseline)이 있는 계좌에서 추가 매수 삭제 시 원금 보존', () => {
    const addedBuy = { trade_id: 10, trade_date: '2027-01-05', trade_type: '매수', quantity: 10, settle_amount: 600000 };
    const currentHolding = { quantity: 110, total_buy_amount: 5600000, avg_buy_price: 50909 };

    const recomputed = recomputeHoldingWithBaseline({
        currentHolding,
        logsBefore: [addedBuy],
        logsAfter: [],
        isUsd: false
    });

    assert.equal(recomputed.ok, true);
    assert.equal(recomputed.state.exists, true);
    assert.equal(recomputed.state.quantity, 100);
    assert.equal(recomputed.state.total_buy_amount, 5000000);
    assert.equal(recomputed.state.avg_buy_price, 50000);
});

test('과거 매수 삭제로 이후 매도가 초과 매도가 되는 경우 차단', () => {
    const buy1 = { trade_id: 1, trade_date: '2027-01-01', trade_type: '매수', quantity: 10, settle_amount: 1000 };
    const sell1 = { trade_id: 2, trade_date: '2027-01-02', trade_type: '매도', quantity: 8, settle_amount: 960 };
    const currentHolding = { quantity: 2, total_buy_amount: 200, avg_buy_price: 100 };

    const recomputed = recomputeHoldingWithBaseline({
        currentHolding,
        logsBefore: [buy1, sell1],
        logsAfter: [sell1],
        isUsd: false
    });

    assert.equal(recomputed.ok, false);
    assert.ok(recomputed.error);
});

test('USD 소수점 수량 및 현금 증감 반올림 계산', () => {
    assert.equal(calculateDeltaCash('매수', 123.456, 0.25, true), -123.71);
    assert.equal(calculateDeltaCash('매도', 200.5, 0.15, true), 200.35);

    const replayed = replayHoldingFromLogs([
        { trade_id: 1, trade_date: '2027-01-01', trade_type: '매수', quantity: 1.5, settle_amount: 150.00 },
        { trade_id: 2, trade_date: '2027-01-02', trade_type: '매수', quantity: 0.5, settle_amount: 60.00 },
        { trade_id: 3, trade_date: '2027-01-03', trade_type: '매도', quantity: 0.5, settle_amount: 65.00 }
    ], { isUsd: true });

    assert.equal(replayed.ok, true);
    assert.equal(replayed.state.quantity, 1.5);
    assert.equal(replayed.state.total_buy_amount, 157.5);
    assert.equal(replayed.state.avg_buy_price, 105);
});

test('SESSION_SECRET 누락·공백 시 발급·검증 모두 500 AUTH_CONFIG_ERROR로 중단 (다른 시크릿 폴백 차단)', async () => {
    const envOnlyOtherSecrets = {
        AUTH_SECRET: 'other-auth-secret',
        CRON_SECRET: 'other-cron-secret',
        JWT_SECRET: 'other-jwt-secret'
    };

    await assert.rejects(
        () => createSignedSessionToken({ user_id: 'workerant01' }, envOnlyOtherSecrets, 3600),
        (err) => err instanceof SessionConfigError && err.status === 500 && err.code === AUTH_CONFIG_ERROR_CODE
    );

    await assert.rejects(
        () => createSignedSessionToken({ user_id: 'workerant01' }, { SESSION_SECRET: '   ' }, 3600),
        (err) => err instanceof SessionConfigError && err.status === 500 && err.code === AUTH_CONFIG_ERROR_CODE
    );

    const verifyMissing = await verifySession(makeRequestWithCookie('auth_token=abc.def'), envOnlyOtherSecrets);
    assert.equal(verifyMissing.valid, false);
    assert.equal(verifyMissing.status, 500);
    assert.equal(verifyMissing.code, AUTH_CONFIG_ERROR_CODE);

    const verifyBlank = await verifySession(makeRequestWithCookie(''), { SESSION_SECRET: '   ' });
    assert.equal(verifyBlank.valid, false);
    assert.equal(verifyBlank.status, 500);
    assert.equal(verifyBlank.code, AUTH_CONFIG_ERROR_CODE);
});

test('과거 날짜 매수 추가 시 시간순 원장 재생 결과(16주, 3,200원, 평단 200원) 검증', () => {
    const logs = [
        { trade_id: 1, trade_date: '2027-01-01', trade_type: '매수', quantity: 10, settle_amount: 1000 },
        { trade_id: 2, trade_date: '2027-01-02', trade_type: '매도', quantity: 4, settle_amount: 480 },
        { trade_id: Number.MAX_SAFE_INTEGER, trade_date: '2027-01-01', trade_type: '매수', quantity: 10, settle_amount: 3000 }
    ];
    const replayed = replayHoldingFromLogs(logs, { isUsd: false, strict: true });
    assert.equal(replayed.ok, true);
    assert.equal(replayed.state.quantity, 16);
    assert.equal(replayed.state.total_buy_amount, 3200);
    assert.equal(replayed.state.avg_buy_price, 200);
});

test('명시적 기초잔고(baseline) 보존 시 일부·전량 매도 삭제 및 익일 매수 정합성 검증', () => {
    const baseline = { quantity: 10, total_buy_amount: 1000 };
    const sell4 = { trade_id: 10, trade_date: '2027-01-02', trade_type: '매도', quantity: 4, settle_amount: 480 };
    const buy1 = { trade_id: 11, trade_date: '2027-01-03', trade_type: '매수', quantity: 1, settle_amount: 100 };

    // 일부 매도 후 삭제 -> 기초잔고 10주·1,000원 복원
    const afterDeletePartial = replayHoldingFromLogs([], { isUsd: false, baseline, strict: true });
    assert.equal(afterDeletePartial.ok, true);
    assert.equal(afterDeletePartial.state.quantity, 10);
    assert.equal(afterDeletePartial.state.total_buy_amount, 1000);

    // 일부 매도 후 익일 1주 매수 -> 7주·700원 (3주 회귀 방지)
    const afterNextBuy = replayHoldingFromLogs([sell4, buy1], { isUsd: false, baseline, strict: true });
    assert.equal(afterNextBuy.ok, true);
    assert.equal(afterNextBuy.state.quantity, 7);
    assert.equal(afterNextBuy.state.total_buy_amount, 700);
    assert.equal(afterNextBuy.state.avg_buy_price, 100);

    // 전량 매도 후 삭제 -> 기초잔고 10주·1,000원 복원
    const afterDeleteFull = replayHoldingFromLogs([], { isUsd: false, baseline, strict: true });
    assert.equal(afterDeleteFull.ok, true);
    assert.equal(afterDeleteFull.state.quantity, 10);
    assert.equal(afterDeleteFull.state.total_buy_amount, 1000);
});

test('최초 매수 이전 날짜 매도 차단 및 같은 날짜 trade_id 보조 정렬 검증', () => {
    const earlySell = replayHoldingFromLogs([
        { trade_id: 1, trade_date: '2027-01-02', trade_type: '매수', quantity: 10, settle_amount: 1000 },
        { trade_id: 2, trade_date: '2027-01-01', trade_type: '매도', quantity: 1, settle_amount: 120 }
    ], { isUsd: false, strict: true });
    assert.equal(earlySell.ok, false);

    // 같은 날짜에 trade_id 1(매수) -> trade_id 2(매도) 순서는 허용
    const sameDayOk = replayHoldingFromLogs([
        { trade_id: 2, trade_date: '2027-01-01', trade_type: '매도', quantity: 4, settle_amount: 480 },
        { trade_id: 1, trade_date: '2027-01-01', trade_type: '매수', quantity: 10, settle_amount: 1000 }
    ], { isUsd: false, strict: true });
    assert.equal(sameDayOk.ok, true);
    assert.equal(sameDayOk.state.quantity, 6);
    assert.equal(sameDayOk.state.total_buy_amount, 600);
});

test('두벌식 한영 변환 및 SHA-256 해시 일관성', async () => {
    assert.equal(convertKorToEngKey('한글123'), 'gksrmf123');
    const h1 = await hashPassword('gksrmf123');
    const h2 = await hashPassword(convertKorToEngKey('한글123'));
    assert.equal(h1, h2);
    assert.equal(h1.length, 64);
});
