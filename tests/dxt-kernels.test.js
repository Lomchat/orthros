// The DXT block encoders of D3DX linked into a program (src/cpu/jit/dxt-kernels.js, libkernels.js `linked`): the kernels
// against the library's own code run by the JIT without them, on blocks shaped like textures (gradients, noise, alpha:
// opaque, smooth, 0 and 1 among others), with and without error diffusion. The arithmetic differs (single precision to
// nearest against the x87's rounding toward zero): most blocks are the same bytes, and the squared error of all of them
// is the library's within 1 %. The caller's side is exact: eax, esp, ebx, esi, edi, ebp, the x87 control word and stack.
// Needs a program holding the library (The Battle for Middle-earth's; skipped without).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { GuestMemory } from '../src/cpu/memory.js';
import { CpuState, THREAD_STATES_BASE, ST } from '../src/cpu/state.js';
import { Interp } from '../src/cpu/interp.js';
import '../src/cpu/interp-x87.js';
import '../src/cpu/interp-sse.js';
import { Jit } from '../src/cpu/jit/jit.js';
import { LIB_KERNELS } from '../src/cpu/jit/libkernels.js';
import { PeImage, mapImage } from '../src/loader/pe.js';
import { depth } from './depth.js';

const root = new URL('..', import.meta.url).pathname;
const EXE = [process.env.ORTHROS_D3DX_EXE, `${root}data/games/bfme1/base/lotrbfme.exe`, '/srv/orthros/data/games/bfme1/base/lotrbfme.exe'].find((f) => f && fs.existsSync(f));
const skip = !EXE && 'no program holding D3DX (a game folder under data/games, or ORTHROS_D3DX_EXE)';
const ESP = 0x20000000, RET = 0x20100000, PX = 0x20200000, OUT = 0x20300000;

let seed = 0x5eed;
const rnd = () => { seed ^= seed << 13; seed >>>= 0; seed ^= seed >>> 17; seed ^= seed << 5; seed >>>= 0; return seed / 4294967296; };
const clamp = (v) => Math.min(1, Math.max(0, v)), byte = (v) => Math.round(clamp(v) * 255) / 255;
/** 16 RGBA texels: a gradient between two colors with some noise, or noise */
function block(alpha) {
  const px = new Float32Array(64), a = [rnd(), rnd(), rnd()], b = [rnd(), rnd(), rnd()], amp = [0.02, 0.1, 0.4, 1][Math.floor(rnd() * 4)], noise = rnd() < 0.2;
  for (let i = 0; i < 16; i++) {
    const t = (i & 3) / 3 * rnd() + (i >> 2) / 6;
    for (let c = 0; c < 3; c++) px[4 * i + c] = byte(noise ? rnd() : a[c] + (b[c] - a[c]) * t * amp + (rnd() - 0.5) * 0.06 * amp);
    px[4 * i + 3] = alpha === 'opaque' ? 1 : alpha === 'smooth' ? byte(0.3 + 0.4 * t + 0.1 * rnd()) : [1, 0, byte(rnd())][Math.floor(rnd() * 3)];
  }
  return px;
}
/** the squared error of an encoded block against its texels (the colors in the encoder's weights; texels DXT1 makes transparent left out) */
function error(kind, u8, at, px) {
  const cb = kind === 'dxt1' ? at : at + 8, w = (o) => u8[cb + o] | (u8[cb + o + 1] << 8), w0 = w(0), w1 = w(2), four = kind !== 'dxt1' || w0 > w1;
  const col = (v) => [(v >> 11) / 31, ((v >> 5) & 63) / 63, (v & 31) / 31], mix = (x, y, t) => x.map((v, i) => v + (y[i] - v) * t), A = col(w0), B = col(w1);
  const pal = four ? [A, B, mix(A, B, 1 / 3), mix(A, B, 2 / 3)] : [A, B, mix(A, B, 0.5), null];
  const bits = (o, n) => { let v = 0n; for (let i = 0; i < n; i++) v |= BigInt(u8[at + o + i]) << BigInt(8 * i); return v; };
  let al = null;
  if (kind === 'dxt5') {
    const a0 = u8[at], a1 = u8[at + 1], l = [a0, a1], v = bits(2, 6);
    if (a0 > a1) for (let i = 1; i < 7; i++) l.push((a0 * (7 - i) + a1 * i) / 7); else { for (let i = 1; i < 5; i++) l.push((a0 * (5 - i) + a1 * i) / 5); l.push(0, 255); }
    al = (i) => l[Number((v >> BigInt(3 * i)) & 7n)] / 255;
  } else if (kind === 'dxt3') { const v = bits(0, 8); al = (i) => Number((v >> BigInt(4 * i)) & 15n) / 15; }
  let color = 0, alpha = 0;
  const idx = w(4) | (w(6) << 16);
  for (let i = 0; i < 16; i++) {
    const p = pal[(idx >>> (2 * i)) & 3];
    if (p && (kind !== 'dxt1' || px[4 * i + 3] >= 0.5)) [0.297, 1, 0.1008].forEach((k, c) => { color += ((p[c] - px[4 * i + c]) * k) ** 2; });
    if (al) alpha += (al(i) - px[4 * i + 3]) ** 2;
  }
  return [color, alpha];
}

function machine(jitOpts) {
  const mem = new GuestMemory(), cpu = new CpuState(mem, THREAD_STATES_BASE), I = new Interp(mem, cpu);
  mapImage(new PeImage(new Uint8Array(fs.readFileSync(EXE))), mem, { isFree: () => true, reserve: (size, b) => b, commit() {}, protect() {} }, { name: 'program.exe', path: EXE });
  const jit = new Jit(mem, I, { smc: true, libScope: () => false, ...jitOpts }); jit.cpu = cpu; // (libScope: the program's image is no library's)
  const call = (entry, px, flags) => {
    cpu.reset(); mem.write16(cpu.base + ST.FPU_CW, 0x7f);
    new Float32Array(mem.memory.buffer, PX, 64).set(px); mem.fill(OUT, 32, 0xcc);
    cpu.ebx = 1; cpu.esi = 2; cpu.edi = 3; cpu.ebp = 4; cpu.esp = ESP - 16; cpu.eip = entry;
    [RET, OUT, PX, flags].forEach((v, i) => mem.write32(ESP - 16 + 4 * i, v));
    for (let k = 0; k < 1000 && cpu.eip !== RET; k++) jit.run({ stopAt: RET, maxInsns: 100000 });
    return [cpu.eip, cpu.eax, cpu.esp, cpu.ebx, cpu.esi, cpu.edi, cpu.ebp, mem.read16(cpu.base + ST.FPU_CW), mem.read16(cpu.base + ST.FPU_TW), mem.read8(cpu.base + ST.FPU_TOP)];
  };
  return { mem, jit, call };
}

test("D3DX's DXT encoders linked into a program: the kernels against its own code", { skip }, () => {
  const A = machine({ libKernels: false }), B = machine({ libKernels: true }), n = depth(600, 60);
  for (const def of LIB_KERNELS.filter((d) => d.kind === 'dxt')) {
    const kind = def.name.split('!')[1], len = kind === 'dxt1' ? 8 : 16;
    let same = 0, blocks = 0; const e = [0, 0], k = [0, 0];
    for (const flags of [0, 1]) for (const alpha of ['opaque', 'smooth', 'mixed']) for (let i = 0; i < n; i++) {
      const px = block(alpha), a = A.call(def.ref, px, flags), b = B.call(def.ref, px, flags);
      assert.deepEqual(b, a, `${def.name}: the caller's registers and x87 state`);
      const x = A.mem.u8.subarray(OUT, OUT + 32), y = B.mem.u8.subarray(OUT, OUT + 32);
      assert.ok(y.subarray(len).every((v) => v === 0xcc), 'nothing written past the block');
      blocks++; if (x.every((v, j) => v === y[j])) same++;
      const ex = error(kind, A.mem.u8, OUT, px), ey = error(kind, B.mem.u8, OUT, px);
      for (const j of [0, 1]) { e[j] += ex[j]; k[j] += ey[j]; }
    }
    assert.ok(same / blocks > 0.8, `${def.name}: ${same} of ${blocks} blocks the same bytes`);
    for (const j of [0, 1]) assert.ok(k[j] <= e[j] * 1.01 + 1e-9, `${def.name}: squared error ${k[j]} against the library's ${e[j]}`);
  }
  assert.equal(B.jit.libLive.size, 3, 'recognised in the program, whatever libScope says of its image');
  assert.equal(B.jit.stats.libFallbacks, 0);
});

// The X8R8G8B8 row reader (kind rowx8): exact — everything compared with the interpreter running the library's code.
test("D3DX's X8R8G8B8 row reader linked into a program: the kernel against the interpreter", { skip }, () => {
  const def = LIB_KERNELS.find((d) => d.kind === 'rowx8'), A = machine({ libKernels: false }), B = machine({}); // (B: the default list, which names it)
  const CODEC = 0x20400000, SRC = 0x20500000, n = depth(2000, 150);
  let taken = 0;
  for (let i = 0; i < n; i++) {
    const w = rnd() < 0.05 ? 0 : 1 + Math.floor(rnd() * (rnd() < 0.8 ? 16 : 300)), x = Math.floor(rnd() * 8), y = Math.floor(rnd() * 8);
    const pitch = Math.floor(rnd() * 3), stride = Math.floor(rnd() * 1300), top = Math.floor(rnd() * 8), sw = Math.floor(rnd() * 65536) & 0x4700;
    const out = rnd() < 0.05 ? SRC + Math.floor(rnd() * 64) : OUT + 4 * Math.floor(rnd() * 4), cw = [0x7f, 0x27f, 0x37f, 0x7f, 0x47f, 0x7e][Math.floor(rnd() * 6)];
    const flag = rnd() < 0.05 ? 1 : 0, px = Uint8Array.from({ length: 0x4000 }, () => Math.floor(rnd() * 256));
    const run = (M, interp) => {
      const { mem, jit } = M, cpu = jit.cpu, I = jit.interp;
      cpu.reset(); mem.writeBytes(SRC, px); mem.fill(OUT, 0x2000, 0xcc); mem.fill(ESP - 0x100, 0x200, 0x55);
      mem.fill(CODEC, 0x70, 0); [[0x60, pitch], [0x64, stride], [0x20, SRC], [0x68, w], [0x18, flag]].forEach(([o, v]) => mem.write32(CODEC + o, v));
      mem.write16(cpu.base + ST.FPU_CW, cw); mem.write16(cpu.base + ST.FPU_SW, sw); mem.write8(cpu.base + ST.FPU_TOP, top);
      mem.fill(cpu.base + ST.FPR, 64, 0x3f);
      cpu.eax = 9; cpu.ecx = CODEC; cpu.edx = 8; cpu.ebx = 1; cpu.esi = 2; cpu.edi = 3; cpu.ebp = 4; cpu.esp = ESP - 16; cpu.eip = def.ref; cpu.eflags = 2;
      [RET, x, y, out].forEach((v, k) => mem.write32(ESP - 16 + 4 * k, v));
      let insns;
      if (interp) { I.run({ stopAt: RET, maxInsns: 100000 }); insns = 100000 - I.remaining() - 1; }
      else { jit.run({ stopAt: RET, maxInsns: 100000 }); insns = 100000 - jit.remaining(); }
      return {
        insns,
        regs: Array.from({ length: 8 }, (_, k) => cpu.reg(k)), eip: cpu.eip, eflags: cpu.eflags & 0x8d5,
        x87: [mem.read16(cpu.base + ST.FPU_CW), mem.read16(cpu.base + ST.FPU_SW), mem.read16(cpu.base + ST.FPU_TW), mem.read8(cpu.base + ST.FPU_TOP)],
        fpr: Buffer.from(mem.u8.subarray(cpu.base + ST.FPR, cpu.base + ST.FPR + 64)).toString('hex'),
        out: Buffer.from(mem.u8.subarray(OUT, OUT + 0x2000)).toString('base64'), src: Buffer.from(mem.u8.subarray(SRC, SRC + 0x2000)).toString('base64'),
        stack: Buffer.from(mem.u8.subarray(ESP - 0x100, ESP + 0x40)).toString('hex'),
      };
    };
    const before = B.jit.stats.libFallbacks, a = run(A, true), b = run(B, false);
    if (B.jit.stats.libFallbacks !== before) continue; // (off the kernel's path: the translation, not compared here)
    taken++;
    assert.deepEqual(b, a, `row reader case ${i}: w ${w} cw ${cw.toString(16)} out ${out.toString(16)}`);
  }
  assert.ok(B.jit.libLive?.has(def.ref), 'recognised');
  assert.ok(taken > n / 2, `the kernel taken (${taken} of ${n})`);
});
