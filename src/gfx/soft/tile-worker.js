// Tile helper worker for the WASM SIMD software rasterizer (src/gfx/soft/).
// Works identically in Browser Web Workers (nested inside render-worker.js) and Node worker_threads.
// Sleeps exclusively in Atomics.wait (ZERO busy-waiting, ZERO CPU stolen from the emulator thread!).
import { CTL } from './arena.js';
import { PIPE_TABLE_SIZE } from './tile-engine.js';

const IS_NODE = typeof process !== 'undefined' && !!process.versions?.node;

let ctl = null, memory = null, table = null, runTiles = null, runDxt = null, workerId = 0;
let lastSeq = 0, handledSyncSeq = 0;
let port = null;
let stopped = false, waitScheduled = false;

function handleMsg(m) {
  if (!m) return;
  if (m.type === 'init') {
    workerId = m.workerId;
    memory = m.memory;
    ctl = new Int32Array(memory.buffer, 0, 128);
    table = new WebAssembly.Table({ element: 'anyfunc', initial: PIPE_TABLE_SIZE, maximum: PIPE_TABLE_SIZE });
    const teMod = m.tileEngineMod instanceof WebAssembly.Module ? m.tileEngineMod : new WebAssembly.Module(m.tileEngineBytes);
    const teInst = new WebAssembly.Instance(teMod, { env: { mem: memory, tbl: table } });
    runTiles = teInst.exports.run_tiles;
    runDxt = teInst.exports.run_dxt;
    if (m.modules?.length) installModules(m.modules);
    lastSeq = Atomics.load(ctl, CTL.JOB_SEQ);
    handledSyncSeq = lastSeq;
    post({ type: 'ready', workerId });
    scheduleWait();
  } else if (m.type === 'modules') {
    installModules(m.list);
    if (m.seq > handledSyncSeq) handledSyncSeq = m.seq;
    if (m.seq > lastSeq) lastSeq = m.seq;
    Atomics.add(ctl, CTL.SYNC_DONE, 1);
    Atomics.notify(ctl, CTL.SYNC_DONE);
    scheduleWait();
  } else if (m.type === 'shutdown') {
    stopped = true;
  }
}

function installModules(list) {
  for (let i = 0; i < list.length; i++) {
    const entry = list[i];
    const mod = entry.mod instanceof WebAssembly.Module ? entry.mod : new WebAssembly.Module(entry.bytes);
    const inst = new WebAssembly.Instance(mod, { env: { mem: memory } });
    table.set(entry.pipeIdx, inst.exports.rast_tri);
  }
}

function scheduleWait() {
  if (stopped || waitScheduled) return;
  waitScheduled = true;
  if (IS_NODE) setImmediate(waitLoop);
  else setTimeout(waitLoop, 0);
}

/**
 * Synchronous sleep/execute loop: stays off the event loop in steady state (~10 us wakeup via Atomics.notify),
 * and returns to the event loop ONLY when PHASE == 3 (unhandled module sync queued via postMessage) or PHASE == 2 (shutdown).
 */
function waitLoop() {
  waitScheduled = false;
  while (!stopped) {
    if (ctl.buffer !== memory.buffer) ctl = new Int32Array(memory.buffer, 0, 128);
    let seq = Atomics.load(ctl, CTL.JOB_SEQ);
    while (seq === lastSeq && !stopped) {
      Atomics.wait(ctl, CTL.JOB_SEQ, seq);
      if (ctl.buffer !== memory.buffer) ctl = new Int32Array(memory.buffer, 0, 128);
      seq = Atomics.load(ctl, CTL.JOB_SEQ);
    }
    if (stopped) return;
    lastSeq = seq;
    const phase = Atomics.load(ctl, CTL.PHASE);
    if (phase === 2) { stopped = true; return; }
    if (phase === 3) {
      // Only yield to event loop if the matching 'modules' message has not been processed yet!
      if (seq > handledSyncSeq) return;
      continue;
    }
    if (phase === 5) {
      // Dynamic thread-count barrier: every helper acks so main thread knows all active helpers are ready on JOB_SEQ.
      Atomics.add(ctl, CTL.SYNC_DONE, 1);
      Atomics.notify(ctl, CTL.SYNC_DONE);
      if (workerId < Atomics.load(ctl, CTL.NUM_WORKERS)) continue;
    }
    const active = Atomics.load(ctl, CTL.NUM_WORKERS);
    if (workerId >= active) {
      // Parked by dynamic thread scaling: sleep on PARK_SEQ (0% CPU, zero wakeups per pass!)
      while (!stopped && workerId >= Atomics.load(ctl, CTL.NUM_WORKERS)) {
        const pseq = Atomics.load(ctl, CTL.PARK_SEQ);
        const ph = Atomics.load(ctl, CTL.PHASE);
        const curSeq = Atomics.load(ctl, CTL.JOB_SEQ);
        if (ph === 2) { stopped = true; return; }
        if (ph === 3 && curSeq > handledSyncSeq) return;
        if (ph === 5 && curSeq > lastSeq) {
          lastSeq = curSeq;
          Atomics.add(ctl, CTL.SYNC_DONE, 1);
          Atomics.notify(ctl, CTL.SYNC_DONE);
        }
        if (workerId < Atomics.load(ctl, CTL.NUM_WORKERS)) break;
        Atomics.wait(ctl, CTL.PARK_SEQ, pseq);
        if (ctl.buffer !== memory.buffer) ctl = new Int32Array(memory.buffer, 0, 128);
      }
      if (stopped) return;
      const ph = Atomics.load(ctl, CTL.PHASE);
      const curSeq = Atomics.load(ctl, CTL.JOB_SEQ);
      if (ph === 2) { stopped = true; return; }
      if (ph === 3 && curSeq > handledSyncSeq) return;
      if (ph === 5 && curSeq > lastSeq) {
        lastSeq = curSeq;
        Atomics.add(ctl, CTL.SYNC_DONE, 1);
        Atomics.notify(ctl, CTL.SYNC_DONE);
      } else {
        lastSeq = curSeq;
      }
      continue;
    }
    if (phase === 1) {
      runTiles(workerId);
      Atomics.add(ctl, CTL.DONE_WORKERS, 1);
      Atomics.notify(ctl, CTL.DONE_WORKERS);
    } else if (phase === 4) {
      runDxt(workerId);
      Atomics.add(ctl, CTL.DONE_WORKERS, 1);
      Atomics.notify(ctl, CTL.DONE_WORKERS);
    }
  }
}

function post(msg) {
  if (IS_NODE) port.postMessage(msg);
  else self.postMessage(msg);
}

if (IS_NODE) {
  import('node:worker_threads').then(({ parentPort }) => {
    port = parentPort;
    parentPort.on('message', handleMsg);
  });
} else {
  self.onmessage = (e) => handleMsg(e.data);
}
