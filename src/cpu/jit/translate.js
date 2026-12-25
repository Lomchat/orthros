// x86-32 -> WebAssembly region translator.
//
// A region is a set of basic blocks reachable from an entry point through direct branches (within
// a budget). It becomes one WASM function `(block, state, eax..edi, eflags, lzop, lzres, lza, lzb,
// fs) -> nextEip|0` whose body is a dispatch loop over the blocks: guest registers live in locals
// for the whole region (the parameters *are* those locals), flags are kept lazily (op kind +
// operands). A direct jump whose target is already translated tail-calls the target region with
// the live locals (region chaining; the dispatcher is bypassed); every other exit (untranslated
// target, API thunk, fault, timeslice, stopAt) writes the state back to the thread state block and
// returns to the dispatcher. Instructions without a native translation are executed by the
// reference interpreter through the `fallback` import (registers flushed around the call).
// Regions containing x87/MMX instructions ("x87 regions") also keep the x87 register stack,
// tag word and precision control in locals between entry and the exits (translate-x87.js).
import { Code, ModuleBuilder, T } from './wasm.js';
import { inlineDeps } from './code-cache.js';
import { decode, OP, OT } from '../decoder.js';
import { ST, EXIT, F, SEG } from '../state.js';
import { NULL_PAGE_END, USER_END, nullChecks, nullCheckApplies } from '../nullpage.js';
import { LZ, REGION_PARAMS, REGION_RESULTS, HASH_ENTRY, HASH_PROBES, NEST_EPOCH, MATH_KERNELS, EXIT_FPUMODE, EXIT_STEP, EXIT_T2MODE, FAST_TABLE, FAST_PROF, PROC_CONSTS } from './runtime.js';
import { THUNK_BASE, THUNK_END, THUNK_SIZE, SMC_MAP_BASE, SMC_CODE, SMC_WATCH, SMC_NULL, JIT_HASH_BASE, JIT_HASH_BITS, JIT_SCRATCH_BASE, JIT_ALT_BASE, JIT_ALT_SLOTS, MUTEX_HANDLES, MUTEX_HANDLE_END, BLOCK_COUNTS_BASE, BLOCK_COUNTS_SLOTS } from '../memory.js';
import { LIB_KERNELS, LIB_CALLS, LIB_LIVE, LIB_INLINE_KINDS, matchLibKernel, libKernelDefs, linkedKernelDefs, emitLibInline } from './libkernels.js';

// Locals 0..15 are the function parameters (REGION_PARAMS), declared locals start at 16.
// the instruction budget travels as the last parameter (a chained transition would otherwise store it for the next
// region to load it back: a store-to-load dependency on every transition); the FS base, constant for a thread, is loaded
// by the prologue into a declared local
const L_BLK = 0, L_STATE = 1, L_REG = 2, L_EFLAGS = 10, L_LZOP = 11, L_LZRES = 12, L_LZA = 13, L_LZB = 14, L_ICOUNT = 15;
const L_TA = 16, L_TV = 17, L_T2 = 18, L_T3 = 19, L_T4 = 20, L_T5 = 21, L_T6 = 22, L_T7 = 23;
const L_I64A = 24, L_I64B = 25, L_F64A = 26, L_F64B = 27, L_TOP = 28;
// the x87 stack shift pending at a region exit (Emitter.x87ExitState): set just before the branch to an exit block, which
// stores TOP = (L_TOP + L_XSH) & 7; 0 on every other path (a declared local starts at 0, and a path setting it leaves)
const L_XSH = 29;
const L_V0 = 30, L_V1 = 31, L_V2 = 32; // v128 temporaries (SSE/MMX translation)
// x87 register stack cached in locals (x87 regions only, see Emitter.usesX87): L_ST0+i holds
// ST(i) (logical order, physical slot (L_TOP+i)&7), L_FTW the abridged tag word in the same
// logical order (bit i = ST(i) non-empty; ST.FPU_TW keeps the physical order, bit s = slot s),
// L_FPC the control word's PC/RC bits (cw & 0xf00).
const L_ST0 = 33, L_FTW = 41, L_FPC = 42;
const L_F64C = 43; // f64 temporary (x87 results kept apart from their operands)
// the instruction budget (ST.ICOUNT, parameter L_ICOUNT) is decremented in a register at every block transition and
// written back to the state block only when the region returns to the dispatcher; L_FS: the FS base (the TEB)
const L_FS = 44;
// 24-bit precision x87 blocks keep register values that are exact floats in f32 locals (L_S32+k shadows
// L_ST0+k, see Emitter.f32Mask) and compute with f32 arithmetic; L_F32A..C are f32 temporaries
const L_S32 = 45, L_F32A = 53, L_F32B = 54, L_F32C = 55;
// XMM registers the region names, cached in v128 locals (L_XMM0+r) from entry to the exits (Emitter.xmmMask)
const L_XMM0 = 56;
// f64 temporaries of the exact-rounding helpers (the error of an f64 sum or product: see translate-x87.js roundF32)
const L_F64D = 64, L_F64E = 65, L_F64G = 66, L_F64H = 67;
// f32 shadows of lane 0 of the XMM registers (L_XS0+r), for scalar single-precision code (Emitter.xsValid)
const L_XS0 = 68;
// f64 shadows of the low qword of the XMM registers (L_XD0+r), for scalar double-precision code (Emitter.xdValid)
const L_XD0 = 76;
// if-conversion (Emitter.emitIfcvt): L_IC the branch condition, L_IFS0+k the value of the k-th local the arms write
// before them, L_IFR0+k its value after the taken arm (IFCVT_SLOTS: the registers and the lazy flag state)
const L_IC = 84, IFCVT_SLOTS = 13, L_IFS0 = 85, L_IFR0 = L_IFS0 + IFCVT_SLOTS;
// null page (Emitter.nullCheck): L_SPECF set when a load of an if-converted arm on the path taken is in the null page,
// L_NCK the address of that load
const L_SPECF = L_IFR0 + IFCVT_SLOTS, L_NCK = L_SPECF + 1;
// the x87 status word (x87 regions: loaded with the stack cache, written back with it), so that the compares, FNSTSW and
// the condition codes' updates chain through a register instead of a store and a load of the state block each
const L_SW = L_NCK + 1;
// the mask clearing an f64's 29 low significand bits in both lanes (x87 regions translated for a static truncating 24-bit
// mode: translate-x87.js pushCut24), set once by the prologue
const L_CUT24 = L_SW + 1;
// opts.linkExits (see linkOf): a static exit's target region as found in the hash table at translation — its table index
// + 1 (0: not linked), its block, the offset of its hash entry — set before the branch to the shared exit tail
const L_LINK = L_CUT24 + 1, L_LBLK = L_CUT24 + 2, L_LSLOT = L_CUT24 + 3;
const CUT24_BYTES = new Uint8Array(new BigUint64Array([0xffffffffe0000000n, 0xffffffffe0000000n]).buffer);
const L_FIRST_DECLARED = 16;
/** region calls nested as WASM calls at most (opts.nestCalls, ST.NEST_STACK) */
export const NEST_MAX = 32;
const LOCAL_TYPES = [...Array(8).fill(T.i32), T.i64, T.i64, T.f64, T.f64, T.i32, T.i32, T.v128, T.v128, T.v128, ...Array(8).fill(T.f64), T.i32, T.i32, T.f64, T.i32, ...Array(8).fill(T.f32), T.f32, T.f32, T.f32, ...Array(8).fill(T.v128), T.f64, T.f64, T.f64, T.f64, ...Array(8).fill(T.f32), ...Array(8).fill(T.f64),
  T.i32, ...Array(2 * IFCVT_SLOTS).fill(T.i32), T.i32, T.i32, T.i32, T.v128, T.i32, T.i32, T.i32]; // indices 16..117
if (LOCAL_TYPES.length !== L_LSLOT + 1 - L_FIRST_DECLARED || L_IC !== L_XD0 + 8 || REGION_PARAMS.length !== L_FIRST_DECLARED) throw new Error('region local layout mismatch');
/**
 * Instructions whose handlers access their XMM operands only through the lane-0 shadow helpers of
 * translate-sse-common.js (scalarF32 / xmmStoreF32 / xmmShadowStore...), filled by translate-sse-float.js: the scalar
 * single-precision family. Any other instruction naming an XMM register first writes that register's pending
 * shadow back to its v128 local (Emitter.xmmShadowRelease).
 */
const XMM_SHADOW_OPS = new Set();
/**
 * The same for the f64 shadows (xmmShadowSync64): the scalar double-precision family and the low-qword moves, filled by
 * translate-sse-float.js / translate-sse-int.js. An instruction of both sets (the whole-register moves) handles both
 * kinds of shadow itself.
 */
const XMM_SHADOW64_OPS = new Set();
// Instructions whose handler (native or interpreter) reads or writes the x87 state: every x87
// mnemonic (the decoder names them F*: FLD..FBSTP, FNSTENV, FXSAVE/FXRSTOR, ...), EMMS, and any
// MMX-register operand (TOP = 0, tags = 0xff side effect). A region containing one is an "x87
// region" and caches the register stack in locals; other regions are translated as before.
const FPU_OPS = new Set(Object.keys(OP).filter((n) => n[0] === 'F').map((n) => OP[n]));
FPU_OPS.add(OP.EMMS);
function touchesFpu(insn) {
  if (FPU_OPS.has(insn.op)) return true;
  for (const o of insn.ops) if (o.t === OT.MM) return true;
  return false;
}
// Type index of the region signature inside a region module (declared first by buildRegionModule)
const REGION_TYPE = 0;
// Imports (function indices, positional: the order of the importFunc calls in buildRegionModule)
const IMP_FLAGS = 0, IMP_ROUND24 = 1, IMP_FALLBACK = 2;
// transcendental kernels of the runtime module (MATH_KERNELS order): 3 exp2m1, 4 log2, 5 log2p1,
// 6 scalb, 7 sin, 8 cos, 9 tan, 10 atan2, 11 sincos, 12 nan2
const IMP_MATH = 3;
const IMP_EXP2M1 = IMP_MATH, IMP_LOG2 = IMP_MATH + 1, IMP_LOG2P1 = IMP_MATH + 2, IMP_SCALB = IMP_MATH + 3;
const IMP_SIN = IMP_MATH + 4, IMP_COS = IMP_MATH + 5, IMP_TAN = IMP_MATH + 6, IMP_ATAN2 = IMP_MATH + 7, IMP_SINCOS = IMP_MATH + 8, IMP_NAN2 = IMP_MATH + 9;
const IMP_ARITH24 = IMP_MATH + 10, IMP_F32RC = IMP_MATH + 11;
// the x87 arithmetic's cold paths (fpmath-x87cold.js)
const IMP_X87_ARITHF32 = IMP_MATH + 12, IMP_X87_ROUNDF32 = IMP_MATH + 13, IMP_X87_NANARITH = IMP_MATH + 14;
// the runtime's shared region exit (runtime.js chain, opts.chainStub), after the kernels
const IMP_CHAIN = IMP_MATH + 15;
/** the runtime module's fastApi(fid, state, thunk index) (opts.apiInline) */
const IMP_FASTAPI = IMP_CHAIN + 1;

if (MATH_KERNELS.length !== 15 || MATH_KERNELS[0][0] !== 'exp2m1' || MATH_KERNELS[7][0] !== 'atan2' || MATH_KERNELS[8][0] !== 'sincos' || MATH_KERNELS[9][0] !== 'nan2' || MATH_KERNELS[10][0] !== 'arith24' || MATH_KERNELS[11][0] !== 'f32rc'
  || MATH_KERNELS[12][0] !== 'x87ArithF32' || MATH_KERNELS[13][0] !== 'x87RoundF32' || MATH_KERNELS[14][0] !== 'x87NanArith') throw new Error('math kernel import layout mismatch');

const MASK = [0, 0xff, 0xffff, 0, 0xffffffff];
const SIGN = [0, 0x80, 0x8000, 0, 0x80000000];
const BITS = [0, 8, 16, 0, 32];
const SZLOG = [0, 0, 1, 0, 2];
const ARITH = F.CF | F.PF | F.AF | F.ZF | F.SF | F.OF;

/**
 * Defaults of the translation options (opts.logicRes, binArith; opts.maxBlocks / opts.maxInsns, discoverRegion).
 * ORTHROS_JIT_DEFAULTS (JSON, Node only) overrides them, so that a whole test suite runs under either setting; the
 * harness's dbg:ORTHROS_JIT_AB=<json> switches them within a session (Jit.switchOpts).
 */
/**
 * x87 mode of a region (Jit translate / versions, opts.fpcAssume): the control word's PC/RC bits (cw & 0xf00), with
 * X87_MODE_TOP | TOP when the region is also specialized for the stack top at its entry (opts.x87Top) — the frame of
 * its x87 stack cache: loads, stores and tag rotations at its entry, exits and chains then address the registers at
 * constant offsets instead of computing (TOP + i) & 7 for each. A region entered with another top (the guard compares
 * TOP minus the entered block's planned shift) goes to the next version, as for the control word.
 */
export const X87_MODE_TOP = 8;
/** the x87 mode of a thread's state at a region entry (state block at `base`; `top`: specialize for the stack top too) */
export function x87ModeOf(mem, base, top) {
  const fpc = mem.read16(base + ST.FPU_CW) & 0xf00;
  return top ? fpc | X87_MODE_TOP | (mem.read8(base + ST.FPU_TOP) & 7) : fpc;
}

export const JIT_DEFAULTS = { nullPage: 'writes', logicRes: true, maxBlocks: 96, maxInsns: 800, ifcvt: false, layout: true, coldExits: true, coldMin: 64, visit: false, x87Top: false, chainStub: false, dispatchBlock: false, bgCompile: true, swLocal: true, x87Cold: 'call', x87ExitRotate: false, exitShare: true, x87VecMask: true, x87Live: true, x87LiveStores: true, x87Fast: false, imulDead: true, lzaFree: true, lzaSub: true, memarg: false, jumpTables: false, libKernels: ["memcmp", "memcpy", "_stricmp", "tolower", "strtok", "decode", "dxt1", "dxt3", "dxt5", "rowX8R8G8B8", "floor", "ceil", "fabs"], libInline: true, loopBulk: true, strSmcOne: true, divFast: true, mmxTopOnce: true, smcGroup: true, smcEbp: false, apiInline: false, fastChain: true, x87Bounds: true, nestCalls: false, linkExits: false, packWarm: true, leanLocals: true, firstProbe: true, ...JSON.parse(globalThis.process?.env?.ORTHROS_JIT_DEFAULTS ?? '{}') };

export const MAX_BLOCKS = 96;
/** at most this many call-return sites compared inline at one RET (the first ones in address order; a return to another
 * leaves the region), and in all the RETs of a region (see regionRetSites) */
const MAX_RET_SITES = 16, MAX_RET_COMPARES = 128;
export const MAX_INSNS = 800;

/** Terminator classes */
const TERM_NONE = 0, TERM_JMP = 1, TERM_JCC = 2, TERM_CALL = 3, TERM_RET = 4, TERM_INDIRECT = 5, TERM_EXIT = 6, TERM_LOOP = 7;

function termOfInsn(insn) {
  switch (insn.op) {
    case OP.JMP: return insn.ops[0].t === OT.REL ? TERM_JMP : TERM_INDIRECT;
    case OP.JCC: return TERM_JCC;
    case OP.CALL: return insn.ops[0].t === OT.REL ? TERM_CALL : TERM_INDIRECT;
    case OP.RET: return TERM_RET;
    case OP.LOOP: case OP.LOOPE: case OP.LOOPNE: case OP.JECXZ: return TERM_LOOP;
    case OP.HLT: case OP.INT3: case OP.INT: case OP.INTO: case OP.UD2: case OP.INVALID: case OP.IRET: case OP.RETF: case OP.JMPF: case OP.CALLF: return TERM_EXIT;
    default: return TERM_NONE;
  }
}

/**
 * Fast APIs a region runs inline at a `call dword ptr [slot]` (an import slot or a function-pointer variable at an
 * absolute address) holding their thunk when the region is translated — the dispatcher's fastApi semantics
 * (runtime.js), without leaving the region: the C runtime's per-thread data accessor alone calls GetLastError,
 * TlsGetValue and SetLastError millions of times per second while the game loads. The call checks the slot and the
 * thread's RESUMING flag at run time and takes the ordinary call otherwise (see HANDLERS[OP.CALL]).
 */
const INLINE_FIDS = new Set([1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12, 13, 14, 15, 17, 18]);
/** { slot, thunk, fid } for such a call (the slot's current value is an inlinable fast API's thunk), else null */
function inlineApiOf(mem, insn) {
  if ((insn.op !== OP.CALL && insn.op !== OP.JMP) || insn.opsize !== 4) return null; // (JMP: an import stub, `jmp [slot]`)
  const o = insn.ops[0];
  if (o.t !== OT.MEM || o.base >= 0 || o.index >= 0 || o.seg === SEG.FS || o.seg === SEG.GS || insn.adsize === 2) return null;
  const slot = o.disp >>> 0, thunk = mem.read32(slot) >>> 0;
  if (thunk < THUNK_BASE || thunk >= THUNK_END || (thunk - THUNK_BASE) % THUNK_SIZE) return null;
  const fid = mem.u8[FAST_TABLE + (thunk - THUNK_BASE) / THUNK_SIZE];
  return INLINE_FIDS.has(fid) ? { slot, thunk, fid } : null;
}

/**
 * Library kernels run inline (opts.libInline, libkernels.js emitLibInline): a `call dword ptr [slot]`, or an import
 * stub's `jmp dword ptr [slot]` reached by a call, whose slot holds, when the region is translated, the entry of a
 * function a kernel on (opts.libKernels) recognises — the C runtime's memcmp, which a SAGE game calls ~300 million times
 * before its first frame through such a stub. The kernel runs on the region's registers without leaving it (no exit to
 * the kernel, no chain back to the return site: the two transitions that cost more than the comparison); a call goes on
 * at its return site, a stub returns as RET does. At run time the slot must still hold that entry and the Jit's kernel
 * for it be live (LIB_LIVE: installed, its library recognised there, its bytes not written since — SMC drops it), else
 * the ordinary call or jump, as for an input off the kernel's path. Returns { slot, entry, def, index } or null.
 */
function libInlineOf(mem, insn, on) {
  if ((insn.op !== OP.CALL && insn.op !== OP.JMP) || insn.opsize !== 4 || insn.adsize === 2) return null;
  const o = insn.ops[0];
  if (o.t !== OT.MEM || o.base >= 0 || o.index >= 0 || o.seg === SEG.FS || o.seg === SEG.GS) return null;
  const slot = o.disp >>> 0, entry = slot >= 0x10000 && slot < USER_END - 4 ? mem.read32(slot) >>> 0 : 0;
  if (entry < 0x10000 || entry >= USER_END) return null;
  const def = matchLibKernel(mem.u8, entry, on);
  return def && LIB_INLINE_KINDS.has(def.kind) ? { slot, entry, def, index: LIB_KERNELS.indexOf(def) } : null;
}
/** the region's scratch locals a kernel run inline uses (libkernels.js emitLibInline; G shares S) */
const LIB_INLINE_LOCALS = Object.freeze({ S: L_TA, G: L_TA, N: L_TV, LEN: L_T2, B1: L_T3, B2: L_T4, I: L_T5, U: L_T6, J: L_T7, Q: L_I64A, T: L_T2, TW: L_T3, CW: L_T4, HI: L_T5, LO: L_T6, FG: L_T7, XB: L_I64A, TB: L_I64B, X: L_F64A, R: L_F64B });
/** XMM registers overwritten by msvcr71 floor/ceil's SSE2 path (xmm0, 1, 2, 3, 7) */
const ROUND_SSE_XMM_MASK = 0x8f;
/**
 * Prepare region state before a `slow`-guarded inline FP kernel (`fabs`/`round`): materialize pending x87 tags (and
 * slot k2's f32 shadow for `round`, which SSE2 leaves untouched), and sync any dirty XMM shadows touched by SSE2.
 */
function prepLibFp(E, lib) {
  const kind = lib.def.kind;
  if (kind !== 'round' && kind !== 'fabs') return;
  if (E.usesX87) {
    E.applyTags();
    if (kind === 'round') {
      const k2 = (E.stShift - 2) & 7;
      if ((E.f32Mask >> k2) & 1) {
        E.c.get(L_S32 + k2).f64promote().set(L_ST0 + k2);
        E.f32Mask &= ~(1 << k2); E.f32RawMask &= ~(1 << k2);
      }
    }
  }
  if (kind === 'round') {
    const xm = E.xmmMask & ROUND_SSE_XMM_MASK;
    if (xm) {
      E.xmmShadowSync(E.xsDirty & xm); E.xmmShadowSync64(E.xdDirty & xm);
      E.xsDirty &= ~xm; E.xdDirty &= ~xm;
    }
  }
}
/** Update Emitter's compile-time x87/XMM state after an inline FP kernel (`fabs`/`round`) took its fast path. */
function finishLibFp(E, lib) {
  const kind = lib.def.kind;
  if (kind !== 'round' && kind !== 'fabs') return;
  E.mmClean = false;
  if (kind === 'round') {
    const xm = E.xmmMask & ROUND_SSE_XMM_MASK;
    if (xm) { E.xsValid &= ~xm; E.xdValid &= ~xm; }
  }
  if (E.usesX87) {
    const k1 = (E.stShift - 1) & 7, k2 = (E.stShift - 2) & 7;
    const clob = (1 << k1) | (kind === 'round' ? (1 << k2) : 0);
    E.f32Mask &= ~clob; E.f32RawMask &= ~clob; E.g24Mask &= ~clob; E.rngMask &= ~clob;
    E.stShift = k1;
    E.stValid = (((E.stValid << 1) | (E.stValid >> 7)) & 0xff) | 1;
    E.tagSet |= 1 << k1; E.tagClr &= ~(1 << k1);
    E.c1Clear = true;
  }
}
/**
 * A kernel run inline (libInlineOf) at a call (`ret`: its return address) or an import stub's jump (`ret` null): the
 * slot still holding the entry and the kernel live there, else `slow` (as for an input off the kernel's path); then the
 * kernel, its instructions charged and its call counted (LIB_CALLS, which the kernel counts too: Jit.libFallback's share
 * of calls off its path). ESP is left as it is (a stub's return address still on the stack).
 */
function emitLibRun(E, lib, slow, ret) {
  const c = E.c, calls = LIB_CALLS + 4 * lib.index, L = LIB_INLINE_LOCALS, kind = lib.def.kind;
  const fp = kind === 'round' || kind === 'fabs';
  const xm = kind === 'round' ? (E.xmmMask & ROUND_SSE_XMM_MASK) : 0;
  c.i32(0).i32load(lib.slot).i32(lib.entry).ne().i32(0).i32load(LIB_LIVE + 4 * lib.index).i32(lib.entry).ne().or().hint(false).br_if(slow);
  if (xm) for (let r = 0; r < 8; r++) if (xm & (1 << r)) c.get(L_STATE).get(L_XMM0 + r).v128store(ST.XMM + 16 * r);
  const x87 = fp && E.usesX87 ? { k1: (E.stShift - 1) & 7, k2: (E.stShift - 2) & 7, st0: L_ST0, ftw: L_FTW, sw: E.swLocal ? L_SW : -1 } : null;
  emitLibInline(c, lib.def, slow, L, ret, lib.entry, x87);
  if (xm) for (let r = 0; r < 8; r++) if (xm & (1 << r)) c.get(L_STATE).v128load(ST.XMM + 16 * r).set(L_XMM0 + r);
  c.get(L_ICOUNT).get(L.N).sub().set(L_ICOUNT);
  c.i32(0).i32(0).i32load(calls).i32(1).add().i32store(calls);
  E.count(PF.libInline);
  E.stats.libInline = (E.stats.libInline ?? 0) + 1;
}

/**
 * Jump tables (opts.jumpTables): `jmp dword ptr [index*4 + table]`, the form compilers give a switch statement (and the
 * C runtime's memcpy / memset its unrolled tails), names its possible targets in a table of absolute addresses next to
 * the code. They are read at translation time — entries from the first, while they point within JTAB_SPAN of the jump
 * (a switch's cases are in its function), at most JTAB_MAX — and the distinct ones become successors of the block like
 * a branch's (cold ones left out by the heat as for any successor). The translation then compares the address actually
 * loaded with the entry the index selected when the region was translated: equal, an in-region transfer to that block;
 * anything else (an index past the entries read, a table rewritten since, a target outside the region) leaves the
 * region as before. Only where the jump goes changes, never what it loads: exact whatever the table holds.
 * Returns { reg, targets } (targets[i]: entry i) or null.
 */
const JTAB_MAX = 256, JTAB_SPAN = 0x10000, JTAB_TARGETS = 32;
function jumpTableOf(mem, insn) {
  if (insn.op !== OP.JMP || insn.opsize !== 4 || insn.adsize === 2 || insn.inlineApi) return null;
  const o = insn.ops[0];
  if (o.t !== OT.MEM || o.base >= 0 || o.index < 0 || o.scale !== 4 || o.seg === SEG.FS || o.seg === SEG.GS) return null;
  const table = o.disp >>> 0;
  if (table < 0x10000 || table >= THUNK_BASE - 4 * JTAB_MAX) return null;
  const targets = [], distinct = new Set();
  for (let i = 0; i < JTAB_MAX; i++) {
    const t = mem.read32(table + 4 * i) >>> 0;
    if (Math.abs(t - insn.addr) >= JTAB_SPAN) break;
    if (!distinct.has(t)) { if (distinct.size >= JTAB_TARGETS) break; distinct.add(t); }
    targets.push(t);
  }
  return targets.length ? { reg: o.index, targets } : null;
}
/** the distinct targets of a block ending in a jump table's JMP (insn.jtab), in table order */
const jtabTargets = (b) => { const j = b.term === TERM_INDIRECT ? b.insns[b.insns.length - 1].jtab : null; return j ? [...new Set(j.targets)] : []; };

// Lazy kinds whose CF / OF Emitter.pushCond computes inline (the same formulas as the flags helper); ZF, SF and PF
// come from the result for every kind. All of them now: with SHL's (the last bit shifted out, pushShlCarry) the run-time
// dispatch of a block reading flags it did not set (pushCondDynamic) has no flags helper call left.
const CF_INLINE = new Set([LZ.ADD, LZ.SUB, LZ.SUBR, LZ.LOGIC, LZ.INC, LZ.DEC, LZ.NEG, LZ.ADC, LZ.SBB, LZ.SHL, LZ.SHR, LZ.SAR, LZ.MUL, LZ.IMUL, LZ.SHLD, LZ.BSF]);
const OF_INLINE = CF_INLINE;
/** highest lazy kind (LZ.SUBR) */
const LZ_KINDS_MAX = Math.max(...Object.values(LZ));
/** Whether Emitter.pushCond computes condition `base` (cc >> 1) inline for lazy kind `kind` (no flags helper). */
function lazyCondInline(base, kind) {
  switch (base) {
    case 2: case 4: case 5: return true; // E, S, P: from the result
    case 1: case 3: return CF_INLINE.has(kind); // B, BE
    default: return OF_INLINE.has(kind); // O, L, LE
  }
}

// ---- arithmetic flags liveness within a block (FL_CF: CF, FL_REST: OF SF ZF AF PF). Instructions that write
// part of the flags (ROL/ROR, BT*, INC/DEC, CLC/STC) compute and preserve only what a later instruction of the
// block may still read; at the block end every flag is live (successors, exits). Unknown instructions read all.
// LZA_FREE: the lazy states of ADD, INC, DEC and NEG need no first operand — every flag follows from the result and the
// second operand (ADD: a = res - b, CF = res <u b; INC / DEC: L_LZB is the carry kept; NEG: a = -res), in the inline
// conditions here and in both flags helpers (runtime.js) — so those instructions write 0 to L_LZA (opts.lzaFree): the
// destination's old value (an `add esi, 4`, `inc ecx`, `add [edi], eax`'s loaded word) dies with the instruction instead
// of staying live, in a register or a spill slot, up to the next flag write or to every exit in between (the cold paths of
// the SMC checks after stores, of the x87 step exits...). The readers ignore L_LZA for those kinds whatever the option,
// so regions translated either way can pass each other their lazy state.
const FL_CF = 1, FL_REST = 2, FL_ALL = 3;
const FLAGS_NONE = new Set(['MOV', 'MOVZX', 'MOVSX', 'LEA', 'XCHG', 'BSWAP', 'NOT', 'PUSH', 'POP', 'PUSHA', 'POPA', 'ENTER', 'LEAVE', 'CBW', 'CWD',
  'NOP', 'PAUSE', 'CLD', 'STD', 'MOVS', 'STOS', 'LODS', 'XLAT', 'LFENCE', 'MFENCE', 'SFENCE', 'PREFETCH', 'CLFLUSH', 'WAIT', 'EMMS',
  'JMP'].map((n) => OP[n])); // (a jump neither reads nor writes them: what its targets read, see regionFlagsLiveness)
for (const [n, op] of Object.entries(OP)) {
  if (n.startsWith('F') && !['FCOMI', 'FCOMIP', 'FUCOMI', 'FUCOMIP', 'FCMOVCC'].includes(n)) FLAGS_NONE.add(op); // x87, FXSAVE/FXRSTOR
  else if (op > OP.EMMS && op < OP.INVALID && !['UCOMISS', 'UCOMISD', 'COMISS', 'COMISD'].includes(n)) FLAGS_NONE.add(op); // MMX / SSE data
}
const FLAGS_FULL = new Set(['ADD', 'SUB', 'CMP', 'AND', 'OR', 'XOR', 'TEST', 'NEG', 'MUL', 'IMUL', 'BSF', 'BSR', 'CMPXCHG', 'XADD', 'POPF',
  'FCOMI', 'FCOMIP', 'FUCOMI', 'FUCOMIP', 'UCOMISS', 'UCOMISD', 'COMISS', 'COMISD'].map((n) => OP[n]));
/** flags read by condition code cc */
const ccFlags = (cc) => { const b = cc >> 1; return b === 1 ? FL_CF : b === 3 ? FL_ALL : FL_REST; };
/** FLAGS_NONE / FLAGS_FULL by OP number: 1, 2 (asked many times per instruction of every block: liveness) */
const FLAGS_CLASS = new Uint8Array(1 + Math.max(...Object.values(OP)));
for (const op of FLAGS_NONE) FLAGS_CLASS[op] = 1;
for (const op of FLAGS_FULL) if (FLAGS_CLASS[op] === 0) FLAGS_CLASS[op] = 2;
/** flags live before `insn` given those live after it */
function flagsLiveBefore(insn, after) {
  const op = insn.op;
  const k = FLAGS_CLASS[op];
  if (k === 1) return after;
  if (k === 2) return 0;
  switch (op) {
    case OP.ADC: case OP.SBB: return FL_CF; // read CF, write all
    case OP.SHL: case OP.SHR: case OP.SAR: return shiftCountConst(insn) > 0 ? 0 : FL_ALL; // a CL count of 0 keeps them
    case OP.INC: case OP.DEC: return after & FL_CF; // CF preserved
    case OP.ROL: case OP.ROR: return shiftCountConst(insn) > 0 ? after & FL_REST : after; // CF (and OF) written
    case OP.BT: case OP.BTS: case OP.BTR: case OP.BTC: case OP.CLC: case OP.STC: case OP.SAHF: return after & FL_REST; // CF written
    case OP.CMC: case OP.RCL: case OP.RCR: return (after & FL_REST) | FL_CF;
    case OP.JCC: case OP.SETCC: case OP.CMOVCC: case OP.FCMOVCC: return after | ccFlags(insn.cc);
    default: return FL_ALL;
  }
}
/**
 * The instruction after the one being emitted, in its block, writes every arithmetic flag without reading any (CMP, TEST,
 * ADD, a shift by a constant...): the flags this one leaves are never observed — no exit of any kind lies between them
 * (the time-slice and SMC exits of a block are at its end and after stores, the next instruction's own exits after it
 * has written the flags or before it, where they are still dead) — unlike flagsLive(), which also holds across the stores
 * of later instructions, whose SMC exit might find code rewritten to read them.
 */
function nextOverwritesFlags(E, b) {
  const next = b?.insns[E.insnIdx];
  return !!next && flagsLiveBefore(next, FL_ALL) === 0;
}
/**
 * The successors the two dataflows below follow, two per block (by b.index): a block index, SUCC_OUTSIDE (a target
 * outside the region) or SUCC_NONE — none followed (call, return, indirect jump, exit) in the first entry, no second one.
 */
const SUCC_NONE = -1, SUCC_OUTSIDE = -2;
function regionSuccessors(blocks, byEip) {
  const succ = new Int32Array(2 * blocks.length).fill(SUCC_NONE);
  const at = (a) => { const t = byEip.get(a); return t ? t.index : SUCC_OUTSIDE; };
  for (const b of blocks) {
    const k = 2 * b.index, last = b.insns[b.insns.length - 1];
    switch (b.term) {
      case TERM_NONE: succ[k] = at(b.fallthrough); break;
      case TERM_JCC: case TERM_LOOP: succ[k] = at(last.ops[0].v); succ[k + 1] = at(b.fallthrough); break;
      case TERM_JMP: if (last.ops[0].t === OT.REL) succ[k] = at(last.ops[0].v); break;
      default: break;
    }
  }
  return succ;
}
/**
 * Flags live at the end of each block of a region (b.flagsOut), from the blocks it jumps to inside the region: the
 * union of what they read before writing it (backward dataflow to the least fixpoint). A successor outside the region
 * or unknown (indirect jumps, returns, calls — the callee or the code after its return may read them — exits) reads
 * them all. A block whose every successor overwrites the flags first (a JCC after an INC in the next block's CMP...)
 * no longer computes what its instructions would preserve (INC/DEC keeping CF: a flags helper call).
 * The flags at such a block end are then those a later instruction overwrites before any read: only an exception
 * raised in between (its CONTEXT) could see the difference, as within a block already.
 */
function regionFlagsLiveness(blocks, byEip, succ = regionSuccessors(blocks, byEip)) {
  const liveIn = new Uint8Array(blocks.length);
  const liveInOf = (b) => { let l = b.flagsOut; for (let i = b.insns.length - 1; i >= 0; i--) l = flagsLiveBefore(b.insns[i], l); return l; };
  for (const b of blocks) b.flagsOut = 0;
  for (let changed = true, rounds = 0; changed && rounds < 64; rounds++) {
    changed = false;
    for (let k = blocks.length - 1; k >= 0; k--) {
      const b = blocks[k], s0 = succ[2 * k], s1 = succ[2 * k + 1];
      let out = 0;
      if (s0 === SUCC_NONE) out = FL_ALL;
      else { out = s0 >= 0 ? liveIn[s0] : FL_ALL; if (s1 !== SUCC_NONE) out |= s1 >= 0 ? liveIn[s1] : FL_ALL; }
      b.flagsOut = out;
      const li = liveInOf(b);
      if (li !== liveIn[k]) { liveIn[k] = li; changed = true; }
    }
  }
  for (const b of blocks) b.flagsIn = liveIn[b.index]; // (flags read at the block's entry: its budget exits, see deadFlagsExit)
}

// ---- lazy flag state predicted at block entries. A block testing flags it did not set (a JCC right after the previous
// block's JCC, a DEC/INC keeping the CF of an earlier block) dispatches on the run-time lazy op (pushCondDynamic).
// When every in-region predecessor leaves the same lazy op (kind and size, known from its instructions), that op is
// the likely one: the dispatch first tests L_LZOP against it and evaluates the condition inline for it (a compare
// and a predictable branch instead of an indirect jump). A prediction only: other entries (dispatcher, chains,
// returns) and mispredictions take the full dispatch, so it never changes what is computed.
const LZ_OF_OP = new Map([[OP.ADD, LZ.ADD], [OP.SUB, LZ.SUB], [OP.CMP, LZ.SUB], [OP.AND, LZ.LOGIC], [OP.OR, LZ.LOGIC],
  [OP.XOR, LZ.LOGIC], [OP.TEST, LZ.LOGIC], [OP.INC, LZ.INC], [OP.DEC, LZ.DEC], [OP.NEG, LZ.NEG], [OP.ADC, LZ.ADC],
  [OP.SBB, LZ.SBB], [OP.SHL, LZ.SHL], [OP.SHR, LZ.SHR], [OP.SAR, LZ.SAR]]);
/** Instructions leaving the lazy flag state as it is (they neither write nor materialize the flags). */
const LZ_KEEP = new Set([...FLAGS_NONE, OP.JCC, OP.SETCC, OP.CMOVCC]);
/**
 * Lazy op (kind << 2 | size) after `insn` given the one before it (-1: unknown): the op its handler sets (a
 * shift by a constant count; by CL: unknown, the count may be 0), the same for LZ_KEEP, unknown for the others.
 */
function lzOpAfter(insn, before, lzaFree = false) {
  if (LZ_KEEP.has(insn.op)) return before;
  const kind = lzaFree && insn.op === OP.SUB ? LZ.SUBR : LZ_OF_OP.get(insn.op);
  if (kind === undefined) return -1;
  if (kind === LZ.SHL || kind === LZ.SHR || kind === LZ.SAR) { const n = shiftCountConst(insn); if (n === 0) return before; if (n < 0) return -1; }
  return (kind << 2) | SZLOG[insn.ops[0].size];
}
/**
 * b.lzPred for every block: the lazy op every in-region predecessor leaves (forward dataflow to a fixpoint), or
 * -1 (unknown: no in-region predecessor, predecessors disagreeing, a return site, the region entry).
 */
function regionLazyPrediction(blocks, byEip, lzaFree = false, succ = regionSuccessors(blocks, byEip)) {
  const n = blocks.length;
  // (predecessors as linked lists over the successor entries: first[t] the latest entry leading to block t, next[e])
  const first = new Int32Array(n).fill(-1), next = new Int32Array(2 * n);
  for (let e = 0; e < 2 * n; e++) { const t = succ[e]; if (t >= 0) { next[e] = first[t]; first[t] = e; } }
  const UNSET = -2; // (not reached yet: the identity of the meet)
  const lzIn = new Int32Array(n).fill(UNSET), lzOut = new Int32Array(n).fill(UNSET);
  // (a block leaves the op it was entered with — UNSET — or one of its own whatever that was: found in one walk)
  const sets = new Int32Array(n);
  for (const b of blocks) { let l = UNSET; for (const insn of b.insns) l = lzOpAfter(insn, l, lzaFree); sets[b.index] = l; }
  for (let changed = true, rounds = 0; changed && rounds < 64; rounds++) {
    changed = false;
    for (let k = 0; k < n; k++) {
      let l = first[k] >= 0 ? UNSET : -1; // (the region entry's own state is not predicted: entered once)
      for (let e = first[k]; e >= 0; e = next[e]) { const o = lzOut[e >> 1]; if (o === UNSET) continue; l = l === UNSET || l === o ? o : -1; }
      lzIn[k] = l;
      const o = sets[k] !== UNSET ? sets[k] : l;
      if (o !== lzOut[k]) { lzOut[k] = o; changed = true; }
    }
  }
  for (const b of blocks) b.lzPred = lzIn[b.index] >= 0 ? lzIn[b.index] : -1;
}

/**
 * Return sites a RET of the region may go back to without leaving it: per block ending in a RET (or in an import
 * stub's inline-API JMP, which returns like one), the return sites of the in-region direct calls whose callee reaches
 * that block — following the callee's own control flow from its entry (fallthroughs, direct jumps and branches, a
 * call continuing at its return site, a JMP to another function: a tail call, whose RET returns to the same callers).
 * A RET compares the address it pops with these sites only: a region making many calls (the C runtime's call-heavy
 * functions with their small helpers inlined) no longer compares every RET with every call site — above
 * MAX_RET_SITES sites in the region they were all dropped, and every return of an inlined helper then left the region
 * and chained back into it — and the region entry's own RET, which returns outside, compares nothing (unless the
 * region calls callees outside it: see below). Only a
 * filter: a return to a site not listed (a callee reached otherwise, a modified return address) leaves the region as
 * before, and comparing more sites would give the same results.
 * @returns {Array<number[] | null>} per block index
 */
function retSiteWalk(blocks, byEip) {
  const callers = new Map(); // callee entry block -> return sites of its calls
  const outside = []; // return sites of calls to callees outside the region
  for (const b of blocks) {
    if (b.term !== TERM_CALL || !byEip.has(b.fallthrough)) continue;
    const t = byEip.get(branchTarget(b.insns[b.insns.length - 1]));
    if (!t) { if (!outside.includes(b.fallthrough)) outside.push(b.fallthrough); continue; }
    let l = callers.get(t); if (!l) callers.set(t, l = []);
    if (!l.includes(b.fallthrough)) l.push(b.fallthrough);
  }
  const found = new Map(); // block ending a callee -> the return sites of the calls reaching it
  if (!callers.size) return { found, outside };
  const returns = (b) => { const l = b.insns[b.insns.length - 1]; return b.term === TERM_RET || (b.term === TERM_INDIRECT && (l.inlineApi || l.libInline) && l.op === OP.JMP); };
  // (b.index: still the address order, this walk's before any layout; `seen`: the walk a block was last met in)
  const seen = new Int32Array(blocks.length), stack = [];
  let walk = 0;
  const visit = (a) => { const t = byEip.get(a); if (t !== undefined && seen[t.index] !== walk) { seen[t.index] = walk; stack.push(t); } };
  for (const [entry, rs] of callers) {
    walk++; seen[entry.index] = walk; stack.push(entry);
    while (stack.length) {
      const b = stack.pop();
      if (returns(b)) { let l = found.get(b); if (l === undefined) found.set(b, l = []); for (const r of rs) if (!l.includes(r)) l.push(r); continue; }
      switch (b.term) {
        case TERM_NONE: case TERM_CALL: visit(b.fallthrough); break;
        case TERM_JCC: case TERM_LOOP: visit(b.insns[b.insns.length - 1].ops[0].v); visit(b.fallthrough); break;
        case TERM_JMP: visit(b.insns[b.insns.length - 1].ops[0].v); break;
        case TERM_INDIRECT: for (const a of jtabTargets(b)) visit(a); break; // (a jump table's cases: the function goes on there)
      }
    }
  }
  return { found, outside };
}
/** retSiteWalk's sites for the blocks in their present order (the limit on comparisons goes by it) */
function regionRetSites(blocks, { found, outside }, outsideSites = true) {
  const sites = blocks.map(() => null);
  if (!found.size && !(outsideSites && outside.length)) return sites; // (no call returns here: nothing to follow)
  for (const [b, l] of found) sites[b.index] = l.slice();
  const returns = (b) => { const l = b.insns[b.insns.length - 1]; return b.term === TERM_RET || (b.term === TERM_INDIRECT && (l.inlineApi || l.libInline) && l.op === OP.JMP); };
  // the RETs no in-region callee reaches (the region entry's function, a function the region was entered in the
  // middle of) may return to a call of a callee outside the region: a recursive function whose entry is another
  // region's (every level returns to the recursive call's site, in this region) — as the old region-wide list did
  if (outsideSites && outside.length) for (const b of blocks) if (returns(b) && !sites[b.index]) sites[b.index] = outside.slice();
  let budget = MAX_RET_COMPARES;
  for (let i = 0; i < sites.length; i++) {
    const l = sites[i]; if (!l) continue;
    l.sort((x, y) => x - y);
    if (l.length > MAX_RET_SITES) l.length = MAX_RET_SITES;
    if (l.length > budget) l.length = budget;
    budget -= l.length;
    if (!l.length) sites[i] = null;
  }
  return sites;
}

// ---- null-page checks of a block (Emitter.nullCheck). Accesses through the same base and index registers (and
// scale), unchanged between them, within 64 KiB of each other — the fields of one structure — share one check at the
// first of them, on the range of their displacements: [r+lo, r+hi] inside [NULL_PAGE_END, USER_END) means every one of
// them is. When it is not, the region is left before the first one; the interpreter executes it (faulting if it is itself outside), and
// the code after it is entered anew, its own accesses checked from there — so the fault is still raised at the first
// access that makes it, with the exact state.
/** Instructions writing general registers other than their register operands (or whose effects are not listed here). */
const NC_CLOBBER_ALL = new Set(['MUL', 'DIV', 'IDIV', 'IMUL', 'CMPXCHG', 'CMPXCHG8B', 'CBW', 'CWD', 'MOVS', 'CMPS', 'STOS',
  'LODS', 'SCAS', 'INS', 'OUTS', 'XLAT', 'PUSHA', 'POPA', 'ENTER', 'LEAVE', 'CPUID', 'RDTSC', 'RDPMC', 'RDMSR', 'LAHF', 'DAA',
  'DAS', 'AAA', 'AAS', 'AAM', 'AAD', 'SALC', 'IN', 'OUT', 'CALL', 'CALLF', 'JMP', 'JMPF', 'RET', 'RETF', 'LOOP', 'LOOPE',
  'LOOPNE', 'JECXZ', 'INT', 'INT3', 'INTO', 'IRET', 'SYSENTER', 'SYSEXIT', 'BOUND', 'INVALID', 'MOVCR', 'MOVDR', 'WRMSR',
  'MASKMOVQ', 'MASKMOVDQU'].map((n) => OP[n]));
const NC_SPAN = 0x10000;
/**
 * Plain stores — their memory operand written, nothing else changed — need no check before them: their self-modifying
 * code check after the store (Emitter.smcCheck) reads the page's SMC map byte, where the pages never mapped carry
 * SMC_NULL; its cold path then clears the bytes written (the null page stays zero, as nothing can have stored there) and
 * leaves the region before the instruction, for the interpreter to raise the fault. No cost on the hot path. Not exact
 * in two cases, as before these checks: a store to an address past 2 GiB ([null - 4], a register holding garbage) traps
 * in WebAssembly (an imprecise fault: the process ends), and a store straddling 0x10000 from below keeps its bytes from
 * 0x10000 on.
 */
const NC_STORE_SMC = new Set(['MOV', 'SETCC', 'MOVD', 'MOVQ', 'MOVUPS', 'MOVUPD', 'MOVSS', 'MOVSD', 'MOVLPS', 'MOVLPD', 'MOVHPS',
  'MOVHPD', 'MOVAPS', 'MOVAPD', 'MOVNTPS', 'MOVNTPD', 'MOVNTI', 'MOVNTQ', 'MOVNTDQ', 'MOVDQA', 'MOVDQU', 'STMXCSR', 'FNSTCW', 'FNSTSW',
  // (the x87 stores too: the pop of FSTP / FISTP / FISTTP, done before the check, is undone by Jit.run with the store)
  'FST', 'FSTP', 'FIST', 'FISTP', 'FISTTP'].map((n) => OP[n]));
/**
 * Read-modify-writes whose only other effect is the arithmetic flags, caught the same way when reads are not checked
 * (nullPage 'writes'): the region is left with the instruction's flags already in the lazy state, so the CONTEXT of the
 * access violation holds them instead of the flags before it (the address, the record and every register are exact).
 */
const NC_RMW_SMC = new Set(['ADD', 'OR', 'ADC', 'SBB', 'AND', 'SUB', 'XOR', 'NOT', 'NEG', 'INC', 'DEC', 'ROL', 'ROR', 'RCL',
  'RCR', 'SHL', 'SHR', 'SAR', 'SHLD', 'SHRD', 'BTS', 'BTR', 'BTC'].map((n) => OP[n]));
const NO_CHECKS = Object.freeze([]);
/** only an instruction with a memory operand has any check (nullChecks): most are told apart at once */
function hasMemOperand(insn) { return firstMemOperand(insn) !== null; }
function firstMemOperand(insn) { const ops = insn.ops; for (let j = 0; j < ops.length; j++) if (ops[j].t === OT.MEM) return ops[j]; return null; }
/**
 * The null-page checks of block `insns`: per instruction, null or a list of { k } (one operand: nullChecks entry) and
 * { g } (a group { key, o, lo, hi } of accesses through the same registers, checked as a range at its first access).
 */
function planNullChecks(insns, smc, mode) {
  let plan = null, groups = null; // (both made at the first check: most blocks have none)
  const add = (i, x) => { if (plan === null) plan = new Array(insns.length).fill(null); (plan[i] ??= []).push(x); };
  /** @type {Map<number, { key: number, o: any, lo: number, hi: number }> | null} groups */
  for (let i = 0; i < insns.length; i++) {
    const insn = insns[i], nc = HANDLERS[insn.op] && hasMemOperand(insn) ? insn.nchk || nullChecks(insn) : NO_CHECKS; // (no handler: the interpreter checks)
    for (let j = 0; j < nc.length; j++) { // (indexed: the lists are frozen or not by instruction, for-of over them is slow)
      const k = nc[j];
      if (!nullCheckApplies(k, mode)) continue;
      // (checked by the store's SMC check, see NC_STORE_SMC)
      if (smc && k.writes && (k.write ? NC_STORE_SMC.has(insn.op) : mode === 'writes' && NC_RMW_SMC.has(insn.op)) && !k.o.a16) continue;
      const o = k.o;
      if (!k.str && !o.a16 && (o.base >= 0 || o.index >= 0)) {
        const key = (o.base + 1) + 9 * (o.index + 1) + 81 * o.scale, d = o.disp | 0, g = (groups ??= new Map()).get(key);
        if (g && Math.max(g.hi, d) - Math.min(g.lo, d) < NC_SPAN) { g.lo = Math.min(g.lo, d); g.hi = Math.max(g.hi, d); continue; }
        const ng = { key, o, lo: d, hi: d };
        groups.set(key, ng);
        add(i, { g: ng });
      } else add(i, { k });
    }
    if (groups === null || !groups.size) continue;
    if (NC_CLOBBER_ALL.has(insn.op)) { groups.clear(); continue; }
    let w = 0;
    for (let ops = insn.ops, j = 0; j < ops.length; j++) { const o = ops[j]; if (o.t === OT.REG) w |= 1 << (o.size === 1 && o.r >= 4 ? o.r - 4 : o.r); }
    if (insn.op === OP.PUSH || insn.op === OP.POP || insn.op === OP.PUSHF || insn.op === OP.POPF) w |= 1 << 4;
    if (w) for (const [key, g] of groups) if ((g.o.base >= 0 && (w >> g.o.base) & 1) || (g.o.index >= 0 && (w >> g.o.index) & 1)) groups.delete(key);
  }
  return plan;
}

// ---- grouped self-modifying-code checks (opts.smcGroup). Stores of a block through the same base and index registers
// (and scale), unchanged between them, whose bytes all lie within one 4 KiB span — the fields of one structure written
// one after the other — share one check: at the first of them (the leader, after its store), on the span of the whole
// group, [r + lo, r + hiEnd). Every page holding translated code (or a watch, or never mapped) has its SMC map byte set,
// and the page before it SMC_NEXT: one byte read at r + lo tells that neither of the (at most) two pages of the span
// holds any, so the stores after it in the block need no check of their own. When it does, the cold path tests the
// leader's own store as before (its exit invalidates what it wrote), then the span: touching such a page, the region is
// left right after the leader — the rest of the block runs from a region entered there, its stores checked from there.
// Exact because nothing translates code while a region runs (translation happens at the dispatcher), so the pages
// clean after the leader stay clean until the block's last store; the registers are the same, so the stores land
// inside the span.
/** Stores whose ops[0] memory operand is written, checked after the store by Emitter.smcCheck through L_TA */
const SMC_GROUP_OPS = new Set([...NC_STORE_SMC, ...NC_RMW_SMC]);
const SMC_GROUP_SPAN = 0x1000;
/**
 * The grouped SMC checks of block `insns`: per instruction index, `lead` (the group checked at it) or `member` (its
 * check covered by the group's leader); groups of one store are left out.
 */
/** True when `insn` writes register 5 (EBP). */
function writesEbp(insn) {
  const op = insn.op;
  if (op === OP.LEAVE || op === OP.ENTER || op === OP.POPA || NC_CLOBBER_ALL.has(op) || !HANDLERS[op] || insn.inlineApi || insn.libInline) return true;
  if (op === OP.POP || op === OP.XCHG || op === OP.XADD) return insn.ops.some((o) => o.t === OT.REG && o.r === 5);
  const o0 = insn.ops[0];
  if (o0 && o0.t === OT.REG && o0.r === 5 && op !== OP.CMP && op !== OP.TEST && op !== OP.BT && op !== OP.PUSH) return true;
  return false;
}
/** True when `insn` is `mov ebp, esp` (32-bit frame pointer setup). */
function isMovEbpEsp(insn) {
  return insn.op === OP.MOV && insn.ops.length === 2 && insn.ops[0].t === OT.REG && insn.ops[0].r === 5 && insn.ops[0].size === 4
    && insn.ops[1].t === OT.REG && insn.ops[1].r === 4 && insn.ops[1].size === 4;
}

function planSmcGroups(insns, ebpIn = false) {
  /** @type {Map<number, { key: number, base: number, index: number, lo: number, hiEnd: number, lead: any, leadDisp: number, leadBytes: number, n: number, members: Map<any, number>, broken: boolean, done: boolean }>} */
  let open = null, lead = null, member = null; // (made at the first store: most blocks have none)
  let ebpStack = ebpIn;
  for (let i = 0; i < insns.length; i++) {
    const insn = insns[i], o = insn.ops[0];
    if (!HANDLERS[insn.op] || insn.inlineApi || insn.libInline) { open?.clear(); ebpStack = false; continue; }
    if (SMC_GROUP_OPS.has(insn.op) && o && o.t === OT.MEM && !o.str && !o.a16 && o.seg !== SEG.FS && o.seg !== SEG.GS &&
      !(o.base === 4 && o.index < 0) && !(ebpStack && o.base === 5 && o.index < 0 && (o.disp | 0) >= -0x4000 && (o.disp | 0) <= 0x4000) &&
      (o.size === 1 || o.size === 2 || o.size === 4 || o.size === 8 || o.size === 16) &&
      firstMemOperand(insn) === o) {
      const key = (o.base + 1) + 9 * (o.index + 1) + 81 * o.scale, d = o.disp | 0, g = (open ??= new Map()).get(key);
      if (g && Math.max(g.hiEnd, d + o.size) - Math.min(g.lo, d) <= SMC_GROUP_SPAN) {
        g.lo = Math.min(g.lo, d); g.hiEnd = Math.max(g.hiEnd, d + o.size); g.members.set(insn, o.size); g.n++;
        if (g.n === 2) (lead ??= new Map()).set(g.lead, g);
        (member ??= new Map()).set(insn, g);
      } else {
        const ng = { key, base: o.base, index: o.index, lo: d, hiEnd: d + o.size, lead: insn, leadDisp: d, leadBytes: o.size, n: 1, members: new Map(), broken: false, done: false };
        open.set(key, ng);
      }
    }
    if (isMovEbpEsp(insn)) ebpStack = true;
    else if (writesEbp(insn)) ebpStack = false;
    if (open === null || !open.size) continue;
    if (NC_CLOBBER_ALL.has(insn.op)) { open.clear(); continue; }
    let w = 0;
    for (let ops = insn.ops, j = 0; j < ops.length; j++) { const x = ops[j]; if (x.t === OT.REG) w |= 1 << (x.size === 1 && x.r >= 4 ? x.r - 4 : x.r); }
    if (insn.op === OP.PUSH || insn.op === OP.POP || insn.op === OP.PUSHF || insn.op === OP.POPF) w |= 1 << 4;
    if (w) for (const [key, g] of open) if ((g.base >= 0 && (w >> g.base) & 1) || (g.index >= 0 && (w >> g.index) & 1)) open.delete(key);
  }
  return lead !== null ? { lead, member } : null;
}

// ---- copy and fill loops (opts.loopBulk). A block that branches back to itself while a counter has not reached zero,
// moving one element per iteration — `mov dl, [ecx] ; mov [esi], dl ; inc esi ; inc ecx ; dec edi ; jne` (an LZ
// decompressor's literal and match copies), `mov [edi], eax ; add edi, 4 ; sub ecx, 1 ; jnz` (a fill) — runs most of
// its iterations at once at its top: memory.copy / memory.fill (the overlapping forward copy of a match — its source a
// few bytes behind its destination, which repeats a pattern — in doubling chunks), the registers advanced, the
// instructions charged. Only iterations that would have gone round again with budget left are taken at once: the last
// iteration (or the one the time slice ends after) runs as translated, which sets the flags, leaves the loop or checks
// the budget exactly as before. Anything the bulk form cannot reproduce exactly runs the iterations one by one: fewer
// than BULK_MIN to take, a destination page holding translated code, watched or never mapped (the stores' SMC exit),
// an address range leaving [64 KiB, USER_END) (a fault), a copy whose destination is less than one element ahead of its
// source (an element reading a part of the one before).
/** iterations taken at once at least (fewer: the loop as translated, its iterations then cost about as much) */
const BULK_MIN = 16;
/** iterations taken at once at most (byte ranges kept far below 2^31) */
const BULK_MAX = 1 << 24;
/**
 * The copy or fill loop block `b` is (see above), or null. Its body, symbolically executed from the registers' values at
 * the iteration's start: every register ends as an induction (its own start value plus a constant step), another
 * register's start value plus a constant (that register an induction or not written), a constant, or the element the
 * iteration loaded (the low byte / word, the rest unchanged); one store (at most one load before it) of an element of
 * 1, 2 or 4 bytes addressed by inductions stepping by that size; the last flag-setting instruction computes an
 * induction stepping by 1, 2 or 4 (minus a register not written), and JNE goes round while it is not zero.
 * Returns { n, size, load: { x, off } | null, store: { x, off }, fill: { x, off } | null, cond: { x, off, y, step },
 * regs: [[register, value]] } (value: { x, off } or { ld: true }), steps: per register.
 */
function bulkLoopOf(b) {
  const ins = b.insns, n = ins.length, last = ins[n - 1];
  if (b.term !== TERM_JCC || last.op !== OP.JCC || last.cc !== 5 || last.ops[0].t !== OT.REL || (last.ops[0].v >>> 0) !== b.eip || n < 3 || n > 12) return null;
  const val = Array.from({ length: 8 }, (_, r) => ({ x: r, off: 0 }));
  const aff = (v) => v.x !== undefined;
  /** the address of memory operand o: { x, off }, or null (an index, a segment base, a 16-bit address, a base not affine) */
  const addrOf = (o) => (o.t === OT.MEM && o.base >= 0 && o.index < 0 && !o.a16 && o.seg !== SEG.FS && o.seg !== SEG.GS && aff(val[o.base]) ? { x: val[o.base].x, off: (val[o.base].off + o.disp) | 0 } : null);
  let load = null, store = null, cond = null, size = 0;
  for (let i = 0; i < n - 1; i++) {
    const insn = ins[i], [a, s] = insn.ops;
    if (insn.adsize === 2 || insn.rep || insn.inlineApi || insn.libInline) return null;
    switch (insn.op) {
      case OP.NOP: break;
      case OP.MOV:
        if (a.t === OT.REG && s.t === OT.MEM) { // the load: the element, into a register whose upper part is unchanged
          const m = addrOf(s);
          if (load || store || !m || (a.size === 1 && a.r >= 4) || !(a.size === 4 || (val[a.r].x === a.r && val[a.r].off === 0))) return null;
          load = m; size = a.size; val[a.r] = { ld: true };
        } else if (a.t === OT.MEM && (s.t === OT.REG || s.t === OT.IMM)) { // the store: the element loaded, or a value
          const m = addrOf(a);
          if (store || !m || (load && a.size !== size) || (s.t === OT.REG && a.size === 1 && s.r >= 4)) return null;
          const v = s.t === OT.IMM ? { x: -1, off: s.v | 0 } : val[s.r];
          if (!!load !== !aff(v)) return null; // (a copy stores the element it loaded, a fill something else)
          store = { ...m, v }; size = a.size;
        } else if (a.t === OT.REG && a.size === 4 && s.t === OT.REG && s.size === 4 && aff(val[s.r])) val[a.r] = { ...val[s.r] };
        else if (a.t === OT.REG && a.size === 4 && s.t === OT.IMM) val[a.r] = { x: -1, off: s.v | 0 };
        else return null;
        break;
      case OP.LEA: { const m = addrOf(s); if (!m || a.size !== 4) return null; val[a.r] = m; break; }
      case OP.INC: case OP.DEC: case OP.ADD: case OP.SUB: {
        if (a.t !== OT.REG || a.size !== 4 || !aff(val[a.r]) || (s && s.t !== OT.IMM)) return null;
        const d = insn.op === OP.INC ? 1 : insn.op === OP.DEC ? -1 : insn.op === OP.ADD ? s.v | 0 : -(s.v | 0);
        val[a.r] = { x: val[a.r].x, off: (val[a.r].off + d) | 0 };
        cond = { x: val[a.r].x, off: val[a.r].off, y: -1 };
        break;
      }
      case OP.TEST: case OP.OR: case OP.AND:
        if (a.t !== OT.REG || s.t !== OT.REG || a.r !== s.r || a.size !== 4 || !aff(val[a.r])) return null;
        cond = { x: val[a.r].x, off: val[a.r].off, y: -1 };
        break;
      case OP.CMP:
        if (a.t !== OT.REG || a.size !== 4 || !aff(val[a.r])) return null;
        if (s.t === OT.IMM) cond = { x: val[a.r].x, off: (val[a.r].off - (s.v | 0)) | 0, y: -1 };
        else if (s.t === OT.REG && s.size === 4 && aff(val[s.r]) && val[s.r].x >= 0) cond = { x: val[a.r].x, off: (val[a.r].off - val[s.r].off) | 0, y: val[s.r].x };
        else return null;
        break;
      default: return null;
    }
  }
  if (!store || !cond || cond.x < 0 || !(size === 1 || size === 2 || size === 4)) return null;
  const steps = val.map((v, r) => (aff(v) && v.x === r ? v.off : null)); // (null: not an induction)
  const known = (x) => x === -1 || steps[x] !== null;
  if (steps[4] !== 0) return null; // (ESP left alone)
  const regs = [];
  for (let r = 0; r < 8; r++) {
    const v = val[r];
    if (aff(v) ? !known(v.x) : !load) return null;
    if (!aff(v) || v.x !== r || v.off !== 0) regs.push([r, v]);
  }
  const step = steps[cond.x];
  if (!(step === 1 || step === -1 || step === 2 || step === -2 || step === 4 || step === -4) || (cond.y >= 0 && steps[cond.y] !== 0)) return null;
  if (steps[store.x] !== size || (load && steps[load.x] !== size) || (!load && store.v.x >= 0 && steps[store.v.x] !== 0)) return null;
  return { n, size, load, store: { x: store.x, off: store.off }, fill: load ? null : store.v, cond: { ...cond, step }, regs, steps };
}

// ---- if-conversion. A conditional branch over one or two short arms that meet again (a triangle `jcc M ; x ; M:`, its
// mirror, or a diamond `jcc T ; x ; jmp M ; T: y ; M:`) whose instructions only compute registers and flags — and read
// memory — is translated without the branch: both arms are computed and every local they write is selected on the
// condition (a cmov per register and lazy flag value), then the code goes on at M. A data-dependent branch (comparisons
// of the elements of an array being sorted or searched: about half of them mispredicted) then costs a few selects
// instead of a pipeline flush. The arm not taken must have no effect: no stores, no exits, no interpreter fallbacks;
// its loads read guest address 0 instead of theirs (Emitter.spec, loadMem) — an address of the arm not taken may be
// anything (a null pointer the branch tests, an address beyond the guest memory, which would trap).
// A predictable branch costs nothing when predicted, while both arms and the selects always cost: only comparisons of
// data inside loops are converted (ifcvtDataCond) — not loop counters, a loop-invariant local on the stack, nor tests of
// a value against a constant (opts.ifcvt 'all': every candidate, for tests).
/** Instructions an if-converted arm may hold (their handlers write registers and the flag locals only, without exits). */
const IFCVT_OPS = new Set(['MOV', 'MOVZX', 'MOVSX', 'LEA', 'ADD', 'SUB', 'ADC', 'SBB', 'AND', 'OR', 'XOR', 'CMP', 'TEST', 'INC', 'DEC',
  'NEG', 'NOT', 'SHL', 'SHR', 'SAR', 'SETCC', 'CMOVCC', 'XCHG', 'CBW', 'CWD', 'BSWAP', 'NOP'].map((n) => OP[n]));
/** at most this many instructions per arm (a terminating JMP not counted) and in both arms */
const IFCVT_ARM_MAX = 3, IFCVT_TOTAL_MAX = 4;
/** The locals an arm instruction writes: its register destinations (L_REG+r) and, if it writes flags, the flag locals. */
function ifcvtWrites(insn, out) {
  const reg = (o) => { if (o && o.t === OT.REG) out.add(L_REG + (o.size === 1 && o.r >= 4 ? o.r - 4 : o.r)); };
  const op = insn.op;
  if (op !== OP.CMP && op !== OP.TEST) reg(insn.ops[0]);
  if (op === OP.XCHG) reg(insn.ops[1]);
  if (op === OP.CBW) out.add(L_REG);
  if (op === OP.CWD) { out.add(L_REG + 2); if (insn.opsize === 2) out.add(L_REG); }
  if (!FLAGS_NONE.has(op) && op !== OP.SETCC && op !== OP.CMOVCC && op !== OP.CBW && op !== OP.CWD && op !== OP.BSWAP) for (const l of op === OP.NEG ? [L_LZOP, L_LZRES, L_LZA] : [L_LZOP, L_LZRES, L_LZA, L_LZB]) out.add(l);
  // (a condition read with the lazy state unknown may materialize it: EFLAGS and the lazy op written)
  if (op === OP.SETCC || op === OP.CMOVCC || op === OP.ADC || op === OP.SBB || op === OP.INC || op === OP.DEC) for (const l of [L_EFLAGS, L_LZOP]) out.add(l);
}
/** Whether `insn` may be part of an if-converted arm. */
function ifcvtInsnOk(insn) {
  if (!IFCVT_OPS.has(insn.op) || !HANDLERS[insn.op] || insn.inlineApi || insn.rep || insn.lock) return false;
  for (let i = 0; i < insn.ops.length; i++) {
    const o = insn.ops[i];
    if (o.t === OT.REG || o.t === OT.IMM) continue;
    if (o.t === OT.MEM && (i > 0 || insn.op === OP.CMP || insn.op === OP.TEST)) continue; // (a load, or LEA's address)
    return false; // a store, a segment register, an x87/MMX/XMM operand
  }
  if (insn.op === OP.XCHG && (insn.ops[0].t !== OT.REG || insn.ops[1].t !== OT.REG)) return false;
  return true;
}
/**
 * Block `X` as an if-converted arm: { block, body (its instructions but a final JMP), succ (where it goes on) }, or null
 * when it does not qualify.
 */
function ifcvtArm(X) {
  if (!X || X.decodeError) return null;
  const last = X.insns[X.insns.length - 1];
  let body, succ;
  if (X.term === TERM_JMP && last.ops[0].t === OT.REL && last.opsize === 4) { body = X.insns.slice(0, -1); succ = last.ops[0].v; }
  else if (X.term === TERM_NONE) { body = X.insns; succ = X.fallthrough; }
  else return null;
  if (body.length > IFCVT_ARM_MAX || !body.every(ifcvtInsnOk)) return null;
  return { block: X, body, succ };
}
/** a memory operand read as data (not the stack, not LEA's address) */
const dataMem = (insn, o) => o.t === OT.MEM && insn.op !== OP.LEA && !(o.base === 4 || o.base === 5) && !(o.base < 0 && o.index < 0);
/**
 * Whether block A's final branch compares data (see the if-conversion comment above): the flags it reads were last
 * written in A by a CMP / SUB of two values (no immediate) reading memory other than the stack and absolute variables, or
 * a register holding such a value (data flows through the registers written in A) — the comparisons of a sort or a
 * search. A test of a value against a constant (an object's state, a null pointer) is usually predictable, and its
 * conversion makes the code wait for the load the branch would have speculated past (measured in play: guest time per
 * instruction +17% when every data test was converted).
 */
function ifcvtDataCond(A) {
  let regs = 0, flags = false, cmp2 = false;
  for (let i = 0; i < A.insns.length - 1; i++) {
    const insn = A.insns[i], op = insn.op;
    let reads = false;
    insn.ops.forEach((o, k) => {
      if (dataMem(insn, o)) reads = true;
      else if (o.t === OT.REG && (k > 0 || !(op === OP.MOV || op === OP.MOVZX || op === OP.MOVSX || op === OP.LEA)) && (regs & (1 << (o.size === 1 && o.r >= 4 ? o.r - 4 : o.r)))) reads = true;
      else if (o.t === OT.MEM && op === OP.LEA && ((o.base >= 0 && (regs & (1 << o.base))) || (o.index >= 0 && (regs & (1 << o.index))))) reads = true;
    });
    const d = insn.ops[0];
    if (d && d.t === OT.REG && op !== OP.CMP && op !== OP.TEST) { const r = d.size === 1 && d.r >= 4 ? d.r - 4 : d.r; if (reads) regs |= 1 << r; else if (d.size === 4) regs &= ~(1 << r); }
    if (!LZ_KEEP.has(op)) { flags = reads; cmp2 = (op === OP.CMP || op === OP.SUB) && insn.ops.every((o) => o.t === OT.REG || o.t === OT.MEM); }
  }
  return flags && cmp2;
}

/** Instructions that load the x87 control word (precision / rounding control). */
const FPU_MODE_WRITERS = new Set([OP.FLDCW, OP.FNINIT, OP.FLDENV, OP.FRSTOR, OP.FXRSTOR, OP.FNSAVE]);

/** Direct in-region branch target of a block's last instruction (JMP/JCC/LOOP/CALL rel), or -1. */
function branchTarget(insn) {
  const o = insn.ops[0];
  if (!o || o.t !== OT.REL) return -1;
  switch (insn.op) {
    case OP.JMP: case OP.JCC: case OP.LOOP: case OP.LOOPE: case OP.LOOPNE: case OP.JECXZ: return o.v;
    case OP.CALL: return insn.opsize === 2 ? o.v & 0xffff : o.v;
    default: return -1;
  }
}

/**
 * Block order of the emission (opts.layout): reverse postorder of a depth-first walk from the region entry, so that
 * every transfer that is not part of a cycle goes forward — a plain `br` to a later unit's label, where a backward
 * transfer outside a structured loop costs a budget check and the region's br_table dispatch (an indirect jump, and
 * at its loop header the moves of every live value into the places the header assigns them).
 * In address order, the return of an in-region callee placed after its caller, a block the compiler moved out of
 * line jumping back into its function, and calls to callees placed before the caller were such transfers. The walk
 * follows the in-region successors (fallthrough, branch targets, a call's callee and its return site, a RET's return
 * sites, see regionRetSites); a call's callee is visited last, so that its blocks follow the call (and its return
 * site follows them), and a conditional branch's fallthrough is visited last, so that it stays next to its block when
 * it can (a natural fallthrough: no branch at all). Blocks no walk reaches keep their address order at the end. Only
 * the order changes: every transfer is emitted as before (direct when forward, through the dispatch otherwise).
 * Returns the blocks with their new indices.
 */
function layoutBlocks(blocks, byEip, entry, walk) {
  const retSites = regionRetSites(blocks, walk);
  const succ = (b) => {
    const last = b.insns[b.insns.length - 1];
    switch (b.term) {
      case TERM_NONE: return [b.fallthrough];
      case TERM_JCC: case TERM_LOOP: return [last.ops[0].v, b.fallthrough];
      case TERM_JMP: return last.ops[0].t === OT.REL ? [last.ops[0].v] : [];
      case TERM_CALL: return [b.fallthrough, branchTarget(last)];
      case TERM_INDIRECT: if (last.jtab) return jtabTargets(b); // (a jump table's cases, see jumpTableOf) — else as RET:
      // falls through
      default: return retSites[b.index] ?? []; // (RET, an import stub's inline-API JMP: their local return sites)
    }
  };
  const seen = new Uint8Array(blocks.length), post = [];
  const start = byEip.get(entry) ?? blocks[0];
  // iterative DFS: [block, its successor blocks, next successor to visit]
  const stack = [[start, succ(start).map((a) => byEip.get(a)).filter(Boolean), 0]];
  seen[start.index] = 1;
  while (stack.length) {
    const top = stack[stack.length - 1];
    if (top[2] < top[1].length) {
      const t = top[1][top[2]++];
      if (!seen[t.index]) { seen[t.index] = 1; stack.push([t, succ(t).map((a) => byEip.get(a)).filter(Boolean), 0]); }
      continue;
    }
    post.push(top[0]);
    stack.pop();
  }
  const order = post.reverse();
  for (const b of blocks) if (!seen[b.index]) order.push(b);
  order.forEach((b, i) => { b.index = i; });
  return order;
}

/**
 * Control-flow layout of a region: the blocks (address order) grouped into a tree of units, each a single
 * block or a structured loop [first, last] spanning a back edge's target (its header) to its latest source,
 * whose children are units in turn. Loops are kept shortest first when they are disjoint from every loop
 * kept so far or, with `nest`, contain it; the back edges of the others go through a dispatcher. Nesting is
 * off by default (opts.nestLoops): measured 13% slower in the game (V8 on deep loop nests of large
 * functions, D044), although exact.
 * Returns the top-level units, the single-block unit of every block and, per block, the loops holding it
 * (outermost first).
 */
function planUnits(blocks, byEip, nest) {
  const n = blocks.length;
  const last = new Map(); // header index -> latest back-edge source
  for (const b of blocks) {
    const t = b.insns.length ? byEip.get(branchTarget(b.insns[b.insns.length - 1])) : null;
    if (t && t.index <= b.index) last.set(t.index, Math.max(last.get(t.index) ?? -1, b.index));
  }
  const kept = [];
  for (const [h, e] of [...last].sort((x, y) => (x[1] - x[0]) - (y[1] - y[0]))) {
    if (kept.every((k) => e < k.first || h > k.last || (nest && h <= k.first && k.last <= e))) kept.push({ first: h, last: e });
  }
  const blockUnit = new Array(n), pathOf = new Array(n);
  const build = (lo, hi, path) => {
    const units = [];
    for (let i = lo; i <= hi;) {
      let L = null; // the outermost kept loop starting here, other than the enclosing ones
      for (const k of kept) if (k.first === i && k.last <= hi && !path.some((u) => u.src === k) && (!L || k.last > L.last)) L = k;
      if (L) {
        const u = { loop: true, first: L.first, last: L.last, src: L, label: null, loopL: null, children: null };
        u.children = build(L.first, L.last, [...path, u]);
        units.push(u);
        i = L.last + 1;
      } else {
        const u = { loop: false, first: i, last: i, label: null };
        blockUnit[i] = u; pathOf[i] = path;
        units.push(u);
        i++;
      }
    }
    return units;
  };
  return { top: build(0, n - 1, []), blockUnit, pathOf };
}

// discoverRegion's decoded instructions by address: one open-addressing table kept from a discovery to the next (a Map
// per region was grown and rehashed from empty every time). Scratch only: emptied at the next discovery's start.
let decodedKeys = new Int32Array(1 << 12), decodedInsns = new Array(1 << 12).fill(null), decodedUsed = [];
const decodedClear = () => { for (let n = 0; n < decodedUsed.length; n++) decodedInsns[decodedUsed[n]] = null; decodedUsed.length = 0; };
/** the slot of address `a`: its instruction's, else the empty one where it goes */
function decodedSlot(a) {
  const mask = decodedInsns.length - 1;
  let k = (Math.imul(a, 0x9e3779b1) >>> 16) & mask;
  while (decodedInsns[k] !== null && decodedKeys[k] !== (a | 0)) k = (k + 1) & mask;
  return k;
}
function decodedAdd(k, a, insn) {
  decodedKeys[k] = a; decodedInsns[k] = insn; decodedUsed.push(k);
  if (2 * decodedUsed.length < decodedInsns.length) return;
  const old = decodedUsed.map((j) => decodedInsns[j]);
  decodedKeys = new Int32Array(2 * decodedKeys.length); decodedInsns = new Array(decodedKeys.length).fill(null); decodedUsed = [];
  for (const i of old) decodedAdd(decodedSlot(i.addr), i.addr, i);
}

/**
 * The bytes a discovery decoded (opts.codeLog), each instruction's read before it is decoded: `same` tells afterwards whether
 * the guest, running meanwhile on its own thread, still has them — a translation made from that discovery is then one of
 * the bytes there now (bg-translate.js keeps it under theirs).
 */
export class CodeLog {
  constructor() { this.at = new Uint32Array(4096); this.len = new Uint8Array(4096); this.w = new Uint32Array(4 * 4096); this.n = 0; }
  reset() { this.n = 0; return this; }
  /** the 16 bytes at `a`, about to be decoded; done(its length) once they are */
  read(mem, a) {
    if (this.n === this.at.length) for (const k of ['at', 'len', 'w']) { const v = new this[k].constructor(2 * this[k].length); v.set(this[k]); this[k] = v; }
    const o = 4 * this.n, dv = mem.dv, w = this.w; this.at[this.n] = a;
    if (a + 16 <= mem.size) { w[o] = dv.getUint32(a, true); w[o + 1] = dv.getUint32(a + 4, true); w[o + 2] = dv.getUint32(a + 8, true); w[o + 3] = dv.getUint32(a + 12, true); }
  }
  done(len) { this.len[this.n++] = len; }
  same(mem) {
    const dv = mem.dv, w = this.w;
    for (let i = 0; i < this.n; i++) {
      const a = this.at[i], o = 4 * i; if (a + 16 > mem.size) return false;
      for (let k = 0, left = this.len[i]; left > 0; k++, left -= 4) if (((dv.getUint32(a + 4 * k, true) ^ w[o + k]) & (left >= 4 ? -1 : (1 << 8 * left) - 1)) !== 0) return false;
    }
    return true;
  }
}

/**
 * Discover the blocks of a region.
 * @returns {{ blocks: Array<{eip:number, insns:any[], end:number, term:number, index:number}>, byEip: Map<number, any> }}
 */
export function discoverRegion(mem, entry, opts) {
  const boundaries = opts.boundaries ?? null;
  // (opts.callBounds, hotcode.js hotOwnCalls: direct call targets not taken into the region — the call leaves it)
  const callBounds = opts.callBounds ?? null;
  const ranges = opts.interpRanges ?? null; // (debugging: code left to the interpreter, never part of a region)
  const isBoundary = (a) => (boundaries && boundaries.has(a)) || (a >= THUNK_BASE && a < THUNK_END) || (ranges !== null && ranges.some(([lo, hi]) => a >= lo && a < hi));
  const leaders = new Set([entry]);
  const queue = [entry];
  decodedClear(); // eip -> insn (shared cache within this discovery: decodedSlot)
  let total = 0;
  const log = opts.codeLog ?? null;
  const MAX_BLOCKS = opts.maxBlocks ?? JIT_DEFAULTS.maxBlocks, MAX_INSNS = opts.maxInsns ?? JIT_DEFAULTS.maxInsns; // (region size limits)
  // (library kernels run inline: the kernels on, opts.libInline, not in tier 2's functions — see libInlineOf)
  const libOn = (opts.libInline ?? JIT_DEFAULTS.libInline) && !opts.t2 ? libKernelDefs(opts.libKernels ?? JIT_DEFAULTS.libKernels) : null;
  const dec = (a) => {
    let k = decodedSlot(a), i = decodedInsns[k];
    if (i === null) {
      if (log !== null) log.read(mem, a);
      i = decode(mem, a);
      if (log !== null) log.done(i.next - a);
      if (opts.inlineApi !== false) i.inlineApi = inlineApiOf(mem, i);
      if (libOn !== null && !i.inlineApi) i.libInline = libInlineOf(mem, i, libOn);
      decodedAdd(k, a, i);
    }
    return i;
  };
  const termOf = (insn) => ((insn.inlineApi || insn.libInline) && insn.op === OP.CALL ? TERM_NONE : termOfInsn(insn)); // (a call run inline does not end its block)
  // (a library linked into the program, run by a kernel — libkernels.js `linked` —: a direct call or jump to it leaves the
  // region, and finds the kernel through the hash table; its code taken into the caller's region never would)
  const linkedOn = opts.t2 ? null : linkedKernelDefs(opts.libKernels ?? JIT_DEFAULTS.libKernels);
  const toKernel = (t) => linkedOn !== null && matchLibKernel(mem.u8, t >>> 0, linkedOn) !== null;
  // opts.coldExits with a heat (opts.heat, see heat.js: get(address) = executions, VISITED for the learned / visited
  // ranges): a successor of a branch that ran at least opts.coldMin times is left out of the region when it never ran
  // itself — that edge becomes an exit (exact whatever the heat says: only the region's extent changes)
  const heat = (opts.coldExits ?? JIT_DEFAULTS.coldExits) && opts.heat ? opts.heat : null;
  const coldMin = opts.coldMin ?? JIT_DEFAULTS.coldMin;
  // opts.onlyBlocks (a Set of block addresses): the blocks of an earlier translation of this entry, whose extent and
  // numbering an x87-mode version must repeat (the heat may have grown since)
  const only = opts.onlyBlocks ?? null;
  // (opts.hotRatio, hotcode.js: with a heat of counts, also a successor that ran hotRatio times less than its branch)
  const ratio = heat !== null ? opts.hotRatio ?? JIT_DEFAULTS.hotRatio ?? 0 : 0;
  const cold = (from, t) => {
    if (only !== null) return !only.has(t);
    if (heat === null) return false;
    const n = heat.get(from) ?? 0;
    return n >= coldMin && (!heat.has(t) || (ratio > 0 && (heat.get(t) ?? 0) * ratio < n));
  };
  // (measurement, startbench --jit-sites: the successors left out for the region's size)
  const limited = globalThis.ORTHROS_SITE_PROF ? new Set() : null;
  const jtabs = !!(opts.jumpTables ?? JIT_DEFAULTS.jumpTables);
  // pass 1: find leaders
  let from = 0; // (the instruction the successors are of: one closure for the discovery, not one per instruction)
  const addLeader = (t) => { if (!isBoundary(t) && !leaders.has(t) && !cold(from, t)) { if (leaders.size < MAX_BLOCKS) { leaders.add(t); queue.push(t); } else limited?.add(t); } };
  for (let head = 0; head < queue.length && leaders.size <= MAX_BLOCKS && total < MAX_INSNS * 2;) {
    let a = queue[head++]; // (a cursor: shift() moved the whole queue each time)
    for (let n = 0; n < MAX_INSNS; n++) {
      if (isBoundary(a)) break;
      let insn;
      try { insn = dec(a); } catch { break; }
      total++;
      const term = termOf(insn);
      from = insn.addr;
      // (a library kernel's call run inline: its return site a block all the same — the ordinary call, taken until the
      // kernel is installed, returns there through the hash table instead of starting a region in the middle of a block)
      if (term === TERM_NONE) { a = insn.next; if (insn.libInline) addLeader(a); if (leaders.has(a)) break; continue; }
      if (term === TERM_JMP) { if (!toKernel(insn.ops[0].v)) addLeader(insn.ops[0].v); break; }
      if (term === TERM_JCC || term === TERM_LOOP) { addLeader(insn.ops[0].v); addLeader(insn.next); break; }
      if (term === TERM_CALL) { if (!callBounds?.has(insn.ops[0].v >>> 0) && !toKernel(insn.ops[0].v)) addLeader(insn.ops[0].v); addLeader(insn.next); break; }
      if (term === TERM_INDIRECT && jtabs) { // (a jump table's targets: see jumpTableOf)
        if (insn.jtab === undefined) insn.jtab = jumpTableOf(mem, insn);
        if (insn.jtab) for (const t of new Set(insn.jtab.targets)) addLeader(t);
        break;
      }
      if (term === TERM_INDIRECT || term === TERM_RET || term === TERM_EXIT) { if (term !== TERM_RET && term !== TERM_INDIRECT) addLeader(insn.next); break; }
      break;
    }
  }
  // pass 2: decode blocks up to the next leader / terminator
  const sorted = queue.sort((x, y) => x - y); // (the queue holds each leader once: sorted in place, no copy of the set)
  const blocks = [];
  const byEip = new Map();
  let count = 0;
  for (const eip of sorted) {
    const b = { eip, insns: [], end: eip, term: TERM_NONE, index: blocks.length, fallthrough: 0 };
    let a = eip;
    for (;;) {
      if (a !== eip && (leaders.has(a) || isBoundary(a))) { b.term = TERM_NONE; b.fallthrough = a; break; }
      let insn;
      try { insn = dec(a); } catch (e) { b.term = TERM_EXIT; b.decodeError = e; b.fallthrough = a; break; }
      b.insns.push(insn);
      count++;
      const term = termOf(insn);
      a = insn.next;
      if (term !== TERM_NONE) { b.term = term; b.fallthrough = a; break; }
      if (count > MAX_INSNS * 2) { b.fallthrough = a; break; }
    }
    b.end = a;
    if (b.insns.length === 0 && b.term === TERM_NONE) continue; // empty (boundary) block
    blocks.push(b);
    byEip.set(eip, b);
  }
  return { blocks, byEip, limited };
}

/** the type and import sections, identical in every region module, are encoded once */
const REGION_HEADER = [{}, {}]; // (per memory kind: unshared, shared)
const regionTemplate = [null, null];
/** one emission buffer reused by every translation (grown once instead of from 4 KB per region) */
let scratchCode = null;

/**
 * A translated body moved to table index `fnIdx`: the only place a body depends on its index is the offset of the
 * load of its next x87-mode version's slot (JIT_ALT_BASE + 4 * fnIdx, at `altAt`: always a 5-byte LEB, the slot
 * addresses being >= 2^28), rewritten in place. `altAt` < 0: nothing to do. Returns `code`.
 */
export function patchAltSlot(code, altAt, fnIdx) {
  if (altAt < 0) return code;
  if (!(fnIdx >= 0 && fnIdx < JIT_ALT_SLOTS) || code[altAt - 2] !== 0x28) throw new Error('patchAltSlot: not an alt slot load');
  let v = (JIT_ALT_BASE + 4 * fnIdx) >>> 0;
  for (let i = 0; i < 5; i++) { code[altAt + i] = (v & 0x7f) | (i < 4 ? 0x80 : 0); v >>>= 7; }
  return code;
}

/**
 * A translated body whose visit flags (opts.visit) move to other addresses: `sites` pairs [body offset, flag address]
 * (the offsets of stats.visitSites; the stores' 5-byte offset LEBs rewritten in place). Returns `code`.
 */
export function patchVisitSlots(code, sites) {
  for (const [at, addr] of sites) {
    if (code[at - 2] !== 0x3a || !(addr >= BLOCK_COUNTS_BASE && addr < BLOCK_COUNTS_BASE + 4 * BLOCK_COUNTS_SLOTS)) throw new Error('patchVisitSlots: not a visit flag store');
    let v = addr >>> 0;
    for (let i = 0; i < 5; i++) { code[at + i] = (v & 0x7f) | (i < 4 ? 0x80 : 0); v >>>= 7; }
  }
  return code;
}

/**
 * Emit a complete region module. Returns { bytes, blocks } where blocks[i] = { eip, index }.
 * `found`: the caller's own discoverRegion(mem, entry, opts) just done, not translated from yet (not done twice).
 */
export function translateRegion(mem, entry, opts = {}, found = null) {
  const em = new Emitter(mem, opts);
  return em.run(entry, found);
}

// ---- x87 entry shifts. Inside a block the x87 handlers only move a static shift (Emitter.stShift); where the block
// is left the shift is materialized: the 8 stack locals rotated, the tag word rotated, L_TOP adjusted. A C-runtime
// math routine entered with its argument pushed (fld ; jcc to the SSE2 code) or pushing its result before a jump
// to a common epilogue (fld ; jmp L ; ... L: fstp) paid one such rotation on every in-region branch: 8 f64 moves of
// loop-carried locals (tools/bench/crtmath-bench.mjs: 4 of them per element of an SSE2 sin). A block may instead be
// entered with a non-zero shift, its planned entry shift: an in-region transfer (fallthrough, branch, dispatch
// through L_BLK) rotates only by the difference between its shift and the target's plan, nothing when they agree.
// A region entry (dispatcher, chain, return) finds the x87 state in the state block: the prologue loads the locals
// for the entry block's plan directly (x87EntryTop: L_TOP = TOP - plan, the loads relative to it), so that no
// rotation merges into the blocks' loop-carried values. The plan only chooses where rotations happen: any plan is
// exact, so it is computed before the emission from the instructions' usual stack effects (x87StackEffect): a
// handler doing otherwise (an interpreter fallback of an operand form, a push depending on the operand) only costs
// the rotations the plan meant to avoid.
/** x87 instructions pushing (-1: the shift decreases) or popping (+1, +2) the stack, for x87EntryPlan. */
const X87_STACK = new Map([
  ...['FLD', 'FILD', 'FBLD', 'FLD1', 'FLDL2T', 'FLDL2E', 'FLDPI', 'FLDLG2', 'FLDLN2', 'FLDZ', 'FXTRACT', 'FPTAN', 'FSINCOS',
    'FDECSTP'].map((k) => [OP[k], -1]),
  ...['FSTP', 'FISTP', 'FISTTP', 'FBSTP', 'FCOMP', 'FICOMP', 'FUCOMP', 'FCOMIP', 'FUCOMIP', 'FADDP', 'FMULP', 'FSUBP', 'FSUBRP',
    'FDIVP', 'FDIVRP', 'FPATAN', 'FYL2X', 'FYL2XP1', 'FINCSTP'].map((k) => [OP[k], 1]),
  [OP.FCOMPP, 2], [OP.FUCOMPP, 2],
]);
/** Instructions whose handler leaves the stack normalized (shift 0: TOP reloaded or re-based). */
const X87_NORMALIZING = new Set(['FLDENV', 'FNSTENV', 'FRSTOR', 'FNSAVE', 'FNINIT', 'FXSAVE', 'FXRSTOR', 'EMMS'].map((k) => OP[k]));
/**
 * Usual effect of `insn` on the static shift: a change (-1 push, +1/+2 pops, 0), or null when its translation
 * normalizes the stack (interpreter fallbacks, state loads / saves, MMX instructions re-basing it on TOP = 0).
 */
function x87StackEffect(insn) {
  if (!HANDLERS[insn.op] || X87_NORMALIZING.has(insn.op)) return null;
  const d = X87_STACK.get(insn.op);
  if (d !== undefined) return d;
  return touchesFpu(insn) && !FPU_OPS.has(insn.op) ? null : 0; // (an MMX operand: TOP = 0)
}
/**
 * Planned x87 entry shift per block (null when all are 0): the value every in-region transfer into the block
 * leaves, from the blocks' stack effects (a transfer's shift: its block's entry shift plus the effects before it, or
 * from the last normalizing instruction); 0 for the blocks entered from outside on every visit (the region entry —
 * whose entries then skip the prologue's plan lookup —, return sites), without in-region predecessor, or whose
 * transfers disagree.
 */
function x87EntryPlan(blocks, byEip, entryIdx) {
  const n = blocks.length, edges = [];
  for (const b of blocks) {
    let shift = 0, abs = false;
    for (const insn of b.insns) {
      const d = x87StackEffect(insn);
      if (d === null) { shift = 0; abs = true; } else shift = (shift + d) & 7;
    }
    const last = b.insns[b.insns.length - 1];
    const succ = [];
    if (b.term === TERM_NONE || b.term === TERM_JCC || b.term === TERM_LOOP) succ.push(b.fallthrough);
    if (last && b.term !== TERM_NONE && branchTarget(last) >= 0) succ.push(branchTarget(last));
    for (const a of succ) { const t = byEip.get(a); if (t) edges.push({ src: b.index, tgt: t.index, shift, abs }); }
  }
  if (!edges.some((e) => e.shift !== 0)) return null;
  // forward dataflow to a fixpoint, optimistic like regionLazyPrediction: UNSET (no computable incoming transfer
  // yet: a loop header before its back edge is known) is the identity of the meet, disagreeing values meet to 0
  // for good (BAD). Monotone (UNSET -> a value -> BAD), so it ends
  const UNSET = -1, BAD = -2;
  const plan = new Int8Array(n).fill(BAD);
  for (const e of edges) plan[e.tgt] = UNSET;
  plan[entryIdx] = BAD;
  for (const b of blocks) if (b.term === TERM_CALL && byEip.has(b.fallthrough)) plan[byEip.get(b.fallthrough).index] = BAD;
  const at = (k) => (plan[k] < 0 ? 0 : plan[k]);
  for (let changed = true, rounds = 0; changed && rounds < 64; rounds++) {
    changed = false;
    for (const e of edges) {
      const t = e.tgt;
      if (plan[t] === BAD) continue;
      if (!e.abs && plan[e.src] === UNSET) continue; // (its source's shift not known yet)
      const v = e.abs ? e.shift : (at(e.src) + e.shift) & 7;
      if (plan[t] === v) continue;
      plan[t] = plan[t] === UNSET ? v : BAD;
      changed = true;
    }
  }
  for (let k = 0; k < n; k++) plan[k] = at(k);
  return plan.some((p) => p !== 0) ? plan : null;
}

/** the locals a region's body declares (Code.compactLocals; null: all of them); a body that lost them on its way here is no module */
function localsOf(code) { if (code.locals === undefined) throw new Error('a region body without its locals'); return code.locals ?? LOCAL_TYPES; }
/** Assemble region function bodies into one module exporting r0..rN (same imports for all regions). */
export function buildRegionModule(codes, names = null, shared = false) {
  const key = shared ? 1 : 0; // (the memory import declares whether the guest memory is shared between workers)
  if (!regionTemplate[key]) {
    const t = new ModuleBuilder(REGION_HEADER[key]);
    if (t.type(REGION_PARAMS, REGION_RESULTS) !== REGION_TYPE) throw new Error('region type must be type 0');
    t.importMemory('env', 'memory', 32768, 32768, shared);
    t.importTable('env', 'table', 1024, undefined); // shared funcref table (chained tail calls)
    t.importFunc('env', 'flags', [T.i32, T.i32, T.i32, T.i32, T.i32], [T.i32]);
    t.importFunc('env', 'round24', [T.f64, T.i32], [T.f64]);
    t.importFunc('env', 'fallback', [T.i32], [T.i32]);
    for (const [name, params, results] of MATH_KERNELS) t.importFunc('env', name, params, results);
    if (t.importFunc('env', 'chain', REGION_PARAMS, REGION_RESULTS) !== IMP_CHAIN) throw new Error('chain import index mismatch');
    if (t.importFunc('env', 'fastApi', [T.i32, T.i32, T.i32], [T.i32]) !== IMP_FASTAPI) throw new Error('fastApi import index mismatch');
    regionTemplate[key] = t;
  }
  const m = regionTemplate[key].fork();
  codes.forEach((code, i) => { const f = m.func(REGION_PARAMS, REGION_RESULTS, localsOf(code), { buf: code, len: code.length, hints: code.hints }, names?.[i] ?? 'r' + i); m.exportFunc('r' + i, f); });
  return m.build();
}

// ---- tier 2 (tier2.js): guest functions translated once into one module, calling each other with WASM calls
/** results of a tier-2 function (Emitter.pushT2Results): tV, t2, eax..edi, EFLAGS, the lazy flags, the budget */
export const T2_RESULTS = Object.freeze(Array(16).fill(T.i32));
/**
 * (measurement, ORTHROS_TIER2_COUNT=1) tier-2 counters, u32 at T2_PROF + 4 * k: region-signature entries; their exits as
 * a jump, a RET, an exit code, an interpreter fault; WASM calls made; calls returning elsewhere than their site (an exit
 * unwinding them); tail calls made
 */
export const T2_PROF = JIT_SCRATCH_BASE + 0xa0000 + 0x8040, T2_PROF_NAMES = ['entries', 'exitJump', 'exitRet', 'exitCode', 'exitFault', 'calls', 'callsLeft', 'tails']; // (+64: an i64, the guest instructions run in tier 2)
const t2Count = (c, k) => { if (globalThis.process?.env?.ORTHROS_TIER2_COUNT) c.i32(0).i32(0).i32load(T2_PROF + 4 * k).i32(1).add().i32store(T2_PROF + 4 * k); };
/** WASM function index of the first function a tier-2 module defines (after the region imports) */
export const T2_FIRST_FUNC = IMP_FASTAPI + 1;
/**
 * A tier-2 function: the region translator's code for `entry` restricted to the blocks of `onlyBlocks`, its calls and
 * jumps to the other tier-2 functions (`t2.calls`) made WASM calls. Returns translateRegion's result.
 */
export function translateT2(mem, entry, opts) {
  const em = new Emitter(mem, opts);
  const out = em.run(entry);
  if (out.blocks.find((b) => b.eip === entry)?.index !== 0) throw new Error(`tier 2: entry ${entry.toString(16)} is not the first block`);
  return out;
}
/**
 * The region-signature entry of tier-2 function `fn` (a WASM function index): the dispatcher and chained exits enter
 * it at a block; it calls the function and leaves as a region does with what the function returned (chained to the
 * next region when it can). It resets the nesting depth (`depth`): nothing of tier 2 is below it on the WASM stack.
 */
export function emitT2Entry(mem, fn, depth, opts) {
  const E = new Emitter(mem, { ...opts, t2: null });
  const c = E.c;
  E.usesX87 = false; E.xmmMask = 0; E.prof = false;
  c.i32(0).gset(depth);
  t2Count(c, 0);
  for (let i = 0; i < L_FIRST_DECLARED; i++) c.get(i);
  c.get(L_ICOUNT).set(L_T4); // (the budget at entry: the guest instructions run in tier 2, counted below)
  c.call(fn);
  E.popT2Results();
  if (globalThis.process?.env?.ORTHROS_TIER2_COUNT) {
    c.i32(0).i32(0).i64load(T2_PROF + 64).get(L_T4).get(L_ICOUNT).sub().extend_s().i64add().i64store(T2_PROF + 64); // (which way it left: -1 -> 1, -2 -> 2, -3 -> 4, codes -> 3)
    c.get(L_T2).i32(0).lt_s(); const i = c.if_(); c.i32(4).i32(0).get(L_T2).sub().get(L_T2).i32(-3).eq().select().i32(2).shl().i32(T2_PROF).add().set(L_TA); c.get(L_TA).get(L_TA).i32load(0).i32(1).add().i32store(0); c.else_(); t2Count(c, 3); c.end(); void i;
  }
  c.get(L_T2).i32(-3).eq();
  { const i = c.hint(false).if_(); c.i32(0).return_(); c.end(); void i; } // (an interpreter fault: the state block holds it all)
  c.get(L_T2).i32(-2).eq();
  { const i = c.if_(); c.i32(-1).set(L_T2); c.end(); void i; }
  c.get(L_T2).i32(-1).eq();
  { const i = c.hint(true).if_(); if (E.chain) E.emitChain(false); c.end(); void i; }
  c.get(L_STATE).get(L_ICOUNT).i32store(ST.ICOUNT);
  E.flushRegs();
  c.get(L_STATE).get(L_TV).i32store(ST.EIP);
  c.get(L_T2).i32(-1).ne();
  { const i = c.if_(); c.get(L_STATE).get(L_T2).i32store(ST.EXIT); c.end(); void i; }
  c.get(L_TV).i32(0).get(L_T2).i32(-1).eq().select();
  return c.finish();
}
/** A tier-2 module: the functions (`fns`: code bytes) then the entries (`entries`), exported e0..eN; global 0 the depth. */
export function buildT2Module(fns, fnNames, entries, entryNames, shared = false) {
  const m = new ModuleBuilder();
  if (m.type(REGION_PARAMS, REGION_RESULTS) !== REGION_TYPE) throw new Error('region type must be type 0');
  m.importMemory('env', 'memory', 32768, 32768, shared);
  m.importTable('env', 'table', 1024, undefined);
  m.importFunc('env', 'flags', [T.i32, T.i32, T.i32, T.i32, T.i32], [T.i32]);
  m.importFunc('env', 'round24', [T.f64, T.i32], [T.f64]);
  m.importFunc('env', 'fallback', [T.i32], [T.i32]);
  for (const [name, params, results] of MATH_KERNELS) m.importFunc('env', name, params, results);
  if (m.importFunc('env', 'chain', REGION_PARAMS, REGION_RESULTS) !== IMP_CHAIN) throw new Error('chain import index mismatch');
  if (m.importFunc('env', 'fastApi', [T.i32, T.i32, T.i32], [T.i32]) !== IMP_FASTAPI) throw new Error('fastApi import index mismatch');
  if (m.global(T.i32, true, 0) !== 0) throw new Error('tier 2: depth global');
  fns.forEach((code, i) => { if (m.func(REGION_PARAMS, T2_RESULTS, localsOf(code), { buf: code, len: code.length, hints: code.hints }, 't2_' + fnNames[i]) !== T2_FIRST_FUNC + i) throw new Error('tier 2: function index'); });
  entries.forEach((code, i) => { const f = m.func(REGION_PARAMS, REGION_RESULTS, LOCAL_TYPES, { buf: code, len: code.length, hints: code.hints }, 'w2_' + entryNames[i]); m.exportFunc('e' + i, f); });
  return m.build();
}

/**
 * Measurement (startbench --jit-sites: globalThis.ORTHROS_SITE_PROF, Node only, not with block counters): the region
 * exit sites — indirect calls and jumps, returns leaving their region, static exits (to a successor left out for the
 * region's size: exitLim; of a call: ...Call) — count their executions, last target and target changes in three u32
 * counter slots (allocBlockCounters) per site address and kind, shared by the regions holding the site.
 * SITE_PROF: [guest address (static exits: the target), kind, slot address].
 */
export const SITE_PROF = [];
const SITE_SLOTS = new WeakMap(); // guest memory -> (kind:address -> slot address): the slots are allocated in that memory
/** Transition counters of profiling translations (opts.profile), ST.PROF + 4 * index. */
export const JIT_PROF = ['forward', 'backward', 'fallthrough', 'ret', 'indirect', 'exit', 'chainSelf', 'chainOther', 'dispatch', 'retLocal', 'flagsNull', 'flagsStatic', 'flagsEager', 'flagsSlowArm', 'chainFromX87',
  // (from here on in ST.PROF2) the dispatches by kind: a forward transfer into a loop elsewhere than at its header, a
  // backward transfer to a block of the innermost loop holding both ends other than its header, a backward transfer
  // no structured loop holds (the region dispatcher), and the local returns among the latter
  'unused15', 'dispatchFwdLoop', 'dispatchBackLoop', 'dispatchBackTop', 'dispatchRetTop',
  // null-page checks run (Emitter.nullCheck)
  'nullCheck',
  // x87 arithmetic (translate-x87.js arith): operations run on the 24-bit float / double paths, their entries into the
  // cold path (a result the hot tests sent aside), and the calls of the cold-path kernels (fpmath-x87cold.js)
  'x87Arith', 'x87ColdEntry', 'x87ColdCall',
  // jump tables (opts.jumpTables): the jumps that stayed in their region (the others count as `indirect`)
  'jtabLocal',
  // grouped SMC checks (opts.smcGroup): regions left after a group's leader whose span touched a flagged page
  'smcGroupExit',
  // indirect calls and jumps to an API thunk whose fast path ran from the region (opts.apiInline)
  'apiInline',
  // 24-bit precision truncating (translate-x87.js roundTowardZero24): arithmetic run, results on the 24-bit grid (the
  // exactness test), those of the arithmetic on bounded narrow values (roundTowardZeroBounded); FST m32 under a static
  // directed 24-bit mode of a value not known to be a float
  'x87DirArith', 'x87DirGrid', 'x87DirBounded', 'x87DirSt32',
  // library kernels run inline (opts.libInline, libInlineOf): the calls that took the kernel's path
  'libInline'];
/** state block offset of profiling counter k */
export const profOffset = (k) => (k < 16 ? ST.PROF + 4 * k : ST.PROF2 + 4 * (k - 16));
const PF = Object.fromEntries(JIT_PROF.map((k, i) => [k, i]));
/** profiling translations: flags helper calls per x86 opcode (u32 per OP value) */
export const PROF_OPS_BASE = JIT_SCRATCH_BASE + 0xa0000;
/** offset from PROF_OPS_BASE of the unchained-transition counters (thunk, stop, budget, miss) */
export const NOCHAIN_PROF = 0x8000;
/**
 * n consecutive block execution counters (BLOCK_COUNTS_BASE), zeroed: the address of the first, or -1 once the area is
 * full. The bump index lives in guest memory (word 0), so that the background translator, which shares it, allocates
 * from the same area (atomically when the memory is shared).
 */
export function allocBlockCounters(mem, n) {
  const i32 = mem.i32, w = BLOCK_COUNTS_BASE >>> 2;
  const shared = typeof SharedArrayBuffer !== 'undefined' && i32.buffer instanceof SharedArrayBuffer;
  // (once full the index no longer advances: requests after that would otherwise keep adding to it until it wrapped
  // and handed out addresses outside the area — fill() with a negative start counts from the end of guest memory)
  const now = shared ? Atomics.load(i32, w) : i32[w];
  if (!(n > 0) || now < 0 || now + 1 + n > BLOCK_COUNTS_SLOTS) return -1;
  const at = (shared ? Atomics.add(i32, w, n) : (i32[w] += n) - n) || 0;
  const first = at + 1; // (slot 0 is the bump index)
  if (at < 0 || first + n > BLOCK_COUNTS_SLOTS) return -1;
  i32.fill(0, w + first, w + first + n);
  return BLOCK_COUNTS_BASE + 4 * first;
}

/**
 * Visit flags by block address (opts.visit): the byte of a block, allocated on first use from the counter area in
 * chunks of VISIT_CHUNK bytes (allocBlockCounters), -1 once the area is full.
 */
const VISIT_CHUNK = 4096;
export class VisitSlots {
  constructor() { this.map = new Map(); this.next = 0; this.end = 0; this.full = false; }
  get(mem, eip) {
    let a = this.map.get(eip);
    if (a !== undefined) return a;
    if (this.next >= this.end) {
      if (this.full) return -1;
      const base = allocBlockCounters(mem, VISIT_CHUNK >> 2);
      if (base < 0) { this.full = true; return -1; }
      this.next = base; this.end = base + VISIT_CHUNK;
    }
    a = this.next++;
    this.map.set(eip, a);
    return a;
  }
}

/**
 * Execution counters by block address (tier2.js's profile window, opts.countSlots): one u32 per address shared by the
 * regions holding a block (per-region counters overflow the counter area with the copies), from the counter area in
 * chunks; -1 once it is full.
 */
export class CountSlots {
  constructor() { this.map = new Map(); this.next = 0; this.end = 0; this.full = false; }
  get(mem, eip) {
    let a = this.map.get(eip);
    if (a !== undefined) return a;
    if (this.next >= this.end) {
      if (this.full) return -1;
      const base = allocBlockCounters(mem, VISIT_CHUNK >> 2);
      if (base < 0) { this.full = true; return -1; }
      this.next = base; this.end = base + VISIT_CHUNK;
    }
    a = this.next; this.next += 4;
    this.map.set(eip, a);
    return a;
  }
}

class Emitter {
  constructor(mem, opts) {
    this.mem = mem;
    this.opts = opts;
    this.altAt = -1; // (offset in the body of the alt slot load's address, see patchAltSlot)
    this.c = scratchCode ??= new Code(1 << 16);
    this.c.reset();
    this.lz = null;
    this.xsValid = this.xsDirty = 0; this.xsOK = false; // XMM lane-0 shadows (see xmmShadowSync)
    this.xdValid = this.xdDirty = 0; this.xdOK = false; // (f64 shadows, see xmmShadowSync64)
    this.fcmp = null;
    this.smc = opts.smc !== false;
    this.logicRes = !!(opts.logicRes ?? JIT_DEFAULTS.logicRes); // (see binArith)
    // (hotcode.js, measurement: guest conditional branches hinted from the heat's counts, see branchHint)
    this.hotHints = !!(opts.hotHints ?? JIT_DEFAULTS.hotHints) && !!opts.heat;
    this.hotHintRatio = opts.hotHintRatio ?? JIT_DEFAULTS.hotHintRatio ?? 32;
    this.lzaFree = !!(opts.lzaFree ?? JIT_DEFAULTS.lzaFree); // (see LZA_FREE)
    this.lzaSub = this.lzaFree && !!(opts.lzaSub ?? JIT_DEFAULTS.lzaSub); // (SUB as SUBR: see LZA_FREE)
    this.memarg = !!(opts.memarg ?? JIT_DEFAULTS.memarg); // (displacements in the memarg offset: see foldDisp)
    this.ifcvt = opts.ifcvt ?? JIT_DEFAULTS.ifcvt; // (see ifcvtPlan: true, 'all' or false)
    this.spec = 0; // emitting an if-converted arm: its loads read address 0 unless the arm is the path taken (see loadMem)
    this.ncPlan = null; // null-page checks of the block being emitted (planNullChecks)
    this.flagsBuf = new Uint8Array(64); // (flagsAfter's)
    this.smcGroup = (opts.smcGroup ?? JIT_DEFAULTS.smcGroup) && this.smc && !opts.t2; // (see planSmcGroups)
    this.smcEbp = (opts.smcEbp ?? JIT_DEFAULTS.smcEbp) && this.smc; // (skip SMC checks on proven stack-frame [ebp+disp] stores)
    this.ebpStack = false;
    this.smcPlan = null; // grouped SMC checks of the block being emitted (planSmcGroups)
    this.apiInline = (opts.apiInline ?? JIT_DEFAULTS.apiInline) && !opts.t2; // (see emitFastThunk)
    this.loopBulk = !!(opts.loopBulk ?? JIT_DEFAULTS.loopBulk) && !opts.t2; // (copy and fill loops: see bulkLoopOf)
    this.bulkLoop = null; // (the copy or fill loop block being emitted: { idx, label } of its inner loop, see emitBlock)
    this.specCheck = false; // (the arm instruction being emitted has a memory operand to check: see nullCheck)
    // MMX (opts.mmxTopOnce): once an MM access of the block has re-based the x87 stack on TOP = 0 and set every tag,
    // the block's next MM accesses skip it while no x87 instruction or interpreter fallback ran in between (mmClean)
    this.mmxTopOnce = opts.mmxTopOnce ?? JIT_DEFAULTS.mmxTopOnce;
    this.mmClean = false;
    this.nullPage = opts.nullPage ?? JIT_DEFAULTS.nullPage; // accesses to the first 64 KiB fault (see nullCheck)
    this.x87 = opts.x87 !== false;
    this.chain = opts.chain !== false;
    // tier-2 function (tier2.js, opts.tier2): { calls: guest entry -> WASM function index of the tier-2 functions of the
    // module, depth: the global counting nested calls, maxDepth } — calls to them are WASM calls, every exit returns
    this.t2 = opts.t2 ?? null;
    this.chainStub = !!(opts.chainStub ?? JIT_DEFAULTS.chainStub); // (see the jump exit in run)
    // region calls nested as WASM calls (see nestCall): needs chaining and the shared exit tail; not in tier 2 nor in
    // profiling translations (their exits count chains by kind)
    // static exits chained with their target's table index as a constant of the code (see linkOf): shared exit tail only
    this.link = !!(opts.linkExits ?? JIT_DEFAULTS.linkExits) && this.chain && !this.t2 && !opts.profile && !this.chainStub && !!(opts.exitShare ?? JIT_DEFAULTS.exitShare);
    this.nest = !!(opts.nestCalls ?? JIT_DEFAULTS.nestCalls) && this.chain && !this.t2 && !opts.profile && !this.chainStub && !!(opts.exitShare ?? JIT_DEFAULTS.exitShare);
    this.swLocal = !!(opts.swLocal ?? JIT_DEFAULTS.swLocal); // (the x87 status word in a local: see L_SW)
    this.prof = !!opts.profile; // count block transitions by kind (ST.PROF); opts.fnIdx tells self-chains apart
    // x87 mode the region is specialized for (opts.fpcAssume, null: tested at run time): the precision/rounding control
    // (cw & 0xf00) in fpcAssume, and with X87_MODE_TOP set, the stack top at the region's entry in topAssume (see
    // x87ModeOf: every TOP-relative address of the x87 stack cache becomes a constant)
    const mode = opts.fpcAssume ?? null;
    this.fpcAssume = mode === null ? null : mode & 0xf00;
    this.topAssume = mode !== null && (mode & X87_MODE_TOP) && (opts.x87Top ?? JIT_DEFAULTS.x87Top) ? mode & 7 : null;
    // x87 arithmetic's cold paths: 'call' — a call to the runtime's kernels (fpmath-x87cold.js) on the hinted-unlikely
    // path; 'inline' — the same code emitted in every instruction (the earlier translation, for measurement)
    this.x87Cold = opts.x87Cold ?? JIT_DEFAULTS.x87Cold;
    // exits rotate the x87 stack locals to shift 0 like in-region transfers (the earlier exits, for measurement): see
    // x87ExitState
    this.x87ExitRotate = !!(opts.x87ExitRotate ?? JIT_DEFAULTS.x87ExitRotate);
    // directed 24-bit rounding cuts an f64 result's significand with a vector AND (the value stays in its XMM register)
    // instead of a round trip through a general register (false: the earlier code, for measurement): see
    // translate-x87.js pushCut24
    this.x87VecMask = !!(opts.x87VecMask ?? JIT_DEFAULTS.x87VecMask);
    // truncating 24-bit arithmetic on narrow values whose exponent bounds are known skips the exponent test (see
    // translate-x87.js rngOf, roundTowardZeroBounded)
    this.x87Bounds = !!(opts.x87Bounds ?? JIT_DEFAULTS.x87Bounds);
    // fast x87 arithmetic: native WASM f64/f32 without 24-bit grid / TwoSum / NaN-payload emulation (FISTP/FRNDINT remain exact)
    this.x87Fast = !!(opts.x87Fast ?? JIT_DEFAULTS.x87Fast);
    // only the x87 stack registers the region's code touches are loaded at its entry (and after fallbacks) and written
    // back at its exits: see x87LiveSites
    this.x87Live = !!(opts.x87Live ?? JIT_DEFAULTS.x87Live);
    /** byte ranges [start, end, register] of the per-register loads and stores of the x87 stack cache (x87LiveSites) */
    this.x87Sites = [];
    this.stats = { native: 0, fallback: 0, x87Planned: 0, ifcvt: 0 }; // (x87Planned: blocks entered with a planned x87 shift; ifcvt: if-converted branches)
    /** planned x87 shift at each block's entry (x87EntryPlan), null: every block entered at shift 0 */
    this.x87Plan = null;
    this.stShift = 0;
    this.f32Mask = this.f32RawMask = this.g24Mask = this.rngMask = 0; // (per block, see emitBlock)
  }

  run(entry, found = null) {
    let { blocks, byEip, limited } = found ?? discoverRegion(this.mem, entry, this.opts);
    this.limited = limited; // (measurement: see siteProf)
    if (!blocks.length) throw new Error(`no code at ${entry.toString(16)}`);
    this.discovered = blocks; // (address order)
    this.layout = this.opts.layout ?? JIT_DEFAULTS.layout;
    const retWalk = retSiteWalk(blocks, byEip);
    if (this.layout) blocks = layoutBlocks(blocks, byEip, entry, retWalk);
    this.blocks = blocks;
    this.byEip = byEip;
    const succ = regionSuccessors(blocks, byEip);
    if (this.opts.flagsAcrossBlocks !== false) regionFlagsLiveness(blocks, byEip, succ);
    if (this.opts.lazyPredict !== false) regionLazyPrediction(blocks, byEip, this.lzaSub, succ);
    /** x87 region: the register stack, tag word and precision control live in locals (L_ST0..) */
    // (one pass over the instructions: does the region touch the x87 stack, which XMM registers, the FS base — an
    // FS-segment operand, or an API run inline: its TEB fields)
    let usesX87 = false, usesFs = false, xmmMask = 0;
    for (let i = 0; i < blocks.length; i++) {
      const insns = blocks[i].insns;
      for (let j = 0; j < insns.length; j++) {
        const insn = insns[j], ops = insn.ops;
        if (insn.inlineApi || insn.seg === SEG.FS) usesFs = true;
        if (FPU_OPS.has(insn.op)) usesX87 = true;
        for (let k = 0; k < ops.length; k++) {
          const o = ops[k];
          if (o.t === OT.XMM) xmmMask |= 1 << (o.r & 7); else if (o.t === OT.MM) usesX87 = true;
          if (o.seg === SEG.FS) usesFs = true;
        }
      }
    }
    this.usesX87 = usesX87;
    if (!this.usesX87) this.fpcAssume = this.topAssume = null; // (nothing to specialize; L_FPC is not even loaded)
    this.x87EntryIdx = byEip.get(entry)?.index ?? 0; // (see x87EntryTop)
    if (this.usesX87 && this.opts.x87EntryShifts !== false) this.x87Plan = x87EntryPlan(blocks, byEip, this.x87EntryIdx);
    this.stats.x87Planned = this.x87Plan ? this.x87Plan.reduce((k, p) => k + (p !== 0), 0) : 0;
    // profiling translations (opts.blockCounts): a u32 counter per block, incremented at the block's entry (every path
    // into a block passes there: fallthrough, branch, dispatch, chain) — which blocks of a hot region the time goes to
    this.counterBase = this.opts.blockCounts ? allocBlockCounters(this.mem, blocks.length) : -1;
    this.stats.counters = this.counterBase;
    // visit flags (opts.visit, not with counters): a byte per block not known to have run (opts.heat), set to 1 at the
    // block's entry; Jit.harvestVisits collects them into the heat (see heat.js). stats.visits: [eip, end, flag address]
    // One flag per block address (opts.visitSlots, shared by the translations of a thread: the regions holding a block
    // set the same byte), from the counter area in chunks (allocVisitFlag).
    this.visitAt = null;
    if ((this.opts.visit ?? JIT_DEFAULTS.visit) && this.counterBase < 0) {
      const heat = this.opts.heat ?? null, slots = this.opts.visitSlots ?? new VisitSlots();
      const visits = [];
      for (const b of blocks) {
        if (heat && heat.has(b.eip)) continue;
        const a = slots.get(this.mem, b.eip); if (a < 0) { this.stats.visitsCut = true; break; } // (the area is full)
        (this.visitAt ??= new Int32Array(blocks.length).fill(-1))[b.index] = a;
        visits.push([b.eip, b.end, a]);
      }
      if (visits.length) this.stats.visits = visits;
    }
    // XMM registers named by the region's instructions live in v128 locals between entry and the exits (the state
    // block is written at exits, chains and around interpreter fallbacks): scalar SSE results no longer go through
    // memory, where an 8-byte store followed by a 16-byte load of the same register defeats store forwarding.
    // Registers only reached implicitly (FXSAVE/FXRSTOR, interpreter fallbacks) stay in the state block.
    this.xmmMask = xmmMask;
    const c = this.c;
    // registers/flags arrive as parameters; only the x87 TOP cache is loaded from the state block
    // (plus the whole x87 stack in x87 regions)
    // the FS base (TEB) only in regions reading it: an FS-segment operand, an API run inline (its TEB fields)
    this.usesFs = usesFs;
    if (this.usesFs) c.get(L_STATE).i32load(ST.FS_BASE).set(L_FS);
    if (this.usesX87 && this.x87Live) c.track(L_ST0, 8); // (which stack locals the body touches: x87LiveSites)
    // (the truncation mask of translate-x87.js pushCut24, built once: TurboFan keeps it in a register or a spill slot
    // instead of rebuilding the constant at every arithmetic instruction)
    if (this.usesX87 && this.x87VecMask && this.fpcAssume === 0xc00) c.v128const(CUT24_BYTES).set(L_CUT24);
    if (this.usesX87) { // (TOP: x87 regions only, the others never change it)
      c.get(L_STATE).i32load8u(ST.FPU_TOP).set(L_TOP); this.x87EntryTop();
      // (specialized for the stack top: the stack is loaded once the guard below has made L_TOP a constant)
      if (this.topAssume === null) this.loadX87(); else this.loadX87Fpc();
    }
    this.loadXmm(); // (before any exit path: they write the cached registers back)
    this.exitCodeL = c.block();
    this.exitJmpL = c.block();
    if (this.fpcAssume !== null) {
      // specialized for one x87 mode: entered under another one, tail-call the next version of this region (the
      // same blocks translated for another mode, JIT_ALT_BASE slot of this table index) with the parameters as
      // received, or leave (EIP is the entry's, stored by the dispatcher / chain) for the JIT to add a version
      // (EXIT_ARG: the mode met, see x87ModeOf). The stack top compared is the region's (L_TOP once x87EntryTop has
      // taken the entered block's planned shift off)
      c.get(L_FPC).i32(this.fpcAssume).ne();
      if (this.topAssume !== null) c.get(L_TOP).i32(this.topAssume).ne().or();
      const i = c.hint(false).if_();
      const fnIdx = this.opts.fnIdx ?? -1;
      if (this.chain && fnIdx >= 0 && fnIdx < JIT_ALT_SLOTS) {
        c.i32(0); this.altAt = c.len + 2; c.i32load(JIT_ALT_BASE + 4 * fnIdx).tee(L_T2); // (altAt: the 5-byte offset LEB, see patchAltSlot)
        const alt = c.if_();
        for (let k = 0; k < L_FIRST_DECLARED; k++) c.get(k);
        c.get(L_T2).i32(1).sub().return_call_indirect(REGION_TYPE, 0);
        c.end(); void alt;
      }
      c.get(L_STATE).get(L_FPC).get(L_TOP).or().i32(X87_MODE_TOP).or().i32store(ST.EXIT_ARG);
      // (an entry block planned with a non-zero x87 shift loaded the stack for it, a region specialized for the stack
      // top has not loaded it yet: (re)loaded at shift 0 for the exit, which writes it back)
      if (this.x87Plan || this.topAssume !== null) { c.get(L_STATE).i32load8u(ST.FPU_TOP).set(L_TOP); this.loadX87(); }
      // (a tier-2 function: under another mode it leaves at its entry for tier 1 to take it — its entries leave the hash
      // table, see Jit.run EXIT_T2MODE; it is entered at its entry by WASM calls, by the dispatcher at any block: the
      // mode is tested whatever the block)
      if (this.t2) c.i32(entry).get(L_STATE).i32load(ST.EIP).get(L_BLK).eqz().select().set(L_TV).i32(EXIT_T2MODE).set(L_T2).br(this.exitCodeL); // (block 0: a call; else ST.EIP, the dispatcher's / a chain's)
      else c.get(L_STATE).i32load(ST.EIP).set(L_TV).i32(EXIT_FPUMODE).set(L_T2).br(this.exitCodeL);
      c.end(); void i;
      if (this.topAssume !== null) { c.i32(this.topAssume).set(L_TOP); this.loadX87Tags(); this.loadX87Regs(); }
    }
    // (a loop only when some transfer goes back through the dispatcher: see the end of the region)
    this.dispatchAt = c.len; this.dispatchUsed = false;
    this.dispatchL = c.loop();
    const def = c.block();
    // one label per unit: the last unit's is outermost, the first's innermost, so that the u-th
    // `end` closes labels[u] and unit u's code follows it; a forward branch to the first block of a
    // later unit is a plain `br` to that unit's label
    const { top, blockUnit, pathOf } = planUnits(blocks, byEip, !!this.opts.nestLoops);
    this.blockUnit = blockUnit;
    this.pathOf = pathOf;
    // per RET block, the return sites of the region's direct calls it may return to: a RET to one of them stays in the
    // region (see HANDLERS[OP.RET])
    // (a tier-2 function: its calls to other functions are WASM calls, a RET never returns to their sites locally)
    this.retSitesOf = regionRetSites(blocks, retWalk, !this.t2);
    // top level: the region's dispatcher (entries, unstructured edges) routes a block to its top-level unit
    this.emitUnits(top, () => this.dispatchAmong(top, 0, blocks.length - 1, null, def));
    c.end(); // def (L_BLK = -1 is the compileHere/warmFunc probe: return 0 cleanly; any other out-of-range block traps)
    if (this.t2) c.unreachable();
    else { c.get(L_BLK).i32(-1).eq(); const ok = c.if_(); c.i32(0).return_(); c.end(); void ok; c.unreachable(); }
    c.end(); // dispatch loop
    // no transfer went back through the dispatcher (every backward one stays in a structured loop): its loop is a block
    // (the same control flow — nothing branches to its start —, but TurboFan aligns a loop header, checks the stack
    // there and merges every live value into it: code run at each entry of the region)
    if (!this.dispatchUsed && (this.opts.dispatchBlock ?? JIT_DEFAULTS.dispatchBlock)) { if (c.buf[this.dispatchAt] !== 0x03) throw new Error('dispatch loop not found'); c.buf[this.dispatchAt] = 0x02; this.stats.dispatchBlock = 1; }
    c.end(); // exitJmpL: jump exit (tV = target eip)
    if (this.t2) {
      // tier-2 function (tier2.js): every exit returns to its WASM caller with the x87 / XMM caches written back —
      // (tV, t2: -1 a jump to tV, -2 a RET to tV, >= 0 an exit code; the registers, lazy flags and budget)
      c.i32(-1).set(L_T2);
      c.end(); // exitCodeL
      this.flushFpu(true); this.flushXmm();
      this.pushT2Results();
    } else if (this.opts.exitShare ?? JIT_DEFAULTS.exitShare) {
      // one exit tail for both kinds: the x87 / XMM caches and the registers written back by one copy of the code
      // (the flushes were emitted once per kind, three times for the x87 stack: the chained path, the jump exit's
      // and the code exit's — ~200 operations of an x87 region's epilogue); a jump exit tries the chain first
      c.i32(-1).set(L_T2); // (a jump exit: no exit code — code exits set L_T2 >= 0)
      c.end(); // exitCodeL: every exit (tV = eip or jump target, t2 = exit code, -1 for a jump)
      this.flushFpu(true); this.flushXmm();
      c.get(L_T2).i32(-1).eq();
      const jmp = c.hint(true).if_();
      if (this.chain && this.chainStub && !this.prof) {
        c.get(L_TV);
        for (let i = L_STATE; i <= L_ICOUNT; i++) c.get(i);
        c.return_call(IMP_CHAIN);
      } else if (this.nest) {
        // a jump to the return site of the innermost region call nested as a WASM call (nestCall), budget left: back to
        // that caller (a WASM return, the state block written below), which goes on at its return site
        const back = c.block();
        c.get(L_STATE).i32load(ST.NEST_DEPTH).tee(L_T3).i32(2).shl().get(L_STATE).add().i32load(ST.NEST_STACK - 4).get(L_TV).eq();
        c.get(L_T3).i32(0).ne().and().get(L_ICOUNT).i32(0).gt_s().and();
        { const i = c.if_(); c.get(L_STATE).get(L_T3).i32(1).sub().i32store(ST.NEST_DEPTH); c.br(back); c.end(); void i; }
        this.emitChain(false);
        c.end(); // back
      } else if (this.chain) this.emitChain(false); // (falls through when the target is not chained)
      c.end(); void jmp;
      c.get(L_STATE).get(L_ICOUNT).i32store(ST.ICOUNT);
      this.flushRegs();
      c.get(L_STATE).get(L_TV).i32store(ST.EIP);
      c.get(L_T2).i32(-1).ne();
      const code = c.if_(); c.get(L_STATE).get(L_T2).i32store(ST.EXIT); c.end(); void code;
      c.get(L_TV).i32(0).get(L_T2).i32(-1).eq().select(); // (the next EIP for a jump, 0: the code in the state block)
    } else {
      // (measurement: exitShare off, the earlier separate tails)
      if (this.chain && this.chainStub && !this.prof) {
        // (opts.chainStub: the x87 / XMM caches written back here, the rest of the exit — chained or not — in the
        // runtime's shared chain function, tail-called with the target in place of the block)
        this.flushFpu(true); this.flushXmm();
        c.get(L_TV);
        for (let i = L_STATE; i <= L_ICOUNT; i++) c.get(i);
        c.return_call(IMP_CHAIN);
      } else {
        if (this.chain) this.emitChain(); // (the budget travels as a parameter)
        c.get(L_STATE).get(L_ICOUNT).i32store(ST.ICOUNT);
        this.flushAll(true);
        c.get(L_STATE).get(L_TV).i32store(ST.EIP);
        c.get(L_TV).return_();
      }
      c.end(); // exitCodeL: exit with code (tV = eip, t2 = code)
      c.get(L_STATE).get(L_ICOUNT).i32store(ST.ICOUNT);
      this.flushAll(true);
      c.get(L_STATE).get(L_TV).i32store(ST.EIP);
      c.get(L_STATE).get(L_T2).i32store(ST.EXIT);
      c.i32(0);
    }
    if (this.usesX87 && this.x87Live) this.x87LiveSites();
    if (this.opts.leanLocals ?? JIT_DEFAULTS.leanLocals) c.compactLocals(L_FIRST_DECLARED, LOCAL_TYPES);
    // module
    // the function body is kept so several regions can later be packed into one module (see Jit.consolidate)
    this.stats.calls = c.callsTo ? c.callsTo.slice() : null; // [import, guest op] of every call (a call anywhere costs spills in the whole function)
    // (in address order whatever the layout: callers compare the blocks of translations of the same code)
    // (this.discovered is still that order: the layout made its own array)
    const out = this.discovered.map((b) => ({ eip: b.eip, index: b.index, end: b.end }));
    // (deps in address order, as code-cache.js inlineDeps over a discovery pass gives them)
    return { code: c.finish(), blocks: out, stats: this.stats, usesX87: this.usesX87, fpcAssume: this.fpcAssume === null || this.topAssume === null ? this.fpcAssume : this.fpcAssume | X87_MODE_TOP | this.topAssume, altAt: this.altAt, deps: inlineDeps(this.discovered) };
  }

  /**
   * Emit sibling units: one label per unit, the last unit's outermost, so that the k-th `end` closes the
   * label of unit k and its code follows (a forward branch to the start of a later sibling is a `br` to its
   * label); `prologue` runs inside all the labels, before the first unit's code. A loop unit is a WASM loop
   * whose prologue dispatches among its blocks (loopPrologue).
   */
  emitUnits(units, prologue) {
    const c = this.c, blocks = this.blocks;
    for (let k = units.length - 1; k >= 0; k--) units[k].label = c.block();
    prologue();
    for (const u of units) {
      c.end(); // u.label: the unit's code follows
      if (!u.loop) { this.emitBlock(blocks[u.first], u.first + 1 < blocks.length ? blocks[u.first + 1] : null); continue; }
      this.stats.loops = (this.stats.loops ?? 0) + 1;
      u.loopL = c.loop();
      this.emitUnits(u.children, () => this.loopPrologue(u));
      c.end(); // loop
    }
  }
  /**
   * Loop head: entered normally (fallthrough, forward branch to the header, back edge to the header) L_BLK
   * is -1 and control goes to the header; a dispatch into the loop (L_BLK = a block of the loop, set just
   * before the branch) is routed to the child holding it (see dispatchAmong).
   */
  loopPrologue(u) {
    const c = this.c;
    const normal = c.block();
    c.get(L_BLK).i32(0).lt_s().hint(true).br_if(normal);
    this.dispatchAmong(u.children, u.first, u.last, u, normal);
    c.end(); // normal: the header follows
  }
  /**
   * br_table on L_BLK (blocks first..last) to the sibling `units` holding them (children of loop `parent`, or
   * the top level): a nested loop's label with L_BLK unchanged, a block through a trampoline setting L_BLK to
   * -1 first — outside a dispatch L_BLK is always -1, so a loop head only tests its sign.
   */
  dispatchAmong(units, first, last, parent, def) {
    const c = this.c;
    const childOf = (j) => { const p = this.pathOf[j], i = parent ? p.indexOf(parent) : -1; return i + 1 < p.length ? p[i + 1] : this.blockUnit[j]; };
    const direct = units.filter((ch) => !ch.loop);
    const tramp = new Map();
    for (let k = direct.length - 1; k >= 0; k--) tramp.set(direct[k], c.block());
    const targets = [];
    for (let j = first; j <= last; j++) { const ch = childOf(j); targets.push(ch.loop ? ch.label : tramp.get(ch)); }
    c.get(L_BLK); if (first) c.i32(first).sub();
    c.br_table(targets, def);
    for (const ch of direct) { c.end(); c.i32(-1).set(L_BLK).br(ch.label); }
  }

  /**
   * Region chaining (target eip in L_TV): when the target is ordinary guest code (not an API
   * thunk), not the stop address, the budget is not exhausted and the target is already
   * translated (same hash table / probe sequence as the dispatcher in runtime.js), tail-call its
   * region with the live locals: registers and the lazy flags travel as parameters, only the x87
   * state (TOP, and the cached stack of an x87 region) goes through the state block. Falls
   * through (to the flush + return path) otherwise.
   */
  /**
   * opts.linkExits: the hash entry of static exit target `eip` as it is now (translation time), or null — read from the
   * table in guest memory with the probe sequence of emitChain.
   */
  linkOf(eip) {
    // (address 0, the thunks and above are never chained — emitChain's test; 0 is also the empty slots' key)
    if (((eip - 1) >>> 0) >= THUNK_BASE - 1) return null;
    const u32 = this.mem.u32, home = Math.imul(eip, 0x9e3779b1) >>> (32 - JIT_HASH_BITS);
    for (let p = 0; p < HASH_PROBES; p++) {
      const slot = ((home + p) & ((1 << JIT_HASH_BITS) - 1)) * HASH_ENTRY, k = (JIT_HASH_BASE + slot) >>> 2;
      if (u32[k] === eip >>> 0) return { slot, idx: u32[k + 1], blk: u32[k + 2] };
    }
    return null;
  }
  /**
   * A static exit to `eip` whose target is translated already: its table index, block and hash entry as constants for
   * the shared exit tail (emitChain), which chains with them when the entry still holds them — the next region's
   * function then comes from a constant table index (a load of the table and of the function's instance, whatever the
   * hash entry: the compares of the entry only decide a predicted branch) instead of the index loaded from the hash entry
   * found from the target (a chain of dependent loads every chained transition waits on: tools/bench/transition-floor.mjs).
   */
  linkExit(eip) {
    const l = this.linkOf(eip);
    if (!l) return;
    this.stats.linked = (this.stats.linked ?? 0) + 1;
    this.c.i32(l.idx + 1).set(L_LINK).i32(l.blk).set(L_LBLK).i32(l.slot).set(L_LSLOT);
  }
  emitChain(flush = true) {
    const c = this.c;
    const noChain = c.block();
    if (this.link && !flush) {
      // a linked exit (linkExit): its hash entry still the one seen at translation, budget left, not the stop address
      c.get(L_LINK);
      const l = c.if_();
      c.get(L_LSLOT).i32load(JIT_HASH_BASE).get(L_TV).eq();
      c.get(L_LSLOT).i32load(JIT_HASH_BASE + 4).get(L_LINK).i32(1).sub().eq().and();
      c.get(L_LSLOT).i32load(JIT_HASH_BASE + 8).get(L_LBLK).eq().and();
      c.get(L_ICOUNT).i32(0).gt_s().and();
      c.get(L_TV).get(L_STATE).i32load(ST.STOP_AT).ne().and();
      const ok = c.hint(true).if_();
      c.get(L_STATE).get(L_TV).i32store(ST.EIP);
      if (this.opts.countChains !== false) c.get(L_STATE).get(L_STATE).i32load(ST.TRANSITIONS).i32(1).add().i32store(ST.TRANSITIONS);
      c.get(L_LBLK);
      for (let i = L_STATE; i < L_FIRST_DECLARED; i++) c.get(i);
      c.get(L_LINK).i32(1).sub().return_call_indirect(REGION_TYPE, 0);
      c.end(); void ok;
      c.end(); void l;
    }
    // profiling translations count why a transition is not chained (PROF_OPS_BASE + NOCHAIN_PROF: thunk, stop, budget, miss)
    const why = (k) => { if (this.prof) c.i32(0).i32(0).i32load(PROF_OPS_BASE + NOCHAIN_PROF + 4 * k).i32(1).add().i32store(PROF_OPS_BASE + NOCHAIN_PROF + 4 * k); };
    c.get(L_ICOUNT).i32(0).le_s(); { const t = c.hint(false).if_(); why(2); c.br(noChain); c.end(); void t; }
    if (this.prof) { // (profiling translations: each reason apart, counted)
      // an API thunk: the dispatcher runs it (fast APIs in WASM, the others in JavaScript)
      c.get(L_TV).i32(THUNK_BASE).sub().i32(THUNK_END - THUNK_BASE).lt_u(); { const t = c.if_(); why(0); c.br(noChain); c.end(); void t; }
      // address 0 (a call through a null pointer) is the key of the empty hash entries: never looked up (the dispatcher
      // raises the access violation)
      c.get(L_TV).eqz(); { const t = c.hint(false).if_(); why(3); c.br(noChain); c.end(); void t; }
    } else {
      // the same two tests in one compare: address 0 (wrapping to 0xffffffff) and every address past the chained
      // range (THUNK_END when fastChain lets fast-API thunks chain directly via JIT_HASH_BASE, else THUNK_BASE)
      const chainHi = (this.opts.fastChain ?? JIT_DEFAULTS.fastChain) && globalThis.ORTHROS_FAST_CHAIN !== 0 && globalThis.process?.env?.ORTHROS_FAST_CHAIN !== '0' ? THUNK_END : THUNK_BASE;
      c.get(L_TV).i32(1).sub().i32(chainHi - 1).ge_u(); { const t = c.if_(); c.br(noChain); c.end(); void t; }
    }
    c.get(L_TV).get(L_STATE).i32load(ST.STOP_AT).eq(); { const t = c.hint(false).if_(); why(1); c.br(noChain); c.end(); void t; }
    // hash lookup: home slot in L_T2 (L_T3 in the shared exit tail, where L_T2 holds the exit kind and the x87 stack
    // was already written back), L_TA = the offset from JIT_HASH_BASE of the entry of the probe being tested (the base in
    // the loads' static offset: one addition less per probe; the home slot needs no mask, it is below 2^JIT_HASH_BITS)
    const found = c.block(), home = flush ? L_T2 : L_T3;
    c.get(L_TV).i32(0x9e3779b1 | 0).mul().i32(32 - JIT_HASH_BITS).shr_u().set(home);
    for (let p = 0; p < HASH_PROBES; p++) {
      c.get(home); if (p) c.i32(p).add().i32((1 << JIT_HASH_BITS) - 1).and();
      c.i32(HASH_ENTRY).mul().tee(L_TA);
      c.i32load(JIT_HASH_BASE).get(L_TV).eq();
      if (p === 0 && (this.opts.firstProbe ?? JIT_DEFAULTS.firstProbe)) c.hint(true); // (the others out of the exit's way: 96 % of the chains land on the first)
      c.br_if(found);
    }
    why(3);
    c.br(noChain);
    c.end(); // found
    if (this.prof) { c.get(L_TA).i32load(JIT_HASH_BASE + 4).i32(this.opts.fnIdx ?? -1).eq(); const i = c.if_(); this.count(PF.chainSelf); c.else_(); this.count(PF.chainOther); c.end(); void i; if (this.usesX87) this.count(PF.chainFromX87); }
    // EIP of the region being entered: a trap inside the chained callee reports the callee's
    // entry (same imprecision as the dispatcher path); registers are not written back
    c.get(L_STATE).get(L_TV).i32store(ST.EIP);
    if (flush) { this.flushFpu(true); this.flushXmm(); } // (else written back before: the shared exit tail)
    if (this.opts.countChains !== false) c.get(L_STATE).get(L_STATE).i32load(ST.TRANSITIONS).i32(1).add().i32store(ST.TRANSITIONS); // (stats)
    c.get(L_TA).i32load(JIT_HASH_BASE + 8); // block index in the target region
    for (let i = L_STATE; i < L_FIRST_DECLARED; i++) c.get(i);
    c.get(L_TA).i32load(JIT_HASH_BASE + 4).return_call_indirect(REGION_TYPE, 0);
    c.end(); // noChain
  }

  // ------------------------------------------------------------------ state <-> locals
  /** Reload every cached local from the state block (after JS may have changed it). */
  reloadAll() {
    const c = this.c;
    for (let i = 0; i < 8; i++) c.get(L_STATE).i32load(ST.GPR + 4 * i).set(L_REG + i);
    c.get(L_STATE).i32load(ST.EFLAGS).set(L_EFLAGS);
    c.get(L_STATE).i32load(ST.LZ_OP).set(L_LZOP);
    c.get(L_STATE).i32load(ST.LZ_RES).set(L_LZRES);
    c.get(L_STATE).i32load(ST.LZ_SRC1).set(L_LZA);
    c.get(L_STATE).i32load(ST.LZ_SRC2).set(L_LZB);
    if (this.usesFs) c.get(L_STATE).i32load(ST.FS_BASE).set(L_FS);
    if (this.usesX87) { c.get(L_STATE).i32load8u(ST.FPU_TOP).set(L_TOP); this.loadX87(); }
    this.loadXmm();
  }
  /** Load the XMM registers of xmmMask into their locals. */
  loadXmm() {
    const c = this.c;
    for (let r = 0; r < 8; r++) if (this.xmmMask & (1 << r)) c.get(L_STATE).v128load(ST.XMM + 16 * r).set(L_XMM0 + r);
    this.xsValid = this.xsDirty = this.xdValid = this.xdDirty = 0; // (the shadows are older than the reloaded registers)
  }
  /** Write the cached XMM registers back to the state block. */
  flushXmm() {
    const c = this.c;
    for (let r = 0; r < 8; r++) if (this.xmmMask & (1 << r)) c.get(L_STATE).get(L_XMM0 + r).v128store(ST.XMM + 16 * r);
  }
  /** Write the guest registers, EFLAGS and the lazy flag state back to the state block. */
  flushRegs() {
    const c = this.c;
    for (let i = 0; i < 8; i++) c.get(L_STATE).get(L_REG + i).i32store(ST.GPR + 4 * i);
    c.get(L_STATE).get(L_EFLAGS).i32store(ST.EFLAGS);
    c.get(L_STATE).get(L_LZOP).i32store(ST.LZ_OP);
    c.get(L_STATE).get(L_LZRES).i32store(ST.LZ_RES);
    c.get(L_STATE).get(L_LZA).i32store(ST.LZ_SRC1);
    c.get(L_STATE).get(L_LZB).i32store(ST.LZ_SRC2);
  }
  flushAll(exit = false) {
    this.flushRegs();
    this.flushFpu(exit);
    this.flushXmm();
  }

  // ------------------------------------------------------------------ x87 stack cache
  // Inside a block the x87 handlers do not move the locals on push/pop: they keep a static shift
  // (`stShift`: the block's planned entry shift at its entry, see x87EntryPlan, usually 0) such that
  // ST(i) lives in local L_ST0 + ((i + stShift) & 7) and the real TOP is (L_TOP + stShift) & 7. The
  // shift is materialized (x87Normalize: one rotation of the locals, one update of L_TOP) only where
  // the code leaves the block: exits, fallbacks, TOP resets (to shift 0), branches to other blocks (to
  // the target's planned shift). A balanced block (fld ... fstp) never moves a local.
  /** Local holding ST(i) under the pending static shift. */
  stLocal(i) { return L_ST0 + ((i + this.stShift) & 7); }
  /** Bit of ST(i) in L_FTW under the pending static shift. */
  stTagBit(i) { return 1 << ((i + this.stShift) & 7); }
  /** Push the physical slot number of ST(i): (L_TOP + stShift + i) & 7 (L_TOP is always 0..7). */
  pushStPhys(i) { const c = this.c; const k = (this.stShift + i) & 7; c.get(L_TOP); if (k) c.i32(k).add().i32(7).and(); }
  /**
   * Materialize the pending shift: write the f32 shadows back (and the XMM lane-0 shadows), rotate the
   * locals so that L_ST0+i holds ST(i) again (L_ST0+((i+target)&7) for a branch to a block planned with
   * that entry shift), rotate the logical tag word the same way and make L_TOP the real TOP (minus the
   * target shift). Returns the static state that was pending (shift, f32 mask): a conditional exit path
   * restores it afterwards (x87Restore) so that the fallthrough path keeps its unrotated locals and f32
   * values. Code emitted after it on the same path sees the target shift and no shadow: a second
   * normalization there (the budget exit of a back edge) must not write the shadows again, into locals
   * the rotation has moved.
   */
  x87Normalize(target = 0) {
    const saved = { shift: this.stShift, f32: this.f32Mask, f32Raw: this.f32RawMask, g24: this.g24Mask, rng: this.rngMask, tagSet: this.tagSet, tagClr: this.tagClr, xs: this.xsDirty, xd: this.xdDirty };
    this.materializeF32();
    this.f32Mask = this.f32RawMask = 0;
    this.g24Mask = this.rngMask = 0; // (the locals rotate: what was known of their values is dropped, as the f32 shadows are)
    this.xmmShadowSync(this.xsDirty); // (XMM lane-0 shadows: the same discipline, see xsValid)
    this.xmmShadowSync64(this.xdDirty);
    this.xsDirty = this.xdDirty = 0;
    this.applyTags();
    // `target`: a direct transfer to a block planned to be entered with that shift (x87EntryPlan) rotates by the
    // difference only; everything else (exits, fallbacks, dispatches, handlers needing the real TOP) targets 0
    this.x87Rotate((this.stShift - target) & 7);
    this.stShift = target;
    return saved;
  }
  /**
   * Rotate the x87 locals by the static amount d: L_ST0+i <- L_ST0+((i+d)&7), the tag word the same way, L_TOP += d
   * (the pending shift is d lower afterwards).
   */
  x87Rotate(d) {
    if (!d) return;
    const c = this.c;
    for (let i = 0; i < 8; i++) c.get(L_ST0 + ((i + d) & 7)); // through the operand stack: no temporary
    for (let i = 7; i >= 0; i--) c.set(L_ST0 + i);
    c.get(L_FTW).i32(d).shr_u().get(L_FTW).i32(8 - d).shl().or().i32(0xff).and().set(L_FTW); // rotr8 by d
    c.get(L_TOP).i32(d).add().i32(7).and().set(L_TOP);
  }
  /** Planned x87 shift at the entry of block k (0 without a plan). */
  planOf(k) { return this.x87Plan ? this.x87Plan[k] : 0; }
  /**
   * Region prologue of a planned x87 region (L_TOP = TOP): L_TOP -= the entry block's planned shift, so that the
   * stack locals loaded next (loadX87) are those of a block entered with that shift. Entries at the region's entry
   * block (never planned) skip the lookup.
   */
  x87EntryTop() {
    if (!this.x87Plan) return;
    const c = this.c, plan = this.x87Plan;
    c.get(L_BLK).i32(this.x87EntryIdx).ne();
    const i = c.if_();
    c.i32(0);
    for (let k = 0; k < plan.length; k++) if (plan[k]) c.set(L_T2).i32(plan[k]).get(L_T2).get(L_BLK).i32(k).eq().select();
    c.set(L_T2);
    c.get(L_TOP).get(L_T2).sub().i32(7).and().set(L_TOP);
    c.end(); void i;
  }
  /**
   * x87Normalize for a branch to an exit block (exitTo / exitToStack / exitCode): the f32 and XMM shadows written back
   * and the tag changes applied, but no rotation of the stack locals. Local L_ST0+k holds physical register
   * (L_TOP + k) & 7 whatever the pending shift (ST(i) = L_ST0+((i+shift)&7), physical (L_TOP+shift+i)&7), and so does
   * bit k of L_FTW: the exit block's flush writes the same registers and tags from the unrotated locals; only TOP
   * differs, (L_TOP + shift) & 7, the shift travelling in L_XSH (flushFpu(true)). An exit used to rotate the eight
   * locals, the tag word and L_TOP (~30 operations, and as many moves into the exit block's merge in machine code) —
   * every exit in the middle of a block that pushed: the step exits of x87 arithmetic, SMC checks, budget exits.
   * Returns the pending static state, as x87Normalize (the caller restores it after the exit's branch).
   */
  x87ExitState() {
    // (g24: the narrow values known on the path that continues past the exit — the locals are not rotated here)
    const saved = { shift: this.stShift, f32: this.f32Mask, f32Raw: this.f32RawMask, g24: this.g24Mask, rng: this.rngMask, tagSet: this.tagSet, tagClr: this.tagClr, xs: this.xsDirty, xd: this.xdDirty };
    if (this.x87ExitRotate) { this.x87Normalize(); return saved; } // (measurement: the earlier exits)
    this.materializeF32();
    this.f32Mask = this.f32RawMask = 0;
    this.xmmShadowSync(this.xsDirty);
    this.xmmShadowSync64(this.xdDirty);
    this.xsDirty = this.xdDirty = 0;
    this.applyTags();
    if (this.stShift) this.c.i32(this.stShift).set(L_XSH);
    return saved;
  }
  /** Back to the static x87 state returned by x87Normalize (after an exit emitted on a conditional path). */
  x87Restore(saved) { this.stShift = saved.shift; this.f32Mask = saved.f32; this.f32RawMask = saved.f32Raw; this.g24Mask = saved.g24; this.rngMask = saved.rng; this.tagSet = saved.tagSet; this.tagClr = saved.tagClr; this.xsDirty = saved.xs; this.xdDirty = saved.xd; }
  // ---- XMM lane-0 shadows. Scalar single-precision code (MOVSS / ADDSS / MULSS / CVTSI2SS / COMISS...) keeps lane 0
  // of an XMM register in an f32 local L_XS0+r: xsValid bit r = the shadow holds lane 0; xsDirty bit r (a subset) =
  // the v128 local's lane 0 is stale. A chain of scalar operations then runs on f32 values (the host's mulss /
  // addss on registers) without re-inserting every result into the vector (an insertps on each operation's
  // dependency chain) nor extracting operands; the lane is put back once, where the block is left (every exit,
  // branch and fallback goes through x87Normalize, which writes the dirty shadows back and, on a conditional exit
  // path, restores the mask afterwards) or before another instruction names the register (xmmShadowRelease).
  // Both masks are 0 at block entry and after the locals are reloaded from the state block (loadXmm).
  // Scalar double-precision code (MOVSD / MOVLPD / ADDSD / MULSD / CVTSI2SD / COMISD...) keeps the low qword in an f64
  // shadow L_XD0+r the same way (xdValid / xdDirty): the f64x2.replace_lane of every result (a blend on the
  // dependency chain, plus register copies around it) is gone. A register never has both kinds valid: an
  // instruction of one family writes the other family's shadows of its operands back (release) before it runs.
  /** v128 local of XMM r <- its f32 shadow in lane 0, for every r of `mask` (the masks unchanged). */
  xmmShadowSync(mask) {
    const c = this.c;
    for (let r = 0; mask; mask >>= 1, r++) if (mask & 1) c.get(L_XMM0 + r).get(L_XS0 + r).f32x4replacelane(0).set(L_XMM0 + r);
  }
  /** v128 local of XMM r <- its f64 shadow in the low qword, for every r of `mask` (the masks unchanged). */
  xmmShadowSync64(mask) {
    const c = this.c;
    for (let r = 0; mask; mask >>= 1, r++) if (mask & 1) c.get(L_XMM0 + r).get(L_XD0 + r).f64x2replacelane(0).set(L_XMM0 + r);
  }
  /**
   * Before an instruction outside XMM_SHADOW_OPS (f32: !xsOK) / XMM_SHADOW64_OPS (f64: !xdOK): its XMM operands'
   * shadows of that kind written back and dropped.
   */
  xmmShadowRelease(insn, f32, f64) {
    let m = 0;
    for (const o of insn.ops) if (o.t === OT.XMM) m |= 1 << (o.r & 7);
    if (f32 && (m & this.xsValid)) { this.xmmShadowSync(m & this.xsDirty); this.xsValid &= ~m; this.xsDirty &= ~m; }
    if (f64 && (m & this.xdValid)) { this.xmmShadowSync64(m & this.xdDirty); this.xdValid &= ~m; this.xdDirty &= ~m; }
  }
  /**
   * Tag word changes of the block are static (tagSet / tagClr: bits of L_FTW in its current order, i.e.
   * stTagBit positions): a push marks its slot valid and a pop empty without code; the pending changes are
   * applied in one operation where L_FTW is read or the block is left (x87Normalize), or before a
   * conditional tag update (FCMOVcc).
   */
  applyTags() {
    const set = this.tagSet, clr = this.tagClr;
    if (!set && !clr) return;
    const c = this.c;
    c.get(L_FTW);
    if (clr) c.i32(~clr & 0xff).and();
    if (set) c.i32(set).or();
    c.set(L_FTW);
    this.tagSet = this.tagClr = 0;
  }
  /**
   * f32Mask bit k: the value of x87 local L_ST0+k lives in its f32 shadow L_S32+k (an exact float; the f64
   * local is stale). Every exit, branch and fallback goes through x87Normalize, which first writes the
   * shadows back (promote, exact); an exit on a conditional path restores the mask afterwards (the
   * fallthrough keeps its f32 values), and at the end of a block the mask is dropped anyway (0 at block entry).
   */
  materializeF32() {
    for (let m = this.f32Mask, k = 0; m; m >>= 1, k++) if (m & 1) this.c.get(L_S32 + k).f64promote().set(L_ST0 + k);
  }
  /** L_FTW <- tag word of the state block rotated to L_TOP-relative order (bit j = slot (L_TOP+j)&7). */
  loadX87Tags() {
    const c = this.c;
    // (the byte doubled, then one variable shift: the same bits as (tw >> TOP | tw << (8 - TOP)) & 0xff, with one shift by
    // a run-time amount instead of two — x64 takes it in CL — on every x87 region entry)
    c.get(L_STATE).i32load16u(ST.FPU_TW).tee(L_T3).get(L_T3).i32(8).shl().or().get(L_TOP).shr_u().i32(0xff).and().set(L_FTW);
  }
  /** state block tag word <- L_FTW rotated back to physical order (shift 0). */
  flushX87Tags() {
    const c = this.c;
    // (rotl8 by TOP as one variable shift of the doubled byte: L_FTW holds 8 bits)
    c.get(L_STATE).get(L_FTW).get(L_FTW).i32(8).shl().or().get(L_TOP).shl().i32(8).shr_u().i32(0xff).and().i32store16(ST.FPU_TW);
  }
  /** Push the address of the physical slot of ST(i) given L_T3 = L_TOP << 3 (ST.FPR added by the memarg). */
  stSlot(i) { const c = this.c; c.get(L_STATE).get(L_T3); if (i) c.i32(8 * i).add().i32(63).and(); c.add(); }
  /** L_ST0..7 <- FPR[(L_TOP+i)&7] (shift 0, L_TOP current; clobbers L_T3). */
  loadX87Regs() {
    const c = this.c, n = c.trackN;
    c.get(L_TOP).i32(3).shl().set(L_T3);
    c.trackN = 0; // (the cache's own loads and stores are not uses: see x87LiveSites)
    for (let i = 0; i < 8; i++) { const at = c.len; this.stSlot(i); c.f64load(ST.FPR).set(L_ST0 + i); this.x87Sites.push(at, c.len, i, 0); }
    c.trackN = n;
  }
  /** FPR[(L_TOP+i)&7] <- L_ST0..7 (shift 0; clobbers L_T3). */
  flushX87Regs() {
    const c = this.c, n = c.trackN;
    c.get(L_TOP).i32(3).shl().set(L_T3);
    c.trackN = 0;
    for (let i = 0; i < 8; i++) { const at = c.len; this.stSlot(i); c.get(L_ST0 + i).f64store(ST.FPR); this.x87Sites.push(at, c.len, i, 1); }
    c.trackN = n;
  }
  /**
   * Once the body is emitted (opts.x87Live): the loads and stores of the stack locals the body never touches become
   * `nop`s (the same length: no offset recorded in the body moves — branch hints, the alt slot, visit flags). Local
   * L_ST0+k always holds physical register (L_TOP + k) & 7 for the current L_TOP: the locals only move between each
   * other through x87Rotate, whose gets and sets mark all eight, and L_TOP changes otherwise only where the cache is
   * written back and reloaded (fallbacks, FLDENV / FRSTOR, TOP resets) — so a local no instruction reads or writes holds
   * nothing the region needs, and the register's copy in the state block stays the right one. Fewer loads at the
   * entry and stores at the exits (every chained transition of an x87 region), and fewer live values for TurboFan.
   * The stores of the locals the body reads but never sets go too (opts.x87LiveStores): such a local holds what the
   * cache loaded from its register — at the entry or at a reload, after which the state block is the same — so writing
   * it back changes nothing (a region consuming a value its caller left in ST(0), an FSTP of it: a load, no store).
   */
  x87LiveSites() {
    const c = this.c, used = c.used, s = this.x87Sites;
    const stored = (this.opts.x87LiveStores ?? JIT_DEFAULTS.x87LiveStores) ? c.written : used;
    c.trackN = 0;
    this.stats.x87Live = used;
    if (used === 0xff && stored === 0xff) return;
    for (let j = 0; j < s.length; j += 4) if (!(((s[j + 3] ? stored : used) >> s[j + 2]) & 1)) c.buf.fill(0x01, s[j], s[j + 1]);
  }
  /** x87 region entry / after the interpreter ran: stack values, tag word and PC/RC bits from the state block. */
  loadX87() {
    this.loadX87Tags();
    this.loadX87Fpc();
    this.loadX87Regs();
  }
  /** L_FPC <- the control word's PC/RC bits; L_SW <- the status word (opts.swLocal). */
  loadX87Fpc() { this.c.get(L_STATE).i32load16u(ST.FPU_CW).i32(0xf00).and().set(L_FPC); if (this.swLocal) this.c.get(L_STATE).i32load16u(ST.FPU_SW).set(L_SW); }
  /**
   * Write the cached x87 state back (shift 0): TOP always, the stack values, tag word and status word (opts.swLocal) in
   * x87 regions. `exit`: in an exit block, where the branch left a pending shift in L_XSH (x87ExitState):
   * TOP = (L_TOP + L_XSH) & 7.
   */
  flushFpu(exit = false) {
    const c = this.c;
    if (!this.usesX87) return; // (other regions never change TOP)
    this.flushX87Regs(); this.flushX87Tags();
    c.get(L_STATE).get(L_TOP); if (exit && !this.x87ExitRotate) c.get(L_XSH).add().i32(7).and(); c.i32store8(ST.FPU_TOP);
    if (this.swLocal) c.get(L_STATE).get(L_SW).i32store16(ST.FPU_SW);
  }
  /** push the x87 status word: its local (opts.swLocal, x87 regions), else the state block's */
  swGet() { if (this.swLocal) this.c.get(L_SW); else this.c.get(L_STATE).i32load16u(ST.FPU_SW); }
  /** x87 status word <- the i32 on the stack (16 bits) */
  swSet() { const c = this.c; c.set(L_SW); if (!this.swLocal) c.get(L_STATE).get(L_SW).i32store16(ST.FPU_SW); }
  /**
   * TOP <- 0 (MMX access, EMMS, FNINIT). In an x87 region the logical locals must follow the
   * physical registers: when TOP is not already 0 the values are written back with the old TOP
   * and reloaded with TOP = 0 (a rotation of the 8 locals by a run-time amount).
   */
  x87SetTop0() {
    const c = this.c;
    if (!this.usesX87) { c.i32(0).set(L_TOP); return; }
    this.x87Normalize();
    c.get(L_TOP);
    const i = c.if_();
    this.flushX87Regs(); this.flushX87Tags();
    c.i32(0).set(L_TOP);
    this.loadX87Regs(); this.loadX87Tags();
    c.end(); void i;
    this.f32Mask = this.f32RawMask = this.g24Mask = this.rngMask = 0; // the f64 locals were written back (x87Normalize) and possibly reloaded
  }

  // ------------------------------------------------------------------ exits & jumps
  /**
   * Charge n instructions to the budget without checking it: the dispatcher (or the chain guard)
   * checks ST.ICOUNT at the next region entry, so a loop made only of cross-region edges still
   * ends with a time slice.
   */
  count(k) {
    if (!this.prof) return;
    this.c.get(L_STATE).get(L_STATE).i32load(profOffset(k)).i32(1).add().i32store(profOffset(k));
    // flags helper calls are also counted per x86 mnemonic (JIT_PROF_OPS: opcode -> counter at PROF_OPS_BASE)
    if (k >= PF.flagsNull && k <= PF.flagsSlowArm) {
      const a = PROF_OPS_BASE + 4 * (this.curOp ?? 0);
      this.c.i32(0).i32(0).i32load(a).i32(1).add().i32store(a);
    }
  }
  charge(n) {
    if (n > 0) this.c.get(L_ICOUNT).i32(n).sub().set(L_ICOUNT);
  }
  // Every exit / branch first materializes the x87 static shift (x87Normalize) and restores it
  // afterwards: an exit emitted inside an `if` (SMC check, budget, JCC) must not alter the state
  // the fallthrough path continues with.
  /** exit the region jumping to the eip on the stack (charges the block's instructions so far) */
  /** Measurement (see SITE_PROF): count an exit of kind `kind` at `addr`, target in L_TV. */
  siteProf(addr, kind) {
    if (!globalThis.ORTHROS_SITE_PROF || this.opts.blockCounts) return;
    const key = kind + ':' + addr;
    let slots = SITE_SLOTS.get(this.mem); if (!slots) SITE_SLOTS.set(this.mem, slots = new Map());
    let a = slots.get(key);
    if (a === undefined) { a = allocBlockCounters(this.mem, 3); if (a < 0) return; slots.set(key, a); SITE_PROF.push([addr, kind, a]); }
    const c = this.c;
    c.i32(0).i32(0).i32load(a).i32(1).add().i32store(a);
    c.i32(0).i32load(a + 4).get(L_TV).ne();
    const i = c.if_(); c.i32(0).i32(0).i32load(a + 8).i32(1).add().i32store(a + 8); c.i32(0).get(L_TV).i32store(a + 4); c.end(); void i;
  }
  exitToStack() { this.c.set(L_TV); this.charge(this.insnIdx); const s = this.x87ExitState(); this.c.br(this.exitJmpL); this.x87Restore(s); }
  exitTo(eip, n = this.insnIdx) { this.count(PF.exit); this.c.i32(eip).set(L_TV); if (this.link) this.linkExit(eip); this.siteProf(eip, (this.limited?.has(eip) ? 'exitLim' : 'exit') + (this.inCall ? 'Call' : '')); this.charge(n); const s = this.x87ExitState(); this.c.br(this.exitJmpL); this.x87Restore(s); }
  exitCode(code, eip, arg) {
    const c = this.c;
    if (arg !== undefined) c.get(L_STATE).i32(arg).i32store(ST.EXIT_ARG);
    c.i32(eip).set(L_TV).i32(code).set(L_T2);
    const s = this.x87ExitState(); c.br(this.exitCodeL); this.x87Restore(s);
  }
  /** address on the stack -> 1 when outside [NULL_PAGE_END, USER_END) (one subtraction and an unsigned compare) */
  unmappedTest() { this.c.i32(-NULL_PAGE_END).add().i32(USER_END - NULL_PAGE_END).ge_u(); }
  /**
   * Windows semantics for the null page (nullpage.js): when an access of the block's plan for `insn` (planNullChecks:
   * single operands and groups) is in the first 64 KiB or past the user address space, leave the region before the
   * instruction; the interpreter executes it and raises the access violation with the exact state. A subtraction, a
   * compare and a branch never taken per check (the address computation is shared with the handler's by the WebAssembly
   * compiler). String operands: the register (ESI / EDI), not with a REP prefix and a zero count (nothing accessed).
   */
  nullCheck(insn, plan) {
    const c = this.c;
    for (let i = 0; i < plan.length; i++) {
      const { k, g } = plan[i];
      if (g) {
        // (a group: its address at displacement lo inside [NULL_PAGE_END, USER_END - (hi - lo)) — [null - 4] and a
        // register holding garbage past 2 GiB included, which would otherwise trap)
        this.ea({ ...g.o, disp: (g.lo - NULL_PAGE_END) | 0, seg: -1 });
        c.i32(USER_END - NULL_PAGE_END - (g.hi - g.lo)).ge_u();
      } else if (k.str) {
        c.get(L_REG + k.o.base); if (insn.adsize === 2) c.i32(0xffff).and();
        this.unmappedTest();
        if (insn.rep) { c.get(L_REG + 1); if (insn.adsize === 2) c.i32(0xffff).and(); c.i32(0).ne().and(); }
      } else { this.ea(k.o); this.unmappedTest(); }
      if (i) c.or();
    }
    this.count(PF.nullCheck);
    const j = c.hint(false).if_();
    this.stepExit(insn);
    c.end(); void j;
  }
  /**
   * Leave the region before `insn` (none of its effects applied) for the interpreter to execute it: the
   * rare cases whose exact handling would otherwise put a call in hot code (V8 keeps no register across
   * a call, so a call even on a cold path costs spills on the hot one). Charges the instructions before it.
   */
  stepExit(insn) {
    this.charge(this.insnIdx - 1);
    this.exitCode(EXIT_STEP, insn.addr);
  }
  /**
   * Every block of a region specialized for an x87 mode runs under that mode: the region entry checks it, and an
   * in-region transfer made where the mode is not statically known (after an FLDCW/FNINIT/FRSTOR... of the block)
   * checks it too — when it differs, the transfer leaves the region, whose entry then selects (or adds) the version
   * for the current mode. The usual pattern, a function restoring the caller's control word before returning,
   * passes the check and keeps its loops specialized (they used to be translated for a mode tested at run time,
   * with kernel calls in every x87 operation, as soon as a mode writer could reach them).
   */
  fpuModeGuard(target, n) {
    if (this.fpcAssume === null || this.fpcStatic === this.fpcAssume) return;
    const c = this.c;
    c.get(L_FPC).i32(this.fpcAssume).ne();
    const g = c.hint(false).if_();
    this.exitTo(target, n);
    c.end(); void g;
  }
  /**
   * An exit resuming at an address where no arithmetic flag is live (`live`: the flags read there before being written,
   * from the region's liveness — 0 when every path from it writes them all first) leaves no lazy operation: the lazy op
   * and its operands are written as zeros instead of their values. Otherwise the lazy values of every instruction
   * before such an exit stay live up to it — around a whole loop for the time-slice exit of its back edge, which is
   * where they cost registers (V8 keeps them in registers or spill slots across the loop only for that cold path).
   * What the resumed code reads is unchanged: it writes the flags before reading them; the arithmetic bits left in
   * EFLAGS meanwhile are those of an older instruction, which only an exception raised in between (its CONTEXT) could
   * see, as for the flags regionFlagsLiveness already leaves uncomputed. Only on the exit path (inside the exit's
   * conditional): the fallthrough keeps its lazy state.
   * Not for SMC exits: the liveness was computed on the bytes translated, and the store that takes that exit may have
   * just rewritten the code the proof walked (a JMP patched into a JCC reads the flags the exit would have dropped).
   */
  deadFlagsExit(live) {
    if (live !== 0 || this.opts.deadExitFlags === false) return;
    const c = this.c;
    c.i32(0).set(L_LZOP).i32(0).set(L_LZRES).i32(0).set(L_LZA).i32(0).set(L_LZB);
  }
  /**
   * Budget check: subtract n and exit TIMESLICE (to eip) when exhausted. `live`: the flags live at eip (see
   * deadFlagsExit).
   */
  budget(n, eip, live = FL_ALL) {
    const c = this.c;
    c.get(L_ICOUNT).i32(n).sub().tee(L_ICOUNT).i32(0).le_s();
    const i = c.hint(false).if_();
    this.deadFlagsExit(live);
    this.exitCode(EXIT.TIMESLICE, eip);
    c.end(); void i;
  }
  // ------------------------------------------------------------------ tier 2 (tier2.js)
  /** the values a tier-2 function returns: tV, t2, the registers, EFLAGS, the lazy flags, the budget */
  pushT2Results() {
    const c = this.c;
    c.get(L_TV).get(L_T2);
    for (let i = L_REG; i <= L_ICOUNT; i++) c.get(i);
  }
  /** a tier-2 function's results (pushT2Results) into the locals */
  popT2Results() {
    const c = this.c;
    for (let i = L_ICOUNT; i >= L_REG; i--) c.set(i);
    c.set(L_T2).set(L_TV);
  }
  /**
   * A guest CALL to tier-2 function `target` (its return address already pushed): a WASM call with the registers, flags
   * and budget; back from it, a RET to `ret` goes on in this function, anything else leaves it the way the callee did
   * (a RET elsewhere — SEH, longjmp, a return address replaced — as a jump there). The budget is checked first (a
   * recursion has no backward branch), and the nesting is bounded (the WASM stack): either leaves to `target`.
   */
  t2Call(target, ret, n) {
    const c = this.c, t2 = this.t2;
    this.charge(n);
    c.get(L_ICOUNT).i32(0).le_s().gget(t2.depth).i32(t2.maxDepth).ge_u().or();
    { const i = c.hint(false).if_(); this.exitTo(target, 0); c.end(); void i; }
    const s = this.x87Normalize(0), fpc = this.fpcStatic;
    this.flushFpu(false); this.flushXmm();
    c.gget(t2.depth).i32(1).add().gset(t2.depth);
    c.i32(0); // (the entry block: first in the layout)
    for (let i = L_STATE; i <= L_ICOUNT; i++) c.get(i);
    t2Count(c, 5);
    c.call(t2.calls.get(target));
    this.popT2Results();
    c.gget(t2.depth).i32(1).sub().gset(t2.depth);
    if (this.usesX87) { c.get(L_STATE).i32load8u(ST.FPU_TOP).set(L_TOP); this.loadX87(); }
    this.loadXmm();
    this.fpcStatic = null; // (the callee may have changed the x87 mode: the return site's guard tests it)
    c.get(L_T2).i32(-2).eq().get(L_TV).i32(ret).eq().and();
    { const i = c.hint(true).if_(); this.stats.t2Calls = (this.stats.t2Calls ?? 0) + 1; this.jumpTo(ret, 0); c.end(); void i; }
    t2Count(c, 6);
    c.get(L_T2).i32(-2).eq();
    { const i = c.if_(); c.i32(-1).set(L_T2); c.end(); void i; }
    c.br(this.exitCodeL);
    this.fpcStatic = fpc;
    this.x87Restore(s);
  }
  /** A jump to tier-2 function `target` (a tail call, an import stub's jump): a WASM tail call, after a budget check. */
  t2Tail(target, n) {
    const c = this.c;
    this.charge(n);
    c.get(L_ICOUNT).i32(0).le_s();
    { const i = c.hint(false).if_(); this.exitTo(target, 0); c.end(); void i; }
    const s = this.x87Normalize(0);
    this.flushFpu(false); this.flushXmm();
    t2Count(c, 7);
    c.i32(0);
    for (let i = L_STATE; i <= L_ICOUNT; i++) c.get(i);
    c.return_call(this.t2.calls.get(target));
    this.stats.t2Tails = (this.stats.t2Tails ?? 0) + 1;
    this.x87Restore(s);
  }
  /**
   * opts.nestCalls: a guest CALL leaving the region (target in L_TV, its return address pushed; `n` instructions to charge)
   * whose return site `ret` is a block of this region, made a WASM call of the target's region instead of a chained tail
   * call — when the target is translated and the budget left, as for a chain, and fewer than NEST_MAX calls are nested.
   * The return site goes on the thread's NEST_STACK; a jump exit of any region to the innermost one (the callee's RET,
   * see the shared exit tail) writes the state block and returns, and this region goes on at `ret` with the registers
   * reloaded: no hash probe, no 16-value tail call into a region prologue and its block dispatch on the way back.
   * Whatever came back, it is exact: the state block holds the registers of every exit not chained, so a return of
   * `ret` (budget left, nothing dropped meanwhile: NEST_EPOCH) is a jump to `ret`, and anything else (an API thunk, a
   * time slice, a fault, a RET elsewhere — longjmp, SEH) is returned on to this region's caller as it is, down to the
   * dispatcher. Falls through (to the ordinary exit) when it does not apply.
   */
  nestCall(ret, n) {
    const c = this.c, fail = c.block(), found = c.block();
    c.get(L_ICOUNT).i32(n).sub().tee(L_T7).i32(0).le_s().br_if(fail); // (charged only on the way in: the exit below charges)
    c.get(L_TV).i32(1).sub().i32(THUNK_BASE - 1).ge_u().br_if(fail); // (address 0, the thunks and above: see emitChain)
    c.get(L_STATE).i32load(ST.NEST_DEPTH).tee(L_T5).i32(NEST_MAX).ge_u().br_if(fail);
    c.get(L_STATE).i32load(ST.STOP_AT).tee(L_T6).get(L_TV).eq().get(L_T6).i32(ret).eq().or().br_if(fail);
    c.get(L_TV).i32(0x9e3779b1 | 0).mul().i32(32 - JIT_HASH_BITS).shr_u().set(L_T3);
    for (let p = 0; p < HASH_PROBES; p++) {
      c.get(L_T3); if (p) c.i32(p).add().i32((1 << JIT_HASH_BITS) - 1).and();
      c.i32(HASH_ENTRY).mul().tee(L_TA);
      c.i32load(JIT_HASH_BASE).get(L_TV).eq().br_if(found);
    }
    c.br(fail);
    c.end(); // found
    const s = this.x87Normalize(0), fpc = this.fpcStatic;
    this.flushFpu(false); this.flushXmm();
    c.get(L_T7).set(L_ICOUNT);
    c.get(L_STATE).get(L_T5).i32(2).shl().add().i32(ret).i32store(ST.NEST_STACK);
    c.get(L_STATE).get(L_T5).i32(1).add().i32store(ST.NEST_DEPTH);
    c.i32(0).i32load(NEST_EPOCH).set(L_T6);
    c.get(L_STATE).get(L_TV).i32store(ST.EIP); // (as a chain: the region entered)
    if (this.opts.countChains !== false) c.get(L_STATE).get(L_STATE).i32load(ST.TRANSITIONS).i32(1).add().i32store(ST.TRANSITIONS); // (stats)
    c.get(L_TA).i32load(JIT_HASH_BASE + 8);
    for (let i = L_STATE; i < L_FIRST_DECLARED; i++) c.get(i);
    c.get(L_TA).i32load(JIT_HASH_BASE + 4).call_indirect(REGION_TYPE, 0);
    c.set(L_TV);
    // (back from a nested return — the only way this call's entry leaves NEST_STACK while this frame is live —, whose
    // jump exit had the budget left and `ret` for target: see the shared exit tail; nothing dropped since the call)
    c.get(L_TV).i32(ret).eq();
    c.get(L_STATE).i32load(ST.NEST_DEPTH).get(L_T5).eq().and();
    c.i32(0).i32load(NEST_EPOCH).get(L_T6).eq().and();
    {
      const i = c.hint(true).if_();
      this.stats.nestCalls = (this.stats.nestCalls ?? 0) + 1;
      for (let k = 0; k < 8; k++) c.get(L_STATE).i32load(ST.GPR + 4 * k).set(L_REG + k);
      c.get(L_STATE).i32load(ST.EFLAGS).set(L_EFLAGS);
      c.get(L_STATE).i32load(ST.LZ_OP).set(L_LZOP);
      c.get(L_STATE).i32load(ST.LZ_RES).set(L_LZRES);
      c.get(L_STATE).i32load(ST.LZ_SRC1).set(L_LZA);
      c.get(L_STATE).i32load(ST.LZ_SRC2).set(L_LZB);
      c.get(L_STATE).i32load(ST.ICOUNT).set(L_ICOUNT);
      if (this.usesFs) c.get(L_STATE).i32load(ST.FS_BASE).set(L_FS);
      if (this.usesX87) { c.get(L_STATE).i32load8u(ST.FPU_TOP).set(L_TOP); this.loadX87(); }
      this.loadXmm();
      this.fpcStatic = null; // (the callee may have changed the x87 mode: the return site's guard tests it)
      this.jumpTo(ret, 0);
      c.end(); void i;
    }
    // anything else: the frame that left wrote the state block; this call's entry (and any above it) off the stack
    c.get(L_STATE).get(L_T5).i32store(ST.NEST_DEPTH);
    c.get(L_TV).return_();
    this.fpcStatic = fpc;
    this.x87Restore(s);
    c.end(); // fail
  }
  /** A RET (address in L_TV) of a tier-2 function: back to the WASM caller, which compares it with its return site. */
  t2Ret() {
    this.charge(this.insnIdx);
    const s = this.x87ExitState();
    this.c.i32(-2).set(L_T2).br(this.exitCodeL);
    this.x87Restore(s);
  }
  /** the tier-2 function called through absolute slot `o` (an import slot: its value now), or -1 */
  t2Slot(o) {
    if (!this.t2 || o.t !== OT.MEM || o.base >= 0 || o.index >= 0 || o.size !== 4 || o.seg === SEG.FS || o.seg === SEG.GS) return -1;
    let v;
    try { v = this.mem.read32(o.disp >>> 0) >>> 0; } catch { return -1; }
    return this.t2.calls.has(v) ? v : -1;
  }

  /**
   * The hint of a guest conditional branch from the heat (opts.hotHints): false when its target ran `hotHintRatio` times
   * less than its fallthrough (a learned heat: the target never ran, the fallthrough did), true the other way round, else
   * null. A hint only moves code (TurboFan's deferred blocks): exact whatever the heat.
   */
  branchHint(insn) {
    const heat = this.opts.heat, t = heat.get(insn.ops[0].v >>> 0) ?? 0, f = heat.get(insn.next) ?? 0, r = this.hotHintRatio;
    if (t === f) return null;
    if (t * r <= f) return false;
    if (f * r <= t) return true;
    return null;
  }

  /** Jump to a guest address: intra-region branch or exit. `n` instructions consumed for the budget. */
  jumpTo(target, n) {
    const b = this.byEip.get(target);
    if (!b) { if (this.t2 && this.t2.calls.has(target)) this.t2Tail(target, n); else this.exitTo(target, n); return; }
    const c = this.c;
    if (this.bulkLoop !== null && b.index === this.cur && b.index === this.bulkLoop.idx) { // (a copy or fill loop's back edge: see emitBlock)
      this.fpuModeGuard(target, n);
      const s = this.x87Normalize(this.planOf(b.index));
      this.count(PF.backward);
      this.budget(n, target, b.flagsIn ?? FL_ALL);
      c.br(this.bulkLoop.label);
      this.x87Restore(s);
      return;
    }
    this.fpuModeGuard(target, n);
    const t = b.index, sp = this.pathOf[this.cur], tp = this.pathOf[t];
    let d = 0; // loops holding both
    while (d < sp.length && d < tp.length && sp[d] === tp[d]) d++;
    const s = this.x87Normalize(this.planOf(t)); // (blocks are entered with their planned shift: see x87EntryPlan)
    // the budget is checked on the transfers to an address no higher than the block's (every cycle has one): those
    // that are backward in address order, whatever the emission order (opts.layout) — so that time slices end at the
    // same points as in address order, as do the threads' interleavings
    const addrBack = b.eip <= this.blocks[this.cur].eip;
    if (t > this.cur) {
      // forward: no budget check (every cycle contains a backward edge, which checks it). The unit holding t
      // among the children of the innermost common loop (or the top level) is a later sibling of the one
      // holding the source: its label is in scope; a loop entered elsewhere than at its header dispatches
      this.count(PF.forward);
      if (addrBack) this.budget(n, target, b.flagsIn ?? FL_ALL); else this.charge(n);
      const ct = d < tp.length ? tp[d] : this.blockUnit[t];
      if (!ct.loop || ct.first === t) c.br(ct.label);
      else { this.count(PF.dispatch); this.count(PF.dispatchFwdLoop); c.i32(t).set(L_BLK).br(ct.label); }
    } else {
      this.count(PF.backward);
      if (addrBack || !this.layout) this.budget(n, target, b.flagsIn ?? FL_ALL); else this.charge(n);
      const common = d > 0 ? sp[d - 1] : null;
      if (common) { if (t !== common.first) { this.count(PF.dispatch); this.count(PF.dispatchBackLoop); c.i32(t).set(L_BLK); } c.br(common.loopL); }
      else { this.count(PF.dispatch); this.count(this.inRet ? PF.dispatchRetTop : PF.dispatchBackTop); this.dispatchUsed = true; c.i32(t).set(L_BLK).br(this.dispatchL); }
    }
    this.x87Restore(s);
  }

  /**
   * A jump table's JMP (insn.jtab, see jumpTableOf), the target it loaded on the stack: a br_table on the index register
   * over the entries read at translation time, each in-region entry's arm comparing the loaded target with that entry's
   * address — equal, an in-region transfer there; otherwise (an index past them, another address loaded, a target
   * outside the region) the jump leaves the region as before.
   */
  jumpTable(insn) {
    const c = this.c, { reg, targets } = insn.jtab;
    c.set(L_TV);
    const local = [...new Set(targets)].filter((a) => this.byEip.has(a));
    const exit = c.block();
    const arms = new Array(local.length);
    for (let k = local.length - 1; k >= 0; k--) arms[k] = c.block();
    c.get(L_REG + reg).br_table(targets.map((a) => { const k = local.indexOf(a); return k >= 0 ? arms[k] : exit; }), exit);
    for (let k = 0; k < local.length; k++) {
      c.end(); // arms[k]
      c.get(L_TV).i32(local[k] | 0).eq();
      const i = c.hint(true).if_(); this.count(PF.jtabLocal); this.jumpTo(local[k], this.insnIdx); c.end(); void i;
      c.br(exit);
    }
    c.end(); // exit
    this.stats.jumpTables = (this.stats.jumpTables ?? 0) + 1;
    this.count(PF.indirect);
    if (globalThis.ORTHROS_SITE_PROF) this.siteProf(insn.addr, 'ijmp');
    c.get(L_TV);
    this.exitToStack();
  }

  // ------------------------------------------------------------------ registers & operands
  loadReg(size, r) {
    const c = this.c;
    if (size === 4) { c.get(L_REG + r); return; }
    if (size === 2) { c.get(L_REG + r).i32(0xffff).and(); return; }
    if (r >= 4) c.get(L_REG + r - 4).i32(8).shr_u().i32(0xff).and(); else c.get(L_REG + r).i32(0xff).and();
  }
  /** store the value in local `src` into register r (size-aware) */
  storeRegFrom(size, r, src) {
    const c = this.c;
    if (size === 4) { c.get(src).set(L_REG + r); return; }
    if (size === 2) { c.get(L_REG + r).i32(-0x10000).and().get(src).i32(0xffff).and().or().set(L_REG + r); return; }
    if (r >= 4) c.get(L_REG + r - 4).i32(~0xff00).and().get(src).i32(0xff).and().i32(8).shl().or().set(L_REG + r - 4);
    else c.get(L_REG + r).i32(-0x100).and().get(src).i32(0xff).and().or().set(L_REG + r);
  }
  /** push the effective address of memory operand o */
  ea(o) {
    const c = this.c;
    let first = true;
    if (o.base >= 0) { c.get(L_REG + o.base); first = false; }
    if (o.index >= 0) { c.get(L_REG + o.index); if (o.scale > 1) c.i32(Math.log2(o.scale)).shl(); if (!first) c.add(); first = false; }
    if (o.disp !== 0 || first) { c.i32(o.disp); if (!first) c.add(); first = false; }
    if (o.a16) c.i32(0xffff).and();
    if (o.seg === SEG.FS) c.get(L_FS).add();
    else if (o.seg === SEG.GS) c.get(L_STATE).i32load(ST.GS_BASE).add();
  }
  /**
   * The displacement of memory operand o that the access's memarg offset can carry instead of an i32.add (opts.memarg;
   * 0: none). V8 adds a memarg offset to the zero-extended 32-bit index in the x64 addressing mode ([mem + base + disp]),
   * where `base + disp` computed in WebAssembly first costs an instruction of its own (lea; checked on the machine code,
   * docs/jit-code-shape.md); with an index register the lea is there either way ([base + index*s + disp] or not), so
   * only [base + disp] forms are folded. Exactness: x86 wraps the address at 32 bits, the memarg offset does not — the
   * two differ only when base + disp >= 2^32, where the folded access traps (past the 2 GiB memory) instead of
   * reaching base + disp - 2^32 < disp. With 0 < disp < NULL_PAGE_END that address is in the null page, never mapped by
   * Windows: the access faults there too (only less precisely: a WebAssembly trap; in the default nullPage 'writes'
   * mode an unfolded read there returned zeros). A larger displacement (an absolute address plus a register holding
   * a negative offset: table[-1]) could reach real memory: not folded. Not in an if-converted arm (its loads read
   * address 0 unless the arm is taken, see loadMem) nor with a 16-bit address or an FS/GS base.
   */
  foldDisp(o) {
    return this.memarg && !this.spec && o.base >= 0 && o.index < 0 && !o.a16 && o.seg !== SEG.FS && o.seg !== SEG.GS &&
      o.disp > 0 && o.disp < NULL_PAGE_END ? o.disp : 0;
  }
  /** push the effective address of o less the displacement returned, which the access adds in its memarg (foldDisp) */
  eaOff(o) {
    const d = this.foldDisp(o);
    if (d) { this.c.get(L_REG + o.base); return d; }
    this.ea(o); return 0;
  }
  /**
   * Push the address for a store to memory operand o and return the memarg offset to store at: a store addressed by
   * ESP alone (no SMC check, see smcCheck) with its displacement folded (foldDisp); otherwise the EA in L_TA (eaTo)
   * for the store's SMC check, offset 0.
   */
  storeAddr(o) {
    const { off, addr } = this.storeAddrLater(o);
    addr(); return off;
  }
  /** storeAddr in two steps: the EA computed now (unless folded), `addr()` pushing the address where the store is */
  storeAddrLater(o) {
    const off = o.base === 4 ? this.foldDisp(o) : 0;
    if (!off) this.eaTo(o);
    const c = this.c, l = off ? L_REG + 4 : L_TA;
    return { off, addr: () => { c.get(l); } };
  }
  /** address on stack -> value (`signed`: an 8 / 16-bit value sign-extended by the load itself; `off`: see foldDisp) */
  loadMem(size, signed = false, off = 0) {
    const c = this.c;
    if (this.spec) { // (an if-converted arm: see emitIfcvt)
      if (this.specCheck) { // (a null-page load on the path taken: noted — it reads address 0 too — and the arms' effects undone after them, see emitIfcvt)
        c.tee(L_NCK); this.unmappedTest(); c.get(L_IC); if (this.spec === 2) c.eqz();
        c.and().get(L_SPECF).or().set(L_SPECF);
        c.get(L_NCK).i32(0).get(L_IC); if (this.spec === 2) c.eqz();
        c.get(L_NCK); this.unmappedTest(); c.eqz().and().select();
      } else { c.i32(0).get(L_IC); if (this.spec === 2) c.eqz(); c.select(); }
    }
    if (size === 4) c.i32load(off, 0); else if (size === 2) { if (signed) c.i32load16s(off); else c.i32load16u(off); } else if (signed) c.i32load8s(off); else c.i32load8u(off);
  }
  /** (addr, value) on stack -> store (`off`: see storeAddr) */
  storeMem(size, off = 0) {
    const c = this.c;
    if (size === 4) c.i32store(off, 0); else if (size === 2) c.i32store16(off); else c.i32store8(off);
  }
  /** push operand value (zero-extended to 32) */
  loadOp(o) {
    const c = this.c;
    switch (o.t) {
      case OT.REG: this.loadReg(o.size, o.r); return;
      case OT.MEM: { const off = this.eaOff(o); this.loadMem(o.size, false, off); return; }
      case OT.IMM: c.i32(o.size === 4 ? o.v | 0 : o.v & MASK[o.size]); return;
      case OT.SEG: c.get(L_STATE).i32load16u(ST.SEG + 2 * o.r); return;
    }
    throw new Error('loadOp: bad operand');
  }
  /** load a memory operand's EA into L_TA (for read-modify-write) */
  eaTo(o) { this.ea(o); this.c.set(L_TA); }
  /** store local `src` to operand o; for MEM operands the EA must already be in L_TA */
  storeOpFrom(o, src, insn) {
    const c = this.c;
    if (o.t === OT.REG) { this.storeRegFrom(o.size, o.r, src); return; }
    if (o.t === OT.MEM) { c.get(L_TA).get(src); this.storeMem(o.size); this.smcCheck(insn); return; }
    throw new Error('storeOp: bad operand');
  }
  /**
   * Page number on the stack -> a value that is non-zero iff the page's SMC map byte is (translated code on the page
   * or the next one, or a watch). The byte is shifted to the top of the word rather than tested directly: V8
   * (TurboFan, x64) turns `if (i32.load8_u ...)` into a movzx load, kept for its out-of-bounds trap, plus a
   * `cmpb [mem], 0` that reads the byte again — two loads per check where the shift leaves one (movzx ; shl ; jnz).
   * The check follows every store not addressed by ESP (tools/bench/memop-bench.mjs, a `mov [edi+4], eax` over an empty
   * loop: 0.63 -> 0.37 ns per store, 0.15 without any check).
   * `shift` 30 keeps SMC_CODE | SMC_WATCH only (the byte's other bits leave the word).
   */
  smcFlag(shift = 24) { this.c.i32load8u(SMC_MAP_BASE).i32(shift).shl(); }
  /**
   * After a string store (MOVS/STOS, single or repeated) from the EDI saved in local `start` to the current
   * EDI, either direction: exit with SMC (the instruction completed, EXIT_LEN = the range length) when a page
   * of the range holds translated code.
   */
  smcRange(start, insn) {
    if (!this.smc) return;
    const c = this.c;
    c.get(start).get(L_REG + 7).ne();
    const any = c.if_();
    c.get(start).get(L_REG + 7).get(start).get(L_REG + 7).lt_u().select().i32(4).sub().set(L_TA); // lo (an element either side)
    c.get(start).get(L_REG + 7).get(start).get(L_REG + 7).gt_u().select().i32(4).add().set(L_T5); // hi
    c.get(L_TA).i32(12).shr_u().set(L_TV);
    const done = c.block(); const lp = c.loop();
    c.get(L_TV); this.smcFlag(30); // (every page of the range is tested: SMC_NEXT is not needed)
    const hit = c.hint(false).if_();
    c.get(L_STATE).get(L_TA).i32store(ST.EXIT_ARG); c.get(L_STATE).get(L_T5).get(L_TA).sub().i32store(ST.EXIT_LEN);
    this.exitCode(EXIT.SMC, insn.next); // (the lazy state kept whole: see deadFlagsExit)
    c.end(); void hit;
    c.get(L_TV).i32(1).add().tee(L_TV).i32(12).shl().get(L_T5).lt_u().br_if(lp);
    c.end(); c.end(); void done;
    c.end(); void any;
  }
  /**
   * After a `bytes`-wide store through L_TA (default: the size of the instruction's memory operand): exit with SMC
   * when the store wrote a page holding translated code (or a watched page) — one map byte read on the hot path, the
   * byte of the store's first page, whose SMC_NEXT bit tells the next page holds code: only then (a rare, cold path)
   * does the store's end decide, so an unaligned store crossing into a code page is caught too (it used to be only
   * for the 16-byte and larger forms, by a second check on every store). Stores addressed by ESP alone (the stack:
   * locals and arguments without a frame pointer) are not checked, like PUSH: stacks do not hold code.
   */
  smcCheck(insn, bytes) {
    if (!this.smc || !insn) return;
    const m = insn.ops.find((o) => o.t === OT.MEM);
    if (m && (m.base === 4 || (this.smcEbp && this.ebpStack && m.base === 5 && (m.disp | 0) >= -0x4000 && (m.disp | 0) <= 0x4000)) && m.index < 0 && !m.a16 && m.seg !== SEG.FS && m.seg !== SEG.GS) return;
    bytes ??= m && m.size > 0 ? m.size : 1;
    const c = this.c;
    let g = null;
    if (this.smcPlan && !this.spec) {
      const gm = this.smcPlan.member.get(insn);
      if (gm && !gm.broken && gm.done && bytes <= gm.members.get(insn)) { this.stats.smcGrouped = (this.stats.smcGrouped ?? 0) + 1; return; } // (covered by its leader)
      g = this.smcPlan.lead.get(insn) ?? null;
      if (g && (g.broken || g.done || bytes > g.leadBytes)) { g.broken = true; g = null; }
    }
    if (g) { c.get(L_TA); if (g.lo !== g.leadDisp) c.i32((g.lo - g.leadDisp) | 0).add().i32(0x7fffffff).and(); c.i32(12).shr_u(); } // (the span's first page; r + lo below 0 — a null pointer with a negative field — wraps to the never-mapped pages above USER_END)
    else c.get(L_TA).i32(12).shr_u();
    this.stats.smcChecks = (this.stats.smcChecks ?? 0) + 1;
    this.smcFlag();
    const i = c.hint(false).if_();
    // (a plain store: a page never mapped takes the same exit, with the instruction's start — Jit.run undoes the store
    // and raises the fault there, see NC_STORE_SMC)
    const nullStore = this.nullPage && (NC_STORE_SMC.has(insn.op) || (this.nullPage === 'writes' && NC_RMW_SMC.has(insn.op)));
    // (cold) this page, or the next one when the store reaches it
    c.get(L_TA).i32(12).shr_u().i32load8u(SMC_MAP_BASE).i32(SMC_CODE | SMC_WATCH | (nullStore ? SMC_NULL : 0)).and();
    if (bytes > 1) c.get(L_TA).i32(0xfff).and().i32(0x1000 - bytes).gt_u().or();
    const hit = c.if_();
    c.get(L_STATE).get(L_TA).i32store(ST.EXIT_ARG);
    if (bytes > 16 || nullStore) c.get(L_STATE).i32(bytes).i32store(ST.EXIT_LEN); // (the range the host invalidates: 16 bytes by default)
    if (nullStore) c.get(L_STATE).i32(insn.addr).i32store(ST.EXIT_PC);
    this.exitCode(EXIT.SMC, insn.next); // (the instruction's own flags are in the lazy state: see binArith, deadFlagsExit)
    c.end(); void hit;
    if (g) {
      // (the group's span, from its first page: translated code, a watch or a page never mapped there or, when the span
      // crosses into the next page, there — leave after the leader; the rest of the block is checked from its new entry)
      const M = SMC_CODE | SMC_WATCH | SMC_NULL;
      c.get(L_TA); if (g.lo !== g.leadDisp) c.i32((g.lo - g.leadDisp) | 0).add().i32(0x7fffffff).and(); c.set(L_T5);
      c.get(L_T5).i32(12).shr_u().i32load8u(SMC_MAP_BASE).i32(M).and();
      c.get(L_T5).i32(0xfff).and().i32(0x1000 - (g.hiEnd - g.lo)).gt_u();
      const cross = c.if_(T.i32); c.get(L_T5).i32(12).shr_u().i32load8u(SMC_MAP_BASE + 1).i32(M).and(); c.else_(); c.i32(0); c.end(); void cross;
      c.or();
      const span = c.if_(); this.count(PF.smcGroupExit); this.exitTo(insn.next); c.end(); void span;
      g.done = true;
      this.stats.smcGroups = (this.stats.smcGroups ?? 0) + 1;
    }
    c.end(); void i;
  }

  // ------------------------------------------------------------------ flags
  setLazy(kind, size) { this.c.i32((kind << 2) | SZLOG[size]).set(L_LZOP); this.lz = { kind, sz: SZLOG[size] }; }
  /** Ensure L_EFLAGS holds the real flags (lazy op = NONE). */
  materialize() {
    if (this.lz && this.lz.kind === LZ.NONE) return;
    const c = this.c;
    if (this.lz === null) {
      // runtime: only call when needed
      c.get(L_LZOP);
      const i = c.if_();
      this.count(PF.flagsNull);
      c.get(L_LZOP).get(L_LZRES).get(L_LZA).get(L_LZB).get(L_EFLAGS).call(IMP_FLAGS).set(L_EFLAGS);
      c.i32(0).set(L_LZOP);
      c.end(); void i;
    } else if (this.lz.kind === -1) {
      this.count(PF.flagsSlowArm);
      c.get(L_LZOP).get(L_LZRES).get(L_LZA).get(L_LZB).get(L_EFLAGS).call(IMP_FLAGS).set(L_EFLAGS);
      c.i32(0).set(L_LZOP);
    } else {
      this.count(PF.flagsStatic);
      this.materializeInline(this.lz);
      c.i32(0).set(L_LZOP);
    }
    this.lz = { kind: LZ.NONE, sz: 2 };
  }
  /**
   * L_EFLAGS <- the six arithmetic flags of a lazy state whose kind is known at translation time, inline (the
   * flags helper's formulas, runtime.js materializeFlags; lazy values already masked to the size): no call.
   */
  materializeInline(lz) {
    const c = this.c, k = lz.kind, bits = 8 << lz.sz, sign = SIGN[1 << lz.sz];
    c.get(L_EFLAGS).i32(~(F.CF | F.PF | F.AF | F.ZF | F.SF | F.OF)).and();
    // CF
    if (k === LZ.SHL) this.pushShlCarry(bits); else this.pushCarry(lz);
    c.or();
    // OF (bit 11)
    if (k === LZ.SHL) { c.get(L_LZRES).i32(sign).and().i32(0).ne(); this.pushShlCarry(bits); c.xor(); }
    else this.pushOverflowOf(lz);
    c.i32(11).shl().or();
    // AF (bit 4)
    switch (k) {
      case LZ.ADD: c.get(L_LZRES).get(L_LZB).sub().get(L_LZB).xor().get(L_LZRES).xor().i32(0x10).and().or(); break; // (a = res - b: see LZA_FREE)
      case LZ.SUBR: c.get(L_LZRES).get(L_LZB).add().get(L_LZB).xor().get(L_LZRES).xor().i32(0x10).and().or(); break; // (a = res + b)
      case LZ.SUB: case LZ.ADC: case LZ.SBB: c.get(L_LZA).get(L_LZB).xor().get(L_LZRES).xor().i32(0x10).and().or(); break;
      case LZ.INC: c.get(L_LZRES).i32(0xf).and().eqz().i32(4).shl().or(); break;
      case LZ.DEC: c.get(L_LZRES).i32(0xf).and().i32(0xf).eq().i32(4).shl().or(); break;
      case LZ.NEG: c.get(L_LZRES).i32(0xf).and().i32(0).ne().i32(4).shl().or(); break; // (-a & 0xf == 0 iff a & 0xf == 0)
      default: break; // 0
    }
    // ZF (bit 6): BSF's is its source being zero (L_LZA), the others' the result being zero
    if (k === LZ.BSF) c.get(L_LZA).i32(0).ne(); else c.get(L_LZRES).eqz();
    c.i32(6).shl().or();
    // SF (bit 7)
    c.get(L_LZRES).i32(sign).and().i32(0).ne().i32(7).shl().or();
    // PF (bit 2): even parity of the low byte
    c.get(L_LZRES).i32(0xff).and().popcnt().i32(1).and().eqz().i32(2).shl().or();
    c.set(L_EFLAGS);
  }
  /** SHL's CF: the last bit shifted out, a >> (bits - count) (count == bits: a & 1; count > bits: 0) */
  pushShlCarry(bits) {
    const c = this.c;
    if (bits === 32) { c.get(L_LZA).i32(32).get(L_LZB).sub().shr_u().i32(1).and(); return; } // count 1..31
    c.get(L_LZA).i32(bits).get(L_LZB).sub().i32(31).and().shr_u().i32(1).and();
    c.i32(0).get(L_LZB).i32(bits).le_u().select();
  }
  /** arithmetic flags (FL_*) a later instruction may read, after the instruction being emitted */
  flagsLive() { return this.flagsAfter[this.insnIdx - 1]; }
  /**
   * The instruction being emitted defines all six arithmetic flags (FCOMI, COMISS, POPF...): the pending lazy
   * state is dropped instead of materialized (its values can no longer be observed); L_EFLAGS keeps the
   * other bits.
   */
  discardFlags() {
    if (this.lz && this.lz.kind === LZ.NONE) return;
    this.c.i32(0).set(L_LZOP);
    this.lz = { kind: LZ.NONE, sz: 2 };
  }
  /** push CF (0/1) */
  pushCF() {
    const c = this.c;
    const lz = this.lz;
    if (lz && lz.kind === LZ.SUB) { c.get(L_LZA).get(L_LZB).lt_u(); return; }
    if (lz && lz.kind === LZ.SUBR) { this.pushCarry(lz); return; }
    if (lz && lz.kind === LZ.ADD) { c.get(L_LZRES).get(L_LZB).lt_u(); return; }
    if (lz && lz.kind === LZ.LOGIC) { c.i32(0); return; }
    if (lz && (lz.kind === LZ.INC || lz.kind === LZ.DEC)) { c.get(L_LZB).i32(1).and(); return; }
    if (lz && (lz.kind === LZ.ADC || lz.kind === LZ.SBB || lz.kind === LZ.NEG)) { this.pushCarryOf(lz); return; }
    if (lz === null) { this.pushCondDynamic(2); return; } // CF = condition B
    this.materialize();
    c.get(L_EFLAGS).i32(1).and();
  }
  /**
   * Condition cc when the lazy flag state is unknown at translation time (a block that tests flags
   * set by its predecessors): dispatch on the run-time lazy op (L_LZOP = kind << 2 | size) to an
   * inline computation for every kind pushCond evaluates inline (flags already materialized, and the
   * lazy kinds of lazyCondInline); lazy ops whose code is identical (ZF of any kind, CF of a subtraction
   * of any size...) share one arm. Only the other kinds (none left: see CF_INLINE) would call the flags helper.
   * When the block's predecessors in the region agree on the lazy op (b.lzPred), that op is tested first and its
   * condition evaluated inline (a compare and a predictable branch before the indirect jump). The lazy state is
   * left as is.
   */
  pushCondDynamic(cc) {
    const c = this.c, base = cc >> 1;
    const pred = this.insnIdx - 1 <= this.lzPredUntil ? this.lzPred : -1;
    if (pred > 0 && lazyCondInline(base, pred >> 2)) {
      // the lazy op every in-region predecessor leaves (regionLazyPrediction): tested first, inline
      c.get(L_LZOP).i32(pred).eq();
      c.hint(true).if_(T.i32);
      this.lz = { kind: pred >> 2, sz: pred & 3 }; this.pushCond(cc);
      c.else_();
      this.lzPred = -1; this.pushCondDynamic(cc); // (the full dispatch, which leaves this.lz null)
      this.lzPred = pred;
      c.end();
      return;
    }
    // arms by generated code: each candidate lazy op is emitted into a scratch body, identical bytes share an arm
    const byCode = new Map();
    const scratch = (this.armScratch ??= new Code());
    const add = (op, lz) => {
      scratch.reset(); this.c = scratch; this.lz = lz; this.pushCond(cc); this.c = c;
      const key = String.fromCharCode.apply(null, scratch.buf.subarray(0, scratch.len));
      let arm = byCode.get(key);
      if (!arm) byCode.set(key, (arm = { lz, ops: [] }));
      arm.ops.push(op);
    };
    add(0, { kind: LZ.NONE, sz: 2 });
    let allInline = true;
    for (let kind = 1; kind <= LZ_KINDS_MAX; kind++) {
      if (!lazyCondInline(base, kind)) { allInline = false; continue; }
      for (const sz of [0, 1, 2]) add((kind << 2) | sz, { kind, sz });
    }
    const arms = [...byCode.values()];
    const done = c.block(T.i32);
    const slow = allInline ? null : c.block();
    for (let k = arms.length - 1; k >= 0; k--) arms[k].label = c.block();
    // every lazy kind inline: no helper call in the function (a call site, even never taken, makes V8 spill the
    // values live across it on every path). The remaining table entries (no translation writes such an L_LZOP)
    // share the NONE arm: EFLAGS as is, what the flags helper returns for an unknown kind.
    const other = slow ?? arms[0].label;
    const table = new Array(Math.max(...arms.flatMap((a) => a.ops)) + 1).fill(other);
    for (const a of arms) for (const op of a.ops) table[op] = a.label;
    c.get(L_LZOP).br_table(table, other);
    for (const a of arms) {
      c.end(); // a.label
      this.lz = a.lz; this.pushCond(cc);
      c.br(done);
    }
    if (slow) {
      c.end(); // slow: another lazy kind
      this.lz = { kind: -1, sz: 2 }; this.materialize(); this.pushCond(cc); // flags helper, then EFLAGS
    }
    c.end(); // done
    this.lz = null;
  }
  /** CF (0/1) of a lazy kind of CF_INLINE (the flags helper's formulas, lazy values already masked to the size) */
  pushCarry(lz) {
    const c = this.c;
    switch (lz.kind) {
      case LZ.SUB: c.get(L_LZA).get(L_LZB).lt_u(); return;
      case LZ.SUBR: this.pushSubrA(lz); c.get(L_LZB).lt_u(); return; // (a <u b)
      case LZ.ADD: c.get(L_LZRES).get(L_LZB).lt_u(); return; // (res <u a iff res <u b: a carry out of a + b)
      case LZ.LOGIC: case LZ.BSF: c.i32(0); return;
      case LZ.INC: case LZ.DEC: case LZ.IMUL: c.get(L_LZB).i32(1).and(); return;
      case LZ.SHR: case LZ.SAR: c.get(L_LZA).get(L_LZB).i32(1).sub().shr_u().i32(1).and(); return;
      case LZ.MUL: c.get(L_LZA).i32(0).ne(); return;
      case LZ.SHLD: c.get(L_LZA).i32(1).and(); return;
      case LZ.SHL: this.pushShlCarry(8 << lz.sz); return;
      default: this.pushCarryOf(lz); // ADC, SBB, NEG
    }
  }
  /** OF (0/1) of a lazy kind of OF_INLINE */
  pushOverflowOf(lz) {
    const c = this.c, sign = SIGN[1 << lz.sz];
    switch (lz.kind) {
      case LZ.ADD: c.get(L_LZRES).get(L_LZB).sub().get(L_LZRES).xor().get(L_LZB).get(L_LZRES).xor().and().i32(sign).and().i32(0).ne(); return; // (a = res - b)
      case LZ.ADC: c.get(L_LZA).get(L_LZRES).xor().get(L_LZB).get(L_LZRES).xor().and().i32(sign).and().i32(0).ne(); return;
      case LZ.SUB: case LZ.SBB: c.get(L_LZA).get(L_LZB).xor().get(L_LZA).get(L_LZRES).xor().and().i32(sign).and().i32(0).ne(); return;
      case LZ.SUBR: this.pushSubrA(lz); c.get(L_LZB).xor(); this.pushSubrA(lz); c.get(L_LZRES).xor().and().i32(sign).and().i32(0).ne(); return; // (a = res + b, twice: no temporary)
      case LZ.LOGIC: case LZ.SAR: case LZ.BSF: c.i32(0); return;
      case LZ.INC: c.get(L_LZRES).i32(sign | 0).eq(); return;
      case LZ.DEC: c.get(L_LZRES).i32((sign - 1) | 0).eq(); return;
      case LZ.NEG: c.get(L_LZRES).i32(sign | 0).eq(); return; // (-a == a == sign)
      case LZ.SHR: c.get(L_LZA).i32(sign).and().i32(0).ne(); return;
      case LZ.MUL: c.get(L_LZA).i32(0).ne(); return;
      case LZ.SHL: c.get(L_LZRES).i32(sign).and().i32(0).ne(); this.pushShlCarry(8 << lz.sz); c.xor(); return;
      default: c.get(L_LZB).i32(1).and(); // IMUL, SHLD
    }
  }
  /** the first operand of a SUBR lazy state, (res + b) masked to its size (see LZA_FREE) */
  pushSubrA(lz) { const c = this.c; c.get(L_LZRES).get(L_LZB).add(); if (lz.sz !== 2) c.i32(MASK[1 << lz.sz]).and(); }
  /**
   * CF of the lazy kinds ADC/SBB/NEG: NEG: a != 0; ADC: res <u a | cin & res == a; SBB: a <u b | cin & a == b, the
   * carry-in being (res - a - b) / (a - b - res) masked to the operand size.
   */
  pushCarryOf(lz) {
    const c = this.c;
    if (lz.kind === LZ.NEG) { c.get(L_LZRES).i32(0).ne(); return; } // (-a != 0 iff a != 0)
    const [x, y] = lz.kind === LZ.ADC ? [L_LZRES, L_LZA] : [L_LZA, L_LZB];
    c.get(x).get(y).lt_u();
    if (lz.kind === LZ.ADC) c.get(L_LZRES).get(L_LZA).sub().get(L_LZB).sub(); else c.get(L_LZA).get(L_LZB).sub().get(L_LZRES).sub();
    if (lz.sz !== 2) c.i32(MASK[1 << lz.sz]).and();
    c.i32(0).ne().get(x).get(y).eq().and().or();
  }
  /** push condition cc (0/1) */
  pushCond(cc) {
    const c = this.c;
    const lz = this.lz;
    const fc = this.fcmp;
    if (fc && fc.blk === this.cur && fc.at === this.insnIdx) { this.pushFcmpCond(cc, fc); return; }
    if (lz === null) { this.pushCondDynamic(cc); return; }
    const neg = cc & 1;
    const base = cc >> 1;
    const sx = (loc, sz) => { c.get(loc); if (sz === 0) c.extend8_s(); else if (sz === 1) c.extend16_s(); };
    const sign = lz ? SIGN[1 << lz.sz] : 0;
    let done = false;
    if (lz && lz.kind !== LZ.NONE) {
      const k = lz.kind;
      switch (base) {
        case 2: c.get(L_LZRES).eqz(); done = true; break; // E
        case 4: c.get(L_LZRES).i32(sign).and().i32(0).ne(); done = true; break; // S
        case 1: if (k === LZ.SUB) { c.get(L_LZA).get(L_LZB).lt_u(); done = true; } else if (k === LZ.ADD) { c.get(L_LZRES).get(L_LZB).lt_u(); done = true; } else if (k === LZ.LOGIC) { c.i32(0); done = true; } else if (k === LZ.INC || k === LZ.DEC) { c.get(L_LZB).i32(1).and(); done = true; } else if (k === LZ.ADC || k === LZ.SBB || k === LZ.NEG) { this.pushCarryOf(lz); done = true; } break; // B
        case 3: if (k === LZ.SUB) { c.get(L_LZA).get(L_LZB).le_u(); done = true; } else if (k === LZ.LOGIC) { c.get(L_LZRES).eqz(); done = true; } break; // BE
        case 6: if (k === LZ.SUB) { sx(L_LZA, lz.sz); sx(L_LZB, lz.sz); c.lt_s(); done = true; } else if (k === LZ.LOGIC) { c.get(L_LZRES).i32(sign).and().i32(0).ne(); done = true; } break; // L
        case 7: if (k === LZ.SUB) { sx(L_LZA, lz.sz); sx(L_LZB, lz.sz); c.le_s(); done = true; } else if (k === LZ.LOGIC) { sx(L_LZRES, lz.sz); c.i32(0).le_s(); done = true; } break; // LE
        case 0: if (k === LZ.LOGIC) { c.i32(0); done = true; } break; // O
      }
      if (!done && lazyCondInline(base, k)) {
        // generic inline evaluation from the lazy values
        const zf = () => c.get(L_LZRES).eqz(), sf = () => c.get(L_LZRES).i32(sign).and().i32(0).ne();
        switch (base) {
          case 0: this.pushOverflowOf(lz); break;
          case 1: this.pushCarry(lz); break;
          case 3: this.pushCarry(lz); zf(); c.or(); break;
          case 5: c.get(L_LZRES).i32(0xff).and().popcnt().i32(1).and().eqz(); break; // PF: even parity of the low byte
          case 6: sf(); this.pushOverflowOf(lz); c.xor(); break;
          case 7: sf(); this.pushOverflowOf(lz); c.xor(); zf(); c.or(); break;
        }
        done = true;
      }
    }
    if (!done) {
      this.materialize();
      switch (base) {
        case 0: c.get(L_EFLAGS).i32(F.OF).and().i32(0).ne(); break;
        case 1: c.get(L_EFLAGS).i32(F.CF).and().i32(0).ne(); break;
        case 2: c.get(L_EFLAGS).i32(F.ZF).and().i32(0).ne(); break;
        case 3: c.get(L_EFLAGS).i32(F.CF | F.ZF).and().i32(0).ne(); break;
        case 4: c.get(L_EFLAGS).i32(F.SF).and().i32(0).ne(); break;
        case 5: c.get(L_EFLAGS).i32(F.PF).and().i32(0).ne(); break;
        case 6: c.get(L_EFLAGS).i32(7).shr_u().get(L_EFLAGS).i32(11).shr_u().xor().i32(1).and(); break; // SF^OF
        case 7: c.get(L_EFLAGS).i32(7).shr_u().get(L_EFLAGS).i32(11).shr_u().xor().i32(1).and().get(L_EFLAGS).i32(6).shr_u().i32(1).and().or(); break;
      }
    }
    if (neg) c.eqz();
  }
  /**
   * Condition cc straight from the operands of the COMISS/UCOMISS/COMISD/UCOMISD just before (this.fcmp, set by
   * translate-sse-float.js: locals fc.a / fc.b of type fc.p, 'f32' or 'f64'): ZF,PF,CF = 111 unordered, 000
   * a > b, 001 a < b, 100 a == b; OF, SF (and AF) 0. With the IEEE comparisons (false when unordered):
   * CF = !(a >= b), ZF = !(a < b || a > b), CF|ZF = !(a > b), PF = !(a >= b || a < b); O, S, L are never
   * set, LE is ZF. The instruction's EFLAGS update is skipped when nothing reads the flags after the consumer.
   */
  pushFcmpCond(cc, fc) {
    const c = this.c, p = fc.p;
    const cmp = (op) => { c.get(fc.a).get(fc.b)[p + op](); };
    let inv = cc & 1; // result to invert
    switch (cc >> 1) {
      case 0: case 4: case 6: c.i32(inv); return; // O, S, L: 0 (negated: 1)
      case 1: cmp('ge'); inv ^= 1; break; // B: !(a >= b)
      case 3: cmp('gt'); inv ^= 1; break; // BE: !(a > b)
      case 2: case 7: cmp('lt'); cmp('gt'); c.or(); inv ^= 1; break; // E, LE: !(a < b || a > b)
      default: cmp('ge'); cmp('lt'); c.or(); inv ^= 1; break; // P: unordered
    }
    if (inv) c.eqz();
  }
  /** Compute arithmetic flags eagerly from (res in lzRes, a in lzA, b in lzB) with kind, into EFLAGS. */
  eagerFlags(kind, size) {
    const c = this.c;
    this.count(PF.flagsEager);
    c.i32((kind << 2) | SZLOG[size]).get(L_LZRES).get(L_LZA).get(L_LZB).get(L_EFLAGS).call(IMP_FLAGS).set(L_EFLAGS);
    c.i32(0).set(L_LZOP);
    this.lz = { kind: LZ.NONE, sz: 2 };
  }

  // ------------------------------------------------------------------ blocks
  emitBlock(b, nextBlock) {
    this.lz = null; // unknown at block entry
    this.stValid = 0; // bit i: the tag of ST(i) is known set (a store in this block set it), x87 regions
    this.stShift = this.planOf(b.index); // pending static rotation of the x87 locals (see stLocal), x87 regions
    this.f32Mask = this.f32RawMask = 0; // x87 locals whose value is in the f32 shadow (see materializeF32)
    this.g24Mask = 0; // x87 locals known to hold a value whose significand fits in 24 bits (translate-x87.js narrow)
    this.rngMask = 0; // x87 locals whose exponent bounds are known (translate-x87.js rngOf)
    this.tagSet = this.tagClr = 0; // pending tag word changes (see applyTags)
    this.c1Clear = false; // the status word's C1 known clear (translate-x87.js: cleared once per block)
    this.mmClean = false; // (see mmxTopOnce)
    this.insnIdx = 0; // instructions of the block emitted so far (charged to the budget at an exit)
    this.fcmp = null; // a float compare whose condition the next instruction evaluates directly (see pushFcmpCond)
    this.xsValid = this.xsDirty = this.xdValid = this.xdDirty = 0; // XMM lane-0 shadows (see xmmShadowSync)
    this.cur = b.index;
    // a copy or fill loop (bulkLoopOf): its top first, then the iterations in an inner loop its back edge goes round
    // (see jumpTo: the top runs once per entry into the loop, not once per iteration)
    this.bulkLoop = null;
    if (this.loopBulk && !this.ifcvt && b.term === TERM_JCC) {
      if (b.bulk === undefined) b.bulk = bulkLoopOf(b);
      if (b.bulk) { this.emitBulkLoop(b, b.bulk); this.bulkLoop = { idx: b.index, label: this.c.loop() }; }
    }
    if (this.counterBase >= 0) { const a = this.counterBase + 4 * b.index; this.c.i32(0).i32(0).i32load(a).i32(1).add().i32store(a); }
    else if (this.opts.countSlots) { const a = this.opts.countSlots.get(this.mem, b.eip); if (a >= 0) this.c.i32(0).i32(0).i32load(a).i32(1).add().i32store(a); }
    if (this.visitAt !== null && this.visitAt[b.index] >= 0) {
      // (stats.visitSites: the body offset of each flag address, a 5-byte LEB — the area is above 2^28 —: see patchVisitSlots)
      this.c.i32(0).i32(1); (this.stats.visitSites ??= []).push(b.eip, this.c.len + 2); this.c.i32store8(this.visitAt[b.index]);
    }
    // the predicted lazy op at entry (regionLazyPrediction) holds up to the block's first instruction changing it
    this.lzPred = b.lzPred ?? -1;
    this.lzPredUntil = 0;
    if (this.lzPred >= 0) while (this.lzPredUntil < b.insns.length && LZ_KEEP.has(b.insns[this.lzPredUntil].op)) this.lzPredUntil++;
    // flags live after each instruction of the block
    // (one buffer for every block: an array each was a twentieth of emitBlock; an if-converted arm has its own)
    if (b.insns.length > this.flagsBuf.length) this.flagsBuf = new Uint8Array(2 * b.insns.length);
    const live = (this.flagsAfter = this.flagsBuf);
    for (let i = b.insns.length - 1, l = b.flagsOut ?? FL_ALL; i >= 0; i--) { live[i] = l; l = flagsLiveBefore(b.insns[i], l); }
    /** x87 mode (cw & 0xf00) known at this point of the emission, or null (L_FPC tested at run time) */
    this.fpcStatic = this.fpcAssume; // (entries and in-region transfers are checked: see fpuModeGuard)
    const ifc = this.ifcvt && b.term === TERM_JCC ? this.ifcvtPlan(b) : null;
    this.ncPlan = this.nullPage ? planNullChecks(b.insns, this.smc, this.nullPage) : null;
    // (intra-block only: any block in blockMap can be entered externally with arbitrary EBP)
    this.ebpStack = false;
    this.smcPlan = this.smcGroup ? planSmcGroups(b.insns, false) : null;
    for (const insn of b.insns) {
      this.insnIdx++;
      if (ifc && this.insnIdx === b.insns.length) { this.emitIfcvt(insn, b, ifc); this.c.site = -1; return; } // (it jumps to the merge)
      this.emitInsn(insn, b);
    }
    this.c.site = -1; // (call statistics: block-end code)
    if (this.bulkLoop !== null) { this.c.end(); this.bulkLoop = null; } // (the inner loop of a copy or fill loop's iterations)
    // block end
    const n = b.insns.length;
    switch (b.term) {
      case TERM_NONE:
      case TERM_CALL:
      case TERM_JCC:
      case TERM_LOOP: {
        // fallthrough (terminators already emitted their taken path)
        if (b.term === TERM_CALL) return; // call emitted its own jump
        const ft = b.fallthrough;
        if (nextBlock && nextBlock.eip === ft) { // natural fallthrough into the next block's code
          this.count(PF.fallthrough);
          this.fpuModeGuard(ft, n);
          this.x87Normalize(this.planOf(nextBlock.index));
          this.charge(n); // (a loop entered by its top sees L_BLK outside its blocks: see loopPrologue)
          return;
        }
        this.jumpTo(ft, n);
        return;
      }
      case TERM_EXIT:
        // an undecodable instruction ends the block (discoverRegion): every instruction before it done, the
        // interpreter executes it — raises its fault with the exact state (no instruction's handler exits here)
        if (b.decodeError) { this.charge(n); this.exitCode(EXIT_STEP, b.fallthrough); }
        return;
      default: return; // JMP/RET/INDIRECT/EXIT emitted their own exits
    }
  }

  /**
   * The top of a copy or fill loop (bulkLoopOf, opts.loopBulk): K = the iterations after this one that go round again
   * with budget left after them (at most BULK_MAX) run at once when there are BULK_MIN of them and the memory allows it
   * — the elements copied or filled, every register the body writes set to its value after K iterations (computed from
   * the values now), K iterations charged —; then this iteration runs as translated. Otherwise nothing changes.
   */
  emitBulkLoop(b, p) {
    const c = this.c, R = (x) => L_REG + x, s = p.size, cond = p.cond, mag = Math.abs(cond.step);
    const val = (x, off) => { if (x < 0) c.i32(off); else { c.get(R(x)); if (off) c.i32(off).add(); } };
    const skip = c.block();
    // L_T2 = K: the counter's value in this iteration to zero, by its step (not reached by it: an endless loop, skipped)...
    if (cond.step > 0) c.i32(0);
    val(cond.x, cond.off); if (cond.y >= 0) c.get(R(cond.y)).sub();
    if (cond.step > 0) c.sub();
    if (mag > 1) { c.tee(L_T2).i32(mag - 1).and().br_if(skip); c.get(L_T2).i32(mag === 4 ? 2 : 1).shr_u(); }
    c.tee(L_T2).i32(BULK_MIN).lt_u().br_if(skip);
    // ... at most (budget - 1) / n: budget left after each of them
    c.get(L_ICOUNT).i32(1).sub().i32(p.n).div_s().tee(L_T3).i32(BULK_MIN).lt_s().br_if(skip);
    c.get(L_T2).get(L_T3).get(L_T2).get(L_T3).lt_u().select().tee(L_T2).i32(BULK_MAX).get(L_T2).i32(BULK_MAX).lt_u().select().set(L_T2);
    c.get(L_T2).i32(s === 4 ? 2 : s === 2 ? 1 : 0).shl().set(L_T3); // (the bytes)
    // L_T4 = the destination, L_T5 = the source: within [64 KiB, USER_END); the destination 1 to size - 1 bytes ahead of
    // the source: one by one
    val(p.store.x, p.store.off); c.tee(L_T4).i32(NULL_PAGE_END).sub().i32(USER_END - NULL_PAGE_END).get(L_T3).sub().gt_u().br_if(skip);
    if (p.load) {
      val(p.load.x, p.load.off); c.tee(L_T5).i32(NULL_PAGE_END).sub().i32(USER_END - NULL_PAGE_END).get(L_T3).sub().gt_u().br_if(skip);
      if (s > 1) c.get(L_T4).get(L_T5).sub().i32(1).sub().i32(s - 1).lt_u().br_if(skip);
    }
    // the destination's pages: no translated code, watch or page never mapped (the stores' own exits for those)
    if (this.smc || this.nullPage) {
      c.get(L_T4).i32(12).shr_u().set(L_T7);
      c.get(L_T4).get(L_T3).add().i32(1).sub().i32(12).shr_u().set(L_TA);
      const pages = c.loop();
      c.get(L_T7).i32load8u(SMC_MAP_BASE).i32(SMC_CODE | SMC_WATCH | SMC_NULL).and().br_if(skip);
      c.get(L_T7).i32(1).add().tee(L_T7).get(L_TA).le_u().br_if(pages);
      c.end(); void pages;
    }
    /** the destination's bytes from L_T7 on: copies of its first ones, doubling (a pattern of L_T7 bytes repeated) */
    const repeat = () => {
      const lp = c.loop();
      c.get(L_T4).get(L_T7).add().get(L_T4);
      c.get(L_T7).get(L_T3).get(L_T7).sub().get(L_T7).get(L_T3).get(L_T7).sub().lt_u().select().tee(L_TA).memcopy();
      c.get(L_T7).get(L_TA).add().tee(L_T7).get(L_T3).lt_u().br_if(lp);
      c.end(); void lp;
    };
    if (p.load) {
      // forward element order: memmove's result, but for a destination less than the length ahead of the source, where
      // each element reads one copied before: the first L_T6 bytes repeated
      c.get(L_T4).get(L_T5).sub().tee(L_T6).i32(1).sub().get(L_T3).i32(1).sub().lt_u();
      const ov = c.if_();
      c.get(L_T4).get(L_T5).get(L_T6).memcopy(); c.get(L_T6).set(L_T7); repeat();
      c.else_();
      c.get(L_T4).get(L_T5).get(L_T3).memcopy();
      c.end(); void ov;
    } else {
      val(p.fill.x, p.fill.off); c.set(L_T5);
      if (s === 1) c.get(L_T4).get(L_T5).get(L_T3).memfill();
      else {
        // one byte repeated (a zeroing): memory.fill; else the element stored once and repeated
        c.get(L_T5).i32(0xff).and().i32(s === 4 ? 0x01010101 : 0x0101).mul().get(L_T5); if (s === 2) c.i32(0xffff).and();
        c.eq();
        const one = c.if_();
        c.get(L_T4).get(L_T5).get(L_T3).memfill();
        c.else_();
        c.get(L_T4).get(L_T5); if (s === 4) c.i32store(0, 0); else c.i32store16(0);
        c.i32(s).set(L_T7); repeat();
        c.end(); void one;
      }
    }
    // the registers the body writes, as after K iterations (all computed from the values now, then set)
    for (const [r, v] of p.regs) {
      if (v.ld) { // the element the last of them loaded: the one it stored
        c.get(L_T4).get(L_T3).add().i32(s).sub();
        if (s === 4) c.i32load(0, 0); else if (s === 2) c.i32load16u(0); else c.i32load8u(0);
        if (s < 4) c.get(R(r)).i32(s === 1 ? ~0xff : ~0xffff).and().or();
      } else if (v.x < 0) c.i32(v.off);
      else { // (the register x's value at the start of iteration K - 1, plus off)
        const st = p.steps[v.x];
        c.get(R(v.x));
        if (st === 1) c.get(L_T2).add(); else if (st === -1) c.get(L_T2).sub(); else if (st) c.get(L_T2).i32(st).mul().add();
        if ((v.off - st) | 0) c.i32((v.off - st) | 0).add();
      }
    }
    for (let i = p.regs.length - 1; i >= 0; i--) c.set(R(p.regs[i][0]));
    c.get(L_ICOUNT).get(L_T2).i32(p.n).mul().sub().set(L_ICOUNT);
    if (this.counterBase >= 0) { const a = this.counterBase + 4 * b.index; c.i32(0).i32(0).i32load(a).get(L_T2).add().i32store(a); }
    this.stats.loopBulk = (this.stats.loopBulk ?? 0) + 1;
    c.end(); void skip;
  }

  /**
   * If-conversion of block A's final JCC (see IFCVT_OPS): { taken, not (arms, null when empty), merge, writes (the locals
   * the arms write) }, or null. The arms are blocks of the region (still translated as such: they stay entry points of
   * the region, for other paths into them) going on at the same merge address.
   */
  ifcvtPlan(A) {
    const last = A.insns[A.insns.length - 1];
    if (last.op !== OP.JCC || last.ops[0].t !== OT.REL) return null;
    if (this.ifcvt !== 'all' && (!ifcvtDataCond(A) || !this.pathOf[A.index].some((u) => u.loop))) return null; // (data compares in loops)
    const tgt = last.ops[0].v >>> 0, ft = A.fallthrough >>> 0;
    if (tgt === ft) return null;
    const armOf = (a) => { const X = this.byEip.get(a); return X && X !== A ? ifcvtArm(X) : null; };
    const aT = armOf(tgt), aN = armOf(ft);
    let plan = null;
    if (aN && aN.succ >>> 0 === tgt) plan = { taken: null, not: aN, merge: tgt };
    else if (aT && aT.succ >>> 0 === ft) plan = { taken: aT, not: null, merge: ft };
    else if (aT && aN && aT.succ >>> 0 === aN.succ >>> 0 && aT.block !== aN.block) plan = { taken: aT, not: aN, merge: aT.succ >>> 0 };
    if (!plan || (plan.taken?.body.length ?? 0) + (plan.not?.body.length ?? 0) > IFCVT_TOTAL_MAX) return null;
    const w = new Set();
    for (const a of [plan.taken, plan.not]) if (a) for (const insn of a.body) ifcvtWrites(insn, w);
    plan.writes = [...w].sort((x, y) => x - y);
    if (plan.writes.length > IFCVT_SLOTS) return null;
    return plan;
  }
  /**
   * Block A's final JCC, if-converted (plan: ifcvtPlan): the condition into L_IC, each arm emitted in turn from the same
   * state (the locals it writes saved before and restored after the first one), its loads made harmless when it is not
   * the path taken (spec: loadMem), then every written local selected on the condition, the instruction budget charged
   * for the path taken, and a jump to the merge block. The static lazy flag state after the merge is the arms' common
   * one, or unknown (the locals hold it either way).
   */
  emitIfcvt(insn, A, plan) {
    const c = this.c;
    this.curOp = insn.op; c.site = insn.op;
    this.stats.ifcvt++;
    this.pushCond(insn.cc); c.set(L_IC);
    const lz0 = this.lz, W = plan.writes, nA = A.insns.length;
    // loads of the arm taken in the null page (see loadMem): after the arms, their effects undone and the region left
    // before the JCC, whose arm then runs as a block of its own (its accesses checked before each instruction)
    const checked = this.nullPage === true && [plan.taken, plan.not].some((a) => a && a.body.some((i) => (i.nchk || nullChecks(i)).length));
    if (checked) c.i32(0).set(L_SPECF);
    const emitArm = (arm, spec) => {
      const X = arm.block, saved = [this.flagsAfter, this.insnIdx, this.lzPred, this.lzPredUntil, this.fcmp];
      const live = (this.flagsAfter = new Uint8Array(X.insns.length));
      for (let i = X.insns.length - 1, l = X.flagsOut ?? FL_ALL; i >= 0; i--) { live[i] = l; l = flagsLiveBefore(X.insns[i], l); }
      this.lz = lz0; this.lzPred = -1; this.lzPredUntil = -1; this.fcmp = null; this.insnIdx = 0;
      this.spec = spec;
      if (this.counterBase >= 0) { const a = this.counterBase + 4 * X.index; c.i32(0).i32(0).i32load(a).get(L_IC); if (spec === 2) c.eqz(); c.add().i32store(a); }
      for (const i of arm.body) { this.insnIdx++; this.emitInsn(i, X); }
      this.spec = 0;
      const lz = this.lz;
      [this.flagsAfter, this.insnIdx, this.lzPred, this.lzPredUntil, this.fcmp] = saved;
      return lz;
    };
    let lzT = lz0, lzN = lz0;
    if (plan.taken) {
      W.forEach((l, k) => c.get(l).set(L_IFS0 + k));
      lzT = emitArm(plan.taken, 1);
      W.forEach((l, k) => c.get(l).set(L_IFR0 + k).get(L_IFS0 + k).set(l)); // (its results kept, the state before it back)
    } else W.forEach((l, k) => c.get(l).set(L_IFR0 + k)); // (the taken path changes nothing)
    if (plan.not) lzN = emitArm(plan.not, 2);
    if (checked) {
      c.get(L_SPECF);
      const f = c.hint(false).if_();
      const pre = plan.taken ? L_IFS0 : L_IFR0; // (the state before the arms: saved for the taken arm, or unchanged by it)
      if (plan.not) W.forEach((l, k) => c.get(pre + k).set(l));
      this.stepExit(insn);
      c.end(); void f;
    }
    W.forEach((l, k) => c.get(L_IFR0 + k).get(l).get(L_IC).select().set(l));
    const same = (a, b) => (a === null && b === null) || (a !== null && b !== null && a.kind === b.kind && a.sz === b.sz && a.kind >= 0);
    this.lz = same(lzT, lzN) ? lzT : null;
    const nT = plan.taken ? plan.taken.block.insns.length : 0, nN = plan.not ? plan.not.block.insns.length : 0;
    if (nT !== nN) c.get(L_ICOUNT).i32(nT).i32(nN).get(L_IC).select().sub().set(L_ICOUNT);
    this.insnIdx = nA;
    this.jumpTo(plan.merge, nA + (nT === nN ? nT : 0));
  }

  emitInsn(insn, b) {
    this.curOp = insn.op;
    this.c.site = insn.op; // (call statistics)
    const h = HANDLERS[insn.op];
    this.xsOK = XMM_SHADOW_OPS.has(insn.op); this.xdOK = XMM_SHADOW64_OPS.has(insn.op); // (read by the shadow helpers)
    if ((!this.xsOK && this.xsValid) || (!this.xdOK && this.xdValid)) this.xmmShadowRelease(insn, !this.xsOK, !this.xdOK);
    if (h && this.nullPage) {
      if (this.spec) this.specCheck = this.nullPage === true && (insn.nchk || nullChecks(insn)).length > 0; // (arms only load)
      else { const p = this.ncPlan?.[this.insnIdx - 1]; if (p) this.nullCheck(insn, p); }
    }
    if (FPU_OPS.has(insn.op)) this.mmClean = false; // (x87 instructions, EMMS, FXRSTOR...: TOP and the tags may change)
    if (h) { this.stats.native++; h(this, insn, b); }
    else this.fallback(insn);
    if (this.smcEbp) {
      if (isMovEbpEsp(insn)) this.ebpStack = true;
      else if (writesEbp(insn)) this.ebpStack = false;
    }
    // (a leader whose handler did not check its store through smcCheck: its group's stores check themselves)
    if (this.smcPlan) { const g = this.smcPlan.lead.get(insn); if (g && !g.done) g.broken = true; }
    this.specCheck = false;
  }

  /** Execute one instruction with the interpreter. */
  fallback(insn) {
    this.stats.fallback++;
    this.mmClean = false; // (the interpreter may change TOP and the tag word)
    if (FPU_MODE_WRITERS.has(insn.op)) this.fpcStatic = null;
    const c = this.c;
    this.materialize();
    this.x87Normalize();
    this.flushAll();
    c.get(L_STATE).i32(insn.addr).i32store(ST.EIP);
    c.i32(insn.addr).call(IMP_FALLBACK).tee(L_T2);
    const i = c.hint(false).if_();
    c.get(L_STATE).get(L_ICOUNT).i32store(ST.ICOUNT);
    if (this.t2) { // (a tier-2 function: t2 -3, everything in the state block, up to its region-signature entry)
      c.i32(0).i32(-3);
      for (let i = 0; i < 8; i++) c.get(L_STATE).i32load(ST.GPR + 4 * i);
      for (const o of [ST.EFLAGS, ST.LZ_OP, ST.LZ_RES, ST.LZ_SRC1, ST.LZ_SRC2]) c.get(L_STATE).i32load(o);
      c.get(L_ICOUNT).return_();
    } else c.i32(0).return_(); // exit code already stored by the host
    c.end(); void i;
    this.reloadAll();
    this.lz = { kind: LZ.NONE, sz: 2 };
    this.stValid = 0;
    this.f32Mask = this.f32RawMask = this.g24Mask = this.rngMask = 0; // x87 values reloaded as f64, nothing known of them
    this.tagSet = this.tagClr = 0; // (applied by x87Normalize before the flush, the tag word reloaded)
    this.c1Clear = false; // (the interpreter may have set C1: FPREM's quotient bit)
    // did the instruction branch?
    c.get(L_STATE).i32load(ST.EIP).i32(insn.next).ne();
    const j = c.if_();
    c.get(L_STATE).i32load(ST.EIP);
    this.exitToStack();
    c.end(); void j;
  }
}

// =============================================================================================
// Instruction handlers: (E: Emitter, insn, block) => void
const HANDLERS = new Array(Object.keys(OP).length).fill(null);

// ---- helpers shared by handlers
/** Load dst operand (EA into L_TA for memory) and push its value. */
function loadDst(E, d) {
  if (d.t === OT.MEM) { E.eaTo(d); E.c.get(L_TA); E.loadMem(d.size); }
  else E.loadOp(d);
}
function maskTo(E, size) { if (size !== 4) E.c.i32(MASK[size]).and(); }

function binArith(kind0, opEmit, store = true) {
  return (E, insn) => {
    const d = insn.ops[0], s = insn.ops[1]; const size = d.size;
    const kind = kind0 === LZ.SUB && store && E.lzaSub ? LZ.SUBR : kind0; // (a SUB writing its destination: see LZA_FREE)
    loadDst(E, d); E.c.set(L_LZA);
    E.loadOp(s); E.c.set(L_LZB);
    E.c.get(L_LZA).get(L_LZB); opEmit(E.c); maskTo(E, size); E.c.set(L_LZRES);
    if ((kind === LZ.ADD || kind === LZ.SUBR) && E.lzaFree) E.c.i32(0).set(L_LZA); // (no flag reads it: see LZA_FREE)
    // AND/OR/XOR/TEST flags depend on the result alone (CF = OF = AF = 0, as the flags helper and the inline conditions
    // compute them): the result stands in for the lazy operands too (opts.logicRes), one value instead of three where the
    // lazy state stays live (merges, exits) rather than copies of both operands kept in registers of their own
    if (kind === LZ.LOGIC && E.logicRes) E.c.get(L_LZRES).tee(L_LZA).set(L_LZB);
    E.setLazy(kind, size); // before the store: an SMC exit inside storeOpFrom flushes a coherent lazy state
    if (store) E.storeOpFrom(d, L_LZRES, insn);
  };
}
HANDLERS[OP.ADD] = binArith(LZ.ADD, (c) => c.add());
HANDLERS[OP.SUB] = binArith(LZ.SUB, (c) => c.sub());
HANDLERS[OP.CMP] = binArith(LZ.SUB, (c) => c.sub(), false);
HANDLERS[OP.AND] = binArith(LZ.LOGIC, (c) => c.and());
HANDLERS[OP.OR] = binArith(LZ.LOGIC, (c) => c.or());
HANDLERS[OP.XOR] = binArith(LZ.LOGIC, (c) => c.xor());
HANDLERS[OP.TEST] = binArith(LZ.LOGIC, (c) => c.and(), false);

function adcSbb(isAdc) {
  // lazy: (res, a, b) with kind ADC/SBB, the carry-in being recoverable from them (see LZ)
  return (E, insn) => {
    const c = E.c; const d = insn.ops[0], s = insn.ops[1]; const size = d.size;
    E.pushCF(); c.set(L_T4);
    loadDst(E, d); c.set(L_LZA);
    E.loadOp(s); c.set(L_LZB);
    if (isAdc) { c.get(L_LZA).get(L_LZB).add().get(L_T4).add(); } else { c.get(L_LZA).get(L_LZB).sub().get(L_T4).sub(); }
    maskTo(E, size); c.set(L_LZRES);
    E.setLazy(isAdc ? LZ.ADC : LZ.SBB, size); // (before the store: see binArith)
    E.storeOpFrom(d, L_LZRES, insn);
  };
}
HANDLERS[OP.ADC] = adcSbb(true);
HANDLERS[OP.SBB] = adcSbb(false);

HANDLERS[OP.INC] = (E, insn) => {
  const c = E.c; const d = insn.ops[0]; const size = d.size;
  if (E.flagsLive() & FL_CF) E.pushCF(); else c.i32(0); // the preserved CF, when still read
  c.set(L_T4);
  loadDst(E, d); c.set(L_LZA);
  c.get(L_LZA).i32(1).add(); maskTo(E, size); c.set(L_LZRES);
  if (E.lzaFree) c.i32(0).set(L_LZA); // (no flag reads it: see LZA_FREE)
  c.get(L_T4).set(L_LZB);
  E.setLazy(LZ.INC, size); // (before the store: see binArith)
  E.storeOpFrom(d, L_LZRES, insn);
};
HANDLERS[OP.DEC] = (E, insn) => {
  const c = E.c; const d = insn.ops[0]; const size = d.size;
  if (E.flagsLive() & FL_CF) E.pushCF(); else c.i32(0);
  c.set(L_T4);
  loadDst(E, d); c.set(L_LZA);
  c.get(L_LZA).i32(1).sub(); maskTo(E, size); c.set(L_LZRES);
  if (E.lzaFree) c.i32(0).set(L_LZA); // (no flag reads it: see LZA_FREE)
  c.get(L_T4).set(L_LZB);
  E.setLazy(LZ.DEC, size); // (before the store: see binArith)
  E.storeOpFrom(d, L_LZRES, insn);
};
HANDLERS[OP.NEG] = (E, insn) => {
  const c = E.c; const d = insn.ops[0]; const size = d.size;
  loadDst(E, d); c.set(L_LZA);
  c.i32(0).get(L_LZA).sub(); maskTo(E, size); c.set(L_LZRES);
  if (E.lzaFree) c.i32(0).set(L_LZA); // (no flag reads it: see LZA_FREE)
  E.setLazy(LZ.NEG, size); // (before the store: see binArith)
  E.storeOpFrom(d, L_LZRES, insn);
};
HANDLERS[OP.NOT] = (E, insn) => {
  const c = E.c; const d = insn.ops[0]; const size = d.size;
  loadDst(E, d); c.i32(-1).xor(); maskTo(E, size); c.set(L_TV);
  E.storeOpFrom(d, L_TV, insn);
};

// ---- shifts
function shiftCountConst(insn) { const s = insn.ops[1]; return s.t === OT.IMM ? s.v & 31 : -1; }
function shiftOp(kind) {
  return (E, insn) => {
    const c = E.c; const d = insn.ops[0]; const size = d.size; const bits = BITS[size];
    const cnt = shiftCountConst(insn);
    if (cnt === 0) return;
    const emitCore = (constCnt) => {
      loadDst(E, d); c.set(L_LZA);
      if (constCnt < 0) c.get(L_REG + 1).i32(31).and().set(L_LZB); else c.i32(constCnt).set(L_LZB);
      if (kind === LZ.SHL) { c.get(L_LZA).get(L_LZB).shl(); maskTo(E, size); }
      else if (kind === LZ.SHR) { c.get(L_LZA).get(L_LZB).shr_u(); }
      else { c.get(L_LZA); if (size === 1) c.extend8_s(); else if (size === 2) c.extend16_s(); c.get(L_LZB).shr_s(); maskTo(E, size); }
      c.set(L_LZRES);
      E.setLazy(kind, size); // (before the store: see binArith)
      E.storeOpFrom(d, L_LZRES, insn);
      void bits;
    };
    if (cnt > 0) { emitCore(cnt); return; }
    // CL count: skip everything when masked count is 0 (flags unchanged)
    c.get(L_REG + 1).i32(31).and();
    const i = c.if_();
    emitCore(-1);
    c.end(); void i;
    E.lz = null;
  };
}
HANDLERS[OP.SHL] = shiftOp(LZ.SHL);
HANDLERS[OP.SHR] = shiftOp(LZ.SHR);
HANDLERS[OP.SAR] = shiftOp(LZ.SAR);

function rotateOp(kind) {
  // eager flags: CF/OF computed inline after materializing
  return (E, insn) => {
    const c = E.c; const d = insn.ops[0]; const size = d.size; const bits = BITS[size];
    const cnt = shiftCountConst(insn);
    if (cnt === 0) return;
    // ROL/ROR write CF and OF and keep the rest: the previous flags only when a later instruction reads them
    const live = (kind === 'rol' || kind === 'ror') && cnt > 0 ? E.flagsLive() : FL_ALL; // (a CL count of 0 keeps every flag)
    if (live & FL_REST) E.materialize(); else E.discardFlags();
    const core = (constCnt) => {
      loadDst(E, d); c.set(L_LZA);
      if (constCnt < 0) c.get(L_REG + 1).i32(31).and().set(L_LZB); else c.i32(constCnt).set(L_LZB);
      if (kind === 'rol' || kind === 'ror') {
        // n = cnt % bits
        if (bits === 32) { c.get(L_LZA).get(L_LZB); if (kind === 'rol') c.rotl(); else c.rotr(); }
        else {
          c.get(L_LZB).i32(bits).rem_u().set(L_T3);
          if (kind === 'rol') c.get(L_LZA).get(L_T3).shl().get(L_LZA).i32(bits).get(L_T3).sub().i32(bits - 1).and().shr_u().or();
          else c.get(L_LZA).get(L_T3).shr_u().get(L_LZA).i32(bits).get(L_T3).sub().i32(bits - 1).and().shl().or();
          // when n == 0 the second term shifted by bits&mask=0 gives a duplicate; result correct anyway (a|a)
          maskTo(E, size);
        }
        c.set(L_LZRES);
        // (the flags before the store: an SMC exit after it leaves with this instruction's flags, see binArith)
        if (live) { // (else no flag of this rotate is ever read)
          // CF = rol ? res&1 : msb(res); OF = rol ? msb(res)^cf : msb(res)^msb-1(res)  (count==1 defined; we always compute)
          c.get(L_EFLAGS).i32(~(F.CF | F.OF)).and().set(L_EFLAGS);
          if (kind === 'rol') c.get(L_LZRES).i32(1).and().set(L_T3); else c.get(L_LZRES).i32(bits - 1).shr_u().i32(1).and().set(L_T3);
          c.get(L_EFLAGS).get(L_T3).or().set(L_EFLAGS);
          if (kind === 'rol') c.get(L_LZRES).i32(bits - 1).shr_u().i32(1).and().get(L_T3).xor();
          else c.get(L_LZRES).i32(bits - 1).shr_u().i32(1).and().get(L_LZRES).i32(bits - 2).shr_u().i32(1).and().xor();
          c.i32(11).shl().get(L_EFLAGS).or().set(L_EFLAGS);
        }
        E.storeOpFrom(d, L_LZRES, insn);
      } else {
        // RCL/RCR through carry: loop-free formulation using i64 (value:carry) for bits<32; use loop for simplicity
        c.get(L_EFLAGS).i32(1).and().set(L_T3); // cf
        if (bits < 32) c.get(L_LZB).i32(bits + 1).rem_u().set(L_LZB);
        c.get(L_LZA).set(L_TV);
        if (kind === 'rcr') { // OF = msb(a) ^ cf (before)
          c.get(L_LZA).i32(bits - 1).shr_u().i32(1).and().get(L_T3).xor().set(L_T5);
        }
        const loop = c.loop();
        c.get(L_LZB).eqz();
        const brk = c.if_();
        c.else_();
        if (kind === 'rcl') {
          c.get(L_TV).i32(bits - 1).shr_u().i32(1).and().set(L_T6); // msb
          c.get(L_TV).i32(1).shl().get(L_T3).or(); maskTo(E, size); c.set(L_TV);
          c.get(L_T6).set(L_T3);
        } else {
          c.get(L_TV).i32(1).and().set(L_T6);
          c.get(L_TV).i32(1).shr_u().get(L_T3).i32(bits - 1).shl().or().set(L_TV);
          c.get(L_T6).set(L_T3);
        }
        c.get(L_LZB).i32(1).sub().set(L_LZB);
        c.br(loop);
        c.end(); void brk;
        c.end();
        c.get(L_TV).set(L_LZRES);
        c.get(L_EFLAGS).i32(~(F.CF | F.OF)).and().get(L_T3).or().set(L_EFLAGS);
        if (kind === 'rcl') c.get(L_LZRES).i32(bits - 1).shr_u().i32(1).and().get(L_T3).xor().i32(11).shl().get(L_EFLAGS).or().set(L_EFLAGS);
        else c.get(L_T5).i32(11).shl().get(L_EFLAGS).or().set(L_EFLAGS);
        E.storeOpFrom(d, L_LZRES, insn); // (after the flags: see binArith)
      }
    };
    if (cnt > 0) { core(cnt); E.lz = { kind: LZ.NONE, sz: 2 }; return; }
    c.get(L_REG + 1).i32(31).and();
    const i = c.if_(); core(-1); c.end(); void i;
    E.lz = { kind: LZ.NONE, sz: 2 };
  };
}
HANDLERS[OP.ROL] = rotateOp('rol');
HANDLERS[OP.ROR] = rotateOp('ror');
HANDLERS[OP.RCL] = rotateOp('rcl');
HANDLERS[OP.RCR] = rotateOp('rcr');

function shldShrd(isLeft) {
  return (E, insn) => {
    const c = E.c; const d = insn.ops[0]; const size = d.size; const bits = BITS[size];
    const cs = insn.ops[2];
    const cnt = cs.t === OT.IMM ? cs.v & 31 : -1;
    if (cnt === 0) return;
    const core = (k) => {
      loadDst(E, d); c.set(L_T4); // a
      E.loadOp(insn.ops[1]); c.set(L_T5); // b
      if (k < 0) c.get(L_REG + 1).i32(31).and().set(L_T6); else c.i32(k).set(L_T6);
      // result (count <= bits assumed; larger counts are undefined on hardware)
      if (isLeft) c.get(L_T4).get(L_T6).shl().get(L_T5).i32(bits).get(L_T6).sub().i32(31).and().shr_u().or();
      else c.get(L_T4).get(L_T6).shr_u().get(L_T5).i32(bits).get(L_T6).sub().i32(31).and().shl().or();
      maskTo(E, size); c.set(L_LZRES);
      // CF: left: bit (bits - cnt) of a ; right: bit (cnt-1) of a. OF: msb(a) ^ msb(res)
      if (isLeft) c.get(L_T4).i32(bits).get(L_T6).sub().i32(31).and().shr_u().i32(1).and().set(L_LZA);
      else c.get(L_T4).get(L_T6).i32(1).sub().shr_u().i32(1).and().set(L_LZA);
      c.get(L_T4).get(L_LZRES).xor().i32(bits - 1).shr_u().i32(1).and().set(L_LZB);
      E.setLazy(LZ.SHLD, size); // (before the store: see binArith)
      E.storeOpFrom(d, L_LZRES, insn);
    };
    if (cnt > 0) { core(cnt); return; }
    c.get(L_REG + 1).i32(31).and();
    const i = c.if_(); core(-1); c.end(); void i;
    E.lz = null;
  };
}
HANDLERS[OP.SHLD] = shldShrd(true);
HANDLERS[OP.SHRD] = shldShrd(false);

// ---- multiply / divide
HANDLERS[OP.MUL] = (E, insn) => {
  const c = E.c; const s = insn.ops[0]; const size = s.size;
  E.loadOp(s); c.set(L_T4);
  if (size === 4) {
    c.get(L_REG).extend_u().get(L_T4).extend_u().i64mul().set(L_I64A);
    c.get(L_I64A).wrap().set(L_REG); c.get(L_I64A).i64(32n).i64shr_u().wrap().set(L_REG + 2);
    c.get(L_REG + 2).set(L_LZA); c.get(L_REG).set(L_LZRES);
  } else if (size === 2) {
    E.loadReg(2, 0); c.get(L_T4).mul().set(L_T5);
    c.get(L_T5).i32(0xffff).and().set(L_TV); E.storeRegFrom(2, 0, L_TV);
    c.get(L_T5).i32(16).shr_u().set(L_TV); E.storeRegFrom(2, 2, L_TV);
    c.get(L_TV).set(L_LZA); c.get(L_T5).i32(0xffff).and().set(L_LZRES);
  } else {
    E.loadReg(1, 0); c.get(L_T4).mul().set(L_T5);
    c.get(L_T5).set(L_TV); E.storeRegFrom(2, 0, L_TV);
    c.get(L_T5).i32(8).shr_u().set(L_LZA); c.get(L_T5).i32(0xff).and().set(L_LZRES);
  }
  E.setLazy(LZ.MUL, size);
};
HANDLERS[OP.IMUL] = (E, insn, b) => {
  const c = E.c;
  const sx = (sz) => { if (sz === 1) c.extend8_s(); else if (sz === 2) c.extend16_s(); };
  if (insn.ops.length === 1) {
    const s = insn.ops[0]; const size = s.size;
    E.loadOp(s); sx(size); c.set(L_T4);
    if (size === 4) {
      c.get(L_REG).extend_s().get(L_T4).extend_s().i64mul().set(L_I64A);
      c.get(L_I64A).wrap().set(L_REG); c.get(L_I64A).i64(32n).i64shr_u().wrap().set(L_REG + 2);
      // overflow if hi != sign-extension of lo
      c.get(L_I64A).get(L_I64A).wrap().extend_s().i64ne().extend_u().wrap().set(L_LZB);
      c.get(L_REG).set(L_LZRES);
    } else if (size === 2) {
      E.loadReg(2, 0); sx(2); c.get(L_T4).mul().set(L_T5);
      c.get(L_T5).i32(0xffff).and().set(L_TV); E.storeRegFrom(2, 0, L_TV);
      c.get(L_T5).i32(16).shr_u().set(L_TV); E.storeRegFrom(2, 2, L_TV);
      c.get(L_T5).extend16_s().get(L_T5).ne().set(L_LZB); c.get(L_T5).i32(0xffff).and().set(L_LZRES);
    } else {
      E.loadReg(1, 0); sx(1); c.get(L_T4).mul().set(L_T5);
      c.get(L_T5).set(L_TV); E.storeRegFrom(2, 0, L_TV);
      c.get(L_T5).extend8_s().get(L_T5).ne().set(L_LZB); c.get(L_T5).i32(0xff).and().set(L_LZRES);
    }
    E.setLazy(LZ.IMUL, size);
    return;
  }
  const d = insn.ops[0]; const size = d.size;
  const a = insn.ops.length === 3 ? insn.ops[1] : d, bop = insn.ops.length === 3 ? insn.ops[2] : insn.ops[1];
  if (d.t === OT.MEM) throw new Error('imul dest must be a register');
  E.loadOp(a); sx(size); c.set(L_T4);
  E.loadOp(bop); sx(size); c.set(L_T5);
  if (size === 4 && (E.opts.imulDead ?? JIT_DEFAULTS.imulDead) && nextOverwritesFlags(E, b)) {
    // CF / OF (the product not fitting 32 bits) never observed: the low half alone, no 64-bit product (two sign
    // extensions and a 64-bit multiply, one more register on the hot path), the overflow flag left clear
    c.get(L_T4).get(L_T5).mul().set(L_LZRES);
    c.i32(0).set(L_LZB);
  } else if (size === 4) {
    c.get(L_T4).extend_s().get(L_T5).extend_s().i64mul().set(L_I64A);
    c.get(L_I64A).wrap().set(L_LZRES);
    c.get(L_I64A).get(L_I64A).wrap().extend_s().i64ne().extend_u().wrap().set(L_LZB);
  } else {
    c.get(L_T4).get(L_T5).mul().set(L_T6);
    c.get(L_T6); sx(size); c.get(L_T6).ne().set(L_LZB);
    c.get(L_T6); maskTo(E, size); c.set(L_LZRES);
  }
  E.storeOpFrom(d, L_LZRES, insn);
  E.setLazy(LZ.IMUL, size);
};
/**
 * 32-bit DIV / IDIV (opts.divFast), divisor in L_T4 (non-zero). Compilers divide 32-bit values as `cdq ; idiv` and
 * `xor edx, edx ; div`: the dividend EDX:EAX then fits 32 bits (EDX the sign extension of EAX, or 0), the quotient
 * always fits too — except -2^31 / -1, whose 2^31 raises #DE —, and one 32-bit division gives it (V8: one idiv / div
 * r32) where the general case divides 64 bits twice (i64.div and i64.rem, each a 64-bit idiv with V8's own -1 and
 * zero tests). Tested at run time (any instruction may set EDX): the general case keeps the 64-bit division, once.
 * Both take the remainder as EAX - quotient * divisor in 32 bits (the true remainder fits 32 bits, so its low half is
 * it). The general signed case also raises #DE for EDX:EAX = -2^63 divided by -1, which trapped in WebAssembly before.
 * #DE leaves the region before the instruction (registers untouched), as the interpreter does.
 */
function divFast32(E, insn, signed) {
  const c = E.c;
  if (signed) { c.get(L_REG + 2).get(L_REG).i32(31).shr_s().eq(); } else c.get(L_REG + 2).eqz();
  const fits = c.hint(true).if_();
  if (signed) {
    c.get(L_REG).i32(0x80000000 | 0).eq().get(L_T4).i32(-1).eq().and();
    const o = c.hint(false).if_(); E.exitCode(EXIT.FAULT, insn.addr, 0); c.end(); void o;
    c.get(L_REG).get(L_T4).div_s().set(L_T5);
  } else c.get(L_REG).get(L_T4).div_u().set(L_T5);
  c.else_();
  c.get(L_REG + 2).extend_u().i64(32n).i64shl().get(L_REG).extend_u().i64or().set(L_I64A);
  if (signed) {
    // (-2^63 / -1 would trap in i64.div_s; its quotient does not fit 32 bits either)
    c.get(L_T4).i32(-1).eq().get(L_REG + 2).i32(0x80000000 | 0).eq().and().get(L_REG).eqz().and();
    const m = c.hint(false).if_(); E.exitCode(EXIT.FAULT, insn.addr, 0); c.end(); void m;
    c.get(L_I64A).get(L_T4).extend_s().i64div_s().set(L_I64B);
    c.get(L_I64B).get(L_I64B).wrap().extend_s().i64ne();
  } else {
    c.get(L_I64A).get(L_T4).extend_u().i64div_u().set(L_I64B);
    c.get(L_I64B).i64(0xffffffffn).i64gt_u();
  }
  const j = c.hint(false).if_(); E.exitCode(EXIT.FAULT, insn.addr, 0); c.end(); void j;
  c.get(L_I64B).wrap().set(L_T5);
  c.end(); void fits;
  c.get(L_REG).get(L_T5).get(L_T4).mul().sub().set(L_REG + 2);
  c.get(L_T5).set(L_REG);
}
function divOp(signed) {
  return (E, insn) => {
    const c = E.c; const s = insn.ops[0]; const size = s.size;
    E.loadOp(s);
    if (signed) { if (size === 1) c.extend8_s(); else if (size === 2) c.extend16_s(); }
    c.set(L_T4);
    // divide by zero -> #DE
    c.get(L_T4).eqz();
    const i = c.hint(false).if_(); E.exitCode(EXIT.FAULT, insn.addr, 0); c.end(); void i;
    if (size === 4 && (E.opts.divFast ?? JIT_DEFAULTS.divFast)) { divFast32(E, insn, signed); return; }
    if (size === 4) {
      // dividend edx:eax as i64
      c.get(L_REG + 2).extend_u().i64(32n).i64shl().get(L_REG).extend_u().i64or().set(L_I64A);
      if (signed) {
        c.get(L_I64A).get(L_T4).extend_s().i64div_s().set(L_I64B);
        // quotient must fit in i32
        c.get(L_I64B).get(L_I64B).wrap().extend_s().i64ne();
        const j = c.hint(false).if_(); E.exitCode(EXIT.FAULT, insn.addr, 0); c.end(); void j;
        c.get(L_I64A).get(L_T4).extend_s().i64rem_s().wrap().set(L_REG + 2);
      } else {
        c.get(L_I64A).get(L_T4).extend_u().i64div_u().set(L_I64B);
        c.get(L_I64B).i64(0xffffffffn).i64gt_u();
        const j = c.hint(false).if_(); E.exitCode(EXIT.FAULT, insn.addr, 0); c.end(); void j;
        c.get(L_I64A).get(L_T4).extend_u().i64rem_u().wrap().set(L_REG + 2);
      }
      c.get(L_I64B).wrap().set(L_REG);
    } else if (size === 2) {
      E.loadReg(2, 2); c.i32(16).shl(); E.loadReg(2, 0); c.or().set(L_T5); // dx:ax
      if (signed) { c.get(L_T5).get(L_T4).div_s().set(L_T6); c.get(L_T6).extend16_s().get(L_T6).ne(); } else { c.get(L_T5).get(L_T4).div_u().set(L_T6); c.get(L_T6).i32(0xffff).gt_u(); }
      const j = c.hint(false).if_(); E.exitCode(EXIT.FAULT, insn.addr, 0); c.end(); void j;
      c.get(L_T5).get(L_T4); if (signed) c.rem_s(); else c.rem_u(); c.set(L_TV); E.storeRegFrom(2, 2, L_TV);
      c.get(L_T6).set(L_TV); E.storeRegFrom(2, 0, L_TV);
    } else {
      E.loadReg(2, 0); if (signed) c.extend16_s(); c.set(L_T5);
      if (signed) { c.get(L_T5).get(L_T4).div_s().set(L_T6); c.get(L_T6).extend8_s().get(L_T6).ne(); } else { c.get(L_T5).get(L_T4).div_u().set(L_T6); c.get(L_T6).i32(0xff).gt_u(); }
      const j = c.hint(false).if_(); E.exitCode(EXIT.FAULT, insn.addr, 0); c.end(); void j;
      c.get(L_T5).get(L_T4); if (signed) c.rem_s(); else c.rem_u(); c.i32(0xff).and().i32(8).shl().get(L_T6).i32(0xff).and().or().set(L_TV);
      E.storeRegFrom(2, 0, L_TV);
    }
    // signed division: i64.div_s traps on overflow (MIN / -1): guarded above by the range check? No: the trap
    // happens before. Guard: dividend == MIN && divisor == -1 is caught by WASM trap -> treated as fault by the host.
  };
}
HANDLERS[OP.DIV] = divOp(false);
HANDLERS[OP.IDIV] = divOp(true);

// ---- moves
HANDLERS[OP.MOV] = (E, insn) => {
  const c = E.c; const d = insn.ops[0], s = insn.ops[1];
  if (d.t === OT.SEG) { E.fallback(insn); return; }
  if (s.t === OT.SEG) {
    E.loadOp(s); c.set(L_TV);
    if (d.t === OT.MEM) { E.eaTo(d); c.get(L_TA).get(L_TV).i32store16(0); E.smcCheck(insn, 2); } else E.storeRegFrom(d.size, d.r, L_TV);
    return;
  }
  if (d.t === OT.MEM) { const off = E.storeAddr(d); E.loadOp(s); E.storeMem(d.size, off); E.smcCheck(insn); return; }
  E.loadOp(s); c.set(L_TV); E.storeRegFrom(d.size, d.r, L_TV);
};
HANDLERS[OP.MOVZX] = (E, insn) => { const c = E.c; const d = insn.ops[0], s = insn.ops[1]; E.loadOp(s); c.set(L_TV); E.storeRegFrom(d.size, d.r, L_TV); };
HANDLERS[OP.MOVSX] = (E, insn) => {
  const c = E.c; const d = insn.ops[0], s = insn.ops[1];
  // (a memory source with a sign-extending load: movsx r32, m16 was a zero-extending load and a movsx of the register)
  if (s.t === OT.MEM) { const off = E.eaOff(s); E.loadMem(s.size, true, off); } else { E.loadOp(s); if (s.size === 1) c.extend8_s(); else c.extend16_s(); }
  c.set(L_TV); E.storeRegFrom(d.size, d.r, L_TV);
};
HANDLERS[OP.LEA] = (E, insn) => {
  const c = E.c; const d = insn.ops[0], s = insn.ops[1];
  const o = { ...s, seg: -1 };
  E.ea(o); c.set(L_TV); E.storeRegFrom(d.size, d.r, L_TV);
};
HANDLERS[OP.XCHG] = (E, insn) => {
  const c = E.c; const d = insn.ops[0], s = insn.ops[1];
  loadDst(E, d); c.set(L_T4);
  E.loadOp(s); c.set(L_T5);
  E.storeOpFrom(d, L_T5, insn);
  if (s.t === OT.REG) E.storeRegFrom(s.size, s.r, L_T4); else { E.eaTo(s); c.get(L_TA).get(L_T4); E.storeMem(s.size); }
};
HANDLERS[OP.XADD] = (E, insn) => {
  const c = E.c; const d = insn.ops[0], s = insn.ops[1]; const size = d.size;
  loadDst(E, d); c.set(L_LZA);
  E.loadOp(s); c.set(L_LZB);
  c.get(L_LZA).get(L_LZB).add(); maskTo(E, size); c.set(L_LZRES);
  E.storeRegFrom(size, s.r, L_LZA);
  E.setLazy(LZ.ADD, size); // (before the store: see binArith)
  E.storeOpFrom(d, L_LZRES, insn);
};
HANDLERS[OP.CMPXCHG] = (E, insn) => {
  const c = E.c; const d = insn.ops[0], s = insn.ops[1]; const size = d.size;
  E.loadReg(size, 0); c.set(L_LZA);
  loadDst(E, d); c.set(L_LZB);
  c.get(L_LZA).get(L_LZB).sub(); maskTo(E, size); c.set(L_LZRES);
  E.setLazy(LZ.SUB, size);
  c.get(L_LZA).get(L_LZB).eq();
  const i = c.if_();
  E.loadOp(s); c.set(L_TV); E.storeOpFrom(d, L_TV, insn);
  c.else_();
  E.storeRegFrom(size, 0, L_LZB);
  c.end(); void i;
};
HANDLERS[OP.BSWAP] = (E, insn) => {
  const c = E.c; const r = insn.ops[0].r;
  c.get(L_REG + r).i32(24).shr_u().get(L_REG + r).i32(8).shr_u().i32(0xff00).and().or().get(L_REG + r).i32(8).shl().i32(0xff0000).and().or().get(L_REG + r).i32(24).shl().or().set(L_REG + r);
};
HANDLERS[OP.CMOVCC] = (E, insn) => {
  const c = E.c; const d = insn.ops[0], s = insn.ops[1];
  E.loadOp(s); c.set(L_TV);
  E.pushCond(insn.cc);
  const i = c.if_(); E.storeRegFrom(d.size, d.r, L_TV); c.end(); void i;
};
HANDLERS[OP.SETCC] = (E, insn) => {
  const c = E.c; const d = insn.ops[0];
  if (d.t === OT.MEM) E.eaTo(d);
  E.pushCond(insn.cc); c.set(L_TV);
  E.storeOpFrom(d, L_TV, insn);
};
// XLAT: AL = [(E)BX + AL] (segment override, 16-bit addressing)
HANDLERS[OP.XLAT] = (E, insn) => {
  const c = E.c;
  c.get(L_REG + 3).get(L_REG).i32(0xff).and().add();
  if (insn.adsize === 2) c.i32(0xffff).and();
  if (insn.seg === SEG.FS) c.get(L_FS).add(); else if (insn.seg === SEG.GS) c.get(L_STATE).i32load(ST.GS_BASE).add();
  if (E.nullPage === true) { // (the null page, when reads are checked: its address is not an operand, see nullpage.js)
    c.tee(L_TA); E.unmappedTest();
    const j = c.hint(false).if_(); E.stepExit(insn); c.end(); void j;
    c.get(L_TA);
  }
  c.i32load8u(0).set(L_TV);
  E.storeRegFrom(1, 0, L_TV);
};
HANDLERS[OP.CBW] = (E, insn) => { const c = E.c; if (insn.opsize === 2) { c.get(L_REG).extend8_s().set(L_TV); E.storeRegFrom(2, 0, L_TV); } else c.get(L_REG).extend16_s().set(L_REG); };
HANDLERS[OP.CWD] = (E, insn) => { const c = E.c; if (insn.opsize === 2) { c.get(L_REG).extend16_s().i32(31).shr_s().set(L_TV); E.storeRegFrom(2, 2, L_TV); } else c.get(L_REG).i32(31).shr_s().set(L_REG + 2); };

// ---- bit ops
function bitOp(kind) {
  return (E, insn) => {
    const c = E.c; const d = insn.ops[0], s = insn.ops[1]; const size = d.size; const bits = BITS[size];
    if (d.t === OT.MEM && s.t !== OT.IMM) { E.fallback(insn); return; } // bit-string addressing
    if (E.flagsLive() & FL_REST) E.materialize(); else E.discardFlags(); // ZF kept (the rest undefined): only if read
    E.loadOp(s); c.i32(bits - 1).and().set(L_T4);
    loadDst(E, d); c.set(L_T5);
    // CF = (v >> off) & 1
    c.get(L_EFLAGS).i32(~F.CF).and().get(L_T5).get(L_T4).shr_u().i32(1).and().or().set(L_EFLAGS);
    if (kind === 0) return;
    if (kind === 1) c.get(L_T5).i32(1).get(L_T4).shl().or();
    else if (kind === 2) c.get(L_T5).i32(1).get(L_T4).shl().i32(-1).xor().and();
    else c.get(L_T5).i32(1).get(L_T4).shl().xor();
    maskTo(E, size); c.set(L_TV);
    E.storeOpFrom(d, L_TV, insn);
  };
}
HANDLERS[OP.BT] = bitOp(0); HANDLERS[OP.BTS] = bitOp(1); HANDLERS[OP.BTR] = bitOp(2); HANDLERS[OP.BTC] = bitOp(3);
HANDLERS[OP.BSF] = (E, insn) => {
  const c = E.c; const d = insn.ops[0], s = insn.ops[1];
  E.loadOp(s); c.set(L_T4);
  c.get(L_T4).eqz().set(L_LZA); c.get(L_T4).set(L_LZRES);
  c.get(L_T4);
  const i = c.if_(); c.get(L_T4).ctz().set(L_TV); E.storeRegFrom(d.size, d.r, L_TV); c.end(); void i;
  E.setLazy(LZ.BSF, d.size);
};
HANDLERS[OP.BSR] = (E, insn) => {
  const c = E.c; const d = insn.ops[0], s = insn.ops[1];
  E.loadOp(s); c.set(L_T4);
  c.get(L_T4).eqz().set(L_LZA); c.get(L_T4).set(L_LZRES);
  c.get(L_T4);
  const i = c.if_(); c.i32(31).get(L_T4).clz().sub().set(L_TV); E.storeRegFrom(d.size, d.r, L_TV); c.end(); void i;
  E.setLazy(LZ.BSF, d.size);
};

// ---- stack
function pushValue(E, size) { // value in L_TV
  const c = E.c;
  c.get(L_REG + 4).i32(size).sub().set(L_REG + 4);
  c.get(L_REG + 4).get(L_TV); if (size === 2) c.i32store16(0); else c.i32store(0, 0);
}
HANDLERS[OP.PUSH] = (E, insn) => {
  const c = E.c; const s = insn.ops[0]; const size = insn.opsize;
  if (s.t === OT.SEG) { // 16-bit store of the selector, the upper bytes of the slot untouched (as the interpreter)
    c.get(L_REG + 4).i32(size).sub().set(L_REG + 4);
    c.get(L_REG + 4).get(L_STATE).i32load16u(ST.SEG + 2 * s.r).i32store16(0);
    return;
  }
  if (s.t === OT.IMM) c.i32(s.size === 1 ? (s.v << 24) >> 24 : s.v | 0); else E.loadOp(s);
  c.set(L_TV);
  pushValue(E, size);
};
HANDLERS[OP.POP] = (E, insn) => {
  const c = E.c; const d = insn.ops[0]; const size = insn.opsize;
  if (d.t === OT.SEG) { // the selector only (flat model: no descriptor load, as the interpreter)
    c.get(L_STATE).get(L_REG + 4).i32load16u(0).i32store16(ST.SEG + 2 * d.r);
    c.get(L_REG + 4).i32(size).add().set(L_REG + 4);
    return;
  }
  c.get(L_REG + 4); if (size === 2) c.i32load16u(0); else c.i32load(0, 0); c.set(L_TV);
  c.get(L_REG + 4).i32(size).add().set(L_REG + 4);
  if (d.t === OT.MEM) { E.eaTo(d); c.get(L_TA).get(L_TV); E.storeMem(size); E.smcCheck(insn); } else E.storeRegFrom(size, d.r, L_TV);
};
HANDLERS[OP.PUSHA] = (E, insn) => {
  const c = E.c; const size = insn.opsize;
  c.get(L_REG + 4).set(L_T4);
  for (const r of [0, 1, 2, 3]) { E.loadReg(size, r); c.set(L_TV); pushValue(E, size); }
  c.get(L_T4); maskTo(E, size); c.set(L_TV); pushValue(E, size);
  for (const r of [5, 6, 7]) { E.loadReg(size, r); c.set(L_TV); pushValue(E, size); }
};
HANDLERS[OP.POPA] = (E, insn) => {
  const c = E.c; const size = insn.opsize;
  for (const r of [7, 6, 5, -1, 3, 2, 1, 0]) {
    c.get(L_REG + 4); if (size === 2) c.i32load16u(0); else c.i32load(0, 0); c.set(L_TV);
    c.get(L_REG + 4).i32(size).add().set(L_REG + 4);
    if (r >= 0) E.storeRegFrom(size, r, L_TV);
  }
};
HANDLERS[OP.PUSHF] = (E, insn) => { const c = E.c; E.materialize(); c.get(L_EFLAGS).i32(0x00fcffff).and(); maskTo(E, insn.opsize); c.set(L_TV); pushValue(E, insn.opsize); };
HANDLERS[OP.POPF] = (E, insn) => {
  const c = E.c; const size = insn.opsize;
  E.discardFlags(); // every arithmetic flag comes from the stack
  const w = (F.CF | F.PF | F.AF | F.ZF | F.SF | F.DF | F.OF | (1 << 14) | (1 << 18) | (1 << 21)) & (size === 2 ? 0xffff : -1);
  c.get(L_REG + 4); if (size === 2) c.i32load16u(0); else c.i32load(0, 0); c.i32(w).and().set(L_TV);
  c.get(L_REG + 4).i32(size).add().set(L_REG + 4);
  c.get(L_EFLAGS).i32(~w).and().get(L_TV).or().i32(F.RESERVED1).or().set(L_EFLAGS);
};
HANDLERS[OP.LAHF] = (E) => { const c = E.c; E.materialize(); c.get(L_EFLAGS).i32(0xd5).and().i32(2).or().set(L_TV); E.storeRegFrom(1, 4, L_TV); };
HANDLERS[OP.SAHF] = (E) => { const c = E.c; E.materialize(); E.loadReg(1, 4); c.i32(0xd5).and().get(L_EFLAGS).i32(~0xd5).and().or().i32(F.RESERVED1).or().set(L_EFLAGS); };
HANDLERS[OP.ENTER] = (E, insn) => {
  if ((insn.ext & 31) !== 0 || insn.opsize !== 4) { E.fallback(insn); return; }
  const c = E.c;
  c.get(L_REG + 5).set(L_TV); pushValue(E, 4);
  c.get(L_REG + 4).set(L_REG + 5);
  c.get(L_REG + 4).i32(insn.imm).sub().set(L_REG + 4);
};
HANDLERS[OP.LEAVE] = (E, insn) => {
  const c = E.c; const size = insn.opsize;
  c.get(L_REG + 5).set(L_REG + 4);
  c.get(L_REG + 4); if (size === 2) c.i32load16u(0); else c.i32load(0, 0); c.set(L_TV);
  c.get(L_REG + 4).i32(size).add().set(L_REG + 4);
  E.storeRegFrom(size, 5, L_TV);
};

// ---- control flow
HANDLERS[OP.JMP] = (E, insn, b) => {
  const t = insn.ops[0];
  if (t.t === OT.REL) { E.jumpTo(t.v, b.insns.length); return; }
  const api = insn.inlineApi;
  if (api) { // an import stub `jmp [slot]` to a fast API: run inline, then return (as RET does: to a return site of the region locally)
    const c = E.c, slow = c.block();
    c.i32(0).i32load(api.slot).i32(api.thunk).ne().get(L_STATE).i32load(ST.RESUMING).or().hint(false).br_if(slow);
    emitInlineApi(E, api.fid, slow, true);
    E.stats.inlineApi = (E.stats.inlineApi ?? 0) + 1;
    for (const site of E.retSitesOf[E.cur] ?? []) {
      c.get(L_TV).i32(site).eq();
      const i = c.if_(); E.count(PF.retLocal); E.inRet = true; E.jumpTo(site, E.insnIdx); E.inRet = false; c.end(); void i;
    }
    E.count(PF.ret);
    c.get(L_TV);
    E.exitToStack();
    c.end(); // slow
  }
  const lib = insn.libInline;
  if (lib) { // an import stub `jmp [slot]` to a library kernel's function (libInlineOf): run inline, then return as RET does
    const c = E.c, fp = lib.def.kind === 'round' || lib.def.kind === 'fabs';
    prepLibFp(E, lib);
    const slow = c.block(), lz = E.lz, fcmp = E.fcmp;
    const saved = fp ? { shift: E.stShift, f32: E.f32Mask, f32Raw: E.f32RawMask, g24: E.g24Mask, rng: E.rngMask, tagSet: E.tagSet, tagClr: E.tagClr, xs: E.xsDirty, xd: E.xdDirty, xsV: E.xsValid, xdV: E.xdValid, stValid: E.stValid, c1: E.c1Clear, mm: E.mmClean } : null;
    emitLibRun(E, lib, slow, null);
    finishLibFp(E, lib);
    c.get(L_REG + 4).i32load(0, 0).set(L_TV); c.get(L_REG + 4).i32(4).add().set(L_REG + 4); // (its ret)
    E.lz = null; E.fcmp = null; // (the flags it left: in the lazy locals, their kind known at run time only)
    for (const site of E.retSitesOf[E.cur] ?? []) {
      c.get(L_TV).i32(site).eq();
      const i = c.if_(); E.count(PF.retLocal); E.inRet = true; E.jumpTo(site, E.insnIdx); E.inRet = false; c.end(); void i;
    }
    E.count(PF.ret);
    c.get(L_TV);
    E.exitToStack();
    c.end(); // slow
    E.lz = lz; E.fcmp = fcmp;
    if (saved) { E.x87Restore(saved); E.xsValid = saved.xsV; E.xdValid = saved.xdV; E.stValid = saved.stValid; E.c1Clear = saved.c1; E.mmClean = saved.mm; }
  }
  const t2s = insn.opsize === 4 ? E.t2Slot(t) : -1;
  if (t2s >= 0) { // (an import stub's jump to a tier-2 function: a tail call, guarded by the slot's value)
    const c = E.c;
    E.loadOp(t); c.set(L_TV);
    c.get(L_TV).i32(t2s).eq(); const i = c.hint(true).if_(); E.t2Tail(t2s, E.insnIdx); c.end(); void i;
    c.get(L_TV); E.exitToStack(); return;
  }
  if (E.apiInline && insn.opsize === 4 && !insn.jtab) { E.loadOp(t); E.c.set(L_T4); emitFastThunk(E, insn, b, true); E.c.get(L_T4); } // (an import stub `jmp [slot]` to a thunk with a fast path)
  else E.loadOp(t);
  if (insn.opsize === 2) E.c.i32(0xffff).and();
  if (insn.jtab && insn.jtab.targets.some((a) => E.byEip.has(a))) { E.jumpTable(insn); return; }
  E.count(PF.indirect);
  if (globalThis.ORTHROS_SITE_PROF) { E.c.set(L_TV); E.siteProf(insn.addr, 'ijmp'); E.c.get(L_TV); }
  E.exitToStack();
};
HANDLERS[OP.JCC] = (E, insn, b) => {
  const c = E.c;
  E.pushCond(insn.cc);
  const h = E.hotHints ? E.branchHint(insn) : null; // (hotcode.js hotHints: the rare side placed after the hot code)
  const i = (h === null ? c : c.hint(h)).if_();
  E.jumpTo(insn.ops[0].v, b.insns.length);
  c.end(); void i;
};
HANDLERS[OP.CALL] = (E, insn, b) => {
  const c = E.c; const t = insn.ops[0];
  if (t.t === OT.REL) {
    c.i32(insn.next).set(L_TV); pushValue(E, insn.opsize);
    if (E.t2 && insn.opsize === 4 && E.t2.calls.has(t.v)) { E.t2Call(t.v, insn.next, b.insns.length); return; }
    if (E.nest && insn.opsize === 4 && !E.byEip.has(t.v) && E.byEip.has(insn.next)) { // (see nestCall)
      c.i32(t.v).set(L_TV); E.nestCall(insn.next, b.insns.length);
    }
    E.inCall = true; E.jumpTo(insn.opsize === 2 ? t.v & 0xffff : t.v, b.insns.length); E.inCall = false; // (inCall: see siteProf)
    return;
  }
  // a fast API through a slot that still holds its thunk (and no parked call being resumed): run inline, the block
  // goes on (see inlineApiOf); otherwise the ordinary call below
  const api = insn.inlineApi, lib = insn.libInline, done = api || lib ? c.block() : null;
  if (api) {
    const slow = c.block();
    c.i32(0).i32load(api.slot).i32(api.thunk).ne().get(L_STATE).i32load(ST.RESUMING).or().hint(false).br_if(slow);
    emitInlineApi(E, api.fid, slow);
    E.stats.inlineApi = (E.stats.inlineApi ?? 0) + 1;
    c.br(done);
    c.end(); // slow
  }
  if (lib) { // a library kernel's function (libInlineOf): run inline, the block goes on at the return site
    prepLibFp(E, lib);
    const slow = c.block();
    emitLibRun(E, lib, slow, insn.next);
    c.br(done);
    c.end(); // slow
  }
  E.loadOp(t); c.set(L_T4);
  c.i32(insn.next).set(L_TV); pushValue(E, insn.opsize);
  if (E.apiInline && insn.opsize === 4) emitFastThunk(E, insn, b, false); // (a thunk with a fast path: run here, see emitFastThunk)
  // a call through an import slot holding a tier-2 function: that function called, guarded by the slot's value
  const t2s = insn.opsize === 4 ? E.t2Slot(t) : -1;
  if (t2s >= 0) { c.get(L_T4).i32(t2s).eq(); const i = c.hint(true).if_(); E.t2Call(t2s, insn.next, b.insns.length); c.end(); void i; }
  if (E.nest && insn.opsize === 4 && E.byEip.has(insn.next)) { c.get(L_T4).set(L_TV); E.nestCall(insn.next, E.insnIdx); } // (see nestCall)
  c.get(L_T4); if (insn.opsize === 2) c.i32(0xffff).and();
  E.count(PF.indirect);
  if (globalThis.ORTHROS_SITE_PROF) { c.set(L_TV); E.siteProf(insn.addr, t.t === OT.MEM && t.base < 0 && t.index < 0 ? 'icallAbs' : 'icall'); c.get(L_TV); }
  E.exitToStack();
  if (api || lib) c.end(); // done: the block continues after the call
  if (lib) { E.lz = null; E.fcmp = null; finishLibFp(E, lib); } // (the flags the kernel left: in the lazy locals, their kind known at run time only)
};
/**
 * An indirect CALL / JMP whose target (L_T4) turns out to be an API thunk with a WASM fast path (opts.apiInline): the
 * runtime module's fastApi runs from the region instead of from the dispatcher — a COM method of the Direct3D device
 * recorded in the deferred queue, AddRef / Release, a surface's GetDesc, the timers... (runtime.js FAST_TABLE), reached
 * through a register or a vtable slot, which the translation cannot tell at translation time (the calls through an
 * import slot it can are run inline: emitInlineApi). Before, each such call left the region (the registers and flags
 * written back), went through the dispatcher's loop, which ran the same fastApi, and entered the region of the return
 * site anew (its prologue, a hash probe and an indirect call). fastApi reads ESP and the stack, writes EAX, ESP and EIP
 * (the return address it pops) and nothing else of the state: ESP is written to the state block before, EAX and ESP read
 * back after; a CALL then goes on at its return site (locally when the region holds it), a JMP (an import stub reached by
 * a call) returns as RET does. Not handled (fastApi returns 0: a parked call being resumed, an argument its path does not
 * cover), or a return address that is the dispatcher's stop address: the region is left as before, the state untouched.
 * The guest work is the same instructions: only where the fast path runs from changes.
 */
function emitFastThunk(E, insn, b, viaJmp) {
  const c = E.c;
  c.get(L_T4).i32(THUNK_BASE).sub().i32(THUNK_END - THUNK_BASE).lt_u();
  const thunk = c.if_();
  c.get(L_T4).i32(THUNK_BASE).sub().i32(4).shr_u().tee(L_T5).i32load8u(FAST_TABLE).tee(L_T3);
  if (THUNK_SIZE !== 16) throw new Error('emitFastThunk: THUNK_SIZE');
  // (a CALL's return address the stop address: the dispatcher must see it)
  if (!viaJmp) c.get(L_STATE).i32load(ST.STOP_AT).i32(insn.next).ne().and();
  const fast = c.if_();
  c.get(L_STATE).get(L_REG + 4).i32store(ST.GPR + 16);
  c.get(L_T3).get(L_STATE).get(L_T5).call(IMP_FASTAPI);
  const handled = c.if_();
  c.get(L_STATE).i32load(ST.GPR).set(L_REG); c.get(L_STATE).i32load(ST.GPR + 16).set(L_REG + 4);
  E.count(PF.apiInline);
  if (E.prof) c.get(L_T3).i32(2).shl().get(L_T3).i32(2).shl().i32load(FAST_PROF).i32(1).add().i32store(FAST_PROF);
  if (!viaJmp) E.jumpTo(insn.next, b.insns.length);
  else {
    // (returning: the address it popped, to a return site of the region locally, else out as RET leaves)
    c.get(L_STATE).i32load(ST.EIP).set(L_TV);
    for (const site of E.retSitesOf[E.cur] ?? []) {
      c.get(L_TV).i32(site).eq();
      const i = c.if_(); E.count(PF.retLocal); E.inRet = true; E.jumpTo(site, E.insnIdx); E.inRet = false; c.end(); void i;
    }
    E.count(PF.ret);
    c.get(L_TV); E.exitToStack();
  }
  c.end(); void handled;
  c.end(); void fast;
  c.end(); void thunk;
}
/**
 * The dispatcher's fast path (runtime.js fastApi) of API `fid` on the register locals: stdcall arguments at [esp]
 * (no return address pushed), popped; result in eax; `slow` taken for the cases left to the JavaScript handler
 * (a critical section owned by another thread, a TLS index beyond the TEB's slots).
 */
function emitInlineApi(E, fid, slow, viaJmp = false) {
  const c = E.c, SP = L_REG + 4, AX = L_REG, TEB = L_FS, A = L_T4, T = L_T3;
  // reached by a jump from an import stub: the caller's return address on top of the stack (into L_TV, popped with the
  // arguments); called: the arguments at [esp]
  const base = viaJmp ? 4 : 0;
  if (viaJmp) c.get(SP).i32load(0).set(L_TV);
  const arg = (k) => { c.get(SP).i32load(base + 4 * k); };
  const pop = (n) => { if (base + 4 * n) c.get(SP).i32(base + 4 * n).add().set(SP); };
  switch (fid) {
    case 1: c.get(TEB).i32load(0x34).set(AX); pop(0); break; // GetLastError
    case 2: c.get(TEB); arg(0); c.i32store(0x34); c.i32(0).set(AX); pop(1); break; // SetLastError
    case 3: // TlsGetValue(i < 64): the last error cleared
      arg(0); c.tee(A).i32(64).ge_u().br_if(slow);
      c.get(TEB).i32(0).i32store(0x34);
      c.get(TEB).get(A).i32(2).shl().add().i32load(0xe10).set(AX); pop(1); break;
    case 4: // TlsSetValue(i < 64, v)
      arg(0); c.tee(A).i32(64).ge_u().br_if(slow);
      c.get(TEB).get(A).i32(2).shl().add(); arg(1); c.i32store(0xe10); c.i32(1).set(AX); pop(2); break;
    case 5: { // EnterCriticalSection: owned by this thread -> recursion; free -> taken; else the JavaScript handler
      arg(0); c.set(A);
      const done = c.block(), own = c.block();
      c.get(A).i32load(12).get(TEB).i32load(0x24).eq().br_if(own);
      c.get(A).i32load(4).i32(-1).ne().br_if(slow);
      c.get(A).i32(0).i32store(4); c.get(A).i32(1).i32store(8); c.get(A).get(TEB).i32load(0x24).i32store(12);
      c.br(done);
      c.end(); // own
      c.get(A).get(A).i32load(8).i32(1).add().i32store(8); c.get(A).get(A).i32load(4).i32(1).add().i32store(4);
      c.end(); // done
      c.i32(0).set(AX); pop(1); break;
    }
    case 6: { // LeaveCriticalSection
      arg(0); c.set(A);
      c.get(A).get(A).i32load(8).i32(1).sub().tee(T).i32store(8);
      c.get(A).get(A).i32load(4).i32(1).sub().i32store(4);
      c.get(T).i32(0).le_s(); const i = c.if_(); c.get(A).i32(0).i32store(12); c.get(A).i32(-1).i32store(4); c.get(A).i32(0).i32store(8); c.end(); void i;
      c.i32(0).set(AX); pop(1); break;
    }
    case 8: arg(0); c.set(A); c.get(A).get(A).i32load(0).i32(1).add().tee(AX).i32store(0); pop(1); break; // InterlockedIncrement
    case 9: arg(0); c.set(A); c.get(A).get(A).i32load(0).i32(1).sub().tee(AX).i32store(0); pop(1); break; // InterlockedDecrement
    case 10: arg(0); c.set(A); c.get(A).i32load(0).set(T); c.get(A); arg(1); c.i32store(0); c.get(T).set(AX); pop(2); break; // InterlockedExchange
    case 11: arg(0); c.set(A); c.get(A).i32load(0).set(T); c.get(A).get(T); arg(1); c.add().i32store(0); c.get(T).set(AX); pop(2); break; // ExchangeAdd
    case 12: { // InterlockedCompareExchange(dest, exchange, comparand)
      arg(0); c.set(A); c.get(A).i32load(0).set(T);
      c.get(T); arg(2); c.eq(); const i = c.if_(); c.get(A); arg(1); c.i32store(0); c.end(); void i;
      c.get(T).set(AX); pop(3); break;
    }
    case 13: c.get(TEB).i32load(0x24).set(AX); pop(0); break; // GetCurrentThreadId
    case 14: c.get(TEB).i32load(0x20).set(AX); pop(0); break; // GetCurrentProcessId
    case 15: c.i32(0).i32load(PROC_CONSTS).set(AX); pop(0); break; // GetProcessHeap
    case 17: case 18: { // a mutex (memory.js MUTEX_HANDLES; A = its state: owner, count, flags)
      arg(0); c.tee(A).i32(MUTEX_HANDLE_END).ge_u().get(A).i32(3).and().or().br_if(slow);
      c.get(A).i32load(MUTEX_HANDLES).tee(A).eqz().br_if(slow);
      if (fid === 17) { // WaitForSingleObject: owned by this thread -> recursion; free, no flag -> taken
        const done = c.block(), own = c.block();
        c.get(A).i32load(0).tee(T).get(TEB).i32load(0x24).eq().br_if(own);
        c.get(T).get(A).i32load(8).or().br_if(slow);
        c.get(A).get(TEB).i32load(0x24).i32store(0); c.get(A).i32(1).i32store(4);
        c.br(done);
        c.end(); // own
        c.get(A).get(A).i32load(4).i32(1).add().i32store(4);
        c.end(); // done
        c.i32(0).set(AX); pop(2);
      } else { // ReleaseMutex by its owner: one level less; the last one without a parked waiter
        c.get(A).i32load(0).get(TEB).i32load(0x24).ne().br_if(slow);
        c.get(A).i32load(4).i32(1).sub().tee(T).eqz().get(A).i32load(8).i32(0).ne().and().br_if(slow);
        c.get(A).get(T).i32store(4);
        c.get(T).eqz(); const i = c.if_(); c.get(A).i32(0).i32store(0); c.end(); void i;
        c.i32(1).set(AX); pop(1);
      }
      break;
    }
    default: throw new Error(`emitInlineApi: fid ${fid}`);
  }
}
HANDLERS[OP.RET] = (E, insn) => {
  const c = E.c; const size = insn.opsize;
  c.get(L_REG + 4); if (size === 2) c.i32load16u(0); else c.i32load(0, 0); c.set(L_TV);
  c.get(L_REG + 4).i32(size + (insn.ops.length ? insn.ops[0].v : 0)).add().set(L_REG + 4);
  // returning to a call site of this region (a callee inlined into the caller's region): intra-region jump
  // instead of leaving the region and chaining back into it
  for (const site of E.retSitesOf[E.cur] ?? []) {
    c.get(L_TV).i32(site).eq();
    const i = c.if_(); E.count(PF.retLocal); E.inRet = true; E.jumpTo(site, E.insnIdx); E.inRet = false; c.end(); void i;
  }
  if (E.t2) { E.t2Ret(); return; }
  E.count(PF.ret);
  E.siteProf(insn.addr, 'ret');
  c.get(L_TV);
  E.exitToStack();
};
function loopOp(kind) {
  return (E, insn, b) => {
    const c = E.c;
    if (insn.adsize === 2) { E.fallback(insn); return; }
    if (kind === 'jecxz') { c.get(L_REG + 1).eqz(); }
    else {
      c.get(L_REG + 1).i32(1).sub().set(L_REG + 1);
      c.get(L_REG + 1).i32(0).ne();
      if (kind === 'loope') { E.pushCond(4); c.and(); } else if (kind === 'loopne') { E.pushCond(5); c.and(); }
    }
    const i = c.if_(); E.jumpTo(insn.ops[0].v, b.insns.length); c.end(); void i;
  };
}
HANDLERS[OP.LOOP] = loopOp('loop'); HANDLERS[OP.LOOPE] = loopOp('loope'); HANDLERS[OP.LOOPNE] = loopOp('loopne'); HANDLERS[OP.JECXZ] = loopOp('jecxz');
HANDLERS[OP.HLT] = (E, insn) => E.exitCode(EXIT.HALT, insn.addr);
HANDLERS[OP.INT3] = (E, insn) => E.exitCode(EXIT.BREAK, insn.addr, 3);
HANDLERS[OP.UD2] = (E, insn) => E.exitCode(EXIT.FAULT, insn.addr, 6);
HANDLERS[OP.INVALID] = (E, insn) => E.exitCode(EXIT.FAULT, insn.addr, 6);
HANDLERS[OP.NOP] = () => {};
HANDLERS[OP.PAUSE] = () => {};
HANDLERS[OP.WAIT] = () => {};
HANDLERS[OP.LFENCE] = () => {}; HANDLERS[OP.MFENCE] = () => {}; HANDLERS[OP.SFENCE] = () => {}; HANDLERS[OP.PREFETCH] = () => {}; HANDLERS[OP.CLFLUSH] = () => {};
HANDLERS[OP.CLC] = (E) => { if (E.flagsLive() & FL_REST) E.materialize(); else E.discardFlags(); E.c.get(L_EFLAGS).i32(~F.CF).and().set(L_EFLAGS); };
HANDLERS[OP.STC] = (E) => { if (E.flagsLive() & FL_REST) E.materialize(); else E.discardFlags(); E.c.get(L_EFLAGS).i32(F.CF).or().set(L_EFLAGS); };
HANDLERS[OP.CMC] = (E) => { E.materialize(); E.c.get(L_EFLAGS).i32(F.CF).xor().set(L_EFLAGS); };
HANDLERS[OP.CLD] = (E) => { E.c.get(L_EFLAGS).i32(~F.DF).and().set(L_EFLAGS); };
HANDLERS[OP.STD] = (E) => { E.c.get(L_EFLAGS).i32(F.DF).or().set(L_EFLAGS); };
HANDLERS[OP.CLI] = () => {}; HANDLERS[OP.STI] = () => {};

// ---- string ops (32-bit address size; DF from EFLAGS)
/** REP MOVS / REP STOS below this many elements run the element loop: memory.copy / memory.fill cost a call into
 *  the engine (~8-10 ns in V8, more for overlapping copies) where the loop moves an element in ~0.6 ns (MOVS) or
 *  ~0.4 ns (STOS) — the crossovers measured with tools/bench/strop-bench.mjs. */
const REP_BULK_MIN = { movs: 12, stos: 28 };
/**
 * REP MOVS / REP STOS (L_T4 = the signed element step, L_T6 = EDI before). The whole range goes to one
 * memory.copy / memory.fill when that gives the element-by-element result:
 * - MOVS, either direction, unless the destination starts inside the source range on the side the copy moves
 *   towards (forward with 0 < EDI-ESI < bytes, backward with 0 < ESI-EDI < bytes): there the x86 element order
 *   reads bytes it has already written and replicates a pattern, which memmove semantics would not. (A C
 *   runtime's memmove copies forward when dst < src and backward — STD — when dst > src: both qualify.)
 *   Not with an FS-overridden source (a segment base: the element loop adds it).
 * - STOS, either direction, when the element is one byte repeated (always for bytes; memset's replicated
 *   pattern for words/dwords): the filled range is the same whatever the order.
 * The range is [ESI/EDI, +bytes) forward and [ESI/EDI + size - bytes, ESI/EDI + size) backward; ESI/EDI end
 * moved by ECX * step, ECX = 0. A range reaching outside the memory traps before writing anything where the
 * element loop traps part-way: JIT'd code reports either as a fault in the region, without precise registers.
 * Counts under REP_BULK_MIN or whose byte length would not fit in 31 bits (no wrap-around in the arithmetic),
 * and the cases above, run the element loop.
 */
function repStore(E, insn, kind, size, fsSrc, body) {
  const c = E.c; const sz = size; const min = REP_BULK_MIN[kind];
  const outer = c.block();
  if (!(kind === 'movs' && fsSrc)) {
    c.get(L_REG + 1).i32(min).sub().i32(((0x7fffffff / sz) | 0) - min + 1).lt_u();
    const cand = c.if_();
    c.get(L_REG + 1).i32(sz).mul().set(L_T7); // byte length
    // one arm per direction (constant offsets: measured 1-2 ns cheaper than selecting them from L_T4)
    const arm = (back) => {
      if (kind === 'movs') {
        // how far the destination lies ahead of the source in the copy direction: unsafe when in [1, bytes-1]
        if (back) c.get(L_REG + 6).get(L_REG + 7); else c.get(L_REG + 7).get(L_REG + 6);
        c.sub().i32(1).sub().get(L_T7).i32(1).sub().ge_u();
      } else if (sz > 1) { E.loadReg(sz, 0); E.loadReg(1, 0); c.i32(sz === 4 ? 0x01010101 : 0x0101).mul().eq(); }
      const ok = kind === 'movs' || sz > 1 ? c.if_() : null;
      // the low ends of the ranges: ESI/EDI forward, ESI/EDI + size - bytes backward
      const low = (r) => { c.get(L_REG + r); if (back) c.i32(sz).add().get(L_T7).sub(); };
      if (kind === 'movs') { low(7); low(6); c.get(L_T7).memcopy(); } else { low(7); E.loadReg(1, 0); c.get(L_T7).memfill(); }
      if (kind === 'movs') { c.get(L_REG + 6).get(L_T7); if (back) c.sub(); else c.add(); c.set(L_REG + 6); }
      c.get(L_REG + 7).get(L_T7); if (back) c.sub(); else c.add(); c.set(L_REG + 7);
      c.i32(0).set(L_REG + 1);
      c.br(outer);
      if (ok) c.end();
    };
    c.get(L_T4).i32(0).lt_s(); const dir = c.if_(); arm(true); c.else_(); arm(false); c.end(); void dir;
    c.end(); void cand;
  }
  // element loop (one loop stepping by L_T4: two loops with constant steps, one per direction, measured ~1 ns slower)
  c.get(L_REG + 1);
  const any = c.if_();
  const lp = c.loop(); body(); c.get(L_REG + 1).i32(1).sub().tee(L_REG + 1).br_if(lp); c.end();
  c.end(); void any;
  c.end(); void outer;
}
function strOp(kind) {
  return (E, insn) => {
    const c = E.c;
    if (insn.adsize === 2) { E.fallback(insn); return; }
    const size = insn.ops[0].size; const sz = size;
    const fsBase = insn.ops.some((o) => o.seg === SEG.FS) ? L_FS : -1;
    // delta = DF ? -size : size
    c.get(L_EFLAGS).i32(F.DF).and(); const ifd = c.if_(T.i32); c.i32(-sz); c.else_(); c.i32(sz); c.end(); void ifd; c.set(L_T4);
    const body = () => {
      switch (kind) {
        case 'movs': c.get(L_REG + 7).get(L_REG + 6); if (fsBase >= 0) c.get(L_FS).add(); E.loadMem(size); E.storeMem(size); c.get(L_REG + 6).get(L_T4).add().set(L_REG + 6); c.get(L_REG + 7).get(L_T4).add().set(L_REG + 7); break;
        case 'stos': c.get(L_REG + 7); E.loadReg(size, 0); E.storeMem(size); c.get(L_REG + 7).get(L_T4).add().set(L_REG + 7); break;
        case 'lods': c.get(L_REG + 6); if (fsBase >= 0) c.get(L_FS).add(); E.loadMem(size); c.set(L_TV); E.storeRegFrom(size, 0, L_TV); c.get(L_REG + 6).get(L_T4).add().set(L_REG + 6); break;
        case 'scas': E.loadReg(size, 0); c.set(L_LZA); c.get(L_REG + 7); E.loadMem(size); c.set(L_LZB); c.get(L_LZA).get(L_LZB).sub(); maskTo(E, size); c.set(L_LZRES); c.i32((LZ.SUB << 2) | SZLOG[size]).set(L_LZOP); c.get(L_REG + 7).get(L_T4).add().set(L_REG + 7); break;
        case 'cmps': c.get(L_REG + 6); if (fsBase >= 0) c.get(L_FS).add(); E.loadMem(size); c.set(L_LZA); c.get(L_REG + 7); E.loadMem(size); c.set(L_LZB); c.get(L_LZA).get(L_LZB).sub(); maskTo(E, size); c.set(L_LZRES); c.i32((LZ.SUB << 2) | SZLOG[size]).set(L_LZOP); c.get(L_REG + 6).get(L_T4).add().set(L_REG + 6); c.get(L_REG + 7).get(L_T4).add().set(L_REG + 7); break;
      }
    };
    const isCmp = kind === 'scas' || kind === 'cmps';
    const writes = kind === 'movs' || kind === 'stos';
    // a single MOVS / STOS (opts.strSmcOne): it writes `size` bytes at the EDI before it whatever the direction — the
    // ordinary store's check of one map byte (smcCheck through L_TA, which the body leaves alone) instead of the range's
    // page loop with its direction selects
    const one = writes && !insn.rep && (E.opts.strSmcOne ?? JIT_DEFAULTS.strSmcOne);
    if (writes) c.get(L_REG + 7).set(one ? L_TA : L_T6); // EDI before: the written range is checked for translated code afterwards
    if (!insn.rep) { body(); if (isCmp) E.lz = { kind: LZ.SUB, sz: SZLOG[size] }; if (one) E.smcCheck(insn, size); else if (writes) E.smcRange(L_T6, insn); return; }
    // (every REP MOVS/STOS checks its range for translated code, word/dword STOS included)
    if (writes) { repStore(E, insn, kind, size, fsBase >= 0, body); E.lz = null; E.smcRange(L_T6, insn); return; }
    if (isCmp) E.materialize();
    // generic rep loop (lods/scas/cmps)
    const lp = c.loop();
    c.get(L_REG + 1).eqz();
    const ex = c.if_();
    c.else_();
    body();
    c.get(L_REG + 1).i32(1).sub().set(L_REG + 1);
    if (isCmp) {
      // repe: continue while ZF; repne: continue while !ZF
      c.get(L_LZRES).eqz(); if (insn.rep === 0xf2) c.eqz();
      const cont = c.if_(); c.br(lp); c.end(); void cont;
    } else c.br(lp);
    c.end(); void ex;
    c.end();
    // cmps/scas: the lazy op is set per iteration, so ecx == 0 leaves the (materialized) flags untouched
    E.lz = null;
  };
}
HANDLERS[OP.MOVS] = strOp('movs'); HANDLERS[OP.STOS] = strOp('stos'); HANDLERS[OP.LODS] = strOp('lods');
HANDLERS[OP.SCAS] = strOp('scas'); HANDLERS[OP.CMPS] = strOp('cmps');

export { L_S32, L_F32A, L_F32B, L_F32C, L_F64D, L_F64E, L_F64G, L_F64H, L_SW, L_CUT24, L_XS0, L_XD0, XMM_SHADOW_OPS, XMM_SHADOW64_OPS, Emitter, PF };
export { HANDLERS, L_STATE, L_REG, L_EFLAGS, L_LZOP, L_LZRES, L_LZA, L_LZB, L_TA, L_TV, L_T2, L_T3, L_T4, L_T5, L_T6, L_T7, L_XSH, L_I64A, L_I64B, L_F64A, L_F64B, L_TOP, L_FS, L_V0, L_V1, L_V2, L_XMM0, L_ST0, L_FTW, L_FPC, L_F64C, IMP_FLAGS, IMP_ROUND24, IMP_FALLBACK, IMP_EXP2M1, IMP_LOG2, IMP_LOG2P1, IMP_SCALB, IMP_SIN, IMP_COS, IMP_TAN, IMP_ATAN2, IMP_SINCOS, IMP_NAN2, IMP_ARITH24, IMP_F32RC, IMP_X87_ARITHF32, IMP_X87_ROUNDF32, IMP_X87_NANARITH, MASK, SIGN, BITS, touchesFpu };
