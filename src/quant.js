// Pure maths for the Quant section (MC, VAR, GARCH, HURST, DIST, KELLY, FRONT, PAIRS, BOOT).
// No screen code here: everything takes arrays of numbers and returns numbers, so it can be tested.
//
// Honest framing used throughout: every figure is computed from past daily prices. A simulation does not
// predict anything; it shows what a stock with the same past behaviour could do. Fat tails, crashes and
// changes in regime that did not happen in the sample are NOT in it.

import { Rng } from './rng.js';

const fin = (v) => typeof v === 'number' && Number.isFinite(v);
export const TRADING_DAYS = 252;

// ---------------------------------------------------------------- basics

export const mean = (xs) => xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
export function variance(xs) {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  let s = 0;
  for (const x of xs) s += (x - m) ** 2;
  return s / (xs.length - 1);
}
export const sd = (xs) => Math.sqrt(variance(xs));

/** p in [0,1]; `sorted` ascending. Linear interpolation between neighbours. */
export function quantile(sorted, p) {
  const n = sorted.length;
  if (!n) return NaN;
  const pos = Math.min(n - 1, Math.max(0, p * (n - 1)));
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}
export const sortedCopy = (xs) => Float64Array.from(xs).sort();

export function logReturns(closes) {
  const out = [];
  for (let i = 1; i < closes.length; i++) if (closes[i] > 0 && closes[i - 1] > 0) out.push(Math.log(closes[i] / closes[i - 1]));
  return out;
}
export function simpleReturns(closes) {
  const out = [];
  for (let i = 1; i < closes.length; i++) if (closes[i] > 0 && closes[i - 1] > 0) out.push(closes[i] / closes[i - 1] - 1);
  return out;
}

// Normal distribution
export const normPdf = (x) => Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
export function normCdf(x) {
  // Abramowitz & Stegun 7.1.26 via erf; accurate to about 1.5e-7
  const s = x < 0 ? -1 : 1;
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
  return 0.5 * (1 + s * y);
}
/** Inverse normal CDF (Acklam's algorithm, relative error ~1e-9). */
export function normInv(p) {
  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  const a = [-3.969683028665376e+01, 2.209460984245205e+02, -2.759285104469687e+02, 1.383577518672690e+02, -3.066479806614716e+01, 2.506628277459239e+00];
  const b = [-5.447609879822406e+01, 1.615858368580409e+02, -1.556989798598866e+02, 6.680131188771972e+01, -1.328068155288572e+01];
  const c = [-7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e+00, -2.549732539343734e+00, 4.374664141464968e+00, 2.938163982698783e+00];
  const d = [7.784695709041462e-03, 3.224671290700398e-01, 2.445134137142996e+00, 3.754408661907416e+00];
  const lo = 0.02425;
  if (p < lo) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > 1 - lo) {
    const q = Math.sqrt(-2 * Math.log(1 - p));
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  const q = p - 0.5;
  const r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

/** Aligns several series [{key, bars:[{t,c}]}] on their common dates; returns {dates, closes: Map(key→[])}. */
export function alignCloses(series, maxDays = Infinity) {
  let dates = null;
  for (const s of series) {
    const set = new Set((s.bars || []).filter((b) => fin(b.c) && b.c > 0).map((b) => b.t));
    dates = dates ? dates.filter((t) => set.has(t)) : [...set];
  }
  dates = (dates || []).sort().slice(-maxDays);
  const closes = new Map();
  for (const s of series) {
    const px = new Map(s.bars.map((b) => [b.t, b.c]));
    closes.set(s.key, dates.map((t) => px.get(t)));
  }
  return { dates, closes };
}

// ---------------------------------------------------------------- MC: price simulation

/**
 * Simulates `n` price paths of `days` trading days from daily LOG returns `rets`.
 *   method 'bootstrap': each day draws one of the real past daily returns at random (keeps fat tails,
 *                       but forgets the order of days, so no volatility clustering);
 *   method 'normal'   : each day is a bell-curve draw with the past mean and volatility (geometric Brownian motion).
 *   drift  'history'  : keep the past average return (a stock that rose a lot is assumed to keep rising);
 *          'none'     : expected price change 0 (the log drift is set to −σ²/2).
 * Returns percentile curves at ~`points` checkpoints, a few sample paths, and the sorted end/worst-drop ratios.
 */
export function simulatePaths(rets, { days = 252, n = 2000, method = 'bootstrap', drift = 'history', seed = 1, points = 60, samples = 12 } = {}) {
  if (rets.length < 30) return null;
  const rng = new Rng(seed);
  points = Math.max(1, Math.min(points, days));
  const mu = mean(rets);
  const sig = sd(rets);
  const shift = drift === 'none' ? -0.5 * sig * sig - mu : 0; // added to every bootstrapped / drawn return
  const step = () => (method === 'normal' ? mu + sig * rng.normal() + shift : rets[Math.floor(rng.next() * rets.length)] + shift);
  const marks = [];
  for (let k = 0; k <= points; k++) marks.push(Math.round((k * days) / points));
  const markSet = new Map(marks.map((d, k) => [d, k]));
  const level = new Float64Array(n); // log level
  const peak = new Float64Array(n);
  const worst = new Float64Array(n); // most negative log(level - peak)
  const at = marks.map(() => null);
  at[0] = new Float64Array(n);
  const pathSamples = Array.from({ length: Math.min(samples, n) }, () => [0]);
  for (let d = 1; d <= days; d++) {
    for (let p = 0; p < n; p++) {
      level[p] += step();
      if (level[p] > peak[p]) peak[p] = level[p];
      const dd = level[p] - peak[p];
      if (dd < worst[p]) worst[p] = dd;
    }
    const k = markSet.get(d);
    if (k != null) {
      at[k] = Float64Array.from(level);
      pathSamples.forEach((s, i) => s.push(level[i]));
    }
  }
  const PCT = [0.05, 0.25, 0.5, 0.75, 0.95];
  const pct = PCT.map(() => []);
  for (const arr of at) {
    const s = Float64Array.from(arr).sort();
    PCT.forEach((q, i) => pct[i].push(Math.exp(quantile(s, q))));
  }
  const finals = Float64Array.from(level, (x) => Math.exp(x)).sort();
  const drops = Float64Array.from(worst, (x) => Math.exp(x) - 1).sort(); // −0.3 = fell 30% from a peak at some point
  return { days, n, marks, pct: { p5: pct[0], p25: pct[1], p50: pct[2], p75: pct[3], p95: pct[4] }, samples: pathSamples.map((s) => s.map(Math.exp)), finals, drops, mu, sigma: sig, method, drift };
}
/** Fraction of sorted `finals` strictly above x. */
export function shareAbove(sorted, x) {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (sorted[m] > x) hi = m;
    else lo = m + 1;
  }
  return (sorted.length - lo) / (sorted.length || 1);
}

// ---------------------------------------------------------------- VAR

/** One-sided loss figures as POSITIVE fractions. `rets` simple daily returns; level e.g. 0.95. */
export function historicalVar(rets, level, horizon = 1) {
  let series = rets;
  if (horizon > 1) {
    series = [];
    for (let i = 0; i + horizon <= rets.length; i++) {
      let g = 1;
      for (let k = 0; k < horizon; k++) g *= 1 + rets[i + k];
      series.push(g - 1);
    }
  }
  if (series.length < 20) return null;
  const s = sortedCopy(series);
  const q = quantile(s, 1 - level);
  const tail = Array.from(s).filter((x) => x <= q);
  return { var: -q, es: -mean(tail.length ? tail : [q]), n: series.length };
}
export function parametricVar(rets, level, horizon = 1) {
  const m = mean(rets) * horizon;
  const s = sd(rets) * Math.sqrt(horizon);
  const a = 1 - level;
  const z = normInv(a);
  return { var: -(m + z * s), es: -(m - s * normPdf(z) / a) };
}
export function monteCarloVar(rets, level, horizon = 1, { n = 20000, seed = 7 } = {}) {
  if (rets.length < 20) return null;
  const rng = new Rng(seed);
  const out = new Float64Array(n);
  for (let p = 0; p < n; p++) {
    let g = 1;
    for (let k = 0; k < horizon; k++) g *= 1 + rets[Math.floor(rng.next() * rets.length)];
    out[p] = g - 1;
  }
  out.sort();
  const q = quantile(out, 1 - level);
  const tail = Array.from(out).filter((x) => x <= q);
  return { var: -q, es: -mean(tail) };
}
/**
 * Back-test of 1-day historical VaR: for each day after the first `window`, was the day's loss larger than
 * the VaR computed from the previous `window` days? Kupiec's test compares the breach rate with 1 − level.
 */
export function varBacktest(rets, level, window = 250) {
  if (rets.length < window + 100) return null;
  let breaches = 0;
  let tests = 0;
  for (let t = window; t < rets.length; t++) {
    const s = sortedCopy(rets.slice(t - window, t));
    const v = -quantile(s, 1 - level);
    tests++;
    if (rets[t] < -v) breaches++;
  }
  const p = 1 - level;
  const x = breaches;
  const ll = (q) => (x ? x * Math.log(q) : 0) + (tests - x ? (tests - x) * Math.log(1 - q) : 0);
  const phat = x / tests;
  const lr = x === 0 ? -2 * (tests * Math.log(1 - p) - ll(1e-12)) : -2 * (ll(p) - ll(phat));
  const pValue = 2 * (1 - normCdf(Math.sqrt(Math.max(0, lr)))); // chi-square, 1 degree of freedom
  return { tests, breaches, expected: tests * p, rate: phat, pValue: Math.min(1, pValue) };
}

// ---------------------------------------------------------------- GARCH / EWMA volatility

/** RiskMetrics EWMA variance series (same length as rets). */
export function ewmaVariance(rets, lambda = 0.94) {
  const out = [];
  let v = variance(rets.slice(0, Math.min(30, rets.length))) || rets[0] ** 2;
  for (const r of rets) {
    out.push(v);
    v = lambda * v + (1 - lambda) * r * r;
  }
  return { cond: out, next: v };
}

/**
 * GARCH(1,1) with variance targeting: σ²ₜ = ω + α·εₜ₋₁² + β·σ²ₜ₋₁, ω = (1−α−β)·(sample variance).
 * Found by a grid search over (α, β) maximising the normal log-likelihood (then a finer grid around the best).
 * Slower than a proper optimiser but cannot fail to converge.
 */
export function garchFit(rets) {
  if (rets.length < 120) return null;
  const m = mean(rets);
  const e = rets.map((r) => r - m);
  const v0 = variance(e);
  const run = (a, b) => {
    const w = (1 - a - b) * v0;
    let v = v0;
    let ll = 0;
    for (let t = 0; t < e.length; t++) {
      ll += -0.5 * (Math.log(v) + (e[t] * e[t]) / v);
      v = w + a * e[t] * e[t] + b * v;
    }
    return ll;
  };
  let best = { a: 0.08, b: 0.9, ll: -Infinity };
  const scan = (a0, a1, b0, b1, st) => {
    for (let a = a0; a <= a1 + 1e-9; a += st) for (let b = b0; b <= b1 + 1e-9; b += st) {
      if (a < 0.005 || b < 0 || a + b >= 0.998) continue;
      const ll = run(a, b);
      if (ll > best.ll) best = { a, b, ll };
    }
  };
  scan(0.01, 0.3, 0.5, 0.985, 0.01);
  scan(Math.max(0.005, best.a - 0.01), best.a + 0.01, Math.max(0, best.b - 0.01), best.b + 0.01, 0.0025);
  const { a, b } = best;
  const w = (1 - a - b) * v0;
  const cond = [];
  let v = v0;
  for (let t = 0; t < e.length; t++) {
    cond.push(v);
    v = w + a * e[t] * e[t] + b * v;
  }
  const next = v;
  const persistence = a + b;
  const longRun = w / (1 - persistence);
  /** Expected average daily variance over the next h days. */
  const forecast = (h) => {
    let s = 0;
    for (let k = 0; k < h; k++) s += longRun + persistence ** k * (next - longRun);
    return s / h;
  };
  return { alpha: a, beta: b, omega: w, persistence, longRun, ll: best.ll, cond, next, forecast, halfLife: persistence < 1 && persistence > 0 ? Math.log(0.5) / Math.log(persistence) : null, mean: m };
}
/** Rolling standard deviation of `rets` over `w` days; null until w values exist. */
export function rollingSd(rets, w) {
  return rets.map((_, i) => (i + 1 < w ? null : sd(rets.slice(i + 1 - w, i + 1))));
}

// ---------------------------------------------------------------- trending vs mean-reverting

/** Lo–MacKinlay variance ratio VR(q) on log returns, with the heteroskedasticity-robust z statistic. */
export function varianceRatio(rets, q) {
  const n = rets.length;
  if (n < q * 8 || q < 2) return null;
  const mu = mean(rets);
  let s1 = 0;
  for (const r of rets) s1 += (r - mu) ** 2;
  const var1 = s1 / (n - 1);
  const m = q * (n - q + 1) * (1 - q / n);
  let sq = 0;
  for (let t = q - 1; t < n; t++) {
    let sum = 0;
    for (let k = 0; k < q; k++) sum += rets[t - k] - mu;
    sq += sum ** 2;
  }
  const varq = sq / m;
  const vr = varq / var1;
  const d2 = rets.map((r) => (r - mu) ** 2);
  const den = d2.reduce((a, b) => a + b, 0) ** 2;
  let theta = 0;
  for (let j = 1; j < q; j++) {
    let num = 0;
    for (let t = j; t < n; t++) num += d2[t] * d2[t - j];
    theta += (2 * (q - j) / q) ** 2 * ((n * num) / den);
  }
  const z = (vr - 1) / Math.sqrt(theta / n);
  return { q, vr, z, p: 2 * (1 - normCdf(Math.abs(z))) };
}
export function autocorrelations(rets, maxLag = 10) {
  const n = rets.length;
  const mu = mean(rets);
  const den = rets.reduce((a, r) => a + (r - mu) ** 2, 0);
  const out = [];
  for (let k = 1; k <= maxLag; k++) {
    let num = 0;
    for (let t = k; t < n; t++) num += (rets[t] - mu) * (rets[t - k] - mu);
    out.push(num / den);
  }
  return { acf: out, bound: 1.96 / Math.sqrt(n) };
}
/** Rescaled-range Hurst exponent of the return series. 0.5 = no memory, above = trending, below = mean-reverting. */
export function hurstRS(rets) {
  const sizes = [];
  for (let s = 8; s <= rets.length / 2; s *= 2) sizes.push(s);
  if (sizes.length < 3) return null;
  const xs = [];
  const ys = [];
  for (const s of sizes) {
    const blocks = Math.floor(rets.length / s);
    let acc = 0;
    let cnt = 0;
    for (let b = 0; b < blocks; b++) {
      const seg = rets.slice(b * s, (b + 1) * s);
      const m = mean(seg);
      let cum = 0;
      let hi = -Infinity;
      let lo = Infinity;
      for (const r of seg) {
        cum += r - m;
        hi = Math.max(hi, cum);
        lo = Math.min(lo, cum);
      }
      const sdv = sd(seg);
      if (sdv > 0) { acc += (hi - lo) / sdv; cnt++; }
    }
    if (cnt) { xs.push(Math.log(s)); ys.push(Math.log(acc / cnt)); }
  }
  const mx = mean(xs);
  const my = mean(ys);
  let num = 0;
  let den = 0;
  xs.forEach((x, i) => { num += (x - mx) * (ys[i] - my); den += (x - mx) ** 2; });
  return den ? num / den : null;
}
/** Hurst exponent of the real series next to what shuffled copies of the same days give (the method is biased high on short data). */
export function hurstWithBaseline(rets, { shuffles = 40, seed = 3 } = {}) {
  const h = hurstRS(rets);
  if (h == null) return null;
  const rng = new Rng(seed);
  const hs = [];
  for (let k = 0; k < shuffles; k++) {
    const a = rets.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rng.next() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    const x = hurstRS(a);
    if (x != null) hs.push(x);
  }
  const base = mean(hs);
  const spread = sd(hs);
  return { h, base, spread, z: spread > 0 ? (h - base) / spread : 0 };
}

// ---------------------------------------------------------------- DIST: shape of daily returns

export function moments(xs) {
  const n = xs.length;
  const m = mean(xs);
  const s = sd(xs);
  let m3 = 0;
  let m4 = 0;
  for (const x of xs) {
    const z = (x - m) / s;
    m3 += z ** 3;
    m4 += z ** 4;
  }
  const skew = m3 / n;
  const kurt = m4 / n - 3; // excess: 0 for a bell curve
  const jb = (n / 6) * (skew ** 2 + (kurt ** 2) / 4);
  return { n, mean: m, sd: s, skew, kurt, jb, jbP: Math.exp(-jb / 2) };
}
/** Histogram of values in standard-deviation units from -range to +range (outer bins hold the tails). */
export function histogram(xs, { bins = 41, range = 5 } = {}) {
  const m = mean(xs);
  const s = sd(xs);
  const w = (2 * range) / bins;
  const counts = new Array(bins).fill(0);
  for (const x of xs) {
    const z = (x - m) / s;
    const k = Math.min(bins - 1, Math.max(0, Math.floor((z + range) / w)));
    counts[k]++;
  }
  return counts.map((c, k) => ({ z: -range + (k + 0.5) * w, density: c / xs.length / w, normal: normPdf(-range + (k + 0.5) * w) }));
}
export function tailCounts(xs, ks = [2, 3, 4, 5]) {
  const m = mean(xs);
  const s = sd(xs);
  return ks.map((k) => ({ k, seen: xs.filter((x) => Math.abs(x - m) > k * s).length, expected: xs.length * 2 * (1 - normCdf(k)) }));
}

// ---------------------------------------------------------------- KELLY

/** Average log growth per day when a fraction f of the money is invested (the rest idle) each day. */
export function logGrowth(rets, f) {
  let s = 0;
  for (const r of rets) {
    const x = 1 + f * r;
    if (x <= 0) return -Infinity;
    s += Math.log(x);
  }
  return s / rets.length;
}
/** Fraction maximising historical log growth (searched on a grid, 0 to maxF). */
export function kellyFraction(rets, maxF = 4) {
  let best = { f: 0, g: 0 };
  for (let f = 0; f <= maxF + 1e-9; f += 0.01) {
    const g = logGrowth(rets, f);
    if (g > best.g) best = { f, g };
  }
  return best;
}
/** Bootstrap `n` paths of `days` days at each fraction using the SAME random draws (a fair comparison). */
export function kellySim(rets, fractions, { days = 252, n = 2000, seed = 11 } = {}) {
  if (rets.length < 30) return null;
  const rng = new Rng(seed);
  const draws = new Int32Array(n * days);
  for (let i = 0; i < draws.length; i++) draws[i] = Math.floor(rng.next() * rets.length);
  return fractions.map((f) => {
    const fin_ = new Float64Array(n);
    let ruin = 0;
    let deep = 0;
    for (let p = 0; p < n; p++) {
      let w = 1;
      let peak = 1;
      let worst = 0;
      for (let d = 0; d < days; d++) {
        w *= Math.max(0, 1 + f * rets[draws[p * days + d]]);
        if (w > peak) peak = w;
        const dd = w / peak - 1;
        if (dd < worst) worst = dd;
      }
      fin_[p] = w;
      if (worst <= -0.5) deep++;
      if (w < 0.1) ruin++;
    }
    fin_.sort();
    return { f, median: quantile(fin_, 0.5), p10: quantile(fin_, 0.1), p90: quantile(fin_, 0.9), lose: fin_.filter((x) => x < 1).length / n, halved: deep / n, ruin: ruin / n };
  });
}

// ---------------------------------------------------------------- FRONT: efficient frontier

/** series: [{key, rets}] equal length daily simple returns. Returns annualised means, covariance, correlations. */
export function covariance(series) {
  const k = series.length;
  const n = series[0].rets.length;
  const mu = series.map((s) => mean(s.rets) * TRADING_DAYS);
  const cov = Array.from({ length: k }, () => new Array(k).fill(0));
  const ms = series.map((s) => mean(s.rets));
  for (let i = 0; i < k; i++) for (let j = i; j < k; j++) {
    let c = 0;
    for (let t = 0; t < n; t++) c += (series[i].rets[t] - ms[i]) * (series[j].rets[t] - ms[j]);
    cov[i][j] = cov[j][i] = (c / (n - 1)) * TRADING_DAYS;
  }
  return { mu, cov };
}
const portStats = (w, mu, cov, rf) => {
  let r = 0;
  let v = 0;
  for (let i = 0; i < w.length; i++) {
    r += w[i] * mu[i];
    for (let j = 0; j < w.length; j++) v += w[i] * w[j] * cov[i][j];
  }
  const vol = Math.sqrt(Math.max(v, 0));
  return { ret: r, vol, sharpe: vol > 0 ? (r - rf) / vol : 0 };
};
/** Long-only (no shorting) portfolios. Random search, then pair-swap hill climbing for the two best-known points. */
export function frontier(series, { n = 6000, seed = 5, rf = 0 } = {}) {
  const k = series.length;
  if (k < 2 || series[0].rets.length < 60) return null;
  const { mu, cov } = covariance(series);
  const rng = new Rng(seed);
  const draw = () => {
    const conc = rng.next() < 0.5 ? 1 : 0.25; // 0.25 gives concentrated portfolios, 1 evenly spread ones
    const w = Array.from({ length: k }, () => Math.pow(-Math.log(1 - rng.next()), 1 / conc));
    const t = w.reduce((a, b) => a + b, 0);
    return w.map((x) => x / t);
  };
  const pts = [];
  for (let i = 0; i < n; i++) {
    const w = draw();
    pts.push({ w, ...portStats(w, mu, cov, rf) });
  }
  for (let i = 0; i < k; i++) {
    const w = new Array(k).fill(0);
    w[i] = 1;
    pts.push({ w, ...portStats(w, mu, cov, rf) });
  }
  const climb = (start, score) => {
    let cur = { w: start.w.slice(), ...portStats(start.w, mu, cov, rf) };
    let stepSize = 0.1;
    for (let it = 0; it < 4000 && stepSize > 1e-4; it++) {
      const i = Math.floor(rng.next() * k);
      let j = Math.floor(rng.next() * k);
      if (j === i) j = (j + 1) % k;
      const d = Math.min(stepSize, cur.w[i]);
      if (d <= 0) { stepSize *= 0.98; continue; }
      const w = cur.w.slice();
      w[i] -= d;
      w[j] += d;
      const next = { w, ...portStats(w, mu, cov, rf) };
      if (score(next) > score(cur)) cur = next;
      else stepSize *= 0.98;
    }
    return cur;
  };
  const bestBy = (score) => pts.reduce((a, b) => (score(b) > score(a) ? b : a));
  const minVar = climb(bestBy((p) => -p.vol), (p) => -p.vol);
  const maxSharpe = climb(bestBy((p) => p.sharpe), (p) => p.sharpe);
  const equal = { w: new Array(k).fill(1 / k), ...portStats(new Array(k).fill(1 / k), mu, cov, rf) };
  // efficient edge: best return found in each slice of volatility, keeping only points that improve on the left
  const vmin = minVar.vol;
  const vmax = Math.max(...pts.map((p) => p.vol));
  const slices = 40;
  let edge = [];
  for (let s = 0; s < slices; s++) {
    const lo = vmin + ((vmax - vmin) * s) / slices;
    const hi = vmin + ((vmax - vmin) * (s + 1)) / slices;
    const inS = pts.filter((p) => p.vol >= lo && p.vol <= hi);
    if (inS.length) edge.push(inS.reduce((a, b) => (b.ret > a.ret ? b : a)));
  }
  edge = [minVar, ...edge].sort((a, b) => a.vol - b.vol);
  let top = -Infinity;
  edge = edge.filter((p) => (p.ret > top ? ((top = p.ret), true) : false));
  return { mu, cov, pts: pts.slice(0, 1500), edge, minVar, maxSharpe, equal, vols: series.map((_, i) => Math.sqrt(cov[i][i])) };
}

// ---------------------------------------------------------------- PAIRS: cointegration

/** Ordinary least squares y = X·b with X given as rows. Returns coefficients, standard errors and residuals. */
export function ols(X, y) {
  const n = X.length;
  const p = X[0].length;
  const A = Array.from({ length: p }, () => new Array(p + 1).fill(0));
  for (let t = 0; t < n; t++) for (let i = 0; i < p; i++) {
    for (let j = 0; j < p; j++) A[i][j] += X[t][i] * X[t][j];
    A[i][p] += X[t][i] * y[t];
  }
  const inv = (M) => {
    const m = M.length;
    const a = M.map((r, i) => [...r.slice(0, m), ...Array.from({ length: m }, (_, j) => (i === j ? 1 : 0))]);
    for (let c = 0; c < m; c++) {
      let piv = c;
      for (let r = c + 1; r < m; r++) if (Math.abs(a[r][c]) > Math.abs(a[piv][c])) piv = r;
      [a[c], a[piv]] = [a[piv], a[c]];
      const d = a[c][c];
      if (!d) return null;
      for (let j = 0; j < 2 * m; j++) a[c][j] /= d;
      for (let r = 0; r < m; r++) if (r !== c) {
        const f = a[r][c];
        for (let j = 0; j < 2 * m; j++) a[r][j] -= f * a[c][j];
      }
    }
    return a.map((r) => r.slice(m));
  };
  const XtX = A.map((r) => r.slice(0, p));
  const Xi = inv(XtX);
  if (!Xi) return null;
  const b = Xi.map((r) => r.reduce((s, v, j) => s + v * A[j][p], 0));
  const resid = X.map((row, t) => y[t] - row.reduce((s, v, i) => s + v * b[i], 0));
  const s2 = resid.reduce((a, r) => a + r * r, 0) / Math.max(1, n - p);
  const se = Xi.map((r, i) => Math.sqrt(Math.max(0, r[i] * s2)));
  const ybar = mean(y);
  const sst = y.reduce((a, v) => a + (v - ybar) ** 2, 0);
  return { b, se, resid, r2: sst > 0 ? 1 - resid.reduce((a, r) => a + r * r, 0) / sst : 0 };
}
/** Engle–Granger: regress log y on log x, then test whether the leftover spread keeps returning to its mean. */
export function cointegration(closesX, closesY) {
  const n = Math.min(closesX.length, closesY.length);
  if (n < 120) return null;
  const lx = closesX.slice(-n).map(Math.log);
  const ly = closesY.slice(-n).map(Math.log);
  const reg = ols(lx.map((x) => [1, x]), ly);
  if (!reg) return null;
  const e = reg.resid;
  // Augmented Dickey–Fuller on the spread, one lagged difference, no constant: Δe = γ·e(−1) + φ·Δe(−1)
  const de = e.slice(1).map((v, i) => v - e[i]);
  const rows = [];
  const ys = [];
  for (let t = 1; t < de.length; t++) {
    rows.push([e[t], de[t - 1]]); // e[t] is e(−1) for Δe[t] = e[t+1]−e[t]
    ys.push(de[t]);
  }
  const adf = ols(rows, ys);
  if (!adf) return null;
  const gamma = adf.b[0];
  const t = gamma / adf.se[0];
  const phi = 1 + gamma;
  const mu = mean(e);
  const s = sd(e);
  const z = e.map((v) => (v - mu) / s);
  let crossings = 0;
  for (let i = 1; i < z.length; i++) if ((z[i] > 2 && z[i - 1] <= 2) || (z[i] < -2 && z[i - 1] >= -2)) crossings++;
  const rx = simpleReturns(closesX.slice(-n));
  const ry = simpleReturns(closesY.slice(-n));
  const mx = mean(rx);
  const my = mean(ry);
  let cxy = 0;
  for (let i = 0; i < rx.length; i++) cxy += (rx[i] - mx) * (ry[i] - my);
  return {
    n, alpha: reg.b[0], beta: reg.b[1], betaSe: reg.se[1], r2: reg.r2,
    spread: e, z, zNow: z[z.length - 1], tStat: t,
    // Engle–Granger critical values for two series with a constant (MacKinnon): −3.90 (1%), −3.34 (5%), −3.04 (10%)
    level: t < -3.9 ? '1%' : t < -3.34 ? '5%' : t < -3.04 ? '10%' : null,
    halfLife: phi > 0 && phi < 1 ? -Math.log(2) / Math.log(phi) : null,
    crossings, corr: (cxy / (rx.length - 1)) / (sd(rx) * sd(ry)),
  };
}

// ---------------------------------------------------------------- BOOT: was it luck?

/**
 * Tests a rule's timing. `pos[t]` ∈ {0,1} is whether the rule was invested during day t, `rets[t]` that day's
 * return. The same on/off pattern is slid to random start points (wrapping round), which keeps how often and how
 * long the rule was invested but destroys any link with the days it picked. The share of slides that earn at least
 * as much is the p-value: high means plain luck could easily have produced it.
 */
export function timingTest(pos, rets, { shifts = 1000, seed = 9 } = {}) {
  const n = Math.min(pos.length, rets.length);
  if (n < 120) return null;
  const rng = new Rng(seed);
  const total = (offset) => {
    let s = 0;
    for (let t = 0; t < n; t++) s += pos[(t + offset) % n] * rets[t];
    return s;
  };
  const actual = total(0);
  const nulls = new Float64Array(shifts);
  let atLeast = 0;
  const lo = Math.max(20, Math.floor(n * 0.05));
  for (let k = 0; k < shifts; k++) {
    const off = lo + Math.floor(rng.next() * (n - 2 * lo));
    nulls[k] = total(off);
    if (nulls[k] >= actual) atLeast++;
  }
  const exposure = pos.slice(0, n).reduce((a, b) => a + b, 0) / n;
  const sorted = Float64Array.from(nulls).sort();
  const hold = rets.slice(0, n).reduce((a, b) => a + b, 0);
  return { n, actual, hold, exposure, p: (atLeast + 1) / (shifts + 1), nulls: sorted, nullMean: mean(nulls), p5: quantile(sorted, 0.05), p95: quantile(sorted, 0.95) };
}
