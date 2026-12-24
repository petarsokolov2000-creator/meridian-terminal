// PDF reports for every screen. A report is a snapshot of what a panel shows right now (tables, numbers, charts)
// with a header (what, when, real or simulated data) and a footer, handed to the browser's print dialog
// ("Save as PDF" there) or, in the Android app, to Android's own print service.
// It works for every function because it copies the finished screen instead of knowing each function.
import { esc } from './fmt.js';

const CONTROLS = 'input, select, textarea, button, .toolbar, .tabs, .pbtn, .bt-form, .scrn-form, .chips, form';

// Everything the page's stylesheets say, as one string (so the report looks like the app without loading files).
function pageCss() {
  let out = '';
  for (const sheet of document.styleSheets) {
    try {
      for (const r of sheet.cssRules) {
        // phone-width rules would fire inside the narrow report page and change the layout: leave them out
        if (r.type === CSSRule.MEDIA_RULE && /width|hover|pointer|color-scheme|orientation/.test(r.conditionText || r.media?.mediaText || '')) continue;
        out += `${r.cssText}\n`;
      }
    } catch {
      // a stylesheet from another site cannot be read: skip it
    }
  }
  return out;
}

// CSS "invert(1) hue-rotate(180deg)" as a pixel rule: turns the dark-screen chart colours into ones that read on white
// (light text becomes dark, green stays green, red stays red).
function paperPixel(d, i) {
  const r = 255 - d[i];
  const g = 255 - d[i + 1];
  const b = 255 - d[i + 2];
  const c = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);
  d[i] = c(-0.574 * r + 1.43 * g + 0.144 * b);
  d[i + 1] = c(0.426 * r + 0.43 * g + 0.144 * b);
  d[i + 2] = c(0.426 * r + 1.43 * g - 0.856 * b);
}

// A chart is a <canvas>: copy it as a picture, on the panel's own background.
function canvasPicture(cv, bg, paper) {
  try {
    const w = cv.width;
    const h = cv.height;
    if (!w || !h) return null;
    const scale = Math.min(1, 1800 / w);
    const out = document.createElement('canvas');
    out.width = Math.max(1, Math.round(w * scale));
    out.height = Math.max(1, Math.round(h * scale));
    const c = out.getContext('2d');
    c.fillStyle = bg;
    c.fillRect(0, 0, out.width, out.height);
    c.drawImage(cv, 0, 0, out.width, out.height);
    if (paper) {
      const img = c.getImageData(0, 0, out.width, out.height);
      for (let i = 0; i < img.data.length; i += 4) paperPixel(img.data, i);
      c.putImageData(img, 0, 0);
    }
    return { src: out.toDataURL('image/png'), w: cv.clientWidth || w, h: cv.clientHeight || h };
  } catch {
    return null; // a tainted canvas: leave the chart out
  }
}

// Which toolbar buttons were switched on ("3M", "vs S&P 500"): the report shows them as one line of settings.
function settingsLine(body) {
  const on = [...body.querySelectorAll('.toolbar .on, .tabs .on')].map((b) => b.textContent.replace(/\s+/g, ' ').replace(/ ×$/, '').trim()).filter(Boolean);
  return [...new Set(on)].join(' · ');
}

const PAGE_W = 703; // printable width of an A4 page at 96 dpi
// waits a few animation frames; a hidden browser tab never draws frames, so give up after 300 ms and carry on
const frames = (n) => Promise.race([new Promise((ok) => { const f = (k) => (k ? requestAnimationFrame(() => f(k - 1)) : ok()); f(n); }), new Promise((ok) => setTimeout(ok, 300))]);

// opts.fixed: keep the panel's own height for screens that fill it (heat map); the company report turns that off.
export async function snapshotPanel(panel, paper, opts = {}) {
  const body = panel.body;
  const bw = body.clientWidth;
  const visible = bw > 0;
  const scale = visible ? PAGE_W / bw : 1;
  // A screen that fills its panel without scrolling (heat map, maps) lays itself out by percentages: keep a tall box for it.
  const hasChart = !!body.querySelector('canvas');
  const fits = opts.fixed !== false && visible && !hasChart && !body.querySelector('.heat') && body.scrollHeight <= body.clientHeight + 2 && body.clientHeight > 120;
  // Charts redraw themselves when their box changes size: give each one the size it will have on paper, then put it back.
  const maxH = opts.maxH || 860; // tallest a chart or map may be on its page (a page holds about 1000 px)
  const hosts = visible ? [...body.querySelectorAll('.chart-host, .heat')].filter((h) => h.classList.contains('heat') || h.querySelector('canvas')) : [];
  const saved = hosts.map((h) => h.getAttribute('style'));
  const sized = [];
  hosts.forEach((h) => {
    const r = h.getBoundingClientRect();
    const map = h.classList.contains('heat');
    const big = map || h.classList.contains('fill') || h.classList.contains('tall');
    const w = Math.round(map ? PAGE_W - 8 : r.width * scale);
    const hh = Math.round(big ? maxH : Math.max(120, r.height * scale));
    h.style.cssText += `;width:${w}px;height:${hh}px;flex:none;min-height:0;max-width:none`;
    sized.push(map ? h.getAttribute('style') : null);
  });
  if (hosts.length) await frames(3);
  const short = body.scrollHeight < 850; // fits on one page together with its heading
  const bg = getComputedStyle(body).backgroundColor;
  const solid = !bg || bg === 'rgba(0, 0, 0, 0)' ? getComputedStyle(document.body).backgroundColor : bg;
  const from = [...body.querySelectorAll('canvas')];
  const pics = from.map((cv) => canvasPicture(cv, solid, paper));
  hosts.forEach((h, i) => { h.dataset.repI = i; });
  const clone = body.cloneNode(true);
  hosts.forEach((h, i) => { delete h.dataset.repI; });
  hosts.forEach((h, i) => (saved[i] == null ? h.removeAttribute('style') : h.setAttribute('style', saved[i])));
  const to = [...clone.querySelectorAll('canvas')];
  let missing = 0;
  from.forEach((cv, i) => {
    if (!to[i]) return;
    const pic = pics[i];
    if (pic) {
      const im = document.createElement('img');
      im.src = pic.src;
      im.style.cssText = 'width:100%;height:auto;display:block';
      to[i].replaceWith(im);
    } else {
      missing++;
      to[i].remove();
    }
  });
  // charts become pictures that fit the page; a map keeps the exact size it was laid out at
  clone.querySelectorAll('[data-rep-i]').forEach((h) => {
    const i = Number(h.dataset.repI);
    h.removeAttribute('data-rep-i');
    if (sized[i]) h.setAttribute('style', sized[i]);
    else h.removeAttribute('style');
  });
  const settings = settingsLine(body);
  clone.querySelectorAll(CONTROLS).forEach((n) => {
    if (n.closest('table') && n.tagName === 'BUTTON') return; // sortable column headers are buttons
    n.remove();
  });
  clone.querySelectorAll('[data-cmd]').forEach((n) => n.removeAttribute('data-cmd'));
  const t = panel.title;
  const heading = {
    sec: t.querySelector('.psec')?.textContent || '',
    fn: t.querySelector('.pfn')?.textContent || '',
    name: t.querySelector('.pname')?.textContent || t.textContent.trim(),
    chg: t.querySelector('.pchg')?.textContent || '',
  };
  let warn = '';
  if (!visible && hasChart) warn = 'This screen was not visible, so its charts could not be drawn. Show the tab and press PDF again.';
  else if (missing) warn = 'A chart could not be copied into this report.';
  return { heading, settings, html: clone.innerHTML, height: fits ? 840 : 0, warn, short: short && visible };
}

const stamp = () => {
  const d = new Date();
  return `${d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })} ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
};

// panels: the Panel objects to include (empty ones are skipped). opts.paper: light page (default) or the screen's own look.
export async function reportHtml(app, panels, opts = {}) {
  const paper = opts.paper !== false;
  const light = document.documentElement.dataset.theme === 'light';
  const shots = [];
  for (const p of panels.filter((x) => x.def && x.body)) shots.push(await snapshotPanel(p, paper && !light));
  if (!shots.length) return null;
  return assemble(shots, opts);
}

// shots: from snapshotPanel. opts: engine, paper, title, cover (html put above the first section), flow (sections follow each other
// instead of one screen per page).
export function assemble(shots, opts = {}) {
  const engine = opts.engine || null;
  const paper = opts.paper !== false;
  const sim = engine?.mode === 'sim';
  const source = sim ? 'SIMULATED DATA. These are not real prices.' : 'Market data: Yahoo Finance and other public sources, may be delayed.';
  const title = opts.title ? opts.title : shots.length === 1 ? `${shots[0].heading.sec ? `${shots[0].heading.sec} ` : ''}${shots[0].heading.fn} ${shots[0].heading.name}`.replace(/\s+/g, ' ').trim() : `Meridian report (${shots.length} screens)`;
  const theme = paper ? 'light' : document.documentElement.dataset.theme || 'desk';
  const sections = shots
    .map(
      (s, i) => `<section class="rep-sec${s.short ? ' short' : ''}"${i && !opts.flow ? ' style="break-before:page"' : ''}>
        <h2 class="rep-h">${s.heading.sec ? `<b>${esc(s.heading.sec)}</b> ` : ''}<span class="rep-fn">${esc(s.heading.fn)}</span> ${esc(s.heading.name)}${s.heading.chg ? ` <span class="rep-chg">${esc(s.heading.chg)}</span>` : ''}</h2>
        ${s.settings ? `<p class="rep-set">Settings: ${esc(s.settings)}</p>` : ''}
        ${s.warn ? `<p class="rep-sim">${esc(s.warn)}</p>` : ''}
        <div class="panel rep-panel"><div class="pb${s.height ? ' fixed' : ''}"${s.height ? ` style="--h:${s.height}px"` : ''}>${s.html}</div></div>
      </section>`,
    )
    .join('');
  const html = `<!doctype html><html data-theme="${theme}"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>${pageCss()}</style>
<style>
@page { size: A4; margin: 12mm; }
:root[data-theme] { --mono: Arial, 'Helvetica Neue', 'Liberation Sans', sans-serif; }
html, body { height: auto !important; overflow: visible !important; background: ${paper ? '#fff' : 'var(--bg)'} !important; color: ${paper ? '#111' : 'var(--text)'}; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { font-family: Arial, 'Helvetica Neue', 'Liberation Sans', sans-serif !important; display: block !important; padding: 0 !important; margin: 0 !important; font-size: 11px; }
.rep-top { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 2px solid #111; padding-bottom: 4px; margin-bottom: 10px; ${paper ? '' : 'border-color: var(--accent);'} }
.rep-brand { font-weight: 900; letter-spacing: .25em; font-size: 14px; }
.rep-when { font-size: 11px; opacity: .8; }
.rep-sim { margin: 0 0 8px; padding: 4px 8px; border: 2px solid #c00; color: #c00; font-weight: 700; }
.rep-h { font-size: 15px; margin: 0 0 4px; font-weight: 600; }
.rep-fn { background: #111; color: #fff; padding: 0 5px; font-size: 12px; ${paper ? '' : 'background: var(--accent); color: var(--accent-ink);'} }
.rep-chg { font-size: 12px; }
.rep-set { margin: 0 0 6px; opacity: .8; }
.rep .panel, .rep .pb, .rep .rep-panel { position: static !important; display: block !important; height: auto !important; max-height: none !important; min-height: 0 !important; overflow: visible !important; border: 0 !important; box-shadow: none !important; background: transparent !important; width: auto !important; flex: none !important; }
.rep .pb * { max-height: none; }
.rep .pb.fixed { height: var(--h) !important; }
.rep .tbl-wrap, .rep .scroll, .rep [class*="wrap"] { overflow: visible !important; max-height: none !important; }
.rep .chart-host { height: auto !important; min-height: 0 !important; }
.rep tr, .rep .chart-host, .rep img { break-inside: avoid; }
.rep-h { break-after: avoid; }
.rep-sec.short { break-inside: avoid; }
.rep-flow .rep-sec { margin-top: 16px; }
.rep-cover { margin: 6px 0 14px; padding-bottom: 10px; border-bottom: 1px solid #888; }
.rep-cover h1 { font-size: 24px; margin: 0 0 4px; }
.rep-cover .rep-sub { font-size: 13px; margin: 0 0 8px; }
.rep-cover ol { columns: 2; margin: 6px 0 0 18px; padding: 0; }
.rep table { width: 100%; }
.rep-foot { margin-top: 14px; border-top: 1px solid #888; padding-top: 4px; font-size: 9.5px; opacity: .75; }
</style></head><body class="rep${opts.flow ? ' rep-flow' : ''}">
<div class="rep-top"><span class="rep-brand">MERIDIAN TERMINAL</span><span class="rep-when">${esc(stamp())} · ${sim ? 'SIM data' : 'LIVE data'}</span></div>
${sim ? `<p class="rep-sim">${esc(source)}</p>` : ''}
${opts.cover || ''}
${sections}
<p class="rep-foot">${sim ? '' : `${esc(source)} `}For information only, not investment advice. A snapshot of the screen at the time shown above; numbers on screen keep moving.</p>
</body></html>`;
  return { html, title };
}

// Opens the print dialog on a finished report. Returns a short text for a toast, or null when it worked.
export function printReport(html, title) {
  const native = window.AndroidApp;
  if (native && typeof native.printHtml === 'function') {
    try {
      native.printHtml(html, title);
      return null;
    } catch (e) {
      return `Android could not open the print service (${e.message}).`;
    }
  }
  if (window.AndroidApp) return 'This version of the Android app cannot make PDFs yet. Install the newest Meridian.apk (STATUS shows the version), then try again.';
  const f = document.createElement('iframe');
  f.style.cssText = 'position:fixed;left:-10000px;top:0;width:794px;height:1123px;border:0;opacity:0;pointer-events:none';
  document.body.appendChild(f);
  const w = f.contentWindow;
  w.document.open();
  w.document.write(html);
  w.document.close();
  const go = () => {
    try {
      w.focus();
      w.print();
    } finally {
      setTimeout(() => f.remove(), 60000);
    }
  };
  // give the pictures a moment to decode before the print preview is drawn
  const imgs = [...w.document.images];
  Promise.all(imgs.map((im) => Promise.resolve(im.complete ? 0 : new Promise((ok) => { im.onload = ok; im.onerror = ok; })).then(() => (im.decode ? im.decode().catch(() => 0) : 0)))).then(() => setTimeout(go, 250));
  return null;
}
