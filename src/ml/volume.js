/**
 * volume.js - from a camera frame to a lit height field.
 *
 * buildVolume(rgba, n, sheet) -> vol
 *
 * The "seen" mask from forms.js is inflated into a height field (one height
 * per pixel column, so a 2.5D relief rather than a true voxel volume). Each
 * fitted additive primitive supplies its own profile (round about the axis for
 * cylinders and capsules, tapered for frustums, flat-topped for boxes, domed
 * for ellipsoids) and the relief is their union (the maximum). When an AI depth
 * estimate lines up with the object it is blended in, replacing guesswork with
 * a measured relief. The field is lit from the upper left, then blended with
 * the object's own tones to give a shade map. Marching squares traces the
 * silhouette (and any holes) at sub-pixel precision, from the AI cutout when
 * there is one and from colour contrast otherwise, plus interior edges at
 * three brightness levels.
 */

import { formHeightAt } from './fit.js';

const LIGHT = (() => {
  const l = [-0.45, -0.5, 0.74];
  const m = Math.hypot(...l);
  return l.map((v) => v / m);
})();

// how tall the relief is, as a share of the object's half-width (flatter = softer shadows)
const RELIEF = 0.4;

/* ------------------------------------------------------------------ */
/* marching squares -> polylines                                       */
/* ------------------------------------------------------------------ */

const CASES = {
  1: [['L', 'B']],
  2: [['B', 'R']],
  3: [['L', 'R']],
  4: [['T', 'R']],
  5: [['L', 'T'], ['B', 'R']],
  6: [['T', 'B']],
  7: [['L', 'T']],
  8: [['L', 'T']],
  9: [['T', 'B']],
  10: [['T', 'R'], ['L', 'B']],
  11: [['T', 'R']],
  12: [['L', 'R']],
  13: [['B', 'R']],
  14: [['L', 'B']],
};

/**
 * valueAt(x, y) -> number on a W x H grid whose outside is treated as 0.
 * Cells are split at `level`, and edge vertices are interpolated.
 * keep(gx, gy) optionally filters segments by their midpoint.
 * Returns [{ pts: [{x, y}], closed }] in pixel units (pixel centres at +0.5).
 */
export function marchingSquares(valueAt, W, H, keep, level = 0.5) {
  const adj = new Map();
  const pos = new Map();
  const edgeId = (kind, x, y) => (((y + 1) * (W + 3) + (x + 1)) * 2) + (kind === 'h' ? 0 : 1);
  const frac = (a, b) => {
    const d = b - a;
    return Math.abs(d) < 1e-6 ? 0.5 : Math.max(0, Math.min(1, (level - a) / d));
  };
  const link = (a, b) => {
    if (!adj.has(a)) adj.set(a, []);
    if (!adj.has(b)) adj.set(b, []);
    adj.get(a).push(b);
    adj.get(b).push(a);
  };
  for (let y = -1; y < H; y++) {
    for (let x = -1; x < W; x++) {
      const vtl = valueAt(x, y);
      const vtr = valueAt(x + 1, y);
      const vbr = valueAt(x + 1, y + 1);
      const vbl = valueAt(x, y + 1);
      const idx = (vtl > level ? 8 : 0) + (vtr > level ? 4 : 0) + (vbr > level ? 2 : 0) + (vbl > level ? 1 : 0);
      const segs = CASES[idx];
      if (!segs) continue;
      // vertex on each cell edge, interpolated; pixel (x, y) has its centre at (x + 0.5, y + 0.5)
      const vert = {
        T: [edgeId('h', x, y), x + 0.5 + frac(vtl, vtr), y + 0.5],
        B: [edgeId('h', x, y + 1), x + 0.5 + frac(vbl, vbr), y + 1.5],
        L: [edgeId('v', x, y), x + 0.5, y + 0.5 + frac(vtl, vbl)],
        R: [edgeId('v', x + 1, y), x + 1.5, y + 0.5 + frac(vtr, vbr)],
      };
      for (const [a, b] of segs) {
        const [ia, ax, ay] = vert[a];
        const [ib, bx, by] = vert[b];
        if (keep && !keep((ax + bx) / 2, (ay + by) / 2)) continue;
        pos.set(ia, { x: ax, y: ay });
        pos.set(ib, { x: bx, y: by });
        link(ia, ib);
      }
    }
  }
  const seen = new Set();
  const out = [];
  const walk = (start, closedHint) => {
    const pts = [];
    let prev = -1;
    let cur = start;
    let closed = false;
    for (let guard = 0; guard < 100000; guard++) {
      seen.add(cur);
      pts.push(pos.get(cur));
      const next = (adj.get(cur) || []).find((v) => v !== prev && !(seen.has(v) && v !== start));
      if (next === undefined) break;
      if (next === start && pts.length > 2) {
        closed = true;
        break;
      }
      prev = cur;
      cur = next;
    }
    out.push({ pts, closed: closed && closedHint !== false });
  };
  for (const [id, nb] of adj) if (nb.length === 1 && !seen.has(id)) walk(id, false);
  for (const [id] of adj) if (!seen.has(id)) walk(id, true);
  return out;
}

/** Separable [1 2 1] blur, `passes` times (a cheap Gaussian). */
function boxBlur(src, n, passes = 1) {
  const a = Float32Array.from(src);
  const b = new Float32Array(n * n);
  for (let k = 0; k < passes; k++) {
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const l = a[y * n + Math.max(0, x - 1)];
        const r = a[y * n + Math.min(n - 1, x + 1)];
        b[y * n + x] = (l + 2 * a[y * n + x] + r) / 4;
      }
    }
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const u = b[Math.max(0, y - 1) * n + x];
        const d = b[Math.min(n - 1, y + 1) * n + x];
        a[y * n + x] = (u + 2 * b[y * n + x] + d) / 4;
      }
    }
  }
  return a;
}

/** Douglas-Peucker simplification (open or closed point lists). */
export function simplify(pts, eps = 0.7) {
  if (pts.length < 4) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let md = 0;
    let mi = -1;
    const A = pts[a];
    const B = pts[b];
    const dx = B.x - A.x;
    const dy = B.y - A.y;
    const len = Math.hypot(dx, dy) || 1e-9;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((pts[i].x - A.x) * dy - (pts[i].y - A.y) * dx) / len;
      if (d > md) {
        md = d;
        mi = i;
      }
    }
    if (md > eps && mi !== -1) {
      keep[mi] = 1;
      stack.push([a, mi], [mi, b]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

function pathLength(pts) {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  return s;
}

function polyArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p.x * q.y - q.x * p.y;
  }
  return Math.abs(a / 2);
}

/* ------------------------------------------------------------------ */
/* height field                                                        */
/* ------------------------------------------------------------------ */

function distanceInside(seen, n) {
  const d = new Float32Array(n * n);
  for (let p = 0; p < n * n; p++) d[p] = seen[p] ? 1e6 : 0;
  const R2 = Math.SQRT2;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const p = y * n + x;
      if (!d[p]) continue;
      let v = d[p];
      v = Math.min(v, (x > 0 ? d[p - 1] : 1e6) + 1);
      v = Math.min(v, (y > 0 ? d[p - n] : 1e6) + 1);
      v = Math.min(v, (x > 0 && y > 0 ? d[p - n - 1] : 1e6) + R2);
      v = Math.min(v, (x < n - 1 && y > 0 ? d[p - n + 1] : 1e6) + R2);
      d[p] = v;
    }
  }
  for (let y = n - 1; y >= 0; y--) {
    for (let x = n - 1; x >= 0; x--) {
      const p = y * n + x;
      if (!d[p]) continue;
      let v = d[p];
      v = Math.min(v, (x < n - 1 ? d[p + 1] : 1e6) + 1);
      v = Math.min(v, (y < n - 1 ? d[p + n] : 1e6) + 1);
      v = Math.min(v, (x < n - 1 && y < n - 1 ? d[p + n + 1] : 1e6) + R2);
      v = Math.min(v, (x > 0 && y < n - 1 ? d[p + n - 1] : 1e6) + R2);
      d[p] = v;
    }
  }
  return d;
}

// generic dome used when a primitive has no profile of its own, and for pixels no primitive covers
function profile(d, dmax) {
  const t = Math.min(1, d / dmax);
  return Math.sqrt(Math.max(0, 1 - (1 - t) * (1 - t)));
}

/* ------------------------------------------------------------------ */
/* main entry                                                          */
/* ------------------------------------------------------------------ */

export function buildVolume(data, n, sheet) {
  const N = n * n;
  const seen = sheet.seen;
  if (!seen) return null;

  const d = distanceInside(seen, n);
  let dmax = 0;
  for (let p = 0; p < N; p++) if (d[p] > dmax) dmax = d[p];
  if (dmax < 2) return null;

  // relief: union of the fitted primitives' own profiles, blended with measured depth when available
  const adds = (sheet.forms || []).filter((f) => f.op === 'add');
  const H = new Float32Array(N);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const p = y * n + x;
      if (!seen[p]) continue;
      let best = -1;
      for (const f of adds) {
        let hh = formHeightAt(f, x, y, n);
        if (hh === -1) continue;
        if (hh !== -2 && typeof f.iou === 'number' && f.iou < 0.6) hh = -2; // poor fit: follow the real shape
        const val = hh === -2 ? RELIEF * dmax * profile(d[p], dmax) : hh * RELIEF * (Math.min(f.w, f.h) / 2) * n;
        if (val > best) best = val;
      }
      if (best < 0) best = 0.9 * RELIEF * dmax * profile(d[p], dmax);
      // ease the relief to zero at the silhouette so there is no vertical wall
      best *= Math.min(1, 0.25 + d[p] / (0.12 * dmax + 1));
      if (sheet.depth) best = 0.4 * best + 0.6 * sheet.depth[p] * RELIEF * dmax;
      H[p] = best;
    }
  }
  const Hs = boxBlur(H, n, 1);

  // luminance, blurred: drives both the real tones and the interior edges
  const lum = new Float32Array(N);
  for (let p = 0; p < N; p++) lum[p] = 0.299 * data[p * 4] + 0.587 * data[p * 4 + 1] + 0.114 * data[p * 4 + 2];
  const sm = boxBlur(lum, n, 2);
  const margin = Math.max(3, n * 0.03);
  const inside = [];
  for (let p = 0; p < N; p++) if (seen[p] && d[p] > margin) inside.push(sm[p]);
  inside.sort((a, b) => a - b);
  const q = (f) => (inside.length ? inside[Math.min(inside.length - 1, Math.floor(inside.length * f))] : 128);
  const lo = q(0.05);
  const hi = Math.max(lo + 12, q(0.95));

  // shade = lit geometry blended with the object's own tones (dark parts hatch, light parts stay clean)
  const shade = new Float32Array(N).fill(1);
  const at = (x, y) => Hs[Math.min(n - 1, Math.max(0, y)) * n + Math.min(n - 1, Math.max(0, x))];
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const p = y * n + x;
      if (!seen[p]) continue;
      const gx = (at(x + 1, y) - at(x - 1, y)) / 2;
      const gy = (at(x, y + 1) - at(x, y - 1)) / 2;
      const m = Math.hypot(gx, gy, 1);
      const dot = (-gx * LIGHT[0] + -gy * LIGHT[1] + LIGHT[2]) / m;
      const geom = Math.max(0, Math.min(1, 0.3 + 0.7 * Math.max(0, dot)));
      const tone = Math.max(0, Math.min(1, (sm[p] - lo) / (hi - lo)));
      shade[p] = 0.55 * geom + 0.45 * tone;
    }
  }

  // silhouette + holes. With an AI cutout: the 0.5 iso-line of its soft mask, which
  // follows the object's real boundary smoothly. Without one: the iso-line of
  // colour-distance-from-background at half the object's contrast.
  const gate = boxBlur(seen, n, 2);
  let field;
  let edgeLevel;
  if (sheet.soft) {
    field = boxBlur(sheet.soft, n, 1);
    for (let p = 0; p < N; p++) if (!(gate[p] > 0.02)) field[p] = 0;
    edgeLevel = 0.5;
  } else {
    const med = (arr) => {
      const a = Array.from(arr).sort((x, y) => x - y);
      return a[a.length >> 1];
    };
    const br = [], bg = [], bb = [];
    for (let i = 0; i < n; i++) {
      for (const p of [i, (n - 1) * n + i, i * n, i * n + n - 1]) {
        br.push(data[p * 4]);
        bg.push(data[p * 4 + 1]);
        bb.push(data[p * 4 + 2]);
      }
    }
    const mr = med(br), mg = med(bg), mb = med(bb);
    const dc = new Float32Array(N);
    for (let p = 0; p < N; p++) dc[p] = Math.hypot(data[p * 4] - mr, data[p * 4 + 1] - mg, data[p * 4 + 2] - mb);
    const dcs = boxBlur(dc, n, 1);
    field = new Float32Array(N);
    for (let p = 0; p < N; p++) field[p] = gate[p] > 0.02 ? dcs[p] : 0;
    const core = [];
    for (let p = 0; p < N; p++) if (seen[p] && d[p] > margin) core.push(dcs[p]);
    core.sort((a, b) => a - b);
    const contrast = core.length ? core[core.length >> 1] : 60;
    edgeLevel = Math.max(14, contrast * 0.5);
  }
  const outlines = marchingSquares(
    (x, y) => field[Math.min(n - 1, Math.max(0, y)) * n + Math.min(n - 1, Math.max(0, x))],
    n,
    n,
    null,
    edgeLevel
  )
    .filter((l) => l.pts.length >= 6)
    .filter((l) => !sheet.soft || !l.closed || polyArea(l.pts) >= 0.002 * N)
    .map((l) => ({ pts: simplify(l.pts, sheet.soft ? 0.4 : 0.3), closed: l.closed, area: polyArea(l.pts) }))
    .sort((a, b) => b.area - a.area);

  // interior edges: iso-lines of luminance at three levels, kept only well inside the shape
  const keepInside = (gx, gy) => {
    const ix = Math.floor(gx);
    const iy = Math.floor(gy);
    return ix >= 0 && iy >= 0 && ix < n && iy < n && seen[iy * n + ix] && d[iy * n + ix] >= margin;
  };
  const inner = [];
  for (const f of [0.3, 0.5, 0.7]) {
    const level = lo + (hi - lo) * f;
    const lines = marchingSquares(
      (x, y) => (x < 1 || y < 1 || x >= n - 1 || y >= n - 1 ? 0 : sm[y * n + x]),
      n,
      n,
      keepInside,
      level
    );
    for (const l of lines) {
      const len = pathLength(l.pts);
      if (len >= n * 0.12) inner.push({ pts: simplify(l.pts, 0.45), closed: l.closed, len });
    }
  }
  inner.sort((a, b) => b.len - a.len);
  inner.length = Math.min(inner.length, 10);
  // a detected hand: trace each finger's bones, so curled fingers read as fingers and not one fist
  for (const H of sheet.hand || []) {
    if (!H || H.length !== 21) continue;
    const inside = (q) => {
      const ix = Math.floor(q[0]);
      const iy = Math.floor(q[1]);
      return ix >= 0 && iy >= 0 && ix < n && iy < n && seen[iy * n + ix];
    };
    for (const chain of [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]]) {
      const pts = chain.map((i) => H[i]).filter(inside);
      if (pts.length >= 2) inner.push({ pts, closed: false, len: pathLength(pts), bone: true });
      // a short crease across the finger at each bend, so a curled finger shows its joints
      for (let j = 1; j < chain.length - 1; j++) {
        const a = H[chain[j - 1]];
        const b = H[chain[j]];
        const c = H[chain[j + 1]];
        if (!inside(b)) continue;
        const tx = c[0] - a[0];
        const ty = c[1] - a[1];
        const tl = Math.hypot(tx, ty) || 1;
        const half = 0.22 * Math.hypot(b[0] - a[0], b[1] - a[1]) + 0.6;
        const nx = -ty / tl;
        const ny = tx / tl;
        const e1 = [b[0] + nx * half, b[1] + ny * half];
        const e2 = [b[0] - nx * half, b[1] - ny * half];
        const bend = [b[0] + (tx / tl) * half * 0.35, b[1] + (ty / tl) * half * 0.35];
        if (inside(e1) && inside(e2)) inner.push({ pts: [e1, bend, e2], closed: false, len: half * 2, bone: true });
      }
    }
    // curled fingers: each one is a short cylinder bent at its joints, drawn as a rounded loop,
    // with a separating line between neighbours that is nudged onto a real shadow when there is one
    {
      const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
      const W = H[0];
      const palm = d(H[0], H[9]) || 1;
      const curled = [];
      for (const base of [5, 9, 13, 17]) {
        const mcp = H[base], pip = H[base + 1], dip = H[base + 2], tip = H[base + 3];
        // geometry only (no colour): the tip has folded back toward the wrist
        const folded = d(tip, W) < d(pip, W) * 1.02 || d(tip, W) < palm * 0.95;
        curled.push(folded ? base : null);
      }
      // brightness range of this hand, so a dark hand in dim light is judged against itself
      const vals = [];
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (seen[y * n + x]) vals.push(sm[y * n + x]);
      vals.sort((a, b) => a - b);
      const rlo = vals[Math.floor(vals.length * 0.05)] || 0;
      const rhi = vals[Math.floor(vals.length * 0.95)] || 1;
      const rng = Math.max(1e-6, rhi - rlo);
      const at = (q) => {
        const ix = Math.max(0, Math.min(n - 1, Math.round(q[0])));
        const iy = Math.max(0, Math.min(n - 1, Math.round(q[1])));
        return (sm[iy * n + ix] - rlo) / rng;
      };
      const wid = (Math.hypot(H[5][0] - H[17][0], H[5][1] - H[17][1]) / 3) * 0.5;
      for (let i = 0; i < 4; i++) {
        const base = curled[i];
        if (base === null) continue;
        const chain = [H[base], H[base + 1], H[base + 2], H[base + 3]];
        const left = [];
        const right = [];
        for (let j = 0; j < chain.length; j++) {
          const a = chain[Math.max(0, j - 1)];
          const c = chain[Math.min(chain.length - 1, j + 1)];
          const tl = d(a, c) || 1;
          const nx = -(c[1] - a[1]) / tl;
          const ny = (c[0] - a[0]) / tl;
          const w = wid * (1 - j * 0.12);
          left.push([chain[j][0] + nx * w, chain[j][1] + ny * w]);
          right.push([chain[j][0] - nx * w, chain[j][1] - ny * w]);
        }
        const tipEnd = chain[3];
        const cap = [(left[3][0] + right[3][0]) / 2 + (tipEnd[0] - chain[2][0]) * 0.25, (left[3][1] + right[3][1]) / 2 + (tipEnd[1] - chain[2][1]) * 0.25];
        const loop = [...left, cap, ...right.reverse()];
        const ok = loop.filter(inside).length >= loop.length - 2;
        if (ok) inner.push({ pts: loop, closed: false, len: pathLength(loop), bone: true });
      }
      // separating lines between neighbouring curled fingers
      for (let i = 0; i < 3; i++) {
        if (curled[i] === null || curled[i + 1] === null) continue;
        const A = [curled[i], curled[i + 1]];
        const line = [0, 1, 2, 3].map((j) => [(H[A[0] + j][0] + H[A[1] + j][0]) / 2, (H[A[0] + j][1] + H[A[1] + j][1]) / 2]);
        // shift each point sideways to the darkest spot nearby; keep the shift if it is a real dip
        let dipSum = 0;
        const moved = line.map((q, j) => {
          const a = line[Math.max(0, j - 1)];
          const c = line[Math.min(3, j + 1)];
          const tl = d(a, c) || 1;
          const nx = -(c[1] - a[1]) / tl;
          const ny = (c[0] - a[0]) / tl;
          let best = q;
          let bv = at(q);
          const base = bv;
          for (let o = -wid * 0.5; o <= wid * 0.5; o += 0.5) {
            const t = [q[0] + nx * o, q[1] + ny * o];
            const v = at(t);
            if (v < bv) { bv = v; best = t; }
          }
          dipSum += base - bv;
          return best;
        });
        const sure = dipSum / 4 > 0.06;
        const pts = sure ? moved : line;
        if (pts.filter(inside).length >= 3) inner.push({ pts, closed: false, len: pathLength(pts), bone: true, faint: !sure });
      }
    }
    // a held object the object finder named, drawn as a simple primitive: a cylinder or a flat box
    if (sheet.held && !sheet.held.composed) {
      const o = sheet.held;
      const cl = (q) => [Math.max(1, Math.min(n - 2, q[0])), Math.max(1, Math.min(n - 2, q[1]))];
      const ax = o.horizontal ? [1, 0] : o.u;
      const bx = o.horizontal ? [0, 1] : o.v;
      if (o.kind === 'round') {
        const hx = ax[0] * o.a, hy = ax[1] * o.a, rr = o.b;
        const ell = (cx, cy) => {
          const out = [];
          for (let k = 0; k <= 24; k++) {
            const t = (k / 24) * Math.PI * 2;
            out.push(cl([cx + bx[0] * Math.cos(t) * rr + ax[0] * Math.sin(t) * rr * 0.3, cy + bx[1] * Math.cos(t) * rr + ax[1] * Math.sin(t) * rr * 0.3]));
          }
          return out;
        };
        const side = (sg) => [cl([o.c[0] + hx + bx[0] * rr * sg, o.c[1] + hy + bx[1] * rr * sg]), cl([o.c[0] - hx + bx[0] * rr * sg, o.c[1] - hy + bx[1] * rr * sg])];
        for (const pts of [ell(o.c[0] + hx, o.c[1] + hy), ell(o.c[0] - hx, o.c[1] - hy), side(1), side(-1)]) inner.push({ pts, closed: false, len: pathLength(pts), bone: true, bold: true });
      } else {
        const cor = (s1, s2) => cl([o.c[0] + ax[0] * o.a * s1 + bx[0] * o.b * s2, o.c[1] + ax[1] * o.a * s1 + bx[1] * o.b * s2]);
        const box = [cor(1, 1), cor(1, -1), cor(-1, -1), cor(-1, 1), cor(1, 1)];
        inner.push({ pts: box, closed: false, len: pathLength(box), bone: true, bold: true });
      }
    }
    // knuckle line across the base of the fingers
    const k = [5, 9, 13, 17].map((i) => H[i]).filter(inside);
    if (k.length >= 3) inner.push({ pts: k, closed: false, len: pathLength(k), bone: true });
  }

  let x0 = n, y0 = n, x1 = 0, y1 = 0;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      if (!seen[y * n + x]) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }

  // hand and held-object lines are built from [x, y] pairs; the renderer wants {x, y}
  for (const l of inner) l.pts = l.pts.map((q) => (Array.isArray(q) ? { x: q[0], y: q[1] } : q));

  return {
    n,
    seen,
    shade,
    outlines,
    inner,
    bbox: { x0: x0 / n, y0: y0 / n, x1: (x1 + 1) / n, y1: (y1 + 1) / n },
  };
}

/** Square view (panel units) that frames the seen object inside `subject`. */
export function viewBox(sheet, subject) {
  const v = sheet && sheet.vol;
  if (!v) return subject;
  const bw = v.bbox.x1 - v.bbox.x0;
  const bh = v.bbox.y1 - v.bbox.y0;
  const s = Math.min(subject.w / bw, subject.h / bh) * 0.94;
  const cx = subject.x + subject.w / 2;
  const cy = subject.y + subject.h / 2;
  return {
    x: cx - ((v.bbox.x0 + v.bbox.x1) / 2) * s,
    y: cy - ((v.bbox.y0 + v.bbox.y1) / 2) * s,
    w: s,
    h: s,
  };
}
