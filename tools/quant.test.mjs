// Checks the Quant maths against answers known in advance. Run: node tools/quant.test.mjs
import assert from 'node:assert/strict';
import { Rng } from '../src/rng.js';
import * as Q from '../src/quant.js';

let n = 0;
const ok = (name, cond, extra = '') => { n++; if (!cond) { console.error(`FAIL ${name} ${extra}`); process.exitCode = 1; } else console.log(`ok   ${name} ${extra}`); };
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const rng = new Rng(42);
const normal = (len, mu = 0, s = 0.01) => Array.from({ length: len }, () => mu + s * rng.normal());

// normal distribution
ok('normInv(0.975)', near(Q.normInv(0.975), 1.959964, 1e-5));
ok('normCdf(1.96)', near(Q.normCdf(1.96), 0.975002, 2e-6));
ok('normCdf/normInv round trip', near(Q.normCdf(Q.normInv(0.01)), 0.01, 1e-6));
ok('quantile median', Q.quantile([1, 2, 3, 4], 0.5) === 2.5);

// parametric VaR of N(0, 1%) at 95% = 1.645%
const pv = Q.parametricVar(normal(5000, 0, 0.01), 0.95);
ok('parametric VaR ≈ 1.645%', near(pv.var, 0.01645, 0.0008), pv.var.toFixed(4));
ok('parametric ES > VaR', pv.es > pv.var);
const hv = Q.historicalVar(normal(20000, 0, 0.01), 0.99);
ok('historical VaR99 ≈ 2.33%', near(hv.var, 0.0233, 0.0015), hv.var.toFixed(4));
const mc = Q.monteCarloVar(normal(2000, 0, 0.01), 0.95, 10, { n: 20000 });
ok('10-day MC VaR ≈ 1.645·√10 %', near(mc.var, 0.01645 * Math.sqrt(10), 0.004), mc.var.toFixed(4));
const bt = Q.varBacktest(normal(2500, 0, 0.01), 0.95);
ok('VaR backtest breach rate ≈ 5%', near(bt.rate, 0.05, 0.015) && bt.pValue > 0.01, `${bt.breaches}/${bt.tests} p=${bt.pValue.toFixed(2)}`);

// simulation
const hist = normal(500, 0.0005, 0.012);
const sim = Q.simulatePaths(hist, { days: 252, n: 4000, method: 'normal', drift: 'history', seed: 3 });
const mu = Q.mean(hist);
const sg = Q.sd(hist);
ok('MC median ≈ exp(μT)', near(Math.log(sim.pct.p50.at(-1)), mu * 252, 0.03), Math.log(sim.pct.p50.at(-1)).toFixed(3));
ok('MC 5–95% spread ≈ ±1.645σ√T', near(Math.log(sim.pct.p95.at(-1)) - Math.log(sim.pct.p5.at(-1)), 2 * 1.645 * sg * Math.sqrt(252), 0.06));
const flat = Q.simulatePaths(hist, { days: 252, n: 4000, method: 'normal', drift: 'none', seed: 4 });
ok('no-drift mean of final price ≈ 1', near(Q.mean(Array.from(flat.finals)), 1, 0.03), Q.mean(Array.from(flat.finals)).toFixed(3));
const boot = Q.simulatePaths(hist, { days: 126, n: 1000, method: 'bootstrap', seed: 5 });
ok('bootstrap runs, 61 checkpoints', boot.marks.length === 61 && boot.pct.p50.length === 61);
ok('short horizon works', Q.simulatePaths(hist, { days: 21, n: 200 }).marks.length === 22);
ok('same seed, same result', Q.simulatePaths(hist, { days: 50, n: 300, seed: 9 }).finals[150] === Q.simulatePaths(hist, { days: 50, n: 300, seed: 9 }).finals[150]);
ok('shareAbove', Q.shareAbove(Float64Array.from([1, 2, 3, 4]), 2.5) === 0.5);

// GARCH recovers its own parameters
{
  const a = 0.1; const b = 0.85; const w = 0.00002; let v = w / (1 - a - b); const r = [];
  for (let t = 0; t < 6000; t++) { const x = Math.sqrt(v) * rng.normal(); r.push(x); v = w + a * x * x + b * v; }
  const f = Q.garchFit(r);
  ok('GARCH α≈0.10', near(f.alpha, a, 0.04), f.alpha.toFixed(3));
  ok('GARCH β≈0.85', near(f.beta, b, 0.05), f.beta.toFixed(3));
  ok('GARCH persistence ≈ 0.95', near(f.persistence, 0.95, 0.03));
  ok('GARCH forecast converges to long-run', near(f.forecast(100000), f.longRun, f.longRun * 0.01));
  ok('GARCH beats flat vol on likelihood', f.ll > r.reduce((s, x) => s - 0.5 * (Math.log(Q.variance(r)) + x * x / Q.variance(r)), 0));
  const e = Q.ewmaVariance(r);
  ok('EWMA same length', e.cond.length === r.length);
}

// variance ratio / Hurst / autocorrelation
{
  const iid = normal(2000);
  const vr = Q.varianceRatio(iid, 5);
  ok('iid: VR(5) ≈ 1', near(vr.vr, 1, 0.15) && Math.abs(vr.z) < 3, `${vr.vr.toFixed(2)} z=${vr.z.toFixed(2)}`);
  const rev = []; let prev = 0;
  for (let t = 0; t < 2000; t++) { prev = -0.3 * prev + 0.01 * rng.normal(); rev.push(prev); }
  const vr2 = Q.varianceRatio(rev, 5);
  ok('mean-reverting: VR(5) < 1, significant', vr2.vr < 0.85 && vr2.z < -3, `${vr2.vr.toFixed(2)} z=${vr2.z.toFixed(1)}`);
  const trend = []; prev = 0;
  for (let t = 0; t < 2000; t++) { prev = 0.3 * prev + 0.01 * rng.normal(); trend.push(prev); }
  ok('trending: VR(5) > 1', Q.varianceRatio(trend, 5).vr > 1.3);
  ok('acf lag-1 of AR(−0.3) ≈ −0.3', near(Q.autocorrelations(rev, 3).acf[0], -0.3, 0.06));
  const h = Q.hurstWithBaseline(iid, { shuffles: 20 });
  ok('Hurst of noise within 3σ of its own baseline', Math.abs(h.z) < 3, `H=${h.h.toFixed(2)} base=${h.base.toFixed(2)}`);
  const ht = Q.hurstWithBaseline(trend, { shuffles: 20 });
  ok('Hurst of trending series above baseline', ht.h > ht.base + 0.03, `H=${ht.h.toFixed(2)} base=${ht.base.toFixed(2)}`);
}

// distribution shape
{
  const m = Q.moments(normal(20000));
  ok('normal: skew≈0, excess kurtosis≈0, JB not rejected', near(m.skew, 0, 0.08) && near(m.kurt, 0, 0.15) && m.jbP > 0.001, `skew=${m.skew.toFixed(2)} kurt=${m.kurt.toFixed(2)} p=${m.jbP.toFixed(3)}`);
  const fat = Array.from({ length: 5000 }, () => { const z = rng.normal(); return rng.next() < 0.03 ? z * 5 * 0.01 : z * 0.01; });
  const mf = Q.moments(fat);
  ok('fat tails: kurtosis ≫ 0, JB rejects', mf.kurt > 2 && mf.jbP < 1e-6, `kurt=${mf.kurt.toFixed(1)}`);
  const tc = Q.tailCounts(fat);
  ok('fat tails: far more 4σ days than a bell curve', tc[2].seen > 10 * tc[2].expected);
  const hg = Q.histogram(normal(20000));
  ok('histogram integrates to ~1', near(hg.reduce((s, b) => s + b.density * (10 / 41), 0), 1, 1e-9));
}

// Kelly: +10% with prob .6, −10% with prob .4 → f* = 2
{
  const r = [...Array(600).fill(0.1), ...Array(400).fill(-0.1)];
  const k = Q.kellyFraction(r);
  ok('Kelly fraction of a 60/40 even-money bet at 10% stakes = 2', near(k.f, 2, 0.02), k.f.toFixed(2));
  const s = Q.kellySim(r, [0, 1, 2, 4], { days: 100, n: 500 });
  ok('Kelly sim: f=0 stays at 1', s[0].median === 1 && s[0].lose === 0);
  ok('Kelly sim: 2× Kelly (f=4) is worse than f=2 in median', s[3].median < s[2].median);
  ok('Kelly sim: more f, deeper drawdowns', s[3].halved >= s[1].halved);
}

// regression
{
  const x = normal(500, 0, 1);
  const y = x.map((v) => 2 + 3 * v + 0.1 * rng.normal());
  const o = Q.ols(x.map((v) => [1, v]), y);
  ok('OLS recovers intercept and slope', near(o.b[0], 2, 0.02) && near(o.b[1], 3, 0.02) && o.r2 > 0.99);
}

// cointegration
{
  const walk = (len) => { let p = 0; return Array.from({ length: len }, () => (p += 0.01 * rng.normal())); };
  const x = walk(750);
  let e = 0;
  const y = x.map((v) => { e = 0.9 * e + 0.01 * rng.normal(); return 0.5 + 1.5 * v + e; });
  const c = Q.cointegration(x.map((v) => 100 * Math.exp(v)), y.map((v) => 50 * Math.exp(v)));
  ok('cointegrated pair: hedge ratio ≈ 1.5', near(c.beta, 1.5, 0.1), c.beta.toFixed(2));
  ok('cointegrated pair: ADF rejects at 5%', c.tStat < -3.34, `t=${c.tStat.toFixed(2)}`);
  ok('cointegrated pair: half-life ≈ 6.6 days (φ=0.9)', c.halfLife > 4 && c.halfLife < 12, String(c.halfLife?.toFixed(1)));
  let rejects = 0;
  for (let k = 0; k < 40; k++) {
    const a = walk(750); const b = walk(750);
    const t = Q.cointegration(a.map((v) => 100 * Math.exp(v)), b.map((v) => 100 * Math.exp(v)));
    if (t.tStat < -3.34) rejects++;
  }
  ok('two unrelated random walks: false positives rare (≤ 15% of 40; theory 5%)', rejects <= 6, `${rejects}/40`);
}

// frontier
{
  const a = normal(1000, 0.0004, 0.01); const b = normal(1000, 0.0004, 0.02);
  const f = Q.frontier([{ key: 'A', rets: a }, { key: 'B', rets: b }], { n: 3000 });
  const va = Q.variance(a); const vb = Q.variance(b);
  const wA = vb / (va + vb);
  ok('min-variance weight of A ≈ σB²/(σA²+σB²) (≈0.8)', near(f.minVar.w[0], wA, 0.08), `${f.minVar.w[0].toFixed(2)} vs ${wA.toFixed(2)}`);
  ok('weights sum to 1', near(f.maxSharpe.w.reduce((s, v) => s + v, 0), 1, 1e-9) && f.maxSharpe.w.every((v) => v >= -1e-12));
  ok('max-Sharpe at least as good as equal weight', f.maxSharpe.sharpe >= f.equal.sharpe - 1e-9);
  ok('min-vol at most the equal-weight vol', f.minVar.vol <= f.equal.vol + 1e-9);
}

// timing test
{
  const r = normal(1500, 0, 0.01);
  const cheat = r.map((v) => (v > 0 ? 1 : 0));
  const t1 = Q.timingTest(cheat, r, { shifts: 500 });
  ok('rule that knows the future: p < 0.01', t1.p < 0.01, `p=${t1.p.toFixed(3)}`);
  const pr = new Rng(77);
  const coin = r.map(() => (pr.next() < 0.5 ? 1 : 0));
  const t2 = Q.timingTest(coin, r, { shifts: 500 });
  ok('random on/off rule: p not tiny', t2.p > 0.02, `p=${t2.p.toFixed(2)}`);
}
console.log(`\n${n} checks`);
