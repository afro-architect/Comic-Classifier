/**
 * locate.js - crop the frame to what is being shown before the classifier reads it.
 */
import { findSubject } from './subject.js';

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
  const s = square.width;
  const view = document.createElement('canvas');
  view.width = s;
  view.height = s;
  const ctx = view.getContext('2d');
  return findSubject((k) => {
    ctx.fillStyle = '#777';
    ctx.fillRect(0, 0, s, s);
    ctx.drawImage(square, (s * (1 - k)) / 2, (s * (1 - k)) / 2, s * k, s * k);
    return detect(view);
  });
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
