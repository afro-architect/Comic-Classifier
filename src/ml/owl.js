/**
 * owl.js - optional "look for anything" mode.
 *
 * Runs OWL-ViT (Apache-2.0, Xenova/owlvit-base-patch32) through Transformers.js. Unlike the small
 * object finder, which knows 80 fixed everyday things, this one is asked for things by name, so it
 * can look for a white cane, a crutch or a wheelchair. It is a large download (about 155 MB), so it
 * is OFF until the person turns it on, and it only runs when a panel is made.
 */

const LIB = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3';
const MODEL = 'Xenova/owlvit-base-patch32';

// what we ask for -> the name we use, and the lowest score we trust (set from our own photo tests)
const ASK = [
  ['white cane', 'cane', 0.06],
  ['walking stick', 'cane', 0.06],
  ['crutch', 'cane', 0.06],
  ['wheelchair', 'wheelchair', 0.15],
  ['coffee mug', 'cup', 0.15],
  ['smartphone', 'cell phone', 0.15],
  ['water bottle', 'bottle', 0.15],
  ['book', 'book', 0.15],
  ['headphones', 'headphones', 0.2],
];
const QUERIES = ASK.map((a) => a[0]);

let enabled = false;
try {
  enabled = typeof localStorage !== 'undefined' && localStorage.getItem('cc.owl') === 'on';
} catch (e) {
  enabled = false;
}
let status = 'idle'; // idle | loading | ready | failed
let loading = null;
let mod = null;
let pipe = null;

export function owlEnabled() {
  return enabled;
}
export function owlStatus() {
  return status;
}
export function setOwlEnabled(v) {
  enabled = !!v;
  try {
    localStorage.setItem('cc.owl', v ? 'on' : 'off');
  } catch (e) {
    /* storage blocked: the setting still holds for this session */
  }
  if (enabled) preloadOwl();
}

export function preloadOwl() {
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
      pipe = await mod.pipeline('zero-shot-object-detection', MODEL, { device: 'wasm', dtype: 'q8' });
      status = 'ready';
    } catch (e) {
      pipe = null;
      status = 'failed';
    }
  })();
  return loading;
}

/** Things found in a canvas: [{label, score, box:[x0,y0,x1,y1] in n x n grid units, owl:true}]. Empty when off, not ready or failed. */
export async function owlFind(src, n) {
  if (!enabled || !src) return [];
  await preloadOwl();
  if (status !== 'ready' || !pipe) return [];
  try {
    const out = await pipe(mod.RawImage.fromCanvas(src), QUERIES, { threshold: 0.05, topk: 20, percentage: true });
    const found = [];
    for (const r of out) {
      const a = ASK.find((q) => q[0] === r.label);
      if (!a || r.score < a[2]) continue;
      const b = r.box;
      // a cane is long and thin; anything stubbier at a low score is more likely a false alarm
      if (a[1] === 'cane') {
        const bw = (b.xmax - b.xmin) * (src.width || 1) || 1e-6;
        const bh = (b.ymax - b.ymin) * (src.height || 1) || 1e-6;
        if (Math.max(bw, bh) / Math.min(bw, bh) < 3) continue;
      }
      found.push({ label: a[1], asked: a[0], score: r.score, owl: true, box: [b.xmin * n, b.ymin * n, b.xmax * n, b.ymax * n] });
    }
    found.sort((x, y) => y.score - x.score);
    const seen = {};
    return found.filter((f) => (seen[f.label] = (seen[f.label] || 0) + 1) <= 3);
  } catch (e) {
    return [];
  }
}
