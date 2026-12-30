// The news model: reads one headline and says what kind of news it is. It is a small classifier
// trained on example headlines (tools/news-train.mjs). It does not read the article and it does not
// forecast prices: the explanation and the usual direction for each kind of news are written below.

import { MODEL } from './newsmodel.js';
import { words, features } from './newswords.js';

const known = new Set(MODEL.vocab);

/** Below this the model says it isn't sure. Chosen on real headlines (tools/newsai.test.mjs). */
export const SURE = 0.5;

export const KINDS = {
  earn_beat: { label: 'Results better than expected', dir: 1, means: 'The company earned or sold more than analysts expected. What matters next is the outlook it gave: a good quarter with a weak forecast often still falls.', up: 'A raised forecast, or growth that looks like it lasts.', down: 'A weak outlook, or a beat that was already priced in after a long rally.' },
  earn_miss: { label: 'Results worse than expected', dir: -1, means: 'The company earned or sold less than analysts expected. The question is whether it is a one-off or the start of a trend.', up: 'A convincing one-off reason, or a forecast that holds.', down: 'A lower forecast too, or shrinking sales and margins.' },
  guide_up: { label: 'Company raised its forecast', dir: 1, means: 'Management now expects more business than before. Forecasts often move a stock more than past results.', up: 'Analysts raising their own estimates afterwards.', down: 'Expectations that were even higher than the new forecast.' },
  guide_down: { label: 'Company lowered its forecast or warned', dir: -1, means: 'Management expects less than before. Markets usually take this seriously, because the company sees its own orders.', up: 'A temporary cause with a date for recovery.', down: 'A second cut later, which is common when demand is the problem.' },
  upgrade: { label: 'An analyst turned more positive', dir: 1, means: 'One bank or analyst raised its rating or target. It is an opinion, and the effect is usually small and short.', up: 'Other analysts following.', down: 'The market already agreeing, so there is nobody left to persuade.' },
  downgrade: { label: 'An analyst turned more negative', dir: -1, means: 'One bank, analyst or short seller lowered their view. Usually a small, short effect unless it reveals something new.', up: 'The company answering the concern with facts.', down: 'The concern turning out to be true, or others agreeing.' },
  deal_target: { label: 'Someone wants to buy this company', dir: 1, means: 'A buyer usually has to pay more than the market price, so the stock moves towards the offer. After that it mostly tracks the chance the deal closes.', up: 'A higher offer or a rival bidder.', down: 'Regulators or shareholders blocking it: the premium can vanish quickly.' },
  deal_buyer: { label: 'The company is buying, selling or merging', dir: 0, means: 'A buyer pays a premium, with cash or new shares. The market judges whether the price is worth it.', up: 'A sensible price that adds earnings soon.', down: 'Overpaying, heavy new debt or many new shares.' },
  partnership: { label: 'New contract or partnership', dir: 1, means: 'New business or a new ally. It matters in proportion to the money involved, which headlines often leave out.', up: 'A large, firm, multi-year value.', down: 'A small or non-binding deal that was only good publicity.' },
  product: { label: 'New product or investment', dir: 0, means: 'Launches and building plans are often expected already. What counts is whether customers buy and what it costs.', up: 'Strong early demand.', down: 'Delays, poor reviews or heavy spending with a distant return.' },
  approval: { label: 'Approval or successful trial', dir: 1, means: 'A hurdle is cleared, so money that was only possible becomes more likely. For small drug companies this can be the whole story.', up: 'A wide approval and a large market.', down: '"Sell the news" after a run-up, or strict limits on use.' },
  setback: { label: 'Rejection, ban, delay or lost business', dir: -1, means: 'Something the company counted on is blocked, late or gone.', up: 'A clear way to fix it, or a small share of sales affected.', down: 'It hits a large share of revenue, or cannot be fixed quickly.' },
  legal_trouble: { label: 'Lawsuit, investigation or fine', dir: -1, means: 'Legal risk. Most lawsuits against big companies change little; regulators looking at the main business matter more. Many "investor alert" items are law-firm adverts.', up: 'A dismissal or a cheap settlement.', down: 'A large fine, or an order to change how it does business.' },
  legal_win: { label: 'Legal case went the company’s way', dir: 1, means: 'A risk has been removed or reduced.', up: 'No appeal and a large feared cost now gone.', down: 'An appeal, or other cases still open.' },
  safety: { label: 'Recall, hack, outage, accident or strike', dir: -1, means: 'An operating problem. The cost and the damage to trust decide how much it matters.', up: 'A quick, cheap fix.', down: 'Injuries, a repeat problem or lost customers.' },
  layoffs: { label: 'Job cuts or closures', dir: 0, means: 'Lower costs can lift profit, but cuts can also signal that demand is weak.', up: 'Cuts from strength that raise margins.', down: 'Cuts forced by falling sales.' },
  payout_up: { label: 'Buyback, higher dividend or split', dir: 1, means: 'Money returned to shareholders, or a split (which changes nothing about value). It suggests management is confident.', up: 'A large buyback compared with the company’s size.', down: 'Paying for it with debt while the business slows.' },
  payout_down: { label: 'Dividend or buyback cut', dir: -1, means: 'The company is keeping cash. Markets usually read a dividend cut as trouble.', up: 'The cash clearly going to repair debt or fund growth.', down: 'Further cuts and weaker results.' },
  raise_money: { label: 'Raising money (shares or debt) or insolvency', dir: -1, means: 'New shares make each existing share a smaller slice; new debt adds interest. A bankruptcy filing can leave shareholders with nothing.', up: 'Money for something that clearly pays off.', down: 'Raising it just to cover losses.' },
  leadership: { label: 'Change at the top', dir: 0, means: 'New leaders can change the plan. A sudden exit worries markets more than a planned one.', up: 'A respected successor or a fix for a known problem.', down: 'An unexplained departure.' },
  price_move: { label: 'Report that the price moved', dir: 0, means: 'The headline describes the share price, not what caused it. Open the story or look for other news from the same day.', up: '', down: '' },
  opinion: { label: 'Opinion, list or preview: no new event', dir: 0, means: 'Nothing has happened to the company in this item.', up: '', down: '' },
  other: { label: 'General news, no clear company event', dir: 0, means: 'Background news. It is unlikely to move this stock by itself.', up: '', down: '' },
};

export const DIRECTION = (kind) => {
  if (!kind || kind === 'price_move' || kind === 'opinion' || kind === 'other') return 'No view on direction';
  const d = KINDS[kind].dir;
  return d > 0 ? 'This kind of news usually helps the stock' : d < 0 ? 'This kind of news usually hurts the stock' : 'This kind of news can go either way';
};

const SUFFIX = /[\s,]+(incorporated|inc|corporation|corp|company|co|plc|ltd|limited|ag|se|sa|nv|n\.v|s\.a|holdings?|group|technologies|technology|platforms|enterprises|international|& co|class [abc])\.?$/i;
const GENERIC = new Set(['american', 'general', 'united', 'first', 'national', 'bank', 'royal', 'digital', 'advanced', 'applied', 'global', 'texas', 'new', 'the', 'china', 'home', 'public', 'capital', 'energy', 'air']);
const ALIAS = { GOOGL: ['Google'], GOOG: ['Google'], META: ['Facebook', 'Instagram'], AMZN: ['Amazon'], BRK: ['Berkshire'], 'BRK-B': ['Berkshire'], 'BRK.B': ['Berkshire'], JPM: ['JPMorgan', 'JP Morgan'], PG: ['P&G', 'Procter'], JNJ: ['J&J', 'Johnson & Johnson'], XOM: ['Exxon'], TSM: ['TSMC'], LVMH: ['LVMH'], MC: ['LVMH'], VOW3: ['Volkswagen', 'VW'], MBG: ['Mercedes'], KO: ['Coke', 'Coca-Cola'], PEP: ['Pepsi'], MCD: ['McDonald', "McDonald's"], BAC: ['Bank of America', 'BofA'], T: ['AT&T'] };

/** The ways a headline may name this company. */
export function namesFor(sym, name = '') {
  const base = String(sym).replace(/\..*$/, '');
  const out = new Set();
  // "NVIDIA" and "IREN" are written "Nvidia" and "Iren" in headlines; a short one like "SAP" stays in capitals
  const add = (x) => x && x.length >= 2 && out.add(x.length >= 4 && /^[A-Z]+$/.test(x) ? x[0] + x.slice(1).toLowerCase() : x);
  let n = String(name).replace(/\(.*?\)/g, '').replace(/^the\s+/i, '').trim();
  add(n);
  for (let k = 0; k < 4 && SUFFIX.test(n); k++) {
    n = n.replace(SUFFIX, '').trim();
    add(n);
  }
  n = n.replace(/\.com$/i, '');
  if (n.length >= 3) add(n);
  const part = n.split(/\s+/);
  if (part.length >= 3) add(`${part[0]} ${part[1]}`);
  if (part[0].length >= 4 && !GENERIC.has(part[0].toLowerCase())) add(part[0]);
  for (const a of ALIAS[sym] || ALIAS[base] || []) add(a);
  // the ticker itself only counts written in capitals
  if (base.length >= 2) out.add(base);
  return [...out];
}

/** Probabilities for every kind, best first. */
export function scores(headline, names = []) {
  const f = features(words(headline, names, known));
  const found = f.filter((k) => MODEL.weights[k]);
  const x = 1 / Math.sqrt(Math.max(found.length, 4));
  const z = MODEL.bias.slice();
  for (const k of found) {
    const w = MODEL.weights[k];
    for (let i = 0; i < w.length; i += 2) z[w[i]] += w[i + 1] * x;
  }
  const max = Math.max(...z);
  const e = z.map((v) => Math.exp(v - max));
  const sum = e.reduce((a, v) => a + v, 0);
  return MODEL.labels.map((kind, i) => ({ kind, p: e[i] / sum })).sort((a, b) => b.p - a.p);
}

/** { named: the headline names the company, kind: what it is, or null when unsure or not named } */
export function analyse(headline, sym, name) {
  const names = namesFor(sym, name);
  const named = words(headline, names).includes('qself');
  if (!named) return { named, kind: null, p: 0 };
  const [best] = scores(headline, names);
  return { named, kind: best.p >= SURE ? best.kind : null, p: best.p, guess: best.kind };
}

/**
 * How the price moved since the news: from the last close before the headline to now.
 * `bars` are daily closes [{ t: 'YYYY-MM-DD', c }], `tz` the exchange's time zone. A headline
 * printed after 16:00 exchange time counts from that day's close. null when there is no such close.
 */
export function moveSince(bars, time, tz, last) {
  if (!bars?.length || !time || !(last > 0)) return null;
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(time)).map((x) => [x.type, x.value]));
  const day = `${p.year}-${p.month}-${p.day}`;
  const after = Number(p.hour) >= 16;
  let ref = null;
  for (const b of bars) {
    if (b.t < day || (after && b.t === day)) ref = b;
    else break;
  }
  if (!ref || !(ref.c > 0)) return null;
  return { from: ref.t, move: last / ref.c - 1 };
}
