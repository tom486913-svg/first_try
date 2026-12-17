// tests/protocol.test.mjs — 协议 / 服务端自动化验收（v0.1.1：连点为主 + 摇一摇加成 + 混合冲线/距离结算）
// 运行：node tests/protocol.test.mjs        独立端口 18920–18999，自起自停 server.js，不占用 8080/8443
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createSuite, sleep, waitUntil, installSignalCleanup } from './helpers/harness.mjs';
import { startServer, makeTempDir, removeDirSafe, ROOT } from './helpers/server.mjs';
import { rawRequest, getJson } from './helpers/http.mjs';
import { TestClient, wsUrl } from './helpers/client.mjs';
import { findFreePorts } from './helpers/ports.mjs';

const CONTRACT_VERSION = 'v0.1.1';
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
  tapRateCap: 8,
  tapWindowMs: 750,
  shakeBonusFactor: 0.55,
};
const STATE_KEYS = ['closing', 'elapsedMs', 'phase', 'phaseEndsAt', 'players', 'room', 'round'];
const TICK_KEYS = ['closing', 'elapsedMs', 'phase', 'phaseEndsAt', 'players', 'remainingMs', 'serverTime', 'type'];
const STATE_PLAYER_KEYS = ['color', 'connected', 'distance', 'finishTimeMs', 'finished', 'id', 'lane', 'name', 'rank', 'shake', 'speed', 'tapRate'];
const TICK_PLAYER_KEYS = ['distance', 'finishTimeMs', 'finished', 'id', 'rank', 'shake', 'speed', 'tapRate'];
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
function byId(players, id) {
  return players.find((p) => p.id === id) || null;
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
/** state.players[i] 字段集合：新字段齐全且旧 button 字段已删除 */
function assertStatePlayerShape(p, label = 'state.player') {
  assert.deepEqual(Object.keys(p).sort(), STATE_PLAYER_KEYS, `${label} 字段集合应为 ${CONTRACT_VERSION} 契约（含 tapRate/finishTimeMs，无 button）`);
}
function assertTickPlayerShape(p, label = 'tick.player') {
  assert.deepEqual(Object.keys(p).sort(), TICK_PLAYER_KEYS, `${label} 字段集合应为 ${CONTRACT_VERSION} 契约`);
}
function assertStatePlayerReset(p, label = 'player') {
  assertStatePlayerShape(p, label);
  assert.equal(p.connected, true, `${label}.connected`);
  assert.equal(p.distance, 0, `${label}.distance 应重置为 0`);
  assert.equal(p.speed, 0, `${label}.speed 应重置为 0`);
  assert.equal(p.finished, false, `${label}.finished 应重置为 false`);
  assert.equal(p.finishTimeMs, null, `${label}.finishTimeMs 应重置为 null`);
  assert.equal(p.rank, 0, `${label}.rank 应重置为 0`);
  assert.equal(p.tapRate, 0, `${label}.tapRate 应重置为 0`);
  assert.equal(p.shake, 0, `${label}.shake 应重置为 0`);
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

// ---------------------------------------------------------------------------
// v0.1.1 连点驱动：真实 20Hz 定时器，按真实时间累积 taps（独立于定时器漂移）
//   mode 'taps'   : 每个控制包携带自上一包以来按真实时间应新增的点击数（rate 次/秒）
//   mode 'empty'  : 20Hz 只发 taps=0, shake=st.shake 的空包（不点击）
//   mode 'legacy' : 20Hz 只发旧协议 {button:true, shake:0}（不含 taps）
//   mode 'silent' : 不发任何控制包
// ---------------------------------------------------------------------------
function clicker(client, { rate = 0, shake = 0, mode = 'taps', intervalMs = 50 } = {}) {
  const st = { rate, shake, mode, acc: 0, last: 0, timer: null, packets: 0, tapsSent: 0, startedAt: 0 };
  const sendTick = () => {
    if (!client.isOpen()) return;
    const now = Date.now();
    st.packets += 1;
    if (st.mode === 'silent') { st.last = now; return; }
    if (st.mode === 'empty') { client.sendSilent({ type: 'player:control', taps: 0, shake: st.shake }); return; }
    if (st.mode === 'legacy') { client.sendSilent({ type: 'player:control', button: true, shake: 0 }); return; }
    const dt = Math.max(0, now - st.last);
    st.last = now;
    st.acc += (dt / 1000) * st.rate;
    const due = Math.floor(st.acc + 1e-9);
    const taps = Math.max(0, Math.min(12, due));
    st.acc -= due;
    st.tapsSent += taps;
    client.sendSilent({ type: 'player:control', taps, shake: st.shake });
  };
  st.start = () => {
    if (st.timer) return st;
    st.last = Date.now();
    st.acc = 0;
    st.startedAt = st.last;
    st.timer = setInterval(sendTick, intervalMs);
    return st;
  };
  st.stop = () => { if (st.timer) { clearInterval(st.timer); st.timer = null; } };
  st.setMode = (mode, next = {}) => {
    if (typeof next.shake === 'number') st.shake = next.shake;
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
    // 大屏页面（/、/screen、/screen/）：不依赖具体 UI 版本，只要求 200 + text/html + 非空
    for (const p of ['/', '/screen', '/screen/']) {
      const res = await rawRequest({ port, path: p });
      assert.equal(res.status, 200, `${p} status`);
      assert.match(res.headers['content-type'], /text\/html/);
      assert.ok(res.body.length > 500, `${p} 应返回大屏页面 HTML（实际 ${res.body.length} 字节）`);
      assert.equal(res.headers['x-content-type-options'], 'nosniff');
      assert.ok(!res.body.includes('createServer('), '页面响应不得泄露 server.js');
    }
    // 手机页面
    for (const p of ['/play', '/play/']) {
      const res = await rawRequest({ port, path: p });
      assert.equal(res.status, 200, `${p} status`);
      assert.match(res.headers['content-type'], /text\/html/);
      assert.ok(res.body.length > 500, `${p} 应返回手机控制器页面 HTML（实际 ${res.body.length} 字节）`);
    }
    // HEAD
    const head = await rawRequest({ port, path: '/screen', method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.body, '');
    assert.ok(Number(head.headers['content-length']) > 500, 'HEAD 应带 Content-Length');
    const headApi = await rawRequest({ port, path: '/api/health', method: 'HEAD' });
    assert.equal(headApi.status, 200);
    assert.equal(headApi.body, '');
    assert.match(headApi.headers['content-type'], /application\/json/);

    // /api/health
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

    // /api/join-info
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

    // 静态资源：枚举 public/ 下当前所有实际文件（不依赖具体 UI 文件名/ID）；若测试期间文件正被 UI 子代理重写则跳过该文件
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
      if (urlPath === '/screen.html' || urlPath === '/play.html') continue; // 页面另有路由校验
      // UI 子代理可能正在并发重写 public/：读不到或前后两次读取不一致时跳过该文件，不当作服务端失败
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

    // 404 / favicon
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

    // 405：非 GET/HEAD 一律 405 + Allow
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

    // 路径穿越 / 编码绕过：不得返回 public 之外的文件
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
// 2. WS 基础：welcome/config 新字段 / ping-pong / 畸形与未知消息 / 角色互斥 / 错误码 / 连续控制包
// ===========================================================================
suite.test('WS 基础：welcome/config（v0.1.1 新字段）、ping-pong、畸形与未知消息 BAD_MESSAGE、角色互斥、错误码、连续控制包不崩溃', async () => {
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
      // config：v0.1.1 新增字段与既有字段完整、取值与协议一致
      for (const [k, v] of Object.entries(EXPECTED_CONFIG)) assert.deepEqual(welcome.config[k], v, `welcome.config.${k}`);
      assert.equal(welcome.config.finishWindowMs, 5000);
      assert.equal(welcome.config.tapRateCap, 8);
      assert.equal(welcome.config.tapWindowMs, 750);
      assert.equal(welcome.config.shakeBonusFactor, 0.55);
      assert.equal(welcome.config.raceDistanceM, 200);
      assert.equal(welcome.config.maxSpeedMps, 8.5);
      // state：v0.1.1 新信封字段（elapsedMs/closing）且初始 state 精确
      assertStateEnvelope(welcome.state, 'welcome.state');
      assert.deepEqual(welcome.state, { room: 'MAIN', phase: 'lobby', round: 0, phaseEndsAt: null, elapsedMs: 0, closing: false, players: [] });

      // ping / pong（t 原样回传，支持数字、字符串、缺省）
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
      // 注意：player:control 是合法消息类型（未加入时回 NOT_JOINED，不在此列）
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
      await expectError(c, () => c.send({ type: 'player:control', taps: 1, shake: 0 }), 'NOT_JOINED');
      await expectError(c, () => c.send({ type: 'player:control', button: true, shake: 0 }), 'NOT_JOINED');
      await expectError(c, () => c.send({ type: 'player:leave' }), 'NOT_JOINED');

      // 大屏身份（observer）：screen:hello 正常；与玩家身份互斥
      const observer = await pool.connect(url);
      let om = observer.mark();
      observer.send({ type: 'screen:hello' });
      let os = await observer.waitState(() => true, { from: om, label: 'screen hello state' });
      assertLobbyState(os.state, { round: 0, players: 0, label: 'screen hello' });
      // 大屏连接再发 player:join → BAD_MESSAGE（即使房间为空）
      await expectError(observer, () => observer.send({ type: 'player:join', name: '主持兼选手', clientId: 'rolecheck-0001' }), 'BAD_MESSAGE');
      // 仍然是大屏身份：重复 screen:hello 允许
      om = observer.mark();
      observer.send({ type: 'screen:hello' });
      os = await observer.waitState(() => true, { from: om, label: 'screen hello again' });
      assertLobbyState(os.state, { round: 0, players: 0 });
      // 空房间 host:start → CANNOT_START，且 observer 未被误加入为玩家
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

      // 合法加入：8 位 clientId 边界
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

      // 已加入连接：角色互斥（不能声明大屏）、不能重复加入、不能发主持人指令
      await expectError(c, () => c.send({ type: 'screen:hello' }), 'BAD_MESSAGE');
      await expectError(c, () => c.send({ type: 'player:join', name: 'second', clientId: 'qa-client-0002' }), 'BAD_MESSAGE');
      await expectError(c, () => c.send({ type: 'host:start' }), 'HOST_ONLY');

      // 大厅阶段的控制包（新/旧格式）被静默忽略：不回错误、不改变玩家状态
      mark = c.mark();
      c.send({ type: 'player:control', taps: 12, shake: 1 });
      c.send({ type: 'player:control', button: true, shake: 0.9 });
      await sleep(150);
      assert.equal(c.messages.slice(mark).filter((m) => m.type === 'error').length, 0, '大厅控制包不应报错');
      let obsState = await snapshot(observer);
      assertStateEnvelope(obsState, 'lobby snapshot');
      assert.equal(obsState.players.length, 1);
      const lp = obsState.players[0];
      assertStatePlayerShape(lp, 'lobby player');
      assert.equal(lp.id, firstPid);
      assert.equal(lp.name, 'q');
      assert.equal(lp.connected, true);
      assert.equal(lp.distance, 0);
      assert.equal(lp.speed, 0);
      assert.equal(lp.finished, false);
      assert.equal(lp.finishTimeMs, null);
      assert.equal(lp.rank, 0);
      assert.equal(lp.tapRate, 0, '大厅控制包不应产生 tapRate');
      assert.equal(lp.shake, 0, '大厅控制包不应改变 shake');
      assert.equal('button' in lp, false, 'v0.1.1 state 玩家不再有 button 字段');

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

      // 连续控制包（250 条突发，新旧格式混合）：服务端不崩溃、连接不断、控制包不回报错
      const spam = await pool.connect(url);
      await joinOn(spam, '刷屏者', 'qa-spam-0001');
      for (let i = 0; i < 250; i += 1) {
        if (i % 5 === 0) spam.sendSilent({ type: 'player:control', button: true, shake: 0.5 });
        else spam.sendSilent({ type: 'player:control', taps: i % 13, shake: (i % 11) / 10 });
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
suite.test('大厅：8 人加入（新玩家字段）、第 9 人 ROOM_FULL、昵称清洗截断、退出补位、掉线移除、重连顶号', async () => {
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
        assertStatePlayerReset(listed, `lobby player #${i}`);
        assert.equal(listed.id, j.reply.playerId);
        assert.equal(listed.name, nameCases[i].expected);
        assert.equal(listed.lane, i);
        assert.equal(listed.color, EXPECTED_CONFIG.laneColors[i]);
      }
      // 8 人全量状态
      let st = await snapshot(host);
      assertLobbyState(st, { round: 0, players: 8 });
      assert.deepEqual(st.players.map((p) => p.id), joiners.map((j) => j.reply.playerId));
      assert.deepEqual(st.players.map((p) => p.lane), [0, 1, 2, 3, 4, 5, 6, 7]);
      assert.deepEqual(st.players.map((p) => p.name), nameCases.map((c) => c.expected));
      assert.deepEqual(st.players.map((p) => p.color), EXPECTED_CONFIG.laneColors);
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
      // 已退出连接的控制/退出 → NOT_JOINED
      await expectError(p3.client, () => p3.client.send({ type: 'player:control', taps: 1, shake: 0 }), 'NOT_JOINED');
      await expectError(p3.client, () => p3.client.send({ type: 'player:leave' }), 'NOT_JOINED');

      // 新人补位：占用最小空 lane（3）
      mark = host.mark();
      const lateRep = await joinOn(late, '补位者', 'qa-lobby-0009');
      assert.equal(lateRep.lane, 3);
      assert.equal(lateRep.color, EXPECTED_CONFIG.laneColors[3]);
      st = (await host.waitState((s) => s.players.length === 8, { from: mark, label: 'late joined' })).state;
      assert.equal(byId(st.players, lateRep.playerId).lane, 3);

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

      // 顶号：新连接使用已有 clientId（lane 5 玩家）→ 恢复原玩家（含状态字段），旧连接 4001 被替换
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
      assertStatePlayerReset(p5now, 'takeover player');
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
// 4. 主持人权限 / CANNOT_START / 倒计时锁定 / host:reset / 无人倒计时回大厅
// ===========================================================================
suite.test('主持人权限、CANNOT_START、倒计时锁定、host:reset 与倒计时无人自动回大厅（v0.1.1 字段）', async () => {
  const [port] = await findFreePorts(18941, 1);
  await withServer({ name: 'host', port, noHttps: true }, async () => {
    const pool = makePool();
    const url = wsUrl(port);
    const drivers = [];
    try {
      const host = await pool.connect(url);
      host.send({ type: 'screen:hello' });
      const hello = await host.waitState(() => true, { label: 'host hello' });
      assertLobbyState(hello.state, { round: 0, players: 0 });

      // 大厅无人时启动 → CANNOT_START
      await expectError(host, () => host.send({ type: 'host:start' }), 'CANNOT_START');
      let st = await snapshot(host);
      assertLobbyState(st, { round: 0, players: 0, label: 'after CANNOT_START' });

      // 两名玩家加入
      let mark = host.mark();
      const a = await joinOk(pool, url, '甲', 'qa-host-0001');
      const b = await joinOk(pool, url, '乙', 'qa-host-0002');
      await host.waitState((s) => s.players.length === 2, { from: mark, label: '2 players' });
      assert.equal(a.reply.lane, 0);
      assert.equal(b.reply.lane, 1);

      // 非大屏身份发送主持人指令 → HOST_ONLY，状态不变
      await expectError(a.client, () => a.client.send({ type: 'host:start' }), 'HOST_ONLY');
      await expectError(a.client, () => a.client.send({ type: 'host:reset' }), 'HOST_ONLY');
      await expectError(b.client, () => b.client.send({ type: 'host:start' }), 'HOST_ONLY');
      st = await snapshot(host);
      assertLobbyState(st, { round: 0, players: 2, label: 'after HOST_ONLY attempts' });

      // 大屏开始 → countdown（round+1，phaseEndsAt ≈ now+3000）
      mark = host.mark();
      const beforeStart = Date.now();
      host.send({ type: 'host:start' });
      const cd = await host.waitState((s) => s.phase === 'countdown', { from: mark, label: 'countdown' });
      st = cd.state;
      assertStateEnvelope(st, 'countdown state');
      assert.equal(st.phase, 'countdown');
      assert.equal(st.round, 1);
      assert.equal(st.elapsedMs, 0);
      assert.equal(st.closing, false);
      assert.equal(st.players.length, 2);
      assert.ok(st.phaseEndsAt >= beforeStart + 2500 && st.phaseEndsAt <= Date.now() + 3200, `phaseEndsAt≈now+3000 (${st.phaseEndsAt - beforeStart}ms after send)`);
      for (const p of st.players) {
        assertStatePlayerShape(p, 'countdown player');
        assert.equal(p.finished, false);
        assert.equal(p.finishTimeMs, null);
        assert.equal(p.distance, 0);
        assert.equal(p.speed, 0);
        assert.equal(p.rank, 0);
        assert.equal(p.tapRate, 0);
        assert.equal(p.shake, 0);
      }
      const cdTick = await host.waitTick((t) => t.phase === 'countdown', { from: mark, label: 'countdown tick', timeout: 1000 });
      assertTickEnvelope(cdTick, 'countdown tick');
      assert.equal(cdTick.closing, false);
      assert.equal(cdTick.elapsedMs, 0);
      assert.equal(cdTick.phaseEndsAt, st.phaseEndsAt, 'countdown tick.phaseEndsAt 应等于 state.phaseEndsAt');
      assert.ok(cdTick.remainingMs > 0 && cdTick.remainingMs <= 3000, `countdown remainingMs=${cdTick.remainingMs}`);
      assert.equal(cdTick.players.length, 2);
      for (const p of cdTick.players) {
        assertTickPlayerShape(p, 'countdown tick player');
        assert.equal(p.rank, 0, 'countdown 阶段 tick 的 rank 必须为 0');
        assert.equal(p.tapRate, 0);
        assert.equal(p.shake, 0);
        assert.equal(p.finished, false);
        assert.equal(p.finishTimeMs, null);
      }

      // 倒计时期间控制包被忽略（发送 taps=12, shake=1）
      a.client.send({ type: 'player:control', taps: 12, shake: 1 });
      await sleep(160);
      const latestCd = host.latestTick();
      assert.equal(latestCd.phase, 'countdown');
      const ta = tickPlayer(latestCd, a.reply.playerId);
      assert.equal(ta.tapRate, 0, '倒计时阶段控制包不应生效（tapRate=0）');
      assert.equal(ta.shake, 0, '倒计时阶段不应记录 shake');
      assert.equal(ta.speed, 0);
      assert.equal(ta.distance, 0);
      assert.equal(ta.rank, 0);

      // 倒计时期间新玩家加入 → ROOM_LOCKED
      const cConn = await pool.connect(url);
      await expectError(cConn, () => cConn.send({ type: 'player:join', name: '丙', clientId: 'qa-host-0003' }), 'ROOM_LOCKED');

      // 倒计时期间再次 host:start → CANNOT_START
      await expectError(host, () => host.send({ type: 'host:start' }), 'CANNOT_START');

      // 倒计时期间 host:reset → 立刻回大厅；round、玩家保留并重置
      mark = host.mark();
      host.send({ type: 'host:reset' });
      const reset1 = await host.waitState((s) => s.phase === 'lobby', { from: mark, timeout: 1500, label: 'reset during countdown' });
      assertLobbyState(reset1.state, { round: 1, players: 2, label: 'reset during countdown' });
      for (const p of reset1.state.players) assertStatePlayerReset(p, 'reset countdown player');

      // 回大厅后丙可以加入：占用最小空 lane（2）
      const repC = await joinOn(cConn, '丙', 'qa-host-0003');
      assert.equal(repC.lane, 2);

      // 再次开始 → 3 秒后自动进入 racing
      mark = host.mark();
      host.send({ type: 'host:start' });
      const cd2 = await host.waitState((s) => s.phase === 'countdown' && s.round === 2, { from: mark, label: 'countdown round 2' });
      assert.equal(cd2.state.players.length, 3);
      const racing = await host.waitState((s) => s.phase === 'racing', { from: mark, timeout: 5000, label: 'racing after countdown' });
      st = racing.state;
      assertStateEnvelope(st, 'racing state');
      assert.equal(st.phase, 'racing');
      assert.equal(st.round, 2);
      assert.equal(st.closing, false);
      assert.ok(st.elapsedMs >= 0 && st.elapsedMs <= 5, `刚开赛的 racing state elapsedMs 应≈0: ${st.elapsedMs}`);
      assert.ok(Math.abs(st.phaseEndsAt - (racing._recvAt + 30000)) <= 500, `racing phaseEndsAt ≈ recv+30000 (${st.phaseEndsAt - racing._recvAt}ms)`);
      const firstRaceTick = await host.waitTick((t) => t.phase === 'racing', { from: mark, label: 'first racing tick', timeout: 1000 });
      assertTickEnvelope(firstRaceTick, 'first racing tick');
      assert.equal(firstRaceTick.closing, false);
      assert.equal(firstRaceTick.elapsedMs, 0);
      assert.ok(firstRaceTick.remainingMs > 28000 && firstRaceTick.remainingMs <= 30000, `remainingMs=${firstRaceTick.remainingMs}`);
      assert.equal(firstRaceTick.phaseEndsAt, st.phaseEndsAt);
      for (const p of firstRaceTick.players) {
        assertTickPlayerShape(p, 'first racing tick player');
        assert.equal(p.distance, 0, 'racing 首个 tick 位移应为 0');
        assert.equal(p.finished, false);
        assert.equal(p.finishTimeMs, null);
        assert.equal(p.tapRate, 0);
        assert.equal(p.shake, 0);
      }
      assert.deepEqual(firstRaceTick.players.map((p) => p.rank), [1, 2, 3], 'racing 阶段从第一个 tick 起即为实时名次 1..N');

      // 比赛中连点生效：A 约 8 次/秒连点 1.2 秒后 speed>0.5、tapRate>3、distance 增加、实时第 1 名
      const tickMark = host.mark();
      const drv = clicker(a.client, { rate: 8, shake: 0 });
      drivers.push(drv);
      drv.start();
      await sleep(1200);
      drv.stop();
      const raceTicks = host.messages.slice(tickMark).filter((m) => m.type === 'tick' && m.phase === 'racing');
      assert.ok(raceTicks.length >= 15, `1.2 秒应有足够 racing tick: ${raceTicks.length}`);
      const runTick = raceTicks[raceTicks.length - 1];
      const pa = tickPlayer(runTick, a.reply.playerId);
      assertTickPlayerShape(pa, 'racing active player');
      assert.ok(pa.distance > 2, `A 位移应增加: ${pa.distance}`);
      assert.ok(pa.speed > 0.5 && pa.speed <= 1.0005, `A（8 次/秒）speed 应 >0.5: ${pa.speed}`);
      assert.ok(pa.tapRate > 3 && pa.tapRate <= 8, `A tapRate 应 >3: ${pa.tapRate}`);
      assert.equal(pa.finished, false);
      assert.equal(pa.finishTimeMs, null);
      assert.equal(pa.rank, 1, '领先者实时名次为 1');
      assert.ok(pa.shake === 0);
      const others = runTick.players.filter((p) => p.id !== a.reply.playerId);
      assert.deepEqual(others.map((p) => p.rank).sort(), [2, 3], '其余玩家实时名次 2/3');
      assert.ok(others.every((p) => p.distance === 0 && p.finished === false && p.finishTimeMs === null));

      // 比赛中 host:reset → 立刻回大厅；round、玩家保留并重置（含 finishTimeMs/tapRate 等新字段）
      mark = host.mark();
      host.send({ type: 'host:reset' });
      const reset2 = await host.waitState((s) => s.phase === 'lobby', { from: mark, timeout: 1500, label: 'reset during racing' });
      assertLobbyState(reset2.state, { round: 2, players: 3, label: 'reset during racing' });
      for (const p of reset2.state.players) assertStatePlayerReset(p, 'reset racing player');

      // 倒计时中所有玩家主动退出 → 立刻自动回大厅，round 保留
      mark = host.mark();
      host.send({ type: 'host:start' });
      await host.waitState((s) => s.phase === 'countdown' && s.round === 3, { from: mark, label: 'countdown round 3' });
      a.client.send({ type: 'player:leave' });
      await host.waitState((s) => s.phase === 'countdown' && s.players.length === 2, { from: mark, label: 'A left' });
      b.client.send({ type: 'player:leave' });
      await host.waitState((s) => s.phase === 'countdown' && s.players.length === 1, { from: mark, label: 'B left' });
      mark = host.mark();
      cConn.send({ type: 'player:leave' });
      const emptyLobby = await host.waitState((s) => s.phase === 'lobby' && s.players.length === 0, { from: mark, timeout: 1500, label: 'all left -> lobby' });
      assertLobbyState(emptyLobby.state, { round: 3, players: 0, label: 'all left -> lobby' });

      // 倒计时结束时无在线玩家 → 直接回大厅，并丢弃掉线玩家
      mark = host.mark();
      const d = await joinOk(pool, url, '丁', 'qa-host-0004');
      await host.waitState((s) => s.players.length === 1, { from: mark, label: 'D joined' });
      assert.equal(d.reply.lane, 0, '空大厅重新从 lane 0 开始');
      mark = host.mark();
      host.send({ type: 'host:start' });
      await host.waitState((s) => s.phase === 'countdown' && s.round === 4, { from: mark, label: 'countdown round 4' });
      const tDisc = Date.now();
      await d.client.terminate();
      const off = await host.waitState((s) => s.phase === 'countdown' && s.players.length === 1 && s.players[0].connected === false, { from: mark, timeout: 1500, label: 'D offline in countdown' });
      assert.equal(off.state.players[0].connected, false);
      assert.equal(off.state.players[0].finished, false);
      assert.equal(off.state.players[0].finishTimeMs, null);
      assert.equal(off.state.players[0].tapRate, 0);
      const back = await host.waitState((s) => s.phase === 'lobby', { from: mark, timeout: 4500, label: 'countdown empty -> lobby' });
      const elapsed = back._recvAt - tDisc;
      assert.ok(elapsed >= 2200 && elapsed <= 4000, `倒计时剩余约 3 秒后回大厅（实际 ${elapsed}ms）`);
      assertLobbyState(back.state, { round: 4, players: 0, label: 'empty countdown -> lobby' });
      st = await snapshot(host);
      assertLobbyState(st, { round: 4, players: 0, label: 'final snapshot' });
    } finally {
      for (const d of drivers) d.stop();
      await pool.closeAll();
    }
  });
});

// ===========================================================================
// 5. 速度模型（真实 20Hz 连点）：8/s≈1.0、4/s≈0.5、6/s+shake0.7≈0.846、不点/旧 button≈0；停点/断流后衰减
// ===========================================================================
suite.test('速度模型：8 次/秒≈1.0、4 次/秒≈0.5、6 次/秒+shake0.7≈0.846、空包/旧 button≈0；停点后窗口滑出、断流 350ms 后衰减与 tapRate 归零', async () => {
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
        { key: 'tap8', name: '八连点', clientId: 'qa-speed-0001', opts: { rate: 8, shake: 0 } },
        { key: 'tap4', name: '四连点', clientId: 'qa-speed-0002', opts: { rate: 4, shake: 0 } },
        { key: 'combo', name: '六连加摇', clientId: 'qa-speed-0003', opts: { rate: 6, shake: 0.7 } },
        { key: 'idle', name: '空包待机', clientId: 'qa-speed-0004', opts: { mode: 'empty', rate: 0, shake: 0 } },
        { key: 'legacy', name: '旧按键长按', clientId: 'qa-speed-0005', opts: { mode: 'legacy', rate: 0, shake: 0 } },
      ];
      const P = {};
      const joinMark = host.mark();
      for (const d of defs) {
        const j = await joinOk(pool, url, d.name, d.clientId);
        P[d.key] = { ...d, client: j.client, id: j.reply.playerId, lane: j.reply.lane };
      }
      const js = (await host.waitState((s) => s.players.length === 5, { from: joinMark, label: '5 joined' })).state;
      assert.deepEqual(js.players.map((p) => p.lane), [0, 1, 2, 3, 4]);
      assert.equal(js.closing, false);
      assert.equal(js.elapsedMs, 0);
      const startMark = host.mark();
      host.send({ type: 'host:start' });
      const cd = await host.waitState((s) => s.phase === 'countdown', { from: startMark, label: 'countdown' });
      assert.equal(cd.state.closing, false);
      const racing = await host.waitState((s) => s.phase === 'racing', { from: startMark, timeout: 5000, label: 'racing' });
      const racingIdx = host.messages.indexOf(racing);
      const startAt = Date.now();
      for (const key of Object.keys(P)) {
        P[key].drv = clicker(P[key].client, P[key].opts);
        drivers.push(P[key].drv);
        P[key].drv.start();
      }
      // 采样窗口 [startAt+2.3s, startAt+4.6s]（速度已完成加速并进入稳定段）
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

      // (a) 纯连点约 8 次/秒 → 稳定速度≈1.0（允许 750ms 窗口量化与平滑误差）
      const a = rowsOf(P.tap8.id);
      const aSp = stats(a.map((r) => r.speed));
      const aRate = stats(a.map((r) => r.tapRate));
      assert.ok(aSp.mean >= 0.94 && aSp.mean <= 1.0005, `8 次/秒 平均速度应≈1.0: mean=${aSp.mean.toFixed(4)} min=${aSp.min} max=${aSp.max}`);
      assert.ok(aSp.max <= 1.0005 && aSp.min >= 0.8, `8 次/秒 速度范围应在 0.8..1.0: ${aSp.min}..${aSp.max}`);
      assert.ok(aRate.mean >= 7.2 && aRate.mean <= 8.0005, `8 次/秒 tapRate 均值应≈8: ${aRate.mean.toFixed(3)}`);
      assert.ok(a.every((r) => r.tapRate <= 8), 'tapRate 应封顶于 tapRateCap=8');
      assert.ok(a.every((r) => r.shake === 0), 'shake 应为 0');

      // (b) 纯连点约 4 次/秒 → ≈0.5
      const b = rowsOf(P.tap4.id);
      const bSp = stats(b.map((r) => r.speed));
      const bRate = stats(b.map((r) => r.tapRate));
      assert.ok(Math.abs(bSp.mean - 0.5) <= 0.05, `4 次/秒 平均速度应≈0.5: mean=${bSp.mean.toFixed(4)} min=${bSp.min} max=${bSp.max}`);
      assert.ok(bSp.max <= 0.52, `4 次/秒 速度不应明显超过 0.5: max=${bSp.max}`);
      assert.ok(Math.abs(bRate.mean - 4) <= 0.45, `4 次/秒 tapRate 均值应≈4: ${bRate.mean.toFixed(3)}`);

      // (c) 约 6 次/秒 + shake=0.7 → tapPart=0.75, shakePart=0.385, target=1-0.25*0.615=0.84625
      const c = rowsOf(P.combo.id);
      const cSp = stats(c.map((r) => r.speed));
      const cRate = stats(c.map((r) => r.tapRate));
      const expectedC = 1 - (1 - 0.75) * (1 - 0.7 * 0.55);
      assert.ok(Math.abs(cSp.mean - expectedC) <= 0.045, `6 次/秒+shake0.7 平均速度应≈${expectedC.toFixed(4)}: mean=${cSp.mean.toFixed(4)} min=${cSp.min} max=${cSp.max}`);
      assert.ok(cSp.max <= 0.95, `组合速度应明显低于纯 8 次/秒: max=${cSp.max}`);
      assert.ok(Math.abs(cRate.mean - 6) <= 0.6, `组合 tapRate 均值应≈6: ${cRate.mean.toFixed(3)}`);
      assert.ok(c.every((r) => r.shake === 0.7), 'shake 字段应回传 0.7');

      // (d) 不点只发空包 / 旧 button 字段长按 → 目标速度 0、位移 0
      for (const key of ['idle', 'legacy']) {
        const rows = rowsOf(P[key].id);
        assert.ok(rows.every((r) => r.speed === 0 && r.tapRate === 0 && r.distance === 0 && r.shake === 0 && r.finished === false && r.finishTimeMs === null), `${P[key].name} 不应产生速度/位移/手速: ${JSON.stringify(rows[rows.length - 1])}`);
      }

      // 采样期无人冲线；实时名次：tap8=1、combo=2、tap4=3、idle(lane3)=4、legacy(lane4)=5
      const lastSample = sTicks[sTicks.length - 1];
      for (const key of Object.keys(P)) {
        const r = tickPlayer(lastSample, P[key].id);
        assert.equal(r.finished, false, `${key} 采样期不应冲线`);
        assert.equal(r.finishTimeMs, null, `${key} finishTimeMs 应为 null`);
      }
      assert.equal(tickPlayer(lastSample, P.tap8.id).rank, 1);
      assert.equal(tickPlayer(lastSample, P.combo.id).rank, 2);
      assert.equal(tickPlayer(lastSample, P.tap4.id).rank, 3);
      assert.equal(tickPlayer(lastSample, P.idle.id).rank, 4);
      assert.equal(tickPlayer(lastSample, P.legacy.id).rank, 5);
      assert.ok(tickPlayer(lastSample, P.tap8.id).distance > tickPlayer(lastSample, P.combo.id).distance);
      assert.ok(tickPlayer(lastSample, P.combo.id).distance > tickPlayer(lastSample, P.tap4.id).distance);

      // ---------- 阶段 2：停点 / 断流 ----------
      const stopAt = Date.now();
      // tap8：停止点击但继续发 20Hz 空包（控制包仍新鲜；只能靠 750ms 点击窗口滑出 → tapRate 归零）
      P.tap8.drv.setMode('empty', { shake: 0 });
      // tap4：完全停发控制包（350ms 输入断流）
      P.tap4.drv.stop();
      // combo：完全停发控制包（断流后 shake 也应清零）
      P.combo.drv.stop();
      P.legacy.drv.stop();
      const stopMark = host.mark();
      await sleep(1700);
      const after = host.messages.slice(stopMark).filter((m) => m.type === 'tick' && m.phase === 'racing');
      assert.ok(after.length >= 25, `停点后应仍有 racing tick: ${after.length}`);
      const rowsAge = (id) => after.map((t) => ({ age: t._recvAt - stopAt, ...tickPlayer(t, id) }));

      // tap8：不是 350ms 断流（空包持续到达），而是约 750ms 点击窗口滑出后 tapRate=0、速度衰减
      const aRows2 = rowsAge(P.tap8.id);
      assert.ok(aRows2.filter((r) => r.age >= 120 && r.age < 300).some((r) => r.tapRate > 0), 'tap8 停点后 750ms 窗口内 tapRate 仍应 >0（不是靠断流清零）');
      assert.ok(aRows2.filter((r) => r.age < 300).every((r) => r.speed > 0.6), 'tap8 停点后 300ms 内速度不应骤降');
      const aZeroRate = aRows2.find((r) => r.age >= 300 && r.tapRate === 0);
      assert.ok(aZeroRate, 'tap8 停点后 tapRate 应随 750ms 窗口滑出归零');
      assert.ok(aZeroRate.age >= 540 && aZeroRate.age <= 1300, `tap8 tapRate 归零时刻应约在停点后 750ms 附近: ${aZeroRate.age}ms`);
      const aEnd = aRows2[aRows2.length - 1];
      assert.ok(aEnd.age >= 1500, `停点后采样应覆盖 ≥1.5s（实际 ${aEnd.age}ms）`);
      assert.equal(aEnd.tapRate, 0, 'tap8 停点 1.5s 后 tapRate=0');
      assert.ok(aEnd.speed <= 0.05, `tap8 停点 1.5s 后速度应衰减到 ~0: ${aEnd.speed}`);
      const aFall = aRows2.find((r) => r.age >= 300 && r.speed <= aSp.mean * 0.4);
      assert.ok(aFall && aFall.age <= 1500, `tap8 停点后 0.75–1.5s 内速度应明显衰减（跌到均值 40% 以下）: ${aFall ? aFall.age + 'ms' : '未出现'}`);

      // tap4：完全停发 → 350ms 断流 → tapRate=0、窗口清空、速度按 decelRate 衰减
      const bRows2 = rowsAge(P.tap4.id);
      assert.ok(bRows2.filter((r) => r.age < 280).some((r) => r.speed > 0.25), 'tap4 停发后 350ms 内速度仍应保持');
      const bStale = bRows2.find((r) => r.age >= 200 && r.tapRate === 0);
      assert.ok(bStale, 'tap4 停发后应出现 tapRate=0 的 tick');
      assert.ok(bStale.age >= 290 && bStale.age <= 850, `tap4 断流清理时刻应约 350ms: ${bStale.age}ms`);
      const bEnd = bRows2[bRows2.length - 1];
      assert.ok(bEnd.age >= 1500 && bEnd.speed <= 0.05 && bEnd.tapRate === 0, `tap4 断流 1.5s 后速度应≈0: speed=${bEnd.speed} tapRate=${bEnd.tapRate}`);

      // combo：完全停发 → 断流后 shake 清零、tapRate 归零、速度衰减
      const cRows2 = rowsAge(P.combo.id);
      assert.ok(cRows2.filter((r) => r.age < 280).every((r) => r.shake === 0.7), 'combo 断流前（<280ms）shake 应仍为 0.7');
      const cStale = cRows2.find((r) => r.age >= 200 && r.tapRate === 0 && r.shake === 0);
      assert.ok(cStale, 'combo 停发后应出现 tapRate=0 且 shake=0 的 tick');
      assert.ok(cStale.age >= 290 && cStale.age <= 850, `combo 断流清理时刻应约 350ms: ${cStale.age}ms`);
      const cEnd = cRows2[cRows2.length - 1];
      assert.ok(cEnd.age >= 1500 && cEnd.speed <= 0.05 && cEnd.tapRate === 0 && cEnd.shake === 0, `combo 断流 1.5s 后应完全静止: speed=${cEnd.speed} tapRate=${cEnd.tapRate} shake=${cEnd.shake}`);
      // idle 仍保持 0；停点后无人冲线
      assert.ok(rowsAge(P.idle.id).every((r) => r.speed === 0 && r.distance === 0 && r.tapRate === 0));
      assert.ok(after.every((t) => t.players.every((p) => p.finished === false && p.finishTimeMs === null)), '速度模型用例中不应有人冲线');

      // 重新发包可恢复（断流不是永久失效）：tap4 重新以 8 次/秒点击 0.9 秒后速度 >0.5
      const bMark = host.mark();
      P.tap4.drv = clicker(P.tap4.client, { rate: 8, shake: 0 });
      drivers.push(P.tap4.drv);
      P.tap4.drv.start();
      await sleep(900);
      const bResume = stats(host.messages.slice(bMark).filter((m) => m.type === 'tick').map((t) => tickPlayer(t, P.tap4.id)).filter(Boolean).map((r) => r.speed));
      assert.ok(bResume.max > 0.5, `重新发包后应恢复加速: max speed=${bResume.max}`);
      const resetMark = host.mark();
      host.send({ type: 'host:reset' });
      await host.waitState((s) => s.phase === 'lobby', { from: resetMark, timeout: 1500, label: 'reset after speed test' });
    } finally {
      for (const d of drivers) d.stop();
      await pool.closeAll();
    }
  });
}, { timeoutMs: 40000 });

// ===========================================================================
// 6. 混合结算（真实一局，4 人）：首名冲线→closing 收尾窗口→收尾期第 2 人冲线→窗口到期结束；自动回大厅
// ===========================================================================
suite.test('混合结算（真实一局）：首名冲线→closing 收尾窗口(≈首名+5s, <30s)→收尾期第 2 人冲线→窗口到期结束；冲线者按 finishTimeMs、未完赛者 finished=false 按距离；已冲线重连保留成绩；自动回大厅', async () => {
  const [port] = await findFreePorts(18955, 1);
  await withServer({ name: 'mixed-race', port, noHttps: true }, async () => {
    const pool = makePool();
    const url = wsUrl(port);
    const drivers = [];
    try {
      const host = await pool.connect(url);
      host.send({ type: 'screen:hello' });
      await host.waitState(() => true, { label: 'host hello' });
      // A：10 次/秒快速连点（tapRate 封顶 8 → 目标速度 1.0，约 23.7s 冲线）
      // B：7 次/秒 + shake 0.7（带摇一摇加成，约 25.8s 冲线，落在收尾窗口内）
      // C：2 次/秒慢速连点（约 60m，不冲线）
      // D：20Hz 空包不点击（0m，不冲线）
      const defs = [
        { key: 'A', name: '连点阿快', clientId: 'qa-mixed-A-001', opts: { rate: 10, shake: 0 } },
        { key: 'B', name: '摇点阿稳', clientId: 'qa-mixed-B-001', opts: { rate: 7, shake: 0.7 } },
        { key: 'C', name: '慢点阿慢', clientId: 'qa-mixed-C-001', opts: { rate: 2, shake: 0 } },
        { key: 'D', name: '原地阿呆', clientId: 'qa-mixed-D-001', opts: { mode: 'empty', rate: 0, shake: 0 } },
      ];
      const P = {};
      const joinMark = host.mark();
      for (const d of defs) {
        const j = await joinOk(pool, url, d.name, d.clientId);
        P[d.key] = { ...d, client: j.client, id: j.reply.playerId, lane: j.reply.lane };
      }
      const joined = (await host.waitState((s) => s.players.length === 4, { from: joinMark, label: '4 joined' })).state;
      assert.deepEqual(joined.players.map((p) => p.lane), [0, 1, 2, 3]);
      const roundBefore = joined.round;

      const startMark = host.mark();
      host.send({ type: 'host:start' });
      const racing = await host.waitState((s) => s.phase === 'racing', { from: startMark, timeout: 5000, label: 'racing' });
      const racingIdx = host.messages.indexOf(racing);
      const raceDeadline0 = racing.state.phaseEndsAt; // 开赛时刻 + 30000
      const raceStart = raceDeadline0 - 30000;
      const round = racing.state.round;
      assert.equal(round, roundBefore + 1);
      assertStateEnvelope(racing.state, 'racing state');
      assert.equal(racing.state.closing, false);
      assert.ok(racing.state.elapsedMs >= 0 && racing.state.elapsedMs <= 5, `racing state elapsedMs 应≈0: ${racing.state.elapsedMs}`);
      for (const p of racing.state.players) {
        assertStatePlayerShape(p, 'racing start player');
        assert.equal(p.finished, false);
        assert.equal(p.finishTimeMs, null);
        assert.equal(p.tapRate, 0);
        assert.equal(p.shake, 0);
      }
      // racing 阶段一开始 rank 就是实时名次（起跑时均按 lane 升序 1..4）
      assert.deepEqual(racing.state.players.map((p) => p.rank), [1, 2, 3, 4], 'racing 起始 state 实时名次应为 1..N');
      for (const key of Object.keys(P)) {
        P[key].drv = clicker(P[key].client, P[key].opts);
        drivers.push(P[key].drv);
        P[key].drv.start();
      }

      // ---- 首名（A）冲线：收到 closing=true 的 state ----
      const closingMsg = await host.waitState((s) => s.phase === 'racing' && s.closing === true, { from: startMark, timeout: 28000, label: 'closing state after first finish' });
      const closingIdx = host.messages.indexOf(closingMsg);
      const cs = closingMsg.state;
      assertStateEnvelope(cs, 'closing state');
      for (const p of cs.players) assertStatePlayerShape(p, 'closing state player');
      assert.equal(cs.phase, 'racing');
      assert.equal(cs.closing, true);
      assert.equal(cs.round, round);
      const pA = byId(cs.players, P.A.id);
      assert.equal(pA.finished, true, '首名冲线后 finished=true');
      assert.equal(Number.isInteger(pA.finishTimeMs), true, ` finishTimeMs 应为整数: ${pA.finishTimeMs}`);
      const tA = pA.finishTimeMs;
      assert.ok(tA >= 22000 && tA <= 26200, `A（10 次/秒）应在约 23.7s 冲线: ${tA}ms`);
      assert.equal(pA.rank, 1);
      assert.equal(pA.distance, 200);
      assert.equal(pA.speed, 0);
      assert.equal(pA.tapRate, 0, '已冲线者 tapRate 应为 0');
      assert.equal(pA.shake, 0);
      assert.equal(pA.connected, true);
      for (const key of ['B', 'C', 'D']) {
        const q = byId(cs.players, P[key].id);
        assert.equal(q.finished, false, `${key} 此时不应冲线`);
        assert.equal(q.finishTimeMs, null, `${key} finishTimeMs 应为 null`);
      }
      const [qB, qC, qD] = ['B', 'C', 'D'].map((k) => byId(cs.players, P[k].id));
      assert.equal(qB.rank, 2);
      assert.equal(qC.rank, 3);
      assert.equal(qD.rank, 4);
      assert.ok(qB.distance > qC.distance && qC.distance > qD.distance, `未完赛者应按距离排 2/3/4: B=${qB.distance} C=${qC.distance} D=${qD.distance}`);
      assert.ok(qC.distance > 30, `C 在首名冲线时应已慢跑 >30m: ${qC.distance}`);
      assert.equal(qD.distance, 0);
      // phaseEndsAt = min(30s 截止, 首名实际冲线时刻 + finishWindowMs)，必须缩短且不超过 30s
      const expectedEnd = Math.min(raceDeadline0, raceStart + tA + 5000);
      assert.equal(Number.isInteger(cs.phaseEndsAt), true, `closing phaseEndsAt 应为整数毫秒: ${cs.phaseEndsAt}`);
      assert.ok(Math.abs(cs.phaseEndsAt - expectedEnd) <= 1, `closing phaseEndsAt 应≈min(30s, 首名冲线+5s): 实际 ${cs.phaseEndsAt}, 期望 ${expectedEnd}`);
      assert.ok(cs.phaseEndsAt < raceDeadline0 - 500, `收尾窗口应明显短于 30s（实际缩短 ${Math.round(raceDeadline0 - cs.phaseEndsAt)}ms）`);
      assert.ok(cs.phaseEndsAt <= raceDeadline0 + 0.001, '收尾窗口不得超过 30s 总时限');
      const closingAtMs = closingMsg.serverTime - raceStart;
      assert.ok(closingAtMs >= tA - 5 && closingAtMs <= tA + 250, `closing state 广播时刻应≈A 冲线时刻: ${closingAtMs} vs ${tA}`);
      assert.ok(cs.elapsedMs >= tA && cs.elapsedMs <= tA + 250, `closing state elapsedMs 应≈首名冲线用时: ${cs.elapsedMs} vs ${tA}`);
      // A 已冲线：停止其点击驱动（之后服务端也会忽略其控制包）
      P.A.drv.stop();

      // 首名冲线之前的 racing tick：closing 全程 false，phaseEndsAt 保持 30s 截止，无人 finished
      const preClosingTicks = host.ticks(racingIdx + 1, closingIdx);
      assert.ok(preClosingTicks.length > 100, `首名冲线前应有大量 racing tick: ${preClosingTicks.length}`);
      assert.ok(preClosingTicks.every((t) => t.phase === 'racing' && t.closing === false), '首名冲线前所有 tick 的 closing 必须为 false');
      assert.ok(preClosingTicks.every((t) => t.phaseEndsAt === raceDeadline0), '首名冲线前 phaseEndsAt 应始终为 30s 截止');
      assert.ok(preClosingTicks.every((t) => tickPlayer(t, P.A.id).finished === false), '首名冲线前无人 finished');
      assert.equal(host.states(racingIdx + 1, closingIdx).length, 0, '首名冲线前 racing 阶段不应有额外 state 广播');

      // ---- 收尾期间：closing tick 生效，B 继续奔跑 ----
      await sleep(350);
      const ct = host.latestTick();
      assertTickEnvelope(ct, 'closing tick');
      assert.equal(ct.phase, 'racing');
      assert.equal(ct.closing, true);
      assert.equal(ct.phaseEndsAt, cs.phaseEndsAt, 'closing 后 tick.phaseEndsAt 应等于新收尾截止');
      assert.ok(ct.remainingMs <= 5000 && ct.remainingMs > 0, `closing tick remainingMs 应为收尾剩余: ${ct.remainingMs}`);
      assert.ok(ct.elapsedMs >= tA, 'closing tick elapsedMs 应已超过首名用时');
      assert.equal(tickPlayer(ct, P.A.id).finished, true);
      assert.equal(tickPlayer(ct, P.A.id).rank, 1);
      assert.equal(tickPlayer(ct, P.B.id).finished, false);
      assert.ok(tickPlayer(ct, P.B.id).speed > 0.6, `收尾期间 B 应仍在奔跑: ${tickPlayer(ct, P.B.id).speed}`);
      assert.equal(tickPlayer(ct, P.B.id).rank, 2);

      // ---- 已冲线玩家（A）在收尾期掉线 → 宽限期内重连：身份、finished、finishTimeMs、名次保留 ----
      const awayMark = host.mark();
      await P.A.client.terminate();
      const aAwayMsg = await host.waitState((s) => s.phase === 'racing' && s.closing === true && s.players.find((p) => p.id === P.A.id)?.connected === false, { from: awayMark, timeout: 2000, label: 'A (finished) offline during closing' });
      assert.equal(aAwayMsg.state.players.length, 4, '收尾期掉线：6 秒宽限期内保留玩家');
      const aAway = byId(aAwayMsg.state.players, P.A.id);
      assert.equal(aAway.connected, false);
      assert.equal(aAway.finished, true, '掉线不得清除已冲线状态');
      assert.equal(aAway.finishTimeMs, tA, '掉线不得清除 finishTimeMs 成绩');
      assert.equal(aAway.rank, 1);
      assert.equal(aAwayMsg.state.closing, true);
      await sleep(500);
      const a2 = await pool.connect(url);
      const a2Mark = a2.mark();
      a2.send({ type: 'player:join', name: P.A.name, clientId: P.A.clientId });
      const a2rep = await a2.waitFor((m) => m.type === 'player:joined' || m.type === 'error', { from: a2Mark, label: 'A reconnect during closing' });
      assert.equal(a2rep.type, 'player:joined', JSON.stringify(a2rep));
      assert.equal(a2rep.reconnected, true);
      assert.equal(a2rep.playerId, P.A.id);
      assert.equal(a2rep.lane, 0);
      assert.equal(a2rep.name, P.A.name);
      assert.equal(a2rep.round, round);
      const aBackMsg = await host.waitState((s) => s.phase === 'racing' && s.closing === true && s.players.find((p) => p.id === P.A.id)?.connected === true, { from: awayMark, timeout: 2000, label: 'A back online during closing' });
      const aBack = byId(aBackMsg.state.players, P.A.id);
      assert.equal(aBack.finished, true, '重连后 finished 保留');
      assert.equal(aBack.finishTimeMs, tA, '重连后 finishTimeMs 保留');
      assert.equal(aBack.rank, 1, '重连后名次保留');
      assert.equal(aBack.distance, 200);
      assert.equal(aBackMsg.state.players.length, 4, '重连不产生重复玩家');
      assert.equal(aBackMsg.state.closing, true, '重连不应关闭收尾窗口');
      P.A.client = a2;
      // 已冲线后控制包应被忽略（收尾期 tick 中 A 始终 tapRate=0/shake=0/speed=0）
      a2.send({ type: 'player:control', taps: 12, shake: 1 });

      // ---- 收尾期间 B 冲线：因 C、D 仍在线且未完赛，比赛不立即结束，直到收尾窗口到期 ----
      let bFinishTick = null;
      await waitUntil(() => {
        for (const tk of host.ticks(closingIdx + 1)) {
          if (tk.phase !== 'racing' || tk.closing !== true) continue;
          const qb = tickPlayer(tk, P.B.id);
          const qa = tickPlayer(tk, P.A.id);
          if (qb && qa && qb.finished === true && qa.finished === true) { bFinishTick = tk; return true; }
        }
        return false;
      }, { timeout: 8000, interval: 20, label: 'B finishes during closing window' });
      const bFinRow = tickPlayer(bFinishTick, P.B.id);
      const tB = bFinRow.finishTimeMs;
      assert.equal(Number.isInteger(tB), true, `B finishTimeMs 应为整数: ${tB}`);
      assert.ok(tB > tA, `第 2 名冲线用时应大于首名: A=${tA} B=${tB}`);
      assert.ok(tB < expectedEnd - raceStart - 200, `B 应在收尾窗口到期前冲线: B=${tB}, 窗口到期=${Math.round(expectedEnd - raceStart)}`);
      assert.equal(bFinRow.distance, 200);
      assert.equal(bFinRow.rank, 2);
      assert.equal(tickPlayer(bFinishTick, P.A.id).rank, 1);
      assert.equal(tickPlayer(bFinishTick, P.B.id).finished, true);
      const bc = tickPlayer(bFinishTick, P.C.id);
      const bd = tickPlayer(bFinishTick, P.D.id);
      assert.equal(bc.finished, false);
      assert.equal(bc.finishTimeMs, null);
      assert.equal(bc.rank, 3);
      assert.equal(bd.finished, false);
      assert.equal(bd.finishTimeMs, null);
      assert.equal(bd.rank, 4);
      assert.equal(bFinishTick.phase, 'racing', 'B 冲线后仍有 C、D 未完赛，比赛应继续');
      assert.equal(bFinishTick.closing, true);
      P.B.drv.stop();

      // ---- 收尾窗口到期 → finished（不拖到 30s，也不提前结束） ----
      const finishedMsg = await host.waitState((s) => s.phase === 'finished', { from: closingIdx, timeout: 8000, label: 'finished at closing window end' });
      for (const d of drivers) d.stop();
      const finishedIdx = host.messages.indexOf(finishedMsg);
      assert.ok(finishedMsg.serverTime >= expectedEnd - 2 && finishedMsg.serverTime <= expectedEnd + 250, `比赛应在收尾窗口到期时结束: serverTime=${finishedMsg.serverTime}, expectedEnd=${expectedEnd}（差 ${Math.round(finishedMsg.serverTime - expectedEnd)}ms）`);
      const fAtMs = finishedMsg.serverTime - raceStart;
      assert.ok(fAtMs <= 30000 - 300, `收尾窗口应早于 30s 截止结束: ${Math.round(fAtMs)}ms`);
      const fs = finishedMsg.state;
      assertStateEnvelope(fs, 'finished state');
      assert.equal(fs.phase, 'finished');
      assert.equal(fs.round, round);
      assert.equal(fs.closing, false);
      assert.equal(fs.elapsedMs, 0);
      assert.ok(fs.phaseEndsAt - finishedMsg.serverTime >= 9900 && fs.phaseEndsAt - finishedMsg.serverTime <= 10010, `finished phaseEndsAt 应为 10 秒结果期: ${fs.phaseEndsAt - finishedMsg.serverTime}ms`);
      assert.equal(fs.players.length, 4);
      assert.deepEqual(fs.players.map((p) => p.id), [P.A.id, P.B.id, P.C.id, P.D.id], 'players 按 lane 升序');
      for (const p of fs.players) assertStatePlayerShape(p, 'finished player');
      const fA = byId(fs.players, P.A.id);
      const fB = byId(fs.players, P.B.id);
      const fC = byId(fs.players, P.C.id);
      const fD = byId(fs.players, P.D.id);
      // 冲线者：finished=true、finishTimeMs 递增、rank 在前、distance=200
      assert.equal(fA.finished, true);
      assert.equal(fB.finished, true);
      assert.equal(fA.finishTimeMs, tA, 'A 的 finishTimeMs 应保持不变');
      assert.equal(fB.finishTimeMs, tB, 'B 的 finishTimeMs 应保持不变');
      assert.ok(fA.finishTimeMs < fB.finishTimeMs, '冲线者按 finishTimeMs 升序排名');
      assert.equal(fA.rank, 1);
      assert.equal(fB.rank, 2);
      assert.equal(fA.distance, 200);
      assert.equal(fB.distance, 200);
      // 未完赛者：finished=false、finishTimeMs=null、按距离排在所有冲线者之后
      assert.equal(fC.finished, false, '未完赛者绝不能被改写为 finished=true');
      assert.equal(fC.finishTimeMs, null, '未完赛者 finishTimeMs 必须为 null');
      assert.equal(fC.rank, 3);
      assert.equal(fD.finished, false);
      assert.equal(fD.finishTimeMs, null);
      assert.equal(fD.rank, 4);
      assert.ok(fC.distance > 40 && fC.distance < 200 - 0.05, `C 持续慢跑且未冲线，最终距离应在 40~200 之间: ${fC.distance}`);
      assert.equal(fD.distance, 0, 'D 不点击应保持 0 米');
      assert.ok(fC.distance > fD.distance);
      for (const p of fs.players) {
        assert.equal(p.speed, 0);
        assert.equal(p.tapRate, 0);
        assert.equal(p.shake, 0);
        assert.equal(p.connected, true);
      }

      // ---- 收尾窗口内 tick 全量核对 ----
      const closingTicks = host.ticks(closingIdx + 1, finishedIdx);
      assert.ok(closingTicks.length > 50, `收尾窗口内应有持续 racing tick: ${closingTicks.length}`);
      assert.ok(closingTicks.every((t) => t.phase === 'racing' && t.closing === true && t.phaseEndsAt === cs.phaseEndsAt), '收尾窗口内 tick 应持续携带 closing=true 与新的 phaseEndsAt');
      assert.ok(closingTicks.every((t) => Number.isInteger(t.phaseEndsAt)), '收尾窗口内 tick.phaseEndsAt 也应为整数毫秒');
      assert.ok(closingTicks.every((t) => {
        const a = tickPlayer(t, P.A.id);
        return a.finished === true && a.finishTimeMs === tA && a.rank === 1 && a.distance === 200 && a.tapRate === 0 && a.shake === 0 && a.speed === 0;
      }), '已冲线者 A 的 tick 数据（含重连前后、已冲线后控制包）应保持稳定');
      const bClosingRows = closingTicks.map((t) => tickPlayer(t, P.B.id));
      assert.ok(bClosingRows.some((r) => r.finished === false && r.speed > 0.5), '收尾窗口早期 B 应仍在奔跑');
      const bFinRows = bClosingRows.filter((r) => r.finished === true);
      assert.ok(bFinRows.length > 20, `B 冲线后应仍持续若干 racing tick（直到窗口到期）: ${bFinRows.length}`);
      assert.ok(bClosingRows.every((r) => (r.finished ? r.finishTimeMs === tB && r.rank === 2 && r.distance === 200 && r.tapRate === 0 && r.speed === 0 : r.finishTimeMs === null && r.rank === 2)), 'B 冲线前后 tick 字段应自洽');
      const cClosingRows = closingTicks.map((t) => tickPlayer(t, P.C.id));
      assert.ok(cClosingRows.every((r) => r.finished === false && r.finishTimeMs === null && r.rank === 3), 'C 收尾期间始终未完赛且排第 3');
      assert.ok(cClosingRows[cClosingRows.length - 1].distance > cClosingRows[0].distance + 3, '收尾期间 C 应继续前进');
      assert.ok(closingTicks.every((t) => { const d = tickPlayer(t, P.D.id); return d.distance === 0 && d.speed === 0 && d.finished === false && d.finishTimeMs === null && d.rank === 4; }), '收尾期间 D 始终原地第 4');
      // 第 2 名冲线后没有立刻结束：B 冲线 tick 之后仍有 racing tick，直到窗口到期
      const bFinIdx = closingTicks.indexOf(bFinishTick);
      assert.ok(bFinIdx >= 0);
      assert.ok(closingTicks.length - bFinIdx > 20, 'B 冲线后比赛应继续到收尾窗口到期，而不是立刻结束');

      // finished 阶段：新玩家加入 → RACE_FINISHED
      const late = await pool.connect(url);
      await expectError(late, () => late.send({ type: 'player:join', name: '迟到者', clientId: 'qa-mixed-E-001' }), 'RACE_FINISHED');
      assert.equal((await snapshot(host)).players.length, 4);

      // finished 阶段：A（已冲线）再次掉线并重连 → 结果保留到回大厅
      const fAwayMark = host.mark();
      await P.A.client.terminate();
      const fAway = await host.waitState((s) => s.phase === 'finished' && s.players.find((p) => p.id === P.A.id)?.connected === false, { from: fAwayMark, timeout: 2000, label: 'A offline in finished' });
      assert.equal(fAway.state.players.length, 4, 'finished 阶段掉线玩家保留到回大厅');
      const fAwayP = byId(fAway.state.players, P.A.id);
      assert.equal(fAwayP.finished, true);
      assert.equal(fAwayP.finishTimeMs, tA);
      assert.equal(fAwayP.rank, 1);
      await sleep(300);
      const a3 = await pool.connect(url);
      const a3Mark = a3.mark();
      a3.send({ type: 'player:join', name: P.A.name, clientId: P.A.clientId });
      const a3rep = await a3.waitFor((m) => m.type === 'player:joined' || m.type === 'error', { from: a3Mark, label: 'A reconnect in finished' });
      assert.equal(a3rep.type, 'player:joined', JSON.stringify(a3rep));
      assert.equal(a3rep.reconnected, true);
      assert.equal(a3rep.playerId, P.A.id);
      assert.equal(a3rep.lane, 0);
      const fBack = await host.waitState((s) => s.phase === 'finished' && s.players.find((p) => p.id === P.A.id)?.connected === true, { from: fAwayMark, timeout: 2000, label: 'A back in finished' });
      const fBackP = byId(fBack.state.players, P.A.id);
      assert.equal(fBackP.finished, true);
      assert.equal(fBackP.finishTimeMs, tA, 'finished 阶段重连后成绩保留');
      assert.equal(fBackP.rank, 1);
      assert.equal(fBack.state.players.length, 4);
      P.A.client = a3;

      // ---- 结果展示约 10 秒后自动回大厅：round/玩家保留、成绩与输入全部重置 ----
      const lobbyMsg = await host.waitState((s) => s.phase === 'lobby', { from: finishedIdx, timeout: 12500, label: 'auto return to lobby after result' });
      const lobbyElapsed = lobbyMsg.serverTime - finishedMsg.serverTime;
      assert.ok(lobbyElapsed >= 9500 && lobbyElapsed <= 10900, `结果展示自动回大厅耗时 ${lobbyElapsed}ms（应≈10000ms）`);
      const ls = lobbyMsg.state;
      assertLobbyState(ls, { round, players: 4, label: 'lobby after auto return' });
      assert.deepEqual(ls.players.map((p) => p.lane), [0, 1, 2, 3]);
      assert.deepEqual(ls.players.map((p) => p.id), [P.A.id, P.B.id, P.C.id, P.D.id], '自动回大厅后玩家 id 保留');
      assert.deepEqual(ls.players.map((p) => p.name), defs.map((d) => d.name));
      for (const p of ls.players) assertStatePlayerReset(p, 'auto-return player');

      // 回到大厅后可立即开下一轮（round 递增、玩家沿用、状态重置）
      const nm = host.mark();
      host.send({ type: 'host:start' });
      const nextCd = await host.waitState((s) => s.phase === 'countdown', { from: nm, timeout: 1500, label: 'next round countdown' });
      assert.equal(nextCd.state.round, round + 1);
      assert.equal(nextCd.state.players.length, 4);
      assert.equal(nextCd.state.closing, false);
      assert.equal(nextCd.state.elapsedMs, 0);
      for (const p of nextCd.state.players) assertStatePlayerReset(p, 'next round countdown player');
      const rm = host.mark();
      host.send({ type: 'host:reset' });
      const backLobby = await host.waitState((s) => s.phase === 'lobby' && s.round === round + 1, { from: rm, timeout: 1500, label: 'reset next round' });
      assertLobbyState(backLobby.state, { round: round + 1, players: 4 });
    } finally {
      for (const d of drivers) d.stop();
      await pool.closeAll();
    }
  });
}, { timeoutMs: 75000 });

// ===========================================================================
// 7. 无人冲线跑满 30 秒：closing 全程 false、全部 finished=false/finishTimeMs=null，按距离降序排名
// ===========================================================================
suite.test('无人冲线：4 名慢速/不操作玩家跑满 30 秒，closing 全程 false、全部 finished=false/finishTimeMs=null，按距离降序排名；host:reset 清理', async () => {
  const [port] = await findFreePorts(18962, 1);
  await withServer({ name: 'no-finish', port, noHttps: true }, async () => {
    const pool = makePool();
    const url = wsUrl(port);
    const drivers = [];
    try {
      const host = await pool.connect(url);
      host.send({ type: 'screen:hello' });
      await host.waitState(() => true, { label: 'host hello' });
      // 加入顺序 = lane 顺序：W2(lane0, 4/s≈125m)、W1(lane1, 2/s≈60m)、W3(lane2, 3/s≈94m)、W4(lane3, 不点击≈0m)
      const defs = [
        { key: 'W2', name: '匀速四连', clientId: 'qa-nf-0001', opts: { rate: 4, shake: 0 }, range: [100, 155] },
        { key: 'W1', name: '慢速两连', clientId: 'qa-nf-0002', opts: { rate: 2, shake: 0 }, range: [35, 85] },
        { key: 'W3', name: '中速三连', clientId: 'qa-nf-0003', opts: { rate: 3, shake: 0 }, range: [70, 115] },
        { key: 'W4', name: '原地不动', clientId: 'qa-nf-0004', opts: { mode: 'empty', rate: 0, shake: 0 }, range: [0, 0] },
      ];
      const P = {};
      const joinMark = host.mark();
      for (const d of defs) {
        const j = await joinOk(pool, url, d.name, d.clientId);
        P[d.key] = { ...d, client: j.client, id: j.reply.playerId, lane: j.reply.lane };
      }
      const joined = (await host.waitState((s) => s.players.length === 4, { from: joinMark, label: '4 joined' })).state;
      assert.deepEqual(joined.players.map((p) => p.lane), [0, 1, 2, 3]);
      const roundBefore = joined.round;
      const startMark = host.mark();
      host.send({ type: 'host:start' });
      const racing = await host.waitState((s) => s.phase === 'racing', { from: startMark, timeout: 5000, label: 'racing' });
      const racingIdx = host.messages.indexOf(racing);
      const raceDeadline0 = racing.state.phaseEndsAt;
      const raceStart = raceDeadline0 - 30000;
      const round = racing.state.round;
      assert.equal(round, roundBefore + 1);
      assert.equal(racing.state.closing, false);
      for (const key of Object.keys(P)) {
        P[key].drv = clicker(P[key].client, P[key].opts);
        drivers.push(P[key].drv);
        P[key].drv.start();
      }
      // 30 秒内不会有人冲线：等待 finished（开赛约 30 秒后）
      const finishedMsg = await host.waitState((s) => s.phase === 'finished', { from: startMark, timeout: 34500, label: 'finished at 30s limit' });
      for (const d of drivers) d.stop();
      const finishedIdx = host.messages.indexOf(finishedMsg);
      const fAtMs = finishedMsg.serverTime - raceStart;
      assert.ok(fAtMs >= 29900 && fAtMs <= 30400, `无人冲线应在开赛满 30 秒时结束: ${Math.round(fAtMs)}ms`);
      assert.ok(finishedMsg.serverTime >= raceDeadline0 - 2 && finishedMsg.serverTime <= raceDeadline0 + 250, `finished state 应在 30s 截止附近: ${finishedMsg.serverTime - raceDeadline0}ms`);
      const fs = finishedMsg.state;
      assertStateEnvelope(fs, 'no-finish finished state');
      assert.equal(fs.phase, 'finished');
      assert.equal(fs.round, round);
      assert.equal(fs.closing, false, '无人冲线：结束 state 的 closing 必须为 false');
      assert.equal(fs.elapsedMs, 0);
      assert.ok(fs.phaseEndsAt - finishedMsg.serverTime >= 9900 && fs.phaseEndsAt - finishedMsg.serverTime <= 10010, `结果展示应为 10 秒: ${fs.phaseEndsAt - finishedMsg.serverTime}ms`);
      assert.equal(fs.players.length, 4);
      for (const p of fs.players) {
        assertStatePlayerShape(p, 'no-finish finished player');
        assert.equal(p.finished, false, `${p.name} 不应被置 finished=true`);
        assert.equal(p.finishTimeMs, null, `${p.name} finishTimeMs 必须为 null`);
        assert.equal(p.speed, 0);
        assert.equal(p.tapRate, 0);
        assert.equal(p.shake, 0);
        assert.equal(p.connected, true);
      }
      // 最终名次按距离降序：W2(≈125m) > W3(≈94m) > W1(≈60m) > W4(0m)
      const order = ['W2', 'W3', 'W1', 'W4'];
      const dist = Object.fromEntries(order.map((k) => [k, byId(fs.players, P[k].id).distance]));
      order.forEach((k, i) => {
        const p = byId(fs.players, P[k].id);
        assert.equal(p.rank, i + 1, `按距离排名：${k} 应为第 ${i + 1} 名（实际第 ${p.rank} 名）`);
      });
      assert.ok(dist.W2 > dist.W3 + 10 && dist.W3 > dist.W1 + 10 && dist.W1 > dist.W4 + 30, `最终距离应按 W2>W3>W1>W4 严格降序: ${JSON.stringify(dist)}`);
      for (const d of defs) {
        const lo = d.range[0], hi = d.range[1];
        if (lo === hi) assert.equal(dist[d.key], 0, `${d.key} 不点击应保持 0 米`);
        else assert.ok(dist[d.key] >= lo && dist[d.key] <= hi, `${d.key}（${d.opts.rate} 次/秒）30 秒距离应在 ${lo}~${hi}m: ${dist[d.key]}`);
        assert.ok(dist[d.key] < 200 - 0.05, `${d.key} 不应冲线`);
      }

      // 全程 tick/state 核对：closing 始终 false、phaseEndsAt 保持 30s 截止、无人 finished、无人被补名次
      const raceTicks = host.ticks(racingIdx, finishedIdx);
      // 注：Windows 计时器分辨率约 15.6ms 时，服务端 33ms 的 tick 间隔可能实际为 ~47ms（约 640 tick/30s），故只设保守下限
      assert.ok(raceTicks.length >= 550, `30 秒 racing tick 数量应充足（约 640–900 个）: ${raceTicks.length}`);
      assert.ok(raceTicks.every((t) => t.phase === 'racing' && t.closing === false), '无人冲线期间所有 tick 的 closing 必须为 false');
      assert.ok(raceTicks.every((t) => t.phaseEndsAt === raceDeadline0), '无人冲线时 phaseEndsAt 应始终保持 30s 截止（不得被收尾窗口改写）');
      assert.ok(raceTicks.every((t) => t.players.every((p) => p.finished === false && p.finishTimeMs === null && p.rank >= 1 && p.rank <= 4)), 'racing 期间不得有人 finished 或 finishTimeMs 非空');
      const racingStates = host.states(racingIdx, finishedIdx);
      assert.ok(racingStates.every((m) => m.state.closing === false), 'racing 期间不应出现 closing=true 的 state 广播');
      assert.equal(racingStates.length, 1, '无人冲线且无加入/退出时 racing 阶段不应有额外 state 广播');
      // 最后一个 racing tick 接近 30 秒；实时名次自始至终为 W2=1、W3=2、W1=3、W4=4
      const lastTick = raceTicks[raceTicks.length - 1];
      assertTickEnvelope(lastTick, 'last racing tick');
      assert.ok(lastTick.serverTime - raceStart >= 29700, `最后一个 racing tick 应接近 30s: ${lastTick.serverTime - raceStart}`);
      assert.deepEqual(order.map((k) => tickPlayer(lastTick, P[k].id).rank), [1, 2, 3, 4], '实时名次应与最终名次一致（按距离）');
      assert.ok(lastTick.elapsedMs >= 29700 && lastTick.elapsedMs <= 30000, `最后一个 racing tick elapsedMs 应接近 30000: ${lastTick.elapsedMs}`);
      const midTick = raceTicks[Math.floor(raceTicks.length / 2)];
      assert.ok(midTick.closing === false && midTick.elapsedMs > 14000 && midTick.elapsedMs < 16000, `中段 tick elapsedMs 应约 15000: ${midTick.elapsedMs}`);

      // host:reset 清理（自动回大厅另由混合结算用例覆盖，这里不等待 10 秒）
      const rm = host.mark();
      host.send({ type: 'host:reset' });
      const reset = await host.waitState((s) => s.phase === 'lobby', { from: rm, timeout: 1500, label: 'reset after no-finish race' });
      assertLobbyState(reset.state, { round, players: 4, label: 'reset after no-finish' });
      assert.deepEqual(reset.state.players.map((p) => p.id), defs.map((d) => P[d.key].id));
      for (const p of reset.state.players) assertStatePlayerReset(p, 'no-finish reset player');
    } finally {
      for (const d of drivers) d.stop();
      await pool.closeAll();
    }
  });
}, { timeoutMs: 60000 });

// ===========================================================================
// 8. 比赛中掉线：6 秒内重连恢复身份与距离；超时移除；host:reset 只保留在线玩家
// ===========================================================================
suite.test('比赛中掉线：6 秒内重连恢复身份与距离（v0.1.1 连点）；超时（约 6 秒）被移除并广播；host:reset 只保留在线玩家', async () => {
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
      const drvA = clicker(a.client, { rate: 8, shake: 0 });
      const drvB = clicker(b.client, { rate: 8, shake: 0 });
      drivers.push(drvA, drvB);
      drvA.start();
      drvB.start();
      await sleep(1800);
      let tk = host.latestTick();
      const aBefore = tickPlayer(tk, a.reply.playerId);
      const bBefore = tickPlayer(tk, b.reply.playerId);
      assert.ok(aBefore.distance > 5 && bBefore.distance > 5, `racing 1.8s 后应有位移: A=${aBefore.distance} B=${bBefore.distance}`);
      assert.ok(aBefore.speed > 0.6 && bBefore.speed > 0.6, `连点期间速度应较高: A=${aBefore.speed} B=${bBefore.speed}`);
      assert.ok(aBefore.tapRate > 4, `A 连点 tapRate 应 >4: ${aBefore.tapRate}`);
      assert.equal(aBefore.finished, false);
      assert.equal(aBefore.finishTimeMs, null);

      // A 异常掉线（非主动退出）：保留 6 秒宽限期；输入清零
      mark = host.mark();
      await a.client.terminate();
      drvA.stop();
      const awayMsg = await host.waitState((s) => s.phase === 'racing' && s.players.find((p) => p.id === a.reply.playerId)?.connected === false, { from: mark, timeout: 2000, label: 'A offline' });
      const awayA = byId(awayMsg.state.players, a.reply.playerId);
      assert.equal(awayMsg.state.players.length, 2, '6 秒宽限期内玩家仍保留');
      assertStatePlayerShape(awayA, 'offline player');
      assert.equal(awayA.connected, false);
      assert.equal(awayA.finished, false);
      assert.equal(awayA.finishTimeMs, null);
      assert.equal(awayA.tapRate, 0, '掉线后 tapRate 应清零');
      assert.equal(awayA.shake, 0);
      assert.equal(byId(awayMsg.state.players, b.reply.playerId).connected, true);
      const dAway = awayA.distance;

      // 约 0.9 秒后用同一 clientId 重连（远小于 6 秒）
      await sleep(900);
      const a2 = await pool.connect(url);
      const a2Mark = a2.mark();
      a2.send({ type: 'player:join', name: '重连甲', clientId: 'qa-recon-0001' });
      const rep = await a2.waitFor((m) => m.type === 'player:joined' || m.type === 'error', { from: a2Mark, label: 'A reconnect' });
      assert.equal(rep.type, 'player:joined', JSON.stringify(rep));
      assert.equal(rep.reconnected, true);
      assert.equal(rep.playerId, a.reply.playerId);
      assert.equal(rep.lane, 0);
      assert.equal(rep.round, round);
      assert.equal(rep.name, '重连甲');
      const rejoinMsg = await host.waitState((s) => s.players.find((p) => p.id === a.reply.playerId)?.connected === true && s.players.length === 2, { from: mark, label: 'A back online' });
      const rejoinA = byId(rejoinMsg.state.players, a.reply.playerId);
      assert.ok(rejoinA.distance >= dAway, `重连后距离不回退: ${dAway} -> ${rejoinA.distance}`);
      assert.ok(rejoinA.distance < aBefore.distance + 12, '重连后距离没有异常跳变');
      assert.equal(rejoinA.finished, false);
      assert.equal(rejoinA.finishTimeMs, null);
      const dRejoin = rejoinA.distance;
      const drvA2 = clicker(a2, { rate: 8, shake: 0 });
      drivers.push(drvA2);
      drvA2.start();
      await sleep(1500);
      tk = host.latestTick();
      const aAfter = tickPlayer(tk, a.reply.playerId);
      assert.ok(aAfter, '重连后玩家应重新出现在 tick 中');
      assert.ok(aAfter.distance > dRejoin + 5, `重连后距离继续增长: ${dRejoin} -> ${aAfter.distance}`);
      assert.ok(aAfter.speed > 0.6, `重连后速度恢复: ${aAfter.speed}`);
      assert.ok(aAfter.tapRate > 4, `重连后 tapRate 恢复: ${aAfter.tapRate}`);
      assert.equal(tk.players.filter((p) => p.id === a.reply.playerId).length, 1, '不应出现重复玩家');
      assert.equal(tk.players.length, 2);

      // B 掉线后不重连：约 6 秒后从 players 移除并广播
      mark = host.mark();
      await b.client.terminate();
      drvB.stop();
      const bAway = await host.waitState((s) => s.players.find((p) => p.id === b.reply.playerId)?.connected === false, { from: mark, timeout: 2000, label: 'B offline' });
      const bAwayAt = bAway._recvAt;
      const removed = await host.waitState((s) => s.phase === 'racing' && s.players.length === 1 && !s.players.some((p) => p.id === b.reply.playerId), { from: mark, timeout: 7600, label: 'B evicted after grace' });
      const evictElapsed = removed._recvAt - bAwayAt;
      assert.ok(evictElapsed >= 5600 && evictElapsed <= 7000, `宽限期移除耗时 ${evictElapsed}ms（应约 6000ms）`);
      assert.equal(removed.state.players.length, 1);
      assert.equal(removed.state.players[0].id, a.reply.playerId);
      assert.equal(removed.state.players[0].connected, true);
      assert.equal(removed.state.closing, false, '此时仍无人冲线');
      // A 仍在比赛并继续前进（此时开赛约 11 秒，远未到 200m）
      await sleep(500);
      const tk2 = host.latestTick();
      assert.equal(tk2.phase, 'racing');
      assert.equal(tk2.closing, false);
      const aStill = tickPlayer(tk2, a.reply.playerId);
      assert.ok(aStill.distance > aAfter.distance, '移除 B 后 A 继续比赛');
      assert.equal(aStill.finished, false, '此时 A 尚未冲线');
      assert.equal(aStill.finishTimeMs, null);
      // host:reset → 大厅只保留仍在线的 A
      mark = host.mark();
      host.send({ type: 'host:reset' });
      const lobby = await host.waitState((s) => s.phase === 'lobby', { from: mark, timeout: 1500, label: 'reset to lobby' });
      assertLobbyState(lobby.state, { round, players: 1, label: 'reset to lobby' });
      assert.equal(lobby.state.players[0].id, a.reply.playerId);
      assert.equal(lobby.state.players[0].name, '重连甲');
      assertStatePlayerReset(lobby.state.players[0], 'reset player');
    } finally {
      for (const d of drivers) d.stop();
      await pool.closeAll();
    }
  });
}, { timeoutMs: 40000 });

// ===========================================================================
// 9. HTTPS 启动 + wss 连接（临时 CERT_DIR + rejectUnauthorized:false）
// ===========================================================================
suite.test('HTTPS + wss：临时 CERT_DIR 自签证书、HTTPS join-info/页面、wss 握手与广播（v0.1.1 字段）、默认校验拒绝自签', async () => {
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

      // HTTPS 页面（不依赖具体 UI 版本）
      for (const p of ['/screen', '/play']) {
        const res = await rawRequest({ protocol: 'https:', port: httpsPort, path: p, timeout: 8000 });
        assert.equal(res.status, 200, `https ${p}`);
        assert.match(res.headers['content-type'], /text\/html/);
        assert.ok(res.body.length > 500, `https ${p} 应返回非空页面`);
      }
      // HTTPS join-info
      const hi = await getJson(httpsPort, '/api/join-info', { protocol: 'https:', timeout: 8000 });
      assert.equal(hi.status, 200);
      const j = hi.json;
      assert.equal(j.room, 'MAIN');
      assert.equal(j.httpsEnabled, true);
      assert.equal(j.httpsPort, httpsPort);
      assert.equal(j.httpPort, port);
      assert.equal(j.secureJoin, true);
      assert.equal(j.joinUrlHttps, `https://${j.preferredHost}:${httpsPort}/play`);
      assert.equal(j.joinUrlHttp, `http://${j.preferredHost}:${port}/play`);
      assert.equal(j.joinUrl, j.joinUrlHttps, '启用 HTTPS 时 joinUrl 首选 https');
      assert.ok(j.qrDataUrl.startsWith('data:image/png;base64,'));
      const png = Buffer.from(j.qrDataUrl.split(',')[1], 'base64');
      assert.equal(png.subarray(0, 8).toString('hex'), PNG_SIG);
      const hj = await getJson(port, '/api/join-info');
      assert.equal(hj.json.joinUrl, j.joinUrl);
      assert.equal(hj.json.secureJoin, true);
      assert.equal(hj.json.httpsEnabled, true);

      const pool = makePool();
      try {
        // wss 主机 + wss 玩家（忽略自签校验）
        const wssHost = await pool.connect(wsUrl(httpsPort, { https: true }));
        const welcome = await wssHost.waitType('welcome');
        for (const [k, v] of Object.entries(EXPECTED_CONFIG)) assert.deepEqual(welcome.config[k], v, `wss welcome.config.${k}`);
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
        assertStatePlayerReset(wp, 'wss player');
        assert.equal(wp.name, '安全玩家');
        assert.equal(wp.lane, 0);
        assert.equal(wp.color, EXPECTED_CONFIG.laneColors[0]);
        // wss 上角色互斥同样生效
        await expectError(wssHost, () => wssHost.send({ type: 'player:join', name: '主持兼选手', clientId: 'qa-wss-0002' }), 'BAD_MESSAGE');
        await expectError(wssPlayer, () => wssPlayer.send({ type: 'screen:hello' }), 'BAD_MESSAGE');
        const pingMark = wssPlayer.mark();
        wssPlayer.send({ type: 'ping', t: 42 });
        const pong = await wssPlayer.waitType('pong', { from: pingMark });
        assert.equal(pong.t, 42);

        // 通过 HTTP 端口的普通 ws 连接共享同一个房间
        const wsHost = await pool.connect(wsUrl(port));
        const wsMark = wsHost.mark();
        wsHost.send({ type: 'screen:hello' });
        const wsState = await wsHost.waitState(() => true, { from: wsMark, label: 'ws host state' });
        assert.equal(wsState.state.players.length, 1);
        assert.equal(wsState.state.players[0].name, '安全玩家');
        assert.equal(wsState.state.players[0].connected, true);
      } finally {
        await pool.closeAll();
      }

      // 默认证书校验必须拒绝自签证书（证明 wss 走真实 TLS）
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
suite.test('全员冲线提前结束：2 名玩家都能冲线，第 2 名冲线后立即进入 finished（不等满 5 秒收尾窗口）', async () => {
  const [port] = await findFreePorts(18988, 1);
  await withServer({ name: 'all-finish', port, noHttps: true }, async () => {
    const pool = makePool();
    const url = wsUrl(port);
    const drivers = [];
    try {
      const host = await pool.connect(url);
      host.send({ type: 'screen:hello' });
      await host.waitState(() => true, { label: 'host hello' });
      // A：10 次/秒快速连点（~23.7s 冲线，触发 closing）
      // B：6 次/秒 + shake 0.9（target=1-0.25*0.505=0.87375，~27.1s 冲线，仍在收尾窗口内）
      const defs = [
        { key: 'A', name: '先到阿快', clientId: 'qa-allfin-A-01', opts: { rate: 10, shake: 0 } },
        { key: 'B', name: '后到阿稳', clientId: 'qa-allfin-B-01', opts: { rate: 6, shake: 0.9 } },
      ];
      const P = {};
      const joinMark = host.mark();
      for (const d of defs) {
        const j = await joinOk(pool, url, d.name, d.clientId);
        P[d.key] = { ...d, client: j.client, id: j.reply.playerId, lane: j.reply.lane };
      }
      await host.waitState((s) => s.players.length === 2, { from: joinMark, label: '2 joined' });
      const startMark = host.mark();
      host.send({ type: 'host:start' });
      const racing = await host.waitState((s) => s.phase === 'racing', { from: startMark, timeout: 5000, label: 'racing' });
      const racingIdx = host.messages.indexOf(racing);
      const raceDeadline0 = racing.state.phaseEndsAt;
      const raceStart = raceDeadline0 - 30000;
      const round = racing.state.round;
      for (const key of Object.keys(P)) {
        P[key].drv = clicker(P[key].client, P[key].opts);
        drivers.push(P[key].drv);
        P[key].drv.start();
      }
      // A 先冲线 → closing=true，收尾截止 = min(30s, A 冲线时刻 + 5s)
      const closingMsg = await host.waitState((s) => s.phase === 'racing' && s.closing === true, { from: startMark, timeout: 28000, label: 'closing state (A finished)' });
      const closingIdx = host.messages.indexOf(closingMsg);
      const cs = closingMsg.state;
      assert.equal(cs.closing, true);
      const pA = byId(cs.players, P.A.id);
      const pB = byId(cs.players, P.B.id);
      assert.equal(pA.finished, true);
      assert.equal(pB.finished, false);
      assert.equal(pB.finishTimeMs, null);
      const tA = pA.finishTimeMs;
      assert.ok(Number.isInteger(tA) && tA >= 22000 && tA <= 26200, `A 应在约 23.7s 冲线: ${tA}`);
      assert.equal(pA.rank, 1);
      assert.equal(pB.rank, 2);
      const expectedEnd = Math.min(raceDeadline0, raceStart + tA + 5000);
      assert.equal(Number.isInteger(cs.phaseEndsAt), true, `closing phaseEndsAt 应为整数毫秒: ${cs.phaseEndsAt}`);
      assert.ok(Math.abs(cs.phaseEndsAt - expectedEnd) <= 1, `收尾截止应≈A 冲线 + 5s: ${cs.phaseEndsAt} vs ${expectedEnd}`);
      assert.ok(expectedEnd < raceDeadline0 - 500, '本局收尾窗口应早于 30s 截止');
      P.A.drv.stop();
      // 两人都在线：B 冲线后应立即结束（不等待收尾窗口到期）
      const finishedMsg = await host.waitState((s) => s.phase === 'finished', { from: closingIdx, timeout: 8000, label: 'finished immediately after B (2nd) finishes' });
      for (const d of drivers) d.stop();
      const finishedIdx = host.messages.indexOf(finishedMsg);
      const fs = finishedMsg.state;
      assertStateEnvelope(fs, 'all-finish finished state');
      assert.equal(fs.phase, 'finished');
      assert.equal(fs.round, round);
      assert.equal(fs.closing, false);
      assert.equal(fs.elapsedMs, 0);
      assert.ok(fs.phaseEndsAt - finishedMsg.serverTime >= 9900 && fs.phaseEndsAt - finishedMsg.serverTime <= 10010, `结果展示应为 10 秒: ${fs.phaseEndsAt - finishedMsg.serverTime}ms`);
      assert.equal(fs.players.length, 2);
      for (const p of fs.players) {
        assertStatePlayerShape(p, 'all-finish player');
        assert.equal(p.finished, true, '两名在线玩家都应真正冲线');
        assert.equal(p.distance, 200);
        assert.equal(p.speed, 0);
        assert.equal(p.tapRate, 0);
        assert.equal(p.shake, 0);
        assert.equal(p.connected, true);
      }
      const fA = byId(fs.players, P.A.id);
      const fB = byId(fs.players, P.B.id);
      const tB = fB.finishTimeMs;
      assert.equal(fA.finishTimeMs, tA);
      assert.equal(fA.rank, 1);
      assert.equal(fB.rank, 2);
      assert.ok(Number.isInteger(tB) && tB > tA, `B 冲线用时应大于 A: A=${tA} B=${tB}`);
      const windowEndMs = expectedEnd - raceStart;
      assert.ok(tB < windowEndMs - 300, `B 应在收尾窗口到期前冲线: B=${tB}, 窗口到期=${Math.round(windowEndMs)}`);
      const finishAtMs = finishedMsg.serverTime - raceStart;
      assert.ok(finishAtMs >= tB - 5 && finishAtMs <= tB + 250, `全部在线玩家冲线应立即结束：结束时刻应≈B 冲线时刻 ${tB}，实际 ${Math.round(finishAtMs)}（收尾窗口到期在 ${Math.round(windowEndMs)}）`);
      assert.ok(finishedMsg.serverTime < expectedEnd - 200, `不得等到收尾窗口到期才结束: serverTime=${finishedMsg.serverTime}, expectedEnd=${expectedEnd}`);
      // 收尾窗口内 tick：A 已 finished，B 始终未 finished（B 冲线的那一 tick 直接进入 finished，不再有 racing tick）
      const closingTicks = host.ticks(closingIdx + 1, finishedIdx);
      assert.ok(closingTicks.length > 30, `收尾期应有持续 racing tick: ${closingTicks.length}`);
      assert.ok(closingTicks.every((t) => t.phase === 'racing' && t.closing === true && t.phaseEndsAt === cs.phaseEndsAt), '收尾期 tick 应持续 closing=true 且 phaseEndsAt 不变');
      assert.ok(closingTicks.every((t) => {
        const a = tickPlayer(t, P.A.id);
        const b = tickPlayer(t, P.B.id);
        return a.finished === true && a.finishTimeMs === tA && a.rank === 1 && b.finished === false && b.finishTimeMs === null && b.rank === 2;
      }), 'B 冲线前所有 racing tick：A 已 finished、B 仍未 finished');
      const lastTick = closingTicks[closingTicks.length - 1];
      assert.ok(lastTick.serverTime - raceStart < windowEndMs - 100, '最后一个 racing tick 应早于收尾窗口到期');
      assert.ok(tickPlayer(lastTick, P.B.id).speed > 0.5, 'B 冲线前应保持奔跑速度');
      assert.ok(finishedMsg.serverTime - lastTick.serverTime <= 200, `B 冲线后应在下一轮循环立即结束（最后 racing tick 到 finished 的间隔）: ${finishedMsg.serverTime - lastTick.serverTime}ms`);
      // 清理：host:reset 回大厅、round 保留、两名玩家重置
      const rm = host.mark();
      host.send({ type: 'host:reset' });
      const lobby = await host.waitState((s) => s.phase === 'lobby', { from: rm, timeout: 1500, label: 'reset after all-finish race' });
      assertLobbyState(lobby.state, { round, players: 2, label: 'reset after all-finish' });
      assert.deepEqual(lobby.state.players.map((p) => p.id), [P.A.id, P.B.id]);
      for (const p of lobby.state.players) assertStatePlayerReset(p, 'all-finish reset player');
    } finally {
      for (const d of drivers) d.stop();
      await pool.closeAll();
    }
  });
}, { timeoutMs: 50000 });

// ===========================================================================
const summary = await suite.run();
process.exitCode = summary.failed > 0 ? 1 : 0;
