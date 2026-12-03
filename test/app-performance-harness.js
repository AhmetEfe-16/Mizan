import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'esbuild';
import * as chartRange from '../public/chart-range.js';
import * as technical from '../public/technical.js';
import * as watchlist from '../public/watchlist.js';

// Execute real app functions with a minimal DOM and controlled network/idle callbacks.
export function appHarness(sourceUrl = new URL('../public/app.js', import.meta.url)) {
  class Element extends EventTarget {
    constructor() { super(); this.children = []; this.style = {}; this.attributes = new Map(); this.classList = { add() {}, remove() {}, toggle() {} }; }
    append(...items) { this.children.push(...items); }
    replaceChildren(...items) { this.children = items; }
    setAttribute(key, value) { this.attributes.set(key, value); }
    getAttribute(key) { return this.attributes.get(key); }
    get textContent() { return (this.text ?? '') + this.children.map(x => x.textContent ?? x).join(''); }
    set textContent(text) { this.text = text; this.children = []; }
  }
  const elements = new Map();
  const requests = [], pending = [], idle = new Map();
  let next = 0;
  const get = id => { if (!elements.has(id)) elements.set(id, new Element()); return elements.get(id); };
  const browser = {
    Intl, Date, URL, URLSearchParams, console,
    document: { getElementById: get, createElement: () => new Element(), createTextNode: text => ({ textContent: text }) },
    history: { pushState() {} }, scrollTo() {}, clearTimeout(id) { idle.delete(id); },
    setTimeout(callback) { idle.set(++next, callback); return next; },
    requestIdleCallback(callback) { idle.set(++next, callback); return next; },
    cancelIdleCallback(id) { idle.delete(id); },
    fetch(path) {
      requests.push(path);
      return new Promise(resolve => pending.push({ path, reply: data => resolve({ ok: true, json: async () => data }) }));
    },
    require: () => ({ ...chartRange, ...technical, ...watchlist }),
  };
  browser.window = browser;
  const source = readFileSync(sourceUrl, 'utf8').split("$('home-button').addEventListener")[0];
  const code = transformSync(source + '\nglobalThis.app = { openStock, loadTechnical, setTab, showHome, state };', { format: 'cjs' }).code;
  runInNewContext(code, browser);
  return {
    ...browser.app, requests, pending, idle, get,
    async flush() { for (let i = 0; i < 30; i++) await Promise.resolve(); },
    runIdle() { const tasks = [...idle.values()]; idle.clear(); for (const callback of tasks) callback(); },
  };
}
