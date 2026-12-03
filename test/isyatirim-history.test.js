import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { createApi } from '../data.js';
import { parseDailyHistory } from '../isyatirim-history.js';
import { applyFactors } from '../adjustments.js';
import { computeTechnical } from '../public/technical.js';
import { historyStart, isVerifiedDailyPage, loadRangePages, pageEnds } from '../public/chart-range.js';

const fixture = JSON.parse(await readFile(new URL('./fixtures/isyatirim-daily-history.json', import.meta.url), 'utf8'));
const end = '2026-12-02';
const today = () => Date.parse('2026-12-03T12:00:00Z');
const from = '2021-12-02';
const csv = (date, close = 24.5, symbol = 'THYAO', volume = 123456) => zipSync({ 'prices.csv': strToU8(
  'TARIH;ISLEM KODU;ACILIS FIYATI;EN DUSUK FIYAT;EN YUKSEK FIYAT;KAPANIS FIYATI;TOPLAM ISLEM ADEDI\n' +
  `${date};${symbol}.E;24.25;24;25;${close};${volume}`) });
function setup({ json = fixture.THYAO, officialClose = 24.5, officialDate = end, failed = false, bulletinFailed = false, volume } = {}) {
  const seen = [];
  const api = createApi({ now: today, getKey: () => '', factorCacheDirectory: null, reportCacheDirectory: null,
    transport: async (address, options) => {
      seen.push({ address, options });
      if (address.includes('isyatirim.com.tr')) return failed ? new Response(null, { status: 503 }) : Response.json(json);
      if (bulletinFailed) throw new Error('offline BIST');
      const date = address.match(/thb(\d{4})(\d{2})(\d{2})1.zip$/)?.slice(1).join('-');
      return date === officialDate ? new Response(csv(date, officialClose, 'THYAO', volume)) : new Response(null, { status: 404 });
    },
  });
  return { api, seen, chart: (basis = 'raw', range = '5Y', date = end) => api(new URL(`http://local/api/stocks/THYAO/chart?range=${range}&basis=${basis}&end=${date}`)) };
}

for (const symbol of ['THYAO', 'GARAN', 'MEYSU']) {
  test(`${symbol}: fictional HisseTekil rows keep raw high/low/close, missing open and share volume`, () => {
    const { bars, factors } = parseDailyHistory(fixture[symbol], symbol, from, end);
    assert.equal(bars.length, 2);
    for (const [i, bar] of bars.entries()) {
      const row = fixture[symbol].value[i];
      assert.equal(bar.open, null);
      assert.equal(bar.volume, null);
      assert.equal(bar.turnover, row.HG_HACIM);
      assert.equal(bar.close, row.HG_KAPANIS);
      assert.equal(bar.high, row.HG_MAX);
      assert.equal(bar.low, row.HG_MIN);
      assert.equal(bar.timestamp, Date.parse(bar.time));
      assert.equal(factors.get(bar.time).k, row.HGDG_KAPANIS / row.HG_KAPANIS);
    }
    const adjusted = applyFactors(bars, factors);
    assert.equal(adjusted.bars[0].open, null);
    assert.equal(adjusted.bars[0].raw.open, null);
    assert.equal(adjusted.bars[0].close, fixture[symbol].value[0].HGDG_KAPANIS);
  });
}

test('full range + adjusted series share a single provider response and one official ZIP', async () => {
  const { chart, seen } = setup();
  const [raw, adjusted] = await Promise.all([chart(), chart('adjusted')]);
  assert.equal(raw.nextTo, null);
  assert.equal(raw.bars.length, 2);
  assert.equal(raw.priceBasis, 'raw');
  assert.equal(raw.verification, 'verified');
  assert.equal(raw.sourceId, 'isyatirim-daily-history');
  assert.equal(adjusted.adjustedDays, 2);
  assert.equal(adjusted.unadjustedDays, 0);
  assert.ok(isVerifiedDailyPage(raw, { symbol: 'THYAO', from, to: end, basis: 'raw' }));
  assert.ok(isVerifiedDailyPage(adjusted, { symbol: 'THYAO', from, to: end, basis: 'adjusted' }));
  assert.equal(seen.length, 2);
  const query = new URL(seen[0].address).searchParams;
  assert.equal(query.get('startdate'), '02-12-2021');
  assert.equal(query.get('enddate'), '02-12-2026');
  assert.ok(computeTechnical(adjusted.bars));
  assert.equal(computeTechnical(adjusted.bars).volume, null);
});

test('close mismatch over half a kurus uses complete official OHLCV and flags the day', async () => {
  const { chart } = setup({ officialClose: 24.51 });
  const raw = await chart();
  assert.equal(raw.bars.at(-1).close, 24.51);
  assert.equal(raw.bars.at(-1).open, 24.25);
  assert.equal(raw.bars.at(-1).volume, 123456);
  assert.equal(raw.dateStatus[end], 'bulletin-override');
  const adjusted = await chart('adjusted');
  assert.equal(adjusted.bars.at(-1).close, 24.51);
  assert.equal(adjusted.dateStatus[end], 'adjustment-mismatch');
  assert.equal(adjusted.unadjustedDays, 1);
});

test('exactly half a kurus does not replace the provider close', async () => {
  const { chart } = setup({ officialClose: 24.505 });
  const result = await chart();
  assert.equal(result.bars.at(-1).close, 24.5);
  assert.equal(result.dateStatus[end], undefined);
});

test('new evening bulletin missing from provider is appended without invented adjustment', async () => {
  const json = { ok: true, value: [fixture.THYAO.value[0]] };
  const { chart, seen } = setup({ json });
  const raw = await chart();
  assert.equal(raw.bars.at(-1).time, end);
  assert.equal(raw.dateStatus[end], 'bulletin-added');
  const adjusted = await chart('adjusted');
  assert.equal(adjusted.dateStatus[end], 'adjustment-missing');
  assert.equal(adjusted.bars.at(-1).close, 24.5);
  assert.equal(seen.length, 2);
});

test('404 publication probe falls back to previous session, downloading only one successful ZIP', async () => {
  const { chart, seen } = setup();
  const result = await chart('raw', '1Y', '2026-12-03');
  assert.equal(result.bars.at(-1).time, end);
  assert.equal(result.verification, 'verified');
  assert.equal(seen.filter(call => call.address.endsWith('.zip')).length, 2);
});

test('official no-trade row removes a conflicting provider bar', async () => {
  const { chart } = setup({ volume: 0 });
  const result = await chart();
  assert.equal(result.bars.length, 1);
  assert.equal(result.dateStatus[end], 'no-trade');
  assert.equal(result.noTradeOn, end);
});

test('official outage keeps provider data and makes verification failure visible', async () => {
  const { chart } = setup({ bulletinFailed: true });
  const result = await chart();
  assert.equal(result.verification, 'unavailable');
  assert.equal(result.incomplete, true);
  assert.equal(result.bars.at(-1).close, 24.5);
});

test('provider outage falls back to original bulletin pagination', async () => {
  const { chart } = setup({ failed: true });
  const result = await chart();
  assert.equal(result.sourceId, 'bist-official-daily-bulletin');
  assert.equal(result.bars.at(-1).close, 24.5);
  assert.ok(result.nextTo);
});

test('invalid, duplicate, wrong-symbol and empty provider responses cannot masquerade as history', () => {
  for (const value of [null, { ok: false, value: [] }, { ok: true, value: [] }, fixture.GARAN,
    { ok: true, value: [fixture.THYAO.value[0], fixture.THYAO.value[0]] },
    { ok: true, value: [{ ...fixture.THYAO.value[0], HG_MIN: 999 }] }]) {
    assert.throws(() => parseDailyHistory(value, 'THYAO', from, end));
  }
});

test('full responses stop range pagination for chart, technical and sparkline consumers', async () => {
  for (const range of ['1A', '1Y', '5Y']) {
    const { chart, seen } = setup();
    const result = await loadRangePages(pageEnds(historyStart(end, range), end), () => chart('adjusted', range), () => true, () => {});
    assert.equal(result.nextTo, null);
    assert.equal(seen.filter(call => call.address.includes('HisseTekil')).length, 1);
    assert.equal(seen.filter(call => call.address.endsWith('.zip')).length, 1);
  }
});

test('missing history is explicit and the February 2023 exchange closure is not a provider gap', async () => {
  const { chart } = setup();
  const result = await chart();
  assert.equal(result.dateStatus['2023-02-08'], 'closed');
  assert.equal(result.dateStatus['2023-02-14'], 'closed');
  assert.equal(result.dateStatus['2023-02-15'], 'not-in-provider');
  assert.equal(result.incomplete, true);
});
