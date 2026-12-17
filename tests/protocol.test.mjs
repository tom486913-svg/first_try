// tests/protocol.test.mjs — 协议 / 服务端自动化验收（独立端口、自起自停 server.js、不触碰 8080/8443）
// 运行：node tests/protocol.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createSuite, sleep, waitUntil, installSignalCleanup } from './helpers/harness.mjs';
import { startServer, makeTempDir, removeDirSafe, ROOT } from './helpers/server.mjs';
import { rawRequest, getJson } from './helpers/http.mjs';
import { TestClient, wsUrl } from './helpers/client.mjs';
import { findFreePorts } from './helpers/ports.mjs';

const EXPECTED_CONFIG = {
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
const PNG_SIG = '89504e470d0a1a0a';

// ---- 进程级清理：任何退出路径都停掉子进程/连接 ----
const activeServers = new Set();
const activeClients = new Set();
installSignalCleanup(async () => {
  await Promise.all([...activeClients].map((c) => c.terminate().catch(() => null)));
  await Promise.all([...activeServers].map((s) => s.stop().catch(() => null)));
});

const suite = createSuite('protocol');

function tickPlayer(tick, id) {
  if (!tick || !Array.isArray(tick.players)) return null;
  return tick.players.find((p) => p.id === id) || null;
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

/** 向大屏连接发 screen:hello，取回一条最新 state（也会收到广播，取第一条即可）。 */
async function snapshot(screenClient) {
  const mark = screenClient.mark();
  screenClient.send({ type: 'screen:hello' });
  const msg = await screenClient.waitState(() => true, { from: mark, timeout: 2000, label: 'snapshot state' });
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

/** 20Hz 持续发送控制包，直到 stop() 或连接关闭。 */
function startControls(client, { button = false, shake = 0, intervalMs = 50 } = {}) {
  const timer = setInterval(() => {
    if (client.isOpen()) client.sendSilent({ type: 'player:control', button, shake });
  }, intervalMs);
  return { stop() { clearInterval(timer); } };
}

// ===========================================================================
// 1. HTTP 接口 / 页面 / 静态资源 / 404 / 405 / 路径穿越
// ===========================================================================
suite.test('HTTP：页面与静态资源、join-info、health、404/405、路径穿越防护', async () => {
  const [port] = await findFreePorts(18920, 1);
  await withServer({ name: 'http', port, noHttps: true }, async () => {
    // 大屏页面（/、/screen、/screen/）
    for (const p of ['/', '/screen', '/screen/']) {
      const res = await rawRequest({ port, path: p });
      assert.equal(res.status, 200, `${p} status`);
      assert.match(res.headers['content-type'], /text\/html/);
      assert.ok(res.body.includes('id="stage"'), `${p} 应返回大屏页面`);
      assert.equal(res.headers['x-content-type-options'], 'nosniff');
    }
    // 手机页面
    for (const p of ['/play', '/play/']) {
      const res = await rawRequest({ port, path: p });
      assert.equal(res.status, 200, `${p} status`);
      assert.match(res.headers['content-type'], /text\/html/);
      assert.ok(res.body.includes('id="join-form"'), `${p} 应返回手机控制器页面`);
    }
    // HEAD
    const head = await rawRequest({ port, path: '/screen', method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.body, '');
    assert.ok(Number(head.headers['content-length']) > 1000, 'HEAD 应带 Content-Length');

    // /api/health
    const health = await getJson(port, '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.json.ok, true);
    assert.equal(health.json.phase, 'lobby');
    assert.equal(health.json.round, 0);
    assert.equal(health.json.players, 0);
    assert.equal(health.json.httpsEnabled, false);
    assert.ok(typeof health.json.joinUrl === 'string' && health.json.joinUrl.endsWith('/play'));
    assert.ok(Math.abs(health.json.now - Date.now()) < 5000);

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

    // 静态资源与磁盘文件一致
    const staticChecks = [
      ['/css/screen.css', /text\/css/],
      ['/css/play.css', /text\/css/],
      ['/js/screen.js', /javascript/],
      ['/js/screen-track.js', /javascript/],
      ['/js/screen-audio.js', /javascript/],
      ['/js/play.js', /javascript/],
      ['/js/play-motion.js', /javascript/],
    ];
    for (const [p, ct] of staticChecks) {
      const res = await rawRequest({ port, path: p });
      assert.equal(res.status, 200, `${p} status`);
      assert.match(res.headers['content-type'], ct, `${p} content-type`);
      const disk = fs.readFileSync(path.join(ROOT, 'public', p.slice(1)));
      assert.equal(res.buffer.length, disk.length, `${p} 长度应与磁盘文件一致`);
      assert.ok(res.buffer.equals(disk), `${p} 内容应与磁盘文件一致`);
    }

    // 404 / favicon
    const nf = await rawRequest({ port, path: '/definitely-missing.html' });
    assert.equal(nf.status, 404);
    assert.match(nf.headers['content-type'], /text\/plain/);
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
      assert.ok(!res.body.includes('"dependencies"') && !res.body.includes('BEGIN PRIVATE KEY') && !res.body.includes('createServer('), `${p} 泄露了 protected 文件`);
    }
    const badPct = await rawRequest({ port, path: '/%E0%A4%A' });
    assert.equal(badPct.status, 400, '非法百分号编码应返回 400');
  });
});

// ===========================================================================
// 2. WS 基础：welcome / config / ping / 畸形与未知消息 / 连续控制包
// ===========================================================================
suite.test('WS 基础：welcome/config、ping-pong、畸形与未知消息 BAD_MESSAGE、错误码、连续控制包不崩溃', async () => {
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
      for (const [k, v] of Object.entries(EXPECTED_CONFIG)) assert.deepEqual(welcome.config[k], v, `welcome.config.${k}`);
      assert.deepEqual(welcome.state, { room: 'MAIN', phase: 'lobby', round: 0, phaseEndsAt: null, players: [] });

      // ping / pong（t 原样回传，支持数字、字符串、缺省）
      for (const t of [1760000000000, 123.5, 'seq-7', null]) {
        const mark = c.mark();
        c.send({ type: 'ping', t });
        const pong = await c.waitType('pong', { from: mark });
        assert.equal(pong.t, t === undefined ? null : t);
      }
      {
        const mark = c.mark();
        c.send({ type: 'ping' });
        const pong = await c.waitType('pong', { from: mark });
        assert.equal(pong.t, null, 'ping 无 t 时应回 pong t=null');
      }

      // 畸形 JSON / 非法结构 / 未知类型 → BAD_MESSAGE，且连接保持可用
      // 注意：{"type":"player:control"} 是合法消息类型（未加入时回 NOT_JOINED，不在此列）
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
      await expectError(c, () => c.send({ type: 'player:control', button: true, shake: 1 }), 'NOT_JOINED');
      await expectError(c, () => c.send({ type: 'player:leave' }), 'NOT_JOINED');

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
      assert.equal(rep.name, 'q');
      assert.equal(rep.clientId, 'A-b_12-9');
      assert.equal(rep.lane, 0);
      assert.equal(rep.color, EXPECTED_CONFIG.laneColors[0]);
      assert.equal(rep.round, 0);
      assert.equal(rep.reconnected, false);
      assert.match(rep.playerId, /^p\d+$/);
      const firstPid = rep.playerId;

      // 已加入连接不能重复加入 / 声明大屏 / 发主持人指令
      await expectError(c, () => c.send({ type: 'player:join', name: 'second', clientId: 'qa-client-0002' }), 'BAD_MESSAGE');
      await expectError(c, () => c.send({ type: 'screen:hello' }), 'BAD_MESSAGE');
      await expectError(c, () => c.send({ type: 'host:start' }), 'HOST_ONLY');

      // 大厅阶段的控制包被静默忽略（不回错误、不改变状态）
      mark = c.mark();
      c.send({ type: 'player:control', button: true, shake: 0.9 });
      await sleep(140);
      assert.equal(c.messages.slice(mark).filter((m) => m.type === 'error').length, 0, '大厅控制包不应报错');
      const observer = await pool.connect(url);
      const obsMark = observer.mark();
      observer.send({ type: 'screen:hello' });
      const obsState = (await observer.waitState(() => true, { from: obsMark, label: 'observer state' })).state;
      assert.equal(obsState.players.length, 1);
      assert.equal(obsState.players[0].id, firstPid);
      assert.equal(obsState.players[0].button, false, '大厅控制包不应改变 button');
      assert.equal(obsState.players[0].shake, 0, '大厅控制包不应改变 shake');

      // 主动退出后同一连接可以重新加入；64 位 clientId 边界
      mark = c.mark();
      c.send({ type: 'player:leave' });
      const afterLeave = await c.waitFor((m) => m.type === 'state' && m.state.players.length === 0, {
        from: mark, timeout: 2000, label: 'state after leave',
      });
      assert.equal(afterLeave.state.phase, 'lobby');
      mark = c.mark();
      c.send({ type: 'player:join', name: '长标识玩家', clientId: 'z'.repeat(64) });
      rep = await c.waitFor((m) => m.type === 'player:joined' || m.type === 'error', { from: mark, label: '64-char clientId join' });
      assert.equal(rep.type, 'player:joined', JSON.stringify(rep));
      assert.equal(rep.lane, 0);
      assert.equal(rep.name, '长标识玩家');
      assert.equal(rep.round, 0);

      // 连续控制包（250 条突发）：服务端不崩溃、连接不断、控制包不回报错
      const spam = await pool.connect(url);
      await joinOn(spam, '刷屏者', 'qa-spam-0001');
      const spamMark = spam.mark();
      for (let i = 0; i < 250; i += 1) {
        spam.sendSilent({ type: 'player:control', button: i % 2 === 0, shake: (i % 11) / 10 });
      }
      const spMark = spam.mark();
      spam.send({ type: 'ping', t: 'alive-after-spam' });
      const pong = await spam.waitType('pong', { from: spMark, timeout: 3000 });
      assert.equal(pong.t, 'alive-after-spam');
      await sleep(150);
      assert.equal(spam.messages.slice(spamMark).filter((m) => m.type === 'error').length, 0, '控制包超速应被静默丢弃而非报错');
      assert.equal(srv.exited, false, '服务端进程不应退出');
      const health = await getJson(port, '/api/health');
      assert.equal(health.status, 200);
      assert.equal(health.json.ok, true);
      assert.equal(health.json.players, 2);
      // 服务端仍能处理新连接
      const fresh = await pool.connect(url);
      const freshMark = fresh.mark();
      fresh.send({ type: 'ping', t: 'fresh' });
      const freshPong = await fresh.waitType('pong', { from: freshMark, timeout: 2500 });
      assert.equal(freshPong.t, 'fresh');
    } finally {
      await pool.closeAll();
    }
  });
});

// ===========================================================================
// 3. 大厅：8 人 / 第 9 人 ROOM_FULL / 昵称清洗截断 / 退出补位 / 掉线 / 顶号
// ===========================================================================
suite.test('大厅：8 人加入、第 9 人 ROOM_FULL、昵称清洗截断、退出补位、掉线移除、重连顶号', async () => {
  const [port] = await findFreePorts(18934, 1);
  await withServer({ name: 'lobby', port, noHttps: true }, async () => {
    const pool = makePool();
    const url = wsUrl(port);
    try {
      const host = await pool.connect(url);
      host.send({ type: 'screen:hello' });
      const hello = await host.waitState(() => true, { label: 'host hello' });
      assert.equal(hello.state.phase, 'lobby');
      assert.equal(hello.state.players.length, 0);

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
        const listed = stMsg.state.players[i];
        assert.equal(listed.id, j.reply.playerId);
        assert.equal(listed.name, nameCases[i].expected);
        assert.equal(listed.lane, i);
        assert.equal(listed.connected, true);
      }
      // 8 人全量状态
      let st = await snapshot(host);
      assert.equal(st.players.length, 8);
      assert.deepEqual(st.players.map((p) => p.id), joiners.map((j) => j.reply.playerId));
      assert.deepEqual(st.players.map((p) => p.lane), [0, 1, 2, 3, 4, 5, 6, 7]);
      assert.deepEqual(st.players.map((p) => p.name), nameCases.map((c) => c.expected));
      assert.equal(new Set(joiners.map((j) => j.reply.playerId)).size, 8, '玩家 id 唯一');
      assert.deepEqual(st.players.map((p) => p.color), EXPECTED_CONFIG.laneColors);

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
      assert.deepEqual(st.players.map((p) => p.lane), [0, 1, 2, 4, 5, 6, 7]);
      assert.equal(st.phase, 'lobby');
      // 已退出连接的控制/退出 → NOT_JOINED
      await expectError(p3.client, () => p3.client.send({ type: 'player:control', button: true, shake: 1 }), 'NOT_JOINED');
      await expectError(p3.client, () => p3.client.send({ type: 'player:leave' }), 'NOT_JOINED');

      // 新人补位：占用最小空 lane（3）
      mark = host.mark();
      const lateRep = await joinOn(late, '补位者', 'qa-lobby-0009');
      assert.equal(lateRep.lane, 3);
      assert.equal(lateRep.color, EXPECTED_CONFIG.laneColors[3]);
      st = (await host.waitState((s) => s.players.length === 8, { from: mark, label: 'late joined' })).state;
      assert.equal(st.players.find((p) => p.id === lateRep.playerId).lane, 3);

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

      // 顶号：新连接使用已有 clientId（lane 5 玩家）→ 恢复原玩家，旧连接 4001 被替换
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
      const p5now = st.players.find((p) => p.id === p5.reply.playerId);
      assert.equal(p5now.connected, true, '旧连接关闭不应把已被接管的玩家标为离线');
      assert.equal(st.players.filter((p) => p.name === nameCases[5].expected).length, 1);
      assert.equal(st.players.some((p) => p.name === '新名字不生效'), false);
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
suite.test('主持人权限、CANNOT_START、倒计时锁定、host:reset 与倒计时无人自动回大厅', async () => {
  const [port] = await findFreePorts(18941, 1);
  await withServer({ name: 'host', port, noHttps: true }, async () => {
    const pool = makePool();
    const url = wsUrl(port);
    try {
      const host = await pool.connect(url);
      host.send({ type: 'screen:hello' });
      await host.waitState(() => true, { label: 'host hello' });

      // 大厅无人时启动 → CANNOT_START
      await expectError(host, () => host.send({ type: 'host:start' }), 'CANNOT_START');
      let st = await snapshot(host);
      assert.equal(st.phase, 'lobby');
      assert.equal(st.round, 0);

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
      assert.equal(st.phase, 'lobby');
      assert.equal(st.round, 0);
      assert.equal(st.players.length, 2);

      // 大屏开始 → countdown（round+1，phaseEndsAt ≈ now+3000）
      mark = host.mark();
      const beforeStart = Date.now();
      host.send({ type: 'host:start' });
      const cd = await host.waitState((s) => s.phase === 'countdown', { from: mark, label: 'countdown' });
      st = cd.state;
      assert.equal(st.round, 1);
      assert.equal(st.players.length, 2);
      assert.ok(st.phaseEndsAt >= beforeStart + 2500 && st.phaseEndsAt <= Date.now() + 3200, `phaseEndsAt≈now+3000 (${st.phaseEndsAt - beforeStart}ms after send)`);
      for (const p of st.players) {
        assert.equal(p.distance, 0);
        assert.equal(p.speed, 0);
        assert.equal(p.rank, 0);
        assert.equal(p.finished, false);
      }
      const cdTick = await host.waitTick((t) => t.phase === 'countdown', { from: mark, label: 'countdown tick', timeout: 1000 });
      assert.ok(cdTick.remainingMs > 0 && cdTick.remainingMs <= 3000, `countdown remainingMs=${cdTick.remainingMs}`);
      assert.equal(cdTick.players.length, 2);
      assert.ok(cdTick.players.every((p) => p.rank === 0));

      // 倒计时期间控制包被忽略
      a.client.send({ type: 'player:control', button: true, shake: 1 });
      await sleep(160);
      const latestCd = host.latestTick();
      assert.equal(latestCd.phase, 'countdown');
      const ta = tickPlayer(latestCd, a.reply.playerId);
      assert.equal(ta.button, false, '倒计时阶段控制包不应生效');
      assert.equal(ta.shake, 0);
      assert.equal(ta.speed, 0);
      assert.equal(ta.distance, 0);

      // 倒计时期间新玩家加入 → ROOM_LOCKED
      const cConn = await pool.connect(url);
      await expectError(cConn, () => cConn.send({ type: 'player:join', name: '丙', clientId: 'qa-host-0003' }), 'ROOM_LOCKED');

      // 倒计时期间再次 host:start → CANNOT_START
      await expectError(host, () => host.send({ type: 'host:start' }), 'CANNOT_START');

      // 倒计时期间 host:reset → 立刻回大厅；round、玩家保留并重置
      mark = host.mark();
      host.send({ type: 'host:reset' });
      const reset1 = await host.waitState((s) => s.phase === 'lobby', { from: mark, timeout: 1500, label: 'reset during countdown' });
      assert.equal(reset1.state.round, 1, 'host:reset 不减少 round');
      assert.equal(reset1.state.phaseEndsAt, null);
      assert.equal(reset1.state.players.length, 2);
      for (const p of reset1.state.players) {
        assert.equal(p.connected, true);
        assert.equal(p.distance, 0);
        assert.equal(p.rank, 0);
      }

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
      assert.equal(st.round, 2);
      assert.ok(Math.abs(st.phaseEndsAt - (racing._recvAt + 30000)) <= 500, `racing phaseEndsAt ≈ recv+30000 (${st.phaseEndsAt - racing._recvAt}ms)`);
      const firstRaceTick = await host.waitTick((t) => t.phase === 'racing', { from: mark, label: 'first racing tick', timeout: 1000 });
      assert.ok(firstRaceTick.remainingMs > 28000 && firstRaceTick.remainingMs <= 30000, `remainingMs=${firstRaceTick.remainingMs}`);
      assert.ok(firstRaceTick.players.every((p) => p.distance === 0), 'racing 首个 tick 位移应为 0');
      // racing 阶段 rank 从该 tick 起即为实时名次（distance 均为 0 时按 lane 升序 1..N）
      assert.deepEqual(firstRaceTick.players.map((p) => p.rank), [1, 2, 3], 'racing 首个 tick 实时名次应为 1..N');

      // 比赛中控制生效：A 按住 0.9 秒后 speed≈0.58、distance 增加、rank 为实时名次
      const ctlA = startControls(a.client, { button: true, shake: 0 });
      await sleep(950);
      ctlA.stop();
      const runTick = host.latestTick();
      assert.equal(runTick.phase, 'racing');
      const pa = tickPlayer(runTick, a.reply.playerId);
      assert.ok(pa.distance > 2, `A 位移应增加: ${pa.distance}`);
      assert.ok(pa.speed > 0.5 && pa.speed <= 0.581, `A speed≈0.58: ${pa.speed}`);
      assert.equal(pa.button, true);
      assert.equal(pa.rank, 1, '领先者实时名次为 1');
      const others = runTick.players.filter((p) => p.id !== a.reply.playerId);
      assert.ok(others.every((p) => p.rank >= 2), '其余玩家实时名次 2/3');

      // 比赛中 host:reset → 立刻回大厅；round、玩家保留并重置
      mark = host.mark();
      host.send({ type: 'host:reset' });
      const reset2 = await host.waitState((s) => s.phase === 'lobby', { from: mark, timeout: 1500, label: 'reset during racing' });
      assert.equal(reset2.state.round, 2);
      assert.equal(reset2.state.phaseEndsAt, null);
      assert.equal(reset2.state.players.length, 3);
      for (const p of reset2.state.players) {
        assert.equal(p.connected, true);
        assert.equal(p.distance, 0);
        assert.equal(p.speed, 0);
        assert.equal(p.finished, false);
        assert.equal(p.rank, 0);
        assert.equal(p.button, false);
        assert.equal(p.shake, 0);
      }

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
      assert.equal(emptyLobby.state.round, 3);
      assert.equal(emptyLobby.state.phaseEndsAt, null);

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
      const back = await host.waitState((s) => s.phase === 'lobby', { from: mark, timeout: 4500, label: 'countdown empty -> lobby' });
      const elapsed = back._recvAt - tDisc;
      assert.ok(elapsed >= 2200 && elapsed <= 4000, `倒计时剩余约 3 秒后回大厅（实际 ${elapsed}ms）`);
      assert.equal(back.state.round, 4);
      assert.equal(back.state.players.length, 0, '掉线玩家应在回大厅时被清理');
      assert.equal(back.state.phaseEndsAt, null);
      st = await snapshot(host);
      assert.equal(st.phase, 'lobby');
      assert.equal(st.round, 4);
    } finally {
      await pool.closeAll();
    }
  });
});

// ===========================================================================
// 5. 输入断流 350ms：button/shake 清零、速度衰减、恢复后重新加速
// ===========================================================================
suite.test('输入断流：停止控制包约 350ms 后 button/shake 清零、速度衰减，恢复发包后重新加速', async () => {
  const [port] = await findFreePorts(18948, 1);
  await withServer({ name: 'input-timeout', port, noHttps: true }, async () => {
    const pool = makePool();
    const url = wsUrl(port);
    const timers = [];
    try {
      const host = await pool.connect(url);
      host.send({ type: 'screen:hello' });
      await host.waitState(() => true, { label: 'host hello' });
      let mark = host.mark();
      const a = await joinOk(pool, url, '断流测试', 'qa-timeout-01');
      await host.waitState((s) => s.players.length === 1, { from: mark, label: 'joined' });
      mark = host.mark();
      host.send({ type: 'host:start' });
      const racing = await host.waitState((s) => s.phase === 'racing', { from: mark, timeout: 5000, label: 'racing' });
      const racingIdx = host.messages.indexOf(racing);
      const ctl = startControls(a.client, { button: true, shake: 0 });
      timers.push(ctl);
      await sleep(1200);
      const t0 = host.latestTick();
      const p0 = tickPlayer(t0, a.reply.playerId);
      assert.ok(p0, 'player in tick');
      assert.ok(p0.speed > 0.55 && p0.speed <= 0.581, `speed≈0.58: ${p0.speed}`);
      assert.equal(p0.button, true);
      // 停止控制包，记录最后一次发送时刻
      ctl.stop();
      timers.splice(timers.indexOf(ctl), 1);
      const lastSendAt = Date.now();
      let staleTick = null;
      let staleAge = 0;
      await waitUntil(() => {
        for (const tk of host.ticks(racingIdx + 1)) {
          if (tk._recvAt < lastSendAt) continue;
          const p = tickPlayer(tk, a.reply.playerId);
          if (!p) continue;
          if (p.button === false) { staleTick = tk; staleAge = tk._recvAt - lastSendAt; return true; }
        }
        return false;
      }, { timeout: 1500, interval: 15, label: 'button cleared after input timeout' });
      const pClear = tickPlayer(staleTick, a.reply.playerId);
      assert.equal(pClear.shake, 0, '断流后 shake 清零');
      assert.ok(staleAge >= 320 && staleAge <= 720, `断流清理发生在 ${staleAge}ms（阈值 350ms）`);
      assert.ok(pClear.speed > 0.4, `清理瞬间速度仍在滑行: ${pClear.speed}`);
      const tClear = staleTick._recvAt;
      // 约 750ms 后速度明显衰减（decel 1.5/s，约 0.4 秒归零）
      await sleep(750);
      const tkAfter = host.latestTick();
      assert.ok(tkAfter._recvAt > tClear + 650);
      const pAfter = tickPlayer(tkAfter, a.reply.playerId);
      assert.equal(pAfter.button, false);
      assert.ok(pAfter.speed < pClear.speed - 0.25, `速度应衰减: ${pClear.speed} -> ${pAfter.speed}`);
      const dFrozenStart = pAfter.distance;
      await sleep(700);
      const tkEnd = host.latestTick();
      const pEnd = tickPlayer(tkEnd, a.reply.playerId);
      assert.ok(pEnd.speed <= 0.05, `速度应回落到 ~0: ${pEnd.speed}`);
      const drift = pEnd.distance - dFrozenStart;
      assert.ok(drift >= -0.01 && drift <= 0.6, `停稳后位移几乎不再增加: +${drift}m`);
      // 重新发包 → 重新加速
      const ctl2 = startControls(a.client, { button: true, shake: 0 });
      timers.push(ctl2);
      await sleep(700);
      const tkResume = host.latestTick();
      const pResume = tickPlayer(tkResume, a.reply.playerId);
      assert.equal(pResume.button, true);
      assert.ok(pResume.speed > 0.5, `恢复控制包后重新加速: ${pResume.speed}`);
    } finally {
      for (const t of timers) t.stop();
      await pool.closeAll();
    }
  });
});

// ===========================================================================
// 6. 完整一局：速度公式、名次、RACE_FINISHED、结果页重连、自动回大厅
// ===========================================================================
suite.test('完整一局：button≈0.58、shake(0.8)≈0.68、组合 clamp 1.0、冲线名次、finished 拒绝新玩家、自动回大厅(约10s)', async () => {
  const [port] = await findFreePorts(18955, 1);
  await withServer({ name: 'race', port, noHttps: true }, async () => {
    const pool = makePool();
    const url = wsUrl(port);
    const timers = [];
    try {
      const host = await pool.connect(url);
      host.send({ type: 'screen:hello' });
      await host.waitState(() => true, { label: 'host hello' });
      const defs = [
        { key: 'A', name: '按键甲', clientId: 'qa-race-A-0001', ctl: { button: true, shake: 0 }, target: 0.58 },
        { key: 'B', name: '摇动乙', clientId: 'qa-race-B-0001', ctl: { button: false, shake: 0.8 }, target: 0.68 },
        { key: 'C', name: '组合丙', clientId: 'qa-race-C-0001', ctl: { button: true, shake: 0.8 }, target: 1.0 },
      ];
      const players = {};
      let mark = host.mark();
      for (const d of defs) {
        const j = await joinOk(pool, url, d.name, d.clientId);
        players[d.key] = { ...d, client: j.client, playerId: j.reply.playerId, lane: j.reply.lane };
      }
      const joinedState = (await host.waitState((s) => s.players.length === 3, { from: mark, label: '3 joined' })).state;
      assert.deepEqual(joinedState.players.map((p) => p.lane), [0, 1, 2]);
      assert.deepEqual(Object.keys(players).map((k) => players[k].playerId), joinedState.players.map((p) => p.id));

      mark = host.mark();
      host.send({ type: 'host:start' });
      const countdown = await host.waitState((s) => s.phase === 'countdown' && s.round === 1, { from: mark, label: 'countdown' });
      assert.equal(countdown.state.players.length, 3);
      const racing = await host.waitState((s) => s.phase === 'racing', { from: mark, timeout: 5000, label: 'racing' });
      const racingIdx = host.messages.indexOf(racing);
      const racingAt = racing._recvAt;

      for (const key of Object.keys(players)) timers.push(startControls(players[key].client, players[key].ctl));

      // 采样窗口 [racing+2.1s, racing+3.6s]：三位玩家速度应稳定逼近各自目标
      while (Date.now() < racingAt + 3650) await sleep(60);
      const sampleStart = racingAt + 2100;
      const sampleEnd = racingAt + 3600;
      const sampleTicks = host.ticks(racingIdx + 1).filter((t) => t._recvAt >= sampleStart && t._recvAt <= sampleEnd);
      assert.ok(sampleTicks.length >= 25, `采样 tick 数量不足: ${sampleTicks.length}`);
      for (const key of Object.keys(players)) {
        const p = players[key];
        const rows = sampleTicks.map((t) => tickPlayer(t, p.playerId));
        assert.ok(rows.every(Boolean), `${key} 应出现在每个 tick 中`);
        const speeds = rows.map((r) => r.speed);
        const mean = speeds.reduce((sum, v) => sum + v, 0) / speeds.length;
        const max = Math.max(...speeds);
        const min = Math.min(...speeds);
        assert.ok(Math.abs(mean - p.target) <= 0.012, `${key} 平均速度 ${mean.toFixed(4)} 应≈${p.target}`);
        assert.ok(max <= p.target + 0.001, `${key} 最大速度 ${max} 不应超过目标 ${p.target}`);
        assert.ok(min >= p.target - 0.012, `${key} 最小速度 ${min} 偏低`);
        assert.ok(rows.every((r) => r.button === p.ctl.button), `${key} button 标志`);
        assert.ok(rows.every((r) => Math.abs(r.shake - p.ctl.shake) <= 0.001), `${key} shake 数值`);
        p.sampleMean = mean;
      }
      // 位移与实时名次：C > B > A
      const lastSample = sampleTicks[sampleTicks.length - 1];
      const sA = tickPlayer(lastSample, players.A.playerId);
      const sB = tickPlayer(lastSample, players.B.playerId);
      const sC = tickPlayer(lastSample, players.C.playerId);
      assert.ok(sC.distance > sB.distance && sB.distance > sA.distance, `距离排序 C(${sC.distance}) > B(${sB.distance}) > A(${sA.distance})`);
      assert.deepEqual([sC.rank, sB.rank, sA.rank], [1, 2, 3], '实时名次 C=1 B=2 A=3');
      assert.ok(sA.distance > 10, `A 采样期末位移应 >10m: ${sA.distance}`);

      // 等待全部冲线结束（A 最慢，约 racing+14.6s）
      const finishMsg = await host.waitState((s) => s.phase === 'finished', { from: racingIdx, timeout: 25000, label: 'finished' });
      for (const t of timers.splice(0)) t.stop();
      const finishIdx = host.messages.indexOf(finishMsg);
      const fAt = finishMsg._recvAt;
      const raceDur = fAt - racingAt;
      assert.ok(raceDur >= 11000 && raceDur <= 20000, `全部冲线耗时 ${raceDur}ms（预期约 14.6s）`);
      const fs = finishMsg.state;
      assert.equal(fs.round, 1);
      assert.equal(fs.players.length, 3);
      assert.deepEqual(fs.players.map((p) => p.id), [players.A.playerId, players.B.playerId, players.C.playerId], 'players 按 lane 升序');
      assert.deepEqual(fs.players.map((p) => p.rank), [3, 2, 1], '最终名次：A=3、B=2、C=1');
      for (const p of fs.players) {
        assert.equal(p.finished, true);
        assert.equal(p.distance, 80);
        assert.equal(p.speed, 0);
        assert.equal(p.button, false);
        assert.equal(p.shake, 0);
        assert.equal(p.connected, true);
      }
      assert.ok(fs.phaseEndsAt - fAt >= 9000 && fs.phaseEndsAt - fAt <= 10150, `结果页停留≈10s（phaseEndsAt - recv = ${fs.phaseEndsAt - fAt}ms）`);

      // 通过 racing tick 验证冲线顺序与过程名次
      const raceTicks = host.ticks(racingIdx, finishIdx);
      const firstFinished = raceTicks.find((t) => tickPlayer(t, players.C.playerId)?.finished);
      assert.ok(firstFinished, '应存在 C 已冲线而比赛仍在进行的 tick');
      assert.equal(tickPlayer(firstFinished, players.A.playerId).finished, false);
      assert.equal(tickPlayer(firstFinished, players.B.playerId).finished, false);
      assert.equal(tickPlayer(firstFinished, players.C.playerId).rank, 1);
      assert.equal(tickPlayer(firstFinished, players.B.playerId).rank, 2);
      assert.equal(tickPlayer(firstFinished, players.A.playerId).rank, 3);
      assert.equal(tickPlayer(firstFinished, players.C.playerId).speed, 0, '冲线后速度归零');
      const secondFinished = raceTicks.find((t) => tickPlayer(t, players.B.playerId)?.finished);
      assert.ok(secondFinished, '应存在 B 已冲线而 A 未完赛的 tick');
      assert.equal(tickPlayer(secondFinished, players.C.playerId).finished, true);
      assert.equal(tickPlayer(secondFinished, players.A.playerId).finished, false);
      assert.equal(tickPlayer(secondFinished, players.B.playerId).rank, 2);
      assert.equal(tickPlayer(secondFinished, players.A.playerId).rank, 3);
      assert.ok(raceTicks.some((t) => t.phase === 'racing' && tickPlayer(t, players.B.playerId)?.finished && !tickPlayer(t, players.A.playerId)?.finished), 'C、B 冲线后比赛应继续进行，等待 A');

      // finished 阶段：新玩家被拒绝（RACE_FINISHED）
      const late = await pool.connect(url);
      await expectError(late, () => late.send({ type: 'player:join', name: '迟到者', clientId: 'qa-race-D-0001' }), 'RACE_FINISHED');
      let snap = await snapshot(host);
      assert.equal(snap.phase, 'finished');
      assert.equal(snap.players.length, 3);
      assert.equal(snap.players.some((p) => p.name === '迟到者'), false);

      // finished 阶段：原玩家可用同一 clientId 重连恢复（旧连接 4001 被替换）
      const a2 = await pool.connect(url);
      const a2Mark = a2.mark();
      a2.send({ type: 'player:join', name: players.A.name, clientId: players.A.clientId });
      const a2Rep = await a2.waitFor((m) => m.type === 'player:joined' || m.type === 'error', { from: a2Mark, label: 'A reconnect in finished' });
      assert.equal(a2Rep.type, 'player:joined', JSON.stringify(a2Rep));
      assert.equal(a2Rep.reconnected, true);
      assert.equal(a2Rep.playerId, players.A.playerId);
      assert.equal(a2Rep.lane, 0);
      assert.equal(a2Rep.round, 1);
      const oldClosed = await players.A.client.waitClosed(2500);
      assert.equal(oldClosed.code, 4001, '旧连接应以 4001 被替换');
      await sleep(140);
      snap = await snapshot(host);
      assert.equal(snap.players.length, 3, '结果页重连不产生重复玩家');
      assert.equal(snap.players.find((p) => p.id === players.A.playerId).connected, true);

      // 自动回大厅：约 10 秒后，round 与玩家保留、比赛数据重置
      const lobbyMsg = await host.waitState((s) => s.phase === 'lobby', { from: finishIdx, timeout: 12500, label: 'auto return to lobby' });
      const lobbyElapsed = lobbyMsg._recvAt - fAt;
      assert.ok(lobbyElapsed >= 9300 && lobbyElapsed <= 11000, `结果页自动回大厅耗时 ${lobbyElapsed}ms（应≈10000ms）`);
      const ls = lobbyMsg.state;
      assert.equal(ls.round, 1, '自动回大厅后 round 保留');
      assert.equal(ls.phaseEndsAt, null);
      assert.equal(ls.players.length, 3, '自动回大厅后玩家保留');
      assert.deepEqual(ls.players.map((p) => p.lane), [0, 1, 2]);
      assert.deepEqual(ls.players.map((p) => p.id), [players.A.playerId, players.B.playerId, players.C.playerId], '玩家 id 保留');
      assert.deepEqual(ls.players.map((p) => p.name), ['按键甲', '摇动乙', '组合丙']);
      for (const p of ls.players) {
        assert.equal(p.connected, true);
        assert.equal(p.distance, 0);
        assert.equal(p.speed, 0);
        assert.equal(p.finished, false);
        assert.equal(p.rank, 0);
        assert.equal(p.button, false);
        assert.equal(p.shake, 0);
      }

      // 自动回大厅后可立刻开下一轮（round 递增，玩家沿用）
      const mark2 = host.mark();
      host.send({ type: 'host:start' });
      const nextCd = await host.waitState((s) => s.phase === 'countdown', { from: mark2, timeout: 1500, label: 'round 2 countdown' });
      assert.equal(nextCd.state.round, 2);
      assert.equal(nextCd.state.players.length, 3);
      const mark3 = host.mark();
      host.send({ type: 'host:reset' });
      await host.waitState((s) => s.phase === 'lobby' && s.round === 2, { from: mark3, timeout: 1500, label: 'reset round 2' });
    } finally {
      for (const t of timers) t.stop();
      await pool.closeAll();
    }
  });
}, { timeoutMs: 65000 });

// ===========================================================================
// 7. host:reset 取消自动回大厅；结果阶段保留；可再次开局
// ===========================================================================
suite.test('host:reset 取消结果自动回大厅：立即回 lobby、取消 10 秒定时器、玩家/round 保留', async () => {
  const [port] = await findFreePorts(18962, 1);
  await withServer({ name: 'reset-cancel', port, noHttps: true }, async () => {
    const pool = makePool();
    const url = wsUrl(port);
    const timers = [];
    try {
      const host = await pool.connect(url);
      host.send({ type: 'screen:hello' });
      await host.waitState(() => true, { label: 'host hello' });
      let mark = host.mark();
      const a = await joinOk(pool, url, '独跑者', 'qa-reset-0001');
      await host.waitState((s) => s.players.length === 1, { from: mark, label: 'joined' });
      mark = host.mark();
      host.send({ type: 'host:start' });
      const racing = await host.waitState((s) => s.phase === 'racing', { from: mark, timeout: 5000, label: 'racing' });
      const racingAt = racing._recvAt;
      timers.push(startControls(a.client, { button: true, shake: 1.0 }));
      const finished = await host.waitState((s) => s.phase === 'finished', { from: mark, timeout: 15000, label: 'finished (single player crosses)' });
      for (const t of timers.splice(0)) t.stop();
      const fAt = finished._recvAt;
      const raceDur = fAt - racingAt;
      assert.ok(raceDur >= 8200 && raceDur <= 10200, `单人全程耗时 ${raceDur}ms（预期约 8.7s）`);
      const fs = finished.state;
      assert.equal(fs.round, 1);
      assert.equal(fs.players.length, 1);
      assert.equal(fs.players[0].finished, true);
      assert.equal(fs.players[0].rank, 1);
      assert.equal(fs.players[0].distance, 80);
      assert.ok(fs.phaseEndsAt - fAt >= 9000 && fs.phaseEndsAt - fAt <= 10150, `结果页 10 秒定时（${fs.phaseEndsAt - fAt}ms）`);
      const autoDeadline = fs.phaseEndsAt;

      // 结果展示 1.2 秒后主持人重置：应早于自动回大厅时间点
      await sleep(1200);
      let snap = await snapshot(host);
      assert.equal(snap.phase, 'finished', '1.2 秒后应仍在结果展示');
      const resetMark = host.mark();
      host.send({ type: 'host:reset' });
      const resetMsg = await host.waitState((s) => s.phase === 'lobby', { from: resetMark, timeout: 1500, label: 'host:reset during finished' });
      assert.ok(resetMsg._recvAt < autoDeadline, '重置应早于自动回大厅时间点');
      const rs = resetMsg.state;
      assert.equal(rs.round, 1);
      assert.equal(rs.phaseEndsAt, null);
      assert.equal(rs.players.length, 1);
      assert.equal(rs.players[0].id, a.reply.playerId);
      assert.equal(rs.players[0].name, '独跑者');
      assert.equal(rs.players[0].distance, 0);
      assert.equal(rs.players[0].speed, 0);
      assert.equal(rs.players[0].rank, 0);
      assert.equal(rs.players[0].finished, false);
      assert.equal(rs.players[0].button, false);
      assert.equal(rs.players[0].shake, 0);

      // 等到原自动回大厅时间点之后再确认：没有任何重复 state 广播、状态仍为 lobby
      const waitMs = autoDeadline - Date.now() + 900;
      if (waitMs > 0) await sleep(waitMs);
      const resetIdx = host.messages.indexOf(resetMsg);
      const statesAfterReset = host.states(resetIdx + 1);
      assert.equal(statesAfterReset.length, 0, `host:reset 后不应再出现自动 state 广播（实际 ${statesAfterReset.length} 条）`);
      snap = await snapshot(host);
      assert.equal(snap.phase, 'lobby');
      assert.equal(snap.round, 1);
      assert.equal(snap.players.length, 1);

      // 重置后仍可正常开下一轮
      const m2 = host.mark();
      host.send({ type: 'host:start' });
      const cd2 = await host.waitState((s) => s.phase === 'countdown' && s.round === 2, { from: m2, timeout: 1500, label: 'round 2 countdown after reset' });
      assert.equal(cd2.state.players.length, 1);
      const m3 = host.mark();
      host.send({ type: 'host:reset' });
      await host.waitState((s) => s.phase === 'lobby' && s.round === 2, { from: m3, timeout: 1500, label: 'reset round 2' });
    } finally {
      for (const t of timers) t.stop();
      await pool.closeAll();
    }
  });
}, { timeoutMs: 45000 });

// ===========================================================================
// 8. 比赛中掉线：6 秒宽限期内重连恢复；超时移除；结果保留到回大厅
// ===========================================================================
suite.test('比赛中掉线：6 秒内重连恢复身份与距离；超时（约 6 秒）被移除并广播；host:reset 只保留在线玩家', async () => {
  const [port] = await findFreePorts(18969, 1);
  await withServer({ name: 'reconnect', port, noHttps: true }, async () => {
    const pool = makePool();
    const url = wsUrl(port);
    const timers = [];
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
      timers.push(startControls(a.client, { button: true, shake: 0 }));
      timers.push(startControls(b.client, { button: true, shake: 0 }));
      await sleep(1800);
      let tk = host.latestTick();
      const aBefore = tickPlayer(tk, a.reply.playerId);
      const bBefore = tickPlayer(tk, b.reply.playerId);
      assert.ok(aBefore.distance > 5 && bBefore.distance > 5, `racing 1.8s 后应有位移: A=${aBefore.distance} B=${bBefore.distance}`);
      assert.ok(aBefore.speed > 0.5 && bBefore.speed > 0.5);

      // A 异常掉线（非主动退出）：保留 6 秒宽限期
      mark = host.mark();
      await a.client.terminate();
      const awayMsg = await host.waitState((s) => s.phase === 'racing' && s.players.find((p) => p.id === a.reply.playerId)?.connected === false, { from: mark, timeout: 2000, label: 'A offline' });
      const awayA = awayMsg.state.players.find((p) => p.id === a.reply.playerId);
      assert.equal(awayMsg.state.players.length, 2, '6 秒宽限期内玩家仍保留');
      assert.equal(awayA.connected, false);
      assert.equal(awayMsg.state.players.find((p) => p.id === b.reply.playerId).connected, true);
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
      assert.equal(rep.round, 1);
      assert.equal(rep.name, '重连甲');
      const rejoinMsg = await host.waitState((s) => s.players.find((p) => p.id === a.reply.playerId)?.connected === true && s.players.length === 2, { from: mark, label: 'A back online' });
      const rejoinA = rejoinMsg.state.players.find((p) => p.id === a.reply.playerId);
      assert.ok(rejoinA.distance >= dAway, `重连后距离不回退: ${dAway} -> ${rejoinA.distance}`);
      assert.ok(rejoinA.distance < aBefore.distance + 15, '重连后距离没有异常跳变');
      const dRejoin = rejoinA.distance;
      timers.push(startControls(a2, { button: true, shake: 0 }));
      await sleep(1500);
      tk = host.latestTick();
      const aAfter = tickPlayer(tk, a.reply.playerId);
      assert.ok(aAfter, '重连后玩家应重新出现在 tick 中');
      assert.ok(aAfter.distance > dRejoin + 3, `重连后距离继续增长: ${dRejoin} -> ${aAfter.distance}`);
      assert.ok(aAfter.speed > 0.5, `重连后速度恢复: ${aAfter.speed}`);
      assert.equal(tk.players.filter((p) => p.id === a.reply.playerId).length, 1, '不应出现重复玩家');
      assert.equal(tk.players.length, 2);

      // B 掉线后不重连：约 6 秒后从 players 移除并广播
      mark = host.mark();
      await b.client.terminate();
      const bAway = await host.waitState((s) => s.players.find((p) => p.id === b.reply.playerId)?.connected === false, { from: mark, timeout: 2000, label: 'B offline' });
      const bAwayAt = bAway._recvAt;
      const removed = await host.waitState((s) => s.phase === 'racing' && s.players.length === 1 && !s.players.some((p) => p.id === b.reply.playerId), { from: mark, timeout: 7600, label: 'B evicted after grace' });
      const evictElapsed = removed._recvAt - bAwayAt;
      assert.ok(evictElapsed >= 5600 && evictElapsed <= 7000, `宽限期移除耗时 ${evictElapsed}ms（应约 6000ms）`);
      assert.equal(removed.state.players.length, 1);
      assert.equal(removed.state.players[0].id, a.reply.playerId);
      assert.equal(removed.state.players[0].connected, true);

      // A 仍在比赛并继续前进
      await sleep(500);
      const tk2 = host.latestTick();
      assert.equal(tk2.phase, 'racing', '只剩 A 且未完赛时比赛应继续');
      const aStill = tickPlayer(tk2, a.reply.playerId);
      assert.ok(aStill.distance > aAfter.distance, '移除 B 后 A 继续比赛');
      // host:reset → 大厅只保留仍在线的 A（B 已被移除，不会被带回大厅）
      mark = host.mark();
      host.send({ type: 'host:reset' });
      const lobby = await host.waitState((s) => s.phase === 'lobby', { from: mark, timeout: 1500, label: 'reset to lobby' });
      assert.equal(lobby.state.players.length, 1, '回大厅时移除断线超时的 B');
      assert.equal(lobby.state.players[0].id, a.reply.playerId);
      assert.equal(lobby.state.players[0].name, '重连甲');
      assert.equal(lobby.state.round, 1);
    } finally {
      for (const t of timers) t.stop();
      await pool.closeAll();
    }
  });
}, { timeoutMs: 40000 });

// ===========================================================================
// 9. 限时 30 秒：按距离补齐名次（未冲线者 finished=true）
// ===========================================================================
suite.test('限时 30 秒：按距离补名次并置 finished=true（未冲线者 distance<80），约 30 秒结束', async () => {
  const [port] = await findFreePorts(18976, 1);
  await withServer({ name: 'time-limit', port, noHttps: true }, async () => {
    const pool = makePool();
    const url = wsUrl(port);
    const timers = [];
    let bStopTimer = null;
    try {
      const host = await pool.connect(url);
      host.send({ type: 'screen:hello' });
      await host.waitState(() => true, { label: 'host hello' });
      let mark = host.mark();
      const a = await joinOk(pool, url, '冲刺甲', 'qa-limit-0001');
      const b = await joinOk(pool, url, '慢跑乙', 'qa-limit-0002');
      const c = await joinOk(pool, url, '原地丙', 'qa-limit-0003');
      await host.waitState((s) => s.players.length === 3, { from: mark, label: '3 joined' });
      mark = host.mark();
      host.send({ type: 'host:start' });
      const racing = await host.waitState((s) => s.phase === 'racing', { from: mark, timeout: 5000, label: 'racing' });
      const racingIdx = host.messages.indexOf(racing);
      const racingAt = racing._recvAt;
      assert.ok(racing.state.phaseEndsAt - racingAt >= 29500 && racing.state.phaseEndsAt - racingAt <= 30500, `racing phaseEndsAt 应为 30 秒（${racing.state.phaseEndsAt - racingAt}ms）`);
      // A 全速（button+shake 1.0 → clamp 1.0）；B 只按住 10 秒（约 56m，不会冲线）；C 不操作（0m）
      timers.push(startControls(a.client, { button: true, shake: 1.0 }));
      const bCtl = startControls(b.client, { button: true, shake: 0 });
      timers.push(bCtl);
      bStopTimer = setTimeout(() => bCtl.stop(), 10000);
      const finished = await host.waitState((s) => s.phase === 'finished', { from: racingIdx, timeout: 34500, label: 'time-limit finished' });
      for (const t of timers.splice(0)) t.stop();
      if (bStopTimer) clearTimeout(bStopTimer);
      const fAt = finished._recvAt;
      const limitDuration = fAt - racingAt;
      assert.ok(limitDuration >= 29300 && limitDuration <= 30900, `限时结束耗时 ${limitDuration}ms（应约 30000ms）`);
      const fs = finished.state;
      assert.equal(fs.round, 1);
      assert.equal(fs.players.length, 3);
      const fa = fs.players.find((p) => p.id === a.reply.playerId);
      const fb = fs.players.find((p) => p.id === b.reply.playerId);
      const fc = fs.players.find((p) => p.id === c.reply.playerId);
      assert.equal(fa.finished, true);
      assert.equal(fa.rank, 1);
      assert.equal(fa.distance, 80);
      assert.equal(fb.finished, true, '未完赛者在结束后也应 finished=true');
      assert.equal(fb.rank, 2, 'B 按距离补第 2 名');
      assert.ok(fb.distance >= 45 && fb.distance <= 64, `B 限时结束时距离约 56m: ${fb.distance}`);
      assert.ok(fb.distance < 80 - 0.05, 'B 未真正冲线（distance<79.95）');
      assert.equal(fc.finished, true);
      assert.equal(fc.rank, 3, 'C 原地未动仍补第 3 名');
      assert.equal(fc.distance, 0);
      assert.ok(fs.phaseEndsAt - fAt >= 9000 && fs.phaseEndsAt - fAt <= 10150, `结束后自动回大厅 10 秒（${fs.phaseEndsAt - fAt}ms）`);
      for (const p of fs.players) {
        assert.equal(p.speed, 0);
        assert.equal(p.button, false);
        assert.equal(p.shake, 0);
      }
      // tick 证据：A 约 8.7 秒冲线，之后比赛继续进行（B、C 未完赛）
      const raceTicks = host.ticks(racingIdx, host.messages.indexOf(finished));
      const aFinishTick = raceTicks.find((t) => tickPlayer(t, a.reply.playerId)?.finished);
      assert.ok(aFinishTick, '应观察到 A 冲线的 tick');
      const aFinishAt = aFinishTick._recvAt - racingAt;
      assert.ok(aFinishAt >= 8000 && aFinishAt <= 10200, `A 冲线时刻约 8.7s: ${aFinishAt}ms`);
      const afterA = raceTicks.filter((t) => t._recvAt > aFinishTick._recvAt + 1500);
      assert.ok(afterA.length > 20, 'A 冲线后仍应有持续 racing tick');
      for (const t of afterA.slice(0, 20)) {
        assert.equal(t.phase, 'racing', 'A 冲线后比赛不应提前结束');
        const ta = tickPlayer(t, a.reply.playerId);
        const tb = tickPlayer(t, b.reply.playerId);
        const tc = tickPlayer(t, c.reply.playerId);
        assert.equal(ta.finished, true);
        assert.equal(ta.rank, 1);
        assert.equal(tb.finished, false, 'B 在 A 冲线 1.5 秒后仍未冲线');
        assert.equal(tb.rank, 2);
        assert.equal(tc.rank, 3);
        assert.equal(tickPlayer(t, c.reply.playerId).finished, false);
      }
      const lastTick = raceTicks[raceTicks.length - 1];
      assert.ok(lastTick._recvAt - racingAt > 28000, `最后一个 racing tick 应接近 30 秒: +${lastTick._recvAt - racingAt}ms`);
      assert.equal(lastTick.phase, 'racing');
      assert.equal(tickPlayer(lastTick, b.reply.playerId).finished, false, '限时到点前 B 仍未 finished');
    } finally {
      for (const t of timers) t.stop();
      if (bStopTimer) clearTimeout(bStopTimer);
      await pool.closeAll();
    }
  });
}, { timeoutMs: 60000 });

// ===========================================================================
// 10. HTTPS 启动 + wss 连接（临时 CERT_DIR + rejectUnauthorized:false）
// ===========================================================================
suite.test('HTTPS + wss：临时 CERT_DIR 自签证书、HTTPS join-info/页面、wss 握手与广播、默认校验拒绝自签', async () => {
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

      // HTTPS 页面
      for (const [p, marker] of [['/screen', 'id="stage"'], ['/play', 'id="join-form"']]) {
        const res = await rawRequest({ protocol: 'https:', port: httpsPort, path: p, timeout: 8000 });
        assert.equal(res.status, 200, `https ${p}`);
        assert.match(res.headers['content-type'], /text\/html/);
        assert.ok(res.body.includes(marker));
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
        assert.equal(welcome.state.phase, 'lobby');
        assert.deepEqual(welcome.config.room, 'MAIN');
        wssHost.send({ type: 'screen:hello' });
        const hostMark = wssHost.mark();
        await wssHost.waitState(() => true, { from: hostMark, label: 'wss host hello' });

        const wssPlayer = await pool.connect(wsUrl(httpsPort, { https: true }));
        await wssPlayer.waitType('welcome');
        const pMark = wssPlayer.mark();
        wssPlayer.send({ type: 'player:join', name: '安全玩家', clientId: 'qa-wss-0001' });
        const rep = await wssPlayer.waitFor((m) => m.type === 'player:joined' || m.type === 'error', { from: pMark, label: 'wss join' });
        assert.equal(rep.type, 'player:joined', JSON.stringify(rep));
        assert.equal(rep.lane, 0);
        const stMsg = await wssHost.waitState((s) => s.players.length === 1, { from: pMark, label: 'wss state broadcast' });
        assert.equal(stMsg.state.players[0].name, '安全玩家');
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
const summary = await suite.run();
process.exitCode = summary.failed > 0 ? 1 : 0;
