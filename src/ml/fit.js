/**
 * fit.js - fit boolean primitives (a small CSG model) to a silhouette.
 *
 * fitCsg(mask, comp, n, maxForms) -> forms
 *
 * Step 1 fits the best single primitive to the object's mask by overlap
 * (intersection over union), trying box, rounded box, capsule, ellipse and
 * (when the sides taper) cone or frustum, in a few orientations.
 * Step 2 looks at what is left over: mask pixels the primitives miss become
 * extra additive primitives, and primitive pixels that are not in the mask
 * (notches at the edge) become subtractive ones. Up to a few rounds.
 *
 * form = { op, kind, cx, cy, w, h, angle, hw0?, hw1?, apex?, iou? }
 * Coordinates are normalised to 0..1 of the frame. For cone and frustum,
 * hw0 / hw1 are the half-widths at the -u and +u ends of the long (u) axis.
 */

const PI = Math.PI;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function label(mask, n) {
  const ids = new Int32Array(n * n).fill(-1);
  const comps = [];
  const stack = [];
  for (let s = 0; s < n * n; s++) {
    if (!mask[s] || ids[s] !== -1) continue;
    const id = comps.length;
    const px = [];
    ids[s] = id;
    stack.push(s);
    while (stack.length) {
      const p = stack.pop();
      px.push(p);
      const x = p % n;
      const y = (p / n) | 0;
      if (x > 0 && mask[p - 1] && ids[p - 1] === -1) { ids[p - 1] = id; stack.push(p - 1); }
      if (x < n - 1 && mask[p + 1] && ids[p + 1] === -1) { ids[p + 1] = id; stack.push(p + 1); }
      if (y > 0 && mask[p - n] && ids[p - n] === -1) { ids[p - n] = id; stack.push(p - n); }
      if (y < n - 1 && mask[p + n] && ids[p + n] === -1) { ids[p + n] = id; stack.push(p + n); }
    }
    comps.push({ id, px, area: px.length });
  }
  return { comps };
}

function inRound(au, av, a, b, r) {
  const qx = au - (a - r);
  const qy = av - (b - r);
  if (qx <= 0 || qy <= 0) return true;
  return qx * qx + qy * qy <= r * r;
}

/** Is local point (u, v) inside a primitive of half-extents a, b? Units are arbitrary but consistent. */
export function containsLocal(kind, a, b, hw0, hw1, u, v) {
  const au = Math.abs(u);
  const av = Math.abs(v);
  if (au > a || av > b) return false;
  switch (kind) {
    case 'sphere':
    case 'torus':
      return (u / a) ** 2 + (v / b) ** 2 <= 1;
    case 'roundbox':
      return inRound(au, av, a, b, Math.min(a, b) * 0.5);
    case 'capsule':
      return inRound(au, av, a, b, Math.min(a, b));
    case 'cone':
    case 'frustum': {
      const t = (u + a) / (2 * a);
      return av <= hw0 + (hw1 - hw0) * t;
    }
    default:
      return true;
  }
}

function areaOf(kind, a, b, hw0, hw1) {
  switch (kind) {
    case 'sphere':
      return PI * a * b;
    case 'roundbox': {
      const r = Math.min(a, b) * 0.5;
      return 4 * a * b - (4 - PI) * r * r;
    }
    case 'capsule': {
      const r = Math.min(a, b);
      return 4 * a * b - (4 - PI) * r * r;
    }
    case 'cone':
    case 'frustum':
      return (hw0 + hw1) * 2 * a;
    default:
      return 4 * a * b;
  }
}

/** Normalised 0..1 height of a primitive's surface at pixel (x, y), -1 outside, -2 = use the generic profile. */
export function formHeightAt(f, x, y, n) {
  const dx = (x + 0.5) / n - f.cx;
  const dy = (y + 0.5) / n - f.cy;
  const ca = Math.cos(f.angle || 0);
  const sa = Math.sin(f.angle || 0);
  const u = dx * ca + dy * sa;
  const v = -dx * sa + dy * ca;
  const a = f.w / 2;
  const b = f.h / 2;
  const hw0 = f.hw0 ?? b;
  const hw1 = f.hw1 ?? b;
  if (!containsLocal(f.kind, a, b, hw0, hw1, u, v)) return -1;
  const au = Math.abs(u);
  const av = Math.abs(v);
  switch (f.kind) {
    case 'sphere':
      return Math.sqrt(Math.max(0, 1 - (u / a) ** 2 - (v / b) ** 2));
    case 'torus':
      return -2;
    case 'box':
      return Math.min(1, Math.min(a - au, b - av) / (0.14 * Math.min(a, b) + 1e-6));
    case 'cone':
    case 'frustum': {
      const t = (u + a) / (2 * a);
      const hw = Math.max(1e-6, hw0 + (hw1 - hw0) * t);
      const q = clamp(v / hw, -1, 1);
      return Math.sqrt(Math.max(0, 1 - q * q));
    }
    default: {
      // cylinder-like (cylinder, rounded box, capsule): round about the long axis
      const along = a >= b;
      const R = Math.min(a, b);
      const L = Math.max(a, b);
      const s = along ? au : av;
      const c = along ? av : au;
      const reach = Math.max(0, L - R);
      const dd = Math.hypot(Math.max(0, s - reach), c);
      return Math.sqrt(Math.max(0, 1 - (dd / R) ** 2));
    }
  }
}

function fitInFrame(px, n, cx, cy, ang, area) {
  const ca = Math.cos(ang);
  const sa = Math.sin(ang);
  const m = px.length;
  const us = new Float32Array(m);
  const vs = new Float32Array(m);
  let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9;
  for (let i = 0; i < m; i++) {
    const p = px[i];
    const dx = (p % n) - cx;
    const dy = ((p / n) | 0) - cy;
    const u = dx * ca + dy * sa;
    const v = -dx * sa + dy * ca;
    us[i] = u;
    vs[i] = v;
    if (u < u0) u0 = u;
    if (u > u1) u1 = u;
    if (v < v0) v0 = v;
    if (v > v1) v1 = v;
  }
  const bw = u1 - u0 + 1;
  const bh = v1 - v0 + 1;
  if (bw < 2 || bh < 2) return null;
  const cu = (u0 + u1) / 2;
  const cv = (v0 + v1) / 2;
  const a = bw / 2;
  const b = bh / 2;

  // half-width of the shape along the u axis, fitted with a straight line (taper)
  const K = 24;
  const vmin = new Float32Array(K).fill(1e9);
  const vmax = new Float32Array(K).fill(-1e9);
  for (let i = 0; i < m; i++) {
    const k = Math.min(K - 1, Math.floor(((us[i] - u0) / bw) * K));
    if (vs[i] < vmin[k]) vmin[k] = vs[i];
    if (vs[i] > vmax[k]) vmax[k] = vs[i];
  }
  let sn = 0, st = 0, stt = 0, sh = 0, sth = 0;
  for (let k = 0; k < K; k++) {
    if (vmax[k] < vmin[k]) continue;
    const t = (k + 0.5) / K;
    const hh = (vmax[k] - vmin[k] + 1) / 2;
    sn++; st += t; stt += t * t; sh += hh; sth += t * hh;
  }
  let hw0 = b;
  let hw1 = b;
  const den = sn * stt - st * st;
  if (sn >= 4 && Math.abs(den) > 1e-9) {
    const slope = (sn * sth - st * sh) / den;
    const icpt = (sh - slope * st) / sn;
    hw0 = icpt;
    hw1 = icpt + slope;
  }
  hw0 = clamp(hw0, 0, b);
  hw1 = clamp(hw1, 0, b);

  const kinds = ['box', 'roundbox', 'capsule', 'sphere'];
  const hi = Math.max(hw0, hw1, 1e-6);
  const lo = Math.min(hw0, hw1);
  if (lo / hi < 0.85) kinds.push(lo < 0.1 * hi ? 'cone' : 'frustum');

  let best = null;
  for (const kind of kinds) {
    let h0 = hw0;
    let h1 = hw1;
    if (kind === 'cone') {
      if (hw0 < hw1) h0 = 0;
      else h1 = 0;
    }
    let inter = 0;
    for (let i = 0; i < m; i++) if (containsLocal(kind, a, b, h0, h1, us[i] - cu, vs[i] - cv)) inter++;
    const C = areaOf(kind, a, b, h0, h1);
    const iou = inter / (area + C - inter);
    const score = iou + (kind === 'box' ? 0.012 : 0);
    if (!best || score > best.score) best = { kind, h0, h1, iou, score };
  }

  const wx = cx + cu * ca - cv * sa;
  const wy = cy + cu * sa + cv * ca;
  const form = {
    op: 'add',
    kind: best.kind,
    cx: (wx + 0.5) / n,
    cy: (wy + 0.5) / n,
    w: bw / n,
    h: bh / n,
    angle: ang,
    iou: best.iou,
  };
  if (best.kind === 'cone' || best.kind === 'frustum') {
    form.hw0 = best.h0 / n;
    form.hw1 = best.h1 / n;
    form.apex = best.h1 < best.h0 ? 1 : -1;
  }
  return { form, iou: best.iou };
}

/** Best single primitive for one connected set of pixel indices. */
export function fitComponent(px, n) {
  const area = px.length;
  if (area < 6) return null;
  let cx = 0;
  let cy = 0;
  for (const p of px) { cx += p % n; cy += (p / n) | 0; }
  cx /= area;
  cy /= area;
  let xx = 0, yy = 0, xy = 0;
  for (const p of px) {
    const dx = (p % n) - cx;
    const dy = ((p / n) | 0) - cy;
    xx += dx * dx; yy += dy * dy; xy += dx * dy;
  }
  xx /= area; yy /= area; xy /= area;
  const tr = xx + yy;
  const det = xx * yy - xy * xy;
  const disc = Math.sqrt(Math.max(0, (tr * tr) / 4 - det));
  const l1 = tr / 2 + disc;
  const l2 = Math.max(1e-6, tr / 2 - disc);
  let A = l1 / l2 < 1.15 ? 0 : 0.5 * Math.atan2(2 * xy, xx - yy);
  if (Math.abs(A) < 0.12) A = 0;
  if (Math.abs(Math.abs(A) - PI / 2) < 0.12) A = A > 0 ? PI / 2 : -PI / 2;

  const angles = [A, A + PI / 2];
  if (A !== 0) angles.push(0, PI / 2);
  let best = null;
  for (const ang of angles) {
    const res = fitInFrame(px, n, cx, cy, ang, area);
    if (!res) continue;
    const aligned = Math.abs(Math.sin(2 * ang)) < 1e-6;
    const score = res.iou + (aligned ? 0.01 : 0);
    if (!best || score > best.score) best = { form: res.form, score };
  }
  return best ? best.form : null;
}

function coverage(forms, n) {
  const N = n * n;
  const cov = new Uint8Array(N);
  for (const f of forms) {
    const ca = Math.cos(f.angle || 0);
    const sa = Math.sin(f.angle || 0);
    const a = f.w / 2;
    const b = f.h / 2;
    const hw0 = f.hw0 ?? b;
    const hw1 = f.hw1 ?? b;
    const val = f.op === 'sub' ? 0 : 1;
    for (let p = 0; p < N; p++) {
      const dx = ((p % n) + 0.5) / n - f.cx;
      const dy = (((p / n) | 0) + 0.5) / n - f.cy;
      const u = dx * ca + dy * sa;
      const v = -dx * sa + dy * ca;
      if (containsLocal(f.kind, a, b, hw0, hw1, u, v)) cov[p] = val;
    }
  }
  return cov;
}

function touchesOutside(c, cov, n) {
  for (const p of c.px) {
    const x = p % n;
    const y = (p / n) | 0;
    if (x === 0 || y === 0 || x === n - 1 || y === n - 1) return true;
    if (!cov[p - 1] || !cov[p + 1] || !cov[p - n] || !cov[p + n]) return true;
  }
  return false;
}

/** Main primitive plus residual add / subtract primitives for the object's component. */
export function fitCsg(mask, comp, n, maxForms = 3) {
  const N = n * n;
  const first = fitComponent(comp.px, n);
  if (!first) return [];
  const forms = [first];
  const inComp = new Uint8Array(N);
  for (const p of comp.px) inComp[p] = 1;
  for (let iter = 0; iter < 3 && forms.length < maxForms; iter++) {
    const cov = coverage(forms, n);
    const addR = new Uint8Array(N);
    const subR = new Uint8Array(N);
    for (let p = 0; p < N; p++) {
      if (inComp[p] && !cov[p]) addR[p] = 1;
      else if (cov[p] && !mask[p]) subR[p] = 1;
    }
    const cands = [];
    for (const c of label(addR, n).comps) if (c.area >= 0.015 * N) cands.push({ op: 'add', c });
    for (const c of label(subR, n).comps) if (c.area >= 0.015 * N && touchesOutside(c, cov, n)) cands.push({ op: 'sub', c });
    cands.sort((x, y) => y.c.area - x.c.area);
    let added = false;
    for (const { op, c } of cands) {
      if (forms.length >= maxForms) break;
      const f = fitComponent(c.px, n);
      if (!f || f.iou < 0.55) continue;
      f.op = op;
      forms.push(f);
      added = true;
    }
    if (!added) break;
  }
  return forms;
}
