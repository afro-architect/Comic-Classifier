/**
 * segment.js - optional AI cutout of the object in the middle of the frame.
 *
 * Uses Google's MediaPipe Interactive Segmenter (MagicTouch, ~30 MB, runs on
 * the device through WebAssembly). It is loaded from public CDNs the first
 * time it is needed and cached by the browser afterwards. If it cannot load,
 * everything falls back to the classical mask, so nothing breaks.
 *
 * The segmenter is prompted with a positive point at the centre of the frame
 * and returns a soft 0..1 mask of the object under it. Extra positive points
 * (thin parts such as fingers) and negative points (an arm running off the
 * frame) can be added against the same pinned image. It runs once per drawn
 * panel (not per camera frame), which keeps the live bars smooth.
 */

const BASE = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision';
const MODEL =
  'https://storage.googleapis.com/mediapipe-models/interactive_segmenter_v2/magic_touch/int8/1/interactive_segmentation.task';

let enabled = true;
try {
  enabled = typeof localStorage === 'undefined' || localStorage.getItem('cc.segment') !== 'off';
} catch (e) {
  enabled = true;
}

let status = 'idle'; // idle | loading | ready | failed
let loading = null;
let failures = 0;
let pinned = false;
let lastObjects = null;
let lastJoints = null; // for each hand followed, 21 joints (0..1 across the frame) when the cutout was guided by a detected hand

/** Joints of the hand the last cutout followed, scaled to an n x n grid, or null. */
/** Everyday objects the object finder saw with the last hand cutout: {label, score, box:[x0,y0,x1,y1]} in n x n grid units. */
export function handObjects(n) {
  return lastObjects ? lastObjects.map((o) => ({ ...o, box: o.box.map((v) => v * n) })) : [];
}

export function handJoints(n) {
  return lastJoints ? lastJoints.map((H) => H.map(([x, y]) => [x * n, y * n])) : null;
}

let findObjects = true;
try {
  findObjects = typeof localStorage === 'undefined' || localStorage.getItem('cc.objects') !== 'off';
} catch (e) {
  findObjects = true;
}
export function objectsEnabled() {
  return findObjects;
}
export function setObjectsEnabled(v) {
  findObjects = !!v;
  try {
    localStorage.setItem('cc.objects', v ? 'on' : 'off');
  } catch (e) {
    /* storage blocked: the setting still holds for this session */
  }
}

export function segmentEnabled() {
  return enabled;
}

export function segmentStatus() {
  return status;
}

export function setSegmentEnabled(v) {
  enabled = !!v;
  try {
    localStorage.setItem('cc.segment', v ? 'on' : 'off');
  } catch (e) {
    /* storage blocked: the setting still holds for this session */
  }
  if (enabled) preloadSegmenter();
}

let worker = null;
let nextId = 1;
const waiting = new Map(); // request id -> resolve

function startWorker() {
  worker = new Worker(new URL('./segment.worker.js', import.meta.url));
  worker.onmessage = (ev) => {
    const m = ev.data;
    if (m.type === 'ready') {
      status = 'ready';
      return;
    }
    if (m.type === 'failed') {
      console.warn('AI cutout could not start:', m.error);
      status = 'failed';
      for (const r of waiting.values()) r(null);
      waiting.clear();
      return;
    }
    const r = waiting.get(m.id);
    if (r) {
      waiting.delete(m.id);
      r(m);
    }
  };
  worker.onerror = (e) => {
    console.warn('AI cutout worker error:', e && e.message);
    status = 'failed';
    for (const r of waiting.values()) r(null);
    waiting.clear();
  };
  worker.postMessage({ type: 'init', base: BASE, model: MODEL });
}

export function preloadSegmenter() {
  if (!enabled || loading || status === 'ready' || status === 'failed') return loading;
  if (typeof window === 'undefined' || typeof Worker === 'undefined') return null;
  status = 'loading';
  loading = Promise.resolve();
  try {
    startWorker();
  } catch (e) {
    status = 'failed';
  }
  return loading;
}

/** Resample a segmenter mask to an n x n Float32Array of foreground confidence (0..1). */
function toSoft(w, h, raw, n) {
  if (!w || !h || raw.length < w * h) return null;
  const out = new Float32Array(n * n);
  for (let y = 0; y < n; y++) {
    const sy = Math.max(0, Math.min(h - 1, ((y + 0.5) / n) * h - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(h - 1, y0 + 1);
    const fy = sy - y0;
    for (let x = 0; x < n; x++) {
      const sx = Math.max(0, Math.min(w - 1, ((x + 0.5) / n) * w - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(w - 1, x0 + 1);
      const fx = sx - x0;
      const top = raw[y0 * w + x0] * (1 - fx) + raw[y0 * w + x1] * fx;
      const bot = raw[y1 * w + x0] * (1 - fx) + raw[y1 * w + x1] * fx;
      out[y * n + x] = top * (1 - fy) + bot * fy;
    }
  }
  return out;
}


/** Send a request to the worker; resolves to the n x n soft mask, or null. The page never waits on the model. */
function ask(msg, transfer, n) {
  return new Promise((resolve) => {
    const id = nextId++;
    const timer = setTimeout(() => {
      waiting.delete(id);
      resolve(null);
    }, 30000);
    waiting.set(id, (m) => {
      clearTimeout(timer);
      if (!m || m.error || !m.raw) {
        failures++;
        if (failures >= 3) status = 'failed';
        resolve(null);
        return;
      }
      failures = 0;
      if (m.id !== undefined && msg.type === 'frame') { lastJoints = m.joints || null; lastObjects = m.joints ? m.objects || [] : null; }
      resolve(toSoft(m.w, m.h, m.raw, n));
    });
    try {
      worker.postMessage({ ...msg, id }, transfer);
    } catch (e) {
      waiting.delete(id);
      clearTimeout(timer);
      resolve(null);
    }
  });
}

/**
 * Pin the canvas/image and resolve to an n x n confidence mask for the object at the
 * centre, or null when the segmenter is off, not ready or fails. Runs in a worker.
 */
// skipHands: cut out what is in the middle (a held mug) instead of following the finger joints
export async function segmentFrame(src, n, skipHands = false) {
  if (!enabled || status !== 'ready' || !worker || !src) return null;
  try {
    const bitmap = await createImageBitmap(src);
    pinned = false;
    const out = await ask({ type: 'frame', skipHands, findObjects, bitmap, positives: [], negatives: [] }, [bitmap], n);
    pinned = !!out;
    return out;
  } catch (e) {
    pinned = false;
    return null;
  }
}

/** Segment the same pinned image again with extra points (fingers) and cut-away points (an arm). */
/** Ask what is at some points, without the centre-point default. Only after a frame was cut out. */
export async function segmentProbe(n, positives, negatives) {
  if (!enabled || status !== 'ready' || !worker || !pinned) return null;
  return ask({ type: 'more', noCenter: true, positives: positives || [], negatives: negatives || [] }, [], n);
}

export async function segmentMore(n, positives, negatives) {
  if (!enabled || status !== 'ready' || !worker || !pinned) return null;
  return ask({ type: 'more', positives: positives || [], negatives: negatives || [] }, [], n);
}
