// Trains the news model and writes src/newsmodel.js:  node tools/news-train.mjs
// It is a small linear classifier (multinomial logistic regression on words and word pairs).
import { writeFileSync } from 'node:fs';
import { DATA } from './news-train-data.mjs';
import { words, features } from '../src/newswords.js';

let seed = 7;
const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);

// One random sentence from a pattern: innermost brackets first, so brackets can nest.
function expand(p) {
  let s = p;
  const re = /\(([^()]*)\)/;
  while (re.test(s)) s = s.replace(re, (_, inner) => { const c = inner.split('|'); return c[Math.floor(rnd() * c.length)]; });
  return s.replace(/\bN\b/g, () => String(2 + Math.floor(rnd() * 90))).replace(/\s+/g, ' ').trim();
}

const PER_CLASS = 320;
const LABELS = Object.keys(DATA);
const rows = [];
LABELS.forEach((label, y) => {
  const seen = new Set();
  for (let n = 0; n < PER_CLASS * 6 && seen.size < PER_CLASS; n++) seen.add(expand(DATA[label][n % DATA[label].length]));
  for (const s of seen) rows.push({ y, text: s });
});

// SELF and OTHER become the same placeholders the running model uses.
const toWords = (t) => words(t.replace(/\bSELF\b/g, ' qself ').replace(/\bOTHER\b/g, ' qother '), []);
const vocab = new Map();
for (const r of rows) for (const w of toWords(r.text)) vocab.set(w, (vocab.get(w) || 0) + 1);

const index = new Map();
const data = rows.map((r) => {
  // now and then drop a word, so the model doesn't lean on one exact wording
  const w = toWords(r.text).map((x) => (rnd() < 0.06 ? 'unk' : x));
  const f = features(w).map((k) => { if (!index.has(k)) index.set(k, index.size); return index.get(k); });
  return { y: r.y, f };
});

const K = LABELS.length;
const W = Array.from({ length: index.size }, () => new Float64Array(K));
const B = new Float64Array(K);
const order = data.map((_, i) => i);
for (let epoch = 0; epoch < 25; epoch++) {
  for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
  const lr = 0.25 / (1 + epoch * 0.15);
  for (const i of order) {
    const { y, f } = data[i];
    const x = 1 / Math.sqrt(f.length || 1);
    const z = Array.from(B);
    for (const j of f) for (let k = 0; k < K; k++) z[k] += W[j][k] * x;
    const max = Math.max(...z);
    const e = z.map((v) => Math.exp(v - max));
    const sum = e.reduce((a, v) => a + v, 0);
    for (let k = 0; k < K; k++) {
      const g = e[k] / sum - (k === y ? 1 : 0);
      B[k] -= lr * g * 0.1;
      for (const j of f) W[j][k] -= lr * (g * x + 0.0004 * W[j][k]);
    }
  }
}

const weights = {};
for (const [key, j] of index) {
  const list = [];
  for (let k = 0; k < K; k++) if (Math.abs(W[j][k]) >= 0.15) list.push(k, Math.round(W[j][k] * 100) / 100);
  if (list.length) weights[key] = list;
}
const model = { labels: LABELS, bias: Array.from(B, (v) => Math.round(v * 100) / 100), vocab: [...vocab.keys()].sort(), weights };
writeFileSync(new URL('../src/newsmodel.js', import.meta.url), `// Made by tools/news-train.mjs from ${rows.length} example headlines. Do not edit by hand.\nexport const MODEL = ${JSON.stringify(model)};\n`);
console.log(`trained on ${rows.length} examples, ${LABELS.length} kinds, ${Object.keys(weights).length} features`);
