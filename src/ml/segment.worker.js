/**
 * Runs the MediaPipe interactive segmenter off the page's main thread, so a slow
 * cutout never freezes the camera, the record button or the confidence bars.
 */
let seg = null;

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
}

function run(positives, negatives) {
  const strokes = [{ brushMode: 1, point: [{ x: 0.5, y: 0.5 }], isCompleted: true }];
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
    if (m.type === 'frame') {
      seg.setImage(m.bitmap);
      if (m.bitmap.close) m.bitmap.close();
    }
    const out = run(m.positives || [], m.negatives || []);
    self.postMessage({ id: m.id, ...out }, [out.raw.buffer]);
  } catch (e) {
    if (m.type === 'init') self.postMessage({ type: 'failed', error: String(e && e.stack ? e.stack : e) });
    else self.postMessage({ id: m.id, error: String(e) });
  }
};
