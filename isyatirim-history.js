import { factorsFromIsYatirim } from './adjustments.js';
import { isSessionDate } from './bist-bulletin.js';
import { chartSchema } from './public/chart-range.js';

const endpoint = 'https://www.isyatirim.com.tr/_layouts/15/Isyatirim.Website/Common/Data.aspx/HisseTekil';
const shift = date => new Date(Date.parse(date) + 86400000).toISOString().slice(0, 10);
const positive = value => typeof value === 'number' && Number.isFinite(value) && value > 0;

export function parseDailyHistory(json, symbol, from, through) {
  if (json?.ok !== true || !Array.isArray(json.value)) throw new Error('İş Yatırım fiyat serisi okunamadı.');
  const dates = new Map();
  for (const row of json.value) {
    if (row?.HGDG_HS_KODU !== symbol) continue;
    const parts = /^(\d{2})-(\d{2})-(\d{4})$/.exec(row.HGDG_TARIH);
    if (!parts) continue;
    const time = `${parts[3]}-${parts[2]}-${parts[1]}`;
    if (time < from || time > through || new Date(time).toISOString().slice(0, 10) !== time) continue;
    if (dates.has(time)) throw new Error('İş Yatırım aynı seans için birden fazla kayıt döndürdü.');
    if (![row.HG_KAPANIS, row.HG_MIN, row.HG_MAX].every(positive) ||
        row.HG_MIN > row.HG_KAPANIS || row.HG_KAPANIS > row.HG_MAX) throw new Error('İş Yatırım ham fiyat alanları geçersiz.');
    // AOF is NOT open. HG_HACIM is TRY turnover, NOT number of shares.
    // A zero-turnover record must never create a traded candle.
    dates.set(time, row.HG_HACIM === 0 ? null : {
      time, timestamp: Date.parse(time), open: null, high: row.HG_MAX, low: row.HG_MIN,
      close: row.HG_KAPANIS, volume: null, turnover: positive(row.HG_HACIM) ? row.HG_HACIM : null, change: null,
    });
  }
  const bars = [...dates.values()].filter(Boolean).sort((a, b) => a.time.localeCompare(b.time));
  if (!bars.length) throw new Error('İş Yatırım fiyat geçmişi boş.');
  return { bars, factors: factorsFromIsYatirim(json, symbol), noTrade: [...dates].filter(([, bar]) => !bar).map(([date]) => date) };
}

export function fastDailyPrices({ transport, memo, latestDay, today, verify = true }) {
  const factorSnapshots = new WeakMap();
  function dailyChart(symbol, from, through) {
    return memo(`isyatirim-history:${symbol}:${from}:${through}`, 5 * 60000, async () => {
      const format = date => date.split('-').reverse().join('-');
      const query = new URLSearchParams({ hisse: symbol, startdate: format(from), enddate: format(through) });
      const response = await transport(endpoint + '?' + query, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Launchpad BIST)', Accept: 'application/json' }, timeout: 20000,
      });
      if (!response.ok) throw new Error('İş Yatırım fiyat geçmişi alınamadı.');
      const { bars, factors, noTrade } = parseDailyHistory(await response.json(), symbol, from, through);
      const dateStatus = Object.fromEntries(noTrade.map(date => [date, 'no-trade']));
      let verification = 'unavailable', noTradeOn = null;
      try {
        const latest = verify ? await latestDay(through) : null;
        if (latest && latest.date >= from) {
          verification = 'verified';
          const official = latest.tape.get(symbol);
          const index = bars.findIndex(bar => bar.time === latest.date);
          if (official) {
            const provider = bars[index];
            const epsilon = Number.EPSILON * Math.max(official.close, provider?.close || 0);
            if (!provider || Math.abs(provider.close - official.close) > 0.005 + epsilon) {
              if (index >= 0) bars[index] = official;
              else bars.push(official);
              dateStatus[latest.date] = provider ? 'bulletin-override' : 'bulletin-added';
            }
          } else {
            if (index >= 0) bars.splice(index, 1);
            dateStatus[latest.date] = official === null ? 'no-trade' : 'not-in-bulletin';
            if (official === null) noTradeOn = latest.date;
          }
        }
      } catch { /* Keep the provider series, but make the failed official check visible. */ }
      bars.sort((a, b) => a.time.localeCompare(b.time));
      const present = new Set(bars.map(bar => bar.time));
      let gaps = false;
      for (let date = from; date <= through; date = shift(date)) {
        if (!isSessionDate(date)) { dateStatus[date] ??= 'closed'; continue; }
        if (!present.has(date) && !dateStatus[date]) {
          dateStatus[date] = date < bars[0]?.time ? 'history-unavailable' : 'not-in-provider';
          if (date < today()) gaps = true;
        }
      }
      const chart = {
        status: 'available', schema: chartSchema, symbol, market: 'BIST', priceBasis: 'raw', interval: '1d',
        timeZone: 'Europe/Istanbul', sourceId: 'isyatirim-daily-history', source: 'İş Yatırım · son seans BIST kontrolü',
        intraday: false, from, through, bars, dateStatus, refreshedAt: new Date().toISOString(),
        incomplete: gaps || (verify && verification === 'unavailable'), verification, noTradeOn, nextTo: null,
        missingFields: ['open', 'volume'], volumeUnit: 'shares', turnoverUnit: 'TRY',
      };
      factorSnapshots.set(chart, factors);
      return chart;
    });
  }
  return { dailyChart, factorsFor: chart => factorSnapshots.get(chart),
    rememberFactors: (chart, factors) => factorSnapshots.set(chart, factors) };
}
