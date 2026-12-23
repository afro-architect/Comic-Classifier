/**
 * Runs the MediaPipe interactive segmenter off the page's main thread, so a slow
 * cutout never freezes the camera, the record button or the confidence bars.
 */
let seg = null;
let hands = null;
let mod = null;
let vision = null;
let objectsTried = false;
let objects = null; // object finder (80 everyday classes), used to find a mug or phone held in a hand
let faces = null; // face finder, used only to keep faces and hair out of a hand's cutout // MediaPipe hand landmarker: finds hands anywhere in the frame, with 21 joints each
const HAND_MODEL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

// the object finder (about 14 MB) loads only when the person has it switched on
async function loadObjects() {
  if (objects || objectsTried || !mod) return;
  objectsTried = true;
  try {
    objects = await mod.ObjectDetector.createFromOptions(vision, { baseOptions: { modelAssetPath: OBJECT_MODEL, delegate: 'CPU' }, runningMode: 'IMAGE', scoreThreshold: 0.2, maxResults: 12 });
  } catch (e) {
    objects = null;
  }
}

async function init(base, model) {
  // classic worker: MediaPipe's WebAssembly loader needs importScripts, which module workers lack.
  // The CDN serves the .cjs bundle with a type browsers refuse to run as a script, so fetch and evaluate it.
  const code = await (await fetch(`${base}/vision_bundle.cjs`)).text();
  const holder = { exports: {} };
  new Function('exports', 'module', code)(holder.exports, holder);
  mod = holder.exports;
  vision = await mod.FilesetResolver.forVisionTasks(`${base}/wasm`);
  try {
    seg = await mod.InteractiveSegmenter.createFromOptions(vision, { baseOptions: { modelAssetPath: model, delegate: 'CPU' } });
  } catch (e) {
    seg = await mod.InteractiveSegmenter.createFromOptions(vision, { baseOptions: { modelAssetPath: model, delegate: 'GPU' } });
  }
  try {
    hands = await mod.HandLandmarker.createFromOptions(vision, {
      baseOptions: { modelAssetPath: HAND_MODEL, delegate: 'CPU' },
      runningMode: 'IMAGE',
      numHands: 4,
      minHandDetectionConfidence: 0.2,
      minHandPresenceConfidence: 0.2,
    });
  } catch (e) {
    hands = null; // no hand finder: the centre-point cutout still works
  }
  try {
    faces = await mod.FaceDetector.createFromOptions(vision, { baseOptions: { modelAssetPath: FACE_MODEL, delegate: 'CPU' }, runningMode: 'IMAGE', minDetectionConfidence: 0.3 });
  } catch (e) {
    faces = null;
  }
}

const POS = [0, 1, 2, 5, 9, 13, 17, 4, 8, 12, 16, 20, 3, 6, 10, 14, 18];

const OBJECT_MODEL = 'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float32/1/efficientdet_lite0.tflite';
const FACE_MODEL = 'https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite';

const boxOf = (L) => {
  const xs = L.map((q) => q.x);
  const ys = L.map((q) => q.y);
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
};
const inBox = (p, b, pad) => p.x > b.x0 - pad && p.x < b.x1 + pad && p.y > b.y0 - pad && p.y < b.y1 + pad;

const VIEWS = [1, 0.6, 0.45];

/** Confident hands in the picture shrunk to k of its size, with joints mapped back to the full picture. */
function detectHands(bitmap, k) {
  let input = bitmap;
  if (k !== 1) {
    input = new OffscreenCanvas(bitmap.width, bitmap.height);
    const g = input.getContext('2d');
    g.fillStyle = '#777';
    g.fillRect(0, 0, bitmap.width, bitmap.height);
    g.drawImage(bitmap, (bitmap.width * (1 - k)) / 2, (bitmap.height * (1 - k)) / 2, bitmap.width * k, bitmap.height * k);
  }
  const r = hands.detect(input);
  if (!r || !r.landmarks) return [];
  const back = (q) => ({ x: 0.5 + (q.x - 0.5) / k, y: 0.5 + (q.y - 0.5) / k });
  // low-confidence detections are often a sleeve or a face, not a hand
  return r.landmarks
    .map((L, i) => ({ L: L.map(back), score: r.handedness?.[i]?.[0]?.score || 0 }))
    .filter((h) => h.score >= 0.55)
    .map((h) => {
      const b = boxOf(h.L);
      return { ...h, b, a: (b.x1 - b.x0) * (b.y1 - b.y0) };
    });
}

/**
 * Prompt points for the hands in the frame: every clearly visible hand's joints are positives;
 * a ring around each hand, and the middle and top of any face, are negatives (so a hand held
 * to a cheek or forehead does not pull the face or hair into the cutout).
 */
function handPrompt(bitmap, wantObjects) {
  if (!hands) return null;
  let all = [];
  try {
    // the hand finder misses hands that fill the picture, so look again from further back
    for (const k of VIEWS) {
      all = detectHands(bitmap, k);
      if (all.length) break;
    }
  } catch (e) {
    return null;
  }
  if (!all.length) return null;
  const biggest = Math.max(...all.map((h) => h.a));
  // keep the hands that are a fair size next to the biggest one; ignore tiny far-off ones
  const picked = all.filter((h) => h.a >= 0.25 * biggest).sort((p, q) => q.a - p.a).slice(0, 2);
  const boxes = picked.map((h) => h.b);
  const negatives = [];
  const addNeg = (p) => {
    if (p.x <= 0.01 || p.x >= 0.99 || p.y <= 0.01 || p.y >= 0.99) return;
    if (boxes.some((b) => inBox(p, b, 0.01))) return;
    negatives.push(p);
  };
  for (const { b } of picked) {
    const mx = (b.x1 - b.x0) * 0.5;
    const my = (b.y1 - b.y0) * 0.5;
    const cx = (b.x0 + b.x1) / 2;
    const cy = (b.y0 + b.y1) / 2;
    for (const [x, y] of [[b.x0 - mx, b.y0 - my], [b.x1 + mx, b.y0 - my], [b.x0 - mx, b.y1 + my], [b.x1 + mx, b.y1 + my], [cx, b.y0 - my], [cx, b.y1 + my], [b.x0 - mx, cy], [b.x1 + mx, cy]]) addNeg({ x, y });
  }
  if (faces) {
    try {
      const fr = faces.detect(bitmap);
      for (const d of (fr && fr.detections) || []) {
        const bb = d.boundingBox;
        if (!bb) continue;
        const W = bitmap.width;
        const H = bitmap.height;
        const fx = (bb.originX + bb.width / 2) / W;
        const fy = (bb.originY + bb.height / 2) / H;
        addNeg({ x: fx, y: fy });
        addNeg({ x: fx, y: (bb.originY - bb.height * 0.25) / H }); // hair above the face
        addNeg({ x: (bb.originX + bb.width * 0.15) / W, y: (bb.originY + bb.height * 0.85) / H }); // chin and jaw
      }
    } catch (e) {
      /* no face check: the hand ring still applies */
    }
  }
  const found = [];
  if (objects && wantObjects) {
    try {
      const W = bitmap.width;
      const H = bitmap.height;
      for (const d of (objects.detect(bitmap).detections) || []) {
        const bb = d.boundingBox;
        const c = d.categories && d.categories[0];
        if (!bb || !c || c.categoryName === 'person') continue;
        found.push({ label: c.categoryName, score: c.score, box: [bb.originX / W, bb.originY / H, (bb.originX + bb.width) / W, (bb.originY + bb.height) / H] });
      }
    } catch (e) {
      /* no object check */
    }
  }
  return {
    positives: picked.flatMap((h) => POS.map((i) => ({ x: h.L[i].x, y: h.L[i].y }))),
    negatives,
    joints: picked.map((h) => h.L.map((q) => [q.x, q.y])),
    objects: found,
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
    let objList = null;
    let guided = null;
    if (m.type === 'frame') {
      if (m.findObjects) await loadObjects();
      guided = m.skipHands ? null : handPrompt(m.bitmap, !!m.findObjects);
      seg.setImage(m.bitmap);
      if (m.bitmap.close) m.bitmap.close();
    }
    let out;
    if (guided) {
      out = run(guided.positives, guided.negatives, true);
      let a = 0;
      for (let i = 0; i < out.raw.length; i++) if (out.raw[i] > 0.5) a++;
      if (a > 0.01 * out.raw.length) { joints = guided.joints; objList = guided.objects; }
      else out = null;
    }
    if (!out) out = run(m.positives || [], m.negatives || [], !!m.noCenter);
    self.postMessage({ id: m.id, joints, objects: objList, ...out }, [out.raw.buffer]);
  } catch (e) {
    if (m.type === 'init') self.postMessage({ type: 'failed', error: String(e && e.stack ? e.stack : e) });
    else self.postMessage({ id: m.id, error: String(e) });
  }
};
