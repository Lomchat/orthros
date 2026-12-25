// Guest bytes into the render worker's command ring by one WebAssembly memory.copy (d3d-recorder.js bufDataRaw): the ring is a
// WebAssembly memory of its own (render-host.js), and a module that imports both copies from one to the other. Between shared
// memories a typed array copies one element at a time: 1 KB in 356 ns against 26, 16 KB in 3 814 against 245 (Node 24).
import { ModuleBuilder, Code, T } from '../cpu/jit/wasm.js';

const PAGE = 65536, made = new WeakMap(); // (ring memory -> guest memory -> its function: made again at need, no state of the machine)
/** copy(dst, src, n) from guest memory `mem` (a GuestMemory) to `ring` (its `pages` pages, no more), or null: an engine without several memories in a module (Chrome before 120) */
export function ringCopier(mem, ring, pages) {
  let of = made.get(ring); if (of === undefined) made.set(ring, of = new WeakMap());
  let f = of.get(mem); if (f !== undefined) return f;
  try {
    const m = new ModuleBuilder(), own = mem.size / PAGE;
    m.importMemory('env', 'from', own, own, mem.buffer instanceof SharedArrayBuffer); m.importMemory('env', 'to', pages, pages, true);
    m.exportFunc('copy', m.func([T.i32, T.i32, T.i32], [], [], new Code().get(0).get(1).get(2).memcopy(1, 0)));
    f = new WebAssembly.Instance(new WebAssembly.Module(m.build()), { env: { from: mem.memory, to: ring } }).exports.copy;
  } catch { f = null; }
  of.set(mem, f); return f;
}
