// Multi-threaded Tile Worker Pool for the WASM SIMD software rasterizer (src/gfx/soft/).
// Works identically in Browser Web Workers and Node worker_threads.
// Zero busy-waiting: workers sleep on Atomics.wait(CTL.JOB_SEQ); main thread participates as
// worker 0 and sleeps on Atomics.wait(CTL.DONE_WORKERS) if any helper is still finishing.
import { CTL, MAX_WORKERS } from './arena.js';
import { buildTileEngineModule, PIPE_TABLE_SIZE } from './tile-engine.js';

const IS_NODE = typeof process !== 'undefined' && !!process.versions?.node;

/** Default thread count for software rendering: leave 1 core free for the emulator on 4-core CPUs. */
export function defaultSoftThreads() {
  const env = Number(globalThis.ORTHROS_SOFT_THREADS);
  if (env >= 1 && env <= MAX_WORKERS) return env | 0;
  const hw = typeof navigator !== 'undefined' ? (navigator.hardwareConcurrency || 4) : 4;
  // On 4-core machines: 3 threads (render worker + 2 helpers) leave 1 core free for emulator.
  // On 6+ core machines: scale up to cores - 2 (max 8) to use available cores without starving the emulator.
  return Math.max(1, Math.min(MAX_WORKERS, hw <= 2 ? 1 : hw <= 4 ? hw - 1 : hw - 2));
}

export class TilePool {
  /**
   * @param {import('./arena.js').SoftArena} arena
   * @param {{ threads?: number, log?: (m: string) => void }} [opts]
   */
  constructor(arena, opts = {}) {
    this.arena = arena;
    this.log = opts.log ?? (() => {});
    const req = opts.threads ?? defaultSoftThreads();
    this.threads = arena.shared ? Math.max(1, Math.min(MAX_WORKERS, req)) : 1;
    this.helpers = [];
    this.canCloneModule = true;
    this.table = new WebAssembly.Table({ element: 'anyfunc', initial: PIPE_TABLE_SIZE, maximum: PIPE_TABLE_SIZE });
    this.tileEngineBytes = buildTileEngineModule(arena.shared);
    this.tileEngineMod = new WebAssembly.Module(this.tileEngineBytes);
    const teInst = new WebAssembly.Instance(this.tileEngineMod, { env: { mem: arena.memory, tbl: this.table } });
    this.runTiles = teInst.exports.run_tiles;
    this.nextPipeIdx = 1; // slot 0 reserved
    this.installed = [];  // all { pipeIdx, mod, bytes } installed so far
    this.pending = [];    // { pipeIdx, mod, bytes } not yet synced to helpers
    this.started = false;
    this.passInFlight = false;
  }

  packModules(list) {
    if (this.canCloneModule) return list.map((r) => ({ pipeIdx: r.pipeIdx, mod: r.mod }));
    return list.map((r) => ({ pipeIdx: r.pipeIdx, bytes: r.bytes }));
  }

  postInit(w, workerId) {
    if (this.canCloneModule) {
      try {
        w.postMessage({ type: 'init', workerId, memory: this.arena.memory, tileEngineMod: this.tileEngineMod, modules: this.packModules(this.installed) });
        return;
      } catch {
        this.canCloneModule = false;
      }
    }
    w.postMessage({ type: 'init', workerId, memory: this.arena.memory, tileEngineBytes: this.tileEngineBytes, modules: this.packModules(this.installed) });
  }

  /** Spawn the N-1 helper tile workers and await their ready signal before any draw runs. */
  async start() {
    if (this.started) return;
    this.started = true;
    const nHelpers = this.threads - 1;
    this.arena.views();
    Atomics.store(this.arena.i32, CTL.NUM_WORKERS, this.threads);
    if (nHelpers <= 0) return;

    const workerUrl = new URL('./tile-worker.js', import.meta.url);
    const readyPromises = [];

    if (IS_NODE) {
      const { Worker } = await import('node:worker_threads');
      for (let i = 1; i <= nHelpers; i++) {
        const w = new Worker(workerUrl);
        this.helpers.push(w);
        readyPromises.push(new Promise((resolve, reject) => {
          const onMsg = (m) => { if (m?.type === 'ready') { w.off('message', onMsg); resolve(); } };
          w.on('message', onMsg);
          w.on('error', reject);
        }));
        this.postInit(w, i);
      }
    } else if (typeof Worker !== 'undefined') {
      try {
        for (let i = 1; i <= nHelpers; i++) {
          const w = new Worker(workerUrl, { type: 'module' });
          this.helpers.push(w);
          readyPromises.push(new Promise((resolve, reject) => {
            const onMsg = (e) => { if (e.data?.type === 'ready') { w.removeEventListener('message', onMsg); resolve(); } };
            w.addEventListener('message', onMsg);
            w.addEventListener('error', reject);
          }));
          this.postInit(w, i);
        }
      } catch (err) {
        this.log(`d3d-soft: helper workers unavailable (${err.message}), running single-threaded`);
        for (const w of this.helpers) try { w.terminate(); } catch {}
        this.helpers.length = 0;
        readyPromises.length = 0;
        this.threads = 1;
        Atomics.store(this.arena.i32, CTL.NUM_WORKERS, 1);
      }
    } else {
      this.threads = 1;
      Atomics.store(this.arena.i32, CTL.NUM_WORKERS, 1);
    }
    await Promise.all(readyPromises);
    this.pending.length = 0;
  }

  /**
   * Register a newly compiled pixel pipeline WASM module into the local table (and queue it
   * for helper workers before the next pass dispatch). Returns its `pipeIdx`.
   */
  registerPipeline(bytes) {
    if (this.nextPipeIdx >= PIPE_TABLE_SIZE) throw new Error('SoftRenderer pipeline table exhausted (4096)');
    const pipeIdx = this.nextPipeIdx++;
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod, { env: { mem: this.arena.memory } });
    this.table.set(pipeIdx, inst.exports.rast_tri);
    const rec = { pipeIdx, mod, bytes };
    this.installed.push(rec);
    if (this.helpers.length) this.pending.push(rec);
    return pipeIdx;
  }

  /** Sync any newly compiled pipeline modules to all helper workers before dispatching tiles. */
  syncModules() {
    if (!this.pending.length || !this.helpers.length) return;
    if (this.passInFlight) this.waitPass();
    const raw = this.pending.splice(0);
    const A = this.arena; A.views();
    const ctl = A.i32;
    Atomics.store(ctl, CTL.SYNC_DONE, 0);
    Atomics.store(ctl, CTL.PHASE, 3);
    const seq = Atomics.add(ctl, CTL.JOB_SEQ, 1) + 1;
    let payload = this.packModules(raw);
    for (let i = 0; i < this.helpers.length; i++) {
      try {
        this.helpers[i].postMessage({ type: 'modules', list: payload, seq });
      } catch {
        this.canCloneModule = false;
        payload = this.packModules(raw);
        this.helpers[i].postMessage({ type: 'modules', list: payload, seq });
      }
    }
    Atomics.notify(ctl, CTL.JOB_SEQ);
    // Sleep in Atomics.wait until every helper finishes installing the modules (ZERO busy-wait!)
    const n = this.helpers.length;
    for (let v; (v = Atomics.load(ctl, CTL.SYNC_DONE)) < n;) {
      Atomics.wait(ctl, CTL.SYNC_DONE, v, 50);
    }
  }

  /**
   * Wake helper tile workers asynchronously and return IMMEDIATELY so Thread 0 can overlap
   * Pass N+1 frontend (VS + binning into the other Frame Arena slot) with Pass N rasterization!
   */
  dispatchPassAsync() {
    const A = this.arena; A.views();
    const ctl = A.i32;
    if (!this.helpers.length) {
      ctl[CTL.NEXT_TILE] = 0;
      this.runTiles(0);
      return;
    }
    if (this.passInFlight) this.waitPass();
    if (this.pending.length) this.syncModules();
    Atomics.store(ctl, CTL.NEXT_TILE, 0);
    Atomics.store(ctl, CTL.DONE_WORKERS, 0);
    Atomics.store(ctl, CTL.PHASE, 1);
    Atomics.add(ctl, CTL.JOB_SEQ, 1);
    Atomics.notify(ctl, CTL.JOB_SEQ);
    this.passInFlight = true;
  }

  /**
   * Finish any in-flight async render pass: Thread 0 steals any remaining tiles immediately as
   * worker 0, then sleeps on Atomics.wait (ZERO busy-wait) until all helpers complete.
   */
  waitPass() {
    if (!this.passInFlight) return;
    const A = this.arena; A.views();
    const ctl = A.i32;
    this.runTiles(0);
    const n = this.helpers.length;
    for (let v; (v = Atomics.load(ctl, CTL.DONE_WORKERS)) < n;) {
      Atomics.wait(ctl, CTL.DONE_WORKERS, v, 50);
    }
    this.passInFlight = false;
  }

  /**
   * Execute the current render pass synchronously across all participating threads (main + helpers).
   * Pass header (PASS.*) must already be written into SoftArena before calling.
   */
  dispatchPass() {
    if (!this.helpers.length) {
      const A = this.arena; A.views();
      A.i32[CTL.NEXT_TILE] = 0;
      this.runTiles(0);
      return;
    }
    this.dispatchPassAsync();
    this.waitPass();
  }

  /** Shut down helper tile workers cleanly. */
  destroy() {
    if (this.passInFlight) this.waitPass();
    if (!this.helpers.length) return;
    const A = this.arena; A.views();
    Atomics.store(A.i32, CTL.PHASE, 2);
    Atomics.add(A.i32, CTL.JOB_SEQ, 1);
    Atomics.notify(A.i32, CTL.JOB_SEQ);
    for (const w of this.helpers) {
      try { w.postMessage({ type: 'shutdown' }); w.terminate?.(); } catch { /* ignore */ }
    }
    this.helpers.length = 0;
  }
}
