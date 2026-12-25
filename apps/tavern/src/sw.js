// The production build injects the complete static shell and its content hash.
const cacheName = 'tavern-shell-' + __VERSION__;
// Cloudflare redirects /index.html to /. A redirected response cannot serve a navigation.
const shellPath = path => path === '/index.html' ? '/' : path;
const files = __FILES__.map(shellPath);
self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(files.map(path => new Request(path, {cache: 'reload'})))));
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith('tavern-shell-') && name !== cacheName) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', event => {
  const {request} = event;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || request.method !== 'GET' || request.headers.has('Authorization')) return;
  const path = shellPath(url.pathname);
  if (!files.includes(path)) return;
  event.respondWith(caches.open(cacheName).then(async cache => (await cache.match(path)) ?? fetch(request)));
});
