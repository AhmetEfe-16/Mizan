import { load } from 'cheerio/slim';
import { adjustmentFactors, applyFactors } from './adjustments.js';
import { bulletinPrices } from './bist-bulletin.js';
import { fastDailyPrices } from './isyatirim-history.js';
import { hybridDailyPrices } from './hybrid-history.js';
import { cedarDailyPrices } from './datacedar-history.js';
import { checkNewsArticles, filterNews, missingPublisherScopes, newsLimit, newsRssUrl, newsUserAgent, parseNewsRss } from './news.js';
import { chartSchema, historyStart, intradayRefreshMs } from './public/chart-range.js';
import { calculateMultiples, isFinancialCompany, readReportFinancials } from './multiples.js';
import { indexQuote, parseIndexPoints } from './market-index.js';
import { memoPools, providerQueue, retryDelay, reportDiskCache, delay } from './request-cache.js';

const kap = 'https://www.kap.org.tr';
const marketCapitalUrl = 'https://www.isyatirim.com.tr/_layouts/15/Isyatirim.Website/Common/Data.aspx/HisseTekil';
const prices = 'https://api.datacedar.com/v3';


const hour = 60 * 60 * 1000;
const day = 24 * hour;
const archiveStart = '2009-06-01';
const tickerPattern = /^[A-Z0-9]{2,12}$/;
const timeZone = 'Europe/Istanbul';
const dateFormat = new Intl.DateTimeFormat('sv-SE', { timeZone });

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Rolls ascending 5-minute bars up into fixed buckets (Istanbul is UTC+3 all year, so UTC buckets align with the clock).
export function aggregateBars(bars, minutes) {
  const size = minutes * 60_000;
  const result = [];
  for (const bar of bars) {
    const timestamp = Math.floor(bar.timestamp / size) * size;
    const current = result.at(-1);
    if (current?.timestamp === timestamp) {
      current.high = Math.max(current.high, bar.high);
      current.low = Math.min(current.low, bar.low);
      current.close = bar.close;
      // A bucket with any missing 5-minute volume has no trustworthy total, so it is left null (not drawn).
      current.volume = current.volume == null || bar.volume == null ? null : current.volume + bar.volume;
    } else result.push({ ...bar, timestamp, time: timestamp / 1000 });
  }
  return result;
}

export function createApi({ transport, getKey, archive, factorCacheDirectory, dailyHistory = 'auto',
  reportCacheDirectory = archive && typeof process !== 'undefined' && process.versions?.node
    ? '.launchpad-cache/reports' : null, now = Date.now, sleep = delay }) {
  const memo = memoPools({ now });
  const kapQueue = providerQueue({ concurrency: 3, now, sleep });
  const priceQueue = providerQueue({ now, sleep });
  let lastPriceStart = -Infinity;
  const negative = new Map();
  const reportDisk = reportDiskCache(reportCacheDirectory, { now });

  async function upstream(url, source, options) {
    const isKap = source === 'KAP';
    const isPrice = source === 'DataCedar';
    const key = url + ':' + (options?.body ?? '');
    const run = async () => {
      const prior = negative.get(key);
      if (isKap && prior?.expires > now()) throw prior.error;
      negative.delete(key);
      let timeout = false;
      for (let attempt = 0; ; attempt++) {
        timeout = false;
        if (isPrice) {
          const wait = lastPriceStart + 1100 - now();
          if (wait > 0) await sleep(wait);
          lastPriceStart = now();
        }
        let response;
        let socket = false;
        try {
          response = await transport(url, options);
          if (response.ok || (isPrice && options?.allowHistoryLimit && response.status === 403)) return response;
        } catch (error) {
          timeout = error.name === 'TimeoutError';
          socket = timeout || error.name === 'TypeError' || /ECONN|EPIPE|ETIMEDOUT|UND_ERR|socket/i.test(String(error.code ?? error.cause?.code ?? error.message));
        }
        if (attempt < (isKap ? 2 : isPrice ? 1 : 0) && (response?.status === 429 || (isKap && socket))) {
          await sleep(Math.max(isPrice ? 1100 : 0, retryDelay(response, attempt, now)));
          continue;
        }
        const error = new HttpError(timeout ? 504 : 502, timeout ? `${source} zamanında yanıt vermedi.` : `${source} şu anda veri döndürmüyor.`);
        if (isKap) {
          negative.set(key, { error, expires: now() + 45_000 });
          if (negative.size > 300) negative.delete(negative.keys().next().value);
        }
        throw error;
      }
    };
    return isKap ? kapQueue(run) : isPrice ? priceQueue(run) : run();
  }

  function clean(value = '') {
    return String(value ?? '').replace(/\s+/g, ' ').trim();
  }

  function symbols(value) {
    return clean(value).split(/[,\s]+/).filter(x => tickerPattern.test(x));
  }

  function dateShift(value, days) {
    return new Date(Date.parse(value + 'T00:00:00Z') + days * day).toISOString().slice(0, 10);
  }

  function goodDate(value) {
    return /^\d{4}-\d{2}-\d{2}$/.test(value ?? '') &&
      Number.isFinite(Date.parse(value)) && dateShift(value, 0) === value;
  }

  async function companies() {
    return memo('companies', 12 * hour, async () => {
      const data = await (await upstream(kap + '/tr/api/company/items/IGS/A', 'KAP')).json();
      if (!Array.isArray(data)) throw new HttpError(502, 'KAP şirket listesi okunamadı.');
      const result = new Map();
      for (const company of data) {
        if (String(company.payIslemDurumu) !== '1' || !company.mkkMemberOid) continue;
        const stockCodes = symbols(company.stockCode);
        for (const symbol of stockCodes) {
          result.set(symbol, {
            symbol, name: clean(company.kapMemberTitle), id: company.mkkMemberOid,
            financialType: company.financialType, stockCodes,
          });
        }
      }
      if (!result.size) throw new HttpError(502, 'KAP şirket listesi boş döndü.');
      return [...result.values()].sort((a, b) => a.symbol.localeCompare(b.symbol, 'tr'));
    });
  }

  function kapTimestamp(value) {
    const match = clean(value).match(/^(\d{2})\.(\d{2})\.(\d{4})\s+(\d{2}:\d{2}(?::\d{2})?)/);
    if (!match) return null;
    const [, date, month, year, clock] = match;
    return `${year}-${month}-${date}T${clock.length === 5 ? clock + ':00' : clock}+03:00`;
  }

  async function disclosures(companyId, from, to) {
    return memo(`kap:${companyId}:${from}:${to}`, 10 * 60_000, async () => {
      const response = await upstream(kap + '/tr/api/disclosure/members/byCriteria', 'KAP', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fromDate: from, toDate: to, memberType: 'IGS', mkkMemberOidList: [companyId] }),
      });
      const data = await response.json();
      if (!Array.isArray(data)) throw new HttpError(502, 'KAP tarih aralığı için bildirim listesi döndürmedi.');
      return data.filter(item => Number.isSafeInteger(item.disclosureIndex)).map(item => ({
        id: item.disclosureIndex,
        title: clean(item.subject || item.summary || item.kapTitle),
        summary: clean(item.summary),
        company: clean(item.kapTitle),
        time: kapTimestamp(item.publishDate),
        type: item.disclosureType,
        year: Number(item.year),
        quarter: Number(item.period),
        stocks: symbols(item.stockCodes),
      })).sort((a, b) => (b.time ?? '').localeCompare(a.time ?? '') || b.id - a.id);
    });
  }

  async function reportList(company, valuation = false) {
    const key = `${company.id}:${company.symbol}:${valuation ? 'valuation' : 'full'}`;
    return memo(`reports:${key}`, 6 * hour, async () => {
      const saved = await reportDisk.read(key);
      if (saved) return saved;
      const reports = new Map();
      const grouped = () => [...reports.values()].map(([primary, ...alternatives]) => ({ ...primary, alternatives }))
        .sort((a, b) => b.year - a.year || b.quarter - a.quarter).slice(0, 20);
      let to = dateFormat.format(new Date(now()));
      for (let batch = 0; batch < 7 && reports.size < 20; batch++) {
        const from = dateShift(to, -349);
        let items;
        try {
          items = await disclosures(company.id, from, to);
        } catch (error) {
          if (!reports.size) throw error;
          return { items: grouped(), partial: true };
        }
        for (const item of items) {
          if (item.type !== 'FR' || !/^finansal rapor\b/i.test(item.title) ||
              !item.year || item.quarter < 1 || item.quarter > 4 ||
              (item.stocks.length && !item.stocks.includes(company.symbol))) continue;
          const period = `${item.year}/${item.quarter}`;
          if (!reports.has(period)) reports.set(period, []);
          if (reports.get(period).length < 3) reports.get(period).push(item);
        }
        const latest = grouped()[0];
        if (valuation && latest && (latest.quarter === 4 || reports.has(`${latest.year - 1}/4`))) break;
        to = dateShift(from, -1);
      }
      const result = {
        items: grouped(),
        partial: false,
      };
      await reportDisk.write(key, result);
      return result;
    });
  }

  function financialSummary(company) {
    return memo('financial-summary:' + company.id, 6 * hour, async () => {
      const response = await upstream(kap + '/tr/sirket-finansal-bilgileri/' + encodeURIComponent(company.id), 'KAP');
      const html = await response.text();
      const $ = load(html);
      // KAP streams some table rows into HTML placeholders after the initial table markup.
      for (const [, segmentId, placeholderId] of html.matchAll(/\$RS\("(S:[a-f0-9]+)","(P:[a-f0-9]+)"\)/gi)) {
        const placeholder = $('template[id="' + placeholderId + '"]');
        const segment = $('[id="' + segmentId + '"]');
        if (placeholder.length && segment.length) {
          placeholder.replaceWith(segment.contents());
          segment.remove();
        }
      }
      return $('table.table-auto').map((_, table) => {
        const rows = $(table).find('tr').toArray()
          .map(row => $(row).children('td,th').map((_, cell) => clean($(cell).text())).get());
        const [header = [], ...lines] = rows;
        const records = new Map();
        for (const [label, ...values] of lines) {
          if (label && values.length + 1 === header.length && values.some(Boolean)) records.set(label, { label, values });
        }
        return { title: header[0], periods: header.slice(1), records: [...records.values()] };
      }).get().filter(table => table.periods.length && table.records.length);
    });
  }

  async function periodSummary(company, period) {
    return (await financialSummary(company)).flatMap(table => {
      const index = table.periods.indexOf(period);
      if (index < 0) return [];
      return [{ title: table.title, headings: [period], rows: table.records.filter(item => item.values[index])
        .map(item => ({ label: item.label, values: [item.values[index]] })) }];
    });
  }

  function kapAttachments($) {
    const attachments = new Map();
    for (const element of $('a[href*="/tr/api/file/download/"]').toArray()) {
      const url = new URL($(element).attr('href'), kap);
      if (url.origin === kap && /^\/tr\/api\/file\/download\/[a-z0-9]+$/i.test(url.pathname)) {
        attachments.set(url.href, { url: url.href, name: clean($(element).text()) || 'KAP eki' });
      }
    }
    return [...attachments.values()];
  }

  function financialTables($, valuation = false) {
    const $tables = $('.disclosureScrollableArea table.financial-table').filter((_, table) =>
      /tbl_(?:general|holding)_role_/.test($(table).attr('class')) ||
      // KAP uses sector-specific taxonomies (banks, par-banks, insurance, ...).
      // Read their dated statements by taxonomy fields, not by issuer or a role allowlist.
      (valuation && /\btbl_[\w-]+_role_\d+\b/.test($(table).attr('class'))));
    return $tables.map((_, table) => {
      let headings = $(table).find('tr').first().children('.context-header').map((_, item) =>
        clean($(item).text()).split(/Current Period|Previous Period/)[0].replace(/(Dönem(?: 3 Aylık)?)(?=\d)/, '$1 '),
      ).get();
      const dimensions = new Map();
      $(table).find('.taxonomy-dimensional-header-cell').each((_, cell) => {
        const index = $(cell).attr('class')?.match(/\bcol-index-(\d+)\b/)?.[1];
        const label = clean($(cell).find('.content-tr').first().text());
        if (index && label) dimensions.set(Number(index), label);
      });
      const dimensionColumns = [...dimensions.keys()].sort((a, b) => a - b);
      if (dimensionColumns.length) headings = dimensionColumns.map(index => dimensions.get(index));
      // Bank balance sheets publish TP, YP and Toplam for each period.
      // Map Toplam through the date header's colspan before reading the values.
      const columns = $(table).find('tr').eq(1).children('.context-header').toArray();
      const valueIndexes = [];
      if (valuation && columns.length && !dimensionColumns.length) {
        let offset = 0;
        for (const heading of $(table).find('tr').first().children('.context-header').toArray()) {
          const width = Number($(heading).attr('colspan') || 1);
          const totals = columns.slice(offset, offset + width)
            .flatMap((column, index) => /^Toplam(?:Total)?$/i.test(clean($(column).text())) ? [offset + index] : []);
          if (totals.length !== 1) return null;
          valueIndexes.push(totals[0]);
          offset += width;
        }
        if (offset !== columns.length) return null;
      }
      let title = '';
      let context = '';
      const rows = [];
      for (const row of $(table).find('tr').toArray()) {
        const cells = $(row).children();
        const rowContext = clean(cells.filter('.taxonomy-context-cell').find('.content-tr').first().text()).replace(/(Dönem)(?=\d)/, '$1 ');
        if (rowContext) context = rowContext;
        if (!cells.filter('.taxonomy-field-title').length) continue;
        const code = clean(cells.filter('.taxonomy-field-name-cell').text());
        const labelRow = cells.filter('.taxonomy-field-title').find('tr').first().children('td');
        const label = clean(labelRow.filter((_, cell) => clean($(cell).text())).first().text());
        if (!label) continue;
        const valueCells = cells.filter('.taxonomy-context-value');
        let values = dimensionColumns.length
          ? dimensionColumns.map(index => clean(valueCells.filter('.col-order-class-' + index).text()))
          : valueCells.map((_, cell) => clean($(cell).text())).get();
        if (valueIndexes.length) values = valueIndexes.map(index => values[index] ?? '');
        if (!title) title = label;
        if (values.some(Boolean) || (valuation && valueCells.length)) {
          rows.push({ code, label, values, context: dimensionColumns.length ? context : '' });
        }
      }
      return { title, headings, rows };
    }).get().filter(table => table.title && table.headings.length && table.rows.length);
  }

  async function detail(id, valuation = false) {
    return memo(`detail:${id}:${valuation}`, 12 * hour, async () => {
      const response = await upstream(kap + '/tr/Bildirim/' + id, 'KAP');
      const $ = load(await response.text());
      const body = $('.disclosureScrollableArea').first();
      const statements = financialTables($, valuation);
      if (valuation) {
        const header = label => clean(body.find('.financial-header-title').filter((_, item) => clean($(item).text()) === label).first().next().text());
        return {
          statements, unit: header('Sunum Para Birimi'), scope: header('Finansal Tablo Niteliği'),
          bank: body.find('table.financial-table').toArray().some(table =>
            /\btbl_(?:banks|par-banks)_role_/.test($(table).attr('class'))),
          financialInstitution: body.find('table.financial-table').toArray().some(table =>
            /\btbl_(?:banks|par-banks|insurance)_role_/.test($(table).attr('class'))),
        };
      }
      const facts = [];
      for (const table of body.find('table.financial-table').not('[class*="tbl_general_role_"]').not('[class*="tbl_holding_role_"]').toArray()) {
        $(table).find('tr').each((_, row) => {
          const cells = $(row).children('td');
          const label = clean(cells.filter('.taxonomy-field-title').find('tr').first().children('td').filter((_, cell) => clean($(cell).text())).first().text());
          const values = cells.filter('.taxonomy-context-value').map((_, cell) => clean($(cell).text())).get().filter(Boolean);
          const value = [...new Set(values)].join(' · ');
          if (label && value && !facts.some(fact => fact.label === label && fact.value === value)) facts.push({ label, value });
        });
      }
      return { facts, statements, attachments: kapAttachments($) };
    });
  }

  const today = () => dateFormat.format(new Date(now()));
  const { dailyChart: bulletinChart, recentMarketSymbols, getDay, latestDay } = bulletinPrices({ transport, memo, today, archive });
  const fastHistory = fastDailyPrices({ transport, memo, latestDay, today });
  const quickHistory = fastDailyPrices({ transport,
    memo: (key, ttl, load) => memo('quick:' + key, ttl, load), latestDay, today, verify: false });
  const dailyBars = cedarDailyPrices({ upstream, memo, getKey });
  const hybridHistory = hybridDailyPrices({ archive: archive ?? { read: async () => null }, getDay, provider: quickHistory, today, dailyBars });
  async function dailyChart(symbol, from, through, options = {}) {
    if (dailyHistory === 'bulletin') return bulletinChart(symbol, from, through);
    if (archive || options.candles) {
      try { return await hybridHistory(symbol, from, through, { ...options,
        enableCedar: !!getKey()?.trim() && ['1A', '3A', '1Y', '5Y'].includes(options.range) }); }
      catch { return bulletinChart(symbol, from, through); }
    }
    try { return await fastHistory.dailyChart(symbol, from, through); }
    catch { return bulletinChart(symbol, from, through); }
  }

  async function latestValuationPrice({ symbol, stockCodes }) {
    const end = today();
    const chart = await bulletinChart(symbol, dateShift(end, -14), end);
    const last = chart.bars.at(-1);
    if (!last) return null;
    const listing = stockCodes.length > 1 ? await getDay(last.time) : null;
    const otherShareClass = stockCodes.some(code => code !== symbol && listing?.has(code));
    return { date: last.time, close: last.close, sourceId: chart.sourceId, source: chart.source, otherShareClass };
  }

  // İş Yatırım publishes a session's row later than the BIST bulletin. Query the last 10 calendar
  // days and return the newest row on or before `date`; `date` of the result is the real row date.
  async function checkMarketCapital(symbol, date) {
    const format = value => value.split('-').reverse().join('-');
    const query = new URLSearchParams({ hisse: symbol, startdate: format(dateShift(date, -10)), enddate: format(date) });
    const request = async () => {
      const response = await upstream(marketCapitalUrl + '?' + query, 'İş Yatırım', {
        headers: { 'User-Agent': 'Mozilla/5.0 (Launchpad BIST)', Accept: 'application/json' }, timeout: 12_000,
      });
      return response.json();
    };
    // One retry: a transient failure here would otherwise hide every multiple for the cache lifetime.
    const json = await request().catch(() => request());
    if (json?.ok !== true || !Array.isArray(json.value)) return null;
    const rows = json.value.flatMap(row => {
      const parts = /^(\d{2})-(\d{2})-(\d{4})$/.exec(row?.HGDG_TARIH);
      const rowDate = parts && `${parts[3]}-${parts[2]}-${parts[1]}`;
      return row?.HGDG_HS_KODU === symbol && rowDate && rowDate <= date ? [{ row, rowDate }] : [];
    }).sort((a, b) => b.rowDate.localeCompare(a.rowDate));
    if (!rows.length) return null;
    const { row, rowDate } = rows[0];
    // Two rows for the newest date are ambiguous.
    if (rows[1]?.rowDate === rowDate) return null;
    const factor = row.HGDG_KAPANIS / row.HG_KAPANIS;
    return {
      date: rowDate, requestedDate: date, shares: row.SERMAYE, marketCap: row.PD, close: row.HG_KAPANIS,
      factor: Number.isFinite(factor) ? factor : null, source: 'İş Yatırım',
    };
  }

  // BIST 100 from the index fields of a HisseTekil stock record (THYAO first, GARAN as fallback).
  // Throws when no source yields two trading days, so failures are not cached.
  function bistIndex() {
    return memo('index:XU100', 30 * 60_000, async () => {
      const end = today();
      const format = date => date.split('-').reverse().join('-');
      for (const hisse of ['THYAO', 'GARAN']) {
        const query = new URLSearchParams({ hisse, startdate: format(dateShift(end, -7)), enddate: format(end) });
        try {
          const json = await (await upstream(marketCapitalUrl + '?' + query, 'İş Yatırım', {
            headers: { 'User-Agent': 'Mozilla/5.0 (Launchpad BIST)', Accept: 'application/json' }, timeout: 12_000,
          })).json();
          if (json?.ok !== true || !Array.isArray(json.value)) continue;
          const quote = indexQuote(parseIndexPoints(json.value), new Date().toISOString());
          if (quote) return quote;
        } catch {
          // Try the next stock record.
        }
      }
      throw new HttpError(502, 'BIST 100 verisi alınamadı.');
    });
  }

  async function valuationCandidates(report) {
    if (!report) return [];
    return Promise.all([report, ...(report.alternatives ?? [])].map(async item =>
      readReportFinancials(item, await detail(item.id, true))));
  }

  function pickValuationReport(candidates, scope) {
    if (!candidates.length) return null;
    if (scope) return candidates.find(candidate => candidate.source.scope === scope) ?? null;
    return candidates.find(candidate => candidate.source.scope === 'consolidated') ?? candidates[0];
  }

  async function stockMultiples(company) {
    const market = latestValuationPrice(company).catch(() => null).then(async price => ({
      price, marketCheck: price ? await memo(`capital:${company.symbol}:${price.date}`, 5 * 60_000,
        () => checkMarketCapital(company.symbol, price.date)).catch(() => null) : null,
    }));
    const basis = memo(`multiples-basis:${company.symbol}`, hour, async () => {
      const { items, partial } = await reportList(company, true);
      const report = items[0];
      const annualReport = report && report.quarter < 4 ?
        items.find(item => item.year === report.year - 1 && item.quarter === 4) : null;
      // The annual report's scope is only known once the latest one is read, but both candidate
      // lists are independent downloads, so they run together.
      const [latestCandidates, annualCandidates] = await Promise.all([valuationCandidates(report), valuationCandidates(annualReport)]);
      const latest = pickValuationReport(latestCandidates);
      const annual = latest?.source.scope ? pickValuationReport(annualCandidates, latest.source.scope) : null;
      return { latest, annual, partial };
    });
    return {
      symbol: company.symbol,
      ...calculateMultiples({ ...await market, ...await basis, financial: isFinancialCompany(company) }),
    };
  }

  const getFactors = adjustmentFactors({ transport, memo, directory: factorCacheDirectory });

  async function adjustedChart(chart, end) {
    if (chart.intraday) {
      // A five-minute close cannot verify a daily bulletin adjustment.
      const date = chart.bars.length ? dateFormat.format(new Date(chart.bars[0].timestamp)) : null;
      return {
        ...chart, adjustmentUnavailable: true, adjustedDays: 0, unadjustedDays: date ? 1 : 0,
        dateStatus: date ? { [date]: 'adjustment-unavailable' } : {},
      };
    }

    const snapshot = quickHistory.factorsFor(chart) ?? fastHistory.factorsFor(chart);
    let factors = snapshot ?? new Map();
    let adjustmentUnavailable = false;
    if (chart.bars.length && !snapshot) {
      // Monthly pages share a five-year snapshot, including when browsing a historical range.
      const current = today();
      const through = chart.from >= historyStart(current, '5Y') ? current : end;
      try {
        factors = await getFactors(chart.symbol, historyStart(through, '5Y'), through);
      } catch {
        adjustmentUnavailable = true;
      }
    }
    const result = applyFactors(chart.bars, factors);
    return {
      ...chart, ...result, dateStatus: { ...chart.dateStatus, ...result.dateStatus },
      ...(adjustmentUnavailable ? { adjustmentUnavailable: true } : {
        priceBasis: 'adjusted', sourceId: chart.sourceId + '+isyatirim-adjustment', adjustmentSource: 'İş Yatırım',
      }),
    };
  }

  async function intradayChart(symbol) {
    const key = getKey()?.trim();
    if (!key) {
      const latestDaily = await bulletinChart(symbol, dateShift(today(), -14), today());
      const last = latestDaily.bars.at(-1);
      return {
        ...latestDaily, status: 'close-only', closeOnly: true,
        bars: last ? [last] : [], intraday: false, interval: '1d',
      };
    }
    return memo(`price:${symbol}:intraday`, intradayRefreshMs - 1000, async () => {
      let bars = await rawFiveMinuteBars(symbol, key);
      if (bars.length) {
        const latestSession = dateFormat.format(new Date(bars.at(-1).timestamp));
        bars = bars.filter(row => dateFormat.format(new Date(row.timestamp)) === latestSession);
      }
      return {
        status: 'available', schema: chartSchema, symbol, market: 'BIST', priceBasis: 'raw',
        interval: '5m', timeZone, sourceId: 'datacedar-raw-bars',
        bars, intraday: true, refreshedAt: new Date().toISOString(), source: 'DataCedar',
      };
    });
  }

  // Raw 5-minute bars of the last ~7 days (one upstream request shared by the 1G and 1H charts).
  function rawFiveMinuteBars(symbol, key) {
    return memo(`price:${symbol}:5m`, intradayRefreshMs - 1000, async () => {
      const params = new URLSearchParams({ timeframe: '5Min', adjustment: 'raw', start: dateShift(today(), -6), order: 'asc', limit: '1000' });
      const response = await upstream(`${prices}/stocks/${encodeURIComponent('bist:' + symbol)}/bars?${params}`, 'DataCedar', {
        headers: { 'X-API-Key': key },
      });
      const data = await response.json();
      if (!Array.isArray(data.data)) throw new HttpError(502, 'Fiyat serisi okunamadı.');
      const bars = data.data.map(row => {
        const timestamp = Number(row.ts_ms);
        const time = timestamp > 0 && Number.isFinite(timestamp) ?
          Math.floor(timestamp / 1000) : null;
        return { time, timestamp, open: row.open, high: row.high, low: row.low, close: row.close, volume: row.volume == null ? null : Number(row.volume) };
      }).filter(row => row.time && [row.open, row.high, row.low, row.close].every(Number.isFinite));
      bars.sort((a, b) => a.timestamp - b.timestamp);
      return [...new Map(bars.map(row => [row.time, row])).values()];
    });
  }

  async function sessionBefore(symbol, date, end) {
    let to = dateShift(date, -1);
    for (let attempt = 0; attempt < 4; attempt++) {
      let page;
      try {
        page = await dailyChart(symbol, dateShift(to, -10), to);
      } catch {
        return null;
      }
      if (page.bars.some(bar => bar.time <= to && bar.close > 0)) {
        const adjusted = await adjustedChart(page, end).catch(() => page);
        return adjusted.bars.filter(bar => bar.time <= to && bar.close > 0).at(-1) ?? null;
      }
      to = dateShift(page.from, -1);
    }
    return null;
  }

  // 1H chart: the last five sessions as raw 30-minute bars. Without a DataCedar key the client keeps its daily chart.
  async function weekChart(symbol, end) {
    const key = getKey()?.trim();
    if (!key) return { status: 'daily-only', intraday: false };
    return memo(`price:${symbol}:week`, intradayRefreshMs - 1000, async () => {
      const five = await rawFiveMinuteBars(symbol, key);
      const sessions = [...new Set(five.map(row => dateFormat.format(new Date(row.timestamp))))].slice(-5);
      const bars = aggregateBars(five.filter(row => sessions.includes(dateFormat.format(new Date(row.timestamp)))), 30);
      // 1H change reference: close of the last trading day BEFORE the first charted session (adjusted when factors exist).
      // Daily pages stop at month starts, so walk back page by page; no reference means no percentage (the client hides it).
      const first = bars.length ? await sessionBefore(symbol, dateFormat.format(new Date(bars[0].timestamp)), end) : null;
      if (!first || !bars.length) return { status: 'daily-only', intraday: false };
      return {
        status: 'available', schema: chartSchema, symbol, market: 'BIST', priceBasis: 'raw',
        interval: '30m', timeZone, sourceId: 'datacedar-raw-bars', bars, intraday: true, week: true,
        referenceClose: { time: first.time, close: first.close },
        refreshedAt: new Date().toISOString(), source: 'DataCedar',
      };
    });
  }

  // Raw close of the trading day before the quoted session, for the daily change next to the headline price.
  async function previousClose(symbol, chart) {
    try {
      const last = chart.bars.at(-1);
      if (!last) return null;
      const session = chart.intraday ? dateFormat.format(new Date(last.timestamp)) : last.time;
      const daily = await dailyChart(symbol, dateShift(today(), -14), today());
      const bar = daily.bars.filter(item => item.time < session && item.close > 0).at(-1);
      return bar ? { time: bar.time, close: bar.raw?.close ?? bar.close } : null;
    } catch {
      return null;
    }
  }

  const newsCache = new Map();
  function newsFeed(company) {
    const now = Date.now();
    const previous = newsCache.get(company.symbol);
    if (previous?.expires > now) return previous.value;
    const value = (async () => {
      try {
        const readFeed = async scope => {
          const response = await upstream(newsRssUrl(company, scope), 'Google News', {
            headers: { 'User-Agent': newsUserAgent },
          });
          return parseNewsRss(await response.text());
        };
        const entries = await checkNewsArticles(await readFeed(false), company, transport, memo);
        const scopes = filterNews(entries, company).items.length < newsLimit ? [true] : missingPublisherScopes(entries, company);
        for (const scope of scopes) {
          const supplemental = await readFeed(scope).catch(() => []);
          const seen = new Set(entries.map(entry => entry.url));
          const extra = supplemental.filter(entry => !seen.has(entry.url));
          entries.push(...await checkNewsArticles(extra, company, transport, memo, scope === true ? 12 : 0));
        }
        return { entries, sourceUnavailable: false, fetchedAt: new Date().toISOString() };
      } catch {
        const last = await previous?.value;
        return { entries: last?.entries ?? [], sourceUnavailable: true, fetchedAt: last?.fetchedAt ?? null };
      }
    })();
    // Keep successful feeds through outages and coalesce retries for each ticker.
    newsCache.set(company.symbol, { value, expires: now + 30 * 60_000 });
    return value;
  }

  async function news(company) {
    const { entries, sourceUnavailable, fetchedAt } = await newsFeed(company);
    const { items, filtered } = filterNews(entries, company);
    return { items, sourceUnavailable, fetchedAt, filtered };
  }

  async function api(url) {
    if (url.pathname === '/api/companies') {
      const [members, marketSymbols] = await Promise.all([companies(), recentMarketSymbols()]);
      const verified = marketSymbols.size > 0;
      const items = members.filter(({ symbol }) => symbol !== 'KTEST' && (!verified || marketSymbols.has(symbol)))
        .map(({ symbol, name }) => ({ symbol, name }));
      return { items, verified };
    }
    if (url.pathname === '/api/settings') {
      return { intradayKey: Boolean(getKey()?.trim()) };
    }
    if (url.pathname === '/api/index/XU100') {
      try {
        return await bistIndex();
      } catch {
        return { symbol: 'XU100', unavailable: true };
      }
    }
    const detailId = url.pathname.match(/^\/api\/disclosures\/(\d{1,12})$/)?.[1];
    if (detailId) return detail(detailId);

    const match = url.pathname.match(/^\/api\/stocks\/([A-Z0-9]{2,12})\/(disclosures|reports|chart|news|financial-summary|multiples)$/);
    if (!match) throw new HttpError(404, 'Bu sayfa bulunamadı.');
    const [, symbol, resource] = match;
    if (resource === 'chart') {
      const basis = url.searchParams.get('basis') ?? 'raw';
      if (basis !== 'raw' && basis !== 'adjusted') throw new HttpError(400, 'Geçersiz fiyat bazı.');
      const range = url.searchParams.get('range') || '1H';
      const end = url.searchParams.get('end') ?? today();
      if (!goodDate(end) || end > today()) throw new HttpError(400, 'Geçersiz grafik bitiş tarihi.');
      const from = historyStart(end, range);
      if (!from && range !== '1G') throw new HttpError(400, 'Geçersiz grafik aralığı.');
      const before = url.searchParams.get('before');
      if (before && (!goodDate(before) || !from || before < from || before > end)) {
        throw new HttpError(400, 'Geçersiz fiyat geçmişi aralığı.');
      }
      try {
        if (range === '1H' && url.searchParams.has('intraday')) return await weekChart(symbol, end);
        const candles = url.searchParams.has('candles');
        if (candles && !(['1A', '3A'].includes(range) || (['1Y', '5Y'].includes(range) && getKey()?.trim()))) throw new HttpError(400, 'Bu aralık için mum indirme kullanılamıyor.');
        let chart = from ? await (before ? bulletinChart : url.searchParams.has('technical') ? quickHistory.dailyChart : dailyChart)(symbol, from, before || end, { candles, range }) : await intradayChart(symbol);
        if (!from && url.searchParams.has('quote')) chart = { ...chart, previousClose: await previousClose(symbol, chart) };
        return basis === 'adjusted' ? await adjustedChart(chart, from ? end : today()) : chart;
      } catch (error) {
        if (error instanceof HttpError) throw error;
        throw new HttpError(502, 'Borsa İstanbul bültenleri şu anda alınamıyor.');
      }
    }
    const company = (await companies()).find(item => item.symbol === symbol);
    if (!company) throw new HttpError(404, 'Hisse bulunamadı.');
    if (resource === 'reports') return reportList(company);
    if (resource === 'multiples') return stockMultiples(company);
    if (resource === 'news') return news(company);
    if (resource === 'financial-summary') {
      const period = url.searchParams.get('period') ?? '';
      if (!/^\d{4}\/(03|06|09|12)$/.test(period)) throw new HttpError(400, 'Geçersiz rapor dönemi.');
      return { statements: await periodSummary(company, period) };
    }

    const currentDate = today();
    const from = url.searchParams.get('from') || dateShift(currentDate, -30);
    const to = url.searchParams.get('to') || currentDate;
    if (!goodDate(from) || !goodDate(to) || from > to || to > currentDate || from < archiveStart) {
      throw new HttpError(400, 'Geçerli bir KAP tarih aralığı seç.');
    }
    const pageStart = [from, dateShift(to, -349)].sort().at(-1);
    const items = await disclosures(company.id, pageStart, to);
    return { items, nextTo: pageStart > from ? dateShift(pageStart, -1) : null, from: pageStart, to };
  }
  return api;
}
