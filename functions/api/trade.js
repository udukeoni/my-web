// functions/api/trade.js
import { getUsdKrwRate } from '../_utils/quotes.js';
import { requireAuthenticatedUser, jsonResponse } from '../_utils/auth.js';
import {
    calculateDeltaCash,
    computeNextHoldingState,
    isHoldingTicker,
    recomputeHoldingWithBaseline,
    roundQty,
    validateTradeInput
} from '../_utils/trade-engine.js';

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

async function getAccountInfoAndVerifyOwner(db, accountId, actor) {
    if (!db || !accountId) {
        return { ok: false, status: 400, error: '유효한 계좌 ID가 필요합니다.' };
    }
    const acc = await db.prepare(
        "SELECT account_id, account_type, COALESCE(user_id, 'antmaster84') AS owner_id FROM accounts WHERE account_id = ?"
    ).bind(accountId).first();

    if (!acc) {
        return { ok: false, status: 404, error: '존재하지 않는 계좌입니다.' };
    }

    if (!actor.isAdmin && acc.owner_id !== actor.user.user_id) {
        return { ok: false, status: 403, error: '본인 소유의 계좌만 거래를 등록/수정/삭제할 수 있습니다.' };
    }

    const raw = String(acc.account_type || '').trim();
    const isUsd = raw === '해외주식' || raw === '해외주식계좌';
    return { ok: true, account: acc, isUsd };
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

async function fetchBuySellLogs(db, accountId, ticker) {
    const res = await db.prepare(`
        SELECT trade_id, trade_date, trade_type, quantity, settle_amount
        FROM trade_logs
        WHERE account_id = ? AND ticker = ? AND trade_type IN ('매수', '매도')
        ORDER BY trade_date ASC, trade_id ASC
    `).bind(accountId, ticker).all();
    return res.results || [];
}

// -------------------------------------------------------------
// 1. 신규 거래내역 등록 (POST)
// -------------------------------------------------------------
export async function onRequestPost(context) {
    const { request, env } = context;

    const actor = await requireAuthenticatedUser(context);
    if (!actor.ok) {
        return jsonResponse({ success: false, error: actor.error }, actor.status);
    }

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

        const validation = validateTradeInput({
            trade_date,
            account_id,
            trade_type,
            ticker,
            quantity,
            unit_price,
            settle_amount,
            tax
        });
        if (!validation.ok) {
            return jsonResponse({ success: false, error: validation.error }, 400);
        }

        const accCheck = await getAccountInfoAndVerifyOwner(db, account_id, actor);
        if (!accCheck.ok) {
            return jsonResponse({ success: false, error: accCheck.error }, accCheck.status);
        }

        await ensureTradeLogsFxRateColumn(db);
        const usdAcc = accCheck.isUsd;
        const resolvedFxRate = await resolveTradeFxRate(db, context, usdAcc, fx_rate);
        const deltaCash = calculateDeltaCash(trade_type, settle_amount, tax, usdAcc);
        const statements = [];

        // 0) 종목 잔고(holdings) 사전 검증 및 다음 상태 계산 (초과 매도·미보유 매도 즉시 차단)
        let holdingStmt = null;
        if (isHoldingTicker(ticker) && ['매수', '매도'].includes(trade_type)) {
            const current = await db.prepare("SELECT * FROM holdings WHERE account_id = ? AND ticker = ?")
                .bind(account_id, ticker)
                .first();
            const nextState = computeNextHoldingState(current, ticker, trade_type, quantity, settle_amount, false, usdAcc);
            if (nextState && nextState.error) {
                return jsonResponse({ success: false, error: nextState.error }, 400);
            }
            holdingStmt = buildHoldingStatement(db, account_id, ticker, current, nextState);
        }

        // 💡 [신규 종목 마스터 자동 추가] assets 테이블에 없는 종목이면 자동 등록하여 외래키 오류 방지
        if (isHoldingTicker(ticker)) {
            const existingAsset = await db.prepare("SELECT ticker FROM assets WHERE ticker = ?").bind(ticker).first();
            if (!existingAsset) {
                const displayName = String(stock_name || '').trim() || ticker;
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
        `).bind(trade_date, account_id, trade_type, ticker, roundQty(quantity), Number(unit_price) || 0, Number(settle_amount) || 0, Number(tax) || 0, memo || '', resolvedFxRate));

        // 2) 계좌 예수금 반영 (실제 빠져나간 금액 = settle + tax)
        statements.push(db.prepare(
            usdAcc
                ? "UPDATE accounts SET cash_balance = ROUND(cash_balance + ?, 2) WHERE account_id = ?"
                : "UPDATE accounts SET cash_balance = cash_balance + ? WHERE account_id = ?"
        ).bind(deltaCash, account_id));

        // 3) 종목 잔고(holdings) 반영 (순수 매입원금 = settle)
        if (holdingStmt) statements.push(holdingStmt);

        await db.batch(statements);

        return jsonResponse({ success: true, message: "등록 완료" }, 200);

    } catch (err) {
        return jsonResponse({ success: false, error: err.message }, 500);
    }
}

// -------------------------------------------------------------
// 2. 거래내역 수정 (PUT) - 거래원장 시간순 재계산으로 원가 정합성 보장
// -------------------------------------------------------------
export async function onRequestPut(context) {
    const { request, env } = context;

    const actor = await requireAuthenticatedUser(context);
    if (!actor.ok) {
        return jsonResponse({ success: false, error: actor.error }, actor.status);
    }

    try {
        const db = env.DB;
        const body = await request.json();
        const {
            trade_id,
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

        if (!trade_id) {
            return jsonResponse({ success: false, error: "수정할 trade_id가 없습니다." }, 400);
        }

        if (Number(trade_id) <= BASE_FIXED_TRADE_ID) {
            return jsonResponse({ success: false, error: "초기 고정 데이터는 수정할 수 없습니다." }, 403);
        }

        const validation = validateTradeInput({
            trade_date,
            account_id,
            trade_type,
            ticker,
            quantity,
            unit_price,
            settle_amount,
            tax
        });
        if (!validation.ok) {
            return jsonResponse({ success: false, error: validation.error }, 400);
        }

        await ensureTradeLogsFxRateColumn(db);
        const oldLog = await db.prepare("SELECT * FROM trade_logs WHERE trade_id = ?").bind(trade_id).first();
        if (!oldLog) {
            return jsonResponse({ success: false, error: "해당 거래내역을 찾을 수 없습니다." }, 404);
        }

        const oldAccCheck = await getAccountInfoAndVerifyOwner(db, oldLog.account_id, actor);
        if (!oldAccCheck.ok) {
            return jsonResponse({ success: false, error: oldAccCheck.error }, oldAccCheck.status);
        }
        const newAccCheck = (oldLog.account_id === account_id)
            ? oldAccCheck
            : await getAccountInfoAndVerifyOwner(db, account_id, actor);
        if (!newAccCheck.ok) {
            return jsonResponse({ success: false, error: newAccCheck.error }, newAccCheck.status);
        }

        const oldUsd = oldAccCheck.isUsd;
        const newUsd = newAccCheck.isUsd;
        const statements = [];

        // 💡 [신규 종목 마스터 자동 추가]
        if (isHoldingTicker(ticker)) {
            const existingAsset = await db.prepare("SELECT ticker FROM assets WHERE ticker = ?").bind(ticker).first();
            if (!existingAsset) {
                const displayName = String(stock_name || '').trim() || ticker;
                const initialPrice = Number(unit_price) || 0;
                statements.push(
                    db.prepare("INSERT INTO assets (ticker, asset_name, sector, current_price) VALUES (?, ?, '기타', ?)")
                        .bind(ticker, displayName, initialPrice)
                );
            }
        }

        const preservedFx = (oldLog.trade_date === trade_date && Number(oldLog.fx_rate) > 0) ? Number(oldLog.fx_rate) : null;
        const resolvedFxRate = await resolveTradeFxRate(db, context, newUsd, fx_rate, preservedFx);

        const updatedLogObj = {
            trade_id: Number(trade_id),
            trade_date,
            trade_type,
            quantity: roundQty(quantity),
            settle_amount: Number(settle_amount) || 0
        };

        // 영향받는 (account_id, ticker) 쌍별로 거래원장 시간순 재계산
        const samePair = oldLog.account_id === account_id && oldLog.ticker === ticker;
        const holdingStmts = [];

        if (samePair) {
            if (isHoldingTicker(ticker) && (['매수', '매도'].includes(oldLog.trade_type) || ['매수', '매도'].includes(trade_type))) {
                const currentHolding = await db.prepare("SELECT * FROM holdings WHERE account_id = ? AND ticker = ?")
                    .bind(account_id, ticker)
                    .first();
                const logsBefore = await fetchBuySellLogs(db, account_id, ticker);
                const logsAfter = logsBefore.filter(l => Number(l.trade_id) !== Number(trade_id));
                if (['매수', '매도'].includes(trade_type)) {
                    logsAfter.push(updatedLogObj);
                }
                const recomputed = recomputeHoldingWithBaseline({
                    currentHolding,
                    logsBefore,
                    logsAfter,
                    isUsd: newUsd
                });
                if (!recomputed.ok) {
                    return jsonResponse({ success: false, error: recomputed.error }, 400);
                }
                const stmt = buildHoldingStatement(db, account_id, ticker, currentHolding, recomputed.state);
                if (stmt) holdingStmts.push(stmt);
            }
        } else {
            // 이전 (account_id, ticker) 에서 거래 제거 후 재계산
            if (isHoldingTicker(oldLog.ticker) && ['매수', '매도'].includes(oldLog.trade_type)) {
                const oldCurrent = await db.prepare("SELECT * FROM holdings WHERE account_id = ? AND ticker = ?")
                    .bind(oldLog.account_id, oldLog.ticker)
                    .first();
                const oldLogsBefore = await fetchBuySellLogs(db, oldLog.account_id, oldLog.ticker);
                const oldLogsAfter = oldLogsBefore.filter(l => Number(l.trade_id) !== Number(trade_id));
                const oldRecomputed = recomputeHoldingWithBaseline({
                    currentHolding: oldCurrent,
                    logsBefore: oldLogsBefore,
                    logsAfter: oldLogsAfter,
                    isUsd: oldUsd
                });
                if (!oldRecomputed.ok) {
                    return jsonResponse({ success: false, error: oldRecomputed.error }, 400);
                }
                const stmt = buildHoldingStatement(db, oldLog.account_id, oldLog.ticker, oldCurrent, oldRecomputed.state);
                if (stmt) holdingStmts.push(stmt);
            }

            // 새 (account_id, ticker) 에 거래 추가 후 재계산
            if (isHoldingTicker(ticker) && ['매수', '매도'].includes(trade_type)) {
                const newCurrent = await db.prepare("SELECT * FROM holdings WHERE account_id = ? AND ticker = ?")
                    .bind(account_id, ticker)
                    .first();
                const newLogsBefore = await fetchBuySellLogs(db, account_id, ticker);
                const newLogsAfter = [...newLogsBefore, updatedLogObj];
                const newRecomputed = recomputeHoldingWithBaseline({
                    currentHolding: newCurrent,
                    logsBefore: newLogsBefore,
                    logsAfter: newLogsAfter,
                    isUsd: newUsd
                });
                if (!newRecomputed.ok) {
                    return jsonResponse({ success: false, error: newRecomputed.error }, 400);
                }
                const stmt = buildHoldingStatement(db, account_id, ticker, newCurrent, newRecomputed.state);
                if (stmt) holdingStmts.push(stmt);
            }
        }

        // --- [STEP 1] 이전 데이터 예수금 효과 제거 (Rollback) ---
        const oldDelta = calculateDeltaCash(oldLog.trade_type, oldLog.settle_amount, oldLog.fee, oldUsd);
        statements.push(db.prepare(
            oldUsd
                ? "UPDATE accounts SET cash_balance = ROUND(cash_balance - ?, 2) WHERE account_id = ?"
                : "UPDATE accounts SET cash_balance = cash_balance - ? WHERE account_id = ?"
        ).bind(oldDelta, oldLog.account_id));

        // --- [STEP 2] 새로운 데이터 예수금 효과 반영 ---
        const newDelta = calculateDeltaCash(trade_type, settle_amount, tax, newUsd);
        statements.push(db.prepare(
            newUsd
                ? "UPDATE accounts SET cash_balance = ROUND(cash_balance + ?, 2) WHERE account_id = ?"
                : "UPDATE accounts SET cash_balance = cash_balance + ? WHERE account_id = ?"
        ).bind(newDelta, account_id));

        // --- [STEP 3] 재계산된 holdings 반영 ---
        holdingStmts.forEach(s => statements.push(s));

        // --- [STEP 4] 로그 수정 ---
        statements.push(db.prepare(`
            UPDATE trade_logs
            SET trade_date = ?, account_id = ?, trade_type = ?, ticker = ?, quantity = ?, unit_price = ?, settle_amount = ?, fee = ?, memo = ?, fx_rate = ?
            WHERE trade_id = ?
        `).bind(trade_date, account_id, trade_type, ticker, roundQty(quantity), Number(unit_price) || 0, Number(settle_amount) || 0, Number(tax) || 0, memo || '', resolvedFxRate, trade_id));

        await db.batch(statements);

        return jsonResponse({ success: true, message: "수정 완료" }, 200);

    } catch (err) {
        return jsonResponse({ success: false, error: err.message }, 500);
    }
}

// -------------------------------------------------------------
// 3. 거래내역 삭제 (DELETE) - 거래원장 시간순 재계산으로 전량 매도 취소 시 원금 완벽 복원
// -------------------------------------------------------------
export async function onRequestDelete(context) {
    const { request, env } = context;

    const actor = await requireAuthenticatedUser(context);
    if (!actor.ok) {
        return jsonResponse({ success: false, error: actor.error }, actor.status);
    }

    try {
        const db = env.DB;
        const url = new URL(request.url);
        const trade_id = url.searchParams.get('id');

        if (!trade_id) {
            return jsonResponse({ success: false, error: "삭제할 id 파라미터가 없습니다." }, 400);
        }

        const targetLog = await db.prepare("SELECT * FROM trade_logs WHERE trade_id = ?").bind(trade_id).first();
        if (!targetLog) {
            return jsonResponse({ success: false, error: "삭제할 내역이 존재하지 않습니다." }, 404);
        }

        const accCheck = await getAccountInfoAndVerifyOwner(db, targetLog.account_id, actor);
        if (!accCheck.ok) {
            return jsonResponse({ success: false, error: accCheck.error }, accCheck.status);
        }

        const targetUsd = accCheck.isUsd;
        const statements = [];

        // 0) 종목 잔고(holdings) 시간순 재계산 (전량 매도 취소 시 매입원금·평균단가 완벽 복원)
        let holdingStmt = null;
        if (isHoldingTicker(targetLog.ticker) && ['매수', '매도'].includes(targetLog.trade_type)) {
            const currentHolding = await db.prepare("SELECT * FROM holdings WHERE account_id = ? AND ticker = ?")
                .bind(targetLog.account_id, targetLog.ticker)
                .first();
            const logsBefore = await fetchBuySellLogs(db, targetLog.account_id, targetLog.ticker);
            const logsAfter = logsBefore.filter(l => Number(l.trade_id) !== Number(trade_id));
            const recomputed = recomputeHoldingWithBaseline({
                currentHolding,
                logsBefore,
                logsAfter,
                isUsd: targetUsd
            });
            if (!recomputed.ok) {
                return jsonResponse({ success: false, error: recomputed.error }, 400);
            }
            holdingStmt = buildHoldingStatement(db, targetLog.account_id, targetLog.ticker, currentHolding, recomputed.state);
        }

        // 1) 예수금 원상복구
        const appliedDelta = calculateDeltaCash(targetLog.trade_type, targetLog.settle_amount, targetLog.fee, targetUsd);
        statements.push(db.prepare(
            targetUsd
                ? "UPDATE accounts SET cash_balance = ROUND(cash_balance - ?, 2) WHERE account_id = ?"
                : "UPDATE accounts SET cash_balance = cash_balance - ? WHERE account_id = ?"
        ).bind(appliedDelta, targetLog.account_id));

        // 2) 종목 잔고 반영
        if (holdingStmt) statements.push(holdingStmt);

        // 3) 로그 삭제
        statements.push(db.prepare("DELETE FROM trade_logs WHERE trade_id = ?").bind(trade_id));

        await db.batch(statements);

        return jsonResponse({ success: true, message: "삭제 완료" }, 200);

    } catch (err) {
        return jsonResponse({ success: false, error: err.message }, 500);
    }
}
