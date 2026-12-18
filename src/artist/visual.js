/**
 * visual.js — when a panel is first inked, look at the frame once and
 * remember what was seen. Later rebuilds (filmstrip thumbnails, PNG/PDF
 * exports, page reloads) find the same descriptor by the panel's seed key, so
 * the same subject is redrawn every time. Only the compact descriptor is kept,
 * never pixels.
 */

import { getLastFrame } from '../ml/engine.js';
import { perceiveCanvas } from './perceive.js';

const LS_KEY = 'cc.visuals';
const FRESH_MS = 1500;
const MAX_KEPT = 60;

const mem = new Map();
let loaded = false;

function load() {
  if (loaded) return;
  loaded = true;
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (raw) for (const [k, rec] of JSON.parse(raw)) mem.set(k, rec);
  } catch (e) {
    /* storage unavailable: descriptors live for this session only */
  }
}

function save() {
  try {
    while (mem.size > MAX_KEPT) mem.delete(mem.keys().next().value);
    localStorage.setItem(LS_KEY, JSON.stringify([...mem.entries()]));
  } catch (e) {
    /* ignore quota errors */
  }
}

/**
 * @param {string} key  the panel seed key
 * @param {number} [t]  entry timestamp; present only on the first build of a panel
 */
export function visualFor(key, t) {
  load();
  const hit = mem.get(key);
  if (hit && (!t || hit.t === t)) return hit.v;
  const fresh = !!t && Date.now() - t < FRESH_MS;
  if (!fresh) return hit ? hit.v : null;
  const frame = getLastFrame();
  if (!frame) return hit ? hit.v : null;
  let v = null;
  try {
    v = perceiveCanvas(frame);
  } catch (e) {
    v = null;
  }
  mem.delete(key);
  mem.set(key, { t, v });
  save();
  return v;
}
