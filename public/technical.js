// Saf teknik gösterge hesapları (ağ/DOM yok). Girdi: tarih sıralı günlük barlar {time:'YYYY-MM-DD', high, low, close, volume}.
// Yöntemler: RSI ve ATR Wilder düzeltmesi (ilk değer basit ortalama); EMA ilk değeri SMA ile başlar (MACD 12,26,9);
// Bollinger 20 günlük SMA ± 2 popülasyon standart sapması; volatilite = 20 günlük log getirinin örnek std. sapması × √252.
// Yetersiz veri olan metrik null döner; hiçbir değer uydurulmaz.

const sum = values => values.reduce((total, value) => total + value, 0);
const mean = values => sum(values) / values.length;
const finite = value => Number.isFinite(value);

export function sma(values, period) {
  return values.length >= period ? mean(values.slice(-period)) : null;
}

// Her indeks için EMA dizisi (ilk eleman period-1 indeksindeki SMA tohumu); yetersizse [].
export function emaSeries(values, period) {
  if (values.length < period) return [];
  let value = mean(values.slice(0, period));
  const result = [value];
  for (const entry of values.slice(period)) {
    value += (entry - value) * (2 / (period + 1));
    result.push(value);
  }
  return result;
}

export function rsi(closes, period = 14) {
  if (closes.length < period + 1) return null;
  const changes = closes.slice(1).map((value, index) => value - closes[index]);
  let gain = mean(changes.slice(0, period).map(change => Math.max(0, change)));
  let loss = mean(changes.slice(0, period).map(change => Math.max(0, -change)));
  for (const change of changes.slice(period)) {
    gain = ((period - 1) * gain + Math.max(0, change)) / period;
    loss = ((period - 1) * loss + Math.max(0, -change)) / period;
  }
  if (!loss) return gain ? 100 : 50;
  return 100 - 100 / (1 + gain / loss);
}

export function macd(closes, fast = 12, slow = 26, signalPeriod = 9) {
  if (closes.length < slow + signalPeriod - 1) return null;
  const fastLine = emaSeries(closes, fast);
  const slowLine = emaSeries(closes, slow);
  const line = slowLine.map((value, index) => fastLine[index + slow - fast] - value);
  const signalLine = emaSeries(line, signalPeriod);
  const value = line.at(-1);
  const signal = signalLine.at(-1);
  return { macd: value, signal, histogram: value - signal };
}

export function bollinger(closes, period = 20, deviations = 2) {
  if (closes.length < period) return null;
  const window = closes.slice(-period);
  const middle = mean(window);
  const deviation = Math.sqrt(mean(window.map(value => (value - middle) ** 2)));
  const upper = middle + deviations * deviation;
  const lower = middle - deviations * deviation;
  const last = closes.at(-1);
  return { middle, upper, lower, percentB: upper === lower ? null : (last - lower) / (upper - lower) * 100 };
}

export function atr(bars, period = 14) {
  if (bars.length < period + 1) return null;
  const ranges = bars.slice(1).map((bar, index) => {
    const previous = bars[index].close;
    return Math.max(bar.high - bar.low, Math.abs(bar.high - previous), Math.abs(bar.low - previous));
  });
  let value = mean(ranges.slice(0, period));
  for (const range of ranges.slice(period)) value = ((period - 1) * value + range) / period;
  return value;
}

export function annualizedVolatility(closes, period = 20) {
  if (closes.length < period + 1) return null;
  const window = closes.slice(-(period + 1));
  const returns = window.slice(1).map((value, index) => Math.log(value / window[index]));
  const average = mean(returns);
  const variance = sum(returns.map(value => (value - average) ** 2)) / (returns.length - 1);
  return Math.sqrt(variance) * Math.sqrt(252) * 100;
}

const percentFrom = (price, reference) => (price / reference - 1) * 100;
const dayMs = 86_400_000;

// 52 hafta: son bar tarihinden 365 gün geriye; kapsam ~1 yıldan kısaysa null.
export function yearRange(bars) {
  const last = bars.at(-1);
  const lastTime = Date.parse(last.time);
  const start = lastTime - 365 * dayMs;
  const window = bars.filter(bar => Date.parse(bar.time) >= start);
  if (!window.length || Date.parse(window[0].time) - start > 7 * dayMs) return null;
  const high = Math.max(...window.map(bar => bar.high));
  const low = Math.min(...window.map(bar => bar.low));
  return { high, low, fromHigh: percentFrom(last.close, high), fromLow: percentFrom(last.close, low) };
}

export function computeTechnical(bars) {
  const clean = (bars ?? []).filter(bar => finite(bar?.close) && finite(bar.high) && finite(bar.low) && typeof bar.time === 'string');
  if (!clean.length) return null;
  const closes = clean.map(bar => bar.close);
  const last = clean.at(-1);
  const averageOf = period => {
    const value = sma(closes, period);
    return value === null ? null : { value, percent: percentFrom(last.close, value) };
  };
  const volumes = clean.slice(-20).map(bar => bar.volume);
  const hasVolume = volumes.length === 20 && volumes.every(volume => finite(volume) && volume > 0);
  const averageVolume = hasVolume ? mean(volumes) : null;
  const atrValue = atr(clean);
  return {
    days: clean.length,
    last: { close: last.close, date: last.time },
    rsi: rsi(closes),
    sma: { 20: averageOf(20), 50: averageOf(50), 200: averageOf(200) },
    macd: macd(closes),
    bollinger: bollinger(closes),
    range52: yearRange(clean),
    volatility: annualizedVolatility(closes),
    atr: atrValue === null ? null : { value: atrValue, percent: atrValue / last.close * 100 },
    volume: averageVolume === null ? null : { average: averageVolume, last: last.volume, ratio: last.volume / averageVolume },
  };
}
