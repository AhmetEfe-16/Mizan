import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { createApi } from '../data.js';
import { calculateMultiples, isFinancialCompany, readReportFinancials } from '../multiples.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/multiples-sources.json', import.meta.url), 'utf8'));
const price = { date: '2026-12-02', close: 10, sourceId: 'bist-official-daily-bulletin' };
const marketCheck = { date: price.date, shares: 100 };
const annual = {
  source: { period: '2025/12', scope: 'consolidated' }, scale: 1,
  shares: 100, equity: 500, current: { profit: 100, operatingProfit: 100, depreciation: 20 },
  shortDebt: 25, currentMaturities: 10, longDebt: 90, cash: 30,
  currentInvestments: 4, longInvestments: 9, anchors: [30, 200, 1000, 500, 500],
};
const interim = {
  ...annual,
  source: { period: '2026/09', scope: 'consolidated' },
  current: { profit: 100, operatingProfit: 120, depreciation: 20 },
  previous: { profit: 80, operatingProfit: 90, depreciation: 15 },
  annualAnchors: [60, 400, 2000, 1000, 1000], annualBalanceProfit: 200,
};
const value = (latest = annual, overrides = {}) => calculateMultiples({ price, marketCheck, latest, ...overrides });
const closeTo = (actual, expected, tolerance = 0.000001) =>
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) < tolerance, `expected ${actual} close to ${expected}`);

test('annual report uses one year and financial investments are kept outside net debt', () => {
  const result = value();
  assert.equal(result.periods.trailing, '2025/12');
  assert.equal(result.marketCap, 1000);
  assert.equal(result.debt.net, 95);
  assert.equal(result.debt.currentInvestments + result.debt.longInvestments, 13);
  assert.equal(result.ebitda, 120);
  assert.equal(result.multiples.pe.value, 10);
  assert.equal(result.multiples.pb.value, 2);
  assert.equal(result.multiples.evEbitda.value, 1095 / 120);
});

test('restated annual and same-report cumulative values build a comparable trailing year', () => {
  const result = value(interim, { annual });
  assert.equal(result.periods.trailing, '2025/12 + 2026/09 − 2025/09');
  assert.equal(result.basis.factor, 2);
  assert.equal(result.profit.value, 220);
  assert.equal(result.ebitda, 275);
});

test('missing or inconsistent purchasing power blocks trailing ratios only', () => {
  const latest = { ...interim, annualAnchors: [60, 300, 1000, 1000, 1500] };
  for (const result of [value(latest, { annual }), value(interim), value(interim, { annual: {
    ...annual, source: { ...annual.source, scope: 'solo' },
  } })]) {
    assert.equal(result.basis, null);
    assert.equal(result.multiples.pe.status, 'unavailable');
    assert.equal(result.multiples.evEbitda.status, 'unavailable');
    assert.equal(result.multiples.pb.value, 2);
  }
  const restatementConflict = value({ ...interim, annualBalanceProfit: 310 }, { annual });
  assert.equal(restatementConflict.multiples.pe.status, 'unavailable');
});

test('capital must match the price session and total capital cannot price multiple share classes', () => {
  const cases = [
    [{ marketCheck: { ...marketCheck, shares: 99 } }, /sermayesi uyuşmuyor/],
    [{ marketCheck: { ...marketCheck, date: '2026-12-01' } }, /güvenilmedi/],
    [{ marketCheck: null }, /sermaye verisi döndürmedi/],
    [{ price: { ...price, sourceId: 'adjusted' } }, /Ham BIST/],
    [{ price: { ...price, otherShareClass: true } }, /birden fazla pay sırası/],
  ];
  for (const [overrides, reason] of cases) {
    const result = value(annual, overrides);
    assert.equal(result.marketCap, null);
    for (const item of Object.values(result.multiples)) {
      assert.equal(item.status, 'unavailable');
      assert.equal(item.value, null);
      assert.match(item.reason, reason);
    }
  }
});

test('nonpositive denominators, missing items and financial institutions have separate statuses', () => {
  const result = value({ ...annual, equity: 0, current: { profit: -2, operatingProfit: -20, depreciation: 20 } });
  for (const item of Object.values(result.multiples)) assert.equal(item.status, 'not-meaningful');
  const missing = value({ ...annual, currentMaturities: null, current: { profit: 0, operatingProfit: null, depreciation: 20 } });
  assert.equal(missing.debt.net, null);
  assert.equal(missing.multiples.evEbitda.status, 'unavailable');
  assert.equal(missing.multiples.pe.status, 'not-meaningful');
  const financial = value(annual, { financial: isFinancialCompany({ name: 'İş Yatırım Menkul Değerler A.Ş.' }) });
  assert.equal(financial.multiples.evEbitda.status, 'not-applicable');
  assert.equal(financial.multiples.pb.value, 2);
});

test('KAP parsing checks unit, scope and cumulative date instead of positional columns', () => {
  const report = { id: 1, year: 2026, quarter: 3 };
  const profit = ['ifrs-full_ProfitLoss', 'Net Dönem Kârı'];
  const statement = {
    title: 'Kar veya Zarar Tablosu',
    headings: ['Cari Dönem 3 Aylık 01.07.2026 - 30.09.2026', 'Önceki Dönem 01.01.2025 - 30.09.2025', 'Cari Dönem 01.01.2026 - 30.09.2026'],
    rows: [{ code: profit[0], label: profit[1], values: ['7', '22', '31'] }],
  };
  const data = { scope: 'Konsolide Olmayan', unit: '1.000 TL', statements: [statement] };
  const parsed = readReportFinancials(report, data);
  assert.equal(parsed.current.profit, 31_000);
  assert.equal(parsed.previous.profit, 22_000);
  assert.equal(readReportFinancials(report, { ...data, scope: 'Konsolide' }).current.profit, null);
  assert.equal(readReportFinancials(report, { ...data, unit: 'USD' }).current, undefined);
});

test('the endpoint reads BIST, HisseTekil and KAP excerpts for a new listing, industrial and bank', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-03T12:00:00+03:00') });
  const bulletin = zipSync({ 'bulletin.csv': strToU8(fixture.bulletin.join('\n')) });
  const transport = async (address, options) => {
    const url = new URL(address);
    if (url.pathname.endsWith('/items/IGS/A')) return Response.json(fixture.companies);
    if (url.pathname.endsWith('/byCriteria')) {
      const { fromDate, toDate, mkkMemberOidList: [companyId] } = JSON.parse(options.body);
      const company = fixture.companies.find(row => row.mkkMemberOid === companyId);
      const symbol = company.stockCode.split(',')[0];
      return Response.json(fixture.filings[symbol].filter(report => {
        const published = report.publishDate.slice(0, 10).split('.').reverse().join('-');
        return published >= fromDate && published <= toDate;
      }));
    }
    if (url.pathname.startsWith('/tr/Bildirim/')) {
      return new Response(fixture.tables[url.pathname.split('/').at(-1)].join('\n'));
    }
    if (url.pathname.endsWith('/HisseTekil')) {
      assert.equal(url.searchParams.get('startdate'), '22-11-2026');
      assert.equal(url.searchParams.get('enddate'), '02-12-2026');
      return Response.json(fixture.providers[url.searchParams.get('hisse')]);
    }
    if (url.pathname.endsWith('thb202612021.zip')) return new Response(bulletin);
    if (url.pathname.endsWith('.zip')) return new Response(null, { status: 404 });
    throw new Error('Beklenmeyen istek ' + address);
  };
  const api = createApi({ transport, getKey: () => '' });
  const cases = [
    ['MEYSU', 101, 102, 12, 100_000_000, 1_200_000_000, 240_000_000, 735_000_000, 127_500_000, 408_000_000, 5, 1.63265306122449, 3.2536764705882355],
    ['ASELS', 103, 104, 24, 200_000_000, 4_800_000_000, 240_000_000, 735_000_000, 142_500_000, 408_000_000, 20, 6.530612244897959, 12.113970588235293],
    ['GARAN', 106, 108, 36, 300_000_000, 10_800_000_000, 140_000_000, 735_000_000, null, null, 77.14285714285714, 14.693877551020408, null],
  ];
  for (const [symbol, latestId, annualId, close, shares, cap, profit, equity, netDebt, ebitda, pe, pb, evEbitda] of cases) {
    const result = await api(new URL(`http://localhost/api/stocks/${symbol}/multiples`));
    assert.equal(result.reports.latest.id, latestId, symbol);
    assert.equal(result.reports.annual.id, annualId, symbol);
    assert.equal(result.periods.trailing, '2025/12 + 2026/09 − 2025/09');
    assert.equal(result.price.date, '2026-12-02');
    assert.equal(result.price.close, close);
    assert.equal(result.shares, shares);
    assert.equal(result.marketCap, cap);
    assert.equal(result.profit.value, profit);
    assert.equal(result.equity, equity);
    closeTo(result.multiples.pe.value, pe);
    closeTo(result.multiples.pb.value, pb);
    if (symbol === 'GARAN') {
      assert.equal(result.basis.method, 'nominal');
      assert.equal(result.debt, null);
      assert.equal(result.ebitda, null);
      assert.equal(result.multiples.evEbitda.status, 'not-applicable');
    } else {
      assert.equal(result.debt.net, netDebt);
      closeTo(result.ebitda, ebitda, 0.5);
      closeTo(result.multiples.evEbitda.value, evEbitda);
    }
  }
});

test('a treasury-backed capital gap uses the İş Yatırım outstanding count only when all checks agree', () => {
  const cases = JSON.parse(readFileSync(new URL('./fixtures/multiples-capital-cases.json', import.meta.url), 'utf8'));
  const enkai = cases.ENKAI;
  const latest = { ...annual, shares: enkai.kapShares, treasuryValue: enkai.treasuryValue };
  const accepted = calculateMultiples({ price: enkai.price, marketCheck: enkai.marketCheck, latest, annual });
  assert.equal(accepted.shareBasis, 'isyatirim-outstanding');
  assert.equal(accepted.outstandingShares, 100_000_000);
  assert.equal(accepted.shares, enkai.kapShares);
  assert.equal(accepted.marketCap, 2_400_000_000);
  assert.match(accepted.shareNote, /geri alınmış/);
  assert.equal(accepted.multiples.pe.status, 'available');

  const noTreasury = calculateMultiples({ price: enkai.price, marketCheck: enkai.marketCheck, latest: { ...latest, treasuryValue: 0 }, annual });
  assert.equal(noTreasury.marketCap, null);
  assert.equal(noTreasury.multiples.pe.reason, 'KAP ve İş Yatırım sermayesi uyuşmuyor.');

  const wideGap = calculateMultiples({ price: enkai.price, marketCheck: { ...enkai.marketCheck, shares: 80_000_000, marketCap: 1_920_000_000 }, latest, annual });
  assert.equal(wideGap.marketCap, null);

  const inconsistentPd = calculateMultiples({ price: enkai.price, marketCheck: { ...enkai.marketCheck, marketCap: 3_200_000_000 }, latest, annual });
  assert.equal(inconsistentPd.marketCap, null);

  const higherIs = calculateMultiples({ price: enkai.price, marketCheck: { ...enkai.marketCheck, shares: 110_000_000, marketCap: 2_640_000_000 }, latest, annual });
  assert.equal(higherIs.marketCap, null);
});

test('a rounding-sized capital gap keeps the KAP count and does not change the market cap', () => {
  const tupras = JSON.parse(readFileSync(new URL('./fixtures/multiples-capital-cases.json', import.meta.url), 'utf8')).TUPRS;
  const result = calculateMultiples({
    price: tupras.price, marketCheck: tupras.marketCheck, latest: { ...annual, shares: tupras.kapShares }, annual,
  });
  assert.equal(result.shareBasis, 'kap');
  assert.equal(result.shareNote, null);
  assert.equal(result.marketCap, Math.round(17.5 * 80_000_000 * 100) / 100);
});

test('an older İş Yatırım row is accepted for the share count only when no split could sit in between', () => {
  const stale = { date: '2026-12-01', shares: 100, marketCap: 1000, close: 10, factor: 1 };
  const ok = value(annual, { marketCheck: stale });
  assert.equal(ok.shareBasis, 'kap');
  assert.equal(ok.marketCap, 1000);
  assert.match(ok.shareNote, /İş Yatırım 1\.12\.2026 verisiyle doğrulandı/);
  assert.equal(value(annual).shareNote, null);
  const rejected = [
    { ...stale, date: '2026-11-20' }, // older than 10 days
    { ...stale, factor: 0.5 }, // adjustment factor shows a later corporate action
    { ...stale, close: 20 }, // bulletin close far from the row's close: split or bonus issue
    { ...stale, close: undefined, marketCap: undefined },
  ];
  for (const check of rejected) {
    const result = value(annual, { marketCheck: check });
    assert.equal(result.marketCap, null);
    assert.match(result.multiples.pb.reason, /güvenilmedi/);
  }
});

test('the treasury check uses the İş Yatırım row close, so an older row still matches its own market cap', () => {
  const enkai = JSON.parse(readFileSync(new URL('./fixtures/multiples-capital-cases.json', import.meta.url), 'utf8')).ENKAI_STALE;
  const latest = { ...annual, shares: enkai.kapShares, treasuryValue: enkai.treasuryValue };
  const accepted = calculateMultiples({ price: enkai.price, marketCheck: enkai.marketCheck, latest, annual });
  assert.equal(accepted.shareBasis, 'isyatirim-outstanding');
  assert.equal(accepted.marketCap, Math.round(enkai.price.close * 100_000_000 * 100) / 100);
  assert.match(accepted.shareNote, /2\.12\.2026/);
  const inconsistent = calculateMultiples({ price: enkai.price, marketCheck: { ...enkai.marketCheck, marketCap: 3_200_000_000 }, latest, annual });
  assert.equal(inconsistent.marketCap, null);
});

test('the endpoint falls back to the newest İş Yatırım row when the bulletin day is not published yet', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-03T22:00:00+03:00') });
  const bulletin = zipSync({ 'bulletin.csv': strToU8(fixture.bulletin.join('\n')) });
  let queried = null;
  const transport = async (address, options) => {
    const url = new URL(address);
    if (url.pathname.endsWith('/items/IGS/A')) return Response.json(fixture.companies);
    if (url.pathname.endsWith('/byCriteria')) {
      const { fromDate, toDate, mkkMemberOidList: [companyId] } = JSON.parse(options.body);
      const company = fixture.companies.find(row => row.mkkMemberOid === companyId);
      return Response.json(fixture.filings[company.stockCode.split(',')[0]].filter(report => {
        const published = report.publishDate.slice(0, 10).split('.').reverse().join('-');
        return published >= fromDate && published <= toDate;
      }));
    }
    if (url.pathname.startsWith('/tr/Bildirim/')) return new Response(fixture.tables[url.pathname.split('/').at(-1)].join('\n'));
    if (url.pathname.endsWith('/HisseTekil')) {
      queried = url.searchParams.get('enddate');
      const row = fixture.providers[url.searchParams.get('hisse')].value[0];
      return Response.json({ ok: true, value: [row] });
    }
    if (url.pathname.endsWith('thb202612021.zip')) return new Response(bulletin);
    if (url.pathname.endsWith('.zip')) return new Response(null, { status: 404 });
    throw new Error('Beklenmeyen istek ' + address);
  };
  const api = createApi({ transport, getKey: () => '' });
  const result = await api(new URL('http://localhost/api/stocks/MEYSU/multiples'));
  assert.equal(result.price.date, '2026-12-02');
  assert.equal(result.marketCheck.date, '2026-12-02');
  assert.equal(result.multiples.pe.status, 'available');
  assert.equal(queried, '02-12-2026');
});

test('İş Yatırım capital with kuruş (SISE: 90.000.056,17) is rounded to a whole share count and matches KAP within rounding', () => {
  const sise = { price: { date: '2026-12-02', close: 13, sourceId: 'bist-official-daily-bulletin' },
    marketCheck: { date: '2026-12-02', shares: 90000056.17, marketCap: 1170000730.21, close: 13, factor: 1 } };
  const result = calculateMultiples({ ...sise, latest: { ...annual, shares: 90000000 }, annual });
  assert.equal(result.shareBasis, 'kap');
  assert.equal(result.marketCap, 13 * 90000000);
  assert.equal(result.multiples.pb.status, 'available');
});

test('a group with finance-sector gross profit gets no EV/EBITDA but keeps P/E and P/B', () => {
  const result = value({ ...annual, financeSector: true });
  assert.equal(result.multiples.evEbitda.status, 'not-applicable');
  assert.match(result.multiples.evEbitda.reason, /Finans sektörü/);
  assert.equal(result.multiples.pe.value, 10);
  assert.equal(value({ ...annual, financeSector: false }).multiples.evEbitda.status, 'available');
});

test('holding-type KAP statements (tbl_holding_role_*) are read like general ones and flag finance-sector profit', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-03T12:00:00+03:00') });
  const bulletin = zipSync({ 'bulletin.csv': strToU8(fixture.bulletin.join('\n')) });
  const holdingTables = id => fixture.tables[id].join('\n').replaceAll('tbl_general_role_', 'tbl_holding_role_');
  const transport = async (address, options) => {
    const url = new URL(address);
    if (url.pathname.endsWith('/items/IGS/A')) return Response.json(fixture.companies);
    if (url.pathname.endsWith('/byCriteria')) {
      const { fromDate, toDate, mkkMemberOidList: [companyId] } = JSON.parse(options.body);
      const company = fixture.companies.find(row => row.mkkMemberOid === companyId);
      return Response.json(fixture.filings[company.stockCode.split(',')[0]].filter(report => {
        const published = report.publishDate.slice(0, 10).split('.').reverse().join('-');
        return published >= fromDate && published <= toDate;
      }));
    }
    if (url.pathname.startsWith('/tr/Bildirim/')) return new Response(holdingTables(url.pathname.split('/').at(-1)));
    if (url.pathname.endsWith('/HisseTekil')) return Response.json(fixture.providers[url.searchParams.get('hisse')]);
    if (url.pathname.endsWith('thb202612021.zip')) return new Response(bulletin);
    if (url.pathname.endsWith('.zip')) return new Response(null, { status: 404 });
    throw new Error('Beklenmeyen istek ' + address);
  };
  const api = createApi({ transport, getKey: () => '' });
  const result = await api(new URL('http://localhost/api/stocks/MEYSU/multiples'));
  assert.equal(result.shares, 100_000_000);
  assert.equal(result.multiples.pe.status, 'available');
  closeTo(result.multiples.pe.value, 5);
  assert.equal(result.multiples.evEbitda.status, 'available');
});
