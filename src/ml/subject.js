/**
 * subject.js - which part of the frame is the thing being shown?
 *
 * The classifier used to read the whole camera square, so a busy room counted as
 * much as the hand or mug in it. These pure functions turn what the hand and
 * object finders report into one square crop around the subject. All boxes are
 * [x0, y0, x1, y1] as fractions of the square frame.
 */

// room furnishings and fittings: never the thing someone is holding up
const SCENERY = new Set([
  'person', 'chair', 'couch', 'bed', 'dining table', 'toilet', 'tv', 'refrigerator', 'oven', 'microwave', 'sink',
  'bench', 'potted plant', 'clock', 'traffic light', 'fire hydrant', 'stop sign', 'parking meter', 'car', 'bus', 'truck', 'train',
]);

const area = (b) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
const union = (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
const overlaps = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
const grow = (b, f) => {
  const mx = (b[2] - b[0]) * f;
  const my = (b[3] - b[1]) * f;
  return [b[0] - mx, b[1] - my, b[2] + mx, b[3] + my];
};
const centrality = (b) => 1 - Math.min(1, Math.hypot((b[0] + b[2]) / 2 - 0.5, (b[1] + b[3]) / 2 - 0.5) / 0.71);

const rank2 = (x) => area(x.box) * (0.2 + centrality(x.box) ** 2);

/** A square around box with breathing room, kept inside the frame. */
export function squareAround(b, margin = 1.3, min = 0.16) {
  const side = Math.min(1, Math.max(min, Math.max(b[2] - b[0], b[3] - b[1]) * margin));
  const clamp = (v) => Math.max(0, Math.min(1 - side, v));
  const x = clamp((b[0] + b[2]) / 2 - side / 2);
  const y = clamp((b[1] + b[3]) / 2 - side / 2);
  return [x, y, x + side, y + side];
}

/**
 * hands: [{ box, score }], objects: [{ box, score, label }].
 * Returns { box, by: 'hand' | 'object' } or null when neither finder saw a subject.
 */
export function pickSubject(hands, objects, margin = 1.4) {
  const things = (objects || []).filter((o) => !SCENERY.has(o.label) && area(o.box) < 0.85);
  const sure = (hands || []).filter((h) => h.score >= 0.5);
  if (sure.length) {
    // the biggest, most central hand is the one being held up to the camera
    const rank = (h) => area(h.box) * (0.5 + centrality(h.box));
    const hand = sure.reduce((a, b) => (rank(b) > rank(a) ? b : a));
    let box = hand.box;
    const reach = grow(hand.box, 0.15);
    // whatever that hand is holding belongs in the picture too
    for (const o of things) {
      if (o.score >= 0.25 && overlaps(reach, o.box) && area(o.box) < Math.max(0.12, 6 * area(hand.box))) box = union(box, o.box);
    }
    // a much bigger, more central object elsewhere in the frame is what is being shown, not a hand off to the side
    const rival = things.find((o) => o.score >= 0.35 && !overlaps(reach, o.box) && rank2(o) > 2 * rank2(hand));
    if (rival) return { box: squareAround(rival.box, margin), by: 'object' };
    return { box: squareAround(box, margin), by: 'hand' };
  }
  const rank = (o) => o.score * (0.3 + centrality(o.box)) * Math.sqrt(area(o.box));
  const found = things.filter((o) => o.score >= 0.2);
  if (!found.length) return null;
  const best = found.reduce((a, b) => (rank(b) > rank(a) ? b : a));
  return { box: squareAround(best.box, margin), by: 'object' };
}
