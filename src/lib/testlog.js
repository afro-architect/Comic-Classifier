/**
 * testlog.js - an opt-in record of what the camera saw for each result, kept on
 * this device, and saved as one readable web page when the person asks.
 */
import { idbGet, idbSet, idbDel, lsGet, lsSet } from './storage.js';

const KEY = 'testlog';
const MAX = 150;
let queue = Promise.resolve();

export const testLogOn = () => !!lsGet('cc.testlog', false);
export const setTestLog = (v) => lsSet('cc.testlog', !!v);

export function logResult(item) {
  queue = queue.then(async () => {
    const list = (await idbGet(KEY)) || [];
    await idbSet(KEY, [...list, item].slice(-MAX));
  }).catch(() => {});
  return queue;
}

export async function clearTestLog() {
  await queue;
  await idbDel(KEY);
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const WHY = {
  crowded: 'the frame was too busy to pick one thing',
  empty: 'nothing distinct was found',
  unmatched: 'it did not look enough like any recorded sample',
  shape: 'its outline was unlike the recorded samples',
};
const pct = (n) => `${Math.round(n * 100)}%`;

function row(e, i) {
  const box = e.box
    ? `<div class="box" style="left:${pct(e.box[0])};top:${pct(e.box[1])};width:${pct(e.box[2] - e.box[0])};height:${pct(e.box[3] - e.box[1])}"></div>`
    : '';
  const found = e.by ? `Cropped to the ${e.by}.` : 'No hand or object found, so the whole frame was read.';
  const why = e.reason ? `<p>Unsure because ${WHY[e.reason] || esc(e.reason)}.</p>` : '';
  return `<section><h2>${i + 1}. ${e.drawn ? 'Panel' : 'No panel drawn'}: ${esc(e.label)} (${pct(e.confidence)})</h2>
<p>${esc(new Date(e.t).toLocaleString())}. ${found}</p>${why}
<p>Scores: ${e.scores.map((s) => `${esc(s.label)} ${pct(s.score)}`).join(', ')}</p>
<div class="pics"><figure><div class="frame"><img src="${e.frame}" alt="camera frame">${box}</div><figcaption>Camera</figcaption></figure>
<figure><img src="${e.crop}" alt="what was read"><figcaption>What was read</figcaption></figure>
${e.panel ? `<figure><img src="${e.panel}" alt="comic panel"><figcaption>Panel</figcaption></figure>` : ''}</div></section>`;
}

/** Download the log as a single web page. Resolves to the number of results. */
export async function saveTestReport() {
  await queue;
  const list = (await idbGet(KEY)) || [];
  if (!list.length) return 0;
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Comic Classifier test log</title>
<style>body{font:16px/1.45 system-ui,sans-serif;margin:16px;color:#191713;background:#fbf8f1}section{border-top:2px solid #191713;padding:8px 0}h2{font-size:18px}.pics{display:flex;flex-wrap:wrap;gap:12px}figure{margin:0;width:240px;max-width:100%}img{width:100%;display:block}.frame{position:relative}.box{position:absolute;border:3px solid #d5432f;box-sizing:border-box}</style>
<h1>Comic Classifier test log</h1><p>${list.length} results. The red box shows the part of the frame that was read.</p>${list.map(row).join('')}`;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
  a.download = `comic-test-log-${new Date().toISOString().slice(0, 10)}.html`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  return list.length;
}
