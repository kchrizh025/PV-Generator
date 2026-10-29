/* Service worker: keeps the app itself available offline.
   Vouchers and the log are NOT cached here; app.js stores those in IndexedDB.
   Bump VERSION whenever any file listed in SHELL changes. */
const VERSION = 'pv-shell-v4';
const SHELL = [
  '/', '/index.html', '/style.css', '/app.js', '/manifest.json',
  '/vendor/html2canvas.min.js', '/vendor/jspdf.umd.min.js',
  '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png'
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(VERSION)
      .then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' }))))   // bypass the HTTP cache so we store fresh copies
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('pv-shell-') && k !== VERSION).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Stale-while-revalidate: open instantly from the saved copy (even when the Render server is asleep),
// and refresh the saved copy in the background for the next visit.
self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/healthz') return;   // data always goes to the network

  const key = req.mode === 'navigate' ? '/index.html' : req;
  e.respondWith(
    caches.open(VERSION).then(async cache => {
      const cached = await cache.match(key, { ignoreSearch: true });
      const refresh = fetch(req).then(res => {
        if (res && res.ok && res.type === 'basic') cache.put(key, res.clone());
        return res;
      }).catch(() => null);
      if (cached) { e.waitUntil(refresh); return cached; }
      return (await refresh) || new Response('Offline and this page has not been saved yet. Open the app once while online.', { status: 503, headers: { 'Content-Type': 'text/plain' } });
    })
  );
});
