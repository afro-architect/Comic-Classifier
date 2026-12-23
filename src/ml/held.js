// Held objects. An object finder names and boxes everyday things (cup, phone, book, bottle...).
// If one is touching the hand, the cutout tool is asked for its real outline, and the shape is
// drawn as a simple primitive: a cylinder for cups and bottles, a flat box for phones and books.

const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const mean = (arr) => [arr.reduce((t, q) => t + q[0], 0) / arr.length, arr.reduce((t, q) => t + q[1], 0) / arr.length];

const ROUND = new Set(['cup', 'bottle', 'vase', 'wine glass', 'bowl']);
// too big to be held up to the camera: in a busy room these sit behind the hand
const SKIP = new Set(['wheelchair', 'laptop', 'keyboard', 'tv']);
const FLAT = new Set(['cell phone', 'book', 'remote', 'mouse', 'scissors', 'toothbrush', 'knife', 'fork', 'spoon']);

/** The detected object that the hand is touching, or null. Joints and boxes are in grid units. */
export function pickHeld(H, n, objs) {
  const palm = d(H[0], H[9]) || 1;
  const pts = [4, 8, 12, 16, 20].map((i) => H[i]).concat([mean([H[0], H[5], H[9], H[13], H[17]])]);
  let best = null;
  for (const o of objs || []) {
    if (SKIP.has(o.label)) continue;
    const [x0, y0, x1, y1] = o.box;
    const w = x1 - x0;
    const h = y1 - y0;
    const thin = o.label === 'cane'; // a cane is long and narrow
    if (w > n * 0.8 || h > n * 0.8 || Math.max(w, h) < palm * 0.5 || (!thin && (w < palm * 0.25 || h < palm * 0.25))) continue;
    let near = 0;
    for (const q of pts) {
      const dx = Math.max(x0 - q[0], 0, q[0] - x1);
      const dy = Math.max(y0 - q[1], 0, q[1] - y1);
      if (Math.hypot(dx, dy) <= palm * 0.35) near++;
    }
    if (near < 2 || (thin && near < 4)) continue; // a cane is only believed when the whole hand grips it
    // a held thing is a few palms across, not most of the body; a clearly gripped one (4+ points on it) may score lower
    if (!thin && Math.max(w, h) > palm * 4) continue;
    if (!o.owl && !(o.score >= 0.35 || (o.score >= 0.25 && near >= 4))) continue;
    const score = o.score + near * 0.1;
    if (!best || score > best.s) best = { s: score, o, palm };
  }
  return best ? { label: best.o.label, score: best.o.score, box: best.o.box, palm: best.palm } : null;
}

/** Points to ask the cutout tool about: the middle of the box, with the hand's own joints ruled out. Fractions of the frame. */
export function probePoints(cand, H, n) {
  const [x0, y0, x1, y1] = cand.box;
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const pos = [{ x: cx / n, y: cy / n }];
  const neg = [];
  for (const i of [0, 2, 4, 5, 8, 9, 12, 13, 16, 17, 20]) {
    const q = H[i];
    const inner = q[0] > x0 + (x1 - x0) * 0.25 && q[0] < x1 - (x1 - x0) * 0.25 && q[1] > y0 + (y1 - y0) * 0.25 && q[1] < y1 - (y1 - y0) * 0.25;
    if (!inner) neg.push({ x: q[0] / n, y: q[1] / n });
  }
  return { pos, neg };
}

/** Turn the cutout answer (or, failing that, the detector box) into an oriented box and a shape kind. */
export function shapeHeld(cand, n, probe, hand) {
  const [bx0, by0, bx1, by1] = cand.box;
  const kind = ROUND.has(cand.label) ? 'round' : FLAT.has(cand.label) ? 'flat' : 'box';
  const fromBox = () => ({ kind, label: cand.label, from: 'box', c: [(bx0 + bx1) / 2, (by0 + by1) / 2], u: [0, 1], v: [1, 0], a: Math.max((by1 - by0) / 2, (bx1 - bx0) / 2) * ((by1 - by0) >= (bx1 - bx0) ? 1 : 1), b: Math.min((by1 - by0) / 2, (bx1 - bx0) / 2), horizontal: (bx1 - bx0) > (by1 - by0) * 1.4 });
  if (!probe) return fromBox();
  const px = [];
  for (let i = 0; i < n * n; i++) if (probe[i] > 0.5) px.push(i);
  const A = px.length;
  const boxA = (bx1 - bx0) * (by1 - by0);
  if (A < boxA * 0.25 || A > boxA * 1.6) return fromBox();
  let both = 0;
  let inBox = 0;
  let sx = 0;
  let sy = 0;
  for (const i of px) {
    const x = i % n;
    const y = Math.floor(i / n);
    if (hand && hand[i] > 0.5) both++;
    if (x >= bx0 - 2 && x <= bx1 + 2 && y >= by0 - 2 && y <= by1 + 2) inBox++;
    sx += x;
    sy += y;
  }
  if (both / A > 0.4 || inBox / A < 0.8) return fromBox();
  const c = [sx / A, sy / A];
  let cxx = 0, cxy = 0, cyy = 0;
  for (const i of px) {
    const x = (i % n) - c[0];
    const y = Math.floor(i / n) - c[1];
    cxx += x * x; cxy += x * y; cyy += y * y;
  }
  const th = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
  let u = [Math.cos(th), Math.sin(th)];
  let v = [-u[1], u[0]];
  let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9;
  for (const i of px) {
    const x = (i % n) - c[0];
    const y = Math.floor(i / n) - c[1];
    const pu = x * u[0] + y * u[1];
    const pv = x * v[0] + y * v[1];
    if (pu < u0) u0 = pu; if (pu > u1) u1 = pu; if (pv < v0) v0 = pv; if (pv > v1) v1 = pv;
  }
  let a = (u1 - u0) / 2;
  let b = (v1 - v0) / 2;
  const mid = [c[0] + u[0] * (u0 + u1) / 2 + v[0] * (v0 + v1) / 2, c[1] + u[1] * (u0 + u1) / 2 + v[1] * (v0 + v1) / 2];
  if (A / (4 * a * b || 1) < 0.5) return fromBox();
  if (b > a) { [a, b] = [b, a]; [u, v] = [v, u]; }
  return { kind, label: cand.label, from: 'cutout', c: mid, u, v, a, b };
}
