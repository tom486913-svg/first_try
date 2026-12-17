// tests/e2e.test.mjs — 真实 Chrome（playwright-core + 本机 Chrome）联调验收
// v0.1.2：连点 / 摇一摇二选一（player:mode + player:control events）、混合模式一局、结算频率走势图（移动端 + 大屏）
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

const CONTRACT = 'v0.1.2';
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

// 关闭后台节流，保证多页面并行时控制定时器与被测页面定时器不被降频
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
const OLD_WORDS = ['手动蓄力', '按住加速', '按住', '加成'];
const tapFullRate = 8;
const shakeFullRate = 6;

// ---------------------------------------------------------------------------
// 错误 / 外链采集：console error、pageerror、失败请求、HTTP>=400、非本源请求
// ---------------------------------------------------------------------------
function makeIssueSink(tag) {
  const issues = [];
  const external = [];
  return {
    issues,
    external,
    attach(page, label = tag, { allowOrigins = [BASE] } = {}) {
      page.on('request', (req) => {
        const u = req.url();
        if (/^https?:\/\//i.test(u) && !allowOrigins.some((o) => u.startsWith(o + '/') || u === o)) external.push(`[${label}] ${u}`);
      });
      page.on('pageerror', (err) => issues.push(`[${label}] pageerror: ${err.message}`));
      page.on('console', (msg) => {
        if (msg.type() === 'error') issues.push(`[${label}] console.error: ${msg.text()}`);
      });
      page.on('requestfailed', (req) => {
        const reason = (req.failure() && req.failure().errorText) || 'unknown';
        if (reason.includes('ERR_ABORTED')) return;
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

// 手机端 WS 发送插桩 + 页面内输入泵（真实 PointerEvent / devicemotion / KeyboardEvent 派发到被测页面事件处理）
async function instrumentPhoneContext(context) {
  await context.addInitScript(() => {
    window.__wsSent = []; // player:control 统计
    window.__wsAll = []; // 所有发出的 JSON 消息
    const origSend = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      try {
        if (typeof data === 'string') {
          const m = JSON.parse(data);
          if (m && typeof m === 'object') {
            window.__wsAll.push(m);
            if (m.type === 'player:control') window.__wsSent.push({ t: Math.round(performance.now()), events: Number(m.events) || 0 });
          }
        }
      } catch (err) { /* ignore */ }
      window.__qaLastSocket = this;
      return origSend.apply(this, arguments);
    };
    window.__qaSendRaw = (obj) => window.__qaLastSocket.send(JSON.stringify(obj));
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
          const id = 900 + (this.count % 2);
          const opts = { bubbles: true, cancelable: true, pointerId: id, pointerType: 'touch', isPrimary: false, button: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
          pad.dispatchEvent(new PointerEvent('pointerdown', { ...opts, buttons: 1 }));
          pad.dispatchEvent(new PointerEvent('pointerup', { ...opts, buttons: 0 }));
          this.count += 1;
        }, 1000 / hz);
      },
      stop() { if (this.timer) { clearInterval(this.timer); this.timer = null; } },
    };
    // 合成 devicemotion 摇动泵：峰值 20 m/s² 触发一次，随后回 0 重新武装（每次摇动 1 个有效事件）
    window.__qaMotion = {
      timer: null,
      fire(x) {
        try { window.dispatchEvent(new DeviceMotionEvent('devicemotion', { acceleration: { x, y: 0, z: 0 }, interval: 40 })); } catch (err) { window.__qaMotionError = String(err); }
      },
      start(hz) {
        if (this.timer) return;
        const period = Math.max(130, Math.round(1000 / hz));
        this.timer = setInterval(() => { this.fire(20); setTimeout(() => this.fire(0), 50); }, period);
      },
      stop() { if (this.timer) { clearInterval(this.timer); this.timer = null; } this.fire(0); },
    };
    window.__qaKeyPump = {
      timer: null,
      start(code, key, hz) {
        if (this.timer) return;
        this.timer = setInterval(() => {
          window.dispatchEvent(new KeyboardEvent('keydown', { code, key, bubbles: true, cancelable: true }));
          window.dispatchEvent(new KeyboardEvent('keyup', { code, key, bubbles: true, cancelable: true }));
        }, Math.max(30, Math.round(1000 / hz)));
      },
      stop() { if (this.timer) { clearInterval(this.timer); this.timer = null; } },
    };
  });
}

async function newMobilePage(b, { width = 390, height = 844, init = null, instrument = true } = {}) {
  const context = await b.newContext({ viewport: { width, height }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'zh-CN' });
  if (instrument) await instrumentPhoneContext(context);
  if (init) await context.addInitScript(init);
  const page = await context.newPage();
  return { context, page };
}

async function sentSummary(page) {
  return page.evaluate(() => {
    const list = window.__wsSent || [];
    const all = window.__wsAll || [];
    return {
      packets: list.length,
      events: list.reduce((a, b) => a + b.events, 0),
      packetsWithEvents: list.filter((x) => x.events > 0).length,
      maxPacketEvents: list.reduce((m, x) => Math.max(m, x.events), 0),
      firstT: list.length ? list[0].t : 0,
      lastT: list.length ? list[list.length - 1].t : 0,
      modeSends: all.filter((m) => m.type === 'player:mode').map((m) => m.mode),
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

/** 当前可见文本 + 全部 aria-label/title/placeholder（用于断言旧玩法/旧字段文案不存在） */
async function interactiveText(page) {
  return page.evaluate(() => {
    const attrs = Array.from(document.querySelectorAll('[aria-label], [title], [placeholder]'))
      .map((e) => [e.getAttribute('aria-label') || '', e.getAttribute('title') || '', e.getAttribute('placeholder') || ''].join(' '))
      .join(' ');
    return document.body.innerText + ' ' + attrs;
  });
}
async function assertNoOldWords(page, label) {
  const text = await interactiveText(page);
  for (const w of OLD_WORDS) assert.ok(!text.includes(w), `${label}: 不应出现旧版文案“${w}”`);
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
async function switchMode(host, client, pid, mode) {
  const mark = host.mark();
  client.send({ type: 'player:mode', mode });
  const msg = await host.waitState((s) => byId(s.players, pid)?.mode === mode, { from: mark, label: `mode(${pid}) -> ${mode}` });
  return msg.state;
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
function parseClockText(text) {
  const s = String(text || '').trim();
  const m = s.match(/^(\d+):(\d+)\.(\d+)$/);
  if (m) return Number(m[1]) * 60000 + Number(m[2]) * 1000 + Number(m[3]) * 10;
  return NaN;
}
/** 大屏显示（screen.js: toFixed(1)） */
const fmtScreenRate = (n) => (Number(n) || 0).toFixed(1);
/** 手机显示（play.js: Math.round(x*10)/10 后再 toFixed(1)） */
const fmtPhoneRate = (n) => (Math.round((Number(n) || 0) * 10) / 10).toFixed(1);

/** WS 事件驱动（大屏用例里的模拟玩家）：真实时间累积 events，20Hz 发包 */
function wsEventDriver(client, { rate = 0, intervalMs = 50 } = {}) {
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
      const events = Math.max(0, Math.min(12, due));
      st.acc -= due;
      st.packets += 1;
      client.sendSilent({ type: 'player:control', events });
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

/** 画布像素统计：透明/亮色像素抽样计数，用于证明走势图确实绘制了内容 */
async function canvasPixels(page, selector) {
  return page.evaluate((sel) => {
    const c = document.querySelector(sel);
    if (!c) return null;
    const cs = getComputedStyle(c);
    const r = c.getBoundingClientRect();
    let data;
    try { data = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; } catch (err) { return { error: String(err) }; }
    let opaque = 0; let bright = 0;
    const step = Math.max(1, Math.floor(data.length / 4 / 8000));
    for (let i = 0; i < data.length; i += 4 * step) {
      if (data[i + 3] > 0) opaque += 1;
      if (data[i + 3] > 40 && (data[i] + data[i + 1] + data[i + 2]) > 120) bright += 1;
    }
    return { w: c.width, h: c.height, cssW: Math.round(r.width), cssH: Math.round(r.height), hidden: c.hidden, display: cs.display, visibility: cs.visibility, opacity: cs.opacity, opaque, bright };
  }, selector);
}

async function waitToast(page, includes, timeout = 2500) {
  await page.waitForFunction((txt) => {
    const t = document.getElementById('toast');
    return t && t.classList.contains('is-show') && t.textContent.includes(txt);
  }, includes, { timeout });
}

/** 大屏 results 布局（含走势图/图例/领奖台/成绩单的盒子与相对关系） */
async function screenResultsLayout(page) {
  return page.evaluate(() => {
    const box = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
      return { x: r.x, y: r.y, w: r.width, h: r.height, left: r.left, top: r.top, right: r.right, bottom: r.bottom, hidden: el.hidden, display: cs.display, visibility: cs.visibility };
    };
    return {
      viewport: { w: window.innerWidth, h: window.innerHeight },
      docW: document.documentElement.scrollWidth, docH: document.documentElement.scrollHeight,
      results: box('#results'), resultsHead: box('.results-head'), resultsTitle: box('.results-title'),
      podium: box('#podium'), podium1: box('#podium1'), podium2: box('#podium2'), podium3: box('#podium3'),
      teleCard: box('#telemetryCard'), teleTitle: box('.tele-titles'), chartWrap: box('#rateChartWrap'), chart: box('#rateChart'), legend: box('#rateChartLegend'), legendItems: Array.from(document.querySelectorAll('#rateChartLegend .leg-item')).map((el) => { const r = el.getBoundingClientRect(); return { lane: el.dataset.lane, mode: el.dataset.mode, w: r.width, h: r.height, left: r.left, right: r.right, top: r.top, bottom: r.bottom, text: (el.innerText || '').replace(/\n+/g, ' | ').trim() }; }),
      board: box('#board'), boardHead: box('.board-head'), boardFoot: box('.board-foot'), resetBtn: box('#resultsResetBtn'), autoNext: box('.auto-next'),
    };
  });
}

/** 手机结果页 DOM + 布局 */
async function phoneResultDom(page) {
  return page.evaluate(() => {
    const box = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
      return { x: r.x, y: r.y, w: r.width, h: r.height, left: r.left, top: r.top, right: r.right, bottom: r.bottom, hidden: el.hidden, display: cs.display, visibility: cs.visibility, opacity: cs.opacity };
    };
    const chart = document.getElementById('rate-chart');
    const scrollEl = document.getElementById('result-scroll');
    return {
      view: document.body.dataset.view,
      docW: document.documentElement.scrollWidth, docH: document.documentElement.scrollHeight,
      inW: window.innerWidth, inH: window.innerHeight,
      heroFinished: document.getElementById('result-hero').dataset.finished,
      heroTier: document.getElementById('result-hero').dataset.tier,
      kicker: document.getElementById('result-kicker').textContent.trim(),
      title: document.getElementById('result-title').textContent.trim(),
      rank: document.getElementById('result-rank').textContent.trim(),
      rankEcho: document.getElementById('result-rank-echo').textContent.trim(),
      name: document.getElementById('result-name').textContent.trim(),
      finishTime: document.getElementById('result-finish-time').textContent.trim(),
      finishCardClass: document.getElementById('result-finish-card').className,
      distance: document.getElementById('result-distance').textContent.trim(),
      distTotal: document.getElementById('result-dist-total').textContent.trim(),
      total: document.getElementById('result-total').textContent.trim(),
      sub: document.getElementById('result-sub').textContent.trim(),
      medalHidden: document.getElementById('result-medal').hidden,
      medal: document.getElementById('result-medal').textContent.trim(),
      resultMode: document.getElementById('result-mode').textContent.trim(),
      round: document.getElementById('result-round').textContent.trim(),
      list: Array.from(document.querySelectorAll('#result-list li')).map((li) => ({
        cls: li.className, finished: li.dataset.finished, rank: li.dataset.rank,
        name: li.querySelector('.result-row-name')?.textContent, res: li.querySelector('.result-row-res')?.textContent,
      })),
      rateTitle: document.getElementById('rate-chart-title').textContent.trim(),
      rateMode: document.getElementById('rate-mode').textContent.trim(),
      avg: document.getElementById('rate-avg').textContent.trim(),
      peak: document.getElementById('rate-peak').textContent.trim(),
      pointCount: chart.dataset.pointCount,
      chartMode: chart.dataset.mode,
      chartAria: chart.getAttribute('aria-label'),
      chartBox: box('#rate-chart'), cardBox: box('#rate-card'), nextBox: box('#result-next'), nextNum: document.getElementById('result-next-num').textContent.trim(),
      resultScroll: scrollEl ? { scrollH: scrollEl.scrollHeight, clientH: scrollEl.clientHeight } : null,
    };
  });
}

// ===========================================================================
// 1. 大屏 1920×1080 / 1280×720：加载、二维码、无溢出、无旧文案、lobby 混合模式标签、racing 手速/摇速、阶段切换
// ===========================================================================
suite.test('大屏 1920×1080/1280×720：加载、二维码与 join-info 一致、无溢出、lobby 模式标签（连点/摇一摇）、Enter→倒计时→racing 手速/摇速显示、R/按钮返回大厅、无错误', async () => {
  const b = await getBrowser();
  const sink = makeIssueSink('t1');
  await forceLobby();
  const { context, page: screen } = await newDesktopPage(b, { width: 1920, height: 1080 });
  sink.attach(screen, 'screen');
  const pool = makeWsPool();
  const drivers = [];
  try {
    await screen.goto(`${BASE}/screen`, { waitUntil: 'domcontentloaded' });
    await waitScreenReady(screen);
    const info = JSON.parse((await rawRequest({ port, path: '/api/join-info' })).body);
    const base = await screen.evaluate(() => {
      const im = document.getElementById('qrImg');
      return {
        phase: document.getElementById('stage').dataset.phase,
        closing: document.getElementById('stage').dataset.closing,
        startLabel: document.getElementById('startBtnLabel').textContent.trim(),
        startDisabled: document.getElementById('startBtn').disabled,
        qrSrc: im.src, qrNatural: [im.naturalWidth, im.naturalHeight], qrHidden: im.hidden,
        qrFallbackHidden: document.getElementById('qrFallback').hidden,
        qrBoxHasQr: document.getElementById('qrBox').classList.contains('has-qr'),
        joinUrl: document.getElementById('joinUrl').textContent.trim(),
        rcLabel: document.getElementById('rcLabel').textContent.trim(),
        rcDigits: document.getElementById('rcDigits').textContent.trim(),
        joinInfoText: document.getElementById('joinStatusText').textContent.trim(),
      };
    });
    assert.equal(base.phase, 'lobby');
    assert.equal(base.closing, 'false');
    assert.equal(base.startLabel, '开闸起跑');
    assert.equal(base.startDisabled, true, '无人加入时开始按钮应禁用');
    assert.ok(base.qrSrc.startsWith('data:image/png;base64,'), `二维码应来自 join-info 的 qrDataUrl: ${base.qrSrc.slice(0, 32)}`);
    assert.equal(base.qrSrc, info.qrDataUrl, '页面二维码应与 /api/join-info 完全一致');
    assert.ok(base.qrNatural[0] > 0 && base.qrNatural[1] > 0 && base.qrHidden === false, '二维码图片应已加载且可见');
    assert.equal(base.qrFallbackHidden, true);
    assert.equal(base.qrBoxHasQr, true);
    assert.equal(base.joinUrl, info.joinUrl, '页面展示的加入链接应与 /api/join-info 一致');
    assert.match(base.joinUrl, new RegExp(`^http://[^/]+:${port}/play$`));
    assert.equal(base.rcLabel, '等待开赛');
    assert.equal(base.rcDigits, '00:00.00');
    assert.ok(base.joinInfoText.includes('HTTP'), `HTTP 模式下应提示体感需 HTTPS: ${base.joinInfoText}`);
    assertDesktopFits(await desktopMetrics(screen), 1920, 1080, '1920×1080 lobby(空)');
    await assertNoOldWords(screen, '大屏 lobby');

    // 通过 WS 加入 3 名模拟玩家：连点少年(tap 8次/秒)、摇摇骑士(shake 6次/秒)、夜场黑马(tap 空包)
    const host = await pool.connect(WS);
    host.send({ type: 'screen:hello' });
    await host.waitState(() => true, { label: 'host hello' });
    const names = ['连点少年', '摇摇骑士', '夜场黑马'];
    const bots = [];
    const mark0 = host.mark();
    for (let i = 0; i < names.length; i += 1) {
      const c = await pool.connect(WS);
      const rep = await joinOn(c, names[i], `qa-e2e-t1-000${i + 1}`);
      bots.push({ c, pid: rep.playerId });
    }
    await host.waitState((s) => s.players.length === 3, { from: mark0, label: '3 bots joined' });
    const stShake = await switchMode(host, bots[1].c, bots[1].pid, 'shake');
    assert.deepEqual(stShake.players.map((p) => p.mode), ['tap', 'shake', 'tap']);
    await screen.waitForFunction(() => document.getElementById('joinCount').textContent.trim() === '3', null, { timeout: 4000 });
    await screen.waitForFunction((ns) => {
      const texts = Array.from(document.querySelectorAll('.li-name')).map((e) => e.textContent.trim());
      return ns.every((n) => texts.includes(n));
    }, names, { timeout: 4000 });
    await sleep(350);
    const lobby = await screen.evaluate(() => ({
      startDisabled: document.getElementById('startBtn').disabled,
      hostRound: document.getElementById('hostRound').textContent.trim(),
      joinCount: document.getElementById('joinCount').textContent.trim(),
      laneInfos: document.querySelectorAll('#laneInfos .lane-info').length,
      laneNames: Array.from(document.querySelectorAll('.li-name')).map((e) => e.textContent.trim()),
      startSub: document.getElementById('startBtnSub').textContent.trim(),
      modes: Array.from(document.querySelectorAll('#laneInfos .lane-info')).map((el) => ({
        name: el.querySelector('.li-name')?.textContent.trim(),
        mode: el.querySelector('.li-mode')?.textContent.trim(),
        modeData: el.querySelector('.li-mode')?.dataset.mode,
        modeHidden: el.querySelector('.li-mode')?.hidden,
        freqWord: el.querySelector('.li-freq-word')?.textContent.trim(),
        tag: el.querySelector('.li-tag')?.textContent.trim(),
      })),
    }));
    assert.equal(lobby.startDisabled, false, '有玩家后开始按钮应可用');
    assert.equal(lobby.joinCount, '3');
    assert.match(lobby.hostRound, /01/);
    assert.equal(lobby.laneInfos, 8, '八条赛道信息应渲染');
    assert.deepEqual(lobby.laneNames.slice(0, 3), names);
    assert.ok(lobby.laneNames.slice(3).every((t) => t === '待定'));
    assert.match(lobby.startSub, /3\s*位/, `就位提示应显示 3 位: ${lobby.startSub}`);
    assert.deepEqual(lobby.modes.slice(0, 3).map((m) => m.mode), ['连点', '摇一摇', '连点'], 'lobby 赛道条应显示每位玩家的模式标签');
    assert.deepEqual(lobby.modes.slice(0, 3).map((m) => m.modeData), ['tap', 'shake', 'tap']);
    assert.ok(lobby.modes.slice(0, 3).every((m) => m.modeHidden === false), '有玩家的赛道模式标签应可见');
    assert.deepEqual(lobby.modes.slice(0, 3).map((m) => m.freqWord), ['手速', '摇速', '手速'], '频率口径文案应按模式显示');
    assert.ok(lobby.modes.slice(3).every((m) => m.modeHidden === true && m.name === '待定'), '空位赛道模式标签应隐藏');
    assert.deepEqual(lobby.modes.slice(0, 3).map((m) => m.tag), ['已就位', '已就位', '已就位']);
    assertDesktopFits(await desktopMetrics(screen), 1920, 1080, '1920×1080 lobby(混合模式)');
    await assertNoOldWords(screen, '大屏 lobby(有玩家)');

    // Enter → countdown → racing
    const startMark = host.mark();
    await screen.keyboard.press('Enter');
    await waitPhase(screen, 'countdown', 2000);
    await screen.waitForFunction(() => document.getElementById('rcLabel').textContent.trim() === '倒计时', null, { timeout: 1500 });
    const cd = await screen.evaluate(() => ({
      overlayHidden: document.getElementById('countdownOverlay').hidden,
      digit: document.getElementById('cdDigit').textContent.trim(),
      rcLabel: document.getElementById('rcLabel').textContent.trim(),
      closing: document.getElementById('stage').dataset.closing,
      dockRaceDisplay: getComputedStyle(document.getElementById('dockRace')).display,
      dockLobbyDisplay: getComputedStyle(document.getElementById('dockLobby')).display,
    }));
    assert.equal(cd.overlayHidden, false, 'countdown 阶段应显示倒计时遮罩');
    assert.match(cd.digit, /^[1-3]$/);
    assert.equal(cd.closing, 'false');
    assert.equal(cd.dockRaceDisplay, 'flex');
    assert.equal(cd.dockLobbyDisplay, 'none');
    const raceMsg = await host.waitState((s) => s.phase === 'racing', { from: startMark, timeout: 6000 });
    const round = raceMsg.state.round;
    const raceDeadline0 = raceMsg.state.phaseEndsAt;
    const raceStart = raceDeadline0 - 30000;
    await waitPhase(screen, 'racing', 4000);
    drivers.push(wsEventDriver(bots[0].c, { rate: 8 }).start());
    drivers.push(wsEventDriver(bots[1].c, { rate: 6 }).start());
    drivers.push(wsEventDriver(bots[2].c, { rate: 0 }).start());
    await sleep(1700);
    const tk = host.latestTick();
    assert.ok(tk && tk.phase === 'racing', 'racing 阶段应收到 tick');
    assert.equal(tk.players.length, 3);
    const t0p = tickPlayer(tk, bots[0].pid), t1p = tickPlayer(tk, bots[1].pid), t2p = tickPlayer(tk, bots[2].pid);
    assert.equal(t0p.mode, 'tap'); assert.equal(t1p.mode, 'shake'); assert.equal(t2p.mode, 'tap');
    assert.ok(t0p.rate > 4 && t0p.rate <= 8.05, `tap 8 次/秒 rate 应≈8: ${t0p.rate}`);
    assert.ok(t1p.rate > 3 && t1p.rate <= 6.05, `shake 6 次/秒 rate 应≈6: ${t1p.rate}`);
    assert.equal(t2p.rate, 0, '空包玩家 rate 应为 0');
    await screen.waitForFunction(() => document.getElementById('rcLabel').textContent.trim() === '比赛用时', null, { timeout: 1500 });
    await screen.waitForFunction(() => document.querySelectorAll('#lbCards .lb-card').length === 3, null, { timeout: 3000 });
    await screen.waitForFunction((ns) => {
      const cards = Array.from(document.querySelectorAll('#lbCards .lb-card'));
      return ns.every((n) => cards.some((c) => (c.querySelector('.lbc-name')?.textContent || '').trim() === n));
    }, names, { timeout: 3000 });
    await sleep(250);
    const readRace = () => screen.evaluate(() => ({
      phase: document.getElementById('stage').dataset.phase,
      closing: document.getElementById('stage').dataset.closing,
      rcLabel: document.getElementById('rcLabel').textContent.trim(),
      rcDigits: document.getElementById('rcDigits').textContent.trim(),
      live: document.getElementById('liveChipText').textContent.trim(),
      closingBannerHidden: document.getElementById('closingBanner').hidden,
      cards: Array.from(document.querySelectorAll('#lbCards .lb-card')).map((c) => ({
        name: (c.querySelector('.lbc-name')?.textContent || '').trim(),
        mode: (c.querySelector('.lbc-mode')?.textContent || '').trim(),
        modeData: c.querySelector('.lbc-mode')?.dataset.mode,
        freqWord: (c.querySelector('.lbc-freq-word')?.textContent || '').trim(),
        rate: (c.querySelector('.lbc-tap b')?.textContent || '').trim(),
        state: (c.querySelector('.lbc-state')?.textContent || '').trim(),
        foot: (c.querySelector('.lbc-foot')?.textContent || '').trim(),
      })),
      lanes: Array.from(document.querySelectorAll('#laneInfos .lane-info')).map((el) => ({
        name: (el.querySelector('.li-name')?.textContent || '').trim(),
        mode: (el.querySelector('.li-mode')?.textContent || '').trim(),
        modeData: el.querySelector('.li-mode')?.dataset.mode,
        modeHidden: el.querySelector('.li-mode')?.hidden,
        freqWord: (el.querySelector('.li-freq-word')?.textContent || '').trim(),
        tapHidden: el.querySelector('.li-tap')?.hidden,
        tapText: (el.querySelector('.li-tap')?.innerText || '').replace(/\n+/g, ' ').trim(),
        tag: (el.querySelector('.li-tag')?.textContent || '').trim(),
      })),
    }));
    const race = await readRace();
    assert.equal(race.phase, 'racing');
    assert.equal(race.closing, 'false');
    assert.equal(race.rcLabel, '比赛用时');
    assert.equal(race.live, 'LIVE');
    assert.equal(race.closingBannerHidden, true);
    const cardByName = (name) => race.cards.find((c) => c.name === name) || null;
    const c0 = cardByName('连点少年'), c1 = cardByName('摇摇骑士'), c2 = cardByName('夜场黑马');
    assert.ok(c0 && c1 && c2, `三张榜单卡片应齐全: ${JSON.stringify(race.cards.map((c) => c.name))}`);
    assert.equal(c0.mode, '连点'); assert.equal(c0.modeData, 'tap'); assert.equal(c0.freqWord, '手速');
    assert.ok(parseFloat(c0.rate) > 4, `连点少年卡片应显示手速数值: ${c0.rate}`);
    assert.equal(c1.mode, '摇一摇'); assert.equal(c1.modeData, 'shake'); assert.equal(c1.freqWord, '摇速');
    assert.ok(parseFloat(c1.rate) > 3, `摇摇骑士卡片应显示摇速数值: ${c1.rate}`);
    assert.equal(c2.mode, '连点'); assert.equal(c2.freqWord, '手速');
    assert.equal(parseFloat(c2.rate), 0, `空包玩家卡片手速应为 0: ${c2.rate}`);
    assert.ok(c1.rate !== c0.rate || c1.mode === 'shake');
    assert.deepEqual(race.lanes.slice(0, 3).map((l) => l.mode), ['连点', '摇一摇', '连点']);
    assert.deepEqual(race.lanes.slice(0, 3).map((l) => l.freqWord), ['手速', '摇速', '手速']);
    assert.ok(race.lanes.slice(0, 3).every((l) => l.tapHidden === false && l.tapText.includes('次/秒') && l.tapText.includes(l.freqWord)), 'racing 时赛道条应显示手速/摇速口径的频率数值');
    assert.equal(race.lanes[1].tapText.includes('摇速'), true);
    assert.ok(race.lanes.slice(3).every((l) => l.tapHidden === true && l.tag === '空位'), '空位赛道不显示频率');
    const clock1 = parseClockText(race.rcDigits);
    assert.ok(clock1 > 300, `racing 计时 mm:ss.cc 应已走过: ${race.rcDigits}`);
    assertDesktopFits(await desktopMetrics(screen), 1920, 1080, '1920×1080 racing');
    await assertNoOldWords(screen, '大屏 racing');
    await sleep(260);
    const race2 = await readRace();
    assert.ok(parseClockText(race2.rcDigits) > clock1, `racing 计时应递增: ${race.rcDigits} -> ${race2.rcDigits}`);
    assert.equal(race2.cards.length, 3);

    // 1280×720 racing 适配
    await screen.setViewportSize({ width: 1280, height: 720 });
    await sleep(420);
    assertDesktopFits(await desktopMetrics(screen), 1280, 720, '1280×720 racing');
    const race1280 = await readRace();
    assert.equal(race1280.cards.length, 3);
    assert.equal(race1280.cards.find((c) => c.name === '摇摇骑士').freqWord, '摇速');
    assert.equal(race1280.cards.find((c) => c.name === '连点少年').freqWord, '手速');
    assert.ok(parseClockText(race1280.rcDigits) > clock1, '1280×720 下计时继续递增');
    assert.equal(race1280.lanes[1].freqWord, '摇速');
    await screen.setViewportSize({ width: 1920, height: 1080 });
    await sleep(350);

    // 键盘 R 返回大厅：玩家与模式保留、下一轮 +1、结果层未打开
    const rMark = host.mark();
    await screen.keyboard.press('r');
    await waitPhase(screen, 'lobby', 2000);
    const back = await host.waitState((s) => s.phase === 'lobby', { from: rMark, timeout: 2500, label: 'lobby after R' });
    assert.equal(back.state.round, round);
    assert.deepEqual(back.state.players.map((p) => p.mode), ['tap', 'shake', 'tap'], '返回大厅后 player:mode 选择保留');
    await sleep(250);
    const lobbyBack = await screen.evaluate(() => ({
      startDisabled: document.getElementById('startBtn').disabled,
      hostRound: document.getElementById('hostRound').textContent.trim(),
      resultsOpen: document.getElementById('results').classList.contains('is-open'),
      resultsAria: document.getElementById('results').getAttribute('aria-hidden'),
      laneNames: Array.from(document.querySelectorAll('.li-name')).map((e) => e.textContent.trim()),
      laneModes: Array.from(document.querySelectorAll('#laneInfos .lane-info')).slice(0, 3).map((el) => el.querySelector('.li-mode')?.textContent.trim()),
    }));
    assert.equal(lobbyBack.startDisabled, false);
    assert.match(lobbyBack.hostRound, new RegExp(String(round + 1).padStart(2, '0')), '下一轮提示应为当前轮 +1');
    assert.equal(lobbyBack.resultsOpen, false);
    assert.equal(lobbyBack.resultsAria, 'true');
    assert.deepEqual(lobbyBack.laneNames.slice(0, 3), names);
    assert.deepEqual(lobbyBack.laneModes, ['连点', '摇一摇', '连点']);
    await sleep(1100);
    assert.equal(await screen.evaluate(() => document.getElementById('stage').dataset.phase), 'lobby', 'R 返回大厅后不应自动开赛');

    // 点击开始按钮 → 倒计时；点击“返回大厅”(#resetBtnRace) → 大厅（下一轮再 +1）
    for (const d of drivers) d.stop();
    drivers.length = 0;
    const btnMark = host.mark();
    await screen.click('#startBtn');
    await waitPhase(screen, 'countdown', 2000);
    await host.waitState((s) => s.phase === 'countdown' && s.round === round + 1, { from: btnMark, timeout: 2500, label: 'countdown via startBtn' });
    const resetMark = host.mark();
    await screen.click('#resetBtnRace');
    await waitPhase(screen, 'lobby', 2000);
    const back2 = await host.waitState((s) => s.phase === 'lobby' && s.round === round + 1, { from: resetMark, timeout: 2500, label: 'lobby after resetBtnRace' });
    assert.deepEqual(back2.state.players.map((p) => p.mode), ['tap', 'shake', 'tap']);
    await sleep(250);
    assert.match(await screen.evaluate(() => document.getElementById('hostRound').textContent.trim()), new RegExp(String(round + 2).padStart(2, '0')));
    assertDesktopFits(await desktopMetrics(screen), 1920, 1080, '1920×1080 lobby(结束)');
    assert.deepEqual(sink.issues, [], `大屏用例出现页面错误: ${sink.issues.join(' | ')}`);
    assert.deepEqual(sink.external, [], `大屏用例出现非本源请求: ${sink.external.join(' | ')}`);
  } finally {
    for (const d of drivers) d.stop();
    await pool.closeAll();
    await context.close().catch(() => null);
  }
}, { timeoutMs: 45000 });

// ===========================================================================
// 2. 完整混合模式一局（2 手机 + 大屏）：小明 tap 冲线 / 小红 shake 低频未完赛；模式锁定、手速/摇速、走势图（手机+大屏）、未完赛结果、返回大厅
// ===========================================================================
suite.test('完整混合模式一局（2 手机 + 大屏）：小明 tap（10次/秒）冲线、小红 shake（合成体感低频）未完赛；模式选择与锁定、比赛中 tap/shake UI、closure 收尾窗口、大屏与手机结果走势图/均值峰值、未完赛距离、返回大厅保留模式', async () => {
  const b = await getBrowser();
  const sink = makeIssueSink('t2');
  await forceLobby();
  const { context: scrCtx, page: screen } = await newDesktopPage(b, { width: 1920, height: 1080 });
  sink.attach(screen, 'screen');
  const pool = makeWsPool();
  let phoneA; let phoneB;
  const ctxs = [];
  try {
    await screen.goto(`${BASE}/screen`, { waitUntil: 'domcontentloaded' });
    await waitScreenReady(screen);
    const host = await pool.connect(WS);
    host.send({ type: 'screen:hello' });
    await host.waitState(() => true, { label: 'host hello' });
    await screen.waitForFunction(() => document.getElementById('joinCount').textContent.trim() === '0', null, { timeout: 4000 });

    // 两台手机各自独立 context（localStorage 隔离）
    const pa = await newMobilePage(b, { width: 390, height: 844 });
    phoneA = pa.page; ctxs.push(pa.context);
    sink.attach(phoneA, 'phoneA');
    await phoneA.goto(`${BASE}/play`, { waitUntil: 'domcontentloaded' });
    await waitView(phoneA, 'join', 9000);
    await phoneA.fill('#name-input', '小明');
    await phoneA.click('#btn-join');
    await waitView(phoneA, 'lobby', 6000);
    const pb = await newMobilePage(b, { width: 390, height: 844 });
    phoneB = pb.page; ctxs.push(pb.context);
    sink.attach(phoneB, 'phoneB');
    await phoneB.goto(`${BASE}/play`, { waitUntil: 'domcontentloaded' });
    await waitView(phoneB, 'join', 9000);
    await phoneB.fill('#name-input', '小红');
    await phoneB.click('#btn-join');
    await waitView(phoneB, 'lobby', 6000);
    const joined = await snapshotState(host);
    assert.equal(joined.players.length, 2);
    const pidA = joined.players.find((p) => p.name === '小明').id;
    const pidB = joined.players.find((p) => p.name === '小红').id;
    const aLane = joined.players.find((p) => p.id === pidA).lane;
    const bLane = joined.players.find((p) => p.id === pidB).lane;
    assert.equal(aLane, 0); assert.equal(bLane, 1);
    assert.deepEqual(joined.players.map((p) => p.mode), ['tap', 'tap'], '默认加入均为 tap 模式');

    // ---- 大厅：模式选择 UI（小明点 #mode-tap；小红合成体感并点 #mode-shake）----
    await phoneA.waitForFunction(() => document.getElementById('mode-tap') && document.getElementById('mode-tap').getAttribute('aria-pressed') === 'true', null, { timeout: 3000 });
    const lobbyA = await phoneA.evaluate(() => ({
      view: document.body.dataset.view,
      modeTag: document.getElementById('lobby-mode-tag').textContent.trim(),
      tapPressed: document.getElementById('mode-tap').getAttribute('aria-pressed'),
      shakePressed: document.getElementById('mode-shake').getAttribute('aria-pressed'),
      tapDisabled: document.getElementById('mode-tap').disabled,
      shakeDisabled: document.getElementById('mode-shake').disabled,
      switchCls: document.getElementById('mode-switch').className,
      lockedTag: document.querySelector('.mode-locked')?.textContent.trim(),
      chips: Array.from(document.querySelectorAll('#lobby-player-list li')).map((li) => ({ name: li.querySelector('.player-chip-name')?.textContent, mode: li.querySelector('.player-chip-mode')?.textContent, lane: li.querySelector('.player-chip-lane')?.textContent, me: li.classList.contains('is-me') })),
      oldUi: ['btn-charge', 'lobby-tap-btn', 'lobby-energy-num'].filter((id) => document.getElementById(id)),
    }));
    assert.equal(lobbyA.view, 'lobby');
    assert.equal(lobbyA.modeTag, '连点加速');
    assert.equal(lobbyA.tapPressed, 'true'); assert.equal(lobbyA.shakePressed, 'false');
    assert.equal(lobbyA.tapDisabled, false); assert.equal(lobbyA.shakeDisabled, false, '安全上下文下摇一摇应可选');
    assert.equal(lobbyA.switchCls.includes('is-locked'), false, '大厅内模式切换不应锁定');
    assert.equal(lobbyA.lockedTag, '开赛后锁定');
    assert.deepEqual(lobbyA.oldUi, [], '旧版手动蓄力/点按测试控件应已移除');
    assert.deepEqual(lobbyA.chips.map((c) => c.name), ['小明', '小红']);
    assert.deepEqual(lobbyA.chips.map((c) => c.mode), ['连点', '连点']);
    assert.deepEqual(lobbyA.chips.map((c) => c.lane), ['#1', '#2']);
    assert.equal(lobbyA.chips[0].me, true);
    const tapClickMark = host.mark();
    await phoneA.click('#mode-tap');
    await sleep(250);
    assert.equal(host.states(tapClickMark).length, 0, '点击已选中的 #mode-tap 不应产生多余切换');
    assert.equal((await sentSummary(phoneA)).modeSends.length, 0, '同模式点击不应发送 player:mode');
    await assertNoOldWords(phoneA, '手机大厅(小明)');
    let ma = await mobileMetrics(phoneA);
    assertMobileNoHorizontalOverflow(ma, '390×844 lobby(小明)');
    assert.ok(ma.viewScrollH <= ma.viewClientH + 1, `390×844 lobby 不应纵向溢出: ${ma.viewScrollH}/${ma.viewClientH}`);

    // 小红：合成体感事件使 sense-panel 进入 active，点击 #mode-shake 切换；观察服务端 state.broadcast
    await phoneB.waitForFunction(() => document.getElementById('mode-tap') && document.getElementById('mode-tap').getAttribute('aria-pressed') === 'true', null, { timeout: 3000 });
    await phoneB.evaluate(() => window.__qaMotion.start(2));
    const modeMark = host.mark();
    await phoneB.click('#mode-shake');
    await phoneB.waitForFunction(() => document.getElementById('mode-shake').getAttribute('aria-pressed') === 'true', null, { timeout: 4000 });
    const modeMsg = await host.waitState((s) => byId(s.players, pidB)?.mode === 'shake', { from: modeMark, timeout: 2500, label: 'host state B mode shake' });
    assert.deepEqual(modeMsg.state.players.map((p) => p.mode), ['tap', 'shake'], '切换摇一摇应广播 state（A=tap, B=shake）');
    await phoneB.waitForFunction(() => document.getElementById('sense-panel').dataset.status === 'active', null, { timeout: 4000 });
    await sleep(350);
    const lobbyB = await phoneB.evaluate(() => ({
      view: document.body.dataset.view,
      modeTag: document.getElementById('lobby-mode-tag').textContent.trim(),
      tapPressed: document.getElementById('mode-tap').getAttribute('aria-pressed'),
      shakePressed: document.getElementById('mode-shake').getAttribute('aria-pressed'),
      hint: document.getElementById('mode-hint').textContent.trim(), hintHidden: document.getElementById('mode-hint').hidden,
      senseStatus: document.getElementById('sense-panel').dataset.status,
      senseText: document.getElementById('lobby-sense-status').textContent.trim(),
      senseTip: document.getElementById('lobby-sense-tip').textContent.trim(),
      senseBtnHidden: document.getElementById('lobby-sense-btn').hidden,
      chips: Array.from(document.querySelectorAll('#lobby-player-list li')).map((li) => li.querySelector('.player-chip-mode')?.textContent),
      modeSends: window.__wsAll.filter((m) => m.type === 'player:mode').map((m) => m.mode),
    }));
    assert.equal(lobbyB.modeTag, '摇一摇加速');
    assert.equal(lobbyB.tapPressed, 'false'); assert.equal(lobbyB.shakePressed, 'true');
    assert.equal(lobbyB.hintHidden, false);
    assert.ok(lobbyB.hint.includes('已选择摇一摇'), `摇一摇提示文案: ${lobbyB.hint}`);
    assert.equal(lobbyB.senseStatus, 'active');
    assert.ok(lobbyB.senseText.includes('体感已就绪'));
    assert.ok(lobbyB.senseTip.includes('体感工作正常'));
    assert.equal(lobbyB.senseBtnHidden, true, '体感就绪后不应显示开启按钮');
    assert.deepEqual(lobbyB.chips, ['连点', '摇一摇']);
    assert.deepEqual(lobbyB.modeSends, ['shake'], '点击 #mode-shake 应发出 player:mode shake');
    await assertNoOldWords(phoneB, '手机大厅(小红)');
    const mb = await mobileMetrics(phoneB);
    assertMobileNoHorizontalOverflow(mb, '390×844 lobby(小红)');
    await phoneB.screenshot({ path: shotPath('phone-lobby-mode-390x844.png') });

    // 大屏 lobby：混合模式标签 + 截图
    await screen.waitForFunction((ns) => {
      const texts = Array.from(document.querySelectorAll('.li-name')).map((e) => e.textContent.trim());
      return ns.every((n) => texts.includes(n));
    }, ['小明', '小红'], { timeout: 3000 });
    await screen.waitForFunction(() => document.getElementById('joinCount').textContent.trim() === '2', null, { timeout: 3000 });
    await sleep(350);
    const screenLobby = await screen.evaluate(() => ({
      joinCount: document.getElementById('joinCount').textContent.trim(),
      lanes: Array.from(document.querySelectorAll('#laneInfos .lane-info')).slice(0, 2).map((el) => ({
        name: el.querySelector('.li-name')?.textContent.trim(),
        mode: el.querySelector('.li-mode')?.textContent.trim(),
        modeData: el.querySelector('.li-mode')?.dataset.mode,
        modeHidden: el.querySelector('.li-mode')?.hidden,
        freqWord: el.querySelector('.li-freq-word')?.textContent.trim(),
      })),
      startDisabled: document.getElementById('startBtn').disabled,
      startSub: document.getElementById('startBtnSub').textContent.trim(),
    }));
    assert.equal(screenLobby.joinCount, '2');
    assert.deepEqual(screenLobby.lanes.map((l) => l.name), ['小明', '小红']);
    assert.deepEqual(screenLobby.lanes.map((l) => l.mode), ['连点', '摇一摇'], '大屏大厅应显示混合模式标签');
    assert.deepEqual(screenLobby.lanes.map((l) => l.modeData), ['tap', 'shake']);
    assert.ok(screenLobby.lanes.every((l) => l.modeHidden === false));
    assert.deepEqual(screenLobby.lanes.map((l) => l.freqWord), ['手速', '摇速']);
    assert.equal(screenLobby.startDisabled, false);
    assert.match(screenLobby.startSub, /2\s*位/);
    assertDesktopFits(await desktopMetrics(screen), 1920, 1080, '1920×1080 lobby(混合模式)');
    await assertNoOldWords(screen, '大屏 lobby(混合模式)');
    await screen.screenshot({ path: shotPath('screen-lobby-players-1920x1080.png') });

    // ---- 开始比赛：Enter → countdown → racing ----
    const startMark = host.mark();
    await screen.keyboard.press('Enter');
    await waitPhase(screen, 'countdown', 2000);
    await phoneA.waitForFunction(() => document.body.dataset.view === 'race', null, { timeout: 2500 });
    await phoneB.waitForFunction(() => document.body.dataset.view === 'race', null, { timeout: 2500 });
    const cdA = await phoneA.evaluate(() => ({ overlayHidden: document.getElementById('countdown-overlay').hidden, digit: document.getElementById('countdown-num').textContent.trim(), name: document.getElementById('race-name').textContent.trim(), viewMode: document.getElementById('view-race').dataset.mode, modeTag: document.getElementById('lobby-mode-tag').textContent.trim(), switchCls: document.getElementById('mode-switch').className, tapDisabled: document.getElementById('mode-tap').disabled, shakeDisabled: document.getElementById('mode-shake').disabled }));
    assert.equal(cdA.overlayHidden, false);
    assert.match(cdA.digit, /^[1-3]$/);
    assert.equal(cdA.name, '小明');
    assert.equal(cdA.viewMode, 'tap');
    assert.equal(cdA.modeTag, '连点加速');
    assert.ok(cdA.switchCls.includes('is-locked'), '进入 countdown 后 #mode-switch 应加 is-locked');
    assert.equal(cdA.tapDisabled, true, '进入 countdown 后模式按钮应禁用');
    assert.equal(cdA.shakeDisabled, true, '进入 countdown 后模式按钮应禁用');
    const cdB = await phoneB.evaluate(() => ({ overlayHidden: document.getElementById('countdown-overlay').hidden, name: document.getElementById('race-name').textContent.trim(), viewMode: document.getElementById('view-race').dataset.mode, tapDisabled: document.getElementById('mode-tap').disabled, shakeDisabled: document.getElementById('mode-shake').disabled }));
    assert.equal(cdB.overlayHidden, false);
    assert.equal(cdB.name, '小红');
    assert.equal(cdB.viewMode, 'shake');
    assert.equal(cdB.tapDisabled, true); assert.equal(cdB.shakeDisabled, true);
    const racingMsg = await host.waitState((s) => s.phase === 'racing', { from: startMark, timeout: 6000, label: 'racing state' });
    const round = racingMsg.state.round;
    const raceDeadline0 = racingMsg.state.phaseEndsAt;
    const raceStart = raceDeadline0 - 30000;
    await waitPhase(screen, 'racing', 3000);
    await sleep(150);
    // 开始输入：小明页面内 10Hz 连点泵；小红切 2.5 次/秒 合成体感摇动泵
    await phoneA.evaluate(() => window.__qaTap.start(10, false));
    await phoneB.evaluate(() => { window.__qaMotion.stop(); window.__qaMotion.start(2.5); });
    const raceMark = host.mark();
    await sleep(4200);

    // ---- 比赛中：手机 HUD / 服务端 tick / events 统计 ----
    const aRace = await phoneA.evaluate(() => ({
      view: document.body.dataset.view,
      viewMode: document.getElementById('view-race').dataset.mode,
      raceMode: document.getElementById('race-mode').textContent.trim(),
      tapHidden: document.getElementById('tap-zone').hidden,
      shakeHidden: document.getElementById('shake-zone').hidden,
      tapCardHidden: document.getElementById('tap-card').hidden,
      pulseCardHidden: document.getElementById('pulse-card').hidden,
      tapRate: document.getElementById('race-tap-rate').textContent.trim(),
      tapRateHidden: document.getElementById('race-tap-rate').hidden,
      visibleCanvases: Array.from(document.querySelectorAll('#view-race canvas')).filter((c) => c.getClientRects().length > 0).length,
      oldUi: ['btn-charge', 'lobby-tap-btn'].filter((id) => document.getElementById(id)),
      padLeft: (() => { const r = document.getElementById('tap-left').getBoundingClientRect(); return { w: r.width, h: r.height, top: r.top, bottom: r.bottom, left: r.left, right: r.right }; })(),
      padRight: (() => { const r = document.getElementById('tap-right').getBoundingClientRect(); return { w: r.width, h: r.height, top: r.top, bottom: r.bottom, left: r.left, right: r.right }; })(),
      meta: { dist: document.getElementById('race-distance').textContent.trim(), rank: document.getElementById('race-rank').textContent.trim(), total: document.getElementById('race-total').textContent.trim(), round: document.getElementById('race-round').textContent.trim(), timerCap: document.getElementById('timer-cap').textContent.trim(), timer: document.getElementById('race-timer').textContent.trim(), speed: document.getElementById('race-speed').textContent.trim() },
      raceText: document.getElementById('view-race').innerText,
    }));
    assert.equal(aRace.view, 'race');
    assert.equal(aRace.viewMode, 'tap');
    assert.equal(aRace.raceMode, '连点');
    assert.equal(aRace.tapHidden, false); assert.equal(aRace.shakeHidden, true);
    assert.equal(aRace.tapCardHidden, false); assert.equal(aRace.pulseCardHidden, true);
    assert.equal(aRace.tapRateHidden, false);
    assert.match(aRace.tapRate, /^\d+(\.\d+)?\s*次\/秒$/, `tap 模式应显示实时手速: ${JSON.stringify(aRace.tapRate)}`);
    const aTapShown = parseFloat(aRace.tapRate);
    assert.ok(aTapShown > 5 && aTapShown <= 8.01, `10Hz 连点时手机应显示高手速（fullRate=8 封顶）: ${aTapShown}`);
    assert.equal(aRace.visibleCanvases, 0, '比赛中不应有可见的走势图 canvas');
    assert.deepEqual(aRace.oldUi, []);
    assert.ok(aRace.padLeft.w > 100 && aRace.padLeft.h > 150 && aRace.padLeft.bottom <= 844, `tap 左区应在视口内: ${JSON.stringify(aRace.padLeft)}`);
    assert.ok(aRace.padRight.w > 100 && aRace.padRight.h > 150 && aRace.padRight.bottom <= 844, `tap 右区应在视口内: ${JSON.stringify(aRace.padRight)}`);
    assert.equal(aRace.meta.rank, '1');
    assert.ok(aRace.meta.round.includes(`第 ${round} 轮`), `轮次显示: ${aRace.meta.round}`);
    assert.equal(aRace.meta.total, '/ 共 2 人');
    assert.equal(aRace.meta.timerCap, '剩余时间');
    assert.ok(aRace.raceText.includes('连点加速') && !aRace.raceText.includes('摇一摇'), 'tap 模式比赛页只显示连点操作');
    await assertNoOldWords(phoneA, 'tap racing');
    const sumA = await sentSummary(phoneA);
    assert.ok(sumA.packets >= 50, `tap 手机应持续 20Hz 发送控制包: ${sumA.packets}`);
    assert.ok(sumA.events >= 30, `tap 手机 4 秒应产生 ≥30 个事件: ${sumA.events}`);
    assert.ok(sumA.maxPacketEvents <= 12, '每包 events 不得超过 12');
    const durA = (sumA.lastT - sumA.firstT) / 1000;
    assert.ok(durA > 2.5, `控制包时间跨度应合理: ${durA}`);
    assert.ok(sumA.events / durA > 7 && sumA.events / durA <= 12.5, `实际发出 events 速率应约 10/s: ${(sumA.events / durA).toFixed(2)}`);

    const bRace = await phoneB.evaluate(() => ({
      view: document.body.dataset.view,
      viewMode: document.getElementById('view-race').dataset.mode,
      raceMode: document.getElementById('race-mode').textContent.trim(),
      tapHidden: document.getElementById('tap-zone').hidden,
      shakeHidden: document.getElementById('shake-zone').hidden,
      tapCardHidden: document.getElementById('tap-card').hidden,
      pulseCardHidden: document.getElementById('pulse-card').hidden,
      tapRate: document.getElementById('race-tap-rate').textContent.trim(),
      tapRateHidden: document.getElementById('race-tap-rate').hidden,
      visibleCanvases: Array.from(document.querySelectorAll('#view-race canvas')).filter((c) => c.getClientRects().length > 0).length,
      energyNum: document.getElementById('race-energy-num').textContent.trim(),
      shakeSub: document.getElementById('shake-sub').textContent.trim(),
      raceSenseBtnHidden: document.getElementById('race-sense-btn').hidden,
      shakeRect: (() => { const el = document.getElementById('shake-zone'); const r = el.getBoundingClientRect(); return { w: r.width, h: r.height, top: r.top, bottom: r.bottom }; })(),
      senseStatus: document.getElementById('sense-panel').dataset.status,
      motionError: window.__qaMotionError || null,
      raceText: document.getElementById('view-race').innerText,
      meta: { dist: document.getElementById('race-distance').textContent.trim(), rank: document.getElementById('race-rank').textContent.trim(), total: document.getElementById('race-total').textContent.trim(), timerCap: document.getElementById('timer-cap').textContent.trim() },
    }));
    assert.equal(bRace.view, 'race');
    assert.equal(bRace.viewMode, 'shake');
    assert.equal(bRace.raceMode, '摇一摇');
    assert.equal(bRace.tapHidden, true, 'shake 模式应隐藏连点区');
    assert.equal(bRace.shakeHidden, false, 'shake 模式应显示摇一摇区');
    assert.equal(bRace.tapCardHidden, true, 'shake 模式应隐藏手速卡');
    assert.equal(bRace.pulseCardHidden, false, 'shake 模式应显示摇一摇体感卡');
    assert.equal(bRace.tapRateHidden, true, 'shake 模式应隐藏 #race-tap-rate');
    assert.equal(bRace.tapRate, '', 'shake 模式 #race-tap-rate 不应有数字文本');
    assert.equal(bRace.visibleCanvases, 0, 'shake 模式比赛中不应有可见走势图');
    assert.equal(/\d+(\.\d+)?\s*次\/秒/.test(bRace.raceText), false, `shake 模式比赛视图不应出现频率数字: ${bRace.raceText.replace(/\n+/g, ' | ')}`);
    assert.equal(bRace.raceText.includes('手速'), false, 'shake 模式不应出现“手速”字样');
    assert.equal(bRace.raceText.includes('摇速'), false, 'shake 模式比赛中不应出现“摇速”频率字样');
    assert.equal(bRace.raceText.includes('当前手速'), false);
    assert.equal(bRace.raceText.includes('次/秒'), false);
    assert.equal(bRace.energyNum, '', 'shake 模式不显示频率/能量数字');
    assert.ok(bRace.shakeSub.includes('体感已开启'), `摇一摇区应显示体感已开启: ${bRace.shakeSub}`);
    assert.equal(bRace.raceSenseBtnHidden, true, '体感 active 时不显示开启按钮');
    assert.equal(bRace.senseStatus, 'active');
    assert.equal(bRace.motionError, null, '合成 devicemotion 不应报错');
    assert.ok(bRace.shakeRect.w > 200 && bRace.shakeRect.h > 250 && bRace.shakeRect.bottom <= 844, `shake 区应在视口内: ${JSON.stringify(bRace.shakeRect)}`);
    assert.equal(bRace.meta.rank, '2');
    assert.ok(bRace.raceText.includes('握紧手机'), 'shake 模式应显示摇动引导');
    await assertNoOldWords(phoneB, 'shake racing');
    const sumB = await sentSummary(phoneB);
    assert.ok(sumB.packets >= 50, `shake 手机应持续 20Hz 发送控制包: ${sumB.packets}`);
    assert.ok(sumB.events >= 5, `shake 手机 4 秒合成体感应产生 ≥5 个事件: ${sumB.events}`);
    assert.ok(sumB.maxPacketEvents <= 12);
    const durB = (sumB.lastT - sumB.firstT) / 1000;
    assert.ok(durB > 2.5, `shake 控制包时间跨度应合理: ${durB}`);
    assert.ok(sumB.events / durB >= 1.2 && sumB.events / durB <= 4.0, `合成体感 events 速率应约 2.5/s: ${(sumB.events / durB).toFixed(2)}`);
    assert.ok(sumB.events < sumA.events, 'shake 低频事件数应远小于 tap 高频');

    const midTick = await waitUntil(async () => {
      const t = host.latestTick();
      if (!t || t.phase !== 'racing' || t.closing) return null;
      const ta = tickPlayer(t, pidA); const tb = tickPlayer(t, pidB);
      if (!ta || !tb) return null;
      if (ta.rate > 6 && tb.rate > 0.3 && ta.distance > 20 && tb.distance > 3) return t;
      return null;
    }, { timeout: 3000, interval: 40, label: 'racing tick with tap/shake rates' });
    const ta = tickPlayer(midTick, pidA); const tb = tickPlayer(midTick, pidB);
    assert.equal(ta.mode, 'tap'); assert.equal(tb.mode, 'shake');
    assert.ok(ta.rate > 6.2 && ta.rate <= 8.05, `tap 玩家服务端 rate 应≈8: ${ta.rate}`);
    assert.ok(tb.rate > 0.3 && tb.rate <= 6.05, `shake 玩家服务端 rate 应 0.3..6: ${tb.rate}`);
    assert.ok(ta.speed > 0.8, `tap 玩家 4s 后应接近满速: ${ta.speed}`);
    assert.ok(tb.speed > 0.03 && tb.speed < 0.8, `shake 玩家低速前进: ${tb.speed}`);
    assert.ok(ta.finished === false && tb.finished === false);
    assert.equal(ta.finishTimeMs, null); assert.equal(tb.finishTimeMs, null);
    assert.ok(ta.distance > 25, `tap 玩家 4s 应跑 >25m: ${ta.distance}`);
    assert.ok(tb.distance > 4 && tb.distance < 40, `shake 玩家 4s 距离应约 5~20m: ${tb.distance}`);
    assert.equal(tickPlayer(midTick, pidA).rank, 1);
    assert.equal(tickPlayer(midTick, pidB).rank, 2);
    assert.ok(ta.distance - tb.distance > 14, `tap 应明显领先: A=${ta.distance} B=${tb.distance}`);

    // ---- 比赛中截图：小明 tap racing / 小红 shake racing（无频率数字）----
    const maR = await mobileMetrics(phoneA);
    assertMobileNoHorizontalOverflow(maR, '390×844 tap racing');
    const mbR = await mobileMetrics(phoneB);
    assertMobileNoHorizontalOverflow(mbR, '390×844 shake racing');
    await phoneA.screenshot({ path: shotPath('phone-racing-tap-390x844.png') });
    await phoneB.screenshot({ path: shotPath('phone-racing-shake-390x844.png') });
    // 大屏 racing 1920 与 1280
    await screen.waitForFunction(() => {
      const cards = Array.from(document.querySelectorAll('#lbCards .lb-card'));
      return cards.length === 2 && cards.some((c) => (c.querySelector('.lbc-name')?.textContent || '').trim() === '小明' && (c.querySelector('.lbc-freq-word')?.textContent || '').trim() === '手速')
        && cards.some((c) => (c.querySelector('.lbc-name')?.textContent || '').trim() === '小红' && (c.querySelector('.lbc-freq-word')?.textContent || '').trim() === '摇速');
    }, null, { timeout: 3000 });
    const screenRace = await screen.evaluate(() => ({
      phase: document.getElementById('stage').dataset.phase,
      rcLabel: document.getElementById('rcLabel').textContent.trim(),
      live: document.getElementById('liveChipText').textContent.trim(),
      closingBannerHidden: document.getElementById('closingBanner').hidden,
      cards: Array.from(document.querySelectorAll('#lbCards .lb-card')).map((c) => ({ name: (c.querySelector('.lbc-name')?.textContent || '').trim(), mode: (c.querySelector('.lbc-mode')?.textContent || '').trim(), modeData: c.querySelector('.lbc-mode')?.dataset.mode, freqWord: (c.querySelector('.lbc-freq-word')?.textContent || '').trim(), rateText: (c.querySelector('.lbc-tap')?.innerText || '').replace(/\n+/g, ' ').trim() })),
      lanes: Array.from(document.querySelectorAll('#laneInfos .lane-info')).slice(0, 2).map((el) => ({ name: (el.querySelector('.li-name')?.textContent || '').trim(), mode: (el.querySelector('.li-mode')?.textContent || '').trim(), freqWord: (el.querySelector('.li-freq-word')?.textContent || '').trim(), tapText: (el.querySelector('.li-tap')?.innerText || '').replace(/\n+/g, ' ').trim(), tapHidden: el.querySelector('.li-tap')?.hidden })),
    }));
    assert.equal(screenRace.phase, 'racing');
    assert.equal(screenRace.rcLabel, '比赛用时');
    assert.equal(screenRace.live, 'LIVE');
    assert.equal(screenRace.closingBannerHidden, true);
    assert.deepEqual(screenRace.cards.map((c) => c.name).sort(), ['小红', '小明'].sort());
    const sCardA = screenRace.cards.find((c) => c.name === '小明'), sCardB = screenRace.cards.find((c) => c.name === '小红');
    assert.equal(sCardA.mode, '连点'); assert.equal(sCardA.freqWord, '手速'); assert.ok(/手速\s*\d+(\.\d+)?\s*次\/秒/.test(sCardA.rateText), `大屏小明卡片手速: ${sCardA.rateText}`);
    assert.equal(sCardB.mode, '摇一摇'); assert.equal(sCardB.freqWord, '摇速'); assert.ok(/摇速\s*\d+(\.\d+)?\s*次\/秒/.test(sCardB.rateText), `大屏小红卡片摇速: ${sCardB.rateText}`);
    assert.deepEqual(screenRace.lanes.map((l) => l.mode), ['连点', '摇一摇']);
    assert.deepEqual(screenRace.lanes.map((l) => l.freqWord), ['手速', '摇速']);
    assert.ok(screenRace.lanes[0].tapText.includes('手速') && screenRace.lanes[1].tapText.includes('摇速'));
    assert.ok(screenRace.lanes.every((l) => l.tapHidden === false));
    await assertNoOldWords(screen, '大屏 racing(混合模式)');
    assertDesktopFits(await desktopMetrics(screen), 1920, 1080, '1920×1080 racing(混合模式)');
    await screen.screenshot({ path: shotPath('screen-racing-1920x1080.png') });
    await screen.setViewportSize({ width: 1280, height: 720 });
    await sleep(450);
    assertDesktopFits(await desktopMetrics(screen), 1280, 720, '1280×720 racing(混合模式)');
    const race1280 = await screen.evaluate(() => ({
      cards: Array.from(document.querySelectorAll('#lbCards .lb-card')).map((c) => ({ name: (c.querySelector('.lbc-name')?.textContent || '').trim(), mode: (c.querySelector('.lbc-mode')?.textContent || '').trim(), freqWord: (c.querySelector('.lbc-freq-word')?.textContent || '').trim(), rateText: (c.querySelector('.lbc-tap')?.innerText || '').replace(/\n+/g, ' ').trim() })),
      laneModes: Array.from(document.querySelectorAll('#laneInfos .lane-info')).slice(0, 2).map((el) => el.querySelector('.li-mode')?.textContent.trim()),
    }));
    assert.equal(race1280.cards.length, 2);
    assert.equal(race1280.cards.find((c) => c.name === '小红').freqWord, '摇速');
    assert.equal(race1280.cards.find((c) => c.name === '小明').freqWord, '手速');
    assert.deepEqual(race1280.laneModes, ['连点', '摇一摇']);
    await screen.screenshot({ path: shotPath('screen-racing-1280x720.png') });
    await screen.setViewportSize({ width: 1920, height: 1080 });
    await sleep(350);

    // 手机 360×640 racing：无横向溢出、关键区域在视口内（小红 shake 截图；小明 tap 检查点击区）
    await phoneB.setViewportSize({ width: 360, height: 640 });
    await sleep(350);
    const mb360 = await mobileMetrics(phoneB);
    assertMobileNoHorizontalOverflow(mb360, '360×640 shake racing');
    const b360 = await phoneB.evaluate(() => ({
      view: document.body.dataset.view, viewMode: document.getElementById('view-race').dataset.mode,
      shake: (() => { const el = document.getElementById('shake-zone'); const r = el.getBoundingClientRect(); return { hidden: el.hidden, w: r.width, h: r.height, top: r.top, bottom: r.bottom }; })(),
      tapRateHidden: document.getElementById('race-tap-rate').hidden,
      hasRateNumber: /\d+(\.\d+)?\s*次\/秒/.test(document.getElementById('view-race').innerText),
      pulse: (() => { const r = document.getElementById('pulse-card').getBoundingClientRect(); return { w: r.width, h: r.height, bottom: r.bottom }; })(),
    }));
    assert.equal(b360.viewMode, 'shake');
    assert.equal(b360.shake.hidden, false);
    assert.ok(b360.shake.w > 150 && b360.shake.h > 200 && b360.shake.bottom <= 640, `360×640 shake 区应在视口内: ${JSON.stringify(b360.shake)}`);
    assert.equal(b360.tapRateHidden, true);
    assert.equal(b360.hasRateNumber, false);
    await phoneB.screenshot({ path: shotPath('phone-racing-shake-360x640.png') });
    await phoneB.setViewportSize({ width: 390, height: 844 });
    await sleep(250);
    await phoneA.setViewportSize({ width: 360, height: 640 });
    await sleep(350);
    const ma360 = await mobileMetrics(phoneA);
    assertMobileNoHorizontalOverflow(ma360, '360×640 tap racing');
    const a360 = await phoneA.evaluate(() => ({
      viewMode: document.getElementById('view-race').dataset.mode,
      pads: ['tap-left', 'tap-right'].map((id) => { const r = document.getElementById(id).getBoundingClientRect(); return { w: r.width, h: r.height, top: r.top, bottom: r.bottom, left: r.left, right: r.right }; }),
      tapRateHidden: document.getElementById('race-tap-rate').hidden,
    }));
    assert.equal(a360.viewMode, 'tap');
    assert.equal(a360.tapRateHidden, false);
    for (const p of a360.pads) assert.ok(p.w > 100 && p.h > 140 && p.left >= -1 && p.right <= 361 && p.bottom <= 640, `360×640 tap 点击区应在视口内: ${JSON.stringify(p)}`);
    await phoneA.setViewportSize({ width: 390, height: 844 });
    await sleep(250);

    // ---- 模式锁定：UI 不可切 + 直接发 player:mode 收到 MODE_LOCKED ----
    const lockUi = await phoneA.evaluate(() => ({ locked: document.getElementById('mode-switch').classList.contains('is-locked'), tapDisabled: document.getElementById('mode-tap').disabled, shakeDisabled: document.getElementById('mode-shake').disabled }));
    assert.equal(lockUi.locked, true); assert.equal(lockUi.tapDisabled, true); assert.equal(lockUi.shakeDisabled, true);
    const modeSendsBefore = (await sentSummary(phoneA)).modeSends.length;
    await phoneA.evaluate(() => { document.getElementById('mode-tap').click(); document.getElementById('mode-shake').click(); });
    await sleep(220);
    assert.equal((await sentSummary(phoneA)).modeSends.length, modeSendsBefore, 'racing 中模式按钮禁用，点击不应发送 player:mode');
    await phoneA.evaluate(() => window.__qaSendRaw({ type: 'player:mode', mode: 'shake' }));
    await waitToast(phoneA, '不能切换加速方式', 2200);
    await phoneB.evaluate(() => window.__qaSendRaw({ type: 'player:mode', mode: 'tap' }));
    await waitToast(phoneB, '不能切换加速方式', 2200);
    const lockState = await snapshotState(host);
    assert.equal(lockState.phase, 'racing');
    assert.equal(byId(lockState.players, pidA).mode, 'tap', 'MODE_LOCKED 后小明仍为 tap');
    assert.equal(byId(lockState.players, pidB).mode, 'shake', 'MODE_LOCKED 后小红仍为 shake');
    const aLockUi = await phoneA.evaluate(() => ({ viewMode: document.getElementById('view-race').dataset.mode, raceMode: document.getElementById('race-mode').textContent.trim() }));
    assert.equal(aLockUi.viewMode, 'tap'); assert.equal(aLockUi.raceMode, '连点');
    const bLockUi = await phoneB.evaluate(() => ({ viewMode: document.getElementById('view-race').dataset.mode, raceMode: document.getElementById('race-mode').textContent.trim(), tapRateHidden: document.getElementById('race-tap-rate').hidden }));
    assert.equal(bLockUi.viewMode, 'shake'); assert.equal(bLockUi.raceMode, '摇一摇'); assert.equal(bLockUi.tapRateHidden, true);

    // ---- 首名（小明）冲线 → closing 收尾窗口 ----
    const closingMsg = await host.waitState((s) => s.phase === 'racing' && s.closing === true, { from: startMark, timeout: 28000, label: 'closing state after Xiaoming finishes' });
    const closingIdx = host.messages.indexOf(closingMsg);
    const cs = closingMsg.state;
    const cA = byId(cs.players, pidA), cB = byId(cs.players, pidB);
    assert.equal(cs.closing, true); assert.equal(cs.phase, 'racing');
    assert.equal(cA.finished, true, '小明应已冲线');
    assert.equal(Number.isInteger(cA.finishTimeMs), true, `finishTimeMs 应为整数: ${cA.finishTimeMs}`);
    const tA = cA.finishTimeMs;
    assert.ok(tA >= 22000 && tA <= 27000, `小明（tap 10次/秒）应在约 24s 冲线: ${tA}ms`);
    assert.equal(cA.mode, 'tap'); assert.equal(cA.rank, 1); assert.equal(cA.distance, 200); assert.equal(cA.rate, 0);
    assert.equal(cB.finished, false, '小红应仍未冲线'); assert.equal(cB.finishTimeMs, null);
    assert.equal(cB.mode, 'shake'); assert.equal(cB.rank, 2);
    assert.ok(cB.distance > 20 && cB.distance < 195, `小红冲线时应明显落后且未完成: ${cB.distance}`);
    assert.ok(cB.rate > 0 && cB.rate <= 6.05, `收尾窗口内小红仍在摇: rate=${cB.rate}`);
    assert.equal(Number.isInteger(cs.phaseEndsAt), true, `closing phaseEndsAt 应为整数毫秒: ${cs.phaseEndsAt}`);
    const expectedEnd = Math.min(raceDeadline0, raceStart + tA + 5000);
    const windowEndMs = expectedEnd - raceStart;
    assert.ok(Math.abs(cs.phaseEndsAt - expectedEnd) <= 1, `closing phaseEndsAt 应≈min(30s, 开赛+首名+5s): ${cs.phaseEndsAt} vs ${expectedEnd}`);
    assert.ok(cs.phaseEndsAt <= raceDeadline0, 'closing 截止不得超过 30s 总时限');
    assert.ok(closingMsg.serverTime - raceStart >= tA - 5 && closingMsg.serverTime - raceStart <= tA + 250, 'closing state 广播时刻应≈首名冲线时刻');
    for (const p of cs.players) { assert.deepEqual(p.rateHistory, [], 'racing/closing 阶段 rateHistory 应为空'); assert.equal(p.avgRate, 0); assert.equal(p.peakRate, 0); }
    await phoneA.evaluate(() => window.__qaTap.stop());
    await phoneA.waitForFunction(() => document.getElementById('finish-overlay').hidden === false, null, { timeout: 2500 });
    await phoneA.waitForFunction((txt) => document.getElementById('finish-time').textContent.trim() === txt, fmtTime(tA), { timeout: 2500 });
    await phoneA.waitForFunction(() => { const t = document.getElementById('timer-cap').textContent.trim(); return t === '收尾冲刺' || t === '已冲线'; }, null, { timeout: 2000 });
    const finishA = await phoneA.evaluate(() => ({
      overlayHidden: document.getElementById('finish-overlay').hidden,
      finishTime: document.getElementById('finish-time').textContent.trim(),
      finishRank: document.getElementById('finish-rank').textContent.trim(),
      finishSub: document.getElementById('finish-sub').textContent.trim(),
      timerCap: document.getElementById('timer-cap').textContent.trim(),
      raceTimer: document.getElementById('race-timer').textContent.trim(),
      leftLocked: document.getElementById('tap-left').classList.contains('is-locked'),
      rightLocked: document.getElementById('tap-right').classList.contains('is-locked'),
      viewMode: document.getElementById('view-race').dataset.mode,
    }));
    assert.equal(finishA.overlayHidden, false, '小明冲线后应显示冲线遮罩');
    assert.equal(finishA.finishTime, fmtTime(tA), '手机冲线时间应等于服务端 finishTimeMs');
    assert.equal(finishA.finishRank, '1');
    assert.match(finishA.finishSub, /收尾|等待/);
    assert.ok(/收尾冲刺|已冲线/.test(finishA.timerCap), `冲线遮罩/计时区文案: ${finishA.timerCap}`);
    assert.equal(finishA.leftLocked, true, '冲线后点击区应锁定');
    assert.equal(finishA.rightLocked, true);
    assert.equal(finishA.viewMode, 'tap');
    await phoneA.screenshot({ path: qaShotPath('phone-finish-overlay-tap-390x844.png') });

    await phoneB.waitForFunction(() => document.getElementById('timer-cap').textContent.trim() === '收尾冲刺', null, { timeout: 3000 });
    const closeB = await phoneB.evaluate(() => ({
      timerCap: document.getElementById('timer-cap').textContent.trim(),
      timer: document.getElementById('race-timer').textContent.trim(),
      closingBannerHidden: document.getElementById('closing-banner').hidden,
      closingLeft: document.getElementById('closing-left').textContent.trim(),
      footHint: document.getElementById('race-foot-hint').textContent.trim(),
      finishOverlayHidden: document.getElementById('finish-overlay').hidden,
      tapRateHidden: document.getElementById('race-tap-rate').hidden,
      viewMode: document.getElementById('view-race').dataset.mode,
      shakeLocked: document.getElementById('shake-zone').classList.contains('is-locked'),
      hasRateNumber: /\d+(\.\d+)?\s*次\/秒/.test(document.getElementById('view-race').innerText),
    }));
    assert.equal(closeB.timerCap, '收尾冲刺');
    assert.equal(closeB.closingBannerHidden, false, '收尾期间手机应显示收尾横幅');
    const closeLeftNum = parseFloat(closeB.closingLeft);
    assert.ok(Number.isFinite(closeLeftNum) && closeLeftNum >= 0 && closeLeftNum <= 5.2, `收尾剩余秒数应 0..5: ${closeB.closingLeft}`);
    assert.match(closeB.footHint, /最后机会/, `收尾阶段底部提示: ${closeB.footHint}`);
    assert.ok(closeB.footHint.includes('摇动'), `shake 模式收尾提示应使用摇动口径: ${closeB.footHint}`);
    assert.equal(closeB.finishOverlayHidden, true, '小红未冲线不显示冲线遮罩');
    assert.equal(closeB.tapRateHidden, true); assert.equal(closeB.hasRateNumber, false, '收尾期间 shake 模式仍不显示频率数字');
    assert.equal(closeB.viewMode, 'shake'); assert.equal(closeB.shakeLocked, false);
    const closeSum1 = await sentSummary(phoneB);
    await sleep(900);
    const closeSum2 = await sentSummary(phoneB);
    assert.ok(closeSum2.events > closeSum1.events, `收尾窗口期间小红应继续摇动产生 events: ${closeSum1.events} -> ${closeSum2.events}`);
    await phoneB.screenshot({ path: qaShotPath('phone-closing-shake-390x844.png') });

    // 大屏收尾：CLOSING / 收尾横幅 / 手速=0 / 摇速仍计数
    await screen.waitForFunction(() => document.getElementById('stage').dataset.closing === 'true', null, { timeout: 3000 });
    await screen.waitForFunction(() => document.getElementById('rcLabel').textContent.trim() === '收尾冲刺', null, { timeout: 2000 });
    await sleep(400);
    const screenClosing = await screen.evaluate(() => ({
      phase: document.getElementById('stage').dataset.phase,
      closing: document.getElementById('stage').dataset.closing,
      rcLabel: document.getElementById('rcLabel').textContent.trim(),
      live: document.getElementById('liveChipText').textContent.trim(),
      closingBannerHidden: document.getElementById('closingBanner').hidden,
      closingBannerSec: document.getElementById('closingBannerSec').textContent.trim(),
      closingSec: document.getElementById('closingSec').textContent.trim(),
      closingFirst: document.getElementById('closingFirst').textContent.trim(),
      cards: Array.from(document.querySelectorAll('#lbCards .lb-card')).map((c) => ({
        name: (c.querySelector('.lbc-name')?.textContent || '').trim(),
        mode: (c.querySelector('.lbc-mode')?.textContent || '').trim(), modeData: c.querySelector('.lbc-mode')?.dataset.mode,
        freqWord: (c.querySelector('.lbc-freq-word')?.textContent || '').trim(),
        rateText: (c.querySelector('.lbc-tap')?.innerText || '').replace(/\n+/g, ' ').trim(),
        state: (c.querySelector('.lbc-state')?.textContent || '').trim(),
        stateKind: c.querySelector('.lbc-state')?.dataset.state,
        foot: (c.querySelector('.lbc-foot')?.textContent || '').trim(),
      })),
      lanes: Array.from(document.querySelectorAll('#laneInfos .lane-info')).slice(0, 2).map((el) => ({
        name: (el.querySelector('.li-name')?.textContent || '').trim(),
        mode: (el.querySelector('.li-mode')?.textContent || '').trim(),
        tag: (el.querySelector('.li-tag')?.textContent || '').trim(),
        result: (el.querySelector('.li-result')?.textContent || '').trim(),
        resultHidden: el.querySelector('.li-result')?.hidden,
        tapHidden: el.querySelector('.li-tap')?.hidden,
        tapText: (el.querySelector('.li-tap')?.innerText || '').replace(/\n+/g, ' ').trim(),
      })),
    }));
    assert.equal(screenClosing.phase, 'racing');
    assert.equal(screenClosing.closing, 'true');
    assert.equal(screenClosing.rcLabel, '收尾冲刺');
    assert.equal(screenClosing.live, 'CLOSING');
    assert.equal(screenClosing.closingBannerHidden, false, '大屏收尾横幅应显示');
    const bannerSec = parseFloat(screenClosing.closingBannerSec);
    assert.ok(Number.isFinite(bannerSec) && bannerSec >= 0 && bannerSec <= 5.05, `大屏收尾倒计时应 0..5: ${screenClosing.closingBannerSec}`);
    assert.ok(screenClosing.closingFirst.includes('小明') && screenClosing.closingFirst.includes('首名'), `收尾横幅应显示首名: ${screenClosing.closingFirst}`);
    assert.match(screenClosing.closingFirst, /冲线 \d\d:\d\d\.\d\d/, `收尾横幅应显示首名冲线时间: ${screenClosing.closingFirst}`);
    assert.ok(screenClosing.closingFirst.includes(fmtTime(tA)), '收尾横幅冲线时间应与服务端一致');
    const scA = screenClosing.cards.find((c) => c.name === '小明'), scB = screenClosing.cards.find((c) => c.name === '小红');
    assert.equal(scA.mode, '连点'); assert.equal(scA.freqWord, '手速');
    assert.equal(scA.state, '获胜');
    assert.equal(scA.foot, '冲线 ' + fmtTime(tA));
    assert.ok(/手速\s*0\.0\s*次\/秒/.test(scA.rateText), `已冲线小明手速应归 0: ${scA.rateText}`);
    assert.equal(scB.mode, '摇一摇'); assert.equal(scB.freqWord, '摇速');
    assert.equal(scB.state, '收尾冲刺');
    assert.match(scB.foot, /^距终点 \d+(\.\d+)? m$/, `收尾期小红卡片显示距终点: ${scB.foot}`);
    assert.ok(/摇速\s*\d+(\.\d+)?\s*次\/秒/.test(scB.rateText), `收尾期小红摇速仍计数: ${scB.rateText}`);
    assert.deepEqual(screenClosing.lanes.map((l) => l.mode), ['连点', '摇一摇']);
    assert.equal(screenClosing.lanes[0].tag, '获胜');
    assert.equal(screenClosing.lanes[0].result, '冲线 ' + fmtTime(tA));
    assert.equal(screenClosing.lanes[0].resultHidden, false);
    assert.equal(screenClosing.lanes[1].tag, '收尾冲刺');
    assert.equal(screenClosing.lanes[1].tapHidden, false);
    assert.ok(screenClosing.lanes[1].tapText.includes('摇速'));
    await assertNoOldWords(screen, '大屏 closing');
    assertDesktopFits(await desktopMetrics(screen), 1920, 1080, '1920×1080 closing');
    await screen.screenshot({ path: shotPath('screen-closing-1920x1080.png') });

    // ---- 收尾窗口到期 → finished：小明完成、小红未完赛（按距离）----
    const finishedMsg = await host.waitState((s) => s.phase === 'finished', { from: startMark, timeout: 10000, label: 'finished at closing window end' });
    const finishedIdx = host.messages.indexOf(finishedMsg);
    await phoneA.evaluate(() => window.__qaTap.stop());
    await phoneB.evaluate(() => window.__qaMotion.stop());
    assert.ok(finishedMsg.serverTime >= expectedEnd - 2 && finishedMsg.serverTime <= expectedEnd + 300, `比赛应在收尾窗口到期时结束: serverTime=${finishedMsg.serverTime}, expectedEnd=${expectedEnd}（差 ${Math.round(finishedMsg.serverTime - expectedEnd)}ms）`);
    const fs = finishedMsg.state;
    assert.equal(fs.phase, 'finished'); assert.equal(fs.round, round); assert.equal(fs.closing, false); assert.equal(fs.elapsedMs, 0);
    assert.ok(fs.phaseEndsAt - finishedMsg.serverTime >= 9800 && fs.phaseEndsAt - finishedMsg.serverTime <= 10010, `finished 结果展示期应≈10s: ${fs.phaseEndsAt - finishedMsg.serverTime}ms`);
    assert.equal(fs.players.length, 2);
    assert.deepEqual(fs.players.map((p) => p.id), [pidA, pidB], 'finished state 玩家按 lane 升序');
    for (const p of fs.players) { assert.equal(p.rate, 0, 'finished state 中所有玩家 rate 必须为 0'); assert.equal(p.speed, 0); assert.equal(p.connected, true); }
    const fA = byId(fs.players, pidA), fB = byId(fs.players, pidB);
    assert.equal(fA.finished, true); assert.equal(fA.finishTimeMs, tA); assert.equal(fA.rank, 1); assert.equal(fA.distance, 200); assert.equal(fA.mode, 'tap');
    assert.equal(fB.finished, false, '小红未完赛绝不能被置 finished=true'); assert.equal(fB.finishTimeMs, null);
    assert.equal(fB.rank, 2); assert.equal(fB.mode, 'shake');
    assert.ok(fB.distance > cB.distance + 3, `小红收尾期应继续前进: ${cB.distance} -> ${fB.distance}`);
    assert.ok(fB.distance > 20 && fB.distance < 195, `小红最终距离应 <200（未完赛）: ${fB.distance}`);
    for (const p of [fA, fB]) {
      assert.ok(Array.isArray(p.rateHistory) && p.rateHistory.length >= 20, `${p.name} 应有完整 rateHistory: ${p.rateHistory.length}`);
      assert.equal(p.rateHistory[0].t, 1000, '首个 1 秒采样应在 t=1000');
      let prevT = 0;
      for (const s of p.rateHistory) { assert.ok(Number.isInteger(s.t) && s.t > prevT, 'rateHistory.t 应为递增整数毫秒'); assert.ok(s.rate >= 0 && s.rate <= (p.mode === 'shake' ? 6.05 : 8.05), '采样 rate 不得超过模式满速'); prevT = s.t; }
      assert.ok(Math.abs(p.avgRate * 100 - Math.round(p.avgRate * 100)) < 1e-6, `${p.name} avgRate 应保留 2 位小数: ${p.avgRate}`);
      assert.ok(Math.abs(p.peakRate * 100 - Math.round(p.peakRate * 100)) < 1e-6, `${p.name} peakRate 应保留 2 位小数: ${p.peakRate}`);
    }
    const aLastHist = fA.rateHistory[fA.rateHistory.length - 1];
    const bLastHist = fB.rateHistory[fB.rateHistory.length - 1];
    assert.ok(aLastHist.t <= tA && tA - aLastHist.t < 250, `小明最后采样应≈冲线时刻: ${aLastHist.t} vs ${tA}`);
    assert.ok(fA.rateHistory.every((s) => s.t <= tA), '小明不得在冲线后继续采样');
    assert.ok(bLastHist.t <= windowEndMs && windowEndMs - bLastHist.t <= 300, `小红最后采样应≈比赛结束 elapsed=${windowEndMs}: ${bLastHist.t}`);
    assert.ok(fA.avgRate >= 6 && fA.avgRate <= 8.0001 && fA.peakRate >= 6.5 && fA.peakRate <= 8.0001, `小明 avgRate/peakRate 应接近 8: ${fA.avgRate}/${fA.peakRate}`);
    assert.ok(fB.avgRate >= 0.4 && fB.avgRate <= 3.5 && fB.peakRate >= 0.6 && fB.peakRate <= 6.0001, `小红 avgRate/peakRate 合理: ${fB.avgRate}/${fB.peakRate}`);

    // ---- 大屏官方成绩：领奖台/成绩单模式标签与均值/峰值 + 频率走势图/图例 ----
    await screen.waitForFunction(() => document.getElementById('results').classList.contains('is-open'), null, { timeout: 5000 });
    await screen.waitForFunction(() => document.getElementById('rateChart').dataset.seriesCount === '2', null, { timeout: 4000 });
    await sleep(900);
    const res = await screen.evaluate(() => {
      const podium = (id) => { const el = document.getElementById(id); return { ghost: el.classList.contains('is-ghost'), name: el.querySelector('.po-name')?.textContent.trim() || '', result: el.querySelector('.po-result')?.textContent.trim() || '', mode: el.querySelector('.po-mode')?.textContent.trim() || '', modeData: el.querySelector('.po-mode')?.dataset.mode || '', rate: el.querySelector('.po-rate')?.textContent.trim() || '', tele: (el.querySelector('.po-telemetry')?.innerText || '').replace(/\n+/g, ' | ').trim() }; };
      return {
        open: document.getElementById('results').classList.contains('is-open'),
        ariaHidden: document.getElementById('results').getAttribute('aria-hidden'),
        phase: document.getElementById('stage').dataset.phase, closing: document.getElementById('stage').dataset.closing,
        rcLabel: document.getElementById('rcLabel').textContent.trim(), rcDigits: document.getElementById('rcDigits').textContent.trim(),
        live: document.getElementById('liveChipText').textContent.trim(),
        chip: document.getElementById('resultsChip').textContent.trim(),
        autoNextRound: document.getElementById('autoNextRound').textContent.trim(),
        autoNextSec: document.getElementById('autoNextSec').textContent.trim(),
        podium1: podium('podium1'), podium2: podium('podium2'), podium3: podium('podium3'),
        rows: Array.from(document.querySelectorAll('#boardList .board-row')).map((li) => ({
          ghost: li.classList.contains('is-ghost'), rank: li.querySelector('.br-rank')?.textContent.trim() || '',
          name: li.querySelector('.br-name')?.textContent.trim() || '', mode: li.querySelector('.br-mode')?.textContent.trim() || '', modeData: li.querySelector('.br-mode')?.dataset.mode || '',
          tele: li.querySelector('.br-tele')?.textContent.trim() || '', lane: li.querySelector('.br-lane')?.textContent.trim() || '',
          result: li.querySelector('.br-result')?.textContent.trim() || '', tag: li.querySelector('.br-tag')?.textContent.trim() || '',
        })),
        boardCount: document.getElementById('boardCount').textContent.trim(),
        chart: { seriesCount: document.getElementById('rateChart').dataset.seriesCount || '', playerCount: document.getElementById('rateChart').dataset.playerCount || '', xMax: document.getElementById('rateChart').dataset.xMax || '', allZero: document.getElementById('rateChart').dataset.allZero || '', hidden: document.getElementById('rateChart').hidden, emptyHidden: document.getElementById('rateChartEmpty').hidden, note: document.getElementById('rateChartNote').textContent.trim() },
        legend: Array.from(document.querySelectorAll('#rateChartLegend .leg-item')).map((el) => ({
          lane: el.dataset.lane, mode: el.dataset.mode,
          name: el.querySelector('.leg-name')?.textContent.trim() || '', rank: el.querySelector('.leg-rank')?.textContent.trim() || '',
          modeText: el.querySelector('.leg-mode')?.textContent.trim() || '', modeData: el.querySelector('.leg-mode')?.dataset.mode || '',
          rate: el.querySelector('.leg-rate')?.textContent.trim() || '',
          text: (el.innerText || '').replace(/\n+/g, ' | ').trim(),
        })),
      };
    });
    assert.equal(res.open, true);
    assert.equal(res.ariaHidden, 'false');
    assert.equal(res.phase, 'finished'); assert.equal(res.closing, 'false');
    assert.equal(res.rcLabel, '官方成绩');
    assert.equal(res.live, 'FINAL');
    assert.equal(res.rcDigits, fmtTime(tA), '大屏官方成绩大钟应显示首名冲线时间');
    assert.equal(res.chip, `第 ${round} 轮 · 2 名选手`);
    assert.equal(res.autoNextRound, `ROUND ${String(round + 1).padStart(2, '0')}`);
    const autoSec = parseFloat(res.autoNextSec);
    assert.ok(Number.isFinite(autoSec) && autoSec >= 1 && autoSec <= 10, `自动返回大厅秒数应 1..10: ${res.autoNextSec}`);
    // 领奖台
    const aRateTxt = `均值 ${fmtScreenRate(fA.avgRate)} / 峰值 ${fmtScreenRate(fA.peakRate)} 次/秒`;
    const bRateTxt = `均值 ${fmtScreenRate(fB.avgRate)} / 峰值 ${fmtScreenRate(fB.peakRate)} 次/秒`;
    assert.equal(res.podium1.ghost, false);
    assert.equal(res.podium1.name, '小明');
    assert.equal(res.podium1.result, `冲线 ${fmtTime(tA)}`);
    assert.equal(res.podium1.mode, '连点'); assert.equal(res.podium1.modeData, 'tap');
    assert.equal(res.podium1.rate, aRateTxt, '领奖台冠军原始均值/峰值应与最终 state 一致');
    assert.equal(res.podium1.tele.includes('连点'), true);
    assert.equal(res.podium2.ghost, false);
    assert.equal(res.podium2.name, '小红');
    assert.equal(res.podium2.result, `未完赛 · ${fB.distance.toFixed(1)} m`);
    assert.equal(res.podium2.mode, '摇一摇'); assert.equal(res.podium2.modeData, 'shake');
    assert.equal(res.podium2.rate, bRateTxt, '领奖台亚军（未完赛）均值/峰值应与最终 state 一致');
    assert.equal(res.podium3.ghost, true);
    assert.equal(res.podium3.name, '虚位以待');
    assert.equal(res.podium3.rate, '暂无频率数据', '空领奖台应显示暂无频率数据');
    // 成绩单
    assert.equal(res.rows.length, 8, '成绩单应含 8 行（2 真人 + 6 虚位）');
    assert.deepEqual(res.rows[0], { ghost: false, rank: '1', name: '小明', mode: '连点', modeData: 'tap', tele: aRateTxt, lane: 'L01', result: `冲线 ${fmtTime(tA)}`, tag: '冲线' });
    assert.deepEqual(res.rows[1], { ghost: false, rank: '2', name: '小红', mode: '摇一摇', modeData: 'shake', tele: bRateTxt, lane: 'L02', result: `未完赛 · ${fB.distance.toFixed(1)} m`, tag: '未完赛' });
    for (let i = 2; i < 8; i += 1) {
      assert.equal(res.rows[i].ghost, true, `第 ${i + 1} 行应为虚位`);
      assert.equal(res.rows[i].name, '虚位以待');
      assert.equal(res.rows[i].tele, '—');
      assert.equal(res.rows[i].result, '—');
    }
    assert.equal(res.boardCount, '共 2 人 · 200M');
    // 频率走势图数据集/图例与最终 state 的 mode / avgRate / peakRate / rateHistory 数量一致
    const seriesFromState = fs.players.filter((p) => Array.isArray(p.rateHistory) && p.rateHistory.length > 0).length;
    assert.equal(seriesFromState, 2);
    assert.equal(res.chart.seriesCount, String(seriesFromState), 'rateChart data-series-count 应等于有采样数据的玩家数');
    assert.equal(res.chart.playerCount, String(fs.players.length), 'rateChart data-player-count 应等于玩家数');
    assert.equal(res.chart.xMax, '30000', 'rateChart xMax 应为 30s');
    assert.equal(res.chart.allZero, 'false');
    assert.equal(res.chart.hidden, false, 'rateChart 应可见');
    assert.equal(res.chart.emptyHidden, true, '有数据时不显示空态');
    assert.ok(res.chart.note.includes('连点 8') && res.chart.note.includes('摇一摇 6') && res.chart.note.includes('100%'), `走势图说明应含两种模式满速: ${res.chart.note}`);
    assert.equal(res.legend.length, 2, '图例应含 2 位玩家');
    assert.equal(res.legend[0].name, '小明');
    assert.equal(res.legend[0].lane, '0');
    assert.equal(res.legend[0].mode, 'tap');
    assert.equal(res.legend[0].modeText, '连点');
    assert.equal(res.legend[0].modeData, 'tap');
    assert.equal(res.legend[0].rank, '1');
    assert.equal(res.legend[0].rate, aRateTxt, '图例均值/峰值应与 state 一致');
    assert.equal(res.legend[1].name, '小红');
    assert.equal(res.legend[1].lane, '1');
    assert.equal(res.legend[1].mode, 'shake');
    assert.equal(res.legend[1].modeText, '摇一摇');
    assert.equal(res.legend[1].modeData, 'shake');
    assert.equal(res.legend[1].rank, '2');
    assert.equal(res.legend[1].rate, bRateTxt, '图例均值/峰值应与 state 一致');
    assert.ok(res.legend[1].text.includes('摇一摇') && res.legend[1].text.includes('均值') && res.legend[1].text.includes('次/秒'));
    const chartPix = await canvasPixels(screen, '#rateChart');
    assert.ok(chartPix && !chartPix.error, `rateChart 像素统计失败: ${JSON.stringify(chartPix)}`);
    assert.equal(chartPix.hidden, false);
    assert.equal(chartPix.display, 'block');
    assert.ok(chartPix.cssW > 300 && chartPix.cssH > 100, `走势图尺寸应足够大: ${chartPix.cssW}x${chartPix.cssH}`);
    assert.ok(chartPix.opaque > 500 && chartPix.bright > 80, `#rateChart 应实际绘制内容（opaque=${chartPix.opaque}, bright=${chartPix.bright}）`);
    // 布局：不重叠、均在视口内
    const lay = await screenResultsLayout(screen);
    assert.equal(lay.viewport.w, 1920); assert.equal(lay.viewport.h, 1080);
    assert.ok(lay.docW <= lay.viewport.w && lay.docH <= lay.viewport.h, `results 打开时不应出现滚动条: ${lay.docW}x${lay.docH}`);
    for (const key of ['results', 'podium', 'teleCard', 'chartWrap', 'chart', 'legend', 'board', 'resetBtn']) {
      assert.ok(lay[key] && lay[key].w > 0 && lay[key].h > 0 && lay[key].hidden === false, `${key} 应可见且尺寸 >0: ${JSON.stringify(lay[key])}`);
      assert.ok(lay[key].left >= -1 && lay[key].top >= -1 && lay[key].right <= 1921 && lay[key].bottom <= 1081, `${key} 应在视口内: ${JSON.stringify(lay[key])}`);
    }
    assert.ok(lay.teleCard.top >= lay.podium.bottom - 1, `走势图卡片不得与领奖台重叠: podium.bottom=${lay.podium.bottom}, teleCard.top=${lay.teleCard.top}`);
    assert.ok(lay.board.left >= lay.teleCard.right - 1, `成绩单侧栏不得与左侧卡片重叠: teleCard.right=${lay.teleCard.right}, board.left=${lay.board.left}`);
    assert.ok(lay.chart.top >= lay.teleCard.top && lay.chart.bottom <= lay.teleCard.bottom, '走势图 canvas 应在走势图卡片内');
    assert.ok(lay.chart.left >= lay.chartWrap.left - 1 && lay.chart.right <= lay.chartWrap.right + 1, '走势图 canvas 应在 chart-wrap 内');
    assert.ok(lay.legend.top >= lay.chart.bottom - 1 && lay.legend.bottom <= lay.teleCard.bottom + 1, '图例应在 canvas 下方且位于卡片内');
    assert.equal(lay.legendItems.length, 2);
    for (const it of lay.legendItems) {
      assert.ok(it.w > 80 && it.h > 14, `图例项应可见: ${JSON.stringify(it)}`);
      assert.ok(it.left >= lay.teleCard.left - 1 && it.right <= lay.teleCard.right + 1 && it.top >= lay.teleCard.top - 1 && it.bottom <= lay.teleCard.bottom + 1, `图例项应在走势图卡片内: ${JSON.stringify(it)}`);
    }
    assert.ok(lay.chart.right <= lay.board.left - 1, '走势图不得与成绩单重叠');
    assert.equal(await screen.evaluate(() => document.getElementById('rateChartEmpty').hidden), true);
    assertDesktopFits(await desktopMetrics(screen), 1920, 1080, '1920×1080 results');
    await assertNoOldWords(screen, '大屏 results');
    await screen.screenshot({ path: shotPath('screen-results-1920x1080.png') });
    // 1280×720 results（图表/图例/布局与图例数量保持）
    await screen.setViewportSize({ width: 1280, height: 720 });
    await sleep(650);
    assertDesktopFits(await desktopMetrics(screen), 1280, 720, '1280×720 results');
    const lay1280 = await screenResultsLayout(screen);
    assert.ok(lay1280.docW <= 1280 && lay1280.docH <= 720, `1280×720 results 不应出现滚动条: ${lay1280.docW}x${lay1280.docH}`);
    for (const key of ['teleCard', 'chartWrap', 'chart', 'legend', 'board', 'resetBtn']) {
      assert.ok(lay1280[key] && lay1280[key].w > 0 && lay1280[key].h > 0 && lay1280[key].right <= 1280.5 && lay1280[key].bottom <= 720.5 && lay1280[key].left >= -0.5 && lay1280[key].top >= -0.5, `1280×720 ${key} 应在视口内: ${JSON.stringify(lay1280[key])}`);
    }
    assert.ok(lay1280.teleCard.top >= lay1280.podium.bottom - 1, '1280×720 领奖台与走势图卡片不得重叠');
    assert.ok(lay1280.board.left >= lay1280.teleCard.right - 1, '1280×720 走势图与成绩单不得重叠');
    assert.ok(lay1280.legend.top >= lay1280.chart.bottom - 1 && lay1280.legend.bottom <= lay1280.teleCard.bottom + 1, '1280×720 图例应在 canvas 下方且在卡片内');
    assert.equal(lay1280.legendItems.length, 2, '1280×720 图例应仍为 2 项');
    const chart1280 = await screen.evaluate(() => ({ seriesCount: document.getElementById('rateChart').dataset.seriesCount, playerCount: document.getElementById('rateChart').dataset.playerCount, hidden: document.getElementById('rateChart').hidden, legendCount: document.getElementById('rateChartLegend').children.length, emptyHidden: document.getElementById('rateChartEmpty').hidden }));
    assert.equal(chart1280.seriesCount, '2'); assert.equal(chart1280.playerCount, '2'); assert.equal(chart1280.hidden, false); assert.equal(chart1280.legendCount, 2); assert.equal(chart1280.emptyHidden, true);
    await screen.screenshot({ path: shotPath('screen-results-1280x720.png') });
    await screen.setViewportSize({ width: 1920, height: 1080 });
    await sleep(450);

    // ---- 手机结果页：小明（冲线，手速走势）/ 小红（未完赛，摇速走势）----
    await waitView(phoneA, 'result', 5000);
    await waitView(phoneB, 'result', 5000);
    await phoneA.waitForFunction((n) => { const c = document.getElementById('rate-chart'); return c && c.dataset.pointCount === String(n) && c.dataset.mode === 'tap'; }, fA.rateHistory.length, { timeout: 4000 });
    await phoneB.waitForFunction((n) => { const c = document.getElementById('rate-chart'); return c && c.dataset.pointCount === String(n) && c.dataset.mode === 'shake'; }, fB.rateHistory.length, { timeout: 4000 });
    await sleep(450);
    const rA = await phoneResultDom(phoneA);
    assert.equal(rA.view, 'result');
    assert.ok(rA.docW <= rA.inW, `390×844 结果页不应横向溢出: ${rA.docW}/${rA.inW}`);
    assert.equal(rA.heroFinished, 'true');
    assert.equal(rA.heroTier, 'gold');
    assert.ok(rA.kicker.includes('PHOTO FINISH') && rA.kicker.includes('官方成绩'), `冲线者 kicker: ${rA.kicker}`);
    assert.equal(rA.title, '冲线！');
    assert.equal(rA.rank, '1');
    assert.equal(rA.rankEcho, '1');
    assert.equal(rA.name, '小明');
    assert.equal(rA.finishTime, fmtTime(tA), '手机冲线成绩应等于服务端 finishTimeMs');
    assert.equal(rA.finishCardClass.includes('is-unfinished'), false);
    assert.equal(rA.distance, '200.0');
    assert.equal(rA.distTotal, '200');
    assert.equal(rA.total, '2');
    assert.equal(rA.sub, `冲线用时 ${fmtTime(tA)} · 共 2 位骑手`);
    assert.equal(rA.medalHidden, false); assert.equal(rA.medal, '冠军');
    assert.equal(rA.resultMode, '连点模式');
    assert.equal(rA.round, `第 ${round} 轮`);
    assert.equal(rA.list.length, 2);
    assert.equal(rA.list[0].name, '小明'); assert.equal(rA.list[0].finished, 'true'); assert.ok(rA.list[0].cls.includes('is-me') && rA.list[0].cls.includes('is-finished'));
    assert.equal(rA.list[0].res, `冲线 ${fmtTime(tA)}`);
    assert.equal(rA.list[1].name, '小红'); assert.equal(rA.list[1].finished, 'false'); assert.ok(rA.list[1].cls.includes('is-unfinished'));
    assert.equal(rA.list[1].res, `未完赛 · ${fB.distance.toFixed(1)} m`);
    assert.equal(rA.rateTitle, '手速走势');
    assert.equal(rA.rateMode, '连点模式');
    assert.equal(rA.avg, `${fmtPhoneRate(fA.avgRate)} 次/秒`, '手速均值文本应等于 state.avgRate');
    assert.equal(rA.peak, `${fmtPhoneRate(fA.peakRate)} 次/秒`, '手速峰值文本应等于 state.peakRate');
    assert.equal(rA.pointCount, String(fA.rateHistory.length), 'rate-chart data-point-count 应等于 rateHistory 长度');
    assert.equal(rA.chartMode, 'tap');
    assert.equal(rA.chartAria, '手速走势图');
    assert.ok(rA.chartBox && rA.chartBox.hidden === false && rA.chartBox.display !== 'none' && rA.chartBox.opacity !== '0', '手速走势图应可见');
    assert.ok(rA.chartBox.w > 250 && rA.chartBox.h > 80, `手速走势图尺寸: ${JSON.stringify(rA.chartBox)}`);
    assert.ok(rA.chartBox.left >= -1 && rA.chartBox.right <= rA.inW + 1 && rA.chartBox.top >= -1 && rA.chartBox.bottom <= rA.inH + 1, '手速走势图应在 390×844 视口内');
    assert.ok(rA.chartBox.bottom <= rA.cardBox.bottom + 1 && rA.cardBox.bottom <= rA.inH + 1, '走势图应在卡片内且卡片不被视口裁掉');
    assert.ok(rA.nextBox && rA.nextBox.hidden === false && rA.nextBox.bottom <= rA.inH + 1, '结果页底部倒计时应在视口内');
    assert.ok(rA.resultScroll && rA.resultScroll.scrollH <= rA.resultScroll.clientH + 2, `390×844 结果页应无需纵向滚动: ${JSON.stringify(rA.resultScroll)}`);
    const nextNumA = parseFloat(rA.nextNum);
    assert.ok(Number.isFinite(nextNumA) && nextNumA >= 0 && nextNumA <= 10, `下一轮倒计时: ${rA.nextNum}`);
    await assertNoOldWords(phoneA, '结果页(小明)');
    const pixA = await canvasPixels(phoneA, '#rate-chart');
    assert.ok(pixA && !pixA.error && pixA.hidden === false && pixA.opaque > 1500 && pixA.bright > 150, `手机手速走势图应实际绘制内容: ${JSON.stringify(pixA)}`);
    await phoneA.screenshot({ path: shotPath('phone-result-tap-finished-390x844.png') });

    const rB = await phoneResultDom(phoneB);
    assert.equal(rB.view, 'result');
    assert.ok(rB.docW <= rB.inW, `390×844 shake 结果页不应横向溢出: ${rB.docW}/${rB.inW}`);
    assert.equal(rB.heroFinished, 'false');
    assert.equal(rB.heroTier, 'none');
    assert.ok(rB.kicker.includes('OFFICIAL RESULT') && rB.kicker.includes('官方成绩'), `未完赛 kicker: ${rB.kicker}`);
    assert.equal(rB.title, '第 2 名');
    assert.equal(rB.rank, '2');
    assert.equal(rB.rankEcho, '2');
    assert.equal(rB.name, '小红');
    assert.equal(rB.finishTime, '未完赛');
    assert.equal(rB.finishCardClass.includes('is-unfinished'), true, '未完赛成绩卡应带 is-unfinished');
    assert.equal(rB.distance, fB.distance.toFixed(1), '未完赛距离应等于最终 state 距离');
    assert.equal(rB.distTotal, '200');
    assert.equal(rB.total, '2');
    assert.equal(rB.sub, `未完赛 · 距离 ${fB.distance.toFixed(1)} m`);
    assert.equal(rB.medalHidden, true, '未完赛不显示奖牌');
    assert.equal(rB.resultMode, '摇一摇模式');
    assert.equal(rB.round, `第 ${round} 轮`);
    assert.equal(rB.list.length, 2);
    assert.equal(rB.list[0].name, '小明'); assert.equal(rB.list[0].finished, 'true'); assert.ok(rB.list[0].cls.includes('is-finished'));
    assert.equal(rB.list[0].res, `冲线 ${fmtTime(tA)}`);
    assert.equal(rB.list[1].name, '小红'); assert.equal(rB.list[1].finished, 'false'); assert.ok(rB.list[1].cls.includes('is-me') && rB.list[1].cls.includes('is-unfinished'));
    assert.equal(rB.list[1].res, `未完赛 · ${fB.distance.toFixed(1)} m`);
    assert.equal(rB.rateTitle, '摇速走势');
    assert.equal(rB.rateMode, '摇一摇模式');
    assert.equal(rB.avg, `${fmtPhoneRate(fB.avgRate)} 次/秒`, '摇速均值文本应等于 state.avgRate');
    assert.equal(rB.peak, `${fmtPhoneRate(fB.peakRate)} 次/秒`, '摇速峰值文本应等于 state.peakRate');
    assert.equal(rB.pointCount, String(fB.rateHistory.length), 'rate-chart data-point-count 应等于 rateHistory 长度');
    assert.equal(rB.chartMode, 'shake');
    assert.equal(rB.chartAria, '摇速走势图');
    assert.ok(rB.chartBox && rB.chartBox.hidden === false && rB.chartBox.w > 250 && rB.chartBox.h > 80, `摇速走势图应可见: ${JSON.stringify(rB.chartBox)}`);
    assert.ok(rB.chartBox.left >= -1 && rB.chartBox.right <= rB.inW + 1 && rB.chartBox.top >= -1 && rB.chartBox.bottom <= rB.inH + 1, '摇速走势图应在 390×844 视口内');
    assert.ok(rB.chartBox.bottom <= rB.cardBox.bottom + 1 && rB.cardBox.bottom <= rB.inH + 1);
    assert.ok(rB.nextBox && rB.nextBox.hidden === false && rB.nextBox.bottom <= rB.inH + 1);
    assert.ok(rB.resultScroll && rB.resultScroll.scrollH <= rB.resultScroll.clientH + 2, `390×844 未完赛结果页应无需纵向滚动: ${JSON.stringify(rB.resultScroll)}`);
    await assertNoOldWords(phoneB, '结果页(小红)');
    const pixB = await canvasPixels(phoneB, '#rate-chart');
    assert.ok(pixB && !pixB.error && pixB.hidden === false && pixB.opaque > 1500 && pixB.bright > 100, `手机摇速走势图应实际绘制内容: ${JSON.stringify(pixB)}`);
    await phoneB.screenshot({ path: shotPath('phone-result-shake-unfinished-390x844.png') });

    // ---- 360×640 结果页（小红 shake 未完赛）：无横向溢出、走势图可见、底部倒计时在视口内 ----
    await phoneB.setViewportSize({ width: 360, height: 640 });
    await sleep(550);
    const mbRes360 = await mobileMetrics(phoneB);
    assertMobileNoHorizontalOverflow(mbRes360, '360×640 shake result');
    assert.equal(mbRes360.view, 'result');
    const rB360 = await phoneResultDom(phoneB);
    assert.ok(rB360.docW <= rB360.inW, `360×640 结果页不应横向溢出: ${rB360.docW}/${rB360.inW}`);
    assert.equal(rB360.pointCount, String(fB.rateHistory.length), '360×640 下 data-point-count 不变');
    assert.equal(rB360.chartMode, 'shake');
    assert.equal(rB360.rateTitle, '摇速走势');
    assert.equal(rB360.avg, `${fmtPhoneRate(fB.avgRate)} 次/秒`);
    assert.equal(rB360.peak, `${fmtPhoneRate(fB.peakRate)} 次/秒`);
    assert.ok(rB360.chartBox && rB360.chartBox.hidden === false && rB360.chartBox.w > 200 && rB360.chartBox.h > 70, `360×640 摇速走势图应可见: ${JSON.stringify(rB360.chartBox)}`);
    assert.ok(rB360.chartBox.left >= -1 && rB360.chartBox.right <= 361 && rB360.chartBox.top >= -1 && rB360.chartBox.bottom <= 641, '360×640 摇速走势图应在视口内');
    assert.ok(rB360.cardBox.bottom <= 640 + 1);
    assert.ok(rB360.nextBox && rB360.nextBox.hidden === false && rB360.nextBox.bottom <= 641, '360×640 底部倒计时应在视口内');
    assert.equal(rB360.finishTime, '未完赛');
    assert.equal(rB360.total, '2');
    const pixB360 = await canvasPixels(phoneB, '#rate-chart');
    assert.ok(pixB360 && !pixB360.error && pixB360.hidden === false && pixB360.opaque > 1000 && pixB360.bright > 60, `360×640 摇速走势图应实际绘制: ${JSON.stringify(pixB360)}`);
    await phoneB.screenshot({ path: shotPath('phone-result-shake-360x640.png') });
    await phoneB.setViewportSize({ width: 390, height: 844 });
    await sleep(350);

    // ---- 点击大屏“返回大厅”：阶段回 lobby、两台手机保留已加入与 mode ----
    const preReset = await snapshotState(host);
    assert.equal(preReset.phase, 'finished', '点击返回大厅前应仍在结果阶段');
    const resetMark = host.mark();
    await screen.click('#resultsResetBtn');
    const lobbyMsg = await host.waitState((s) => s.phase === 'lobby', { from: resetMark, timeout: 3500, label: 'lobby after resultsResetBtn' });
    await waitPhase(screen, 'lobby', 2500);
    await waitView(phoneA, 'lobby', 3500);
    await waitView(phoneB, 'lobby', 3500);
    await sleep(400);
    const ls = lobbyMsg.state;
    assert.equal(ls.phase, 'lobby'); assert.equal(ls.round, round, '返回大厅后 round 保留');
    assert.equal(ls.phaseEndsAt, null); assert.equal(ls.elapsedMs, 0); assert.equal(ls.closing, false);
    assert.deepEqual(ls.players.map((p) => p.id), [pidA, pidB], '玩家 id 保留');
    assert.deepEqual(ls.players.map((p) => p.lane), [0, 1]);
    assert.deepEqual(ls.players.map((p) => p.mode), ['tap', 'shake'], '返回大厅后两台手机 mode 保留');
    for (const p of ls.players) {
      assert.equal(p.rate, 0); assert.equal(p.finished, false); assert.equal(p.finishTimeMs, null); assert.equal(p.distance, 0); assert.equal(p.speed, 0); assert.equal(p.rank, 0);
      assert.deepEqual(p.rateHistory, [], '回大厅后 history 清空'); assert.equal(p.avgRate, 0); assert.equal(p.peakRate, 0);
    }
    const screenAfter = await screen.evaluate(() => ({
      phase: document.getElementById('stage').dataset.phase,
      resultsOpen: document.getElementById('results').classList.contains('is-open'),
      resultsAria: document.getElementById('results').getAttribute('aria-hidden'),
      joinCount: document.getElementById('joinCount').textContent.trim(),
      startDisabled: document.getElementById('startBtn').disabled,
      hostRound: document.getElementById('hostRound').textContent.trim(),
      lanes: Array.from(document.querySelectorAll('#laneInfos .lane-info')).slice(0, 2).map((el) => ({ name: el.querySelector('.li-name')?.textContent.trim(), mode: el.querySelector('.li-mode')?.textContent.trim(), tag: el.querySelector('.li-tag')?.textContent.trim() })),
    }));
    assert.equal(screenAfter.phase, 'lobby');
    assert.equal(screenAfter.resultsOpen, false); assert.equal(screenAfter.resultsAria, 'true');
    assert.equal(screenAfter.joinCount, '2');
    assert.equal(screenAfter.startDisabled, false);
    assert.match(screenAfter.hostRound, new RegExp(String(round + 1).padStart(2, '0')), '下一轮提示应为当前轮 +1');
    assert.deepEqual(screenAfter.lanes.map((l) => l.name), ['小明', '小红']);
    assert.deepEqual(screenAfter.lanes.map((l) => l.mode), ['连点', '摇一摇'], '返回大厅后大屏模式标签保留');
    assertDesktopFits(await desktopMetrics(screen), 1920, 1080, '1920×1080 lobby(返回后)');
    await screen.screenshot({ path: qaShotPath('screen-lobby-after-return-1920x1080.png') });
    const la = await phoneA.evaluate(() => ({
      view: document.body.dataset.view, name: document.getElementById('lobby-name').textContent.trim(), lane: document.getElementById('lobby-lane').textContent.trim(),
      modeTag: document.getElementById('lobby-mode-tag').textContent.trim(), tap: document.getElementById('mode-tap').getAttribute('aria-pressed'), shake: document.getElementById('mode-shake').getAttribute('aria-pressed'),
      tapDisabled: document.getElementById('mode-tap').disabled, shakeDisabled: document.getElementById('mode-shake').disabled, switchCls: document.getElementById('mode-switch').className,
      chips: Array.from(document.querySelectorAll('#lobby-player-list li')).map((li) => ({ name: li.querySelector('.player-chip-name')?.textContent, mode: li.querySelector('.player-chip-mode')?.textContent, lane: li.querySelector('.player-chip-lane')?.textContent })),
      oldUi: ['btn-charge', 'lobby-tap-btn', 'lobby-energy-num'].filter((id) => document.getElementById(id)),
    }));
    assert.equal(la.view, 'lobby'); assert.equal(la.name, '小明'); assert.equal(la.lane, '#1 赛道');
    assert.equal(la.modeTag, '连点加速'); assert.equal(la.tap, 'true'); assert.equal(la.shake, 'false');
    assert.equal(la.tapDisabled, false); assert.equal(la.shakeDisabled, false); assert.equal(la.switchCls.includes('is-locked'), false, '回到大厅后模式切换应解锁');
    assert.deepEqual(la.chips.map((c) => c.name), ['小明', '小红']);
    assert.deepEqual(la.chips.map((c) => c.mode), ['连点', '摇一摇']);
    assert.deepEqual(la.chips.map((c) => c.lane), ['#1', '#2']);
    assert.deepEqual(la.oldUi, []);
    await assertNoOldWords(phoneA, '返回大厅后(小明)');
    const lb = await phoneB.evaluate(() => ({
      view: document.body.dataset.view, name: document.getElementById('lobby-name').textContent.trim(), lane: document.getElementById('lobby-lane').textContent.trim(),
      modeTag: document.getElementById('lobby-mode-tag').textContent.trim(), tap: document.getElementById('mode-tap').getAttribute('aria-pressed'), shake: document.getElementById('mode-shake').getAttribute('aria-pressed'),
      tapDisabled: document.getElementById('mode-tap').disabled, shakeDisabled: document.getElementById('mode-shake').disabled, switchCls: document.getElementById('mode-switch').className,
      hint: document.getElementById('mode-hint').textContent.trim(), hintHidden: document.getElementById('mode-hint').hidden, senseStatus: document.getElementById('sense-panel').dataset.status,
      chips: Array.from(document.querySelectorAll('#lobby-player-list li')).map((li) => li.querySelector('.player-chip-mode')?.textContent),
    }));
    assert.equal(lb.view, 'lobby'); assert.equal(lb.name, '小红'); assert.equal(lb.lane, '#2 赛道');
    assert.equal(lb.modeTag, '摇一摇加速'); assert.equal(lb.tap, 'false'); assert.equal(lb.shake, 'true');
    assert.equal(lb.tapDisabled, false); assert.equal(lb.shakeDisabled, false); assert.equal(lb.switchCls.includes('is-locked'), false);
    assert.equal(lb.hintHidden, false); assert.ok(lb.hint.includes('已选择摇一摇'), `回大厅后摇一摇提示: ${lb.hint}`);
    assert.equal(lb.senseStatus, 'active');
    assert.deepEqual(lb.chips, ['连点', '摇一摇']);
    await assertNoOldWords(phoneB, '返回大厅后(小红)');
    assertMobileNoHorizontalOverflow(await mobileMetrics(phoneA), '回大厅后 390×844(小明)');
    assertMobileNoHorizontalOverflow(await mobileMetrics(phoneB), '回大厅后 390×844(小红)');
    await phoneB.screenshot({ path: qaShotPath('phone-lobby-after-return-390x844.png') });
    assert.deepEqual(sink.issues, [], `全流程用例出现页面错误: ${sink.issues.join(' | ')}`);
    assert.deepEqual(sink.external, [], `全流程用例出现非本源请求: ${sink.external.join(' | ')}`);
  } finally {
    try { if (phoneA) await phoneA.evaluate(() => { window.__qaTap && window.__qaTap.stop(); window.__qaMotion && window.__qaMotion.stop(); }).catch(() => null); } catch { /* ignore */ }
    try { if (phoneB) await phoneB.evaluate(() => { window.__qaTap && window.__qaTap.stop(); window.__qaMotion && window.__qaMotion.stop(); }).catch(() => null); } catch { /* ignore */ }
    await pool.closeAll();
    for (const c of ctxs) { try { await c.close(); } catch { /* ignore */ } }
    await scrCtx.close().catch(() => null);
  }
}, { timeoutMs: 80000 });

// ===========================================================================
// 3. 手机加入校验 / 390×844 & 360×640 布局 / XSS 昵称纯文本不执行不注入 DOM / 无旧文案
// ===========================================================================
suite.test('手机 390×844 与 360×640：加入校验、加入成功、大厅模式控件存在、无横向溢出、无旧文案、XSS 昵称纯文本不执行不注入 DOM', async () => {
  const b = await getBrowser();
  const sink = makeIssueSink('t3');
  await forceLobby();
  const { context: scrCtx, page: screen } = await newDesktopPage(b, { width: 1920, height: 1080 });
  sink.attach(screen, 'screen');
  const pool = makeWsPool();
  const contexts = [];
  const phones = [];
  let xssWs = null;
  try {
    await screen.goto(`${BASE}/screen`, { waitUntil: 'domcontentloaded' });
    await waitScreenReady(screen);
    await screen.waitForFunction(() => document.getElementById('joinCount').textContent.trim() === '0', null, { timeout: 4000 });
    const health0 = JSON.parse((await rawRequest({ port, path: '/api/health' })).body);
    assert.equal(health0.players, 0);

    // ---- 手机 A（390×844）：加入校验、加入成功 ----
    const pa = await newMobilePage(b, { width: 390, height: 844 });
    contexts.push(pa.context); phones.push({ name: 'A', page: pa.page });
    sink.attach(pa.page, 'phoneA');
    const phoneA = pa.page;
    await phoneA.goto(`${BASE}/play`, { waitUntil: 'domcontentloaded' });
    await waitView(phoneA, 'join', 9000);
    let m = await mobileMetrics(phoneA);
    assertMobileNoHorizontalOverflow(m, '390×844 join');
    assert.ok(m.viewScrollH <= m.viewClientH + 1, `390×844 加入页应完整在视口内（无需纵向滚动）: ${m.viewScrollH}/${m.viewClientH}`);
    await assertNoOldWords(phoneA, '390×844 加入页');
    await phoneA.click('#btn-join');
    await phoneA.waitForFunction(() => { const e = document.getElementById('join-error'); return e && e.hidden === false && e.textContent.includes('请输入昵称'); }, null, { timeout: 1500 });
    await phoneA.fill('#name-input', '    ');
    await phoneA.click('#btn-join');
    await phoneA.waitForFunction(() => { const e = document.getElementById('join-error'); return e && e.hidden === false && e.textContent.includes('请输入昵称'); }, null, { timeout: 1500 });
    let health = JSON.parse((await rawRequest({ port, path: '/api/health' })).body);
    assert.equal(health.players, 0, '空白昵称不应加入');
    await phoneA.fill('#name-input', '一二三四五六七八九十甲乙丙');
    await phoneA.waitForFunction(() => document.getElementById('name-counter').textContent.trim() === '13/12', null, { timeout: 1500 });
    await phoneA.click('#btn-join');
    await phoneA.waitForFunction(() => { const e = document.getElementById('join-error'); return e && e.hidden === false && e.textContent.includes('昵称最多 12 个字符'); }, null, { timeout: 1500 });
    health = JSON.parse((await rawRequest({ port, path: '/api/health' })).body);
    assert.equal(health.players, 0, '超长昵称不应加入');
    await phoneA.fill('#name-input', '手机甲');
    await phoneA.waitForFunction(() => document.getElementById('name-counter').textContent.trim() === '3/12', null, { timeout: 1500 });
    await phoneA.screenshot({ path: shotPath('phone-join-390x844.png') });
    await phoneA.click('#btn-join');
    await waitView(phoneA, 'lobby', 6000);
    await sleep(300);
    const lobbyA = await phoneA.evaluate(() => ({
      view: document.body.dataset.view,
      name: document.getElementById('lobby-name').textContent.trim(),
      lane: document.getElementById('lobby-lane').textContent.trim(),
      modeTag: document.getElementById('lobby-mode-tag').textContent.trim(),
      tapPressed: document.getElementById('mode-tap').getAttribute('aria-pressed'),
      shakePressed: document.getElementById('mode-shake').getAttribute('aria-pressed'),
      tapDisabled: document.getElementById('mode-tap').disabled, shakeDisabled: document.getElementById('mode-shake').disabled,
      switchCls: document.getElementById('mode-switch').className,
      switchBox: (() => { const r = document.getElementById('mode-switch').getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, w: r.width, h: r.height }; })(),
      chips: Array.from(document.querySelectorAll('#lobby-player-list li')).map((li) => ({ name: li.querySelector('.player-chip-name')?.textContent, mode: li.querySelector('.player-chip-mode')?.textContent, lane: li.querySelector('.player-chip-lane')?.textContent })),
      ls: Object.keys(localStorage).filter((k) => k.startsWith('shakeRush.')).sort(),
      oldUi: ['btn-charge', 'lobby-tap-btn', 'lobby-energy-num'].filter((id) => document.getElementById(id)),
      oldSelectors: Array.from(document.querySelectorAll('.room-chip, #pad-accel, #pad-charge')).length,
    }));
    assert.equal(lobbyA.view, 'lobby');
    assert.equal(lobbyA.name, '手机甲');
    assert.equal(lobbyA.lane, '#1 赛道');
    assert.equal(lobbyA.modeTag, '连点加速');
    assert.equal(lobbyA.tapPressed, 'true'); assert.equal(lobbyA.shakePressed, 'false');
    assert.equal(lobbyA.tapDisabled, false); assert.equal(lobbyA.shakeDisabled, false);
    assert.equal(lobbyA.switchCls.includes('is-locked'), false);
    assert.ok(lobbyA.switchBox.w > 200 && lobbyA.switchBox.h > 30 && lobbyA.switchBox.bottom <= 844, `大厅模式切换控件应在视口内: ${JSON.stringify(lobbyA.switchBox)}`);
    assert.deepEqual(lobbyA.chips, [{ name: '手机甲', mode: '连点', lane: '#1' }]);
    assert.deepEqual(lobbyA.ls, ['shakeRush.clientId', 'shakeRush.name', 'shakeRush.playerId']);
    assert.deepEqual(lobbyA.oldUi, [], '旧版手动蓄力/点按测试控件应已移除');
    assert.equal(lobbyA.oldSelectors, 0, '旧版 #pad-accel/#pad-charge 等选择器不应存在');
    await assertNoOldWords(phoneA, '390×844 lobby');
    m = await mobileMetrics(phoneA);
    assertMobileNoHorizontalOverflow(m, '390×844 lobby');
    assert.ok(m.viewScrollH <= m.viewClientH + 1, `390×844 大厅应完整在视口内: ${m.viewScrollH}/${m.viewClientH}`);
    await screen.waitForFunction(() => document.getElementById('joinCount').textContent.trim() === '1', null, { timeout: 3000 });
    const screenA = await screen.evaluate(() => ({
      joinCount: document.getElementById('joinCount').textContent.trim(),
      lane0: (() => { const el = document.querySelectorAll('#laneInfos .lane-info')[0]; return { name: el.querySelector('.li-name')?.textContent.trim(), mode: el.querySelector('.li-mode')?.textContent.trim(), modeHidden: el.querySelector('.li-mode')?.hidden, no: el.querySelector('.li-no')?.textContent.trim() }; })(),
      oldUi: ['btn-charge', 'lobby-tap-btn', 'lobby-energy-num'].filter((id) => document.getElementById(id)),
    }));
    assert.equal(screenA.joinCount, '1');
    assert.equal(screenA.lane0.name, '手机甲');
    assert.equal(screenA.lane0.mode, '连点'); assert.equal(screenA.lane0.modeHidden, false); assert.equal(screenA.lane0.no, '01');
    assert.deepEqual(screenA.oldUi, []);
    await assertNoOldWords(screen, '大屏 lobby(手机甲)');

    // ---- 手机 C（360×640）：加入页/大厅布局 + 加入成功 ----
    const pc = await newMobilePage(b, { width: 360, height: 640 });
    contexts.push(pc.context); phones.push({ name: 'C', page: pc.page });
    sink.attach(pc.page, 'phoneC');
    const phoneC = pc.page;
    await phoneC.goto(`${BASE}/play`, { waitUntil: 'domcontentloaded' });
    await waitView(phoneC, 'join', 9000);
    const joinC = await phoneC.evaluate(() => ({
      metrics: { docW: document.documentElement.scrollWidth, innerW: window.innerWidth, viewScrollW: Array.from(document.querySelectorAll('.view')).find((v) => !v.hidden).scrollWidth, viewClientW: Array.from(document.querySelectorAll('.view')).find((v) => !v.hidden).clientWidth },
      btnJoin: (() => { const r = document.getElementById('btn-join').getBoundingClientRect(); return { top: r.top, bottom: r.bottom, w: r.width, h: r.height, hidden: document.getElementById('btn-join').hidden }; })(),
      inputBox: (() => { const r = document.getElementById('name-input').getBoundingClientRect(); return { top: r.top, bottom: r.bottom, w: r.width }; })(),
    }));
    assert.ok(joinC.metrics.docW <= joinC.metrics.innerW, '360×640 加入页不应横向溢出');
    assert.ok(joinC.metrics.viewScrollW <= joinC.metrics.viewClientW + 1, '360×640 加入视图不应横向溢出');
    assert.ok(joinC.btnJoin.hidden === false && joinC.btnJoin.w > 150 && joinC.btnJoin.h > 30 && joinC.btnJoin.bottom <= 640, `360×640 加入按钮应在视口内: ${JSON.stringify(joinC.btnJoin)}`);
    assert.ok(joinC.inputBox.w > 150 && joinC.inputBox.bottom <= 640);
    await phoneC.fill('#name-input', '小屏用户');
    await phoneC.screenshot({ path: shotPath('phone-join-360x640.png') });
    await phoneC.click('#btn-join');
    await waitView(phoneC, 'lobby', 6000);
    await sleep(300);
    const lobbyC = await phoneC.evaluate(() => ({
      name: document.getElementById('lobby-name').textContent.trim(),
      lane: document.getElementById('lobby-lane').textContent.trim(),
      modeSwitch: (() => { const r = document.getElementById('mode-switch').getBoundingClientRect(); return { w: r.width, h: r.height, bottom: r.bottom }; })(),
      leave: (() => { const r = document.getElementById('btn-leave').getBoundingClientRect(); return { w: r.width, h: r.height, bottom: r.bottom }; })(),
      chips: Array.from(document.querySelectorAll('#lobby-player-list li')).map((li) => li.querySelector('.player-chip-name')?.textContent),
      mode: document.getElementById('lobby-mode-tag').textContent.trim(),
    }));
    assert.equal(lobbyC.name, '小屏用户'); assert.equal(lobbyC.lane, '#2 赛道');
    assert.ok(lobbyC.modeSwitch.w > 200 && lobbyC.modeSwitch.h > 25 && lobbyC.modeSwitch.bottom <= 640, `360×640 大厅模式切换应在视口内: ${JSON.stringify(lobbyC.modeSwitch)}`);
    assert.ok(lobbyC.leave.w > 200 && lobbyC.leave.h > 25 && lobbyC.leave.bottom <= 640, `360×640 退出按钮应在视口内: ${JSON.stringify(lobbyC.leave)}`);
    assert.deepEqual(lobbyC.chips, ['手机甲', '小屏用户']);
    assert.equal(lobbyC.mode, '连点加速');
    m = await mobileMetrics(phoneC);
    assertMobileNoHorizontalOverflow(m, '360×640 lobby');
    assert.ok(m.viewScrollH <= m.viewClientH + 1, `360×640 大厅应完整在视口内: ${m.viewScrollH}/${m.viewClientH}`);
    await assertNoOldWords(phoneC, '360×640 lobby');
    await phoneC.screenshot({ path: shotPath('phone-lobby-360x640.png') });
    await screen.waitForFunction(() => document.getElementById('joinCount').textContent.trim() === '2', null, { timeout: 3000 });
    const screenTwo = await screen.evaluate(() => ({
      joinCount: document.getElementById('joinCount').textContent.trim(),
      names: Array.from(document.querySelectorAll('.li-name')).map((e) => e.textContent.trim()),
      modes: Array.from(document.querySelectorAll('#laneInfos .lane-info')).slice(0, 2).map((el) => ({ mode: el.querySelector('.li-mode')?.textContent.trim(), hidden: el.querySelector('.li-mode')?.hidden })),
    }));
    assert.equal(screenTwo.joinCount, '2');
    assert.deepEqual(screenTwo.names.slice(0, 2), ['手机甲', '小屏用户']);
    assert.deepEqual(screenTwo.modes, [{ mode: '连点', hidden: false }, { mode: '连点', hidden: false }]);

    // ---- XSS：前端长度校验拦截（不提交）；WS 直发时服务端截断，纯文本显示、不执行 ----
    const fullPayload = '<img src=x onerror="window.__xss=1">';
    const expectedTrunc = '<img src=x o';
    assert.equal(Array.from(fullPayload).length, 36);
    const pb = await newMobilePage(b, { width: 390, height: 844 });
    contexts.push(pb.context); phones.push({ name: 'XSS', page: pb.page });
    sink.attach(pb.page, 'phoneXSS');
    const phoneB = pb.page;
    await phoneB.goto(`${BASE}/play`, { waitUntil: 'domcontentloaded' });
    await waitView(phoneB, 'join', 9000);
    await phoneB.fill('#name-input', fullPayload);
    const counterText = await phoneB.evaluate(() => document.getElementById('name-counter').textContent.trim());
    assert.ok(counterText.startsWith('36/12'), `完整 XSS payload 计数应为 36/12: ${counterText}`);
    await phoneB.click('#btn-join');
    await phoneB.waitForFunction(() => { const e = document.getElementById('join-error'); return e && e.hidden === false && e.textContent.includes('昵称最多 12 个字符'); }, null, { timeout: 1500 });
    await sleep(200);
    assert.equal(await phoneB.evaluate(() => document.body.dataset.view), 'join', 'XSS payload 超长应被前端拦截，仍停留在加入页');
    assert.equal(await phoneB.evaluate(() => window.__xss === undefined), true, 'XSS payload 不应执行');
    health = JSON.parse((await rawRequest({ port, path: '/api/health' })).body);
    assert.equal(health.players, 2, '前端拦截的 XSS 昵称不应加入房间');
    await pb.context.close();
    await sleep(300);
    const pIdx = contexts.indexOf(pb.context); if (pIdx !== -1) contexts.splice(pIdx, 1);
    const xssIdx = phones.findIndex((p) => p.name === 'XSS'); if (xssIdx !== -1) phones.splice(xssIdx, 1);
    // 直接经 WS 以完整 payload 加入：服务端按 Unicode 码点截断为 12 个字符
    xssWs = await pool.connect(WS);
    const xssRep = await joinOn(xssWs, fullPayload, 'qa-e2e-xss-0001');
    assert.equal(xssRep.name, expectedTrunc, '服务端应把超长昵称截断为 12 个字符');
    assert.equal(xssRep.lane, 2);
    await screen.waitForFunction(() => document.getElementById('joinCount').textContent.trim() === '3', null, { timeout: 3000 });
    await sleep(500);
    const xssScreen = await screen.evaluate(() => {
      const lane = document.querySelectorAll('#laneInfos .lane-info')[2];
      const nameEl = lane.querySelector('.li-name');
      const names = Array.from(document.querySelectorAll('.li-name')).map((e) => e.textContent.trim());
      return {
        matched: names.filter((t) => t.includes('<img')).length,
        nameText: nameEl.textContent.trim(),
        childEls: nameEl.children.length,
        laneText: lane.innerText.replace(/\n+/g, ' | '),
        laneMode: lane.querySelector('.li-mode')?.textContent.trim(),
        laneNo: lane.querySelector('.li-no')?.textContent.trim(),
        laneImgs: lane.querySelectorAll('img, svg').length,
        extraImgs: Array.from(document.querySelectorAll('img')).filter((im) => im.id !== 'qrImg').length,
        scripts: lane.querySelectorAll('script').length,
        xss: window.__xss === undefined ? null : window.__xss,
        joinCount: document.getElementById('joinCount').textContent.trim(),
      };
    });
    assert.equal(xssScreen.matched, 1, '大屏应只有一处包含截断 XSS 文本的昵称');
    assert.equal(xssScreen.nameText, expectedTrunc);
    assert.equal(xssScreen.childEls, 0, '大屏昵称元素不应含注入子元素');
    assert.equal(xssScreen.laneImgs, 0, '大屏赛道条不应出现注入的 img/svg');
    assert.equal(xssScreen.extraImgs, 0, '除二维码外不应出现 img 元素');
    assert.equal(xssScreen.scripts, 0);
    assert.equal(xssScreen.xss, null, '大屏不应执行 XSS');
    assert.equal(xssScreen.laneNo, '03');
    assert.equal(xssScreen.laneMode, '连点');
    assert.ok(xssScreen.laneText.includes(expectedTrunc), `大屏赛道条应以纯文本显示截断昵称: ${xssScreen.laneText}`);
    assert.equal(xssScreen.joinCount, '3');
    await sleep(300);
    await screen.screenshot({ path: qaShotPath('xss-lobby-text-1920x1080.png') });
    // 手机端玩家列表里的截断昵称也应为纯文本
    const phoneChips = await phoneC.evaluate(() => {
      const chips = Array.from(document.querySelectorAll('#lobby-player-list li .player-chip-name')).map((el) => ({ text: el.textContent, childEls: el.children.length, imgs: el.querySelectorAll('img, svg, script, iframe').length }));
      return { chips, xss: window.__xss === undefined ? null : window.__xss, injected: document.querySelectorAll('#view-lobby img, #view-lobby iframe, #view-lobby script').length };
    });
    assert.equal(phoneChips.chips.length, 3);
    const xssChip = phoneChips.chips.find((c) => c.text.includes('<img'));
    assert.ok(xssChip, '手机玩家列表应出现截断 XSS 昵称');
    assert.equal(xssChip.text, expectedTrunc);
    assert.equal(xssChip.childEls, 0, '手机玩家昵称应为纯文本（无子元素）');
    assert.equal(xssChip.imgs, 0);
    assert.equal(phoneChips.injected, 0, '手机大厅不应出现注入的 img/iframe/script');
    assert.equal(phoneChips.xss, null, '手机端不应执行 XSS');
    await sleep(250);
    await phoneC.screenshot({ path: qaShotPath('xss-lobby-text-390x844.png') });
    await xssWs.close();
    await screen.waitForFunction(() => document.getElementById('joinCount').textContent.trim() === '2', null, { timeout: 3000 });
    const afterXss = await screen.evaluate(() => ({ joinCount: document.getElementById('joinCount').textContent.trim(), names: Array.from(document.querySelectorAll('.li-name')).map((e) => e.textContent.trim()) }));
    assert.equal(afterXss.joinCount, '2');
    assert.deepEqual(afterXss.names.slice(0, 2), ['手机甲', '小屏用户']);
    assert.equal(afterXss.names.some((t) => t.includes('<img')), false, 'XSS 玩家退出后昵称应移除');
    assert.deepEqual(sink.issues, [], `布局/XSS 用例出现页面错误: ${sink.issues.join(' | ')}`);
    assert.deepEqual(sink.external, [], `布局/XSS 用例出现非本源请求: ${sink.external.join(' | ')}`);
  } finally {
    try { if (xssWs) await xssWs.close(); } catch { /* ignore */ }
    await pool.closeAll();
    for (const c of contexts) { try { await c.close(); } catch { /* ignore */ } }
    await scrCtx.close().catch(() => null);
  }
}, { timeoutMs: 55000 });

// ===========================================================================
// 4. 模式可用性：HTTP 局域网（insecure）与权限被拒场景；tap 仍可完成短流程
// ===========================================================================
suite.test('模式可用性：HTTP 局域网来源（isSecureContext=false）→ #mode-shake 禁用+提示、tap 可用；DeviceMotion 权限被拒 → 保持 tap+提示且不发 player:mode；两台手机以 tap 完成短流程', async () => {
  const b = await getBrowser();
  const sink = makeIssueSink('t4');
  await forceLobby();
  const pool = makeWsPool();
  const contexts = [];
  try {
    const host = await pool.connect(WS);
    host.send({ type: 'screen:hello' });
    await host.waitState(() => true, { label: 'host hello' });
    // 局域网 HTTP 来源（真实 insecure 上下文）
    const info = JSON.parse((await rawRequest({ port, path: '/api/join-info' })).body);
    const lanHosts = (info.lanAddresses || []).map((a) => (typeof a === 'string' ? a : a && a.address)).filter((h) => h && !h.startsWith('127.'));
    let lanOrigin = null;
    for (const h of lanHosts) {
      try {
        const res = await fetch(`http://${h}:${port}/api/health`, { signal: AbortSignal.timeout(1200) });
        if (res.ok) { lanOrigin = `http://${h}:${port}`; break; }
      } catch (err) { /* 尝试下一个 */ }
    }
    assert.ok(lanOrigin, `局域网 HTTP 来源不可达，无法验证 insecure 上下文（候选: ${JSON.stringify(lanHosts)}）`);

    // ---- 手机 1：HTTP 局域网来源 ----
    const pi = await newMobilePage(b, { width: 390, height: 844 });
    contexts.push(pi.context);
    const phoneInsecure = pi.page;
    sink.attach(phoneInsecure, 'phoneInsecure', { allowOrigins: [lanOrigin] });
    await phoneInsecure.goto(`${lanOrigin}/play`, { waitUntil: 'domcontentloaded' });
    await waitView(phoneInsecure, 'join', 9000);
    assert.equal(await phoneInsecure.evaluate(() => window.isSecureContext), false, '局域网 HTTP 应为非安全上下文');
    await phoneInsecure.fill('#name-input', '局域网连点');
    await phoneInsecure.click('#btn-join');
    await waitView(phoneInsecure, 'lobby', 6000);
    await sleep(400);
    const inse = await phoneInsecure.evaluate(() => ({
      modeTag: document.getElementById('lobby-mode-tag').textContent.trim(),
      tapPressed: document.getElementById('mode-tap').getAttribute('aria-pressed'),
      shakePressed: document.getElementById('mode-shake').getAttribute('aria-pressed'),
      tapDisabled: document.getElementById('mode-tap').disabled,
      shakeDisabled: document.getElementById('mode-shake').disabled,
      shakeAria: document.getElementById('mode-shake').getAttribute('aria-disabled'),
      shakeTitle: document.getElementById('mode-shake').title,
      switchCls: document.getElementById('mode-switch').className,
      hint: document.getElementById('mode-hint').textContent.trim(), hintHidden: document.getElementById('mode-hint').hidden, hintKind: document.getElementById('mode-hint').dataset.kind,
      senseStatus: document.getElementById('sense-panel').dataset.status,
      senseText: document.getElementById('lobby-sense-status').textContent.trim(),
      senseBtnHidden: document.getElementById('lobby-sense-btn').hidden,
      notes: Array.from(document.querySelectorAll('[data-insecure]')).map((n) => ({ hidden: n.hidden, text: n.innerText.replace(/\n+/g, ' ').trim() })),
      chips: Array.from(document.querySelectorAll('#lobby-player-list li')).map((li) => li.querySelector('.player-chip-mode')?.textContent),
    }));
    assert.equal(inse.modeTag, '连点加速');
    assert.equal(inse.tapPressed, 'true'); assert.equal(inse.shakePressed, 'false');
    assert.equal(inse.tapDisabled, false, 'insecure 下 tap 仍可选择');
    assert.equal(inse.shakeDisabled, true, 'insecure 下 #mode-shake 应禁用');
    assert.equal(inse.shakeAria, 'true');
    assert.ok(inse.shakeTitle.includes('不支持摇一摇'), `禁用按钮 title: ${inse.shakeTitle}`);
    assert.equal(inse.switchCls.includes('is-locked'), false);
    assert.equal(inse.hintHidden, false);
    assert.ok(inse.hint.includes('不支持摇一摇') && inse.hint.includes('HTTPS'), `insecure 提示: ${inse.hint}`);
    assert.equal(inse.hintKind, 'error');
    assert.equal(inse.senseStatus, 'insecure');
    assert.ok(inse.senseText.includes('当前连接不支持体感'), `体感状态文案: ${inse.senseText}`);
    assert.equal(inse.senseBtnHidden, true);
    assert.equal(inse.notes.filter((n) => !n.hidden).length, 2, '应显示两处“当前连接不支持体感”提示');
    assert.ok(inse.notes.every((n) => !n.hidden ? (n.text.includes('体感') && n.text.includes('HTTPS')) : true), 'insecure 提示应说明改用 HTTPS 地址');
    assert.deepEqual(inse.chips, ['连点']);
    await assertNoOldWords(phoneInsecure, 'insecure lobby');
    const inSum0 = await sentSummary(phoneInsecure);
    await phoneInsecure.evaluate(() => document.getElementById('mode-shake').click());
    await sleep(250);
    const inSum1 = await sentSummary(phoneInsecure);
    assert.equal(inSum1.modeSends.length, inSum0.modeSends.length, '禁用的 #mode-shake 被点击不应发送 player:mode');
    const postClick = await phoneInsecure.evaluate(() => ({ modeTag: document.getElementById('lobby-mode-tag').textContent.trim(), tapPressed: document.getElementById('mode-tap').getAttribute('aria-pressed'), view: document.body.dataset.view }));
    assert.equal(postClick.modeTag, '连点加速'); assert.equal(postClick.tapPressed, 'true');
    await phoneInsecure.screenshot({ path: qaShotPath('phone-insecure-lobby-390x844.png') });

    // ---- 手机 2：模拟 iOS 权限被拒（DeviceMotionEvent.requestPermission → denied）----
    const denyInit = () => {
      if (window.DeviceMotionEvent) {
        Object.defineProperty(window.DeviceMotionEvent, 'requestPermission', { value: () => Promise.resolve('denied'), configurable: true });
      }
    };
    const pd = await newMobilePage(b, { width: 390, height: 844, init: denyInit });
    contexts.push(pd.context);
    const phoneDenied = pd.page;
    sink.attach(phoneDenied, 'phoneDenied');
    await phoneDenied.goto(`${BASE}/play`, { waitUntil: 'domcontentloaded' });
    await waitView(phoneDenied, 'join', 9000);
    await phoneDenied.fill('#name-input', '拒权连点');
    await phoneDenied.click('#btn-join');
    await waitView(phoneDenied, 'lobby', 6000);
    await sleep(350);
    const denyBefore = await phoneDenied.evaluate(() => ({
      senseStatus: document.getElementById('sense-panel').dataset.status,
      senseText: document.getElementById('lobby-sense-status').textContent.trim(),
      shakeDisabled: document.getElementById('mode-shake').disabled,
      hint: document.getElementById('mode-hint').textContent.trim(), hintHidden: document.getElementById('mode-hint').hidden,
      shakePressed: document.getElementById('mode-shake').getAttribute('aria-pressed'),
    }));
    assert.equal(denyBefore.senseStatus, 'prompt', 'mock 权限型浏览器加入大厅后应处于待授权状态');
    assert.equal(denyBefore.shakeDisabled, false);
    assert.equal(denyBefore.hintHidden, true);
    await phoneDenied.click('#mode-shake');
    await phoneDenied.waitForFunction(() => document.getElementById('sense-panel').dataset.status === 'denied', null, { timeout: 3000 });
    await sleep(250);
    const denyAfter = await phoneDenied.evaluate(() => ({
      modeTag: document.getElementById('lobby-mode-tag').textContent.trim(),
      tapPressed: document.getElementById('mode-tap').getAttribute('aria-pressed'),
      shakePressed: document.getElementById('mode-shake').getAttribute('aria-pressed'),
      shakeDisabled: document.getElementById('mode-shake').disabled,
      switchCls: document.getElementById('mode-switch').className,
      hint: document.getElementById('mode-hint').textContent.trim(), hintHidden: document.getElementById('mode-hint').hidden, hintKind: document.getElementById('mode-hint').dataset.kind,
      senseStatus: document.getElementById('sense-panel').dataset.status,
      senseText: document.getElementById('lobby-sense-status').textContent.trim(),
      senseTip: document.getElementById('lobby-sense-tip').textContent.trim(),
      senseBtnHidden: document.getElementById('lobby-sense-btn').hidden, senseBtnText: document.getElementById('lobby-sense-btn').textContent.trim(),
      toast: document.getElementById('toast').textContent.trim(),
      modeSends: window.__wsAll.filter((m) => m.type === 'player:mode').map((m) => m.mode),
      view: document.body.dataset.view,
    }));
    assert.equal(denyAfter.modeTag, '连点加速', '权限被拒后应保持连点模式');
    assert.equal(denyAfter.tapPressed, 'true');
    assert.equal(denyAfter.shakePressed, 'false');
    assert.equal(denyAfter.switchCls.includes('is-locked'), false);
    assert.equal(denyAfter.shakeDisabled, false, '权限被拒不是不可用环境，用户可再次授权');
    assert.equal(denyAfter.hintHidden, false);
    assert.ok(denyAfter.hint.includes('未获得体感权限'), `权限被拒提示: ${denyAfter.hint}`);
    assert.equal(denyAfter.hintKind, 'error');
    assert.equal(denyAfter.senseStatus, 'denied');
    assert.ok(denyAfter.senseText.includes('未获得体感权限'), `体感状态: ${denyAfter.senseText}`);
    assert.ok(denyAfter.senseTip.includes('重新授权'));
    assert.equal(denyAfter.senseBtnHidden, false);
    assert.equal(denyAfter.senseBtnText, '重新授权');
    assert.ok(denyAfter.toast.includes('未获得体感权限'), `toast 应提示未获得权限: ${denyAfter.toast}`);
    assert.deepEqual(denyAfter.modeSends, [], '权限被拒时不应发送 player:mode 切换到 shake');
    assert.equal(denyAfter.view, 'lobby');
    await phoneDenied.screenshot({ path: qaShotPath('phone-permission-denied-lobby-390x844.png') });

    const joined = await snapshotState(host);
    assert.equal(joined.players.length, 2);
    const pInsecure = joined.players.find((p) => p.name === '局域网连点');
    const pDenied = joined.players.find((p) => p.name === '拒权连点');
    assert.ok(pInsecure && pDenied);
    assert.deepEqual(joined.players.map((p) => p.mode), ['tap', 'tap'], '两台受限手机都应保持 tap 模式');
    assert.deepEqual(joined.players.map((p) => p.lane), [0, 1]);

    // ---- tap 短流程：两台受限手机仍可正常开赛/连点 ----
    const startMark = host.mark();
    host.send({ type: 'host:start' });
    const racing = await host.waitState((s) => s.phase === 'racing', { from: startMark, timeout: 6000, label: 'racing (insecure/denied)' });
    assert.equal(racing.state.closing, false);
    await waitView(phoneInsecure, 'race', 3000);
    await waitView(phoneDenied, 'race', 3000);
    await sleep(200);
    const raceUi = await Promise.all([
      phoneInsecure.evaluate(() => ({ view: document.body.dataset.view, viewMode: document.getElementById('view-race').dataset.mode, raceMode: document.getElementById('race-mode').textContent.trim(), tapHidden: document.getElementById('tap-zone').hidden, tapRateHidden: document.getElementById('race-tap-rate').hidden, name: document.getElementById('race-name').textContent.trim(), switchCls: document.getElementById('mode-switch').className, tapDisabled: document.getElementById('mode-tap').disabled, shakeDisabled: document.getElementById('mode-shake').disabled })),
      phoneDenied.evaluate(() => ({ view: document.body.dataset.view, viewMode: document.getElementById('view-race').dataset.mode, raceMode: document.getElementById('race-mode').textContent.trim(), tapHidden: document.getElementById('tap-zone').hidden, tapRateHidden: document.getElementById('race-tap-rate').hidden, name: document.getElementById('race-name').textContent.trim(), switchCls: document.getElementById('mode-switch').className, tapDisabled: document.getElementById('mode-tap').disabled, shakeDisabled: document.getElementById('mode-shake').disabled })),
    ]);
    for (const ui of raceUi) {
      assert.equal(ui.viewMode, 'tap'); assert.equal(ui.raceMode, '连点'); assert.equal(ui.tapHidden, false); assert.equal(ui.tapRateHidden, false);
      assert.equal(ui.switchCls.includes('is-locked'), true); assert.equal(ui.tapDisabled, true); assert.equal(ui.shakeDisabled, true);
    }
    assert.equal(raceUi[0].name, '局域网连点'); assert.equal(raceUi[1].name, '拒权连点');
    // 权限被拒的手机用连点泵加速（证明 tap 流程正常）；insecure 手机不操作
    await phoneDenied.evaluate(() => window.__qaTap.start(8, false));
    await sleep(1300);
    await phoneDenied.evaluate(() => window.__qaTap.stop());
    const denSum = await sentSummary(phoneDenied);
    assert.ok(denSum.events >= 6, `被拒权限手机 tap 应产生 events: ${denSum.events}`);
    assert.equal(denSum.modeSends.length, 0, '短流程中不应发送 player:mode');
    const tk = await waitUntil(() => { const t = host.latestTick(); if (!t || t.phase !== 'racing') return null; const p = tickPlayer(t, pDenied.id); return p && p.rate > 2 && p.distance > 1 ? t : null; }, { timeout: 2500, interval: 40, label: 'denied phone tap tick' });
    const dRow = tickPlayer(tk, pDenied.id); const iRow = tickPlayer(tk, pInsecure.id);
    assert.equal(dRow.mode, 'tap'); assert.ok(dRow.rate > 2 && dRow.rate <= 8.05, `被拒权限手机 tap rate 应>2: ${dRow.rate}`); assert.ok(dRow.speed > 0.2, `速度应上升: ${dRow.speed}`);
    assert.equal(dRow.finished, false); assert.equal(dRow.finishTimeMs, null);
    assert.equal(iRow.mode, 'tap'); assert.equal(iRow.rate, 0, 'insecure 手机未操作 rate 应为 0');
    assert.equal(iRow.distance, 0);
    const resetMark = host.mark();
    host.send({ type: 'host:reset' });
    await host.waitState((s) => s.phase === 'lobby', { from: resetMark, timeout: 2000 });
    await waitView(phoneInsecure, 'lobby', 3000);
    await waitView(phoneDenied, 'lobby', 3000);
    assert.deepEqual(sink.issues, [], `模式可用性用例出现页面错误: ${sink.issues.join(' | ')}`);
    assert.deepEqual(sink.external, [], `模式可用性用例出现非本源请求: ${sink.external.join(' | ')}`);
  } finally {
    await pool.closeAll();
    for (const c of contexts) { try { await c.close(); } catch { /* ignore */ } }
  }
}, { timeoutMs: 50000 });

// ===========================================================================
// 5. 键盘 / 长按 / 模式锁定 / 刷新恢复（tap + shake 各一台手机）
// ===========================================================================
suite.test('键盘与刷新恢复：tap 长按 pad 仅 +1、Space/J/F 各 +1、S 无效；shake 的 S 每次 1 个事件、Space/J/F 无效；racing 模式按钮禁用且直接发 player:mode → MODE_LOCKED；比赛中 tap/shake 各自 reload 后恢复 mode 并继续输入；host:reset 保留 mode', async () => {
  const b = await getBrowser();
  const sink = makeIssueSink('t5');
  await forceLobby();
  const pool = makeWsPool();
  const contexts = [];
  let phoneA = null; let phoneB = null;
  try {
    const host = await pool.connect(WS);
    host.send({ type: 'screen:hello' });
    await host.waitState(() => true, { label: 'host hello' });
    const pa = await newMobilePage(b, { width: 390, height: 844 });
    contexts.push(pa.context); phoneA = pa.page;
    sink.attach(phoneA, 'phoneA');
    await phoneA.goto(`${BASE}/play`, { waitUntil: 'domcontentloaded' });
    await waitView(phoneA, 'join', 9000);
    await phoneA.fill('#name-input', '键盘阿键');
    await phoneA.click('#btn-join');
    await waitView(phoneA, 'lobby', 6000);
    const pb = await newMobilePage(b, { width: 390, height: 844 });
    contexts.push(pb.context); phoneB = pb.page;
    sink.attach(phoneB, 'phoneB');
    await phoneB.goto(`${BASE}/play`, { waitUntil: 'domcontentloaded' });
    await waitView(phoneB, 'join', 9000);
    await phoneB.fill('#name-input', '摇摇阿摇');
    await phoneB.click('#btn-join');
    await waitView(phoneB, 'lobby', 6000);
    await phoneB.waitForFunction(() => document.getElementById('mode-shake').getAttribute('aria-pressed') === 'false', null, { timeout: 2000 });
    const joined0 = await snapshotState(host);
    assert.equal(joined0.players.length, 2);
    const pidA = joined0.players.find((p) => p.name === '键盘阿键').id;
    const pidB = joined0.players.find((p) => p.name === '摇摇阿摇').id;
    const modeMark = host.mark();
    await phoneB.click('#mode-shake');
    await phoneB.waitForFunction(() => document.getElementById('mode-shake').getAttribute('aria-pressed') === 'true', null, { timeout: 4000 });
    const modeMsg = await host.waitState((s) => byId(s.players, pidB)?.mode === 'shake', { from: modeMark, timeout: 2500, label: 'B mode shake' });
    assert.deepEqual(modeMsg.state.players.map((p) => p.mode), ['tap', 'shake']);

    // 开赛
    const startMark = host.mark();
    host.send({ type: 'host:start' });
    const racing = await host.waitState((s) => s.phase === 'racing', { from: startMark, timeout: 6000, label: 'racing' });
    const round = racing.state.round;
    await waitView(phoneA, 'race', 3000);
    await waitView(phoneB, 'race', 3000);
    await sleep(220);
    assert.equal(racing.state.closing, false);

    // ---- 小明（tap）：长按 pad 只 +1 事件，服务端 rate ≤1.34 / speed ≤0.2 ----
    const sumA0 = await sentSummary(phoneA);
    const press = await pressAt(phoneA, '#tap-left');
    await sleep(150);
    const sumA150 = await sentSummary(phoneA);
    assert.equal(sumA150.events - sumA0.events, 1, '长按 #tap-left 只应产生 1 个事件');
    await sleep(280);
    const holdTick = host.latestTick();
    const holdA = tickPlayer(holdTick, pidA);
    assert.equal(holdA.mode, 'tap');
    assert.ok(holdA.rate > 0 && holdA.rate <= 1.34, `长按期间服务端 rate 最多 1.33: ${holdA.rate}`);
    assert.ok(holdA.speed > 0 && holdA.speed <= 0.2, `长按期间速度应≤0.2: ${holdA.speed}`);
    const sumA430 = await sentSummary(phoneA);
    assert.equal(sumA430.events - sumA0.events, 1, '长按约 430ms 后仍应只有 1 个事件（长按不连发）');
    await sleep(350);
    const sumA780 = await sentSummary(phoneA);
    assert.equal(sumA780.events - sumA0.events, 1, '长按约 780ms 后仍应只有 1 个事件');
    await phoneA.mouse.up();
    await sleep(180);
    const sumAUp = await sentSummary(phoneA);
    assert.equal(sumAUp.events - sumA0.events, 1, '松手后不应补发事件');
    assert.ok(press.box.width > 100);

    // ---- 小明（tap）：Space/J/F 各 +1；S 不产生事件 ----
    await phoneA.evaluate(() => { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); });
    const sumKeys0 = await sentSummary(phoneA);
    for (const key of ['Space', 'j', 'f']) { await phoneA.keyboard.press(key); await sleep(90); }
    await sleep(180);
    const sumKeys1 = await sentSummary(phoneA);
    assert.equal(sumKeys1.events - sumKeys0.events, 3, 'tap 模式 Space/J/F 各按一次应各 +1 事件');
    const tapUi = await phoneA.evaluate(() => ({ text: document.getElementById('race-tap-rate').textContent.trim(), hidden: document.getElementById('race-tap-rate').hidden, viewMode: document.getElementById('view-race').dataset.mode, raceMode: document.getElementById('race-mode').textContent.trim() }));
    assert.equal(tapUi.viewMode, 'tap'); assert.equal(tapUi.raceMode, '连点'); assert.equal(tapUi.hidden, false);
    assert.ok(parseFloat(tapUi.text) > 0, `tap 模式实时手速应>0: ${tapUi.text}`);
    const tapTick = await waitUntil(() => { const t = host.latestTick(); if (!t || t.phase !== 'racing') return null; const p = tickPlayer(t, pidA); return p && p.rate > 2.5 ? t : null; }, { timeout: 2500, interval: 40, label: 'tap keyboard tick' });
    const tapRow = tickPlayer(tapTick, pidA);
    assert.equal(tapRow.mode, 'tap');
    assert.ok(tapRow.rate > 2.5 && tapRow.rate <= 8.05, `tap 键盘事件计入后服务端 rate 应明显上升: ${tapRow.rate}`);
    assert.ok(tapRow.speed > 0.1, `tap 键盘应产生加速: ${tapRow.speed}`);
    assert.equal(tapRow.finished, false); assert.equal(tapRow.finishTimeMs, null);
    // tap 模式下按 S：不应产生任何事件/service rate 不受影响
    for (let i = 0; i < 3; i += 1) { await phoneA.keyboard.press('s'); await sleep(110); }
    await sleep(300);
    const sumS1 = await sentSummary(phoneA);
    assert.equal(sumS1.events - sumKeys1.events, 0, 'tap 模式按 S 不应产生事件');

    // ---- 小红（shake）：Space/J/F 不产生事件；S 每次 +1 ----
    await phoneB.evaluate(() => { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); });
    const sumB0 = await sentSummary(phoneB);
    for (const key of ['Space', 'j', 'f']) { await phoneB.keyboard.press(key); await sleep(90); }
    await sleep(200);
    const sumBKeys = await sentSummary(phoneB);
    assert.equal(sumBKeys.events - sumB0.events, 0, 'shake 模式 Space/J/F 不应产生事件');
    for (let i = 0; i < 3; i += 1) { await phoneB.keyboard.press('s'); await sleep(360); }
    await sleep(250);
    const sumBS = await sentSummary(phoneB);
    assert.equal(sumBS.events - sumB0.events, 3, 'shake 模式 S 每次应计 1 个事件');
    const shakeTick = await waitUntil(() => { const t = host.latestTick(); if (!t || t.phase !== 'racing') return null; const p = tickPlayer(t, pidB); return p && p.rate > 0.5 ? t : null; }, { timeout: 2500, interval: 40, label: 'shake S tick' });
    const shakeRow = tickPlayer(shakeTick, pidB);
    assert.equal(shakeRow.mode, 'shake');
    assert.ok(shakeRow.rate > 0.5 && shakeRow.rate <= 6.05, `shake S 后服务端 rate 应在 0.5..6: ${shakeRow.rate}`);
    assert.ok(shakeRow.speed > 0.02, `shake S 后速度应开始上升: ${shakeRow.speed}`);
    const bUi = await phoneB.evaluate(() => ({ viewMode: document.getElementById('view-race').dataset.mode, raceMode: document.getElementById('race-mode').textContent.trim(), tapHidden: document.getElementById('tap-zone').hidden, shakeHidden: document.getElementById('shake-zone').hidden, tapRateHidden: document.getElementById('race-tap-rate').hidden, tapRate: document.getElementById('race-tap-rate').textContent.trim(), hasRateNumber: /\d+(\.\d+)?\s*次\/秒/.test(document.getElementById('view-race').innerText) }));
    assert.equal(bUi.viewMode, 'shake'); assert.equal(bUi.raceMode, '摇一摇'); assert.equal(bUi.tapHidden, true); assert.equal(bUi.shakeHidden, false); assert.equal(bUi.tapRateHidden, true); assert.equal(bUi.tapRate, '');
    assert.equal(bUi.hasRateNumber, false, 'shake 模式比赛视图不应显示频率数字');

    // ---- racing 模式锁定：UI 禁用 + 直接 player:mode → MODE_LOCKED ----
    const lockUiB = await phoneB.evaluate(() => ({ locked: document.getElementById('mode-switch').classList.contains('is-locked'), tapDisabled: document.getElementById('mode-tap').disabled, shakeDisabled: document.getElementById('mode-shake').disabled }));
    assert.ok(lockUiB.locked && lockUiB.tapDisabled && lockUiB.shakeDisabled, 'racing 中模式按钮应禁用');
    const bModeBefore = (await sentSummary(phoneB)).modeSends.length;
    await phoneB.evaluate(() => { document.getElementById('mode-tap').click(); document.getElementById('mode-shake').click(); });
    await sleep(200);
    assert.equal((await sentSummary(phoneB)).modeSends.length, bModeBefore, '禁用按钮点击不应发送 player:mode');
    await phoneB.evaluate(() => window.__qaSendRaw({ type: 'player:mode', mode: 'tap' }));
    await waitToast(phoneB, '不能切换加速方式', 2500);
    await phoneA.evaluate(() => window.__qaSendRaw({ type: 'player:mode', mode: 'shake' }));
    await waitToast(phoneA, '不能切换加速方式', 2500);
    const lockSnap = await snapshotState(host);
    assert.equal(lockSnap.phase, 'racing');
    assert.equal(byId(lockSnap.players, pidA).mode, 'tap'); assert.equal(byId(lockSnap.players, pidB).mode, 'shake');

    // ---- 小明（tap）比赛中 reload：恢复 tap 身份与界面，继续连点 ----
    await phoneA.reload({ waitUntil: 'domcontentloaded' });
    await waitView(phoneA, 'race', 8000);
    await phoneA.waitForFunction(() => document.getElementById('race-name').textContent.trim() === '键盘阿键', null, { timeout: 3500 });
    await sleep(280);
    const aReload = await phoneA.evaluate(() => ({
      view: document.body.dataset.view, viewMode: document.getElementById('view-race').dataset.mode, raceMode: document.getElementById('race-mode').textContent.trim(),
      tapHidden: document.getElementById('tap-zone').hidden, tapRateHidden: document.getElementById('race-tap-rate').hidden,
      countdownHidden: document.getElementById('countdown-overlay').hidden, finishHidden: document.getElementById('finish-overlay').hidden,
      switchCls: document.getElementById('mode-switch').className, tapDisabled: document.getElementById('mode-tap').disabled, shakeDisabled: document.getElementById('mode-shake').disabled,
      modeTag: document.getElementById('lobby-mode-tag').textContent.trim(), modeSends: window.__wsAll.filter((m) => m.type === 'player:mode').map((m) => m.mode),
      name: document.getElementById('race-name').textContent.trim(),
    }));
    assert.equal(aReload.view, 'race');
    assert.equal(aReload.name, '键盘阿键');
    assert.equal(aReload.viewMode, 'tap', 'reload 后 tap 手机应恢复 tap 模式');
    assert.equal(aReload.raceMode, '连点');
    assert.equal(aReload.tapHidden, false); assert.equal(aReload.tapRateHidden, false);
    assert.equal(aReload.countdownHidden, true); assert.equal(aReload.finishHidden, true);
    assert.equal(aReload.switchCls.includes('is-locked'), true); assert.equal(aReload.tapDisabled, true); assert.equal(aReload.shakeDisabled, true);
    assert.equal(aReload.modeTag, '连点加速');
    assert.deepEqual(aReload.modeSends, [], 'reload 恢复身份不应重新发送 player:mode');
    const stReloadA = await snapshotState(host);
    assert.equal(byId(stReloadA.players, pidA).connected, true);
    assert.equal(byId(stReloadA.players, pidA).mode, 'tap');
    assert.equal(byId(stReloadA.players, pidA).name, '键盘阿键');
    assert.equal(stReloadA.players.length, 2, 'reload 重连不应产生重复玩家');
    await phoneA.keyboard.press('Space');
    await sleep(220);
    const aRelSum1 = await sentSummary(phoneA);
    assert.equal(aRelSum1.events, 1, 'reload 后 tap 模式 Space 仍应计 1 个事件');
    await phoneA.evaluate(() => window.__qaTap.start(8, false));
    await sleep(850);
    await phoneA.evaluate(() => window.__qaTap.stop());
    await sleep(280);
    const aRelSum2 = await sentSummary(phoneA);
    assert.ok(aRelSum2.events >= 1 + 4, `reload 后 tap 连点泵应继续产生事件: ${aRelSum2.events}`);
    const aRelTick = await waitUntil(() => { const t = host.latestTick(); if (!t || t.phase !== 'racing') return null; const p = tickPlayer(t, pidA); return p && p.rate > 2 && p.speed > 0.2 ? t : null; }, { timeout: 2500, interval: 40, label: 'tap after reload tick' });
    const aRelRow = tickPlayer(aRelTick, pidA);
    assert.equal(aRelRow.mode, 'tap'); assert.ok(aRelRow.rate > 2 && aRelRow.rate <= 8.05, `reload 后 tap rate 应恢复: ${aRelRow.rate}`);
    assert.ok(aRelRow.speed > 0.2, `reload 后 tap 速度应恢复: ${aRelRow.speed}`);
    await assertNoOldWords(phoneA, 'tap reload');

    // ---- 小红（shake）比赛中 reload：恢复 shake 模式与界面，S 继续生效 ----
    await phoneB.reload({ waitUntil: 'domcontentloaded' });
    await waitView(phoneB, 'race', 8000);
    await phoneB.waitForFunction(() => document.getElementById('race-name').textContent.trim() === '摇摇阿摇', null, { timeout: 3500 });
    await sleep(280);
    const bReload = await phoneB.evaluate(() => ({
      view: document.body.dataset.view, viewMode: document.getElementById('view-race').dataset.mode, raceMode: document.getElementById('race-mode').textContent.trim(),
      tapHidden: document.getElementById('tap-zone').hidden, shakeHidden: document.getElementById('shake-zone').hidden, tapRateHidden: document.getElementById('race-tap-rate').hidden, tapRate: document.getElementById('race-tap-rate').textContent.trim(),
      countdownHidden: document.getElementById('countdown-overlay').hidden, canvasVisible: Array.from(document.querySelectorAll('#view-race canvas')).filter((c) => c.getClientRects().length > 0).length,
      hasRateNumber: /\d+(\.\d+)?\s*次\/秒/.test(document.getElementById('view-race').innerText),
      switchCls: document.getElementById('mode-switch').className, tapDisabled: document.getElementById('mode-tap').disabled, shakeDisabled: document.getElementById('mode-shake').disabled,
      modeTag: document.getElementById('lobby-mode-tag').textContent.trim(), modeSends: window.__wsAll.filter((m) => m.type === 'player:mode').map((m) => m.mode),
      name: document.getElementById('race-name').textContent.trim(),
    }));
    assert.equal(bReload.view, 'race');
    assert.equal(bReload.name, '摇摇阿摇');
    assert.equal(bReload.viewMode, 'shake', 'reload 后 shake 手机应恢复 shake 模式');
    assert.equal(bReload.raceMode, '摇一摇');
    assert.equal(bReload.tapHidden, true); assert.equal(bReload.shakeHidden, false);
    assert.equal(bReload.tapRateHidden, true); assert.equal(bReload.tapRate, '');
    assert.equal(bReload.countdownHidden, true); assert.equal(bReload.hasRateNumber, false); assert.equal(bReload.canvasVisible, 0);
    assert.equal(bReload.switchCls.includes('is-locked'), true); assert.equal(bReload.tapDisabled, true); assert.equal(bReload.shakeDisabled, true);
    assert.equal(bReload.modeTag, '摇一摇加速');
    assert.deepEqual(bReload.modeSends, []);
    const stReloadB = await snapshotState(host);
    assert.equal(byId(stReloadB.players, pidB).connected, true);
    assert.equal(byId(stReloadB.players, pidB).mode, 'shake');
    assert.equal(byId(stReloadB.players, pidB).name, '摇摇阿摇');
    assert.equal(stReloadB.players.length, 2);
    assert.equal(byId(stReloadB.players, pidA).mode, 'tap');
    const bRelSum0 = await sentSummary(phoneB);
    await phoneB.keyboard.press('s');
    await sleep(180);
    await phoneB.keyboard.press('s');
    await sleep(320);
    const bRelSum1 = await sentSummary(phoneB);
    assert.equal(bRelSum1.events - bRelSum0.events, 2, 'reload 后 shake 模式 S 仍应每次计 1 个事件');
    const bRelTick = await waitUntil(() => { const t = host.latestTick(); if (!t || t.phase !== 'racing') return null; const p = tickPlayer(t, pidB); return p && p.rate > 0.5 ? t : null; }, { timeout: 2500, interval: 40, label: 'shake after reload tick' });
    const bRelRow = tickPlayer(bRelTick, pidB);
    assert.equal(bRelRow.mode, 'shake'); assert.ok(bRelRow.rate > 0.5 && bRelRow.rate <= 6.05, `reload 后 shake rate 应恢复: ${bRelRow.rate}`);

    // ---- host:reset：回大厅，两台手机仍已加入并保留各自 mode ----
    const resetMark = host.mark();
    host.send({ type: 'host:reset' });
    const lobby = await host.waitState((s) => s.phase === 'lobby', { from: resetMark, timeout: 2500, label: 'reset to lobby' });
    assert.equal(lobby.state.round, round);
    assert.deepEqual(lobby.state.players.map((p) => p.id), [pidA, pidB]);
    assert.deepEqual(lobby.state.players.map((p) => p.mode), ['tap', 'shake'], 'host:reset 后两台手机 mode 保留');
    await waitView(phoneA, 'lobby', 3500);
    await waitView(phoneB, 'lobby', 3500);
    await sleep(350);
    const la = await phoneA.evaluate(() => ({ view: document.body.dataset.view, modeTag: document.getElementById('lobby-mode-tag').textContent.trim(), tap: document.getElementById('mode-tap').getAttribute('aria-pressed'), shake: document.getElementById('mode-shake').getAttribute('aria-pressed'), tapDisabled: document.getElementById('mode-tap').disabled, shakeDisabled: document.getElementById('mode-shake').disabled, switchCls: document.getElementById('mode-switch').className, name: document.getElementById('lobby-name').textContent.trim() }));
    assert.equal(la.view, 'lobby'); assert.equal(la.name, '键盘阿键');
    assert.equal(la.modeTag, '连点加速'); assert.equal(la.tap, 'true'); assert.equal(la.shake, 'false');
    assert.equal(la.tapDisabled, false); assert.equal(la.shakeDisabled, false); assert.equal(la.switchCls.includes('is-locked'), false);
    const lb = await phoneB.evaluate(() => ({ view: document.body.dataset.view, modeTag: document.getElementById('lobby-mode-tag').textContent.trim(), tap: document.getElementById('mode-tap').getAttribute('aria-pressed'), shake: document.getElementById('mode-shake').getAttribute('aria-pressed'), tapDisabled: document.getElementById('mode-tap').disabled, shakeDisabled: document.getElementById('mode-shake').disabled, switchCls: document.getElementById('mode-switch').className, name: document.getElementById('lobby-name').textContent.trim() }));
    assert.equal(lb.view, 'lobby'); assert.equal(lb.name, '摇摇阿摇');
    assert.equal(lb.modeTag, '摇一摇加速'); assert.equal(lb.tap, 'false'); assert.equal(lb.shake, 'true');
    assert.equal(lb.tapDisabled, false); assert.equal(lb.shakeDisabled, false); assert.equal(lb.switchCls.includes('is-locked'), false);
    await assertNoOldWords(phoneA, '键盘用例 lobby(tap)');
    await assertNoOldWords(phoneB, '键盘用例 lobby(shake)');
    assertMobileNoHorizontalOverflow(await mobileMetrics(phoneA), '键盘用例 390×844(tap)');
    assertMobileNoHorizontalOverflow(await mobileMetrics(phoneB), '键盘用例 390×844(shake)');
    assert.deepEqual(sink.issues, [], `键盘/刷新用例出现页面错误: ${sink.issues.join(' | ')}`);
    assert.deepEqual(sink.external, [], `键盘/刷新用例出现非本源请求: ${sink.external.join(' | ')}`);
  } finally {
    try { if (phoneA) await phoneA.evaluate(() => { window.__qaTap && window.__qaTap.stop(); window.__qaMotion && window.__qaMotion.stop(); }).catch(() => null); } catch { /* ignore */ }
    try { if (phoneB) await phoneB.evaluate(() => { window.__qaTap && window.__qaTap.stop(); window.__qaMotion && window.__qaMotion.stop(); }).catch(() => null); } catch { /* ignore */ }
    await pool.closeAll();
    for (const c of contexts) { try { await c.close(); } catch { /* ignore */ } }
  }
}, { timeoutMs: 55000 });

// ===========================================================================
const summary = await suite.run();
if (browser && !browserClosed) { browserClosed = true; try { await browser.close(); } catch { /* ignore */ } }
try { await srv.stop(); } catch { /* ignore */ }
process.exitCode = summary.failed > 0 ? 1 : 0;
