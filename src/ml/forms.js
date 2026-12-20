/**
 * forms.js - live "form sheet" extraction.
 *
 * Reduces the current camera frame to a seen mask plus a short list of boolean
 * primitives (additive and subtractive boxes, cylinders, spheres, cones). The
 * primitives become construction lines and shape the height field that
 * volume.js builds from the mask (built lazily, only when a panel is drawn).
 *
 * Live frames use classical image analysis on a square copy of the frame (96 to
 * 192 px, chosen in Settings). When a panel is drawn, an optional AI cutout
 * (segment.js) replaces the mask with a cleaner one. Coordinates are
 * normalised to 0..1 of the frame.
 *
 * form = { op: 'add' | 'sub', kind: 'box' | 'sphere' | 'cylinder' | 'cone',
 *          cx, cy, w, h, angle, apex? }
 */

import { buildVolume } from './volume.js';
import { segmentEnabled, segmentFrame, preloadSegmenter } from './segment.js';

let W = 192;
try {
  const saved = parseInt(localStorage.getItem('cc.detail'), 10);
  if (saved >= 96 && saved <= 192) W = saved;
} catch (e) {
  W = 192;
}
const hasDom = typeof document !== 'undefined';
const MAX_FORMS = 5;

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

/* ------------------------------------------------------------------ */
/* main extraction (pure: RGBA bytes in, forms out)                    */
/* ------------------------------------------------------------------ */

/** `soft` (optional): n x n foreground confidence from the AI cutout. */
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

  // moments -> principal axis
  let cx = 0, cy = 0;
  for (const p of main.px) { cx += p % n; cy += (p / n) | 0; }
  cx /= main.area; cy /= main.area;
  let xx = 0, yy = 0, xy = 0;
  for (const p of main.px) {
    const dx = (p % n) - cx;
    const dy = ((p / n) | 0) - cy;
    xx += dx * dx; yy += dy * dy; xy += dx * dy;
  }
  xx /= main.area; yy /= main.area; xy /= main.area;
  const tr = xx + yy;
  const det = xx * yy - xy * xy;
  const disc = Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
  const l1 = tr / 2 + disc;
  const l2 = Math.max(1e-6, tr / 2 - disc);
  let A = l1 / l2 < 1.15 ? 0 : 0.5 * Math.atan2(2 * xy, xx - yy);
  if (Math.abs(A) < 0.12) A = 0;
  if (Math.abs(Math.abs(A) - Math.PI / 2) < 0.12) A = A > 0 ? Math.PI / 2 : -Math.PI / 2;
  const project = (ang) => {
    const ca = Math.cos(ang), sa = Math.sin(ang);
    let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9;
    const pts = new Float32Array(main.px.length * 2);
    let k = 0;
    for (const p of main.px) {
      const dx = (p % n) - cx;
      const dy = ((p / n) | 0) - cy;
      const u = dx * ca + dy * sa;
      const v = -dx * sa + dy * ca;
      pts[k++] = u;
      pts[k++] = v;
      if (u < u0) u0 = u;
      if (u > u1) u1 = u;
      if (v < v0) v0 = v;
      if (v > v1) v1 = v;
    }
    return { ang, ca, sa, u0, u1, v0, v1, pts, area: (u1 - u0 + 1) * (v1 - v0 + 1) };
  };
  // prefer an axis-aligned frame when it fits about as tightly as the principal one
  let fit = project(A);
  if (A !== 0) {
    const flat = project(0);
    if (flat.area <= fit.area * 1.1) fit = flat;
  }
  A = fit.ang;
  const cA = fit.ca, sA = fit.sa;
  const uMin = fit.u0, uMax = fit.u1, vMin = fit.v0, vMax = fit.v1;
  const uv = fit.pts;
  const bw = uMax - uMin + 1;
  const bh = vMax - vMin + 1;
  const cu = (uMin + uMax) / 2;
  const cv = (vMin + vMax) / 2;
  const toWorld = (u, v) => ({ x: cx + u * cA - v * sA, y: cy + u * sA + v * cA });
  const centre = toWorld(cu, cv);

  // corner occupancy (0..1) in the oriented box, plus end widths for taper
  const corner = [0, 0, 0, 0]; // -u-v, +u-v, +u+v, -u+v
  const bins = [0, 0, 0, 0];
  for (let i = 0; i < uv.length; i += 2) {
    const fu = (uv[i] - uMin) / bw;
    const fv = (uv[i + 1] - vMin) / bh;
    const left = fu < 0.25, right = fu > 0.75, top = fv < 0.25, bot = fv > 0.75;
    if (left && top) corner[0]++;
    if (right && top) corner[1]++;
    if (right && bot) corner[2]++;
    if (left && bot) corner[3]++;
    bins[Math.min(3, Math.floor(fu * 4))]++;
  }
  const cArea = 0.0625 * bw * bh;
  const cf = corner.map((c) => Math.min(1, c / cArea));
  const avgCorner = (cf[0] + cf[1] + cf[2] + cf[3]) / 4;
  const taper = bins[3] ? bins[0] / bins[3] : 1;
  const dec = bins[0] > bins[1] * 1.08 && bins[1] > bins[2] * 1.08 && bins[2] > bins[3] * 1.08;
  const inc = bins[3] > bins[2] * 1.08 && bins[2] > bins[1] * 1.08 && bins[1] > bins[0] * 1.08;
  const aspect = bw / bh;

  let kind;
  let apex;
  if (avgCorner >= 0.72) kind = 'box';
  else if ((dec || inc) && (taper > 1.6 || taper < 0.62) && aspect >= 0.9) {
    kind = 'cone';
    apex = taper > 1 ? 1 : -1; // narrow end is the apex
  } else if (avgCorner < 0.45) kind = aspect < 1.25 && aspect > 0.8 ? 'sphere' : 'cylinder';
  else kind = aspect >= 1.25 || aspect <= 0.8 ? 'cylinder' : 'box';

  const forms = [{
    op: 'add', kind, cx: centre.x / n, cy: centre.y / n, w: bw / n, h: bh / n, angle: A, ...(apex ? { apex } : {}),
  }];

  // subtractive: one empty corner on an otherwise solid box -> notch
  if (kind === 'box') {
    const empty = cf.findIndex((v) => v < 0.3);
    if (empty !== -1) {
      const others = cf.filter((_, i) => i !== empty);
      if (others.every((v) => v > 0.7)) {
        const su = empty === 1 || empty === 2 ? 1 : -1;
        const sv = empty >= 2 ? 1 : -1;
        const nc = toWorld(cu + su * (bw / 2 - bw * 0.19), cv + sv * (bh / 2 - bh * 0.19));
        forms.push({ op: 'sub', kind: 'box', cx: nc.x / n, cy: nc.y / n, w: (bw * 0.38) / n, h: (bh * 0.38) / n, angle: A });
      }
    }
  }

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
  // a body with a hole through it (mug, ring, handle) reads as a cylinder, not a cone
  if (holes.length && forms[0].kind === 'cone') {
    forms[0].kind = 'cylinder';
    delete forms[0].apex;
  }

  // additive: separate blobs (handles, attachments, a second object)
  const extras = comps
    .filter((c) => c.id !== main.id && c.area >= 0.02 * N)
    .sort((a, b) => b.area - a.area)
    .slice(0, 2);
  for (const e of extras) forms.push(simpleForm('add', e.px, n));

  // everything the camera saw: the main object plus any extra blobs
  const seen = new Uint8Array(N);
  for (const p of main.px) seen[p] = 1;
  for (const e of extras) for (const p of e.px) seen[p] = 1;

  // a busy scene: several sizeable blobs, or most of the frame counts as foreground
  let coverage = 0;
  for (let p = 0; p < N; p++) coverage += mask[p];
  const blobs = comps.filter((c) => c.area >= 0.015 * N).length;
  const crowded = !soft && (blobs >= 4 || coverage / N > 0.55);

  return { forms: forms.slice(0, MAX_FORMS), source: 'live', seen, n, crowded, data, soft: soft || undefined };
}

/* ------------------------------------------------------------------ */
/* silhouette descriptor (stored with every training sample)           */
/* ------------------------------------------------------------------ */

export const SHAPE_DIMS = 27;
const KINDS = ['box', 'cylinder', 'sphere', 'cone'];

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
  const k = KINDS.indexOf(res.forms[0] && res.forms[0].kind);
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
 * newest frame analysis, optionally refines the mask with the AI cutout, and
 * builds its height field and outlines (the costly part, done once per panel
 * rather than every frame); later rebuilds (thumbnails, exports) reuse that
 * snapshot.
 */
export function resolveForms(input) {
  const key = `${input.panelIndex}|${input.label}|${Math.round((input.confidence || 0) * 50)}`;
  const live = input.t && Date.now() - input.t < 1500;
  if (live) {
    if (latest && latest.seen && !latest.vol) {
      if (segmentEnabled() && lastSrc && !latest.soft) {
        const soft = segmentFrame(lastSrc, latest.n);
        if (soft) {
          const again = extractFromRGBA(latest.data, latest.n, soft);
          if (again && again.seen) latest = again;
        }
      }
      try {
        latest.vol = buildVolume(latest.data, latest.n, latest);
      } catch (e) {
        latest.vol = null;
      }
    }
    const snap = { ...(latest || NONE), data: undefined, soft: undefined, unknown: scene.unknown, reason: scene.reason };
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
