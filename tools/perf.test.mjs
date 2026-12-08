import { navSeries, maxDrawdown } from '../src/perf.js';
let n = 0;
const ok = (c, m) => { n++; if (!c) { console.error('FAIL', m); process.exitCode = 1; } else console.log('ok  ', m); };
const near = (a, b, e = 1e-6) => Math.abs(a - b) < e;
const dates = ['2026-01-01', '2026-01-02', '2026-01-03', '2026-01-04'];
const bars = { AAA: dates.map((t, i) => ({ t, c: 100 + 10 * i })), EUR: [] };
const fx1 = () => 1;
// no trades: 10 shares held all along, cash 1000
let nav = navSeries({ cash: 1000, positions: { AAA: { q: 10 } }, trades: [] }, bars, fx1, () => 130, dates);
ok(near(nav[0], 2000) && near(nav[3], 2300), 'held shares follow the price');
// bought 5 more on day 3 at 120 (cash was 1600 before): now 15 shares, cash 1000
const book = { cash: 1000, positions: { AAA: { q: 15 } }, trades: [{ d: '2026-01-03', side: 'BUY', sym: 'AAA', qty: 5, p: 120 }] };
nav = navSeries(book, bars, fx1, () => 130, dates);
ok(near(nav[0], 1600 + 1000) && near(nav[1], 1600 + 1100), 'before the trade: 10 shares and 1,600 more cash... value 2,600 / 2,700');
ok(near(nav[2], 1000 + 15 * 120) && near(nav[3], 1000 + 15 * 130), 'after the trade: 15 shares');
// sold short: q negative
const sh = { cash: 3000, positions: { AAA: { q: -10 } }, trades: [{ d: '2026-01-02', side: 'SHORT', sym: 'AAA', qty: 10, p: 110 }] };
nav = navSeries(sh, bars, fx1, () => 130, dates);
ok(near(nav[0], 1900) && near(nav[1], 3000 - 1100) && near(nav[3], 3000 - 1300), 'short position loses when price rises');
// symbol with no bars falls back to the last price; fx applies
nav = navSeries({ cash: 0, positions: { EUR: { q: 10 } }, trades: [] }, bars, () => 2, () => 50, dates);
ok(near(nav[0], 1000), 'no bars: last price and exchange rate used');
// a trade before the first date is applied at the start
nav = navSeries({ cash: 1000, positions: { AAA: { q: 10 } }, trades: [{ d: '2025-12-01', side: 'BUY', sym: 'AAA', qty: 10, p: 90 }] }, bars, fx1, () => 130, dates);
ok(near(nav[0], 1000 + 10 * 100), 'older trades are in effect from the first date');
ok(near(maxDrawdown([100, 120, 90, 110]), -0.25) && maxDrawdown([1, 2, 3]) === 0, 'max drawdown');
console.log(n, 'checks');
