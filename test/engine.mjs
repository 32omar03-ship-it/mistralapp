/* Engine-Test ohne Browser: DownloadEngine mit fake-indexeddb gegen den Testserver.
   Prüft: Single-Part-Download, Multi-Part-Download, Pause/Fortsetzen, Prüfsummen. */

import 'fake-indexeddb/auto';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = process.env.DM_ROOT
  ? path.resolve(process.env.DM_ROOT)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const { DownloadEngine, DEFAULT_SETTINGS } = await import(path.join(root, 'js', 'downloader.js'));
const { getFile } = await import(path.join(root, 'js', 'db.js'));

const PORT = 8098;
const BASE = `http://127.0.0.1:${PORT}`;
const PATTERN = Buffer.alloc(1024 * 1024);
for (let i = 0; i < PATTERN.length; i++) PATTERN[i] = i % 256;

function expectedSha(size) {
  const h = createHash('sha256');
  for (let off = 0; off < size; off += PATTERN.length) {
    h.update(PATTERN.subarray(0, Math.min(PATTERN.length, size - off)));
  }
  return h.digest('hex');
}

const wait = ms => new Promise(r => setTimeout(r, ms));

async function waitFor(engine, id, status, timeout = 60000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const it = engine.items.get(id);
    if (it && it.status === status) return it;
    if (it && it.status === 'error' && status !== 'error') throw new Error('Download fehlgeschlagen: ' + it.error);
    await wait(100);
  }
  const it = engine.items.get(id);
  throw new Error(`Status "${status}" nicht erreicht (aktuell: ${it && it.status})`);
}

async function shaOfStoredFile(id) {
  const rec = await getFile(id);
  const buf = await rec.blob.arrayBuffer();
  return createHash('sha256').update(Buffer.from(buf)).digest('hex');
}

const failures = [];
function check(name, cond, extra = '') {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' – ' + extra : ''}`);
  if (!cond) failures.push(name);
}

async function main() {
  const server = spawn('node', [path.join(root, 'test', 'server.js'), root, String(PORT)], { stdio: 'inherit' });
  await wait(800);

  try {
    // Test 1: Multi-Part-Download (3 MB, 8 Teile möglich → 6 Teile)
    {
      const engine = new DownloadEngine();
      engine.setSettings({ ...DEFAULT_SETTINGS, maxParts: 8, pieceSize: 512 * 1024 });
      await engine.init();
      const size = 3 * 1024 * 1024;
      const item = await engine.add(`${BASE}/file/${size}`);
      await waitFor(engine, item.id, 'completed');
      check('T1 Multi-Part abgeschlossen', item.size === size);
      const sha = await shaOfStoredFile(item.id);
      check('T1 SHA-256 korrekt (Multi-Part-Assembly)', sha === expectedSha(size));
    }

    // Test 2: Single-Part-Download ohne Range (Server liefert 200 auf Range)
    {
      const engine = new DownloadEngine();
      engine.setSettings({ ...DEFAULT_SETTINGS, maxParts: 1, pieceSize: 512 * 1024 });
      await engine.init();
      const size = 2 * 1024 * 1024;
      const item = await engine.add(`${BASE}/file/${size}`);
      await waitFor(engine, item.id, 'completed');
      const sha = await shaOfStoredFile(item.id);
      check('T2 SHA-256 korrekt (Single-Part)', sha === expectedSha(size));
    }

    // Test 3: Pause/Fortsetzen beim langsamen Download
    {
      const engine = new DownloadEngine();
      engine.setSettings({ ...DEFAULT_SETTINGS, maxParts: 4, pieceSize: 128 * 1024 });
      await engine.init();
      const size = 4 * 1024 * 1024;
      const item = await engine.add(`${BASE}/slowfile/${size}?delay=150`);
      await wait(1500);
      engine.pause(item.id);
      const paused = await waitFor(engine, item.id, 'paused', 10000);
      check('T3 pausiert mit Fortschritt', paused.received > 0, `${paused.received} Bytes`);
      engine.resume(item.id);
      await waitFor(engine, item.id, 'completed', 120000);
      check('T3 Größe nach Resume', engine.items.get(item.id).size === size);
      const sha = await shaOfStoredFile(item.id);
      check('T3 SHA-256 korrekt nach Pause/Resume', sha === expectedSha(size));
    }

    // Test 4: Persistenz – neue Engine (simulierter Reload) setzt pausierten Download fort
    {
      const engine = new DownloadEngine();
      engine.setSettings({ ...DEFAULT_SETTINGS, maxParts: 4, pieceSize: 128 * 1024 });
      await engine.init();
      const size = 6 * 1024 * 1024;
      const item = await engine.add(`${BASE}/slowfile/${size}?delay=150`);
      await wait(1500);
      engine.pause(item.id);
      await waitFor(engine, item.id, 'paused', 10000);

      const engine2 = new DownloadEngine();
      engine2.setSettings({ ...DEFAULT_SETTINGS, maxParts: 4, pieceSize: 128 * 1024 });
      await engine2.init();
      const restored = engine2.items.get(item.id);
      check('T4 nach Reload pausiert', restored && restored.status === 'paused');
      check('T4 Fortschritt erhalten', restored.received > 0);
      engine2.resume(item.id);
      await waitFor(engine2, item.id, 'completed', 180000);
      const sha = await shaOfStoredFile(item.id);
      check('T4 SHA-256 korrekt nach Reload+Resume', sha === expectedSha(size));
    }

    // Test 5: Server ohne Range-Support → Neustart statt kaputter Datei
    {
      const engine = new DownloadEngine();
      engine.setSettings({ ...DEFAULT_SETTINGS, maxParts: 4, pieceSize: 128 * 1024 });
      await engine.init();
      const size = 4 * 1024 * 1024;
      const item = await engine.add(`${BASE}/slowfile/${size}?delay=150`);
      await wait(1200);
      engine.pause(item.id);
      await waitFor(engine, item.id, 'paused', 10000);
      // URL auf Endpunkt ohne Range-Support umschreiben → Resume muss neu starten
      const it = engine.items.get(item.id);
      it.url = `${BASE}/nofile/${size}`;
      engine.resume(item.id);
      await waitFor(engine, item.id, 'completed', 120000);
      const sha = await shaOfStoredFile(item.id);
      check('T5 Neustart ohne Range-Support liefert korrekte Datei', sha === expectedSha(size));
    }
  } catch (err) {
    failures.push('Unerwartet: ' + err.stack);
  } finally {
    server.kill();
  }

  if (failures.length) {
    console.error('\nFEHLER:\n- ' + failures.join('\n- '));
    process.exit(1);
  }
  console.log('\nALLE ENGINE-TESTS BESTANDEN');
}

main();
