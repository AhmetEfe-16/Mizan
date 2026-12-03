// DataCedar daily volume is TRY turnover, never a share count.
export function parseDailyBars(json, from, through) {
  if (!Array.isArray(json?.data)) throw new Error('Günlük mum serisi okunamadı.');
  const bars = new Map();
  for (const row of json.data) {
    const time = row.exchange_date;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(time) || time < from || time > through) continue;
    const { open, high, low, close } = row;
    if (![open, high, low, close].every(Number.isFinite) || low <= 0 ||
        low > Math.min(open, close) || high < Math.max(open, close)) continue;
    const volume = row.volume == null ? null : Number(row.volume);
    if (volume === 0) continue;
    bars.set(time, { time, timestamp: Date.parse(time), open, high, low, close,
      volume: Number.isFinite(volume) && volume > 0 ? volume : null, change: null });
  }
  return [...bars.values()].sort((a, b) => a.time.localeCompare(b.time));
}

export function cedarDailyPrices({ upstream, memo, getKey }) {
  let oldestAllowed = null;
  return async (symbol, from, through) => {
    const key = getKey()?.trim();
    if (!key) return null;
    return memo(`cedar-daily:${symbol}:${from}:${through}`, 5 * 60000, async () => {
      let start = oldestAllowed && oldestAllowed > from ? oldestAllowed : from;
      for (let attempt = 0; attempt < 2; attempt++) {
        const params = new URLSearchParams({ timeframe: '1Day', adjustment: 'raw', start, order: 'asc', limit: '2000' });
        const response = await upstream(`https://api.datacedar.com/v3/stocks/${encodeURIComponent('bist:' + symbol)}/bars?${params}`,
          'DataCedar', { headers: { 'X-API-Key': key }, allowHistoryLimit: true });
        const json = await response.json();
        if (response.status === 403) {
          const error = json.error ?? json;
          const ms = Number(error.details?.oldest_allowed_ms);
          if (error.code !== 'HISTORY_LIMIT_EXCEEDED' || !Number.isFinite(ms)) throw new Error('Günlük mum sınırı okunamadı.');
          // Round up: the plan boundary may fall inside a UTC calendar day.
          const allowed = new Date(Math.ceil(ms / 86400000) * 86400000).toISOString().slice(0, 10);
          if (allowed <= start) throw new Error('Günlük mum sınırı ilerlemedi.');
          oldestAllowed = start = allowed;
          if (start > through) return [];
          continue;
        }
        return parseDailyBars(json, from, through);
      }
      throw new Error('Günlük mum geçmişi alınamadı.');
    });
  };
}
