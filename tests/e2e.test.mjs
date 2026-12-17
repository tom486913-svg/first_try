// tests/e2e.test.mjs — 真实 Chrome（playwright-core + 本机 Chrome）联调验收
// v0.1.1：连点加速（#tap-left/#tap-right）+ 摇一摇/手动蓄力加成 + 200m 混合结算（首名冲线后 5s 收尾窗口）
// 运行：node tests/e2e.test.mjs     截图输出：test-results/final/ 及 test-results/qa/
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
const QA_DIR = path.join(ROOT, 'test-results', 'qa');
fs.mkdirSync(SHOT_DIR, { recursive: true });
fs.mkdirSync(QA_DIR, { recursive: true });
const shotPath = (name) => path.join(SHOT_DIR, name);
const qaShotPath = (name) => path.join(QA_DIR, name);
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

// 关闭后台节流，保证多页面并行时 20Hz 控制定时器与被测页面定时器不被降频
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

// ---------------------------------------------------------------------------
// 错误 / 外链采集：console error、pageerror、失败请求、HTTP>=400、非本源请求
// ---------------------------------------------------------------------------
function makeIssueSink(tag) {
  const issues = [];
  const external = [];
  return {
    issues,
    external,
    attach(page, label = tag) {
      page.on('request', (req) => {
        const u = req.url();
        if (/^https?:\/\//i.test(u) && !u.startsWith(BASE + '/') && u !== BASE) external.push(`[${label}] ${u}`);
      });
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

// 手机端 WS 发送插桩（用于统计实际发出的 player:control 中的 taps 总量）
async function instrumentPhoneContext(context) {
  await context.addInitScript(() => {
    window.__wsSent = [];
    const origSend = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      try {
        if (typeof data === 'string') {
          const m = JSON.parse(data);
          if (m && m.type === 'player:control') {
            window.__wsSent.push({ t: Math.round(performance.now()), taps: Number(m.taps) || 0, shake: Number(m.shake) || 0 });
          }
        }
      } catch (err) { /* ignore */ }
      return origSend.apply(this, arguments);
    };
  });
}
async function sentSummary(page) {
  return page.evaluate(() => {
    const list = window.__wsSent || [];
    return { packets: list.length, taps: list.reduce((a, b) => a + b.taps, 0), lastT: list.length ? list[list.length - 1].t : 0 };
  });
}

// 页面内连点泵：用真实 PointerEvent('pointerdown') 派发到 #tap-left / #tap-right（走被测页面真实事件处理）
async function installTapPump(page) {
  await page.evaluate(() => {
    if (window.__qaTap) return;
    window.__qaTap = {
      count: 0,
      timer: null,
      start(hz, singlePad) {
        this.stop();
        this.timer = setInterval(() => {
          const useRight = !singlePad && (this.count % 2 === 1);
          const pad = document.getElementById(useRight ? 'tap-right' : 'tap-left');
          if (!pad) return;
          const r = pad.getBoundingClientRect();
          const ev = new PointerEvent('pointerdown', {
            bubbles: true, cancelable: true, pointerId: 900 + (this.count % 2), pointerType: 'touch', isPrimary: false,
            button: 0, buttons: 1, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
          });
          pad.dispatchEvent(ev);
          this.count += 1;
        }, 1000 / hz);
      },
      stop() { if (this.timer) { clearInterval(this.timer); this.timer = null; } },
    };
  });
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
    return {
      view: document.body.dataset.view,
      innerW: window.innerWidth, innerH: window.innerHeight,
      docW: document.documentElement.scrollWidth, docH: document.documentElement.scrollHeight,
      viewScrollW: view ? view.scrollWidth : 0, viewClientW: view ? view.clientWidth : 0,
      viewScrollH: view ? view.scrollHeight : 0, viewClientH: view ? view.clientHeight : 0,
    };
  });
}
function assertMobileNoHorizontalOverflow(m, label) {
  assert.ok(m.docW <= m.innerW, `${label}: 文档不应横向溢出（docW=${m.docW}, innerW=${m.innerW}）`);
  assert.ok(m.viewScrollW <= m.viewClientW + 1, `${label}: 当前视图不应横向溢出（${m.viewScrollW}/${m.viewClientW}）`);
}

/** 当前可见文本 + 全部 aria-label/title，用于断言没有旧玩法“按住加速/按住”文案 */
async function interactiveText(page) {
  return page.evaluate(() => {
    const attrs = Array.from(document.querySelectorAll('[aria-label], [title], [placeholder]'))
      .map((e) => [e.getAttribute('aria-label') || '', e.getAttribute('title') || '', e.getAttribute('placeholder') || ''].join(' '))
      .join(' ');
    return document.body.innerText + ' ' + attrs;
  });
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
async function snapshotState(observer) {
  const mark = observer.mark();
  observer.send({ type: 'screen:hello' });
  const msg = await observer.waitState(() => true, { from: mark, timeout: 2500, label: 'snapshot' });
  return msg.state;
}
const tickPlayer = (tick, id) => (tick && Array.isArray(tick.players) ? tick.players.find((p) => p.id === id) || null : null);
const byId = (players, id) => (players || []).find((p) => p.id === id) || null;
const ticksSince = (client, mark) => client.messages.slice(mark).filter((m) => m.type === 'tick');
const lastTickSince = (client, mark) => { const list = ticksSince(client, mark); return list[list.length - 1] || null; };

/** 服务端 mm:ss.cc 格式（向下取整到百分秒），与 screen.js/play.js 的 formatTime 一致 */
function fmtTime(ms) {
  const csTotal = Math.floor(Math.max(0, Number(ms) || 0) / 10 + 1e-6);
  const pad = (n) => String(n).padStart(2, '0');
  return pad(Math.floor(csTotal / 6000)) + ':' + pad(Math.floor(csTotal / 100) % 60) + '.' + pad(csTotal % 100);
}
/** 把 'mm:ss.cc' 或 '12.3' 解析为数字（秒或毫秒按需） */
function parseClockText(text) {
  const s = String(text || '').trim();
  const m = s.match(/^(\d+):(\d+)\.(\d+)$/);
  if (m) return Number(m[1]) * 60000 + Number(m[2]) * 1000 + Number(m[3]) * 10;
  return NaN;
}

/** 轻量 WS 连点驱动（真实时间累积 taps，20Hz 发包），用于大屏用例里的模拟玩家 */
function wsTapper(client, { rate = 0, shake = 0, intervalMs = 50 } = {}) {
  const st = { acc: 0, last: 0, timer: null, packets: 0 };
  st.start = () => {
    if (st.timer) return st;
    st.last = Date.now();
    st.timer = setInterval(() => {
      if (!client.isOpen()) return;
      const now = Date.now();
      st.acc += ((now - st.last) / 1000) * rate;
      st.last = now;
      const due = Math.floor(st.acc + 1e-9);
      const taps = Math.max(0, Math.min(12, due));
      st.acc -= due;
      st.packets += 1;
      client.sendSilent({ type: 'player:control', taps, shake });
    }, intervalMs);
    return st;
  };
  st.stop = () => { if (st.timer) { clearInterval(st.timer); st.timer = null; } };
  return st;
}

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
// 1. 大屏 1920×1080 / 1280×720：加载、二维码、无溢出、阶段切换、Enter/按钮开始、R/返回大厅
// ===========================================================================
suite.test('大屏 1920×1080 与 1280×720：加载、二维码可见、无溢出、阶段切换（Enter/按钮开始、R/返回大厅）、无错误', async () => {
  const b = await getBrowser();
  const sink = makeIssueSink('t1');
  await forceLobby();
  const { context, page } = await newDesktopPage(b, { width: 1920, height: 1080 });
  sink.attach(page, 'screen');
  const pool = makeWsPool();
  const tappers = [];
  try {
    await page.goto(`${BASE}/screen`, { waitUntil: 'domcontentloaded' });
    await waitScreenReady(page);
    const info = JSON.parse((await rawRequest({ port, path: '/api/join-info' })).body);
    const base = await page.evaluate(() => {
      const im = document.getElementById('qrImg');
      const pick = (id) => { const el = document.getElementById(id); const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
      return {
        phase: document.getElementById('stage').dataset.phase,
        closing: document.getElementById('stage').dataset.closing,
        startLabel: document.getElementById('startBtnLabel').textContent.trim(),
        startDisabled: document.getElementById('startBtn').disabled,
        qrSrc: im.src, qrNatural: [im.naturalWidth, im.naturalHeight], qrHidden: im.hidden,
        qrFallbackHidden: document.getElementById('qrFallback').hidden,
        qrBoxHasQr: document.getElementById('qrBox').classList.contains('has-qr'),
        joinUrl: document.getElementById('joinUrl').textContent.trim(),
        rcDigits: document.getElementById('rcDigits').textContent.trim(),
        rcLabel: document.getElementById('rcLabel').textContent.trim(),
        qrBox: pick('qrBox'), joinCard: pick('joinCard'), startBtn: pick('startBtn'), dockLobby: pick('dockLobby'),
      };
    });
    assert.equal(base.phase, 'lobby');
    assert.equal(base.closing, 'false');
    assert.equal(base.startLabel, '开闸起跑', '开始按钮文案应为“开闸起跑”');
    assert.equal(base.startDisabled, true, '无人加入时开始按钮应禁用');
    assert.ok(base.qrSrc.startsWith('data:image/png;base64,'), `二维码应来自 join-info 的 qrDataUrl: ${base.qrSrc.slice(0, 32)}`);
    assert.equal(base.qrSrc, info.qrDataUrl, '页面二维码应与 /api/join-info 完全一致');
    assert.ok(base.qrNatural[0] > 0 && base.qrNatural[1] > 0 && base.qrHidden === false, '二维码图片应已加载且可见');
    assert.equal(base.qrFallbackHidden, true);
    assert.equal(base.qrBoxHasQr, true);
    assert.equal(base.joinUrl, info.joinUrl, '页面展示的加入链接应与 /api/join-info 一致');
    assert.match(base.joinUrl, new RegExp(`^http://[^/]+:${port}/play$`), 'joinUrl 应带实际 HTTP 端口');
    assert.equal(base.rcLabel, '等待开赛');
    assert.equal(base.rcDigits, '00:00.00');
    for (const key of ['qrBox', 'joinCard', 'startBtn', 'dockLobby']) {
      const r = base[key];
      assert.ok(r.w > 0 && r.h > 0, `${key} 应可见`);
      assert.ok(r.l >= -1 && r.t >= -1 && r.r <= 1921 && r.b <= 1081, `${key} 应在 1920×1080 视口内: ${JSON.stringify(r)}`);
    }
    assertDesktopFits(await desktopMetrics(page), 1920, 1080, '1920×1080 lobby(空)');
    assert.equal(/按住/.test(await interactiveText(page)), false, '大屏不应出现“按住加速/按住”旧玩法文案');

    // 通过 WS 加入 3 名模拟玩家（追风少年 8 次/秒、赤兔骑士 3 次/秒、夜场黑马不点击）
    const host = await pool.connect(WS);
    host.send({ type: 'screen:hello' });
    await host.waitState(() => true, { label: 'host hello' });
    const names = ['追风少年', '赤兔骑士', '夜场黑马'];
    const bots = [];
    const mark0 = host.mark();
    for (let i = 0; i < names.length; i += 1) {
      const c = await pool.connect(WS);
      const rep = await joinOn(c, names[i], `qa-e2e-t1-000${i + 1}`);
      bots.push({ c, pid: rep.playerId });
    }
    await host.waitState((s) => s.players.length === 3, { from: mark0, label: '3 bots joined' });
    tappers.push(wsTapper(bots[0].c, { rate: 8 }).start());
    tappers.push(wsTapper(bots[1].c, { rate: 3 }).start());
    tappers.push(wsTapper(bots[2].c, { rate: 0 }).start());
    await page.waitForFunction(() => document.getElementById('joinCount').textContent.trim() === '3', null, { timeout: 4000 });
    await page.waitForFunction((ns) => {
      const texts = Array.from(document.querySelectorAll('.li-name')).map((e) => e.textContent.trim());
      return ns.every((n) => texts.includes(n));
    }, names, { timeout: 4000 });
    await sleep(400);
    const lobby = await page.evaluate(() => ({
      startDisabled: document.getElementById('startBtn').disabled,
      hostRound: document.getElementById('hostRound').textContent.trim(),
      joinCount: document.getElementById('joinCount').textContent.trim(),
      laneInfos: document.querySelectorAll('#laneInfos .lane-info').length,
      laneNames: Array.from(document.querySelectorAll('.li-name')).map((e) => e.textContent.trim()),
      startSub: document.getElementById('startBtnSub').textContent.trim(),
    }));
    assert.equal(lobby.startDisabled, false, '有玩家后开始按钮应可用');
    assert.equal(lobby.joinCount, '3');
    assert.match(lobby.hostRound, /01/, '下一轮提示应为第 01 轮');
    assert.equal(lobby.laneInfos, 8, '八条赛道信息应渲染（空位为“待定”）');
    assert.deepEqual(lobby.laneNames.slice(0, 3), names);
    assert.ok(lobby.laneNames.slice(3).every((t) => t === '待定'), '空位赛道名应为“待定”');
    assert.match(lobby.startSub, /3\s*位/, `就位提示应显示 3 位: ${lobby.startSub}`);
    assertDesktopFits(await desktopMetrics(page), 1920, 1080, '1920×1080 lobby(3人)');
    await page.screenshot({ path: shotPath('screen-lobby-players-1920x1080-t1.png') });

    // 键盘 Enter 开始 → countdown
    await page.keyboard.press('Enter');
    await waitPhase(page, 'countdown', 2000);
    await page.waitForFunction(() => document.getElementById('rcLabel').textContent.trim() === '倒计时', null, { timeout: 1500 });
    const cd = await page.evaluate(() => ({
      overlayHidden: document.getElementById('countdownOverlay').hidden,
      digit: document.getElementById('cdDigit').textContent.trim(),
      rcLabel: document.getElementById('rcLabel').textContent.trim(),
      closing: document.getElementById('stage').dataset.closing,
      dockRaceDisplay: getComputedStyle(document.getElementById('dockRace')).display,
      dockLobbyDisplay: getComputedStyle(document.getElementById('dockLobby')).display,
      phase: document.getElementById('stage').dataset.phase,
    }));
    assert.equal(cd.phase, 'countdown');
    assert.equal(cd.overlayHidden, false, 'countdown 阶段应显示倒计时遮罩');
    assert.match(cd.digit, /^[1-3]$/, `倒计时数字应为 1-3: ${cd.digit}`);
    assert.equal(cd.rcLabel, '倒计时');
    assert.equal(cd.closing, 'false');
    assert.equal(cd.dockRaceDisplay, 'flex', 'countdown 阶段应显示比赛 dock');
    assert.equal(cd.dockLobbyDisplay, 'none', 'countdown 阶段大厅 dock 应隐藏');
    assertDesktopFits(await desktopMetrics(page), 1920, 1080, '1920×1080 countdown');

    // 倒计时结束 → racing
    await waitPhase(page, 'racing', 5000);
    await page.waitForFunction(() => document.querySelectorAll('.lb-card').length === 3, null, { timeout: 3000 });
    await sleep(700);
    const race = await page.evaluate(() => ({
      closing: document.getElementById('stage').dataset.closing,
      closingHidden: document.getElementById('closingBanner').hidden,
      countdownHidden: document.getElementById('countdownOverlay').hidden,
      goHidden: document.getElementById('goFlash').hidden,
      rcLabel: document.getElementById('rcLabel').textContent.trim(),
      rcDigits: document.getElementById('rcDigits').textContent.trim(),
      liveChip: document.getElementById('liveChipText').textContent.trim(),
      lbCards: document.querySelectorAll('.lb-card').length,
      lbNames: Array.from(document.querySelectorAll('.lb-card .lbc-name')).map((e) => e.textContent.trim()),
      laneNames: Array.from(document.querySelectorAll('.li-name')).map((e) => e.textContent.trim()).slice(0, 3),
    }));
    assert.equal(race.closing, 'false');
    assert.equal(race.closingHidden, true, '首名冲线前收尾横幅应隐藏');
    assert.equal(race.countdownHidden, true, 'racing 阶段倒计时遮罩应隐藏');
    assert.equal(race.rcLabel, '比赛用时');
    assert.equal(race.liveChip, 'LIVE');
    const c1 = parseClockText(race.rcDigits);
    assert.ok(Number.isFinite(c1) && c1 > 300 && c1 < 3000, `比赛计时应为 mm:ss.cc 且已开始走表: ${race.rcDigits}`);
    assert.equal(race.lbCards, 3);
    assert.deepEqual(race.lbNames, names);
    assert.deepEqual(race.laneNames, names);
    await page.waitForFunction(() => Array.from(document.querySelectorAll('.lb-card .lbc-dist')).some((e) => parseFloat(e.textContent) > 2), null, { timeout: 5000 });
    await sleep(350);
    const race2 = await page.evaluate(() => ({ rcDigits: document.getElementById('rcDigits').textContent.trim(), lbTexts: Array.from(document.querySelectorAll('.lb-card')).map((c) => c.innerText.replace(/\s+/g, ' ').trim()) }));
    assert.ok(parseClockText(race2.rcDigits) > c1, `racing 计时应持续递增: ${race.rcDigits} -> ${race2.rcDigits}`);
    assert.ok(race2.lbTexts.some((t) => t.includes('追风少年') && t.includes('手速')), `排行榜卡片应显示昵称/手速: ${JSON.stringify(race2.lbTexts)}`);
    assertDesktopFits(await desktopMetrics(page), 1920, 1080, '1920×1080 racing');
    await page.screenshot({ path: shotPath('screen-racing-1920x1080-t1.png') });

    // 1280×720：racing 缩放适配、计时继续走
    await page.setViewportSize({ width: 1280, height: 720 });
    await sleep(550);
    assertDesktopFits(await desktopMetrics(page), 1280, 720, '1280×720 racing');
    assert.equal(await page.locator('.lb-card').count(), 3);
    const beforeClock = parseClockText(await page.locator('#rcDigits').textContent());
    await sleep(450);
    const afterClock = parseClockText(await page.locator('#rcDigits').textContent());
    assert.ok(afterClock > beforeClock, `1280×720 下比赛计时应继续递增: ${beforeClock} -> ${afterClock}`);
    await page.screenshot({ path: shotPath('screen-racing-1280x720-t1.png') });

    // 大屏按 R 返回大厅（1280×720）
    await page.keyboard.press('r');
    await waitPhase(page, 'lobby', 2500);
    await page.waitForFunction(() => getComputedStyle(document.getElementById('dockLobby')).display !== 'none', null, { timeout: 3000 });
    await sleep(450);
    const back = await page.evaluate(() => ({
      joinCount: document.getElementById('joinCount').textContent.trim(),
      startDisabled: document.getElementById('startBtn').disabled,
      hostRound: document.getElementById('hostRound').textContent.trim(),
      resultsOpen: document.getElementById('results').classList.contains('is-open'),
      overlayHidden: document.getElementById('countdownOverlay').hidden,
      closing: document.getElementById('stage').dataset.closing,
      laneNames: Array.from(document.querySelectorAll('.li-name')).map((e) => e.textContent.trim()).slice(0, 3),
    }));
    assert.equal(back.resultsOpen, false);
    assert.equal(back.overlayHidden, true);
    assert.equal(back.closing, 'false');
    assert.equal(back.joinCount, '3', '按 R 返回大厅后玩家应保留');
    assert.equal(back.startDisabled, false);
    assert.match(back.hostRound, /02/, `重置后下一轮应为第 02 轮: ${back.hostRound}`);
    assert.deepEqual(back.laneNames, names);
    assertDesktopFits(await desktopMetrics(page), 1280, 720, '1280×720 lobby(重置后)');
    await page.screenshot({ path: shotPath('screen-lobby-1280x720.png') });
    await sleep(1200);
    assert.equal(await page.evaluate(() => document.getElementById('stage').dataset.phase), 'lobby', '重置后大厅应保持稳定');

    // 按钮开始（#startBtn）→ countdown；再点 #resetBtnRace 返回大厅
    await page.click('#startBtn');
    await waitPhase(page, 'countdown', 2000);
    assert.equal(await page.evaluate(() => document.getElementById('countdownOverlay').hidden), false);
    await page.click('#resetBtnRace');
    await waitPhase(page, 'lobby', 2500);
    await page.waitForFunction(() => document.getElementById('hostRound').textContent.includes('03'), null, { timeout: 2000 });
    const afterBtn = await page.evaluate(() => ({ joinCount: document.getElementById('joinCount').textContent.trim(), startDisabled: document.getElementById('startBtn').disabled, phase: document.getElementById('stage').dataset.phase }));
    assert.equal(afterBtn.phase, 'lobby');
    assert.equal(afterBtn.joinCount, '3');
    assert.equal(afterBtn.startDisabled, false);
    assert.deepEqual(sink.issues, [], '大屏页面不应有 console/page error 或失败请求');
    assert.deepEqual(sink.external, [], '大屏页面不应请求任何外链资源');
  } finally {
    for (const t of tappers) t.stop();
    await pool.closeAll();
    await context.close();
  }
}, { timeoutMs: 45000 });

// ===========================================================================
// 2. 全流程（2 手机控制器 + 大屏）：加入 → 开始 → 倒计时 → 连点/长按/蓄力 → 收尾窗口 → 官方成绩 → 返回大厅
// ===========================================================================
suite.test('全流程（2 手机控制器 + 大屏）：加入、大厅 reload、开始→倒计时→比赛、A 快速连点冲线/B 低频未完赛、长按不加速、手动蓄力、比赛中 reload、收尾窗口、官方成绩(冲线/未完赛)、返回大厅', async () => {
  const b = await getBrowser();
  const sink = makeIssueSink('flow');
  await forceLobby();
  const desktop = await newDesktopPage(b, { width: 1920, height: 1080 });
  const envA = await newMobilePage(b, { width: 390, height: 844 });
  const envB = await newMobilePage(b, { width: 390, height: 844 });
  await instrumentPhoneContext(envA.context);
  await instrumentPhoneContext(envB.context);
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
    for (const p of [phoneA, phoneB]) {
      const m = await mobileMetrics(p);
      assert.equal(m.view, 'join');
      assertMobileNoHorizontalOverflow(m, '390×844 join');
      assert.ok(m.viewScrollH <= m.viewClientH + 1, `390×844 加入页不应纵向溢出: ${m.viewScrollH}/${m.viewClientH}`);
      assert.equal(/按住/.test(await interactiveText(p)), false, '加入页不应出现“按住加速/按住”旧玩法文案');
    }
    await phoneA.fill('#name-input', '小明');
    await phoneA.click('#btn-join');
    await waitView(phoneA, 'lobby', 5000);
    await phoneA.waitForFunction(() => document.getElementById('lobby-name').textContent.trim() === '小明', null, { timeout: 3000 });
    await phoneB.fill('#name-input', '小红');
    await phoneB.click('#btn-join');
    await waitView(phoneB, 'lobby', 5000);
    await phoneB.waitForFunction(() => document.getElementById('lobby-name').textContent.trim() === '小红', null, { timeout: 3000 });
    await screen.waitForFunction(() => document.getElementById('joinCount').textContent.trim() === '2', null, { timeout: 4000 });
    await screen.waitForFunction(() => {
      const texts = Array.from(document.querySelectorAll('.li-name')).map((e) => e.textContent.trim());
      return texts.includes('小明') && texts.includes('小红');
    }, null, { timeout: 4000 });
    const lobbyState = await snapshotState(obs);
    assert.equal(lobbyState.phase, 'lobby');
    assert.equal(lobbyState.players.length, 2);
    assert.equal(lobbyState.players.find((p) => p.name === '小明').lane, 0);
    assert.equal(lobbyState.players.find((p) => p.name === '小红').lane, 1);
    assert.equal((await phoneA.locator('#lobby-lane').textContent()).trim(), '#1 赛道');
    assert.equal((await phoneB.locator('#lobby-lane').textContent()).trim(), '#2 赛道');
    for (const [p, label] of [[phoneA, '390×844 lobby'], [phoneB, '390×844 lobby']]) {
      const m = await mobileMetrics(p);
      assert.equal(m.view, 'lobby');
      assertMobileNoHorizontalOverflow(m, label);
      assert.ok(m.viewScrollH <= m.viewClientH + 1, `${label}: 大厅不应纵向溢出 (${m.viewScrollH}/${m.viewClientH})`);
      const txt = await interactiveText(p);
      assert.equal(/按住/.test(txt), false, `${label}: 大厅不应出现“按住加速/按住”旧玩法文案`);
      assert.ok(/连点加速/.test(txt), `${label}: 大厅应展示“连点加速”玩法`);
    }
    // 大厅点按蓄力测试（#lobby-tap-btn）：能量百分比上升
    const lobbyEnergyBefore = parseInt((await phoneA.locator('#lobby-energy-num').textContent()).trim(), 10);
    const lobbyTapBox = await phoneA.locator('#lobby-tap-btn').boundingBox();
    assert.ok(lobbyTapBox && lobbyTapBox.width > 30, '大厅“点按蓄力测试”按钮应可见');
    for (let i = 0; i < 3; i += 1) { // 单次 +0.34 约 0.15s 衰减完，连点 3 次后立即读取
      await phoneA.mouse.click(lobbyTapBox.x + lobbyTapBox.width / 2, lobbyTapBox.y + lobbyTapBox.height / 2);
      await sleep(45);
    }
    await sleep(25);
    const lobbyEnergyAfter = parseInt((await phoneA.locator('#lobby-energy-num').textContent()).trim(), 10);
    assert.ok(lobbyEnergyAfter > lobbyEnergyBefore, `大厅“点按蓄力测试”应提升能量: ${lobbyEnergyBefore} -> ${lobbyEnergyAfter}`);
    await sleep(500);
    await screen.screenshot({ path: shotPath('screen-lobby-players-1920x1080.png') });
    await phoneA.screenshot({ path: shotPath('phone-lobby-390x844.png') });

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
    await screen.waitForFunction(() => document.getElementById('joinCount').textContent.trim() === '2', null, { timeout: 3000 });
    await sleep(200);

    // ---- 大屏点击“开闸起跑”按钮 → 倒计时 → racing ----
    await screen.click('#startBtn');
    await waitPhase(screen, 'countdown', 2500);
    await waitView(phoneA, 'race', 3000);
    await waitView(phoneB, 'race', 3000);
    const cdViews = await Promise.all([phoneA, phoneB].map((p) => p.evaluate(() => ({
      overlayHidden: document.getElementById('countdown-overlay').hidden,
      num: document.getElementById('countdown-num').textContent.trim(),
      name: document.getElementById('race-name').textContent.trim(),
      hasPads: !!document.getElementById('tap-left') && !!document.getElementById('tap-right') && !!document.getElementById('btn-charge'),
    }))));
    assert.equal(cdViews[0].overlayHidden, false, '小明倒计时阶段应显示倒计时遮罩');
    assert.equal(cdViews[1].overlayHidden, false, '小红倒计时阶段应显示倒计时遮罩');
    assert.match(cdViews[0].num, /^[1-3]$/, `倒计时数字应为 1-3: ${cdViews[0].num}`);
    assert.equal(cdViews[0].name, '小明');
    assert.equal(cdViews[1].name, '小红');
    assert.ok(cdViews[0].hasPads && cdViews[1].hasPads, '比赛视图应包含左右连点区与手动蓄力按钮');
    await waitPhase(screen, 'racing', 5000);
    for (const p of [phoneA, phoneB]) await p.waitForFunction(() => document.getElementById('countdown-overlay').hidden === true, null, { timeout: 4000 });
    const racingMsg = obs.messages.filter((m) => m.type === 'state' && m.state.phase === 'racing').pop();
    assert.ok(racingMsg, 'observer 应收到 racing state');
    const raceDeadline0 = racingMsg.state.phaseEndsAt;
    const raceStart = raceDeadline0 - 30000;
    const round = racingMsg.state.round;
    assert.equal(racingMsg.state.closing, false);
    const raceMark = obs.mark();
    const racingAt = Date.now();
    await sleep(150);
    const racingNotHeld = await interactiveText(phoneA);
    assert.equal(/按住/.test(racingNotHeld), false, '比赛视图不应出现“按住加速/按住”旧玩法文案');

    // ---- 控制器 A（小明）：先做 3 次真实鼠标点击（真实 pointerdown 路径），再启动 10 次/秒页面内连点泵 ----
    const sentA0 = await sentSummary(phoneA);
    for (const sel of ['#tap-left', '#tap-right', '#tap-left']) {
      const box = await phoneA.locator(sel).boundingBox();
      assert.ok(box && box.width > 60 && box.height > 100, `${sel} 应足够大: ${JSON.stringify(box)}`);
      await phoneA.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await sleep(60);
    }
    await sleep(220);
    const sentA1 = await sentSummary(phoneA);
    assert.equal(sentA1.taps - sentA0.taps, 3, `A 的 3 次真实点击应产生 3 个 taps: ${sentA1.taps - sentA0.taps}`);
    await installTapPump(phoneA);
    await phoneA.evaluate(() => window.__qaTap.start(10, false));

    // ---- 长按不持续加速：小红按住 #tap-left 约 760ms，只应产生 1 个 tap ----
    await sleep(250);
    const sentB0 = await sentSummary(phoneB);
    const bPressMark = obs.mark();
    await pressAt(phoneB, '#tap-left');
    await phoneB.waitForFunction(() => document.getElementById('tap-left').classList.contains('is-down'), null, { timeout: 1500 });
    const holdStart = Date.now();
    await sleep(320);
    const midHold = await sentSummary(phoneB);
    assert.equal(midHold.taps - sentB0.taps, 1, `长按开始后应只产生 1 个 tap（而不是持续点击）: ${midHold.taps - sentB0.taps}`);
    const midTick = lastTickSince(obs, bPressMark);
    const midB = tickPlayer(midTick, idB);
    if (midB) {
      assert.ok(midB.tapRate <= 1.34, `长按期间服务端 B 的 tapRate 不应持续累积（1 次点击 → ≤1.33）: ${midB.tapRate}`);
      assert.ok(midB.speed <= 0.2, `长按期间服务端 B 的 speed 不应持续加速: ${midB.speed}`);
    }
    await sleep(Math.max(0, 760 - (Date.now() - holdStart)));
    const heldSum = await sentSummary(phoneB);
    assert.equal(heldSum.taps - sentB0.taps, 1, `长按约 760ms 全程只能产生 1 个 tap: ${heldSum.taps - sentB0.taps}`);
    await phoneB.mouse.up();
    await sleep(180);
    const afterUp = await sentSummary(phoneB);
    assert.equal(afterUp.taps - sentB0.taps, 1, '松开长按后不应补发 tap');
    const afterHoldTick = lastTickSince(obs, bPressMark);
    const holdB = tickPlayer(afterHoldTick, idB);
    assert.ok(holdB, 'B 应在 tick 中');
    assert.ok(holdB.tapRate <= 1.34, `长按结束后 750ms 窗口内 tapRate 仍应 ≤1.33: ${holdB.tapRate}`);
    assert.ok(holdB.distance < 2.0, `长按 760ms 不应产生明显位移: ${holdB.distance}m`);

    // ---- 手动蓄力（#btn-charge）：小红快速点按 5 次 → 服务端 shake/速度上升、手机端能量百分比上升 ----
    await sleep(650); // 让长按产生的 1 次点击滑出窗口，B 速度归零
    const chargeMark = obs.mark();
    const sentBeforeCharge = await sentSummary(phoneB);
    const cBox = await phoneB.locator('#btn-charge').boundingBox();
    assert.ok(cBox && cBox.width > 30 && cBox.height > 20, `#btn-charge 应可见: ${JSON.stringify(cBox)}`);
    await phoneB.mouse.move(cBox.x + cBox.width / 2, cBox.y + cBox.height / 2);
    for (let i = 0; i < 5; i += 1) {
      await phoneB.mouse.down();
      await phoneB.mouse.up();
      await sleep(50);
    }
    const energyUi = parseInt((await phoneB.locator('#race-energy-num').textContent()).trim(), 10);
    await sleep(80);
    const chargeTicks = ticksSince(obs, chargeMark).map((t) => tickPlayer(t, idB)).filter(Boolean);
    assert.ok(chargeTicks.length >= 3, `蓄力期间应收到 tick: ${chargeTicks.length}`);
    const peakShake = Math.max(...chargeTicks.map((r) => r.shake));
    const peakSpeed = Math.max(...chargeTicks.map((r) => r.speed));
    assert.ok(peakShake > 0.6, `5 次手动蓄力后服务端 shake 应明显上升: peak=${peakShake}`);
    assert.ok(peakSpeed > 0.3, `蓄力加成应使 B 的速度上升: peak speed=${peakSpeed}`);
    assert.ok(energyUi > 40, `手机端能量百分比应上升: ${energyUi}%`);
    const sentAfterCharge = await sentSummary(phoneB);
    assert.equal(sentAfterCharge.taps - sentBeforeCharge.taps, 0, '点击手动蓄力不应产生 taps');
    await sleep(1700);
    const afterChargeTick = lastTickSince(obs, chargeMark);
    const afterChargeB = tickPlayer(afterChargeTick, idB);
    assert.ok(afterChargeB.shake < 0.05, `停手 1.7s 后 shake 应回落到 0: ${afterChargeB.shake}`);
    assert.ok(afterChargeB.speed < 0.05, `停手 1.7s 后 B speed 应回落到 0: ${afterChargeB.speed}`);
    assert.equal(parseInt((await phoneB.locator('#race-energy-num').textContent()).trim(), 10), 0, '停手后手机端能量环应回落到 0');

    // ---- B 低频连点（约 2.5 次/秒，仅点 #tap-left）；A 持续 10 次/秒 ----
    await installTapPump(phoneB);
    await phoneB.evaluate(() => window.__qaTap.start(2.5, true));
    await sleep(1400);
    const pumpTick = lastTickSince(obs, raceMark);
    const mA = tickPlayer(pumpTick, idA);
    const mB = tickPlayer(pumpTick, idB);
    assert.ok(mA.tapRate > 6, `A 连点期间服务端 tapRate 应 >6: ${mA.tapRate}`);
    assert.ok(mA.speed > 0.8, `A 连点期间服务端 speed 应 >0.8: ${mA.speed}`);
    assert.equal(mA.rank, 1);
    assert.equal(mA.finished, false);
    assert.equal(mB.rank, 2);
    assert.equal(mB.finished, false);
    assert.ok(mA.distance > 28, `A 连点约 5.5 秒后应已跑出 28m+: ${mA.distance}`);
    assert.ok(mA.distance > mB.distance + 18, `A 应明显领先 B: A=${mA.distance} B=${mB.distance}`);
    assert.ok(mB.tapRate >= 1.3 && mB.tapRate <= 4.1, `B 低频连点 tapRate 应较低（2.5 次/秒 → 约 1.33~4.0）: ${mB.tapRate}`);
    assert.ok(mB.speed > 0 && mB.speed < 0.5, `B 低速前进（未完赛节奏）: ${mB.speed}`);
    // A 手机端 HUD 核对 + 截图
    const hudA = await phoneA.evaluate(() => ({
      view: document.body.dataset.view,
      name: document.getElementById('race-name').textContent.trim(),
      rank: document.getElementById('race-rank').textContent.trim(),
      total: document.getElementById('race-total').textContent.trim(),
      round: document.getElementById('race-round').textContent.trim(),
      timerCap: document.getElementById('timer-cap').textContent.trim(),
      timer: document.getElementById('race-timer').textContent.trim(),
      dist: parseFloat(document.getElementById('race-distance').textContent),
      distTotal: document.getElementById('race-dist-total').textContent.trim(),
      speed: parseFloat(document.getElementById('race-speed').textContent),
      tapRate: parseFloat(document.getElementById('race-tap-rate').textContent),
      tapRateText: document.getElementById('race-tap-rate').textContent.trim(),
      energy: document.getElementById('race-energy-num').textContent.trim(),
      closingBannerHidden: document.getElementById('closing-banner').hidden,
      finishOverlayHidden: document.getElementById('finish-overlay').hidden,
    }));
    assert.equal(hudA.view, 'race');
    assert.equal(hudA.name, '小明');
    assert.equal(hudA.rank, '1');
    assert.match(hudA.total, /2/, '总人数应为 2');
    assert.ok(hudA.round.includes(String(round)), `轮次应显示第 ${round} 轮: ${hudA.round}`);
    assert.equal(hudA.timerCap, '剩余时间');
    assert.equal(hudA.distTotal, '200');
    assert.ok(parseFloat(hudA.timer) > 18 && parseFloat(hudA.timer) <= 30, `剩余时间应递减且 >18s: ${hudA.timer}`);
    assert.ok(hudA.dist > 28, `A 手机端应显示已完成距离 >28m: ${hudA.dist}`);
    assert.ok(hudA.speed > 25, `A 手机端速度应 >25 km/h（满速约 31）: ${hudA.speed}`);
    assert.ok(hudA.tapRate > 6, `A 手机端手速应 >6 次/秒: ${hudA.tapRateText}`);
    assert.equal(hudA.closingBannerHidden, true);
    assert.equal(hudA.finishOverlayHidden, true);
    const mmA = await mobileMetrics(phoneA);
    assert.equal(mmA.view, 'race');
    assertMobileNoHorizontalOverflow(mmA, '390×844 racing');
    assert.ok(mmA.viewScrollH <= mmA.viewClientH + 1, `390×844 racing 不应纵向溢出: ${mmA.viewScrollH}/${mmA.viewClientH}`);
    await phoneA.screenshot({ path: shotPath('phone-racing-390x844.png') });

    // ---- 大屏 racing（1920×1080 + 1280×720） ----
    const screenRace = await screen.evaluate(() => ({
      phase: document.getElementById('stage').dataset.phase,
      closing: document.getElementById('stage').dataset.closing,
      closingHidden: document.getElementById('closingBanner').hidden,
      rcLabel: document.getElementById('rcLabel').textContent.trim(),
      liveChip: document.getElementById('liveChipText').textContent.trim(),
      rcDigits: document.getElementById('rcDigits').textContent.trim(),
      rcRemain: parseFloat(document.getElementById('rcRemain').textContent),
      lbCards: Array.from(document.querySelectorAll('.lb-card')).map((c) => c.innerText.replace(/\s+/g, ' ').trim()),
      laneNames: Array.from(document.querySelectorAll('.li-name')).map((e) => e.textContent.trim()).slice(0, 2),
      laneTexts: Array.from(document.querySelectorAll('#laneInfos .lane-info')).slice(0, 2).map((c) => c.innerText.replace(/\s+/g, ' ').trim()),
    }));
    assert.equal(screenRace.phase, 'racing');
    assert.equal(screenRace.closing, 'false');
    assert.equal(screenRace.closingHidden, true);
    assert.equal(screenRace.rcLabel, '比赛用时');
    assert.equal(screenRace.liveChip, 'LIVE');
    assert.ok(parseClockText(screenRace.rcDigits) > 3000, `大屏比赛计时应已超过 3 秒: ${screenRace.rcDigits}`);
    assert.ok(screenRace.rcRemain > 15 && screenRace.rcRemain <= 30, `大屏剩余时间应递减: ${screenRace.rcRemain}`);
    assert.equal(screenRace.lbCards.length, 2);
    const cardA = screenRace.lbCards.find((t) => t.includes('小明')) || '';
    const cardB = screenRace.lbCards.find((t) => t.includes('小红')) || '';
    assert.ok(cardA && /手速\s*[4-9](\.\d)?/.test(cardA), `大屏小明卡片应显示高手速: ${cardA}`);
    assert.ok(/名次|1/.test(cardA) && /领先|km\/h/.test(cardA), `大屏小明卡片应显示领先与速度: ${cardA}`);
    assert.ok(cardB && /手速/.test(cardB), `大屏小红卡片应显示手速: ${cardB}`);
    assert.ok(/落后/.test(cardB), `大屏小红卡片应显示落后差距: ${cardB}`);
    assert.deepEqual(screenRace.laneNames, ['小明', '小红']);
    assert.ok(screenRace.laneTexts[0].includes('小明') && /km\/h/.test(screenRace.laneTexts[0]), `左侧赛道条应显示小明与速度: ${screenRace.laneTexts[0]}`);
    assert.ok(screenRace.laneTexts[1].includes('小红'), `左侧第二条赛道应为小红: ${screenRace.laneTexts[1]}`);
    assertDesktopFits(await desktopMetrics(screen), 1920, 1080, '1920×1080 racing');
    await screen.screenshot({ path: shotPath('screen-racing-1920x1080.png') });

    await screen.setViewportSize({ width: 1280, height: 720 });
    await sleep(550);
    assertDesktopFits(await desktopMetrics(screen), 1280, 720, '1280×720 racing');
    const cards1280 = await screen.evaluate(() => ({ cards: document.querySelectorAll('.lb-card').length, digit: document.getElementById('rcDigits').textContent.trim(), closingHidden: document.getElementById('closingBanner').hidden }));
    assert.equal(cards1280.cards, 2);
    assert.equal(cards1280.closingHidden, true);
    await sleep(260);
    const digit1280b = await screen.locator('#rcDigits').textContent();
    assert.ok(parseClockText(digit1280b) > parseClockText(cards1280.digit), '1280×720 下比赛计时应继续递增');
    await screen.screenshot({ path: shotPath('screen-racing-1280x720.png') });
    await screen.setViewportSize({ width: 1920, height: 1080 });
    await sleep(400);

    // ---- 手机 360×640 racing（小红低频连点期间临时切换视口） ----
    await phoneB.setViewportSize({ width: 360, height: 640 });
    await sleep(500);
    const mB360 = await mobileMetrics(phoneB);
    assert.equal(mB360.view, 'race');
    assertMobileNoHorizontalOverflow(mB360, '360×640 racing');
    assert.ok(mB360.viewScrollH <= mB360.viewClientH + 1, `360×640 racing 不应纵向溢出: ${mB360.viewScrollH}/${mB360.viewClientH}`);
    const pads360 = await phoneB.evaluate(() => {
      const pick = (id) => { const el = document.getElementById(id); const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
      return { tapLeft: pick('tap-left'), tapRight: pick('tap-right'), btnCharge: pick('btn-charge'), innerW: innerWidth, innerH: innerHeight, name: document.getElementById('race-name').textContent.trim() };
    });
    for (const key of ['tapLeft', 'tapRight']) {
      const r = pads360[key];
      assert.ok(r.w > 100 && r.h > 150, `360×640 ${key} 点击区应足够大: ${JSON.stringify(r)}`);
      assert.ok(r.l >= -1 && r.t >= -1 && r.r <= 361 && r.b <= 641, `360×640 ${key} 应在视口内: ${JSON.stringify(r)}`);
    }
    assert.ok(pads360.btnCharge.w > 30 && pads360.btnCharge.t >= 0 && pads360.btnCharge.r <= 361, '360×640 #btn-charge 应在视口内');
    assert.equal(pads360.name, '小红');
    await sleep(200);
    const sentB360a = await sentSummary(phoneB);
    await sleep(300);
    const sentB360b = await sentSummary(phoneB);
    assert.ok(sentB360b.packets - sentB360a.packets >= 4, `视口变化后 B 应仍以 20Hz 发送控制包: ${sentB360b.packets - sentB360a.packets} 包/300ms`);
    await phoneB.screenshot({ path: shotPath('phone-racing-360x640.png') });
    await phoneB.setViewportSize({ width: 390, height: 844 });
    await sleep(450);
    assertMobileNoHorizontalOverflow(await mobileMetrics(phoneB), '390×844 racing(恢复后)');
    // 停止 B 的低频连点泵（之后仅 20Hz 空包，保持未完赛）
    await phoneB.evaluate(() => window.__qaTap.stop());

    // ---- 刷新重连 (2)：比赛中 reload 手机 B，6 秒内自动恢复比赛视图与身份，并恢复 20Hz 控制 ----
    const bClientId = await phoneB.evaluate(() => localStorage.getItem('shakeRush.clientId'));
    const preReload = await snapshotState(obs);
    const preB = byId(preReload.players, idB);
    assert.ok(preB && preB.connected === true && preB.finished === false, 'reload 前 B 应在线且未完赛');
    assert.equal(preReload.players.length, 2);
    const reloadRaceAt = Date.now();
    await phoneB.reload({ waitUntil: 'domcontentloaded' });
    await waitView(phoneB, 'race', 6000);
    await phoneB.waitForFunction(() => document.getElementById('race-name').textContent.trim() === '小红', null, { timeout: 3000 });
    await phoneB.waitForFunction(() => document.getElementById('countdown-overlay').hidden === true, null, { timeout: 3000 });
    const raceReloadMs = Date.now() - reloadRaceAt;
    assert.ok(raceReloadMs <= 6000, `比赛中 reload 自动恢复耗时 ${raceReloadMs}ms，应 ≤ 6s 宽限期`);
    const afterReload = await snapshotState(obs);
    assert.equal(afterReload.phase, 'racing', 'reload 恢复后仍在比赛中');
    assert.equal(afterReload.players.length, 2, 'reload 不应产生重复玩家');
    const reloadedB = byId(afterReload.players, idB);
    assert.ok(reloadedB, 'B 的 playerId 应保持不变');
    assert.equal(reloadedB.connected, true, 'B 重连后 connected=true');
    assert.equal(reloadedB.finished, false);
    assert.equal(reloadedB.finishTimeMs, null);
    assert.ok(reloadedB.distance >= preB.distance - 0.05, `reload 后 B 距离不应回退: ${preB.distance} -> ${reloadedB.distance}`);
    assert.equal(await phoneB.evaluate(() => localStorage.getItem('shakeRush.clientId')), bClientId, 'reload 后 clientId 保持不变');
    await sleep(150);
    const sentReloadA = await sentSummary(phoneB);
    await sleep(700);
    const sentReloadB = await sentSummary(phoneB);
    assert.ok(sentReloadA.packets > 0 && sentReloadB.packets - sentReloadA.packets >= 8, `reload 恢复后应继续约 20Hz 发送控制包: ${sentReloadA.packets} -> ${sentReloadB.packets}`);
    const reloadUi = await phoneB.evaluate(() => ({ view: document.body.dataset.view, name: document.getElementById('race-name').textContent.trim() }));
    assert.equal(reloadUi.view, 'race');
    assert.equal(reloadUi.name, '小红');
    const tkAfterReload = lastTickSince(obs, raceMark);
    const aStill = tickPlayer(tkAfterReload, idA);
    assert.ok(aStill.tapRate > 6 && aStill.speed > 0.8, `reload B 期间 A 应保持连点加速: tapRate=${aStill.tapRate} speed=${aStill.speed}`);
    assert.ok(reloadedB.distance > 2, `B 应已有一定位移: ${reloadedB.distance}`);

    // ---- 等待首名（A）冲线：closing 状态（首名冲线后 5 秒收尾窗口，< 30s，phaseEndsAt 为整数毫秒）----
    const closingMsg = await obs.waitState((s) => s.phase === 'racing' && s.closing === true, { from: raceMark, timeout: 30000, label: 'closing state after A finishes' });
    const closingIdx = obs.messages.indexOf(closingMsg);
    const cs = closingMsg.state;
    const cA = byId(cs.players, idA);
    const cB = byId(cs.players, idB);
    assert.equal(cs.closing, true);
    assert.equal(cA.finished, true, 'A 应已冲线');
    assert.equal(Number.isInteger(cA.finishTimeMs), true, `A.finishTimeMs 应为整数: ${cA.finishTimeMs}`);
    const tA = cA.finishTimeMs;
    assert.ok(tA >= 22000 && tA <= 28500, `A（10 次/秒连点）应在约 24~28s 冲线: ${tA}ms`);
    assert.equal(cA.rank, 1);
    assert.equal(cA.distance, 200);
    assert.equal(cA.tapRate, 0, '已冲线者 tapRate 应为 0');
    assert.equal(cB.finished, false, 'B 此时应仍未冲线');
    assert.equal(cB.finishTimeMs, null);
    assert.equal(cB.rank, 2);
    assert.ok(cB.distance > 2 && cB.distance < 120, `B 低频连点/蓄力后应明显落后且未完赛: ${cB.distance}m`);
    assert.ok(cA.distance > cB.distance + 80);
    const expectedEnd = Math.min(raceDeadline0, raceStart + tA + 5000);
    assert.equal(Number.isInteger(cs.phaseEndsAt), true, `closing phaseEndsAt 应为整数毫秒: ${cs.phaseEndsAt}`);
    assert.ok(Math.abs(cs.phaseEndsAt - expectedEnd) <= 1, `closing phaseEndsAt 应≈min(30s, A 冲线+5s): 实际 ${cs.phaseEndsAt}, 期望 ${expectedEnd}`);
    assert.ok(cs.phaseEndsAt < raceDeadline0 - 500, `收尾窗口应明显短于 30s（实际缩短 ${Math.round(raceDeadline0 - cs.phaseEndsAt)}ms）`);
    assert.ok(cs.phaseEndsAt <= raceDeadline0, '收尾截止不得超过 30s');
    await phoneA.evaluate(() => { if (window.__qaTap) window.__qaTap.stop(); }); // A 已冲线，停止页面内连点泵

    // ---- 大屏收尾状态（closing=true）----
    await screen.waitForFunction(() => document.getElementById('stage').dataset.closing === 'true', null, { timeout: 2500 });
    await sleep(350);
    const closingDom = await screen.evaluate(() => ({
      phase: document.getElementById('stage').dataset.phase,
      closing: document.getElementById('stage').dataset.closing,
      bannerHidden: document.getElementById('closingBanner').hidden,
      closingSec: parseFloat(document.getElementById('closingBannerSec').textContent),
      clockClosingSec: parseFloat(document.getElementById('closingSec').textContent),
      rcLabel: document.getElementById('rcLabel').textContent.trim(),
      liveChip: document.getElementById('liveChipText').textContent.trim(),
      lbNote: document.getElementById('lbNote').textContent.trim(),
      closingFirst: document.getElementById('closingFirst').textContent.trim(),
      lbCards: Array.from(document.querySelectorAll('.lb-card')).map((c) => c.innerText.replace(/\s+/g, ' ').trim()),
      laneTexts: Array.from(document.querySelectorAll('#laneInfos .lane-info')).slice(0, 2).map((c) => c.innerText.replace(/\s+/g, ' ').trim()),
    }));
    assert.equal(closingDom.phase, 'racing');
    assert.equal(closingDom.closing, 'true');
    assert.equal(closingDom.bannerHidden, false, '首名冲线后大屏应显示收尾横幅');
    assert.ok(closingDom.closingSec > 0 && closingDom.closingSec <= 5, `收尾倒计时应 ≤5 秒: ${closingDom.closingSec}`);
    assert.ok(closingDom.clockClosingSec > 0 && closingDom.clockClosingSec <= 5, `顶部收尾剩余应 ≤5 秒: ${closingDom.clockClosingSec}`);
    assert.equal(closingDom.rcLabel, '收尾冲刺');
    assert.equal(closingDom.liveChip, 'CLOSING');
    assert.ok(/收尾/.test(closingDom.lbNote), `榜单副标应提示收尾窗口: ${closingDom.lbNote}`);
    assert.ok(closingDom.closingFirst.includes('小明') && /冲线\s*00:\d\d\.\d\d/.test(closingDom.closingFirst), `收尾横幅应显示首名与冲线时间: ${closingDom.closingFirst}`);
    assert.ok(closingDom.laneTexts[0].includes('小明') && /冲线\s*00:\d\d\.\d\d/.test(closingDom.laneTexts[0]), `左侧小明赛道条应显示冲线时间: ${closingDom.laneTexts[0]}`);
    assert.ok(closingDom.laneTexts[1].includes('小红') && /收尾冲刺/.test(closingDom.laneTexts[1]), `左侧小红赛道条应显示收尾冲刺: ${closingDom.laneTexts[1]}`);
    assert.ok(closingDom.lbCards.some((t) => t.includes('小红')), '收尾期间榜单仍显示小红');
    assert.ok(closingDom.lbCards.some((t) => t.includes('小明') && /获胜|冲线\s*00:\d\d\.\d\d/.test(t)), `收尾期间小明卡片应显示获胜/冲线时间: ${JSON.stringify(closingDom.lbCards)}`);
    assertDesktopFits(await desktopMetrics(screen), 1920, 1080, '1920×1080 closing');
    await screen.screenshot({ path: shotPath('screen-closing-1920x1080.png') });

    // ---- 手机 A：冲线后 #finish-overlay（冲线用时 / 名次 / 等待收尾）----
    await phoneA.waitForFunction(() => document.getElementById('finish-overlay').hidden === false, null, { timeout: 2500 });
    await sleep(250);
    const finishA = await phoneA.evaluate(() => ({
      view: document.body.dataset.view,
      overlayHidden: document.getElementById('finish-overlay').hidden,
      finishTime: document.getElementById('finish-time').textContent.trim(),
      finishRank: document.getElementById('finish-rank').textContent.trim(),
      finishSub: document.getElementById('finish-sub').textContent.trim(),
      timerCap: document.getElementById('timer-cap').textContent.trim(),
      locked: document.getElementById('tap-left').classList.contains('is-locked'),
    }));
    assert.equal(finishA.view, 'race');
    assert.equal(finishA.overlayHidden, false, 'A 冲线后应显示冲线遮罩');
    assert.equal(finishA.finishTime, fmtTime(tA), `A 冲线遮罩时间应等于服务端 finishTimeMs 格式化结果: ${finishA.finishTime} vs ${fmtTime(tA)}`);
    assert.equal(finishA.finishRank, '1');
    assert.match(finishA.finishSub, /收尾|等待/, `A 冲线遮罩副标应显示等待收尾/等待其他选手: ${finishA.finishSub}`);
    assert.match(finishA.timerCap, /收尾冲刺|已冲线/, `A 冲线后的计时标题应为收尾冲刺/已冲线: ${finishA.timerCap}`);
    assert.equal(finishA.locked, true, '已冲线后点击区应锁定');
    await phoneA.screenshot({ path: shotPath('phone-finish-overlay-390x844.png') });

    // ---- 手机 B：未冲线 + closing → #timer-cap “收尾冲刺”、收尾横幅、最后机会提示 ----
    await phoneB.waitForFunction(() => document.getElementById('timer-cap').textContent.trim() === '收尾冲刺', null, { timeout: 2500 });
    await sleep(200);
    const closingB = await phoneB.evaluate(() => ({
      view: document.body.dataset.view,
      timerCap: document.getElementById('timer-cap').textContent.trim(),
      timer: parseFloat(document.getElementById('race-timer').textContent),
      closingBannerHidden: document.getElementById('closing-banner').hidden,
      closingLeft: parseFloat(document.getElementById('closing-left').textContent),
      footHint: document.getElementById('race-foot-hint').textContent.trim(),
      finishOverlayHidden: document.getElementById('finish-overlay').hidden,
      locked: document.getElementById('tap-left').classList.contains('is-locked'),
    }));
    assert.equal(closingB.view, 'race');
    assert.equal(closingB.timerCap, '收尾冲刺');
    assert.ok(closingB.timer > 0 && closingB.timer <= 5.2, `B 的剩余时间应切换为收尾窗口剩余（≤5s）: ${closingB.timer}`);
    assert.equal(closingB.closingBannerHidden, false, 'B 未冲线且收尾中应显示收尾横幅');
    assert.ok(closingB.closingLeft > 0 && closingB.closingLeft <= 5, `收尾横幅倒计时应 ≤5s: ${closingB.closingLeft}`);
    assert.ok(closingB.footHint.includes('最后机会'), `B 收尾期应提示最后机会: ${closingB.footHint}`);
    assert.equal(closingB.finishOverlayHidden, true, 'B 未冲线不应显示冲线遮罩');
    assert.equal(closingB.locked, false, 'B 收尾期仍可连点冲刺');
    assertMobileNoHorizontalOverflow(await mobileMetrics(phoneB), '390×844 closing');
    await phoneB.screenshot({ path: shotPath('phone-closing-390x844.png') });

    // ---- 收尾窗口到期 → finished（B 未冲线保持 finished=false / finishTimeMs=null）----
    const finishedMsg = await obs.waitState((s) => s.phase === 'finished', { from: closingIdx, timeout: 8000, label: 'finished after closing window' });
    const finishedIdx = obs.messages.indexOf(finishedMsg);
    assert.ok(finishedMsg.serverTime >= expectedEnd - 2 && finishedMsg.serverTime <= expectedEnd + 300, `比赛应在收尾窗口到期时结束: serverTime=${finishedMsg.serverTime}, expectedEnd=${expectedEnd}（差 ${Math.round(finishedMsg.serverTime - expectedEnd)}ms）`);
    const fs = finishedMsg.state;
    assert.equal(fs.phase, 'finished');
    assert.equal(fs.round, round);
    assert.equal(fs.closing, false);
    const fA = byId(fs.players, idA);
    const fB = byId(fs.players, idB);
    assert.equal(fA.finished, true);
    assert.equal(fA.finishTimeMs, tA);
    assert.equal(fA.rank, 1);
    assert.equal(fA.distance, 200);
    assert.equal(fB.finished, false, 'B 未完赛不得被置 finished=true');
    assert.equal(fB.finishTimeMs, null, 'B 未完赛 finishTimeMs 必须为 null');
    assert.equal(fB.rank, 2);
    assert.ok(fB.distance > 2 && fB.distance < 120, `B 最终距离应明显小于 200: ${fB.distance}`);
    let dBFinal = Number(fB.distance.toFixed(1));
    for (const p of [fA, fB]) { assert.equal(p.speed, 0); assert.equal(p.tapRate, 0); assert.equal(p.shake, 0); assert.equal(p.connected, true); }
    const closingTicks = obs.ticks(closingIdx, finishedIdx);
    assert.ok(closingTicks.length > 30, `收尾窗口内应有持续 racing tick: ${closingTicks.length}`);
    assert.ok(closingTicks.every((t) => t.closing === true && tickPlayer(t, idA).finished === true && tickPlayer(t, idB).finished === false && tickPlayer(t, idB).finishTimeMs === null), '收尾窗口内 tick：closing=true、A 已冲线、B 仍未冲线');

    // ---- 大屏官方成绩（#results.is-open）：领奖台 + 完整榜单（冲线时间 / 未完赛 · 距离） ----
    await screen.waitForFunction(() => document.getElementById('results').classList.contains('is-open'), null, { timeout: 3000 });
    await screen.waitForFunction(() => document.getElementById('podium1')?.querySelector('.po-name')?.textContent.trim() === '小明', null, { timeout: 3000 });
    await sleep(1300); // 等领奖台入场动画
    const resDom = await screen.evaluate(() => {
      const col = (r) => {
        const el = document.getElementById('podium' + r);
        const q = (sel) => { const n = el.querySelector(sel); return n ? n.textContent.trim() : ''; };
        return { ghost: el.classList.contains('is-ghost'), name: q('.po-name'), result: q('.po-result') };
      };
      const rows = Array.from(document.querySelectorAll('#boardList .board-row:not(.is-ghost)')).map((li) => ({
        rank: (li.querySelector('.br-rank') || {}).textContent?.trim() || '',
        name: (li.querySelector('.br-name') || {}).textContent?.trim() || '',
        lane: (li.querySelector('.br-lane') || {}).textContent?.trim() || '',
        result: (li.querySelector('.br-result') || {}).textContent?.trim() || '',
        tag: (li.querySelector('.br-tag') || {}).textContent?.trim() || '',
      }));
      return {
        open: document.getElementById('results').classList.contains('is-open'),
        ariaHidden: document.getElementById('results').getAttribute('aria-hidden'),
        phase: document.getElementById('stage').dataset.phase,
        closing: document.getElementById('stage').dataset.closing,
        rcLabel: document.getElementById('rcLabel').textContent.trim(),
        rcDigits: document.getElementById('rcDigits').textContent.trim(),
        liveChip: document.getElementById('liveChipText').textContent.trim(),
        chip: document.getElementById('resultsChip').textContent.trim(),
        podium: [1, 2, 3].map(col),
        rows,
        ghosts: document.querySelectorAll('#boardList .board-row.is-ghost').length,
        boardCount: document.getElementById('boardCount').textContent.trim(),
        autoNextRound: document.getElementById('autoNextRound').textContent.trim(),
        autoNextSec: parseFloat(document.getElementById('autoNextSec').textContent),
        resetBtnVisible: !!(document.getElementById('resultsResetBtn').offsetWidth > 0),
      };
    });
    const tALabel = fmtTime(tA);
    const dBText = dBFinal.toFixed(1) + ' m';
    assert.equal(resDom.open, true, '结果层应打开');
    assert.equal(resDom.ariaHidden, 'false');
    assert.equal(resDom.phase, 'finished');
    assert.equal(resDom.closing, 'false');
    assert.equal(resDom.rcLabel, '官方成绩');
    assert.equal(resDom.liveChip, 'FINAL');
    assert.equal(resDom.rcDigits, tALabel, `顶部时钟应显示首名冲线用时: ${resDom.rcDigits} vs ${tALabel}`);
    assert.ok(resDom.chip.includes('第 ' + round + ' 轮') && resDom.chip.includes('2'), `结果页 chip 应显示第 ${round} 轮 · 2 名选手: ${resDom.chip}`);
    assert.equal(resDom.podium[0].ghost, false);
    assert.equal(resDom.podium[0].name, '小明', '冠军领奖台应为小明');
    assert.equal(resDom.podium[0].result, '冲线 ' + tALabel, `冠军领奖台成绩应为“冲线 ${tALabel}”: ${resDom.podium[0].result}`);
    assert.equal(resDom.podium[1].ghost, false);
    assert.equal(resDom.podium[1].name, '小红', '亚军领奖台应为小红');
    assert.equal(resDom.podium[1].result, '未完赛 · ' + dBText, `亚军领奖台应显示未完赛距离: ${resDom.podium[1].result}`);
    assert.equal(resDom.podium[2].ghost, true, '仅 2 人参赛，季军领奖台应为虚位以待');
    assert.equal(resDom.rows.length, 2, `完整榜单应有 2 行真人成绩: ${JSON.stringify(resDom.rows)}`);
    assert.equal(resDom.ghosts, 6, '其余 6 行为虚位以待 ghost 行');
    assert.deepEqual(resDom.rows[0], { rank: '1', name: '小明', lane: 'L01', result: '冲线 ' + tALabel, tag: '冲线' });
    assert.deepEqual(resDom.rows[1], { rank: '2', name: '小红', lane: 'L02', result: '未完赛 · ' + dBText, tag: '未完赛' });
    assert.ok(resDom.rows[1].result.includes('未完赛') && !resDom.rows[1].result.includes('冲线'), 'B 行不得出现“冲线”');
    assert.equal(resDom.boardCount, '共 2 人 · 200M');
    assert.equal(resDom.autoNextRound, 'ROUND ' + String(round + 1).padStart(2, '0'));
    assert.ok(resDom.autoNextSec >= 1 && resDom.autoNextSec <= 10, `自动回大厅倒计时应 ≤10s: ${resDom.autoNextSec}`);
    assert.equal(resDom.resetBtnVisible, true, '返回大厅按钮应可见');
    assertDesktopFits(await desktopMetrics(screen), 1920, 1080, '1920×1080 results');
    assert.equal(/按住/.test(await interactiveText(screen)), false, '结果页不应出现“按住”旧玩法文案');
    await screen.screenshot({ path: shotPath('screen-results-1920x1080.png') });

    // ---- 手机 A 结果页（冲线者）：data-finished=true、冲线时间、200.0 米、榜单 ----
    await waitView(phoneA, 'result', 5000);
    await phoneA.waitForFunction(() => document.getElementById('result-name').textContent.trim() === '小明', null, { timeout: 4000 });
    await sleep(450);
    const resA = await phoneA.evaluate(() => ({
      view: document.body.dataset.view,
      heroFinished: document.getElementById('result-hero').dataset.finished,
      tier: document.getElementById('result-hero').dataset.tier,
      title: document.getElementById('result-title').textContent.trim(),
      rank: document.getElementById('result-rank').textContent.trim(),
      name: document.getElementById('result-name').textContent.trim(),
      finishTime: document.getElementById('result-finish-time').textContent.trim(),
      distance: document.getElementById('result-distance').textContent.trim(),
      distTotal: document.getElementById('result-dist-total').textContent.trim(),
      total: document.getElementById('result-total').textContent.trim(),
      sub: document.getElementById('result-sub').textContent.trim(),
      medalHidden: document.getElementById('result-medal').hidden,
      medal: document.getElementById('result-medal').textContent.trim(),
      list: Array.from(document.querySelectorAll('#result-list li')).map((li) => ({ cls: li.className, finished: li.dataset.finished, name: (li.querySelector('.result-row-name') || {}).textContent?.trim(), res: (li.querySelector('.result-row-res') || {}).textContent?.trim() })),
      nextNum: parseFloat(document.getElementById('result-next-num').textContent),
      finishOverlayHidden: document.getElementById('finish-overlay').hidden,
    }));
    assert.equal(resA.view, 'result');
    assert.equal(resA.heroFinished, 'true', 'A 结果页 data-finished 应为 true');
    assert.equal(resA.tier, 'gold');
    assert.equal(resA.title, '冲线！');
    assert.equal(resA.rank, '1');
    assert.equal(resA.name, '小明');
    assert.equal(resA.finishTime, tALabel, `A 结果页冲线时间应为 ${tALabel}: ${resA.finishTime}`);
    assert.equal(resA.distance, '200.0');
    assert.equal(resA.distTotal, '200');
    assert.equal(resA.total, '2');
    assert.ok(resA.sub.includes('冲线用时 ' + tALabel), `A 结果副标应显示冲线用时: ${resA.sub}`);
    assert.equal(resA.medalHidden, false);
    assert.equal(resA.medal, '冠军');
    assert.equal(resA.list.length, 2);
    assert.equal(resA.list[0].name, '小明');
    assert.equal(resA.list[0].res, '冲线 ' + tALabel);
    assert.equal(resA.list[0].finished, 'true');
    assert.ok(resA.list[0].cls.includes('is-finished'));
    assert.equal(resA.list[1].name, '小红');
    assert.equal(resA.list[1].res, '未完赛 · ' + dBText);
    assert.equal(resA.list[1].finished, 'false');
    assert.ok(resA.list[1].cls.includes('is-unfinished'));
    assert.ok(resA.nextNum >= 1 && resA.nextNum <= 10, `A 结果页下一轮倒计时应 ≤10s: ${resA.nextNum}`);
    const mmA2 = await mobileMetrics(phoneA);
    assert.equal(mmA2.view, 'result');
    assertMobileNoHorizontalOverflow(mmA2, '390×844 result(冲线)');
    await phoneA.screenshot({ path: shotPath('phone-result-finished-390x844.png') });

    // ---- 手机 B 结果页（未完赛）：data-finished=false、“未完赛”、距离 < 200 ----
    await waitView(phoneB, 'result', 5000);
    await phoneB.waitForFunction(() => document.getElementById('result-name').textContent.trim() === '小红', null, { timeout: 4000 });
    await sleep(350);
    const resB = await phoneB.evaluate(() => ({
      view: document.body.dataset.view,
      heroFinished: document.getElementById('result-hero').dataset.finished,
      tier: document.getElementById('result-hero').dataset.tier,
      title: document.getElementById('result-title').textContent.trim(),
      rank: document.getElementById('result-rank').textContent.trim(),
      name: document.getElementById('result-name').textContent.trim(),
      finishTime: document.getElementById('result-finish-time').textContent.trim(),
      distance: document.getElementById('result-distance').textContent.trim(),
      distTotal: document.getElementById('result-dist-total').textContent.trim(),
      sub: document.getElementById('result-sub').textContent.trim(),
      total: document.getElementById('result-total').textContent.trim(),
      medalHidden: document.getElementById('result-medal').hidden,
      finishCardUnfinished: document.getElementById('result-finish-card').classList.contains('is-unfinished'),
      list: Array.from(document.querySelectorAll('#result-list li')).map((li) => ({ name: (li.querySelector('.result-row-name') || {}).textContent?.trim(), res: (li.querySelector('.result-row-res') || {}).textContent?.trim(), cls: li.className })),
      nextNum: parseFloat(document.getElementById('result-next-num').textContent),
    }));
    assert.equal(resB.view, 'result');
    assert.equal(resB.heroFinished, 'false', 'B 结果页 data-finished 应为 false');
    assert.equal(resB.tier, 'none');
    assert.equal(resB.title, '第 2 名');
    assert.equal(resB.rank, '2');
    assert.equal(resB.name, '小红');
    assert.equal(resB.finishTime, '未完赛', `B 的 #result-finish-time 应为“未完赛”: ${resB.finishTime}`);
    assert.equal(resB.finishCardUnfinished, true);
    const bShownDist = parseFloat(resB.distance);
    assert.ok(Number.isFinite(bShownDist) && bShownDist < 200, `B 的 #result-distance 应 < 200: ${resB.distance}`);
    assert.ok(Math.abs(bShownDist - dBFinal) <= 0.11, `B 的 #result-distance 应等于服务端最终距离（1 位小数）: UI=${resB.distance} 服务端=${dBFinal}`);
    assert.equal(resB.distTotal, '200');
    assert.equal(resB.sub, '未完赛 · 距离 ' + dBText, `B 结果副标应显示未完赛与距离: ${resB.sub}`);
    assert.equal(resB.total, '2');
    assert.equal(resB.medalHidden, true, '未完赛不应显示冠军/亚军奖牌');
    assert.ok(resB.list[1].res.startsWith('未完赛 · '), `B 在榜单中的成绩应为未完赛: ${resB.list[1].res}`);
    assert.ok(resB.list[1].cls.includes('is-unfinished'));
    assert.ok(resB.nextNum >= 1 && resB.nextNum <= 10);
    const mmB2 = await mobileMetrics(phoneB);
    assert.equal(mmB2.view, 'result');
    assertMobileNoHorizontalOverflow(mmB2, '390×844 result(未完赛)');
    await phoneB.screenshot({ path: shotPath('phone-result-unfinished-390x844.png') });

    // ---- 360×640 结果页（未完赛）：无横向溢出、主卡与底部倒计时在视口内、截图 ----
    await phoneB.setViewportSize({ width: 360, height: 640 });
    await sleep(500);
    const mB360r = await mobileMetrics(phoneB);
    assert.equal(mB360r.view, 'result');
    assertMobileNoHorizontalOverflow(mB360r, '360×640 result');
    const res360 = await phoneB.evaluate(() => {
      const hero = document.getElementById('result-hero').getBoundingClientRect();
      const next = document.getElementById('result-next-num').getBoundingClientRect();
      return { heroVisible: hero.width > 0 && hero.height > 0 && hero.top >= -1, heroRight: hero.right, nextBottom: next.bottom, innerH: innerHeight, innerW: innerWidth, finishTime: document.getElementById('result-finish-time').textContent.trim() };
    });
    assert.ok(res360.heroVisible && res360.heroRight <= res360.innerW + 1, `360×640 结果主卡应在视口内: ${JSON.stringify(res360)}`);
    assert.equal(res360.finishTime, '未完赛');
    assert.ok(res360.nextBottom <= res360.innerH + 1, `360×640 结果页底部倒计时行应在视口内可见: ${JSON.stringify(res360)}`);
    await phoneB.screenshot({ path: shotPath('phone-result-360x640.png') });
    await phoneB.setViewportSize({ width: 390, height: 844 });
    await sleep(300);

    // ---- 大屏点击返回大厅（#resultsResetBtn）→ 两台手机保持已加入并回到等待大厅 ----
    const beforeReset = await snapshotState(obs);
    assert.equal(beforeReset.phase, 'finished', '点击返回大厅前应仍在结果展示中（未到 10 秒自动回大厅）');
    await screen.click('#resultsResetBtn');
    await waitPhase(screen, 'lobby', 3000);
    await screen.waitForFunction(() => !document.getElementById('results').classList.contains('is-open'), null, { timeout: 3000 });
    for (const p of [phoneA, phoneB]) await waitView(p, 'lobby', 4000);
    await phoneA.waitForFunction(() => document.getElementById('lobby-name').textContent.trim() === '小明', null, { timeout: 3000 });
    await phoneB.waitForFunction(() => document.getElementById('lobby-name').textContent.trim() === '小红', null, { timeout: 3000 });
    const afterReset = await snapshotState(obs);
    assert.equal(afterReset.phase, 'lobby');
    assert.equal(afterReset.round, round, '点返回大厅不增减 round');
    assert.equal(afterReset.players.length, 2, '返回大厅后两名玩家保留');
    assert.equal(byId(afterReset.players, idA).lane, 0);
    assert.equal(byId(afterReset.players, idB).lane, 1);
    for (const p of afterReset.players) { assert.equal(p.connected, true); assert.equal(p.distance, 0); assert.equal(p.finished, false); assert.equal(p.finishTimeMs, null); assert.equal(p.rank, 0); }
    await screen.waitForFunction(() => document.getElementById('joinCount').textContent.trim() === '2', null, { timeout: 3000 });
    await screen.waitForFunction(() => document.getElementById('startBtn').disabled === false, null, { timeout: 3000 });
    const screenBack = await screen.evaluate(() => ({
      phase: document.getElementById('stage').dataset.phase,
      resultsOpen: document.getElementById('results').classList.contains('is-open'),
      hostRound: document.getElementById('hostRound').textContent.trim(),
      laneNames: Array.from(document.querySelectorAll('.li-name')).map((e) => e.textContent.trim()).slice(0, 2),
      startLabel: document.getElementById('startBtnLabel').textContent.trim(),
    }));
    assert.equal(screenBack.phase, 'lobby');
    assert.equal(screenBack.resultsOpen, false);
    assert.equal(screenBack.startLabel, '开闸起跑');
    assert.deepEqual(screenBack.laneNames, ['小明', '小红']);
    const nextRoundLabel = String(round + 1).padStart(2, '0');
    assert.ok(screenBack.hostRound.includes(nextRoundLabel), `返回大厅后下一轮应为第 ${nextRoundLabel} 轮: ${screenBack.hostRound}`);
    assertDesktopFits(await desktopMetrics(screen), 1920, 1080, '1920×1080 lobby(返回后)');
    await sleep(400);
    await screen.screenshot({ path: shotPath('screen-lobby-after-return-1920x1080.png') });
    await phoneA.screenshot({ path: shotPath('phone-lobby-after-return-390x844.png') });
    const waitA = await phoneA.evaluate(() => ({ view: document.body.dataset.view, lobbyHidden: document.getElementById('view-lobby').hidden, name: document.getElementById('lobby-name').textContent.trim(), lane: document.getElementById('lobby-lane').textContent.trim() }));
    const waitB = await phoneB.evaluate(() => ({ view: document.body.dataset.view, lobbyHidden: document.getElementById('view-lobby').hidden, name: document.getElementById('lobby-name').textContent.trim(), lane: document.getElementById('lobby-lane').textContent.trim() }));
    assert.deepEqual(waitA, { view: 'lobby', lobbyHidden: false, name: '小明', lane: '#1 赛道' });
    assert.deepEqual(waitB, { view: 'lobby', lobbyHidden: false, name: '小红', lane: '#2 赛道' });
    assert.deepEqual(sink.issues, [], '全流程各页面不应有 console/page error 或失败请求');
    assert.deepEqual(sink.external, [], '全流程各页面不应请求任何外链资源');
  } finally {
    try { await pool.closeAll(); } catch { /* ignore */ }
    for (const ctx of [desktop.context, envA.context, envB.context]) { try { await ctx.close(); } catch { /* ignore */ } }
  }
}, { timeoutMs: 100000 });

// ===========================================================================
// 3. 手机 390×844 / 360×640：加入校验、加入成功、大屏出现对应名字/lane、无“按住加速”、XSS 纯文本
// ===========================================================================
suite.test('手机 390×844 与 360×640：加入校验、加入成功、大屏出现名字与 lane、大厅无“按住加速”文案、XSS 昵称纯文本不执行不注入 DOM', async () => {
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
    await waitUntil(async () => (await desktop.page.evaluate(() => document.getElementById('joinCount').textContent.trim())) === '0', { timeout: 4000, label: 'lobby empty before join test' });

    // ---- 手机 A（390×844）：加入校验 ----
    const phoneA = envA.page;
    await phoneA.goto(`${BASE}/play`, { waitUntil: 'domcontentloaded' });
    await waitView(phoneA, 'join');
    let mm = await mobileMetrics(phoneA);
    assert.equal(mm.view, 'join');
    assertMobileNoHorizontalOverflow(mm, '390×844 join');
    assert.ok(mm.viewScrollH <= mm.viewClientH + 1, `390×844 加入页不应纵向溢出: ${mm.viewScrollH}/${mm.viewClientH}`);
    assert.equal(/按住/.test(await interactiveText(phoneA)), false, '加入页不应出现“按住加速/按住”旧玩法文案');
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
    const errText = (await phoneA.locator('#join-error').textContent()).trim();
    assert.match(errText, /最多\s*12\s*个字符/, `超长昵称应提示最多 12 个字符: ${errText}`);
    assert.equal(await phoneA.evaluate(() => document.body.dataset.view), 'join');
    const health0 = JSON.parse((await rawRequest({ port, path: '/api/health' })).body);
    assert.equal(health0.players, 0, '加入校验失败不应在服务端创建玩家');
    // 合法昵称：截图 join 视图后提交
    await phoneA.fill('#name-input', '手机甲');
    await phoneA.waitForFunction(() => document.getElementById('name-counter').textContent.trim() === '3/12', null, { timeout: 1500 });
    await sleep(350);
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
    assert.ok(mm.viewScrollH <= mm.viewClientH + 1, `390×844 大厅不应纵向溢出: ${mm.viewScrollH}/${mm.viewClientH}`);
    assert.equal(/按住/.test(await interactiveText(phoneA)), false, '大厅不应出现“按住加速/按住”旧玩法文案');
    await phoneA.waitForFunction(() => document.querySelectorAll('#lobby-player-list li').length === 1, null, { timeout: 3000 });
    // 大屏出现对应名字与 lane
    await desktop.page.waitForFunction(() => document.getElementById('joinCount').textContent.trim() === '1', null, { timeout: 3000 });
    await desktop.page.waitForFunction(() => {
      const names = Array.from(document.querySelectorAll('.li-name')).map((e) => e.textContent.trim());
      return names[0] === '手机甲';
    }, null, { timeout: 3000 });
    const lane1 = await desktop.page.evaluate(() => {
      const infos = Array.from(document.querySelectorAll('#laneInfos .lane-info'));
      return { count: infos.length, first: infos[0].innerText.replace(/\s+/g, ' ').trim(), laneNo: (infos[0].querySelector('.li-no') || {}).textContent || '' };
    });
    assert.equal(lane1.count, 8);
    assert.ok(lane1.first.includes('手机甲') && lane1.laneNo.trim() === '01', `大屏第 1 条赛道应显示手机甲（L01）: ${JSON.stringify(lane1)}`);

    // ---- 手机 C（360×640）：加入校验通过、加入成功、大屏出现名字与 lane ----
    const phoneC = envC.page;
    await phoneC.goto(`${BASE}/play`, { waitUntil: 'domcontentloaded' });
    await waitView(phoneC, 'join');
    const m360 = await mobileMetrics(phoneC);
    assert.equal(m360.view, 'join');
    assertMobileNoHorizontalOverflow(m360, '360×640 join');
    assert.ok(m360.viewScrollH <= m360.viewClientH + 1, `360×640 加入页不应纵向溢出: ${m360.viewScrollH}/${m360.viewClientH}`);
    const joinBox = await phoneC.locator('#btn-join').boundingBox();
    assert.ok(joinBox && joinBox.width > 0 && joinBox.y + joinBox.height <= 641, `360×640 join 按钮应在视口内可见: ${JSON.stringify(joinBox)}`);
    await phoneC.fill('#name-input', '小屏用户');
    await sleep(350);
    await phoneC.screenshot({ path: shotPath('phone-join-360x640.png') });
    await phoneC.click('#btn-join');
    await waitView(phoneC, 'lobby', 5000);
    await phoneC.waitForFunction(() => document.getElementById('lobby-name').textContent.trim() === '小屏用户', null, { timeout: 3000 });
    await desktop.page.waitForFunction(() => document.getElementById('joinCount').textContent.trim() === '2', null, { timeout: 3000 });
    await desktop.page.waitForFunction(() => {
      const names = Array.from(document.querySelectorAll('.li-name')).map((e) => e.textContent.trim());
      return names[0] === '手机甲' && names[1] === '小屏用户';
    }, null, { timeout: 3000 });
    mm = await mobileMetrics(phoneC);
    assert.equal(mm.view, 'lobby');
    assertMobileNoHorizontalOverflow(mm, '360×640 lobby');
    assert.ok(mm.viewScrollH <= mm.viewClientH + 1, `360×640 大厅不应纵向溢出: ${mm.viewScrollH}/${mm.viewClientH}`);
    const offscreen = await phoneC.evaluate(() => {
      const bad = [];
      for (const id of ['lobby-name', 'lobby-lane', 'btn-leave']) {
        const el = document.getElementById(id);
        if (!el) { bad.push(id + ':missing'); continue; }
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0 || r.right > innerWidth + 1 || r.left < -1 || r.bottom > innerHeight + 1) bad.push(id + ':' + JSON.stringify({ l: r.left, r: r.right, b: r.bottom, w: r.width }));
      }
      return bad;
    });
    assert.deepEqual(offscreen, [], '360×640 lobby 关键元素不应溢出视口');
    assert.equal((await phoneC.locator('#lobby-lane').textContent()).trim(), '#2 赛道');
    assert.equal(/按住/.test(await interactiveText(phoneC)), false, '360×640 大厅不应出现“按住加速/按住”旧玩法文案');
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
    await desktop.page.waitForFunction((t) => Array.from(document.querySelectorAll('.li-name')).some((e) => e.textContent.trim() === t), truncated, { timeout: 3000 });
    await sleep(300);
    const xssCheck = await desktop.page.evaluate((t) => {
      const holders = Array.from(document.querySelectorAll('.li-name')).filter((e) => e.textContent.trim() === t);
      const holder = holders[0];
      const infos = Array.from(document.querySelectorAll('#laneInfos .lane-info')).map((e) => e.innerText.replace(/\s+/g, ' ').trim());
      return {
        matched: holders.length,
        childElements: holder ? holder.children.length : -1,
        injected: holder ? holder.querySelectorAll('img, svg, script, iframe').length : -1,
        extraImgs: Array.from(document.querySelectorAll('img')).filter((im) => im.id !== 'qrImg').length,
        laneText: infos.find((x) => x.includes(t)) || '',
        xss: window.__xss === undefined ? null : window.__xss,
        joinCount: document.getElementById('joinCount').textContent.trim(),
      };
    }, truncated);
    assert.equal(xssCheck.matched, 1, '大屏应以纯文本显示截断后的 XSS 昵称');
    assert.equal(xssCheck.childElements, 0, '昵称容器不应有子元素（应为纯文本）');
    assert.equal(xssCheck.injected, 0, '昵称容器内不应被注入 img/svg/script/iframe');
    assert.equal(xssCheck.extraImgs, 0, '大屏不应出现二维码以外的注入图片');
    assert.ok(xssCheck.laneText.includes(truncated) && xssCheck.laneText.includes('03'), `大屏第 3 条赛道应以纯文本显示截断昵称: ${xssCheck.laneText}`);
    assert.equal(xssCheck.xss, null, 'window.__xss 不应被设置');
    assert.equal(xssCheck.joinCount, '3');
    // 手机端玩家列表同样应纯文本显示
    await phoneA.waitForFunction((t) => Array.from(document.querySelectorAll('#lobby-player-list .player-chip-name')).some((e) => e.textContent.trim() === t), truncated, { timeout: 3000 });
    const phoneX = await phoneA.evaluate((t) => {
      const els = Array.from(document.querySelectorAll('#lobby-player-list .player-chip-name')).filter((e) => e.textContent.trim() === t);
      return { matched: els.length, childElements: els[0] ? els[0].children.length : -1, xss: window.__xss === undefined ? null : window.__xss, imgs: document.querySelectorAll('#view-lobby img, #view-lobby iframe, #view-lobby script, #lobby-player-list svg').length, text: (document.getElementById('lobby-player-list') || {}).innerText || '' };
    }, truncated);
    assert.equal(phoneX.matched, 1, '手机端玩家列表应显示截断后的 XSS 昵称文本');
    assert.equal(phoneX.childElements, 0, '手机端昵称不应被解析成 HTML 子元素');
    assert.equal(phoneX.imgs, 0, '手机大厅不应出现注入的图片/脚本元素');
    assert.ok(phoneX.text.includes(truncated), '手机端大厅玩家列表应包含截断后的纯文本昵称');
    assert.equal(phoneX.xss, null, '手机端 window.__xss 不应被设置');
    await sleep(250);
    // XSS 测试截图只存入 test-results/qa/，不进入最终 clean 截图目录
    await phoneA.screenshot({ path: qaShotPath('xss-lobby-text-390x844.png') });
    await desktop.page.screenshot({ path: qaShotPath('xss-lobby-text-1920x1080.png') });
    // 关闭 XSS 玩家连接（大厅掉线立即移除）
    await xssWs.close();
    await desktop.page.waitForFunction(() => document.getElementById('joinCount').textContent.trim() === '2', null, { timeout: 3000 });
    await sleep(250);
    assert.deepEqual(sink.issues, [], '各页面不应有 console/page error 或失败请求（/x 404 注入探测也不应出现）');
    assert.deepEqual(sink.external, [], '各页面不应请求任何外链资源');
  } finally {
    await pool.closeAll();
    for (const ctx of [desktop.context, envA.context, envC.context]) { try { await ctx.close(); } catch { /* ignore */ } }
  }
}, { timeoutMs: 55000 });

// ===========================================================================
// 4. 键盘调试：Space/J/F 各计 1 tap、按住 repeat 不连续计 tap、S 提升 shake；输入框内正常输入
// ===========================================================================
suite.test('键盘控制：输入框内 Space/J/F/S 正常输入；焦点不在输入框时 Space/J/F 各计 1 tap、按住 repeat 不连续产生 tap、S 提升 shake；大屏 Enter 开始', async () => {
  const b = await getBrowser();
  const sink = makeIssueSink('keyboard');
  await forceLobby();
  const desktop = await newDesktopPage(b, { width: 1920, height: 1080 });
  const env = await newMobilePage(b, { width: 390, height: 844 });
  await instrumentPhoneContext(env.context);
  const screen = desktop.page;
  const phone = env.page;
  sink.attach(screen, 'screen');
  sink.attach(phone, 'phone-kbd');
  const pool = makeWsPool();
  try {
    await screen.goto(`${BASE}/screen`, { waitUntil: 'domcontentloaded' });
    await waitScreenReady(screen);
    await waitUntil(async () => (await screen.evaluate(() => document.getElementById('joinCount').textContent.trim())) === '0', { timeout: 4000, label: 'lobby empty before keyboard test' });
    await phone.goto(`${BASE}/play`, { waitUntil: 'domcontentloaded' });
    await waitView(phone, 'join');
    // 焦点在输入框内：Space/J/F/S 作为普通字符输入，不触发控制
    await phone.click('#name-input');
    await phone.keyboard.type('A S J F');
    assert.equal(await phone.inputValue('#name-input'), 'A S J F', '输入框内 Space/J/F 应正常输入，不被控制逻辑劫持');
    assert.equal(await phone.evaluate(() => document.body.dataset.view), 'join');
    const sentJoin = await sentSummary(phone);
    assert.equal(sentJoin.taps, 0, '加入页输入不应产生 taps');
    await phone.fill('#name-input', '键盘骑士');
    await phone.press('#name-input', 'Enter');
    await waitView(phone, 'lobby', 5000);
    await phone.waitForFunction(() => document.getElementById('lobby-name').textContent.trim() === '键盘骑士', null, { timeout: 3000 });
    await screen.waitForFunction(() => document.getElementById('joinCount').textContent.trim() === '1', null, { timeout: 3000 });
    // 大屏 Enter 开始 → 倒计时 → 比赛
    await screen.keyboard.press('Enter');
    await waitPhase(screen, 'countdown', 2000);
    await waitView(phone, 'race', 3000);
    await waitPhase(screen, 'racing', 5000);
    await phone.waitForFunction(() => document.getElementById('countdown-overlay').hidden === true, null, { timeout: 4000 });
    const obs = await pool.connect(WS);
    obs.send({ type: 'screen:hello' });
    const helloState = await obs.waitState(() => true, { label: 'observer hello' });
    const me = helloState.state.players.find((p) => p.name === '键盘骑士');
    assert.ok(me, '服务端应有键盘骑士玩家');
    const focusInfo = await phone.evaluate(() => ({ tag: document.activeElement ? document.activeElement.tagName : '', id: document.activeElement ? document.activeElement.id : '' }));
    assert.notEqual(focusInfo.tag, 'INPUT', `加入后焦点不应停留在输入框: ${JSON.stringify(focusInfo)}`);

    // Space / J / F 各按一次 → 恰好 3 个 taps；服务端 tapRate≈4.0、speed/距离上升
    const sent0 = await sentSummary(phone);
    const kMark = obs.mark();
    await phone.keyboard.press('Space');
    await sleep(60);
    await phone.keyboard.press('j');
    await sleep(60);
    await phone.keyboard.press('f');
    await sleep(60);
    await sleep(420);
    const sent1 = await sentSummary(phone);
    assert.equal(sent1.taps - sent0.taps, 3, `Space/J/F 三次独立按键应恰好产生 3 个 taps: ${sent1.taps - sent0.taps}`);
    const kRows = ticksSince(obs, kMark).map((t) => tickPlayer(t, me.id)).filter(Boolean);
    assert.ok(kRows.length >= 4, `按键后应收到 tick: ${kRows.length}`);
    const kPeakRate = Math.max(...kRows.map((r) => r.tapRate));
    const kPeakSpeed = Math.max(...kRows.map((r) => r.speed));
    assert.ok(kPeakRate > 2.5 && kPeakRate <= 4.01, `3 次按键在 750ms 窗口内 tapRate 应约 4.0: peak=${kPeakRate}`);
    assert.ok(kPeakSpeed > 0.2, `Space/J/F 连点后服务端 speed 应上升: peak=${kPeakSpeed}`);
    const lastK = kRows[kRows.length - 1];
    assert.ok(lastK.distance > 0.3, `Space/J/F 连点应产生位移: ${lastK.distance}`);
    const tapUi = parseFloat(await phone.locator('#race-tap-rate').textContent());
    assert.ok(tapUi > 0, `手机端当前手速应 >0: ${tapUi}`);
    await waitUntil(() => { const t = lastTickSince(obs, kMark); const p = tickPlayer(t, me.id); return !!(p && p.tapRate === 0 && p.speed < 0.05); }, { timeout: 2600, interval: 30, label: 'speed decays after keyboard taps' });

    // 按住 Space：真实 keydown（repeat=false）+ 页面内派发 10 次 repeat=true 的自动重复事件 → 只计 1 个 tap
    const sentHold0 = await sentSummary(phone);
    const holdMark = obs.mark();
    await phone.keyboard.down('Space');
    await phone.evaluate(async () => {
      for (let i = 0; i < 10; i += 1) {
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', key: ' ', repeat: true, bubbles: true, cancelable: true }));
        await new Promise((r) => setTimeout(r, 55));
      }
    });
    const duringHold = await sentSummary(phone);
    assert.equal(duringHold.taps - sentHold0.taps, 1, `按住 Space（含 10 次 repeat 事件）只应产生 1 个 tap: ${duringHold.taps - sentHold0.taps}`);
    const holdTick = lastTickSince(obs, holdMark);
    const holdP = tickPlayer(holdTick, me.id);
    assert.ok(holdP, '按住期间应收到 tick');
    assert.ok(holdP.tapRate <= 1.34, `按住 Space 期间 tapRate 不应累积（仅 1 次点击 → ≤1.33）: ${holdP.tapRate}`);
    assert.ok(holdP.speed <= 0.2, `按住 Space 期间 speed 不应持续加速: ${holdP.speed}`);
    await phone.keyboard.up('Space');
    await sleep(120);
    const sentHold1 = await sentSummary(phone);
    assert.equal(sentHold1.taps - sentHold0.taps, 1, '松开 Space 后不应补发 tap');
    await waitUntil(() => { const t = lastTickSince(obs, holdMark); const p = tickPlayer(t, me.id); return !!(p && p.tapRate === 0 && p.speed < 0.05); }, { timeout: 2600, interval: 30, label: 'speed decays after hold test' });

    // S 提升 shake（不产生 taps）：服务端 shake/speed 上升、手机端能量百分比上升
    const sentS0 = await sentSummary(phone);
    const sMark = obs.mark();
    const energyBefore = parseInt((await phone.locator('#race-energy-num').textContent()).trim(), 10);
    for (let i = 0; i < 6; i += 1) { await phone.keyboard.press('s'); await sleep(50); }
    await sleep(60);
    const energyAfter = parseInt((await phone.locator('#race-energy-num').textContent()).trim(), 10);
    const sRows = ticksSince(obs, sMark).map((t) => tickPlayer(t, me.id)).filter(Boolean);
    assert.ok(sRows.length >= 2, `按 S 后应收到 tick: ${sRows.length}`);
    const sPeakShake = Math.max(...sRows.map((r) => r.shake));
    const sPeakSpeed = Math.max(...sRows.map((r) => r.speed));
    const sentS1 = await sentSummary(phone);
    assert.equal(sentS1.taps - sentS0.taps, 0, 'S（模拟摇动）不应产生 taps');
    assert.ok(sPeakShake > 0.4, `按 S 后服务端 shake 应上升: peak=${sPeakShake}`);
    assert.ok(sPeakSpeed > 0.35, `shake 加成应使服务端 speed 上升: peak=${sPeakSpeed}`);
    assert.ok(energyBefore === 0 && energyAfter > 30, `手机端能量百分比应上升: ${energyBefore} -> ${energyAfter}`);
    // 收尾：大屏 R 回大厅，手机随之回 lobby
    await screen.keyboard.press('r');
    await waitPhase(screen, 'lobby', 2500);
    await waitView(phone, 'lobby', 3000);
    assert.equal(/按住/.test(await interactiveText(phone)), false, '键盘测试结束回大厅后不应出现“按住”文案');
    assert.deepEqual(sink.issues, [], '键盘控制测试不应有 console/page error 或失败请求');
    assert.deepEqual(sink.external, [], '键盘控制测试不应请求任何外链资源');
  } finally {
    await pool.closeAll();
    for (const ctx of [desktop.context, env.context]) { try { await ctx.close(); } catch { /* ignore */ } }
  }
}, { timeoutMs: 45000 });

// ===========================================================================
const summary = await suite.run();
browserClosed = true;
if (browser) { try { await browser.close(); } catch { /* ignore */ } }
await srv.stop();
process.exitCode = summary && summary.failed > 0 ? 1 : 0;
