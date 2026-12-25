// The service worker of /hotcode/ alone (docs/hot-pack.md; cpu/jit/hot-store.js): it answers the hot packs of this browser's
// Cache Storage — V8 keeps the machine code it made of a WebAssembly module beside a Cache Storage entry only when a fetch
// brought that entry through a service worker. Its scope is this folder: the only thing it serves is the loader's fetches; the
// site's pages, their files and the games never go through it.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('fetch', (e) => {
  if (new URL(e.request.url).pathname.endsWith('.wasm')) e.respondWith(caches.open('orthros-hotcode').then((c) => c.match(e.request)).then((r) => r ?? new Response('none', { status: 404 })));
});
