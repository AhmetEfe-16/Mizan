import { bulletinPrices } from './bist-bulletin.js';
import { historyStart } from './public/chart-range.js';
import { sessionArchive } from './session-archive.js';

const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Istanbul' }).format(new Date());
const end = today();
const start = historyStart(end, '5Y');
const dates = [];
for (let value = Date.parse(start); value <= Date.parse(end); value += 86_400_000) {
  const date = new Date(value);
  if (date.getUTCDay() % 6) dates.push(date.toISOString().slice(0, 10));
}
const { getDay } = bulletinPrices({
  today,
  archive: sessionArchive,
  memo: (_id, _ttl, load) => load(),
  transport: url => fetch(url, { signal: AbortSignal.timeout(8000) }),
});
const counts = { sessions: 0, archived: 0, rows: 0, pricedRows: 0 };
const unavailable = [];
const failures = [];
let next = 0;
await Promise.all(Array.from({ length: 6 }, async () => {
  while (next < dates.length) {
    const date = dates[next++];
    try {
      const tape = await getDay(date).catch(() => getDay(date));
      if (!tape?.size) {
        unavailable.push(date);
        continue;
      }
      counts.sessions++;
      counts.rows += tape.size;
      counts.pricedRows += [...tape.values()].filter(Boolean).length;
      if (date < end && await sessionArchive.read(date).catch(() => null)) counts.archived++;
    } catch (error) {
      failures.push({ date, error: error.message });
    }
  }
}));
console.log(JSON.stringify({ start, end, weekdays: dates.length, ...counts, unavailable: unavailable.sort(), failures }, null, 2));
