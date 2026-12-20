/**
 * unknown.js - is this frame like anything the user trained on?
 *
 * k-NN votes say which class is nearest, never whether any class is near.
 * This keeps a bank of unit-length training embeddings and compares each
 * live embedding to its nearest stored sample (cosine similarity). The cut-off
 * is learned from the user's own samples: how similar is each sample to its
 * nearest neighbour once same-class near-duplicates (adjacent webcam frames)
 * are ignored?
 */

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

/** classes: [{ id, samples: [{ emb }] }] -> { rows, floor } */
export function buildBank(classes) {
  const rows = [];
  for (const c of classes) c.samples.forEach((s, i) => rows.push({ v: unit(s.emb), cls: c.id, idx: i }));
  if (rows.length < 10) return { rows, floor: null };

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
  if (!nn.length) return { rows, floor: null };
  nn.sort((a, b) => a - b);
  const p5 = nn[Math.floor(nn.length * 0.05)];
  return { rows, floor: Math.max(0.3, Math.min(0.92, p5 - 0.03)) };
}

/** Highest cosine similarity between emb and any stored training sample. */
export function nearestSim(bank, emb) {
  if (!bank || !bank.rows.length) return null;
  const q = unit(emb);
  let best = -1;
  for (const r of bank.rows) {
    const d = dot(q, r.v);
    if (d > best) best = d;
  }
  return best;
}
