// Lets the church TV page (/tv) open with no internet: always try the network first, and
// fall back to the last good copy. The announcement pictures are saved by tv.html, and shown from
// that saved copy here.
const CACHE = 'tv-page';
const FILES = ['/tv', '/images/logo.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  const { pathname, origin } = new URL(event.request.url);
  if (event.request.destination === 'image' && pathname.includes('/o/announcements%2F')) {
    event.respondWith(caches.open('tv-pictures')
      .then((c) => c.match(event.request.url))
      .then((saved) => saved || fetch(event.request)));
    return;
  }
  if (origin !== self.location.origin || !FILES.includes(pathname)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(event.request, { signal: AbortSignal.timeout(15000) });
      if (res.ok) await cache.put(pathname, res.clone());
      if (res.ok || res.type === 'opaqueredirect') return res;
      return (await cache.match(pathname)) || res;
    } catch (error) {
      return (await cache.match(pathname)) || Response.error();
    }
  })());
});
