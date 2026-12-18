// port/js/village-ants-ui.js
// 개미 빌리지 UI 모듈: 마을 맵 이동/모션, 말풍선, 4단계 타임테이블 모달, 관리자 1턴 실행, 4단계 수익률 SVG 아바타

(function () {
  'use strict';

  const VILLAGE_ZONES = [
    { key: 'observatory', label: '시황 관측소', left: 22, top: 44 },
    { key: 'exchange', label: '시세 거래소', left: 76, top: 45 },
    { key: 'vault', label: '개미 금고', left: 26, top: 75 },
    { key: 'bench', label: '수익 벤치', left: 72, top: 75 },
    { key: 'plaza', label: '중앙 광장', left: 49, top: 60 }
  ];

  const state = {
    initialized: false,
    isActive: false,
    isAdmin: false,
    userId: '',
    nickname: '익명개미',
    role: 'USER',
    ants: [],
    myPortfolio: null,
    myPortfolioError: '',
    kstNow: '',
    fxRate: 0,
    selectedAntId: '',
    selectedTurnId: '',
    isRunningTurn: false,
    patrolTimer: null,
    refreshTimer: null,
    actorPositions: {
      bf_ant: { left: 28, top: 62, zoneIdx: 0, motion: 'watch' },
      cm_ant: { left: 68, top: 60, zoneIdx: 1, motion: 'watch' }
    }
  };

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatKrw(num) {
    const val = Math.round(Number(num || 0));
    return `${val.toLocaleString('ko-KR')}원`;
  }

  function formatSignedKrw(num) {
    const val = Math.round(Number(num || 0));
    const sign = val > 0 ? '+' : '';
    return `${sign}${val.toLocaleString('ko-KR')}원`;
  }

  function formatRate(rate) {
    const val = Number(rate || 0);
    const sign = val > 0 ? '+' : '';
    return `${sign}${val.toFixed(2)}%`;
  }

  /**
   * 수익률 연동 4단계 티어 판별
   * 1) 누추: <= -20%
   * 2) 헝클어짐: -20% < r < 0%
   * 3) 깔끔: 0% <= r < +15%
   * 4) 화려: >= +15%
   */
  function getReturnAvatarTier(profitRate) {
    const r = Number(profitRate || 0);
    if (r <= -20) {
      return {
        key: 'shabby',
        name: '누추',
        rangeLabel: '-20% 이하',
        badgeClass: 'bg-stone-100 text-stone-700 border-stone-300',
        cardAccent: 'border-stone-200 bg-stone-50/40'
      };
    }
    if (r < 0) {
      return {
        key: 'messy',
        name: '헝클어짐',
        rangeLabel: '-20% ~ 0%',
        badgeClass: 'bg-amber-50 text-amber-700 border-amber-200',
        cardAccent: 'border-amber-200 bg-amber-50/30'
      };
    }
    if (r < 15) {
      return {
        key: 'neat',
        name: '깔끔',
        rangeLabel: '0% ~ +15%',
        badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
        cardAccent: 'border-emerald-200 bg-emerald-50/25'
      };
    }
    return {
      key: 'glam',
      name: '화려',
      rangeLabel: '+15% 이상',
      badgeClass: 'bg-violet-50 text-violet-700 border-violet-200',
      cardAccent: 'border-violet-200 bg-gradient-to-br from-amber-50/40 to-violet-50/40'
    };
  }

  /**
   * 4단계 수익률 SVG 아바타 생성
   */
  function renderAntAvatarSvg(profitRate, opts = {}) {
    const tier = getReturnAvatarTier(profitRate);
    const size = Number(opts.size || 68);
    const extraClass = opts.className ? ` ${opts.className}` : '';
    const isCm = opts.antId === 'cm_ant';
    const bodyBase = isCm ? '#475569' : '#334155';
    const headBase = isCm ? '#334155' : '#1e293b';

    if (tier.key === 'shabby') {
      return `
        <svg class="ant-sprite-svg${extraClass}" width="${size}" height="${size}" viewBox="0 0 80 80" fill="none" aria-hidden="true">
          <!-- 축 처진 더듬이 -->
          <path d="M32 22 C24 14, 18 20, 15 26" stroke="#475569" stroke-width="2.4" stroke-linecap="round"/>
          <path d="M48 22 C56 14, 62 20, 65 26" stroke="#475569" stroke-width="2.4" stroke-linecap="round"/>
          <!-- 몸통 + 낡은 작업복 & 기운 패치 -->
          <ellipse cx="40" cy="54" rx="15" ry="16" fill="${bodyBase}"/>
          <path d="M27 50 Q40 55 53 50 L52 67 Q40 71 28 67 Z" fill="#78716c"/>
          <rect x="43" y="54" width="7" height="6" rx="1" fill="#a8a29e" stroke="#57534e" stroke-width="0.9"/>
          <path d="M44 57 H49 M46.5 54.5 V59.5" stroke="#57534e" stroke-width="0.8"/>
          <!-- 다리 -->
          <path d="M28 52 L19 59 M28 58 L20 66 M52 52 L61 59 M52 58 L60 66" stroke="#475569" stroke-width="2.4" stroke-linecap="round"/>
          <!-- 머리 -->
          <circle cx="40" cy="31" r="14" fill="${headBase}"/>
          <!-- 반창고 -->
          <rect x="44" y="21" width="9" height="4" rx="1.5" transform="rotate(20 44 21)" fill="#fde68a" stroke="#d97706" stroke-width="0.7"/>
          <!-- 피곤한 눈 + 다크서클 + 땀방울 -->
          <circle cx="34.5" cy="30" r="3" fill="#fff"/>
          <circle cx="45.5" cy="30" r="3" fill="#fff"/>
          <circle cx="34.5" cy="30.8" r="1.5" fill="#0f172a"/>
          <circle cx="45.5" cy="30.8" r="1.5" fill="#0f172a"/>
          <path d="M31.5 34 Q34.5 35.8 37.5 34" stroke="#94a3b8" stroke-width="1.2" stroke-linecap="round"/>
          <path d="M42.5 34 Q45.5 35.8 48.5 34" stroke="#94a3b8" stroke-width="1.2" stroke-linecap="round"/>
          <path d="M35 39 Q40 36.5 45 39" stroke="#cbd5e1" stroke-width="1.7" stroke-linecap="round"/>
          <path d="M56 26 C58 29, 58 32, 56 32 C54 32, 54 29, 56 26 Z" fill="#38bdf8"/>
        </svg>`;
    }

    if (tier.key === 'messy') {
      return `
        <svg class="ant-sprite-svg${extraClass}" width="${size}" height="${size}" viewBox="0 0 80 80" fill="none" aria-hidden="true">
          <!-- 비뚤어진 더듬이 -->
          <path d="M33 21 C27 11, 21 12, 18 16" stroke="#334155" stroke-width="2.5" stroke-linecap="round"/>
          <path d="M47 21 C53 12, 60 15, 62 20" stroke="#334155" stroke-width="2.5" stroke-linecap="round"/>
          <!-- 헝클어진 머리털 -->
          <path d="M34 18 L37 12 L40 17 L44 11 L46 18" stroke="#1e293b" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
          <!-- 몸통 + 셔츠 & 비뚤어진 넥타이 -->
          <ellipse cx="40" cy="54" rx="15" ry="16" fill="${bodyBase}"/>
          <path d="M29 45 Q40 49 51 45 L51 66 Q40 70 29 66 Z" fill="#e2e8f0"/>
          <path d="M40 47 L44 57 L41 64 L36 58 Z" fill="#f59e0b"/>
          <!-- 다리 -->
          <path d="M27 52 L18 57 M27 58 L19 65 M53 52 L62 57 M53 58 L61 65" stroke="#334155" stroke-width="2.4" stroke-linecap="round"/>
          <!-- 머리 -->
          <circle cx="40" cy="31" r="14" fill="${headBase}"/>
          <!-- 고민 눈썹 & 땀 한 방울 -->
          <path d="M30 26 L37 28" stroke="#cbd5e1" stroke-width="1.6" stroke-linecap="round"/>
          <path d="M50 26 L43 28" stroke="#cbd5e1" stroke-width="1.6" stroke-linecap="round"/>
          <circle cx="34.5" cy="31" r="2.9" fill="#fff"/>
          <circle cx="45.5" cy="31" r="2.9" fill="#fff"/>
          <circle cx="35" cy="31" r="1.4" fill="#0f172a"/>
          <circle cx="45" cy="31" r="1.4" fill="#0f172a"/>
          <path d="M36 38.5 Q40 37.5 44 39" stroke="#f8fafc" stroke-width="1.7" stroke-linecap="round"/>
        </svg>`;
    }

    if (tier.key === 'neat') {
      return `
        <svg class="ant-sprite-svg${extraClass}" width="${size}" height="${size}" viewBox="0 0 80 80" fill="none" aria-hidden="true">
          <!-- 반듯한 더듬이 -->
          <path d="M33 20 C29 10, 22 9, 19 11" stroke="#1e293b" stroke-width="2.6" stroke-linecap="round"/>
          <path d="M47 20 C51 10, 58 9, 61 11" stroke="#1e293b" stroke-width="2.6" stroke-linecap="round"/>
          <circle cx="18.5" cy="11" r="2.2" fill="#3b82f6"/>
          <circle cx="61.5" cy="11" r="2.2" fill="#3b82f6"/>
          <!-- 단정한 정장 몸통 -->
          <ellipse cx="40" cy="54" rx="15.5" ry="16" fill="#1e293b"/>
          <path d="M29 45 Q40 49 51 45 L51 67 Q40 71 29 67 Z" fill="#2563eb"/>
          <path d="M35 46 L40 53 L45 46 Z" fill="#ffffff"/>
          <path d="M40 49 L42.5 60 L40 64 L37.5 60 Z" fill="#10b981"/>
          <!-- 다리 -->
          <path d="M27 52 L17 56 M27 58 L19 65 M53 52 L63 56 M53 58 L61 65" stroke="#1e293b" stroke-width="2.5" stroke-linecap="round"/>
          <!-- 머리 -->
          <circle cx="40" cy="31" r="14" fill="${headBase}"/>
          <!-- 밝은 눈 & 미소 -->
          <circle cx="34.5" cy="30" r="3.1" fill="#fff"/>
          <circle cx="45.5" cy="30" r="3.1" fill="#fff"/>
          <circle cx="34.8" cy="30" r="1.5" fill="#0f172a"/>
          <circle cx="45.2" cy="30" r="1.5" fill="#0f172a"/>
          <path d="M35 37.5 Q40 41.5 45 37.5" stroke="#ffffff" stroke-width="1.9" stroke-linecap="round"/>
        </svg>`;
    }

    // tier.key === 'glam' (+15% 이상 화려)
    return `
      <svg class="ant-sprite-svg${extraClass}" width="${size}" height="${size}" viewBox="0 0 80 80" fill="none" aria-hidden="true">
        <!-- 황금 오라 & 반짝이 -->
        <circle cx="40" cy="42" r="31" fill="rgba(250, 204, 21, 0.14)"/>
        <path class="ant-avatar-glam-sparkle" d="M13 24 L15 19 L17 24 L22 26 L17 28 L15 33 L13 28 L8 26 Z" fill="#facc15"/>
        <path class="ant-avatar-glam-sparkle" d="M64 20 L65.5 16 L67 20 L71 21.5 L67 23 L65.5 27 L64 23 L60 21.5 Z" fill="#a855f7"/>
        <!-- 반듯한 금빛 더듬이 -->
        <path d="M33 20 C28 11, 22 10, 19 12" stroke="#b45309" stroke-width="2.6" stroke-linecap="round"/>
        <path d="M47 20 C52 11, 58 10, 61 12" stroke="#b45309" stroke-width="2.6" stroke-linecap="round"/>
        <!-- 로열 망토 + 골드 수트 -->
        <path d="M23 47 Q17 61 24 70 L56 70 Q63 61 57 47 Z" fill="#7c3aed"/>
        <ellipse cx="40" cy="54" rx="15" ry="16" fill="#1e293b"/>
        <path d="M29 45 Q40 49 51 45 L51 67 Q40 71 29 67 Z" fill="#f59e0b"/>
        <path d="M35 46 L40 54 L45 46 Z" fill="#ffffff"/>
        <path d="M40 49 L42.8 60 L40 65 L37.2 60 Z" fill="#7c3aed"/>
        <!-- 다리 -->
        <path d="M27 52 L17 56 M27 58 L19 65 M53 52 L63 56 M53 58 L61 65" stroke="#1e293b" stroke-width="2.5" stroke-linecap="round"/>
        <!-- 머리 & 황금 왕관 -->
        <circle cx="40" cy="31" r="14" fill="${headBase}"/>
        <path d="M29 19 L31 10 L36.5 15 L40 8 L43.5 15 L49 10 L51 19 Z" fill="#facc15" stroke="#b45309" stroke-width="1.2" stroke-linejoin="round"/>
        <!-- 선글라스 & 자신감 미소 -->
        <rect x="29" y="26.5" width="9.5" height="6.2" rx="2" fill="#0f172a" stroke="#facc15" stroke-width="1.1"/>
        <rect x="41.5" y="26.5" width="9.5" height="6.2" rx="2" fill="#0f172a" stroke="#facc15" stroke-width="1.1"/>
        <line x1="38.5" y1="29" x2="41.5" y2="29" stroke="#facc15" stroke-width="1.3"/>
        <path d="M34.5 38 Q40 42.5 45.5 38" stroke="#fde047" stroke-width="2" stroke-linecap="round"/>
      </svg>`;
  }

  function mapActionMeta(actionType) {
    const raw = String(actionType || '관망').trim();
    if (raw === '매수') {
      return { key: 'buy', label: '[매수]', motion: 'buy', badgeClass: 'ant-bubble-badge--buy' };
    }
    if (raw === '매도') {
      return { key: 'sell', label: '[매도]', motion: 'sell', badgeClass: 'ant-bubble-badge--sell' };
    }
    return { key: 'watch', label: '[관망/주시]', motion: 'watch', badgeClass: 'ant-bubble-badge--watch' };
  }

  function getZoneForAction(actionKey, fallbackIdx) {
    if (actionKey === 'buy' || actionKey === 'sell') {
      return VILLAGE_ZONES[1]; // 시세 거래소
    }
    if (actionKey === 'watch') {
      return VILLAGE_ZONES[0]; // 시황 관측소
    }
    return VILLAGE_ZONES[fallbackIdx % VILLAGE_ZONES.length];
  }

  function updateActorDomPositions() {
    const stage = document.getElementById('villageMapStage');
    if (!stage) return;

    state.ants.forEach((ant, idx) => {
      const actorEl = stage.querySelector(`[data-ant-actor="${ant.ant_id}"]`);
      if (!actorEl) return;
      const pos = state.actorPositions[ant.ant_id] || {
        left: idx === 0 ? 28 : 68,
        top: 60,
        motion: 'watch'
      };
      actorEl.style.left = `${pos.left}%`;
      actorEl.style.top = `${pos.top}%`;
      actorEl.setAttribute('data-motion', pos.motion);
    });
  }

  function stepPatrolMotion() {
    if (!state.isActive || state.ants.length === 0) return;
    state.ants.forEach((ant, idx) => {
      const current = state.actorPositions[ant.ant_id] || { left: 30 + idx * 35, top: 60, zoneIdx: idx, motion: 'watch' };
      const actionMeta = mapActionMeta(ant.latest_bubble?.action_type);

      // 이동 상태와 행동(관망/매수/매도) 모션을 자연스럽게 교차 수행
      const shouldWalk = current.motion !== 'walk';
      if (shouldWalk) {
        const nextZoneIdx = (current.zoneIdx + 1 + idx) % VILLAGE_ZONES.length;
        const zone = VILLAGE_ZONES[nextZoneIdx];
        const offsetX = idx === 0 ? -5 : 5;
        const offsetY = idx === 0 ? 4 : -4;
        state.actorPositions[ant.ant_id] = {
          left: Math.max(15, Math.min(85, zone.left + offsetX)),
          top: Math.max(38, Math.min(82, zone.top + offsetY)),
          zoneIdx: nextZoneIdx,
          motion: 'walk'
        };
      } else {
        const targetZone = getZoneForAction(actionMeta.key, idx);
        const offsetX = idx === 0 ? -6 : 6;
        state.actorPositions[ant.ant_id] = {
          left: Math.max(15, Math.min(85, targetZone.left + offsetX)),
          top: Math.max(38, Math.min(82, targetZone.top + 6)),
          zoneIdx: current.zoneIdx,
          motion: actionMeta.motion
        };
      }
    });
    updateActorDomPositions();
  }

  function startTimers() {
    stopTimers();
    state.patrolTimer = window.setInterval(stepPatrolMotion, 2800);
    state.refreshTimer = window.setInterval(() => {
      if (state.isActive && !document.hidden) {
        refreshAll({ silent: true });
      }
    }, 30000);
  }

  function stopTimers() {
    if (state.patrolTimer) {
      clearInterval(state.patrolTimer);
      state.patrolTimer = null;
    }
    if (state.refreshTimer) {
      clearInterval(state.refreshTimer);
      state.refreshTimer = null;
    }
  }

  function renderAdminToolbar() {
    const bar = document.getElementById('villageAdminControls');
    if (!bar) return;
    bar.classList.toggle('hidden', !state.isAdmin);
    bar.classList.toggle('flex', state.isAdmin);

    const btnAll = document.getElementById('btnVillageRunAllTurn');
    const btnSingle = document.getElementById('btnVillageRunSingleTurn');
    const btnReset = document.getElementById('btnVillageResetNpc');
    const selectAnt = document.getElementById('villageTargetAntSelect');
    if (btnAll) btnAll.disabled = state.isRunningTurn;
    if (btnSingle) btnSingle.disabled = state.isRunningTurn;
    if (btnReset) btnReset.disabled = state.isRunningTurn;
    if (selectAnt) selectAnt.disabled = state.isRunningTurn;
  }

  function setVillageStatusMessage(message, type = 'info') {
    const box = document.getElementById('villageActionStatusMsg');
    if (!box) return;
    if (!message) {
      box.className = 'hidden text-xs font-medium px-3 py-2 rounded-lg';
      box.textContent = '';
      return;
    }
    const styles = {
      info: 'bg-blue-50 text-blue-700 border border-blue-200',
      success: 'bg-emerald-50 text-emerald-700 border border-emerald-200',
      error: 'bg-rose-50 text-rose-700 border border-rose-200'
    };
    box.className = `text-xs font-medium px-3 py-2 rounded-lg ${styles[type] || styles.info}`;
    box.textContent = message;
  }

  function renderVillageMap() {
    const stage = document.getElementById('villageMapStage');
    if (!stage) return;

    const landmarksHtml = VILLAGE_ZONES.filter(z => z.key !== 'plaza').map(z => `
      <div class="village-landmark" style="left:${z.left}%;top:${z.top}%;transform:translate(-50%,-50%);">
        <span class="village-landmark-icon" aria-hidden="true">${
          z.key === 'observatory' ? '🔭' : z.key === 'exchange' ? '🏛️' : z.key === 'vault' ? '🏦' : '🪑'
        }</span>
        <span class="village-landmark-label">${escapeHtml(z.label)}</span>
      </div>
    `).join('');

    const actorsHtml = state.ants.map((ant, idx) => {
      const bubble = ant.latest_bubble || {};
      const actionMeta = mapActionMeta(bubble.action_type);
      const pos = state.actorPositions[ant.ant_id] || {
        left: idx === 0 ? 28 : 68,
        top: 62,
        motion: actionMeta.motion
      };
      const tier = getReturnAvatarTier(ant.profit_rate);

      return `
        <button type="button"
                class="village-ant-actor"
                data-ant-actor="${escapeHtml(ant.ant_id)}"
                data-motion="${escapeHtml(pos.motion)}"
                style="left:${pos.left}%;top:${pos.top}%;"
                onclick="window.VillageAntsUI.openTimetable('${escapeHtml(ant.ant_id)}')"
                aria-label="${escapeHtml(ant.nickname)} 4단계 타임테이블 보기">
          <div class="ant-speech-bubble" data-action="${escapeHtml(actionMeta.key)}">
            <div class="flex items-center justify-between gap-1.5">
              <span class="ant-bubble-badge ${actionMeta.badgeClass}">${escapeHtml(actionMeta.label)}</span>
              <span class="text-[10px] font-semibold text-slate-400 tabular-nums">${escapeHtml(formatRate(ant.profit_rate))}</span>
            </div>
            <p class="ant-bubble-headline">${escapeHtml(bubble.headline || '시장 상황을 살피고 있습니다.')}</p>
          </div>
          <div class="ant-sprite-wrap">
            <div class="ant-sprite-shadow"></div>
            ${renderAntAvatarSvg(ant.profit_rate, { size: 68, antId: ant.ant_id })}
          </div>
          <div class="ant-nameplate">
            <span>${escapeHtml(ant.nickname)}</span>
            <span class="text-[10px] text-amber-300">${escapeHtml(tier.name)}</span>
          </div>
        </button>
      `;
    }).join('');

    stage.innerHTML = `
      <div class="village-cloud village-cloud--1"></div>
      <div class="village-cloud village-cloud--2"></div>
      <div class="village-plaza-path"></div>
      ${landmarksHtml}
      ${actorsHtml || '<div class="absolute inset-0 flex items-center justify-center text-xs text-slate-500 font-medium">개미 데이터를 불러오는 중입니다...</div>'}
    `;
  }

  function renderParticipantCards() {
    const grid = document.getElementById('villageCardsGrid');
    if (!grid) return;

    const npcCardsHtml = state.ants.map(ant => {
      const tier = getReturnAvatarTier(ant.profit_rate);
      const bubble = ant.latest_bubble || {};
      const actionMeta = mapActionMeta(bubble.action_type);
      const profitRate = Number(ant.profit_rate || 0);
      const rateCls = profitRate > 0 ? 'text-emerald-600' : profitRate < 0 ? 'text-rose-600' : 'text-slate-600';
      const topHoldings = (ant.holdings || []).slice(0, 3).map(h =>
        `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white border border-slate-200 text-[11px] text-slate-700">
           <span class="font-semibold">${escapeHtml(h.asset_name || h.ticker)}</span>
           <span class="tabular-nums ${Number(h.profit_rate) >= 0 ? 'text-emerald-600' : 'text-rose-600'}">${escapeHtml(formatRate(h.profit_rate))}</span>
         </span>`
      ).join('');

      return `
        <article class="rounded-xl border ${tier.cardAccent} p-4 shadow-sm flex flex-col justify-between gap-3">
          <div class="flex items-start gap-3">
            <div class="shrink-0 w-16 h-16 rounded-xl bg-white border border-slate-200 flex items-center justify-center shadow-inner">
              ${renderAntAvatarSvg(ant.profit_rate, { size: 58, antId: ant.ant_id })}
            </div>
            <div class="min-w-0 flex-1">
              <div class="flex items-center flex-wrap gap-1.5">
                <h3 class="font-bold text-slate-900 text-sm">${escapeHtml(ant.nickname)}</h3>
                <span class="text-[10px] font-bold px-2 py-0.5 rounded-full border ${tier.badgeClass}">${escapeHtml(tier.name)} 아바타</span>
                <span class="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">${escapeHtml(ant.tier || '개미')}</span>
              </div>
              <p class="text-[11px] text-slate-500 mt-0.5">${escapeHtml(ant.strategy_name || '')}</p>
              <div class="mt-2 flex items-baseline gap-2 flex-wrap">
                <span class="text-base font-extrabold text-slate-900 tabular-nums">${escapeHtml(formatKrw(ant.net_worth))}</span>
                <span class="text-xs font-bold tabular-nums ${rateCls}">${escapeHtml(formatRate(profitRate))}</span>
              </div>
              <p class="text-[11px] text-slate-500 tabular-nums mt-0.5">
                손익 ${escapeHtml(formatSignedKrw(ant.profit_amount))} · 현금 ${escapeHtml(formatKrw(ant.cash_balance))}
              </p>
            </div>
          </div>

          <div class="rounded-lg bg-white/90 border border-slate-200/80 px-3 py-2 text-xs">
            <div class="flex items-center justify-between gap-2 mb-1">
              <span class="ant-bubble-badge ${actionMeta.badgeClass}">${escapeHtml(actionMeta.label)}</span>
              <span class="text-[10px] text-slate-400 font-mono">${escapeHtml(bubble.created_at || '-')}</span>
            </div>
            <p class="text-slate-700 font-medium leading-snug">${escapeHtml(bubble.headline || '-')}</p>
          </div>

          ${topHoldings ? `<div class="flex flex-wrap gap-1.5">${topHoldings}</div>` : '<p class="text-[11px] text-slate-400">보유 종목 없음 (현금 대기 중)</p>'}

          <div class="pt-1 flex items-center justify-between gap-2 border-t border-slate-200/70">
            <span class="text-[10px] text-slate-400">NPC 초기자본 50,000,000원</span>
            <button type="button"
                    onclick="window.VillageAntsUI.openTimetable('${escapeHtml(ant.ant_id)}')"
                    class="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold transition cursor-pointer active:scale-95">
              4단계 타임테이블
            </button>
          </div>
        </article>
      `;
    }).join('');

    // 로그인 사용자 본인 포트폴리오 카드 (초기자본 0원, {user_id}_ALL 기준)
    const mySummary = state.myPortfolio?.summary || null;
    const myNetWorth = Number(mySummary?.netWorth || 0);
    const myInvested = Number(mySummary?.invested || 0);
    const myProfitAmt = Number(mySummary?.profitAmount || 0);
    const myProfitRate = Number(mySummary?.netProfitRate ?? mySummary?.stockProfitRate ?? 0);
    const myTier = getReturnAvatarTier(myProfitRate);
    const myRateCls = myProfitRate > 0 ? 'text-emerald-600' : myProfitRate < 0 ? 'text-rose-600' : 'text-slate-600';
    const userAllKey = `${state.userId || 'user'}_ALL`;

    const myCardHtml = `
      <article class="rounded-xl border ${myTier.cardAccent} p-4 shadow-sm flex flex-col justify-between gap-3">
        <div class="flex items-start gap-3">
          <div class="shrink-0 w-16 h-16 rounded-xl bg-white border border-slate-200 flex items-center justify-center shadow-inner">
            ${renderAntAvatarSvg(myProfitRate, { size: 58, antId: 'self_user' })}
          </div>
          <div class="min-w-0 flex-1">
            <div class="flex items-center flex-wrap gap-1.5">
              <h3 class="font-bold text-slate-900 text-sm">${escapeHtml(state.nickname)} (나)</h3>
              <span class="text-[10px] font-bold px-2 py-0.5 rounded-full border ${myTier.badgeClass}">${escapeHtml(myTier.name)} 아바타</span>
              <span class="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200">내 포트폴리오</span>
            </div>
            <p class="text-[11px] text-slate-500 mt-0.5 font-mono">${escapeHtml(userAllKey)} · 초기자본 0원 기준</p>
            ${
              state.myPortfolioError
                ? `<p class="text-xs text-rose-600 font-medium mt-2">${escapeHtml(state.myPortfolioError)}</p>`
                : `
                  <div class="mt-2 flex items-baseline gap-2 flex-wrap">
                    <span class="text-base font-extrabold text-slate-900 tabular-nums">${escapeHtml(formatKrw(myNetWorth))}</span>
                    <span class="text-xs font-bold tabular-nums ${myRateCls}">${escapeHtml(formatRate(myProfitRate))}</span>
                  </div>
                  <p class="text-[11px] text-slate-500 tabular-nums mt-0.5">
                    투자원금 ${escapeHtml(formatKrw(myInvested))} · 평가손익 ${escapeHtml(formatSignedKrw(myProfitAmt))}
                  </p>
                `
            }
          </div>
        </div>

        <div class="rounded-lg bg-white/90 border border-slate-200/80 px-3 py-2 text-[11px] text-slate-600 space-y-1">
          <div class="flex items-center justify-between">
            <span class="font-semibold text-slate-700">수익률 아바타 기준</span>
            <span class="font-bold text-slate-800">${escapeHtml(myTier.name)} (${escapeHtml(myTier.rangeLabel)})</span>
          </div>
          <p class="text-slate-500">누추 ≤ -20% · 헝클어짐 -20~0% · 깔끔 0~+15% · 화려 +15% 이상</p>
        </div>

        <div class="pt-1 flex items-center justify-between gap-2 border-t border-slate-200/70">
          <span class="text-[10px] text-slate-400">실제 보유 계좌 통합 수익률 연동</span>
          <button type="button"
                  onclick="window.VillageAntsUI.openMyPortfolioModal()"
                  class="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold transition cursor-pointer active:scale-95">
            포트폴리오 보기
          </button>
        </div>
      </article>
    `;

    grid.innerHTML = npcCardsHtml + myCardHtml;
  }

  function renderHeaderMeta() {
    const metaEl = document.getElementById('villageMetaBadge');
    if (!metaEl) return;
    const fxText = state.fxRate > 0 ? `USD/KRW ${Math.round(state.fxRate).toLocaleString('ko-KR')}원` : '환율 확인 중';
    const timeText = state.kstNow ? `KST ${state.kstNow}` : 'KST 대기';
    metaEl.textContent = `${timeText} · ${fxText}`;
  }

  async function fetchVillageAnts() {
    const res = await fetch(`/api/village-ants?t=${Date.now()}`, { cache: 'no-store' });
    const data = await res.json();
    if (!res.ok || !data.success) {
      throw new Error(data.error || '개미 빌리지 데이터를 불러오지 못했습니다.');
    }

    state.ants = Array.isArray(data.ants) ? data.ants : [];
    state.kstNow = data.kst_now || '';
    state.fxRate = Number(data.fx_rate || 0);

    // 최신 행동에 맞춰 초기 위치가 없으면 배치
    state.ants.forEach((ant, idx) => {
      if (!state.actorPositions[ant.ant_id]) {
        const meta = mapActionMeta(ant.latest_bubble?.action_type);
        const zone = getZoneForAction(meta.key, idx);
        state.actorPositions[ant.ant_id] = {
          left: Math.max(16, Math.min(84, zone.left + (idx === 0 ? -5 : 5))),
          top: Math.max(40, Math.min(80, zone.top + 4)),
          zoneIdx: idx,
          motion: meta.motion
        };
      }
    });
  }

  async function fetchMyPortfolioAll() {
    try {
      const res = await fetch(`/api/portfolio?account=ALL&t=${Date.now()}`, { cache: 'no-store' });
      const data = await res.json();
      if (!res.ok || !data.success) {
        state.myPortfolio = null;
        state.myPortfolioError = data.error || '본인 포트폴리오를 불러오지 못했습니다.';
        return;
      }
      state.myPortfolio = data;
      state.myPortfolioError = '';
      if (data.currentUser) state.userId = String(data.currentUser);
    } catch (err) {
      state.myPortfolio = null;
      state.myPortfolioError = err.message || '포트폴리오 조회 오류';
    }
  }

  async function refreshAll(opts = {}) {
    try {
      await Promise.all([fetchVillageAnts(), fetchMyPortfolioAll()]);
      renderHeaderMeta();
      renderVillageMap();
      renderParticipantCards();
      renderAdminToolbar();

      const dialog = document.getElementById('villageTimetableDialog');
      if (dialog && dialog.open && state.selectedAntId) {
        renderTimetableModalContent(state.selectedAntId, state.selectedTurnId);
      }

      const myDialog = document.getElementById('villageMyPortfolioDialog');
      if (myDialog && myDialog.open) {
        renderMyPortfolioModalContent();
      }

      if (!opts.silent) {
        setVillageStatusMessage('', 'info');
      }
    } catch (err) {
      setVillageStatusMessage(err.message || '개미 빌리지 조회 실패', 'error');
    }
  }

  function groupTimetablesByTurn(ant) {
    const groups = new Map();
    const recent = Array.isArray(ant.recent_timetables) ? ant.recent_timetables : [];

    recent.forEach(step => {
      if (!step?.turn_id) return;
      if (!groups.has(step.turn_id)) {
        groups.set(step.turn_id, []);
      }
      groups.get(step.turn_id).push(step);
    });

    if (groups.size === 0 && Array.isArray(ant.latest_timetable) && ant.latest_timetable.length > 0) {
      const tid = ant.latest_timetable[0].turn_id || 'latest';
      groups.set(tid, ant.latest_timetable);
    }

    const turns = [];
    groups.forEach((steps, turnId) => {
      const sorted = [...steps].sort((a, b) => Number(a.step_order) - Number(b.step_order));
      const timeLabel = sorted[0]?.created_at || '';
      turns.push({ turnId, timeLabel, steps: sorted });
    });

    turns.sort((a, b) => String(b.timeLabel).localeCompare(String(a.timeLabel)));
    return turns;
  }

  function formatStepDetailPills(detail) {
    if (!detail || typeof detail !== 'object') return '';
    const entries = [];
    if (detail.asset_name || detail.ticker) {
      entries.push(`종목: ${detail.asset_name || detail.ticker}`);
    }
    if (detail.action_type) entries.push(`행동: ${detail.action_type}`);
    if (Number(detail.quantity) > 0) entries.push(`수량: ${Number(detail.quantity).toLocaleString('ko-KR')}주`);
    if (Number(detail.unit_price) > 0) entries.push(`단가: ${formatKrw(detail.unit_price)}`);
    if (Number(detail.settle_amount) > 0) entries.push(`금액: ${formatKrw(detail.settle_amount)}`);
    if (Number(detail.fx_rate) > 0) entries.push(`환율: ${Math.round(detail.fx_rate).toLocaleString('ko-KR')}원`);

    if (entries.length === 0) return '';
    return `<div class="mt-2 flex flex-wrap gap-1.5">${entries
      .map(txt => `<span class="px-2 py-0.5 rounded bg-slate-100 text-slate-600 text-[11px] font-medium">${escapeHtml(txt)}</span>`)
      .join('')}</div>`;
  }

  function renderTimetableModalContent(antId, preferredTurnId) {
    const ant = state.ants.find(a => a.ant_id === antId);
    if (!ant) return;

    const headerEl = document.getElementById('villageTimetableHeader');
    const turnSelectWrap = document.getElementById('villageTimetableTurnSelectWrap');
    const turnSelect = document.getElementById('villageTimetableTurnSelect');
    const bodyEl = document.getElementById('villageTimetableBody');
    const adminRunBtn = document.getElementById('btnModalRunSingleAntTurn');

    const tier = getReturnAvatarTier(ant.profit_rate);
    const rateCls = Number(ant.profit_rate) > 0 ? 'text-emerald-600' : Number(ant.profit_rate) < 0 ? 'text-rose-600' : 'text-slate-600';

    if (headerEl) {
      headerEl.innerHTML = `
        <div class="flex items-center gap-3 min-w-0">
          <div class="shrink-0 w-12 h-12 rounded-xl bg-white border border-slate-200 flex items-center justify-center">
            ${renderAntAvatarSvg(ant.profit_rate, { size: 44, antId: ant.ant_id })}
          </div>
          <div class="min-w-0">
            <div class="flex items-center gap-1.5 flex-wrap">
              <h3 id="villageTimetableTitle" class="font-bold text-slate-900 text-sm sm:text-base">${escapeHtml(ant.nickname)} 타임테이블</h3>
              <span class="text-[10px] font-bold px-2 py-0.5 rounded-full border ${tier.badgeClass}">${escapeHtml(tier.name)}</span>
            </div>
            <p class="text-[11px] text-slate-500 truncate">
              ${escapeHtml(ant.strategy_name)} · 순자산 ${escapeHtml(formatKrw(ant.net_worth))}
              <span class="font-bold ${rateCls}">(${escapeHtml(formatRate(ant.profit_rate))})</span>
            </p>
          </div>
        </div>
      `;
    }

    if (adminRunBtn) {
      adminRunBtn.classList.toggle('hidden', !state.isAdmin);
      adminRunBtn.disabled = state.isRunningTurn;
      adminRunBtn.onclick = () => runTurn(ant.ant_id);
    }

    const turns = groupTimetablesByTurn(ant);
    const activeTurn = turns.find(t => t.turnId === preferredTurnId) || turns[0] || null;
    state.selectedTurnId = activeTurn ? activeTurn.turnId : '';

    if (turnSelectWrap && turnSelect) {
      if (turns.length > 0) {
        turnSelectWrap.classList.remove('hidden');
        turnSelect.innerHTML = turns.map((t, idx) =>
          `<option value="${escapeHtml(t.turnId)}" ${t.turnId === state.selectedTurnId ? 'selected' : ''}>
            ${idx === 0 ? '[최신] ' : ''}${escapeHtml(t.timeLabel || t.turnId)}
          </option>`
        ).join('');
      } else {
        turnSelectWrap.classList.add('hidden');
      }
    }

    if (!bodyEl) return;

    if (!activeTurn || activeTurn.steps.length === 0) {
      bodyEl.innerHTML = `
        <div class="py-10 text-center text-xs text-slate-500">
          아직 기록된 4단계 타임테이블이 없습니다.<br>
          ${state.isAdmin ? '상단 또는 아래의 1턴 실행 버튼으로 시뮬레이션을 실행할 수 있습니다.' : '관리자가 턴을 실행하면 4단계 의사결정 이력이 표시됩니다.'}
        </div>
      `;
      return;
    }

    const stepColors = {
      1: 'bg-sky-600 text-white',
      2: 'bg-indigo-600 text-white',
      3: 'bg-amber-600 text-white',
      4: 'bg-emerald-600 text-white'
    };

    const stepsHtml = activeTurn.steps.map(step => {
      const orderNum = Number(step.step_order || 1);
      const badgeCls = stepColors[orderNum] || 'bg-slate-700 text-white';
      return `
        <li class="timetable-step-item pb-4 last:pb-0">
          <span class="absolute left-0 top-0.5 w-7 h-7 rounded-full ${badgeCls} text-xs font-extrabold flex items-center justify-center shadow-sm">
            ${orderNum}
          </span>
          <div class="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
            <div class="flex items-center justify-between gap-2 flex-wrap">
              <span class="font-bold text-slate-900 text-xs sm:text-sm">${escapeHtml(step.step_title || `단계 ${orderNum}`)}</span>
              <div class="flex items-center gap-1.5">
                <span class="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700">${escapeHtml(step.status || 'DONE')}</span>
                <span class="text-[10px] text-slate-400 font-mono">${escapeHtml(step.created_at || '')}</span>
              </div>
            </div>
            <p class="mt-1.5 text-xs text-slate-700 leading-relaxed">${escapeHtml(step.summary || '-')}</p>
            ${formatStepDetailPills(step.detail)}
          </div>
        </li>
      `;
    }).join('');

    bodyEl.innerHTML = `
      <ol class="timetable-step-list space-y-1">
        ${stepsHtml}
      </ol>
    `;
  }

  function openTimetable(antId) {
    state.selectedAntId = antId;
    state.selectedTurnId = '';
    renderTimetableModalContent(antId, '');

    const dialog = document.getElementById('villageTimetableDialog');
    if (dialog && typeof dialog.showModal === 'function' && !dialog.open) {
      dialog.showModal();
    }
  }

  function closeTimetable() {
    const dialog = document.getElementById('villageTimetableDialog');
    if (dialog && dialog.open) {
      dialog.close();
    }
  }

  function extractHoldingEvalKrw(h) {
    const directKrw = Number(h.eval_amount_krw ?? h.evalAmountKrw ?? 0);
    if (directKrw > 0) return directKrw;
    const rawEval = Number(h.eval_amount ?? h.evalAmount ?? 0);
    const isUsd = String(h.currency || '').toUpperCase() === 'USD';
    if (isUsd && state.fxRate > 0) {
      return rawEval * state.fxRate;
    }
    return rawEval;
  }

  function computeDailyProfitInfo(summary, holdings) {
    const directAmt = summary?.dailyProfitAmount ?? summary?.dailyProfit ?? summary?.dayProfitAmount ?? state.myPortfolio?.dailyProfit?.amount;
    const directRate = summary?.dailyProfitRate ?? summary?.dailyReturnRate ?? summary?.dayProfitRate ?? state.myPortfolio?.dailyProfit?.rate;
    if (directAmt !== undefined && directAmt !== null) {
      const amt = Number(directAmt || 0);
      const netWorth = Number(summary?.netWorth || 0);
      const rate = directRate !== undefined && directRate !== null
        ? Number(directRate)
        : (netWorth - amt > 0 ? Number(((amt / (netWorth - amt)) * 100).toFixed(2)) : 0);
      return { amount: amt, rate, hasData: true };
    }

    if (Array.isArray(holdings) && holdings.length > 0) {
      let totalDailyAmt = 0;
      let totalPrevEval = 0;
      let foundChange = false;
      holdings.forEach(h => {
        const evalKrw = extractHoldingEvalKrw(h);
        const chgRate = Number(h.change_rate ?? h.changeRate ?? 0);
        if (evalKrw > 0 && chgRate !== 0) {
          foundChange = true;
          const prevEval = evalKrw / (1 + chgRate / 100);
          totalDailyAmt += (evalKrw - prevEval);
          totalPrevEval += prevEval;
        } else if (evalKrw > 0) {
          totalPrevEval += evalKrw;
        }
      });
      const rate = totalPrevEval > 0 ? Number(((totalDailyAmt / totalPrevEval) * 100).toFixed(2)) : 0;
      return { amount: totalDailyAmt, rate, hasData: foundChange || totalPrevEval > 0 };
    }

    return { amount: 0, rate: 0, hasData: false };
  }

  function renderMyPortfolioModalContent() {
    const headerEl = document.getElementById('villageMyPortfolioHeader');
    const bodyEl = document.getElementById('villageMyPortfolioBody');
    const summary = state.myPortfolio?.summary || null;
    const userAllKey = `${state.userId || 'user'}_ALL`;

    const netWorth = Number(summary?.netWorth || 0);
    const invested = Number(summary?.invested || 0);
    const profitAmt = Number(summary?.profitAmount || 0);
    const profitRate = Number(summary?.netProfitRate ?? summary?.stockProfitRate ?? 0);
    const tier = getReturnAvatarTier(profitRate);
    const rateCls = profitRate > 0 ? 'text-emerald-600' : profitRate < 0 ? 'text-rose-600' : 'text-slate-600';

    if (headerEl) {
      headerEl.innerHTML = `
        <div class="flex items-center gap-3 min-w-0">
          <div class="shrink-0 w-12 h-12 rounded-xl bg-white border border-slate-200 flex items-center justify-center">
            ${renderAntAvatarSvg(profitRate, { size: 44, antId: 'self_user' })}
          </div>
          <div class="min-w-0">
            <div class="flex items-center gap-1.5 flex-wrap">
              <h3 id="villageMyPortfolioTitle" class="font-bold text-slate-900 text-sm sm:text-base">${escapeHtml(state.nickname)} 미니 자산현황</h3>
              <span class="text-[10px] font-bold px-2 py-0.5 rounded-full border ${tier.badgeClass}">${escapeHtml(tier.name)}</span>
            </div>
            <p class="text-[11px] text-slate-500 truncate font-mono">
              ${escapeHtml(userAllKey)} · 순자산 ${escapeHtml(formatKrw(netWorth))}
              <span class="font-bold ${rateCls}">(${escapeHtml(formatRate(profitRate))})</span>
            </p>
          </div>
        </div>
      `;
    }

    if (!bodyEl) return;

    if (state.myPortfolioError || !summary) {
      bodyEl.innerHTML = `
        <div class="py-10 text-center text-xs text-rose-600 font-medium">
          ${escapeHtml(state.myPortfolioError || '포트폴리오 정보를 불러올 수 없습니다.')}
        </div>
      `;
      return;
    }

    const holdings = Array.isArray(state.myPortfolio?.holdings)
      ? state.myPortfolio.holdings
      : (Array.isArray(state.myPortfolio?.assets) ? state.myPortfolio.assets : []);

    const cashBalance = Number(summary.cashBalance ?? summary.cash_balance ?? 0);
    const stockEval = Number(summary.totalStockEval ?? summary.stockEval ?? summary.total_stock_eval ?? Math.max(0, netWorth - cashBalance));
    const cashWeight = netWorth > 0
      ? Number((summary.cashWeight != null ? summary.cashWeight : (cashBalance / netWorth) * 100).toFixed(1))
      : 0;
    const stockWeight = netWorth > 0 ? Number(Math.max(0, 100 - cashWeight).toFixed(1)) : 0;

    const dailyInfo = computeDailyProfitInfo(summary, holdings);
    const dailyCls = dailyInfo.amount > 0 ? 'text-emerald-600' : dailyInfo.amount < 0 ? 'text-rose-600' : 'text-slate-700';
    const cumCls = profitAmt > 0 ? 'text-emerald-600' : profitAmt < 0 ? 'text-rose-600' : 'text-slate-700';

    const topHoldings = [...holdings]
      .filter(h => Number(h.quantity || 0) > 0)
      .sort((a, b) => extractHoldingEvalKrw(b) - extractHoldingEvalKrw(a))
      .slice(0, 5);

    const topHoldingsHtml = topHoldings.length > 0
      ? topHoldings.map(h => {
          const evalKrw = extractHoldingEvalKrw(h);
          const hProfitRate = Number(h.profit_rate ?? h.profitRate ?? 0);
          const hWeight = netWorth > 0 ? Number(((evalKrw / netWorth) * 100).toFixed(1)) : 0;
          const hCls = hProfitRate > 0 ? 'text-emerald-600' : hProfitRate < 0 ? 'text-rose-600' : 'text-slate-600';
          return `
            <li class="flex items-center justify-between gap-3 py-2 border-b border-slate-100 last:border-b-0 text-xs">
              <div class="min-w-0">
                <div class="font-bold text-slate-900 truncate">${escapeHtml(h.asset_name || h.assetName || h.ticker)}</div>
                <div class="text-[11px] text-slate-400 font-mono">${escapeHtml(h.ticker)} · ${Number(h.quantity || 0).toLocaleString('ko-KR')}주 · 비중 ${hWeight}%</div>
              </div>
              <div class="text-right shrink-0 tabular-nums">
                <div class="font-bold text-slate-900">${escapeHtml(formatKrw(evalKrw))}</div>
                <div class="text-[11px] font-bold ${hCls}">${escapeHtml(formatRate(hProfitRate))}</div>
              </div>
            </li>
          `;
        }).join('')
      : '<p class="py-4 text-center text-xs text-slate-400">보유 중인 종목이 없습니다.</p>';

    bodyEl.innerHTML = `
      <div class="space-y-4">
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <div class="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
            <div class="text-[11px] font-semibold text-slate-500">총 순자산 (${escapeHtml(userAllKey)})</div>
            <div class="mt-1 text-base font-extrabold text-slate-900 tabular-nums">${escapeHtml(formatKrw(netWorth))}</div>
            <div class="text-[11px] text-slate-400 tabular-nums mt-0.5">투자원금 ${escapeHtml(formatKrw(invested))}</div>
          </div>
          <div class="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
            <div class="text-[11px] font-semibold text-slate-500">일간 손익</div>
            <div class="mt-1 text-base font-extrabold tabular-nums ${dailyCls}">${escapeHtml(formatSignedKrw(dailyInfo.amount))}</div>
            <div class="text-[11px] font-bold tabular-nums ${dailyCls} mt-0.5">${escapeHtml(formatRate(dailyInfo.rate))}</div>
          </div>
          <div class="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
            <div class="text-[11px] font-semibold text-slate-500">누적 손익</div>
            <div class="mt-1 text-base font-extrabold tabular-nums ${cumCls}">${escapeHtml(formatSignedKrw(profitAmt))}</div>
            <div class="text-[11px] font-bold tabular-nums ${cumCls} mt-0.5">${escapeHtml(formatRate(profitRate))}</div>
          </div>
        </div>

        <div class="rounded-xl border border-slate-200 bg-white p-3.5 space-y-2">
          <div class="flex items-center justify-between text-xs">
            <span class="font-bold text-slate-800">현금 · 주식 비중</span>
            <span class="text-[11px] text-slate-500 tabular-nums">현금 ${cashWeight}% · 주식 ${stockWeight}%</span>
          </div>
          <div class="w-full h-2.5 rounded-full bg-slate-100 overflow-hidden flex">
            <div class="bg-emerald-500 h-full" style="width:${Math.max(0, Math.min(100, cashWeight))}%"></div>
            <div class="bg-blue-600 h-full" style="width:${Math.max(0, Math.min(100, stockWeight))}%"></div>
          </div>
          <div class="flex items-center justify-between text-[11px] text-slate-600 tabular-nums">
            <span class="inline-flex items-center gap-1.5"><span class="w-2 h-2 rounded-full bg-emerald-500"></span>현금 ${escapeHtml(formatKrw(cashBalance))}</span>
            <span class="inline-flex items-center gap-1.5"><span class="w-2 h-2 rounded-full bg-blue-600"></span>주식 ${escapeHtml(formatKrw(stockEval))}</span>
          </div>
        </div>

        <div class="rounded-xl border border-slate-200 bg-white p-3.5">
          <div class="flex items-center justify-between mb-2">
            <h4 class="text-xs font-bold text-slate-800">상위 보유 종목 요약</h4>
            <span class="text-[11px] text-slate-400">총 ${holdings.filter(h => Number(h.quantity || 0) > 0).length}종목 중 상위 ${topHoldings.length}</span>
          </div>
          <ul>
            ${topHoldingsHtml}
          </ul>
        </div>
      </div>
    `;
  }

  function openMyPortfolioModal() {
    renderMyPortfolioModalContent();
    const dialog = document.getElementById('villageMyPortfolioDialog');
    if (dialog && typeof dialog.showModal === 'function' && !dialog.open) {
      dialog.showModal();
    }
  }

  function closeMyPortfolioModal() {
    const dialog = document.getElementById('villageMyPortfolioDialog');
    if (dialog && dialog.open) {
      dialog.close();
    }
  }

  function openResetNpcModal() {
    if (!state.isAdmin || state.isRunningTurn) return;
    const step2Box = document.getElementById('villageResetStep2Box');
    const btnStep1 = document.getElementById('btnVillageResetStep1Next');
    const btnExec = document.getElementById('btnVillageResetConfirmExecute');
    const targetSelect = document.getElementById('villageResetTargetSelect');

    if (step2Box) step2Box.classList.add('hidden');
    if (btnStep1) btnStep1.classList.remove('hidden');
    if (btnExec) {
      btnExec.classList.add('hidden');
      btnExec.disabled = false;
    }
    if (targetSelect) targetSelect.disabled = false;

    const dialog = document.getElementById('villageResetConfirmDialog');
    if (dialog && typeof dialog.showModal === 'function' && !dialog.open) {
      dialog.showModal();
    }
  }

  function closeResetNpcModal() {
    const dialog = document.getElementById('villageResetConfirmDialog');
    if (dialog && dialog.open) {
      dialog.close();
    }
  }

  function advanceResetNpcStep() {
    const targetSelect = document.getElementById('villageResetTargetSelect');
    const antId = targetSelect ? targetSelect.value : '';
    const targetLabel = antId
      ? (state.ants.find(a => a.ant_id === antId)?.nickname || antId)
      : '전체 NPC (BF개미 + CM개미)';

    const step2Box = document.getElementById('villageResetStep2Box');
    const step2Text = document.getElementById('villageResetStep2Text');
    const btnStep1 = document.getElementById('btnVillageResetStep1Next');
    const btnExec = document.getElementById('btnVillageResetConfirmExecute');

    if (step2Text) {
      step2Text.textContent = `[${targetLabel}]의 보유종목·거래내역·스냅샷·로그·타임테이블을 모두 삭제하고 초기 자본 50,000,000원으로 되돌립니다. 계속하시겠습니까?`;
    }
    if (step2Box) step2Box.classList.remove('hidden');
    if (btnStep1) btnStep1.classList.add('hidden');
    if (btnExec) btnExec.classList.remove('hidden');
    if (targetSelect) targetSelect.disabled = true;
  }

  async function executeResetNpc() {
    if (!state.isAdmin || state.isRunningTurn) return;

    const targetSelect = document.getElementById('villageResetTargetSelect');
    const antId = targetSelect ? targetSelect.value.trim() : '';
    const btnExec = document.getElementById('btnVillageResetConfirmExecute');

    state.isRunningTurn = true;
    renderAdminToolbar();
    if (btnExec) btnExec.disabled = true;

    const targetLabel = antId
      ? (state.ants.find(a => a.ant_id === antId)?.nickname || antId)
      : '전체 NPC';
    setVillageStatusMessage(`${targetLabel} 초기상태 리셋을 진행 중입니다...`, 'info');

    try {
      const payload = antId ? { action: 'reset_npc', ant_id: antId } : { action: 'reset_npc' };
      const res = await fetch('/api/village-ants', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'NPC 초기화에 실패했습니다.');
      }

      (data.results || []).forEach((r, idx) => {
        state.actorPositions[r.ant_id] = {
          left: r.ant_id === 'bf_ant' ? 28 : 68,
          top: idx === 0 ? 62 : 60,
          zoneIdx: idx,
          motion: 'watch'
        };
      });

      closeResetNpcModal();
      await refreshAll({ silent: true });

      const summaryText = (data.results || [])
        .map(r => `${r.nickname} (${formatKrw(r.cash_balance)})`)
        .join(', ');
      setVillageStatusMessage(`NPC 초기화 완료 (${data.kst_now || ''}) — ${summaryText}`, 'success');
    } catch (err) {
      setVillageStatusMessage(err.message || 'NPC 초기화 중 오류가 발생했습니다.', 'error');
    } finally {
      state.isRunningTurn = false;
      renderAdminToolbar();
      if (btnExec) btnExec.disabled = false;
    }
  }

  async function runTurn(antId) {
    if (!state.isAdmin || state.isRunningTurn) return;

    state.isRunningTurn = true;
    renderAdminToolbar();
    const targetLabel = antId ? (state.ants.find(a => a.ant_id === antId)?.nickname || antId) : '전체 개미';
    setVillageStatusMessage(`${targetLabel} 1턴 시뮬레이션을 실행 중입니다...`, 'info');

    try {
      const payload = antId ? { action: 'run_turn', ant_id: antId } : { action: 'run_turn' };
      const res = await fetch('/api/village-ants', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || '턴 실행에 실패했습니다.');
      }

      // 실행 결과에 맞춰 즉시 모션 위치 이동
      (data.results || []).forEach((r, idx) => {
        const meta = mapActionMeta(r.action_type);
        const zone = getZoneForAction(meta.key, idx);
        state.actorPositions[r.ant_id] = {
          left: Math.max(16, Math.min(84, zone.left + (r.ant_id === 'bf_ant' ? -6 : 6))),
          top: Math.max(40, Math.min(80, zone.top + 6)),
          zoneIdx: idx,
          motion: meta.motion
        };
      });

      await refreshAll({ silent: true });

      const summaryText = (data.results || [])
        .map(r => `${r.nickname}: [${r.action_type}] ${r.headline}`)
        .join(' / ');
      setVillageStatusMessage(`1턴 실행 완료 (${data.kst_now || ''}) — ${summaryText}`, 'success');
    } catch (err) {
      setVillageStatusMessage(err.message || '턴 실행 중 오류가 발생했습니다.', 'error');
    } finally {
      state.isRunningTurn = false;
      renderAdminToolbar();
      const adminRunBtn = document.getElementById('btnModalRunSingleAntTurn');
      if (adminRunBtn) adminRunBtn.disabled = false;
    }
  }

  function bindEventsOnce() {
    if (state.initialized) return;
    state.initialized = true;

    const btnAll = document.getElementById('btnVillageRunAllTurn');
    if (btnAll) {
      btnAll.addEventListener('click', () => runTurn(''));
    }

    const btnSingle = document.getElementById('btnVillageRunSingleTurn');
    if (btnSingle) {
      btnSingle.addEventListener('click', () => {
        const selectEl = document.getElementById('villageTargetAntSelect');
        const antId = selectEl ? selectEl.value : 'bf_ant';
        runTurn(antId);
      });
    }

    const btnRefresh = document.getElementById('btnVillageRefresh');
    if (btnRefresh) {
      btnRefresh.addEventListener('click', () => refreshAll());
    }

    const btnResetNpc = document.getElementById('btnVillageResetNpc');
    if (btnResetNpc) {
      btnResetNpc.addEventListener('click', () => openResetNpcModal());
    }

    const turnSelect = document.getElementById('villageTimetableTurnSelect');
    if (turnSelect) {
      turnSelect.addEventListener('change', (e) => {
        state.selectedTurnId = e.target.value;
        if (state.selectedAntId) {
          renderTimetableModalContent(state.selectedAntId, state.selectedTurnId);
        }
      });
    }

    if (!('closedBy' in HTMLDialogElement.prototype)) {
      const outside = (e, dlg) => {
        const r = dlg.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      ['villageTimetableDialog', 'villageMyPortfolioDialog'].forEach(id => {
        const dlg = document.getElementById(id);
        if (!dlg) return;
        let pressedOutside = false;
        dlg.addEventListener('pointerdown', (e) => { pressedOutside = outside(e, dlg); });
        dlg.addEventListener('pointerup', (e) => { if (pressedOutside && outside(e, dlg)) dlg.close(); });
      });
    }
  }

  window.VillageAntsUI = {
    onTabActivated(context = {}) {
      state.isActive = true;
      state.isAdmin = Boolean(context.isAdmin);
      if (context.userId) state.userId = String(context.userId);
      if (context.nickname) state.nickname = String(context.nickname);
      if (context.role) state.role = String(context.role);

      bindEventsOnce();
      renderAdminToolbar();
      refreshAll();
      startTimers();
    },
    onTabDeactivated() {
      state.isActive = false;
      stopTimers();
    },
    openTimetable,
    closeTimetable,
    openMyPortfolioModal,
    closeMyPortfolioModal,
    openResetNpcModal,
    closeResetNpcModal,
    advanceResetNpcStep,
    executeResetNpc,
    runTurn,
    refreshAll,
    renderAntAvatarSvg,
    getReturnAvatarTier
  };
})();
