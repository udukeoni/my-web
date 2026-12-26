// functions/api/anon-portfolio/import.js
// 로그인 완료 후 브라우저 localStorage(sleepingant_anon_portfolio_v1)의 익명 포트폴리오 데이터를
// 분리된 anon_* 테이블(anon_members, anon_accounts, anon_holdings, anon_trade_logs, anon_import_batches)로 멱등 이관하는 엔드포인트.
// - 기존 users, accounts, holdings, trade_logs 테이블은 절대 수정/오염하지 않는다.
// - 익명 세션 쿠키/세션 ID 기준 anon_sessions 차단 상태(is_blocked / blocked_at / blocked_reason) 확인 시 HTTP 403으로 이관을 거절한다.

import { getKstDateParts, normalizeAccountType } from '../../_utils/valuation.js';
import { ensureAnonBoardTables, verifyAnonSessionCookie } from '../anon-board.js';

const ALLOWED_TRADE_TYPES = new Set(['매수', '매도', '분배금', '배당금', '이자', '입금', '출금']);

let anonPortfolioTablesReady = false;

function jsonResponse(body, status = 200) {
    return new Response(JSON.stringify(body), {
        status,
        headers: {
            'Content-Type': 'application/json; charset=UTF-8',
            'Cache-Control': 'no-store'
        }
    });
}

function verifySession(request) {
    const cookieHeader = request.headers.get('Cookie') || '';
    const cookies = Object.fromEntries(
        cookieHeader.split(';').map(c => {
            const [k, ...v] = c.trim().split('=');
            return [k, v.join('=')];
        })
    );

    const token = cookies['auth_token'];
    if (!token) return { valid: false, status: 401, error: '인증 세션이 없습니다. 로그인해 주세요.' };

    try {
        const decoded = decodeURIComponent(escape(atob(token)));
        const session = JSON.parse(decoded);
        if (!session || !session.user_id) {
            return { valid: false, status: 401, error: '세션 정보가 올바르지 않습니다.' };
        }
        return { valid: true, session };
    } catch (_) {
        return { valid: false, status: 401, error: '세션 정보가 올바르지 않습니다.' };
    }
}

async function ensureAnonPortfolioTables(db) {
    if (anonPortfolioTablesReady || !db) return;

    await db.prepare(`
        CREATE TABLE IF NOT EXISTS anon_members (
            anon_member_id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id TEXT NOT NULL UNIQUE,
            email TEXT,
            nickname TEXT,
            anon_session_id TEXT,
            status TEXT NOT NULL DEFAULT 'ACTIVE',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
    `).run();

    await db.prepare(`
        CREATE INDEX IF NOT EXISTS idx_anon_members_session
        ON anon_members (anon_session_id)
    `).run();

    await db.prepare(`
        CREATE TABLE IF NOT EXISTS anon_accounts (
            account_id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            account_name TEXT NOT NULL,
            broker TEXT NOT NULL DEFAULT '증권사',
            account_type TEXT NOT NULL,
            strategy TEXT,
            cash_balance REAL NOT NULL DEFAULT 0,
            anon_session_id TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
    `).run();

    await db.prepare(`
        CREATE INDEX IF NOT EXISTS idx_anon_accounts_user
        ON anon_accounts (user_id, created_at DESC)
    `).run();

    await db.prepare(`
        CREATE TABLE IF NOT EXISTS anon_holdings (
            holding_id INTEGER PRIMARY KEY AUTOINCREMENT,
            account_id TEXT NOT NULL,
            ticker TEXT NOT NULL,
            asset_name TEXT,
            quantity REAL NOT NULL DEFAULT 0,
            avg_buy_price REAL NOT NULL DEFAULT 0,
            target_weight REAL NOT NULL DEFAULT 0.0,
            total_buy_amount REAL NOT NULL DEFAULT 0,
            updated_at TEXT,
            UNIQUE (account_id, ticker)
        )
    `).run();

    await db.prepare(`
        CREATE INDEX IF NOT EXISTS idx_anon_holdings_account
        ON anon_holdings (account_id)
    `).run();

    await db.prepare(`
        CREATE TABLE IF NOT EXISTS anon_trade_logs (
            trade_id INTEGER PRIMARY KEY AUTOINCREMENT,
            account_id TEXT NOT NULL,
            trade_date TEXT NOT NULL,
            trade_type TEXT NOT NULL,
            ticker TEXT NOT NULL,
            asset_name TEXT,
            quantity REAL DEFAULT 0,
            unit_price REAL DEFAULT 0,
            settle_amount REAL NOT NULL DEFAULT 0,
            fee REAL DEFAULT 0,
            tax REAL DEFAULT 0,
            memo TEXT,
            fx_rate REAL,
            created_at TEXT NOT NULL
        )
    `).run();

    await db.prepare(`
        CREATE INDEX IF NOT EXISTS idx_anon_trade_logs_account_date
        ON anon_trade_logs (account_id, trade_date DESC, trade_id DESC)
    `).run();

    await db.prepare(`
        CREATE TABLE IF NOT EXISTS anon_import_batches (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            anon_import_batch_id TEXT NOT NULL UNIQUE,
            user_id TEXT NOT NULL,
            anon_session_id TEXT,
            account_id TEXT NOT NULL,
            imported_accounts INTEGER NOT NULL DEFAULT 0,
            imported_holdings INTEGER NOT NULL DEFAULT 0,
            imported_trades INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        )
    `).run();

    await db.prepare(`
        CREATE INDEX IF NOT EXISTS idx_anon_import_batches_user
        ON anon_import_batches (user_id, created_at DESC)
    `).run();

    anonPortfolioTablesReady = true;
}

function isUsdAccountMeta(acc) {
    if (!acc) return false;
    if (String(acc.currency || '').trim().toUpperCase() === 'USD') return true;
    const t = normalizeAccountType(acc.account_type);
    return t === '해외주식';
}

function calculateDeltaCash(tradeType, settleAmount, tax, isUsd = false) {
    const settle = Number(settleAmount) || 0;
    const fee = Number(tax) || 0;
    const roundVal = (v) => isUsd ? Number(v.toFixed(2)) : Math.round(v);

    if (['분배금', '배당금', '이자', '입금', '매도'].includes(tradeType)) {
        return roundVal(settle - fee);
    }
    if (['출금', '매수'].includes(tradeType)) {
        return roundVal(-(settle + fee));
    }
    return 0;
}

function computeNextHoldingState(current, ticker, tradeType, qty, settleAmount, isUsd = false) {
    if (['CASH', 'INTEREST'].includes(ticker)) return current || null;
    if (!['매수', '매도'].includes(tradeType)) return current || null;

    const q = Number(Number(qty || 0).toFixed(6));
    const settle = Number(settleAmount) || 0;
    const roundQty = (v) => Number(Number(v || 0).toFixed(6));
    const roundAmt = (v) => isUsd ? Number(Number(v || 0).toFixed(2)) : Math.round(Number(v || 0));
    const roundAvg = (v) => isUsd ? Number(Number(v || 0).toFixed(4)) : Math.round(Number(v || 0));

    if (tradeType === '매수') {
        const finalQty = roundQty((current ? current.quantity : 0) + q);
        const finalTotalBuy = roundAmt((current ? current.total_buy_amount : 0) + settle);
        if (finalQty <= 0) return null;
        return {
            quantity: finalQty,
            total_buy_amount: finalTotalBuy,
            avg_buy_price: roundAvg(finalTotalBuy / finalQty)
        };
    }

    if (tradeType === '매도') {
        if (!current || current.quantity <= 0) return null;
        const currentAvgPrice = current.quantity > 0 ? (current.total_buy_amount / current.quantity) : 0;
        const costBasisOfSold = roundAmt(currentAvgPrice * q);
        const finalQty = roundQty(current.quantity - q);
        const finalTotalBuy = roundAmt(Math.max(0, current.total_buy_amount - costBasisOfSold));
        if (finalQty <= 0) return null;
        return {
            quantity: finalQty,
            total_buy_amount: finalTotalBuy,
            avg_buy_price: roundAvg(finalTotalBuy / finalQty)
        };
    }

    return current || null;
}

function sanitizeDate(rawDate, fallbackDate) {
    const s = String(rawDate || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    return fallbackDate;
}

async function findBlockedAnonSession(db, candidateIds) {
    const uniqueIds = Array.from(new Set(candidateIds.filter(id => typeof id === 'string' && id.trim().length > 0)));
    if (uniqueIds.length === 0) return null;

    await ensureAnonBoardTables(db);

    for (const sid of uniqueIds) {
        const row = await db.prepare(`
            SELECT session_id, is_blocked, blocked_reason, blocked_at
            FROM anon_sessions
            WHERE session_id = ?
            LIMIT 1
        `).bind(sid).first();

        if (row && (Number(row.is_blocked || 0) === 1 || Boolean(row.blocked_at))) {
            return {
                session_id: String(row.session_id),
                blocked_reason: String(row.blocked_reason || '').trim() || '운영 기준 위반으로 차단된 익명 세션입니다.',
                blocked_at: row.blocked_at || null
            };
        }
    }

    return null;
}

export async function onRequestPost(context) {
    const { request, env } = context;
    const auth = verifySession(request);
    if (!auth.valid) {
        return jsonResponse({ success: false, error: auth.error }, auth.status);
    }

    try {
        const db = env.DB;
        const actor = await db.prepare(
            'SELECT user_id, email, nickname, role, status, email_verified FROM users WHERE user_id = ?'
        ).bind(auth.session.user_id).first();

        if (!actor) {
            return jsonResponse({ success: false, error: '유효하지 않은 사용자 세션입니다.' }, 401);
        }
        if (actor.status === 'BLOCKED') {
            return jsonResponse({ success: false, error: '정지(차단)된 계정은 이용할 수 없습니다.' }, 403);
        }
        if (actor.status === 'PENDING' || Number(actor.email_verified ?? 1) === 0) {
            return jsonResponse({ success: false, error: '이메일 인증 완료 후 이용할 수 있습니다.' }, 403);
        }
        if (String(actor.role || '').toUpperCase() === 'NPC') {
            return jsonResponse({ success: false, error: 'NPC 계정은 이용할 수 없습니다.' }, 403);
        }

        const body = await request.json().catch(() => ({}));

        // 0. 익명 세션 쿠키/세션 ID 기준 anon_sessions 차단 상태 검증 (차단 시 DB 이관 거절)
        const cookieAnonSessionId = await verifyAnonSessionCookie(request, env);
        const bodyAnonSessionId = typeof body.anon_session_id === 'string' ? body.anon_session_id.trim() : '';
        const primaryAnonSessionId = cookieAnonSessionId || (/^[a-f0-9-]{16,64}$/i.test(bodyAnonSessionId) ? bodyAnonSessionId : null);

        const blockedInfo = await findBlockedAnonSession(db, [cookieAnonSessionId, bodyAnonSessionId]);
        if (blockedInfo) {
            return jsonResponse({
                success: false,
                blocked: true,
                blocked_reason: blockedInfo.blocked_reason,
                error: `차단된 익명 세션은 포트폴리오를 이관할 수 없습니다. (차단 사유: ${blockedInfo.blocked_reason})`
            }, 403);
        }

        const anonImportBatchId = String(body.anon_import_batch_id || '').trim();
        if (!/^[a-zA-Z0-9_-]{6,80}$/.test(anonImportBatchId)) {
            return jsonResponse({ success: false, error: '유효한 anon_import_batch_id가 필요합니다.' }, 400);
        }

        await ensureAnonPortfolioTables(db);

        // 1. 멱등성 선확인 (anon_import_batches.anon_import_batch_id)
        const existingBatch = await db.prepare(`
            SELECT anon_import_batch_id, user_id, account_id, imported_accounts, imported_holdings, imported_trades
            FROM anon_import_batches
            WHERE anon_import_batch_id = ?
        `).bind(anonImportBatchId).first();

        if (existingBatch) {
            if (existingBatch.user_id !== actor.user_id) {
                return jsonResponse({ success: false, error: '이미 다른 계정에서 사용된 이관 배치 ID입니다.' }, 409);
            }
            return jsonResponse({
                success: true,
                already_imported: true,
                anon_import_batch_id: existingBatch.anon_import_batch_id,
                account_id: existingBatch.account_id,
                imported_accounts: Number(existingBatch.imported_accounts || 0),
                imported_holdings: Number(existingBatch.imported_holdings || 0),
                imported_trades: Number(existingBatch.imported_trades || 0),
                message: '이미 이관 완료된 익명 포트폴리오 배치입니다.'
            });
        }

        const portfolio = (body.portfolio && typeof body.portfolio === 'object') ? body.portfolio : body;
        const rawAccounts = Array.isArray(portfolio.accounts) ? portfolio.accounts : [];
        const rawTrades = Array.isArray(portfolio.trade_logs) ? portfolio.trade_logs : [];
        const rawAssets = (portfolio.assets && typeof portfolio.assets === 'object') ? portfolio.assets : {};

        if (rawAccounts.length === 0 && rawTrades.length === 0) {
            return jsonResponse({ success: false, error: '이관할 익명 포트폴리오 데이터가 없습니다.' }, 400);
        }

        const { dateStr: todayKst, dateTimeStr: nowKst } = getKstDateParts();

        // 2. 원화(KRW) / 해외주식(USD) 그룹 분류
        const accById = new Map();
        rawAccounts.forEach((acc, idx) => {
            if (!acc || typeof acc !== 'object') return;
            const id = String(acc.account_id || `ANON_ACC_${idx + 1}`).trim();
            accById.set(id, acc);
        });

        const krwTrades = [];
        const usdTrades = [];

        rawTrades.forEach((t, idx) => {
            if (!t || typeof t !== 'object') return;
            const tradeType = String(t.trade_type || '').trim();
            if (!ALLOWED_TRADE_TYPES.has(tradeType)) return;
            const acc = accById.get(String(t.account_id || '').trim());
            const isUsd = isUsdAccountMeta(acc) || String(t.currency || '').trim().toUpperCase() === 'USD';
            const normalized = {
                _order: idx,
                trade_date: sanitizeDate(t.trade_date, todayKst),
                trade_type: tradeType,
                ticker: String(t.ticker || '').trim().toUpperCase() || (['입금', '출금'].includes(tradeType) ? 'CASH' : ''),
                asset_name: String(t.asset_name || t.stock_name || '').trim(),
                quantity: Math.max(0, Number(t.quantity) || 0),
                unit_price: Math.max(0, Number(t.unit_price) || 0),
                settle_amount: Math.max(0, Number(t.settle_amount) || 0),
                tax: Math.max(0, Number(t.tax ?? t.fee) || 0),
                fx_rate: (Number(t.fx_rate) > 0) ? Number(Number(t.fx_rate).toFixed(2)) : null,
                memo: String(t.memo || '').trim().slice(0, 200)
            };
            if (!normalized.ticker) return;
            if (isUsd) usdTrades.push(normalized);
            else krwTrades.push(normalized);
        });

        const hasKrwAccount = rawAccounts.some(a => !isUsdAccountMeta(a));
        const hasUsdAccount = rawAccounts.some(a => isUsdAccountMeta(a));

        const groups = [];
        if (krwTrades.length > 0 || hasKrwAccount || (usdTrades.length === 0 && !hasUsdAccount)) {
            groups.push({
                isUsd: false,
                accountType: '일반계좌',
                accountName: '익명 이관 계좌',
                trades: krwTrades
            });
        }
        if (usdTrades.length > 0 || hasUsdAccount) {
            groups.push({
                isUsd: true,
                accountType: '해외주식',
                accountName: groups.length > 0 ? '익명 이관 계좌 (해외주식)' : '익명 이관 계좌',
                trades: usdTrades
            });
        }

        const baseSuffix = Date.now().toString(36).toUpperCase();
        const primaryAccountId = `${actor.user_id.toUpperCase()}_ANON_${baseSuffix}`;
        const stmts = [];
        const assetNamesMap = new Map();

        let totalAccounts = 0;
        let totalHoldings = 0;
        let totalTrades = 0;

        groups.forEach((group, gIdx) => {
            const targetAccountId = gIdx === 0 ? primaryAccountId : `${primaryAccountId}_USD`;
            const sortedTrades = [...group.trades].sort((a, b) => {
                if (a.trade_date !== b.trade_date) return a.trade_date.localeCompare(b.trade_date);
                return a._order - b._order;
            });

            let cashBalance = 0;
            const holdingsMap = new Map();

            for (const tr of sortedTrades) {
                if (tr.trade_type === '이자' && !['CASH', 'INTEREST'].includes(tr.ticker)) {
                    tr.ticker = targetAccountId;
                }

                cashBalance = group.isUsd
                    ? Number((cashBalance + calculateDeltaCash(tr.trade_type, tr.settle_amount, tr.tax, true)).toFixed(2))
                    : Math.round(cashBalance + calculateDeltaCash(tr.trade_type, tr.settle_amount, tr.tax, false));

                if (!['CASH', 'INTEREST'].includes(tr.ticker) && ['매수', '매도'].includes(tr.trade_type)) {
                    const prev = holdingsMap.get(tr.ticker) || null;
                    const next = computeNextHoldingState(prev, tr.ticker, tr.trade_type, tr.quantity, tr.settle_amount, group.isUsd);
                    if (next) holdingsMap.set(tr.ticker, next);
                    else holdingsMap.delete(tr.ticker);
                }

                if (!['CASH', 'INTEREST'].includes(tr.ticker) && tr.ticker !== targetAccountId) {
                    const meta = rawAssets[tr.ticker] || {};
                    const resolvedName = tr.asset_name || String(meta.asset_name || tr.ticker).trim();
                    if (resolvedName && !assetNamesMap.has(tr.ticker)) {
                        assetNamesMap.set(tr.ticker, resolvedName);
                    }
                }
            }

            if (sortedTrades.length === 0) {
                const rawGroupCash = rawAccounts
                    .filter(a => isUsdAccountMeta(a) === group.isUsd)
                    .reduce((sum, a) => sum + (Number(a?.cash_balance) || 0), 0);
                cashBalance = group.isUsd ? Number(rawGroupCash.toFixed(2)) : Math.round(rawGroupCash);
            }

            totalAccounts += 1;
            stmts.push(
                db.prepare(`
                    INSERT INTO anon_accounts (
                        account_id, user_id, account_name, broker, account_type, strategy,
                        cash_balance, anon_session_id, created_at, updated_at
                    )
                    VALUES (?, ?, ?, '증권사', ?, '밴드 리밸런싱', ?, ?, ?, ?)
                `).bind(
                    targetAccountId,
                    actor.user_id,
                    group.accountName,
                    group.accountType,
                    cashBalance,
                    primaryAnonSessionId,
                    nowKst,
                    nowKst
                )
            );

            for (const [ticker, h] of holdingsMap.entries()) {
                if (h.quantity <= 0) continue;
                totalHoldings += 1;
                stmts.push(
                    db.prepare(`
                        INSERT INTO anon_holdings (
                            account_id, ticker, asset_name, quantity, avg_buy_price, target_weight, total_buy_amount, updated_at
                        )
                        VALUES (?, ?, ?, ?, ?, 0.0, ?, ?)
                    `).bind(
                        targetAccountId,
                        ticker,
                        assetNamesMap.get(ticker) || ticker,
                        h.quantity,
                        h.avg_buy_price,
                        h.total_buy_amount,
                        nowKst
                    )
                );
            }

            for (const tr of sortedTrades) {
                totalTrades += 1;
                stmts.push(
                    db.prepare(`
                        INSERT INTO anon_trade_logs (
                            account_id, trade_date, trade_type, ticker, asset_name, quantity, unit_price,
                            settle_amount, fee, tax, memo, fx_rate, created_at
                        )
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    `).bind(
                        targetAccountId,
                        tr.trade_date,
                        tr.trade_type,
                        tr.ticker,
                        tr.asset_name || assetNamesMap.get(tr.ticker) || null,
                        tr.quantity,
                        tr.unit_price,
                        tr.settle_amount,
                        tr.tax,
                        tr.tax,
                        tr.memo ? `[익명이관] ${tr.memo}` : '[익명이관]',
                        group.isUsd ? tr.fx_rate : null,
                        nowKst
                    )
                );
            }
        });

        const finalStatements = [
            db.prepare(`
                INSERT INTO anon_import_batches (
                    anon_import_batch_id, user_id, anon_session_id, account_id,
                    imported_accounts, imported_holdings, imported_trades, created_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            `).bind(
                anonImportBatchId,
                actor.user_id,
                primaryAnonSessionId,
                primaryAccountId,
                totalAccounts,
                totalHoldings,
                totalTrades,
                nowKst
            ),
            db.prepare(`
                INSERT INTO anon_members (
                    user_id, email, nickname, anon_session_id, status, created_at, updated_at
                )
                VALUES (?, ?, ?, ?, 'ACTIVE', ?, ?)
                ON CONFLICT(user_id) DO UPDATE SET
                    email = COALESCE(excluded.email, anon_members.email),
                    nickname = COALESCE(excluded.nickname, anon_members.nickname),
                    anon_session_id = COALESCE(excluded.anon_session_id, anon_members.anon_session_id),
                    updated_at = excluded.updated_at
            `).bind(
                actor.user_id,
                actor.email || null,
                actor.nickname || null,
                primaryAnonSessionId,
                nowKst,
                nowKst
            ),
            ...stmts
        ];

        try {
            await db.batch(finalStatements);
        } catch (batchErr) {
            const msg = String(batchErr?.message || '');
            if (msg.includes('UNIQUE') || msg.includes('PRIMARY KEY')) {
                const retryCheck = await db.prepare(`
                    SELECT anon_import_batch_id, user_id, account_id, imported_accounts, imported_holdings, imported_trades
                    FROM anon_import_batches
                    WHERE anon_import_batch_id = ?
                `).bind(anonImportBatchId).first();
                if (retryCheck && retryCheck.user_id === actor.user_id) {
                    return jsonResponse({
                        success: true,
                        already_imported: true,
                        anon_import_batch_id: retryCheck.anon_import_batch_id,
                        account_id: retryCheck.account_id,
                        imported_accounts: Number(retryCheck.imported_accounts || 0),
                        imported_holdings: Number(retryCheck.imported_holdings || 0),
                        imported_trades: Number(retryCheck.imported_trades || 0),
                        message: '이미 이관 완료된 익명 포트폴리오 배치입니다.'
                    });
                }
            }
            throw batchErr;
        }

        return jsonResponse({
            success: true,
            already_imported: false,
            anon_import_batch_id: anonImportBatchId,
            account_id: primaryAccountId,
            imported_accounts: totalAccounts,
            imported_holdings: totalHoldings,
            imported_trades: totalTrades,
            message: `익명 전용 DB('anon_*')로 이관이 완료되었습니다. (계좌 ${totalAccounts}개, 종목 ${totalHoldings}건, 거래 ${totalTrades}건)`
        });
    } catch (err) {
        return jsonResponse({ success: false, error: '익명 포트폴리오 이관 오류: ' + err.message }, 500);
    }
}
