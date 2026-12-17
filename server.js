'use strict';

/**
 * Shake Rush · 摇摇狂奔 Demo 服务端
 * 零业务框架依赖：Node http/https + ws + qrcode + selfsigned
 * 协议契约见 docs/protocol.md
 */

const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { WebSocketServer, WebSocket } = require('ws');
const QRCode = require('qrcode');
const selfsigned = require('selfsigned');

const PUBLIC_DIR = path.join(__dirname, 'public');
const CERT_DIR = process.env.CERT_DIR ? path.resolve(process.env.CERT_DIR) : path.join(__dirname, '.cert');
const ROOM_NAME = 'MAIN';
const NO_HTTPS = process.env.NO_HTTPS === '1' || process.env.NO_HTTPS === 'true';

const CONFIG = Object.freeze({
  room: ROOM_NAME,
  maxPlayers: 8,
  maxNameLength: 12,
  laneColors: ['#FF6A3D', '#2ED9FF', '#FFD84D', '#8BFF5A', '#B38CFF', '#FF7EC8', '#FFA53D', '#5B8CFF'],
  tickRate: 30,
  countdownMs: 3000,
  raceDurationMs: 30000,
  raceDistanceM: 200,
  finishWindowMs: 5000, // 第一名冲线后的收尾窗口；之后未完赛者按距离排名
  resultMs: 10000,
  maxSpeedMps: 8.5,
  rateWindowMs: 750, // 滑动窗口：最近 750ms 内的有效事件数换算为频率（次/秒）
  // 两种并列、可选的加速方式（v0.1.2）：达到满速所需的频率（次/秒）。配速按“体感难度相当”校准：
  //   连点：8 次/秒（双拇指交替连点）≈ 摇一摇：6 次/秒（约 3 次左右往返/秒产生的加速度峰值）
  // 两种方式各自按 fullRate 归一化为 0..1 速度，满速阈值对应同一最高速度 8.5 m/s。
  modeFullRates: Object.freeze({ tap: 8, shake: 6 }),
  disconnectGraceMs: 6000,
});

// 输入/物理参数（v0.1.2：连点与摇一摇二选一，不可叠加；不再有长按加速）
const PHYSICS = Object.freeze({
  accelRate: 3.6,          // speed units / s
  decelRate: 2.0,          // speed units / s
  inputTimeoutMs: 350,     // 超过该时间无控制包则视为断流
  maxEventsPerPacket: 12,  // 单个 20Hz 控制包内可携带的有效事件上限（防异常输入）
});

// 对外暴露的配置（不含内部实现细节）
const CLIENT_CONFIG = Object.freeze({
  room: CONFIG.room,
  maxPlayers: CONFIG.maxPlayers,
  maxNameLength: CONFIG.maxNameLength,
  laneColors: CONFIG.laneColors,
  tickRate: CONFIG.tickRate,
  countdownMs: CONFIG.countdownMs,
  raceDurationMs: CONFIG.raceDurationMs,
  raceDistanceM: CONFIG.raceDistanceM,
  finishWindowMs: CONFIG.finishWindowMs,
  resultMs: CONFIG.resultMs,
  maxSpeedMps: CONFIG.maxSpeedMps,
  rateWindowMs: CONFIG.rateWindowMs,
  modeFullRates: CONFIG.modeFullRates,
});

const MPPS = CONFIG.tickRate;
const LOOP_INTERVAL_MS = Math.round(1000 / CONFIG.tickRate);

// ---------------------------------------------------------------------------
// 工具函数
// ---------------------------------------------------------------------------

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round = (v, digits = 3) => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};
const nowMs = () => Date.now();

function normalizeClientId(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  return /^[A-Za-z0-9_-]{8,64}$/.test(v) ? v : null;
}

function normalizeName(value, maxLen) {
  if (typeof value !== 'string') return '';
  // 去掉 C0/C1 控制字符，合并空白，按 Unicode 码点截断
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return Array.from(cleaned).slice(0, maxLen).join('').trim();
}

function cloneJson(obj) {
  return JSON.parse(JSON.stringify(obj));
}

// ---------------------------------------------------------------------------
// 房间与游戏状态
// ---------------------------------------------------------------------------

const room = {
  phase: 'lobby',
  round: 0,
  phaseEndsAt: null,
  raceDeadline: null,
  racingStartedAt: null,
  closing: false,
  nextSampleAtMs: 1000,
  players: [],
};

let nextPlayerSeq = 1;

/** @type {Map<string, any>} */
const clients = new Map();

function getPlayer(playerId) {
  if (!playerId) return null;
  return room.players.find((p) => p.id === playerId) || null;
}

function firstFreeLane() {
  const used = new Set(room.players.map((p) => p.lane));
  for (let lane = 0; lane < CONFIG.maxPlayers; lane += 1) {
    if (!used.has(lane)) return lane;
  }
  return -1;
}

function createPlayer({ clientId, name, lane, ws }) {
  return {
    id: 'p' + nextPlayerSeq++,
    clientId,
    name,
    color: CONFIG.laneColors[lane],
    lane,
    connected: true,
    distance: 0,
    speed: 0,
    mode: 'tap', // 'tap'（连点）| 'shake'（摇一摇）—— 大厅内可选，开赛后锁定
    finished: false,
    finishTimeMs: null,
    rank: 0,
    eventQueue: [], // [{ t, count }]：当前模式的有效事件（连点次数 / 有效摇动次数）
    rateHistory: [], // [{ t, rate }]：每秒频率采样、终点补采样，用于结算走势图
    avgRate: 0,
    peakRate: 0,
    lastControlAt: 0,
    ws,
    removeTimer: null,
  };
}

function resetPlayerRaceState(player) {
  player.distance = 0;
  player.speed = 0;
  player.finished = false;
  player.finishTimeMs = null;
  player.rank = 0;
  player.eventQueue = [];
  player.rateHistory = [];
  player.avgRate = 0;
  player.peakRate = 0;
  player.lastControlAt = 0;
}

function fullRateFor(mode) {
  return CONFIG.modeFullRates[mode] || CONFIG.modeFullRates.tap;
}

function pruneEvents(player, now) {
  const cutoff = now - CONFIG.rateWindowMs;
  while (player.eventQueue.length > 0 && player.eventQueue[0].t < cutoff) player.eventQueue.shift();
}

/** 最近 rateWindowMs 内的有效事件频率（次/秒），按当前模式的满速阈值封顶 */
function effectiveRate(player, now) {
  pruneEvents(player, now);
  let events = 0;
  for (const item of player.eventQueue) events += item.count;
  const rawRate = events / (CONFIG.rateWindowMs / 1000);
  const full = fullRateFor(player.mode);
  return { rawRate, fullRate: full, rate: Math.min(full, rawRate) };
}

/** 目标速度：玩家所选模式（连点或摇一摇）的频率 / 该模式满速阈值，封顶 1；两种方式不叠加 */
function targetSpeedFor(player, now) {
  if (!player.connected) return 0;
  if (now - player.lastControlAt > PHYSICS.inputTimeoutMs) return 0;
  const { rate, fullRate } = effectiveRate(player, now);
  return clamp(rate / fullRate, 0, 1);
}

/** 在每秒边界为尚未冲线的选手记录频率采样 */
function sampleRateForPlayer(player, tMs, now) {
  if (!player || player.finished || player.rateHistory.length >= 64) return;
  const t = Math.round(clamp(tMs, 0, CONFIG.raceDurationMs));
  const lastT = player.rateHistory.length ? player.rateHistory[player.rateHistory.length - 1].t : 0;
  if (t <= lastT) return;
  const rate = player.connected ? effectiveRate(player, now).rate : 0;
  player.rateHistory.push({ t, rate: round(rate, 2) });
}

function sampleRaceRates(now) {
  if (room.phase !== 'racing' || !room.racingStartedAt) return;
  const elapsed = clamp(now - room.racingStartedAt, 0, CONFIG.raceDurationMs);
  while (room.nextSampleAtMs <= elapsed) {
    const at = room.nextSampleAtMs;
    for (const p of room.players) sampleRateForPlayer(p, at, now);
    room.nextSampleAtMs += 1000;
  }
}

/** 结算时根据每秒采样计算加权平均频率与峰值频率（次/秒，均为当前模式口径） */
function finalizeRateStats(player) {
  const hist = player.rateHistory;
  if (!hist.length) {
    player.avgRate = 0;
    player.peakRate = 0;
    return;
  }
  let weighted = 0;
  let total = 0;
  let peak = 0;
  let prevT = 0;
  for (const s of hist) {
    const dur = Math.max(0, s.t - prevT);
    weighted += s.rate * dur;
    total += dur;
    if (s.rate > peak) peak = s.rate;
    prevT = s.t;
  }
  player.avgRate = total > 0 ? round(weighted / total, 2) : 0;
  player.peakRate = round(peak, 2);
}

function sortedPlayers() {
  return [...room.players].sort((a, b) => a.lane - b.lane);
}

/** racing 阶段的实时名次；finished 用最终名次；lobby/countdown 为空 map */
function liveRankMap() {
  const map = new Map();
  if (room.phase === 'lobby' || room.phase === 'countdown') return map;
  if (room.phase === 'finished') {
    for (const p of room.players) map.set(p.id, p.rank || 0);
    return map;
  }
  let rank = 0;
  const finished = room.players.filter((p) => p.finished).sort((a, b) => (a.rank || 0) - (b.rank || 0));
  for (const p of finished) {
    map.set(p.id, p.rank);
    rank = Math.max(rank, p.rank);
  }
  const unfinished = room.players
    .filter((p) => !p.finished)
    .sort((a, b) => b.distance - a.distance || a.lane - b.lane);
  for (const p of unfinished) {
    rank += 1;
    map.set(p.id, rank);
  }
  return map;
}

function elapsedMsFor(now) {
  if (room.phase !== 'racing' || !room.racingStartedAt) return 0;
  return clamp(Math.round(now - room.racingStartedAt), 0, CONFIG.raceDurationMs);
}

function publicState(now = nowMs()) {
  const ranks = liveRankMap();
  const racingNow = room.phase === 'racing';
  const finishedNow = room.phase === 'finished';
  return {
    room: ROOM_NAME,
    phase: room.phase,
    round: room.round,
    phaseEndsAt: room.phaseEndsAt,
    elapsedMs: elapsedMsFor(now),
    closing: racingNow ? room.closing : false,
    players: sortedPlayers().map((p) => ({
      id: p.id,
      name: p.name,
      color: p.color,
      lane: p.lane,
      connected: p.connected,
      distance: round(p.distance, 2),
      speed: round(p.speed, 3),
      mode: p.mode,
      rate: racingNow && !p.finished ? round(effectiveRate(p, now).rate, 2) : 0,
      finished: p.finished,
      finishTimeMs: p.finishTimeMs === null ? null : Math.round(p.finishTimeMs),
      rank: ranks.get(p.id) || 0,
      rateHistory: finishedNow ? p.rateHistory.map((s) => ({ t: s.t, rate: s.rate })) : [],
      avgRate: finishedNow ? round(p.avgRate || 0, 2) : 0,
      peakRate: finishedNow ? round(p.peakRate || 0, 2) : 0,
    })),
  };
}

function buildTick(now) {
  const ranks = liveRankMap();
  const racingNow = room.phase === 'racing';
  return {
    type: 'tick',
    phase: room.phase,
    serverTime: now,
    phaseEndsAt: room.phaseEndsAt,
    remainingMs: Math.max(0, Math.round(room.phaseEndsAt - now)),
    elapsedMs: elapsedMsFor(now),
    closing: racingNow ? room.closing : false,
    players: sortedPlayers().map((p) => ({
      id: p.id,
      distance: round(p.distance, 2),
      speed: round(p.speed, 3),
      mode: p.mode,
      rate: racingNow && !p.finished ? round(effectiveRate(p, now).rate, 2) : 0,
      finished: p.finished,
      finishTimeMs: p.finishTimeMs === null ? null : Math.round(p.finishTimeMs),
      rank: room.phase === 'racing' ? ranks.get(p.id) || 0 : 0,
    })),
  };
}

// ---------------------------------------------------------------------------
// 发送/广播
// ---------------------------------------------------------------------------

function sendRaw(ws, raw) {
  if (ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(raw);
    } catch {
      /* ignore */
    }
  }
}

function sendJson(ws, obj) {
  sendRaw(ws, JSON.stringify(obj));
}

function broadcast(obj) {
  const raw = JSON.stringify(obj);
  for (const ws of clients.keys()) sendRaw(ws, raw);
}

function broadcastState() {
  broadcast({ type: 'state', serverTime: nowMs(), state: publicState() });
}

function broadcastTick(now = nowMs()) {
  if (room.phase !== 'countdown' && room.phase !== 'racing') return;
  broadcast(buildTick(now));
}

function sendError(ws, code, message) {
  sendJson(ws, { type: 'error', code, message });
}

// ---------------------------------------------------------------------------
// 阶段切换
// ---------------------------------------------------------------------------

function startCountdown(now) {
  if (room.phase !== 'lobby') {
    return { ok: false, code: 'CANNOT_START', message: '当前不在大厅阶段，无法开始比赛' };
  }
  const connected = room.players.filter((p) => p.connected);
  if (connected.length === 0) {
    return { ok: false, code: 'CANNOT_START', message: '还没有玩家加入，先让大家扫码吧' };
  }
  for (const p of room.players) resetPlayerRaceState(p);
  room.round += 1;
  room.closing = false;
  room.raceDeadline = null;
  room.racingStartedAt = null;
  room.nextSampleAtMs = 1000;
  room.phase = 'countdown';
  room.phaseEndsAt = now + CONFIG.countdownMs;
  broadcastState();
  broadcastTick(now);
  return { ok: true };
}

function beginRacing(now) {
  const connected = room.players.filter((p) => p.connected);
  if (connected.length === 0) {
    resetToLobby(now);
    return;
  }
  room.phase = 'racing';
  room.closing = false;
  room.racingStartedAt = now;
  room.raceDeadline = now + CONFIG.raceDurationMs;
  room.phaseEndsAt = room.raceDeadline;
  room.nextSampleAtMs = 1000;
  for (const p of room.players) {
    p.eventQueue = [];
    p.lastControlAt = 0;
  }
  broadcastState();
  broadcastTick(now);
}

/**
 * 结束比赛：
 * - 已冲线者保留 finished=true、finishTimeMs 与按冲线时间排出的名次；
 * - 未完赛者不伪造冲线，按当前距离从大到小排在所有冲线者之后；
 * - 结果页据此分别显示“冲线 00:24.18”与“未完赛 · 距离 187.3 m”。
 */
function endRace(now) {
  // 先为未完赛者补上终点前的最后一段采样，再结算频率统计（须在清空 eventQueue 之前）
  const raceEndMs = room.racingStartedAt ? clamp(now - room.racingStartedAt, 0, CONFIG.raceDurationMs) : CONFIG.raceDurationMs;
  for (const p of room.players) {
    if (!p.finished) {
      const lastT = p.rateHistory.length ? p.rateHistory[p.rateHistory.length - 1].t : 0;
      const endT = Math.round(raceEndMs);
      if (endT - lastT >= 250 && p.rateHistory.length < 64) {
        const rate = p.connected ? effectiveRate(p, now).rate : 0;
        p.rateHistory.push({ t: endT, rate: round(rate, 2) });
      }
    }
    finalizeRateStats(p);
  }
  let maxRank = 0;
  for (const p of room.players) {
    if (p.finished && p.rank > maxRank) maxRank = p.rank;
  }
  const unfinished = room.players
    .filter((p) => !p.finished)
    .sort((a, b) => b.distance - a.distance || a.lane - b.lane);
  for (const p of unfinished) {
    maxRank += 1;
    p.rank = maxRank;
  }
  for (const p of room.players) {
    p.speed = 0;
    p.eventQueue = [];
    p.lastControlAt = 0;
  }
  room.phase = 'finished';
  room.closing = false;
  room.racingStartedAt = null;
  room.raceDeadline = null;
  room.phaseEndsAt = now + CONFIG.resultMs;
  broadcastState();
}

function resetToLobby(now = nowMs()) {
  for (const p of room.players) {
    if (p.removeTimer) {
      clearTimeout(p.removeTimer);
      p.removeTimer = null;
    }
  }
  // 只保留在线玩家；掉线者不再保留
  room.players = room.players.filter((p) => p.connected);
  for (const p of room.players) resetPlayerRaceState(p);
  room.phase = 'lobby';
  room.phaseEndsAt = null;
  room.closing = false;
  room.racingStartedAt = null;
  room.raceDeadline = null;
  room.nextSampleAtMs = 1000;
  broadcastState();
  void now;
}

// ---------------------------------------------------------------------------
// 比赛物理（服务端权威）
// ---------------------------------------------------------------------------

function stepRace(dt, now) {
  let maxFinishedRank = 0;
  for (const p of room.players) {
    if (p.finished && p.rank > maxFinishedRank) maxFinishedRank = p.rank;
  }

  const intervalStart = now - dt * 1000;
  const crossing = [];
  for (const p of room.players) {
    if (p.finished) {
      p.speed = 0;
      p.eventQueue = [];
      continue;
    }
    const stale = !p.connected || now - p.lastControlAt > PHYSICS.inputTimeoutMs;
    if (stale) {
      p.eventQueue = [];
    }
    const target = stale ? 0 : targetSpeedFor(p, now);
    const changeRate = target >= p.speed ? PHYSICS.accelRate : PHYSICS.decelRate;
    const diff = target - p.speed;
    const maxStep = changeRate * dt;
    p.speed = Math.abs(diff) <= maxStep ? target : p.speed + Math.sign(diff) * maxStep;
    const distBefore = p.distance;
    p.distance += p.speed * CONFIG.maxSpeedMps * dt;

    if (p.distance >= CONFIG.raceDistanceM) {
      // 在 tick 内插值出更精确的冲线时刻，用于“冲线看时间”的排名与显示
      const span = p.distance - distBefore;
      const frac = span > 0 ? clamp((CONFIG.raceDistanceM - distBefore) / span, 0, 1) : 1;
      const crossAbs = intervalStart + frac * dt * 1000;
      const elapsedMs = clamp(crossAbs - room.racingStartedAt, 0, CONFIG.raceDurationMs);
      p.distance = CONFIG.raceDistanceM;
      crossing.push({ player: p, finishTimeMs: elapsedMs });
    }
  }

  // 同一 tick 内多人冲线：按插值后的冲线用时排序，用时相同再按 lane
  crossing.sort((a, b) => a.finishTimeMs - b.finishTimeMs || a.player.lane - b.player.lane);
  for (const item of crossing) {
    const p = item.player;
    maxFinishedRank += 1;
    const finishT = Math.round(clamp(item.finishTimeMs, 0, CONFIG.raceDurationMs));
    const lastT = p.rateHistory.length ? p.rateHistory[p.rateHistory.length - 1].t : 0;
    if (finishT - lastT >= 250 && p.rateHistory.length < 64) {
      const rateAtFinish = p.connected ? effectiveRate(p, now).rate : 0;
      p.rateHistory.push({ t: finishT, rate: round(rateAtFinish, 2) });
    }
    p.finished = true;
    p.finishTimeMs = finishT;
    p.rank = maxFinishedRank;
    p.speed = 0;
    p.eventQueue = [];
    p.lastControlAt = 0;
  }

  // 首名冲线：开启收尾窗口（取“首名冲线时刻 + 5s”与“30s 总时限”中较早者）
  let startedClosing = false;
  if (crossing.length > 0 && !room.closing) {
    room.closing = true;
    const firstFinishMs = Math.min(...crossing.map((item) => item.finishTimeMs));
    const firstFinishAt = room.racingStartedAt + Math.round(firstFinishMs);
    room.phaseEndsAt = Math.min(room.raceDeadline, firstFinishAt + CONFIG.finishWindowMs);
    startedClosing = true;
  }

  const connected = room.players.filter((p) => p.connected);
  if (connected.length > 0 && connected.every((p) => p.finished)) {
    endRace(now);
    return;
  }
  if (now >= room.phaseEndsAt) {
    endRace(now);
    return;
  }
  if (startedClosing) broadcastState();
}

/** @type {NodeJS.Timeout | null} */
let loopHandle = null;
let lastLoopAt = nowMs();

function gameLoop() {
  const now = nowMs();
  const prev = lastLoopAt;
  const dt = clamp((now - prev) / 1000, 0, 0.1);
  lastLoopAt = now;

  if (room.phase === 'countdown') {
    if (now >= room.phaseEndsAt) {
      beginRacing(now);
      return;
    }
    broadcastTick(now);
  } else if (room.phase === 'racing') {
    // 只把物理推进到当前阶段截止时刻为止：截止后才越线的不会被记为冲线
    const endAt = room.phaseEndsAt;
    const stepEnd = Math.min(now, endAt);
    const stepDt = clamp((stepEnd - prev) / 1000, 0, 0.1);
    stepRace(stepDt, stepEnd);
    if (room.phase === 'racing') {
      sampleRaceRates(now);
      broadcastTick(now);
    }
  } else if (room.phase === 'finished') {
    if (now >= room.phaseEndsAt) resetToLobby(now);
  }
}

// ---------------------------------------------------------------------------
// 玩家加入 / 离开 / 掉线
// ---------------------------------------------------------------------------

function bindPlayerToSocket(player, ws) {
  if (player.removeTimer) {
    clearTimeout(player.removeTimer);
    player.removeTimer = null;
  }
  const oldWs = player.ws;
  if (oldWs && oldWs !== ws) {
    const oldClient = clients.get(oldWs);
    if (oldClient) oldClient.playerId = null;
    try {
      oldWs.close(4001, 'replaced');
    } catch {
      /* ignore */
    }
  }
  player.ws = ws;
  player.connected = true;
  player.eventQueue = [];
  player.lastControlAt = 0;
  const client = clients.get(ws);
  if (client) client.playerId = player.id;
}

function replyJoined(ws, player, clientId, reconnected) {
  sendJson(ws, {
    type: 'player:joined',
    playerId: player.id,
    clientId,
    name: player.name,
    color: player.color,
    lane: player.lane,
    round: room.round,
    reconnected,
  });
}

function joinPlayer(ws, client, msg, now) {
  if (client.playerId) {
    sendError(ws, 'BAD_MESSAGE', '你已经加入赛场');
    return;
  }
  if (client.role === 'screen') {
    // 大屏与玩家身份互斥，避免同一连接既当主持人又当选手
    sendError(ws, 'BAD_MESSAGE', '大屏连接不能同时作为玩家');
    return;
  }
  const clientId = normalizeClientId(msg.clientId);
  if (!clientId) {
    sendError(ws, 'BAD_MESSAGE', '客户端标识无效，请刷新页面后重试');
    return;
  }

  const existing = room.players.find((p) => p.clientId === clientId);
  if (existing) {
    // 重连 / 顶号：任意阶段都允许恢复原玩家（大厅/倒计时/比赛/结果阶段）
    bindPlayerToSocket(existing, ws);
    replyJoined(ws, existing, clientId, true);
    broadcastState();
    return;
  }

  if (room.phase === 'countdown' || room.phase === 'racing') {
    sendError(ws, 'ROOM_LOCKED', '比赛进行中，请等待下一轮开始');
    return;
  }
  if (room.phase === 'finished') {
    sendError(ws, 'RACE_FINISHED', '本轮已结束，下一轮马上开始');
    return;
  }

  // 以下仅大厅阶段的新玩家
  if (room.players.length >= CONFIG.maxPlayers) {
    sendError(ws, 'ROOM_FULL', '赛场已满（最多 8 人），请等待下一轮');
    return;
  }
  const name = normalizeName(msg.name, CONFIG.maxNameLength);
  if (!name) {
    sendError(ws, 'NAME_INVALID', '请输入 1~12 个字符的昵称');
    return;
  }
  const lane = firstFreeLane();
  if (lane < 0) {
    sendError(ws, 'ROOM_FULL', '赛场已满（最多 8 人），请等待下一轮');
    return;
  }
  const player = createPlayer({ clientId, name, lane, ws });
  room.players.push(player);
  client.playerId = player.id;
  replyJoined(ws, player, clientId, false);
  broadcastState();
  void now;
}

function detachClientFromPlayer(player) {
  if (player.ws) {
    const c = clients.get(player.ws);
    if (c && c.playerId === player.id) c.playerId = null;
  }
  player.ws = null;
}

function removePlayer(player) {
  if (player.removeTimer) {
    clearTimeout(player.removeTimer);
    player.removeTimer = null;
  }
  const idx = room.players.indexOf(player);
  if (idx !== -1) room.players.splice(idx, 1);
}

function scheduleEviction(player) {
  if (player.removeTimer) clearTimeout(player.removeTimer);
  player.removeTimer = setTimeout(() => {
    player.removeTimer = null;
    if (player.connected) return;
    if (room.phase === 'finished') return; // 结果页保留到回大厅
    const idx = room.players.indexOf(player);
    if (idx === -1) return;
    room.players.splice(idx, 1);
    const now = nowMs();
    if (room.phase === 'countdown' || room.phase === 'racing') {
      if (room.players.length === 0) {
        resetToLobby(now);
        return;
      }
    }
    broadcastState();
  }, CONFIG.disconnectGraceMs);
}

function onSocketClose(ws, client) {
  clients.delete(ws);
  if (!client.playerId) return;
  const player = getPlayer(client.playerId);
  if (!player || player.ws !== ws) return;

  player.ws = null;
  player.eventQueue = [];
  player.lastControlAt = 0;

  if (room.phase === 'lobby') {
    removePlayer(player);
    broadcastState();
    return;
  }
  if (room.phase === 'countdown' || room.phase === 'racing') {
    player.connected = false;
    scheduleEviction(player);
    broadcastState();
    return;
  }
  // finished：先标记离线，保留名次到结果页结束
  player.connected = false;
  broadcastState();
}

function leavePlayer(ws, client, now) {
  if (!client.playerId) {
    sendError(ws, 'NOT_JOINED', '你还没有加入赛场');
    return;
  }
  const player = getPlayer(client.playerId);
  if (!player || player.ws !== ws) {
    client.playerId = null;
    sendError(ws, 'NOT_JOINED', '你已不在赛场中');
    return;
  }
  /*
   * 手机端收到 player:leave 后可以在同一连接上重新加入，因此这里保留 ws 连接，
   * 只是解除 client.playerId 绑定并更新房间。
   */
  if (room.phase === 'lobby') {
    detachClientFromPlayer(player);
    client.playerId = null;
    removePlayer(player);
    broadcastState();
    return;
  }
  if (room.phase === 'countdown' || room.phase === 'racing') {
    detachClientFromPlayer(player);
    client.playerId = null;
    removePlayer(player);
    if (room.players.length === 0) {
      resetToLobby(now);
    } else {
      broadcastState();
    }
    return;
  }
  // finished：仅标记离线，保留结果到自动回大厅
  player.connected = false;
  detachClientFromPlayer(player);
  client.playerId = null;
  broadcastState();
}

// ---------------------------------------------------------------------------
// WebSocket 消息处理
// ---------------------------------------------------------------------------

const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });

function takeToken(client, now) {
  const elapsed = Math.max(0, now - client.lastRefillAt);
  client.tokens = Math.min(70, client.tokens + elapsed * 0.001 * 45);
  client.lastRefillAt = now;
  if (client.tokens < 1) return false;
  client.tokens -= 1;
  return true;
}

function handleMessage(ws, client, raw) {
  let msg;
  try {
    msg = JSON.parse(raw);
  } catch {
    sendError(ws, 'BAD_MESSAGE', '消息不是合法的 JSON');
    return;
  }
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.type !== 'string') {
    sendError(ws, 'BAD_MESSAGE', '消息格式不正确');
    return;
  }
  const now = nowMs();

  if (msg.type === 'ping') {
    sendJson(ws, { type: 'pong', t: msg.t === undefined ? null : msg.t });
    return;
  }

  if (!takeToken(client, now)) {
    if (msg.type !== 'player:control') {
      sendError(ws, 'RATE_LIMITED', '操作太频繁，请稍后再试');
    }
    return;
  }

  switch (msg.type) {
    case 'screen:hello': {
      if (client.playerId) {
        sendError(ws, 'BAD_MESSAGE', '大屏连接不能同时作为玩家');
        return;
      }
      client.role = 'screen';
      sendJson(ws, { type: 'state', serverTime: now, state: publicState() });
      return;
    }
    case 'host:start': {
      if (client.role !== 'screen') {
        sendError(ws, 'HOST_ONLY', '只有大屏端可以开始比赛');
        return;
      }
      const result = startCountdown(now);
      if (!result.ok) sendError(ws, result.code, result.message);
      return;
    }
    case 'host:reset': {
      if (client.role !== 'screen') {
        sendError(ws, 'HOST_ONLY', '只有大屏端可以重置比赛');
        return;
      }
      resetToLobby(now);
      return;
    }
    case 'player:join': {
      joinPlayer(ws, client, msg, now);
      return;
    }
    case 'player:mode': {
      if (!client.playerId) {
        sendError(ws, 'NOT_JOINED', '你还没有加入赛场');
        return;
      }
      const player = getPlayer(client.playerId);
      if (!player || player.ws !== ws) return;
      const mode = msg.mode === 'tap' || msg.mode === 'shake' ? msg.mode : null;
      if (!mode) {
        sendError(ws, 'BAD_MESSAGE', '无效的加速方式');
        return;
      }
      if (room.phase !== 'lobby') {
        sendError(ws, 'MODE_LOCKED', '比赛开始后不能切换加速方式');
        return;
      }
      if (player.mode !== mode) {
        player.mode = mode;
        player.eventQueue = [];
        player.lastControlAt = 0;
        broadcastState();
      }
      return;
    }
    case 'player:control': {
      if (!client.playerId) {
        sendError(ws, 'NOT_JOINED', '你还没有加入赛场');
        return;
      }
      const player = getPlayer(client.playerId);
      if (!player || player.ws !== ws) return;
      if (room.phase !== 'racing' || player.finished) return;
      // events：距上一控制包新增的有效输入事件数（连点模式下为点击数，摇一摇模式下为有效摇动次数）
      const eventsRaw = Number(msg.events);
      const events = Number.isFinite(eventsRaw) ? clamp(Math.floor(eventsRaw), 0, PHYSICS.maxEventsPerPacket) : 0;
      if (events > 0) {
        pruneEvents(player, now);
        player.eventQueue.push({ t: now, count: events });
      }
      player.lastControlAt = now;
      return;
    }
    case 'player:leave': {
      leavePlayer(ws, client, now);
      return;
    }
    default: {
      sendError(ws, 'BAD_MESSAGE', '未知的消息类型');
    }
  }
}

wss.on('connection', (ws) => {
  const now = nowMs();
  const client = { role: null, playerId: null, tokens: 70, lastRefillAt: now };
  clients.set(ws, client);
  ws.isAlive = true;
  ws.on('pong', () => {
    ws.isAlive = true;
  });
  ws.on('message', (data, isBinary) => {
    if (isBinary) return;
    try {
      handleMessage(ws, client, data.toString('utf8'));
    } catch (err) {
      console.error('[ShakeRush] message handler error:', err);
      sendError(ws, 'INTERNAL', '服务端处理消息时出错');
    }
  });
  ws.on('close', () => {
    try {
      onSocketClose(ws, client);
    } catch (err) {
      console.error('[ShakeRush] close handler error:', err);
    }
  });
  ws.on('error', () => {
    /* close 事件会做清理 */
  });

  sendJson(ws, {
    type: 'welcome',
    serverTime: now,
    config: CLIENT_CONFIG,
    state: publicState(),
  });
});

const heartbeatHandle = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    try {
      ws.ping();
    } catch {
      /* ignore */
    }
  }
}, 15000);
heartbeatHandle.unref?.();

// ---------------------------------------------------------------------------
// 网络与证书
// ---------------------------------------------------------------------------

function listLanCandidates() {
  const list = [];
  const ifaces = os.networkInterfaces();
  for (const [name, addrs] of Object.entries(ifaces)) {
    for (const addr of addrs || []) {
      if (addr.family === 'IPv4' && !addr.internal) {
        list.push({ name, address: addr.address });
      }
    }
  }
  return list;
}

const VIRTUAL_IFACE_RE = /(vmware|virtualbox|vbox|vethernet|hyper-v|wsl|docker|loopback|zerotier|tailscale|bluetooth|蓝牙|本地连接\s*\*)/i;
const PHYSICAL_IFACE_RE = /(wi-?fi|wlan|wireless|无线|以太网|ethernet|^en\d|^eth\d|^wl)/i;

function rankLanCandidate(c) {
  let score = 0;
  if (VIRTUAL_IFACE_RE.test(c.name)) score -= 100;
  if (PHYSICAL_IFACE_RE.test(c.name)) score += 20;
  if (/^192\.168\./.test(c.address)) score += 5;
  else if (/^10\./.test(c.address)) score += 4;
  else if (/^172\.(1[6-9]|2\d|3[01])\./.test(c.address)) score += 3;
  if (/^169\.254\./.test(c.address)) score -= 50;
  return score;
}

function urlHost(host) {
  return net.isIP(host) === 6 && !host.startsWith('[') ? '[' + host + ']' : host;
}

function parsePort(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 && n <= 65535 ? n : fallback;
}

async function ensureCertificate(hosts) {
  const keyPath = path.join(CERT_DIR, 'dev-key.pem');
  const certPath = path.join(CERT_DIR, 'dev-cert.pem');
  const metaPath = path.join(CERT_DIR, 'dev-meta.json');
  const wanted = Array.from(new Set(hosts.map((h) => String(h).trim()).filter(Boolean))).sort();

  try {
    const meta = JSON.parse(await fsp.readFile(metaPath, 'utf8'));
    const savedHosts = Array.isArray(meta.hosts) ? [...meta.hosts].sort() : [];
    if (JSON.stringify(savedHosts) === JSON.stringify(wanted)) {
      const [key, cert] = await Promise.all([fsp.readFile(keyPath, 'utf8'), fsp.readFile(certPath, 'utf8')]);
      return { key, cert, fingerprint: meta.fingerprint || null, reused: true };
    }
  } catch {
    /* 重新生成 */
  }

  const altNames = [];
  for (const h of wanted) {
    const ipVersion = net.isIP(h);
    if (ipVersion === 4 || ipVersion === 6) altNames.push({ type: 7, ip: h });
    else altNames.push({ type: 2, value: h });
  }
  const notBeforeDate = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const notAfterDate = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
  const pems = await selfsigned.generate([{ name: 'commonName', value: 'shake-rush.local' }], {
    keyType: 'rsa',
    keySize: 2048,
    algorithm: 'sha256',
    notBeforeDate,
    notAfterDate,
    extensions: [
      { name: 'basicConstraints', cA: false },
      { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
      { name: 'extKeyUsage', serverAuth: true },
      { name: 'subjectAltName', altNames },
    ],
  });

  await fsp.mkdir(CERT_DIR, { recursive: true });
  await fsp.writeFile(keyPath, pems.private, { mode: 0o600 });
  await fsp.writeFile(certPath, pems.cert);
  await fsp.writeFile(
    metaPath,
    JSON.stringify({ hosts: wanted, createdAt: new Date().toISOString(), fingerprint: pems.fingerprint }, null, 2)
  );
  return { key: pems.private, cert: pems.cert, fingerprint: pems.fingerprint, reused: false };
}

// ---------------------------------------------------------------------------
// HTTP 服务
// ---------------------------------------------------------------------------

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

/** @type {any | null} */
let joinInfoCache = null;
/** @type {http.Server | null} */
let httpServer = null;
/** @type {https.Server | null} */
let httpsServer = null;
let certFingerprint = null;
const startedAt = nowMs();

function sendText(res, statusCode, text, extraHeaders = {}) {
  const body = Buffer.from(String(text), 'utf8');
  res.writeHead(statusCode, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function sendJsonResponse(res, statusCode, obj, headOnly = false) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(headOnly ? undefined : body);
}

async function serveFile(req, res, filePath) {
  let stat;
  try {
    stat = await fsp.stat(filePath);
  } catch {
    if (path.basename(filePath) === 'favicon.ico') {
      res.writeHead(204, { 'Cache-Control': 'public, max-age=3600' });
      res.end();
      return;
    }
    sendText(res, 404, '404 · 找不到该页面');
    return;
  }
  if (!stat.isFile()) {
    sendText(res, 404, '404 · 找不到该页面');
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Content-Length': stat.size,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    try {
      res.destroy();
    } catch {
      /* ignore */
    }
  });
  stream.pipe(res);
}

async function buildJoinInfo() {
  const httpPort = httpServer ? httpServer.address().port : 8080;
  const httpsPort = httpsServer ? httpsServer.address().port : null;
  const lanCandidates = listLanCandidates().sort((a, b) => rankLanCandidate(b) - rankLanCandidate(a));
  const lanAddresses = Array.from(new Set(lanCandidates.map((c) => c.address)));
  const preferredHost = (process.env.PUBLIC_HOST || lanCandidates[0]?.address || '127.0.0.1').trim();
  const hostForUrl = urlHost(preferredHost);
  const joinUrlHttp = 'http://' + hostForUrl + ':' + httpPort + '/play';
  const joinUrlHttps = httpsPort ? 'https://' + hostForUrl + ':' + httpsPort + '/play' : null;

  let joinUrl = joinUrlHttps || joinUrlHttp;
  if (process.env.PUBLIC_URL) {
    const raw = process.env.PUBLIC_URL.trim().replace(/\/+$/, '');
    joinUrl = raw.endsWith('/play') ? raw : raw + '/play';
  }

  let qrDataUrl = null;
  try {
    qrDataUrl = await QRCode.toDataURL(joinUrl, {
      width: 640,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: { dark: '#080d1a', light: '#ffffff' },
    });
  } catch (err) {
    console.warn('[ShakeRush] 二维码生成失败，将降级为链接展示：', err.message);
  }

  joinInfoCache = {
    room: ROOM_NAME,
    joinUrl,
    joinUrlHttps,
    joinUrlHttp,
    qrDataUrl,
    httpsEnabled: !!httpsPort,
    secureJoin: joinUrl.startsWith('https://'),
    preferredHost,
    httpPort,
    httpsPort,
    lanAddresses,
  };
  return joinInfoCache;
}

function healthPayload() {
  const now = nowMs();
  const state = publicState();
  return {
    ok: true,
    phase: room.phase,
    round: room.round,
    phaseEndsAt: room.phaseEndsAt,
    players: state.players.length,
    connectedPlayers: state.players.filter((p) => p.connected).length,
    httpsEnabled: !!httpsServer,
    joinUrl: joinInfoCache ? joinInfoCache.joinUrl : null,
    now,
    uptimeSec: Math.round((now - startedAt) / 1000),
  };
}

async function handleRequest(req, res) {
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch {
    sendText(res, 400, '400 · Bad Request');
    return;
  }
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    sendText(res, 400, '400 · Bad Request');
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendText(res, 405, '405 · Method Not Allowed', { Allow: 'GET, HEAD' });
    return;
  }
  const headOnly = req.method === 'HEAD';

  try {
    if (pathname === '/api/join-info') {
      if (!joinInfoCache) await buildJoinInfo();
      sendJsonResponse(res, 200, joinInfoCache, headOnly);
      return;
    }
    if (pathname === '/api/health') {
      sendJsonResponse(res, 200, healthPayload(), headOnly);
      return;
    }
    if (pathname.startsWith('/api/')) {
      sendJsonResponse(res, 404, { ok: false, error: 'not_found' }, headOnly);
      return;
    }

    if (pathname === '/' || pathname === '/screen' || pathname === '/screen/') {
      await serveFile(req, res, path.join(PUBLIC_DIR, 'screen.html'));
      return;
    }
    if (pathname === '/play' || pathname === '/play/') {
      await serveFile(req, res, path.join(PUBLIC_DIR, 'play.html'));
      return;
    }

    const rel = pathname.replace(/^\/+/, '');
    const target = path.resolve(PUBLIC_DIR, rel);
    if (target !== PUBLIC_DIR && !target.startsWith(PUBLIC_DIR + path.sep)) {
      sendText(res, 403, '403 · Forbidden');
      return;
    }
    await serveFile(req, res, target);
  } catch (err) {
    console.error('[ShakeRush] request error:', err);
    if (!res.headersSent) sendText(res, 500, '500 · Internal Server Error');
    else res.destroy();
  }
}

function attachUpgrade(server) {
  server.on('upgrade', (req, socket, head) => {
    let pathname = '';
    try {
      pathname = new URL(req.url, 'http://localhost').pathname;
    } catch {
      /* ignore */
    }
    if (pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve(undefined);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port);
  });
}

function printStartupInfo() {
  const info = joinInfoCache;
  const localHttpPort = info.httpPort;
  const localHttpsPort = info.httpsPort;
  const lines = [
    '',
    '  ==============================================================',
    '    Shake Rush · 摇摇狂奔  Demo 已启动',
    '  ==============================================================',
    '',
    '  大屏端（本机） : http://localhost:' + localHttpPort + '/screen',
  ];
  if (localHttpsPort) {
    lines.push('  大屏端（HTTPS）: https://localhost:' + localHttpsPort + '/screen');
  }
  lines.push(
    '  手机扫码地址   : ' + info.joinUrl,
    '  HTTP 备用地址  : ' + info.joinUrlHttp + (info.secureJoin ? '  （无摇一摇体感；只能选连点加速）' : ''),
    '  局域网地址     : ' + (info.lanAddresses.length ? info.lanAddresses.join(', ') : '未发现局域网 IPv4'),
    '  房间           : ' + info.room + ' · 最多 ' + CONFIG.maxPlayers + ' 人 · ' + CONFIG.raceDistanceM + ' 米 · 首名冲线后 ' + Math.round(CONFIG.finishWindowMs / 1000) + ' 秒收尾',
    '  加速方式       : 连点（满速 ' + CONFIG.modeFullRates.tap + ' 次/秒）或 摇一摇（满速 ' + CONFIG.modeFullRates.shake + ' 峰值/秒）· 赛前二选一 · 开赛锁定',
    ''
  );
  if (localHttpsPort) {
    lines.push(
      '  提示：HTTPS 使用本机自签证书。手机首次扫码会提示“连接不安全”，',
      '        点“高级/显示详细信息 → 继续访问”即可；授权后可选「摇一摇加速」（不授权也可选「连点加速」）。',
      ''
    );
  }
  if (!localHttpsPort) {
    lines.push('  注意：当前未启用 HTTPS。手机通过局域网 HTTP 访问时浏览器不提供摇一摇体感，', '        只能选择「连点加速」模式；如需摇一摇请使用 HTTPS。', '');
  }
  if (process.env.PUBLIC_URL) {
    lines.push('  PUBLIC_URL     : ' + process.env.PUBLIC_URL + '（二维码使用该地址）', '');
  }
  if (certFingerprint) {
    lines.push('  证书指纹       : ' + certFingerprint, '');
  }
  console.log(lines.join('\n'));
}

// ---------------------------------------------------------------------------
// 启动与关闭
// ---------------------------------------------------------------------------

async function start() {
  const wantedHttpPort = parsePort(process.env.PORT, 8080);
  const wantedHttpsPort = parsePort(process.env.HTTPS_PORT, 8443);
  const publicUrlHostname = (() => {
    if (!process.env.PUBLIC_URL) return null;
    try {
      return new URL(process.env.PUBLIC_URL).hostname || null;
    } catch {
      return null;
    }
  })();

  const lanCandidates = listLanCandidates();
  const certHosts = ['localhost', '127.0.0.1', '::1', ...lanCandidates.map((c) => c.address)];
  if (process.env.PUBLIC_HOST) certHosts.push(process.env.PUBLIC_HOST.trim());
  if (publicUrlHostname) certHosts.push(publicUrlHostname);

  let tlsOptions = null;
  if (!NO_HTTPS) {
    try {
      const cert = await ensureCertificate(certHosts);
      tlsOptions = { key: cert.key, cert: cert.cert };
      certFingerprint = cert.fingerprint || null;
    } catch (err) {
      console.warn('[ShakeRush] HTTPS 证书生成失败，将仅启动 HTTP：', err.message);
    }
  }

  httpServer = http.createServer(handleRequest);
  attachUpgrade(httpServer);
  try {
    await listen(httpServer, wantedHttpPort);
  } catch (err) {
    if (err && err.code === 'EADDRINUSE') {
      console.error('[ShakeRush] HTTP 端口 ' + wantedHttpPort + ' 已被占用。请先关闭占用程序，或用环境变量 PORT 指定其他端口。');
    } else {
      console.error('[ShakeRush] HTTP 服务启动失败：', err);
    }
    process.exit(1);
  }
  httpServer.on('error', (err) => console.error('[ShakeRush] HTTP server error:', err));

  if (tlsOptions) {
    httpsServer = https.createServer(tlsOptions, handleRequest);
    attachUpgrade(httpsServer);
    try {
      await listen(httpsServer, wantedHttpsPort);
    } catch (err) {
      if (err && err.code === 'EADDRINUSE') {
        console.error('[ShakeRush] HTTPS 端口 ' + wantedHttpsPort + ' 已被占用。请先关闭占用程序，或用环境变量 HTTPS_PORT 指定其他端口（或 NO_HTTPS=1 仅启动 HTTP）。');
      } else {
        console.error('[ShakeRush] HTTPS 服务启动失败：', err);
      }
      try {
        httpServer.close();
      } catch {
        /* ignore */
      }
      process.exit(1);
    }
    httpsServer.on('error', (err) => console.error('[ShakeRush] HTTPS server error:', err));
  }

  await buildJoinInfo();

  lastLoopAt = nowMs();
  loopHandle = setInterval(gameLoop, LOOP_INTERVAL_MS);
  printStartupInfo();
}

let shuttingDown = false;
function shutdown(reason) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (loopHandle) clearInterval(loopHandle);
  clearInterval(heartbeatHandle);
  for (const p of room.players) {
    if (p.removeTimer) clearTimeout(p.removeTimer);
  }
  for (const ws of wss.clients) {
    try {
      ws.terminate();
    } catch {
      /* ignore */
    }
  }
  for (const server of [httpServer, httpsServer]) {
    if (server) {
      try {
        server.close();
      } catch {
        /* ignore */
      }
    }
  }
  console.log('\n[ShakeRush] 已停止 (' + reason + ')');
  setTimeout(() => process.exit(0), 100).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

if (require.main === module) {
  start().catch((err) => {
    console.error('[ShakeRush] 启动失败：', err);
    process.exit(1);
  });
}

module.exports = {
  CONFIG,
  PHYSICS,
  room,
  // 仅用于测试脚本直接检查，不参与 HTTP/WS 接口
  _internals: { normalizeName, normalizeClientId, liveRankMap, publicState, buildTick },
};
