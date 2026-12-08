/* Testserver: liefert die App statisch aus und stellt Testdateien mit
   Range-Support bereit (/file/:size schnell, /slowfile/:size gedrosselt). */

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

const ROOT = path.resolve(process.argv[2] || '.');
const PORT = +process.argv[3] || 8080;

const PATTERN = Buffer.alloc(1024 * 1024);
for (let i = 0; i < PATTERN.length; i++) PATTERN[i] = i % 256;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml'
};

function patternSlice(offset, length) {
  const buf = Buffer.alloc(length);
  for (let written = 0; written < length;) {
    const pos = (offset + written) % PATTERN.length;
    const n = Math.min(length - written, PATTERN.length - pos);
    PATTERN.copy(buf, written, pos, pos + n);
    written += n;
  }
  return buf;
}

function expectedSha(size) {
  const h = createHash('sha256');
  for (let off = 0; off < size; off += PATTERN.length) {
    h.update(PATTERN.subarray(0, Math.min(PATTERN.length, size - off)));
  }
  return h.digest('hex');
}

function serveFile(req, res, size, slow, noRange) {
  const range = noRange ? null : req.headers.range;
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
  if (!noRange) res.setHeader('Accept-Ranges', 'bytes');
  if (req.method === 'HEAD') {
    res.writeHead(200, { 'Content-Length': String(size), 'Content-Type': 'application/octet-stream' });
    res.end();
    return;
  }
  if (noRange) {
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(size) });
    for (let pos = 0; pos < size; pos += 64 * 1024) {
      res.write(patternSlice(pos, Math.min(64 * 1024, size - pos)));
    }
    res.end();
    return;
  }
  let start = 0, end = size - 1, status = 200;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (m && (m[1] || m[2])) {
      if (m[1]) { start = +m[1]; end = m[2] ? Math.min(+m[2], size - 1) : size - 1; }
      else { start = size - +m[2]; end = size - 1; }
      status = 206;
      res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
    }
  }
  res.writeHead(status, {
    'Content-Type': 'application/octet-stream',
    'Content-Length': String(end - start + 1)
  });
  const CHUNK = 64 * 1024;
  let pos = start;
  const timer = slow ? setInterval(() => {
    const n = Math.min(CHUNK, end - pos + 1);
    if (n <= 0) { clearInterval(timer); res.end(); return; }
    res.write(patternSlice(pos, n));
    pos += n;
  }, slow) : null;
  if (!slow) {
    while (pos <= end) {
      const n = Math.min(CHUNK, end - pos + 1);
      res.write(patternSlice(pos, n));
      pos += n;
    }
    res.end();
  }
  req.on('close', () => clearInterval(timer));
}

createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/hang') {
    req.on('close', () => {});
    return;
  }
  const m = url.pathname.match(/^\/(slow|no)?file\/(\d+)$/);
  if (m) {
    const delay = m[1] === 'slow' ? Math.min(5000, +url.searchParams.get('delay') || 25) : 0;
    return serveFile(req, res, +m[2], delay, m[1] === 'no');
  }
  if (url.pathname === '/sha/:size' || url.pathname.startsWith('/sha/')) {
    const size = +url.pathname.split('/')[2];
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end(expectedSha(size));
    return;
  }
  let p = url.pathname === '/' ? '/index.html' : url.pathname;
  p = path.join(ROOT, path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
  if (!p.startsWith(ROOT)) { res.writeHead(403); res.end(); return; }
  try {
    const data = await readFile(p);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream' });
    res.end(data);
  } catch {
    res.writeHead(404);
    res.end('not found');
  }
}).listen(PORT, () => console.log(`test server on http://127.0.0.1:${PORT}`));
