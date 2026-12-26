// sw.js: offline support for Bex Motors. Scope is this folder only.
// Cache names start with "bex-"; only old "bex-" caches are deleted (the EQ player shares the origin).
const CACHE = 'bex-motors-v1';
const SHELL = ['./', './index.html', './style.css', './app.js', './store.js', './circuits.js', './manifest.webmanifest', './icon.svg'];

// Small data files are precached; codes/XX.json and the big files are cached when first used
// (or by "Download everything for offline use" in More). A missing file never fails the install.
const PRECACHE_DATA = ['codes.json', 'pids.json', 'vin.json', 'ref.json', 'makes.json', 'credits.json', 'engines.json', 'links.json', 'codes-make.json'];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await c.addAll(SHELL);
    await Promise.all(PRECACHE_DATA.map((f) => c.add('./data/' + f).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith('bex-') && k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const scope = new URL(self.registration.scope).pathname;
  if (!url.pathname.startsWith(scope)) return;
  event.respondWith(answer(req));
});

// Stale-while-revalidate: answer from cache at once, refresh the copy in the background.
// Missing files (404) are never cached, so an optional data file can appear later.
async function answer(req) {
  const cache = await caches.open(CACHE);
  const isNav = req.mode === 'navigate';
  const cached = await cache.match(req, { ignoreSearch: isNav });
  const fresh = fetch(req).then((res) => {
    if (res.ok && res.type === 'basic') cache.put(req, res.clone());
    return res;
  }).catch(() => null);
  if (cached) { fresh.catch(() => {}); return cached; }
  const res = await fresh;
  if (res) return res;
  if (isNav) {
    const shell = await cache.match('./index.html');
    if (shell) return shell;
  }
  return new Response('Offline and not cached yet.', { status: 503, statusText: 'Offline' });
}
