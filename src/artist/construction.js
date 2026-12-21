/**
 * construction.js - the "form sheet" under the inked motif.
 *
 * drawConstruction(sheet, rng, box) -> prims
 *
 * Draws the extracted boolean forms as thin, straight construction lines in
 * the same nib engine as the rest of the panel. Additive forms get full
 * volumes (overshooting corner lines, centre axes, cross-section ellipses);
 * subtractive forms are drawn fainter with a cut-away hatch and a cross.
 * Kinds: box, rounded box, capsule, cylinder, sphere, torus, cone, frustum.
 * When the forms carry a depth (z, larger = nearer) they are drawn far to
 * near, and each nearer form hides the construction lines behind it.
 */

import { P, line, loop, hatch, pathData, PAPER } from './ink.js';
import { constructionOn } from '../ml/forms.js';

function ellipsePts(cx, cy, rx, ry, tf, n = 28) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    out.push(tf(cx + Math.cos(a) * rx, cy + Math.sin(a) * ry));
  }
  return out;
}

export function drawConstruction(sheet, rng, box) {
  if (!sheet || !sheet.forms || !sheet.forms.length || !constructionOn()) return [];
  const out = [];
  const s = Math.min(box.w, box.h);
  const ox = box.x + (box.w - s) / 2;
  const oy = box.y + (box.h - s) / 2;
  const fallback = sheet.source === 'fallback';

  const adds = sheet.forms.filter((f) => f.op === 'add');
  const cuts = sheet.forms.filter((f) => f.op === 'sub');
  const layered = adds.length > 1 && adds.every((f) => typeof f.z === 'number');
  const ordered = layered ? [...adds].sort((a, b) => a.z - b.z).concat(cuts) : sheet.forms;
  let drawnAdds = 0;
  // when the best single primitive overlaps the real shape poorly (a hand, a plant), the
  // scaffolding would only add noise: keep it as a faint hint
  const lead = adds.reduce((m, f) => (!m || f.w * f.h > m.w * m.h ? f : m), null);
  const poorFit = lead && typeof lead.iou === 'number' && lead.iou < 0.6;

  for (const f of ordered) {
    const sub = f.op === 'sub';
    const op = (fallback ? 0.22 : 0.4) * (sub ? 0.75 : 1) * (poorFit ? 0.3 : 1);
    const base = { width: sub ? 0.8 : 0.95, rng, wob: 0.3, taperIn: 0.12, taperOut: 0.12, step: 5, opacity: op };

    const C = { x: ox + f.cx * s, y: oy + f.cy * s };
    const w = f.w * s;
    const h = f.h * s;
    const frame = (angle) => {
      const ca = Math.cos(angle);
      const sa = Math.sin(angle);
      return (u, v) => P(C.x + u * ca - v * sa, C.y + u * sa + v * ca);
    };
    const tf = frame(f.angle || 0);

    const seg = (a, b, o = {}) => out.push(...line(a, b, { ...base, ...o }));
    // a line pushed past both ends: the overshoot that reads as "construction"
    const over = (a, b, k = 0.1, o = {}) => {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      seg(P(a.x - dx * k, a.y - dy * k), P(b.x + dx * k, b.y + dy * k), o);
    };
    const dash = (a, b, o = {}) => {
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const n = Math.max(1, Math.floor(len / 11));
      for (let i = 0; i < n; i++) {
        const t0 = i / n;
        const t1 = t0 + 0.55 / n;
        seg(P(a.x + (b.x - a.x) * t0, a.y + (b.y - a.y) * t0), P(a.x + (b.x - a.x) * t1, a.y + (b.y - a.y) * t1), { taperIn: 0.05, taperOut: 0.05, ...o });
      }
    };

    // a nearer form hides the construction lines of the forms drawn before it
    if (layered && !sub) {
      if (drawnAdds > 0) {
        let outline;
        if (f.kind === 'sphere' || f.kind === 'torus') outline = ellipsePts(0, 0, w / 2, h / 2, tf, 24);
        else if (f.kind === 'cone' || f.kind === 'frustum') {
          const a = w / 2;
          const hw0 = (f.hw0 ?? f.h / 2) * s;
          const hw1 = (f.hw1 ?? f.h / 2) * s;
          outline = [tf(-a, -hw0), tf(a, -hw1), tf(a, hw1), tf(-a, hw0)];
        } else outline = [tf(-w / 2, -h / 2), tf(w / 2, -h / 2), tf(w / 2, h / 2), tf(-w / 2, h / 2)];
        out.push({ d: pathData(outline, true), fill: PAPER, opacity: 0.9 });
      }
      drawnAdds++;
    }

    // cut-away hatch for subtractive volumes
    if (sub) {
      const poly = f.kind === 'sphere' || f.kind === 'torus'
        ? ellipsePts(0, 0, w / 2, h / 2, tf, 20)
        : [tf(-w / 2, -h / 2), tf(w / 2, -h / 2), tf(w / 2, h / 2), tf(-w / 2, h / 2)];
      out.push(...hatch(poly, { value: 0.22, rng, angle: 0.75, spacing: 6.5, width: 0.6, opacity: 0.42, maxPasses: 1 }));
    }

    if (f.kind === 'box') {
      const d = Math.min(w, h) * 0.2;
      const F = [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]].map(([u, v]) => tf(u, v));
      const B = [[-w / 2 + d, -h / 2 - d], [w / 2 + d, -h / 2 - d], [w / 2 + d, h / 2 - d], [-w / 2 + d, h / 2 - d]].map(([u, v]) => tf(u, v));
      for (let i = 0; i < 4; i++) over(F[i], F[(i + 1) % 4]);
      over(B[0], B[1], 0.06);
      over(B[1], B[2], 0.06);
      dash(B[2], B[3]);
      dash(B[3], B[0]);
      over(F[0], B[0], 0.05);
      over(F[1], B[1], 0.05);
      over(F[2], B[2], 0.05);
      dash(F[3], B[3]);
    } else if (f.kind === 'sphere' || f.kind === 'torus') {
      out.push(...loop(ellipsePts(0, 0, w / 2, h / 2, tf), { ...base, step: 6 }));
      if (f.kind === 'torus') {
        // the hole of the ring, and the tube's centre line
        out.push(...loop(ellipsePts(0, 0, (w / 2) * 0.42, (h / 2) * 0.42, tf), { ...base, step: 6 }));
        out.push(...loop(ellipsePts(0, 0, (w / 2) * 0.71, (h / 2) * 0.71, tf), { ...base, opacity: op * 0.7, step: 6 }));
      } else {
        out.push(...loop(ellipsePts(0, 0, w / 2, (h / 2) * 0.3, tf), { ...base, opacity: op * 0.8, step: 6 }));
        out.push(...loop(ellipsePts(0, 0, (w / 2) * 0.3, h / 2, tf), { ...base, opacity: op * 0.8, step: 6 }));
      }
    } else if (f.kind === 'cone' || f.kind === 'frustum') {
      // the taper runs along the form's own u axis
      const a = w / 2;
      const hw0 = (f.hw0 ?? f.h / 2) * s;
      const hw1 = (f.hw1 ?? f.h / 2) * s;
      const c0 = Math.max(0.5, hw0 * 0.3);
      const c1 = Math.max(0.5, hw1 * 0.3);
      const pointed0 = hw0 < 1.5;
      const pointed1 = hw1 < 1.5;
      if (!pointed0) out.push(...loop(ellipsePts(-(a - c0), 0, c0, hw0, tf), { ...base, step: 6 }));
      if (!pointed1) out.push(...loop(ellipsePts(a - c1, 0, c1, hw1, tf), { ...base, step: 6 }));
      const p0 = pointed0 ? tf(-a, 0) : null;
      const p1 = pointed1 ? tf(a, 0) : null;
      for (const sgn of [-1, 1]) {
        over(p0 || tf(-(a - c0), sgn * hw0), p1 || tf(a - c1, sgn * hw1), 0.05);
        if (pointed0 || pointed1) break;
      }
      if (pointed0 || pointed1) {
        const wide = pointed0 ? tf(a - c1, hw1) : tf(-(a - c0), hw0);
        const wide2 = pointed0 ? tf(a - c1, -hw1) : tf(-(a - c0), -hw0);
        const tip = pointed0 ? p0 : p1;
        over(tip, wide, 0.05);
        over(tip, wide2, 0.05);
      }
      dash(tf(-a * 1.12, 0), tf(a * 1.12, 0));
    } else {
      // cylinder, rounded box, capsule: the axis runs along the longer side
      const along = w >= h;
      const g = frame((f.angle || 0) + (along ? 0 : Math.PI / 2));
      const L = Math.max(w, h);
      const R = Math.min(w, h) / 2;
      const cap = R * 0.3;
      const a = L / 2 - cap;
      out.push(...loop(ellipsePts(-a, 0, cap, R, g), { ...base, step: 6 }));
      out.push(...loop(ellipsePts(a, 0, cap, R, g), { ...base, step: 6 }));
      over(g(-a, -R), g(a, -R), 0.06);
      over(g(-a, R), g(a, R), 0.06);
      dash(g(-L / 2 * 1.12, 0), g(L / 2 * 1.12, 0));
    }

    // centre cross on every form
    const k = Math.min(w, h) * 0.14;
    seg(tf(-k, 0), tf(k, 0), { opacity: op * 0.9 });
    seg(tf(0, -k), tf(0, k), { opacity: op * 0.9 });

    if (sub) {
      const x = Math.min(w, h) * 0.22;
      seg(tf(-x, -x), tf(x, x), { width: 1.2, opacity: 0.55 });
      seg(tf(-x, x), tf(x, -x), { width: 1.2, opacity: 0.55 });
    }
  }
  return out;
}
