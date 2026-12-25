// Multi-threaded Tile Worker Pool for the WASM SIMD software rasterizer (src/gfx/soft/).
// Works identically in Browser Web Workers and Node worker_threads.
// Zero busy-waiting: workers sleep on Atomics.wait(CTL.JOB_SEQ); main thread participates as
// worker 0 and sleeps on Atomics.wait(CTL.DONE_WORKERS) if any helper is still finishing.
import { CTL, DXT, MAX_WORKERS } from './arena.js';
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
    this.requestedThreads = arena.shared ? Math.max(1, Math.min(MAX_WORKERS, req)) : 1;
    this.maxThreads = arena.shared ? Math.max(this.requestedThreads, Math.min(MAX_WORKERS, opts.maxThreads ?? this.requestedThreads)) : 1;
    this.threads = this.requestedThreads;
    this.activeThreads = this.requestedThreads;
    this.helpers = [];
    this.canCloneModule = true;
    this.table = new WebAssembly.Table({ element: 'anyfunc', initial: PIPE_TABLE_SIZE, maximum: PIPE_TABLE_SIZE });
    this.tileEngineBytes = buildTileEngineModule(arena.shared);
    this.tileEngineMod = new WebAssembly.Module(this.tileEngineBytes);
    const teInst = new WebAssembly.Instance(this.tileEngineMod, { env: { mem: arena.memory, tbl: this.table } });
    this.runTiles = teInst.exports.run_tiles;
    this.runDxt = teInst.exports.run_dxt;
    this.runDxtSingle = teInst.exports.run_dxt_single;
    this.dxtScratchPtr = 0;
    this.dxtScratchLen = 0;
    this.nextPipeIdx = 1; // slot 0 reserved
    this.freePipeIdxs = [];
    this.installedByIdx = new Map(); // pipeIdx -> { pipeIdx, mod, bytes }
    this.pending = [];    // { pipeIdx, mod, bytes } not yet synced to helpers
    this.started = false;
    this.passInFlight = false;
    this.degraded = false;
    this.destroyed = false;
    this.waitTimeoutMs = opts.waitTimeoutMs ?? 5000;
    this.recoverDelayMs = opts.recoverDelayMs ?? 2000;
    this.maxRecoveries = opts.maxRecoveries ?? 3;
    this.recoveries = 0;
    this.recoverTimer = null;
    this.recoverPromise = null;
  }

  /** Degrade gracefully to single-threaded mode if any helper worker dies or stalls, scheduling recovery. */
  onHelperFailed(reason) {
    if (this.degraded || this.destroyed) return;
    this.degraded = true;
    this.log(`d3d-soft: helper worker failed (${reason}), falling back to single-threaded`);
    const old = this.helpers.splice(0);
    this.pending.length = 0;
    this.threads = 1;
    this.activeThreads = 1;
    const A = this.arena; A.views();
    Atomics.store(A.i32, CTL.NUM_WORKERS, 1);
    Atomics.store(A.i32, CTL.PHASE, 2);
    Atomics.add(A.i32, CTL.JOB_SEQ, 1);
    Atomics.add(A.i32, CTL.PARK_SEQ, 1);
    Atomics.notify(A.i32, CTL.JOB_SEQ);
    Atomics.notify(A.i32, CTL.PARK_SEQ);
    for (const w of old) {
      try { w.terminate?.(); } catch { /* ignore */ }
    }
    if (!this.destroyed && this.maxThreads > 1 && reason !== 'startup unavailable' && this.recoveries < this.maxRecoveries && !this.recoverTimer) {
      this.recoverTimer = setTimeout(() => {
        this.recoverTimer = null;
        if (this.degraded && !this.destroyed && !this.passInFlight) this.recover().catch(() => {});
      }, this.recoverDelayMs);
    }
  }

  /** Attempt to respawn helper tile workers after a transient failure / suspend, re-syncing all pipelines. */
  async recover() {
    if (!this.degraded || this.destroyed || this.passInFlight || this.maxThreads <= 1) return false;
    if (this.recoverPromise) return this.recoverPromise;
    if (this.recoveries >= this.maxRecoveries) return false;
    this.recoveries++;
    this.recoverPromise = (async () => {
      if (this.recoverTimer) { clearTimeout(this.recoverTimer); this.recoverTimer = null; }
      this.degraded = false;
      this.started = false;
      this.threads = this.maxThreads;
      this.activeThreads = this.requestedThreads;
      await this.start();
      if (!this.degraded && this.helpers.length > 0) {
        this.log(`d3d-soft: recovered ${this.helpers.length} helper worker(s) (attempt ${this.recoveries})`);
        return true;
      }
      return false;
    })().finally(() => { this.recoverPromise = null; });
    return this.recoverPromise;
  }

  packModules(list) {
    if (this.canCloneModule) return list.map((r) => ({ pipeIdx: r.pipeIdx, mod: r.mod }));
    return list.map((r) => ({ pipeIdx: r.pipeIdx, bytes: r.bytes }));
  }

  postInit(w, workerId) {
    const instList = [...this.installedByIdx.values()];
    if (this.canCloneModule) {
      try {
        w.postMessage({ type: 'init', workerId, memory: this.arena.memory, tileEngineMod: this.tileEngineMod, modules: this.packModules(instList) });
        return;
      } catch {
        this.canCloneModule = false;
      }
    }
    w.postMessage({ type: 'init', workerId, memory: this.arena.memory, tileEngineBytes: this.tileEngineBytes, modules: this.packModules(instList) });
  }

  /** Spawn the maxThreads-1 helper tile workers and await their ready signal before any draw runs. */
  async start() {
    if (this.started) return;
    this.started = true;
    const nHelpers = this.maxThreads - 1;
    this.arena.views();
    Atomics.store(this.arena.i32, CTL.NUM_WORKERS, this.activeThreads);
    if (nHelpers <= 0) return;

    const workerUrl = new URL('./tile-worker.js', import.meta.url);
    const readyPromises = [];

    if (IS_NODE) {
      const { Worker } = await import('node:worker_threads');
      try {
        for (let i = 1; i <= nHelpers; i++) {
          const w = new Worker(workerUrl);
          this.helpers.push(w);
          readyPromises.push(new Promise((resolve, reject) => {
            let settled = false;
            const onMsg = (m) => {
              if (m?.type === 'ready' && !settled) { settled = true; w.off('message', onMsg); resolve(); }
            };
            w.on('message', onMsg);
            w.on('error', (err) => {
              if (!settled) { settled = true; reject(err); }
              else this.onHelperFailed(err?.message || 'worker error');
            });
            w.on('exit', (code) => {
              if (!settled) { settled = true; reject(new Error(`helper exited during init (${code})`)); }
              else if (!this.destroyed) this.onHelperFailed(`worker exited (${code})`);
            });
          }));
          this.postInit(w, i);
        }
        await Promise.all(readyPromises);
      } catch (err) {
        this.onHelperFailed(err?.message || 'startup error');
      }
    } else if (typeof Worker !== 'undefined') {
      try {
        for (let i = 1; i <= nHelpers; i++) {
          const w = new Worker(workerUrl, { type: 'module' });
          this.helpers.push(w);
          readyPromises.push(new Promise((resolve, reject) => {
            let settled = false;
            const onMsg = (e) => {
              if (e.data?.type === 'ready' && !settled) { settled = true; w.removeEventListener('message', onMsg); resolve(); }
            };
            w.addEventListener('message', onMsg);
            w.addEventListener('error', (e) => {
              const msg = e?.message || 'worker error';
              if (!settled) { settled = true; reject(new Error(msg)); }
              else this.onHelperFailed(msg);
            });
            w.addEventListener('messageerror', () => {
              if (!settled) { settled = true; reject(new Error('worker messageerror')); }
              else this.onHelperFailed('worker messageerror');
            });
          }));
          this.postInit(w, i);
        }
        await Promise.all(readyPromises);
      } catch (err) {
        this.log(`d3d-soft: helper workers unavailable (${err.message}), running single-threaded`);
        this.onHelperFailed(err?.message || 'startup unavailable');
      }
    } else {
      this.threads = 1;
      Atomics.store(this.arena.i32, CTL.NUM_WORKERS, 1);
    }
    this.pending.length = 0;
  }

  /**
   * Register a newly compiled pixel pipeline WASM module into the local table (and queue it
   * for helper workers before the next pass dispatch). Accepts an optional precompiled
   * `WebAssembly.Module` from off-path `WebAssembly.compile()` to avoid synchronous compilation stalls.
   */
  registerPipeline(bytes, precompiledMod = null) {
    let pipeIdx;
    if (this.freePipeIdxs.length) {
      pipeIdx = this.freePipeIdxs.pop();
    } else {
      if (this.nextPipeIdx >= PIPE_TABLE_SIZE) throw new Error('SoftRenderer pipeline table exhausted (4096)');
      pipeIdx = this.nextPipeIdx++;
    }
    const mod = precompiledMod instanceof WebAssembly.Module ? precompiledMod : new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod, { env: { mem: this.arena.memory } });
    this.table.set(pipeIdx, inst.exports.rast_tri);
    const rec = { pipeIdx, mod, bytes };
    this.installedByIdx.set(pipeIdx, rec);
    if (this.helpers.length) this.pending.push(rec);
    return pipeIdx;
  }

  /** Recycle a pipeline slot after its owning pixel shader is destroyed (must not be in-flight). */
  releasePipeline(pipeIdx) {
    if (!pipeIdx || !this.installedByIdx.has(pipeIdx)) return;
    if (this.passInFlight) this.waitPass();
    this.installedByIdx.delete(pipeIdx);
    this.table.set(pipeIdx, null);
    this.freePipeIdxs.push(pipeIdx);
  }

  /**
   * Wait until `ctl[counterIdx] >= target` using bounded `Atomics.wait` slices and stall counting
   * (NOT wall-clock deadline!), so system sleep/tab suspend mid-pass never falsely kills helpers.
   * Any change in `counterIdx` or `progressIdx` (e.g. `NEXT_TILE` / `DXT.NEXT_ROW`) resets the stall counter.
   */
  waitForCounter(counterIdx, target, progressIdx, label) {
    const A = this.arena; A.views();
    const ctl = A.i32;
    const stepMs = Math.min(50, Math.max(10, Math.floor(this.waitTimeoutMs / 4)));
    const maxStalls = Math.max(4, Math.ceil(this.waitTimeoutMs / stepMs));
    let stalls = 0;
    let lastProgress = progressIdx >= 0 ? Atomics.load(ctl, progressIdx) : -1;
    for (let v; (v = Atomics.load(ctl, counterIdx)) < target;) {
      if (this.degraded || !this.helpers.length) return false;
      const r = Atomics.wait(ctl, counterIdx, v, stepMs);
      if (this.degraded || !this.helpers.length) return false;
      const nv = Atomics.load(ctl, counterIdx);
      const np = progressIdx >= 0 ? Atomics.load(ctl, progressIdx) : -1;
      if (nv !== v || np !== lastProgress) {
        stalls = 0;
        lastProgress = np;
      } else if (r === 'timed-out') {
        if (++stalls >= maxStalls) {
          this.onHelperFailed(`${label} timeout (${stalls} stalls)`);
          return false;
        }
      }
    }
    return true;
  }

  /**
   * Dynamically change the active thread count (1..maxThreads) without destroying/recreating workers.
   * Shrinking parks surplus helpers on CTL.PARK_SEQ (0% CPU); growing wakes and synchronizes them (~20 us).
   */
  setActiveThreads(n) {
    const clamped = Math.max(1, Math.min(this.helpers.length + 1, n | 0));
    if (clamped === this.activeThreads) return this.activeThreads;
    if (this.passInFlight) this.waitPass();
    const prev = this.activeThreads;
    this.activeThreads = clamped;
    this.threads = clamped;
    const A = this.arena; A.views();
    const ctl = A.i32;
    Atomics.store(ctl, CTL.NUM_WORKERS, clamped);
    if (clamped > prev && this.helpers.length > 0) {
      Atomics.store(ctl, CTL.SYNC_DONE, 0);
      Atomics.store(ctl, CTL.PHASE, 5);
      Atomics.add(ctl, CTL.JOB_SEQ, 1);
      Atomics.add(ctl, CTL.PARK_SEQ, 1);
      Atomics.notify(ctl, CTL.JOB_SEQ);
      Atomics.notify(ctl, CTL.PARK_SEQ);
      this.waitForCounter(CTL.SYNC_DONE, this.helpers.length, -1, 'setActiveThreads');
    }
    return this.activeThreads;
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
    Atomics.add(ctl, CTL.PARK_SEQ, 1);
    let payload = this.packModules(raw);
    for (let i = 0; i < this.helpers.length; i++) {
      try {
        this.helpers[i].postMessage({ type: 'modules', list: payload, seq });
      } catch (err) {
        if (this.canCloneModule) {
          this.canCloneModule = false;
          payload = this.packModules(raw);
          try {
            this.helpers[i].postMessage({ type: 'modules', list: payload, seq });
            continue;
          } catch (err2) {
            this.onHelperFailed(err2?.message || 'postMessage failed');
            return;
          }
        }
        this.onHelperFailed(err?.message || 'postMessage failed');
        return;
      }
    }
    Atomics.notify(ctl, CTL.JOB_SEQ);
    Atomics.notify(ctl, CTL.PARK_SEQ);
    this.waitForCounter(CTL.SYNC_DONE, this.helpers.length, -1, 'syncModules');
  }

  /**
   * Wake helper tile workers asynchronously and return IMMEDIATELY so Thread 0 can overlap
   * Pass N+1 frontend (VS + binning into the other Frame Arena slot) with Pass N rasterization!
   */
  dispatchPassAsync() {
    if (this.passInFlight) this.waitPass();
    if (this.pending.length && this.helpers.length) this.syncModules();
    const A = this.arena; A.views();
    const ctl = A.i32;
    const activeHelpers = Math.min(this.helpers.length, Math.max(0, this.activeThreads - 1));
    if (activeHelpers <= 0) {
      ctl[CTL.NEXT_TILE] = 0;
      this.runTiles(0);
      return;
    }
    this._passExpectedHelpers = activeHelpers;
    Atomics.store(ctl, CTL.NUM_WORKERS, activeHelpers + 1);
    Atomics.store(ctl, CTL.NEXT_TILE, 0);
    Atomics.store(ctl, CTL.DONE_WORKERS, 0);
    Atomics.store(ctl, CTL.PHASE, 1);
    Atomics.add(ctl, CTL.JOB_SEQ, 1);
    Atomics.notify(ctl, CTL.JOB_SEQ);
    this.passInFlight = true;
  }

  /**
   * Finish any in-flight async render pass: Thread 0 steals any remaining tiles immediately as
   * worker 0, then sleeps on Atomics.wait (ZERO busy-wait, progress-tracked stall detection).
   */
  waitPass() {
    if (!this.passInFlight) return;
    const A = this.arena; A.views();
    this.runTiles(0);
    const expected = this._passExpectedHelpers ?? this.helpers.length;
    if (expected > 0 && !this.waitForCounter(CTL.DONE_WORKERS, expected, CTL.NEXT_TILE, 'waitPass')) {
      this.runTiles(0);
    }
    this.passInFlight = false;
  }

  /**
   * Execute the current render pass synchronously across all participating threads (main + helpers).
   * Pass header (PASS.*) must already be written into SoftArena before calling.
   */
  dispatchPass() {
    const activeHelpers = Math.min(this.helpers.length, Math.max(0, this.activeThreads - 1));
    if (activeHelpers <= 0) {
      const A = this.arena; A.views();
      A.i32[CTL.NEXT_TILE] = 0;
      this.runTiles(0);
      return;
    }
    this.dispatchPassAsync();
    this.waitPass();
  }

  /**
   * Decode a DXT1/2/3/4/5 surface in WASM directly into `dstPtr` inside `SoftArena`.
   * Dispatches across active helper tile workers (PHASE=4) for large textures (>= 128x128) when no
   * render pass is in flight, or runs single-threaded WASM on Thread 0 for small mips / concurrent passes.
   * Returns true if decoded in WASM, false if scratch allocation could not be satisfied (caller falls back to JS).
   */
  decodeDxt(fmtCode, srcU8, srcOff, srcLen, dstPtr, w, h, dstPitchWords) {
    if (srcLen <= 0 || srcOff + srcLen > srcU8.byteLength) return false;
    const A = this.arena;
    if (this.dxtScratchLen < srcLen || !this.dxtScratchPtr) {
      if (this.dxtScratchPtr) { A.free(this.dxtScratchPtr, this.dxtScratchLen); this.dxtScratchPtr = 0; this.dxtScratchLen = 0; }
      const sz = Math.max(4096, (srcLen + 4095) & ~4095);
      const ptr = A.malloc(sz);
      if (!ptr) return false;
      this.dxtScratchPtr = ptr;
      this.dxtScratchLen = sz;
    }
    A.views();
    A.u8.set(srcU8.subarray(srcOff, srcOff + srcLen), this.dxtScratchPtr);
    const bw = Math.max(1, (w + 3) >> 2), bh = Math.max(1, (h + 3) >> 2);
    const activeHelpers = Math.min(this.helpers.length, Math.max(0, this.activeThreads - 1));
    if (!this.passInFlight && activeHelpers > 0 && bh >= 16 && w * h >= 16384) {
      const ctl = A.i32;
      ctl[DXT.FMT] = fmtCode;
      ctl[DXT.SRC_PTR] = this.dxtScratchPtr;
      ctl[DXT.DST_PTR] = dstPtr;
      ctl[DXT.W] = w;
      ctl[DXT.H] = h;
      ctl[DXT.BW] = bw;
      ctl[DXT.BH] = bh;
      ctl[DXT.DST_PITCH_WORDS] = dstPitchWords;
      Atomics.store(ctl, CTL.NUM_WORKERS, activeHelpers + 1);
      Atomics.store(ctl, DXT.NEXT_ROW, 0);
      Atomics.store(ctl, CTL.DONE_WORKERS, 0);
      Atomics.store(ctl, CTL.PHASE, 4);
      Atomics.add(ctl, CTL.JOB_SEQ, 1);
      Atomics.notify(ctl, CTL.JOB_SEQ);
      this.runDxt(0);
      if (!this.waitForCounter(CTL.DONE_WORKERS, activeHelpers, DXT.NEXT_ROW, 'decodeDxt')) {
        this.runDxt(0);
      }
      return true;
    }
    this.runDxtSingle(fmtCode, this.dxtScratchPtr, dstPtr, w, h, dstPitchWords);
    return true;
  }

  /** Shut down helper tile workers cleanly. */
  destroy() {
    if (this.recoverTimer) { clearTimeout(this.recoverTimer); this.recoverTimer = null; }
    if (this.passInFlight) this.waitPass();
    this.destroyed = true;
    if (this.dxtScratchPtr) {
      this.arena.free(this.dxtScratchPtr, this.dxtScratchLen);
      this.dxtScratchPtr = 0; this.dxtScratchLen = 0;
    }
    if (!this.helpers.length) return;
    const A = this.arena; A.views();
    Atomics.store(A.i32, CTL.PHASE, 2);
    Atomics.add(A.i32, CTL.JOB_SEQ, 1);
    Atomics.add(A.i32, CTL.PARK_SEQ, 1);
    Atomics.notify(A.i32, CTL.JOB_SEQ);
    Atomics.notify(A.i32, CTL.PARK_SEQ);
    for (const w of this.helpers) {
      try { w.postMessage({ type: 'shutdown' }); w.terminate?.(); } catch { /* ignore */ }
    }
    this.helpers.length = 0;
  }
}
