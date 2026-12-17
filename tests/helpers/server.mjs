// tests/helpers/server.mjs — 启动 / 健康检查 / 清理真实的 server.js 子进程
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rawRequest } from './http.mjs';
import { sleep } from './harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '..', '..');
export const SERVER_ENTRY = path.join(ROOT, 'server.js');

export function makeTempDir(prefix) {
  const dir = path.join(os.tmpdir(), 'shake-rush-qa', `${prefix}-${process.pid}-${Date.now()}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function removeDirSafe(dir) {
  if (!dir) return;
  const base = path.join(os.tmpdir(), 'shake-rush-qa');
  const resolved = path.resolve(dir);
  if (!resolved.startsWith(base + path.sep)) return; // 只清理自己创建的临时目录
  try {
    fs.rmSync(resolved, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}

export async function fetchHealth(port, { protocol = 'http:', timeout = 1500 } = {}) {
  try {
    const res = await rawRequest({ protocol, port, path: '/api/health', timeout });
    if (res.status !== 200) return null;
    return JSON.parse(res.body);
  } catch {
    return null;
  }
}

export async function startServer({
  name = 'server',
  port,
  httpsPort = null,
  noHttps = false,
  certDir = null,
  publicHost = null,
  publicUrl = null,
  extraEnv = {},
  healthTimeoutMs = 30000,
  quiet = true,
} = {}) {
  const env = { ...process.env };
  env.PORT = String(port);
  if (noHttps) {
    env.NO_HTTPS = '1';
  } else {
    delete env.NO_HTTPS;
    env.HTTPS_PORT = String(httpsPort);
  }
  if (certDir) env.CERT_DIR = certDir;
  else delete env.CERT_DIR;
  if (publicHost) env.PUBLIC_HOST = publicHost;
  else delete env.PUBLIC_HOST;
  if (publicUrl) env.PUBLIC_URL = publicUrl;
  else delete env.PUBLIC_URL;
  delete env.NODE_OPTIONS;
  Object.assign(env, extraEnv);

  const child = spawn(process.execPath, [SERVER_ENTRY], {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let logs = '';
  child.stdout.on('data', (d) => {
    logs += d.toString('utf8');
  });
  child.stderr.on('data', (d) => {
    logs += d.toString('utf8');
  });
  let exitInfo = null;
  child.on('exit', (code, signal) => {
    exitInfo = { code, signal, at: Date.now() };
  });

  const startedAt = Date.now();
  const deadline = startedAt + healthTimeoutMs;
  let health = null;
  let lastErr = null;
  while (Date.now() < deadline) {
    if (exitInfo) {
      throw new Error(`[${name}] server exited early (code=${exitInfo.code}, signal=${exitInfo.signal}). Logs:\n${logs}`);
    }
    try {
      const res = await rawRequest({ port, path: '/api/health', timeout: 1000 });
      if (res.status === 200) {
        const json = JSON.parse(res.body);
        if (json.ok && json.joinUrl && (noHttps || json.httpsEnabled === true)) {
          health = json;
          break;
        }
        lastErr = new Error('health not ready: ' + res.body);
      } else {
        lastErr = new Error('health status ' + res.status);
      }
    } catch (err) {
      lastErr = err;
    }
    await sleep(60);
  }
  if (!health) {
    try { child.kill(); } catch { /* ignore */ }
    throw new Error(`[${name}] server did not become healthy within ${healthTimeoutMs}ms (${lastErr && lastErr.message}). Logs:\n${logs}`);
  }

  let stopped = false;
  const waitExit = (ms) => {
    if (exitInfo) return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), ms);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve(true);
      });
    });
  };
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    if (exitInfo) return;
    try {
      child.kill();
    } catch {
      /* ignore */
    }
    if (await waitExit(2500)) return;
    try {
      if (process.platform === 'win32') {
        spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      } else {
        child.kill('SIGKILL');
      }
    } catch {
      /* ignore */
    }
    await waitExit(1500);
  };

  if (!quiet) console.log(`[${name}] started on http=${port}` + (httpsPort && !noHttps ? ` https=${httpsPort}` : ''));
  return {
    name,
    port,
    httpsPort: noHttps ? null : httpsPort,
    noHttps,
    child,
    health,
    get logs() { return logs; },
    get exited() { return !!exitInfo; },
    get exitInfo() { return exitInfo; },
    stop,
  };
}