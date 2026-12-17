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
    rateWindowMs: 750,
    modeFullRates: { tap: 8, shake: 6 }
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
  function normalizeMode(m) { return m === 'shake' ? 'shake' : 'tap'; }
  function normalizeRateHistory(raw) {
    var out = [];
    if (Array.isArray(raw)) {
      for (var i = 0; i < raw.length && out.length < 128; i++) {
        var h = raw[i];
        if (!h || typeof h !== 'object') continue;
        var t = num(h.t, null);
        var r = num(h.rate, null);
        if (t === null || r === null) continue;
        out.push({ t: Math.max(0, t), rate: Math.max(0, r) });
      }
    }
    return out;
  }
  function normalizeConfig(raw) {
    var c = assign({}, DEFAULT_CONFIG);
    c.modeFullRates = assign({}, DEFAULT_CONFIG.modeFullRates);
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
      if (typeof raw.rateWindowMs === 'number' && raw.rateWindowMs > 0) c.rateWindowMs = raw.rateWindowMs;
      if (raw.modeFullRates && typeof raw.modeFullRates === 'object') {
        if (typeof raw.modeFullRates.tap === 'number' && raw.modeFullRates.tap > 0) c.modeFullRates.tap = raw.modeFullRates.tap;
        if (typeof raw.modeFullRates.shake === 'number' && raw.modeFullRates.shake > 0) c.modeFullRates.shake = raw.modeFullRates.shake;
      }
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
          mode: normalizeMode(p.mode),
          rate: clamp(num(p.rate, 0), 0, 60),
          finished: p.finished === true,
          finishTimeMs: (typeof p.finishTimeMs === 'number' && isFinite(p.finishTimeMs)) ? p.finishTimeMs : null,
          rank: num(p.rank, 0),
          rateHistory: normalizeRateHistory(p.rateHistory),
          avgRate: Math.max(0, num(p.avgRate, 0)),
          peakRate: Math.max(0, num(p.peakRate, 0))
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
      ['lobbyModeTag', 'lobby-mode-tag'], ['modeSwitch', 'mode-switch'], ['modeTap', 'mode-tap'], ['modeShake', 'mode-shake'], ['modeHint', 'mode-hint'],
      ['sensePanel', 'sense-panel'], ['lobbySenseStatus', 'lobby-sense-status'], ['lobbySenseBtn', 'lobby-sense-btn'],
      ['lobbySenseSignal', 'lobby-sense-signal'], ['lobbySenseTip', 'lobby-sense-tip'],
      ['lobbyPlayerCount', 'lobby-player-count'], ['lobbyPlayerList', 'lobby-player-list'], ['btnLeave', 'btn-leave'],
      ['raceName', 'race-name'], ['raceMode', 'race-mode'], ['raceRound', 'race-round'], ['raceRank', 'race-rank'], ['raceTotal', 'race-total'],
      ['timerBlock', 'timer-block'], ['timerCap', 'timer-cap'], ['raceTimer', 'race-timer'],
      ['raceDistance', 'race-distance'], ['raceDistTotal', 'race-dist-total'], ['trackFill', 'track-fill'], ['trackMarkers', 'track-markers'], ['trackFinishLabel', 'track-finish-label'],
      ['raceSpeed', 'race-speed'], ['speedFill', 'speed-fill'], ['raceRing', 'race-ring'], ['raceEnergyNum', 'race-energy-num'],
      ['raceEnergyHint', 'race-energy-hint'], ['raceTapRate', 'race-tap-rate'], ['tapFill', 'tap-fill'], ['tapCard', 'tap-card'], ['pulseCard', 'pulse-card'],
      ['tapZone', 'tap-zone'], ['shakeZone', 'shake-zone'], ['shakePhone', 'shake-phone'], ['shakeRipples', 'shake-ripples'], ['shakeSub', 'shake-sub'], ['raceSenseBtn', 'race-sense-btn'],
      ['tapLeft', 'tap-left'], ['tapRight', 'tap-right'], ['tapLeftRipples', 'tap-left-ripples'], ['tapRightRipples', 'tap-right-ripples'],
      ['closingBanner', 'closing-banner'], ['closingLeft', 'closing-left'],
      ['raceFootHint', 'race-foot-hint'], ['controlZone', 'control-zone'],
      ['countdownOverlay', 'countdown-overlay'], ['countdownBadge', 'countdown-badge'], ['countdownNum', 'countdown-num'], ['countdownSub', 'countdown-sub'],
      ['goFlash', 'go-flash'], ['goFlashText', 'go-flash-text'], ['finishOverlay', 'finish-overlay'], ['finishTime', 'finish-time'], ['finishRank', 'finish-rank'], ['finishSub', 'finish-sub'],
      ['raceFx', 'race-fx'],
      ['resultHero', 'result-hero'], ['resultRound', 'result-round'], ['resultKicker', 'result-kicker'], ['resultTitle', 'result-title'], ['resultMedal', 'result-medal'], ['resultMode', 'result-mode'],
      ['resultRank', 'result-rank'], ['resultRankEcho', 'result-rank-echo'], ['resultTotal', 'result-total'],
      ['resultFinishTime', 'result-finish-time'], ['resultFinishCard', 'result-finish-card'],
      ['resultDistance', 'result-distance'], ['resultDistTotal', 'result-dist-total'], ['resultDot', 'result-dot'],
      ['resultName', 'result-name'], ['resultSub', 'result-sub'], ['resultList', 'result-list'], ['resultNextNum', 'result-next-num'], ['resultNextFill', 'result-next-fill'],
      ['resultScroll', 'result-scroll'], ['resultNext', 'result-next'],
      ['rateChart', 'rate-chart'], ['rateChartTitle', 'rate-chart-title'], ['rateAvg', 'rate-avg'], ['ratePeak', 'rate-peak'], ['rateMode', 'rate-mode']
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

  var me = { clientId: '', name: '', playerId: '', color: '#FF6A3D', lane: 0, joined: false, mode: 'tap' };
  var meFinished = false;
  var meFinishTimeMs = null;
  var meFinishRank = 0;
  var meThemeColor = '';
  var reconnectToastPending = false;

  var hiddenFlag = !!document.hidden;
  var windowFocused = true;
  var controlTimer = null;
  var pendingEvents = 0;
  var localTapTimes = [];
  var padPointers = { left: [], right: [] };
  var padHitTimers = { left: null, right: null };
  var padSideToggle = 0;
  var shakeFloatToggle = 0;
  var closingUiCache = '';
  var tapRateCache = '';
  var tapFillCache = '';
  var finishSubCache = '';
  var footHintCache = '';
  var chartResizeTimer = null;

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
  function fullRateFor(mode) {
    var rates = config.modeFullRates || {};
    if (mode === 'shake') return (typeof rates.shake === 'number' && rates.shake > 0) ? rates.shake : 6;
    return (typeof rates.tap === 'number' && rates.tap > 0) ? rates.tap : 8;
  }
  function rateWindowMs() {
    return (config.rateWindowMs && config.rateWindowMs > 0) ? config.rateWindowMs : 750;
  }
  function selfMode() { return me.mode === 'shake' ? 'shake' : 'tap'; }
  function modeLabel(mode) { return mode === 'shake' ? '摇一摇' : '连点'; }
  function modeAccelLabel(mode) { return mode === 'shake' ? '摇一摇加速' : '连点加速'; }
  function modeFullLabel(mode) { return mode === 'shake' ? '摇一摇模式' : '连点模式'; }
  function syncModeFromState() {
    if (!state || !me.playerId) return;
    var sp = findPlayer(state.players, me.playerId);
    if (sp && (sp.mode === 'tap' || sp.mode === 'shake')) me.mode = sp.mode;
  }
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
        mode: normalizeMode(p.mode),
        rate: clamp(num(p.rate, 0), 0, 60),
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
    var modeChanged = false;
    if (state.phase === 'racing') {
      var tm = findPlayer(players, me.playerId);
      if (tm) {
        if (tm.mode !== me.mode) { me.mode = tm.mode; modeChanged = true; }
        speedTarget = meFinished ? 0 : tm.speed;
      }
      if (me.joined) checkMeFinished();
    }
    if (modeChanged && currentView === 'race') updateRaceModeUI();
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
        me.mode = normalizeMode(sp.mode);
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
    me.mode = 'tap';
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
    me.mode = 'tap';
    syncModeFromState();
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
        me.mode = 'tap';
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
    if (code === 'MODE_LOCKED' || code === 'BAD_MESSAGE') {
      if (state && me.joined) {
        syncModeFromState();
        updateModeSwitchUI();
        updateRaceModeUI();
        renderView();
      }
      showToast(message);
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
      pendingEvents = 0;
      setPhaseRefFromState();
      if (prev === 'countdown' && me.joined) showGoFlash();
    } else if (next === 'finished') {
      stopControlLoop(true);
    }
    updatePadLockState();
    updateClosingUI();
    updateFootHint();
    updateTapRateUI(perfNow(), true);
    updateModeSwitchUI();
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

  function clearTapCounters() {
    pendingEvents = 0;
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
  function releaseShakeVisuals() {
    toggleClass(els.shakeZone, 'is-beat', false);
    toggleClass(els.shakeZone, 'is-deny', false);
    toggleClass(els.pulseCard, 'is-beat', false);
    toggleClass(els.sensePanel, 'is-beat', false);
    if (els.shakeRipples) els.shakeRipples.textContent = '';
  }
  function clearLocalInputs() {
    clearTapCounters();
    releasePadVisuals();
    releaseShakeVisuals();
    updateTapRateUI(perfNow(), true);
  }

  function sendControlNow() {
    if (!canControlNow()) return false;
    var events = clamp(Math.floor(pendingEvents), 0, 12);
    pendingEvents = 0;
    return wsSend({ type: 'player:control', events: events });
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
      releaseShakeVisuals();
      resetEngineEnergy();
      updateTapRateUI(perfNow(), true);
    }
    updatePadLockState();
  }
  function syncControlLoop() {
    if (canControlNow()) {
      if (!controlTimer) startControlLoop();
    } else if (controlTimer || pendingEvents > 0) {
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
      var md = document.createElement('span');
      md.className = 'player-chip-mode' + (p.id === me.playerId ? ' is-me-mode' : '');
      md.textContent = modeLabel(p.id === me.playerId ? selfMode() : normalizeMode(p.mode));
      li.appendChild(md);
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

  /* ---------------- 加速方式（二选一）/ 体感状态 UI ---------------- */
  var SENSE_INFO = {
    idle: { label: '进入赛场后即可开启体感', btn: '' },
    insecure: { label: '当前连接不支持体感（摇一摇不可用）', btn: '' },
    unsupported: { label: '当前浏览器不支持体感（摇一摇不可用）', btn: '' },
    prompt: { label: '体感待授权：选择「摇一摇加速」时需允许动作权限', btn: '开启体感' },
    requesting: { label: '正在请求体感权限…', btn: '' },
    denied: { label: '未获得体感权限，可重新授权；或使用连点加速', btn: '重新授权' },
    listening: { label: '体感监听中，等待动作数据…', btn: '' },
    active: { label: '体感已就绪，可以摇一摇加速', btn: '' },
    'no-events': { label: '未检测到体感数据，设备可能不支持摇一摇', btn: '重试体感' }
  };
  var SENSE_TIPS = {
    idle: '选择「摇一摇加速」需要体感授权；连点加速无需体感。',
    insecure: '当前连接不支持体感：请使用连点加速；想用摇一摇请改用 HTTPS 地址扫码。',
    unsupported: '当前浏览器不支持体感：请使用连点加速。',
    prompt: '选择「摇一摇加速」并在系统弹窗中允许动作与方向权限，即可在开赛后摇动。',
    requesting: '请在系统弹窗中允许访问动作与方向。',
    denied: '未获得体感权限：可点击「重新授权」重试，或保持连点加速。',
    listening: '正在等待体感数据；当前选择摇一摇时开赛后即可摇动。',
    active: '体感工作正常：选择「摇一摇加速」后，开赛时握紧手机快速摇动。',
    'no-events': '未检测到体感数据，设备可能不支持；建议改用连点加速。'
  };

  function sensorCapability() { return engine ? engine.getCapability() : 'unsupported'; }
  function sensorStatus() { return engine ? engine.getStatus() : 'unsupported'; }
  function canSwitchMode() {
    return !!(me.joined && connected && wsOpen && state && state.phase === 'lobby' && currentView === 'lobby');
  }
  function capabilityBlocked() {
    var cap = sensorCapability();
    return cap === 'insecure' || cap === 'unsupported';
  }
  function getLobbyModeHint() {
    var mode = selfMode();
    var cap = sensorCapability();
    var st = sensorStatus();
    if (!engine) return { text: '当前浏览器不支持摇一摇，请用连点加速', kind: 'error' };
    if (cap === 'insecure') return { text: '当前连接（HTTP）不支持摇一摇，请用连点加速；如需摇一摇请改用 HTTPS 地址扫码', kind: 'error' };
    if (cap === 'unsupported') return { text: '当前浏览器不支持摇一摇，请用连点加速', kind: 'error' };
    if (mode === 'shake') {
      if (st === 'prompt' || st === 'idle') return { text: '已选择摇一摇：请点击「开启体感」完成授权，否则开赛后无法摇动', kind: 'warn' };
      if (st === 'requesting') return { text: '正在请求体感权限，请在系统弹窗中允许…', kind: 'warn' };
      if (st === 'denied') return { text: '未获得体感权限：请点击「重新授权」，或改用连点加速', kind: 'error' };
      if (st === 'no-events') return { text: '未检测到摇动数据，设备可能不支持；建议改用连点加速（也可点「重试体感」）', kind: 'error' };
      if (st === 'listening') return { text: '正在检测体感数据…', kind: 'warn' };
      if (st === 'active') return { text: '已选择摇一摇：开赛后握紧手机快速左右摇动', kind: 'ok' };
      return null;
    }
    if (st === 'denied') return { text: '未获得体感权限，继续使用连点加速；可再次点击「摇一摇加速」重试', kind: 'error' };
    if (st === 'requesting') return { text: '正在请求体感权限…', kind: 'warn' };
    if (st === 'no-events') return { text: '未检测到摇动数据，摇一摇可能不可用；当前使用连点加速', kind: 'warn' };
    if (st === 'active') return { text: '体感已就绪，可随时切换到摇一摇加速', kind: 'ok' };
    return null;
  }

  function updateModeSwitchUI() {
    if (!els.modeSwitch) return;
    var mode = selfMode();
    var canSwitch = canSwitchMode();
    var blocked = capabilityBlocked();
    if (els.modeTap) {
      var tp = mode === 'tap' ? 'true' : 'false';
      if (els.modeTap.getAttribute('aria-pressed') !== tp) els.modeTap.setAttribute('aria-pressed', tp);
      els.modeTap.disabled = !canSwitch;
      els.modeTap.setAttribute('aria-disabled', canSwitch ? 'false' : 'true');
    }
    if (els.modeShake) {
      var sp = mode === 'shake' ? 'true' : 'false';
      if (els.modeShake.getAttribute('aria-pressed') !== sp) els.modeShake.setAttribute('aria-pressed', sp);
      var shakeDisabled = !canSwitch || blocked;
      els.modeShake.disabled = shakeDisabled;
      els.modeShake.setAttribute('aria-disabled', shakeDisabled ? 'true' : 'false');
      var stTitle = blocked ? (sensorCapability() === 'insecure' ? '当前连接不支持摇一摇，请用连点加速' : '当前浏览器不支持摇一摇，请用连点加速') : (sp === 'true' ? '当前已选择摇一摇加速' : '切换到摇一摇加速');
      if (els.modeShake.title !== stTitle) els.modeShake.title = stTitle;
    }
    toggleClass(els.modeSwitch, 'is-locked', !canSwitch);
    setText(els.lobbyModeTag, modeAccelLabel(mode));
    var hint = getLobbyModeHint();
    if (hint) {
      setHidden(els.modeHint, false);
      setText(els.modeHint, hint.text);
      var kind = hint.kind || 'warn';
      if (els.modeHint.dataset.kind !== kind) els.modeHint.dataset.kind = kind;
    } else {
      setHidden(els.modeHint, true);
      setText(els.modeHint, '');
    }
    var st = sensorStatus();
    var info = SENSE_INFO[st] || SENSE_INFO.idle;
    setText(els.lobbySenseStatus, info.label);
    setText(els.lobbySenseTip, SENSE_TIPS[st] || SENSE_TIPS.idle);
    if (els.sensePanel && els.sensePanel.dataset.status !== st) els.sensePanel.dataset.status = st;
    if (info.btn && !blocked) {
      setHidden(els.lobbySenseBtn, false);
      setText(els.lobbySenseBtn, info.btn);
      els.lobbySenseBtn.disabled = false;
    } else {
      setHidden(els.lobbySenseBtn, true);
    }
    var insecure = sensorCapability() === 'insecure';
    var notes = document.querySelectorAll('[data-insecure]');
    for (var i = 0; i < notes.length; i++) setHidden(notes[i], !insecure);
  }

  function sendModeMessage(mode) {
    if (!canSwitchMode()) { showToast('开赛后不能切换加速方式'); return false; }
    if (!wsSend({ type: 'player:mode', mode: mode })) { showToast('连接已断开，请稍后重试'); return false; }
    return true;
  }
  function refreshLobbyPlayers() {
    if (currentView === 'lobby') buildLobbyPlayers();
  }
  function commitModeChange(mode) {
    mode = normalizeMode(mode);
    if (!canSwitchMode()) {
      syncModeFromState();
      updateModeSwitchUI();
      updateRaceModeUI();
      return;
    }
    if (me.mode === mode) { updateModeSwitchUI(); return; }
    me.mode = mode;
    if (!sendModeMessage(mode)) syncModeFromState();
    updateModeSwitchUI();
    updateRaceModeUI();
    refreshLobbyPlayers();
  }
  function chooseTapMode() {
    if (!canSwitchMode()) { showToast('开赛后不能切换加速方式'); return; }
    if (me.mode === 'tap') { updateModeSwitchUI(); return; }
    commitModeChange('tap');
  }
  function chooseShakeMode() {
    if (!canSwitchMode()) { showToast('开赛后不能切换加速方式'); return; }
    if (!engine) { showToast('当前浏览器不支持摇一摇，请用连点加速'); updateModeSwitchUI(); return; }
    var cap = engine.getCapability();
    if (cap === 'insecure') { showToast('当前连接不支持摇一摇，请用连点加速'); updateModeSwitchUI(); return; }
    if (cap === 'unsupported') { showToast('当前浏览器不支持摇一摇，请用连点加速'); updateModeSwitchUI(); return; }
    if (cap === 'direct') {
      /* 直接监听型浏览器：点击时开始/重置监听，随即切到 shake */
      try {
        if (engine.getStatus() === 'idle') engine.start();
        else engine.requestPermission();
      } catch (err) { /* ignore */ }
      commitModeChange('shake');
      return;
    }
    /* iOS 13+：必须在点击回调内同步调用 requestPermission，成功后才切换 */
    var st = engine.getStatus();
    if (st === 'active' || st === 'listening' || st === 'no-events') { commitModeChange('shake'); return; }
    if (st === 'requesting') return;
    var pending;
    try { pending = engine.requestPermission(); } catch (err) { pending = null; }
    if (!pending || typeof pending.then !== 'function') { updateModeSwitchUI(); return; }
    updateModeSwitchUI();
    pending.then(function (ok) {
      if (ok === true) {
        if (canSwitchMode()) commitModeChange('shake');
        else { updateModeSwitchUI(); updateRaceModeUI(); }
      } else {
        if (me.mode !== 'shake') showToast('未获得体感权限，继续使用连点加速');
        updateModeSwitchUI();
        updateRaceModeUI();
      }
    }, function () {
      if (me.mode !== 'shake') showToast('未获得体感权限，继续使用连点加速');
      updateModeSwitchUI();
      updateRaceModeUI();
    });
  }
  function onLobbySenseClick() {
    if (!engine) return;
    var cap = engine.getCapability();
    if (cap === 'insecure' || cap === 'unsupported') { updateModeSwitchUI(); return; }
    /* 同步调用引擎，保留用户手势上下文（iOS 13+ requestPermission） */
    var p = engine.requestPermission();
    updateModeSwitchUI();
    if (p && typeof p.then === 'function') {
      p.then(function (ok) {
        updateModeSwitchUI();
        updateRaceModeUI();
        if (ok === true) {
          var st = engine.getStatus();
          if (st === 'active') showToast('体感已开启，可切换摇一摇加速');
          else if (st === 'listening') showToast('体感已授权，正在检测动作数据…');
        } else if (cap === 'permission') {
          showToast('未获得体感权限，可继续使用连点加速');
        }
      }, function () { updateModeSwitchUI(); });
    }
  }
  function onRaceSenseClick() {
    if (!engine || selfMode() !== 'shake') return;
    var cap = engine.getCapability();
    if (cap === 'insecure' || cap === 'unsupported') { updateShakeZoneState(); return; }
    /* 同步调用 requestPermission，保留用户手势上下文 */
    var p = engine.requestPermission();
    updateShakeZoneState();
    if (p && typeof p.then === 'function') {
      p.then(function (ok) {
        updateShakeZoneState();
        if (ok === true) {
          if (engine.getStatus() === 'active') showToast('体感已开启，继续摇动冲刺');
          else showToast('体感已授权，正在连接传感器…');
        } else if (cap === 'permission') {
          showToast('未获得体感权限，请在下一轮大厅改用连点模式');
          updateShakeZoneState();
        }
      }, function () { updateShakeZoneState(); });
    }
  }

  function renderEngineUI() {
    updateModeSwitchUI();
    updateRaceModeUI();
  }

  /* ---------------- 等待大厅 / 比赛 HUD ---------------- */
  function updateShakeZoneState() {
    if (!els.shakeZone) return;
    var sub = '每一次有效摇动，赛马都会向前冲刺';
    var btnText = '开启体感继续';
    var showBtn = false;
    var btnDisabled = false;
    var cap = sensorCapability();
    var st = sensorStatus();
    if (!engine) {
      sub = '当前浏览器不支持摇一摇，请在本轮结束后回大厅改用连点模式';
    } else if (cap === 'insecure') {
      sub = '当前连接不支持摇一摇，请在本轮结束后回大厅改用连点模式';
    } else if (cap === 'unsupported') {
      sub = '当前浏览器不支持摇一摇，请在本轮结束后回大厅改用连点模式';
    } else if (st === 'active') {
      sub = '体感已开启：每一次有效摇动，赛马都会向前冲刺';
    } else if (st === 'listening') {
      sub = '正在连接体感，稍等片刻即可摇动…';
    } else if (st === 'requesting') {
      sub = '正在请求体感权限，请在系统弹窗中允许…';
      showBtn = true; btnText = '请求授权中…'; btnDisabled = true;
    } else if (st === 'denied') {
      sub = '未获得体感权限，请在下一轮大厅改用连点模式';
      showBtn = true; btnText = '重新授权体感';
    } else if (st === 'no-events') {
      sub = '未检测到摇动数据，请在本轮结束后回大厅改用连点模式';
      showBtn = true; btnText = '重试体感';
    } else if (st === 'prompt' || st === 'idle') {
      sub = '先开启体感权限，再握紧手机快速左右摇动';
      showBtn = true; btnText = '开启体感继续';
    } else {
      showBtn = true; btnText = '开启体感继续';
    }
    setText(els.shakeSub, sub);
    if (els.raceSenseBtn) {
      setHidden(els.raceSenseBtn, selfMode() !== 'shake' || !showBtn);
      setText(els.raceSenseBtn, btnText);
      els.raceSenseBtn.disabled = btnDisabled;
    }
  }

  function updateRaceModeUI() {
    if (!els.view_race) return;
    var mode = selfMode();
    var isShake = mode === 'shake';
    if (els.view_race.dataset.mode !== mode) els.view_race.dataset.mode = mode;
    setHidden(els.tapZone, isShake);
    setHidden(els.shakeZone, !isShake);
    setHidden(els.tapCard, isShake);
    setHidden(els.pulseCard, !isShake);
    setText(els.raceMode, isShake ? '摇一摇' : '连点');
    setHidden(els.raceTapRate, isShake);
    if (isShake) {
      localTapTimes = [];
      if (els.raceTapRate && els.raceTapRate.textContent !== '') { tapRateCache = ''; setText(els.raceTapRate, ''); }
      if (tapFillCache !== '0') { tapFillCache = '0'; if (els.tapFill) els.tapFill.style.transform = 'scaleX(0)'; }
    } else {
      tapRateCache = '';
      tapFillCache = '';
      setHidden(els.raceSenseBtn, true);
      updateTapRateUI(perfNow(), false);
    }
    setText(els.countdownSub, isShake ? '倒计时结束，握紧手机快速左右摇动！' : '倒计时结束，立刻交替连点左右加速区！');
    if (isShake) updateShakeZoneState();
    updatePadLockState();
    updateFootHint();
    updateClosingUI();
  }

  function updatePadLockState() {
    var locked = !(state && state.phase === 'racing' && !meFinished);
    toggleClass(els.tapLeft, 'is-locked', locked);
    toggleClass(els.tapRight, 'is-locked', locked);
    toggleClass(els.shakeZone, 'is-locked', locked);
  }

  function updateFootHint() {
    if (!els.raceFootHint) return;
    var mode = selfMode();
    var closing = isClosingNow();
    var text;
    if (state && state.phase === 'racing') {
      if (meFinished) text = closing ? '已冲线 · 等待收尾结束' : '已冲线 · 等待其他选手冲线';
      else if (closing) text = mode === 'shake' ? '最后机会！继续摇动冲线，仍按冲线时间排名' : '最后机会！继续连点冲线，仍按冲线时间排名';
      else if (mode === 'shake') text = '握紧手机快速左右摇动 · 每次有效摇动加速一次';
      else text = '左右交替连点加速 · 每次点按加速一次';
    } else {
      text = mode === 'shake' ? '握紧手机快速左右摇动 · 每次有效摇动加速一次' : '左右交替连点加速 · 每次点按加速一次';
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
    updateRaceModeUI();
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
    var mode = normalizeMode(meP ? meP.mode : selfMode());
    if (mode !== me.mode) me.mode = mode;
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
    setText(els.resultMode, modeFullLabel(mode));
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
    renderRateChart(meP, mode, color);
    requestAnimationFrame(function () {
      if (currentView === 'result' && state && state.phase === 'finished') renderRateChart(meP, mode, color);
    });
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

  /* ---------------- 结果页：频率走势图 ---------------- */
  function colorWithAlpha(hex, alpha) {
    var s = String(hex || '').replace('#', '');
    var r, g, b;
    if (s.length === 3 || s.length === 4) { r = parseInt(s[0] + s[0], 16); g = parseInt(s[1] + s[1], 16); b = parseInt(s[2] + s[2], 16); }
    else if (s.length === 6 || s.length === 8) { r = parseInt(s.slice(0, 2), 16); g = parseInt(s.slice(2, 4), 16); b = parseInt(s.slice(4, 6), 16); }
    else { r = 246; g = 196; b = 83; }
    if (!isFinite(r) || !isFinite(g) || !isFinite(b)) { r = 246; g = 196; b = 83; }
    return 'rgba(' + r + ',' + g + ',' + b + ',' + alpha + ')';
  }
  function trimTick(v) {
    if (Math.abs(v - Math.round(v)) < 0.001) return String(Math.round(v));
    return String(Math.round(v * 100) / 100);
  }
  function drawRateChart(canvas, hist, avg, peak, full, mode, color) {
    if (!canvas) return;
    var ctx;
    try { ctx = canvas.getContext('2d'); } catch (err) { ctx = null; }
    if (!ctx) return;
    var wrap = canvas.parentNode;
    var rect = canvas.getBoundingClientRect();
    var cssW = Math.round(rect.width) || (wrap && wrap.clientWidth) || 300;
    var cssH = Math.round(rect.height) || (wrap && wrap.clientHeight) || 112;
    if (cssW < 40 || cssH < 40) { cssW = 300; cssH = 112; }
    var dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
    var pw = Math.max(1, Math.round(cssW * dpr));
    var ph = Math.max(1, Math.round(cssH * dpr));
    if (canvas.width !== pw) canvas.width = pw;
    if (canvas.height !== ph) canvas.height = ph;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    /* 底色：保证空数据时画布也有可见内容 */
    var bg = ctx.createLinearGradient(0, 0, 0, cssH);
    bg.addColorStop(0, 'rgba(12, 38, 34, 0.5)');
    bg.addColorStop(1, 'rgba(4, 15, 18, 0.35)');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, cssW, cssH);

    var padL = 27, padR = 10, padT = 12, padB = 17;
    var plotW = Math.max(10, cssW - padL - padR);
    var plotH = Math.max(10, cssH - padT - padB);
    var yMax = full > 0 ? full : 8;
    var duration = config.raceDurationMs || 30000;
    var lastT = 0;
    for (var i = 0; i < hist.length; i++) if (hist[i].t > lastT) lastT = hist[i].t;
    var xMax = Math.max(30000, duration, lastT);
    function xOf(t) { return padL + clamp(t, 0, xMax) / xMax * plotW; }
    function yOf(r) { return padT + (1 - clamp(r, 0, yMax) / yMax) * plotH; }

    /* 横向网格 + y 轴刻度（0..满速） */
    var divs = (yMax % 4 === 0) ? 4 : ((yMax % 3 === 0) ? 3 : 4);
    ctx.font = '600 9px "Bahnschrift", "Microsoft YaHei", sans-serif';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'right';
    for (var g = 0; g <= divs; g++) {
      var val = yMax * g / divs;
      var gy = Math.round(yOf(val)) + 0.5;
      ctx.beginPath();
      ctx.strokeStyle = g === 0 ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.075)';
      ctx.lineWidth = 1;
      ctx.moveTo(padL, gy);
      ctx.lineTo(padL + plotW, gy);
      ctx.stroke();
      ctx.fillStyle = 'rgba(180, 200, 188, 0.78)';
      ctx.fillText(trimTick(val), padL - 5, gy);
    }
    /* 竖向网格 + x 轴刻度（0..30s） */
    ctx.textBaseline = 'alphabetic';
    for (var sec = 0; sec <= 30; sec += 10) {
      var gx = Math.round(xOf(sec * 1000)) + 0.5;
      ctx.beginPath();
      ctx.strokeStyle = 'rgba(255,255,255,0.055)';
      ctx.lineWidth = 1;
      ctx.moveTo(gx, padT);
      ctx.lineTo(gx, padT + plotH);
      ctx.stroke();
      ctx.fillStyle = 'rgba(180, 200, 188, 0.72)';
      ctx.textAlign = sec === 0 ? 'left' : (sec === 30 ? 'right' : 'center');
      ctx.fillText(sec + 's', sec === 0 ? padL : (sec === 30 ? padL + plotW : gx), cssH - 4);
    }
    if (xMax > 30050) {
      ctx.textAlign = 'right';
      ctx.fillText(Math.round(xMax / 1000) + 's', padL + plotW, cssH - 4);
    }
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = 'rgba(180, 200, 188, 0.6)';
    ctx.font = '600 8.5px "Microsoft YaHei", sans-serif';
    ctx.fillText('次/秒', 3, 2);

    if (!hist.length) {
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(210, 225, 215, 0.72)';
      ctx.font = '700 12px "Microsoft YaHei", sans-serif';
      ctx.fillText('暂无采样', padL + plotW / 2, padT + plotH / 2);
      return;
    }

    var sorted = hist.slice().sort(function (a, b) { return a.t - b.t; });
    var pts = [{ t: 0, rate: 0 }];
    for (var j = 0; j < sorted.length; j++) pts.push({ t: clamp(sorted[j].t, 0, xMax), rate: clamp(sorted[j].rate, 0, yMax) });
    var baseY = padT + plotH;

    /* 面积渐变 */
    var grad = ctx.createLinearGradient(0, padT, 0, baseY);
    grad.addColorStop(0, colorWithAlpha(color, 0.42));
    grad.addColorStop(0.65, colorWithAlpha(color, 0.14));
    grad.addColorStop(1, colorWithAlpha(color, 0.02));
    ctx.beginPath();
    ctx.moveTo(xOf(pts[0].t), baseY);
    ctx.lineTo(xOf(pts[0].t), yOf(pts[0].rate));
    for (var a = 1; a < pts.length; a++) ctx.lineTo(xOf(pts[a].t), yOf(pts[a].rate));
    ctx.lineTo(xOf(pts[pts.length - 1].t), baseY);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    /* 均值虚线 */
    if (avg > 0) {
      var ay = Math.round(yOf(avg)) + 0.5;
      ctx.save();
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = 'rgba(246, 196, 83, 0.85)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(padL, ay);
      ctx.lineTo(padL + plotW, ay);
      ctx.stroke();
      ctx.restore();
      ctx.font = '700 9px "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'bottom';
      ctx.fillStyle = '#FFE59B';
      ctx.fillText('均值 ' + avg.toFixed(1), padL + plotW - 2, Math.max(padT + 10, ay - 2));
    }

    /* 玩家色折线 */
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(xOf(pts[0].t), yOf(pts[0].rate));
    for (var b = 1; b < pts.length; b++) ctx.lineTo(xOf(pts[b].t), yOf(pts[b].rate));
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.shadowColor = colorWithAlpha(color, 0.65);
    ctx.shadowBlur = 7;
    ctx.stroke();
    ctx.restore();

    /* 采样点 */
    for (var c = 1; c < pts.length; c++) {
      ctx.beginPath();
      ctx.arc(xOf(pts[c].t), yOf(pts[c].rate), 2.1, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(4, 15, 16, 0.9)';
      ctx.stroke();
    }

    /* 峰值标注 */
    var peakPt = null;
    for (var d = 1; d < pts.length; d++) {
      if (!peakPt || pts[d].rate > peakPt.rate) peakPt = pts[d];
    }
    if (peakPt) {
      var px = xOf(peakPt.t), py = yOf(peakPt.rate);
      ctx.beginPath();
      ctx.arc(px, py, 5, 0, Math.PI * 2);
      ctx.strokeStyle = '#FFE59B';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(px, py, 2.4, 0, Math.PI * 2);
      ctx.fillStyle = '#FFF6DC';
      ctx.fill();
      ctx.font = '700 9px "Microsoft YaHei", sans-serif';
      ctx.fillStyle = '#FFF6DC';
      ctx.textBaseline = 'bottom';
      var label = '峰值 ' + peak.toFixed(1);
      if (px > padL + plotW * 0.62) {
        ctx.textAlign = 'right';
        ctx.fillText(label, Math.max(padL + 26, px - 7), Math.max(padT + 9, py - 5));
      } else {
        ctx.textAlign = 'left';
        ctx.fillText(label, Math.min(padL + plotW - 44, px + 7), Math.max(padT + 9, py - 5));
      }
    }
  }
  function renderRateChart(meP, mode, color) {
    var full = fullRateFor(mode);
    var hist = meP ? normalizeRateHistory(meP.rateHistory) : [];
    var avg = Math.max(0, num(meP && meP.avgRate, 0));
    var peak = Math.max(0, num(meP && meP.peakRate, 0));
    setText(els.rateChartTitle, mode === 'shake' ? '摇速走势' : '手速走势');
    setText(els.rateMode, modeFullLabel(mode));
    setText(els.rateAvg, (Math.round(avg * 10) / 10).toFixed(1) + ' 次/秒');
    setText(els.ratePeak, (Math.round(peak * 10) / 10).toFixed(1) + ' 次/秒');
    var canvas = els.rateChart;
    if (!canvas) return;
    canvas.dataset.pointCount = String(hist.length);
    canvas.dataset.mode = mode;
    canvas.setAttribute('aria-label', mode === 'shake' ? '摇速走势图' : '手速走势图');
    drawRateChart(canvas, hist, avg, peak, full, mode, color);
  }
  function onChartResize() {
    if (chartResizeTimer) clearTimeout(chartResizeTimer);
    chartResizeTimer = setTimeout(function () {
      chartResizeTimer = null;
      if (currentView === 'result' && state && state.phase === 'finished') renderResult();
    }, 120);
  }

  /* ========================================================================
   * 帧循环：倒计时 / 计时 / 速度插值 / 实时手速（仅连点模式） / 结果倒计时
   * ====================================================================== */
  function computeLocalTapRate(now) {
    var win = rateWindowMs();
    var cutoff = now - win;
    while (localTapTimes.length > 0 && localTapTimes[0] < cutoff) localTapTimes.shift();
    var raw = localTapTimes.length / (win / 1000);
    return clamp(raw, 0, fullRateFor('tap'));
  }
  function updateTapRateUI(now, force) {
    if (!els.raceTapRate) return;
    if (selfMode() !== 'tap') {
      localTapTimes = [];
      if (els.raceTapRate.textContent !== '') { tapRateCache = ''; setText(els.raceTapRate, ''); }
      if (tapFillCache !== '0') { tapFillCache = '0'; if (els.tapFill) els.tapFill.style.transform = 'scaleX(0)'; }
      return;
    }
    var rate = 0;
    if (state && state.phase === 'racing' && !meFinished) {
      rate = computeLocalTapRate(now);
    } else if (force || !state || state.phase !== 'racing') {
      localTapTimes = [];
    }
    var rateStr = (Math.round(rate * 10) / 10).toFixed(1) + ' 次/秒';
    if (tapRateCache !== rateStr) { tapRateCache = rateStr; setText(els.raceTapRate, rateStr); }
    var full = fullRateFor('tap');
    var f = (Math.round(clamp(rate / full, 0, 1) * 100) / 100).toFixed(2);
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
    if (currentView === 'race') updateRaceFrame(now, dt);
    else if (currentView === 'result') updateResultFrame();
    else if (currentView === 'wait') updateWaitFrame();
  }

  /* ========================================================================
   * 体感 / 摇一摇输入（仅 shake 模式）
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

  /* ---------------- 摇一摇输入（仅 shake 模式；无频率数字） ---------------- */
  function spawnShakeRipple() {
    var ripples = els.shakeRipples;
    if (!ripples) return;
    while (ripples.childElementCount >= 4) ripples.removeChild(ripples.firstChild);
    var span = document.createElement('span');
    span.className = 'shake-ripple';
    ripples.appendChild(span);
    setTimeout(function () { if (span.parentNode) span.parentNode.removeChild(span); }, 620);
  }
  function flashShakeDeny() {
    if (els.shakeZone) retriggerClass(els.shakeZone, 'is-deny', 300);
  }
  function onShakeBeat(evt) {
    if (!els.shakeZone) return;
    retriggerClass(els.shakeZone, 'is-beat', 240);
    if (els.pulseCard) retriggerClass(els.pulseCard, 'is-beat', 340);
    if (els.raceRing) pulseElement(els.raceRing);
    spawnShakeRipple();
    /* 飘字每 2 次有效摇动出现一次，并锚定在摇动区内的手机图标上，避免遮挡 HUD */
    shakeFloatToggle += 1;
    if (shakeFloatToggle % 2 === 1) {
      var label = (shakeFloatToggle % 4 === 1) ? '冲！' : '加速！';
      spawnFloat(els.raceFx, els.shakePhone || els.shakeZone, label, false);
    }
  }
  function onLobbySenseBeat() {
    if (els.sensePanel) retriggerClass(els.sensePanel, 'is-beat', 240);
  }
  function handleShakeSignal(evt) {
    if (!evt) return;
    if (hiddenFlag || !windowFocused) return;
    if (currentView === 'race') {
      if (selfMode() !== 'shake') return; /* 连点模式不响应摇动 */
      onShakeBeat(evt);
      if (canControlNow()) {
        pendingEvents = Math.min(12, pendingEvents + 1);
        if (!controlTimer) startControlLoop();
      }
      return;
    }
    if (currentView === 'lobby') {
      if (selfMode() !== 'shake') return;
      onLobbySenseBeat();
    }
  }
  function triggerKeyboardShake(source) {
    if (engine) { engine.manualShake(source || 'key'); return; }
    /* engine 缺失时兜底：直接计 1 个事件并给出反馈 */
    if (currentView === 'race' && selfMode() === 'shake' && canControlNow()) {
      onShakeBeat({ source: source || 'key' });
      pendingEvents = Math.min(12, pendingEvents + 1);
      if (!controlTimer) startControlLoop();
    }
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

  /** 每次真实点击（pointerdown / 键盘 / 辅助技术）只计 1 个有效事件；持续按压不会重复触发。 */
  function registerTap(pad, clientX, clientY, source) {
    if (selfMode() !== 'tap') return false;
    if (!canControlNow()) {
      denyPad(pad || els.tapLeft);
      return false;
    }
    var now = perfNow();
    pendingEvents = Math.min(12, pendingEvents + 1);
    localTapTimes.push(now);
    var win = rateWindowMs();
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
    if (selfMode() !== 'tap') return;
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
    var mode = selfMode();
    /* 摇一摇授权按钮保留原生 Enter/Space 键盘激活（同步 click 回调内请求权限）；其余按键照常处理 */
    if (target === els.raceSenseBtn && (code === 'Enter' || code === 'Space' || key === 'Enter' || key === ' ' || key === 'Spacebar')) return;
    if (isTapKey(e)) {
      if (currentView !== 'race') return;
      if (mode !== 'tap') return; /* 摇一摇模式不响应连点键 */
      e.preventDefault();
      if (e.repeat) return; /* 持续按压（自动重复）不会连续产生事件 */
      windowFocused = true;
      if (!canControlNow()) { denyPad(els.tapLeft); return; }
      registerTap(null, null, null, 'key');
      return;
    }
    var isShake = code === 'KeyS' || key === 's' || key === 'S';
    if (isShake) {
      if (e.repeat) return;
      if (currentView === 'race') {
        if (mode !== 'shake') return; /* 连点模式不响应 S */
        e.preventDefault();
        windowFocused = true;
        if (!canControlNow()) { flashShakeDeny(); return; }
        triggerKeyboardShake('key');
      } else if (currentView === 'lobby') {
        if (mode !== 'shake') return;
        e.preventDefault();
        if (engine) engine.manualShake('key');
      }
    }
  }

  /* ---------------- 生命周期 ---------------- */
  function onWindowBlur() {
    if (!windowFocused) return;
    windowFocused = false;
    /* 失焦：停发控制包并清零未发送事件与临时输入，回焦后恢复 */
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
    me.mode = 'tap';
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
    els.lobbySenseBtn.addEventListener('click', onLobbySenseClick);
    els.modeTap.addEventListener('click', chooseTapMode);
    els.modeShake.addEventListener('click', chooseShakeMode);
    els.raceSenseBtn.addEventListener('click', onRaceSenseClick);
    els.btnLeave.addEventListener('click', onLeaveClick);
    els.bootAction.addEventListener('click', onTakeoverContinue);

    bindTapPad(els.tapLeft, 'left');
    bindTapPad(els.tapRight, 'right');

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onChartResize);
    window.addEventListener('orientationchange', onChartResize);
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
