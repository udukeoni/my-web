// functions/api/trade.js
import { getUsdKrwRate } from '../_utils/quotes.js';

const BASE_FIXED_TRADE_ID = 0; // 초기화
let tradeLogsFxRateReady = false;

async function ensureTradeLogsFxRateColumn(db) {
    if (tradeLogsFxRateReady || !db) return;
    try {
        const info = await db.prepare("PRAGMA table_info(trade_logs)").all();
        const cols = new Set((info.results || []).map(r => String(r.name || '').trim()));
        if (!cols.has('fx_rate')) {
            await db.prepare("ALTER TABLE trade_logs ADD COLUMN fx_rate REAL").run();
        }
        tradeLogsFxRateReady = true;
    } catch (err) {
        if (String(err?.message || '').toLowerCase().includes('duplicate column')) {
            tradeLogsFxRateReady = true;
            return;
        }
        throw err;
    }
}

async function resolveTradeFxRate(db, context, isUsd, rawFxRate, fallbackFxRate = null) {
    if (!isUsd) return null;
    const parsed = Number(rawFxRate);
    if (Number.isFinite(parsed) && parsed > 0) {
        return Number(parsed.toFixed(2));
    }
    const fallbackParsed = Number(fallbackFxRate);
    if (Number.isFinite(fallbackParsed) && fallbackParsed > 0) {
        return Number(fallbackParsed.toFixed(2));
    }
    try {
        const fxObj = await getUsdKrwRate({ db, force: false, ttlSec: 60, ctx: context });
        if (fxObj && Number(fxObj.rate) > 0) {
            return Number(Number(fxObj.rate).toFixed(2));
        }
    } catch (_) {}
    return null;
}

async function isUsdAccount(db, accountId) {
    if (!db || !accountId) return false;
    const acc = await db.prepare("SELECT account_type FROM accounts WHERE account_id = ?").bind(accountId).first();
    const raw = String(acc?.account_type || '').trim();
    return raw === '해외주식' || raw === '해외주식계좌';
}

// 자산 증감(현금 흐름) 계산 함수
function calculateDeltaCash(tradeType, settleAmount, tax, isUsd = false) {
    const settle = Number(settleAmount) || 0;
    const fee = Number(tax) || 0;
    const roundVal = (v) => isUsd ? Number(v.toFixed(2)) : Math.round(v);

    // [+] 유입: 분배금, 배당금, 이자, 입금, 매도 -> 정산금액 - 세금
    if (['분배금', '배당금', '이자', '입금', '매도'].includes(tradeType)) {
        return roundVal(settle - fee);
    }
    // [-] 유출: 출금, 매수 -> -(정산금액 + 세금)
    if (['출금', '매수'].includes(tradeType)) {
        return roundVal(-(settle + fee));
    }
    return 0;
}

function computeNextHoldingState(current, ticker, tradeType, qty, settleAmount, isRollback = false, isUsd = false) {
    // 현금성 자산이나 이자는 holdings 테이블 관리 대상이 아님
    if (['CASH', 'INTEREST'].includes(ticker)) return null;
    if (!['매수', '매도'].includes(tradeType)) return null;

    const q = Number(Number(qty || 0).toFixed(6));
    const settle = Number(settleAmount) || 0;
    const roundQty = (v) => Number(Number(v || 0).toFixed(6));
    const roundAmt = (v) => isUsd ? Number(Number(v || 0).toFixed(2)) : Math.round(Number(v || 0));
    const roundAvg = (v) => isUsd ? Number(Number(v || 0).toFixed(4)) : Math.round(Number(v || 0));

    // 💡 [핵심 계산식 수정]
    // settleAmount(정산금액)는 순수 체결금액(수량 × 단가)이므로
    // holdings의 매입원가(total_buy_amount)에는 세금을 더하지 않고 순수 settle만 누적합니다.
    const cost = settle;

    // 매수 거래 (Rollback이 아니면 추가, Rollback이면 차감)
    if (tradeType === '매수') {
        const factor = isRollback ? -1 : 1;
        const finalQty = roundQty((current ? current.quantity : 0) + (q * factor));
        const finalTotalBuy = roundAmt((current ? current.total_buy_amount : 0) + (cost * factor));

        if (finalQty <= 0) {
            return { exists: false };
        }

        const finalAvgPrice = roundAvg(finalTotalBuy / finalQty);
        return {
            exists: true,
            quantity: finalQty,
            total_buy_amount: finalTotalBuy,
            avg_buy_price: finalAvgPrice
        };
    }

    // 매도 거래 (Rollback이 아니면 차감, Rollback이면 추가)
    if (tradeType === '매도') {
        if (!current && !isRollback) return null; // 잔고 없는데 매도는 이론상 불가

        const factor = isRollback ? 1 : -1;

        // 매도 시에는 '평균단가'는 유지하고, 수량과 그에 비례하는 '매입원금'만 차감함
        // Rollback 시에는 반대로 수량과 원금을 다시 더해줌
        const currentAvgPrice = current && current.quantity > 0 ? (current.total_buy_amount / current.quantity) : 0;
        const costBasisOfSold = roundAmt(currentAvgPrice * q);

        const finalQty = roundQty((current ? current.quantity : 0) + (q * factor));
        const finalTotalBuy = roundAmt((current ? current.total_buy_amount : 0) + (costBasisOfSold * factor));

        if (finalQty <= 0 && !isRollback) {
            return { exists: false };
        }

        const finalAvgPrice = finalQty > 0 ? roundAvg(finalTotalBuy / finalQty) : (current ? current.avg_buy_price : 0);
        return {
            exists: true,
            quantity: finalQty,
            total_buy_amount: finalTotalBuy,
            avg_buy_price: finalAvgPrice
        };
    }

    return null;
}

function buildHoldingStatement(db, accountId, ticker, initialCurrent, nextState) {
    if (!nextState) return null;

    if (!nextState.exists) {
        if (!initialCurrent) return null;
        return db.prepare("DELETE FROM holdings WHERE account_id = ? AND ticker = ?").bind(accountId, ticker);
    }

    if (!initialCurrent) {
        return db.prepare("INSERT INTO holdings (account_id, ticker, quantity, total_buy_amount, avg_buy_price) VALUES (?, ?, ?, ?, ?)")
            .bind(accountId, ticker, nextState.quantity, nextState.total_buy_amount, nextState.avg_buy_price);
    }

    return db.prepare("UPDATE holdings SET quantity = ?, total_buy_amount = ?, avg_buy_price = ? WHERE account_id = ? AND ticker = ?")
        .bind(nextState.quantity, nextState.total_buy_amount, nextState.avg_buy_price, accountId, ticker);
}

/**
 * 종목 잔고(holdings) 업데이트 로직
 * @param {object} db D1
 * @param {string} accountId 계좌ID
 * @param {string} ticker 종목코드
 * @param {string} tradeType 거래구분
 * @param {number} qty 수량
 * @param {number} settleAmount 정산금액 (순수 매수 체결금액)
 * @param {number} fee 세금/수수료
 * @param {boolean} isRollback 역산 여부 (삭제나 수정 시 이전 데이터 효과 제거용)
 */
async function updateHoldingBalance(db, accountId, ticker, tradeType, qty, settleAmount, fee, isRollback = false, isUsd = false) {
    if (['CASH', 'INTEREST'].includes(ticker)) return null;
    if (!['매수', '매도'].includes(tradeType)) return null;

    // 1. 현재 잔고 확인
    const current = await db.prepare("SELECT * FROM holdings WHERE account_id = ? AND ticker = ?")
        .bind(accountId, ticker)
        .first();

    const nextState = computeNextHoldingState(current, ticker, tradeType, qty, settleAmount, isRollback, isUsd);
    return buildHoldingStatement(db, accountId, ticker, current, nextState);
}

// -------------------------------------------------------------
// 1. 신규 거래내역 등록 (POST)
// -------------------------------------------------------------
export async function onRequestPost(context) {
    const { request, env } = context;

    try {
        const db = env.DB;
        const body = await request.json();

        const {
            trade_date,
            account_id,
            trade_type,
            ticker,
            stock_name = '',
            quantity = 0,
            unit_price = 0,
            settle_amount = 0,
            tax = 0,
            memo = '',
            fx_rate = null
        } = body;

        if (!trade_date || !account_id || !trade_type || !ticker) {
            return new Response(JSON.stringify({ success: false, error: "필수 항목 누락" }), { status: 400 });
        }

        await ensureTradeLogsFxRateColumn(db);
        const usdAcc = await isUsdAccount(db, account_id);
        const resolvedFxRate = await resolveTradeFxRate(db, context, usdAcc, fx_rate);
        const deltaCash = calculateDeltaCash(trade_type, settle_amount, tax, usdAcc);
        const statements = [];

        // 💡 [신규 종목 마스터 자동 추가] assets 테이블에 없는 종목이면 자동 등록하여 외래키 오류 방지
        if (ticker !== 'CASH' && ticker !== 'INTEREST') {
            const existingAsset = await db.prepare("SELECT ticker FROM assets WHERE ticker = ?").bind(ticker).first();
            if (!existingAsset) {
                const displayName = stock_name.trim() || ticker;
                const initialPrice = Number(unit_price) || 0;
                statements.push(
                    db.prepare("INSERT INTO assets (ticker, asset_name, sector, current_price) VALUES (?, ?, '기타', ?)")
                        .bind(ticker, displayName, initialPrice)
                );
            }
        }

        // 1) 거래 로그 기록
        statements.push(db.prepare(`
            INSERT INTO trade_logs (trade_date, account_id, trade_type, ticker, quantity, unit_price, settle_amount, fee, memo, fx_rate)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).bind(trade_date, account_id, trade_type, ticker, Number(Number(quantity || 0).toFixed(6)), Number(unit_price) || 0, Number(settle_amount) || 0, Number(tax) || 0, memo || '', resolvedFxRate));

        // 2) 계좌 예수금 반영 (실제 빠져나간 금액 = settle + tax)
        statements.push(db.prepare(
            usdAcc
                ? "UPDATE accounts SET cash_balance = ROUND(cash_balance + ?, 2) WHERE account_id = ?"
                : "UPDATE accounts SET cash_balance = cash_balance + ? WHERE account_id = ?"
        ).bind(deltaCash, account_id));

        // 3) 종목 잔고(holdings) 반영 (순수 매입원금 = settle)
        const holdingStmt = await updateHoldingBalance(db, account_id, ticker, trade_type, quantity, settle_amount, tax, false, usdAcc);
        if (holdingStmt) statements.push(holdingStmt);

        await db.batch(statements);

        return new Response(JSON.stringify({ success: true, message: "등록 완료" }), {
            headers: { "Content-Type": "application/json; charset=UTF-8" }
        });

    } catch (err) {
        return new Response(JSON.stringify({ success: false, error: err.message }), { status: 500 });
    }
}

// -------------------------------------------------------------
// 2. 거래내역 수정 (PUT) - 이전 효과 롤백 후 새 데이터 반영
// -------------------------------------------------------------
export async function onRequestPut(context) {
    const { request, env } = context;

    try {
        const db = env.DB;
        const body = await request.json();
        const { trade_id, trade_date, account_id, trade_type, ticker, stock_name = '', quantity = 0, unit_price = 0, settle_amount = 0, tax = 0, memo = '', fx_rate = null } = body;

        if (!trade_id) {
            return new Response(JSON.stringify({ success: false, error: "수정할 trade_id가 없습니다." }), { status: 400 });
        }

        if (Number(trade_id) <= BASE_FIXED_TRADE_ID) {
            return new Response(JSON.stringify({ success: false, error: "초기 고정 데이터는 수정할 수 없습니다." }), { status: 403 });
        }

        await ensureTradeLogsFxRateColumn(db);
        const oldLog = await db.prepare("SELECT * FROM trade_logs WHERE trade_id = ?").bind(trade_id).first();
        if (!oldLog) {
            return new Response(JSON.stringify({ success: false, error: "해당 거래내역을 찾을 수 없습니다." }), { status: 404 });
        }

        const statements = [];

        // 💡 [신규 종목 마스터 자동 추가]
        if (ticker !== 'CASH' && ticker !== 'INTEREST') {
            const existingAsset = await db.prepare("SELECT ticker FROM assets WHERE ticker = ?").bind(ticker).first();
            if (!existingAsset) {
                const displayName = stock_name.trim() || ticker;
                const initialPrice = Number(unit_price) || 0;
                statements.push(
                    db.prepare("INSERT INTO assets (ticker, asset_name, sector, current_price) VALUES (?, ?, '기타', ?)")
                        .bind(ticker, displayName, initialPrice)
                );
            }
        }

        const oldUsd = await isUsdAccount(db, oldLog.account_id);
        const newUsd = await isUsdAccount(db, account_id);
        const preservedFx = (oldLog.trade_date === trade_date && Number(oldLog.fx_rate) > 0) ? Number(oldLog.fx_rate) : null;
        const resolvedFxRate = await resolveTradeFxRate(db, context, newUsd, fx_rate, preservedFx);

        // --- [STEP 1] 이전 데이터 효과 제거 (Rollback) ---
        const oldDelta = calculateDeltaCash(oldLog.trade_type, oldLog.settle_amount, oldLog.fee, oldUsd);
        statements.push(db.prepare(
            oldUsd
                ? "UPDATE accounts SET cash_balance = ROUND(cash_balance - ?, 2) WHERE account_id = ?"
                : "UPDATE accounts SET cash_balance = cash_balance - ? WHERE account_id = ?"
        ).bind(oldDelta, oldLog.account_id));

        // --- [STEP 2] 새로운 데이터 효과 반영 ---
        const newDelta = calculateDeltaCash(trade_type, settle_amount, tax, newUsd);
        statements.push(db.prepare(
            newUsd
                ? "UPDATE accounts SET cash_balance = ROUND(cash_balance + ?, 2) WHERE account_id = ?"
                : "UPDATE accounts SET cash_balance = cash_balance + ? WHERE account_id = ?"
        ).bind(newDelta, account_id));

        // 동일 계좌/종목 수정 시 batch 실행 전 동일 holdings 행을 중복 조회해 덮어쓰는(이중 차감/가산) 문제 방지
        if (oldLog.account_id === account_id && oldLog.ticker === ticker) {
            const initialCurrent = await db.prepare("SELECT * FROM holdings WHERE account_id = ? AND ticker = ?")
                .bind(account_id, ticker)
                .first();
            const rollbackState = computeNextHoldingState(initialCurrent, oldLog.ticker, oldLog.trade_type, oldLog.quantity, oldLog.settle_amount, true, oldUsd);
            const intermediateState = rollbackState ? (rollbackState.exists ? rollbackState : null) : initialCurrent;
            const applyState = computeNextHoldingState(intermediateState, ticker, trade_type, quantity, settle_amount, false, newUsd);
            const finalState = applyState || rollbackState;
            const holdingStmt = buildHoldingStatement(db, account_id, ticker, initialCurrent, finalState);
            if (holdingStmt) statements.push(holdingStmt);
        } else {
            const rollbackHolding = await updateHoldingBalance(db, oldLog.account_id, oldLog.ticker, oldLog.trade_type, oldLog.quantity, oldLog.settle_amount, oldLog.fee, true, oldUsd);
            if (rollbackHolding) statements.push(rollbackHolding);

            const applyHolding = await updateHoldingBalance(db, account_id, ticker, trade_type, quantity, settle_amount, tax, false, newUsd);
            if (applyHolding) statements.push(applyHolding);
        }

        // --- [STEP 3] 로그 수정 ---
        statements.push(db.prepare(`
            UPDATE trade_logs 
            SET trade_date = ?, account_id = ?, trade_type = ?, ticker = ?, quantity = ?, unit_price = ?, settle_amount = ?, fee = ?, memo = ?, fx_rate = ?
            WHERE trade_id = ?
        `).bind(trade_date, account_id, trade_type, ticker, Number(Number(quantity || 0).toFixed(6)), Number(unit_price) || 0, Number(settle_amount) || 0, Number(tax) || 0, memo || '', resolvedFxRate, trade_id));

        await db.batch(statements);

        return new Response(JSON.stringify({ success: true, message: "수정 완료" }), {
            headers: { "Content-Type": "application/json; charset=UTF-8" }
        });

    } catch (err) {
        return new Response(JSON.stringify({ success: false, error: err.message }), { status: 500 });
    }
}

// -------------------------------------------------------------
// 3. 거래내역 삭제 (DELETE)
// -------------------------------------------------------------
export async function onRequestDelete(context) {
    const { request, env } = context;

    try {
        const db = env.DB;
        const url = new URL(request.url);
        const trade_id = url.searchParams.get('id');

        if (!trade_id) {
            return new Response(JSON.stringify({ success: false, error: "삭제할 id 파라미터가 없습니다." }), { status: 400 });
        }

        const targetLog = await db.prepare("SELECT * FROM trade_logs WHERE trade_id = ?").bind(trade_id).first();
        if (!targetLog) {
            return new Response(JSON.stringify({ success: false, error: "삭제할 내역이 존재하지 않습니다." }), { status: 404 });
        }

        const statements = [];

        const targetUsd = await isUsdAccount(db, targetLog.account_id);

        // 1) 예수금 원상복구
        const appliedDelta = calculateDeltaCash(targetLog.trade_type, targetLog.settle_amount, targetLog.fee, targetUsd);
        statements.push(db.prepare(
            targetUsd
                ? "UPDATE accounts SET cash_balance = ROUND(cash_balance - ?, 2) WHERE account_id = ?"
                : "UPDATE accounts SET cash_balance = cash_balance - ? WHERE account_id = ?"
        ).bind(appliedDelta, targetLog.account_id));

        // 2) 종목 잔고 원상복구 (Rollback)
        const rollbackHolding = await updateHoldingBalance(db, targetLog.account_id, targetLog.ticker, targetLog.trade_type, targetLog.quantity, targetLog.settle_amount, targetLog.fee, true, targetUsd);
        if (rollbackHolding) statements.push(rollbackHolding);

        // 3) 로그 삭제
        statements.push(db.prepare("DELETE FROM trade_logs WHERE trade_id = ?").bind(trade_id));

        await db.batch(statements);

        return new Response(JSON.stringify({ success: true, message: "삭제 완료" }), {
            headers: { "Content-Type": "application/json; charset=UTF-8" }
        });

    } catch (err) {
        return new Response(JSON.stringify({ success: false, error: err.message }), { status: 500 });
    }
}