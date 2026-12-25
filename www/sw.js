const CACHE_STATIC = 'mrantasi-shell-v1';
const CACHE_TILES = 'mrantasi-tiles-v1';
const SHELL_FILES = [
  './',
  './index.html',
  './laporan.html',
  './dashboard.html',
  './anggota-dashboard.html',
  './admin.html',
  './pimpinan.html',
  './js/config.js',
  './js/api-client.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_STATIC).then((cache) => cache.addAll(SHELL_FILES).catch(() => {}))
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

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Jangan intercept API Proxy atau Firebase Live Tracking
  if (url.hostname.includes('api.mrantasi.my.id') || url.hostname.includes('firebase')) return;

  // Cache tile peta OSM/Esri yang sudah pernah dibuka agar peta tetap terlihat saat offline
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

  // File lokal & vendor: Cache-First agar loading seketika
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.match(req).then((hit) =>
        hit || fetch(req).then((res) => {
          if (res && res.ok) {
            const clone = res.clone();
            caches.open(CACHE_STATIC).then((c) => c.put(req, clone));
          }
          return res;
        }).catch(() => caches.match('./index.html'))
      )
    );
  }
});
