import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { zipSync, strToU8 } from 'fflate';
import { memoPools, reportDiskCache, retryDelay, providerQueue } from '../request-cache.js';
import { createApi } from '../data.js';

test('daily LRU churn preserves durable snapshots and evicts at 60', async () => {
  const memo = memoPools(); let durable = 0; let first = 0;
  await memo('factors:TEST', 10000, async () => ++durable);
  await memo('bist-day:0', 10000, async () => ++first);
  for (let i = 1; i <= 60; i++) await memo('bist-day:' + i, 10000, async () => i);
  assert.equal(await memo('factors:TEST', 10000, async () => ++durable), 1);
  assert.equal(await memo('bist-day:0', 10000, async () => ++first), 2);
});

test('HTTP-date Retry-After and failed queue recovery preserve backoff and capacity', async () => {
  const time = Date.parse('2026-12-03T09:00:00Z');
  const response = new Response('', { status: 429, headers: { 'Retry-After': new Date(time + 5000).toUTCString() } });
  assert.equal(retryDelay(response, 0, () => time), 5000);
  assert.equal(retryDelay(new Response('', { headers: { 'Retry-After': 'invalid' } }), 1, () => time), 2000);
  const queue = providerQueue();
  const failed = queue(async () => { throw new Error('offline'); });
  const next = queue(async () => 'recovered');
  await assert.rejects(failed); assert.equal(await next, 'recovered');
});

test('KAP caps concurrency at three', async () => {
  let active = 0; let maximum = 0; const releases = [];
  const api = createApi({ getKey: () => '', transport: async () => {
    active++; maximum = Math.max(maximum, active);
    await new Promise(resolve => releases.push(resolve)); active--;
    return new Response('<div></div>');
  } });
  let complete = false;
  const work = Promise.all(Array.from({ length: 8 }, (_, i) => api(new URL(`http://local/api/disclosures/${i + 1}`)))).then(() => { complete = true; });
  while (releases.length < 3) await new Promise(resolve => setImmediate(resolve));
  assert.equal(active, 3);
  while (!complete) {
    releases.splice(0).forEach(resolve => resolve());
    await new Promise(resolve => setImmediate(resolve));
  }
  await work; assert.equal(maximum, 3);
});

test('KAP retries 429/socket twice and negative caches for 45s', async () => {
  let time = 0; let calls = 0; const waits = [];
  const api = createApi({ getKey: () => '', now: () => time, sleep: async ms => { waits.push(ms); time += ms; },
    transport: async () => {
      calls++;
      if (calls === 1) return new Response('', { status: 429, headers: { 'Retry-After': '3' } });
      throw new TypeError('socket failed');
    } });
  const url = new URL('http://local/api/disclosures/123');
  await assert.rejects(api(url)); assert.equal(calls, 3); assert.deepEqual(waits, [3000, 2000]);
  await assert.rejects(api(url)); assert.equal(calls, 3);
  time += 45001;
  await assert.rejects(api(url)); assert.equal(calls, 6);
});

test('DataCedar serializes symbols and retries 429 once with starts >=1100ms apart', async () => {
  let time = 0; const starts = []; let active = 0; let maximum = 0;
  const api = createApi({ getKey: () => 'offline', now: () => time, sleep: async ms => { time += ms; },
    transport: async () => {
      starts.push(time); active++; maximum = Math.max(maximum, active);
      await Promise.resolve(); active--;
      return starts.length === 1 ? new Response('', { status: 429 }) : Response.json({ data: [] });
    } });
  await Promise.all(['AAAA', 'BBBB', 'CCCC'].map(symbol => api(new URL(`http://local/api/stocks/${symbol}/chart?range=1G`))));
  assert.equal(maximum, 1); assert.equal(starts.length, 4);
  assert.ok(starts.slice(1).every((start, i) => start - starts[i] >= 1100));
});

test('disk report lists survive instances, expire after six hours, omit partial lists', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'launchpad-report-test-'));
  try {
    let time = 0;
    const first = reportDiskCache(directory, { now: () => time });
    await first.write('company:full', { items: [{ id: 1 }], partial: false });
    const second = reportDiskCache(directory, { now: () => time });
    assert.equal((await second.read('company:full')).items[0].id, 1);
    await second.write('company:partial', { items: [{ id: 2 }], partial: true });
    assert.equal(await first.read('company:partial'), null);
    time += 6 * 3600000;
    assert.equal(await second.read('company:full'), null);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('valuation stops at latest plus prior Q4, full reports still scan, and price refreshes independently', async () => {
  const fixture = JSON.parse(readFileSync(new URL('../test/fixtures/multiples-sources.json', import.meta.url), 'utf8'));
  let time = Date.parse('2026-12-03T09:00:00Z'); let lists = 0; let details = 0; let close = 12.5;
  const transport = async (address, options) => {
    const url = new URL(address);
    if (url.pathname.endsWith('/items/IGS/A')) return Response.json(fixture.companies);
    if (url.pathname.endsWith('/byCriteria')) {
      lists++;
      const { fromDate, toDate } = JSON.parse(options.body);
      return Response.json(fixture.filings.MEYSU.filter(item => {
        const date = item.publishDate.slice(0, 10).split('.').reverse().join('-');
        return date >= fromDate && date <= toDate;
      }));
    }
    if (url.pathname.startsWith('/tr/Bildirim/')) {
      details++;
      return new Response(fixture.tables[url.pathname.split('/').at(-1)].join('\n'));
    }
    if (url.pathname.endsWith('/HisseTekil')) return Response.json(fixture.providers.MEYSU);
    if (url.pathname.endsWith('thb202612031.zip')) {
      const lines = fixture.bulletin.map(line => line.replaceAll('2026-12-02', '2026-12-03'));
      const columns = lines[0].split(';');
      const closing = columns.findIndex(column => column.trim() === 'KAPANIS FIYATI');
      const rows = lines.map(line => {
        const values = line.split(';');
        if (values.includes('MEYSU.E')) values[closing] = String(close);
        return values.join(';');
      });
      return new Response(zipSync({ 'bulletin.csv': strToU8(rows.join('\n')) }));
    }
    if (url.pathname.endsWith('.zip')) return new Response(null, { status: 404 });
    throw new Error('Unexpected offline request ' + address);
  };
  const api = createApi({ transport, getKey: () => '', now: () => time });
  const url = new URL('http://local/api/stocks/MEYSU/multiples');
  const first = await api(url);
  assert.equal(lists, 1); assert.equal(first.price.close, 12.5);
  const initialDetails = details;
  time += 5 * 60000 + 1; close = 13.5;
  const second = await api(url);
  assert.equal(second.price.close, 13.5); assert.equal(details, initialDetails); assert.equal(lists, 1);
  await api(new URL('http://local/api/stocks/MEYSU/reports'));
  assert.ok(lists > 1, 'full report history must continue beyond the valuation basis');
});
