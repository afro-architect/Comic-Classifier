/**
 * labels.js — map a user-chosen class name to a library motif.
 *
 * Used as the fallback when the perception layer finds no clean subject, and
 * for the caption nouns. Improves on the plain matcher in motifs.js: strips a
 * leading negation, ignores filler words, stems lightly, and only allows
 * prefix matches for words of four or more letters (so "not" no longer
 * matches "nothing" or "notebook").
 */

import { MOTIFS } from './motifs.js';

const NEG_RE = /^(not|no|non|isn'?t|un)\s+/;
const STOP = new Set(['not', 'no', 'non', 'isnt', 'un', 'is', 'a', 'an', 'the', 'and', 'or', 'my', 'your', 'its', 'up', 'down', 'on', 'off', 'to', 'of', 'in', 'with']);

const EXTRA_KEYS = {
  face: ['smiling', 'smiley', 'grin', 'grinning', 'happy', 'frown', 'frowning', 'sad', 'neutral', 'serious', 'surprised', 'surprise', 'wink', 'laugh', 'laughing', 'upset', 'angry'],
  hand: ['waving', 'pointing', 'point'],
};

const stem = (w) => w.replace(/(ing|ers|er|ies|ed|es|s)$/, (m) => (m === 'ies' ? 'y' : ''));

function editDistance(a, b) {
  const m = a.length;
  const n = b.length;
  if (!m || !n) return Math.max(m, n);
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
}

export function matchLabel(label) {
  const lower = String(label || '').toLowerCase().trim();
  if (!lower) return 'mystery';
  const core = lower.replace(NEG_RE, '');
  const tokens = core.split(/[^a-z0-9]+/).filter(Boolean).filter((w) => !STOP.has(w));
  const stemmed = tokens.map(stem);
  let best = null;
  let bestScore = 0;
  for (const [key, motif] of Object.entries(MOTIFS)) {
    for (const k of [...motif.keys, ...(EXTRA_KEYS[key] || [])]) {
      const sk = stem(k);
      let score = 0;
      if (core === k) score = 100;
      else if (tokens.includes(k)) score = 90;
      else if (stemmed.includes(sk)) score = 85;
      else if (core.includes(k) && k.length >= 4) score = 70 + k.length;
      else {
        for (let i = 0; i < tokens.length; i++) {
          const w = tokens[i];
          const sw = stemmed[i];
          if (w.length < 3) continue;
          const sim = 1 - editDistance(sw, sk) / Math.max(sw.length, sk.length);
          if (sim > 0.72) score = Math.max(score, 40 + sim * 30);
          if (Math.min(w.length, k.length) >= 4 && (k.startsWith(w) || w.startsWith(k))) {
            score = Math.max(score, 45 + Math.min(w.length, k.length) * 2);
          }
        }
      }
      if (score > bestScore) {
        bestScore = score;
        best = key;
      }
    }
  }
  return bestScore >= 45 ? best : 'mystery';
}
