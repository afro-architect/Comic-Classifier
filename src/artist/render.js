/**
 * render.js - ink the seen object.
 *
 * drawSeen(vol, rng, view) -> prims
 *
 * Draws what the camera saw: the traced silhouette (and holes), the strongest
 * interior edge, and hatching driven by the lit height field - dense where the
 * surface turns away from the light, absent where it faces it.
 * `view` maps the volume's 0..1 frame coordinates to panel space.
 */

import { P, stroke, loop, smooth } from './ink.js';

const PASSES = [
  { angle: -0.62, below: 0.74, gap: 5.4, width: 0.85, opacity: 0.8 },
  { angle: 0.95, below: 0.5, gap: 6.6, width: 0.8, opacity: 0.8 },
  { angle: -0.15, below: 0.3, gap: 5.2, width: 0.8, opacity: 0.85 },
];

export function drawSeen(vol, rng, view) {
  if (!vol) return [];
  const out = [];
  const n = vol.n;
  const S = view.w;
  const toP = (pt) => P(view.x + (pt.x / n) * S, view.y + (pt.y / n) * S);

  /* hatching from the shade map */
  const bx0 = view.x + vol.bbox.x0 * S;
  const by0 = view.y + vol.bbox.y0 * S;
  const bx1 = view.x + vol.bbox.x1 * S;
  const by1 = view.y + vol.bbox.y1 * S;
  const cx = (bx0 + bx1) / 2;
  const cy = (by0 + by1) / 2;
  const R = Math.hypot(bx1 - bx0, by1 - by0) / 2 + 4;

  const sample = (px, py) => {
    const gx = ((px - view.x) / S) * n;
    const gy = ((py - view.y) / S) * n;
    const ix = Math.floor(gx);
    const iy = Math.floor(gy);
    if (ix < 0 || iy < 0 || ix >= n || iy >= n) return 2;
    const p = iy * n + ix;
    return vol.seen[p] ? vol.shade[p] : 2;
  };

  for (const pass of PASSES) {
    const ca = Math.cos(pass.angle);
    const sa = Math.sin(pass.angle);
    for (let c = -R + rng() * pass.gap; c < R; c += pass.gap * (0.75 + rng() * 0.5)) {
      let run = null;
      const flush = () => {
        if (run && Math.hypot(run.b.x - run.a.x, run.b.y - run.a.y) > 4) {
          const a = P(run.a.x + ca * 1.2, run.a.y + sa * 1.2);
          const b = P(run.b.x - ca * 1.2, run.b.y - sa * 1.2);
          const bow = (rng() - 0.5) * 1.6;
          const mid = P((a.x + b.x) / 2 - sa * bow, (a.y + b.y) / 2 + ca * bow);
          out.push(...stroke([a, mid, b], {
            width: pass.width * (0.8 + rng() * 0.45),
            taperIn: 0.3,
            taperOut: 0.34,
            rng,
            wob: 0.3,
            step: 5,
            opacity: pass.opacity,
          }));
        }
        run = null;
      };
      for (let t = -R; t <= R; t += 1.4) {
        const px = cx + ca * t - sa * c;
        const py = cy + sa * t + ca * c;
        const v = sample(px, py);
        if (v < pass.below) {
          if (!run) run = { a: P(px, py), b: P(px, py) };
          else run.b = P(px, py);
        } else flush();
      }
      flush();
    }
  }

  /* strongest interior edge */
  for (const l of vol.inner) {
    const pts = l.pts.map(toP);
    if (pts.length < 3) continue;
    out.push(...stroke(smooth(pts, 1, l.closed), { width: 1.1, rng, wob: 0.5, taperIn: 0.2, taperOut: 0.3, step: 4, opacity: 0.75 }));
  }

  /* silhouette and holes: the biggest loop is the heavy outer line */
  vol.outlines.forEach((l, i) => {
    const pts = l.pts.map(toP);
    if (pts.length < 3) return;
    const heavy = i === 0;
    const opts = { width: heavy ? 2.7 : 1.7, rng, wob: 0.6, taperIn: 0.1, taperOut: 0.1, step: 4 };
    if (l.closed) out.push(...loop(smooth(pts, 2, true), opts));
    else out.push(...stroke(smooth(pts, 2, false), opts));
  });

  return out;
}
