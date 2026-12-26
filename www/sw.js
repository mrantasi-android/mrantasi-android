const CACHE_STATIC = 'mrantasi-shell-v17';
const CACHE_TILES = 'mrantasi-tiles-v1';
const SHELL_FILES = [
  './',
  './index.html',
  './js/config.js',
  './js/api-client.js',
  './js/native-bridge.js',
  './js/mobile-nav.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_STATIC).then((cache) =>
      Promise.all(
        SHELL_FILES.map((url) =>
          fetch(new Request(url, { cache: 'reload' }))
            .then((res) => (res && res.ok ? cache.put(url, res) : null))
            .catch(() => {})
        )
      )
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_STATIC && k !== CACHE_TILES).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

async function cleanRedirectResponse(res) {
  if (!res || !res.redirected) return res;
  const buf = await res.arrayBuffer();
  return new Response(buf, {
    status: res.status,
    statusText: res.statusText,
    headers: res.headers
  });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.hostname.includes('api.mrantasi.my.id') || url.hostname.includes('firebase')) return;

  if (url.hostname.includes('tile.openstreetmap.org') || url.hostname.includes('arcgisonline.com')) {
    event.respondWith(
      caches.open(CACHE_TILES).then((cache) =>
        cache.match(req).then((hit) => {
          const net = fetch(req).then((res) => {
            if (res && res.ok) cache.put(req, res.clone());
            return res;
          }).catch(() => hit);
          return hit || net;
        })
      )
    );
    return;
  }

  if (url.origin === self.location.origin) {
    event.respondWith((async () => {
      // Network-First untuk navigasi halaman & file JS agar selalu dapat versi terbaru
      if (req.mode === 'navigate') {
        try {
          const netRes = await fetch(req);
          const cleanRes = await cleanRedirectResponse(netRes);
          if (cleanRes && cleanRes.ok) {
            const cache = await caches.open(CACHE_STATIC);
            cache.put(req, cleanRes.clone());
          }
          return cleanRes;
        } catch (e) {
          const cachedPage = await caches.match(req, { ignoreSearch: true });
          return cachedPage || caches.match('./index.html');
        }
      }

      if (url.pathname.endsWith('.js')) {
        try {
          const netRes = await fetch(req.url, { cache: 'no-cache' });
          const cleanRes = await cleanRedirectResponse(netRes);
          if (cleanRes && cleanRes.ok) {
            const cache = await caches.open(CACHE_STATIC);
            cache.put(req, cleanRes.clone());
          }
          return cleanRes;
        } catch (e) {
          const cachedJs = await caches.match(req, { ignoreSearch: true });
          return cachedJs || new Response('', { status: 504 });
        }
      }

      const hit = await caches.match(req, { ignoreSearch: true });
      if (hit) return hit;
      const netRes = await fetch(req);
      const cleanRes = await cleanRedirectResponse(netRes);
      if (cleanRes && cleanRes.ok) {
        const cache = await caches.open(CACHE_STATIC);
        cache.put(req, cleanRes.clone());
      }
      return cleanRes;
    })());
  }
});
