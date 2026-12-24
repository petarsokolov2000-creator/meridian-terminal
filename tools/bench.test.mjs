// The maths behind BENCH: node tools/bench.test.mjs
import assert from 'node:assert/strict';
import { alignTo, toUsd, startIndex, periodReturn, stats, calendarYears } from '../src/bench.js';

let checks = 0;
const ok = (value, expected, what) => { assert.deepEqual(value, expected, what); checks++; console.log('ok  ', what); };
const near = (a, b, what) => { assert.ok(Math.abs(a - b) < 1e-6, `${what}: ${a} is not ${b}`); checks++; console.log('ok  ', what); };

// every weekday from 2023-01-02 to 2025-12-31
const dates = [];
for (let t = Date.UTC(2023, 0, 2); t <= Date.UTC(2025, 11, 31); t += 864e5) if (new Date(t).getUTCDay() % 6) dates.push(new Date(t).toISOString().slice(0, 10));
const grow = (r) => dates.map((_, i) => 100 * (1 + r) ** i);
const bench = grow(0.0004);
const twice = bench.map((v, i) => (i ? 0 : 100));
for (let i = 1; i < bench.length; i++) twice[i] = twice[i - 1] * (1 + (i % 7 === 0 ? -0.02 : 0.004));
const market = bench.map(() => 100);
const lever = bench.map(() => 100);
for (let i = 1; i < dates.length; i++) {
  const r = Math.sin(i / 3) / 100;
  market[i] = market[i - 1] * (1 + r);
  lever[i] = lever[i - 1] * (1 + 2 * r);
}

ok(alignTo(['2024-01-02', '2024-01-03', '2024-01-30'], [{ t: '2024-01-03', c: 5 }]), [null, 5, null], 'no price before the first bar or after a long gap');
ok(toUsd([{ t: '2024-01-02', c: 100 }, { t: '2024-01-03', c: 100 }], [{ t: '2024-01-02', c: 1.1 }, { t: '2024-01-03', c: 1.2 }]).map((b) => Math.round(b.c)), [110, 120], "each day's exchange rate is used");
ok(dates[startIndex(dates, '1Y')], '2024-12-31', 'one year back');
ok(dates[startIndex(dates, 'YTD')], '2024-12-31', 'year to date starts at the last close of the old year');
ok(startIndex(['2024-02-28', '2024-02-29', '2024-03-28', '2024-03-31'], '1M'), 1, 'one month before 31 March is the end of February');
ok(startIndex(dates, '3Y'), 0, 'a download starting two days late still counts');
ok(startIndex(dates, '5Y'), null, 'no five-year figure from three years of data');
near(periodReturn(grow(0.001), dates, '1Y'), (1.001 ** (dates.length - 1 - startIndex(dates, '1Y'))) - 1, 'period return');

const s = stats(dates, lever, market);
ok([s.beta > 1.9 && s.beta < 2.1, s.corr > 0.99, s.swing > 0], [true, true, true], 'twice the daily moves gives a beta near 2');
near(stats(dates, market, market).beta, 1, 'the market has a beta of 1');
ok(stats(['2023-01-02', '2025-01-01'], [100, 121], [100, 121]).perYear.toFixed(3), '0.100', '21% over two years is 10% a year');
ok(stats(['2024-01-02', '2024-02-02'], [100, 101], [100, 101]).perYear, null, 'no yearly figure for less than a year');
near(stats(['2024-01-02', '2024-06-03', '2024-07-01'], [100, 50, 80], [1, 1, 1]).worstFall, -0.5, 'worst fall');

const y = calendarYears(dates, grow(0.001));
ok(y.map((r) => [r.year, r.part]), [['2023', false], ['2024', false], ['2025', false]], 'complete calendar years');
ok(calendarYears(dates, dates.map((d) => (d < '2024-06-03' ? null : 100))).map((r) => [r.year, r.part]), [['2024', true], ['2025', false]], 'a year something started in is marked as part');
console.log(`${checks} checks`);
