import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createApi } from './data.js';
import { sessionArchive } from './session-archive.js';

const api = createApi({
  archive: sessionArchive,
  transport: (url, { timeout = 20_000, binary: _binary, ...options } = {}) =>
    fetch(url, { ...options, signal: AbortSignal.timeout(timeout) }),
  getKey: () => process.env.DATACEDAR_API_KEY,
});
const staticFiles = {
  '/': ['public/index.html', 'text/html; charset=utf-8'],
  '/logo.svg': ['public/logo.svg', 'image/svg+xml'],
  '/favicon.svg': ['public/favicon.svg', 'image/svg+xml'],
  '/style.css': ['public/style.css', 'text/css; charset=utf-8'],
  '/app.js': ['public/app.js', 'text/javascript; charset=utf-8'],
  '/chart-range.js': ['public/chart-range.js', 'text/javascript; charset=utf-8'],
  '/watchlist.js': ['public/watchlist.js', 'text/javascript; charset=utf-8'],
  '/technical.js': ['public/technical.js', 'text/javascript; charset=utf-8'],
  '/transport.js': ['public/transport.js', 'text/javascript; charset=utf-8'],
  '/charts.js': ['node_modules/lightweight-charts/dist/lightweight-charts.standalone.production.js', 'text/javascript; charset=utf-8'],
};

createServer(async (request, response) => {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
  try {
    const url = new URL(request.url, 'http://127.0.0.1');
    if (request.method !== 'GET') throw Object.assign(new Error('Yalnızca GET destekleniyor.'), { status: 405 });
    const file = staticFiles[url.pathname];
    if (file) {
      const content = await readFile(new URL(file[0], import.meta.url));
      response.writeHead(200, { 'Content-Type': file[1], 'Cache-Control': 'no-store' });
      response.end(content);
      return;
    }
    const data = await api(url);
    response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify(data));
  } catch (error) {
    const timedOut = !error.status && error.name === 'TimeoutError';
    response.writeHead(error.status || (timedOut ? 504 : 500), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify({ error: error.status ? error.message : timedOut ? 'Veri kaynağı zamanında yanıt vermedi. Biraz sonra tekrar dene.' : 'Veri işlenirken bir hata oluştu.' }));
    if (!error.status) console.error(error);
  }
// Local runs stay private to this computer; a host such as Render sets HOST=0.0.0.0.
}).listen(Number(process.env.PORT || 3000), process.env.HOST || '127.0.0.1', function () {
  console.log(`Mizân hazır: http://${process.env.HOST || '127.0.0.1'}:${this.address().port}`);
});
