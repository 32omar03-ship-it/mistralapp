/* UI-Logik: Liste, Details, Import/Export, Einstellungen, Theme. */

import { DownloadEngine, categorize, filenameFromUrl } from './downloader.js';
import { getFile, putItem } from './db.js';

const $ = id => document.getElementById(id);

const CATEGORY_META = {
  bild: { label: 'Bild', icon: '🖼️' },
  video: { label: 'Video', icon: '🎬' },
  audio: { label: 'Audio', icon: '🎵' },
  dokument: { label: 'Dokument', icon: '📄' },
  archiv: { label: 'Archiv', icon: '📦' },
  programm: { label: 'Programm', icon: '⚙️' },
  sonstiges: { label: 'Sonstiges', icon: '📎' }
};

const STATUS_LABEL = {
  queued: 'Wartet',
  downloading: 'Lädt',
  paused: 'Pausiert',
  completed: 'Fertig',
  error: 'Fehler'
};

const state = {
  expanded: new Set(),
  search: '',
  filter: 'alle',
  sort: 'date'
};

const engine = new DownloadEngine(() => scheduleRender());

function fmtBytes(n) {
  if (!n || n < 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

const fmtSpeed = n => `${fmtBytes(Math.max(0, n))}/s`;

function fmtEta(item) {
  if (!item.size || item.status !== 'downloading') return '';
  const speed = engine.speedOf(item);
  if (speed < 1) return '';
  const s = Math.round((item.size - item.received) / speed);
  if (!isFinite(s) || s < 0) return '';
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${s % 60} s`;
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}

function fmtDate(ts) {
  return ts ? new Date(ts).toLocaleString('de-DE') : '–';
}

let toastTimer = null;
function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3000);
}

let renderTimer = null;
function scheduleRender() {
  if (renderTimer) return;
  renderTimer = setTimeout(() => { renderTimer = null; render(); }, 150);
}

function visibleItems() {
  let items = [...engine.items.values()];
  const q = state.search.trim().toLowerCase();
  if (q) items = items.filter(i => i.filename.toLowerCase().includes(q) || i.url.toLowerCase().includes(q));
  if (state.filter !== 'alle') items = items.filter(i => i.category === state.filter);
  if (state.sort === 'name') items.sort((a, b) => a.filename.localeCompare(b.filename, 'de'));
  else if (state.sort === 'size') items.sort((a, b) => (b.size || b.received || 0) - (a.size || a.received || 0));
  else items.sort((a, b) => b.createdAt - a.createdAt);
  return items;
}

function actionButton(label, cls, onClick) {
  const b = document.createElement('button');
  b.textContent = label;
  if (cls) b.className = cls;
  b.addEventListener('click', e => { e.stopPropagation(); onClick(); });
  return b;
}

function itemActions(item) {
  const wrap = document.createElement('div');
  wrap.className = 'item-actions';
  if (item.status === 'downloading' || item.status === 'queued') {
    wrap.appendChild(actionButton('⏸ Pause', '', () => engine.pause(item.id)));
  } else if (item.status === 'paused' || item.status === 'error') {
    wrap.appendChild(actionButton('▶ Start', '', () => engine.resume(item.id)));
  }
  if (item.status === 'completed') {
    wrap.appendChild(actionButton('💾 Speichern', '', () => saveFile(item)));
  }
  wrap.appendChild(actionButton('🗑', 'danger', () => engine.remove(item.id)));
  return wrap;
}

async function saveFile(item) {
  const rec = await getFile(item.id);
  if (!rec || !rec.blob) { toast('Datei nicht mehr vorhanden.'); return; }
  const url = URL.createObjectURL(rec.blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = item.filename || filenameFromUrl(item.url) || 'download';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  toast('Datei wird gespeichert …');
}

async function computeHash(item) {
  const rec = await getFile(item.id);
  if (!rec || !rec.blob) { toast('Datei nicht mehr vorhanden.'); return; }
  const buf = await rec.blob.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buf);
  item.sha256 = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
  await putItem({ ...item });
  render();
}

function detailRow(k, v, cls) {
  const row = document.createElement('div');
  row.className = 'row';
  const kEl = document.createElement('span');
  kEl.className = 'k';
  kEl.textContent = k;
  const vEl = document.createElement('span');
  vEl.className = 'v' + (cls ? ' ' + cls : '');
  vEl.textContent = v;
  row.append(kEl, vEl);
  return row;
}

function buildDetail(item) {
  const d = document.createElement('div');
  d.className = 'item-detail';
  d.addEventListener('click', e => e.stopPropagation());
  d.appendChild(detailRow('URL', item.url));
  d.appendChild(detailRow('Kategorie', CATEGORY_META[item.category] ? CATEGORY_META[item.category].label : item.category));
  d.appendChild(detailRow('Größe', item.status === 'completed' ? fmtBytes(item.size) : `${fmtBytes(item.received)} von ${item.size ? fmtBytes(item.size) : 'unbekannt'}`));
  d.appendChild(detailRow('Typ', item.mime || 'unbekannt'));
  d.appendChild(detailRow('Erstellt', fmtDate(item.createdAt)));
  if (item.completedAt) d.appendChild(detailRow('Abgeschlossen', fmtDate(item.completedAt)));
  if (item.status === 'completed') {
    const row = document.createElement('div');
    row.className = 'row';
    const btn = document.createElement('button');
    btn.textContent = item.sha256 ? '🔁 SHA-256 neu' : '🔐 SHA-256 berechnen';
    btn.addEventListener('click', () => computeHash(item));
    row.appendChild(btn);
    if (item.sha256) {
      const h = document.createElement('span');
      h.className = 'hash';
      h.textContent = item.sha256;
      row.appendChild(h);
    }
    d.appendChild(row);
  }
  return d;
}

function buildItem(item) {
  const el = document.createElement('article');
  el.className = 'item';
  el.dataset.id = item.id;

  const meta = CATEGORY_META[item.category] || CATEGORY_META.sonstiges;
  const pct = item.size ? Math.min(100, (item.received / item.size) * 100) : (item.status === 'completed' ? 100 : 0);

  const head = document.createElement('div');
  head.className = 'item-head';
  head.addEventListener('click', () => {
    if (state.expanded.has(item.id)) state.expanded.delete(item.id);
    else state.expanded.add(item.id);
    render();
  });

  const icon = document.createElement('span');
  icon.className = 'item-icon';
  icon.textContent = meta.icon;

  const title = document.createElement('div');
  title.className = 'item-title';
  const name = document.createElement('div');
  name.className = 'item-name';
  name.textContent = item.filename;
  const sub = document.createElement('div');
  sub.className = 'item-sub';
  const speed = engine.speedOf(item);
  const bits = [fmtDate(item.createdAt)];
  if (item.status === 'downloading') {
    bits.unshift(`${fmtBytes(item.received)} / ${item.size ? fmtBytes(item.size) : '?'} · ${fmtSpeed(speed)} · ${fmtEta(item) || '…'}`);
  } else if (item.status === 'completed') {
    bits.unshift(fmtBytes(item.size));
  } else if (item.status === 'queued') {
    bits.unshift(`${fmtBytes(item.received)}${item.size ? ' / ' + fmtBytes(item.size) : ''}`);
  }
  sub.textContent = bits.filter(Boolean).join(' · ');
  title.append(name, sub);

  const badge = document.createElement('span');
  badge.className = `badge ${item.status}`;
  badge.textContent = STATUS_LABEL[item.status] || item.status;

  head.append(icon, title, badge, itemActions(item));

  const bar = document.createElement('div');
  bar.className = 'bar';
  const fill = document.createElement('div');
  fill.className = 'bar-fill' + (item.status === 'completed' ? ' completed' : '');
  fill.style.width = pct + '%';
  bar.appendChild(fill);

  el.append(head, bar);

  if (item.status === 'error' && item.error) {
    const err = document.createElement('div');
    err.className = 'item-error';
    err.textContent = item.error;
    el.appendChild(err);
  }

  if (state.expanded.has(item.id)) el.appendChild(buildDetail(item));
  return el;
}

function render() {
  const list = $('list');
  list.textContent = '';
  const items = visibleItems();
  if (!items.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.innerHTML = 'Noch keine Downloads.<br>Füge oben eine URL hinzu oder importiere Links.';
    list.appendChild(empty);
  } else {
    for (const item of items) list.appendChild(buildItem(item));
  }
  updateStats();
}

function updateStats() {
  let active = 0, queued = 0;
  for (const i of engine.items.values()) {
    if (i.status === 'downloading') active++;
    else if (i.status === 'queued') queued++;
  }
  $('statActive').textContent = `${active} aktiv`;
  $('statQueued').textContent = `${queued} in Warteschlange`;
  $('statSpeed').textContent = `${fmtSpeed(engine.totalSpeed())} gesamt`;
  $('statCount').textContent = `${engine.items.size} Downloads`;
}

function tick() {
  for (const item of engine.items.values()) {
    if (item.status !== 'downloading') continue;
    const el = document.querySelector(`.item[data-id="${item.id}"]`);
    if (!el) continue;
    const pct = item.size ? Math.min(100, (item.received / item.size) * 100) : 0;
    const fill = el.querySelector('.bar-fill');
    if (fill) fill.style.width = pct + '%';
    const sub = el.querySelector('.item-sub');
    if (sub) {
      const speed = engine.speedOf(item);
      sub.textContent = `${fmtBytes(item.received)} / ${item.size ? fmtBytes(item.size) : '?'} · ${fmtSpeed(speed)} · ${fmtEta(item) || '…'} · ${fmtDate(item.createdAt)}`;
    }
  }
  updateStats();
}

function downloadText(text, filename, type = 'text/plain') {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function applyTheme() {
  const theme = localStorage.getItem('dm-theme') || 'dark';
  document.documentElement.dataset.theme = theme;
  $('themeBtn').textContent = theme === 'dark' ? '☀️' : '🌙';
}

function toggleTheme() {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem('dm-theme', next);
  applyTheme();
}

function openSettings() {
  const s = engine.settings;
  $('setMaxConcurrent').value = s.maxConcurrent;
  $('setMaxParts').value = s.maxParts;
  $('setPieceSize').value = Math.round(s.pieceSize / 1024);
  $('setSpeedLimit').value = s.speedLimit;
  $('setProxy').value = s.proxy;
  $('setPublicProxies').checked = s.allowPublicProxies !== false;
  $('settingsModal').classList.remove('hidden');
}

async function saveSettingsFromForm() {
  await engine.setSettings({
    maxConcurrent: +$('setMaxConcurrent').value,
    maxParts: +$('setMaxParts').value,
    pieceSize: (+$('setPieceSize').value || 512) * 1024,
    speedLimit: +$('setSpeedLimit').value,
    proxy: $('setProxy').value,
    allowPublicProxies: $('setPublicProxies').checked
  });
  $('settingsModal').classList.add('hidden');
  toast('Einstellungen gespeichert.');
  engine.schedule();
}

async function importUrls() {
  const lines = $('importText').value.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const urls = lines.map(l => {
    const m = /\bhttps?:\/\/\S+/i.exec(l);
    return m ? m[0] : l;
  }).filter(u => /^https?:\/\//i.test(u) || u.includes('.'));
  let n = 0;
  for (const u of urls) {
    const it = await engine.add(u);
    if (it) n++;
  }
  $('importModal').classList.add('hidden');
  $('importText').value = '';
  toast(`${n} Download(s) hinzugefügt.`);
}

function notifyCompletion(item) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    new Notification('Download abgeschlossen', { body: item.filename });
  } catch {}
}

function wireEvents() {
  $('addBtn').addEventListener('click', async () => {
    const input = $('urlInput');
    if (!input.value.trim()) { toast('Bitte eine URL eingeben.'); return; }
    const item = await engine.add(input.value);
    input.value = '';
    if (item) toast('Download hinzugefügt.');
    if ('Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission().catch(() => {});
    }
  });
  $('urlInput').addEventListener('keydown', e => { if (e.key === 'Enter') $('addBtn').click(); });

  $('themeBtn').addEventListener('click', toggleTheme);
  $('settingsBtn').addEventListener('click', openSettings);
  $('settingsCancel').addEventListener('click', () => $('settingsModal').classList.add('hidden'));
  $('settingsSave').addEventListener('click', saveSettingsFromForm);
  $('notifyBtn').addEventListener('click', () => {
    if (!('Notification' in window)) { toast('Benachrichtigungen werden nicht unterstützt.'); return; }
    Notification.requestPermission().then(p => toast(p === 'granted' ? 'Benachrichtigungen aktiviert.' : 'Benachrichtigungen abgelehnt.'));
  });

  $('pauseAllBtn').addEventListener('click', () => { engine.pauseAll(); toast('Alle Downloads pausiert.'); });
  $('resumeAllBtn').addEventListener('click', () => { engine.resumeAll(); toast('Alle Downloads gestartet.'); });
  $('clearFinishedBtn').addEventListener('click', () => { engine.removeFinished(); toast('Fertige Downloads entfernt.'); });

  $('exportBtn').addEventListener('click', () => {
    const urls = [...engine.items.values()].map(i => i.url).join('\n');
    if (!urls) { toast('Keine Links zum Exportieren.'); return; }
    downloadText(urls, 'download-links.txt');
    toast('Links exportiert.');
  });

  $('importBtn').addEventListener('click', () => $('importModal').classList.remove('hidden'));
  $('importCancel').addEventListener('click', () => $('importModal').classList.add('hidden'));
  $('importGo').addEventListener('click', importUrls);
  $('importFileBtn').addEventListener('click', () => $('importFile').click());
  $('importFile').addEventListener('change', async e => {
    const file = e.target.files[0];
    if (!file) return;
    $('importText').value = await file.text();
    e.target.value = '';
  });
  $('importPasteBtn').addEventListener('click', async () => {
    try {
      $('importText').value = await navigator.clipboard.readText();
    } catch {
      toast('Zwischenablage nicht verfügbar.');
    }
  });

  $('searchInput').addEventListener('input', e => { state.search = e.target.value; render(); });
  $('filterSelect').addEventListener('change', e => { state.filter = e.target.value; render(); });
  $('sortSelect').addEventListener('change', e => { state.sort = e.target.value; render(); });

  window.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      $('settingsModal').classList.add('hidden');
      $('importModal').classList.add('hidden');
    }
  });
}

const origNotify = engine._notify.bind(engine);
engine._notify = () => {
  origNotify();
  for (const item of engine.items.values()) {
    if (item.status === 'completed' && !item._notified) {
      item._notified = true;
      notifyCompletion(item);
    }
  }
};

async function main() {
  applyTheme();
  wireEvents();
  await engine.init();
  render();
  setInterval(tick, 500);
}

main();
