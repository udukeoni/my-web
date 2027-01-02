// functions/_utils/trade-engine.js
// 거래원장 유효성 검증, 예수금 증감 계산, 보유잔고 순차·시간순 재계산 공용 엔진

export const ALLOWED_TRADE_TYPES = new Set([
    '매수',
    '매도',
    '분배금',
    '배당금',
    '이자',
    '입금',
    '출금'
]);

const QTY_EPSILON = 1e-6;

export function roundQty(v) {
    return Number(Number(v || 0).toFixed(6));
}

export function roundAmt(v, isUsd = false) {
    return isUsd ? Number(Number(v || 0).toFixed(2)) : Math.round(Number(v || 0));
}

export function roundAvg(v, isUsd = false) {
    return isUsd ? Number(Number(v || 0).toFixed(4)) : Math.round(Number(v || 0));
}

export function isHoldingTicker(ticker) {
    const t = String(ticker || '').trim();
    return Boolean(t) && t !== 'CASH' && t !== 'INTEREST';
}

/**
 * 거래 입력값 기본 유효성 검증
 */
export function validateTradeInput({
    trade_date,
    account_id,
    trade_type,
    ticker,
    quantity = 0,
    unit_price = 0,
    settle_amount = 0,
    tax = 0
}) {
    if (!trade_date || !account_id || !trade_type || !ticker) {
        return { ok: false, error: '필수 항목(거래일, 계좌, 거래구분, 종목)이 누락되었습니다.' };
    }

    if (!ALLOWED_TRADE_TYPES.has(String(trade_type).trim())) {
        return { ok: false, error: `지원하지 않는 거래구분입니다: ${trade_type}` };
    }

    const q = Number(quantity);
    const p = Number(unit_price);
    const s = Number(settle_amount);
    const t = Number(tax);

    if (!Number.isFinite(q) || q < 0) {
        return { ok: false, error: '거래 수량은 0 이상의 숫자여야 합니다.' };
    }
    if (!Number.isFinite(p) || p < 0) {
        return { ok: false, error: '거래 단가는 0 이상의 숫자여야 합니다.' };
    }
    if (!Number.isFinite(s) || s < 0) {
        return { ok: false, error: '정산 금액은 0 이상의 숫자여야 합니다.' };
    }
    if (!Number.isFinite(t) || t < 0) {
        return { ok: false, error: '세금/수수료는 0 이상의 숫자여야 합니다.' };
    }

    if (['매수', '매도'].includes(trade_type) && isHoldingTicker(ticker) && q <= 0) {
        return { ok: false, error: `${trade_type} 거래 수량은 0보다 커야 합니다.` };
    }

    return { ok: true };
}

/**
 * 자산 증감(현금 흐름) 계산 함수
 */
export function calculateDeltaCash(tradeType, settleAmount, tax, isUsd = false) {
    const settle = Number(settleAmount) || 0;
    const fee = Number(tax) || 0;
    const roundVal = (v) => (isUsd ? Number(v.toFixed(2)) : Math.round(v));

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

/**
 * 단일 매수/매도 거래 적용 시 다음 보유잔고 상태 계산 (초과 매도 및 미보유 매도 차단 포함)
 */
export function computeNextHoldingState(current, ticker, tradeType, qty, settleAmount, isRollback = false, isUsd = false) {
    if (!isHoldingTicker(ticker)) return null;
    if (!['매수', '매도'].includes(tradeType)) return null;

    const q = roundQty(qty);
    const cost = Number(settleAmount) || 0;
    const curQty = current ? roundQty(current.quantity) : 0;
    const curBuy = current ? Number(current.total_buy_amount || 0) : 0;

    if (tradeType === '매수') {
        const factor = isRollback ? -1 : 1;
        const finalQty = roundQty(curQty + q * factor);
        const finalTotalBuy = Math.max(0, roundAmt(curBuy + cost * factor, isUsd));

        if (finalQty < -QTY_EPSILON) {
            return {
                error: `보유 수량(${curQty})보다 많은 매수 수량(${q})을 취소할 수 없습니다.`
            };
        }

        if (finalQty <= QTY_EPSILON) {
            return { exists: false, quantity: 0, total_buy_amount: 0, avg_buy_price: 0 };
        }

        const finalAvgPrice = roundAvg(finalTotalBuy / finalQty, isUsd);
        return {
            exists: true,
            quantity: finalQty,
            total_buy_amount: finalTotalBuy,
            avg_buy_price: finalAvgPrice
        };
    }

    if (tradeType === '매도') {
        if (!isRollback) {
            if (!current || curQty <= QTY_EPSILON) {
                return { error: '보유하지 않은 종목은 매도할 수 없습니다.' };
            }
            if (q > curQty + QTY_EPSILON) {
                return {
                    error: `보유 수량(${curQty})을 초과하여 매도할 수 없습니다. (요청 수량: ${q})`
                };
            }
        }

        const factor = isRollback ? 1 : -1;
        const currentAvgPrice = curQty > QTY_EPSILON ? (curBuy / curQty) : 0;
        const costBasisOfSold = roundAmt(currentAvgPrice * q, isUsd);

        const finalQty = roundQty(curQty + q * factor);
        const finalTotalBuy = Math.max(0, roundAmt(curBuy + costBasisOfSold * factor, isUsd));

        if (finalQty <= QTY_EPSILON && !isRollback) {
            return { exists: false, quantity: 0, total_buy_amount: 0, avg_buy_price: 0 };
        }

        const finalAvgPrice = finalQty > QTY_EPSILON
            ? roundAvg(finalTotalBuy / finalQty, isUsd)
            : (current ? Number(current.avg_buy_price || 0) : 0);

        return {
            exists: true,
            quantity: finalQty,
            total_buy_amount: finalTotalBuy,
            avg_buy_price: finalAvgPrice
        };
    }

    return null;
}

/**
 * 거래원장(매수/매도 목록)을 시간순으로 재계산하여 최종 보유잔고를 산출한다.
 * - 전량 매도 후 매도 기록을 삭제/수정하더라도 매입원금과 평균단가가 정확히 복원된다.
 * - 원장 이전에 존재하던 초기 시드 보유분(baseline)이 있으면 시작점으로 포함한다.
 * - baselineDate가 지정되면(CONFIRMED_SEED) 해당일 장 시작 전 기준이므로 baselineDate 이전 날짜 거래를 차단한다.
 */
export function replayHoldingFromLogs(logs, { isUsd = false, baseline = null, baselineDate = null, strict = true } = {}) {
    let qty = baseline ? roundQty(baseline.quantity || 0) : 0;
    let totalBuy = baseline ? Math.max(0, roundAmt(baseline.total_buy_amount || 0, isUsd)) : 0;
    const minAllowedDate = baselineDate ? String(baselineDate).trim() : '';

    const sorted = [...(logs || [])].sort((a, b) => {
        const dA = String(a.trade_date || '');
        const dB = String(b.trade_date || '');
        if (dA !== dB) return dA.localeCompare(dB);
        return Number(a.trade_id || 0) - Number(b.trade_id || 0);
    });

    for (const log of sorted) {
        const type = String(log.trade_type || '').trim();
        if (type !== '매수' && type !== '매도') continue;

        const logDate = String(log.trade_date || '').trim();
        if (strict && minAllowedDate && logDate && logDate < minAllowedDate) {
            return {
                ok: false,
                error: `기초잔고 기준일(${minAllowedDate}) 이전 날짜(${logDate})의 거래는 반영할 수 없습니다.`
            };
        }

        const q = roundQty(log.quantity || 0);
        const settle = Number(log.settle_amount || 0);

        if (type === '매수') {
            qty = roundQty(qty + q);
            totalBuy = Math.max(0, roundAmt(totalBuy + settle, isUsd));
        } else if (type === '매도') {
            if (strict && q > qty + QTY_EPSILON) {
                return {
                    ok: false,
                    error: `거래일(${log.trade_date || '-'}) 기준 보유 수량(${qty})을 초과하는 매도(${q})가 발생하여 변경을 적용할 수 없습니다.`
                };
            }
            const avgPrice = qty > QTY_EPSILON ? (totalBuy / qty) : 0;
            const costBasis = roundAmt(avgPrice * Math.min(q, qty), isUsd);
            qty = Math.max(0, roundQty(qty - q));
            totalBuy = qty <= QTY_EPSILON ? 0 : Math.max(0, roundAmt(totalBuy - costBasis, isUsd));
        }
    }

    if (qty <= QTY_EPSILON) {
        return {
            ok: true,
            state: { exists: false, quantity: 0, total_buy_amount: 0, avg_buy_price: 0 }
        };
    }

    return {
        ok: true,
        state: {
            exists: true,
            quantity: qty,
            total_buy_amount: totalBuy,
            avg_buy_price: roundAvg(totalBuy / qty, isUsd)
        }
    };
}

/**
 * 현재 holdings와 변경 전 trade_logs를 비교해 원장 이전 초기 잔고(baseline)를 추정한 뒤,
 * 변경 후 trade_logs를 시간순 재계산하여 정확한 최종 holdings 상태를 반환한다.
 */
export function recomputeHoldingWithBaseline({ currentHolding, logsBefore, logsAfter, isUsd = false }) {
    const beforeReplay = replayHoldingFromLogs(logsBefore, { isUsd, strict: false });
    const beforeQty = beforeReplay.state ? beforeReplay.state.quantity : 0;
    const beforeBuy = beforeReplay.state ? beforeReplay.state.total_buy_amount : 0;

    const curQty = currentHolding ? roundQty(currentHolding.quantity || 0) : 0;
    const curBuy = currentHolding ? Number(currentHolding.total_buy_amount || 0) : 0;

    let baseline = null;
    const diffQty = roundQty(curQty - beforeQty);
    if (diffQty > QTY_EPSILON) {
        baseline = {
            quantity: diffQty,
            total_buy_amount: Math.max(0, roundAmt(curBuy - beforeBuy, isUsd))
        };
    }

    return replayHoldingFromLogs(logsAfter, { isUsd, baseline, strict: true });
}
