// tests/helpers/harness.mjs — 轻量测试框架：顺序执行、逐条计时、汇总 RESULT 行供 run-all 解析

const colorEnabled = !process.env.NO_COLOR;
const paint = (code, text) => (colorEnabled ? `\x1b[${code}m${text}\x1b[0m` : text);

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function waitUntil(check, { timeout = 3000, interval = 25, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  let lastErr = null;
  for (;;) {
    try {
      const value = await check();
      if (value) return value;
      lastErr = null;
    } catch (err) {
      lastErr = err;
    }
    if (Date.now() >= deadline) {
      const suffix = lastErr ? ` (last error: ${lastErr.message})` : '';
      throw new Error(`waitUntil timeout after ${timeout}ms: ${label}${suffix}`);
    }
    await sleep(interval);
  }
}

export function createSuite(name) {
  const tests = [];
  return {
    name,
    test(title, fn, options = {}) {
      tests.push({ title, fn, timeoutMs: options.timeoutMs ?? 90000 });
    },
    async run() {
      const startedAt = Date.now();
      let passed = 0;
      let failed = 0;
      console.log('');
      console.log(paint('1;36', `=== ${name} ===`));
      for (let i = 0; i < tests.length; i += 1) {
        const t = tests[i];
        const t0 = Date.now();
        let timer = null;
        try {
          await Promise.race([
            Promise.resolve().then(t.fn),
            new Promise((_, reject) => {
              timer = setTimeout(() => reject(new Error(`test backstop timeout after ${t.timeoutMs}ms`)), t.timeoutMs);
            }),
          ]);
          clearTimeout(timer);
          passed += 1;
          console.log(paint('32', '  PASS') + `  ${String(i + 1).padStart(2, '0')} ${t.title} ` + paint('2', `(${Date.now() - t0}ms)`));
        } catch (err) {
          clearTimeout(timer);
          failed += 1;
          console.log(paint('31', '  FAIL') + `  ${String(i + 1).padStart(2, '0')} ${t.title} ` + paint('2', `(${Date.now() - t0}ms)`));
          const detail = err && err.stack ? err.stack : String(err);
          console.log(
            detail
              .split('\n')
              .slice(0, 16)
              .map((line) => '        ' + line)
              .join('\n')
          );
        }
      }
      const durationMs = Date.now() - startedAt;
      const summary = { suite: name, passed, failed, total: tests.length, durationMs };
      console.log('');
      console.log(`RESULT ${JSON.stringify(summary)}`);
      return summary;
    },
  };
}

export function installSignalCleanup(cleanup) {
  let done = false;
  const run = async (signal) => {
    if (done) return;
    done = true;
    try {
      await Promise.race([cleanup(), sleep(1500)]);
    } catch {
      /* ignore */
    }
    process.exit(signal === 'SIGINT' ? 130 : 143);
  };
  process.on('SIGINT', () => void run('SIGINT'));
  process.on('SIGTERM', () => void run('SIGTERM'));
  process.on('SIGHUP', () => void run('SIGHUP'));
}