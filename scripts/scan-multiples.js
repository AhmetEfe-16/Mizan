// Scans /api/stocks/SYM/multiples on a running Mizân server and groups every unavailable multiple by reason.
// Usage: node scripts/scan-multiples.js PORT [--limit N] [--symbols A,B,C] [--delay MS] [--retries N] [--retry-wait SN]
import { mkdirSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const option = name => { const i = args.indexOf(name); return i < 0 ? null : args[i + 1]; };
const port = Number(args.find(arg => /^\d+$/.test(arg)) ?? process.env.PORT ?? 3000);
const limit = Number(option('--limit')) || Infinity;
const wanted = option('--symbols')?.split(',').map(item => item.trim().toUpperCase()).filter(Boolean);
const delay = Math.max(1500, Number(option('--delay')) || 1500);
const retries = Number(option('--retries') ?? 2);
const retryWait = (Number(option('--retry-wait')) || 60) * 1000;
const base = `http://localhost:${port}`;
const names = { pe: 'F/K', pb: 'PD/DD', evEbitda: 'FD/FAVÖK' };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function get(path) {
  const started = Date.now();
  try {
    const response = await fetch(base + path, { signal: AbortSignal.timeout(60_000) });
    return { status: response.status, body: await response.json().catch(() => null), ms: Date.now() - started };
  } catch (error) {
    return { status: 0, body: { error: error.message }, ms: Date.now() - started };
  }
}

const list = await get('/api/companies');
if (list.status !== 200 || !Array.isArray(list.body?.items)) {
  console.error(`/api/companies okunamadı (HTTP ${list.status}). Sunucu ${base} adresinde çalışıyor mu?`);
  process.exit(1);
}
let symbols = list.body.items.map(item => item.symbol);
if (wanted) symbols = wanted;
symbols = symbols.slice(0, limit);

const results = [];
for (const [index, symbol] of symbols.entries()) {
  if (index) await sleep(delay);
  let { status, body, ms } = await get(`/api/stocks/${symbol}/multiples`);
  // KAP answers 429 under load (the server reports it as 502). Back off and retry instead of recording noise.
  for (let attempt = 1; status === 502 && attempt <= retries; attempt++) {
    console.log(`      ${symbol}: kaynak yanıt vermedi, ${retryWait / 1000} sn bekleniyor (deneme ${attempt}/${retries})`);
    await sleep(retryWait);
    ({ status, body, ms } = await get(`/api/stocks/${symbol}/multiples`));
  }
  const row = { symbol, http: status, ms, multiples: {} };
  if (status !== 200) row.error = body?.error ?? `HTTP ${status}`;
  else {
    row.priceDate = body.price?.date ?? null;
    row.shareBasis = body.shareBasis;
    row.shareNote = body.shareNote;
    row.marketCheckDate = body.marketCheck?.date ?? null;
    for (const [key, item] of Object.entries(body.multiples ?? {})) {
      row.multiples[key] = { status: item.status, value: item.value, reason: item.reason ?? null };
    }
  }
  results.push(row);
  const text = Object.entries(row.multiples).map(([key, item]) =>
    `${names[key]}=${item.value !== null ? Number(item.value).toFixed(2) : item.status}`).join(' ');
  console.log(`${String(index + 1).padStart(4)}/${symbols.length} ${symbol.padEnd(7)} ${String(ms).padStart(6)} ms  ${row.error ?? text}`);
}

// Banks and other financials legitimately have no EV/EBITDA, so that status is not a problem.
const groups = new Map();
for (const row of results) {
  const reasons = row.error ? [['Hata', row.error]] : Object.entries(row.multiples)
    .filter(([, item]) => item.status !== 'available' && item.status !== 'not-applicable')
    .map(([key, item]) => [names[key], item.reason ?? item.status]);
  for (const reason of new Set(reasons.map(([, text]) => text))) {
    if (!groups.has(reason)) groups.set(reason, []);
    groups.get(reason).push(row.symbol);
  }
}
console.log('\nNedene göre özet');
const clean = results.filter(row => !row.error && Object.values(row.multiples).every(item => ['available', 'not-applicable'].includes(item.status)));
console.log(`  Tüm çarpanlar hazır: ${clean.length} hisse`);
for (const [reason, items] of [...groups].sort((a, b) => b[1].length - a[1].length)) {
  console.log(`  ${reason}: ${items.length} hisse (${items.slice(0, 5).join(', ')})`);
}
const times = results.map(row => row.ms).sort((a, b) => a - b);
const at = p => times[Math.min(times.length - 1, Math.floor(p * times.length))];
console.log(`\nSüre: medyan ${at(0.5)} ms, p90 ${at(0.9)} ms, en uzun ${times.at(-1)} ms`);

const date = new Date().toISOString().slice(0, 10);
mkdirSync('report', { recursive: true });
const file = `report/multiples-scan-${date}.json`;
writeFileSync(file, JSON.stringify({ date, port, count: results.length, results,
  summary: Object.fromEntries([...groups].map(([reason, items]) => [reason, items])) }, null, 2));
console.log(`Ham sonuç: ${file}`);
