/**
 * layers.js - split a scene into depth bands around the object.
 *
 * buildLayers(depth, seen, n) -> { n, band, lines } or null
 *
 * Uses an AI depth map (larger = nearer) to sort everything that is not the
 * main object into three bands: far, mid, and front (as near as the object or
 * nearer, such as a hand or an object in front). band[p] is 0, 1, 2, or 255
 * for the object itself (and a small margin around it); lines are the band
 * boundaries as polylines in pixel units, ready to be inked.
 */

import { marchingSquares, simplify } from './volume.js';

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

function blur(src, n) {
  const a = Float32Array.from(src);
  const b = new Float32Array(n * n);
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
  return a;
}

function smoothBands(band, n) {
  const out = Uint8Array.from(band);
  for (let y = 1; y < n - 1; y++) {
    for (let x = 1; x < n - 1; x++) {
      const p = y * n + x;
      if (band[p] === 255) continue;
      const c = [0, 0, 0];
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const v = band[(y + dy) * n + x + dx];
          if (v < 3) c[v]++;
        }
      }
      let best = band[p];
      for (let k = 0; k < 3; k++) if (c[k] > c[best]) best = k;
      out[p] = best;
    }
  }
  return out;
}

function pathLength(pts) {
  let s = 0;
  for (let i = 1; i < pts.length; i++) s += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  return s;
}

export function buildLayers(d, seen, n) {
  const N = n * n;
  let keep = dilate(seen, n);
  keep = dilate(keep, n);
  const inObj = [];
  const outside = [];
  for (let p = 0; p < N; p++) {
    if (seen[p]) inObj.push(d[p]);
    else if (!keep[p]) outside.push(d[p]);
  }
  if (inObj.length < 20 || outside.length < 0.15 * N) return null;
  inObj.sort((a, b) => a - b);
  outside.sort((a, b) => a - b);
  const level = inObj[inObj.length >> 1];
  const lo = outside[Math.floor(outside.length * 0.05)];
  if (level - lo < 0.12) return null;
  const tFar = lo + (level - lo) * 0.4;
  const tFront = level - 0.08;

  let band = new Uint8Array(N);
  for (let p = 0; p < N; p++) {
    if (keep[p]) band[p] = 255;
    else band[p] = d[p] < tFar ? 0 : d[p] < tFront ? 1 : 2;
  }
  band = smoothBands(smoothBands(band, n), n);

  const keepSeg = (gx, gy) => {
    const ix = Math.floor(gx);
    const iy = Math.floor(gy);
    return ix >= 0 && iy >= 0 && ix < n && iy < n && !keep[iy * n + ix];
  };
  const lines = [];
  for (let b = 0; b < 3; b++) {
    const field = new Float32Array(N);
    let any = 0;
    for (let p = 0; p < N; p++) {
      if (band[p] === b) {
        field[p] = 1;
        any++;
      }
    }
    if (any < 0.01 * N) continue;
    const f = blur(field, n);
    const found = marchingSquares((x, y) => (x < 0 || y < 0 || x >= n || y >= n ? 0 : f[y * n + x]), n, n, keepSeg, 0.5);
    for (const l of found) {
      if (l.pts.length < 6 || pathLength(l.pts) < n * 0.08) continue;
      lines.push({ band: b, pts: simplify(l.pts, 0.8), closed: l.closed });
    }
  }
  return { n, band, lines };
}
