// RefPack's decompressor linked into a program (src/cpu/jit/libkernels.js 'refpack!decode'): the kernel against the
// program's own code run by the JIT without it, on streams made of every kind of command (literals 0 to 112, copies 3 to
// 1 028 long from 1 to 131 072 back, overlapping ones, both headers), aligned any way, the output and the source next to
// each other; and streams it leaves to the code: truncated output, a copy from before the output, a source inside it.
// Memory around the output, the consumed length, the registers compared. Needs a SAGE game's program (skipped without).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { GuestMemory } from '../src/cpu/memory.js';
import { CpuState, THREAD_STATES_BASE, ST } from '../src/cpu/state.js';
import { Interp } from '../src/cpu/interp.js';
import { Jit } from '../src/cpu/jit/jit.js';
import { LIB_KERNELS } from '../src/cpu/jit/libkernels.js';
import { PeImage, mapImage } from '../src/loader/pe.js';
import { depth } from './depth.js';

const root = new URL('..', import.meta.url).pathname;
const EXE = [process.env.ORTHROS_REFPACK_EXE, `${root}data/games/rotwk/base/game.dat`, '/srv/orthros/data/games/rotwk/base/game.dat'].find((f) => f && fs.existsSync(f));
const skip = !EXE && 'no program holding RefPack (a game folder under data/games, or ORTHROS_REFPACK_EXE)';
const ESP = 0x20000000, RET = 0x20100000, AREA = 0x21000000, SIZE = 0x100000;

let seed = 0x5eed;
const rnd = (n) => { seed ^= seed << 13; seed >>>= 0; seed ^= seed >>> 17; seed ^= seed << 5; seed >>>= 0; return seed % n; };

/** a random stream: { bytes, length: what it announces, out: what it holds } */
function stream(cmds) {
  const b = [], lit = (n) => { for (let i = 0; i < n; i++) b.push(rnd(4) ? 65 + rnd(4) : rnd(256)); };
  let out = 0;
  for (let i = 0; i < cmds; i++) {
    const k = rnd(5), n = rnd(4), at = out + n;
    if (k < 2 || at === 0) { const l = 4 + 4 * rnd(k ? 28 : 4); b.push(0xe0 | ((l - 4) >> 2)); lit(l); out += l; continue; }
    const back = (max) => 1 + rnd(Math.min(max, at, rnd(3) ? 1 << 17 : 24));
    if (k === 2) { const d = back(1024) - 1, len = 3 + rnd(8); b.push(((d >> 8) << 5) | ((len - 3) << 2) | n, d & 255); lit(n); out = at + len; }
    else if (k === 3) { const d = back(16384) - 1, len = 4 + rnd(64); b.push(0x80 | (len - 4), (n << 6) | (d >> 8), d & 255); lit(n); out = at + len; }
    else { const d = back(131072) - 1, len = 5 + rnd(1024); b.push(0xc0 | ((d >> 16) << 4) | (((len - 5) >> 8) << 2) | n, (d >> 8) & 255, d & 255, (len - 5) & 255); lit(n); out = at + len; }
  }
  const n = rnd(4); b.push(0xfc | n); lit(n); out += n;
  const long = rnd(4) === 0, packed = rnd(3) === 0, be = (v, k) => Array.from({ length: k }, (_, i) => (v >>> (8 * (k - 1 - i))) & 255), w = long ? 4 : 3;
  return { head: (length) => [(long ? 0x90 : 0x10) | (packed ? 1 : 0), 0xfb, ...(packed ? be(1234, w) : []), ...be(length, w)], body: b, out };
}

function machine(jitOpts) {
  const mem = new GuestMemory(), cpu = new CpuState(mem, THREAD_STATES_BASE), I = new Interp(mem, cpu);
  mapImage(new PeImage(new Uint8Array(fs.readFileSync(EXE))), mem, { isFree: () => true, reserve: (size, b) => b, commit() {}, protect() {} }, { name: 'program.exe', path: EXE });
  const jit = new Jit(mem, I, { smc: true, libScope: () => false, ...jitOpts }); jit.cpu = cpu;
  const call = (entry, area, args) => {
    mem.writeBytes(AREA, area); cpu.reset(); mem.write16(cpu.base + ST.FPU_CW, 0x7f);
    cpu.ebx = 1; cpu.esi = 2; cpu.edi = 3; cpu.ebp = 4; cpu.esp = ESP - 16; cpu.eip = entry;
    [RET, ...args].forEach((v, i) => mem.write32(ESP - 16 + 4 * i, v));
    for (let k = 0; k < 1000 && cpu.eip !== RET; k++) jit.run({ stopAt: RET, maxInsns: 100000 });
    // (the flags, and what it leaves on the stack: the registers it pushed, its arguments)
    return [cpu.eip, cpu.eax, cpu.ecx, cpu.edx, cpu.esp, cpu.ebx, cpu.esi, cpu.edi, cpu.ebp, cpu.eflags & 0x8d5, ...Array.from({ length: 9 }, (_, i) => mem.read32(ESP - 36 + 4 * i))];
  };
  return { mem, jit, call };
}

test("RefPack's decompressor linked into a program: the kernel against its own code", { skip }, () => {
  const A = machine({ libKernels: false }), B = machine({ libKernels: true }), entry = LIB_KERNELS.find((d) => d.kind === 'refpack').ref, n = depth(1500, 250);
  let left = 0;
  for (let i = 0; i < n; i++) {
    const s = stream(rnd(i % 5 ? 12 : 200)), odd = i % 6 === 5 ? 1 + rnd(3) : 0; // (odd: a stream the kernel leaves to the code)
    const src = [...s.head(odd === 1 ? Math.max(0, s.out - 1 - rnd(20)) : s.out), ...s.body];
    if (odd === 2) src.splice(src.length - s.body.length, 0, 0x7c, 0xff); // (a copy from 1 024 back, first thing)
    const area = new Uint8Array(SIZE).fill(0xcc), near = rnd(3) === 0;
    let dst = 64 + rnd(16), at = dst + s.out + (near ? 0 : 32 + rnd(16));
    if (rnd(2)) { at = 64 + rnd(16); dst = at + src.length + (near ? 0 : 32 + rnd(16)); }
    if (odd === 3) at = dst + Math.max(0, s.out - rnd(src.length + 1));
    if (Math.max(dst + s.out, at + src.length) + 2048 > SIZE) continue;
    area.set(src, at);
    const args = [AREA + dst, AREA + at, rnd(5) ? AREA + 8 : 0];
    const a = A.call(entry, area, args), b = B.call(entry, area, args);
    assert.deepEqual(b, a, `stream ${i}${odd ? ` (left to the code, ${odd})` : ''}: registers`);
    assert.ok(Buffer.compare(A.mem.u8.subarray(AREA, AREA + SIZE), B.mem.u8.subarray(AREA, AREA + SIZE)) === 0, `stream ${i}${odd ? ` (left to the code, ${odd})` : ''}: memory`);
    if (odd) left++;
  }
  const f = B.jit.stats.libFallbacks;
  assert.ok(f > 0 && f <= left, `${f} calls left to the code, at most the ${left} odd ones`);
});

test('a direct call to it leaves the caller\'s region for the kernel (its code is not taken into the region)', { skip }, () => {
  const B = machine({ libKernels: true }), entry = LIB_KERNELS.find((d) => d.kind === 'refpack').ref, CALLER = AREA + 0x80000, s = stream(40);
  // push [esp+12] three times ; call decode ; ret 12
  const rel = (entry - (CALLER + 17)) | 0, code = [0xff, 0x74, 0x24, 12, 0xff, 0x74, 0x24, 12, 0xff, 0x74, 0x24, 12, 0xe8, rel & 255, (rel >> 8) & 255, (rel >> 16) & 255, (rel >> 24) & 255, 0xc2, 12, 0];
  const area = new Uint8Array(SIZE), src = [...s.head(s.out), ...s.body]; area.set(src, 0x40000); area.set(code, 0x80000);
  const direct = B.call(entry, area, [AREA + 0x100, AREA + 0x40000, 0]), out = B.mem.u8.slice(AREA + 0x100, AREA + 0x100 + s.out);
  const calls = B.jit.libCalls(B.jit.libLive.get(entry));
  const viaCall = B.call(CALLER, area, [AREA + 0x100, AREA + 0x40000, 0]);
  assert.equal(viaCall[1], direct[1]); assert.deepEqual(B.mem.u8.slice(AREA + 0x100, AREA + 0x100 + s.out), out);
  assert.equal(B.jit.libCalls(B.jit.libLive.get(entry)), calls + 1, 'the kernel ran');
  assert.ok([...B.jit.byEntry.get(CALLER).blocks].every((b) => b.eip >= CALLER && b.eip < CALLER + code.length), "the region: the caller's own code");
});
