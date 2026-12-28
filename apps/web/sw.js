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

const isAppWindow = (client) =>
  client.frameType !== 'nested' && ['/', '/index.html'].includes(new URL(client.url).pathname);

async function openFlesh() {
  const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const app = all.filter(isAppWindow);
  const target = app.find((c) => c.focused) || app.find((c) => c.visibilityState === 'visible') || app[0];
  if (target) {
    try {
      return await target.focus();
    } catch (_) {
      // The window closed meanwhile, or the browser refused focus: open one instead.
    }
  }
  return self.clients.openWindow('/');
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  if (event.action === 'dismiss') return;
  event.waitUntil(openFlesh());
});

// Web Push wake-up. The payload is ignored on purpose: it passes through a third-party push service,
// so it must never need to carry anything about the workspace.
self.addEventListener('push', (event) => {
  event.waitUntil(self.registration.showNotification('FLESH', {
    body: 'An agent needs your attention',
    tag: 'flesh-push',
    icon: '/icons/icon-192.png',
    actions: [
      { action: 'open', title: 'Open' },
      { action: 'dismiss', title: 'Dismiss' },
    ],
  }));
});
