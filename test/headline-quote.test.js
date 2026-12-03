import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createApi } from '../data.js';
import { dailyQuote, headlineQuote, quoteChange } from '../public/chart-range.js';

// Fictional offline prices, including a fictional previous bulletin close.
const now = Date.parse('2026-12-03T10:58:30Z');
async function asels(t) {
  t.mock.timers.enable({ apis: ['Date'], now });
  const api = createApi({
    getKey: () => 'test-key', factorCacheDirectory: null,
    transport: async () => new Response(readFileSync(new URL('./fixtures/datacedar-ASELS.json', import.meta.url), 'utf8')),
  });
  return api(new URL('http://localhost/api/stocks/ASELS/chart?range=1G'));
}

test('headline quote is the latest raw 5m close and its daily change uses the previous raw close', async t => {
  const chart = { ...await asels(t), previousClose: { time: '2026-12-02', close: 40 } };
  const quote = headlineQuote(chart, '2026-12-03');
  assert.equal(quote.kind, 'live');
  assert.equal(quote.price, chart.bars.at(-1).close);
  assert.equal(quote.price, 42.25);
  assert.ok(Math.abs(quoteChange(quote) - (42.25 / 40 - 1) * 100) < 1e-9);
  assert.ok(Math.abs(quoteChange({ price: 42, prev: 40 }) - 5) < 1e-3);
  // An older session (weekend, no data today) is labelled as a close rather than live.
  assert.equal(headlineQuote(chart, '2026-12-04').kind, 'close');
});

test('headline quote is independent of the range: daily fallback uses raw closes, not adjusted ones', () => {
  const bars = [
    { time: '2026-12-01', close: 90, raw: { close: 100 } },
    { time: '2026-12-02', close: 99, raw: { close: 110 } },
  ];
  const quote = dailyQuote(bars);
  assert.deepEqual(quote, { price: 110, prev: 100, kind: 'close', date: '2026-12-02' });
  assert.ok(Math.abs(quoteChange(quote) - 10) < 1e-9);
  assert.deepEqual(dailyQuote([{ time: '2026-12-02', close: 5 }]), { price: 5, prev: null, kind: 'close', date: '2026-12-02' });
  assert.equal(quoteChange(dailyQuote([{ time: '2026-12-02', close: 5 }])), null);
  assert.equal(headlineQuote({ bars: [], intraday: true }, '2026-12-03'), null);
});

test('close-only 1G response (no DataCedar key) gives a bulletin close quote', () => {
  const quote = headlineQuote({ closeOnly: true, intraday: false, bars: [{ time: '2026-12-02', close: 40 }],
    previousClose: { time: '2026-12-01', close: 39.5 } }, '2026-12-03');
  assert.equal(quote.kind, 'close');
  assert.equal(quote.date, '2026-12-02');
  assert.ok(quoteChange(quote) > 1.26 && quoteChange(quote) < 1.27);
});
