import assert from 'node:assert/strict';
import test from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { createApi } from '../data.js';
import { hybridDailyPrices } from '../hybrid-history.js';
import { candleAvailability, historyStart, isVerifiedDailyPage } from '../public/chart-range.js';
import { isSessionDate } from '../bist-bulletin.js';

const through = '2026-12-02';
const from = historyStart(through, '1A');
const dates = [];
for (let time = Date.parse(from); time <= Date.parse(through); time += 86400000) {
  const date = new Date(time).toISOString().slice(0, 10);
  if (isSessionDate(date)) dates.push(date);
}
const bar = time => ({ time, timestamp: Date.parse(time), open: 10, high: 13, low: 9, close: 12, volume: 100, change: null });
function setup(saved = new Map()) {
  const counts = { provider: 0, zip: 0, active: 0, maximum: 0 };
  const archive = { read: async date => saved.get(date), write: async (date, rows) => saved.set(date, rows) };
  const api = createApi({ archive, factorCacheDirectory: null, reportCacheDirectory: null, getKey: () => '',
    now: () => Date.parse('2026-12-03T12:00:00Z'),
    transport: async url => {
      if (url.includes('isyatirim.com.tr')) {
        counts.provider++;
        return Response.json({ ok: true, value: dates.map(date => ({
          HGDG_HS_KODU: 'THYAO', HGDG_TARIH: date.split('-').reverse().join('-'),
          HG_KAPANIS: 11, HG_MIN: 8, HG_MAX: 14, HG_HACIM: 1234, HGDG_KAPANIS: 11,
        })) });
      }
      counts.zip++; counts.active++; counts.maximum = Math.max(counts.maximum, counts.active);
      await new Promise(resolve => setImmediate(resolve));
      counts.active--;
      const date = url.match(/thb(\d{4})(\d{2})(\d{2})1.zip$/).slice(1).join('-');
      return new Response(zipSync({ 'b.csv': strToU8('TARIH;ISLEM KODU;ACILIS FIYATI;EN DUSUK FIYAT;EN YUKSEK FIYAT;KAPANIS FIYATI;TOPLAM ISLEM ADEDI\n' +
        `${date};THYAO.E;10;9;13;12;100`) }));
    },
  });
  const chart = suffix => api(new URL(`http://local/api/stocks/THYAO/chart?range=1A&end=${through}${suffix ?? ''}`));
  return { api, chart, saved, counts };
}

test('complete archive needs neither provider nor ZIP and keeps official OHLCV', async () => {
  const { chart, counts } = setup(new Map(dates.map(date => [date, [['THYAO', bar(date)]]])));
  const data = await chart();
  assert.deepEqual(counts, { provider: 0, zip: 0, active: 0, maximum: 0 });
  assert.deepEqual(data.bars, dates.map(bar));
  assert.equal(data.nextTo, null);
  assert.equal(data.sourceId, 'bist-official-daily-bulletin');
  assert.equal(candleAvailability('5Y', data.bars).visible, true);
  assert.ok(isVerifiedDailyPage(data, { symbol: 'THYAO', from, to: through, basis: 'raw' }));
});

test("today's published bulletin, which is never archived, still adds the latest session", async () => {
  const { api, counts } = setup(new Map(dates.map(date => [date, [['THYAO', bar(date)]]])));
  const data = await api(new URL('http://local/api/stocks/THYAO/chart?range=1A&end=2026-12-03'));
  assert.equal(data.bars.at(-1).time, '2026-12-03');
  assert.equal(data.bars.at(-1).close, 12);
  assert.equal(counts.zip, 1);
  assert.equal(counts.provider, 0);
});

test('mixed archive overrides every field, no-trade and absent symbols suppress provider rows', async () => {
  const saved = new Map([[dates[0], [['THYAO', bar(dates[0])]]], [dates[1], [['THYAO', null]]], [dates[2], [['GARAN', bar(dates[2])]]]]);
  const { chart, counts } = setup(saved);
  const data = await chart();
  assert.deepEqual(data.bars[0], bar(dates[0]));
  assert.equal(data.bars.find(row => row.time === dates[1] || row.time === dates[2]), undefined);
  assert.equal(data.bars[1].open, null);
  assert.equal(data.dateStatus[dates[1]], 'no-trade');
  assert.equal(data.dateStatus[dates[2]], 'not-in-bulletin');
  assert.equal(counts.provider, 1);
  assert.equal(counts.zip, 0);
  assert.ok(isVerifiedDailyPage(data, { symbol: 'THYAO', from, to: through, basis: 'raw' }));
});

test('empty phone archive opens line without ZIP, candle request downloads at most four and survives API restart', async () => {
  const { chart, saved, counts } = setup();
  const line = await chart();
  assert.ok(line.bars.every(row => row.open === null && row.volume === null));
  assert.equal(counts.zip, 0);
  assert.deepEqual(candleAvailability('1A', line.bars), { visible: true, download: true });
  assert.equal(candleAvailability('1Y', line.bars).visible, false);
  assert.equal(candleAvailability('5Y', line.bars).visible, false);
  const candles = await chart('&candles=1');
  assert.deepEqual(candles.bars, dates.map(bar));
  assert.equal(counts.zip, dates.length);
  assert.equal(counts.maximum, 4);
  assert.equal(saved.size, dates.length);
  const restarted = setup(saved);
  assert.deepEqual((await restarted.chart()).bars, dates.map(bar));
  assert.equal(restarted.counts.provider + restarted.counts.zip, 0);
  assert.deepEqual((await chart()).bars, dates.map(bar), 'memoized provider cannot hide newly archived candles');
});

test('failed candle day stays a real provider row, successful downloads remain saved', async () => {
  const saved = new Map();
  const provider = { dailyChart: async () => ({ bars: dates.map(time => ({ ...bar(time), open: null, volume: null })) }),
    factorsFor: () => new Map(), rememberFactors() {} };
  const hybrid = hybridDailyPrices({ archive: { read: async date => saved.get(date) }, provider,
    today: () => '2026-12-03', getDay: async date => {
      if (date === dates[0]) throw new Error('offline');
      const tape = [['THYAO', bar(date)]];
      saved.set(date, tape);
      return new Map(tape);
    } });
  const result = await hybrid('THYAO', from, through, { candles: true });
  assert.equal(result.bars[0].open, null);
  assert.equal(result.bars[1].open, 10);
  assert.equal(saved.size, dates.length - 1);
});

test('technical closes bypass archive downloads and long-range candle downloads are rejected', async () => {
  const { chart, api, counts } = setup();
  assert.ok((await chart('&technical=1')).bars.every(row => row.open === null));
  assert.equal(counts.zip, 0);
  await assert.rejects(api(new URL(`http://local/api/stocks/THYAO/chart?range=5Y&end=${through}&candles=1`)), { status: 400 });
});

test('3A candle completion downloads the full quarter with the same four-request limit', async () => {
  const { api, counts, saved } = setup();
  const data = await api(new URL(`http://local/api/stocks/THYAO/chart?range=3A&end=${through}&candles=1`));
  assert.ok(data.bars.length > 55);
  assert.ok(data.bars.every(row => row.open === 10 && row.volume === 100));
  assert.equal(counts.maximum, 4);
  assert.equal(counts.provider, 0);
  assert.equal(counts.zip, saved.size);
});

test('an adjusted phone line reuses its factors when official candles finish downloading', async () => {
  const { chart, counts } = setup();
  const line = await chart('&basis=adjusted');
  assert.equal(line.priceBasis, 'adjusted');
  const data = await chart('&basis=adjusted&candles=1');
  assert.equal(counts.provider, 1);
  assert.ok(data.bars.every(row => row.open === 10 && row.raw.open === 10));
  // Fixture provider close differs: never apply its factor to an official close.
  assert.equal(data.unadjustedDays, dates.length);
});
