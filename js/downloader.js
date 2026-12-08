/* Download-Engine: gestückelte Downloads mit Range-Requests, parallelen Teilen,
   Pause/Fortsetzen (auch nach Seiten-Reload) und optionalem CORS-Proxy. */

import * as db from './db.js';

export const DEFAULT_SETTINGS = {
  maxConcurrent: 3,
  maxParts: 8,
  pieceSize: 512 * 1024,
  speedLimit: 0,
  proxy: '',
  allowPublicProxies: true,
  publicProxies: null
};

const MAX_PARTS = 16;
const MAX_CONCURRENT = 5;
const pad = n => String(n).padStart(20, '0');

export const DEFAULT_PUBLIC_PROXIES = [
  'https://corsproxy.io/?url={url}',
  'https://api.codetabs.com/v1/proxy?quest={url}',
  'https://api.allorigins.win/raw?url={url}',
  'https://test.cors.workers.dev/?{url}'
];

const PROBE_TIMEOUT_MS = 15000;
const PIECE_TIMEOUT_MS = 120000;
const PIECE_RETRIES = 4;

function sameOriginProxy() {
  if (typeof location === 'undefined') return null;
  if (!/^https?:$/.test(location.protocol)) return null;
  return location.origin + '/proxy?url={url}';
}

export function categorize(filename) {
  const ext = (filename.includes('.') ? filename.split('.').pop() : '').toLowerCase();
  const map = {
    bild: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp', 'heic', 'avif', 'ico', 'tiff'],
    video: ['mp4', 'mkv', 'avi', 'mov', 'webm', 'flv', 'wmv', 'm4v', 'ts', 'mpg', 'mpeg', '3gp'],
    audio: ['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac', 'opus', 'wma', 'mid'],
    dokument: ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'csv', 'epub', 'odt', 'rtf', 'md', 'json', 'xml'],
    archiv: ['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'iso', 'cab'],
    programm: ['exe', 'apk', 'dmg', 'deb', 'rpm', 'msi', 'jar', 'appimage', 'app']
  };
  for (const [cat, exts] of Object.entries(map)) if (exts.includes(ext)) return cat;
  return 'sonstiges';
}

export function filenameFromUrl(url) {
  try {
    const u = new URL(url);
    let p = u.pathname.split('/').filter(Boolean).pop() || u.hostname;
    try { p = decodeURIComponent(p); } catch {}
    return p;
  } catch {
    return url.slice(0, 60);
  }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

export class DownloadEngine {
  constructor(onUpdate) {
    this.onUpdate = onUpdate || (() => {});
    this.items = new Map();
    this.settings = { ...DEFAULT_SETTINGS };
    this._scheduling = false;
    this._bytes = [];
  }

  async init() {
    try {
      const s = await db.loadSettings();
      if (s) this.settings = { ...this.settings, ...s };
    } catch {}
    const items = await db.getAllItems();
    for (const it of items) {
      if (it.status === 'downloading') { it.status = 'paused'; it.parts = null; }
      it._samples = [];
      this.items.set(it.id, it);
    }
    this.schedule();
  }

  setSettings(patch) {
    const s = this.settings;
    s.maxConcurrent = Math.min(MAX_CONCURRENT, Math.max(1, patch.maxConcurrent | 0 || 1));
    s.maxParts = Math.min(MAX_PARTS, Math.max(1, patch.maxParts | 0 || 1));
    s.pieceSize = Math.min(8 * 1024 * 1024, Math.max(64 * 1024, patch.pieceSize | 0 || 512 * 1024));
    s.speedLimit = Math.max(0, patch.speedLimit | 0);
    s.proxy = String(patch.proxy || '').trim();
    s.allowPublicProxies = patch.allowPublicProxies !== false;
    if (Array.isArray(patch.publicProxies)) s.publicProxies = patch.publicProxies;
    return db.saveSettings(s);
  }

  _candidates() {
    const list = [];
    if (this.settings.proxy) list.push(this.settings.proxy);
    list.push('direct');
    const so = sameOriginProxy();
    if (so && !list.includes(so)) list.push(so);
    if (this.settings.allowPublicProxies !== false) {
      for (const p of (this.settings.publicProxies || DEFAULT_PUBLIC_PROXIES)) {
        if (!list.includes(p)) list.push(p);
      }
    }
    return list;
  }

  urlFor(url, via) {
    if (!via || via === 'direct') return url;
    return via.includes('{url}') ? via.replace('{url}', encodeURIComponent(url)) : via + url;
  }

  _signalWithTimeout(signal, ms) {
    if (!AbortSignal.timeout) return signal;
    try {
      return AbortSignal.any ? AbortSignal.any([signal, AbortSignal.timeout(ms)]) : signal;
    } catch {
      return signal;
    }
  }

  _labelFor(via) {
    if (via === 'direct') return 'direkt';
    try {
      return new URL(String(via).replace('{url}', 'x')).host;
    } catch {
      return 'Proxy';
    }
  }

  async add(url, filename) {
    url = String(url || '').trim();
    if (!url) return null;
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
    const dup = [...this.items.values()].find(i => i.url === url && i.status !== 'completed' && i.status !== 'error');
    if (dup) { this.resume(dup.id); return dup; }
    const name = (filename || '').trim() || filenameFromUrl(url);
    const item = {
      id: crypto.randomUUID(),
      url, filename: name,
      category: categorize(name),
      size: 0, received: 0,
      status: 'queued', error: null,
      probed: false, acceptRanges: false, mime: '',
      parts: null, restarted: false,
      createdAt: Date.now(), completedAt: null,
      runId: 0, sha256: null
    };
    item._samples = [];
    item._ac = null;
    this.items.set(item.id, item);
    await db.putItem(this._serial(item));
    this._notify();
    this.schedule();
    return item;
  }

  activeCount() {
    let n = 0;
    for (const i of this.items.values()) if (i.status === 'downloading') n++;
    return n;
  }

  speedOf(item) {
    const now = Date.now();
    item._samples = (item._samples || []).filter(s => now - s.t < 3000);
    return item._samples.reduce((a, s) => a + s.b, 0) / 3;
  }

  totalSpeed() {
    let t = 0;
    for (const i of this.items.values()) if (i.status === 'downloading') t += this.speedOf(i);
    return t;
  }

  schedule() {
    if (this._scheduling) return;
    this._scheduling = true;
    try {
      const queued = [...this.items.values()]
        .filter(i => i.status === 'queued')
        .sort((a, b) => a.createdAt - b.createdAt);
      for (const q of queued) {
        if (this.activeCount() >= this.settings.maxConcurrent) break;
        this._run(q);
      }
    } finally {
      this._scheduling = false;
    }
  }

  _run(item) {
    item.status = 'downloading';
    item.error = null;
    const myRun = ++item.runId;
    const ac = new AbortController();
    item._ac = ac;
    this._notify();
    this._download(item, myRun, ac).catch(err => {
      if (myRun !== item.runId || item.status !== 'downloading') return;
      if (err && err.resumeReset && !item.restarted) {
        item.restarted = true;
        item.acceptRanges = false;
        this._resetProgress(item).then(() => { item.status = 'queued'; this._notify(); this.schedule(); });
        return;
      }
      item.status = 'error';
      item.error = (err && err.message) || String(err);
      this._notify();
    });
  }

  _netErr(e) {
    if (e && e.name === 'AbortError') return e;
    const err = new Error('Nicht erreichbar: alle Wege fehlgeschlagen. Bitte Internetverbindung und URL prüfen oder eigenen CORS-Proxy in den Einstellungen setzen.');
    err.cause = e;
    return err;
  }

  async _probe(item) {
    const rest = this._candidates().filter(c => c !== item.via);
    const candidates = item.via ? [item.via, ...rest] : rest;
    const probeMs = this.settings.probeTimeout || PROBE_TIMEOUT_MS;
    const attempts = [];
    const apply = res => {
      const len = res.headers.get('content-length');
      item.size = len ? +len : 0;
      item.acceptRanges = (res.headers.get('accept-ranges') || '').includes('bytes');
      item.mime = res.headers.get('content-type') || '';
    };
    for (const via of candidates) {
      const url = this.urlFor(item.url, via);
      try {
        const res = await fetch(url, { method: 'HEAD', signal: this._signalWithTimeout(item._ac.signal, probeMs) });
        if (res.ok) {
          apply(res);
          item.via = via;
          item.probed = true;
          return;
        }
        attempts.push({ label: this._labelFor(via), msg: 'HEAD ' + res.status });
      } catch (e) {
        if (item._ac.signal.aborted) throw e;
        attempts.push({ label: this._labelFor(via), msg: e.name === 'TimeoutError' ? 'Zeitüberschreitung' : (e.message || 'Netzwerkfehler') });
      }
      try {
        const res = await fetch(url, { headers: { 'Range': 'bytes=0-0' }, signal: this._signalWithTimeout(item._ac.signal, probeMs) });
        if (res.status === 206) {
          apply(res);
          const m = /\/(\d+)/.exec(res.headers.get('content-range') || '');
          if (m) item.size = +m[1];
          item.acceptRanges = true;
          item.via = via;
          item.probed = true;
          try { res.body.cancel(); } catch {}
          return;
        }
        if (res.status === 200) {
          apply(res);
          item.acceptRanges = false;
          item.via = via;
          item.probed = true;
          try { res.body.cancel(); } catch {}
          return;
        }
        attempts.push({ label: this._labelFor(via), msg: 'GET ' + res.status });
        try { res.body.cancel(); } catch {}
      } catch (e) {
        if (item._ac.signal.aborted) throw e;
        attempts.push({ label: this._labelFor(via), msg: e.name === 'TimeoutError' ? 'Zeitüberschreitung' : (e.message || 'Netzwerkfehler') });
      }
    }
    const detail = attempts.map(a => `${a.label}: ${a.msg}`).join(' · ');
    throw new Error(`Nicht erreichbar – alle ${attempts.length} Wege fehlgeschlagen (${detail}). Bitte URL und Internetverbindung prüfen oder eigenen CORS-Proxy in den Einstellungen setzen.`);
  }

  _planParts(item) {
    const maxParts = this.settings.maxParts;
    let parts;
    if (item.size && item.acceptRanges && maxParts > 1 && item.size >= 2 * this.settings.pieceSize) {
      const n = Math.min(maxParts, Math.max(2, Math.floor(item.size / this.settings.pieceSize)));
      const seg = Math.floor(item.size / n);
      parts = [];
      let s = 0;
      for (let i = 0; i < n; i++) {
        const e = (i === n - 1) ? item.size - 1 : s + seg - 1;
        parts.push({ start: s, end: e, received: 0 });
        s = e + 1;
      }
    } else {
      parts = [{ start: 0, end: item.size ? item.size - 1 : null, received: 0 }];
    }
    item.parts = parts;
  }

  _serial(item) {
    const o = {};
    for (const k of Object.keys(item)) if (!k.startsWith('_')) o[k] = item[k];
    return o;
  }

  _notify() { this.onUpdate(); }

  async _resetProgress(item) {
    await db.deleteChunks(item.id);
    item.parts = null;
    item.received = 0;
  }

  async _download(item, myRun, ac) {
    const dead = () => myRun !== item.runId;
    if (!item.probed) {
      await this._probe(item);
      if (dead()) return;
    }
    if (!item.parts || !item.parts.length) this._planParts(item);
    await db.putItem(this._serial(item));
    this._notify();
    await this._runParts(item, dead, ac);
    if (dead()) return;
    await this._assemble(item);
  }

  async _reconcile(item) {
    const chunks = await db.getChunks(item.id);
    chunks.sort((a, b) => a.start - b.start);
    const keep = new Set();
    for (const part of item.parts) {
      const limit = part.end === null ? Infinity : part.end;
      let cursor = part.start;
      for (const c of chunks) {
        if (c.start === cursor && cursor + c.blob.size - 1 <= limit) {
          keep.add(`${item.id}|${pad(c.start)}`);
          cursor += c.blob.size;
        }
      }
      part.received = cursor - part.start;
    }
    await db.pruneChunks(item.id, keep);
    item.received = item.parts.reduce((a, p) => a + p.received, 0);
  }

  async _throttle(bytes) {
    if (!this.settings.speedLimit) return;
    const now = Date.now();
    this._bytes = this._bytes.filter(s => now - s.t < 1000);
    const used = this._bytes.reduce((a, s) => a + s.b, 0);
    if (this._bytes.length && used + bytes > this.settings.speedLimit * 1024) {
      const wait = 1000 - (now - this._bytes[0].t);
      await sleep(Math.max(50, wait));
    }
    this._bytes.push({ t: Date.now(), b: bytes });
  }

  async _runParts(item, dead, ac) {
    await this._reconcile(item);
    this._notify();
    const results = await Promise.allSettled(item.parts.map(p => this._runPart(item, p, dead, ac)));
    const failed = results.find(r => r.status === 'rejected');
    if (failed) {
      try { ac.abort(); } catch {}
      throw failed.reason;
    }
  }

  async _runPart(item, part, dead, ac) {
    let attempt = 0;
    for (;;) {
      if (dead()) return;
      const offset = part.start + part.received;
      if (part.end !== null && offset > part.end) return;
      const remaining = part.end === null ? Infinity : part.end - offset + 1;
      const headers = {};
      if (part.end !== null || item.size) headers['Range'] = `bytes=${offset}-${part.end !== null ? part.end : ''}`;

      let res = null, fetchErr = null;
      try {
        res = await fetch(this.urlFor(item.url, item.via), {
          headers,
          signal: this._signalWithTimeout(ac.signal, PIECE_TIMEOUT_MS)
        });
      } catch (e) {
        fetchErr = e;
      }
      if (!res) {
        if (dead() || ac.signal.aborted) return;
        if (++attempt > PIECE_RETRIES) throw this._netErr(fetchErr);
        await sleep(1000 * attempt);
        continue;
      }

      if (res.status === 200 && offset > 0) {
        try { res.body.cancel(); } catch {}
        const err = new Error('Server unterstützt kein Fortsetzen – Download wird neu gestartet.');
        err.resumeReset = true;
        throw err;
      }
      if (res.status !== 200 && res.status !== 206) {
        const status = res.status;
        try { res.body.cancel(); } catch {}
        if (status >= 500 || status === 429) {
          if (++attempt > PIECE_RETRIES) throw new Error('HTTP ' + status + ' nach ' + PIECE_RETRIES + ' Versuchen.');
          await sleep(1000 * attempt);
          continue;
        }
        throw new Error('HTTP ' + status);
      }

      const reader = res.body.getReader();
      let buf = [], bufLen = 0, pieceStart = offset;
      for (;;) {
        const { done, value } = await reader.read();
        if (dead()) { try { reader.cancel(); } catch {} return; }
        if (value) { buf.push(value); bufLen += value.length; }
        if (done || bufLen >= this.settings.pieceSize) {
          if (bufLen) {
            const chunkLen = bufLen;
            await this._throttle(chunkLen);
            if (dead()) { try { reader.cancel(); } catch {} return; }
            const blob = new Blob(buf);
            await db.putChunk(`${item.id}|${pad(pieceStart)}`, { itemId: item.id, start: pieceStart, blob });
            part.received += chunkLen;
            item.received += chunkLen;
            pieceStart += chunkLen;
            buf = []; bufLen = 0;
            item._samples.push({ t: Date.now(), b: chunkLen });
            await db.putItem(this._serial(item));
            this._notify();
          }
        }
        if (done) break;
      }
      if (part.end === null) return;
      if (part.received >= part.end - part.start + 1) return;
      if (++attempt > PIECE_RETRIES) throw new Error('Download nach ' + (PIECE_RETRIES + 1) + ' Versuchen fehlgeschlagen (Teil ab ' + part.start + ' Bytes).');
      await sleep(1000 * attempt);
    }
  }

  async _assemble(item) {
    const chunks = await db.getChunks(item.id);
    chunks.sort((a, b) => a.start - b.start);
    const blob = new Blob(chunks.map(c => c.blob), { type: item.mime || 'application/octet-stream' });
    await db.putFile({ id: item.id, blob });
    await db.deleteChunks(item.id);
    item.size = item.received;
    item.status = 'completed';
    item.completedAt = Date.now();
    item.parts = null;
    await db.putItem(this._serial(item));
    this._notify();
  }

  pause(id) {
    const it = this.items.get(id);
    if (!it || (it.status !== 'downloading' && it.status !== 'queued')) return;
    it.runId++;
    try { it._ac && it._ac.abort(); } catch {}
    it.status = 'paused';
    db.putItem(this._serial(it));
    this._notify();
  }

  resume(id) {
    const it = this.items.get(id);
    if (!it || it.status === 'completed' || it.status === 'downloading') return;
    if (it.status === 'error') {
      it.probed = false;
      it.via = null;
    }
    it.status = 'queued';
    it.error = null;
    db.putItem(this._serial(it));
    this._notify();
    this.schedule();
  }

  pauseAll() {
    for (const it of [...this.items.values()]) {
      if (it.status === 'downloading' || it.status === 'queued') this.pause(it.id);
    }
  }

  resumeAll() {
    for (const it of [...this.items.values()]) {
      if (it.status === 'paused' || it.status === 'error') this.resume(it.id);
    }
  }

  async remove(id) {
    const it = this.items.get(id);
    if (!it) return;
    it.runId++;
    try { it._ac && it._ac.abort(); } catch {}
    this.items.delete(id);
    await db.deleteItem(id);
    await db.deleteChunks(id);
    await db.deleteFile(id);
    this._notify();
  }

  removeFinished() {
    for (const it of [...this.items.values()]) if (it.status === 'completed') this.remove(it.id);
  }

  removeAll() {
    for (const it of [...this.items.values()]) this.remove(it.id);
  }
}
