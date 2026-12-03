import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createApi } from '../data.js';
import { companyNewsAliases, filterNews, missingPublisherScopes, newsRssUrl, parseNewsRss } from '../news.js';

const now = Date.parse('2026-12-03T10:15:00Z');
const day = 24 * 60 * 60_000;
const companies = {
  THYAO: 'TÜRK HAVA YOLLARI A.O.',
  ASELS: 'ASELSAN ELEKTRONİK SANAYİ VE TİCARET A.Ş.',
  GARAN: 'TÜRKİYE GARANTİ BANKASI A.Ş.',
  AKSEN: 'Aksa Enerji Üretim A.Ş.',
  SASA: 'SASA POLYESTER SANAYİ A.Ş.',
  MEYSU: 'MEYSU GIDA SANAYİ VE TİCARET A.Ş.',
};
const company = symbol => ({ symbol, name: companies[symbol] });
// Fixture publishers are fictional. This adapter binds them to the production
// allowlist solely at the test boundary, retaining every label/host policy check.
const fixturePublisherBindings = [
  [
    "https://yayin01.example",
    "https://www.aa.com.tr"
  ],
  [
    "https://yayin02.example",
    "https://www.haberturk.com"
  ],
  [
    "https://yayin03.example",
    "https://www.cnbce.com"
  ],
  [
    "https://yayin04.example",
    "https://paraanaliz.com"
  ],
  [
    "https://yayin05.example",
    "https://www.dunya.com"
  ],
  [
    "https://yayin06.example",
    "https://paratic.com"
  ],
  [
    "https://yayin07.example",
    "https://www.yenisafak.com"
  ],
  [
    "https://yayin08.example",
    "https://www.trthaber.com"
  ],
  [
    "https://yayin09.example",
    "https://www.defenceturk.net"
  ],
  [
    "https://yayin10.example",
    "https://www.sozcu.com.tr"
  ],
  [
    "https://yayin11.example",
    "https://tr.investing.com"
  ],
  [
    "https://yayin12.example",
    "http://mobil.hurriyet.com.tr"
  ],
  [
    "https://yayin13.example",
    "https://uzmanpara.milliyet.com.tr"
  ],
  [
    "https://yayin14.example",
    "https://www.ekonomim.com"
  ],
  [
    "https://yayin15.example",
    "https://www.bloomberght.com"
  ],
  [
    "https://yayin16.example",
    "https://www.afyonstarhaber.com"
  ],
  [
    "https://yayin17.example",
    "https://www.kayserihaber.com.tr"
  ],
  [
    "https://yayin18.example",
    "https://www.gidabulteni.com"
  ],
  [
    "https://yayin19.example",
    "https://www.kayseriolay.com"
  ],
  [
    "https://yayin20.example",
    "https://www.paramedya.com"
  ],
  [
    "https://yayin21.example",
    "https://www.forbes.com.tr"
  ],
  [
    "https://yayin22.example",
    "https://www.rudaw.net"
  ],
  [
    "https://yayin23.example",
    "https://bigpara.hurriyet.com.tr"
  ],
  [
    "https://yayin24.example",
    "https://tr.euronews.com"
  ],
  [
    "https://yayin25.example",
    "https://www.milliyet.com.tr"
  ],
  [
    "https://yayin26.example",
    "https://www.sabah.com.tr"
  ],
  [
    "https://yayin27.example",
    "https://www.hurriyet.com.tr"
  ],
  [
    "Kurgu Yayın 01",
    "Anadolu Ajansı"
  ],
  [
    "Kurgu Yayın 02",
    "Habertürk"
  ],
  [
    "Kurgu Yayın 03",
    "CNBC-e"
  ],
  [
    "Kurgu Yayın 04",
    "Para Analiz"
  ],
  [
    "Kurgu Yayın 05",
    "Dünya Gazetesi"
  ],
  [
    "Kurgu Yayın 06",
    "Paratic Haber"
  ],
  [
    "Kurgu Yayın 07",
    "Yeni Şafak"
  ],
  [
    "Kurgu Yayın 08",
    "TRT Haber"
  ],
  [
    "Kurgu Yayın 09",
    "Defence Turk"
  ],
  [
    "Kurgu Yayın 10",
    "Sözcü Gazetesi"
  ],
  [
    "Kurgu Yayın 11",
    "Investing.com Türkiye"
  ],
  [
    "Kurgu Yayın 12",
    "Hürriyet"
  ],
  [
    "Kurgu Yayın 13",
    "Uzmanpara"
  ],
  [
    "Kurgu Yayın 14",
    "Ekonomim"
  ],
  [
    "Kurgu Yayın 15",
    "Bloomberght"
  ],
  [
    "Kurgu Yayın 16",
    "Afyon Star Haber"
  ],
  [
    "Kurgu Yayın 17",
    "Kayseri Haber"
  ],
  [
    "Kurgu Yayın 18",
    "Gıda Bülteni"
  ],
  [
    "Kurgu Yayın 19",
    "Kayseri Olay Haber"
  ],
  [
    "Kurgu Yayın 20",
    "ParaMedya"
  ],
  [
    "Kurgu Yayın 21",
    "Forbes Türkiye"
  ],
  [
    "Kurgu Yayın 22",
    "Rudaw"
  ],
  [
    "Kurgu Yayın 23",
    "Bigpara"
  ],
  [
    "Kurgu Yayın 24",
    "Euronews.com"
  ],
  [
    "Kurgu Yayın 25",
    "Milliyet"
  ],
  [
    "Kurgu Yayın 26",
    "Dünya"
  ],
  [
    "Kurgu Yayın 27",
    "Bloomberg HT"
  ],
  [
    "Kurgu Yayın 28",
    "Sabah"
  ]
];
const fixture = symbol => {
  let xml = readFileSync(new URL('./fixtures/news-' + symbol + '.xml', import.meta.url), 'utf8');
  for (const [fictional, policyValue] of fixturePublisherBindings) xml = xml.replaceAll(fictional, policyValue);
  return xml;
};
const article = (title, extra = {}) => ({
  title, outlet: 'Ekonomim', sourceUrl: 'https://www.ekonomim.com',
  url: 'https://news.google.com/rss/articles/example', time: now - day, ...extra,
});

test('RSS parses CDATA, named and numeric entities, RFC822 dates and the final outlet suffix', () => {
  const rss = '<rss><channel><item>' +
    '<title><![CDATA[ASELSAN &amp; iş ortakları - fiyatı &lt; 10&nbsp;TL - CNBC-e]]></title>' +
    '<link>https://news.google.com/rss/articles/sample?x=1&amp;y=2</link>' +
    '<pubDate>Wed, 02 Dec 2026 18:00:00 +0300</pubDate>' +
    '<source url="https://www.cnbce.com">CNBC&#45;e</source></item>' +
    '<item><title>Aselsan - yeni dönem</title><source>CNBC-e</source></item></channel></rss>';
  const [first, second] = parseNewsRss(rss);
  assert.deepEqual(first, {
    title: 'ASELSAN & iş ortakları - fiyatı < 10 TL', outlet: 'CNBC-e',
    sourceUrl: 'https://www.cnbce.com', url: 'https://news.google.com/rss/articles/sample?x=1&y=2',
    time: Date.parse('2026-12-02T15:00:00Z'),
  });
  assert.equal(second.title, 'Aselsan - yeni dönem');
  assert.deepEqual(parseNewsRss('<rss><channel></channel></rss>'), []);
  assert.throws(() => parseNewsRss('<html><h1>Unavailable</h1></html>'), /RSS/);
});

test('company names are derived from KAP names and supplemented with known aliases', () => {
  assert.deepEqual(companyNewsAliases(company('SASA')), ['sasa polyester']);
  assert.deepEqual(companyNewsAliases(company('MEYSU')), ['meysu gıda']);
  assert.deepEqual(companyNewsAliases(company('ASELS')), ['Aselsan']);
  assert.deepEqual(companyNewsAliases(company('GARAN')), ['Garanti BBVA', 'Garanti Bankası']);
  const url = new URL(newsRssUrl(company('THYAO')));
  assert.equal(url.origin + url.pathname, 'https://news.google.com/rss/search');
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    q: '"THYAO" OR "Türk Hava Yolları" OR "THY" when:30d', hl: 'tr', gl: 'TR', ceid: 'TR:tr',
  });
});

test('all five fictional RSS feeds are parsed and unauthorized publishers are excluded', () => {
  const counts = {
    THYAO: [3, 1, 2], ASELS: [5, 1, 0], GARAN: [3, 2, 1], SASA: [3, 3, 0], MEYSU: [0, 5, 0],
  };
  for (const [symbol, [shown, notAllowed, irrelevant]] of Object.entries(counts)) {
    const { items, filtered } = filterNews(parseNewsRss(fixture(symbol)), company(symbol), now);
    assert.equal(items.length, shown, symbol);
    assert.deepEqual(filtered, { notAllowed, irrelevant, duplicate: 0, old: 0 }, symbol);
    for (const item of items) assert.ok(item.url.startsWith('https://news.google.com/rss/articles/'), symbol);
  }
});

test('outlet spelling and domain must both be allowed', () => {
  const headlines = [
    article('SASA yatırım haberleri', { outlet: 'tr.investing.com', sourceUrl: 'https://tr.investing.com' }),
    article('SASA bilançosu', { outlet: 'İnvesting.com Türkiye', sourceUrl: 'https://tr.investing.com' }),
    article('SASA sahte kaynak', { outlet: 'Ekonomim', sourceUrl: 'https://www.ekonomim.com.example.org' }),
    article('SASA Uzmanpara', { outlet: 'Milliyet', sourceUrl: 'https://uzmanpara.milliyet.com.tr' }),
    article('SASA Mynet', { outlet: 'Mynet Finans', sourceUrl: 'https://www.ekonomim.com' }),
    article('SASA KAP bağlantısı', { url: 'https://www.kap.org.tr/tr/Bildirim/1234' }),
  ];
  const { items, filtered } = filterNews(headlines, company('SASA'), now);
  assert.deepEqual(items.map(item => item.outlet), ['Investing.com Türkiye', 'Investing.com Türkiye']);
  assert.equal(filtered.notAllowed, 4);
});

test('Garanti alone is irrelevant, tickers have boundaries and company names use Turkish casing', () => {
  const titles = ['Garanti süresi uzatıldı', 'XGARAN2 yükseldi', 'Garanti Bankası’ndan yatırım haberi',
    'GARANTİ BBVA’da yeni yatırım adımı', 'BIST:GARAN bilanço güncellendi'];
  const result = filterNews(titles.map(title => article(title)), company('GARAN'), now);
  assert.deepEqual(result.items.map(item => item.title), titles.slice(2));
  assert.equal(result.filtered.irrelevant, 2);
});

test('official KAP notices and republications are excluded while journalistic coverage is included', () => {
  const result = filterNews([
    article('GARAN Pay Alım Bildirimi', { outlet: 'KAP', sourceUrl: 'https://www.kap.org.tr' }),
    article('GARAN - KAP Haberleri - 2026-12-02 tarihli', { outlet: 'Bloomberght', sourceUrl: 'https://www.bloomberght.com' }),
    article('KAP *** GARAN *** Pay Bazında Devre Kesici Bildirimi'),
    article('Garanti BBVA KAP’a duyurdu: hisse geri alımı'),
  ], company('GARAN'), now);
  assert.deepEqual(result.items.map(item => item.title), ['Garanti BBVA KAP’a duyurdu: hisse geri alımı']);
  assert.equal(result.filtered.notAllowed, 3);
});

test('only headlines within the rolling 30-day window qualify', () => {
  const result = filterNews([
    article('THY yolcu süre içinde', { time: now - 30 * day }),
    article('THY yolcu süreden eski', { time: now - 30 * day - 1 }),
    article('THY yolcu gelecek tarih', { time: now + 1 }),
    article('THY yolcu tarih eksik', { time: NaN }),
  ], company('THYAO'), now);
  assert.deepEqual(result.items.map(item => item.title), ['THY yolcu süre içinde']);
  assert.equal(result.filtered.old, 3);
});

test('deduplication keeps the newest version per outlet and applies the limit after sorting', () => {
  const firstTitle = 'ASELSAN: Yeni İş Birliği';
  const result = filterNews([
    article('Aselsan yeni iş birliği!', { time: now - 3000 }),
    article(firstTitle, { time: now - 2000 }),
    article(firstTitle, { outlet: 'Habertürk', sourceUrl: 'https://www.haberturk.com', time: now - 1000 }),
    article('Piyasa özeti', { time: now - 10, content: 'Aselsan yeni sözleşme imzaladı.' }),
    ...Array.from({ length: 12 }, (_, i) => article('ASELS yeni sözleşme ' + i, { time: now - day - i })),
  ], company('ASELS'), now);
  assert.equal(result.items.length, 10);
  assert.deepEqual(result.items.slice(0, 2).map(item => [item.title, item.outlet]), [
    [firstTitle, 'Habertürk'], [firstTitle, 'Ekonomim'],
  ]);
  assert.ok(result.items.every((item, index, items) => index === 0 || items[index - 1].time >= item.time));
  assert.equal(result.filtered.duplicate, 1);
  assert.ok(result.items.every(item => item.title !== 'Piyasa özeti'));
});

function newsApi(rss) {
  const calls = [];
  const api = createApi({
    getKey: () => '',
    transport: async (address, options) => {
      const url = new URL(address);
      calls.push(url);
      if (url.pathname === '/tr/api/company/items/IGS/A') return Response.json([
        { payIslemDurumu: '1', mkkMemberOid: 'garanti', stockCode: 'GARAN', kapMemberTitle: companies.GARAN },
      ]);
      assert.equal(url.hostname, 'news.google.com');
      assert.match(options.headers['User-Agent'], /^Mozilla\/5\.0/);
      if (url.searchParams.get('q').includes('site:')) return new Response('', { status: 429 });
      return rss();
    },
  });
  return { load: () => api(new URL('http://localhost/api/stocks/GARAN/news')), calls };
}

test('news route coalesces requests and serves the last successful timestamp after a 429', async t => {
  t.mock.timers.enable({ apis: ['Date'], now });
  let fetches = 0;
  const { load, calls } = newsApi(() => ++fetches === 1 ? new Response(fixture('GARAN')) : new Response('', { status: 429 }));
  const [first, parallel] = await Promise.all([load(), load()]);
  assert.deepEqual(parallel, first);
  assert.equal(first.items.length, 3);
  assert.equal(first.sourceUnavailable, false);
  assert.equal(first.fetchedAt, new Date(now).toISOString());
  assert.deepEqual(Object.keys(first).sort(), ['fetchedAt', 'filtered', 'items', 'sourceUnavailable']);

  t.mock.timers.tick(30 * 60_000 - 1);
  assert.deepEqual(await load(), first);
  assert.equal(fetches, 1);

  t.mock.timers.tick(1);
  const stale = await load();
  assert.deepEqual(stale, { ...first, sourceUnavailable: true });
  assert.deepEqual(await load(), stale);
  assert.equal(fetches, 2);
  assert.deepEqual(calls.map(url => url.pathname), ['/tr/api/company/items/IGS/A', '/rss/search', '/rss/search', '/rss/search']);
});

test('sports headlines that name a company only through a sponsor label are excluded, company news stays', () => {
  const entries = parseNewsRss(fixture('THYAO-sports'));
  const { items, filtered } = filterNews(entries, company('THYAO'), now);
  assert.deepEqual(items.map(item => item.title), [
    'THY kurgusal dönemde yolcu hedefini yeniledi', 'Türk Hava Yolları örnek hisseleri yükseldi',
  ]);
  assert.deepEqual(filtered, { notAllowed: 0, irrelevant: 2, duplicate: 0, old: 0 });
  // Without a sponsor label, a bare sports headline is still removed by the sports context.
  assert.equal(filterNews([article('Basketbol takımı transfer etti - Ekonomim')], company('THYAO'), now).filtered.irrelevant, 1);
});

test('news route with no cached response reports the outage without requesting disclosures', async () => {
  const { load, calls } = newsApi(() => new Response('', { status: 429 }));
  assert.deepEqual(await load(), {
    items: [], sourceUnavailable: true, fetchedAt: null,
    filtered: { notAllowed: 0, irrelevant: 0, duplicate: 0, old: 0 },
  });
  assert.deepEqual(calls.map(url => url.pathname), ['/tr/api/company/items/IGS/A', '/rss/search']);
});

test('AKSEN uses the short company name with Turkish casing and matches the fictional RSS feed', () => {
  assert.deepEqual(companyNewsAliases(company('AKSEN')), ['aksa enerji']);
  const primary = parseNewsRss(fixture('AKSEN'));
  assert.deepEqual(missingPublisherScopes(primary, company('AKSEN')), []);
  assert.deepEqual(missingPublisherScopes(primary.slice(1), company('AKSEN')), ['aa.com.tr']);
  assert.equal(new URL(newsRssUrl(company('AKSEN'), 'aa.com.tr')).searchParams.get('q'), '"Aksa Enerji" site:aa.com.tr when:30d');
  assert.equal(new URL(newsRssUrl(company('AKSEN'))).searchParams.get('q'), '"AKSEN" OR "Aksa Enerji" when:30d');
  assert.deepEqual(companyNewsAliases({
    symbol: 'ACME', name: 'ACME ENERJİ ÜRETİM SANAYİ VE TİCARET HOLDİNG A.Ş.',
  }), ['acme enerji']);
  const { items, filtered } = filterNews(parseNewsRss(fixture('AKSEN')), company('AKSEN'), now);
  assert.deepEqual(items.map(item => item.outlet), ['Anadolu Ajansı', 'Habertürk', 'Dünya']);
  assert.deepEqual(filtered, { notAllowed: 2, irrelevant: 2, duplicate: 0, old: 0 });
});

test('headline matching accepts Turkish inflections and rejects unrelated brand uses', () => {
  const cases = [
    [company('AKSEN'), ['Aksa Enerji’den yatırım', "Aksa Enerji'den yatırım", 'Aksa Enerjiden yatırım'], ['Aksa Enerjileriyleşme yatırım']],
    [company('ASELS'), ["Aselsan'ın yatırımı", 'Aselsan’ın yatırımı', 'Aselsanın yatırımı'], ['Başaselsan yatırım']],
    [{ symbol: 'ISCTR', name: 'Türkiye İş Bankası A.Ş.' }, ['İş Bankasına yatırım', 'İş Bankasıyla iş birliği'], ['Uluslararası iş bankasızlık yatırım']],
    [{ symbol: 'KCHOL', name: 'Koç Holding A.Ş.' }, ['Koç Holdingte yatırım'], ['Koç Üniversitesi ödül kazandı']],
    [{ symbol: 'TUPRS', name: 'Tüpraş A.Ş.' }, ['Tüpraş yatırım açıkladı'], ['Tüpraş Stadı’nda derbi']],
    [{ symbol: 'ASTOR', name: 'Astor Enerji A.Ş.' }, ['Astor Enerji’den bilanço'], ['Astor Group gelirini artırdı']],
    [{ symbol: 'YKBNK', name: 'Yapı ve Kredi Bankası A.Ş.' }, ['Yapı Kredi Portföy yatırım'], ['Yapı Kredi Yayıncılığı 80 yaşında']],
  ];
  for (const [stock, accepted, rejected] of cases) {
    for (const title of accepted) assert.equal(filterNews([article(title)], stock, now).items.length, 1, title);
    for (const title of rejected) assert.equal(filterNews([article(title)], stock, now).filtered.irrelevant, 1, title);
  }
});

test('publisher label variants normalize without broadening the domain allowlist', () => {
  const { items, filtered } = filterNews([
    article('AKSEN yatırım açıklaması', { outlet: 'DÜNYA GAZETESİ', sourceUrl: 'https://www.dunya.com' }),
    article('AKSEN yatırım verileri', { outlet: 'Para Analiz.com', sourceUrl: 'https://paraanaliz.com' }),
    article('AKSEN yatırım notları', { outlet: 'Para Analiz', sourceUrl: 'https://paraanaliz.com.example.org' }),
    article('AKSEN yatırımı', { outlet: 'Habertürk', sourceUrl: 'https://yerel-haberler.haberturk.com' }),
  ], company('AKSEN'), now);
  assert.deepEqual(items.map(item => item.outlet), ['Dünya', 'Para Analiz', 'Habertürk']);
  assert.equal(filtered.notAllowed, 1);
});

test('the news endpoint checks unnamed RSS headlines against the permitted publisher article', async t => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const xml = fixture('AKSEN');
  const entries = parseNewsRss(xml);
  const expectedIds = new Map(entries.slice(2, 4).map(entry => {
    const id = new URL(entry.url).pathname.split('/').pop();
    return [id, entry.outlet];
  }));
  const requests = [];
  const api = createApi({ getKey: () => '', transport: async (address, options) => {
    const url = new URL(address);
    requests.push(url);
    if (url.pathname === '/tr/api/company/items/IGS/A') return Response.json([
      { payIslemDurumu: '1', mkkMemberOid: 'aksen', stockCode: 'AKSEN', kapMemberTitle: companies.AKSEN },
    ]);
    if (url.pathname === '/rss/search') {
      const query = url.searchParams.get('q');
      if (query.includes('site:')) {
        assert.match(query, /\("AKSEN" OR "Aksa Enerji"\) .*site:cnbce\.com.* when:30d/);
        const item = '<item><title>Aksa Enerji yatırım kararını duyurdu - Ekonomim</title>' +
          '<link>https://www.ekonomim.com/aksen</link><pubDate>Mon, 30 Nov 2026 08:00:00 GMT</pubDate>' +
          '<source url="https://www.ekonomim.com">Ekonomim</source></item>';
        return new Response(xml.replace('</channel>', item + '</channel>'));
      }
      assert.equal(query, '"AKSEN" OR "Aksa Enerji" when:30d');
      return new Response(xml);
    }
    if (url.pathname.startsWith('/rss/articles/')) {
      const id = url.pathname.split('/').pop();
      assert.ok(expectedIds.has(id));
      return new Response('<div data-n-a-id="' + id + '" data-n-a-sg="signature" data-n-a-ts="1"></div>');
    }
    if (url.pathname.endsWith('/batchexecute')) {
      assert.equal(options.method, 'POST');
      const [forms] = JSON.parse(new URLSearchParams(options.body).get('f.req'));
      const rows = forms.map(([rpc, args, , index]) => {
        const isCnbc = expectedIds.get(JSON.parse(args)[2]) === 'CNBC-e';
        const target = isCnbc ? 'https://www.cnbce.com/borsa' : 'https://paraanaliz.com/sahte';
        return ['wrb.fr', rpc, JSON.stringify(['garturlres', target]), null, null, null, index];
      });
      return new Response(")]}'\n\n" + JSON.stringify(rows.reverse()));
    }
    if (url.hostname === 'www.cnbce.com') {
      if (url.pathname === '/borsa') return new Response('', { status: 301, headers: { location: '/borsa/kurgu-proje' } });
      assert.equal(url.pathname, '/borsa/kurgu-proje');
      return new Response('<script type="application/ld+json">{"@type":"NewsArticle","articleBody":"Aksa Enerji (AKSEN), kurgu tesisinde kapasite yatırımı planlıyor."}</script>');
    }
    if (url.hostname === 'paraanaliz.com') {
      return new Response('<main><article><h1>Endeks özeti</h1><p>Aksa Enerji ve başka firmalar gibi kuruluşların yöneticileri kongrede yer aldı.</p></article><aside><p>İlgili haber: AKSEN</p></aside></main>');
    }
    assert.fail(url.href);
  } });
  const endpoint = new URL('http://localhost/api/stocks/AKSEN/news');
  const result = await api(endpoint);
  assert.deepEqual(result.items.map(item => item.outlet), ['Ekonomim', 'Anadolu Ajansı', 'Habertürk', 'CNBC-e', 'Dünya']);
  assert.equal(result.filtered.irrelevant, 1);
  assert.equal(requests.length, 9);
  assert.deepEqual(await api(endpoint), result);
  assert.equal(requests.length, 9);
});

test('a short feed with ten matches still checks missing Anadolu Ajansı and Dünya coverage', async t => {
  t.mock.timers.enable({ apis: ['Date'], now });
  const queries = [];
  function item(id, outlet, host, date) {
    return '<item><title>Aksa Enerji yatırımı ' + id + ' - ' + outlet + '</title>' +
      '<link>https://' + host + '/article/' + id + '</link><pubDate>' + new Date(date).toUTCString() + '</pubDate>' +
      '<source url="https://' + host + '">' + outlet + '</source></item>';
  }
  const api = createApi({ getKey: () => '', transport: async address => {
    const url = new URL(address);
    if (url.pathname === '/tr/api/company/items/IGS/A') return Response.json([
      { payIslemDurumu: '1', mkkMemberOid: 'aksen', stockCode: 'AKSEN', kapMemberTitle: companies.AKSEN },
    ]);
    const query = url.searchParams.get('q');
    queries.push(query);
    let entries;
    if (query.endsWith('site:aa.com.tr when:30d')) entries = [item('aa', 'Anadolu Ajansı', 'www.aa.com.tr', now - day)];
    else if (query.endsWith('site:dunya.com when:30d')) entries = [item('dunya', 'Dünya Gazetesi', 'www.dunya.com', now - day)];
    else entries = Array.from({ length: 10 }, (_, index) => item(index, 'Habertürk', 'www.haberturk.com', now - 2 * day - index * 1000));
    return new Response('<rss><channel>' + entries.join('') + '</channel></rss>');
  } });
  const { items } = await api(new URL('http://localhost/api/stocks/AKSEN/news'));
  assert.deepEqual(queries, ['"AKSEN" OR "Aksa Enerji" when:30d', '"Aksa Enerji" site:aa.com.tr when:30d', '"Aksa Enerji" site:dunya.com when:30d']);
  assert.equal(items.length, 10);
  assert.deepEqual(items.slice(0, 2).map(item => item.outlet), ['Anadolu Ajansı', 'Dünya']);
});

test('company headlines need a business term; sponsorship, promotion, event and sports headlines are rejected', () => {
  const stocks = {
    THYAO: company('THYAO'), ASELS: company('ASELS'), KCHOL: { symbol: 'KCHOL', name: 'Koç Holding A.Ş.' },
    BIMAS: { symbol: 'BIMAS', name: 'BİM Birleşik Mağazalar A.Ş.' }, TTKOM: { symbol: 'TTKOM', name: 'Türk Telekom A.Ş.' },
  };
  // Expected decision per headline: kept (true) or rejected (false), with the stock it is checked against.
  const expected = {
    'Türk Telekom kurgu Eurobond geri alımını tamamladı': ['TTKOM', true],
    'THY kurgu iştiraki örnek yolcu hedefini aştı': ['THYAO', true],
    'THY yönetimi kurgu yatırımların takvimini yeniledi': ['THYAO', true],
    'Aselsan örnek ihracat sözleşmesini duyurdu': ['ASELS', true],
    'BIM örnek çeyrekte kâr açıkladı': ['BIMAS', true],
    'Koç Holding kurgu hisse değerlendirmesinde yükseldi': ['KCHOL', true],
    'Örnek hisse alım listesi: TUPRS, THYAO, ASELS': ['THYAO', true],
    'Türk Telekom kurgu kahve konserleri düzenliyor': ['TTKOM', false],
    'Türk Telekom örnek gün için hediye paketini duyurdu': ['TTKOM', false],
    'Aselsan, THY, Astor: örnek indirim fırsatı sona eriyor': ['THYAO', false],
    'Türk Telekom kurgu sınıfta teknoloji tanıttı': ['TTKOM', false],
  };
  const entries = parseNewsRss(fixture('company-rule'));
  assert.equal(entries.length, Object.keys(expected).length);
  for (const entry of entries) {
    const [symbol, kept] = expected[entry.title];
    assert.equal(filterNews([entry], stocks[symbol], now).items.length === 1, kept, entry.title);
  }
  assert.equal(filterNews([article('Basketbol takımı transfer etti - Ekonomim')], company('THYAO'), now).filtered.irrelevant, 1);
});
