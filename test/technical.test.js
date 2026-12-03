import assert from 'node:assert/strict';
import test from 'node:test';
import { annualizedVolatility, atr, bollinger, computeTechnical, emaSeries, macd, rsi, sma, yearRange } from '../public/technical.js';

const close = (actual, expected, tolerance = 0.01) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} ≈ ${expected}`);
const day = 86_400_000;
const dateAt = index => new Date(Date.UTC(2025, 0, 1) + index * day).toISOString().slice(0, 10);
const bar = (index, price, extra = {}) => ({ time: dateAt(index), open: price, high: price + 1, low: price - 1, close: price, volume: 1000, ...extra });

test('SMA son n kapanışın ortalamasıdır, veri yetmezse null', () => {
  assert.equal(sma([1, 2, 3, 4, 5], 3), 4);
  assert.equal(sma([1, 2], 3), null);
});

test('EMA ilk değeri SMA ile başlar ve 2/(n+1) ile ilerler', () => {
  assert.deepEqual(emaSeries([1, 2, 3, 4, 5, 6], 3), [2, 3, 4, 5]);
  assert.deepEqual(emaSeries([1, 2], 3), []);
});

test('RSI Wilder sentetik yükseliş/düşüş dizisiyle uyuşur (14 gün)', () => {
  const closes = [20, 21, 19, 22, 21, 23, 22, 24, 23, 25, 24, 26, 25, 27, 26];
  close(rsi(closes), 63.636364, 0.1);
  close(rsi([...closes, 28, 27, 30, 29, 28]), 62.474755, 0.15);
  assert.equal(rsi(closes.slice(0, 14)), null);
  assert.equal(rsi(Array(30).fill(10)), 50);
  assert.equal(rsi(Array.from({ length: 30 }, (_, index) => index)), 100);
});

test('MACD: sabit seride 0, doğrusal seride 7 (EMA12-EMA26 gecikme farkı)', () => {
  const flat = macd(Array(60).fill(50));
  assert.deepEqual([flat.macd, flat.signal, flat.histogram], [0, 0, 0]);
  const line = macd(Array.from({ length: 80 }, (_, index) => index + 1));
  close(line.macd, 7, 1e-9);
  close(line.signal, 7, 1e-9);
  close(line.histogram, 0, 1e-9);
  assert.equal(macd(Array(33).fill(1)), null);
  assert.ok(macd(Array(34).fill(1)));
});

test('Bollinger %B popülasyon standart sapmasıyla hesaplanır', () => {
  const result = bollinger(Array.from({ length: 20 }, (_, index) => index + 1));
  close(result.middle, 10.5, 1e-9);
  close(result.upper, 10.5 + 2 * Math.sqrt(33.25), 1e-9);
  close(result.percentB, 91.19, 0.01);
  assert.equal(bollinger([1, 2, 3]), null);
  assert.equal(bollinger(Array(20).fill(5)).percentB, null);
});

test('ATR Wilder: ilk değer TR ortalaması, sonra düzeltme', () => {
  const bars = [
    { high: 11, low: 9, close: 10 }, { high: 13, low: 11, close: 12 },
    { high: 12, low: 10, close: 11 },
  ];
  assert.equal(atr(bars, 2), 2.5);
  assert.equal(atr([...bars, { high: 14, low: 12, close: 13 }], 2), 2.75);
  assert.equal(atr(bars.slice(0, 2), 2), null);
});

test('volatilite: sabit getiri 0, ±1% log getiri yıllıklandırılır', () => {
  close(annualizedVolatility(Array.from({ length: 30 }, (_, index) => 100 * 1.01 ** index)), 0, 1e-9);
  const zigzag = Array.from({ length: 21 }, (_, index) => 100 * Math.exp(index % 2 ? 0.01 : 0));
  close(annualizedVolatility(zigzag), 0.02 * Math.sqrt(20 / 19) * Math.sqrt(252) * 100 / 2, 1e-6);
  assert.equal(annualizedVolatility(Array(20).fill(1)), null);
});

test('52 hafta aralığı son bar tarihinden 365 gün geriye bakar, kısa seride null', () => {
  const bars = Array.from({ length: 400 }, (_, index) => bar(index, 100));
  bars[100] = bar(100, 100, { high: 150 });
  bars[10] = bar(10, 100, { low: 1, high: 101 });
  const result = yearRange(bars);
  assert.equal(result.high, 150);
  assert.equal(result.low, 99);
  close(result.fromHigh, (100 / 150 - 1) * 100, 1e-9);
  assert.equal(yearRange(bars.slice(0, 200)), null);
});

test('computeTechnical yeterli veride tüm metrikleri verir', () => {
  const bars = Array.from({ length: 400 }, (_, index) => bar(index, 100 + index));
  const result = computeTechnical(bars);
  assert.equal(result.last.close, 499);
  assert.equal(result.last.date, dateAt(399));
  close(result.sma[20].value, 489.5, 1e-9);
  close(result.sma[200].value, 399.5, 1e-9);
  close(result.sma[20].percent, (499 / 489.5 - 1) * 100, 1e-9);
  assert.equal(result.rsi, 100);
  close(result.macd.macd, 7, 1e-9);
  assert.ok(result.range52 && result.atr.value > 0 && result.volatility > 0);
  assert.equal(result.volume.ratio, 1);
});

test('yetersiz veri uydurulmaz, hacim yoksa gösterilmez', () => {
  const short = computeTechnical(Array.from({ length: 10 }, (_, index) => bar(index, 100 + index)));
  assert.equal(short.rsi, null);
  assert.deepEqual(short.sma, { 20: null, 50: null, 200: null });
  assert.equal(short.macd, null);
  assert.equal(short.bollinger, null);
  assert.equal(short.range52, null);
  assert.equal(short.atr, null);
  assert.equal(short.volatility, null);
  assert.equal(short.volume, null);
  assert.equal(computeTechnical([]), null);
  const noVolume = computeTechnical(Array.from({ length: 60 }, (_, index) => bar(index, 100 + (index % 5), { volume: undefined })));
  assert.equal(noVolume.volume, null);
  assert.equal(noVolume.sma[50] !== null && noVolume.sma[200] === null, true);
});
