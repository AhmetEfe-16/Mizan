import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'esbuild';
import * as chartRange from '../public/chart-range.js';
import * as technical from '../public/technical.js';
import * as watchlist from '../public/watchlist.js';

const {
  adjustmentEvents, aggregateCandles, candlePeriodStart, isVerifiedDailyPage, loadRangePages,
  rangeChange, readHistoryPage,
} = chartRange;

const rawSource = 'bist-official-daily-bulletin';
const adjustedSource = rawSource + '+isyatirim-adjustment';

test('adjusted pages require consistent OHLC on both bases and allow an explicit raw fallback', () => {
  const expected = { symbol: 'THYAO', from: '2023-12-23', to: '2023-12-29', basis: 'adjusted' };
  const raw = { open: 30, high: 32, low: 28, close: 30 };
  const bar = { time: expected.to, timestamp: Date.parse(expected.to), volume: 123456,
    open: 27, high: 28.8, low: 25.2, close: 27, raw };
  const page = { ...expected, schema: chartRange.chartSchema, status: 'available', market: 'BIST',
    interval: '1d', timeZone: 'Europe/Istanbul', priceBasis: 'adjusted', sourceId: adjustedSource,
    through: expected.to, bars: [bar] };
  assert.ok(isVerifiedDailyPage(page, expected));
  assert.equal(isVerifiedDailyPage(page, { ...expected, basis: 'raw' }), false);
  for (const invalid of [
    { ...page, sourceId: rawSource },
    { ...page, bars: [{ ...bar, raw: undefined }] },
    { ...page, bars: [{ ...bar, high: 26 }] },
    { ...page, bars: [{ ...bar, raw: { ...raw, low: 33 } }] },
    { ...page, dateStatus: { [bar.time]: 'adjustment-mismatch' } },
  ]) assert.equal(isVerifiedDailyPage(invalid, expected), false);
  const fallback = { ...page, priceBasis: 'raw', sourceId: rawSource, bars: [{ ...bar, ...raw }] };
  assert.equal(isVerifiedDailyPage(fallback, expected), false);
  assert.ok(isVerifiedDailyPage({ ...fallback, adjustmentUnavailable: true }, expected));
});

test('history cache separates price bases and retries failed adjustments', async () => {
  const entries = new Map();
  const storage = { getItem: key => entries.get(key), setItem: (key, value) => entries.set(key, value) };
  const read = (basis, price, asOf = '2025-01-02', adjustmentUnavailable = false) => readHistoryPage(
    storage, 'THYAO', '2024-12-01', '2024-12-31',
    async () => ({ bars: [{ close: price }], adjustmentUnavailable }), undefined, { basis, asOf },
  );
  const close = page => page.bars[0].close;
  assert.equal(close(await read('raw', 100)), 100);
  assert.equal(close(await read('adjusted', 100, undefined, true)), 100);
  assert.equal(close(await read('adjusted', 90)), 90);
  assert.equal(close(await read('raw', 120)), 100);
  assert.equal(close(await read('adjusted', 80)), 90);
  assert.equal(close(await read('adjusted', 80, '2025-01-03')), 80);
  assert.equal(entries.size, 3);
});

test('fictional factor changes mark a split and dividend on their trading dates', () => {
  const bars = (dates, adjusted, raw) => dates.map((time, i) => ({
    time, close: adjusted[i], raw: { close: raw[i] },
  }));
  const asels = bars(['2023-08-24', '2023-08-25'], [10, 10.5], [20, 10.5]);
  const thyao = bars(['2025-06-13', '2025-06-16'], [18, 20], [20, 20]);
  assert.deepEqual(adjustmentEvents(asels), [{ time: '2023-08-25', split: true, text: '×2', label: 'Bölünme/bedelsiz ×2,00' }]);
  assert.deepEqual(adjustmentEvents(thyao), [{ time: '2025-06-16', split: false, text: '', label: 'Temettü' }]);
  for (const [ratio, text, label] of [
    [1.99, '×2', 'Bölünme/bedelsiz ×1,99'],
    [2.01, '×2', 'Bölünme/bedelsiz ×2,01'],
    [2.3, '×2,3', 'Bölünme/bedelsiz ×2,30'],
    [2.345, '×2,35', 'Bölünme/bedelsiz ×2,35'],
  ]) {
    assert.deepEqual(adjustmentEvents(bars(['2023-08-24', '2023-08-25'], [1, ratio], [1, 1])), [
      { time: '2023-08-25', split: true, text, label },
    ]);
  }
  assert.deepEqual(adjustmentEvents(asels, { '2023-08-24': 'adjustment-missing' }), []);
  assert.deepEqual(adjustmentEvents(thyao, { '2025-06-16': 'adjustment-mismatch' }), []);
  assert.deepEqual(adjustmentEvents(bars(['2025-06-13', '2025-06-16'], [1, 1.0005], [1, 1])), []);
});

test('one unavailable adjustment page renders the whole range on the raw basis', async () => {
  const old = { time: '2023-08-24', close: 10, raw: { close: 20 } };
  const newest = { time: '2023-09-01', close: 12 };
  const ends = [newest.time, '2023-08-31'];
  const olderPage = { priceBasis: 'adjusted', adjustedDays: 1, unadjustedDays: 0, bars: [old] };
  const recentPage = { priceBasis: 'raw', adjustmentUnavailable: true, unadjustedDays: 1, bars: [newest] };
  const load = latest => loadRangePages(ends, before => before ? olderPage : latest, () => true, () => {});
  const adjusted = await load({ ...olderPage, adjustedDays: 0, unadjustedDays: 1,
    bars: [{ ...newest, raw: { close: newest.close } }], dateStatus: { [newest.time]: 'adjustment-missing' } });
  assert.equal(adjusted.adjustedDays, 1);
  assert.equal(adjusted.unadjustedDays, 1);
  assert.equal(adjusted.dateStatus[newest.time], 'adjustment-missing');
  assert.deepEqual(adjusted.bars.map(bar => bar.close), [10, 12]);
  const fallback = await load(recentPage);
  assert.equal(fallback.priceBasis, 'raw');
  assert.equal(fallback.adjustmentUnavailable, true);
  assert.equal(fallback.unadjustedDays, 2);
  assert.deepEqual(fallback.bars.map(bar => bar.close), [20, 12]);
  assert.equal(rangeChange(fallback.bars, { intraday: false, partial: false }).toFixed(2), '-40.00');
});

test('weekly change uses the selected range rather than the last daily percentage', () => {
  const bars = [
    { close: 20 },
    { close: 21 },
    { close: 22, change: 4.76 },
  ];
  assert.equal(rangeChange(bars, { intraday: false, partial: false }).toFixed(2), '10.00');
  assert.equal(rangeChange(bars, { intraday: false, partial: true }), null);
  assert.equal(rangeChange(bars.slice(-1), { intraday: false, partial: false }), null);
});

test('intraday change is measured from the first opening price', () => {
  const bars = [{ open: 100, close: 102 }, { open: 102, close: 103 }];
  assert.equal(rangeChange(bars, { intraday: true, partial: false }).toFixed(2), '3.00');
});

test('weekly candles use Istanbul session dates and start on Monday across month and year boundaries', () => {
  const bars = [
    { time: '2024-12-27', open: 10, high: 13, low: 9, close: 11, volume: 100 },
    { time: '2024-12-30', open: 12, high: 15, low: 10, close: 13, volume: 200 },
    { time: '2024-12-31', open: 13, high: 18, low: 8, close: 14, volume: 300 },
    { time: '2025-01-03', open: 14, high: 17, low: 11, close: 16, volume: 400 },
    { time: '2025-01-07', open: 16, high: 19, low: 14, close: 18, volume: 500 },
  ].map(Object.freeze);

  assert.deepEqual(aggregateCandles(Object.freeze(bars), 'week'), [
    { ...bars[0], startTime: '2024-12-27' },
    { time: '2025-01-03', startTime: '2024-12-30', open: 12, high: 18, low: 8, close: 16, volume: 900 },
    { ...bars[4], startTime: '2025-01-07' },
  ]);
  assert.equal(candlePeriodStart('2025-01-03', 'week'), '2024-12-30');
  assert.equal(candlePeriodStart('2025-01-07', 'week'), '2025-01-06');
});

test('monthly candles keep partial months and skip months with no trading data', () => {
  const bars = [
    { time: '2024-02-28', open: 20, high: 24, low: 19, close: 22, volume: 100 },
    { time: '2024-02-29', open: 22, high: 26, low: 20, close: 24, volume: 250 },
    { time: '2024-04-01', open: 24, high: 28, low: 23, close: 27, volume: 300 },
  ];

  assert.deepEqual(aggregateCandles(bars, 'month'), [
    { time: '2024-02-29', startTime: '2024-02-28', open: 20, high: 26, low: 19, close: 24, volume: 350 },
    { ...bars[2], startTime: '2024-04-01' },
  ]);
  assert.deepEqual(aggregateCandles([], 'month'), []);
});

test('weekly and monthly candles aggregate the raw and adjusted price ranges independently', () => {
  const bars = [
    { time: '2023-08-24', open: 36, high: 39, low: 35, close: 37, volume: 100,
      raw: Object.freeze({ open: 72, high: 78, low: 70, close: 20 }) },
    { time: '2023-08-25', open: 37, high: 41, low: 36, close: 40, volume: 200,
      raw: Object.freeze({ open: 37, high: 41, low: 36, close: 40 }) },
  ].map(Object.freeze);
  for (const period of ['week', 'month']) {
    assert.deepEqual(aggregateCandles(bars, period), [{
      time: '2023-08-25', startTime: '2023-08-24', open: 36, high: 41, low: 35, close: 40, volume: 300,
      raw: { open: 72, high: 78, low: 36, close: 40 },
    }]);
  }
});

test('two-pane chart paints full ranges and recovers from empty or failed loads', async () => {
  // Run the browser bundle and app together. Stub browser layout and canvas calls, not the chart logic.
  const frames = new Map();
  const observers = new Map();
  let frameId = 0;
  let document;
  class Element extends EventTarget {
    constructor() {
      super();
      this.ownerDocument = document;
      this.style = { setProperty() {}, removeProperty() {} };
      this.children = [];
      this.attributes = new Map();
      this.clientWidth = 375;
      this.clientHeight = 224;
      this.value = '';
      this.validity = { valid: true };
      this.classList = { add() {}, remove() {}, toggle() {} };
    }
    appendChild(node) { return this.insertBefore(node, null); }
    insertBefore(node, before) {
      const index = before === null ? this.children.length : this.children.indexOf(before);
      this.children.splice(index, 0, node);
      node.parentElement = this;
      return node;
    }
    removeChild(node) {
      const index = this.children.indexOf(node);
      assert.ok(index >= 0);
      this.children.splice(index, 1);
      node.parentElement = null;
      return node;
    }
    remove() { this.parentElement?.removeChild(this); }
    append(...nodes) {
      for (const node of nodes) this.appendChild(typeof node === 'string' ? new Element() : node);
    }
    get textContent() { return (this.text ?? '') + this.children.map(child => child.textContent).join(''); }
    set textContent(value) { this.text = value; this.children = []; }
    replaceChildren(...nodes) { this.textContent = ''; this.append(...nodes); }
    toggleAttribute() {}
    setAttribute(name, value) { this.attributes.set(name, value); }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    getClientRects() { return [this.getBoundingClientRect()]; }
    getBoundingClientRect() { return { width: this.clientWidth, height: this.clientHeight, left: 0, top: 0 }; }
    querySelector() { return null; }
    getContext() {
      const canvas = this;
      return new Proxy({
        canvas,
        measureText: text => ({ width: String(text).length * 7, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 3 }),
        createLinearGradient: () => ({ addColorStop() {} }),
      }, { get: (target, key) => target[key] ?? (() => {}) });
    }
  }
  const elements = new Map();
  const $ = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  document = Object.assign(new EventTarget(), {
    getElementById: $, querySelector: $,
    createElement: () => new Element(),
    createElementNS: () => new Element(),
    createTextNode: textContent => Object.assign(new Element(), { textContent }),
  });
  document.documentElement = new Element();
  document.body = new Element();

  let fastResponse = false;
  function chartResponse(url) {
    const range = url.searchParams.get('range');
    if (url.searchParams.has('intraday')) return { status: 'daily-only', intraday: false };
    const symbol = url.pathname.split('/')[3];
    const end = url.searchParams.get('end');
    const through = url.searchParams.get('before') || end;
    const from = chartRange.historyStart(end, range);
    const close = symbol === 'THYAO' ? 110 : 105;
    const basis = url.searchParams.get('basis');
    const candles = url.searchParams.has('candles');
    chartRequests.push({ symbol, range, basis, candles });
    const prices = { open: fastResponse && !candles ? null : 100, high: 115, low: 90.125, close, volume: fastResponse && !candles ? null : 200 };
    const meta = { status: 'available', source: 'fixture', refreshedAt: new Date().toISOString() };
    if (range === '1G') {
      const first = Date.parse(end + 'T07:00:00Z') / 1000;
      const bars = Array.from({ length: 30 }, (_, i) => {
        const time = first + i * 300;
        return { ...prices, time, timestamp: time * 1000 };
      });
      return { ...meta, intraday: true, bars };
    }
    const bars = [];
    const dateStatus = {};
    let adjustedDays = 0;
    if (range !== '1A' || fastResponse) {
      for (let timestamp = Date.parse(fastResponse ? from : chartRange.pageStart(from, through));
        timestamp <= Date.parse(through); timestamp += 86_400_000) {
        const date = new Date(timestamp);
        if (date.getUTCDay() === 0 || date.getUTCDay() === 6) continue;
        const time = date.toISOString().slice(0, 10);
        const raw = { open: prices.open, high: prices.high, low: prices.low, close: prices.close };
        const bar = { ...prices, time, timestamp };
        if (basis === 'adjusted' && symbol !== 'GARAN') {
          let factor = symbol === 'THYAO' ? time < '2024-01-15' ? 0.49 : time < '2025-06-16' ? 0.98 : 1 : 1;
          if (time === '2024-02-13') {
            dateStatus[time] = 'adjustment-mismatch';
            factor = 1;
          } else adjustedDays++;
          Object.assign(bar, Object.fromEntries(Object.entries(raw).map(([key, value]) => [key, value == null ? null : value * factor])), { raw });
        }
        bars.push(bar);
      }
    }
    const adjusted = basis === 'adjusted' && symbol !== 'GARAN';
    return { ...meta, schema: chartRange.chartSchema, market: 'BIST', symbol,
      priceBasis: adjusted ? 'adjusted' : 'raw', interval: '1d', timeZone: 'Europe/Istanbul',
      sourceId: fastResponse ? 'isyatirim-daily-history' + (adjusted ? '+isyatirim-adjustment' : '') : adjusted ? adjustedSource : rawSource,
      nextTo: fastResponse ? null : undefined, missingFields: fastResponse ? ['open', 'volume'] : [], from, through, bars, dateStatus, adjustedDays,
      adjustmentSource: adjusted ? 'İş Yatırım' : undefined,
      adjustmentUnavailable: basis === 'adjusted' && !adjusted,
      unadjustedDays: basis === 'adjusted' ? bars.length - adjustedDays : 0 };
  }

  const chartRequests = [];
  const now = Date.parse('2026-12-03T12:00:00Z');
  class BrowserDate extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  const browser = {
    document, performance, navigator: { userAgent: 'Node' }, location: new URL('http://localhost/'), URL, URLSearchParams, Date: BrowserDate,
    history: { pushState() {} }, scrollTo() {}, setTimeout() {}, clearTimeout() {},
    addEventListener() {}, removeEventListener() {}, devicePixelRatio: 1,
    matchMedia: () => new EventTarget(), getComputedStyle: () => ({ color: 'rgb(0, 0, 0)' }),
    requestAnimationFrame(callback) { frames.set(++frameId, callback); return frameId; },
    cancelAnimationFrame(id) { frames.delete(id); },
    ResizeObserver: class {
      constructor(callback) { this.callback = callback; }
      observe(target) { observers.set(this, target); }
      disconnect() { observers.delete(this); }
    },
    async fetch(path) {
      const url = new URL(path, 'http://localhost/');
      const isChart = url.pathname.endsWith('/chart');
      const ok = fastResponse || !isChart || url.searchParams.get('range') !== '3A';
      const data = !isChart ? { verified: true, items: [] }
        : ok ? chartResponse(url) : { error: 'fixture error' };
      return { ok, json: async () => data };
    },
    require: () => ({ ...chartRange, ...technical, ...watchlist }),
  };
  browser.window = document.defaultView = browser;
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const code = transformSync(app + '\n globalThis.app = { drawChart, state, get chart() { return chart; }, ' +
    'get markers() { return seriesMarkers?.markers() ?? []; } };', { format: 'cjs' }).code;
  const libraryPath = new URL('./lightweight-charts.standalone.production.js', import.meta.resolve('lightweight-charts'));
  const library = readFileSync(libraryPath, 'utf8');
  runInNewContext(library, browser, { filename: 'lightweight-charts.standalone.production.js' });
  runInNewContext(code, browser, { filename: 'app.js' });

  function paint() {
    for (const [observer, target] of observers) {
      observer.callback([{ target, contentRect: target.getBoundingClientRect(),
        devicePixelContentBoxSize: [{ inlineSize: target.clientWidth, blockSize: target.clientHeight }] }]);
    }
    for (let turn = 0; frames.size && turn < 8; turn++) {
      for (const [id, callback] of [...frames]) {
        if (frames.delete(id)) callback(turn * 16);
      }
    }
    assert.equal(frames.size, 0, 'chart draw did not settle');
  }
  async function settled() {
    for (let turn = 0; $('chart').getAttribute('aria-busy') === 'true' && turn < 10; turn++) {
      await new Promise(resolve => setImmediate(resolve));
    }
    assert.equal($('chart').getAttribute('aria-busy'), 'false');
    paint();
  }
  function verifyChart() {
    const { chart } = browser.app;
    assert.equal($('chart').hidden, false, $('price-status').children[0]?.textContent);
    const [pricePane, volumePane] = chart.panes();
    assert.equal(chart.panes().length, 2);
    assert.equal(pricePane.getSeries().length, 1);
    assert.equal(volumePane.getSeries().length, 1);
    assert.ok(pricePane.getHeight() > volumePane.getHeight());
    assert.ok(chart.priceScale('right').width() > 0);
    const [price] = pricePane.getSeries();
    const data = price.data();
    const visible = chart.timeScale().getVisibleRange();
    assert.equal(visible.from, data[0].time);
    assert.equal(visible.to, data.at(-1).time);
    return data;
  }
  function openFromSearch(symbol) {
    $('search').value = symbol;
    $('search').dispatchEvent(new Event('input'));
    $('search-results').children[0].dispatchEvent(new Event('click'));
  }
  function click(id, text) {
    const node = text ? $(id).children.find(button => button.textContent === text) : $(id);
    node.dispatchEvent(new Event('click'));
  }

  openFromSearch('THYAO');
  await settled();
  verifyChart();
  assert.equal(chartRequests.find(request => request.range !== '1G').basis, 'adjusted');
  // Headline price is the latest raw price and never follows range or adjusted/raw choice.
  const headline = $('price').textContent;
  assert.equal(headline, '₺110,00');
  assert.match($('price-label').textContent, /^Son (fiyat|kapanış)/);
  assert.match($('change').textContent, /^1H · [+-]%\d/);
  assert.equal($('chart-basis-adjusted').getAttribute('aria-pressed'), 'true');
  click('chart-ranges', '5Y');
  await settled();
  const daily = verifyChart();
  assert.ok(daily.length > 1200);
  assert.equal($('price').textContent, headline);
  assert.match($('price-meta').textContent, /^Son veri .+ · Son başarılı yenileme /);
  assert.equal($('price-status').textContent, '');
  assert.equal($('price-coverage').textContent, '');
  // Technical history is lazy; this harness does not run idle callbacks.
  click('tab-btn-technical');
  for (let turn = 0; $('technical-summary').children.length < 12 && turn < 10; turn++) {
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.match($('technical-status').textContent, /^Son 1 yıl · düzeltilmiş günlük kapanışlar · son veri 03.12.2026/);
  click('tab-btn-summary');
  assert.ok($('technical-summary').children.length >= 12, 'technical card is independent of the selected range');
  assert.equal($('chart-point').children.length, 0, 'equal prices are shown once');
  assert.equal(browser.app.markers.find(marker => marker.text === '×2').time, '2024-01-15');
  assert.equal(browser.app.markers.find(marker => marker.shape === 'circle'), undefined, 'dividend days are not marked on the chart');
  // Scrubbing: the headline price/label/percent follow the crosshair and snap back when it leaves the chart.
  const { chart: liveChart } = browser.app;
  const [priceSeries] = liveChart.panes()[0].getSeries();
  const rangeLabel = $('change').textContent;
  const lastLabel = $('price-label').textContent;
  liveChart.setCrosshairPosition(53.9, daily[20].time, priceSeries);
  paint();
  assert.equal($('price').textContent, '₺53,90');
  assert.match($('price-label').textContent, /^\d+\.\d+\.\d{4} · düzeltilmiş kapanış$/);
  assert.equal($('change').className, 'up');
  assert.match($('change').textContent, /^5Y · \+%\d/);
  assert.match($('chart-point').textContent, /Kapanış ₺53,90/);
  $('chart').dispatchEvent(Object.assign(new Event('pointerup'), { pointerType: 'touch' }));
  assert.equal($('price').textContent, headline);
  assert.equal($('price-label').textContent, lastLabel);
  assert.equal($('change').textContent, rangeLabel);
  click('chart-type');
  await settled();
  const months = new Set(daily.map(bar => bar.time.slice(0, 7)));
  const monthly = verifyChart();
  assert.equal(monthly.length, months.size);
  assert.equal(browser.app.markers.find(marker => marker.text === '×2').time,
    monthly.find(bar => bar.time.startsWith('2024-01')).time);
  click('chart-type');
  await settled();
  assert.equal(verifyChart().length, daily.length);
  click('chart-basis-raw');
  await settled();
  assert.equal(verifyChart()[20].value, 110);
  assert.equal($('price').textContent, headline);
  assert.match($('price-label').textContent, /^Son (fiyat|kapanış)/);
  assert.match($('technical-status').textContent, /^Son 1 yıl · düzeltilmiş/, 'technical card ignores the chart basis toggle');
  assert.equal(browser.app.markers.length, 0);
  assert.equal($('chart-basis-raw').getAttribute('aria-pressed'), 'true');
  click('chart-basis-adjusted');
  await settled();
  assert.equal(verifyChart()[20].value, daily[20].value);
  assert.equal($('price').textContent, headline);
  $('chart').clientWidth = 350;
  paint();
  verifyChart();

  for (const range of ['1G', '1H']) {
    click('chart-ranges', range);
    await settled();
    verifyChart();
    assert.equal(chartRequests.findLast(request => request.range === range).basis, range === '1G' ? 'raw' : 'adjusted');
    assert.equal($('chart-basis').hidden, range === '1G');
    assert.equal($('price').textContent, headline);
  }

  openFromSearch('GARAN');
  await settled();
  verifyChart();
  assert.equal($('price-status').textContent, '');
  assert.equal($('price').textContent, '₺105,00');
  assert.match($('price-label').textContent, /^Son (fiyat|kapanış)/);

  openFromSearch('ASELS');
  await settled();
  assert.match($('chart').getAttribute('aria-label'), /^ASELS/);
  assert.equal(verifyChart().at(-1).value, 105);
  for (const range of ['1A', '3A']) {
    click('chart-ranges', range);
    await settled();
    assert.equal($('chart').hidden, true);
    assert.equal(browser.app.chart, undefined);
    if (range === '3A') assert.equal($('price-status').children[0].textContent, 'fixture error');
    assert.doesNotThrow(browser.app.drawChart);
    click('chart-ranges', '1H');
    await settled();
    verifyChart();
  }

  // Sticky tabs: exactly one section is visible at a time; the star adds and removes the stock from the watchlist.
  const tabIds = ['summary', 'fundamentals', 'technical', 'news', 'kap'];
  const visibleTabs = () => tabIds.filter(id => !$('tab-' + id).hidden);
  assert.deepEqual(visibleTabs(), ['summary']);
  assert.equal($('tab-btn-summary').getAttribute('aria-selected'), 'true');
  for (const id of tabIds) {
    $('tab-btn-' + id).dispatchEvent(new Event('click'));
    assert.deepEqual(visibleTabs(), [id]);
    assert.equal($('tab-btn-' + id).getAttribute('aria-selected'), 'true');
  }
  assert.equal($('tab-btn-summary').getAttribute('aria-selected'), 'false');
  openFromSearch('THYAO');
  assert.deepEqual(visibleTabs(), ['summary'], 'a new stock opens on the summary tab');
  assert.equal($('watch-toggle').getAttribute('aria-pressed'), 'false');
  $('watch-toggle').dispatchEvent(new Event('click'));
  assert.equal($('watch-toggle').getAttribute('aria-pressed'), 'true');
  assert.equal($('watch-list').children.length, 1);
  $('watch-toggle').dispatchEvent(new Event('click'));
  assert.equal($('watch-toggle').getAttribute('aria-pressed'), 'false');
  assert.equal($('watch-list').children.length, 0);
  // The real HisseTekil contract has no opening/share-volume: even in candle mode
  // the actual chart library receives a daily close line, never a fabricated zero open.
  fastResponse = true;
  const priorYearRequests = chartRequests.filter(request => request.range === '1Y').length;
  click('chart-ranges', '1Y');
  await settled();
  const fastBars = verifyChart();
  assert.ok(fastBars.length > 240);
  assert.ok(fastBars.every(bar => Number.isFinite(bar.value) && bar.open === undefined));
  assert.equal($('chart-type').hidden, true);
  assert.equal($('price-status').textContent, '');
  assert.match($('chart-point').textContent, /—/);
  assert.equal(browser.app.chart.panes()[1].getSeries()[0].data().length, 0);
  assert.equal(chartRequests.filter(request => request.range === '1Y').at(-1).basis, 'adjusted');
  assert.equal(chartRequests.filter(request => request.range === '1Y').length, priorYearRequests + 1);
  for (const range of ['1A', '3A']) {
    click('chart-ranges', range);
    await settled();
    assert.equal($('chart-type').hidden, false);
    assert.ok(verifyChart().every(bar => Number.isFinite(bar.value)));
    click('chart-type');
    assert.match($('price-status').textContent, /Mum verisi indiriliyor/);
    assert.equal($('chart-type').disabled, true);
    await settled();
    assert.equal(chartRequests.at(-1).candles, true);
    assert.ok(verifyChart().every(bar => Number.isFinite(bar.open)));
    assert.ok(browser.app.chart.panes()[1].getSeries()[0].data().length > 0);
    assert.equal($('price-status').textContent, '');
  }
  // Real chart library: monthly candles need only the first session's open.
  const sparse = ['2024-01-02', '2024-01-03', '2024-02-01', '2024-02-02'].map((time, i) => ({
    time, timestamp: Date.parse(time), open: i % 2 ? null : 100, high: 115, low: 90, close: 110, volume: 5000,
  }));
  Object.assign(browser.app.state, { range: '5Y', mode: 'candle', bars: sparse, volumeUnit: 'TRY', adjustmentEvents: [] });
  browser.app.drawChart();
  paint();
  const sparseCandles = verifyChart();
  assert.equal(sparseCandles.length, 2);
  assert.ok(sparseCandles.every(bar => bar.open === 100 && bar.high === 115 && bar.low === 90 && bar.close === 110));
  const [histogram] = browser.app.chart.panes()[1].getSeries();
  assert.ok(histogram.data().every(bar => bar.value === 10000));
  assert.match(histogram.options().priceFormat.formatter(10000), /^₺/);
});
