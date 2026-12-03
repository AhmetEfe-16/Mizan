const day = 86_400_000;
export const intradayRefreshMs = 30_000;
export const chartSchema = 'launchpad-price-series-v2';
export function candleAvailability(range, bars) {
  const period = range === '5Y' ? 'month' : range === '1Y' ? 'week' : null;
  const required = period ? aggregateCandles(bars, period) : bars;
  const complete = required.length > 0 && required.every(bar => Number.isFinite(bar.open));
  return { visible: complete || ['1A', '3A'].includes(range), download: !complete && ['1A', '3A'].includes(range) };
}
const rangeMonths = { '1A': 1, '3A': 3, '1Y': 12, '5Y': 60 };
const pagePrefix = `launchpad.bist-page.${chartSchema}:`;
const maxPages = 180;
const adjustedPageTtl = 15 * 60_000;
const dailySources = {
  raw: 'bist-official-daily-bulletin',
  adjusted: 'bist-official-daily-bulletin+isyatirim-adjustment',
};
const priceFields = ['open', 'high', 'low', 'close'];

const previousDay = date => new Date(Date.parse(date) - day).toISOString().slice(0, 10);

export function historyStart(end, range) {
  if (range === '1H') return new Date(Date.parse(end) - 6 * day).toISOString().slice(0, 10);
  if (!Object.hasOwn(rangeMonths, range)) return null;
  const date = new Date(end);
  const dayOfMonth = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() - rangeMonths[range] + 1, 0);
  date.setUTCDate(Math.min(dayOfMonth, date.getUTCDate()));
  return date.toISOString().slice(0, 10);
}

export function pageStart(from, end) {
  const monthStart = end.slice(0, 7) + '-01';
  return from > monthStart ? from : monthStart;
}

export function pageEnds(from, end) {
  const ends = [end];
  if (from) {
    while (pageStart(from, ends.at(-1)) > from) ends.push(previousDay(pageStart(from, ends.at(-1))));
  }
  return ends;
}

function validOhlc(prices, missingOpen = false) {
  const { open, high, low, close } = prices ?? {};
  if (missingOpen && open === null) return [high, low, close].every(Number.isFinite) && low > 0 && low <= close && close <= high;
  return [open, high, low, close].every(Number.isFinite) && low > 0 &&
    low <= Math.min(open, close) && Math.max(open, close) <= high;
}

export function isUnadjustedDay(status) {
  return status === 'adjustment-mismatch' || status === 'adjustment-missing';
}

export function isVerifiedDailyPage(page, { symbol, from, to, basis }) {
  const fast = page?.sourceId === 'isyatirim-daily-history' || page?.sourceId === 'isyatirim-daily-history+isyatirim-adjustment';
  if (page?.schema !== chartSchema || page.status !== 'available' || page.market !== 'BIST' ||
      page.symbol !== symbol || page.interval !== '1d' || page.timeZone !== 'Europe/Istanbul' ||
      !Object.hasOwn(dailySources, page.priceBasis) ||
      !(page.sourceId === dailySources[page.priceBasis] || page.sourceId === 'isyatirim-daily-history' + (page.priceBasis === 'adjusted' ? '+isyatirim-adjustment' : '')) ||
      page.from !== from || page.through !== to || !Array.isArray(page.bars)) return false;
  if (basis && page.priceBasis !== basis &&
      !(basis === 'adjusted' && page.priceBasis === 'raw' && page.adjustmentUnavailable === true)) return false;
  let previous = '';
  for (const bar of page.bars) {
    const date = bar?.time;
    const expectedTimestamp = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)
      ? Date.parse(date + 'T00:00:00.000Z') : NaN;
    if (!Number.isFinite(expectedTimestamp) || date < from || date > to || date <= previous ||
        bar.timestamp !== expectedTimestamp || !validOhlc(bar, fast) ||
        !(fast && bar.volume === null) && (!Number.isFinite(bar.volume) || bar.volume <= 0)) return false;
    if ((page.priceBasis === 'adjusted' || bar.raw !== undefined) && !validOhlc(bar.raw, fast)) return false;
    if (bar.raw && (page.priceBasis === 'raw' || isUnadjustedDay(page.dateStatus?.[date])) &&
        priceFields.some(key => bar[key] !== bar.raw[key])) return false;
    previous = date;
  }
  return true;
}

export async function readHistoryPage(storage, symbol, from, end, fetchPage, validate = () => true,
  { basis = 'raw', asOf = end } = {}) {
  const adjusted = basis === 'adjusted';
  // Later sessions can retroactively change the factors for an already cached month.
  const key = pagePrefix + `${basis}:${symbol}:${pageStart(from, end)}:${end}` + (adjusted ? `:${asOf}` : '');
  try {
    const entry = storage.getItem(key);
    if (entry) {
      const cached = JSON.parse(entry);
      const age = Date.now() - cached.savedAt;
      if (validate(cached) && (!adjusted || (age >= 0 && age < adjustedPageTtl))) return cached;
      storage.removeItem(key);
    }
  } catch { /* Continue if storage is unavailable. */ }

  const page = await fetchPage();
  if (validate(page) && !page.incomplete && !page.adjustmentUnavailable) {
    try {
      const keys = Object.keys(storage).filter(item => item.startsWith(pagePrefix));
      if (keys.length >= maxPages) storage.removeItem(keys[0]);
      storage.setItem(key, JSON.stringify(adjusted ? { ...page, savedAt: Date.now() } : page));
    } catch { /* Price history still works without local storage. */ }
  }
  return page;
}

const istanbulParts = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Istanbul', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit',
});
const istanbulClock = time => Object.fromEntries(istanbulParts.formatToParts(new Date(time)).map(part => [part.type, part.value]));

// Bars are stamped with their start, so delay is measured from the bar end. The session counts as open on
// the bar's own date between 09:55 (pre-open) and 18:10 TR; otherwise it is closed (or a non-trading day).
export function intradayDelay(bars, now = Date.now(), intervalMinutes = 5) {
  const last = bars.at(-1);
  if (!last || !Number.isFinite(last.timestamp)) return null;
  const current = istanbulClock(now), lastBar = istanbulClock(last.timestamp);
  const minutes = Number(current.hour) % 24 * 60 + Number(current.minute);
  const sameDay = ['year', 'month', 'day'].every(part => current[part] === lastBar[part]);
  const open = sameDay && minutes >= 9 * 60 + 55 && minutes <= 18 * 60 + 10;
  const barEnd = last.timestamp + intervalMinutes * 60_000;
  return { open, barEnd, delayMinutes: open ? Math.max(0, Math.floor((now - barEnd) / 60_000)) : null };
}

// Headline quote: always the latest raw (traded) price, independent of range and adjusted/raw choice.
// `data` is a 1G response requested with quote=1; `today` is the Istanbul date (YYYY-MM-DD).
export function headlineQuote(data, today) {
  const last = data?.bars?.at(-1);
  if (!last || !Number.isFinite(last.close)) return null;
  const prev = data.previousClose?.close;
  const base = { price: last.close, prev: Number.isFinite(prev) && prev > 0 ? prev : null };
  if (data.intraday && Number.isFinite(last.timestamp)) {
    const { year, month, day } = istanbulClock(last.timestamp);
    const session = `${year}-${month}-${day}`;
    return { ...base, kind: session === today ? 'live' : 'close', timestamp: last.timestamp, date: session };
  }
  return { ...base, kind: 'close', date: last.time };
}

// Fallback from daily bars (no 1G answer): last two raw closes.
export function dailyQuote(bars) {
  const raw = bar => bar?.raw?.close ?? bar?.close;
  const last = bars.at(-1);
  if (!last || !Number.isFinite(raw(last))) return null;
  const prev = raw(bars.at(-2));
  return { price: raw(last), prev: Number.isFinite(prev) && prev > 0 ? prev : null, kind: 'close', date: last.time };
}

export function quoteChange(quote) {
  return quote?.prev ? (quote.price / quote.prev - 1) * 100 : null;
}

export function rangeChange(bars, { intraday, partial }) {
  if (partial || !bars.length || (!intraday && bars.length < 2)) return null;
  const start = intraday ? bars[0].open : bars[0].close;
  const end = bars.at(-1).close;
  if (!Number.isFinite(start) || start <= 0 || !Number.isFinite(end)) return null;
  return (end / start - 1) * 100;
}

export function selectedDayChange(bars, date) {
  const index = bars.findIndex(bar => bar.time === date);
  return index > 0 ? rangeChange(bars.slice(index - 1, index + 1), { intraday: false, partial: false }) : null;
}

export function adjustmentEvents(bars, dateStatus = {}) {
  const events = [];
  const multiplier = new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const shortMultiplier = new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 2 });
  let previous;
  for (const bar of bars) {
    const factor = isUnadjustedDay(dateStatus[bar.time]) ? NaN : bar.close / bar.raw?.close;
    const ratio = factor / previous;
    if (Number.isFinite(ratio) && (ratio > 1.0005 || ratio < 0.9995)) {
      const split = ratio >= 1.2;
      const integer = Math.round(ratio);
      const shortRatio = ratio >= integer - 0.01 && ratio <= integer + 0.01 ? integer : ratio;
      events.push({
        time: bar.time,
        split,
        text: split ? `×${shortMultiplier.format(shortRatio)}` : '',
        label: split ? `Bölünme/bedelsiz ×${multiplier.format(ratio)}` : 'Temettü',
      });
    }
    previous = factor;
  }
  return events;
}

export function candlePeriodStart(time, period) {
  if (period === 'month') return time.slice(0, 7) + '-01';
  // The input is already an Istanbul session date. UTC arithmetic avoids device timezone shifts.
  const date = new Date(time);
  const daysSinceMonday = (date.getUTCDay() + 6) % 7;
  return new Date(date.valueOf() - daysSinceMonday * day).toISOString().slice(0, 10);
}

function ohlc({ open, high, low, close }) {
  return { open, high, low, close };
}

function extendOhlc(prices, bar) {
  prices.high = Math.max(prices.high, bar.high);
  prices.low = Math.min(prices.low, bar.low);
  prices.close = bar.close;
}

export function aggregateCandles(bars, period) {
  const candles = [];
  let current, periodStart;
  for (const bar of bars) {
    const { time, volume, raw } = bar;
    const start = candlePeriodStart(time, period);
    if (start !== periodStart) {
      periodStart = start;
      current = { time, startTime: time, ...ohlc(bar), volume };
      if (raw) current.raw = ohlc(raw);
      candles.push(current);
    } else {
      current.time = time;
      if (current.raw || raw) {
        current.raw ??= ohlc(current);
        extendOhlc(current.raw, raw ?? bar);
      }
      extendOhlc(current, bar);
      current.volume = current.volume == null || volume == null ? null : current.volume + volume;
    }
  }
  return candles;
}

export function chartTimeKey(time) {
  if (!time || typeof time !== 'object') return time;
  const { year, month, day } = time;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export async function loadRangePages(ends, fetchPage, isCurrent, onProgress) {
  if (!isCurrent()) return null;
  const newest = await fetchPage(null);
  if (!isCurrent()) return null;
  if (newest.nextTo === null) {
    onProgress(1, 1, newest.bars?.[0], newest.bars?.at(-1));
    return newest;
  }
  const pages = Array(ends.length);
  const oldest = ends.length - 1;
  const order = oldest ? [0, oldest, ...ends.slice(1, -1).map((_, index) => index + 1)] : [0];
  let pending = 0;
  let completed = 0;
  let failed = false;
  async function loadNext() {
    while (isCurrent() && !failed && pending < order.length) {
      const index = order[pending++];
      try {
        pages[index] = index ? await fetchPage(ends[index]) : newest;
      } catch (error) {
        failed = true;
        throw error;
      }
      if (isCurrent()) onProgress(++completed, pages.length, pages[oldest]?.bars?.[0], pages[0]?.bars?.at(-1));
    }
  }
  await Promise.all(order.slice(0, 3).map(loadNext));
  if (!isCurrent()) return null;
  const first = pages[0];
  if (!oldest) return { ...first, nextTo: null };
  const incomplete = pages.some(page => page.incomplete);
  const dateStatus = Object.assign({}, ...pages.map(page => page.dateStatus));
  const adjustmentUnavailable = pages.some(page => page.adjustmentUnavailable);
  const bars = pages.reverse().flatMap(page => adjustmentUnavailable && page.priceBasis === 'adjusted'
    ? page.bars.map(bar => ({ ...bar, ...bar.raw }))
    : page.bars);
  const adjusted = pages.some(page => page.priceBasis === 'adjusted');
  const adjustment = adjustmentUnavailable ? {
    priceBasis: 'raw', sourceId: dailySources.raw, adjustmentSource: undefined,
    adjustmentUnavailable: true, adjustedDays: 0, unadjustedDays: bars.length,
  } : adjusted ? {
    adjustedDays: pages.reduce((sum, page) => sum + (page.adjustedDays ?? 0), 0),
    unadjustedDays: pages.reduce((sum, page) => sum + (page.unadjustedDays ?? 0), 0),
  } : {};
  return { ...first, ...adjustment, bars, dateStatus, nextTo: null, incomplete };
}

// Period change for the headline label: latest raw price over the close of the period's first trading day.
// The reference comes from the displayed series (adjusted when adjusted, so splits/dividends make no fake return).
// 1G uses the quote's previous raw close. Returns null for partial history. `basis` tells which series the reference used.
export function periodChange({ range, bars, quote, point, reference, priceBasis, dateStatus, incomplete }) {
  if (range === '1G') {
    const price = point ? point.close : quote?.price;
    const value = quote?.prev && Number.isFinite(price) ? (price / quote.prev - 1) * 100 : null;
    return value === null ? null : { value, basis: 'raw' };
  }
  if (reference && range === '1H' && bars?.length) {
    // Intraday week: reference is the raw close of the first trading day, bars are raw too.
    const latest = point ? point.close : Number.isFinite(quote?.price) ? quote.price : bars.at(-1).close;
    if (!(reference.close > 0) || !Number.isFinite(latest)) return null;
    return { value: (latest / reference.close - 1) * 100, basis: 'session' };
  }
  const first = bars?.[0];
  const last = bars?.at(-1);
  if (incomplete || !first || bars.length < 2) return null;
  const adjusted = priceBasis === 'adjusted' && !isUnadjustedDay(dateStatus?.[first.time]);
  // While scrubbing, `point` is the hovered bar of the same series as the reference; otherwise the latest raw price.
  const end = point ? point.close : Number.isFinite(quote?.price) ? quote.price : (last.raw?.close ?? last.close);
  if (!Number.isFinite(first.close) || first.close <= 0 || !Number.isFinite(end)) return null;
  return { value: (end / first.close - 1) * 100, basis: adjusted ? 'adjusted' : 'raw' };
}

export function periodChangeText(range, change, format) {
  if (!change) return '';
  const sign = change.value >= 0 ? '+' : '-';
  return `${range} · ${sign}%${format(Math.abs(change.value))}` + (range !== '1G' && change.basis === 'raw' ? ' · ham' : '');
}

// Label under the headline price while scrubbing: "29.09.2022 · düzeltilmiş kapanış", "29.09.2022 · kapanış", "13:40" (1G).
export function scrubLabelText(when, { intraday, adjusted }) {
  return intraday ? when : `${when} · ${adjusted ? 'düzeltilmiş kapanış' : 'kapanış'}`;
}

export function clampLabelLeft(x, width, containerWidth) {
  return Math.max(0, Math.min(x - width / 2, containerWidth - width));
}
