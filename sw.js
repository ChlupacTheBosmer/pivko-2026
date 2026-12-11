// Offline copy of the guide. Network first so new builds arrive; the cached copy answers
// when the network fails or takes longer than 2.5 s (weak signal on set).
const CACHE = "pivko-content";
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || (url.origin !== location.origin && url.host !== "unpkg.com")) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const net = fetch(e.request).then(r => { if (r.ok) cache.put(e.request, r.clone()); return r; });
    const cached = await cache.match(e.request, { ignoreSearch: true });
    if (!cached) return net;
    const slow = new Promise(res => setTimeout(() => res(cached), 2500));
    return Promise.race([net.catch(() => cached), slow]);
  })());
});
