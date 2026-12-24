// Real market data from Yahoo Finance's public JSON endpoints, normalized into the small
// shapes the terminal uses. Browsers can't call Yahoo directly (CORS), so serve.mjs runs
// this on the PC. Quotes, options and fundamentals need Yahoo's session cookie + crumb,
// which this module collects the way a browser would.

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36';
const Q1 = 'https://query1.finance.yahoo.com';
const Q2 = 'https://query2.finance.yahoo.com';

export class YahooError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export function createYahoo({ fetchImpl = fetch } = {}) {
  const jar = new Map();
  let crumb = null;
  const cache = new Map();

  async function request(url) {
    const headers = { 'user-agent': UA, accept: 'application/json,text/plain,*/*' };
    if (jar.size) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
    let res;
    try {
      res = await fetchImpl(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(15000) });
    } catch (err) {
      if (err?.name === 'TimeoutError' || err?.name === 'AbortError') throw Object.assign(new YahooError("Yahoo Finance didn't answer within 15 s (timeout)", 504), { http: 'timeout' });
      throw Object.assign(new YahooError(`Yahoo Finance couldn't be reached (${err?.message || 'network error'})`, 502), { http: 'network' });
    }
    for (const c of res.headers.getSetCookie?.() || []) {
      const [pair] = c.split(';');
      const eq = pair.indexOf('=');
      if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
    return { status: res.status, text: await res.text() };
  }

  async function json(url) {
    const r = await request(url);
    if (r.status !== 200) throw Object.assign(new YahooError(`Yahoo Finance answered HTTP ${r.status}`, r.status), { http: r.status });
    try {
      return JSON.parse(r.text);
    } catch {
      throw new YahooError('Yahoo sent something that is not JSON', 502);
    }
  }

  async function getCrumb(refresh) {
    if (crumb && !refresh && Date.now() - crumb.at < 60 * 60e3) return crumb.value;
    await request('https://fc.yahoo.com/').catch(() => null); // only sets the session cookie
    const r = await request(`${Q2}/v1/test/getcrumb`);
    const value = String(r.text || '').trim();
    if (r.status !== 200 || !value || value.includes('<')) throw new YahooError('Yahoo refused to issue a session crumb', r.status || 502);
    crumb = { value, at: Date.now() };
    return value;
  }

  // For endpoints that need the crumb: retry once with a fresh one on 401/403.
  async function withCrumb(make) {
    try {
      return await json(make(await getCrumb(false)));
    } catch (err) {
      if (err.status !== 401 && err.status !== 403) throw err;
      return json(make(await getCrumb(true)));
    }
  }

  // Slow data (statements, profile, details, events, ETF holdings, filings) is also kept as "last good". If Yahoo
  // then refuses (HTTP 429, outage), the last good copy is served for up to `keep` ms and the fact is counted, so
  // screens keep working and STATUS / the top bar can say that some figures are saved ones. Prices and option
  // chains never take part: an old price must not pass as a current one.
  const WEEK = 7 * 24 * 3600e3;
  const lastGood = new Map(); // key -> { at, v }
  const stale = { count: 0, lastAt: 0, oldestMs: 0 };
  function cached(key, ttl, fn, keep = 0) {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < ttl) return hit.p;
    const p = fn().then((v) => {
      if (keep) lastGood.set(key, { at: Date.now(), v });
      return v;
    }, (err) => {
      cache.delete(key);
      const g = keep && lastGood.get(key);
      if (!g || Date.now() - g.at > keep) throw err;
      stale.count++;
      stale.lastAt = Date.now();
      stale.oldestMs = Math.max(stale.oldestMs, Date.now() - g.at);
      cache.set(key, { at: Date.now() - ttl + 60e3, p: Promise.resolve(g.v) }); // ask Yahoo again in a minute
      return g.v;
    });
    cache.set(key, { at: Date.now(), p });
    return p;
  }
  /** What was served from saved copies lately: { count, lastAt, oldestMs }. */
  const staleInfo = () => ({ ...stale, active: stale.lastAt > 0 && Date.now() - stale.lastAt < 10 * 60e3 });

  const raw = (v) => (v && typeof v === 'object' ? (Number.isFinite(v.raw) ? v.raw : null) : Number.isFinite(v) ? v : null);
  const n = (v) => (Number.isFinite(v) ? v : null);

  // ---- charts ------------------------------------------------------------------------------

  async function chart(symbol, range, interval) {
    const key = `chart:${symbol}:${range}:${interval}`;
    const ttl = interval === '1d' ? 30 * 60e3 : 45e3;
    return cached(key, ttl, async () => {
      const data = await json(`${Q1}/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=${interval}&includePrePost=false`);
      const res = data?.chart?.result?.[0];
      if (!res) throw new YahooError(data?.chart?.error?.description || `No chart for ${symbol}`, 404);
      return normalizeChart(res, interval);
    });
  }

  // Ten years of daily closes with dividends and splits counted in (Yahoo's "adjusted close"), for comparing
  // returns. Prices, so no saved copy is served when Yahoo refuses.
  async function totalReturn(symbol) {
    return cached(`tr:${symbol}`, 30 * 60e3, async () => {
      const data = await json(`${Q1}/v8/finance/chart/${encodeURIComponent(symbol)}?range=10y&interval=1d&includePrePost=false&events=div%2Csplit`);
      const res = data?.chart?.result?.[0];
      if (!res) throw new YahooError(data?.chart?.error?.description || `No chart for ${symbol}`, 404);
      const m = res.meta || {};
      const adj = res.indicators?.adjclose?.[0]?.adjclose;
      const values = adj || res.indicators?.quote?.[0]?.close || [];
      const day = new Intl.DateTimeFormat('en-CA', { timeZone: m.exchangeTimezoneName || 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
      const bars = new Map(); // one close per day (Yahoo can repeat the latest one)
      (res.timestamp || []).forEach((t, i) => { if (values[i] > 0) bars.set(day.format(new Date(t * 1000)), values[i]); });
      if (bars.size < 2) throw new YahooError(`Yahoo has no price history for ${symbol}`, 404);
      return { symbol: m.symbol || symbol, name: m.longName || m.shortName || symbol, currency: m.currency || 'USD', adjusted: !!adj, bars: [...bars].map(([t, c]) => ({ t, c })).sort((a, b) => (a.t < b.t ? -1 : 1)) };
    });
  }

  function normalizeChart(res, interval) {
    const m = res.meta || {};
    const ts = res.timestamp || [];
    const q = res.indicators?.quote?.[0] || {};
    const bars = [];
    for (let i = 0; i < ts.length; i++) {
      const c = q.close?.[i];
      if (!Number.isFinite(c)) continue; // Yahoo pads gaps with nulls
      const o = n(q.open?.[i]) ?? c;
      bars.push({ ts: ts[i], o, h: n(q.high?.[i]) ?? Math.max(o, c), l: n(q.low?.[i]) ?? Math.min(o, c), c, v: n(q.volume?.[i]) ?? 0 });
    }
    const tz = m.exchangeTimezoneName || 'America/New_York';
    const day = (t) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t * 1000));
    if (interval === '1d') for (const b of bars) b.t = day(b.ts);
    return {
      meta: {
        symbol: m.symbol, currency: m.currency, name: m.longName || m.shortName || m.symbol, type: m.instrumentType,
        price: n(m.regularMarketPrice), prevClose: n(m.chartPreviousClose ?? m.previousClose), high: n(m.regularMarketDayHigh), low: n(m.regularMarketDayLow),
        volume: n(m.regularMarketVolume), hi52: n(m.fiftyTwoWeekHigh), lo52: n(m.fiftyTwoWeekLow), time: n(m.regularMarketTime), tz,
        session: m.currentTradingPeriod?.regular ? { start: m.currentTradingPeriod.regular.start, end: m.currentTradingPeriod.regular.end } : null,
      },
      bars,
    };
  }

  // ---- quotes (batched; falls back to chart metadata when the quote API refuses) -----------

  async function quotes(symbols, { fallback = true } = {}) {
    const out = {};
    const chunks = [];
    for (let i = 0; i < symbols.length; i += 50) chunks.push(symbols.slice(i, i + 50));
    let failed = false;
    for (const chunk of chunks) {
      try {
        const data = await cached(`q:${chunk.join(',')}`, 10e3, () => withCrumb((c) => `${Q1}/v7/finance/quote?symbols=${encodeURIComponent(chunk.join(','))}&crumb=${encodeURIComponent(c)}`));
        for (const r of data?.quoteResponse?.result || []) out[r.symbol] = normalizeQuote(r);
      } catch {
        failed = true;
      }
    }
    const missing = symbols.filter((s) => !out[s]);
    if (missing.length && fallback) {
      // Slower path: one chart call per symbol, a few at a time.
      await pool(missing, 6, async (s) => {
        try {
          const ch = await chart(s, '1d', '5m');
          const m = ch.meta;
          const first = ch.bars[0];
          out[s] = { symbol: s, name: m.name, currency: m.currency, price: m.price, prevClose: m.prevClose, open: first?.o ?? null, high: m.high, low: m.low, volume: m.volume, hi52: m.hi52, lo52: m.lo52, time: m.time, source: 'chart' };
        } catch {
          // leave it out; the client keeps its last value
        }
      });
    }
    return { quotes: out, degraded: failed };
  }

  function normalizeQuote(r) {
    const divY = n(r.trailingAnnualDividendYield) != null ? r.trailingAnnualDividendYield * 100 : n(r.dividendYield);
    return {
      symbol: r.symbol, name: r.longName || r.shortName || r.symbol, currency: r.currency, type: r.quoteType,
      price: n(r.regularMarketPrice), prevClose: n(r.regularMarketPreviousClose), open: n(r.regularMarketOpen),
      high: n(r.regularMarketDayHigh), low: n(r.regularMarketDayLow), volume: n(r.regularMarketVolume), avgVolume: n(r.averageDailyVolume3Month),
      bid: n(r.bid) || null, ask: n(r.ask) || null, bidSize: n(r.bidSize), askSize: n(r.askSize),
      marketCap: n(r.marketCap), shares: n(r.sharesOutstanding), pe: n(r.trailingPE), eps: n(r.epsTrailingTwelveMonths), epsForward: n(r.epsForward),
      divYield: divY, hi52: n(r.fiftyTwoWeekHigh), lo52: n(r.fiftyTwoWeekLow), chg52: n(r.fiftyTwoWeekChangePercent),
      earnings: n(r.earningsTimestamp) ?? n(r.earningsTimestampStart), earningsStart: n(r.earningsTimestampStart), earningsEnd: n(r.earningsTimestampEnd),
      marketState: r.marketState || null, time: n(r.regularMarketTime), source: 'quote',
    };
  }

  // ---- news --------------------------------------------------------------------------------

  async function news(query, count = 20) {
    return cached(`news:${query}:${count}`, 5 * 60e3, async () => {
      const data = await json(`${Q2}/v1/finance/search?q=${encodeURIComponent(query)}&quotesCount=0&newsCount=${count}&enableFuzzyQuery=false`);
      return (data.news || []).map((x) => ({
        id: x.uuid, headline: x.title, source: x.publisher, link: x.link, t: (x.providerPublishTime || 0) * 1000, tickers: x.relatedTickers || [],
      }));
    });
  }

  // ---- symbol search -------------------------------------------------------------------------

  async function search(q) {
    return cached(`search:${q}`, 10 * 60e3, async () => {
      const data = await json(`${Q2}/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=10&newsCount=0&enableFuzzyQuery=false`);
      return (data.quotes || []).filter((x) => x.symbol && x.quoteType).map((x) => ({
        symbol: x.symbol, name: x.longname || x.shortname || x.symbol, type: x.quoteType, exchange: x.exchDisp || x.exchange || '',
      }));
    });
  }

  // ---- fundamentals --------------------------------------------------------------------------

  async function profile(symbol) {
    return cached(`profile:${symbol}`, 30 * 60e3, async () => {
      const modules = 'assetProfile,financialData,defaultKeyStatistics,recommendationTrend,upgradeDowngradeHistory,incomeStatementHistory,calendarEvents,summaryDetail';
      const data = await withCrumb((c) => `${Q2}/v10/finance/quoteSummary/${encodeURIComponent(symbol)}?modules=${modules}&crumb=${encodeURIComponent(c)}`);
      const r = data?.quoteSummary?.result?.[0];
      if (!r) throw new YahooError(`No fundamentals for ${symbol}`, 404);
      const ap = r.assetProfile || {};
      const fd = r.financialData || {};
      const ks = r.defaultKeyStatistics || {};
      const sd = r.summaryDetail || {};
      const trend = (r.recommendationTrend?.trend || []).find((t) => t.period === '0m') || r.recommendationTrend?.trend?.[0] || null;
      return {
        summary: ap.longBusinessSummary || null, sector: ap.sector || null, industry: ap.industry || null, employees: n(ap.fullTimeEmployees),
        country: ap.country || null, website: ap.website || null,
        targetMean: raw(fd.targetMeanPrice), targetHigh: raw(fd.targetHighPrice), targetLow: raw(fd.targetLowPrice),
        recMean: raw(fd.recommendationMean), recKey: fd.recommendationKey || null, analysts: raw(fd.numberOfAnalystOpinions),
        revenue: raw(fd.totalRevenue), revenueGrowth: raw(fd.revenueGrowth), grossMargin: raw(fd.grossMargins), operatingMargin: raw(fd.operatingMargins),
        ebitdaMargin: raw(fd.ebitdaMargins), profitMargin: raw(fd.profitMargins), ebitda: raw(fd.ebitda), debt: raw(fd.totalDebt), cash: raw(fd.totalCash),
        fcf: raw(fd.freeCashflow), roe: raw(fd.returnOnEquity), debtToEquity: raw(fd.debtToEquity), earningsGrowth: raw(fd.earningsGrowth),
        beta: raw(sd.beta) ?? raw(ks.beta), priceToBook: raw(ks.priceToBook), ev: raw(ks.enterpriseValue), evEbitda: raw(ks.enterpriseToEbitda), forwardPE: raw(ks.forwardPE) ?? raw(sd.forwardPE),
        trend: trend ? { strongBuy: trend.strongBuy || 0, buy: trend.buy || 0, hold: trend.hold || 0, sell: trend.sell || 0, strongSell: trend.strongSell || 0 } : null,
        actions: (r.upgradeDowngradeHistory?.history || []).slice(0, 15).map((h) => ({ t: (h.epochGradeDate || 0) * 1000, firm: h.firm, to: h.toGrade, from: h.fromGrade, action: h.action, target: n(h.currentPriceTarget) })),
        income: (r.incomeStatementHistory?.incomeStatementHistory || []).map((s) => ({
          end: raw(s.endDate), revenue: raw(s.totalRevenue), grossProfit: raw(s.grossProfit), operatingIncome: raw(s.operatingIncome), netIncome: raw(s.netIncome), ebit: raw(s.ebit),
        })).reverse(),
        earningsDates: (r.calendarEvents?.earnings?.earningsDate || []).map(raw).filter(Boolean).map((s) => s * 1000),
        epsEstimate: raw(r.calendarEvents?.earnings?.earningsAverage), revenueEstimate: raw(r.calendarEvents?.earnings?.revenueAverage),
      };
    }, WEEK);
  }

  // ---- financial statements, earnings, ownership, dividends -----------------------------------

  // Line items per statement, as named in Yahoo's fundamentals time series (prefixed with
  // "annual" or "quarterly" in the request).
  const STATEMENTS = {
    income: ['TotalRevenue', 'CostOfRevenue', 'GrossProfit', 'ResearchAndDevelopment', 'SellingGeneralAndAdministration', 'OperatingIncome', 'InterestExpense', 'PretaxIncome', 'TaxProvision', 'NetIncome', 'EBITDA', 'DilutedEPS', 'DilutedAverageShares'],
    balance: ['CashAndCashEquivalents', 'CurrentAssets', 'TotalAssets', 'CurrentLiabilities', 'TotalDebt', 'NetDebt', 'TotalLiabilitiesNetMinorityInterest', 'StockholdersEquity', 'RetainedEarnings', 'WorkingCapital', 'OrdinarySharesNumber'],
    cashflow: ['OperatingCashFlow', 'CapitalExpenditure', 'FreeCashFlow', 'DepreciationAndAmortization', 'StockBasedCompensation', 'InvestingCashFlow', 'RepurchaseOfCapitalStock', 'CashDividendsPaid', 'FinancingCashFlow'],
  };

  // Extra line items fetched with the statements but not shown in FA's tables: Meridian's
  // fallback for figures the SEC data lacks (server/fundamentals.mjs).
  const EXTRA = ['LongTermDebtAndCapitalLeaseObligation', 'CurrentDebtAndCapitalLeaseObligation', 'OtherShortTermInvestments', 'Goodwill', 'OtherIntangibleAssets', 'PreferredStock', 'PurchaseOfBusiness', 'RepaymentOfDebt'];
  // The "trailing" series (last 12 months) exist only for income and cash-flow items.
  const TRAILING = [...STATEMENTS.income, ...STATEMENTS.cashflow];

  // Yahoo's fundamentals time series. Without a session crumb Yahoo may answer 200 with an empty list instead of an
  // error, so an empty answer is asked again with the crumb, then once more from the other Yahoo host.
  // If all come back empty, the last answer is returned with Yahoo's own error text in `why`.
  async function timeseries(symbol, types, from, to) {
    const make = (host, crumb) => `${host}/ws/fundamentals-timeseries/v1/finance/timeseries/${encodeURIComponent(symbol)}?symbol=${encodeURIComponent(symbol)}&type=${types}&period1=${from}&period2=${to}${crumb ? `&crumb=${encodeURIComponent(crumb)}` : ''}`;
    const filled = (d) => (d?.timeseries?.result || []).some((r) => Object.entries(r).some(([k, v]) => k !== 'meta' && k !== 'timestamp' && Array.isArray(v) && v.length));
    const attempts = [() => json(make(Q2, null)), () => withCrumb((c) => make(Q2, c)), () => withCrumb((c) => make(Q1, c))];
    let data = null;
    let lastErr = null;
    for (const go of attempts) {
      try {
        data = await go();
        if (filled(data)) return data;
        lastErr = null;
      } catch (err) {
        lastErr = err;
        if (err.status === 429) break; // throttled: asking again now only makes it worse
      }
    }
    if (!data && lastErr) throw lastErr;
    const why = data?.timeseries?.error?.description || data?.timeseries?.error?.code || '';
    data = data || {};
    data.why = why;
    return data;
  }

  // In December 2026 Yahoo stopped filling several line items under their usual names (total revenue, diluted EPS,
  // diluted shares, EBITDA). The same numbers are still served under internal codes, asked for in the same request
  // as <code>_12M / _3M / _TTM. Source: yfinance pull request 3086. OperatingRevenue, EBIT and
  // ReconciledDepreciation are asked for too, as a second way to fill revenue and EBITDA.
  const CODES = { TotalRevenue: 'EQ2CG', DilutedEPS: 'EQ4P8', DilutedAverageShares: 'EQAFC' };
  const SUFFIX = { annual: '12M', quarterly: '3M', trailing: 'TTM' };
  const SPARES = ['OperatingRevenue', 'EBIT', 'ReconciledDepreciation'];
  const typeList = (f, names) => [...names.map((t) => f + t), ...Object.values(CODES).map((c) => `${c}_${SUFFIX[f]}`)].join(',');
  const CODE_NAME = Object.fromEntries(Object.entries(CODES).map(([name, code]) => [code, name]));

  // { periods: ['2022-09-30', ...] (oldest first), rows: { TotalRevenue: { '2022-09-30': 3.9e11 } } }
  // freq: 'annual', 'quarterly' or 'trailing' (last 12 months, at each quarter end).
  async function statements(symbol, freq) {
    const f = freq === 'quarterly' || freq === 'trailing' ? freq : 'annual';
    return cached(`stmt:${symbol}:${f}`, 6 * 60 * 60e3, async () => {
      const types = typeList(f, [...(f === 'trailing' ? TRAILING : [...Object.values(STATEMENTS).flat(), ...EXTRA]), ...SPARES]);
      const now = Math.floor(Date.now() / 1000);
      const data = await timeseries(symbol, types, now - 7 * 365 * 86400, now + 86400);
      const rows = {};
      const coded = {}; // values that came under a code, used only where the usual name has none
      const periods = new Set();
      let currency = null;
      for (const r of data?.timeseries?.result || []) {
        const type = r?.meta?.type?.[0];
        // the values sit under a key named after the type (fall back to any other array)
        const items = (type && r[type]) || Object.entries(r).find(([k, v]) => k !== 'meta' && k !== 'timestamp' && Array.isArray(v))?.[1] || [];
        if (!type) continue;
        const byCode = CODE_NAME[type.split('_')[0]];
        const name = byCode || type.replace(/^(annual|quarterly|trailing)/, '');
        for (const it of items) {
          const v = raw(it?.reportedValue ?? it?.restatedValue);
          if (!it?.asOfDate || v == null) continue;
          if (!currency && it.currencyCode && name !== 'DilutedAverageShares' && name !== 'OrdinarySharesNumber') currency = it.currencyCode;
          ((byCode ? coded : rows)[name] ||= {})[it.asOfDate] = v;
          periods.add(it.asOfDate);
        }
      }
      const derived = {};
      const fill = (name, end, v, note) => {
        if (!Number.isFinite(v) || Number.isFinite(rows[name]?.[end])) return;
        (rows[name] ||= {})[end] = v;
        if (note) derived[name] = { ...derived[name], [end]: note };
      };
      for (const [name, byEnd] of Object.entries(coded)) for (const [end, v] of Object.entries(byEnd)) fill(name, end, v);
      for (const end of periods) {
        fill('TotalRevenue', end, rows.OperatingRevenue?.[end], 'operating revenue, as Yahoo gave no total revenue (for a bank or insurer this is lower than the total)');
        const ebit = rows.EBIT?.[end];
        const dep = rows.ReconciledDepreciation?.[end];
        if (Number.isFinite(ebit) && Number.isFinite(dep)) fill('EBITDA', end, ebit + dep, 'EBIT + depreciation and amortisation, as Yahoo gave no EBITDA');
      }
      if (!periods.size) throw Object.assign(new YahooError(`Yahoo has no ${f} statements for ${symbol}${data.why ? ` (Yahoo says: ${data.why})` : ''}`, 404), { http: 'empty' });
      // Yahoo leaves TotalDebt out for many companies. Fill it, and say how, in this order:
      // (1) long-term + current debt (each with capital leases) when Yahoo lists those; (2) 0 when the balance sheet exists but
      // lists no debt line at all and interest expense is absent or tiny (a debt-free company). Both are flagged in `derived`.
      if (f !== 'trailing') {
        for (const end of periods) {
          if (Number.isFinite(rows.TotalDebt?.[end])) continue;
          const lt = rows.LongTermDebtAndCapitalLeaseObligation?.[end];
          const cu = rows.CurrentDebtAndCapitalLeaseObligation?.[end];
          if (Number.isFinite(lt) || Number.isFinite(cu)) {
            (rows.TotalDebt ||= {})[end] = (Number.isFinite(lt) ? lt : 0) + (Number.isFinite(cu) ? cu : 0);
            derived.TotalDebt = { ...derived.TotalDebt, [end]: 'long-term debt + current debt, as Yahoo lists them (it gave no total)' };
            continue;
          }
          const assets = rows.TotalAssets?.[end];
          const interest = Math.abs(rows.InterestExpense?.[end] ?? 0);
          if (Number.isFinite(assets) && assets > 0 && Number.isFinite(rows.CashAndCashEquivalents?.[end]) && interest <= 0.005 * assets) {
            (rows.TotalDebt ||= {})[end] = 0;
            derived.TotalDebt = { ...derived.TotalDebt, [end]: 'Yahoo lists no debt of any kind on this balance sheet and almost no interest expense, so taken as 0 (debt-free)' };
          }
        }
      }
      return { freq: f, periods: [...periods].sort().slice(f === 'annual' ? -5 : -8), rows, currency, layout: STATEMENTS, derived };
    }, WEEK);
  }

  // SEC filings as Yahoo lists them: the backup for FILE when the SEC itself refuses.
  async function filings(symbol) {
    return cached(`filings:${symbol}`, 30 * 60e3, async () => {
      const data = await withCrumb((c) => `${Q2}/v10/finance/quoteSummary/${encodeURIComponent(symbol)}?modules=secFilings,quoteType&crumb=${encodeURIComponent(c)}`);
      const r = data?.quoteSummary?.result?.[0];
      const list = (r?.secFilings?.filings || []).map((f) => ({
        form: f.type || '', date: f.date || (f.epochDate ? new Date(f.epochDate * 1000).toISOString().slice(0, 10) : null), reportDate: null,
        description: f.title || '', url: f.edgarUrl || f.exhibits?.[0]?.url || null,
      })).filter((f) => f.url);
      if (!list.length) throw new YahooError(`Yahoo lists no SEC filings for ${symbol}`, 404);
      return { company: r?.quoteType?.longName || r?.quoteType?.shortName || symbol, cik: null, filings: list, edgar: `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${encodeURIComponent(symbol)}`, source: 'Yahoo Finance' };
    }, WEEK);
  }

  // ETF facts: expense ratio, assets, top holdings and sector weights (Yahoo lists the top 10).
  async function etf(symbol) {
    return cached(`etf:${symbol}`, 6 * 60 * 60e3, async () => {
      const modules = 'topHoldings,fundProfile,summaryDetail,defaultKeyStatistics,quoteType,price';
      const data = await withCrumb((c) => `${Q2}/v10/finance/quoteSummary/${encodeURIComponent(symbol)}?modules=${modules}&crumb=${encodeURIComponent(c)}`);
      const r = data?.quoteSummary?.result?.[0];
      if (!r) throw new YahooError(`No fund data for ${symbol}`, 404);
      const th = r.topHoldings || {};
      const fp = r.fundProfile || {};
      const ks = r.defaultKeyStatistics || {};
      const sd = r.summaryDetail || {};
      const type = r.quoteType?.quoteType || null;
      const sectors = (th.sectorWeightings || []).map((o) => Object.entries(o)[0]).filter(([, v]) => raw(v) != null).map(([k, v]) => ({ sector: k, weight: raw(v) })).sort((a, b) => b.weight - a.weight);
      return {
        symbol, type, name: r.price?.longName || r.quoteType?.longName || symbol, family: fp.family || null, category: fp.categoryName || null, legalType: fp.legalType || null,
        expenseRatio: raw(fp.feesExpensesInvestment?.annualReportExpenseRatio) ?? raw(ks.annualReportExpenseRatio) ?? null,
        expenseRatioCategory: raw(fp.feesExpensesInvestmentCat?.annualReportExpenseRatio) ?? null,
        totalAssets: raw(sd.totalAssets) ?? raw(ks.totalAssets) ?? null, yield: raw(sd.yield) ?? null, inception: raw(ks.fundInceptionDate) ?? null,
        holdings: (th.holdings || []).map((h) => ({ symbol: h.symbol || null, name: h.holdingName || h.symbol, weight: raw(h.holdingPercent) })).filter((h) => h.weight != null),
        sectors, stock: raw(th.stockPosition), bond: raw(th.bondPosition), cash: raw(th.cashPosition),
      };
    }, WEEK);
  }

  // Earnings history and estimates, ownership, insider trades and key statistics.
  async function details(symbol) {
    return cached(`details:${symbol}`, 60 * 60e3, async () => {
      const modules = 'earningsHistory,earningsTrend,majorHoldersBreakdown,institutionOwnership,fundOwnership,insiderTransactions,defaultKeyStatistics,summaryDetail,financialData,calendarEvents';
      const data = await withCrumb((c) => `${Q2}/v10/finance/quoteSummary/${encodeURIComponent(symbol)}?modules=${modules}&crumb=${encodeURIComponent(c)}`);
      const r = data?.quoteSummary?.result?.[0];
      if (!r) throw new YahooError(`No details for ${symbol}`, 404);
      const ks = r.defaultKeyStatistics || {};
      const sd = r.summaryDetail || {};
      const fd = r.financialData || {};
      const mh = r.majorHoldersBreakdown || {};
      const holders = (list) => (list || []).map((h) => ({ name: h.organization, pct: raw(h.pctHeld), shares: raw(h.position), value: raw(h.value), date: raw(h.reportDate) })).filter((h) => h.name);
      return {
        earnings: (r.earningsHistory?.history || []).map((h) => ({ quarter: raw(h.quarter), period: h.period, actual: raw(h.epsActual), estimate: raw(h.epsEstimate), surprise: raw(h.surprisePercent) })).filter((h) => h.quarter),
        estimates: (r.earningsTrend?.trend || []).map((t) => ({
          period: t.period, end: t.endDate, growth: raw(t.growth),
          eps: { avg: raw(t.earningsEstimate?.avg), low: raw(t.earningsEstimate?.low), high: raw(t.earningsEstimate?.high), analysts: raw(t.earningsEstimate?.numberOfAnalysts), yearAgo: raw(t.earningsEstimate?.yearAgoEps) },
          revenue: { avg: raw(t.revenueEstimate?.avg), low: raw(t.revenueEstimate?.low), high: raw(t.revenueEstimate?.high), analysts: raw(t.revenueEstimate?.numberOfAnalysts), yearAgo: raw(t.revenueEstimate?.yearAgoRevenue) },
          // how the average EPS estimate moved, and how many analysts raised or cut it (REV)
          trend: { now: raw(t.epsTrend?.current), d7: raw(t.epsTrend?.['7daysAgo']), d30: raw(t.epsTrend?.['30daysAgo']), d60: raw(t.epsTrend?.['60daysAgo']), d90: raw(t.epsTrend?.['90daysAgo']) },
          revisions: { up7: raw(t.epsRevisions?.upLast7days), up30: raw(t.epsRevisions?.upLast30days), down7: raw(t.epsRevisions?.downLast7days), down30: raw(t.epsRevisions?.downLast30days), down90: raw(t.epsRevisions?.downLast90days) },
        })),
        ownership: { insiders: raw(mh.insidersPercentHeld), institutions: raw(mh.institutionsPercentHeld), institutionsFloat: raw(mh.institutionsFloatPercentHeld), institutionCount: raw(mh.institutionsCount) },
        institutions: holders(r.institutionOwnership?.ownershipList),
        funds: holders(r.fundOwnership?.ownershipList),
        insiders: (r.insiderTransactions?.transactions || []).slice(0, 120).map((t) => ({ name: t.filerName, relation: t.filerRelation, text: t.transactionText, date: raw(t.startDate), shares: raw(t.shares), value: raw(t.value) })),
        stats: {
          marketCap: raw(sd.marketCap), ev: raw(ks.enterpriseValue), trailingPE: raw(sd.trailingPE), forwardPE: raw(sd.forwardPE) ?? raw(ks.forwardPE), peg: raw(ks.pegRatio),
          priceToSales: raw(sd.priceToSalesTrailing12Months), priceToBook: raw(ks.priceToBook), evRevenue: raw(ks.enterpriseToRevenue), evEbitda: raw(ks.enterpriseToEbitda),
          grossMargin: raw(fd.grossMargins), operatingMargin: raw(fd.operatingMargins), profitMargin: raw(fd.profitMargins), roe: raw(fd.returnOnEquity), roa: raw(fd.returnOnAssets),
          revenueGrowth: raw(fd.revenueGrowth), earningsGrowth: raw(fd.earningsGrowth), currentRatio: raw(fd.currentRatio), quickRatio: raw(fd.quickRatio), debtToEquity: raw(fd.debtToEquity),
          totalCash: raw(fd.totalCash), totalDebt: raw(fd.totalDebt), fcf: raw(fd.freeCashflow), ocf: raw(fd.operatingCashflow),
          beta: raw(sd.beta) ?? raw(ks.beta), high52: raw(sd.fiftyTwoWeekHigh), low52: raw(sd.fiftyTwoWeekLow), change52: raw(ks['52WeekChange']), ma50: raw(sd.fiftyDayAverage), ma200: raw(sd.twoHundredDayAverage),
          avgVolume: raw(sd.averageVolume), avgVolume10d: raw(sd.averageVolume10days), shares: raw(ks.sharesOutstanding), float: raw(ks.floatShares),
          sharesShort: raw(ks.sharesShort), shortRatio: raw(ks.shortRatio), shortFloat: raw(ks.shortPercentOfFloat), sharesShortPrior: raw(ks.sharesShortPriorMonth), shortDate: raw(ks.dateShortInterest), sharesOut: raw(ks.sharesOutstanding),
          dividendRate: raw(sd.dividendRate), dividendYield: raw(sd.dividendYield), payoutRatio: raw(sd.payoutRatio), exDividend: raw(sd.exDividendDate), avgYield5y: raw(sd.fiveYearAvgDividendYield),
          bookValue: raw(ks.bookValue), trailingEps: raw(ks.trailingEps), forwardEps: raw(ks.forwardEps), lastSplit: ks.lastSplitFactor || null, lastSplitDate: raw(ks.lastSplitDate),
          fiscalYearEnd: raw(ks.lastFiscalYearEnd), mostRecentQuarter: raw(ks.mostRecentQuarter),
        },
      };
    }, WEEK);
  }

  // Every dividend and split on record (the chart endpoint's corporate-action events).
  async function events(symbol) {
    return cached(`events:${symbol}`, 6 * 60 * 60e3, async () => {
      const data = await json(`${Q1}/v8/finance/chart/${encodeURIComponent(symbol)}?range=max&interval=1mo&events=div%2Csplit`);
      const res = data?.chart?.result?.[0];
      if (!res) throw new YahooError(`No history for ${symbol}`, 404);
      const ev = res.events || {};
      const dividends = Object.values(ev.dividends || {}).map((d) => ({ date: d.date, amount: n(d.amount) })).filter((d) => d.amount != null).sort((a, b) => b.date - a.date);
      const splits = Object.values(ev.splits || {}).map((x) => ({ date: x.date, ratio: x.splitRatio || `${x.numerator}:${x.denominator}`, factor: n(x.numerator) / (n(x.denominator) || 1) })).sort((a, b) => b.date - a.date);
      return { dividends, splits, currency: res.meta?.currency || null, price: n(res.meta?.regularMarketPrice) };
    }, WEEK);
  }

  // ---- options -----------------------------------------------------------------------------

  async function options(symbol, date) {
    return cached(`opt:${symbol}:${date || ''}`, 60e3, async () => {
      const data = await withCrumb((c) => `${Q2}/v7/finance/options/${encodeURIComponent(symbol)}?crumb=${encodeURIComponent(c)}${date ? `&date=${date}` : ''}`);
      const r = data?.optionChain?.result?.[0];
      if (!r) throw new YahooError(`No options listed for ${symbol}`, 404);
      const leg = (o) => ({ strike: n(o.strike), last: n(o.lastPrice), bid: n(o.bid), ask: n(o.ask), iv: n(o.impliedVolatility), volume: n(o.volume) ?? 0, oi: n(o.openInterest) ?? 0, itm: !!o.inTheMoney });
      const set = r.options?.[0] || {};
      return {
        expirations: r.expirationDates || [], expiration: set.expirationDate ?? null, spot: n(r.quote?.regularMarketPrice),
        calls: (set.calls || []).map(leg), puts: (set.puts || []).map(leg),
      };
    });
  }

  // ---- STATUS: one fresh (never cached) request for each kind of Yahoo data -----------------
  const empty = (what) => Object.assign(new YahooError(`Yahoo Finance answered, but without ${what}`, 502), { http: 'empty' });
  const probe = {
    async prices() {
      const d = await json(`${Q1}/v8/finance/chart/AAPL?range=5d&interval=1d&includePrePost=false`);
      const r = d?.chart?.result?.[0];
      const last = r ? normalizeChart(r, '1d').bars.pop() : null;
      if (!last) throw empty('price history');
      return `AAPL closed at ${last.c.toFixed(2)} on ${last.t}`;
    },
    async quotes() {
      const d = await withCrumb((c) => `${Q1}/v7/finance/quote?symbols=AAPL&crumb=${encodeURIComponent(c)}`);
      const q = d?.quoteResponse?.result?.[0];
      if (!Number.isFinite(q?.regularMarketPrice)) throw empty('a quote');
      return `AAPL last price ${q.regularMarketPrice.toFixed(2)}`;
    },
    async financials() {
      const now = Math.floor(Date.now() / 1000);
      const data = await timeseries('AAPL', typeList('annual', ['TotalRevenue', 'OperatingRevenue']), now - 7 * 365 * 86400, now + 86400);
      const result = data?.timeseries?.result || [];
      const ends = (type) => result.flatMap((r) => r[type] || []).filter((x) => x?.asOfDate).map((x) => x.asOfDate).sort();
      const usual = ends('annualTotalRevenue');
      const other = [...ends(`${CODES.TotalRevenue}_${SUFFIX.annual}`), ...ends('annualOperatingRevenue')].sort();
      if (!usual.length && !other.length) throw empty(`financial statements${data.why ? ` (Yahoo says: ${data.why})` : ''}`);
      return usual.length
        ? `AAPL annual statements up to ${usual.pop()}`
        : `AAPL annual statements up to ${other.pop()} (Yahoo's usual revenue field is empty, so its other one is used)`;
    },
  };

  return { staleInfo, chart, totalReturn, quotes, news, search, profile, options, statements, details, events, filings, etf, normalizeChart, normalizeQuote, probe };
}

export async function pool(items, size, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (i < items.length) {
      const k = i++;
      await fn(items[k], k);
    }
  });
  await Promise.all(workers);
}
