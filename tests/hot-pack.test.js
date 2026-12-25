// The hot pack (src/cpu/jit/hot-pack.js, docs/hot-pack.md): a machine counts where its time goes, asks the background
// translator for a pack, which keeps it; the next machine is given it, installs its regions before anything is translated and
// gives the same results — but for a region whose code changed, a pack of another translator, or indexes given out before.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GuestMemory } from '../src/cpu/memory.js';
import { CpuState, THREAD_STATES_BASE, EXIT, F, ST } from '../src/cpu/state.js';
import { Interp } from '../src/cpu/interp.js';
import '../src/cpu/interp-x87.js';
import { Jit } from '../src/cpu/jit/jit.js';
import { handleMessage } from '../src/cpu/jit/bg-translate.js';

const CODE = 0x20000000, DATA = 0x10000000, CW = 0x10002000, MODULES = [{ name: 'Game.exe', base: 0x20000000, size: 0x10000 }];
const hex = (h) => Uint8Array.from(h.match(/../g).map((x) => parseInt(x, 16)));
// (x87 code with mode switches, a local call, a conditional branch: jit-prewarm.test.js)
const LOOP = hex('b914000000d906d84e04d99f00020000f7c1010000007404d92beb03d96b02d94608d8760cdd1ccfe8040000004975d5f4d97b08d96b04d94610db9c8f00010000d96b08c3');
const storeOf = () => { const kept = new Map(); return { kept, async load(name, key) { const p = kept.get(name); return p && p.meta.key === key ? { module: new WebAssembly.Module(p.wasm), meta: structuredClone(p.meta) } : null; }, async save(name, p) { kept.set(name, p); } }; };
const settle = () => new Promise((r) => setTimeout(r, 20));

async function machine(store, { key = 'k', code = LOOP, hot = true } = {}) {
  const mem = new GuestMemory({ shared: true }), cpu = new CpuState(mem, THREAD_STATES_BASE);
  cpu.reset(); mem.writeBytes(CODE, code);
  [1.1, 3.3, 1.0, 3.0, 2.7].forEach((v, i) => mem.writeF32(DATA + 4 * i, v));
  mem.write16(CW, 0x027f); mem.write16(CW + 2, 0x007f); mem.write16(CW + 4, 0x0c7f);
  const jit = new Jit(mem, new Interp(mem, cpu), { smc: true, hotPack: hot, warn: (m) => { throw new Error(m); } }); jit.cpu = cpu;
  const replies = [];
  jit.attachBackground({ postMessage: (m) => handleMessage(m, (r) => replies.push(r)) }, null, { name: 'game', store, key });
  await settle();
  for (const r of replies.splice(0)) if (r.type === 'pack') { jit.attachPack(r.module, r.meta); jit.packStep(MODULES); }
  const run = () => {
    cpu.eip = CODE; cpu.esp = DATA + 0x8000; cpu.esi = DATA; cpu.edi = DATA + 0x1000; cpu.ebx = CW; cpu.eflags = F.RESERVED1 | F.IF; mem.write16(cpu.base + ST.FPU_CW, 0x007f);
    let r; do { r = jit.run({ maxInsns: 7 }); if (jit.hotCounts) jit.hotSample(cpu.eip); } while (r === EXIT.TIMESLICE);
    assert.equal(r, EXIT.HALT);
    return Buffer.from(mem.bytes(DATA + 0x1000, 0x300)).toString('hex') + [cpu.eax, cpu.ecx, cpu.edx, cpu.esp].join();
  };
  return { mem, cpu, jit, replies, run };
}

test('the code the game spends its time in: counted, packed, and in place at the next start', async () => {
  const store = storeOf(), a = await machine(store), want = a.run();
  assert.equal(a.jit.pack, null, 'a first visit');
  for (let i = 0; i < 4; i++) a.run();
  a.jit.hotCounts.tick();
  assert.equal(a.jit.hotCounts.windows, 1); assert.ok(a.jit.hotCounts.list(a.jit.byFn).length > 0);
  const made = a.jit.makePack(MODULES);
  assert.ok(made?.entries.has(CODE)); await settle();
  assert.equal(a.replies[0]?.type, 'pack-made'); assert.equal(a.replies[0].error, undefined);
  assert.equal(a.jit.makePack(MODULES, made), null, 'what was just made holds it');

  const b = await machine(store);
  assert.ok(b.jit.pack.installed >= 1); assert.ok(b.jit.byEntry.get(CODE).fnIdx >= b.jit.packBase);
  assert.equal(b.run(), want);
  assert.ok(b.jit.stats.misses < a.jit.stats.misses, `${b.jit.stats.misses} translations here instead of ${a.jit.stats.misses}`);
  for (let i = 0; i < 4; i++) b.run();
  b.jit.hotCounts.tick();
  assert.equal(b.jit.makePack(MODULES), null, 'the pack holds the time: no other asked for');

  // other code at the entry (the conversion constant): its region is refused, the result is the new code's
  const patched = LOOP.slice(); patched[1] = 0x10;
  const ref = await machine(storeOf(), { code: patched }), c = await machine(store, { code: patched });
  assert.equal(c.run(), ref.run());
  assert.ok(!(c.jit.byEntry.get(CODE).fnIdx < c.jit.packBase + 4096), 'translated here');
  for (let i = 0; i < 4; i++) c.run();
  c.jit.hotCounts.tick(); assert.ok(c.jit.makePack(MODULES), 'and a pack that holds none of the time is made again');
  // another translator's; a machine that had given out indexes already
  assert.equal((await machine(store, { key: 'other' })).jit.pack, null);
  const d = await machine(store, { hot: false }); assert.equal(d.jit.pack, null); assert.equal(d.run(), want);
});
