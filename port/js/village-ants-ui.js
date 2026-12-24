// port/js/village-ants-ui.js
// 개미 빌리지 UI 모듈: 마을 맵 이동/모션, 말풍선, 4단계 타임테이블 모달, 관리자 1턴 실행, 4단계 수익률 SVG 아바타

(function () {
  'use strict';

  const VILLAGE_ZONES = [
    { key: 'observatory', label: '시황 관측소', left: 15, top: 28 },
    { key: 'exchange', label: '시세 거래소', left: 85, top: 28 },
    { key: 'vault', label: '개미 금고', left: 15, top: 70 },
    { key: 'bench', label: '수익 벤치', left: 85, top: 70 },
    { key: 'plaza', label: '중앙 광장', left: 50, top: 60 }
  ];

  // 맵 보행 영역, 호수 수면/분수대 충돌 마스크, 발밑 앵커 패딩, 4개 다리 및 산책 노드 정의 (village-bg.png 기준)
  const MAP_GRID_BOUNDS = { minX: 10, maxX: 90, minY: 12, maxY: 88, step: 2 };
  const LAKE_CENTER = { x: 50, y: 49 };
  const ISLAND_ELLIPSE = { rx: 15.5, ry: 13.5 };
  const FOUNTAIN_ELLIPSE = { x: 50, y: 48, rx: 5.2, ry: 5.2 };
  const LAKE_OUTER_ELLIPSE = { rx: 31.5, ry: 27.5 };
  const FOOT_ANCHOR_PADDING = { x: 1.8, y: 1.8 };

  const VILLAGE_PATROL_NODES = [
    { key: 'observatory', label: '시황 관측소', left: 15, top: 28, area: 'outer' },
    { key: 'exchange', label: '시세 거래소', left: 85, top: 28, area: 'outer' },
    { key: 'vault', label: '개미 금고', left: 15, top: 70, area: 'outer' },
    { key: 'bench', label: '수익 벤치', left: 85, top: 70, area: 'outer' },
    { key: 'walk_nw', label: '서북 산책로', left: 26, top: 18, area: 'outer' },
    { key: 'walk_ne', label: '동북 산책로', left: 74, top: 18, area: 'outer' },
    { key: 'walk_n', label: '북쪽 산책로', left: 50, top: 14, area: 'outer' },
    { key: 'walk_s', label: '남쪽 산책로', left: 50, top: 85, area: 'outer' },
    { key: 'walk_w', label: '서쪽 산책로', left: 13, top: 49, area: 'outer' },
    { key: 'walk_e', label: '동쪽 산책로', left: 87, top: 49, area: 'outer' },
    { key: 'bridge_top', label: '북쪽 다리', left: 50, top: 25, area: 'bridge' },
    { key: 'bridge_bottom', label: '남쪽 다리', left: 50, top: 73, area: 'bridge' },
    { key: 'bridge_left', label: '서쪽 다리', left: 27, top: 49, area: 'bridge' },
    { key: 'bridge_right', label: '동쪽 다리', left: 73, top: 49, area: 'bridge' },
    { key: 'island_n', label: '분수 북쪽', left: 50, top: 38, area: 'island' },
    { key: 'island_s', label: '분수 남쪽', left: 50, top: 60, area: 'island' },
    { key: 'island_w', label: '분수 서쪽', left: 40, top: 49, area: 'island' },
    { key: 'island_e', label: '분수 동쪽', left: 60, top: 49, area: 'island' }
  ];

  const GENDER_STORAGE_KEY = 'village_ant_gender_prefs_v1';
  const AVATAR_STORAGE_KEY = 'village_ant_avatar_prefs_v1';

  const VILLAGE_BG_URL = '/images/village/village-bg.png';

  const SPRITE_SHEETS = {
    male: '/images/village/ants-male-tiers.png',
    female: '/images/village/ants-female-tiers.png'
  };
  const SPRITE_ROWS = 5;
  const SPRITE_COLS = 4;

  const villageBgStore = {
    status: 'idle',
    url: '',
    callbacks: []
  };

  const spriteSheetStore = {
    male: { status: 'idle', img: null, callbacks: [], errorCallbacks: [] },
    female: { status: 'idle', img: null, callbacks: [], errorCallbacks: [] }
  };
  const spriteCellCache = new Map();

  const state = {
    initialized: false,
    hasLoadedInitialData: false,
    isActive: false,
    isAdmin: false,
    userId: '',
    nickname: '익명개미',
    role: 'USER',
    ants: [],
    myPortfolio: null,
    myPortfolioError: '',
    onlineUsers: [],
    onlineCount: 0,
    kstNow: '',
    fxRate: 0,
    selectedAntId: '',
    selectedTurnId: '',
    adviceFilter: 'all',
    myAdvice: null,
    marketSentiment: null,
    resetTargetAntId: '',
    isRunningTurn: false,
    rafId: null,
    lastFrameTime: 0,
    refreshTimer: null,
    countdownTimer: null,
    countdowns: {
      npc: { targetHour: 11, targetUtcMs: 0, isSyncing: false },
      advice: { targetHour: 10, targetUtcMs: 0, isSyncing: false }
    },
    genderPrefs: {},
    avatarPrefs: {},
    avatarPickerTargetId: '',
    actorPositions: {},
    lastLeaveSentAt: 0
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
        tierCol: 0,
        name: '누추',
        rangeLabel: '-20% 이하',
        badgeClass: 'bg-stone-100 text-stone-700 border-stone-300',
        cardAccent: 'border-stone-200 bg-stone-50/40'
      };
    }
    if (r < 0) {
      return {
        key: 'messy',
        tierCol: 1,
        name: '헝클어짐',
        rangeLabel: '-20% ~ 0%',
        badgeClass: 'bg-amber-50 text-amber-700 border-amber-200',
        cardAccent: 'border-amber-200 bg-amber-50/30'
      };
    }
    if (r < 15) {
      return {
        key: 'neat',
        tierCol: 2,
        name: '깔끔',
        rangeLabel: '0% ~ +15%',
        badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
        cardAccent: 'border-emerald-200 bg-emerald-50/25'
      };
    }
    return {
      key: 'glam',
      tierCol: 3,
      name: '화려',
      rangeLabel: '+15% 이상',
      badgeClass: 'bg-violet-50 text-violet-700 border-violet-200',
      cardAccent: 'border-violet-200 bg-gradient-to-br from-amber-50/40 to-violet-50/40'
    };
  }

  function hashString(str) {
    const s = String(str || 'ant');
    let h = 2166136261;
    for (let i = 0; i < s.length; i += 1) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function isInsideIsland(x, y) {
    const dx = (x - LAKE_CENTER.x) / ISLAND_ELLIPSE.rx;
    const dy = (y - LAKE_CENTER.y) / ISLAND_ELLIPSE.ry;
    return (dx * dx + dy * dy) <= 1;
  }

  function isInsideFountain(x, y) {
    const dx = (x - FOUNTAIN_ELLIPSE.x) / FOUNTAIN_ELLIPSE.rx;
    const dy = (y - FOUNTAIN_ELLIPSE.y) / FOUNTAIN_ELLIPSE.ry;
    return (dx * dx + dy * dy) <= 1;
  }

  function isInsideOuterLake(x, y) {
    const dx = (x - LAKE_CENTER.x) / LAKE_OUTER_ELLIPSE.rx;
    const dy = (y - LAKE_CENTER.y) / LAKE_OUTER_ELLIPSE.ry;
    return (dx * dx + dy * dy) <= 1;
  }

  function isOnBridge(x, y) {
    const onTop = Math.abs(x - 50) <= 3.8 && y >= 14 && y <= 38;
    const onBottom = Math.abs(x - 50) <= 3.8 && y >= 60 && y <= 86;
    const onLeft = Math.abs(y - 49) <= 3.8 && x >= 16 && x <= 37;
    const onRight = Math.abs(y - 49) <= 3.8 && x >= 63 && x <= 84;
    return onTop || onBottom || onLeft || onRight;
  }

  function isInLakeWater(x, y) {
    return isInsideOuterLake(x, y) && !isInsideIsland(x, y) && !isOnBridge(x, y);
  }

  function isRawWalkablePoint(x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
    if (x < MAP_GRID_BOUNDS.minX || x > MAP_GRID_BOUNDS.maxX) return false;
    if (y < MAP_GRID_BOUNDS.minY || y > MAP_GRID_BOUNDS.maxY) return false;
    if (isInsideFountain(x, y)) return false;
    return !isInLakeWater(x, y);
  }

  function isWalkablePoint(x, y) {
    if (!isRawWalkablePoint(x, y)) return false;
    const px = FOOT_ANCHOR_PADDING.x;
    const py = FOOT_ANCHOR_PADDING.y;
    return (
      isRawWalkablePoint(x - px, y) &&
      isRawWalkablePoint(x + px, y) &&
      isRawWalkablePoint(x, y - py) &&
      isRawWalkablePoint(x, y + py)
    );
  }

  const WALK_GRID = (() => {
    const cols = Math.floor((MAP_GRID_BOUNDS.maxX - MAP_GRID_BOUNDS.minX) / MAP_GRID_BOUNDS.step) + 1;
    const rows = Math.floor((MAP_GRID_BOUNDS.maxY - MAP_GRID_BOUNDS.minY) / MAP_GRID_BOUNDS.step) + 1;
    const walkable = new Uint8Array(cols * rows);
    for (let r = 0; r < rows; r += 1) {
      const y = MAP_GRID_BOUNDS.minY + r * MAP_GRID_BOUNDS.step;
      for (let c = 0; c < cols; c += 1) {
        const x = MAP_GRID_BOUNDS.minX + c * MAP_GRID_BOUNDS.step;
        walkable[r * cols + c] = isWalkablePoint(x, y) ? 1 : 0;
      }
    }
    return { cols, rows, walkable };
    function scheduleAssetPrewarm() {
    if (typeof window === 'undefined') return;
    const run = () => {
      ensureVillageAssetsReady().catch(() => {});
    };
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(run, { timeout: 1500 });
    } else {
      window.setTimeout(run, 350);
    }
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'complete') {
      scheduleAssetPrewarm();
    } else {
      window.addEventListener('load', scheduleAssetPrewarm, { once: true });
    }
  }
})();

  function gridCoordToWorld(c, r) {
    return {
      left: MAP_GRID_BOUNDS.minX + c * MAP_GRID_BOUNDS.step,
      top: MAP_GRID_BOUNDS.minY + r * MAP_GRID_BOUNDS.step
    };
  }

  function findNearestWalkableCell(x, y) {
    const approxC = Math.max(0, Math.min(WALK_GRID.cols - 1, Math.round((x - MAP_GRID_BOUNDS.minX) / MAP_GRID_BOUNDS.step)));
    const approxR = Math.max(0, Math.min(WALK_GRID.rows - 1, Math.round((y - MAP_GRID_BOUNDS.minY) / MAP_GRID_BOUNDS.step)));
    if (WALK_GRID.walkable[approxR * WALK_GRID.cols + approxC]) {
      return { c: approxC, r: approxR };
    }

    let bestC = approxC;
    let bestR = approxR;
    let bestDist = Infinity;
    for (let r = 0; r < WALK_GRID.rows; r += 1) {
      for (let c = 0; c < WALK_GRID.cols; c += 1) {
        if (!WALK_GRID.walkable[r * WALK_GRID.cols + c]) continue;
        const pt = gridCoordToWorld(c, r);
        const d = (pt.left - x) ** 2 + (pt.top - y) ** 2;
        if (d < bestDist) {
          bestDist = d;
          bestC = c;
          bestR = r;
        }
      }
    }
    return { c: bestC, r: bestR };
  }

  function snapToNearestWalkable(x, y) {
    const clampedX = Math.max(MAP_GRID_BOUNDS.minX, Math.min(MAP_GRID_BOUNDS.maxX, Number.isFinite(Number(x)) ? Number(x) : 50));
    const clampedY = Math.max(MAP_GRID_BOUNDS.minY, Math.min(MAP_GRID_BOUNDS.maxY, Number.isFinite(Number(y)) ? Number(y) : 85));
    if (isWalkablePoint(clampedX, clampedY)) {
      return { left: clampedX, top: clampedY };
    }
    const cell = findNearestWalkableCell(clampedX, clampedY);
    return gridCoordToWorld(cell.c, cell.r);
  }

  function findWalkablePath(startX, startY, goalX, goalY) {
    const startSnapped = snapToNearestWalkable(startX, startY);
    const goalSnapped = snapToNearestWalkable(goalX, goalY);
    const sc = findNearestWalkableCell(startSnapped.left, startSnapped.top);
    const gc = findNearestWalkableCell(goalSnapped.left, goalSnapped.top);

    const startIdx = sc.r * WALK_GRID.cols + sc.c;
    const goalIdx = gc.r * WALK_GRID.cols + gc.c;
    if (startIdx === goalIdx) {
      return [{ left: goalSnapped.left, top: goalSnapped.top }];
    }

    const total = WALK_GRID.cols * WALK_GRID.rows;
    const gScore = new Float32Array(total);
    const fScore = new Float32Array(total);
    const cameFrom = new Int32Array(total);
    const closed = new Uint8Array(total);
    const inOpen = new Uint8Array(total);
    gScore.fill(Infinity);
    fScore.fill(Infinity);
    cameFrom.fill(-1);

    gScore[startIdx] = 0;
    fScore[startIdx] = Math.hypot(gc.c - sc.c, gc.r - sc.r);
    const open = [startIdx];
    inOpen[startIdx] = 1;

    const dirs = [
      [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
      [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]
    ];

    let found = false;
    while (open.length > 0) {
      let bestPos = 0;
      for (let i = 1; i < open.length; i += 1) {
        if (fScore[open[i]] < fScore[open[bestPos]]) bestPos = i;
      }
      const current = open.splice(bestPos, 1)[0];
      inOpen[current] = 0;
      if (current === goalIdx) {
        found = true;
        break;
      }
      closed[current] = 1;

      const cr = Math.floor(current / WALK_GRID.cols);
      const cc = current % WALK_GRID.cols;

      for (let d = 0; d < dirs.length; d += 1) {
        const dc = dirs[d][0];
        const dr = dirs[d][1];
        const cost = dirs[d][2];
        const nc = cc + dc;
        const nr = cr + dr;
        if (nc < 0 || nc >= WALK_GRID.cols || nr < 0 || nr >= WALK_GRID.rows) continue;
        const nIdx = nr * WALK_GRID.cols + nc;
        if (closed[nIdx] || !WALK_GRID.walkable[nIdx]) continue;

        // 대각선 이동 시 인접 직교 셀이 모두 보행 가능해야 수면 모서리 관통 방지
        if (dc !== 0 && dr !== 0) {
          if (!WALK_GRID.walkable[cr * WALK_GRID.cols + nc] || !WALK_GRID.walkable[nr * WALK_GRID.cols + cc]) {
            continue;
          }
        }

        const tentativeG = gScore[current] + cost;
        if (tentativeG < gScore[nIdx]) {
          cameFrom[nIdx] = current;
          gScore[nIdx] = tentativeG;
          fScore[nIdx] = tentativeG + Math.hypot(gc.c - nc, gc.r - nr);
          if (!inOpen[nIdx]) {
            open.push(nIdx);
            inOpen[nIdx] = 1;
          }
        }
      }
    }

    if (!found) {
      return [{ left: startSnapped.left, top: startSnapped.top }];
    }

    const rawPoints = [];
    let curr = goalIdx;
    while (curr !== -1 && curr !== startIdx) {
      const r = Math.floor(curr / WALK_GRID.cols);
      const c = curr % WALK_GRID.cols;
      rawPoints.push(gridCoordToWorld(c, r));
      curr = cameFrom[curr];
    }
    rawPoints.reverse();
    if (rawPoints.length > 0) {
      rawPoints[rawPoints.length - 1] = { left: goalSnapped.left, top: goalSnapped.top };
    } else {
      rawPoints.push({ left: goalSnapped.left, top: goalSnapped.top });
    }

    // 직선 시야 스무딩 제거: 수면 모서리 절단을 막기 위해 동일 방향 직선(공선) 웨이포인트만 병합
    const compressed = [];
    for (let i = 0; i < rawPoints.length; i += 1) {
      const pt = rawPoints[i];
      if (compressed.length >= 2) {
        const a = compressed[compressed.length - 2];
        const b = compressed[compressed.length - 1];
        const dx1 = Math.sign(b.left - a.left);
        const dy1 = Math.sign(b.top - a.top);
        const dx2 = Math.sign(pt.left - b.left);
        const dy2 = Math.sign(pt.top - b.top);
        const cross = (b.left - a.left) * (pt.top - b.top) - (b.top - a.top) * (pt.left - b.left);
        if (dx1 === dx2 && dy1 === dy2 && Math.abs(cross) < 1e-6) {
          compressed[compressed.length - 1] = pt;
          continue;
        }
      }
      compressed.push(pt);
    }

    return compressed;
  }

  function loadGenderPrefsFromStorage() {
    try {
      const raw = window.localStorage ? window.localStorage.getItem(GENDER_STORAGE_KEY) : '';
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          state.genderPrefs = parsed;
        }
      }
    } catch (_) {
      // localStorage 접근 불가 시 메모리 상태만 사용
    }
  }

  function saveGenderPrefsToStorage() {
    try {
      if (window.localStorage) {
        window.localStorage.setItem(GENDER_STORAGE_KEY, JSON.stringify(state.genderPrefs));
      }
    } catch (_) {
      // 무시
    }
  }

  function getGenderStorageKey(antId) {
    if (antId === 'self_user') {
      return `self:${state.userId || 'default'}`;
    }
    return String(antId || '');
  }

  function loadAvatarPrefsFromStorage() {
    try {
      const raw = window.localStorage ? window.localStorage.getItem(AVATAR_STORAGE_KEY) : '';
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          state.avatarPrefs = parsed;
        }
      }
    } catch (_) {
      // localStorage 접근 불가 시 메모리 상태만 사용
    }
  }

  function saveAvatarPrefsToStorage() {
    try {
      if (window.localStorage) {
        window.localStorage.setItem(AVATAR_STORAGE_KEY, JSON.stringify(state.avatarPrefs));
      }
    } catch (_) {
      // 무시
    }
  }

  function getCharacterAvatarPref(antId) {
    const key = getGenderStorageKey(antId);
    const saved = state.avatarPrefs[key];
    if (!saved || typeof saved !== 'object') return null;
    const spriteRow = Number.isInteger(saved.spriteRow) ? saved.spriteRow : null;
    const customImage = typeof saved.customImage === 'string' && saved.customImage ? saved.customImage : null;
    return { spriteRow, customImage };
  }

  function canEditCharacterImage(antId) {
    return antId === 'self_user' || state.isAdmin;
  }

  function getCharacterGender(antId) {
    const key = getGenderStorageKey(antId);
    const saved = state.genderPrefs[key];
    if (saved === 'male' || saved === 'female') return saved;

    if (antId === 'bf_ant') return 'male';
    if (antId === 'cm_ant') return 'female';

    const seedKey = antId === 'self_user'
      ? (state.userId || state.nickname || 'self_user')
      : String(antId || 'member');
    const seed = hashString(seedKey);
    return seed % 2 === 0 ? 'male' : 'female';
  }

  function canEditGender(antId) {
    return antId === 'self_user' || state.isAdmin;
  }

  function resolveSpriteVariant(antId, opts = {}) {
    const gender = opts.sheet === 'male' || opts.sheet === 'female'
      ? opts.sheet
      : getCharacterGender(antId);

    if (Number.isInteger(opts.row)) {
      return {
        sheet: gender,
        row: Math.max(0, Math.min(SPRITE_ROWS - 1, opts.row))
      };
    }
    const avatarPref = getCharacterAvatarPref(antId);
    if (avatarPref && Number.isInteger(avatarPref.spriteRow)) {
      return {
        sheet: gender,
        row: Math.max(0, Math.min(SPRITE_ROWS - 1, avatarPref.spriteRow))
      };
    }
    if (antId === 'bf_ant' || antId === 'cm_ant') {
      return { sheet: gender, row: 0 };
    }

    const seedKey = antId === 'self_user'
      ? (state.userId || state.nickname || 'self_user')
      : String(opts.displayName || antId || 'member');
    const seed = hashString(seedKey);
    return {
      sheet: gender,
      row: Math.floor(seed / 2) % SPRITE_ROWS
    };
  }

  /**
   * URL 목록에서 HTTP 200 + image/* MIME 타입인 정적 이미지만 검증 후 ObjectURL로 반환한다.
   * SPA HTML 폴백(200 text/html)이나 404/오류 응답은 즉시 차단한다.
   */
  async function fetchVerifiedImageUrl(candidates) {
    const urls = Array.isArray(candidates) ? candidates : [candidates];
    for (const url of urls) {
      if (!url) continue;
      try {
        const res = await fetch(url, { credentials: 'same-origin' });
        if (res.status !== 200) continue;
        const contentType = (res.headers.get('content-type') || '').toLowerCase();
        if (!contentType.startsWith('image/')) continue;
        const blob = await res.blob();
        if (!blob || blob.size === 0) continue;
        if (blob.type && !blob.type.toLowerCase().startsWith('image/')) continue;
        return URL.createObjectURL(blob);
      } catch (_) {
        // 다음 후보 URL 시도
      }
    }
    return '';
  }

  function renderVillageBgFallbackSvg() {
    return `
      <svg class="village-bg-fallback-svg" viewBox="0 0 1280 720" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <defs>
          <linearGradient id="vbgSky" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#bae6fd"/>
            <stop offset="65%" stop-color="#e0f2fe"/>
            <stop offset="100%" stop-color="#f0fdf4"/>
          </linearGradient>
          <linearGradient id="vbgLawn" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#bbf7d0"/>
            <stop offset="100%" stop-color="#86efac"/>
          </linearGradient>
        </defs>
        <rect width="1280" height="720" fill="url(#vbgSky)"/>
        <g fill="#ffffff" opacity="0.82">
          <ellipse cx="220" cy="110" rx="74" ry="26"/>
          <ellipse cx="265" cy="105" rx="48" ry="22"/>
          <ellipse cx="960" cy="95" rx="84" ry="28"/>
          <ellipse cx="1015" cy="92" rx="52" ry="22"/>
        </g>
        <path d="M0 280 Q320 210 640 265 T1280 250 L1280 720 L0 720 Z" fill="#a7f3d0" opacity="0.65"/>
        <path d="M0 320 Q360 275 720 315 T1280 300 L1280 720 L0 720 Z" fill="url(#vbgLawn)"/>
        <!-- 외곽 산책로 & 호수 수면 & 4개 다리 & 중앙 분수 섬 -->
        <ellipse cx="640" cy="432" rx="345" ry="158" fill="#fef3c7" stroke="#fde68a" stroke-width="4" opacity="0.88"/>
        <ellipse cx="640" cy="432" rx="294" ry="133" fill="#60a5fa" stroke="#93c5fd" stroke-width="5" opacity="0.86"/>
        <!-- 상/하/좌/우 4개 다리 -->
        <rect x="614" y="294" width="52" height="72" rx="10" fill="#d97706" stroke="#fde68a" stroke-width="3"/>
        <rect x="614" y="498" width="52" height="72" rx="10" fill="#d97706" stroke="#fde68a" stroke-width="3"/>
        <rect x="342" y="408" width="160" height="48" rx="10" fill="#d97706" stroke="#fde68a" stroke-width="3"/>
        <rect x="778" y="408" width="160" height="48" rx="10" fill="#d97706" stroke="#fde68a" stroke-width="3"/>
        <!-- 중앙 분수 섬 -->
        <ellipse cx="640" cy="432" rx="142" ry="72" fill="#bbf7d0" stroke="#fde68a" stroke-width="5"/>
        <ellipse cx="640" cy="432" rx="105" ry="52" fill="#fef3c7" opacity="0.65"/>
        <!-- 중앙 분수대 -->
        <ellipse cx="640" cy="434" rx="54" ry="22" fill="#93c5fd" stroke="#cbd5e1" stroke-width="4"/>
        <rect x="631" y="394" width="18" height="32" rx="5" fill="#e2e8f0" stroke="#94a3b8" stroke-width="2"/>
        <ellipse cx="640" cy="394" rx="26" ry="9" fill="#bae6fd" stroke="#94a3b8" stroke-width="2"/>
        <!-- 좌우 나무 실루엣 -->
        <g fill="#22c55e" opacity="0.85">
          <circle cx="130" cy="330" r="46"/><circle cx="170" cy="348" r="36"/>
          <circle cx="1145" cy="325" r="48"/><circle cx="1105" cy="346" r="35"/>
          <circle cx="150" cy="560" r="42"/><circle cx="1130" cy="565" r="44"/>
        </g>
      </svg>`;
  }

  function loadVillageBackground(onDone) {
    if (villageBgStore.status === 'loaded' || villageBgStore.status === 'error') {
      if (typeof onDone === 'function') onDone(villageBgStore.url);
      return;
    }
    if (typeof onDone === 'function') villageBgStore.callbacks.push(onDone);
    if (villageBgStore.status === 'loading') return;

    villageBgStore.status = 'loading';
    const flush = (url) => {
      const cbs = villageBgStore.callbacks.splice(0, villageBgStore.callbacks.length);
      cbs.forEach(cb => cb(url));
    };

    fetchVerifiedImageUrl(VILLAGE_BG_URL).then((objectUrl) => {
      if (!objectUrl) {
        villageBgStore.status = 'error';
        villageBgStore.url = '';
        flush('');
        return;
      }
      const probe = new Image();
      probe.decoding = 'async';
      const finalizeBg = () => {
        if (probe.naturalWidth > 0 && probe.naturalHeight > 0) {
          villageBgStore.status = 'loaded';
          villageBgStore.url = objectUrl;
          flush(objectUrl);
        } else {
          URL.revokeObjectURL(objectUrl);
          villageBgStore.status = 'error';
          villageBgStore.url = '';
          flush('');
        }
      };
      probe.onload = () => {
        if (typeof probe.decode === 'function') {
          probe.decode().then(finalizeBg, finalizeBg);
        } else {
          finalizeBg();
        }
      };
      probe.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        villageBgStore.status = 'error';
        villageBgStore.url = '';
        flush('');
      };
      probe.src = objectUrl;
    });
  }

  function hydrateVillageBackground(stage) {
    if (!stage) return;
    const imgEl = stage.querySelector('.village-bg-img');
    const fallbackEl = stage.querySelector('.village-bg-fallback');
    if (!imgEl || !fallbackEl) return;

    const applyBgResult = (url) => {
      if (url) {
        if (imgEl.getAttribute('src') !== url) imgEl.src = url;
        imgEl.classList.remove('hidden');
        fallbackEl.classList.add('hidden');
      } else {
        imgEl.classList.add('hidden');
        imgEl.removeAttribute('src');
        fallbackEl.classList.remove('hidden');
      }
    };

    if (villageBgStore.status === 'loaded' && villageBgStore.url) {
      applyBgResult(villageBgStore.url);
      return;
    }
    if (villageBgStore.status === 'error') {
      applyBgResult('');
      return;
    }
    loadVillageBackground((url) => applyBgResult(url));
  }

  function loadSpriteSheet(sheetKey, onReady, onError) {
    const entry = spriteSheetStore[sheetKey];
    if (!entry) return;
    if (entry.status === 'loaded') {
      if (typeof onReady === 'function') onReady(entry.img);
      return;
    }
    if (entry.status === 'error') {
      if (typeof onError === 'function') onError();
      return;
    }
    if (typeof onReady === 'function') entry.callbacks.push(onReady);
    if (typeof onError === 'function') entry.errorCallbacks.push(onError);
    if (entry.status === 'loading') return;

    entry.status = 'loading';
    const failSheet = () => {
      entry.status = 'error';
      entry.callbacks.length = 0;
      const errCbs = entry.errorCallbacks.splice(0, entry.errorCallbacks.length);
      errCbs.forEach(cb => cb());
    };

    fetchVerifiedImageUrl([SPRITE_SHEETS[sheetKey]]).then((objectUrl) => {
      if (!objectUrl) {
        failSheet();
        return;
      }
      const img = new Image();
      img.decoding = 'async';
      const finalizeSprite = () => {
        URL.revokeObjectURL(objectUrl);
        if (img.naturalWidth <= 0 || img.naturalHeight <= 0) {
          failSheet();
          return;
        }
        entry.status = 'loaded';
        entry.img = img;
        entry.errorCallbacks.length = 0;
        const cbs = entry.callbacks.splice(0, entry.callbacks.length);
        cbs.forEach(cb => cb(img));
      };
      img.onload = () => {
        if (typeof img.decode === 'function') {
          img.decode().then(finalizeSprite, finalizeSprite);
        } else {
          finalizeSprite();
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(objectUrl);
        failSheet();
      };
      img.src = objectUrl;
    });
  }

  function isVillageAssetsReady() {
    const bgDone = villageBgStore.status === 'loaded' || villageBgStore.status === 'error';
    const maleDone = spriteSheetStore.male.status === 'loaded' || spriteSheetStore.male.status === 'error';
    const femaleDone = spriteSheetStore.female.status === 'loaded' || spriteSheetStore.female.status === 'error';
    return bgDone && maleDone && femaleDone;
  }

  function ensureVillageAssetsReady() {
    const bgPromise = new Promise((resolve) => {
      loadVillageBackground(() => resolve());
    });
    const malePromise = new Promise((resolve) => {
      loadSpriteSheet('male', () => resolve(), () => resolve());
    });
    const femalePromise = new Promise((resolve) => {
      loadSpriteSheet('female', () => resolve(), () => resolve());
    });
    return Promise.all([bgPromise, malePromise, femalePromise]);
  }

  function isNearWhitePixel(r, g, b, a) {
    if (a < 20) return true;
    const min = Math.min(r, g, b);
    const max = Math.max(r, g, b);
    return min >= 232 && (max - min) <= 22;
  }

  /**
   * 5행 x 4열 스프라이트 시트에서 (row, col) 셀을 크롭하고,
   * 외곽에서 연결된 흰색 배경을 투명화 + 1px 안티앨리어싱 처리 후 dataURL로 캐싱한다.
   */
  function getCroppedSpriteDataUrl(sheetKey, row, col) {
    const cacheKey = `${sheetKey}:${row}:${col}`;
    if (spriteCellCache.has(cacheKey)) {
      return spriteCellCache.get(cacheKey);
    }

    const entry = spriteSheetStore[sheetKey];
    if (!entry || entry.status !== 'loaded' || !entry.img) {
      return '';
    }

    const img = entry.img;
    const cellW = img.naturalWidth / SPRITE_COLS;
    const cellH = img.naturalHeight / SPRITE_ROWS;
    const sx = Math.round(col * cellW);
    const sy = Math.round(row * cellH);
    const sw = Math.max(1, Math.round((col + 1) * cellW) - sx);
    const sh = Math.max(1, Math.round((row + 1) * cellH) - sy);

    const canvas = document.createElement('canvas');
    canvas.width = sw;
    canvas.height = sh;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return '';

    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
    const imageData = ctx.getImageData(0, 0, sw, sh);
    const data = imageData.data;
    const total = sw * sh;
    const bgMask = new Uint8Array(total);
    const queue = new Int32Array(total);
    let head = 0;
    let tail = 0;

    const tryEnqueue = (idx) => {
      if (bgMask[idx]) return;
      const p = idx * 4;
      if (isNearWhitePixel(data[p], data[p + 1], data[p + 2], data[p + 3])) {
        bgMask[idx] = 1;
        queue[tail++] = idx;
      }
    };

    for (let x = 0; x < sw; x += 1) {
      tryEnqueue(x);
      tryEnqueue((sh - 1) * sw + x);
    }
    for (let y = 1; y < sh - 1; y += 1) {
      tryEnqueue(y * sw);
      tryEnqueue(y * sw + (sw - 1));
    }

    while (head < tail) {
      const idx = queue[head++];
      const x = idx % sw;
      const y = (idx - x) / sw;
      if (x > 0) tryEnqueue(idx - 1);
      if (x < sw - 1) tryEnqueue(idx + 1);
      if (y > 0) tryEnqueue(idx - sw);
      if (y < sh - 1) tryEnqueue(idx + sw);
    }

    for (let i = 0; i < total; i += 1) {
      if (bgMask[i]) {
        data[i * 4 + 3] = 0;
      }
    }

    // 경계 1px 부드러운 페더링
    for (let y = 1; y < sh - 1; y += 1) {
      for (let x = 1; x < sw - 1; x += 1) {
        const idx = y * sw + x;
        if (bgMask[idx]) continue;
        const touchesBg =
          bgMask[idx - 1] || bgMask[idx + 1] || bgMask[idx - sw] || bgMask[idx + sw];
        if (!touchesBg) continue;
        const p = idx * 4;
        const min = Math.min(data[p], data[p + 1], data[p + 2]);
        if (min >= 210) {
          const factor = Math.max(0, Math.min(1, (245 - min) / 35));
          data[p + 3] = Math.round(data[p + 3] * factor);
        }
      }
    }

    ctx.putImageData(imageData, 0, 0);
    const dataUrl = canvas.toDataURL('image/png');
    spriteCellCache.set(cacheKey, dataUrl);
    return dataUrl;
  }

  function hydrateSpriteElements(root = document) {
    if (!root || typeof root.querySelectorAll !== 'function') return;
    const nodes = root.querySelectorAll('img.ant-sprite-img[data-sprite-sheet]');
    nodes.forEach((imgEl) => {
      const sheet = imgEl.getAttribute('data-sprite-sheet');
      const row = Number(imgEl.getAttribute('data-sprite-row') || 0);
      const col = Number(imgEl.getAttribute('data-sprite-col') || 0);
      const showFallback = () => {
        imgEl.classList.add('hidden', 'opacity-0');
        const fallback = imgEl.nextElementSibling;
        if (fallback && fallback.classList.contains('ant-sprite-fallback')) {
          fallback.classList.remove('hidden');
        }
      };

      const cached = getCroppedSpriteDataUrl(sheet, row, col);
      if (cached) {
        if (imgEl.src !== cached) imgEl.src = cached;
        imgEl.classList.remove('hidden', 'opacity-0');
        const fallback = imgEl.nextElementSibling;
        if (fallback && fallback.classList.contains('ant-sprite-fallback')) {
          fallback.classList.add('hidden');
        }
        return;
      }

      const entry = spriteSheetStore[sheet];
      if (entry && entry.status === 'error') {
        showFallback();
        return;
      }

      loadSpriteSheet(
        sheet,
        () => {
          const url = getCroppedSpriteDataUrl(sheet, row, col);
          if (!url) {
            showFallback();
            return;
          }
          imgEl.src = url;
          imgEl.classList.remove('hidden', 'opacity-0');
          const fallback = imgEl.nextElementSibling;
          if (fallback && fallback.classList.contains('ant-sprite-fallback')) {
            fallback.classList.add('hidden');
          }
        },
        showFallback
      );
    });
  }

  /**
   * 4단계 수익률 SVG 폴백 아바타 생성
   */
  function renderFallbackAntAvatarSvg(profitRate, opts = {}) {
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

  /**
   * 통합 개미 아바타 렌더러 (남/여 5x4 스프라이트 시트 + 로드 전/실패 시 SVG 폴백)
   */
  function renderAntAvatarSvg(profitRate, opts = {}) {
    const tier = getReturnAvatarTier(profitRate);
    const size = Number(opts.size || 68);
    const extraClass = opts.className ? ` ${opts.className}` : '';
    const customImage = opts.useSpriteOnly
      ? null
      : (opts.customImage ?? getCharacterAvatarPref(opts.antId)?.customImage ?? null);

    if (customImage) {
      const fallbackSvg = renderFallbackAntAvatarSvg(profitRate, {
        ...opts,
        className: `ant-sprite-fallback hidden${extraClass}`
      });
      return `
        <span class="relative inline-flex items-center justify-center" style="width:${size}px;height:${size}px;">
          <img class="ant-sprite-img ant-custom-avatar-img${extraClass}"
               src="${escapeHtml(customImage)}"
               width="${size}"
               height="${size}"
               alt=""
               aria-hidden="true"
               onerror="this.classList.add('hidden');if(this.nextElementSibling)this.nextElementSibling.classList.remove('hidden');"
               style="width:${size}px;height:${size}px;" />
          ${fallbackSvg}
        </span>`;
    }

    const variant = resolveSpriteVariant(opts.antId, opts);
    const cached = getCroppedSpriteDataUrl(variant.sheet, variant.row, tier.tierCol);
    const sheetEntry = spriteSheetStore[variant.sheet];
    const sheetFailed = Boolean(sheetEntry && sheetEntry.status === 'error');
    const fallbackSvg = renderFallbackAntAvatarSvg(profitRate, {
      ...opts,
      className: `ant-sprite-fallback${cached || !sheetFailed ? ' hidden' : ''}${extraClass}`
    });

    if (!cached) {
      loadSpriteSheet(variant.sheet, () => hydrateSpriteElements(document));
    }

    return `
      <span class="relative inline-flex items-center justify-center" style="width:${size}px;height:${size}px;">
        <img class="ant-sprite-img${extraClass}${cached ? '' : ' hidden opacity-0'}"
             src="${cached || 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'}"
             data-sprite-sheet="${variant.sheet}"
             data-sprite-row="${variant.row}"
             data-sprite-col="${tier.tierCol}"
             width="${size}"
             height="${size}"
             alt=""
             aria-hidden="true"
             style="width:${size}px;height:${size}px;" />
        ${fallbackSvg}
      </span>`;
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

  function getSelfDisplayName() {
    const nick = String(state.nickname || '').trim();
    if (!nick || nick === '익명개미') return '일개미 (나)';
    return `${nick} (나)`;
  }

  function getOnlineUserList() {
    const rawList = Array.isArray(state.onlineUsers) ? state.onlineUsers : [];
    const normalized = rawList
      .filter(u => u && typeof u === 'object')
      .map((u, idx) => ({
        actor_key: String(u.actor_key || (u.is_self ? 'self_user' : `member_${idx}`)),
        is_self: Boolean(u.is_self || u.actor_key === 'self_user'),
        nickname: String(u.nickname || '개미'),
        profit_rate: Number(u.profit_rate || 0)
      }));

    if (!normalized.some(u => u.is_self)) {
      normalized.unshift({
        actor_key: 'self_user',
        is_self: true,
        nickname: getSelfDisplayName(),
        profit_rate: 0
      });
    }
    return normalized;
  }

  function getMapActors() {
    const actors = state.ants.map(ant => ({
      ...ant,
      isSelf: false,
      isUser: false
    }));

    const mySummary = state.myPortfolio?.summary || null;
    const hasMySummary = Boolean(mySummary);
    const mySummaryProfitRate = Number(mySummary?.netProfitRate ?? mySummary?.stockProfitRate ?? 0);

    getOnlineUserList().forEach((u) => {
      const profitRate = u.is_self && hasMySummary ? mySummaryProfitRate : Number(u.profit_rate || 0);
      const actionType = profitRate > 0 ? '매수' : profitRate < 0 ? '매도' : '관망';
      actors.push({
        ant_id: u.actor_key,
        isSelf: u.is_self,
        isUser: true,
        nickname: u.is_self ? getSelfDisplayName() : u.nickname,
        profit_rate: profitRate,
        latest_bubble: {
          action_type: actionType,
          headline: ''
        }
      });
    });

    return actors;
  }

  function getDefaultSpawnNodeIndex(actorId, idx) {
    if (actorId === 'bf_ant') return 8;
    if (actorId === 'cm_ant') return 9;
    if (actorId === 'self_user') return 7;

    const occupiedKeys = new Set();
    Object.entries(state.actorPositions).forEach(([otherId, otherPos]) => {
      if (otherId === actorId || !otherPos) return;
      if (otherPos.targetNode?.key) occupiedKeys.add(otherPos.targetNode.key);
      const nearIdx = VILLAGE_PATROL_NODES.findIndex(
        n => Math.hypot(n.left - otherPos.left, n.top - otherPos.top) < 5
      );
      if (nearIdx >= 0) occupiedKeys.add(VILLAGE_PATROL_NODES[nearIdx].key);
    });

    const startIdx = (hashString(actorId) + idx * 5) % VILLAGE_PATROL_NODES.length;
    for (let step = 0; step < VILLAGE_PATROL_NODES.length; step += 1) {
      const candidateIdx = (startIdx + step) % VILLAGE_PATROL_NODES.length;
      if (!occupiedKeys.has(VILLAGE_PATROL_NODES[candidateIdx].key)) {
        return candidateIdx;
      }
    }
    return startIdx;
  }

  function getSlotOffsetForActor(actorId, baseNode, extraAngleStep = 0) {
    if (!baseNode) return snapToNearestWalkable(50, 85);
    if (baseNode.area === 'bridge') {
      return snapToNearestWalkable(baseNode.left, baseNode.top);
    }
    const h = hashString(actorId);
    const angle = ((h % 360) * Math.PI) / 180 + extraAngleStep * (Math.PI / 2);
    const radius = 2.0 + ((h >>> 8) % 12) / 10;
    const rawX = baseNode.left + Math.cos(angle) * radius;
    const rawY = baseNode.top + Math.sin(angle) * radius;
    const snapped = snapToNearestWalkable(rawX, rawY);
    if (isWalkablePoint(snapped.left, snapped.top)) {
      return snapped;
    }
    return snapToNearestWalkable(baseNode.left, baseNode.top);
  }

  function createActorState(actorId, idx, overrides = {}) {
    const spawnNodeIdx = Number.isInteger(overrides.zoneIdx)
      ? ((overrides.zoneIdx % VILLAGE_PATROL_NODES.length) + VILLAGE_PATROL_NODES.length) % VILLAGE_PATROL_NODES.length
      : getDefaultSpawnNodeIndex(actorId, idx);
    const spawnNode = VILLAGE_PATROL_NODES[spawnNodeIdx] || VILLAGE_PATROL_NODES[7];
    const spawnPt = Number.isFinite(overrides.left) && Number.isFinite(overrides.top)
      ? snapToNearestWalkable(overrides.left, overrides.top)
      : getSlotOffsetForActor(actorId, spawnNode);

    return {
      currentPos: { left: spawnPt.left, top: spawnPt.top },
      left: spawnPt.left,
      top: spawnPt.top,
      targetLeft: spawnPt.left,
      targetTop: spawnPt.top,
      targetNode: {
        key: spawnNode.key,
        label: spawnNode.label,
        left: spawnPt.left,
        top: spawnPt.top,
        zoneIdx: spawnNodeIdx
      },
      pathQueue: Array.isArray(overrides.pathQueue) ? overrides.pathQueue : [],
      zoneIdx: spawnNodeIdx,
      motion: overrides.motion || 'watch',
      facing: overrides.facing ?? (actorId === 'cm_ant' ? -1 : idx % 2 === 1 ? -1 : 1),
      walkPhase: 0,
      pauseUntil: overrides.pauseUntil ?? 0,
      stuckTimer: 0,
      lastProgressPos: { left: spawnPt.left, top: spawnPt.top },
      cooldownNodes: {},
      lastFailedDir: null,
      failedDirUntil: 0
    };
  }

  function ensureActorPosition(actorId, idx, overrides = {}) {
    const existing = state.actorPositions[actorId];
    if (existing) {
      if (!existing.currentPos || !Number.isFinite(existing.currentPos.left) || !Number.isFinite(existing.currentPos.top)) {
        const snapped = snapToNearestWalkable(existing.left, existing.top);
        existing.left = snapped.left;
        existing.top = snapped.top;
        existing.currentPos = { left: snapped.left, top: snapped.top };
      }
      if (!existing.lastProgressPos) {
        existing.lastProgressPos = { left: existing.left, top: existing.top };
      }
      if (!Number.isFinite(existing.stuckTimer)) {
        existing.stuckTimer = 0;
      }
      if (!existing.cooldownNodes || typeof existing.cooldownNodes !== 'object') {
        existing.cooldownNodes = {};
      }
      return existing;
    }
    const created = createActorState(actorId, idx, overrides);
    state.actorPositions[actorId] = created;
    return created;
  }

  function pickNextPatrolTarget(actor, idx, current, now = performance.now()) {
    const actionMeta = mapActionMeta(actor.latest_bubble?.action_type);
    const occupiedKeys = new Set();
    const otherPoints = [];

    Object.entries(state.actorPositions).forEach(([otherId, otherPos]) => {
      if (otherId === actor.ant_id || !otherPos) return;
      if (otherPos.targetNode?.key) {
        occupiedKeys.add(otherPos.targetNode.key);
      }
      if (Number.isFinite(otherPos.targetLeft) && Number.isFinite(otherPos.targetTop)) {
        otherPoints.push({ left: otherPos.targetLeft, top: otherPos.targetTop });
      }
      if (Number.isFinite(otherPos.left) && Number.isFinite(otherPos.top)) {
        otherPoints.push({ left: otherPos.left, top: otherPos.top });
      }
    });

    const cooldowns = current.cooldownNodes || {};
    const hasFailedDir = Boolean(current.lastFailedDir && now < (current.failedDirUntil || 0));

    const allCandidates = VILLAGE_PATROL_NODES.map((node, nodeIdx) => ({ node, nodeIdx }))
      .filter(({ node, nodeIdx }) => {
        if (nodeIdx === current.zoneIdx) return false;
        if (Math.hypot(node.left - current.left, node.top - current.top) < 4.0) return false;
        if ((cooldowns[node.key] || 0) > now) return false;
        if (hasFailedDir) {
          const dx = node.left - current.left;
          const dy = node.top - current.top;
          const len = Math.hypot(dx, dy);
          if (len > 0.01) {
            const dot = (dx / len) * current.lastFailedDir.dx + (dy / len) * current.lastFailedDir.dy;
            if (dot > 0.78) return false;
          }
        }
        return true;
      });

    const preferred = allCandidates.filter(({ node }) => {
      if (occupiedKeys.has(node.key)) return false;
      return !otherPoints.some(p => Math.hypot(p.left - node.left, p.top - node.top) < 5.0);
    });

    const pool = preferred.length > 0
      ? preferred
      : allCandidates.length > 0
        ? allCandidates
        : VILLAGE_PATROL_NODES.map((node, nodeIdx) => ({ node, nodeIdx }))
            .filter(({ nodeIdx }) => nodeIdx !== current.zoneIdx);

    let chosen = null;
    if (!actor.isUser && current.zoneIdx % 2 === 0) {
      const actionZone = getZoneForAction(actionMeta.key, idx);
      chosen = pool.find(({ node }) => node.key === actionZone.key) || null;
    }

    if (!chosen && pool.length > 0) {
      const seed = (current.zoneIdx + 1 + (idx % 5) + (hashString(actor.ant_id) % 7)) % pool.length;
      chosen = pool[seed];
    }

    const chosenNode = chosen ? chosen.node : VILLAGE_PATROL_NODES[(current.zoneIdx + 1) % VILLAGE_PATROL_NODES.length];
    const chosenNodeIdx = chosen ? chosen.nodeIdx : (current.zoneIdx + 1) % VILLAGE_PATROL_NODES.length;

    let targetPt = getSlotOffsetForActor(actor.ant_id, chosenNode, 0);
    for (let angleStep = 1; angleStep <= 3; angleStep += 1) {
      const tooClose = otherPoints.some(p => Math.hypot(p.left - targetPt.left, p.top - targetPt.top) < 3.5);
      if (!tooClose) break;
      const altPt = getSlotOffsetForActor(actor.ant_id, chosenNode, angleStep);
      if (isWalkablePoint(altPt.left, altPt.top)) {
        targetPt = altPt;
      }
    }

    return {
      targetLeft: targetPt.left,
      targetTop: targetPt.top,
      targetNode: {
        key: chosenNode.key,
        label: chosenNode.label,
        left: targetPt.left,
        top: targetPt.top,
        zoneIdx: chosenNodeIdx
      },
      zoneIdx: chosenNodeIdx,
      restMotion: actionMeta.motion
    };
  }

  function retargetActorToNewNode(actor, idx, pos, now, markCurrentFailed = false) {
    if (!pos.cooldownNodes || typeof pos.cooldownNodes !== 'object') {
      pos.cooldownNodes = {};
    }
    if (markCurrentFailed) {
      if (pos.targetNode?.key) {
        pos.cooldownNodes[pos.targetNode.key] = now + 8000;
      }
      const fdx = (pos.targetLeft ?? pos.left) - pos.left;
      const fdy = (pos.targetTop ?? pos.top) - pos.top;
      const flen = Math.hypot(fdx, fdy);
      if (flen > 0.1) {
        pos.lastFailedDir = { dx: fdx / flen, dy: fdy / flen };
        pos.failedDirUntil = now + 3000;
      }
    }

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const next = pickNextPatrolTarget(actor, idx, pos, now);
      const path = findWalkablePath(pos.left, pos.top, next.targetLeft, next.targetTop);
      const lastWp = path[path.length - 1];
      const hasMove = path.length > 0 && lastWp && Math.hypot(lastWp.left - pos.left, lastWp.top - pos.top) > 0.45;
      if (hasMove) {
        pos.targetLeft = next.targetLeft;
        pos.targetTop = next.targetTop;
        pos.targetNode = next.targetNode;
        pos.zoneIdx = next.zoneIdx;
        pos.pathQueue = path;
        pos.pauseUntil = 0;
        pos.stuckTimer = 0;
        pos.lastProgressPos = { left: pos.left, top: pos.top };
        return true;
      }
      if (next.targetNode?.key) {
        pos.cooldownNodes[next.targetNode.key] = now + 4000;
      }
    }

    pos.pathQueue = [];
    pos.pauseUntil = now + 800;
    pos.stuckTimer = 0;
    pos.lastProgressPos = { left: pos.left, top: pos.top };
    return false;
  }

  function applyActorTransform(actorEl, pos, bobY) {
    actorEl.style.left = `${pos.left.toFixed(3)}%`;
    actorEl.style.top = `${pos.top.toFixed(3)}%`;
    const baseZ = 10 + Math.round((pos.top || 50) / 10);
    actorEl.style.zIndex = String(actorEl.classList.contains('village-ant-actor--self') ? baseZ + 3 : baseZ);
    actorEl.setAttribute('data-motion', pos.motion);

    const figure = actorEl.querySelector('.ant-sprite-figure');
    if (figure) {
      const flip = pos.facing < 0 ? -1 : 1;
      figure.style.transform = `translateY(${bobY.toFixed(2)}px) scaleX(${flip})`;
    }
  }

  function updateActorDomPositions() {
    const stage = document.getElementById('villageMapStage');
    if (!stage) return;

    getMapActors().forEach((actor, idx) => {
      const actorEl = stage.querySelector(`[data-ant-actor="${actor.ant_id}"]`);
      if (!actorEl) return;
      const pos = ensureActorPosition(actor.ant_id, idx);
      applyActorTransform(actorEl, pos, 0);
    });
  }

  function stepAnimationFrame(now) {
    if (!state.isActive) {
      state.rafId = null;
      return;
    }

    const stage = document.getElementById('villageMapStage');
    const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const dt = state.lastFrameTime ? Math.min(0.05, (now - state.lastFrameTime) / 1000) : 0.016;
    state.lastFrameTime = now;

    const actors = getMapActors();
    if (stage && !document.hidden && actors.length > 0) {
      actors.forEach((actor, idx) => {
        const actorEl = stage.querySelector(`[data-ant-actor="${actor.ant_id}"]`);
        if (!actorEl) return;

        const pos = ensureActorPosition(actor.ant_id, idx, {
          pauseUntil: now + 900 + (idx % 5) * 350
        });

        // 수면 영역 진입 시 가장 가까운 보행 가능 노드로 즉시 스냅
        if (!isWalkablePoint(pos.left, pos.top)) {
          const snapped = snapToNearestWalkable(pos.left, pos.top);
          pos.left = snapped.left;
          pos.top = snapped.top;
          pos.currentPos = { left: snapped.left, top: snapped.top };
          pos.lastProgressPos = { left: snapped.left, top: snapped.top };
          pos.pathQueue = [];
          pos.stuckTimer = 0;
        }

        if (reducedMotion) {
          const snappedTarget = snapToNearestWalkable(pos.targetLeft ?? pos.left, pos.targetTop ?? pos.top);
          pos.left = snappedTarget.left;
          pos.top = snappedTarget.top;
          pos.currentPos = { left: snappedTarget.left, top: snappedTarget.top };
          pos.pathQueue = [];
          pos.stuckTimer = 0;
          pos.motion = mapActionMeta(actor.latest_bubble?.action_type).motion;
          applyActorTransform(actorEl, pos, 0);
          return;
        }

        if (!Array.isArray(pos.pathQueue)) {
          pos.pathQueue = [];
        }

        let bobY = 0;
        if (pos.pathQueue.length > 0) {
          const waypoint = pos.pathQueue[0];
          const dx = waypoint.left - pos.left;
          const dy = waypoint.top - pos.top;
          const dist = Math.hypot(dx, dy);

          if (dist > 0.35) {
            const prevLeft = pos.left;
            const prevTop = pos.top;
            const speed = actor.isSelf ? 10.2 : 9.5; // % per second
            const step = Math.min(dist, speed * dt);
            const nextLeft = prevLeft + (dx / dist) * step;
            const nextTop = prevTop + (dy / dist) * step;
            pos.left = nextLeft;
            pos.top = nextTop;

            // 매 프레임 이동 후 수면/충돌 판정 시 직전 유효 좌표로 롤백하고 실패 노드 쿨다운 후 재탐색
            if (!isWalkablePoint(pos.left, pos.top)) {
              if (isWalkablePoint(prevLeft, prevTop)) {
                pos.left = prevLeft;
                pos.top = prevTop;
              } else {
                const snapped = snapToNearestWalkable(prevLeft, prevTop);
                pos.left = snapped.left;
                pos.top = snapped.top;
              }
              pos.currentPos = { left: pos.left, top: pos.top };
              retargetActorToNewNode(actor, idx, pos, now, true);
            } else {
              pos.currentPos = { left: pos.left, top: pos.top };
              const progressDist = Math.hypot(
                pos.left - (pos.lastProgressPos?.left ?? pos.left),
                pos.top - (pos.lastProgressPos?.top ?? pos.top)
              );
              if (progressDist >= 0.6) {
                pos.lastProgressPos = { left: pos.left, top: pos.top };
                pos.stuckTimer = 0;
              } else {
                pos.stuckTimer = (pos.stuckTimer || 0) + dt;
                if (pos.stuckTimer >= 1.8) {
                  retargetActorToNewNode(actor, idx, pos, now, true);
                }
              }
            }

            if (Math.abs(dx) > 0.08) {
              pos.facing = dx >= 0 ? 1 : -1;
            }
            pos.motion = pos.pathQueue.length > 0 ? 'walk' : mapActionMeta(actor.latest_bubble?.action_type).motion;
            pos.walkPhase = (pos.walkPhase || 0) + dt * 11.5;
            bobY = pos.pathQueue.length > 0 ? -Math.abs(Math.sin(pos.walkPhase)) * 2.8 : 0;
            pos.pauseUntil = 0;
          } else {
            pos.left = waypoint.left;
            pos.top = waypoint.top;
            pos.currentPos = { left: pos.left, top: pos.top };
            pos.lastProgressPos = { left: pos.left, top: pos.top };
            pos.stuckTimer = 0;
            pos.pathQueue.shift();
          }
        } else {
          const actionMeta = mapActionMeta(actor.latest_bubble?.action_type);
          pos.motion = actionMeta.motion;
          pos.stuckTimer = 0;
          pos.lastProgressPos = { left: pos.left, top: pos.top };
          if (!pos.pauseUntil) {
            pos.pauseUntil = now + 1800 + (idx % 5) * 450;
          } else if (now >= pos.pauseUntil) {
            retargetActorToNewNode(actor, idx, pos, now, false);
          }
        }

        applyActorTransform(actorEl, pos, bobY);
      });
    }

    state.rafId = window.requestAnimationFrame(stepAnimationFrame);
  }

  const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
  const AUTO_TURN_TAB_GUARD_KEY = 'village_ants_auto_turn_guard_v1';
  const AUTO_TURN_PENDING_TTL_MS = 60 * 1000;
  const MY_ADVICE_TAB_GUARD_KEY = 'village_ants_my_advice_guard_v1';
  const MY_ADVICE_PENDING_TTL_MS = 60 * 1000;
  let isAutoTurnInFlight = false;
  let isEnsureMyAdviceInFlight = false;

  function getKstMarketContext(nowMs = Date.now()) {
    const kstDate = new Date(nowMs + KST_OFFSET_MS);
    const year = kstDate.getUTCFullYear();
    const month = String(kstDate.getUTCMonth() + 1).padStart(2, '0');
    const date = String(kstDate.getUTCDate()).padStart(2, '0');
    const day = kstDate.getUTCDay();
    const hour = kstDate.getUTCHours();
    const minute = kstDate.getUTCMinutes();
    const minutesOfDay = hour * 60 + minute;
    return {
      dateStr: `${year}-${month}-${date}`,
      isRegularOpen: day >= 1 && day <= 5 && minutesOfDay >= 9 * 60 && minutesOfDay <= 15 * 60 + 30
    };
  }

  function readTabGuard(key) {
    try {
      const raw = window.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }

  function writeTabGuard(key, payload) {
    try {
      if (!payload) {
        window.localStorage.removeItem(key);
      } else {
        window.localStorage.setItem(key, JSON.stringify(payload));
      }
    } catch (_) {}
  }

  function tryAcquireTabGuard(key, dateStr, nowMs = Date.now(), pendingTtlMs = AUTO_TURN_PENDING_TTL_MS) {
    const existing = readTabGuard(key);
    if (existing && existing.date === dateStr) {
      if (existing.status === 'done') return false;
      if (existing.status === 'pending' && nowMs - Number(existing.ts || 0) < pendingTtlMs) {
        return false;
      }
    }
    writeTabGuard(key, { date: dateStr, status: 'pending', ts: nowMs });
    return true;
  }

  function hasTodayMyAdvice(dateStr) {
    const latest = state.myAdvice?.latest_by_ant;
    if (!latest) return false;
    const bfCreated = String(latest.bf_ant?.created_at || '');
    const cmCreated = String(latest.cm_ant?.created_at || '');
    return bfCreated.startsWith(dateStr) && cmCreated.startsWith(dateStr);
  }

  async function maybeTriggerNpcAutoTurn() {
    if (isAutoTurnInFlight) return;
    const nowMs = Date.now();
    const market = getKstMarketContext(nowMs);
    if (!market.isRegularOpen) return;
    if (!tryAcquireTabGuard(AUTO_TURN_TAB_GUARD_KEY, market.dateStr, nowMs, AUTO_TURN_PENDING_TTL_MS)) return;

    isAutoTurnInFlight = true;
    try {
      const res = await fetch('/api/village-ants?action=auto_turn', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'auto_turn' })
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && (data.ok || data.success)) {
        writeTabGuard(AUTO_TURN_TAB_GUARD_KEY, { date: market.dateStr, status: 'done', ts: Date.now() });
        if (state.isActive && !data.skipped) {
          refreshAll({ silent: true });
        }
      } else {
        writeTabGuard(AUTO_TURN_TAB_GUARD_KEY, null);
      }
    } catch (_) {
      writeTabGuard(AUTO_TURN_TAB_GUARD_KEY, null);
    } finally {
      isAutoTurnInFlight = false;
    }
  }

  async function maybeEnsureMyAdvice() {
    if (isEnsureMyAdviceInFlight) return;
    const nowMs = Date.now();
    const market = getKstMarketContext(nowMs);
    if (!market.isRegularOpen) return;
    if (hasTodayMyAdvice(market.dateStr)) {
      writeTabGuard(MY_ADVICE_TAB_GUARD_KEY, { date: market.dateStr, status: 'done', ts: nowMs });
      return;
    }
    if (!tryAcquireTabGuard(MY_ADVICE_TAB_GUARD_KEY, market.dateStr, nowMs, MY_ADVICE_PENDING_TTL_MS)) return;

    isEnsureMyAdviceInFlight = true;
    try {
      const res = await fetch('/api/village-ants?action=ensure_my_advice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'ensure_my_advice' })
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && (data.ok || data.success)) {
        writeTabGuard(MY_ADVICE_TAB_GUARD_KEY, { date: market.dateStr, status: 'done', ts: Date.now() });
        if (data.my_advice) {
          state.myAdvice = data.my_advice;
          if (state.isActive) {
            renderParticipantCards();
            const adviceDialog = document.getElementById('villageAdviceDialog');
            if (adviceDialog && adviceDialog.open) {
              renderAdviceModalContent();
            }
          }
        } else if (state.isActive && !data.skipped) {
          refreshAll({ silent: true });
        }
      } else {
        writeTabGuard(MY_ADVICE_TAB_GUARD_KEY, null);
      }
    } catch (_) {
      writeTabGuard(MY_ADVICE_TAB_GUARD_KEY, null);
    } finally {
      isEnsureMyAdviceInFlight = false;
    }
  }

  function getNextWeekdayKstTargetUtcMs(targetHour, nowMs = Date.now()) {
    const kstNowMs = nowMs + KST_OFFSET_MS;
    const kstDate = new Date(kstNowMs);
    const year = kstDate.getUTCFullYear();
    const month = kstDate.getUTCMonth();
    const date = kstDate.getUTCDate();
    const day = kstDate.getUTCDay();

    let addDays = 0;
    if (day === 6) {
      addDays = 2;
    } else if (day === 0) {
      addDays = 1;
    } else {
      const todayCandidateKstMs = Date.UTC(year, month, date, targetHour, 0, 0, 0);
      if (kstNowMs >= todayCandidateKstMs) {
        addDays = day === 5 ? 3 : 1;
      }
    }

    const targetKstMs = Date.UTC(year, month, date + addDays, targetHour, 0, 0, 0);
    return targetKstMs - KST_OFFSET_MS;
  }

  function formatCountdownHms(remainingMs) {
    const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;
    return [hours, minutes, seconds].map(v => String(v).padStart(2, '0')).join(':');
  }

  function syncCountdownTargets(nowMs = Date.now()) {
    Object.values(state.countdowns).forEach((entry) => {
      if (!entry.isSyncing) {
        entry.targetUtcMs = getNextWeekdayKstTargetUtcMs(entry.targetHour, nowMs);
      }
    });
  }

  function getCountdownDisplayText(kind, nowMs = Date.now()) {
    const entry = state.countdowns[kind];
    if (!entry) return '--:--:--';
    if (entry.isSyncing) return '반영 중...';
    if (!entry.targetUtcMs) {
      entry.targetUtcMs = getNextWeekdayKstTargetUtcMs(entry.targetHour, nowMs);
    }
    const remainingMs = Math.max(0, entry.targetUtcMs - nowMs);
    return formatCountdownHms(remainingMs);
  }

  function updateCountdownNodes() {
    const grid = document.getElementById('villageCardsGrid');
    if (!grid) return;
    const nowMs = Date.now();
    const nodes = grid.querySelectorAll('[data-countdown-value]');
    nodes.forEach((el) => {
      const kind = el.getAttribute('data-countdown-value');
      if (!kind) return;
      const nextText = getCountdownDisplayText(kind, nowMs);
      if (el.textContent !== nextText) {
        el.textContent = nextText;
      }
      const container = el.closest('[data-countdown-kind]');
      if (container) {
        container.classList.toggle('is-syncing', Boolean(state.countdowns[kind]?.isSyncing));
      }
    });
  }

  function triggerCountdownRefresh(kind) {
    const entry = state.countdowns[kind];
    if (!entry || entry.isSyncing) return;
    entry.isSyncing = true;
    updateCountdownNodes();

    const preFetchPromise = kind === 'npc' ? maybeTriggerNpcAutoTurn() : Promise.resolve();

    preFetchPromise
      .then(() => fetchVillageAnts())
      .then(() => {
        if (!state.isActive) return;
        renderHeaderMeta();
        renderVillageMap();
        renderParticipantCards();
        renderAdminToolbar();
      })
      .catch(() => {})
      .finally(() => {
        entry.isSyncing = false;
        entry.targetUtcMs = getNextWeekdayKstTargetUtcMs(entry.targetHour, Date.now());
        updateCountdownNodes();
      });
  }

  function tickCountdowns() {
    if (!state.isActive || document.hidden) return;
    const nowMs = Date.now();
    Object.keys(state.countdowns).forEach((kind) => {
      const entry = state.countdowns[kind];
      if (!entry || entry.isSyncing) return;
      if (!entry.targetUtcMs) {
        entry.targetUtcMs = getNextWeekdayKstTargetUtcMs(entry.targetHour, nowMs);
      }
      if (nowMs >= entry.targetUtcMs) {
        triggerCountdownRefresh(kind);
      }
    });
    updateCountdownNodes();
  }

  function startTimers() {
    stopTimers();
    syncCountdownTargets();
    updateCountdownNodes();
    state.lastFrameTime = 0;
    state.rafId = window.requestAnimationFrame(stepAnimationFrame);
    state.refreshTimer = window.setInterval(() => {
      if (state.isActive && !document.hidden) {
        refreshAll({ silent: true });
      }
    }, 30000);
    state.countdownTimer = window.setInterval(tickCountdowns, 1000);
  }

  function stopTimers() {
    if (state.rafId) {
      window.cancelAnimationFrame(state.rafId);
      state.rafId = null;
    }
    if (state.refreshTimer) {
      clearInterval(state.refreshTimer);
      state.refreshTimer = null;
    }
    if (state.countdownTimer) {
      clearInterval(state.countdownTimer);
      state.countdownTimer = null;
    }
  }

  function renderAdminToolbar() {
    const bar = document.getElementById('villageAdminControls');
    if (bar) {
      bar.classList.toggle('hidden', !state.isAdmin);
      bar.classList.toggle('flex', state.isAdmin);
    }

    const btnAll = document.getElementById('btnVillageRunAllTurn');
    if (btnAll) btnAll.disabled = state.isRunningTurn;

    const adminRunBtn = document.getElementById('btnModalRunSingleAntTurn');
    if (adminRunBtn) {
      adminRunBtn.classList.toggle('hidden', !state.isAdmin);
      adminRunBtn.disabled = state.isRunningTurn;
    }

    const adminResetBtn = document.getElementById('btnModalResetSingleAnt');
    if (adminResetBtn) {
      adminResetBtn.classList.toggle('hidden', !state.isAdmin);
      adminResetBtn.disabled = state.isRunningTurn;
    }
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

  function renderGenderToggleHtml(antId) {
    const gender = getCharacterGender(antId);
    const editable = canEditGender(antId);
    const titleAttr = editable ? '성별 전환 (남/여)' : '관리자만 NPC 성별을 변경할 수 있습니다';
    const wrapCls = editable ? 'ant-gender-toggle' : 'ant-gender-toggle ant-gender-toggle--readonly';
    const disabledAttr = editable ? '' : 'disabled aria-disabled="true"';

    const makeBtn = (val, label) => {
      const isActive = gender === val;
      const onclickAttr = editable
        ? `onclick="window.VillageAntsUI.setCharacterGender('${escapeHtml(antId)}','${val}')"`
        : '';
      return `<button type="button"
                      class="ant-gender-btn${isActive ? ' is-active' : ''}"
                      data-gender="${val}"
                      aria-pressed="${isActive ? 'true' : 'false'}"
                      title="${escapeHtml(titleAttr)}"
                      ${disabledAttr}
                      ${onclickAttr}>${label}</button>`;
    };

    return `
      <div class="ant-char-controls">
        <div class="${wrapCls}" role="group" aria-label="성별 전환" title="${escapeHtml(titleAttr)}">
          ${makeBtn('male', '남')}
          ${makeBtn('female', '여')}
        </div>
      </div>
    `;
  }

  function renderAvatarThumbnailBox(antId, profitRate, opts = {}) {
    const size = opts.size || 58;
    const boxSizeClass = opts.boxSizeClass || 'w-16 h-16';
    const extraBoxClass = opts.extraBoxClass || '';
    const displayName = opts.displayName || getTargetActorMeta(antId).nickname || antId;
    const avatarHtml = renderAntAvatarSvg(profitRate, { size, antId });
    const baseClass = `shrink-0 ${boxSizeClass} rounded-xl bg-white border border-slate-200 flex items-center justify-center${extraBoxClass ? ` ${extraBoxClass}` : ''}`;

    if (canEditCharacterImage(antId)) {
      return `
        <button type="button"
                class="ant-avatar-trigger ${baseClass}"
                onclick="window.VillageAntsUI.openAvatarPicker('${escapeHtml(antId)}')"
                title="클릭하여 캐릭터 이미지 변경"
                aria-label="${escapeHtml(displayName)} 캐릭터 이미지 변경">
          ${avatarHtml}
        </button>
      `;
    }
    return `<div class="${baseClass}">${avatarHtml}</div>`;
  }

  function ensureAvatarPickerDialog() {
    let dialog = document.getElementById('villageAvatarPickerDialog');
    if (dialog) return dialog;

    dialog = document.createElement('dialog');
    dialog.id = 'villageAvatarPickerDialog';
    dialog.className = 'village-timetable-dialog village-avatar-dialog';
    dialog.setAttribute('aria-labelledby', 'villageAvatarPickerTitle');
    dialog.innerHTML = `
      <div class="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-2 bg-slate-50/80">
        <div>
          <h3 id="villageAvatarPickerTitle" class="text-sm font-bold text-slate-900">캐릭터 이미지 변경</h3>
          <p id="villageAvatarPickerSubtitle" class="text-[11px] text-slate-500">스프라이트 프리셋(5종)을 선택하거나 기본 이미지로 복원하세요.</p>
        </div>
        <button type="button"
                onclick="window.VillageAntsUI.closeAvatarPicker()"
                class="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-600 cursor-pointer">
          닫기
        </button>
      </div>
      <div id="villageAvatarPickerBody" class="p-4 space-y-4 overflow-y-auto"></div>
    `;

    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) {
        dialog.close();
      }
    });

    document.body.appendChild(dialog);
    return dialog;
  }

  function getTargetActorMeta(antId) {
    if (antId === 'self_user') {
      const mySummary = state.myPortfolio?.summary || null;
      const profitRate = Number(mySummary?.netProfitRate ?? mySummary?.stockProfitRate ?? 0);
      return { antId: 'self_user', nickname: getSelfDisplayName(), profitRate };
    }
    const ant = state.ants.find(a => a.ant_id === antId);
    return {
      antId,
      nickname: ant?.nickname || '개미',
      profitRate: Number(ant?.profit_rate || 0)
    };
  }

  function renderAvatarPickerBody(antId) {
    const body = document.getElementById('villageAvatarPickerBody');
    const subtitle = document.getElementById('villageAvatarPickerSubtitle');
    if (!body) return;

    const meta = getTargetActorMeta(antId);
    const gender = getCharacterGender(antId);
    const activeVariant = resolveSpriteVariant(antId);

    if (subtitle) {
      subtitle.textContent = `${meta.nickname} · ${gender === 'female' ? '여성' : '남성'}`;
    }

    const presetCardsHtml = Array.from({ length: SPRITE_ROWS }, (_, rowIdx) => {
      const isSelected = activeVariant.row === rowIdx;
      return `
        <button type="button"
                class="ant-preset-option${isSelected ? ' is-selected' : ''}"
                onclick="window.VillageAntsUI.setCharacterAvatar('${escapeHtml(antId)}', { mode: 'preset', spriteRow: ${rowIdx} })">
          <div class="w-12 h-12 rounded-lg bg-white border border-slate-200 flex items-center justify-center mx-auto">
            ${renderAntAvatarSvg(meta.profitRate, { size: 44, antId, sheet: gender, row: rowIdx, useSpriteOnly: true })}
          </div>
          <span class="block mt-1 text-[11px] font-bold text-slate-700">프리셋 ${rowIdx + 1}</span>
        </button>
      `;
    }).join('');

    body.innerHTML = `
      <div>
        <div class="text-xs font-bold text-slate-800 mb-2">스프라이트 프리셋 선택 (5종)</div>
        <div class="grid grid-cols-5 gap-2">
          ${presetCardsHtml}
        </div>
      </div>
      <div class="pt-3 border-t border-slate-200 flex items-center justify-end">
        <button type="button"
                onclick="window.VillageAntsUI.setCharacterAvatar('${escapeHtml(antId)}', { mode: 'reset' })"
                class="px-2.5 py-1 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[11px] font-semibold text-slate-600 cursor-pointer">
          기본 이미지로 복원
        </button>
      </div>
    `;

    hydrateSpriteElements(body);
  }

  function openAvatarPicker(antId) {
    if (!canEditCharacterImage(antId)) {
      setVillageStatusMessage('관리자만 NPC 캐릭터의 이미지를 변경할 수 있습니다.', 'error');
      return;
    }
    state.avatarPickerTargetId = antId;
    const dialog = ensureAvatarPickerDialog();
    renderAvatarPickerBody(antId);
    if (typeof dialog.showModal === 'function' && !dialog.open) {
      dialog.showModal();
    }
  }

  function closeAvatarPicker() {
    state.avatarPickerTargetId = '';
    const dialog = document.getElementById('villageAvatarPickerDialog');
    if (dialog && dialog.open) {
      dialog.close();
    }
  }

  async function setCharacterAvatar(antId, opts = {}) {
    if (!canEditCharacterImage(antId)) {
      setVillageStatusMessage('관리자만 NPC 캐릭터의 이미지를 변경할 수 있습니다.', 'error');
      return;
    }

    const mode = String(opts.mode || 'reset');
    const storageKey = getGenderStorageKey(antId);
    let nextPref = { spriteRow: null, customImage: null };
    let bodyPayload = { action: 'set_avatar', target_id: antId, mode: 'reset' };

    if (mode === 'preset') {
      const row = Math.max(0, Math.min(SPRITE_ROWS - 1, Number(opts.spriteRow || 0)));
      nextPref = { spriteRow: row, customImage: null };
      bodyPayload = { action: 'set_avatar', target_id: antId, mode: 'preset', sprite_row: row };
    }

    state.avatarPrefs[storageKey] = nextPref;
    saveAvatarPrefsToStorage();

    renderVillageMap();
    renderParticipantCards();

    const dialog = document.getElementById('villageTimetableDialog');
    if (dialog && dialog.open && state.selectedAntId) {
      renderTimetableModalContent(state.selectedAntId, state.selectedTurnId);
    }
    const myDialog = document.getElementById('villageMyPortfolioDialog');
    if (myDialog && myDialog.open) {
      renderMyPortfolioModalContent();
    }
    const pickerDialog = document.getElementById('villageAvatarPickerDialog');
    if (pickerDialog && pickerDialog.open && state.avatarPickerTargetId === antId) {
      renderAvatarPickerBody(antId);
    }

    try {
      const res = await fetch('/api/village-ants', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(bodyPayload)
      });
      if (res.status === 404 || res.status === 405) return;
      const data = await res.json().catch(() => null);
      if (res.status === 403 || res.status === 400) {
        setVillageStatusMessage(data?.error || '이미지 변경 권한이 없습니다.', 'error');
      }
    } catch (_) {
      // 오프라인/서버 미지원 시 localStorage 폴백 유지
    }
  }

  async function setCharacterGender(antId, gender) {
    const normalized = gender === 'female' ? 'female' : 'male';
    if (!canEditGender(antId)) {
      setVillageStatusMessage('관리자만 NPC 캐릭터의 성별을 변경할 수 있습니다.', 'error');
      return;
    }

    const storageKey = getGenderStorageKey(antId);
    state.genderPrefs[storageKey] = normalized;
    saveGenderPrefsToStorage();

    renderVillageMap();
    renderParticipantCards();

    const dialog = document.getElementById('villageTimetableDialog');
    if (dialog && dialog.open && state.selectedAntId) {
      renderTimetableModalContent(state.selectedAntId, state.selectedTurnId);
    }
    const myDialog = document.getElementById('villageMyPortfolioDialog');
    if (myDialog && myDialog.open) {
      renderMyPortfolioModalContent();
    }

    try {
      const res = await fetch('/api/village-ants', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'set_gender',
          target_id: antId,
          gender: normalized
        })
      });
      if (res.status === 404 || res.status === 405) return;
      const data = await res.json().catch(() => null);
      if (res.status === 403 || res.status === 400) {
        setVillageStatusMessage(data?.error || '성별 저장 권한이 없습니다.', 'error');
      }
    } catch (_) {
      // 오프라인/서버 미지원 시 localStorage 폴백 유지
    }
  }

  function reconcileActorPositions(actors) {
    const validIds = new Set(
      (Array.isArray(actors) ? actors : [])
        .map(a => a && a.ant_id)
        .filter(Boolean)
    );
    state.ants.forEach((ant) => {
      if (ant && ant.ant_id) validIds.add(ant.ant_id);
    });

    Object.keys(state.actorPositions).forEach((key) => {
      if (key === 'bf_ant' || key === 'cm_ant' || key === 'self_user') return;
      if (!validIds.has(key)) {
        delete state.actorPositions[key];
      }
    });
  }

  function renderVillageMap() {
    const stage = document.getElementById('villageMapStage');
    if (!stage) return;

    const actors = getMapActors();
    reconcileActorPositions(actors);
    const actorsHtml = actors.map((actor, idx) => {
      const bubble = actor.latest_bubble || {};
      const actionMeta = mapActionMeta(bubble.action_type);
      const pos = ensureActorPosition(actor.ant_id, idx, { motion: actionMeta.motion });

      if (actor.isUser) {
        const userRate = Number(actor.profit_rate || 0);
        const userRateCls = userRate > 0 ? 'text-emerald-600' : userRate < 0 ? 'text-rose-600' : 'text-slate-600';
        const ariaLabel = `${escapeHtml(actor.nickname)} 수익률 ${escapeHtml(formatRate(userRate))}`;
        return `
          <div class="village-ant-actor village-ant-actor--user${actor.isSelf ? ' village-ant-actor--self' : ''}"
               data-ant-actor="${escapeHtml(actor.ant_id)}"
               data-motion="${escapeHtml(pos.motion)}"
               style="left:${pos.left}%;top:${pos.top}%;"
               aria-label="${ariaLabel}">
            <div class="ant-speech-bubble ant-speech-bubble--user" data-action="${escapeHtml(actionMeta.key)}">
              <div class="flex items-center justify-center gap-1.5 text-[11px] font-bold tabular-nums whitespace-nowrap">
                <span class="text-slate-500">수익률</span>
                <span class="${userRateCls}">${escapeHtml(formatRate(userRate))}</span>
              </div>
            </div>
            <div class="ant-sprite-wrap">
              <div class="ant-sprite-shadow"></div>
              <div class="ant-sprite-figure" style="transform:scaleX(${pos.facing < 0 ? -1 : 1});">
                ${renderAntAvatarSvg(actor.profit_rate, { size: 68, antId: actor.ant_id, displayName: actor.nickname })}
              </div>
            </div>
            <div class="ant-nameplate${actor.isSelf ? ' ant-nameplate--self' : ''}">
              <span>${escapeHtml(actor.nickname)}</span>
            </div>
          </div>
        `;
      }

      const clickHandler = `window.VillageAntsUI.openTimetable('${escapeHtml(actor.ant_id)}')`;
      const ariaLabel = `${escapeHtml(actor.nickname)} 4단계 타임테이블 보기`;

      return `
        <button type="button"
                class="village-ant-actor"
                data-ant-actor="${escapeHtml(actor.ant_id)}"
                data-motion="${escapeHtml(pos.motion)}"
                style="left:${pos.left}%;top:${pos.top}%;"
                onclick="${clickHandler}"
                aria-label="${ariaLabel}">
          <div class="ant-speech-bubble" data-action="${escapeHtml(actionMeta.key)}">
            <div class="flex items-center justify-between gap-1.5">
              <span class="ant-bubble-badge ${actionMeta.badgeClass}">${escapeHtml(actionMeta.label)}</span>
              <span class="text-[10px] font-semibold text-slate-400 tabular-nums">${escapeHtml(formatRate(actor.profit_rate))}</span>
            </div>
            <p class="ant-bubble-headline">${escapeHtml(bubble.headline || '시장 상황을 살피고 있습니다.')}</p>
          </div>
          <div class="ant-sprite-wrap">
            <div class="ant-sprite-shadow"></div>
            <div class="ant-sprite-figure" style="transform:scaleX(${pos.facing < 0 ? -1 : 1});">
              ${renderAntAvatarSvg(actor.profit_rate, { size: 68, antId: actor.ant_id })}
            </div>
          </div>
          <div class="ant-nameplate">
            <span>${escapeHtml(actor.nickname)}</span>
          </div>
        </button>
      `;
    }).join('');

    const bgLoaded = villageBgStore.status === 'loaded' && Boolean(villageBgStore.url);
    const bgError = villageBgStore.status === 'error';
    stage.innerHTML = `
      <div class="village-bg-layer" aria-hidden="true">
        <img class="village-bg-img${bgLoaded ? '' : ' hidden'}"
             src="${bgLoaded ? escapeHtml(villageBgStore.url) : ''}"
             alt="" />
        <div class="village-bg-fallback${bgError ? '' : ' hidden'}">
          ${renderVillageBgFallbackSvg()}
        </div>
      </div>
      <div class="village-bg-scrim" aria-hidden="true"></div>
      ${actorsHtml || '<div class="relative z-10 flex h-full min-h-[360px] items-center justify-center text-xs text-slate-600 font-medium">개미 데이터를 불러오는 중입니다...</div>'}
    `;
    hydrateVillageBackground(stage);
    hydrateSpriteElements(stage);
  }

  function renderParticipantCards() {
    const grid = document.getElementById('villageCardsGrid');
    if (!grid) return;

    grid.classList.toggle('lg:grid-cols-3', state.isAdmin);
    grid.classList.toggle('lg:grid-cols-1', !state.isAdmin);

    const npcCardsHtml = state.isAdmin ? state.ants.map(ant => {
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
            ${renderAvatarThumbnailBox(ant.ant_id, ant.profit_rate, {
              size: 58,
              boxSizeClass: 'w-16 h-16',
              extraBoxClass: 'shadow-inner',
              displayName: ant.nickname
            })}
            <div class="min-w-0 flex-1">
              <div class="flex items-center justify-between gap-2">
                <div class="flex items-center flex-wrap gap-1.5 min-w-0">
                  <h3 class="font-bold text-slate-900 text-sm">${escapeHtml(ant.nickname)}</h3>
                </div>
                ${state.isAdmin ? renderGenderToggleHtml(ant.ant_id) : ''}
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

          <div class="mt-auto space-y-2">
            <div class="village-card-countdown" data-countdown-kind="npc">
              <span class="village-card-countdown-label">다음 거래까지</span>
              <span class="village-card-countdown-value tabular-nums" data-countdown-value="npc">${escapeHtml(getCountdownDisplayText('npc'))}</span>
            </div>
            <div class="pt-1 flex items-center justify-between gap-2 border-t border-slate-200/70">
              <span class="text-[10px] text-slate-400">NPC 초기자본 50,000,000원</span>
              <button type="button"
                      onclick="window.VillageAntsUI.openTimetable('${escapeHtml(ant.ant_id)}')"
                      class="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold transition cursor-pointer active:scale-95">
                4단계 타임테이블
              </button>
            </div>
          </div>
        </article>
      `;
    }).join('') : '';

    // 로그인 사용자 본인 포트폴리오 카드 (초기자본 0원, {user_id}_ALL 기준)
    const mySummary = state.myPortfolio?.summary || null;
    const myNetWorth = Number(mySummary?.netWorth || 0);
    const myInvested = Number(mySummary?.invested || 0);
    const myProfitAmt = Number(mySummary?.profitAmount || 0);
    const myProfitRate = Number(mySummary?.netProfitRate ?? mySummary?.stockProfitRate ?? 0);
    const myTier = getReturnAvatarTier(myProfitRate);
    const myRateCls = myProfitRate > 0 ? 'text-emerald-600' : myProfitRate < 0 ? 'text-rose-600' : 'text-slate-600';

    const myCardHtml = `
      <article class="rounded-xl border ${myTier.cardAccent} p-4 shadow-sm flex flex-col justify-between gap-3">
        <div class="flex items-start gap-3">
          ${renderAvatarThumbnailBox('self_user', myProfitRate, {
            size: 58,
            boxSizeClass: 'w-16 h-16',
            extraBoxClass: 'shadow-inner',
            displayName: getSelfDisplayName()
          })}
          <div class="min-w-0 flex-1">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center flex-wrap gap-1.5 min-w-0">
                <h3 class="font-bold text-slate-900 text-sm">${escapeHtml(getSelfDisplayName())}</h3>
                <span class="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200">내 포트폴리오</span>
              </div>
              ${renderGenderToggleHtml('self_user')}
            </div>
            <p class="text-[11px] text-slate-500 mt-0.5">통합 포트폴리오 · 초기자본 0원 기준</p>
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

        ${renderMyAdvicePreviewHtml()}

        <div class="mt-auto space-y-2">
          <div class="village-card-countdown" data-countdown-kind="advice">
            <span class="village-card-countdown-label">다음 조언까지</span>
            <span class="village-card-countdown-value tabular-nums" data-countdown-value="advice">${escapeHtml(getCountdownDisplayText('advice'))}</span>
          </div>
          <div class="pt-1 flex items-center justify-between gap-2 border-t border-slate-200/70">
            <span class="text-[10px] text-slate-400">실제 보유 계좌 통합 수익률 연동</span>
            <button type="button"
                    onclick="window.VillageAntsUI.openMyPortfolioModal()"
                    class="px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold transition cursor-pointer active:scale-95">
              포트폴리오 보기
            </button>
          </div>
        </div>
      </article>
    `;

    grid.innerHTML = npcCardsHtml + myCardHtml;
    hydrateSpriteElements(grid);
  }

  function renderHeaderMeta() {
    const metaEl = document.getElementById('villageMetaBadge');
    if (metaEl) {
      const fxText = state.fxRate > 0 ? `USD/KRW ${Math.round(state.fxRate).toLocaleString('ko-KR')}원` : '환율 확인 중';
      const timeText = state.kstNow ? `KST ${state.kstNow}` : 'KST 대기';
      metaEl.textContent = `${timeText} · ${fxText}`;
    }

    const onlineEl = document.getElementById('villageOnlineBadge');
    if (onlineEl) {
      const hasServerCount = Number.isFinite(Number(state.onlineCount)) && state.onlineUsers.length > 0;
      const count = hasServerCount ? Number(state.onlineCount) : getOnlineUserList().length;
      onlineEl.textContent = `접속중 ${Math.max(0, count)}명`;
    }
  }

  async function fetchVillageAnts() {
    const res = await fetch(`/api/village-ants?t=${Date.now()}`, { cache: 'no-store' });
    const data = await res.json();
    if (!res.ok || !data.success) {
      throw new Error(data.error || '개미 빌리지 데이터를 불러오지 못했습니다.');
    }

    state.ants = Array.isArray(data.ants) ? data.ants : [];
    state.onlineUsers = Array.isArray(data.online_users) ? data.online_users : [];
    state.onlineCount = Number(data.online_count || state.onlineUsers.length || 0);
    state.kstNow = data.kst_now || '';
    state.fxRate = Number(data.fx_rate || 0);
    state.myAdvice = data.my_advice || null;
    state.marketSentiment = data.market_sentiment || null;

    // 접속 중인 사용자 캐릭터 설정 및 초기 위치 동기화 (기존 로컬 rAF 보간 좌표는 절대 덮어쓰지 않음)
    const activeOnlineKeys = new Set(['self_user']);
    state.onlineUsers.forEach((u, idx) => {
      const actorKey = String(u.actor_key || (u.is_self ? 'self_user' : `member_${idx}`));
      activeOnlineKeys.add(actorKey);
      const storageKey = getGenderStorageKey(actorKey);
      if (u.gender === 'male' || u.gender === 'female') {
        state.genderPrefs[storageKey] = u.gender;
      }
      if (Number.isInteger(u.sprite_row) || u.custom_image) {
        state.avatarPrefs[storageKey] = {
          spriteRow: Number.isInteger(u.sprite_row) ? u.sprite_row : null,
          customImage: u.custom_image || null
        };
      }
      if (!state.actorPositions[actorKey]) {
        ensureActorPosition(actorKey, idx);
      }
    });

    // 퇴장한 접속자 상태 정리 (NPC 및 본인 제외)
    Object.keys(state.actorPositions).forEach((key) => {
      if (key === 'bf_ant' || key === 'cm_ant' || key === 'self_user') return;
      if (!activeOnlineKeys.has(key) && !state.ants.some(a => a.ant_id === key)) {
        delete state.actorPositions[key];
      }
    });

    // 서버 성별 및 캐릭터 이미지 설정 동기화 (서버 값이 있으면 우선 반영, 없으면 로컬 폴백 유지)
    state.ants.forEach((ant) => {
      const key = getGenderStorageKey(ant.ant_id);
      if (ant.gender === 'male' || ant.gender === 'female') {
        state.genderPrefs[key] = ant.gender;
      }
      if (Number.isInteger(ant.sprite_row) || ant.custom_image) {
        state.avatarPrefs[key] = {
          spriteRow: Number.isInteger(ant.sprite_row) ? ant.sprite_row : null,
          customImage: ant.custom_image || null
        };
      }
    });
    if (data.my_gender === 'male' || data.my_gender === 'female') {
      state.genderPrefs[getGenderStorageKey('self_user')] = data.my_gender;
    }
    if (Number.isInteger(data.my_sprite_row) || data.my_custom_image) {
      state.avatarPrefs[getGenderStorageKey('self_user')] = {
        spriteRow: Number.isInteger(data.my_sprite_row) ? data.my_sprite_row : null,
        customImage: data.my_custom_image || null
      };
    }
    saveGenderPrefsToStorage();
    saveAvatarPrefsToStorage();

    // 최신 행동에 맞춰 초기 위치가 없으면 배치 (보행 가능 노드 + 수면 회피 스냅)
    state.ants.forEach((ant, idx) => {
      if (!state.actorPositions[ant.ant_id]) {
        const meta = mapActionMeta(ant.latest_bubble?.action_type);
        const zone = getZoneForAction(meta.key, idx);
        const zoneNodeIdx = VILLAGE_PATROL_NODES.findIndex(n => n.key === zone.key);
        ensureActorPosition(ant.ant_id, idx, {
          zoneIdx: zoneNodeIdx >= 0 ? zoneNodeIdx : idx,
          motion: meta.motion,
          facing: idx === 0 ? 1 : -1
        });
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

  function renderVillageLoadingState() {
    const stage = document.getElementById('villageMapStage');
    if (stage) {
      stage.innerHTML = `
        <div class="village-loading-overlay" role="status" aria-live="polite" aria-label="개미 빌리지 로딩 중">
          <div class="village-loading-shimmer" aria-hidden="true"></div>
          <div class="village-loading-card">
            <span class="village-loading-spinner" aria-hidden="true"></span>
            <div class="text-left">
              <p class="text-xs sm:text-sm font-bold text-slate-700">개미 빌리지 입장 준비 중...</p>
              <p class="text-[11px] text-slate-500 mt-0.5">마을 배경과 개미 아바타를 불러오고 있습니다.</p>
            </div>
          </div>
        </div>
      `;
    }

    const grid = document.getElementById('villageCardsGrid');
    if (grid && !state.hasLoadedInitialData) {
      const skeletonCount = state.isAdmin ? 3 : 1;
      grid.classList.toggle('lg:grid-cols-3', state.isAdmin);
      grid.classList.toggle('lg:grid-cols-1', !state.isAdmin);
      grid.innerHTML = Array.from({ length: skeletonCount }).map(() => `
        <div class="village-card-skeleton rounded-xl border border-slate-200 bg-white p-4 shadow-sm space-y-3" aria-hidden="true">
          <div class="flex items-start gap-3">
            <div class="w-16 h-16 rounded-xl bg-slate-200/80 animate-pulse shrink-0"></div>
            <div class="flex-1 space-y-2 pt-1">
              <div class="h-4 w-24 rounded bg-slate-200/80 animate-pulse"></div>
              <div class="h-3 w-36 rounded bg-slate-100 animate-pulse"></div>
              <div class="h-5 w-28 rounded bg-slate-200/70 animate-pulse"></div>
            </div>
          </div>
          <div class="h-12 w-full rounded-lg bg-slate-100 animate-pulse"></div>
        </div>
      `).join('');
    }
  }

  async function refreshAll(opts = {}) {
    try {
      if (!state.hasLoadedInitialData || !isVillageAssetsReady()) {
        renderVillageLoadingState();
      }
      await Promise.all([
        fetchVillageAnts(),
        fetchMyPortfolioAll(),
        ensureVillageAssetsReady()
      ]);
      state.hasLoadedInitialData = true;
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

      const adviceDialog = document.getElementById('villageAdviceDialog');
      if (adviceDialog && adviceDialog.open) {
        renderAdviceModalContent();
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
    if (detail.hold_reason_label) entries.push(`관망 사유: ${detail.hold_reason_label}`);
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
    const adminResetBtn = document.getElementById('btnModalResetSingleAnt');

    const rateCls = Number(ant.profit_rate) > 0 ? 'text-emerald-600' : Number(ant.profit_rate) < 0 ? 'text-rose-600' : 'text-slate-600';

    if (headerEl) {
      headerEl.innerHTML = `
        <div class="flex items-center justify-between gap-3 min-w-0">
          <div class="flex items-center gap-3 min-w-0">
            ${renderAvatarThumbnailBox(ant.ant_id, ant.profit_rate, {
              size: 44,
              boxSizeClass: 'w-12 h-12',
              displayName: ant.nickname
            })}
            <div class="min-w-0">
              <div class="flex items-center gap-1.5 flex-wrap">
                <h3 id="villageTimetableTitle" class="font-bold text-slate-900 text-sm sm:text-base">${escapeHtml(ant.nickname)} 타임테이블</h3>
              </div>
              <p class="text-[11px] text-slate-500 truncate">
                ${escapeHtml(ant.strategy_name)} · 순자산 ${escapeHtml(formatKrw(ant.net_worth))}
                <span class="font-bold ${rateCls}">(${escapeHtml(formatRate(ant.profit_rate))})</span>
              </p>
            </div>
          </div>
          ${state.isAdmin ? renderGenderToggleHtml(ant.ant_id) : ''}
        </div>
      `;
    }

    if (adminResetBtn) {
      adminResetBtn.classList.toggle('hidden', !state.isAdmin);
      adminResetBtn.disabled = state.isRunningTurn;
      adminResetBtn.onclick = () => openResetNpcModal(ant.ant_id);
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
          ${state.isAdmin ? '상단의 전체 1턴 실행 버튼으로 시뮬레이션을 실행할 수 있습니다.' : '관리자가 턴을 실행하면 4단계 의사결정 이력이 표시됩니다.'}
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

  function getAdviceVerdictMeta(verdict) {
    const v = String(verdict || '관망').trim();
    if (v === '비중축소' || v === '역검증경고') {
      return { label: v, badgeClass: 'bg-rose-100 text-rose-700 border-rose-200' };
    }
    if (v === '리밸런싱' || v === '현금확보' || v === '비중점검' || v === '집중정리') {
      return { label: v, badgeClass: 'bg-amber-100 text-amber-800 border-amber-200' };
    }
    if (v === '분할검토') {
      return { label: v, badgeClass: 'bg-emerald-100 text-emerald-700 border-emerald-200' };
    }
    return { label: v || '관망', badgeClass: 'bg-slate-100 text-slate-700 border-slate-200' };
  }

  function renderMyAdvicePreviewHtml() {
    const latest = state.myAdvice?.latest_by_ant || {};
    const rows = [
      { antId: 'bf_ant', label: 'BF개미', badgeCls: 'bg-sky-100 text-sky-700 border-sky-200' },
      { antId: 'cm_ant', label: 'CM개미', badgeCls: 'bg-indigo-100 text-indigo-700 border-indigo-200' }
    ];

    const itemsHtml = rows.map(item => {
      const adv = latest[item.antId];
      const verdictMeta = getAdviceVerdictMeta(adv?.verdict);
      const headline = adv?.headline || '평일 10:00 KST 일괄 배치 조언을 기다리고 있어요.';
      return `
        <button type="button"
                class="village-advice-preview-btn"
                onclick="window.VillageAntsUI.openAdviceModal('${item.antId}')"
                aria-label="${escapeHtml(item.label)} 한 줄 조언 타임테이블 열기">
          <span class="shrink-0 px-1.5 py-0.5 rounded border text-[10px] font-bold ${item.badgeCls}">${escapeHtml(item.label)}</span>
          <span class="shrink-0 px-1.5 py-0.5 rounded border text-[10px] font-bold ${verdictMeta.badgeClass}">${escapeHtml(verdictMeta.label)}</span>
          <span class="min-w-0 flex-1 truncate text-[11px] font-medium text-slate-700">${escapeHtml(headline)}</span>
          <span class="shrink-0 text-[10px] font-semibold text-slate-400">타임테이블 ›</span>
        </button>
      `;
    }).join('');

    return `<div class="village-advice-preview-list">${itemsHtml}</div>`;
  }

  function updateAdviceFilterTabs() {
    const bar = document.getElementById('villageAdviceFilterBar');
    if (!bar) return;
    bar.querySelectorAll('[data-advice-filter]').forEach(btn => {
      const key = btn.getAttribute('data-advice-filter');
      btn.classList.toggle('is-active', key === state.adviceFilter);
    });
  }

  function renderAdviceModalContent() {
    const headerEl = document.getElementById('villageAdviceHeader');
    const bodyEl = document.getElementById('villageAdviceBody');

    updateAdviceFilterTabs();

    const sentiment = state.marketSentiment || {};
    const fgiText = Number.isFinite(Number(sentiment.fgi_score))
      ? `FGI ${sentiment.fgi_score}점(${sentiment.fgi_regime || '중립'})`
      : 'FGI 확인 중';
    const fxText = state.fxRate > 0 ? `USD/KRW ${Math.round(state.fxRate).toLocaleString('ko-KR')}원` : '환율 확인 중';

    if (headerEl) {
      headerEl.innerHTML = `
        <div class="min-w-0">
          <h3 id="villageAdviceTitle" class="font-bold text-slate-900 text-sm sm:text-base truncate">
            ${escapeHtml(getSelfDisplayName())} · 대가개미 조언 타임테이블
          </h3>
          <p class="text-[11px] text-slate-500 truncate mt-0.5">
            ${escapeHtml(fgiText)} · ${escapeHtml(fxText)}
          </p>
        </div>
      `;
    }

    if (!bodyEl) return;

    const allHistory = Array.isArray(state.myAdvice?.history) ? state.myAdvice.history : [];
    const filtered = state.adviceFilter === 'all'
      ? allHistory
      : allHistory.filter(item => item.ant_id === state.adviceFilter);

    if (filtered.length === 0) {
      bodyEl.innerHTML = `
        <div class="py-10 text-center text-xs text-slate-500 leading-relaxed">
          아직 기록된 대가개미 조언 이력이 없습니다.<br>
          조언은 평일 장중(10:00 KST 일괄 배치)에 1일 1회 자동 기록됩니다.
        </div>
      `;
      return;
    }

    const listHtml = filtered.map(item => {
      const isBf = item.ant_id === 'bf_ant';
      const markerCls = isBf ? 'bg-sky-600 text-white' : 'bg-indigo-600 text-white';
      const markerText = isBf ? 'BF' : 'CM';
      const antLabel = item.ant_nickname || (isBf ? 'BF개미' : 'CM개미');
      const verdictMeta = getAdviceVerdictMeta(item.verdict);
      const targetLabel = item.target_asset_name || item.target_ticker || '포트폴리오 전체';
      const checkPoints = Array.isArray(item.check_points) ? item.check_points : [];
      const checkHtml = checkPoints.length > 0
        ? `<ul class="mt-2 space-y-1">${checkPoints
            .map(cp => `<li class="text-[11px] text-slate-600 flex items-start gap-1.5"><span class="text-slate-400">•</span><span>${escapeHtml(cp)}</span></li>`)
            .join('')}</ul>`
        : '';

      return `
        <li class="timetable-step-item pb-4 last:pb-0">
          <span class="absolute left-0 top-0.5 w-7 h-7 rounded-full ${markerCls} text-[11px] font-extrabold flex items-center justify-center shadow-sm">
            ${markerText}
          </span>
          <div class="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
            <div class="flex items-center justify-between gap-2 flex-wrap">
              <div class="flex items-center gap-1.5 flex-wrap">
                <span class="font-bold text-slate-900 text-xs sm:text-sm">${escapeHtml(antLabel)}</span>
                <span class="px-2 py-0.5 rounded border text-[10px] font-bold ${verdictMeta.badgeClass}">${escapeHtml(verdictMeta.label)}</span>
                <span class="px-2 py-0.5 rounded bg-white border border-slate-200 text-[10px] font-semibold text-slate-700">${escapeHtml(targetLabel)}</span>
              </div>
              <span class="text-[10px] text-slate-400 font-mono">${escapeHtml(item.created_at || '')}</span>
            </div>
            <p class="mt-2 text-xs font-bold text-slate-900 leading-snug">${escapeHtml(item.headline || '-')}</p>
            <p class="mt-1 text-xs text-slate-700 leading-relaxed">${escapeHtml(item.rationale || item.summary || '')}</p>
            ${checkHtml}
          </div>
        </li>
      `;
    }).join('');

    bodyEl.innerHTML = `
      <ol class="timetable-step-list space-y-1">
        ${listHtml}
      </ol>
    `;
  }

  function openAdviceModal(filter = 'all') {
    state.adviceFilter = (filter === 'bf_ant' || filter === 'cm_ant') ? filter : 'all';
    renderAdviceModalContent();

    const dialog = document.getElementById('villageAdviceDialog');
    if (dialog && typeof dialog.showModal === 'function' && !dialog.open) {
      dialog.showModal();
    }
  }

  function closeAdviceModal() {
    const dialog = document.getElementById('villageAdviceDialog');
    if (dialog && dialog.open) {
      dialog.close();
    }
  }

  function setAdviceFilter(filter) {
    state.adviceFilter = (filter === 'bf_ant' || filter === 'cm_ant') ? filter : 'all';
    renderAdviceModalContent();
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

    const netWorth = Number(summary?.netWorth || 0);
    const invested = Number(summary?.invested || 0);
    const profitAmt = Number(summary?.profitAmount || 0);
    const profitRate = Number(summary?.netProfitRate ?? summary?.stockProfitRate ?? 0);
    const rateCls = profitRate > 0 ? 'text-emerald-600' : profitRate < 0 ? 'text-rose-600' : 'text-slate-600';

    if (headerEl) {
      headerEl.innerHTML = `
        <div class="flex items-center justify-between gap-3 min-w-0">
          <div class="flex items-center gap-3 min-w-0">
            ${renderAvatarThumbnailBox('self_user', profitRate, {
              size: 44,
              boxSizeClass: 'w-12 h-12',
              displayName: getSelfDisplayName()
            })}
            <div class="min-w-0">
              <div class="flex items-center gap-1.5 flex-wrap">
                <h3 id="villageMyPortfolioTitle" class="font-bold text-slate-900 text-sm sm:text-base">${escapeHtml(getSelfDisplayName())} 미니 자산현황</h3>
              </div>
              <p class="text-[11px] text-slate-500 truncate">
                통합 포트폴리오 · 순자산 ${escapeHtml(formatKrw(netWorth))}
                <span class="font-bold ${rateCls}">(${escapeHtml(formatRate(profitRate))})</span>
              </p>
            </div>
          </div>
          ${renderGenderToggleHtml('self_user')}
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
            <div class="text-[11px] font-semibold text-slate-500">총 순자산</div>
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

  function openResetNpcModal(antId = '') {
    if (!state.isAdmin || state.isRunningTurn) return;
    const resolvedAntId = String(antId || state.selectedAntId || '').trim();
    state.resetTargetAntId = resolvedAntId;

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
    if (targetSelect) {
      targetSelect.value = resolvedAntId;
      targetSelect.disabled = Boolean(resolvedAntId);
    }

    const dialog = document.getElementById('villageResetConfirmDialog');
    if (dialog && typeof dialog.showModal === 'function' && !dialog.open) {
      dialog.showModal();
    }
  }

  function closeResetNpcModal() {
    state.resetTargetAntId = '';
    const dialog = document.getElementById('villageResetConfirmDialog');
    if (dialog && dialog.open) {
      dialog.close();
    }
  }

  function advanceResetNpcStep() {
    const targetSelect = document.getElementById('villageResetTargetSelect');
    const antId = state.resetTargetAntId || (targetSelect ? targetSelect.value : '');
    const targetLabel = antId
      ? (state.ants.find(a => a.ant_id === antId)?.nickname || '선택 NPC')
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
    const antId = state.resetTargetAntId || (targetSelect ? targetSelect.value.trim() : '');
    const btnExec = document.getElementById('btnVillageResetConfirmExecute');

    state.isRunningTurn = true;
    renderAdminToolbar();
    if (btnExec) btnExec.disabled = true;

    const targetLabel = antId
      ? (state.ants.find(a => a.ant_id === antId)?.nickname || '선택 NPC')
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
        state.actorPositions[r.ant_id] = createActorState(r.ant_id, idx, {
          motion: 'watch',
          facing: r.ant_id === 'bf_ant' ? 1 : -1
        });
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
    const targetLabel = antId ? (state.ants.find(a => a.ant_id === antId)?.nickname || '개미') : '전체 개미';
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

      // 실행 결과에 맞춰 즉시 모션 위치 이동 (다리/산책로 A* 경로)
      (data.results || []).forEach((r, idx) => {
        const meta = mapActionMeta(r.action_type);
        const zone = getZoneForAction(meta.key, idx);
        const prev = ensureActorPosition(r.ant_id, idx);
        const currentSnapped = snapToNearestWalkable(prev.left, prev.top);
        const targetNode = VILLAGE_PATROL_NODES.find(n => n.key === zone.key) || VILLAGE_PATROL_NODES[idx % VILLAGE_PATROL_NODES.length];
        const targetSnapped = getSlotOffsetForActor(r.ant_id, targetNode);
        const targetNodeIdx = VILLAGE_PATROL_NODES.findIndex(n => n.key === targetNode.key);
        state.actorPositions[r.ant_id] = {
          ...prev,
          currentPos: { left: currentSnapped.left, top: currentSnapped.top },
          left: currentSnapped.left,
          top: currentSnapped.top,
          targetLeft: targetSnapped.left,
          targetTop: targetSnapped.top,
          targetNode: {
            key: targetNode.key,
            label: targetNode.label,
            left: targetSnapped.left,
            top: targetSnapped.top,
            zoneIdx: targetNodeIdx >= 0 ? targetNodeIdx : idx
          },
          pathQueue: findWalkablePath(currentSnapped.left, currentSnapped.top, targetSnapped.left, targetSnapped.top),
          zoneIdx: targetNodeIdx >= 0 ? targetNodeIdx : idx,
          motion: 'walk',
          pauseUntil: 0,
          stuckTimer: 0,
          lastProgressPos: { left: currentSnapped.left, top: currentSnapped.top }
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
    }
  }

  function sendPresenceLeaveSignal(force = false) {
    if (!state.initialized && !state.userId) return false;
    const now = Date.now();
    if (!force && now - state.lastLeaveSentAt < 1500) {
      return false;
    }
    state.lastLeaveSentAt = now;

    const url = '/api/village-ants?action=leave_presence';
    const payload = JSON.stringify({ action: 'leave_presence' });
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
        const blob = new Blob([payload], { type: 'application/json' });
        if (navigator.sendBeacon(url, blob)) {
          return true;
        }
      }
    } catch (_) {}

    try {
      fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
        keepalive: true,
        credentials: 'same-origin'
      }).catch(() => {});
    } catch (_) {}
    return true;
  }

  function bindEventsOnce() {
    if (state.initialized) return;
    state.initialized = true;

    window.addEventListener('pagehide', () => {
      sendPresenceLeaveSignal(false);
    });
    window.addEventListener('beforeunload', () => {
      sendPresenceLeaveSignal(false);
    });
    window.addEventListener('pageshow', (e) => {
      state.lastLeaveSentAt = 0;
      if (e.persisted && state.isActive) {
        refreshAll({ silent: true });
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && state.isActive) {
        syncCountdownTargets();
        updateCountdownNodes();
        maybeTriggerNpcAutoTurn();
        refreshAll({ silent: true }).then(() => {
          if (state.isActive && !document.hidden) {
            maybeEnsureMyAdvice();
          }
        });
      }
    });

    const btnAll = document.getElementById('btnVillageRunAllTurn');
    if (btnAll) {
      btnAll.addEventListener('click', () => runTurn(''));
    }

    const btnRefresh = document.getElementById('btnVillageRefresh');
    if (btnRefresh) {
      btnRefresh.addEventListener('click', () => refreshAll());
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
      ['villageTimetableDialog', 'villageMyPortfolioDialog', 'villageAdviceDialog'].forEach(id => {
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

      loadGenderPrefsFromStorage();
      loadAvatarPrefsFromStorage();
      bindEventsOnce();
      renderAdminToolbar();
      startTimers();
      refreshAll().then(() => {
        if (state.isActive && !document.hidden) {
          maybeEnsureMyAdvice();
        }
      });
      maybeTriggerNpcAutoTurn();
    },
    onTabDeactivated() {
      state.isActive = false;
      stopTimers();
    },
    openTimetable,
    closeTimetable,
    openAdviceModal,
    closeAdviceModal,
    setAdviceFilter,
    openMyPortfolioModal,
    closeMyPortfolioModal,
    openResetNpcModal,
    closeResetNpcModal,
    advanceResetNpcStep,
    executeResetNpc,
    runTurn,
    refreshAll,
    leavePresence: () => sendPresenceLeaveSignal(true),
    setCharacterGender,
    openAvatarPicker,
    closeAvatarPicker,
    setCharacterAvatar,
    renderAntAvatarSvg,
    getReturnAvatarTier
  };
  function scheduleAssetPrewarm() {
    if (typeof window === 'undefined') return;
    const run = () => {
      ensureVillageAssetsReady().catch(() => {});
    };
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(run, { timeout: 1500 });
    } else {
      window.setTimeout(run, 350);
    }
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'complete') {
      scheduleAssetPrewarm();
    } else {
      window.addEventListener('load', scheduleAssetPrewarm, { once: true });
    }
  }
})();
