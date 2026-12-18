/**
 * traced.js — ink the subject the camera actually saw.
 *
 * Draws the traced outline from the perception descriptor and hatches it by
 * the real light and dark areas of the frame, in the same nib-stroke style as
 * the motif library.
 */

import { P, loop, hatch, smooth } from './ink.js';

const C = (rng, w = 3) => ({ width: w, rng, wob: 1.05, taperIn: 0.22, taperOut: 0.3, step: 4 });

const levelOf = (t) => (t >= 0.78 ? 3 : t >= 0.55 ? 2 : t >= 0.34 ? 1 : 0);

export function drawTraced(rng, box, v) {
  const [bx, by, bw, bh] = v.box;
  const s = Math.min(box.w / Math.max(bw, 0.05), box.h / Math.max(bh, 0.05)) * 0.94;
  const ox = box.x + (box.w - bw * s) / 2 - bx * s;
  const oy = box.y + box.h * 0.97 - (by + bh) * s;
  const X = (u) => ox + u * s;
  const Y = (w) => oy + w * s;
  const out = [];
  const G = v.grid;

  // shading: merge neighbouring cells of the same tone into runs
  for (let gy = 0; gy < G; gy++) {
    let gx = 0;
    while (gx < G) {
      const i = gy * G + gx;
      const lvl = v.inside[i] ? levelOf(v.tone[i]) : 0;
      if (!lvl) {
        gx++;
        continue;
      }
      let e = gx + 1;
      while (e < G && v.inside[gy * G + e] && levelOf(v.tone[gy * G + e]) === lvl) e++;
      const poly = [P(X(gx / G), Y(gy / G)), P(X(e / G), Y(gy / G)), P(X(e / G), Y((gy + 1) / G)), P(X(gx / G), Y((gy + 1) / G))];
      out.push(...hatch(poly, { value: 0.3, rng, angle: -1.1, spacing: 7, width: 0.8, opacity: 0.8 }));
      if (lvl >= 2) out.push(...hatch(poly, { value: 0.62, rng, angle: -1.1, spacing: 4.4, width: 0.9 }));
      if (lvl >= 3) out.push(...hatch(poly, { value: 0.5, rng, angle: 0.55, spacing: 5, width: 0.8, opacity: 0.85 }));
      gx = e;
    }
  }

  // the outline, inked last so it sits on top of the shading
  const pts = v.contour.map(([u, w]) => P(X(u), Y(w)));
  if (pts.length >= 3) out.push(...loop(smooth(pts, 1, true), C(rng, 3)));
  return out;
}
