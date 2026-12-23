/**
 * Finds hands and everyday objects in a camera frame, off the main thread.
 * It only reports boxes; subject.js decides which one is being shown.
 */
const WASM = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision';
const HAND = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
const OBJECT = 'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float32/1/efficientdet_lite0.tflite';

let hands = null;
let objects = null;

async function init() {
  // classic worker: fetch and evaluate the CommonJS bundle (see segment.worker.js)
  const code = await (await fetch(`${WASM}/vision_bundle.cjs`)).text();
  const holder = { exports: {} };
  new Function('exports', 'module', code)(holder.exports, holder);
  const mod = holder.exports;
  const vision = await mod.FilesetResolver.forVisionTasks(`${WASM}/wasm`);
  hands = await mod.HandLandmarker.createFromOptions(vision, {
    baseOptions: { modelAssetPath: HAND, delegate: 'CPU' },
    runningMode: 'IMAGE',
    numHands: 4,
    minHandDetectionConfidence: 0.2,
    minHandPresenceConfidence: 0.2,
  });
  objects = await mod.ObjectDetector.createFromOptions(vision, {
    baseOptions: { modelAssetPath: OBJECT, delegate: 'CPU' },
    runningMode: 'IMAGE',
    scoreThreshold: 0.2,
    maxResults: 12,
  });
}

function find(bitmap) {
  const W = bitmap.width;
  const H = bitmap.height;
  const h = hands.detect(bitmap);
  return {
    hands: (h.landmarks || []).map((L, i) => {
      const xs = L.map((p) => p.x);
      const ys = L.map((p) => p.y);
      return { score: h.handedness?.[i]?.[0]?.score || 0, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] };
    }),
    objects: (objects.detect(bitmap).detections || []).map((d) => {
      const b = d.boundingBox;
      return { label: d.categories[0].categoryName, score: d.categories[0].score, box: [b.originX / W, b.originY / H, (b.originX + b.width) / W, (b.originY + b.height) / H] };
    }),
  };
}

self.onmessage = async (ev) => {
  const m = ev.data;
  try {
    if (m.type === 'init') {
      await init();
      self.postMessage({ type: 'ready' });
      return;
    }
    const out = find(m.bitmap);
    m.bitmap.close?.();
    self.postMessage({ id: m.id, ...out });
  } catch (e) {
    self.postMessage(m.type === 'init' ? { type: 'failed', error: String(e) } : { id: m.id, error: String(e) });
  }
};
