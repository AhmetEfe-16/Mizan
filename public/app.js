import {
  adjustmentEvents, aggregateCandles, candleAvailability, candlePeriodStart, chartTimeKey, clampLabelLeft, periodChange, periodChangeText, scrubLabelText, dailyQuote, headlineQuote, historyStart, intradayDelay, intradayRefreshMs,
  isUnadjustedDay, isVerifiedDailyPage, loadRangePages, pageEnds, quoteChange, rangeChange, readHistoryPage,
} from './chart-range.js';
import { computeTechnical } from './technical.js';
import {
  isWatched, pushRecent, rangePosition, readList, recentKey, shortName, sparklinePoints, toggleWatch, watchKey, writeList,
} from './watchlist.js';

const $ = id => document.getElementById(id);
const state = { companies: [], stock: null, range: '1H', mode: 'line', basis: 'adjusted', bars: [], dailyBars: [], kapView: 'recent', rows: [], nextTo: null, reports: [], watch: [], recent: [], watchData: new Map(), multiples: null, news: null, tab: 'summary' };
const tabs = ['summary', 'fundamentals', 'technical', 'news', 'kap'];
const timeZone = 'Europe/Istanbul';
const dateKey = new Intl.DateTimeFormat('sv-SE', { timeZone });
const dateAndTime = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'short', timeStyle: 'short', timeZone });
const dateAndSeconds = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'short', timeStyle: 'medium', timeZone });
const dayMonth = new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: '2-digit', timeZone });
const clock = new Intl.DateTimeFormat('tr-TR', { hour: '2-digit', minute: '2-digit', timeZone });
const reportDate = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'short', timeZone: 'UTC' });
const number = new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 2, minimumFractionDigits: 2 });
const chartCurrency = new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY', maximumFractionDigits: 6 });
const dailyCurrency = new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY' });
const chartNumber = new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 6 });
const samples = [
  { symbol: 'AKSEN', name: 'Aksa Enerji Üretim A.Ş.' },
  { symbol: 'THYAO', name: 'Türk Hava Yolları A.O.' },
  { symbol: 'ASELS', name: 'Aselsan Elektronik Sanayi ve Ticaret A.Ş.' },
  { symbol: 'GARAN', name: 'Türkiye Garanti Bankası A.Ş.' },
];
const maxBarSpacing = 20;
const periods = ['1G', '1H', '1A', '3A', '1Y', '5Y'];
const latestFilter = 'recent';
const archiveStart = '2009-06-01';
let chart, priceSeries, volumeSeries, seriesMarkers, financialDetail, dialogVersion = 0;
let chartBars = new Map(), candleTimes = new Map(), scrubBar = null, touchScrubNode = null;
let chartRequest = 0, kapRequest = 0, financialRequest = 0, newsRequest = 0;
let chartRefreshTimer, quoteTimer, quoteRequest = 0;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(text, handler, className) {
  const node = element('button', text, className);
  node.type = 'button';
  node.addEventListener('click', handler);
  return node;
}

async function request(path) {
  if (window.launchpadNative) return window.launchpadNative.api(path);
  const response = await fetch(path);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Veri alınamadı.');
  return data;
}

function messages(target, text, retry) {
  $(target).replaceChildren(document.createTextNode(text || ''));
  if (retry) $(target).append(' ', button('Tekrar dene', retry, 'text-button'));
}

const normalize = value => value.toLocaleLowerCase('tr-TR').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ı/g, 'i').trim();

function search() {
  const query = normalize($('search').value);
  const source = state.companies.length ? state.companies : samples;
  if (!query) return [];
  return source.map(item => {
    const code = normalize(item.symbol);
    return { item, rank: code === query ? 0 : code.startsWith(query) ? 1 : normalize(item.name).includes(query) ? 2 : 3 };
  }).filter(result => result.rank < 3).sort((a, b) => a.rank - b.rank).slice(0, 15).map(result => result.item);
}

function renderSearch() {
  const results = search();
  $('search-results').replaceChildren(...results.map(item => {
    const row = button('', () => openStock(item), 'list-button');
    row.append(element('strong', item.symbol), element('span', item.name, 'muted'));
    return row;
  }));
  $('search-status').textContent = $('search').value.trim() && !results.length
    ? state.companies.length ? 'Eşleşen hisse bulunamadı.' : 'Tam hisse listesi henüz alınamadı.'
    : state.catalogMessage || '';
}

async function loadCompanies() {
  state.catalogMessage = 'BIST şirket listesi yükleniyor…';
  renderSearch();
  try {
    const catalogue = await request('/api/companies');
    state.companies = catalogue.items;
    state.catalogMessage = catalogue.verified ? '' : 'BIST bülteni alınamadığı için KAP listesindeki kodlar pay sıralarıyla karşılaştırılamadı.';
    renderSearch();
  } catch {
    state.catalogMessage = 'Tam hisse listesi alınamadı. Örnek hisseleri aratabilirsin.';
    renderSearch();
    $('search-status').append(' ', button('Listeyi yenile', loadCompanies, 'text-button'));
  }
}

function goHome() {
  if (history.state?.stock) history.back();
  else showHome();
}

function showHome() {
  cancelTechnicalIdle();
  technicalRequest++;
  window.clearTimeout(chartRefreshTimer);
  window.clearTimeout(quoteTimer);
  quoteRequest++;
  state.stock = null;
  if ($('detail-dialog').open) $('detail-dialog').close();
  watchRun++;
  $('stock-page').hidden = true;
  $('home').hidden = false;
  window.scrollTo(0, 0);
  renderHome();
}

function openStock(item, fromHistory = false) {
  cancelTechnicalIdle();
  technicalRequest++;
  if (!fromHistory) history.pushState({ stock: item }, '');
  state.stock = item;
  state.range = '1H';
  state.mode = 'line';
  state.dailyBars = [];
  state.dailyMeta = null;
  state.technical = null;
  state.technicalLoading = false;
  state.techResult = null;
  state.multiples = null;
  state.news = null;
  state.quote = null;
  watchRun++;
  state.recent = pushRecent(state.recent, item);
  writeList(storage(), recentKey, state.recent);
  setTab('summary');
  renderWatchToggle();
  renderSummary();
  quoteRequest++;
  window.clearTimeout(quoteTimer);
  clearChart();
  state.kapView = latestFilter;
  $('stock-code').textContent = item.symbol;
  $('stock-name').textContent = item.name;
  $('home').hidden = true;
  $('stock-page').hidden = false;
  $('custom-range').hidden = true;
  $('date-from').value = '';
  $('date-to').value = dateKey.format(new Date());
  window.scrollTo(0, 0);
  renderFilters();
  loadChart();
  loadKap();
  loadReports();
  loadNews();
}

function renderFilters() {
  $('chart-ranges').replaceChildren(...periods.map(range => {
    const node = button(range, () => { state.range = range; renderFilters(); loadChart(); });
    node.setAttribute('aria-pressed', String(state.range === range));
    return node;
  }));
  $('chart-basis').hidden = state.range === '1G' || !!state.weekIntraday;
  for (const basis of ['adjusted', 'raw']) {
    $(`chart-basis-${basis}`).setAttribute('aria-pressed', String(state.basis === basis));
  }
  const useCandles = state.mode === 'line';
  $('chart-type').setAttribute('aria-label', useCandles ? 'Mum grafiğine geç' : 'Çizgi grafiğine geç');
  $('chart-type').title = $('chart-type').getAttribute('aria-label');
  $('chart-type').innerHTML = useCandles
    ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path stroke="currentColor" stroke-width="1.5" d="M8 3v18m8-17v16"/><path fill="currentColor" d="M5.5 7h5v9h-5zm8 2h5v6h-5z"/></svg>'
    : '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" d="m3 17 6-7 4 4 8-8"/></svg>';
  const filters = { recent: 'Son 3', month: '1 Ay', half: '6 Ay', year: '1 Yıl', five: '5 Yıl', all: 'Tümü', custom: 'Özel' };
  $('kap-ranges').replaceChildren(...Object.entries(filters).map(([id, label]) => {
    const node = button(label, () => {
      state.kapView = id;
      $('custom-range').hidden = id !== 'custom';
      renderFilters();
      if (id !== 'custom') loadKap();
      else {
        kapRequest++;
        $('kap-list').replaceChildren();
        $('kap-more').hidden = true;
        messages('kap-status', 'Bir başlangıç ve bitiş tarihi seç.');
      }
    });
    node.setAttribute('aria-pressed', String(state.kapView === id));
    return node;
  }));
}

function ensureChart() {
  if (chart || !window.LightweightCharts) return;
  const { createChart, HistogramSeries } = window.LightweightCharts;
  chart = createChart($('chart'), {
    autoSize: true,
    layout: {
      background: { color: '#16223A' }, textColor: '#9AA3B2', attributionLogo: true,
      panes: { enableResize: false, separatorColor: '#23314A', separatorHoverColor: '#23314A' },
    },
    grid: { vertLines: { color: '#23314A' }, horzLines: { color: '#23314A' } },
    crosshair: { horzLine: { visible: false, labelVisible: false }, vertLine: { labelVisible: false } },
    rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.1, bottom: 0.08 } },
    timeScale: {
      borderVisible: false, fixLeftEdge: true, rightOffsetPixels: 14, minBarSpacing: 0.05, maxBarSpacing: maxBarSpacing,
      lockVisibleTimeRangeOnResize: true,
      // Intraday ticks: clock inside a day, date on the day boundary (1H spans several sessions).
      tickMarkFormatter: (time, type) => typeof time !== 'number' ? null
        : type >= 3 ? clock.format(new Date(time * 1000)) : dayMonth.format(new Date(time * 1000)),
    },
    localization: {
      locale: 'tr-TR', priceFormatter: value => chartNumber.format(value),
      tickmarksPriceFormatter: values => values.map(value => value > 0 ? chartNumber.format(value) : ''),
      timeFormatter: time => {
        if (typeof time === 'number') return dateAndTime.format(new Date(time * 1000));
        const date = new Date(chartTimeKey(time));
        return Number.isFinite(date.valueOf()) ? reportDate.format(date) : '';
      },
    },
    handleScroll: { vertTouchDrag: false, horzTouchDrag: false },
  });
  volumeSeries = chart.addSeries(HistogramSeries, {
    priceScaleId: 'volume', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false,
  }, 1);
  const [pricePane, volumePane] = chart.panes();
  pricePane.setPreserveEmptyPane(true);
  pricePane.setStretchFactor(0.77);
  volumePane.setStretchFactor(0.23);
  // Keep the default right axis on both panes and leave room for the attribution below volume.
  volumeSeries.priceScale().applyOptions({ scaleMargins: { top: 0.05, bottom: 0.56 } });
  chart.subscribeCrosshairMove(({ time, point }) => {
    if ($('chart').hidden || $('chart').getAttribute('aria-busy') === 'true') return;
    scrubTo(point ? chartBars.get(chartTimeKey(time)) : null, point?.x);
  });
  setupTouchScrub();
}

// Reading a price by hovering or dragging: the headline follows the point and snaps back on release.
function scrubTo(bar, x) {
  if (bar === scrubBar && !bar) return;
  scrubBar = bar || null;
  if (bar) showChartPoint(bar);
  else if (state.bars.length) showChartPoint(state.bars.at(-1));
  showChartTip(x, bar);
  updatePrice();
}

// Touch: Lightweight Charts only shows its crosshair on long press and pans on horizontal drag, so touch is handled here.
// Horizontal drags scrub (touch-action: pan-y in CSS lets vertical drags scroll the page and cancel the scrub).
function setupTouchScrub() {
  const node = $('chart');
  if (touchScrubNode === node) return;
  touchScrubNode = node;
  const at = event => {
    if (!chart || !priceSeries || !chartBars.size) return;
    const bars = [...chartBars.values()];
    const rect = node.getBoundingClientRect();
    const x = Math.max(0, Math.min(event.clientX - rect.left, chart.timeScale().width()));
    const logical = chart.timeScale().coordinateToLogical(x);
    if (logical === null) return;
    const bar = bars[Math.max(0, Math.min(bars.length - 1, Math.round(logical)))];
    chart.setCrosshairPosition(bar.close, bar.time, priceSeries);
    scrubTo(bar, chart.timeScale().logicalToCoordinate(bars.indexOf(bar)) ?? x);
  };
  const end = event => {
    if (event.pointerType !== 'touch') return;
    chart?.clearCrosshairPosition();
    scrubTo(null);
  };
  node.addEventListener('pointerdown', event => event.pointerType === 'touch' && at(event));
  node.addEventListener('pointermove', event => event.pointerType === 'touch' && event.buttons !== 0 && at(event));
  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) node.addEventListener(type, end);
}

function candlePeriod() {
  if (state.mode !== 'candle' || state.intraday || state.closeOnly || !candleAvailability(state.range, state.bars).visible) return null;
  if (state.range === '1Y') return 'week';
  if (state.range === '5Y') return 'month';
  return null;
}

function barDateLabel(bar) {
  return state.intraday ? dateAndTime.format(new Date(bar.timestamp)) : reportDate.format(new Date(bar.time));
}

function chartPrice(value, adjusted = false) {
  if (!Number.isFinite(value)) return '—';
  return (adjusted && value >= 1 ? dailyCurrency : chartCurrency).format(value);
}

function isAdjustedBar(bar) {
  return state.chartMeta.priceBasis === 'adjusted' && !isUnadjustedDay(state.chartDateStatus?.[bar.time]);
}

function closingPrice(bar) {
  return chartPrice(bar.close, isAdjustedBar(bar) && bar.close !== bar.raw?.close);
}

function showChartPoint(bar) {
  const when = barDateLabel(bar);
  const aggregated = bar.startTime && bar.startTime !== bar.time;
  const date = aggregated
    ? `${reportDate.format(new Date(bar.startTime))} – ${when}`
    : when;
  const adjusted = state.chartMeta.priceBasis === 'adjusted';
  const differs = adjusted && bar.raw && ['open', 'low', 'high', 'close'].some(key => bar[key] !== bar.raw[key]);
  const ohlc = ({ open, low, high, close }, useAdjusted) =>
    [open, low, high, close].map(value => chartPrice(value, useAdjusted));
  const [open, low, high, close] = ohlc(bar, differs);
  const status = state.chartDateStatus?.[bar.time];
  const events = state.adjustmentEvents.filter(event => event.time >= (bar.startTime || bar.time) && event.time <= bar.time);
  const notes = events.map(event => event.split ? `${event.label} — fiyatlar bu güne göre düzeltildi` : event.label);
  let basis = '';
  if (aggregated && adjusted) {
    const unadjusted = state.unadjustedDates.filter(day => day >= bar.startTime && day <= bar.time).length;
    basis = unadjusted ? ' (düzeltilmiş seri)' : ' (düzeltilmiş)';
    if (unadjusted) notes.unshift(`${unadjusted} gün ham kaldı`);
  } else if (isUnadjustedDay(status)) {
    basis = ' (ham)';
    notes.unshift(status === 'adjustment-mismatch' ? 'İş Yatırım ve bülten kapanışları uyuşmadı' : 'Düzeltme katsayısı yok');
  } else if (adjusted) {
    basis = ' (düzeltilmiş)';
  }
  const point = $('chart-point');
  point.textContent = `${date} · Açılış ${open} · Dip ${low} · Zirve ${high} · Kapanış ${close}${basis}` +
    (notes.length ? ` · ${notes.join(' · ')}` : '');
  if (differs) {
    const [rawOpen, rawLow, rawHigh, rawClose] = ohlc(bar.raw);
    if (rawOpen !== open || rawLow !== low || rawHigh !== high || rawClose !== close) {
      const label = aggregated ? 'Dönemde işlem gören' : 'O gün işlem gören';
      point.append(element('span', `${label} ${rawClose} (kapanış) · Aç. ${rawOpen} · Dip ${rawLow} · Zir. ${rawHigh}`, 'chart-point-raw'));
    }
  }
}

// 1G shows the clock; the five-session 1H chart needs the date as well.
function scrubWhen(bar) {
  if (state.range === '1G') return clock.format(new Date(bar.timestamp));
  return barDateLabel(bar);
}

function showChartTip(x, bar) {
  const tip = $('chart-tip');
  if (!bar || !Number.isFinite(x) || x < 0) {
    tip.hidden = true;
    return;
  }
  tip.textContent = scrubWhen(bar);
  tip.hidden = false;
  tip.style.left = `${clampLabelLeft(x, tip.offsetWidth, $('chart').clientWidth)}px`;
}

function drawChart() {
  if (!state.bars.length || $('chart').hidden) return;
  renderPriceMeta();
  ensureChart();
  if (!chart) return;
  const { LineSeries, CandlestickSeries, createSeriesMarkers } = window.LightweightCharts;
  const period = candlePeriod();
  const bars = period ? aggregateCandles(state.bars, period) : state.bars;
  chartBars = new Map(bars.map(bar => [bar.time, bar]));
  candleTimes = period ? new Map(bars.map(bar => [candlePeriodStart(bar.time, period), bar.time])) : new Map();
  chart.clearCrosshairPosition();
  seriesMarkers?.detach();
  seriesMarkers = undefined;
  if (priceSeries) chart.removeSeries(priceSeries);
  const line = state.mode === 'line' || bars.some(bar => !Number.isFinite(bar.open));
  const autoscaleInfoProvider = original => {
    const info = original();
    if (!info?.priceRange) return info;
    return { ...info, priceRange: { ...info.priceRange, minValue: Math.max(0, info.priceRange.minValue) } };
  };
  priceSeries = line
    ? chart.addSeries(LineSeries, { color: '#E2C27A', lineWidth: 2, autoscaleInfoProvider }, 0)
    : chart.addSeries(CandlestickSeries, {
      upColor: '#5DCAA5', downColor: '#F09595', borderVisible: false,
      wickUpColor: '#5DCAA5', wickDownColor: '#F09595', autoscaleInfoProvider,
    }, 0);
  priceSeries.setData(bars.map(bar => line ? { time: bar.time, value: bar.close } : bar));
  const splitEvents = state.adjustmentEvents.filter(event => event.split);
  if (splitEvents.length) {
    seriesMarkers = createSeriesMarkers(priceSeries, splitEvents.map(event => ({
      time: period ? candleTimes.get(candlePeriodStart(event.time, period)) : event.time,
      position: 'aboveBar', shape: event.split ? 'arrowUp' : 'circle', color: '#7FB3FF',
      size: event.split ? 1 : 0.5, text: event.text,
    })));
  }
  volumeSeries.applyOptions({ priceFormat: state.volumeUnit === 'TRY'
    ? { type: 'custom', minMove: 1, formatter: value => `₺${compact.format(value)}` }
    : { type: 'volume' } });
  volumeSeries.setData(bars.filter(bar => Number.isFinite(bar.volume)).map(bar => ({
    time: bar.time, value: bar.volume, color: bar.close >= bar.open ? '#5DCAA555' : '#F0959555',
  })));
  chart.timeScale().applyOptions({ timeVisible: state.intraday, secondsVisible: false });
  chart.timeScale().fitContent();
  // Few bars (daily 1H): cap their width and sit them against the right edge instead of stretching across the chart.
  const crowded = bars.length * maxBarSpacing >= $('chart').clientWidth;
  chart.timeScale().applyOptions({ fixLeftEdge: crowded });
  if (!crowded) chart.timeScale().scrollToPosition(0, false);
  $('chart').setAttribute('aria-label', `${state.stock.symbol} ${state.range} fiyat grafiği · ${chartResolution()}`);
  scrubBar = null;
  $('chart-tip').hidden = true;
  showChartPoint(state.bars.at(-1));
  updatePrice();
}

function updatePrice() {
  const quote = state.quote;
  const scrub = state.bars.length ? scrubBar : null;
  $('price').textContent = scrub ? closingPrice(scrub) : quote ? chartCurrency.format(quote.price) : '—';
  const dateText = quote?.date ? reportDate.format(new Date(quote.date)) : '';
  let label = '';
  if (scrub) {
    label = scrubLabelText(scrubWhen(scrub),
      { intraday: state.intraday, adjusted: isAdjustedBar(scrub) });
  } else if (quote?.kind === 'live') {
    const delay = intradayDelay([{ timestamp: quote.timestamp }]);
    label = `Son fiyat · ${clock.format(new Date(quote.timestamp + 300_000))} · ` +
      (delay?.open ? `yaklaşık ${delay.delayMinutes} dk gecikmeli` : 'seans kapalı');
  } else if (quote) label = `Son kapanış · ${dateText}`;
  $('price-label').textContent = label;
  const headline = periodChange({
    range: state.range, bars: state.bars, quote, point: scrub, reference: state.weekIntraday ? state.referenceClose : null, priceBasis: state.chartMeta?.priceBasis,
    dateStatus: state.chartDateStatus, incomplete: state.chartIncomplete,
  });
  $('change').textContent = periodChangeText(state.range, headline, value => number.format(value));
  $('change').className = headline === null ? '' : headline.value >= 0 ? 'up' : 'down';
  $('change').title = state.range === '1G'
    ? 'Fiyatın önceki işlem günü ham kapanışına göre değişimi'
    : `Fiyatın dönemin ilk işlem günü kapanışına göre değişimi (${{ adjusted: 'düzeltilmiş', session: 'ham seans' }[headline?.basis] ?? 'ham'} seri)`;
}

function setQuote(quote) {
  if (!quote) return;
  state.quote = quote;
  updatePrice();
}

// Headline quote refresh when the chart is on another range: reuses the light 1G request (server memoizes it for 29 s).
async function loadQuote() {
  window.clearTimeout(quoteTimer);
  const { stock } = state;
  const version = ++quoteRequest;
  let live = false;
  try {
    const today = dateKey.format(new Date());
    const data = await request(`/api/stocks/${stock.symbol}/chart?${new URLSearchParams({ range: '1G', end: today, basis: 'raw', quote: '1' })}`);
    if (version !== quoteRequest || state.stock !== stock) return;
    const quote = headlineQuote(data, today);
    live = quote?.kind === 'live';
    setQuote(quote);
  } catch {
    if (version !== quoteRequest || state.stock !== stock) return;
  }
  if (live) scheduleQuoteRefresh();
}

function scheduleQuoteRefresh() {
  window.clearTimeout(quoteTimer);
  quoteTimer = window.setTimeout(() => {
    if (!state.stock || state.range === '1G') return;
    if (document.hidden) scheduleQuoteRefresh();
    else loadQuote();
  }, intradayRefreshMs);
}

function chartResolution() {
  if (state.closeOnly) return 'Gün sonu · Son doğrulanmış kapanış · Seans içi akış yok';
  if (state.weekIntraday) return 'Son 5 seans · 30 dk · Ham gerçekleşmiş fiyatlar';
  if (state.intraday) return 'Gün içi · 5 dk · Ham gerçekleşmiş fiyatlar';
  const period = candlePeriod();
  const resolution = period === 'week' ? 'Haftalık mum' : period === 'month' ? 'Aylık mum' : 'Günlük';
  return `Gün sonu · ${resolution}`;
}

function renderPriceMeta() {
  const latest = state.bars.at(-1);
  const { source, refreshedAt, priceBasis, adjustmentSource } = state.chartMeta;
  if (state.intraday) {
    // Delay and last price time live in the headline label; this line only names the source and resolution.
    const meta = $('price-meta');
    meta.classList.add('intraday-meta');
    meta.textContent = '';
    return;
  }
  $('price-meta').classList.remove('intraday-meta');
  $('price-meta').textContent = `Son veri ${barDateLabel(latest)} · ` +
    `Son başarılı yenileme ${dateAndSeconds.format(new Date(refreshedAt))}`;
}

function setChartLoading(loading) {
  $('chart').setAttribute('aria-busy', String(loading));
  $('chart-type').disabled = loading;
}

function clearChart() {
  state.bars = [];
  state.chartMeta = null;
  state.chartIncomplete = false;
  state.intraday = false;
  state.weekIntraday = false;
  state.referenceClose = null;
  state.closeOnly = false;
  state.chartDateStatus = null;
  $('chart').hidden = true;
  $('chart-tip').hidden = true;
  $('chart-type').hidden = true;
  scrubBar = null;
  $('price-meta').textContent = '';
  $('price-status').classList.remove('adjustment-warning');
  $('price-coverage').textContent = '';
  $('chart-point').textContent = '';
  seriesMarkers?.detach();
  chart?.remove();
  chart = priceSeries = volumeSeries = seriesMarkers = undefined;
  chartBars.clear();
  candleTimes.clear();
  updatePrice();
}

function scheduleIntradayRefresh() {
  chartRefreshTimer = window.setTimeout(() => {
    if (!state.stock || !(state.range === '1G' || (state.range === '1H' && state.weekIntraday))) return;
    if (document.hidden) scheduleIntradayRefresh();
    else loadChart({ refresh: true });
  }, intradayRefreshMs);
}

async function loadChart({ refresh = false, candles = false } = {}) {
  window.clearTimeout(chartRefreshTimer);
  const version = ++chartRequest;
  const { stock, range } = state;
  const basis = range === '1G' ? 'raw' : state.basis;
  const isCurrent = () => version === chartRequest && state.stock === stock;
  let shouldRefresh = range === '1G';
  if (range === '1G') {
    window.clearTimeout(quoteTimer);
    quoteRequest++;
  } else if (!refresh && !candles) loadQuote();
  if (!refresh) {
    setChartLoading(true);
      $('price-status').classList.remove('adjustment-warning');
    messages('price-status', candles ? 'Mum verisi indiriliyor…' : `${range} fiyat verisi yükleniyor…`);
  }
  try {
    const end = dateKey.format(new Date());
    const from = historyStart(end, range);
    // 1H prefers raw 30-minute session bars; without DataCedar (or on error) it keeps the daily chart.
    let week = null;
    if (range === '1H') {
      try {
        const page = await request(`/api/stocks/${stock.symbol}/chart?${new URLSearchParams({ range, end, intraday: '1' })}`);
        if (page?.intraday && page.week && page.bars?.length) week = page;
      } catch { /* fall back to daily bars */ }
      if (!isCurrent()) return;
    }
    const data = week ?? await loadRangePages(pageEnds(from, end), before => {
      const query = new URLSearchParams({ range, end, basis });
      if (candles) query.set('candles', '1');
      if (range === '1G') query.set('quote', '1');
      if (before) query.set('before', before);
      const pageEnd = before || end;
      const validate = page => isVerifiedDailyPage(page, { symbol: stock.symbol, from, to: pageEnd, basis });
      const fetchPage = async () => {
        const page = await request(`/api/stocks/${stock.symbol}/chart?${query}`);
        if (range !== '1G' && !validate(page)) {
          throw new Error('Grafik verisinin hisse kimliği, tarihi veya BIST fiyat yapısı doğrulanamadı.');
        }
        return page;
      };
      return before ? readHistoryPage(window.localStorage, stock.symbol, from, before, fetchPage, validate, { basis, asOf: end }) : fetchPage();
    }, isCurrent, (completed, total) => {
      if (total > 1) messages('price-status', `${range} fiyat verisi yükleniyor… %${Math.floor(completed / total * 100)}`);
    });
    if (!data || !isCurrent()) return;
    if (data.status === 'intraday-unconfigured') {
      shouldRefresh = false;
      clearChart();
      messages('price-status', '1G seans içi veri için DataCedar anahtarı gerekli. Şu anda gün içi fiyat alınamıyor.');
      return;
    }
    shouldRefresh = !!data.intraday;
    const notices = [];
    if (data.adjustmentUnavailable) notices.push('Düzeltme alınamadı, ham fiyat gösteriliyor.');
    if (data.unadjustedDays > 0) notices.push(`${data.unadjustedDays} gün ham kaldı.`);
    if (data.incomplete) notices.push(`${range} aralığında eksik veri var.`);
    if (data.noTradeOn) {
      notices.push(`BIST bültenine göre ${reportDate.format(new Date(data.noTradeOn))} tarihinde işlem gerçekleşmedi.`);
    }
    if (!data.bars.length) {
      clearChart();
        notices.push(data.closeOnly
        ? 'Son 7 günde doğrulanmış BIST kapanışı bulunamadı. Seans içi akış mevcut değil.'
        : 'Kaynak bu zaman aralığı için fiyat verisi döndürmedi.');
      messages('price-status', notices.join(' '));
      return;
    }
    if (range === '1G') setQuote(headlineQuote(data, end));
    else if (!state.quote) setQuote(dailyQuote(data.bars));
    state.bars = data.bars;
    state.volumeUnit = data.volumeUnit ?? 'shares';
    state.chartDateStatus = data.dateStatus;
    state.intraday = !!data.intraday;
    state.weekIntraday = !!data.week;
    state.referenceClose = data.referenceClose ?? null;
    $('chart-basis').hidden = state.range === '1G' || state.weekIntraday;
    state.closeOnly = !!data.closeOnly;
    state.chartIncomplete = !!data.incomplete;
    const { source, refreshedAt, priceBasis = 'raw', adjustmentSource, unadjustedDays = 0 } = data;
    state.chartMeta = { source, refreshedAt, priceBasis, adjustmentSource };
    state.unadjustedDates = Object.keys(data.dateStatus ?? {}).filter(date => isUnadjustedDay(data.dateStatus[date]));
    state.adjustmentEvents = priceBasis === 'adjusted' ? adjustmentEvents(state.bars, data.dateStatus) : [];
    const showChart = !state.closeOnly && !!window.LightweightCharts;
    $('chart').hidden = !showChart;
    $('chart-type').hidden = !showChart || !candleAvailability(range, data.bars).visible;
    const readyCandles = !candleAvailability(range, data.bars).download && candleAvailability(range, data.bars).visible;
    if (!readyCandles) state.mode = 'line';
    else if (candles) state.mode = 'candle';
    renderFilters();
    if (range !== '1G' && !data.intraday && (state.dailyMeta?.priceBasis !== priceBasis || state.bars.length >= state.dailyBars.length)) {
      state.dailyBars = state.bars;
      state.dailyMeta = { priceBasis, unadjustedDays };
    }
    messages('price-status', '');
    $('price-status').classList.toggle('adjustment-warning', !!data.adjustmentUnavailable || unadjustedDays > 0);
    $('price-coverage').textContent = '';
    if (showChart) drawChart();
    else {
      $('chart-point').textContent = '';
      renderPriceMeta();
      updatePrice();
    }
    if (data.candlesPending) {
      messages('price-status', 'Mum verisi indiriliyor…');
      chartRefreshTimer = window.setTimeout(() => {
        if (isCurrent()) loadChart({ refresh: true, candles: true });
      }, 500);
    }
  } catch (error) {
    if (isCurrent()) {
      clearChart();
        messages('price-status', refresh ? `Yenileme başarısız. ${error.message}` : error.message, () => loadChart({ refresh }));
    }
  } finally {
    if (isCurrent()) {
      setChartLoading(false);
      if (shouldRefresh) scheduleIntradayRefresh();
      if (!refresh) scheduleTechnical();
    }
  }
}

function kapDates() {
  const today = dateKey.format(new Date());
  if (state.kapView === 'custom') return { from: $('date-from').value, to: $('date-to').value };
  if (state.kapView === 'all') return { from: archiveStart, to: today };
  const offsets = { recent: 349, month: 30, half: 183, year: 365, five: 1827 };
  const start = new Date(today + 'T00:00:00Z');
  start.setUTCDate(start.getUTCDate() - offsets[state.kapView]);
  return { from: start.toISOString().slice(0, 10), to: today };
}

function readableTime(value) {
  return value ? dateAndTime.format(new Date(value)) : '';
}

async function loadKap(older = false) {
  const version = ++kapRequest;
  const current = state.stock;
  const { from, to } = kapDates();
  const end = older ? state.nextTo : to;
  if (!from || !end || from > end) return messages('kap-status', 'Geçerli bir tarih aralığı seç.');
  if (!older) {
    state.rows = [];
    state.nextTo = null;
    $('kap-list').replaceChildren();
  }
  $('kap-more').hidden = true;
  messages('kap-status', 'KAP bildirimleri yükleniyor…');
  try {
    const data = await request(`/api/stocks/${current.symbol}/disclosures?from=${from}&to=${end}`);
    if (version !== kapRequest || state.stock !== current) return;
    state.rows.push(...data.items);
    state.nextTo = data.nextTo;
    const items = state.kapView === latestFilter ? state.rows.slice(0, 3) : state.rows;
    $('kap-list').replaceChildren(...items.map(item => {
      // The KAP page itself, opened outside the app, is the authoritative copy of the disclosure.
      const node = element('a', '', 'list-button');
      node.href = 'https://www.kap.org.tr/tr/Bildirim/' + item.id;
      node.target = '_blank';
      node.rel = 'noopener noreferrer';
      node.append(element('strong', item.title), element('span', readableTime(item.time), 'muted'));
      return node;
    }));
    const empty = state.nextTo ? 'Bu dilimde bildirim yok. Daha eski tarihleri açabilirsin.' : 'Seçili aralıkta bildirim bulunamadı.';
    messages('kap-status', items.length ? (state.nextTo ? `Yüklenen arşiv ${data.from} tarihine kadar` : '') : empty);
    $('kap-more').hidden = !state.nextTo || state.kapView === latestFilter;
  } catch (error) {
    if (version === kapRequest && state.stock === current) messages('kap-status', error.message, () => loadKap(older));
  }
}

function dialog(title) {
  dialogVersion++;
  $('dialog-title').textContent = title;
  $('dialog-content').replaceChildren();
  if (!$('detail-dialog').open) $('detail-dialog').showModal();
  return $('dialog-content');
}

function appendAttachments(container, items) {
  for (const item of items) {
    if (!item.url.startsWith('https://www.kap.org.tr/tr/api/file/download/')) continue;
    const link = element('a', item.name);
    link.href = item.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    container.append(link);
  }
}

async function loadReports() {
  const version = ++financialRequest;
  const current = state.stock;
  const select = $('financial-period');
  select.disabled = true;
  select.replaceChildren();
  $('financial-summary').replaceChildren();
  $('financial-more').hidden = true;
  messages('financial-status', 'KAP rapor dönemleri yükleniyor…');
  loadMultiples();
  try {
    const result = await request(`/api/stocks/${current.symbol}/reports`);
    if (version !== financialRequest || state.stock !== current) return;
    state.reports = result.items;
    state.reportsPartial = result.partial;
    select.replaceChildren(...result.items.map(item => {
      const option = element('option', `${item.year} · ${item.quarter}. çeyrek`);
      option.value = item.id;
      return option;
    }));
    select.disabled = !result.items.length;
    if (result.items.length) loadFinancial();
    else messages('financial-status', 'KAP’ta finansal rapor dönemi bulunamadı.');
  } catch (error) {
    if (version === financialRequest && state.stock === current) messages('financial-status', error.message, loadReports);
  }
}

function metric(label, value, note) {
  const card = element('div', '', 'summary-item');
  card.append(element('span', label, 'muted'), element('strong', value));
  if (note) card.append(element('span', note, 'muted'));
  return card;
}


let multiplesRequest = 0;

async function loadMultiples() {
  const version = ++multiplesRequest;
  const stock = state.stock;
  const grid = $('multiples-grid');
  const sources = $('multiples-detail');
  grid.replaceChildren();
  sources.replaceChildren();
  $('multiples-summary').textContent = '';
  $('multiples-sources').hidden = true;
  state.multiples = null;
  renderSummary();
  messages('multiples-status', 'Piyasa çarpanları doğrulanıyor…');
  try {
    const result = await request(`/api/stocks/${stock.symbol}/multiples`);
    if (version !== multiplesRequest || state.stock !== stock) return;
    state.multiples = result;
    renderSummary();
    const reasons = new Map();
    const labels = [['F/K', 'pe'], ['PD/DD', 'pb'], ['FD/FAVÖK', 'evEbitda']];
    grid.replaceChildren(...labels.map(([label, key]) => {
      const item = result.multiples[key];
      if (item.reason && item.status !== 'not-applicable') {
        if (!reasons.has(item.reason)) reasons.set(item.reason, []);
        reasons.get(item.reason).push(label);
      }
      const values = {
        available: Number.isFinite(item.value) ? number.format(item.value) + '×' : '—',
        'not-meaningful': 'a.d.',
        'not-applicable': 'Uygulanmaz',
        unavailable: '—',
      };
      return metric(label, values[item.status]);
    }));
    const status = [...reasons].map(([reason, metrics]) => `${metrics.join(', ')} · ${reason}`);
    if (result.multiples.evEbitda.status === 'not-applicable') status.push(result.multiples.evEbitda.reason);
    messages('multiples-status', status.join(' '));

    const priceDate = result.price ? reportDate.format(new Date(result.price.date + 'T00:00:00Z')) : '';
    $('multiples-summary').textContent = [priceDate && `Fiyat ${priceDate}`, result.periods && `Bilanço ${result.periods.balance}`]
      .filter(Boolean).join(' · ');
    if (result.price) {
      sources.append(`${dailyCurrency.format(result.price.close)} · Ham BIST bülten kapanışı · ${priceDate}`, element('br'));
    }
    if (result.marketCap !== null) {
      sources.append(result.shareNote || 'Pay adedi KAP ve İş Yatırım ile doğrulandı.', element('br'));
    }
    if (result.periods) sources.append(`Bilanço · ${result.periods.balance}`, element('br'));
    if (result.basis) sources.append(`Son 12 ay: ${result.periods.trailing}`, element('br'));
    if (result.basis?.method === 'comparative-balance-sheet') {
      sources.append(`TMS 29 · Tutarlar ${result.periods.balance} satın alma gücünde.`, element('br'));
    }
    if (result.debt) sources.append('Finansal yatırımlar net borçtan düşülmez.', element('br'));
    for (const report of [result.reports.latest, result.reports.annual].filter(Boolean)) {
      const link = element('a', `KAP ${report.period} · Yayın ${readableTime(report.publishedAt)}`);
      link.href = 'https://www.kap.org.tr/tr/Bildirim/' + report.id;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      sources.append(link, element('br'));
    }
    if (sources.lastChild?.nodeName === 'BR') sources.lastChild.remove();
    $('multiples-sources').hidden = !sources.childNodes.length;
  } catch (error) {
    if (version === multiplesRequest && state.stock === stock) {
      state.multiples = { failed: true };
      renderSummary();
      messages('multiples-status', error.message, loadMultiples);
    }
  }
}

async function loadFinancial() {
  const version = ++financialRequest;
  const current = state.stock;
  const report = state.reports.find(item => String(item.id) === $('financial-period').value);
  if (!report) return;
  $('financial-summary').replaceChildren();
  $('financial-more').hidden = true;
  messages('financial-status', 'Finansal tablolar yükleniyor…');
  try {
    let detail = await request('/api/disclosures/' + report.id);
    if (!detail.statements.length) {
      const period = report.year + '/' + String(report.quarter * 3).padStart(2, '0');
      const [summary, ...options] = await Promise.allSettled([
        request(`/api/stocks/${current.symbol}/financial-summary?period=${encodeURIComponent(period)}`),
        ...(report.alternatives ?? []).map(item => request('/api/disclosures/' + item.id)),
      ]);
      const alternatives = options.flatMap(option => option.status === 'fulfilled' ? [option.value] : []);
      const structured = alternatives.find(option => option.statements.length);
      const attachments = [...new Map([detail, ...alternatives].flatMap(item => item.attachments)
        .map(item => [item.url, item])).values()];
      const summaryTables = summary.status === 'fulfilled' ? summary.value.statements : [];
      detail = { ...detail, attachments, statements: structured?.statements ?? summaryTables, summaryOnly: !structured && summaryTables.length > 0 };
    }
    if (version !== financialRequest || state.stock !== current) return;
    financialDetail = detail;
    const codes = [
      ['Varlıklar', /_Assets(?:\||$)/, /^toplam varlıklar$/i],
      ['Özkaynaklar', /_Equity(?:\||$)/, /^toplam özkaynaklar$/i],
      ['Hasılat', /_Revenue(?:\||$)/, /^hasılat$/i],
      ['Net kâr / zarar', /_ProfitLoss(?:\||$)/, /^(net )?dönem k[âa]rı \(zararı\)$/i],
    ];
    const rows = detail.statements.flatMap(item => item.rows);
    $('financial-summary').replaceChildren(...codes.flatMap(([label, pattern, fallback]) => {
      const found = rows.find(row => (pattern.test(row.code ?? '') || fallback.test(row.label)) && row.values[0]);
      return found ? [metric(label, found.values[0])] : [];
    }));
    const published = readableTime(report.time);
    const count = state.reports.length === 20 ? 'Son 20 dönem' :
      state.reportsPartial ? `${state.reports.length} dönem yüklendi · Arşiv kısmen alındı` : `KAP’ta ${state.reports.length} yayımlanmış dönem bulundu`;
    const unit = rows.find(row => row.label === 'Sunum Para Birimi')?.values[0];
    const caption = `Yayın ${published} · Raporlanan tutarlar · ${count}` + (unit ? ' · Birim ' + unit : '');
    const form = detail.summaryOnly ? ' · KAP özeti ve rapor PDF’leri' :
      detail.statements.length ? ` · ${detail.statements.length} tablo` : ' · KAP rapor ekleri';
    messages('financial-status', caption + form);
    $('financial-more').hidden = !detail.statements.length && !detail.attachments.length;
  } catch (error) {
    if (version === financialRequest && state.stock === current) messages('financial-status', error.message, loadFinancial);
  }
}

function openTables() {
  if (!financialDetail) return;
  const container = dialog(`Finansal tablolar · ${$('financial-period').selectedOptions[0].textContent}`);
  container.append(element('p', financialDetail.summaryOnly
    ? 'Seçili dönemin KAP özeti aşağıda. Tam raporlar eklerde yer alıyor.'
    : 'Karşılaştırma değerleri aynı KAP raporundan alınır.', 'muted'));
  for (const statement of financialDetail.statements) {
    container.append(element('h3', statement.title));
    const wrapper = element('div', '', 'statement-table');
    const table = element('table');
    const head = table.createTHead().insertRow();
    const columns = Math.max(statement.headings.length, ...statement.rows.map(row => row.values.length));
    const headings = Array.from({ length: columns }, (_, index) => statement.headings[index] || `Dönem ${index + 1}`);
    head.append(...['Kalem', ...headings].map(label => element('th', label)));
    const body = table.createTBody();
    for (const row of statement.rows) {
      const heading = element('th', [row.label, row.context].filter(Boolean).join(' · '));
      heading.scope = 'row';
      body.insertRow().append(heading, ...headings.map((_, index) => element('td', row.values[index] || '—')));
    }
    wrapper.append(table);
    container.append(wrapper);
  }
  appendAttachments(container, financialDetail.attachments);
}

let technicalRequest = 0;
let technicalIdle = null;

function cancelTechnicalIdle() {
  if (technicalIdle === null) return;
  if (window.cancelIdleCallback) window.cancelIdleCallback(technicalIdle);
  else window.clearTimeout(technicalIdle);
  technicalIdle = null;
}

// Give the first chart priority; summary RSI still loads without opening another tab.
function scheduleTechnical() {
  if (!state.stock || state.technical || state.technicalLoading || technicalIdle !== null) return;
  const stock = state.stock;
  const version = technicalRequest;
  const run = () => {
    technicalIdle = null;
    if (state.stock === stock && version === technicalRequest) loadTechnical();
  };
  technicalIdle = window.requestIdleCallback
    ? window.requestIdleCallback(run, { timeout: 1500 })
    : window.setTimeout(run, 250);
}
const percent = new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
const compact = new Intl.NumberFormat('tr-TR', { notation: 'compact', maximumFractionDigits: 1 });
const insufficient = 'veri yetersiz';
const dayFormat = new Intl.DateTimeFormat('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
const against = value => `fiyat %${percent.format(Math.abs(value))} ${value >= 0 ? 'üstünde' : 'altında'}`;

// Teknik kart seçili grafik diliminden bağımsız: her zaman ~15 aylık düzeltilmiş günlük seriyi (en az 260 işlem günü) alır.
async function loadTechnical() {
  cancelTechnicalIdle();
  if (!state.stock || state.technical || state.technicalLoading) return;
  const version = ++technicalRequest;
  const { stock } = state;
  state.technicalLoading = true;
  const isCurrent = () => version === technicalRequest && state.stock === stock;
  $('technical-summary').replaceChildren();
  messages('technical-status', 'Teknik göstergeler için 1 yıllık günlük veri yükleniyor…');
  try {
    const end = dateKey.format(new Date());
    const from = historyStart(end, '1Y');
    const basis = 'adjusted';
    // Same full-range provider as the chart; legacy fallback can still page by month.
    const ends = pageEnds(from, end);
    const data = await loadRangePages(ends, before => {
      const query = new URLSearchParams({ range: '1Y', end, basis, technical: '1' });
      if (before) query.set('before', before);
      const pageEnd = before || end;
      const validate = page => isVerifiedDailyPage(page, { symbol: stock.symbol, from, to: pageEnd, basis });
      const fetchPage = async () => {
        const page = await request(`/api/stocks/${stock.symbol}/chart?${query}`);
        if (!validate(page)) throw new Error('Teknik analiz verisinin hisse kimliği, tarihi veya BIST fiyat yapısı doğrulanamadı.');
        return page;
      };
      return before ? readHistoryPage(window.localStorage, stock.symbol, from, before, fetchPage, validate, { basis, asOf: end }) : fetchPage();
    }, isCurrent, () => {});
    if (!data || !isCurrent()) return;
    state.technical = { bars: data.bars, priceBasis: data.priceBasis, unadjustedDays: data.unadjustedDays ?? 0, incomplete: !!data.incomplete };
    renderTechnical();
  } catch (error) {
    if (isCurrent()) messages('technical-status', error.message, loadTechnical);
  } finally {
    if (isCurrent()) state.technicalLoading = false;
  }
}

function renderTechnical() {
  const source = state.technical;
  const result = source && computeTechnical(source.bars);
  if (!result) {
    if (source) messages('technical-status', 'Teknik analiz için günlük fiyat verisi bulunamadı.');
    return;
  }
  const unavailable = label => metric(label, '—', insufficient);
  const averages = [20, 50, 200].map(length => {
    const entry = result.sma[length];
    return entry ? metric(`${length} günlük ortalama`, number.format(entry.value), against(entry.percent))
      : unavailable(`${length} günlük ortalama`);
  });
  const { rsi, macd, bollinger, range52, volatility, atr, volume } = result;
  const rsiNote = rsi > 70 ? 'aşırı alım' : rsi < 30 ? 'aşırı satım' : 'nötr';
  const bandNote = value => value > 100 ? 'üst bandın üstünde' : value < 0 ? 'alt bandın altında' : 'bant içinde';
  const values = [
    metric('Son kapanış', number.format(result.last.close), dayFormat.format(new Date(result.last.date))),
    rsi === null ? unavailable('RSI (14)') : metric('RSI (14)', number.format(rsi), rsiNote),
    ...averages,
    macd ? metric('MACD (12, 26, 9)', number.format(macd.macd), `sinyalin ${macd.histogram >= 0 ? 'üstünde' : 'altında'}`)
      : unavailable('MACD (12, 26, 9)'),
    macd ? metric('MACD sinyal', number.format(macd.signal), `fark ${number.format(macd.histogram)}`) : unavailable('MACD sinyal'),
    bollinger?.percentB == null ? unavailable('Bollinger %B (20, 2)')
      : metric('Bollinger %B (20, 2)', `%${percent.format(bollinger.percentB)}`, bandNote(bollinger.percentB)),
    range52 ? metric('52 hafta en yüksek', number.format(range52.high), `fiyat %${percent.format(Math.abs(range52.fromHigh))} altında`)
      : unavailable('52 hafta en yüksek'),
    range52 ? metric('52 hafta en düşük', number.format(range52.low), `fiyat %${percent.format(range52.fromLow)} üstünde`)
      : unavailable('52 hafta en düşük'),
    volatility === null ? unavailable('Volatilite (20 gün)') : metric('Volatilite (20 gün)', `%${percent.format(volatility)}`, 'yıllıklandırılmış'),
    atr ? metric('ATR (14)', number.format(atr.value), `fiyatın %${percent.format(atr.percent)}’i`) : unavailable('ATR (14)'),
  ];
  if (volume) {
    values.push(metric('Ortalama hacim (20 gün)', compact.format(volume.average)));
    values.push(metric('Son gün hacmi', compact.format(volume.last), `ortalamanın ${number.format(volume.ratio)} katı`));
  }
  state.techResult = result;
  renderSummary();
  $('technical-summary').replaceChildren(...values);
  const basis = source.priceBasis === 'adjusted' ? 'düzeltilmiş' : 'ham';
  const extras = [source.unadjustedDays ? `${source.unadjustedDays} gün ham kaldı` : '', source.incomplete ? 'eksik veri olabilir' : '']
    .filter(Boolean).map(text => ` · ${text}`).join('');
  messages('technical-status', `Son 1 yıl · ${basis} günlük kapanışlar · son veri ${dayFormat.format(new Date(result.last.date))} (${result.days} işlem günü; seans içi fiyat değil)${extras}`);
  if (!$('technical-disclaimer')) {
    const note = element('p', 'Yatırım tavsiyesi değildir.', 'muted');
    note.id = 'technical-disclaimer';
    $('technical-summary').after(note);
  }
}

async function loadNews() {
  const version = ++newsRequest;
  const stock = state.stock;
  $('news-list').replaceChildren();
  state.news = null;
  renderSummary();
  messages('news-status', 'Şirket haberleri aranıyor…');
  try {
    const data = await request(`/api/stocks/${stock.symbol}/news`);
    if (version !== newsRequest || state.stock !== stock) return;
    state.news = data;
    renderSummary();
    const articles = data.items.map(item => {
      const row = element('a', '', 'list-button');
      row.href = item.url;
      row.target = '_blank';
      row.rel = 'noopener noreferrer';
      row.append(element('strong', item.title), element('span', `${item.outlet} · ${readableTime(item.time)}`, 'muted'));
      return row;
    });
    $('news-list').replaceChildren(...articles);
    const updated = data.fetchedAt ? ` · son güncelleme ${clock.format(new Date(data.fetchedAt))}` : '';
    messages('news-status', 'Google News üzerinden · yalnız izinli yayınlar' + updated);
    if (data.sourceUnavailable) {
      const warning = data.fetchedAt ? 'Google News şu anda yanıt vermiyor. Son alınan sonuç gösteriliyor.'
        : 'Google News şu anda yanıt vermiyor. Haberler alınamadı.';
      $('news-status').append(document.createElement('br'), warning);
    }
    if (!articles.length && (!data.sourceUnavailable || data.fetchedAt)) {
      $('news-status').append(document.createElement('br'),
        'Son 30 günde güvenilir kaynaklarda bu hisseyle ilgili haber bulunamadı.');
    }
  } catch (error) {
    if (version === newsRequest && state.stock === stock) {
      state.news = { items: [], failed: true };
      renderSummary();
      messages('news-status', error.message, loadNews);
    }
  }
}

function storage() {
  try { return window.localStorage; } catch { return undefined; }
}

function setTab(name) {
  state.tab = name;
  for (const id of tabs) {
    const selected = id === name;
    $(`tab-${id}`).hidden = !selected;
    const node = $(`tab-btn-${id}`);
    node.setAttribute('aria-selected', String(selected));
    node.setAttribute('tabindex', selected ? '0' : '-1');
  }
  if (name === 'technical') loadTechnical();
}

function renderWatchToggle() {
  const on = !!state.stock && isWatched(state.watch, state.stock.symbol);
  const node = $('watch-toggle');
  node.setAttribute('aria-pressed', String(on));
  node.setAttribute('aria-label', on ? 'Takip listesinden çıkar' : 'Takip listesine ekle');
  node.title = node.getAttribute('aria-label');
}

const compactLong = new Intl.NumberFormat('tr-TR', { notation: 'compact', compactDisplay: 'long', maximumFractionDigits: 1 });
const signedPercent = value => `${value >= 0 ? '+' : '−'}%${number.format(Math.abs(value))}`;

// Özet sekmesi: yalnız mevcut çarpan, teknik ve haber yanıtlarından; veri yoksa "—" ve kısa neden.
function renderSummary() {
  if (!state.stock) return;
  const reply = state.multiples;
  const table = reply?.multiples;
  const missing = reply?.failed ? 'veri alınamadı' : 'yükleniyor…';
  const ratio = (label, key) => {
    const item = table?.[key];
    if (!item) return metric(label, '—', missing);
    if (item.status === 'available' && Number.isFinite(item.value)) return metric(label, number.format(item.value) + '×');
    if (item.status === 'not-meaningful') return metric(label, 'a.d.', item.reason || 'anlamlı değil');
    return metric(label, item.status === 'not-applicable' ? 'Uygulanmaz' : '—', item.reason || 'veri yok');
  };
  const tech = state.techResult;
  const rsiValue = tech?.rsi;
  const tiles = [ratio('F/K', 'pe'), ratio('PD/DD', 'pb')];
  if (Number.isFinite(rsiValue)) tiles.push(metric('RSI (14)', number.format(rsiValue), rsiValue > 70 ? 'aşırı alım bölgesi' : rsiValue < 30 ? 'aşırı satım bölgesi' : 'nötr bölge'));
  else tiles.push(metric('RSI (14)', '—', tech ? insufficient : 'yükleniyor…'));
  if (Number.isFinite(reply?.marketCap)) tiles.push(metric('Piyasa değeri', '₺' + compactLong.format(reply.marketCap), 'ham bülten kapanışı × pay'));
  $('summary-grid').replaceChildren(...tiles);

  const box = $('range52');
  const range = tech?.range52;
  const position = range ? rangePosition(tech.last.close, range.low, range.high) : null;
  if (position === null) {
    box.replaceChildren(element('h3', '52 hafta aralığı'), element('p', tech ? '— · 52 hafta için yeterli günlük veri yok.' : '— · teknik veri yükleniyor…', 'muted'));
  } else {
    const track = element('div', '', 'range-track');
    const marker = element('span', '', 'range-marker');
    marker.style.left = `${position}%`;
    track.append(marker);
    const ends = element('div', '', 'range-ends');
    ends.append(element('span', number.format(range.low)), element('span', number.format(tech.last.close), 'range-now'), element('span', number.format(range.high)));
    box.replaceChildren(element('h3', '52 hafta aralığı'), track, ends,
      element('p', `En düşüğün %${percent.format(range.fromLow)} üstünde · en yükseğin %${percent.format(Math.abs(range.fromHigh))} altında (son günlük kapanış)`, 'muted'));
  }

  const items = Array.isArray(state.news?.items) ? state.news.items.slice(0, 3) : [];
  $('summary-news').replaceChildren(...items.map(item => {
    const row = element('a', '', 'list-button');
    row.href = item.url;
    row.target = '_blank';
    row.rel = 'noopener noreferrer';
    row.append(element('strong', item.title), element('span', `${item.outlet} · ${readableTime(item.time)}`, 'muted'));
    return row;
  }));
  $('summary-news-status').textContent = !state.news ? '— · yükleniyor…'
    : state.news.failed ? '— · haberler alınamadı'
      : !items.length ? '— · son 30 günde güvenilir kaynaklarda haber bulunamadı' : '';
}

// Ana sayfa: arama ve takip listesi.
let watchRun = 0;
const watchTtl = 60_000;
const watchGap = 1100;

function renderHome() {
  renderWatch();
  loadWatchData();
}

function sparkline(closes) {
  const holder = element('span', '', 'watch-spark');
  const points = sparklinePoints(closes ?? []);
  if (!points) return holder;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 64 24');
  svg.setAttribute('aria-hidden', 'true');
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
  line.setAttribute('points', points);
  line.setAttribute('fill', 'none');
  line.setAttribute('stroke', closes.at(-1) >= closes[0] ? '#5DCAA5' : '#F09595');
  line.setAttribute('stroke-width', '1.6');
  line.setAttribute('stroke-linecap', 'round');
  line.setAttribute('stroke-linejoin', 'round');
  svg.append(line);
  holder.append(svg);
  return holder;
}

function watchRow(item) {
  const data = state.watchData.get(item.symbol);
  const row = button('', () => openStock(item), 'watch-row');
  const id = element('span', '', 'watch-id');
  id.append(element('strong', item.symbol), element('span', shortName(item.name), 'muted'));
  const price = element('span', '', 'watch-price');
  const change = data?.quote ? quoteChange(data.quote) : null;
  price.append(element('strong', data?.quote ? chartCurrency.format(data.quote.price) : '—'),
    element('span', change === null ? (data ? '—' : '') : signedPercent(change), change === null ? 'muted' : change >= 0 ? 'up' : 'down'));
  row.append(id, sparkline(data?.closes), price);
  return row;
}

function renderWatch() {
  $('watch-list').replaceChildren(...state.watch.map(watchRow));
  $('watch-empty').hidden = state.watch.length > 0;
}

// Takip listesi verisi sırayla çekilir (DataCedar saniyede 1 istek); taze (60 sn) kayıtlar atlanır.
async function loadWatchData() {
  const run = ++watchRun;
  const isCurrent = () => run === watchRun && !state.stock;
  let first = true;
  for (const item of [...state.watch]) {
    if (!isCurrent()) return;
    const cached = state.watchData.get(item.symbol);
    if (cached && Date.now() - cached.at < watchTtl) continue;
    if (!first) await new Promise(resolve => window.setTimeout(resolve, watchGap));
    first = false;
    if (!isCurrent()) return;
    const entry = { at: Date.now(), quote: cached?.quote ?? null, closes: cached?.closes ?? null };
    let bars = [];
    try {
      const end = dateKey.format(new Date());
      const from = historyStart(end, '1A');
      const basis = 'adjusted';
      const data = await loadRangePages(pageEnds(from, end), before => {
        const query = new URLSearchParams({ range: '1A', end, basis });
        if (before) query.set('before', before);
        const pageEnd = before || end;
        const validate = page => isVerifiedDailyPage(page, { symbol: item.symbol, from, to: pageEnd, basis });
        const fetchPage = async () => {
          const page = await request(`/api/stocks/${item.symbol}/chart?${query}`);
          if (!validate(page)) throw new Error('doğrulanamadı');
          return page;
        };
        return before ? readHistoryPage(window.localStorage, item.symbol, from, before, fetchPage, validate, { basis, asOf: end }) : fetchPage();
      }, isCurrent, () => {});
      if (!data) return;
      bars = data.bars ?? [];
      if (bars.length > 1) entry.closes = bars.map(bar => bar.close);
    } catch { /* eğri boş kalır */ }
    try {
      const today = dateKey.format(new Date());
      const data = await request(`/api/stocks/${item.symbol}/chart?${new URLSearchParams({ range: '1G', end: today, basis: 'raw', quote: '1' })}`);
      entry.quote = headlineQuote(data, today);
    } catch { /* gün sonu kapanışına düşülür */ }
    entry.quote ??= dailyQuote(bars) ?? cached?.quote ?? null;
    if (!isCurrent()) return;
    state.watchData.set(item.symbol, entry);
    renderWatch();
  }
}

// Wrap each ₺ in a span drawn with the system sans font (see .lira in style.css).
function wrapLira(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeValue.includes('₺') && !node.parentElement?.closest('.lira, script, style, input, textarea')) nodes.push(node);
  }
  for (const node of nodes) {
    const parts = node.nodeValue.split('₺');
    const fragment = document.createDocumentFragment();
    parts.forEach((part, index) => {
      if (index) {
        const sign = document.createElement('span');
        sign.className = 'lira';
        sign.textContent = '₺';
        fragment.append(sign);
      }
      if (part) fragment.append(part);
    });
    node.replaceWith(fragment);
  }
}
if (typeof MutationObserver === 'function' && typeof document.createTreeWalker === 'function') {
  wrapLira(document.body);
  new MutationObserver(() => wrapLira(document.body)).observe(document.body, { childList: true, subtree: true, characterData: true });
}

$('home-button').addEventListener('click', goHome);
$('back-button').addEventListener('click', goHome);
window.addEventListener('popstate', event => {
  if (event.state?.stock) openStock(event.state.stock, true);
  else showHome();
});
for (const id of tabs) {
  $(`tab-btn-${id}`).addEventListener('click', () => {
    setTab(id);
    const bar = $('stock-tabs');
    if (bar.getBoundingClientRect().top < 0) bar.scrollIntoView?.({ block: 'start' });
  });
}
$('stock-tabs').addEventListener('keydown', event => {
  const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
  if (!step) return;
  const next = tabs[(tabs.indexOf(state.tab) + step + tabs.length) % tabs.length];
  setTab(next);
  $(`tab-btn-${next}`).focus?.();
  event.preventDefault();
});
$('watch-toggle').addEventListener('click', () => {
  if (!state.stock) return;
  const before = state.watch;
  state.watch = toggleWatch(before, state.stock);
  if (state.watch === before) messages('price-status', 'Takip listesi en fazla 12 hisse alır.');
  writeList(storage(), watchKey, state.watch);
  renderWatchToggle();
  renderWatch();
});
$('search').addEventListener('input', renderSearch);
$('search').addEventListener('keydown', event => {
  if (event.key === 'Enter' && search().length) openStock(search()[0]);
});
$('chart-type').addEventListener('click', () => {
  if ($('chart').hidden || $('chart-type').disabled) return;
  if (candleAvailability(state.range, state.bars).download) {
    loadChart({ candles: true });
    return;
  }
  state.mode = state.mode === 'line' ? 'candle' : 'line';
  renderFilters();
  drawChart();
});
for (const basis of ['adjusted', 'raw']) {
  $(`chart-basis-${basis}`).addEventListener('click', () => {
    if (state.basis === basis || state.range === '1G') return;
    state.basis = basis;
    state.dailyBars = [];
    state.dailyMeta = null;
    renderFilters();
    loadChart();
  });
}
$('kap-more').addEventListener('click', () => loadKap(true));
$('custom-range').addEventListener('submit', event => { event.preventDefault(); loadKap(); });
$('date-from').min = archiveStart;
$('date-to').max = dateKey.format(new Date());
$('financial-period').addEventListener('change', loadFinancial);
$('financial-more').addEventListener('click', openTables);
$('close-dialog').addEventListener('click', () => $('detail-dialog').close());
$('detail-dialog').addEventListener('close', () => { dialogVersion++; });
state.watch = readList(storage(), watchKey);
state.recent = readList(storage(), recentKey);
renderHome();
loadCompanies();
