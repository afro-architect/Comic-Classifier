/**
 * forms.js - live "form sheet" extraction.
 *
 * Reduces the current camera frame to a seen mask plus a short list of boolean
 * primitives (additive and subtractive boxes, rounded boxes, capsules,
 * ellipsoids, cones, frustums, tori). The primitives become construction lines
 * and shape the height field that volume.js builds from the mask.
 *
 * Live frames use classical image analysis on a square copy of the frame (96 to
 * 192 px, chosen in Settings), at most a few times a second. Once an object has
 * held steady for a moment, the heavy work (AI cutout with extra prompts for
 * fingers, AI depth, depth layers, the height field) runs in the background in
 * short steps with pauses between them, so taps stay responsive, and the result
 * is kept ready for the next panel. A status feed (getAnalysis) tells the
 * interface which step is running. Coordinates are normalised to 0..1.
 *
 * form = see fit.js
 */

import { buildVolume } from './volume.js';
import { fitCsg, fitComponent, formHeightAt } from './fit.js';
import { buildLayers } from './layers.js';
import { pickHeld, probePoints, shapeHeld } from './held.js';
import { segmentEnabled, segmentStatus, segmentFrame, segmentMore, segmentProbe, handJoints, handObjects, preloadSegmenter } from './segment.js';
import { owlEnabled, owlFind } from './owl.js';
import { depthEnabled, depthRelief, depthScene, feedDepth } from './depth.js';
import { grabHires, hasCrop, cropIsObject } from '../lib/frameSource.js';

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
/* status feed for the interface                                       */
/* ------------------------------------------------------------------ */

const A = { stage: 'idle', since: Date.now() };
const subs = new Set();
let lastObs = 0;

function setStage(stage, since) {
  if (A.stage === stage) return;
  A.stage = stage;
  A.since = since || Date.now();
  subs.forEach((f) => {
    try {
      f();
    } catch (e) {
      /* a listener failed: ignore */
    }
  });
}

/** { stage, since, lastObs }: stage is idle, crowded, paused, watching, cutout, fingers, depth, drawing or ready. */
export function getAnalysis() {
  return { stage: A.stage, since: A.since, lastObs };
}

export function subscribeAnalysis(fn) {
  subs.add(fn);
  return () => subs.delete(fn);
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
  for (let it = 0; it < 8; it++) near = dilate(near, n);
  const cand = new Uint8Array(N);
  for (let p = 0; p < N; p++) if (cmask[p] && !S[p] && near[p]) cand[p] = 1;
  const comps = label(cand, n)
    .comps.filter((c) => c.area >= 3)
    .sort((a, b) => b.area - a.area)
    .slice(0, 5);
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

/** Size and centre of the seen mask, to tell when the object has changed. */
function sigOf(res) {
  if (!res || !res.seen) return null;
  const n = res.n;
  let a = 0;
  let sx = 0;
  let sy = 0;
  for (let p = 0; p < n * n; p++) {
    if (res.seen[p]) {
      a++;
      sx += p % n;
      sy += (p / n) | 0;
    }
  }
  return a ? { a, cx: sx / a / n, cy: sy / a / n } : null;
}

/* ------------------------------------------------------------------ */
/* main extraction (pure: RGBA bytes in, forms out)                    */
/* ------------------------------------------------------------------ */

/** `softIn` (optional): n x n foreground confidence from the AI cutout. */
export function extractFromRGBA(data, n = W, softIn = null, minFrac = 0.03) {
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
  const bgLen = Math.hypot(mr, mg, mb);
  // how noisy the background itself is: a quiet wall lets faint objects (a white mug on
  // white, dark skin on a dark surface) through; a noisy one keeps the old floor of 34
  let devSum = 0;
  for (let i = 0; i < br.length; i++) devSum += Math.hypot(br[i] - mr, bg[i] - mg, bb[i] - mb);
  const floor = Math.min(34, Math.max(14, 4 * (devSum / br.length)));

  // two distance maps: raw colour distance (keeps skin and dark objects honest) and a
  // shadow-aware one (a cast shadow is the background colour made darker, same hue)
  const dist = new Float32Array(N);
  const distS = new Float32Array(N);
  let maxD = 1;
  let maxS = 1;
  for (let p = 0; p < N; p++) {
    const i = p * 4;
    const d = Math.hypot(data[i] - mr, data[i + 1] - mg, data[i + 2] - mb);
    let ds = d;
    if (bgLen > 40) {
      const k = (data[i] * mr + data[i + 1] * mg + data[i + 2] * mb) / (bgLen * bgLen);
      if (k > 0.45 && k < 1) {
        const res = Math.hypot(data[i] - k * mr, data[i + 1] - k * mg, data[i + 2] - k * mb);
        // very tight: skin and other real objects differ in hue from the wall, shadows do not
        if (res < 0.05 * bgLen) ds = Math.min(d, res * 1.5);
      }
    }
    dist[p] = d;
    distS[p] = ds;
    if (d > maxD) maxD = d;
    if (ds > maxS) maxS = ds;
  }
  const maskOf = (dd, mx) => {
    const thr = Math.max(floor, otsu(dd, mx));
    const m = new Uint8Array(N);
    for (let p = 0; p < N; p++) m[p] = dd[p] > thr ? 1 : 0;
    // one pass of 3x3 majority smoothing to drop speckle
    const sm = new Uint8Array(N);
    for (let y = 1; y < n - 1; y++) {
      for (let x = 1; x < n - 1; x++) {
        let c = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) c += m[(y + dy) * n + x + dx];
        sm[y * n + x] = c >= 5 ? 1 : 0;
      }
    }
    return sm;
  };
  const classical = maskOf(dist, maxD); // raw: used for finger recovery and mug openings
  let mask = maskOf(distS, maxS); // shadow-aware: used when there is no AI cutout
  {
    // a white mug on a white wall is "the background, darker", exactly like a shadow. If the
    // shadow-aware mask lost most of what the raw one found, trust the raw one.
    let ar = 0;
    let as = 0;
    for (let p = 0; p < N; p++) {
      ar += classical[p];
      as += mask[p];
    }
    if (ar >= 0.03 * N && as < 0.3 * ar) mask = classical;
  }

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
    if (a >= minFrac * N && a <= 0.8 * N) {
      mask = sg;
      // the cutout tends to fill handle loops and the mouth of a mug; the colour mask still
      // shows them as enclosed background, so cut those openings back out
      const inv = new Uint8Array(N);
      for (let p = 0; p < N; p++) inv[p] = classical[p] ? 0 : 1;
      for (const c of label(inv, n).comps) {
        if (c.touches || c.area < 0.004 * N || c.area > 0.08 * N) continue;
        let inside = 0;
        for (const p of c.px) if (mask[p]) inside++;
        if (inside < 0.9 * c.area) continue;
        for (const p of c.px) mask[p] = 0;
      }
    } else soft = null;
  }

  const { comps } = label(mask, n);
  const minArea = minFrac * N;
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
  const holeMin = soft ? 0.004 : 0.012;
  const holes = bgLab.comps
    .filter((c) => !c.touches && c.area >= holeMin * N)
    .filter((c) => {
      const b = aabb(c.px, n);
      return b.x0 >= mainBox.x0 && b.x1 <= mainBox.x1 && b.y0 >= mainBox.y0 && b.y1 <= mainBox.y1;
    })
    .sort((a, b) => b.area - a.area)
    .slice(0, soft ? 3 : 2);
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
  // once the AI cutout is ready it picks the object out of a busy scene, so a busy
  // colour mask is no reason to refuse; only flag crowding when it cannot help
  const aiReady = segmentEnabled() && segmentStatus() === 'ready';
  const crowded = !soft && !aiReady && (blobs >= 4 || coverage / N > 0.55);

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
/* live observation, background preparation, per-panel snapshots       */
/* ------------------------------------------------------------------ */

let work = null;
let latest = null;
let lastSrc = null;
let lastHi = null;
let lastExtract = 0;
let lastProbe = 0;
let probing = false;
let probe = null; // { soft, t }: AI cutout of a frame the colour mask found nothing in
let lastDepthFeed = 0;
let objSince = 0;
let lastObj = 0;
let prepBusy = false;
let ready = null; // { res, t, sig }
let epoch = 0; // goes up when the subject changes, so an older drawing is not reused
const calls = [];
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

/** The classifier now sees something else: forget the drawing made for the last thing. */
export function dropPrepared() {
  epoch++;
  ready = null;
}

/** True when a finished drawing is waiting for the next panel. */
export function prepReady() {
  return !!ready && Date.now() - ready.t < 8000;
}

/** What the latest frame analysis found. */
export function sceneState() {
  return { object: !!latest && latest.source === 'live', crowded: !!(latest && latest.crowded) };
}

/**
 * The heavy per-panel work as a list of steps: each `yield` names the step about to
 * run, so the caller can show it and give the browser a breather before it starts.
 * `ctx.res` is the extraction result being improved; `pic` is the sharp frame.
 */
/** Bounding box of the followed hands, on the n x n grid, and the share of the frame it covers. */
function handBox(hands, n) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const H of hands) {
    for (const [x, y] of H) {
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (!(x1 > x0 && y1 > y0)) return null;
  return { x0: x0 / n, y0: y0 / n, x1: x1 / n, y1: y1 / n, area: ((x1 - x0) * (y1 - y0)) / (n * n) };
}

/** A square crop of the frame around the hand box: a sharp copy for the models and an n x n copy of the pixels. */
function cropAround(pic, box, n) {
  try {
    const W = pic.width || pic.videoWidth || pic.naturalWidth;
    const H = pic.height || pic.videoHeight || pic.naturalHeight;
    if (!W || !H) return null;
    const cx = ((box.x0 + box.x1) / 2) * W;
    const cy = ((box.y0 + box.y1) / 2) * H;
    const side = Math.min(Math.min(W, H), Math.max((box.x1 - box.x0) * W, (box.y1 - box.y0) * H) * 2.6);
    const sx = Math.max(0, Math.min(W - side, cx - side / 2));
    const sy = Math.max(0, Math.min(H - side, cy - side / 2));
    const big = document.createElement('canvas');
    big.width = 448;
    big.height = 448;
    big.getContext('2d').drawImage(pic, sx, sy, side, side, 0, 0, 448, 448);
    const small = document.createElement('canvas');
    small.width = n;
    small.height = n;
    const g = small.getContext('2d', { willReadFrequently: true });
    g.drawImage(big, 0, 0, n, n);
    return { big, data: g.getImageData(0, 0, n, n).data };
  } catch (e) {
    return null;
  }
}

function* enrichSteps(ctx, pic) {
  let res = ctx.res;
  if (segmentEnabled() && pic && !res.soft) {
    // `run` is async (the cutout works in a background worker); the caller awaits it and
    // sends the result back in. A caller that cannot wait gets undefined and skips the cutout.
    let soft = yield { stage: 'cutout', run: () => segmentFrame(pic, res.n, cropIsObject()) };
    let joints = soft ? handJoints(res.n) : null;
    const box = joints ? handBox(joints, res.n) : null;
    if (box && box.area < 0.1) {
      // a small hand in a big scene: look again at a square around the hand, so it gets the whole grid
      const crop = cropAround(pic, box, res.n);
      if (crop) {
        const soft2 = yield { stage: 'cutout', run: () => segmentFrame(crop.big, res.n) };
        const joints2 = soft2 ? handJoints(res.n) : null;
        const box2 = joints2 ? handBox(joints2, res.n) : null;
        if (soft2 && box2 && box2.area > box.area * 1.5) {
          soft = soft2;
          joints = joints2;
          res = { ...res, data: crop.data };
          ctx.res = res;
        }
      }
    }
    if (soft) {
      let held = null;
      let heldObj = null;
      let whole = null; // hand and object together, in case the object cannot be fitted on its own
      if (joints && joints.length) {
        // is the hand touching an object the object finder named (a cup, a phone, a book)?
        let objs = handObjects(res.n);
        if (owlEnabled()) {
          // the "look for anything" model, asked for canes, wheelchairs and everyday things by name
          const more = yield { stage: 'held', run: () => owlFind(pic, res.n) };
          if (more && more.length) objs = objs.concat(more);
        }
        for (const H of joints.slice(0, 2)) {
          const cand = pickHeld(H, res.n, objs);
          if (!cand) continue;
          const { pos, neg } = probePoints(cand, H, res.n);
          const probe = yield { stage: 'held', run: () => segmentProbe(res.n, pos, neg) };
          held = shapeHeld(cand, res.n, probe ? probe : null, soft);
          // the object joins the cutout, so it is drawn with the hand
          const N = res.n;
          // keep the object and the hand around it; the long arm and the body are left out
          const merged = new Float32Array(N * N);
          {
            const [bx0, by0, bx1, by1] = cand.box;
            const pm = cand.palm * 1.2;
            for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if (x >= bx0 - pm && x <= bx1 + pm && y >= by0 - pm && y <= by1 + pm) merged[y * N + x] = soft[y * N + x];
          }
          if (held.from === 'cutout' && probe) {
            for (let i = 0; i < N * N; i++) if (probe[i] > 0.5) merged[i] = Math.max(merged[i], 1);
          } else {
            const [x0, y0, x1, y1] = cand.box;
            for (let y = Math.max(0, Math.floor(y0)); y <= Math.min(N - 1, Math.ceil(y1)); y++) for (let x = Math.max(0, Math.floor(x0)); x <= Math.min(N - 1, Math.ceil(x1)); x++) merged[y * N + x] = 1;
          }
          soft = merged;
          if (held.from === 'cutout' && probe) {
            const om = new Float32Array(N * N);
            for (let i = 0; i < N * N; i++) om[i] = probe[i] > 0.5 ? 1 : 0;
            heldObj = { mask: om };
            whole = soft.slice();
            // the hand's own mask must not contain the object
            for (let i = 0; i < N * N; i++) if (om[i]) soft[i] = 0;
          }
          break;
        }
      }
      // a detected hand already guided the cutout; the finger-point refinement is for the centre-point method
      const pts = joints ? { positive: [], negative: [] } : refinePoints(res.cmask, soft, res.n);
      if (pts.positive.length || pts.negative.length) {
        const more = yield { stage: 'fingers', run: () => segmentMore(res.n, pts.positive, pts.negative) };
        if (more && plausible(soft, more, res.n)) soft = more;
      }
      yield 'fingers';
      const again = extractFromRGBA(res.data, res.n, soft);
      if (again && again.seen) {
        // a held object with its own clean outline is fitted on its own (cylinder, handle opening),
        // then joined to the hand, so the hand does not swallow it
        if (heldObj && again.forms) {
          try {
            const objRes = extractFromRGBA(res.data, res.n, heldObj.mask, 0.01);
            if (objRes && objRes.seen && objRes.forms && objRes.forms.length && objRes.source === 'live') {
              for (let i = 0; i < again.seen.length; i++) if (objRes.seen[i]) again.seen[i] = 1;
              again.forms = objRes.forms.concat(again.forms).slice(0, MAX_FORMS);
              heldObj.done = true;
            }
          } catch (e) {
            /* keep the hand-only drawing */
          }
        }
        // the object was taken out of the hand's mask: if it could not be added back, keep it
        const both = heldObj && !heldObj.done ? extractFromRGBA(res.data, res.n, whole) : null;
        res = both?.seen ? both : again;
        ctx.res = res;
      }
      if (joints) {
        res.hand = joints;
        res.held = held && heldObj && heldObj.done ? { ...held, composed: true } : held;
      }
    }
  }
  if (depthEnabled() && !res.depth) {
    yield 'depth';
    try {
      const rel = depthRelief(res.seen, res.n);
      if (rel) {
        res.depth = rel;
        assignDepthOrder(res);
        const scene3 = depthScene(res.n);
        if (scene3) res.layers = buildLayers(scene3, res.seen, res.n);
      }
    } catch (e) {
      /* no depth: the fitted primitives shape the relief */
    }
  }
  yield 'drawing';
  try {
    res.vol = buildVolume(res.data, res.n, res);
    if (res.vol) res.vol.layers = res.layers || null;
  } catch (e) {
    res.vol = null;
  }
}

const pause = () => new Promise((r) => setTimeout(r, 40));

async function runPrep(base) {
  prepBusy = true;
  const started = epoch;
  const sig = sigOf(base);
  const ctx = { res: base };
  try {
    const gen = enrichSteps(ctx, grabHires(448) || lastSrc);
    let step = gen.next();
    while (!step.done) {
      const v = step.value;
      setStage(typeof v === 'string' ? v : v.stage);
      // eslint-disable-next-line no-await-in-loop
      await pause();
      if (Date.now() - lastObs > 3000) {
        setStage('idle');
        return;
      }
      let out;
      if (v && v.run) {
        try {
          // eslint-disable-next-line no-await-in-loop
          out = await v.run();
        } catch (e) {
          out = null;
        }
      }
      step = gen.next(out);
    }
    // a rough colour-only drawing does not count as finished while the cutout can still be had
    const detailed = !!ctx.res?.soft || !segmentEnabled() || segmentStatus() === 'failed';
    if (started === epoch && detailed && ctx.res && ctx.res.vol !== undefined) {
      ready = { res: ctx.res, t: Date.now(), sig };
      setStage('ready', ready.t);
    } else setStage('idle');
  } catch (e) {
    setStage('idle');
  } finally {
    prepBusy = false;
  }
}

function maybePrep(now, recording) {
  if (prepBusy) return;
  if (recording) {
    setStage('paused');
    return;
  }
  const sc = latest;
  if (!sc || sc.source !== 'live' || !sc.seen) {
    setStage(sc && sc.crowded ? 'crowded' : 'idle');
    return;
  }
  if (ready && now - ready.t < 5000) {
    setStage('ready', ready.t);
    return;
  }
  if (!objSince || now - objSince < 600) {
    setStage('watching', objSince || now);
    return;
  }
  runPrep(sc);
}

let held = false;
/** The record button is held: skip the heavy background drawing. */
export function setRecording(v) {
  held = !!v;
}

/** Called with the 224px capture canvas on every embed. */
export function observe(src) {
  if (!hasDom) return;
  const now = Date.now();
  lastObs = now;
  calls.push(now);
  while (calls.length && now - calls[0] > 1000) calls.shift();
  // seven or more captures a second means samples are being recorded
  const recording = held || calls.length >= 7;
  try {
    preloadSegmenter();
    lastSrc = src;
    if (!recording && now - lastDepthFeed >= 2000) {
      lastDepthFeed = now;
      lastHi = grabHires(448);
      feedDepth(lastHi || src);
    }
    if (latest && now - lastExtract < 250) {
      maybePrep(now, recording);
      return;
    }
    lastExtract = now;
    if (!work) {
      work = document.createElement('canvas');
      work.width = W;
      work.height = W;
    }
    const ctx = work.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(src, 0, 0, W, W);
    const px = ctx.getImageData(0, 0, W, W).data;
    latest = extractFromRGBA(px, W);
    // the colour mask finds nothing when the object is close to the background's colour
    // (white mug on a white wall, dark skin on a dark surface); ask the AI cutout instead
    if (!(latest && latest.source === 'live') && !recording && !prepBusy && segmentEnabled() && segmentStatus() === 'ready') {
      if (now - lastProbe >= 2500 && !probing) {
        lastProbe = now;
        probing = true;
        segmentFrame(lastHi || src, W)
          .then((soft) => {
            let a = 0;
            if (soft) for (let i = 0; i < soft.length; i++) if (soft[i] > 0.5) a++;
            const c = soft ? soft[((W / 2) | 0) * W + ((W / 2) | 0)] : 0;
            probe = soft && c > 0.5 && a >= 0.03 * W * W && a <= 0.8 * W * W ? { soft, t: Date.now() } : null;
          })
          .catch(() => {
            probe = null;
          })
          .finally(() => {
            probing = false;
          });
      }
      if (probe && Date.now() - probe.t < 4000) {
        const alt = extractFromRGBA(px, W, probe.soft);
        if (alt && alt.source === 'live') latest = alt;
      }
    }

    if (latest && latest.source === 'live') {
      if (!objSince) objSince = now;
      lastObj = now;
      const sg = sigOf(latest);
      // with a found hand or object, a shifting background must not throw the finished drawing away
      if (!hasCrop() && ready && sg && ready.sig) {
        const moved = Math.hypot(sg.cx - ready.sig.cx, sg.cy - ready.sig.cy);
        if (moved > 0.15 || Math.abs(sg.a - ready.sig.a) > 0.35 * ready.sig.a) ready = null;
      }
    } else if (now - lastObj > 1200) {
      objSince = 0;
      ready = null;
    }
    maybePrep(now, recording);
  } catch (e) {
    latest = null;
  }
}

/**
 * What the camera saw for one panel. Normally the background preparation has
 * already finished, so this just snapshots it. If it has not, the same steps run
 * here in one go. Later rebuilds (thumbnails, exports) reuse the stored snapshot.
 */
export function resolveForms(input) {
  const key = `${input.panelIndex}|${input.label}|${Math.round((input.confidence || 0) * 50)}`;
  const live = input.t && Date.now() - input.t < 1500;
  if (live) {
    let src = latest;
    // a detailed drawing from a little while ago beats a fresh rough one
    if (ready && Date.now() - ready.t < 30000) src = ready.res;
    else if (latest && latest.seen && !latest.vol) {
      const ctx = { res: latest };
      // eslint-disable-next-line no-empty, no-unused-vars
      for (const _step of enrichSteps(ctx, lastHi || lastSrc)) {}
      latest = ctx.res;
      src = latest;
    }
    const snap = {
      ...(src || NONE),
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
  // input.sheet is the copy saved with the panel, so drawings survive a reload
  const saved = cache.get(key) || input.sheet;
  if (saved) return saved;
  return FALLBACK;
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
