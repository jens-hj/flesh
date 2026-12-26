// Minimal network-first Service Worker for FLESH PWA installability.
// Keeps surface.wasm, UI scripts, and /api/* strictly fresh (never serves stale hot-swapped WASM).
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  event.respondWith(fetch(req));
});
