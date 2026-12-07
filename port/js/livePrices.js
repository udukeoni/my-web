// port/js/livePrices.js
// ------------------------------------------------------------------
// 실시간 시세 자동 갱신 컨트롤러
//
//  - 페이지 진입 시 1회 즉시 조회 (app.js 가 포트폴리오 로드 직후 refresh('initial') 호출)
//  - 장 상태(KST)별 폴링 주기
//        OPEN(평일 09:00~15:30)   : 30초
//        PRE (평일 08:30~09:00)   : 60초
//        POST(평일 15:30~16:00)   : 120초
//        CLOSED / WEEKEND / HOLIDAY : 폴링 중지 → 다음 장 구간 시작 시각에 자동 기상
//  - 탭 비활성(document.hidden) 시 타이머 해제, 다시 보이면 즉시 갱신
//  - 실패 시 지수 백오프(최대 5분), 동시 요청 병합, 서버 휴장일 힌트 반영
// ------------------------------------------------------------------
const LivePrice = (() => {
    const POLL_SEC = { OPEN: 30, PRE: 0, POST: 0, CLOSED: 0, WEEKEND: 0, HOLIDAY: 0 };
    const LABEL = {
        OPEN: '국내장중', PRE: '장마감', POST: '장마감',
        CLOSED: '장마감', WEEKEND: '휴장', HOLIDAY: '휴장'
    };
    const SESSION_BOUNDARIES_MIN = [8 * 60 + 30, 9 * 60, 15 * 60 + 30, 16 * 60];
    const MIN_REFRESH_GAP_ACTIVE_MS = 5 * 1000;       // 장중 탭 복귀 시 최소 간격
    const MIN_REFRESH_GAP_CLOSED_MS = 5 * 60 * 1000;  // 장 마감 중 탭 복귀 시 최소 간격 (가격 불변)
    const MAX_SLEEP_MS = 30 * 60 * 1000;
    const MAX_BACKOFF_MS = 5 * 60 * 1000;

    let tickersProvider = () => [];
    let fxNeededProvider = () => false;
    let onQuotes = () => {};
    let started = false;
    let timer = null;
    let nextRunAt = 0;
    let inFlight = null;
    let lastFetchAt = 0;
    let lastUpdatedKst = null;
    let errorCount = 0;
    let holidayDateKst = null;
    let serverPollSec = null;
    let serverMarketLabel = null;
    let lastTickersKey = '';

    // ---------- KST 시간 계산 (UTC+9 고정) ----------
    const kstNow = (now = Date.now()) => new Date(now + 9 * 3600 * 1000);
    const kstDateStr = (now = Date.now()) => kstNow(now).toISOString().slice(0, 10);

    function localSession(now = Date.now()) {
        const k = kstNow(now);
        const day = k.getUTCDay();
        const m = k.getUTCHours() * 60 + k.getUTCMinutes();
        if (day === 0 || day === 6) return 'WEEKEND';
        if (m >= 540 && m < 930) return 'OPEN';
        if (m >= 510 && m < 540) return 'PRE';
        if (m >= 930 && m < 960) return 'POST';
        return 'CLOSED';
    }

    function currentSession() {
        const s = localSession();
        if (holidayDateKst && holidayDateKst === kstDateStr() && ['PRE', 'OPEN', 'POST'].includes(s)) {
            return 'HOLIDAY';
        }
        return s;
    }

    function msUntilNextBoundary(now = Date.now()) {
        const kMs = now + 9 * 3600 * 1000;
        const dayStart = Math.floor(kMs / 86400000) * 86400000;
        for (let d = 0; d < 8; d++) {
            const ds = dayStart + d * 86400000;
            const dow = new Date(ds).getUTCDay();
            if (dow === 0 || dow === 6) continue;
            for (const b of SESSION_BOUNDARIES_MIN) {
                const t = ds + b * 60000;
                if (t > kMs) return t - kMs;
            }
        }
        return MAX_SLEEP_MS;
    }

    // ---------- 상태 배지 ----------
    function updateBadge() {
        const el = document.getElementById('liveStatusBadge');
        if (!el) return;
        const session = currentSession();
        const activeTickers = (tickersProvider() || []).filter(Boolean);
        const hasOverseasTicker = activeTickers.some(t => !/^[0-9]{5}[0-9A-Z]$/.test(String(t).trim().toUpperCase()));
        const poll = (serverPollSec !== null && serverPollSec !== undefined) ? serverPollSec : POLL_SEC[session];
        const isOverseasOpen = hasOverseasTicker && (serverMarketLabel === '해외장중' || serverMarketLabel === '해외 장중') && poll > 0;
        const isDomesticOpen = session === 'OPEN';
        const closedLabel = (serverMarketLabel === '휴장' || session === 'WEEKEND' || session === 'HOLIDAY')
            ? '휴장'
            : (LABEL[session] || '장마감');

        let dot = 'bg-slate-300';
        let text = closedLabel;
        let textColor = 'text-slate-400';

        if (document.hidden) {
            text = '일시정지';
        } else if (errorCount > 0) {
            dot = 'bg-rose-500';
            text = '재연결';
            textColor = 'text-rose-500';
        } else if (isDomesticOpen) {
            dot = 'bg-emerald-500 animate-pulse';
            text = '국내장중';
            textColor = 'text-emerald-600';
        } else if (isOverseasOpen) {
            dot = 'bg-emerald-500 animate-pulse';
            text = '해외장중';
            textColor = 'text-emerald-600';
        }

        el.className = `inline-flex items-center gap-1 text-[10px] font-semibold whitespace-nowrap select-none cursor-pointer ${textColor}`;
        el.innerHTML = `<span class="w-1.5 h-1.5 rounded-full ${dot}"></span><span>${text}</span>`;
        el.removeAttribute('title');
    }

    // ---------- 스케줄링 ----------
    function clearTimer() {
        if (timer) clearTimeout(timer);
        timer = null;
        nextRunAt = 0;
    }

    function resetMarketState() {
        serverPollSec = null;
        serverMarketLabel = null;
        lastTickersKey = '';
        lastFetchAt = 0;
        errorCount = 0;
        clearTimer();
        updateBadge();
    }

    function effectivePollSec() {
        const session = currentSession();
        if (serverPollSec !== null && serverPollSec !== undefined && !Number.isNaN(serverPollSec)) {
            return Math.max(0, serverPollSec);
        }
        return POLL_SEC[session] || 0;
    }

    function scheduleNext() {
        clearTimer();
        updateBadge();
        if (!started || document.hidden) return;

        const pollSec = effectivePollSec();
        if (pollSec <= 0) {
            // 장마감 / 주말 / 공휴일: 폴링 중지 후 다음 장 구간 시작 시각에 자동 기상
            const wakeMs = Math.min(msUntilNextBoundary() + 1000, MAX_SLEEP_MS);
            nextRunAt = Date.now() + wakeMs;
            timer = setTimeout(() => {
                timer = null;
                nextRunAt = 0;
                if (document.hidden) return;
                const nextSession = currentSession();
                if ((POLL_SEC[nextSession] || 0) > 0) {
                    refresh('session');
                } else {
                    scheduleNext();
                }
            }, wakeMs);
            return;
        }

        const baseMs = pollSec * 1000;
        const delayMs = errorCount > 0
            ? Math.min(baseMs * Math.pow(2, errorCount - 1), MAX_BACKOFF_MS)
            : baseMs;

        nextRunAt = Date.now() + delayMs;
        timer = setTimeout(() => {
            timer = null;
            nextRunAt = 0;
            if (!document.hidden) {
                refresh('poll');
            }
        }, delayMs);
    }

    // ---------- 조회 ----------
    async function refresh(reason = 'manual', { force = false } = {}) {
        if (inFlight) {
            if (!force) return inFlight;
            try { await inFlight; } catch (_) {}
        }

        const tickers = [...new Set((tickersProvider() || []).map(t => String(t || '').trim().toUpperCase()).filter(Boolean))];
        const tickersKey = tickers.join(',');
        if (tickersKey !== lastTickersKey) {
            serverPollSec = null;
            serverMarketLabel = null;
            lastTickersKey = tickersKey;
        }
        const needFx = Boolean(fxNeededProvider());
        if (tickers.length === 0 && !needFx) {
            // 주식 보유가 없는 국내 계좌(은행/저축은행/CMA 등)는 시세 호출 자체를 생략
            serverPollSec = null;
            serverMarketLabel = null;
            scheduleNext();
            return null;
        }

        inFlight = (async () => {
            const badgeEl = document.getElementById('liveStatusBadge');
            if (badgeEl && reason === 'manual') {
                badgeEl.className = 'inline-flex items-center gap-1 text-[10px] font-semibold whitespace-nowrap select-none text-blue-600';
                badgeEl.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-blue-500 animate-ping"></span><span>동기화 중</span>';
            }
            try {
                let data;
                if (tickers.length === 0 && needFx) {
                    const fxUrl = `/api/fx-rate${force ? '?force=1' : ''}`;
                    const res = await fetch(fxUrl, { cache: 'no-store' });
                    if (!res.ok) throw new Error(`HTTP ${res.status}`);
                    const fxData = await res.json();
                    if (!fxData.success) throw new Error(fxData.error || '환율 조회 실패');
                    data = { success: true, quotes: {}, fxRate: fxData, updatedAtKst: fxData.updatedAtKst };
                } else {
                    const qs = `tickers=${encodeURIComponent(tickers.join(','))}${force ? '&force=1' : ''}${needFx ? '&fx=1' : ''}`;
                    const res = await fetch(`/api/prices?${qs}`, { cache: 'no-store' });
                    if (!res.ok) throw new Error(`HTTP ${res.status}`);
                    data = await res.json();
                    if (!data.success) throw new Error(data.error || '시세 조회 실패');
                }

                errorCount = 0;
                lastFetchAt = Date.now();
                if (data.updatedAtKst) lastUpdatedKst = data.updatedAtKst;
                if (data.market && data.market.session === 'HOLIDAY') holidayDateKst = kstDateStr();
                if (data.market && data.market.pollIntervalSec !== undefined) {
                    serverPollSec = Number(data.market.pollIntervalSec);
                    serverMarketLabel = data.market.label || null;
                } else {
                    serverPollSec = null;
                    serverMarketLabel = null;
                }

                try { onQuotes(data, reason); } catch (cbErr) { console.error('시세 반영 오류:', cbErr); }
                return data;
            } catch (err) {
                errorCount = Math.min(errorCount + 1, 6);
                console.warn(`[LivePrice] ${reason} 갱신 실패:`, err.message);
                return null;
            } finally {
                inFlight = null;
                scheduleNext();
            }
        })();
        return inFlight;
    }

    function handleVisibility() {
        if (document.hidden) {
            clearTimer();
            updateBadge();
            return;
        }

        updateBadge();
        if (!started) return;

        const pollSec = effectivePollSec();
        if (pollSec > 0) {
            const elapsed = Date.now() - lastFetchAt;
            if (elapsed >= MIN_REFRESH_GAP_ACTIVE_MS) {
                refresh('visibility');
            } else {
                scheduleNext();
            }
        } else {
            scheduleNext();
        }
    }

    function start({ getTickers, needsFx, onUpdate }) {
        if (typeof getTickers === 'function') tickersProvider = getTickers;
        if (typeof needsFx === 'function') fxNeededProvider = needsFx;
        if (typeof onUpdate === 'function') onQuotes = onUpdate;
        serverPollSec = null;
        serverMarketLabel = null;
        lastTickersKey = '';
        if (started) {
            updateBadge();
            return;
        }
        started = true;
        document.addEventListener('visibilitychange', handleVisibility);
        window.addEventListener('pageshow', (e) => { if (e.persisted) handleVisibility(); }); // bfcache 복귀
        setInterval(updateBadge, 15000); // 세션 라벨/툴팁 갱신용 (네트워크 호출 없음)
        updateBadge();
    }

    function setLastUpdatedKst(timeStr) {
        if (timeStr && timeStr !== '확인 중...') {
            lastUpdatedKst = timeStr;
        }
        updateBadge();
    }

    return {
        start,
        refresh,
        updateBadge,
        resetMarketState,
        setLastUpdatedKst,
        getSession: currentSession,
        getLastUpdatedKst: () => lastUpdatedKst,
        _debug: { localSession, msUntilNextBoundary, POLL_SEC }
    };
})();

window.LivePrice = LivePrice;
