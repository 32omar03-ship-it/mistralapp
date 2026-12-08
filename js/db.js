/* IndexedDB-Zugriffsschicht: Downloads, Stücke (Chunks), fertige Dateien, Einstellungen. */

const DB_NAME = 'download-manager';
const DB_VERSION = 1;

export const ITEMS = 'items';
export const CHUNKS = 'chunks';
export const FILES = 'files';
export const SETTINGS = 'settings';

let _db = null;

export function openDB() {
  if (_db) return Promise.resolve(_db);
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, DB_VERSION);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains(ITEMS)) d.createObjectStore(ITEMS, { keyPath: 'id' });
      if (!d.objectStoreNames.contains(CHUNKS)) {
        const s = d.createObjectStore(CHUNKS);
        s.createIndex('itemId', 'itemId', { unique: false });
      }
      if (!d.objectStoreNames.contains(FILES)) d.createObjectStore(FILES);
      if (!d.objectStoreNames.contains(SETTINGS)) d.createObjectStore(SETTINGS);
    };
    r.onsuccess = () => { _db = r.result; resolve(_db); };
    r.onerror = () => reject(r.error);
  });
}

function run(store, mode, fn) {
  return openDB().then(db => new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const r = fn(t.objectStore(store));
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  }));
}

export const putItem = item => run(ITEMS, 'readwrite', s => s.put(item));
export const getAllItems = () => run(ITEMS, 'readonly', s => s.getAll());
export const deleteItem = id => run(ITEMS, 'readwrite', s => s.delete(id));

export const putChunk = (key, rec) => run(CHUNKS, 'readwrite', s => s.put(rec, key));
export const getChunks = itemId =>
  run(CHUNKS, 'readonly', s => s.index('itemId').getAll(IDBKeyRange.only(itemId)));

export function pruneChunks(itemId, keep) {
  return openDB().then(db => new Promise((resolve, reject) => {
    const t = db.transaction(CHUNKS, 'readwrite');
    const store = t.objectStore(CHUNKS);
    const range = IDBKeyRange.bound(itemId + '|', itemId + '|\uffff');
    const rk = store.getAllKeys(range);
    rk.onsuccess = () => { for (const k of rk.result) if (!keep.has(k)) store.delete(k); };
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  }));
}

export const deleteChunks = itemId => pruneChunks(itemId, new Set());

export const putFile = rec => run(FILES, 'readwrite', s => s.put(rec, rec.id));
export const getFile = id => run(FILES, 'readonly', s => s.get(id));
export const deleteFile = id => run(FILES, 'readwrite', s => s.delete(id));

export const loadSettings = () => run(SETTINGS, 'readonly', s => s.get('app'));
export const saveSettings = s => run(SETTINGS, 'readwrite', st => st.put(s, 'app'));
