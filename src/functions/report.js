// REPORT: one command turns a security into a multi-page company report (PDF). It runs the chosen functions
// out of sight, waits until each one has finished loading, takes a snapshot of each and joins them.

import { register, resolve } from '../registry.js';
import { esc, el, chgText, dir, num, store, save } from '../fmt.js';
import { snapshotPanel, assemble, printReport } from '../report.js';

// [code, label, on by default]
const SECTIONS = [
  ['DESC', 'Description & key data', 1], ['CHART', 'Price chart', 1], ['KEYS', 'Key statistics', 1], ['VAL', 'Valuation vs history & peers', 1],
  ['DCF', 'Discounted cash flow', 1], ['FIN', 'Financial statements', 1], ['EPS', 'Earnings history', 1], ['ANLY', 'Analyst recommendations', 1],
  ['PEERS', 'Peer comparison', 1], ['QUAL', 'Business quality', 1], ['CRED', 'Credit health', 1], ['HOLD', 'Ownership & insiders', 1],
  ['DVD', 'Dividends & splits', 1], ['CN', 'Company news', 1],
  ['SEG', 'Revenue by segment', 0], ['ALLOC', 'Where the money goes', 0], ['CAP', 'Capital allocation', 0], ['REV', 'Estimate revisions', 0],
  ['SI', 'Short interest', 0], ['INSIDER', 'Insider trades', 0], ['BETA', 'Beta', 0], ['VOLA', 'Volatility', 0], ['VAR', 'Value at risk', 0],
  ['MC', 'Monte Carlo simulation', 0], ['RISK', 'Risk factors (10-K text)', 0], ['PREVIEW', 'Earnings preview', 0], ['CHECK', 'Investor checklist', 0],
];
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));

// Runs one function on a hidden panel of its own and returns the snapshot once its content stops changing.
async function section(host, def, sec, E, app, paper, aborted) {
  const panel = el('div', 'panel');
  panel.style.cssText = 'width:1000px;height:780px';
  const title = el('div', 'ptitle');
  const body = el('div', 'pb');
  panel.append(title, body);
  host.appendChild(panel);
  title.innerHTML = `<b class="psec">${esc(sec.sym)}</b> <span class="${dir(sec.chg)} pchg">${chgText(sec)}</span> <span class="pfn">${def.code}</span> <span class="pname">${esc(def.name)}</span>`;
  const fake = { body, title, def, sec, root: panel };
  let mounted = null;
  let warn = '';
  try {
    const ctx = { el: body, engine: E, sec, args: [], app, panel: fake };
    mounted = (E.mode === 'live' && def.live ? def.live(ctx) : def.run(ctx)) || null;
  } catch (err) {
    warn = `This section failed: ${err.message}`;
  }
  const limit = E.mode === 'live' ? 9000 : 2500;
  const t0 = Date.now();
  let last = -1;
  let calm = 0;
  let n = 0;
  while (Date.now() - t0 < limit && !aborted()) {
    await wait(300);
    n++;
    if (mounted?.update && n % 3 === 0) { try { mounted.update(); } catch (e) { /* keep waiting */ } }
    const size = body.innerHTML.length;
    const busy = /\b(loading|fetching|please wait|connecting)\b/i.test(body.textContent.slice(0, 600)) || !!body.querySelector('.spin, .loading');
    calm = size === last && !busy && size > 0 ? calm + 1 : 0;
    last = size;
    if (calm >= 2 && Date.now() - t0 > 900) break;
  }
  const shot = aborted() ? null : await snapshotPanel(fake, paper, { fixed: false, maxH: 520 });
  try { mounted?.destroy?.(); } catch (e) { /* ignore */ }
  panel.remove();
  if (shot && warn) shot.warn = warn;
  if (shot && !shot.html.replace(/<[^>]*>/g, '').trim() && !shot.html.includes('<img')) shot.warn = shot.warn || 'No data arrived for this section.';
  return shot;
}

register({
  code: 'REPORT', aliases: ['CREP'], name: 'Company report (PDF)', cat: 'System', sec: true,
  help: 'AAPL REPORT — pick sections, then make one multi-page PDF · AAPL REPORT NOW = standard report straight away · FULL = every section · DARK = keep the dark look',
  run(ctx) {
    const E = ctx.engine;
    const sec = ctx.sec;
    const up = ctx.args.map((a) => String(a).toUpperCase());
    const paper = !up.includes('DARK');
    const saved = store('report:sections', null);
    const chosen = new Set(Array.isArray(saved) ? saved : SECTIONS.filter((x) => x[2]).map((x) => x[0]));
    if (up.includes('FULL')) SECTIONS.forEach((x) => chosen.add(x[0]));
    const root = el('div', 'rep-pick');
    root.style.cssText = 'padding:10px 12px;overflow:auto';
    ctx.el.appendChild(root);
    let running = false;
    let stop = false;
    let status = '';
    const draw = () => {
      root.innerHTML = `<p><b>${esc(sec.sym)}${sec.name ? ` · ${esc(sec.name)}` : ''}</b> — pick what goes into the report.</p>
        <div class="chips rep-list" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:4px 12px;margin:8px 0">${SECTIONS.map(([c, l]) => `<label style="display:flex;gap:6px;align-items:center;cursor:pointer"><input type="checkbox" data-c="${c}" ${chosen.has(c) ? 'checked' : ''} ${running ? 'disabled' : ''}> <span><b>${c}</b> <span class="dim">${esc(l)}</span></span></label>`).join('')}</div>
        <p><button class="tb on" data-go ${running || !chosen.size ? 'disabled' : ''}>${running ? 'Building…' : `Make PDF (${chosen.size} sections)`}</button>
        ${running ? '<button class="tb" data-stop>Cancel</button>' : '<button class="tb" data-all>All</button> <button class="tb" data-std>Standard</button> <button class="tb" data-none>None</button>'}</p>
        <p class="dim small rep-status">${esc(status) || 'Each section is loaded in the background, so this takes about a minute for a full report. Keep this tab open until the print window appears.'}</p>`;
    };
    const go = async () => {
      if (running) return;
      const list = SECTIONS.map((x) => x[0]).filter((c) => chosen.has(c));
      if (!list.length) return;
      save('report:sections', list);
      running = true;
      stop = false;
      const host = el('div', 'rep-offscreen');
      host.style.cssText = 'position:fixed;left:-12000px;top:0;width:1000px;height:780px;overflow:hidden;pointer-events:none';
      document.body.appendChild(host);
      const shots = [];
      const missed = [];
      try {
        for (let i = 0; i < list.length && !stop; i++) {
          const def = resolve(list[i]);
          if (!def) { missed.push(list[i]); continue; }
          status = `Building ${i + 1} of ${list.length}: ${list[i]} ${def.name}…`;
          draw();
          const shot = await section(host, def, sec, E, ctx.app, paper, () => stop);
          if (shot) shots.push(shot);
        }
      } finally {
        host.remove();
        running = false;
      }
      if (stop) { status = 'Cancelled.'; draw(); return; }
      if (!shots.length) { status = 'Nothing could be built.'; draw(); return; }
      const toc = shots.map((s) => `<li>${esc(s.heading.fn)} ${esc(s.heading.name)}${s.warn ? ' <span class="dim">(incomplete)</span>' : ''}</li>`).join('');
      const when = new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'long', year: 'numeric' });
      const cover = `<div class="rep-cover"><h1>${esc(sec.sym)}${sec.name ? ` · ${esc(sec.name)}` : ''}</h1>
        <p class="rep-sub">Company report · ${esc(when)}${Number.isFinite(sec.last) ? ` · last price ${num(sec.last, sec.dp ?? 2)}${sec.ccy ? ` ${esc(sec.ccy)}` : ''} (${esc(chgText(sec))})` : ''}</p>
        <b>Contents</b><ol>${toc}</ol></div>`;
      const r = assemble(shots, { engine: E, paper, title: `${sec.sym} company report`, cover, flow: true });
      const problem = printReport(r.html, r.title);
      status = problem || `Report ready (${shots.length} sections). In the window that opens, choose "Save as PDF" as the printer.`;
      ctx.app.toast(status, problem ? 'err' : 'ok');
      draw();
    };
    root.addEventListener('change', (e) => {
      const c = e.target.dataset?.c;
      if (!c) return;
      e.target.checked ? chosen.add(c) : chosen.delete(c);
      draw();
    });
    root.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.go !== undefined) go();
      else if (b.dataset.stop !== undefined) stop = true;
      else if (b.dataset.all !== undefined) { SECTIONS.forEach((x) => chosen.add(x[0])); draw(); }
      else if (b.dataset.none !== undefined) { chosen.clear(); draw(); }
      else if (b.dataset.std !== undefined) { chosen.clear(); SECTIONS.filter((x) => x[2]).forEach((x) => chosen.add(x[0])); draw(); }
    });
    draw();
    if (up.includes('NOW') || up.includes('FULL')) go();
    return { destroy() { stop = true; } };
  },
});
