/**
 * locate.js - crop the frame to what is being shown before the classifier reads it.
 */
import { pickSubject } from './subject.js';

let worker = null;
let loading = null;
let ready = false;
let nextId = 1;
const waiting = new Map();
let onReady = null;

/** Resolves true when the finders are loaded, false if they cannot run here. */
export function preloadLocator() {
  if (loading) return loading;
  loading = new Promise((resolve) => {
    onReady = resolve;
    try {
      worker = new Worker(new URL('./locate.worker.js', import.meta.url));
    } catch (e) {
      resolve(false);
      return;
    }
    worker.onmessage = (ev) => {
      const m = ev.data;
      if (m.type === 'ready' || m.type === 'failed') {
        ready = m.type === 'ready';
        if (!ready) console.warn('subject finder could not start:', m.error);
        onReady(ready);
        return;
      }
      waiting.get(m.id)?.(m);
      waiting.delete(m.id);
    };
    worker.onerror = () => {
      ready = false;
      onReady(false);
    };
    worker.postMessage({ type: 'init' });
  });
  return loading;
}

async function detect(canvas) {
  const bitmap = await createImageBitmap(canvas);
  return new Promise((resolve) => {
    const id = nextId++;
    const timer = setTimeout(() => {
      waiting.delete(id);
      resolve(null);
    }, 8000);
    waiting.set(id, (m) => {
      clearTimeout(timer);
      resolve(m.error ? null : m);
    });
    worker.postMessage({ type: 'find', id, bitmap }, [bitmap]);
  });
}

/** square: a square canvas of the frame. Resolves to { box, by } (fractions) or null. */
export async function locate(square) {
  if (!ready) return null;
  let seen = await detect(square);
  if (!seen) return null;
  let found = pickSubject(seen.hands, seen.objects);
  if (found) return found;
  // small or far-off subjects: look again at the middle of the frame, enlarged
  const z = document.createElement('canvas');
  z.width = square.width;
  z.height = square.height;
  const s = square.width;
  z.getContext('2d').drawImage(square, 0.15 * s, 0.15 * s, 0.7 * s, 0.7 * s, 0, 0, s, s);
  seen = await detect(z);
  if (!seen) return null;
  const back = (o) => ({ ...o, box: o.box.map((v) => 0.15 + 0.7 * v) });
  found = pickSubject(seen.hands.map(back), seen.objects.map(back));
  return found;
}

let recent = null; // { found, t }
let pending = null;

/** For recording: keep sampling at full rate, reusing a box found a moment ago while the next one is worked out. */
export async function locateWhileRecording(square) {
  if (!pending) {
    pending = locate(square)
      .catch(() => null)
      .then((found) => {
        recent = { found, t: Date.now() };
        pending = null;
      });
  }
  if (!recent || Date.now() - recent.t > 700) await pending;
  return recent?.found || null;
}
