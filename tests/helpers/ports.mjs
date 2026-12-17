// tests/helpers/ports.mjs — 在指定区间内寻找可用的本地端口（避免占用 8080/8443）
import net from 'node:net';

function canListen(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', () => resolve(false));
    srv.listen(port, () => {
      srv.close(() => resolve(true));
    });
  });
}

/** 从 start 开始寻找连续 count 个可用端口，不超过 end。 */
export async function findFreePorts(start = 18920, count = 1, end = 18999) {
  if (start + count - 1 > end) throw new Error(`port block ${start}..${start + count - 1} exceeds ${end}`);
  for (let base = start; base + count - 1 <= end; base += 1) {
    let ok = true;
    for (let i = 0; i < count; i += 1) {
      if (!(await canListen(base + i))) {
        ok = false;
        break;
      }
    }
    if (ok) return Array.from({ length: count }, (_, i) => base + i);
  }
  throw new Error(`no free port block of ${count} in ${start}..${end}`);
}
