const istanbulDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Istanbul' });

const round2 = value => Math.round(value * 100) / 100;

function rowDate(row) {
  const timestamp = Number(row.END_TARIH);
  if (Number.isFinite(timestamp) && timestamp > 0) return istanbulDate.format(new Date(timestamp));
  const parts = /^(\d{2})-(\d{2})-(\d{4})$/.exec(row.HGDG_TARIH ?? '');
  return parts ? `${parts[3]}-${parts[2]}-${parts[1]}` : null;
}

// HisseTekil rows carry the BIST 100 level in END_DEGER when END_ENDEKS_KODU is '01'.
// Returns one close per trading day, oldest first.
export function parseIndexPoints(rows) {
  const byDate = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (String(row?.END_ENDEKS_KODU ?? '').trim() !== '01') continue;
    const value = Number(row.END_DEGER);
    const date = rowDate(row);
    if (!date || !(value > 0) || !Number.isFinite(value)) continue;
    byDate.set(date, value);
  }
  return [...byDate].map(([date, value]) => ({ date, value })).sort((a, b) => a.date.localeCompare(b.date));
}

// Needs two distinct trading days to state a change; otherwise returns null so the caller reports it unavailable.
export function indexQuote(points, refreshedAt) {
  if (points.length < 2) return null;
  const last = points.at(-1);
  const previous = points.at(-2);
  return {
    symbol: 'XU100', name: 'BIST 100',
    value: last.value, date: last.date,
    previousValue: previous.value, previousDate: previous.date,
    change: round2(last.value - previous.value),
    changePercent: round2((last.value - previous.value) / previous.value * 100),
    source: 'İş Yatırım', endOfDay: true, refreshedAt,
  };
}
