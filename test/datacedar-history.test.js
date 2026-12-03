import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { cedarDailyPrices, parseDailyBars } from '../datacedar-history.js';
import { hybridDailyPrices } from '../hybrid-history.js';
import { applyFactors } from '../adjustments.js';
import { aggregateCandles, candleAvailability, isVerifiedDailyPage } from '../public/chart-range.js';

const fixture = JSON.parse(await readFile(new URL('./fixtures/datacedar-daily-THYAO.json', import.meta.url)));
const from = '2026-11-30', through = '2026-12-02';
const synthetic = parseDailyBars(fixture, from, through);
const memo = (_key, _ttl, load) => load();

test('synthetic daily response uses exchange_date, raw OHLC and TRY turnover', () => {
  assert.equal(synthetic.length, 3);
  assert.deepEqual(synthetic.at(-1), { time: through, timestamp: Date.parse(through),
    open: 24.25, high: 25, low: 24, close: 24.5, volume: 120200, change: null });
  assert.equal(parseDailyBars({ data: [{ ...fixture.data[0], volume: '0' }] }, from, through).length, 0);
});

test('daily plan limit retries at oldest allowed calendar day on the same upstream', async () => {
  const calls = [];
  const daily = cedarDailyPrices({ getKey: () => 'offline-test-key', memo,
    upstream: async (url, source, options) => {
      calls.push({ start: new URL(url).searchParams.get('start'), source, hasHeader: !!options.headers['X-API-Key'] });
      return calls.length === 1
        ? Response.json({ error: { code: 'HISTORY_LIMIT_EXCEEDED', details: { oldest_allowed_ms: Date.parse(from) } } }, { status: 403 })
        : Response.json(fixture);
    } });
  assert.deepEqual(await daily('THYAO', '2021-01-01', through), synthetic);
  assert.deepEqual(calls.map(call => call.start), ['2021-01-01', from]);
  assert.ok(calls.every(call => call.source === 'DataCedar' && call.hasHeader));
});

function setup({ bars = synthetic, cedar = synthetic, saved = new Map(), fail = false } = {}) {
  const counts = { zip: 0, provider: 0, active: 0, max: 0 };
  const provider = { dailyChart: async () => {
    counts.provider++;
    return { bars: bars.map(bar => ({ ...bar, open: null, volume: null, turnover: 5000 })) };
  }, factorsFor: () => new Map(), rememberFactors() {} };
  const chart = hybridDailyPrices({ archive: { read: async date => saved.get(date) }, provider,
    today: () => '2026-12-03', dailyBars: async () => { if (fail) throw new Error('offline'); return cedar; },
    getDay: async date => {
      counts.zip++; counts.active++; counts.max = Math.max(counts.max, counts.active);
      await new Promise(resolve => setImmediate(resolve));
      counts.active--;
      const bar = bars.find(bar => bar.time === date);
      const tape = [['THYAO', { ...bar, volume: 17 }]];
      saved.set(date, tape);
      return new Map(tape);
    } });
  return { chart, counts, saved };
}

for (const range of ['1A', '1Y']) test(`empty phone ${range} has candles and TRY volume without ZIP downloads`, async () => {
  const { chart, counts } = setup();
  const page = await chart('THYAO', from, through, { range, enableCedar: true });
  assert.deepEqual(page.bars, synthetic);
  assert.equal(page.volumeUnit, 'TRY');
  assert.equal(candleAvailability(range, page.bars).visible, true);
  assert.equal(counts.zip, 0);
  assert.ok(isVerifiedDailyPage(page, { symbol: 'THYAO', from, to: through, basis: 'raw' }));
});

test('mixed bulletin and DataCedar volume is always turnover; unknown turnover stays null', async () => {
  const saved = new Map([[from, [['THYAO', { ...synthetic[0], volume: 17 }]]]]);
  const { chart } = setup({ saved });
  const page = await chart('THYAO', from, through, { range: '1A', enableCedar: true });
  assert.equal(page.bars[0].volume, synthetic[0].volume);
  assert.equal(page.volumeUnit, 'TRY');
  assert.ok(page.bars.every(bar => bar.volume !== 17));
  assert.equal(aggregateCandles([{ ...synthetic[0], volume: null }, synthetic[1]], 'week')[0].volume, null);
});

test('5Y background fills only first traded rows per month, archives with max four, aggregates and adjusts all OHLC', async () => {
  const older = [];
  for (let month = 1; month <= 8; month++) {
    for (const day of ['05', '06']) {
      const time = `2024-${String(month).padStart(2, '0')}-${day}`;
      older.push({ ...synthetic[0], time, timestamp: Date.parse(time) });
    }
  }
  const bars = [...older, ...synthetic];
  const { chart, counts, saved } = setup({ bars });
  const options = { range: '5Y', enableCedar: true };
  const initial = await chart('THYAO', older[0].time, through, options);
  assert.equal(initial.candlesPending, true);
  const page = await chart('THYAO', older[0].time, through, { ...options, candles: true });
  assert.equal(page.candlesPending, false);
  assert.equal(counts.zip, 8);
  assert.equal(counts.max, 4);
  assert.equal(saved.size, 8);
  assert.ok([...saved.keys()].every(date => date.endsWith('-05')));
  assert.ok(page.bars.filter(bar => bar.time.endsWith('-06')).every(bar => bar.open === null));
  const monthly = aggregateCandles(page.bars, 'month');
  assert.ok(monthly.every(bar => Number.isFinite(bar.open)));
  assert.ok(candleAvailability('5Y', page.bars).visible);
  assert.ok(page.bars.every(bar => bar.volume !== 17));
  const factors = new Map(page.bars.map(bar => [bar.time, { rawClose: bar.close, k: 0.5 }]));
  const adjusted = aggregateCandles(applyFactors(page.bars, factors).bars, 'month');
  for (let i = 0; i < monthly.length; i++) {
    for (const field of ['open', 'high', 'low', 'close']) assert.equal(adjusted[i][field], monthly[i][field] / 2);
  }
});

test('isolated missing Cedar weekly open is repaired in background without downloading other weekdays', async () => {
  const { chart, counts } = setup({ cedar: synthetic.slice(1) });
  const initial = await chart('THYAO', from, through, { range: '1Y', enableCedar: true });
  assert.equal(initial.candlesPending, true);
  const page = await chart('THYAO', from, through, { range: '1Y', enableCedar: true, candles: true });
  assert.equal(counts.zip, 1);
  assert.ok(candleAvailability('1Y', page.bars).visible);
});

test('no key avoids DataCedar; failed daily request keeps the existing provider line', async () => {
  const daily = cedarDailyPrices({ getKey: () => '', memo, upstream: () => { throw new Error('must not call'); } });
  assert.equal(await daily('THYAO', from, through), null);
  const { chart, counts } = setup({ fail: true });
  const page = await chart('THYAO', from, through, { range: '1A', enableCedar: true });
  assert.ok(page.bars.every(bar => bar.open === null && bar.volume === null));
  assert.equal(counts.zip, 0);
});

test('full archive with a key makes no DataCedar, provider or ZIP request', async () => {
  const { chart, counts } = setup({ saved: new Map(synthetic.map(bar => [bar.time, [['THYAO', bar]]])), fail: true });
  const page = await chart('THYAO', from, through, { range: '1A', enableCedar: true });
  assert.deepEqual(page.bars, synthetic);
  assert.equal(counts.provider + counts.zip, 0);
});
