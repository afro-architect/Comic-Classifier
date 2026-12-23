/**
 * engine.js — all machine learning, entirely client-side.
 *
 * MobileNet v2 (alpha 0.5) is used purely as a frozen feature extractor. The
 * default head is a KNN classifier (instant "training"); advanced mode fits a
 * small dense head on the same embeddings.
 *
 * Every embedding is [MobileNet features | silhouette descriptor | valid flag].
 * Only the features go to the classifier heads; the descriptor rides along so
 * unknown.js can tell when a live object's outline is unlike the training
 * samples. Embeddings are plain Float32Arrays in React state — tensors only
 * exist for the length of an inference call, which keeps tf's memory flat.
 */

import * as tf from '@tensorflow/tfjs';
import * as mobilenetModule from '@tensorflow-models/mobilenet';
import * as knnClassifier from '@tensorflow-models/knn-classifier';
import { observe, markScene, sceneState, currentShape, SHAPE_DIMS } from './forms.js';
import { buildBank, nearestSim, shapeDistance, unknownEnabled } from './unknown.js';

export const INPUT_SIZE = 224;
export const EMBEDDING_SIZE = 1280; // mobilenet v2 alpha=0.5 penultimate layer

/** Pseudo-class id: the frame is empty, crowded, or unlike any trained class. */
export const UNKNOWN_ID = '__unknown__';

let backbone = null;
let backbonePromise = null;
let bank = null;
let featDim = EMBEDDING_SIZE; // corrected to the real length on the first embed

/**
 * Decide whether the current frame is something the classifier should refuse
 * to name. When it is, the confidences are replaced so the pseudo-class wins,
 * which makes the app draw an "unsure" panel instead of a confident guess.
 */
function flagUnknown(emb, confidences) {
  if (!confidences || !unknownEnabled()) {
    markScene({ unknown: false, reason: null });
    return confidences;
  }
  const scene = sceneState();
  let reason = null;
  // when a hand or object was found and cropped to, the whole-frame checks
  // (busy room, nothing distinct, outline) no longer describe what was read
  const found = !!emb.subject;
  if (!found && scene.crowded) reason = 'crowded';
  else if (!found && !scene.object) reason = 'empty';
  else if (bank) {
    const sim = nearestSim(bank, emb.subarray(0, featDim));
    if (bank.floor !== null && sim !== null && sim < bank.floor) reason = 'unmatched';
    else if (!found && bank.shape) {
      let topId = null;
      for (const id of Object.keys(confidences)) if (topId === null || confidences[id] > confidences[topId]) topId = id;
      const d = topId === null ? null : shapeDistance(bank, emb, featDim, topId);
      if (d !== null && d > bank.shape.ceil) reason = 'shape';
    }
  }
  markScene({ unknown: !!reason, reason });
  if (!reason) return confidences;
  const out = {};
  for (const id of Object.keys(confidences)) out[id] = confidences[id] * 0.03;
  out[UNKNOWN_ID] = 0.97;
  return out;
}

export async function loadBackbone(onProgress) {
  if (backbone) return backbone;
  if (!backbonePromise) {
    backbonePromise = (async () => {
      await tf.ready();
      onProgress?.('warming up the drawing board');
      const m = await mobilenetModule.load({ version: 2, alpha: 0.5 });
      onProgress?.('sharpening the pens');
      // warm-up pass so the first real prediction is not janky
      const warm = tf.zeros([1, INPUT_SIZE, INPUT_SIZE, 3]);
      const t = m.infer(warm, true);
      t.dispose();
      warm.dispose();
      backbone = m;
      return m;
    })();
  }
  return backbonePromise;
}

export function isReady() {
  return !!backbone;
}

/**
 * Embed anything drawable (canvas / video / image) into a Float32Array:
 * [MobileNet features | silhouette descriptor (SHAPE_DIMS) ].
 */
export function embed(source, crop = null, subject = null) {
  if (!backbone) throw new Error('backbone not loaded');
  // the capture canvas doubles as the frame for live form extraction
  const isCanvas = !!source && source.nodeName === 'CANVAS';
  // the drawing studies the same crop the classifier reads, not the room around it
  if (isCanvas) observe(crop || source);
  const feat = tf.tidy(() => {
    const t = backbone.infer(crop || source, true);
    const data = t.dataSync();
    return Float32Array.from(data);
  });
  featDim = feat.length;
  const out = new Float32Array(feat.length + SHAPE_DIMS);
  out.set(feat);
  if (isCanvas) out.set(currentShape(), feat.length);
  out.subject = subject; // 'hand' | 'object' | null
  return out;
}

/* ------------------------------------------------------------------ */
/* KNN head                                                            */
/* ------------------------------------------------------------------ */

let knn = null;
let knnSamples = []; // { id, v (unit-length features) } for the similarity-weighted vote

export function getKnn() {
  if (!knn) knn = knnClassifier.create();
  return knn;
}

/** Rebuild the KNN dataset from the class list (id -> Float32Array[]). */
function unitVec(a) {
  let n = 0;
  for (let i = 0; i < a.length; i++) n += a[i] * a[i];
  n = Math.sqrt(n) || 1;
  const o = new Float32Array(a.length);
  for (let i = 0; i < a.length; i++) o[i] = a[i] / n;
  return o;
}

/** Vote of the closest samples, each counting more the more alike it is (so one near match outweighs several far ones). */
function weightedVotes(emb, k = 5, sharp = 12) {
  if (!knnSamples.length) return null;
  const q = unitVec(emb.subarray(0, featDim));
  const sims = knnSamples.map((s) => {
    let d = 0;
    for (let i = 0; i < q.length; i++) d += q[i] * s.v[i];
    return { id: s.id, d };
  });
  sims.sort((a, b) => b.d - a.d);
  const top = sims.slice(0, k);
  const best = top[0].d;
  const conf = {};
  let tot = 0;
  for (const t of top) {
    const w = Math.exp((t.d - best) * sharp);
    conf[t.id] = (conf[t.id] || 0) + w;
    tot += w;
  }
  for (const id of Object.keys(conf)) conf[id] /= tot;
  return conf;
}

export function syncKnn(classes) {
  bank = buildBank(classes, featDim);
  const k = getKnn();
  const prev = k.getClassifierDataset();
  Object.values(prev).forEach((t) => t.dispose());
  k.clearAllClasses();
  const dataset = {};
  knnSamples = [];
  for (const c of classes) {
    if (!c.samples.length) continue;
    for (const s of c.samples) knnSamples.push({ id: c.id, v: unitVec(s.emb.subarray(0, featDim)) });
    const flat = new Float32Array(c.samples.length * featDim);
    c.samples.forEach((s, i) => flat.set(s.emb.subarray(0, featDim), i * featDim));
    dataset[c.id] = tf.tensor2d(flat, [c.samples.length, featDim]);
  }
  if (Object.keys(dataset).length) k.setClassifierDataset(dataset);
  return Object.keys(dataset).length;
}

export async function knnPredict(emb, k = 3) {
  const kn = getKnn();
  if (kn.getNumClasses() === 0) return null;
  const t = tf.tensor(emb.subarray(0, featDim), [featDim]);
  try {
    const res = await kn.predictClass(t, k);
    if (res) {
      const wv = weightedVotes(emb);
      if (wv) {
        const all = {};
        for (const id of Object.keys(res.confidences)) all[id] = wv[id] || 0;
        res.confidences = all;
        res.label = Object.keys(all).reduce((a, b) => (all[b] > all[a] ? b : a));
      }
      res.confidences = flagUnknown(emb, res.confidences);
    }
    return res; // { label, classIndex, confidences }
  } finally {
    t.dispose();
  }
}

/* ------------------------------------------------------------------ */
/* Dense head (advanced mode)                                          */
/* ------------------------------------------------------------------ */

let denseModel = null;
let denseClassIds = [];

export function disposeDense() {
  if (denseModel) {
    denseModel.dispose();
    denseModel = null;
    denseClassIds = [];
  }
}

export async function trainDense(classes, { epochs = 20, batchSize = 16, learningRate = 0.001, onEpochEnd } = {}) {
  disposeDense();
  const usable = classes.filter((c) => c.samples.length > 0);
  denseClassIds = usable.map((c) => c.id);
  const dim = featDim;
  const n = usable.reduce((a, c) => a + c.samples.length, 0);
  const xs = new Float32Array(n * dim);
  const ys = new Float32Array(n * usable.length);
  let row = 0;
  usable.forEach((c, ci) => {
    for (const s of c.samples) {
      xs.set(s.emb.subarray(0, dim), row * dim);
      ys[row * usable.length + ci] = 1;
      row++;
    }
  });
  const xTensor = tf.tensor2d(xs, [n, dim]);
  const yTensor = tf.tensor2d(ys, [n, usable.length]);

  const model = tf.sequential();
  model.add(tf.layers.dense({ inputShape: [dim], units: 100, activation: 'relu', kernelInitializer: 'varianceScaling', useBias: true }));
  model.add(tf.layers.dropout({ rate: 0.1 }));
  model.add(tf.layers.dense({ units: usable.length, activation: 'softmax', kernelInitializer: 'varianceScaling', useBias: false }));
  model.compile({ optimizer: tf.train.adam(learningRate), loss: 'categoricalCrossentropy', metrics: ['accuracy'] });

  const history = [];
  await model.fit(xTensor, yTensor, {
    epochs,
    batchSize: Math.min(batchSize, n),
    shuffle: true,
    validationSplit: n >= 12 ? 0.15 : 0,
    callbacks: {
      onEpochEnd: async (epoch, logs) => {
        const point = { epoch: epoch + 1, loss: logs.loss, acc: logs.acc ?? logs.accuracy ?? 0, valLoss: logs.val_loss, valAcc: logs.val_acc ?? logs.val_accuracy };
        history.push(point);
        onEpochEnd?.(point, history);
        await tf.nextFrame();
      },
    },
  });
  xTensor.dispose();
  yTensor.dispose();
  denseModel = model;
  return history;
}

export function densePredict(emb) {
  if (!denseModel) return null;
  const res = tf.tidy(() => {
    const t = tf.tensor2d(emb.subarray(0, featDim), [1, featDim]);
    const out = denseModel.predict(t);
    const scores = out.dataSync();
    const confidences = {};
    denseClassIds.forEach((id, i) => {
      confidences[id] = scores[i];
    });
    let best = denseClassIds[0];
    denseClassIds.forEach((id) => {
      if (confidences[id] > confidences[best]) best = id;
    });
    return { label: best, confidences };
  });
  return { ...res, confidences: flagUnknown(emb, res.confidences) };
}

export function hasDense() {
  return !!denseModel;
}

export function memoryInfo() {
  return tf.memory();
}
