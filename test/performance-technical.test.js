import assert from 'node:assert/strict';
import test from 'node:test';
import { appHarness } from './app-performance-harness.js';
import { chartSchema, historyStart } from '../public/chart-range.js';

const technicalRequests = app => app.requests.filter(path => path.includes('range=1Y'));
function dailyPage(path) {
  const url = new URL(path, 'http://localhost');
  const end = url.searchParams.get('end');
  const through = url.searchParams.get('before') || end;
  const from = historyStart(end, '1Y');
  const bars = [];
  for (let timestamp = Date.parse(from); timestamp <= Date.parse(through); timestamp += 86400000) {
    const day = new Date(timestamp);
    if ([0, 6].includes(day.getUTCDay())) continue;
    const close = 100 + (timestamp / 86400000) % 50;
    const raw = { open: close, close, high: close + 1, low: close - 1 };
    bars.push({ ...raw, raw, volume: 100, timestamp, time: day.toISOString().slice(0, 10) });
  }
  return { schema: chartSchema, status: 'available', market: 'BIST', symbol: url.pathname.split('/')[3],
    interval: '1d', timeZone: 'Europe/Istanbul', priceBasis: 'adjusted',
    sourceId: 'bist-official-daily-bulletin+isyatirim-adjustment', from, through, bars, nextTo: null };
}

test('opening gives the chart priority; idle technical loading still updates summary RSI', async () => {
  const app = appHarness();
  app.openStock({ symbol: 'THYAO', name: 'THYAO' });
  assert.equal(technicalRequests(app).length, 0);
  assert.equal(app.requests.length, 6);
  assert.equal(app.idle.size, 0, 'do not start idle work before the first chart settles');
  // A completed weekly chart releases the idle loader, even with no trading data.
  app.pending.find(item => item.path.includes('intraday=1')).reply({ status: 'intraday-unconfigured', intraday: false });
  await app.flush();
  const daily = app.pending.find(item => item.path.includes('range=1H') && !item.path.includes('intraday'));
  // Invalid/failed chart data must not strand summary RSI forever.
  daily.reply({});
  await app.flush();
  assert.equal(technicalRequests(app).length, 0);
  assert.equal(app.idle.size, 1);
  app.runIdle();
  assert.equal(technicalRequests(app).length, 1);
  const replied = new Set();
  for (let round = 0; round < 12; round++) {
    for (const item of app.pending.filter(item => item.path.includes('range=1Y') && !replied.has(item))) {
      replied.add(item);
      item.reply(dailyPage(item.path));
    }
    await app.flush();
  }
  assert.equal(technicalRequests(app).length, 1);
  assert.ok(Number.isFinite(app.state.techResult?.rsi));
  assert.match(app.get('summary-grid').textContent, /RSI \(14\)/);
  assert.equal(app.state.technicalLoading, false);
  app.setTab('technical');
  assert.equal(technicalRequests(app).length, 1, 'reuse completed technical data');
});

test('technical tab starts immediately, deduplicates pending loads and ignores an old stock', async () => {
  const app = appHarness();
  app.openStock({ symbol: 'THYAO', name: 'THYAO' });
  app.setTab('technical');
  assert.equal(technicalRequests(app).length, 1);
  app.setTab('technical');
  assert.equal(technicalRequests(app).length, 1);
  app.openStock({ symbol: 'ENERY', name: 'ENERY' });
  for (const item of app.pending.filter(item => item.path.includes('range=1Y'))) item.reply(dailyPage(item.path));
  await app.flush();
  assert.equal(technicalRequests(app).length, 1, 'old company stops paging');
  assert.equal(app.state.technical, null);
  app.setTab('technical');
  assert.equal(technicalRequests(app).length, 2);
});
