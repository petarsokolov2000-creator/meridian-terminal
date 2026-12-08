// How a paper portfolio performed: its value on each past day, rebuilt from today's holdings by undoing the
// recorded trades backwards and then replaying them forwards against the daily closing prices. Pure maths.
//
// Simplifications (shown to the user): prices only (no dividends), today's exchange rate for foreign stocks,
// and holdings that came with the starting book are treated as held for the whole period.

const sign = (side) => (side === 'BUY' || side === 'COVER' ? 1 : -1);

/**
 * book:  { cash, positions: {SYM: {q}}, trades: [{d, side, sym, qty, p}] }  (trades newest first, as stored)
 * bars:  Map or object  SYM -> [{t: 'YYYY-MM-DD', c}] ascending
 * fx:    function (sym) -> USD per unit of the instrument's currency
 * last:  function (sym) -> latest price, used when a symbol has no bars
 * dates: ascending ISO dates to value the portfolio on
 * Returns an array of net asset values (USD), one per date.
 */
export function navSeries(book, bars, fx, last, dates) {
  const get = (s) => (bars instanceof Map ? bars.get(s) : bars[s]) || [];
  const q = {};
  for (const [s, p] of Object.entries(book.positions || {})) q[s] = p.q;
  let cash = book.cash || 0;
  const chrono = [...(book.trades || [])].reverse();
  // undo every recorded trade to get the book as it was before the first of them
  for (const t of chrono) {
    const sg = sign(t.side);
    q[t.sym] = (q[t.sym] || 0) - sg * t.qty;
    cash += sg * t.qty * t.p * fx(t.sym);
  }
  const ptr = {};
  const px = (s, d) => {
    const b = get(s);
    if (!b.length) return last(s) || 0;
    let i = ptr[s] ?? 0;
    while (i + 1 < b.length && b[i + 1].t <= d) i++;
    ptr[s] = i;
    return b[i].c;
  };
  let next = 0;
  return dates.map((d) => {
    while (next < chrono.length && chrono[next].d <= d) {
      const t = chrono[next++];
      const sg = sign(t.side);
      q[t.sym] = (q[t.sym] || 0) + sg * t.qty;
      cash -= sg * t.qty * t.p * fx(t.sym);
    }
    let v = cash;
    for (const s of Object.keys(q)) if (Math.abs(q[s]) > 1e-9) v += q[s] * px(s, d) * fx(s);
    return v;
  });
}

/** Largest peak-to-trough fall of a value series, as a negative fraction (0 if it never fell). */
export function maxDrawdown(vs) {
  let peak = -Infinity;
  let worst = 0;
  for (const v of vs) {
    if (v > peak) peak = v;
    if (peak > 0) worst = Math.min(worst, v / peak - 1);
  }
  return worst;
}
