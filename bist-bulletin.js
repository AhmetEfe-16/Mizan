import { unzipSync } from 'fflate';
import { chartSchema, pageStart } from './public/chart-range.js';
import { providerQueue } from './request-cache.js';

const day = 86_400_000;
const dailySource = 'Borsa İstanbul bülteni';
const bulletinHost = 'https://www.borsaistanbul.com';
const shift = (date, days) => new Date(Date.parse(date) + days * day).toISOString().slice(0, 10);
// Weekday full closures in the downloaded interval, from BIST's official calendar.
// https://www.borsaistanbul.com/resmi-tatil-gunleri
const fullClosures = new Set([
  '2022-05-02','2022-05-03','2022-05-04','2022-05-19','2022-07-11','2022-07-12','2022-07-15','2022-08-30',
  // Exchange closure and cancelled 8 February trades: https://www.kap.org.tr/tr/Bildirim/1111497
  '2023-02-08','2023-02-09','2023-02-10','2023-02-13','2023-02-14',
  '2023-04-21','2023-05-01','2023-05-19','2023-06-28','2023-06-29','2023-06-30','2023-08-30',
  '2024-01-01','2024-04-10','2024-04-11','2024-04-12','2024-04-23','2024-05-01','2024-06-17','2024-06-18','2024-06-19','2024-07-15','2024-08-30','2024-10-29',
  '2025-01-01','2025-03-31','2025-04-01','2025-04-23','2025-05-01','2025-05-19','2025-06-06','2025-06-09','2025-07-15','2025-10-29',
  '2026-01-01','2026-03-20','2026-04-23','2026-05-01','2026-05-19','2026-05-27','2026-05-28','2026-05-29','2026-07-15','2026-10-29',
]);

export function isSessionDate(date) {
  return ![0, 6].includes(new Date(date).getUTCDay()) && !fullClosures.has(date);
}

export function parseBulletin(bytes, requestedDate) {
  const archive = unzipSync(bytes, { filter: entry => /\.csv$/i.test(entry.name) && entry.originalSize <= 6_000_000 });
  const file = Object.values(archive)[0];
  if (!file) throw new Error('BIST bülteninde CSV bulunamadı.');
  const encoding = file[0] === 0xef && file[1] === 0xbb && file[2] === 0xbf ? 'utf-8' : 'windows-1254';
  const lines = new TextDecoder(encoding).decode(file).split(/\r?\n/);
  const columns = lines[0].split(';').map(header => header.trim().replace(/\s+/g, ' '));
  const [date, code, open, low, high, close, volume, change] =
    ['TARIH', 'ISLEM KODU', 'ACILIS FIYATI', 'EN DUSUK FIYAT', 'EN YUKSEK FIYAT', 'KAPANIS FIYATI', 'TOPLAM ISLEM ADEDI', 'DEGISIM (%)']
      .map(header => columns.indexOf(header));
  if ([date, code, open, low, high, close, volume].includes(-1)) throw new Error('BIST bülteninin fiyat sütunları okunamadı.');
  const series = new Map();
  for (const line of lines.slice(1)) {
    const fields = line.split(';');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fields[date]) || !fields[code]?.endsWith('.E')) continue;
    if (requestedDate && fields[date] !== requestedDate) throw new Error('BIST bülteninin tarihi istenen seansla eşleşmiyor.');
    const symbol = fields[code].slice(0, -2);
    const tradedVolume = Number(fields[volume]?.replace(',', '.')) || 0;
    const prices = [open, high, low, close].map(index => Number(fields[index]?.replace(',', '.')));
    if (!tradedVolume || !prices.every(price => Number.isFinite(price) && price > 0)) {
      series.set(symbol, null);
      continue;
    }
    const [opening, maximum, minimum, closing] = prices;
    series.set(symbol, {
      time: fields[date], timestamp: Date.parse(fields[date]), open: opening, high: maximum, low: minimum, close: closing,
      volume: tradedVolume, change: fields[change] ? Number(fields[change].replace(',', '.')) : null,
    });
  }
  return series;
}

export function bulletinPrices({ transport, memo, today, archive, now = () => new Date() }) {
  const downloads = providerQueue({ concurrency: 4 });
  async function getDay(date) {
    return memo('bist-day:' + date, date === today() ? 5 * 60_000 : day, async () => {
      if (date < today() && archive) {
        const saved = await archive.read(date).catch(() => null);
        if (saved) return new Map(saved);
      }
      return downloads(async () => {
        const [year, month, dateOfMonth] = date.split('-');
        const response = await transport(`${bulletinHost}/data/thb/${year}/${month}/thb${year}${month}${dateOfMonth}1.zip`, { binary: true });
        if (response.status === 404) return null;
        if (!response.ok) throw new Error('BIST bülteni şu anda alınamıyor.');
        const prices = parseBulletin(new Uint8Array(await response.arrayBuffer()), date);
        if (date < today() && archive && prices.size) {
          await archive.write(date, [...prices]).catch(() => {});
        }
        return prices;
      });
    });
  }

  function weekdays(from, to) {
    const dates = [];
    for (let date = to; date >= from; date = shift(date, -1)) {
      const weekday = new Date(date).getUTCDay();
      if (weekday > 0 && weekday < 6) dates.push(date);
    }
    return dates;
  }

  function recentMarketSymbols() {
    return memo('bist-catalogue:' + today(), 5 * 60_000, async () => {
      const symbols = new Set();
      let reports = 0;
      for (const date of weekdays(shift(today(), -7), today())) {
        const tape = await getDay(date).catch(() => null);
        if (!tape?.size) continue;
        for (const symbol of tape.keys()) symbols.add(symbol);
        if (++reports === 2) break;
      }
      return symbols;
    });
  }

  async function dailyChart(symbol, earliest, lastDate) {
    const windowStart = pageStart(earliest, lastDate);
    const workdays = weekdays(windowStart, lastDate);
    const dates = workdays.filter(date => !fullClosures.has(date));
    const bars = [];
    const dateStatus = Object.fromEntries(workdays.filter(date => fullClosures.has(date)).map(date => [date, 'closed']));
    let failures = 0;
    let latestBulletin;
    let latestSessionHadNoTrade = false;
    for (let index = 0; index < dates.length; index += 4) {
      const replies = await Promise.allSettled(dates.slice(index, index + 4).map(date => getDay(date).catch(() => getDay(date))));
      for (const [offset, reply] of replies.entries()) {
        const date = dates[index + offset];
        if (reply.status === 'rejected') { failures++; dateStatus[date] = 'unavailable'; continue; }
        if (!reply.value) {
          dateStatus[date] = 'unavailable';
          if (date < today()) failures++;
          continue;
        }
        const bar = reply.value.get(symbol);
        if (!bar) dateStatus[date] = bar === null ? 'no-trade' : 'not-in-bulletin';
        if (!latestBulletin) {
          latestBulletin = dates[index + offset];
          latestSessionHadNoTrade = bar === null;
        }
        if (bar) bars.push(bar);
      }
    }
    return {
      status: 'available', schema: chartSchema, symbol, market: 'BIST', priceBasis: 'raw',
      interval: '1d', timeZone: 'Europe/Istanbul', sourceId: 'bist-official-daily-bulletin',
      source: dailySource, intraday: false, from: earliest, through: lastDate,
      bars: bars.reverse(), dateStatus, refreshedAt: now().toISOString(), incomplete: failures > 0,
      noTradeOn: latestSessionHadNoTrade ? latestBulletin : null,
      nextTo: windowStart > earliest ? shift(windowStart, -1) : null,
    };
  }

  // Missing publications (404) are cheap probes; only the newest published ZIP is read.
  async function latestDay(through) {
    for (let date = through, count = 0; count < 14; date = shift(date, -1), count++) {
      if (!isSessionDate(date)) continue;
      const tape = await getDay(date);
      if (tape?.size) return { date, tape };
    }
    return null;
  }

  return { dailyChart, recentMarketSymbols, getDay, latestDay };
}
