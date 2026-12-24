// x87 arithmetic producing a NaN (fpmath-x87cold.js emitNanF32 / emitNanF64): settled with the interpreter's rule — the
// NaN operand quieted (of two, the larger significand, the positive one on a tie; a signaling one raises IE), the
// indefinite and IE for an invalid operation — without leaving the region for an interpreter step: float operands
// under 24-bit precision (registers in float shadows), double operands (m64) under 24-bit precision when the NaN is a
// float, and every NaN under 53-bit precision.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GuestMemory } from '../src/cpu/memory.js';
import { CpuState, THREAD_STATES_BASE, EXIT, F, ST } from '../src/cpu/state.js';
import { Interp } from '../src/cpu/interp.js';
import '../src/cpu/interp-x87.js';
import { Jit } from '../src/cpu/jit/jit.js';

const CODE = 0x20000000, DATA = 0x10000000, A = DATA, B = DATA + 8, OUT = DATA + 0x100;
const le = (v) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, v >>> 24];
const BITS32 = [0x7fc00000, 0xffc00000, 0x7fc12345, 0xffc12345, 0x7fd00001, 0xffd00001, 0x7f800001, 0xff812345, 0x7f800000, 0xff800000, 0x00000000, 0x80000000, 0x3f800000, 0xc0490fdb, 0x00000001];
// doubles: quiet / signaling NaNs whose payload fits a float (low 29 fraction bits clear) or not, infinities, zeros
const BITS64 = [0x7ff8000000000000n, 0xfff8000000000000n, 0x7ffa468ac0000000n, 0xfff2468ac0000000n, 0x7ff8000000000001n, 0x7ff0000000000001n, 0x7ff0000020000000n, 0x7ff0000000000000n, 0xfff0000000000000n, 0n, 0x3ff0000000000000n];
const OPS = [0, 1, 4, 5, 6, 7]; // fadd fmul fsub fsubr fdiv fdivr
const snan32 = (x) => (x & 0x7fc00000) === 0x7f800000 && (x & 0x3fffff) !== 0;

/**
 * fld m32 [A]; then form 0: fop m32 [B] / 1: fld m32 [B]; fop st(0), st(1) / 2: ...; fop st(1), st(0) / 3: fop m64 [B];
 * every register stored (fstp m64), fnstsw ax, hlt
 */
function program(op, form) {
  const b = [0xd9, 0x05, ...le(A)];
  if (form === 0) b.push(0xd8, (op << 3) | 5, ...le(B));
  else if (form === 3) b.push(0xdc, (op << 3) | 5, ...le(B));
  else { b.push(0xd9, 0x05, ...le(B)); b.push(form === 1 ? 0xd8 : 0xdc, 0xc0 | (op << 3) | 1); }
  b.push(0xdd, 0x1d, ...le(OUT));
  if (form === 1 || form === 2) b.push(0xdd, 0x1d, ...le(OUT + 8));
  b.push(0xdf, 0xe0, 0xf4);
  return Uint8Array.from(b);
}
/** an executor (the interpreter, or a JIT translating `code` once under control word `cw`) on its own memory */
function executor(code, jit, cw) {
  const mem = new GuestMemory(), cpu = new CpuState(mem, THREAD_STATES_BASE);
  mem.writeBytes(CODE, code);
  const interp = new Interp(mem, cpu);
  const ex = jit ? new Jit(mem, interp, { smc: true }) : interp;
  ex.cpu = cpu;
  return (a, b, b64) => {
    cpu.reset();
    mem.write32(A, a); if (b64) mem.write64(B, b); else mem.write32(B, b);
    cpu.eip = CODE; cpu.esp = DATA + 0x8000; cpu.eflags = F.RESERVED1;
    mem.write16(cpu.base + ST.FPU_CW, cw);
    const steps0 = jit ? (ex.stats.steps ?? 0) : 0;
    let r; do r = ex.run({ maxInsns: 1e6 }); while (r === EXIT.TIMESLICE);
    assert.equal(r, EXIT.HALT);
    return { out: [mem.read64(OUT), mem.read64(OUT + 8)], ax: cpu.eax & 0xffff, steps: jit ? (ex.stats.steps ?? 0) - steps0 : 0 };
  };
}
const isNan64 = (v) => (v & 0x7ff0000000000000n) === 0x7ff0000000000000n && (v & 0x000fffffffffffffn) !== 0n;

for (const cw of [0x007f, 0x027f]) {
  test(`NaN results of x87 arithmetic (control word ${cw.toString(16)}): the interpreter's bits and IE, inline`, () => {
    let nanCases = 0, inline = 0;
    for (const op of OPS) for (const form of [0, 1, 2, 3]) {
      const code = program(op, form), interp = executor(code, false, cw), jit = executor(code, true, cw);
      for (const a of BITS32) for (const b of form === 3 ? BITS64 : BITS32) {
        const i = interp(a, b, form === 3), j = jit(a, b, form === 3);
        const what = `cw ${cw.toString(16)} op ${op} form ${form} a ${a.toString(16)} b ${b.toString(16)}`;
        assert.deepEqual(j.out, i.out, what);
        // (the status word: for every result under 24-bit precision; under 53-bit precision for the NaN results only —
        // the JIT's double path does not raise ZE / OE, a known difference)
        const k = form === 2 ? 1 : 0;
        if (cw === 0x007f || isNan64(i.out[k])) assert.equal(j.ax, i.ax, `${what}: status word`);
        if (!isNan64(i.out[k])) continue;
        nanCases++;
        // inline, except under 24-bit precision for a NaN that is not a float (payload in the 29 low bits)
        const fits = (i.out[k] & 0x1fffffffn) === 0n;
        if (cw === 0x027f || fits) { assert.equal(j.steps, 0, `${what}: no interpreter step`); inline++; }
      }
    }
    assert.ok(nanCases > 600 && inline > 500, `${nanCases} NaN results, ${inline} inline`);
  });
}

test('exact 24-bit corner cases (mode 0x7f): product/quotient just under 2^-126 and FLD/FSTP m32 signaling NaN', () => {
  // 1) Product & quotient just below 2^-126: f32 rounds up to 2^-126 (0x00800000), x87 24-bit keeps 2^-126 - 2^-150.
  for (const [op, a, b] of [
    [1, 0x20000000, 0x1fffffff], // 2^-63 * (2^-63 - 2^-87) = 2^-126 - 2^-150
    [1, 0xa0000000, 0x1fffffff], // negative sign
    [6, 0x1fffffff, 0x5f000000], // (2^-63 - 2^-87) / 2^63 = 2^-126 - 2^-150
  ]) {
    const code = program(op, 0);
    const i = executor(code, false, 0x007f)(a, b, false);
    const j = executor(code, true, 0x007f)(a, b, false);
    assert.deepEqual(j.out, i.out, `op ${op} a=${a.toString(16)} b=${b.toString(16)}`);
    assert.equal(j.ax, i.ax);
  }
  // 2) FLD m32 -> FSTP m32 (and through FCHS / FXCH) of signaling NaN 0xff904020 (ARGB color copied as float): quiets to 0xffd04020 like interpreter
  for (const seq of [
    [0xd9, 0x05, ...le(A), 0xd9, 0x1d, ...le(OUT), 0xf4], // fld m32 [A]; fstp m32 [OUT]
    [0xd9, 0x05, ...le(A), 0xd9, 0xe0, 0xd9, 0x1d, ...le(OUT), 0xf4], // fld; fchs; fstp m32
    [0xd9, 0x05, ...le(B), 0xd9, 0x05, ...le(A), 0xd9, 0xc9, 0xd9, 0x1d, ...le(OUT), 0xd9, 0x1d, ...le(OUT + 4), 0xf4], // fld B; fld A; fxch; fstp OUT; fstp OUT+4
  ]) {
    const code = Uint8Array.from(seq);
    const i = executor(code, false, 0x007f)(0xff904020, 0x3f800000, false);
    const j = executor(code, true, 0x007f)(0xff904020, 0x3f800000, false);
    assert.deepEqual(j.out, i.out, `FLD/FSTP m32 sNaN sequence`);
  }
});
