// The learned regions of a game ([module, offset, x87 mode], in the order earlier sessions first needed them) handed to
// the background translator. That order is right for a game started from its beginning on a machine whose translator keeps
// up; it is not for a restored machine (docs/snapshot.md: its translated code is not kept, and what its start needed is
// behind it) nor where the game runs ahead of the translator: there the translator worked through thousands of entries
// the game had no use for now, while the game thread translated what it met itself. So the feed follows the game: at
// each entry the game met before its translation (Jit.missed), the next entries come from there on — what earlier
// sessions needed after it — the latest such place first, up to WINDOW entries each; then the order from the start.
// (docs/startup.md "The translator follows the game": -35 to -45 % misses at the same speed.)

/** entries taken after the place of a miss */
const WINDOW = 500;
/** places remembered: the older ones are dropped, the order from the start has their entries too */
const PLACES = 256;

export class RegionFeed {
  /** @param {Array<[string, number, (number|null)?]>} list the learned regions, in their order of first use */
  constructor(list) {
    this.list = list; this.sent = new Uint8Array(list.length);
    this.pos = 0; // (the order from the start: everything before it is sent, or waits for its module)
    this.taken = 0; // (entries sent, or not for this process)
    this.places = []; // [next index, end], the latest last
    this.ranks = new Map(); // module name -> Map(offset -> index)
    list.forEach((e, i) => {
      if (!Array.isArray(e) || !Number.isInteger(e[1]) || e[1] < 0) { this.sent[i] = 1; this.taken++; return; }
      let m = this.ranks.get(e[0]); if (!m) this.ranks.set(e[0], m = new Map());
      if (!m.has(e[1])) m.set(e[1], i);
    });
    this.modules = null; this.nModules = -1;
  }
  get done() { return this.pos >= this.list.length && !this.places.length; }
  /** the process's modules ({ name, base, size }): entries of the ones not loaded yet wait for them */
  setModules(moduleList) {
    if (this.nModules === moduleList.length) return;
    this.nModules = moduleList.length;
    this.modules = new Map(moduleList.map((x) => [x.name.toLowerCase(), x]));
    this.pos = 0;
  }
  /** another process now (the page follows a child): every entry again */
  restart() { this.nModules = -1; this.places = []; this.pos = 0; this.taken = 0; this.sent.fill(0); this.list.forEach((e, i) => { if (!Array.isArray(e) || !Number.isInteger(e[1]) || e[1] < 0) { this.sent[i] = 1; this.taken++; } }); }
  /** The game met `rva` of module `name` before its translation. */
  miss(name, rva) {
    const i = this.ranks.get(name)?.get(rva);
    if (i === undefined) return;
    const top = this.places[this.places.length - 1], end = Math.min(this.list.length, i + 1 + WINDOW);
    if (top && i + 1 >= top[0] && i < top[1] && i - top[0] < WINDOW / 4) { top[1] = end; return; } // (just ahead of where the feed is)
    this.places.push([i + 1, end]);
    if (this.places.length > PLACES) this.places.shift();
  }
  /** index `i` into `out` as [address, x87 mode] unless sent before or its module is not there */
  take(i, out) {
    if (this.sent[i]) return;
    const e = this.list[i], mod = this.modules?.get(e[0]);
    if (!mod) return;
    this.sent[i] = 1; this.taken++;
    if (e[1] < mod.size) out.push([mod.base + e[1], e[2] ?? null]);
  }
  /** the next entries to translate, at most `n` ([] : none left for the modules loaded) */
  next(n) {
    const out = [];
    while (this.places.length && out.length < n) {
      const p = this.places[this.places.length - 1];
      while (p[0] < p[1] && out.length < n) this.take(p[0]++, out);
      if (p[0] >= p[1]) this.places.pop();
    }
    while (this.pos < this.list.length && out.length < n) this.take(this.pos++, out);
    return out;
  }
}
