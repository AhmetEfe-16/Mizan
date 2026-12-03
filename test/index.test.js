import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createApi } from '../data.js';
import { indexQuote, parseIndexPoints } from '../market-index.js';

const fixture = JSON.parse(await readFile(new URL('./fixtures/xu100-isyatirim.json', import.meta.url), 'utf8'));
// Both fixture days merged, as one HisseTekil range response would return them.
const fixtureRows = fixture.responses.flatMap(response => response.value);
const indexPath = new URL('http://127.0.0.1/api/index/XU100');

function jsonResponse(body, ok = true) {
  return { ok, status: ok ? 200 : 502, json: async () => body, text: async () => JSON.stringify(body) };
}

// Fake İş Yatırım transport: answers per `hisse` query parameter, never touches the network.
function fakeTransport(answers) {
  const calls = [];
  const transport = async url => {
    const hisse = new URL(url).searchParams.get('hisse');
    calls.push(hisse);
    const answer = answers[hisse];
    if (answer instanceof Error) throw answer;
    return answer ?? jsonResponse({ ok: false }, false);
  };
  return { transport, calls };
}

function apiWith(transport) {
  return createApi({
    transport,
    getKey: () => '',
    archive: { read: async () => null, write: async () => {} },
    factorCacheDirectory: undefined,
  });
}

test('XU100 value, date, previous day, and change come from the fixture END_ENDEKS_KODU 01 rows', async () => {
  const { transport } = fakeTransport({ THYAO: jsonResponse({ ok: true, value: fixtureRows }) });
  const quote = await apiWith(transport)(indexPath);
  assert.equal(quote.symbol, 'XU100');
  assert.equal(quote.name, 'BIST 100');
  assert.equal(quote.value, 5000);
  assert.equal(quote.date, '2026-12-02');
  assert.equal(quote.previousValue, 5050);
  assert.equal(quote.previousDate, '2026-12-01');
  assert.equal(quote.change, -50);
  assert.equal(quote.changePercent, -0.99);
  assert.equal(quote.source, 'İş Yatırım');
  assert.equal(quote.endOfDay, true);
  assert.equal(quote.unavailable, undefined);
  assert.ok(!Number.isNaN(Date.parse(quote.refreshedAt)));
});

test('XU100 response is memoized for 30 minutes', async () => {
  const { transport, calls } = fakeTransport({ THYAO: jsonResponse({ ok: true, value: fixtureRows }) });
  const api = apiWith(transport);
  const first = await api(indexPath);
  const second = await api(indexPath);
  assert.equal(calls.length, 1);
  assert.equal(second.value, first.value);
});

test('XU100 falls back to GARAN when THYAO yields no usable days', async () => {
  const { transport, calls } = fakeTransport({
    THYAO: jsonResponse({ ok: true, value: [] }),
    GARAN: jsonResponse({ ok: true, value: fixtureRows }),
  });
  const quote = await apiWith(transport)(indexPath);
  assert.deepEqual(calls, ['THYAO', 'GARAN']);
  assert.equal(quote.value, 5000);
  assert.equal(quote.unavailable, undefined);
});

test('XU100 is unavailable (HTTP 200 shape, no invented value) when every source fails', async () => {
  const { transport, calls } = fakeTransport({ THYAO: new Error('network down') });
  const api = apiWith(transport);
  assert.deepEqual(await api(indexPath), { symbol: 'XU100', unavailable: true });
  // Failures are not memoized: the next request asks upstream again.
  assert.deepEqual(await api(indexPath), { symbol: 'XU100', unavailable: true });
  assert.equal(calls.length, 4);
});

test('XU100 is unavailable when only one trading day is returned', async () => {
  const oneDay = fixture.responses[0].value;
  const { transport } = fakeTransport({
    THYAO: jsonResponse({ ok: true, value: oneDay }),
    GARAN: jsonResponse({ ok: true, value: oneDay }),
  });
  assert.deepEqual(await apiWith(transport)(indexPath), { symbol: 'XU100', unavailable: true });
});

test('XU100 is unavailable when the upstream reports ok:false', async () => {
  const { transport } = fakeTransport({ THYAO: jsonResponse({ ok: false, value: fixtureRows }) });
  assert.deepEqual(await apiWith(transport)(indexPath), { symbol: 'XU100', unavailable: true, }, 'ok:false must not be trusted');
});

test('other index symbols are not served', async () => {
  const { transport } = fakeTransport({});
  await assert.rejects(apiWith(transport)(new URL('http://127.0.0.1/api/index/XU030')), { status: 404 });
});

test('parseIndexPoints keeps only END_ENDEKS_KODU 01, one value per day, oldest first', () => {
  const rows = [
    { END_ENDEKS_KODU: '01', END_DEGER: 5050, HGDG_TARIH: '01-12-2026' },
    { END_ENDEKS_KODU: '02', END_DEGER: 999, HGDG_TARIH: '01-12-2026' },
    { END_ENDEKS_KODU: '01', END_DEGER: 5000, HGDG_TARIH: '02-12-2026' },
    { END_ENDEKS_KODU: '01', END_DEGER: 0, HGDG_TARIH: '03-12-2026' },
    { END_ENDEKS_KODU: '01', END_DEGER: 5060, HGDG_TARIH: '01-12-2026' },
  ];
  assert.deepEqual(parseIndexPoints(rows), [
    { date: '2026-12-01', value: 5060 },
    { date: '2026-12-02', value: 5000 },
  ]);
  assert.deepEqual(parseIndexPoints(null), []);
});

test('indexQuote uses the two most recent trading days', () => {
  const quote = indexQuote([
    { date: '2026-11-27', value: 100 },
    { date: '2026-11-30', value: 110 },
    { date: '2026-12-01', value: 99 },
  ], 'T');
  assert.equal(quote.previousDate, '2026-11-30');
  assert.equal(quote.change, -11);
  assert.equal(quote.changePercent, -10);
  assert.equal(quote.refreshedAt, 'T');
  assert.equal(indexQuote([{ date: '2026-12-01', value: 99 }], 'T'), null);
});
