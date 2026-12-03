const periodMonths = ['03', '06', '09', '12'];
const monthEnds = ['31', '30', '30', '31'];
const positive = value => Number.isFinite(value) && value > 0;
const subtract = (a, b) => Number.isFinite(a) && Number.isFinite(b) ? a - b : null;
const add = (...values) => values.every(Number.isFinite) ? values.reduce((sum, value) => sum + value, 0) : null;
const endOfPeriod = ({ year, quarter }) => `${monthEnds[quarter - 1]}.${periodMonths[quarter - 1]}.${year}`;
const periodLabel = ({ year, quarter }) => `${year}/${periodMonths[quarter - 1]}`;

function normalize(value) {
  return String(value ?? '').toLocaleLowerCase('tr-TR').normalize('NFD').replace(/\p{M}/gu, '').replace(/ı/g, 'i').trim();
}

function multiplier(unit) {
  return { tl: 1, 'bin tl': 1000, '1.000 tl': 1000, 'milyon tl': 1_000_000, '1.000.000 tl': 1_000_000 }[normalize(unit)];
}

function amount(value, scale) {
  const text = String(value ?? '').trim();
  if (!/^-?(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d+)?$/.test(text)) return null;
  const result = Number(text.replaceAll('.', '').replace(',', '.')) * scale;
  return Number.isFinite(result) ? result : null;
}

function rowAmount(table, index, scale, codes, blankIsZero = false) {
  if (index < 0) return null;
  const rows = table?.rows.filter(row => codes.includes(row.code.split('|')[0].split('_').at(-1))) ?? [];
  if (!rows.length) return null;
  const values = rows.map(row => {
    const value = row.values[index];
    return blankIsZero && value === '' ? 0 : amount(value, scale);
  });
  return values.every(value => value === values[0]) ? values[0] : null;
}

function statementColumn(table, report, previous, balance) {
  const period = previous ? 'onceki donem' : 'cari donem';
  const year = report.year - (previous ? 1 : 0);
  const dates = balance
    ? [previous ? `31.12.${year}` : endOfPeriod(report)]
    : [`01.01.${year}`, endOfPeriod({ ...report, year })];
  const expected = period + ' ' + dates.join(' - ');
  return table?.headings.findIndex(heading => normalize(heading) === expected) ?? -1;
}

export function readReportFinancials(report, { statements, unit, scope, bank = false, financialInstitution = false }) {
  const scale = multiplier(unit);
  const kind = { konsolide: 'consolidated', 'konsolide olmayan': 'solo', solo: 'solo' }[normalize(scope)];
  const source = { id: report.id, publishedAt: report.time, period: periodLabel(report), scope: kind, unit };
  if (!scale || !kind) return { source, bank, financialInstitution };

  const balance = statements.find(table => /^(finansal durum tablosu|bilanco)/.test(normalize(table.title)));
  const income = statements.find(table => /^(kar veya zarar|kar zarar|gelir tablosu)/.test(normalize(table.title)));
  const cashFlow = statements.find(table => /^nakit akis tablosu/.test(normalize(table.title)));
  const item = (table, previous, isBalance, codes, blankIsZero) =>
    rowAmount(table, statementColumn(table, report, previous, isBalance), scale, codes, blankIsZero);
  const bs = (codes, previous = false, blankIsZero = false) => item(balance, previous, true, codes, blankIsZero);
  const incomeFor = previous => {
    const profit = item(income, previous, false, ['ProfitLossAttributableToOwnersOfParent']);
    return {
      profit: profit ?? (kind === 'solo' ? item(income, previous, false, ['ProfitLoss']) : null),
      operatingProfit: item(income, previous, false, ['ProfitLossFromOperatingActivities']),
      depreciation: item(cashFlow, previous, false, ['AdjustmentsForDepreciationAndAmortisationExpense']),
    };
  };
  const anchorCodes = ['CashAndCashEquivalents', 'PropertyPlantAndEquipment', 'Assets', 'Liabilities', 'Equity'];
  const anchors = previous => anchorCodes.map(code => bs([code], previous));
  const totalEquity = bs(['Equity']);
  const minorities = bs(['NoncontrollingInterests']);
  const equity = bs(['EquityAttributableToOwnersOfParent']) ??
    (kind === 'solo' ? totalEquity : subtract(totalEquity, minorities));
  const current = incomeFor(false);
  const balanceProfit = bs(['CurrentPeriodNetProfitOrLossClassifiedInEquity']);
  const financeGrossProfit = item(income, false, false, ['GrossProfitLossFromFinanceSectorOperations']);
  const grossProfit = item(income, false, false, ['GrossProfit']);
  const financeShare = positive(grossProfit) && Number.isFinite(financeGrossProfit)
    ? Math.abs(financeGrossProfit) / grossProfit : null;

  return {
    source, scale, bank, financialInstitution,
    // Policy: finance must contribute at least half of cumulative gross profit to dominate a group.
    // Absolute finance profit also catches material finance losses. Without a positive total,
    // a nonzero finance line remains excluded: its relative importance cannot be established.
    financeGrossProfit, grossProfit, financeShare,
    financeSector: Number.isFinite(financeGrossProfit) && financeGrossProfit !== 0 &&
      (financeShare === null || financeShare >= 0.5),
    current, previous: incomeFor(true),
    shares: bs(['IssuedCapital', 'PaidInCapital']),
    // Book value of treasury shares (negative in KAP). Non-zero means issued capital and
    // outstanding shares can differ; it does not give a share count.
    treasuryValue: bs(['TreasuryShares']),
    equity, totalEquity, minorities,
    shortDebt: bs(['CurrentBorowings', 'ShorttermBorrowings'], false, true),
    currentMaturities: bs(['CurrentPortionOfNoncurrentBorrowings'], false, true),
    longDebt: bs(['LongtermBorrowings'], false, true),
    cash: bs(['CashAndCashEquivalents']),
    currentInvestments: bs(['CurrentFinancialInvestments'], false, true),
    longInvestments: bs(['NoncurrentFinancialInvestments'], false, true),
    anchors: anchors(false), annualAnchors: anchors(true),
    annualBalanceProfit: current.profit === balanceProfit
      ? bs(['CurrentPeriodNetProfitOrLossClassifiedInEquity'], true) : null,
  };
}

function annualBasis(latest, annual) {
  if (!annual?.scale || !latest.scale || annual.source.scope !== latest.source.scope) return null;
  const pairs = annual.anchors.map((base, index) => [base, latest.annualAnchors[index]])
    .filter(pair => pair.every(positive));
  // Require agreement across cash and two other balance-sheet lines. Some lines can be
  // reclassified in the interim report. Use the largest agreeing line for precision.
  const agrees = (factor, [base, comparison]) =>
    Math.abs(base * factor - comparison) <= (annual.scale * factor + latest.scale) / 2 + comparison / 1_000_000;
  const cash = [annual.anchors[0], latest.annualAnchors[0]];
  if (!cash.every(positive)) return null;
  if (agrees(1, cash) && pairs.filter(pair => agrees(1, pair)).length >= 3) return { factor: 1, method: 'nominal' };
  const candidates = pairs.map(([base, comparison]) => ({ base, factor: comparison / base }))
    .filter(({ factor }) => positive(factor) && agrees(factor, cash) && pairs.filter(pair => agrees(factor, pair)).length >= 3);
  if (!candidates.length || candidates.some(({ factor }) => Math.abs(factor / candidates[0].factor - 1) > 0.000002)) return null;
  candidates.sort((a, b) => b.base - a.base);
  return { factor: candidates[0].factor, method: 'comparative-balance-sheet' };
}

export function isFinancialCompany({ name, financialType }) {
  return ['BNK', 'KTL', 'SIG', 'FFF', 'GYO', 'GSYO', 'YO'].includes(financialType) ||
    /\b(banka(?:si)?|bankacilik|katilim bankasi|sigorta|faktoring|finansal kiralama|finansman|menkul degerler|varlik yonetim|portfoy yonetim|yatirim ortakligi)\b/
      .test(normalize(name));
}

function ratio(numerator, denominator, reason, missing, nonpositive) {
  if (reason) return { value: null, status: 'unavailable', reason };
  if (!Number.isFinite(denominator)) return { value: null, status: 'unavailable', reason: missing };
  if (denominator <= 0) return { value: null, status: 'not-meaningful', reason: nonpositive };
  return { value: numerator / denominator, status: 'available' };
}

export function calculateMultiples({ price = null, marketCheck = null, latest, annual, financial = false }) {
  const shares = latest?.shares ?? null;
  const priceValid = price?.sourceId === 'bist-official-daily-bulletin' && positive(price.close) && price.date;
  const sharesValid = Number.isSafeInteger(shares) && shares > 0;
  // The share count does not change day to day, so an İş Yatırım row up to 10 days older than the
  // bulletin is accepted (the provider publishes a session's row after the bulletin). An older row
  // is not trusted if a split or bonus issue could sit in between: the row's adjustment factor
  // (adjusted close / raw close) must be 1 and the bulletin close must be within 20% below to
  // 25% above the row's own close (BIST's daily limit is 10%).
  const ageDays = marketCheck?.date && price?.date ? (Date.parse(price.date) - Date.parse(marketCheck.date)) / 86_400_000 : NaN;
  const sameSession = marketCheck?.date === price?.date;
  const priceRatio = price?.close / marketCheck?.close;
  const staleOk = Number.isInteger(ageDays) && ageDays > 0 && ageDays <= 10 &&
    (marketCheck.factor == null || Math.abs(marketCheck.factor - 1) < 1e-6) &&
    positive(marketCheck.close) && priceRatio >= 0.8 && priceRatio <= 1.25;
  // İş Yatırım's SERMAYE is a nominal capital in TL and can carry kuruş (3.063.214.056,17). A share
  // count is a whole number, so a finite positive value is rounded before the integer check.
  const checkedShares = (sameSession || staleOk) && positive(marketCheck?.shares) ? Math.round(marketCheck.shares) : null;
  const checkClose = positive(marketCheck?.close) ? marketCheck.close : sameSession ? price?.close : null;
  const checkedValid = priceValid && sharesValid && Number.isSafeInteger(checkedShares) && checkedShares > 0;
  // KAP's issued capital is a nominal figure. A rounding-sized gap is not a real difference.
  const roundingGap = checkedValid && Math.abs(shares - checkedShares) <= shares * 0.000001;
  // Outstanding shares = issued capital minus treasury shares. A non-zero treasury line in the
  // KAP balance sheet, an İş Yatırım count below issued capital by at most 5%, and an İş Yatırım
  // market cap that equals its own price × count (within 1%) explain the gap. The treasury
  // share count is not in the filing, so this is inferred and the source is returned.
  const treasuryGap = checkedValid && !roundingGap && checkedShares < shares &&
    (shares - checkedShares) <= shares * 0.05 &&
    Number.isFinite(latest?.treasuryValue) && latest.treasuryValue !== 0 &&
    positive(checkClose) && Number.isFinite(marketCheck?.marketCap) &&
    Math.abs(marketCheck.marketCap - checkClose * checkedShares) <= checkClose * checkedShares * 0.01;
  const shareBasis = !checkedValid ? null : roundingGap ? 'kap' : treasuryGap ? 'isyatirim-outstanding' : null;
  const outstandingShares = shareBasis === 'isyatirim-outstanding' ? checkedShares : shares;
  const dateText = value => value.split('-').reverse().map(Number).join('.');
  const shareNote = [
    shareBasis === 'isyatirim-outstanding'
      ? 'Piyasa değeri İş Yatırım pay sayısıyla hesaplandı. KAP ödenmiş sermayesi geri alınmış payları da içeriyor olabilir.' : null,
    shareBasis && !sameSession
      ? `Pay adedi İş Yatırım ${dateText(marketCheck.date)} verisiyle doğrulandı (bülten ${dateText(price.date)}).` : null,
  ].filter(Boolean).join(' ') || null;
  const shareReason = !sharesValid ? 'KAP ödenmiş/çıkarılmış sermayesi doğrulanamadı.' :
    !priceValid ? null : !Number.isSafeInteger(checkedShares) || checkedShares <= 0 ?
      (!marketCheck?.date ? 'İş Yatırım sermaye verisi döndürmedi.' : !sameSession && !staleOk
        ? 'İş Yatırım sermaye verisi bülten tarihinden çok eski veya bölünme/bedelsiz olasılığı nedeniyle güvenilmedi.'
        : 'İş Yatırım pay sayısı geçersiz.') : shareBasis === null ?
        'KAP ve İş Yatırım sermayesi uyuşmuyor.' : null;
  const marketReason = !priceValid ? 'Ham BIST bülten kapanışı doğrulanamadı.' :
    price.otherShareClass ? 'Bültende birden fazla pay sırası var. Toplam şirket sermayesi bu sıraya atanamaz.' : shareReason;
  const marketCap = marketReason ? null : Math.round(price.close * outstandingShares * 100) / 100;
  const annualOnly = latest?.source.period.endsWith('/12');
  const priorPeriod = latest?.source.period.replace(/^\d{4}/, year => String(Number(year) - 1));
  const expectedAnnual = priorPeriod?.replace(/\/\d{2}$/, '/12');
  const basis = annualOnly ? { factor: 1, method: 'annual' } :
    latest?.scale && annual?.source.period === expectedAnnual ? annualBasis(latest, annual) : null;
  const ttm = field => {
    const current = latest?.current?.[field] ?? null;
    if (annualOnly) return { current, annual: current, previous: null, value: current };
    const previous = latest?.previous?.[field] ?? null;
    const originalAnnual = annual?.current?.[field] ?? null;
    let comparable = basis && Number.isFinite(originalAnnual) ? originalAnnual * basis.factor : null;
    if (field === 'profit' && basis?.method === 'comparative-balance-sheet' && Number.isFinite(latest.annualBalanceProfit)) {
      const reported = latest.annualBalanceProfit;
      const tolerance = annual.scale + latest.scale + Math.abs(reported) / 1_000_000;
      comparable = comparable !== null && Math.abs(comparable - reported) <= tolerance ? reported : null;
    }
    return { current, annual: comparable, originalAnnual, previous, value: add(comparable, subtract(current, previous)) };
  };

  const profit = ttm('profit');
  const financeGroup = latest?.financeSector === true;
  const applicable = !(financial || latest?.bank || latest?.financialInstitution || financeGroup);
  const operatingProfit = applicable ? ttm('operatingProfit') : null;
  const depreciation = applicable ? ttm('depreciation') : null;
  const ebitda = add(operatingProfit?.value, depreciation?.value);
  const equity = latest?.equity ?? null;
  const debt = applicable && latest?.scale ? {
    short: latest.shortDebt, currentMaturities: latest.currentMaturities, long: latest.longDebt,
    cash: latest.cash, currentInvestments: latest.currentInvestments, longInvestments: latest.longInvestments,
  } : null;
  const netDebt = debt ? subtract(add(debt.short, debt.currentMaturities, debt.long), debt.cash) : null;
  if (debt) debt.net = netDebt;
  const enterpriseValue = add(marketCap, netDebt);
  const basisReason = basis ? null : 'Yıllık rapor ile ara dönemin ortak satın alma gücü doğrulanamadı.';

  return {
    price, shares, outstandingShares, shareBasis, shareNote, marketCheck, marketCap, equity, debt, enterpriseValue,
    profit, operatingProfit, depreciation, ebitda,
    reports: { latest: latest?.source ?? null, annual: annualOnly ? null : annual?.source ?? null },
    basis,
    periods: latest ? {
      balance: latest.source.period,
      trailing: annualOnly ? latest.source.period : `${expectedAnnual} + ${latest.source.period} − ${priorPeriod}`,
    } : null,
    multiples: {
      pe: ratio(marketCap, profit.value, marketReason || basisReason, 'Ana ortaklığa ait son 12 aylık kâr kalemleri eksik.', 'Ana ortaklığın son 12 aylık kârı sıfır veya negatif.'),
      pb: ratio(marketCap, equity, marketReason, 'Ana ortaklığa ait özkaynak doğrulanamadı.', 'Ana ortaklığa ait özkaynak sıfır veya negatif.'),
      evEbitda: applicable ? ratio(enterpriseValue, ebitda, marketReason || basisReason ||
        (netDebt === null ? 'Finansal borç veya nakit kalemleri doğrulanamadı.' : null),
      'Son 12 aylık esas faaliyet kârı veya amortisman ve itfa eksik.', 'Son 12 aylık FAVÖK sıfır veya negatif.') :
        { value: null, status: 'not-applicable', reason: financeGroup && !financial && !latest?.bank && !latest?.financialInstitution
          ? 'Finans sektörü faaliyeti brüt kârın en az %50’sini oluşturan veya ağırlığı doğrulanamayan gruplarda uygulanmaz. Esas faaliyet kârı ve net borç farklı iş modellerini karıştırır.'
          : 'Bankalarda uygulanmaz. Diğer finansal kuruluşlar da kapsam dışıdır.' },
    },
  };
}
