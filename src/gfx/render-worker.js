// Render worker (docs/render-worker.md, D063): replays the Direct3D work the emulator records (cmd-ring.js) into
// device mirrors read by the unchanged WebGL backend, on its own OffscreenCanvas and WebGL2 context, and posts each
// presented frame to the page. Guest memory is shared with the emulator worker: resource contents are read from it
// (the emulator's fences keep them stable until read), readback pixels written into it while the emulator waits.
import { createWebGLBackend } from './d3d8-webgl.js';
import { createWebGPUBackend } from './d3d-webgpu.js';
import { createSoftBackend } from './soft/index.js';
import { gpuClass, gpuInfo } from '../web/gpu-class.js';
import { programsPost } from './program-id.js';
import { Replayer } from './d3d-mirror.js';
import { CTL } from './cmd-ring.js';
import { replayLoop, publishTail } from './render-loop.js';
import { GuestMemory } from '../cpu/memory.js';
import { refreshApiOpt } from '../core/api-opt.js';

let ctl = null, port = null, replayer = null, backend = null, canvas = null;
const lastSf = { frames: 0 };
const replay = { ms: 0, frames: 0, commands: 0, waitMs: 0, reused: 0 };
const share = { lastMs: 0, lastWaitMs: 0, lastFrames: 0, lastAt: 0, presents: 0, emuWaitHits: 0, qSum: 0, tickCount: 0, tickWaitHits: 0, tickQSum: 0 };
// (the draw probe's request for the game's own values at each draw goes to the emulator, which records them: render-host.js)
const log = (msg) => { if (msg?.event === 'draw-probe-stamp') self.postMessage({ type: 'stamp', on: !!msg.on }); else port?.postMessage({ type: 'log', kind: 'gfx', msg }); };

self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'init') { Promise.resolve(init(m)).catch((err) => { self.postMessage({ type: 'failed', reason: String(err?.stack ?? err) }); if (ctl) Atomics.store(ctl, CTL.READY, -1); }); }
  else if (m.type === 'memory') { replayer.mems[m.index] = new GuestMemory({ memory: m.memory }); Atomics.store(ctl, CTL.MEMORIES, m.index); Atomics.notify(ctl, CTL.MEMORIES); } // (a child process's: docs/processes.md)
  else if (m.type === 'dbg') { const [k, v] = String(m.kv ?? '').split('='); if (/^ORTHROS_[A-Z0-9_]+$/.test(k)) globalThis[k] = v === undefined || v === '' ? undefined : Number.isNaN(Number(v)) ? v : Number(v); refreshApiOpt(); }
  else if (m.type === 'capture') { const d = backend?.device; if (d) { if (m.at !== undefined) d.captureAt = d.frame + 1; if (m.draws !== undefined) d.captureDraws = !!m.draws; if (m.count !== undefined) d.countFrames = m.count; } }
  else if (m.type === 'loseContext') { const ext = backend?.gl?.getExtension?.('WEBGL_lose_context'); if (ext) { ext.loseContext(); setTimeout(() => ext.restoreContext(), m.ms ?? 500); } else log(backend?.isSoft ? 'd3d-soft: WEBGL_lose_context ignored (software backend)' : 'd3d-webgl: WEBGL_lose_context unavailable'); }
};

async function init(m) {
  const o = m.opts ?? {};
  for (const [k, v] of Object.entries(o.globals ?? {})) globalThis[k] = v;
  ctl = new Int32Array(m.ctl); port = m.port;
  const mem = new GuestMemory({ memory: m.memory });
  const w0 = o.width || 1024, h0 = o.height || 768;
  canvas = new OffscreenCanvas(w0, h0);
  const dump = (name, w, h, rgba) => { try { const c = new OffscreenCanvas(w, h); c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer instanceof ArrayBuffer ? rgba.buffer : rgba.slice().buffer, rgba.buffer instanceof ArrayBuffer ? rgba.byteOffset : 0, w * h * 4), w, h), 0, 0); c.convertToBlob({ type: 'image/png' }).then((b) => b.arrayBuffer()).then((ab) => port.postMessage({ type: 'dump', name, data: ab }, [ab])); } catch (err) { log(`dump ${name} failed: ${err.message}`); } };
  const softFlag = globalThis.ORTHROS_SOFT_RENDER;
  const forceSoft = softFlag === 1 || softFlag === true || softFlag === '1' || softFlag === 'force' || softFlag === 'on';
  const disableSoft = softFlag === 0 || softFlag === false || softFlag === '0' || softFlag === 'off';
  if (forceSoft) {
    try {
      backend = await createSoftBackend(canvas, log, dump, { autoThreads: true });
    } catch (err) {
      log(`render worker: software backend failed (${err?.message ?? err}), falling back to WebGL2`);
      backend = null;
    }
    if (!backend) {
      log('render worker: software backend unavailable, falling back to WebGL2');
      canvas = new OffscreenCanvas(w0, h0);
      backend = createWebGLBackend(canvas, log, dump);
    }
  } else {
    if (globalThis.ORTHROS_WEBGPU === 1 || globalThis.ORTHROS_WEBGPU === 'force') {
      backend = await createWebGPUBackend(canvas, log);
    }
    if (!backend) backend = createWebGLBackend(canvas, log, dump);
    if (!disableSoft) {
      const glRenderer = backend?.gl ? gpuInfo(backend.gl).renderer : null;
      if (!backend || (backend.gl && gpuClass(glRenderer) === 'software')) {
        const reason = !backend ? 'WebGL2 unavailable' : `software GPU (${glRenderer})`;
        log(`render worker: ${reason}, selecting software backend`);
        const softCanvas = new OffscreenCanvas(w0, h0);
        let soft = null;
        try {
          soft = await createSoftBackend(softCanvas, log, dump, { autoThreads: true });
        } catch (err) {
          log(`render worker: software backend failed (${err?.message ?? err})`);
        }
        if (soft) {
          if (backend?.gl) backend.gl.getExtension?.('WEBGL_lose_context')?.loseContext();
          canvas = softCanvas;
          backend = soft;
        } else if (backend?.gl) {
          log('render worker: software backend unavailable, keeping WebGL2');
        }
      }
    }
  }
  if (!backend) { Atomics.store(ctl, CTL.READY, -1); self.postMessage({ type: 'failed', reason: 'WebGL2 and software backend unavailable in the render worker' }); return; }
  programSync(o.programs);
  replayer = new Replayer(new Int32Array(m.ring), {
    mem, ack: new Int32Array(m.ack), createBackend: (mirror) => backend.createDevice(mirror),
    // (?glworker=compare-worker: the back buffer of every `compareEvery`-th frame sent for comparison, no frame shown)
    beforePresent: o.compareEvery ? (mirror, frame) => { if (frame % o.compareEvery === 0 && mirror.gfx) { const snap = mirror.gfx.readBackBuffer(); self.postMessage({ type: 'compare', frame, snap }, [snap.px.buffer]); } } : null,
    onPresent: (mirror, frame) => {
      backend.finish?.();
      let bitmap = null;
      try { bitmap = canvas.transferToImageBitmap(); } catch { /* context lost: no frame until restored */ }
      // (ORTHROS_RW_NO_PRESENT=1, a debug global: frames rendered but not handed to the page — what the page's hand-off costs it)
      // (`dframe`: the device frame it shows — WebGLDevice.frame counts it at its present —, which a display report's
      // screen strip names: src/web/screen-report.js, frame-report.js)
      if (bitmap) { if (o.noPresent || globalThis.ORTHROS_RW_NO_PRESENT) bitmap.close(); else port.postMessage({ type: 'frame', layer: 'gl', bitmap, dframe: mirror.gfx ? mirror.gfx.frame - 1 : null }, [bitmap]); }
      replay.frames++;
      const qDepth = Math.max(0, Atomics.load(ctl, CTL.FRAMES) - frame);
      share.presents++;
      share.qSum += qDepth;
      if (Atomics.load(ctl, CTL.EMU_WAIT) || qDepth >= 2) share.emuWaitHits++;
      Atomics.store(ctl, CTL.SHOWN, frame); Atomics.notify(ctl, CTL.SHOWN);
    },
    // (static-frames.js: a frame equal to the ones before it, not rendered — the page keeps showing the same image)
    onReuse: (mirror, frame) => { replay.reused++; Atomics.store(ctl, CTL.SHOWN, frame); Atomics.notify(ctl, CTL.SHOWN); },
    onReadback: (ticket) => { publishTail(ctl, replayer); Atomics.store(ctl, CTL.READBACK, ticket); Atomics.notify(ctl, CTL.READBACK); },
    onCanvas: (w, h) => { if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; } },
  });
  if (!backend.isSoft) canvas.addEventListener?.('webglcontextrestored', () => { replayer.staticFrames?.reset(); Atomics.add(ctl, CTL.EPOCH, 1); });
  Atomics.store(ctl, CTL.READY, 1);
  const renderer = backend.renderer ?? (backend.gl ? String(backend.gl.getParameter(backend.gl.RENDERER)) : 'Orthros');
  self.postMessage({ type: 'ready', renderer });
  share.lastAt = performance.now();
  setInterval(postStats, 500);
  replayLoop(ctl, replayer, backend, replay, () => false, log).catch((e) => { log(`render worker: replay loop stopped: ${e?.stack ?? e}`); });
}

function postStats() {
  const now = performance.now();
  if (ctl && backend?.isSoft) {
    const qNow = Math.max(0, Atomics.load(ctl, CTL.FRAMES) - Atomics.load(ctl, CTL.SHOWN));
    share.tickCount++;
    share.tickQSum += qNow;
    if (Atomics.load(ctl, CTL.EMU_WAIT) || qNow >= 2) share.tickWaitHits++;
    const dtMs = now - share.lastAt;
    if (dtMs >= 950) {
      const dFrames = replay.frames - share.lastFrames;
      const dRenderMs = replay.ms - share.lastMs;
      const dWaitMs = replay.waitMs - share.lastWaitMs;
      const samples = share.presents > 0 ? share.presents : share.tickCount;
      const emuWaitFrac = samples > 0 ? (share.presents > 0 ? share.emuWaitHits : share.tickWaitHits) / samples : 0;
      const avgQueueDepth = samples > 0 ? (share.presents > 0 ? share.qSum : share.tickQSum) / samples : 0;
      backend.tuneThreads?.({ dtMs, dFrames, dRenderMs, dWaitMs, emuWaitFrac, avgQueueDepth, nowMs: now });
      share.lastAt = now; share.lastFrames = replay.frames; share.lastMs = replay.ms; share.lastWaitMs = replay.waitMs;
      share.presents = 0; share.emuWaitHits = 0; share.qSum = 0;
      share.tickCount = 0; share.tickWaitHits = 0; share.tickQSum = 0;
    }
  }
  const pc = backend.programCache, devices = [];
  for (const [id, m] of replayer.devices) if (m.gfx) devices.push([id, { ...m.gfx.stats }]);
  const pcs = { queueLength: pc.queue.length, started: pc.started, hits: pc.hits, pending: pc.pending, resolved: pc.resolved ?? 0, caughtUp: pc.caughtUp ?? 0, resolveMs: pc.resolveMs ?? 0, resolveMaxMs: pc.resolveMaxMs ?? 0, polls: pc.polls ?? 0, pollMs: pc.pollMs ?? 0, startMs: pc.startMs ?? 0, resolvedHits: pc.resolvedHits ?? 0, parallel: pc.parallel, predicted: pc.predicted ?? 0, predictStarted: pc.predictStarted ?? 0, predictHits: pc.predictHits ?? 0 };
  const sf = replayer.staticFrames?.stats;
  const softThreads = backend?.isSoft ? backend.pool.activeThreads : null;
  self.postMessage({ type: 'stats', devices, programCache: pcs, replay: { ...replay, commands: replayer.commands, softThreads, staticFrames: sf ? { ...sf } : null } });
  // (static frames: logged every 10 s while frames are presented)
  if (sf && sf.frames !== lastSf.frames && (lastSf.at = (lastSf.at ?? 0) + 1) % 20 === 0) {
    const d = (k) => sf[k] - (lastSf[k] ?? 0);
    log(`render worker: static frames over 10 s: ${d('frames')} presented, ${d('plain')} plain, ${d('equal')} equal to the previous one, ${d('reused')} shown again without rendering, ${d('released')} held then released, ${d('notPlain')} not plain, ${d('dependent')} reading their targets' contents${sf.equalDependent !== undefined ? ` (${d('equalDependent')} of them equal to the previous one)` : ''} (mode ${replayer.staticFrames.m}); render ${(replay.ms - (lastSf.ms ?? 0)).toFixed(0)} ms${sf.why ? `; why not: ${JSON.stringify(sf.why)}` : ''}`);
    if (sf.why) replayer.staticFrames.stats.why = null;
    Object.assign(lastSf, sf, { ms: replay.ms });
  }
}

/** GL programs of earlier sessions compiled ahead, this session's new ones sent back (as the in-thread path does) */
function programSync(url) {
  if (!url) return;
  const pc = backend.programCache;
  fetch(url).then((r) => (r.ok ? r.json() : [])).then((list) => { if (Array.isArray(list) && list.length) { pc.queue.push(...list); log(`programs: ${list.length} learned from earlier sessions, compiled ahead in the render worker${pc.parallel ? ' (parallel compilation)' : ''}`); } }).catch(() => {});
  setInterval(() => {
    if (!pc.learned.length && !pc.used.length) return;
    fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: programsPost(pc.learned.splice(0), pc.used.splice(0)) }).catch(() => {});
  }, 5000);
}
