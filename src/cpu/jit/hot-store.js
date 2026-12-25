// Where a game's hot pack is kept from one visit to the next (docs/hot-pack.md): the browser's Cache Storage. V8 keeps beside
// an entry the machine code its optimizing compiler made of a module, and gives it back at the next visits, when the module
// was compiled (WebAssembly.compileStreaming) from a fetch a service worker answered with that entry: web/hotcode/sw.js, the
// service worker of /hotcode/ alone, and loader.js, the worker there that fetches and compiles. (Read directly, or from the
// Origin Private File System where the translated code cache is, a module starts over in V8's baseline code.)
//
// One pack a game: `/hotcode/<game>.json` (hot-pack.js's metadata and the address of its module) and that module, whose
// address changes with every pack (V8's code belongs to the entry).

const CACHE = 'orthros-hotcode';
const urlOf = (name, file) => `/hotcode/${encodeURIComponent(name)}${file}`;

let loader = null; // (the worker that compiled the pack in use: alive as long as this one, see web/hotcode/loader.js)
/** the pack at `url` compiled by the loader */
function compileThere(url) {
  return new Promise((res, rej) => {
    const w = new Worker('/hotcode/loader.js', { type: 'module' }), fail = (why) => { clearTimeout(t); w.terminate(); rej(new Error(why)); }, t = setTimeout(() => fail('no answer in 8 s'), 8000);
    w.onmessage = (e) => { if (!e.data.module) { fail(e.data.error); return; } clearTimeout(t); loader?.terminate(); loader = w; res(e.data.module); };
    w.onerror = (e) => fail(e.message ?? 'the loader failed');
    w.postMessage(url);
  });
}

/** the bytes kept for each game (Map: name -> bytes), and those of game `name` removed: the page's storage screen (web/data-store.js). V8's machine code beside a module is not told by the browser. */
export async function hotCodeSizes() {
  const out = new Map(); if (typeof caches === 'undefined' || !(await caches.has(CACHE))) return out;
  const c = await caches.open(CACHE);
  for (const k of await c.keys()) { const m = /^\/hotcode\/([^/]+?)(\.[0-9a-z]+\.wasm|\.json)$/.exec(new URL(k.url).pathname); if (m) { const g = decodeURIComponent(m[1]); out.set(g, (out.get(g) ?? 0) + (Number((await c.match(k))?.headers.get('Content-Length')) || 0)); } }
  return out;
}
export async function clearHotCode(name) {
  if (typeof caches === 'undefined' || !(await caches.has(CACHE))) return;
  const c = await caches.open(CACHE);
  for (const k of await c.keys()) if (new URL(k.url).pathname.startsWith(urlOf(name, '.'))) await c.delete(k);
}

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
      // (before the service worker is there — the visit that made the first pack registered it, main.js —: compiled from the entry read here)
      try { return { module: await compileThere(url), meta, kept: true }; } catch { /* below */ }
      const r = await c.match(url); if (!r) return null;
      return { module: await WebAssembly.compileStreaming(r), meta, kept: false };
    },
    async save(name, { wasm, meta }) {
      await clearHotCode(name); // (the former pack, and V8's code of it)
      const c = await caches.open(CACHE), url = urlOf(name, `.${Date.now().toString(36)}.wasm`);
      await c.put(url, new Response(wasm, { headers: { 'Content-Type': 'application/wasm', 'Content-Length': String(wasm.length) } }));
      await c.put(urlOf(name, '.json'), new Response(JSON.stringify({ url, meta }), { headers: { 'Content-Type': 'application/json' } }));
    },
  };
}
