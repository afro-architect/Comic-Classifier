/**
 * volume.js - from a camera frame to a lit height field.
 *
 * buildVolume(rgba, n, sheet) -> vol
 *
 * The "seen" mask from forms.js is inflated into a height field (a stack of
 * voxel columns): flat-topped for boxes, domed for spheres, and so on. The
 * field is lit from the upper left to give a shade map. Marching squares
 * traces the silhouette (and any holes) plus the strongest interior edges.
 * Everything is classical image analysis; no model, no network.
 */

const LIGHT = (() => {
  const l = [-0.45, -0.5, 0.74];
  const m = Math.hypot(...l);
  return l.map((v) => v / m);
})();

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
 * valueAt(x, y) -> 0/1 on a W x H grid whose outside is treated as 0.
 * keep(gx, gy) optionally filters segments by their midpoint.
 * Returns [{ pts: [{x, y}], closed }] in pixel units (pixel centres at +0.5).
 */
export function marchingSquares(valueAt, W, H, keep) {
  const adj = new Map();
  const pos = new Map();
  const edgeId = (kind, x, y) => (((y + 1) * (W + 3) + (x + 1)) * 2) + (kind === 'h' ? 0 : 1);
  const edgeOf = (name, x, y) => {
    if (name === 'T') return [edgeId('h', x, y), x + 0.5, y];
    if (name === 'B') return [edgeId('h', x, y + 1), x + 0.5, y + 1];
    if (name === 'L') return [edgeId('v', x, y), x, y + 0.5];
    return [edgeId('v', x + 1, y), x + 1, y + 0.5];
  };
  const link = (a, b) => {
    if (!adj.has(a)) adj.set(a, []);
    if (!adj.has(b)) adj.set(b, []);
    adj.get(a).push(b);
    adj.get(b).push(a);
  };
  for (let y = -1; y < H; y++) {
    for (let x = -1; x < W; x++) {
      const tl = valueAt(x, y) ? 8 : 0;
      const tr = valueAt(x + 1, y) ? 4 : 0;
      const br = valueAt(x + 1, y + 1) ? 2 : 0;
      const bl = valueAt(x, y + 1) ? 1 : 0;
      const idx = tl + tr + br + bl;
      const segs = CASES[idx];
      if (!segs) continue;
      for (const [a, b] of segs) {
        const [ia, ax, ay] = edgeOf(a, x, y);
        const [ib, bx, by] = edgeOf(b, x, y);
        // sample (x, y) is pixel (x, y): its centre sits at +0.5
        const mx = (ax + bx) / 2 + 0.5;
        const my = (ay + by) / 2 + 0.5;
        if (keep && !keep(mx, my)) continue;
        pos.set(ia, { x: ax + 0.5, y: ay + 0.5 });
        pos.set(ib, { x: bx + 0.5, y: by + 0.5 });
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
      v = Math.min(v, (x > 0 ? d[p - 1] : 0) + 1);
      v = Math.min(v, (y > 0 ? d[p - n] : 0) + 1);
      v = Math.min(v, (x > 0 && y > 0 ? d[p - n - 1] : 0) + R2);
      v = Math.min(v, (x < n - 1 && y > 0 ? d[p - n + 1] : 0) + R2);
      d[p] = v;
    }
  }
  for (let y = n - 1; y >= 0; y--) {
    for (let x = n - 1; x >= 0; x--) {
      const p = y * n + x;
      if (!d[p]) continue;
      let v = d[p];
      v = Math.min(v, (x < n - 1 ? d[p + 1] : 0) + 1);
      v = Math.min(v, (y < n - 1 ? d[p + n] : 0) + 1);
      v = Math.min(v, (x < n - 1 && y < n - 1 ? d[p + n + 1] : 0) + R2);
      v = Math.min(v, (x > 0 && y < n - 1 ? d[p + n - 1] : 0) + R2);
      d[p] = v;
    }
  }
  return d;
}

function kindAt(forms, nx, ny) {
  for (const f of forms) {
    if (f.op !== 'add') continue;
    const ca = Math.cos(-f.angle);
    const sa = Math.sin(-f.angle);
    const dx = nx - f.cx;
    const dy = ny - f.cy;
    const u = dx * ca - dy * sa;
    const v = dx * sa + dy * ca;
    if (f.kind === 'sphere') {
      if ((u / (f.w / 2)) ** 2 + (v / (f.h / 2)) ** 2 <= 1.05) return 'sphere';
    } else if (Math.abs(u) <= f.w / 2 * 1.02 && Math.abs(v) <= f.h / 2 * 1.02) return f.kind;
  }
  return 'sphere';
}

function profile(kind, d, dmax) {
  const t = Math.min(1, d / dmax);
  if (kind === 'box') return Math.min(1, d / (0.14 * dmax + 1));
  if (kind === 'cylinder') {
    const u = Math.min(1, d / (0.85 * dmax));
    return Math.sqrt(Math.max(0, 1 - (1 - u) * (1 - u)));
  }
  return Math.sqrt(Math.max(0, 1 - (1 - t) * (1 - t)));
}

function otsuLum(vals) {
  if (vals.length < 20) return 128;
  const BINS = 32;
  const hist = new Float64Array(BINS);
  for (const v of vals) hist[Math.min(BINS - 1, Math.floor((v / 256) * BINS))]++;
  let sumAll = 0;
  for (let i = 0; i < BINS; i++) sumAll += i * hist[i];
  let wB = 0, sumB = 0, best = 0, bt = BINS / 2;
  for (let t = 0; t < BINS; t++) {
    wB += hist[t];
    const wF = vals.length - wB;
    if (!wB || !wF) continue;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sumAll - sumB) / wF;
    const b = wB * wF * (mB - mF) * (mB - mF);
    if (b > best) {
      best = b;
      bt = t;
    }
  }
  return ((bt + 1) / BINS) * 256;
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

  const H = new Float32Array(N);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const p = y * n + x;
      if (!seen[p]) continue;
      const kind = kindAt(sheet.forms, (x + 0.5) / n, (y + 0.5) / n);
      H[p] = dmax * profile(kind, d[p], dmax);
    }
  }

  // lit shade map from the height gradient
  const shade = new Float32Array(N).fill(1);
  const at = (x, y) => (x < 0 || y < 0 || x >= n || y >= n ? 0 : H[y * n + x]);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const p = y * n + x;
      if (!seen[p]) continue;
      const gx = (at(x + 1, y) - at(x - 1, y)) / 2;
      const gy = (at(x, y + 1) - at(x, y - 1)) / 2;
      const m = Math.hypot(gx, gy, 1);
      const dot = (-gx * LIGHT[0] + -gy * LIGHT[1] + LIGHT[2]) / m;
      shade[p] = Math.max(0, Math.min(1, 0.16 + 0.84 * Math.max(0, dot)));
    }
  }

  // silhouette + holes
  const outlines = marchingSquares((x, y) => (x < 0 || y < 0 || x >= n || y >= n ? 0 : seen[y * n + x]), n, n)
    .filter((l) => l.pts.length >= 6)
    .map((l) => ({ pts: simplify(l.pts, 0.7), closed: l.closed, area: polyArea(l.pts) }))
    .sort((a, b) => b.area - a.area);

  // strongest interior edge: iso-line of luminance, kept only well inside the shape
  const lum = new Float32Array(N);
  for (let p = 0; p < N; p++) lum[p] = 0.299 * data[p * 4] + 0.587 * data[p * 4 + 1] + 0.114 * data[p * 4 + 2];
  const sm = new Float32Array(N);
  for (let y = 1; y < n - 1; y++) {
    for (let x = 1; x < n - 1; x++) {
      let s = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s += lum[(y + dy) * n + x + dx];
      sm[y * n + x] = s / 9;
    }
  }
  const inside = [];
  for (let p = 0; p < N; p++) if (seen[p] && d[p] > 3) inside.push(sm[p]);
  const thr = otsuLum(inside);
  const inner = marchingSquares(
    (x, y) => (x < 1 || y < 1 || x >= n - 1 || y >= n - 1 ? 0 : sm[y * n + x] > thr ? 1 : 0),
    n,
    n,
    (gx, gy) => {
      const ix = Math.floor(gx);
      const iy = Math.floor(gy);
      return ix >= 0 && iy >= 0 && ix < n && iy < n && seen[iy * n + ix] && d[iy * n + ix] >= 3;
    }
  )
    .filter((l) => l.pts.length >= 6)
    .map((l) => ({ pts: simplify(l.pts, 0.9), closed: l.closed }))
    .slice(0, 6);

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
