import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { aggregateBars, createApi } from '../data.js';
import { periodChange, periodChangeText } from '../public/chart-range.js';

// Fictional offline five-minute bars preserve four sessions and missing-volume cases.
const fixture = readFileSync(new URL('./fixtures/datacedar-ASELS-5d.json', import.meta.url), 'utf8');
const now = Date.parse('2026-12-03T11:30:00Z');
function api(t, key = 'test-key') {
  t.mock.timers.enable({ apis: ['Date'], now });
  const sessions = new Map();
  const transport = async url => {
    if (url.includes('datacedar')) return new Response(fixture);
    const [, year, month, day] = url.match(/thb(\d{4})(\d{2})(\d{2})1\.zip$/);
    const date = [year, month, day].join('-');
    const csv = 'TARIH;ISLEM KODU;ACILIS FIYATI;EN DUSUK FIYAT;EN YUKSEK FIYAT;KAPANIS FIYATI;TOPLAM ISLEM ADEDI\n' +
      `${date};ASELS.E;330;329;336;${300 + Number(day)};100`;
    return new Response(zipSync({ 'bulletin.csv': strToU8(csv) }));
  };
  return createApi({ transport, archive: { read: async k => sessions.get(k), write: async (k, rows) => sessions.set(k, rows) },
    getKey: () => key, factorCacheDirectory: null });
}
const url = 'http://localhost/api/stocks/ASELS/chart?range=1H&end=2026-12-03&intraday=1';

test('1H with a DataCedar key returns raw 30-minute bars for the available sessions plus the first-day reference close', async t => {
  const chart = await api(t)(new URL(url));
  assert.equal(chart.intraday, true);
  assert.equal(chart.week, true);
  assert.equal(chart.interval, '30m');
  assert.equal(chart.priceBasis, 'raw');
  const days = new Set(chart.bars.map(bar => new Date(bar.timestamp + 3 * 3600_000).toISOString().slice(0, 10)));
  assert.deepEqual([...days], ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03']);
  assert.ok(chart.bars.length > 60 && chart.bars.length < 90);
  assert.ok(chart.bars.every(bar => bar.timestamp % 1_800_000 === 0 && bar.low <= bar.open && bar.high >= bar.close));
  // The reference is the last trading day before the first charted session (30.11), not a bar inside the window,
  // even though the daily page for December only starts on 1.12.
  const firstSession = '2026-11-30';
  assert.ok(chart.referenceClose.time < firstSession, chart.referenceClose.time);
  assert.ok(chart.referenceClose.time >= '2026-11-20');
  assert.equal(chart.referenceClose.close, 300 + Number(chart.referenceClose.time.slice(8)));
  const raw = JSON.parse(fixture).data;
  assert.equal(chart.bars.at(-1).close, raw.at(-1).close);
  assert.ok(chart.bars.some(bar => bar.volume > 0) && chart.bars.some(bar => bar.volume === null));
});

test('1H without a key tells the client to keep its daily chart', async t => {
  const chart = await api(t, '')(new URL(url));
  assert.deepEqual(chart, { status: 'daily-only', intraday: false });
});

test('aggregateBars keeps first open, extreme high/low, last close and leaves the volume null when any part is missing', () => {
  const bars = [
    { timestamp: 0, time: 0, open: 1, high: 3, low: 1, close: 2, volume: null },
    { timestamp: 300_000, time: 300, open: 2, high: 5, low: 2, close: 4, volume: 10 },
    { timestamp: 1_800_000, time: 1800, open: 4, high: 4, low: 3, close: 3, volume: 5 },
  ];
  assert.deepEqual(aggregateBars(bars, 30), [
    { timestamp: 0, time: 0, open: 1, high: 5, low: 1, close: 4, volume: null },
    { timestamp: 1_800_000, time: 1800, open: 4, high: 4, low: 3, close: 3, volume: 5 },
  ]);
});

test('1H session change uses the first trading day close; scrubbing uses the hovered 30-minute close', () => {
  const bars = [{ close: 42 }, { close: 44 }];
  const reference = { time: '2026-11-27', close: 40 };
  const quote = { price: 43.25, prev: 40.5 };
  const headline = periodChange({ range: '1H', bars, quote, reference });
  assert.ok(Math.abs(headline.value - (43.25 / 40 - 1) * 100) < 1e-9);
  assert.equal(periodChangeText('1H', headline, v => v.toFixed(2)), '1H · +%8.13');
  const scrub = periodChange({ range: '1H', bars, quote, reference, point: bars[1] });
  assert.ok(Math.abs(scrub.value - (44 / 40 - 1) * 100) < 1e-9);
});
