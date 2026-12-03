import assert from 'node:assert/strict';
import test from 'node:test';
import { clampLabelLeft, periodChange, periodChangeText, scrubLabelText } from '../public/chart-range.js';

const fmt = new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format;

test('5Y change uses the adjusted first close so a split gives no fake return', () => {
  // Raw close fell 100 -> 50 on a 1:2 split; adjusted series is 50 -> 50 -> 60. Quote is the latest raw price 60.
  const bars = [
    { time: '2021-12-03', close: 50, raw: { close: 100 } },
    { time: '2022-06-01', close: 50, raw: { close: 50 } },
    { time: '2026-12-02', close: 60, raw: { close: 60 } },
  ];
  const quote = { price: 60, prev: 55 };
  const adjusted = periodChange({ range: '5Y', bars, quote, priceBasis: 'adjusted', dateStatus: {} });
  assert.ok(Math.abs(adjusted.value - 20) < 1e-9);
  assert.equal(periodChangeText('5Y', adjusted, fmt), '5Y · +%20,00');
  const rawBars = bars.map(bar => ({ ...bar, close: bar.raw.close }));
  const raw = periodChange({ range: '5Y', bars: rawBars, quote, priceBasis: 'raw' });
  assert.ok(Math.abs(raw.value + 40) < 1e-9);
  assert.equal(periodChangeText('5Y', raw, fmt), '5Y · -%40,00 · ham');
  // An unadjusted first day in an adjusted series is flagged as raw.
  assert.equal(periodChange({ range: '5Y', bars, quote, priceBasis: 'adjusted', dateStatus: { '2021-12-03': 'adjustment-missing' } }).basis, 'raw');
  assert.equal(periodChange({ range: '5Y', bars, quote, priceBasis: 'adjusted', incomplete: true }), null);
});

test('1G change is last price over previous raw close', () => {
  const change = periodChange({ range: '1G', bars: [], quote: { price: 43.25, prev: 40 } });
  assert.equal(periodChangeText('1G', change, fmt), '1G · +%8,13');
  assert.equal(periodChange({ range: '1G', bars: [], quote: { price: 1, prev: null } }), null);
});

test('scrubbing compares the hovered bar of the same series with the period start and 1G with the previous raw close', () => {
  const bars = [
    { time: '2021-12-03', close: 50, raw: { close: 100 } },
    { time: '2024-01-15', close: 55, raw: { close: 55 } },
    { time: '2026-12-02', close: 60, raw: { close: 60 } },
  ];
  const quote = { price: 60, prev: 55 };
  const scrub = periodChange({ range: '5Y', bars, quote, point: bars[1], priceBasis: 'adjusted', dateStatus: {} });
  assert.ok(Math.abs(scrub.value - 10) < 1e-9);
  assert.equal(periodChangeText('5Y', scrub, fmt), '5Y · +%10,00');
  // Releasing (no point) returns to the latest price change.
  assert.ok(Math.abs(periodChange({ range: '5Y', bars, quote, priceBasis: 'adjusted', dateStatus: {} }).value - 20) < 1e-9);
  const intraday = periodChange({ range: '1G', bars: [], quote, point: { close: 54.45 } });
  assert.equal(periodChangeText('1G', intraday, fmt), '1G · -%1,00');
  assert.equal(periodChange({ range: '1H', bars, quote, point: bars[1], incomplete: true }), null);
});

test('scrub label and floating date tip clamping', () => {
  assert.equal(scrubLabelText('29.09.2022', { intraday: false, adjusted: true }), '29.09.2022 · düzeltilmiş kapanış');
  assert.equal(scrubLabelText('29.09.2022', { intraday: false, adjusted: false }), '29.09.2022 · kapanış');
  assert.equal(scrubLabelText('13:40', { intraday: true, adjusted: false }), '13:40');
  assert.equal(clampLabelLeft(5, 150, 340), 0);
  assert.equal(clampLabelLeft(335, 150, 340), 190);
  assert.equal(clampLabelLeft(170, 150, 340), 95);
});
