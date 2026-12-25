// Live mode's first download: a short refusal by Yahoo must not lock real data out. node tools/history.test.mjs
import assert from 'node:assert/strict';
import { createBackend } from '../server/backend.mjs';

let checks = 0;
const ok = (value, expected, what) => { assert.deepEqual(value, expected, what); checks++; console.log('ok  ', what); };
const universe = Array.from({ length: 60 }, (_, i) => `S${i}`);
let refuse = true;
let asked = 0;
const fetchImpl = async (url) => {
  if (!String(url).includes('/v8/finance/chart/')) return new Response('', { status: 404 });
  asked++;
  if (refuse) return new Response('Too Many Requests', { status: 429 });
  const ts = Array.from({ length: 40 }, (_, i) => 1750000000 + i * 86400);
  const c = ts.map(() => 100);
  return new Response(JSON.stringify({ chart: { result: [{ meta: { symbol: 'S' }, timestamp: ts, indicators: { quote: [{ open: c, high: c, low: c, close: c, volume: c }] } }] } }));
};
const backend = createBackend({ fetchImpl, universe, keyStore: { get: () => null, set() {} }, historyStore: { read: async () => null, write: async () => {} }, currentVersion: async () => '1', log: () => {} });
const history = () => backend.get('/api/history', new URLSearchParams());

await assert.rejects(history(), /only 0 of 60 symbols.*429.*MODE LIVE/);
ok(asked < universe.length, true, 'a throttled Yahoo is not asked for every symbol');
let before = asked;
refuse = false;
const real = Date.now;
Date.now = () => real() + 3 * 60e3; // a few minutes later
const data = await history();
ok(Object.keys(data).length, 60, 'the next try loads everything');
before = asked;
await history();
ok(asked, before, 'what loaded is not downloaded again');
console.log(`${checks} checks`);
