/**
 * storage.js — session persistence.
 *
 * The session (classes, samples with their embeddings and silhouette shapes,
 * and the comic strip) is saved in IndexedDB; small settings go in
 * localStorage. Everything falls back to an in-memory store when the browser
 * blocks storage (private windows, sandboxed previews), so the app still works
 * for the life of the tab. The async API shape is unchanged for callers.
 */

const MEM = new Map();
const DB_NAME = 'comic-classifier';
const STORE = 'kv';

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') return resolve(null);
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch (e) {
      resolve(null);
    }
    return undefined;
  });
  return dbPromise;
}

export async function idbSet(key, value) {
  MEM.set(key, value);
  const db = await openDb();
  if (!db) return true;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(value, key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch (e) {
      resolve(false);
    }
  });
}

export async function idbGet(key) {
  const db = await openDb();
  if (db) {
    const v = await new Promise((resolve) => {
      try {
        const req = db.transaction(STORE).objectStore(STORE).get(key);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(undefined);
      } catch (e) {
        resolve(undefined);
      }
    });
    if (v !== undefined) return v;
  }
  return MEM.has(key) ? MEM.get(key) : null;
}

export async function idbDel(key) {
  MEM.delete(key);
  const db = await openDb();
  if (!db) return;
  await new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch (e) {
      resolve();
    }
  });
}

export function lsGet(key, fallback = null) {
  try {
    const raw = localStorage.getItem(`cc:${key}`);
    if (raw !== null) return JSON.parse(raw);
  } catch (e) {
    /* blocked or corrupt: fall through to memory */
  }
  return MEM.has(key) ? MEM.get(key) : fallback;
}

export function lsSet(key, value) {
  MEM.set(key, value);
  try {
    localStorage.setItem(`cc:${key}`, JSON.stringify(value));
  } catch (e) {
    /* blocked: memory copy still holds for this tab */
  }
}

/* ---- session serialisation ---- */

export function serialiseClasses(classes) {
  return classes.map((c) => ({
    id: c.id,
    name: c.name,
    samples: c.samples.map((s) => ({ id: s.id, thumb: s.thumb, emb: Array.from(s.emb) })),
  }));
}

export function deserialiseClasses(raw) {
  if (!Array.isArray(raw)) return null;
  return raw.map((c) => ({
    id: c.id,
    name: c.name,
    samples: (c.samples || []).map((s) => ({ id: s.id, thumb: s.thumb, emb: Float32Array.from(s.emb) })),
  }));
}
