/**
 * unknown.js - is this frame like anything the user trained on?
 *
 * Two independent checks, both learned from the user's own samples:
 *
 * 1. Appearance: cosine similarity between the live MobileNet embedding and
 *    the nearest training embedding. The floor is the 5th percentile of how
 *    similar each sample is to its nearest neighbour (ignoring adjacent
 *    near-duplicate frames of the same class).
 * 2. Shape: distance between the live silhouette descriptor (outline, form
 *    type, holes, radial profile - see forms.js) and the nearest training
 *    shape of the class the classifier picked. The ceiling is the 95th
 *    percentile of the same leave-one-out distance, with headroom.
 *
 * Each sample's `emb` is [MobileNet features | shape descriptor | valid flag].
 */

let enabled = true;
try {
  enabled = typeof localStorage === 'undefined' || localStorage.getItem('cc.unknown') !== 'off';
} catch (e) {
  enabled = true;
}

export function unknownEnabled() {
  return enabled;
}

export function setUnknownEnabled(v) {
  enabled = !!v;
  try {
    localStorage.setItem('cc.unknown', v ? 'on' : 'off');
  } catch (e) {
    /* storage blocked: the setting still holds for this session */
  }
}

function unit(v) {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += v[i] * v[i];
  s = Math.sqrt(s) || 1;
  const o = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) o[i] = v[i] / s;
  return o;
}

function dot(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

function shapeOf(emb, featDim) {
  if (emb.length <= featDim + 1 || emb[emb.length - 1] !== 1) return null;
  return emb.slice(featDim, emb.length - 1);
}

function dist(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += (a[i] - b[i]) * (a[i] - b[i]);
  return Math.sqrt(s / a.length);
}

const pct = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];

/** classes: [{ id, samples: [{ emb }] }] -> { rows, floor, shape } */
export function buildBank(classes, featDim) {
  const rows = [];
  for (const c of classes) {
    c.samples.forEach((s, i) => {
      rows.push({ v: unit(s.emb.subarray(0, featDim)), shape: shapeOf(s.emb, featDim), cls: c.id, idx: i });
    });
  }
  const bank = { rows, floor: null, shape: null };
  if (rows.length < 10) return bank;

  // appearance floor
  const nn = [];
  for (let i = 0; i < rows.length; i++) {
    let best = -1;
    for (let j = 0; j < rows.length; j++) {
      if (i === j) continue;
      if (rows[j].cls === rows[i].cls && Math.abs(rows[j].idx - rows[i].idx) <= 2) continue;
      const d = dot(rows[i].v, rows[j].v);
      if (d > best) best = d;
    }
    if (best > -1) nn.push(best);
  }
  if (nn.length) {
    nn.sort((a, b) => a - b);
    bank.floor = Math.max(0.3, Math.min(0.92, pct(nn, 0.05) - 0.03));
  }

  // shape ceiling
  const shaped = rows.filter((r) => r.shape);
  if (shaped.length >= 12) {
    const D = shaped[0].shape.length;
    const mean = new Float32Array(D);
    const std = new Float32Array(D);
    for (const r of shaped) for (let k = 0; k < D; k++) mean[k] += r.shape[k] / shaped.length;
    for (const r of shaped) for (let k = 0; k < D; k++) std[k] += ((r.shape[k] - mean[k]) ** 2) / shaped.length;
    for (let k = 0; k < D; k++) std[k] = Math.max(0.15, Math.sqrt(std[k]));
    for (const r of rows) {
      r.z = r.shape ? Float32Array.from(r.shape, (x, k) => (x - mean[k]) / std[k]) : null;
    }
    const loo = [];
    for (const r of shaped) {
      const same = shaped.filter((o) => o.cls === r.cls);
      if (same.length < 8) continue;
      let best = Infinity;
      for (const o of same) {
        if (o === r || Math.abs(o.idx - r.idx) <= 2) continue;
        const d = dist(r.z, o.z);
        if (d < best) best = d;
      }
      if (best < Infinity) loo.push(best);
    }
    if (loo.length >= 6) {
      loo.sort((a, b) => a - b);
      bank.shape = { mean, std, ceil: Math.max(0.6, pct(loo, 0.95) * 1.3 + 0.2) };
    }
  }
  return bank;
}

/** Highest cosine similarity between the live features and any training sample. */
export function nearestSim(bank, feat) {
  if (!bank || !bank.rows.length) return null;
  const q = unit(feat);
  let best = -1;
  for (const r of bank.rows) {
    const d = dot(q, r.v);
    if (d > best) best = d;
  }
  return best;
}

/** Distance from the live shape to the nearest training shape of class clsId (null if unknown). */
export function shapeDistance(bank, emb, featDim, clsId) {
  if (!bank || !bank.shape) return null;
  const live = shapeOf(emb, featDim);
  if (!live) return null;
  const z = Float32Array.from(live, (x, k) => (x - bank.shape.mean[k]) / bank.shape.std[k]);
  let best = Infinity;
  for (const r of bank.rows) {
    if (r.cls !== clsId || !r.z) continue;
    const d = dist(z, r.z);
    if (d < best) best = d;
  }
  return best === Infinity ? null : best;
}
