import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { applyFactors, factorsFromIsYatirim } from '../adjustments.js';
import { createApi } from '../data.js';

const fixture = JSON.parse(await readFile(new URL('./fixtures/adjusted-prices.json', import.meta.url), 'utf8'));
const ohlc = ({ open, high, low, close }) => ({ open, high, low, close });

for (const [symbol, expected] of [['ASELS', '18.00'], ['THYAO', '27.00']]) {
  test(symbol + ' adjusts all bulletin prices with the verified closing factor', () => {
    // Fictional factors apply equally to all OHLC fields.
    const { provider, bars } = fixture[symbol];
    const original = structuredClone(bars);
    const adjusted = applyFactors(bars, factorsFromIsYatirim(provider));
    const [bar] = adjusted.bars;
    assert.equal(bar.close.toFixed(2), expected);
    const k = provider.value[0].HGDG_KAPANIS / provider.value[0].HG_KAPANIS;
    for (const key of Object.keys(ohlc(bar))) assert.equal(bar[key], original[0][key] * k);
    assert.deepEqual(bar.raw, ohlc(original[0]));
    assert.deepEqual(bars, original);
    assert.equal(bar.volume, bars[0].volume);
    assert.equal(adjusted.adjustedDays, 1);
    assert.equal(adjusted.unadjustedDays, 0);
  });
}

test('SASA fictional 1:8 split removes the apparent overnight loss', () => {
  const { bars, provider } = fixture.SASA;
  const adjusted = applyFactors(bars, factorsFromIsYatirim(provider));
  assert.equal(adjusted.adjustedDays, 2);
  const change = series => (series[1].close / series[0].close - 1) * 100;
  assert.equal(change(bars).toFixed(2), '-87.25');
  assert.deepEqual(adjusted.bars.map(bar => bar.close), [10, 10.2]);
  assert.equal(change(adjusted.bars).toFixed(2), '2.00');
  assert.equal(adjusted.bars[1].change, null);
});

test('mismatched closes and missing dates keep their raw OHLC without borrowing a future factor', () => {
  const { bars, provider } = fixture.SASA;
  const row = provider.value[0];
  const result = applyFactors(bars, factorsFromIsYatirim({ ok: true, value: [
    { ...provider.value[1], HG_KAPANIS: bars[1].close + 0.006 },
  ] }));
  assert.deepEqual(result.dateStatus, { '2024-08-09': 'adjustment-missing', '2024-08-12': 'adjustment-mismatch' });
  assert.deepEqual(result.bars, bars.map(bar => ({ ...bar, raw: ohlc(bar) })));
  assert.equal(result.adjustedDays, 0);
  assert.equal(result.unadjustedDays, 2);
  const atBoundary = { ...row, HG_KAPANIS: row.HG_KAPANIS + 0.005 };
  assert.equal(applyFactors(bars, factorsFromIsYatirim({ ok: true, value: [atBoundary] })).adjustedDays, 1);
});

const archive = {
  read: async date => fixture.SASA.bars.filter(bar => bar.time === date).map(bar => ['SASA', bar]),
};
const url = basis => new URL('http://localhost/api/stocks/SASA/chart?range=5Y&end=2024-08-12' +
  (basis == null ? '' : '&basis=' + basis));

test('chart basis preserves raw callers and shares one factor snapshot across pages and API instances', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'launchpad-factor-test-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const factorCacheDirectory = pathToFileURL(temp + sep);
  let downloads = 0;
  const transport = async (address, options) => {
    const request = new URL(address);
    assert.equal(request.host, 'www.isyatirim.com.tr');
    assert.equal(request.pathname, '/_layouts/15/Isyatirim.Website/Common/Data.aspx/HisseTekil');
    assert.equal(request.searchParams.get('hisse'), 'SASA');
    assert.equal(request.searchParams.get('startdate'), '12-08-2019');
    assert.equal(request.searchParams.get('enddate'), '12-08-2024');
    assert.ok(options.headers['User-Agent']);
    downloads++;
    return Response.json(fixture.SASA.provider);
  };
  const start = () => createApi({ archive, transport, getKey: () => '', factorCacheDirectory, dailyHistory: 'bulletin' });
  const api = start();
  const raw = await api(url());
  assert.equal(raw.priceBasis, 'raw');
  assert.deepEqual((await api(url('raw'))).bars, raw.bars);
  assert.equal(downloads, 0);
  await assert.rejects(api(url('unknown')), { status: 400 });
  const before = url('adjusted');
  before.searchParams.set('before', '2024-08-09');
  const [adjusted, earlier] = await Promise.all([api(url('adjusted')), api(before)]);
  assert.equal(adjusted.priceBasis, 'adjusted');
  assert.equal(adjusted.adjustmentSource, 'İş Yatırım');
  assert.equal(adjusted.sourceId, 'bist-official-daily-bulletin+isyatirim-adjustment');
  assert.deepEqual(adjusted.bars.map(bar => bar.raw), raw.bars.map(ohlc));
  assert.equal(adjusted.adjustedDays, 2);
  assert.equal(adjusted.unadjustedDays, 0);
  assert.equal(adjusted.dateStatus['2024-08-08'], 'not-in-bulletin');
  assert.equal(earlier.adjustedDays, 1);
  assert.deepEqual((await start()(url('adjusted'))).bars, adjusted.bars);
  assert.equal(downloads, 1);
});

test('a failed provider returns raw data and counts, and the next request can recover', async () => {
  let attempts = 0;
  const api = createApi({ archive, getKey: () => '', factorCacheDirectory: null, dailyHistory: 'bulletin',
    transport: async () => ++attempts === 1 ? new Response(null, { status: 503 }) : Response.json(fixture.SASA.provider),
  });
  const chart = await api(url('adjusted'));
  assert.equal(chart.priceBasis, 'raw');
  assert.equal(chart.sourceId, 'bist-official-daily-bulletin');
  assert.equal(chart.adjustmentUnavailable, true);
  assert.equal(chart.adjustedDays, 0);
  assert.equal(chart.unadjustedDays, 2);
  assert.equal(chart.dateStatus['2024-08-09'], 'adjustment-missing');
  assert.deepEqual(chart.bars.map(ohlc), fixture.SASA.bars.map(ohlc));
  assert.equal((await api(url('adjusted'))).adjustedDays, 2);
});

test('1G adjusts a verified bulletin close and identifies the raw basis of five-minute bars', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2024-08-12T10:00:00Z') });
  const request = new URL('http://localhost/api/stocks/SASA/chart?range=1G&basis=adjusted');
  const dailyApi = createApi({
    archive, getKey: () => '', factorCacheDirectory: null,
    transport: async address => address.includes('isyatirim.com.tr') ?
      Response.json(fixture.SASA.provider) : new Response(null, { status: 404 }),
  });
  const close = await dailyApi(request);
  assert.equal(close.closeOnly, true);
  assert.equal(close.priceBasis, 'adjusted');
  assert.equal(close.adjustedDays, 1);
  assert.equal(close.bars[0].time, '2024-08-09');
  assert.equal(close.bars[0].close, 10);
  assert.equal(close.bars[0].raw.close, 80);

  const intradayApi = createApi({
    getKey: () => 'test', factorCacheDirectory: null,
    transport: async () => Response.json({ data: [
      { ts_ms: Date.now(), open: 5.6, high: 5.61, low: 5.58, close: 5.59, volume: 10 },
    ] }),
  });
  const intraday = await intradayApi(request);
  assert.equal(intraday.priceBasis, 'raw');
  assert.equal(intraday.sourceId, 'datacedar-raw-bars');
  assert.equal(intraday.adjustmentUnavailable, true);
  assert.equal(intraday.unadjustedDays, 1);
  assert.equal(intraday.dateStatus['2024-08-12'], 'adjustment-unavailable');
});
