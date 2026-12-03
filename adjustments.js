const endpoint = 'https://www.isyatirim.com.tr/_layouts/15/Isyatirim.Website/Common/Data.aspx/HisseTekil';
const cacheTtl = 60 * 60 * 1000;
const positive = value => Number.isFinite(value) && value > 0;

// Keep the provider's raw close alongside k so the bulletin can be verified before use.
export function factorsFromIsYatirim(json, symbol) {
  if (json?.ok !== true || !Array.isArray(json.value)) {
    throw new Error('İş Yatırım katsayı serisi okunamadı.');
  }
  const factors = new Map();
  for (const row of json.value) {
    if (symbol && row?.HGDG_HS_KODU && row.HGDG_HS_KODU !== symbol) continue;
    const parts = /^(\d{2})-(\d{2})-(\d{4})$/.exec(row?.HGDG_TARIH);
    if (!parts) continue;
    const date = [parts[3], parts[2], parts[1]].join('-');
    const rawClose = row.HG_KAPANIS;
    const k = row.HGDG_KAPANIS / rawClose;
    if (positive(rawClose) && positive(row.HGDG_KAPANIS) && positive(k)) {
      factors.set(date, { rawClose, k });
    }
  }
  return factors;
}

export function applyFactors(bars, factors) {
  const dateStatus = {};
  let adjustedDays = 0;
  const result = bars.map(bar => {
    const { open, high, low, close } = bar;
    const raw = { open, high, low, close };
    const factor = factors.get(bar.time);
    if (!factor) {
      dateStatus[bar.time] = 'adjustment-missing';
      return { ...bar, raw };
    }
    // Allow half a kuruş, including decimal values exactly on the floating-point boundary.
    const epsilon = Number.EPSILON * Math.max(close, factor.rawClose);
    if (Math.abs(close - factor.rawClose) > 0.005 + epsilon) {
      dateStatus[bar.time] = 'adjustment-mismatch';
      return { ...bar, raw };
    }
    adjustedDays++;
    const { k } = factor;
    // The bulletin's change is on the raw basis (especially visible on a split day).
    const scale = value => value == null ? null : value * k;
    return { ...bar, open: scale(open), high: scale(high), low: scale(low), close: close * k, change: null, raw };
  });
  return { bars: result, dateStatus, adjustedDays, unadjustedDays: bars.length - adjustedDays };
}

function defaultDirectory() {
  if (typeof process !== 'undefined' && process.versions?.node) {
    return new URL('./.launchpad-cache/isyatirim-factors-v1/', import.meta.url);
  }
  return null;
}

export function adjustmentFactors({ transport, memo, directory = defaultDirectory() }) {
  return function getFactors(symbol, from, to) {
    return memo(`isyatirim-factors:${symbol}:${from}:${to}`, cacheTtl, async () => {
      // A variable import keeps the shared Android bundle independent of Node built-ins.
      const fsModule = 'node:fs/promises';
      const fs = directory ? await import(fsModule) : null;
      const file = directory && new URL(symbol + '.json', directory);
      if (fs) {
        try {
          const saved = JSON.parse(await fs.readFile(file, 'utf8'));
          const age = Date.now() - saved.fetchedAt;
          if (age >= 0 && age < cacheTtl && saved.from <= from && saved.to >= to &&
              Array.isArray(saved.factors) && saved.factors.every(([, f]) => positive(f.rawClose) && positive(f.k))) {
            return new Map(saved.factors);
          }
        } catch { /* A missing or damaged cache is replaced from the provider. */ }
      }

      const format = date => date.split('-').reverse().join('-');
      const query = new URLSearchParams({ hisse: symbol, startdate: format(from), enddate: format(to) });
      const response = await transport(endpoint + '?' + query, {
        headers: { 'User-Agent': 'Mozilla/5.0 (Launchpad BIST)', Accept: 'application/json' }, timeout: 20_000,
      });
      if (!response.ok) throw new Error('İş Yatırım katsayıları alınamadı.');
      const factors = factorsFromIsYatirim(await response.json(), symbol);
      if (fs) {
        const temp = new URL(crypto.randomUUID() + '.tmp', directory);
        try {
          await fs.mkdir(directory, { recursive: true });
          await fs.writeFile(temp, JSON.stringify({ from, to, fetchedAt: Date.now(), factors: [...factors] }));
          await fs.rename(temp, file);
        } catch { /* A disk cache failure must not discard verified provider data. */ }
        finally { await fs.unlink(temp).catch(() => {}); }
      }
      return factors;
    });
  };
}
