// News, cross-asset analytics, screener, portfolio, alerts and help.

import { register, FUNCTIONS, CATEGORIES } from '../registry.js';
import { LiveTable, px, pct, chgText, dir, num, big, signed, secLink, esc, el, store, save } from '../fmt.js';
import { XYChart } from '../chart.js';
import { logReturns, corr } from '../studies.js';
import { SECTORS } from '../universe.js';
import * as notify from '../notify.js';
import { hiLoOf } from '../metrics.js';
import { peek, isStock, fairOf } from '../intrinsic.js';
import { navSeries, maxDrawdown } from '../perf.js';

register({
  code: 'NEWS', aliases: ['TOP', 'N', 'NI'], name: 'News headlines', cat: 'News',
  help: 'NEWS [<category>|<sym>] — categories: Company Earnings Markets Economy Rates FX Commodities Crypto Central Banks',
  run(ctx) {
    const E = ctx.engine;
    const arg = (ctx.args.join(' ') || '').trim();
    const sym = ctx.filterSym || (E.get(arg) ? arg.toUpperCase() : null);
    const cats = ['All', 'Company', 'Earnings', 'Markets', 'Economy', 'Central Banks', 'Rates', 'FX', 'Commodities', 'Crypto'];
    let cat = !sym && arg ? cats.find((c) => c.toUpperCase() === arg.toUpperCase()) || 'All' : 'All';
    const bar = el('div', 'toolbar');
    if (!sym) ctx.el.appendChild(bar);
    const list = el('div', 'news-list');
    ctx.el.appendChild(list);
    const drawBar = () => (bar.innerHTML = cats.map((c) => `<button class="tb ${c === cat ? 'on' : ''}" data-c="${c}">${c}</button>`).join(''));
    bar.addEventListener('click', (e) => {
      const b = e.target.closest('[data-c]');
      if (b) { cat = b.dataset.c; drawBar(); update(true); }
    });
    list.addEventListener('click', (e) => {
      if (e.target.closest('a.sec')) return;
      const r = e.target.closest('[data-story]');
      if (r) ctx.app.openStory(Number(r.dataset.story));
    });
    drawBar();
    let shown = -1;
    const update = (force) => {
      const items = E.news({ sym, category: cat === 'All' ? null : cat, limit: 150 });
      const top = items[0]?.id ?? 0;
      if (!force && top === shown) return;
      const fresh = shown >= 0 ? items.filter((s) => s.id > shown && s.minute >= 0).map((s) => s.id) : [];
      shown = top;
      list.innerHTML = items.length ? items.map((s) => `<div class="nrow ${fresh.includes(s.id) ? 'new' : ''}" data-story="${s.id}">
          <span class="time">${s.minute < 0 ? `<span class="dim">${E.storyTime(s)}</span>` : E.storyTime(s)}</span>
          <span class="hl" title="${esc(s.headline)}">${esc(s.headline)}</span>
          <span class="tags">${s.tickers.slice(0, 2).map((t) => (E.get(t) ? secLink(E.get(t)) : '')).join(' ')}</span>
          <span class="src dim">${esc(s.source)}</span></div>`).join('') : `<div class="empty">No stories${sym ? ` for ${esc(sym)}` : ''} yet today.</div>`;
    };
    update(true);
    return { update };
  },
});

register({
  code: 'CORR', aliases: ['CORRM'], name: 'Correlation matrix', cat: 'Analytics',
  help: 'CORR [<sym> …] [3M|6M|1Y] — daily returns',
  run(ctx) {
    const E = ctx.engine;
    const args = ctx.args.map((a) => a.toUpperCase());
    const lens = { '3M': 63, '6M': 126, '1Y': 259 };
    const len = lens[args.find((a) => a in lens)] || 126;
    let syms = args.filter((a) => E.get(a));
    if (syms.length < 2) syms = E.defaults.corr.filter((s) => E.get(s));
    const rets = syms.map((s) => {
      const i = E.get(s);
      const c = i.history.map((b) => b.c).slice(-(len + 1));
      return i.additive ? c.slice(1).map((v, k) => v - c[k]) : logReturns(c);
    });
    const cell = (v) => {
      const a = Math.min(1, Math.abs(v));
      const bg = v >= 0 ? `color-mix(in oklab, var(--heat-up) ${Math.round(a * 85)}%, transparent)` : `color-mix(in oklab, var(--heat-down) ${Math.round(a * 85)}%, transparent)`;
      return `<td class="r corr" style="background:${bg}">${v.toFixed(2)}</td>`;
    };
    ctx.el.innerHTML = `<p class="note">Correlation of daily ${'returns'} over ${Object.keys(lens).find((k) => lens[k] === len)} (yields use changes). Click a name to load it.</p>
      <div class="tbl-wrap"><table class="tbl mtx"><thead><tr><th></th>${syms.map((s) => `<th class="r">${esc(s)}</th>`).join('')}</tr></thead><tbody>
      ${syms.map((s, i) => `<tr><th class="l">${secLink(E.get(s))}</th>${syms.map((_, j) => (i === j ? '<td class="r dim">1.00</td>' : cell(corr(rets[i], rets[j])))).join('')}</tr>`).join('')}
      </tbody></table></div>`;
  },
});

register({
  code: 'SCAT', aliases: ['RRG', 'RISKRET'], name: 'Risk vs return scatter', cat: 'Analytics',
  help: 'SCAT [<sector>|US|EU|ASIA] — 1Y return vs realized vol for equities',
  run(ctx) {
    const E = ctx.engine;
    const a = ctx.args.join(' ').toUpperCase();
    const sector = SECTORS.find((s) => s.toUpperCase().startsWith(a) && a);
    const set = E.equities.filter((i) => (!a ? true : sector ? i.sector === sector : i.region === a));
    const host = el('div', 'chart-host fill');
    ctx.el.appendChild(el('p', 'note', `${set.length} equities${sector ? ` in ${esc(sector)}` : a ? ` in ${esc(a)}` : ''} · hover a dot for its ticker`));
    ctx.el.appendChild(host);
    const chart = new XYChart(host);
    const by = new Map();
    for (const i of set) {
      const k = i.region;
      if (!by.has(k)) by.set(k, []);
      by.get(k).push({ x: i.realVol * 100, y: (i.last / i.history[0].c - 1) * 100, label: i.sym });
    }
    chart.setData({ series: [...by].map(([k, pts]) => ({ name: k, points: pts, labels: set.length < 25, r: 3.5 })), xFmt: (v) => `${v.toFixed(0)}%`, yFmt: (v) => `${v.toFixed(0)}%`, xLabel: 'Realized volatility (1Y)', yLabel: '1Y return', zeroLine: true });
    return { destroy: () => chart.destroy() };
  },
});

// ---- screener ----------------------------------------------------------------------------
// Point-and-click: pick a ready-made screen or set a minimum/maximum for any column, choose a
// sector or region, and tap a column header to sort. The typed form still works:
// SCRN pe<20 yld>2 sector=fin region=us sort=-chg

const hi52 = (i) => Math.max(...i.history.map((b) => b.h ?? b.c), i.high ?? i.last);
const rsiCache = new Map();
function rsiOf(i) {
  const key = `${i.sym}:${i.history.length}:${i.history[i.history.length - 1]?.t}`;
  let base = rsiCache.get(key);
  if (!base) {
    // Wilder's averages up to yesterday, so today's price only adds one step
    const c = i.history.map((b) => b.c);
    let g = 0;
    let l = 0;
    for (let k = 1; k < c.length; k++) {
      const d = c[k] - c[k - 1];
      if (k <= 14) {
        g += Math.max(d, 0) / 14;
        l += Math.max(-d, 0) / 14;
      } else {
        g = (g * 13 + Math.max(d, 0)) / 14;
        l = (l * 13 + Math.max(-d, 0)) / 14;
      }
    }
    base = { g, l, last: c[c.length - 1] };
    rsiCache.set(key, base);
  }
  const d = i.last - base.last;
  const g = (base.g * 13 + Math.max(d, 0)) / 14;
  const l = (base.l * 13 + Math.max(-d, 0)) / 14;
  return l === 0 ? 100 : 100 - 100 / (1 + g / l);
}
const finite = (v) => (Number.isFinite(v) ? v : null);

// [label, value(inst), decimals, help]
const FIELDS = {
  px: ['Price', (i) => i.last, 2, 'Last price'],
  chg: ['Today %', (i) => i.pct * 100, 2, 'Change today'],
  // the extra companies (i.light) have no daily history loaded: their 1Y and 52-week figures
  // come from Yahoo's quote, and RSI, beta and volatility appear once a company is opened
  ret: ['1Y %', (i) => (i.light ? i.chg52 : (i.last / i.history[0].c - 1) * 100), 1, 'Price change over the past year'],
  off: ['Off high %', (i) => (i.light ? (i.hi52 ? (i.last / Math.max(i.hi52, i.last) - 1) * 100 : null) : (i.last / hi52(i) - 1) * 100), 1, 'Distance below the 52-week high (0 = at the high)'],
  rsi: ['RSI', (i) => (i.light ? i.rsiNow ?? null : rsiOf(i)), 0, '14-day RSI: under 30 oversold, over 70 overbought'],
  pe: ['P/E', (i) => (i.eps > 0 ? i.last / i.eps : null), 1, 'Price / earnings (left out when earnings are negative)'],
  cap: ['Mkt cap B', (i) => (i.light ? i.marketCap : i.marketCap ?? i.shares * i.last) / 1e9, 1, 'Market value in billions'],
  yld: ['Div yld %', (i) => i.divYield, 2, 'Dividend yield'],
  beta: ['Beta', (i) => i.histBeta ?? null, 2, 'Moves with the market: 1 = same, under 1 = calmer'],
  vol: ['Vol %', (i) => (i.realVol == null ? null : i.realVol * 100), 0, 'Volatility: how much it swings in a year'],
  // Fair price: the median of several valuation models, loaded on demand with the ◎ Fair price button
  fair: ['Fair price', (i) => fairOf(i.sym, i.last).fair, 2, 'Median of several models of what one share is worth (DCF, Graham number, own-history P/E, EV/EBITDA, FCF yield; banks: Graham, P/E, P/B). An estimate from stated assumptions, not a fact.'],
  upside: ['Upside %', (i) => fairOf(i.sym, i.last).upside, 0, 'Fair price vs the price: + means the price is below the model estimate, − above. Only filled for stocks whose fair price has been loaded (◎ Fair price button).'],
};
const val = (i, f) => (i.light && !i.priced && f !== 'px' ? null : finite(FIELDS[f][1](i)));

const PRESETS = {
  all: ['All stocks', {}],
  value: ['Cheap (low P/E)', { max: { pe: 15 }, min: { cap: 5 }, sort: { field: 'pe', desc: false } }],
  dividend: ['High dividends', { min: { yld: 3 }, sort: { field: 'yld', desc: true } }],
  momentum: ['Strong trend', { min: { ret: 25, off: -8 }, sort: { field: 'ret', desc: true } }],
  oversold: ['Oversold (RSI)', { max: { rsi: 35 }, sort: { field: 'rsi', desc: false } }],
  winners: ['Today\'s winners', { sort: { field: 'chg', desc: true } }],
  losers: ['Today\'s losers', { sort: { field: 'chg', desc: false } }],
  calm: ['Low risk', { max: { vol: 25, beta: 0.9 }, sort: { field: 'vol', desc: false } }],
  giants: ['Giants (>$200B)', { min: { cap: 200 }, sort: { field: 'cap', desc: true } }],
};
const blank = () => ({ preset: 'all', sector: '', region: '', min: {}, max: {}, sort: { field: 'cap', desc: true } });

export function parseScreen(args) {
  const q = { ...blank(), preset: null };
  let any = false;
  for (const raw of args) {
    const a = raw.toLowerCase();
    let m = a.match(/^(sector|region)=(.+)$/);
    if (m) {
      q[m[1]] = m[2].replace(/_/g, ' ');
      any = true;
      continue;
    }
    m = a.match(/^sort=(-?)(\w+)$/);
    if (m && FIELDS[m[2]]) {
      q.sort = { field: m[2], desc: m[1] === '-' };
      any = true;
      continue;
    }
    m = a.match(/^(\w+)(<=|>=|<|>)(-?[\d.]+)$/);
    if (m && FIELDS[m[1]]) {
      q[m[2][0] === '<' ? 'max' : 'min'][m[1]] = Number(m[3]);
      any = true;
    }
    if (PRESETS[a]) return { ...blank(), ...PRESETS[a][1], min: { ...PRESETS[a][1].min }, max: { ...PRESETS[a][1].max }, preset: a };
  }
  return any ? q : null;
}

export function applyScreen(list, q) {
  return list.filter((i) => {
    if (q.sector && !i.sector.toLowerCase().startsWith(q.sector.toLowerCase())) return false;
    if (q.region && i.region.toLowerCase() !== q.region.toLowerCase()) return false;
    for (const [f, lo] of Object.entries(q.min)) if (lo != null && !(val(i, f) >= lo)) return false;
    for (const [f, hi] of Object.entries(q.max)) if (hi != null && !(val(i, f) <= hi)) return false;
    return true;
  });
}

register({
  code: 'SCRN', aliases: ['EQS', 'SCREEN', 'SCREENER'], name: 'Stock screener', cat: 'Equity',
  help: 'SCRN — pick a screen or set min/max filters; tap a column to sort. Typed: SCRN pe<20 yld>2 sector=fin sort=-chg',
  run(ctx) {
    const E = ctx.engine;
    const q = parseScreen(ctx.args) || { ...blank(), ...store('scrn', {}) };
    q.min ||= {};
    q.max ||= {};
    const persist = () => save('scrn', q);
    const list = () => (E.screenList ? E.screenList() : E.equities);
    const sectors = [...new Set(list().map((i) => i.sector))].filter((x) => x !== 'ETF').concat(E.equities.some((i) => i.etf) ? ['ETF'] : []).sort();
    const regions = [...new Set(list().map((i) => i.region))].sort();
    // the extra companies' prices: fetched now and refreshed every minute while the screener is open
    let more = null;
    const loadMore = () => E.moreQuotes?.().then((st) => {
      more = st;
      update();
    });
    loadMore();
    const moreTimer = E.moreQuotes ? setInterval(loadMore, 60e3) : null;
    // volatility, beta and RSI of the extra companies: worked out by the server in the background, polled until done
    let stats = null;
    let statsTimer = null;
    const loadStats = () => E.moreStats?.().then((st) => {
      stats = st;
      update();
      if (st.running) statsTimer = setTimeout(loadStats, 6e3);
    });
    loadStats();

    const bar = el('div', 'toolbar');
    const form = el('div', 'scrn-form');
    const info = el('div', 'qstrip scrn-info');
    // your own screens: the current filters saved under a name (kept in this browser / app, up to 20)
    const savedBar = el('div', 'toolbar scrn-saved');
    const nameBox = el('input', 'scrn-name');
    nameBox.placeholder = 'name this screen…';
    nameBox.maxLength = 24;
    const saveBtn = el('button', 'tb', '★ Save');
    saveBtn.title = 'Save the current filters and sorting under this name';
    const chips = el('span', 'scrn-chips');
    // Fair price: a model estimate per stock. It needs each company's filings, so it is loaded on demand for the 40 biggest stocks that pass the filters.
    let fairOn = E.mode === 'live' && store('scrn-fair', false);
    const fairBtn = el('button', 'tb', '');
    fairBtn.title = 'Load a model-based fair price for the 40 biggest stocks that pass the filters (median of several models). Takes a while: every company needs its financial statements.';
    const drawFair = () => {
      fairBtn.textContent = `◎ Fair price: ${fairOn ? 'on' : 'off'}`;
      fairBtn.classList.toggle('on', fairOn);
    };
    drawFair();
    const fairTried = new Set();
    let fairTimer = null;
    savedBar.append(nameBox, saveBtn, chips);
    if (E.mode === 'live') savedBar.append(fairBtn);
    fairBtn.addEventListener('click', () => {
      fairOn = !fairOn;
      save('scrn-fair', fairOn);
      drawFair();
      update();
    });
    const drawSaved = () => {
      const list = store('scrn-saved', []);
      chips.innerHTML = list.length
        ? list.map((s, i) => `<span class="scrn-chip"><button class="tb" data-saved="${i}" title="Apply this screen">${esc(s.name)}</button><button class="tb" data-del="${i}" title="Delete this saved screen" aria-label="Delete ${esc(s.name)}">×</button></span>`).join('')
        : '<span class="dim small">No saved screens yet: set filters, type a name and press Save.</span>';
    };
    ctx.el.append(bar, savedBar, form, info);
    // The filter boxes fold away (on phones by default) behind a button that counts the active ones.
    let open = store('scrn-open', window.innerWidth > 900);
    const active = () => Object.values(q.min).filter((v) => v != null).length + Object.values(q.max).filter((v) => v != null).length + (q.sector ? 1 : 0) + (q.region ? 1 : 0);
    const drawBar = () => {
      bar.innerHTML = Object.entries(PRESETS).map(([k, [label]]) => `<button class="tb ${q.preset === k ? 'on' : ''}" data-preset="${k}">${esc(label)}</button>`).join('') +
        `<span class="sep"></span><button class="tb ${open ? 'on' : ''}" data-toggle>Filters${active() ? ` (${active()})` : ''} ${open ? '▴' : '▾'}</button>`;
      form.hidden = !open;
    };
    const drawForm = () => {
      const opt = (list, cur) => list.map((x) => `<option value="${esc(x)}" ${x.toLowerCase() === String(cur).toLowerCase() ? 'selected' : ''}>${esc(x)}</option>`).join('');
      form.innerHTML = `<label class="wide">Sector <select data-sel="sector"><option value="">Any</option>${opt(sectors, q.sector)}</select></label>
        <label class="wide">Region <select data-sel="region"><option value="">Any</option>${opt(regions, q.region)}</select></label>` +
        Object.entries(FIELDS).filter(([k]) => k !== 'px' && k !== 'fair' && (k !== 'upside' || E.mode === 'live')).map(([k, [label, , , help]]) => `<label title="${esc(help)}">${esc(label)}
          <span><input type="number" inputmode="decimal" step="any" placeholder="min" data-min="${k}" value="${q.min[k] ?? ''}"><input type="number" inputmode="decimal" step="any" placeholder="max" data-max="${k}" value="${q.max[k] ?? ''}"></span></label>`).join('');
    };
    drawSaved();
    saveBtn.addEventListener('click', () => {
      const name = nameBox.value.trim();
      if (!name) return ctx.app.toast('Type a name for this screen first.');
      const list = store('scrn-saved', []).filter((s) => s.name.toLowerCase() !== name.toLowerCase());
      if (list.length >= 20) return ctx.app.toast('You can keep up to 20 saved screens: delete one first.');
      list.push({ name, q: { sector: q.sector || '', region: q.region || '', min: { ...q.min }, max: { ...q.max }, sort: { ...q.sort } } });
      save('scrn-saved', list);
      nameBox.value = '';
      drawSaved();
      ctx.app.toast(`Saved "${name}".`, 'ok');
    });
    nameBox.addEventListener('keydown', (e) => e.key === 'Enter' && saveBtn.click());
    chips.addEventListener('click', (e) => {
      const list = store('scrn-saved', []);
      const del = e.target.closest('[data-del]');
      if (del) {
        list.splice(+del.dataset.del, 1);
        save('scrn-saved', list);
        return drawSaved();
      }
      const b = e.target.closest('[data-saved]');
      const item = b && list[+b.dataset.saved];
      if (!item) return;
      Object.assign(q, blank(), { preset: null, sector: item.q.sector || '', region: item.q.region || '', min: { ...item.q.min }, max: { ...item.q.max }, sort: { ...item.q.sort } });
      persist();
      drawBar();
      drawForm();
      update();
    });
    bar.addEventListener('click', (e) => {
      if (e.target.closest('[data-toggle]')) {
        open = !open;
        save('scrn-open', open);
        drawBar();
        return;
      }
      const b = e.target.closest('[data-preset]');
      if (!b) return;
      const p = PRESETS[b.dataset.preset][1];
      Object.assign(q, blank(), { preset: b.dataset.preset, min: { ...p.min }, max: { ...p.max }, sort: { ...(p.sort || blank().sort) } });
      persist();
      drawBar();
      drawForm();
      update();
    });
    form.addEventListener('change', (e) => {
      const t = e.target;
      const n = t.value === '' ? null : Number(t.value);
      if (t.dataset.sel) q[t.dataset.sel] = t.value;
      if (t.dataset.min) q.min[t.dataset.min] = Number.isFinite(n) ? n : null;
      if (t.dataset.max) q.max[t.dataset.max] = Number.isFinite(n) ? n : null;
      q.preset = null;
      persist();
      drawBar();
      update();
    });

    const keys = ['chg', 'ret', 'off', 'rsi', 'pe', 'cap', 'yld', 'beta', 'vol', ...(E.mode === 'live' ? ['fair', 'upside'] : [])];
    const t = new LiveTable(ctx.el, [
      { label: 'Ticker', value: (i) => secLink(i), cls: 'l' },
      { label: 'Name', value: (i) => esc(i.name), cls: 'l dim name' },
      { label: 'Sector', value: (i) => esc(i.sector), cls: 'l dim scrn-sector' },
      { label: 'Last', value: (i) => px(i), cls: 'r', flash: (i) => i.last, sort: 'px' },
      ...keys.map((k) => ({ label: FIELDS[k][0], title: FIELDS[k][3], sort: k, value: (i) => (val(i, k) == null ? '<span class="dim">—</span>' : num(val(i, k), FIELDS[k][2])), cls: 'r', cellCls: k === 'chg' || k === 'ret' || k === 'off' || k === 'upside' ? (i) => dir(val(i, k)) : undefined })),
      { label: '', value: (i) => `<a href="#" class="tb bt-link" data-bt="${esc(i.sym)}" title="Backtest a trading rule on ${esc(i.sym)}">Test ›</a>`, cls: 'r' },
    ], { onRow: (k) => ctx.app.load(k) });
    const cols = t.cols;
    const ths = [...t.table.querySelectorAll('th')];
    ths.forEach((th, idx) => {
      if (!cols[idx].sort) return;
      th.classList.add('sortable');
      th.addEventListener('click', () => {
        const f = cols[idx].sort;
        q.sort = q.sort.field === f ? { field: f, desc: !q.sort.desc } : { field: f, desc: f !== 'pe' && f !== 'vol' && f !== 'beta' && f !== 'rsi' };
        persist();
        update();
      });
    });
    t.table.addEventListener('click', (e) => {
      const a = e.target.closest('[data-bt]');
      if (!a) return;
      e.preventDefault();
      ctx.app.run(`${a.dataset.bt} BT`, ctx.panel);
    });
    const update = () => {
      const f = q.sort.field;
      // stocks with no value for the sort column go last whichever way it's sorted
      const all = list();
      // fair price: the 40 biggest stocks that pass the filters (leaving the fair-price filters out, which can't match before it is loaded)
      let fairNote = '';
      if (fairOn) {
        const strip = (o) => { const c = { ...o }; delete c.upside; delete c.fair; return c; };
        const cand = applyScreen(all, { ...q, min: strip(q.min), max: strip(q.max) }).filter((i) => isStock(E, i)).sort((a, b) => (val(b, 'cap') ?? 0) - (val(a, 'cap') ?? 0)).slice(0, 40);
        let got = 0;
        for (const i of cand) {
          if (fairOf(i.sym, i.last).fair != null) got++;
          if (fairTried.has(i.sym)) continue;
          fairTried.add(i.sym);
          peek(E, i.sym, () => { clearTimeout(fairTimer); fairTimer = setTimeout(update, 500); });
        }
        fairNote = ` · fair price: ${got} of ${cand.length} loaded (the ${cand.length < 40 ? '' : '40 biggest '}stocks passing the filters; median of several models; "—" = no model had its inputs)`;
      }
      const rows = applyScreen(all, q).sort((a, b) => {
        const x = val(a, f);
        const y = val(b, f);
        if (x == null || y == null) return (x == null) - (y == null);
        return q.sort.desc ? y - x : x - y;
      });
      ths.forEach((th, idx) => {
        const on = cols[idx].sort === f;
        th.classList.toggle('sorted', on);
        th.textContent = cols[idx].label + (on ? (q.sort.desc ? ' ↓' : ' ↑') : '');
      });
      const loading = E.moreQuotes && !more ? ` · loading prices for ${all.length - E.equities.length} more companies…` : more?.error ? ` · couldn't load the extra companies' prices (${esc(more.error)})` : '';
      const sloading = E.moreStats && stats?.running ? ` · working out Vol %, Beta and RSI for the extra companies (${stats.done} of ${stats.total})…` : E.moreStats && stats?.error ? ` · couldn't load Vol %, Beta and RSI for the extra companies (${esc(stats.error)})` : '';
      info.innerHTML = `<b>${rows.length} of ${all.length}</b><span class="dim">match${loading}${sloading}${fairNote} · tap a column to sort · <i>Test</i> = backtest</span>`;
      // a long list only renders its first 300 rows (sorting and filtering still use all of them)
      t.set(rows.slice(0, 300).map((i) => Object.assign(i, { key: i.sym, rowCls: '' })));
      if (rows.length > 300) info.insertAdjacentHTML('beforeend', '<span class="dim"> · showing the top 300: narrow it down with a screen or filters</span>');
    };
    drawBar();
    drawForm();
    update();
    return { update, every: 2, destroy: () => { clearInterval(moreTimer); clearTimeout(statsTimer); clearTimeout(fairTimer); } };
  },
});

// ---- portfolio & trading -----------------------------------------------------------------


// Five paper portfolios per data mode. Portfolio 1 keeps the original storage key, so existing books carry on.
export const PORTFOLIOS = 5;
let bookRev = 0; // bumped on every change, so open PORT screens redraw straight away
const bookKey = (E, n) => (n === 1 ? `book:${E.mode}` : `book:${E.mode}:${n}`);
export function activeBook(E) {
  const n = Number(store(`book-active:${E.mode}`, 1));
  return n >= 1 && n <= PORTFOLIOS ? n : 1;
}
export const setActiveBook = (E, n) => { bookRev++; save(`book-active:${E.mode}`, n); };
export const bookName = (E, n) => store(`book-names:${E.mode}`, {})[n] || `Portfolio ${n}`;
export function renameBook(E, n, name) {
  const all = store(`book-names:${E.mode}`, {});
  if (name.trim()) all[n] = name.trim().slice(0, 18);
  else delete all[n];
  save(`book-names:${E.mode}`, all);
  bookRev++;
}
export const resetBook = (E, n) => { bookRev++; save(bookKey(E, n), null); };

/** The book of portfolio `n` (default: the one currently selected in PORT). */
export function loadBook(E, n = activeBook(E)) {
  const b = store(bookKey(E, n), null);
  if (b) return b;
  const seed = { cash: 250000, positions: {}, trades: [] };
  // Portfolio 1 starts with positions bought 60 trading days ago, plus cash; 2 to 5 start with the same cash and nothing else.
  if (n === 1) {
    for (const [s, q] of Object.entries(E.defaults.book)) {
      const i = E.get(s);
      if (i) seed.positions[s] = { q, cost: i.history[Math.max(0, i.history.length - 60)].c };
    }
  }
  save(bookKey(E, n), seed);
  return seed;
}

export function trade(E, side, sym, qty, n = activeBook(E)) {
  const i = E.get(sym);
  if (!i) return `Unknown security ${sym}`;
  if (i.cls === 'BOND' || i.cls === 'IDX') return `${sym} is not tradable here (${i.cls === 'BOND' ? 'yield' : 'index'})`;
  if (!(qty > 0)) return 'Quantity must be positive';
  const b = loadBook(E, n);
  const p = side > 0 ? i.ask : i.bid;
  const fx = fxToUsd(E, i.ccy);
  const cost = p * qty * fx;
  if (side > 0 && cost > b.cash) return `Not enough cash: need ${big(cost)} USD, have ${big(b.cash)}`;
  const pos = b.positions[sym] || { q: 0, cost: 0 };
  const q0 = pos.q;
  const newQ = pos.q + side * qty;
  // Short selling (paper): stocks and ETFs only, and the total value of all shorts may not exceed
  // the portfolio's net value, so a short book can't run away.
  if (side < 0 && newQ < 0) {
    if (i.cls !== 'EQ') return `Short selling is for stocks and ETFs only (you hold ${pos.q} ${sym})`;
    const nav0 = b.cash + Object.entries(b.positions).reduce((a, [s2, q2]) => a + q2.q * (E.get(s2)?.last ?? 0) * fxToUsd(E, E.get(s2)?.ccy), 0);
    const shorts = Object.entries(b.positions).filter(([s2, q2]) => s2 !== sym && q2.q < 0).reduce((a, [s2, q2]) => a + -q2.q * E.get(s2).last * fxToUsd(E, E.get(s2).ccy), 0) + -newQ * i.last * fx;
    if (shorts > nav0) return `Short limit: all short positions together may not exceed the portfolio's net value (${big(nav0)} USD); this would make them ${big(shorts)} USD`;
  }
  // average price: adding to a position averages; reducing keeps it; flipping long to short (or back) restarts it
  if (pos.q === 0 || pos.q * newQ < 0) pos.cost = p;
  else if (Math.sign(pos.q) === side) pos.cost = (pos.cost * Math.abs(pos.q) + p * qty) / Math.abs(newQ);
  pos.q = newQ;
  b.cash -= side * cost;
  if (pos.q === 0) delete b.positions[sym];
  else b.positions[sym] = pos;
  b.trades.unshift({ t: E.timeLabel(), d: E.date, side: side > 0 ? (q0 < 0 ? 'COVER' : 'BUY') : newQ < 0 ? 'SHORT' : 'SELL', sym, qty, p });
  b.trades = b.trades.slice(0, 200);
  save(bookKey(E, n), b);
  bookRev++;
  return `${side > 0 ? (q0 < 0 ? 'Covered' : 'Bought') : newQ < 0 ? 'Sold short' : 'Sold'} ${qty.toLocaleString('en-US')} ${sym} @ ${num(p, i.dp)} (${bookName(E, n)})`;
}

export function fxToUsd(E, ccy) {
  if (ccy === 'USD') return 1;
  const d = E.get(`${ccy}USD`);
  if (d) return d.last;
  const iv = E.get(`USD${ccy}`);
  return iv ? 1 / iv.last : 1;
}

const PORT_RANGES = [['1M', 21], ['3M', 63], ['6M', 126], ['1Y', 252]];

register({
  code: 'PORT', aliases: ['PRTU', 'PF', 'POS'], name: 'Portfolio & P&L', cat: 'Trading',
  help: 'PORT [1-5] · five paper portfolios to test strategies side by side · BUY <sym> <qty> [P1-P5] / SELL <sym> <qty> [P1-P5] (selling more than you hold opens a short) · PORT RESET [ALL]',
  run(ctx) {
    const E = ctx.engine;
    const N = PORTFOLIOS;
    const first = (ctx.args[0] || '').toUpperCase();
    if (first === 'RESET') {
      if ((ctx.args[1] || '').toUpperCase() === 'ALL') {
        for (let k = 1; k <= N; k++) resetBook(E, k);
        save(`book-names:${E.mode}`, {});
        ctx.app.toast('All five portfolios reset');
      } else {
        resetBook(E, activeBook(E));
        ctx.app.toast(`${bookName(E, activeBook(E))} reset${activeBook(E) === 1 ? ' to the starting book' : ' to cash only'}`);
      }
    } else if (/^P?[1-5]$/.test(first)) setActiveBook(E, Number(first.slice(-1)));
    const ui = { range: '3M', bench: false, all: false, ...store('port:ui', {}) };
    if (!PORT_RANGES.some(([r]) => r === ui.range)) ui.range = '3M';
    const benchSym = E.get(E.defaults.bench) ? E.defaults.bench : E.defaults.sec;
    const benchName = E.mode === 'live' ? 'S&P 500' : 'simulated index';
    const colorOf = (k) => getComputedStyle(host).getPropertyValue(k === 'bench' ? '--chart-text' : `--s${k}`).trim() || '#aaa';

    const tabs = el('div', 'toolbar port-tabs');
    const bar = el('div', 'toolbar');
    const host = el('div', 'chart-host port-chart');
    const note = el('p', 'note');
    const board = el('div', 'tbl-wrap bt-trades');
    const head = el('div', 'port-head');
    ctx.el.append(tabs, bar, host, note, board, head);
    const chart = new XYChart(host);
    const t = new LiveTable(ctx.el, [
      { label: 'Ticker', value: (r) => secLink(r.i), cls: 'l' },
      { label: 'Qty', value: (r) => (r.q < 0 ? `${r.q.toLocaleString('en-US')} <span class="tag">short</span>` : r.q.toLocaleString('en-US')), cls: 'r' },
      { label: 'Avg cost', value: (r) => num(r.cost, r.i.dp), cls: 'r dim' },
      { label: 'Last', value: (r) => px(r.i), cls: 'r', flash: (r) => r.i.last },
      { label: 'Chg', value: (r) => chgText(r.i), cls: 'r', cellCls: (r) => dir(r.i.chg) },
      { label: 'Value USD', value: (r) => num(r.mv, 0), cls: 'r' },
      { label: 'Weight', value: (r) => `${num(r.w * 100, 1)}%`, cls: 'r dim' },
      { label: 'Day P&L', value: (r) => signed(r.day, 0), cls: 'r', cellCls: (r) => dir(r.day) },
      { label: 'Total P&L', value: (r) => signed(r.tot, 0), cls: 'r', cellCls: (r) => dir(r.tot) },
      { label: 'Return', value: (r) => pct(r.tot / (r.cost * Math.abs(r.q) * r.fx), 1), cls: 'r', cellCls: (r) => dir(r.tot) },
    ], { onRow: (k) => ctx.app.load(k) });
    const trades = el('div', 'pane', '<h3>Blotter</h3><div class="blotter"></div>');
    ctx.el.appendChild(trades);
    const bl = trades.querySelector('.blotter');

    // ---- per-portfolio numbers -------------------------------------------------------------
    const stats = (n) => {
      const b = loadBook(E, n);
      const rows = Object.entries(b.positions).map(([s, p]) => {
        const i = E.get(s);
        if (!i) return null;
        const fx = fxToUsd(E, i.ccy);
        return { key: s, i, q: p.q, cost: p.cost, fx, mv: i.last * p.q * fx, day: (i.last - i.prevClose) * p.q * fx, tot: (i.last - p.cost) * p.q * fx };
      }).filter(Boolean);
      const inv = rows.reduce((a, r) => a + r.mv, 0);
      const nav = inv + b.cash;
      rows.forEach((r) => (r.w = r.mv / nav));
      rows.sort((a, z) => z.mv - a.mv);
      return { n, b, rows, inv, nav, day: rows.reduce((a, r) => a + r.day, 0), tot: rows.reduce((a, r) => a + r.tot, 0) };
    };
    const history = (st, dates) => {
      const bars = new Map();
      const syms = new Set([...Object.keys(st.b.positions), ...st.b.trades.map((x) => x.sym)]);
      for (const s of syms) bars.set(s, E.daily(s));
      return navSeries(st.b, bars, (s) => fxToUsd(E, E.get(s)?.ccy || 'USD'), (s) => E.get(s)?.last || 0, dates);
    };
    let lastDraw = 0;
    let seenRev = -1;
    const perf = () => {
      const days = PORT_RANGES.find(([r]) => r === ui.range)[1];
      const bb = E.daily(benchSym).filter((x) => x.c > 0);
      const slice = bb.slice(-(days + 1));
      const dates = slice.map((x) => x.t);
      const all = [];
      for (let k = 1; k <= N; k++) {
        const st = stats(k);
        all.push({ ...st, nav_s: history(st, dates) });
      }
      return { dates, bench: slice.map((x) => x.c), all };
    };
    const ret = (vs) => (vs.length > 1 && vs[0] > 0 ? vs[vs.length - 1] / vs[0] - 1 : null);

    const drawTabs = (all) => {
      const act = activeBook(E);
      tabs.innerHTML = all.map((s) => {
        const r = ret(s.nav_s);
        const used = s.b.trades.length || Object.keys(s.b.positions).length;
        return `<button class="tb ${s.n === act ? 'on' : ''}" data-p="${s.n}" title="${esc(bookName(E, s.n))}"><i class="swatch" style="background:${colorOf(s.n)}"></i>${s.n} · ${esc(bookName(E, s.n))}${used && r != null ? ` <span class="${dir(r)}">${r >= 0 ? '+' : ''}${num(r * 100, 1)}%</span>` : ''}</button>`;
      }).join('');
    };
    const drawBar = () => {
      const act = activeBook(E);
      bar.innerHTML = `<span class="dim small">Performance</span> ${PORT_RANGES.map(([r]) => `<button class="tb ${ui.range === r ? 'on' : ''}" data-r="${r}">${r}</button>`).join('')}<span class="sep"></span>` +
        `<button class="tb ${ui.bench ? 'on' : ''}" data-t="bench" title="Draw the ${benchName} on the chart, from the same start, to compare">vs ${benchName}</button>` +
        `<button class="tb ${ui.all ? 'on' : ''}" data-t="all" title="Chart all five portfolios together">All 5 portfolios</button><span class="sep"></span>` +
        `<input class="port-name" data-name maxlength="18" value="${esc(store(`book-names:${E.mode}`, {})[act] || '')}" placeholder="Name portfolio ${act}" aria-label="Portfolio name"> ` +
        `<button class="tb" data-t="reset" title="Clear this portfolio: ${act === 1 ? 'back to the starting book' : 'back to cash only'}">Reset ${act}</button>`;
    };
    const drawChart = (d) => {
      const act = activeBook(E);
      const bench = d.bench.map((c) => (d.bench[0] > 0 ? (c / d.bench[0] - 1) * 100 : 0));
      const line = (vs, i0 = 0) => vs.map((v, i) => ({ x: i, y: vs[0] > 0 ? (v / vs[0] - 1) * 100 : 0 })).slice(i0);
      const series = [];
      for (const s of d.all) {
        if (!ui.all && s.n !== act) continue;
        series.push({ name: `${s.n} ${bookName(E, s.n)}`, line: true, dots: false, width: s.n === act ? 2.4 : 1.4, color: colorOf(s.n), points: line(s.nav_s) });
      }
      if (ui.bench) series.push({ name: benchName, line: true, dots: false, width: 1.6, dash: [5, 3], color: colorOf('bench'), points: bench.map((y, i) => ({ x: i, y })) });
      const long = d.dates.length > 100;
      chart.setData({
        series, zeroLine: true, xFmt: (v) => { const x = d.dates[Math.max(0, Math.min(d.dates.length - 1, Math.round(v)))] || ''; return long ? x.slice(0, 7) : x.slice(5); },
        yFmt: (v) => `${v > 0 ? '+' : ''}${num(v, 1)}%`, xLabel: '', yLabel: `Return since ${d.dates[0] || ''}`,
      });
      const a = d.all.find((s) => s.n === act);
      const simNote = E.mode !== 'live' ? 'The simulation draws new prices every day, so this chart only means something with real data (<kbd>MODE LIVE</kbd>). ' : '';
      const cap = a.b.trades.length >= 200 ? ' Only the latest 200 trades are kept, so very old history may be off.' : '';
      note.innerHTML = `${simNote}Price changes only: no dividends, no fees, today's exchange rate for foreign stocks. The chart is rebuilt from your trades and the daily closes; the starting book is treated as held for the whole period, and a stock you bought today shows as flat until today. Test different strategies side by side: <kbd>BUY AAPL 100 P2</kbd> puts the trade into portfolio 2.${cap}`;
    };
    const drawBoard = (d) => {
      const act = activeBook(E);
      const br = ret(d.bench);
      const rows = d.all.map((s) => {
        const r = ret(s.nav_s);
        const dd = maxDrawdown(s.nav_s);
        const used = s.b.trades.length || Object.keys(s.b.positions).length;
        return `<tr class="${s.n === act ? 'on' : ''}" data-p="${s.n}"><td class="l"><i class="swatch" style="background:${colorOf(s.n)}"></i>${s.n} ${esc(bookName(E, s.n))}</td><td class="r">${num(s.nav, 0)}</td><td class="r ${dir(r)}">${used && r != null ? `${r >= 0 ? '+' : ''}${num(r * 100, 2)}%` : '—'}</td><td class="r ${r != null && br != null ? dir(r - br) : ''}">${used && r != null && br != null ? `${r - br >= 0 ? '+' : ''}${num((r - br) * 100, 2)} pts` : '—'}</td><td class="r ${dir(s.day)}">${signed(s.day, 0)}</td><td class="r down">${used ? `${num(dd * 100, 1)}%` : '—'}</td><td class="r dim">${s.rows.length}</td><td class="r dim">${s.nav ? num((s.b.cash / s.nav) * 100, 0) : '—'}%</td><td class="r dim">${s.b.trades.length}</td></tr>`;
      }).join('');
      const bd = maxDrawdown(d.bench);
      board.innerHTML = `<table class="tbl port-board"><thead><tr>${['Portfolio', 'Value USD', `Return ${ui.range}`, `vs ${benchName}`, 'Day P&L', 'Worst fall', 'Positions', 'Cash', 'Trades'].map((c, i) => `<th class="${i ? 'r' : 'l'}">${c}</th>`).join('')}</tr></thead><tbody>${rows}<tr class="dim"><td class="l"><i class="swatch" style="background:${colorOf('bench')}"></i>${benchName}</td><td class="r">—</td><td class="r ${dir(br)}">${br == null ? '—' : `${br >= 0 ? '+' : ''}${num(br * 100, 2)}%`}</td><td class="r">—</td><td class="r">—</td><td class="r down">${num(bd * 100, 1)}%</td><td class="r">—</td><td class="r">—</td><td class="r">—</td></tr></tbody></table>`;
    };
    const drawActive = (st) => {
      const b = st.b;
      head.innerHTML = [['NAV', num(st.nav, 0)], ['Invested', num(st.inv, 0)], ['Cash', num(b.cash, 0)], ['Day P&L', signed(st.day, 0), dir(st.day)], ['Day %', pct(st.day / (st.nav - st.day)), dir(st.day)], ['Unrealized', signed(st.tot, 0), dir(st.tot)]]
        .map(([k, v, c = '']) => `<div><span class="dim">${k}</span><b class="${c}">${v}</b></div>`).join('') + `<div><span class="dim">Showing</span><b>${esc(bookName(E, st.n))}</b></div>`;
      t.set(st.rows);
      bl.innerHTML = b.trades.length ? `<table class="tbl"><tbody>${b.trades.slice(0, 12).map((x) => `<tr><td class="l dim">${x.d.slice(5)} ${x.t}</td><td class="l ${['BUY', 'COVER'].includes(x.side) ? 'up' : 'down'}">${x.side}</td><td class="r">${x.qty.toLocaleString('en-US')}</td><td class="l">${esc(x.sym)}</td><td class="r">${num(x.p, 2)}</td></tr>`).join('')}</tbody></table>` : `<p class="note">No trades in ${esc(bookName(E, st.n))} yet. Type <kbd>BUY ${esc(E.defaults.sec)} 100${st.n > 1 ? ` P${st.n}` : ''}</kbd> in the command line.</p>`;
    };
    const update = (force = false) => {
      const now = Date.now();
      const act = activeBook(E);
      if (force || seenRev !== bookRev || now - lastDraw > 4000) {
        lastDraw = now;
        seenRev = bookRev;
        const d = perf();
        drawTabs(d.all);
        drawChart(d);
        drawBoard(d);
        drawActive(d.all.find((s) => s.n === act));
      } else drawActive(stats(act)); // quotes tick every second; the chart and the scoreboard refresh a bit slower
    };
    const select = (n) => { setActiveBook(E, n); drawBar(); update(true); };
    tabs.addEventListener('click', (e) => { const b = e.target.closest('[data-p]'); if (b) select(Number(b.dataset.p)); });
    board.addEventListener('click', (e) => { const r = e.target.closest('tr[data-p]'); if (r) select(Number(r.dataset.p)); });
    let armed = 0;
    bar.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.r) ui.range = b.dataset.r;
      else if (b.dataset.t === 'bench') ui.bench = !ui.bench;
      else if (b.dataset.t === 'all') ui.all = !ui.all;
      else if (b.dataset.t === 'reset') {
        // two clicks, so a stray tap does not wipe a portfolio
        if (Date.now() - armed > 4000) { armed = Date.now(); b.textContent = 'Click again to reset'; return; }
        resetBook(E, activeBook(E));
        ctx.app.toast(`${bookName(E, activeBook(E))} reset`);
      }
      save('port:ui', ui);
      drawBar();
      update(true);
    });
    bar.addEventListener('change', (e) => {
      if (!e.target.matches('[data-name]')) return;
      renameBook(E, activeBook(E), e.target.value);
      drawBar();
      update(true);
    });
    drawBar();
    update(true);
    return { update: () => update(false), destroy: () => chart.destroy() };
  },
});

// ---- price alerts ---------------------------------------------------------------------------
// Kept in the browser's (or the phone app's) storage. On real data a triggered alert also shows
// a system notification (src/notify.js); in the phone app the pending alerts are handed to the
// app's native side, which checks them about every 15 minutes while Meridian is closed.

const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
function loadAlerts() {
  const list = store('alerts', []);
  let changed = false;
  for (const x of list) {
    if (!x.id) {
      x.id = newId();
      changed = true;
    }
  }
  if (changed) save('alerts', list);
  return list;
}
// Official end-of-day series (Treasury/ECB) have no Yahoo price to check in the background.
const backgroundable = (i) => !!(i && i.ysym && !i.eod);
function saveAlerts(list, E) {
  save('alerts', list);
  if (E.mode !== 'live') return;
  const rows = list.filter((x) => !x.hit && x.kind !== 'day').map((x) => [x, E.get(x.sym)]).filter(([, i]) => backgroundable(i))
    .map(([x, i]) => ({ id: x.id, sym: x.sym, y: i.ysym, op: x.op, v: x.v, dp: i.dp, s10: i.cls === 'BOND' }));
  notify.syncAlerts(rows);
}
// Percent alerts (kind): 'rel' = up or down X% from the price when set (stored as an ordinary price level, so the
// phone can watch it while closed); 'high' = falls X% from the highest price since set (a trailing level that
// follows new highs while Meridian is open); 'day' = moves X% in one day (only while Meridian is open).
export const pctOk = (i) => !!i && i.cls !== 'BOND' && !i.additive && Number.isFinite(i.last);
const fx = (v, dp) => num(v, dp);
const pp = (x) => num(x.pct * 100, (x.pct * 100) % 1 ? 1 : 0);
export function condText(x, i) {
  const dp = i?.dp ?? 2;
  if (x.kind === 'rel') return `${x.op === '>' ? '+' : '−'}${pp(x)}% from ${fx(x.ref, dp)} (${x.op} ${fx(x.v, dp)})`;
  if (x.kind === 'high') return `falls ${pp(x)}% from its high ${fx(x.peak, dp)} (below ${fx(x.v, dp)})`;
  if (x.kind === 'day') return `moves ${x.dir === 'up' ? '+' : x.dir === 'down' ? '−' : '±'}${pp(x)}% in one day`;
  return `${x.op} ${fx(x.v, dp)}`;
}
const alertReached = (x, i) => {
  if (x.kind === 'day') {
    const d = i.pct;
    if (!Number.isFinite(d)) return false;
    return x.dir === 'up' ? d >= x.pct : x.dir === 'down' ? d <= -x.pct : Math.abs(d) >= x.pct;
  }
  return (x.op === '>' && i.last > x.v) || (x.op === '<' && i.last < x.v);
};
/** spec { kind: 'rel'|'high'|'day', pct (fraction), dir: 'up'|'down'|'any' } -> an alert object, or a string saying why not. */
export function buildAlert(i, spec) {
  if (!pctOk(i)) return `Percent alerts don't work for ${i?.sym || 'this'} (yields and rates aren't priced in percent).`;
  const { kind, pct } = spec;
  if (!(pct >= 0.001 && pct <= (kind === 'rel' && spec.dir === 'up' ? 5 : 0.99))) return 'Use a percentage between 0.1% and 99% (up to 500% for a rise).';
  if (kind === 'rel') {
    const up = spec.dir === 'up';
    return { sym: i.sym, kind, pct, ref: i.last, op: up ? '>' : '<', v: i.last * (up ? 1 + pct : 1 - pct) };
  }
  if (kind === 'high') {
    const peak = Math.max(hiLoOf(i)?.hi ?? 0, i.last);
    const v = peak * (1 - pct);
    if (i.last <= v) return `${i.sym} is already ${num((1 - i.last / peak) * 100, 1)}% below its high (${fx(peak, i.dp)}), so an alert at ${num(pct * 100, 1)}% would fire at once. Pick a bigger percentage, or use a price alert.`;
    return { sym: i.sym, kind, pct, peak, op: '<', v };
  }
  if (kind === 'day') return { sym: i.sym, kind, pct, dir: spec.dir || 'any', op: spec.dir === 'down' ? '<' : '>', v: null };
  return 'Unknown alert type.';
}
/** Add an alert object (from buildAlert, or { sym, op, v }) unless the same one is already waiting. Returns true if added. */
export function createAlert(E, obj) {
  const list = loadAlerts();
  if (list.some((x) => !x.hit && x.sym === obj.sym && (x.kind || 'abs') === (obj.kind || 'abs') && x.op === obj.op && Math.abs((x.v ?? 0) - (obj.v ?? 0)) < 1e-9 && x.pct === obj.pct && x.dir === obj.dir)) return false;
  list.push({ id: newId(), hit: false, ...obj });
  saveAlerts(list, E);
  return true;
}
const stamp = (ts) => new Date(ts).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Phone: alerts the app triggered while Meridian was closed. Marks them and says so; also re-syncs. */
export function collectBackgroundAlerts(E, toast) {
  if (E.mode !== 'live' || !notify.hasBackground()) return;
  const list = loadAlerts();
  for (const f of notify.takeFired()) {
    const x = list.find((a) => a.id === f.id);
    if (!x || x.hit) continue;
    const i = E.get(x.sym);
    x.hit = true;
    x.bg = true;
    x.hitTs = f.at;
    x.hitAt = stamp(f.at);
    x.hitPx = f.price;
    toast(`ALERT while Meridian was closed: ${x.sym} ${condText(x, i)} — price ${num(f.price, i?.dp ?? 2)} at ${x.hitAt}`, 'alert');
  }
  saveAlerts(list, E);
}

// The line above the alert list: whether a triggered alert also reaches you outside Meridian.
function notifyLine(E) {
  if (E.mode !== 'live') return 'Simulated data: alerts show inside Meridian only.';
  const p = notify.permission();
  const phone = notify.onPhone();
  if (p === 'old-app') return `Notifications on the phone need the newer Meridian app. <a href="${notify.APP_PAGE}" target="_blank" rel="noopener noreferrer">Get it here</a> (see <kbd>STATUS</kbd>).`;
  if (p === 'unsupported') return 'This browser can’t show notifications: alerts show inside Meridian only.';
  if (p === 'ask') return `<button class="tb" data-notify="ask">Turn on notifications</button> so an alert also reaches you ${phone ? 'when Meridian is closed' : 'when this window is minimised or behind other windows'}.`;
  if (p === 'denied') return phone
    ? 'Notifications are switched off for Meridian in the phone’s settings. <button class="tb" data-notify="settings">Open settings</button>'
    : 'Notifications are blocked for Meridian in the browser (site permissions for this page › Notifications › Allow), so alerts show inside Meridian only.';
  if (phone) {
    const a = notify.appInfo()?.alerts;
    return `Phone notifications: on. While Meridian is closed the phone checks about every 15 minutes (later when it is in deep sleep).${a?.lastCheck ? ` Last background check: ${stamp(a.lastCheck)} — ${esc(a.lastResult || '')}.` : ' No background check has run yet.'} <button class="tb" data-notify="test">Send a test</button>`;
  }
  return 'Notifications: on. They appear while this Meridian window is open, also minimised; not after you close it. <button class="tb" data-notify="test">Send a test</button>';
}

register({
  code: 'ALRT', aliases: ['ALERT', 'ALERTS'], name: 'Price alerts', cat: 'Trading',
  help: 'ALRT <ticker> > <price> · ALRT <ticker> < <price> · ALRT <ticker> -8% HIGH (falls 8% from its high) · ALRT <ticker> +5% (from now) · ALRT <ticker> DAY -3% (one-day move) · ALRT DEL <n>',
  run(ctx) {
    const E = ctx.engine;
    const a = ctx.args.map((x) => x.toUpperCase());
    let list = loadAlerts();
    const afterAdd = () => {
      // the first alert is the moment to ask (asking needs a key press or tap, which this is)
      if (E.mode === 'live' && notify.permission() === 'ask') notify.request().then(() => update());
    };
    const add = (sym, op, v) => {
      list.push({ id: newId(), sym, op, v, hit: false });
      saveAlerts(list, E);
      ctx.app.toast(`Alert set: ${sym} ${op} ${v}`);
      afterAdd();
    };
    const addPct = (i, spec) => {
      const al = buildAlert(i, spec);
      if (typeof al === 'string') return ctx.app.toast(al, 'err');
      list = loadAlerts();
      list.push({ id: newId(), hit: false, ...al });
      saveAlerts(list, E);
      ctx.app.toast(`Alert set: ${i.sym} ${condText(al, i)}${al.kind === 'day' ? ' (checked while Meridian is open)' : ''}`);
      afterAdd();
    };
    const OPS = { '>': '>', '<': '<', ABOVE: '>', OVER: '>', BELOW: '<', UNDER: '<' };
    const NUM = /^([+\-−]?)(\d+(?:\.\d+)?)(%?)$/;
    const rest = a.slice(1);
    const kw = rest.find((t) => ['HIGH', 'PEAK', 'TRAIL', 'DAY', 'TODAY'].includes(t));
    const numTok = rest.map((t) => NUM.exec(t)).find(Boolean);
    if (a[0] === 'DEL' && a[1]) {
      list.splice(Number(a[1]) - 1, 1);
      saveAlerts(list, E);
    } else if (a.length >= 3 && E.get(a[0]) && OPS[a[1]] && a[2] !== '' && Number.isFinite(Number(a[2]))) {
      add(E.get(a[0]).sym, OPS[a[1]], Number(a[2]));
    } else if (a.length >= 2 && E.get(a[0]) && numTok && (numTok[3] || kw)) {
      // percent alerts: ALRT AAPL -8% HIGH · ALRT AAPL +5% · ALRT AAPL DAY -3%
      const sign = numTok[1] === '-' || numTok[1] === '−' ? -1 : numTok[1] === '+' ? 1 : 0;
      const pct = Number(numTok[2]) / 100;
      const i = E.get(a[0]);
      if (['HIGH', 'PEAK', 'TRAIL'].includes(kw)) addPct(i, { kind: 'high', pct });
      else if (kw) addPct(i, { kind: 'day', pct, dir: sign > 0 ? 'up' : sign < 0 ? 'down' : 'any' });
      else if (sign === 0) ctx.app.toast(`Say which way: ALRT ${i.sym} +${numTok[2]}% (rises) or -${numTok[2]}% (falls), or add HIGH (falls from the high) or DAY (one-day move).`, 'err');
      else addPct(i, { kind: 'rel', pct, dir: sign > 0 ? 'up' : 'down' });
    } else if (a.length >= 2 && E.get(a[0])) {
      const m = a.slice(1).join('').match(/^([<>])(-?[\d.]+)$/);
      if (m && Number.isFinite(Number(m[2]))) add(E.get(a[0]).sym, m[1], Number(m[2]));
    }
    const info = el('p', 'note alrt-note');
    const form = el('div', 'val-add alrt-form');
    const defSym = ctx.app.panels.find((q) => q.sec && q.sec.cls === 'EQ')?.sec.sym || E.defaults.sec;
    form.innerHTML = `<b>New alert</b> <input data-f="sym" value="${esc(defSym)}" size="8" maxlength="12" aria-label="Ticker" style="text-transform:uppercase">
      <select data-f="kind" aria-label="Alert type"><option value="high|">falls from its high by</option><option value="rel|up">rises from now by</option><option value="rel|down">falls from now by</option><option value="day|any">moves in one day, either way, by</option><option value="day|up">rises in one day by</option><option value="day|down">falls in one day by</option><option value="abs|>">price goes above</option><option value="abs|<">price goes below</option></select>
      <input data-f="v" type="number" step="any" value="8" size="6" inputmode="decimal" aria-label="Value"> <span data-unit>%</span> <button class="tb" data-addalert>Set alert</button>`;
    const syncUnit = () => { form.querySelector('[data-unit]').textContent = form.querySelector('[data-f=kind]').value.startsWith('abs') ? 'price' : '%'; };
    form.addEventListener('change', (e) => { if (e.target.dataset.f === 'kind') syncUnit(); });
    form.addEventListener('click', (e) => {
      if (!e.target.closest('[data-addalert]')) return;
      const q = (k) => form.querySelector(`[data-f=${k}]`).value.trim();
      const i = E.get(q('sym').toUpperCase());
      const [kind, dir] = q('kind').split('|');
      const n = Number(q('v'));
      if (!i) return ctx.app.toast(`I don't know "${q('sym').toUpperCase()}". Use a ticker Meridian has (type it in the command line once to add it).`, 'err');
      if (!(n > 0)) return ctx.app.toast('Enter a number above zero.', 'err');
      if (kind === 'abs') add(i.sym, dir, n);
      else addPct(i, { kind, pct: n / 100, dir });
      update();
    });
    const host = el('div');
    ctx.el.append(info, form, host);
    let shown = '';
    const update = () => {
      list = store('alerts', []);
      const line = notifyLine(E);
      if (line !== shown) info.innerHTML = shown = line; // only when it changes, so its buttons stay clickable
      host.innerHTML = list.length ? `<div class="tbl-wrap"><table class="tbl"><thead><tr><th class="r">#</th><th class="l">Ticker</th><th class="l">Condition</th><th class="r">Last</th><th class="r">Distance</th><th class="l">Status</th></tr></thead><tbody>
        ${list.map((x, k) => {
          const i = E.get(x.sym);
          if (!i) return `<tr><td class="r dim">${k + 1}</td><td class="l">${esc(x.sym)}</td><td class="l">${esc(condText(x, null))}</td><td class="r dim" colspan="2">not in the ${E.mode === 'live' ? 'real' : 'simulated'} data</td><td class="l dim">${x.hit ? `TRIGGERED ${esc(x.hitAt || '')}` : 'not watched'}</td></tr>`;
          const dist = x.kind === 'day' ? i.pct * 100 : i.additive ? (x.v - i.last) * 100 : (x.v / i.last - 1) * 100;
          const status = x.hit
            ? `TRIGGERED ${esc(x.hitAt || '')}${Number.isFinite(x.hitPx) ? ` at ${num(x.hitPx, i.dp)}` : ''}${x.bg ? ' <span class="dim">(while closed)</span>' : ''}`
            : `watching${E.mode === 'live' && notify.hasBackground() && (!backgroundable(i) || x.kind === 'day') ? ' <span class="dim">(only while Meridian is open)</span>' : ''}`;
          return `<tr><td class="r dim">${k + 1}</td><td class="l">${secLink(i)}</td><td class="l">${esc(condText(x, i))}</td><td class="r">${px(i)}</td><td class="r dim">${signed(dist, i.additive ? 1 : 2, i.additive ? 'bp' : '%')}</td><td class="l ${x.hit ? 'up' : 'dim'}">${status}</td></tr>`;
        }).join('')}</tbody></table></div>
        <p class="note">Remove one with <kbd>ALRT DEL 1</kbd> (its number). Typed: <kbd>ALRT AAPL -8% HIGH</kbd> (falls 8% from its high), <kbd>ALRT AAPL +5%</kbd> / <kbd>-5%</kbd> (from the price now), <kbd>ALRT AAPL DAY -3%</kbd> (one-day move; <kbd>DAY 3%</kbd> = either way). The phone app watches price levels and "from now" alerts while it is closed; "falls from its high" uses the high as of the last time Meridian was open, and one-day moves are only checked while Meridian is open. Yahoo's prices can be 15–20 minutes behind the exchange, so an alert can come that much late.</p>` : `<div class="empty">No alerts yet. Use the form above, or type: <kbd>ALRT ${esc(E.defaults.sec)} &gt; ${Math.round(E.get(E.defaults.sec).last * 1.05)}</kbd> (price above; <kbd>&lt;</kbd> for below), <kbd>ALRT ${esc(E.defaults.sec)} -8% HIGH</kbd> (falls 8% from its high), <kbd>ALRT ${esc(E.defaults.sec)} +5%</kbd> (rises 5% from now), <kbd>ALRT ${esc(E.defaults.sec)} DAY -3%</kbd> (falls 3% in one day).</div>`;
    };
    info.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-notify]');
      if (!b) return;
      if (b.dataset.notify === 'ask') await notify.request();
      else if (b.dataset.notify === 'settings') notify.openSettings('notifications');
      else if (!notify.show('test', 'Meridian test notification', 'Price alerts will look like this.')) ctx.app.toast('The notification could not be shown.', 'err');
      update();
    });
    update();
    return { update };
  },
});

export function checkAlerts(E, toast) {
  const list = store('alerts', []);
  let changed = false;
  for (const x of list) {
    if (x.hit) continue;
    const i = E.get(x.sym);
    if (!i || !Number.isFinite(i.last)) continue;
    // a trailing alert follows new highs (the level it watches rises with them)
    if (x.kind === 'high' && i.last > (x.peak ?? 0)) {
      x.peak = i.last;
      x.v = x.peak * (1 - x.pct);
      changed = true;
    }
    if (alertReached(x, i)) {
      x.hit = true;
      x.hitTs = Date.now();
      x.hitAt = E.mode === 'live' ? stamp(x.hitTs) : E.timeLabel(); // real data: your local time; simulation: its own clock
      x.hitPx = i.last;
      changed = true;
      toast(`ALERT ${x.sym} ${condText(x, i)} — last ${px(i)}`, 'alert');
      if (E.mode === 'live') notify.show(x.id || x.sym, `${x.sym} ${condText(x, i)}`, `Last price ${px(i)}. Meridian price alert.`);
    }
  }
  if (changed) saveAlerts(list, E);
}

register({
  code: 'HELP', aliases: ['H', '?', 'FN'], name: 'Function directory', cat: 'System',
  run(ctx) {
    const X = esc(ctx.engine.defaults.sec);
    const groups = CATEGORIES.map((c) => [c, [...FUNCTIONS.values()].filter((f) => f.cat === c)]).filter(([, l]) => l.length);
    ctx.el.innerHTML = `<div class="help">
      <section class="help-intro">
        <p><b>Type a command and press Enter.</b> A ticker on its own loads it (<kbd>${X}</kbd>); add a function after it (<kbd>${X} CHART 1Y RSI</kbd>) or use a market function directly (<kbd>HEAT</kbd>). The command line acts on the <b>focused panel</b>, outlined in amber.</p>
        <p><kbd>Ctrl</kbd>+<kbd>1</kbd>–<kbd>4</kbd> or a click focuses a panel · <kbd>Tab</kbd> completes · <kbd>↑</kbd>/<kbd>↓</kbd> pick a suggestion · <kbd>Alt</kbd>+<kbd>←</kbd> goes back · <kbd>Esc</kbd> clears · <kbd>/</kbd> jumps to the command line.</p>
        <p>Panels sharing a link colour follow each other's security. Other commands: <kbd>BUY ${X} 100</kbd>, <kbd>SELL ${X} 50</kbd>, <kbd>MODE LIVE</kbd> / <kbd>MODE SIM</kbd> (real or simulated data), <kbd>FINNHUB &lt;key&gt;</kbd> (adds real-time trades, news summaries and earnings estimates; the key stays on your PC), <kbd>FRED &lt;key&gt;</kbd> (official US economic releases in <kbd>ECO</kbd>; free key at fredaccount.stlouisfed.org/apikeys), <kbd>SECID &lt;your email&gt;</kbd> (the contact address the SEC asks for; try it if STATUS shows the SEC answering HTTP 403; stays on your PC), <kbd>SPEED 10</kbd> (simulation clock 1–60×), <kbd>PDF</kbd> (a PDF report of the screen you are on, also the PDF button on every panel; <kbd>PDF ALL</kbd> = every open tab in one report; <kbd>PDF DARK</kbd> keeps the dark look), <kbd>THEME</kbd> (switches the look; or <kbd>THEME DESK</kbd> / <kbd>DARK</kbd> / <kbd>LIGHT</kbd>), <kbd>LAYOUT TABS</kbd> / <kbd>LAYOUT 4</kbd> (or 1, 2, 6) — one big panel with tabs, or several panels at once; the button at the top does the same. In the tab view, <kbd>+</kbd> (or <kbd>TAB</kbd>, or <kbd>TAB AAPL CHART</kbd>) opens another (empty) tab, up to 12; <kbd>×</kbd> (or <kbd>TAB CLOSE</kbd>) closes one.</p>
      </section>
      ${groups.map(([c, l]) => `<section><h3>${c}</h3><table class="tbl"><tbody>${l.map((f) => `<tr data-fn="${f.code}"><td class="l code">${f.code}</td><td class="l">${esc(f.name)}${f.sec ? ' <span class="dim">· needs a security</span>' : ''}</td><td class="l dim">${esc(f.help || (f.aliases || []).join(' '))}</td></tr>`).join('')}</tbody></table></section>`).join('')}
    </div>`;
    ctx.el.querySelector('.help').addEventListener('click', (e) => {
      const r = e.target.closest('[data-fn]');
      if (r) ctx.app.run(r.dataset.fn);
    });
  },
});
