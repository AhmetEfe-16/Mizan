import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { createApi } from '../data.js';
import { readReportFinancials } from '../multiples.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/multiples-taxonomy.json', import.meta.url), 'utf8'));
const sources = JSON.parse(readFileSync(new URL('./fixtures/multiples-sources.json', import.meta.url), 'utf8'));

async function offline(symbol, transform = html => html) {
  const reports = fixture.cases[symbol];
  // Synthetic, mutually consistent quote/capital inputs isolate KAP parsing from market providers.
  const shares = { ALBRK: 400_000_000, ANSGR: 500_000_000, TCELL: 600_000_000, SAHOL: 700_000_000 }[symbol];
  const row = sources.bulletin[3].replaceAll('MEYSU', symbol);
  const bulletin = zipSync({ 'bulletin.csv': strToU8([sources.bulletin[0], row].join('\n')) });
  const calls = [];
  const api = createApi({ now: () => Date.parse('2026-12-03T09:00:00Z'), getKey: () => '', transport: async (address, options) => {
    const url = new URL(address); calls.push(url.pathname);
    if (url.pathname.endsWith('/items/IGS/A')) return Response.json([{
      stockCode: symbol, mkkMemberOid: 'fixture', payIslemDurumu: '1',
      kapMemberTitle: 'Taksonomi Test A.Ş.', financialType: 'SIR',
    }]);
    if (url.pathname.endsWith('/byCriteria')) {
      const { fromDate, toDate } = JSON.parse(options.body);
      return Response.json(reports.filter(({ report }) => report.time.slice(0, 10) >= fromDate && report.time.slice(0, 10) <= toDate)
        .map(({ report }) => ({ disclosureIndex: report.id, subject: 'Finansal Rapor', disclosureType: 'FR',
          publishDate: report.time.slice(0, 10).split('-').reverse().join('.') + ' 19:00:00',
          year: report.year, period: report.quarter, stockCodes: symbol })));
    }
    if (url.pathname.startsWith('/tr/Bildirim/')) {
      const entry = reports.find(({ report }) => String(report.id) === url.pathname.split('/').at(-1));
      assert.ok(entry, address); return new Response(transform(entry.html));
    }
    if (url.pathname.endsWith('/HisseTekil')) return Response.json({ ok: true, value: [{
      HGDG_TARIH: '02-12-2026', HGDG_HS_KODU: symbol, SERMAYE: shares,
      HGDG_KAPANIS: 12, HGDG_AOF: 12, PIYASA_DEGERI: shares * 12,
    }] });
    if (url.pathname.endsWith('thb202612021.zip')) return new Response(bulletin);
    if (url.pathname.endsWith('.zip')) return new Response(null, { status: 404 });
    throw new Error('Unexpected offline request ' + address);
  } });
  const result = await api(new URL(`http://fixture/api/stocks/${symbol}/multiples`));
  assert.equal(calls.filter(path => path.startsWith('/tr/Bildirim/')).length, 2);
  return result;
}

for (const [symbol, equity, profit] of [
  ['ALBRK', 750_000_000, 140_000_000],
  ['ANSGR', 735_000_000, 240_000_000],
]) test(`${symbol}: synthetic sector-role HTML reads capital, total columns, equity and trailing profit without company classification`, async () => {
  const result = await offline(symbol);
  assert.equal(result.shares, symbol === 'ALBRK' ? 400_000_000 : 500_000_000);
  assert.equal(result.equity, equity);
  assert.equal(result.profit.value, profit);
  assert.equal(result.multiples.pe.status, 'available');
  assert.equal(result.multiples.pb.status, 'available');
  assert.equal(result.multiples.evEbitda.status, 'not-applicable');
});

test('TCELL: synthetic holding-role HTML with a small finance business still calculates EV/EBITDA', async () => {
  const result = await offline('TCELL');
  assert.equal(result.multiples.evEbitda.status, 'available', JSON.stringify(result));
  assert.ok(result.ebitda > 0);
  assert.equal(result.multiples.pe.status, 'available');
  assert.equal(result.multiples.pb.status, 'available');
});

test('SAHOL: synthetic holding-role HTML dominated by finance remains excluded', async () => {
  const result = await offline('SAHOL');
  assert.equal(result.multiples.evEbitda.status, 'not-applicable');
  assert.equal(result.multiples.pe.status, 'available');
  assert.equal(result.multiples.pb.status, 'available');
});

test('other sector role names are parsed by dated statement structure and taxonomy codes', async () => {
  const result = await offline('ANSGR', html => html.replaceAll('tbl_insurance_role_', 'tbl_other-sector_role_'));
  assert.equal(result.shares, 500_000_000);
  assert.equal(result.equity, 735_000_000);
  assert.equal(result.multiples.pe.status, 'available');
});

function finance(finance, gross) {
  const rows = [{ code: 'kap-fr_GrossProfitLossFromFinanceSectorOperations', values: [String(finance)] }];
  if (gross !== undefined) rows.push({ code: 'ifrs-full_GrossProfit', values: [String(gross)] });
  return readReportFinancials({ id: 1, year: 2025, quarter: 4 }, { unit: 'TL', scope: 'Konsolide', statements: [{
    title: 'Kar veya Zarar Tablosu', headings: ['Cari Dönem 01.01.2025 - 31.12.2025'], rows,
  }] });
}

test('finance dominance uses the inclusive majority threshold, including material losses', () => {
  assert.equal(finance(49, 100).financeSector, false);
  assert.equal(finance(50, 100).financeSector, true);
  assert.equal(finance(51, 100).financeSector, true);
  assert.equal(finance(-49, 100).financeSector, false);
  assert.equal(finance(-50, 100).financeSector, true);
  assert.equal(finance(0, 100).financeSector, false);
  assert.equal(finance(50, 100).financeShare, 0.5);
});

test('missing, invalid or nonpositive total gross profit cannot prove finance is incidental', () => {
  for (const gross of [undefined, '', 'invalid', 0, -100]) assert.equal(finance(1, gross).financeSector, true);
  assert.equal(finance(0, undefined).financeSector, false);
});

