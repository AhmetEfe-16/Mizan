import { CapacitorHttp } from '@capacitor/core';
import { createApi } from './data.js';

const keyName = 'launchpad.datacedar-key';
// The key is baked in at build time from the project .env (dist/ is not committed); a key saved by an older build still wins.
const bakedKey = typeof __DATACEDAR_KEY__ === 'string' ? __DATACEDAR_KEY__ : '';
const getKey = () => localStorage.getItem(keyName) || bakedKey;
const database = new Promise((resolve, reject) => {
  const request = indexedDB.open('launchpad-bist', 2);
  request.onupgradeneeded = () => {
    const db = request.result;
    if (db.objectStoreNames.contains('sessions')) db.deleteObjectStore('sessions');
    db.createObjectStore('sessions');
  };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
}).catch(() => null);

async function archiveTransaction(mode, operation) {
  const db = await database;
  if (!db) return null;
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('sessions', mode);
    const request = operation(transaction.objectStore('sessions'));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error);
  });
}

const archive = {
  read: date => archiveTransaction('readonly', store => store.get(date)),
  write: (date, rows) => archiveTransaction('readwrite', store => store.put(rows, date)),
};

let api = startApi();

function startApi() {
  return createApi({
    getKey,
    archive,
    transport: async (url, options = {}) => {
      const response = await CapacitorHttp.request({
        url: String(url), method: options.method ?? 'GET', headers: options.headers,
        data: options.body ? JSON.parse(options.body) : undefined,
        connectTimeout: 9000, readTimeout: options.timeout ?? 20_000,
        responseType: options.binary ? 'arraybuffer' : undefined,
      });
      return {
        ok: response.status >= 200 && response.status < 300,
        status: response.status,
        json: async () => typeof response.data === 'string' ? JSON.parse(response.data) : response.data,
        text: async () => String(response.data),
        arrayBuffer: async () => Uint8Array.from(atob(response.data), character => character.charCodeAt(0)).buffer,
      };
    },
  });
}

window.launchpadNative = {
  api: path => api(new URL(path, location.origin)),
  getKey,
  setKey(value) {
    if (value) localStorage.setItem(keyName, value);
    else localStorage.removeItem(keyName);
    api = startApi();
  },
};
