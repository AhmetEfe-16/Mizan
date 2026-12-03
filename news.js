import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { load } from 'cheerio/slim';

// Each outlet requires both a matching label and an explicitly listed host.
const newsSources = [
  { outlet: 'Anadolu Ajansı', hosts: ['aa.com.tr'], aliases: ['AA'] },
  { outlet: 'TRT Haber', hosts: ['trthaber.com'] },
  { outlet: 'Bloomberg HT', hosts: ['bloomberght.com'], aliases: ['Bloomberght'] },
  { outlet: 'Dünya', hosts: ['dunya.com'], aliases: ['Dünya Gazetesi'] },
  { outlet: 'Ekonomim', hosts: ['ekonomim.com'], aliases: ['Ekonomim Gazetesi'] },
  { outlet: 'Habertürk', hosts: ['haberturk.com', 'yerel-haberler.haberturk.com'] },
  { outlet: 'CNBC-e', hosts: ['cnbce.com'], aliases: ['CNBCE'] },
  { outlet: 'Investing.com Türkiye', hosts: ['tr.investing.com'], aliases: ['Investing.com', 'Investing Türkiye'] },
  { outlet: 'Reuters', hosts: ['reuters.com'] },
  { outlet: 'NTV', hosts: ['ntv.com.tr'], aliases: ['NTV Haber'] },
  { outlet: 'Hürriyet', hosts: ['hurriyet.com.tr', 'mobil.hurriyet.com.tr'], aliases: ['Hürriyet Gazetesi'] },
  { outlet: 'Milliyet', hosts: ['milliyet.com.tr', 'm.milliyet.com.tr'], aliases: ['Milliyet Gazetesi'] },
  { outlet: 'Sabah', hosts: ['sabah.com.tr', 'm.sabah.com.tr'], aliases: ['Sabah Gazetesi'] },
  { outlet: 'Sözcü', hosts: ['sozcu.com.tr'], aliases: ['Sözcü Gazetesi'] },
  { outlet: 'Cumhuriyet', hosts: ['cumhuriyet.com.tr'], aliases: ['Cumhuriyet Gazetesi'] },
  { outlet: 'BBC Türkçe', hosts: ['bbc.com', 'bbc.co.uk'], aliases: ['BBC News Türkçe'] },
  { outlet: 'DW Türkçe', hosts: ['dw.com'], aliases: ['Deutsche Welle Türkçe'] },
  { outlet: 'Euronews Türkçe', hosts: ['tr.euronews.com'], aliases: ['Euronews', 'Euronews.com'] },
  { outlet: 'Para Analiz', hosts: ['paraanaliz.com'], aliases: ['ParaAnaliz'] },
  { outlet: 'Forbes Türkiye', hosts: ['forbes.com.tr'], aliases: ['Forbes Türkiye Dergisi'] },
  { outlet: 'Fortune Türkiye', hosts: ['fortuneturkey.com'], aliases: ['Fortune Turkey'] },
];

const tickerAliases = {
  ASELS: ['Aselsan'],
  BIMAS: ['BİM'],
  BRSAN: ['Borusan Mannesmann'],
  EREGL: ['Erdemir'],
  FROTO: ['Ford Otosan'],
  GARAN: ['Garanti BBVA', 'Garanti Bankası'],
  ISCTR: ['İş Bankası'],
  KCHOL: ['Koç Holding'],
  KONTR: ['Kontrolmatik'],
  SISE: ['Şişecam'],
  THYAO: ['Türk Hava Yolları', 'THY'],
  TTKOM: ['Türk Telekom'],
  TUPRS: ['Tüpraş'],
  YKBNK: ['Yapı Kredi'],
};

const legalSuffix = /\s+(?:(?:t\s*)?a\s*[şo]|ltd\s*şti|(?:anonim|limited) şirketi)$/u;
const tradeSuffix = /\s+(?:ve\s+)?(?:üretim(?:i)?|sanayii?|san|ticaret(?:i)?|tic|holding|fabrikaları)$/u;
const attachedSuffix = /^(?:(?:[aeıiuü]|[dt][ae]n?|[yn][aeıiuü]|[nys]?[ıiuü]n|n[dt][ae]n?|y?l[ae]|l[ae]r[ıi]?|[ıiuü]?m[ıiuü]?z|[ıiuü]?n[ıiuü]z)(?:[yn]?[aeıiuü]|n[dt][ae]n?)?)$/u;
const unrelatedUses = {
  ASTOR: /\bastor group\b/gu,
  TUPRS: /\btüpraş stad\p{L}*/gu,
  YKBNK: /\byapı kredi (?:yayıncılı\p{L}*|yayınları\p{L}*|kültür sanat)(?= |$)/gu,
};
const kapDisclosureTitle = /(?:^\s*kap\s*\*{3}|\bkap\s+haberleri\b)/u;
// Sponsor names such as "THY EuroLeague" name a company only as a league or club label.
const sponsorNames = [
  /(?<!\p{L})thy euroleague(?!\p{L})/gu,
  /(?<!\p{L})turkish airlines euroleague(?!\p{L})/gu,
  /(?<!\p{L})fenerbahçe beko(?!\p{L})/gu,
  /(?<!\p{L})garanti bbva (?:basketbol|süper lig|superlig)(?!\p{L})/gu,
  /(?<!\p{L})türk telekom (?:basketbol|voleybol|futbol|süper lig|superlig)(?!\p{L})/gu,
];
// Company-news rule: a headline must name the company AND carry a business or market term.
// Sports, event, promotion and entertainment words exclude it unless a clear finance term is also present.
// Terms match at word start, so Turkish suffixes (hisseleri, yolcu sayısı) are accepted; exact terms match whole words only.
function termPattern(prefix, exact = []) {
  const alternatives = [`(?<!\\p{L})(?:${prefix.map(normalize).join('|')})\\p{L}*`];
  if (exact.length) alternatives.push(`(?<!\\p{L})(?:${exact.map(normalize).join('|')})(?!\\p{L})`);
  return new RegExp(alternatives.join('|'), 'u');
}
const strongFinance = {
  prefix: ['hisse', 'borsa', 'zarar', 'kâr', 'kârı', 'karı', 'karlı', 'karlılık', 'bilanço', 'temettü', 'bedelsiz', 'sermaye',
    'geri alım', 'tahvil', 'eurobond', 'hedef fiyat', 'endeks', 'analist', 'tavsiye', 'al önerisi', 'sat önerisi', 'çeyrek',
    'favök', 'finansal', 'ciro'],
  exact: ['bist', 'kap', 'spk', 'pay', 'kar'],
};
const businessTerms = {
  prefix: [...strongFinance.prefix, 'satış', 'marj', 'gelir', 'halka arz', 'kredi notu', 'borç', 'yatırım', 'kapasite', 'üretim',
    'fabrika', 'tesis', 'ihracat', 'ihale', 'sözleşme', 'anlaşma', 'sipariş', 'teslimat', 'satın al', 'birleşme', 'ortaklık',
    'iştirak', 'pazar payı', 'abone', 'yolcu', 'filo', 'uçak', 'büyüme', 'hedef', 'strateji', 'genel müdür', 'yönetim kurulu',
    'atama', 'dava', 'ceza', 'soruşturma', 'rekor', 'düşüş', 'yükseliş', 'değer kaybı', 'ödül', 'yükseldi', 'düştü', 'arttı',
    'azaldı', 'geriledi', 'iş birliği', 'imza'],
  exact: [...strongFinance.exact, 'ceo'],
};
const negativeContext = {
  prefix: ['maç', 'spor', 'canlı yayın', 'hangi kanalda', 'saat kaçta', 'euroleague', 'basket', 'futbol', 'süper lig', 'superlig',
    'voleybol', 'transfer', 'skor', 'kadro', 'derbi', 'şampiyonlar ligi', 'play off', 'playoff',
    'konser', 'festival', 'sergi', 'tiyatro', 'sanat', 'ödül töreni', 'ödül gecesi', 'yarışma', 'çekiliş', 'etkinlik', 'sahne',
    'kampanya', 'hediye', 'indirim', 'fırsat', 'promosyon', 'satışta', 'üyelik', 'abonelik', 'reklam', 'sponsor', 'izle', 'tarif', 'magazin', 'ünlü'],
  exact: [],
};
const businessWords = termPattern(businessTerms.prefix, businessTerms.exact);
const negativeWords = termPattern(negativeContext.prefix, negativeContext.exact);
const strongFinanceWords = termPattern(strongFinance.prefix, strongFinance.exact);
// Turkish "gol" forms only; words such as "golden" must not match.
const goalWord = /(?<!\p{L})gol(?:ü|ün|ler\p{L}*)?(?!\p{L})/u;
const newsWindow = 30 * 24 * 60 * 60_000;
export const newsLimit = 10;
const searchHosts = ['cnbce.com', 'ekonomim.com', 'paraanaliz.com', 'aa.com.tr', 'haberturk.com', 'dunya.com'];
const googleNews = 'https://news.google.com';
const googleLocale = { hl: 'tr', gl: 'TR', ceid: 'TR:tr' };

export const newsUserAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function words(value) {
  return value.replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim();
}

function normalize(value) {
  return words(value.normalize('NFC').toLocaleLowerCase('tr-TR'));
}

function outletKey(value) {
  return normalize(value).normalize('NFD').replace(/\p{M}/gu, '').replaceAll('ı', 'i').replaceAll(' ', '');
}

const publishers = new Map(newsSources.flatMap(({ outlet, hosts, aliases = [] }) => {
  const publisher = { outlet, labels: new Set([outlet, ...aliases, ...hosts].map(outletKey)) };
  return hosts.map(host => [host, publisher]);
}));

function containsPhrase(text, phrase) {
  return ` ${text} `.includes(` ${phrase} `);
}

export function companyNewsAliases({ symbol, name }) {
  let companyName = normalize(name).replace(legalSuffix, '');
  while (tradeSuffix.test(companyName)) companyName = companyName.replace(tradeSuffix, '');
  const aliases = tickerAliases[symbol] ?? [];
  if (!companyName || (symbol === 'GARAN' && companyName === 'garanti') ||
      aliases.some(alias => {
        const variant = normalize(alias);
        return containsPhrase(companyName, variant) || containsPhrase(variant, companyName);
      })) return aliases;
  return [...aliases, companyName];
}

export function newsRssUrl(company, scope) {
  const derived = companyNewsAliases(company).map(name => name.replace(/(^| )\p{L}/gu, letter => letter.toLocaleUpperCase('tr-TR')));
  const terms = [company.symbol, ...(tickerAliases[company.symbol] ?? derived)];
  const unique = terms.filter((term, index) => terms.findIndex(other => normalize(other) === normalize(term)) === index);
  const query = unique.map(term => `"${term.replaceAll('"', ' ')}"`).join(' OR ');
  let scopedQuery = query;
  if (scope === true) scopedQuery = `(${query}) (${searchHosts.map(host => `site:${host}`).join(' OR ')})`;
  else if (scope) scopedQuery = `"${(unique[1] ?? unique[0]).replaceAll('"', ' ')}" site:${scope}`;
  const url = new URL('/rss/search', googleNews);
  url.search = new URLSearchParams({ q: `${scopedQuery} when:30d`, ...googleLocale });
  return url.href;
}

export function missingPublisherScopes(entries, company) {
  if (entries.length >= 100) return [];
  const covered = new Set(filterNews(entries, company, Date.now(), Infinity).items.map(entry => entry.outlet));
  // A short Google feed can omit an outlet entirely, even when it fills all ten slots.
  return ['aa.com.tr', 'dunya.com'].filter(host => !covered.has(publishers.get(host).outlet));
}

function decode(value = '') {
  if (!value.includes('&')) return value.replace(/\s+/g, ' ').trim();
  // Decode entities once, including any encoded entities inside CDATA.
  return load(value.replaceAll('<', '&lt;'), {}, false).text().replace(/\s+/g, ' ').trim();
}

export function parseNewsRss(xml) {
  const $ = load(xml, { xml: { decodeEntities: false } });
  const channel = $('rss > channel');
  if (channel.length !== 1) throw new Error('Google News RSS akışı okunamadı.');
  return channel.children('item').map((_, entry) => {
    const item = $(entry);
    const source = item.children('source');
    const outlet = decode(source.text());
    const rawTitle = decode(item.children('title').text());
    const separator = rawTitle.lastIndexOf(' - ');
    const title = outlet && separator !== -1 && outletKey(rawTitle.slice(separator + 3)) === outletKey(outlet)
      ? rawTitle.slice(0, separator) : rawTitle;
    return {
      title, outlet, sourceUrl: decode(source.attr('url')),
      url: decode(item.children('link').text()), time: Date.parse(decode(item.children('pubDate').text())),
    };
  }).get();
}

function httpUrl(value) {
  try {
    const url = new URL(value);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password && !url.port) return url;
  } catch {
    return null;
  }
  return null;
}

function publisherFor({ outlet, sourceUrl, url }) {
  const source = httpUrl(sourceUrl);
  const article = httpUrl(url);
  const publisher = publishers.get(source?.hostname.replace(/^www\./, ''));
  if (!publisher?.labels.has(outletKey(outlet)) || article?.protocol !== 'https:') return null;
  const googleRedirect = article.hostname === 'news.google.com' && article.pathname.startsWith('/rss/articles/');
  if (googleRedirect || publishers.get(article.hostname.replace(/^www\./, '')) === publisher) return publisher.outlet;
  return null;
}

function isNotice(title) {
  return kapDisclosureTitle.test(title.toLocaleLowerCase('tr-TR'));
}

// A headline with sports, event, promotion or entertainment words is rejected unless it has an explicit finance term.
function isRejectedTitle(title) {
  const text = normalize(title);
  return (negativeWords.test(text) || goalWord.test(text)) && !strongFinanceWords.test(text);
}

// Named company headlines are kept only when they also carry a business or market term.
function isBusinessTitle(title) {
  return businessWords.test(normalize(title)) && !isRejectedTitle(title);
}

function isNewsIndex(title, company) {
  const key = normalize(title);
  const prefix = key.replace(/ (?:son dakika )?haberleri(?: ve gelişmeleri)?$/u, '');
  const isCompany = tickerText(prefix) === tickerText(company.symbol) ||
    companyNewsAliases(company).some(alias => normalize(alias) === prefix);
  return (prefix !== key && isCompany) || /hisse haberleri veriler raporları ve analizleri$/u.test(key);
}

async function articleRequest(transport, url, { body } = {}) {
  const headers = { 'User-Agent': newsUserAgent };
  if (body) headers['Content-Type'] = 'application/x-www-form-urlencoded;charset=UTF-8';
  else {
    headers.Accept = 'text/html,application/xhtml+xml';
    headers['Accept-Language'] = 'tr-TR,tr;q=0.9';
  }
  const method = body ? 'POST' : 'GET';
  if (Capacitor.isNativePlatform()) {
    // The general native transport only accepts JSON request bodies.
    const result = await CapacitorHttp.request({
      url: String(url), method, headers, data: body, disableRedirects: true,
      connectTimeout: 4000, readTimeout: 4000, responseType: 'text',
    });
    const location = Object.entries(result.headers ?? {}).find(([name]) => name.toLowerCase() === 'location')?.[1];
    return { status: result.status, headers: new Headers({ ...(location && { location }) }), text: async () => String(result.data) };
  }
  return transport(String(url), { method, headers, body, redirect: 'manual', timeout: 4000 });
}

async function googleArticleRequest(transport, entry, index) {
  const url = new URL(entry.url);
  url.search = new URLSearchParams(googleLocale);
  const response = await articleRequest(transport, url);
  if (response.status !== 200) return null;
  const $ = load(await response.text());
  const data = $('[data-n-a-id][data-n-a-sg][data-n-a-ts]').first();
  const id = data.attr('data-n-a-id');
  const time = Number(data.attr('data-n-a-ts'));
  const signature = data.attr('data-n-a-sg');
  if (id !== url.pathname.split('/').pop() || !Number.isFinite(time) || !signature) return null;
  // Google News uses this RPC to turn its RSS article IDs into publisher URLs.
  const locale = [['tr-TR', 'TR', [], null, null, 1, 1, 'TR:tr'], 'tr-TR', 'TR', 1];
  return ['Fbv4je', JSON.stringify(['garturlreq', locale, id, time, signature]), null, String(index)];
}

async function resolveGoogleArticles(transport, requests) {
  const body = new URLSearchParams({ 'f.req': JSON.stringify([requests]) }).toString();
  const response = await articleRequest(transport, googleNews + '/_/DotsSplashUi/data/batchexecute?rpcids=Fbv4je', { body });
  if (response.status !== 200) return new Map();
  const rows = (await response.text()).split('\n').find(line => line.startsWith('[['));
  const urls = new Map();
  for (const [type, rpc, payload, , , , index] of JSON.parse(rows ?? '[]')) {
    if (type !== 'wrb.fr' || rpc !== 'Fbv4je' || !payload) continue;
    const [result, url] = JSON.parse(payload);
    if (result === 'garturlres') urls.set(Number(index), url);
  }
  return urls;
}

function articleContent(html) {
  const $ = load(html);
  const descriptions = [];
  const bodies = [];
  for (const script of $('script[type="application/ld+json"]').get()) {
    try {
      const value = JSON.parse($(script).text());
      for (const node of [value].flat().flatMap(node => node['@graph'] ?? [node])) {
        if (![].concat(node['@type']).some(type => /Article$|BlogPosting$/.test(type))) continue;
        if (typeof node.description === 'string') descriptions.push(decode(node.description));
        if (typeof node.articleBody === 'string') bodies.push(decode(node.articleBody));
      }
    } catch {
      // Some publishers include invalid JSON-LD alongside the article text.
    }
  }
  if (bodies.length) return [...descriptions, ...bodies].join(' ');
  $('nav, aside, footer, script, style, [role=complementary]').remove();
  const article = $('h1').first().closest('article');
  const content = article.length ? article : $('main');
  content.find('article').has('a').not(':has(p)').remove();
  const paragraphs = content.find('h2, h3, p, li, td').map((_, node) => $(node).text()).get();
  return [decode($('meta[property="og:description"]').attr('content')), ...descriptions, ...paragraphs].join(' ');
}

async function readPublisherArticle(transport, source, entry) {
  for (let redirects = 0; redirects <= 2; redirects++) {
    const response = await articleRequest(transport, source);
    if (response.status === 200) return articleContent(await response.text());
    const location = response.headers.get('location');
    if (![301, 302, 303, 307, 308].includes(response.status) || !location) break;
    const target = new URL(location, source);
    if (target.origin === googleNews || !publisherFor({ ...entry, url: target.href })) break;
    source = target;
  }
  throw new Error('Haber metni okunamadı.');
}

export async function checkNewsArticles(entries, company, transport, memo, candidateLimit = Infinity) {
  const now = Date.now();
  const headlines = filterNews(entries, company, now).items;
  if (headlines.length === newsLimit) return entries;
  const cutoff = now - newsWindow;
  const relevant = relevanceFor(company);
  const candidates = entries.filter(entry => entry.time >= cutoff && entry.time <= now &&
    !isNotice(entry.title) && !isNewsIndex(entry.title, company) && !isRejectedTitle(entry.title) && publisherFor(entry) && !relevant(entry.title) && !namesAnotherEntity(entry.title, company))
    .slice(0, candidateLimit).sort((a, b) => b.time - a.time);
  const checked = new Map();
  for (let offset = 0; offset < candidates.length; offset += 4) {
    const batch = candidates.slice(offset, offset + 4);
    const requests = (await Promise.all(batch.map((entry, index) => new URL(entry.url).origin === googleNews
      ? googleArticleRequest(transport, entry, index).catch(() => null) : null))).filter(Boolean);
    const urls = requests.length
      ? await resolveGoogleArticles(transport, requests).catch(() => new Map()) : new Map();
    await Promise.all(batch.map(async (entry, index) => {
      const url = new URL(entry.url).origin === googleNews ? urls.get(index) : entry.url;
      const source = httpUrl(url);
      if (source?.origin === googleNews || !publisherFor({ ...entry, url })) return;
      try {
        const content = await memo(`news-article:${url}`, 30 * 60_000, () => readPublisherArticle(transport, source, entry));
        // A participant named in a list does not by itself make an article company news.
        const subject = content?.replace(/[^.!?]*gibi (?:kuruluşların|şirketlerin|firmaların)[^.!?]*(?:yer aldı|katıldı)[^.!?]*/giu, ' ');
        if (subject && relevant(subject)) checked.set(entry, subject);
      } catch {
        // Headline matches remain available when a publisher cannot be reached.
      }
    }));
  }
  return entries.map(entry => checked.has(entry) ? { ...entry, content: checked.get(entry) } : entry);
}

function namesAnotherEntity(title, company) {
  const normalized = normalize(title);
  return normalized.replace(unrelatedUses[company.symbol] ?? /$^/u, '') !== normalized;
}

function tickerText(value) {
  return words(value.normalize('NFC').toLocaleUpperCase('tr-TR').replaceAll('İ', 'I'));
}

function relevanceFor(company) {
  // Headlines often write "BIM" in ASCII, which Turkish lowercasing turns into "bım"; names are compared with dotless ı folded to i.
  const fold = value => value.replaceAll('ı', 'i');
  const aliases = companyNewsAliases(company).map(alias => ' ' + fold(normalize(alias)));
  const ticker = tickerText(company.symbol);
  const excluded = unrelatedUses[company.symbol];
  return value => {
    const normalized = normalize(value);
    const text = fold(sponsorNames.reduce((value, pattern) => value.replace(pattern, ' '),
      excluded ? normalized.replace(excluded, ' ') : normalized));
    if (containsPhrase(tickerText(text), ticker)) return true;
    const padded = ' ' + text + ' ';
    return aliases.some(phrase => {
      for (let index = padded.indexOf(phrase); index !== -1; index = padded.indexOf(phrase, index + 1)) {
        const end = index + phrase.length;
        const suffix = padded.slice(end, padded.indexOf(' ', end));
        if (!suffix || attachedSuffix.test(suffix)) return true;
      }
      return false;
    });
  };
}

export function filterNews(entries, company, now = Date.now(), limit = newsLimit) {
  const relevant = relevanceFor(company);
  const filtered = { notAllowed: 0, irrelevant: 0, duplicate: 0, old: 0 };
  const candidates = [];
  for (const entry of entries) {
    const outlet = publisherFor(entry);
    // A headline that names the company must also pass the business-term rule; article text can only rescue unnamed headlines.
    const named = relevant(entry.title);
    const titleMatch = named && isBusinessTitle(entry.title);
    const bodyMatch = !named && !isRejectedTitle(entry.title) && !!entry.content &&
      !namesAnotherEntity(entry.title, company) && relevant(entry.content);
    if (!outlet || isNotice(entry.title) || isNewsIndex(entry.title, company)) filtered.notAllowed++;
    else if (!titleMatch && !bodyMatch) filtered.irrelevant++;
    else if (!Number.isFinite(entry.time) || entry.time < now - newsWindow || entry.time > now) filtered.old++;
    else candidates.push({ title: entry.title, outlet, url: entry.url, time: entry.time, titleMatch });
  }
  // For the ten display slots, prefer news that names the company in the headline.
  candidates.sort((a, b) => Number(b.titleMatch) - Number(a.titleMatch) || b.time - a.time);
  const seen = new Set();
  const items = [];
  for (const entry of candidates) {
    const key = `${entry.outlet}:${normalize(entry.title)}`;
    if (seen.has(key)) {
      filtered.duplicate++;
      continue;
    }
    seen.add(key);
    if (items.length < limit) {
      const { title, outlet, url, time } = entry;
      items.push({ title, outlet, url, time: new Date(time).toISOString() });
    }
  }
  items.sort((a, b) => b.time.localeCompare(a.time));
  return { items, filtered };
}
