import { isSessionDate } from './bist-bulletin.js';
import { candlePeriodStart, chartSchema } from './public/chart-range.js';

const next = date => new Date(Date.parse(date) + 86400000).toISOString().slice(0, 10);

// Archive reads never fetch ZIPs. Rebuild each response so newly saved sessions
// immediately replace provider rows, including official no-trade/absent symbols.
export function hybridDailyPrices({ archive, getDay, provider, today, dailyBars }) {
  const snapshots = new Map();
  const monthlyJobs = new Map();
  let active = 0;
  const waiting = [];
  async function download(date) {
    if (active >= 4) await new Promise(resolve => waiting.push(resolve));
    else active++;
    try { return await getDay(date); }
    finally {
      const resume = waiting.shift();
      if (resume) resume();
      else active--;
    }
  }
  return async function dailyChart(symbol, from, through, { candles = false, range, enableCedar = false } = {}) {
    const dates = [];
    for (let date = from; date <= through; date = next(date)) if (isSessionDate(date)) dates.push(date);
    const tapes = new Map();
    // Bound disk/IndexedDB pressure, independently of the download limit.
    for (let offset = 0; offset < dates.length; offset += 24) {
      await Promise.all(dates.slice(offset, offset + 24).map(async date => {
        const saved = await archive.read(date).catch(() => null);
        if (saved) tapes.set(date, new Map(saved));
      }));
    }
    // Today's bulletin is never archived (it can still change), so read that one ZIP directly.
    // Without this the latest session disappears from every daily chart once the bulletin is out.
    const current = today();
    if (dates.includes(current) && !tapes.has(current)) {
      const tape = await getDay(current).catch(() => null);
      if (tape?.size) tapes.set(current, tape);
    }
    if (candles && !enableCedar) {
      await Promise.all(dates.filter(date => !tapes.has(date)).map(async date => {
        const tape = await download(date).catch(() => null);
        if (tape) tapes.set(date, tape);
      }));
    }
    const missing = dates.filter(date => date < today() && !tapes.has(date));
    const fast = missing.length ? await provider.dailyChart(symbol, from, through) : null;
    const snapshotKey = `${symbol}:${from}:${through}`;
    if (fast) {
      snapshots.delete(snapshotKey);
      snapshots.set(snapshotKey, provider.factorsFor(fast));
      if (snapshots.size > 24) snapshots.delete(snapshots.keys().next().value);
    }
    const bars = new Map((fast?.bars ?? []).map(bar => [bar.time, bar]));
    const dateStatus = { ...fast?.dateStatus };
    const cedar = missing.length && enableCedar ? await dailyBars(symbol, from, through).catch(() => null) : null;
    const turnover = cedar?.length > 0;
    if (turnover) {
      for (const bar of cedar) {
        bars.set(bar.time, bar);
        delete dateStatus[bar.time];
      }
    }
    let candlesPending = false;
    if (turnover) {
      // Daily candles need every open; grouped candles only need their first traded row.
      // This also repairs isolated gaps in an otherwise successful DataCedar response.
      const period = range === '5Y' ? 'month' : range === '1Y' ? 'week' : null;
      const firsts = new Map();
      for (const bar of [...bars.values()].sort((a, b) => a.time.localeCompare(b.time))) {
        const start = period ? candlePeriodStart(bar.time, period) : bar.time;
        if (!firsts.has(start)) firsts.set(start, bar);
      }
      const needed = [...firsts.values()].filter(bar => !tapes.has(bar.time) && !Number.isFinite(bar.open)).map(bar => bar.time);
      const jobKey = `${symbol}:${from}:${through}`;
      let job = monthlyJobs.get(jobKey);
      if (!job && needed.length) {
        job = { done: false, tapes: new Map() };
        job.promise = Promise.all(needed.map(async date => {
          const tape = await download(date).catch(() => null);
          if (tape) job.tapes.set(date, tape);
        })).then(() => { job.done = true; });
        monthlyJobs.set(jobKey, job);
        if (monthlyJobs.size > 24) monthlyJobs.delete(monthlyJobs.keys().next().value);
      }
      if (job) {
        if (candles) await job.promise;
        for (const [date, tape] of job.tapes) tapes.set(date, tape);
        candlesPending = !job.done;
      }
    }
    for (const [date, tape] of tapes) {
      const bar = tape.get(symbol);
      if (bar) {
        // When using turnover, never mix the bulletin's share count into the histogram.
        const volume = turnover ? bars.get(date)?.volume ?? bars.get(date)?.turnover ?? null : bar.volume;
        bars.set(date, turnover ? { ...bar, volume } : bar); dateStatus[date] = 'bulletin-override';
      }
      else {
        bars.delete(date);
        dateStatus[date] = bar === null ? 'no-trade' : 'not-in-bulletin';
      }
    }
    if (turnover) {
      const cedarDates = new Set(cedar.map(bar => bar.time));
      for (const [date, bar] of bars) {
        if (!cedarDates.has(date)) bars.set(date, { ...bar, volume: fast?.bars.find(row => row.time === date)?.turnover ?? null });
      }
    }
    const firstPrice = [...bars.keys()].sort()[0];
    for (const [date, status] of Object.entries(dateStatus)) {
      if (status === 'not-in-bulletin' && date < firstPrice) dateStatus[date] = 'history-unavailable';
    }
    const result = {
      ...fast, status: 'available', schema: chartSchema, symbol, market: 'BIST', priceBasis: 'raw',
      interval: '1d', timeZone: 'Europe/Istanbul', intraday: false, from, through, nextTo: null,
      sourceId: fast ? 'isyatirim-daily-history' : 'bist-official-daily-bulletin',
      source: fast ? 'Borsa İstanbul bülteni · İş Yatırım' : 'Borsa İstanbul bülteni',
      bars: [...bars.values()].sort((a, b) => a.time.localeCompare(b.time)), dateStatus,
      ...(turnover ? { volumeUnit: 'TRY', source: 'Borsa İstanbul bülteni · DataCedar · İş Yatırım', candlesPending } : {}),
      refreshedAt: new Date().toISOString(),
      incomplete: Object.values(dateStatus).includes('history-unavailable') ||
        missing.some(date => !bars.has(date) && !['no-trade', 'not-in-bulletin'].includes(dateStatus[date])),
    };
    result.missingFields = result.bars.some(bar => !Number.isFinite(bar.open)) ? ['open', 'volume'] : [];
    const factors = snapshots.get(snapshotKey);
    if (factors) provider.rememberFactors(result, factors);
    return result;
  };
}
