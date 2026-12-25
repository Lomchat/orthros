// Several background translators (bg-translate.js) for one JIT: a restored machine has no translated code, and a game's
// load asks for hundreds of regions a second — more than one thread translates. Each address belongs to one of them
// (`shardOf`): the regions it translated, the blocks they cover and its persistent cache's file are its own, the same
// ones at every session. Jit.bgPrewarm splits its requests; everything else (code heat, options) goes to them all.
import { TRANSLATOR_CACHE_BYTES } from './code-cache.js';
import { JIT_WARM_STATE_BG } from '../memory.js';

/**
 * Translators for a machine of `cores` threads (the game's own thread, the renderer's, audio and downloads keep theirs) and
 * `memGB` of memory (navigator.deviceMemory: 8 at most): each one is ~40 MB of JavaScript heap.
 */
export const translatorsFor = (cores, memGB = 8) => (memGB <= 4 ? 1 : cores >= 12 ? 3 : cores >= 6 ? 2 : 1);

export class TranslatorPool {
  /** @param {Array<{ postMessage: Function }>} workers */
  constructor(workers) { this.workers = workers; this.shards = workers.length; }
  /** `shard`: the translator a batch is for (absent: a message for all of them) */
  postMessage(m, shard) {
    if (shard !== undefined) { this.workers[shard].postMessage(m); return; }
    if (m.type !== 'init' || this.shards === 1) { for (const w of this.workers) w.postMessage(m); return; }
    // (a cache file, a state page and a share of the pre-warming each; the hot pack with the first)
    this.workers.forEach((w, i) => w.postMessage({ ...m, pack: i ? null : m.pack, warmState: JIT_WARM_STATE_BG - 0x1000 * i, warmBudget: m.warmBudget && Math.max(1, Math.floor(m.warmBudget / this.shards)), cache: m.cache && { ...m.cache, name: i ? `${m.cache.name}~${i}` : m.cache.name, maxBytes: Math.floor((m.cache.maxBytes ?? TRANSLATOR_CACHE_BYTES) / this.shards) } }));
  }
  terminate() { for (const w of this.workers) { try { w.terminate?.(); } catch { /* gone */ } } }
}
/** the translator of address `eip` among `n`: by 8 KB of code, so that a function's blocks are mostly with one */
export const shardOf = (eip, n) => (n > 1 ? (Math.imul(eip >>> 13, 0x9e3779b1) >>> 16) % n : 0);
