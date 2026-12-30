// The news model: node tools/newsai.test.mjs
import assert from 'node:assert/strict';
import { analyse, namesFor, moveSince, KINDS } from '../src/newsai.js';
import { MODEL } from '../src/newsmodel.js';
import { TUNING, FRESH } from './news-real.mjs';

let checks = 0;
const ok = (value, expected, what) => { assert.deepEqual(value, expected, what); checks++; console.log('ok  ', what); };

ok(MODEL.labels.every((l) => KINDS[l]), true, 'every kind the model can answer has an explanation');
ok(['Nvidia', 'NVDA'].every((n) => namesFor('NVDA', 'NVIDIA Corporation').includes(n)), true, 'NVIDIA is found as Nvidia and NVDA');
ok(analyse('Nestle hit by cyberattack', 'NESN', 'Nestlé S.A.').named, true, 'an accent does not hide a company');
ok(analyse('Stocks fall as all eyes turn to the Fed', 'ALL', 'The Allstate Corporation').named, false, 'a ticker only counts in capitals');
ok(analyse('Google faces new antitrust lawsuit', 'GOOGL', 'Alphabet Inc.').kind, 'legal_trouble', 'Alphabet is found as Google');
ok(analyse('Oil prices rise on supply concerns', 'AAPL', 'Apple Inc.').kind, null, 'no view on a headline that does not name the company');

const bars = [{ t: '2026-03-02', c: 100 }, { t: '2026-03-03', c: 110 }];
const at = (iso) => moveSince(bars, Date.parse(iso), 'America/New_York', 121);
ok(at('2026-03-03T10:00:00-05:00').from, '2026-03-02', 'news during the day counts from the close before');
ok(at('2026-03-03T17:00:00-05:00').from, '2026-03-03', 'news after the close counts from that close');
ok(at('2026-03-01T10:00:00-05:00'), null, 'no figure without an earlier close');

// Real headlines. These floors catch a change that makes the model worse.
for (const [name, set] of [['tuning', TUNING], ['fresh', FRESH]]) {
  let answered = 0, right = 0, opposite = 0;
  for (const [h, sym, co, want] of set) {
    const a = analyse(h, sym, co);
    if (!a.kind) continue;
    answered++;
    if (want.split('|').includes(a.kind)) right++;
    if (KINDS[a.kind].dir * KINDS[want.split('|')[0]].dir < 0) opposite++;
  }
  console.log(`     ${name}: ${set.length} real headlines, ${answered} answered, ${right} right`);
  ok(answered / set.length >= 0.8, true, `${name}: answers at least 80%`);
  ok(right / answered >= 0.95, true, `${name}: at least 95% of answers right`);
  ok(opposite, 0, `${name}: never the opposite direction`);
}
console.log(`\n${checks} checks passed`);
