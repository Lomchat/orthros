// Where a game's hot pack is kept from one visit to the next (docs/hot-pack.md). V8 keeps the machine code its optimizing
// compiler made of a module, and gives it back at the next visits, for a module compiled (WebAssembly.compileStreaming) from
// a server's answer kept in the browser's HTTP cache, and for no other: not one read from the Cache Storage, directly or
// through a service worker, nor from the Origin Private File System (measured 2026-12-25). So the browser that made a pack
// leaves it on the server, under its bytes' SHA-256 (src/server/hot-code-store.js), and reads it back at that address: once
// to put it in its HTTP cache, then, its machine code written beside it (bg-translate.js finishPack), at each visit from there.
//
// Until then, and for a visit where the HTTP cache no longer has it or a link too thin to send it, a copy in the Cache Storage:
// `/hotcode/<game>.json` (hot-pack.js's metadata, the module's SHA-256, its address on the server once its machine code is
// written) and `/hotcode/<game>.<SHA-256>.wasm`, the module itself: in place from the start all the same, in V8's baseline
// code. Named by its hash, a module is never read with the metadata of another (another tab, a pack made meanwhile): that
// would run the wrong function for a region.

const CACHE = 'orthros-hotcode';
const keyOf = (name, file) => `/hotcode/${encodeURIComponent(name)}${file}`;
/** under this rate (Mbit/s, the browser's estimate) a pack — ~5 MB sent, ~4 MB read back — is not left on the server */
const LEAST_MBPS = 3;

/** the bytes kept for each game (Map: name -> bytes), and those of game `name` removed: the page's storage screen (web/data-store.js). V8's machine code is the HTTP cache's, not told by the browser. */
export async function hotCodeSizes() {
  const out = new Map(); if (typeof caches === 'undefined' || !(await caches.has(CACHE))) return out;
  const c = await caches.open(CACHE);
  for (const k of await c.keys()) { const m = /^\/hotcode\/([^/]+?)(?:\.[0-9a-f]{64}\.wasm|\.json)$/.exec(new URL(k.url).pathname); if (m) { const g = decodeURIComponent(m[1]); out.set(g, (out.get(g) ?? 0) + (Number((await c.match(k))?.headers.get('Content-Length')) || 0)); } }
  return out;
}
export async function clearHotCode(name) {
  if (typeof caches === 'undefined' || !(await caches.has(CACHE))) return;
  const c = await caches.open(CACHE); await c.delete(keyOf(name, '.json')); await dropModules(c, name);
}
/** the modules of game `name` but the one of hash `but` */
async function dropModules(c, name, but = null) {
  const at = keyOf(name, '.');
  for (const k of await c.keys()) { const p = new URL(k.url).pathname; if (p.startsWith(at) && /^[0-9a-f]{64}\.wasm$/.test(p.slice(at.length)) && p !== keyOf(name, `.${but}.wasm`)) await c.delete(k); }
}
const shaOf = async (wasm) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', wasm))].map((b) => b.toString(16).padStart(2, '0')).join('');

/** `wasm` left on the server for game `name` and in the HTTP cache: its address, or null (no such server, a thin link, refused: the local copy serves) */
async function leave(name, sha, wasm) {
  const link = navigator.connection; if (link && (link.saveData || link.downlink < LEAST_MBPS)) return null;
  const url = `/api/hotcode/${encodeURIComponent(name)}/${sha}.wasm`;
  const read = async () => { const r = await fetch(url, { priority: 'low' }); await r.arrayBuffer(); return r.ok; }; // (into the HTTP cache)
  if (await read()) return url;
  const body = await new Response(new Response(wasm).body.pipeThrough(new CompressionStream('gzip'))).blob();
  return (await fetch(url, { method: 'POST', body, priority: 'low' })).ok && (await read()) ? url : null;
}
const compileKept = (url) => WebAssembly.compileStreaming(fetch(url, { cache: 'only-if-cached', mode: 'same-origin' }));
const json = (o) => { const s = JSON.stringify(o); return new Response(s, { headers: { 'Content-Type': 'application/json', 'Content-Length': String(s.length) } }); };

/** the browser's (null where there is none: Node, a page without a secure context) */
export function browserHotStore() {
  if (typeof caches === 'undefined' || typeof WebAssembly.compileStreaming !== 'function') return null;
  return {
    /** the pack of game `name` made under `key`: { module, meta, from }, or null; `from` 'cache': with its machine code; 'copy': without, `sha` and `bytes()` to finish it later */
    async load(name, key) {
      const c = await caches.open(CACHE), j = await c.match(keyOf(name, '.json')); if (!j) return null;
      const { url, sha, meta } = await j.json(); if (meta.key !== key) return null;
      // (from the HTTP cache alone: the network is the starting game's)
      if (url) try { return { module: await compileKept(url), meta, from: 'cache' }; } catch { /* the copy here */ }
      // (from a buffer: V8 writes no machine code of it, piece after piece, as the game's use has it made)
      const at = keyOf(name, `.${sha}.wasm`), bytes = async () => { const r = await c.match(at); return r ? r.arrayBuffer() : null; }, b = await bytes();
      return b && { module: await WebAssembly.compile(b), meta, from: 'copy', sha, bytes };
    },
    /** the copy here of a pack just made; its SHA-256 */
    async save(name, { wasm, meta }) {
      const sha = await shaOf(wasm), c = await caches.open(CACHE);
      await c.put(keyOf(name, `.${sha}.wasm`), new Response(wasm, { headers: { 'Content-Type': 'application/wasm', 'Content-Length': String(wasm.length) } }));
      await c.put(keyOf(name, '.json'), json({ url: null, sha, meta }));
      await dropModules(c, name, sha);
      return sha;
    },
    leave: (name, sha, wasm) => leave(name, sha, wasm).catch(() => null),
    /** the pack left at `url`, compiled from the HTTP cache: V8 writes its machine code beside it */
    open: compileKept,
    /** the machine code of the pack `sha` left at `url` is written: read from there from now on (unless another took its place) */
    async finished(name, sha, url) {
      const c = await caches.open(CACHE), j = await (await c.match(keyOf(name, '.json')))?.json();
      if (j?.sha === sha) await c.put(keyOf(name, '.json'), json({ ...j, url }));
    },
  };
}
