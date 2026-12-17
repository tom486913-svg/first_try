// tests/run-all.mjs — 串行运行 protocol 与 e2e 两套自动化验收，汇总结果；任一失败则退出码非 0
// 用法：node tests/run-all.mjs [protocol] [e2e]      （不带参数 = 两套都跑）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const QA_DIR = path.join(ROOT, 'test-results', 'qa');
fs.mkdirSync(QA_DIR, { recursive: true });

const SUITES = [
  { id: 'protocol', file: 'protocol.test.mjs', label: '协议/服务端' },
  { id: 'e2e', file: 'e2e.test.mjs', label: '真实浏览器E2E' },
];
const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h')) {
  console.log('用法: node tests/run-all.mjs [protocol] [e2e]');
  console.log('  protocol  仅运行 tests/protocol.test.mjs');
  console.log('  e2e       仅运行 tests/e2e.test.mjs');
  console.log('  无参数    串行运行两套并汇总');
  process.exit(0);
}
const wanted = argv.filter((a) => !a.startsWith('-'));
const selected = wanted.length ? SUITES.filter((s) => wanted.includes(s.id) || wanted.includes(s.file)) : SUITES;
if (selected.length === 0 || wanted.some((w) => !SUITES.some((s) => s.id === w || s.file === w))) {
  console.error('未知的测试套件参数：' + wanted.join(' '));
  console.error('用法: node tests/run-all.mjs [protocol] [e2e]');
  process.exit(2);
}

function runSuite(s) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const logRel = `test-results/qa/${s.id}.log`;
    const logAbs = path.join(ROOT, 'test-results', 'qa', `${s.id}.log`);
    const out = fs.createWriteStream(logAbs, { encoding: 'utf8' });
    const child = spawn(process.execPath, [path.join(HERE, s.file)], {
      cwd: ROOT,
      env: { ...process.env, NO_COLOR: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let buffer = '';
    let tail = '';
    const onData = (chunk) => {
      const text = chunk.toString('utf8');
      process.stdout.write(text);
      out.write(text);
      buffer += text;
      tail = (tail + text).slice(-6000);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', (err) => {
      const text = `[run-all] 启动 ${s.file} 失败: ${err.message}\n`;
      process.stdout.write(text);
      out.write(text);
      out.end();
      resolve({ ...s, code: -1, signal: null, summary: null, durationMs: Date.now() - startedAt, logRel, tail });
    });
    child.on('close', (code, signal) => {
      out.end();
      let summary = null;
      const matches = [...buffer.matchAll(/^RESULT (\{.*\})\s*$/gm)];
      if (matches.length) {
        try { summary = JSON.parse(matches[matches.length - 1][1]); } catch { summary = null; }
      }
      resolve({ ...s, code, signal, summary, durationMs: Date.now() - startedAt, logRel, tail });
    });
  });
}

const allStart = Date.now();
console.log('Shake Rush 自动化验收：' + selected.map((s) => s.label).join(' → ') + '（串行）');
const results = [];
for (const s of selected) {
  console.log(`\n========== 运行 ${s.label}（tests/${s.file}，独立端口，自起自停服务端） ==========`);
  const r = await runSuite(s);
  results.push(r);
}

console.log('\n================ 测试汇总 ================');
let passed = 0, failed = 0, total = 0, allOk = true;
for (const r of results) {
  const sm = r.summary;
  const p = sm ? sm.passed : 0;
  const f = sm ? sm.failed : 0;
  const t = sm ? sm.total : 0;
  const ok = r.code === 0 && !!sm && sm.failed === 0 && sm.passed === sm.total;
  if (!ok) allOk = false;
  passed += p; failed += f; total += t;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${r.label}：通过 ${p} / 失败 ${f} / 共 ${t}，耗时 ${(r.durationMs / 1000).toFixed(1)}s，退出码 ${r.code}，日志 ${r.logRel}`);
  if (!sm) {
    console.log('  [run-all] 未解析到 RESULT 行，进程可能异常退出；日志尾部：');
    console.log(r.tail.split('\n').slice(-14).map((l) => '    ' + l).join('\n'));
  } else if (f > 0 || r.code !== 0) {
    console.log('  [run-all] 存在失败用例，请查看日志中的 FAIL 行与 docs/qa-report.md。');
  }
}
const totalMs = Date.now() - allStart;
console.log(`合计：通过 ${passed} / 失败 ${failed} / 共 ${total}，总耗时 ${(totalMs / 1000).toFixed(1)}s`);
fs.writeFileSync(
  path.join(QA_DIR, 'last-summary.json'),
  JSON.stringify({
    at: new Date().toISOString(),
    node: process.version,
    suites: results.map((r) => ({ id: r.id, label: r.label, code: r.code, durationMs: r.durationMs, summary: r.summary, log: r.logRel })),
    totals: { passed, failed, total, durationMs: totalMs, ok: allOk },
  }, null, 2)
);
if (!allOk) console.log('结果：未通过（exit code 1）');
else console.log('结果：全部通过');
process.exitCode = allOk ? 0 : 1;
