// Tens PWA — versioned shell, safe offline responses and explicit update activation.
const CACHE_VERSION = 'v145';
const STATIC_CACHE = `tens-static-${CACHE_VERSION}`;
const RUNTIME_CACHE = `tens-runtime-${CACHE_VERSION}`;
const base = self.registration.scope;
const asset = path => new URL(path, base).href;
const INDEX = asset('./index.html');
const VERSION = asset('./version.json');
const OPTIONAL_ASSETS = ['./manifest.webmanifest', './icons/icon-192.png', './icons/icon-512.png'];
const offline = () => new Response('Offline', {status: 503, headers: {'Content-Type': 'text/plain; charset=utf-8'}});

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    // Do not install a partial or mismatched release.
    const [page, version] = await Promise.all([INDEX, VERSION].map(url => fetch(url, {cache:'no-store'})));
    if (!page.ok || !version.ok) throw new Error('Tens shell unavailable');
    const data = await version.clone().json();
    const html = await page.clone().text();
    const build = html.match(/const APP_VERSION\s*=\s*['"](v?\d+(?:\.\d+)*)['"]/i)?.[1];
    if (data.version !== CACHE_VERSION || build !== CACHE_VERSION) throw new Error('Tens release version mismatch');
    const cache = await caches.open(STATIC_CACHE);
    await cache.put(INDEX, page);
    await cache.put(VERSION, version);
    await Promise.allSettled(OPTIONAL_ASSETS.map(async path => {
      const url = asset(path);
      const response = await fetch(url, {cache:'no-store'});
      if (response.ok) await cache.put(url, response);
    }));
    // First installs activate normally; subsequent installs wait for Apply update.
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name => /^(tens-static-|tens-runtime-)/.test(name) &&
      ![STATIC_CACHE,RUNTIME_CACHE].includes(name)).map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data === 'SKIP_WAITING' || event.data?.type === 'SKIP_WAITING') event.waitUntil(self.skipWaiting());
  if (event.data?.type === 'GET_VERSION' && event.ports[0]) event.ports[0].postMessage({version:CACHE_VERSION});
});

async function networkFirst(request, key, {allowCached = true} = {}) {
  const cache = await caches.open(STATIC_CACHE);
  try {
    const response = await fetch(request, {cache:'no-store'});
    if (response.ok) {
      try { await cache.put(key, response.clone()); } catch (err) { console.warn('Tens cache write failed:', err); }
      return response;
    }
    if (response.status < 500 || !allowCached) return response;
  } catch (err) { /* offline fallback below */ }
  return (allowCached && await cache.match(key)) || offline();
}

async function cacheFirst(request) {
  const staticCache = await caches.open(STATIC_CACHE);
  const runtimeCache = await caches.open(RUNTIME_CACHE);
  const cached = await staticCache.match(request) || await runtimeCache.match(request);
  if (cached) return cached;
  try {
    const response = await fetch(request);
    if (response.ok) {
      try { await runtimeCache.put(request, response.clone()); } catch (err) { console.warn('Tens cache write failed:', err); }
    }
    return response;
  } catch (err) { return offline(); }
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !url.href.startsWith(base)) return;
  const path = url.pathname;
  if (path === new URL(VERSION).pathname) {
    // A stale manifest must not report "up to date" while offline.
    event.respondWith(networkFirst(request, VERSION, {allowCached:false}));
  } else if (path === new URL(asset('./sw.js')).pathname) {
    event.respondWith(networkFirst(request, asset('./sw.js')));
  } else if (request.mode === 'navigate' || path === new URL(INDEX).pathname) {
    event.respondWith(networkFirst(request, INDEX));
  } else {
    event.respondWith(cacheFirst(request));
  }
});
