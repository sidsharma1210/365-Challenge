/*
 * Service worker for 365 Challenge.
 *
 * What it does:
 *   - Caches the app files so the app opens and works offline after the first visit.
 *   - Page loads try the network first (so you get updates), then fall back to the cache.
 *   - Other app files are served from the cache straight away and refreshed in the background.
 *
 * What it never does:
 *   - It does not cache or read your savings data. Deposits, payments and bank accounts
 *     live in IndexedDB on this device, which the service worker does not touch.
 *
 * To ship an update: change VERSION below, and add or remove files in APP_SHELL if needed.
 * The scripts/check_project.py script and the tests check that APP_SHELL matches the files.
 */

const VERSION = 'v4';
const CACHE_NAME = `365-challenge-${VERSION}`;

// Every file the app needs to run. Paths are relative to this file's folder.
const APP_SHELL = [
  './',
  './index.html',
  './manifest.json',
  './css/styles.css',
  './js/app.js',
  './js/accounts.js',
  './js/bank.js',
  './js/logic.js',
  './js/payments.js',
  './js/storage.js',
  './js/upi.js',
  './js/vendor/qrcode.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
  './icons/favicon-32.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    // Remove caches from older versions of the app. Only our own caches are touched.
    const names = await caches.keys();
    await Promise.all(names
      .filter((name) => name.startsWith('365-challenge-') && name !== CACHE_NAME)
      .map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // never cache other websites

  if (request.mode === 'navigate') {
    event.respondWith(networkFirstPage(request));
  } else {
    event.respondWith(staleWhileRevalidate(request));
  }
});

async function networkFirstPage(request) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const response = await fetch(request);
    if (response && response.ok) cache.put('./index.html', response.clone());
    return response;
  } catch {
    const cached = (await cache.match(request)) || (await cache.match('./index.html'));
    return cached || Response.error();
  }
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request, { ignoreSearch: true });
  const network = fetch(request)
    .then((response) => {
      if (response && response.ok) cache.put(request, response.clone());
      return response;
    })
    .catch(() => null);
  return cached || (await network) || Response.error();
}
