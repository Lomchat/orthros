// The page side of tools/bench/frame-corpus.mjs: a worker that replays a corpus file (corpus-capture.mjs) through the
// render worker's own replayer and one backend, times each frame until its pixels exist, and hands frames back to compare.
// Message in: { url, backend: 'webgl' | 'soft', globals, passes, shots: [frame...], post: <url the pictures go to> }.
import { Replayer } from '/src/gfx/d3d-mirror.js';
import { OP } from '/src/gfx/cmd-ring.js';
import { GuestMemory } from '/src/cpu/memory.js';
import { refreshApiOpt } from '/src/core/api-opt.js';

const MEMW = 255;
const log = (m) => { if (typeof m === 'string') postMessage({ log: m }); };

function parse(buf) {
  const u8 = new Uint8Array(buf), dv = new DataView(buf);
  if (String.fromCharCode(...u8.subarray(0, 4)) !== 'ORCP') throw new Error('not a corpus file');
  const n = dv.getUint32(8, true), head = JSON.parse(new TextDecoder().decode(u8.subarray(12, 12 + n)));
  const at = 12 + n, bits = Math.ceil(Math.log2(head.words + 1)), ring = new Int32Array(2 ** bits);
  ring.set(new Int32Array(buf, at, head.words));
  return { head, ring, blob: u8.subarray(at + head.words * 4) };
}

self.onmessage = async (e) => {
  try { await run(e.data); } catch (err) { postMessage({ error: String(err?.stack ?? err) }); }
};

async function run(o) {
  for (const [k, v] of Object.entries(o.globals ?? {})) globalThis[k] = v;
  refreshApiOpt();
  const { head, ring, blob } = parse(await (await fetch(o.url)).arrayBuffer());
  const mem = new GuestMemory({ shared: true });
  const canvas = new OffscreenCanvas(head.display[0], head.display[1]);
  const make = o.backend === 'soft' ? (await import('/src/gfx/soft/index.js')).createSoftBackend : (await import('/src/gfx/d3d8-webgl.js')).createWebGLBackend;
  const backend = await make(canvas, log, null, o.softOptions);
  if (!backend) throw new Error(`no ${o.backend} backend here`);
  const gl = backend.gl, px1 = new Uint8Array(4);
  // (the frame's pixels exist: WebGL answers a read of one of them only then)
  const settle = async () => { if (backend.finish) await backend.finish(); else { gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px1); const d = backend.device; if (d?.gs) d.gs.fbo = undefined; } };
  const shots = new Set(o.shots ?? []), out = [];
  for (let pass = 0; pass < o.passes; pass++) {
    const frames = []; let presented = false, dev = null;
    const replayer = new Replayer(ring, {
      mem, ack: null, createBackend: (m) => (dev = backend.createDevice(m)),
      onCanvas: (w, h) => { if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; } },
      onPresent: () => { presented = true; },
    });
    const r = replayer.reader, last = pass === o.passes - 1;
    while (r.consumed < head.preamble) { r.next(); replayer.apply(r); }
    let t0 = performance.now(), copyMs = 0, draws = 0;
    while (r.consumed < head.words) {
      r.next();
      if (r.op === MEMW) { const c0 = performance.now(), I = r.I, p = r.p, at = I[p + 2] >>> 0; mem.u8.set(blob.subarray(at, at + (I[p + 1] >>> 0)), I[p] >>> 0); copyMs += performance.now() - c0; continue; }
      if (r.op >= OP.DRAW && r.op <= OP.DRAW_INDEXED_UP) draws++;
      replayer.apply(r);
      if (!presented) continue;
      presented = false;
      const issued = performance.now();
      await settle();
      const t1 = performance.now();
      const at = frames.push({ ms: t1 - t0 - copyMs, cpuMs: issued - t0 - copyMs, draws }) - 1;
      if (last && shots.has(at)) { const s = dev.readBackBuffer(); await fetch(`${o.post}&frame=${at}&w=${s.w}&h=${s.h}`, { method: 'POST', body: new Uint8Array(s.px) }); }
      if (o.show) { const bm = canvas.transferToImageBitmap(); bm.close(); }
      t0 = performance.now(); copyMs = 0; draws = 0;
    }
    out.push(frames);
    postMessage({ pass, frames });
    for (const [, m] of replayer.devices) m.gfx?.destroy?.();
  }
  postMessage({ done: true, head, renderer: gl ? String(gl.getParameter(gl.RENDERER)) : 'soft', scale: backend.device?.rscale ?? 1, stats: { ...backend.device?.stats, uploadsBy: undefined, gpu: undefined, rscale: undefined } });
}
