// JIT runtime module: the WASM-side dispatcher loop (EIP -> translated block via a hash table
// in guest memory), the lazy-flag materialization helper and small numeric helpers. Built once
// per Jit instance with the same emitter used for translated regions.
import { ModuleBuilder, Code, T } from './wasm.js';
import { ST, EXIT, F } from '../state.js';
import { THUNK_BASE, THUNK_END, THUNK_SIZE, JIT_HASH_BASE, JIT_HASH_BITS, JIT_SCRATCH_BASE, MUTEX_HANDLES, MUTEX_HANDLE_END } from '../memory.js';
import { addExpKernels } from './fpmath-exp.js';
import { addTrigKernels } from './fpmath-trig.js';
import { addAtanKernels } from './fpmath-atan.js';
import { addNanKernels } from './fpmath-nan.js';
import { addRoundKernels } from './fpmath-round.js';
import { addX87ColdKernels } from './fpmath-x87cold.js';
import { emitD3dxFast, D3DX_FAST_FIRST, D3DX_FAST_LAST, D3DX_FAST_IDS, D3DX_F64_LOCALS } from './fast-d3dx.js';

/**
 * Transcendental kernels of the runtime module, in the order the region modules import them
 * (translate.js IMP_* constants follow this list after flags/round24/fallback): name -> [params, results].
 */
export const MATH_KERNELS = Object.freeze([
  ['exp2m1', [T.f64], [T.f64]], // 2^x - 1 (F2XM1)
  ['log2', [T.f64], [T.f64]], // log2 x (FYL2X)
  ['log2p1', [T.f64], [T.f64]], // log2(1 + x) (FYL2XP1)
  ['scalb', [T.f64, T.f64], [T.f64]], // a 2^trunc(b) with the interpreter's FSCALE special cases
  ['sin', [T.f64], [T.f64]], // FSIN / FSINCOS
  ['cos', [T.f64], [T.f64]], // FCOS / FSINCOS
  ['tan', [T.f64], [T.f64]], // FPTAN
  ['atan2', [T.f64, T.f64], [T.f64]], // atan2(y, x) (FPATAN: y = ST(1), x = ST(0))
  ['sincos', [T.f64], [T.f64, T.f64]], // (sin x, cos x) from one range reduction (FSINCOS)
  ['nan2', [T.f64, T.f64], [T.f64, T.i32]], // x87 NaN-operand rule: (result, raise IE) (fpmath-nan.js)
  ['arith24', [T.f64, T.f64, T.i32, T.i32], [T.f64]], // exact PC=24 rounding of an operation (fpmath-round.js)
  ['f32rc', [T.f64, T.i32], [T.f32]], // FST m32 under a directed rounding mode (fpmath-round.js)
  // cold paths of the x87 arithmetic (fpmath-x87cold.js): the state block for IE, the operands, the result, the operation
  ['x87ArithF32', [T.i32, T.f32, T.f32, T.f32, T.i32], [T.f32, T.i32]], // 24-bit float result outside the normal range
  ['x87RoundF32', [T.i32, T.f64, T.f64, T.f64, T.i32], [T.f32, T.i32]], // 24-bit rounding of a double result: rare cases
  ['x87NanArith', [T.i32, T.f64, T.f64], [T.f64]], // NaN result of a double operation: the x87 rule, IE
]);

export const EXIT_TRANSLATE = 7;
/** a region specialized for one x87 precision/rounding mode was entered under another (see Jit.run) */
export const EXIT_FPUMODE = 8;
/** run the instruction at EIP in the interpreter, then continue (a rare case left to the reference, see Emitter.stepExit) */
export const EXIT_STEP = 9;
/** a tier-2 x87 function (tier2.js) entered under another x87 mode than its own: tier 1 takes its entries (see Jit.run) */
export const EXIT_T2MODE = 10;
export const HASH_ENTRY = 16; // eip u32, fnIdx u32, block u32, pad
export const HASH_PROBES = 4;
// Region function signature: (block, state, eax, ecx, edx, ebx, esp, ebp, esi, edi, eflags,
// lzop, lzres, lza, lzb, fs) -> nextEip|0. The parameters double as the region's locals 0..15
// (see translate.js), so a region can hand its live register file to the next one with a tail
// call (region chaining) without going through the state block.
export const REGION_PARAMS = Object.freeze(Array(16).fill(T.i32));
export const REGION_RESULTS = Object.freeze([T.i32]);
/** State-block offsets of the 14 register/flag arguments that follow (block, state). */
export const REGION_ARG_OFFSETS = Object.freeze([...Array.from({ length: 8 }, (_, i) => ST.GPR + 4 * i), ST.EFLAGS, ST.LZ_OP, ST.LZ_RES, ST.LZ_SRC1, ST.LZ_SRC2, ST.ICOUNT]); // (the budget as the last parameter: see translate.js L_ICOUNT)

/** Does this engine accept `return_call_indirect` (WASM tail calls)? Region chaining needs it. */
export function supportsReturnCall() {
  try {
    const m = new ModuleBuilder();
    m.importTable('env', 'table', 1, undefined);
    const t = m.type([T.i32], [T.i32]);
    const c = new Code();
    c.get(0).i32(0).return_call_indirect(t, 0);
    m.func([T.i32], [T.i32], [], c, 'f');
    return WebAssembly.validate(m.build());
  } catch { return false; }
}
/**
 * chain(target, state, registers / flags / budget as the region parameters after the block) -> next EIP | 0: the exit
 * of a region translated with opts.chainStub (its x87 / XMM caches already written back), shared by many regions: when
 * the target is translated, not an API thunk nor the stop address and the budget is left, tail-call its region (the
 * block from the hash entry) with the values received; otherwise write them to the state block and return the target
 * to the dispatcher. The same checks and probe sequence as translate.js emitChain, in one place instead of in every
 * region: the code a transition runs stays in the instruction cache (the translated code of a game in play is many
 * times the size of the caches, and region exits are where it is entered and left).
 */
function chainStubCode(regionType, countChains, tailCalls = true) {
  const c = new Code();
  const TGT = 0, STATE = 1, ICOUNT = 15, E = 16;
  const noChain = c.block();
  // (an engine without tail calls: the module must still validate — the JIT then never chains, see Jit — so the stub
  // only writes the state back and returns the target)
  if (!tailCalls) c.br(noChain);
  else {
    c.get(ICOUNT).i32(0).le_s().br_if(noChain);
    c.get(TGT).i32(THUNK_BASE).sub().i32(THUNK_END - THUNK_BASE).lt_u().br_if(noChain);
    c.get(TGT).get(STATE).i32load(ST.STOP_AT).eq().br_if(noChain);
    c.get(TGT).eqz().br_if(noChain);
    const found = c.block();
    c.get(TGT).i32(0x9e3779b1 | 0).mul().i32(32 - JIT_HASH_BITS).shr_u().set(E + 1);
    for (let p = 0; p < HASH_PROBES; p++) {
      c.get(E + 1); if (p) c.i32(p).add();
      c.i32((1 << JIT_HASH_BITS) - 1).and().i32(HASH_ENTRY).mul().i32(JIT_HASH_BASE).add().tee(E);
      c.i32load(0).get(TGT).eq();
      if (p === 0) c.hint(true);
      c.br_if(found);
    }
    c.br(noChain);
    c.end(); // found
    c.get(STATE).get(TGT).i32store(ST.EIP);
    if (countChains) c.get(STATE).get(STATE).i32load(ST.TRANSITIONS).i32(1).add().i32store(ST.TRANSITIONS);
    c.get(E).i32load(8);
    for (let i = STATE; i <= ICOUNT; i++) c.get(i);
    c.get(E).i32load(4).return_call_indirect(regionType, 0);
  }
  c.end(); // noChain
  REGION_ARG_OFFSETS.forEach((off, k) => c.get(STATE).get(2 + k).i32store(off));
  c.get(STATE).get(TGT).i32store(ST.EIP);
  c.get(TGT);
  return c;
}

// Fast-path API table: one byte per thunk index (id of a WASM implementation, 0 = none), and a
// small block of per-process constants used by those implementations.
export const FAST_TABLE = JIT_SCRATCH_BASE;
export const PROC_CONSTS = JIT_SCRATCH_BASE + 0x10000; // +0 process heap handle, +4 non-zero: the bindings' filter off (DEFER_F_TEX / STREAM / IB; measurement)
/** the objects whose reference counts queued calls may change (REFS_SLOTS words, see DEFER_REFS) */
export const REFS_SET = PROC_CONSTS + 0x100;
/** u32 bumped at every region drop (Jit.dropOne): a region call nested as a WASM call (translate.js nestCall) goes on in
 * its caller's code only when nothing was dropped meanwhile */
export const NEST_EPOCH = PROC_CONSTS + 8;
/**
 * Deferred COM calls: state setters of the Direct3D devices (they always succeed and their effect is
 * only observable through other device calls) are recorded by the WASM fast path in a queue in guest
 * memory and return D3D_OK at once; the VM runs the queued calls, in order, before any API call handled
 * in JavaScript (Vm.drainDeferred). DEFER_SPEC[thunk] = argc (stack arguments, `this` included) |
 * pointer argument index << 4 | words of the structure it points to << 8 (copied into the record,
 * the argument then points at the copy) | DEFER_HANDLE; records: thunk index, argc, arguments, structure.
 * DEFER_HANDLE: the first argument after `this` must be one of the object's handles — within the
 * DEFER_HANDLE_BYTES block whose address the object keeps at +12 (com.js) — anything else (a D3DX
 * parameter name, whose string may be gone by the time the call runs) goes to JavaScript at once.
 * DEFER_OBJ: queued only while the object keeps a non-zero word at +12 (an effect clears it while the application's
 * state manager receives its states: applying them then calls guest code, which must run at the call, on its thread).
 * Both flags also require that word to be non-zero, the object live (COM_MARKER) and the block naming it (FX_OWNER).
 */
export const FID_DEFER = 16;
export const DEFER_HANDLE = 1 << 16, DEFER_HANDLE_BYTES = 4 * 4096, DEFER_OBJ = 1 << 17;
/**
 * ID3DXEffect::GetParameterDesc on the fast path (FID_PARAM_DESC): after its handle block (+12) an effect keeps a
 * direct-mapped cache of PARAM_DESC_SLOTS descriptions by handle — [handle, the 44-byte D3DXPARAMETER_DESC] — filled by
 * the JavaScript handler (a parameter's description never changes); a handle found there is answered by a copy
 */
export const FID_PARAM_DESC = 27, PARAM_DESC_SLOTS = 64, PARAM_DESC_ENTRY = 48, PARAM_DESC_BYTES = PARAM_DESC_SLOTS * PARAM_DESC_ENTRY;
/**
 * ID3DXEffect's technique calls on the deferred queue (with DEFER_HANDLE / DEFER_OBJ): after its description cache an
 * effect keeps FX_SLOT_BYTES (from FX_SLOTS past its handle block) — +0 the pass count of its technique as of every call
 * issued so far (0: none, or a technique without passes: JavaScript answers), +4 the restore list of its open Begin
 * ([shadow block, count, then per state its shadow entry — bit 31 set: to forget — and the value Begin saved]; 0: none)
 * — and the word at each
 * technique's handle holds its pass count (0 at every other handle). DEFER_TECH (SetTechnique): the handle's word must
 * be non-zero, and becomes +0. DEFER_BEGIN (Begin): +0 must be non-zero; it is written at once where the pass-count
 * pointer points (when given), the record's pointer cleared (the handler, run later, must not write there again), and +4
 * cleared (that Begin's list is not the one of the Begin queued). DEFER_END (End, with DEFER_STATES): +4's list, taken
 * (+4 cleared), gives the shadow entries the values the restore leaves — the issued state; none (its Begin still
 * queued), or a state block recording: the filter off until the queue has run.
 */
// (bits 14, 15 and 31: the words field of a spec is 6 bits wide — the largest structure, a light, is 26 words — and
// bits 16 to 30 are the handle / object / filter / refs / states / raw flags)
export const DEFER_TECH = 1 << 14, DEFER_BEGIN = 1 << 15, DEFER_END = 1 << 31;
/**
 * FX_OWNER: the word after the slots holds the effect's COM object, written when the object is made and cleared when it
 * is released: every fast path that trusts an object's +12 block for an effect (DEFER_HANDLE / DEFER_OBJ,
 * FID_PARAM_DESC) also requires a live object (COM_MARKER) whose block names it — a pointer kept after a Release (the
 * object's memory and its blocks freed, perhaps reused) reaches JavaScript, which reports the unknown object.
 */
export const FX_SLOTS = DEFER_HANDLE_BYTES + PARAM_DESC_BYTES, FX_SLOT_BYTES = 16, FX_OWNER = FX_SLOTS + 8, FX_SHADOW_PTR = FX_SLOTS + 12;
/**
 * Effect shadow table (FX_SHADOW_PTR, allocated by d3dx9-effect.js Effect): +0 owner COM ptr, +16 array of
 * FX_SHADOW_HANDLES entries (8 bytes each, indexed by (handle - handleBlock) >>> 2):
 *  - single texture param: word0 = currentTexPtr | 1, word1 = 0 (enables REFS_SET tracking & redundant drop in WASM)
 *  - numeric param: word0 = guest addr of issued shadow words (4-aligned), word1 = len(12) | leafType(4) | rows(4) | cols(4)
 * Cleared (FX_SHADOW_PTR = 0) during BeginParameterBlock recording, when ORTHROS_FX_SHADOW=0, or after destroy.
 */
export const FX_SHADOW_HANDLES = 512, FX_SHADOW_BYTES = 16 + 8 * FX_SHADOW_HANDLES;
/** Effect setter kinds packed in DEFER_SPEC bits 18..20 (only used alongside DEFER_HANDLE; device filter skips DEFER_HANDLE). */
export const FX_SET_SHIFT = 18, FX_SET_MASK = 7 << 18;
export const FX_SET_BOOL = 1 << 18, FX_SET_INT = 2 << 18, FX_SET_FLOAT = 3 << 18, FX_SET_VEC = 4 << 18, FX_SET_MAT = 5 << 18, FX_SET_MAT_T = 6 << 18, FX_SET_RAW = 7 << 18;
/**
 * Issued-state filter of the device state setters (render, texture stage, sampler states): a device keeps at +12 the
 * address of a STATE_SHADOW block — +0 enabled (0 while a state block records: every set is then recorded), +4 the device's
 * COM object (SHADOW_OWNER: a released device's pointer, its memory reused by another object, finds no shadow), entries of
 * two words (known, value) from +16: SHADOW_RS render states 0..255, SHADOW_TSS stage 0..7 x type 0..39, SHADOW_SAMP
 * sampler 0..15 x type 0..15. An entry holds the state's value as of every call issued so far, queued ones included: the
 * fast path writes it when it queues a set, and the device's state tables (state-table.js) whenever JavaScript changes
 * the state (a drained call writes what the fast path wrote, in queue order). A set to the value the entry holds is
 * then a no-op of the handler (redundant sets return D3D_OK without effect) and the fast path returns at once.
 */
export const DEFER_F_RS = 1 << 18, DEFER_F_TSS = 1 << 19, DEFER_F_SAMP = 1 << 20;
/**
 * The same filter for the Direct3D 9 bindings (a set of what is bound already changes nothing, references included):
 * SHADOW_TEX texture of stages 0..15, SHADOW_STREAM stream 0..15 x (buffer, offset, stride), SHADOW_IB the index buffer —
 * kept by the device (Device8.syncRefShadow and its setters) and forgotten by a queued effect commit that may bind them
 */
export const DEFER_F_TEX = 1 << 24, DEFER_F_STREAM = 1 << 25, DEFER_F_IB = 1 << 26;
/**
 * The same filter for the fixed-function lights, the material and the Direct3D 9 FVF: a kind number in bits 27-29 of the
 * spec (DEFER_FX_*) — LightEnable of lights 0..7 (SHADOW_LIGHTON: the BOOL), SetLight of lights 0..7 and SetMaterial
 * compared word for word with the structure they point to (SHADOW_LIGHT: 26 words per light, SHADOW_MATERIAL: 17),
 * SetFVF (SHADOW_FVF). An entry is known only with a word for which the call changes nothing: the handlers compare a
 * light's type as an integer (stored in a float: known below 2^24) and the other members as floats (a NaN, never equal
 * to itself, is unknown; -0 and +0 are equal: either one found changes nothing) — d3d8.js shadowLight / shadowMaterial
 * write them so, and the fast path likewise when it queues a call. DEFER_F_FORGET: queuing the call forgets the entries
 * instead: DEFER_FX_DECL (SetVertexDeclaration, which resets the FVF) is never filtered and forgets SHADOW_FVF. A queued
 * effect commit (DEFER_STATES) forgets SHADOW_FVF and SHADOW_LIGHTON as well: a pass may set them.
 */
export const DEFER_FX_LIGHTON = 1 << 27, DEFER_FX_LIGHT = 2 << 27, DEFER_FX_MATERIAL = 3 << 27, DEFER_FX_FVF = 4 << 27, DEFER_FX_DECL = 5 << 27, DEFER_FX_XFORM = 6 << 27, DEFER_FX_MASK = 7 << 27;
export const DEFER_F_FORGET = 1 << 30;
export const DEFER_F_ANY = DEFER_F_RS | DEFER_F_TSS | DEFER_F_SAMP | DEFER_F_TEX | DEFER_F_STREAM | DEFER_F_IB | DEFER_FX_MASK;
/**
 * a queued call that may change COM reference counts (binding a texture, a buffer; an effect pass applying them). The
 * queue's +4 word says whose: 0 nobody, REFS_ANY anyone, else the number of entries at REFS_SET — [object, change of its
 * count once the queue has run, releases among it]: a Direct3D 9 binding whose shadow entry was known adds +1 to the
 * object it binds and -1 to the one it replaces; any other, anyone. AddRef / Release stay on the fast path and return the
 * count the object will have once the queue has run (unlisted: no change); a Release that would leave 0 at the queue's
 * lowest point (all its releases before its bindings), the last reference included, goes to JavaScript.
 */
export const DEFER_REFS = 1 << 21;
export const REFS_ANY = 0xffffffff, REFS_SLOTS = 64, REFS_ENTRY = 12;
/**
 * a queued call that may change device states (an effect's CommitChanges applying its pass): the shadow entries listed
 * by the object's commit list (+20: COMMIT_LIST) are forgotten when it is queued — [shadow block, count, entry
 * indices], count 0xffffffff: any — else (no list) the filter is off until the queue has run
 */
export const DEFER_STATES = 1 << 22;
export const COMMIT_LIST = 20;
/**
 * a queued call whose structure is `bytes` (the argument after the pointer's: index 4, D3DX SetRawValue(h, data, offset,
 * bytes)) long: copied after the arguments as for a fixed structure, up to DEFER_RAW_MAX bytes in whole words (others,
 * and a null pointer, go to JavaScript at once)
 */
export const DEFER_RAW = 1 << 23, DEFER_RAW_MAX = 1024;
export const SHADOW_RS = 0, SHADOW_TSS = 256, SHADOW_SAMP = SHADOW_TSS + 8 * 40, SHADOW_TEX = SHADOW_SAMP + 16 * 16, SHADOW_STREAM = SHADOW_TEX + 16, SHADOW_IB = SHADOW_STREAM + 3 * 16;
/** D3DLIGHT8/9 and D3DMATERIAL8/9 in words; lights 0..SHADOW_LIGHTS-1 shadowed */
export const LIGHT_WORDS = 26, MATERIAL_WORDS = 17, SHADOW_LIGHTS = 8;
export const SHADOW_FVF = SHADOW_IB + 1, SHADOW_LIGHTON = SHADOW_FVF + 1, SHADOW_LIGHT = SHADOW_LIGHTON + SHADOW_LIGHTS, SHADOW_MATERIAL = SHADOW_LIGHT + LIGHT_WORDS * SHADOW_LIGHTS;
/**
 * SetTransform's shadow: the matrices the device holds, 16 words per slot — view, projection, texture 0..7, world 0..3
 * (xformSlot: D3DTS 2, 3, 16..23, 256..259) — a word known only when it is no NaN (the handler compares the bits of its
 * floats, a NaN's payload may change in the round trip). A call whose 16 words all equal the entries' is dropped.
 */
export const SHADOW_XFORM_SLOTS = 14, XFORM_WORDS = 16, SHADOW_XFORM = SHADOW_MATERIAL + MATERIAL_WORDS;
export const xformSlot = (st) => (st === 2 || st === 3) ? st - 2 : (st >>> 0) - 16 < 8 ? st - 14 : (st >>> 0) - 256 < 4 ? st - 246 : -1;
export const SHADOW_ENTRIES = SHADOW_XFORM + XFORM_WORDS * SHADOW_XFORM_SLOTS, SHADOW_BYTES = 16 + 8 * SHADOW_ENTRIES, SHADOW_OWNER = 4;
export const COMMIT_EXT_OFF = 4 * (2 + SHADOW_ENTRIES), COMMIT_EXT_MAGIC = 0x434d5432, COMMIT_EXT_WORDS = 2 + 2 * 16;
export const COMMIT_LIST_WORDS = 2 + SHADOW_ENTRIES + COMMIT_EXT_WORDS;
/** Orthros COM objects (com.js): +4 this marker, +16 the reference count (AddRef/Release on the fast path), +20 an effect's commit list */
export const COM_MARKER = 0x4d4f4321, COM_REFS = 16;
export const FID_ADDREF = 21, FID_RELEASE = 22;
/** GetTickCount's fast path (timeGetTime's is 19: they step differently, core/timer-res.js) */
export const FID_TICKCOUNT = 28;
/**
 * IDirect3DSurface8/9::GetDesc on the fast path (FID_SURF_DESC): a surface's COM object keeps at +12 the address of its
 * D3DSURFACE_DESC (SURF_DESC_BYTES, right after the object: d3d8.js Surface.ptrOf — a surface's description never
 * changes), copied to the caller's structure
 */
export const FID_SURF_DESC = 29, SURF_DESC_BYTES = 32;
/**
 * IDirect3DSurface8/9::LockRect / UnlockRect on the fast path (FID_SURF_LOCK, FID_SURF_UNLOCK; docs/api-layer.md "Surface
 * locks"): a surface's COM object keeps after its description a lock entry (SURF_LOCK_BYTES at +24 + SURF_DESC_BYTES,
 * d3d8.js Surface.ptrOf) — the lock state the JavaScript handlers read and write too (Surface.locked):
 * +0 state (LK_LOCKED, LK_ARMED: JavaScript found nothing a lock must do besides writing the pointer — memory allocated,
 * no render worker copy, no D3DX cache, no diagnostics —, LK_PEND: an unlock queued), +4 the memory, +8 the pitch,
 * +12 width, +16 height, +20 the bytes per texel (LK_BLOCKS | bytes per 4x4 block for DXT formats), +24 the lock's
 * flags, +28 its rectangle (left, top, right, bottom; left -1: the whole surface), +44 the union of the rectangles
 * unlocked since the queued unlock (LK_NONE: read-only locks only, -1: the whole surface).
 * The fast LockRect takes an armed unlocked surface while the deferred queue holds nothing but such unlocks (DEFER_QUEUE
 * +12: their bytes), a rectangle inside the surface; the fast UnlockRect queues one record — the UnlockRect call itself,
 * replayed by JavaScript (Surface.unlock: LK_PEND set) where the dirty marks happen, in order with the queued calls.
 */
export const FID_SURF_LOCK = 30, FID_SURF_UNLOCK = 31, SURF_LOCK_BYTES = 64;
/** IDirect3DDevice8/9::GetTransform on the fast path: reads SHADOW_XFORM when all 16 entries are known and DEFER_QUEUE[8] == 0 */
export const FID_GET_XFORM = 47;
export const LK_LOCKED = 1, LK_ARMED = 2, LK_PEND = 4, LK_BLOCKS = 0x100, LK_NONE = -2;
export const DEFER_SPEC = JIT_SCRATCH_BASE + 0x20000;
/** +0 bytes used, +4 nonzero when a queued record may change reference counts (DEFER_REFS), +8 nonzero when one may
 * change device states (DEFER_STATES), +12 the bytes of queued surface unlocks (FID_SURF_UNLOCK), records from +16 */
export const DEFER_QUEUE = JIT_SCRATCH_BASE + 0x60000;
/** profiling runtime: calls handled by the fast path, u32 per fast API id (up to 64 ids); at +0x100 a count, at +0x180 a ring of the
 * last 1024 return addresses (the call sites) */
export const FAST_PROF = JIT_SCRATCH_BASE + 0xa8100;
export const FAST_PROF_SLOTS = 64, FAST_PROF_RING_CNT = FAST_PROF + 0x100, FAST_PROF_RING = FAST_PROF + 0x180;
/** always counted: +0 sets dropped by the issued-state filter, +4 AddRef/Release done by the fast path */
export const FAST_STATS = FAST_PROF + 0x1200;
export const DEFER_CAP = 0x3fff0;
/** spec = argc (4 bits) | pointer argument index << 4 (4 bits, 15: none) | structure words << 8 (6 bits, DEFER_WORDS) | flags */
export const DEFER_WORDS = 0x3f;
const deferSpecs = (iface, list, flags = 0) => Object.fromEntries(list.map(([m, argc, ptr = 15, words = 0]) => {
  if (argc > 15 || ptr > 15 || words > DEFER_WORDS) throw new Error(`deferSpecs ${iface}::${m}: field out of range`);
  return [`${iface}::${m}`, argc | (ptr << 4) | (words << 8) | flags];
}));
export const DEFER_SPECS = {
  ...deferSpecs('IDirect3DDevice9', [['SetRenderState', 3]], DEFER_F_RS),
  ...deferSpecs('IDirect3DDevice9', [['SetTextureStageState', 4]], DEFER_F_TSS),
  ...deferSpecs('IDirect3DDevice9', [['SetSamplerState', 4]], DEFER_F_SAMP),
  ...deferSpecs('IDirect3DDevice9', [['SetVertexShader', 2], ['SetPixelShader', 2],
    ['SetViewport', 2, 1, 6], ['SetScissorRect', 2, 1, 4], ['SetSoftwareVertexProcessing', 2]]),
  ...deferSpecs('IDirect3DDevice9', [['SetTransform', 3, 2, 16]], DEFER_FX_XFORM),
  ...deferSpecs('IDirect3DDevice9', [['SetLight', 3, 2, LIGHT_WORDS]], DEFER_FX_LIGHT),
  ...deferSpecs('IDirect3DDevice9', [['SetMaterial', 2, 1, MATERIAL_WORDS]], DEFER_FX_MATERIAL),
  ...deferSpecs('IDirect3DDevice9', [['LightEnable', 3]], DEFER_FX_LIGHTON),
  ...deferSpecs('IDirect3DDevice9', [['SetFVF', 2]], DEFER_FX_FVF),
  ...deferSpecs('IDirect3DDevice9', [['SetVertexDeclaration', 2]], DEFER_FX_DECL | DEFER_F_FORGET),
  // draws from buffers (DEFER_DRAWS)
  ...deferSpecs('IDirect3DDevice9', [['DrawIndexedPrimitive', 7], ['DrawPrimitive', 4]]),
  ...deferSpecs('IDirect3DDevice8', [['DrawIndexedPrimitive', 6], ['DrawPrimitive', 4]]),
  ...deferSpecs('IDirect3DDevice9', [['SetStreamSource', 5]], DEFER_REFS | DEFER_F_STREAM),
  ...deferSpecs('IDirect3DDevice9', [['SetIndices', 2]], DEFER_REFS | DEFER_F_IB),
  ...deferSpecs('IDirect3DDevice9', [['SetTexture', 3]], DEFER_REFS | DEFER_F_TEX),
  ...deferSpecs('IDirect3DDevice8', [['SetRenderState', 3]], DEFER_F_RS),
  ...deferSpecs('IDirect3DDevice8', [['SetTextureStageState', 4]], DEFER_F_TSS),
  ...deferSpecs('IDirect3DDevice8', [['SetVertexShader', 2], ['SetPixelShader', 2], ['SetViewport', 2, 1, 6]]),
  ...deferSpecs('IDirect3DDevice8', [['SetTransform', 3, 2, 16]], DEFER_FX_XFORM),
  ...deferSpecs('IDirect3DDevice8', [['SetLight', 3, 2, LIGHT_WORDS]], DEFER_FX_LIGHT),
  ...deferSpecs('IDirect3DDevice8', [['SetMaterial', 2, 1, MATERIAL_WORDS]], DEFER_FX_MATERIAL),
  ...deferSpecs('IDirect3DDevice8', [['LightEnable', 3]], DEFER_FX_LIGHTON),
  ...deferSpecs('IDirect3DDevice8', [['SetStreamSource', 4], ['SetIndices', 3], ['SetTexture', 3]], DEFER_REFS),
  // effect parameter setters: only effect calls observe the values (and a texture set here is released by JavaScript calls)
  ...deferSpecs('ID3DXEffect', [['SetBool', 3]], DEFER_HANDLE | FX_SET_BOOL),
  ...deferSpecs('ID3DXEffect', [['SetInt', 3]], DEFER_HANDLE | FX_SET_INT),
  ...deferSpecs('ID3DXEffect', [['SetFloat', 3]], DEFER_HANDLE | FX_SET_FLOAT),
  ...deferSpecs('ID3DXEffect', [['SetVector', 3, 2, 4]], DEFER_HANDLE | FX_SET_VEC),
  ...deferSpecs('ID3DXEffect', [['SetMatrix', 3, 2, 16]], DEFER_HANDLE | FX_SET_MAT),
  ...deferSpecs('ID3DXEffect', [['SetMatrixTranspose', 3, 2, 16]], DEFER_HANDLE | FX_SET_MAT_T),
  ...deferSpecs('ID3DXEffect', [['SetTexture', 3]], DEFER_HANDLE | DEFER_REFS),
  ...deferSpecs('ID3DXEffect', [['SetRawValue', 5, 2, 0]], DEFER_HANDLE | DEFER_RAW | FX_SET_RAW),
  // the pass's states set again from the parameters (only device calls observe them; always D3D_OK), the pass closed
  ...deferSpecs('ID3DXEffect', [['CommitChanges', 1]], DEFER_OBJ | DEFER_REFS | DEFER_STATES),
  ...deferSpecs('ID3DXEffect', [['EndPass', 1]], DEFER_OBJ | DEFER_END),
  // the technique set, a technique begun (its pass count answered at once, the device states saved when the queue runs),
  // ended (the states restored: they may change device states and reference counts)
  ...deferSpecs('ID3DXEffect', [['SetTechnique', 2]], DEFER_HANDLE | DEFER_TECH),
  ...deferSpecs('ID3DXEffect', [['Begin', 3]], DEFER_OBJ | DEFER_BEGIN),
  ...deferSpecs('ID3DXEffect', [['End', 1]], DEFER_OBJ | DEFER_REFS | DEFER_STATES | DEFER_END),
};
/**
 * The draws from vertex / index buffers are queued too: they always return D3D_OK, and what they read — the device state,
 * buffers, textures, render targets — changes only through queued calls (run before them, in order) or calls handled in
 * JavaScript, which run the queue first (Vm.dispatchThunkBody): a draw sees what it would have seen at its call. (The UP
 * draws read the caller's memory at the call: not queued.) Jit opts.deferDraws false: handled at the call (measurement).
 */
export const DEFER_DRAWS = new Set(['IDirect3DDevice9::DrawIndexedPrimitive', 'IDirect3DDevice9::DrawPrimitive', 'IDirect3DDevice8::DrawIndexedPrimitive', 'IDirect3DDevice8::DrawPrimitive']);
export const FAST = Object.freeze({ GetLastError: 1, SetLastError: 2, TlsGetValue: 3, TlsSetValue: 4, EnterCriticalSection: 5, LeaveCriticalSection: 6, TryEnterCriticalSection: 7, InterlockedIncrement: 8, InterlockedDecrement: 9, InterlockedExchange: 10, InterlockedExchangeAdd: 11, InterlockedCompareExchange: 12, GetCurrentThreadId: 13, GetCurrentProcessId: 14, GetProcessHeap: 15, WaitForSingleObject: 17, ReleaseMutex: 18, timeGetTime: 19, QueryPerformanceCounter: 20 });
export const FAST_NAMES = { 'kernel32.dll!GetLastError': 1, 'kernel32.dll!SetLastError': 2, 'kernel32.dll!TlsGetValue': 3, 'kernel32.dll!FlsGetValue': 3, 'kernel32.dll!TlsSetValue': 4, 'kernel32.dll!FlsSetValue': 4, 'kernel32.dll!EnterCriticalSection': 5, 'kernel32.dll!LeaveCriticalSection': 6, 'kernel32.dll!TryEnterCriticalSection': 7, 'kernel32.dll!InterlockedIncrement': 8, 'kernel32.dll!InterlockedDecrement': 9, 'kernel32.dll!InterlockedExchange': 10, 'kernel32.dll!InterlockedExchangeAdd': 11, 'kernel32.dll!InterlockedCompareExchange': 12, 'kernel32.dll!GetCurrentThreadId': 13, 'kernel32.dll!GetCurrentProcessId': 14, 'kernel32.dll!GetProcessHeap': 15, 'kernel32.dll!WaitForSingleObject': 17, 'kernel32.dll!ReleaseMutex': 18,
  'winmm.dll!timeGetTime': 19, 'kernel32.dll!GetTickCount': 28, 'kernel32.dll!QueryPerformanceCounter': 20, 'com.dll!ID3DXEffect::GetParameterDesc': 27,
  'com.dll!IDirect3DSurface8::GetDesc': 29, 'com.dll!IDirect3DSurface9::GetDesc': 29,
  'com.dll!IDirect3DSurface8::LockRect': 30, 'com.dll!IDirect3DSurface9::LockRect': 30, 'com.dll!IDirect3DSurface8::UnlockRect': 31, 'com.dll!IDirect3DSurface9::UnlockRect': 31,
  'com.dll!IDirect3DDevice8::GetTransform': FID_GET_XFORM, 'com.dll!IDirect3DDevice9::GetTransform': FID_GET_XFORM };
/** the tick count of timeGetTime/GetTickCount at the VM clock's origin (kernel32.js, misc-dlls.js: the same value) */
export const TICK_BASE = 0x1000000;

// Lazy flag op kinds (kind << 2 | sizeLog2)
// ADC/SBB keep (res, a, b): the carry-in is res - a - b (a - b - res), so no fourth value is needed
export const LZ = Object.freeze({ NONE: 0, ADD: 1, SUB: 2, LOGIC: 3, INC: 4, DEC: 5, NEG: 6, SHL: 7, SHR: 8, SAR: 9, MUL: 10, IMUL: 11, SHLD: 12, BSF: 13, ADC: 14, SBB: 15, SUBR: 16 }); // (SUBR: a SUB whose first operand is res + b, translate.js LZA_FREE)

/** JS mirror of the WASM flags helper (used when leaving WASM with lazy state pending). */
export function materializeFlags(op, res, a, b, ef) {
  const kind = op >> 2, sz = op & 3;
  const bits = 8 << sz, mask = bits === 32 ? 0xffffffff : (1 << bits) - 1, sign = (1 << (bits - 1)) >>> 0;
  res = (res & mask) >>> 0; a = (a & mask) >>> 0; b = (b & mask) >>> 0;
  let cf = 0, of = 0, af = 0;
  switch (kind) {
    case LZ.ADD: a = ((res - b) & mask) >>> 0; cf = res < b ? 1 : 0; of = ((a ^ res) & (b ^ res) & sign) ? 1 : 0; af = (a ^ b ^ res) & 0x10 ? 1 : 0; break; // (from res and b alone: translate.js LZA_FREE)
    case LZ.SUBR: a = ((res + b) & mask) >>> 0; // (from res and b: translate.js LZA_FREE) falls through
    // eslint-disable-next-line no-fallthrough
    case LZ.SUB: cf = a < b ? 1 : 0; of = ((a ^ b) & (a ^ res) & sign) ? 1 : 0; af = (a ^ b ^ res) & 0x10 ? 1 : 0; break;
    case LZ.ADC: { const cin = ((res - a - b) & mask) !== 0; cf = (cin ? res <= a : res < a) ? 1 : 0; of = ((a ^ res) & (b ^ res) & sign) ? 1 : 0; af = (a ^ b ^ res) & 0x10 ? 1 : 0; break; }
    case LZ.SBB: { const cin = ((a - b - res) & mask) !== 0; cf = (cin ? a <= b : a < b) ? 1 : 0; of = ((a ^ b) & (a ^ res) & sign) ? 1 : 0; af = (a ^ b ^ res) & 0x10 ? 1 : 0; break; }
    case LZ.LOGIC: break;
    case LZ.INC: cf = b & 1; of = res === sign ? 1 : 0; af = (res & 0xf) === 0 ? 1 : 0; break;
    case LZ.DEC: cf = b & 1; of = res === (sign - 1) >>> 0 ? 1 : 0; af = (res & 0xf) === 0xf ? 1 : 0; break;
    case LZ.NEG: cf = res !== 0 ? 1 : 0; of = res === sign ? 1 : 0; af = (res & 0xf) !== 0 ? 1 : 0; break; // (res = -a: the same tests)
    case LZ.SHL: cf = b <= bits ? (b === bits ? a & 1 : (a >>> (bits - b)) & 1) : 0; of = (((res & sign) ? 1 : 0) ^ cf); break;
    case LZ.SHR: cf = (a >>> (b - 1)) & 1; of = (a & sign) ? 1 : 0; break;
    case LZ.SAR: cf = (a >>> (b - 1)) & 1; of = 0; break;
    case LZ.MUL: cf = of = a !== 0 ? 1 : 0; break;
    case LZ.IMUL: cf = of = b & 1; break;
    case LZ.SHLD: cf = a & 1; of = b & 1; break;
    case LZ.BSF: break;
    default: return ef >>> 0;
  }
  let f = ef & ~(F.CF | F.PF | F.AF | F.ZF | F.SF | F.OF);
  if (cf) f |= F.CF; if (of) f |= F.OF; if (af) f |= F.AF;
  if (res === 0) f |= F.ZF; if (res & sign) f |= F.SF;
  let p = res & 0xff; p ^= p >> 4; p ^= p >> 2; p ^= p >> 1; if (!(p & 1)) f |= F.PF;
  if (kind === LZ.BSF) { f = (f & ~F.ZF) | (a ? F.ZF : 0); }
  return f >>> 0;
}

/**
 * Build the runtime module bytes. Imports: env.memory, env.table.
 * Exports: run(eip, state) -> exit code (halts at ST.STOP_AT); flags(op,res,a,b,ef) -> ef;
 * round24(x, rc) -> x'; the transcendental kernels of MATH_KERNELS (pure WASM, fpmath-*.js).
 */
export function buildRuntime(opts = {}) {
  const m = new ModuleBuilder();
  m.importMemory('env', 'memory', 32768, 32768, !!opts.shared);
  m.importTable('env', 'table', 1024, undefined);
  const nowIdx = m.importFunc('env', 'now', [], [T.f64]); // (the VM clock in ms: the time APIs' fast path)
  // (timeGetTime's and GetTickCount's milliseconds: the VM clock at the last clock interrupt / tick, core/timer-res.js)
  const mmTimeIdx = m.importFunc('env', 'mmTime', [], [T.f64]), tickCountIdx = m.importFunc('env', 'tickCount', [], [T.f64]);
  const regionType = m.type(REGION_PARAMS, REGION_RESULTS);

  // ---- transcendental kernels (x87 F2XM1/FYL2X/FYL2XP1/FSCALE/FSIN/FCOS/FSINCOS/FPTAN/FPATAN):
  // defined here once, imported by every region module like round24 (WASM -> WASM, D004)
  {
    const x = addX87ColdKernels(m);
    const k = { ...addExpKernels(m), ...addTrigKernels(m), ...addAtanKernels(m), ...addNanKernels(m), ...addRoundKernels(m), x87ArithF32: x.arithF32, x87RoundF32: x.roundF32, x87NanArith: x.nanArith };
    for (const [name] of MATH_KERNELS) m.exportFunc(name, k[name]);
  }

  // ---- flags(op, res, a, b, ef) -> ef
  {
    const c = new Code();
    // params: 0 op, 1 res, 2 a, 3 b, 4 ef ; locals: 5 kind, 6 bits, 7 sign, 8 f, 9 tmp, 10 mask
    const [OP, RES, A, B, EF, KIND, BITS, SIGN, FL, TMP, MASK] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    c.get(OP).i32(2).shr_u().set(KIND);
    c.i32(8).get(OP).i32(3).and().shl().set(BITS); // bits = 8 << sz
    c.i32(1).get(BITS).i32(1).sub().shl().set(SIGN);
    // mask = bits==32 ? -1 : (1<<bits)-1
    c.get(SIGN).i32(1).shl().i32(1).sub().set(MASK); // (sign<<1)-1 works for 32 too (wraps to -1)
    c.get(RES).get(MASK).and().set(RES); c.get(A).get(MASK).and().set(A); c.get(B).get(MASK).and().set(B);
    // f = ef & ~0x8d5
    c.get(EF).i32(~0x8d5).and().set(FL);
    // ZF
    c.get(RES).eqz(); const ifz = c.if_(); c.get(FL).i32(F.ZF).or().set(FL); c.end(); void ifz;
    // SF
    c.get(RES).get(SIGN).and(); const ifs = c.if_(); c.get(FL).i32(F.SF).or().set(FL); c.end(); void ifs;
    // PF: popcnt(res & 0xff) even
    c.get(RES).i32(0xff).and().popcnt().i32(1).and().eqz(); const ifp = c.if_(); c.get(FL).i32(F.PF).or().set(FL); c.end(); void ifp;
    // kind switch: compute cf/of/af into TMP bits (bit0=cf, bit1=of, bit2=af)
    const kinds = 17;
    const done = c.block();
    const labels = [];
    for (let k = 0; k < kinds; k++) labels.push(c.block());
    c.get(KIND).br_table(labels, done);
    // reverse order: label[0] closes first -> code for kind 0
    const setCF = () => { c.get(FL).i32(F.CF).or().set(FL); };
    const setOF = () => { c.get(FL).i32(F.OF).or().set(FL); };
    const setAF = () => { c.get(FL).i32(F.AF).or().set(FL); };
    const afFromXor = () => { c.get(A).get(B).xor().get(RES).xor().i32(0x10).and(); const i = c.if_(); setAF(); c.end(); void i; };
    for (let i = 0; i < kinds; i++) {
      const k = kinds - 1 - i; // the i-th `end` closes the innermost remaining block = labels[kinds-1-i]
      c.end(); // enter code for kind k
      switch (k) {
        case LZ.NONE: break;
        case LZ.ADD: { c.get(RES).get(B).sub().get(MASK).and().set(A); c.get(RES).get(B).lt_u(); // (a from res and b: translate.js LZA_FREE)
          const i = c.if_(); setCF(); c.end(); void i; c.get(A).get(RES).xor().get(B).get(RES).xor().and().get(SIGN).and(); const j = c.if_(); setOF(); c.end(); void j; afFromXor(); break; }
        case LZ.SUBR: case LZ.SUB: { if (k === LZ.SUBR) c.get(RES).get(B).add().get(MASK).and().set(A); // (a from res and b: translate.js LZA_FREE)
          c.get(A).get(B).lt_u(); const i = c.if_(); setCF(); c.end(); void i; c.get(A).get(B).xor().get(A).get(RES).xor().and().get(SIGN).and(); const j = c.if_(); setOF(); c.end(); void j; afFromXor(); break; }
        case LZ.LOGIC: break;
        case LZ.INC: { c.get(B).i32(1).and(); const i = c.if_(); setCF(); c.end(); void i; c.get(RES).get(SIGN).eq(); const j = c.if_(); setOF(); c.end(); void j; c.get(RES).i32(0xf).and().eqz(); const l = c.if_(); setAF(); c.end(); void l; break; }
        case LZ.DEC: { c.get(B).i32(1).and(); const i = c.if_(); setCF(); c.end(); void i; c.get(RES).get(SIGN).i32(1).sub().eq(); const j = c.if_(); setOF(); c.end(); void j; c.get(RES).i32(0xf).and().i32(0xf).eq(); const l = c.if_(); setAF(); c.end(); void l; break; }
        case LZ.NEG: { c.get(RES); const i = c.if_(); setCF(); c.end(); void i; c.get(RES).get(SIGN).eq(); const j = c.if_(); setOF(); c.end(); void j; c.get(RES).i32(0xf).and(); const l = c.if_(); setAF(); c.end(); void l; break; }
        case LZ.SHL: {
          // cf = b<=bits ? (b==bits ? a&1 : (a >> (bits-b)) & 1) : 0
          c.get(B).get(BITS).le_u(); const i = c.if_(T.i32);
          c.get(B).get(BITS).eq(); const i2 = c.if_(T.i32); c.get(A).i32(1).and(); c.else_(); c.get(A).get(BITS).get(B).sub().shr_u().i32(1).and(); c.end(); void i2;
          c.else_(); c.i32(0); c.end(); void i;
          c.set(TMP);
          c.get(TMP); const i3 = c.if_(); setCF(); c.end(); void i3;
          c.get(RES).get(SIGN).and().i32(0).ne().get(TMP).xor(); const i4 = c.if_(); setOF(); c.end(); void i4;
          break;
        }
        case LZ.SHR: { c.get(A).get(B).i32(1).sub().shr_u().i32(1).and(); const i = c.if_(); setCF(); c.end(); void i; c.get(A).get(SIGN).and(); const j = c.if_(); setOF(); c.end(); void j; break; }
        case LZ.SAR: { c.get(A).get(B).i32(1).sub().shr_u().i32(1).and(); const i = c.if_(); setCF(); c.end(); void i; break; }
        case LZ.MUL: { c.get(A); const i = c.if_(); setCF(); setOF(); c.end(); void i; break; }
        case LZ.IMUL: { c.get(B).i32(1).and(); const i = c.if_(); setCF(); setOF(); c.end(); void i; break; }
        case LZ.SHLD: { c.get(A).i32(1).and(); const i = c.if_(); setCF(); c.end(); void i; c.get(B).i32(1).and(); const j = c.if_(); setOF(); c.end(); void j; break; }
        case LZ.BSF: { c.get(FL).i32(~F.ZF).and().set(FL); c.get(A); const i = c.if_(); c.get(FL).i32(F.ZF).or().set(FL); c.end(); void i; break; }
        case LZ.ADC: case LZ.SBB: {
          // carry-in = (res - a - b) & mask (ADC) / (a - b - res) & mask (SBB); CF = cin ? x <=u y : x <u y
          if (k === LZ.ADC) c.get(RES).get(A).sub().get(B).sub(); else c.get(A).get(B).sub().get(RES).sub();
          c.get(MASK).and();
          if (k === LZ.ADC) { const i = c.if_(T.i32); c.get(RES).get(A).le_u(); c.else_(); c.get(RES).get(A).lt_u(); c.end(); void i; }
          else { const i = c.if_(T.i32); c.get(A).get(B).le_u(); c.else_(); c.get(A).get(B).lt_u(); c.end(); void i; }
          const i = c.if_(); setCF(); c.end(); void i;
          if (k === LZ.ADC) c.get(A).get(RES).xor().get(B).get(RES).xor().and().get(SIGN).and(); else c.get(A).get(B).xor().get(A).get(RES).xor().and().get(SIGN).and();
          const j = c.if_(); setOF(); c.end(); void j;
          afFromXor(); break;
        }
      }
      c.br(done);
    }
    c.end(); // done
    c.get(FL);
    const idx = m.func([T.i32, T.i32, T.i32, T.i32, T.i32], [T.i32], [T.i32, T.i32, T.i32, T.i32, T.i32, T.i32], c, 'flags');
    m.exportFunc('flags', idx);
  }

  // ---- round24(x f64, rc i32) -> f64 : round mantissa to 24 bits keeping the f64 exponent range
  {
    const c = new Code();
    const [X, RC, BITS, LOW, SIGN] = [0, 1, 2, 3, 4];
    c.get(X).i64reinterpret_f64().set(BITS);
    // exponent all ones (inf/nan) -> return x
    c.get(BITS).i64(0x7ff0000000000000n).i64and().i64(0x7ff0000000000000n).i64eq(); const i0 = c.if_(); c.get(X).return_(); c.end(); void i0;
    c.get(BITS).i64(0x1fffffffn).i64and().set(LOW);
    c.get(LOW).i64eqz(); const i1 = c.if_(); c.get(X).return_(); c.end(); void i1;
    c.get(BITS).i64(63n).i64shr_u().wrap().set(SIGN);
    // rc: 0 nearest, 1 down, 2 up, 3 trunc
    const done = c.block();
    const l3 = c.block(), l2 = c.block(), l1 = c.block(), l0 = c.block();
    c.get(RC).br_table([l0, l1, l2, l3], done);
    c.end(); // nearest
    c.get(BITS).i64(0x0fffffffn).i64add().get(BITS).i64(29n).i64shr_u().i64(1n).i64and().i64add().set(BITS); c.br(done);
    c.end(); // down: negative -> away from zero
    c.get(SIGN); const d1 = c.if_(); c.get(BITS).i64(0x20000000n).i64add().set(BITS); c.end(); void d1; c.br(done);
    c.end(); // up: positive -> away from zero
    c.get(SIGN).eqz(); const d2 = c.if_(); c.get(BITS).i64(0x20000000n).i64add().set(BITS); c.end(); void d2; c.br(done);
    c.end(); // trunc: nothing
    c.end(); // done
    c.get(BITS).i64(-0x20000000n).i64and().f64reinterpret_i64();
    const idx = m.func([T.f64, T.i32], [T.f64], [T.i64, T.i64, T.i32], c, 'round24');
    m.exportFunc('round24', idx);
  }

  // ---- fastD3dx(fid, state, sp) -> 1 if handled, else 0 (kept separate from fastApi so fastApi has zero f64 locals)
  let fastD3dxIdx;
  {
    const c = new Code();
    const [FID, STATE, SP, A0, A1, A2, T0, T1, T2, T3, T4] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    c.get(SP).i32load(4).set(A0); c.get(SP).i32load(8).set(A1); c.get(SP).i32load(12).set(A2);
    const ret = (argc) => { c.i32store(ST.GPR); c.get(STATE).get(SP).i32load(0).i32store(ST.EIP); c.get(STATE).get(SP).i32(4 + 4 * argc).add().i32store(ST.GPR + 16); c.i32(1).return_(); };
    const notHandled = c.block();
    const nD3dx = D3DX_FAST_LAST - D3DX_FAST_FIRST + 1;
    const labels = new Array(nD3dx);
    for (let i = nD3dx - 1; i >= 0; i--) labels[i] = D3DX_FAST_IDS.has(D3DX_FAST_FIRST + i) ? c.block() : notHandled;
    c.get(FID).i32(D3DX_FAST_FIRST).sub().br_table(labels, notHandled);
    for (let i = 0; i < nD3dx; i++) {
      const k = D3DX_FAST_FIRST + i;
      if (!D3DX_FAST_IDS.has(k)) continue;
      c.end();
      emitD3dxFast(c, k, { STATE, SP, A0, A1, A2, T: [T0, T1, T2, T3, T4], F: 11, notHandled, ret });
    }
    c.end(); // notHandled
    c.i32(0);
    fastD3dxIdx = m.func([T.i32, T.i32, T.i32], [T.i32], [...Array(8).fill(T.i32), ...Array(D3DX_F64_LOCALS).fill(T.f64)], c, 'fastD3dx');
  }

  // Shared body emitters for FID_DEFER and FID_ADDREF/FID_RELEASE (used by both fastApi and direct-chained ft* thunks)
  const emitDeferBody = (c, R) => {
    const { IDX, SP, TEB, A0, A1, A2, TM, N, P, FB, FE, FV, WD, KC, VP, FX_SH, FX_OLD, FX_W1, notHandled, retOk, retOkN } = R;
    c.get(IDX).i32(2).shl().i32load(DEFER_SPEC).set(TM);
    // Ultra-fast path for SetRenderState / SetTextureStageState / SetSamplerState (no handle/struct/refs/states flags)
    {
      const slow = c.block();
      const isRs = 3 | (15 << 4) | DEFER_F_RS, isTss = 4 | (15 << 4) | DEFER_F_TSS, isSamp = 4 | (15 << 4) | DEFER_F_SAMP;
      c.get(TM).i32(isRs).eq().get(TM).i32(isTss).eq().or().get(TM).i32(isSamp).eq().or().eqz().br_if(slow);
      c.get(A0).i32(0x7fff0000).ge_u().br_if(slow);
      c.get(A0).i32load(4).i32(COM_MARKER).ne().br_if(slow);
      c.get(A0).i32load(12).tee(FB).eqz().br_if(slow);
      c.get(FB).i32(0x7fff0000 - SHADOW_BYTES).ge_u().br_if(slow);
      c.get(FB).i32load(SHADOW_OWNER).get(A0).ne().br_if(slow);
      c.get(FB).i32load(0).eqz().br_if(slow);
      c.i32(DEFER_QUEUE).i32load(8).br_if(slow);
      c.get(TM).i32(isRs).eq();
      const rs = c.if_();
      { // SetRenderState(this=A0, state=A1, val=A2): 3 args, 20-byte record
        c.get(A1).i32(256).ge_u().br_if(slow);
        c.get(FB).get(A1).i32(SHADOW_RS).add().i32(3).shl().add().i32(16).add().tee(FE);
        c.i32load(0).i32(0).ne().get(FE).i32load(4).get(A2).eq().and();
        const hit = c.hint(true).if_();
        c.i32(FAST_STATS).i32(FAST_STATS).i32load(0).i32(1).add().i32store(0);
        retOk(3);
        c.end(); void hit;
        c.i32(DEFER_QUEUE).i32load(0).tee(P).i32(20).add().i32(DEFER_CAP).gt_u().br_if(notHandled);
        c.i32(DEFER_QUEUE).get(P).i32(20).add().i32store(0);
        c.get(P).i32(DEFER_QUEUE + 16).add().tee(P);
        c.get(IDX).i32store(0); c.get(P).i32(3).i32store(4);
        c.get(P).get(A0).i32store(8); c.get(P).get(A1).i32store(12); c.get(P).get(A2).i32store(16);
        c.get(FE).i32(1).i32store(0); c.get(FE).get(A2).i32store(4);
        retOk(3);
      }
      c.else_();
      { // SetTextureStageState / SetSamplerState(this=A0, stage=A1, type=A2, val=[SP+16]): 4 args, 24-byte record
        c.get(TM).i32(isTss).eq();
        const tss = c.if_(T.i32);
        c.get(A1).i32(8).ge_u().get(A2).i32(40).ge_u().or().br_if(slow);
        c.get(A1).i32(40).mul().get(A2).add().i32(SHADOW_TSS).add();
        c.else_();
        c.get(A1).i32(16).ge_u().get(A2).i32(16).ge_u().or().br_if(slow);
        c.get(A1).i32(4).shl().get(A2).add().i32(SHADOW_SAMP).add();
        c.end(); void tss;
        c.i32(3).shl().get(FB).add().i32(16).add().set(FE);
        c.get(SP).i32load(16).set(FV);
        c.get(FE).i32load(0).i32(0).ne().get(FE).i32load(4).get(FV).eq().and();
        const hit = c.hint(true).if_();
        c.i32(FAST_STATS).i32(FAST_STATS).i32load(0).i32(1).add().i32store(0);
        retOk(4);
        c.end(); void hit;
        c.i32(DEFER_QUEUE).i32load(0).tee(P).i32(24).add().i32(DEFER_CAP).gt_u().br_if(notHandled);
        c.i32(DEFER_QUEUE).get(P).i32(24).add().i32store(0);
        c.get(P).i32(DEFER_QUEUE + 16).add().tee(P);
        c.get(IDX).i32store(0); c.get(P).i32(4).i32store(4);
        c.get(P).get(A0).i32store(8); c.get(P).get(A1).i32store(12); c.get(P).get(A2).i32store(16); c.get(P).get(FV).i32store(20);
        c.get(FE).i32(1).i32store(0); c.get(FE).get(FV).i32store(4);
        retOk(4);
      }
      c.end(); void rs;
      c.end(); void slow;
    }
    c.get(TM).i32(DEFER_HANDLE | DEFER_OBJ).and();
    const guarded = c.if_(); // (A0 = this, A1 = the handle)
    c.get(A0).i32(0x7fff0000).ge_u().br_if(notHandled);
    c.get(A0).i32load(4).i32(COM_MARKER).ne().br_if(notHandled); // (a live Orthros object)
    c.get(A0).i32load(12).tee(FB).eqz().get(FB).i32(0x7fff0000 - FX_OWNER - 4).ge_u().or().br_if(notHandled);
    c.get(FB).i32load(FX_OWNER).get(A0).ne().br_if(notHandled); // (its own block, not a freed one)
    c.get(TM).i32(DEFER_HANDLE).and();
    const handle = c.if_();
    c.get(A1).get(A0).i32load(12).sub().i32(DEFER_HANDLE_BYTES).ge_u().br_if(notHandled);
    c.end(); void handle;
    c.get(TM).i32(DEFER_TECH).and();
    const tech = c.if_(); // (a technique's handle: its word, the pass count, non-zero)
    c.get(A1).i32(3).and().br_if(notHandled);
    c.get(A1).i32load(0).eqz().br_if(notHandled);
    c.end(); void tech;
    c.get(TM).i32(DEFER_BEGIN).and();
    const begin = c.if_(); // (a technique set, a pass-count pointer null or writable)
    c.get(A0).i32load(12).i32load(FX_SLOTS).eqz().br_if(notHandled);
    c.get(A1).i32(0x7fff0000 - 4).ge_u().br_if(notHandled);
    c.end(); void begin;
    c.end(); void guarded;
    c.get(TM).i32(15).and().set(N);
    c.get(TM).i32(8).shr_u().i32(DEFER_WORDS).and().set(WD); // (the structure's words)
    c.get(TM).i32(DEFER_RAW).and();
    const raw = c.if_(); // (WD from the byte count: whole words, a bounded size, a pointer the memory holds)
    c.get(SP).i32load(20).tee(WD).i32(3).and().get(WD).i32(DEFER_RAW_MAX).gt_u().or().br_if(notHandled);
    c.get(SP).i32load(12).tee(FB).eqz().get(FB).i32(0x7fff0000 - DEFER_RAW_MAX).ge_u().or().br_if(notHandled);
    c.get(WD).i32(2).shr_u().set(WD);
    c.end(); void raw;
    c.i32(0).set(FX_SH); c.i32(0).set(FX_OLD); c.i32(0).set(FX_W1); c.i32(0).set(FE);
    { // Effect shadow filter (DEFER_HANDLE with FX_SHADOW_PTR): drops redundant numeric & texture sets in WASM,
      // tracks texture refcount deltas in REFS_SET instead of spilling to REFS_ANY.
      const noFxFilter = c.block();
      c.get(TM).i32(DEFER_HANDLE).and().eqz().br_if(noFxFilter);
      c.i32(PROC_CONSTS).i32load(4).br_if(noFxFilter); // (ORTHROS_D3DX_FAST_OFF / ORTHROS_API_OPT_OFF)
      c.get(A0).i32load(12).set(FB); // (reload handleBlock: DEFER_RAW above reuses FB)
      c.get(FB).i32load(FX_SHADOW_PTR).tee(P).eqz().br_if(noFxFilter);
      c.get(P).i32(0x7fff0000 - FX_SHADOW_BYTES).ge_u().br_if(noFxFilter);
      c.get(P).i32load(0).get(A0).ne().br_if(noFxFilter);
      const dropFx = () => {
        c.i32(FAST_STATS).i32(FAST_STATS).i32load(0).i32(1).add().i32store(0);
        retOkN();
      };
      // Disable effect shadow until JS drains and re-arms (keeps cross-type/unshadowed setters queued without draining)
      const staleFx = () => { c.get(FB).i32load(FX_SHADOW_PTR).i32(0).i32store(0); c.br(noFxFilter); };
      // Check handle alignment and range < FX_SHADOW_HANDLES
      c.get(A1).get(FB).sub().tee(TEB).i32(3).and().get(TEB).i32(FX_SHADOW_HANDLES * 4).ge_u().or();
      const oob = c.if_(); staleFx(); c.end(); void oob;
      c.get(P).i32(16).add().get(TEB).i32(1).shl().add().set(P); // E = P + 16 + 8 * k
      c.get(P).i32load(0).set(FV); // word0
      c.get(P).i32load(4).set(FX_W1); // word1
      // Subcase A: ID3DXEffect::SetTexture (DEFER_HANDLE | DEFER_REFS)
      c.get(TM).i32(DEFER_REFS).and();
      const isTex = c.if_();
      c.get(FV).i32(1).and().eqz(); const nt = c.if_(); staleFx(); c.end(); void nt;
      c.get(A2).i32(0).ne();
      const chkTex = c.if_();
      c.get(A2).i32(0x7fff0000).ge_u().get(A2).i32(3).and().or(); const bt1 = c.if_(); staleFx(); c.end(); void bt1;
      c.get(A2).i32load(4).i32(COM_MARKER).ne(); const bt2 = c.if_(); staleFx(); c.end(); void bt2;
      c.end(); void chkTex;
      c.get(FV).i32(~1).and().get(A2).eq();
      const sameTex = c.if_(); dropFx(); c.end(); void sameTex;
      c.get(P).set(FX_SH); c.get(FV).set(FX_OLD); // bit 0 = 1 signals tracked texture replacement
      c.br(noFxFilter);
      c.end(); void isTex;
      // Subcase B: numeric effect setters (FX_SET_BOOL..FX_SET_RAW)
      c.get(TM).i32(FX_SET_MASK).and().i32(FX_SET_SHIFT).shr_u().tee(KC).eqz().br_if(noFxFilter);
      c.get(FV).eqz().get(FV).i32(1).and().or(); const nn = c.if_(); staleFx(); c.end(); void nn;
      c.get(FX_W1).i32(0xfff).and().set(TEB); // wordLen
      c.get(FX_W1).i32(12).shr_u().i32(0xf).and().set(VP); // leafType (1=BOOL, 2=INT, 3=FLOAT)
      c.get(KC).i32(3).le_u();
      const isScalar = c.if_(); // BOOL(1), INT(2), FLOAT(3)
      c.get(VP).get(KC).ne().get(TEB).eqz().or(); const bs = c.if_(); staleFx(); c.end(); void bs;
      c.get(KC).i32(1).eq();
      const bval = c.if_(T.i32); c.get(A2).i32(0).ne(); c.else_(); c.get(A2); c.end(); void bval;
      c.get(FV).i32load(0).eq();
      const sameSc = c.if_(); dropFx(); c.end(); void sameSc;
      c.get(FV).set(FX_SH); c.i32(2).set(FX_OLD);
      c.br(noFxFilter);
      c.end(); void isScalar;
      c.get(KC).i32(4).eq();
      const isVec = c.if_();
      c.get(A2).i32(0x7fff0000 - 16).ge_u().br_if(notHandled);
      c.get(VP).i32(3).ne().get(TEB).eqz().or().get(A2).eqz().or(); const bv = c.if_(); staleFx(); c.end(); void bv;
      c.get(TEB).i32(4).lt_u(); const m4 = c.if_(T.i32); c.get(TEB); c.else_(); c.i32(4); c.end(); void m4; c.set(TEB);
      const vdiff = c.block();
      c.i32(0).set(P);
      const vlp = c.loop();
      c.get(FV).get(P).i32(2).shl().add().i32load(0).get(A2).get(P).i32(2).shl().add().i32load(0).ne().br_if(vdiff);
      c.get(P).i32(1).add().tee(P).get(TEB).lt_u().br_if(vlp);
      c.end(); void vlp;
      dropFx();
      c.end(); void vdiff;
      c.get(FV).set(FX_SH); c.i32(2).set(FX_OLD);
      c.br(noFxFilter);
      c.end(); void isVec;
      c.get(KC).i32(7).eq();
      const isRaw = c.if_();
      c.get(SP).i32load(16).tee(VP).i32(3).and(); const brw = c.if_(); staleFx(); c.end(); void brw; // (unaligned offset)
      c.get(VP).i32(2).shr_u().set(VP); // offW
      c.get(VP).get(TEB).ge_u();
      const oobOff = c.if_(); dropFx(); c.end(); void oobOff;
      c.get(TEB).get(VP).sub().set(TEB); // avail = wordLen - offW
      c.get(WD).get(TEB).lt_u(); const mr = c.if_(T.i32); c.get(WD); c.else_(); c.get(TEB); c.end(); void mr; c.set(TEB); // cnt
      c.get(TEB).eqz(); const zRaw = c.if_(); dropFx(); c.end(); void zRaw;
      c.get(FV).get(VP).i32(2).shl().add().set(FV); // dst = W0 + 4*offW
      const rdiff = c.block();
      c.i32(0).set(P);
      const rlp = c.loop();
      c.get(FV).get(P).i32(2).shl().add().i32load(0).get(A2).get(P).i32(2).shl().add().i32load(0).ne().br_if(rdiff);
      c.get(P).i32(1).add().tee(P).get(TEB).lt_u().br_if(rlp);
      c.end(); void rlp;
      dropFx();
      c.end(); void rdiff;
      c.get(FV).set(FX_SH); c.i32(2).set(FX_OLD); c.get(TEB).set(FX_W1); // store cnt in FX_W1 for post-queue copy
      c.br(noFxFilter);
      c.end(); void isRaw;
      // Matrix (5) / MatrixTranspose (6)
      c.get(A2).i32(0x7fff0000 - 64).ge_u().br_if(notHandled);
      c.get(VP).i32(3).ne().get(A2).eqz().or(); const bm1 = c.if_(); staleFx(); c.end(); void bm1;
      c.get(FX_W1).i32(16).shr_u().i32(0xf).and().tee(TEB).eqz(); const bm2 = c.if_(); staleFx(); c.end(); void bm2; // rows
      c.get(FX_W1).i32(20).shr_u().i32(0xf).and().tee(VP).eqz(); const bm3 = c.if_(); staleFx(); c.end(); void bm3; // cols
      const mdiff = c.block();
      c.i32(0).set(P); // r
      const rml = c.loop();
      c.i32(0).set(FE); // c
      const cml = c.loop();
      // dst = FV + 4*(r*cols + c); src = A2 + 4*(trans ? c*4 + r : r*4 + c)
      c.get(FV).get(P).get(VP).mul().get(FE).add().i32(2).shl().add().i32load(0);
      c.get(KC).i32(6).eq();
      const trIdx = c.if_(T.i32); c.get(FE).i32(2).shl().get(P).add(); c.else_(); c.get(P).i32(2).shl().get(FE).add(); c.end(); void trIdx;
      c.i32(2).shl().get(A2).add().i32load(0).ne().br_if(mdiff);
      c.get(FE).i32(1).add().tee(FE).get(VP).lt_u().br_if(cml);
      c.end(); void cml;
      c.get(P).i32(1).add().tee(P).get(TEB).lt_u().br_if(rml);
      c.end(); void rml;
      dropFx();
      c.end(); void mdiff;
      c.i32(0).set(FE); // (keep FE=0 so device shadow update below does not run)
      c.get(FV).set(FX_SH); c.i32(2).set(FX_OLD);
      c.end(); void noFxFilter;
    }
    { // issued-state filter (DEFER_F_*): FE = the first shadow entry of the state set (0: none), KC entries whose
      // values are the stack words from VP on (a stream source: buffer, offset, stride)
      const nofilter = c.block();
      c.get(TM).i32(DEFER_HANDLE).and().br_if(nofilter);
      c.get(TM).i32(DEFER_F_ANY).and().eqz().br_if(nofilter);
      c.get(A0).i32(0x7fff0000).ge_u().br_if(nofilter);
      c.get(A0).i32load(4).i32(COM_MARKER).ne().br_if(nofilter);
      c.get(A0).i32load(12).tee(FB).eqz().br_if(nofilter);
      c.get(FB).i32(0x7fff0000 - SHADOW_BYTES).ge_u().br_if(nofilter);
      c.get(FB).i32load(SHADOW_OWNER).get(A0).ne().br_if(nofilter); // (the shadow names its device)
      c.get(FB).i32load(0).eqz().br_if(nofilter); // (a state block records)
      c.i32(DEFER_QUEUE).i32load(8).br_if(nofilter); // (a queued call changes states the shadow does not follow)
      c.i32(1).set(KC);
      const picked = c.block(); // TEB = the first entry's index
      const kind = (flag, emit) => { c.get(TM).i32(flag).and(); const i = c.if_(); emit(); c.br(picked); c.end(); void i; };
      kind(DEFER_F_RS, () => { c.get(A1).i32(256).ge_u().br_if(nofilter); c.get(A1).i32(SHADOW_RS).add().set(TEB); c.get(SP).i32(12).add().set(VP); });
      kind(DEFER_F_TSS, () => { c.get(A1).i32(8).ge_u().get(A2).i32(40).ge_u().or().br_if(nofilter); c.get(A1).i32(40).mul().get(A2).add().i32(SHADOW_TSS).add().set(TEB); c.get(SP).i32(16).add().set(VP); });
      kind(DEFER_F_SAMP, () => { c.get(A1).i32(16).ge_u().get(A2).i32(16).ge_u().or().br_if(nofilter); c.get(A1).i32(16).mul().get(A2).add().i32(SHADOW_SAMP).add().set(TEB); c.get(SP).i32(16).add().set(VP); });
      kind(DEFER_F_TEX, () => { c.i32(PROC_CONSTS).i32load(4).br_if(nofilter); c.get(A1).i32(16).ge_u().br_if(nofilter); c.get(A1).i32(SHADOW_TEX).add().set(TEB); c.get(SP).i32(12).add().set(VP); });
      kind(DEFER_F_STREAM, () => { c.i32(PROC_CONSTS).i32load(4).br_if(nofilter); c.get(A1).i32(16).ge_u().br_if(nofilter); c.get(A1).i32(3).mul().i32(SHADOW_STREAM).add().set(TEB); c.get(SP).i32(12).add().set(VP); c.i32(3).set(KC); });
      // (lights, material, FVF: DEFER_FX_*; a structure's words from VP = its pointer)
      const xkind = (k, emit) => { c.get(TM).i32(DEFER_FX_MASK).and().i32(k).eq(); const i = c.if_(); emit(); c.br(picked); c.end(); void i; };
      const ptrOk = (p, words) => { c.get(p).eqz().get(p).i32(0x7fff0000 - 4 * words).ge_u().or().br_if(nofilter); };
      xkind(DEFER_FX_LIGHTON, () => { c.get(A1).i32(SHADOW_LIGHTS).ge_u().br_if(nofilter); c.get(A1).i32(SHADOW_LIGHTON).add().set(TEB); c.get(SP).i32(12).add().set(VP); });
      xkind(DEFER_FX_LIGHT, () => { c.get(A1).i32(SHADOW_LIGHTS).ge_u().br_if(nofilter); ptrOk(A2, LIGHT_WORDS); c.get(A1).i32(LIGHT_WORDS).mul().i32(SHADOW_LIGHT).add().set(TEB); c.get(A2).set(VP); c.i32(LIGHT_WORDS).set(KC); });
      xkind(DEFER_FX_MATERIAL, () => { ptrOk(A1, MATERIAL_WORDS); c.i32(SHADOW_MATERIAL).set(TEB); c.get(A1).set(VP); c.i32(MATERIAL_WORDS).set(KC); });
      xkind(DEFER_FX_XFORM, () => { // (the slot of the state: view, projection, texture 0..7, world 0..3)
        ptrOk(A2, XFORM_WORDS);
        c.get(A1).i32(2).sub().i32(2).lt_u();
        const v = c.if_(); c.get(A1).i32(2).sub().set(TEB); c.else_();
        c.get(A1).i32(16).sub().i32(8).lt_u();
        const t = c.if_(); c.get(A1).i32(14).sub().set(TEB); c.else_();
        c.get(A1).i32(256).sub().i32(4).lt_u().eqz().br_if(nofilter);
        c.get(A1).i32(246).sub().set(TEB);
        c.end(); c.end(); void v; void t;
        c.get(TEB).i32(XFORM_WORDS).mul().i32(SHADOW_XFORM).add().set(TEB); c.get(A2).set(VP); c.i32(XFORM_WORDS).set(KC);
      });
      xkind(DEFER_FX_FVF, () => { c.i32(SHADOW_FVF).set(TEB); c.get(SP).i32(8).add().set(VP); });
      xkind(DEFER_FX_DECL, () => { c.i32(SHADOW_FVF).set(TEB); c.get(SP).i32(8).add().set(VP); }); // (never dropped: forgets the FVF)
      c.i32(PROC_CONSTS).i32load(4).br_if(nofilter); c.i32(SHADOW_IB).set(TEB); c.get(SP).i32(8).add().set(VP); // (DEFER_F_IB)
      c.end(); void picked;
      c.get(FB).get(TEB).i32(3).shl().add().i32(16).add().set(FE); // (TEB reused: the entry index)
      const differs = c.block();
      c.get(TM).i32(DEFER_FX_MASK).and().i32(DEFER_FX_DECL).eq().br_if(differs);
      c.i32(0).set(A2);
      const cmp = c.loop(); // every entry known and holding its value
      c.get(FE).get(A2).i32(3).shl().add().tee(FV).i32load(0).eqz().br_if(differs);
      c.get(FV).i32load(4).get(VP).get(A2).i32(2).shl().add().i32load(0).ne().br_if(differs);
      c.get(A2).i32(1).add().tee(A2).get(KC).lt_u().br_if(cmp);
      c.end(); void cmp;
      // the state already has these values once the queue has run: nothing to do, D3D_OK
      c.i32(FAST_STATS).i32(FAST_STATS).i32load(0).i32(1).add().i32store(0);
      retOkN();
      c.end(); void differs;
      c.end(); void nofilter;
    }
    c.get(N).get(WD).add().i32(2).add().i32(2).shl().set(A0);
    c.i32(DEFER_QUEUE).i32load(0).tee(A1).get(A0).add().i32(DEFER_CAP).gt_u().br_if(notHandled); // full: JavaScript drains, then handles it
    c.get(A1).i32(DEFER_QUEUE + 16).add().set(P);
    c.get(P).get(IDX).i32store(0); c.get(P).get(N).i32store(4);
    c.i32(0).set(A2);
    const copy = c.block(); const lp = c.loop();
    c.get(A2).get(N).ge_u().br_if(copy);
    c.get(P).get(A2).i32(2).shl().add().get(SP).get(A2).i32(2).shl().add().i32load(4).i32store(8);
    c.get(A2).i32(1).add().set(A2); c.br(lp);
    c.end(); c.end(); void copy;
    // the structure behind the pointer argument, copied after the arguments (FV = the copy: TM keeps the spec,
    // whose flags are read below; FB stays free for an effect's slots)
    c.get(WD);
    const struct = c.if_();
    c.get(P).get(TM).i32(4).shr_u().i32(15).and().i32(2).shl().add().tee(A2).i32load(8).set(TEB); // TEB reused: source pointer
    c.get(TEB);
    const nonNull = c.if_();
    c.get(P).get(N).i32(2).shl().add().i32(8).add().tee(FV).get(TEB).get(A0).get(N).i32(2).shl().sub().i32(8).sub().memcopy();
    c.get(A2).get(FV).i32store(8);
    c.end(); void nonNull;
    c.end(); void struct;
    c.i32(DEFER_QUEUE).get(A1).get(A0).add().i32store(0);
    // Post-queue effect shadow updates (only reached once DEFER_CAP check succeeded and record is queued at P)
    c.get(FX_OLD);
    const fxUp = c.if_();
    c.get(FX_OLD).i32(1).and();
    const texUp = c.if_();
    c.get(FX_SH).get(P).i32load(16).i32(1).or().i32store(0); // mem[E] = newPtr | 1
    c.else_();
    { // Numeric effect shadow update from the queued record P (P+16 holds scalar arg or copied struct ptr)
      c.get(TM).i32(FX_SET_MASK).and().i32(FX_SET_SHIFT).shr_u().set(KC);
      c.get(KC).i32(3).le_u();
      const uSc = c.if_();
      c.get(FX_SH);
      c.get(KC).i32(1).eq();
      const ub = c.if_(T.i32); c.get(P).i32load(16).i32(0).ne(); c.else_(); c.get(P).i32load(16); c.end(); void ub;
      c.i32store(0);
      c.else_();
      c.get(P).i32load(16).set(VP); // ptr to copied struct/raw words
      c.get(KC).i32(4).eq();
      const uVec = c.if_();
      c.get(FX_W1).i32(0xfff).and().tee(TEB).i32(4).lt_u(); const u4 = c.if_(T.i32); c.get(TEB); c.else_(); c.i32(4); c.end(); void u4; c.set(TEB);
      c.get(FX_SH).get(VP).get(TEB).i32(2).shl().memcopy();
      c.else_();
      c.get(KC).i32(7).eq();
      const uRaw = c.if_();
      c.get(FX_SH).get(VP).get(FX_W1).i32(2).shl().memcopy();
      c.else_();
      // Matrix (5) / MatrixTranspose (6)
      c.get(FX_W1).i32(16).shr_u().i32(0xf).and().set(TEB); // rows
      c.get(FX_W1).i32(20).shr_u().i32(0xf).and().set(WD); // cols
      c.i32(0).set(A2); // r
      const url = c.loop();
      c.i32(0).set(FV); // c
      const ucl = c.loop();
      c.get(FX_SH).get(A2).get(WD).mul().get(FV).add().i32(2).shl().add();
      c.get(KC).i32(6).eq();
      const ut = c.if_(T.i32); c.get(FV).i32(2).shl().get(A2).add(); c.else_(); c.get(A2).i32(2).shl().get(FV).add(); c.end(); void ut;
      c.i32(2).shl().get(VP).add().i32load(0).i32store(0);
      c.get(FV).i32(1).add().tee(FV).get(WD).lt_u().br_if(ucl);
      c.end(); void ucl;
      c.get(A2).i32(1).add().tee(A2).get(TEB).lt_u().br_if(url);
      c.end(); void url;
      c.end(); void uRaw;
      c.end(); void uVec;
      c.end(); void uSc;
    }
    c.end(); void texUp;
    c.end(); void fxUp;
    // Helper for adding (obj, delta) to REFS_SET (clobbers WD, A2, TEB; updates FV = entry count; branches to onFull on overflow)
    const emitRefsAdd = (onFull, load, delta) => {
      load(); c.tee(WD);
      const nz = c.if_();
      const have = c.block();
      c.i32(0).set(A2);
      const scan = c.loop();
      c.get(A2).i32(REFS_ENTRY).mul().i32(REFS_SET).add().set(TEB);
      c.get(A2).get(FV).eq();
      const fresh = c.if_();
      c.get(FV).i32(REFS_SLOTS).ge_u().br_if(onFull);
      c.get(TEB).get(WD).i32store(0); c.get(TEB).i32(0).i32store(4); c.get(TEB).i32(0).i32store(8);
      c.get(FV).i32(1).add().set(FV); c.br(have);
      c.end(); void fresh;
      c.get(TEB).i32load(0).get(WD).eq().br_if(have);
      c.get(A2).i32(1).add().set(A2); c.br(scan);
      c.end(); void scan;
      c.end(); void have;
      c.get(TEB).get(TEB).i32load(4).i32(delta).add().i32store(4);
      if (delta < 0) c.get(TEB).get(TEB).i32load(8).i32(1).add().i32store(8);
      c.end(); void nz;
    };
    c.get(TM).i32(DEFER_REFS).and().i32(0).ne().get(TM).i32(DEFER_STATES).and().eqz().and();
    const refs = c.if_();
    { // whose reference counts change (DEFER_REFS without DEFER_STATES): new binding +1, replaced -1; else REFS_ANY
      const done = c.block(); const any = c.block();
      c.get(FX_OLD).i32(1).and();
      const fxRef = c.if_();
      c.i32(DEFER_QUEUE).i32load(4).tee(FV).i32(REFS_SLOTS).gt_u().br_if(any);
      emitRefsAdd(any, () => c.get(FX_OLD).i32(~1).and(), -1);
      emitRefsAdd(any, () => c.get(P).i32load(16), 1);
      c.i32(DEFER_QUEUE).get(FV).i32store(4);
      c.br(done);
      c.end(); void fxRef;
      c.get(FE).eqz().br_if(any);
      c.get(FE).i32load(0).eqz().br_if(any);
      c.i32(DEFER_QUEUE).i32load(4).tee(FV).i32(REFS_SLOTS).gt_u().br_if(any); // (anyone already)
      c.get(FE).i32load(4).get(VP).i32load(0).eq().br_if(done); // (the same buffer, another offset or stride: no count changes)
      emitRefsAdd(any, () => c.get(FE).i32load(4), -1);
      emitRefsAdd(any, () => c.get(VP).i32load(0), 1);
      c.i32(DEFER_QUEUE).get(FV).i32store(4);
      c.br(done);
      c.end(); void any;
      c.i32(DEFER_QUEUE).i32(REFS_ANY | 0).i32store(4);
      c.end(); void done;
    }
    c.end(); void refs;
    c.get(TM).i32(DEFER_TECH | DEFER_BEGIN).and();
    const fx = c.if_(); // (an effect's technique: FB = its slots)
    c.get(SP).i32load(4).i32load(12).i32(FX_SLOTS).add().set(FB);
    c.get(TM).i32(DEFER_TECH).and();
    const tq = c.if_(); c.get(FB).get(SP).i32load(8).i32load(0).i32store(0); c.end(); void tq; // (SetTechnique: pass count)
    c.get(TM).i32(DEFER_BEGIN).and();
    const bg = c.if_(); // (Begin: the pass count answered; the record's pointer cleared)
    c.get(SP).i32load(8).tee(FV); const out = c.if_(); c.get(FV).get(FB).i32load(0).i32store(0); c.end(); void out;
    c.get(P).i32(0).i32store(12);
    c.get(FB).i32(0).i32store(4); // (the restore list of an earlier Begin: not this one's)
    c.end(); void bg;
    c.end(); void fx;
    c.get(FE);
    const known = c.if_(); // the shadow entries hold the values set from now on (A2 = j, WD = the word, TEB = the kind)
    c.get(TM).i32(DEFER_FX_MASK).and().set(TEB);
    c.i32(0).set(A2);
    const wr = c.loop();
    c.get(VP).get(A2).i32(2).shl().add().i32load(0).set(WD);
    c.get(FE).get(A2).i32(3).shl().add().tee(FV);
    { // known: not DEFER_F_FORGET; a light's type below 2^24 (stored as a float: exact); a member the handler
      // compares as a float not a NaN (never equal to itself)
      c.get(TM).i32(DEFER_F_FORGET).and(); const fg = c.if_(T.i32); c.i32(0); c.else_();
      c.get(TEB).i32(DEFER_FX_LIGHT).eq().get(A2).eqz().and(); const ty = c.if_(T.i32); c.get(WD).i32(0x1000000).lt_u(); c.else_();
      c.get(TEB).i32(DEFER_FX_LIGHT).eq().get(TEB).i32(DEFER_FX_MATERIAL).eq().or().get(TEB).i32(DEFER_FX_XFORM).eq().or(); const fl = c.if_(T.i32); c.get(WD).i32(0x7fffffff).and().i32(0x7f800000).le_u(); c.else_(); c.i32(1); c.end(); void fl;
      c.end(); void ty;
      c.end(); void fg;
    }
    c.i32store(0);
    c.get(FV).get(WD).i32store(4);
    c.get(A2).i32(1).add().tee(A2).get(KC).lt_u().br_if(wr);
    c.end(); void wr;
    c.end(); void known;
    c.get(TM).i32(DEFER_STATES).and();
    const states = c.if_();
    { // update/forget shadow entries and refcounts for CommitChanges and End (FB = list, FE = device shadow, FV = count)
      const done = c.block(); const stale = c.block();
      c.get(TM).i32(DEFER_END).and();
      const end = c.if_();
      { // End: its Begin's restore list — bit 31 marks texture entries (only those change refcounts)
        c.get(SP).i32load(4).i32load(12).i32(FX_SLOTS).add().tee(FE).i32load(4).set(FB);
        c.get(FE).i32(0).i32store(4);
        c.get(FB).eqz().br_if(stale);
        c.get(FB).i32(0x7fff0000 - 8 - 8 * SHADOW_ENTRIES).ge_u().br_if(stale);
        c.get(FB).i32load(0).tee(FE).eqz().br_if(stale);
        c.get(FE).i32(0x7fff0000 - SHADOW_BYTES).ge_u().br_if(stale);
        c.get(FE).i32load(0).eqz().br_if(stale); // (a state block records: the restore will not change the device)
        c.get(FB).i32load(4).tee(FV).i32(SHADOW_ENTRIES).gt_u().br_if(stale);
        c.i32(0).set(FX_OLD); // sawTex = 0
        c.i32(0).set(A2);
        const pEnd = c.block(); const pl = c.loop();
        c.get(A2).get(FV).ge_u().br_if(pEnd);
        c.get(FB).get(A2).i32(3).shl().add().tee(TEB).i32load(8).tee(KC).i32(0x7fffffff).and().i32(SHADOW_ENTRIES).lt_u();
        const ok = c.if_();
        c.get(KC).i32(0).lt_s(); const isT = c.if_(); c.i32(1).set(FX_OLD); c.end(); void isT;
        c.get(FE).get(KC).i32(0x7fffffff).and().i32(3).shl().add().tee(VP).get(KC).i32(31).shr_u().i32(1).xor().i32store(16);
        c.get(VP).get(TEB).i32load(12).i32store(20);
        c.end(); void ok;
        c.get(A2).i32(1).add().set(A2); c.br(pl);
        c.end(); c.end(); void pEnd;
        c.get(FX_OLD); const hadTex = c.if_(); c.i32(DEFER_QUEUE).i32(REFS_ANY | 0).i32store(4); c.end(); void hadTex;
        c.br(done);
      }
      c.end(); void end;
      c.get(SP).i32load(4).i32load(COMMIT_LIST).tee(FB).eqz().br_if(stale);
      c.get(FB).i32(0x7fff0000 - 4 * COMMIT_LIST_WORDS).ge_u().br_if(stale);
      c.get(FB).i32load(0).tee(FE).eqz().br_if(stale);
      c.get(FE).i32(0x7fff0000 - SHADOW_BYTES).ge_u().br_if(stale);
      c.get(FB).i32load(4).tee(FV).i32(SHADOW_ENTRIES).gt_u().br_if(stale); // (0xffffffff: any state)
      c.get(FB).i32load(COMMIT_EXT_OFF).i32(COMMIT_EXT_MAGIC).eq();
      const exactList = c.if_();
      { // Exact COMMIT_LIST (CMT2): entries list includes fvf/lightOn/xform if and only if touched by the pass;
        // footer at COMMIT_EXT_OFF holds exact texture bindings [texCount, (reg, fxEntryPtr)...]
        c.get(FB).i32load(COMMIT_EXT_OFF + 4).set(KC); // texCount (0..16 exact, 0xffffffff dynamic)
        c.i32(0).set(A2);
        const lpEnd = c.block(); const lp = c.loop();
        c.get(A2).get(FV).ge_u().br_if(lpEnd);
        c.get(FB).get(A2).i32(2).shl().add().i32load(8).tee(TEB).i32(SHADOW_ENTRIES).lt_u();
        const inRange = c.if_();
        // Skip forgetting SHADOW_TEX[0..15] when exact texture loop below will track them
        c.get(KC).i32(16).le_u().get(TEB).i32(SHADOW_TEX).sub().i32(16).lt_u().and().eqz();
        const doForget = c.if_(); c.get(FE).get(TEB).i32(3).shl().add().i32(0).i32store(16); c.end(); void doForget;
        c.end(); void inRange;
        c.get(A2).i32(1).add().set(A2); c.br(lp);
        c.end(); c.end(); void lpEnd;
        c.get(KC).eqz().br_if(done); // 0 textures touched: no REFS_ANY
        c.get(KC).i32(16).gt_u();
        const dynTex = c.if_(); c.i32(DEFER_QUEUE).i32(REFS_ANY | 0).i32store(4); c.br(done); c.end(); void dynTex;
        // 1..16 deterministic textures: read each new texture from FX_SHADOW and update SHADOW_TEX + REFS_SET
        const texFallback = c.block();
        c.i32(PROC_CONSTS).i32load(4).br_if(texFallback);
        c.get(FE).i32load(0).eqz().br_if(texFallback);
        c.i32(DEFER_QUEUE).i32load(8).br_if(texFallback);
        // Check if effect's FX_SHADOW is currently valid (mem[fxShadow] == this)
        c.i32(0).set(FX_OLD);
        c.get(SP).i32load(4).tee(VP).i32load(12).i32load(FX_SHADOW_PTR).tee(FX_SH);
        const hasFx = c.if_();
        c.get(FX_SH).i32(0x7fff0000 - FX_SHADOW_BYTES).lt_u();
        const inMem = c.if_();
        c.get(FX_SH).i32load(0).get(VP).eq();
        const owns = c.if_(); c.i32(1).set(FX_OLD); c.end(); void owns;
        c.end(); void inMem;
        c.end(); void hasFx;
        c.i32(0).set(P);
        const tlp = c.loop();
        c.get(FB).i32(COMMIT_EXT_OFF + 8).add().get(P).i32(3).shl().add().set(VP);
        c.get(VP).i32load(0).tee(WD).i32(16).ge_u().br_if(texFallback); // reg
        c.get(FE).get(WD).i32(SHADOW_TEX).add().i32(3).shl().add().i32(16).add().set(FX_SH); // &SHADOW_TEX[reg]
        c.get(VP).i32load(4).tee(WD); // fxEntryPtr (0 = literal NULL texture)
        const fromFx = c.if_();
        c.get(FX_OLD).eqz().br_if(texFallback);
        c.get(WD).i32load(0).tee(FX_W1).i32(1).and().eqz().br_if(texFallback);
        c.get(FX_W1).i32(~1).and().set(FX_W1);
        c.else_();
        c.i32(0).set(FX_W1);
        c.end(); void fromFx;
        c.get(FX_SH).i32load(0).eqz();
        const oldUnk = c.if_();
        c.i32(DEFER_QUEUE).i32(REFS_ANY | 0).i32store(4);
        c.get(FX_SH).i32(1).i32store(0); c.get(FX_SH).get(FX_W1).i32store(4);
        c.else_();
        c.get(FX_SH).i32load(4).get(FX_W1).ne();
        const texChg = c.if_();
        const afterRef = c.block();
        c.i32(DEFER_QUEUE).i32load(4).tee(FV).i32(REFS_SLOTS).le_u();
        const trackRef = c.if_();
        const rOv = c.block();
        emitRefsAdd(rOv, () => c.get(FX_SH).i32load(4), -1);
        emitRefsAdd(rOv, () => c.get(FX_W1), 1);
        c.i32(DEFER_QUEUE).get(FV).i32store(4);
        c.br(afterRef);
        c.end(); void rOv;
        c.i32(DEFER_QUEUE).i32(REFS_ANY | 0).i32store(4);
        c.end(); void trackRef;
        c.end(); void afterRef;
        c.get(FX_SH).i32(1).i32store(0); c.get(FX_SH).get(FX_W1).i32store(4);
        c.end(); void texChg;
        c.end(); void oldUnk;
        c.get(P).i32(1).add().tee(P).get(KC).lt_u().br_if(tlp);
        c.end(); void tlp;
        c.br(done);
        c.end(); void texFallback;
        // Fallback: forget all KC listed SHADOW_TEX entries and mark REFS_ANY
        c.i32(0).set(P);
        const flp = c.loop();
        c.get(FB).i32(COMMIT_EXT_OFF + 8).add().get(P).i32(3).shl().add().i32load(0).tee(WD).i32(16).lt_u();
        const fok = c.if_(); c.get(FE).get(WD).i32(SHADOW_TEX).add().i32(3).shl().add().i32(0).i32store(16); c.end(); void fok;
        c.get(P).i32(1).add().tee(P).get(KC).lt_u().br_if(flp);
        c.end(); void flp;
        c.i32(DEFER_QUEUE).i32(REFS_ANY | 0).i32store(4);
        c.br(done);
      }
      c.else_();
      { // Legacy commit list format (no CMT2 footer): forget listed entries + transforms + FVF + lights + REFS_ANY
        c.i32(0).set(A2);
        const lpEnd = c.block(); const lp = c.loop();
        c.get(A2).get(FV).ge_u().br_if(lpEnd);
        c.get(FB).get(A2).i32(2).shl().add().i32load(8).tee(TEB).i32(SHADOW_ENTRIES).lt_u();
        const inRange = c.if_(); c.get(FE).get(TEB).i32(3).shl().add().i32(0).i32store(16); c.end(); void inRange;
        c.get(A2).i32(1).add().set(A2); c.br(lp);
        c.end(); c.end(); void lpEnd;
        c.i32(SHADOW_XFORM).set(A2);
        const xl = c.loop();
        c.get(FE).get(A2).i32(3).shl().add().i32(0).i32store(16);
        c.get(A2).i32(1).add().tee(A2).i32(SHADOW_ENTRIES).lt_u().br_if(xl);
        c.end(); void xl;
        for (let i = SHADOW_FVF; i < SHADOW_LIGHTON + SHADOW_LIGHTS; i++) c.get(FE).i32(0).i32store(16 + 8 * i);
        c.i32(DEFER_QUEUE).i32(REFS_ANY | 0).i32store(4);
        c.br(done);
      }
      c.end(); void exactList;
      c.end(); void stale;
      c.i32(DEFER_QUEUE).i32(1).i32store(8);
      c.i32(DEFER_QUEUE).i32(REFS_ANY | 0).i32store(4);
      c.end(); void done;
    }
    c.end(); void states;
    c.get(TM).i32(DEFER_END).and();
    const clearCommit = c.if_(); // EndPass / End close the active pass: invalidate COMMIT_LIST until next BeginPass
    c.get(SP).i32load(4).i32(0).i32store(COMMIT_LIST);
    c.end(); void clearCommit;
    retOkN();
  };

  const emitRefBody = (c, isAddRef, R) => {
    const { A0, TM, N, P, FB, VP, notHandled, retRef } = R;
    c.get(A0).i32(0x7fff0000).ge_u().br_if(notHandled);
    c.get(A0).i32load(4).i32(COM_MARKER).ne().br_if(notHandled);
    c.i32(0).set(P); c.i32(0).set(FB);
    c.i32(DEFER_QUEUE).i32load(4).tee(TM);
    const pend = c.if_();
    c.get(TM).i32(REFS_SLOTS).gt_u().br_if(notHandled);
    c.i32(0).set(N);
    const found = c.block();
    const scan = c.loop();
    c.get(N).get(TM).ge_u().br_if(found);
    c.get(N).i32(REFS_ENTRY).mul().i32(REFS_SET).add().tee(VP).i32load(0).get(A0).eq();
    const hit = c.if_(); c.get(VP).i32load(4).set(P); c.get(VP).i32load(8).set(FB); c.br(found); c.end(); void hit;
    c.get(N).i32(1).add().set(N); c.br(scan);
    c.end(); void scan;
    c.end(); void found;
    c.end(); void pend;
    if (isAddRef) c.get(A0).i32load(COM_REFS).i32(1).add().set(TM);
    else c.get(A0).i32load(COM_REFS).i32(1).sub().tee(TM).get(FB).sub().i32(1).lt_s().br_if(notHandled);
    c.get(A0).get(TM).i32store(COM_REFS);
    c.i32(FAST_STATS).i32(FAST_STATS).i32load(4).i32(1).add().i32store(4);
    retRef();
  };

  // ---- fastApi(fid, state, idx) -> 1 if handled (registers/stack updated as a stdcall return), else 0
  let fastApiIdx;
  {
    const c = new Code();
    const [FID, STATE, IDX, SP, TEB, A0, A1, A2, TM, N, P, FB, FE, FV, WD, KC, VP, FX_SH, FX_OLD, FX_W1] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19];
    c.get(STATE).i32load(ST.GPR + 16).set(SP);
    c.get(STATE).i32load(ST.FS_BASE).set(TEB);
    c.get(SP).i32load(4).set(A0); c.get(SP).i32load(8).set(A1); c.get(SP).i32load(12).set(A2);
    // stdcall return helper: eax = value on stack, pop return address + argc*4
    const ret = (argc) => { c.i32store(ST.GPR); c.get(STATE).get(SP).i32load(0).i32store(ST.EIP); c.get(STATE).get(SP).i32(4 + 4 * argc).add().i32store(ST.GPR + 16); c.i32(1).return_(); };
    const retOk = (argc) => { c.get(STATE).i32(0); ret(argc); };
    const retOkN = () => { c.get(STATE).i32(0).i32store(ST.GPR); c.get(STATE).get(SP).i32load(0).i32store(ST.EIP); c.get(STATE).get(SP).i32(4).add().get(N).i32(2).shl().add().i32store(ST.GPR + 16); c.i32(1).return_(); };
    const notHandled = c.block();
    // a call re-executed after a parked wait carries a recorded result for its JavaScript handler
    c.get(STATE).i32load(ST.RESUMING).br_if(notHandled);
    const d3dx = c.block();
    const NF = Math.max(D3DX_FAST_LAST, FID_PARAM_DESC, FID_TICKCOUNT, FID_SURF_DESC, FID_SURF_LOCK, FID_SURF_UNLOCK, FID_GET_XFORM) + 1;
    const labels = new Array(NF);
    for (let i = NF - 1; i >= 0; i--) labels[i] = D3DX_FAST_IDS.has(i) ? d3dx : c.block();
    c.get(FID).br_table(labels, notHandled);
    for (let k = 0; k < NF; k++) {
      if (D3DX_FAST_IDS.has(k)) continue;
      c.end();
      switch (k) {
        case 0: c.br(notHandled); break;
        case 1: c.get(STATE).get(TEB).i32load(0x34); ret(0); break; // GetLastError
        case 2: c.get(TEB).get(A0).i32store(0x34); c.get(STATE).i32(0); ret(1); break; // SetLastError
        case 3: // TlsGetValue(i) i<64: last error = 0
          c.get(A0).i32(64).ge_u().br_if(notHandled);
          c.get(TEB).i32(0).i32store(0x34);
          c.get(STATE).get(TEB).get(A0).i32(2).shl().add().i32load(0xe10); ret(1); break;
        case 4: c.get(A0).i32(64).ge_u().br_if(notHandled); c.get(TEB).get(A0).i32(2).shl().add().get(A1).i32store(0xe10); c.get(STATE).i32(1); ret(2); break; // TlsSetValue
        case 5: { // EnterCriticalSection: owner == tid -> recursion; free -> take; else JS
          const own = c.block();
          c.get(A0).i32load(12).get(TEB).i32load(0x24).eq().br_if(own);
          c.get(A0).i32load(4).i32(-1).ne().br_if(notHandled);
          c.get(A0).i32(0).i32store(4); c.get(A0).i32(1).i32store(8); c.get(A0).get(TEB).i32load(0x24).i32store(12); c.get(STATE).i32(0); ret(1);
          c.end(); void own;
          c.get(A0).get(A0).i32load(8).i32(1).add().i32store(8); c.get(A0).get(A0).i32load(4).i32(1).add().i32store(4); c.get(STATE).i32(0); ret(1); break;
        }
        case 6: { // LeaveCriticalSection
          c.get(A0).get(A0).i32load(8).i32(1).sub().tee(TM).i32store(8);
          c.get(A0).get(A0).i32load(4).i32(1).sub().i32store(4);
          c.get(TM).i32(0).le_s(); const i = c.if_(); c.get(A0).i32(0).i32store(12); c.get(A0).i32(-1).i32store(4); c.get(A0).i32(0).i32store(8); c.end(); void i;
          c.get(STATE).i32(0); ret(1); break;
        }
        case 7: { // TryEnterCriticalSection
          const own = c.block(); const fail = c.block();
          c.get(A0).i32load(12).get(TEB).i32load(0x24).eq().br_if(own);
          c.get(A0).i32load(4).i32(-1).ne().br_if(fail);
          c.get(A0).i32(0).i32store(4); c.get(A0).i32(1).i32store(8); c.get(A0).get(TEB).i32load(0x24).i32store(12); c.get(STATE).i32(1); ret(1);
          c.end(); void fail; c.get(STATE).i32(0); ret(1);
          c.end(); void own;
          c.get(A0).get(A0).i32load(8).i32(1).add().i32store(8); c.get(A0).get(A0).i32load(4).i32(1).add().i32store(4); c.get(STATE).i32(1); ret(1); break;
        }
        case 8: c.get(A0).get(A0).i32load(0).i32(1).add().tee(TM).i32store(0); c.get(STATE).get(TM); ret(1); break;
        case 9: c.get(A0).get(A0).i32load(0).i32(1).sub().tee(TM).i32store(0); c.get(STATE).get(TM); ret(1); break;
        case 10: c.get(A0).i32load(0).set(TM); c.get(A0).get(A1).i32store(0); c.get(STATE).get(TM); ret(2); break;
        case 11: c.get(A0).i32load(0).set(TM); c.get(A0).get(TM).get(A1).add().i32store(0); c.get(STATE).get(TM); ret(2); break;
        case 12: { c.get(A0).i32load(0).set(TM); c.get(TM).get(A2).eq(); const i = c.if_(); c.get(A0).get(A1).i32store(0); c.end(); void i; c.get(STATE).get(TM); ret(3); break; }
        case 13: c.get(STATE).get(TEB).i32load(0x24); ret(0); break;
        case 14: c.get(STATE).get(TEB).i32load(0x20); ret(0); break;
        case 15: c.get(STATE).i32(PROC_CONSTS).i32load(0); ret(0); break;
        case FID_DEFER:
          emitDeferBody(c, { STATE, IDX, SP, TEB, A0, A1, A2, TM, N, P, FB, FE, FV, WD, KC, VP, FX_SH, FX_OLD, FX_W1, notHandled, retOk, retOkN });
          break;
        case 17: case 18: { // a mutex (memory.js MUTEX_HANDLES, kernel32.js Mutex: P = its state: owner, count, flags)
          c.get(A0).i32(MUTEX_HANDLE_END).ge_u().get(A0).i32(3).and().or().br_if(notHandled);
          c.get(A0).i32load(MUTEX_HANDLES).tee(P).eqz().br_if(notHandled);
          if (k === 17) { // WaitForSingleObject: owned by this thread -> recursion; free, no flag -> taken; else JavaScript
            c.get(P).i32load(0).tee(TM).get(TEB).i32load(0x24).eq();
            const own = c.if_(); c.get(P).get(P).i32load(4).i32(1).add().i32store(4); c.get(STATE).i32(0); ret(2); c.end(); void own;
            c.get(TM).get(P).i32load(8).or().br_if(notHandled);
            c.get(P).get(TEB).i32load(0x24).i32store(0); c.get(P).i32(1).i32store(4);
            c.get(STATE).i32(0); ret(2);
          } else { // ReleaseMutex by its owner: one level less; the last one, without a parked waiter; else JavaScript
            c.get(P).i32load(0).get(TEB).i32load(0x24).ne().br_if(notHandled);
            c.get(P).i32load(4).i32(1).sub().tee(TM).eqz().get(P).i32load(8).i32(0).ne().and().br_if(notHandled);
            c.get(P).get(TM).i32store(4);
            c.get(TM).eqz(); const last = c.if_(); c.get(P).i32(0).i32store(0); c.end(); void last;
            c.get(STATE).i32(1); ret(1);
          }
          break;
        }
        case FID_ADDREF: case FID_RELEASE:
          emitRefBody(c, k === FID_ADDREF, { A0, TM, N, P, FB, VP, notHandled, retRef: () => { c.get(STATE).get(TM).get(P).add(); ret(1); } });
          break;
        case 19: case FID_TICKCOUNT: // timeGetTime, GetTickCount: their JavaScript handlers' value (timer-res.js) from TICK_BASE
          c.get(STATE).call(k === 19 ? mmTimeIdx : tickCountIdx).f64c(TICK_BASE).f64add().i64trunc_sat_f64_s().wrap(); ret(0); break;
        case 20: { // QueryPerformanceCounter(p): the VM clock in 100 ns units (QueryPerformanceFrequency: 10 MHz)
          c.get(A0); const nz = c.if_(); c.get(A0).call(nowIdx).f64c(10000).f64mul().f64floor().i64trunc_sat_f64_s().i64store(0, 0); c.end(); void nz;
          c.get(STATE).i32(1); ret(1); break;
        }
        case FID_PARAM_DESC: { // GetParameterDesc(this, h, desc): a description the effect's cache holds (TM = the entry)
          c.get(A0).i32(0x7fff0000).ge_u().br_if(notHandled);
          c.get(A0).i32load(4).i32(COM_MARKER).ne().br_if(notHandled); // (a live Orthros object)
          c.get(A0).i32load(12).tee(FB).eqz().get(FB).i32(0x7fff0000 - FX_OWNER - 4).ge_u().or().br_if(notHandled);
          c.get(FB).i32load(FX_OWNER).get(A0).ne().br_if(notHandled); // (its own block, not a freed one)
          c.get(A1).get(FB).sub().tee(TM).i32(DEFER_HANDLE_BYTES).ge_u().get(TM).i32(3).and().or().br_if(notHandled);
          c.get(FB).i32(DEFER_HANDLE_BYTES).add().get(TM).i32(2).shr_u().i32(PARAM_DESC_SLOTS - 1).and().i32(PARAM_DESC_ENTRY).mul().add().tee(TM);
          c.i32load(0).get(A1).ne().br_if(notHandled);
          c.get(A2).eqz().get(A2).i32(0x7fff0000 - 64).ge_u().or().br_if(notHandled);
          c.get(A2).get(TM).i32(4).add().i32(PARAM_DESC_ENTRY - 4).memcopy();
          c.get(STATE).i32(0); ret(3); break;
        }
        case FID_SURF_DESC: { // GetDesc(this, desc): the surface's description, kept after its object (FB)
          c.get(A0).i32(0x7fff0000).ge_u().br_if(notHandled);
          c.get(A0).i32load(4).i32(COM_MARKER).ne().br_if(notHandled); // (a live Orthros object)
          c.get(A0).i32load(12).tee(FB).get(A0).i32(24).add().ne().br_if(notHandled); // (right after the object: a surface's)
          c.get(A1).eqz().get(A1).i32(0x7fff0000 - SURF_DESC_BYTES).ge_u().or().br_if(notHandled); // (null: JavaScript's error)
          c.get(A1).get(FB).i32(SURF_DESC_BYTES).memcopy();
          c.get(STATE).i32(0); ret(2); break;
        }
        case FID_SURF_LOCK: case FID_SURF_UNLOCK: { // LockRect(this, locked, rect, flags) / UnlockRect(this): FB = the lock entry
          c.get(A0).i32(0x7fff0000).ge_u().br_if(notHandled);
          c.get(A0).i32load(4).i32(COM_MARKER).ne().br_if(notHandled); // (a live Orthros object)
          c.get(A0).i32load(12).get(A0).i32(24).add().ne().br_if(notHandled); // (a surface's: its description right after it)
          c.get(A0).i32(24 + SURF_DESC_BYTES).add().set(FB);
          if (k === FID_SURF_LOCK) {
            c.get(FB).i32load(0).i32(LK_LOCKED | LK_ARMED).and().i32(LK_ARMED).ne().br_if(notHandled); // (armed, not locked)
            c.i32(DEFER_QUEUE).i32load(0).i32(DEFER_QUEUE).i32load(12).ne().br_if(notHandled); // (nothing queued but unlocks)
            c.get(A1).eqz().get(A1).i32(0x7fff0000 - 8).ge_u().or().br_if(notHandled); // (null: JavaScript's error)
            c.get(A2);
            const rect = c.if_();
            { // a rectangle inside the surface (others: JavaScript), FV = the offset of its first texel (block)
              c.get(A2).i32(0x7fff0000 - 16).ge_u().br_if(notHandled);
              c.get(A2).i32load(0).set(TM); c.get(A2).i32load(4).set(N); c.get(A2).i32load(8).set(P); c.get(A2).i32load(12).set(FE);
              c.get(TM).i32(0).lt_s().get(N).i32(0).lt_s().or().get(P).get(TM).le_s().or().get(FE).get(N).le_s().or();
              c.get(P).get(FB).i32load(12).gt_s().or().get(FE).get(FB).i32load(16).gt_s().or().br_if(notHandled);
              c.get(FB).get(TM).i32store(28); c.get(FB).get(N).i32store(32); c.get(FB).get(P).i32store(36); c.get(FB).get(FE).i32store(40);
              c.get(FB).i32load(20).tee(WD).i32(LK_BLOCKS).and();
              const blocks = c.if_();
              c.get(N).i32(2).shr_u().get(FB).i32load(8).mul().get(TM).i32(2).shr_u().get(WD).i32(0xff).and().mul().add().set(FV);
              c.else_();
              c.get(N).get(FB).i32load(8).mul().get(TM).get(WD).mul().add().set(FV);
              c.end(); void blocks;
            }
            c.else_();
            c.get(FB).i32(-1).i32store(28); c.i32(0).set(FV);
            c.end(); void rect;
            c.get(A1).get(FB).i32load(8).i32store(0);
            c.get(A1).get(FB).i32load(4).get(FV).add().i32store(4);
            c.get(FB).get(SP).i32load(16).i32store(24);
            c.get(FB).get(FB).i32load(0).i32(LK_LOCKED).or().i32store(0);
            c.get(STATE).i32(0); ret(4); break;
          }
          c.get(FB).i32load(0).tee(TM).i32(LK_LOCKED | LK_ARMED).and().i32(LK_LOCKED | LK_ARMED).ne().br_if(notHandled);
          c.get(TM).i32(LK_PEND).and().eqz();
          const queue = c.if_();
          { // the first unlock since the queue ran: the call queued (its record: the thunk, 1 argument, this)
            c.i32(DEFER_QUEUE).i32load(0).tee(N).i32(12).add().i32(DEFER_CAP).gt_u().br_if(notHandled); // (full: JavaScript drains)
            c.get(N).i32(DEFER_QUEUE + 16).add().tee(P).get(IDX).i32store(0);
            c.get(P).i32(1).i32store(4); c.get(P).get(A0).i32store(8);
            c.i32(DEFER_QUEUE).get(N).i32(12).add().i32store(0);
            c.i32(DEFER_QUEUE).i32(DEFER_QUEUE).i32load(12).i32(12).add().i32store(12);
            c.get(FB).i32(LK_NONE).i32store(44);
          }
          c.end(); void queue;
          c.get(FB).i32load(24).i32(0x10).and().eqz(); // (D3DLOCK_READONLY: nothing written)
          const wrote = c.if_();
          {
            const merged = c.block();
            c.get(FB).i32load(28).i32(-1).eq().get(FB).i32load(44).i32(-1).eq().or();
            const whole = c.if_(); c.get(FB).i32(-1).i32store(44); c.br(merged); c.end(); void whole;
            c.get(FB).i32load(44).i32(LK_NONE).eq();
            const first = c.if_(); for (let o = 0; o < 16; o += 4) c.get(FB).get(FB).i32load(28 + o).i32store(44 + o); c.br(merged); c.end(); void first;
            for (let o = 0; o < 16; o += 4) { // (the union: least left / top, greatest right / bottom)
              c.get(FB).get(FB).i32load(28 + o).get(FB).i32load(44 + o).get(FB).i32load(28 + o).get(FB).i32load(44 + o);
              if (o < 8) c.lt_s(); else c.gt_s();
              c.select().i32store(44 + o);
            }
            c.end(); void merged;
          }
          c.end(); void wrote;
          c.get(FB).get(TM).i32(~LK_LOCKED).and().i32(LK_PEND).or().i32store(0);
          c.get(STATE).i32(0); ret(1); break;
        }
        case FID_GET_XFORM: { // GetTransform(this, state, pMatrix): read SHADOW_XFORM directly without draining DEFER_QUEUE
          c.get(A0).i32(0x7fff0000).ge_u().br_if(notHandled);
          c.get(A0).i32load(4).i32(COM_MARKER).ne().br_if(notHandled);
          c.get(A0).i32load(12).tee(FB).eqz().br_if(notHandled);
          c.get(FB).i32(0x7fff0000 - SHADOW_BYTES).ge_u().br_if(notHandled);
          c.get(FB).i32load(SHADOW_OWNER).get(A0).ne().br_if(notHandled);
          c.get(FB).i32load(0).eqz().br_if(notHandled); // (recording state block or filter off)
          c.i32(DEFER_QUEUE).i32load(8).br_if(notHandled); // (queued call may have changed unshadowed states)
          c.get(A2).eqz().get(A2).i32(0x7fff0000 - 64).ge_u().or().br_if(notHandled);
          // slot = xformSlot(A1) in 0..13 (D3DTS 2..3, 16..23, 256..259)
          c.get(A1).i32(2).sub().i32(2).lt_u();
          const v = c.if_(); c.get(A1).i32(2).sub().set(TEB); c.else_();
          c.get(A1).i32(16).sub().i32(8).lt_u();
          const t = c.if_(); c.get(A1).i32(14).sub().set(TEB); c.else_();
          c.get(A1).i32(256).sub().i32(4).lt_u().eqz().br_if(notHandled);
          c.get(A1).i32(246).sub().set(TEB);
          c.end(); c.end(); void v; void t;
          c.get(FB).get(TEB).i32(XFORM_WORDS).mul().i32(SHADOW_XFORM).add().i32(3).shl().add().i32(16).add().set(FE);
          // Verify all 16 entries are known before writing to A2 (NaN or unset slots fall back to JS cleanly)
          c.i32(0).set(N);
          const chk = c.loop();
          c.get(FE).get(N).i32(3).shl().add().i32load(0).eqz().br_if(notHandled);
          c.get(N).i32(1).add().tee(N).i32(XFORM_WORDS).lt_u().br_if(chk);
          c.end(); void chk;
          c.i32(0).set(N);
          const cp = c.loop();
          c.get(A2).get(N).i32(2).shl().add().get(FE).get(N).i32(3).shl().add().i32load(4).i32store(0);
          c.get(N).i32(1).add().tee(N).i32(XFORM_WORDS).lt_u().br_if(cp);
          c.end(); void cp;
          c.get(STATE).i32(0); ret(3); break;
        }
        default: c.br(notHandled); break;
      }
    }
    c.end(); // d3dx
    c.get(FID).get(STATE).get(SP).call(fastD3dxIdx).return_();
    c.end(); // notHandled
    c.i32(0);
    fastApiIdx = m.func([T.i32, T.i32, T.i32], [T.i32], Array(17).fill(T.i32), c, 'fastApi');
    m.exportFunc('fastApi', fastApiIdx);
  }

  // ---- Direct-chained fast-API thunks (REGION_PARAMS -> REGION_RESULTS): keep guest registers in WASM locals
  // across fast API calls (avoiding register spill/reload and trips through run()).
  const countChains = opts.countChains !== false;
  const tailCalls = opts.tailCalls ?? supportsReturnCall();
  const P_IDX = 0, P_STATE = 1, P_EAX = 2, P_ESP = 6, P_ICOUNT = 15;
  const emitSpillAll = (c) => {
    for (let i = 0; i < REGION_ARG_OFFSETS.length; i++) c.get(P_STATE).get(2 + i).i32store(REGION_ARG_OFFSETS[i]);
  };
  const emitReturnChain = (c, TGT, HOME, ENTRY) => {
    const noChain = c.block();
    if (!tailCalls) {
      c.br(noChain);
    } else {
      c.get(P_ICOUNT).i32(0).le_s().br_if(noChain);
      c.get(TGT).i32(1).sub().i32(THUNK_END - 1).ge_u().br_if(noChain);
      c.get(TGT).get(P_STATE).i32load(ST.STOP_AT).eq().br_if(noChain);
      const found = c.block();
      c.get(TGT).i32(0x9e3779b1 | 0).mul().i32(32 - JIT_HASH_BITS).shr_u().set(HOME);
      for (let p = 0; p < HASH_PROBES; p++) {
        c.get(HOME); if (p) c.i32(p).add().i32((1 << JIT_HASH_BITS) - 1).and();
        c.i32(HASH_ENTRY).mul().tee(ENTRY);
        c.i32load(JIT_HASH_BASE).get(TGT).eq();
        if (p === 0) c.hint(true);
        c.br_if(found);
      }
      c.br(noChain);
      c.end(); // found
      c.get(P_STATE).get(TGT).i32store(ST.EIP);
      if (countChains) c.get(P_STATE).get(P_STATE).i32load(ST.TRANSITIONS).i32(1).add().i32store(ST.TRANSITIONS);
      c.get(ENTRY).i32load(JIT_HASH_BASE + 8);
      for (let i = 1; i < 16; i++) c.get(i);
      c.get(ENTRY).i32load(JIT_HASH_BASE + 4).return_call_indirect(regionType, 0);
    }
    c.end(); // noChain
    emitSpillAll(c);
    c.get(TGT).eqz();
    const zt = c.if_();
    c.get(P_STATE).i32(0).i32store(ST.EIP);
    c.get(P_STATE);
    c.get(P_STATE).i32load(ST.STOP_AT).eqz();
    const zh = c.if_(T.i32); c.i32(EXIT.HALT); c.else_(); c.i32(EXIT_TRANSLATE); c.end(); void zh;
    c.i32store(ST.EXIT);
    c.i32(0).return_();
    c.end(); void zt;
    c.get(TGT).return_();
  };
  const emitFtFallback = (c) => {
    emitSpillAll(c);
    c.get(P_STATE).get(P_IDX).i32(THUNK_SIZE).mul().i32(THUNK_BASE).add().i32store(ST.EIP);
    c.get(P_STATE).i32(EXIT.THUNK).i32store(ST.EXIT);
    c.get(P_STATE).get(P_IDX).i32store(ST.EXIT_ARG);
    c.i32(0);
  };
  { // ftDefer
    const c = new Code();
    const [TEB, A0, A1, A2, TM, N, P, FB, FE, FV, WD, KC, VP, FX_SH, FX_OLD, FX_W1, TGT, HOME, ENTRY] = Array.from({ length: 19 }, (_, i) => 16 + i);
    const notHandled = c.block();
    const chainRet = c.block();
    c.get(P_STATE).i32load(ST.RESUMING).br_if(notHandled);
    c.get(P_ESP).i32load(4).set(A0); c.get(P_ESP).i32load(8).set(A1); c.get(P_ESP).i32load(12).set(A2);
    emitDeferBody(c, {
      STATE: P_STATE, IDX: P_IDX, SP: P_ESP, TEB, A0, A1, A2, TM, N, P, FB, FE, FV, WD, KC, VP, FX_SH, FX_OLD, FX_W1, notHandled,
      retOk: (argc) => { c.get(P_ESP).i32load(0).set(TGT); c.i32(0).set(P_EAX); c.get(P_ESP).i32(4 + 4 * argc).add().set(P_ESP); c.br(chainRet); },
      retOkN: () => { c.get(P_ESP).i32load(0).set(TGT); c.i32(0).set(P_EAX); c.get(P_ESP).i32(4).add().get(N).i32(2).shl().add().set(P_ESP); c.br(chainRet); },
    });
    c.end(); // chainRet
    emitReturnChain(c, TGT, HOME, ENTRY);
    c.end(); // notHandled
    emitFtFallback(c);
    m.exportFunc('ftDefer', m.func(REGION_PARAMS, REGION_RESULTS, Array(19).fill(T.i32), c, 'ftDefer'));
  }
  for (const [name, isAddRef] of [['ftAddRef', true], ['ftRelease', false]]) {
    const c = new Code();
    const [A0, TM, N, P, FB, VP, TGT] = [16, 17, 18, 19, 20, 21, 22];
    const notHandled = c.block();
    const chainRet = c.block();
    c.get(P_STATE).i32load(ST.RESUMING).br_if(notHandled);
    c.get(P_ESP).i32load(4).set(A0);
    emitRefBody(c, isAddRef, {
      A0, TM, N, P, FB, VP, notHandled,
      retRef: () => { c.get(TM).get(P).add().set(P_EAX); c.get(P_ESP).i32load(0).set(TGT); c.get(P_ESP).i32(8).add().set(P_ESP); c.br(chainRet); },
    });
    c.end(); // chainRet
    emitReturnChain(c, TGT, TM, N);
    c.end(); // notHandled
    emitFtFallback(c);
    m.exportFunc(name, m.func(REGION_PARAMS, REGION_RESULTS, Array(7).fill(T.i32), c, name));
  }
  { // ftOther (D3DX*, GetParameterDesc, GetTransform, timers, sync, surface desc/lock)
    const c = new Code();
    const [FID, TGT, HOME, ENTRY] = [16, 17, 18, 19];
    const notHandled = c.block();
    c.get(P_IDX).i32load8u(FAST_TABLE).tee(FID).eqz().br_if(notHandled);
    c.get(P_STATE).get(P_ESP).i32store(ST.GPR + 16);
    c.get(FID).get(P_STATE).get(P_IDX).call(fastApiIdx).eqz().br_if(notHandled);
    c.get(P_STATE).i32load(ST.GPR).set(P_EAX);
    c.get(P_STATE).i32load(ST.GPR + 16).set(P_ESP);
    c.get(P_STATE).i32load(ST.EIP).set(TGT);
    emitReturnChain(c, TGT, HOME, ENTRY);
    c.end(); // notHandled
    emitFtFallback(c);
    m.exportFunc('ftOther', m.func(REGION_PARAMS, REGION_RESULTS, Array(4).fill(T.i32), c, 'ftOther'));
  }

  // ---- run(eip, state / 4) -> exit code (the state block's word index: a small integer for the JS caller)
  {
    const c = new Code();
    const [EIP, STATE, STOP, E, IDX, PROBE] = [0, 1, 2, 3, 4, 5];
    c.get(STATE).i32(2).shl().set(STATE);
    // EIP from the state block (the first parameter is unused: an address from 0x40000000 up is not a small integer
    // for the JavaScript caller, and passing it allocated a number at every entry)
    c.get(STATE).i32load(ST.EIP).set(EIP);
    c.get(STATE).i32load(ST.STOP_AT).set(STOP);
    const L = c.loop();
    // stopAt
    c.get(EIP).get(STOP).eq(); const i0 = c.if_(); c.get(STATE).get(EIP).i32store(ST.EIP); c.get(STATE).i32(EXIT.HALT).i32store(ST.EXIT); c.i32(EXIT.HALT).return_(); c.end(); void i0;
    // thunk region: fast path or exit
    c.get(EIP).i32(THUNK_BASE).sub().i32(THUNK_END - THUNK_BASE).lt_u(); const i1 = c.if_();
    c.get(EIP).i32(THUNK_BASE).sub().i32(THUNK_SIZE).div_u().set(IDX);
    c.get(IDX).i32load8u(FAST_TABLE).tee(E);
    const fast = c.if_();
    c.get(E).get(STATE).get(IDX).call(fastApiIdx);
    const handled = c.if_();
    if (opts.profile) {
      c.get(E).i32(2).shl().get(E).i32(2).shl().i32load(FAST_PROF).i32(1).add().i32store(FAST_PROF);
      c.i32(0).i32load(FAST_PROF_RING_CNT).tee(PROBE).i32(1023).and().i32(2).shl().get(STATE).i32load(ST.EIP).i32store(FAST_PROF_RING);
      c.i32(0).get(PROBE).i32(1).add().i32store(FAST_PROF_RING_CNT);
    }
    c.get(STATE).i32load(ST.EIP).set(EIP); c.br(L); c.end(); void handled;
    c.end(); void fast;
    c.get(STATE).get(EIP).i32store(ST.EIP); c.get(STATE).i32(EXIT.THUNK).i32store(ST.EXIT);
    c.get(STATE).get(IDX).i32store(ST.EXIT_ARG); c.i32(EXIT.THUNK).return_(); c.end(); void i1;
    // budget
    c.get(STATE).i32load(ST.ICOUNT).i32(0).le_s(); const i2 = c.if_(); c.get(STATE).get(EIP).i32store(ST.EIP); c.get(STATE).i32(EXIT.TIMESLICE).i32store(ST.EXIT); c.i32(EXIT.TIMESLICE).return_(); c.end(); void i2;
    // hash lookup with unrolled linear probing (EIP 0, the key of the empty entries, always misses: see Jit.run)
    const found = c.block();
    const miss = c.block();
    c.get(EIP).eqz().br_if(miss);
    c.get(EIP).i32(0x9e3779b1 | 0).mul().i32(32 - JIT_HASH_BITS).shr_u().set(IDX);
    for (let p = 0; p < HASH_PROBES; p++) {
      c.get(IDX); if (p) c.i32(p).add().i32((1 << JIT_HASH_BITS) - 1).and();
      c.i32(HASH_ENTRY).mul().i32(JIT_HASH_BASE).add().tee(E);
      c.i32load(0).get(EIP).eq();
      if (p === 0) c.hint(true);
      c.br_if(found);
    }
    c.end(); // miss
    c.get(STATE).get(EIP).i32store(ST.EIP); c.get(STATE).i32(EXIT_TRANSLATE).i32store(ST.EXIT); c.i32(EXIT_TRANSLATE).return_();
    c.end(); // found
    // call region: (block, state, registers/flags from the state block) via table[fnIdx]; ST.EIP = the
    // entry (a region specialized for another x87 mode leaves from its entry)
    c.get(STATE).get(EIP).i32store(ST.EIP);
    c.get(E).i32load(8).get(STATE);
    for (const off of REGION_ARG_OFFSETS) c.get(STATE).i32load(off);
    c.get(E).i32load(4).call_indirect(regionType, 0).tee(EIP);
    c.eqz(); const i3 = c.if_(); c.get(STATE).i32load(ST.EXIT).return_(); c.end(); void i3;
    c.br(L);
    c.end(); // loop
    c.i32(0);
    const idx = m.func([T.i32, T.i32], [T.i32], [T.i32, T.i32, T.i32, T.i32], c, 'run');
    m.exportFunc('run', idx);
  }

  // ---- chain: see chainStubCode
  {
    const idx = m.func(REGION_PARAMS, REGION_RESULTS, [T.i32, T.i32], chainStubCode(regionType, countChains, tailCalls), 'chain');
    m.exportFunc('chain', idx);
  }
  return m.build();
}
