import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isWatched, pushRecent, rangePosition, readList, recentKey, recentLimit, shortName, sparklinePoints, toggleWatch, watchKey, watchLimit, writeList,
} from '../public/watchlist.js';

const memoryStorage = (data = {}) => ({
  getItem: key => data[key] ?? null,
  setItem: (key, value) => { data[key] = String(value); },
  data,
});
const stock = symbol => ({ symbol, name: symbol + ' A.Ş.' });

test('watchlist adds, removes and survives a reload through storage', () => {
  const storage = memoryStorage();
  let list = readList(storage, watchKey);
  assert.deepEqual(list, []);
  list = toggleWatch(list, stock('ASELS'));
  list = toggleWatch(list, stock('THYAO'));
  assert.ok(writeList(storage, watchKey, list));
  assert.deepEqual(readList(storage, watchKey).map(item => item.symbol), ['ASELS', 'THYAO']);
  assert.ok(isWatched(list, 'ASELS'));
  list = toggleWatch(list, stock('ASELS'));
  writeList(storage, watchKey, list);
  assert.deepEqual(readList(storage, watchKey).map(item => item.symbol), ['THYAO']);
});

test('watchlist ignores corrupt storage, bad entries and the size cap', () => {
  assert.deepEqual(readList(memoryStorage({ [watchKey]: '{bozuk' }), watchKey), []);
  assert.deepEqual(readList(undefined, watchKey), []);
  const dirty = memoryStorage({ [watchKey]: JSON.stringify([{ symbol: 'GARAN', name: 'Garanti' }, { symbol: '<x>' }, null, 5]) });
  assert.deepEqual(readList(dirty, watchKey), [{ symbol: 'GARAN', name: 'Garanti' }]);
  let list = [];
  for (let i = 0; i < watchLimit + 3; i++) list = toggleWatch(list, stock('AB' + String.fromCharCode(65 + i)));
  assert.equal(list.length, watchLimit);
  assert.equal(writeList({ setItem() { throw new Error('dolu'); } }, watchKey, list), false);
});

test('recent stocks keep newest first, deduplicate and cap at six', () => {
  let list = [];
  for (const symbol of ['AKSEN', 'THYAO', 'ASELS', 'GARAN', 'EREGL', 'SISE', 'BIMAS']) list = pushRecent(list, stock(symbol));
  assert.equal(list.length, recentLimit);
  assert.deepEqual(list.map(item => item.symbol), ['BIMAS', 'SISE', 'EREGL', 'GARAN', 'ASELS', 'THYAO']);
  list = pushRecent(list, stock('GARAN'));
  assert.deepEqual(list.map(item => item.symbol).slice(0, 3), ['GARAN', 'BIMAS', 'SISE']);
  assert.equal(list.length, recentLimit);
  assert.equal(recentKey, 'mizan.recent');
});

test('sparkline, range position and short names', () => {
  assert.equal(sparklinePoints([1]), '');
  assert.equal(sparklinePoints([]), '');
  const points = sparklinePoints([10, 20, 15], 64, 24, 2).split(' ');
  assert.deepEqual(points, ['2.0,22.0', '32.0,2.0', '62.0,12.0']);
  assert.equal(sparklinePoints([5, 5]).split(' ').length, 2);
  assert.equal(rangePosition(150, 100, 200), 50);
  assert.equal(rangePosition(300, 100, 200), 100);
  assert.equal(rangePosition(1, 5, 5), null);
  assert.equal(rangePosition(NaN, 1, 2), null);
  assert.equal(shortName('Aselsan Elektronik Sanayi ve Ticaret A.Ş.'), 'Aselsan Elektronik');
  assert.equal(shortName('Türk Hava Yolları A.O.'), 'Türk Hava Yolları');
});
