// Opens EQ Player without a connection. With one, the page always comes fresh from the host; the copy is only the fallback.
const CACHE = 'eqp-1', PAGE = ['./', 'icon.png', 'manifest.webmanifest'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(PAGE)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(l => Promise.all(l.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin || /\/api\//.test(u.pathname)) return;
  const key = r.mode === 'navigate' ? './' : r;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE), old = await cache.match(key);
    const net = fetch(r).then(x => { if (x.ok && old) cache.put(key, x.clone()); return x; });
    if (!old) return net;
    net.catch(() => {});
    return Promise.race([net.then(x => x.ok ? x : old, () => old), new Promise(ok => setTimeout(() => ok(old), 5000))]);
  })());
});
