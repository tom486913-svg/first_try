// tests/e2e.test.mjs — 真实 Chrome（playwright-core + 本机 Chrome）联调验收
// 运行：node tests/e2e.test.mjs     截图输出：test-results/final/
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { createSuite, sleep, waitUntil, installSignalCleanup } from './helpers/harness.mjs';
import { startServer, ROOT } from './helpers/server.mjs';
import { rawRequest } from './helpers/http.mjs';
import { TestClient, wsUrl } from './helpers/client.mjs';
import { findFreePorts } from './helpers/ports.mjs';

const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const SHOT_DIR = path.join(ROOT, 'test-results', 'final');
fs.mkdirSync(SHOT_DIR, { recursive: true });
const shotPath = (name) => path.join(SHOT_DIR, name);
if (!fs.existsSync(CHROME)) throw new Error(`找不到 Chrome：${CHROME}（可用环境变量 CHROME_PATH 指定）`);

const [port] = await findFreePorts(18990, 1);
const srv = await startServer({ name: 'e2e', port, noHttps: true });
const BASE = `http://127.0.0.1:${port}`;
const WS = wsUrl(port);

let browser = null;
let browserClosed = false;
installSignalCleanup(async () => {
  if (browser && !browserClosed) { try { await browser.close(); } catch { /* ignore */ } }
  try { await srv.stop(); } catch { /* ignore */ }
});

// 关闭后台节流，保证多页面并行时 20Hz 控制定时器不被降频
const LAUNCH_ARGS = [
  '--disable-gpu',
  '--autoplay-policy=no-user-gesture-required',
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  '--disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling',
  '--no-first-run',
  '--no-default-browser-check',
  '--mute-audio',
];

async function getBrowser() {
  if (!browser) browser = await chromium.launch({ executablePath: CHROME, headless: true, args: LAUNCH_ARGS });
  return browser;
}

const suite = createSuite('e2e');

function makeIssueSink(tag) {
  const issues = [];
  return {
    issues,
    attach(page, label = tag) {
      page.on('pageerror', (err) => issues.push(`[${label}] pageerror: ${err.message}`));
      page.on('console', (msg) => {
        if (msg.type() === 'error') issues.push(`[${label}] console.error: ${msg.text()}`);
      });
      page.on('requestfailed', (req) => {
        const reason = (req.failure() && req.failure().errorText) || 'unknown';
        if (reason.includes('ERR_ABORTED')) return; // reload/关闭页面引起的中断不计
        issues.push(`[${label}] requestfailed: ${req.method()} ${req.url()} (${reason})`);
      });
      page.on('response', (res) => {
        if (res.status() >= 400) issues.push(`[${label}] http ${res.status()}: ${res.url()}`);
      });
    },
  };
}

async function newDesktopPage(b, { width = 1920, height = 1080 } = {}) {
  const context = await b.newContext({ viewport: { width, height }, deviceScaleFactor: 1, locale: 'zh-CN' });
  const page = await context.newPage();
  return { context, page };
}
async function newMobilePage(b, { width = 390, height = 844 } = {}) {
  const context = await b.newContext({ viewport: { width, height }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'zh-CN' });
  const page = await context.newPage();
  return { context, page };
}

const waitView = (page, view, timeout = 8000) =>
  page.waitForFunction((v) => document.body.dataset.view === v, view, { timeout });
const waitPhase = (page, phase, timeout = 8000) =>
  page.waitForFunction((p) => document.getElementById('stage').dataset.phase === p, phase, { timeout });

async function waitScreenReady(page) {
  await page.waitForFunction(() => document.getElementById('netText')?.textContent === '已连接', null, { timeout: 9000 });
  await page.waitForFunction(() => {
    const im = document.getElementById('qrImg');
    return im && im.hidden === false && im.complete && im.naturalWidth > 0;
  }, null, { timeout: 9000 });
  await page.waitForFunction(() => /^https?:\/\//.test(document.getElementById('joinUrl')?.textContent || ''), null, { timeout: 6000 });
}

async function desktopMetrics(page) {
  return page.evaluate(() => {
    const st = document.getElementById('stage');
    const r = st.getBoundingClientRect();
    return {
      innerW: window.innerWidth, innerH: window.innerHeight,
      docW: document.documentElement.scrollWidth, docH: document.documentElement.scrollHeight,
      bodyW: document.body.scrollWidth, bodyH: document.body.scrollHeight,
      stage: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
    };
  });
}
function assertDesktopFits(m, vw, vh, label) {
  assert.ok(Math.abs(m.innerW - vw) <= 1 && Math.abs(m.innerH - vh) <= 1, `${label}: 视口应为 ${vw}x${vh}（实际 ${m.innerW}x${m.innerH}）`);
  assert.ok(m.docW <= m.innerW && m.docH <= m.innerH, `${label}: 不应出现滚动条（doc ${m.docW}x${m.docH}, viewport ${m.innerW}x${m.innerH}）`);
  assert.ok(m.bodyW <= m.innerW && m.bodyH <= m.innerH, `${label}: body 不应溢出（${m.bodyW}x${m.bodyH}, viewport ${m.innerW}x${m.innerH}）`);
  assert.ok(m.stage.left >= -1 && m.stage.top >= -1 && m.stage.right <= vw + 1 && m.stage.bottom <= vh + 1, `${label}: 舞台应完整位于视口内 ${JSON.stringify(m.stage)}`);
}

async function mobileMetrics(page) {
  return page.evaluate(() => {
    const view = Array.from(document.querySelectorAll('.view')).find((v) => !v.hidden) || null;
    const active = document.activeElement;
    return {
      view: document.body.dataset.view,
      innerW: window.innerWidth, innerH: window.innerHeight,
      docW: document.documentElement.scrollWidth, docH: document.documentElement.scrollHeight,
      viewScrollW: view ? view.scrollWidth : 0, viewClientW: view ? view.clientWidth : 0,
      viewScrollH: view ? view.scrollHeight : 0, viewClientH: view ? view.clientHeight : 0,
      activeTag: active ? active.tagName : '',
      activeId: active ? active.id : '',
    };
  });
}
function assertMobileNoHorizontalOverflow(m, label) {
  assert.ok(m.docW <= m.innerW, `${label}: 文档不应横向溢出（docW=${m.docW}, innerW=${m.innerW}）`);
  assert.ok(m.viewScrollW <= m.viewClientW + 1, `${label}: 当前视图不应横向溢出（${m.viewScrollW}/${m.viewClientW}）`);
}

function makeWsPool() {
  const clients = [];
  return {
    async connect(url, options) { const c = await TestClient.connect(url, options); clients.push(c); return c; },
    async closeAll() { await Promise.all(clients.splice(0).map((c) => c.close().catch(() => null))); },
  };
}
async function joinOn(client, name, clientId) {
  const mark = client.mark();
  client.send({ type: 'player:join', name, clientId });
  const reply = await client.waitFor((m) => m.type === 'player:joined' || m.type === 'error', { from: mark, label: `join(${name})` });
  assert.equal(reply.type, 'player:joined', `WS 加入失败: ${JSON.stringify(reply)}`);
  return reply;
}
function botControls(client, payload, intervalMs = 50) {
  const timer = setInterval(() => {
    if (client.isOpen()) client.sendSilent({ type: 'player:control', ...payload });
  }, intervalMs);
  return { stop() { clearInterval(timer); } };
}

// ===========================================================================
// 1. 大屏 1920×1080 / 1280×720：加载、二维码、无溢出、阶段切换、Enter 开始
// ===========================================================================
suite.test('大屏 1920×1080 与 1280×720：加载、二维码可见、无滚动条/溢出、阶段切换正常、Enter 开始', async () => {
  const b = await getBrowser();
  const sink = makeIssueSink('screen');
  await forceLobby();
  const { context, page } = await newDesktopPage(b, { width: 1920, height: 1080 });
  sink.attach(page, 'screen-1920');
  const pool = makeWsPool();
  const timers = [];
  try {
    await page.goto(`${BASE}/screen`, { waitUntil: 'domcontentloaded' });
    await waitScreenReady(page);
    const info = JSON.parse((await rawRequest({ port, path: '/api/join-info' })).body);
    const base = await page.evaluate(() => {
      const im = document.getElementById('qrImg');
      const pick = (id) => { const el = document.getElementById(id); const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
      return {
        phase: document.getElementById('stage').dataset.phase,
        startDisabled: document.getElementById('startBtn').disabled,
        qrSrc: im.src, qrNatural: [im.naturalWidth, im.naturalHeight], qrHidden: im.hidden,
        qrFallbackHidden: document.getElementById('qrFallback').hidden,
        qrBoxHasQr: document.getElementById('qrBox').classList.contains('has-qr'),
        joinUrl: document.getElementById('joinUrl').textContent.trim(),
        joinStatus: document.getElementById('joinStatusText').textContent,
        qrBox: pick('qrBox'), joinCard: pick('joinCard'), startBtn: pick('startBtn'), dockLobby: pick('dockLobby'),
      };
    });
    assert.equal(base.phase, 'lobby');
    assert.equal(base.startDisabled, true, '无人加入时开始按钮应禁用');
    assert.ok(base.qrSrc.startsWith('data:image/png;base64,'), `二维码应来自 join-info 的 qrDataUrl: ${base.qrSrc.slice(0, 32)}`);
    assert.equal(base.qrSrc, info.qrDataUrl, '页面二维码应与 /api/join-info 完全一致');
    assert.ok(base.qrNatural[0] > 0 && base.qrNatural[1] > 0 && base.qrHidden === false, '二维码图片应已加载且可见');
    assert.equal(base.qrFallbackHidden, true);
    assert.equal(base.qrBoxHasQr, true);
    assert.equal(base.joinUrl, info.joinUrl, '页面展示的加入链接应与 /api/join-info 一致');
    assert.match(base.joinUrl, new RegExp(`^http://[^/]+:${port}/play$`), 'joinUrl 应带实际 HTTP 端口');
    assert.match(base.joinStatus, /HTTP/, 'HTTP 模式应有降级提示');
    for (const key of ['qrBox', 'joinCard', 'startBtn', 'dockLobby']) {
      const r = base[key];
      assert.ok(r.w > 0 && r.h > 0, `${key} 应可见`);
      assert.ok(r.l >= -1 && r.t >= -1 && r.r <= 1921 && r.b <= 1081, `${key} 应在 1920×1080 视口内: ${JSON.stringify(r)}`);
    }
    assertDesktopFits(await desktopMetrics(page), 1920, 1080, '1920×1080 lobby(空)');

    // 通过 WS 加入 3 名模拟玩家（供大屏渲染与阶段切换）
    const host = await pool.connect(WS);
    host.send({ type: 'screen:hello' });
    await host.waitState(() => true, { label: 'host hello' });
    const names = ['闪烁阿蓝', '跳跳糖', '夜行侠'];
    const bots = [];
    const mark0 = host.mark();
    for (let i = 0; i < names.length; i += 1) {
      const c = await pool.connect(WS);
      const rep = await joinOn(c, names[i], `qa-e2e-t1-000${i + 1}`);
      bots.push({ c, pid: rep.playerId });
    }
    await host.waitState((s) => s.players.length === 3, { from: mark0, label: '3 bots joined' });
    timers.push(botControls(bots[0].c, { button: true, shake: 0 }));
    timers.push(botControls(bots[1].c, { button: false, shake: 0.45 }));
    timers.push(botControls(bots[2].c, { button: true, shake: 0.3 }));
    await page.waitForFunction(() => document.getElementById('joinCount').textContent === '3', null, { timeout: 4000 });
    await page.waitForFunction((ns) => {
      const texts = Array.from(document.querySelectorAll('.li-name')).map((e) => e.textContent);
      return ns.every((n) => texts.includes(n));
    }, names, { timeout: 4000 });
    await sleep(400);
    const lobby = await page.evaluate(() => ({
      startDisabled: document.getElementById('startBtn').disabled,
      hostRound: document.getElementById('hostRound').textContent,
      joinCount: document.getElementById('joinCount').textContent,
      laneInfos: document.querySelectorAll('#laneInfos .lane-info').length,
      laneNames: Array.from(document.querySelectorAll('.li-name')).map((e) => e.textContent),
    }));
    assert.equal(lobby.startDisabled, false, '有玩家后开始按钮应可用');
    assert.equal(lobby.joinCount, '3');
    assert.match(lobby.hostRound, /0?1/, '下一轮提示应为第 01 轮');
    assert.equal(lobby.laneInfos, 8, '八条赛道信息应渲染（空位也在 DOM 中）');
    assert.ok(names.every((n) => lobby.laneNames.includes(n)), '三名玩家昵称应出现在赛道信息中');
    assertDesktopFits(await desktopMetrics(page), 1920, 1080, '1920×1080 lobby(3人)');
    await page.screenshot({ path: shotPath('screen-lobby-players-1920x1080-t1.png') });

    // 大屏键盘 Enter 开始 → countdown
    await page.keyboard.press('Enter');
    await waitPhase(page, 'countdown', 2000);
    const cd = await page.evaluate(() => ({
      overlayHidden: document.getElementById('countdownOverlay').hidden,
      digit: document.getElementById('cdDigit').textContent,
      dockRaceDisplay: getComputedStyle(document.getElementById('dockRace')).display,
      dockLobbyDisplay: getComputedStyle(document.getElementById('dockLobby')).display,
      phase: document.getElementById('stage').dataset.phase,
    }));
    assert.equal(cd.overlayHidden, false, 'countdown 阶段应显示倒计时遮罩');
    assert.match(cd.digit, /^[1-9]$/, `倒计时数字: ${cd.digit}`);
    assert.equal(cd.dockRaceDisplay, 'flex', 'countdown 阶段应显示比赛 dock');
    assert.equal(cd.dockLobbyDisplay, 'none', 'countdown 阶段大厅 dock 应隐藏');
    assertDesktopFits(await desktopMetrics(page), 1920, 1080, '1920×1080 countdown');

    // 倒计时结束 → racing
    await waitPhase(page, 'racing', 5000);
    await page.waitForFunction(() => document.querySelectorAll('.lb-card').length === 3, null, { timeout: 3000 });
    await sleep(900);
    const race = await page.evaluate(() => ({
      clockHidden: document.getElementById('raceClock').hidden,
      countdownHidden: document.getElementById('countdownOverlay').hidden,
      rcDigits: document.getElementById('rcDigits').textContent,
      rcRound: document.getElementById('rcRound').textContent,
      lbCards: document.getElementById('lbCards').querySelectorAll('.lb-card').length,
      lbNames: Array.from(document.querySelectorAll('.lb-card .lbc-name')).map((e) => e.textContent),
    }));
    assert.equal(race.clockHidden, false, 'racing 阶段应显示比赛计时');
    assert.equal(race.countdownHidden, true, 'racing 阶段倒计时遮罩应隐藏');
    const digits = parseFloat(race.rcDigits);
    assert.ok(Number.isFinite(digits) && digits > 20 && digits < 30, `比赛剩余时间应递减: ${race.rcDigits}`);
    assert.match(race.rcRound, /ROUND\s*0?1/i, `轮次应为 ROUND 01: ${race.rcRound}`);
    assert.equal(race.lbCards, 3);
    assert.deepEqual(race.lbNames, names);
    await page.waitForFunction(() => Array.from(document.querySelectorAll('.lb-card .lbc-dist b')).some((e) => parseFloat(e.textContent) > 0.5), null, { timeout: 5000 });
    await sleep(200);
    assertDesktopFits(await desktopMetrics(page), 1920, 1080, '1920×1080 racing');
    await page.screenshot({ path: shotPath('screen-racing-1920x1080-t1.png') });

    // 1280×720：racing 缩放适配、继续正常刷新
    await page.setViewportSize({ width: 1280, height: 720 });
    await sleep(550);
    assertDesktopFits(await desktopMetrics(page), 1280, 720, '1280×720 racing');
    const beforeClock = parseFloat(await page.locator('#rcDigits').textContent());
    await sleep(450);
    const afterClock = parseFloat(await page.locator('#rcDigits').textContent());
    assert.ok(afterClock < beforeClock, `1280×720 下比赛时钟应继续递减: ${beforeClock} -> ${afterClock}`);
    await page.screenshot({ path: shotPath('screen-racing-1280x720.png') });

    // 大屏按 R 重置回大厅（1280×720）
    await page.keyboard.press('r');
    await waitPhase(page, 'lobby', 2500);
    await page.waitForFunction(() => getComputedStyle(document.getElementById('dockLobby')).display !== 'none', null, { timeout: 3000 });
    await sleep(450);
    const back = await page.evaluate(() => ({
      joinCount: document.getElementById('joinCount').textContent,
      startDisabled: document.getElementById('startBtn').disabled,
      hostRound: document.getElementById('hostRound').textContent,
      resultsOpen: document.getElementById('results').classList.contains('is-open'),
      overlayHidden: document.getElementById('countdownOverlay').hidden,
      dockLobbyDisplay: getComputedStyle(document.getElementById('dockLobby')).display,
    }));
    assert.equal(back.resultsOpen, false);
    assert.equal(back.overlayHidden, true);
    assert.equal(back.dockLobbyDisplay, 'grid');
    assert.equal(back.joinCount, '3', '重置回大厅后玩家应保留');
    assert.equal(back.startDisabled, false);
    assert.match(back.hostRound, /02/, `重置后下一次应为第 02 轮: ${back.hostRound}`);
    assertDesktopFits(await desktopMetrics(page), 1280, 720, '1280×720 lobby(重置后)');
    await page.screenshot({ path: shotPath('screen-lobby-1280x720.png') });
    // 大厅停留 1.5 秒不应自动开赛（重置前的倒计时/比赛已彻底取消）
    await sleep(1500);
    const stillPhase = await page.evaluate(() => document.getElementById('stage').dataset.phase);
    assert.equal(stillPhase, 'lobby');
    assert.deepEqual(sink.issues, [], '大屏页面不应有 console/page error 或失败请求');
  } finally {
    for (const t of timers) t.stop();
    await pool.closeAll();
    await context.close();
  }
}, { timeoutMs: 40000 });

async function snapshotState(observer) {
  const mark = observer.mark();
  observer.send({ type: 'screen:hello' });
  const msg = await observer.waitState(() => true, { from: mark, timeout: 2000, label: 'snapshot' });
  return msg.state;
}
const playerIn = (tick, id) => (tick && Array.isArray(tick.players) ? tick.players.find((p) => p.id === id) || null : null);
const ticksSince = (client, mark) => client.messages.slice(mark).filter((m) => m.type === 'tick');
const lastTickSince = (client, mark) => { const list = ticksSince(client, mark); return list[list.length - 1] || null; };
async function pressAt(page, selector) {
  const box = await page.locator(selector).boundingBox();
  assert.ok(box && box.width > 0 && box.height > 0, `${selector} 应可见`);
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  return { x, y, box };
}
/** 测试开始前把房间强制归位到 lobby（清理上一用例可能遗留的掉线/进行中状态）。 */
async function forceLobby() {
  const c = await TestClient.connect(WS);
  try {
    c.send({ type: 'screen:hello' });
    await c.waitState(() => true, { timeout: 2500, label: 'forceLobby hello' }).catch(() => null);
    c.send({ type: 'host:reset' });
    await sleep(150);
  } finally {
    await c.close().catch(() => null);
  }
}

// ===========================================================================
// 3. 全流程：2 控制器 + 大屏（含大厅/比赛 reload、按住加速/点按蓄力、结果页、返回大厅）
// ===========================================================================
suite.test('全流程（2 控制器 + 大屏）：加入、大厅 reload 自动重连、开始→倒计时→比赛、按住加速/点按蓄力、松开回落、比赛中 reload 恢复、完赛与领奖台、返回大厅', async () => {
  const b = await getBrowser();
  const sink = makeIssueSink('flow');
  await forceLobby();
  const desktop = await newDesktopPage(b, { width: 1920, height: 1080 });
  const envA = await newMobilePage(b, { width: 390, height: 844 });
  const envB = await newMobilePage(b, { width: 390, height: 844 });
  const screen = desktop.page;
  const phoneA = envA.page;
  const phoneB = envB.page;
  sink.attach(screen, 'screen');
  sink.attach(phoneA, 'phone-小明');
  sink.attach(phoneB, 'phone-小红');
  const pool = makeWsPool();
  try {
    await screen.goto(`${BASE}/screen`, { waitUntil: 'domcontentloaded' });
    await waitScreenReady(screen);
    const obs = await pool.connect(WS);
    obs.send({ type: 'screen:hello' });
    await obs.waitState(() => true, { label: 'observer hello' });

    // ---- 加入：小明、小红（真实手机页面） ----
    for (const p of [phoneA, phoneB]) {
      await p.goto(`${BASE}/play`, { waitUntil: 'domcontentloaded' });
      await waitView(p, 'join');
    }
    await phoneA.fill('#name-input', '小明');
    await phoneA.click('#btn-join');
    await waitView(phoneA, 'lobby', 5000);
    await phoneA.waitForFunction(() => document.getElementById('lobby-name').textContent.trim() === '小明', null, { timeout: 3000 });
    await phoneB.fill('#name-input', '小红');
    await phoneB.click('#btn-join');
    await waitView(phoneB, 'lobby', 5000);
    await phoneB.waitForFunction(() => document.getElementById('lobby-name').textContent.trim() === '小红', null, { timeout: 3000 });
    await screen.waitForFunction(() => document.getElementById('joinCount').textContent === '2', null, { timeout: 4000 });
    await screen.waitForFunction(() => {
      const texts = Array.from(document.querySelectorAll('.li-name')).map((e) => e.textContent);
      return texts.includes('小明') && texts.includes('小红');
    }, null, { timeout: 4000 });
    const lobbyState = await snapshotState(obs);
    assert.equal(lobbyState.phase, 'lobby');
    assert.equal(lobbyState.players.length, 2);
    assert.equal(lobbyState.players.find((p) => p.name === '小明').lane, 0);
    assert.equal(lobbyState.players.find((p) => p.name === '小红').lane, 1);
    assert.equal((await phoneA.locator('#lobby-lane').textContent()).trim(), '#1 赛道');
    assert.equal((await phoneB.locator('#lobby-lane').textContent()).trim(), '#2 赛道');
    await sleep(450);
    await screen.screenshot({ path: shotPath('screen-lobby-players-1920x1080.png') });

    // ---- 刷新重连 (1)：等待大厅 reload 后自动重新加入 ----
    const aClientId = await phoneA.evaluate(() => localStorage.getItem('shakeRush.clientId'));
    const reloadLobbyAt = Date.now();
    await phoneA.reload({ waitUntil: 'domcontentloaded' });
    await waitView(phoneA, 'lobby', 6000);
    await phoneA.waitForFunction(() => document.getElementById('lobby-name').textContent.trim() === '小明', null, { timeout: 4000 });
    const lobbyReloadMs = Date.now() - reloadLobbyAt;
    assert.ok(lobbyReloadMs <= 6000, `大厅 reload 后自动重新加入耗时 ${lobbyReloadMs}ms，应 ≤ 6s`);
    const afterLobbyReload = await snapshotState(obs);
    assert.equal(afterLobbyReload.phase, 'lobby');
    assert.equal(afterLobbyReload.players.length, 2, '大厅 reload 自动重连后不应出现重复玩家');
    const rA = afterLobbyReload.players.find((p) => p.name === '小明');
    const rB = afterLobbyReload.players.find((p) => p.name === '小红');
    assert.ok(rA && rB, 'reload 后两名玩家都应在大厅');
    assert.equal(rA.lane, 0);
    assert.equal(rB.lane, 1);
    assert.equal(await phoneA.evaluate(() => localStorage.getItem('shakeRush.clientId')), aClientId, 'reload 后 clientId 应保持不变');
    const idA = rA.id;
    const idB = rB.id;
    const roundBeforeStart = afterLobbyReload.round;
    const roundAfterFinish = roundBeforeStart + 1;
    const nextRoundLabel = String(roundAfterFinish + 1).padStart(2, '0');
    await screen.waitForFunction(() => document.getElementById('joinCount').textContent === '2', null, { timeout: 3000 });

    // ---- 大屏点击开始按钮 → countdown → racing ----
    await screen.click('#startBtn');
    await waitPhase(screen, 'countdown', 2500);
    await waitView(phoneA, 'race', 3000);
    await waitView(phoneB, 'race', 3000);
    const cdViews = await Promise.all([phoneA, phoneB].map((p) => p.evaluate(() => ({
      overlayHidden: document.getElementById('countdown-overlay').hidden,
      name: document.getElementById('race-name').textContent.trim(),
      hasAccel: !!document.getElementById('pad-accel'),
      hasCharge: !!document.getElementById('pad-charge'),
    }))));
    assert.equal(cdViews[0].overlayHidden, false, '小明倒计时阶段应显示倒计时遮罩');
    assert.equal(cdViews[1].overlayHidden, false, '小红倒计时阶段应显示倒计时遮罩');
    assert.equal(cdViews[0].name, '小明');
    assert.equal(cdViews[1].name, '小红');
    assert.ok(cdViews[0].hasAccel && cdViews[0].hasCharge);
    assert.ok(cdViews[1].hasAccel && cdViews[1].hasCharge);
    await waitPhase(screen, 'racing', 5000);
    for (const p of [phoneA, phoneB]) {
      await p.waitForFunction(() => document.getElementById('countdown-overlay').hidden === true, null, { timeout: 4000 });
    }
    const racingAt = Date.now();
    const raceMark = obs.mark();
    await sleep(120);

    // ---- A（小明）：按住 #pad-accel 约 2.5 秒 ----
    await pressAt(phoneA, '#pad-accel');
    await phoneA.waitForFunction(() => document.getElementById('pad-accel').classList.contains('is-pressed'), null, { timeout: 1500 });
    await sleep(2500);
    const holdAt = Date.now();
    const aRows = ticksSince(obs, raceMark).filter((t) => t._recvAt <= holdAt).map((t) => playerIn(t, idA)).filter(Boolean);
    assert.ok(aRows.length >= 15, `按住 2.5 秒应收到足够 tick: ${aRows.length}`);
    const aLast = aRows[aRows.length - 1];
    assert.equal(aLast.button, true, 'A 按住时服务端 button 应为 true');
    assert.ok(aLast.speed > 0.4, `A 服务端 speed 应 > 0.4: ${aLast.speed}`);
    assert.ok(aLast.speed > 0.54 && aLast.speed <= 0.581, `A 仅按住加速 → 服务端 speed 应≈0.58: ${aLast.speed}`);
    assert.equal(aLast.shake, 0, '无真实加速度计时 shake 应为 0');
    assert.ok(aLast.distance > aRows[0].distance + 2, `A 距离应明显增加: ${aRows[0].distance} -> ${aLast.distance}`);
    const aUi = await phoneA.evaluate(() => ({
      view: document.body.dataset.view,
      distance: parseFloat(document.getElementById('race-distance').textContent),
      speedKmh: parseFloat(document.getElementById('race-speed').textContent),
      label: document.getElementById('pad-accel-label').textContent.trim(),
      rank: document.getElementById('race-rank').textContent.trim(),
      total: document.getElementById('race-total').textContent,
    }));
    assert.equal(aUi.view, 'race');
    assert.ok(aUi.distance > 1, `A 手机端应显示已完成距离 >1m: ${aUi.distance}`);
    assert.ok(aUi.speedKmh > 0, `A 手机端速度显示应 >0: ${aUi.speedKmh}`);
    assert.equal(aUi.label, '加速中！');
    assert.equal(aUi.rank, '1', 'A 冲在最前，手机端名次应为 1');
    assert.match(aUi.total, /2/, '总人数应为 2');
    await phoneA.screenshot({ path: shotPath('phone-racing-390x844.png') });
    // 松开 → 服务端速度回落
    const releaseMark = obs.mark();
    await phoneA.mouse.up();
    await waitUntil(() => {
      const last = lastTickSince(obs, releaseMark);
      const p = playerIn(last, idA);
      return !!(p && p.button === false && p.speed < 0.25);
    }, { timeout: 2000, interval: 25, label: 'A 松开后速度回落' });
    const aReleased = playerIn(lastTickSince(obs, releaseMark), idA);
    assert.equal(aReleased.button, false, '松开后服务端 button 应为 false');
    assert.ok(aReleased.speed < 0.25, `松开后 A speed 应回落: ${aReleased.speed}`);
    assert.equal(await phoneA.evaluate(() => document.getElementById('pad-accel').classList.contains('is-pressed')), false, '松开后按钮应取消按下态');

    // ---- B（小红）：快速连续点按 #pad-charge ----
    const bTapMark = obs.mark();
    const bBefore = playerIn(ticksSince(obs, raceMark).slice(-1)[0], idB);
    const bUiBefore = parseInt((await phoneB.locator('#race-energy-num').textContent()).trim(), 10);
    const cBox = await phoneB.locator('#pad-charge').boundingBox();
    assert.ok(cBox && cBox.width > 0 && cBox.height > 0, 'B 的 #pad-charge 应可见');
    await phoneB.mouse.move(cBox.x + cBox.width / 2, cBox.y + cBox.height / 2);
    for (let i = 0; i < 12; i += 1) {
      await phoneB.mouse.down();
      await phoneB.mouse.up();
      await sleep(50);
    }
    const bUiPeak = parseInt((await phoneB.locator('#race-energy-num').textContent()).trim(), 10);
    await sleep(80);
    const bRows = ticksSince(obs, bTapMark).map((t) => playerIn(t, idB)).filter(Boolean);
    assert.ok(bRows.length >= 3, `点按期间应收到 tick: ${bRows.length}`);
    const bPeakShake = Math.max(...bRows.map((r) => r.shake));
    const bPeakSpeed = Math.max(...bRows.map((r) => r.speed));
    const bEnd = bRows[bRows.length - 1];
    assert.ok(bPeakShake > 0.5, `B 连续点按蓄力后服务端 shake 应明显上升: peak=${bPeakShake}`);
    assert.ok(bPeakSpeed > 0.35, `B 速度应随能量上升: peak speed=${bPeakSpeed}（目标=0.85*shake）`);
    assert.ok(typeof bEnd.button === 'boolean', 'button 字段应为布尔值');
    assert.equal(bEnd.button, false, 'B 未按住加速，button 应为 false');
    assert.ok(bEnd.distance > bBefore.distance + 0.3, `B 位移应增加: ${bBefore.distance} -> ${bEnd.distance}`);
    assert.ok(bUiPeak > bUiBefore, `B 手机端能量显示应上升: ${bUiBefore} -> ${bUiPeak}`);
    assert.ok(bUiPeak >= 50, `B 连续点按后手机端能量应较高: ${bUiPeak}`);
    // 停手 → 能量与速度回落
    await sleep(1800);
    const bAfter = playerIn(lastTickSince(obs, bTapMark), idB);
    assert.equal(bAfter.button, false, 'B 未按住加速，button 应为 false');
    assert.ok(bAfter.shake < 0.05, `停手后 shake 应衰减到 0: ${bAfter.shake}`);
    assert.ok(bAfter.speed < 0.05, `停手后 B speed 应回落到 0: ${bAfter.speed}`);
    const bUiAfter = parseInt((await phoneB.locator('#race-energy-num').textContent()).trim(), 10);
    assert.equal(bUiAfter, 0, `停手后手机端能量环应回落到 0: ${bUiAfter}`);

    // ---- 两人都按住加速，等待冲线；期间抓取截图并验证布局/reload ----
    await pressAt(phoneA, '#pad-accel');
    await pressAt(phoneB, '#pad-accel');
    await sleep(1400);
    const bothTick = lastTickSince(obs, bTapMark);
    const bothA = playerIn(bothTick, idA);
    const bothB = playerIn(bothTick, idB);
    assert.ok(bothA && bothB, '两人都应在 tick 中');
    assert.equal(bothA.button, true, 'A 再次按住后 button=true');
    assert.equal(bothB.button, true, 'B 按住后 button=true');
    assert.ok(bothA.speed > 0.5 && bothB.speed > 0.5, `两人按住时速度应 >0.5: A=${bothA.speed} B=${bothB.speed}`);
    assert.ok(bothA.distance > bothB.distance, 'A 距离应领先于 B');
    assertDesktopFits(await desktopMetrics(screen), 1920, 1080, '1920×1080 racing');
    await screen.screenshot({ path: shotPath('screen-racing-1920x1080.png') });

    // 大屏 1280×720：racing 缩放适配 + 截图（随后恢复 1920×1080）
    await screen.setViewportSize({ width: 1280, height: 720 });
    await sleep(550);
    assertDesktopFits(await desktopMetrics(screen), 1280, 720, '1280×720 racing');
    const cards1280 = await screen.evaluate(() => ({ cards: document.querySelectorAll('.lb-card').length, digits: document.getElementById('rcDigits').textContent }));
    assert.equal(cards1280.cards, 2);
    assert.ok(parseFloat(cards1280.digits) > 0);
    await screen.screenshot({ path: shotPath('screen-racing-1280x720.png') });
    await screen.setViewportSize({ width: 1920, height: 1080 });
    await sleep(400);

    // 手机 360×640：B 按住加速时临时切换视口，检查无溢出、按钮在视口内并截图
    await phoneB.setViewportSize({ width: 360, height: 640 });
    await sleep(500);
    const mB360 = await mobileMetrics(phoneB);
    assert.equal(mB360.view, 'race');
    assertMobileNoHorizontalOverflow(mB360, '360×640 racing');
    assert.ok(mB360.viewScrollH <= mB360.viewClientH + 1, `360×640 racing 不应出现纵向滚动: ${mB360.viewScrollH}/${mB360.viewClientH}`);
    const pads360 = await phoneB.evaluate(() => {
      const pick = (id) => { const el = document.getElementById(id); const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
      return { accel: pick('pad-accel'), charge: pick('pad-charge'), innerW: innerWidth, innerH: innerHeight, name: document.getElementById('race-name').textContent.trim() };
    });
    for (const key of ['accel', 'charge']) {
      const r = pads360[key];
      assert.ok(r.w > 40 && r.h > 40, `360×640 ${key} 按钮应足够大可点按: ${JSON.stringify(r)}`);
      assert.ok(r.l >= -1 && r.t >= -1 && r.r <= 361 && r.b <= 641, `360×640 ${key} 按钮应在视口内: ${JSON.stringify(r)}`);
    }
    assert.equal(pads360.name, '小红');
    await sleep(350);
    const bResizeTick = playerIn(lastTickSince(obs, bTapMark), idB);
    assert.equal(bResizeTick.button, true, '360×640 视口变化后 B 仍应保持按住');
    assert.ok(bResizeTick.speed > 0.5, `360×640 视口变化后 B 速度应保持: ${bResizeTick.speed}`);
    await phoneB.screenshot({ path: shotPath('phone-racing-360x640.png') });
    await phoneB.setViewportSize({ width: 390, height: 844 });
    await sleep(450);
    assertMobileNoHorizontalOverflow(await mobileMetrics(phoneB), '390×844 racing(恢复后)');

    // ---- 刷新重连 (2)：比赛中 reload 手机 A，6 秒内自动恢复比赛视图与身份，距离不回退 ----
    const preReloadA = playerIn(lastTickSince(obs, bTapMark), idA);
    assert.ok(preReloadA && preReloadA.distance > 10, `reload 前 A 应有明显进度: ${preReloadA && preReloadA.distance}`);
    await phoneA.mouse.up().catch(() => {}); // 先松开再 reload，避免浏览器输入状态残留
    const reloadRaceAt = Date.now();
    await phoneA.reload({ waitUntil: 'domcontentloaded' });
    await waitView(phoneA, 'race', 6000);
    await phoneA.waitForFunction(() => document.getElementById('race-name').textContent.trim() === '小明', null, { timeout: 3000 });
    await phoneA.waitForFunction(() => document.getElementById('countdown-overlay').hidden === true, null, { timeout: 3000 });
    const raceReloadMs = Date.now() - reloadRaceAt;
    assert.ok(raceReloadMs <= 6000, `比赛中 reload 自动恢复耗时 ${raceReloadMs}ms，应 ≤ 6s 宽限期`);
    const afterReloadState = await snapshotState(obs);
    assert.equal(afterReloadState.phase, 'racing', 'reload 恢复后仍在比赛中');
    assert.equal(afterReloadState.players.length, 2, 'reload 不应产生重复玩家');
    const reloadedA = afterReloadState.players.find((p) => p.id === idA);
    assert.ok(reloadedA, 'A 的 playerId 应保持不变');
    assert.equal(reloadedA.connected, true, 'A 重连后 connected=true');
    assert.equal(reloadedA.lane, 0);
    assert.ok(reloadedA.distance >= preReloadA.distance - 0.01, `reload 后 A 距离不应回退: ${preReloadA.distance} -> ${reloadedA.distance}`);
    const aAfterReloadUi = await phoneA.evaluate(() => ({
      speedKmh: parseFloat(document.getElementById('race-speed').textContent),
      distance: parseFloat(document.getElementById('race-distance').textContent),
      total: document.getElementById('race-total').textContent,
      view: document.body.dataset.view,
    }));
    assert.equal(aAfterReloadUi.view, 'race');
    assert.ok(aAfterReloadUi.distance > 5, `reload 恢复后手机端应显示已跑距离: ${aAfterReloadUi.distance}`);
    assert.match(aAfterReloadUi.total, /2/);
    // 恢复后再次按住加速（重新定位按钮）
    await pressAt(phoneA, '#pad-accel');
    const resumeMark = obs.mark();
    await phoneA.waitForFunction(() => document.getElementById('pad-accel').classList.contains('is-pressed'), null, { timeout: 1500 });
    await sleep(1200);
    const resumedA = playerIn(lastTickSince(obs, resumeMark), idA);
    assert.ok(resumedA, '恢复后 A 应重新出现在 tick 中');
    assert.equal(resumedA.button, true, 'reload 恢复后再次按住 button=true');
    assert.ok(resumedA.speed > 0.5, `reload 恢复后再次按住 speed>0.5: ${resumedA.speed}`);
    assert.ok(resumedA.distance > reloadedA.distance + 2, `reload 恢复后 A 应继续前进: ${reloadedA.distance} -> ${resumedA.distance}`);
    await phoneA.screenshot({ path: shotPath('phone-racing-after-reload-390x844.png') });
    const elapsedBeforeFinish = Date.now() - racingAt;
    assert.ok(elapsedBeforeFinish < 28000, `完成验证时比赛仍在 30 秒限时内: ${elapsedBeforeFinish}ms`);

    // ---- 等待完赛（最多 45 秒）：大屏进入 finished ----
    await waitPhase(screen, 'finished', 45000);
    const raceDuration = Date.now() - racingAt;
    await phoneA.mouse.up().catch(() => {});
    await phoneB.mouse.up().catch(() => {});
    await screen.waitForFunction(() => document.getElementById('results').classList.contains('is-open'), null, { timeout: 4000 });
    await screen.waitForFunction(() => {
      const names = [1, 2, 3].map((r) => { const el = document.querySelector(`#podium${r} .po-name`); return el ? el.textContent.trim() : ''; });
      return names.includes('小明') || names.includes('小红');
    }, null, { timeout: 4000 });
    await sleep(1400); // 等领奖台入场动画完成

    const finalState = await snapshotState(obs);
    assert.equal(finalState.phase, 'finished');
    assert.equal(finalState.round, roundAfterFinish, `本轮 round 应为 ${roundAfterFinish}`);
    assert.equal(finalState.players.length, 2);
    const fA = finalState.players.find((p) => p.id === idA);
    const fB = finalState.players.find((p) => p.id === idB);
    assert.ok(fA && fB, '结束后仍应是原来的小明（id 保留）与小红');
    assert.equal(fA.finished, true);
    assert.equal(fB.finished, true);
    assert.deepEqual([fA.rank, fB.rank].sort(), [1, 2], '两人名次应为 1、2');
    const winner = fA.rank === 1 ? { name: '小明', p: fA } : { name: '小红', p: fB };
    const runner = fA.rank === 2 ? { name: '小明', p: fA } : { name: '小红', p: fB };
    assert.ok(winner.p.distance >= 79.95, `冠军应真正冲线（distance≈80）: ${winner.p.distance}`);
    const resDom = await screen.evaluate(() => ({
      isOpen: document.getElementById('results').classList.contains('is-open'),
      ariaHidden: document.getElementById('results').getAttribute('aria-hidden'),
      chip: document.getElementById('resultsChip').textContent,
      podium: [1, 2, 3].map((r) => {
        const col = document.getElementById('podium' + r);
        const name = col.querySelector('.po-name');
        return { rank: r, ghost: col.classList.contains('is-ghost'), name: name ? name.textContent.trim() : '' };
      }),
      board: Array.from(document.querySelectorAll('.board-row:not(.is-ghost)')).map((r) => r.textContent.replace(/\s+/g, ' ').trim()),
      autoNextRound: document.getElementById('autoNextRound').textContent,
      autoSec: parseFloat(document.getElementById('autoNextSec').textContent),
    }));
    assert.equal(resDom.isOpen, true, '结果层应打开');
    assert.equal(resDom.ariaHidden, 'false');
    assert.match(resDom.chip, /2/, `结果页人数应为 2: ${resDom.chip}`);
    assert.equal(resDom.podium[0].name, winner.name, `冠军领奖台应是 ${winner.name}`);
    assert.equal(resDom.podium[1].name, runner.name, `亚军领奖台应是 ${runner.name}`);
    assert.equal(resDom.podium[0].ghost, false);
    assert.equal(resDom.podium[1].ghost, false);
    assert.equal(resDom.board.length, 2, `榜单应有 2 行: ${JSON.stringify(resDom.board)}`);
    assert.ok(resDom.board[0].includes(winner.name), `榜单第 1 行应包含冠军 ${winner.name}: ${resDom.board[0]}`);
    assert.ok(resDom.board[1].includes(runner.name), `榜单第 2 行应包含亚军 ${runner.name}: ${resDom.board[1]}`);
    assert.equal(resDom.autoNextRound.trim(), 'ROUND ' + nextRoundLabel, `自动下一轮应为 ROUND ${nextRoundLabel}: ${resDom.autoNextRound}`);
    assert.ok(resDom.autoSec > 0 && resDom.autoSec <= 10, `自动回大厅倒计时应 ≤10s: ${resDom.autoSec}`);
    assertDesktopFits(await desktopMetrics(screen), 1920, 1080, '1920×1080 finished');
    await screen.screenshot({ path: shotPath('screen-results-1920x1080.png') });

    // ---- 控制器结果页 ----
    for (const [p, name] of [[phoneA, '小明'], [phoneB, '小红']]) {
      await waitView(p, 'result', 5000);
      await p.waitForFunction((n) => document.getElementById('result-name').textContent.trim() === n, name, { timeout: 4000 });
    }
    const resA = await phoneA.evaluate(() => ({
      rank: document.getElementById('result-rank').textContent.trim(),
      name: document.getElementById('result-name').textContent.trim(),
      distance: parseFloat(document.getElementById('result-distance').textContent),
      total: document.getElementById('result-total').textContent.trim(),
      listCount: document.querySelectorAll('#result-list li').length,
      nextSec: parseFloat(document.getElementById('result-next-num').textContent),
    }));
    const resB = await phoneB.evaluate(() => ({
      rank: document.getElementById('result-rank').textContent.trim(),
      name: document.getElementById('result-name').textContent.trim(),
      distance: parseFloat(document.getElementById('result-distance').textContent),
    }));
    assert.equal(resA.name, '小明');
    assert.equal(resB.name, '小红');
    assert.equal(resA.rank, String(fA.rank), '小明手机端名次应与服务端一致');
    assert.equal(resB.rank, String(fB.rank), '小红手机端名次应与服务端一致');
    assert.equal(resA.total, '2', '结果页总人数应为 2');
    assert.equal(resA.listCount, 2, '结果页榜单应有 2 行');
    assert.ok(resA.distance > 0, `小明结果页距离应 >0: ${resA.distance}`);
    assert.ok(resA.nextSec > 0 && resA.nextSec <= 10, `结果页自动回大厅倒计时应 ≤10s: ${resA.nextSec}`);
    const resultMetrics = await mobileMetrics(phoneA);
    assert.equal(resultMetrics.view, 'result');
    assertMobileNoHorizontalOverflow(resultMetrics, '390×844 result');
    await sleep(450);
    await phoneA.screenshot({ path: shotPath('phone-result-390x844.png') });
    assert.ok(raceDuration < 35000, `比赛应在 30 秒限时附近或更早结束: ${raceDuration}ms`);
    assert.deepEqual(sink.issues, [], '到结果页为止各页面不应有 console/page error 或失败请求');

    // ---- 大屏点击返回大厅按钮 → 控制器仍在等待大厅 ----
    await screen.click('#resultsResetBtn');
    await waitPhase(screen, 'lobby', 3000);
    await screen.waitForFunction(() => !document.getElementById('results').classList.contains('is-open'), null, { timeout: 3000 });
    for (const p of [phoneA, phoneB]) await waitView(p, 'lobby', 4000);
    await phoneA.waitForFunction(() => document.getElementById('lobby-name').textContent.trim() === '小明', null, { timeout: 3000 });
    await phoneB.waitForFunction(() => document.getElementById('lobby-name').textContent.trim() === '小红', null, { timeout: 3000 });
    const afterReset = await snapshotState(obs);
    assert.equal(afterReset.phase, 'lobby');
    assert.equal(afterReset.round, roundAfterFinish, '点返回大厅不增减 round');
    assert.equal(afterReset.players.length, 2, '返回大厅后两名玩家保留');
    const rpa = afterReset.players.find((p) => p.id === idA);
    const rpb = afterReset.players.find((p) => p.id === idB);
    assert.ok(rpa && rpb, '返回大厅后玩家 id 应保留');
    assert.equal(rpa.lane, 0);
    assert.equal(rpb.lane, 1);
    for (const p of afterReset.players) {
      assert.equal(p.connected, true);
      assert.equal(p.distance, 0);
      assert.equal(p.speed, 0);
      assert.equal(p.finished, false);
      assert.equal(p.rank, 0);
    }
    await screen.waitForFunction(() => document.getElementById('joinCount').textContent === '2', null, { timeout: 3000 });
    await screen.waitForFunction(() => document.getElementById('startBtn').disabled === false, null, { timeout: 3000 });
    const screenBack = await screen.evaluate(() => ({
      hostRound: document.getElementById('hostRound').textContent,
      phase: document.getElementById('stage').dataset.phase,
      resultsOpen: document.getElementById('results').classList.contains('is-open'),
    }));
    assert.equal(screenBack.phase, 'lobby');
    assert.equal(screenBack.resultsOpen, false);
    assert.ok(screenBack.hostRound.includes('第 ' + nextRoundLabel + ' 轮'), `下一轮应为第 ${nextRoundLabel} 轮: ${screenBack.hostRound}`);
    assertDesktopFits(await desktopMetrics(screen), 1920, 1080, '1920×1080 lobby(返回后)');
    await sleep(500);
    await screen.screenshot({ path: shotPath('screen-lobby-after-return-1920x1080.png') });
    await phoneA.screenshot({ path: shotPath('phone-lobby-after-return-390x844.png') });
    const waitA = await phoneA.evaluate(() => ({ view: document.body.dataset.view, lobbyHidden: document.getElementById('view-lobby').hidden, raceHidden: document.getElementById('view-race').hidden, name: document.getElementById('lobby-name').textContent.trim() }));
    const waitB = await phoneB.evaluate(() => ({ view: document.body.dataset.view, lobbyHidden: document.getElementById('view-lobby').hidden, name: document.getElementById('lobby-name').textContent.trim() }));
    assert.deepEqual(waitA, { view: 'lobby', lobbyHidden: false, raceHidden: true, name: '小明' });
    assert.equal(waitB.view, 'lobby');
    assert.equal(waitB.lobbyHidden, false);
    assert.equal(waitB.name, '小红');
    assert.deepEqual(sink.issues, [], '全流程结束时各页面不应有 console/page error 或失败请求');
  } finally {
    try { await pool.closeAll(); } catch { /* ignore */ }
    for (const ctx of [desktop.context, envA.context, envB.context]) { try { await ctx.close(); } catch { /* ignore */ } }
  }
}, { timeoutMs: 95000 });

// ===========================================================================
// 4. 手机加入校验 / 390×844 + 360×640 / 大屏出现玩家 / XSS 昵称
// ===========================================================================
suite.test('手机 390×844 与 360×640：加入校验、加入成功、大屏出现玩家、XSS 昵称不执行不注入 DOM', async () => {
  const b = await getBrowser();
  const sink = makeIssueSink('join');
  await forceLobby();
  const desktop = await newDesktopPage(b, { width: 1920, height: 1080 });
  const envA = await newMobilePage(b, { width: 390, height: 844 });
  const envC = await newMobilePage(b, { width: 360, height: 640 });
  const envB = await newMobilePage(b, { width: 390, height: 844 });
  sink.attach(desktop.page, 'screen');
  sink.attach(envA.page, 'phone-390');
  sink.attach(envC.page, 'phone-360');
  sink.attach(envB.page, 'phone-xss');
  const pool = makeWsPool();
  try {
    await desktop.page.goto(`${BASE}/screen`, { waitUntil: 'domcontentloaded' });
    await waitScreenReady(desktop.page);
    await waitUntil(() => desktop.page.evaluate(() => document.getElementById('joinCount').textContent === '0'), { timeout: 3000, label: 'lobby empty before join test' });

    // ---- 手机 A（390×844）：加入校验 ----
    const phoneA = envA.page;
    await phoneA.goto(`${BASE}/play`, { waitUntil: 'domcontentloaded' });
    await waitView(phoneA, 'join');
    let mm = await mobileMetrics(phoneA);
    assert.equal(mm.view, 'join');
    assertMobileNoHorizontalOverflow(mm, '390×844 join');
    await phoneA.waitForFunction(() => document.getElementById('name-counter').textContent.trim() === '0/12', null, { timeout: 2000 });
    await phoneA.click('#btn-join');
    await phoneA.waitForFunction(() => { const e = document.getElementById('join-error'); return !e.hidden && e.textContent.trim().length > 0; }, null, { timeout: 2000 });
    assert.equal((await phoneA.locator('#join-error').textContent()).trim(), '请输入昵称', '空昵称应提示“请输入昵称”');
    assert.equal(await phoneA.evaluate(() => document.body.dataset.view), 'join', '校验失败不应离开 join 视图');
    await phoneA.fill('#name-input', '    ');
    await phoneA.click('#btn-join');
    assert.equal((await phoneA.locator('#join-error').textContent()).trim(), '请输入昵称', '纯空白昵称应提示“请输入昵称”');
    await phoneA.fill('#name-input', 'abcdefghijklm');
    assert.equal((await phoneA.locator('#name-counter').textContent()).trim(), '13/12', '超长时计数应显示 13/12');
    await phoneA.click('#btn-join');
    let errText = (await phoneA.locator('#join-error').textContent()).trim();
    assert.match(errText, /最多\s*12\s*个字符/, `超长昵称应提示最多 12 个字符: ${errText}`);
    assert.equal(await phoneA.evaluate(() => document.body.dataset.view), 'join');
    const health0 = JSON.parse((await rawRequest({ port, path: '/api/health' })).body);
    assert.equal(health0.players, 0, '加入校验失败不应在服务端创建玩家');
    // 合法昵称：截图 join 视图后提交
    await phoneA.fill('#name-input', '手机甲');
    await phoneA.waitForFunction(() => document.getElementById('name-counter').textContent.trim() === '3/12', null, { timeout: 1500 });
    await sleep(300);
    await phoneA.screenshot({ path: shotPath('phone-join-390x844.png') });
    await phoneA.click('#btn-join');
    await waitView(phoneA, 'lobby', 5000);
    await phoneA.waitForFunction(() => document.getElementById('lobby-name').textContent.trim() === '手机甲', null, { timeout: 3000 });
    const lobbyA = await phoneA.evaluate(() => ({
      name: document.getElementById('lobby-name').textContent.trim(),
      lane: document.getElementById('lobby-lane').textContent.trim(),
      storage: { name: localStorage.getItem('shakeRush.name'), clientId: localStorage.getItem('shakeRush.clientId'), playerId: localStorage.getItem('shakeRush.playerId') },
    }));
    assert.equal(lobbyA.name, '手机甲');
    assert.equal(lobbyA.lane, '#1 赛道');
    assert.equal(lobbyA.storage.name, '手机甲');
    assert.match(lobbyA.storage.clientId || '', /^[A-Za-z0-9_-]{8,64}$/, 'clientId 应持久化且符合协议');
    assert.ok(lobbyA.storage.playerId, 'playerId 应持久化');
    mm = await mobileMetrics(phoneA);
    assert.equal(mm.view, 'lobby');
    assertMobileNoHorizontalOverflow(mm, '390×844 lobby');
    await phoneA.waitForFunction(() => document.querySelectorAll('#lobby-player-list li').length === 1, null, { timeout: 3000 });
    // 大屏出现玩家
    await desktop.page.waitForFunction(() => document.getElementById('joinCount').textContent === '1', null, { timeout: 3000 });
    await desktop.page.waitForFunction(() => Array.from(document.querySelectorAll('.li-name')).some((e) => e.textContent === '手机甲'), null, { timeout: 3000 });
    await phoneA.screenshot({ path: shotPath('phone-lobby-390x844.png') });

    // ---- 手机 C（360×640）：加入 ----
    const phoneC = envC.page;
    await phoneC.goto(`${BASE}/play`, { waitUntil: 'domcontentloaded' });
    await waitView(phoneC, 'join');
    const m360 = await mobileMetrics(phoneC);
    assert.equal(m360.view, 'join');
    assertMobileNoHorizontalOverflow(m360, '360×640 join');
    const joinBox = await phoneC.locator('#btn-join').boundingBox();
    assert.ok(joinBox && joinBox.width > 0 && joinBox.y + joinBox.height <= 641, `360×640 join 按钮应在视口内可见: ${JSON.stringify(joinBox)}`);
    await phoneC.fill('#name-input', '小屏用户');
    await sleep(300);
    await phoneC.screenshot({ path: shotPath('phone-join-360x640.png') });
    await phoneC.click('#btn-join');
    await waitView(phoneC, 'lobby', 5000);
    await phoneC.waitForFunction(() => document.getElementById('lobby-name').textContent.trim() === '小屏用户', null, { timeout: 3000 });
    await desktop.page.waitForFunction(() => document.getElementById('joinCount').textContent === '2', null, { timeout: 3000 });
    mm = await mobileMetrics(phoneC);
    assert.equal(mm.view, 'lobby');
    assertMobileNoHorizontalOverflow(mm, '360×640 lobby');
    const offscreen = await phoneC.evaluate(() => {
      const bad = [];
      for (const id of ['lobby-name', 'lobby-lane', 'btn-leave']) {
        const el = document.getElementById(id);
        if (!el) continue;
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0 || r.right > innerWidth + 1 || r.left < -1) bad.push(id + ':' + JSON.stringify({ l: r.left, r: r.right, w: r.width }));
      }
      return bad;
    });
    assert.deepEqual(offscreen, [], '360×640 lobby 关键元素不应横向溢出');
    await sleep(300);
    await phoneC.screenshot({ path: shotPath('phone-lobby-360x640.png') });

    // ---- XSS 昵称：完整 payload 超过 12 码点，手机端界面应直接拦截 ----
    const phoneB = envB.page;
    await phoneB.goto(`${BASE}/play`, { waitUntil: 'domcontentloaded' });
    await waitView(phoneB, 'join');
    const fullPayload = '<img src=x onerror="window.__xss=1">';
    await phoneB.fill('#name-input', fullPayload);
    const overCount = (await phoneB.locator('#name-counter').textContent()).trim();
    assert.ok(overCount.startsWith(`${Array.from(fullPayload).length}/12`), `完整 XSS payload 应超出长度上限: ${overCount}`);
    await phoneB.click('#btn-join');
    await sleep(250);
    assert.equal(await phoneB.evaluate(() => document.body.dataset.view), 'join', '超长 payload 不应加入成功');
    assert.equal(await phoneB.evaluate(() => window.__xss === undefined), true, 'window.__xss 不应被设置');
    const health1 = JSON.parse((await rawRequest({ port, path: '/api/health' })).body);
    assert.equal(health1.players, 2, '被前端拦截的超长 payload 不应到达服务端');
    await envB.context.close();

    // ---- XSS 昵称：直接走 WS 发送完整 payload，服务端按码点截断为 12 个字符（<img src=x o）----
    // 若大屏或手机端任何一处用 innerHTML 渲染昵称，这个截断串会被解析成真实 <img> 元素（并向 /x 发起 404 请求）。
    const host = await pool.connect(WS);
    host.send({ type: 'screen:hello' });
    await host.waitState(() => true, { label: 'host hello' });
    const xssWs = await pool.connect(WS);
    const xssRep = await joinOn(xssWs, fullPayload, 'qa-e2e-xss-0001');
    const truncated = Array.from(fullPayload).slice(0, 12).join('');
    assert.equal(xssRep.name, truncated, `服务端应按码点截断到 12 字符: ${JSON.stringify(xssRep.name)}`);
    assert.ok(truncated.startsWith('<img'), '截断后的昵称仍以 <img 开头，具备 HTML 注入形态');
    await desktop.page.waitForFunction((t) => Array.from(document.querySelectorAll('.li-name')).some((e) => e.textContent === t), truncated, { timeout: 3000 });
    await sleep(250);
    const xssCheck = await desktop.page.evaluate((t) => {
      const holders = Array.from(document.querySelectorAll('.li-name')).filter((e) => e.textContent === t);
      const holder = holders[0];
      return {
        matched: holders.length,
        injected: holder ? holder.querySelectorAll('img, svg, script, iframe').length : -1,
        childElements: holder ? holder.children.length : -1,
        extraImgs: Array.from(document.querySelectorAll('#joinCard img, #laneInfos img, #lbCards img, .li-name img')).filter((im) => im.id !== 'qrImg').length,
        xss: window.__xss === undefined ? null : window.__xss,
        joinCount: document.getElementById('joinCount').textContent,
      };
    }, truncated);
    assert.equal(xssCheck.matched, 1, '大屏应以纯文本显示截断后的 XSS 昵称');
    assert.equal(xssCheck.injected, 0, '昵称容器内不应被注入 img/svg/script/iframe');
    assert.equal(xssCheck.childElements, 0, '昵称容器不应有子元素（应为纯文本）');
    assert.equal(xssCheck.extraImgs, 0, '大屏大厅不应出现二维码以外的注入图片');
    assert.equal(xssCheck.xss, null, 'window.__xss 不应被设置');
    assert.equal(xssCheck.joinCount, '3');
    // 手机端玩家列表同样应纯文本显示
    await phoneA.waitForFunction((t) => Array.from(document.querySelectorAll('#lobby-player-list .player-chip-name')).some((e) => e.textContent === t), truncated, { timeout: 3000 });
    const phoneX = await phoneA.evaluate((t) => {
      const els = Array.from(document.querySelectorAll('#lobby-player-list .player-chip-name')).filter((e) => e.textContent === t);
      return { matched: els.length, childElements: els[0] ? els[0].children.length : -1, xss: window.__xss === undefined ? null : window.__xss };
    }, truncated);
    assert.equal(phoneX.matched, 1, '手机端玩家列表应显示截断后的 XSS 昵称文本');
    assert.equal(phoneX.childElements, 0, '手机端昵称不应被解析成 HTML 子元素');
    assert.equal(phoneX.xss, null, '手机端 window.__xss 不应被设置');
    await sleep(250);
    await phoneA.screenshot({ path: shotPath('phone-lobby-xss-text-390x844.png') });
    // 关闭 XSS 玩家连接（大厅掉线立即移除）
    await xssWs.close();
    await desktop.page.waitForFunction(() => document.getElementById('joinCount').textContent === '2', null, { timeout: 3000 });
    await sleep(250);
    assert.deepEqual(sink.issues, [], '各页面不应有 console/page error 或失败请求（/x 404 注入探测也不应出现）');
  } finally {
    await pool.closeAll();
    for (const ctx of [desktop.context, envA.context, envC.context]) { try { await ctx.close(); } catch { /* ignore */ } }
  }
}, { timeoutMs: 50000 });

// ===========================================================================
// 5. 键盘控制：桌面/外接键盘映射（Space 加速、S 蓄力、大屏 Enter 开始）
// ===========================================================================
suite.test('键盘控制：手机焦点不在输入框时按住 Space → 服务端 button=true、speed≈0.58；按 S → 能量/速度上升；大屏 Enter 开始', async () => {
  const b = await getBrowser();
  const sink = makeIssueSink('keyboard');
  await forceLobby();
  const desktop = await newDesktopPage(b, { width: 1920, height: 1080 });
  const env = await newMobilePage(b, { width: 390, height: 844 });
  const screen = desktop.page;
  const phone = env.page;
  sink.attach(screen, 'screen');
  sink.attach(phone, 'phone-kbd');
  const pool = makeWsPool();
  try {
    await screen.goto(`${BASE}/screen`, { waitUntil: 'domcontentloaded' });
    await waitScreenReady(screen);
    await waitUntil(() => screen.evaluate(() => document.getElementById('joinCount').textContent === '0'), { timeout: 3000, label: 'lobby empty before keyboard test' });
    await phone.goto(`${BASE}/play`, { waitUntil: 'domcontentloaded' });
    await waitView(phone, 'join');
    // 焦点在输入框内时：Space / S 作为普通字符输入，不触发加速/蓄力
    await phone.click('#name-input');
    await phone.keyboard.type('A S');
    assert.equal(await phone.inputValue('#name-input'), 'A S', '输入框内 Space/S 应正常输入，不被控制逻辑劫持');
    assert.equal(await phone.evaluate(() => document.body.dataset.view), 'join');
    await phone.fill('#name-input', '键盘侠');
    await phone.press('#name-input', 'Enter');
    await waitView(phone, 'lobby', 5000);
    await phone.waitForFunction(() => document.getElementById('lobby-name').textContent.trim() === '键盘侠', null, { timeout: 3000 });
    await screen.waitForFunction(() => document.getElementById('joinCount').textContent === '1', null, { timeout: 3000 });
    // 大屏 Enter 开始 → 倒计时 → 比赛
    await screen.keyboard.press('Enter');
    await waitPhase(screen, 'countdown', 2000);
    await waitView(phone, 'race', 3000);
    await waitPhase(screen, 'racing', 5000);
    await phone.waitForFunction(() => document.getElementById('countdown-overlay').hidden === true, null, { timeout: 4000 });
    const obs = await pool.connect(WS);
    obs.send({ type: 'screen:hello' });
    const helloState = await obs.waitState(() => true, { label: 'observer hello' });
    const me = helloState.state.players.find((p) => p.name === '键盘侠');
    assert.ok(me, '服务端应有键盘侠玩家');
    const focusInfo = await phone.evaluate(() => ({ tag: document.activeElement ? document.activeElement.tagName : '', id: document.activeElement ? document.activeElement.id : '' }));
    assert.ok(focusInfo.tag === 'BODY' || focusInfo.id !== 'name-input', `加入后焦点应不在输入框: ${JSON.stringify(focusInfo)}`);

    // 按住 Space → 服务端 button=true、speed≈0.58
    const sMark = obs.mark();
    await phone.keyboard.down('Space');
    await sleep(900);
    const holdRows = ticksSince(obs, sMark).map((t) => playerIn(t, me.id)).filter(Boolean);
    assert.ok(holdRows.length >= 10, `Space 按住期间应有足够 tick: ${holdRows.length}`);
    const holdLast = holdRows[holdRows.length - 1];
    assert.equal(holdLast.button, true, '按住 Space 时服务端 button 应为 true');
    assert.ok(holdLast.speed > 0.5 && holdLast.speed <= 0.581, `按住 Space 时服务端 speed 应≈0.58: ${holdLast.speed}`);
    assert.ok(holdLast.distance > 0.5, `按住 Space 时位移应增加: ${holdLast.distance}`);
    assert.ok(await phone.evaluate(() => document.getElementById('pad-accel').classList.contains('is-pressed')), '手机 UI 应显示加速按下态');
    await phone.keyboard.up('Space');
    const upMark = obs.mark();
    await waitUntil(() => {
      const last = lastTickSince(obs, upMark);
      const p = playerIn(last, me.id);
      return !!(p && p.button === false && p.speed < 0.2);
    }, { timeout: 2000, interval: 25, label: 'Space 松开后 button=false 且速度回落' });
    assert.equal(await phone.evaluate(() => document.getElementById('pad-accel').classList.contains('is-pressed')), false, '松开 Space 后 UI 按下态应取消');

    // 按 S → 能量上升（服务端 shake、速度、手机端能量显示）
    const eMark = obs.mark();
    const eBefore = await phone.evaluate(() => parseInt(document.getElementById('race-energy-num').textContent, 10));
    for (let i = 0; i < 8; i += 1) {
      await phone.keyboard.press('s');
      await sleep(45);
    }
    await sleep(50);
    const eUi = parseInt(await phone.locator('#race-energy-num').textContent(), 10);
    const sRows = ticksSince(obs, eMark).map((t) => playerIn(t, me.id)).filter(Boolean);
    assert.ok(sRows.length >= 2, `按 S 期间应收到 tick: ${sRows.length}`);
    const sPeakShake = Math.max(...sRows.map((r) => r.shake));
    const sPeakSpeed = Math.max(...sRows.map((r) => r.speed));
    assert.ok(sPeakShake > 0.4, `按 S 后服务端 shake 应上升: peak=${sPeakShake}`);
    assert.ok(sPeakSpeed > 0.3, `按 S 后服务端 speed 应随能量上升: peak=${sPeakSpeed}`);
    assert.ok(eUi > eBefore, `手机端能量显示应上升: ${eBefore} -> ${eUi}`);
    const sLast = sRows[sRows.length - 1];
    assert.equal(sLast.button, false, '仅按 S 时 button 应为 false');
    // 收尾：大屏按 R 回到大厅，手机随之回到 lobby
    await screen.keyboard.press('r');
    await waitPhase(screen, 'lobby', 2500);
    await waitView(phone, 'lobby', 3000);
    assert.deepEqual(sink.issues, [], '键盘控制测试不应有 console/page error 或失败请求');
  } finally {
    await pool.closeAll();
    for (const ctx of [desktop.context, env.context]) { try { await ctx.close(); } catch { /* ignore */ } }
  }
}, { timeoutMs: 40000 });

// ===========================================================================
let summary = null;
try {
  summary = await suite.run();
} finally {
  browserClosed = true;
  if (browser) { try { await browser.close(); } catch { /* ignore */ } }
  await srv.stop();
}
process.exitCode = summary && summary.failed > 0 ? 1 : 0;
