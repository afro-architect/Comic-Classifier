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
      const small = area(o.box) < Math.max(0.12, 6 * area(hand.box));
      // a mug held close fills much of the frame, so a surer find may be large
      if (overlaps(reach, o.box) && ((o.score >= 0.25 && small) || (o.score >= 0.35 && area(o.box) < 0.6))) box = union(box, o.box);
    }
    // a much bigger, more central object elsewhere in the frame is what is being shown, not a hand off to the side
    const rival = things.find((o) => o.score >= 0.35 && !overlaps(reach, o.box) && rank2(o) > 2 * rank2(hand));
    if (rival) return { box: squareAround(rival.box, margin), by: 'object' };
    return { box: squareAround(box, margin), by: 'hand' };
  }
  const rank = (o) => o.score * (0.3 + centrality(o.box)) * Math.sqrt(area(o.box));
  // without a hand, a weak or off-centre guess is worse than reading the whole frame
  const found = things.filter((o) => o.score >= 0.35 && centrality(o.box) >= 0.45);
  if (!found.length) return null;
  const best = found.reduce((a, b) => (rank(b) > rank(a) ? b : a));
  return { box: squareAround(best.box, margin), by: 'object' };
}

/**
 * Views of the square frame to look at, as a scale about its centre: as it is,
 * shrunk (a hand close to the camera is only found with room around it), then
 * enlarged (small, far-off subjects).
 */
export const VIEWS = [1, 0.7, 0.5, 1.43];

/** detect(scale) -> { hands, objects } in that view's coordinates. Resolves to { box, by } or null. */
export async function findSubject(detect) {
  let object = null;
  let things = []; // objects from earlier views still compete with a hand found later
  for (const k of VIEWS) {
    // eslint-disable-next-line no-await-in-loop
    const seen = await detect(k);
    if (!seen) break;
    const back = (o) => ({ ...o, box: o.box.map((v) => Math.max(0, Math.min(1, (v - (1 - k) / 2) / k))) });
    things = things.concat(seen.objects.map(back));
    // each extra view is only trusted for what it is for: shrunk views for hands close
    // to the camera (big ones), the enlarged view for small hands wholly inside it
    const whole = (b) => b[0] > 0.03 && b[1] > 0.03 && b[2] < 0.97 && b[3] < 0.97;
    const hands = seen.hands.filter((h) => k <= 1 || whole(h.box)).map(back).filter((h) => k >= 1 || area(h.box) >= 0.08);
    const found = pickSubject(hands, things);
    if (found?.by === 'hand') return found;
    if (found && !object) {
      object = found;
      // a clear object in the unaltered frame needs no second look
      if (k === 1 && seen.objects.some((o) => o.label !== 'person' && o.score >= 0.6)) return object;
    }
  }
  return object;
}
