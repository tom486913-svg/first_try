// tests/protocol.test.mjs — 协议 / 服务端自动化验收（v0.1.2：连点 / 摇一摇二选一模式 + 结算频率走势数据）
// 运行：node tests/protocol.test.mjs        独立端口 18920–18999，自起自停 server.js，不占用 8080/8443
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createSuite, sleep, waitUntil, installSignalCleanup } from './helpers/harness.mjs';
import { startServer, makeTempDir, removeDirSafe, ROOT } from './helpers/server.mjs';
import { rawRequest, getJson } from './helpers/http.mjs';
import { TestClient, wsUrl } from './helpers/client.mjs';
import { findFreePorts } from './helpers/ports.mjs';

const CONTRACT_VERSION = 'v0.1.2';
const EXPECTED_CONFIG = {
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
  modeFullRates: { tap: 8, shake: 6 },
};
const CONFIG_KEYS = Object.keys(EXPECTED_CONFIG).sort();
const LEGACY_CONFIG_KEYS = ['tapRateCap', 'tapWindowMs', 'shakeBonusFactor'];
const STATE_KEYS = ['closing', 'elapsedMs', 'phase', 'phaseEndsAt', 'players', 'room', 'round'];
const TICK_KEYS = ['closing', 'elapsedMs', 'phase', 'phaseEndsAt', 'players', 'remainingMs', 'serverTime', 'type'];
// state 玩家字段（v0.1.2）：移除 tapRate/shake/button，新增 mode/rate/rateHistory/avgRate/peakRate
const STATE_PLAYER_KEYS = ['avgRate', 'color', 'connected', 'distance', 'finishTimeMs', 'finished', 'id', 'lane', 'mode', 'name', 'peakRate', 'rank', 'rate', 'rateHistory', 'speed'];
// tick 玩家字段（v0.1.2）：无 rateHistory/avgRate/peakRate/connected/name/color/lane
const TICK_PLAYER_KEYS = ['distance', 'finishTimeMs', 'finished', 'id', 'mode', 'rank', 'rate', 'speed'];
const PNG_SIG = '89504e470d0a1a0a';

// ---- 进程级清理：任何退出路径都停掉子进程/连接 ----
const activeServers = new Set();
const activeClients = new Set();
installSignalCleanup(async () => {
  await Promise.all([...activeClients].map((c) => c.terminate().catch(() => null)));
  await Promise.all([...activeServers].map((s) => s.stop().catch(() => null)));
});

const suite = createSuite('protocol');

// ---------------------------------------------------------------------------
// 通用断言 / 工具
// ---------------------------------------------------------------------------
function tickPlayer(tick, id) {
  if (!tick || !Array.isArray(tick.players)) return null;
  return tick.players.find((p) => p.id === id) || null;
}
/** 取 host 自某个消息下标之后收到的最后一条 tick */
function lastTickSince(host, fromIdx = 0) {
  const tks = host.ticks(fromIdx + 1);
  return tks[tks.length - 1] || null;
}
function byId(players, id) {
  return players.find((p) => p.id === id) || null;
}
function assertValidMode(mode, label = 'mode') {
  assert.ok(mode === 'tap' || mode === 'shake', `${label} 应为 'tap' 或 'shake'，实际 ${JSON.stringify(mode)}`);
}
function assertStateEnvelope(st, label = 'state') {
  assert.deepEqual(Object.keys(st).sort(), STATE_KEYS, `${label} 字段集合应为 ${CONTRACT_VERSION} 契约`);
  assert.equal(st.room, 'MAIN');
  assert.equal(typeof st.elapsedMs, 'number', `${label}.elapsedMs 应为数字`);
  assert.equal(typeof st.closing, 'boolean', `${label}.closing 应为布尔`);
  assert.ok(Array.isArray(st.players), `${label}.players 应为数组`);
}
function assertTickEnvelope(tk, label = 'tick') {
  assert.deepEqual(Object.keys(tk).sort(), TICK_KEYS, `${label} 字段集合应为 ${CONTRACT_VERSION} 契约`);
  assert.equal(typeof tk.elapsedMs, 'number', `${label}.elapsedMs 应为数字`);
  assert.equal(typeof tk.closing, 'boolean', `${label}.closing 应为布尔`);
  assert.ok(Array.isArray(tk.players), `${label}.players 应为数组`);
}
/** state.players[i] 字段集合：v0.1.2 新字段齐全（mode/rate/rateHistory/avgRate/peakRate），旧 tapRate/shake/button 已删除 */
function assertStatePlayerShape(p, label = 'state.player') {
  assert.deepEqual(Object.keys(p).sort(), STATE_PLAYER_KEYS, `${label} 字段集合应为 ${CONTRACT_VERSION} 契约（无 tapRate/shake/button，含 mode/rate/rateHistory/avgRate/peakRate）`);
  assertValidMode(p.mode, `${label}.mode`);
  assert.equal(typeof p.rate, 'number', `${label}.rate 应为数字`);
  assert.ok(Array.isArray(p.rateHistory), `${label}.rateHistory 应为数组`);
  assert.equal(typeof p.avgRate, 'number', `${label}.avgRate 应为数字`);
  assert.equal(typeof p.peakRate, 'number', `${label}.peakRate 应为数字`);
}
function assertTickPlayerShape(p, label = 'tick.player') {
  assert.deepEqual(Object.keys(p).sort(), TICK_PLAYER_KEYS, `${label} 字段集合应为 ${CONTRACT_VERSION} 契约（无 rateHistory/avgRate/peakRate）`);
  assertValidMode(p.mode, `${label}.mode`);
  assert.equal(typeof p.rate, 'number', `${label}.rate 应为数字`);
}
/** 非 finished 阶段的球员：历史必须为空数组、avg/peak 必须为 0、rate 视阶段为 0 */
function assertNoHistory(p, label = 'player') {
  assertStatePlayerShape(p, label);
  assert.deepEqual(p.rateHistory, [], `${label}.rateHistory 在非 finished 阶段应为 []`);
  assert.equal(p.avgRate, 0, `${label}.avgRate 在非 finished 阶段应为 0`);
  assert.equal(p.peakRate, 0, `${label}.peakRate 在非 finished 阶段应为 0`);
}
function assertStatePlayerReset(p, { mode = null, label = 'player' } = {}) {
  assertNoHistory(p, label);
  if (mode) assert.equal(p.mode, mode, `${label}.mode 应保留为 ${mode}`);
  assert.equal(p.connected, true, `${label}.connected`);
  assert.equal(p.distance, 0, `${label}.distance 应重置为 0`);
  assert.equal(p.speed, 0, `${label}.speed 应重置为 0`);
  assert.equal(p.rate, 0, `${label}.rate 应重置为 0`);
  assert.equal(p.finished, false, `${label}.finished 应重置为 false`);
  assert.equal(p.finishTimeMs, null, `${label}.finishTimeMs 应重置为 null`);
  assert.equal(p.rank, 0, `${label}.rank 应重置为 0`);
}
function assertLobbyState(st, { round, players = null, label = 'lobby state' } = {}) {
  assertStateEnvelope(st, label);
  assert.equal(st.phase, 'lobby');
  assert.equal(st.phaseEndsAt, null);
  assert.equal(st.elapsedMs, 0);
  assert.equal(st.closing, false);
  if (typeof round === 'number') assert.equal(st.round, round, `${label}.round`);
  if (typeof players === 'number') assert.equal(st.players.length, players, `${label}.players.length`);
}
function stats(values) {
  const n = values.length;
  const mean = values.reduce((a, b) => a + b, 0) / n;
  return { n, mean, min: Math.min(...values), max: Math.max(...values) };
}
/** 按协议公式从 rateHistory 重新计算时间加权平均与峰值（prevT=0 起算） */
function recomputeHistory(hist) {
  if (!hist.length) return { avg: 0, peak: 0, total: 0 };
  let weighted = 0, total = 0, peak = 0, prevT = 0;
  for (const s of hist) {
    const dur = Math.max(0, s.t - prevT);
    weighted += s.rate * dur;
    total += dur;
    if (s.rate > peak) peak = s.rate;
    prevT = s.t;
  }
  return { avg: total > 0 ? weighted / total : 0, peak, total };
}
/**
 * finished state 的 rateHistory / avgRate / peakRate 全量校验：
 *  - rateHistory 为 {t, rate} 数组，t 为整数毫秒且严格递增，rate ∈ [0, modeFullRates[mode]]
 *  - 首个采样应在约 1000ms（每秒采样）
 *  - 冲线者：最后采样 t ≤ finishTimeMs 且 finishTimeMs - 最后 t ≤ 300（冲线补采样或离上一秒采样 <250ms）；不得在冲线后继续采样
 *  - 未完赛者：最后采样 t 接近比赛结束 elapsed（0 ≤ endElapsed - 最后 t ≤ 300）
 *  - 自算时间加权平均/峰值与 avgRate/peakRate 误差 ≤ 0.06；全 0 数据 avg=peak=0
 */
function assertFinishedHistory(p, fullRates, { finishTimeMs = null, endElapsed = null, label = 'player' } = {}) {
  const full = fullRates[p.mode];
  assert.ok(full === 8 || full === 6, `${label}: 未知 mode ${p.mode}`);
  assert.equal(p.rate, 0, `${label}: finished state 中 rate 必须为 0`);
  assert.ok(Array.isArray(p.rateHistory), `${label}.rateHistory 应为数组`);
  assert.ok(p.rateHistory.length >= 1, `${label}: finished state 应有真实 rateHistory（当前为空）`);
  let prevT = -1;
  for (const s of p.rateHistory) {
    assert.deepEqual(Object.keys(s).sort(), ['rate', 't'], `${label}: rateHistory 元素应为 {t, rate}`);
    assert.equal(Number.isInteger(s.t), true, `${label}: rateHistory.t 应为整数毫秒: ${s.t}`);
    assert.ok(s.t > prevT, `${label}: rateHistory.t 必须严格递增（${prevT} -> ${s.t}）`);
    assert.ok(s.t >= 0 && s.t <= 30000, `${label}: rateHistory.t 应在 0..30000: ${s.t}`);
    assert.ok(typeof s.rate === 'number' && Number.isFinite(s.rate), `${label}: rate 应为数字`);
    assert.ok(s.rate >= 0 && s.rate <= full + 0.05, `${label}: rate=${s.rate} 超过模式 ${p.mode} 满速 ${full}`);
    assert.ok(Math.abs(s.rate * 100 - Math.round(s.rate * 100)) < 1e-6, `${label}: rateHistory.rate 应保留 2 位小数: ${s.rate}`);
    prevT = s.t;
  }
  const first = p.rateHistory[0];
  assert.ok(first.t === 1000, `${label}: 首个每秒采样应在 t=1000，实际 ${first.t}`);
  const last = p.rateHistory[p.rateHistory.length - 1];
  if (finishTimeMs !== null) {
    assert.ok(last.t <= finishTimeMs, `${label}: 冲线者最后采样 t=${last.t} 不得晚于 finishTimeMs=${finishTimeMs}（冲线后不应继续采样）`);
    assert.ok(finishTimeMs - last.t <= 300, `${label}: 冲线者最后采样应≈冲线时刻（finishTimeMs=${finishTimeMs}, last.t=${last.t}）`);
  }
  if (endElapsed !== null) {
    assert.ok(last.t <= endElapsed + 1, `${label}: 未完赛者最后采样 t=${last.t} 不得晚于比赛结束 ${endElapsed}`);
    assert.ok(endElapsed - last.t <= 300, `${label}: 未完赛者最后采样应≈比赛结束 elapsed（endElapsed=${endElapsed}, last.t=${last.t}）`);
  }
  assert.ok(Math.abs(p.avgRate * 100 - Math.round(p.avgRate * 100)) < 1e-6, `${label}: avgRate 应保留 2 位小数: ${p.avgRate}`);
  assert.ok(Math.abs(p.peakRate * 100 - Math.round(p.peakRate * 100)) < 1e-6, `${label}: peakRate 应保留 2 位小数: ${p.peakRate}`);
  const calc = recomputeHistory(p.rateHistory);
  assert.ok(Math.abs(calc.avg - p.avgRate) <= 0.06, `${label}: avgRate=${p.avgRate} 与 rateHistory 重算 ${calc.avg.toFixed(3)} 相差过大`);
  assert.ok(Math.abs(calc.peak - p.peakRate) <= 0.06, `${label}: peakRate=${p.peakRate} 与 rateHistory 重算峰值 ${calc.peak.toFixed(3)} 相差过大`);
  assert.ok(p.avgRate >= 0 && p.avgRate <= full + 0.05, `${label}: avgRate=${p.avgRate} 超出模式满速 ${full}`);
  assert.ok(p.peakRate >= 0 && p.peakRate <= full + 0.05, `${label}: peakRate=${p.peakRate} 超出模式满速 ${full}`);
  if (calc.peak === 0) {
    assert.equal(p.avgRate, 0, `${label}: 全 0 数据 avgRate 应为 0`);
    assert.equal(p.peakRate, 0, `${label}: 全 0 数据 peakRate 应为 0`);
    assert.equal(p.avgRate, 0); assert.equal(p.peakRate, 0);
  }
  return calc;
}

async function withServer(opts, fn) {
  const srv = await startServer({ quiet: true, ...opts });
  activeServers.add(srv);
  try {
    return await fn(srv);
  } finally {
    activeServers.delete(srv);
    await srv.stop();
  }
}

function makePool() {
  const clients = [];
  return {
    async connect(url, options) {
      const client = await TestClient.connect(url, options);
      clients.push(client);
      activeClients.add(client);
      return client;
    },
    async closeAll() {
      for (const c of clients.splice(0)) {
        activeClients.delete(c);
        try { await c.close(); } catch { /* ignore */ }
      }
    },
  };
}

/** 向大屏连接发 screen:hello，取回一条最新 state。 */
async function snapshot(screenClient) {
  const mark = screenClient.mark();
  screenClient.send({ type: 'screen:hello' });
  const msg = await screenClient.waitState(() => true, { from: mark, timeout: 2500, label: 'snapshot state' });
  return msg.state;
}

async function expectError(client, sendFn, code, { timeout = 2500 } = {}) {
  const mark = client.mark();
  await sendFn();
  const msg = await client.waitFor((m) => m.type === 'error', { from: mark, timeout, label: `error=${code}` });
  assert.equal(msg.code, code, `期望错误 ${code}，实际 ${msg.code}（${msg.message}）`);
  assert.equal(typeof msg.message, 'string');
  assert.ok(msg.message.length > 0, 'error.message 不应为空');
  return msg;
}

async function joinOn(client, name, clientId) {
  const mark = client.mark();
  client.send({ type: 'player:join', name, clientId });
  const reply = await client.waitFor((m) => m.type === 'player:joined' || m.type === 'error', {
    from: mark,
    label: `join reply(${JSON.stringify(name)})`,
  });
  assert.equal(
    reply.type,
    'player:joined',
    `加入失败 ${JSON.stringify(name)}: ${reply.type === 'error' ? reply.code + ' ' + reply.message : reply.type}`
  );
  return reply;
}

async function joinOk(pool, url, name, clientId) {
  const client = await pool.connect(url);
  const reply = await joinOn(client, name, clientId);
  return { client, reply };
}

/** 发送 player:mode（不等待结果；需要校验时可配合 expectError 或 host.waitState） */
function sendMode(client, mode) {
  const msg = { type: 'player:mode' };
  if (mode !== undefined) msg.mode = mode;
  client.send(msg);
}

// ---------------------------------------------------------------------------
// v0.1.2 事件驱动：真实 20Hz 定时器，按真实时间累积事件数（与定时器漂移无关）
//   mode 'events'      : 发送 {type:'player:control', events:n}（n = 自上一包以来按真实时间应新增的事件数）
//   mode 'empty'       : 20Hz 只发 {events:0} 空包（保持控制包新鲜，不产生事件）
//   mode 'legacyTaps'  : 20Hz 发旧 v0.1.1 字段 {taps:n, shake:0}（不含 events —— 应不被计入）
//   mode 'legacyShake' : 20Hz 发旧 v0.1.1 字段 {shake:0.8}（不含 events —— 应不被计入）
//   mode 'over'        : 20Hz 每包固定 events:99（验证非法/超大事件数被钳制且不崩溃）
//   mode 'silent'      : 完全不发控制包（验证 350ms 输入断流清空队列）
// ---------------------------------------------------------------------------
function eventDriver(client, { rate = 0, mode = 'events', intervalMs = 50 } = {}) {
  const st = { rate, mode, acc: 0, last: 0, timer: null, packets: 0, eventsSent: 0, intervalMs };
  const sendTick = () => {
    if (!client.isOpen()) return;
    const now = Date.now();
    st.packets += 1;
    if (st.mode === 'silent') { st.last = now; return; }
    if (st.mode === 'empty') { st.last = now; client.sendSilent({ type: 'player:control', events: 0 }); return; }
    if (st.mode === 'legacyShake') { st.last = now; client.sendSilent({ type: 'player:control', shake: 0.8 }); return; }
    if (st.mode === 'over') { st.last = now; client.sendSilent({ type: 'player:control', events: 99 }); return; }
    const dt = Math.max(0, now - st.last);
    st.last = now;
    st.acc += (dt / 1000) * st.rate;
    const due = Math.floor(st.acc + 1e-9);
    const n = Math.max(0, Math.min(12, due));
    st.acc -= due;
    if (st.mode === 'legacyTaps') { client.sendSilent({ type: 'player:control', taps: n, shake: 0 }); return; }
    st.eventsSent += n;
    client.sendSilent({ type: 'player:control', events: n });
  };
  st.start = () => {
    if (st.timer) return st;
    st.last = Date.now();
    st.acc = 0;
    st.timer = setInterval(sendTick, st.intervalMs);
    return st;
  };
  st.stop = () => { if (st.timer) { clearInterval(st.timer); st.timer = null; } };
  st.setMode = (mode, next = {}) => {
    if (typeof next.rate === 'number') { st.rate = next.rate; st.acc = 0; st.last = Date.now(); }
    st.mode = mode;
    if (!st.timer) st.start();
  };
  return st;
}

// ===========================================================================
// 1. HTTP 接口 / 页面 / 静态资源 / 404 / 405 / 路径穿越
// ===========================================================================
suite.test('HTTP：页面与静态资源、join-info、health、404/405、路径穿越防护', async () => {
  const [port] = await findFreePorts(18920, 1);
  await withServer({ name: 'http', port, noHttps: true }, async () => {
    for (const p of ['/', '/screen', '/screen/']) {
      const res = await rawRequest({ port, path: p });
      assert.equal(res.status, 200, `${p} status`);
      assert.match(res.headers['content-type'], /text\/html/);
      assert.ok(res.body.length > 500, `${p} 应返回大屏页面 HTML（实际 ${res.body.length} 字节）`);
      assert.equal(res.headers['x-content-type-options'], 'nosniff');
      assert.ok(!res.body.includes('createServer('), '页面响应不得泄露 server.js');
    }
    for (const p of ['/play', '/play/']) {
      const res = await rawRequest({ port, path: p });
      assert.equal(res.status, 200, `${p} status`);
      assert.match(res.headers['content-type'], /text\/html/);
      assert.ok(res.body.length > 500, `${p} 应返回手机控制器页面 HTML（实际 ${res.body.length} 字节）`);
    }
    const head = await rawRequest({ port, path: '/screen', method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.body, '');
    assert.ok(Number(head.headers['content-length']) > 500, 'HEAD 应带 Content-Length');
    const headApi = await rawRequest({ port, path: '/api/health', method: 'HEAD' });
    assert.equal(headApi.status, 200);
    assert.equal(headApi.body, '');
    assert.match(headApi.headers['content-type'], /application\/json/);

    const health = await getJson(port, '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);
    assert.equal(health.json.phase, 'lobby');
    assert.equal(health.json.round, 0);
    assert.equal(health.json.players, 0);
    assert.equal(health.json.connectedPlayers, 0);
    assert.equal(health.json.httpsEnabled, false);
    assert.ok(typeof health.json.joinUrl === 'string' && health.json.joinUrl.endsWith('/play'));
    assert.ok(Math.abs(health.json.now - Date.now()) < 5000);
    assert.equal(typeof health.json.uptimeSec, 'number');

    const info = await getJson(port, '/api/join-info');
    assert.equal(info.status, 200);
    const j = info.json;
    assert.equal(j.room, 'MAIN');
    assert.equal(j.httpPort, port);
    assert.equal(j.httpsPort, null);
    assert.equal(j.httpsEnabled, false);
    assert.equal(j.secureJoin, false);
    assert.equal(typeof j.preferredHost, 'string');
    assert.ok(j.preferredHost.length > 0);
    assert.equal(j.joinUrlHttp, `http://${j.preferredHost}:${port}/play`);
    assert.equal(j.joinUrlHttps, null);
    assert.equal(j.joinUrl, j.joinUrlHttp);
    assert.ok(Array.isArray(j.lanAddresses));
    assert.ok(j.qrDataUrl.startsWith('data:image/png;base64,'), 'qrDataUrl 应为 PNG data URL');
    const png = Buffer.from(j.qrDataUrl.split(',')[1], 'base64');
    assert.equal(png.subarray(0, 8).toString('hex'), PNG_SIG, '二维码应为合法 PNG');
    assert.ok(png.length > 500);

    // 静态资源：运行时枚举 public/ 下当前全部实际文件；UI 子代理并发重写中的文件跳过，不依赖具体 UI 文件名/ID
    const publicDir = path.join(ROOT, 'public');
    const files = [];
    (function walk(dir) {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) walk(full);
        else files.push(full);
      }
    })(publicDir);
    let staticChecked = 0;
    for (const full of files) {
      const rel = path.relative(publicDir, full).split(path.sep).join('/');
      const urlPath = '/' + rel;
      if (urlPath === '/screen.html' || urlPath === '/play.html') continue;
      let before;
      try { before = fs.readFileSync(full); } catch { continue; }
      const res = await rawRequest({ port, path: urlPath });
      let after;
      try { after = fs.readFileSync(full); } catch { continue; }
      if (!before.equals(after)) continue; // 并发重写中，不作为失败依据
      assert.equal(res.status, 200, `${urlPath} 应返回 200`);
      assert.ok(res.buffer.equals(before), `${urlPath} 内容应与磁盘文件逐字节一致`);
      if (urlPath.endsWith('.css')) assert.match(res.headers['content-type'], /text\/css/, `${urlPath} content-type`);
      else if (urlPath.endsWith('.js') || urlPath.endsWith('.mjs')) assert.match(res.headers['content-type'], /javascript/, `${urlPath} content-type`);
      else if (urlPath.endsWith('.svg')) assert.match(res.headers['content-type'], /image\/svg\+xml/, `${urlPath} content-type`);
      else if (urlPath.endsWith('.png')) assert.match(res.headers['content-type'], /image\/png/, `${urlPath} content-type`);
      else assert.ok(res.headers['content-type'], `${urlPath} 应带 Content-Type`);
      staticChecked += 1;
    }
    assert.ok(staticChecked >= 2, `应至少检查到 2 个静态资源（当前有效 ${staticChecked} 个；public 共 ${files.length} 个文件）`);

    const nf = await rawRequest({ port, path: '/definitely-missing.html' });
    assert.equal(nf.status, 404);
    assert.match(nf.headers['content-type'], /text\/plain/);
    const nf2 = await rawRequest({ port, path: '/__qa_missing__/x.js' });
    assert.equal(nf2.status, 404);
    const nfApi = await getJson(port, '/api/not-exist');
    assert.equal(nfApi.status, 404);
    assert.deepEqual(nfApi.json, { ok: false, error: 'not_found' });
    const fav = await rawRequest({ port, path: '/favicon.ico' });
    assert.equal(fav.status, 204);

    for (const method of ['POST', 'PUT', 'PATCH']) {
      const res = await rawRequest({
        port, path: '/', method,
        headers: { 'Content-Type': 'text/plain', 'Content-Length': '3' }, body: 'x=1',
      });
      assert.equal(res.status, 405, `${method} / -> ${res.status}`);
      assert.equal(res.headers.allow, 'GET, HEAD');
    }
    const del = await rawRequest({ port, path: '/api/health', method: 'DELETE' });
    assert.equal(del.status, 405);
    assert.equal(del.headers.allow, 'GET, HEAD');
    const postJoin = await rawRequest({
      port, path: '/api/join-info', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': '2' }, body: '{}',
    });
    assert.equal(postJoin.status, 405);

    const expect403 = ['/..%2fserver.js', '/..%2f..%2fpackage.json', '/css/..%2f..%2fserver.js', '/..%5cserver.js'];
    for (const p of expect403) {
      const res = await rawRequest({ port, path: p });
      assert.equal(res.status, 403, `${p} 应被拒绝，实际 ${res.status}`);
      assert.ok(!res.body.includes('createServer('), `${p} 不得泄露 server.js`);
    }
    const traversal = ['/js/%2e%2e/%2e%2e/package.json', '/%2e%2e/server.js', '/.cert/dev-key.pem', '/..%2f.cert/dev-key.pem', '/play.html%00.js'];
    for (const p of traversal) {
      const res = await rawRequest({ port, path: p });
      assert.ok([400, 403, 404].includes(res.status), `${p} 不应成功，实际 ${res.status}`);
      assert.ok(!res.body.includes('"dependencies"') && !res.body.includes('BEGIN PRIVATE KEY') && !res.body.includes('createServer('), `${p} 泄露了受保护文件`);
    }
    const badPct = await rawRequest({ port, path: '/%E0%A4%A' });
    assert.equal(badPct.status, 400, '非法百分号编码应返回 400');
  });
});

// ===========================================================================
// 2. WS 基础：v0.1.2 config / state 字段 / 角色互斥 / 错误码 / 连续控制包
// ===========================================================================
suite.test('WS 基础：welcome/config（v0.1.2 新字段、旧字段移除）、state 玩家字段、ping-pong、畸形消息、角色互斥、错误码、连续控制包不崩溃', async () => {
  const [port] = await findFreePorts(18927, 1);
  await withServer({ name: 'ws-basic', port, noHttps: true }, async (srv) => {
    const pool = makePool();
    const url = wsUrl(port);
    try {
      const c = await pool.connect(url);
      const welcome = await c.waitType('welcome');
      assert.equal(c.messages[0].type, 'welcome', 'welcome 必须是连接后的首条消息');
      assert.equal(typeof welcome.serverTime, 'number');
      assert.ok(Math.abs(welcome.serverTime - Date.now()) < 5000);
      // config：v0.1.2 字段集合严格一致（新增 rateWindowMs / modeFullRates；旧 tapRateCap/tapWindowMs/shakeBonusFactor 已移除）
      assert.deepEqual(Object.keys(welcome.config).sort(), CONFIG_KEYS, 'welcome.config 字段集合应为 v0.1.2 契约');
      for (const [k, v] of Object.entries(EXPECTED_CONFIG)) assert.deepEqual(welcome.config[k], v, `welcome.config.${k}`);
      assert.equal(welcome.config.rateWindowMs, 750);
      assert.deepEqual(welcome.config.modeFullRates, { tap: 8, shake: 6 });
      assert.equal(Array.isArray(welcome.config.modeFullRates), false, 'modeFullRates 应为对象而非数组');
      for (const oldKey of LEGACY_CONFIG_KEYS) {
        assert.equal(Object.prototype.hasOwnProperty.call(welcome.config, oldKey), false, `config 不应再包含旧字段 ${oldKey}`);
      }
      // state 信封与初始空大厅精确匹配
      assertStateEnvelope(welcome.state, 'welcome.state');
      assert.deepEqual(welcome.state, { room: 'MAIN', phase: 'lobby', round: 0, phaseEndsAt: null, elapsedMs: 0, closing: false, players: [] });

      // ping / pong
      for (const t of [1760000000000, 123.5, 'seq-7']) {
        const mark = c.mark();
        c.send({ type: 'ping', t });
        const pong = await c.waitType('pong', { from: mark });
        assert.equal(pong.t, t);
      }
      {
        const mark = c.mark();
        c.send({ type: 'ping' });
        const pong = await c.waitType('pong', { from: mark });
        assert.equal(pong.t, null, 'ping 无 t 时应回 pong t=null');
      }

      // 畸形 JSON / 非法结构 / 未知类型 → BAD_MESSAGE，且连接保持可用
      const badPayloads = ['{oops', '[]', '123', 'null', '"str"', 'true', '{}', '{"type":123}', '{"type":"nope"}'];
      for (const raw of badPayloads) {
        const mark = c.mark();
        c.send(raw);
        const err = await c.waitFor((m) => m.type === 'error', { from: mark, timeout: 2000, label: `error for ${raw}` });
        assert.equal(err.code, 'BAD_MESSAGE', `payload ${raw} -> ${err.code}`);
        assert.ok(typeof err.message === 'string' && err.message.length > 0);
      }
      {
        const mark = c.mark();
        c.send({ type: 'ping', t: 1 });
        const pong = await c.waitType('pong', { from: mark });
        assert.equal(pong.t, 1, '连续畸形消息后连接仍可用');
      }

      // 未加入 / 非大屏身份的错误
      await expectError(c, () => c.send({ type: 'host:start' }), 'HOST_ONLY');
      await expectError(c, () => c.send({ type: 'host:reset' }), 'HOST_ONLY');
      await expectError(c, () => c.send({ type: 'player:control', events: 1 }), 'NOT_JOINED');
      await expectError(c, () => c.send({ type: 'player:control', taps: 1, shake: 0.5 }), 'NOT_JOINED');
      await expectError(c, () => c.send({ type: 'player:mode', mode: 'shake' }), 'NOT_JOINED');
      await expectError(c, () => c.send({ type: 'player:leave' }), 'NOT_JOINED');

      // 大屏身份（observer）：screen:hello 正常；与玩家身份互斥
      const observer = await pool.connect(url);
      let om = observer.mark();
      observer.send({ type: 'screen:hello' });
      let os = await observer.waitState(() => true, { from: om, label: 'screen hello state' });
      assertLobbyState(os.state, { round: 0, players: 0, label: 'screen hello' });
      await expectError(observer, () => observer.send({ type: 'player:join', name: '主持兼选手', clientId: 'rolecheck-0001' }), 'BAD_MESSAGE');
      om = observer.mark();
      observer.send({ type: 'screen:hello' });
      os = await observer.waitState(() => true, { from: om, label: 'screen hello again' });
      assertLobbyState(os.state, { round: 0, players: 0 });
      await expectError(observer, () => observer.send({ type: 'host:start' }), 'CANNOT_START');
      assert.equal((await snapshot(observer)).players.length, 0, '大屏连接不得被加入为玩家');

      // player:join 参数校验
      const badJoins = [
        [{ type: 'player:join', name: '短标识', clientId: 'short' }, 'BAD_MESSAGE'],
        [{ type: 'player:join', name: 'abc', clientId: 'has space in it 123' }, 'BAD_MESSAGE'],
        [{ type: 'player:join', name: 'abc', clientId: 'x'.repeat(65) }, 'BAD_MESSAGE'],
        [{ type: 'player:join', name: 'abc' }, 'BAD_MESSAGE'],
        [{ type: 'player:join', name: 'abc', clientId: 12345 }, 'BAD_MESSAGE'],
        [{ type: 'player:join', name: '', clientId: 'qa-client-0001' }, 'NAME_INVALID'],
        [{ type: 'player:join', name: '   ', clientId: 'qa-client-0001' }, 'NAME_INVALID'],
        [{ type: 'player:join', name: '\u0000\u0007\t', clientId: 'qa-client-0001' }, 'NAME_INVALID'],
        [{ type: 'player:join', name: 123, clientId: 'qa-client-0001' }, 'NAME_INVALID'],
      ];
      for (const [payload, code] of badJoins) {
        await expectError(c, () => c.send(payload), code);
      }

      // 合法加入：8 位 clientId 边界；默认 mode='tap'
      let mark = c.mark();
      c.send({ type: 'player:join', name: 'q', clientId: 'A-b_12-9' });
      let rep = await c.waitFor((m) => m.type === 'player:joined' || m.type === 'error', { from: mark, label: 'valid join' });
      assert.equal(rep.type, 'player:joined', JSON.stringify(rep));
      assert.deepEqual(Object.keys(rep).sort(), ['clientId', 'color', 'lane', 'name', 'playerId', 'reconnected', 'round', 'type'].sort(), 'player:joined 字段集合');
      assert.equal(rep.name, 'q');
      assert.equal(rep.clientId, 'A-b_12-9');
      assert.equal(rep.lane, 0);
      assert.equal(rep.color, EXPECTED_CONFIG.laneColors[0]);
      assert.equal(rep.round, 0);
      assert.equal(rep.reconnected, false);
      assert.match(rep.playerId, /^p\d+$/);
      const firstPid = rep.playerId;

      // 已加入连接：角色互斥、不能重复加入、不能发主持人指令
      await expectError(c, () => c.send({ type: 'screen:hello' }), 'BAD_MESSAGE');
      await expectError(c, () => c.send({ type: 'player:join', name: 'second', clientId: 'qa-client-0002' }), 'BAD_MESSAGE');
      await expectError(c, () => c.send({ type: 'host:start' }), 'HOST_ONLY');

      // 大厅阶段的控制包（新 events / 旧 taps+shake 格式）被静默忽略：不回错误、不改变玩家状态
      mark = c.mark();
      c.send({ type: 'player:control', events: 12 });
      c.send({ type: 'player:control', taps: 12, shake: 1 });
      await sleep(160);
      assert.equal(c.messages.slice(mark).filter((m) => m.type === 'error').length, 0, '大厅控制包不应报错');
      let obsState = await snapshot(observer);
      assertStateEnvelope(obsState, 'lobby snapshot');
      assert.equal(obsState.players.length, 1);
      const lp = obsState.players[0];
      assertNoHistory(lp, 'lobby player');
      assert.equal(lp.id, firstPid);
      assert.equal(lp.name, 'q');
      assert.equal(lp.mode, 'tap', '加入后默认 mode 应为 tap');
      assert.equal(lp.connected, true);
      assert.equal(lp.distance, 0);
      assert.equal(lp.speed, 0);
      assert.equal(lp.finished, false);
      assert.equal(lp.finishTimeMs, null);
      assert.equal(lp.rank, 0);
      assert.equal(lp.rate, 0, '大厅阶段 rate 必须为 0');
      assert.equal('tapRate' in lp, false, 'v0.1.2 state 玩家不再有 tapRate 字段');
      assert.equal('shake' in lp, false, 'v0.1.2 state 玩家不再有 shake 字段');
      assert.equal('button' in lp, false, 'state 玩家不再有 button 字段');

      // 主动退出后同一连接可以重新加入；64 位 clientId 边界
      mark = c.mark();
      c.send({ type: 'player:leave' });
      const afterLeave = await c.waitFor((m) => m.type === 'state' && m.state.players.length === 0, {
        from: mark, timeout: 2000, label: 'state after leave',
      });
      assertLobbyState(afterLeave.state, { round: 0, players: 0, label: 'state after leave' });
      mark = c.mark();
      c.send({ type: 'player:join', name: '长标识玩家', clientId: 'z'.repeat(64) });
      rep = await c.waitFor((m) => m.type === 'player:joined' || m.type === 'error', { from: mark, label: '64-char clientId join' });
      assert.equal(rep.type, 'player:joined', JSON.stringify(rep));
      assert.equal(rep.lane, 0);
      assert.equal(rep.name, '长标识玩家');
      assert.equal(rep.round, 0);

      // 连续控制包（250 条突发，v0.1.2 events 与旧字段/超大/负数/非数字混合）：服务端不崩溃、连接不断、控制包不回报错
      const spam = await pool.connect(url);
      const spamJoin = await joinOn(spam, '刷屏者', 'qa-spam-0001');
      for (let i = 0; i < 250; i += 1) {
        if (i % 7 === 0) spam.sendSilent({ type: 'player:control', taps: 3, shake: 0.9 });
        else if (i % 7 === 1) spam.sendSilent({ type: 'player:control', events: 99 });
        else if (i % 7 === 2) spam.sendSilent({ type: 'player:control', events: -5 });
        else if (i % 7 === 3) spam.sendSilent({ type: 'player:control', events: 'abc', shake: 0.5 });
        else spam.sendSilent({ type: 'player:control', events: i % 13 });
      }
      const spMark = spam.mark();
      spam.send({ type: 'ping', t: 'alive-after-spam' });
      const pong = await spam.waitType('pong', { from: spMark, timeout: 3000 });
      assert.equal(pong.t, 'alive-after-spam');
      await sleep(150);
      assert.equal(spam.messages.slice(spMark).filter((m) => m.type === 'error').length, 0, '控制包超速应被静默丢弃而非报错');
      assert.equal(srv.exited, false, '服务端进程不应退出');
      const health = await getJson(port, '/api/health');
      assert.equal(health.status, 200);
      assert.equal(health.json.ok, true);
      assert.equal(health.json.players, 2);
      assert.equal(health.json.connectedPlayers, 2);
      // 服务端仍能处理新连接
      const fresh = await pool.connect(url);
      const freshMark = fresh.mark();
      fresh.send({ type: 'ping', t: 'fresh' });
      const freshPong = await fresh.waitType('pong', { from: freshMark, timeout: 2500 });
      assert.equal(freshPong.t, 'fresh');
      assert.equal(spamJoin.lane, 1);
      // 单连接限流（约 45 条/秒、容量 70）：非控制消息耗尽令牌后返回 RATE_LIMITED；连接保持可用（ping 不受限流）
      const flood = await pool.connect(url);
      for (let i = 0; i < 90; i += 1) flood.sendSilent({ type: 'player:leave' });
      const limited = await flood.waitFor((m) => m.type === 'error' && m.code === 'RATE_LIMITED', { timeout: 2500, label: 'RATE_LIMITED' });
      assert.equal(limited.code, 'RATE_LIMITED');
      assert.ok(typeof limited.message === 'string' && limited.message.length > 0);
      const notJoinedCount = flood.messages.filter((m) => m.type === 'error' && m.code === 'NOT_JOINED').length;
      assert.ok(notJoinedCount >= 60 && notJoinedCount <= 80, `触发限流前应有约 70 个 NOT_JOINED（实际 ${notJoinedCount}）`);
      const floodMark = flood.mark();
      flood.send({ type: 'ping', t: 'after-rate-limit' });
      const floodPong = await flood.waitType('pong', { from: floodMark, timeout: 2000 });
      assert.equal(floodPong.t, 'after-rate-limit');
      const serverLog = String(srv.logs || '');
      assert.ok(!/message handler error|close handler error/.test(serverLog), `服务端日志出现异常: ${serverLog.slice(-400)}`);
    } finally {
      await pool.closeAll();
    }
  });
});

// ===========================================================================
// 3. 大厅：8 人 / 第 9 人 ROOM_FULL / 昵称清洗截断 / 退出补位 / 掉线 / 顶号
// ===========================================================================
suite.test('大厅：8 人加入（v0.1.2 玩家字段、默认 tap）、第 9 人 ROOM_FULL、昵称清洗截断、退出补位、掉线移除、重连顶号', async () => {
  const [port] = await findFreePorts(18934, 1);
  await withServer({ name: 'lobby', port, noHttps: true }, async () => {
    const pool = makePool();
    const url = wsUrl(port);
    try {
      const host = await pool.connect(url);
      host.send({ type: 'screen:hello' });
      const hello = await host.waitState(() => true, { label: 'host hello' });
      assertLobbyState(hello.state, { round: 0, players: 0 });

      const nameCases = [
        { input: '  Alpha\u0000  Beta  ', expected: 'Alpha Beta' },
        { input: '一二三四五六七八九十十一十二十三', expected: '一二三四五六七八九十十一' },
        { input: '😀'.repeat(13) + 'X', expected: '😀'.repeat(12) },
        { input: '  Bob   Smith  ', expected: 'Bob Smith' },
        { input: '\u0085A\u0000B\u001fC\u007f', expected: 'ABC' },
        { input: 'x'.repeat(12), expected: 'x'.repeat(12) },
        { input: 'y'.repeat(13), expected: 'y'.repeat(12) },
        { input: '  周 杰 伦  ', expected: '周 杰 伦' },
      ];
      const joiners = [];
      for (let i = 0; i < nameCases.length; i += 1) {
        const clientId = `qa-lobby-000${i + 1}`;
        const mark = host.mark();
        const j = await joinOk(pool, url, nameCases[i].input, clientId);
        assert.equal(j.reply.name, nameCases[i].expected, `昵称清洗/截断 case #${i}`);
        assert.equal(j.reply.lane, i, `lane #${i}`);
        assert.equal(j.reply.color, EXPECTED_CONFIG.laneColors[i]);
        assert.equal(j.reply.round, 0);
        assert.equal(j.reply.reconnected, false);
        assert.equal(j.reply.clientId, clientId);
        assert.match(j.reply.playerId, /^p\d+$/);
        joiners.push({ ...j, clientId });
        const stMsg = await host.waitState((s) => s.players.length === i + 1, { from: mark, label: `state ${i + 1} players` });
        assertStateEnvelope(stMsg.state, `state(${i + 1} players)`);
        const listed = stMsg.state.players[i];
        assertStatePlayerReset(listed, { mode: 'tap', label: `lobby player #${i}` });
        assert.equal(listed.id, j.reply.playerId);
        assert.equal(listed.name, nameCases[i].expected);
        assert.equal(listed.lane, i);
        assert.equal(listed.color, EXPECTED_CONFIG.laneColors[i]);
      }
      let st = await snapshot(host);
      assertLobbyState(st, { round: 0, players: 8 });
      assert.deepEqual(st.players.map((p) => p.id), joiners.map((j) => j.reply.playerId));
      assert.deepEqual(st.players.map((p) => p.lane), [0, 1, 2, 3, 4, 5, 6, 7]);
      assert.deepEqual(st.players.map((p) => p.name), nameCases.map((c) => c.expected));
      assert.deepEqual(st.players.map((p) => p.color), EXPECTED_CONFIG.laneColors);
      assert.ok(st.players.every((p) => p.mode === 'tap' && p.rate === 0 && p.rateHistory.length === 0 && p.avgRate === 0 && p.peakRate === 0), '新玩家默认 tap、rate 0、历史为空');
      for (const p of st.players) { assert.equal('tapRate' in p, false); assert.equal('shake' in p, false); assert.equal('button' in p, false); }
      assert.equal(new Set(joiners.map((j) => j.reply.playerId)).size, 8, '玩家 id 唯一');

      // 第 9 人：ROOM_FULL（满员检查优先于昵称校验）
      const late = await pool.connect(url);
      await expectError(late, () => late.send({ type: 'player:join', name: '第九人', clientId: 'qa-lobby-0009' }), 'ROOM_FULL');
      await expectError(late, () => late.send({ type: 'player:join', name: '   ', clientId: 'qa-lobby-0010' }), 'ROOM_FULL');
      st = await snapshot(host);
      assert.equal(st.players.length, 8);
      assert.equal(st.players.some((p) => p.name === '第九人'), false);

      // 3 号赛道玩家主动退出 → 立即移除并广播；空出 lane 3
      const p3 = joiners[3];
      let mark = host.mark();
      p3.client.send({ type: 'player:leave' });
      st = (await host.waitState((s) => s.players.length === 7 && !s.players.some((p) => p.id === p3.reply.playerId), { from: mark, label: 'leave -> 7 players' })).state;
      assert.equal(st.phase, 'lobby');
      assert.equal(st.closing, false);
      assert.equal(st.elapsedMs, 0);
      assert.deepEqual(st.players.map((p) => p.lane), [0, 1, 2, 4, 5, 6, 7]);
      // 已退出连接的控制/模式/退出 → NOT_JOINED
      await expectError(p3.client, () => p3.client.send({ type: 'player:control', events: 1 }), 'NOT_JOINED');
      await expectError(p3.client, () => sendMode(p3.client, 'shake'), 'NOT_JOINED');
      await expectError(p3.client, () => p3.client.send({ type: 'player:leave' }), 'NOT_JOINED');

      // 新人补位：占用最小空 lane（3）
      mark = host.mark();
      const lateRep = await joinOn(late, '补位者', 'qa-lobby-0009');
      assert.equal(lateRep.lane, 3);
      assert.equal(lateRep.color, EXPECTED_CONFIG.laneColors[3]);
      st = (await host.waitState((s) => s.players.length === 8, { from: mark, label: 'late joined' })).state;
      assert.equal(byId(st.players, lateRep.playerId).lane, 3);
      assert.equal(byId(st.players, lateRep.playerId).mode, 'tap');

      // 2 号赛道玩家异常断开（terminate）：大厅掉线立即移除并空出 lane 2
      const p2 = joiners[2];
      mark = host.mark();
      await p2.client.terminate();
      st = (await host.waitState((s) => s.players.length === 7 && !s.players.some((p) => p.id === p2.reply.playerId), { from: mark, timeout: 2000, label: 'disconnect removes lobby player' })).state;
      assert.deepEqual(st.players.map((p) => p.lane), [0, 1, 3, 4, 5, 6, 7]);

      // 已退出的 p3 用同一连接+同一 clientId 重新加入：作为新玩家获得最小空 lane（2）
      const p3Mark = p3.client.mark();
      p3.client.send({ type: 'player:join', name: 'Bob Smith', clientId: p3.clientId });
      const p3Rejoin = await p3.client.waitFor((m) => m.type === 'player:joined' || m.type === 'error', { from: p3Mark, label: 'p3 rejoin' });
      assert.equal(p3Rejoin.type, 'player:joined', JSON.stringify(p3Rejoin));
      assert.equal(p3Rejoin.lane, 2);
      assert.equal(p3Rejoin.reconnected, false);
      assert.notEqual(p3Rejoin.playerId, p3.reply.playerId);
      st = (await host.waitState((s) => s.players.length === 8 && s.players.some((p) => p.id === p3Rejoin.playerId), { from: mark, label: 'p3 rejoined state' })).state;
      assert.deepEqual(st.players.map((p) => p.lane), [0, 1, 2, 3, 4, 5, 6, 7]);

      // 顶号：新连接使用已有 clientId（lane 5 玩家）→ 恢复原玩家（含 v0.1.2 字段），旧连接 4001 被替换
      const p5 = joiners[5];
      const takeover = await pool.connect(url);
      mark = host.mark();
      const takeMark = takeover.mark();
      takeover.send({ type: 'player:join', name: '新名字不生效', clientId: p5.clientId });
      const takeRep = await takeover.waitFor((m) => m.type === 'player:joined' || m.type === 'error', { from: takeMark, label: 'takeover join' });
      assert.equal(takeRep.type, 'player:joined', JSON.stringify(takeRep));
      assert.equal(takeRep.reconnected, true);
      assert.equal(takeRep.playerId, p5.reply.playerId);
      assert.equal(takeRep.lane, 5);
      assert.equal(takeRep.name, nameCases[5].expected, '重连保留原昵称');
      const closed = await p5.client.waitClosed(2500);
      assert.equal(closed.code, 4001, '被替换的旧连接应以 4001 关闭');
      st = (await host.waitState((s) => s.players.length === 8 && s.players.find((p) => p.id === p5.reply.playerId)?.connected === true, { from: mark, label: 'state after takeover' })).state;
      await sleep(160);
      st = await snapshot(host);
      assert.equal(st.players.length, 8, '顶号不产生重复玩家');
      const p5now = byId(st.players, p5.reply.playerId);
      assertStatePlayerReset(p5now, { mode: 'tap', label: 'takeover player' });
      assert.equal(st.players.filter((p) => p.name === nameCases[5].expected).length, 1);
      assert.equal(st.players.some((p) => p.name === '新名字不生效'), false, '旧连接关闭不应产生额外玩家或改名');
      // 满员依旧
      const another = await pool.connect(url);
      await expectError(another, () => another.send({ type: 'player:join', name: '又来一个', clientId: 'qa-lobby-0099' }), 'ROOM_FULL');
    } finally {
      await pool.closeAll();
    }
  });
});

// ===========================================================================
// 4. 模式选择（player:mode）：默认 tap / 大厅切换 / 无效 BAD_MESSAGE / 锁定 MODE_LOCKED / 跨轮与 reset 保留
// ===========================================================================
suite.test('模式选择与锁定：默认 tap、大厅切 shake/tap 并广播 state、无效 mode→BAD_MESSAGE、未加入→NOT_JOINED、countdown/racing→MODE_LOCKED、跨轮与 host:reset 保留、顶号保留、重进默认 tap', async () => {
  const [port] = await findFreePorts(18941, 1);
  await withServer({ name: 'mode-select', port, noHttps: true }, async () => {
    const pool = makePool();
    const url = wsUrl(port);
    try {
      const host = await pool.connect(url);
      host.send({ type: 'screen:hello' });
      const hello = await host.waitState(() => true, { label: 'host hello' });
      assertLobbyState(hello.state, { round: 0, players: 0 });
      const a = await joinOk(pool, url, '阿甲', 'qa-mode-0001');
      const b = await joinOk(pool, url, '阿乙', 'qa-mode-0002');
      assert.equal(a.reply.lane, 0);
      assert.equal(b.reply.lane, 1);
      let st = await snapshot(host);
      assertLobbyState(st, { round: 0, players: 2 });
      assert.equal(byId(st.players, a.reply.playerId).mode, 'tap', '加入后默认 tap');
      assert.equal(byId(st.players, b.reply.playerId).mode, 'tap', '加入后默认 tap');
      for (const p of st.players) assertNoHistory(p);

      // 未加入连接发 player:mode → NOT_JOINED
      const stranger = await pool.connect(url);
      await expectError(stranger, () => sendMode(stranger, 'shake'), 'NOT_JOINED');
      await expectError(stranger, () => sendMode(stranger, 'tap'), 'NOT_JOINED');

      // 无效 mode → BAD_MESSAGE（不改变状态、不广播）
      const badModes = ['TAP', 'Shake', 'button', '', 'shake ', null, 123, undefined];
      let mark = host.mark();
      for (const m of badModes) await expectError(a.client, () => sendMode(a.client, m), 'BAD_MESSAGE');
      await sleep(140);
      assert.equal(host.states(mark).length, 0, '无效 mode 不应广播 state');
      st = await snapshot(host);
      assert.equal(byId(st.players, a.reply.playerId).mode, 'tap');
      assert.equal(byId(st.players, b.reply.playerId).mode, 'tap');

      // 大厅内发送与当前相同的 mode（tap）：不报错、不广播、状态不变（无操作）
      const errCountBeforeSame = a.client.messages.filter((m) => m.type === 'error').length;
      mark = host.mark();
      sendMode(a.client, 'tap');
      await sleep(200);
      assert.equal(host.states(mark).length, 0, '相同 mode 请求不应广播 state');
      assert.equal(a.client.messages.filter((m) => m.type === 'error').length, errCountBeforeSame, '相同 mode 请求不应报错');

      // 大厅切 shake → 广播 state（host 与玩家自身均收到），字段结构仍为 v0.1.2
      mark = host.mark();
      const aSelfMark = a.client.mark();
      sendMode(a.client, 'shake');
      const s1 = await host.waitState((s) => byId(s.players, a.reply.playerId)?.mode === 'shake', { from: mark, label: 'A mode -> shake' });
      assert.equal(byId(s1.state.players, b.reply.playerId).mode, 'tap', '只应改变发起切换的玩家');
      for (const p of s1.state.players) { assertNoHistory(p); assert.equal(p.rate, 0); assert.equal(p.distance, 0); }
      const s1self = await a.client.waitState((s) => byId(s.players, a.reply.playerId)?.mode === 'shake', { from: aSelfMark, label: 'A receives own mode state' });
      assert.equal(byId(s1self.state.players, a.reply.playerId).mode, 'shake');
      // 再切回 tap
      mark = host.mark();
      sendMode(a.client, 'tap');
      const s2 = await host.waitState((s) => byId(s.players, a.reply.playerId)?.mode === 'tap', { from: mark, label: 'A mode -> tap' });
      assert.equal(byId(s2.state.players, b.reply.playerId).mode, 'tap');
      // B 切到 shake，保持到锁定测试
      mark = host.mark();
      sendMode(b.client, 'shake');
      const s2b = await host.waitState((s) => byId(s.players, b.reply.playerId)?.mode === 'shake', { from: mark, label: 'B mode -> shake' });
      assert.equal(byId(s2b.state.players, a.reply.playerId).mode, 'tap');

      // 进入 countdown → mode 锁定，切换返回 MODE_LOCKED，mode 保持不变
      mark = host.mark();
      host.send({ type: 'host:start' });
      const cd1 = await host.waitState((s) => s.phase === 'countdown' && s.round === 1, { from: mark, label: 'countdown r1' });
      assert.equal(byId(cd1.state.players, a.reply.playerId).mode, 'tap');
      assert.equal(byId(cd1.state.players, b.reply.playerId).mode, 'shake');
      await expectError(a.client, () => sendMode(a.client, 'shake'), 'MODE_LOCKED');
      await expectError(b.client, () => sendMode(b.client, 'tap'), 'MODE_LOCKED');
      st = await snapshot(host);
      assert.equal(byId(st.players, a.reply.playerId).mode, 'tap', 'MODE_LOCKED 后 mode 不变');
      assert.equal(byId(st.players, b.reply.playerId).mode, 'shake', 'MODE_LOCKED 后 mode 不变');
      // host:reset 回大厅：mode 保留（reset 不清 mode）
      mark = host.mark();
      host.send({ type: 'host:reset' });
      const back1 = await host.waitState((s) => s.phase === 'lobby', { from: mark, label: 'reset after countdown' });
      assertLobbyState(back1.state, { round: 1, players: 2 });
      assert.equal(byId(back1.state.players, a.reply.playerId).mode, 'tap', 'host:reset 后 mode 保留（A=tap）');
      assert.equal(byId(back1.state.players, b.reply.playerId).mode, 'shake', 'host:reset 后 mode 保留（B=shake）');
      for (const p of back1.state.players) assertNoHistory(p);
      // 下一轮：countdown round 2 仍保留上一轮选择的 mode
      mark = host.mark();
      host.send({ type: 'host:start' });
      const cd2 = await host.waitState((s) => s.phase === 'countdown' && s.round === 2, { from: mark, label: 'countdown r2' });
      assert.equal(byId(cd2.state.players, a.reply.playerId).mode, 'tap', '下一轮保留 tap');
      assert.equal(byId(cd2.state.players, b.reply.playerId).mode, 'shake', '下一轮保留 shake');
      await expectError(b.client, () => sendMode(b.client, 'tap'), 'MODE_LOCKED');
      mark = host.mark();
      host.send({ type: 'host:reset' });
      const back2 = await host.waitState((s) => s.phase === 'lobby' && s.players.length === 2, { from: mark, label: 'reset r2' });
      assert.equal(byId(back2.state.players, b.reply.playerId).mode, 'shake');

      // 回到大厅后可再次切换；切回 tap 再切 shake 以便验证顶号保留
      mark = host.mark();
      sendMode(b.client, 'tap');
      const s3 = await host.waitState((s) => byId(s.players, b.reply.playerId)?.mode === 'tap', { from: mark, label: 'B mode back to tap' });
      assert.equal(byId(s3.state.players, b.reply.playerId).mode, 'tap');
      mark = host.mark();
      sendMode(b.client, 'shake');
      await host.waitState((s) => byId(s.players, b.reply.playerId)?.mode === 'shake', { from: mark, label: 'B mode -> shake again' });

      // 顶号（同 clientId 新连接）：恢复原玩家且 mode 保留为 shake；旧连接 4001
      const takeover = await pool.connect(url);
      mark = host.mark();
      const tmark = takeover.mark();
      takeover.send({ type: 'player:join', name: '新名字不生效', clientId: 'qa-mode-0002' });
      const trep = await takeover.waitFor((m) => m.type === 'player:joined' || m.type === 'error', { from: tmark, label: 'takeover B' });
      assert.equal(trep.type, 'player:joined', JSON.stringify(trep));
      assert.equal(trep.reconnected, true);
      assert.equal(trep.playerId, b.reply.playerId);
      assert.equal(trep.name, '阿乙');
      const closed = await b.client.waitClosed(2500);
      assert.equal(closed.code, 4001);
      const s4 = await host.waitState((s) => byId(s.players, b.reply.playerId)?.connected === true && byId(s.players, b.reply.playerId)?.mode === 'shake', { from: mark, label: 'B takeover keeps shake' });
      assert.equal(byId(s4.state.players, b.reply.playerId).mode, 'shake', '顶号/重连后 mode 保留');

      // 主动退出后再以同 clientId 重新加入（大厅）：作为新玩家，mode 回到默认 tap
      mark = host.mark();
      takeover.send({ type: 'player:leave' });
      await host.waitState((s) => s.phase === 'lobby' && s.players.length === 1, { from: mark, label: 'B leaves' });
      const brejoin = await joinOn(takeover, '阿乙', 'qa-mode-0002');
      assert.equal(brejoin.reconnected, false);
      assert.equal(brejoin.lane, 1);
      st = await snapshot(host);
      assert.equal(byId(st.players, brejoin.playerId).mode, 'tap', '退出后重新加入的新玩家应默认 tap');
      assert.equal(byId(st.players, a.reply.playerId).mode, 'tap');

      // countdown 阶段：控制包被忽略、tick 字段（elapsedMs=0、rank=0、rate=0）、重复 start → CANNOT_START；racing 阶段同样锁定 MODE_LOCKED
      mark = host.mark();
      host.send({ type: 'host:start' });
      const cd3 = await host.waitState((s) => s.phase === 'countdown' && s.round === 3, { from: mark, timeout: 1500, label: 'countdown r3' });
      assert.equal(Number.isInteger(cd3.state.phaseEndsAt), true, `countdown phaseEndsAt 应为整数: ${cd3.state.phaseEndsAt}`);
      assert.ok(cd3.state.phaseEndsAt > cd3.serverTime - 5 && cd3.state.phaseEndsAt <= cd3.serverTime + 3100, `countdown phaseEndsAt 应≈now+3000: ${cd3.state.phaseEndsAt - cd3.serverTime}ms`);
      assert.equal(cd3.state.elapsedMs, 0); assert.equal(cd3.state.closing, false); assert.equal(cd3.state.players.length, 2);
      assert.deepEqual(cd3.state.players.map((p) => p.rank), [0, 0], 'countdown state rank 应为 0');
      assert.deepEqual(cd3.state.players.map((p) => p.mode), ['tap', 'tap'], 'countdown 中 mode 已锁定');
      for (const p of cd3.state.players) { assertNoHistory(p, 'countdown player'); assert.equal(p.rate, 0); assert.equal(p.distance, 0); assert.equal(p.speed, 0); assert.equal(p.finished, false); assert.equal(p.finishTimeMs, null); }
      await expectError(host, () => host.send({ type: 'host:start' }), 'CANNOT_START', { timeout: 1500 });
      await expectError(a.client, () => sendMode(a.client, 'shake'), 'MODE_LOCKED');
      await expectError(takeover, () => sendMode(takeover, 'shake'), 'MODE_LOCKED');
      // 倒计时期间新玩家不可加入 → ROOM_LOCKED；大屏玩家连接仍可重连（不适用此处）
      await expectError(stranger, () => stranger.send({ type: 'player:join', name: '倒计时迟到者', clientId: 'qa-mode-0099' }), 'ROOM_LOCKED');
      // 倒计时期间的控制包被忽略：racing 起点 rate/distance 仍为 0（beginRacing 会清空事件队列）
      a.client.send({ type: 'player:control', events: 12 });
      takeover.send({ type: 'player:control', events: 12 });
      const racing = await host.waitState((s) => s.phase === 'racing', { from: mark, timeout: 5000, label: 'racing for mode lock' });
      const racingIdx4 = host.messages.indexOf(racing);
      const cd3Ticks = host.ticks(mark, racingIdx4);
      assert.ok(cd3Ticks.length >= 20, `countdown 期间应有 tick: ${cd3Ticks.length}`);
      assert.ok(cd3Ticks.every((t) => t.phase === 'countdown' && t.elapsedMs === 0 && t.closing === false && Number.isInteger(t.phaseEndsAt)), 'countdown tick：phase=countdown、elapsedMs=0、closing=false、phaseEndsAt 整数');
      assert.ok(cd3Ticks.every((t) => t.players.every((p) => p.rank === 0 && p.rate === 0 && p.finished === false && p.finishTimeMs === null && p.distance === 0 && p.speed === 0 && p.mode === 'tap')), 'countdown tick：rank=0、rate=0、未开跑且 mode 已锁定');
      for (const t of cd3Ticks) { assertTickEnvelope(t, 'countdown tick'); for (const p of t.players) assertTickPlayerShape(p, 'countdown tick player'); }
      assert.ok(racing.state.players.every((p) => p.rate === 0 && p.distance === 0), 'racing 起始 state：rate/distance 应为 0');
      await sleep(300);
      const earlyTick = host.latestTick();
      assert.equal(earlyTick.phase, 'racing');
      assert.equal(tickPlayer(earlyTick, a.reply.playerId).rate, 0, '倒计时期间的控制包不应生效（racing 早期 rate=0）');
      assert.equal(tickPlayer(earlyTick, brejoin.playerId).rate, 0, '倒计时期间的控制包不应生效（racing 早期 rate=0）');
      assert.equal(byId(racing.state.players, a.reply.playerId).mode, 'tap');
      assert.equal(byId(racing.state.players, brejoin.playerId).mode, 'tap');
      await expectError(host, () => host.send({ type: 'host:start' }), 'CANNOT_START');
      await expectError(a.client, () => sendMode(a.client, 'shake'), 'MODE_LOCKED');
      await expectError(takeover, () => sendMode(takeover, 'shake'), 'MODE_LOCKED');
      await expectError(stranger, () => stranger.send({ type: 'player:join', name: '比赛中迟到者', clientId: 'qa-mode-0099' }), 'ROOM_LOCKED');
      st = await snapshot(host);
      assert.equal(st.phase, 'racing');
      assert.equal(byId(st.players, a.reply.playerId).mode, 'tap', 'racing 阶段 MODE_LOCKED 后 mode 不变');
      assert.equal(byId(st.players, brejoin.playerId).mode, 'tap');
      mark = host.mark();
      host.send({ type: 'host:reset' });
      const back3 = await host.waitState((s) => s.phase === 'lobby' && s.round === 3, { from: mark, label: 'final reset' });
      assertLobbyState(back3.state, { round: 3, players: 2 });

      // 倒计时阶段全员主动退出 → 自动回大厅（round 保留）；空房间 host:start → CANNOT_START
      mark = host.mark();
      host.send({ type: 'host:start' });
      const cd4 = await host.waitState((s) => s.phase === 'countdown' && s.round === 4, { from: mark, timeout: 1500, label: 'countdown r4' });
      assert.equal(cd4.state.players.length, 2);
      assert.deepEqual(cd4.state.players.map((p) => p.mode), ['tap', 'tap']);
      a.client.send({ type: 'player:leave' });
      await host.waitState((s) => s.phase === 'countdown' && s.players.length === 1, { from: mark, timeout: 1500, label: 'countdown after A leaves' });
      const lvMark = host.mark();
      takeover.send({ type: 'player:leave' });
      const emptyLobby = await host.waitState((s) => s.phase === 'lobby' && s.players.length === 0 && s.round === 4, { from: lvMark, timeout: 1500, label: 'countdown nobody left -> lobby' });
      assertLobbyState(emptyLobby.state, { round: 4, players: 0, label: 'empty countdown lobby' });
      await expectError(host, () => host.send({ type: 'host:start' }), 'CANNOT_START');
    } finally {
      await pool.closeAll();
    }
  });
});

// ===========================================================================
// 5. 速度模型（真实 20Hz events）：tap 8/s≈1.0、tap 4/s≈0.5、shake 6/s≈1.0、shake 3/s≈0.5；旧字段不计入；停点窗口滑出/断流/恢复
// ===========================================================================
suite.test('速度模型：tap 8/s≈1.0、tap 4/s≈0.5、shake 6/s≈1.0、shake 3/s≈0.5（配速归一化对比）、旧 taps/shake 字段与空包→0、超限包钳制；停点窗口滑出/断流 350ms/恢复', async () => {
  const [port] = await findFreePorts(18948, 1);
  await withServer({ name: 'speed-model', port, noHttps: true }, async () => {
    const pool = makePool();
    const url = wsUrl(port);
    const drivers = [];
    try {
      const host = await pool.connect(url);
      host.send({ type: 'screen:hello' });
      await host.waitState(() => true, { label: 'host hello' });
      const defs = [
        { key: 'tap8', name: '八连点', mode: 'tap', clientId: 'qa-speed-0001', drv: { rate: 8, mode: 'events' } },
        { key: 'tap4', name: '四连点', mode: 'tap', clientId: 'qa-speed-0002', drv: { rate: 4, mode: 'events' } },
        { key: 'shake6', name: '六次摇', mode: 'shake', clientId: 'qa-speed-0003', drv: { rate: 6, mode: 'events' } },
        { key: 'shake3', name: '三次摇', mode: 'shake', clientId: 'qa-speed-0004', drv: { rate: 3, mode: 'events' } },
        { key: 'oldTaps', name: '旧字段A', mode: 'tap', clientId: 'qa-speed-0005', drv: { rate: 8, mode: 'legacyTaps' } },
        { key: 'oldShake', name: '旧字段B', mode: 'tap', clientId: 'qa-speed-0006', drv: { rate: 0, mode: 'legacyShake' } },
        { key: 'idle', name: '空包', mode: 'tap', clientId: 'qa-speed-0007', drv: { rate: 0, mode: 'empty' } },
        { key: 'over', name: '超限包', mode: 'tap', clientId: 'qa-speed-0008', drv: { rate: 0, mode: 'over' } },
      ];
      const P = {};
      for (const d of defs) {
        const j = await joinOk(pool, url, d.name, d.clientId);
        P[d.key] = { ...d, client: j.client, id: j.reply.playerId, lane: j.reply.lane };
      }
      // 大厅内把 shake6 / shake3 切换到 shake 模式
      for (const key of ['shake6', 'shake3']) {
        const mark = host.mark();
        sendMode(P[key].client, 'shake');
        await host.waitState((s) => byId(s.players, P[key].id)?.mode === 'shake', { from: mark, label: `${key} mode -> shake` });
      }
      const js = await snapshot(host);
      assertLobbyState(js, { round: 0, players: 8 });
      assert.deepEqual(js.players.map((p) => p.lane), [0, 1, 2, 3, 4, 5, 6, 7]);
      assert.deepEqual(defs.map((d) => byId(js.players, P[d.key].id).mode), ['tap', 'tap', 'shake', 'shake', 'tap', 'tap', 'tap', 'tap']);
      for (const p of js.players) assertStatePlayerReset(p, { label: 'pre-race player' });
      const startMark = host.mark();
      host.send({ type: 'host:start' });
      const cd = await host.waitState((s) => s.phase === 'countdown', { from: startMark, label: 'countdown' });
      assert.equal(cd.state.closing, false);
      const racing = await host.waitState((s) => s.phase === 'racing', { from: startMark, timeout: 5000, label: 'racing' });
      const racingIdx = host.messages.indexOf(racing);
      const startAt = Date.now();
      for (const key of Object.keys(P)) {
        P[key].driver = eventDriver(P[key].client, P[key].drv);
        drivers.push(P[key].driver);
        P[key].driver.start();
      }
      // 采样窗口 [startAt+2.3s, startAt+4.6s]
      while (Date.now() < startAt + 4650) await sleep(50);
      const tA = startAt + 2300;
      const tB = startAt + 4600;
      const sTicks = host.ticks(racingIdx + 1).filter((t) => t._recvAt >= tA && t._recvAt <= tB);
      assert.ok(sTicks.length >= 30, `采样 tick 数不足: ${sTicks.length}`);
      assertTickEnvelope(sTicks[0], 'speed sample tick');
      assertTickEnvelope(sTicks[sTicks.length - 1], 'speed sample tick(last)');
      for (const t of sTicks) {
        assert.equal(t.phase, 'racing');
        assert.equal(t.closing, false);
        for (const p of t.players) assertTickPlayerShape(p, 'speed sample player');
      }
      const rowsOf = (id) => sTicks.map((t) => tickPlayer(t, id));
      const fullRates = { tap: 8, shake: 6 };

      // (a) tap 模式 8 次/秒 → ≈1.0
      const a = rowsOf(P.tap8.id);
      const aSp = stats(a.map((r) => r.speed));
      const aRate = stats(a.map((r) => r.rate));
      assert.ok(a.every((r) => r.mode === 'tap'), 'tap8 mode 应为 tap');
      assert.ok(aSp.mean >= 0.94 && aSp.mean <= 1.0005, `tap 8 次/秒 平均速度应≈1.0: mean=${aSp.mean.toFixed(4)} min=${aSp.min} max=${aSp.max}`);
      assert.ok(aSp.max <= 1.0005 && aSp.min >= 0.8, `tap 8 次/秒 速度范围: ${aSp.min}..${aSp.max}`);
      assert.ok(aRate.mean >= 7.2 && aRate.mean <= 8.0005, `tap 8 次/秒 rate 均值应≈8: ${aRate.mean.toFixed(3)}`);
      assert.ok(a.every((r) => r.rate <= fullRates.tap), 'tap 模式 rate 不得超过 modeFullRates.tap=8');

      // (b) tap 模式 4 次/秒 → ≈0.5
      const b = rowsOf(P.tap4.id);
      const bSp = stats(b.map((r) => r.speed));
      const bRate = stats(b.map((r) => r.rate));
      // 750ms 滑动窗口的正常量化：4 次/秒在窗口内可能瞬时含 4 个事件（raw=4/0.75=5.33 → 归一化 0.667），
      // 随后回落到 3 个事件（0.5）；因此只对均值做严格判断，瞬时上限放宽到 0.72，不把量化尖峰当 bug。
      assert.ok(Math.abs(bSp.mean - 0.5) <= 0.06, `tap 4 次/秒 平均速度应≈0.5: mean=${bSp.mean.toFixed(4)} min=${bSp.min} max=${bSp.max}`);
      assert.ok(bSp.max <= 0.72, `tap 4 次/秒 速度瞬时上限（窗口 4 事件=0.667 量化尖峰）: max=${bSp.max}`);
      assert.ok(Math.abs(bRate.mean - 4) <= 0.5, `tap 4 次/秒 rate 均值应≈4: ${bRate.mean.toFixed(3)}`);
      assert.ok(b.every((r) => r.mode === 'tap' && r.rate <= fullRates.tap));

      // (c) shake 模式 6 次/秒 → ≈1.0（rate 封顶 6）
      const c = rowsOf(P.shake6.id);
      const cSp = stats(c.map((r) => r.speed));
      const cRate = stats(c.map((r) => r.rate));
      assert.ok(c.every((r) => r.mode === 'shake'), 'shake6 mode 应为 shake');
      assert.ok(cSp.mean >= 0.87 && cSp.mean <= 1.0005, `shake 6 次/秒 平均速度应≈1.0（允许窗口量化）: mean=${cSp.mean.toFixed(4)} min=${cSp.min} max=${cSp.max}`);
      assert.ok(cSp.max <= 1.0005 && cSp.min >= 0.75, `shake 6 次/秒 速度范围: ${cSp.min}..${cSp.max}`);
      assert.ok(cRate.mean >= 5.1 && cRate.mean <= 6.0005, `shake 6 次/秒 rate 均值应≈6: ${cRate.mean.toFixed(3)}`);
      assert.ok(c.every((r) => r.rate <= fullRates.shake), 'shake 模式 rate 不得超过 modeFullRates.shake=6');

      // (d) shake 模式 3 次/秒 → ≈0.5（配速归一化：rawRate/fullRate(shaking=6)）
      const d = rowsOf(P.shake3.id);
      const dSp = stats(d.map((r) => r.speed));
      const dRate = stats(d.map((r) => r.rate));
      assert.ok(d.every((r) => r.mode === 'shake'), 'shake3 mode 应为 shake');
      assert.ok(Math.abs(dSp.mean - 0.5) <= 0.06, `shake 3 次/秒 平均速度应≈0.5: mean=${dSp.mean.toFixed(4)} min=${dSp.min} max=${dSp.max}`);
      assert.ok(dSp.max <= 0.76, `shake 3 次/秒 速度瞬时上限（窗口 3 事件/0.75=4 → 4/6=0.667 量化尖峰）: max=${dSp.max}`);
      assert.ok(Math.abs(dRate.mean - 3) <= 0.5, `shake 3 次/秒 rate 均值应≈3: ${dRate.mean.toFixed(3)}`);
      assert.ok(d.every((r) => r.rate <= fullRates.shake));

      // (e) 同局对比：tap 4/s 与 shake 3/s 的归一化节奏、速度、距离基本一致，且都远小于满速
      const lastSample = sTicks[sTicks.length - 1];
      const rTap8 = tickPlayer(lastSample, P.tap8.id);
      const rTap4 = tickPlayer(lastSample, P.tap4.id);
      const rShake6 = tickPlayer(lastSample, P.shake6.id);
      const rShake3 = tickPlayer(lastSample, P.shake3.id);
      const rOver = tickPlayer(lastSample, P.over.id);
      assert.ok(Math.abs(bSp.mean - dSp.mean) <= 0.06, `tap 4/s 与 shake 3/s 平均速度应基本一致: ${bSp.mean.toFixed(4)} vs ${dSp.mean.toFixed(4)}`);
      assert.ok(Math.abs(bRate.mean / 8 - dRate.mean / 6) <= 0.055, `tap 4/s 与 shake 3/s 的 rate/fullRate 均值应基本一致（不依赖瞬时峰值）: ${(bRate.mean / 8).toFixed(3)} vs ${(dRate.mean / 6).toFixed(3)}`);
      assert.ok(Math.abs(rTap4.distance - rShake3.distance) <= Math.max(2.5, 0.12 * Math.max(rTap4.distance, rShake3.distance)), `tap 4/s 与 shake 3/s 距离应接近: ${rTap4.distance} vs ${rShake3.distance}`);
      assert.ok(rTap4.distance > 10 && rShake3.distance > 10, `半速玩家应有明显位移: ${rTap4.distance} / ${rShake3.distance}`);
      assert.ok(rTap4.distance < rTap8.distance * 0.65 && rShake3.distance < rTap8.distance * 0.65, `半速距离应远小于满速: tap4=${rTap4.distance} shake3=${rShake3.distance} tap8=${rTap8.distance}`);
      assert.ok(Math.abs(rShake6.distance - rTap8.distance) <= 0.2 * rTap8.distance, `shake 6/s 与 tap 8/s 距离应同档（≈满速）: ${rShake6.distance} vs ${rTap8.distance}`);
      assert.ok(rTap8.distance > 25 && rShake6.distance > 22, `满速玩家 4.6 秒应跑出 22m+: ${rTap8.distance} / ${rShake6.distance}`);

      // (f) 旧字段（只发 taps 或只发 shake）不算有效事件 → speed/rate/distance 恒 0；空包同理
      for (const key of ['oldTaps', 'oldShake', 'idle']) {
        const rows = rowsOf(P[key].id);
        assert.ok(rows.every((r) => r.speed === 0 && r.rate === 0 && r.distance === 0 && r.mode === 'tap' && r.finished === false && r.finishTimeMs === null), `${P[key].name} 不应产生速度/位移/频率: ${JSON.stringify(rows[rows.length - 1])}`);
      }
      // (g) 超限包（events=99/包）：被钳制/封顶，不崩溃，rate 不超过满速，效果同满速
      const o = rowsOf(P.over.id);
      const oSp = stats(o.map((r) => r.speed));
      const oRate = stats(o.map((r) => r.rate));
      assert.ok(o.every((r) => r.rate <= fullRates.tap && r.rate >= 0), '超限包 rate 必须被钳制在 0..8');
      assert.ok(oSp.mean >= 0.94 && oRate.mean >= 7.2, `超限包应等价于满速（钳制后不超过满速）: speed mean=${oSp.mean.toFixed(3)} rate mean=${oRate.mean.toFixed(3)}`);
      assert.equal(o.every((r) => r.mode === 'tap'), true);

      // 采样期无人冲线；实时名次：tap8/over 前二、shake6 第 3、tap4/shake3 第 4/5、零位移三位第 6/7/8
      for (const key of Object.keys(P)) {
        const r = tickPlayer(lastSample, P[key].id);
        assert.equal(r.finished, false, `${key} 采样期不应冲线`);
        assert.equal(r.finishTimeMs, null, `${key} finishTimeMs 应为 null`);
      }
      assert.deepEqual([rTap8.rank, rOver.rank].sort((x, y) => x - y), [1, 2], 'tap8 与超限包应排前二');
      assert.equal(rShake6.rank, 3, 'shake6 应排第 3');
      assert.deepEqual([rTap4.rank, rShake3.rank].sort((x, y) => x - y), [4, 5], 'tap4 与 shake3 应排第 4/5');
      assert.deepEqual(['idle', 'oldTaps', 'oldShake'].map((k) => tickPlayer(lastSample, P[k].id).rank).sort((x, y) => x - y), [6, 7, 8], '零位移玩家按 lane 排第 6/7/8');
      assert.ok(rTap8.rank === 1 || rOver.rank === 1);

      // racing 阶段切换 mode → MODE_LOCKED（玩家模式不可中途更改）
      await expectError(P.tap4.client, () => sendMode(P.tap4.client, 'shake'), 'MODE_LOCKED');
      const lockState = await snapshot(host);
      assert.equal(byId(lockState.players, P.tap4.id).mode, 'tap', 'MODE_LOCKED 后 tap4 仍为 tap');
      assert.ok(lockState.players.every((p) => p.rateHistory.length === 0 && p.avgRate === 0 && p.peakRate === 0), 'racing state 中 rateHistory/avg/peak 仍应为空/0');

      // ---------- 阶段 2：停点（空包）/ 完全停发（350ms 断流） ----------
      const stopAt = Date.now();
      P.tap8.driver.setMode('empty'); // 停止产生事件但继续 20Hz 空包：只能靠 750ms 窗口滑出归零
      P.tap4.driver.stop(); // 完全停发：350ms 输入断流清空队列
      P.shake6.driver.stop(); // 完全停发：shake 模式同样 350ms 断流
      P.oldTaps.driver.stop();
      P.oldShake.driver.stop();
      P.over.driver.stop();
      const stopMark = host.mark();
      await sleep(1700);
      const after = host.messages.slice(stopMark).filter((m) => m.type === 'tick' && m.phase === 'racing');
      assert.ok(after.length >= 25, `停点后应仍有 racing tick: ${after.length}`);
      const rowsAge = (id) => after.map((t) => ({ age: t._recvAt - stopAt, ...tickPlayer(t, id) }));

      // tap8：不是断流（空包持续到达）；停点后 750ms 窗口滑出 → rate 归零、速度回落
      const aRows2 = rowsAge(P.tap8.id);
      assert.ok(aRows2.filter((r) => r.age >= 120 && r.age < 300).some((r) => r.rate > 0), 'tap8 停点后 750ms 窗口内 rate 仍应 >0（不是靠 350ms 断流清零）');
      assert.ok(aRows2.filter((r) => r.age < 300).every((r) => r.speed > 0.6), 'tap8 停点后 300ms 内速度不应骤降');
      const aZeroRate = aRows2.find((r) => r.age >= 300 && r.rate === 0);
      assert.ok(aZeroRate, 'tap8 停点后 rate 应随 750ms 窗口滑出归零');
      assert.ok(aZeroRate.age >= 540 && aZeroRate.age <= 1300, `tap8 rate 归零时刻应约在停点后 750ms 附近: ${aZeroRate.age}ms`);
      const aEnd = aRows2[aRows2.length - 1];
      assert.ok(aEnd.age >= 1500, `停点后采样应覆盖 ≥1.5s（实际 ${aEnd.age}ms）`);
      assert.equal(aEnd.rate, 0, 'tap8 停点 1.5s 后 rate=0');
      assert.ok(aEnd.speed <= 0.05, `tap8 停点 1.5s 后速度应衰减到 ~0: ${aEnd.speed}`);
      const aFall = aRows2.find((r) => r.age >= 300 && r.speed <= aSp.mean * 0.4);
      assert.ok(aFall && aFall.age <= 1500, `tap8 停点后窗口滑出、速度明显衰减应在 1.5s 内完成: ${aFall ? aFall.age + 'ms' : '未出现'}`);

      // tap4：完全停发 → 350ms 断流清空队列 → rate=0、速度衰减
      const bRows2 = rowsAge(P.tap4.id);
      assert.ok(bRows2.filter((r) => r.age < 280).some((r) => r.speed > 0.25), 'tap4 停发后 350ms 内速度仍应保持');
      const bStale = bRows2.find((r) => r.age >= 200 && r.rate === 0);
      assert.ok(bStale, 'tap4 停发后应出现 rate=0 的 tick');
      assert.ok(bStale.age >= 290 && bStale.age <= 850, `tap4 断流清理时刻应约 350ms: ${bStale.age}ms`);
      const bEnd = bRows2[bRows2.length - 1];
      assert.ok(bEnd.age >= 1500 && bEnd.speed <= 0.05 && bEnd.rate === 0, `tap4 断流 1.5s 后速度应≈0: speed=${bEnd.speed} rate=${bEnd.rate}`);

      // shake6：完全停发 → 350ms 断流 → rate=0、速度衰减
      const cRows2 = rowsAge(P.shake6.id);
      assert.ok(cRows2.filter((r) => r.age < 280).some((r) => r.speed > 0.25), 'shake6 停发后 350ms 内速度仍应保持');
      const cStale = cRows2.find((r) => r.age >= 200 && r.rate === 0);
      assert.ok(cStale, 'shake6 停发后应出现 rate=0 的 tick');
      assert.ok(cStale.age >= 290 && cStale.age <= 850, `shake6 断流清理时刻应约 350ms: ${cStale.age}ms`);
      const cEnd = cRows2[cRows2.length - 1];
      assert.ok(cEnd.age >= 1500 && cEnd.speed <= 0.05 && cEnd.rate === 0, `shake6 断流 1.5s 后速度应≈0: speed=${cEnd.speed} rate=${cEnd.rate}`);

      // 其余玩家保持 0；停点后仍无人冲线
      for (const key of ['oldTaps', 'oldShake', 'idle']) {
        assert.ok(rowsAge(P[key].id).every((r) => r.speed === 0 && r.rate === 0 && r.distance === 0), `${P[key].name} 应保持 0`);
      }
      assert.ok(after.every((t) => t.players.every((p) => p.finished === false && p.finishTimeMs === null)), '速度模型用例中不应有人冲线');

      // 重新发事件可恢复（断流不是永久失效）：tap4 重新以 8 次/秒发事件 0.9 秒后速度 >0.5、rate >4
      const bMark = host.mark();
      P.tap4.driver = eventDriver(P.tap4.client, { rate: 8, mode: 'events' });
      drivers.push(P.tap4.driver);
      P.tap4.driver.start();
      await sleep(900);
      const resumed = host.messages.slice(bMark).filter((m) => m.type === 'tick').map((t) => tickPlayer(t, P.tap4.id)).filter(Boolean);
      assert.ok(resumed.length >= 10, `恢复后应收到 tick: ${resumed.length}`);
      assert.ok(Math.max(...resumed.map((r) => r.speed)) > 0.5, `重新发事件后应恢复加速: max speed=${Math.max(...resumed.map((r) => r.speed))}`);
      assert.ok(Math.max(...resumed.map((r) => r.rate)) > 4, `重新发事件后 rate 应恢复: max rate=${Math.max(...resumed.map((r) => r.rate))}`);

      // 收尾：host:reset → 大厅，mode 保留、数据重置
      const resetMark = host.mark();
      host.send({ type: 'host:reset' });
      const back = await host.waitState((s) => s.phase === 'lobby', { from: resetMark, timeout: 1500, label: 'reset after speed test' });
      assertLobbyState(back.state, { round: 1, players: 8, label: 'reset after speed test' });
      assert.equal(byId(back.state.players, P.shake6.id).mode, 'shake', 'reset 后 shake6 模式保留');
      assert.equal(byId(back.state.players, P.shake3.id).mode, 'shake', 'reset 后 shake3 模式保留');
      assert.equal(byId(back.state.players, P.tap8.id).mode, 'tap');
      for (const p of back.state.players) assertStatePlayerReset(p, { label: 'reset speed player' });
    } finally {
      for (const d of drivers) d.stop();
      await pool.closeAll();
    }
  });
}, { timeoutMs: 45000 });

// ===========================================================================
// 6. 混合结算 + 频率走势（真实一局，tap/shake 混合）：closing 收尾窗口、rateHistory/avgRate/peakRate、重连保留、自动回大厅
// ===========================================================================
suite.test('混合结算 + 频率走势（真实一局）：tap/shake 混合、首名冲线→closing 收尾窗口→shake 玩家收尾期冲线→窗口到期；rateHistory/avgRate/peakRate 深校验、非 finished 阶段历史为空、比赛中/已冲线重连保留 mode 与历史；自动回大厅', async () => {
  const [port] = await findFreePorts(18955, 1);
  await withServer({ name: 'mixed-race', port, noHttps: true }, async () => {
    const pool = makePool();
    const url = wsUrl(port);
    const drivers = [];
    try {
      const host = await pool.connect(url);
      host.send({ type: 'screen:hello' });
      await host.waitState(() => true, { label: 'host hello' });
      // A：tap 模式 10 次/秒（tap 满速 8，饱和 → 约 23.8s 冲线，触发 closing）
      // B：shake 模式 6 次/秒（shake 满速 6，窗口量化下平均 target≈0.94 → 约 25s 在收尾窗口内冲线）
      // C：tap 模式 2 次/秒（约 0.25 速度，未完赛）
      // D：shake 模式 1.5 次/秒（1.5/6=0.25 → 与 C 配速一致，未完赛；比赛中掉线重连）
      // E：tap 模式空包 0 事件（0 米，未完赛；全 0 历史/统计）
      const defs = [
        { key: 'A', name: '连点阿快', mode: 'tap', clientId: 'qa-mixed-A-001', drv: { rate: 10, mode: 'events' } },
        { key: 'B', name: '摇摇阿稳', mode: 'shake', clientId: 'qa-mixed-B-001', drv: { rate: 6, mode: 'events' } },
        { key: 'C', name: '慢点阿慢', mode: 'tap', clientId: 'qa-mixed-C-001', drv: { rate: 2, mode: 'events' } },
        { key: 'D', name: '慢摇阿慢', mode: 'shake', clientId: 'qa-mixed-D-001', drv: { rate: 1.5, mode: 'events' } },
        { key: 'E', name: '原地阿呆', mode: 'tap', clientId: 'qa-mixed-E-001', drv: { rate: 0, mode: 'empty' } },
      ];
      const P = {};
      for (const d of defs) {
        const j = await joinOk(pool, url, d.name, d.clientId);
        P[d.key] = { ...d, client: j.client, id: j.reply.playerId, lane: j.reply.lane };
      }
      for (const key of ['B', 'D']) {
        const mark = host.mark();
        sendMode(P[key].client, 'shake');
        await host.waitState((s) => byId(s.players, P[key].id)?.mode === 'shake', { from: mark, label: `${key} mode -> shake` });
      }
      const joined = await snapshot(host);
      assertLobbyState(joined, { round: 0, players: 5 });
      assert.deepEqual(joined.players.map((p) => p.id), defs.map((d) => P[d.key].id));
      assert.deepEqual(joined.players.map((p) => p.mode), ['tap', 'shake', 'tap', 'shake', 'tap']);
      const startMark = host.mark();
      host.send({ type: 'host:start' });
      const racing = await host.waitState((s) => s.phase === 'racing', { from: startMark, timeout: 5000, label: 'racing' });
      const racingIdx = host.messages.indexOf(racing);
      const raceDeadline0 = racing.state.phaseEndsAt;
      const raceStart = raceDeadline0 - 30000;
      const round = racing.state.round;
      assert.equal(racing.state.closing, false);
      assert.ok(racing.state.elapsedMs >= 0 && racing.state.elapsedMs <= 5, `racing state elapsedMs 应≈0: ${racing.state.elapsedMs}`);
      assert.deepEqual(racing.state.players.map((p) => p.mode), ['tap', 'shake', 'tap', 'shake', 'tap']);
      for (const p of racing.state.players) {
        assertNoHistory(p, 'racing start player');
        assert.equal(p.finished, false); assert.equal(p.finishTimeMs, null); assert.equal(p.rate, 0); assert.equal(p.speed, 0); assert.equal(p.distance, 0);
      }
      assert.deepEqual(racing.state.players.map((p) => p.rank), [1, 2, 3, 4, 5], 'racing 起始实时名次按 lane 为 1..5');
      for (const key of Object.keys(P)) {
        P[key].driver = eventDriver(P[key].client, P[key].drv);
        drivers.push(P[key].driver);
        P[key].driver.start();
      }

      // ---- 比赛中段（约 5.6s）：tick 字段/实时 rate/名次；racing state 历史仍为空；mode 锁定 ----
      await sleep(5600);
      const midTick = lastTickSince(host, racingIdx);
      assertTickEnvelope(midTick, 'mid racing tick');
      assert.ok(midTick.elapsedMs >= 5000 && midTick.elapsedMs <= 6600, `mid tick elapsedMs=${midTick.elapsedMs}`);
      for (const p of midTick.players) {
        assertTickPlayerShape(p, 'mid racing tick player');
        assert.equal('rateHistory' in p, false, 'tick 玩家不应有 rateHistory');
        assert.equal('avgRate' in p, false, 'tick 玩家不应有 avgRate');
        assert.equal('peakRate' in p, false, 'tick 玩家不应有 peakRate');
        assert.equal('connected' in p, false, 'tick 玩家不应有 connected');
      }
      const mA = tickPlayer(midTick, P.A.id), mB = tickPlayer(midTick, P.B.id), mC = tickPlayer(midTick, P.C.id), mD = tickPlayer(midTick, P.D.id), mE = tickPlayer(midTick, P.E.id);
      assert.equal(mA.mode, 'tap'); assert.ok(mA.rate > 6 && mA.speed > 0.8, `A（tap 10/s）rate>6, speed>0.8: rate=${mA.rate} speed=${mA.speed}`);
      assert.equal(mB.mode, 'shake'); assert.ok(mB.rate > 4 && mB.rate <= 6 && mB.speed > 0.6, `B（shake 6/s）rate 4..6, speed>0.6: rate=${mB.rate} speed=${mB.speed}`);
      assert.equal(mC.mode, 'tap'); assert.ok(mC.rate > 0.5 && mC.rate <= 8, `C（tap 2/s）rate 应>0.5: ${mC.rate}`);
      assert.equal(mD.mode, 'shake'); assert.ok(mD.rate > 0.5 && mD.rate <= 6, `D（shake 1.5/s）rate 应>0.5: ${mD.rate}`);
      assert.equal(mE.rate, 0); assert.equal(mE.speed, 0); assert.equal(mE.distance, 0);
      assert.deepEqual([mA.rank, mB.rank, mC.rank, mD.rank, mE.rank], [1, 2, 3, 4, 5], '实时名次 A>B>C/D>E');
      assert.ok(mA.distance > mB.distance && mB.distance > mC.distance && mC.distance > mE.distance, `中段距离 A>B>C>E: ${mA.distance}/${mB.distance}/${mC.distance}/${mE.distance}`);
      assert.ok(Math.abs(mC.distance - mD.distance) <= Math.max(2.5, 0.15 * Math.max(mC.distance, mD.distance)), `慢速 tap 与慢速 shake 中段距离应接近: C=${mC.distance} D=${mD.distance}`);
      const midState = await snapshot(host);
      assert.equal(midState.phase, 'racing'); assert.equal(midState.closing, false);
      for (const p of midState.players) {
        assertNoHistory(p, 'mid racing state player');
        assert.equal(p.finished, false); assert.equal(p.finishTimeMs, null);
        if (p.id === P.E.id) assert.equal(p.rate, 0); else assert.ok(p.rate > 0, `racing state 中 ${p.name} 的 rate 应>0: ${p.rate}`);
      }
      assert.equal(byId(midState.players, P.A.id).mode, 'tap'); assert.equal(byId(midState.players, P.B.id).mode, 'shake');
      // racing 阶段切换 mode → MODE_LOCKED（含 E 空包玩家）
      await expectError(P.C.client, () => sendMode(P.C.client, 'shake'), 'MODE_LOCKED');
      await expectError(P.E.client, () => sendMode(P.E.client, 'shake'), 'MODE_LOCKED');
      const afterLock = await snapshot(host);
      assert.equal(byId(afterLock.players, P.C.id).mode, 'tap', 'MODE_LOCKED 后 C 仍为 tap');
      assert.equal(byId(afterLock.players, P.E.id).mode, 'tap', 'MODE_LOCKED 后 E 仍为 tap');

      // ---- 比赛中 D（shake，未完赛）掉线 → 宽限期内重连：mode 保留、距离不回退、恢复发事件 ----
      const preDrop = await snapshot(host);
      const preD = byId(preDrop.players, P.D.id);
      assert.equal(preD.connected, true); assert.equal(preD.mode, 'shake'); assert.equal(preD.finished, false);
      const dropMark = host.mark();
      await P.D.client.terminate();
      P.D.driver.stop();
      const awayMsg = await host.waitState((s) => s.phase === 'racing' && byId(s.players, P.D.id)?.connected === false, { from: dropMark, timeout: 2000, label: 'D offline mid-race' });
      assert.equal(awayMsg.state.players.length, 5, '6 秒宽限期内 D 仍保留');
      const awayD = byId(awayMsg.state.players, P.D.id);
      assertNoHistory(awayD, 'offline D');
      assert.equal(awayD.mode, 'shake', '掉线后 mode 仍保留为 shake'); assert.equal(awayD.finished, false); assert.equal(awayD.finishTimeMs, null); assert.equal(awayD.rate, 0, '掉线后 rate 应为 0');
      const dAwayDist = awayD.distance;
      await sleep(600);
      const d2 = await pool.connect(url);
      const d2Mark = d2.mark();
      d2.send({ type: 'player:join', name: P.D.name, clientId: P.D.clientId });
      const d2rep = await d2.waitFor((m) => m.type === 'player:joined' || m.type === 'error', { from: d2Mark, label: 'D reconnect mid-race' });
      assert.equal(d2rep.type, 'player:joined', JSON.stringify(d2rep));
      assert.equal(d2rep.reconnected, true); assert.equal(d2rep.playerId, P.D.id); assert.equal(d2rep.lane, P.D.lane); assert.equal(d2rep.round, round); assert.equal(d2rep.name, P.D.name);
      const backMsg = await host.waitState((s) => s.phase === 'racing' && byId(s.players, P.D.id)?.connected === true, { from: dropMark, label: 'D back online' });
      assert.equal(backMsg.state.players.length, 5, '重连不产生重复玩家');
      const backD = byId(backMsg.state.players, P.D.id);
      assertNoHistory(backD, 'reconnected D');
      assert.equal(backD.mode, 'shake', '重连后 mode 保留为 shake');
      assert.equal(backD.finished, false); assert.equal(backD.finishTimeMs, null);
      assert.ok(backD.distance >= dAwayDist - 0.05, `重连后 D 距离不回退: ${dAwayDist} -> ${backD.distance}`);
      P.D.client = d2;
      P.D.driver = eventDriver(d2, { rate: 1.5, mode: 'events' });
      drivers.push(P.D.driver);
      P.D.driver.start();
      const reconnectAt = Date.now();
      const reconnectElapsed = Math.round(reconnectAt - raceStart);
      await sleep(1600);
      const recoveredD = tickPlayer(lastTickSince(host, racingIdx), P.D.id);
      assert.ok(recoveredD, '重连后 D 应重新出现在 tick 中');
      assert.equal(recoveredD.mode, 'shake');
      assert.ok(recoveredD.rate > 0.5, `重连后 D 恢复发事件，rate 应>0.5: ${recoveredD.rate}`);
      assert.ok(recoveredD.speed > 0.15, `重连后 D 速度应恢复: ${recoveredD.speed}`);
      assert.ok(recoveredD.distance > backD.distance, `重连后 D 距离应继续增长: ${backD.distance} -> ${recoveredD.distance}`);

      // ---- 首名（A，tap）冲线：closing state（收尾窗口 = min(30s, 首名冲线+5s)，整数毫秒）----
      const closingMsg = await host.waitState((s) => s.phase === 'racing' && s.closing === true, { from: startMark, timeout: 28000, label: 'closing state after A finishes' });
      const closingIdx = host.messages.indexOf(closingMsg);
      const cs = closingMsg.state;
      assertStateEnvelope(cs, 'closing state');
      assert.equal(cs.phase, 'racing'); assert.equal(cs.closing, true); assert.equal(cs.round, round);
      assert.deepEqual(cs.players.map((p) => p.id), defs.map((d) => P[d.key].id));
      const cA = byId(cs.players, P.A.id), cB = byId(cs.players, P.B.id), cC = byId(cs.players, P.C.id), cD = byId(cs.players, P.D.id), cE = byId(cs.players, P.E.id);
      for (const p of cs.players) assertNoHistory(p, 'closing state player（closing 仍属 racing，历史/统计应为空）');
      assert.equal(cA.finished, true, 'A 应已冲线');
      assert.equal(Number.isInteger(cA.finishTimeMs), true, `A.finishTimeMs 应为整数: ${cA.finishTimeMs}`);
      const tA = cA.finishTimeMs;
      assert.ok(tA >= 22000 && tA <= 28000, `A（tap 10/s）应在约 24s 冲线: ${tA}ms`);
      assert.equal(cA.mode, 'tap'); assert.equal(cA.rank, 1); assert.equal(cA.distance, 200); assert.equal(cA.speed, 0);
      assert.equal(cA.rate, 0, '已冲线者 racing state/tick 中 rate 必须为 0');
      for (const [k, q] of [['B', cB], ['C', cC], ['D', cD], ['E', cE]]) {
        assert.equal(q.finished, false, `${k} 此时应仍未冲线`); assert.equal(q.finishTimeMs, null, `${k} finishTimeMs 应为 null`);
      }
      assert.equal(cB.mode, 'shake'); assert.equal(cB.rank, 2);
      assert.ok(cB.distance > 140 && cB.distance < 200, `B（shake 6/s）在 A 冲线时应已跑 140~200m: ${cB.distance}`);
      assert.ok(cB.rate > 3 && cB.rate <= 6, `B 在 closing state 中仍在跑，rate 应 3..6: ${cB.rate}`);
      assert.equal(cC.mode, 'tap'); assert.equal(cD.mode, 'shake'); assert.equal(cE.mode, 'tap');
      assert.equal(cC.rank, 3); assert.equal(cD.rank, 4); assert.equal(cE.rank, 5);
      assert.ok(cC.distance > 25 && cD.distance > 25 && cC.distance < 200 - 5 && cD.distance < 200 - 5, `C/D 首名冲线时应已跑 25~195m: C=${cC.distance} D=${cD.distance}`);
      assert.equal(cE.distance, 0); assert.equal(cE.rate, 0);
      assert.ok(Math.abs(cC.distance - cD.distance) <= Math.max(3, 0.15 * Math.max(cC.distance, cD.distance)), `慢速 tap 与慢速 shake 首名冲线时距离应接近: C=${cC.distance} D=${cD.distance}`);
      const expectedEnd = Math.min(raceDeadline0, raceStart + tA + 5000);
      const windowEndMs = expectedEnd - raceStart;
      assert.equal(Number.isInteger(cs.phaseEndsAt), true, `closing phaseEndsAt 应为整数毫秒: ${cs.phaseEndsAt}`);
      assert.ok(Math.abs(cs.phaseEndsAt - expectedEnd) <= 1, `closing phaseEndsAt 应≈min(30s, A 冲线+5s): 实际 ${cs.phaseEndsAt}, 期望 ${expectedEnd}`);
      assert.ok(cs.phaseEndsAt < raceDeadline0 - 500, `收尾窗口应明显短于 30s（实际缩短 ${Math.round(raceDeadline0 - cs.phaseEndsAt)}ms）`);
      assert.ok(cs.phaseEndsAt <= raceDeadline0, '收尾截止不得超过 30s');
      const closingAtMs = closingMsg.serverTime - raceStart;
      assert.ok(closingAtMs >= tA - 5 && closingAtMs <= tA + 250, `closing state 广播时刻应≈A 冲线时刻: ${closingAtMs} vs ${tA}`);
      assert.ok(cs.elapsedMs >= tA && cs.elapsedMs <= tA + 250, `closing state elapsedMs 应≈首名冲线用时: ${cs.elapsedMs} vs ${tA}`);
      P.A.driver.stop();
      // 首名冲线之前的 racing tick：closing 全程 false、phaseEndsAt 保持 30s 截止、无人 finished；未冲线运动员 tick.rate>0
      const preClosingTicks = host.ticks(racingIdx + 1, closingIdx);
      assert.ok(preClosingTicks.length > 150, `首名冲线前应有大量 racing tick: ${preClosingTicks.length}`);
      assert.ok(preClosingTicks.every((t) => t.phase === 'racing' && t.closing === false && t.phaseEndsAt === raceDeadline0), '首名冲线前 tick：closing=false 且 phaseEndsAt 保持 30s 截止');
      assert.ok(preClosingTicks.every((t) => t.players.every((p) => p.finished === false && p.finishTimeMs === null)), '首名冲线前无人 finished');
      assert.ok(preClosingTicks.every((t) => t.remainingMs === Math.max(0, Math.round(raceDeadline0 - t.serverTime))), '首名冲线前 tick.remainingMs 应=30s 截止 − serverTime');
      assert.ok(preClosingTicks.every((t) => t.elapsedMs === Math.max(0, Math.min(30000, Math.round(t.serverTime - raceStart)))), 'racing tick.elapsedMs 应=serverTime − 开赛时刻');
      assert.ok(preClosingTicks.some((t) => tickPlayer(t, P.B.id).rate > 3 && tickPlayer(t, P.B.id).mode === 'shake'), 'racing tick 中 B 的 mode/rate 应实时反映 shake 频率');
      assert.ok(preClosingTicks.some((t) => tickPlayer(t, P.C.id).rate > 0.5 && tickPlayer(t, P.C.id).mode === 'tap'), 'racing tick 中 C 的 mode/rate 应实时反映 tap 频率');
      // 首名冲线前的 state：只有 D 掉线/D 重连两次广播 + 本测试 screen:hello 快照直发的 state；均为 racing、closing=false、5 人，且历史/统计为空
      const preStates = host.states(racingIdx + 1, closingIdx);
      assert.ok(preStates.length >= 2, `首名冲线前应有 state 广播（D 掉线/重连，实际 ${preStates.length} 条，含 screen:hello 直发）`);
      assert.ok(preStates.every((m) => m.state.phase === 'racing' && m.state.closing === false && m.state.players.length === 5), '首名冲线前的 state 应保持 racing/closing=false/5 人');
      assert.equal(preStates.filter((m) => byId(m.state.players, P.D.id)?.connected === false).length, 1, '应广播 D 掉线的 state 恰好一次');
      assert.ok(preStates.some((m) => byId(m.state.players, P.D.id)?.connected === true), '应广播 D 重连的 state');
      for (const m of preStates) for (const p of m.state.players) assertNoHistory(p, 'pre-closing broadcast player');

      // ---- 收尾期间 B（shake）继续跑并冲线；因 C、D 仍在线且未完赛，比赛不立即结束 ----
      let bFinishTick = null;
      await waitUntil(() => {
        for (const tk of host.ticks(closingIdx + 1)) {
          if (tk.phase !== 'racing' || tk.closing !== true) continue;
          const qb = tickPlayer(tk, P.B.id), qa = tickPlayer(tk, P.A.id);
          if (qb && qa && qb.finished === true && qa.finished === true) { bFinishTick = tk; return true; }
        }
        return false;
      }, { timeout: 7000, interval: 20, label: 'B (shake) finishes during closing window' });
      const bFinRow = tickPlayer(bFinishTick, P.B.id);
      const tB = bFinRow.finishTimeMs;
      assert.equal(Number.isInteger(tB), true, `B finishTimeMs 应为整数: ${tB}`);
      assert.ok(tB > tA, `第 2 名冲线用时应大于首名: A=${tA} B=${tB}`);
      assert.ok(tB < windowEndMs - 200, `B 应在收尾窗口到期前冲线: B=${tB}, 窗口到期=${Math.round(windowEndMs)}（余量 ${Math.round(windowEndMs - tB)}ms）`);
      assert.equal(bFinRow.distance, 200); assert.equal(bFinRow.rank, 2); assert.equal(bFinRow.finished, true); assert.equal(bFinRow.mode, 'shake');
      assert.equal(bFinRow.rate, 0, 'B 冲线后 tick.rate 应为 0（冲线后不再计频率）'); assert.equal(bFinRow.speed, 0);
      assert.equal(tickPlayer(bFinishTick, P.A.id).rank, 1); assert.equal(tickPlayer(bFinishTick, P.A.id).rate, 0);
      const bc = tickPlayer(bFinishTick, P.C.id), bd = tickPlayer(bFinishTick, P.D.id), be = tickPlayer(bFinishTick, P.E.id);
      assert.equal(bc.finished, false); assert.equal(bc.finishTimeMs, null); assert.equal(bc.rank, 3);
      assert.equal(bd.finished, false); assert.equal(bd.finishTimeMs, null); assert.equal(bd.rank, 4);
      assert.equal(be.finished, false); assert.equal(be.finishTimeMs, null); assert.equal(be.rank, 5);
      assert.equal(bFinishTick.phase, 'racing'); assert.equal(bFinishTick.closing, true);
      P.B.driver.stop();

      // ---- 收尾窗口到期 → finished（C、D 持续发送事件，E 空包）----
      const finishedMsg = await host.waitState((s) => s.phase === 'finished', { from: closingIdx, timeout: 8000, label: 'finished at closing window end' });
      for (const d of drivers) d.stop();
      const finishedIdx = host.messages.indexOf(finishedMsg);
      assert.ok(finishedMsg.serverTime >= expectedEnd - 2 && finishedMsg.serverTime <= expectedEnd + 300, `比赛应在收尾窗口到期时结束: serverTime=${finishedMsg.serverTime}, expectedEnd=${expectedEnd}（差 ${Math.round(finishedMsg.serverTime - expectedEnd)}ms）`);
      const fs = finishedMsg.state;
      assertStateEnvelope(fs, 'finished state');
      assert.equal(fs.phase, 'finished'); assert.equal(fs.round, round); assert.equal(fs.closing, false); assert.equal(fs.elapsedMs, 0);
      assert.ok(fs.phaseEndsAt - finishedMsg.serverTime >= 9800 && fs.phaseEndsAt - finishedMsg.serverTime <= 10010, `finished phaseEndsAt 应≈10 秒结果期: ${fs.phaseEndsAt - finishedMsg.serverTime}ms`);
      assert.equal(fs.players.length, 5);
      assert.deepEqual(fs.players.map((p) => p.id), defs.map((d) => P[d.key].id), 'players 按 lane 升序');
      assert.deepEqual(fs.players.map((p) => p.name), defs.map((d) => d.name));
      for (const p of fs.players) {
        assertStatePlayerShape(p, 'finished state player');
        assert.equal(p.rate, 0, 'finished state 中所有玩家 rate 必须为 0');
        assert.equal(p.speed, 0); assert.equal(p.shake, undefined); assert.equal(p.tapRate, undefined); assert.equal('button' in p, false);
        assert.equal(p.connected, true);
      }
      const fA = byId(fs.players, P.A.id), fB = byId(fs.players, P.B.id), fC = byId(fs.players, P.C.id), fD = byId(fs.players, P.D.id), fE = byId(fs.players, P.E.id);
      // 冲线者：finished=true、finishTimeMs 递增、rank 1/2、distance=200
      assert.equal(fA.finished, true); assert.equal(fA.finishTimeMs, tA); assert.equal(fA.rank, 1); assert.equal(fA.distance, 200); assert.equal(fA.mode, 'tap');
      assert.equal(fB.finished, true); assert.equal(fB.finishTimeMs, tB); assert.equal(fB.rank, 2); assert.equal(fB.distance, 200); assert.equal(fB.mode, 'shake');
      assert.ok(fA.finishTimeMs < fB.finishTimeMs, '冲线者按 finishTimeMs 升序排名');
      // 未完赛者：finished=false、finishTimeMs=null，排冲线者之后按距离降序（lane 决胜）
      for (const [k, f] of [['C', fC], ['D', fD], ['E', fE]]) { assert.equal(f.finished, false, `${k} 未完赛绝不能被置 finished=true`); assert.equal(f.finishTimeMs, null, `${k} finishTimeMs 必须为 null`); }
      assert.equal(fC.mode, 'tap'); assert.equal(fD.mode, 'shake'); assert.equal(fE.mode, 'tap');
      const pair = [fC, fD].sort((a, b) => (b.distance - a.distance) || (a.lane - b.lane));
      assert.equal(pair[0].rank, 3, 'C/D 中距离更远者（或同距 lane 小者）排第 3'); assert.equal(pair[1].rank, 4);
      assert.deepEqual([fC.rank, fD.rank, fE.rank].sort((x, y) => x - y), [3, 4, 5]);
      assert.equal(fE.rank, 5); assert.equal(fE.distance, 0, 'E 空包应保持 0 米');
      assert.ok(fC.distance > 25 && fD.distance > 25, `C/D 未完赛应有明显位移: C=${fC.distance} D=${fD.distance}`);
      assert.ok(fC.distance < 200 - 5 && fD.distance < 200 - 5, 'C/D 必须未冲线（距离明显小于 200）');
      assert.ok(fC.distance > fE.distance + 25 && fD.distance > fE.distance + 25, 'C/D 应明显领先 E');
      assert.ok(Math.abs(fC.distance - fD.distance) <= Math.max(3.0, 0.15 * Math.max(fC.distance, fD.distance)), `慢速 tap 2/s 与慢速 shake 1.5/s 最终距离应接近（配速一致）: C=${fC.distance} D=${fD.distance}`);

      // ---- rateHistory / avgRate / peakRate 深校验 ----
      const fullRates = EXPECTED_CONFIG.modeFullRates;
      const calcA = assertFinishedHistory(fA, fullRates, { finishTimeMs: tA, label: 'A(连点阿快/tap)' });
      const calcB = assertFinishedHistory(fB, fullRates, { finishTimeMs: tB, label: 'B(摇摇阿稳/shake)' });
      const calcC = assertFinishedHistory(fC, fullRates, { endElapsed: windowEndMs, label: 'C(慢点阿慢/tap)' });
      const calcD = assertFinishedHistory(fD, fullRates, { endElapsed: windowEndMs, label: 'D(慢摇阿慢/shake)' });
      const calcE = assertFinishedHistory(fE, fullRates, { endElapsed: windowEndMs, label: 'E(原地阿呆/tap)' });
      // 冲线者：最后采样≈冲线时刻、不得晚于 finishTimeMs、不得在冲线后继续采样
      const aLast = fA.rateHistory[fA.rateHistory.length - 1];
      const bLast = fB.rateHistory[fB.rateHistory.length - 1];
      assert.ok(aLast.t <= tA && (aLast.t === tA || tA - aLast.t < 250), `A 最后采样应≈冲线时刻: last.t=${aLast.t} tA=${tA}`);
      assert.ok(bLast.t <= tB && (bLast.t === tB || tB - bLast.t < 250), `B 最后采样应≈冲线时刻: last.t=${bLast.t} tB=${tB}`);
      assert.ok(fA.rateHistory.every((s) => s.t <= tA), 'A 不得在冲线后继续采样');
      assert.ok(fB.rateHistory.every((s) => s.t <= tB), 'B 不得在冲线后继续采样');
      // 未完赛者：最后采样≈比赛结束 elapsed（窗口到期时刻），且每秒采样持续到结束
      for (const [nm, f] of [['C', fC], ['D', fD], ['E', fE]]) {
        const last = f.rateHistory[f.rateHistory.length - 1];
        assert.ok(last.t <= windowEndMs && windowEndMs - last.t <= 300, `${nm} 最后采样应≈比赛结束 elapsed=${windowEndMs}: last.t=${last.t}`);
        assert.ok(f.finished === false);
      }
      // 历史规模：每秒采样 + 冲线/结束补采样 → 至少 20 个采样点
      for (const [nm, f] of [['A', fA], ['B', fB], ['C', fC], ['D', fD], ['E', fE]]) {
        assert.ok(f.rateHistory.length >= 20, `${nm} rateHistory 采样点应覆盖整局（每秒采样）: ${f.rateHistory.length}`);
      }
      assert.ok(fA.rateHistory.length >= 23 && fA.rateHistory.length <= 27, `A 约 24s 冲线应有约 24 个采样点: ${fA.rateHistory.length}`);
      assert.ok(fB.rateHistory.length >= 24 && fB.rateHistory.length <= 29, `B 约 25s 冲线应有约 26 个采样点: ${fB.rateHistory.length}`);
      // A（tap 10/s，长期饱和）：avg/peak 接近满速 8；B（shake 6/s，窗口量化）：avg 约 5.6、peak ≤ 6
      assert.ok(fA.avgRate >= 6.0 && fA.avgRate <= 8.0001, `A avgRate 应接近 tap 满速: ${fA.avgRate}`);
      assert.ok(fA.peakRate >= 6.5 && fA.peakRate <= 8.0001, `A peakRate 应接近 8: ${fA.peakRate}`);
      assert.ok(fB.avgRate >= 4.3 && fB.avgRate <= 6.0001, `B avgRate 应在 4.3~6: ${fB.avgRate}`);
      assert.ok(fB.peakRate >= 4.5 && fB.peakRate <= 6.0001, `B peakRate 应在 4.5~6: ${fB.peakRate}`);
      assert.ok(fC.avgRate >= 1.0 && fC.avgRate <= 3.2, `C（tap 2/s）avgRate 应在 1.0~3.2: ${fC.avgRate}`);
      assert.ok(fC.peakRate >= Math.max(1.3, fC.avgRate - 0.01) && fC.peakRate <= 8.0001, `C peakRate: ${fC.peakRate} avg=${fC.avgRate}`);
      assert.ok(fD.avgRate >= 0.8 && fD.avgRate <= 2.8, `D（shake 1.5/s）avgRate 应在 0.8~2.8: ${fD.avgRate}`);
      assert.ok(fD.peakRate >= Math.max(1.0, fD.avgRate - 0.01) && fD.peakRate <= 6.0001, `D peakRate: ${fD.peakRate} avg=${fD.avgRate}`);
      assert.ok(fB.peakRate >= fB.avgRate - 0.01, 'peakRate 应 ≥ avgRate');
      // 配速归一化：慢速 tap 2/s 与慢速 shake 1.5/s 的平均节奏（avgRate/modeFullRate）接近
      assert.ok(Math.abs(fC.avgRate / fullRates.tap - fD.avgRate / fullRates.shake) <= 0.06, `慢速 tap 与慢速 shake 归一化平均节奏应接近: C ${ (fC.avgRate / 8).toFixed(3) } vs D ${ (fD.avgRate / 6).toFixed(3) }`);
      // E：全 0 数据 → avgRate=0、peakRate=0、历史全 0（仍每秒采样）
      assert.equal(fE.avgRate, 0, 'E 全 0 数据 avgRate 必须为 0');
      assert.equal(fE.peakRate, 0, 'E 全 0 数据 peakRate 必须为 0');
      assert.ok(fE.rateHistory.length >= 20 && fE.rateHistory.every((s) => s.rate === 0), 'E 的 rateHistory 应全为 0 且覆盖整局');
      assert.equal(calcE.avg, 0); assert.equal(calcE.peak, 0);
      // D 比赛中掉线重连：历史应连续覆盖重连前后（重连前采样保留 + 重连后继续采样，含 rate>0）
      const dBefore = fD.rateHistory.filter((s) => s.t < reconnectElapsed - 500);
      const dAfter = fD.rateHistory.filter((s) => s.t > reconnectElapsed + 800);
      assert.ok(dBefore.length >= 4, `D 重连前的采样历史应保留: ${dBefore.length} 条（reconnectElapsed=${reconnectElapsed}）`);
      assert.ok(dAfter.length >= 4, `D 重连后应继续采样: ${dAfter.length} 条`);
      assert.ok(fD.rateHistory.some((s) => s.t >= 7000 && s.t <= 14000 && s.rate > 0), 'D 重连后采样 rate 应恢复 >0');
      assert.ok(dBefore.some((s) => s.rate > 0), 'D 重连前也应有 rate>0 的采样');

      // ---- 收尾窗口 tick 全量核对 ----
      const closingTicks = host.ticks(closingIdx + 1, finishedIdx);
      assert.ok(closingTicks.length > 30, `收尾窗口内应有持续 racing tick: ${closingTicks.length}`);
      assert.ok(closingTicks.every((t) => t.phase === 'racing' && t.closing === true && t.phaseEndsAt === cs.phaseEndsAt), '收尾窗口内 tick 应持续携带 closing=true 与新的 phaseEndsAt');
      assert.ok(closingTicks.every((t) => t.remainingMs === Math.max(0, Math.round(cs.phaseEndsAt - t.serverTime))), '收尾窗口内 tick.remainingMs 应=收尾截止 − serverTime');
      assert.ok(closingTicks.every((t) => t.elapsedMs === Math.max(0, Math.min(30000, Math.round(t.serverTime - raceStart)))), '收尾期 tick.elapsedMs 应=serverTime − 开赛时刻');
      assert.ok(closingTicks.every((t) => {
        const a = tickPlayer(t, P.A.id);
        return a.finished === true && a.finishTimeMs === tA && a.rank === 1 && a.rate === 0 && a.speed === 0 && a.mode === 'tap';
      }), '收尾期 tick：A 已冲线、rate=0、mode=tap、数据稳定');
      const bClosingRows = closingTicks.map((t) => tickPlayer(t, P.B.id));
      assert.ok(bClosingRows.some((r) => r.finished === false && r.rate > 2 && r.speed > 0.5), '收尾窗口早期 B 应仍在奔跑且 rate>2');
      const bFinRows = bClosingRows.filter((r) => r.finished === true);
      assert.ok(bFinRows.length > 10, `B 冲线后应仍持续若干 racing tick（直到窗口到期）: ${bFinRows.length}`);
      assert.ok(bClosingRows.every((r) => (r.finished ? r.finishTimeMs === tB && r.rank === 2 && r.rate === 0 && r.speed === 0 : r.finishTimeMs === null && r.rank === 2 && r.rate >= 0 && r.rate <= 6)), 'B 冲线前后 tick 字段应自洽（冲线后 rate=0）');
      assert.ok(closingTicks.every((t) => { const c = tickPlayer(t, P.C.id); const d = tickPlayer(t, P.D.id); return c.finished === false && c.finishTimeMs === null && c.mode === 'tap' && d.finished === false && d.finishTimeMs === null && d.mode === 'shake'; }), '收尾期 C/D 始终未冲线且 mode 不变');
      assert.ok(closingTicks.some((t) => tickPlayer(t, P.C.id).rate > 0.5 && tickPlayer(t, P.D.id).rate > 0.5), '收尾期 tick 中 C/D 的 rate 仍应>0.5（持续发事件）');
      const bFinIdx = closingTicks.indexOf(bFinishTick);
      assert.ok(bFinIdx >= 0 && closingTicks.length - bFinIdx > 10, 'B 冲线后比赛应继续到收尾窗口到期，而不是立刻结束');

      // ---- finished 阶段：新玩家 RACE_FINISHED；未完赛者切 mode → MODE_LOCKED；已冲线 A 顶号重连保留 mode/成绩/历史 ----
      const late = await pool.connect(url);
      await expectError(late, () => late.send({ type: 'player:join', name: '迟到者', clientId: 'qa-mixed-F-001' }), 'RACE_FINISHED');
      await expectError(P.C.client, () => sendMode(P.C.client, 'shake'), 'MODE_LOCKED');
      const lockSnap = await snapshot(host);
      assert.equal(byId(lockSnap.players, P.C.id).mode, 'tap', 'finished 阶段 MODE_LOCKED 后 C 仍为 tap');
      assert.equal(byId(lockSnap.players, P.E.id).mode, 'tap');
      const a2 = await pool.connect(url);
      const a2Mark = a2.mark();
      a2.send({ type: 'player:join', name: P.A.name, clientId: P.A.clientId });
      const a2rep = await a2.waitFor((m) => m.type === 'player:joined' || m.type === 'error', { from: a2Mark, label: 'A takeover reconnect in finished' });
      assert.equal(a2rep.type, 'player:joined', JSON.stringify(a2rep));
      assert.equal(a2rep.reconnected, true); assert.equal(a2rep.playerId, P.A.id); assert.equal(a2rep.lane, 0); assert.equal(a2rep.name, P.A.name); assert.equal(a2rep.round, round);
      const aOldClosed = await P.A.client.waitClosed(2500);
      assert.equal(aOldClosed.code, 4001, '被顶号的旧连接应以 4001 关闭');
      const afterA = await snapshot(host);
      assert.equal(afterA.phase, 'finished', '结果期内重连不应改变阶段');
      assert.equal(afterA.players.length, 5, '结果期重连不产生重复玩家');
      const aNow = byId(afterA.players, P.A.id);
      assert.equal(aNow.connected, true); assert.equal(aNow.mode, 'tap', '已冲线玩家重连后 mode 保留');
      assert.equal(aNow.finished, true); assert.equal(aNow.finishTimeMs, tA, '重连后 finishTimeMs 保留'); assert.equal(aNow.rank, 1);
      assert.deepEqual(aNow.rateHistory, fA.rateHistory, '重连后历史采样数据完整保留');
      assert.equal(aNow.avgRate, fA.avgRate, '重连后 avgRate 保留'); assert.equal(aNow.peakRate, fA.peakRate, '重连后 peakRate 保留');
      P.A.client = a2;
      // 所有玩家历史仍保持不变（E、D 重连后等）
      const afterASnap = await snapshot(host);
      assert.deepEqual(byId(afterASnap.players, P.D.id).rateHistory, fD.rateHistory, 'D 重连后的历史数据在 finished state 中完整');
      assert.equal(byId(afterASnap.players, P.D.id).mode, 'shake');
      assert.equal(byId(afterASnap.players, P.B.id).mode, 'shake'); assert.equal(byId(afterASnap.players, P.B.id).finishTimeMs, tB);

      // finished 阶段 B 掉线：玩家保留到回大厅（connected=false）；同 clientId 重连恢复 mode/成绩/历史；掉线后 rate 仍为 0
      const bDropMark = host.mark();
      await P.B.client.terminate();
      const bAwayMsg = await host.waitState((s) => s.phase === 'finished' && byId(s.players, P.B.id)?.connected === false, { from: bDropMark, timeout: 2000, label: 'B offline in finished' });
      assert.equal(bAwayMsg.state.players.length, 5, 'finished 阶段掉线玩家应保留到回大厅');
      const bAway = byId(bAwayMsg.state.players, P.B.id);
      assert.equal(bAway.mode, 'shake'); assert.equal(bAway.finished, true); assert.equal(bAway.finishTimeMs, tB); assert.equal(bAway.rank, 2); assert.equal(bAway.rate, 0);
      assert.deepEqual(bAway.rateHistory, fB.rateHistory, 'finished 阶段掉线后 rateHistory 保留');
      assert.equal(bAway.avgRate, fB.avgRate); assert.equal(bAway.peakRate, fB.peakRate);
      const b2 = await pool.connect(url);
      const b2Mark = b2.mark();
      b2.send({ type: 'player:join', name: P.B.name, clientId: P.B.clientId });
      const b2rep = await b2.waitFor((m) => m.type === 'player:joined' || m.type === 'error', { from: b2Mark, label: 'B reconnect in finished' });
      assert.equal(b2rep.type, 'player:joined', JSON.stringify(b2rep));
      assert.equal(b2rep.reconnected, true); assert.equal(b2rep.playerId, P.B.id); assert.equal(b2rep.lane, P.B.lane); assert.equal(b2rep.round, round); assert.equal(b2rep.name, P.B.name);
      const bBackMsg = await host.waitState((s) => s.phase === 'finished' && byId(s.players, P.B.id)?.connected === true, { from: bDropMark, label: 'B back in finished' });
      assert.equal(bBackMsg.state.players.length, 5, 'finished 阶段重连不产生重复玩家');
      const bBack = byId(bBackMsg.state.players, P.B.id);
      assert.equal(bBack.mode, 'shake', 'finished 阶段重连后 mode 保留'); assert.equal(bBack.finished, true); assert.equal(bBack.finishTimeMs, tB); assert.equal(bBack.rank, 2); assert.equal(bBack.rate, 0);
      assert.deepEqual(bBack.rateHistory, fB.rateHistory, 'finished 阶段重连后 rateHistory 完整保留');
      assert.equal(bBack.avgRate, fB.avgRate); assert.equal(bBack.peakRate, fB.peakRate);
      P.B.client = b2;

      // ---- 结果展示约 10 秒后自动回大厅：mode 保留、历史/统计清空、数据重置 ----
      const lobbyMsg = await host.waitState((s) => s.phase === 'lobby', { from: finishedIdx, timeout: 12500, label: 'auto return to lobby after result' });
      const lobbyElapsed = lobbyMsg.serverTime - finishedMsg.serverTime;
      assert.ok(lobbyElapsed >= 9500 && lobbyElapsed <= 10900, `结果展示自动回大厅耗时 ${lobbyElapsed}ms（应≈10000ms）`);
      const ls = lobbyMsg.state;
      assertLobbyState(ls, { round, players: 5, label: 'lobby after auto return' });
      assert.deepEqual(ls.players.map((p) => p.lane), [0, 1, 2, 3, 4]);
      assert.deepEqual(ls.players.map((p) => p.id), defs.map((d) => P[d.key].id), '自动回大厅后玩家 id 保留');
      assert.deepEqual(ls.players.map((p) => p.name), defs.map((d) => d.name));
      assert.deepEqual(ls.players.map((p) => p.mode), ['tap', 'shake', 'tap', 'shake', 'tap'], '自动回大厅后每位玩家的 mode 保留');
      for (let i = 0; i < ls.players.length; i += 1) {
        assertStatePlayerReset(ls.players[i], { mode: defs[i].mode, label: `auto-return player ${defs[i].key}` });
      }
      assert.ok(ls.players.every((p) => p.rateHistory.length === 0 && p.avgRate === 0 && p.peakRate === 0), '回大厅后历史/统计清空');

      // ---- 下一轮：countdown 保留上一轮 mode 并锁定；host:reset 后仍保留 ----
      const nm = host.mark();
      host.send({ type: 'host:start' });
      const nextCd = await host.waitState((s) => s.phase === 'countdown', { from: nm, timeout: 1500, label: 'next round countdown' });
      assert.equal(nextCd.state.round, round + 1);
      assert.equal(nextCd.state.players.length, 5);
      assert.equal(nextCd.state.closing, false); assert.equal(nextCd.state.elapsedMs, 0);
      assert.deepEqual(nextCd.state.players.map((p) => p.mode), ['tap', 'shake', 'tap', 'shake', 'tap'], '下一轮保留上一轮 mode');
      for (const p of nextCd.state.players) { assertNoHistory(p, 'next round countdown player'); assert.equal(p.rate, 0); assert.equal(p.distance, 0); assert.equal(p.finished, false); assert.equal(p.finishTimeMs, null); assert.equal(p.rank, 0); }
      await expectError(P.B.client, () => sendMode(P.B.client, 'tap'), 'MODE_LOCKED');
      const rm = host.mark();
      host.send({ type: 'host:reset' });
      const backLobby = await host.waitState((s) => s.phase === 'lobby' && s.round === round + 1, { from: rm, timeout: 1500, label: 'reset next round' });
      assertLobbyState(backLobby.state, { round: round + 1, players: 5 });
      assert.deepEqual(backLobby.state.players.map((p) => p.mode), ['tap', 'shake', 'tap', 'shake', 'tap'], 'host:reset 后 mode 保留');
      for (let i = 0; i < backLobby.state.players.length; i += 1) assertStatePlayerReset(backLobby.state.players[i], { mode: defs[i].mode, label: `post-reset player ${defs[i].key}` });
    } finally {
      for (const d of drivers) d.stop();
      await pool.closeAll();
    }
  });
}, { timeoutMs: 80000 });

// ===========================================================================
// 7. 无人冲线跑满 30 秒：全部 finished=false、按距离排名，rateHistory/avgRate/peakRate 结构正确
// ===========================================================================
suite.test('无人冲线（真实 30 秒）：tap/shake 慢速与空包玩家跑满 30 秒，closing 全程 false、全部 finished=false/finishTimeMs=null，按距离降序排名；各自 rateHistory/avgRate/peakRate 正确（全 0 数据为 0）', async () => {
  const [port] = await findFreePorts(18962, 1);
  await withServer({ name: 'no-finish', port, noHttps: true }, async () => {
    const pool = makePool();
    const url = wsUrl(port);
    const drivers = [];
    try {
      const host = await pool.connect(url);
      host.send({ type: 'screen:hello' });
      await host.waitState(() => true, { label: 'host hello' });
      // lane 顺序：W1(tap 3/s)、W2(shake 2/s)、W3(tap 2/s)、W4(shake 空包 0 事件)
      // 预期距离：W1(3/8→≈0.375→约 94m) > W2(2/6→≈0.333→约 84m) > W3(2/8→≈0.25→约 63m) > W4(0m)
      const defs = [
        { key: 'W1', name: '匀速三点', mode: 'tap', clientId: 'qa-nf-0001', drv: { rate: 3, mode: 'events' }, range: [70, 112] },
        { key: 'W2', name: '慢摇二点', mode: 'shake', clientId: 'qa-nf-0002', drv: { rate: 2, mode: 'events' }, range: [60, 102] },
        { key: 'W3', name: '慢点二点', mode: 'tap', clientId: 'qa-nf-0003', drv: { rate: 2, mode: 'events' }, range: [42, 82] },
        { key: 'W4', name: '原地空包', mode: 'shake', clientId: 'qa-nf-0004', drv: { rate: 0, mode: 'empty' }, range: [0, 0] },
      ];
      const P = {};
      for (const d of defs) {
        const j = await joinOk(pool, url, d.name, d.clientId);
        P[d.key] = { ...d, client: j.client, id: j.reply.playerId, lane: j.reply.lane };
      }
      for (const key of ['W2', 'W4']) {
        const mark = host.mark();
        sendMode(P[key].client, 'shake');
        await host.waitState((s) => byId(s.players, P[key].id)?.mode === 'shake', { from: mark, label: `${key} mode -> shake` });
      }
      const joined = await snapshot(host);
      assertLobbyState(joined, { round: 0, players: 4 });
      assert.deepEqual(joined.players.map((p) => p.id), defs.map((d) => P[d.key].id));
      assert.deepEqual(joined.players.map((p) => p.mode), ['tap', 'shake', 'tap', 'shake']);
      const startMark = host.mark();
      host.send({ type: 'host:start' });
      const racing = await host.waitState((s) => s.phase === 'racing', { from: startMark, timeout: 5000, label: 'racing' });
      const racingIdx = host.messages.indexOf(racing);
      const raceDeadline0 = racing.state.phaseEndsAt;
      const raceStart = raceDeadline0 - 30000;
      const round = racing.state.round;
      assert.equal(racing.state.closing, false);
      for (const p of racing.state.players) assertNoHistory(p, 'racing start player');
      for (const key of Object.keys(P)) {
        P[key].driver = eventDriver(P[key].client, P[key].drv);
        drivers.push(P[key].driver);
        P[key].driver.start();
      }
      const finishedMsg = await host.waitState((s) => s.phase === 'finished', { from: startMark, timeout: 34500, label: 'finished at 30s limit' });
      for (const d of drivers) d.stop();
      const finishedIdx = host.messages.indexOf(finishedMsg);
      const fAtMs = finishedMsg.serverTime - raceStart;
      assert.ok(fAtMs >= 29900 && fAtMs <= 30400, `无人冲线应在开赛满 30 秒时结束: ${Math.round(fAtMs)}ms`);
      assert.ok(finishedMsg.serverTime >= raceDeadline0 - 2 && finishedMsg.serverTime <= raceDeadline0 + 250, `finished state 应在 30s 截止附近: ${finishedMsg.serverTime - raceDeadline0}ms`);
      const fs = finishedMsg.state;
      assertStateEnvelope(fs, 'no-finish finished state');
      assert.equal(fs.phase, 'finished'); assert.equal(fs.round, round); assert.equal(fs.closing, false, '无人冲线：closing 必须为 false'); assert.equal(fs.elapsedMs, 0);
      assert.ok(fs.phaseEndsAt - finishedMsg.serverTime >= 9800 && fs.phaseEndsAt - finishedMsg.serverTime <= 10010, `结果展示应为 10 秒: ${fs.phaseEndsAt - finishedMsg.serverTime}ms`);
      assert.equal(fs.players.length, 4);
      assert.deepEqual(fs.players.map((p) => p.id), defs.map((d) => P[d.key].id));
      for (const p of fs.players) {
        assertStatePlayerShape(p, 'no-finish finished player');
        assert.equal(p.finished, false, `${p.name} 不应被置 finished=true`);
        assert.equal(p.finishTimeMs, null, `${p.name} finishTimeMs 必须为 null`);
        assert.equal(p.rate, 0, `${p.name} finished state rate 应为 0`);
        assert.equal(p.speed, 0); assert.equal(p.connected, true);
      }
      assert.deepEqual(fs.players.map((p) => p.mode), ['tap', 'shake', 'tap', 'shake']);
      const f1 = byId(fs.players, P.W1.id), f2 = byId(fs.players, P.W2.id), f3 = byId(fs.players, P.W3.id), f4 = byId(fs.players, P.W4.id);
      const dist = { W1: f1.distance, W2: f2.distance, W3: f3.distance, W4: f4.distance };
      assert.deepEqual([f1.rank, f2.rank, f3.rank, f4.rank], [1, 2, 3, 4], '按距离降序排名 W1>W2>W3>W4');
      assert.ok(dist.W1 > dist.W2 + 4, `W1(tap 3/s) 应领先 W2(shake 2/s): ${dist.W1} vs ${dist.W2}`);
      assert.ok(dist.W2 > dist.W3 + 8, `W2(shake 2/s) 应领先 W3(tap 2/s): ${dist.W2} vs ${dist.W3}`);
      assert.ok(dist.W3 > dist.W4 + 25, `W3 应领先 W4（0m）: ${dist.W3} vs ${dist.W4}`);
      for (const d of defs) {
        const lo = d.range[0], hi = d.range[1];
        if (lo === hi) assert.equal(dist[d.key], 0, `${d.key} 空包应保持 0 米`);
        else assert.ok(dist[d.key] >= lo && dist[d.key] <= hi, `${d.key}（${d.drv.rate} 事件/秒, ${d.mode}）30 秒距离应在 ${lo}~${hi}m: ${dist[d.key]}`);
        assert.ok(dist[d.key] < 200 - 0.05, `${d.key} 不应冲线`);
      }

      // 全程 tick/state 核对：closing 始终 false、phaseEndsAt 保持 30s 截止、无人 finished
      const raceTicks = host.ticks(racingIdx, finishedIdx);
      assert.ok(raceTicks.length >= 550, `30 秒 racing tick 数量应充足（约 640–900 个）: ${raceTicks.length}`);
      assertTickEnvelope(raceTicks[0], 'no-finish first tick');
      assert.ok(raceTicks.every((t) => t.phase === 'racing' && t.closing === false), '无人冲线期间所有 tick 的 closing 必须为 false');
      assert.ok(raceTicks.every((t) => t.phaseEndsAt === raceDeadline0), '无人冲线时 phaseEndsAt 应始终保持 30s 截止（不得被收尾窗口改写）');
      assert.ok(raceTicks.every((t) => t.remainingMs === Math.max(0, Math.round(raceDeadline0 - t.serverTime))), '无人冲线 tick.remainingMs 应=30s 截止 − serverTime');
      assert.ok(raceTicks.every((t) => t.elapsedMs === Math.max(0, Math.min(30000, Math.round(t.serverTime - raceStart)))), '无人冲线 tick.elapsedMs 应=serverTime − 开赛时刻');
      assert.ok(raceTicks.every((t) => t.players.every((p) => p.finished === false && p.finishTimeMs === null && p.rank >= 1 && p.rank <= 4)), 'racing 期间不得有人 finished 或 finishTimeMs 非空');
      assert.ok(raceTicks.every((t) => t.players.every((p) => p.rate >= 0 && p.rate <= (p.mode === 'shake' ? 6.05 : 8.05))), 'tick 中 rate 不得超过对应模式满速');
      const racingStates = host.states(racingIdx, finishedIdx);
      assert.ok(racingStates.every((m) => m.state.closing === false), 'racing 期间不应出现 closing=true 的 state 广播');
      assert.equal(racingStates.length, 1, '无人冲线且无加入/退出时 racing 阶段不应有额外 state 广播');
      const lastTick = raceTicks[raceTicks.length - 1];
      assert.ok(lastTick.serverTime - raceStart >= 29700, `最后一个 racing tick 应接近 30s: ${lastTick.serverTime - raceStart}`);
      assert.ok(lastTick.elapsedMs >= 29700 && lastTick.elapsedMs <= 30000, `最后一个 racing tick elapsedMs 应接近 30000: ${lastTick.elapsedMs}`);
      assert.deepEqual([tickPlayer(lastTick, P.W1.id).rank, tickPlayer(lastTick, P.W2.id).rank, tickPlayer(lastTick, P.W3.id).rank, tickPlayer(lastTick, P.W4.id).rank], [1, 2, 3, 4], '实时名次自始至终按距离 W1>W2>W3>W4');
      const midTick = raceTicks[Math.floor(raceTicks.length / 2)];
      assert.ok(midTick.elapsedMs > 13500 && midTick.elapsedMs < 16500, `中段 tick elapsedMs 应约 15000: ${midTick.elapsedMs}`);
      assert.ok(tickPlayer(midTick, P.W1.id).rate > 0.5 && tickPlayer(midTick, P.W1.id).mode === 'tap', '中段 tick 中 W1(tap) rate 应>0.5');
      assert.ok(tickPlayer(midTick, P.W2.id).rate > 0.5 && tickPlayer(midTick, P.W2.id).mode === 'shake', '中段 tick 中 W2(shake) rate 应>0.5');
      assert.ok(tickPlayer(midTick, P.W3.id).rate > 0.5 && tickPlayer(midTick, P.W3.id).mode === 'tap', '中段 tick 中 W3(tap) rate 应>0.5');
      assert.equal(tickPlayer(midTick, P.W4.id).rate, 0); assert.equal(tickPlayer(midTick, P.W4.id).distance, 0);

      // rateHistory / avgRate / peakRate：全部未完赛球员也有真实采样历史；结束补采样 t=30000
      const fullRates = EXPECTED_CONFIG.modeFullRates;
      const endElapsed = raceDeadline0 - raceStart; // = 30000
      const calc1 = assertFinishedHistory(f1, fullRates, { endElapsed, label: 'W1(匀速三点/tap 3/s)' });
      const calc2 = assertFinishedHistory(f2, fullRates, { endElapsed, label: 'W2(慢摇二点/shake 2/s)' });
      const calc3 = assertFinishedHistory(f3, fullRates, { endElapsed, label: 'W3(慢点二点/tap 2/s)' });
      const calc4 = assertFinishedHistory(f4, fullRates, { endElapsed, label: 'W4(原地空包/shake 0 事件)' });
      for (const [nm, f] of [['W1', f1], ['W2', f2], ['W3', f3], ['W4', f4]]) {
        const last = f.rateHistory[f.rateHistory.length - 1];
        assert.equal(last.t, 30000, `${nm} 未完赛者在比赛结束时（30000ms）应补末次采样（最后 t=${last.t}）`);
        assert.ok(f.rateHistory.length >= 30 && f.rateHistory.length <= 33, `${nm} 应有约 31 个采样点（每秒 + 结束补采）: ${f.rateHistory.length}`);
      }
      // W4 全 0：avg=peak=0、历史全 0
      assert.equal(f4.avgRate, 0); assert.equal(f4.peakRate, 0); assert.equal(calc4.avg, 0); assert.equal(calc4.peak, 0);
      assert.ok(f4.rateHistory.every((s) => s.rate === 0), 'W4 的 rateHistory 应全为 0');
      // 数值合理性（窗口量化下：W1 tap 3/s→avg 约 2.5~3.2、peak ≤4；W2 shake 2/s→avg 约 1.6~2.1；W3 tap 2/s→avg 约 1.5~2.0）
      assert.ok(f1.avgRate >= 2.0 && f1.avgRate <= 3.8, `W1 avgRate 应约 2.5~3.2: ${f1.avgRate}`);
      assert.ok(f1.peakRate >= Math.max(2.6, f1.avgRate) && f1.peakRate <= 4.01, `W1 peakRate 应约 2.67~4.0: ${f1.peakRate}`);
      assert.ok(f2.avgRate >= 1.1 && f2.avgRate <= 2.8, `W2 avgRate 应约 1.6~2.1: ${f2.avgRate}`);
      assert.ok(f2.peakRate >= Math.max(1.3, f2.avgRate - 0.01) && f2.peakRate <= 3.0, `W2 peakRate 应约 1.33~2.67: ${f2.peakRate}`);
      assert.ok(f3.avgRate >= 1.0 && f3.avgRate <= 2.7, `W3 avgRate 应约 1.5~2.0: ${f3.avgRate}`);
      assert.ok(f3.peakRate >= Math.max(1.3, f3.avgRate - 0.01) && f3.peakRate <= 3.0, `W3 peakRate 应约 1.33~2.67: ${f3.peakRate}`);
      // 配速归一化：W2(shake 2/s → 2/6≈0.333) 与 W3(tap 2/s → 2/8=0.25) 的 avgRate/fullRate 与距离比例一致
      assert.ok(f2.avgRate / 6 > f3.avgRate / 8, 'W2(shake 2/s) 的归一化节奏应高于 W3(tap 2/s)');

      // host:reset 清理：round/玩家/mode 保留、历史与数据重置
      const rm = host.mark();
      host.send({ type: 'host:reset' });
      const reset = await host.waitState((s) => s.phase === 'lobby', { from: rm, timeout: 1500, label: 'reset after no-finish race' });
      assertLobbyState(reset.state, { round, players: 4, label: 'reset after no-finish' });
      assert.deepEqual(reset.state.players.map((p) => p.id), defs.map((d) => P[d.key].id));
      assert.deepEqual(reset.state.players.map((p) => p.mode), ['tap', 'shake', 'tap', 'shake'], 'reset 后 mode 保留');
      for (let i = 0; i < reset.state.players.length; i += 1) assertStatePlayerReset(reset.state.players[i], { mode: defs[i].mode, label: `no-finish reset player ${defs[i].key}` });
    } finally {
      for (const d of drivers) d.stop();
      await pool.closeAll();
    }
  });
}, { timeoutMs: 65000 });

// ===========================================================================
// 8. 比赛中掉线：6 秒内重连恢复身份、mode 与距离；超时移除；host:reset 只保留在线玩家
// ===========================================================================
suite.test('比赛中掉线：6 秒内重连恢复身份/mode/距离（v0.1.2 events）；超时（约 6 秒）被移除并广播；host:reset 只保留在线玩家', async () => {
  const [port] = await findFreePorts(18969, 1);
  await withServer({ name: 'reconnect', port, noHttps: true }, async () => {
    const pool = makePool();
    const url = wsUrl(port);
    const drivers = [];
    try {
      const host = await pool.connect(url);
      host.send({ type: 'screen:hello' });
      await host.waitState(() => true, { label: 'host hello' });
      const mark0 = host.mark();
      const a = await joinOk(pool, url, '重连甲', 'qa-recon-0001');
      const b = await joinOk(pool, url, '掉线乙', 'qa-recon-0002');
      await host.waitState((s) => s.players.length === 2, { from: mark0, label: '2 joined' });
      let mark = host.mark();
      host.send({ type: 'host:start' });
      const racing = await host.waitState((s) => s.phase === 'racing', { from: mark, timeout: 5000, label: 'racing' });
      const round = racing.state.round;
      assert.equal(racing.state.closing, false);
      const drvA = eventDriver(a.client, { rate: 8, mode: 'events' });
      const drvB = eventDriver(b.client, { rate: 8, mode: 'events' });
      drivers.push(drvA, drvB);
      drvA.start();
      drvB.start();
      await sleep(1800);
      let tk = host.latestTick();
      assertTickEnvelope(tk, 'reconnect baseline tick');
      const aBefore = tickPlayer(tk, a.reply.playerId);
      const bBefore = tickPlayer(tk, b.reply.playerId);
      for (const p of [aBefore, bBefore]) { assertTickPlayerShape(p, 'baseline player'); assert.equal(p.mode, 'tap'); assert.equal(p.finished, false); assert.equal(p.finishTimeMs, null); assert.ok(p.rank === 1 || p.rank === 2); }
      assert.deepEqual([aBefore.rank, bBefore.rank].sort((x, y) => x - y), [1, 2], '两人的实时名次应为 1 和 2');
      assert.ok(aBefore.distance > 5 && bBefore.distance > 5, `racing 1.8s 后应有位移: A=${aBefore.distance} B=${bBefore.distance}`);
      assert.ok(aBefore.speed > 0.6 && bBefore.speed > 0.6, `连点期间速度应较高: A=${aBefore.speed} B=${bBefore.speed}`);
      assert.ok(aBefore.rate > 4, `A events 连点 rate 应 >4: ${aBefore.rate}`);
      assert.ok(bBefore.rank === 1 || bBefore.rank === 2);

      // A 异常掉线：保留 6 秒宽限期；事件队列清空、rate=0、mode 保留
      mark = host.mark();
      await a.client.terminate();
      drvA.stop();
      const awayMsg = await host.waitState((s) => s.phase === 'racing' && byId(s.players, a.reply.playerId)?.connected === false, { from: mark, timeout: 2000, label: 'A offline' });
      const awayA = byId(awayMsg.state.players, a.reply.playerId);
      assert.equal(awayMsg.state.players.length, 2, '6 秒宽限期内玩家仍保留');
      assertNoHistory(awayA, 'offline A');
      assert.equal(awayA.connected, false); assert.equal(awayA.finished, false); assert.equal(awayA.finishTimeMs, null);
      assert.equal(awayA.mode, 'tap', '掉线后 mode 保留');
      assert.equal(awayA.rate, 0, '掉线后 rate 应清零');
      assert.equal(byId(awayMsg.state.players, b.reply.playerId).connected, true);
      const dAway = awayA.distance;

      // 约 0.9 秒后用同一 clientId 重连（远小于 6 秒）：身份、mode、距离保留
      await sleep(900);
      const a2 = await pool.connect(url);
      const a2Mark = a2.mark();
      a2.send({ type: 'player:join', name: '重连甲', clientId: 'qa-recon-0001' });
      const rep = await a2.waitFor((m) => m.type === 'player:joined' || m.type === 'error', { from: a2Mark, label: 'A reconnect' });
      assert.equal(rep.type, 'player:joined', JSON.stringify(rep));
      assert.equal(rep.reconnected, true); assert.equal(rep.playerId, a.reply.playerId); assert.equal(rep.lane, 0); assert.equal(rep.round, round); assert.equal(rep.name, '重连甲');
      const rejoinMsg = await host.waitState((s) => s.phase === 'racing' && byId(s.players, a.reply.playerId)?.connected === true && s.players.length === 2, { from: mark, label: 'A back online' });
      const rejoinA = byId(rejoinMsg.state.players, a.reply.playerId);
      assertNoHistory(rejoinA, 'rejoined A');
      assert.equal(rejoinA.mode, 'tap', '重连后 mode 保留');
      assert.ok(rejoinA.distance >= dAway, `重连后距离不回退: ${dAway} -> ${rejoinA.distance}`);
      assert.ok(rejoinA.distance < aBefore.distance + 12, '重连后距离无异常跳变');
      assert.equal(rejoinA.finished, false); assert.equal(rejoinA.finishTimeMs, null);
      const dRejoin = rejoinA.distance;
      const drvA2 = eventDriver(a2, { rate: 8, mode: 'events' });
      drivers.push(drvA2);
      drvA2.start();
      await sleep(1500);
      tk = host.latestTick();
      const aAfter = tickPlayer(tk, a.reply.playerId);
      assert.ok(aAfter, '重连后玩家应重新出现在 tick 中');
      assertTickPlayerShape(aAfter, 'reconnected tick player');
      assert.equal(aAfter.mode, 'tap');
      assert.ok(aAfter.distance > dRejoin + 5, `重连后距离继续增长: ${dRejoin} -> ${aAfter.distance}`);
      assert.ok(aAfter.speed > 0.6, `重连后速度恢复: ${aAfter.speed}`);
      assert.ok(aAfter.rate > 4, `重连后 rate 恢复: ${aAfter.rate}`);
      assert.equal(tk.players.filter((p) => p.id === a.reply.playerId).length, 1, '不应出现重复玩家');
      assert.equal(tk.players.length, 2);

      // B 掉线后不重连：约 6 秒后从 players 移除并广播
      mark = host.mark();
      await b.client.terminate();
      drvB.stop();
      const bAway = await host.waitState((s) => s.phase === 'racing' && byId(s.players, b.reply.playerId)?.connected === false, { from: mark, timeout: 2000, label: 'B offline' });
      const bAwayAt = bAway._recvAt;
      const awayB = byId(bAway.state.players, b.reply.playerId);
      assert.equal(awayB.mode, 'tap'); assert.equal(awayB.rate, 0); assert.equal(awayB.finished, false); assert.equal(awayB.finishTimeMs, null);
      const removed = await host.waitState((s) => s.phase === 'racing' && s.players.length === 1 && !s.players.some((p) => p.id === b.reply.playerId), { from: mark, timeout: 7600, label: 'B evicted after grace' });
      const evictElapsed = removed._recvAt - bAwayAt;
      assert.ok(evictElapsed >= 5600 && evictElapsed <= 7000, `宽限期移除耗时 ${evictElapsed}ms（应约 6000ms）`);
      assert.equal(removed.state.players.length, 1);
      assert.equal(removed.state.players[0].id, a.reply.playerId);
      assert.equal(removed.state.players[0].connected, true);
      assert.equal(removed.state.players[0].mode, 'tap');
      assert.equal(removed.state.closing, false, '此时仍无人冲线');
      // A 仍在比赛并继续前进（开赛约 11 秒，远未到 200m）
      await sleep(500);
      const tk2 = host.latestTick();
      assert.equal(tk2.phase, 'racing'); assert.equal(tk2.closing, false);
      const aStill = tickPlayer(tk2, a.reply.playerId);
      assert.ok(aStill.distance > aAfter.distance, '移除 B 后 A 继续比赛');
      assert.equal(aStill.finished, false, '此时 A 尚未冲线'); assert.equal(aStill.finishTimeMs, null);
      // host:reset → 大厅只保留仍在线的 A；mode 保留、数据与历史重置
      mark = host.mark();
      host.send({ type: 'host:reset' });
      const lobby = await host.waitState((s) => s.phase === 'lobby', { from: mark, timeout: 1500, label: 'reset to lobby' });
      assertLobbyState(lobby.state, { round, players: 1, label: 'reset to lobby' });
      assert.equal(lobby.state.players[0].id, a.reply.playerId);
      assert.equal(lobby.state.players[0].name, '重连甲');
      assert.equal(lobby.state.players[0].mode, 'tap', 'reset 后 A 的 mode 保留');
      assertStatePlayerReset(lobby.state.players[0], { mode: 'tap', label: 'reset player' });
    } finally {
      for (const d of drivers) d.stop();
      await pool.closeAll();
    }
  });
}, { timeoutMs: 45000 });

// ===========================================================================
// 9. HTTPS 启动 + wss 连接（临时 CERT_DIR + rejectUnauthorized:false）
// ===========================================================================
suite.test('HTTPS + wss：临时 CERT_DIR 自签证书、HTTPS join-info/页面、wss 握手/模式切换/广播（v0.1.2 字段）、默认校验拒绝自签', async () => {
  const [port, httpsPort] = await findFreePorts(18983, 2);
  const certDir = makeTempDir('cert');
  try {
    await withServer({ name: 'https', port, httpsPort, noHttps: false, certDir, healthTimeoutMs: 40000 }, async (srv) => {
      assert.equal(srv.health.httpsEnabled, true);
      assert.equal(srv.health.phase, 'lobby');
      for (const f of ['dev-key.pem', 'dev-cert.pem', 'dev-meta.json']) {
        assert.ok(fs.existsSync(path.join(certDir, f)), `证书文件 ${f} 应生成在临时 CERT_DIR`);
      }
      const meta = JSON.parse(fs.readFileSync(path.join(certDir, 'dev-meta.json'), 'utf8'));
      assert.ok(Array.isArray(meta.hosts) && meta.hosts.includes('127.0.0.1') && meta.hosts.includes('localhost'));

      for (const p of ['/screen', '/play']) {
        const res = await rawRequest({ protocol: 'https:', port: httpsPort, path: p, timeout: 8000 });
        assert.equal(res.status, 200, `https ${p}`);
        assert.match(res.headers['content-type'], /text\/html/);
        assert.ok(res.body.length > 500, `https ${p} 应返回非空页面`);
      }
      const hi = await getJson(httpsPort, '/api/join-info', { protocol: 'https:', timeout: 8000 });
      assert.equal(hi.status, 200);
      const j = hi.json;
      assert.equal(j.room, 'MAIN'); assert.equal(j.httpsEnabled, true); assert.equal(j.httpsPort, httpsPort); assert.equal(j.httpPort, port); assert.equal(j.secureJoin, true);
      assert.equal(j.joinUrlHttps, `https://${j.preferredHost}:${httpsPort}/play`);
      assert.equal(j.joinUrlHttp, `http://${j.preferredHost}:${port}/play`);
      assert.equal(j.joinUrl, j.joinUrlHttps, '启用 HTTPS 时 joinUrl 首选 https');
      assert.ok(j.qrDataUrl.startsWith('data:image/png;base64,'));
      const png = Buffer.from(j.qrDataUrl.split(',')[1], 'base64');
      assert.equal(png.subarray(0, 8).toString('hex'), PNG_SIG);
      const hj = await getJson(port, '/api/join-info');
      assert.equal(hj.json.joinUrl, j.joinUrl); assert.equal(hj.json.secureJoin, true); assert.equal(hj.json.httpsEnabled, true);

      const pool = makePool();
      try {
        const wssHost = await pool.connect(wsUrl(httpsPort, { https: true }));
        const welcome = await wssHost.waitType('welcome');
        assert.deepEqual(Object.keys(welcome.config).sort(), CONFIG_KEYS, 'wss welcome.config 字段集合应为 v0.1.2 契约');
        for (const [k, v] of Object.entries(EXPECTED_CONFIG)) assert.deepEqual(welcome.config[k], v, `wss welcome.config.${k}`);
        for (const oldKey of LEGACY_CONFIG_KEYS) assert.equal(Object.prototype.hasOwnProperty.call(welcome.config, oldKey), false, `wss config 不应包含旧字段 ${oldKey}`);
        assert.deepEqual(welcome.state, { room: 'MAIN', phase: 'lobby', round: 0, phaseEndsAt: null, elapsedMs: 0, closing: false, players: [] });
        const hostMark = wssHost.mark();
        wssHost.send({ type: 'screen:hello' });
        await wssHost.waitState(() => true, { from: hostMark, label: 'wss host hello' });

        const wssPlayer = await pool.connect(wsUrl(httpsPort, { https: true }));
        await wssPlayer.waitType('welcome');
        const pMark = wssPlayer.mark();
        wssPlayer.send({ type: 'player:join', name: '安全玩家', clientId: 'qa-wss-0001' });
        const rep = await wssPlayer.waitFor((m) => m.type === 'player:joined' || m.type === 'error', { from: pMark, label: 'wss join' });
        assert.equal(rep.type, 'player:joined', JSON.stringify(rep));
        assert.equal(rep.lane, 0);
        const stMsg = await wssHost.waitState((s) => s.players.length === 1, { from: pMark, label: 'wss state broadcast' });
        assertStateEnvelope(stMsg.state, 'wss state');
        const wp = stMsg.state.players[0];
        assertStatePlayerReset(wp, { mode: 'tap', label: 'wss player' });
        assert.equal(wp.name, '安全玩家'); assert.equal(wp.lane, 0); assert.equal(wp.color, EXPECTED_CONFIG.laneColors[0]);
        assert.equal('tapRate' in wp, false); assert.equal('shake' in wp, false);

        // wss 上模式切换：tap → shake 广播 state
        const modeMark = wssHost.mark();
        sendMode(wssPlayer, 'shake');
        const modeState = await wssHost.waitState((s) => byId(s.players, wp.id)?.mode === 'shake', { from: modeMark, label: 'wss mode -> shake' });
        const wsp = byId(modeState.state.players, wp.id);
        assertNoHistory(wsp, 'wss player after mode switch');
        assert.equal(wsp.rate, 0); assert.equal(wsp.speed, 0);
        // wss 上无效 mode → BAD_MESSAGE
        await expectError(wssPlayer, () => sendMode(wssPlayer, 'TAP'), 'BAD_MESSAGE');
        // wss 上角色互斥同样生效
        await expectError(wssHost, () => wssHost.send({ type: 'player:join', name: '主持兼选手', clientId: 'qa-wss-0002' }), 'BAD_MESSAGE');
        await expectError(wssPlayer, () => wssPlayer.send({ type: 'screen:hello' }), 'BAD_MESSAGE');
        const pingMark = wssPlayer.mark();
        wssPlayer.send({ type: 'ping', t: 42 });
        const pong = await wssPlayer.waitType('pong', { from: pingMark });
        assert.equal(pong.t, 42);

        // 通过 HTTP 端口的普通 ws 连接共享同一个房间（看到同一玩家与 shake 模式）
        const wsHost = await pool.connect(wsUrl(port));
        const wsMark = wsHost.mark();
        wsHost.send({ type: 'screen:hello' });
        const wsState = await wsHost.waitState(() => true, { from: wsMark, label: 'ws host state' });
        assert.equal(wsState.state.players.length, 1);
        assert.equal(wsState.state.players[0].name, '安全玩家');
        assert.equal(wsState.state.players[0].mode, 'shake');
        assert.equal(wsState.state.players[0].connected, true);
      } finally {
        await pool.closeAll();
      }

      const untrusted = new TestClient(wsUrl(httpsPort, { https: true }), { rejectUnauthorized: true });
      await assert.rejects(untrusted.opened, (err) => !!err, '自签证书在默认校验下应握手失败');
      await untrusted.close().catch(() => null);
    });
  } finally {
    removeDirSafe(certDir);
  }
}, { timeoutMs: 45000 });

// ===========================================================================
// 10. 全部在线玩家都冲线 → 第 2 名冲线后立即结束（不等满 5 秒收尾窗口）
// ===========================================================================
suite.test('全员冲线提前结束：tap 玩家与 shake 玩家都能冲线，第 2 名（shake）冲线后立即进入 finished（不等满收尾窗口），历史/统计正确', async () => {
  const [port] = await findFreePorts(18988, 1);
  await withServer({ name: 'all-finish', port, noHttps: true }, async () => {
    const pool = makePool();
    const url = wsUrl(port);
    const drivers = [];
    try {
      const host = await pool.connect(url);
      host.send({ type: 'screen:hello' });
      await host.waitState(() => true, { label: 'host hello' });
      // A：tap 10 次/秒（tap 满速 8，饱和 → 约 23.8s 冲线，触发 closing）
      // B：shake 6 次/秒（窗口量化下平均 target≈0.94 → 约 25s 冲线，仍在收尾窗口内）
      const defs = [
        { key: 'A', name: '先到阿快', mode: 'tap', clientId: 'qa-allfin-A-01', drv: { rate: 10, mode: 'events' } },
        { key: 'B', name: '后到阿稳', mode: 'shake', clientId: 'qa-allfin-B-01', drv: { rate: 6, mode: 'events' } },
      ];
      const P = {};
      for (const d of defs) {
        const j = await joinOk(pool, url, d.name, d.clientId);
        P[d.key] = { ...d, client: j.client, id: j.reply.playerId, lane: j.reply.lane };
      }
      let mark = host.mark();
      sendMode(P.B.client, 'shake');
      await host.waitState((s) => byId(s.players, P.B.id)?.mode === 'shake', { from: mark, label: 'B mode -> shake' });
      const joined = await snapshot(host);
      assertLobbyState(joined, { round: 0, players: 2 });
      assert.deepEqual(joined.players.map((p) => p.mode), ['tap', 'shake']);
      const startMark = host.mark();
      host.send({ type: 'host:start' });
      const racing = await host.waitState((s) => s.phase === 'racing', { from: startMark, timeout: 5000, label: 'racing' });
      const raceDeadline0 = racing.state.phaseEndsAt;
      const raceStart = raceDeadline0 - 30000;
      const round = racing.state.round;
      assert.equal(racing.state.closing, false);
      assert.deepEqual(racing.state.players.map((p) => p.mode), ['tap', 'shake']);
      for (const p of racing.state.players) { assertNoHistory(p, 'racing start player'); assert.equal(p.rate, 0); }
      for (const key of Object.keys(P)) {
        P[key].driver = eventDriver(P[key].client, P[key].drv);
        drivers.push(P[key].driver);
        P[key].driver.start();
      }
      // A 先冲线 → closing=true，收尾截止 = min(30s, A 冲线时刻 + 5s)
      const closingMsg = await host.waitState((s) => s.phase === 'racing' && s.closing === true, { from: startMark, timeout: 28000, label: 'closing state (A finished)' });
      const closingIdx = host.messages.indexOf(closingMsg);
      const cs = closingMsg.state;
      assert.equal(cs.closing, true);
      const cA = byId(cs.players, P.A.id), cB = byId(cs.players, P.B.id);
      assertNoHistory(cA, 'closing A'); assertNoHistory(cB, 'closing B');
      assert.equal(cA.finished, true); assert.equal(cB.finished, false); assert.equal(cB.finishTimeMs, null);
      const tA = cA.finishTimeMs;
      assert.ok(Number.isInteger(tA) && tA >= 22000 && tA <= 26200, `A 应在约 24s 冲线: ${tA}`);
      assert.equal(cA.mode, 'tap'); assert.equal(cA.rank, 1); assert.equal(cA.distance, 200); assert.equal(cA.rate, 0);
      assert.equal(cB.mode, 'shake'); assert.equal(cB.rank, 2); assert.ok(cB.rate > 3 && cB.rate <= 6, `B 在 closing state 中 rate 应 3..6: ${cB.rate}`);
      const expectedEnd = Math.min(raceDeadline0, raceStart + tA + 5000);
      const windowEndMs = expectedEnd - raceStart;
      assert.equal(Number.isInteger(cs.phaseEndsAt), true, `closing phaseEndsAt 应为整数毫秒: ${cs.phaseEndsAt}`);
      assert.ok(Math.abs(cs.phaseEndsAt - expectedEnd) <= 1, `收尾截止应≈A 冲线 + 5s: ${cs.phaseEndsAt} vs ${expectedEnd}`);
      assert.ok(expectedEnd < raceDeadline0 - 500, '本局收尾窗口应早于 30s 截止');
      const closingAtMs = closingMsg.serverTime - raceStart;
      assert.ok(closingAtMs >= tA - 5 && closingAtMs <= tA + 250, `closing state 广播时刻应≈A 冲线时刻: ${closingAtMs} vs ${tA}`);
      P.A.driver.stop();
      // 两人都在线：B（shake）冲线后应立即结束，不等待收尾窗口到期
      const finishedMsg = await host.waitState((s) => s.phase === 'finished', { from: closingIdx, timeout: 8000, label: 'finished immediately after B (2nd) finishes' });
      for (const d of drivers) d.stop();
      const finishedIdx = host.messages.indexOf(finishedMsg);
      const fs = finishedMsg.state;
      assertStateEnvelope(fs, 'all-finish finished state');
      assert.equal(fs.phase, 'finished'); assert.equal(fs.round, round); assert.equal(fs.closing, false); assert.equal(fs.elapsedMs, 0);
      assert.ok(fs.phaseEndsAt - finishedMsg.serverTime >= 9800 && fs.phaseEndsAt - finishedMsg.serverTime <= 10010, `结果展示应为 10 秒: ${fs.phaseEndsAt - finishedMsg.serverTime}ms`);
      assert.equal(fs.players.length, 2);
      assert.deepEqual(fs.players.map((p) => p.id), [P.A.id, P.B.id]);
      for (const p of fs.players) {
        assertStatePlayerShape(p, 'all-finish player');
        assert.equal(p.finished, true, '两名在线玩家都应真正冲线');
        assert.equal(p.distance, 200); assert.equal(p.rate, 0, 'finished state 中 rate 必须为 0'); assert.equal(p.speed, 0); assert.equal(p.connected, true);
      }
      const fA = byId(fs.players, P.A.id), fB = byId(fs.players, P.B.id);
      const tB = fB.finishTimeMs;
      assert.equal(fA.finished, true); assert.equal(fA.finishTimeMs, tA); assert.equal(fA.rank, 1); assert.equal(fA.mode, 'tap');
      assert.equal(fB.mode, 'shake'); assert.equal(fB.rank, 2);
      assert.ok(Number.isInteger(tB) && tB > tA, `B 冲线用时应大于 A 且为整数: A=${tA} B=${tB}`);
      assert.ok(tB < windowEndMs - 200, `B 应在收尾窗口到期前冲线: B=${tB}, 窗口到期=${Math.round(windowEndMs)}`);
      const finishAtMs = finishedMsg.serverTime - raceStart;
      assert.ok(finishAtMs >= tB - 5 && finishAtMs <= tB + 250, `全部在线玩家冲线应立即结束：结束时刻应≈B 冲线时刻 ${tB}，实际 ${Math.round(finishAtMs)}（收尾窗口到期在 ${Math.round(windowEndMs)}）`);
      assert.ok(finishedMsg.serverTime < expectedEnd - 200, `不得等到收尾窗口到期才结束: serverTime=${finishedMsg.serverTime}, expectedEnd=${expectedEnd}`);

      // rateHistory/avgRate/peakRate：两名冲线者
      const fullRates = EXPECTED_CONFIG.modeFullRates;
      assertFinishedHistory(fA, fullRates, { finishTimeMs: tA, label: 'A(先到阿快/tap)' });
      assertFinishedHistory(fB, fullRates, { finishTimeMs: tB, label: 'B(后到阿稳/shake)' });
      assert.ok(fA.rateHistory.length >= 23 && fA.rateHistory.length <= 27, `A 采样点应约 24 个: ${fA.rateHistory.length}`);
      assert.ok(fB.rateHistory.length >= 24 && fB.rateHistory.length <= 29, `B 采样点应约 26 个: ${fB.rateHistory.length}`);
      assert.ok(fA.avgRate >= 6.0 && fA.avgRate <= 8.0001, `A avgRate 应接近 tap 满速: ${fA.avgRate}`);
      assert.ok(fA.peakRate >= 6.5 && fA.peakRate <= 8.0001, `A peakRate 应接近 8: ${fA.peakRate}`);
      assert.ok(fB.avgRate >= 4.3 && fB.avgRate <= 6.0001, `B avgRate 应在 4.3~6: ${fB.avgRate}`);
      assert.ok(fB.peakRate >= 4.5 && fB.peakRate <= 6.0001, `B peakRate 应在 4.5~6: ${fB.peakRate}`);
      const aLast = fA.rateHistory[fA.rateHistory.length - 1]; const bLast = fB.rateHistory[fB.rateHistory.length - 1];
      assert.ok(aLast.t <= tA && (aLast.t === tA || tA - aLast.t < 250), `A 最后采样应≈冲线时刻: last.t=${aLast.t} tA=${tA}`);
      assert.ok(bLast.t <= tB && (bLast.t === tB || tB - bLast.t < 250), `B 最后采样应≈冲线时刻: last.t=${bLast.t} tB=${tB}`);
      assert.ok(fA.rateHistory.every((s) => s.t <= tA) && fB.rateHistory.every((s) => s.t <= tB), '冲线后不得继续采样');

      // 收尾期 tick：A 已 finished、rate=0；B 始终未 finished（B 冲线那一 tick 直接进入 finished，不再有 racing tick）
      // 注：本用例 B 为 shake 6 次/秒，约在 A 冲线后 1.1~1.4s 于收尾窗口内冲线，收尾期 tick 数约 23~40 个（取决于 tick 粒度），阈值取 >12。
      const closingTicks = host.ticks(closingIdx + 1, finishedIdx);
      assert.ok(closingTicks.length > 12, `收尾期应有持续 racing tick（B 冲线前）: ${closingTicks.length}`);
      assert.ok(closingTicks.every((t) => t.phase === 'racing' && t.closing === true && t.phaseEndsAt === cs.phaseEndsAt), '收尾期 tick 应持续 closing=true 且 phaseEndsAt 不变');
      assert.ok(closingTicks.every((t) => {
        const a = tickPlayer(t, P.A.id); const b = tickPlayer(t, P.B.id);
        return a.finished === true && a.finishTimeMs === tA && a.rank === 1 && a.rate === 0 && a.speed === 0 && a.mode === 'tap'
          && b.finished === false && b.finishTimeMs === null && b.rank === 2 && b.mode === 'shake' && b.rate >= 0 && b.rate <= 6;
      }), 'B 冲线前所有 racing tick：A 已 finished 且 rate=0；B 仍未 finished');
      assert.ok(closingTicks.some((t) => tickPlayer(t, P.B.id).rate > 2 && tickPlayer(t, P.B.id).speed > 0.5), '收尾期 B 仍在奔跑（rate>2、speed>0.5）');
      const lastTick = closingTicks[closingTicks.length - 1];
      assert.ok(lastTick.serverTime - raceStart < windowEndMs - 100, '最后一个 racing tick 应早于收尾窗口到期');
      assert.ok(tickPlayer(lastTick, P.B.id).speed > 0.5, 'B 冲线前应保持奔跑速度');
      assert.ok(finishedMsg.serverTime - lastTick.serverTime <= 200, `B 冲线后应在下一轮循环立即结束（最后 racing tick 到 finished 的间隔）: ${finishedMsg.serverTime - lastTick.serverTime}ms`);

      // 清理：host:reset 保留 round/玩家/mode 并重置；随后可开下一轮（mode 保留）
      const rm = host.mark();
      host.send({ type: 'host:reset' });
      const lobby = await host.waitState((s) => s.phase === 'lobby', { from: rm, timeout: 1500, label: 'reset after all-finish race' });
      assertLobbyState(lobby.state, { round, players: 2, label: 'reset after all-finish' });
      assert.deepEqual(lobby.state.players.map((p) => p.id), [P.A.id, P.B.id]);
      assert.deepEqual(lobby.state.players.map((p) => p.mode), ['tap', 'shake'], 'reset 后 mode 保留');
      assertStatePlayerReset(lobby.state.players[0], { mode: 'tap', label: 'all-finish reset A' });
      assertStatePlayerReset(lobby.state.players[1], { mode: 'shake', label: 'all-finish reset B' });
      const nm = host.mark();
      host.send({ type: 'host:start' });
      const nextCd = await host.waitState((s) => s.phase === 'countdown' && s.round === round + 1, { from: nm, timeout: 1500, label: 'next round countdown' });
      assert.deepEqual(nextCd.state.players.map((p) => p.mode), ['tap', 'shake'], '下一轮保留上一轮 mode');
      for (const p of nextCd.state.players) { assertNoHistory(p, 'next round player'); assert.equal(p.finished, false); assert.equal(p.finishTimeMs, null); }
      const rm2 = host.mark();
      host.send({ type: 'host:reset' });
      const backLobby = await host.waitState((s) => s.phase === 'lobby' && s.round === round + 1, { from: rm2, timeout: 1500, label: 'reset round 2' });
      assert.deepEqual(backLobby.state.players.map((p) => p.mode), ['tap', 'shake'], 'host:reset 后 mode 保留');
    } finally {
      for (const d of drivers) d.stop();
      await pool.closeAll();
    }
  });
}, { timeoutMs: 50000 });

// ===========================================================================
const summary = await suite.run();
process.exitCode = summary.failed > 0 ? 1 : 0;
