// Offline cache for the website version (GitHub Pages). Not used by the single-file build or the local dev server.
// The page shell (html, code, three.js) is stored on install; every asset is stored the first time it is fetched,
// and the settings button "СКАЧАТЬ ВСЁ" stores the rest (list: files.json, written by tools/site.ps1).
// VERSION is replaced by tools/site.ps1 on every publish: a new version drops the old cache.
const VERSION = '20261211204541';
const CACHE = 'apex-' + VERSION;
const SHELL = ['./', './index.html', './files.json'];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await c.addAll(SHELL);
    // code + libraries (small): precache so the game starts offline after the first visit
    try {
      const list = await (await fetch('./files.json', { cache: 'no-store' })).json();
      await c.addAll(list.shell.map((f) => './' + f));
    } catch {}
    self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('apex-') && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const r = e.request;
  if (r.method !== 'GET' || new URL(r.url).origin !== location.origin) return; // online play (PeerJS) etc. goes to the network
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    const hit = await c.match(r, { ignoreSearch: true });
    if (hit) return hit;
    const res = await fetch(r);
    if (res.ok && res.status === 200) c.put(r, res.clone());
    return res;
  })());
});
