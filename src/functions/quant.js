// The Quant section: separate research functions, each one question about a stock (or a few) answered with
// simulation or statistics on its past prices. The maths lives in src/quant.js (tested in tools/quant.test.mjs).
//
//   MC     Monte Carlo price paths        VAR    value at risk, three ways + a back-test
//   GARCH  volatility forecast            HURST  trending or mean-reverting? (variance ratio, Hurst)
//   DIST   fat tails vs the bell curve    KELLY  how much to invest (Kelly criterion, simulated)
//   FRONT  efficient frontier (basket)    PAIRS  pairs trading / cointegration
//   BOOT   was this rule's result luck?   (uses the rules of BT)
//
// None of this predicts prices. Each screen says what its figures can and cannot tell you.

import { register } from '../registry.js';
import { num, esc, el, store, save, secLink } from '../fmt.js';
import { XYChart } from '../chart.js';
import * as Q from '../quant.js';
import { STRATEGIES } from './backtest.js';

const pc = (v, dp = 1) => (v == null || !Number.isFinite(v) ? '—' : `${num(v * 100, dp)}%`);
const pcs = (v, dp = 1) => (v == null || !Number.isFinite(v) ? '—' : `${v > 0 ? '+' : ''}${num(v * 100, dp)}%`);
const usd = (v) => (v == null || !Number.isFinite(v) ? '—' : `$${num(Math.abs(v), 0)}`);
const cell = (k, v, cls = '', tip = '') => `<div${tip ? ` title="${esc(tip)}"` : ''}><span class="dim">${k}</span><b class="${cls}">${v}</b></div>`;
const th = (cols) => `<thead><tr>${cols.map((c, i) => `<th class="${i ? 'r' : 'l'}">${c}</th>`).join('')}</tr></thead>`;
const dateAt = (dates, idx) => dates[Math.max(0, Math.min(dates.length - 1, Math.round(idx)))] || '';
const FAINT = 'rgba(150,150,150,0.35)';

const RANGES = { '1Y': null, '2Y': '2y', '5Y': '5y' };
/** Daily bars for a range (live: longer history loads in the background and `loading` is true until it arrives). */
function barsOf(E, sym, range) {
  const year = E.daily(sym);
  if (!RANGES[range] || !E.longHistory) return { bars: year, loading: false };
  const long = E.longHistory(sym, RANGES[range]);
  return long ? { bars: [...long, year[year.length - 1]], loading: false } : { bars: year, loading: true };
}

/**
 * One Quant function. `def.compute(input)` returns { cells, chart, note, table } or { error }.
 *   sec:  true → a single security (input.inst, input.bars …); false → tickers typed after the command (input.items).
 *   seg:  button groups [{id, label, def, opts: [[value, label]]}]; nums: number boxes [{id, label, def, min, max, step}]
 *         (or a function of the current state); random: shows "Run again" (a new random draw).
 */
function make(def) {
  register({
    code: def.code, aliases: def.aliases, name: def.name, cat: 'Quant', sec: !!def.sec, help: def.help,
    run(ctx) {
      const E = ctx.engine;
      const saved = store(`q:${def.code}`, {});
      const st = { seed: 1, ...saved };
      const longOk = !!E.longHistory;
      if (def.useRange) st.range = longOk && RANGES[st.range] !== undefined && st.range ? st.range : longOk ? def.range || '5Y' : '1Y';
      if (!longOk) st.range = '1Y';
      const numsOf = () => (typeof def.nums === 'function' ? def.nums(st) : def.nums || []);
      const fix = () => {
        for (const g of def.seg || []) if (!g.opts.some(([v]) => v === st[g.id])) st[g.id] = g.def;
        for (const n of numsOf()) {
          const v = Number(st[n.id] ?? n.def);
          st[n.id] = Number.isFinite(v) ? Math.min(n.max, Math.max(n.min, v)) : n.def;
        }
      };
      fix();
      // typed options: "AAPL MC 6M", "AAPL VAR 99", "FRONT 5Y AAPL MSFT KO"
      const tickers = [];
      for (const a of ctx.args) {
        const u = String(a).toUpperCase();
        const hit = (o) => o[0] === a || o[1].toUpperCase() === u || (o[2] || []).includes(u);
        const g = (def.seg || []).find((x) => x.opts.some(hit));
        if (g) st[g.id] = g.opts.find(hit)[0];
        else if (def.useRange && u in RANGES && (u === '1Y' || longOk)) st.range = u;
        else if (!def.sec) tickers.push(a);
      }
      fix();
      const persist = () => save(`q:${def.code}`, { ...st, range: def.useRange ? st.range : undefined });

      const bar = el('div', 'toolbar');
      const form = el('div', 'bt-form');
      const head = el('div', 'port-head');
      const host = el('div', 'chart-host bt-chart');
      const note = el('p', 'note');
      const table = el('div', 'tbl-wrap bt-trades');
      ctx.el.append(bar, form, head, host, note, table);
      ctx.el.classList.add('quant', 'bt');
      const chart = new XYChart(host);
      const btn = (k, label, on, tip = '') => `<button class="tb ${on ? 'on' : ''}" data-k="${k}"${tip ? ` title="${esc(tip)}"` : ''}>${label}</button>`;

      const drawBar = () => {
        const parts = [];
        for (const g of def.seg || []) parts.push(`<span class="dim small">${esc(g.label)}</span> ${g.opts.map(([v, l]) => btn(`seg:${g.id}:${v}`, esc(l), st[g.id] === v)).join('')}`);
        if (def.useRange) parts.push(`<span class="dim small">Past data</span> ${Object.keys(RANGES).filter((r) => r === '1Y' || longOk).map((r) => btn(`range:${r}`, r, st.range === r)).join('')}`);
        if (def.random) parts.push(btn('again', 'Run again', false, `A new random draw (this one used seed ${st.seed}). The same seed always gives the same result.`));
        bar.innerHTML = parts.join('<span class="sep"></span>');
        const ns = numsOf();
        form.hidden = !ns.length;
        form.innerHTML = ns.map((n) => `<label>${esc(n.label)} <input type="number" inputmode="decimal" data-n="${n.id}" min="${n.min}" max="${n.max}" step="${n.step || 1}" value="${st[n.id]}"></label>`).join('');
      };

      let lastKey = '';
      const gather = () => {
        if (def.sec) {
          const inst = ctx.sec;
          const { bars, loading } = barsOf(E, inst.sym, st.range || '1Y');
          return { inst, bars, loading, key: `${inst.sym}:${bars.length}:${loading}` };
        }
        const items = [];
        const missing = [];
        let loading = false;
        for (const t of [...new Set(tickers.map((x) => String(x).toUpperCase()))]) {
          const inst = E.get(t);
          if (!inst) { missing.push(t); continue; }
          const r = barsOf(E, inst.sym, st.range || '1Y');
          loading ||= r.loading;
          items.push({ inst, bars: r.bars });
        }
        return { items, missing, loading, key: `${items.map((i) => `${i.inst.sym}:${i.bars.length}`).join(',')}:${loading}` };
      };
      const empty = (msg) => {
        head.innerHTML = '';
        table.innerHTML = '';
        chart.setData({ series: [] });
        note.innerHTML = msg;
      };
      const run = (force = true) => {
        const g = gather();
        const key = `${g.key}|${JSON.stringify(st)}`;
        if (!force && key === lastKey) return;
        lastKey = key;
        let r;
        try {
          if (def.sec) {
            const closes = g.bars.map((b) => b.c).filter((c) => c > 0);
            const lr = Q.logReturns(closes);
            if (lr.length < def.min) return empty(g.loading ? 'Loading price history…' : `Needs at least ${def.min} days of prices; ${esc(g.inst.sym)} has ${lr.length}. ${longOk ? 'Pick a longer range under “Past data”.' : ''}`);
            r = def.compute({ E, st, inst: g.inst, bars: g.bars.filter((b) => b.c > 0), closes, lr, sr: Q.simpleReturns(closes), loading: g.loading });
          } else {
            r = def.compute({ E, st, items: g.items, missing: g.missing, loading: g.loading, tickers });
          }
        } catch (err) {
          console.error(err);
          return empty(`${esc(def.code)} could not run: ${esc(err.message)}`);
        }
        if (r.error) return empty(r.error);
        head.innerHTML = (r.cells || []).map((c) => cell(...c)).join('');
        if (r.chart) chart.setData(r.chart);
        else chart.setData({ series: [] });
        host.style.display = r.chart ? '' : 'none';
        note.innerHTML = r.note || '';
        table.innerHTML = r.table || '';
      };
      bar.addEventListener('click', (e) => {
        const b = e.target.closest('[data-k]');
        if (!b) return;
        const [kind, a, ...rest] = b.dataset.k.split(':');
        if (kind === 'seg') st[a] = rest.join(':');
        if (kind === 'range') st.range = a;
        if (kind === 'again') st.seed = (st.seed % 1e6) + 1;
        fix();
        persist();
        drawBar();
        run();
      });
      form.addEventListener('change', (e) => {
        const id = e.target.dataset.n;
        if (!id) return;
        st[id] = Number(e.target.value);
        fix();
        e.target.value = st[id];
        persist();
        run();
      });
      drawBar();
      run();
      return { update: () => run(false), every: 4, destroy: () => chart.destroy() };
    },
  });
}

const yearsFmt = (v) => (v < 1 ? `${Math.round(v * 12)}M` : `${num(v, 1)}Y`);

// ================================================================ MC
make({
  code: 'MC', aliases: ['MONTE', 'SIMP'], name: 'Monte Carlo price simulation', sec: true, useRange: true, random: true, min: 120,
  help: '<ticker> MC [3M|6M|1Y|2Y] — 2,000 simulated futures for the price, built from the stock\'s own past days',
  seg: [
    { id: 'horizon', label: 'Look ahead', def: '252', opts: [['63', '3M'], ['126', '6M'], ['252', '1Y'], ['504', '2Y']] },
    { id: 'method', label: 'Days drawn', def: 'bootstrap', opts: [['bootstrap', 'From the past'], ['normal', 'Bell curve']] },
    { id: 'drift', label: 'Average trend', def: 'history', opts: [['history', 'As in the past'], ['none', 'None']] },
  ],
  nums: [{ id: 'target', label: 'Move to test (%)', def: 20, min: 1, max: 90, step: 1 }],
  compute({ st, inst, lr }) {
    const days = Number(st.horizon);
    const sim = Q.simulatePaths(lr, { days, n: 2000, method: st.method, drift: st.drift, seed: st.seed });
    const last = inst.last;
    const P = (a) => a.map((v, i) => ({ x: sim.marks[i] / 252, y: v * last }));
    const f = (x) => num(x, inst.dp);
    const T = st.target / 100;
    const end = (k) => sim.pct[k][sim.pct[k].length - 1];
    const up = Q.shareAbove(sim.finals, 1 + T);
    const down = 1 - Q.shareAbove(sim.finals, 1 - T);
    const dd = Q.quantile(sim.drops, 0.5);
    const dip20 = sim.drops.filter((x) => x <= -0.2).length / sim.n;
    const annual = Math.exp(sim.mu * 252) - 1;
    return {
      cells: [
        ['Price now', f(last)],
        ['Middle outcome', `${f(end('p50') * last)} <span class="dim small">${pcs(end('p50') - 1)}</span>`, '', 'Half of the simulated futures end above this, half below'],
        ['9 in 10 end between', `${f(end('p5') * last)} – ${f(end('p95') * last)}`, '', 'The 5th and 95th percentile of the simulated end prices'],
        ['Chance it ends higher', pc(Q.shareAbove(sim.finals, 1), 0)],
        [`Chance of +${st.target}% or more`, pc(up, 0), 'up'],
        [`Chance of −${st.target}% or worse`, pc(down, 0), 'down'],
        ['Typical worst dip on the way', pcs(dd, 0), 'down', 'In half of the futures the price fell at least this far below an earlier high at some point'],
        ['Chance of a 20% dip on the way', pc(dip20, 0), 'down'],
      ],
      chart: {
        series: [
          ...sim.samples.slice(0, 12).map((s) => ({ line: true, dots: false, width: 1, color: FAINT, points: P(s) })),
          { name: '95%', line: true, dots: false, width: 1.3, dash: [4, 3], points: P(sim.pct.p95) },
          { name: '75%', line: true, dots: false, width: 1.3, points: P(sim.pct.p75) },
          { name: 'Middle', line: true, dots: false, width: 2.4, points: P(sim.pct.p50) },
          { name: '25%', line: true, dots: false, width: 1.3, points: P(sim.pct.p25) },
          { name: '5%', line: true, dots: false, width: 1.3, dash: [4, 3], points: P(sim.pct.p5) },
        ],
        xFmt: yearsFmt, yFmt: (v) => num(v, inst.dp > 2 ? 2 : inst.dp), xLabel: 'Years from today', yLabel: `${inst.sym} price`,
      },
      note: `<b>What this is.</b> ${num(sim.n, 0)} made-up futures for ${esc(inst.sym)}, each ${days} trading days long. ${st.method === 'bootstrap' ? `Every day is one of the ${lr.length} real daily moves from the past, picked at random (so crashes and jumps that really happened can happen again, but never in a pattern).` : 'Every day is a random draw from a bell curve with the stock\'s past average and volatility (this understates big moves).'} ${st.drift === 'history' ? `The past average trend (${pcs(annual, 0)} a year) is assumed to continue: if the stock had a strong run, this alone lifts every line. Switch to "None" to see only the spread of outcomes.` : 'The average trend is set to zero: the middle line stays near today\'s price and only the spread remains.'} The grey lines are 12 individual futures; the coloured ones mark where 5, 25, 50, 75 and 95 of every 100 futures stood on each date. <b>This is not a forecast.</b> It cannot know about earnings, news or a change in how the stock behaves.`,
      table: `<table class="tbl">${th(['Out of 100 futures', 'Price after the period', 'Change'])}<tbody>${[['p5', 'At best the bottom 5 ended at'], ['p25', 'Bottom quarter ended below'], ['p50', 'Half ended below'], ['p75', 'Top quarter ended above'], ['p95', 'Top 5 ended above']].map(([k, l]) => `<tr><td class="l">${l}</td><td class="r">${f(end(k) * last)}</td><td class="r ${end(k) >= 1 ? 'up' : 'down'}">${pcs(end(k) - 1)}</td></tr>`).join('')}</tbody></table>`,
    };
  },
});

// ================================================================ VAR
make({
  code: 'VAR', aliases: ['VALATRISK', 'VAR95'], name: 'Value at risk (3 methods + back-test)', sec: true, useRange: true, range: '5Y', min: 120,
  help: '<ticker> VAR [95|99] [1D|1W|2W|1M] — how much a position can lose on a bad day, estimated 3 ways and checked against history',
  seg: [
    { id: 'level', label: 'Bad = worst', def: '0.95', opts: [['0.95', '1 in 20', ['95']], ['0.99', '1 in 100', ['99']]] },
    { id: 'horizon', label: 'Period', def: '1', opts: [['1', '1 day', ['1D']], ['5', '1 week', ['1W']], ['10', '2 weeks', ['2W']], ['21', '1 month', ['1M']]] },
  ],
  nums: [{ id: 'amount', label: 'Position size ($)', def: 10000, min: 1, max: 1e9, step: 1000 }],
  compute({ st, inst, sr }) {
    const level = Number(st.level);
    const h = Number(st.horizon);
    const rows = [
      ['What really happened', Q.historicalVar(sr, level, h), 'The loss that was exceeded on 1 in 20 (or 1 in 100) of the actual past periods'],
      ['Bell-curve formula', Q.parametricVar(sr, level, h), 'Assumes daily moves follow a bell curve: tidy, but underestimates rare crashes'],
      ['Simulation', Q.monteCarloVar(sr, level, h), '20,000 random periods built from the real past days'],
    ];
    const bt = Q.varBacktest(sr, level);
    const spread = (a) => (a == null ? '—' : pc(a, 2));
    const worst = Math.min(...sr);
    const best = Math.max(...sr);
    const want = Math.round((1 - level) * 100);
    let verdict = 'The back-test needs about 350 days: pick 2Y or 5Y under “Past data”.';
    if (bt) {
      const rate = bt.rate;
      verdict = bt.pValue < 0.05
        ? `<b>The back-test says this method was ${rate > 1 - level ? 'too optimistic' : 'too cautious'}</b> for ${esc(inst.sym)}: a loss bigger than its 1-day estimate came on ${num(rate * 100, 1)}% of days, not ${want}% (${bt.breaches} times, ${num(bt.expected, 0)} expected, p = ${num(bt.pValue, 3)}).`
        : `The back-test is fine: a loss bigger than the 1-day estimate came on ${num(rate * 100, 1)}% of days (${bt.breaches} of ${bt.tests}; ${num(bt.expected, 0)} expected, p = ${num(bt.pValue, 2)}).`;
    }
    return {
      cells: [
        ['Days of prices', num(sr.length, 0)],
        ['Worst day', pcs(worst, 1), 'down'],
        ['Best day', pcs(best, 1), 'up'],
        ['Daily volatility', pc(Q.sd(sr), 2)],
        ['Back-test (1 day)', bt ? `${bt.breaches} breaches <span class="dim small">${num(bt.expected, 0)} expected</span>` : 'needs 2Y+', bt && bt.pValue < 0.05 ? 'down' : ''],
      ],
      note: `<b>How to read it.</b> "Value at risk" is the loss that is only exceeded on ${want} of every 100 ${h === 1 ? 'days' : `${h}-day periods`}. "Average loss in those bad ${h === 1 ? 'days' : 'periods'}" (expected shortfall) is how bad it was on average once that line was crossed: the number to look at if you care about disasters. It does not say how bad the very worst can be. ${verdict}`,
      table: `<table class="tbl">${th(['Method', `Bad ${h === 1 ? 'day' : 'period'}: loss of at least`, `on ${usd(st.amount)}`, 'Average loss in those', `on ${usd(st.amount)}`])}<tbody>${rows.map(([name, r, tip]) => `<tr title="${esc(tip)}"><td class="l">${name}</td><td class="r down">${r ? `−${spread(r.var)}` : '—'}</td><td class="r down">${r ? `−${usd(r.var * st.amount)}` : '—'}</td><td class="r down">${r ? `−${spread(r.es)}` : '—'}</td><td class="r down">${r ? `−${usd(r.es * st.amount)}` : '—'}</td></tr>`).join('')}</tbody></table>`,
    };
  },
});

// ================================================================ GARCH
make({
  code: 'GARCH', aliases: ['VOLF', 'VOLFC'], name: 'Volatility forecast (GARCH)', sec: true, useRange: true, range: '5Y', min: 150,
  help: '<ticker> GARCH — how jumpy the stock is now vs normal, and the expected volatility for the next days, weeks and year',
  compute({ inst, lr, bars }) {
    const fit = Q.garchFit(lr);
    if (!fit) return { error: 'Not enough days to fit the model.' };
    const ew = Q.ewmaVariance(lr);
    const rol = Q.rollingSd(lr, 21);
    const A = (v) => Math.sqrt(v * Q.TRADING_DAYS);
    const dates = bars.map((b) => b.t).slice(1);
    const nShow = Math.min(lr.length, 520);
    const from = lr.length - nShow;
    const line = (arr, f) => arr.slice(from).map((v, i) => (v == null ? null : { x: i / 252, y: f(v) })).filter(Boolean);
    const now = A(fit.next);
    const lrv = A(fit.longRun);
    const year = Q.sd(lr.slice(-252)) * Math.sqrt(252);
    const hz = [[1, 'Tomorrow'], [5, 'Next week'], [21, 'Next month'], [63, 'Next 3 months'], [252, 'Next year']];
    const rel = now / lrv;
    const reading = rel > 1.2 ? `Volatility is <b>${num((rel - 1) * 100, 0)}% above</b> this stock's long-run level. The model expects it to fade back toward ${num(lrv * 100, 0)}%, with shocks losing half their strength in about ${fit.halfLife ? num(fit.halfLife, 0) : '—'} days.`
      : rel < 0.83 ? `Volatility is <b>${num((1 - rel) * 100, 0)}% below</b> this stock's long-run level: calm periods tend to end, and the model expects it to creep back up toward ${num(lrv * 100, 0)}%.`
        : 'Volatility is close to this stock\'s long-run level, so the model sees no strong reason for it to change.';
    return {
      cells: [
        ['Expected volatility, next day', `${num(now * 100, 1)}%`, '', 'Annualised: the usual way volatility is quoted'],
        ['Long-run level', `${num(lrv * 100, 1)}%`],
        ['Realised, last year', `${num(year * 100, 1)}%`],
        ['RiskMetrics (EWMA)', `${num(A(ew.next) * 100, 1)}%`, '', 'The simpler, fixed-recipe estimate banks use (λ = 0.94)'],
        ['Shock memory (α+β)', num(fit.persistence, 3), '', `α ${num(fit.alpha, 2)} = reaction to the latest day, β ${num(fit.beta, 2)} = carry-over of yesterday's level`],
        ['Shocks fade by half in', fit.halfLife ? `${num(fit.halfLife, 0)} days` : '—'],
      ],
      chart: {
        series: [
          { name: 'Last 21 days, realised', line: true, dots: false, width: 1.2, color: FAINT, points: line(rol, (v) => v * Math.sqrt(252) * 100) },
          { name: 'GARCH', line: true, dots: false, width: 2, points: line(fit.cond, (v) => A(v) * 100) },
          { name: 'RiskMetrics', line: true, dots: false, width: 1.2, dash: [4, 3], points: line(ew.cond, (v) => A(v) * 100) },
        ],
        xFmt: (v) => dateAt(dates.slice(from), v * 252).slice(0, 7), yFmt: (v) => `${num(v, 0)}%`, xLabel: '', yLabel: `${inst.sym} volatility, a year`,
      },
      note: `${reading} <b>How it works.</b> The GARCH(1,1) model says today's variance = a long-run level + a reaction to yesterday's move + a carry-over of yesterday's variance; the two weights were found by testing ${num(900, 0)}+ combinations on ${lr.length} days and keeping the best fit. It captures that wild days cluster together. It cannot see earnings dates, news or a sudden change of regime. Volatility is quoted per year (daily × √252); a 1-sigma day is the annual figure ÷ 16.`,
      table: `<table class="tbl">${th(['Period', 'Expected volatility (a year)', 'Typical daily move'])}<tbody>${hz.map(([d, l]) => { const v = Math.sqrt(fit.forecast(d) * 252); return `<tr><td class="l">${l}</td><td class="r">${num(v * 100, 1)}%</td><td class="r dim">±${num((v / Math.sqrt(252)) * 100, 2)}%</td></tr>`; }).join('')}</tbody></table>`,
    };
  },
});

// ================================================================ HURST
make({
  code: 'HURST', aliases: ['VRATIO', 'RANDWALK'], name: 'Trending or mean-reverting? (variance ratio, Hurst)', sec: true, useRange: true, range: '5Y', min: 250,
  help: '<ticker> HURST — statistical tests of whether past moves tend to continue (trend) or reverse, or the stock is just a random walk',
  compute({ inst, lr }) {
    const qs = [2, 5, 10, 20, 40].filter((q) => lr.length >= q * 8);
    const vrs = qs.map((q) => Q.varianceRatio(lr, q)).filter(Boolean);
    const hb = Q.hurstWithBaseline(lr);
    const ac = Q.autocorrelations(lr, 10);
    const sigUp = vrs.filter((v) => v.p < 0.05 && v.vr > 1);
    const sigDn = vrs.filter((v) => v.p < 0.05 && v.vr < 1);
    const read = (v) => (v.p >= 0.05 ? 'no evidence' : v.vr > 1 ? 'trending' : 'mean-reverting');
    const verdict = sigUp.length && !sigDn.length ? '<b>Some trending tendency</b>: moves over the tested periods have continued more often than chance would give.'
      : sigDn.length && !sigUp.length ? '<b>Some mean-reverting tendency</b>: moves over the tested periods have been partly reversed more often than chance would give.'
        : sigUp.length || sigDn.length ? '<b>Mixed evidence</b>: some periods trend and some revert.'
          : '<b>Indistinguishable from a random walk.</b> Nothing here beats chance: the usual answer for liquid stocks.';
    const k = ac.acf;
    return {
      cells: [
        ['Days tested', num(lr.length, 0)],
        ['Hurst exponent', hb ? num(hb.h, 2) : '—', '', '0.5 = no memory, above = trending, below = mean-reverting (the method reads high on short data: compare with the shuffled figure)'],
        ['Same days shuffled', hb ? `${num(hb.base, 2)} <span class="dim small">±${num(hb.spread, 2)}</span>` : '—', '', 'What a stock with no memory at all would score on the same days'],
        ['Hurst vs shuffled', hb ? `${hb.z > 0 ? '+' : ''}${num(hb.z, 1)} σ` : '—', Math.abs(hb?.z || 0) > 2 ? (hb.z > 0 ? 'up' : 'down') : ''],
        ['Yesterday → today (lag-1)', num(k[0], 3), Math.abs(k[0]) > ac.bound ? (k[0] > 0 ? 'up' : 'down') : '', `Correlation of one day's move with the previous day's; the noise band is ±${num(ac.bound, 3)}`],
      ],
      chart: {
        series: [
          { name: 'Correlation with the move N days earlier', line: true, dots: true, r: 3, points: k.map((v, i) => ({ x: i + 1, y: v })) },
          { name: '95% noise band', line: true, dots: false, width: 1, dash: [4, 3], color: FAINT, points: [{ x: 1, y: ac.bound }, { x: 10, y: ac.bound }] },
          { line: true, dots: false, width: 1, dash: [4, 3], color: FAINT, points: [{ x: 1, y: -ac.bound }, { x: 10, y: -ac.bound }] },
        ],
        zeroLine: true, xFmt: (v) => `${Math.round(v)}`, yFmt: (v) => num(v, 2), xLabel: 'Days apart', yLabel: 'Correlation',
      },
      note: `${verdict} <b>How to read it.</b> A <b>variance ratio</b> of 1 means moves over N days are exactly as big as N independent days would give (a random walk). Above 1 = moves tend to continue, below 1 = they tend to reverse. A result is called significant when it is more than about 2 standard errors from 1 (p under 0.05). <b>Warning:</b> test 100 stocks and about 5 will look "significant" by pure chance. A pattern that existed in the past can vanish once people trade on it, and costs usually eat what is left. Use this to see how ${esc(inst.sym)} has behaved, not as a trading signal.`,
      table: `<table class="tbl">${th(['Days per move', 'Variance ratio', 'z-score', 'p-value', 'Reading'])}<tbody>${vrs.map((v) => `<tr><td class="l">${v.q}</td><td class="r ${v.p < 0.05 ? (v.vr > 1 ? 'up' : 'down') : ''}">${num(v.vr, 2)}</td><td class="r">${num(v.z, 2)}</td><td class="r">${num(v.p, 3)}</td><td class="r dim">${read(v)}</td></tr>`).join('')}</tbody></table>`,
    };
  },
});

// ================================================================ DIST
make({
  code: 'DIST', aliases: ['TAILS', 'KURT'], name: 'Return distribution (fat tails)', sec: true, useRange: true, range: '5Y', min: 120,
  help: '<ticker> DIST — how daily moves are really shaped vs the bell curve: how many "once in a century" days actually happened',
  seg: [{ id: 'view', label: 'Show', def: 'all', opts: [['all', 'All days'], ['tails', 'Tails only']] }],
  compute({ st, inst, sr }) {
    const m = Q.moments(sr);
    const bins = Q.histogram(sr, { bins: 41, range: 5 });
    const w = 10 / 41;
    const X = (z) => (m.mean + z * m.sd) * 100;
    const real = bins.map((b) => ({ x: X(b.z), y: b.density * w * sr.length }));
    const norm = bins.map((b) => ({ x: X(b.z), y: b.normal * w * sr.length }));
    const keep = (arr, bs) => arr.filter((_, i) => Math.abs(bs[i].z) >= 1.9);
    const tails = Q.tailCounts(sr);
    const worst = Math.min(...sr);
    const best = Math.max(...sr);
    const years = sr.length / 252;
    const t4 = tails[2];
    const wait = t4.expected > 0 ? sr.length / t4.expected / 252 : Infinity;
    return {
      cells: [
        ['Days', num(sr.length, 0)],
        ['Average day', pcs(m.mean, 3)],
        ['Daily volatility', pc(m.sd, 2)],
        ['Skew', num(m.skew, 2), m.skew < -0.3 ? 'down' : m.skew > 0.3 ? 'up' : '', 'Negative: the big moves are mostly drops. Positive: mostly jumps up.'],
        ['Excess kurtosis', num(m.kurt, 1), m.kurt > 1 ? 'down' : '', 'Fat-tailedness: 0 for a bell curve; stocks are usually 3 to 20'],
        ['Bell curve fits?', m.jbP < 0.05 ? 'No' : 'Yes', m.jbP < 0.05 ? 'down' : '', `Jarque–Bera test, p = ${m.jbP < 0.001 ? '<0.001' : num(m.jbP, 3)}`],
        ['Worst day', pcs(worst, 1), 'down', `${num((worst - m.mean) / m.sd, 1)} standard deviations from average`],
        ['Best day', pcs(best, 1), 'up', `${num((best - m.mean) / m.sd, 1)} standard deviations from average`],
      ],
      chart: {
        series: st.view === 'tails'
          ? [{ name: 'Days that really happened', line: false, dots: true, r: 3.5, points: keep(real, bins) }, { name: 'Bell curve says', line: false, dots: true, r: 3.5, points: keep(norm, bins) }]
          : [{ name: 'Days that really happened', line: true, dots: false, width: 2, points: real }, { name: 'Bell curve says', line: true, dots: false, width: 1.6, dash: [4, 3], points: norm }],
        xFmt: (v) => `${num(v, 1)}%`, yFmt: (v) => num(v, 0), xLabel: 'Daily move', yLabel: 'Number of days',
      },
      note: `${m.jbP < 0.05 ? `<b>${esc(inst.sym)} is not bell-shaped:</b> ` : 'This stock is close to bell-shaped over this period: '}${t4.seen ? `a move of ${num(4 * m.sd * 100, 1)}% or more (4 standard deviations) happened <b>${t4.seen}</b> time${t4.seen === 1 ? '' : 's'} in ${num(years, 1)} years; a bell curve gives ${num(t4.expected, 2)}${t4.expected > 0 ? `, i.e. one every ${wait > 100 ? num(wait, 0) : num(wait, 1)} years` : ''}.` : `no move of 4 standard deviations happened in ${num(years, 1)} years.`} This is why the "bell-curve" risk formulas (see <kbd>${esc(inst.sym)} VAR</kbd>) understate crash risk. "Tails only" zooms into the days more than about 2 standard deviations from average, where the real count stands well above the bell curve.`,
      table: `<table class="tbl">${th(['A move bigger than', 'In %', 'Days it happened', 'A bell curve says', 'Real ÷ bell curve'])}<tbody>${tails.map((t) => `<tr><td class="l">${t.k} standard deviations</td><td class="r">±${num(t.k * m.sd * 100, 1)}%</td><td class="r">${t.seen}</td><td class="r dim">${num(t.expected, t.expected < 1 ? 2 : 0)}</td><td class="r ${t.seen > 2 * t.expected ? 'down' : ''}">${t.expected > 0 ? `${num(t.seen / t.expected, t.seen / t.expected < 10 ? 1 : 0)}×` : '—'}</td></tr>`).join('')}</tbody></table>`,
    };
  },
});

// ================================================================ KELLY
make({
  code: 'KELLY', aliases: ['SIZING', 'BETSIZE'], name: 'Position sizing (Kelly criterion)', sec: true, useRange: true, range: '5Y', random: true, min: 200,
  help: '<ticker> KELLY — how much of your money the maths says to put in, and what over-betting does to the ride (simulated)',
  seg: [
    { id: 'edge', label: 'Expected return', def: 'half', opts: [['history', 'As in the past'], ['half', 'Half of it'], ['zero', 'None']] },
    { id: 'years', label: 'Simulate', def: '1', opts: [['1', '1 year'], ['3', '3 years']] },
  ],
  compute({ st, inst, sr }) {
    const m = Q.mean(sr);
    const scale = st.edge === 'history' ? 1 : st.edge === 'half' ? 0.5 : 0;
    const r = sr.map((x) => x - m + m * scale);
    const k = Q.kellyFraction(r, 4);
    const pts = [];
    for (let f = 0; f <= 3.0001; f += 0.05) pts.push({ x: f, y: Q.logGrowth(r, f) * 252 });
    const mults = k.f > 0.02 ? [0.25, 0.5, 1, 1.5, 2] : [];
    const fracs = k.f > 0.02 ? mults.map((x) => x * k.f) : [0.5, 1];
    const sim = Q.kellySim(r, fracs, { days: Number(st.years) * 252, n: 1500, seed: st.seed });
    const growth = k.g * 252;
    const series = [{ name: 'Growth rate by amount invested', line: true, dots: false, width: 2, points: pts }];
    if (k.f > 0.02 && k.f <= 3) series.push({ name: 'Full Kelly', line: false, dots: true, r: 5, points: [{ x: k.f, y: growth, label: `Kelly ${num(k.f, 2)}` }], labels: true });
    const label = (i) => (k.f > 0.02 ? ['¼ Kelly', '½ Kelly', 'Full Kelly', '1½ Kelly', '2× Kelly'][i] : ['Half invested', 'Fully invested'][i]);
    return {
      cells: [
        ['Full Kelly', k.f > 0.02 ? `${num(k.f * 100, 0)}% of your money` : '0%', k.f > 1 ? 'down' : '', k.f > 1 ? 'More than 100% means borrowing money to invest.' : 'The share of your money that grew it fastest in this history'],
        ['Half Kelly', k.f > 0.02 ? `${num(k.f * 50, 0)}%` : '0%', '', 'What most practitioners use: about three quarters of the growth for far less swing'],
        ['Growth at full Kelly', k.f > 0.02 ? `${pcs(Math.exp(growth) - 1, 1)} a year` : '—'],
        ['Past average return', `${pcs(Math.exp(m * 252) - 1, 0)} a year`, '', st.edge === 'history' ? 'Used as is' : st.edge === 'half' ? 'Halved in this simulation' : 'Set to zero in this simulation'],
        ['Past volatility', pc(Q.sd(sr) * Math.sqrt(252), 0)],
      ],
      chart: { series, zeroLine: true, xFmt: (v) => `${num(v * 100, 0)}%`, yFmt: (v) => `${num(v * 100, 0)}%`, xLabel: 'Share of your money invested', yLabel: 'Growth a year (compounded)' },
      note: `${k.f <= 0.02 ? `<b>With ${st.edge === 'zero' ? 'no expected return' : 'these returns'} the maths says: invest nothing.</b> A bet with no edge only loses to its own volatility. ` : `The curve shows how fast money would have grown at each level of investment (rest in cash, past days replayed as they happened). It peaks at <b>${num(k.f * 100, 0)}%</b> and falls off on the right: investing more than about twice the peak shrinks money even though every day was an average-or-better stock. `}<b>The big caveat:</b> Kelly needs the <i>true</i> future average return, which nobody knows; the past average is a very noisy guess, and over-estimating it is the main way people over-bet. That is why the default here uses half of it, and why most practitioners use half Kelly or less. The table replays 1,500 random ${st.years}-year futures from ${num(sr.length, 0)} real days at each size.`,
      table: `<table class="tbl">${th(['Amount invested', '', 'Typical result', 'A bad run (1 in 10)', 'A good run (1 in 10)', 'Chance of losing money', 'Chance of a 50% drop'])}<tbody>${sim.map((s, i) => `<tr><td class="l">${label(i)}</td><td class="r dim">${num(s.f * 100, 0)}%</td><td class="r">${num(s.median, 2)}×</td><td class="r ${s.p10 < 1 ? 'down' : ''}">${num(s.p10, 2)}×</td><td class="r up">${num(s.p90, 2)}×</td><td class="r">${pc(s.lose, 0)}</td><td class="r ${s.halved > 0.1 ? 'down' : ''}">${pc(s.halved, 0)}</td></tr>`).join('')}</tbody></table><p class="note">"2.00×" means the money doubled. Same random days at every size, so the rows compare fairly.</p>`,
    };
  },
});

// ================================================================ FRONT
const STARTER = ['AAPL', 'MSFT', 'JPM', 'XOM', 'JNJ', 'KO', 'GLD'];
make({
  code: 'FRONT', aliases: ['EFRONT', 'MARKOWITZ'], name: 'Efficient frontier (basket optimiser)', sec: false, useRange: true, range: '5Y', random: true, min: 0,
  help: 'FRONT <ticker> <ticker> <ticker> … — the best mix of 2–12 stocks by past return per unit of risk (long-only), and how far the mixes differ',
  compute({ E, st, items, missing, loading, tickers }) {
    let list = items;
    let starter = false;
    if (!tickers.length) {
      list = STARTER.map((t) => E.get(t)).filter(Boolean).map((inst) => ({ inst, bars: barsOf(E, inst.sym, st.range).bars }));
      starter = true;
      if (list.some((i) => !i.bars.length)) loading = true;
    }
    if (list.length < 2) return { error: `Give 2 to 12 tickers, e.g. <kbd>FRONT ${esc(STARTER.slice(0, 5).join(' '))}</kbd>.${missing.length ? ` ${missing.map(esc).join(', ')} ${missing.length === 1 ? "isn't" : "aren't"} loaded: type the ticker on its own once to load it.` : ''}` };
    list = list.slice(0, 12);
    const al = Q.alignCloses(list.map((i) => ({ key: i.inst.sym, bars: i.bars })));
    if (al.dates.length < 120) return { error: loading ? 'Loading price history…' : `Only ${al.dates.length} trading days are shared by all of these. Use fewer or longer-listed tickers, or a longer range.` };
    const series = list.map((i) => ({ key: i.inst.sym, rets: Q.simpleReturns(al.closes.get(i.inst.sym)) }));
    const fr = Q.frontier(series, { n: 6000, seed: st.seed });
    if (!fr) return { error: 'Not enough shared history to optimise.' };
    const P = (p, label) => ({ x: p.vol * 100, y: p.ret * 100, label });
    const keys = series.map((s) => s.key);
    const row = (name, p) => `<tr><td class="l">${name}</td>${p.w.map((w) => `<td class="r ${w < 0.005 ? 'dim' : ''}">${w < 0.005 ? '—' : pc(w, 0)}</td>`).join('')}<td class="r">${pcs(p.ret, 1)}</td><td class="r">${pc(p.vol, 1)}</td><td class="r">${num(p.sharpe, 2)}</td></tr>`;
    return {
      cells: [
        ['Stocks', `${keys.length}`],
        ['Shared days', num(al.dates.length, 0)],
        ['Best return per risk', `<span class="up">${pcs(fr.maxSharpe.ret, 1)}</span> at ${pc(fr.maxSharpe.vol, 1)} risk`, '', 'The mix with the highest Sharpe ratio (risk-free rate taken as 0%)'],
        ['Lowest-risk mix', `${pcs(fr.minVar.ret, 1)} at ${pc(fr.minVar.vol, 1)} risk`],
        ['Equal split', `${pcs(fr.equal.ret, 1)} at ${pc(fr.equal.vol, 1)} risk`],
      ],
      chart: {
        series: [
          { name: 'Mixes tried', line: false, dots: true, r: 1.6, color: FAINT, points: fr.pts.map((p) => P(p)) },
          { name: 'Best mix for each risk level', line: true, dots: false, width: 2.2, points: fr.edge.map((p) => P(p)) },
          { name: 'Single stocks', line: false, dots: true, r: 4, labels: true, points: keys.map((k, i) => ({ x: fr.vols[i] * 100, y: fr.mu[i] * 100, label: k })) },
          { name: 'Best per risk', line: false, dots: true, r: 6, labels: true, points: [P(fr.maxSharpe, 'Best ratio')] },
          { name: 'Lowest risk', line: false, dots: true, r: 6, labels: true, points: [P(fr.minVar, 'Lowest risk')] },
        ],
        xFmt: (v) => `${num(v, 0)}%`, yFmt: (v) => `${num(v, 0)}%`, xLabel: 'Risk (volatility a year)', yLabel: 'Return a year',
      },
      note: `${starter ? 'No tickers given, so this uses a starter basket. ' : ''}${missing.length ? `${missing.map(esc).join(', ')} not loaded and left out. ` : ''}Each dot is a mix of these stocks (no shorting, weights add to 100%); the line is the best return found for each level of risk. Based on ${num(al.dates.length, 0)} days, ${esc(al.dates[0])} to ${esc(al.dates.at(-1))}. <b>Use with care:</b> the optimiser chases whichever stocks had the best past return per unit of risk, and past returns are mostly luck, so the "best" mix is the one most flattered by hindsight. Real results usually come out worse than shown (it is known as an error-maximiser). Treat the lowest-risk mix as more reliable than the highest-return one, because risk repeats better than returns do.`,
      table: `<table class="tbl">${th(['Mix', ...keys.map(esc), 'Return', 'Risk', 'Return ÷ risk'])}<tbody>${row('Best return per risk', fr.maxSharpe)}${row('Lowest risk', fr.minVar)}${row('Equal split', fr.equal)}</tbody></table>`,
    };
  },
});

// ================================================================ PAIRS
make({
  code: 'PAIRS', aliases: ['COINT', 'SPREAD'], name: 'Pairs trading (cointegration)', sec: false, useRange: true, range: '5Y', min: 0,
  help: 'PAIRS <ticker> <ticker> — do two stocks stay tied together? Hedge ratio, the gap between them, and how fast it has closed',
  compute({ E, st, items, missing, loading }) {
    if (items.length < 2) return { error: `Give two tickers, e.g. <kbd>PAIRS KO PEP</kbd> or <kbd>PAIRS XOM CVX</kbd>.${missing.length ? ` ${missing.map(esc).join(', ')} ${missing.length === 1 ? "isn't" : "aren't"} loaded: type the ticker on its own once to load it.` : ''}` };
    const [a, b] = items;
    const al = Q.alignCloses(items.slice(0, 2).map((i) => ({ key: i.inst.sym, bars: i.bars })));
    if (al.dates.length < 150) return { error: loading ? 'Loading price history…' : `Only ${al.dates.length} shared trading days; the test needs about 150 or more. Pick a longer range.` };
    const A = al.closes.get(a.inst.sym);
    const B = al.closes.get(b.inst.sym);
    const c = Q.cointegration(A, B); // regress B on A
    if (!c) return { error: 'The test could not be computed.' };
    const A_ = a.inst.sym;
    const B_ = b.inst.sym;
    const strong = c.level && c.halfLife && c.halfLife < 90;
    const verdict = strong
      ? `<b>Looks tied together</b> (test passed at the ${c.level} level): the gap between them has pulled back to its average roughly every ${num(c.halfLife * 2, 0)} trading days (it closes half-way in about ${num(c.halfLife, 0)}).`
      : c.level ? `<b>Weak evidence:</b> the test passed at the ${c.level} level, but the gap closes slowly${c.halfLife ? ` (half-way in about ${num(c.halfLife, 0)} days)` : ''}, too slow to be useful for trading.`
        : '<b>No evidence they are tied together.</b> The gap between them wandered off without a reliable pull back: they may be correlated day to day without being a trading pair.';
    const dates = al.dates;
    const zNow = c.zNow;
    const idea = Math.abs(zNow) >= 2 && c.level ? ` Today the gap is <b>${num(Math.abs(zNow), 1)} standard deviations ${zNow > 0 ? 'wide' : 'narrow'}</b>: if the link holds, ${zNow > 0 ? `${esc(B_)} is expensive relative to ${esc(A_)}` : `${esc(B_)} is cheap relative to ${esc(A_)}`}.` : '';
    return {
      cells: [
        ['Daily correlation', num(c.corr, 2), '', 'How alike the two stocks move day to day. High correlation alone does NOT make a pair.'],
        [`Hedge ratio (${esc(B_)} on ${esc(A_)})`, num(c.beta, 2), '', `A 1% move in ${A_} goes with a ${num(c.beta, 2)}% move in ${B_}, in the long run (both measured in logs)`],
        ['Test score', num(c.tStat, 2), c.level ? 'up' : 'down', 'Engle–Granger: below −3.34 passes at 5%, below −3.90 at 1%, below −3.04 at 10%'],
        ['Tied together?', c.level ? `Yes, ${c.level} level` : 'No', c.level ? 'up' : 'down'],
        ['Gap closes half-way in', c.halfLife ? `${num(c.halfLife, 0)} days` : 'never', ''],
        ['Gap now', `${zNow > 0 ? '+' : ''}${num(zNow, 1)} σ`, Math.abs(zNow) >= 2 ? 'down' : '', 'In standard deviations from its average'],
        ['Times it passed ±2σ', `${c.crossings}`, '', 'In the sample'],
      ],
      chart: {
        series: [
          { name: 'Gap (standard deviations)', line: true, dots: false, width: 1.8, points: c.z.map((v, i) => ({ x: i / 252, y: v })) },
          { name: '+2σ', line: true, dots: false, width: 1, dash: [4, 3], color: FAINT, points: [{ x: 0, y: 2 }, { x: (c.z.length - 1) / 252, y: 2 }] },
          { name: '−2σ', line: true, dots: false, width: 1, dash: [4, 3], color: FAINT, points: [{ x: 0, y: -2 }, { x: (c.z.length - 1) / 252, y: -2 }] },
        ],
        zeroLine: true, xFmt: (v) => dateAt(dates, v * 252).slice(0, 7), yFmt: (v) => num(v, 0), xLabel: '', yLabel: `Gap: ${B_} − ${num(c.beta, 2)}×${A_}`,
      },
      note: `${verdict}${idea} <b>How it works.</b> The gap is ln(${esc(B_)}) − ${num(c.beta, 2)}·ln(${esc(A_)}) − ${num(c.alpha, 2)}. If it keeps returning to its average, buying the cheap leg and shorting the dear one profits when it closes (that is "pairs trading"). <b>Why most pairs fail:</b> the test is run on the same history that was used to find the pair, a link that held for years can break (a merger, a lawsuit, a different business), you need to be able to short, and costs on two legs add up. With ${num(c.n, 0)} days from ${esc(dates[0])} to ${esc(dates.at(-1))}. Out of 100 unrelated pairs, about 5 will pass this test by chance.`,
    };
  },
});

// ================================================================ BOOT
const RULES = Object.entries(STRATEGIES).map(([k, d]) => [k, d.short]);
make({
  code: 'BOOT', aliases: ['LUCK', 'PERM'], name: 'Was it luck? (rule timing test)', sec: true, useRange: true, range: '5Y', random: true, min: 250,
  help: '<ticker> BOOT [TREND|CROSS|RSI|BREAK] — takes a BT rule and asks how often random timing would have done as well',
  seg: [{ id: 'rule', label: 'Rule', def: 'trend', opts: RULES }],
  nums: (st) => (STRATEGIES[st.rule || 'trend'].params.map(([id, label, d, lo, hi]) => ({ id: `${st.rule || 'trend'}.${id}`, label, def: d, min: lo, max: hi, step: 1 }))),
  compute({ st, inst, closes }) {
    const rule = st.rule;
    const prm = Object.fromEntries(STRATEGIES[rule].params.map(([id]) => [id, Math.round(st[`${rule}.${id}`])]));
    const sig = STRATEGIES[rule].signal(closes, prm);
    const start = sig.findIndex((s) => s != null);
    if (start < 0 || closes.length - start < 150) return { error: 'This rule needs more history than is available: shorten its settings or choose a longer range.' };
    const pos = [];
    const rets = [];
    for (let t = start + 1; t < closes.length; t++) {
      pos.push(sig[t - 1] ? 1 : 0); // decided at yesterday's close
      rets.push(Math.log(closes[t] / closes[t - 1]));
    }
    const res = Q.timingTest(pos, rets, { shifts: 1000, seed: st.seed });
    if (!res) return { error: 'Not enough days after the rule starts giving signals.' };
    const g = (x) => Math.exp(x) - 1;
    const years = rets.length / 252;
    const verdict = res.p < 0.01 ? '<b>Very unlikely to be pure luck</b>' : res.p < 0.05 ? '<b>Unlikely to be pure luck</b>' : res.p < 0.2 ? '<b>Could easily be luck</b>' : '<b>No sign of skill</b>';
    const hist = [];
    const bins = 40;
    const lo = Math.min(res.nulls[0], res.actual);
    const hi = Math.max(res.nulls[res.nulls.length - 1], res.actual);
    const wd = (hi - lo) / bins || 1;
    const counts = new Array(bins).fill(0);
    for (const v of res.nulls) counts[Math.min(bins - 1, Math.floor((v - lo) / wd))]++;
    counts.forEach((c, i) => hist.push({ x: g(lo + (i + 0.5) * wd) * 100, y: c }));
    const peak = Math.max(...counts);
    return {
      cells: [
        ['Rule', esc(STRATEGIES[rule].label)],
        ['Days tested', num(rets.length, 0), '', `${num(years, 1)} years`],
        ['Rule\'s return', pcs(g(res.actual), 0), res.actual > 0 ? 'up' : 'down', 'Price change only, no fees, no dividends; decided at yesterday\'s close'],
        ['Buy & hold', pcs(g(res.hold), 0), res.hold > 0 ? 'up' : 'down'],
        ['Time invested', pc(res.exposure, 0)],
        ['Typical random timing', pcs(g(res.nullMean), 0), '', `Same ${num(res.exposure * 100, 0)}% of time invested, but on random days: 90% of tries ended between ${pcs(g(res.p5), 0)} and ${pcs(g(res.p95), 0)}`],
        ['Chance it was luck (p)', num(res.p, 3), res.p < 0.05 ? 'up' : 'down', 'Share of the 1,000 random timings that did at least as well'],
      ],
      chart: {
        series: [
          { name: 'Random timing, same time invested', line: true, dots: false, width: 2, points: hist },
          { name: 'This rule', line: true, dots: false, width: 2.2, points: [{ x: g(res.actual) * 100, y: 0 }, { x: g(res.actual) * 100, y: peak * 1.1 }] },
        ],
        xFmt: (v) => `${num(v, 0)}%`, yFmt: (v) => num(v, 0), xLabel: 'Total return of the period', yLabel: 'Number of random timings',
      },
      note: `${verdict} for ${esc(inst.sym)}: the rule returned ${pcs(g(res.actual), 0)}; ${num(res.p * 100, 1)}% of 1,000 random timings did at least as well. <b>How it works.</b> The rule's pattern of being in and out is slid to a random start date (wrapping round), which keeps how often and how long it was invested but breaks any link with the days it chose. If the rule's return sits in the middle of that crowd, its "skill" is what plain luck gives. <b>Two warnings:</b> (1) if you tried 20 rules or settings and are showing the best, a p-value of 0.05 is expected by chance, so a low p means little after a search; (2) this ignores fees and slippage, which trading rules pay on every switch. Rules in <kbd>${esc(inst.sym)} BT</kbd> trade at the next open; here the day's return is credited from yesterday's close, a small simplification.`,
    };
  },
});
