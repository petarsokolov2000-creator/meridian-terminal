// BENCH: stocks, index funds and ETFs against the S&P 500, with dividends reinvested on both sides and in US dollars.

import { register } from '../registry.js';
import { esc, el, num, dir, store, save } from '../fmt.js';
import { XYChart } from '../chart.js';
import { PERIODS, alignTo, toUsd, startIndex, periodReturn, stats, calendarYears } from '../bench.js';

const SP = '^SP500TR'; // the S&P 500 including dividends
const MAX = 5;
const RANGES = ['3M', 'YTD', '1Y', '3Y', '5Y', '10Y'];
const QUICK = [['VOO', 'S&P 500 fund'], ['QQQ', 'Nasdaq 100'], ['VTI', 'whole US market'], ['VT', 'whole world'], ['VXUS', 'world without US'], ['IWM', 'small US companies'], ['SCHD', 'US dividends'], ['AGG', 'US bonds'], ['GLD', 'gold']];
const NOT_A_SYMBOL = new Set(['VS', 'AND', 'SP500', 'S&P500', 'S&P', 'SPX', '^GSPC', SP]);
const MAIN_UNIT = { GBP: 'GBP', GBX: 'GBP', ZAC: 'ZAR', ILA: 'ILS' };

const sp = (v, dp = 1) => (v == null ? '<span class="dim">—</span>' : `<span class="${dir(v)}">${v > 0 ? '+' : ''}${num(v * 100, dp)}%</span>`);
const points = (v) => (v == null ? '' : `<span class="dim small" title="percentage points ahead (+) or behind (−) the S&P 500">${v >= 0 ? '+' : ''}${num(v * 100, 1)} vs S&amp;P</span>`);

register({
  code: 'BENCH', aliases: ['VSSP', 'VSSP500', 'VS'], name: 'Compare with the S&P 500', cat: 'Analytics',
  help: 'BENCH <ticker> … [1Y|3Y|5Y|10Y] — up to 5 stocks or index funds against the S&P 500, dividends included, in US dollars (example: BENCH QQQ VT AAPL 5Y)',
  run(ctx) {
    ctx.el.innerHTML = '<div class="empty">Comparing with the S&amp;P 500 needs real price history. Switch with <kbd>MODE LIVE</kbd> (Meridian has to be running from its icon).</div>';
  },
  live(ctx) {
    const E = ctx.engine;
    const words = ctx.args.map((a) => String(a).toUpperCase());
    const typed = [...new Set(words.filter((a) => /^[A-Z0-9^=.\-/:&]{1,24}$/.test(a) && !NOT_A_SYMBOL.has(a) && !PERIODS.includes(a)))];
    let syms = (typed.length ? typed : store('bench:syms', ['QQQ', 'VT'])).slice(0, MAX);
    let range = words.find((a) => RANGES.includes(a)) || store('bench:range', '5Y');
    if (typed.length) save('bench:syms', syms);
    const data = new Map(); // ticker -> { name, bars, note } or { error }
    let gone = false;

    const root = el('div', 'bench');
    root.innerHTML = `<div class="toolbar bench-bar"></div>
      <form class="scrn-form bench-add" style="display:flex;gap:6px;align-items:center;padding:4px 8px;flex-wrap:wrap"><input name="sym" placeholder="add a ticker: AAPL, VWCE.DE…" maxlength="24" autocomplete="off" style="width:220px"><button class="tb">Add</button></form>
      <div class="chips bench-quick" style="display:flex;gap:4px;flex-wrap:wrap;padding:0 8px 6px"></div>
      <div class="bench-body" style="padding:0 8px"></div>`;
    ctx.el.appendChild(root);
    const bar = root.querySelector('.bench-bar');
    const quick = root.querySelector('.bench-quick');
    const body = root.querySelector('.bench-body');
    const host = el('div', 'chart-host');
    host.style.cssText = 'height:320px';
    const chart = new XYChart(host);

    const drawBar = () => {
      bar.innerHTML = RANGES.map((r) => `<button class="tb ${r === range ? 'on' : ''}" data-r="${r}">${r}</button>`).join('') +
        '<span class="sep"></span>' + syms.map((s) => `<button class="tb on" data-drop="${esc(s)}" title="Remove ${esc(s)}">${esc(s)} ×</button>`).join('');
      quick.innerHTML = QUICK.filter(([s]) => !syms.includes(s)).map(([s, what]) => `<button class="chip" data-add="${s}" title="${esc(what)}">+ ${s}</button>`).join('');
    };

    const history = async (sym) => {
      const inst = E.get(sym);
      const r = await E.totalReturn(inst?.ysym || sym);
      let bars = r.bars;
      let note = r.adjusted ? '' : 'Yahoo gave no dividend-adjusted prices: dividends are missing';
      const ccy = String(r.currency || 'USD');
      if (ccy.toUpperCase() !== 'USD') {
        const unit = MAIN_UNIT[ccy.toUpperCase()] || ccy.toUpperCase();
        try {
          const fx = await E.totalReturn(`${unit}USD=X`);
          bars = toUsd(bars, fx.bars);
          note = [note, `converted from ${ccy} to US dollars at each day's rate`].filter(Boolean).join('; ');
        } catch {
          note = [note, `in ${ccy}, not converted to dollars (no exchange-rate history)`].filter(Boolean).join('; ');
        }
      }
      return { name: inst?.name || r.name || sym, bars, note };
    };
    const load = () => {
      for (const s of [SP, ...syms]) {
        if (data.has(s)) continue;
        data.set(s, null);
        history(s).then((d) => data.set(s, d), (err) => data.set(s, { error: err.message })).then(() => !gone && draw());
      }
    };

    const draw = () => {
      if (!syms.length) { body.innerHTML = '<div class="empty">Add a ticker, or press one of the buttons above.</div>'; return; }
      const waiting = [SP, ...syms].filter((s) => !data.get(s));
      if (waiting.length) { body.innerHTML = `<div class="empty">Loading price history: ${waiting.map((s) => esc(s === SP ? 'S&P 500' : s)).join(', ')}…</div>`; return; }
      const spx = data.get(SP);
      if (spx.error) {
        data.delete(SP);
        body.innerHTML = `<div class="empty">Couldn't load the S&amp;P 500 history: ${esc(spx.error)}. Press a range button to try again.</div>`;
        return;
      }
      const failed = syms.filter((s) => data.get(s).error);
      const set = syms.filter((s) => !data.get(s).error && data.get(s).bars.length > 1);
      const dates = spx.bars.map((b) => b.t);
      const bench = spx.bars.map((b) => b.c);
      const full = set.map((s) => ({ s, ...data.get(s), v: alignTo(dates, data.get(s).bars) }));
      const problems = failed.map((s) => `<p class="down small">${esc(s)}: ${esc(data.get(s).error)}</p>`).join('');
      for (const s of failed) data.delete(s);
      if (!full.length) { body.innerHTML = `${problems}<div class="empty">Nothing to compare yet.</div>`; return; }

      // one window for the chart and the figures: the chosen range, cut to where every series has begun
      let from = startIndex(dates, range) ?? 0;
      const begins = Math.max(...full.map((a) => a.v.findIndex((x) => x != null)));
      const short = begins > from ? full.find((a) => a.v.findIndex((x) => x != null) === begins)?.s : null;
      from = Math.max(from, begins);
      // a series that stopped trading would leave holes: carry its last price
      const filled = (v) => { let last = v[from]; return v.slice(from).map((x) => (x == null ? last : (last = x))); };
      const d = dates.slice(from);
      const b = bench.slice(from);
      const rows = full.map((a) => ({ ...a, w: filled(a.v) }));
      const sb = stats(d, b, b);
      if (!sb) { body.innerHTML = `${problems}<div class="empty">Not enough shared history to compare.</div>`; return; }
      rows.forEach((r) => (r.st = stats(d, r.w, b)));
      const years = calendarYears(dates, bench);
      rows.forEach((r) => {
        const mine = new Map(calendarYears(dates, r.v).map((y) => [y.year, y]));
        r.years = mine;
        const whole = years.filter((y) => !y.part && mine.get(y.year) && !mine.get(y.year).part);
        r.beat = [whole.filter((y) => mine.get(y.year).ret > y.ret).length, whole.length];
      });

      const label = sb.years >= 0.99 ? `${num(sb.years, 1)} years` : `${range}`;
      const verdict = rows.map((r) => {
        const gap = r.st.total - sb.total;
        const risk = r.st.worstFall < sb.worstFall - 0.02 ? 'but fell further on the way' : r.st.worstFall > sb.worstFall + 0.02 ? 'and fell less on the way' : 'with a similar worst fall';
        return `<p><b>${esc(r.s)}</b> ${gap >= 0 ? 'beat' : 'lagged'} the S&amp;P 500 by <b class="${dir(gap)}">${num(Math.abs(gap) * 100, 1)} points</b> (${sp(r.st.total)} vs ${sp(sb.total)}) ${gap < 0 && risk.startsWith('but') ? risk.replace('but', 'and') : gap < 0 && risk.startsWith('and fell less') ? risk.replace('and', 'but') : risk}.</p>`;
      }).join('');
      const head = `<tr><th class="l"></th>${rows.map((r) => `<th class="r" title="${esc(r.name)}">${esc(r.s)}</th>`).join('')}<th class="r">S&amp;P 500</th></tr>`;
      const line = (title, f, fb, tip = '') => `<tr><td class="l" title="${esc(tip)}">${title}</td>${rows.map((r) => `<td class="r">${f(r)}</td>`).join('')}<td class="r">${fb}</td></tr>`;
      const money = (t) => `$${num(10000 * (1 + t), 0)}`;
      const figures = [
        line('Return', (r) => sp(r.st.total), sp(sb.total)),
        sb.perYear == null ? '' : line('Per year', (r) => sp(r.st.perYear), sp(sb.perYear), 'the yearly growth that gives the same result'),
        line('$10,000 became', (r) => money(r.st.total), money(sb.total)),
        line('Worst fall', (r) => sp(r.st.worstFall), sp(sb.worstFall), 'the biggest drop from a high point to a later low'),
        line('Yearly swings', (r) => (r.st.swing == null ? '—' : `${num(r.st.swing * 100, 1)}%`), sb.swing == null ? '—' : `${num(sb.swing * 100, 1)}%`, 'volatility: how much the price jumps around (from weekly moves)'),
        line('Beta', (r) => (r.st.beta == null ? '—' : num(r.st.beta, 2)), '1.00', 'how much it usually moves when the S&P 500 moves 1'),
        line('Moves with the S&amp;P', (r) => (r.st.corr == null ? '—' : num(r.st.corr, 2)), '1.00', 'correlation: 1 = always the same direction, 0 = no link'),
        line('Calendar years ahead', (r) => (r.beat[1] ? `${r.beat[0]} of ${r.beat[1]}` : '—'), '—', 'complete calendar years in which it did better than the S&P 500 (all the history loaded, not only the chosen range)'),
      ].join('');
      const periods = PERIODS.map((p) => {
        const s = periodReturn(bench, dates, p);
        return line(p, (r) => { const v = periodReturn(r.v, dates, p); return `${sp(v)} ${v == null || s == null ? '' : points(v - s)}`; }, sp(s));
      }).join('');
      const perYear = years.slice().reverse().map((y) => line(`${y.year}${y.part ? ' <span class="dim small">part</span>' : ''}`, (r) => {
        const m = r.years.get(y.year);
        return m ? `${sp(m.ret)} ${m.part && !y.part ? '<span class="dim small">part</span>' : points(m.ret - y.ret)}` : '<span class="dim">—</span>';
      }, sp(y.ret))).join('');
      const table = (rowsHtml) => `<div class="tbl-wrap"><table class="tbl"><thead>${head}</thead><tbody>${rowsHtml}</tbody></table></div>`;
      const notes = rows.filter((r) => r.note).map((r) => `${r.s}: ${r.note}`);

      body.innerHTML = `${problems}<div class="bench-say">${verdict}</div>
        <p class="note">${esc(d[0])} to ${esc(d[d.length - 1])}${short ? ` · shorter than ${range} because ${esc(short)} has less history` : ''}</p>
        <div class="bench-chart"></div>
        <h3 class="sect">The last ${esc(label)}</h3>${table(figures)}
        <h3 class="sect">Return by period</h3>${table(periods)}
        <h3 class="sect">Year by year</h3>${table(perYear)}
        <p class="note">Dividends reinvested on both sides (S&amp;P 500 = the total-return index ${esc(SP)}), everything in US dollars, up to 10 years back. A fund's yearly fee is already inside its price; your broker's fees and your taxes are not.${notes.length ? ` ${esc(notes.join('. '))}.` : ''} Past returns do not say what comes next.</p>`;
      body.querySelector('.bench-chart').appendChild(host);
      const step = Math.max(1, Math.floor(d.length / 600));
      const pts = (v) => v.flatMap((y, i) => (i % step === 0 || i === v.length - 1 ? [{ x: i, y: (y / v[0] - 1) * 100 }] : []));
      const css = getComputedStyle(ctx.el);
      chart.setData({
        series: [...rows.map((r, k) => ({ name: r.s, line: true, dots: false, color: css.getPropertyValue(`--s${k + 1}`).trim() || undefined, points: pts(r.w) })),
          { name: 'S&P 500', line: true, dots: false, width: 2, dash: [5, 3], color: css.getPropertyValue('--chart-text').trim() || '#999', points: pts(b) }],
        zeroLine: true, yFmt: (v) => `${v.toFixed(0)}%`, yLabel: 'gain since the start',
        xFmt: (v) => { const x = d[Math.max(0, Math.min(d.length - 1, Math.round(v)))] || ''; return d.length > 300 ? x.slice(0, 7) : x.slice(5); },
      });
    };

    const change = (list) => {
      syms = list.slice(0, MAX);
      save('bench:syms', syms);
      drawBar();
      load();
      draw();
    };
    const add = (s) => {
      const sym = String(s).trim().toUpperCase();
      if (!sym || NOT_A_SYMBOL.has(sym) || syms.includes(sym)) return;
      if (!/^[A-Z0-9^=.\-/:&]{1,24}$/.test(sym)) return ctx.app.toast(`"${sym}" isn't a ticker`, 'err');
      if (syms.length >= MAX) return ctx.app.toast(`At most ${MAX} at once: remove one first.`, 'err');
      change([...syms, sym]);
    };
    root.addEventListener('submit', (e) => {
      e.preventDefault();
      const input = root.querySelector('input[name="sym"]');
      add(input.value);
      input.value = '';
    });
    root.addEventListener('click', (e) => {
      const t = e.target.closest('[data-r],[data-drop],[data-add]');
      if (!t) return;
      if (t.dataset.r) { range = t.dataset.r; save('bench:range', range); drawBar(); load(); draw(); }
      else if (t.dataset.drop) change(syms.filter((s) => s !== t.dataset.drop));
      else add(t.dataset.add);
    });
    drawBar();
    load();
    draw();
    return { destroy: () => { gone = true; chart.destroy(); } };
  },
});
