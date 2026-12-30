// BRIEF: the daily briefing for your watchlist and paper portfolios. Big moves, what is coming up,
// triggered alerts, and each company's news sorted by Meridian's own small news model (src/newsai.js).

import { register } from '../registry.js';
import { esc, el, num, pct, dir, store, save, secLink } from '../fmt.js';
import { loadBook, PORTFOLIOS } from './tools.js';
import { analyse, moveSince, KINDS, DIRECTION } from '../newsai.js';
import { analyse as dividends } from '../dividend-data.js';

const MAX = 20; // companies: each needs its own news request
const DAY = 864e5;
const BACKGROUND = new Set(['price_move', 'opinion', 'other']);

/** The stocks the briefing is about: the ones typed, else what you hold plus your watchlist. */
function companies(E, args) {
  const typed = args.map((a) => E.get(a)).filter(Boolean);
  let list = typed;
  if (!typed.length) {
    const held = [];
    for (let n = 1; n <= PORTFOLIOS; n++) for (const [s, p] of Object.entries(loadBook(E, n)?.positions || {})) if (p.q) held.push(s);
    list = [...held, ...store(`watch:${E.mode}`, E.defaults.watch)].map((s) => E.get(s)).filter(Boolean);
  }
  return [...new Set(list)].filter((i) => i.cls === 'EQ');
}

// simulated stories carry a minute of the session instead of a clock time
const order = (s) => s.t ?? s.minute;

/** One classified story as a block of HTML. Also used by the news reader (app.js). */
export function explain(E, inst, story, kind) {
  const k = KINDS[kind];
  let since = '';
  if (E.mode === 'live') {
    const m = moveSince(inst.history, story.t, inst.tz, inst.last);
    const spx = E.get('SPX');
    const s = spx && moveSince(spx.history, story.t, spx.tz, spx.last);
    if (m) since = `<div>Price since the close before this headline: <b class="${dir(m.move)}">${pct(m.move)}</b>${s ? ` <span class="dim">(S&amp;P 500 ${pct(s.move)})</span>` : ''}</div>`;
  }
  return `<div class="brief-why">
    <div><b>What kind of news:</b> ${esc(k.label)}</div>
    <div><b>What it could mean:</b> ${esc(k.means)}</div>
    ${k.up ? `<div><span class="up">Could push it up:</span> ${esc(k.up)}</div>` : ''}
    ${k.down ? `<div><span class="down">Could push it down:</span> ${esc(k.down)}</div>` : ''}
    <div class="dim">${esc(DIRECTION(kind))}.</div>${since}</div>`;
}

register({
  code: 'BRIEF', aliases: ['BRIEFING', 'DAILY'], name: 'Daily briefing', cat: 'News',
  help: 'BRIEF — big moves, what is coming up, alerts, and the news on your stocks with what it could mean. BRIEF AAPL NVDA for chosen companies',
  run(ctx) {
    const E = ctx.engine;
    const live = E.mode === 'live';
    const all = companies(E, ctx.args.map((a) => a.toUpperCase()));
    const list = all.slice(0, MAX);
    const host = el('div', 'brief');
    ctx.el.appendChild(host);
    if (!list.length) {
      host.innerHTML = '<div class="empty">No stocks to report on. Add some with <kbd>WATCH ADD AAPL</kbd>, or type <kbd>BRIEF AAPL NVDA</kbd>.</div>';
      return {};
    }
    host.innerHTML = `
      <div class="toolbar"><label class="dim"><input type="checkbox" data-onstart ${store('brief:onStart', false) ? 'checked' : ''}> Open this when Meridian starts</label></div>
      ${live ? '' : '<p class="note">Simulated market: these headlines and prices are invented. <kbd>MODE LIVE</kbd> for real ones.</p>'}
      <div data-top></div><h3 class="brief-h">News that may matter</h3><div data-news></div>`;
    host.querySelector('[data-onstart]').addEventListener('change', (e) => save('brief:onStart', e.target.checked));
    const top = host.querySelector('[data-top]');
    const news = host.querySelector('[data-news]');
    const due = []; // estimated ex-dividend dates in the next 7 days
    let gone = false;
    let asked = 0;

    // Yahoo refuses bursts, so the companies are asked about one at a time
    const ask = () => {
      if (gone || asked >= list.length) return;
      const i = list[asked++];
      E.news({ sym: i.sym });
      if (live) {
        E.events(i.sym).then((ev) => {
          const now = Date.now();
          const next = dividends(ev.dividends, Math.floor(now / 1000)).future.find((x) => x.date * 1000 >= now - DAY && x.date * 1000 <= now + 7 * DAY);
          if (next) due.push({ i, date: new Date(next.date * 1000).toISOString().slice(0, 10) });
        }).catch(() => {});
      }
      setTimeout(ask, live ? 600 : 0);
    };

    const drawTop = () => {
      const moves = [...list].filter((i) => Number.isFinite(i.pct)).sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct));
      const big = moves.filter((i) => Math.abs(i.pct) >= 0.03);
      const shown = big.length ? big : moves.slice(0, 3);
      const today = new Date().toISOString().slice(0, 10);
      const end = new Date(Date.now() + 7 * DAY).toISOString().slice(0, 10);
      const mine = new Set(list.map((i) => i.sym));
      const earn = (E.earnings || []).filter((x) => mine.has(x.sym) && x.date >= today && x.date <= end);
      const hit = store('alerts', []).filter((a) => a.hit);
      const coming = [
        ...earn.map((x) => ({ date: x.date, html: `${secLink(E.get(x.sym))} reports earnings` })),
        ...due.map((x) => ({ date: x.date, html: `${secLink(x.i)} may go ex-dividend <span class="dim">(estimated from last year)</span>` })),
      ].sort((a, b) => a.date.localeCompare(b.date));
      top.innerHTML = `
        <h3 class="brief-h">${big.length ? 'Big moves today (3% or more)' : 'Largest moves today'}</h3>
        <p>${shown.map((i) => `${secLink(i)} <span class="${dir(i.pct)}">${pct(i.pct)}</span>`).join(' &nbsp; ')}</p>
        <h3 class="brief-h">Next 7 days</h3>
        ${coming.length ? coming.map((c) => `<p><span class="dim">${c.date}</span> ${c.html}</p>`).join('') : '<p class="dim">No earnings or dividends found for these stocks.</p>'}
        ${hit.length ? `<h3 class="brief-h">Triggered alerts</h3>${hit.map((a) => `<p>${esc(a.sym)} <span class="dim">${esc(a.hitAt || '')}</span></p>`).join('')}<p><a class="chip" data-alrt href="#">Open ALRT</a></p>` : ''}`;
      top.querySelector('[data-alrt]')?.addEventListener('click', (e) => { e.preventDefault(); ctx.app.run('ALRT', ctx.panel); });
    };

    let drawn = null;
    const seen = new Map(); // each headline is read once, not on every redraw
    const read = (s, inst) => {
      const key = `${inst.sym}:${inst.name}:${s.id}`;
      if (!seen.has(key)) seen.set(key, analyse(s.headline, inst.sym, inst.name));
      return seen.get(key);
    };
    const drawNews = () => {
      const events = new Map(); // one block per company and kind, newest headline first
      const rest = [];
      const since = Date.now() - 3 * DAY;
      for (const inst of list.slice(0, asked)) {
        for (const s of E.news({ sym: inst.sym, limit: 40 })) {
          if (live && s.t < since) continue;
          const a = read(s, inst);
          if (!a.named) continue;
          if (!a.kind || BACKGROUND.has(a.kind)) rest.push({ inst, s, kind: a.kind });
          else {
            const key = `${inst.sym}:${a.kind}`;
            if (events.has(key)) events.get(key).more.push(s);
            else events.set(key, { inst, s, kind: a.kind, more: [] });
          }
        }
      }
      const rows = [...events.values()].sort((a, b) => order(b.s) - order(a.s));
      const state = `${asked}|${rows.map((r) => `${r.s.id}+${r.more.length}`).join()}|${rest.length}`;
      if (state === drawn) return;
      drawn = state;
      const head = (inst, s) => `${secLink(inst)} <a href="#" data-story="${s.id}">${esc(s.headline)}</a> <span class="dim">${esc(s.source)} · ${esc(E.storyTime(s))}</span>`;
      const open = !!news.querySelector('details')?.open;
      news.innerHTML = `${asked < list.length ? `<p class="dim">Reading news: ${asked} of ${list.length} companies…</p>` : ''}
        ${rows.map((r) => `<div class="brief-item">${head(r.inst, r.s)}${r.more.length ? ` <span class="dim">· ${r.more.length} more like this</span>` : ''}${explain(E, r.inst, r.s, r.kind)}</div>`).join('') || (asked < list.length ? '' : '<p class="dim">No clear company news in the last 3 days.</p>')}
        ${rest.length ? `<details ${open ? 'open' : ''}><summary>${rest.length} other headlines: opinions, price reports and ones the model isn't sure about</summary>${rest.sort((a, b) => order(b.s) - order(a.s)).slice(0, 60).map((r) => `<p>${head(r.inst, r.s)} <span class="dim">— ${esc(r.kind ? KINDS[r.kind].label : 'not sure, read it yourself')}</span></p>`).join('')}</details>` : ''}
        ${all.length > MAX ? `<p class="note">Only the first ${MAX} of ${all.length} stocks are covered.</p>` : ''}
        <p class="note">How this works: a small model inside Meridian reads <b>the headline only</b>, not the article, and sorts it into a kind of news. The explanations are written in advance for each kind. It can be wrong, and it does not forecast prices. A price move since a headline includes everything else that happened. This is not investment advice.</p>`;
    };
    news.addEventListener('click', (e) => {
      const a = e.target.closest('[data-story]');
      if (a) { e.preventDefault(); ctx.app.openStory(Number(a.dataset.story)); }
    });

    ask();
    drawTop();
    drawNews();
    const timer = setInterval(() => { drawTop(); drawNews(); }, 2000);
    return { destroy: () => { gone = true; clearInterval(timer); } };
  },
});
