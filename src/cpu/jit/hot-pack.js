// Hot pack: the regions a game spends its time in, translated ahead into one WebAssembly module served as a file
// (docs/hot-pack.md). V8 keeps the optimized (TurboFan) code of a module only when it was streamed from a URL: a pack
// fetched with compileStreaming starts, from the second launch on, with the machine code earlier sessions ended with —
// nothing to translate, no Liftoff phase, no optimizing compiler working beside the game while it starts. The regions
// the background translator makes in the page (bg-translate.js) are built in memory: V8 never keeps theirs.
//
// A pack is a function of: the translator (its sources and options: `key`, as the code cache's), the code bytes of its
// regions at their addresses, and the ids of the fast APIs run inline (their thunks' addresses are in the code). It is
// built from a machine that has the game's modules loaded (buildHotPack) and checked region by region against the
// machine that takes it (packItems): the module at the same base, the same bytes, the same fast API behind each thunk —
// a region that differs is left out, and the ordinary paths translate it. What the emulator installs is what a batch of
// the background translator is (Jit.bgInstall), compared byte for byte once more there.
//
// Table indexes: the bodies of x87 regions name their table index (the slot of their next x87-mode version,
// translate.js patchAltSlot), so a pack's regions have fixed ones: 0 .. n - 1, reserved by the Jit before any other
// (Jit.reservePack).
import { THUNK_BASE, THUNK_SIZE } from '../memory.js';
import { FAST_TABLE } from './runtime.js';
import { translateRegion, buildRegionModule } from './translate.js';

/** the format of a pack's metadata */
export const PACK_VERSION = 1;
/** bounds of a pack: regions, bytes of WebAssembly */
export const PACK_REGIONS = 4096, PACK_BYTES = 28 * 1024 * 1024;

/** Two 32-bit lanes over bytes (64 bits in all): the identity of a region's code. */
export function codeHash(u8, spans) {
  let h1 = 0x9e3779b9, h2 = 0x85ebca6b, n = 0;
  for (const [lo, hi] of spans) {
    for (let a = lo; a < hi; a++, n++) {
      const v = u8[a];
      h1 = Math.imul(h1 ^ v, 0x01000193); h1 ^= h1 >>> 15;
      h2 = Math.imul(h2 + v + 1, 0xcc9e2d51); h2 = (h2 << 13) | (h2 >>> 19);
    }
  }
  h1 ^= n; h2 ^= Math.imul(n, 0x1b873593);
  h1 = Math.imul(h1 ^ (h1 >>> 16), 0x85ebca6b); h2 = Math.imul(h2 ^ (h2 >>> 16), 0xc2b2ae35);
  return [(h1 ^ (h1 >>> 13)) >>> 0, (h2 ^ (h2 >>> 13)) >>> 0];
}

/**
 * Translate `list` ([entry, x87 mode or null], the hottest first) into a pack. An entry that is a block of a region
 * already in the pack is passed over (entered there through the block hash), as one that does not translate or lies
 * outside `modules` ([{ name, base, size }]). `opts`: the translation options of the machine that will take it
 * (Jit.translateOptsBase without its heat and visit flags); `heat` shapes the regions.
 * @returns {{ wasm: Uint8Array, meta: object }}
 */
export function buildHotPack(mem, list, { opts, heat = null, modules, key = '', shared = true, maxRegions = PACK_REGIONS, maxBytes = PACK_BYTES }) {
  const codes = [], regions = [], covered = new Set();
  let bytes = 0;
  const modOf = (a) => modules.findIndex((m) => a >= m.base && a < m.base + m.size);
  for (const [eip0, mode] of list) {
    if (codes.length >= maxRegions || bytes >= maxBytes) break;
    const eip = eip0 >>> 0;
    if (covered.has(eip)) continue;
    const mod = modOf(eip); if (mod < 0) continue;
    let t;
    try { t = translateRegion(mem, eip, { ...opts, heat, visit: false, visitSlots: null, fnIdx: codes.length, fpcAssume: mode ?? null }); } catch { continue; }
    // (a region spanning two modules — a call through a patched import — depends on both bases: left out)
    if (!t.blocks.length || t.blocks.some((b) => modOf(b.eip) !== mod)) continue;
    const base = modules[mod].base, deps = [];
    for (let i = 0; i + 2 < t.deps.length; i += 3) if (t.deps[i + 2] < 0x100) deps.push(t.deps[i + 1] >>> 0, t.deps[i + 2]); // (thunk, fast API id; a library kernel checks itself at run time)
    const blocks = []; for (const b of t.blocks) blocks.push(b.eip - base, b.end - b.eip, b.index);
    regions.push({ m: mod, e: eip - base, a: mode ?? null, f: t.fpcAssume ?? null, b: blocks, d: deps, h: codeHash(mem.u8, t.blocks.map((b) => [b.eip, b.end])), n: t.stats.native, i: t.stats.fallback });
    codes.push(t.code); bytes += t.code.length;
    for (const b of t.blocks) covered.add(b.eip);
  }
  const wasm = buildRegionModule(codes, codes.map(() => ''), shared);
  return { wasm, meta: { v: PACK_VERSION, key, modules: modules.map((m) => ({ name: m.name.toLowerCase(), base: m.base, size: m.size })), regions } };
}

/**
 * The regions of a pack this machine can take now, as a background batch's items (Jit.bgInstallNow): `loaded` maps the
 * loaded modules' lower-case names to { base, size }; `done` (a Uint8Array, one byte per region) marks the regions
 * settled — taken or refused for good — so that a later call, once more modules are loaded, looks at the others only.
 */
export function packItems(mem, meta, loaded, done) {
  const u8 = mem.u8, items = [];
  const at = meta.modules.map((m) => { const l = loaded.get(m.name); return !l ? 0 : l.base === m.base && l.size === m.size ? 1 : -1; });
  for (let k = 0; k < meta.regions.length; k++) {
    if (done[k]) continue;
    const r = meta.regions[k], where = at[r.m];
    if (where === 0) continue; // (its module is not loaded yet)
    done[k] = 1;
    if (where < 0) continue;
    const base = meta.modules[r.m].base, blocks = [], spans = []; let n = 0;
    for (let i = 0; i < r.b.length; i += 3) { const eip = base + r.b[i], end = eip + r.b[i + 1]; blocks.push({ eip, end, index: r.b[i + 2] }); spans.push([eip, end]); n += end - eip; }
    const h = codeHash(u8, spans);
    if (h[0] !== r.h[0] || h[1] !== r.h[1]) continue;
    let ok = true;
    for (let i = 0; i < r.d.length && ok; i += 2) ok = u8[FAST_TABLE + (r.d[i] - THUNK_BASE) / THUNK_SIZE] === r.d[i + 1];
    if (!ok) continue;
    const snap = new Uint8Array(n); let o = 0; for (const [lo, hi] of spans) { snap.set(u8.subarray(lo, hi), o); o += hi - lo; }
    items.push({ eip: base + r.e, fnIdx: k, fpc: r.f, k, blocks, snap, stats: { native: r.n, fallback: r.i, calls: null, counters: undefined, visits: undefined } });
  }
  return items;
}
