// Turns a headline into the words and word pairs the news model reads. Shared by the running
// model (newsai.js) and the trainer (tools/news-train.mjs), so both see text the same way.

export function stem(w) {
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  let s = w;
  if (s.length > 5 && s.endsWith('ing')) s = s.slice(0, -3);
  else if (s.length > 4 && s.endsWith('ed')) s = s.slice(0, -2);
  else if (s.length > 3 && s.endsWith('s') && !s.endsWith('ss')) s = s.slice(0, -1);
  if (s.length > 3 && s.endsWith('e')) s = s.slice(0, -1);
  if (s.length > 3 && /([^aeiouls])\1$/.test(s)) s = s.slice(0, -1);
  return s;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** `names`: the ways the company can be written; each becomes the placeholder "qself". */
export const plain = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, ''); // Nestlé = Nestle

export function words(headline, names = [], known = null) {
  let s = ` ${plain(headline)} `.replace(/[’‘]/g, "'");
  // "(NASDAQ: NVDA)" after a name repeats it
  s = s.replace(/\((?:[A-Za-z]+\s*:\s*)?[A-Z][A-Z0-9.]{0,6}\)/g, ' ');
  for (const n of names.map(plain).sort((a, b) => b.length - a.length)) {
    // a ticker must match in capitals ("ALL", "NOW" are words too); a name in any case
    s = s.replace(new RegExp(`(?<![A-Za-z0-9])\\$?${escapeRe(n)}(?:'s)?(?![A-Za-z0-9])`, /^[A-Z0-9.]{1,6}$/.test(n) ? 'g' : 'gi'), ' qself ');
  }
  s = s.replace(/'s\b/g, ' ');
  s = s.replace(/[$€£¥]\s?\d[\d,.]*\s?(billion|million|trillion|bn|mln|mn|[mbkt])?\b/gi, ' qusd ');
  s = s.replace(/\d[\d,.]*\s?(%|percent\b|pct\b)/gi, ' qpct ');
  s = s.replace(/\b\d[\d,.]*\b/g, ' qnum ');
  const out = [];
  for (const raw of s.match(/[A-Za-z][A-Za-z-]*|\?/g) || []) {
    const low = raw.toLowerCase();
    const parts = low.startsWith('q') && /^q(self|other|usd|pct|num)$/.test(low) ? [low] : low.split('-').filter(Boolean).map(stem);
    for (let w of parts) {
      // A word the model never learnt: a capitalised one is taken as another company or person.
      if (known && !/^q(self|other|usd|pct|num)$/.test(w) && w !== '?' && !known.has(w)) w = /^[A-Z]/.test(raw) ? 'qother' : 'unk';
      if (w === 'qother' && out[out.length - 1] === 'qother') continue;
      if (w === 'qself' && out[out.length - 1] === 'qself') continue;
      out.push(w);
    }
  }
  return out;
}

const BUY = new Set(['acquir', 'buy', 'bid', 'takeover', 'acquisition', 'purchas', 'merg', 'offer']);

export function features(w) {
  const f = new Set();
  const seq = ['^', ...w];
  for (let i = 1; i < seq.length; i++) {
    if (seq[i] !== 'unk') f.add(seq[i]);
    f.add(`${seq[i - 1]}_${seq[i]}`);
  }
  // who is buying whom: is our company written before or after the word for it?
  const at = w.findIndex((x) => BUY.has(x));
  const me = w.indexOf('qself');
  if (at >= 0 && me >= 0) f.add(me < at ? 'self-then-buy' : 'buy-then-self');
  return [...f];
}
