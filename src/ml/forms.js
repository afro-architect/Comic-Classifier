/**
 * forms.js - live "form sheet" extraction.
 *
 * Reduces the current camera frame to a seen mask plus a short list of boolean
 * primitives (additive and subtractive boxes, rounded boxes, capsules,
 * ellipsoids, cones, frustums, tori). The primitives become construction lines
 * and shape the height field that volume.js builds from the mask (built
 * lazily, only when a panel is drawn).
 *
 * Live frames use classical image analysis on a square copy of the frame (96 to
 * 192 px, chosen in Settings). When a panel is drawn, an optional AI cutout
 * (segment.js, run on a sharper copy of the frame, with extra points on thin
 * parts such as fingers) replaces the mask with a cleaner one, and an optional
 * AI depth estimate (depth.js) adds a measured relief, orders the primitives
 * front to back, and splits the scene into depth layers. Coordinates are
 * normalised to 0..1 of the frame.
 *
 * form = see fit.js
 */

import { buildVolume } from './volume.js';
import { fitCsg, fitComponent, formHeightAt } from './fit.js';
import { buildLayers } from './layers.js';
import { segmentEnabled, segmentFrame, segmentMore, preloadSegmenter } from './segment.js';
import { depthEnabled, depthRelief, depthScene, feedDepth } from './depth.js';
import { grabHires } from '../lib/frameSource.js';

let W = 192;
try {
  const saved = parseInt(localStorage.getItem('cc.detail'), 10);
  if (saved >= 96 && saved <= 192) W = saved;
} catch (e) {
  W = 192;
}
const hasDom = typeof document !== 'undefined';
const MAX_FORMS = 9;

/** Analysis resolution in pixels (square). */
export function detailPx() {
  return W;
}

/** Change the analysis resolution. Samples recorded at another setting should be re-recorded. */
export function setDetailPx(v) {
  W = Math.max(96, Math.min(192, Math.round(v)));
  work = null;
  try {
    localStorage.setItem('cc.detail', String(W));
  } catch (e) {
    /* storage blocked: the setting still holds for this session */
  }
}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

function median(arr) {
  const a = Array.from(arr).sort((x, y) => x - y);
  return a[a.length >> 1];
}

function otsu(vals, max) {
  const BINS = 64;
  const hist = new Float64Array(BINS);
  for (const v of vals) hist[Math.min(BINS - 1, Math.floor((v / max) * BINS))]++;
  const total = vals.length;
  let sumAll = 0;
  for (let i = 0; i < BINS; i++) sumAll += i * hist[i];
  let wB = 0;
  let sumB = 0;
  let best = 0;
  let bestT = 0;
  for (let t = 0; t < BINS; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sumAll - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) {
      best = between;
      bestT = t;
    }
  }
  return ((bestT + 1) / BINS) * max;
}

function label(mask, n) {
  const ids = new Int32Array(n * n).fill(-1);
  const comps = [];
  const stack = [];
  for (let s = 0; s < n * n; s++) {
    if (!mask[s] || ids[s] !== -1) continue;
    const id = comps.length;
    const px = [];
    let touches = false;
    ids[s] = id;
    stack.push(s);
    while (stack.length) {
      const p = stack.pop();
      px.push(p);
      const x = p % n;
      const y = (p / n) | 0;
      if (x === 0 || y === 0 || x === n - 1 || y === n - 1) touches = true;
      if (x > 0 && mask[p - 1] && ids[p - 1] === -1) { ids[p - 1] = id; stack.push(p - 1); }
      if (x < n - 1 && mask[p + 1] && ids[p + 1] === -1) { ids[p + 1] = id; stack.push(p + 1); }
      if (y > 0 && mask[p - n] && ids[p - n] === -1) { ids[p - n] = id; stack.push(p - n); }
      if (y < n - 1 && mask[p + n] && ids[p + n] === -1) { ids[p + n] = id; stack.push(p + n); }
    }
    comps.push({ id, px, area: px.length, touches });
  }
  return { ids, comps };
}

function aabb(px, n) {
  let x0 = n, y0 = n, x1 = 0, y1 = 0;
  for (const p of px) {
    const x = p % n;
    const y = (p / n) | 0;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return { x0, y0, x1, y1, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

function simpleForm(op, px, n) {
  const b = aabb(px, n);
  const fill = px.length / (b.w * b.h);
  return {
    op,
    kind: fill < 0.9 ? 'sphere' : 'box',
    cx: (b.x0 + b.w / 2) / n,
    cy: (b.y0 + b.h / 2) / n,
    w: b.w / n,
    h: b.h / n,
    angle: 0,
  };
}

function dilate(src, n) {
  const out = new Uint8Array(n * n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      let on = 0;
      for (let dy = -1; dy <= 1 && !on; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          const yy = y + dy;
          if (xx >= 0 && yy >= 0 && xx < n && yy < n && src[yy * n + xx]) {
            on = 1;
            break;
          }
        }
      }
      out[y * n + x] = on;
    }
  }
  return out;
}

/**
 * Extra prompts for the AI cutout. Positive points go on parts of the colour
 * mask that sit right next to the cutout but were left out (fingers); one
 * negative point goes where the cutout runs off the frame edge (an arm).
 */
function refinePoints(cmask, soft, n) {
  const N = n * n;
  const positive = [];
  const negative = [];
  const S = new Uint8Array(N);
  let area = 0;
  for (let p = 0; p < N; p++) {
    if (soft[p] > 0.5) {
      S[p] = 1;
      area++;
    }
  }
  if (!cmask || area < 0.03 * N) return { positive, negative };

  let near = S;
  for (let it = 0; it < 6; it++) near = dilate(near, n);
  const cand = new Uint8Array(N);
  for (let p = 0; p < N; p++) if (cmask[p] && !S[p] && near[p]) cand[p] = 1;
  const comps = label(cand, n)
    .comps.filter((c) => c.area >= 6)
    .sort((a, b) => b.area - a.area)
    .slice(0, 4);
  for (const c of comps) {
    let cx = 0;
    let cy = 0;
    for (const p of c.px) { cx += p % n; cy += (p / n) | 0; }
    cx /= c.area;
    cy /= c.area;
    let best = c.px[0];
    let bd = 1e9;
    for (const p of c.px) {
      const d = Math.hypot((p % n) - cx, ((p / n) | 0) - cy);
      if (d < bd) {
        bd = d;
        best = p;
      }
    }
    positive.push({ x: ((best % n) + 0.5) / n, y: (((best / n) | 0) + 0.5) / n });
  }

  // the cutout reaching the frame edge over a short stretch is usually an arm
  let bx = 0;
  let by = 0;
  let bc = 0;
  for (let i = 0; i < n; i++) {
    for (const p of [i, (n - 1) * n + i, i * n, i * n + n - 1]) {
      if (S[p]) {
        bx += p % n;
        by += (p / n) | 0;
        bc++;
      }
    }
  }
  if (bc >= 4 && bc < 0.4 * n && area > 0.08 * N) negative.push({ x: (bx / bc + 0.5) / n, y: (by / bc + 0.5) / n });
  return { positive, negative };
}

function plausible(first, second, n) {
  let a1 = 0;
  let a2 = 0;
  for (let p = 0; p < n * n; p++) {
    if (first[p] > 0.5) a1++;
    if (second[p] > 0.5) a2++;
  }
  return a2 >= 0.6 * a1 && a2 <= 1.5 * a1 + 0.03 * n * n;
}

/** Give each additive primitive the average depth of the object pixels it covers (larger = nearer). */
function assignDepthOrder(sheet) {
  const { n, depth, seen, forms } = sheet;
  for (const f of forms) {
    if (f.op !== 'add') continue;
    let s = 0;
    let c = 0;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const p = y * n + x;
        if (!seen[p] || formHeightAt(f, x, y, n) === -1) continue;
        s += depth[p];
        c++;
      }
    }
    if (c > 10) f.z = s / c;
  }
}

/* ------------------------------------------------------------------ */
/* main extraction (pure: RGBA bytes in, forms out)                    */
/* ------------------------------------------------------------------ */

/** `softIn` (optional): n x n foreground confidence from the AI cutout. */
export function extractFromRGBA(data, n = W, softIn = null) {
  const N = n * n;
  let soft = softIn;

  // background colour = median of the border pixels, per channel
  const br = [], bg = [], bb = [];
  const addBorder = (x, y) => {
    const i = (y * n + x) * 4;
    br.push(data[i]); bg.push(data[i + 1]); bb.push(data[i + 2]);
  };
  for (let i = 0; i < n; i++) {
    addBorder(i, 0); addBorder(i, n - 1); addBorder(0, i); addBorder(n - 1, i);
  }
  const mr = median(br), mg = median(bg), mb = median(bb);

  const dist = new Float32Array(N);
  let maxD = 1;
  for (let p = 0; p < N; p++) {
    const i = p * 4;
    const d = Math.hypot(data[i] - mr, data[i + 1] - mg, data[i + 2] - mb);
    dist[p] = d;
    if (d > maxD) maxD = d;
  }
  const thr = Math.max(34, otsu(dist, maxD));
  let mask = new Uint8Array(N);
  for (let p = 0; p < N; p++) mask[p] = dist[p] > thr ? 1 : 0;

  // one pass of 3x3 majority smoothing to drop speckle
  const sm = new Uint8Array(N);
  for (let y = 1; y < n - 1; y++) {
    for (let x = 1; x < n - 1; x++) {
      let c = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) c += mask[(y + dy) * n + x + dx];
      sm[y * n + x] = c >= 5 ? 1 : 0;
    }
  }
  mask = sm;
  const classical = mask;

  // AI cutout: use it instead of the colour mask when it found a sensible object
  if (soft) {
    const sg = new Uint8Array(N);
    let a = 0;
    for (let p = 0; p < N; p++) {
      if (soft[p] > 0.5) {
        sg[p] = 1;
        a++;
      }
    }
    if (a >= 0.03 * N && a <= 0.8 * N) mask = sg;
    else soft = null;
  }

  const { comps } = label(mask, n);
  const minArea = 0.03 * N;
  const mid = n / 2;
  let main = null;
  let bestScore = 0;
  for (const c of comps) {
    if (c.area < minArea) continue;
    let sx = 0, sy = 0;
    for (const p of c.px) { sx += p % n; sy += (p / n) | 0; }
    const d = Math.hypot(sx / c.area - mid, sy / c.area - mid) / (n * 0.71);
    const score = c.area * (1 - 0.8 * d);
    if (score > bestScore) { bestScore = score; main = c; }
  }
  if (!main || main.area > 0.8 * N) {
    // nothing distinct to draw: an empty frame, or one so busy there is no single object
    let cov = 0;
    let sum = 0;
    let sum2 = 0;
    for (let p = 0; p < N; p++) {
      cov += mask[p];
      const l = 0.299 * data[p * 4] + 0.587 * data[p * 4 + 1] + 0.114 * data[p * 4 + 2];
      sum += l;
      sum2 += l * l;
    }
    const std = Math.sqrt(Math.max(0, sum2 / N - (sum / N) ** 2));
    return cov / N > 0.4 || std > 40 ? { forms: [], source: 'none', crowded: true } : null;
  }

  // boolean primitives: the best-fitting body, then residual additions and cut-aways
  const forms = fitCsg(mask, main, n, 3);
  if (!forms.length) forms.push(simpleForm('add', main.px, n));

  // subtractive: enclosed holes (background not connected to the border)
  const bgMask = new Uint8Array(N);
  for (let p = 0; p < N; p++) bgMask[p] = mask[p] ? 0 : 1;
  const bgLab = label(bgMask, n);
  const mainBox = aabb(main.px, n);
  const holes = bgLab.comps
    .filter((c) => !c.touches && c.area >= 0.012 * N)
    .filter((c) => {
      const b = aabb(c.px, n);
      return b.x0 >= mainBox.x0 && b.x1 <= mainBox.x1 && b.y0 >= mainBox.y0 && b.y1 <= mainBox.y1;
    })
    .sort((a, b) => b.area - a.area)
    .slice(0, 2);
  for (const h of holes) forms.push(simpleForm('sub', h.px, n));

  if (holes.length) {
    const f0 = forms[0];
    if (f0.kind === 'cone') {
      // a body with a hole through it (mug, ring, handle) is a frustum, not a pointed cone
      f0.kind = 'frustum';
      if (f0.hw1 < f0.hw0) f0.hw1 = f0.hw0 * 0.35;
      else f0.hw0 = f0.hw1 * 0.35;
    } else if (f0.kind === 'sphere') {
      const hb = aabb(holes[0].px, n);
      const hx = (hb.x0 + hb.w / 2) / n;
      const hy = (hb.y0 + hb.h / 2) / n;
      const near = Math.hypot(hx - f0.cx, hy - f0.cy) < 0.2 * Math.min(f0.w, f0.h);
      const big = holes[0].area >= 0.12 * (Math.PI / 4) * f0.w * f0.h * N;
      if (near && big) f0.kind = 'torus';
    }
  }

  // additive: separate blobs (handles, fingers, attachments, a second object); with the
  // AI cutout even small ones count, and each gets its own best-fitting primitive
  const extraMin = soft ? 0.004 : 0.02;
  const extras = comps
    .filter((c) => c.id !== main.id && c.area >= extraMin * N)
    .sort((a, b) => b.area - a.area)
    .slice(0, soft ? 5 : 2);
  for (const e of extras) {
    const f = soft ? fitComponent(e.px, n) : null;
    if (f) {
      f.op = 'add';
      forms.push(f);
    } else forms.push(simpleForm('add', e.px, n));
  }

  // everything the camera saw: the main object plus any extra blobs
  const seen = new Uint8Array(N);
  for (const p of main.px) seen[p] = 1;
  for (const e of extras) for (const p of e.px) seen[p] = 1;

  // a busy scene: several sizeable blobs, or most of the frame counts as foreground
  let coverage = 0;
  for (let p = 0; p < N; p++) coverage += mask[p];
  const blobs = comps.filter((c) => c.area >= 0.015 * N).length;
  const crowded = !soft && (blobs >= 4 || coverage / N > 0.55);

  return { forms: forms.slice(0, MAX_FORMS), source: 'live', seen, n, crowded, data, soft: soft || undefined, cmask: classical };
}

/* ------------------------------------------------------------------ */
/* silhouette descriptor (stored with every training sample)           */
/* ------------------------------------------------------------------ */

export const SHAPE_DIMS = 27;

// the descriptor keeps its four kind slots (box, cylinder, sphere, cone) so stored samples stay valid
function descKind(f) {
  if (!f) return -1;
  switch (f.kind) {
    case 'box':
      return 0;
    case 'sphere':
      return 2;
    case 'cone':
      return 3;
    case 'frustum': {
      const hi = Math.max(f.hw0 || 0, f.hw1 || 0, 1e-6);
      const lo = Math.min(f.hw0 || 0, f.hw1 || 0);
      return lo / hi < 0.62 ? 3 : 1;
    }
    default:
      return 1; // cylinder, rounded box, capsule, torus
  }
}

/**
 * 27 numbers: fill, log aspect, bbox share of frame, holes, form kind (4),
 * compactness, a reserved slot, 16-bin radial outline profile, and a trailing
 * 1 meaning "this descriptor is real". Needs only the mask and the forms, so
 * it is cheap enough to compute on every frame.
 */
export function shapeFrom(res) {
  const v = new Float32Array(SHAPE_DIMS);
  if (!res || !res.seen) return v;
  const n = res.n;
  const seen = res.seen;
  let cx = 0, cy = 0, area = 0, x0 = n, y0 = n, x1 = 0, y1 = 0, edge = 0;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const p = y * n + x;
      if (!seen[p]) continue;
      cx += x; cy += y; area++;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (x === 0 || y === 0 || x === n - 1 || y === n - 1 || !seen[p - 1] || !seen[p + 1] || !seen[p - n] || !seen[p + n]) edge++;
    }
  }
  if (!area) return v;
  cx /= area; cy /= area;
  const bw = x1 - x0 + 1;
  const bh = y1 - y0 + 1;
  v[0] = area / (bw * bh);
  v[1] = Math.log(bw / bh);
  v[2] = (bw * bh) / (n * n);
  v[3] = Math.min(3, res.forms.filter((f) => f.op === 'sub').length) / 3;
  const k = descKind(res.forms[0]);
  if (k >= 0) v[4 + k] = 1;
  v[8] = Math.min(4, (edge * edge) / (4 * Math.PI * area)) / 4;
  const scale = Math.sqrt(area);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      if (!seen[y * n + x]) continue;
      const a = Math.atan2(y - cy, x - cx);
      const bin = Math.min(15, Math.floor(((a + Math.PI) / (2 * Math.PI)) * 16));
      const r = Math.min(3, Math.hypot(x - cx, y - cy) / scale) / 3;
      if (r > v[10 + bin]) v[10 + bin] = r;
    }
  }
  v[SHAPE_DIMS - 1] = 1;
  return v;
}

/** Descriptor of the most recently observed frame. */
export function currentShape() {
  return shapeFrom(latest);
}

/* ------------------------------------------------------------------ */
/* live observation + per-panel snapshots                              */
/* ------------------------------------------------------------------ */

let work = null;
let latest = null;
let lastSrc = null;
let lastHi = null;
const cache = new Map();

// no object found in the live frame
const NONE = { forms: [], source: 'none' };

// panel rebuilt with no stored frame (restored session)
const FALLBACK = {
  forms: [{ op: 'add', kind: 'box', cx: 0.5, cy: 0.5, w: 0.55, h: 0.55, angle: 0 }],
  source: 'fallback',
};

let scene = { unknown: false, reason: null };

/** engine.js reports whether the current frame matches anything trained on. */
export function markScene(info) {
  scene = info;
}

/** What the latest frame analysis found. */
export function sceneState() {
  return { object: !!latest && latest.source === 'live', crowded: !!(latest && latest.crowded) };
}

/** Called with the 224px capture canvas on every embed. */
export function observe(src) {
  if (!hasDom) return;
  try {
    preloadSegmenter();
    lastSrc = src;
    // a sharper copy of the same frame for the cutout and depth models
    lastHi = grabHires(448);
    feedDepth(lastHi || src);
    if (!work) {
      work = document.createElement('canvas');
      work.width = W;
      work.height = W;
    }
    const ctx = work.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(src, 0, 0, W, W);
    latest = extractFromRGBA(ctx.getImageData(0, 0, W, W).data, W);
  } catch (e) {
    latest = null;
  }
}

/**
 * What the camera saw for one panel. The first (live) build snapshots the
 * newest frame analysis, optionally refines the mask with the AI cutout (and
 * extra prompts for fingers and arms), adds the AI depth relief, orders the
 * primitives and splits the scene into layers, then builds its height field
 * and outlines (the costly part, done once per panel rather than every
 * frame); later rebuilds (thumbnails, exports) reuse that snapshot.
 */
export function resolveForms(input) {
  const key = `${input.panelIndex}|${input.label}|${Math.round((input.confidence || 0) * 50)}`;
  const live = input.t && Date.now() - input.t < 1500;
  if (live) {
    if (latest && latest.seen && !latest.vol) {
      const pic = lastHi || lastSrc;
      if (segmentEnabled() && pic && !latest.soft) {
        let soft = segmentFrame(pic, latest.n);
        if (soft) {
          const pts = refinePoints(latest.cmask, soft, latest.n);
          if (pts.positive.length || pts.negative.length) {
            const more = segmentMore(latest.n, pts.positive, pts.negative);
            if (more && plausible(soft, more, latest.n)) soft = more;
          }
          const again = extractFromRGBA(latest.data, latest.n, soft);
          if (again && again.seen) latest = again;
        }
      }
      if (depthEnabled() && !latest.depth) {
        try {
          const rel = depthRelief(latest.seen, latest.n);
          if (rel) {
            latest.depth = rel;
            assignDepthOrder(latest);
            const scene3 = depthScene(latest.n);
            if (scene3) latest.layers = buildLayers(scene3, latest.seen, latest.n);
          }
        } catch (e) {
          /* no depth: the fitted primitives shape the relief */
        }
      }
      try {
        latest.vol = buildVolume(latest.data, latest.n, latest);
        if (latest.vol) latest.vol.layers = latest.layers || null;
      } catch (e) {
        latest.vol = null;
      }
    }
    const snap = {
      ...(latest || NONE),
      data: undefined,
      soft: undefined,
      depth: undefined,
      cmask: undefined,
      unknown: scene.unknown,
      reason: scene.reason,
    };
    cache.set(key, snap);
    if (cache.size > 60) cache.delete(cache.keys().next().value);
    return snap;
  }
  return cache.get(key) || FALLBACK;
}

let construction = true;
try {
  construction = typeof localStorage === 'undefined' || localStorage.getItem('cc.construction') !== 'off';
} catch (e) {
  construction = true;
}

export function constructionOn() {
  return construction;
}

export function setConstructionOn(v) {
  construction = !!v;
  try {
    localStorage.setItem('cc.construction', v ? 'on' : 'off');
  } catch (e) {
    /* storage blocked: the setting still holds for this session */
  }
}
