// tests/helpers/client.mjs — WebSocket 测试客户端：缓冲所有消息，支持等待满足条件的消息
import WebSocket from 'ws';

export function wsUrl(port, { https = false, path = '/ws', host = '127.0.0.1' } = {}) {
  return `${https ? 'wss' : 'ws'}://${host}:${port}${path}`;
}

export class TestClient {
  constructor(url, options = {}) {
    this.url = url;
    this.messages = [];
    this.waiters = [];
    this.closed = false;
    this.closeInfo = null;
    this.lastError = null;
    this.openedAt = null;
    const wsOptions = { handshakeTimeout: 4000, rejectUnauthorized: false, ...options };
    this.ws = new WebSocket(url, wsOptions);

    this.closePromise = new Promise((resolve) => {
      this.ws.on('close', (code, reason) => {
        this.closed = true;
        this.closeInfo = { code, reason: reason ? reason.toString() : '', at: Date.now() };
        const pending = this.waiters.splice(0);
        for (const w of pending) {
          clearTimeout(w.timer);
          w.reject(new Error(`socket closed before ${w.label} (code=${code}, reason=${this.closeInfo.reason || '-'})`));
        }
        resolve(this.closeInfo);
      });
    });

    this.opened = new Promise((resolve, reject) => {
      this.ws.once('open', () => {
        this.openedAt = Date.now();
        resolve(this);
      });
      this.ws.once('error', (err) => {
        this.lastError = err;
        reject(err);
      });
    });
    // 打开后的 error 不能变成未捕获异常
    this.ws.on('error', (err) => {
      this.lastError = err;
    });

    this.ws.on('message', (data, isBinary) => {
      const text = data.toString('utf8');
      let msg;
      try {
        msg = JSON.parse(text);
      } catch {
        msg = { type: '__unparsed__', raw: text };
      }
      Object.defineProperty(msg, '_recvAt', { value: Date.now(), enumerable: false });
      this._push(msg);
    });
  }

  static async connect(url, options = {}) {
    const client = new TestClient(url, options);
    await client.opened;
    return client;
  }

  _push(msg) {
    const idx = this.messages.length;
    this.messages.push(msg);
    if (this.waiters.length === 0) return;
    const remaining = [];
    for (const w of this.waiters) {
      if (idx >= w.from && w.pred(msg)) {
        clearTimeout(w.timer);
        w.resolve(msg);
      } else {
        remaining.push(w);
      }
    }
    this.waiters = remaining;
  }

  mark() {
    return this.messages.length;
  }

  isOpen() {
    return this.ws.readyState === WebSocket.OPEN;
  }

  send(obj) {
    const raw = typeof obj === 'string' ? obj : JSON.stringify(obj);
    this.ws.send(raw);
  }

  sendSilent(obj) {
    // 高频发送场景：忽略 socket 背压期间的同步异常（例如连接刚好关闭）
    try {
      this.send(obj);
      return true;
    } catch {
      return false;
    }
  }

  waitFor(pred, { timeout = 3000, from = 0, label = 'message' } = {}) {
    const existing = this.messages.slice(from).find(pred);
    if (existing) return Promise.resolve(existing);
    if (this.closed) {
      const info = this.closeInfo;
      return Promise.reject(new Error(`socket already closed before ${label} (code=${info && info.code})`));
    }
    return new Promise((resolve, reject) => {
      const waiter = { pred, from, label, resolve, reject, timer: null };
      waiter.timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w !== waiter);
        const tail = this.messages.slice(-6).map((m) => (m.type === 'state' ? `state:${m.state && m.state.phase}` : m.type === 'error' ? `error:${m.code}` : m.type));
        reject(new Error(`timeout waiting for ${label} after ${timeout}ms (from=${from}, total=${this.messages.length}, tail=[${tail.join(', ')}])`));
      }, timeout);
      this.waiters.push(waiter);
    });
  }

  waitType(type, { timeout = 3000, from = 0 } = {}) {
    return this.waitFor((m) => m.type === type, { timeout, from, label: `type=${type}` });
  }

  waitState(pred, { timeout = 3000, from = 0, label = 'state' } = {}) {
    return this.waitFor((m) => m.type === 'state' && (!pred || pred(m.state, m)), { timeout, from, label });
  }

  waitTick(pred, { timeout = 3000, from = 0, label = 'tick' } = {}) {
    return this.waitFor((m) => m.type === 'tick' && (!pred || pred(m, m.players || [])), { timeout, from, label });
  }

  waitError(code, { timeout = 3000, from = 0 } = {}) {
    return this.waitFor((m) => m.type === 'error' && (!code || m.code === code), { timeout, from, label: `error=${code || '*'}` });
  }

  waitJoined({ timeout = 3000, from = 0 } = {}) {
    return this.waitFor((m) => m.type === 'player:joined' || m.type === 'error', { timeout, from, label: 'player:joined' });
  }

  latestTick() {
    for (let i = this.messages.length - 1; i >= 0; i -= 1) {
      if (this.messages[i].type === 'tick') return this.messages[i];
    }
    return null;
  }

  ticks(from = 0, to = Infinity) {
    return this.messages.slice(from, to).filter((m) => m.type === 'tick');
  }

  states(from = 0, to = Infinity) {
    return this.messages.slice(from, to).filter((m) => m.type === 'state');
  }

  async waitClosed(timeout = 3000) {
    if (this.closed) return this.closeInfo;
    return Promise.race([
      this.closePromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error(`socket did not close within ${timeout}ms`)), timeout)),
    ]);
  }

  async close() {
    if (this.ws.readyState === WebSocket.CLOSED) return this.closeInfo;
    if (this.ws.readyState === WebSocket.CONNECTING) {
      try { this.ws.terminate(); } catch { /* ignore */ }
      return this.waitClosed(2000).catch(() => null);
    }
    try { this.ws.close(); } catch { /* ignore */ }
    try { return await this.waitClosed(1500); } catch {
      try { this.ws.terminate(); } catch { /* ignore */ }
      return this.waitClosed(1000).catch(() => null);
    }
  }

  async terminate() {
    try { this.ws.terminate(); } catch { /* ignore */ }
    try { return await this.waitClosed(1500); } catch { return null; }
  }
}

export async function closeAll(clients) {
  const list = clients.flat(Infinity).filter(Boolean);
  await Promise.all(list.map((c) => c.close().catch(() => null)));
}