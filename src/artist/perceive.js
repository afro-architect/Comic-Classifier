/**
 * perceive.js — class-agnostic frame analysis.
 *
 * Works on a small RGBA downsample and returns a compact, serialisable
 * descriptor of the subject: its outline, bounding box and a coarse tone grid.
 * Geometry and light/dark only: no colour, identity or demographic signals are
 * kept. Tones are normalised per frame so shading reads as light and shadow.
 */

export function perceive(rgba, W, H) {
  const N = W * H;
  const luma = new Float32Array(N);
  for (let i = 0; i < N; i++) luma[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];

  // background model: median colour of the frame border
  const ring = 3;
  const bg = [[], [], []];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (x < ring || y < ring || x >= W - ring || y >= H - ring) {
        const p = (y * W + x) * 4;
        for (let c = 0; c < 3; c++) bg[c].push(rgba[p + c]);
      }
    }
  }
  const med = bg.map((a) => {
    a.sort((u, v) => u - v);
    return a[a.length >> 1];
  });

  // distance from the background, with a mild preference for the centre
  const diff = new Float32Array(N);
  let maxD = 1;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = (y * W + x) * 4;
      const d = Math.hypot(rgba[p] - med[0], rgba[p + 1] - med[1], rgba[p + 2] - med[2]);
      const cx = (x / W - 0.5) * 2;
      const cy = (y / H - 0.5) * 2;
      const w = 0.65 + 0.35 * Math.exp(-(cx * cx + cy * cy) * 1.2);
      diff[y * W + x] = d * w;
      if (diff[y * W + x] > maxD) maxD = diff[y * W + x];
    }
  }

  // Otsu threshold, with an absolute floor so an empty scene finds no subject
  const hist = new Array(64).fill(0);
  for (let i = 0; i < N; i++) hist[Math.min(63, ((diff[i] / maxD) * 63) | 0)]++;
  let sum = 0;
  for (let i = 0; i < 64; i++) sum += i * hist[i];
  let wB = 0;
  let sB = 0;
  let best = -1;
  let thr = 8;
  for (let t = 0; t < 64; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = N - wB;
    if (!wF) break;
    sB += t * hist[t];
    const mB = sB / wB;
    const mF = (sum - sB) / wF;
    const v = wB * wF * (mB - mF) ** 2;
    if (v > best) {
      best = v;
      thr = t;
    }
  }
  const cut = Math.max(30, ((thr + 1) / 63) * maxD);
  let mask = new Uint8Array(N);
  for (let i = 0; i < N; i++) mask[i] = diff[i] > cut ? 1 : 0;

  const majority = (m) => {
    const o = new Uint8Array(N);
    for (let y = 1; y < H - 1; y++) {
      for (let x = 1; x < W - 1; x++) {
        let s = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) s += m[(y + dy) * W + x + dx];
        o[y * W + x] = s >= 5 ? 1 : 0;
      }
    }
    return o;
  };
  mask = majority(majority(mask));

  // pick the blob that is large and near the centre
  const lab = new Int32Array(N);
  let bestC = 0;
  let bestS = 0;
  let comps = 0;
  for (let i = 0; i < N; i++) {
    if (!mask[i] || lab[i]) continue;
    const id = ++comps;
    const stack = [i];
    lab[i] = id;
    let area = 0;
    let sx = 0;
    let sy = 0;
    while (stack.length) {
      const j = stack.pop();
      area++;
      const x = j % W;
      const y = (j / W) | 0;
      sx += x;
      sy += y;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const k = ny * W + nx;
        if (mask[k] && !lab[k]) {
          lab[k] = id;
          stack.push(k);
        }
      }
    }
    const dc = Math.hypot(sx / area / W - 0.5, sy / area / H - 0.5);
    const score = area * (1 - Math.min(0.9, dc * 1.4));
    if (score > bestS) {
      bestS = score;
      bestC = id;
    }
  }

  let fallback = false;
  let out = new Uint8Array(N);
  if (bestC) for (let i = 0; i < N; i++) out[i] = lab[i] === bestC ? 1 : 0;
  let area = out.reduce((a, b) => a + b, 0);
  if (area < N * 0.03 || area > N * 0.92) {
    // no clean subject: stand-in ellipse, flagged so the artist falls back
    fallback = true;
    out = new Uint8Array(N);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const cx = (x / W - 0.5) / 0.32;
        const cy = (y / H - 0.5) / 0.4;
        out[y * W + x] = cx * cx + cy * cy < 1 ? 1 : 0;
      }
    }
    area = out.reduce((a, b) => a + b, 0);
  }

  // fill holes: anything not reachable from the border is inside
  const outside = new Uint8Array(N);
  const fill = [];
  for (let x = 0; x < W; x++) fill.push(x, (H - 1) * W + x);
  for (let y = 0; y < H; y++) fill.push(y * W, y * W + W - 1);
  while (fill.length) {
    const j = fill.pop();
    if (j < 0 || j >= N || outside[j] || out[j]) continue;
    outside[j] = 1;
    const x = j % W;
    if (x > 0) fill.push(j - 1);
    if (x < W - 1) fill.push(j + 1);
    fill.push(j - W, j + W);
  }
  for (let i = 0; i < N; i++) if (!outside[i]) out[i] = 1;

  // Moore-neighbour boundary trace
  const at = (x, y) => (x >= 0 && y >= 0 && x < W && y < H && out[y * W + x] ? 1 : 0);
  let sx0 = -1;
  let sy0 = -1;
  outer: for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (at(x, y)) {
        sx0 = x;
        sy0 = y;
        break outer;
      }
    }
  }
  const dirs = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
  const pts = [];
  let cx = sx0;
  let cy = sy0;
  let d = 6;
  let guard = 0;
  do {
    pts.push([cx, cy]);
    let found = false;
    for (let k = 0; k < 8; k++) {
      const nd = (d + 6 + k) % 8;
      const nx = cx + dirs[nd][0];
      const ny = cy + dirs[nd][1];
      if (at(nx, ny)) {
        cx = nx;
        cy = ny;
        d = nd;
        found = true;
        break;
      }
    }
    if (!found) break;
  } while ((cx !== sx0 || cy !== sy0) && ++guard < N * 2);

  // Douglas-Peucker simplification
  const dp = (a, eps) => {
    if (a.length < 3) return a;
    const [x1, y1] = a[0];
    const [x2, y2] = a[a.length - 1];
    const L = Math.hypot(x2 - x1, y2 - y1) || 1;
    let mx = 0;
    let mi = 0;
    for (let i = 1; i < a.length - 1; i++) {
      const dd = Math.abs((y2 - y1) * a[i][0] - (x2 - x1) * a[i][1] + x2 * y1 - y2 * x1) / L;
      if (dd > mx) {
        mx = dd;
        mi = i;
      }
    }
    if (mx > eps) return dp(a.slice(0, mi + 1), eps).slice(0, -1).concat(dp(a.slice(mi), eps));
    return [a[0], a[a.length - 1]];
  };
  const half = pts.length >> 1;
  const simplified = dp(pts.slice(0, half + 1), 0.9).slice(0, -1).concat(dp(pts.slice(half).concat([pts[0]]), 0.9).slice(0, -1));
  const contour = simplified.map(([x, y]) => [+(x / W).toFixed(3), +(y / H).toFixed(3)]);

  // tone: per-frame normalised darkness on a coarse grid
  const vals = [];
  for (let i = 0; i < N; i++) if (out[i]) vals.push(luma[i]);
  vals.sort((a, b) => a - b);
  const lo = vals[(vals.length * 0.05) | 0] ?? 0;
  const hi = vals[(vals.length * 0.95) | 0] ?? 255;
  const span = Math.max(1, hi - lo);
  const G = 12;
  const tone = [];
  const inside = [];
  for (let gy = 0; gy < G; gy++) {
    for (let gx = 0; gx < G; gx++) {
      let s = 0;
      let n = 0;
      let tot = 0;
      for (let y = ((gy * H) / G) | 0; y < (((gy + 1) * H) / G) | 0; y++) {
        for (let x = ((gx * W) / G) | 0; x < (((gx + 1) * W) / G) | 0; x++) {
          tot++;
          if (out[y * W + x]) {
            n++;
            s += (luma[y * W + x] - lo) / span;
          }
        }
      }
      const ins = n / tot > 0.85;
      inside.push(ins ? 1 : 0);
      tone.push(ins ? +(1 - Math.min(1, Math.max(0, s / n))).toFixed(2) : 0);
    }
  }

  let minx = 1;
  let miny = 1;
  let maxx = 0;
  let maxy = 0;
  for (const [x, y] of contour) {
    minx = Math.min(minx, x);
    miny = Math.min(miny, y);
    maxx = Math.max(maxx, x);
    maxy = Math.max(maxy, y);
  }
  return {
    contour,
    grid: G,
    tone,
    inside,
    box: [minx, miny, maxx - minx, maxy - miny],
    coverage: +(area / N).toFixed(3),
    fallback,
  };
}

/** Analyse a canvas / video / image by downsampling it first. */
export function perceiveCanvas(source, size = 64) {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(source, 0, 0, size, size);
  const data = ctx.getImageData(0, 0, size, size);
  return perceive(data.data, size, size);
}
