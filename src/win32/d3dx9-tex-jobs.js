// D3DX texture jobs (docs/api-layer.md "D3DX texture jobs"): the pixel work of D3DX's texture loaders — converting an
// image's levels, generating mip levels, writing RGBA into a surface, D3DXFilterTexture's chains — handed to texture
// helper workers while the game thread goes on. The calls still answer at once with their exact result: every check and
// error stays on the game thread, which also allocates the levels' memory and marks them written before the job is
// handed out; only the bytes come later. The helpers write them straight into the guest's memory (shared), running
// the same functions as the synchronous path (d3dx9-texwork.js): the same bytes.
// Each level a job reads or writes carries the job's fence (Surface.texJob, its texture's too): whatever touches the
// level's memory — a lock, a copy, a draw binding the texture, a release, a snapshot — waits for it first (Surface.mem).
// The jobs of one texture go to one helper, in order. A helper that stops answering: its jobs run again here.
// One set of helpers serves every machine of the page (a game's launcher and the game are two processes, each its own
// guest memory): each job names its memory, handed to the helpers the first time (and dropped once collected).
import { fillChainFromImage, blitInto, sourceRgba, filterChain } from './d3dx9-texwork.js';
import { acct, C as ACCT } from '../core/frame-acct.js';
import { parseImage } from './d3dx9-image.js';

export class TexJobs {
  /**
   * @param {number} helpers number of helper workers
   * @param {() => { postMessage: (m: any) => void, terminate?: () => void }} spawn a helper (a Worker running d3dx9-tex-helper.js)
   * @param {(m: string) => void} [log]
   * @param {{ firstMs?: number, ms?: number }} [timeouts] how long a wait may last (the first job: the helpers loading)
   */
  constructor(helpers, spawn, log = () => {}, timeouts = {}) {
    this.log = log; this.timeouts = { firstMs: timeouts.firstMs ?? 15000, ms: timeouts.ms ?? 5000 };
    this.ctl = new Int32Array(new SharedArrayBuffer(4 * Math.max(1, helpers)));
    this.workers = []; this.seq = []; this.pending = []; this.answered = [];
    this.broken = false; this.errors = 0;
    for (let i = 0; i < helpers; i++) {
      const w = spawn();
      w.onmessage = (e) => { if (e.data?.error && this.errors++ < 8) this.log(`d3dx texture job failed on helper ${i}: ${e.data.error}`); };
      w.postMessage({ init: true, ctl: this.ctl.buffer, index: i });
      this.workers.push(w); this.seq.push(0); this.pending.push([]); this.answered.push(false);
    }
    // (the guest memories handed to the helpers: an id each; a collected one is dropped by the helpers too)
    this.memIds = new WeakMap(); this.nextMem = 1;
    this.memGone = typeof FinalizationRegistry === 'function' ? new FinalizationRegistry((id) => { for (const w of this.workers) w.postMessage({ drop: id }); }) : null;
    this.stats = { jobs: 0, waits: 0, waitMs: 0, local: 0 };
  }
  /** the helper of a texture (its jobs in order on one helper) */
  helperOf(id) { return id % this.workers.length; }
  /** Hand a job on guest memory `mem` to helper `h`; returns its fence. (Never once broken: the caller runs the job itself.) */
  submit(h, job, mem) {
    let id = this.memIds.get(mem);
    if (id === undefined) {
      this.memIds.set(mem, id = this.nextMem++);
      for (const w of this.workers) w.postMessage({ memory: mem.memory, memId: id });
      this.memGone?.register(mem, id);
    }
    job.memId = id;
    const seq = job.seq = ++this.seq[h];
    const q = this.pending[h], done = Atomics.load(this.ctl, h);
    while (q.length && q[0].job.seq <= done) q.shift(); // (kept until done: rerun here if the helper stops answering)
    q.push({ job, mem });
    this.workers[h].postMessage(job);
    this.stats.jobs++;
    return { h, seq };
  }
  done(f) { return Atomics.load(this.ctl, f.h) >= f.seq; }
  /** Wait for a fence (Atomics.wait: the emulator runs in a worker). */
  wait(f) {
    if (!f || this.done(f)) return;
    const t0 = performance.now(), ap = acct.enter(ACCT.tex); // (frame accounting: waiting for a texture job)
    // (the limit runs from the helper's last progress, not from the start of the wait: a helper with a long queue that
    // keeps finishing jobs is not stuck)
    let seen = Atomics.load(this.ctl, f.h), since = t0;
    try {
      for (;;) {
        const v = Atomics.load(this.ctl, f.h);
        if (v >= f.seq) break;
        const now = performance.now();
        if (v !== seen) { seen = v; since = now; }
        const limit = this.answered[f.h] ? this.timeouts.ms : this.timeouts.firstMs;
        if (this.broken || now - since > limit) { this.takeOver(limit); return; }
        Atomics.wait(this.ctl, f.h, v, 50);
      }
      this.answered[f.h] = true;
      const q = this.pending[f.h], done = Atomics.load(this.ctl, f.h);
      while (q.length && q[0].job.seq <= done) q.shift(); // (the done jobs' inputs released now, not at the next submit)
    } finally { this.stats.waits++; this.stats.waitMs += performance.now() - t0; acct.leave(ap); }
  }
  /** every job done (a snapshot, a device reset) */
  settleAll() { for (let h = 0; h < this.workers.length; h++) this.wait({ h, seq: this.seq[h] }); }
  /**
   * Helpers not answering: never used again — their jobs not yet done run here, in order, with the same functions (a job
   * the helper had begun is run again from its inputs).
   */
  takeOver(limit) {
    if (!this.broken) { this.broken = true; this.log(`d3dx texture jobs: helpers did not answer within ${limit} ms, the remaining jobs run on this thread from now on`); for (const w of this.workers) w.terminate?.(); }
    for (let h = 0; h < this.workers.length; h++) {
      const done = Atomics.load(this.ctl, h);
      for (const { job, mem } of this.pending[h]) if (job.seq > done) { runJob(mem, job); this.stats.local++; }
      this.pending[h] = []; Atomics.store(this.ctl, h, this.seq[h]);
    }
  }
}

/** write `data` into a level's memory (at most its bytes) */
const writeLevel = (mem, l, data) => mem.writeBytes(l.mem, data.subarray(0, Math.min(data.length, l.bytes)));

/**
 * Run one job on guest memory `mem`:
 * - image: { im (levels of face 0; or a JPEG file's bytes, `jpeg`, decoded here), fmt, levels, w, h, o } — fillChainFromImage
 * - blit: { dst, dr, src: { fmt, bytes, start, pitch, sr, sw, sh }, filter, colorKey, keep } — the source rectangle's bytes
 *   (a copy, from `start`) as RGBA into dst (blitInto); keep: a shared array receiving the RGBA kept (D3DXFilterTexture's)
 * - filter: { levels (each its kept RGBA, `cache`), src, point } — filterChain
 */
export function runJob(mem, job) {
  if (job.kind === 'image') fillChainFromImage(mem, job.im.jpeg ? parseImage(job.im.jpeg) : job.im, 0, job.fmt, job.levels, job.w, job.h, job.o, (i, data) => writeLevel(mem, job.levels[i], data));
  else if (job.kind === 'blit') {
    const s = job.src, copy = s.bytes;
    const rgba = s.rgba ?? sourceRgba({ bytes: (a, n) => copy.subarray(a, a + n) }, s.fmt, -s.start, s.sr, s.pitch, s.sw, s.sh);
    const r = blitInto(mem, job.dst, job.dr, rgba, s.sw, s.sh, job.filter, job.colorKey);
    if (r?.rgba && job.keep) job.keep.set(r.rgba);
  } else if (job.kind === 'filter') filterChain(mem, job.levels, job.src, job.point, (l) => l.cache ?? null, (l, data) => writeLevel(mem, l, data));
  else throw new Error(`unknown job ${job.kind}`);
}

/**
 * The helper side (d3dx9-tex-helper.js): its first message carries the fence words, then guest memories (`memId`) and jobs,
 * run in order on the memory they name; each one done is counted in this helper's word (Atomics.notify wakes a waiting
 * game thread). `report`: a failed job's error sent back (logged by the game thread when it next idles).
 */
export function texHelper(GuestMemory, report = null) {
  let ctl = null, index = 0;
  const mems = new Map();
  return (m) => {
    if (m.init) { ctl = new Int32Array(m.ctl); index = m.index; return; }
    if (m.memory) { mems.set(m.memId, new GuestMemory({ memory: m.memory })); return; }
    if (m.drop) { mems.delete(m.drop); return; }
    try {
      const mem = mems.get(m.memId);
      if (!mem) throw new Error(`no guest memory ${m.memId}`);
      runJob(mem, m);
    } catch (e) { report?.({ error: `${m.kind}: ${e?.stack ?? e}` }); } finally {
      // (never lowers the word: after a takeover the game thread has set it to the last job's number)
      for (let v = Atomics.load(ctl, index); v < m.seq; v = Atomics.load(ctl, index)) if (Atomics.compareExchange(ctl, index, v, m.seq) === v) break;
      Atomics.notify(ctl, index);
    }
  };
}
