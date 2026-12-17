// tests/helpers/http.mjs — 原始 HTTP(S) 请求（保留原始 path，便于验证路径穿越）
import http from 'node:http';
import https from 'node:https';

export function rawRequest({
  protocol = 'http:',
  host = '127.0.0.1',
  port,
  path: reqPath = '/',
  method = 'GET',
  headers = {},
  body = null,
  timeout = 5000,
  insecure = true,
} = {}) {
  return new Promise((resolve, reject) => {
    const lib = protocol === 'https:' ? https : http;
    let req;
    try {
      req = lib.request(
        { host, port, path: reqPath, method, headers, rejectUnauthorized: !insecure, timeout },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const buffer = Buffer.concat(chunks);
            resolve({
              status: res.statusCode,
              headers: res.headers,
              body: buffer.toString('utf8'),
              buffer,
            });
          });
        }
      );
    } catch (err) {
      reject(err);
      return;
    }
    req.on('timeout', () => req.destroy(new Error(`request timeout after ${timeout}ms: ${method} ${reqPath}`)));
    req.on('error', reject);
    if (body !== null && body !== undefined) req.write(body);
    req.end();
  });
}

export async function getJson(port, reqPath, options = {}) {
  const res = await rawRequest({ port, path: reqPath, ...options });
  let json = null;
  try {
    json = JSON.parse(res.body);
  } catch {
    /* 非 JSON */
  }
  return { ...res, json };
}