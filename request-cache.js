export function memoPools({ now = Date.now, dailyLimit = 60, durableLimit = 300 } = {}) {
  const daily = new Map();
  const durable = new Map();
  return function memo(id, ttl, fetchValue) {
    const pool = id.startsWith('bist-day:') ? daily : durable;
    const existing = pool.get(id);
    if (existing?.expires > now()) {
      pool.delete(id); pool.set(id, existing);
      return existing.value;
    }
    pool.delete(id);
    const value = Promise.resolve().then(fetchValue);
    pool.set(id, { value, expires: now() + ttl });
    if (pool.size > (pool === daily ? dailyLimit : durableLimit)) pool.delete(pool.keys().next().value);
    value.then(result => {
      if (result?.partial && pool.get(id)?.value === value) pool.get(id).expires = now() + 45_000;
    }, () => {});
    value.catch(() => { if (pool.get(id)?.value === value) pool.delete(id); });
    return value;
  };
}

export const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

// The permit covers retries and their waits, so a failing provider cannot expand concurrency.
export function providerQueue({ concurrency = 1, spacing = 0, now = Date.now, sleep = delay } = {}) {
  let active = 0;
  let lastStart = -Infinity;
  let startTail = Promise.resolve();
  const waiting = [];
  return async task => {
    if (active >= concurrency) await new Promise(resolve => waiting.push(resolve));
    else active++;
    try {
      const turn = startTail.then(async () => {
        const wait = lastStart + spacing - now();
        if (wait > 0) await sleep(wait);
        lastStart = now();
      });
      startTail = turn.catch(() => {});
      await turn;
      return await task();
    } finally {
      if (waiting.length) waiting.shift()();
      else active--;
    }
  };
}

export function retryDelay(response, attempt, now = Date.now) {
  const value = response?.headers?.get?.('retry-after');
  const seconds = value == null || value.trim() === '' ? NaN : Number(value);
  const parsed = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - now();
  return Math.max(1000 * 2 ** attempt, Number.isFinite(parsed) ? parsed : 0);
}

export function reportDiskCache(directory, { now = Date.now, ttl = 6 * 3_600_000 } = {}) {
  // Variable imports keep the shared Android bundle independent of Node built-ins.
  const fsModule = 'node:fs/promises';
  const pathModule = 'node:path';
  const dependencies = async () => ({ fs: await import(fsModule), path: await import(pathModule) });
  return {
    async read(key) {
      if (!directory) return null;
      try {
        const { fs, path } = await dependencies();
        const data = JSON.parse(await fs.readFile(path.join(directory, encodeURIComponent(key) + '.json'), 'utf8'));
        return data.expires > now() && Array.isArray(data.value?.items) && data.value.partial === false ? data.value : null;
      } catch { return null; }
    },
    async write(key, value) {
      if (!directory || value.partial) return;
      try {
        const { fs, path } = await dependencies();
        const file = path.join(directory, encodeURIComponent(key) + '.json');
        const temporary = file + '.' + Date.now() + '.' + Math.random().toString(36).slice(2) + '.tmp';
        await fs.mkdir(directory, { recursive: true });
        await fs.writeFile(temporary, JSON.stringify({ expires: now() + ttl, value }));
        await fs.rename(temporary, file);
      } catch { /* Persistence is optional; an unavailable disk must not hide reports. */ }
    },
  };
}
