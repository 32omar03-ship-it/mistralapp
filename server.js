/* Entwicklungsserver mit integriertem CORS-Proxy.
   Stellt die App statisch bereit und leitet /proxy?url=<URL> weiter
   (unterstützt Range-Requests für Pause/Fortsetzen und Multi-Part-Downloads).
   Start: node server.js  (oder npm start; Port via PORT=8080) */

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = +process.env.PORT || 8080;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8'
};

const FORWARDED_HEADERS = [
  'content-type', 'content-length', 'content-range', 'accept-ranges',
  'content-disposition', 'etag', 'last-modified'
];

async function handleProxy(req, res, target) {
  if (!target || !/^https?:\/\//i.test(target)) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Parameter ?url= fehlt oder ist ungültig.');
    return;
  }
  const headers = {};
  if (req.headers.range) headers.range = req.headers.range;
  const ac = new AbortController();
  req.on('close', () => ac.abort());
  try {
    const upstream = await fetch(target, {
      method: req.method,
      headers,
      signal: ac.signal,
      redirect: 'follow'
    });
    const out = { 'Access-Control-Allow-Origin': '*' };
    for (const k of FORWARDED_HEADERS) {
      const v = upstream.headers.get(k);
      if (v) out[k] = v;
    }
    res.writeHead(upstream.status, out);
    if (req.method === 'HEAD' || !upstream.body) { res.end(); return; }
    Readable.fromWeb(upstream.body).pipe(res);
  } catch (e) {
    if (ac.signal.aborted) return;
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Proxy-Fehler: ' + (e && e.message));
    } else {
      res.end();
    }
  }
}

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/proxy') {
      await handleProxy(req, res, url.searchParams.get('url'));
      return;
    }
    let p = url.pathname === '/' ? '/index.html' : url.pathname;
    p = path.join(ROOT, path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
    if (!p.startsWith(ROOT)) { res.writeHead(403); res.end(); return; }
    const data = await readFile(p);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(p).toLowerCase()] || 'application/octet-stream' });
    res.end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Nicht gefunden.');
  }
}).listen(PORT, () => {
  console.log(`Download Manager läuft auf http://localhost:${PORT} (Proxy: /proxy?url=…)`);
});
