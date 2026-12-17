/* Shake Rush 大屏端 v0.1.2 · 主程序：网络 / 状态机 / 转播 UI（赛道信息条、实时榜单、收尾窗口、官方成绩、频率走势）/ 主持人控制 / 渲染调度
 * v0.1.2：连点 / 摇一摇二选一（mode + rate，不再有 tapRate / shake / 加成）；结算页新增频率走势对比图（#rateChart）。 */
(function () {
  'use strict';

  const PHASES = ['lobby', 'countdown', 'racing', 'finished'];
  const LANE_COUNT = 8;
  const HEX_RE = /^#[0-9a-fA-F]{6}$/;
  const DEFAULT_CONFIG = {
    room: 'MAIN', maxPlayers: 8, maxNameLength: 12,
    laneColors: ['#FF6A3D', '#2ED9FF', '#FFD84D', '#8BFF5A', '#B38CFF', '#FF7EC8', '#FFA53D', '#5B8CFF'],
    tickRate: 30, countdownMs: 3000, raceDurationMs: 30000, raceDistanceM: 200, finishWindowMs: 5000, resultMs: 10000,
    maxSpeedMps: 8.5, rateWindowMs: 750, modeFullRates: { tap: 8, shake: 6 },
  };

  // ===================== 小工具 =====================
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const pad2 = (n) => String(n).padStart(2, '0');
  const byId = (id) => document.getElementById(id);
  const fract = (v) => v - Math.floor(v);

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function setText(node, text) {
    if (node && node.textContent !== text) node.textContent = text;
  }
  function setHidden(node, hidden) {
    if (node && node.hidden !== hidden) node.hidden = hidden;
  }
  function hexToRgb(hex) {
    const h = HEX_RE.test(hex) ? hex.slice(1) : 'FF6A3D';
    return { r: parseInt(h.slice(0, 2), 16), g: parseInt(h.slice(2, 4), 16), b: parseInt(h.slice(4, 6), 16) };
  }
  function rgba(hex, a) {
    const c = hexToRgb(hex);
    return 'rgba(' + c.r + ', ' + c.g + ', ' + c.b + ', ' + a + ')';
  }
  function setColorVars(node, color) {
    if (!node) return;
    const c = HEX_RE.test(color) ? color : '#FF6A3D';
    if (node._c === c) return;
    node._c = c;
    node.style.setProperty('--c', c);
    node.style.setProperty('--rc', c);
  }
  /** 冲线用时 / 比赛计时：mm:ss.cc（向下取到百分秒，避免提前进位） */
  function formatTime(ms) {
    const v = Math.max(0, Number(ms) || 0);
    const csTotal = Math.floor(v / 10 + 1e-6);
    const cs = csTotal % 100;
    const s = Math.floor(csTotal / 100) % 60;
    const m = Math.floor(csTotal / 6000);
    return pad2(m) + ':' + pad2(s) + '.' + pad2(cs);
  }
  function resultText(p) {
    if (p.finished) return '冲线 ' + formatTime(p.finishTimeMs == null ? 0 : p.finishTimeMs);
    return '未完赛 · ' + clamp(Number(p.distance) || 0, 0, 1e6).toFixed(1) + ' m';
  }
  function fmtKmh(speedNorm, cfg) { return (clamp(Number(speedNorm) || 0, 0, 1.2) * cfg.maxSpeedMps * 3.6).toFixed(1); }
  // ---------- v0.1.2 模式工具（tap=连点 / shake=摇一摇，二选一） ----------
  function normMode(mode) { return mode === 'shake' ? 'shake' : 'tap'; }
  function modeLabel(mode) { return normMode(mode) === 'shake' ? '摇一摇' : '连点'; }
  function rateWord(mode) { return normMode(mode) === 'shake' ? '摇速' : '手速'; }
  function fullRateOf(mode, cfg) {
    const fr = (cfg || app.config).modeFullRates || {};
    const v = Number(normMode(mode) === 'shake' ? fr.shake : fr.tap);
    return Number.isFinite(v) && v > 0 ? v : (mode === 'shake' ? 6 : 8);
  }
  function makeModeTag(mode, extraCls) {
    const m = normMode(mode);
    const tag = el('span', 'mode-tag' + (extraCls ? ' ' + extraCls : ''), modeLabel(m));
    tag.dataset.mode = m;
    return tag;
  }
  /** 频率文案：手速 x.x 次/秒（tap）/ 摇速 x.x 次/秒（shake） */
  function freqText(p) { return rateWord(p.mode) + ' ' + (Number(p.rate) || 0).toFixed(1) + ' 次/秒'; }
  /** 结算频率统计文案：均值 x.x / 峰值 x.x 次/秒 */
  function rateStatsText(p) {
    return '均值 ' + (Number(p.avgRate) || 0).toFixed(1) + ' / 峰值 ' + (Number(p.peakRate) || 0).toFixed(1) + ' 次/秒';
  }

  // ===================== DOM 引用 =====================
  const dom = {
    stage: byId('stage'), viewport: byId('viewport'),
    netPill: byId('netPill'), netText: byId('netText'), netLat: byId('netLat'), netBanner: byId('netBanner'), netBannerText: byId('netBannerText'),
    soundBtn: byId('soundBtn'), soundLabel: byId('soundLabel'), fsBtn: byId('fsBtn'), fsLabel: byId('fsLabel'),
    raceClock: byId('raceClock'), rcRound: byId('rcRound'), rcLabel: byId('rcLabel'), rcDigits: byId('rcDigits'), rcUnit: byId('rcUnit'),
    rcRemain: byId('rcRemain'), closingBox: byId('closingBox'), closingSec: byId('closingSec'), rcBar: byId('rcBar'), clockRem: byId('clockRem'),
    liveChip: byId('liveChip'), liveChipText: byId('liveChipText'), arenaRound: byId('arenaRound'), miniCam: byId('miniCam'), miniDots: byId('miniDots'),
    trackCanvas: byId('trackCanvas'), laneInfos: byId('laneInfos'),
    closingBanner: byId('closingBanner'), closingBannerSec: byId('closingBannerSec'), closingFirst: byId('closingFirst'),
    finishStamp: byId('finishStamp'), finishStampRank: byId('finishStampRank'), finishStampName: byId('finishStampName'), finishStampTime: byId('finishStampTime'), finishFeed: byId('finishFeed'),
    countdownOverlay: byId('countdownOverlay'), cdDigit: byId('cdDigit'), cdRing: byId('cdRing'), goFlash: byId('goFlash'), cdLights: document.querySelectorAll('.cd-lights i'),
    heroRound: byId('heroRound'), joinCard: byId('joinCard'), qrBox: byId('qrBox'), qrImg: byId('qrImg'), qrFallback: byId('qrFallback'), qrFallbackText: byId('qrFallbackText'),
    joinUrl: byId('joinUrl'), joinCount: byId('joinCount'), joinMax: byId('joinMax'), joinDots: byId('joinDots'), joinStatus: byId('joinStatus'), joinStatusText: byId('joinStatusText'),
    toasts: byId('toasts'),
    guideTag: byId('guideTag'), guideInfo: byId('guideInfo'), hostRound: byId('hostRound'), startBtn: byId('startBtn'), startBtnLabel: byId('startBtnLabel'), startBtnSub: byId('startBtnSub'), hostMsg: byId('hostMsg'),
    lbLive: byId('lbLive'), lbLiveText: byId('lbLiveText'), lbSub: byId('lbSub'), lbNote: byId('lbNote'), resetBtnRace: byId('resetBtnRace'), lbView: byId('lbView'), lbCards: byId('lbCards'),
    results: byId('results'), resultsEyebrow: byId('resultsEyebrow'), resultsChip: byId('resultsChip'), resultsDist: byId('resultsDist'),
    podium1: byId('podium1'), podium2: byId('podium2'), podium3: byId('podium3'), boardCount: byId('boardCount'), boardList: byId('boardList'),
    autoNextSec: byId('autoNextSec'), autoNextBar: byId('autoNextBar'), autoNextRound: byId('autoNextRound'), resultsResetBtn: byId('resultsResetBtn'),
    tickerRound: byId('tickerRound'), tickerRound2: byId('tickerRound2'), tplCrown: byId('tplCrown'), fxCanvas: byId('fxCanvas'),
    telemetryCard: byId('telemetryCard'), rateChartWrap: byId('rateChartWrap'), rateChart: byId('rateChart'), rateChartLegend: byId('rateChartLegend'), rateChartEmpty: byId('rateChartEmpty'), rateChartNote: byId('rateChartNote'),
  };

  // ===================== 运行状态 =====================
  const app = {
    config: normalizeConfig(DEFAULT_CONFIG),
    joinInfo: null, joinInfoAttempts: 0, lastJoinCount: -1,
    phase: 'lobby', round: 0, closing: false, clockMode: '',
    players: [], lanes: [], joinDots: [], miniDots: [],
    ws: null, wsOpen: false, everOnline: false, hasAppliedState: false, sfxAllowed: false,
    netState: 'connecting', reconnectAttempt: 0, reconnectTimer: 0, pingTimer: 0, pingSeq: 0, pings: new Map(), latency: null,
    lastTickTime: -Infinity, lastStateTime: -Infinity,
    timer: { endsAt: 0, totalMs: 1, remMs: 0 },
    elapsedMs: 0, elapsedStamp: 0, lastClosingSec: -1, lastCdDigit: 0, cdLightsOn: -1,
    results: { open: false, signature: '', avatars: [], lastSec: -1, chartList: null },
    startPending: false, startPendingTimer: 0, resetPending: false, resetPendingTimer: 0, hostMsgTimer: 0,
    finishStampTimer: 0, goTimer: 0,
    soundOn: false, timeSec: 0, lastFrame: 0, uiAcc: 0, miniAcc: 0, avatarAcc: 0, hoofAcc: 0,
    pixelQuality: 1, lbPitch: 206, urgent: false,
  };

  let audio = null;
  let track = null;
  let confetti = null;
  let CD_RING_C = 829.38;
  const lbCards = new Map();

  // ===================== 配置与数据规范化 =====================
  function normalizeConfig(raw) {
    const c = {
      room: DEFAULT_CONFIG.room, maxPlayers: DEFAULT_CONFIG.maxPlayers, maxNameLength: DEFAULT_CONFIG.maxNameLength,
      laneColors: DEFAULT_CONFIG.laneColors.slice(), tickRate: DEFAULT_CONFIG.tickRate, countdownMs: DEFAULT_CONFIG.countdownMs,
      raceDurationMs: DEFAULT_CONFIG.raceDurationMs, raceDistanceM: DEFAULT_CONFIG.raceDistanceM, finishWindowMs: DEFAULT_CONFIG.finishWindowMs,
      resultMs: DEFAULT_CONFIG.resultMs, maxSpeedMps: DEFAULT_CONFIG.maxSpeedMps, rateWindowMs: DEFAULT_CONFIG.rateWindowMs,
      modeFullRates: { tap: DEFAULT_CONFIG.modeFullRates.tap, shake: DEFAULT_CONFIG.modeFullRates.shake },
    };
    if (!raw || typeof raw !== 'object') return c;
    if (typeof raw.room === 'string' && raw.room) c.room = raw.room;
    const num = (key, lo, hi) => { const v = Number(raw[key]); if (Number.isFinite(v)) c[key] = clamp(v, lo, hi); };
    num('maxPlayers', 1, 8); num('maxNameLength', 1, 32); num('tickRate', 1, 120);
    num('countdownMs', 500, 30000); num('raceDurationMs', 3000, 600000); num('raceDistanceM', 10, 100000);
    num('finishWindowMs', 0, 60000); num('resultMs', 1000, 120000); num('maxSpeedMps', 0.1, 100);
    num('rateWindowMs', 100, 5000);
    if (raw.modeFullRates && typeof raw.modeFullRates === 'object') {
      const mt = Number(raw.modeFullRates.tap), ms = Number(raw.modeFullRates.shake);
      if (Number.isFinite(mt) && mt > 0) c.modeFullRates.tap = clamp(mt, 0.5, 30);
      if (Number.isFinite(ms) && ms > 0) c.modeFullRates.shake = clamp(ms, 0.5, 30);
    }
    if (Array.isArray(raw.laneColors)) {
      for (let i = 0; i < LANE_COUNT; i += 1) {
        const v = raw.laneColors[i];
        if (typeof v === 'string' && HEX_RE.test(v)) c.laneColors[i] = v;
      }
    }
    return c;
  }

  function normalizePlayers(rawList) {
    const out = [];
    if (!Array.isArray(rawList)) return out;
    const cfg = app.config;
    const usedLanes = new Set(), usedIds = new Set();
    for (let i = 0; i < rawList.length; i += 1) {
      const raw = rawList[i];
      if (!raw || typeof raw !== 'object') continue;
      const lane = Number(raw.lane);
      if (!Number.isInteger(lane) || lane < 0 || lane >= LANE_COUNT || usedLanes.has(lane)) continue;
      let id = typeof raw.id === 'string' && raw.id ? raw.id : 'p?' + lane;
      if (usedIds.has(id)) id = id + '#' + lane;
      usedLanes.add(lane); usedIds.add(id);
      const color = typeof raw.color === 'string' && HEX_RE.test(raw.color) ? raw.color : cfg.laneColors[lane];
      const finished = raw.finished === true;
      let finishTimeMs = null;
      if (finished) {
        const ft = Number(raw.finishTimeMs);
        finishTimeMs = Number.isFinite(ft) ? Math.max(0, Math.round(ft)) : null;
      }
      const mode = normMode(raw.mode);
      const full = fullRateOf(mode, cfg);
      // v0.1.2：rateHistory / avgRate / peakRate 仅在 finished 阶段由服务端给出真实数据
      const rateHistory = [];
      if (Array.isArray(raw.rateHistory)) {
        for (const s of raw.rateHistory) {
          if (!s || typeof s !== 'object') continue;
          const t = Number(s.t), r = Number(s.rate);
          if (!Number.isFinite(t) || !Number.isFinite(r)) continue;
          rateHistory.push({ t: clamp(t, 0, 1e7), rate: clamp(r, 0, full) });
          if (rateHistory.length >= 128) break;
        }
        rateHistory.sort((a, b) => a.t - b.t);
      }
      out.push({
        id,
        name: typeof raw.name === 'string' && raw.name ? raw.name : '选手',
        color, lane,
        connected: raw.connected !== false,
        distance: clamp(Number(raw.distance) || 0, 0, cfg.raceDistanceM),
        speed: clamp(Number(raw.speed) || 0, 0, 2),
        mode,
        rate: clamp(Number(raw.rate) || 0, 0, full),
        finished, finishTimeMs,
        rank: Number.isFinite(Number(raw.rank)) ? Math.max(0, Math.floor(Number(raw.rank))) : 0,
        rateHistory,
        avgRate: clamp(Number(raw.avgRate) || 0, 0, full),
        peakRate: clamp(Number(raw.peakRate) || 0, 0, full),
        _fxDone: false,
      });
    }
    out.sort((a, b) => a.lane - b.lane);
    return out;
  }

  function sfx(name) { if (audio && app.soundOn) audio.play(name); }

  // ===================== 舞台缩放与画布清晰度 =====================
  function fitStage() {
    const vw = window.innerWidth || 1920, vh = window.innerHeight || 1080;
    const k = clamp(Math.min(vw / 1920, vh / 1080), 0.2, 4);
    dom.stage.style.setProperty('--k', String(Math.round(k * 100000) / 100000));
    const dpr = window.devicePixelRatio || 1;
    app.pixelQuality = clamp(dpr * k, 1, 2);
    if (track) track.setQuality(app.pixelQuality);
    if (confetti) confetti.resize(clamp(dpr * k, 1, 1.5));
    measureLb();
    if (app.results.open && Array.isArray(app.results.chartList)) drawRateChart(app.results.chartList);
  }
  function measureLb() {
    const w = dom.lbView.clientWidth || 1642;
    app.lbPitch = Math.max(150, (w - 200) / 7);
  }

  // ===================== 左侧赛道信息条 DOM =====================
  function createLaneRuntime() {
    app.lanes = [];
    for (let i = 0; i < LANE_COUNT; i += 1) {
      app.lanes.push({
        index: i, player: null, color: app.config.laneColors[i],
        v: { dist: 0, speed: 0 }, dom: null, miniDot: null,
      });
    }
  }

  function buildLaneDom() {
    dom.laneInfos.replaceChildren();
    for (let i = 0; i < LANE_COUNT; i += 1) {
      const lane = app.lanes[i];
      const root = el('div', 'lane-info is-empty');
      root.dataset.lane = String(i);
      const no = el('span', 'li-no', pad2(i + 1));
      const main = el('div', 'li-main');
      const top = el('div', 'li-top');
      const name = el('span', 'li-name', '待定');
      const modeEl = el('span', 'mode-tag li-mode', '连点');
      modeEl.dataset.mode = 'tap';
      modeEl.hidden = true;
      const tag = el('span', 'li-tag', '虚位以待');
      top.append(name, modeEl, tag);
      const sub = el('div', 'li-sub');
      const speed = el('span', 'li-speed', '0.0');
      speed.append(el('small', '', 'km/h'));
      const tap = el('span', 'li-tap');
      const tapWord = el('span', 'li-freq-word', '手速');
      const tapB = el('b', '', '0.0');
      const tapUnit = el('small', 'li-freq-unit', '次/秒');
      tap.append(tapWord, document.createTextNode(' '), tapB, document.createTextNode(' '), tapUnit);
      const result = el('span', 'li-result', '');
      result.hidden = true;
      sub.append(speed, tap, result);
      main.append(top, sub);
      const rank = el('span', 'li-rank', '–');
      const bar = el('div', 'li-bar');
      const barFill = el('i');
      bar.append(barFill);
      root.append(no, main, rank, bar);
      dom.laneInfos.append(root);
      lane.dom = {
        root, no, name, modeEl, tag, speed, speedNum: speed.firstChild, tap, tapWord, tapB, result, rank, barFill,
        cache: { name: null, mode: null, tag: null, tagKind: null, rank: null, scale: -1, speed: null, tap: null, tapWord: null, result: null, resultCls: null, hidden: null, cls: null },
      };
      setColorVars(root, app.config.laneColors[i]);
    }
  }

  function syncLaneIdentity(lane) {
    const d = lane.dom;
    if (!d) return;
    const p = lane.player;
    const color = p ? p.color : app.config.laneColors[lane.index];
    setColorVars(d.root, color);
    d.root.classList.toggle('is-empty', !p);
    if (p) {
      if (d.cache.name !== p.name) {
        d.cache.name = p.name;
        d.name.textContent = p.name;
        const len = Array.from(p.name).length;
        d.name.style.fontSize = len <= 6 ? '16.5px' : len <= 8 ? '15px' : len <= 10 ? '13.5px' : '12.5px';
      }
    } else if (d.cache.name !== '') {
      d.cache.name = '';
      d.name.textContent = '待定';
      d.name.style.fontSize = '14.5px';
    }
  }

  /** 模式小标签（连点 / 摇一摇）：空位隐藏 */
  function setLaneMode(d, mode) {
    const m = normMode(mode);
    if (d.cache.mode !== m) {
      d.cache.mode = m;
      d.modeEl.hidden = false;
      d.modeEl.dataset.mode = m;
      d.modeEl.textContent = modeLabel(m);
    }
    if (d.cache.tapWord !== m) {
      d.cache.tapWord = m;
      d.tapWord.textContent = rateWord(m);
    }
  }
  function clearLaneMode(d) {
    if (d.cache.mode === null) return;
    d.cache.mode = null;
    d.modeEl.hidden = true;
  }

  function setLaneSub(d, mode) {
    // mode: 'empty' | 'note' | 'live' | 'result' | 'off'
    const c = d.cache;
    const key = mode;
    if (c.hidden === key) return;
    c.hidden = key;
    const showSpeed = key === 'live';
    const showResult = key === 'note' || key === 'result' || key === 'off';
    setHidden(d.speed, !showSpeed);
    setHidden(d.tap, !showSpeed);
    setHidden(d.result, !showResult);
  }

  function setLaneTag(d, text, kind) {
    const c = d.cache;
    if (c.tag !== text) { c.tag = text; d.tag.textContent = text; }
    if (c.tagKind !== kind) { c.tagKind = kind; if (kind) d.tag.dataset.kind = kind; else d.tag.removeAttribute('data-kind'); }
  }
  function setLaneResult(d, text, cls) {
    const c = d.cache;
    if (c.result !== text) { c.result = text; d.result.textContent = text; }
    if (c.resultCls !== cls) {
      c.resultCls = cls;
      d.result.className = 'li-result' + (cls ? ' ' + cls : '');
    }
  }
  function setLaneVisibilityClass(d, cls) {
    if (d.cache.cls === cls) return;
    d.cache.cls = cls;
    const keepFlash = d.root.classList.contains('just-finished');
    d.root.className = 'lane-info' + (cls ? ' ' + cls : '') + (keepFlash ? ' just-finished' : '');
  }

  function computeOrder() {
    // 实时排序：已冲线按 rank；未完赛按距离降序；无 rank 时回退按距离 / lane
    const arr = [];
    for (const lane of app.lanes) if (lane.player) arr.push(lane);
    arr.sort((a, b) => {
      const pa = a.player, pb = b.player;
      const ra = pa.rank > 0 ? pa.rank : 0, rb = pb.rank > 0 ? pb.rank : 0;
      if (ra !== rb) { if (ra === 0) return 1; if (rb === 0) return -1; return ra - rb; }
      const da = a.v.dist, db = b.v.dist;
      if (Math.abs(da - db) > 0.01) return db - da;
      return a.index - b.index;
    });
    return arr;
  }

  function updateLaneLive() {
    const phase = app.phase, cfg = app.config, closing = app.closing;
    const order = computeOrder();
    const rankByLane = new Map();
    order.forEach((lane, idx) => rankByLane.set(lane.index, lane.player.rank > 0 && (phase === 'racing' || phase === 'finished') ? lane.player.rank : idx + 1));
    // 领先者距离（用于差距）
    let leaderDist = 0;
    for (const lane of app.lanes) if (lane.player && lane.v.dist > leaderDist) leaderDist = lane.v.dist;
    for (let i = 0; i < LANE_COUNT; i += 1) {
      const lane = app.lanes[i];
      const d = lane.dom;
      if (!d) continue;
      const p = lane.player;
      if (!p) {
        clearLaneMode(d);
        setLaneTag(d, phase === 'lobby' ? '虚位以待' : '空位', null);
        setLaneResult(d, phase === 'lobby' ? '' : '—', 'is-out');
        setLaneSub(d, phase === 'lobby' ? 'empty' : 'note');
        if (d.cache.rank !== 0) { d.cache.rank = 0; d.rank.textContent = '–'; d.root.dataset.rank = '0'; }
        if (d.cache.scale !== 0) { d.cache.scale = 0; d.barFill.style.transform = 'scaleX(0)'; }
        setLaneVisibilityClass(d, 'is-empty');
        continue;
      }
      const rank = rankByLane.get(i) || 0;
      const offline = p.connected === false;
      const finished = p.finished === true;
      const raceMode = phase === 'racing' || phase === 'finished';
      setLaneMode(d, p.mode);
      const showRank = (phase === 'lobby' || phase === 'countdown') ? 0 : rank;
      if (d.cache.rank !== showRank) {
        d.cache.rank = showRank;
        d.rank.textContent = showRank > 0 ? String(showRank) : '–';
        d.root.dataset.rank = showRank > 0 ? String(showRank) : '0';
      }
      // 速度条
      const sc = phase === 'racing' && !finished ? clamp(lane.v.speed, 0, 1) : 0;
      if (Math.abs(sc - (d.cache.scale < 0 ? -1 : d.cache.scale)) > 0.004) {
        d.cache.scale = sc;
        d.barFill.style.transform = 'scaleX(' + sc.toFixed(3) + ')';
      }
      // 类名
      let cls = '';
      if (offline) cls += ' is-offline';
      if (finished) cls += ' is-finished';
      if (finished && rank === 1 && raceMode) cls += ' is-winner';
      setLaneVisibilityClass(d, cls.trim());
      // 文案
      if (phase === 'lobby') {
        setLaneTag(d, '已就位', 'live');
        setLaneResult(d, '等待开闸', 'is-note');
        setLaneSub(d, 'note');
      } else if (phase === 'countdown') {
        setLaneTag(d, offline ? '掉线' : '准备起跑', offline ? 'off' : 'closing');
        setLaneResult(d, offline ? '掉线重连中' : '入闸待发', offline ? 'is-off' : 'is-note');
        setLaneSub(d, 'note');
      } else if (phase === 'racing') {
        if (finished) {
          setLaneTag(d, rank === 1 ? '获胜' : '冲线', rank === 1 ? 'win' : 'finish');
          setLaneResult(d, '冲线 ' + formatTime(p.finishTimeMs == null ? 0 : p.finishTimeMs), '');
          setLaneSub(d, 'result');
        } else if (offline) {
          setLaneTag(d, '掉线', 'off');
          setLaneResult(d, '掉线重连中', 'is-off');
          setLaneSub(d, 'off');
        } else {
          setLaneTag(d, closing ? '收尾冲刺' : '比赛中', closing ? 'closing' : 'live');
          const s = fmtKmh(lane.v.speed, cfg);
          if (d.cache.speed !== s) { d.cache.speed = s; d.speedNum.textContent = s; }
          const t = (Number(p.rate) || 0).toFixed(1);
          if (d.cache.tap !== t) { d.cache.tap = t; d.tapB.textContent = t; }
          setLaneSub(d, 'live');
        }
      } else { // finished
        if (offline) setLaneTag(d, finished ? (rank === 1 ? '获胜 · 离线' : '冲线 · 离线') : '未完赛 · 离线', 'off');
        else if (finished) setLaneTag(d, rank === 1 ? '获胜' : '冲线', rank === 1 ? 'win' : 'finish');
        else setLaneTag(d, '未完赛', null);
        setLaneResult(d, resultText(p), finished ? '' : 'is-out');
        setLaneSub(d, 'result');
      }
    }
  }

  // ===================== 大厅：二维码 / 人数 / 主持人 =====================
  function buildJoinDots() {
    dom.joinDots.replaceChildren();
    app.joinDots = [];
    for (let i = 0; i < LANE_COUNT; i += 1) {
      const dot = el('i', 'join-dot');
      dom.joinDots.append(dot);
      app.joinDots.push(dot);
    }
  }
  function updateJoinCount() {
    const ready = app.players.filter((p) => p.connected !== false);
    const count = ready.length;
    setText(dom.joinCount, String(count));
    setText(dom.joinMax, String(app.config.maxPlayers));
    if (count !== app.lastJoinCount) {
      app.lastJoinCount = count;
      if (dom.joinCount.animate) {
        try {
          dom.joinCount.animate([{ transform: 'scale(1.45)' }, { transform: 'scale(1)' }], { duration: 320, easing: 'cubic-bezier(0.2, 1.3, 0.3, 1)' });
        } catch (err) { /* 忽略动画异常 */ }
      }
    }
    const colorByLane = new Map();
    for (const p of ready) colorByLane.set(p.lane, p.color);
    for (let i = 0; i < LANE_COUNT; i += 1) {
      const dot = app.joinDots[i];
      if (!dot) continue;
      const color = colorByLane.get(i) || '';
      if (dot._laneColor !== color) {
        dot._laneColor = color;
        if (color) {
          dot.style.background = color; dot.style.borderColor = color; dot.style.boxShadow = '0 0 8px ' + rgba(color, 0.75);
        } else {
          dot.style.background = ''; dot.style.borderColor = ''; dot.style.boxShadow = '';
        }
      }
    }
  }
  function applyConfigTexts() {
    const cfg = app.config;
    setText(dom.guideTag, cfg.raceDistanceM + 'M TURF SPRINT');
    setText(dom.guideInfo, cfg.maxPlayers + ' 条赛道 · ' + cfg.raceDistanceM + ' 米 · 最长 ' + Math.round(cfg.raceDurationMs / 1000) + ' 秒 · 收尾 ' + Math.round(cfg.finishWindowMs / 1000) + ' 秒');
    setText(dom.joinMax, String(cfg.maxPlayers));
  }

  function renderNet() {
    const state = app.netState;
    dom.netPill.dataset.state = state;
    if (state === 'online') {
      setText(dom.netText, '已连接');
      const lat = app.latency;
      setText(dom.netLat, lat == null ? '延迟 --' : '延迟 ' + Math.round(lat) + ' ms');
      dom.netPill.classList.toggle('is-slow', lat != null && lat > 150);
    } else if (state === 'offline') {
      setText(dom.netText, '重连中…');
      setText(dom.netLat, '-- ms');
      dom.netPill.classList.remove('is-slow');
    } else {
      setText(dom.netText, '连接中…');
      setText(dom.netLat, '-- ms');
      dom.netPill.classList.remove('is-slow');
    }
  }
  function setNetState(state) {
    app.netState = state;
    renderNet();
    dom.stage.dataset.connected = state === 'online' ? 'true' : 'false';
    dom.netBanner.hidden = state !== 'offline' || app.phase === 'lobby' && !app.everOnline;
    if (state === 'offline') {
      setText(dom.netBannerText, app.everOnline ? '与服务器的连接中断，正在自动重连…' : '无法连接服务器，正在自动重试…');
      dom.netBanner.hidden = false;
    }
  }

  function showQrFallback(text) {
    dom.qrImg.hidden = true;
    dom.qrFallback.hidden = false;
    dom.qrBox.classList.remove('has-qr');
    setText(dom.qrFallbackText, text);
  }
  function setJoinStatus(kind, text) {
    dom.joinStatus.classList.remove('is-secure', 'is-warn', 'is-loading');
    dom.joinStatus.classList.add(kind === 'secure' ? 'is-secure' : kind === 'warn' ? 'is-warn' : 'is-loading');
    setText(dom.joinStatusText, text);
  }
  function applyJoinInfo() {
    const info = app.joinInfo;
    if (!info) return;
    setText(dom.joinUrl, info.joinUrl);
    const qr = typeof info.qrDataUrl === 'string' && /^data:image\//.test(info.qrDataUrl) ? info.qrDataUrl : '';
    if (qr) {
      if (dom.qrImg.getAttribute('src') !== qr) dom.qrImg.src = qr;
      dom.qrImg.hidden = false;
      dom.qrFallback.hidden = true;
      dom.qrBox.classList.add('has-qr');
    } else {
      showQrFallback('二维码暂不可用，请使用上方链接加入');
    }
    if (info.secureJoin === true) setJoinStatus('secure', 'HTTPS 已启用 · 支持体感摇一摇');
    else setJoinStatus('warn', 'HTTP 模式 · 连点加速可用，体感摇一摇需 HTTPS');
  }
  async function loadJoinInfo(attempt) {
    const n = attempt || 0;
    try {
      const res = await fetch('/api/join-info', { cache: 'no-store' });
      if (!res.ok) throw new Error('bad status');
      const data = await res.json();
      if (!data || typeof data !== 'object' || typeof data.joinUrl !== 'string' || !data.joinUrl) throw new Error('bad payload');
      app.joinInfo = data;
      applyJoinInfo();
    } catch (err) {
      if (!app.joinInfo) {
        setText(dom.joinUrl, '正在重试获取加入地址…');
        showQrFallback('加入信息加载失败，正在自动重试');
        setJoinStatus('loading', '加入信息获取失败，正在重试…');
      }
      if (n < 15) window.setTimeout(() => loadJoinInfo(n + 1), Math.min(6000, 1200 + n * 500));
    }
  }

  // ===================== 实时榜单卡片 =====================
  function createLbCard(p) {
    const root = el('div', 'lb-card');
    root.dataset.id = p.id;
    root.dataset.rank = '0';
    const inner = el('div', 'lbc-inner');
    const top = el('div', 'lbc-top');
    const rank = el('span', 'lbc-rank', '–');
    const chips = el('div', 'lbc-chips');
    const modeEl = el('span', 'mode-tag lbc-mode', '连点');
    modeEl.dataset.mode = 'tap';
    const state = el('span', 'lbc-state', '待发');
    state.dataset.state = 'ready';
    chips.append(modeEl, state);
    top.append(rank, chips);
    const nameRow = el('div', 'lbc-name-row');
    const dot = el('i', 'lbc-dot');
    const name = el('span', 'lbc-name', '选手');
    const lane = el('span', 'lbc-lane', 'L' + pad2(p.lane + 1));
    nameRow.append(dot, name, lane);
    const speedRow = el('div', 'lbc-speed-row');
    const speed = el('span', 'lbc-speed');
    const speedB = el('b', '', '0.0');
    speed.append(speedB, el('small', '', 'km/h'));
    const tap = el('span', 'lbc-tap');
    const tapWord = el('span', 'lbc-freq-word', '手速');
    const tapB = el('b', '', '0.0');
    const tapUnit = el('small', 'lbc-freq-unit', '次/秒');
    tap.append(tapWord, document.createTextNode(' '), tapB, document.createTextNode(' '), tapUnit);
    speedRow.append(speed, tap);
    const meter = el('div', 'lbc-meter');
    const meterFill = el('i');
    meter.append(meterFill);
    const distRow = el('div', 'lbc-dist-row');
    const dist = el('span', 'lbc-dist');
    const distB = el('b', '', '0.0');
    dist.append(distB, document.createTextNode(' m'));
    const total = el('span', 'lbc-total', '/ ' + app.config.raceDistanceM + ' m');
    distRow.append(dist, total);
    const foot = el('div', 'lbc-foot', '等待开闸');
    inner.append(top, nameRow, speedRow, meter, distRow, foot);
    const wm = el('span', 'lbc-wm', pad2(p.lane + 1));
    root.append(inner, wm);
    return {
      root, rankEl: rank, stateEl: state, modeEl, nameEl: name, laneEl: lane, speedB, tapWord, tapB, meterFill, distB, footEl: foot,
      name: '', color: '', lane: -1, id: p.id, cache: { slot: -1, rank: null, state: null, stateText: null, mode: null, tapWord: null, speed: null, tap: null, scale: -1, dist: null, foot: null, footCls: null, offline: null, stateKind: null },
    };
  }

  function ensureLbCards() {
    const activeIds = new Set();
    for (const lane of app.lanes) if (lane.player) activeIds.add(lane.player.id);
    for (const entry of Array.from(lbCards.entries())) {
      if (!activeIds.has(entry[0])) { entry[1].root.remove(); lbCards.delete(entry[0]); }
    }
    for (const lane of app.lanes) {
      const p = lane.player;
      if (!p) continue;
      let rec = lbCards.get(p.id);
      if (!rec) {
        rec = createLbCard(p);
        rec.name = p.name; rec.color = p.color; rec.lane = p.lane;
        setColorVars(rec.root, p.color);
        rec.nameEl.textContent = p.name;
        rec.laneEl.textContent = 'L' + pad2(p.lane + 1);
        rec.root.classList.toggle('is-offline', p.connected === false);
        rec.cache.offline = p.connected === false;
        lbCards.set(p.id, rec);
        dom.lbCards.append(rec.root);
      } else if (rec.name !== p.name || rec.color !== p.color || rec.lane !== p.lane) {
        rec.name = p.name; rec.color = p.color;
        setColorVars(rec.root, p.color);
        setText(rec.nameEl, p.name);
        if (rec.lane !== p.lane) { rec.lane = p.lane; setText(rec.laneEl, 'L' + pad2(p.lane + 1)); const wm = rec.root.querySelector('.lbc-wm'); if (wm) setText(wm, pad2(p.lane + 1)); }
        if (rec.root.querySelector('.lbc-total')) setText(rec.root.querySelector('.lbc-total'), '/ ' + app.config.raceDistanceM + ' m');
        rec.cache.name = null;
      }
    }
  }

  function updateLeaderboard() {
    ensureLbCards();
    const phase = app.phase, cfg = app.config, closing = app.closing;
    const order = computeOrder();
    let leaderDist = 0;
    for (const lane of app.lanes) if (lane.player && lane.v.dist > leaderDist) leaderDist = lane.v.dist;
    const pitch = app.lbPitch;
    order.forEach((lane, idx) => {
      const p = lane.player;
      const rec = lbCards.get(p.id);
      if (!rec) return;
      const c = rec.cache;
      if (c.slot !== idx) {
        c.slot = idx;
        rec.root.style.transform = 'translateX(' + (idx * pitch).toFixed(2) + 'px)';
      }
      const rank = p.rank > 0 ? p.rank : (phase === 'racing' ? idx + 1 : 0);
      const rankShown = (phase === 'lobby' || phase === 'countdown') ? 0 : (p.rank > 0 ? p.rank : idx + 1);
      if (c.rank !== rankShown) {
        c.rank = rankShown;
        rec.rankEl.textContent = rankShown > 0 ? String(rankShown) : '–';
        rec.root.dataset.rank = rankShown > 0 ? String(rankShown) : '0';
      }
      const offline = p.connected === false;
      if (c.offline !== offline) { c.offline = offline; rec.root.classList.toggle('is-offline', offline); }
      const finished = p.finished === true;
      // 模式章与频率口径（连点→手速 / 摇一摇→摇速）
      const mode = normMode(p.mode);
      if (c.mode !== mode) { c.mode = mode; rec.modeEl.dataset.mode = mode; rec.modeEl.textContent = modeLabel(mode); }
      if (c.tapWord !== mode) { c.tapWord = mode; rec.tapWord.textContent = rateWord(mode); }
      // 状态章
      let st, stText;
      if (phase === 'countdown') { st = 'ready'; stText = '待发'; }
      else if (phase === 'racing') {
        if (offline) { st = 'offline'; stText = '掉线'; }
        else if (finished) { st = rank === 1 ? 'win' : 'finished'; stText = rank === 1 ? '获胜' : '冲线'; }
        else if (closing) { st = 'closing'; stText = '收尾冲刺'; }
        else if (lane.v.speed > 0.5) { st = 'sprint'; stText = '冲刺'; }
        else if (lane.v.speed > 0.05) { st = 'run'; stText = '奔跑'; }
        else { st = 'ready'; stText = '待发'; }
      } else {
        if (finished) { st = rank === 1 ? 'win' : 'finished'; stText = rank === 1 ? '获胜' : '冲线'; }
        else { st = 'dnf'; stText = '未完赛'; }
      }
      if (c.state !== st) { c.state = st; rec.stateEl.dataset.state = st; }
      if (c.stateText !== stText) { c.stateText = stText; rec.stateEl.textContent = stText; }
      // 速度 / 手速
      const kmh = (phase === 'racing' && !finished) ? fmtKmh(lane.v.speed, cfg) : '0.0';
      if (c.speed !== kmh) { c.speed = kmh; rec.speedB.textContent = kmh; }
      const tapStr = (phase === 'racing' && !finished && !offline) ? (Number(p.rate) || 0).toFixed(1) : '0.0';
      if (c.tap !== tapStr) { c.tap = tapStr; rec.tapB.textContent = tapStr; }
      const sc = (phase === 'racing' && !finished) ? clamp(lane.v.speed, 0, 1) : 0;
      if (c.scale < 0 || Math.abs(sc - c.scale) > 0.004) { c.scale = sc; rec.meterFill.style.transform = 'scaleX(' + sc.toFixed(3) + ')'; }
      const distStr = clamp(lane.v.dist, 0, cfg.raceDistanceM).toFixed(1);
      if (c.dist !== distStr) { c.dist = distStr; rec.distB.textContent = distStr; }
      // 差距 / 结果
      let foot, footCls = '';
      if (phase === 'countdown') { foot = finished ? resultText(p) : (offline ? '掉线重连中' : '闸门即将开启'); }
      else if (phase === 'racing') {
        if (finished) { foot = '冲线 ' + formatTime(p.finishTimeMs == null ? 0 : p.finishTimeMs); footCls = 'is-fin'; }
        else if (offline) { foot = '掉线重连中'; footCls = 'is-out'; }
        else if (closing) { foot = '距终点 ' + Math.max(0, cfg.raceDistanceM - lane.v.dist).toFixed(1) + ' m'; footCls = 'is-closing'; }
        else {
          const secondDist = order[1] && order[1].player ? order[1].v.dist : leaderDist;
          const lead = Math.max(0, leaderDist - secondDist);
          if (rank === 1 || leaderDist - lane.v.dist < 0.05) { foot = leaderDist > 0.05 ? (lead > 0.05 ? '领先 ' + lead.toFixed(1) + ' m' : '领先 · 并驾齐驱') : '起跑 · 抢占先机'; footCls = 'is-lead'; }
          else { const gap = Math.max(0, leaderDist - lane.v.dist); foot = '落后 ' + gap.toFixed(1) + ' m'; }
        }
      } else {
        if (finished) { foot = '冲线 ' + formatTime(p.finishTimeMs == null ? 0 : p.finishTimeMs); footCls = 'is-fin'; }
        else { foot = '未完赛 · ' + p.distance.toFixed(1) + ' m'; footCls = 'is-out'; }
      }
      if (c.foot !== foot) { c.foot = foot; rec.footEl.textContent = foot; }
      if (c.footCls !== footCls) { c.footCls = footCls; rec.footEl.className = 'lbc-foot' + (footCls ? ' ' + footCls : ''); }
    });
  }

  // ===================== Toast =====================
  function pushToast(o) {
    const color = o.color || '#FFE45C';
    const node = el('div', 'toast');
    node.style.setProperty('--tc', color);
    node.append(el('i', 'toast-chip'));
    if (o.mark) { const mark = el('span', 'toast-mark', o.mark); mark.style.color = color; node.append(mark); }
    if (o.title) node.append(el('span', 'toast-title', o.title));
    if (o.name) { const nm = el('span', 'toast-name', o.name); nm.style.color = color; node.append(nm); }
    if (o.sub) node.append(el('span', 'toast-sub', o.sub));
    if (o.group) {
      node.dataset.group = o.group;
      for (const old of Array.from(dom.toasts.children)) if (old.dataset.group === o.group) old.remove();
    }
    dom.toasts.append(node);
    while (dom.toasts.children.length > 3) dom.toasts.firstElementChild.remove();
    const ttl = o.ttl || 2800;
    window.setTimeout(() => {
      node.classList.add('is-out');
      window.setTimeout(() => { if (node.parentNode) node.remove(); }, 320);
    }, ttl);
  }
  function clearToasts() { dom.toasts.replaceChildren(); }

  // ===================== 冲线反馈 =====================
  function clearFinishFx() {
    clearTimeout(app.finishStampTimer);
    dom.finishStamp.classList.remove('is-on');
    dom.finishFeed.replaceChildren();
  }
  function showFinishStamp(p, rank, timeMs) {
    setText(dom.finishStampRank, rank > 0 ? '#' + rank : '冲线');
    setText(dom.finishStampName, p.name);
    setText(dom.finishStampTime, formatTime(timeMs));
    dom.finishStamp.classList.remove('is-on');
    void dom.finishStamp.offsetWidth;
    dom.finishStamp.classList.add('is-on');
    clearTimeout(app.finishStampTimer);
    app.finishStampTimer = window.setTimeout(() => dom.finishStamp.classList.remove('is-on'), 1900);
  }
  function addFinishFeed(p, rank, timeMs) {
    const item = el('div', 'feed-item');
    item.append(el('span', 'fi-rank', rank > 0 ? '#' + rank : '冲线'));
    item.append(el('span', 'fi-name', p.name));
    item.append(el('span', 'fi-tag', '冲线'));
    item.append(el('span', 'fi-time', formatTime(timeMs)));
    const color = HEX_RE.test(p.color) ? p.color : '#FFD86B';
    item.style.borderColor = rgba(color, 0.55);
    dom.finishFeed.append(item);
    while (dom.finishFeed.children.length > 3) dom.finishFeed.firstElementChild.remove();
    const ev = new CustomEvent('feed-added');
    item.dispatchEvent(ev);
    window.setTimeout(() => {
      item.classList.add('is-out');
      window.setTimeout(() => { if (item.parentNode) item.remove(); }, 320);
    }, 8000);
  }
  function handleFinish(lane, p) {
    if (!p || p._fxDone) return;
    p._fxDone = true;
    if (app.phase !== 'racing') return;
    const rank = p.rank || 0;
    const timeMs = p.finishTimeMs != null ? p.finishTimeMs : app.elapsedMs;
    lane.v.dist = clamp(p.distance, 0, app.config.raceDistanceM);
    lane.v.speed = 0;
    if (track) track.triggerFinish(lane.index, p.color, rank);
    const d = lane.dom;
    if (d) {
      d.root.classList.remove('just-finished');
      void d.root.offsetWidth;
      d.root.classList.add('just-finished');
      window.setTimeout(() => d.root.classList.remove('just-finished'), 900);
    }
    showFinishStamp(p, rank, timeMs);
    addFinishFeed(p, rank, timeMs);
    sfx('finish');
    updateLaneLive();
    updateLeaderboard();
  }

  // ===================== 结果页 =====================
  function getResultList() {
    return app.players.slice().sort((a, b) => {
      const ra = a.rank > 0 ? a.rank : 999, rb = b.rank > 0 ? b.rank : 999;
      if (ra !== rb) return ra - rb;
      if (a.finished !== b.finished) return a.finished ? -1 : 1;
      if (Math.abs(b.distance - a.distance) > 0.001) return b.distance - a.distance;
      return a.lane - b.lane;
    });
  }
  function buildPodiumCol(col, rank, p) {
    col.replaceChildren();
    col.classList.toggle('is-ghost', !p);
    col.dataset.rank = String(rank);
    col.append(el('span', 'po-watermark', '0' + rank));
    const labels = rank === 1 ? { en: 'CHAMPION', cn: '冠军' } : rank === 2 ? { en: 'RUNNER-UP', cn: '亚军' } : { en: 'THIRD PLACE', cn: '季军' };
    if (!p) {
      const av = el('div', 'po-avatar');
      av.append(el('span', 'po-ghost-mark', '?'));
      const name = el('div', 'po-name', '虚位以待');
      const meta = el('div', 'po-meta');
      meta.append(el('span', '', '等待下一位骑手'));
      const tele = el('div', 'po-telemetry');
      tele.append(el('span', 'po-rate po-rate-ghost', '暂无频率数据'));
      const block = el('div', 'po-block');
      block.append(el('span', 'po-medal', String(rank)));
      const txt = el('div', 'po-block-txt');
      txt.append(el('span', 'po-label', labels.en), el('span', 'po-label-cn', '虚位以待'));
      block.append(txt);
      col.append(av, name, meta, tele, block);
      return;
    }
    const av = el('div', 'po-avatar');
    const canvas = el('canvas');
    const aw = rank === 1 ? 336 : 286, ah = rank === 1 ? 312 : 262;
    canvas.width = aw; canvas.height = ah;
    canvas.style.width = aw + 'px'; canvas.style.height = ah + 'px';
    av.append(canvas);
    if (rank === 1 && dom.tplCrown && dom.tplCrown.content && dom.tplCrown.content.firstElementChild) {
      av.append(dom.tplCrown.content.firstElementChild.cloneNode(true));
    }
    const name = el('div', 'po-name', p.name);
    const meta = el('div', 'po-meta');
    meta.append(el('span', 'po-lane', 'LANE ' + pad2(p.lane + 1)), el('i', 'po-meta-dot'));
    const res = el('span', 'po-result' + (p.finished ? '' : ' is-out'), resultText(p));
    meta.append(res);
    if (p.connected === false) { meta.append(el('i', 'po-meta-dot'), el('span', '', '离线')); }
    // v0.1.2：模式标签 + 原始均值/峰值频率（次/秒）
    const tele = el('div', 'po-telemetry');
    tele.append(makeModeTag(p.mode, 'po-mode'));
    const rateEl = el('span', 'po-rate');
    rateEl.append(document.createTextNode('均值 '), el('b', '', (Number(p.avgRate) || 0).toFixed(1)), document.createTextNode(' / 峰值 '), el('b', '', (Number(p.peakRate) || 0).toFixed(1)), document.createTextNode(' 次/秒'));
    tele.append(rateEl);
    const block = el('div', 'po-block');
    block.append(el('span', 'po-medal', String(rank)));
    const txt = el('div', 'po-block-txt');
    txt.append(el('span', 'po-label', labels.en), el('span', 'po-label-cn', labels.cn));
    block.append(txt);
    col.append(av, name, meta, tele, block);
    app.results.avatars.push({ canvas, w: aw, h: ah, color: p.color, lane: p.lane, rank });
  }
  function buildResults(list) {
    app.results.avatars = [];
    buildPodiumCol(dom.podium2, 2, list[1] || null);
    buildPodiumCol(dom.podium1, 1, list[0] || null);
    buildPodiumCol(dom.podium3, 3, list[2] || null);
    dom.boardList.replaceChildren();
    const cfg = app.config;
    list.forEach((p, idx) => {
      const rank = p.rank > 0 ? p.rank : idx + 1;
      const li = el('li', 'board-row');
      li.dataset.rank = String(rank);
      li.style.setProperty('--rc', p.color);
      li.append(el('span', 'br-rank', String(rank)));
      const col = el('i', 'br-color');
      li.append(col);
      // v0.1.2：姓名行（昵称 + 模式标签）与频率统计行（均值 / 峰值 次/秒）
      const who = el('div', 'br-who');
      const nameLine = el('div', 'br-name-line');
      nameLine.append(el('span', 'br-name', p.name), makeModeTag(p.mode, 'br-mode'));
      const tele = el('div', 'br-tele');
      tele.append(document.createTextNode('均值 '), el('b', '', (Number(p.avgRate) || 0).toFixed(1)), document.createTextNode(' / 峰值 '), el('b', '', (Number(p.peakRate) || 0).toFixed(1)), document.createTextNode(' 次/秒'));
      who.append(nameLine, tele);
      li.append(who);
      li.append(el('span', 'br-lane', 'L' + pad2(p.lane + 1)));
      li.append(el('span', 'br-result' + (p.finished ? '' : ' is-out'), resultText(p)));
      const tagText = p.connected === false ? (p.finished ? '离线' : '未完赛 · 离线') : (p.finished ? '冲线' : '未完赛');
      li.append(el('span', 'br-tag ' + (p.finished ? 'is-fin' : 'is-out') + (p.connected === false ? ' is-off' : ''), tagText));
      dom.boardList.append(li);
    });
    for (let r = list.length + 1; r <= LANE_COUNT; r += 1) {
      const li = el('li', 'board-row is-ghost');
      li.dataset.rank = String(r);
      li.append(el('span', 'br-rank', String(r)));
      li.append(el('i', 'br-color'));
      const who = el('div', 'br-who');
      const nameLine = el('div', 'br-name-line');
      nameLine.append(el('span', 'br-name', '虚位以待'));
      who.append(nameLine, el('div', 'br-tele', '—'));
      li.append(who);
      li.append(el('span', 'br-lane', '—'));
      li.append(el('span', 'br-result', '—'));
      li.append(el('span', 'br-tag', '—'));
      dom.boardList.append(li);
    }
    setText(dom.boardCount, '共 ' + list.length + ' 人 · ' + cfg.raceDistanceM + 'M');
    // 频率走势图（#rateChart / #rateChartLegend / #rateChartEmpty）
    renderRateTelemetry(list);
  }
  function ensureResults() {
    const list = getResultList();
    const sig = list.map((p) => [p.id, p.name, p.color, p.lane, p.rank, p.finished ? 1 : 0, p.finishTimeMs == null ? '-' : p.finishTimeMs, p.distance.toFixed(2), p.connected ? 1 : 0, p.mode, p.avgRate.toFixed(2), p.peakRate.toFixed(2), p.rateHistory.map((s) => s.t + ':' + s.rate).join(',')].join(':')).join('|');
    if (!app.results.open) {
      app.results.open = true;
      app.results.signature = sig;
      app.results.lastSec = -1;
      app.results.avatars = [];
      buildResults(list);
      dom.resultsResetBtn.classList.remove('is-busy');
      dom.results.classList.add('is-open');
      dom.results.setAttribute('aria-hidden', 'false');
      setText(dom.resultsEyebrow, 'ROUND ' + pad2(Math.max(1, app.round)) + ' · OFFICIAL RESULTS · 官方成绩');
      setText(dom.resultsChip, '第 ' + app.round + ' 轮 · ' + list.length + ' 名选手');
      setText(dom.resultsDist, 'SHAKE RUSH · ' + app.config.raceDistanceM + 'M TURF SPRINT');
      setText(dom.autoNextRound, 'ROUND ' + pad2(app.round + 1));
      measureLb();
    } else if (sig !== app.results.signature) {
      app.results.signature = sig;
      dom.results.classList.add('no-anim');
      buildResults(list);
      setText(dom.resultsChip, '第 ' + app.round + ' 轮 · ' + list.length + ' 名选手');
      requestAnimationFrame(() => dom.results.classList.remove('no-anim'));
    }
  }
  function closeResults() {
    const wasOpen = app.results.open || dom.results.classList.contains('is-open');
    app.results.open = false;
    app.results.avatars = [];
    app.results.signature = '';
    dom.results.classList.remove('is-open', 'no-anim');
    dom.results.setAttribute('aria-hidden', 'true');
    dom.resultsResetBtn.classList.remove('is-busy');
    // 新一轮 / 回大厅时清空重置走势图
    if (wasOpen || app.results.chartList) resetRateTelemetry();
  }

  // ===================== 结算频率走势（#rateChart / 图例 / 空态） =====================
  function renderRateTelemetry(list) {
    app.results.chartList = list.map((p) => ({
      id: p.id, name: p.name, color: p.color, lane: p.lane, rank: p.rank, mode: p.mode,
      rateHistory: p.rateHistory.map((s) => ({ t: s.t, rate: s.rate })),
      avgRate: p.avgRate, peakRate: p.peakRate, finished: p.finished,
    }));
    buildRateLegend(list);
    drawRateChart(list);
  }

  function buildRateLegend(list) {
    dom.rateChartLegend.replaceChildren();
    const sorted = list.slice().sort((a, b) => ((a.rank > 0 ? a.rank : 99) - (b.rank > 0 ? b.rank : 99)) || (a.lane - b.lane));
    for (const p of sorted) {
      const item = el('div', 'leg-item');
      item.dataset.lane = String(p.lane);
      item.dataset.mode = normMode(p.mode);
      item.style.setProperty('--pc', HEX_RE.test(p.color) ? p.color : '#FF6A3D');
      item.append(el('i', 'leg-swatch'));
      item.append(el('span', 'leg-rank', p.rank > 0 ? String(p.rank) : '–'));
      item.append(el('span', 'leg-name', p.name));
      item.append(makeModeTag(p.mode, 'leg-mode'));
      const rate = el('span', 'leg-rate');
      if (p.rateHistory.length) {
        rate.append(document.createTextNode('均值 '), el('b', '', (Number(p.avgRate) || 0).toFixed(1)), document.createTextNode(' / 峰值 '), el('b', '', (Number(p.peakRate) || 0).toFixed(1)), document.createTextNode(' 次/秒'));
      } else {
        rate.append(document.createTextNode('暂无采样'));
        item.classList.add('is-nodata');
      }
      item.append(rate);
      dom.rateChartLegend.append(item);
    }
  }

  function drawRateChart(list) {
    if (!dom.rateChart || !window.ScreenRateChart) return;
    const wrap = dom.rateChartWrap;
    const w = Math.max(240, Math.round(wrap.clientWidth || 1000));
    const h = Math.max(100, Math.round(wrap.clientHeight || 210));
    const res = window.ScreenRateChart.draw(dom.rateChart, {
      width: w, height: h, quality: clamp(app.pixelQuality, 1, 2),
      players: list, fullRates: app.config.modeFullRates, durationMs: app.config.raceDurationMs,
    });
    const has = res.seriesCount > 0;
    dom.rateChart.style.width = w + 'px';
    dom.rateChart.style.height = h + 'px';
    dom.rateChart.dataset.seriesCount = String(res.seriesCount);
    dom.rateChart.dataset.playerCount = String(list.length);
    dom.rateChart.dataset.xMax = String(Math.round(res.xMax));
    dom.rateChart.dataset.allZero = res.allZero ? 'true' : 'false';
    if (has) dom.rateChart.removeAttribute('hidden'); else dom.rateChart.setAttribute('hidden', '');
    if (has) dom.rateChartEmpty.setAttribute('hidden', ''); else dom.rateChartEmpty.removeAttribute('hidden');
    const fr = app.config.modeFullRates;
    setText(dom.rateChartNote, list.length === 0
      ? '本轮暂无选手数据'
      : (has
        ? '节奏强度 0–100% · 按各模式满速归一化（连点 ' + Number(fr.tap) + ' / 摇一摇 ' + Number(fr.shake) + ' 次/秒 = 100%）· 原始均值 / 峰值见领奖台、图例与成绩单'
        : '本轮未采集到频率样本'));
  }

  /** 调试 / 边界自测入口：直接以给定玩家列表渲染走势图（不影响实时状态机） */
  function debugShowTelemetry(players) {
    const list = (Array.isArray(players) ? players : []).map((p, i) => ({
      id: 'dbg' + i,
      name: p && p.name ? String(p.name) : '选手',
      color: p && typeof p.color === 'string' && HEX_RE.test(p.color) ? p.color : app.config.laneColors[i % LANE_COUNT],
      lane: p && Number.isFinite(Number(p.lane)) ? Number(p.lane) : i,
      rank: p && Number.isFinite(Number(p.rank)) ? Number(p.rank) : 0,
      mode: normMode(p && p.mode),
      rateHistory: p && Array.isArray(p.rateHistory) ? p.rateHistory.map((s) => ({ t: Number(s && s.t) || 0, rate: Math.max(0, Number(s && s.rate) || 0) })) : [],
      avgRate: Number(p && p.avgRate) || 0,
      peakRate: Number(p && p.peakRate) || 0,
      finished: !!(p && p.finished),
    }));
    app.results.chartList = list;
    buildRateLegend(list);
    drawRateChart(list);
    return {
      seriesCount: dom.rateChart.dataset.seriesCount, playerCount: dom.rateChart.dataset.playerCount, xMax: dom.rateChart.dataset.xMax, allZero: dom.rateChart.dataset.allZero,
      canvasHidden: dom.rateChart.hidden, emptyHidden: dom.rateChartEmpty.hidden, legendCount: dom.rateChartLegend.children.length, note: dom.rateChartNote.textContent,
    };
  }

  function resetRateTelemetry() {
    app.results.chartList = null;
    dom.rateChartLegend.replaceChildren();
    dom.rateChart.removeAttribute('data-series-count');
    dom.rateChart.setAttribute('hidden', '');
    dom.rateChartEmpty.removeAttribute('hidden');
    try {
      const rctx = dom.rateChart.getContext('2d');
      rctx.setTransform(1, 0, 0, 1, 0, 0);
      rctx.clearRect(0, 0, dom.rateChart.width, dom.rateChart.height);
    } catch (err) { /* 忽略 */ }
  }
  function launchConfetti() {
    if (!confetti) return;
    const cols = app.config.laneColors.slice();
    cols.push('#FFD86B', '#FFFFFF');
    confetti.burst(150, 1070, 80, -Math.PI / 2 + 0.42, 980, 2200, cols);
    confetti.burst(1770, 1070, 80, -Math.PI / 2 - 0.42, 980, 2200, cols);
    confetti.burst(960, 1070, 60, -Math.PI / 2, 780, 1900, cols);
  }

  // ===================== 阶段 / 计时 =====================
  function setTimerRemaining(phase, rem) {
    const cfg = app.config;
    const totalMs = phase === 'countdown' ? cfg.countdownMs : phase === 'racing' ? cfg.raceDurationMs : phase === 'finished' ? cfg.resultMs : 1;
    const r = Math.max(0, Number(rem) || 0);
    app.timer = { endsAt: performance.now() + r, totalMs, remMs: r };
  }
  function fallbackRemaining(phase) {
    const cfg = app.config;
    if (phase === 'countdown') return cfg.countdownMs;
    if (phase === 'racing') return cfg.raceDurationMs;
    if (phase === 'finished') return cfg.resultMs;
    return 0;
  }
  function firstFinishedPlayer() {
    let best = null;
    for (const p of app.players) {
      if (!p.finished) continue;
      if (!best || (p.finishTimeMs != null && best.finishTimeMs != null && p.finishTimeMs < best.finishTimeMs) || (best.finishTimeMs == null && p.finishTimeMs != null) || (p.finishTimeMs === best.finishTimeMs && (p.rank || 99) < (best.rank || 99))) best = p;
    }
    return best;
  }
  function setClosing(on, silent) {
    on = !!on && app.phase === 'racing';
    if (app.closing === on) {
      if (on) updateClosingFirstText();
      return;
    }
    app.closing = on;
    dom.closingBanner.hidden = !on;
    dom.stage.dataset.closing = on ? 'true' : 'false';
    if (on) {
      updateClosingFirstText();
      app.lastClosingSec = -1;
      if (!silent) sfx('closing');
    }
  }
  function updateClosingFirstText() {
    const fin = firstFinishedPlayer();
    if (fin) setText(dom.closingFirst, '首名：' + fin.name + ' · 冲线 ' + formatTime(fin.finishTimeMs == null ? 0 : fin.finishTimeMs) + ' · 未完赛选手继续冲刺，窗口结束后按距离排名');
    else setText(dom.closingFirst, '未完赛选手继续冲刺，窗口结束后按距离排名');
  }

  function reconcilePlayers(players, opts) {
    const byLane = new Map();
    for (const p of players) byLane.set(p.lane, p);
    const newIds = [];
    for (let i = 0; i < LANE_COUNT; i += 1) {
      const lane = app.lanes[i];
      const raw = byLane.get(i) || null;
      if (!raw) {
        if (lane.player) { lane.player = null; lane.v.dist = 0; lane.v.speed = 0; lane.color = app.config.laneColors[i]; lane._finishFxSent = false; }
        continue;
      }
      const prev = lane.player;
      const isNew = !prev || prev.id !== raw.id;
      if (isNew) {
        raw._fxDone = raw.finished === true;
        if (prev) lane._finishFxSent = false;
        newIds.push(raw.id);
        lane.color = raw.color;
        if (opts.snap && (opts.phase === 'racing' || opts.phase === 'finished')) {
          lane.v.dist = clamp(raw.distance, 0, app.config.raceDistanceM);
          lane.v.speed = opts.phase === 'racing' && !raw.finished ? clamp(raw.speed, 0, 1.2) : 0;
        } else {
          lane.v.dist = 0; lane.v.speed = 0;
        }
      } else {
        raw._fxDone = raw.finished === true;
        if (opts.phase === 'racing' && !opts.snap && raw.finished && !prev.finished) raw._fxDone = false;
        lane.color = raw.color;
        if (opts.snap) {
          lane.v.dist = opts.phase === 'racing' || opts.phase === 'finished' ? clamp(raw.distance, 0, app.config.raceDistanceM) : 0;
          lane.v.speed = opts.phase === 'racing' && !raw.finished ? clamp(raw.speed, 0, 1.2) : 0;
        }
      }
      lane.player = raw;
      if (opts.phase === 'lobby' || opts.phase === 'countdown') { lane.v.dist = 0; lane.v.speed = 0; }
    }
    return newIds;
  }

  function enterPhase(prev, next, opts) {
    const instant = opts.instant === true;
    clearTimeout(app.goTimer);
    dom.goFlash.classList.remove('is-on');
    app.startPending = false; app.resetPending = false;
    clearTimeout(app.startPendingTimer); clearTimeout(app.resetPendingTimer);
    setResetButtonsBusy(false);
    appsClosingReset();
    if (next !== 'finished') closeResults();
    if (next === 'lobby' || next === 'countdown') {
      dom.countdownOverlay.hidden = next !== 'countdown';
      clearFinishFx();
      clearToasts();
      if (confetti) confetti.clear();
      if (audio) audio.setHoof(0);
      app.elapsedMs = 0; app.elapsedStamp = performance.now();
      app.lastCdDigit = 0; app.cdLightsOn = -1; app.lastClosingSec = -1; app.urgent = false;
      for (const lane of app.lanes) { lane.v.dist = 0; lane.v.speed = 0; }
      if (next === 'countdown') {
        setText(dom.cdDigit, '3');
        if (dom.cdRing) dom.cdRing.style.strokeDashoffset = '0';
        updateCdLights(3);
      }
    } else if (next === 'racing') {
      dom.countdownOverlay.hidden = true;
      dom.goFlash.classList.remove('is-on');
      void dom.goFlash.offsetWidth;
      if (!instant) {
        dom.goFlash.classList.add('is-on');
        app.goTimer = window.setTimeout(() => dom.goFlash.classList.remove('is-on'), 1200);
      }
      if (!instant && !opts.silent) sfx('go');
    } else if (next === 'finished') {
      dom.countdownOverlay.hidden = true;
      dom.goFlash.classList.remove('is-on');
      clearFinishFx();
      if (audio) audio.setHoof(0);
      app.urgent = false;
      if (!instant && !opts.silent) { sfx('fanfare'); launchConfetti(); }
    }
    app.clockMode = '';
    if (track) track.setPhase(prev, next, { instant });
    dom.stage.dataset.phase = next;
    if (next !== 'lobby') measureLb();
  }
  function appsClosingReset() {
    app.closing = false;
    dom.closingBanner.hidden = true;
    dom.stage.dataset.closing = 'false';
  }

  function refreshHeader() {
    const phase = app.phase;
    dom.stage.dataset.phase = phase;
    const roundShown = phase === 'lobby' ? app.round + 1 : Math.max(1, app.round);
    setText(dom.rcRound, 'ROUND ' + pad2(Math.max(1, roundShown)));
    setText(dom.arenaRound, 'ROUND ' + pad2(Math.max(1, roundShown)));
    setText(dom.heroRound, String(Math.max(1, roundShown)));
    setText(dom.lbSub, 'ROUND ' + pad2(Math.max(1, roundShown)) + ' · ' + app.config.raceDistanceM + 'M TURF SPRINT');
    const tickerRound = 'ROUND ' + pad2(Math.max(1, roundShown));
    setText(dom.tickerRound, tickerRound);
    setText(dom.tickerRound2, tickerRound);
  }

  function updateHostTexts() {
    const phase = app.phase;
    const ready = app.players.filter((p) => p.connected !== false).length;
    const canStart = phase === 'lobby' && ready > 0 && !app.startPending;
    const wantDisabled = !canStart;
    if (dom.startBtn.disabled !== wantDisabled) dom.startBtn.disabled = wantDisabled;
    dom.startBtn.classList.toggle('is-busy', app.startPending);
    setText(dom.startBtnLabel, app.startPending ? '正在开闸…' : '开闸起跑');
    setText(dom.startBtnSub, ready > 0 ? ready + ' 位骑手已就位 · 点击或按 Enter 开闸' : '等待选手扫码入闸');
    setText(dom.hostRound, '下一轮 · 第 ' + pad2(app.round + 1) + ' 轮');
  }

  function refreshAllUI(options) {
    const opts = options || {};
    refreshHeader();
    applyConfigTexts();
    updateJoinCount();
    updateHostTexts();
    for (const lane of app.lanes) syncLaneIdentity(lane);
    updateLaneLive();
    ensureLbCards();
    updateLeaderboard();
    updateMiniDotsNow();
    if (app.phase === 'finished') ensureResults();
    if (app.phase === 'lobby' && opts.joined && app.sfxAllowed) sfx('join');
    if (opts.joined && app.players.length) {
      const last = app.players[app.players.length - 1];
      pushToast({ title: '选手入闸', name: last.name, sub: '第 ' + pad2(last.lane + 1) + ' 赛道 · ' + modeLabel(last.mode), color: last.color, ttl: 2600, group: 'join' });
    }
  }

  function applyState(rawState, opts) {
    if (!rawState || typeof rawState !== 'object') return;
    const phase = PHASES.indexOf(rawState.phase) !== -1 ? rawState.phase : 'lobby';
    const prevPhase = app.phase;
    const wasOpen = app.hasAppliedState;
    const serverTime = Number.isFinite(Number(opts.serverTime)) ? Number(opts.serverTime) : Date.now();
    const round = Number.isFinite(Number(rawState.round)) ? Math.max(0, Number(rawState.round) | 0) : app.round;
    const players = normalizePlayers(rawState.players);
    const prevIds = new Set();
    for (const p of app.players) prevIds.add(p.id);
    const firstEver = !app.hasAppliedState;
    const silent = opts.silent === true || firstEver;
    const phaseEndsAt = Number(rawState.phaseEndsAt);
    const rem = phase === 'lobby' ? 0 : (Number.isFinite(phaseEndsAt) ? Math.max(0, phaseEndsAt - serverTime) : fallbackRemaining(phase));
    const closing = phase === 'racing' && rawState.closing === true;
    app.phase = phase;
    app.round = round;
    app.players = players;
    app.lastStateTime = Math.max(app.lastStateTime, serverTime);
    if (prevPhase !== phase || opts.snap) {
      app.lastTickTime = serverTime;
      if (phase === 'countdown' || phase === 'racing') app.elapsedStamp = performance.now();
    }
    setTimerRemaining(phase, rem);
    if (phase === 'racing') {
      const el = Number(rawState.elapsedMs);
      app.elapsedMs = Number.isFinite(el) ? clamp(el, 0, app.config.raceDurationMs) : 0;
      app.elapsedStamp = performance.now();
    } else {
      app.elapsedMs = 0; app.elapsedStamp = performance.now();
    }
    const newIds = reconcilePlayers(players, { snap: opts.snap === true || firstEver, phase });
    if (prevPhase !== phase || firstEver) {
      enterPhase(prevPhase, phase, { instant: opts.snap === true || firstEver, silent });
    }
    app.sfxAllowed = !silent;
    if (phase === 'racing') {
      setClosing(closing, silent);
      for (const lane of app.lanes) {
        const p = lane.player;
        if (p && p.finished && !p._fxDone) handleFinish(lane, p);
      }
    } else if (app.closing) {
      appsClosingReset();
    }
    if (phase === 'finished') ensureResults();
    else if (app.results.open) closeResults();
    app.hasAppliedState = true;
    const joined = newIds.filter((id) => !prevIds.has(id)).length > 0 && wasOpen && !silent && phase === 'lobby';
    refreshAllUI({ joined });
    if (phase === 'racing' && rawState.closing === true) updateClock(performance.now());
  }

  function handleWelcome(msg) {
    app.config = normalizeConfig(msg.config);
    app.lastTickTime = -Infinity;
    app.lastStateTime = -Infinity;
    app.everOnline = true;
    app.hasAppliedState = false;
    app.reconnectAttempt = 0;
    app.closing = false;
    dom.closingBanner.hidden = true;
    dom.stage.dataset.closing = 'false';
    app.results.signature = '';
    if (app.netState !== 'online') setNetState('online');
    applyConfigTexts();
    applyState(msg.state, { serverTime: Number(msg.serverTime) || Date.now(), snap: true, silent: true });
  }

  function handleState(msg) {
    if (!msg || typeof msg !== 'object') return;
    app.everOnline = true;
    if (app.netState !== 'online') setNetState('online');
    const st = Number(msg.serverTime);
    if (Number.isFinite(st) && st < app.lastStateTime) return;
    applyState(msg.state, { serverTime: Number.isFinite(st) ? st : Date.now(), snap: false, silent: false });
  }

  function applyTick(msg) {
    if (!msg || typeof msg !== 'object') return;
    const phase = app.phase;
    if (phase !== 'countdown' && phase !== 'racing') return;
    if (msg.phase !== phase) return;
    const st = Number(msg.serverTime);
    if (!Number.isFinite(st) || st < app.lastTickTime) return;
    app.lastTickTime = st;
    const rem = Math.max(0, Number(msg.remainingMs) || 0);
    app.timer.endsAt = performance.now() + rem;
    app.timer.remMs = rem;
    const pe = Number(msg.phaseEndsAt);
    if (Number.isFinite(pe)) app.timer.phaseEndsAt = pe;
    if (phase === 'countdown') return;
    const el = Number(msg.elapsedMs);
    if (Number.isFinite(el)) { app.elapsedMs = clamp(el, 0, app.config.raceDurationMs); app.elapsedStamp = performance.now(); }
    const closingNow = msg.closing === true;
    if (closingNow !== app.closing) setClosing(closingNow, !app.sfxAllowed);
    if (!Array.isArray(msg.players)) return;
    const byId = new Map();
    for (const p of app.players) byId.set(p.id, p);
    const laneById = new Map();
    for (const lane of app.lanes) if (lane.player) laneById.set(lane.player.id, lane);
    const cfg = app.config;
    for (const tp of msg.players) {
      if (!tp || typeof tp !== 'object') continue;
      const p = byId.get(tp.id);
      if (!p) continue;
      if (Number.isFinite(Number(tp.distance))) p.distance = clamp(Number(tp.distance), 0, cfg.raceDistanceM);
      if (Number.isFinite(Number(tp.speed))) p.speed = clamp(Number(tp.speed), 0, 2);
      if (tp.mode === 'tap' || tp.mode === 'shake') p.mode = tp.mode;
      if (Number.isFinite(Number(tp.rate))) p.rate = clamp(Number(tp.rate), 0, fullRateOf(p.mode, cfg));
      if (Number.isFinite(Number(tp.rank)) && Number(tp.rank) > 0) p.rank = Math.floor(Number(tp.rank));
      const nowFinished = tp.finished === true;
      if (nowFinished) {
        const ft = Number(tp.finishTimeMs);
        if (Number.isFinite(ft)) p.finishTimeMs = Math.max(0, Math.round(ft));
        else if (p.finishTimeMs == null) p.finishTimeMs = Math.max(0, Math.round(app.elapsedMs));
        p.finished = true;
        p.speed = 0; p.rate = 0;
        const lane = laneById.get(p.id);
        if (lane) { lane.v.dist = cfg.raceDistanceM; }
        const lane2 = laneById.get(p.id);
        if (lane2 && !p._fxDone) handleFinish(lane2, p);
      } else {
        p.finished = false;
        p.finishTimeMs = null;
      }
    }
  }

  // ===================== 网络层：连接 / 重连 / 心跳 =====================
  function wsUrl() {
    return (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws';
  }
  function sendRaw(obj) {
    if (!app.ws || app.ws.readyState !== 1) return false;
    try { app.ws.send(JSON.stringify(obj)); return true; } catch (err) { return false; }
  }
  function detachSocket(socket) {
    socket.onopen = null; socket.onmessage = null; socket.onclose = null; socket.onerror = null;
  }
  function pingNow() {
    if (!app.wsOpen) return;
    const t = ++app.pingSeq;
    app.pings.set(t, performance.now());
    if (app.pings.size > 12) app.pings.delete(app.pings.keys().next().value);
    sendRaw({ type: 'ping', t });
  }
  function handlePong(msg) {
    const sent = app.pings.get(msg.t);
    if (sent === undefined) return;
    app.pings.delete(msg.t);
    app.latency = Math.max(0, performance.now() - sent);
    renderNet();
  }
  function scheduleReconnect() {
    if (app.reconnectTimer) return;
    const attempt = app.reconnectAttempt;
    app.reconnectAttempt = Math.min(attempt + 1, 12);
    const base = Math.min(4000, 500 * Math.pow(2, attempt));
    const delay = base + Math.random() * 280;
    setNetState('offline');
    app.reconnectTimer = window.setTimeout(() => { app.reconnectTimer = 0; connect(); }, delay);
  }
  function connect() {
    clearTimeout(app.reconnectTimer);
    app.reconnectTimer = 0;
    if (app.ws) { const old = app.ws; app.ws = null; detachSocket(old); try { old.close(); } catch (err) { /* 忽略 */ } }
    app.wsOpen = false;
    if (!app.everOnline) setNetState('connecting');
    let socket;
    try { socket = new WebSocket(wsUrl()); } catch (err) { scheduleReconnect(); return; }
    app.ws = socket;
    socket.onopen = () => {
      if (app.ws !== socket) return;
      app.wsOpen = true;
      app.reconnectAttempt = 0;
      sendRaw({ type: 'screen:hello' });
      app.pingSeq = 0; app.pings.clear();
      pingNow();
      clearInterval(app.pingTimer);
      app.pingTimer = setInterval(pingNow, 5000);
    };
    socket.onmessage = (ev) => { if (app.ws !== socket) return; handleRawMessage(ev.data); };
    socket.onclose = () => {
      if (app.ws !== socket) return;
      app.ws = null; app.wsOpen = false;
      clearInterval(app.pingTimer); app.pingTimer = 0;
      app.pings.clear();
      scheduleReconnect();
    };
    socket.onerror = () => { /* 统一交给 onclose 处理 */ };
  }
  function handleRawMessage(data) {
    let msg;
    try { msg = JSON.parse(typeof data === 'string' ? data : String(data)); } catch (err) { return; }
    if (!msg || typeof msg !== 'object') return;
    switch (msg.type) {
      case 'welcome': handleWelcome(msg); break;
      case 'state': handleState(msg); break;
      case 'tick': applyTick(msg); break;
      case 'pong': handlePong(msg); break;
      case 'error': handleServerError(msg); break;
      default: break;
    }
  }

  // ===================== 主持人操作 =====================
  function flashHostMsg(text) {
    setText(dom.hostMsg, text);
    clearTimeout(app.hostMsgTimer);
    app.hostMsgTimer = window.setTimeout(() => { if (dom.hostMsg.textContent === text) dom.hostMsg.textContent = ''; }, 3600);
  }
  function setResetButtonsBusy(busy) {
    if (dom.resetBtnRace) dom.resetBtnRace.classList.toggle('is-busy', busy);
    if (dom.resultsResetBtn) dom.resultsResetBtn.classList.toggle('is-busy', busy);
  }
  function requestStart() {
    if (app.phase !== 'lobby' || app.startPending) return;
    const ready = app.players.filter((p) => p.connected !== false).length;
    if (ready <= 0) { flashHostMsg('还没有选手入闸，先让大家扫码吧'); if (app.soundOn) sfx('error'); return; }
    if (!app.wsOpen) { flashHostMsg('连接断开，正在重连，请稍后再试'); return; }
    if (!sendRaw({ type: 'host:start' })) { flashHostMsg('指令发送失败，请重试'); return; }
    setText(dom.hostMsg, '');
    app.startPending = true;
    sfx('ui');
    clearTimeout(app.startPendingTimer);
    app.startPendingTimer = window.setTimeout(() => {
      if (app.startPending && app.phase === 'lobby') { app.startPending = false; updateHostTexts(); }
    }, 1500);
    updateHostTexts();
  }
  function requestReset() {
    if (app.phase === 'lobby' || app.resetPending) return;
    if (!app.wsOpen) { pushToast({ title: '连接断开，正在重连，请稍后再试', color: '#FF6A5A', ttl: 2400 }); return; }
    if (!sendRaw({ type: 'host:reset' })) return;
    app.resetPending = true;
    sfx('ui');
    setResetButtonsBusy(true);
    clearTimeout(app.resetPendingTimer);
    app.resetPendingTimer = window.setTimeout(() => {
      if (app.resetPending && app.phase !== 'lobby') { app.resetPending = false; setResetButtonsBusy(false); }
    }, 1800);
  }
  function handleServerError(msg) {
    const code = typeof msg.code === 'string' ? msg.code : '';
    const message = typeof msg.message === 'string' && msg.message ? msg.message : '操作未生效，请稍后重试';
    app.startPending = false; app.resetPending = false;
    setResetButtonsBusy(false);
    if (app.phase === 'lobby') flashHostMsg(message);
    pushToast({ title: message, sub: code, color: '#FF6A5A', ttl: code === 'RATE_LIMITED' ? 1600 : 3000 });
    if (app.soundOn) sfx('error');
    updateHostTexts();
  }
  function onKeyDown(e) {
    const t = e.target;
    const tag = t && t.tagName ? String(t.tagName).toLowerCase() : '';
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || (t && t.isContentEditable)) return;
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    const key = e.key;
    if (key === 'Enter' || key === ' ' || key === 'Spacebar' || key === 'Space') {
      if (app.phase === 'lobby') { e.preventDefault(); requestStart(); }
    } else if (key === 'r' || key === 'R') {
      e.preventDefault();
      requestReset();
    }
  }
  async function toggleSound() {
    if (!audio) return;
    if (!app.soundOn) {
      const ok = await audio.enable();
      if (!ok) { setText(dom.soundLabel, '音效不可用'); window.setTimeout(() => { if (!app.soundOn) setText(dom.soundLabel, '音效 关'); }, 1800); return; }
      app.soundOn = true;
      dom.soundBtn.classList.add('is-on');
      dom.soundBtn.setAttribute('aria-pressed', 'true');
      setText(dom.soundLabel, '音效 开');
      sfx('ui');
    } else {
      audio.disable();
      app.soundOn = false;
      dom.soundBtn.classList.remove('is-on');
      dom.soundBtn.setAttribute('aria-pressed', 'false');
      setText(dom.soundLabel, '音效 关');
    }
  }
  function toggleFullscreen() {
    try {
      if (!document.fullscreenElement) {
        if (dom.stage.requestFullscreen) { const p = dom.stage.requestFullscreen(); if (p && typeof p.catch === 'function') p.catch(() => {}); }
      } else if (document.exitFullscreen) {
        const p = document.exitFullscreen(); if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    } catch (err) { /* 忽略：不支持全屏时保持窗口模式 */ }
  }

  // ===================== 时钟 / 倒计时 / 收尾窗口 =====================
  function updateCdLights(onCount) {
    const n = clamp(onCount | 0, 0, 5);
    if (app.cdLightsOn === n) return;
    app.cdLightsOn = n;
    dom.cdLights.forEach((li, i) => li.classList.toggle('on', i < n));
  }
  function setClockMode(mode) {
    if (app.clockMode === mode) return;
    app.clockMode = mode;
    dom.raceClock.dataset.mode = mode;
    let label = '等待开赛', unit = 'STANDBY';
    if (mode === 'countdown') { label = '倒计时'; unit = 'START'; }
    else if (mode === 'racing') { label = '比赛用时'; unit = 'ELAPSED'; }
    else if (mode === 'closing') { label = '收尾冲刺'; unit = 'ELAPSED'; }
    else if (mode === 'finished') { label = '官方成绩'; unit = 'OFFICIAL'; }
    setText(dom.rcLabel, label);
    setText(dom.rcUnit, unit);
    const liveMode = mode === 'countdown' ? 'countdown' : mode === 'racing' ? 'racing' : mode === 'closing' ? 'closing' : mode === 'finished' ? 'finished' : 'lobby';
    dom.liveChip.dataset.mode = liveMode;
    dom.lbLive.dataset.mode = liveMode;
    const chip = liveMode === 'countdown' ? 'READY' : liveMode === 'racing' ? 'LIVE' : liveMode === 'closing' ? 'CLOSING' : liveMode === 'finished' ? 'FINAL' : 'LOBBY';
    setText(dom.liveChipText, chip);
    setText(dom.lbLiveText, chip);
    const note = liveMode === 'closing' ? '收尾窗口开启 · 未完赛选手按距离排名' : '按名次实时排序 · 冲线看时间 / 未完赛看距离';
    setText(dom.lbNote, note);
  }

  function updateClock(now) {
    const phase = app.phase, cfg = app.config;
    const mode = phase === 'racing' && app.closing ? 'closing' : phase;
    setClockMode(mode);
    const clock = dom.raceClock;
    if (phase === 'lobby') {
      setText(dom.rcDigits, '00:00.00');
      dom.rcBar.style.transform = 'scaleX(0)';
      setText(dom.rcRemain, (cfg.raceDurationMs / 1000).toFixed(1));
      return;
    }
    if (phase === 'countdown') {
      const rem = Math.max(0, app.timer.endsAt - now);
      const total = app.timer.totalMs || cfg.countdownMs;
      const maxSec = Math.max(1, Math.ceil(total / 1000));
      const n = clamp(Math.ceil(rem / 1000), 1, maxSec);
      setText(dom.rcDigits, String(n));
      setText(dom.rcRemain, (rem / 1000).toFixed(1));
      dom.rcBar.style.transform = 'scaleX(' + clamp(rem / total, 0, 1).toFixed(4) + ')';
      setText(dom.cdDigit, String(n));
      if (n !== app.lastCdDigit) {
        app.lastCdDigit = n;
        if (dom.cdDigit.animate) {
          try { dom.cdDigit.animate([{ transform: 'scale(1.5) rotate(-4deg)', opacity: 0.2 }, { transform: 'scale(1) rotate(0deg)', opacity: 1 }], { duration: 460, easing: 'cubic-bezier(0.16, 1.2, 0.3, 1)' }); } catch (err) { /* 忽略 */ }
        }
        updateCdLights(6 - n);
        sfx('tick');
      }
      if (dom.cdRing) dom.cdRing.style.strokeDashoffset = String(CD_RING_C * (1 - clamp(rem / total, 0, 1)));
      return;
    }
    if (phase === 'racing') {
      const nowPerf = performance.now();
      const elapsed = clamp(app.elapsedMs + (nowPerf - app.elapsedStamp), 0, cfg.raceDurationMs);
      setText(dom.rcDigits, formatTime(elapsed));
      const rem = Math.max(0, app.timer.endsAt - performance.now());
      if (app.closing) {
        const winMs = Math.max(1, cfg.finishWindowMs);
        const sec = clamp(rem / 1000, 0, Math.max(cfg.finishWindowMs / 1000, 5));
        setText(dom.closingSec, sec.toFixed(1));
        setText(dom.closingBannerSec, sec.toFixed(1));
        dom.rcBar.style.transform = 'scaleX(' + clamp(rem / winMs, 0, 1).toFixed(4) + ')';
        const whole = Math.ceil(rem / 1000);
        if (whole !== app.lastClosingSec) {
          app.lastClosingSec = whole;
          if (whole <= 3 && whole > 0) sfx('final');
        }
      } else {
        setText(dom.rcRemain, (rem / 1000).toFixed(1));
        dom.rcBar.style.transform = 'scaleX(' + clamp(rem / (cfg.raceDurationMs || 1), 0, 1).toFixed(4) + ')';
        const urgent = rem <= 5000 && rem > 0;
        if (urgent !== app.urgent) { app.urgent = urgent; dom.clockRem.classList.toggle('is-urgent', urgent); }
      }
      return;
    }
    // finished
    const rem = Math.max(0, app.timer.endsAt - now);
    const fin = firstFinishedPlayer();
    setText(dom.rcDigits, fin ? formatTime(fin.finishTimeMs == null ? 0 : fin.finishTimeMs) : '--:--.--');
    setText(dom.rcRemain, (rem / 1000).toFixed(1));
    dom.rcBar.style.transform = 'scaleX(' + clamp(rem / (app.timer.totalMs || cfg.resultMs), 0, 1).toFixed(4) + ')';
  }

  // ===================== 迷你赛道（全程 200M + 镜头窗口） =====================
  function buildMiniDots() {
    dom.miniDots.replaceChildren();
    app.miniDots = [];
    for (let i = 0; i < LANE_COUNT; i += 1) {
      const dot = el('i', 'mini-dot');
      dot.style.top = (19 + (i - 3.5) * 1.9).toFixed(2) + 'px';
      dot.hidden = true;
      dom.miniDots.append(dot);
      app.miniDots.push(dot);
    }
  }
  function updateMiniDotsNow() {
    const cfg = app.config, raceDist = Math.max(1, cfg.raceDistanceM);
    for (let i = 0; i < LANE_COUNT; i += 1) {
      const lane = app.lanes[i], dot = app.miniDots[i];
      if (!dot) continue;
      const p = lane.player;
      if (!p) { if (!dot.hidden) dot.hidden = true; continue; }
      if (dot.hidden) dot.hidden = false;
      if (dot._color !== p.color) { dot._color = p.color; dot.style.background = p.color; }
      const pct = clamp(lane.v.dist / raceDist, 0, 1) * 100;
      dot.style.left = pct.toFixed(2) + '%';
      const fin = p.finished === true;
      if (dot._fin !== fin) { dot._fin = fin; dot.classList.toggle('is-fin', fin); }
    }
    if (track) {
      const cam = track.getCamera();
      const l = clamp(cam.leftM, 0, raceDist);
      const r = clamp(cam.leftM + cam.viewM, 0, raceDist);
      dom.miniCam.style.left = ((l / raceDist) * 100).toFixed(2) + '%';
      dom.miniCam.style.width = Math.max(2, ((r - l) / raceDist) * 100).toFixed(2) + '%';
    }
  }

  // ===================== 每帧更新与渲染 =====================
  function updateScene(dt) {
    const phase = app.phase, raceDist = app.config.raceDistanceM;
    const kDist = 1 - Math.exp(-dt * 20);
    const kSpeed = 1 - Math.exp(-dt * 13);
    for (const lane of app.lanes) {
      const p = lane.player;
      if (!p) { lane.v.dist = 0; lane.v.speed = 0; continue; }
      if (phase === 'lobby' || phase === 'countdown') {
        lane.v.dist += (0 - lane.v.dist) * Math.min(1, dt * 18);
        if (lane.v.dist < 0.01) lane.v.dist = 0;
        lane.v.speed += (0 - lane.v.speed) * Math.min(1, dt * 14);
      } else if (phase === 'racing') {
        if (p.finished) {
          lane.v.dist = raceDist;
          lane.v.speed += (0 - lane.v.speed) * (1 - Math.exp(-dt * 10));
        } else {
          const target = clamp(p.distance, 0, raceDist);
          lane.v.dist += (target - lane.v.dist) * kDist;
          if (Math.abs(target - lane.v.dist) < 0.004) lane.v.dist = target;
          if (lane.v.dist > raceDist) lane.v.dist = raceDist;
          if (lane.v.dist < 0) lane.v.dist = 0;
          const ts = p.connected === false ? 0 : clamp(p.speed, 0, 1.1);
          lane.v.speed += (ts - lane.v.speed) * kSpeed;
          if (lane.v.speed < 0.002) lane.v.speed = 0;
        }
      } else {
        lane.v.dist = clamp(p.distance, 0, raceDist);
        lane.v.speed += (0 - lane.v.speed) * (1 - Math.exp(-dt * 8));
      }
    }
  }

  function updateResultsView(now) {
    if (!app.results.open) return;
    const rem = Math.max(0, app.timer.endsAt - now);
    const sec = Math.max(0, Math.ceil(rem / 1000));
    if (sec !== app.results.lastSec) { app.results.lastSec = sec; setText(dom.autoNextSec, String(sec)); }
    dom.autoNextBar.style.transform = 'scaleX(' + clamp(rem / (app.timer.totalMs || app.config.resultMs), 0, 1).toFixed(4) + ')';
  }

  function renderScene(now, dt) {
    const phase = app.phase, cfg = app.config;
    const countdownTension = phase === 'countdown' ? clamp(1 - Math.max(0, app.timer.endsAt - now) / (cfg.countdownMs * 0.7), 0, 1) : 0;
    if (track) {
      const sceneLanes = new Array(LANE_COUNT);
      for (let i = 0; i < LANE_COUNT; i += 1) {
        const lane = app.lanes[i];
        const p = lane.player;
        sceneLanes[i] = {
          occupied: !!p, color: lane.color, vDist: lane.v.dist, vSpeed: lane.v.speed,
          finished: p ? p.finished === true : false, connected: p ? p.connected !== false : true, rank: p ? (p.rank || 0) : 0,
        };
      }
      track.render({ phase, time: app.timeSec, dt, lanes: sceneLanes, raceDistanceM: cfg.raceDistanceM, closing: app.closing, countdownTension });
    }
    updateClock(now);
    app.miniAcc += dt;
    if (app.miniAcc >= 0.033) { app.miniAcc = 0; updateMiniDotsNow(); }
    app.uiAcc += dt;
    if (app.uiAcc >= 0.085) {
      app.uiAcc = 0;
      updateLaneLive();
      if (phase === 'countdown' || phase === 'racing' || phase === 'finished') updateLeaderboard();
    }
    app.hoofAcc += dt;
    if (app.hoofAcc >= 0.12) {
      app.hoofAcc = 0;
      if (audio) {
        let mx = 0, sum = 0, n = 0;
        if (phase === 'racing') {
          for (const lane of app.lanes) {
            if (!lane.player || lane.player.finished) continue;
            const s = lane.v.speed;
            if (s > mx) mx = s;
            sum += s; n += 1;
          }
        }
        audio.setHoof(phase === 'racing' ? clamp(mx * 0.75 + (n ? sum / n : 0) * 0.35, 0, 1) : 0);
      }
    }
    if (app.results.open) {
      updateResultsView(now);
      if (app.results.avatars.length) {
        app.avatarAcc += dt;
        if (app.avatarAcc >= 0.036) {
          app.avatarAcc = 0;
          for (const av of app.results.avatars) {
            window.ScreenTrack.renderHorseAvatar(av.canvas, {
              w: av.w, h: av.h, quality: clamp(app.pixelQuality, 1, 2), color: av.color, lane: av.lane, rank: av.rank, time: app.timeSec,
            });
          }
        }
      }
    }
    if (confetti) confetti.update(dt, app.timeSec, phase === 'finished' && app.results.open);
  }

  function frame(now) {
    requestAnimationFrame(frame);
    if (!app.lastFrame) app.lastFrame = now;
    let rawDt = (now - app.lastFrame) / 1000;
    app.lastFrame = now;
    if (!Number.isFinite(rawDt) || rawDt < 0) rawDt = 0;
    const dt = Math.min(rawDt, 0.05);
    app.timeSec = now / 1000;
    updateScene(dt);
    renderScene(now, dt);
  }

  // ===================== 初始化与事件绑定 =====================
  function bindUiEvents() {
    dom.startBtn.addEventListener('click', requestStart);
    dom.resetBtnRace.addEventListener('click', requestReset);
    dom.resultsResetBtn.addEventListener('click', requestReset);
    dom.soundBtn.addEventListener('click', toggleSound);
    dom.fsBtn.addEventListener('click', toggleFullscreen);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', fitStage);
    window.addEventListener('orientationchange', fitStage);
    document.addEventListener('fullscreenchange', () => {
      const on = !!document.fullscreenElement;
      setText(dom.fsLabel, on ? '退出全屏' : '全屏');
      dom.fsBtn.classList.toggle('is-on', on);
      fitStage();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      app.lastFrame = performance.now();
      if (!app.ws) {
        if (app.reconnectTimer) { clearTimeout(app.reconnectTimer); app.reconnectTimer = 0; }
        app.reconnectAttempt = 0;
        connect();
      }
    });
    dom.qrImg.addEventListener('error', () => {
      if (dom.qrImg.getAttribute('src')) showQrFallback('二维码图片加载失败，请使用上方链接加入');
    });
    dom.qrImg.addEventListener('load', () => { dom.qrImg.hidden = false; dom.qrFallback.hidden = true; });
  }

  function init() {
    audio = new window.ScreenAudio();
    track = new window.ScreenTrack.TrackRenderer(dom.trackCanvas);
    confetti = new window.ScreenTrack.Confetti(dom.fxCanvas);
    createLaneRuntime();
    if (dom.cdRing) {
      const r = dom.cdRing.r && dom.cdRing.r.baseVal ? dom.cdRing.r.baseVal.value : 132;
      CD_RING_C = 2 * Math.PI * r;
      dom.cdRing.style.strokeDasharray = CD_RING_C + ' ' + CD_RING_C;
      dom.cdRing.style.strokeDashoffset = '0';
    }
    buildLaneDom();
    buildJoinDots();
    buildMiniDots();
    resetRateTelemetry();
    window.__screenDebug = { showTelemetry: debugShowTelemetry, resetTelemetry: resetRateTelemetry };
    applyConfigTexts();
    fitStage();
    bindUiEvents();
    renderNet();
    refreshHeader();
    updateJoinCount();
    updateHostTexts();
    for (const lane of app.lanes) syncLaneIdentity(lane);
    updateLaneLive();
    setClockMode('lobby');
    updateMiniDotsNow();
    loadJoinInfo(0);
    connect();
    requestAnimationFrame(frame);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
