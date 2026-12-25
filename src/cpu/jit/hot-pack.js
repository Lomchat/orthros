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
// translate.js patchAltSlot), so a pack's regions have fixed ones: PACK_REGIONS from Jit.packBase on, reserved by the Jit
// before any other (Jit.reservePack).
import { THUNK_BASE, THUNK_SIZE } from '../memory.js';
import { FAST_TABLE } from './runtime.js';
import { translateRegion, buildRegionModule, discoverRegion } from './translate.js';

/** the format of a pack's metadata */
export const PACK_VERSION = 1;
/** bounds of a pack: regions, bytes of WebAssembly */
export const PACK_REGIONS = 4096, PACK_BYTES = 28 * 1024 * 1024;
/** the part of a pack's time whose regions are optimized as soon as it is made (bg-translate.js warmPack: meta.warm of them, the first) */
const WARM_SHARE = 0.98;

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
 * Which regions the game spends its time in, sampled where time slices end (Jit.hotSample: each a fixed number of guest
 * instructions): shares of each window (tick: the page's half second), summed — so that a minute of play weighs a
 * minute, whatever the instructions a map's load runs through. By table index; list(): what a pack is made of.
 */
export class HotCounts {
  constructor() { this.win = new Uint16Array(8192); this.score = new Float32Array(8192); this.touched = []; this.n = 0; this.windows = 0; }
  sample(fnIdx) {
    if (fnIdx >= this.win.length) { let n = this.win.length; while (n <= fnIdx) n *= 2; const w = new Uint16Array(n), s = new Float32Array(n); w.set(this.win); s.set(this.score); this.win = w; this.score = s; }
    if (this.win[fnIdx] === 0) this.touched.push(fnIdx);
    if (this.win[fnIdx] < 0xffff) this.win[fnIdx]++;
    this.n++;
  }
  /** the end of a window; one with few samples (the game waited) is left to the next */
  tick() {
    if (this.n < 50) return;
    for (const f of this.touched) { this.score[f] += this.win[f] / this.n; this.win[f] = 0; }
    this.touched.length = 0; this.n = 0; this.windows++;
  }
  /** [entry, x87 mode, share of the time] of the regions of `byFn` (table index -> region) seen, the most time first */
  list(byFn) {
    const out = [];
    for (let f = 0; f < this.score.length; f++) { const s = this.score[f]; if (s > 0) { const r = byFn.get(f); if (r) out.push([r.entry, r.fpc, s / this.windows]); } }
    return out.sort((a, b) => b[2] - a[2]);
  }
}

/** the bytes of `blocks`, one after the other */
function bytesOf(u8, blocks) { let n = 0; for (const b of blocks) n += b.end - b.eip; const out = new Uint8Array(n); let o = 0; for (const b of blocks) { out.set(u8.subarray(b.eip, b.end), o); o += b.end - b.eip; } return out; }
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * A pack in the making: `list` ([entry, x87 mode or null, share of the time], the hottest first) translated a few regions at a time (step), then
 * put in one module (finish). An entry that is a block of a region already in the pack is passed over (entered there
 * through the block hash), as one that does not translate or lies outside `modules` ([{ name, base, size }]). `opts`: the
 * translation options of the machine that will take it (Jit.translateOptsBase without its heat and visit flags); `heat`
 * shapes the regions; `fnBase`: the table index of the first (Jit.packBase).
 */
export class PackBuilder {
  constructor(mem, list, { opts, heat = null, modules, key = '', shared = true, fnBase = 0, maxRegions = PACK_REGIONS, maxBytes = PACK_BYTES }) {
    Object.assign(this, { mem, list, opts, heat, modules, key, shared, fnBase, maxRegions, maxBytes, i: 0, bytes: 0, took: 0, shares: [], codes: [], regions: [], covered: new Set() });
  }
  /** `n` entries more; true once there is nothing left to take */
  step(n = Infinity) {
    const { mem, list, modules, codes, regions, covered } = this, modOf = (a) => modules.findIndex((m) => a >= m.base && a < m.base + m.size);
    for (const end = Math.min(list.length, this.i + n); this.i < end; this.i++) {
      if (codes.length >= this.maxRegions || this.bytes >= this.maxBytes) return true;
      const mode = list[this.i][1], eip = list[this.i][0] >>> 0, share = list[this.i][2] ?? 0;
      if (covered.has(eip)) { this.took += share; continue; }
      const mod = modOf(eip); if (mod < 0) continue;
      // (the game runs meanwhile: the bytes read before the translation are to be there after it — a code rewritten under it
      // would be kept under the new code's hash)
      const o = { ...this.opts, heat: this.heat, visit: false, visitSlots: null, fnIdx: this.fnBase + codes.length, fpcAssume: mode ?? null };
      let t, was;
      try { const found = discoverRegion(mem, eip, o).blocks; was = bytesOf(mem.u8, found); t = translateRegion(mem, eip, o); if (!same(found.flatMap((b) => [b.eip, b.end]), t.blocks.flatMap((b) => [b.eip, b.end])) || !same(was, bytesOf(mem.u8, t.blocks))) continue; } catch { continue; }
      // (a region spanning two modules — a call through a patched import — depends on both bases: left out)
      if (!t.blocks.length || t.blocks.some((b) => modOf(b.eip) !== mod)) continue;
      const base = modules[mod].base, deps = [];
      for (let i = 0; i + 2 < t.deps.length; i += 3) if (t.deps[i + 2] < 0x100) deps.push(t.deps[i + 1] >>> 0, t.deps[i + 2]); // (thunk, fast API id; a library kernel checks itself at run time)
      const blocks = []; for (const b of t.blocks) blocks.push(b.eip - base, b.end - b.eip, b.index);
      regions.push({ m: mod, e: eip - base, a: mode ?? null, f: t.fpcAssume ?? null, b: blocks, d: deps, h: codeHash(was, [[0, was.length]]), n: t.stats.native, i: t.stats.fallback, s: t.code.length });
      codes.push(t.code); this.shares.push(share); this.bytes += t.code.length; this.took += share;
      for (const b of t.blocks) covered.add(b.eip);
    }
    return this.i >= list.length;
  }
  /** (share: the part of the time of `list` it holds — less than all of it when some regions cannot be in a pack, or it is full) @returns {{ wasm: Uint8Array, meta: object }} */
  finish() {
    let all = 0; for (const x of this.list) all += x[2] ?? 0;
    let warm = 0; for (let t = 0, own = this.shares.reduce((a, s) => a + s, 0); warm < this.shares.length && t < WARM_SHARE * own; warm++) t += this.shares[warm]; // (own: without the time of entries inside a region)
    const wasm = buildRegionModule(this.codes, this.codes.map(() => ''), this.shared);
    return { wasm, meta: { v: PACK_VERSION, key: this.key, fnBase: this.fnBase, share: all > 0 ? this.took / all : 1, warm, modules: this.modules.map((m) => ({ name: m.name.toLowerCase(), base: m.base, size: m.size })), regions: this.regions } };
  }
}
/** ... all at once (tools) */
export function buildHotPack(mem, list, o) { const b = new PackBuilder(mem, list, o); b.step(); return b.finish(); }

/**
 * The regions of a pack this machine can take now, as a background batch's items (Jit.bgInstallNow): `loaded` maps the
 * loaded modules' lower-case names to { base, size }; `done` (a Uint8Array, one byte per region) marks the regions
 * settled — taken or refused for good — so that a later call, once more modules are loaded, looks at the others only; at most
 * `limit` of them this time (their order: the hottest first).
 */
export function packItems(mem, meta, loaded, done, limit = Infinity) {
  const u8 = mem.u8, items = [];
  const at = meta.modules.map((m) => { const l = loaded.get(m.name); return !l ? 0 : l.base === m.base && l.size === m.size ? 1 : -1; });
  for (let k = 0; k < meta.regions.length && items.length < limit; k++) {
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
    items.push({ eip: base + r.e, fnIdx: (meta.fnBase ?? 0) + k, fpc: r.f, k, blocks, snap, stats: { native: r.n, fallback: r.i, calls: null, counters: undefined, visits: undefined } });
  }
  return items;
}
