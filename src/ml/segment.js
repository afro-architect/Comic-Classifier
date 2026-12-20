/**
 * segment.js - optional AI cutout of the object in the middle of the frame.
 *
 * Uses Google's MediaPipe Interactive Segmenter (MagicTouch, ~30 MB, runs on
 * the device through WebAssembly). It is loaded from public CDNs the first
 * time it is needed and cached by the browser afterwards. If it cannot load,
 * everything falls back to the classical mask, so nothing breaks.
 *
 * The segmenter is prompted with one positive point at the centre of the
 * frame and returns a soft 0..1 mask of the object under it. It runs once per
 * drawn panel (not per camera frame), which keeps the live bars smooth.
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

let segmenter = null;
let status = 'idle'; // idle | loading | ready | failed
let loading = null;
let failures = 0;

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

/** Start downloading the model in the background (safe to call repeatedly). */
export function preloadSegmenter() {
  if (!enabled || loading || status === 'ready' || status === 'failed') return loading;
  if (typeof window === 'undefined') return null;
  status = 'loading';
  loading = (async () => {
    try {
      const mod = await import(/* @vite-ignore */ `${BASE}/vision_bundle.mjs`);
      const vision = await mod.FilesetResolver.forVisionTasks(`${BASE}/wasm`);
      try {
        segmenter = await mod.InteractiveSegmenter.createFromOptions(vision, {
          baseOptions: { modelAssetPath: MODEL, delegate: 'CPU' },
        });
      } catch (e) {
        segmenter = await mod.InteractiveSegmenter.createFromOptions(vision, {
          baseOptions: { modelAssetPath: MODEL, delegate: 'GPU' },
        });
      }
      status = 'ready';
    } catch (e) {
      status = 'failed';
    }
  })();
  return loading;
}

/**
 * Segment the canvas/image and return an n x n Float32Array of foreground
 * confidence (0..1), or null when the segmenter is off, not ready or fails.
 */
export function segmentFrame(src, n) {
  if (!enabled || status !== 'ready' || !segmenter || !src) return null;
  try {
    segmenter.setImage(src);
    const mask = segmenter.segment([{ brushMode: 1, point: [{ x: 0.5, y: 0.5 }], isCompleted: true }]);
    const w = mask.width;
    const h = mask.height;
    const raw = new Float32Array(mask.getAsFloat32Array());
    mask.close();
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
  } catch (e) {
    failures++;
    if (failures >= 3) status = 'failed';
    return null;
  }
}
