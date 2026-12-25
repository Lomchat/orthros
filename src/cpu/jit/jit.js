// JIT executor: translates regions on demand, keeps the funcref table + hash table used by the
// WASM dispatcher, and exposes the same run() interface as the interpreter.
import { EXIT, ST, F, SEG, CpuState } from '../state.js';
import { THUNK_BASE, THUNK_END, THUNK_SIZE, JIT_HASH_BASE, JIT_HASH_BITS, SMC_MAP_BASE, SMC_CODE, SMC_WATCH, SMC_NEXT, SMC_NULL, JIT_ALT_BASE, JIT_ALT_SLOTS, JIT_WARM_STATE } from '../memory.js';
import { NULL_PAGE_END, USER_END } from '../nullpage.js';
import { d3dxFastId } from './fast-d3dx.js';
import { buildRuntime, materializeFlags, supportsReturnCall, EXIT_TRANSLATE, EXIT_FPUMODE, EXIT_STEP, EXIT_T2MODE, HASH_ENTRY, HASH_PROBES, FAST_TABLE, FAST_NAMES, PROC_CONSTS, NEST_EPOCH, MATH_KERNELS, FID_DEFER, DEFER_SPEC, DEFER_SPECS, FID_ADDREF, FID_RELEASE, FID_PARAM_DESC, FID_SURF_DESC, FID_SURF_LOCK, FID_SURF_UNLOCK, FID_GET_XFORM, DEFER_RAW, DEFER_QUEUE, DEFER_DRAWS, DEFER_FX_MASK, DEFER_FX_XFORM, DEFER_F_FORGET, DEFER_TECH, DEFER_BEGIN, DEFER_END } from './runtime.js';
import { packItems, HotCounts, PACK_REGIONS, PACK_SHARE } from './hot-pack.js';
import { BlockList, BlockMap, unpackBatch } from './block-table.js';
import { translateRegion, buildRegionModule, JIT_PROF, PROF_OPS_BASE, JIT_DEFAULTS, profOffset, VisitSlots, x87ModeOf, X87_MODE_TOP } from './translate.js';
import { OP_NAMES, OP, OT, decode } from '../decoder.js';
import { RangeHeat, VISITED } from './heat.js';
import { HotWindow } from './hotcode.js';
import { Tier2 } from './tier2.js';
import { LIB_KERNELS, LIB_CALLS, LIB_LIVE, matchLibKernel, libKernelDefs, buildLibKernelModule } from './libkernels.js';
import { shardOf } from './translator-pool.js';
import { acct, C as ACCT } from '../../core/frame-acct.js';
import './translate-x87.js';
import './translate-sse-float.js';
import './translate-sse-int.js';

const CONSOLIDATE_EVERY = 128;
/**
 * Cold tier (Jit.runCold): instructions interpreted from one missed entry before it is translated on this thread
 * (code that turns out hot); until then its translation is asked of the background worker.
 */
const COLD_LIMIT = 1500;
/**
 * ... and until then while its translation is on its way (asked of a background worker, not answered): translating here
 * costs milliseconds of the game thread (3 ms a region measured on a restored machine: the translator itself is cold in
 * this worker), the answer usually comes sooner. Each COLD_LIMIT instructions the thread's slice ends: the answers come in.
 */
const COLD_LIMIT_ASKED = 16000;
/** decodes the cold tier keeps (~0.4 KB each): code runs there until its translation comes, seldom again */
const COLD_DECODES = 0x6000;
const COLD_CONTINUE = -1, COLD_TRANSLATE = -2;
/** instructions the cold tier never interprets (memory written outside their operands, or rare): translated — but
 * MOVS and STOS (32-bit addresses, no FS/GS segment), checked over the whole range they access (Jit.coldString) */
const COLD_NEVER = new Uint8Array(Object.keys(OP).length);
for (const k of ['MOVS', 'STOS', 'CMPS', 'SCAS', 'LODS', 'INS', 'OUTS', 'FXSAVE', 'FXRSTOR', 'FLDENV', 'FNSTENV', 'FRSTOR', 'FNSAVE', 'MASKMOVQ', 'MASKMOVDQU', 'ENTER', 'SYSENTER', 'INT', 'INT3', 'INTO', 'IRET', 'CALLF', 'JMPF', 'RETF', 'HLT', 'UD2', 'INVALID']) if (OP[k] !== undefined) COLD_NEVER[OP[k]] = 1;
/** instructions writing below ESP (at most 32 bytes: PUSHA) */
const COLD_STRINGS = new Set([OP.MOVS, OP.STOS]);
/** a REP MOVS / STOS of more bytes is translated (nothing bounds what one instruction moves otherwise) */
const COLD_REP_MAX = 1 << 24;
const COLD_PUSHES = new Uint8Array(Object.keys(OP).length);
for (const k of ['PUSH', 'PUSHA', 'PUSHF', 'CALL']) if (OP[k] !== undefined) COLD_PUSHES[OP[k]] = 1;
/** instructions that only read their first operand when it is memory (any other: taken as writing it) */
const COLD_READS = new Uint8Array(Object.keys(OP).length);
for (const k of ['CMP', 'TEST', 'JMP', 'CALL', 'PUSH', 'MUL', 'IMUL', 'DIV', 'IDIV', 'FLD', 'FILD', 'FLDCW', 'FADD', 'FMUL', 'FSUB', 'FSUBR', 'FDIV', 'FDIVR', 'FCOM', 'FCOMP', 'FIADD', 'FIMUL', 'FISUB', 'FISUBR', 'FIDIV', 'FIDIVR', 'FICOM', 'FICOMP', 'LDMXCSR']) if (OP[k] !== undefined) COLD_READS[OP[k]] = 1;
/** instructions whose memory operand is an address only: nothing accessed */
const COLD_NO_ACCESS = new Set([OP.LEA, OP.NOP, OP.PREFETCH]);
const COLD_BITSTRING = new Set([OP.BT, OP.BTS, OP.BTR, OP.BTC]);
/** addresses the SMC map covers (one byte per 4 KiB page, 0x80000 pages) */
const SMC_MAP_LIMIT = 0x80000000;
/** x87-mode versions of a region before it is translated with the mode tested at run time */
const MAX_FPU_VERSIONS = 4; // (24/53-bit precision x nearest/truncation: the four modes seen for code shared by a game's threads)
/**
 * a library kernel is dropped — its translation runs instead — once more than a quarter of its calls left the exact way
 * (EXIT_STEP at its entry: an input its path does not cover), looked at every LIB_FALLBACK_CHECK such calls
 */
const LIB_FALLBACK_CHECK = 4096;
/**
 * ORTHROS_LIBKERNELS=0 (debug global, or the environment — read once: Node's process.env is a native lookup, ~0.3 µs,
 * and this is asked for every block a region registers): no library kernels (libkernels.js)
 */
const LIBKERNELS_ENV = globalThis.process?.env?.ORTHROS_LIBKERNELS;
const libKernelsOff = () => { const g = globalThis.ORTHROS_LIBKERNELS ?? LIBKERNELS_ENV; return g === 0 || g === '0' || g === false || g === 'false'; };

/** Fold a pending lazy flag operation (left in the state block by JIT'd code) into the thread's EFLAGS. */
function foldLazyFlags(cpu) {
  const m = cpu.mem, b4 = cpu.b4;
  const op = m.u32[b4 + ST.LZ_OP / 4];
  if (!op) return;
  // (signed reads: materializeFlags masks its operands, and a small negative stays a small integer where an unsigned
  // value of 2^30 and more is boxed into a heap number per call — at every exit to JS, a top source of garbage)
  const ef = materializeFlags(op, m.i32[b4 + ST.LZ_RES / 4], m.i32[b4 + ST.LZ_SRC1 / 4], m.i32[b4 + ST.LZ_SRC2 / 4], m.i32[b4 + ST.EFLAGS / 4]);
  m.u32[b4 + ST.LZ_OP / 4] = 0;
  m.u32[b4 + ST.EFLAGS / 4] = ef;
}
CpuState.foldLazyFlags = foldLazyFlags;

/** a region's visit flags [block, end, flag address] as words (harvestVisitsStep rewrites them: its own copy) */
function visitWords(v) {
  if (!v || v instanceof Uint32Array) return v ?? null;
  const w = new Uint32Array(3 * v.length); v.forEach((x, i) => { w[3 * i] = x[0]; w[3 * i + 1] = x[1]; w[3 * i + 2] = x[2]; }); return w;
}

/**
 * The general pre-warming (bg-translate.js: V8 made to optimize the learned, urgent and consolidated regions ahead, off the
 * game's thread): off unless ORTHROS_JIT_WARM asks for it — no gain measured (docs/jit-code-shape.md "Pre-warming the
 * learned code"); the hot pack's own (warmPack) is another matter. `budget`: the functions warmed at most, by cores.
 */
export function warmConfig(rawWarm, rawBudget, cores = Number(globalThis.navigator?.hardwareConcurrency) || 0) {
  const warm = rawWarm !== undefined && !['', '0', 'false', 'off'].includes(String(rawWarm)), budget = Math.floor(Number(rawBudget));
  return { warm, budget: budget > 0 ? budget : cores >= 8 ? 1600 : cores >= 6 ? 1100 : 700 };
}

export class Jit {
  /**
   * @param {import('../memory.js').GuestMemory} mem
   * @param {import('../interp.js').Interp} interp fallback interpreter (shares the memory)
   * @param {{ smc?: boolean, chain?: boolean, log?: (msg: string) => void, warn?: (msg: string) => void }} [opts]
   */
  constructor(mem, interp, opts = {}) {
    this.mem = mem;
    this.interp = interp;
    this.opts = opts;
    this.cpu = null;
    this.drawOptOff = !!globalThis.ORTHROS_DRAW_OPT_OFF; // (measurement: setDrawOpt)
    this.dbgLong = null; // (debugging, ORTHROS_LONG_STEP_MS: time of the current run by part)
    // cold tier (runCold): missed entries -> instructions interpreted from them; its decodes by address (with their
    // bytes); entries to ask of the background worker
    // (testing, Node: ORTHROS_JIT_RANDOM_HEAT=<seed> gives every Jit a pseudo-random heat — about a quarter of the
    // addresses never ran — so that whole test suites run with regions cut at cold exits, see heat.js)
    /** code heat shaping the regions (heat.js: RangeHeat, a Map of counts, or null) and this thread's visit flags */
    this.heat = null; this.visitSlots = new VisitSlots();
    const rh = globalThis.process?.env?.ORTHROS_JIT_RANDOM_HEAT;
    if (rh) { const k = Number(rh) | 0; const hot = (a) => ((Math.imul((a ^ k) >>> 0, 0x9e3779b1) >>> 29) & 3) !== 0; this.heat = { get: (a) => (hot(a) ? VISITED : 0), has: hot }; }
    this.coldTier = !!opts.coldTier; this.coldLimit = opts.coldLimit ?? COLD_LIMIT; this.coldLimitAsked = opts.coldLimitAsked ?? globalThis.ORTHROS_COLD_ASKED ?? COLD_LIMIT_ASKED; this.coldFrom = new Map(); this.coldLim = 0; this.coldAsked = false; // (coldFrom: addresses in an entry's region, where its interpretation went on from -> the entry)
    this.cold = new Map(); this.coldDecodes = new Map(); this.coldRaw = null; this.coldGen = 0; this.coldQueue = [];
    this.table = new WebAssembly.Table({ initial: 4096, element: 'anyfunc' });
    this.shared = typeof SharedArrayBuffer !== 'undefined' && mem.memory.buffer instanceof SharedArrayBuffer; // (see bg-translate.js)
    const rtModule = new WebAssembly.Module(buildRuntime({ profile: !!opts.profile, shared: this.shared, countChains: opts.countChains, tailCalls: supportsReturnCall() }));
    this.runtime = new WebAssembly.Instance(rtModule, { env: { memory: mem.memory, table: this.table, now: opts.now ?? (() => 0), mmTime: opts.mmTime ?? opts.now ?? (() => 0), tickCount: opts.tickCount ?? opts.now ?? (() => 0) } }).exports;
    this.imports = {
      env: {
        memory: mem.memory,
        table: this.table,
        flags: this.runtime.flags,
        round24: this.runtime.round24,
        chain: this.runtime.chain,
        fastApi: this.runtime.fastApi,
        fallback: (eip) => this.fallback(eip),
      },
    };
    // transcendental kernels (pure WASM functions of the runtime module: no JS on the path, D004)
    for (const [name] of MATH_KERNELS) this.imports.env[name] = this.runtime[name];
    // Region chaining needs WASM tail calls (return_call_indirect); without them regions always
    // return to the dispatcher (slower transitions, same semantics).
    const tailCalls = supportsReturnCall();
    this.chaining = opts.chain !== false && tailCalls;
    if (!tailCalls && opts.warn) opts.warn('jit: return_call_indirect not supported by this engine, region chaining disabled');
    if (opts.log) opts.log(`jit: region chaining ${this.chaining ? 'on' : 'off'}`);
    /** @type {Array<{entry: number, start: number, end: number, blocks: any[], fnIdx: number}>} */
    this.regions = [];
    // regions with visit flags not seen set yet, in registration order, and the state of a harvest pass over them
    // (harvestVisitsStep: next to look at, kept so far — the list is compacted in place)
    this.visitRegions = []; this.harvestAt = 0; this.harvestKept = 0; this.harvestOut = null; this.harvestSeen = null;
    this.pending = []; // regions still living in their own single-function module
    this.byFn = new Map(); // table index -> live region
    this.blockMap = new BlockMap(this.byFn); // block eip -> { region, block } for every live region (re-insertion after hash eviction)
    this.consolidateEvery = opts.consolidateEvery ?? CONSOLIDATE_EVERY;
    this.byEntry = new Map();
    // block eips of regions that were entered under another x87 mode than the one they were specialized
    // for: translated from then on with the precision/rounding control tested at run time
    this.genericFpu = new Set();
    this.genericTop = new Set(); // (block addresses of regions translated testing the x87 stack top at run time: see EXIT_FPUMODE)
    /** region entries translated at a miss, [eip, x87 mode assumed (null: none / generic), ms since start] (learnRegions) */
    this.learned = null; this.missed = null; // (missed: entries met before their translation, for RegionFeed — an array, emptied by who feeds the translator)
    this.nextFn = 0;
    // Direct-chained fast-API thunks (runtime.js ftDefer/ftAddRef/ftRelease/ftOther): fixed table slots kept across clearTables
    this.ftSlots = null;
    if (this.chaining && !opts.profile && this.runtime.ftDefer) {
      const allocFt = (fn) => { const s = this.nextFn++; this.table.set(s, fn); return s; };
      this.ftSlots = { defer: allocFt(this.runtime.ftDefer), addRef: allocFt(this.runtime.ftAddRef), release: allocFt(this.runtime.ftRelease), other: allocFt(this.runtime.ftOther) };
    }
    this.stats = { regions: 0, blocks: 0, native: 0, fallback: 0, translateMs: 0, tEmit: 0, tBuild: 0, tModule: 0, tInstance: 0, tTableSet: 0, tConsolidate: 0, bytes: 0, misses: 0, invalidations: 0, dropped: 0, live: 0, fallbackSteps: 0, libKernels: 0, libFallbacks: 0, libInline: 0, loopBulk: 0, chained: 0, inlineApi: 0, consolidations: 0, bgInstallMs: 0, ifcvt: 0, fpuModeMisses: 0, fpuVersions: 0, genericTop: 0, dispatchBlocks: 0, reinserts: 0, steps: 0, prewarmMs: 0, prewarmed: 0, abSwitches: 0, interpRangeSteps: 0, smcKept: 0, smcChecks: 0, smcGroups: 0, smcGrouped: 0, nestSites: 0, linkedSites: 0, prof: null }; // (every field declared: one hidden class, see Vm's constructor)
    this.fallbackHist = opts.fallbackHist ? new Map() : null; // mnemonic -> interpreter fallback executions (diagnostic)
    this.lastFault = null;
    this.boundaries = null; // extra region boundaries (tests)
    this.pageRegions = new Map(); // page -> the regions with code on it (an array, never empty)
    // (fields set later, declared here: one hidden class for the dispatcher's loads, see Vm's constructor)
    this.refFast = null; this.refFastOff = false; this.lockFast = null; this.getXformFast = null; this.drawFast = null; this.fxSpecs = null; this.drawOptPending = false; this.xformOff = globalThis.ORTHROS_XFORM_FILTER === 0; this.xformPending = false; this.optFast = null; this.bg = null; this.stormAt = 0; this.stormCount = 0; this.fxDefer = null; this.fxDeferOff = false; // (xformOff: SetTransform filter, on by default; ORTHROS_XFORM_FILTER=0 disables)
    this.abOpts = null; this.abEpoch = 0; this.watches = null; this.pack = null; this.packBase = -1; this.hotCounts = null;
    /** tier 2 (tier2.js, opts.tier2: off by default): its profile window or its installed functions, and its last stats */
    this.t2 = null; this.t2Stats = null;
    /** hot-code experiment (hotcode.js, off by default): its profile window, the window's counts shaping the regions (hotOnly), its last stats */
    this.hot = null; this.hotHeat = null; this.hotStats = null;
    // library kernels (libkernels.js): the live ones by entry, the table index of each definition's function (-1: not
    // yet; the module made at the first), the entries dropped for leaving the exact way too often; the definitions on
    // (libKernelSet) and the option value they were derived from
    this.libLive = null; this.libFns = null; this.libExports = null; this.libOff = null; this.libSet = null; this.libSetOf = undefined;
    this.clearTables();
    if (opts.hotPack) this.enableHotPack();
  }

  /** Mark a thunk slot as having a WASM fast path (called for every created thunk). */
  markFast(idx, key, def) {
    // (IUnknown::AddRef/Release of every interface Orthros implements: com.js keeps their counts in guest memory)
    const dx = def && this.opts.d3dxFast !== false ? d3dxFastId(key) : undefined;
    // (opts.kernelFast false: the kernel32 fast paths — critical sections, mutexes, TLS, Interlocked... — left to JavaScript, for A/B)
    const fid = !def ? undefined : (this.opts.kernelFast !== false ? FAST_NAMES[key] : undefined) ?? dx ?? (key.startsWith('com.dll!') && this.opts.comRefs !== false ? (key.endsWith('::AddRef') ? FID_ADDREF : key.endsWith('::Release') ? FID_RELEASE : undefined) : undefined);
    const name = key.slice(key.indexOf('!') + 1);
    const defer = def && this.opts.deferCom !== false && (this.opts.deferDraws !== false || !DEFER_DRAWS.has(name)) ? DEFER_SPECS[name] : undefined;
    this.mem.u8[FAST_TABLE + idx] = fid ?? (defer !== undefined ? FID_DEFER : 0);
    this.mem.write32(DEFER_SPEC + 4 * idx, defer ?? 0);
    // (the fast paths of the API-layer work — D3DX math, effect parameter and surface descriptions, raw values — switchable for
    // measurement: setD3dxFast)
    if (dx !== undefined || fid === FID_PARAM_DESC || fid === FID_SURF_DESC || (defer !== undefined && (defer & DEFER_RAW))) { (this.optFast ??= []).push([idx, this.mem.u8[FAST_TABLE + idx]]); if (this.d3dxFastOff) this.mem.u8[FAST_TABLE + idx] = 0; }
    // (an effect's technique calls queued: switchable on their own too, setFxDefer)
    if (fid === undefined && defer !== undefined && (defer & (DEFER_TECH | DEFER_BEGIN | DEFER_END))) { (this.fxDefer ??= []).push(idx); this.setFxDefer(!this.fxDeferOff); }
    // (surface locks on the fast path: off unless ?dbg=ORTHROS_LOCK_FAST=1 — no load measured faster, docs/api-layer.md; setLockFast)
    if (fid === FID_SURF_LOCK || fid === FID_SURF_UNLOCK) { (this.lockFast ??= []).push([idx, fid]); if (globalThis.ORTHROS_LOCK_FAST !== 1) this.mem.u8[FAST_TABLE + idx] = 0; }
    // (GetTransform fast path reads SHADOW_XFORM: only active while SetTransform shadow tracking & d3dxFast are on)
    if (fid === FID_GET_XFORM) { (this.getXformFast ??= []).push(idx); if (this.d3dxFastOff || this.drawOptOff || this.drawOptPending || this.xformOff || this.xformPending) this.mem.u8[FAST_TABLE + idx] = 0; }
    if (fid === FID_ADDREF || fid === FID_RELEASE) { (this.refFast ??= []).push([idx, fid]); if (this.refFastOff) this.mem.u8[FAST_TABLE + idx] = 0; }
    // (the queued draws and the lights / material / FVF filter, switchable for measurement: setDrawOpt)
    if (defer !== undefined && DEFER_DRAWS.has(name)) { (this.drawFast ??= []).push(idx); if (this.drawOptOff) this.mem.u8[FAST_TABLE + idx] = 0; }
    if (defer !== undefined && (defer & DEFER_FX_MASK)) { (this.fxSpecs ??= []).push([idx, defer]); this.mem.write32(DEFER_SPEC + 4 * idx, this.fxSpecOf(defer)); }
    this.syncFastThunk(idx);
  }
  fastChainOn() {
    if (!this.ftSlots) return false;
    if (globalThis.ORTHROS_FAST_CHAIN === 0 || globalThis.ORTHROS_FAST_CHAIN === '0' || globalThis.process?.env?.ORTHROS_FAST_CHAIN === '0') return false;
    return (this.abOpts?.fastChain ?? this.opts.fastChain ?? JIT_DEFAULTS.fastChain) !== false;
  }
  syncFastThunk(idx) {
    if (!this.ftSlots) return;
    const eip = THUNK_BASE + idx * THUNK_SIZE;
    const fid = this.fastChainOn() ? this.mem.u8[FAST_TABLE + idx] : 0;
    if (!fid) { this.hashRemove(eip); return; }
    const fnIdx = fid === FID_DEFER ? this.ftSlots.defer
      : fid === FID_ADDREF ? this.ftSlots.addRef
      : fid === FID_RELEASE ? this.ftSlots.release
      : this.ftSlots.other;
    this.hashInsert(eip, fnIdx, idx);
  }
  syncAllFastThunks() {
    if (!this.ftSlots || !this.fastChainOn()) return;
    const u8 = this.mem.u8;
    for (let idx = 0; idx < 0x10000; idx++) if (u8[FAST_TABLE + idx]) this.syncFastThunk(idx);
  }
  /**
   * (measurement, dbg:ORTHROS_DRAW_OPT_OFF) the draws queued or handled at the call, and the lights / material / FVF
   * filter (runtime.js DEFER_FX_*) on or off. The filter comes back on only once the queue has run (calls queued while
   * it was off did not keep their shadow entries; Vm.drainDeferred ends drawOptPending).
   */
  setDrawOpt(on) {
    this.drawOptOff = !on;
    for (const idx of this.drawFast ?? []) { this.mem.u8[FAST_TABLE + idx] = on ? FID_DEFER : 0; this.syncFastThunk(idx); }
    this.drawOptPending = on && this.mem.read32(DEFER_QUEUE) !== 0;
    if (!this.drawOptPending) this.setFxSpecs();
  }
  /** a spec as the switches leave it: the filter kinds (DEFER_FX_*) dropped while off (SetTransform's has its own switch) */
  fxSpecOf(spec) {
    const off = this.drawOptOff || this.drawOptPending || ((spec & DEFER_FX_MASK) === DEFER_FX_XFORM && (this.xformOff || this.xformPending));
    return off ? spec & ~(DEFER_FX_MASK | DEFER_F_FORGET) : spec;
  }
  setFxSpecs() {
    for (const [idx, spec] of this.fxSpecs ?? []) this.mem.write32(DEFER_SPEC + 4 * idx, this.fxSpecOf(spec));
    const gxOn = !this.d3dxFastOff && !this.drawOptOff && !this.drawOptPending && !this.xformOff && !this.xformPending;
    for (const idx of this.getXformFast ?? []) { this.mem.u8[FAST_TABLE + idx] = gxOn ? FID_GET_XFORM : 0; this.syncFastThunk(idx); }
  }
  /**
   * (measurement, dbg:ORTHROS_XFORM_FILTER=1, off by default) SetTransform of the matrix the device holds already dropped before it is
   * queued (runtime.js SHADOW_XFORM). Back on only once the queue has run: transforms queued while it was off did not
   * keep their shadow entries (their handlers do; Vm.drainDeferred ends xformPending).
   */
  setXformFilter(on) {
    this.xformOff = !on;
    this.xformPending = on && this.mem.read32(DEFER_QUEUE) !== 0;
    this.setFxSpecs();
  }
  /** (measurement, Vm.setApiFastPaths) AddRef/Release of Orthros COM objects on the fast path or in JavaScript */
  setRefFast(on) {
    this.refFastOff = !on;
    for (const [idx, fid] of this.refFast ?? []) { this.mem.u8[FAST_TABLE + idx] = on ? fid : 0; this.syncFastThunk(idx); }
  }
  /**
   * (measurement, dbg:ORTHROS_LOCK_FAST) IDirect3DSurface8/9::LockRect / UnlockRect on the WASM fast path or in
   * JavaScript: either way the lock state is the surfaces' lock entries (runtime.js FID_SURF_LOCK), so the switch may move
   * at any time; JavaScript arms no surface while it is off (d3d8.js Surface.arm); off by default (ORTHROS_LOCK_FAST=1: on)
   */
  setLockFast(on) { for (const [idx, fid] of this.lockFast ?? []) { this.mem.u8[FAST_TABLE + idx] = on ? fid : 0; this.syncFastThunk(idx); } }
  /** (measurement, dbg:ORTHROS_D3DX_FAST_OFF / ORTHROS_API_OPT_OFF) D3DX math (fast-d3dx.js), effect parameter descriptions and raw values on the WASM fast path or in JavaScript */
  setD3dxFast(on) {
    this.d3dxFastOff = !on;
    for (const [idx, fid] of this.optFast ?? []) { this.mem.u8[FAST_TABLE + idx] = on ? fid : 0; this.syncFastThunk(idx); }
    this.setFxSpecs();
    this.setFxDefer(!this.fxDeferOff);
    // (the bindings' issued-state filter: runtime.js DEFER_F_TEX / STREAM / IB — back on only once the queue has run: sets
    // queued while it was off did not update the shadow; Vm.drainDeferred ends optOnPending)
    this.optOnPending = on && this.mem.read32(DEFER_QUEUE) !== 0;
    this.mem.write32(PROC_CONSTS + 4, on && !this.optOnPending ? 0 : 1);
  }
  /**
   * (measurement, dbg:ORTHROS_FX_DEFER_OFF; off with the D3DX fast paths too) an effect's SetTechnique / Begin / End queued
   * (runtime.js DEFER_TECH / BEGIN / END) or handled in JavaScript at once — either way the effect keeps its technique
   * slots, so the switch may move at any time
   */
  setFxDefer(on) {
    this.fxDeferOff = !on;
    for (const idx of this.fxDefer ?? []) { this.mem.u8[FAST_TABLE + idx] = on && !this.d3dxFastOff ? FID_DEFER : 0; this.syncFastThunk(idx); }
  }
  /** Per-process constants used by fast paths. */
  setProcessConsts(processHeapHandle) { this.mem.write32(PROC_CONSTS, processHeapHandle); }

  clearTables() {
    this.mem.fill(JIT_HASH_BASE, HASH_ENTRY << JIT_HASH_BITS, 0);
    this.mem.fill(SMC_MAP_BASE, 0x80000, 0);
    // (the pages never mapped: plain stores there leave their region, see Emitter.smcCheck — harmless for regions
    // translated without null-page checks, whose stores go on)
    this.mem.fill(SMC_MAP_BASE, NULL_PAGE_END >>> 12, SMC_NULL);
    this.mem.fill(SMC_MAP_BASE + (USER_END >>> 12), (0x80000000 - USER_END) >>> 12, SMC_NULL);
    // (and the page below them SMC_NEXT, as below translated code: the grouped checks read one byte for two pages,
    // translate.js planSmcGroups)
    this.mem.u8[SMC_MAP_BASE + (USER_END >>> 12) - 1] |= SMC_NEXT;
    this.regions = [];
    this.visitRegions = []; this.harvestAt = 0; this.harvestKept = 0; // (a pass under way keeps what it found)
    this.pending = [];
    this.blockMap.clear();
    this.byEntry.clear();
    this.pageRegions.clear();
    this.byFn?.clear();
    this.genericFpu?.clear();
    this.genericTop?.clear();
    if (this.t2) { this.t2.discard(); this.t2 = null; }
    if (this.libLive) this.libLive.clear();
    this.mem.fill(LIB_LIVE, 4 * LIB_KERNELS.length, 0);
    this.bg?.consolInflight?.clear();
    this.syncAllFastThunks();
  }

  /** Drop every translation (e.g. between conformance cases). */
  reset() { this.clearTables(); }

  // ------------------------------------------------------------------ hash table
  hashInsert(eip, fnIdx, block) {
    const m = this.mem;
    let idx = Math.imul(eip, 0x9e3779b1) >>> (32 - JIT_HASH_BITS);
    let evict = 0;
    for (let p = 0; p < HASH_PROBES; p++) {
      const e = JIT_HASH_BASE + ((idx + p) & ((1 << JIT_HASH_BITS) - 1)) * HASH_ENTRY;
      const cur = m.read32(e);
      if (cur === 0 || cur === eip) { m.write32(e, eip); m.write32(e + 4, fnIdx); m.write32(e + 8, block); return; }
      if (evict === p && cur >= THUNK_BASE && cur < THUNK_END) evict = p + 1;
    }
    // evict the first non-thunk slot (keeps direct-chained fast thunks pinned)
    const e = JIT_HASH_BASE + ((idx + (evict < HASH_PROBES ? evict : 0)) & ((1 << JIT_HASH_BITS) - 1)) * HASH_ENTRY;
    m.write32(e, eip); m.write32(e + 4, fnIdx); m.write32(e + 8, block);
  }
  hashRemove(eip) {
    const m = this.mem;
    const idx = Math.imul(eip, 0x9e3779b1) >>> (32 - JIT_HASH_BITS);
    for (let p = 0; p < HASH_PROBES; p++) {
      const e = JIT_HASH_BASE + ((idx + p) & ((1 << JIT_HASH_BITS) - 1)) * HASH_ENTRY;
      if (m.read32(e) === eip) { m.write32(e, 0); return; }
    }
  }
  hashLookup(eip) {
    const m = this.mem;
    const idx = Math.imul(eip, 0x9e3779b1) >>> (32 - JIT_HASH_BITS);
    for (let p = 0; p < HASH_PROBES; p++) {
      const e = JIT_HASH_BASE + ((idx + p) & ((1 << JIT_HASH_BITS) - 1)) * HASH_ENTRY;
      if (m.read32(e) === eip) return { fnIdx: m.read32(e + 4), block: m.read32(e + 8) };
    }
    return null;
  }

  // ------------------------------------------------------------------ translation
  /**
   * Translate the region at `eip`. `version` ({ first, fpc }): another version of region `first` specialized for
   * x87 mode `fpc`, reached only through the entry guard of the previous version (not in the hash table).
   */
  translate(eip, version = null, assume = undefined) {
    // (frame accounting: a translation ahead of need — prewarm, while the game waits — stays in that category)
    const p = acct.enter(acct.cur === ACCT.ahead ? ACCT.ahead : ACCT.jit);
    try { return this.translateNow(eip, version, assume); } finally { acct.leave(p); }
  }
  translateNow(eip, version, assume) {
    const t0 = performance.now();
    if (!version && this.t2?.reinsert(eip)) return null; // (a tier-2 block whose hash entry was evicted)
    // a library function a kernel runs (libkernels.js): its kernel, not a translation
    const lib = version ? null : this.libKernel(eip);
    if (lib) return lib;
    // already translated (its hash entry was evicted): re-insert instead of retranslating
    const known = version ? null : this.blockMap.get(eip);
    if (known) { this.hashInsert(eip, known.region.fnIdx, known.block); this.stats.reinserts = (this.stats.reinserts ?? 0) + 1; return known.region; }
    // translation storm diagnostic: thousands of new regions per second means code is being retranslated
    if (!this.stormAt || t0 - this.stormAt > 1000) { this.stormAt = t0; this.stormCount = 0; }
    if (++this.stormCount === 2000 && this.opts.warn) this.opts.warn(`jit: translation storm (${this.stormCount} regions in ${(t0 - this.stormAt).toFixed(0)} ms) at ${eip.toString(16)}; stats ${JSON.stringify(this.stats)}`);
    // x87 regions are specialized for the precision/rounding control in force when they are first reached (and the
    // stack top: see x87ModeOf)
    let fpcAssume = version ? version.fpc : this.opts.fpuSpecialize === false || this.genericFpu.has(eip) ? null : assume !== undefined ? assume : x87ModeOf(this.mem, this.cpu.base, this.x87Top());
    if (fpcAssume !== null && (fpcAssume & X87_MODE_TOP) && this.genericTop.has(eip)) fpcAssume &= 0xf00;
    // (a version: the first version's blocks, see discoverRegion opts.onlyBlocks)
    const o = this.translateOpts(this.nextFn, fpcAssume);
    if (version) o.onlyBlocks = new Set(version.first.blocks.map((b) => b.eip));
    else this.hotBounds(eip, o);
    const { code, blocks, stats, fpcAssume: fpc } = translateRegion(this.mem, eip, o);
    const t1 = performance.now();
    if (stats.inlineApi) this.stats.inlineApi = (this.stats.inlineApi ?? 0) + stats.inlineApi; // (API call sites run inline, see translate.js inlineApiOf)
    if (stats.libInline) this.stats.libInline += stats.libInline; // (library kernels run inline, see translate.js libInlineOf)
    if (stats.loopBulk) this.stats.loopBulk += stats.loopBulk; // (copy and fill loops taken at once, translate.js bulkLoopOf)
    // (stores' SMC checks emitted, groups and the stores they cover: translate.js planSmcGroups)
    if (stats.smcChecks) { this.stats.smcChecks += stats.smcChecks; this.stats.smcGroups += stats.smcGroups ?? 0; this.stats.smcGrouped += stats.smcGrouped ?? 0; }
    if (stats.dispatchBlock) this.stats.dispatchBlocks++; // (regions whose dispatcher is no loop)
    if (stats.linked) this.stats.linkedSites += stats.linked; // (static exits linked, translate.js linkExit)
    if (stats.nestCalls) this.stats.nestSites += stats.nestCalls; // (call sites nested as WASM calls, translate.js nestCall)
    const bytes = buildRegionModule([code], ['r_' + eip.toString(16)], this.shared);
    const t2 = performance.now();
    let inst;
    try {
      const mod = new WebAssembly.Module(bytes);
      this.stats.tModule += performance.now() - t2;
      const t3 = performance.now();
      inst = new WebAssembly.Instance(mod, this.imports);
      this.stats.tInstance += performance.now() - t3;
    } catch (e) {
      throw new Error(`JIT module for ${eip.toString(16)} failed: ${e.message}`);
    }
    this.stats.tEmit += t1 - t0; this.stats.tBuild += t2 - t1;
    const fnIdx = this.reserveFn();
    const t4 = performance.now();
    this.table.set(fnIdx, inst.exports.r0);
    this.stats.tTableSet += performance.now() - t4;
    const region = this.register(eip, blocks, fnIdx, code, fpc, stats, version);
    // consolidation only after the region is registered: consolidate() keeps the pending regions
    // that byEntry still maps, so the one triggering it must already be there (or it would keep
    // its single-function instance forever)
    if (!version) this.pending.push(region); // (versions keep their own module: consolidation packs hash-reachable regions)
    if (this.pending.length >= this.consolidateEvery) {
      // With a background translator attached, pack and pre-compile consolidated modules off the game thread
      // (avoids synchronous consolidation stalls and lazy-recompilation waves mid-frame; ORTHROS_BG_CONSOLIDATE=0 disables).
      if (this.bg && globalThis.ORTHROS_BG_CONSOLIDATE !== 0 && globalThis.ORTHROS_BG_CONSOLIDATE !== '0') this.bgConsolidate();
      else { const tc = performance.now(); this.consolidate(); this.stats.tConsolidate += performance.now() - tc; }
    }
    this.stats.bytes += bytes.length; this.stats.translateMs += performance.now() - t0;
    if (!version && assume === undefined) this.noteMiss(eip, fpc, t0);
    if (this.opts.log) this.opts.log(`jit: region ${eip.toString(16)} blocks=${blocks.length} native=${stats.native} fallback=${stats.fallback} bytes=${bytes.length}`);
    return region;
  }

  /**
   * Measurement switch (harness dbg:ORTHROS_JIT_AB=<json>, empty: back to the defaults): translation options
   * overridden from now on, every translation dropped so that the code runs retranslated under them — an A/B of a
   * translation option within one session (same machine slot, same game state). Called between slices only.
   */
  switchOpts(over, internal = false) {
    this.abOpts = over && Object.keys(over).length ? over : null;
    for (const r of this.regions) this.table.set(r.fnIdx, null); // (the old modules become garbage)
    this.clearTables();
    // (the cold tier starts over too: an entry it had already asked of the background worker would otherwise be
    // interpreted up to its limit and translated here, every switch adding translation work on this thread)
    this.cold.clear(); this.coldQueue = [];
    this.abEpoch = (this.abEpoch ?? 0) + 1; // (background batches translated before: not installed, see bgInstallNow)
    this.stats.abSwitches = (this.stats.abSwitches ?? 0) + 1;
    // tier 2 (tier2.js): {"tier2": true} profiles then builds it, {"tier2Profile": true} profiles only unless tier2 is on
    // (the control arm of an A/B: the same window and retranslation); tier2Window / tier2Share tune it
    if (!internal && (over?.tier2 || over?.tier2Profile)) this.t2 = new Tier2(this, { window: over.tier2Window ?? JIT_DEFAULTS.tier2Window, share: over.tier2Share ?? JIT_DEFAULTS.tier2Share });
    // hot-code experiment (hotcode.js): {"hotProfile": true} counts a window, then translates everything again under the
    // hot* options (hotOnly, hotHints, hotLayout); any other switch forgets the window's counts. Not with tier 2's window:
    // both count through the same slots (tier 2's win), so a hot window beside it would count nothing — refused
    if (!internal) { this.hotHeat = null; this.hot = over?.hotProfile && !this.t2 ? new HotWindow(this, { window: over.hotWindow ?? JIT_DEFAULTS.hotWindow }) : null; }
  }
  /**
   * Region boundaries of a translation at `eip` under the hot-code experiment's `hotOwn` (hotcode.js): a block that ran
   * at least `hotOwn` times in the window and that a live region already holds is not copied — the new region ends
   * there and chains to it (one copy of each hot block). Not for x87-mode versions (their blocks must be the first
   * version's). `hotOwnCalls`: the same for direct call targets only (the call leaves the region, nothing else is cut).
   * Sets the translation options `o`.
   */
  hotBounds(eip, o) {
    const heat = this.hotHeat; if (!heat) return;
    const opt = (k) => this.abOpts?.[k] ?? this.opts[k] ?? JIT_DEFAULTS[k] ?? 0;
    const owned = (min) => ({ has: (a) => a !== eip && (heat.get(a) ?? 0) >= min && this.blockMap.has(a) });
    const min = opt('hotOwn'), calls = opt('hotOwnCalls');
    if (min) { const b = o.boundaries, own = owned(min); o.boundaries = { has: (a) => (b?.has(a) ?? false) || own.has(a) }; }
    if (calls) o.callBounds = owned(calls);
  }
  /** is tier 2 built at the end of a profile window (opts.tier2, ORTHROS_JIT_AB / ORTHROS_JIT_DEFAULTS)? */
  tier2Opt() { return this.abOpts?.tier2 ?? this.opts.tier2 ?? JIT_DEFAULTS.tier2 ?? false; } // (not a JIT_DEFAULTS key: the code cache keys on those)
  /**
   * The x87 mode to translate a learned region for: as learned (an entry learned by an earlier build has no stack top:
   * translated testing it at run time — assuming one would drop and translate again, on the game's thread, every such
   * region entered with another top), without the top when the option is off.
   */
  learnedMode(fpc) {
    if (fpc === null || fpc === undefined) return fpc;
    return this.x87Top() ? fpc : fpc & 0xf00;
  }
  /** are x87 regions specialized for the stack top at their entry (opts.x87Top, see x87ModeOf)? */
  x87Top() { return !!(this.abOpts?.x87Top ?? this.opts.x87Top ?? JIT_DEFAULTS.x87Top); }
  /** the code-shape options of JIT_DEFAULTS given to this Jit (the translator applies the defaults to the others) */
  codeOpts() {
    const o = {};
    for (const k of Object.keys(JIT_DEFAULTS)) if (this.opts[k] !== undefined) o[k] = this.opts[k];
    return o;
  }
  /** translateRegion options of a region at table index `fnIdx` specialized for x87 mode `fpcAssume` (null: generic) */
  translateOpts(fnIdx, fpcAssume) {
    if (this.abOpts) return { ...this.translateOptsBase(fnIdx, fpcAssume), ...this.abOpts };
    return this.translateOptsBase(fnIdx, fpcAssume);
  }
  translateOptsBase(fnIdx, fpcAssume) {
    const t2 = this.t2, bounds = t2?.bounds ? (this.boundaries ? new Set([...this.boundaries, ...t2.bounds]) : t2.bounds) : this.boundaries;
    const hot = this.hot?.state === 'profile' ? this.hot : null;
    return { countSlots: t2?.state === 'profile' ? t2.countSlots : hot ? hot.countSlots : null, boundaries: bounds, interpRanges: this.opts.interpRanges, smc: this.opts.smc !== false, chain: this.chaining, profile: this.opts.profile, fnIdx, fpcAssume, nestLoops: this.opts.nestLoops, countChains: this.opts.countChains, inlineApi: this.opts.inlineApi, blockCounts: this.opts.blockCounts, deadExitFlags: this.opts.deadExitFlags, heat: this.hotHeat ?? this.heat ?? null, visitSlots: this.visitSlots, ...this.codeOpts() };
  }
  /**
   * The live region holding `eip` (a region entry, else the region with a block starting there, else one whose block
   * covers it), or null — debugging listings.
   */
  regionAt(eip) {
    eip >>>= 0;
    const r = this.byEntry.get(eip) ?? this.blockMap.get(eip)?.region;
    if (r) return r;
    for (const x of this.byEntry.values()) if (x.blocks.some((b) => eip >= b.eip && eip < b.end)) return x;
    return null;
  }
  /**
   * Block heat (measurement, opts.coldExits): the guest instructions of the blocks that ran in the live translations
   * made with block counters, with their execution counts (summed over the regions holding them). Translations from
   * now on leave out of a region the successors a counted run never took (see discoverRegion). Returns the map's size.
   */
  collectHeat() {
    const heat = new Map();
    for (const r of this.regions) {
      const cs = this.blockCounts(r); if (!cs) continue;
      for (const b of r.blocks) {
        const n = cs[b.index]; if (!n) continue;
        for (let a = b.eip; a < b.end;) { heat.set(a, (heat.get(a) ?? 0) + n); try { a = decode(this.mem, a).next; } catch { break; } }
      }
    }
    this.heat = heat;
    return heat.size;
  }
  /**
   * Add [lo, hi) ranges (pairs) of code known to have run to the heat that shapes the regions translated from now on
   * (here and in the background translator).
   */
  heatAdd(pairs) {
    if (!pairs?.length) return;
    if (!(this.heat instanceof RangeHeat)) this.heat = new RangeHeat();
    this.heat.addPairs(pairs);
    const p = Int32Array.from(pairs);
    this.bg?.port?.postMessage({ type: 'heat', pairs: p });
  }
  /**
   * The blocks whose visit flag (opts.visit) was set since the last call, as pairs lo, hi, ... (added to the heat);
   * each block is reported once. (A whole harvest pass at once: see harvestVisitsStep.)
   */
  harvestVisits() {
    let out;
    while (!(out = this.harvestVisitsStep(Infinity)));
    return out;
  }
  /**
   * A harvest pass cut into steps of about `budgetMs` (time checked every 64 regions): null while the pass is not done,
   * then the pairs lo, hi, ... of the blocks whose visit flag was set (added to the heat), as harvestVisits.
   * The pass goes over the regions with flags not seen set yet (visitRegions, registration order — regions registered
   * meanwhile included, dropped ones skipped), and keeps only those flags: a block's entry leaves its region's list once
   * reported, a region leaves the list once it has none.
   */
  harvestVisitsStep(budgetMs = Infinity) {
    const u8 = this.mem.u8, list = this.visitRegions;
    const out = (this.harvestOut ??= []), seen = (this.harvestSeen ??= new Set());
    const t0 = budgetMs === Infinity ? 0 : performance.now();
    let i = this.harvestAt, w = this.harvestKept, n = 0;
    while (i < list.length) {
      const r = list[i++], v = r.visits;
      if (v) {
        let k = r.visitsLeft; // (the first words of v: block, end, flag address of the blocks not seen yet)
        for (let j = 0; j < k;) {
          if (!u8[v[j + 2]]) { j += 3; continue; }
          const a = v[j];
          if (!seen.has(a)) { seen.add(a); out.push(a, v[j + 1]); }
          k -= 3; v[j] = v[k]; v[j + 1] = v[k + 1]; v[j + 2] = v[k + 2];
        }
        r.visitsLeft = k;
        if (k) list[w++] = r; else r.visits = null;
      }
      if ((++n & 63) === 0 && i < list.length && performance.now() - t0 >= budgetMs) { this.harvestAt = i; this.harvestKept = w; return null; }
    }
    list.length = w;
    this.harvestAt = this.harvestKept = 0; this.harvestOut = null; this.harvestSeen = null;
    this.heatAdd(out);
    return out;
  }
  /** block execution counts of a region translated with opts.blockCounts (by block index), or null */
  blockCounts(region) {
    if (!(region.counters >= 0)) return null;
    const u32 = this.mem.u32, w = region.counters >>> 2;
    // (by block index — the emission order — while region.blocks is in address order)
    const out = new Array(region.blocks.length).fill(0);
    for (const b of region.blocks) out[b.index] = u32[w + b.index];
    return out;
  }

  /** A table index for a new region (the table grows by doubling). */
  reserveFn() {
    if (this.nextFn >= this.table.length) this.table.grow(Math.max(4096, this.table.length));
    return this.nextFn++;
  }
  /**
   * Record a region whose function is at table index `fnIdx`: lookup structures, hash entries of its blocks (not for
   * an FPU-mode version, reached through its first version's guard), code pages flagged for SMC detection.
   */
  register(eip, list, fnIdx, code, fpc, stats, version = null) {
    const blocks = list instanceof BlockList ? list : new BlockList(list), w = blocks.w;
    // the code pages the blocks cover (a region can span distant functions: not every page in between)
    // (as arrays, here and per page: a Set each, and the region's identity hash made for it, were a third of this function)
    const pages = [];
    for (let o = 0, top = -1; o < w.length; o += 3) for (let p = w[o] >>> 12; p <= (w[o + 1] - 1) >>> 12; p++) if (p > top) { pages.push(p); top = p; } else if (p !== top && !pages.includes(p)) pages.push(p);
    const region = { entry: eip, pages, blocks, fnIdx, code, fpc, loops: stats.loops ?? 0, calls: stats.calls, counters: stats.counters ?? -1, visits: visitWords(stats.visits), visitsLeft: stats.visits ? (stats.visits instanceof Uint32Array ? stats.visits.length : 3 * stats.visits.length) : 0, first: version?.first ?? null, versions: null, at: this.regions.length }; // (at: its index in this.regions, see dropOne)
    this.byFn.set(fnIdx, region);
    this.regions.push(region);
    if (region.visits) this.visitRegions.push(region);
    this.stats.live = this.regions.length;
    if (fnIdx < JIT_ALT_SLOTS) this.mem.write32(JIT_ALT_BASE + 4 * fnIdx, 0); // (no next version yet)
    if (!version) {
      this.byEntry.set(eip, region);
      const t2 = this.t2;
      // (a block at a library kernel's entry — a direct call into it translated with its caller — leaves its hash entry
      // to the kernel: the calls through the hash table run it)
      const lib = this.libKernelsOn();
      // (a block a hot pack's region holds stays there: its machine code is the optimized one kept, hot-pack.js)
      const p0 = this.pack !== null ? this.packBase : 0, p1 = this.pack !== null && !(fnIdx >= p0 && fnIdx < p0 + PACK_REGIONS) ? p0 + PACK_REGIONS : 0;
      for (let o = 0; o < w.length; o += 3) {
        const a = w[o], k = w[o + 2];
        if (p1 > 0) { const f = this.blockMap.fnAt(a); if (f >= p0 && f < p1) continue; }
        if (!t2?.owns(a) && (!lib || !this.libKernel(a))) this.hashInsert(a, fnIdx, k); this.blockMap.put(a, fnIdx, k);
      }
    }
    // mark code pages for SMC detection (and the page before each: a store crossing into a code page, see smcCheck)
    for (const p of region.pages) {
      this.mem.u8[SMC_MAP_BASE + p] |= SMC_CODE; // (SMC_NEXT and a write watch kept)
      if (p > 0) this.mem.u8[SMC_MAP_BASE + p - 1] |= SMC_NEXT;
      const s = this.pageRegions.get(p); if (s === undefined) this.pageRegions.set(p, [region]); else s.push(region);
    }
    this.stats.regions++; this.stats.blocks += blocks.length; this.stats.native += stats.native; this.stats.fallback += stats.fallback; this.stats.ifcvt += stats.ifcvt ?? 0;
    return region;
  }

  // ------------------------------------------------------------------ library kernels
  /** is any library kernel on (libKernelSet)? */
  libKernelsOn() { return this.libKernelSet() !== null; }
  /**
   * The kernel definitions on, or null: opts.libKernels (the in-session options, the Jit's, JIT_DEFAULTS) — true every
   * one, false none, a list of names (an array or a comma-separated string; 'memcmp' or 'msvcr71!memcmp') those named;
   * ORTHROS_LIBKERNELS=0: none.
   */
  libKernelSet() {
    const v = this.abOpts?.libKernels ?? this.opts.libKernels ?? JIT_DEFAULTS.libKernels;
    if (v !== this.libSetOf) { this.libSetOf = v; this.libSet = libKernelDefs(v); }
    return this.libSet === null || libKernelsOff() ? null : this.libSet;
  }
  /**
   * The kernel at `eip` (libkernels.js), hash entry (re)inserted, or null: one live already, else the code there
   * recognised (its fingerprint, in a library: opts.libScope) and the kernel installed — its function in the table, a
   * hash entry whose block is the entry address, the pages of the bytes it depends on flagged for SMC detection like a
   * region's (a write there drops it, see dropOne; recognised again or not at the next miss).
   */
  libKernel(eip) {
    let rec = this.libLive?.get(eip);
    if (!rec) {
      const on = this.libKernelSet();
      if (on === null || this.libOff?.has(eip)) return null;
      const d = matchLibKernel(this.mem.u8, eip, on);
      if (!d || (!d.linked && this.opts.libScope && !this.opts.libScope(eip))) return null; // (`linked`: a static library, in the program's own image)
      const i = LIB_KERNELS.indexOf(d);
      if (!this.libExports) {
        const mod = new WebAssembly.Module(buildLibKernelModule({ shared: this.shared, chain: this.chaining }));
        this.libExports = new WebAssembly.Instance(mod, { env: { memory: this.mem.memory, table: this.table, chain: this.runtime.chain } }).exports;
        this.libFns = LIB_KERNELS.map(() => -1);
      }
      if (this.libFns[i] < 0) { const f = this.reserveFn(); this.table.set(f, this.libExports['k' + i]); if (f < JIT_ALT_SLOTS) this.mem.write32(JIT_ALT_BASE + 4 * f, 0); this.libFns[i] = f; }
      const pages = new Set();
      for (const [o, n] of d.ranges) for (let p = (eip + o) >>> 12; p <= (eip + o + n - 1) >>> 12; p++) pages.add(p);
      rec = { entry: eip, pages: [...pages], blocks: [], fnIdx: this.libFns[i], kernel: d, fallbacks: 0, calls0: this.mem.read32(LIB_CALLS + 4 * i) >>> 0, index: i, first: null, versions: null };
      for (const p of rec.pages) {
        this.mem.u8[SMC_MAP_BASE + p] |= SMC_CODE;
        if (p > 0) this.mem.u8[SMC_MAP_BASE + p - 1] |= SMC_NEXT;
        const s = this.pageRegions.get(p); if (s === undefined) this.pageRegions.set(p, [rec]); else s.push(rec);
      }
      (this.libLive ??= new Map()).set(eip, rec);
      this.mem.write32(LIB_LIVE + 4 * i, eip); // (regions run it inline from now on: translate.js libInlineOf)
      this.stats.libKernels++;
      if (this.opts.log) this.opts.log(`jit: library kernel ${d.name} at ${eip.toString(16)}`);
    }
    this.hashInsert(eip, rec.fnIdx, eip);
    return rec;
  }
  /** (diagnostics) the live kernels: name, entry, calls that left the exact way */
  libReport() { return [...(this.libLive?.values() ?? [])].map((r) => `${r.kernel.name}@${r.entry.toString(16)} ${this.libCalls(r)} calls, ${r.fallbacks} off its path`).join(', '); }
  /** calls of a live kernel since it was installed */
  libCalls(rec) { return ((this.mem.read32(LIB_CALLS + 4 * rec.index) >>> 0) - rec.calls0) >>> 0; }
  /** A kernel left the exact way (EXIT_STEP at its entry): counted; too often, dropped for good (its translation runs). */
  libFallback(rec) {
    this.stats.libFallbacks++;
    if (++rec.fallbacks % LIB_FALLBACK_CHECK !== 0 || rec.fallbacks * 4 <= this.libCalls(rec)) return;
    (this.libOff ??= new Set()).add(rec.entry);
    this.dropOne(rec);
    this.opts.warn?.(`jit: library kernel ${rec.kernel.name} at ${rec.entry.toString(16)} dropped: ${rec.fallbacks} of ${this.libCalls(rec)} calls outside its path`);
  }

  // ------------------------------------------------------------------ background translation
  /**
   * Translate ahead in another worker (bg-translate.js) that shares the guest memory: `port` is that worker. Regions
   * come back compiled, in batches (one module each), and are installed by bgInstall() when their code bytes still
   * equal the ones translated.
   */
  attachBackground(port, cache = null, pack = null) {
    const rawWarm = globalThis.ORTHROS_JIT_WARM ?? globalThis.process?.env?.ORTHROS_JIT_WARM;
    const rawBudget = globalThis.ORTHROS_JIT_WARM_BUDGET ?? globalThis.process?.env?.ORTHROS_JIT_WARM_BUDGET;
    const { warm, budget } = warmConfig(rawWarm, rawBudget);
    this.bg = { port, shards: port.shards ?? 1, load: new Int32Array(port.shards ?? 1), asked: new Set(), urgent: 0, nextId: 1, inflight: new Map(), consolInflight: new Map(), sent: 0, installed: 0, rejected: 0, covered: 0, bgMs: 0, compileMs: 0, translateMs: 0, cacheHits: 0, cache: null, phase: 0, warm: [] };
    // (`cache`: the persistent cache of translations, see code-cache.js — { name, sources }, or null; `pack`: the hot pack kept, the same, see hot-pack.js)
    const bgOpts = { smc: this.opts.smc !== false, chain: this.chaining, profile: !!this.opts.profile, nestLoops: this.opts.nestLoops, countChains: this.opts.countChains, inlineApi: this.opts.inlineApi, interpRanges: this.opts.interpRanges, blockCounts: this.opts.blockCounts, deadExitFlags: this.opts.deadExitFlags, warm, ...this.codeOpts() };
    port.postMessage({ type: 'init', memory: this.mem.memory, cache, pack: this.hotCounts === null ? null : pack, warmBudget: budget, opts: bgOpts });
    if (this.heat instanceof RangeHeat) {
      const pairs = this.heat.pairs();
      port.postMessage({ type: 'heat', pairs }); // (the heat known so far)
    }
  }
  /** Notify background workers of the current session phase (0 boot, 1 menu/load, 2 busy 3D play) for pre-warm pacing. */
  bgPhase(phase) {
    const bg = this.bg;
    if (!bg || bg.phase === phase) return;
    bg.phase = phase;
    try { bg.port?.postMessage({ type: 'phase', phase }); } catch {}
  }
  /** The background translators are gone (the page follows another process, or one of them failed): everything is translated here again. */
  detachBackground() {
    const bg = this.bg; this.bg = null; this.coldQueue = [];
    // (the regions being packed there: packed here)
    for (const rec of bg?.consolInflight.values() ?? []) if (rec.epoch === (this.abEpoch ?? 0)) for (const r of rec.live) if (r.code && this.byEntry.get(r.entry) === r) this.pending.push(r);
    if (this.pending.length >= this.consolidateEvery) { const tc = performance.now(); this.consolidate(); this.stats.tConsolidate += performance.now() - tc; }
  }
  /** batches sent and not answered yet */
  bgPending() { return this.bg ? this.bg.inflight.size : 0; }
  /** batches waiting at the least busy translator (translator-pool.js) */
  bgLeast() { if (this.bg === null) return 0; const l = this.bg.load; let m = l[0]; for (let i = 1; i < l.length; i++) if (l[i] < m) m = l[i]; return m; }
  /** An entry met before its translation: reported to the server with the learned regions, and to the translator's feed. */
  noteMiss(eip, fpc, t) {
    if (this.learned && this.learned.length < 65536) this.learned.push([eip, fpc, Math.round(t)]);
    if (this.missed && this.missed.length < 4096) this.missed.push(eip);
  }
  /** batches of the cold tier sent and not answered yet; is batch `id` one of them? (installed first) */
  bgColdPending() { return this.bg ? this.bg.urgent : 0; }
  bgIsUrgent(id) { return ((this.bg?.inflight.get(id) ?? 0) & 0x100) !== 0; }
  /**
   * Ask the background worker for regions [eip, x87 mode (null: generic)] not translated yet; table indexes are
   * reserved now (an answer that is not installed leaves its index unused). `urgent`: the game runs them now (cold
   * tier): before the learned ones waiting there. Returns how many were sent.
   */
  bgPrewarm(list, urgent = false) {
    const bg = this.bg; if (!bg) return 0;
    const items = [];
    for (const [eip0, fpc] of list) {
      const eip = eip0 >>> 0;
      if (this.blockMap.has(eip) || !this.interp.executable(eip)) continue;
      if (this.opts.interpRanges?.some(([lo, hi]) => eip >= lo && eip < hi)) continue; // (debugging: left to the interpreter)
      if (this.libKernel(eip)) continue; // (a library kernel's entry)
      let mode = this.opts.fpuSpecialize === false || this.genericFpu.has(eip) ? null : this.learnedMode(fpc);
      if (mode !== null && mode !== undefined && this.genericTop.has(eip)) mode &= 0xf00;
      bg.asked.add(eip);
      items.push({ eip, fpc: mode === null ? null : fpc, mode, fnIdx: this.reserveFn() }); // (fpc: as learned, for the reports below)
    }
    if (!items.length) return 0;
    if (bg.shards === 1) this.bgSend(items, 0, urgent);
    else for (let s = 0; s < bg.shards; s++) { const l = items.filter((it) => shardOf(it.eip, bg.shards) === s); if (l.length) this.bgSend(l, s, urgent); }
    return items.length;
  }
  /** A batch to translator `shard`. */
  bgSend(items, shard, urgent) {
    const bg = this.bg, id = bg.nextId++;
    bg.inflight.set(id, urgent ? shard | 0x100 : shard); bg.load[shard]++; if (urgent) { bg.urgent++; (bg.sentAt ??= new Map()).set(id, performance.now()); } bg.sent += items.length;
    (bg.epochOf ??= new Map()).set(id, this.abEpoch ?? 0); // (translated under the options of now: see switchOpts)
    bg.port.postMessage({ type: 'batch', id, items, urgent, over: this.abOpts }, shard); // (the in-session options too: one block numbering for the versions of a region, see EXIT_FPUMODE)
  }
  /** The cache's statistics of translator `shard`: bg.cache is their sum (one translator: its own). */
  bgCacheStats(st, shard = 0) {
    const bg = this.bg;
    if (bg.shards === 1) { bg.cache = st; return; }
    (bg.caches ??= [])[shard] = st;
    const sum = {};
    for (const c of bg.caches) for (const k in c ?? {}) { const v = c[k]; sum[k] = typeof v !== 'number' ? sum[k] || v : k === 'session' ? Math.max(sum[k] ?? 0, v) : (sum[k] ?? 0) + v; }
    bg.cache = sum;
  }
  /** Pack pending single-region modules off the game thread (bg-translate.js consolidateBatch), pre-compiled with compileHere. */
  bgConsolidate() {
    const bg = this.bg;
    if (!bg) { const tc = performance.now(); this.consolidate(); this.stats.tConsolidate += performance.now() - tc; return; }
    const live = this.pending.filter((r) => r.code && this.byEntry.get(r.entry) === r);
    this.pending = [];
    if (!live.length) return;
    const epoch = this.abEpoch ?? 0;
    // Keep r.code until bgInstallConsolidated succeeds so dead-worker or compile failures can fall back cleanly.
    const items = live.map((r) => ({ fnIdx: r.fnIdx, entry: r.entry, fpc: r.fpc, code: r.code, hints: r.code.hints, locals: r.code.locals, loops: r.loops ?? 0, blocks: r.blocks?.length ?? 1 }));
    const id = bg.nextId++;
    let shard = 0; for (let s = 1; s < bg.shards; s++) if (bg.load[s] < bg.load[shard]) shard = s; // (any translator can: the least busy one)
    bg.consolInflight.set(id, { live, epoch });
    bg.port.postMessage({ type: 'consolidate', id, epoch, items }, shard);
  }
  /** Install a consolidated module compiled off the game thread. */
  bgInstallConsolidated(m) {
    const rec = this.bg?.consolInflight?.get(m.id);
    this.bg?.consolInflight?.delete(m.id);
    if (m.epoch !== (this.abEpoch ?? 0)) return;
    const requeue = () => {
      if (!rec) return;
      for (const r of rec.live) if (r.code && this.byEntry.get(r.entry) === r) this.pending.push(r);
      if (this.pending.length >= this.consolidateEvery) { const tc = performance.now(); this.consolidate(); this.stats.tConsolidate += performance.now() - tc; }
    };
    if (!m.module) { requeue(); return; }
    const t0 = performance.now();
    let inst;
    try { inst = new WebAssembly.Instance(m.module, this.imports); }
    catch (e) { if (this.opts.log) this.opts.log(`jit: bg consolidation failed: ${e.message}`); requeue(); return; }
    for (let i = 0; i < m.entries.length; i++) {
      const [fnIdx, entry] = m.entries[i];
      if (this.byFn.get(fnIdx)?.entry === entry) this.table.set(fnIdx, inst.exports['r' + i]);
    }
    if (rec) for (const r of rec.live) if (this.byEntry.get(r.entry) === r) r.code = null;
    this.stats.consolidations = (this.stats.consolidations ?? 0) + 1;
    this.stats.bgInstallMs = (this.stats.bgInstallMs ?? 0) + performance.now() - t0;
  }
  /** A batch from the background worker: each region whose bytes are unchanged and not translated meanwhile is installed. */
  bgInstall(m) {
    const p = acct.enter(ACCT.install);
    try { this.bgInstallNow(m); } finally { acct.leave(p); }
  }
  bgInstallNow(m) {
    if (m.type === 'consolidated') { this.bgInstallConsolidated(m); return; }
    const bg = this.bg; if (!bg || !bg.inflight.has(m.id)) return;
    if (m.packed) m.items = unpackBatch(m.packed);
    for (const it of m.items) bg.asked.delete(it.eip);
    const flight = bg.inflight.get(m.id), shard = flight & 0xff; bg.inflight.delete(m.id); bg.load[shard]--; if (flight & 0x100) { bg.urgent--; (bg.lat ??= []).push(performance.now() - bg.sentAt.get(m.id)); }
    bg.bgMs += m.ms ?? 0; bg.compileMs += m.compileMs ?? 0; bg.translateMs += m.translateMs ?? 0; bg.cacheHits += m.cacheHits ?? 0; if (m.cache) this.bgCacheStats(m.cache, shard);
    const epoch = bg.epochOf?.get(m.id) ?? 0; bg.epochOf?.delete(m.id);
    const sendUncover = (l) => { if (l?.length) bg.port.postMessage({ type: 'uncover', regions: l }); };
    // (a batch not installed as a whole: none of its regions covers its blocks for the worker any more)
    const dropAll = () => { const l = m.items.filter((it) => it.k >= 0).map((it) => [it.eip, it.blocks.map((b) => b.eip)]); sendUncover(l); };
    // Entries the worker skipped as blocks of a region it translated before (see bg-translate.js), looked at once this
    // batch's regions are installed (a batch made only of them comes back without a module). Held by another region:
    // counted, and reported (the server need not list them). Not held — that region was not installed: its code
    // changed, or the entry was translated here first —: asked again, once (its own region). Held by its own region
    // (translated here at a miss meanwhile): a learned entry like any other.
    const covered = (uncover) => {
      let again = null;
      for (const it of m.items) {
        if (!it.covered) continue;
        const at = this.blockMap.get(it.eip);
        if (!at) {
          if (!(bg.again ??= new Set()).has(it.eip)) { bg.again.add(it.eip); (again ??= []).push([it.eip, it.fpc]); } else bg.covered++;
        } else {
          bg.covered++;
          if (at.region.entry !== it.eip) this.coveredLearned?.push([it.eip, it.fpc]);
        }
      }
      sendUncover(uncover);
      if (again) { bg.sent -= again.length; this.bgPrewarm(again, (flight & 0x100) !== 0); } // (after the 'uncover' above: the worker sees it first)
    };
    if (!m.module || epoch !== (this.abEpoch ?? 0)) { dropAll(); covered(null); return; }
    const t0 = performance.now();
    let inst;
    try { inst = new WebAssembly.Instance(m.module, this.imports); } catch (e) { dropAll(); covered(null); this.opts.warn?.(`jit: background batch failed: ${e.message}`); return; }
    const uncover = this.installItems(inst, m.items);
    covered(uncover);
    this.stats.bgInstallMs = (this.stats.bgInstallMs ?? 0) + performance.now() - t0;
  }
  /**
   * Install the regions of `items` ({ eip, fnIdx, fpc, k: the export rk of `inst`, blocks, snap: their code bytes, stats })
   * whose bytes are in memory now and whose entry is not translated already; returns the others' blocks for the background
   * translator ([entry, block addresses]), or null.
   */
  installItems(inst, items, bg = this.bg) {
    const u8 = this.mem.u8;
    let uncover = null;
    for (const it of items) {
      if (it.covered || it.k < 0) continue; // (skipped: see above; not translatable)
      // translated here meanwhile (at a miss), or its code changed since the background worker read it
      let same = !this.blockMap.has(it.eip);
      const w = it.blocks.w ?? new BlockList(it.blocks).w;
      for (let i = 0, o = 0; same && i < w.length; i += 3) for (let a = w[i], end = w[i + 1]; a < end; a++, o++) if (u8[a] !== it.snap[o]) { same = false; break; }
      if (!same) { if (bg) bg.rejected++; (uncover ??= []).push([it.eip, it.blocks.map((b) => b.eip)]); continue; }
      this.table.set(it.fnIdx, inst.exports['r' + it.k]);
      this.register(it.eip, it.blocks, it.fnIdx, null, it.fpc, it.stats);
      if (bg) bg.installed++;
    }
    return uncover;
  }

  // ------------------------------------------------------------------ hot pack (hot-pack.js)
  /**
   * Keep table indexes 0 .. n - 1 for a hot pack's regions (their bodies name them), before anything is translated; false
   * when an index was given out already.
   */
  reservePack(n) {
    if (this.regions.length || this.packBase >= 0) return false;
    this.packBase = this.nextFn;
    while (this.table.length < this.nextFn + n) this.table.grow(Math.max(4096, this.table.length));
    this.nextFn += n;
    return true;
  }
  /** The hot pack of this game kept, made and used (hot-pack.js, hot-store.js): called before anything runs. */
  enableHotPack() { if (this.reservePack(PACK_REGIONS)) this.hotCounts = new HotCounts(); }
  /**
   * A new pack asked of the background translator when the one in use, or the one made earlier in this session (`made`, this
   * function's answer then: { entries, share }), holds less of where the time went than `least` of what a pack held when it was
   * made (its `share`: some regions cannot be in one). `modules`: the process's. What it is made of: the regions seen, the
   * most time first, then the former pack's in use. Returns { entries, share } of the new one, or null.
   */
  makePack(modules, made = null, least = 0.85) {
    const p = this.pack, inModule = (a) => modules.some((m) => a >= m.base && a < m.base + m.size), list = this.hotCounts.list(this.byFn).filter((x) => inModule(x[0]));
    const used = []; // (of the pack in use, the regions that are: not those refused — other bytes — or dropped since)
    if (p) for (let k = 0; k < p.meta.regions.length; k++) { const r = this.byFn.get(this.packBase + k); if (r) used.push([r.entry, p.meta.regions[k].a]); }
    const inUse = new Set(used.map((x) => x[0]));
    let all = 0, have = 0, haveMade = 0;
    for (const [entry, , s] of list) { all += s; if (inUse.has(entry)) have += s; if (made?.entries.has(entry)) haveMade += s; }
    this.hotCounts.held = all > 0 ? Math.max(have, haveMade) / all : 0;
    if (!this.bg || !(all > 0) || (p && have >= least * (p.meta.share ?? 1) * all) || (made && haveMade >= least * made.share * all)) return null;
    const l = []; for (let i = 0, t = 0; i < list.length && t < PACK_SHARE * all; i++) { l.push(list[i]); t += list[i][2]; }
    const seen = new Set(l.map((x) => x[0]));
    for (const x of used) if (!seen.has(x[0])) l.push([x[0], x[1], 0]);
    this.bg.port.postMessage({ type: 'pack', list: l, modules: modules.map((m) => ({ name: m.name, base: m.base, size: m.size })), fnBase: this.packBase }, 0);
    return { entries: new Set(l.slice(0, PACK_REGIONS).map((x) => x[0])), share: 1 };
  }
  /** A time slice ended at `eip` (Vm.sliceEnd): the region there counted. */
  hotSample(eip) { const f = this.blockMap.fnAt(eip); if (f >= 0) this.hotCounts.sample(f); }
  /** A hot pack compiled (`module`, `meta`: hot-pack.js), its indexes reserved: its regions are installed as their modules load (packStep). */
  // (`native`: it came with its machine code — what the pre-warming of the learned regions is for is there already, on nearly all the time)
  attachPack(module, meta, native = false) { if ((meta.fnBase ?? 0) !== this.packBase || this.pack) return; if (native) this.bg?.port.postMessage({ type: 'warm', on: false }); this.pack = { inst: new WebAssembly.Instance(module, this.imports), meta, done: new Uint8Array(meta.regions.length), mods: -1, installed: 0, ms: 0 }; }
  /**
   * Install the pack's regions of the modules loaded (`moduleList`: the process's), the hottest first, for about
   * `budgetMs` (thousands of them: a part at each call, until none is left for the modules there).
   */
  packStep(moduleList, budgetMs = Infinity) {
    const p = this.pack; if (!p || p.mods === moduleList.length) return;
    const t0 = performance.now(), prev = acct.enter(ACCT.install), loaded = new Map(moduleList.map((m) => [m.name.toLowerCase(), m]));
    try {
      for (;;) {
        const items = packItems(this.mem, p.meta, loaded, p.done, budgetMs === Infinity ? Infinity : 16), n0 = this.stats.regions;
        this.installItems(p.inst, items, null);
        p.installed += this.stats.regions - n0;
        if (!items.length || budgetMs === Infinity) { p.mods = moduleList.length; break; }
        if (performance.now() - t0 >= budgetMs) break;
      }
    } finally { acct.leave(prev); }
    p.ms += performance.now() - t0;
  }

  /**
   * Pack the pending single-function modules into one module: V8 keeps ~50 KB of metadata per
   * instance, so thousands of one-region instances exhaust the JS heap. The packed functions
   * replace the table entries; the old instances become garbage.
   */
  /**
   * Translate the region at `eip` ahead of its first execution (a region earlier sessions reached, see the worker's
   * region prewarm), for x87 mode `fpc` (null: generic), unless it is already translated or has no memory. False when
   * nothing was done. A region translated from code that changes later is dropped like any other (SMC detection).
   */
  prewarm(eip, fpc) {
    eip >>>= 0;
    if (this.blockMap.has(eip) || !this.interp.executable(eip)) return false;
    if (this.opts.interpRanges?.some(([lo, hi]) => eip >= lo && eip < hi)) return false; // (debugging: left to the interpreter)
    const t0 = performance.now();
    try { this.translate(eip, null, this.learnedMode(fpc)); } catch { return false; } finally { this.stats.prewarmMs = (this.stats.prewarmMs ?? 0) + performance.now() - t0; }
    this.stats.prewarmed = (this.stats.prewarmed ?? 0) + 1;
    return true;
  }

  /**
   * Translate the regions at `list` ([eip, x87 mode (null: generic)]) now, in that order, into modules of `chunk` regions
   * each, every function called once in that order so that V8 compiles them in it (as bgCompile does; with lazy
   * compilation V8 places a module's code in the order its functions are first compiled): their machine code contiguous,
   * in that order (hotcode.js hotLayout). Entries already translated (blocks of an earlier one) are skipped.
   */
  translateGroups(list, chunk = 1024) {
    const t0 = performance.now(), u = { regions: 0, modules: 0, bytes: 0, blocks: 0, guestBytes: 0, failed: 0, skipped: 0 };
    for (let i = 0; i < list.length; i += chunk) {
      const regs = [], codes = [];
      for (const [eip0, fpc] of list.slice(i, i + chunk)) {
        const eip = eip0 >>> 0;
        if (this.blockMap.has(eip) || !this.interp.executable(eip) || this.libKernel(eip)) { u.skipped++; continue; }
        let mode = this.opts.fpuSpecialize === false || this.genericFpu.has(eip) ? null : fpc;
        if (mode !== null && mode !== undefined && this.genericTop.has(eip)) mode &= 0xf00;
        const fnIdx = this.reserveFn();
        let r;
        const o = this.translateOpts(fnIdx, mode ?? null);
        this.hotBounds(eip, o);
        // (a failed translation gives its table index back: nothing else was reserved since)
        try { r = translateRegion(this.mem, eip, o); } catch { u.failed++; if (this.nextFn === fnIdx + 1) this.nextFn = fnIdx; continue; }
        regs.push(this.register(eip, r.blocks, fnIdx, null, r.fpcAssume, r.stats));
        u.blocks += r.blocks.length; for (const b of r.blocks) u.guestBytes += b.end - b.eip;
        codes.push(r.code);
      }
      if (!codes.length) continue;
      const bytes = buildRegionModule(codes, regs.map((r) => 'r_' + r.entry.toString(16)), this.shared);
      let inst;
      try { inst = new WebAssembly.Instance(new WebAssembly.Module(bytes), this.imports); }
      catch (e) { for (const r of regs) this.dropOne(r); u.failed += regs.length; this.opts.warn?.(`jit: region group failed: ${e.message}`); continue; }
      regs.forEach((r, k) => this.table.set(r.fnIdx, inst.exports['r' + k]));
      // (block -1 on a state block no thread uses: FPU mode matched so prologue jumps directly to def -> return 0, zero traps)
      for (let k = 0; k < regs.length; k++) {
        const fpc = regs[k].fpc;
        this.mem.u32[(JIT_WARM_STATE + ST.FPU_CW) >>> 2] = fpc === null || fpc === undefined ? 0x007f : (fpc & 0xf00) | 0x7f;
        this.mem.u8[JIT_WARM_STATE + ST.FPU_TOP] = fpc !== null && fpc !== undefined && (fpc & X87_MODE_TOP) ? (fpc & 7) : 0;
        try { inst.exports['r' + k](-1, JIT_WARM_STATE, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0); } catch { /* (compiled) */ }
      }
      u.regions += regs.length; u.modules++; u.bytes += bytes.length;
    }
    u.ms = +(performance.now() - t0).toFixed(1);
    return u;
  }

  consolidate() {
    const live = this.pending.filter((r) => r.code && this.byEntry.get(r.entry) === r);
    this.pending = [];
    if (!live.length) return;
    const t0 = performance.now();
    let inst;
    try { inst = new WebAssembly.Instance(new WebAssembly.Module(buildRegionModule(live.map((r) => r.code), live.map((r) => 'r_' + r.entry.toString(16)), this.shared)), this.imports); }
    catch (e) { if (this.opts.log) this.opts.log(`jit: consolidation failed: ${e.message}`); return; }
    live.forEach((r, i) => { if (this.byEntry.get(r.entry) === r) this.table.set(r.fnIdx, inst.exports['r' + i]); r.code = null; });
    this.stats.consolidations = (this.stats.consolidations ?? 0) + 1;
    this.stats.translateMs += performance.now() - t0;
  }

  /**
   * Debugging aid: report which translated code writes into [addr, addr + len) — the pages are flagged in the
   * SMC map, so a store there leaves its region (EXIT.SMC) and watchHit() records the writer (distinct resume
   * EIPs, at most `max` hits per page). Pages that hold translated code are not watched.
   */
  watchWrites(addr, len, label, max = 64) {
    this.watches ??= new Map();
    for (let p = addr >>> 12; p <= (addr + len - 1) >>> 12; p++) {
      if (this.mem.u8[SMC_MAP_BASE + p] & (SMC_CODE | SMC_WATCH)) continue;
      this.mem.u8[SMC_MAP_BASE + p] |= SMC_WATCH;
      if (p > 0) this.mem.u8[SMC_MAP_BASE + p - 1] |= SMC_NEXT; // (as below translated code: grouped SMC checks, smcCheck)
      this.watches.set(p, { label, hits: 0, max, sites: new Map(), lo: addr >>> 0, hi: (addr + len) >>> 0 });
    }
  }
  unwatch(label) {
    if (!this.watches) return [];
    const report = [];
    for (const [p, w] of this.watches) if (w.label === label) { this.unwatchPage(p); report.push(...w.sites); }
    return report;
  }
  /** Remove page `p`'s write watch (and the SMC_NEXT bit of the page before it unless `p` holds translated code). */
  unwatchPage(p) {
    const u8 = this.mem.u8;
    u8[SMC_MAP_BASE + p] &= ~SMC_WATCH; this.watches.delete(p);
    if (p > 0 && !(u8[SMC_MAP_BASE + p] & SMC_CODE)) u8[SMC_MAP_BASE + p - 1] &= ~SMC_NEXT;
  }
  /**
   * SMC exit on a watched page: record the writer; returns true when handled (nothing to invalidate). A page that
   * gained translated code after its watch was set is not handled here: its code must be invalidated.
   */
  watchHit(addr, eip, len = 16, thread = null) {
    if (!this.watches) return false;
    for (let q = addr >>> 12; q <= (addr + len - 1) >>> 12; q++) if (this.pageRegions.has(q)) return false;
    let p = addr >>> 12, w = null;
    for (const last = (addr + len - 1) >>> 12; p <= last && !(w = this.watches.get(p)); p++);
    if (!w) return false;
    if (addr + len <= w.lo || addr >= w.hi) return true; // (another address of the watched page)
    // the writer's resume EIP, with the first words of its stack (a memcpy's return address; ORTHROS_WATCH_STACK=<n>
    // words instead of 5: the caller of a small setter sits a few frames up)
    let key = eip;
    if (thread) { const sp = thread.cpu.esp, n = globalThis.ORTHROS_WATCH_STACK || 5; key = `t${thread.id}:` + [eip, ...Array.from({ length: n }, (_, i) => this.mem.read32(sp + 4 * i))].map((x) => (x >>> 0).toString(16)).join('/'); }
    w.sites.set(key, (w.sites.get(key) ?? 0) + 1);
    if (++w.hits >= w.max) { this.unwatchPage(p); this.watchDone?.(w); }
    return true;
  }

  /**
   * Invalidate translations overlapping [addr, addr+len): the regions with a block overlapping the range itself — the
   * bytes a translation was made from are its blocks' bytes (the translator reads nothing else that it does not check
   * at run time: inlineApiOf, jumpTableOf). A store into data sharing a page with translated code (a packer's or a
   * protection's writable code section, a variable next to its function) leaves its region as any store into that page
   * (translate.js smcCheck: one map byte per page, the translated code unchanged) but drops nothing: the page keeps its
   * code and its flag. smcExact() false: every region on the range's pages, as before 2026-11-12 (page-granular).
   */
  invalidate(addr, len) {
    addr >>>= 0;
    const lo = addr, hi = addr + Math.max(1, len), p0 = lo >>> 12, p1 = (hi - 1) >>> 12, exact = this.smcExact();
    const victims = new Set();
    let code = false;
    for (let p = p0; p <= p1; p++) {
      const s = this.pageRegions.get(p); if (!s) continue;
      code = true;
      for (const r of s) if (!exact || r.t2 || r.kernel || r.blocks.overlaps(lo, hi)) victims.add(r); // (tier 2's marker, library kernels: by page)
    }
    if (victims.size) this.stats.invalidations++;
    else if (code) this.stats.smcKept++;
    for (const r of victims) if (r.t2) { victims.delete(r); r.t2.drop(); } // (tier 2: dropped whole)
    for (const r of victims) this.dropRegion(r);
    this.stats.dropped += victims.size;
  }
  /**
   * Is invalidation exact (only the regions whose bytes a write overlaps) rather than page-granular? Default on;
   * ?jitopts={"smcExact":false} / ORTHROS_JIT_AB, or the debug global ORTHROS_SMC_PAGE=1: page-granular (measurement).
   */
  smcExact() { return !!(this.abOpts?.smcExact ?? this.opts.smcExact ?? !globalThis.ORTHROS_SMC_PAGE); }
  /** Drop a region with every FPU-mode version of it (the guard of one version may tail-call the next). */
  dropRegion(r) {
    const family = (r.first ?? r).versions;
    if (!family) { this.dropOne(r); return; }
    for (const v of family) this.dropOne(v);
    (r.first ?? r).versions = null;
  }
  dropOne(r) {
    if (r.kernel) { // (a library kernel: its hash entry and SMC pages; its function stays in the table for the next one)
      if (this.libLive?.get(r.entry) === r) { this.libLive.delete(r.entry); this.hashRemove(r.entry); }
      const live = LIB_LIVE + 4 * r.index; if ((this.mem.read32(live) >>> 0) === r.entry) this.mem.write32(live, 0); // (the regions running it inline: the ordinary call)
      this.dropPages(r);
      return;
    }
    if (r.fnIdx < JIT_ALT_SLOTS) this.mem.write32(JIT_ALT_BASE + 4 * r.fnIdx, 0);
    this.mem.u32[NEST_EPOCH >>> 2]++; // (a region call nested as a WASM call does not go on in a caller's code after a drop: translate.js nestCall)
    for (let o = 0, w = r.blocks.w; o < w.length; o += 3) { if (!this.t2?.owns(w[o])) this.hashRemove(w[o]); this.blockMap.release(w[o], r.fnIdx); }
    this.byEntry.delete(r.entry);
    // (out of the list in O(1): the last region takes its place — the list's order means nothing)
    const i = r.at, rs = this.regions;
    if (i >= 0 && rs[i] === r) { const last = rs.pop(); if (last !== r) { rs[i] = last; last.at = i; } r.at = -1; }
    this.stats.live = rs.length;
    r.visits = null; // (its flags are no longer harvested: harvestVisitsStep drops it from visitRegions)
    this.dropPages(r);
    this.table.set(r.fnIdx, null);
    this.byFn.delete(r.fnIdx);
  }
  /** a dropped region's (or kernel's) code pages: no longer flagged for SMC detection once nothing else is there */
  dropPages(r) {
    for (const p of r.pages) {
      const s = this.pageRegions.get(p);
      if (s) { const i = s.indexOf(r); if (i >= 0) { const last = s.pop(); if (i < s.length) s[i] = last; } if (!s.length) { this.pageRegions.delete(p); this.mem.u8[SMC_MAP_BASE + p] &= ~SMC_CODE; if (p > 0 && !(this.mem.u8[SMC_MAP_BASE + p] & SMC_WATCH)) this.mem.u8[SMC_MAP_BASE + p - 1] &= ~SMC_NEXT; } }
    }
  }

  // ------------------------------------------------------------------ fallback
  fallback(eip) {
    // (frame accounting: a sample of the fallbacks is timed, the others counted)
    if (!acct.interpTimed()) return this.fallbackNow(eip);
    const p = acct.enter(ACCT.interp), a0 = acct.acc[ACCT.interp];
    try { return this.fallbackNow(eip); } finally { acct.interpEnd(p, a0); }
  }
  fallbackNow(eip) {
    const cpu = this.cpu;
    this.interp.cpu = cpu;
    this.materialize();
    cpu.eip = eip;
    cpu.exit = EXIT.NONE;
    const r = this.interp.step();
    this.stats.fallbackSteps = (this.stats.fallbackSteps ?? 0) + 1;
    if (this.fallbackHist) { const op = this.interp.lastOp; this.fallbackHist.set(op, (this.fallbackHist.get(op) ?? 0) + 1); }
    if (r !== EXIT.NONE) { this.lastFault = this.interp.lastFault; return r; }
    return 0;
  }

  // ------------------------------------------------------------------ cold tier
  /**
   * A miss at `eip` with a background translator (coldTier): instead of translating here — a frame of new code
   * (a menu opened, a unit selected) translated hundreds of regions on the game thread — the region is asked of the
   * background worker and its code interpreted until it is installed: from block to block while the next one is not
   * translated, up to COLD_LIMIT instructions per entry (the time of one translation); an entry that reaches the limit
   * (a loop, code called often) is translated here as before. The interpreter is exact; what it would not do exactly
   * here is left to translation: an instruction writing a page that holds translated code (no SMC exit from the
   * interpreter — the pages it writes, operands and stack, are checked before each one; reads are free), string and state-saving
   * instructions (memory beyond their operands), bit strings. A decode the interpreter cached is checked against the
   * bytes it was decoded from (code rewritten where nothing is translated). Returns COLD_CONTINUE (dispatch on),
   * COLD_TRANSLATE (translate cpu.eip here) or an exit code.
   */
  runCold(eip) {
    const p = acct.enter(ACCT.interp);
    try { return this.runColdNow(eip); } finally { acct.leave(p); }
  }
  runColdNow(eip) {
    const cpu = this.cpu, m = this.mem, interp = this.interp, b4 = cpu.b4, cold = this.cold, coldFrom = this.coldFrom;
    interp.cpu = cpu; // (before coldSafe: its operand addresses are this thread's — not the last one the interpreter ran)
    const budget = m.i32[b4 + ST.ICOUNT / 4], stopAt = m.u32[b4 + ST.STOP_AT / 4];
    let entry = this.coldEntry(eip, stopAt);
    if (entry < 0) { const from = this.coldOwner(eip); cold.delete(from); if (this.coldSafe(eip) !== null) this.stats.coldHot = (this.stats.coldHot ?? 0) + 1; return COLD_TRANSLATE; }
    if (coldFrom.size >= 0x10000) coldFrom.clear();
    let n = cold.get(entry), lim = this.coldLim, asked = this.coldAsked;
    let k = 0, k0 = 0, s = EXIT.NONE, d = null; // (instructions run; when this entry's began; d: the decode of the instruction just run)
    for (;;) {
      const a = cpu.eip >>> 0;
      // (straight on from the instruction before: its decode's link, no lookup)
      if (d !== null && a === d.insn.next) { let x = d.next; if (x === null || !this.coldSame(x, a)) x = d.next = this.coldDecode(a); d = x; } else d = this.coldDecode(a);
      if (d === null || !this.coldMay(d)) break;
      const insn = d.insn;
      cpu.exit = EXIT.NONE;
      if (d.str && insn.rep) { this.coldRep(insn); s = EXIT.NONE; } else s = interp.stepDecoded(insn);
      k++;
      if (s !== EXIT.NONE) break;
      const e = cpu.eip >>> 0, op = insn.op;
      // (where a call comes back to is in the caller's region)
      if (op === OP.CALL && e !== insn.next) coldFrom.set(insn.next, entry);
      if (k >= budget) break;
      if (e === insn.next) continue; // (a fall-through into a translated block goes on interpreting, as exact)
      // (after a transfer: translated code, a thunk or the stop address end the interpretation)
      if (e === stopAt || (e >= THUNK_BASE && e < THUNK_END) || this.blockMap.has(e) || this.libLive?.has(e)) break;
      if (op === OP.CALL || op === OP.RET) {
        // (the callee is an entry, asked for now — not once the caller's translation runs and meets it —; the return goes
        // on with the caller's)
        cold.set(entry, n + k - k0); k0 = k;
        const to = this.coldEntry(e, stopAt);
        if (to < 0) { entry = -1; break; } // (translated here, at the dispatcher's next miss)
        entry = to; n = cold.get(entry); lim = this.coldLim; asked = this.coldAsked;
      } else if (n + k - k0 >= lim) break;
    }
    m.i32[b4 + ST.ICOUNT / 4] = budget - k;
    this.stats.coldSteps = (this.stats.coldSteps ?? 0) + k;
    let over = false;
    if (entry >= 0) {
      cold.set(entry, n + k - k0); over = n + k - k0 >= lim;
      if (s === EXIT.NONE && (k >= budget || over)) { const e = cpu.eip >>> 0; if ((d === null || (d.insn.op !== OP.RET && d.insn.op !== OP.CALL)) && e !== entry && !cold.has(e)) coldFrom.set(e, entry); }
    }
    if (s !== EXIT.NONE) { this.lastFault = interp.lastFault; return s; }
    if (k === 0) return COLD_TRANSLATE; // (the first instruction is not for the cold tier)
    if (k >= budget || (asked && over)) { cpu.exit = EXIT.TIMESLICE; return EXIT.TIMESLICE; }
    return COLD_CONTINUE;
  }
  /** the entry address `eip` is run for: the one its interpretation comes from while that one is not translated (a return, a stop at a limit), else itself */
  coldOwner(eip) {
    if (this.cold.has(eip)) return eip;
    const from = this.coldFrom.get(eip);
    return from !== undefined && !this.blockMap.has(from) && this.cold.has(from) ? from : eip; // (translated since, and this is not in its region, or not asked for any more: an entry of its own)
  }
  /**
   * The cold tier about to interpret from `eip` (`stopAt`: the run's stop address): the entry it counts for, asked of the
   * background worker when new; coldLim: instructions counted when to stop, coldAsked: its translation is on its way.
   * -1: to be translated here — it ran its share, or its first instruction is not for the cold tier.
   */
  coldEntry(eip, stopAt) {
    const cold = this.cold, entry = this.coldOwner(eip);
    let n = cold.get(entry);
    if (n === undefined) {
      if (this.coldSafe(eip) === null) return -1; // (nothing to ask of the background worker: translated here)
      if (cold.size >= 0x40000) cold.clear();
      n = 0; cold.set(eip, 0);
      const fpc = x87ModeOf(this.mem, this.cpu.base, this.x87Top());
      this.coldQueue.push([eip, fpc]);
      this.noteMiss(eip, fpc, performance.now());
      this.stats.coldEntries = (this.stats.coldEntries ?? 0) + 1;
    }
    // (on its way; not in a call from the emulator, which runs to its end without the event loop: no answer comes in)
    const asked = this.coldAsked = stopAt === 0xffffffff && (this.bg.asked.has(entry) || (this.coldQueue.length > 0 && this.coldQueue.some((q) => q[0] === entry)));
    if (n >= (asked ? this.coldLimitAsked : this.coldLimit)) return -1;
    this.coldLim = n < this.coldLimit ? this.coldLimit : n + this.coldLimit; // (this time)
    return entry;
  }
  /** The instruction at `a` when the cold tier may interpret it now (see runCold), else null. */
  coldSafe(a) { const d = this.coldDecode(a); return d !== null && this.coldMay(d) ? d.insn : null; }
  /** is `d` (coldDecode's, for address `a`) still what the code there says? */
  coldSame(d, a) { if (d.gen !== this.coldGen) return false; const u8 = this.mem.u8, r = this.coldRaw, at = d.raw, n = d.insn.next - a; for (let i = 0; i < n; i++) if (u8[a + i] !== r[at + i]) return false; return true; }
  /**
   * The cold tier's own decode at `a` (not the interpreter's cache), checked against the bytes it was made from or redone:
   * { insn, raw: those bytes' place in coldRaw (16 each), never: not for the cold tier, mem: the memory operands it accesses (null: none), wr: bit i set when it writes mem[i], push, next: the decode of
   * the instruction after it, once met }; null when undecodable (the translation path reports it).
   */
  coldDecode(a) {
    const decodes = this.coldDecodes;
    let d = decodes.get(a);
    if (d !== undefined && this.coldSame(d, a)) return d;
    let insn;
    try { insn = decode(this.mem, a); } catch { return null; }
    if (insn.next <= a || insn.next - a > 15) return null;
    this.coldRaw ??= new Uint8Array(COLD_DECODES * 16);
    if (d === undefined && decodes.size >= COLD_DECODES) { decodes.clear(); this.coldGen++; } // (bounded: decoded again; the decodes before, still linked to each other, no longer stand: their places in coldRaw are others')
    const op = insn.op, mem = insn.ops.filter((o) => o.t === OT.MEM), raw = d === undefined ? decodes.size * 16 : d.raw;
    this.coldRaw.set(this.mem.u8.subarray(a, insn.next), raw);
    const str = COLD_STRINGS.has(op) && insn.adsize !== 2 && !insn.ops.some((o) => o.seg === SEG.FS || o.seg === SEG.GS);
    const never = (!str && !!COLD_NEVER[op]) || (mem.length > 0 && COLD_BITSTRING.has(op) && insn.ops[1]?.t !== OT.IMM);
    // (code rewritten: the same decode redone in place — the one before may be linked to it)
    if (d === undefined) decodes.set(a, d = { insn, raw, never, mem: null, wr: 0, push: false, next: null, str: false, gen: this.coldGen });
    d.str = str;
    let wr = 0;
    mem.forEach((o, i) => { if (o !== insn.ops[0] ? op === OP.XCHG || op === OP.XADD : !COLD_READS[op]) wr |= 1 << i; });
    d.insn = insn; d.never = never; d.mem = mem.length && !COLD_NO_ACCESS.has(op) ? mem : null; d.wr = wr; d.push = !!COLD_PUSHES[op]; d.next = null;
    return d;
  }
  /** may the instruction of decode `d` be interpreted now: no store into a page of translated code, nothing accessed outside the map (a fault, reported by translated code) */
  coldMay(d) {
    if (d.never) return false;
    if (d.str) return this.coldString(d.insn);
    const u8 = this.mem.u8, map = SMC_MAP_BASE, bits = SMC_CODE | SMC_WATCH;
    if (d.mem !== null) for (let i = 0; i < d.mem.length; i++) {
      const o = d.mem[i], ea = this.interp.ea(o), end = (ea + Math.max(o.size, 16) - 1) >>> 0;
      if (end >= SMC_MAP_LIMIT || end < ea || ((d.wr >>> i) & 1 && ((u8[map + (ea >>> 12)] | u8[map + (end >>> 12)]) & bits))) return false;
    }
    if (d.push) { const sp = this.cpu.esp >>> 0; if (sp < 32 || sp > SMC_MAP_LIMIT || ((u8[map + ((sp - 32) >>> 12)] | u8[map + ((sp - 1) >>> 12)]) & bits)) return false; }
    return true;
  }
  /**
   * May the MOVS / STOS `insn`, with or without REP, be run now: every page it reads or writes is ordinary memory (no
   * translated code, no watch, inside [NULL_PAGE_END, the user space's end)) and, repeated, it goes forward (DF clear)
   * over ranges that do not overlap the way that makes a copy replicate what it has written. Else: translated.
   */
  coldString(insn) {
    const cpu = this.cpu, size = insn.ops[0].size, movs = insn.op === OP.MOVS;
    let bytes = size;
    if (insn.rep) {
      const count = cpu.ecx >>> 0;
      if (count === 0) return true; // (nothing accessed)
      if (cpu.eflags & F.DF) return false;
      bytes = count * size;
      if (bytes > COLD_REP_MAX) return false;
    }
    const dst = cpu.edi >>> 0;
    if (!this.coldPlain(dst, bytes)) return false;
    if (!movs) return true;
    const src = cpu.esi >>> 0, ahead = (dst - src) >>> 0;
    return this.coldPlain(src, bytes) && !(insn.rep && ahead !== 0 && ahead < bytes);
  }
  /** is [a, a + bytes) ordinary memory (see coldString)? */
  coldPlain(a, bytes) {
    const end = a + bytes;
    if (a < NULL_PAGE_END || end > JIT_HASH_BASE) return false;
    const u8 = this.mem.u8;
    for (let p = a >>> 12, last = (end - 1) >>> 12; p <= last; p++) if (u8[SMC_MAP_BASE + p] & (SMC_CODE | SMC_WATCH)) return false;
    return true;
  }
  /** REP MOVS / STOS over ranges coldString accepted, at once: the element loop's memory and registers, one instruction */
  coldRep(insn) {
    const cpu = this.cpu, u8 = this.mem.u8, size = insn.ops[0].size, count = cpu.ecx >>> 0, bytes = count * size;
    if (count !== 0) {
      const dst = cpu.edi >>> 0;
      if (insn.op === OP.MOVS) {
        const src = cpu.esi >>> 0;
        u8.copyWithin(dst, src, src + bytes);
        cpu.esi = (src + bytes) >>> 0;
      } else {
        const v = cpu.eax >>> 0, low = v & 0xff;
        if (size === 1 || (size === 2 ? (v & 0xffff) === low * 0x101 : v === low * 0x1010101 >>> 0)) u8.fill(low, dst, dst + bytes);
        else {
          for (let i = 0; i < size; i++) u8[dst + i] = v >>> (8 * i);
          for (let done = size; done < bytes; done *= 2) u8.copyWithin(dst + done, dst, dst + Math.min(done, bytes - done));
        }
      }
      cpu.edi = (dst + bytes) >>> 0;
      cpu.ecx = 0;
    }
    cpu.eip = insn.next;
    this.stats.coldReps = (this.stats.coldReps ?? 0) + 1;
  }
  /** Between two slices: the cold tier's entries sent; true while answers to them are due (the event loop is to run soon). */
  coldDue() { if (this.bg === null) return false; if (this.coldQueue.length > 0) this.flushCold(); return this.bg.urgent > 0; }
  /** The cold tier's entries since the last call to the background worker (the worker calls this between slices). */
  flushCold() {
    const q = this.coldQueue;
    if (!q.length || !this.bg) return 0;
    this.coldQueue = [];
    let sent = 0;
    for (let i = 0; i < q.length; i += 48) sent += this.bgPrewarm(q.slice(i, i + 48), true);
    this.stats.coldRequests = (this.stats.coldRequests ?? 0) + sent;
    return sent;
  }

  /** Fold pending lazy flags into EFLAGS. */
  /** Fold the pending lazy flag operation of the current thread into EFLAGS (normally lazy: CpuState's getter does it on demand). */
  materialize() { foldLazyFlags(this.cpu); }

  // ------------------------------------------------------------------ execution
  /**
   * Same contract as Interp.run(): runs until an exit. maxInsns bounds the budget.
   * @param {{ stopAt?: number, maxInsns?: number }} opts
   */
  /** instructions left from the last run()'s budget (negative after a time slice) */
  remaining() { return this.mem.i32[this.cpu.b4 + ST.ICOUNT / 4]; }

  /** Fold the thread's chained-transition counter into the stats. */
  /** @param {number} b4 the state block's address / 4 (CpuState.b4) */
  harvest(b4) {
    const n = this.mem.u32[b4 + ST.TRANSITIONS / 4];
    if (n) { this.stats.chained += n; this.mem.u32[b4 + ST.TRANSITIONS / 4] = 0; }
    if (this.opts.profile) {
      const p = (this.stats.prof ??= Object.fromEntries(JIT_PROF.map((k) => [k, 0])));
      JIT_PROF.forEach((k, i) => { const a = b4 + profOffset(i) / 4; p[k] += this.mem.u32[a]; this.mem.u32[a] = 0; });
    }
  }
  /** flags helper calls per x86 mnemonic since the last call (profiling translations), sorted */
  flagsByOp() {
    const out = [];
    for (let op = 0; op < OP_NAMES.length; op++) { const a = (PROF_OPS_BASE >>> 2) + op; const n = this.mem.u32[a]; if (n) { out.push([OP_NAMES[op], n]); this.mem.u32[a] = 0; } }
    return out.sort((x, y) => y[1] - x[1]);
  }

  run(opts = {}) {
    const t2 = this.t2 !== null && this.t2.state === 'profile' ? this.t2 : this.hot !== null && this.hot.state === 'profile' ? this.hot : null;
    if (t2 === null) return this.runNow(opts);
    // (tier 2's or the hot-code experiment's profile window: the guest instructions run counted, its end acted on between
    // slices once it is over)
    const budget = Math.min(opts.maxInsns ?? 1e9, 0x7fffffff);
    const r = this.runNow(opts);
    t2.tick(budget - this.remaining());
    return r;
  }
  runNow(opts = {}) {
    const cpu = this.cpu;
    const stopAt = opts.stopAt ?? -1;
    const m = this.mem, b4 = cpu.b4; // (the state block by its word index, a small integer: see CpuState.b4)
    m.i32[b4 + ST.ICOUNT / 4] = Math.min(opts.maxInsns ?? 1e9, 0x7fffffff);
    m.u32[b4 + ST.LZ_OP / 4] = 0;
    m.i32[b4 + ST.STOP_AT / 4] = stopAt; // -1 (0xffffffff) when unused: never a jump target
    m.u32[b4 + ST.NEST_DEPTH / 4] = 0; // (no region call nested: translate.js nestCall)
    cpu.exit = EXIT.NONE;
    for (;;) {
      let r;
      const dbg = this.dbgLong, tw = dbg ? performance.now() : 0, ew = dbg ? cpu.eip : 0;
      try {
        r = this.runtime.run(0, b4); // (the dispatcher reads EIP from the state block)
        if (dbg) { const d = performance.now() - tw; dbg.wasm += d; dbg.calls++; if (d > dbg.maxWasm) { dbg.maxWasm = d; dbg.maxWasmEip = ew; dbg.maxWasmExit = r; dbg.maxWasmEnd = cpu.eip; } }
      } catch (e) {
        // WASM trap: treat as a memory fault at an unknown instruction inside the current region
        // (the state block holds the registers as of the last dispatcher entry / non-chained exit)
        this.harvest(b4);
        this.materialize();
        this.lastFault = e;
        cpu.exit = EXIT.FAULT; cpu.exitArg = 14;
        return EXIT.FAULT;
      }
      this.harvest(b4);
      // Flags are folded eagerly at every exit to JS: leaving them pending in memory while JS runs made the
      // game's startup spin in an SEH continuation loop (root cause not isolated; the on-demand fold in
      // CpuState.eflags stays as a safety net).
      this.materialize();
      if (r === EXIT_TRANSLATE) {
        const eip = cpu.eip;
        if (eip >= THUNK_BASE && eip < THUNK_END) { cpu.exit = EXIT.THUNK; cpu.exitArg = ((eip - THUNK_BASE) / THUNK_SIZE) | 0; return EXIT.THUNK; }
        // debugging (--interp-range): code in these ranges runs in the reference interpreter, charged to the budget
        const ranges = this.opts.interpRanges;
        if (ranges && ranges.some(([lo, hi]) => eip >= lo && eip < hi)) {
          this.interp.cpu = cpu;
          let n = 0, s = EXIT.NONE;
          const budget = m.read32(cpu.base + ST.ICOUNT) | 0;
          do { if (this.onInterpRange) this.onInterpRange(cpu.eip >>> 0, cpu); cpu.exit = EXIT.NONE; s = this.interp.step(); n++; } while (s === EXIT.NONE && n < Math.max(1, budget) && ranges.some(([lo, hi]) => cpu.eip >= lo && cpu.eip < hi));
          m.write32(cpu.base + ST.ICOUNT, budget - n);
          this.stats.interpRangeSteps = (this.stats.interpRangeSteps ?? 0) + n;
          if (s !== EXIT.NONE) { this.lastFault = this.interp.lastFault; return s; }
          if ((budget - n) <= 0) { cpu.exit = EXIT.TIMESLICE; return EXIT.TIMESLICE; }
          continue;
        }
        if (!this.interp.executable(eip)) { // (no memory there: an access violation at the target, see Interp.executable)
          this.lastFault = { message: `execution at 0x${(eip >>> 0).toString(16)}: no memory there`, vector: 14, faultAddr: eip >>> 0 };
          cpu.exit = EXIT.FAULT; cpu.exitArg = 14;
          return EXIT.FAULT;
        }
        if (this.libKernel(eip)) continue; // (a library function: its kernel, see libkernels.js)
        if (this.coldTier && this.bg) {
          const c = this.runCold(eip);
          if (c === COLD_CONTINUE) continue;
          if (c !== COLD_TRANSLATE) return c;
        }
        this.stats.misses++;
        const tt = this.dbgLong ? performance.now() : 0;
        try {
          this.translate(eip);
          if (this.dbgLong) { this.dbgLong.tr += performance.now() - tt; this.dbgLong.trN++; }
        } catch (e) {
          // translation failure (e.g. undecodable): run one instruction in the interpreter
          this.interp.cpu = cpu;
          cpu.exit = EXIT.NONE; // (the state block still holds the dispatcher's exit code)
          const s = this.interp.step();
          if (s !== EXIT.NONE) { this.lastFault = this.interp.lastFault; return s; }
        }
        continue;
      }
      if (r === EXIT_STEP) { // an instruction the translation leaves to the interpreter in rare cases
        this.interp.cpu = cpu;
        cpu.exit = EXIT.NONE;
        if (this.libLive !== null) { const k = this.libLive.get(cpu.eip >>> 0); if (k) this.libFallback(k); } // (a library kernel's input off its path)
        if (this.stepHist) { const k = cpu.eip >>> 0; this.stepHist.set(k, (this.stepHist.get(k) ?? 0) + 1); this.stepSample?.(cpu); } // (diagnostics: which instructions)
        let s;
        if (acct.interpTimed()) { const p = acct.enter(ACCT.interp), a0 = acct.acc[ACCT.interp]; try { s = this.interp.step(); } finally { acct.interpEnd(p, a0); } }
        else s = this.interp.step();
        this.stats.steps = (this.stats.steps ?? 0) + 1;
        if (s !== EXIT.NONE) { this.lastFault = this.interp.lastFault; return s; }
        continue;
      }
      if (r === EXIT_T2MODE) { // (a tier-2 x87 function under another x87 mode: tier 1 takes its entries; see tier2.js)
        this.t2?.unhash(cpu.eip >>> 0);
        continue;
      }
      if (r === EXIT_FPUMODE) {
        // a region specialized for one x87 mode entered under another (code shared by threads in different modes:
        // the C runtime, a sound decoder): add a version specialized for this mode behind the last one (up to
        // MAX_FPU_VERSIONS), else replace the region by one testing the mode at run time
        this.stats.fpuModeMisses = (this.stats.fpuModeMisses ?? 0) + 1;
        const h = this.hashLookup(cpu.eip), first = h && this.byFn.get(h.fnIdx);
        // (the mode the guard met, with the region's stack top: EXIT_ARG, see translate.js x87ModeOf)
        let mode = this.mem.read32(cpu.base + ST.EXIT_ARG);
        if (!this.x87Top()) mode &= 0xf00;
        if (first && !first.first && first.fpc !== null && (mode & X87_MODE_TOP) && (first.versions ?? [first]).some((v) => v.fpc !== null && (v.fpc & X87_MODE_TOP) && (v.fpc & 0xf00) === (mode & 0xf00))) {
          // entered with another stack top under a control word it has a version for: translated again testing the
          // top at run time (entries with varying tops would otherwise run a failing guard before the right version)
          for (const b of first.blocks) this.genericTop.add(b.eip);
          this.dropRegion(first);
          this.stats.genericTop++;
          continue;
        }
        if (first && !first.first && first.fpc !== null && this.chaining && this.opts.fpuVersions !== false) {
          const versions = (first.versions ??= [first]);
          if (this.genericTop.has(first.entry)) mode &= 0xf00;
          if (versions.length < MAX_FPU_VERSIONS && !versions.some((v) => v.fpc === mode) && this.nextFn < JIT_ALT_SLOTS && versions.every((v) => v.fnIdx < JIT_ALT_SLOTS)) {
            const v = this.translate(first.entry, { first, fpc: mode });
            // (the same blocks under the same numbers: the guard of one version passes the block index it was entered
            // with to the next)
            if (v.blocks.sameAs(first.blocks)) {
              this.mem.write32(JIT_ALT_BASE + 4 * versions[versions.length - 1].fnIdx, v.fnIdx + 1);
              versions.push(v);
              this.stats.fpuVersions = (this.stats.fpuVersions ?? 0) + 1;
              continue;
            }
            versions.push(v); // (different blocks: dropped with the family below)
          }
        }
        this.opts.warn?.(`x87 region ${cpu.eip.toString(16)} now tests the FPU mode at run time: entered under mode 0x${mode.toString(16)}, ${first ? `versions for ${(first.versions ?? [first]).map((v) => v.fpc === null ? 'generic' : '0x' + v.fpc.toString(16)).join(', ')}${first.first ? ' (entered through a version)' : ''}` : 'no region found for this address'}`);
        if (first) { for (const b of first.blocks) this.genericFpu.add(b.eip); this.dropRegion(first); }
        else this.genericFpu.add(cpu.eip);
        continue;
      }
      if (r === EXIT.NONE) { // a region returned EIP 0 (jump/call/ret to address 0): access violation
        this.lastFault = { message: 'execution at 0x0: no memory there', vector: 14, faultAddr: 0 };
        cpu.exit = EXIT.FAULT; cpu.exitArg = 14;
        return EXIT.FAULT;
      }
      if (r === EXIT.HALT && stopAt === -1 && (cpu.eip >>> 0) === 0xffffffff) { // a transfer to 0xffffffff (the unused stop address; a HLT reports its own address): nothing there either
        this.lastFault = { message: 'execution at 0xffffffff: no memory there', vector: 14, faultAddr: 0xffffffff };
        cpu.exit = EXIT.FAULT; cpu.exitArg = 14;
        return EXIT.FAULT;
      }
      if (r === EXIT.FAULT && !this.lastFault) this.lastFault = { message: `fault ${cpu.exitArg} at ${cpu.eip.toString(16)}`, vector: cpu.exitArg };
      if (r === EXIT.SMC) {
        const pcAt = cpu.base + ST.EXIT_PC, pc = m.read32(pcAt) >>> 0, a = cpu.exitArg >>> 0;
        if (pc) {
          m.write32(pcAt, 0);
          if (m.u8[SMC_MAP_BASE + (a >>> 12)] & SMC_NULL) {
            // a plain store into a page never mapped (translate.js NC_STORE_SMC): undone — those pages stay zero — and
            // executed again by the interpreter, which raises the access violation at it
            const lenAt = cpu.base + ST.EXIT_LEN, len = m.read32(lenAt) || 16;
            m.write32(lenAt, 0);
            for (let k = a; k < a + len && k < 0x80000000; k++) if (m.u8[SMC_MAP_BASE + (k >>> 12)] & SMC_NULL) m.u8[k] = 0;
            // (an x87 store that pops has popped: the register it stored is still in its slot, valid again one place lower)
            const op = this.interp.fetch(pc).op;
            if (op === OP.FSTP || op === OP.FISTP || op === OP.FISTTP) {
              const top = (m.u8[cpu.base + ST.FPU_TOP] - 1) & 7;
              m.u8[cpu.base + ST.FPU_TOP] = top; m.write16(cpu.base + ST.FPU_TW, m.read16(cpu.base + ST.FPU_TW) | (1 << top));
            }
            cpu.eip = pc; cpu.exit = EXIT.NONE;
            this.interp.cpu = cpu;
            const s = this.interp.step();
            if (s !== EXIT.NONE) { this.lastFault = this.interp.lastFault; return s; }
            continue;
          }
        }
      }
      return r;
    }
  }
}
