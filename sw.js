// Opens EQ Player without a connection. With one, the page always comes fresh from the host; the copy is only the fallback.
const CACHE = 'eqp-1', PAGE = ['./', 'icon.png', 'manifest.webmanifest'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(PAGE)).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(l => Promise.all(l.filter(k => k !== CACHE && k !== 'eqp-pics').map(k => caches.delete(k)))).then(() => self.clients.claim())));
// The host sometimes checks the browser with a page of its own first. That one has to show, or the check never ends.
const check = x => x.headers.get('x-vercel-mitigated') === 'challenge';
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url), page = r.mode === 'navigate';
  if (r.method !== 'GET' || u.origin !== location.origin || /\/api\//.test(u.pathname) || page && !/\/(index\.html)?$/.test(u.pathname)) return;      // another file that's opened isn't the app
  if (/\/voice\d+\.\w+$/.test(u.pathname)) return e.respondWith(caches.open(CACHE).then(c => c.match(r).then(o => o || fetch(r).then(async x => { if (x.status === 200) await c.put(r, x.clone()).catch(() => {}); return x; }))));      // big, and a new one gets a new name
  const key = page ? './' : r, cache = caches.open(CACHE), old = cache.then(c => c.match(key)), net = fetch(r), copy = net.then(x => x.status === 200 && !check(x) ? x.clone() : null);
  e.waitUntil(Promise.all([copy, old, cache]).then(([x, o, c]) => x && o && c.put(key, x)).catch(() => {}));       // also when the answer comes too late to be shown
  e.respondWith(old.then(o => !o ? net : Promise.race([net.then(x => x.ok || page && check(x) ? x : o, () => o), new Promise(ok => setTimeout(() => ok(o), 5000))])));
});
