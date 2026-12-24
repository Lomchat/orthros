// Adversarial review of the translated-code cache under code heat (bg-translate.js heatRecorder / sameHeat,
// code-cache.js lookup `accept`, translate.js patchVisitSlots): random programs mixing integer code, x87 arithmetic
// under control-word changes (FLDCW: x87-mode versions of regions, translated on the main thread from the blocks of a
// first version that may come from the cache), divisions that may fault and calls, run over several sessions sharing
// ONE cache. Each session is a new Jit with the background translator and visit flags: a heat drawn from a small pool
// (so that sessions repeat an earlier heat — reuse — or bring another one), sometimes grown mid-session between two
// batches of learned entries (random instruction addresses, random x87 modes: covered entries under heat cuts), flag
// bytes and table indexes shifted, half the programs with a small cache bound (entries superseded, evicted, the file
// compacted between and during sessions), half with the worker idle after each session (shapes refreshed under the
// grown heat). Every run ends as the interpreter does, and every region the background worker
// answered — reused or translated — has the extent, block numbering, x87 mode and visit flags a fresh translation
// under the session's heat of the moment gives.
import { unpackBatch } from '../src/cpu/jit/block-table.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GuestMemory } from '../src/cpu/memory.js';
import { CpuState, THREAD_STATES_BASE, EXIT, F, ST } from '../src/cpu/state.js';
import { Interp } from '../src/cpu/interp.js';
import '../src/cpu/interp-x87.js';
import { Jit } from '../src/cpu/jit/jit.js';
import { decode } from '../src/cpu/decoder.js';
import { RangeHeat } from '../src/cpu/jit/heat.js';
import { translateRegion, allocBlockCounters, discoverRegion, VisitSlots } from '../src/cpu/jit/translate.js';
import { MemStore } from '../src/cpu/jit/code-cache.js';
import { handleMessage, sensitive, touched } from '../src/cpu/jit/bg-translate.js';
import { depth, FULL } from './depth.js';

const CODE = 0x20000000, DATA = 0x10000000;
const ARITH = F.CF | F.PF | F.AF | F.ZF | F.SF | F.OF;
let seed = 90210;
const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };
const le = (v) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, v >>> 24];
const R3 = () => rnd(4);
const CWS = [0x027f, 0x007f, 0x0c7f, 0x037f];
const unit = () => {
  switch (rnd(9)) {
    case 0: return [0x01, 0xc0 | (R3() << 3) | R3()];
    case 1: return [0x83, 0xc0 | (rnd(8) << 3) | R3(), rnd(256)];
    case 2: return [0x89, 0x46 | (R3() << 3), 4 * rnd(16)];
    case 3: return [0xd1, 0xe0 | (rnd(2) ? 8 : 0) | R3()];
    case 4: return [0x31, 0xd2, 0xf7, 0xf3];
    case 5: return [0xd9, 0x6e, 0x70 + 2 * rnd(4)];
    case 6: {
      const op = [[0xd8, 0x46], [0xd8, 0x4e], [0xd8, 0x66]][rnd(3)];
      return [0xd9, 0x46, 4 * rnd(16), ...op, 4 * rnd(16), 0xd9, 0x5e, 4 * rnd(16)];
    }
    case 7: return [0xdb, 0x46, 4 * rnd(16), 0xdb, 0x5e, 4 * rnd(16)];
    default: return [0x31, 0xdb];
  }
};
function gen() {
  const nb = 4 + rnd(10), nf = 1 + rnd(3);
  const kinds = [];
  for (let i = 0; i < nb; i++) kinds.push('b');
  for (let i = 0; i < nf; i++) kinds.splice(rnd(kinds.length + 1), 0, 'f');
  kinds.unshift('b');
  const fns = kinds.map((k, i) => (k === 'f' ? i : -1)).filter((i) => i >= 0), blocksIdx = kinds.map((k, i) => (k === 'b' ? i : -1)).filter((i) => i >= 0);
  const out = [], start = [], fix = [];
  for (let i = 0; i < kinds.length; i++) {
    start[i] = out.length;
    if (kinds[i] === 'f') { for (let k = rnd(3); k >= 0; k--) out.push(...unit()); out.push(0xc3); continue; }
    out.push(0x4f, 0x0f, 0x84); fix.push([out.length, -1]); out.push(0, 0, 0, 0);
    for (let k = rnd(4); k > 0; k--) out.push(...unit());
    const tgt = blocksIdx[rnd(blocksIdx.length)];
    switch (rnd(4)) {
      case 0: out.push(0x0f, 0x80 + rnd(16)); fix.push([out.length, tgt]); out.push(0, 0, 0, 0); break;
      case 1: out.push(0xe9); fix.push([out.length, tgt]); out.push(0, 0, 0, 0); break;
      case 2: out.push(0xe8); fix.push([out.length, fns[rnd(fns.length)]]); out.push(0, 0, 0, 0);
        if (i + 1 < kinds.length && kinds[i + 1] === 'f') { out.push(0xe9); fix.push([out.length, blocksIdx[rnd(blocksIdx.length)]]); out.push(0, 0, 0, 0); }
        break;
      default: if (i + 1 < kinds.length && kinds[i + 1] === 'f') { out.push(0xe9); fix.push([out.length, tgt]); out.push(0, 0, 0, 0); } break;
    }
  }
  if (kinds[kinds.length - 1] === 'f') { out.push(0xe9); fix.push([out.length, 0]); out.push(0, 0, 0, 0); }
  const end = out.length; out.push(0xf4);
  for (const [at, t] of fix) out.splice(at, 4, ...le((t < 0 ? end : start[t]) - (at + 4)));
  return { code: Uint8Array.from(out), end };
}
const V = [0, 1, 2, 0x7f, 0x80, 0xffff, 0x3f800000, 0x7fffffff, 0x80000000, 0xffffffff, 0x12345678];
const val = () => (rnd(2) ? V[rnd(V.length)] : ((rnd(65536) << 16) | rnd(65536)) >>> 0);
const input = () => ({ regs: [val(), val(), val(), val(), rnd(0x1000)], edi: 20 + rnd(300), cw: CWS[rnd(CWS.length)], data: Array.from({ length: 16 }, () => (rnd(3) ? [0x3f800000, 0x40490fdb, 0xc2c80000, 0x4b000001, 0x3eaaaaab][rnd(5)] : val())) });
function init(mem, cpu, inp) {
  cpu.reset(); mem.fill(DATA, 0x1000, 0);
  inp.data.forEach((v, i) => mem.write32(DATA + 0x100 + 4 * i, v));
  CWS.forEach((cw, i) => mem.write16(DATA + 0x170 + 2 * i, cw));
  [cpu.eax, cpu.ecx, cpu.edx, cpu.ebx] = inp.regs; cpu.edi = inp.edi; cpu.esi = DATA + 0x100; cpu.esp = DATA + 0x800; cpu.eip = CODE;
  cpu.eflags = F.RESERVED1 | F.IF | (inp.regs[4] & ARITH);
  mem.write16(cpu.base + ST.FPU_CW, inp.cw);
}
const stateOf = (r, mem, cpu) => [r, cpu.eax, cpu.ecx, cpu.edx, cpu.ebx, cpu.esp, cpu.edi, cpu.eflags & ARITH, cpu.eip, mem.read16(cpu.base + ST.FPU_CW), mem.u8[cpu.base + ST.FPU_TOP] & 7].map((v) => (v >>> 0).toString(16)).join(' ') + ' ' + [...mem.bytes(DATA + 0x100, 0x80), ...mem.bytes(DATA + 0x700, 0x100)].join(',');
function setup(code, shared) {
  const mem = new GuestMemory({ shared }), cpu = new CpuState(mem, THREAD_STATES_BASE);
  mem.fill(CODE, 0x1000, 0xcc); mem.writeBytes(CODE, code);
  return { mem, cpu };
}
/** random [lo, hi) pairs over the instructions (each ran or not) */
function randomPairs(addrs) {
  const p = [];
  for (let i = 0; i < addrs.length; i++) if (rnd(3)) p.push(addrs[i], i + 1 < addrs.length ? addrs[i + 1] : addrs[i] + 1);
  return p;
}
const tick = () => new Promise((r) => setTimeout(r, 0));
// the coverage floors below hold for the full sweep; the quick pass (a few programs) only asks that every path ran
const need = (n) => (FULL ? n : 0);

test('code cache under heat, adversarial: sessions sharing one cache, heats repeated / changed / grown, x87 modes, covered entries', async () => {
  let hits = 0, missHeat = 0, missExtent = 0, versions = 0, covered = 0, checked = 0, grown = 0, superseded = 0, evicted = 0, compactions = 0, refreshed = 0;
  // (the quick pass: 3 programs, every path below exercised; ~1 s of each idle session is the worker's quiet delay)
  for (let t = 0, n = depth(40, 3); t < n; t++) {
    const { code, end } = gen();
    const scratch = new GuestMemory(); scratch.writeBytes(CODE, code);
    const addrs = [];
    for (let a = 0; a <= end;) { addrs.push(CODE + a); a = decode(scratch, CODE + a).next - CODE; }
    const store = new MemStore(), maxBytes = rnd(2) ? undefined : 6000 + rnd(30000); // (a small bound: evictions, compactions)
    const idle = rnd(2) === 0; // (the background worker idle after each session: room made, shapes refreshed under the grown heat)
    const pool = [null, randomPairs(addrs), randomPairs(addrs), addrs.length ? [CODE, CODE + end + 1] : null];
    const coldMin = 1 + rnd(3);
    for (let k = 0; k < 7; k++) {
      const inp = input();
      const ref = setup(code, false); init(ref.mem, ref.cpu, inp);
      const want = stateOf(new Interp(ref.mem, ref.cpu).run({ stopAt: CODE + end, maxInsns: 1e7 }), ref.mem, ref.cpu);
      const { mem, cpu } = setup(code, true);
      if (rnd(2)) allocBlockCounters(mem, 1 + rnd(5000)); // (the session's flag bytes elsewhere)
      init(mem, cpu, inp);
      const jit = new Jit(mem, new Interp(mem, cpu), { smc: true, visit: true, coldExits: true, coldMin });
      jit.cpu = cpu;
      for (let i = rnd(20); i > 0; i--) jit.reserveFn();
      const heat0 = pool[rnd(pool.length)];
      let grownNow = !!heat0;
      if (heat0) jit.heatAdd(heat0);
      // the heat the background worker sees, mirrored here: the translation a reused region must equal
      const mirror = new RangeHeat(); if (heat0) mirror.addPairs(heat0);
      const replies = [];
      let bgOpts = null;
      jit.attachBackground({ postMessage: (msg) => {
        if (msg.type === 'init') bgOpts = msg.opts;
        handleMessage(msg.type === 'init' ? { ...msg, cache: { key: 'test|adv', store, maxBytes, idleMs: idle ? 1 : undefined, refreshGapMs: 0 } } : msg, (r) => replies.push(r));
      } });
      await tick();
      const learnedOf = () => addrs.filter(() => rnd(3) === 0).map((a) => [a, rnd(3) ? CWS[rnd(4)] & 0xf00 : null]);
      const answer = (hasHeat) => {
        for (const rep of replies.splice(0)) {
          if (rep.type !== 'batch') continue;
          hits += rep.cacheHits ?? 0;
          for (const it of unpackBatch(rep.packed)) {
            const visits = Array.from({ length: (it.stats?.visits?.length ?? 0) / 3 }, (_, i) => Array.from(it.stats.visits.subarray(3 * i, 3 * i + 3)));
            if (it.covered) { covered++; continue; }
            if (it.k < 0) continue;
            // a fresh translation under the heat of now, with the region's own flag bytes: same extent, numbering,
            // x87 mode, flagged blocks
            const flags = new Map(visits.map(([e, , a]) => [e, a]));
            const fresh = translateRegion(mem, it.eip, { ...bgOpts, heat: hasHeat ? mirror : null, visitSlots: { get: (_m, e) => flags.get(e) ?? 0x7ff00000 }, fnIdx: it.fnIdx, fpcAssume: it.fpc });
            assert.deepEqual(it.blocks.map((b) => [b.eip, b.end, b.index]), fresh.blocks.map((b) => [b.eip, b.end, b.index]), `program ${t} session ${k} region ${it.eip.toString(16)}: extent / numbering`);
            assert.equal(it.fpc, fresh.fpcAssume, 'x87 mode');
            assert.deepEqual(visits.map((v) => v[0]), (fresh.stats.visits ?? []).map((v) => v[0]), `program ${t} session ${k} region ${it.eip.toString(16)}: flagged blocks`);
            checked++;
          }
          jit.bgInstall(rep);
        }
      };
      jit.bgPrewarm(learnedOf()); await tick(); await tick();
      answer(!!heat0);
      // the heat grown mid-session (visit flags harvested, a later learned list)
      if (rnd(2)) {
        const more = randomPairs(addrs);
        if (more.length) { jit.heatAdd(more); mirror.addPairs(more); grown++; grownNow = true; }
        jit.bgPrewarm(learnedOf()); await tick(); await tick();
        answer(!!heat0 || more.length > 0);
      }
      const slice = [1e7, 1, 3, 17][rnd(4)];
      let r;
      for (let n = 0; ; n++) {
        if (n > 1e6) throw new Error('runaway');
        r = jit.run({ stopAt: CODE + end, maxInsns: slice });
        if (r !== EXIT.TIMESLICE) break;
      }
      CpuState.foldLazyFlags?.(cpu);
      assert.equal(stateOf(r, mem, cpu), want, `program ${t} session ${k} slice ${slice}: ${Buffer.from(code).toString('hex')}`);
      versions += jit.stats.fpuVersions ?? 0;
      if (idle) {
        // (until the refresh pass the grown heat asks for is done, 2 s at most)
        let st = null;
        for (let w = 0; w < 200; w++) {
          await new Promise((r) => setTimeout(r, 10));
          handleMessage({ type: 'cache-stats' }, (rep) => { st = rep.cache; });
          if (!grownNow || st?.refreshPasses > 0) break;
        }
        refreshed += st?.refreshed ?? 0;
      }
      if (jit.bg.cache) { missHeat += jit.bg.cache.missHeat; missExtent += jit.bg.cache.missExtent; superseded += jit.bg.cache.superseded; evicted += jit.bg.cache.evicted; compactions += jit.bg.cache.compactions; }
    }
  }
  assert.ok(hits > need(100), `regions reused: ${hits}`);
  assert.ok(missHeat > need(10), `other heat answers: ${missHeat}`);
  assert.ok(missExtent > need(10), `other extents: ${missExtent}`);
  assert.ok(superseded > need(10) && evicted > need(5) && compactions > need(3) && refreshed > need(10), `superseded ${superseded}, evicted ${evicted}, compactions ${compactions}, refreshed ${refreshed}`);
  assert.ok(versions > need(5), `x87-mode versions: ${versions}`);
  assert.ok(covered > need(20), `covered entries: ${covered}`);
  assert.ok(grown > need(20) && checked > need(500), `heat grown ${grown}, regions checked ${checked}`);
});

test('refresh filter: a region none of whose heat-sensitive addresses gained heat keeps its extent and visit flags', () => {
  // (bg-translate.js sensitive / touched: a refresh pass discovers again only the regions the added heat touches)
  let same = 0, rediscovered = 0, changed = 0;
  for (let t = 0, n = depth(300, 30); t < n; t++) {
    const { code, end } = gen();
    const mem = new GuestMemory(); mem.fill(CODE, 0x1000, 0xcc); mem.writeBytes(CODE, code);
    const addrs = [];
    for (let a = 0; a <= end;) { addrs.push(CODE + a); a = decode(mem, CODE + a).next - CODE; }
    const coldMin = 1 + rnd(3), h1 = new RangeHeat();
    if (rnd(4)) h1.addPairs(randomPairs(addrs));
    const more = randomPairs(addrs).filter((_, i, p) => i % 2 === 0 && rnd(4) === 0).flatMap((lo) => [lo, lo + 1 + rnd(6)]);
    const h2 = new RangeHeat(); h2.addPairs(h1.pairs()); h2.addPairs(more);
    const delta = new RangeHeat(); delta.addPairs(more); delta.merge();
    const opts = { coldExits: true, coldMin, visit: true };
    const shape = (h, entry) => {
      const blocks = discoverRegion(mem, entry, { ...opts, heat: h }).blocks;
      const flagged = translateRegion(mem, entry, { ...opts, heat: h, visitSlots: new VisitSlots() }).stats.visits?.map((v) => v[0]) ?? [];
      return { blocks, key: JSON.stringify([blocks.map((b) => [b.eip, b.end]), flagged]) };
    };
    for (const entry of addrs.filter(() => rnd(3) === 0)) {
      const a = shape(h1, entry), b = shape(h2, entry);
      if (!touched(sensitive(a.blocks), delta)) { same++; assert.equal(b.key, a.key, `program ${t} entry ${entry.toString(16)}: untouched, the same shape`); }
      else { rediscovered++; if (b.key !== a.key) changed++; }
    }
  }
  assert.ok(same > need(200) && rediscovered > need(200) && changed > need(50), `untouched ${same}, rediscovered ${rediscovered} (changed ${changed})`);
});
