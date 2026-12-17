/* Shake Rush 大屏端 · 主程序：网络 / 状态机 / 各阶段 UI / 主持人控制 / 渲染调度 */
(function () {
  'use strict';

  // ===================== 常量与默认配置 =====================
  const PHASES = ['lobby', 'countdown', 'racing', 'finished'];
  const PHASE_ORDER = { lobby: 0, countdown: 1, racing: 2, finished: 3 };
  const LANE_COUNT = 8;
  const HEX_RE = /^#[0-9a-fA-F]{6}$/;
  const DEFAULT_CONFIG = {
    room: 'MAIN',
    maxPlayers: 8,
    maxNameLength: 12,
    laneColors: ['#FF6A3D', '#2ED9FF', '#FFD84D', '#8BFF5A', '#B38CFF', '#FF7EC8', '#FFA53D', '#5B8CFF'],
    tickRate: 30,
    countdownMs: 3000,
    raceDurationMs: 30000,
    raceDistanceM: 80,
    resultMs: 10000,
    maxSpeedMps: 9.5,
  };

  // ===================== 小工具 =====================
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const pad2 = (n) => String(n).padStart(2, '0');
  const byId = (id) => document.getElementById(id);

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function setText(node, text) {
    if (node && node.textContent !== text) node.textContent = text;
  }

  function setTimeoutSafe(fn, ms) { return window.setTimeout(fn, ms); }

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
    node.style.setProperty('--c', color);
    node.style.setProperty('--rc', color);
    node.style.setProperty('--c-a20', rgba(color, 0.2));
    node.style.setProperty('--c-a35', rgba(color, 0.35));
    node.style.setProperty('--c-a45', rgba(color, 0.45));
    node.style.setProperty('--c-a70', rgba(color, 0.7));
  }

  // ===================== DOM 引用 =====================
  const dom = {
    stage: byId('stage'),
    phaseRail: byId('phaseRail'),
    raceClock: byId('raceClock'),
    rcRound: byId('rcRound'),
    rcLabel: byId('rcLabel'),
    rcDigits: byId('rcDigits'),
    rcBar: byId('rcBar'),
    netPill: byId('netPill'),
    netText: byId('netText'),
    netLat: byId('netLat'),
    netBanner: byId('netBanner'),
    netBannerText: byId('netBannerText'),
    soundBtn: byId('soundBtn'),
    soundLabel: byId('soundLabel'),
    fsBtn: byId('fsBtn'),
    fsLabel: byId('fsLabel'),
    trackCanvas: byId('trackCanvas'),
    laneInfos: byId('laneInfos'),
    fxCanvas: byId('fxCanvas'),
    countdownOverlay: byId('countdownOverlay'),
    cdDigit: byId('cdDigit'),
    cdRing: byId('cdRing'),
    cdDistance: byId('cdDistance'),
    goFlash: byId('goFlash'),
    toasts: byId('toasts'),
    qrBox: byId('qrBox'),
    qrImg: byId('qrImg'),
    qrFallback: byId('qrFallback'),
    qrFallbackText: byId('qrFallbackText'),
    joinUrl: byId('joinUrl'),
    joinCount: byId('joinCount'),
    joinMax: byId('joinMax'),
    joinDots: byId('joinDots'),
    joinStatus: byId('joinStatus'),
    joinStatusText: byId('joinStatusText'),
    guideTag: byId('guideTag'),
    guideInfo: byId('guideInfo'),
    hostRound: byId('hostRound'),
    startBtn: byId('startBtn'),
    startBtnLabel: byId('startBtnLabel'),
    startBtnSub: byId('startBtnSub'),
    resetBtnLobby: byId('resetBtnLobby'),
    hostMsg: byId('hostMsg'),
    lbSub: byId('lbSub'),
    lbLiveText: byId('lbLiveText'),
    lbGhosts: byId('lbGhosts'),
    lbCards: byId('lbCards'),
    resetBtnRace: byId('resetBtnRace'),
    results: byId('results'),
    resultsEyebrow: byId('resultsEyebrow'),
    resultsChip: byId('resultsChip'),
    resultsDist: byId('resultsDist'),
    podium1: byId('podium1'),
    podium2: byId('podium2'),
    podium3: byId('podium3'),
    boardCount: byId('boardCount'),
    boardList: byId('boardList'),
    autoNextSec: byId('autoNextSec'),
    autoNextBar: byId('autoNextBar'),
    autoNextRound: byId('autoNextRound'),
    resultsResetBtn: byId('resultsResetBtn'),
    tickerRound: byId('tickerRound'),
    tickerRound2: byId('tickerRound2'),
    tplCrown: byId('tplCrown'),
  };

  // ===================== 运行状态 =====================
  const app = {
    config: normalizeConfig(DEFAULT_CONFIG),
    joinInfo: null,
    joinInfoAttempts: 0,
    phase: 'lobby',
    round: 0,
    players: [],
    lanes: [],
    joinDots: [],
    // 网络
    ws: null,
    wsOpen: false,
    everOnline: false,
    hasState: false,
    hasAppliedState: false,
    sfxAllowed: false,
    netState: 'connecting',
    reconnectAttempt: 0,
    reconnectTimer: 0,
    pingTimer: 0,
    pingSeq: 0,
    pings: new Map(),
    latency: null,
    lastTickTime: -Infinity,
    lastStateTime: -Infinity,
    // 计时（本地性能时钟外推）
    timer: { endsAt: 0, totalMs: 1 },
    cd: { digit: 0 },
    urgent: false,
    // 结果页
    results: { open: false, signature: '', avatars: [], timerEndsAt: 0, totalMs: 10000, lastSec: -1 },
    // 主持人操作
    startPending: false,
    startPendingTimer: 0,
    resetPending: false,
    resetPendingTimer: 0,
    hostMsgTimer: 0,
    // 其它
    soundOn: false,
    timeSec: 0,
    lastFrame: 0,
    uiAcc: 0,
    avatarAcc: 0,
    goFlashTimer: 0,
    startBtnW: 0,
    pixelQuality: 1,
    lastJoinCount: -1,
  };

  let audio = null;
  let track = null;
  let confetti = null;
  let CD_RING_C = 1005.31;
  const lbCards = new Map();

  // ===================== 配置与数据规范化 =====================
  function normalizeConfig(raw) {
    const c = {
      room: DEFAULT_CONFIG.room,
      maxPlayers: DEFAULT_CONFIG.maxPlayers,
      maxNameLength: DEFAULT_CONFIG.maxNameLength,
      laneColors: DEFAULT_CONFIG.laneColors.slice(),
      tickRate: DEFAULT_CONFIG.tickRate,
      countdownMs: DEFAULT_CONFIG.countdownMs,
      raceDurationMs: DEFAULT_CONFIG.raceDurationMs,
      raceDistanceM: DEFAULT_CONFIG.raceDistanceM,
      resultMs: DEFAULT_CONFIG.resultMs,
      maxSpeedMps: DEFAULT_CONFIG.maxSpeedMps,
    };
    const number = (key, lo, hi) => {
      const v = raw ? Number(raw[key]) : NaN;
      if (Number.isFinite(v)) c[key] = clamp(v, lo, hi);
    };
    if (raw && typeof raw === 'object') {
      if (typeof raw.room === 'string' && raw.room) c.room = raw.room;
      number('maxPlayers', 1, 8);
      number('maxNameLength', 1, 32);
      number('tickRate', 1, 120);
      number('countdownMs', 500, 30000);
      number('raceDurationMs', 3000, 600000);
      number('raceDistanceM', 10, 100000);
      number('resultMs', 1000, 120000);
      number('maxSpeedMps', 0.1, 100);
      if (Array.isArray(raw.laneColors)) {
        for (let i = 0; i < LANE_COUNT; i += 1) {
          const v = raw.laneColors[i];
          if (typeof v === 'string' && HEX_RE.test(v)) c.laneColors[i] = v;
        }
      }
    }
    return c;
  }

  function normalizePlayers(rawList) {
    const out = [];
    if (!Array.isArray(rawList)) return out;
    const usedLanes = new Set();
    const usedIds = new Set();
    for (let i = 0; i < rawList.length; i += 1) {
      const raw = rawList[i];
      if (!raw || typeof raw !== 'object') continue;
      const lane = Number(raw.lane);
      if (!Number.isInteger(lane) || lane < 0 || lane >= LANE_COUNT || usedLanes.has(lane)) continue;
      let id = typeof raw.id === 'string' && raw.id ? raw.id : 'p?' + lane;
      if (usedIds.has(id)) id = id + '#' + lane;
      usedLanes.add(lane);
      usedIds.add(id);
      const color = (typeof raw.color === 'string' && HEX_RE.test(raw.color)) ? raw.color : app.config.laneColors[lane];
      out.push({
        id,
        name: typeof raw.name === 'string' ? raw.name : '选手',
        color,
        lane,
        connected: raw.connected !== false,
        distance: clamp(Number(raw.distance) || 0, 0, app.config.raceDistanceM),
        speed: clamp(Number(raw.speed) || 0, 0, 2),
        finished: raw.finished === true,
        rank: Number.isFinite(Number(raw.rank)) ? Number(raw.rank) | 0 : 0,
        button: raw.button === true,
        shake: clamp(Number(raw.shake) || 0, 0, 1),
      });
    }
    out.sort((a, b) => a.lane - b.lane);
    return out;
  }

  // ===================== 音效 =====================
  function sfx(name) {
    if (!audio || !app.soundOn) return;
    audio.play(name);
  }

  // ===================== 舞台缩放与画布清晰度 =====================
  function fitStage() {
    const vw = window.innerWidth || 1920;
    const vh = window.innerHeight || 1080;
    const k = clamp(Math.min(vw / 1920, vh / 1080), 0.2, 4);
    const dpr = window.devicePixelRatio || 1;
    dom.stage.style.setProperty('--k', String(Math.round(k * 100000) / 100000));
    app.pixelQuality = clamp(dpr * k, 1, 2.25);
    if (track) track.setQuality(app.pixelQuality);
    if (confetti) confetti.resize(clamp(dpr * k, 1, 1.5));
  }

  // ===================== 泳道信息卡 DOM =====================
  function createLaneRuntime() {
    app.lanes = [];
    for (let i = 0; i < LANE_COUNT; i += 1) {
      app.lanes.push({
        index: i,
        player: null,
        color: app.config.laneColors[i],
        v: { dist: 0, speed: 0, shake: 0 },
        dom: null,
      });
    }
  }

  function buildLaneDom() {
    const G = track.G;
    dom.laneInfos.replaceChildren();
    for (let i = 0; i < LANE_COUNT; i += 1) {
      const info = el('div', 'lane-info is-empty');
      info.dataset.lane = String(i);
      info.style.top = (G.TOP + i * G.LANE_H + G.LANE_H / 2 - 29).toFixed(2) + 'px';
      const stripe = el('i', 'li-stripe');
      const no = el('span', 'li-no', pad2(i + 1));
      const main = el('div', 'li-main');
      const topRow = el('div', 'li-top');
      const name = el('span', 'li-name', '空位 ' + pad2(i + 1));
      const tag = el('span', 'li-tag', 'WAITING');
      topRow.append(name, tag);
      const bar = el('div', 'li-bar');
      const barFill = el('i');
      bar.append(barFill);
      main.append(topRow, bar);
      const rankBox = el('div', 'li-rank');
      const rankTxt = el('span', 'li-rank-txt', '–');
      rankBox.append(rankTxt);
      info.append(stripe, no, main, rankBox);
      dom.laneInfos.append(info);
      app.lanes[i].dom = { root: info, stripe, no, name, tag, bar, barFill, rankBox, rankTxt, cache: {} };
      setColorVars(info, app.config.laneColors[i]);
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
      setText(d.name, p.name);
      const len = Array.from(p.name).length;
      const fs = len <= 6 ? 22 : len <= 8 ? 19 : len <= 10 ? 16 : 14;
      d.name.style.fontSize = fs + 'px';
    } else {
      setText(d.name, '空位 ' + pad2(lane.index + 1));
      d.name.style.fontSize = '19px';
    }
    d.cache = {};
  }

  function updateLaneLive() {
    const phase = app.phase;
    const cfg = app.config;
    for (let i = 0; i < LANE_COUNT; i += 1) {
      const lane = app.lanes[i];
      const d = lane.dom;
      if (!d) continue;
      const p = lane.player;
      const c = d.cache;
      if (!p) {
        if (c.rank !== 0) {
          c.rank = 0;
          d.rankTxt.textContent = '–';
          d.root.dataset.rank = '0';
        }
        d.root.classList.remove('is-offline', 'is-finished');
        if (c.scale !== 0) { c.scale = 0; d.barFill.style.transform = 'scaleX(0)'; }
        if (c.tag !== 'WAITING') { c.tag = 'WAITING'; d.tag.textContent = 'WAITING'; }
        continue;
      }
      const rank = p.rank | 0;
      if (c.rank !== rank) {
        c.rank = rank;
        d.rankTxt.textContent = rank > 0 ? String(rank) : '–';
        d.root.dataset.rank = rank > 0 ? String(rank) : '0';
      }
      const offline = p.connected === false;
      if (c.offline !== offline) {
        c.offline = offline;
        d.root.classList.toggle('is-offline', offline);
      }
      const finished = p.finished === true;
      if (c.finished !== finished) {
        c.finished = finished;
        d.root.classList.toggle('is-finished', finished);
      }
      const sc = phase === 'racing' ? clamp(lane.v.speed, 0, 1) : 0;
      if (Math.abs(sc - (c.scale || 0)) > 0.004) {
        c.scale = sc;
        d.barFill.style.transform = 'scaleX(' + sc.toFixed(3) + ')';
      }
      let tag;
      if (offline) tag = phase === 'finished' ? '离线' : '掉线重连中';
      else if (phase === 'lobby') tag = '已就绪';
      else if (phase === 'countdown') tag = '准备起跑';
      else if (phase === 'racing') tag = finished ? '冲线' : Math.round(sc * cfg.maxSpeedMps * 3.6) + ' km/h';
      else tag = '完赛';
      if (c.tag !== tag) { c.tag = tag; d.tag.textContent = tag; }
    }
  }

  // ===================== 大厅：二维码 / 人数 / 主持人按钮 =====================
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
    const players = app.players;
    const count = players.length;
    setText(dom.joinCount, String(count));
    setText(dom.joinMax, String(app.config.maxPlayers));
    if (count !== app.lastJoinCount) {
      app.lastJoinCount = count;
      if (dom.joinCount.animate) {
        try {
          dom.joinCount.animate(
            [{ transform: 'scale(1.45)' }, { transform: 'scale(1)' }],
            { duration: 320, easing: 'cubic-bezier(0.2, 1.3, 0.3, 1)' }
          );
        } catch (err) { /* 忽略动画异常 */ }
      }
    }
    const colorByLane = new Map();
    for (const p of players) colorByLane.set(p.lane, p.color);
    for (let i = 0; i < LANE_COUNT; i += 1) {
      const dot = app.joinDots[i];
      if (!dot) continue;
      const color = colorByLane.get(i);
      if (dot._laneColor !== (color || '')) {
        dot._laneColor = color || '';
        if (color) {
          dot.style.background = color;
          dot.style.borderColor = color;
          dot.style.boxShadow = '0 0 10px ' + rgba(color, 0.85);
        } else {
          dot.style.background = 'rgba(255, 255, 255, 0.03)';
          dot.style.borderColor = 'rgba(255, 255, 255, 0.16)';
          dot.style.boxShadow = 'none';
        }
      }
    }
  }

  function applyConfigTexts() {
    const cfg = app.config;
    setText(dom.cdDistance, String(cfg.raceDistanceM));
    setText(dom.guideTag, cfg.raceDistanceM + 'M SPRINT');
    setText(dom.guideInfo, cfg.maxPlayers + ' 条赛道 · ' + cfg.raceDistanceM + ' 米 · 限时 ' + Math.round(cfg.raceDurationMs / 1000) + ' 秒');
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
    dom.netBanner.hidden = state !== 'offline';
    if (state === 'offline') {
      setText(dom.netBannerText, app.everOnline ? '与服务器的连接中断，正在自动重连…' : '无法连接服务器，正在自动重试…');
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
      showQrFallback('二维码暂不可用，请手动输入上方链接加入');
    }
    if (info.secureJoin === true) setJoinStatus('secure', 'HTTPS 已启用 · 支持体感摇一摇');
    else setJoinStatus('warn', '当前为 HTTP 模式，体感需 HTTPS');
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
      if (n < 15) setTimeoutSafe(() => loadJoinInfo(n + 1), Math.min(6000, 1200 + n * 500));
    }
  }

  // ===================== 排行榜卡片 =====================
  function buildLbGhosts() {
    dom.lbGhosts.replaceChildren();
    for (let i = 0; i < LANE_COUNT; i += 1) {
      const g = el('div', 'lb-ghost');
      g.append(el('span', '', pad2(i + 1)), el('small', '', 'RANK'));
      dom.lbGhosts.append(g);
    }
  }

  function createLbCard(p) {
    const root = el('div', 'lb-card');
    root.dataset.id = p.id;
    const inner = el('div', 'lb-card-inner');
    const top = el('div', 'lbc-top');
    const rank = el('span', 'lbc-rank', '–');
    const state = el('span', 'lbc-state', '准备');
    state.dataset.state = 'ready';
    top.append(rank, state);
    const name = el('div', 'lbc-name');
    const lane = el('div', 'lbc-lane');
    const bottom = el('div', 'lbc-bottom');
    const dist = el('div', 'lbc-dist');
    const distNum = el('b', '', '0.0');
    const distUnit = el('small', '', 'm');
    dist.append(distNum, distUnit);
    const bar = el('div', 'lbc-bar');
    const barFill = el('i');
    bar.append(barFill);
    bottom.append(dist, bar);
    const progress = el('div', 'lbc-progress');
    const progressFill = el('i');
    progress.append(progressFill);
    const wm = el('span', 'lbc-wm', pad2(p.lane + 1));
    inner.append(top, name, lane, wm, progress, bottom);
    root.append(inner);
    return { root, rankEl: rank, stateEl: state, nameEl: name, laneEl: lane, distNum, barFill, progressFill, name: '', color: '', lane: -1, cache: {} };
  }

  function ensureLbCards() {
    const activeIds = new Set();
    for (const lane of app.lanes) if (lane.player) activeIds.add(lane.player.id);
    for (const entry of Array.from(lbCards.entries())) {
      if (!activeIds.has(entry[0])) {
        entry[1].root.remove();
        lbCards.delete(entry[0]);
      }
    }
    for (const lane of app.lanes) {
      const p = lane.player;
      if (!p) continue;
      let rec = lbCards.get(p.id);
      if (!rec) {
        rec = createLbCard(p);
        rec.name = p.name;
        rec.color = p.color;
        rec.lane = p.lane;
        setColorVars(rec.root, p.color);
        rec.root.dataset.rank = '0';
        rec.nameEl.textContent = p.name;
        rec.laneEl.textContent = 'LANE ' + pad2(p.lane + 1);
        lbCards.set(p.id, rec);
        dom.lbCards.append(rec.root);
      } else if (rec.name !== p.name || rec.color !== p.color || rec.lane !== p.lane) {
        rec.name = p.name;
        rec.color = p.color;
        rec.lane = p.lane;
        setColorVars(rec.root, p.color);
        setText(rec.nameEl, p.name);
        setText(rec.laneEl, 'LANE ' + pad2(p.lane + 1));
        rec.cache.name = null;
      }
    }
  }

  function updateLeaderboard() {
    ensureLbCards();
    const phase = app.phase;
    const order = [];
    for (const lane of app.lanes) if (lane.player) order.push(lane);
    order.sort((a, b) => {
      const ra = a.player.rank > 0 ? a.player.rank : 0;
      const rb = b.player.rank > 0 ? b.player.rank : 0;
      if (ra !== rb) {
        if (ra === 0) return 1;
        if (rb === 0) return -1;
        return ra - rb;
      }
      return a.index - b.index;
    });
    order.forEach((lane, idx) => {
      const p = lane.player;
      const rec = lbCards.get(p.id);
      if (!rec) return;
      const c = rec.cache;
      if (c.slot !== idx) {
        c.slot = idx;
        rec.root.style.transform = 'translateX(' + idx * 100 + '%)';
      }
      const displayRank = p.rank > 0 ? p.rank : idx + 1;
      if (c.rank !== displayRank) {
        c.rank = displayRank;
        rec.rankEl.textContent = String(displayRank);
        rec.root.dataset.rank = String(displayRank);
      }
      const dist = clamp(lane.v.dist, 0, app.config.raceDistanceM);
      const distStr = dist.toFixed(1);
      if (c.dist !== distStr) { c.dist = distStr; rec.distNum.textContent = distStr; }
      const sc = phase === 'racing' ? clamp(lane.v.speed, 0, 1) : 0;
      if (Math.abs(sc - (c.scale || 0)) > 0.004) {
        c.scale = sc;
        rec.barFill.style.transform = 'scaleX(' + sc.toFixed(3) + ')';
      }
      const pr = clamp(lane.v.dist / (app.config.raceDistanceM || 80), 0, 1);
      if (Math.abs(pr - (c.progress || 0)) > 0.002) {
        c.progress = pr;
        rec.progressFill.style.transform = 'scaleX(' + pr.toFixed(4) + ')';
      }
      let st;
      let stText;
      if (phase === 'countdown') { st = 'ready'; stText = '准备'; }
      else if (phase === 'racing') {
        if (!p.connected) { st = 'offline'; stText = '掉线'; }
        else if (p.finished) { st = 'finished'; stText = '冲线'; }
        else if (p.button && p.shake > 0.3) { st = 'sprint'; stText = '冲刺'; }
        else if (lane.v.speed > 0.5) { st = 'sprint'; stText = '加速'; }
        else { st = 'run'; stText = '奔跑'; }
      } else { st = 'finished'; stText = '完赛'; }
      if (c.state !== st) {
        c.state = st;
        rec.stateEl.dataset.state = st;
        rec.stateEl.textContent = stText;
        c.stateText = stText;
      } else if (c.stateText !== stText) {
        c.stateText = stText;
        rec.stateEl.textContent = stText;
      }
    });
  }

  // ===================== 提示 Toast =====================
  function pushToast(o) {
    const color = o.color || '#FFE45C';
    const node = el('div', 'toast');
    node.style.setProperty('--tc', color);
    const chip = el('i', 'toast-chip');
    chip.style.background = color;
    chip.style.boxShadow = '0 0 12px ' + color;
    node.append(chip);
    if (o.mark) { const mark = el('span', 'toast-mark', o.mark); mark.style.color = color; node.append(mark); }
    if (o.title) node.append(el('span', 'toast-title', o.title));
    if (o.name) { const nm = el('span', 'toast-name', o.name); nm.style.color = color; node.append(nm); }
    if (o.sub) node.append(el('span', 'toast-sub', o.sub));
    dom.toasts.append(node);
    while (dom.toasts.children.length > 3) dom.toasts.firstElementChild.remove();
    const ttl = o.ttl || 2800;
    setTimeoutSafe(() => {
      node.classList.add('is-out');
      setTimeoutSafe(() => { if (node.parentNode) node.remove(); }, 320);
    }, ttl);
  }

  function clearToasts() { dom.toasts.replaceChildren(); }

  // ===================== 结果页 =====================
  function getResultList() {
    return app.players.slice().sort((a, b) => (a.rank || 99) - (b.rank || 99) || b.distance - a.distance || a.lane - b.lane);
  }

  function buildPodiumCol(col, rank, p) {
    col.replaceChildren();
    col.classList.toggle('is-ghost', !p);
    if (!p) {
      setColorVars(col, '#7A86A8');
      const av = el('div', 'po-avatar');
      av.append(el('span', 'po-ghost-mark', '?'));
      const name = el('div', 'po-name', '虚位以待');
      const meta = el('div', 'po-meta');
      meta.append(el('span', '', '等待下一位选手'));
      const block = el('div', 'po-block');
      block.append(el('span', 'po-medal', String(rank)), el('span', 'po-label', rank === 1 ? 'CHAMPION' : rank === 2 ? 'RUNNER-UP' : 'THIRD PLACE'), el('span', 'po-label-cn', '虚位以待'));
      col.append(av, name, meta, block);
      return;
    }
    setColorVars(col, p.color);
    const av = el('div', 'po-avatar');
    const canvas = el('canvas');
    av.append(canvas);
    if (rank === 1 && dom.tplCrown) {
      const crown = dom.tplCrown.content.firstElementChild.cloneNode(true);
      av.append(crown);
    }
    const name = el('div', 'po-name', p.name);
    const meta = el('div', 'po-meta');
    meta.append(el('span', 'po-lane', 'LANE ' + pad2(p.lane + 1)), el('span', '', p.distance.toFixed(1) + ' m'));
    if (!p.connected) meta.append(el('span', '', '· 离线'));
    const block = el('div', 'po-block');
    const labels = rank === 1
      ? { en: 'CHAMPION', cn: '冠军' }
      : rank === 2 ? { en: 'RUNNER-UP', cn: '亚军' } : { en: 'THIRD PLACE', cn: '季军' };
    block.append(el('span', 'po-medal', String(rank)), el('span', 'po-label', labels.en), el('span', 'po-label-cn', labels.cn));
    col.append(av, name, meta, block);
    app.results.avatars.push({ canvas, size: rank === 1 ? 256 : 216, color: p.color, lane: p.lane, seed: p.lane * 0.9 });
  }

  function buildResults(list) {
    app.results.avatars = [];
    buildPodiumCol(dom.podium2, 2, list[1] || null);
    buildPodiumCol(dom.podium1, 1, list[0] || null);
    buildPodiumCol(dom.podium3, 3, list[2] || null);
    dom.boardList.replaceChildren();
    list.forEach((p, idx) => {
      const rank = p.rank || idx + 1;
      const li = el('li', 'board-row');
      li.dataset.rank = String(rank);
      li.style.setProperty('--rc', p.color);
      const reached = p.distance >= app.config.raceDistanceM - 0.05;
      const tag = el('span', 'br-tag', p.connected ? (reached ? '冲线' : '未完赛') : '离线');
      tag.classList.add(p.connected && reached ? 'is-fin' : 'is-out');
      li.append(
        el('span', 'br-rank', String(rank)),
        el('i', 'br-color'),
        el('span', 'br-name', p.name),
        el('span', 'br-lane', 'L' + pad2(p.lane + 1)),
        tag,
        el('span', 'br-dist', p.distance.toFixed(1) + ' m')
      );
      dom.boardList.append(li);
    });
    for (let r = list.length + 1; r <= LANE_COUNT; r += 1) {
      const li = el('li', 'board-row is-ghost');
      li.append(
        el('span', 'br-rank', String(r)),
        el('i', 'br-color'),
        el('span', 'br-name', '虚位以待'),
        el('span', 'br-lane', '—'),
        el('span', 'br-tag', '—'),
        el('span', 'br-dist', '—')
      );
      dom.boardList.append(li);
    }
    setText(dom.boardCount, '共 ' + list.length + ' 人');
  }

  function ensureResults() {
    const list = getResultList();
    const sig = list.map((p) => [p.id, p.name, p.rank, p.distance.toFixed(2), p.connected ? 1 : 0].join(':')).join('|');
    app.results.timerEndsAt = app.timer.endsAt || (performance.now() + app.config.resultMs);
    app.results.totalMs = app.timer.totalMs || app.config.resultMs;
    if (!app.results.open) {
      app.results.open = true;
      app.results.signature = sig;
      app.results.lastSec = -1;
      buildResults(list);
      dom.resultsResetBtn.classList.remove('is-busy');
      dom.results.classList.add('is-open');
      dom.results.setAttribute('aria-hidden', 'false');
      setText(dom.resultsEyebrow, 'ROUND ' + pad2(Math.max(1, app.round)) + ' · FINAL RESULTS · 本轮结果');
      setText(dom.resultsChip, '第 ' + app.round + ' 轮 · ' + list.length + ' 名选手');
      setText(dom.resultsDist, 'SHAKE RUSH · ' + app.config.raceDistanceM + 'M SPRINT');
      setText(dom.autoNextRound, 'ROUND ' + pad2(app.round + 1));
    } else if (sig !== app.results.signature) {
      app.results.signature = sig;
      dom.results.classList.add('no-anim');
      buildResults(list);
      requestAnimationFrame(() => dom.results.classList.remove('no-anim'));
    }
  }

  function closeResults() {
    app.results.open = false;
    app.results.avatars = [];
    app.results.signature = '';
    dom.results.classList.remove('is-open', 'no-anim');
    dom.results.setAttribute('aria-hidden', 'true');
    dom.resultsResetBtn.classList.remove('is-busy');
  }

  function launchConfetti() {
    if (!confetti) return;
    const cols = app.config.laneColors.slice();
    confetti.burst(60, 1040, 90, -1.1, 0.42, 1600, cols);
    confetti.burst(1860, 1040, 90, -2.04, 0.42, 1600, cols);
  }

  // ===================== 阶段与状态应用 =====================
  function reconcilePlayers(players, opts) {
    const byLane = new Map();
    for (const p of players) byLane.set(p.lane, p);
    for (let i = 0; i < LANE_COUNT; i += 1) {
      const lane = app.lanes[i];
      const raw = byLane.get(i) || null;
      if (!raw) {
        if (lane.player) {
          lane.player = null;
          lane.v.dist = 0;
          lane.v.speed = 0;
          lane.v.shake = 0;
        }
        lane.color = app.config.laneColors[i];
        continue;
      }
      const prev = lane.player;
      const isNew = !prev || prev.id !== raw.id;
      lane.player = raw;
      lane.color = raw.color;
      if (opts.snap) {
        lane.v.dist = raw.distance;
        lane.v.speed = raw.speed;
        lane.v.shake = raw.shake;
      } else if (isNew) {
        lane.v.dist = raw.distance;
        lane.v.speed = raw.speed;
        lane.v.shake = raw.shake;
      }
      if (app.phase === 'lobby' || app.phase === 'countdown') {
        lane.v.dist = 0;
        lane.v.speed = 0;
        lane.v.shake = 0;
      }
      if (app.phase === 'finished' && opts.snap) {
        lane.v.dist = raw.distance;
        lane.v.speed = 0;
      }
    }
  }

  function refreshHeader() {
    const phase = app.phase;
    dom.stage.dataset.phase = phase;
    const steps = dom.phaseRail.querySelectorAll('.pr-step');
    const cur = PHASE_ORDER[phase];
    steps.forEach((step) => {
      const idx = PHASE_ORDER[step.dataset.step];
      step.classList.toggle('is-active', idx === cur);
      step.classList.toggle('is-done', idx < cur);
    });
    const showRail = phase === 'lobby' || phase === 'finished';
    dom.phaseRail.hidden = !showRail;
    dom.raceClock.hidden = showRail;
    setText(dom.rcRound, 'ROUND ' + pad2(Math.max(1, app.round)));
    setText(dom.rcLabel, phase === 'countdown' ? '倒计时' : '剩余时间');
    setText(dom.lbSub, 'ROUND ' + pad2(Math.max(1, app.round)) + ' · ' + app.config.raceDistanceM + 'M SPRINT');
    setText(dom.lbLiveText, phase === 'countdown' ? 'READY' : 'LIVE');
  }

  function updateHostTexts() {
    const phase = app.phase;
    const cfg = app.config;
    const ready = app.players.filter((p) => p.connected !== false).length;
    const canStart = phase === 'lobby' && ready > 0 && !app.startPending;
    const wantDisabled = !canStart;
    if (dom.startBtn.disabled !== wantDisabled) dom.startBtn.disabled = wantDisabled;
    dom.startBtn.classList.toggle('is-busy', app.startPending);
    setText(dom.startBtnLabel, '开始比赛');
    setText(dom.startBtnSub, ready > 0 ? ready + ' 名选手已就绪 · 点击或按 Enter 开赛' : '等待选手扫码加入');
    setText(dom.hostRound, '下一轮 · 第 ' + pad2(app.round + 1) + ' 轮');
    setText(dom.lbSub, 'ROUND ' + pad2(Math.max(1, app.round)) + ' · ' + cfg.raceDistanceM + 'M SPRINT');
    setText(dom.lbLiveText, phase === 'countdown' ? 'READY' : 'LIVE');
    const tickerRound = 'ROUND ' + pad2(Math.max(1, app.round + (phase === 'lobby' ? 1 : 0)));
    setText(dom.tickerRound, tickerRound);
    setText(dom.tickerRound2, tickerRound);
    dom.resetBtnLobby.disabled = true;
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
    if (app.phase === 'finished') ensureResults();
    if (app.phase === 'lobby' && opts.joined && app.sfxAllowed) sfx('join');
  }

  function onEnterPhase(prev, next, info) {
    clearTimeout(app.goFlashTimer);
    dom.goFlash.classList.remove('is-on');
    dom.raceClock.classList.remove('is-urgent');
    app.urgent = false;
    if (next !== 'finished') closeResults();
    if (next === 'lobby') {
      if (confetti) confetti.clear();
      dom.countdownOverlay.hidden = true;
      clearToasts();
      app.startPending = false;
      app.resetPending = false;
      clearTimeout(app.startPendingTimer);
      clearTimeout(app.resetPendingTimer);
      setResetButtonsBusy(false);
      for (const lane of app.lanes) { lane.v.dist = 0; lane.v.speed = 0; lane.v.shake = 0; }
      if (track) track.resetEffects();
    } else if (next === 'countdown') {
      if (confetti) confetti.clear();
      clearToasts();
      app.startPending = false;
      app.resetPending = false;
      clearTimeout(app.startPendingTimer);
      clearTimeout(app.resetPendingTimer);
      setResetButtonsBusy(false);
      app.cd.digit = 0;
      for (const lane of app.lanes) { lane.v.dist = 0; lane.v.speed = 0; lane.v.shake = 0; }
      dom.countdownOverlay.hidden = false;
      setText(dom.cdDigit, '3');
      if (dom.cdRing) dom.cdRing.style.strokeDashoffset = '0';
    } else if (next === 'racing') {
      dom.countdownOverlay.hidden = true;
      app.startPending = false;
      app.resetPending = false;
      setResetButtonsBusy(false);
      dom.goFlash.classList.remove('is-on');
      void dom.goFlash.offsetWidth;
      dom.goFlash.classList.add('is-on');
      app.goFlashTimer = setTimeoutSafe(() => dom.goFlash.classList.remove('is-on'), 1000);
      if (!info.silent) sfx('go');
    } else if (next === 'finished') {
      dom.countdownOverlay.hidden = true;
      clearToasts();
      app.resetPending = false;
      clearTimeout(app.resetPendingTimer);
      setResetButtonsBusy(false);
      if (!info.silent) {
        sfx('fanfare');
        launchConfetti();
      }
    }
  }

  function applyState(rawState, opts) {
    if (!rawState || typeof rawState !== 'object') return;
    const phase = PHASES.indexOf(rawState.phase) !== -1 ? rawState.phase : 'lobby';
    const prevPhase = app.phase;
    const prevIds = new Set();
    for (const lane of app.lanes) if (lane.player) prevIds.add(lane.player.id);
    const round = Number.isFinite(Number(rawState.round)) ? Number(rawState.round) | 0 : app.round;
    const players = normalizePlayers(rawState.players);
    const firstEver = !app.hasAppliedState;
    const silent = opts.silent === true || firstEver;
    app.sfxAllowed = !silent;
    app.phase = phase;
    app.round = round;
    app.players = players;
    app.lastStateTime = opts.serverTime;
    app.lastTickTime = opts.serverTime;
    if (phase === 'lobby') {
      app.timer = { endsAt: 0, totalMs: 1 };
    } else {
      const endsAt = Number(rawState.phaseEndsAt);
      const fallback = phase === 'countdown' ? app.config.countdownMs : phase === 'racing' ? app.config.raceDurationMs : app.config.resultMs;
      const rem = Number.isFinite(endsAt) ? Math.max(0, endsAt - opts.serverTime) : fallback;
      const totalMs = phase === 'countdown' ? app.config.countdownMs : phase === 'racing' ? app.config.raceDurationMs : app.config.resultMs;
      app.timer = { endsAt: performance.now() + rem, totalMs };
    }
    reconcilePlayers(players, { snap: opts.snap === true });
    const phaseChanged = prevPhase !== phase;
    if (phaseChanged) onEnterPhase(prevPhase, phase, { silent, prevIds });
    const newIds = players.filter((p) => !prevIds.has(p.id));
    refreshAllUI({ joined: newIds.length > 0 && app.hasAppliedState && !silent });
    app.hasAppliedState = true;
  }

  function handleWelcome(msg) {
    app.config = normalizeConfig(msg.config);
    app.lastTickTime = -Infinity;
    app.lastStateTime = -Infinity;
    app.everOnline = true;
    app.hasState = true;
    if (app.netState !== 'online') setNetState('online');
    applyConfigTexts();
    applyState(msg.state, { serverTime: Number(msg.serverTime) || Date.now(), snap: true, silent: true });
  }

  function handleState(msg) {
    if (!msg || typeof msg !== 'object') return;
    app.everOnline = true;
    app.hasState = true;
    if (app.netState !== 'online') setNetState('online');
    const st = Number(msg.serverTime);
    if (Number.isFinite(st) && st < app.lastStateTime) return;
    applyState(msg.state, { serverTime: Number.isFinite(st) ? st : Date.now(), snap: false, silent: false });
  }

  function onLaneCrossed(lane) {
    const p = lane.player;
    if (!p) return;
    if (track) track.triggerFinish(lane.index, p.color);
    const d = lane.dom;
    if (d) {
      d.root.classList.remove('just-finished');
      void d.root.offsetWidth;
      d.root.classList.add('just-finished');
      setTimeoutSafe(() => d.root.classList.remove('just-finished'), 900);
    }
    if (app.sfxAllowed) sfx('finish');
    const rank = p.rank | 0;
    pushToast({ mark: rank ? '#' + rank : 'GO', title: rank ? '冲线！第 ' + rank + ' 名' : '冲线！', name: p.name, color: p.color });
    updateLaneLive();
    updateLeaderboard();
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
    app.timer.totalMs = phase === 'countdown' ? app.config.countdownMs : app.config.raceDurationMs;
    if (!Array.isArray(msg.players)) return;
    const byId = new Map();
    for (const lane of app.lanes) if (lane.player) byId.set(lane.player.id, lane);
    const raceDist = app.config.raceDistanceM;
    for (const tp of msg.players) {
      if (!tp || typeof tp !== 'object') continue;
      const lane = byId.get(tp.id);
      if (!lane) continue;
      const p = lane.player;
      const wasFinished = p.finished;
      p.distance = clamp(Number(tp.distance) || 0, 0, raceDist);
      p.speed = clamp(Number(tp.speed) || 0, 0, 2);
      p.button = tp.button === true;
      p.shake = clamp(Number(tp.shake) || 0, 0, 1);
      if (phase === 'racing') {
        const r = Number(tp.rank);
        if (Number.isFinite(r) && r > 0) p.rank = r | 0;
      }
      const nowFinished = tp.finished === true;
      p.finished = nowFinished;
      if (phase === 'racing' && nowFinished && !wasFinished) onLaneCrossed(lane);
    }
  }

  // ===================== 网络层：连接 / 重连 / 心跳 =====================
  function wsUrl() {
    return (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws';
  }

  function sendRaw(obj) {
    if (!app.ws || app.ws.readyState !== 1) return false;
    try {
      app.ws.send(JSON.stringify(obj));
      return true;
    } catch (err) {
      return false;
    }
  }

  function detachSocket(socket) {
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    socket.onerror = null;
  }

  function pingNow() {
    if (!app.wsOpen) return;
    const t = ++app.pingSeq;
    app.pings.set(t, performance.now());
    if (app.pings.size > 12) {
      const first = app.pings.keys().next().value;
      app.pings.delete(first);
    }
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
    app.reconnectTimer = setTimeoutSafe(() => {
      app.reconnectTimer = 0;
      connect();
    }, delay);
  }

  function connect() {
    clearTimeout(app.reconnectTimer);
    app.reconnectTimer = 0;
    if (app.ws) {
      const old = app.ws;
      app.ws = null;
      detachSocket(old);
      try { old.close(); } catch (err) { /* 忽略 */ }
    }
    app.wsOpen = false;
    if (!app.everOnline) setNetState('connecting');
    let socket;
    try {
      socket = new WebSocket(wsUrl());
    } catch (err) {
      scheduleReconnect();
      return;
    }
    app.ws = socket;
    socket.onopen = () => {
      if (app.ws !== socket) return;
      app.wsOpen = true;
      app.reconnectAttempt = 0;
      // 连接后立即声明大屏身份（重连后同样重发）
      sendRaw({ type: 'screen:hello' });
      app.pingSeq = 0;
      app.pings.clear();
      pingNow();
      clearInterval(app.pingTimer);
      app.pingTimer = setInterval(pingNow, 5000);
    };
    socket.onmessage = (ev) => {
      if (app.ws !== socket) return;
      handleRawMessage(ev.data);
    };
    socket.onclose = () => {
      if (app.ws !== socket) return;
      app.ws = null;
      app.wsOpen = false;
      clearInterval(app.pingTimer);
      app.pingTimer = 0;
      app.pings.clear();
      scheduleReconnect();
    };
    socket.onerror = () => { /* 统一交给 onclose 触发重连，避免控制台噪声 */ };
  }

  function handleRawMessage(data) {
    let msg;
    try {
      msg = JSON.parse(typeof data === 'string' ? data : String(data));
    } catch (err) {
      return;
    }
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
    app.hostMsgTimer = setTimeoutSafe(() => { if (dom.hostMsg.textContent === text) dom.hostMsg.textContent = ''; }, 3600);
  }

  function setResetButtonsBusy(busy) {
    dom.resetBtnRace.classList.toggle('is-busy', busy);
    dom.resultsResetBtn.classList.toggle('is-busy', busy);
  }

  function requestStart() {
    if (app.phase !== 'lobby' || app.startPending) return;
    const ready = app.players.filter((p) => p.connected !== false).length;
    if (ready <= 0) {
      flashHostMsg('还没有选手加入，先让大家扫码吧');
      if (app.soundOn) sfx('error');
      return;
    }
    if (!app.wsOpen) {
      flashHostMsg('连接断开，正在重连，请稍后再试');
      return;
    }
    if (!sendRaw({ type: 'host:start' })) {
      flashHostMsg('指令发送失败，请重试');
      return;
    }
    dom.hostMsg.textContent = '';
    app.startPending = true;
    sfx('ui');
    clearTimeout(app.startPendingTimer);
    app.startPendingTimer = setTimeoutSafe(() => {
      if (app.startPending && app.phase === 'lobby') {
        app.startPending = false;
        updateHostTexts();
      }
    }, 1500);
    updateHostTexts();
  }

  function requestReset() {
    if (app.phase === 'lobby' || app.resetPending) return;
    if (!app.wsOpen) {
      pushToast({ title: '连接断开，正在重连，请稍后再试', color: '#FF6A5A', ttl: 2400 });
      return;
    }
    if (!sendRaw({ type: 'host:reset' })) return;
    app.resetPending = true;
    sfx('ui');
    setResetButtonsBusy(true);
    clearTimeout(app.resetPendingTimer);
    app.resetPendingTimer = setTimeoutSafe(() => {
      if (app.resetPending && app.phase !== 'lobby') {
        app.resetPending = false;
        setResetButtonsBusy(false);
      }
    }, 1800);
  }

  function handleServerError(msg) {
    const code = typeof msg.code === 'string' ? msg.code : '';
    const message = typeof msg.message === 'string' && msg.message ? msg.message : '操作未生效，请稍后重试';
    app.startPending = false;
    app.resetPending = false;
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
      if (app.phase === 'lobby') {
        e.preventDefault();
        requestStart();
      }
    } else if (key === 'r' || key === 'R') {
      e.preventDefault();
      requestReset();
    }
  }

  async function toggleSound() {
    if (!audio) return;
    if (!app.soundOn) {
      const ok = await audio.enable();
      if (!ok) {
        setText(dom.soundLabel, '音效不可用');
        setTimeoutSafe(() => { if (!app.soundOn) setText(dom.soundLabel, '音效 关'); }, 1800);
        return;
      }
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
        if (dom.stage.requestFullscreen) {
          const p = dom.stage.requestFullscreen();
          if (p && typeof p.catch === 'function') p.catch(() => {});
        }
      } else if (document.exitFullscreen) {
        const p = document.exitFullscreen();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    } catch (err) { /* 忽略：不支持全屏时保持窗口模式 */ }
  }

  // ===================== 每帧场景更新与渲染 =====================
  function updateScene(dt) {
    const phase = app.phase;
    const raceDist = app.config.raceDistanceM;
    const kDist = 1 - Math.exp(-dt * 16);
    const kSpeed = 1 - Math.exp(-dt * 9);
    for (const lane of app.lanes) {
      const p = lane.player;
      if (!p) { lane.v.dist = 0; lane.v.speed = 0; lane.v.shake = 0; continue; }
      if (phase === 'lobby' || phase === 'countdown') {
        lane.v.dist += (0 - lane.v.dist) * Math.min(1, dt * 18);
        if (lane.v.dist < 0.01) lane.v.dist = 0;
        lane.v.speed += (0 - lane.v.speed) * Math.min(1, dt * 14);
        if (lane.v.speed < 0.002) lane.v.speed = 0;
        lane.v.shake = 0;
      } else if (phase === 'finished') {
        lane.v.dist = clamp(p.distance, 0, raceDist);
        lane.v.speed += (0 - lane.v.speed) * Math.min(1, dt * 10);
        lane.v.shake = 0;
      } else {
        const targetDist = clamp(p.distance, 0, raceDist);
        const targetSpeed = p.finished ? 0 : clamp(p.speed, 0, 1.2);
        lane.v.dist += (targetDist - lane.v.dist) * kDist;
        if (targetDist >= raceDist) lane.v.dist = raceDist;
        lane.v.speed += (targetSpeed - lane.v.speed) * kSpeed;
        lane.v.shake += (clamp(p.shake || 0, 0, 1) - lane.v.shake) * (1 - Math.exp(-dt * 8));
      }
    }
  }

  function updateClock(now) {
    const phase = app.phase;
    const cfg = app.config;
    if (phase === 'countdown') {
      const rem = Math.max(0, app.timer.endsAt - now);
      const total = app.timer.totalMs || cfg.countdownMs;
      setText(dom.rcDigits, (rem / 1000).toFixed(2).padStart(5, '0'));
      dom.rcBar.style.transform = 'scaleX(' + clamp(rem / total, 0, 1).toFixed(4) + ')';
      const maxSec = Math.max(1, Math.ceil(cfg.countdownMs / 1000));
      const n = clamp(Math.ceil(rem / 1000), 1, maxSec);
      if (n !== app.cd.digit) {
        app.cd.digit = n;
        setText(dom.cdDigit, String(n));
        if (dom.cdDigit.animate) {
          try {
            dom.cdDigit.animate(
              [{ transform: 'scale(1.42) rotate(-3deg)', opacity: 0.25 }, { transform: 'scale(1) rotate(0deg)', opacity: 1 }],
              { duration: 480, easing: 'cubic-bezier(0.16, 1.2, 0.3, 1)' }
            );
          } catch (err) { /* 忽略动画异常 */ }
        }
        if (app.sfxAllowed) sfx('tick');
      }
      if (dom.cdRing) dom.cdRing.style.strokeDashoffset = String(CD_RING_C * (1 - clamp(rem / total, 0, 1)));
    } else if (phase === 'racing') {
      const rem = Math.max(0, app.timer.endsAt - now);
      const total = app.timer.totalMs || cfg.raceDurationMs;
      setText(dom.rcDigits, (rem / 1000).toFixed(2));
      dom.rcBar.style.transform = 'scaleX(' + clamp(rem / total, 0, 1).toFixed(4) + ')';
      const urgent = rem <= 5000 && rem > 0;
      if (urgent !== app.urgent) {
        app.urgent = urgent;
        dom.raceClock.classList.toggle('is-urgent', urgent);
      }
    }
  }

  function renderScene(now, dt) {
    if (!track) return;
    const sceneLanes = new Array(LANE_COUNT);
    for (let i = 0; i < LANE_COUNT; i += 1) {
      const lane = app.lanes[i];
      const p = lane.player;
      sceneLanes[i] = {
        occupied: !!p,
        color: lane.color,
        vDist: lane.v.dist,
        vSpeed: lane.v.speed,
        finished: p ? p.finished : false,
        connected: p ? p.connected : true,
      };
    }
    track.render({ phase: app.phase, time: app.timeSec, dt, lanes: sceneLanes, raceDistanceM: app.config.raceDistanceM });
    updateClock(now);

    app.uiAcc += dt;
    if (app.uiAcc >= 0.075) {
      app.uiAcc = 0;
      updateLaneLive();
      if (app.phase === 'countdown' || app.phase === 'racing') updateLeaderboard();
    }

    // 领奖台头像动画 + 自动回大厅倒计时
    if (app.results.open) {
      const rem = Math.max(0, app.results.timerEndsAt - now);
      const sec = Math.max(0, Math.ceil(rem / 1000));
      if (sec !== app.results.lastSec) {
        app.results.lastSec = sec;
        dom.autoNextSec.textContent = String(sec);
      }
      dom.autoNextBar.style.transform = 'scaleX(' + clamp(rem / (app.results.totalMs || 10000), 0, 1).toFixed(4) + ')';
      if (app.results.avatars.length) {
        app.avatarAcc += dt;
        if (app.avatarAcc >= 0.04) {
          app.avatarAcc = 0;
          for (const av of app.results.avatars) {
            window.ScreenTrack.renderRunnerAvatar(av.canvas, {
              size: av.size, quality: app.pixelQuality, color: av.color, lane: av.lane, time: app.timeSec, seed: av.seed,
            });
          }
        }
      }
    }
    if (confetti) confetti.update(dt, app.timeSec, app.phase === 'finished' && app.results.open);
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
    dom.resetBtnLobby.addEventListener('click', requestReset);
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
      if (dom.qrImg.getAttribute('src')) {
        dom.qrImg.hidden = true;
        showQrFallback('二维码图片加载失败，请使用上方链接加入');
      }
    });
  }

  function init() {
    audio = new window.ScreenAudio();
    track = new window.ScreenTrack.TrackRenderer(dom.trackCanvas);
    confetti = new window.ScreenTrack.Confetti(dom.fxCanvas);
    createLaneRuntime();
    if (dom.cdRing) {
      const r = dom.cdRing.r && dom.cdRing.r.baseVal ? dom.cdRing.r.baseVal.value : 160;
      CD_RING_C = 2 * Math.PI * r;
      dom.cdRing.style.strokeDasharray = CD_RING_C + ' ' + CD_RING_C;
      dom.cdRing.style.strokeDashoffset = '0';
    }
    buildLaneDom();
    buildJoinDots();
    buildLbGhosts();
    applyConfigTexts();
    fitStage();
    bindUiEvents();
    renderNet();
    refreshAllUI();
    loadJoinInfo(0);
    connect();
    requestAnimationFrame(frame);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
