// Recording side of the render worker (docs/render-worker.md section 5, D063). In place of the WebGL backend, each
// Direct3D device gets a Recorder as its `gfx`: it records what the backend would read — the device's state changes
// (from the state tables' set hooks, the constant writers, and a comparison of the few other fields at each draw,
// version counters copied as they are), resources by id with their guest memory and dirty rectangles, draws, clears,
// presents — into the command ring (cmd-ring.js) of a RenderLink. The render worker (or ?glworker=inline: the same
// thread) replays them into a device mirror (d3d-mirror.js) that the unchanged backend reads.
//
// The guest memory of resources is read by the render worker later than the draw that uses it, so every write path
// first calls beforeWrite / lockBuffer (fences: wait until no pending command may still read the old contents), and
// memory releases wait the same way (deferFree). A resource's contents are acknowledged by the render worker once
// uploaded (the ack table: the generation of the contents uploaded), after which writes need no wait. Buffers that
// are rewritten while in use (dynamic ones, and any a lock had to wait for) instead copy every written range into the
// ring at Unlock (BUF_DATA): the mirror keeps their contents and never reads their guest memory — no wait, no copy of
// the whole buffer.
import { ringCopier } from './ring-copy.js';
import { OP, CTL, VERSION_FIELDS, CONST_FIELDS, RingWriter, TWO32, ACK_SLOTS } from './cmd-ring.js';
import { copyRectsCpu } from './d3d8-webgl.js';
import { fvfLayout, declLayout } from './d3d8-shaders.js';
import { instanceCount, streamDivisor } from './d3d9-shaders.js';
import { acct, C as ACCT } from '../core/frame-acct.js';
import { resAlloc, resFree } from '../win32/res-mem.js';

const READONLY = 0x10, NOOVERWRITE = 0x1000;
/** frames recorded ahead of the frames the render worker has shown */
export const MAX_FRAMES_IN_FLIGHT = 2;
/** a wait for the render worker without any progress on its side for this long: it is considered dead */
export const STALL_MS = 30000; // (a software rasterizer on a loaded machine can spend seconds in one GL call)
const NO_RECT = null;
/** copy on write instead of a fence wait for resources up to this size (ORTHROS_RW_COW=0: always wait) */
const COW_MAX = 4 << 20;
const COW = () => globalThis.ORTHROS_RW_COW !== 0;
/** buffer bytes per BUF_DATA command */
const BUF_CHUNK = 1 << 20;
const DYNAMIC = 0x200;
const EMPTY_STATS = { draws: 0, programs: 0, uploads: 0, errors: 0, vaos: 0 };
/** the recorder entry points the recording probe times */
const REC_ENTRIES = ['drawPrimitive', 'drawIndexedPrimitive', 'drawPrimitiveUP', 'drawIndexedPrimitiveUP', 'clear', 'present', 'readbackSurface', 'stretchRect', 'bufferUpdated', 'surfaceDirty', 'surfaceMem', 'beginScene', 'reset', 'setGamma', 'destroyResource'];
/** parts of the recording the probe also times (inclusive, a figure each): the recorder's, then the link's */
const REC_SUBS = ['flush', 'syncTables', 'syncTexture', 'syncStream', 'syncTransforms', 'syncLights', 'syncConsts', 'putVersion', 'workDone', 'noteSet', 'constTouched', 'transformTouched', 'lockBuffer', 'beforeWrite', 'ensureRes'];
const LINK_SUBS = ['bufData', 'publish', 'mayRead'];

/**
 * Pending buffer bytes (RenderLink.lazyAdd) copied more widely than a draw reads when that is cheaper than bounding it:
 * a pending range of at most LAZY_PIECE bytes that a draw meets is copied whole, and a buffer with at most LAZY_ALL
 * bytes pending is copied whole at a draw that reads it (no index scan). Copying more is always right.
 */
const LAZY_PIECE = 16384, LAZY_ALL = 32768;
const pendingBytes = (p) => { let n = 0; for (let i = 0; i < p.length; i += 2) n += p[i + 1] - p[i]; return n; };
/** index of the first [lo, hi) pair of sorted disjoint ranges `p` (flat) that ends after `x` (p.length: none) */
const pairAfter = (p, x) => { let a = 0, b = p.length >> 1; while (a < b) { const m = (a + b) >> 1; if (p[2 * m + 1] > x) b = m; else a = m + 1; } return 2 * a; };
/** the recorded resource (texture of a level, else the resource itself) */
const recOf = (r) => (r.owner ?? r).rec;

export class RenderLink {
  /**
   * @param {{ words: Int32Array, ringMemory?: WebAssembly.Memory, ctl?: Int32Array, ack?: Int32Array, replayer?: any, log?: (m: string) => void, onFail?: (reason: string) => void }} o
   * `ringMemory`: the memory `words` is all of (render-host.js), written straight from the guest's (ring-copy.js).
   * `replayer`: inline mode (the commands replayed on this thread when needed); else `ctl`/`ack` are shared with a render worker.
   */
  constructor(o) {
    this.w = new RingWriter(o.words, (need) => this.waitSpace(need)); this.ringMemory = o.ringMemory ?? null;
    this.ctl = o.ctl ?? null; this.ack = o.ack ?? null; this.replayer = o.replayer ?? null;
    this.log = o.log ?? (() => {}); this.onFail = o.onFail ?? null; this.stallMs = o.stallMs ?? STALL_MS;
    this.gen = 0; this.frames = 0; this.tickets = 0;
    this.freeSlots = []; this.nextSlot = 0;
    this.lastWorkEnd = 0; // ring position after the last command that may read bound resources (draws, clears...)
    this.deferred = []; // memory releases waiting for the render worker: [addr, position] pairs
    this.recorders = new Set(); this.curDev = -1; this.nextDeviceId = 1; this.nextObjId = 1;
    // (the mirror's ids of shaders and vertex declarations: kept here, not on the guest's objects, which snapshots save)
    this.objIds = new WeakMap();
    this.proc = null; this.failed = false;
    this.stampDraws = false; // (the draw probe asks: each draw stamped with the game's TEXTUREFACTOR, Recorder.stamp)
    // (buffers whose contents travel in the ring with written bytes not copied yet — see lazyAdd; the vertex layouts'
    // streams by declaration object or FVF code — Recorder.streamsRead; the stale-read check, ORTHROS_VB_CHECK)
    this.u16 = null; this.u32 = null; this.lazyN = 0; this.layoutsByObj = new WeakMap(); this.layoutsByFvf = new Map(); this.vbCheck = null; this.checkStep();
    this.published = 0; this.notifiedAt = 0; this.drawsSinceNotify = 0;
    this.stats = { gpuWaitMs: 0, waits: 0, fenceWaits: 0, fenceMs: 0, frameWaits: 0, frameMs: 0, readbackMs: 0, readbacks: 0, ringWaits: 0, waitTimeouts: 0, lostWakes: 0, eagerBufs: 0, bufDataBytes: 0, bufDataCalls: 0, ixScans: 0, ixScanned: 0, vbChecked: 0, vbStale: 0, deferredFrees: 0, cows: 0, cowBytes: 0, fenceTex: 0, fenceBuf: 0 };
  }
  /** words the render worker has consumed (its 32-bit counter widened against what was produced) */
  consumedNow() {
    const w = this.w;
    if (this.replayer) return (w.consumed = this.replayer.reader.consumed);
    const tail = Atomics.load(this.ctl, CTL.TAIL) >>> 0, lo = w.produced % TWO32;
    return (w.consumed = w.produced - ((lo - tail + TWO32) % TWO32));
  }
  /** make the commands recorded so far visible; `urgent`: wake the render worker (inline: replay them now) */
  publish(urgent = false) {
    if (this.failed) return;
    const w = this.w;
    if (this.replayer) { if (urgent) this.drain(w.produced); return; }
    if (this.published !== w.produced) { this.published = w.produced; Atomics.store(this.ctl, CTL.HEAD, w.produced | 0); }
    if ((urgent || this.drawsSinceNotify >= 32 || w.produced - this.notifiedAt > 16384) && this.notifiedAt !== w.produced && this.wakeWorker()) { this.notifiedAt = w.produced; this.drawsSinceNotify = 0; }
    if (this.deferred.length) this.releaseDeferred();
  }
  /**
   * Wake the render worker if it sleeps (render-loop.js): its SLEEP word cleared, then notified — it sleeps on that
   * word while it is 1, so a wake-up given between its last look at the head and its wait is never lost. True if it slept.
   */
  wakeWorker() {
    const ctl = this.ctl;
    if (!Atomics.load(ctl, CTL.SLEEP) || Atomics.compareExchange(ctl, CTL.SLEEP, 1, 0) !== 1) return false;
    Atomics.notify(ctl, CTL.SLEEP);
    return true;
  }
  /** inline: replay up to `pos` on this thread */
  drain(pos) {
    const r = this.replayer;
    if (r.reader.consumed < pos) { const t0 = performance.now(); r.run(this.w.produced); this.replayMs = (this.replayMs ?? 0) + performance.now() - t0; }
    this.w.consumed = r.reader.consumed;
  }
  /** wait until `cond()` (re-checked as the render worker advances `word`), counting the time; false if the worker failed */
  waitFor(cond, word, kind) {
    if (cond()) return true;
    if (this.failed) return false;
    const ap = acct.enter(ACCT.render); // (frame accounting: the game thread waits for the render worker)
    try { return this.waitForNow(cond, word, kind); } finally { acct.leave(ap); }
  }
  waitForNow(cond, word, kind) {
    const t0 = performance.now();
    this.publish(true);
    if (this.replayer) { this.drain(this.w.produced); this.account(kind, t0); return cond(); }
    const ctl = this.ctl, s = this.stats;
    Atomics.store(ctl, CTL.EMU_WAIT, 1);
    let beat = Atomics.load(ctl, CTL.HEARTBEAT), tail = Atomics.load(ctl, CTL.TAIL), still = t0;
    for (;;) {
      // (the word read before the condition, and the wait on that value: the render worker's store and notify between
      // the two make the wait return at once. Read after the condition — until 2026-11-18 —, they could fall between
      // the condition and the read: the wait then slept its full 20 ms for a frame, fence or readback already there)
      const v = Atomics.load(ctl, word);
      if (cond()) break;
      this.wakeWorker(); // (a frame it holds, static-frames.js, is released for this wait: EMU_WAIT)
      if (Atomics.wait(ctl, word, v, 20) === 'timed-out') { s.waitTimeouts++; if (cond()) s.lostWakes++; } // (lostWakes: the answer was there, unannounced)
      const b = Atomics.load(ctl, CTL.HEARTBEAT), t = Atomics.load(ctl, CTL.TAIL), now = performance.now();
      if (b !== beat || t !== tail) { beat = b; tail = t; still = now; }
      // (no progress, or never the answer)
      if (now - still > this.stallMs || now - t0 > 3 * this.stallMs || Atomics.load(ctl, CTL.READY) < 0) { Atomics.store(ctl, CTL.EMU_WAIT, 0); this.fail(`render worker stalled for ${((now - still) / 1000).toFixed(1)} s waiting for ${kind}`); this.account(kind, t0); return false; }
      if (this.failed) break;
    }
    Atomics.store(ctl, CTL.EMU_WAIT, 0);
    this.account(kind, t0);
    return !this.failed;
  }
  account(kind, t0) {
    const ms = performance.now() - t0, s = this.stats;
    s.gpuWaitMs += ms; s.waits++;
    if (kind === 'fence') { s.fenceWaits++; s.fenceMs += ms; } else if (kind === 'frame') { s.frameWaits++; s.frameMs += ms; } else if (kind === 'readback') s.readbackMs += ms; else if (kind === 'ring') s.ringWaits++;
  }
  waitConsumed(pos, kind) { return this.waitFor(() => this.consumedNow() >= pos, CTL.TAIL, kind); }
  /** the ring is full: wait until the render worker has consumed enough (`need`: produced count wanted) */
  waitSpace(need) {
    const size = this.w.size;
    if (this.replayer) { this.drain(this.w.produced); return; }
    if (!this.waitConsumed(need - size, 'ring')) throw new Error('render worker gone while the command ring was full');
  }
  fail(reason) {
    if (this.failed) return;
    this.failed = true;
    this.w.waitSpace = () => { this.w.consumed = this.w.produced; }; // (nobody reads the ring any more: whatever is still recorded is dropped)
    this.log(`render worker: ${reason}; rendering goes on in this thread`);
    for (let i = 0; i < this.deferred.length; i += 2) if (this.proc) resFree(this.proc, this.deferred[i]);
    this.deferred.length = 0;
    this.onFail?.(reason);
  }
  // ---------------------------------------------------------------- resources: ids, fences, memory
  slot() { return this.freeSlots.length ? this.freeSlots.pop() : this.nextSlot < ACK_SLOTS ? this.nextSlot++ : -1; }
  // (recorded: the resource's surfaces leave the JIT's fast lock path, d3d8.js Surface.arm — a write must now go through beforeWrite)
  newRec(r, slotted) { const gen = ++this.gen; r.rec = { id: r.id, slot: slotted ? this.slot() : -1, gen, gen0: gen, lastRef: 0, binds: 0, destroyed: false, inMirror: true, eager: false }; r.recorded?.(); return r.rec; }
  /** latest ring position of a command that may read the resource's guest memory */
  lastRefOf(rr) { return rr.binds > 0 && this.lastWorkEnd > rr.lastRef ? this.lastWorkEnd : rr.lastRef; }
  /** may a command not yet replayed still read the resource's guest memory? */
  mayRead(rr) {
    const e = this.lastRefOf(rr);
    if (e <= this.w.consumed) return false;
    if (e <= this.consumedNow()) return false;
    return !(rr.slot >= 0 && this.ack !== null && this.ack[rr.slot] === (rr.gen | 0));
  }
  /**
   * Before the guest writes a resource's memory (`r`: a surface — texture level or standalone —, a volume texture):
   * while a pending command may still read the old contents, a surface of at most COW_MAX bytes gets new memory with
   * the contents copied (copy on write: the pending commands read the old block, released once they are replayed),
   * anything else waits.
   */
  beforeWrite(r) {
    const rr = recOf(r);
    if (!rr || this.failed || rr.destroyed || !this.mayRead(rr)) return;
    const refEnd = this.lastRefOf(rr);
    if (r.bytes !== undefined && r.owner !== undefined) { // (a surface)
      if (!r.mem) return; // (no memory yet: nothing a pending command could read)
      // Already a private COW block with no draw/blit referencing this texture since the COW: reuse in place (avoids N copies across N LockRects per frame)
      if (rr.cowId === r.id && rr.cowMem === r.mem && refEnd <= rr.cowRef) return;
      if (r.bytes <= COW_MAX && COW()) {
        const addr = resAlloc(r.dev.proc, r.bytes, 'd3d8:surface-cow');
        if (addr) {
          r.dev.proc.mem.copy(addr, r.mem, r.bytes);
          this.deferred.push(r.mem, refEnd);
          r.mem = addr; // (recorded: the commands after this point read the new memory)
          rr.cowId = r.id; rr.cowMem = addr; rr.cowRef = this.w.produced;
          this.stats.cows++; this.stats.cowBytes += r.bytes;
          return;
        }
      }
    }
    this.stats.fenceTex++;
    this.waitConsumed(refEnd, 'fence');
  }
  fence(rr) {
    if (!rr || this.failed || rr.destroyed || !this.mayRead(rr)) return;
    this.waitConsumed(this.lastRefOf(rr), 'fence');
  }
  bind(rr) { if (rr) rr.binds++; }
  unbind(rr) { if (rr) { rr.binds--; if (this.lastWorkEnd > rr.lastRef) rr.lastRef = this.lastWorkEnd; } }
  ref(rr) { if (rr) rr.lastRef = this.w.produced; }
  /**
   * A buffer locked for writing (Buffer.Lock). A buffer whose contents travel in the ring (`eager`: dynamic buffers
   * from their first use, others once a lock found them still read by pending commands) needs nothing: the render
   * worker never reads its guest memory. Otherwise, while a pending command may still read it, wait — then its
   * contents travel in the ring from now on.
   */
  lockBuffer(b, flags, off = 0, size = 0) {
    const rr = b.rec;
    if ((flags & READONLY) || !rr || this.failed || rr.eager || !this.mayRead(rr)) return;
    // NOOVERWRITE: the application does not write data pending draws use — but a pending upload may take more than
    // what the draws use: the whole buffer at its first upload (as after a context loss), and the union of the
    // ranges written since its last upload: waited for when the locked range meets them
    if ((flags & NOOVERWRITE) && rr.slot >= 0 && this.ack !== null && this.ack[rr.slot] - rr.gen0 >= 0 && !this.pendingOverlap(rr, off, size ? off + size : b.length)) return;
    this.stats.fenceBuf++;
    if (!this.waitConsumed(this.lastRefOf(rr), 'fence')) return;
    // (its contents as they are now, before the guest writes: what the mirror's pending dirty ranges upload too)
    rr.eager = true; this.stats.eagerBufs++;
    this.bufData(b, 0, b.length, 1);
  }
  /**
   * Monomorphic primitive worker for bufData: avoids polymorphic Buffer shapes stalling in Sparkplug and copies small
   * 4-byte-aligned chunks inline via Int32Array/Uint32Array without allocating a subarray or crossing into TypedArray.set.
   */
  bufDataRaw(id, mem, len, start, size, kind) {
    const W = this.w, m = this.proc.mem, u8 = m.u8, end = len < start + size ? len : start + size;
    if (!(end > start)) return 0;
    const total = end - start, copy = this.ringMemory !== null && mem + end <= m.size ? ringCopier(m, this.ringMemory, W.U8.length / 65536) : null;
    if (total <= BUF_CHUNK) {
      const p = W.begin(OP.BUF_DATA, 4 + ((total + 3) >> 2)), I = W.I, a = (mem + start) >>> 0;
      I[p] = id; I[p + 1] = start; I[p + 2] = kind; I[p + 3] = total;
      if (copy !== null) copy((p + 4) * 4, a, total);
      else if (total <= 256 && ((a | total) & 3) === 0) {
        const u32 = m.u32, s = a >>> 2, d = p + 4, nw = total >>> 2;
        for (let i = 0; i < nw; i++) I[d + i] = u32[s + i];
      } else {
        W.U8.set(u8.subarray(a, a + total), (p + 4) * 4);
      }
      return total;
    }
    for (let o = start; o < end; o += BUF_CHUNK) {
      const rem = end - o, n = rem < BUF_CHUNK ? rem : BUF_CHUNK;
      const p = W.begin(OP.BUF_DATA, 4 + ((n + 3) >> 2)), I = W.I, a = (mem + o) >>> 0;
      I[p] = id; I[p + 1] = o; I[p + 2] = kind; I[p + 3] = n;
      if (copy !== null) copy((p + 4) * 4, a, n); else W.U8.set(u8.subarray(a, a + n), (p + 4) * 4);
    }
    return total;
  }
  /**
   * Copy guest bytes [start, start + size) of a buffer into the ring (BUF_DATA, in chunks): kind 0 written by the
   * guest (dirty in the mirror), 1 its contents as they are.
   */
  bufData(b, start, size, kind) {
    const len = b.length, mem = b.mem;
    const copied = this.bufDataRaw(b.id, mem, len, start, size, kind);
    if (copied > 0) { this.stats.bufDataBytes += copied; this.stats.bufDataCalls++; }
    if (this.vbCheck !== null) {
      const rr = b.rec;
      if (rr) { // (the check's copy of what the mirror buffer holds: its whole contents at the switch, then each copy)
        const end = len < start + size ? len : start + size;
        if (!rr.model && kind === 1 && start === 0 && end >= len) rr.model = new Uint8Array(len);
        if (rr.model && end > start) rr.model.set(this.proc.mem.u8.subarray((mem + start) >>> 0, (mem + end) >>> 0), start);
      }
    }
  }
  /**
   * Bytes [lo, hi) of a buffer whose contents travel in the ring were written by the guest: copied when a draw reads
   * them (lazyTake), not at Unlock — bytes a lock writes but no draw reads before they are written again (or the buffer
   * is released) never travel. `rr.lz`: the bytes where the mirror's copy may differ from guest memory, sorted
   * [lo, hi) pairs; past 32 ranges the first two merge (a wider range: more bytes copied, never fewer).
   */
  lazyAdd(rr, lo, hi) {
    if (!(hi > lo)) return;
    const p = rr.lz ??= [];
    if (p.length === 0) this.lazyN++;
    // Track whether a whole-buffer write generation sequentially consumed most of its bytes
    const isWhole = !!(rr.buf && lo === 0 && hi >= rr.buf.length);
    if (isWhole) {
      if (rr.lzWhole && rr.lzAdded > LAZY_ALL && rr.lzSeqHits >= 4 && rr.lzTaken * 2 >= rr.lzAdded) rr.lzStream = true;
      else if (rr.lzProbe && rr.lzWhole) rr.lzStream = false;
      rr.lzAdded = hi - lo; rr.lzTaken = 0; rr.lzSplits = 0; rr.lzSeqHits = 0; rr.lzWhole = true;
      rr.lzProbe = rr.lzStream && ((rr.wgen & 31) === 0);
    } else if (p.length === 0) {
      rr.lzAdded = hi - lo; rr.lzTaken = 0; rr.lzSplits = 0; rr.lzSeqHits = 0; rr.lzWhole = false;
    } else {
      rr.lzAdded = (rr.lzAdded ?? 0) + (hi - lo);
    }
    let i = pairAfter(p, lo - 1);
    let j = i;
    while (j < p.length && p[j] <= hi) { if (p[j] < lo) lo = p[j]; if (p[j + 1] > hi) hi = p[j + 1]; j += 2; }
    // (the usual cases in place — one range widened, one appended —: splice allocates the array it returns)
    if (j === i + 2) { p[i] = lo; p[i + 1] = hi; } else if (j === i && i === p.length) p.push(lo, hi); else p.splice(i, j - i, lo, hi);
    if (p.length > 64) p.splice(0, 4, p[0], Math.max(p[1], p[3]));
  }
  /** a draw reads bytes [lo, hi) of buffer `b` (contents in the ring): those not copied yet go now (BUF_DATA, written) */
  lazyTake(b, rr, lo, hi) {
    const p = rr.lz;
    if (!p || p.length === 0 || !(hi > lo)) return;
    for (let i = pairAfter(p, lo); i < p.length;) {
      const a = p[i], e = p[i + 1];
      if (a >= hi) break;
      const len = e - a;
      // Avoid slicing a sequentially streamed dynamic buffer into hundreds of tiny interleaved gl.bufferSubData calls
      // (each interleaved sub-upload on an in-flight WebGL buffer stalls/shadow-copies the whole buffer in ANGLE/Vulkan).
      let whole = len <= LAZY_PIECE || (rr.lzWhole === false && len <= 262144);
      let x = whole || a > lo ? a : lo, y = whole || e < hi ? e : hi;
      if (!whole && (a < x || y < e)) {
        rr.lzSplits = (rr.lzSplits ?? 0) + 1;
        if (lo <= a + 64) {
          rr.lzSeqHits = (rr.lzSeqHits ?? 0) + 1;
          if (rr.lzSeqHits >= 2) {
            x = a;
            const ahead = rr.lzSeqHits === 2 ? 65536 : 262144;
            y = Math.min(e, Math.max(hi, a + ahead));
            if (e - y <= LAZY_PIECE) y = e;
          }
        }
      }
      this.bufData(b, x, y - x, 0);
      rr.lzTaken = (rr.lzTaken ?? 0) + (y - x);
      if (a < x && y < e) { p.splice(i + 2, 0, y, e); p[i + 1] = x; i += 4; } else if (a < x) { p[i + 1] = x; i += 2; } else if (y < e) { p[i] = y; i += 2; } else if (i + 2 === p.length) { p.pop(); p.pop(); } else p.splice(i, 2);
    }
    if (p.length === 0) this.lazyN--;
  }
  /** ORTHROS_VB_CHECK (at each present): the stale-read check on or off, its counts logged every 600 frames */
  checkStep() {
    const on = !!globalThis.ORTHROS_VB_CHECK;
    if (on && this.vbCheck === null) { this.vbCheck = { frames: 0 }; this.log('render record: VB check on (buffers that switch to ring copies from now on)'); }
    else if (!on && this.vbCheck !== null) { this.vbCheck = null; this.log(`render record: VB check off: ${this.stats.vbChecked} draws checked, ${this.stats.vbStale} read stale data`); }
    if (this.vbCheck !== null && ++this.vbCheck.frames % 600 === 0) this.log(`render record: VB check: ${this.stats.vbChecked} draws checked, ${this.stats.vbStale} read stale data (${this.vbCheck.frames} frames)`);
  }
  /** a buffer's pending bytes forgotten (released, or its whole contents copied) */
  lazyDrop(rr) { if (rr.lz?.length) { rr.lz.length = 0; this.lazyN--; } }
  /** do the ranges written but not yet uploaded (generations past the acknowledged one) meet [lo, hi)? */
  pendingOverlap(rr, lo, hi) {
    const p = rr.pend; if (!p) return false;
    const acked = this.ack[rr.slot];
    let j = 0, hit = false;
    for (let i = 0; i < p.length; i += 3) { if (p[i] - acked <= 0) continue; p[j++] = p[i]; p[j++] = p[i + 1]; p[j++] = p[i + 2]; if (p[i + 1] < hi && lo < p[i + 2]) hit = true; }
    p.length = j;
    return hit;
  }
  /** A resource's memory released: later if a pending command may still read it (true: the release is taken care of). */
  deferFree(rr, addr) {
    if (!rr || this.failed) return false;
    if (rr.eager) return false; // (the render worker never reads its guest memory)
    if (this.mayRead(rr)) { this.deferred.push(addr, this.lastRefOf(rr)); this.stats.deferredFrees++; return true; }
    return false;
  }
  releaseDeferred() {
    const c = this.consumedNow(), d = this.deferred;
    let j = 0;
    for (let i = 0; i < d.length; i += 2) { if (d[i + 1] <= c) { if (this.proc) resFree(this.proc, d[i]); } else { d[j++] = d[i]; d[j++] = d[i + 1]; } }
    d.length = j;
  }
  /**
   * Recording cost probe (ORTHROS_REC_TIME=<frames>, a worker debug global: harness dbg:): the recorders' entry points
   * (draws, clears, presents, readbacks, blits, dirty records, with the state sync they run) timed over that many
   * frames, the waits for the render worker taken out; one report logged. The state-table and constant hooks run
   * inside the Direct3D setters and are not counted (tools/bench/render-record-bench.mjs measures everything).
   */
  recTimeStep() {
    const T = this.recTime;
    if (T) {
      if (--T.left > 0) return;
      for (const r of T.wrapped) for (const k of REC_ENTRIES) delete r[k];
      this.recTime = null;
      for (const r of T.wrapped) for (const k of REC_SUBS) delete r[k];
      for (const k of LINK_SUBS) delete this[k];
      const F = T.frames, ms = T.ms - (this.stats.gpuWaitMs - T.wait0) - T.n * T.overhead / 1000;
      // (the parts, inclusive — nested parts are inside their caller's figure; the hooks run inside the Direct3D setters)
      const parts = [...T.sub].filter(([, e]) => e.n).sort((a, b) => b[1].ms - a[1].ms).map(([k, e]) => `${k} ${((e.ms - e.n * T.inner / 1000) / F).toFixed(3)} (${(e.n / F).toFixed(0)})`).join(', ');
      this.log(`render record: ${(ms / F).toFixed(3)} ms per frame over ${F} frames (${T.n} entry calls, ${(T.n / F).toFixed(0)} per frame, timer ${T.overhead.toFixed(3)} us each taken out; waits ${(this.stats.gpuWaitMs - T.wait0).toFixed(0)} ms excluded); commands ${((this.w.produced - T.words0) * 4 / F / 1024).toFixed(0)} KiB per frame; parts, ms per frame (calls): ${parts}`);
      return;
    }
    const want = globalThis.ORTHROS_REC_TIME; if (!want) return;
    globalThis.ORTHROS_REC_TIME = undefined;
    const now = performance.now.bind(performance);
    const t = { ms: 0, n: 0, depth: 0, left: Number(want) || 60, frames: Number(want) || 60, wait0: this.stats.gpuWaitMs, words0: this.w.produced, wrapped: [...this.recorders] };
    { let x = 0; const c0 = now(); for (let i = 0; i < 20000; i++) { const a = now(); x += now() - a; } t.overhead = (now() - c0) * 1000 / 20000; t.inner = x * 1000 / 20000; } // (a timed empty span: its whole cost, and the part inside the span)
    for (const r of t.wrapped) for (const k of REC_ENTRIES) {
      const f = Recorder.prototype[k];
      r[k] = function () { if (t.depth++) { try { return f.apply(this, arguments); } finally { t.depth--; } } const t0 = now(); try { return f.apply(this, arguments); } finally { t.depth--; t.ms += now() - t0; t.n++; } };
    }
    // (the parts: inclusive time and calls of each, whoever calls them)
    t.sub = new Map();
    const part = (o, k, f) => { const e = { ms: 0, n: 0 }; t.sub.set(k, e); o[k] = function () { const t0 = now(); try { return f.apply(this, arguments); } finally { e.ms += now() - t0; e.n++; } }; };
    for (const r of t.wrapped) for (const k of REC_SUBS) part(r, k, Recorder.prototype[k]);
    for (const k of LINK_SUBS) part(this, k, RenderLink.prototype[k]);
    this.recTime = t;
    this.log(`render record: timing the recording over ${t.frames} frames`);
  }
  /** the statistics of a device's backend (inline: the backend itself; render worker: its last report) */
  statsFor(id) { return (this.replayer ? this.replayer.devices.get(id)?.gfx?.stats : this.remoteStats?.get(id)) ?? EMPTY_STATS; }
  /** the display's size changed (the canvas frames are presented on) */
  canvas(w, h) { if (!this.failed) this.w.put(OP.CANVAS, w, h); }
}

/** the words a pass's prediction may take in the ring (Recorder.predictPrograms) */
const PREDICT_WORDS = 1 << 18;

/** The `gfx` of one Direct3D device: records its work into a RenderLink (see the file comment). */
export class Recorder {
  constructor(link, dev) {
    this.link = link; this.dev = dev; this.w = link.w; this.id = link.nextDeviceId++;
    link.recorders.add(this); link.proc ??= dev.proc;
    this.mem = dev.proc.mem;
    this.dirtyT = []; this.dirtyK = []; this.nDirty = 0; // state table sets since the last flush (table, key): a count, not the arrays' length (shrinking an array costs)
    this.texHook = 0; this.streamHook = 0; this.constHook = 0; this.shaderHook = false;
    this.texHint = []; this.texHintPtr = []; this.sHint = []; this.sHintPtr = [];
    this.xfDirty = []; this.xfWords = []; this.xfVers = []; this.nXf = 0;
    this.verMask = 0; this.verN = 0; this.verWords = new Int32Array(VERSION_FIELDS.length); // (the counters moved since the last flush: putVersions)
    this.srKey = undefined; this.sr = null; // (streamsRead: the last layout's streams)
    this.fbos = new Set(); // surfaces the backend holds a framebuffer for (its `fbos` keys): StretchRect's GPU path
    this.s = { api9: !!dev.api9, rs: null, tss: null, samplers: null, pp: null, bb: null, rt: undefined, rtRes: null, ds: undefined, vp: null, sc: undefined, fvf: undefined, decl: undefined, vs: undefined, ps: undefined, vs8: undefined, vs8o: undefined, ps8: undefined, ps8o: undefined,
      texArr: null, tex: [], texRes: [], texObj: [], streamsArr: null, sVb: [], sStride: [], sOff: [], sFreq: [], sRes: [], indices: null, ib: undefined, ibase: undefined, ibRes: null,
      versions: new Float64Array(VERSION_FIELDS.length).fill(NaN), xf: null, xfSlots: null, xfVer: NaN, lights: null, lightVer: NaN, lightSize: -1, lightShadow: new Map(), enabled: [], enabledSet: null, material: null, matArr: null, matW: null,
      consts: CONST_FIELDS.map(() => null), cWords: CONST_FIELDS.map(() => null), cLo: new Array(6).fill(Infinity), cHi: new Array(6).fill(-1) };
    link.curDev = this.id;
    const pp = dev.pp;
    this.w.put(OP.DEVICE, this.id, dev.api9 ? 1 : 0, pp.width >>> 0, pp.height >>> 0, pp.swap >>> 0);
  }
  /** the backend's statistics (render worker: its last report) */
  get stats() { return this.link.statsFor(this.id); }
  sel() { const L = this.link; if (L.curDev !== this.id) { L.curDev = this.id; this.w.c1(OP.SELECT, this.id); } }
  // ---------------------------------------------------------------- hooks from the Direct3D layer
  noteSet(t, k) {
    if (k < t.v.length) { if (t.recMark[k]) return; t.recMark[k] = 1; }
    const n = this.nDirty++; this.dirtyT[n] = t; this.dirtyK[n] = k;
  }
  setTexture(st, obj) {
    this.texHook |= 1 << st;
    if (obj !== undefined) { this.texHint[st] = obj; this.texHintPtr[st] = this.dev.textures[st]; }
    else this.texHintPtr[st] = -1;
  }
  setStreamSource(n, obj) {
    this.streamHook |= 1 << n;
    if (obj !== undefined) { this.sHint[n] = obj; this.sHintPtr[n] = this.dev.streams[n].vb; }
    else this.sHintPtr[n] = -1;
  }
  setStreamSourceFreq(n) { this.streamHook |= 1 << n; }
  setIndices() { this.s.ib = NaN; }
  createVertexShader() { this.shaderHook = true; }
  createPixelShader() { this.shaderHook = true; }
  deleteVertexShader(sh) { this.shaderHook = true; this.deleteShader(sh); }
  deletePixelShader(sh) { this.shaderHook = true; this.deleteShader(sh); }
  deleteShader(sh) { const id = this.link.objIds.get(sh); if (id && !this.link.failed) { this.sel(); this.w.c1(OP.SHADER_DELETE, id); this.link.objIds.delete(sh); } }
  /**
   * The programs a D3DX effect's pass can make (d3d8-webgl.js predictPrograms), for the render worker's backend: its
   * shader codes packed per side as (length, words)... — at most PREDICT_WORDS words in all (the rest left out).
   */
  predictPrograms(h) {
    if (this.link.failed) return;
    let left = PREDICT_WORDS;
    const pack = (codes) => { const n = codes.reduce((t, c) => t + 1 + c.length, 0), w = new Uint32Array(Math.min(n, left)); let o = 0; for (const c of codes) { if (o + 1 + c.length > w.length) break; w[o++] = c.length; w.set(c, o); o += c.length; } left -= o; return w.subarray(0, o); };
    const vs = pack(h.vs), ps = pack(h.ps);
    if (!vs.length || !ps.length) return;
    this.sel(); this.w.put(OP.PREDICT, h.at >>> 0, h.af >>> 0, h.fog >>> 0, h.table >>> 0, vs, ps);
  }
  constTouched(k, lo, hi) { const s = this.s; this.constHook |= 1 << k; if (lo < s.cLo[k]) s.cLo[k] = lo; if (hi > s.cHi[k]) s.cHi[k] = hi; }
  surfaceDirty(sf, rect) {
    const rr = recOf(sf); if (!rr || rr.destroyed || this.link.failed) return;
    if (sf.texJob) this.texHook = -1; // (a D3DX texture job writes it: the next draw's bindings wait for the job, syncTexture)
    const gen = rr.gen = ++this.link.gen;
    if (rect) { const p = this.w.begin(OP.SURF_DIRTY, 7), I = this.w.I; I[p] = sf.id; I[p + 1] = gen; I[p + 2] = 4; I[p + 3] = rect[0]; I[p + 4] = rect[1]; I[p + 5] = rect[2]; I[p + 6] = rect[3]; }
    else this.w.put(OP.SURF_DIRTY, sf.id, gen, NO_RECT);
  }
  surfaceMem(sf) { const rr = recOf(sf); if (rr && !rr.destroyed && !this.link.failed && sf !== this.readbackOf) this.w.c2(OP.SURF_MEM, sf.id, sf.mem); }
  volumeMem(t, i) { if (t.rec && !t.rec.destroyed && !this.link.failed) this.w.put(OP.VOL_MEM, t.id, i, t.levels[i].mem, t.rec.gen | 0); }
  // (new contents of a volume level: a new generation, as surfaceDirty's — until the render worker uploads it, a write
  // to the texture waits for the commands that still read it, beforeWrite)
  volumeUpdated(t, i) { const rr = recOf(t); if (rr && !rr.destroyed && !this.link.failed) rr.gen = ++this.link.gen; this.volumeMem(t, i); }
  // (IDirect3DBaseTexture::SetLOD: the mirror's texture follows it — the backend's sampler reads it; not yet recorded:
  // ensureRes sends it with the texture)
  textureLod(t) { if (t.rec && !t.rec.destroyed && !this.link.failed) this.w.c2(OP.TEX_LOD, t.id, t.lod >>> 0); }
  bufferUpdated(b, start = 0, size = b.length) {
    const rr = b.rec; if (!rr || rr.destroyed || this.link.failed) return;
    rr.wgen++;
    if (rr.eager) { // (copied when a draw reads it — ORTHROS_VB_LAZY=0: now, as a whole)
      if (globalThis.ORTHROS_VB_LAZY === 0) { this.sel(); this.link.bufData(b, start, size, 0); } else this.link.lazyAdd(rr, start, Math.min(b.length, start + size));
      return;
    }
    rr.gen = ++this.link.gen;
    // (the ranges not yet uploaded, for lockBuffer: past 16 of them the two oldest merge — a wider range, never a lost one)
    const pend = rr.pend ??= [];
    if (pend.length >= 48) { pend[3] = Math.max(pend[0], pend[3]); pend[4] = Math.min(pend[1], pend[4]); pend[5] = Math.max(pend[2], pend[5]); pend.splice(0, 3); }
    pend.push(rr.gen, start, start + size);
    this.sel();
    const p = this.w.begin(OP.BUF_DIRTY, 5), I = this.w.I; I[p] = b.id; I[p + 1] = rr.gen; I[p + 2] = start; I[p + 3] = size; I[p + 4] = b.mem;
  }
  beforeWrite(r) { this.link.beforeWrite(r); }
  lockBuffer(b, flags, off, size) { this.link.lockBuffer(b, flags, off, size); }
  deferFree(r, addr) { return this.link.deferFree(r.rec, addr); }
  createTexture() {} createBuffer() {} createSurface() {} surfaceUpdated() {}
  setTransform() {} setViewport() {} setMaterial() {} setLight() {} lightEnable() {} setClipPlane() {} setRenderState() {} setTextureStageState() {} setSamplerState() {}
  setVertexShader() {} setVertexShaderConstant() {} setPixelShader() {} setPixelShaderConstant() {} setRenderTarget() {} setCursor() {} endScene() {}
  // ---------------------------------------------------------------- resources by id
  ensureRes(r) {
    if (!r) return 0;
    const o = r.owner ?? r;
    if (o.rec?.inMirror) return r.id;
    const L = this.link, W = this.w, dead = !!o.rec;
    if (o.levels || o.faces) { // textures: their levels (with ids) and memory
      const kind = o.faces ? 2 : o.depth ? 3 : 1, rr = dead ? o.rec : L.newRec(o, true);
      rr.inMirror = true;
      const list = o.faces ? o.faces.flat() : o.levels, lv = new Array(list.length * 5);
      for (let i = 0; i < list.length; i++) { const l = list[i]; lv[5 * i] = l.id ?? 0; lv[5 * i + 1] = l.width; lv[5 * i + 2] = l.height; lv[5 * i + 3] = l.depth ?? 1; lv[5 * i + 4] = l.mem; }
      W.put(OP.TEX, o.id, kind, o.fmt, o.width, o.height, o.depth ?? 1, o.usage, o.pool, (dead ? -1 : rr.slot) >>> 0, rr.gen, lv);
      if (o.lod) W.c2(OP.TEX_LOD, o.id, o.lod >>> 0);
    } else if (o.length !== undefined) { // buffers
      const rr = dead ? o.rec : L.newRec(o, true);
      rr.inMirror = true;
      if (!dead) { rr.buf = o; rr.wgen = 0; rr.lz = null; rr.ix = null; rr.model = null; }
      W.put(OP.BUF, o.id, o.type, o.length, o.usage, o.fmt, o.mem, (dead ? -1 : rr.slot) >>> 0, rr.gen);
      // (a dynamic buffer, rewritten while draws that read it are pending: its contents travel in the ring)
      if (!dead && (o.usage & DYNAMIC)) { rr.eager = true; L.stats.eagerBufs++; L.bufData(o, 0, o.length, 1); }
    } else { // standalone surfaces (render targets, back buffers, depth, offscreen): never read by the render worker
      const rr = dead ? o.rec : L.newRec(o, false);
      rr.inMirror = true;
      W.put(OP.SURF, o.id, o.fmt, o.width, o.height, o.usage, o.pool, o.mem, o.lockable ? 1 : 0);
    }
    return r.id;
  }
  destroyResource(r) {
    const rr = r.rec; if (!rr || rr.destroyed) return;
    rr.destroyed = true;
    const L = this.link;
    L.lazyDrop(rr);
    if (rr.slot >= 0) L.freeSlots.push(rr.slot);
    // (destroyed while bound — a game releasing an object once too often — its pointer may come back as another object:
    // every binding is resolved again at the next flush)
    if (rr.binds > 0) for (const x of L.recorders) { x.texHook = -1; x.streamHook = -1; x.s.ib = NaN; x.texHintPtr.fill(-1); x.sHintPtr.fill(-1); }
    for (const l of r.levels ?? (r.faces ? r.faces.flat() : r.type === 1 ? [r] : [])) if (l.id !== undefined) this.fbos.delete(l.id);
    this.lastTarget = null;
    if (L.failed) { rr.inMirror = false; return; }
    // (SetRenderTarget / SetDepthStencilSurface are not reference-counted by the Direct3D layer: if this resource or one
    // of its levels became a device's pending target since the last flush, bind it in the mirror before OP.DESTROY removes
    // its id from Replayer.res, so the mirror keeps the same surface reference as the device does)
    for (const x of L.recorders) {
      const rt = x.dev.renderTarget;
      if (rt !== x.s.rt && rt && (rt === r || rt.owner === r)) {
        x.sel(); x.s.rt = rt;
        const nres = rt.owner ? rt.owner.rec : null;
        if (x.s.rtRes !== nres) { L.unbind(x.s.rtRes); L.bind(nres); x.s.rtRes = nres; }
        x.w.c1(OP.RT, rt.id);
      }
      const ds = x.dev.depthTarget ?? null;
      if (ds !== x.s.ds && ds && (ds === r || ds.owner === r)) {
        x.sel(); x.s.ds = ds;
        x.w.c1(OP.DS, ds.id);
      }
    }
    rr.inMirror = false;
    this.sel(); this.w.c1(OP.DESTROY, r.id);
  }
  shaderId(sh, dx9) {
    if (!sh) return 0;
    let id = this.link.objIds.get(sh); if (id) return id;
    this.link.objIds.set(sh, id = this.link.nextObjId++);
    if (dx9) this.w.put(OP.SHADER9, id, sh.kind === 'ps' ? 1 : 0, sh.handle >>> 0, sh.code);
    else this.w.put(OP.SHADER8, id, sh.decl ? 0 : 1, sh.handle >>> 0, sh.usage, sh.decl ?? null, sh.code ?? null);
    return id;
  }
  /** a vertex declaration released (VertexDecl.destroy) */
  declDestroyed(d) { const id = this.link.objIds.get(d); if (id && !this.link.failed) { this.w.c1(OP.DECL_DELETE, id); this.link.objIds.delete(d); } }
  declId(d) {
    if (!d) return 0;
    let id = this.link.objIds.get(d);
    if (!id) { this.link.objIds.set(d, id = this.link.nextObjId++); this.w.put(OP.DECL_CREATE, id, d.bytes); }
    return id;
  }
  // ---------------------------------------------------------------- state
  /** Record every backend-visible change of the device since the last flush (before each command that reads them). */
  flush() {
    const d = this.dev, s = this.s, L = this.link, W = this.w;
    if (L.curDev !== this.id) this.sel();
    // render / stage / sampler state tables
    if (!!d.api9 !== s.api9) { s.api9 = !!d.api9; W.c1(OP.API9, s.api9 ? 1 : 0); }
    if (d.rs !== s.rs || d.tss !== s.tss || d.samplers !== s.samplers) this.syncTables();
    else if (this.nDirty) { // (one TSETS command for the uint32 values — nearly all of them)
      const T = this.dirtyT, K = this.dirtyK, nd = this.nDirty;
      const p0 = W.begin(OP.TSETS, 1 + 3 * nd), I = W.I;
      let q = p0 + 1;
      for (let i = 0; i < nd; i++) {
        const t = T[i], k = K[i], v = t.get(k);
        if (k < t.v.length) t.recMark[k] = 0;
        if ((v >>> 0) === v && (k >>> 0) === k) { I[q] = t.recId; I[q + 1] = k; I[q + 2] = v; q += 3; }
        else (this.oddSets ??= []).push(t.recId, k, v);
      }
      I[p0] = q - p0 - 1;
      if (q < p0 + 1 + 3 * nd) { I[p0 - 1] = OP.TSETS | ((q - p0) << 8); W.produced -= p0 + 1 + 3 * nd - q; } // (the unused end given back)
      if (this.oddSets?.length) { const o = this.oddSets; for (let i = 0; i < o.length; i += 3) W.put(OP.TSET, o[i], o[i + 1] >>> 0, o[i + 2]); o.length = 0; }
      this.nDirty = 0;
    }
    if (d.pp !== s.pp) { s.pp = d.pp; W.put(OP.PP, d.pp.width >>> 0, d.pp.height >>> 0, d.pp.swap >>> 0, d.pp.count >>> 0); }
    if (d.backBuffers !== s.bb) {
      for (const b of s.bb ?? []) if (!d.backBuffers.includes(b) && b.rec && !b.rec.destroyed) { b.rec.destroyed = true; b.rec.inMirror = false; W.c1(OP.FORGET_RES, b.id); } // (replaced by Reset)
      s.bb = d.backBuffers; for (const b of d.backBuffers) this.ensureRes(b); W.put(OP.BACKBUFFERS, d.backBuffers.map((b) => b.id));
    }
    if (d.renderTarget !== s.rt) {
      const rt = d.renderTarget; s.rt = rt;
      this.ensureRes(rt);
      const nres = rt?.owner ? rt.owner.rec : null; // (a texture level: its texture may be uploaded when its framebuffer is made)
      if (s.rtRes !== nres) { L.unbind(s.rtRes); L.bind(nres); s.rtRes = nres; }
      W.c1(OP.RT, rt ? rt.id : 0);
    }
    if (d.depthTarget !== s.ds) { const ds = d.depthTarget ?? null; s.ds = ds; if (ds) this.ensureRes(ds); W.c1(OP.DS, ds ? ds.id : 0); } // (the depth-stencil the backend attaches: d3d8-webgl.js syncDepth)
    if (d.viewport !== s.vp) { const v = d.viewport; s.vp = v; W.put(OP.VIEWPORT, v.x, v.y, v.w, v.h, v.minZ, v.maxZ); }
    if (d.api9) {
      if (d.scissor !== s.sc) { const c = d.scissor; s.sc = c; if (c) W.put(OP.SCISSOR, 1, c.l, c.t, c.r, c.b); else W.put(OP.SCISSOR, 0, 0, 0, 0, 0); }
      if (d.fvf !== s.fvf) { s.fvf = d.fvf; W.put(OP.FVF, d.fvf); }
      if (d.vertexDecl !== s.decl) { s.decl = d.vertexDecl; W.c1(OP.DECL, this.declId(d.vertexDecl)); }
      if (d.vsObj !== s.vs) { s.vs = d.vsObj; W.c1(OP.VS9, this.shaderId(d.vsObj, true)); }
      if (d.psObj !== s.ps) { s.ps = d.psObj; W.c1(OP.PS9, this.shaderId(d.psObj, true)); }
    } else if (this.shaderHook || d.vertexShader !== s.vs8 || d.pixelShader !== s.ps8) {
      this.shaderHook = false;
      const vo = d.vertexShaders.get(d.vertexShader) ?? null, po = d.pixelShaders.get(d.pixelShader) ?? null;
      if (d.vertexShader !== s.vs8 || vo !== s.vs8o) { s.vs8 = d.vertexShader; s.vs8o = vo; const id = this.shaderId(vo, false); W.put(OP.VS8, d.vertexShader, id); }
      if (d.pixelShader !== s.ps8 || po !== s.ps8o) { s.ps8 = d.pixelShader; s.ps8o = po; const id = this.shaderId(po, false); W.put(OP.PS8, d.pixelShader, id); }
    }
    // textures of the stages (by object: a pointer may be reused by another object once released)
    const tx = d.textures;
    if (tx !== s.texArr) {
      s.texArr = tx; W.c1(OP.TEXTURES, tx.length);
      for (const r of s.texRes) L.unbind(r);
      s.tex = new Array(tx.length).fill(0); s.texRes = new Array(tx.length).fill(null); s.texObj = new Array(tx.length).fill(null);
      this.texHint = new Array(tx.length).fill(null); this.texHintPtr = new Array(tx.length).fill(-1);
      this.texHook = -1;
    }
    // (every change of a stage's texture goes through gfx.setTexture — SetTexture, state blocks — or replaces the array)
    if (this.texHook) { // (the stages it names, lowest first)
      for (let m = this.texHook, n = tx.length; m !== 0; m &= m - 1) { const i = 31 - Math.clz32(m & -m); if (i >= n) break; this.syncTexture(i); }
      this.texHook = 0;
    }
    // vertex streams and indices
    const st = d.streams;
    if (st !== s.streamsArr) {
      s.streamsArr = st; W.c1(OP.STREAMS, st.length);
      for (const r of s.sRes) L.unbind(r);
      s.sVb = new Array(st.length).fill(0); s.sStride = new Array(st.length).fill(0); s.sOff = new Array(st.length).fill(d.api9 ? 0 : undefined); s.sFreq = new Array(st.length).fill(d.api9 ? 1 : undefined); s.sRes = new Array(st.length).fill(null);
      this.sHint = new Array(st.length).fill(null); this.sHintPtr = new Array(st.length).fill(-1);
      this.streamHook = -1;
    }
    // (every change of a stream goes through gfx.setStreamSource / setStreamSourceFreq, or replaces the array)
    if (this.streamHook) { // (the streams it names, lowest first)
      for (let m = this.streamHook, n = st.length; m !== 0; m &= m - 1) { const i = 31 - Math.clz32(m & -m); if (i >= n) break; this.syncStream(i, st[i]); }
      this.streamHook = 0;
    }
    if (d.indices !== s.indices || d.indices.ib !== s.ib || d.indices.base !== s.ibase) {
      const ix = d.indices; s.indices = ix; s.ib = ix.ib; s.ibase = ix.base;
      const r = ix.ib ? d.com.implAt(ix.ib) : null, nres = r ? (r.rec ?? (this.ensureRes(r), r.rec)) : null;
      if (nres !== s.ibRes) { L.unbind(s.ibRes); L.bind(nres); s.ibRes = nres; }
      const base = ix.base;
      if ((base >>> 0) === base) { const p = W.begin(OP.INDICES, 3), I = W.I; I[p] = r ? r.id : 0; I[p + 1] = 0; I[p + 2] = base; } else W.put(OP.INDICES, r ? r.id : 0, base);
    }
    // transforms, lights, material, constants
    if (d.transformVersion !== s.xfVer || d.transforms !== s.xf || d.transformSlotVersion !== s.xfSlots) this.syncTransforms();
    if (d.lightVersion !== s.lightVer || d.lights !== s.lights || d.lights.size !== s.lightSize || d.lightEnabled !== s.enabledSet || d.lightEnabled.size !== s.enabled.length) this.syncLights();
    if (this.constHook !== 0 || d.vsConst !== s.consts[0] || d.psConst !== s.consts[1]) this.syncConsts();
    // version counters, as they are (the mirror never recomputes them; fields read by name: VERSION_FIELDS order)
    const V = s.versions;
    if (d.stateVersion !== V[0]) this.putVersion(0, d.stateVersion);
    if (d.programVersion !== V[1]) this.putVersion(1, d.programVersion);
    if (d.transformVersion !== V[2]) this.putVersion(2, d.transformVersion);
    if (d.lightVersion !== V[3]) this.putVersion(3, d.lightVersion);
    if (d.viewportVersion !== V[4]) this.putVersion(4, d.viewportVersion);
    if (d.constVersion !== V[5]) this.putVersion(5, d.constVersion);
    if (d.transformAllVersion !== V[6]) this.putVersion(6, d.transformAllVersion);
    if (d.vsConstVersion !== undefined && d.vsConstVersion !== V[7]) this.putVersion(7, d.vsConstVersion);
    if (d.psConstVersion !== undefined && d.psConstVersion !== V[8]) this.putVersion(8, d.psConstVersion);
    if (this.verMask !== 0) this.putVersions();
  }
  /** a counter that moved (in VERSION_FIELDS order): gathered for putVersions, a value that is no uint32 sent on its own */
  putVersion(i, v) {
    this.s.versions[i] = v;
    if ((v >>> 0) === v) { this.verWords[this.verN++] = v; this.verMask |= 1 << i; } else this.w.put(OP.VERSION, i, v);
  }
  /** one command for all of them (a draw moves two or three) */
  putVersions() {
    const W = this.w, n = this.verN, p = W.begin(OP.VERSIONS, n + 2), I = W.I, v = this.verWords;
    I[p] = n + 1; I[p + 1] = this.verMask;
    for (let i = 0; i < n; i++) I[p + 2 + i] = v[i];
    this.verMask = 0; this.verN = 0;
  }
  syncTables() {
    const d = this.dev, s = this.s, W = this.w;
    for (const t of [s.rs, ...(s.tss ?? []), ...(s.samplers ?? [])]) if (t && t.rec === this) t.rec = null;
    s.rs = d.rs; s.tss = d.tss; s.samplers = d.samplers;
    const all = [d.rs, ...d.tss, ...(d.samplers ?? [])];
    W.c2(OP.TABLES, d.tss.length, d.samplers ? d.samplers.length : 0);
    all.forEach((t, id) => {
      t.rec = this; t.recId = id; t.recMark = new Uint8Array(t.v.length);
      for (const [k, v] of t) W.put(OP.TSET, id, k >>> 0, v);
    });
    this.nDirty = 0;
  }
  syncTexture(i) {
    const d = this.dev, s = this.s, L = this.link, ptr = d.textures[i], old = s.texRes[i];
    if (ptr === 0) {
      s.tex[i] = 0;
      if (old === null) return;
      L.unbind(old); s.texRes[i] = null; s.texObj[i] = null;
      this.w.c2(OP.TEXTURE, i, 0);
      return;
    }
    if (ptr === s.tex[i] && old !== null && !old.destroyed) {
      const ro = s.texObj[i];
      if (ro.texJob) ro.settleJobs();
      return;
    }
    const h = this.texHint[i];
    const r = (this.texHintPtr[i] === ptr && h && !h.gone && (!h.rec || !h.rec.destroyed)) ? h : d.com.implAt(ptr);
    if (r?.texJob) r.settleJobs(); // (D3DX texture jobs on its levels, d3dx9-tex-jobs.js: done before a draw may read them)
    const nres = r ? (r.rec ?? (this.ensureRes(r), r.rec)) : null;
    s.tex[i] = ptr;
    if (nres === old && nres !== null) { s.texObj[i] = r; return; }
    L.unbind(old); L.bind(nres); s.texRes[i] = nres; s.texObj[i] = r;
    this.w.c2(OP.TEXTURE, i, r ? r.id : 0);
  }
  syncStream(i, x) {
    const d = this.dev, s = this.s, L = this.link, vb = x.vb;
    if (x.freq !== s.sFreq[i]) { s.sFreq[i] = x.freq; this.w.c2(OP.STREAM_FREQ, i, x.freq); } // (Direct3D 9 instancing; a Direct3D 8 stream has none)
    const old = s.sRes[i];
    if (vb === s.sVb[i] && x.stride === s.sStride[i] && x.offset === s.sOff[i] && (vb === 0 ? old === null : (old !== null && !old.destroyed))) return;
    let r = null;
    if (vb) {
      const h = this.sHint[i];
      r = (this.sHintPtr[i] === vb && h && !h.gone && (!h.rec || !h.rec.destroyed)) ? h : d.com.implAt(vb);
    }
    const nres = r ? (r.rec ?? (this.ensureRes(r), r.rec)) : null;
    if (nres === old && vb === s.sVb[i] && x.stride === s.sStride[i] && x.offset === s.sOff[i]) return; // (set again: nothing the mirror does not hold)
    s.sVb[i] = vb; s.sStride[i] = x.stride; s.sOff[i] = x.offset;
    if (nres !== old) { L.unbind(old); L.bind(nres); s.sRes[i] = nres; }
    const W = this.w, stride = x.stride, off = x.offset;
    if ((stride >>> 0) === stride && (off >>> 0) === off) { const p = W.begin(OP.STREAM, 6), I = W.I; I[p] = i; I[p + 1] = r ? r.id : 0; I[p + 2] = 0; I[p + 3] = stride; I[p + 4] = 0; I[p + 5] = off; } // (the common cases, encoded in place)
    else if ((stride >>> 0) === stride && off === undefined) { const p = W.begin(OP.STREAM, 5), I = W.I; I[p] = i; I[p + 1] = r ? r.id : 0; I[p + 2] = 0; I[p + 3] = stride; I[p + 4] = 3; } // (Direct3D 8: no offset)
    else W.put(OP.STREAM, i, r ? r.id : 0, stride, off);
  }
  /** a transform slot changed (Device.touchTransform: every change of a matrix goes through it) */
  transformTouched(slot, mw, ver) {
    const x = this.xfDirty, n = this.nXf;
    for (let i = 0; i < n; i++) if (x[i] === slot) { this.xfWords[i] = mw; this.xfVers[i] = ver; return; }
    x[n] = slot; this.xfWords[n] = mw; this.xfVers[n] = ver; this.nXf = n + 1;
  }
  syncTransforms() {
    const d = this.dev, s = this.s, W = this.w, x = this.xfDirty;
    if (d.transforms !== s.xf || d.transformSlotVersion !== s.xfSlots) {
      s.xf = d.transforms; s.xfSlots = d.transformSlotVersion;
      W.c0(OP.XFORMS);
      const slots = new Set([...d.transforms.keys(), ...d.transformSlotVersion.keys()]);
      for (const k of slots) this.putXform(k);
    } else {
      const fw = this.xfWords, fv = this.xfVers;
      for (let i = 0, n = this.nXf; i < n; i++) {
        this.putXform(x[i], fw[i], fv[i]);
        fw[i] = undefined;
      }
    }
    this.nXf = 0;
    s.xfVer = d.transformVersion;
  }
  putXform(slot, mw, ver) {
    const W = this.w;
    if (mw !== undefined && (ver >>> 0) === ver) { // (fast path from Device.SetTransform: zero Map.get, inline 16-word bit copy)
      const p = W.begin(OP.XFORM, 20), I = W.I;
      I[p] = slot; I[p + 1] = 0; I[p + 2] = ver; I[p + 3] = 16;
      I[p + 4] = mw[0]; I[p + 5] = mw[1]; I[p + 6] = mw[2]; I[p + 7] = mw[3];
      I[p + 8] = mw[4]; I[p + 9] = mw[5]; I[p + 10] = mw[6]; I[p + 11] = mw[7];
      I[p + 12] = mw[8]; I[p + 13] = mw[9]; I[p + 14] = mw[10]; I[p + 15] = mw[11];
      I[p + 16] = mw[12]; I[p + 17] = mw[13]; I[p + 18] = mw[14]; I[p + 19] = mw[15];
      return;
    }
    const d = this.dev, m = d.transforms.get(slot), v = d.transformSlotVersion.get(slot);
    if (m && m.length === 16 && (v >>> 0) === v) { // (the common case, encoded in place)
      const p = W.begin(OP.XFORM, 20), I = W.I;
      I[p] = slot; I[p + 1] = 0; I[p + 2] = v; I[p + 3] = 16;
      W.F.set(m, p + 4); // (same element type: a copy of the bytes, bit-exact)
      return;
    }
    W.put(OP.XFORM, slot >>> 0, v, m ? new Int32Array(m.buffer, m.byteOffset, m.length) : null);
  }
  syncLights() {
    const d = this.dev, s = this.s, W = this.w;
    if (d.lights !== s.lights || d.lightEnabled !== s.enabledSet) { s.lights = d.lights; s.enabledSet = d.lightEnabled; s.lightShadow = new Map(); s.enabled = []; s.material = null; W.c0(OP.LIGHTS); }
    // (each light compared as words with the copy last recorded; its word view kept while the device keeps its array)
    const lights = d.lights, shadow = s.lightShadow;
    for (const i of lights.keys()) {
      const l = lights.get(i);
      let e = shadow.get(i);
      if (e === undefined || e.arr !== l) { const w = new Int32Array(l.buffer, l.byteOffset, l.length); e = { arr: l, w, sh: e?.sh?.length === w.length ? e.sh : null }; shadow.set(i, e); }
      const w = e.w, n = w.length;
      let sh = e.sh, same = sh !== null;
      if (same) for (let k = 0; k < n; k++) if (sh[k] !== w[k]) { same = false; break; }
      if (same) continue;
      if (sh === null) e.sh = sh = new Int32Array(n);
      sh.set(w);
      const p = W.begin(OP.LIGHT, 2 + n), I = W.I; I[p] = i >>> 0; I[p + 1] = n; I.set(w, p + 2);
    }
    s.lightSize = lights.size;
    let en = s.enabled.length === d.lightEnabled.size, k = 0;
    if (en) for (const i of d.lightEnabled) if (s.enabled[k++] !== i) { en = false; break; }
    if (!en) { s.enabled = [...d.lightEnabled]; W.put(OP.LIGHTS_ON, s.enabled); }
    const mt = d.material;
    if (s.matArr !== mt) { s.matArr = mt; s.matW = new Int32Array(mt.buffer, mt.byteOffset, mt.length); }
    const mw = s.matW, mn = mw.length;
    let msame = s.material !== null && s.material.length === mn; if (msame) for (let i = 0; i < mn; i++) if (s.material[i] !== mw[i]) { msame = false; break; }
    if (!msame) {
      if (s.material === null || s.material.length !== mn) s.material = new Int32Array(mn);
      s.material.set(mw);
      const p = W.begin(OP.MATERIAL, 1 + mn), I = W.I; I[p] = mn; I.set(mw, p + 1);
    }
    s.lightVer = d.lightVersion;
  }
  syncConsts() {
    const d = this.dev, s = this.s, W = this.w;
    if (d.vsConst !== s.consts[0] || d.psConst !== s.consts[1] || d.vsConstI !== s.consts[2] || d.psConstI !== s.consts[3] || d.vsConstB !== s.consts[4] || d.psConstB !== s.consts[5]) {
      for (let k = 0; k < 6; k++) { const a = s.consts[k] = d[CONST_FIELDS[k]]; s.cLo[k] = 0; s.cHi[k] = a ? a.length : -1; s.cWords[k] = a && k < 2 ? new Int32Array(a.buffer, a.byteOffset, a.length) : a; }
      W.put(OP.CONSTS, d.vsConst.length, d.psConst.length, d.vsConstI?.length ?? 0, d.psConstI?.length ?? 0, d.vsConstB?.length ?? 0, d.psConstB?.length ?? 0);
      this.constHook = 0x3f;
    }
    let m = this.constHook;
    this.constHook = 0;
    for (; m !== 0; m &= m - 1) {
      const k = 31 - Math.clz32(m & -m);
      const hi = s.cHi[k]; if (hi < 0) continue;
      const lo = s.cLo[k], a = s.consts[k];
      s.cLo[k] = Infinity; s.cHi[k] = -1;
      if (!a || hi <= lo) continue;
      const n = (hi < a.length ? hi : a.length) - lo;
      const p = W.begin(OP.CONST, 3 + n), I = W.I;
      I[p] = k; I[p + 1] = lo; I[p + 2] = n;
      const src = s.cWords[k]; // (floats as their bits)
      if (n >= 48 && k < 2) I.set(src.subarray(lo, lo + n), p + 3); else for (let i = 0; i < n; i++) I[p + 3 + i] = src[lo + i];
    }
  }
  // ---------------------------------------------------------------- work
  /** the backend creates a framebuffer for the surface it renders to (its `fbos`): StretchRect's GPU path follows */
  noteTarget(t) { if (t && t !== this.lastTarget) { this.fbos.add(t.id); this.lastTarget = t; } }
  /** a command that may read the bound resources was recorded: published at once (the render worker follows closely) */
  workDone() {
    const L = this.link, pos = this.w.produced;
    L.lastWorkEnd = pos;
    if (L.ctl === null) return;
    if (++L.drawsSinceNotify >= 32) L.publish();
    else { L.published = pos; Atomics.store(L.ctl, CTL.HEAD, pos | 0); } // (its low 32 bits: ToInt32 takes them, without a float modulo per draw once past 2^31)
  }
  beginScene() { if (this.link.failed) return; this.sel(); this.w.c0(OP.BEGIN_SCENE); }
  clear(n, rects, flags, color, z, stencil) {
    this.flush();
    const d = this.dev, mem = this.mem;
    this.noteTarget(d.renderTarget ?? d.backBuffers[0]);
    let r = null;
    if (n && rects) { r = new Int32Array(4 * n); for (let i = 0; i < 4 * n; i++) r[i] = mem.readS32(rects + 4 * i); }
    this.w.put(OP.CLEAR, n >>> 0, flags >>> 0, color >>> 0, z, stencil >>> 0, r);
    this.workDone();
  }
  drawPrimitive(type, start, count) {
    this.flush();
    const d = this.dev, L = this.link;
    this.noteTarget(d.renderTarget ?? d.backBuffers[0]);
    if (L.lazyN !== 0 || L.vbCheck !== null) {
      const sr = L.vbCheck === null ? this.streamsRead() : null;
      if (sr === null || sr.length !== 2 || (this.s.sRes[sr[0]]?.lz?.length ?? 0) !== 0) {
        this.readBuffers(-1, this.vertexCount(type, count), start, 0);
      }
    }
    if (L.stampDraws) this.stamp();
    this.w.c3(OP.DRAW, type, start, count);
    this.workDone();
  }
  drawIndexedPrimitive(type, minIdx, numV, start, count, base = this.dev.indices.base) {
    this.flush();
    const d = this.dev, L = this.link, ibr = this.s.ibRes;
    if (ibr) {
      this.noteTarget(d.renderTarget ?? d.backBuffers[0]); // (the backend draws nothing without indices)
      if (L.lazyN !== 0 || L.vbCheck !== null) {
        let need = L.vbCheck !== null || (ibr.lz !== null && ibr.lz.length !== 0);
        if (!need) {
          const sr = this.streamsRead();
          if (sr.length === 2) { const rr0 = this.s.sRes[sr[0]]; need = rr0 !== null && rr0 !== undefined && rr0.lz !== null && rr0.lz.length !== 0; }
          else need = true;
        }
        if (need) this.readBuffers(start, this.vertexCount(type, count), 0, base);
      }
    }
    if (L.stampDraws) this.stamp();
    const W = this.w;
    if ((base >>> 0) === base || (base | 0) === base) { const p = W.begin(OP.DRAW_INDEXED, 7), I = W.I; I[p] = type; I[p + 1] = minIdx; I[p + 2] = numV; I[p + 3] = start; I[p + 4] = count; I[p + 5] = (base >>> 0) === base ? 0 : 1; I[p + 6] = base; }
    else W.put(OP.DRAW_INDEXED, type, minIdx, numV, start, count, base);
    this.workDone();
  }
  /**
   * The vertex streams the current vertex layout reads, flat [stream, bytes of one vertex's elements (the layout's
   * stride: the end of its last element)]: the layout the backend draws with (WebGLDevice.currentLayout), by
   * declaration object (Direct3D 9 declarations, Direct3D 8 shader declarations) or FVF code.
   */
  streamsRead() {
    const d = this.dev, L = this.link;
    const key = d.api9 ? (d.vertexDecl ?? d.fvf) : (this.s.vs8o ?? d.vertexShader);
    if (key === this.srKey) return this.sr; // (the last draw's layout)
    let r = typeof key === 'object' ? L.layoutsByObj.get(key) : L.layoutsByFvf.get(key);
    if (r !== undefined) { this.srKey = key; this.sr = r; return r; }
    const layout = typeof key === 'object' ? (key.layout ?? declLayout(key.decl)) : fvfLayout(key >>> 0);
    r = [];
    if (layout.streams) for (const [n, st] of layout.streams) r.push(n, st.stride); else r.push(0, layout.stride);
    if (typeof key === 'object') L.layoutsByObj.set(key, r); else L.layoutsByFvf.set(key, r);
    this.srKey = key; this.sr = r;
    return r;
  }
  /**
   * The lowest and highest index of an index buffer's indices [first, first + n) (guest memory: what the draw reads —
   * not the call's MinIndex / NumVertices, which may understate it), cached per first index until the buffer is written.
   * Null: no index read.
   */
  indexRange(ib, rr, first, n) {
    const isz = ib.fmt === 101 ? 2 : 4, a0 = first * isz, a1 = Math.min(ib.length, a0 + n * isz);
    if (!(a1 > a0)) return null;
    const cnt = (a1 - a0) / isz | 0, small = cnt <= 64; // (a few indices: scanned again rather than cached)
    let c = null, e;
    if (!small) {
      c = rr.ix;
      if (c === null || c.w !== rr.wgen) c = rr.ix = { w: rr.wgen, m: new Map() };
      e = c.m.get(first);
      if (e !== undefined && e[0] === n) return e;
    }
    const u8 = this.mem.u8, base = (ib.mem + a0) >>> 0, L = this.link;
    L.stats.ixScans++; L.stats.ixScanned += cnt;
    if (L.u16 === null || L.u16.buffer !== u8.buffer) { L.u16 = new Uint16Array(u8.buffer); L.u32 = new Uint32Array(u8.buffer); } // (whole-memory views)
    let lo = Infinity, hi = -1;
    if (isz === 2 && (base & 1) === 0) { const v = L.u16, b = base >>> 1; for (let i = b; i < b + cnt; i++) { const x = v[i]; if (x < lo) lo = x; if (x > hi) hi = x; } }
    else if (isz === 4 && (base & 3) === 0) { const v = L.u32, b = base >>> 2; for (let i = b; i < b + cnt; i++) { const x = v[i]; if (x < lo) lo = x; if (x > hi) hi = x; } }
    else for (let i = 0; i < cnt; i++) { const p = base + i * isz, x = isz === 2 ? u8[p] | u8[p + 1] << 8 : (u8[p] | u8[p + 1] << 8 | u8[p + 2] << 16 | u8[p + 3] << 24) >>> 0; if (x < lo) lo = x; if (x > hi) hi = x; }
    if (hi < 0) return null;
    e = [n, lo, hi];
    if (c !== null) { if (c.m.size >= 4096) c.m.clear(); c.m.set(first, e); }
    return e;
  }
  /**
   * Before a draw (`first` index and `nIdx` indices, or first < 0: `nv` vertices from `start`): the bytes it reads of
   * buffers whose contents travel in the ring and that were written since their last copy go into the ring now — its
   * indices, and for each stream of the layout the vertices from the lowest to the highest one it reads (the indices'
   * own range, from the index data; an instance data stream: its elements the instances read, d3d9-shaders.js). Anything
   * that cannot be bounded copies the whole buffer.
   */
  readBuffers(first, nIdx, start, base) {
    const d = this.dev, s = this.s, L = this.link;
    let v0 = start, v1 = start + nIdx - 1, ib = null, ibr = null;
    if (first >= 0) { // (indexed: nIdx indices from `first`)
      ibr = s.ibRes; ib = ibr?.buf; if (!ib) return;
      const isz = ib.fmt === 101 ? 2 : 4;
      if (ibr.lz?.length) {
        if ((ibr.lzStream && !ibr.lzProbe && ib.length <= 524288) || pendingBytes(ibr.lz) <= LAZY_ALL) L.lazyTake(ib, ibr, 0, ib.length);
        else L.lazyTake(ib, ibr, first * isz, first * isz + nIdx * isz);
      }
      v0 = 0; v1 = -1;
    }
    const ni = first >= 0 && d.freqMask ? instanceCount(d) : -1; // (the instances of an indexed draw with stream frequencies set; -1: none set)
    if (ni === 0) return; // (no instance: nothing read)
    const sr = this.streamsRead(), st = d.streams;
    for (let k = 0; k < sr.length; k += 2) {
      const n = sr[k], rr = s.sRes[n], b = rr?.buf;
      if (!b || !(rr.lz?.length || rr.model)) continue;
      if (rr.lz?.length && ((rr.lzStream && !rr.lzProbe && b.length <= 524288) || pendingBytes(rr.lz) <= LAZY_ALL)) { L.lazyTake(b, rr, 0, b.length); continue; } // (few bytes pending or sequential streaming buffer: all of them at once, enabling bufferData orphaning)
      const x = st[n], ext = sr[k + 1], stride = x.stride || ext, off = x.offset ?? 0, div = ni > 0 ? streamDivisor(x) : 0;
      let lo, hi;
      if (div !== 0) { lo = off; hi = off + Math.floor((ni - 1) / div) * stride + ext; } // (instance data: from its first element, whatever the base vertex)
      else {
        if (first >= 0 && v1 < v0) { const e = this.indexRange(ib, ibr, first, nIdx); if (e === null) return; v0 = e[1]; v1 = e[2]; }
        if (v1 < v0) return;
        lo = off + (base + v0) * stride; hi = off + (base + v1) * stride + ext;
      }
      if (!Number.isFinite(lo) || !Number.isFinite(hi)) { lo = 0; hi = b.length; } // (anything else: the whole buffer)
      if (lo < 0) lo = 0;
      if (hi > b.length) hi = b.length;
      if (rr.lz?.length) L.lazyTake(b, rr, lo, hi);
    }
    if (L.vbCheck !== null) this.checkReads(first, nIdx, start, base, ib, ibr, ni);
  }
  /**
   * ORTHROS_VB_CHECK=1 (a worker debug global): after the copies of a draw, every byte it reads of a buffer whose
   * contents travel in the ring — each index, and each vertex an index (or the vertex range) names, its whole layout
   * extent — is compared with guest memory through the link's copy of the mirror's contents. A difference is a draw
   * that would read stale data: counted (stats.vbStale), the first ones logged.
   */
  checkReads(first, nIdx, start, base, ib, ibr, ni) {
    const d = this.dev, s = this.s, L = this.link, u8 = this.mem.u8;
    const same = (rr, b, lo, hi) => { if (lo < 0) lo = 0; if (hi > b.length) hi = b.length; const m = rr.model, a = b.mem >>> 0; for (let i = lo; i < hi; i++) if (m[i] !== u8[a + i]) return i; return -1; };
    let bad = null;
    let idx = null;
    if (first >= 0) {
      const isz = ib.fmt === 101 ? 2 : 4, a0 = first * isz, a1 = Math.min(ib.length, a0 + nIdx * isz);
      if (ibr.model) { const at = same(ibr, ib, a0, a1); if (at >= 0) bad = `index buffer #${ib.id} byte ${at} (indices ${first}+${nIdx})`; }
      idx = [];
      for (let p = (ib.mem + a0) >>> 0, e = (ib.mem + a1) >>> 0; p + isz <= e; p += isz) idx.push(isz === 2 ? u8[p] | u8[p + 1] << 8 : (u8[p] | u8[p + 1] << 8 | u8[p + 2] << 16 | u8[p + 3] << 24) >>> 0);
    }
    const sr = this.streamsRead();
    for (let k = 0; k < sr.length && bad === null; k += 2) {
      const n = sr[k], rr = s.sRes[n], b = rr?.buf;
      if (!b || !rr.model) continue;
      const x = d.streams[n], ext = sr[k + 1], stride = x.stride || ext, off = x.offset ?? 0, div = ni > 0 ? streamDivisor(x) : 0;
      const one = (v) => { const lo = off + (div ? v : base + v) * stride, at = same(rr, b, lo, lo + ext); if (at >= 0) bad = `stream ${n} buffer #${b.id} byte ${at} (vertex ${v}, base ${base}, stride ${stride}, offset ${off}${idx ? `, indices ${first}+${nIdx}` : `, vertices ${start}+${nIdx}`})`; };
      if (div) { for (let e = 0; e <= Math.floor((ni - 1) / div) && off + e * stride < b.length && bad === null; e++) one(e); } // (instance data: element e at off + e * stride)
      else if (idx) { const seen = new Set(); for (const v of idx) { if (seen.has(v)) continue; seen.add(v); one(v); if (bad !== null) break; } } else for (let v = start; v < start + nIdx && bad === null; v++) one(v);
    }
    L.stats.vbChecked++;
    if (bad !== null) { L.stats.vbStale++; if (L.stats.vbStale <= 20) L.log(`render record: VB check: draw ${d.draws} reads stale data: ${bad}`); }
  }
  /**
   * The draw probe (draw-probe.js) compares the TEXTUREFACTOR its backend reads with the game's own: while it asks
   * (link.stampDraws, set by render-host.js), each draw is preceded by that value and the device's state version as
   * this device holds them (OP.PROBE; the mirror keeps the last one).
   */
  stamp() { const d = this.dev; this.w.c2(OP.PROBE, (d.rs.get(60) ?? 0xffffffff) | 0, d.stateVersion | 0); }
  vertexCount(type, prims) { switch (type) { case 1: return prims; case 2: return prims * 2; case 3: return prims + 1; case 4: return prims * 3; default: return prims + 2; } }
  drawPrimitiveUP(type, count, data, stride) {
    this.flush();
    this.noteTarget(this.dev.renderTarget ?? this.dev.backBuffers[0]);
    const n = this.vertexCount(type, count) * stride;
    if (this.link.stampDraws) this.stamp();
    this.w.put(OP.DRAW_UP, type, count, stride, this.mem.bytes(data, Math.max(0, n)));
    this.workDone();
  }
  drawIndexedPrimitiveUP(type, minIdx, numV, count, idx, ifmt, data, stride) {
    this.flush();
    this.noteTarget(this.dev.renderTarget ?? this.dev.backBuffers[0]);
    const nv = (minIdx + numV) * stride, ni = this.vertexCount(type, count) * (ifmt === 101 ? 2 : 4);
    if (this.link.stampDraws) this.stamp();
    this.w.put(OP.DRAW_INDEXED_UP, type, minIdx, numV, count, ifmt, stride, this.mem.bytes(data, Math.max(0, nv)), this.mem.bytes(idx, Math.max(0, ni)));
    this.workDone();
  }
  present() {
    const L = this.link;
    if (L.failed) return; // (the devices have the in-thread backend from the next call on: this frame is not shown)
    this.flush();
    const d = this.dev;
    this.noteTarget(d.backBuffers[0]);
    const frame = ++L.frames;
    this.w.c1(OP.PRESENT, frame);
    L.lastWorkEnd = this.w.produced;
    if (d.backBuffers.length > 1 && d.pp.swap !== 3) { // (the backend rotates its framebuffers: so does this copy of its keys)
      const ids = d.backBuffers.map((b) => b.id), has = ids.map((id) => this.fbos.has(id));
      ids.forEach((id, i) => { if (has[(i + 1) % ids.length]) this.fbos.add(id); else this.fbos.delete(id); });
      this.lastTarget = null;
    }
    if (L.ctl) Atomics.store(L.ctl, CTL.FRAMES, frame);
    if (L.recTime || globalThis.ORTHROS_REC_TIME) L.recTimeStep();
    if (L.vbCheck !== null || globalThis.ORTHROS_VB_CHECK) L.checkStep();
    L.publish(true);
    if (L.ctl) L.waitFor(() => Atomics.load(L.ctl, CTL.SHOWN) >= frame - MAX_FRAMES_IN_FLIGHT, CTL.SHOWN, 'frame');
  }
  readbackSurface(sf) {
    const L = this.link;
    if (L.failed) return; // (render-target contents are lost with the render worker anyway)
    this.flush();
    this.ensureRes(sf);
    // (the memory the pixels go to: the mirror's surface gets it once they are read, as the backend allocates it; a
    // surface with memory is written in place — after every command before the readback, nothing to protect)
    const had = sf.mem;
    if (!had) { this.readbackOf = sf; sf.ensureMem(this.dev.proc); this.readbackOf = null; }
    this.noteTarget(sf);
    const t = ++L.tickets, t0 = performance.now();
    if (had) this.w.c3(OP.READBACK, sf.id, t, 0); else this.w.c3(OP.READBACK, sf.id, t, sf.mem);
    L.lastWorkEnd = this.w.produced;
    if (L.replayer) { L.publish(true); }
    else L.waitFor(() => Atomics.load(L.ctl, CTL.READBACK) === t, CTL.READBACK, 'readback');
    L.stats.readbacks++; void t0;
  }
  readbackFrontBuffer(sf) { const b = this.dev.backBuffers[0]; this.readbackSurface(b); if (b.mem && b.fmt === sf.fmt) this.mem.copy(sf.ensureMem(this.dev.proc), b.mem, Math.min(b.bytes, sf.bytes)); }
  copyRects(src, dst, rects, n, points) { return copyRectsCpu(this.mem, this.dev.proc, src, dst, rects, n, points, (x) => this.readbackSurface(x)); }
  stretchRect(src, sr, dst, dr, filter) {
    if (this.link.failed) return null; // (copied on the CPU)
    if (!this.fbos.has(src.id) || (dst.usage & 2)) return null;
    this.flush();
    this.ensureRes(src); this.ensureRes(dst);
    const mem = this.mem, rect = (p) => (p ? [mem.readS32(p), mem.readS32(p + 4), mem.readS32(p + 8), mem.readS32(p + 12)] : null);
    this.w.put(OP.STRETCH, src.id, dst.id, filter >>> 0, rect(sr), rect(dr));
    this.noteTarget(dst);
    this.link.ref(recOf(src)); this.link.ref(recOf(dst));
    this.workDone();
    return 0;
  }
  setGamma(ramp) { if (this.link.failed) return; this.sel(); this.w.put(OP.GAMMA, ramp.subarray(0, 1536)); }
  reset() { if (this.link.failed) return; this.flush(); this.w.c0(OP.RESET); this.fbos.clear(); this.lastTarget = null; }
  /** stop recording (the device gets another backend): the state tables' hooks removed */
  detach() {
    this.link.recorders.delete(this);
    for (const t of [this.s.rs, ...(this.s.tss ?? []), ...(this.s.samplers ?? [])]) if (t && t.rec === this) t.rec = null;
  }
  destroy() {
    this.link.recorders.delete(this);
    for (const t of [this.s.rs, ...(this.s.tss ?? []), ...(this.s.samplers ?? [])]) if (t && t.rec === this) t.rec = null;
    if (this.link.failed) return;
    this.sel(); this.w.c1(OP.DEVICE_DESTROY, this.id);
  }
}
