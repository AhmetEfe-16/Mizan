import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createApi } from '../data.js';
import { intradayDelay } from '../public/chart-range.js';

// Fictional offline DataCedar-shaped responses; no network calls here.
const expected = { THYAO: [44, 62.25], GARAN: [44, 82.25], ASELS: [45, 42.25], MEYSU: [41, 22.25] };
const lastBarStart = Date.parse('2026-12-03T10:35:00Z'); // 13:35 TR
const fixture = symbol => readFileSync(new URL(`./fixtures/datacedar-${symbol}.json`, import.meta.url), 'utf8');
const now = Date.parse('2026-12-03T10:58:30Z'); // 13:58:30 TR

for (const [symbol, [count, close]] of Object.entries(expected)) {
  test(`1G ${symbol}: DataCedar fixture becomes one verified session of raw 5m bars`, async t => {
    t.mock.timers.enable({ apis: ['Date'], now });
    let requested;
    const api = createApi({
      getKey: () => 'test-key', factorCacheDirectory: null,
      transport: async (address, options) => {
        requested = { address: new URL(address), headers: options.headers };
        return new Response(fixture(symbol));
      },
    });
    const chart = await api(new URL(`http://localhost/api/stocks/${symbol}/chart?range=1G`));
    assert.equal(requested.address.pathname, `/v3/stocks/${encodeURIComponent('bist:' + symbol)}/bars`);
    assert.equal(requested.address.searchParams.get('timeframe'), '5Min');
    assert.equal(requested.address.searchParams.get('adjustment'), 'raw');
    assert.equal(chart.bars.length, count);
    assert.equal(chart.intraday, true);
    assert.equal(chart.bars.at(-1).timestamp, lastBarStart);
    assert.equal(chart.bars.at(-1).close, close);
    assert.equal(new Date(chart.bars[0].timestamp).toISOString(), '2026-12-03T06:55:00.000Z'); // 09:55 TR pre-open
    for (const bar of chart.bars) {
      assert.ok(bar.high >= Math.max(bar.open, bar.close, bar.low) && bar.low <= Math.min(bar.open, bar.close, bar.high), 'OHLC');
    }
    assert.deepEqual(chart.bars.map(bar => bar.timestamp), chart.bars.map(bar => bar.timestamp).sort((a, b) => a - b));
    // DataCedar sends volume: null for BIST aggregates; it must not be drawn as zero volume.
    assert.ok(chart.bars.every(bar => bar.volume === null));
    const delay = intradayDelay(chart.bars, now);
    assert.deepEqual(delay, { open: true, barEnd: lastBarStart + 300_000, delayMinutes: 18 });
  });
}

test('1G delay is measured from the bar end and reports closed sessions', () => {
  const bars = [{ timestamp: lastBarStart }];
  assert.equal(intradayDelay(bars, lastBarStart + 300_000).delayMinutes, 0);
  assert.equal(intradayDelay(bars, lastBarStart + 300_000 + 19 * 60_000 + 59_000).delayMinutes, 19);
  assert.equal(intradayDelay(bars, lastBarStart - 1_000).delayMinutes, 0);
  const close = Date.parse('2026-12-03T15:05:00Z'); // 18:05 TR closing-auction bar
  assert.equal(intradayDelay([{ timestamp: close }], close + 15 * 60_000).open, false); // 18:20 TR
  assert.equal(intradayDelay(bars, Date.parse('2026-12-04T07:00:00Z')).open, false); // next morning, before 09:55
  assert.equal(intradayDelay(bars, Date.parse('2026-12-04T07:00:00Z')).delayMinutes, null);
  assert.equal(intradayDelay([], now), null);
});
