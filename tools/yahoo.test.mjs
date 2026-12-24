// How Meridian reads Yahoo's statements: node tools/yahoo.test.mjs
import assert from 'node:assert/strict';
import { createYahoo } from '../server/yahoo.mjs';

const END = '2025-09-30';
let checks = 0;
const ok = (value, expected, what) => { assert.deepEqual(value, expected, what); checks++; console.log('ok  ', what); };

// values: { typeName: number }. Types asked for but not listed come back as a bare meta block, as Yahoo does.
function fake(values, { needsCrumb = false, status = 200 } = {}) {
  const asked = [];
  const fetchImpl = async (url) => {
    const u = new URL(url);
    if (u.hostname === 'fc.yahoo.com') return new Response('', { status: 404 });
    if (u.pathname.endsWith('getcrumb')) return new Response('abc');
    asked.push(u);
    if (status !== 200) return new Response('no', { status });
    const hidden = needsCrumb && !u.searchParams.get('crumb');
    const result = u.searchParams.get('type').split(',').map((type) => {
      if (hidden || !(type in values)) return { meta: { type: [type] } };
      const key = /_/.test(type) ? 'restatedValue' : 'reportedValue';
      return { meta: { type: [type] }, [type]: [{ asOfDate: END, currencyCode: 'USD', [key]: { raw: values[type] } }] };
    });
    return new Response(JSON.stringify({ timeseries: { result, error: null } }));
  };
  return { asked, yahoo: createYahoo({ fetchImpl }) };
}

// Yahoo as it answers since December 2026
let t = fake({ EQ2CG_12M: 400, EQ4P8_12M: 6, EQAFC_12M: 15, annualOperatingRevenue: 390, annualEBIT: 100, annualReconciledDepreciation: 10, annualNetIncome: 90 });
let s = await t.yahoo.statements('AAPL', 'annual');
ok([s.rows.TotalRevenue[END], s.rows.DilutedEPS[END], s.rows.DilutedAverageShares[END]], [400, 6, 15], 'revenue, EPS and shares are read from the codes');
ok([s.rows.EBITDA[END], /EBIT \+/.test(s.derived.EBITDA[END])], [110, true], 'EBITDA is EBIT + depreciation, and says so');
ok(/AAPL annual statements up to 2025-09-30 .*other/.test(await t.yahoo.probe.financials()), true, 'STATUS passes and says the usual field is empty');

t = fake({ EQ2CG_3M: 100 });
ok((await t.yahoo.statements('AAPL', 'quarterly')).rows.TotalRevenue[END], 100, 'quarterly uses the _3M code');
t = fake({ EQ2CG_TTM: 410 });
ok((await t.yahoo.statements('AAPL', 'trailing')).rows.TotalRevenue[END], 410, 'trailing uses the _TTM code');

t = fake({ annualOperatingRevenue: 390 });
s = await t.yahoo.statements('JPM', 'annual');
ok([s.rows.TotalRevenue[END], /operating revenue/.test(s.derived.TotalRevenue[END])], [390, true], 'operating revenue is the last resort, and says so');

t = fake({ annualTotalRevenue: 500, EQ2CG_12M: 400 });
s = await t.yahoo.statements('AAPL', 'annual');
ok([s.rows.TotalRevenue[END], s.derived.TotalRevenue], [500, undefined], 'the usual field wins when Yahoo fills it');

t = fake({ annualTotalRevenue: 500 }, { needsCrumb: true });
ok((await t.yahoo.statements('AAPL', 'annual')).rows.TotalRevenue[END], 500, 'an empty answer is asked again with the crumb');

t = fake({}, { status: 429 });
await assert.rejects(t.yahoo.statements('AAPL', 'annual'), /429/);
ok(t.asked.length, 1, 'a throttled answer is not asked again');

t = fake({});
await assert.rejects(t.yahoo.probe.financials(), /without financial statements/);
ok(t.asked.every((u) => u.searchParams.get('type').split(',').length <= 60), true, 'requests stay small');
// BENCH: ten years of prices with dividends counted in
const day = (d) => Date.parse(`${d}T15:00:00Z`) / 1000;
const y = createYahoo({ fetchImpl: async () => new Response(JSON.stringify({ chart: { result: [{
  meta: { symbol: 'QQQ', currency: 'USD' }, timestamp: [day('2025-01-02'), day('2025-01-03'), day('2025-01-06'), day('2025-01-06')],
  indicators: { quote: [{ close: [100, 101, 102, 103] }], adjclose: [{ adjclose: [90, null, 92, 93] }] },
}] } })) });
const tr = await y.totalReturn('QQQ');
ok([tr.adjusted, tr.bars.map((b) => b.c)], [true, [90, 93]], 'dividend-adjusted closes, gaps skipped, one per day');
console.log(`${checks} checks`);
