// Where a game's hot pack is kept from one visit to the next (docs/hot-pack.md): the browser's Cache Storage, whose entries
// WebAssembly.compileStreaming takes as it takes a network answer — V8 then keeps beside the entry the machine code its
// optimizing compiler made of it, and gives it back at the next visits. (The Origin Private File System, where the
// translated code cache is, has no such thing: a module built from its bytes starts over in V8's baseline code.)
//
// One pack a game: `/hotcode/<game>.json` (hot-pack.js's metadata and the address of its module) and that module, whose
// address changes with every pack (V8's code belongs to the entry).

const CACHE = 'orthros-hotcode';
const urlOf = (name, file) => `/hotcode/${encodeURIComponent(name)}${file}`;

/** the browser's (null where there is none: Node, a page without a secure context) */
export function browserHotStore() {
  if (typeof caches === 'undefined' || typeof WebAssembly.compileStreaming !== 'function') return null;
  return {
    /** the pack of game `name` made under `key`: { module, meta }, or null */
    async load(name, key) {
      const c = await caches.open(CACHE), j = await c.match(urlOf(name, '.json'));
      if (!j) return null;
      const { url, meta } = await j.json();
      if (meta.key !== key) return null;
      const r = await c.match(url); if (!r) return null;
      return { module: await WebAssembly.compileStreaming(r), meta };
    },
    async save(name, { wasm, meta }) {
      const c = await caches.open(CACHE), url = urlOf(name, `.${Date.now().toString(36)}.wasm`);
      for (const k of await c.keys()) if (new URL(k.url).pathname.startsWith(urlOf(name, '.'))) await c.delete(k); // (the former pack, and V8's code of it)
      await c.put(url, new Response(wasm, { headers: { 'Content-Type': 'application/wasm', 'Content-Length': String(wasm.length) } }));
      await c.put(urlOf(name, '.json'), new Response(JSON.stringify({ url, meta }), { headers: { 'Content-Type': 'application/json' } }));
    },
  };
}
