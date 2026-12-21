/**
 * Runs the MediaPipe interactive segmenter off the page's main thread, so a slow
 * cutout never freezes the camera, the record button or the confidence bars.
 */
let seg = null;
let hands = null; // MediaPipe hand landmarker: finds hands anywhere in the frame, with 21 joints each
const HAND_MODEL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

async function init(base, model) {
  // classic worker: MediaPipe's WebAssembly loader needs importScripts, which module workers lack.
  // The CDN serves the .cjs bundle with a type browsers refuse to run as a script, so fetch and evaluate it.
  const code = await (await fetch(`${base}/vision_bundle.cjs`)).text();
  const holder = { exports: {} };
  new Function('exports', 'module', code)(holder.exports, holder);
  const mod = holder.exports;
  const vision = await mod.FilesetResolver.forVisionTasks(`${base}/wasm`);
  try {
    seg = await mod.InteractiveSegmenter.createFromOptions(vision, { baseOptions: { modelAssetPath: model, delegate: 'CPU' } });
  } catch (e) {
    seg = await mod.InteractiveSegmenter.createFromOptions(vision, { baseOptions: { modelAssetPath: model, delegate: 'GPU' } });
  }
  try {
    hands = await mod.HandLandmarker.createFromOptions(vision, {
      baseOptions: { modelAssetPath: HAND_MODEL, delegate: 'CPU' },
      runningMode: 'IMAGE',
      numHands: 2,
      minHandDetectionConfidence: 0.3,
      minHandPresenceConfidence: 0.3,
    });
  } catch (e) {
    hands = null; // no hand finder: the centre-point cutout still works
  }
}

const POS = [0, 1, 2, 5, 9, 13, 17, 4, 8, 12, 16, 20, 3, 6, 10, 14, 18];

/** Prompt points for the biggest hand: its joints as positives, a ring of points around it as negatives. */
function handPrompt(bitmap) {
  if (!hands) {
    return null;
  }
  let r;
  try {
    r = hands.detect(bitmap);
  } catch (e) {
    return null;
  }
  if (!r || !r.landmarks || !r.landmarks.length) return null;
  let best = null;
  let bestA = -1;
  for (const L of r.landmarks) {
    const xs = L.map((q) => q.x);
    const ys = L.map((q) => q.y);
    const a = (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys));
    if (a > bestA) {
      bestA = a;
      best = L;
    }
  }
  const xs = best.map((q) => q.x);
  const ys = best.map((q) => q.y);
  const x0 = Math.min(...xs);
  const x1 = Math.max(...xs);
  const y0 = Math.min(...ys);
  const y1 = Math.max(...ys);
  const mx = (x1 - x0) * 0.5;
  const my = (y1 - y0) * 0.5;
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const negatives = [];
  for (const [a, b] of [[x0 - mx, y0 - my], [x1 + mx, y0 - my], [x0 - mx, y1 + my], [x1 + mx, y1 + my], [cx, y0 - my], [cx, y1 + my], [x0 - mx, cy], [x1 + mx, cy]]) {
    if (a > 0.01 && a < 0.99 && b > 0.01 && b < 0.99) negatives.push({ x: a, y: b });
  }
  return {
    positives: POS.map((i) => ({ x: best[i].x, y: best[i].y })),
    negatives,
    joints: best.map((q) => [q.x, q.y]),
  };
}

function run(positives, negatives, noCenter) {
  const strokes = noCenter ? [] : [{ brushMode: 1, point: [{ x: 0.5, y: 0.5 }], isCompleted: true }];
  for (const p of positives) strokes.push({ brushMode: 1, point: [p], isCompleted: true });
  for (const p of negatives) strokes.push({ brushMode: 2, point: [p], isCompleted: true });
  const mask = seg.segment(strokes);
  const w = mask.width;
  const h = mask.height;
  const raw = new Float32Array(mask.getAsFloat32Array());
  mask.close();
  return { w, h, raw };
}

self.onmessage = async (ev) => {
  const m = ev.data;
  try {
    if (m.type === 'init') {
      await init(m.base, m.model);
      self.postMessage({ type: 'ready' });
      return;
    }
    let joints = null;
    let guided = null;
    if (m.type === 'frame') {
      guided = handPrompt(m.bitmap);
      seg.setImage(m.bitmap);
      if (m.bitmap.close) m.bitmap.close();
    }
    let out;
    if (guided) {
      out = run(guided.positives, guided.negatives, true);
      let a = 0;
      for (let i = 0; i < out.raw.length; i++) if (out.raw[i] > 0.5) a++;
      if (a > 0.01 * out.raw.length) joints = guided.joints;
      else out = null;
    }
    if (!out) out = run(m.positives || [], m.negatives || [], false);
    self.postMessage({ id: m.id, joints, ...out }, [out.raw.buffer]);
  } catch (e) {
    if (m.type === 'init') self.postMessage({ type: 'failed', error: String(e && e.stack ? e.stack : e) });
    else self.postMessage({ id: m.id, error: String(e) });
  }
};
