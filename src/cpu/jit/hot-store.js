// Where a game's hot pack is kept from one visit to the next (docs/hot-pack.md). V8 keeps the machine code its optimizing
// compiler made of a module, and gives it back at the next visits, for a module compiled (WebAssembly.compileStreaming) from
// a server's answer kept in the browser's HTTP cache, and for no other: not one read from the Cache Storage, directly or
// through a service worker, nor from the Origin Private File System (measured 2026-12-25). So the browser that made a pack
// leaves it on the server, under its bytes' SHA-256 (src/server/hot-code-store.js), and reads it back at that address: once
// as it leaves it, which puts it in its HTTP cache, then at each visit from there.
//
// Beside it, in the Cache Storage: `/hotcode/<game>.json` (hot-pack.js's metadata, the module's address) and
// `/hotcode/<game>.wasm`, the module itself, for a visit where the server or the HTTP cache no longer has it, or a link too
// thin to send it: in place from the start all the same, in V8's baseline code.

const CACHE = 'orthros-hotcode';
const keyOf = (name, file) => `/hotcode/${encodeURIComponent(name)}${file}`;
/** under this rate (Mbit/s, the browser's estimate) a pack — ~5 MB sent, ~4 MB read back — is not left on the server */
const LEAST_MBPS = 3, AGAIN_MS = 180_000;

/** the bytes kept for each game (Map: name -> bytes), and those of game `name` removed: the page's storage screen (web/data-store.js). V8's machine code is the HTTP cache's, not told by the browser. */
export async function hotCodeSizes() {
  const out = new Map(); if (typeof caches === 'undefined' || !(await caches.has(CACHE))) return out;
  const c = await caches.open(CACHE);
  for (const k of await c.keys()) { const m = /^\/hotcode\/([^/]+)\.(?:wasm|json)$/.exec(new URL(k.url).pathname); if (m) { const g = decodeURIComponent(m[1]); out.set(g, (out.get(g) ?? 0) + (Number((await c.match(k))?.headers.get('Content-Length')) || 0)); } }
  return out;
}
export async function clearHotCode(name) {
  if (typeof caches === 'undefined' || !(await caches.has(CACHE))) return;
  const c = await caches.open(CACHE); await c.delete(keyOf(name, '.json')); await c.delete(keyOf(name, '.wasm'));
}

/** `wasm` left on the server for game `name`: its address there, or null (no such server, a thin link, refused: the local copy serves) */
async function leave(name, wasm) {
  const link = navigator.connection; if (link && (link.saveData || link.downlink < LEAST_MBPS)) return null;
  const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', wasm))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const url = `/api/hotcode/${encodeURIComponent(name)}/${sha}.wasm`;
  const read = async () => { const r = await fetch(url, { priority: 'low' }); await r.arrayBuffer(); return r.ok; }; // (into the HTTP cache)
  if (await read()) return url;
  const body = await new Response(new Response(wasm).body.pipeThrough(new CompressionStream('gzip'))).blob();
  return (await fetch(url, { method: 'POST', body, priority: 'low' })).ok && (await read()) ? url : null;
}
const json = (o) => { const s = JSON.stringify(o); return new Response(s, { headers: { 'Content-Type': 'application/json', 'Content-Length': String(s.length) } }); };

/** the browser's (null where there is none: Node, a page without a secure context) */
export function browserHotStore() {
  if (typeof caches === 'undefined' || typeof WebAssembly.compileStreaming !== 'function') return null;
  return {
    /** the pack of game `name` made under `key`: { module, meta, from }, or null */
    async load(name, key) {
      const c = await caches.open(CACHE), j = await c.match(keyOf(name, '.json')); if (!j) return null;
      const { url, meta } = await j.json(); if (meta.key !== key) return null;
      // (from the HTTP cache alone: the network is the starting game's)
      if (url) try { return { module: await WebAssembly.compileStreaming(fetch(url, { cache: 'only-if-cached', mode: 'same-origin' })), meta, from: 'cache' }; } catch { /* the copy here */ }
      const r = await c.match(keyOf(name, '.wasm')); if (!r) return null;
      setTimeout(async () => { // (left once more when the game has started, for the next visit)
        try {
          const wasm = await (await c.match(keyOf(name, '.wasm'))).arrayBuffer(), now = await leave(name, wasm);
          if (now && now !== url && (await (await c.match(keyOf(name, '.json')))?.json())?.url === url) await c.put(keyOf(name, '.json'), json({ url: now, meta }));
        } catch { /* next time */ }
      }, AGAIN_MS);
      return { module: await WebAssembly.compileStreaming(r), meta, from: 'copy' };
    },
    async save(name, { wasm, meta }) {
      const url = await leave(name, wasm).catch(() => null), c = await caches.open(CACHE);
      await clearHotCode(name);
      await c.put(keyOf(name, '.wasm'), new Response(wasm, { headers: { 'Content-Type': 'application/wasm', 'Content-Length': String(wasm.length) } }));
      await c.put(keyOf(name, '.json'), json({ url, meta }));
      return url;
    },
  };
}
