// Comparing investments with the S&P 500: pure maths, no screen and no network (see tools/bench.test.mjs).
// Bars are { t: 'YYYY-MM-DD', c: total-return price } in date order.
import { maxDrawdown } from './perf.js';

export const PERIODS = ['1M', '3M', 'YTD', '1Y', '3Y', '5Y', '10Y'];
const DAY = 864e5;
const ms = (d) => Date.parse(`${d}T00:00:00Z`);

/** The value of `bars` on each of `dates`: the last close on or before it; null before the first one or after a 10-day gap. */
export function alignTo(dates, bars) {
  let i = -1;
  return dates.map((d) => {
    while (i + 1 < bars.length && bars[i + 1].t <= d) i++;
    return i < 0 || ms(d) - ms(bars[i].t) > 10 * DAY ? null : bars[i].c;
  });
}

/** Prices in another currency turned into US dollars with that day's exchange rate (fx bars: dollars per unit). */
export function toUsd(bars, fx) {
  const rate = alignTo(bars.map((b) => b.t), fx);
  return bars.flatMap((b, i) => (rate[i] == null ? [] : [{ t: b.t, c: b.c * rate[i] }]));
}

/** Where a period starts: the index of its opening close, or null when the dates don't reach back that far. */
export function startIndex(dates, period) {
  if (!dates.length) return null;
  const end = dates[dates.length - 1];
  let cut;
  if (period === 'YTD') cut = `${Number(end.slice(0, 4)) - 1}-12-31`;
  else {
    const n = Number(period.slice(0, -1));
    const d = new Date(ms(end));
    const day = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() - (period.endsWith('Y') ? 12 * n : n));
    d.setUTCDate(Math.min(day, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()));
    cut = d.toISOString().slice(0, 10);
  }
  let k = -1;
  while (k + 1 < dates.length && dates[k + 1] <= cut) k++;
  if (k >= 0) return k;
  return ms(dates[0]) - ms(cut) <= 7 * DAY ? 0 : null; // a download that starts a few days late still counts
}

export function periodReturn(values, dates, period) {
  const i = startIndex(dates, period);
  const a = i == null ? null : values[i];
  const b = values[values.length - 1];
  return a > 0 && b != null ? b / a - 1 : null;
}

// last value of each week, so that markets closing at different hours still line up
function weekly(dates, values) {
  const out = new Map();
  dates.forEach((d, i) => out.set(Math.floor((ms(d) / DAY + 3) / 7), values[i]));
  return [...out.values()];
}
const rets = (v) => v.slice(1).map((x, i) => x / v[i] - 1);
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;

/** Figures for one window in which both series have every value. */
export function stats(dates, values, bench) {
  const n = values.length;
  if (n < 2) return null;
  const total = values[n - 1] / values[0] - 1;
  const years = (ms(dates[n - 1]) - ms(dates[0])) / (365.25 * DAY);
  const out = { total, years, perYear: years >= 0.99 ? (1 + total) ** (1 / years) - 1 : null, worstFall: maxDrawdown(values), swing: null, beta: null, corr: null };
  const x = rets(weekly(dates, bench));
  const y = rets(weekly(dates, values));
  if (y.length >= 12) {
    const mx = mean(x);
    const my = mean(y);
    let xy = 0;
    let xx = 0;
    let yy = 0;
    x.forEach((v, i) => { xy += (v - mx) * (y[i] - my); xx += (v - mx) ** 2; yy += (y[i] - my) ** 2; });
    out.swing = Math.sqrt((yy / (y.length - 1)) * 52);
    if (xx > 0 && yy > 0) { out.beta = xy / xx; out.corr = xy / Math.sqrt(xx * yy); }
  }
  return out;
}

/** Return of every calendar year in the data; `part` marks a year that is not complete. */
export function calendarYears(dates, values) {
  const last = new Map();
  dates.forEach((d, i) => { if (values[i] != null) last.set(d.slice(0, 4), i); });
  const first = values.findIndex((v) => v != null);
  if (first < 0) return [];
  let prev = first;
  return [...last].map(([year, i]) => {
    const startsMidYear = prev === first && dates[first].slice(0, 4) === year && dates[first].slice(5) > '01-07';
    const row = { year, ret: i > prev ? values[i] / values[prev] - 1 : null, part: startsMidYear || (year === dates[dates.length - 1].slice(0, 4) && dates[dates.length - 1].slice(5) < '12-28') };
    prev = i;
    return row;
  }).filter((r) => r.ret != null);
}
