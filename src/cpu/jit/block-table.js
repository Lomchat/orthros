// The translated blocks a Jit knows, in typed arrays. A game in play has ~30 000 live regions and a million blocks; as
// JavaScript objects ({ eip, end, index } in each region, a Map entry and its { region, block } for each address, a
// triple for each visit flag) they were ~7 KB a region: over 200 MB of heap that the garbage collector marks again and
// again, in a tab that shares a small machine's memory with the game.

/**
 * The blocks of one region: an array of { eip, end, index } to its readers (length, iteration, map, some, every, [at]),
 * three words each in memory. The objects handed out are copies.
 */
export class BlockList {
  /** @param {{ eip: number, end: number, index: number }[] | Uint32Array} blocks (typed: eip, end, index of each) */
  constructor(blocks) {
    if (blocks instanceof Uint32Array) { this.w = blocks; return; }
    const w = this.w = new Uint32Array(3 * blocks.length);
    for (let i = 0, o = 0; i < blocks.length; i++, o += 3) { const b = blocks[i]; w[o] = b.eip; w[o + 1] = b.end; w[o + 2] = b.index; }
  }
  get length() { return this.w.length / 3; }
  at(i) { const w = this.w, o = 3 * i; return { eip: w[o], end: w[o + 1], index: w[o + 2] }; }
  *[Symbol.iterator]() { for (let i = 0, n = this.length; i < n; i++) yield this.at(i); }
  map(f) { const out = new Array(this.length); for (let i = 0; i < out.length; i++) out[i] = f(this.at(i), i); return out; }
  some(f) { for (let i = 0, n = this.length; i < n; i++) if (f(this.at(i), i)) return true; return false; }
  every(f) { return !this.some((b, i) => !f(b, i)); }
  /** does a block overlap [lo, hi)? */
  overlaps(lo, hi) { const w = this.w; for (let o = 0; o < w.length; o += 3) if (w[o] < hi && w[o + 1] > lo) return true; return false; }
  /** the same addresses and numbering as `other`? */
  sameAs(other) { const a = this.w, b = other.w; if (a.length !== b.length) return false; for (let o = 0; o < a.length; o += 3) if (a[o] !== b[o] || a[o + 2] !== b[o + 2]) return false; return true; }
}

const EMPTY = 0, GONE = 0xffffffff; // (no block starts at either address)
const hash = (a) => { a = Math.imul(a ^ (a >>> 15), 0x9e3779b1); return (a ^ (a >>> 13)) >>> 0; };

/**
 * Block address -> the region that holds it and the block's number there, as a Map from addresses to { region, block }:
 * open addressing over three typed arrays, the region by its table index (`byFn`: table index -> live region). `get` makes
 * the object it returns.
 */
export class BlockMap {
  /** @param {Map<number, any>} byFn */
  constructor(byFn, bits = 12) { this.byFn = byFn; this.alloc(bits); }
  alloc(bits) { const n = 1 << bits; this.mask = n - 1; this.keys = new Uint32Array(n); this.fns = new Uint32Array(n); this.idx = new Uint16Array(n); this.size = 0; this.used = 0; }
  /** the slot holding `eip`, or -1 */
  find(eip) {
    const { keys, mask } = this;
    for (let i = hash(eip) & mask; ; i = (i + 1) & mask) { const k = keys[i]; if (k === eip) return i; if (k === EMPTY) return -1; }
  }
  has(eip) { return this.find(eip >>> 0) >= 0; }
  get(eip) { const i = this.find(eip >>> 0); if (i < 0) return undefined; const region = this.byFn.get(this.fns[i]); return region && { region, block: this.idx[i] }; }
  /** the block at `eip` is number `block` of the region at table index `fnIdx` */
  put(eip, fnIdx, block) {
    eip >>>= 0;
    let i = this.find(eip);
    if (i < 0) {
      if ((this.used + 1) * 4 > (this.mask + 1) * 3) this.grow();
      const { keys, mask } = this;
      for (i = hash(eip) & mask; keys[i] !== EMPTY && keys[i] !== GONE; i = (i + 1) & mask);
      if (keys[i] === EMPTY) this.used++;
      keys[i] = eip; this.size++;
    }
    this.fns[i] = fnIdx; this.idx[i] = block;
  }
  set(eip, v) { this.put(eip, v.region.fnIdx, v.block); return this; }
  delete(eip) { const i = this.find(eip >>> 0); if (i < 0) return false; this.keys[i] = GONE; this.size--; return true; }
  /** `eip` no longer belongs to the region at table index `fnIdx` (left alone when another holds it) */
  release(eip, fnIdx) { const i = this.find(eip >>> 0); if (i < 0 || this.fns[i] !== fnIdx) return false; this.keys[i] = GONE; this.size--; return true; }
  clear() { this.alloc(12); }
  /** room for more: the live entries put again (twice the slots, or as many when most were deleted ones) */
  grow() {
    const { keys, fns, idx } = this, bits = 31 - Math.clz32(this.mask + 1);
    this.alloc(this.size * 2 > this.mask + 1 ? bits + 1 : bits);
    for (let i = 0; i < keys.length; i++) if (keys[i] !== EMPTY && keys[i] !== GONE) this.put(keys[i], fns[i], idx[i]);
  }
}
