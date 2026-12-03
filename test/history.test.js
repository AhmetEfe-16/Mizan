import assert from 'node:assert/strict';
import test from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { createApi } from '../data.js';
import { parseBulletin } from '../bist-bulletin.js';
import { chartSchema, chartTimeKey, historyStart, intradayRefreshMs, isVerifiedDailyPage, loadRangePages, pageEnds, readHistoryPage } from '../public/chart-range.js';

test('daily price history loads earlier data without an API key', async () => {
  const seen = [];
  const transport = async url => {
    const [, year, month, date] = url.match(/thb(\d{4})(\d{2})(\d{2})1\.zip$/);
    const session = year + '-' + month + '-' + date;
    seen.push(session);
    const csv = 'TARIH;ISLEM  KODU;ACILIS FIYATI;EN DUSUK FIYAT;EN YUKSEK FIYAT;KAPANIS FIYATI;TOPLAM ISLEM ADEDI;DEGISIM (%)\n' +
      session + ';GARAN.E;10;9;12;11;100;2';
    return new Response(zipSync({ 'bulletin.csv': strToU8(csv) }));
  };
  const api = createApi({ transport, getKey: () => '' });
  const first = await api(new URL('http://localhost/api/stocks/GARAN/chart?range=5Y'));
  assert.ok(first.bars.length > 0);
  assert.ok(first.nextTo);
  const older = await api(new URL('http://localhost/api/stocks/GARAN/chart?range=5Y&before=' + first.nextTo));
  assert.ok(older.bars.at(-1).time < first.bars[0].time);
  assert.ok(seen.includes(first.bars[0].time));
  assert.equal(first.bars.at(-1).close, 11);
  assert.equal(first.intraday, false);
});

test('a bulletin from a different session is rejected', () => {
  const csv = 'TARIH;ISLEM KODU;ACILIS FIYATI;EN DUSUK FIYAT;EN YUKSEK FIYAT;KAPANIS FIYATI;TOPLAM ISLEM ADEDI\n' +
    '2026-12-01;GARAN.E;10;9;12;11;100';
  const archive = zipSync({ 'bulletin.csv': strToU8(csv) });
  assert.throws(() => parseBulletin(archive, '2026-12-02'), /tarihi istenen seansla eşleşmiyor/);
});

test('a UTF-8 BOM does not hide the session date column', () => {
  const csv = '\uFEFFTARIH;ISLEM KODU;ACILIS FIYATI;EN DUSUK FIYAT;EN YUKSEK FIYAT;KAPANIS FIYATI;TOPLAM ISLEM ADEDI\n' +
    '2025-05-05;GARAN.E;10;9;12;11;100';
  const archive = zipSync({ 'bulletin.csv': strToU8(csv) });
  assert.equal(parseBulletin(archive, '2025-05-05').get('GARAN').close, 11);
});

test('a saved BIST session is reused across API instances and symbols', async () => {
  const sessions = new Map();
  const archive = { read: async key => sessions.get(key), write: async (key, rows) => sessions.set(key, rows) };
  let downloads = 0;
  const transport = async url => {
    downloads++;
    const [, year, month, day] = url.match(/thb(\d{4})(\d{2})(\d{2})1\.zip$/);
    const date = [year, month, day].join('-');
    const csv = 'TARIH;ISLEM KODU;ACILIS FIYATI;EN DUSUK FIYAT;EN YUKSEK FIYAT;KAPANIS FIYATI;TOPLAM ISLEM ADEDI\n' +
      date + ';GARAN.E;10;9;12;11;100\n' + date + ';THYAO.E;20;19;21;20.125;200';
    return new Response(zipSync({ 'bulletin.csv': strToU8(csv) }));
  };
  const api = () => createApi({ transport, archive, getKey: () => '', dailyHistory: 'bulletin' });
  const url = symbol => new URL(`http://localhost/api/stocks/${symbol}/chart?range=1H&end=2023-12-25`);
  await api()(url('GARAN'));
  const initialDownloads = downloads;
  const chart = await api()(url('THYAO'));
  assert.equal(downloads, initialDownloads);
  assert.equal(chart.bars.at(-1).close, 20.125);
});

test('search keeps a BIST share without trades and omits KAP auxiliary codes', async () => {
  const transport = async url => {
    if (url.includes('kap.org.tr')) return Response.json([
      { payIslemDurumu: '1', mkkMemberOid: 'bank', stockCode: 'GARAN, TGB', kapMemberTitle: 'Garanti Bankası' },
      { payIslemDurumu: '1', mkkMemberOid: 'hold', stockCode: 'TRHOL', kapMemberTitle: 'Tera Finansal' },
      { payIslemDurumu: '1', mkkMemberOid: 'test', stockCode: 'KTEST', kapMemberTitle: 'KAP Test' },
    ]);
    const [, year, month, date] = url.match(/thb(\d{4})(\d{2})(\d{2})1\.zip$/);
    const session = year + '-' + month + '-' + date;
    const csv = 'TARIH;ISLEM  KODU;ACILIS FIYATI;EN DUSUK FIYAT;EN YUKSEK FIYAT;KAPANIS FIYATI;TOPLAM ISLEM ADEDI;DEGISIM (%)\n' +
      session + ';GARAN.E;10;9;12;11;100;2\n' +
      session + ';TRHOL.E;0;0;0;0;0;0';
    return new Response(zipSync({ 'bulletin.csv': strToU8(csv) }));
  };
  const api = createApi({ transport, getKey: () => '' });
  const catalogue = await api(new URL('http://localhost/api/companies'));
  assert.equal(catalogue.verified, true);
  assert.deepEqual(catalogue.items.map(item => item.symbol), ['GARAN', 'TRHOL']);
  const chart = await api(new URL('http://localhost/api/stocks/TRHOL/chart?range=1H'));
  assert.equal(chart.bars.length, 0);
  assert.match(chart.noTradeOn, /^\d{4}-\d{2}-\d{2}$/);
});

test('each history range automatically loads every page through its calendar boundary', async () => {
  const transport = async url => {
    const [, year, month, date] = url.match(/thb(\d{4})(\d{2})(\d{2})1\.zip$/);
    const session = year + '-' + month + '-' + date;
    const values = session === '2023-12-25' ? '21;19;22;20;123456;-2' : '10;9;12;11;100;2';
    const csv = 'TARIH;ISLEM KODU;ACILIS FIYATI;EN DUSUK FIYAT;EN YUKSEK FIYAT;KAPANIS FIYATI;TOPLAM ISLEM ADEDI;DEGISIM (%)\n' +
      `${session};GARAN.E;${values}`;
    return new Response(zipSync({ 'bulletin.csv': strToU8(csv) }));
  };
  const api = createApi({ transport, getKey: () => '' });
  const end = '2026-12-02';
  for (const [range, from] of Object.entries({ '1H': '2026-11-26', '1A': '2026-11-02', '3A': '2026-09-02', '1Y': '2025-12-02', '5Y': '2021-12-02' })) {
    const chart = await loadRangePages(pageEnds(from, end), before => {
      const query = new URLSearchParams({ range, end });
      if (before) query.set('before', before);
      return api(new URL(`http://localhost/api/stocks/GARAN/chart?${query}`));
    }, () => true, () => {});
    assert.equal(chart.nextTo, null);
    assert.equal(chart.incomplete, false);
    assert.equal(chart.bars[0].time, from);
    assert.equal(chart.bars.at(-1).time, end);
    assert.ok(chart.bars.every((bar, index) => index === 0 || bar.time > chart.bars[index - 1].time));
    const closed = Object.values(chart.dateStatus).filter(status => status === 'closed').length;
    const weekdays = Math.floor((Date.parse(end) - Date.parse(from)) / (7 * 86_400_000)) * 5 - closed;
    assert.ok(chart.bars.length >= weekdays);
    if (range === '5Y') {
      assert.equal(closed, 52);
      assert.equal(chart.bars.length, 1253);
      const bar = chart.bars.find(item => item.time === chartTimeKey({ year: 2023, month: 12, day: 25 }));
      assert.deepEqual([bar.open, bar.low, bar.high, bar.close], [21, 19, 22, 20]);
    }
  }
  const intraday = await loadRangePages(pageEnds(null, end),
    () => api(new URL('http://localhost/api/stocks/GARAN/chart?range=1G')), () => true, () => {});
  assert.equal(intraday.status, 'close-only');
  assert.equal(intraday.closeOnly, true);
  assert.equal(intraday.intraday, false);
  assert.equal(intraday.bars.length, 1);
});

test('calendar range start respects month ends and leap years', () => {
  assert.equal(historyStart('2024-03-31', '1A'), '2024-02-29');
  assert.equal(historyStart('2024-05-31', '3A'), '2024-02-29');
  assert.equal(historyStart('2024-02-29', '1Y'), '2023-02-28');
  assert.equal(historyStart('2024-02-29', '5Y'), '2019-02-28');
});

test('1G requests raw five-minute bars and checks the provider again after 30 seconds', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-02T11:00:00+03:00') });
  let calls = 0;
  const api = createApi({
    getKey: () => 'test-key',
    transport: async (address, options) => {
      const url = new URL(address);
      assert.equal(url.searchParams.get('timeframe'), '5Min');
      assert.equal(url.searchParams.get('adjustment'), 'raw');
      assert.equal(options.headers['X-API-Key'], 'test-key');
      const close = 140 + ++calls;
      return Response.json({ data: [
        { ts_ms: Date.parse('2026-12-01T18:00:00+03:00'), open: 139, high: 140, low: 138, close: 140, volume: 10 },
        { ts_ms: Date.parse('2026-12-02T10:40:00+03:00'), open: 140, high: 143, low: 140, close, volume: 15 },
      ] });
    },
  });
  const chart = () => api(new URL('http://localhost/api/stocks/GARAN/chart?range=1G'));
  const first = await chart();
  assert.equal(first.bars.length, 1);
  assert.equal(first.bars[0].close, 141);
  assert.equal((await chart()).bars[0].close, 141);
  t.mock.timers.tick(intradayRefreshMs);
  const second = await chart();
  assert.equal(second.bars[0].close, 142);
  assert.ok(second.refreshedAt > first.refreshedAt);
});

test('complete historical months are reused across chart ranges', async () => {
  const entries = new Map();
  const storage = { getItem: key => entries.get(key), setItem: (key, value) => entries.set(key, value) };
  let calls = 0;
  const fetchPage = async () => ({ incomplete: false, bars: [++calls] });
  assert.deepEqual((await readHistoryPage(storage, 'GARAN', '2021-12-02', '2026-10-31', fetchPage)).bars, [1]);
  assert.deepEqual((await readHistoryPage(storage, 'GARAN', '2026-09-02', '2026-10-31', fetchPage)).bars, [1]);
  assert.deepEqual((await readHistoryPage(storage, 'GARAN', '2026-10-12', '2026-10-31', fetchPage)).bars, [2]);
  assert.equal(calls, 2);
});

test('chart page cache ignores an older source generation', async () => {
  const staleKey = 'launchpad.bist-page.v3:THYAO:2023-01-01:2023-01-09';
  const entries = new Map([[staleKey, JSON.stringify({ bars: [{ close: 999 }], incomplete: false })]]);
  const storage = { getItem: key => entries.get(key), setItem: (key, value) => entries.set(key, value), removeItem: key => entries.delete(key) };
  let calls = 0;
  const result = await readHistoryPage(storage, 'THYAO', '2023-01-01', '2023-01-09', async () => {
    calls++;
    return { generation: 'new source', incomplete: false, bars: [] };
  });
  assert.equal(calls, 1);
  assert.equal(result.generation, 'new source');
  assert.ok(entries.has(staleKey));
});

test('daily price pages must preserve raw BIST identity, dates and valid OHLC', () => {
  const bar = { time: '2023-01-09', timestamp: Date.parse('2023-01-09T00:00:00Z'), open: 21, high: 22, low: 19, close: 20, volume: 123456 };
  const page = {
    schema: chartSchema, status: 'available', market: 'BIST', symbol: 'THYAO', priceBasis: 'raw',
    interval: '1d', timeZone: 'Europe/Istanbul', sourceId: 'bist-official-daily-bulletin',
    from: '2023-01-03', through: '2023-01-09', bars: [bar],
  };
  const expected = { symbol: 'THYAO', from: '2023-01-03', to: '2023-01-09' };
  assert.equal(isVerifiedDailyPage(page, expected), true);
  assert.equal(isVerifiedDailyPage({ ...page, symbol: 'GARAN' }, expected), false);
  assert.equal(isVerifiedDailyPage({ ...page, priceBasis: 'adjusted' }, expected), false);
  assert.equal(isVerifiedDailyPage({ ...page, through: '2023-01-08' }, expected), false);
  assert.equal(isVerifiedDailyPage({ ...page, bars: [{ ...bar, low: 150 }] }, expected), false);
});
