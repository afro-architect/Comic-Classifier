/**
 * depth.js - optional AI depth relief.
 *
 * Runs Depth Anything V2 (small) through Transformers.js, loaded from a public
 * CDN the first time it is needed and cached by the browser afterwards. It
 * estimates how near each pixel is, from one ordinary camera frame. That
 * replaces the guessed dome in the height field with a measured relief, and
 * lets the scene be split into near, mid and far layers.
 *
 * Inference runs in the background every couple of seconds (never blocking
 * the live bars); a panel uses the newest result if it is recent and lines up
 * with the object. If the model cannot load, nothing changes.
 */

import { segmentStatus } from './segment.js';

const LIB = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3';
const MODEL = 'onnx-community/depth-anything-v2-small';
const EVERY_MS = 2000;
const FRESH_MS = 6000;

let enabled = true;
try {
  enabled = typeof localStorage === 'undefined' || localStorage.getItem('cc.depth') !== 'off';
} catch (e) {
  enabled = true;
}

let status = 'idle'; // idle | loading | ready | failed
let loading = null;
let mod = null;
let pipe = null;
let busy = false;
let lastRun = 0;
let fails = 0;
let last = null;

export function depthEnabled() {
  return enabled;
}

export function depthStatus() {
  return status;
}

export function setDepthEnabled(v) {
  enabled = !!v;
  try {
    localStorage.setItem('cc.depth', v ? 'on' : 'off');
  } catch (e) {
    /* storage blocked: the setting still holds for this session */
  }
  if (enabled) preloadDepth();
}

export function preloadDepth() {
  if (!enabled || loading || status === 'ready' || status === 'failed') return loading;
  if (typeof window === 'undefined') return null;
  status = 'loading';
  loading = (async () => {
    try {
      mod = await import(/* @vite-ignore */ LIB);
      try {
        mod.env.backends.onnx.wasm.proxy = true;
      } catch (e) {
        /* older runtime: stay on the main thread */
      }
      const tries = [];
      if (typeof navigator !== 'undefined' && navigator.gpu) tries.push({ device: 'webgpu', dtype: 'fp16' });
      tries.push({ device: 'wasm', dtype: 'q8' });
      for (const t of tries) {
        try {
          pipe = await mod.pipeline('depth-estimation', MODEL, t);
          break;
        } catch (e) {
          pipe = null;
        }
      }
      status = pipe ? 'ready' : 'failed';
    } catch (e) {
      status = 'failed';
    }
  })();
  return loading;
}

/** Called with the camera capture canvas on every frame; does real work at most every couple of seconds. */
export function feedDepth(src) {
  if (!enabled || typeof document === 'undefined' || document.hidden || !src) return;
  if (segmentStatus() === 'loading') return; // take turns downloading
  preloadDepth();
  if (status !== 'ready' || busy || !pipe) return;
  const now = Date.now();
  if (now - lastRun < EVERY_MS) return;
  busy = true;
  lastRun = now;
  try {
    // the pixels are read immediately, so the canvas can be reused for the next frame
    const img = mod.RawImage.fromCanvas(src);
    pipe(img)
      .then((out) => {
        const d = out.depth;
        last = { data: new Uint8Array(d.data), w: d.width, h: d.height, t: now };
        fails = 0;
      })
      .catch(() => {
        fails++;
        if (fails >= 3) status = 'failed';
      })
      .finally(() => {
        busy = false;
      });
  } catch (e) {
    busy = false;
    fails++;
    if (fails >= 3) status = 'failed';
  }
}

function clampTo(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

/** The newest depth result resampled to n x n, 0..1 with larger = nearer, or null when stale. */
export function depthScene(n) {
  if (!enabled || !last || Date.now() - last.t > FRESH_MS) return null;
  const { data, w, h } = last;
  const d = new Float32Array(n * n);
  for (let y = 0; y < n; y++) {
    const sy = clampTo(((y + 0.5) / n) * h - 0.5, 0, h - 1);
    const y0 = Math.floor(sy);
    const y1 = Math.min(h - 1, y0 + 1);
    const fy = sy - y0;
    for (let x = 0; x < n; x++) {
      const sx = clampTo(((x + 0.5) / n) * w - 0.5, 0, w - 1);
      const x0 = Math.floor(sx);
      const x1 = Math.min(w - 1, x0 + 1);
      const fx = sx - x0;
      const top = data[y0 * w + x0] * (1 - fx) + data[y0 * w + x1] * fx;
      const bot = data[y1 * w + x0] * (1 - fx) + data[y1 * w + x1] * fx;
      d[y * n + x] = (top * (1 - fy) + bot * fy) / 255;
    }
  }
  return d;
}

/**
 * Relief for the object: an n x n Float32Array, 0 at the background level and
 * up to 1 at the nearest part of the object. Null when there is no recent
 * result, or it does not line up with the object (the object is not nearer
 * than its surroundings).
 */
export function depthRelief(seen, n) {
  const d = depthScene(n);
  if (!d) return null;
  const N = n * n;
  // surroundings = pixels well outside the object
  let cur = seen;
  for (let it = 0; it < 3; it++) {
    const nx = new Uint8Array(N);
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        let on = 0;
        for (let dy = -1; dy <= 1 && !on; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            const yy = y + dy;
            if (xx >= 0 && yy >= 0 && xx < n && yy < n && cur[yy * n + xx]) {
              on = 1;
              break;
            }
          }
        }
        nx[y * n + x] = on;
      }
    }
    cur = nx;
  }
  const bgVals = [];
  const inVals = [];
  for (let p = 0; p < N; p++) {
    if (!cur[p]) bgVals.push(d[p]);
    if (seen[p]) inVals.push(d[p]);
  }
  if (bgVals.length < 0.1 * N || inVals.length < 20) return null;
  bgVals.sort((p, q) => p - q);
  inVals.sort((p, q) => p - q);
  const bg = bgVals[bgVals.length >> 1];
  const top = inVals[Math.min(inVals.length - 1, Math.floor(inVals.length * 0.95))];
  const mean = inVals.reduce((s, v) => s + v, 0) / inVals.length;
  if (top - bg < 0.08 || mean - bg < 0.04) return null;
  const rel = new Float32Array(N);
  for (let p = 0; p < N; p++) if (seen[p]) rel[p] = clampTo((d[p] - bg) / (top - bg), 0, 1);
  return rel;
}
