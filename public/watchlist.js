// Takip listesi, son bakılanlar ve küçük eğri yardımcıları. Saf mantık; depolama dışarıdan verilir.
export const watchKey = 'mizan.watchlist';
export const recentKey = 'mizan.recent';
export const watchLimit = 12;
export const recentLimit = 6;

export function readList(storage, key) {
  try {
    const list = JSON.parse(storage?.getItem(key) ?? '[]');
    return Array.isArray(list)
      ? list.filter(item => typeof item?.symbol === 'string' && /^[A-Z0-9]{2,12}$/.test(item.symbol)).map(({ symbol, name }) => ({ symbol, name: String(name ?? '') }))
      : [];
  } catch {
    return [];
  }
}

export function writeList(storage, key, list) {
  try {
    storage?.setItem(key, JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
}

export const isWatched = (list, symbol) => list.some(item => item.symbol === symbol);

// Ekler (en sona) ya da çıkarır; yeni dizi döndürür. Üst sınırda ekleme reddedilir (list aynen döner).
export function toggleWatch(list, item) {
  if (isWatched(list, item.symbol)) return list.filter(entry => entry.symbol !== item.symbol);
  if (list.length >= watchLimit) return list;
  return [...list, { symbol: item.symbol, name: item.name }];
}

// En son bakılan başta; tekrar eden kod öne taşınır; en çok recentLimit kayıt.
export function pushRecent(list, item) {
  return [{ symbol: item.symbol, name: item.name }, ...list.filter(entry => entry.symbol !== item.symbol)].slice(0, recentLimit);
}

export function shortName(name) {
  return String(name ?? '').replace(/\s+(A\.?\s?Ş\.?|A\.?\s?O\.?|T\.?\s?A\.?\s?Ş\.?)$/i, '').replace(/\s+(Sanayi|Ticaret|Holding)(\s+ve\s+\S+)*$/i, '').trim();
}

// Kapanış dizisinden SVG polyline noktaları (viewBox 0 0 width height); en az 2 değer yoksa boş.
export function sparklinePoints(values, width = 64, height = 24, pad = 2) {
  const closes = values.filter(Number.isFinite);
  if (closes.length < 2) return '';
  const min = Math.min(...closes);
  const span = Math.max(...closes) - min || 1;
  return closes.map((value, index) => {
    const x = pad + index / (closes.length - 1) * (width - 2 * pad);
    const y = height - pad - (value - min) / span * (height - 2 * pad);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
}

// 52 hafta çubuğunda fiyatın konumu, 0-100.
export function rangePosition(price, low, high) {
  if (![price, low, high].every(Number.isFinite) || high <= low) return null;
  return Math.max(0, Math.min(100, (price - low) / (high - low) * 100));
}
