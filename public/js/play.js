(function () {
  'use strict';

  /* ========================================================================
   * Shake Rush · 手机控制器主逻辑
   * 协议契约见 docs/protocol.md：welcome / state / tick / player:joined / pong / error
   * 所有昵称均通过 textContent / createElement 渲染，绝不拼接 innerHTML。
   * ====================================================================== */

  var STORAGE = {
    name: 'shakeRush.name',
    clientId: 'shakeRush.clientId',
    playerId: 'shakeRush.playerId'
  };

  var DEFAULT_CONFIG = {
    room: 'MAIN',
    maxPlayers: 8,
    maxNameLength: 12,
    laneColors: ['#FF6A3D', '#2ED9FF', '#FFD84D', '#8BFF5A', '#B38CFF', '#FF7EC8', '#FFA53D', '#5B8CFF'],
    tickRate: 30,
    countdownMs: 3000,
    raceDurationMs: 30000,
    raceDistanceM: 200,
    finishWindowMs: 5000,
    resultMs: 10000,
    maxSpeedMps: 8.5,
    tapRateCap: 8,
    tapWindowMs: 750,
    shakeBonusFactor: 0.55
  };

  var CONTROL_INTERVAL_MS = 50;      // 20Hz 控制包
  var PING_INTERVAL_MS = 5000;       // 5s 心跳
  var PONG_TIMEOUT_MS = 9000;        // 心跳超时判定假死
  var CONNECT_TIMEOUT_MS = 9000;     // 连接 / welcome 看门狗
  var JOIN_TIMEOUT_MS = 5000;        // player:join 回执看门狗
  var VIEWS = ['boot', 'join', 'wait', 'lobby', 'race', 'result'];
  var CLIENT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
  var COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;

  /* ---------------- 小工具 ---------------- */
  function byId(id) { return document.getElementById(id); }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }
  function num(v, fallback) { return (typeof v === 'number' && isFinite(v)) ? v : fallback; }
  function safeColor(c, fallback) { return (typeof c === 'string' && COLOR_RE.test(c)) ? c : (fallback || '#FF6A3D'); }
  function assign(target) {
    for (var i = 1; i < arguments.length; i++) {
      var src = arguments[i];
      if (!src) continue;
      for (var k in src) { if (Object.prototype.hasOwnProperty.call(src, k)) target[k] = src[k]; }
    }
    return target;
  }
  var perfNow = (typeof performance !== 'undefined' && typeof performance.now === 'function')
    ? function () { return performance.now(); }
    : function () { return Date.now(); };

  function setText(el, text) {
    if (!el) return;
    if (el.__txt !== text) { el.__txt = text; el.textContent = text; }
  }
  function setHidden(el, hide) {
    if (!el) return;
    if (el.hidden !== !!hide) el.hidden = !!hide;
  }
  function toggleClass(el, cls, on) {
    if (!el) return;
    if (el.classList.contains(cls) !== !!on) el.classList.toggle(cls, !!on);
  }
  function setVar(el, name, value) {
    if (!el) return;
    var cache = el.__vars || (el.__vars = {});
    if (cache[name] !== value) { cache[name] = value; el.style.setProperty(name, value); }
  }
  function buzz(pattern) {
    try { if (typeof navigator.vibrate === 'function') navigator.vibrate(pattern); } catch (err) { /* 忽略 */ }
  }
  function lsGet(key) { try { return window.localStorage.getItem(key); } catch (err) { return null; } }
  function lsSet(key, value) {
    try {
      if (value === null || value === undefined || value === '') window.localStorage.removeItem(key);
      else window.localStorage.setItem(key, value);
    } catch (err) { /* 隐私模式等场景忽略 */ }
  }

  function cleanName(raw) {
    return String(raw === null || raw === undefined ? '' : raw)
      .replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }
  function nameLength(s) { return Array.from(s).length; }
  function sliceCodePoints(s, max) { return Array.from(s).slice(0, max).join(''); }

  function makeClientId() {
    var bytes = new Uint8Array(16);
    var filled = false;
    try {
      var c = window.crypto || window.msCrypto;
      if (c && typeof c.getRandomValues === 'function') { c.getRandomValues(bytes); filled = true; }
    } catch (err) { filled = false; }
    if (!filled) {
      for (var i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    var hex = 'c';
    for (var j = 0; j < bytes.length; j++) hex += (bytes[j] < 16 ? '0' : '') + bytes[j].toString(16);
    return hex;
  }
  function ensureClientId() {
    var stored = lsGet(STORAGE.clientId);
    if (stored && CLIENT_ID_RE.test(stored)) return stored;
    var fresh = makeClientId();
    lsSet(STORAGE.clientId, fresh);
    return fresh;
  }

  /* ---------------- 配置 / 状态归一化 ---------------- */
  function normalizeConfig(raw) {
    var c = assign({}, DEFAULT_CONFIG);
    if (raw && typeof raw === 'object') {
      if (typeof raw.room === 'string' && raw.room) c.room = raw.room;
      if (typeof raw.maxPlayers === 'number' && raw.maxPlayers > 0) c.maxPlayers = Math.floor(raw.maxPlayers);
      if (typeof raw.maxNameLength === 'number' && raw.maxNameLength > 0) c.maxNameLength = Math.floor(raw.maxNameLength);
      if (Array.isArray(raw.laneColors) && raw.laneColors.length) c.laneColors = raw.laneColors.slice();
      if (typeof raw.countdownMs === 'number' && raw.countdownMs > 0) c.countdownMs = raw.countdownMs;
      if (typeof raw.raceDurationMs === 'number' && raw.raceDurationMs > 0) c.raceDurationMs = raw.raceDurationMs;
      if (typeof raw.raceDistanceM === 'number' && raw.raceDistanceM > 0) c.raceDistanceM = raw.raceDistanceM;
      if (typeof raw.finishWindowMs === 'number' && raw.finishWindowMs > 0) c.finishWindowMs = raw.finishWindowMs;
      if (typeof raw.resultMs === 'number' && raw.resultMs > 0) c.resultMs = raw.resultMs;
      if (typeof raw.maxSpeedMps === 'number' && raw.maxSpeedMps > 0) c.maxSpeedMps = raw.maxSpeedMps;
      if (typeof raw.tapRateCap === 'number' && raw.tapRateCap > 0) c.tapRateCap = raw.tapRateCap;
      if (typeof raw.tapWindowMs === 'number' && raw.tapWindowMs > 0) c.tapWindowMs = raw.tapWindowMs;
      if (typeof raw.shakeBonusFactor === 'number' && raw.shakeBonusFactor >= 0) c.shakeBonusFactor = raw.shakeBonusFactor;
    }
    while (c.laneColors.length < c.maxPlayers) c.laneColors.push(DEFAULT_CONFIG.laneColors[c.laneColors.length % DEFAULT_CONFIG.laneColors.length]);
    return c;
  }

  function normalizeState(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var players = [];
    if (Array.isArray(raw.players)) {
      for (var i = 0; i < raw.players.length; i++) {
        var p = raw.players[i];
        if (!p || typeof p.id !== 'string') continue;
        var lane = num(p.lane, 0);
        players.push({
          id: p.id,
          name: typeof p.name === 'string' ? p.name : '',
          color: safeColor(p.color, config.laneColors[lane % config.laneColors.length] || '#FF6A3D'),
          lane: lane,
          connected: p.connected !== false,
          distance: num(p.distance, 0),
          speed: num(p.speed, 0),
          finished: p.finished === true,
          finishTimeMs: (typeof p.finishTimeMs === 'number' && isFinite(p.finishTimeMs)) ? p.finishTimeMs : null,
          rank: num(p.rank, 0),
          tapRate: clamp(num(p.tapRate, 0), 0, 60),
          shake: clamp(num(p.shake, 0), 0, 1)
        });
      }
    }
    var phase = (raw.phase === 'lobby' || raw.phase === 'countdown' || raw.phase === 'racing' || raw.phase === 'finished') ? raw.phase : 'lobby';
    return {
      room: typeof raw.room === 'string' ? raw.room : config.room,
      phase: phase,
      round: num(raw.round, 0),
      phaseEndsAt: (typeof raw.phaseEndsAt === 'number' && isFinite(raw.phaseEndsAt)) ? raw.phaseEndsAt : null,
      elapsedMs: Math.max(0, num(raw.elapsedMs, 0)),
      closing: raw.closing === true,
      players: players
    };
  }

  /* ---------------- DOM 引用 ---------------- */
  var els = {};
  function cacheEls() {
    var pairs = [
      ['app', 'app'],
      ['connPill', 'conn-pill'], ['connText', 'conn-text'], ['toast', 'toast'],
      ['view_boot', 'view-boot'], ['view_join', 'view-join'], ['view_wait', 'view-wait'],
      ['view_lobby', 'view-lobby'], ['view_race', 'view-race'], ['view_result', 'view-result'],
      ['bootTitle', 'boot-title'], ['bootSub', 'boot-sub'], ['bootAction', 'boot-action'], ['bootNote', 'boot-note'],
      ['joinForm', 'join-form'], ['nameInput', 'name-input'], ['nameCounter', 'name-counter'], ['nameField', 'name-field'],
      ['joinError', 'join-error'], ['btnJoin', 'btn-join'], ['btnJoinLabel', 'btn-join-label'], ['joinCount', 'join-count'],
      ['waitKicker', 'wait-kicker'], ['waitTitle', 'wait-title'], ['waitSub', 'wait-sub'],
      ['waitTimer', 'wait-timer'], ['waitTimerNum', 'wait-timer-num'], ['waitError', 'wait-error'],
      ['lobbyAvatarText', 'lobby-avatar-text'], ['lobbyLane', 'lobby-lane'], ['lobbyName', 'lobby-name'],
      ['sensePanel', 'sense-panel'], ['lobbySenseStatus', 'lobby-sense-status'], ['lobbySenseBtn', 'lobby-sense-btn'],
      ['lobbyRing', 'lobby-ring'], ['lobbyEnergyNum', 'lobby-energy-num'], ['lobbySenseTip', 'lobby-sense-tip'],
      ['lobbyTapBtn', 'lobby-tap-btn'], ['lobbyFx', 'lobby-fx'],
      ['lobbyPlayerCount', 'lobby-player-count'], ['lobbyPlayerList', 'lobby-player-list'], ['btnLeave', 'btn-leave'],
      ['raceName', 'race-name'], ['raceRound', 'race-round'], ['raceRank', 'race-rank'], ['raceTotal', 'race-total'],
      ['timerBlock', 'timer-block'], ['timerCap', 'timer-cap'], ['raceTimer', 'race-timer'],
      ['raceDistance', 'race-distance'], ['raceDistTotal', 'race-dist-total'], ['trackFill', 'track-fill'], ['trackMarkers', 'track-markers'], ['trackFinishLabel', 'track-finish-label'],
      ['raceSpeed', 'race-speed'], ['speedFill', 'speed-fill'], ['raceRing', 'race-ring'], ['raceEnergyNum', 'race-energy-num'],
      ['raceEnergyHint', 'race-energy-hint'], ['raceTapRate', 'race-tap-rate'], ['tapFill', 'tap-fill'],
      ['energyStrip', 'energy-strip'], ['btnCharge', 'btn-charge'],
      ['tapLeft', 'tap-left'], ['tapRight', 'tap-right'], ['tapLeftRipples', 'tap-left-ripples'], ['tapRightRipples', 'tap-right-ripples'],
      ['closingBanner', 'closing-banner'], ['closingLeft', 'closing-left'],
      ['raceFootHint', 'race-foot-hint'], ['controlZone', 'control-zone'],
      ['countdownOverlay', 'countdown-overlay'], ['countdownBadge', 'countdown-badge'], ['countdownNum', 'countdown-num'],
      ['goFlash', 'go-flash'], ['goFlashText', 'go-flash-text'], ['finishOverlay', 'finish-overlay'], ['finishTime', 'finish-time'], ['finishRank', 'finish-rank'], ['finishSub', 'finish-sub'],
      ['raceFx', 'race-fx'],
      ['resultHero', 'result-hero'], ['resultRound', 'result-round'], ['resultKicker', 'result-kicker'], ['resultTitle', 'result-title'], ['resultMedal', 'result-medal'],
      ['resultRank', 'result-rank'], ['resultRankEcho', 'result-rank-echo'], ['resultTotal', 'result-total'],
      ['resultFinishTime', 'result-finish-time'], ['resultFinishCard', 'result-finish-card'],
      ['resultDistance', 'result-distance'], ['resultDistTotal', 'result-dist-total'], ['resultDot', 'result-dot'],
      ['resultName', 'result-name'], ['resultSub', 'result-sub'], ['resultList', 'result-list'], ['resultNextNum', 'result-next-num'], ['resultNextFill', 'result-next-fill']
    ];
    for (var i = 0; i < pairs.length; i++) els[pairs[i][0]] = byId(pairs[i][1]);
  }

  /* ---------------- 运行态 ---------------- */
  var config = assign({}, DEFAULT_CONFIG);
  var state = null;                 // 最近一次 state / welcome.state
  var latestTick = null;            // 当前阶段最新 tick
  var lastTickServerTime = 0;
  var lastStateServerTime = 0;
  var serverOffset = 0;             // serverTime - Date.now()
  var phaseRef = { remainingMs: 0, at: 0 };
  var currentView = null;

  var ws = null;
  var socketSeq = 0;
  var wsOpen = false;
  var connected = false;
  var welcomed = false;
  var hadWelcome = false;
  var reconnectAttempt = 0;
  var reconnectTimer = null;
  var connectWatchdog = null;
  var pingTimer = null;
  var awaitingPongSince = 0;
  var latencyMs = null;
  var takenOver = false;
  var unloading = false;

  var joinPending = false;
  var joinPendingAuto = false;
  var joinWatchdog = null;
  var wantJoin = false;             // 本地有已加入意图（刷新/断线后自动恢复）
  var joinError = '';
  var joinErrorKind = '';

  var me = { clientId: '', name: '', playerId: '', color: '#FF6A3D', lane: 0, joined: false };
  var meFinished = false;
  var meFinishTimeMs = null;
  var meFinishRank = 0;
  var meThemeColor = '';
  var reconnectToastPending = false;

  var hiddenFlag = !!document.hidden;
  var windowFocused = true;
  var controlTimer = null;
  var pendingTaps = 0;
  var localTapTimes = [];
  var padPointers = { left: [], right: [] };
  var padHitTimers = { left: null, right: null };
  var padSideToggle = 0;
  var closingUiCache = '';
  var tapRateCache = '';
  var tapFillCache = '';
  var finishSubCache = '';
  var footHintCache = '';

  var engine = null;
  var lastCountdownN = -1;
  var shownSpeed = 0;
  var speedTarget = 0;
  var speedScaleCache = '';
  var trackFillCache = '';
  var resultFillCache = '';
  var markerSig = '';
  var markerEls = {};
  var goFlashTimer = null;
  var toastTimer = null;
  var denyTimers = {};
  var lastFrameAt = 0;

  function raceDistance() { return config.raceDistanceM || 80; }
  function findPlayer(players, id) {
    if (!players || !id) return null;
    for (var i = 0; i < players.length; i++) if (players[i] && players[i].id === id) return players[i];
    return null;
  }

  /* ---------------- 提示条 ---------------- */
  function showToast(text, duration) {
    if (!els.toast || !text) return;
    els.toast.textContent = text;
    els.toast.classList.add('is-show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastTimer = null;
      if (els.toast) els.toast.classList.remove('is-show');
    }, duration || 2200);
  }

  /* ---------------- 连接状态显示 ---------------- */
  function setConn(kind, text) {
    if (els.connPill.dataset.state !== kind) els.connPill.dataset.state = kind;
    setText(els.connText, text);
  }
  function updateConnDisplay() {
    if (takenOver) { setConn('takeover', '连接已被接管'); return; }
    if (connected) {
      setConn('online', latencyMs === null ? '已连接' : '已连接 · ' + latencyMs + 'ms');
      return;
    }
    if (reconnectAttempt > 0) { setConn('offline', '连接断开，正在重连…'); return; }
    setConn('connecting', '正在连接…');
  }
  function updateConnLatency() {
    if (connected && !takenOver) {
      setConn('online', latencyMs === null ? '已连接' : '已连接 · ' + latencyMs + 'ms');
    }
  }

  /* ========================================================================
   * WebSocket 连接 / 重连
   * ====================================================================== */
  function wsUrl() {
    return (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws';
  }
  function wsSend(obj) {
    if (!ws || !wsOpen || ws.readyState !== 1) return false;
    try { ws.send(JSON.stringify(obj)); return true; } catch (err) { return false; }
  }
  function clearReconnectTimer() {
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  }
  function clearConnectWatchdog() {
    if (connectWatchdog) { clearTimeout(connectWatchdog); connectWatchdog = null; }
  }
  function clearPing() {
    if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
    awaitingPongSince = 0;
  }
  function clearJoinWatchdog() {
    if (joinWatchdog) { clearTimeout(joinWatchdog); joinWatchdog = null; }
  }

  function scheduleReconnect() {
    clearReconnectTimer();
    var attempt = Math.max(1, reconnectAttempt);
    var base = Math.min(4000, 500 * Math.pow(2, attempt - 1));
    var delay = Math.round(base * (0.75 + Math.random() * 0.5));
    delay = Math.max(250, Math.min(4000, delay));
    reconnectTimer = setTimeout(function () {
      reconnectTimer = null;
      connect();
    }, delay);
  }

  function connect() {
    if (takenOver || unloading) return;
    if (ws && (ws.readyState === 0 || ws.readyState === 1)) return;
    clearReconnectTimer();
    var socket;
    try {
      socket = new WebSocket(wsUrl());
    } catch (err) {
      reconnectAttempt += 1;
      updateConnDisplay();
      scheduleReconnect();
      return;
    }
    var seq = ++socketSeq;
    ws = socket;
    wsOpen = false;
    updateConnDisplay();
    clearConnectWatchdog();
    connectWatchdog = setTimeout(function () {
      connectWatchdog = null;
      if (seq !== socketSeq) return;
      hardDropSocket();
    }, CONNECT_TIMEOUT_MS);
    socket.onopen = function () {
      if (seq !== socketSeq) return;
      /* 等待服务端立即推送 welcome；超时由看门狗兜底 */
    };
    socket.onmessage = function (ev) {
      if (seq !== socketSeq) return;
      handleRawMessage(ev ? ev.data : null);
    };
    socket.onerror = function () { /* onclose 随后触发，由 onclose 统一处理 */ };
    socket.onclose = function (ev) {
      if (seq !== socketSeq) return;
      handleSocketClosed(ev ? ev.code : 0);
    };
  }

  function hardDropSocket() {
    clearConnectWatchdog();
    socketSeq += 1;
    var old = ws;
    ws = null;
    wsOpen = false;
    if (old) {
      old.onopen = null; old.onmessage = null; old.onerror = null; old.onclose = null;
      try { old.close(); } catch (err) { /* ignore */ }
    }
    handleDisconnected(4000);
  }

  function handleSocketClosed(code) {
    clearConnectWatchdog();
    var old = ws;
    ws = null;
    wsOpen = false;
    if (old) { old.onopen = null; old.onmessage = null; old.onerror = null; old.onclose = null; }
    handleDisconnected(code);
  }

  function handleDisconnected(code) {
    connected = false;
    welcomed = false;
    wsOpen = false;
    clearPing();
    clearJoinWatchdog();
    joinPending = false;
    joinPendingAuto = false;
    setJoinBusy(false);
    latencyMs = null;
    me.joined = false;
    meFinished = false;
    latestTick = null;
    lastTickServerTime = 0;
    speedTarget = 0;
    shownSpeed = 0;
    stopControlLoop(true);
    closeGoFlash();
    setHidden(els.finishOverlay, true);
    if (code === 4001) {
      takenOver = true;
      updateConnDisplay();
      renderView();
      return;
    }
    if (unloading) return;
    reconnectAttempt += 1;
    updateConnDisplay();
    renderView();
    scheduleReconnect();
  }

  function ensureConnectedSoon() {
    if (takenOver || unloading) return;
    if (ws && (ws.readyState === 0 || ws.readyState === 1)) return;
    if (ws) {
      socketSeq += 1;
      try { ws.onopen = null; ws.onmessage = null; ws.onerror = null; ws.onclose = null; ws.close(); } catch (err) { /* ignore */ }
      ws = null;
      wsOpen = false;
    }
    if (reconnectTimer) { clearReconnectTimer(); connect(); }
  }

  /* ---------------- 心跳 ---------------- */
  function startPing() {
    clearPing();
    pingTimer = setInterval(pingTick, PING_INTERVAL_MS);
    pingTick();
  }
  function pingTick() {
    if (!wsOpen) return;
    var now = Date.now();
    if (awaitingPongSince && now - awaitingPongSince > PONG_TIMEOUT_MS) {
      /* 连接假死：直接换一条新连接 */
      hardDropSocket();
      return;
    }
    if (!awaitingPongSince) awaitingPongSince = now;
    wsSend({ type: 'ping', t: now });
  }
  function handlePong(msg) {
    awaitingPongSince = 0;
    if (typeof msg.t === 'number' && isFinite(msg.t)) {
      var rtt = Date.now() - msg.t;
      if (rtt >= 0 && rtt < 60000) { latencyMs = Math.round(rtt); updateConnLatency(); }
    }
  }

  /* ========================================================================
   * 消息处理
   * ====================================================================== */
  function handleRawMessage(data) {
    if (typeof data !== 'string') return;
    var msg;
    try { msg = JSON.parse(data); } catch (err) { return; }
    if (!msg || typeof msg !== 'object') return;
    switch (msg.type) {
      case 'welcome': handleWelcome(msg); break;
      case 'state': handleStateMessage(msg); break;
      case 'tick': handleTick(msg); break;
      case 'player:joined': handlePlayerJoined(msg); break;
      case 'pong': handlePong(msg); break;
      case 'error': handleServerError(msg); break;
      default: break;
    }
  }

  function handleWelcome(msg) {
    clearConnectWatchdog();
    connected = true;
    welcomed = true;
    wsOpen = true;
    reconnectAttempt = 0;
    awaitingPongSince = 0;
    latencyMs = null;
    var prevHadWelcome = hadWelcome;
    hadWelcome = true;
    config = normalizeConfig(msg.config);
    var serverTime = (typeof msg.serverTime === 'number' && isFinite(msg.serverTime)) ? msg.serverTime : Date.now();
    serverOffset = serverTime - Date.now();
    lastStateServerTime = 0;
    startPing();
    applyState(msg.state, serverTime, { fromWelcome: true });
    reconnectToastPending = prevHadWelcome;
    if (wantJoin) {
      if (!me.clientId || !me.name) {
        wantJoin = false;
        lsSet(STORAGE.playerId, null);
      } else {
        sendJoin(me.name, true);
      }
    }
    updateConnDisplay();
    updateJoinForm();
    renderView();
  }

  function handleStateMessage(msg) {
    if (!msg.state) return;
    var st = (typeof msg.serverTime === 'number' && isFinite(msg.serverTime)) ? msg.serverTime : Date.now();
    applyState(msg.state, st, { fromWelcome: false });
    renderView();
  }

  function handleTick(msg) {
    if (!state) return;
    if (msg.phase !== state.phase) return;
    if (msg.phase !== 'countdown' && msg.phase !== 'racing') return;
    var st = (typeof msg.serverTime === 'number' && isFinite(msg.serverTime)) ? msg.serverTime : 0;
    if (st && st <= lastTickServerTime) return;
    if (!Array.isArray(msg.players)) return;
    if (st) lastTickServerTime = st;
    var rem = (typeof msg.remainingMs === 'number' && isFinite(msg.remainingMs)) ? Math.max(0, msg.remainingMs) : 0;
    var players = [];
    for (var i = 0; i < msg.players.length; i++) {
      var p = msg.players[i];
      if (!p || typeof p.id !== 'string') continue;
      players.push({
        id: p.id,
        distance: num(p.distance, 0),
        speed: clamp(num(p.speed, 0), 0, 1),
        tapRate: clamp(num(p.tapRate, 0), 0, 60),
        shake: clamp(num(p.shake, 0), 0, 1),
        finished: p.finished === true,
        finishTimeMs: (typeof p.finishTimeMs === 'number' && isFinite(p.finishTimeMs)) ? p.finishTimeMs : null,
        rank: num(p.rank, 0)
      });
    }
    latestTick = {
      phase: msg.phase,
      serverTime: st,
      remainingMs: rem,
      elapsedMs: Math.max(0, num(msg.elapsedMs, 0)),
      closing: msg.closing === true,
      players: players
    };
    if (msg.phase === 'racing') {
      /* 以 tick 同步收尾窗口与截止时间，状态广播到达前也能立刻展示 */
      state.closing = msg.closing === true;
      state.elapsedMs = latestTick.elapsedMs;
      if (typeof msg.phaseEndsAt === 'number' && isFinite(msg.phaseEndsAt)) state.phaseEndsAt = msg.phaseEndsAt;
    }
    phaseRef = { remainingMs: rem, at: perfNow() };
    if (state.phase === 'racing') {
      var tm = findPlayer(players, me.playerId);
      if (tm) speedTarget = meFinished ? 0 : tm.speed;
      if (me.joined) checkMeFinished();
    }
    if (currentView !== 'race') return;
    updateRaceData();
  }

  function applyState(rawState, serverTime, opts) {
    opts = opts || {};
    var next = normalizeState(rawState);
    if (!next) return;
    if (!opts.fromWelcome && typeof serverTime === 'number' && serverTime < lastStateServerTime) return;
    if (typeof serverTime === 'number') {
      lastStateServerTime = serverTime;
      if (!opts.fromWelcome) serverOffset = serverTime - Date.now();
    }
    var prevPhase = state ? state.phase : null;
    state = next;
    /* 同步自己的身份信息 / 检测是否被移出赛场 */
    if (me.joined) {
      var sp = findPlayer(state.players, me.playerId);
      if (sp) {
        me.name = sp.name;
        me.color = sp.color;
        me.lane = sp.lane;
        lsSet(STORAGE.name, me.name);
      } else {
        leaveMembershipLocally('你已离开赛场，可重新加入');
      }
    }
    if (prevPhase !== state.phase) {
      onPhaseChange(prevPhase, state.phase);
    }
    if (state.phase === 'racing' && me.joined) {
      checkMeFinished();
    }
  }

  function leaveMembershipLocally(message) {
    stopControlLoop(true);
    me.joined = false;
    meFinished = false;
    meFinishTimeMs = null;
    meFinishRank = 0;
    wantJoin = false;
    me.playerId = '';
    lsSet(STORAGE.playerId, null);
    resetEngineEnergy();
    latestTick = null;
    joinError = message || '';
    joinErrorKind = 'REMOVED';
    renderErrorBoxes();
  }

  /* ---------------- player:join ---------------- */
  function sendJoin(name, auto) {
    if (!wsOpen || joinPending) return;
    if (!me.clientId) me.clientId = ensureClientId();
    joinPending = true;
    joinPendingAuto = !!auto;
    if (auto) {
      me.name = name;
    } else {
      setJoinError('', '');
      setJoinBusy(true);
    }
    if (!wsSend({ type: 'player:join', name: name, clientId: me.clientId })) {
      joinPending = false;
      joinPendingAuto = false;
      setJoinBusy(false);
      return;
    }
    clearJoinWatchdog();
    joinWatchdog = setTimeout(onJoinTimeout, JOIN_TIMEOUT_MS);
  }

  function setJoinBusy(busy) {
    if (els.btnJoin) els.btnJoin.disabled = !!busy;
    setText(els.btnJoinLabel, busy ? '加入中…' : '加入赛场');
    if (els.nameInput) els.nameInput.readOnly = !!busy;
  }

  function onJoinTimeout() {
    joinWatchdog = null;
    if (!joinPending) return;
    joinPending = false;
    joinPendingAuto = false;
    setJoinBusy(false);
    if (wantJoin && !me.joined) {
      wantJoin = false;
      me.playerId = '';
      lsSet(STORAGE.playerId, null);
      joinError = '恢复选手身份超时，请重新加入';
      joinErrorKind = 'TIMEOUT';
    } else if (!me.joined) {
      joinError = '加入超时，请检查网络后重试';
      joinErrorKind = 'TIMEOUT';
    }
    renderErrorBoxes();
    renderView();
  }

  function handlePlayerJoined(msg) {
    clearJoinWatchdog();
    joinPending = false;
    joinPendingAuto = false;
    setJoinBusy(false);
    var cid = typeof msg.clientId === 'string' && CLIENT_ID_RE.test(msg.clientId) ? msg.clientId : me.clientId;
    me.clientId = cid || ensureClientId();
    if (typeof msg.playerId === 'string' && msg.playerId) me.playerId = msg.playerId;
    if (typeof msg.name === 'string' && msg.name) me.name = msg.name;
    me.color = safeColor(msg.color, '#FF6A3D');
    me.lane = num(msg.lane, 0);
    me.joined = true;
    wantJoin = true;
    meFinished = false;
    meFinishTimeMs = null;
    meFinishRank = 0;
    speedTarget = 0;
    shownSpeed = 0;
    lsSet(STORAGE.clientId, me.clientId);
    lsSet(STORAGE.name, me.name);
    lsSet(STORAGE.playerId, me.playerId);
    setJoinError('', '');
    try { if (document.activeElement && typeof document.activeElement.blur === 'function') document.activeElement.blur(); } catch (err) { /* ignore */ }
    clearLocalInputs();
    resetEngineEnergy();
    try { engine.start(); } catch (err) { /* ignore */ }
    renderEngineUI();
    var toastText = '';
    if (msg.reconnected === true && reconnectToastPending) toastText = '已重新连接，身份已恢复';
    else if (msg.reconnected === true) toastText = '已恢复上次的选手身份';
    else if (reconnectToastPending) toastText = '已重新连接';
    reconnectToastPending = false;
    if (toastText) showToast(toastText);
    /* 刷新/重连恢复时可能已处于 racing 甚至已冲线，先同步一次状态 */
    checkMeFinished();
    updatePadLockState();
    updateTapRateUI(perfNow(), true);
    renderView();
    syncControlLoop();
  }

  function handleServerError(msg) {
    var code = msg && typeof msg.code === 'string' ? msg.code : 'INTERNAL';
    var message = (msg && typeof msg.message === 'string' && msg.message) ? msg.message : '操作失败，请稍后重试';
    if (joinPending) {
      clearJoinWatchdog();
      joinPending = false;
      joinPendingAuto = false;
      setJoinBusy(false);
      wantJoin = false;
      me.joined = false;
      me.playerId = '';
      lsSet(STORAGE.playerId, null);
      joinError = message;
      joinErrorKind = code;
      flashJoinError();
      renderErrorBoxes();
      renderView();
      if ((code === 'NAME_INVALID' || code === 'BAD_MESSAGE') && currentView === 'join') {
        try { els.nameInput.focus(); } catch (err) { /* ignore */ }
      }
      return;
    }
    if (code === 'NOT_JOINED') {
      if (me.joined) {
        clearLocalInputs();
        stopControlLoop(true);
        me.joined = false;
        meFinished = false;
        meFinishTimeMs = null;
        meFinishRank = 0;
        wantJoin = false;
        me.playerId = '';
        lsSet(STORAGE.playerId, null);
        showToast(message);
        renderView();
      } else if (currentView !== 'boot' && currentView !== 'join') {
        showToast(message);
      }
      return;
    }
    if (code === 'RATE_LIMITED') { showToast('操作太频繁，请稍后再试'); return; }
    showToast(message);
  }

  /* ========================================================================
   * 阶段切换 / 控制循环
   * ====================================================================== */
  function setPhaseRefFromState() {
    var rem = 0;
    if (state && typeof state.phaseEndsAt === 'number') {
      rem = Math.max(0, state.phaseEndsAt - (Date.now() + serverOffset));
    }
    phaseRef = { remainingMs: rem, at: perfNow() };
  }
  function remainingNow() {
    return Math.max(0, phaseRef.remainingMs - (perfNow() - phaseRef.at));
  }

  function resetEngineEnergy() {
    if (engine) engine.resetEnergy();
  }

  function formatFinishTime(ms) {
    if (typeof ms !== 'number' || !isFinite(ms) || ms < 0) return '--:--.--';
    var totalCs = Math.floor(ms / 10);
    var mm = Math.floor(totalCs / 6000);
    var ss = Math.floor((totalCs % 6000) / 100);
    var cc = totalCs % 100;
    return (mm < 10 ? '0' : '') + mm + ':' + (ss < 10 ? '0' : '') + ss + '.' + (cc < 10 ? '0' : '') + cc;
  }
  function playerFinishTime(p) {
    if (!p) return null;
    return (typeof p.finishTimeMs === 'number' && isFinite(p.finishTimeMs) && p.finishTimeMs >= 0) ? p.finishTimeMs : null;
  }
  function isClosingNow() {
    return !!(state && state.phase === 'racing' && state.closing === true);
  }

  function onPhaseChange(prev, next) {
    latestTick = null;
    lastTickServerTime = 0;
    meFinished = false;
    meFinishTimeMs = null;
    meFinishRank = 0;
    speedTarget = 0;
    shownSpeed = 0;
    speedScaleCache = '';
    trackFillCache = '';
    lastCountdownN = -1;
    closingUiCache = '';
    finishSubCache = '';
    footHintCache = '';
    closeGoFlash();
    stopControlLoop(true);
    if (next === 'lobby') {
      resetEngineEnergy();
      if (prev && prev !== 'lobby') { joinError = ''; joinErrorKind = ''; renderErrorBoxes(); }
      resultFillCache = '';
    } else if (next === 'countdown') {
      resetEngineEnergy();
      setPhaseRefFromState();
    } else if (next === 'racing') {
      resetEngineEnergy();
      localTapTimes = [];
      pendingTaps = 0;
      setPhaseRefFromState();
      if (prev === 'countdown' && me.joined) showGoFlash();
    } else if (next === 'finished') {
      stopControlLoop(true);
    }
    updatePadLockState();
    updateClosingUI();
    updateFootHint();
    updateTapRateUI(perfNow(), true);
  }

  function closeGoFlash() {
    if (goFlashTimer) { clearTimeout(goFlashTimer); goFlashTimer = null; }
    if (els.goFlash) els.goFlash.hidden = true;
  }
  function showGoFlash() {
    closeGoFlash();
    if (!els.goFlash) return;
    els.goFlash.hidden = false;
    if (els.goFlashText && typeof els.goFlashText.animate === 'function') {
      try {
        els.goFlashText.animate([
          { opacity: 0, transform: 'scale(0.5) rotate(-8deg)' },
          { opacity: 1, transform: 'scale(1.12) rotate(-4deg)', offset: 0.3 },
          { opacity: 1, transform: 'scale(1) rotate(-4deg)', offset: 0.68 },
          { opacity: 0, transform: 'scale(1.28) rotate(-4deg)' }
        ], { duration: 820, easing: 'cubic-bezier(.2,.9,.25,1)', fill: 'forwards' });
      } catch (err) { /* ignore */ }
    }
    goFlashTimer = setTimeout(function () {
      goFlashTimer = null;
      if (els.goFlash) els.goFlash.hidden = true;
    }, 840);
  }

  function checkMeFinished() {
    if (meFinished || !state || state.phase !== 'racing' || !me.joined) return;
    var fin = false;
    var rank = 0;
    var finishMs = null;
    if (latestTick && latestTick.phase === 'racing') {
      var tm = findPlayer(latestTick.players, me.playerId);
      if (tm && tm.finished) { fin = true; rank = tm.rank; finishMs = tm.finishTimeMs; }
    }
    if (!fin) {
      var sp = findPlayer(state.players, me.playerId);
      if (sp && sp.finished) { fin = true; rank = sp.rank; finishMs = sp.finishTimeMs; }
    }
    if (!fin) return;
    meFinished = true;
    meFinishRank = rank > 0 ? rank : 0;
    meFinishTimeMs = (typeof finishMs === 'number' && isFinite(finishMs)) ? finishMs : null;
    speedTarget = 0;
    onMeFinished();
  }

  function onMeFinished() {
    stopControlLoop(true);
    buzz([25, 40, 70]);
    renderFinishOverlay();
    if (currentView === 'race' && state && state.phase === 'racing') setHidden(els.finishOverlay, false);
    updatePadLockState();
    updateFootHint();
    updateRaceData();
  }

  function updateFinishSub(force) {
    if (!meFinished || !els.finishSub) return;
    var text;
    if (isClosingNow()) {
      var rem = remainingNow();
      text = '等待收尾 · 还剩 ' + (rem / 1000).toFixed(1) + ' 秒';
    } else {
      text = '等待其他选手冲线…';
    }
    if (force || finishSubCache !== text) { finishSubCache = text; setText(els.finishSub, text); }
  }
  function renderFinishOverlay() {
    setText(els.finishTime, formatFinishTime(meFinishTimeMs));
    setText(els.finishRank, meFinishRank > 0 ? String(meFinishRank) : '–');
    updateFinishSub(true);
  }

  function canControlNow() {
    if (unloading || takenOver || hiddenFlag || !windowFocused) return false;
    if (!wsOpen || !connected || !me.joined) return false;
    if (!state || state.phase !== 'racing' || meFinished) return false;
    if (currentView !== 'race') return false;
    return true;
  }

  function roundShake(v) { return Math.round(clamp(v, 0, 1) * 100) / 100; }
  function clearTapCounters() {
    pendingTaps = 0;
    localTapTimes = [];
    tapRateCache = '';
    tapFillCache = '';
  }
  function releasePadVisuals() {
    padPointers.left = [];
    padPointers.right = [];
    padSideToggle = 0;
    toggleClass(els.tapLeft, 'is-down', false);
    toggleClass(els.tapRight, 'is-down', false);
    toggleClass(els.tapLeft, 'is-hit', false);
    toggleClass(els.tapRight, 'is-hit', false);
    if (padHitTimers.left) { clearTimeout(padHitTimers.left); padHitTimers.left = null; }
    if (padHitTimers.right) { clearTimeout(padHitTimers.right); padHitTimers.right = null; }
    if (els.tapLeftRipples) els.tapLeftRipples.textContent = '';
    if (els.tapRightRipples) els.tapRightRipples.textContent = '';
  }
  function clearLocalInputs() {
    clearTapCounters();
    releasePadVisuals();
    updateTapRateUI(perfNow(), true);
  }

  function sendControlNow() {
    if (!canControlNow()) return false;
    var taps = clamp(Math.floor(pendingTaps), 0, 12);
    pendingTaps = 0;
    var shake = engine ? roundShake(engine.getEnergy()) : 0;
    return wsSend({ type: 'player:control', taps: taps, shake: clamp(shake, 0, 1) });
  }
  function controlTick() {
    if (!controlTimer) return;
    if (!canControlNow()) { syncControlLoop(); return; }
    sendControlNow();
  }
  function startControlLoop() {
    if (controlTimer) return;
    if (!canControlNow()) return;
    controlTimer = setInterval(controlTick, CONTROL_INTERVAL_MS);
    controlTick();
  }
  function stopControlLoop(resetInputs) {
    if (controlTimer) { clearInterval(controlTimer); controlTimer = null; }
    if (resetInputs) {
      clearTapCounters();
      releasePadVisuals();
      resetEngineEnergy();
      updateEnergyUI();
      updateTapRateUI(perfNow(), true);
    }
    updatePadLockState();
  }
  function syncControlLoop() {
    if (canControlNow()) {
      if (!controlTimer) startControlLoop();
    } else if (controlTimer || pendingTaps > 0) {
      stopControlLoop(true);
    }
  }

  /* ========================================================================
   * 视图切换与渲染
   * ====================================================================== */
  function computeView() {
    if (takenOver) return 'boot';
    if (!connected || !welcomed) return 'boot';
    if (wantJoin && !me.joined) return 'boot';
    var phase = state ? state.phase : 'lobby';
    if (!me.joined) return phase === 'lobby' ? 'join' : 'wait';
    if (phase === 'lobby') return 'lobby';
    if (phase === 'countdown' || phase === 'racing') return 'race';
    return 'result';
  }

  function renderView() {
    var target = computeView();
    if (target !== currentView) {
      currentView = target;
      for (var i = 0; i < VIEWS.length; i++) {
        var v = VIEWS[i];
        setHidden(els['view_' + v], v !== target);
      }
      document.body.dataset.view = target;
      onEnterView(target);
    }
    renderCurrentView();
    syncControlLoop();
  }

  function onEnterView(view) {
    if (view === 'race') {
      lastCountdownN = -1;
      shownSpeed = 0;
      speedTarget = 0;
      speedScaleCache = '';
      trackFillCache = '';
      closingUiCache = '';
      finishSubCache = '';
      footHintCache = '';
      tapRateCache = '';
      tapFillCache = '';
      closeGoFlash();
    } else {
      closeGoFlash();
      setHidden(els.finishOverlay, true);
      setHidden(els.countdownOverlay, true);
      setHidden(els.closingBanner, true);
    }
    if (view !== 'boot') { els.view_boot.dataset.mode = 'none'; }
    renderEngineUI();
    updateClosingUI();
    updateFootHint();
    updatePadLockState();
    updateTapRateUI(perfNow(), true);
  }

  function renderCurrentView() {
    switch (currentView) {
      case 'boot': renderBoot(); break;
      case 'join': renderJoin(); break;
      case 'wait': renderWait(); break;
      case 'lobby': renderLobby(); break;
      case 'race': renderRaceStatic(); break;
      case 'result': renderResult(); break;
      default: break;
    }
  }

  function renderBoot() {
    var mode, title, sub;
    if (takenOver) {
      mode = 'takeover';
      title = '此身份已在其他页面接入';
      sub = '同一选手身份同时只能由一个页面控制。若要回到这里继续比赛，请点击下方按钮。';
    } else if (wantJoin && !me.joined && welcomed) {
      mode = 'resume';
      title = '正在恢复选手身份…';
      sub = '正在用本机保存的选手信息重新加入赛场';
    } else if (!welcomed && reconnectAttempt > 0) {
      mode = 'reconnect';
      title = '连接断开，正在重连…';
      sub = wantJoin ? '正在恢复你的选手身份，请稍候' : '正在重新连接赛场，请稍候';
    } else {
      mode = 'connecting';
      title = '正在连接赛场…';
      sub = wantJoin ? '将自动恢复上次的选手身份' : '正在接入现场大屏，请稍候';
    }
    if (els.view_boot.dataset.mode !== mode) els.view_boot.dataset.mode = mode;
    setText(els.bootTitle, title);
    setText(els.bootSub, sub);
    setHidden(els.bootAction, mode !== 'takeover');
  }

  function renderJoin() {
    if (els.nameInput.value === '' && me.name) els.nameInput.value = me.name;
    var count = state ? state.players.length : 0;
    setText(els.joinCount, '已有 ' + count + ' 位选手就位');
    renderErrorBoxes();
    updateJoinForm();
  }

  function renderWait() {
    var phase = state ? state.phase : 'lobby';
    if (phase === 'finished') {
      setText(els.waitKicker, 'ROUND COMPLETE');
      setText(els.waitTitle, '即将开始下一轮');
      setText(els.waitSub, '本轮成绩展示中，稍后自动回到大厅，请留在本页等待');
      setHidden(els.waitTimer, false);
    } else {
      setText(els.waitKicker, 'ROUND IN PROGRESS');
      setText(els.waitTitle, '比赛进行中');
      setText(els.waitSub, '请稍候，本轮结束后自动进入下一轮');
      setHidden(els.waitTimer, true);
    }
    renderErrorBoxes();
  }

  function applyMeTheme(color) {
    var c = safeColor(color, '#FF6A3D');
    if (meThemeColor !== c) { meThemeColor = c; els.app.style.setProperty('--me', c); }
  }

  function renderLobby() {
    if (!state) return;
    var sp = findPlayer(state.players, me.playerId);
    var name = (sp && sp.name) || me.name || '选手';
    var color = safeColor((sp && sp.color) || me.color, '#FF6A3D');
    var lane = sp ? sp.lane : me.lane;
    applyMeTheme(color);
    setText(els.lobbyName, name);
    setText(els.lobbyLane, '#' + (lane + 1) + ' 赛道');
    var first = nameLength(name) ? Array.from(name)[0] : '?';
    setText(els.lobbyAvatarText, first.toUpperCase());
    buildLobbyPlayers();
    renderEngineUI();
  }

  function buildLobbyPlayers() {
    if (!state) return;
    var list = els.lobbyPlayerList;
    list.textContent = '';
    for (var i = 0; i < state.players.length; i++) {
      var p = state.players[i];
      var li = document.createElement('li');
      li.className = 'player-chip' + (p.id === me.playerId ? ' is-me' : '') + (p.connected ? '' : ' is-offline');
      li.style.setProperty('--c', safeColor(p.color, '#8A97B8'));
      var dot = document.createElement('span');
      dot.className = 'player-chip-dot';
      li.appendChild(dot);
      var nm = document.createElement('span');
      nm.className = 'player-chip-name';
      nm.textContent = p.name;
      li.appendChild(nm);
      if (p.id === me.playerId) {
        var tag = document.createElement('span');
        tag.className = 'player-chip-me-tag';
        tag.textContent = '我';
        li.appendChild(tag);
      }
      var ln = document.createElement('span');
      ln.className = 'player-chip-lane';
      ln.textContent = '#' + (p.lane + 1);
      li.appendChild(ln);
      list.appendChild(li);
    }
    setText(els.lobbyPlayerCount, state.players.length + ' / ' + (config.maxPlayers || 8));
  }

  /* ---------------- 加入表单 ---------------- */
  function updateJoinForm() {
    var max = config.maxNameLength || 12;
    var cleaned = cleanName(els.nameInput.value);
    var len = nameLength(cleaned);
    var over = len > max;
    setText(els.nameCounter, len + '/' + max);
    toggleClass(els.nameCounter, 'is-over', over);
    toggleClass(els.nameCounter, 'is-ok', !over && len > 0);
    var invalidByError = !!joinError && (joinErrorKind === 'empty' || joinErrorKind === 'long' || joinErrorKind === 'NAME_INVALID');
    toggleClass(els.nameField, 'is-invalid', over || invalidByError);
    if (els.btnJoin) els.btnJoin.disabled = joinPending;
  }

  function setJoinError(message, kind) {
    joinError = message || '';
    joinErrorKind = kind || '';
    renderErrorBoxes();
    updateJoinForm();
  }
  function flashJoinError() {
    if (!els.joinError || els.joinError.hidden) return;
    els.joinError.classList.remove('is-shake');
    /* 触发重排以重播动画 */
    void els.joinError.offsetWidth;
    els.joinError.classList.add('is-shake');
  }
  function renderErrorBoxes() {
    var has = !!joinError;
    setHidden(els.joinError, !has);
    setText(els.joinError, has ? joinError : '');
    setHidden(els.waitError, !has);
    setText(els.waitError, has ? joinError : '');
  }

  function attemptManualJoin() {
    if (joinPending) return;
    if (!connected || !welcomed || !wsOpen) { showToast('正在连接赛场，请稍候…'); return; }
    if (state && state.phase !== 'lobby') {
      setJoinError('比赛进行中，请等待下一轮开始', 'ROOM_LOCKED');
      renderView();
      return;
    }
    var max = config.maxNameLength || 12;
    var cleaned = cleanName(els.nameInput.value);
    var len = nameLength(cleaned);
    if (len === 0) {
      setJoinError('请输入昵称', 'empty');
      flashJoinError();
      buzz(16);
      try { els.nameInput.focus(); } catch (err) { /* ignore */ }
      return;
    }
    if (len > max) {
      setJoinError('昵称最多 ' + max + ' 个字符', 'long');
      flashJoinError();
      buzz(16);
      return;
    }
    me.name = cleaned;
    lsSet(STORAGE.name, cleaned);
    setJoinError('', '');
    sendJoin(cleaned, false);
  }

  /* ---------------- 体感状态 UI ---------------- */
  var SENSE_INFO = {
    idle: { label: '进入赛场后即可开启体感', btn: '', hint: '无体感时点右侧按钮蓄力' },
    insecure: { label: '当前连接不支持体感', btn: '', hint: '点「手动蓄力」或用 S 键' },
    unsupported: { label: '当前浏览器不支持体感，连点加速照常可用', btn: '', hint: '点「手动蓄力」为摇一摇加成' },
    prompt: { label: '开启体感后即可摇一摇', btn: '开启体感', hint: '也可点「手动蓄力」' },
    requesting: { label: '正在请求体感权限…', btn: '', hint: '等待授权中…' },
    denied: { label: '未获得体感权限，可重试；连点加速 + 手动蓄力照常可用', btn: '重新授权', hint: '点「手动蓄力」为摇一摇加成' },
    listening: { label: '正在等待体感数据…', btn: '', hint: '可先点「手动蓄力」' },
    active: { label: '体感已开启，摇一摇手机加成！', btn: '', hint: '摇一摇手机加成中' },
    'no-events': { label: '未检测到体感数据，设备可能不支持；请用连点加速 + 手动蓄力', btn: '重试体感', hint: '点「手动蓄力」为摇一摇加成' }
  };
  var SENSE_TIPS = {
    idle: '摇一摇手机，能量越高开跑后加成越多。现在就可以试一下！',
    insecure: '当前连接不支持体感：连点加速照常可用；开跑后可点「手动蓄力」获得摇一摇加成。',
    unsupported: '当前浏览器不支持体感：连点加速照常可用；开跑后可点「手动蓄力」获得摇一摇加成。',
    prompt: '点击右侧「开启体感」，在系统弹窗中允许访问动作与方向后即可摇一摇。',
    requesting: '请在系统弹窗中允许访问动作与方向。',
    denied: '未获得体感权限：可点击「重新授权」重试；连点加速与「手动蓄力」照常可用。',
    listening: '正在等待体感数据…你也可以先点按「蓄力」测试手感。',
    active: '体感已开启！现在摇一摇手机试试，能量越高开跑后加成越多。',
    'no-events': '未检测到体感数据，设备或浏览器可能不支持；可用「点按蓄力测试」或比赛中的「手动蓄力」。'
  };

  function renderEngineUI() {
    if (!engine) return;
    var st = engine.getStatus();
    var info = SENSE_INFO[st] || SENSE_INFO.idle;
    var tip = SENSE_TIPS[st] || SENSE_TIPS.idle;
    setText(els.lobbySenseStatus, info.label);
    setText(els.lobbySenseTip, tip);
    if (els.sensePanel.dataset.status !== st) els.sensePanel.dataset.status = st;
    if (info.btn) {
      setHidden(els.lobbySenseBtn, false);
      setText(els.lobbySenseBtn, info.btn);
      els.lobbySenseBtn.disabled = false;
    } else {
      setHidden(els.lobbySenseBtn, true);
    }
    var insecure = st === 'insecure';
    var notes = document.querySelectorAll('[data-insecure]');
    for (var i = 0; i < notes.length; i++) setHidden(notes[i], !insecure);
    setText(els.raceEnergyHint, info.hint);
    if (els.energyStrip) {
      var sensorState = st === 'active' ? 'active' : 'idle';
      if (els.energyStrip.dataset.sensor !== sensorState) els.energyStrip.dataset.sensor = sensorState;
    }
    updateFootHint();
  }

  /* ---------------- 等待大厅 / 比赛 HUD ---------------- */
  function updatePadLockState() {
    var locked = !(state && state.phase === 'racing' && !meFinished);
    toggleClass(els.tapLeft, 'is-locked', locked);
    toggleClass(els.tapRight, 'is-locked', locked);
    toggleClass(els.btnCharge, 'is-locked', locked);
  }

  function updateFootHint() {
    if (!els.raceFootHint) return;
    var st = engine ? engine.getStatus() : 'unsupported';
    var closing = isClosingNow();
    var text;
    if (state && state.phase === 'racing') {
      if (meFinished) text = closing ? '已冲线 · 等待收尾结束' : '已冲线 · 等待其他选手冲线';
      else if (closing) text = '最后机会！继续连点冲线，仍按冲线时间排名';
      else if (st === 'insecure') text = '连点加速 · 无体感时点「手动蓄力」加成';
      else if (st === 'active') text = '连点加速 · 摇一摇手机加成更快';
      else text = '左右交替连点加速 · 摇一摇或手动蓄力加成';
    } else {
      text = '左右交替连点加速 · 摇一摇加成更快';
    }
    if (footHintCache !== text) { footHintCache = text; setText(els.raceFootHint, text); }
  }

  function updateClosingUI() {
    if (!state || !els.closingBanner) return;
    var racing = state.phase === 'racing';
    var closing = isClosingNow();
    var showBanner = racing && closing && !meFinished && currentView === 'race';
    if (els.closingBanner.hidden === showBanner) els.closingBanner.hidden = !showBanner;
    if (showBanner) setText(els.closingLeft, (remainingNow() / 1000).toFixed(1));
    var key = (state.phase || '') + '|' + (closing ? 'closing' : 'normal') + '|' + (meFinished ? 'me-finished' : 'me-running') + '|' + (currentView || '');
    if (closingUiCache !== key) {
      closingUiCache = key;
      updateFootHint();
      updatePadLockState();
    }
  }

  function renderRaceStatic() {
    if (!state) return;
    syncRaceOverlays();
    updateRaceData();
  }

  function syncRaceOverlays() {
    var phase = state ? state.phase : null;
    var showCountdown = phase === 'countdown' && currentView === 'race';
    setHidden(els.countdownOverlay, !showCountdown);
    if (showCountdown) updateCountdownUI();
    var showFinish = phase === 'racing' && meFinished && currentView === 'race';
    setHidden(els.finishOverlay, !showFinish);
    if (showFinish) renderFinishOverlay();
    updateClosingUI();
    updateFootHint();
  }

  function updateCountdownUI() {
    var rem = remainingNow();
    var total = config.countdownMs || 3000;
    var frac = clamp(rem / total, 0, 1);
    setVar(els.countdownBadge, '--frac', frac.toFixed(3));
    var n = Math.max(1, Math.ceil(rem / 1000));
    if (n !== lastCountdownN) {
      lastCountdownN = n;
      setText(els.countdownNum, String(n));
      popCountdownNum();
      buzz(18);
    }
  }
  function popCountdownNum() {
    if (els.countdownNum && typeof els.countdownNum.animate === 'function') {
      try {
        els.countdownNum.animate([
          { transform: 'scale(1.32)', opacity: 0.35 },
          { transform: 'scale(1)', opacity: 1 }
        ], { duration: 320, easing: 'cubic-bezier(.2,1.4,.4,1)' });
      } catch (err) { /* ignore */ }
    }
  }

  function ensureTrackMarkers() {
    if (!state) return;
    var src = (latestTick && latestTick.phase === state.phase) ? latestTick.players : state.players;
    var cmap = {};
    var i;
    for (i = 0; i < state.players.length; i++) cmap[state.players[i].id] = state.players[i].color;
    var parts = [];
    for (i = 0; i < src.length; i++) parts.push(src[i].id + ':' + (cmap[src[i].id] || ''));
    var sig = parts.join('|') + '#' + me.playerId;
    if (sig === markerSig) return;
    markerSig = sig;
    markerEls = {};
    els.trackMarkers.textContent = '';
    for (i = 0; i < src.length; i++) {
      var p = src[i];
      var dot = document.createElement('span');
      dot.className = 'track-dot' + (p.id === me.playerId ? ' is-me' : '');
      dot.style.setProperty('--c', safeColor(cmap[p.id], p.id === me.playerId ? me.color : '#8A97B8'));
      els.trackMarkers.appendChild(dot);
      markerEls[p.id] = dot;
    }
  }

  function updateMarkerPositions() {
    if (!state) return;
    var dist = raceDistance();
    var src = (latestTick && latestTick.phase === state.phase) ? latestTick.players : state.players;
    for (var i = 0; i < src.length; i++) {
      var p = src[i];
      var el = markerEls[p.id];
      if (!el) continue;
      var pos = dist > 0 ? clamp(p.distance / dist, 0, 1) * 100 : 0;
      var s = pos.toFixed(1);
      if (el.__pos !== s) { el.__pos = s; el.style.left = s + '%'; }
    }
  }

  function updateRaceData() {
    if (!state) return;
    var phase = state.phase;
    var stateMe = findPlayer(state.players, me.playerId);
    var tickMe = (latestTick && latestTick.phase === state.phase) ? findPlayer(latestTick.players, me.playerId) : null;
    var total = (latestTick && latestTick.phase === state.phase) ? latestTick.players.length : state.players.length;
    var name = stateMe ? stateMe.name : me.name;
    var color = safeColor(stateMe ? stateMe.color : me.color, '#FF6A3D');
    applyMeTheme(color);
    setText(els.raceName, name || '选手');
    setText(els.raceRound, '第 ' + (state.round || 0) + ' 轮');
    setText(els.raceDistTotal, String(raceDistance()));
    setText(els.trackFinishLabel, String(raceDistance()));
    setText(els.raceTotal, '/ 共 ' + Math.max(0, total) + ' 人');
    var rank = 0, dist = 0, fin = false;
    if (phase === 'racing') {
      if (tickMe) { rank = tickMe.rank; dist = tickMe.distance; fin = tickMe.finished; }
      else if (stateMe) { rank = stateMe.rank; dist = stateMe.distance; fin = stateMe.finished; }
    }
    setText(els.raceRank, phase === 'racing' && rank > 0 ? String(rank) : '–');
    var distClamped = clamp(dist, 0, raceDistance());
    setText(els.raceDistance, distClamped.toFixed(1));
    var pctStr = (raceDistance() > 0 ? (distClamped / raceDistance()) * 100 : 0).toFixed(2);
    if (trackFillCache !== pctStr) { trackFillCache = pctStr; els.trackFill.style.width = pctStr + '%'; }
    ensureTrackMarkers();
    updateMarkerPositions();
    updatePadLockState();
    updateClosingUI();
    updateFootHint();
    if (phase === 'racing' && fin && !meFinished) { checkMeFinished(); return; }
    if (meFinished && phase === 'racing' && currentView === 'race') {
      setHidden(els.finishOverlay, false);
      setText(els.finishTime, formatFinishTime(meFinishTimeMs));
      setText(els.finishRank, meFinishRank > 0 ? String(meFinishRank) : (rank > 0 ? String(rank) : '–'));
      updateFinishSub();
    }
  }

  function renderResult() {
    if (!state) return;
    var meP = findPlayer(state.players, me.playerId);
    var meName = (meP && meP.name) || me.name || '选手';
    var color = safeColor((meP && meP.color) || me.color, '#FF6A3D');
    applyMeTheme(color);
    var total = state.players.length;
    var rank = meP ? meP.rank : 0;
    var finished = !!(meP && meP.finished === true);
    var finishMs = finished ? playerFinishTime(meP) : null;
    var dist = meP ? clamp(meP.distance, 0, raceDistance()) : 0;
    var distText = dist.toFixed(1);
    var formatted = finished ? (finishMs !== null ? formatFinishTime(finishMs) : '—') : '';
    var rankText = rank > 0 ? String(rank) : '–';
    setText(els.resultRound, '第 ' + (state.round || 0) + ' 轮');
    setText(els.resultKicker, finished ? 'PHOTO FINISH · 官方成绩' : 'OFFICIAL RESULT · 官方成绩');
    setText(els.resultTitle, finished ? '冲线！' : ('第 ' + rankText + ' 名'));
    setText(els.resultRank, rankText);
    setText(els.resultRankEcho, rankText);
    setText(els.resultTotal, String(total));
    setText(els.resultDistance, distText);
    setText(els.resultDistTotal, String(raceDistance()));
    setText(els.resultFinishTime, finished ? formatted : '未完赛');
    toggleClass(els.resultFinishCard, 'is-unfinished', !finished);
    setText(els.resultName, meName);
    setText(els.resultSub, finished ? ('冲线用时 ' + formatted + ' · 共 ' + total + ' 位骑手') : ('未完赛 · 距离 ' + distText + ' m'));
    els.resultDot.style.background = color;
    els.resultDot.style.boxShadow = '0 0 0 1.5px rgba(255, 255, 255, 0.7), 0 0 9px ' + color;
    els.resultHero.dataset.finished = finished ? 'true' : 'false';
    var tier = finished && rank === 1 ? 'gold' : finished && rank === 2 ? 'silver' : finished && rank === 3 ? 'bronze' : 'none';
    if (els.resultHero.dataset.tier !== tier) els.resultHero.dataset.tier = tier;
    var medal = finished && rank === 1 ? '冠军' : finished && rank === 2 ? '亚军' : finished && rank === 3 ? '季军' : '';
    if (medal) { setHidden(els.resultMedal, false); setText(els.resultMedal, medal); } else setHidden(els.resultMedal, true);
    renderResultList();
    resultFillCache = '';
    updateResultFrame();
  }

  function renderResultList() {
    var list = els.resultList;
    list.textContent = '';
    if (!state) return;
    var sorted = state.players.slice().sort(function (a, b) {
      var ar = a.rank > 0 ? a.rank : 999;
      var br = b.rank > 0 ? b.rank : 999;
      return ar - br || a.lane - b.lane;
    });
    for (var i = 0; i < sorted.length; i++) {
      var p = sorted[i];
      var pFin = p.finished === true;
      var pMs = pFin ? playerFinishTime(p) : null;
      var pDist = clamp(p.distance, 0, raceDistance()).toFixed(1);
      var li = document.createElement('li');
      li.className = 'result-row' + (p.id === me.playerId ? ' is-me' : '') + (p.connected ? '' : ' is-offline') + (pFin ? ' is-finished' : ' is-unfinished');
      li.dataset.rank = String(p.rank || '');
      li.dataset.finished = pFin ? 'true' : 'false';
      li.style.setProperty('--c', safeColor(p.color, '#8A97B8'));
      var rk = document.createElement('span');
      rk.className = 'result-row-rank';
      rk.textContent = p.rank > 0 ? String(p.rank) : '–';
      li.appendChild(rk);
      var dot = document.createElement('span');
      dot.className = 'result-row-dot';
      li.appendChild(dot);
      var nm = document.createElement('span');
      nm.className = 'result-row-name';
      nm.textContent = p.name;
      li.appendChild(nm);
      if (p.id === me.playerId) {
        var tag = document.createElement('span');
        tag.className = 'result-row-me';
        tag.textContent = '我';
        li.appendChild(tag);
      }
      var ds = document.createElement('span');
      ds.className = 'result-row-res' + (pFin ? ' is-finished' : ' is-unfinished');
      ds.textContent = pFin ? ('冲线 ' + (pMs !== null ? formatFinishTime(pMs) : '—')) : ('未完赛 · ' + pDist + ' m');
      li.appendChild(ds);
      list.appendChild(li);
    }
  }

  /* ========================================================================
   * 帧循环：倒计时 / 计时 / 速度插值 / 能量条 / 结果倒计时
   * ====================================================================== */
  function energyColor(e) {
    var t = clamp(e, 0, 1);
    var from, to, k;
    if (t < 0.5) { from = [111, 231, 176]; to = [246, 196, 83]; k = t / 0.5; }
    else { from = [246, 196, 83]; to = [255, 122, 77]; k = (t - 0.5) / 0.5; }
    return 'rgb(' + Math.round(from[0] + (to[0] - from[0]) * k) + ',' + Math.round(from[1] + (to[1] - from[1]) * k) + ',' + Math.round(from[2] + (to[2] - from[2]) * k) + ')';
  }
  function applyRing(ring, pct, color, numEl) {
    if (!ring) return;
    var cache = ring.__ring || (ring.__ring = {});
    if (cache.pct !== pct) { cache.pct = pct; ring.style.setProperty('--p', String(pct)); }
    if (cache.color !== color) { cache.color = color; ring.style.setProperty('--ring-color', color); }
    if (numEl) setText(numEl, String(pct));
  }
  function updateEnergyUI() {
    if (!engine) return;
    var energy = engine.getEnergy();
    var pct = Math.round(energy * 100);
    var color = energyColor(energy);
    applyRing(els.lobbyRing, pct, color, els.lobbyEnergyNum);
    applyRing(els.raceRing, pct, color, els.raceEnergyNum);
  }

  function computeLocalTapRate(now) {
    var win = tapWindowMs();
    var cutoff = now - win;
    while (localTapTimes.length > 0 && localTapTimes[0] < cutoff) localTapTimes.shift();
    var raw = localTapTimes.length / (win / 1000);
    return clamp(raw, 0, config.tapRateCap || 8);
  }
  function tapWindowMs() {
    return (config.tapWindowMs && config.tapWindowMs > 0) ? config.tapWindowMs : 750;
  }
  function updateTapRateUI(now, force) {
    if (!els.raceTapRate) return;
    var rate = 0;
    if (state && state.phase === 'racing' && !meFinished) {
      rate = computeLocalTapRate(now);
    } else if (force || !state || state.phase !== 'racing') {
      localTapTimes = [];
    }
    var rateStr = (Math.round(rate * 10) / 10).toFixed(1) + ' 次/秒';
    if (tapRateCache !== rateStr) { tapRateCache = rateStr; setText(els.raceTapRate, rateStr); }
    var cap = config.tapRateCap || 8;
    var f = (Math.round(clamp(rate / cap, 0, 1) * 100) / 100).toFixed(2);
    if (tapFillCache !== f) { tapFillCache = f; els.tapFill.style.transform = 'scaleX(' + f + ')'; }
  }

  function renderSpeedValue() {
    var kmh = Math.round(shownSpeed * (config.maxSpeedMps || 8.5) * 3.6);
    setText(els.raceSpeed, String(kmh));
    var f = clamp(shownSpeed, 0, 1);
    var fStr = (Math.round(f * 200) / 200).toFixed(3);
    if (speedScaleCache !== fStr) {
      speedScaleCache = fStr;
      els.speedFill.style.transform = 'scaleX(' + fStr + ')';
    }
  }

  function updateRaceFrame(now, dt) {
    if (!state) return;
    var phase = state.phase;
    if (phase === 'countdown') {
      setText(els.timerCap, '起跑倒计时');
      toggleClass(els.timerBlock, 'is-urgent', false);
      toggleClass(els.timerBlock, 'is-closing', false);
      if (els.closingBanner && !els.closingBanner.hidden) els.closingBanner.hidden = true;
      setHidden(els.countdownOverlay, false);
      updateCountdownUI();
      var remC = remainingNow();
      setText(els.raceTimer, (remC / 1000).toFixed(1));
      shownSpeed = 0;
      renderSpeedValue();
      updateTapRateUI(now, false);
      return;
    }
    setHidden(els.countdownOverlay, true);
    if (phase !== 'racing') return;
    var remaining = remainingNow();
    var closing = isClosingNow();
    setText(els.timerCap, closing ? '收尾冲刺' : (meFinished ? '已冲线' : '剩余时间'));
    setText(els.raceTimer, (remaining / 1000).toFixed(1));
    toggleClass(els.timerBlock, 'is-urgent', !closing && remaining <= 5000 && remaining > 0);
    toggleClass(els.timerBlock, 'is-closing', closing);
    var target = meFinished ? 0 : speedTarget;
    var k = 1 - Math.exp(-dt * 14);
    shownSpeed += (target - shownSpeed) * k;
    if (Math.abs(target - shownSpeed) < 0.0008) shownSpeed = target;
    renderSpeedValue();
    updateTapRateUI(now, false);
    updateClosingUI();
    if (meFinished) updateFinishSub(false);
  }

  function updateResultFrame() {
    if (!state || state.phase !== 'finished') return;
    var totalMs = config.resultMs || 10000;
    var rem = state.phaseEndsAt ? Math.max(0, state.phaseEndsAt - (Date.now() + serverOffset)) : 0;
    setText(els.resultNextNum, (rem / 1000).toFixed(1));
    var pct = clamp(rem / totalMs, 0, 1);
    var w = (Math.round(pct * 200) / 2) + '%';
    if (resultFillCache !== w) { resultFillCache = w; els.resultNextFill.style.width = w; }
  }

  function updateWaitFrame() {
    if (!state || state.phase !== 'finished') return;
    var rem = state.phaseEndsAt ? Math.max(0, state.phaseEndsAt - (Date.now() + serverOffset)) : 0;
    setText(els.waitTimerNum, (rem / 1000).toFixed(1));
  }

  function frame(now) {
    requestAnimationFrame(frame);
    var dt = Math.max(0, Math.min(0.1, (now - lastFrameAt) / 1000));
    lastFrameAt = now;
    if (hiddenFlag) return;
    updateEnergyUI();
    if (currentView === 'race') updateRaceFrame(now, dt);
    else if (currentView === 'result') updateResultFrame();
    else if (currentView === 'wait') updateWaitFrame();
  }

  /* ========================================================================
   * 体感 / 蓄力输入
   * ====================================================================== */
  function handleEngineStatus() {
    renderEngineUI();
  }

  function pulseElement(el) {
    if (!el || typeof el.animate !== 'function') return;
    if (el.__pulse) { try { el.__pulse.cancel(); } catch (err) { /* ignore */ } }
    try {
      el.__pulse = el.animate([
        { transform: 'scale(1.13)', filter: 'brightness(1.55)' },
        { transform: 'scale(1)', filter: 'brightness(1)' }
      ], { duration: 260, easing: 'cubic-bezier(.2,1.4,.4,1)' });
    } catch (err) { /* ignore */ }
  }

  function retriggerClass(el, cls, duration) {
    if (!el) return;
    el.classList.remove(cls);
    void el.offsetWidth;
    el.classList.add(cls);
    if (el['__t_' + cls]) clearTimeout(el['__t_' + cls]);
    el['__t_' + cls] = setTimeout(function () { el.classList.remove(cls); el['__t_' + cls] = null; }, duration || 320);
  }

  function removeFloatLater(node) {
    setTimeout(function () { if (node && node.parentNode) node.parentNode.removeChild(node); }, 780);
  }

  function spawnFloat(layer, anchor, text, isTap) {
    if (!layer || !anchor) return;
    var layerRect = layer.getBoundingClientRect();
    var anchorRect = anchor.getBoundingClientRect();
    var x = anchorRect.left + anchorRect.width / 2 - layerRect.left;
    var y = anchorRect.top - layerRect.top - 2;
    /* 避免靠近屏幕边缘的锚点让飘字被裁切 */
    x = clamp(x, 52, Math.max(52, layerRect.width - 52));
    if (y < 6) y = 6;
    while (layer.childElementCount >= 6) layer.removeChild(layer.firstChild);
    var span = document.createElement('span');
    span.className = 'float-pop' + (isTap ? ' is-tap' : '');
    span.textContent = text;
    span.style.left = Math.round(x) + 'px';
    span.style.top = Math.round(y) + 'px';
    layer.appendChild(span);
    removeFloatLater(span);
  }

  function handleShakeSignal(evt) {
    if (!evt || !engine) return;
    if (currentView !== 'race' && currentView !== 'lobby') { engine.resetEnergy(); return; }
    if (hiddenFlag || !windowFocused) { engine.resetEnergy(); return; }
    var gainPct = Math.round((evt.gain || 0) * 100);
    var isTap = evt.source !== 'motion';
    if (evt.source === 'motion') buzz(14);
    else if (evt.source === 'tap') buzz(8);
    var label = isTap ? '蓄力 +' + gainPct : '摇动 +' + gainPct;
    if (currentView === 'race') {
      pulseElement(els.raceRing);
      if (isTap) retriggerClass(els.btnCharge, 'is-tapped', 280);
      spawnFloat(els.raceFx, isTap ? els.btnCharge : els.raceRing, label, isTap);
      if (canControlNow() && !controlTimer) startControlLoop();
    } else {
      pulseElement(els.lobbyRing);
      spawnFloat(els.lobbyFx, isTap ? els.lobbyTapBtn : els.lobbyRing, label, isTap);
    }
  }

  function chargeOnce(source) {
    if (!engine) return;
    engine.manualShake(source || 'tap');
    /* manualShake 会同步触发 handleShakeSignal：在可操控时立即开始/刷新控制循环 */
    if (currentView === 'race' && canControlNow() && !controlTimer) startControlLoop();
  }

  function denyPad(pad) {
    if (!pad) return;
    pad.classList.remove('is-deny');
    void pad.offsetWidth;
    pad.classList.add('is-deny');
    if (denyTimers[pad.id]) clearTimeout(denyTimers[pad.id]);
    denyTimers[pad.id] = setTimeout(function () { pad.classList.remove('is-deny'); denyTimers[pad.id] = null; }, 300);
  }

  /* ---------------- 连点输入（左右加速区 / 键盘） ---------------- */
  function onPreventDefault(e) { try { e.preventDefault(); } catch (err) { /* ignore */ } }

  function flashPadHit(pad) {
    if (!pad) return;
    pad.classList.remove('is-hit');
    void pad.offsetWidth;
    pad.classList.add('is-hit');
    var key = pad === els.tapLeft ? 'left' : 'right';
    if (padHitTimers[key]) clearTimeout(padHitTimers[key]);
    padHitTimers[key] = setTimeout(function () { pad.classList.remove('is-hit'); padHitTimers[key] = null; }, 190);
  }

  function spawnRipple(pad, ripples, clientX, clientY) {
    if (!pad || !ripples) return;
    while (ripples.childElementCount >= 4) ripples.removeChild(ripples.firstChild);
    var rect = pad.getBoundingClientRect();
    var x = clientX;
    var y = clientY;
    if (typeof x !== 'number' || typeof y !== 'number' || (x === 0 && y === 0)) {
      x = rect.left + rect.width / 2;
      y = rect.top + rect.height * 0.45;
    }
    x = clamp(x - rect.left, 0, rect.width);
    y = clamp(y - rect.top, 0, rect.height);
    var span = document.createElement('span');
    span.className = 'tap-ripple';
    span.style.left = Math.round(x) + 'px';
    span.style.top = Math.round(y) + 'px';
    ripples.appendChild(span);
    setTimeout(function () { if (span.parentNode) span.parentNode.removeChild(span); }, 400);
  }

  /** 每次真实点击（pointerdown / 键盘 / 辅助技术）只计 1 次 tap；持续按压不会重复触发。 */
  function registerTap(pad, clientX, clientY, source) {
    if (!canControlNow()) {
      denyPad(pad || els.tapLeft);
      return false;
    }
    var now = perfNow();
    pendingTaps = Math.min(12, pendingTaps + 1);
    localTapTimes.push(now);
    var win = tapWindowMs();
    while (localTapTimes.length > 0 && localTapTimes[0] < now - win) localTapTimes.shift();
    var hitPad = pad;
    if (!hitPad) {
      /* 键盘触发：左右交替给出视觉反馈 */
      hitPad = (padSideToggle++ % 2 === 0) ? els.tapLeft : els.tapRight;
      flashPadHit(hitPad);
      spawnRipple(hitPad, hitPad === els.tapRight ? els.tapRightRipples : els.tapLeftRipples, null, null);
      spawnFloat(els.raceFx, hitPad, '+1', true);
    } else {
      flashPadHit(hitPad);
      spawnRipple(hitPad, hitPad === els.tapRight ? els.tapRightRipples : els.tapLeftRipples, clientX, clientY);
      spawnFloat(els.raceFx, hitPad, '+1', true);
    }
    if (!controlTimer) startControlLoop();
    updateTapRateUI(now, false);
    if (source === 'pointer') buzz(6);
    return true;
  }

  function onPadPointerDown(e, side) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    onPreventDefault(e);
    windowFocused = true;
    var pad = side === 'right' ? els.tapRight : els.tapLeft;
    if (!canControlNow()) { denyPad(pad); return; }
    var id = e.pointerId;
    var ids = padPointers[side];
    if (ids.indexOf(id) === -1) ids.push(id);
    try { pad.setPointerCapture(id); } catch (err) { /* ignore */ }
    pad.classList.add('is-down');
    registerTap(pad, e.clientX, e.clientY, 'pointer');
  }
  function onPadPointerEnd(e, side) {
    var pad = side === 'right' ? els.tapRight : els.tapLeft;
    var id = e.pointerId;
    var ids = padPointers[side];
    var idx = ids.indexOf(id);
    if (idx !== -1) ids.splice(idx, 1);
    try { if (pad.hasPointerCapture && pad.hasPointerCapture(id)) pad.releasePointerCapture(id); } catch (err) { /* ignore */ }
    if (ids.length === 0) pad.classList.remove('is-down');
  }
  function onPadKeyDown(e, side) {
    var key = e.key || '';
    if (key !== 'Enter') return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    if (e.repeat) return;
    var pad = side === 'right' ? els.tapRight : els.tapLeft;
    registerTap(pad, null, null, 'key');
  }
  function onPadClick(e) {
    /* 指针点击已由 pointerdown 计数；仅辅助技术产生的 detail=0 click 在这里补计 */
    onPreventDefault(e);
    if (e.detail !== 0) return;
    if (!canControlNow()) return;
    windowFocused = true;
    registerTap(null, null, null, 'at');
  }
  function onPadContext(e) { onPreventDefault(e); }

  function onChargePointerDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    try { e.preventDefault(); } catch (err) { /* ignore */ }
    windowFocused = true;
    if (!canControlNow()) { denyPad(els.btnCharge); return; }
    chargeOnce('tap');
  }
  function onChargeClick(e) {
    /* 键盘 / 辅助技术触发的 click（detail === 0） */
    if (e.detail !== 0) return;
    if (currentView !== 'race' || !canControlNow()) return;
    windowFocused = true;
    chargeOnce('tap');
  }

  function onLobbyTapDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    try { e.preventDefault(); } catch (err) { /* ignore */ }
    if (currentView !== 'lobby' || hiddenFlag) return;
    if (!engine) return;
    engine.manualShake('tap');
  }
  function onLobbyTapClick(e) {
    if (e.detail !== 0) return;
    if (currentView !== 'lobby' || !engine) return;
    engine.manualShake('tap');
  }

  function requestMotionFromGesture() {
    if (!engine) return;
    /* 关键：同步调用引擎，保留用户手势上下文（iOS 13+ requestPermission） */
    var p = engine.requestPermission();
    if (p && typeof p.then === 'function') {
      p.then(function (ok) {
        if (ok === true && engine.getStatus() === 'active') showToast('体感已开启');
        else if (ok === true && engine.getStatus() === 'listening') showToast('正在检测体感数据…');
        else if (ok === false && engine.getCapability() === 'permission' && engine.getStatus() === 'denied') showToast('未获得体感权限，可继续使用连点加速 / 手动蓄力');
      }, function () { /* ignore */ });
    }
  }

  /* ---------------- 键盘（桌面调试 / 辅助） ---------------- */
  function isEditableTarget(t) {
    if (!t || !t.tagName) return false;
    var tag = t.tagName.toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable === true;
  }
  function isTapKey(e) {
    var code = e.code || '';
    var key = e.key || '';
    return code === 'Space' || code === 'KeyJ' || code === 'KeyF' || key === ' ' || key === 'Spacebar' || key === 'j' || key === 'J' || key === 'f' || key === 'F';
  }
  function onKeyDown(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (isEditableTarget(e.target)) return;
    var code = e.code || '';
    var key = e.key || '';
    var target = e.target;
    /* 焦点在手动蓄力 / 大厅蓄力测试按钮上：只蓄力一次，持续按压不连发 */
    if (target === els.btnCharge && (code === 'Space' || code === 'Enter' || key === ' ' || key === 'Enter')) {
      e.preventDefault();
      if (e.repeat) return;
      windowFocused = true;
      if (currentView === 'race' && canControlNow()) chargeOnce('key');
      else denyPad(els.btnCharge);
      return;
    }
    if (target === els.lobbyTapBtn && (code === 'Space' || code === 'Enter' || key === ' ' || key === 'Enter')) {
      e.preventDefault();
      if (e.repeat) return;
      if (currentView === 'lobby' && engine) engine.manualShake('key');
      return;
    }
    if (isTapKey(e)) {
      if (currentView !== 'race') return;
      e.preventDefault();
      if (e.repeat) return; /* 持续按压（自动重复）不会连续产生 tap */
      windowFocused = true;
      if (!canControlNow()) { denyPad(els.tapLeft); return; }
      registerTap(null, null, null, 'key');
      return;
    }
    var isShake = code === 'KeyS' || key === 's' || key === 'S';
    if (isShake) {
      if (e.repeat) return;
      if (currentView === 'race') {
        e.preventDefault();
        windowFocused = true;
        if (!canControlNow()) { denyPad(els.btnCharge); return; }
        chargeOnce('key');
      } else if (currentView === 'lobby') {
        e.preventDefault();
        if (engine) engine.manualShake('key');
      }
    }
  }

  /* ---------------- 生命周期 ---------------- */
  function onWindowBlur() {
    if (!windowFocused) return;
    windowFocused = false;
    /* 失焦：停发控制包并清零 taps 与能量，回焦后恢复 */
    stopControlLoop(true);
  }
  function onWindowFocus() {
    windowFocused = true;
    if (canControlNow() && !controlTimer) startControlLoop();
  }
  function onVisibilityChange() {
    hiddenFlag = !!document.hidden;
    if (hiddenFlag) {
      stopControlLoop(true);
    } else {
      lastFrameAt = perfNow();
      ensureConnectedSoon();
      syncControlLoop();
    }
  }
  function onPageHide() {
    unloading = true;
    stopControlLoop(true);
    clearPing();
    clearConnectWatchdog();
    clearJoinWatchdog();
    clearReconnectTimer();
    joinPending = false;
    socketSeq += 1;
    var old = ws;
    ws = null;
    wsOpen = false;
    connected = false;
    welcomed = false;
    me.joined = false;
    if (old) {
      old.onopen = null; old.onmessage = null; old.onerror = null; old.onclose = null;
      try { old.close(1000); } catch (err) { /* ignore */ }
    }
  }
  function onPageShow(ev) {
    if (ev && ev.persisted && unloading) {
      unloading = false;
      lastFrameAt = perfNow();
      reconnectAttempt = 0;
      updateConnDisplay();
      renderView();
      connect();
    }
  }

  /* ---------------- 退出赛场 ---------------- */
  function onLeaveClick() {
    if (!me.joined) return;
    if (!connected || !wsOpen) { showToast('连接已断开，正在重连…'); return; }
    wsSend({ type: 'player:leave' });
    stopControlLoop(true);
    me.joined = false;
    meFinished = false;
    meFinishTimeMs = null;
    meFinishRank = 0;
    wantJoin = false;
    me.playerId = '';
    lsSet(STORAGE.playerId, null);
    resetEngineEnergy();
    setJoinError('', '');
    showToast('已退出赛场');
    renderView();
  }

  function onTakeoverContinue() {
    if (!takenOver) return;
    takenOver = false;
    reconnectAttempt = 0;
    connectWatchdog && clearConnectWatchdog();
    updateConnDisplay();
    renderView();
    connect();
  }

  /* ---------------- 事件绑定 ---------------- */
  function bindTapPad(pad, side) {
    if (!pad) return;
    pad.addEventListener('pointerdown', function (e) { onPadPointerDown(e, side); });
    pad.addEventListener('pointerup', function (e) { onPadPointerEnd(e, side); });
    pad.addEventListener('pointercancel', function (e) { onPadPointerEnd(e, side); });
    pad.addEventListener('lostpointercapture', function (e) { onPadPointerEnd(e, side); });
    pad.addEventListener('keydown', function (e) { onPadKeyDown(e, side); });
    pad.addEventListener('click', onPadClick);
    pad.addEventListener('contextmenu', onPadContext);
    pad.addEventListener('dragstart', onPadContext);
    pad.addEventListener('selectstart', onPadContext);
  }

  function bindEvents() {
    els.joinForm.addEventListener('submit', function (e) {
      e.preventDefault();
      attemptManualJoin();
    });
    els.nameInput.addEventListener('input', function () {
      if (joinError) { joinError = ''; joinErrorKind = ''; renderErrorBoxes(); }
      updateJoinForm();
    });
    els.lobbySenseBtn.addEventListener('click', function () { requestMotionFromGesture(); });
    els.lobbyTapBtn.addEventListener('pointerdown', onLobbyTapDown);
    els.lobbyTapBtn.addEventListener('click', onLobbyTapClick);
    els.lobbyTapBtn.addEventListener('contextmenu', onPadContext);
    els.lobbyTapBtn.addEventListener('dragstart', onPadContext);
    els.btnLeave.addEventListener('click', onLeaveClick);
    els.bootAction.addEventListener('click', onTakeoverContinue);

    bindTapPad(els.tapLeft, 'left');
    bindTapPad(els.tapRight, 'right');

    els.btnCharge.addEventListener('pointerdown', onChargePointerDown);
    els.btnCharge.addEventListener('pointercancel', onPreventDefault);
    els.btnCharge.addEventListener('contextmenu', onPadContext);
    els.btnCharge.addEventListener('dragstart', onPadContext);
    els.btnCharge.addEventListener('selectstart', onPadContext);
    els.btnCharge.addEventListener('click', onChargeClick);

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('focus', onWindowFocus);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('online', ensureConnectedSoon);
    document.addEventListener('visibilitychange', onVisibilityChange);
    if ('ongesturestart' in window) {
      document.addEventListener('gesturestart', function (e) { e.preventDefault(); });
    }
  }

  /* ---------------- 启动 ---------------- */
  function init() {
    cacheEls();
    me.clientId = ensureClientId();
    var maxLen = config.maxNameLength || 12;
    var savedName = cleanName(lsGet(STORAGE.name) || '');
    if (nameLength(savedName) > maxLen) savedName = sliceCodePoints(savedName, maxLen);
    me.name = savedName;
    var savedPid = lsGet(STORAGE.playerId) || '';
    if (savedPid && savedName) { me.playerId = savedPid; wantJoin = true; }
    else { wantJoin = false; if (savedPid) lsSet(STORAGE.playerId, null); }
    els.nameInput.value = savedName;
    updateJoinForm();
    bindEvents();
    try {
      engine = window.ShakeRushMotion.create({
        onShake: handleShakeSignal,
        onStatus: handleEngineStatus
      });
    } catch (err) {
      engine = null;
    }
    renderEngineUI();
    renderErrorBoxes();
    updateFootHint();
    updateClosingUI();
    updatePadLockState();
    updateTapRateUI(perfNow(), true);
    renderView();
    updateConnDisplay();
    connect();
    lastFrameAt = perfNow();
    requestAnimationFrame(frame);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
