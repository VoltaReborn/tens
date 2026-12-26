// Tens PWA — versioned shell, safe offline responses and explicit update activation.
const CACHE_VERSION = 'v147';
const STATIC_CACHE = `tens-static-${CACHE_VERSION}`;
const base = self.registration.scope;
const asset = path => new URL(path, base).href;
const INDEX = asset('./index.html');
const VERSION = asset('./version.json');
const INSTALL_ASSETS = ['./manifest.webmanifest', './icons/icon-192.png', './icons/icon-512.png'].map(asset);
const PREVIEWS = ['./screenshots/mobile-720x1280.png','./screenshots/wide-1280x720.png'].map(asset);
const buildOf = html => html.match(/const APP_VERSION\s*=\s*['"](v?\d+(?:\.\d+)*)['"]/i)?.[1];
const offline = () => new Response('Offline', {status: 503, headers: {'Content-Type': 'text/plain; charset=utf-8'}});

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    // Do not install a partial or mismatched release.
    const urls = [INDEX, VERSION, ...INSTALL_ASSETS];
    // Drain each body as its headers arrive, even on connection-limited networks.
    const controller = new AbortController();
    const timer = setTimeout(()=>controller.abort(), 25000);
    const responses = await Promise.all(urls.map(async url => {
      const source = new URL(url);
      source.searchParams.set('tensBuild', CACHE_VERSION);
      const response = await fetch(source,{cache:'no-store',redirect:'error',signal:controller.signal});
      if (!response.ok) throw new Error('Tens shell unavailable');
      const probe = response.clone();
      if (url===INDEX) {
        if (buildOf(await probe.text())!==CACHE_VERSION) throw new Error('Tens page version mismatch');
      } else if (url===VERSION) {
        const data = await probe.json();
        if (data.version!==CACHE_VERSION || (data.label && data.label!==data.version)) throw new Error('Tens version mismatch');
      } else if (url===INSTALL_ASSETS[0]) {
        const config = await probe.json();
        if (!config.icons?.length || !config.start_url) throw new Error('Tens manifest unavailable');
      } else {
        const bytes = await probe.arrayBuffer();
        if (bytes.byteLength<24 || new DataView(bytes).getUint32(0)!==0x89504e47) throw new Error('Invalid Tens icon');
      }
      return response;
    })).finally(()=>clearTimeout(timer));
    const cache = await caches.open(STATIC_CACHE);
    await Promise.all(urls.map((url,i) => cache.put(url,responses[i])));
    // Later installs wait for a safe handoff or for all windows to close.
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name => /^tens-(static|runtime)-v\d+(?:\.\d+)*$/.test(name) &&
      name !== STATIC_CACHE).map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data === 'SKIP_WAITING' || event.data?.type === 'SKIP_WAITING') event.waitUntil(self.skipWaiting());
  if (event.data?.type === 'GET_VERSION' && event.ports[0]) event.ports[0].postMessage({version:CACHE_VERSION});
});

// Keep the offline copy in Cache Storage but do not let the HTTP page cache
// reuse a worker navigation across releases. The query is never a cache key.
async function navigationShell() {
  const response=await cachedAsset(INDEX);
  if (!response.ok) return response;
  const headers=new Headers(response.headers);
  headers.set('Cache-Control','no-store');
  for (const key of ['content-encoding','content-length','etag','expires','last-modified']) headers.delete(key);
  return new Response(response.body,{status:response.status,headers});
}

// The active shell is immutable. Only a verified worker can replace it. If the
// browser evicts storage, restore the matching shell from its canonical URL.
async function cachedAsset(url) {
  const cache = await caches.open(STATIC_CACHE);
  const cached = await cache.match(url);
  if (cached) return cached;
  try {
    const response = await fetch(url,{cache:'no-store',redirect:'error'});
    if (!response.ok) return offline();
    if (url===INDEX && buildOf(await response.clone().text())!==CACHE_VERSION) {
      // No previous shell is available. Allow a synchronized new release to
      // bootstrap its own worker, without writing it into this version's cache.
      const version = await fetch(VERSION,{cache:'no-store'});
      const remote = version.ok && (await version.json()).version;
      if (!remote || buildOf(await response.clone().text())!==remote) return offline();
      return response;
    }
    try { await cache.put(url,response.clone()); } catch (err) { /* quota: still allow online play */ }
    return response;
  } catch (err) { return offline(); }
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !url.href.startsWith(base)) return;
  const key = url.origin + url.pathname;
  if (key === VERSION || (key===INDEX && request.mode!=='navigate' && url.searchParams.has('refresh'))) {
    // The version check and pre-reload release probe always need the network.
    event.respondWith(fetch(request,{cache:'no-store'}).catch(offline));
  } else if (key===base || key===INDEX) {
    event.respondWith(request.mode==='navigate' ? navigationShell() : cachedAsset(INDEX));
  } else if (INSTALL_ASSETS.includes(key) || PREVIEWS.includes(key)) {
    event.respondWith(cachedAsset(key));
  }
});
