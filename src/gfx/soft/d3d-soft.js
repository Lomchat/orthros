// Direct3D 8/9 Software Rendering Backend in WebAssembly SIMD + Multi-threading (src/gfx/soft/).
// Drop-in replacement for WebGLDevice (src/gfx/d3d8-webgl.js) when the host GPU is software
// (SwiftShader/llvmpipe) or absent, or forced via ORTHROS_SOFT_RENDER=1.
// Zero WebGL dependency: presents directly via OffscreenCanvas 2D / ImageBitmap.
import { FMT, FLOAT_FORMATS, surfacePitch, texChannels } from '../../win32/d3d8.js';
import { fvfLayout, declLayout, RS, TSS, TOP, TA, TS_WORLD, TS_VIEW, TS_PROJECTION, TS_TEXTURE0, MAX_STAGES, MAX_LIGHTS } from '../d3d8-shaders.js';
import { instanceCount, streamDivisor } from '../d3d9-shaders.js';
import { ffKeyRegenerable, programRecipe, codeFromText } from '../program-id.js';
import { SoftArena, PASS, RT_FMT, TILE_SHIFT, LUT_GAMMA, MIN_PAGES } from './arena.js';
import { SoftResources, isDxt } from './textures.js';
import { compileFFVertexShader, compileShaderVertexShader, OUT_VERT_BYTES, FFU, SHU } from './compiler-vs.js';
import { buildGeometryModule, DRAW_PS, SP } from './geometry.js';
import { compilePsPipeline, extractUniformCmpRegs, getPsUsedSamplers } from './compiler-ps.js';
import { TilePool, SoftThreadTuner, defaultSoftThreads, defaultMaxSoftThreads } from './pool.js';

const SAMP = { ADDRESSU: 1, ADDRESSV: 2, ADDRESSW: 3, BORDERCOLOR: 4, MAGFILTER: 5, MINFILTER: 6, MIPFILTER: 7, MIPMAPLODBIAS: 8, MAXMIPLEVEL: 9, MAXANISOTROPY: 10, SRGBTEXTURE: 11 };
const SAMP_TO_TSS = { [SAMP.ADDRESSU]: TSS.ADDRESSU, [SAMP.ADDRESSV]: TSS.ADDRESSV, [SAMP.ADDRESSW]: TSS.ADDRESSW, [SAMP.BORDERCOLOR]: TSS.BORDERCOLOR, [SAMP.MAGFILTER]: TSS.MAGFILTER, [SAMP.MINFILTER]: TSS.MINFILTER, [SAMP.MIPFILTER]: TSS.MIPFILTER, [SAMP.MIPMAPLODBIAS]: TSS.MIPMAPLODBIAS, [SAMP.MAXMIPLEVEL]: TSS.MAXMIPLEVEL, [SAMP.MAXANISOTROPY]: TSS.MAXANISOTROPY };
const RS9 = { SCISSORTESTENABLE: 174, SLOPESCALEDEPTHBIAS: 175, TWOSIDEDSTENCILMODE: 185, CCW_STENCILFAIL: 186, CCW_STENCILZFAIL: 187, CCW_STENCILPASS: 188, CCW_STENCILFUNC: 189, BLENDFACTOR: 193, SRGBWRITEENABLE: 194, DEPTHBIAS: 195, SEPARATEALPHABLENDENABLE: 206, SRCBLENDALPHA: 207, DESTBLENDALPHA: 208, BLENDOPALPHA: 209 };

/** Binning time after which idle helpers are given the pass so far (kickIdleHelpers). */
const EARLY_PASS_MS = 2;

const IDENTITY = Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const f32Tmp = new Float32Array(1), u32Tmp = new Uint32Array(f32Tmp.buffer);
const asFloat = (v) => { u32Tmp[0] = v >>> 0; return f32Tmp[0]; };
const floatBits = (v) => { f32Tmp[0] = v; return u32Tmp[0] | 0; };
const argbToRgbaU32 = (c) => ((((c >> 16) & 0xff) | (((c >> 8) & 0xff) << 8) | ((c & 0xff) << 16) | (((c >>> 24) & 0xff) << 24)) >>> 0);

/** Multiply two column-major 4x4 matrices: out = a * b (matching GLSL mat4 * mat4: col j of out = a * col j of b). */
function mulMat4(a, b, out) {
  for (let c = 0; c < 4; c++) {
    const b0 = b[c * 4], b1 = b[c * 4 + 1], b2 = b[c * 4 + 2], b3 = b[c * 4 + 3];
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] = a[r] * b0 + a[4 + r] * b1 + a[8 + r] * b2 + a[12 + r] * b3;
    }
  }
}

/** Compute inverse-transpose of upper-left 3x3 of column-major mat4 `m` into 3 column vec4s (48 bytes). */
function normalMat3(m, out, invTrans) {
  const m00 = m[0], m10 = m[1], m20 = m[2];
  const m01 = m[4], m11 = m[5], m21 = m[6];
  const m02 = m[8], m12 = m[9], m22 = m[10];
  if (!invTrans) {
    out[0] = m00; out[1] = m10; out[2] = m20; out[3] = 0;
    out[4] = m01; out[5] = m11; out[6] = m21; out[7] = 0;
    out[8] = m02; out[9] = m12; out[10] = m22; out[11] = 0;
    return;
  }
  const c00 = m11 * m22 - m21 * m12, c10 = -(m01 * m22 - m21 * m02), c20 = m01 * m12 - m11 * m02;
  const c01 = -(m10 * m22 - m20 * m12), c11 = m00 * m22 - m20 * m02, c21 = -(m00 * m12 - m10 * m02);
  const c02 = m10 * m21 - m20 * m11, c12 = -(m00 * m21 - m20 * m01), c22 = m00 * m11 - m10 * m01;
  const det = m00 * c00 + m10 * c10 + m20 * c20;
  if (Math.abs(det) < 1e-12) { normalMat3(m, out, false); return; }
  const inv = 1 / det;
  // Cofactor matrix IS transpose(adjugate) = det * inverse-transpose! Store column-major!
  out[0] = c00 * inv; out[1] = c10 * inv; out[2] = c20 * inv; out[3] = 0;
  out[4] = c01 * inv; out[5] = c11 * inv; out[6] = c21 * inv; out[7] = 0;
  out[8] = c02 * inv; out[9] = c12 * inv; out[10] = c22 * inv; out[11] = 0;
}

/** Classify D3D blend state into our 8 fast integer SIMD specializations (0..7) or generic (8). */
function classifyBlend(blendOn, src, dst, op, sep, srcA, dstA, opA) {
  if (!blendOn) return 0;
  if (src === 12) { src = 5; dst = 6; } else if (src === 13) { src = 6; dst = 5; }
  if (sep && (srcA !== src || dstA !== dst || opA !== op)) return 8;
  if (op !== 1) return 8;
  if (src === 5 && dst === 6) return 1; // SRC_ALPHA / INV_SRC_ALPHA
  if (src === 2 && dst === 2) return 2; // ONE / ONE
  if (src === 5 && dst === 2) return 3; // SRC_ALPHA / ONE
  if (src === 1 && dst === 3) return 4; // ZERO / SRC_COLOR
  if (src === 9 && dst === 1) return 5; // DST_COLOR / ZERO
  if (src === 2 && dst === 4) return 6; // ONE / INV_SRC_COLOR (screen blend — all bloom passes!)
  if (src === 10 && dst === 2) return 7; // INV_DEST_COLOR / ONE (screen blend)
  if (src === 7 && dst === 8) return 9; // DESTALPHA / INVDESTALPHA (BFME1 water bump reflection!)
  return 8;
}

const INT_FF_OPS = new Set([1, 2, 3, 4, 5, 6, 7, 10, 11, 12, 13, 14, 16]); // DISABLE..ADDSMOOTH + BLEND*ALPHA
const INT_FF_ARGS = new Set([0, 1, 2, 3]); // DIFFUSE, CURRENT, TEXTURE, TFACTOR

/**
 * A module key's string from the numbers it is made of. A draw whose state changed pushes those numbers (every one the
 * string is made of), and the string built the first time for them is returned: building it at each such draw and
 * hashing it in the cache's Map cost more than the rest of the state's resolution.
 */
class KeyMemo {
  constructor() { this.w = new Int32Array(256); this.n = 0; this.h = 0; this.map = new Map(); this.names = new Map(); }
  start() { this.n = 0; this.h = 0x811c9dc5 | 0; }
  push(v) {
    if (this.n === this.w.length) { const w = new Int32Array(2 * this.n); w.set(this.w); this.w = w; } // (any number of lights)
    this.w[this.n++] = v; this.h = Math.imul(this.h ^ v, 0x01000193);
  }
  /** a string that is part of the key (shader hash, layout), as a number */
  name(s) { let id = this.names.get(s); if (id === undefined) this.names.set(s, (id = this.names.size)); this.push(id); }
  /** the string of the numbers pushed, or undefined: then `add` it */
  find() {
    for (let e = this.map.get(this.h); e; e = e.next) {
      if (e.words.length !== this.n) continue;
      let i = 0;
      while (i < this.n && e.words[i] === this.w[i]) i++;
      if (i === this.n) return e.key;
    }
    return undefined;
  }
  add(key) {
    if (this.map.size >= 4096) this.map.clear();
    this.map.set(this.h, { words: this.w.slice(0, this.n), key, next: this.map.get(this.h) ?? null });
    return key;
  }
}

/** Hash a Uint32Array of shader bytecode tokens into a compact string key (cached on the array). */
function hashCode(code) {
  if (code._softHash) return code._softHash;
  let h1 = 0x811c9dc5, h2 = 0x9e3779b9;
  for (let i = 0; i < code.length; i++) {
    const w = code[i] >>> 0;
    h1 = Math.imul(h1 ^ w, 0x01000193);
    h2 = Math.imul(h2 ^ (w + i), 0x85ebca6b);
  }
  return (code._softHash = `${(h1 >>> 0).toString(36)}.${(h2 >>> 0).toString(36)}.${code.length}`);
}

export class SoftDevice {
  /**
   * @param {SoftArena} arena
   * @param {TilePool} pool
   * @param {any} geomExports
   * @param {any} dev
   * @param {{ canvas?: OffscreenCanvas|null, ctx2d?: any, log?: (m: string) => void }} [opts]
   */
  constructor(arena, pool, geomExports, dev, opts = {}) {
    this.arena = arena;
    this.pool = pool;
    this.geom = geomExports;
    this.dev = dev;
    this.mem = dev.proc.mem;
    this.canvas = opts.canvas ?? null;
    this.ctx2d = opts.ctx2d ?? null;
    this.dump = opts.dump ?? null;
    this.captureAt = 0;
    this.captureDraws = false;
    this.countFrames = 0;
    this.log = opts.log ?? (() => {});
    this.owner = opts.owner ?? { open: null, inFlight: null };
    this.devices = opts.devices ?? null;
    this.res = new SoftResources(arena, this.mem, this.log, {
      pool,
      maxEvictedBytes: opts.maxEvictedBytes,
      waitInFlight: () => this.waitInFlight(),
      flushPass: () => this.flushPass(false, true),
      getProtectedTexIds: () => {
        if (!this.pass.usedTextures.size && !this.inFlightTextures.size) return null;
        if (!this.inFlightTextures.size) return this.pass.usedTextures;
        if (!this.pass.usedTextures.size) return this.inFlightTextures;
        const s = new Set(this.pass.usedTextures);
        for (const id of this.inFlightTextures) s.add(id);
        return s;
      },
    });
    this.stats = {
      draws: 0, tris: 0, passes: 0, programs: 0, vsCompiled: 0, psCompiled: 0,
      compileMs: 0, frontendMs: 0, rasterMs: 0, presentMs: 0,
      uploads: 0, readbacks: 0, blits: 0, errors: 0,
    };
    this.frame = 0;
    this.frameDraws = 0;
    this.fvfCache = new Map();
    this.vsCache = opts.vsCache ?? new Map();
    this.psCache = opts.psCache ?? new Map();
    this.precompiledVs = opts.precompiledVs ?? null;
    this.precompiledPs = opts.precompiledPs ?? null;
    this.programCache = opts.programCache ?? null;
    this.enqueuePredict = opts.enqueuePredict ?? null;
    this.ownsCaches = !opts.vsCache;
    this.gammaActive = false;
    this.imgData = null;
    this.imgBuf = null;

    // Persistent tiny scratch allocations in WASM heap (reused every draw, zero Frame Arena churn)
    this.scratchStreamPtrs = arena.malloc(128);
    this.scratchStreamStrides = arena.malloc(128);
    this.scratchScanOut = arena.malloc(64);
    this.scratchSetupParams = arena.malloc(256);
    this.scratchArenaCursor = arena.malloc(64);
    this.scratchClipBuf = arena.malloc(32768);
    this.scratchUniformVS = arena.malloc(SHU.BYTES);
    this.scratchUpVB = { ptr: 0, len: 0 };
    this.scratchUpIB = { ptr: 0, len: 0 };
    this.scratchRemap = { ptr: 0, len: 0 };
    this.scratchVerts = { ptr: 0, len: 0 };
    this.tmpM1 = new Float32Array(16);
    this.tmpM2 = new Float32Array(16);
    this.tmpN3 = new Float32Array(12);
    this._ptrs16 = new Int32Array(16);
    this._strides16 = new Int32Array(16);
    this._stageDescs = new Array(16).fill(null);
    this._stages = Array.from({ length: 16 }, () => ({
      colorOp: 1, colorArg1: 2, colorArg2: 1, colorArg0: 1,
      alphaOp: 1, alphaArg1: 2, alphaArg2: 1, alphaArg0: 1,
      resultTemp: false, cube: false, volume: false, projected: false,
      bound: false, ch: 4, fl: false, tex: null, texPtr: 0, tci: 0, ttff: 0,
    }));
    this._drawInfo = { indexed: false, isUP: false, idxPtr: 0, idxIs32: false, startIdx: 0, baseVertex: 0, streamPtrs: this._ptrs16, streamStrides: this._strides16, vertCountDirect: 0 };
    // Dual-pass multiplicative terrain fusion queue (e.g. BFME1 Pass 1 opaque ps_1_1 + Pass 2 DESTCOLOR*SRC FF)
    this.p1Queue = [];
    this.p1Pool = [];
    this.p1MatchIdx = 0;
    this.p1Draining = false;
    this.fusedDraws = 0;

    // Active Deferred Tile Pass state
    this.pass = {
      open: false,
      target: null,
      depth: null,
      tileCols: 0,
      tileRows: 0,
      totalTiles: 0,
      binHeadsPtr: 0,
      binTailsPtr: 0,
      tileActivePtr: 0,
      clearFlags: 0,
      clearColor: 0,
      clearR: 0, clearG: 0, clearB: 0, clearA: 0,
      clearZ: 1.0,
      clearStencil: 0,
      hasDraws: false,
      usedTextures: new Set(),
      usedDepth: false,
      wroteDepth: false,
      usedStencil: false,
      wroteStencil: false,
    };
    this.lastDrawPsKey = '';
    this.lastDrawPsPtr = 0;
    this.lastResolvedInfo = null;
    /** what the last resolved draw's state was (resolveDrawPipelines): versions, shaders, textures 0..3 */
    this.sig = new Float64Array(15);
    this.vsKeys = new KeyMemo(); this.psKeys = new KeyMemo();
    this.inFlightTextures = new Set();
    this._drawProtect = new Set();
    this.warned = new Set();
    this.objIds = new WeakMap();
    this.nextObjId = 1;
    this.reset(dev);
  }

  // ---- Wait for any async in-flight tile pass (Thread 0 steals remaining tiles, zero busy-wait!)
  waitInFlight() {
    if (!this.pool.passInFlight) return;
    const t0 = performance.now();
    this.pool.waitPass();
    this.inFlightTextures.clear();
    if (this.owner.inFlight && this.owner.inFlight !== this) this.owner.inFlight.inFlightTextures.clear();
    this.owner.inFlight = null;
    this.stats.rasterMs += performance.now() - t0;
  }

  /** Log an unsupported or unimplemented D3D feature once per device so nothing is silently ignored. */
  warnOnce(key, msg) {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    this.log(`d3d-soft: unsupported feature: ${msg}`);
  }

  p1QueueUsesTex(tid) {
    for (let i = this.p1MatchIdx; i < this.p1Queue.length; i++) {
      if (this.p1Queue[i].texIds.includes(tid)) return true;
    }
    return false;
  }

  // ---- Replayer.attach() wraps prototype glTexture / glBuffer for shared fence acks!
  glTexture(t, protectIds = null) {
    if (this.p1Queue.length && !this.p1Draining && t.levelsClean !== true && this.p1QueueUsesTex(t.id)) this.drainP1Queue();
    if (t.texJob) t.settleJobs();
    if (this.pool.passInFlight && t.levelsClean !== true && this.inFlightTextures.has(t.id)) this.waitInFlight();
    return this.res.ensureTexture(t, protectIds);
  }
  glBuffer(b, kind) { void kind; return this.res.ensureBuffer(b); }

  // ---- D3D State readers (exact same defaults as WebGLDevice!)
  rs(s, d = 0) { return this.dev.rs?.get(s) ?? d; }
  rsF(s) { return asFloat(this.dev.rs?.get(s) ?? 0); }
  tss(st, t, d = 0) { return this.dev.tss?.[st]?.get(t) ?? d; }
  samp(i, type, d = 0) {
    if (this.dev.api9) return this.dev.samplers?.[i]?.get(type) ?? d;
    const t = SAMP_TO_TSS[type];
    return t !== undefined ? this.tss(i, t, d) : d;
  }
  comImpl(ptr) { return ptr ? this.dev.com?.implAt?.(ptr) ?? null : null; }
  objId(o) { if (!o) return 0; let id = this.objIds.get(o); if (!id) this.objIds.set(o, (id = this.nextObjId++)); return id; }
  fvf(f) { let l = this.fvfCache.get(f); if (!l) { l = fvfLayout(f); this.fvfCache.set(f, l); } return l; }
  vertexCount(type, count) { return type === 1 ? count : type === 2 ? count * 2 : type === 3 ? count + 1 : type === 4 ? count * 3 : count + 2; }

  currentLayout() {
    const dev = this.dev;
    if (dev.api9) {
      const layout = dev.vertexDecl?.layout ?? this.fvf(dev.fvf);
      return { layout, code: dev.vsObj ? dev.vsObj.code : null, shader: dev.vsObj, dx9: true };
    }
    const sh = dev.vertexShaders?.get(dev.vertexShader);
    if (sh) { if (!sh.layout) sh.layout = declLayout(sh.decl); return { layout: sh.layout, code: sh.code, shader: sh, dx9: false }; }
    return { layout: this.fvf(dev.vertexShader), code: null, shader: null, dx9: false };
  }

  ensureScratch(holder, bytes) {
    if (holder.len >= bytes && holder.ptr) return holder.ptr;
    if (holder.ptr) {
      this.arena.free(holder.ptr, holder.len);
      holder.ptr = 0;
      holder.len = 0;
    }
    const sz = Math.max(4096, (bytes + 4095) & ~4095);
    const ptr = this.res.mallocOrEvict(sz);
    if (!ptr) throw new Error(`SoftArena OOM allocating scratch (${sz} B)`);
    holder.ptr = ptr;
    holder.len = sz;
    return ptr;
  }

  // ================================================================
  // Deferred Tile Render Pass Management
  // ================================================================
  beginPass(target, depth) {
    if (this.owner.open && this.owner.open !== this) this.owner.open.flushPass(false, true);
    if (this.owner.inFlight && this.owner.inFlight !== this) this.owner.inFlight.waitInFlight();
    const P = this.pass;
    if (P.open && P.target === target && P.depth === depth) return;
    if (P.open) this.flushPass();
    const A = this.arena;
    A.resetFrame();
    const tileCols = Math.max(1, (target.w + 31) >> TILE_SHIFT);
    const tileRows = Math.max(1, (target.h + 31) >> TILE_SHIFT);
    const totalTiles = tileCols * tileRows;
    const binHeadsPtr = A.allocFrame(totalTiles * 4);
    const binTailsPtr = A.allocFrame(totalTiles * 4);
    const tileActivePtr = A.allocFrame(totalTiles);
    A.views();
    A.u8.fill(0, binHeadsPtr, binHeadsPtr + totalTiles * 4);
    A.u8.fill(0, binTailsPtr, binTailsPtr + totalTiles * 4);
    A.u8.fill(0, tileActivePtr, tileActivePtr + totalTiles);

    P.open = true;
    P.initFramePtr = A.framePtr;
    this.owner.open = this;
    P.target = target;
    P.depth = depth;
    P.tileCols = tileCols;
    P.tileRows = tileRows;
    P.totalTiles = totalTiles;
    P.binHeadsPtr = binHeadsPtr;
    P.binTailsPtr = binTailsPtr;
    P.tileActivePtr = tileActivePtr;
    P.clearFlags = 0;
    P.hasDraws = false;
    P.usedTextures.clear();
    P.usedDepth = false;
    P.wroteDepth = false;
    P.usedStencil = false;
    P.wroteStencil = false;
    this.lastDrawPsKey = '';
    this.lastDrawPsPtr = 0;
    this.passStart = performance.now();
  }

  /**
   * Hand what is binned so far to the helpers when they are out of work, so they draw it while this thread goes on with
   * the next draws' vertices: the pass goes on as a second pass on the same target (a scene cut into passes gives the
   * same bits). Not more often than EARLY_PASS_MS: each cut loads and stores its tiles again.
   */
  kickIdleHelpers() {
    const P = this.pass, pool = this.pool;
    if (!P.open || !P.hasDraws || this.p1Queue.length || pool.activeThreads <= 1 || !pool.helpers.length) return;
    if (globalThis.ORTHROS_SOFT_ASYNC_PASS === 0 || globalThis.ORTHROS_SOFT_EARLY_PASS === 0) return;
    if (performance.now() - this.passStart < (globalThis.ORTHROS_SOFT_EARLY_PASS_MS ?? EARLY_PASS_MS) || !pool.passDone()) return;
    this.flushPass();
  }

  /** Execute all binned triangles for the active pass across the TilePool and reset the pass. */
  flushPass(applyGamma = false, sync = false, discardDS = 0) {
    if (this.p1Queue.length && !this.p1Draining) this.drainP1Queue();
    const P = this.pass;
    if (!P.open) { if (sync) this.waitInFlight(); return; }
    P.open = false;
    if (this.owner.open === this) this.owner.open = null;
    if (!P.hasDraws && !P.clearFlags && !applyGamma) { if (sync) this.waitInFlight(); return; }

    // Wait for any previous in-flight pass BEFORE overwriting PASS.* header or reusing target/depth!
    this.waitInFlight();

    const t0 = performance.now();
    const A = this.arena; A.views();
    const i32 = A.i32, tgt = P.target, ds = P.depth;

    i32[PASS.COLOR_PTR] = tgt.ptr;
    i32[PASS.COLOR_FMT] = tgt.fmt;
    i32[PASS.COLOR_STRIDE] = tgt.stride;
    i32[PASS.W] = tgt.w;
    i32[PASS.H] = tgt.h;
    i32[PASS.DEPTH_PTR] = ds ? ds.dPtr : 0;
    i32[PASS.DEPTH_STRIDE] = ds ? ds.w : 0;
    i32[PASS.DEPTH_W] = ds ? ds.w : 0;
    i32[PASS.DEPTH_H] = ds ? ds.h : 0;
    i32[PASS.STENCIL_PTR] = ds?.hasStencil ? ds.sPtr : 0;
    i32[PASS.STENCIL_STRIDE] = ds?.hasStencil ? ds.w : 0;
    i32[PASS.TILE_COLS] = P.tileCols;
    i32[PASS.TILE_ROWS] = P.tileRows;
    i32[PASS.TOTAL_TILES] = P.totalTiles;
    i32[PASS.CLEAR_FLAGS] = P.clearFlags;
    i32[PASS.CLEAR_COLOR] = P.clearColor | 0;
    i32[PASS.CLEAR_Z] = floatBits(P.clearZ);
    i32[PASS.CLEAR_STENCIL] = P.clearStencil & 0xff;
    i32[PASS.CLEAR_R] = floatBits(P.clearR);
    i32[PASS.CLEAR_G] = floatBits(P.clearG);
    i32[PASS.CLEAR_B] = floatBits(P.clearB);
    i32[PASS.CLEAR_A] = floatBits(P.clearA);
    i32[PASS.BIN_HEADS_PTR] = P.binHeadsPtr;
    i32[PASS.LOAD_COLOR] = (P.clearFlags & 1) ? 0 : 1;
    i32[PASS.LOAD_DEPTH] = ds && !(P.clearFlags & 2) && (P.usedDepth || P.wroteDepth) ? 1 : 0;
    i32[PASS.LOAD_STENCIL] = ds?.hasStencil && !(P.clearFlags & 4) && (P.usedStencil || P.wroteStencil) ? 1 : 0;
    i32[PASS.STORE_DEPTH] = ds && !(discardDS & 1) && ((P.clearFlags & 2) || P.wroteDepth) ? 1 : 0;
    i32[PASS.STORE_STENCIL] = ds?.hasStencil && !(discardDS & 2) && ((P.clearFlags & 4) || P.wroteStencil) ? 1 : 0;
    i32[PASS.GAMMA_PTR] = applyGamma && this.gammaActive ? LUT_GAMMA : 0;
    i32[PASS.TILE_ACTIVE_PTR] = P.tileActivePtr;

    if (!sync && this.pool.helpers.length > 0 && globalThis.ORTHROS_SOFT_ASYNC_PASS !== 0) {
      // Double-buffered async dispatch: helpers rasterize current slot while Thread 0 runs Pass N+1 frontend!
      const tmp = this.inFlightTextures;
      this.inFlightTextures = P.usedTextures;
      P.usedTextures = tmp;
      this.owner.inFlight = this;
      this.pool.dispatchPassAsync();
      if (!this.pool.passInFlight) { this.owner.inFlight = null; this.inFlightTextures.clear(); }
      this.arena.swapFrameSlot();
    } else {
      this.pool.dispatchPass();
      this.arena.resetFrame();
    }
    this.stats.passes++;
    this.stats.rasterMs += performance.now() - t0;
  }

  // ================================================================
  // Clear (fast L1 clear when full-target, direct rect clear for sub-rects)
  // ================================================================
  clear(n, rects, flags, color, z, stencil) {
    if (this.p1Queue.length) this.drainP1Queue();
    const dev = this.dev;
    const rtSurf = dev.renderTarget ?? dev.backBuffers[0];
    if (!rtSurf) return;
    const isBack = dev.backBuffers.includes(rtSurf);
    const tgt = this.res.ensureTarget(rtSurf, isBack);
    const ds = dev.depthTarget ? this.res.ensureDepth(dev.depthTarget) : null;
    const vp = dev.viewport ?? { x: 0, y: 0, w: tgt.w, h: tgt.h };
    const fullTarget = !(n && rects) && vp.x <= 0 && vp.y <= 0 && vp.w >= tgt.w && vp.h >= tgt.h;

    if (fullTarget) {
      if (this.pass.open && (this.pass.target !== tgt || this.pass.depth !== ds || this.pass.hasDraws)) {
        // If this full-target clear completely overwrites the previous pass's depth/stencil, skip storing them!
        const sameDs = ds && this.pass.depth === ds && this.pass.target.w <= tgt.w && this.pass.target.h <= tgt.h;
        const discardDS = sameDs ? (((flags & 2) ? 1 : 0) | ((flags & 4) ? 2 : 0)) : 0;
        this.flushPass(false, false, discardDS);
      }
      this.beginPass(tgt, ds);
      const P = this.pass;
      if (flags & 1) {
        P.clearFlags |= 1;
        P.clearColor = argbToRgbaU32(color);
        P.clearR = ((color >> 16) & 0xff) / 255;
        P.clearG = ((color >> 8) & 0xff) / 255;
        P.clearB = (color & 0xff) / 255;
        P.clearA = ((color >>> 24) & 0xff) / 255;
      }
      if ((flags & 2) && ds) { P.clearFlags |= 2; P.clearZ = z; P.wroteDepth = true; }
      if ((flags & 4) && ds?.hasStencil) { P.clearFlags |= 4; P.clearStencil = stencil & 0xff; P.wroteStencil = true; }
      return;
    }

    // Partial viewport or explicit rectangle clear: flush active pass synchronously, then clear rectangles directly
    this.flushPass(false, true);
    const A = this.arena; A.views();
    const rgba = argbToRgbaU32(color);
    const rF = ((color >> 16) & 0xff) / 255, gF = ((color >> 8) & 0xff) / 255, bF = (color & 0xff) / 255, aF = ((color >>> 24) & 0xff) / 255;
    const clearOneRect = (l, t, r, b) => {
      const x0 = Math.max(0, Math.max(vp.x | 0, l | 0));
      const y0 = Math.max(0, Math.max(vp.y | 0, t | 0));
      const x1 = Math.min(tgt.w, Math.min((vp.x + vp.w) | 0, r | 0));
      const y1 = Math.min(tgt.h, Math.min((vp.y + vp.h) | 0, b | 0));
      if (x0 >= x1 || y0 >= y1) return;
      if (flags & 1) {
        if (tgt.fmt === RT_FMT.RGBA8_LIN) {
          const u32 = A.u32, base = tgt.ptr >> 2;
          for (let y = y0; y < y1; y++) u32.fill(rgba, base + y * tgt.w + x0, base + y * tgt.w + x1);
        } else if (tgt.fmt === RT_FMT.RGBA8_T4) {
          const u32 = A.u32, base = tgt.ptr >> 2, bw = tgt.stride;
          for (let y = y0; y < y1; y++) {
            const ty = (y >> 2) * bw, ry = (y & 3) << 2;
            for (let x = x0; x < x1; x++) u32[base + ((ty + (x >> 2)) << 4) + ry + (x & 3)] = rgba;
          }
        } else if (tgt.fmt === RT_FMT.R32F_LIN) {
          const f32 = A.f32, base = tgt.ptr >> 2;
          for (let y = y0; y < y1; y++) f32.fill(rF, base + y * tgt.w + x0, base + y * tgt.w + x1);
        } else {
          const ch = tgt.fmt === RT_FMT.R32F_T4 ? 1 : tgt.fmt === RT_FMT.RG32F_T4 ? 2 : 4;
          const f32 = A.f32, base = tgt.ptr >> 2, bw = tgt.stride;
          for (let y = y0; y < y1; y++) {
            const ty = (y >> 2) * bw, ry = (y & 3) << 2;
            for (let x = x0; x < x1; x++) {
              const o = base + (((ty + (x >> 2)) << 4) + ry + (x & 3)) * ch;
              f32[o] = rF;
              if (ch >= 2) f32[o + 1] = gF;
              if (ch === 4) { f32[o + 2] = bF; f32[o + 3] = aF; }
            }
          }
        }
      }
      if ((flags & 2) && ds) {
        const f32 = A.f32, base = ds.dPtr >> 2, dw = ds.w;
        const dx1 = Math.min(x1, ds.w), dy1 = Math.min(y1, ds.h);
        if (x0 < dx1 && y0 < dy1) for (let y = y0; y < dy1; y++) f32.fill(z, base + y * dw + x0, base + y * dw + dx1);
      }
      if ((flags & 4) && ds?.hasStencil) {
        const u8 = A.u8, base = ds.sPtr, dw = ds.w, stv = stencil & 0xff;
        const dx1 = Math.min(x1, ds.w), dy1 = Math.min(y1, ds.h);
        if (x0 < dx1 && y0 < dy1) for (let y = y0; y < dy1; y++) u8.fill(stv, base + y * dw + x0, base + y * dw + dx1);
      }
    };
    if (n && rects) {
      const copied = typeof rects !== 'number';
      for (let i = 0; i < n; i++) {
        const p = rects + 16 * i;
        const l = copied ? rects[4 * i] : this.mem.readS32(p);
        const t = copied ? rects[4 * i + 1] : this.mem.readS32(p + 4);
        const r = copied ? rects[4 * i + 2] : this.mem.readS32(p + 8);
        const b = copied ? rects[4 * i + 3] : this.mem.readS32(p + 12);
        clearOneRect(l, t, r, b);
      }
    } else {
      clearOneRect(vp.x, vp.y, vp.x + vp.w, vp.y + vp.h);
    }
  }

  // ================================================================
  // Program & Pipeline Compilation / Caching
  // ================================================================
  resolveDrawPipelines(tgt, ds) {
    const dev = this.dev;
    // Fast version-keyed cache: avoids rebuilding stage arrays and string keys when D3D state hasn't changed!
    const tex = dev.textures;
    const t0 = tex?.[0] ?? 0, t1 = tex?.[1] ?? 0, t2 = tex?.[2] ?? 0, t3 = tex?.[3] ?? 0;
    const declOrVs = dev.api9 ? (dev.vertexDecl ? this.objId(dev.vertexDecl) : dev.fvf) : dev.vertexShader;
    const vsId = dev.api9 ? (dev.vsObj ? this.objId(dev.vsObj) : 0) : dev.vertexShader;
    const psId = dev.api9 ? (dev.psObj ? this.objId(dev.psObj) : 0) : dev.pixelShader;
    const psFast = dev.api9 ? dev.psObj : (dev.pixelShader ? dev.pixelShaders?.get(dev.pixelShader) : null);
    let uSign = 0;
    if (psFast?.code) {
      const uRegs = extractUniformCmpRegs(psFast.code);
      if (uRegs.length) {
        const pc = dev.psConst;
        for (let i = 0; i < uRegs.length; i++) {
          const v = pc ? pc[uRegs[i].cn * 4 + uRegs[i].comp] : 0;
          if (v >= 0) uSign |= 1 << i;
        }
      }
    }
    let srgbMask = 0;
    if (dev.api9 && dev.samplers) {
      const sl = Math.min(16, dev.samplers.length);
      for (let i = 0; i < sl; i++) if (dev.samplers[i]?.get(SAMP.SRGBTEXTURE)) srgbMask |= 1 << i;
    }
    const sig = this.sig;
    let same = true;
    const put = (k, v) => { if (sig[k] !== v) { sig[k] = v; same = false; } };
    put(0, dev.stateVersion); put(1, dev.programVersion); put(2, dev.lightVersion); put(3, declOrVs); put(4, vsId); put(5, psId);
    put(6, uSign); put(7, srgbMask); put(8, tgt.fmt); put(9, ds ? (ds.hasStencil ? 2 : 1) : 0); put(10, t0); put(11, t1); put(12, t2); put(13, t3);
    if (same && this.lastResolvedInfo) {
      // Refresh tex objects on cached stages (only stages 4..15 could differ if ps uses them)
      const cached = this.lastResolvedInfo;
      let ok = true;
      for (let i = 4; i < cached.stages.length; i++) {
        const tp = tex?.[i] ?? 0;
        if ((cached.stages[i].texPtr ?? 0) !== tp) { ok = false; break; }
      }
      if (ok) return cached;
    }
    this.lastResolvedInfo = null; // (the signature is this draw's from here: nothing kept until it is resolved)

    const rsMap = dev.rs;
    const rsGet = rsMap ? (s, d = 0) => (rsMap.get(s) ?? d) : (_s, d = 0) => d;
    const L = this.currentLayout();
    const rhw = !!L.layout.rhw;
    const lighting = rsGet(RS.LIGHTING, 1) !== 0 && !rhw && !L.code;
    const fogEnable = rsGet(RS.FOGENABLE, 0) !== 0;
    const tableMode = fogEnable ? rsGet(RS.FOGTABLEMODE, 0) : 0;
    const vertexMode = fogEnable ? rsGet(RS.FOGVERTEXMODE, 0) : 0;
    const fog = !fogEnable ? 0 : tableMode ? tableMode : vertexMode || rhw || L.code ? -1 : 0;
    const ps = dev.api9 ? dev.psObj : dev.pixelShaders?.get(dev.pixelShader);
    const flat = rsGet(RS.SHADEMODE, 2) === 1;
    const alphaTest = rsGet(RS.ALPHATESTENABLE, 0) ? rsGet(RS.ALPHAFUNC, 8) : 0;
    const specular = rsGet(RS.SPECULARENABLE, 0) !== 0;
    const fillMode = rsGet(RS.FILLMODE, 3);
    if (fillMode === 1 || fillMode === 2) this.warnOnce(`fill:${fillMode}`, `D3DRS_FILLMODE=${fillMode} (rendered solid)`);
    const clipPlanes = rsGet(RS.CLIPPLANEENABLE, 0);
    if (clipPlanes !== 0) this.warnOnce('clipplane', `D3DRS_CLIPPLANEENABLE=0x${clipPlanes.toString(16)}`);
    if (rsGet(RS.INDEXEDVERTEXBLENDENABLE, 0) !== 0) this.warnOnce('idxvblend', 'D3DRS_INDEXEDVERTEXBLENDENABLE');

    // Active texture stages (reuses preallocated 16-slot scratch; skips 88 unused tss() lookups on PS draws!)
    const stages = this._stages;
    let stageCount = 0;
    let anySrgbTex = false, anyFloatTex = false;
    if (ps) {
      const usedMask = getPsUsedSamplers(ps.code);
      const needTci = !L.code; // Fixed-function VS still needs TEXCOORDINDEX & TEXTURETRANSFORMFLAGS even with PS!
      const sm1Proj = !dev.api9 || ((ps.code[0] & 0xff00) < 0x0200);
      const maxUsed = usedMask ? (32 - Math.clz32(usedMask)) : 0;
      stageCount = (needTci || sm1Proj) ? Math.max(MAX_STAGES, maxUsed) : maxUsed;
      for (let i = 0; i < stageCount; i++) {
        const s = stages[i];
        const ttff = ((needTci || sm1Proj) && i < MAX_STAGES) ? this.tss(i, TSS.TEXTURETRANSFORMFLAGS, 0) : 0;
        const tci = (needTci && i < MAX_STAGES) ? this.tss(i, TSS.TEXCOORDINDEX, i) : i;
        if (!(usedMask & (1 << i))) {
          s.bound = false; s.tex = null; s.texPtr = 0; s.cube = false; s.volume = false; s.projected = (ttff & 0x100) !== 0; s.ch = 4; s.fl = false;
          s.tci = tci; s.ttff = ttff;
          continue;
        }
        const texPtr = dev.textures?.[i] ?? 0, texObj = texPtr ? this.comImpl(texPtr) : null;
        const ch = texObj ? texChannels(texObj.fmt) : 4;
        const fl = !!(texObj && FLOAT_FORMATS.has(texObj.fmt));
        if (texObj) {
          if (dev.api9 && !fl && this.samp(i, SAMP.SRGBTEXTURE, 0)) anySrgbTex = true;
          if (fl) anyFloatTex = true;
        }
        s.cube = !!texObj?.faces; s.volume = !!texObj?.depth; s.projected = (ttff & 0x100) !== 0;
        s.bound = !!texObj; s.ch = ch; s.fl = fl; s.tex = texObj; s.texPtr = texPtr;
        s.tci = tci; s.ttff = ttff;
      }
    } else {
      for (let i = 0; i < MAX_STAGES; i++) {
        const colorOp = this.tss(i, TSS.COLOROP, i === 0 ? TOP.MODULATE : TOP.DISABLE);
        const s = stages[stageCount++];
        if (colorOp === TOP.DISABLE) {
          s.colorOp = TOP.DISABLE; s.bound = false; s.tex = null; s.texPtr = 0; s.cube = false; s.volume = false; s.projected = false; s.ch = 4; s.fl = false; s.tci = i; s.ttff = 0;
          break;
        }
        const texPtr = dev.textures?.[i] ?? 0, texObj = texPtr ? this.comImpl(texPtr) : null;
        const ttff = this.tss(i, TSS.TEXTURETRANSFORMFLAGS, 0);
        const ch = texObj ? texChannels(texObj.fmt) : 4;
        const fl = !!(texObj && FLOAT_FORMATS.has(texObj.fmt));
        if (texObj) {
          if (dev.api9 && !fl && this.samp(i, SAMP.SRGBTEXTURE, 0)) anySrgbTex = true;
          if (fl) anyFloatTex = true;
        }
        s.colorOp = colorOp; s.colorArg1 = this.tss(i, TSS.COLORARG1, 2); s.colorArg2 = this.tss(i, TSS.COLORARG2, 1); s.colorArg0 = this.tss(i, TSS.COLORARG0, 1);
        s.alphaOp = this.tss(i, TSS.ALPHAOP, i === 0 ? TOP.SELECTARG1 : TOP.DISABLE);
        s.alphaArg1 = this.tss(i, TSS.ALPHAARG1, 2); s.alphaArg2 = this.tss(i, TSS.ALPHAARG2, 1); s.alphaArg0 = this.tss(i, TSS.ALPHAARG0, 1);
        s.resultTemp = this.tss(i, TSS.RESULTARG, 1) === 5;
        s.cube = !!texObj?.faces; s.volume = !!texObj?.depth; s.projected = (ttff & 0x100) !== 0;
        s.bound = !!texObj; s.ch = ch; s.fl = fl; s.tex = texObj; s.texPtr = texPtr;
        s.tci = this.tss(i, TSS.TEXCOORDINDEX, i); s.ttff = ttff;
      }
    }

    // ---- 1. Vertex Shader WASM module
    const lightTypes = [];
    if (lighting) {
      const order = [...(dev.lightEnabled ?? [])].sort((a, b) => a - b);
      for (const i of order) { const lt = dev.lights?.get(i); if (lt) lightTypes.push(lt[0] | 0); }
    }
    let layoutKey = L.layout._softKey;
    if (!layoutKey) {
      if (L.layout.streams) {
        let s = 'd';
        for (const [n, st] of L.layout.streams) {
          s += `${n}:`;
          for (let j = 0; j < st.attrs.length; j++) { const a = st.attrs[j]; s += `${a.name}@${a.offset}${a.type}${a.comps},`; }
          s += '|';
        }
        layoutKey = s;
      } else {
        layoutKey = 'f' + (dev.api9 ? dev.fvf : dev.vertexShader);
      }
      L.layout._softKey = layoutKey;
    }
    const vk = this.vsKeys;
    vk.start();
    vk.name(layoutKey);
    if (L.code) {
      vk.push(L.dx9 ? 9 : 8); vk.name(hashCode(L.code));
    } else {
      vk.push(0); vk.push(lighting ? 1 : 0); vk.push(lightTypes.length);
      for (let i = 0; i < lightTypes.length; i++) vk.push(lightTypes[i]);
      vk.push(this.rs(RS.COLORVERTEX, 1)); vk.push(this.rs(RS.DIFFUSEMATERIALSOURCE, 1)); vk.push(this.rs(RS.SPECULARMATERIALSOURCE, 2));
      vk.push(this.rs(RS.AMBIENTMATERIALSOURCE, 0)); vk.push(this.rs(RS.EMISSIVEMATERIALSOURCE, 0)); vk.push(specular ? 1 : 0);
      vk.push(this.rs(RS.LOCALVIEWER, 1)); vk.push(this.rs(RS.NORMALIZENORMALS, 0)); vk.push(fog === -1 && !rhw ? vertexMode : 0);
      vk.push(this.rs(RS.RANGEFOGENABLE, 0)); vk.push(this.rs(RS.VERTEXBLEND, 0));
      for (let i = 0; i < stageCount; i++) { vk.push(stages[i].tci); vk.push(stages[i].ttff); }
    }
    let vsKey = vk.find();
    if (vsKey === undefined) {
      if (L.code) {
        vsKey = `vs${L.dx9 ? 9 : 8}:${hashCode(L.code)}:${layoutKey}`;
      } else {
        let stKey = '';
        for (let i = 0; i < stageCount; i++) stKey += `${stages[i].tci}/${stages[i].ttff},`;
        vsKey = `ff:${layoutKey}:${lighting ? 1 : 0}:${lightTypes.join(',')}:${this.rs(RS.COLORVERTEX, 1)}:${this.rs(RS.DIFFUSEMATERIALSOURCE, 1)}:${this.rs(RS.SPECULARMATERIALSOURCE, 2)}:${this.rs(RS.AMBIENTMATERIALSOURCE, 0)}:${this.rs(RS.EMISSIVEMATERIALSOURCE, 0)}:${specular ? 1 : 0}:${this.rs(RS.LOCALVIEWER, 1)}:${this.rs(RS.NORMALIZENORMALS, 0)}:${fog === -1 && !rhw ? vertexMode : 0}:${this.rs(RS.RANGEFOGENABLE, 0)}:${stKey}:${this.rs(RS.VERTEXBLEND, 0)}`;
      }
      vk.add(vsKey);
    }

    let vsRec = this.vsCache.get(vsKey);
    if (!vsRec) {
      const tc = performance.now();
      const pre = this.precompiledVs?.get(vsKey);
      if (pre) {
        this.precompiledVs.delete(vsKey);
        const inst = new WebAssembly.Instance(pre.mod, { env: { mem: this.arena.memory } });
        vsRec = {
          fn: inst.exports.vs_batch,
          maxVsConst: pre.maxVsConst ?? 256,
          usesConstIB: pre.usesConstIB ?? true,
          vsOpts: pre.vsOpts ?? null,
          shaders: new Set(L.shader ? [L.shader] : []),
        };
        if (this.programCache) {
          this.programCache.hits++;
          if (pre.predicted) this.programCache.predictHits = (this.programCache.predictHits ?? 0) + 1;
        }
      } else {
        let bytes, ffVsOpts = null;
        if (L.code) {
          bytes = compileShaderVertexShader(L.code, L.layout, L.dx9, this.arena.shared, this.log);
        } else {
          ffVsOpts = {
            layout: L.layout, lighting, lights: lightTypes,
            colorVertex: this.rs(RS.COLORVERTEX, 1) !== 0,
            diffuseSrc: this.rs(RS.DIFFUSEMATERIALSOURCE, 1), specularSrc: this.rs(RS.SPECULARMATERIALSOURCE, 2),
            ambientSrc: this.rs(RS.AMBIENTMATERIALSOURCE, 0), emissiveSrc: this.rs(RS.EMISSIVEMATERIALSOURCE, 0),
            specularEnable: specular, localViewer: this.rs(RS.LOCALVIEWER, 1) !== 0, normalize: this.rs(RS.NORMALIZENORMALS, 0) !== 0,
            fogVertex: fog === -1 && !rhw ? vertexMode : 0, rangeFog: this.rs(RS.RANGEFOGENABLE, 0) !== 0,
            stages: stages.slice(0, stageCount).map((s) => ({ tci: s.tci, ttff: s.ttff })), rhw, blend: this.rs(RS.VERTEXBLEND, 0) ? (L.layout.blend || 1) + 1 : 0,
          };
          bytes = compileFFVertexShader(ffVsOpts, this.arena.shared);
        }
        const mod = new WebAssembly.Module(bytes);
        const inst = new WebAssembly.Instance(mod, { env: { mem: this.arena.memory } });
        vsRec = {
          fn: inst.exports.vs_batch,
          maxVsConst: bytes._maxVsConst ?? 256,
          usesConstIB: bytes._usesConstIB ?? true,
          vsOpts: ffVsOpts,
          shaders: new Set(L.shader ? [L.shader] : []),
        };
      }
      this.vsCache.set(vsKey, vsRec);
      this.stats.vsCompiled++; this.stats.programs++;
      this.stats.compileMs += performance.now() - tc;
    } else if (L.shader) vsRec.shaders.add(L.shader);

    // ---- 2. Fused Pixel Pipeline + Rasterizer WASM module
    const hasDepth = !!ds;
    const stencilEnable = !!ds?.hasStencil && rsGet(RS.STENCILENABLE, 0) !== 0;
    const rawZEnable = hasDepth && rsGet(RS.ZENABLE, 1) !== 0;
    const zWrite = hasDepth && rawZEnable && rsGet(RS.ZWRITEENABLE, 1) !== 0;
    const zFunc = rawZEnable ? rsGet(RS.ZFUNC, 4) : 8;
    // Skip depth buffer read/test completely when ZFUNC==ALWAYS && !zWrite && !stencilEnable!
    const zEnable = rawZEnable && (zFunc !== 8 || stencilEnable);
    const twoSidedStencil = stencilEnable && dev.api9 && rsGet(RS9.TWOSIDEDSTENCILMODE, 0) !== 0;
    const blendOn = rsGet(RS.ALPHABLENDENABLE, 0) !== 0;
    const srcB = blendOn ? rsGet(RS.SRCBLEND, 2) : 2;
    const dstB = blendOn ? rsGet(RS.DESTBLEND, 1) : 1;
    const opB = blendOn ? rsGet(RS.BLENDOP, 1) : 1;
    const sepA = blendOn && dev.api9 && rsGet(RS9.SEPARATEALPHABLENDENABLE, 0) !== 0;
    const srcA = sepA ? rsGet(RS9.SRCBLENDALPHA, 2) : srcB;
    const dstA = sepA ? rsGet(RS9.DESTBLENDALPHA, 1) : dstB;
    const opA = sepA ? rsGet(RS9.BLENDOPALPHA, 1) : opB;
    const blendMode = classifyBlend(blendOn, srcB, dstB, opB, sepA, srcA, dstA, opA);
    const srgbWrite = dev.api9 && rsGet(RS9.SRGBWRITEENABLE, 0) !== 0;
    // ZERO/ONE/ADD with !sepA && !srgbWrite leaves color buffer 100% unchanged (depth/stencil-only pass!)
    const rawColorMask = rsGet(RS.COLORWRITEENABLE, 0xf) & 15;
    const colorMask = (blendOn && !sepA && !srgbWrite && srcB === 1 && dstB === 2 && opB === 1) ? 0 : rawColorMask;

    // Can this fixed-function pixel pipeline execute 100% in packed u8x16/i16x8 SIMD?
    let canIntFF = !ps && tgt.fmt <= RT_FMT.RGBA8_T4 && !srgbWrite && fog === 0 && !specular && !anySrgbTex && !anyFloatTex && (blendMode <= 7 || blendMode === 9);
    if (canIntFF) {
      for (let i = 0; i < stageCount; i++) {
        const s = stages[i];
        if (s.colorOp === TOP.DISABLE) break;
        if (s.cube || s.volume || s.projected || s.resultTemp || !INT_FF_OPS.has(s.colorOp) || !INT_FF_OPS.has(s.alphaOp)
          || !INT_FF_ARGS.has(s.colorArg1 & 0xf) || !INT_FF_ARGS.has(s.colorArg2 & 0xf)
          || !INT_FF_ARGS.has(s.alphaArg1 & 0xf) || !INT_FF_ARGS.has(s.alphaArg2 & 0xf)) {
          canIntFF = false; break;
        }
      }
    }

    const canIntSM = !!ps && tgt.fmt <= RT_FMT.RGBA8_T4 && !srgbWrite && fog === 0 && !anySrgbTex && !anyFloatTex && (blendMode <= 7 || blendMode === 9);

    // Fixed-function VS texcoord aliasing: stages with ttff===0 and identical TEXCOORDINDEX emit bit-identical UVs!
    // Deduplicating their varyings drops e.g. BFME1 terrain P#1 from 11 -> 7 varyings (unlocks hoistVaryings + tex pairing!).
    let texAlias = null;
    if (!L.code) {
      const lim = Math.min(MAX_STAGES, stageCount);
      for (let i = 1; i < lim; i++) {
        const si = stages[i];
        if (!si || si.ttff !== 0) continue;
        for (let j = 0; j < i; j++) {
          const sj = stages[j];
          if (sj && sj.ttff === 0 && sj.tci === si.tci) {
            if (!texAlias) texAlias = [0, 1, 2, 3, 4, 5, 6, 7];
            texAlias[i] = j;
            break;
          }
        }
      }
    }

    const is2D = !zEnable && !stencilEnable && fog === 0 && (canIntFF || canIntSM);
    const pk = this.psKeys;
    pk.start();
    if (ps) {
      pk.push(dev.api9 ? 9 : 8); pk.name(hashCode(ps.code)); pk.push(canIntSM ? 1 : 0); pk.push(uSign);
    } else {
      pk.push(0); pk.push(specular ? 1 : 0); pk.push(canIntFF ? 1 : 0);
    }
    pk.push(anySrgbTex ? 1 : 0); pk.push(stageCount);
    for (let i = 0; i < stageCount; i++) {
      const s = stages[i];
      pk.push((s.cube ? 1 : 0) | (s.volume ? 2 : 0) | (s.projected ? 4 : 0) | (s.fl ? 8 : 0) | (ps ? 0 : (s.resultTemp ? 16 : 0) | (s.bound ? 32 : 0)) | (s.ch << 6));
      if (!ps) {
        pk.push(s.colorOp); pk.push(s.colorArg1); pk.push(s.colorArg2); pk.push(s.colorArg0);
        pk.push(s.alphaOp); pk.push(s.alphaArg1); pk.push(s.alphaArg2); pk.push(s.alphaArg0);
      }
    }
    pk.push(fog); pk.push(alphaTest); pk.push(flat ? 1 : 0); pk.push(tgt.fmt); pk.push(zFunc); pk.push(blendMode); pk.push(colorMask);
    pk.push((hasDepth ? 1 : 0) | (zEnable ? 2 : 0) | (zWrite ? 4 : 0) | (stencilEnable ? 8 : 0) | (twoSidedStencil ? 16 : 0) | (srgbWrite ? 32 : 0) | (is2D ? 64 : 0));
    if (texAlias) { let a = 0; for (let i = 0; i < 8; i++) a |= texAlias[i] << (3 * i); pk.push(a); } else pk.push(-1);
    let psKey = pk.find();
    if (psKey === undefined) {
      let psCoreKey;
      if (ps) {
        let sKey = '';
        for (let i = 0; i < stageCount; i++) {
          const s = stages[i];
          sKey += (s.cube ? 'c' : s.volume ? 'v' : s.projected ? 'p' : 't');
          if (s.fl) sKey += (s.ch === 4 ? 'f4' : s.ch);
          else if (s.ch < 4) sKey += s.ch;
        }
        psCoreKey = `ps${dev.api9 ? 9 : 8}:${hashCode(ps.code)}:${sKey}:${canIntSM ? 1 : 0}:${anySrgbTex ? 1 : 0}:u${uSign}`;
      } else {
        let sKey = '';
        for (let i = 0; i < stageCount; i++) {
          const s = stages[i];
          const fmtTag = s.fl ? (',f' + s.ch) : (s.ch < 4 ? (',' + s.ch) : '');
          sKey += `${s.colorOp},${s.colorArg1},${s.colorArg2},${s.colorArg0},${s.alphaOp},${s.alphaArg1},${s.alphaArg2},${s.alphaArg0},${s.resultTemp ? 1 : 0},${s.cube ? 1 : 0},${s.volume ? 1 : 0},${s.projected ? 1 : 0},${s.bound ? 1 : 0}${fmtTag};`;
        }
        psCoreKey = `ff:${sKey}:${specular ? 1 : 0}:${canIntFF ? 1 : 0}${anySrgbTex ? ':s1' : ''}`;
      }
      psKey = `${psCoreKey}|f${fog}|a${alphaTest}|fl${flat ? 1 : 0}|rt${tgt.fmt}|z${hasDepth ? 1 : 0}${zEnable ? 1 : 0}${zWrite ? 1 : 0}${zFunc}|st${stencilEnable ? 1 : 0}${twoSidedStencil ? 1 : 0}|b${blendMode}|cm${colorMask}|sr${srgbWrite ? 1 : 0}${texAlias ? '|ta' + texAlias.join('') : ''}${is2D ? '|2d' : ''}`;
      pk.add(psKey);
    }

    let psRec = this.psCache.get(psKey);
    if (!psRec) {
      const tc = performance.now();
      const pre = this.precompiledPs?.get(psKey);
      let pipeIdx, analysis;
      if (pre) {
        this.precompiledPs.delete(psKey);
        pipeIdx = this.pool.registerPipeline(pre.bytes, pre.mod);
        analysis = pre.analysis;
        if (this.programCache) {
          this.programCache.hits++;
          if (pre.predicted) this.programCache.predictHits = (this.programCache.predictHits ?? 0) + 1;
        }
      } else {
        const actStages = stages.slice(0, stageCount);
        const compiled = compilePsPipeline({
          psCode: ps ? ps.code : null, dx9: dev.api9, stages: actStages, canIntFF, canIntSM, is2D, anySrgbTex, uSign, texAlias,
          cube: actStages.map((s) => s.cube), volume: actStages.map((s) => s.volume),
          projected: actStages.map((s) => s.projected), ch: actStages.map((s) => s.ch), fl: actStages.map((s) => s.fl),
          specular, flat, alphaTest, fog, rtFmt: tgt.fmt,
          hasDepth, zEnable, zWrite, zFunc, stencilEnable, twoSidedStencil,
          blendMode, colorMask, srgbWrite,
        }, this.arena.shared, this.log);
        pipeIdx = this.pool.registerPipeline(compiled.bytes);
        analysis = compiled.analysis;
      }
      const vo = analysis.varOffs;
      const varOffsPtr = vo.length ? this.res.mallocOrEvict(vo.length * 4) : 0;
      if (vo.length && !varOffsPtr) throw new Error('SoftArena OOM allocating pipeline varOffs');
      if (varOffsPtr) {
        this.arena.views();
        for (let i = 0; i < vo.length; i++) this.arena.i32[(varOffsPtr >> 2) + i] = vo[i];
      }
      psRec = { pipeIdx, varOffs: vo, varOffsPtr, analysis, shaders: new Set(ps ? [ps] : []) };
      if (ps && analysis.intSM && !analysis.fuseMulCount) {
        const actStages = stages.slice(0, stageCount);
        psRec.psDesc = {
          psCode: ps.code, dx9: dev.api9, stages: actStages.map((s) => ({ ...s, tex: null })), canIntFF: false, canIntSM: true, is2D, anySrgbTex, uSign, texAlias,
          cube: actStages.map((s) => s.cube), volume: actStages.map((s) => s.volume),
          projected: actStages.map((s) => s.projected), ch: actStages.map((s) => s.ch), fl: actStages.map((s) => s.fl),
          specular, flat, alphaTest, fog, rtFmt: tgt.fmt,
          hasDepth, zEnable, zWrite, zFunc, stencilEnable, twoSidedStencil,
          blendMode, colorMask, srgbWrite,
        };
        psRec.psKey = psKey;
      }
      this.psCache.set(psKey, psRec);
      this.stats.psCompiled++; this.stats.programs++;
      this.stats.compileMs += performance.now() - tc;
    } else if (ps) psRec.shaders.add(ps);

    const resolved = { L, rhw, lighting, fog, flat, stages, stageCount, ps, vsRec, psRec, zEnable, zWrite, stencilEnable, srcB, dstB, opB, sepA, srcA, dstA, opA, srgbWrite, blendMode, colorMask, alphaTest, zFunc, vsKey };
    this.lastResolvedInfo = resolved;
    return resolved;
  }

  // ================================================================
  // Uniform Packing (VS scratch + PS Frame Arena)
  // ================================================================
  packVSUniforms(info, vp) {
    const dev = this.dev, A = this.arena; A.views();
    const f32 = A.f32, i32 = A.i32, uPtr = this.scratchUniformVS, fo = uPtr >> 2;
    const psize = asFloat(this.rs(RS.POINTSIZE, 0)) || 1.0;

    if (info.L.code) {
      const maxC = info.vsRec.maxVsConst ?? 256;
      if (dev.vsConst && maxC > 0) f32.set(dev.vsConst.subarray(0, Math.min(maxC * 4, dev.vsConst.length)), fo + (SHU.VC >> 2));
      if (dev.api9 && info.vsRec.usesConstIB) {
        if (dev.vsConstI) i32.set(dev.vsConstI.subarray(0, Math.min(64, dev.vsConstI.length)), fo + (SHU.VCI >> 2));
        if (dev.vsConstB) for (let i = 0; i < Math.min(16, dev.vsConstB.length); i++) i32[fo + (SHU.VCB >> 2) + i] = dev.vsConstB[i] ? 1 : 0;
      }
      const vpo = fo + (SHU.VIEWPORT >> 2);
      f32[vpo] = vp.x; f32[vpo + 1] = vp.y; f32[vpo + 2] = vp.w; f32[vpo + 3] = vp.h;
      f32[vpo + 4] = vp.minZ ?? 0; f32[vpo + 5] = vp.maxZ ?? 1; f32[vpo + 6] = psize; f32[vpo + 7] = 0;
      return uPtr;
    }

    // Fixed-function VS uniforms: precompute World*View, World*View*Proj, and inverse-transpose normal matrix ONCE per draw!
    const w0 = dev.transforms?.get(TS_WORLD) ?? IDENTITY;
    const view = dev.transforms?.get(TS_VIEW) ?? IDENTITY;
    const proj = dev.transforms?.get(TS_PROJECTION) ?? IDENTITY;
    for (let i = 0; i < 4; i++) f32.set(dev.transforms?.get(TS_WORLD + i) ?? IDENTITY, fo + ((FFU.WORLD0 + i * 64) >> 2));
    f32.set(view, fo + (FFU.VIEW >> 2));
    f32.set(proj, fo + (FFU.PROJ >> 2));
    // Note: D3D transforms are stored as column-major (transposed for GLSL mat4 * vec4) in Orthros!
    // Check d3d8-shaders.js: `u_view * (u_world[0] * vec4(a_pos, 1.0))` -> WV = view * world0, WVP = proj * WV!
    mulMat4(view, w0, this.tmpM1);
    mulMat4(proj, this.tmpM1, this.tmpM2);
    f32.set(this.tmpM2, fo + (FFU.WVP >> 2));
    f32.set(this.tmpM1, fo + (FFU.WV >> 2));
    normalMat3(this.tmpM1, this.tmpN3, info.lighting);
    f32.set(this.tmpN3, fo + (FFU.NMAT >> 2));

    for (let i = 0; i < info.stageCount && i < 8; i++) {
      if (info.stages[i].ttff & 0xff) {
        f32.set(dev.transforms?.get(TS_TEXTURE0 + i) ?? IDENTITY, fo + ((FFU.TEXMAT0 + i * 64) >> 2));
      }
    }
    const mat = dev.material;
    const mo = fo + (FFU.MAT >> 2);
    if (mat) { for (let i = 0; i < 17; i++) f32[mo + i] = mat[i]; }
    else { f32.fill(1, mo, mo + 8); f32.fill(0, mo + 8, mo + 17); }
    const amb = this.rs(RS.AMBIENT, 0), ao = fo + (FFU.AMBIENT >> 2);
    f32[ao] = ((amb >> 16) & 0xff) / 255; f32[ao + 1] = ((amb >> 8) & 0xff) / 255; f32[ao + 2] = (amb & 0xff) / 255; f32[ao + 3] = ((amb >>> 24) & 0xff) / 255;

    const fStart = this.rsF(RS.FOGSTART), fEnd = this.rsF(RS.FOGEND), fDens = this.rsF(RS.FOGDENSITY);
    const fgo = fo + (FFU.FOG >> 2);
    f32[fgo] = fStart; f32[fgo + 1] = fEnd; f32[fgo + 2] = fDens; f32[fgo + 3] = 1 / Math.max(fEnd - fStart, 1e-6);

    const vpo = fo + (FFU.VIEWPORT >> 2);
    f32[vpo] = vp.x; f32[vpo + 1] = vp.y; f32[vpo + 2] = vp.w; f32[vpo + 3] = vp.h;
    f32[vpo + 4] = vp.minZ ?? 0; f32[vpo + 5] = vp.maxZ ?? 1; f32[vpo + 6] = psize; f32[vpo + 7] = 0;

    if (info.lighting) {
      let li = 0;
      const order = [...(dev.lightEnabled ?? [])].sort((a, b) => a - b);
      for (const idx of order) {
        const l = dev.lights?.get(idx); if (!l || li >= MAX_LIGHTS) continue;
        const o = fo + ((FFU.LIGHTS + li * 112) >> 2);
        for (let k = 0; k < 12; k++) f32[o + k] = l[1 + k];
        const px = l[13], py = l[14], pz = l[15], dx = l[16], dy = l[17], dz = l[18];
        f32[o + 12] = view[0] * px + view[4] * py + view[8] * pz + view[12];
        f32[o + 13] = view[1] * px + view[5] * py + view[9] * pz + view[13];
        f32[o + 14] = view[2] * px + view[6] * py + view[10] * pz + view[14];
        f32[o + 15] = l[0] | 0;
        f32[o + 16] = view[0] * dx + view[4] * dy + view[8] * dz;
        f32[o + 17] = view[1] * dx + view[5] * dy + view[9] * dz;
        f32[o + 18] = view[2] * dx + view[6] * dy + view[10] * dz;
        f32[o + 19] = l[19];
        f32[o + 20] = l[21]; f32[o + 21] = l[22]; f32[o + 22] = l[23]; f32[o + 23] = l[20];
        f32[o + 24] = l[24]; f32[o + 25] = l[25]; f32[o + 26] = 0; f32[o + 27] = 0;
        li++;
      }
    }
    return uPtr;
  }

  /** Allocate & pack DrawPSState in Frame Arena (returns 0 if Frame Arena needs a flush). */
  packPSState(info) {
    const dev = this.dev, A = this.arena, an = info.psRec.analysis;
    const usedMask = an.usedSamplers ?? 0xffff;
    const stageDescs = this._stageDescs;
    // Check ONLY actually-used sampler stages for texture hazards & uploads!
    const prot = this._drawProtect;
    prot.clear();
    for (let m = usedMask; m; m &= m - 1) {
      const i = 31 - Math.clz32(m & -m);
      const st = i < info.stageCount ? info.stages[i] : null;
      if (st?.bound && st.tex) prot.add(st.tex.id);
    }
    for (let m = usedMask; m; m &= m - 1) {
      const i = 31 - Math.clz32(m & -m);
      const st = i < info.stageCount ? info.stages[i] : null;
      if (!st || !st.bound) { stageDescs[i] = null; continue; }
      const tex = st.tex;
      if (this.pass.open && (this.pass.hasDraws || this.pass.clearFlags !== 0) && this.pass.target?.tex?.id === tex.id) {
        this.flushPass();
      } else if (this.pass.open && tex.levelsClean !== true && this.pass.usedTextures.has(tex.id)) {
        this.flushPass();
      }
      stageDescs[i] = this.glTexture(tex, prot);
    }

    // Re-open pass if texture hazard flushed it
    if (!this.pass.open) return -1; // caller re-opens pass and retries!

    const maxPsConst = an.maxPsConst ?? (info.ps ? 32 : 0);
    const needPsConst = maxPsConst > 0 || !!an.usesConstIB;
    const psConstBytes = needPsConst ? (an.usesConstIB ? 832 : maxPsConst * 16) : 0;
    const needBump = !!an.usesBump;
    const extraBytes = psConstBytes + (needBump ? 128 : 0);
    const ptr = A.allocFrame(DRAW_PS.BYTES + extraBytes);
    if (!ptr) return 0; // Frame Arena full!

    A.views();
    const f32 = A.f32, i32 = A.i32, u8 = A.u8, fo = ptr >> 2;
    const tf = this.rs(RS.TEXTUREFACTOR, 0xffffffff);
    f32[fo] = ((tf >> 16) & 0xff) / 255; f32[fo + 1] = ((tf >> 8) & 0xff) / 255; f32[fo + 2] = (tf & 0xff) / 255; f32[fo + 3] = ((tf >>> 24) & 0xff) / 255;
    i32[fo + (DRAW_PS.TFACTOR_U32 >> 2)] = argbToRgbaU32(tf) | 0;
    i32[fo + (DRAW_PS.ALPHA_REF >> 2)] = this.rs(RS.ALPHAREF, 0) & 0xff;
    if (info.fog) {
      const fStart = this.rsF(RS.FOGSTART), fEnd = this.rsF(RS.FOGEND), fDens = this.rsF(RS.FOGDENSITY);
      f32[fo + (DRAW_PS.FOG_START >> 2)] = fStart;
      f32[fo + (DRAW_PS.FOG_END >> 2)] = fEnd;
      f32[fo + (DRAW_PS.FOG_DENSITY >> 2)] = fDens;
      f32[fo + (DRAW_PS.FOG_INV_RANGE >> 2)] = 1 / Math.max(fEnd - fStart, 1e-6);
      const fc = this.rs(RS.FOGCOLOR, 0), fco = fo + (DRAW_PS.FOG_COLOR >> 2);
      f32[fco] = ((fc >> 16) & 0xff) / 255; f32[fco + 1] = ((fc >> 8) & 0xff) / 255; f32[fco + 2] = (fc & 0xff) / 255; f32[fco + 3] = ((fc >>> 24) & 0xff) / 255;
    }
    i32[fo + (DRAW_PS.COLOR_MASK >> 2)] = this.rs(RS.COLORWRITEENABLE, 0xf) & 15;
    if (info.stencilEnable) {
      i32[fo + (DRAW_PS.STENCIL_REF >> 2)] = this.rs(RS.STENCILREF, 0) & 0xff;
      i32[fo + (DRAW_PS.STENCIL_MASK >> 2)] = this.rs(RS.STENCILMASK, 0xffffffff) & 0xff;
      i32[fo + (DRAW_PS.STENCIL_WMASK >> 2)] = this.rs(RS.STENCILWRITEMASK, 0xffffffff) & 0xff;
      i32[fo + (DRAW_PS.STENCIL_OPS >> 2)] = (this.rs(RS.STENCILFUNC, 8) & 0xff) | ((this.rs(RS.STENCILFAIL, 1) & 0xff) << 8) | ((this.rs(RS.STENCILZFAIL, 1) & 0xff) << 16) | ((this.rs(RS.STENCILPASS, 1) & 0xff) << 24);
      i32[fo + (DRAW_PS.CCW_STENCIL >> 2)] = dev.api9
        ? ((this.rs(RS9.CCW_STENCILFUNC, 8) & 0xff) | ((this.rs(RS9.CCW_STENCILFAIL, 1) & 0xff) << 8) | ((this.rs(RS9.CCW_STENCILZFAIL, 1) & 0xff) << 16) | ((this.rs(RS9.CCW_STENCILPASS, 1) & 0xff) << 24))
        : i32[fo + (DRAW_PS.STENCIL_OPS >> 2)];
    }
    if (info.srcB >= 14 || info.dstB >= 14 || info.srcA >= 14 || info.dstA >= 14) {
      const bf = dev.api9 ? this.rs(RS9.BLENDFACTOR, 0xffffffff) : 0xffffffff, bfo = fo + (DRAW_PS.BLEND_FACTOR >> 2);
      f32[bfo] = ((bf >> 16) & 0xff) / 255; f32[bfo + 1] = ((bf >> 8) & 0xff) / 255; f32[bfo + 2] = (bf & 0xff) / 255; f32[bfo + 3] = ((bf >>> 24) & 0xff) / 255;
    }

    let sb = info.srcB, db = info.dstB;
    if (sb === 12) { sb = 5; db = 6; } else if (sb === 13) { sb = 6; db = 5; }
    u8[ptr + DRAW_PS.BLEND_RGB] = sb; u8[ptr + DRAW_PS.BLEND_RGB + 1] = db; u8[ptr + DRAW_PS.BLEND_RGB + 2] = info.opB; u8[ptr + DRAW_PS.BLEND_RGB + 3] = info.sepA ? 1 : 0;
    u8[ptr + DRAW_PS.BLEND_ALPHA] = info.srcA; u8[ptr + DRAW_PS.BLEND_ALPHA + 1] = info.dstA; u8[ptr + DRAW_PS.BLEND_ALPHA + 2] = info.opA; u8[ptr + DRAW_PS.BLEND_ALPHA + 3] = info.srgbWrite ? 1 : 0;
    i32[fo + (DRAW_PS.Z_FUNC >> 2)] = this.rs(RS.ZFUNC, 4);
    i32[fo + (DRAW_PS.Z_WRITE >> 2)] = this.rs(RS.ZWRITEENABLE, 1) ? 1 : 0;

    let extraOff = ptr + DRAW_PS.BYTES;
    if (needPsConst) {
      i32[fo + (DRAW_PS.PS_CONST_PTR >> 2)] = extraOff;
      const pfo = extraOff >> 2;
      if (dev.psConst && maxPsConst > 0) f32.set(dev.psConst.subarray(0, Math.min(maxPsConst * 4, dev.psConst.length)), pfo);
      if (an.usesConstIB && dev.api9) {
        if (dev.psConstI) i32.set(dev.psConstI.subarray(0, Math.min(64, dev.psConstI.length)), pfo + 128);
        if (dev.psConstB) for (let i = 0; i < Math.min(16, dev.psConstB.length); i++) i32[pfo + 192 + i] = dev.psConstB[i] ? 1 : 0;
      }
      extraOff += psConstBytes;
    } else {
      i32[fo + (DRAW_PS.PS_CONST_PTR >> 2)] = 0;
    }
    if (needBump) {
      i32[fo + (DRAW_PS.BUMP_ENV_PTR >> 2)] = extraOff;
      const bfo = extraOff >> 2;
      for (let i = 0; i < 8; i++) {
        f32[bfo + i * 4] = asFloat(this.tss(i, TSS.BUMPENVMAT00, 0));
        f32[bfo + i * 4 + 1] = asFloat(this.tss(i, TSS.BUMPENVMAT01, 0));
        f32[bfo + i * 4 + 2] = asFloat(this.tss(i, TSS.BUMPENVMAT10, 0));
        f32[bfo + i * 4 + 3] = asFloat(this.tss(i, TSS.BUMPENVMAT11, 0));
      }
      extraOff += 128;
    } else {
      i32[fo + (DRAW_PS.BUMP_ENV_PTR >> 2)] = 0;
    }

    // Pack ONLY actively-used sampler stages (full quality: trilinear, full anisotropy, sRGB, border color, LOD bias!)
    for (let m = usedMask; m; m &= m - 1) {
      const i = 31 - Math.clz32(m & -m);
      const st = i < info.stageCount ? info.stages[i] : null;
      const so = (ptr + DRAW_PS.STAGES + i * 16) >> 2;
      if (!st || !st.bound) {
        i32[so] = st?.cube ? this.res.nullCubePtr : st?.volume ? this.res.nullVolPtr : this.res.null2dPtr;
        i32[so + 1] = 1 | (1 << 3) | (1 << 6) | (1 << 9) | (1 << 11) | (1 << 15);
        f32[so + 2] = 0;
        i32[so + 3] = 0;
        continue;
      }
      const texRec = stageDescs[i];
      this.pass.usedTextures.add(texRec.id);
      let au = 1, av = 1, aw = 1, minF = 1, magF = 1, mipF = 0, maxAniso = 1, minLod = st.tex.lod ?? 0, srgb = 0, lodBias = 0, border = 0;
      if (dev.api9) {
        const sm = dev.samplers?.[i];
        if (sm && sm.size) {
          au = (sm.get(1) ?? 1) & 7;
          av = (sm.get(2) ?? 1) & 7;
          aw = (sm.get(3) ?? 1) & 7;
          border = sm.get(4) ?? 0;
          magF = (sm.get(5) ?? 1) & 3;
          minF = (sm.get(6) ?? 1) & 3;
          mipF = (sm.get(7) ?? 0) & 3;
          const lb = sm.get(8);
          if (lb) lodBias = asFloat(lb);
          const ml = sm.get(9);
          if (ml && (ml >>> 0) > minLod) minLod = ml >>> 0;
          if (minF === 3 || magF === 3) maxAniso = Math.max(1, Math.min(16, sm.get(10) ?? 1));
          srgb = sm.get(11) ? 1 : 0;
        }
      } else {
        const tm = dev.tss?.[i];
        if (tm && tm.size) {
          au = (tm.get(TSS.ADDRESSU) ?? 1) & 7;
          av = (tm.get(TSS.ADDRESSV) ?? 1) & 7;
          aw = (tm.get(TSS.ADDRESSW) ?? 1) & 7;
          border = tm.get(TSS.BORDERCOLOR) ?? 0;
          magF = (tm.get(TSS.MAGFILTER) ?? 1) & 3;
          minF = (tm.get(TSS.MINFILTER) ?? 1) & 3;
          mipF = (tm.get(TSS.MIPFILTER) ?? 0) & 3;
          const lb = tm.get(TSS.MIPMAPLODBIAS);
          if (lb) lodBias = asFloat(lb);
          const ml = tm.get(TSS.MAXMIPLEVEL);
          if (ml && (ml >>> 0) > minLod) minLod = ml >>> 0;
          if (minF === 3 || magF === 3) maxAniso = Math.max(1, Math.min(16, tm.get(TSS.MAXANISOTROPY) ?? 1));
        }
      }
      if (minLod > 15) minLod = 15;
      const lvl0 = texRec.levels[0];
      const singleMipFast = ((texRec.levels.length <= 1 || mipF === 0) && minLod === 0 && maxAniso <= 1 && (minF >= 2) === (magF >= 2)) ? 1 : 0;
      const isoLinearTriFast = (!singleMipFast && maxAniso <= 1 && minF >= 2 && magF >= 2 && mipF === 2 && minLod === 0 && texRec.levels.length > 1) ? 1 : 0;
      const po2 = ((lvl0.w & (lvl0.w - 1)) === 0 && (lvl0.h & (lvl0.h - 1)) === 0) ? 1 : 0;
      const sflags = au | (av << 3) | (aw << 6) | (minF << 9) | (magF << 11) | (mipF << 13) | (maxAniso << 15) | (minLod << 20)
        | (srgb << 24) | (singleMipFast << 25) | (po2 << 26) | ((minF >= 2 ? 1 : 0) << 27) | (isoLinearTriFast << 28);
      i32[so] = texRec.descPtr;
      i32[so + 1] = sflags;
      f32[so + 2] = lodBias;
      i32[so + 3] = border ? (argbToRgbaU32(border) | 0) : 0;
    }
    return ptr;
  }

  // ================================================================
  // Dual-Pass Multiplicative Terrain Fusion (bit-exact P1 opaque intSM + P2 DESTCOLOR*SRC FF)
  // ================================================================
  drainP1Queue() {
    if (!this.p1Queue.length || this.p1Draining) return;
    this.p1Draining = true;
    const queue = this.p1Queue;
    const start = this.p1MatchIdx;
    this.p1Queue = [];
    this.p1MatchIdx = 0;
    try {
      for (let i = start; i < queue.length; i++) {
        const e = queue[i];
        const A = this.arena; A.views();
        A.u8.set(e.uVsSnap, this.scratchUniformVS);
        this.executeRawDraw(
          e.tgt, e.ds, e.type, e.primCount, e.di, e.vp,
          e.clipL, e.clipT, e.clipR, e.clipB, e.cull, e.depthBias, e.slopeBias, e.pointSprite,
          e.vsRec, e.psRec, e.zEnable, e.zWrite, e.stencilEnable, e.rhw, e.flat, this.scratchUniformVS,
          () => {
            const ptr = A.allocFrame(e.psLen);
            if (!ptr) return 0;
            A.views();
            A.u8.set(e.psSnap.subarray(0, e.psLen), ptr);
            // Fix up internal PS_CONST_PTR relative offset inside the snapped DRAW_PS block!
            if (e.psConstOff > 0) A.i32[(ptr + DRAW_PS.PS_CONST_PTR) >> 2] = ptr + e.psConstOff;
            for (const tid of e.texIds) this.pass.usedTextures.add(tid);
            return ptr;
          },
        );
      }
    } finally {
      for (let i = 0; i < queue.length; i++) this.p1Pool.push(queue[i]);
      this.p1Draining = false;
    }
  }

  /** Try to queue an opaque P1 terrain draw or fuse a matching P2 multiplicative terrain draw (opt-in: ORTHROS_SOFT_FUSE=1). */
  tryFuseTerrainDraw(tgt, ds, type, primCount, di, vp, clipL, clipT, clipR, clipB, cull, depthBias, slopeBias, pointSprite, info) {
    if (this.p1Draining || globalThis.ORTHROS_SOFT_FUSE !== 1) return false;
    const dev = this.dev;
    const curFvf = dev.api9 ? dev.fvf : dev.vertexShader;
    const curDecl = dev.api9 ? dev.vertexDecl : null;
    // 1. Check if incoming draw matches the next queued P1 entry as a multiplicative P2 pass!
    if (this.p1Queue.length > this.p1MatchIdx && !info.ps && info.psRec.analysis.intFF && !info.L.code && !info.rhw
      && info.zEnable && info.zFunc === 4 && !info.stencilEnable && (info.blendMode === 4 || info.blendMode === 5) && !info.srgbWrite
      && info.alphaTest === 0 && info.fog === 0 && !info.lighting && di.indexed && !di.isUP) {
      let mulCount = 0;
      const checkAlpha = (info.colorMask & 8) !== 0;
      for (let i = 0; i < info.stageCount && i < 4; i++) {
        const s = info.stages[i];
        if (!s || s.colorOp === TOP.DISABLE) break;
        const okOp = i === 0
          ? (s.colorOp === TOP.SELECTARG1 && s.colorArg1 === TA.TEXTURE)
          : (s.colorOp === TOP.MODULATE && ((s.colorArg1 === TA.TEXTURE && s.colorArg2 === TA.CURRENT) || (s.colorArg1 === TA.CURRENT && s.colorArg2 === TA.TEXTURE)));
        const okAlpha = !checkAlpha || (i === 0
          ? (s.alphaOp === TOP.SELECTARG1 && s.alphaArg1 === TA.TEXTURE)
          : (s.alphaOp === TOP.MODULATE && ((s.alphaArg1 === TA.TEXTURE && s.alphaArg2 === TA.CURRENT) || (s.alphaArg1 === TA.CURRENT && s.alphaArg2 === TA.TEXTURE))));
        if (!s.bound || s.cube || s.volume || s.projected || s.resultTemp || !okOp || !okAlpha) { mulCount = -1; break; }
        mulCount++;
      }
      if (mulCount >= 1 && mulCount <= 4) {
        const e = this.p1Queue[this.p1MatchIdx];
        const w0 = dev.transforms?.get(TS_WORLD) ?? IDENTITY;
        const vw = dev.transforms?.get(TS_VIEW) ?? IDENTITY;
        const pr = dev.transforms?.get(TS_PROJECTION) ?? IDENTITY;
        let same = e.tgt === tgt && e.ds === ds && e.type === type && e.primCount === primCount
          && e.di.idxPtr === di.idxPtr && e.di.idxIs32 === di.idxIs32 && e.di.startIdx === di.startIdx && e.di.baseVertex === di.baseVertex
          && e.cull === cull && e.colorMask === info.colorMask && e.depthBias === depthBias && e.slopeBias === slopeBias
          && e.clipL === clipL && e.clipT === clipT && e.clipR === clipR && e.clipB === clipB
          && e.vp.x === vp.x && e.vp.y === vp.y && e.vp.w === vp.w && e.vp.h === vp.h && e.vp.minZ === vp.minZ && e.vp.maxZ === vp.maxZ
          && e.fvf === curFvf && e.decl === curDecl && e.vsRec.vsOpts && e.psRec.psDesc;
        if (same) {
          for (let s = 0; s < 16; s++) {
            if (e.di.streamPtrs[s] !== di.streamPtrs[s] || e.di.streamStrides[s] !== di.streamStrides[s]) { same = false; break; }
          }
        }
        if (same) {
          for (let k = 0; k < 16; k++) {
            if (e.W[k] !== w0[k] || e.V[k] !== vw[k] || e.P[k] !== pr[k]) { same = false; break; }
          }
        }
        if (same) {
          for (let i = 0; i < mulCount; i++) {
            const tx = info.stages[i].tex;
            if (tx && tx.levelsClean !== true && this.p1QueueUsesTex(tx.id)) { same = false; break; }
            if (tx && this.pass.open && (this.pass.hasDraws || this.pass.clearFlags !== 0) && this.pass.target?.tex?.id === tx.id) { same = false; break; }
          }
        }
        if (same) {
          this.p1MatchIdx++;
          // Check if P2 stage 0 has identical UV generation & TEXMAT0 to P1 stage 0 -> alias s4 directly to OV.TEX0 (-2 varyings!)
          const p1s0 = e.vsRec.vsOpts.stages[0];
          const p2s0 = info.stages[0];
          let fuseAlias0 = !!(p1s0 && p2s0 && p1s0.tci === p2s0.tci && p1s0.ttff === p2s0.ttff);
          if (fuseAlias0 && (p2s0.ttff & 0xff)) {
            const tm0 = dev.transforms?.get(TS_TEXTURE0) ?? IDENTITY;
            for (let k = 0; k < 16; k++) {
              if (e.TM0[k] !== tm0[k]) { fuseAlias0 = false; break; }
            }
          }
          // Compile / fetch fused FF VS (stages 0..3 from P1, stages 4..4+mulCount-1 from P2)
          let p2StKey = fuseAlias0 ? 'a0:' : '';
          for (let i = 0; i < mulCount; i++) p2StKey += `${(i === 0 && fuseAlias0) ? 0 : info.stages[i].tci}/${(i === 0 && fuseAlias0) ? 0 : info.stages[i].ttff},`;
          const fVsKey = `${e.vsKey}|fm:${p2StKey}`;
          let fVsRec = this.vsCache.get(fVsKey);
          if (!fVsRec) {
            const tc = performance.now();
            const fStages = [];
            for (let i = 0; i < 4; i++) fStages.push(e.vsRec.vsOpts.stages[i] ?? { tci: i, ttff: 0 });
            for (let i = 0; i < mulCount; i++) {
              fStages.push((i === 0 && fuseAlias0) ? { tci: 0, ttff: 0 } : { tci: info.stages[i].tci, ttff: info.stages[i].ttff });
            }
            const bytes = compileFFVertexShader({ ...e.vsRec.vsOpts, stages: fStages }, this.arena.shared);
            const mod = new WebAssembly.Module(bytes);
            const inst = new WebAssembly.Instance(mod, { env: { mem: this.arena.memory } });
            fVsRec = { fn: inst.exports.vs_batch, maxVsConst: 256, usesConstIB: false, shaders: new Set() };
            this.vsCache.set(fVsKey, fVsRec);
            this.stats.vsCompiled++; this.stats.programs++;
            this.stats.compileMs += performance.now() - tc;
          }
          // Compile / fetch fused PS (P1 intSM + P2 multiplicative stages 4..4+mulCount-1)
          const fPsKey = `${e.psRec.psKey}|fm${mulCount}${fuseAlias0 ? 'a0' : ''}`;
          let fPsRec = this.psCache.get(fPsKey);
          if (!fPsRec) {
            const tc = performance.now();
            const compiled = compilePsPipeline({ ...e.psRec.psDesc, fuseMulCount: mulCount, fuseAlias0 }, this.arena.shared, this.log);
            const pipeIdx = this.pool.registerPipeline(compiled.bytes);
            const vo = compiled.analysis.varOffs;
            const varOffsPtr = vo.length ? this.res.mallocOrEvict(vo.length * 4) : 0;
            if (vo.length && !varOffsPtr) throw new Error('SoftArena OOM allocating fused pipeline varOffs');
            if (varOffsPtr) {
              this.arena.views();
              for (let i = 0; i < vo.length; i++) this.arena.i32[(varOffsPtr >> 2) + i] = vo[i];
            }
            fPsRec = { pipeIdx, varOffs: vo, varOffsPtr, analysis: compiled.analysis, shaders: new Set(e.psRec.shaders) };
            this.psCache.set(fPsKey, fPsRec);
            this.stats.psCompiled++; this.stats.programs++;
            this.stats.compileMs += performance.now() - tc;
          }
          // Build fused FFU (P1's FFU + P2's TEXMAT0..mulCount-1 placed into TEXMAT4..4+mulCount-1!)
          const A = this.arena; A.views();
          A.u8.set(e.uVsSnap, this.scratchUniformVS);
          const fo = this.scratchUniformVS >> 2;
          for (let i = fuseAlias0 ? 1 : 0; i < mulCount; i++) {
            if (info.stages[i].ttff & 0xff) {
              A.f32.set(dev.transforms?.get(TS_TEXTURE0 + i) ?? IDENTITY, fo + ((FFU.TEXMAT0 + (4 + i) * 64) >> 2));
            }
          }
          // Upload P2 textures BEFORE pass packing (protecting P1's textures too!)
          const p2Descs = [];
          const protect = this._drawProtect; protect.clear();
          for (const tid of e.texIds) protect.add(tid);
          for (let i = 0; i < mulCount; i++) if (info.stages[i].tex) protect.add(info.stages[i].tex.id);
          this.p1Draining = true;
          try {
            for (let i = 0; i < mulCount; i++) {
              const tx = info.stages[i].tex;
              if (this.pass.open && tx.levelsClean !== true && this.pass.usedTextures.has(tx.id)) this.flushPass();
              p2Descs.push(this.glTexture(tx, protect));
            }
            this.executeRawDraw(
              tgt, ds, type, primCount, e.di, vp,
              clipL, clipT, clipR, clipB, cull, depthBias, slopeBias, pointSprite,
              fVsRec, fPsRec, e.zEnable, e.zWrite || info.zWrite, false, false, e.flat, this.scratchUniformVS,
              () => {
                const ptr = A.allocFrame(e.psLen);
                if (!ptr) return 0;
                A.views();
                A.u8.set(e.psSnap.subarray(0, e.psLen), ptr);
                if (e.psConstOff > 0) A.i32[(ptr + DRAW_PS.PS_CONST_PTR) >> 2] = ptr + e.psConstOff;
                for (const tid of e.texIds) this.pass.usedTextures.add(tid);
                // Pack P2 stages 0..mulCount-1 into STAGES[4..4+mulCount-1]
                for (let i = 0; i < mulCount; i++) {
                  const st = info.stages[i], texRec = p2Descs[i];
                  this.pass.usedTextures.add(texRec.id);
                  const so = (ptr + DRAW_PS.STAGES + (4 + i) * 16) >> 2;
                  let au = 1, av = 1, aw = 1, minF = 1, magF = 1, mipF = 0, maxAniso = 1, minLod = st.tex.lod ?? 0, srgb = 0, lodBias = 0, border = 0;
                  if (dev.api9) {
                    const sm = dev.samplers?.[i];
                    if (sm && sm.size) {
                      au = (sm.get(1) ?? 1) & 7; av = (sm.get(2) ?? 1) & 7; aw = (sm.get(3) ?? 1) & 7; border = sm.get(4) ?? 0;
                      magF = (sm.get(5) ?? 1) & 3; minF = (sm.get(6) ?? 1) & 3; mipF = (sm.get(7) ?? 0) & 3;
                      const lb = sm.get(8); if (lb) lodBias = asFloat(lb);
                      const ml = sm.get(9); if (ml && (ml >>> 0) > minLod) minLod = ml >>> 0;
                      if (minF === 3 || magF === 3) maxAniso = Math.max(1, Math.min(16, sm.get(10) ?? 1));
                      srgb = sm.get(11) ? 1 : 0;
                    }
                  } else {
                    const tm = dev.tss?.[i];
                    if (tm && tm.size) {
                      au = (tm.get(TSS.ADDRESSU) ?? 1) & 7; av = (tm.get(TSS.ADDRESSV) ?? 1) & 7; aw = (tm.get(TSS.ADDRESSW) ?? 1) & 7; border = tm.get(TSS.BORDERCOLOR) ?? 0;
                      magF = (tm.get(TSS.MAGFILTER) ?? 1) & 3; minF = (tm.get(TSS.MINFILTER) ?? 1) & 3; mipF = (tm.get(TSS.MIPFILTER) ?? 0) & 3;
                      const lb = tm.get(TSS.MIPMAPLODBIAS); if (lb) lodBias = asFloat(lb);
                      const ml = tm.get(TSS.MAXMIPLEVEL); if (ml && (ml >>> 0) > minLod) minLod = ml >>> 0;
                      if (minF === 3 || magF === 3) maxAniso = Math.max(1, Math.min(16, tm.get(TSS.MAXANISOTROPY) ?? 1));
                    }
                  }
                  if (minLod > 15) minLod = 15;
                  const lvl0 = texRec.levels[0];
                  const singleMipFast = ((texRec.levels.length <= 1 || mipF === 0) && minLod === 0 && maxAniso <= 1 && (minF >= 2) === (magF >= 2)) ? 1 : 0;
                  const isoLinearTriFast = (!singleMipFast && maxAniso <= 1 && minF >= 2 && magF >= 2 && mipF === 2 && minLod === 0 && texRec.levels.length > 1) ? 1 : 0;
                  const po2 = ((lvl0.w & (lvl0.w - 1)) === 0 && (lvl0.h & (lvl0.h - 1)) === 0) ? 1 : 0;
                  const sflags = au | (av << 3) | (aw << 6) | (minF << 9) | (magF << 11) | (mipF << 13) | (maxAniso << 15) | (minLod << 20)
                    | (srgb << 24) | (singleMipFast << 25) | (po2 << 26) | ((minF >= 2 ? 1 : 0) << 27) | (isoLinearTriFast << 28);
                  A.i32[so] = texRec.descPtr;
                  A.i32[so + 1] = sflags;
                  A.f32[so + 2] = lodBias;
                  A.i32[so + 3] = border ? (argbToRgbaU32(border) | 0) : 0;
                }
                return ptr;
              },
            );
          } finally {
            this.p1Draining = false;
          }
          this.fusedDraws++;
          if (this.p1MatchIdx >= this.p1Queue.length) {
            for (let i = 0; i < this.p1Queue.length; i++) this.p1Pool.push(this.p1Queue[i]);
            this.p1Queue.length = 0; this.p1MatchIdx = 0;
          }
          return true;
        }
      }
      // Did not match P2 -> drain remaining unconsumed P1 draws before continuing!
      this.drainP1Queue();
    }

    // 2. Check if incoming draw is a P1 opaque intSM terrain candidate to queue!
    if (this.p1MatchIdx > 0) this.drainP1Queue();
    const isP1 = di.indexed && !di.isUP && primCount > 0 && info.ps && info.psRec.analysis.intSM && !info.L.code && !info.rhw
      && info.zEnable && info.zWrite && info.zFunc === 4 && !info.stencilEnable && info.blendMode === 0 && !info.srgbWrite
      && (info.psRec.analysis.usedSamplers & 0xf0) === 0 && info.alphaTest === 0 && info.fog === 0 && !info.lighting
      && info.vsRec.vsOpts && info.psRec.psDesc && this.p1Queue.length < 256;
    if (!isP1) {
      if (this.p1Queue.length) this.drainP1Queue();
      return false;
    }
    if (this.p1Queue.length > 0 && (this.p1Queue[0].tgt !== tgt || this.p1Queue[0].ds !== ds)) this.drainP1Queue();
    // If the exact same mesh is drawn a second time before P2 arrives, drain earlier queued P1 draws first
    // so P2 fuses with the latest write rather than an earlier overwritten draw!
    for (let i = 0; i < this.p1Queue.length; i++) {
      const q = this.p1Queue[i];
      if (q.di.idxPtr === di.idxPtr && q.di.startIdx === di.startIdx && q.di.baseVertex === di.baseVertex
        && q.primCount === primCount && q.di.streamPtrs[0] === di.streamPtrs[0]) {
        this.drainP1Queue();
        break;
      }
    }

    // Pre-upload P1 textures BEFORE taking a Frame Arena snapshot (so packPSState cannot drain/flush mid-snapshot!)
    const usedMask = info.psRec.analysis.usedSamplers ?? 0;
    const prot = this._drawProtect; prot.clear();
    for (let m = usedMask; m; m &= m - 1) {
      const i = 31 - Math.clz32(m & -m);
      if (info.stages[i]?.bound && info.stages[i].tex) prot.add(info.stages[i].tex.id);
    }
    for (let m = usedMask; m; m &= m - 1) {
      const i = 31 - Math.clz32(m & -m);
      const st = info.stages[i];
      if (!st?.bound || !st.tex) continue;
      const tex = st.tex;
      if (this.pass.open && (this.pass.hasDraws || this.pass.clearFlags !== 0) && this.pass.target?.tex?.id === tex.id) this.flushPass();
      else if (this.pass.open && tex.levelsClean !== true && this.pass.usedTextures.has(tex.id)) this.flushPass();
      this.glTexture(tex, prot);
    }

    // Snapshot VS uniforms & PS state into a pooled entry (zero per-draw heap allocations!)
    this.beginPass(tgt, ds);
    const uVsPtr = this.packVSUniforms(info, vp);
    const A = this.arena; A.views();
    const savedFramePtr = A.framePtr, savedSlot = A.frameSlot;
    const savedLastKey = this.lastDrawPsKey, savedLastPtr = this.lastDrawPsPtr;
    this.lastDrawPsKey = ''; this.lastDrawPsPtr = 0;
    const psPtr = this.packPSState(info);
    if (psPtr <= 0 || A.frameSlot !== savedSlot) {
      this.lastDrawPsKey = savedLastKey; this.lastDrawPsPtr = savedLastPtr;
      this.drainP1Queue();
      return false;
    }
    A.views();
    const psBytes = A.framePtr - psPtr;
    const psConstPtr = A.i32[(psPtr + DRAW_PS.PS_CONST_PTR) >> 2];
    const psConstOff = psConstPtr ? (psConstPtr - psPtr) : 0;
    let ent = this.p1Pool.pop();
    if (!ent) {
      ent = {
        di: { indexed: true, idxPtr: 0, idxIs32: false, startIdx: 0, baseVertex: 0, streamPtrs: new Int32Array(16), streamStrides: new Int32Array(16), vertCountDirect: 0 },
        vp: { x: 0, y: 0, w: 0, h: 0, minZ: 0, maxZ: 1 },
        W: new Float32Array(16), V: new Float32Array(16), P: new Float32Array(16), TM0: new Float32Array(16),
        uVsSnap: new Uint8Array(FFU.LIGHTS), psSnap: new Uint8Array(Math.max(DRAW_PS.BYTES + 1024, psBytes)),
        texIds: [],
      };
    }
    if (ent.psSnap.byteLength < psBytes) ent.psSnap = new Uint8Array(psBytes);
    ent.uVsSnap.set(A.u8.subarray(uVsPtr, uVsPtr + FFU.LIGHTS));
    ent.psSnap.set(A.u8.subarray(psPtr, psPtr + psBytes));
    ent.psLen = psBytes;
    ent.psConstOff = psConstOff;
    // Rewind Frame Arena cursor (we didn't commit this draw yet!)
    A.framePtr = savedFramePtr;
    this.lastDrawPsKey = savedLastKey; this.lastDrawPsPtr = savedLastPtr;
    ent.texIds.length = 0;
    for (let m = usedMask; m; m &= m - 1) {
      const i = 31 - Math.clz32(m & -m);
      if (info.stages[i]?.tex) ent.texIds.push(info.stages[i].tex.id);
    }
    ent.tgt = tgt; ent.ds = ds; ent.type = type; ent.primCount = primCount;
    ent.di.idxPtr = di.idxPtr; ent.di.idxIs32 = di.idxIs32; ent.di.startIdx = di.startIdx; ent.di.baseVertex = di.baseVertex;
    ent.di.streamPtrs.set(di.streamPtrs); ent.di.streamStrides.set(di.streamStrides);
    ent.vp.x = vp.x; ent.vp.y = vp.y; ent.vp.w = vp.w; ent.vp.h = vp.h; ent.vp.minZ = vp.minZ ?? 0; ent.vp.maxZ = vp.maxZ ?? 1;
    ent.clipL = clipL; ent.clipT = clipT; ent.clipR = clipR; ent.clipB = clipB;
    ent.cull = cull; ent.depthBias = depthBias; ent.slopeBias = slopeBias; ent.pointSprite = pointSprite;
    ent.colorMask = info.colorMask; ent.fvf = curFvf; ent.decl = curDecl; ent.vsKey = info.vsKey;
    ent.vsRec = info.vsRec; ent.psRec = info.psRec; ent.zEnable = info.zEnable; ent.zWrite = info.zWrite;
    ent.stencilEnable = false; ent.rhw = false; ent.flat = info.flat;
    ent.W.set(dev.transforms?.get(TS_WORLD) ?? IDENTITY);
    ent.V.set(dev.transforms?.get(TS_VIEW) ?? IDENTITY);
    ent.P.set(dev.transforms?.get(TS_PROJECTION) ?? IDENTITY);
    ent.TM0.set(dev.transforms?.get(TS_TEXTURE0) ?? IDENTITY);
    this.p1Queue.push(ent);
    return true;
  }

  /** Core VS transform + triangle setup/binning shared by normal, drained, and fused terrain draws. */
  executeRawDraw(tgt, ds, type, primCount, { indexed, idxPtr, idxIs32, startIdx, baseVertex, streamPtrs, streamStrides, vertCountDirect }, vp, clipL, clipT, clipR, clipB, cull, depthBias, slopeBias, pointSprite, vsRec, psRec, zEnable, zWrite, stencilEnable, rhw, flat, uVsPtr, packStateFn) {
    const A = this.arena; A.views();
    for (let s = 0; s < 16; s++) {
      A.i32[(this.scratchStreamPtrs >> 2) + s] = streamPtrs[s] ?? 0;
      A.i32[(this.scratchStreamStrides >> 2) + s] = streamStrides[s] ?? 0;
    }

    const totalIndices = this.vertexCount(type, primCount);
    let idxMode = 0, subIdx = 0, useIdxPtr = 0, useIdxStart = 0;
    if (!indexed) {
      const nv = vertCountDirect;
      const outVertPtr = this.ensureScratch(this.scratchVerts, Math.max(4, nv + 3) * OUT_VERT_BYTES);
      vsRec.fn(this.scratchStreamPtrs, this.scratchStreamStrides, 0, 0, 0, startIdx, nv, uVsPtr, outVertPtr);
      idxMode = 0; subIdx = 0;
    } else {
      this.geom.scan_indices(idxPtr, idxIs32 ? 1 : 0, startIdx, totalIndices, this.scratchScanOut);
      A.views();
      const lo = A.i32[this.scratchScanOut >> 2] >>> 0;
      const hi = A.i32[(this.scratchScanOut >> 2) + 1] >>> 0;
      const span = hi >= lo ? (hi - lo + 1) : 0;
      if (span <= 0) return;
      if (span <= totalIndices * 2 && span <= 262144) {
        const outVertPtr = this.ensureScratch(this.scratchVerts, Math.max(4, span + 3) * OUT_VERT_BYTES);
        vsRec.fn(this.scratchStreamPtrs, this.scratchStreamStrides, 0, 0, 0, Math.max(0, (baseVertex | 0) + lo), span, uVsPtr, outVertPtr);
        idxMode = idxIs32 ? 2 : 1;
        subIdx = lo;
        useIdxPtr = idxPtr;
        useIdxStart = startIdx;
      } else {
        const remap = new Map();
        const unique = [];
        const remappedIdx = new Uint32Array(totalIndices);
        for (let i = 0; i < totalIndices; i++) {
          const raw = idxIs32 ? A.u32[(idxPtr >> 2) + startIdx + i] : (A.u8[idxPtr + (startIdx + i) * 2] | (A.u8[idxPtr + (startIdx + i) * 2 + 1] << 8));
          let slot = remap.get(raw);
          if (slot === undefined) { slot = unique.length; remap.set(raw, slot); unique.push(Math.max(0, (baseVertex | 0) + raw)); }
          remappedIdx[i] = slot;
        }
        const remPtr = this.ensureScratch(this.scratchRemap, (unique.length + totalIndices) * 4);
        const uniqPtr = remPtr, rIdxPtr = remPtr + unique.length * 4;
        A.views();
        for (let i = 0; i < unique.length; i++) A.i32[(uniqPtr >> 2) + i] = unique[i];
        A.u32.set(remappedIdx, rIdxPtr >> 2);
        const outVertPtr = this.ensureScratch(this.scratchVerts, Math.max(4, unique.length + 3) * OUT_VERT_BYTES);
        vsRec.fn(this.scratchStreamPtrs, this.scratchStreamStrides, uniqPtr, 3, 0, 0, unique.length, uVsPtr, outVertPtr);
        idxMode = 3;
        subIdx = 0;
        useIdxPtr = rIdxPtr;
        useIdxStart = 0;
      }
    }

    let primStart = 0;
    while (primStart < primCount) {
      this.beginPass(tgt, ds);
      let drawStatePtr = packStateFn();
      if (drawStatePtr <= 0) {
        if (drawStatePtr === 0) this.flushPass();
        this.beginPass(tgt, ds);
        drawStatePtr = packStateFn();
        if (drawStatePtr <= 0) throw new Error('SoftRenderer Frame Arena too small for DrawPSState');
      }

      const P = this.pass;
      P.hasDraws = true;
      if (zEnable) P.usedDepth = true;
      if (zWrite) P.wroteDepth = true;
      if (stencilEnable) { P.usedStencil = true; P.wroteStencil = true; }

      A.views();
      const sp = this.scratchSetupParams >> 2, i32 = A.i32, f32 = A.f32;
      i32[sp + (SP.VERTS_PTR >> 2)] = this.scratchVerts.ptr;
      i32[sp + (SP.IDX_PTR >> 2)] = useIdxPtr;
      i32[sp + (SP.IDX_MODE >> 2)] = idxMode;
      i32[sp + (SP.IDX_START >> 2)] = useIdxStart;
      i32[sp + (SP.IDX_SUB >> 2)] = subIdx;
      i32[sp + (SP.PRIM_TYPE >> 2)] = type;
      i32[sp + (SP.PRIM_START >> 2)] = primStart;
      i32[sp + (SP.PRIM_COUNT >> 2)] = primCount;
      i32[sp + (SP.PIPE_IDX >> 2)] = psRec.pipeIdx;
      i32[sp + (SP.DRAW_STATE >> 2)] = drawStatePtr;
      f32[sp + (SP.VP_X >> 2)] = vp.x; f32[sp + (SP.VP_Y >> 2)] = vp.y;
      f32[sp + (SP.VP_W >> 2)] = vp.w; f32[sp + (SP.VP_H >> 2)] = vp.h;
      f32[sp + (SP.VP_MINZ >> 2)] = vp.minZ ?? 0; f32[sp + (SP.VP_MAXZ >> 2)] = vp.maxZ ?? 1;
      i32[sp + (SP.CLIP_L >> 2)] = clipL; i32[sp + (SP.CLIP_T >> 2)] = clipT;
      i32[sp + (SP.CLIP_R >> 2)] = clipR; i32[sp + (SP.CLIP_B >> 2)] = clipB;
      i32[sp + (SP.RHW >> 2)] = rhw ? 1 : 0;
      i32[sp + (SP.CULL >> 2)] = cull;
      i32[sp + (SP.FLAT >> 2)] = flat ? 1 : 0;
      f32[sp + (SP.DEPTH_BIAS >> 2)] = depthBias;
      f32[sp + (SP.SLOPE_BIAS >> 2)] = slopeBias;
      i32[sp + (SP.POINT_SPRITE >> 2)] = pointSprite;
      i32[sp + (SP.VAR_OFFS_PTR >> 2)] = psRec.varOffsPtr;
      i32[sp + (SP.VAR_COUNT >> 2)] = psRec.varOffs.length;
      i32[sp + (SP.TILE_COLS >> 2)] = P.tileCols;
      i32[sp + (SP.TILE_ROWS >> 2)] = P.tileRows;
      i32[sp + (SP.BIN_HEADS >> 2)] = P.binHeadsPtr;
      i32[sp + (SP.BIN_TAILS >> 2)] = P.binTailsPtr;
      i32[sp + (SP.TILE_ACTIVE >> 2)] = P.tileActivePtr;
      i32[sp + (SP.ARENA_PTR_LOC >> 2)] = this.scratchArenaCursor;
      i32[sp + (SP.CLIP_BUF >> 2)] = this.scratchClipBuf;
      i32[sp + (SP.TRIS_EMITTED >> 2)] = 0;
      i32[sp + (SP.ARENA_END >> 2)] = A.frameEnd;
      const startFramePtr = A.framePtr;
      i32[this.scratchArenaCursor >> 2] = startFramePtr;

      const nextPrim = this.geom.setup_and_bin(this.scratchSetupParams);
      A.views();
      A.framePtr = i32[this.scratchArenaCursor >> 2];
      this.stats.tris += i32[sp + (SP.TRIS_EMITTED >> 2)];

      if (nextPrim < primCount) {
        if (nextPrim === primStart && startFramePtr <= P.initFramePtr + DRAW_PS.BYTES + 1024) {
          throw new Error(`SoftRenderer Frame Arena too small for single primitive (${A.frameEnd - A.frameBase} B)`);
        }
        this.flushPass();
        primStart = nextPrim;
      } else {
        break;
      }
    }
    this.stats.draws++;
    this.frameDraws++;
  }

  // ================================================================
  // Draw Submission (shared frontend for all 4 D3D draw entry points)
  // ================================================================
  submitDraw(type, primCount, di) {
    if (primCount <= 0) return;
    const t0 = performance.now(), rastBefore = this.stats.rasterMs, cmpBefore = this.stats.compileMs;
    const dev = this.dev;
    const rtSurf = dev.renderTarget ?? dev.backBuffers[0];
    if (!rtSurf) return;
    const isBack = dev.backBuffers.includes(rtSurf);
    const tgt = this.res.ensureTarget(rtSurf, isBack);
    const ds = dev.depthTarget ? this.res.ensureDepth(dev.depthTarget) : null;

    // Compute viewport & clip rect BEFORE VS so vs_batch pre-projects with exact identical viewport!
    const vp = dev.viewport ?? { x: 0, y: 0, w: tgt.w, h: tgt.h, minZ: 0, maxZ: 1 };
    let clipL = Math.max(0, vp.x | 0), clipT = Math.max(0, vp.y | 0);
    let clipR = Math.min(tgt.w, (vp.x + vp.w) | 0), clipB = Math.min(tgt.h, (vp.y + vp.h) | 0);
    if (dev.api9 && this.rs(RS9.SCISSORTESTENABLE, 0) && dev.scissor) {
      clipL = Math.max(clipL, dev.scissor.l | 0); clipT = Math.max(clipT, dev.scissor.t | 0);
      clipR = Math.min(clipR, dev.scissor.r | 0); clipB = Math.min(clipB, dev.scissor.b | 0);
    }
    if (clipL >= clipR || clipT >= clipB) return;

    const cull = globalThis.ORTHROS_NO_CULL ? 1 : this.rs(RS.CULLMODE, 3);
    const depthBias = dev.api9 ? this.rsF(RS9.DEPTHBIAS) : -this.rs(RS.ZBIAS, 0) / 16777216;
    const slopeBias = dev.api9 ? this.rsF(RS9.SLOPESCALEDEPTHBIAS) : 0;
    const pointSprite = this.rs(RS.POINTSPRITEENABLE, 0) ? 1 : 0;

    const info = this.resolveDrawPipelines(tgt, ds);
    if (this.tryFuseTerrainDraw(tgt, ds, type, primCount, di, vp, clipL, clipT, clipR, clipB, cull, depthBias, slopeBias, pointSprite, info)) {
      this.stats.frontendMs += Math.max(0, (performance.now() - t0) - (this.stats.rasterMs - rastBefore) - (this.stats.compileMs - cmpBefore));
      return;
    }

    this.beginPass(tgt, ds);
    const uVsPtr = this.packVSUniforms(info, vp);
    this.executeRawDraw(
      tgt, ds, type, primCount, di, vp,
      clipL, clipT, clipR, clipB, cull, depthBias, slopeBias, pointSprite,
      info.vsRec, info.psRec, info.zEnable, info.zWrite, info.stencilEnable, info.rhw, info.flat, uVsPtr,
      () => this.packPSState(info),
    );
    this.kickIdleHelpers();
    this.stats.frontendMs += Math.max(0, (performance.now() - t0) - (this.stats.rasterMs - rastBefore) - (this.stats.compileMs - cmpBefore));
  }

  /** Collect bound vertex buffer stream pointers & strides into reusable scratch arrays (zero per-draw alloc!). */
  bindStreams(instIdx = -1) {
    const dev = this.dev, ptrs = this._ptrs16, strides = this._strides16;
    ptrs.fill(0); strides.fill(0);
    const sl = dev.streams?.length ?? 0;
    let any = false;
    for (let i = 0; i < sl && i < 16; i++) {
      const s = dev.streams[i];
      if (!s || !s.vb) continue;
      const vb = this.comImpl(s.vb);
      if (!vb) continue;
      const bRec = this.glBuffer(vb, 'vb');
      const div = instIdx >= 0 ? streamDivisor(s) : 0;
      const extraOff = div > 0 ? Math.floor(instIdx / div) * (s.stride || 0) : 0;
      ptrs[i] = bRec.ptr + (s.offset ?? 0) + extraOff;
      strides[i] = div > 0 ? 0 : (s.stride || 0);
      any = true;
    }
    return any;
  }

  drawPrimitive(type, start, count) {
    if (count <= 0 || !this.bindStreams(-1)) return;
    const di = this._drawInfo;
    di.indexed = false; di.isUP = false; di.idxPtr = 0; di.idxIs32 = false; di.startIdx = start; di.baseVertex = 0; di.vertCountDirect = this.vertexCount(type, count);
    this.submitDraw(type, count, di);
  }

  drawIndexedPrimitive(type, minIdx, numV, start, count, baseVertex = this.dev.indices?.base ?? 0) {
    if (count <= 0) return;
    const dev = this.dev;
    const ib = this.comImpl(dev.indices?.ib);
    if (!ib) return;
    const ibRec = this.glBuffer(ib, 'ib');
    const idxIs32 = ib.fmt !== FMT.INDEX16;
    const inst = dev.freqMask ? instanceCount(dev) : -1;
    if (inst === 0) return;
    const di = this._drawInfo;
    di.indexed = true; di.isUP = false; di.idxPtr = ibRec.ptr; di.idxIs32 = idxIs32; di.startIdx = start; di.baseVertex = baseVertex; di.vertCountDirect = 0;
    if (inst < 0) {
      if (!this.bindStreams(-1)) return;
      this.submitDraw(type, count, di);
    } else {
      for (let k = 0; k < inst; k++) {
        if (!this.bindStreams(k)) return;
        this.submitDraw(type, count, di);
      }
    }
    void minIdx; void numV;
  }

  drawPrimitiveUP(type, count, data, stride) {
    if (count <= 0 || stride < 0) return;
    const nv = this.vertexCount(type, count);
    const bytes = stride > 0 ? nv * stride : Math.max(64, this.currentLayout().layout.stride || 64);
    if (bytes <= 0) return;
    const vbPtr = this.ensureScratch(this.scratchUpVB, bytes);
    const A = this.arena; A.views();
    if (typeof data === 'number') A.u8.set(this.mem.u8.subarray(data >>> 0, (data >>> 0) + bytes), vbPtr);
    else A.u8.set(data.subarray(0, bytes), vbPtr);
    this._ptrs16.fill(0); this._strides16.fill(0);
    this._ptrs16[0] = vbPtr; this._strides16[0] = stride;
    const di = this._drawInfo;
    di.indexed = false; di.isUP = true; di.idxPtr = 0; di.idxIs32 = false; di.startIdx = 0; di.baseVertex = 0; di.vertCountDirect = nv;
    this.submitDraw(type, count, di);
  }

  drawIndexedPrimitiveUP(type, minIdx, numV, count, idx, ifmt, data, stride) {
    if (count <= 0 || stride < 0) return;
    const nv = this.vertexCount(type, count), idxIs32 = ifmt !== FMT.INDEX16;
    const vBytes = stride > 0 ? (minIdx + numV) * stride : Math.max(64, this.currentLayout().layout.stride || 64);
    const iBytes = nv * (idxIs32 ? 4 : 2);
    if (vBytes <= 0 || iBytes <= 0) return;
    const vbPtr = this.ensureScratch(this.scratchUpVB, vBytes);
    const ibPtr = this.ensureScratch(this.scratchUpIB, iBytes);
    const A = this.arena; A.views();
    if (typeof data === 'number') A.u8.set(this.mem.u8.subarray(data >>> 0, (data >>> 0) + vBytes), vbPtr);
    else A.u8.set(data.subarray(0, vBytes), vbPtr);
    if (typeof idx === 'number') A.u8.set(this.mem.u8.subarray(idx >>> 0, (idx >>> 0) + iBytes), ibPtr);
    else A.u8.set(idx.subarray(0, iBytes), ibPtr);
    this._ptrs16.fill(0); this._strides16.fill(0);
    this._ptrs16[0] = vbPtr; this._strides16[0] = stride;
    const di = this._drawInfo;
    di.indexed = true; di.isUP = true; di.idxPtr = ibPtr; di.idxIs32 = idxIs32; di.startIdx = 0; di.baseVertex = 0; di.vertCountDirect = 0;
    this.submitDraw(type, count, di);
  }

  // ================================================================
  // Present (2D Canvas / ImageBitmap — ZERO WebGL!)
  // ================================================================
  present() {
    if (this.p1Queue.length) this.drainP1Queue();
    const t0 = performance.now();
    const dev = this.dev;
    const bb = dev.backBuffers[0];
    if (!bb) { this.frame++; return; }
    const bf = this.res.ensureTarget(bb, true);
    // Flush active pass synchronously (discard depth/stencil if D3DPRESENTFLAG_DISCARD_DEPTHSTENCIL is set!)
    const discardDS = (dev.pp?.flags & 2) ? 3 : 0;
    if (this.pass.open) this.flushPass(false, true, discardDS);
    else this.waitInFlight();

    // Present to 2D OffscreenCanvas (no WebGL context needed!)
    if (this.ctx2d && this.canvas) {
      const w = bf.w, h = bf.h;
      if (this.canvas.width !== w || this.canvas.height !== h) {
        this.canvas.width = w; this.canvas.height = h;
      }
      const needBytes = w * h * 4;
      if (!this.imgData || this.imgData.width !== w || this.imgData.height !== h) {
        this.imgBuf = new Uint8ClampedArray(needBytes);
        this.imgU32 = new Uint32Array(this.imgBuf.buffer);
        this.imgData = new ImageData(this.imgBuf, w, h);
      }
      const A = this.arena; A.views();
      if (this.gammaActive) {
        const u8 = A.u8, dst = this.imgBuf, p0 = bf.ptr;
        for (let i = 0; i < needBytes; i += 4) {
          dst[i] = u8[LUT_GAMMA + (u8[p0 + i] << 2)];
          dst[i + 1] = u8[LUT_GAMMA + (u8[p0 + i + 1] << 2) + 1];
          dst[i + 2] = u8[LUT_GAMMA + (u8[p0 + i + 2] << 2) + 2];
          dst[i + 3] = 255;
        }
      } else {
        this.imgBuf.set(A.u8.subarray(bf.ptr, bf.ptr + needBytes));
        // Ensure opaque alpha for canvas 2D presentation (back buffer alpha may be < 255 in D3D games!)
        const u32 = this.imgU32;
        for (let i = 0; i < u32.length; i++) u32[i] |= 0xff000000;
      }
      this.ctx2d.putImageData(this.imgData, 0, 0);
    }

    // Flipping chain rotation (matches WebGLDevice.present!)
    if (dev.backBuffers.length > 1 && dev.pp.swap !== 3 && globalThis.ORTHROS_FLIP_ROTATE !== 0) {
      const ids = dev.backBuffers.map((b) => b.id);
      const first = this.res.targets.get(ids[0]);
      for (let i = 0; i < ids.length - 1; i++) {
        const next = this.res.targets.get(ids[i + 1]);
        if (next) this.res.targets.set(ids[i], next); else this.res.targets.delete(ids[i]);
      }
      if (first) this.res.targets.set(ids[ids.length - 1], first); else this.res.targets.delete(ids[ids.length - 1]);
    }

    if (this.captureAt && this.frame === this.captureAt && this.dump) {
      const rgba = this.res.readTargetRgba8(bf);
      this.dump(`frame-${this.frame}.png`, bf.w, bf.h, rgba);
      this.captureAt = 0;
    }
    if (this.countFrames > 0) {
      this.countFrames--;
      this.log(`d3d-soft: frame ${this.frame}: ${this.frameDraws} draws, ${this.stats.passes} passes`);
    }

    this.frame++;
    this.frameDraws = 0;
    this.stats.uploads = this.res.stats.uploads;
    this.stats.readbacks = this.res.stats.readbacks;
    this.stats.blits = this.res.stats.blits;
    this.stats.presentMs += performance.now() - t0;
  }

  applyGammaInPlace(bf) {
    const A = this.arena; A.views();
    const u8 = A.u8, p0 = bf.ptr, end = p0 + bf.w * bf.h * 4;
    for (let p = p0; p < end; p += 4) {
      u8[p] = u8[LUT_GAMMA + (u8[p] << 2)];
      u8[p + 1] = u8[LUT_GAMMA + (u8[p + 1] << 2) + 1];
      u8[p + 2] = u8[LUT_GAMMA + (u8[p + 2] << 2) + 2];
    }
  }

  // ================================================================
  // Lifecycle, Readbacks, StretchRect, CopyRects, Gamma
  // ================================================================
  reset(dev) {
    this.flushPass(false, true, 3);
    this.dev = dev;
    this.res.dropTargets();
    if (this.canvas && dev?.pp?.width && dev?.pp?.height) {
      this.canvas.width = dev.pp.width;
      this.canvas.height = dev.pp.height;
    }
    this.imgData = null; this.imgBuf = null;
    this.lastResolvedInfo = null;
  }

  destroy() {
    this.flushPass(false, true, 3);
    this.devices?.delete(this);
    if (this.owner.open === this) this.owner.open = null;
    if (this.owner.inFlight === this) this.owner.inFlight = null;
    this.res.destroyAll();
    this.arena.free(this.scratchStreamPtrs, 128);
    this.arena.free(this.scratchStreamStrides, 128);
    this.arena.free(this.scratchScanOut, 64);
    this.arena.free(this.scratchSetupParams, 256);
    this.arena.free(this.scratchArenaCursor, 64);
    this.arena.free(this.scratchClipBuf, 32768);
    this.arena.free(this.scratchUniformVS, SHU.BYTES);
    if (this.scratchUpVB.ptr) this.arena.free(this.scratchUpVB.ptr, this.scratchUpVB.len);
    if (this.scratchUpIB.ptr) this.arena.free(this.scratchUpIB.ptr, this.scratchUpIB.len);
    if (this.scratchRemap.ptr) this.arena.free(this.scratchRemap.ptr, this.scratchRemap.len);
    if (this.scratchVerts.ptr) this.arena.free(this.scratchVerts.ptr, this.scratchVerts.len);
    if (this.ownsCaches) {
      for (const r of this.psCache.values()) if (r.varOffsPtr) this.arena.free(r.varOffsPtr, r.varOffs.length * 4);
      this.vsCache.clear(); this.psCache.clear();
    }
  }

  destroyResource(r) {
    if (!r) return;
    this.flushPass(false, true);
    this.res.destroyResource(r);
  }

  bufferUpdated(b, start = 0, size = b.length) {
    if (!b) return;
    if (this.p1Queue.length) this.drainP1Queue();
    const end = Math.min(b.length, start + size);
    if (!b.dirtyRange) { b.dirtyRange = true; b.dirtyLo = start; b.dirtyHi = end; }
    else { if (start < b.dirtyLo) b.dirtyLo = start; if (end > b.dirtyHi) b.dirtyHi = end; }
    b.dirty = true;
  }

  deleteVertexShader(sh) {
    if (!sh) return;
    for (const [k, r] of this.vsCache) {
      if (r.shaders.delete(sh) && r.shaders.size === 0) {
        this.vsCache.delete(k);
        for (const d of this.devices ?? [this]) { d.lastResolvedInfo = null; }
      }
    }
  }
  deletePixelShader(sh) {
    if (!sh) return;
    for (const [k, r] of this.psCache) {
      if (r.shaders.delete(sh) && r.shaders.size === 0) {
        if (this.owner.open) this.owner.open.flushPass(false, true);
        if (this.owner.inFlight) this.owner.inFlight.waitInFlight();
        else this.waitInFlight();
        this.pool.releasePipeline(r.pipeIdx);
        if (r.varOffsPtr) this.arena.free(r.varOffsPtr, r.varOffs.length * 4);
        this.psCache.delete(k);
        for (const d of this.devices ?? [this]) { d.lastResolvedInfo = null; }
      }
    }
  }

  readbackSurface(s) {
    this.flushPass(false, true);
    this.res.ensureTarget(s, this.dev.backBuffers.includes(s));
    this.res.readbackSurface(s, this.dev.proc);
  }

  /** Read back buffer 0 in GL bottom-up RGBA8 layout (matches WebGLDevice.readBackBuffer for compareFrames!). */
  readBackBuffer() {
    this.flushPass(false, true);
    const bb = this.dev.backBuffers[0];
    const bf = this.res.ensureTarget(bb, true);
    const topDown = this.res.readTargetRgba8(bf);
    const w = bf.w, h = bf.h, row = w * 4, px = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) px.set(topDown.subarray((h - 1 - y) * row, (h - y) * row), y * row);
    return { w, h, px };
  }

  /** Read back buffer 0 in top-down D3D RGBA8 layout (for PNG dumps / benchmarks). */
  readBackBufferTopDown() {
    this.flushPass(false, true);
    const bb = this.dev.backBuffers[0];
    const bf = this.res.ensureTarget(bb, true);
    return { w: bf.w, h: bf.h, px: this.res.readTargetRgba8(bf) };
  }

  readbackFrontBuffer(s) {
    const b = this.dev.backBuffers[0];
    this.readbackSurface(b);
    if (b.mem && b.fmt === s.fmt) this.mem.copy(s.ensureMem(this.dev.proc), b.mem, Math.min(b.bytes, s.bytes));
  }

  stretchRect(src, sr, dst, dr, filter) {
    this.flushPass(false, true);
    return this.res.stretchRect(src, sr, dst, dr, filter, this.dev.backBuffers.includes(dst));
  }

  colorFill(dst, rect, color) {
    this.flushPass(false, true);
    const tgt = this.res.ensureTarget(dst, this.dev.backBuffers.includes(dst));
    const A = this.arena; A.views();
    const l = !rect ? 0 : typeof rect === 'number' ? this.mem.readS32(rect) : rect[0];
    const t = !rect ? 0 : typeof rect === 'number' ? this.mem.readS32(rect + 4) : rect[1];
    const r = !rect ? tgt.w : typeof rect === 'number' ? this.mem.readS32(rect + 8) : rect[2];
    const b = !rect ? tgt.h : typeof rect === 'number' ? this.mem.readS32(rect + 12) : rect[3];
    const x0 = Math.max(0, l | 0), y0 = Math.max(0, t | 0), x1 = Math.min(tgt.w, r | 0), y1 = Math.min(tgt.h, b | 0);
    if (x0 >= x1 || y0 >= y1) return 0;
    const rgba = argbToRgbaU32(color);
    const rF = ((color >> 16) & 0xff) / 255, gF = ((color >> 8) & 0xff) / 255, bF = (color & 0xff) / 255, aF = ((color >>> 24) & 0xff) / 255;
    if (tgt.fmt === RT_FMT.RGBA8_LIN) {
      const u32 = A.u32, base = tgt.ptr >> 2;
      for (let y = y0; y < y1; y++) u32.fill(rgba, base + y * tgt.w + x0, base + y * tgt.w + x1);
    } else if (tgt.fmt === RT_FMT.RGBA8_T4) {
      const u32 = A.u32, base = tgt.ptr >> 2, bw = tgt.stride;
      for (let y = y0; y < y1; y++) {
        const ty = (y >> 2) * bw, ry = (y & 3) << 2;
        for (let x = x0; x < x1; x++) u32[base + ((ty + (x >> 2)) << 4) + ry + (x & 3)] = rgba;
      }
    } else if (tgt.fmt === RT_FMT.R32F_LIN) {
      const f32 = A.f32, base = tgt.ptr >> 2;
      for (let y = y0; y < y1; y++) f32.fill(rF, base + y * tgt.w + x0, base + y * tgt.w + x1);
    } else {
      const ch = tgt.fmt === RT_FMT.R32F_T4 ? 1 : tgt.fmt === RT_FMT.RG32F_T4 ? 2 : 4;
      const f32 = A.f32, base = tgt.ptr >> 2, bw = tgt.stride;
      for (let y = y0; y < y1; y++) {
        const ty = (y >> 2) * bw, ry = (y & 3) << 2;
        for (let x = x0; x < x1; x++) {
          const o = base + (((ty + (x >> 2)) << 4) + ry + (x & 3)) * ch;
          f32[o] = rF; if (ch >= 2) f32[o + 1] = gF; if (ch === 4) { f32[o + 2] = bF; f32[o + 3] = aF; }
        }
      }
    }
    return 0;
  }

  copyRects(src, dst, rects, n, points) {
    if (this.p1Queue.length) this.drainP1Queue();
    if ((src.usage & 1) && !src.mem) this.readbackSurface(src);
    const sb = src.ensureMem(this.dev.proc), db = dst.ensureMem(this.dev.proc);
    const block = isDxt(src.fmt) ? 4 : 1, unit = block === 4 ? (src.fmt === FMT.DXT1 ? 8 : 16) : surfacePitch(src.fmt, 1);
    const copy = (sx, sy, w, h, dx, dy) => {
      if (w <= 0 || h <= 0) return;
      const rows = Math.ceil(h / block), cols = Math.ceil(w / block);
      for (let y = 0; y < rows; y++) this.mem.copy(db + ((dy / block | 0) + y) * dst.pitch + (dx / block | 0) * unit, sb + ((sy / block | 0) + y) * src.pitch + (sx / block | 0) * unit, cols * unit);
    };
    if (!rects || !n) copy(0, 0, Math.min(src.width, dst.width), Math.min(src.height, dst.height), 0, 0);
    else for (let i = 0; i < n; i++) {
      const r = rects + 16 * i;
      const l = this.mem.readS32(r), t = this.mem.readS32(r + 4), rr = this.mem.readS32(r + 8), b = this.mem.readS32(r + 12);
      const dx = points ? this.mem.readS32(points + 8 * i) : 0, dy = points ? this.mem.readS32(points + 8 * i + 4) : 0;
      copy(l, t, Math.min(rr - l, dst.width - dx), Math.min(b - t, dst.height - dy), dx, dy);
    }
    dst.dirty = true;
    return 0;
  }

  setGamma(ramp) { if (this.p1Queue.length) this.drainP1Queue(); this.waitInFlight(); this.gammaActive = this.res.setGamma(ramp); }
  beginScene() { this.frameDraws = 0; }
  endScene() {}
  createTexture() {} createBuffer() {} createSurface() {}
  surfaceUpdated() { if (this.p1Queue.length) this.drainP1Queue(); }
  volumeUpdated() { if (this.p1Queue.length) this.drainP1Queue(); }
  setRenderTarget(idx) { if (idx > 0) this.warnOnce(`mrt:${idx}`, `SetRenderTarget(index=${idx}) MRT`); } setTransform() {} setViewport() {} setMaterial() {} setLight() {} lightEnable() {}
  setClipPlane() {} setRenderState() {} setTexture() {} setTextureStageState() {} setSamplerState() {}
  createVertexShader() {} setVertexShader() {} setVertexShaderConstant() {} setStreamSource() {} setIndices() {}
  createPixelShader() {} setPixelShader() {} setPixelShaderConstant() {} setCursor() {}
  constTouched() {}
  predictPrograms(info) {
    if (!info || !this.enqueuePredict) return;
    const fog = info.fog ? (info.table || -1) : 0;
    const alphaTest = info.at ? (info.af || 8) : 0;
    for (const psCode of info.ps ?? []) {
      if (psCode && psCode.length >= 2) this.enqueuePredict({ psCode, dx9: this.dev.api9, fog, alphaTest });
    }
  }
}

/**
 * Parse a learned fixed-function WebGL program key (`ff:f<fvf>:...|ff:...[|flat]`) into soft VS + PS descriptors
 * for off-path asynchronous `WebAssembly.compile()` prewarming.
 */
function parseLearnedFFEntry(key) {
  if (!ffKeyRegenerable(key)) return null;
  const parts = key.split('|'), v = parts[0].split(':'), f = parts[1].split(':');
  if (v.length !== 16 || f.length !== 5) return null;
  const fvfNum = Number(v[1].slice(1));
  if (!Number.isFinite(fvfNum)) return null;
  const layout = fvfLayout(fvfNum), rhw = !!layout.rhw;
  const tcs = v[14].split(','), fst = f[1].split(';');
  if (tcs.length !== fst.length) return null;
  const stages = [];
  for (let i = 0; i < tcs.length; i++) {
    const t = tcs[i].split('/'), x = fst[i].split(',').map(Number);
    if (t.length !== 2 || (x.length !== 12 && !(x.length === 13 && (x[12] === 1 || x[12] === 2)))) return null;
    const ch = x[12] ?? 4;
    stages.push({
      colorOp: x[0], colorArg1: x[1], colorArg2: x[2], colorArg0: x[3],
      alphaOp: x[4], alphaArg1: x[5], alphaArg2: x[6], alphaArg0: x[7],
      resultTemp: x[8] === 1, cube: x[9] === 1, volume: false, projected: x[10] === 1,
      bound: x[11] === 1, ch, fl: ch < 4, tci: Number(t[0]), ttff: Number(t[1]),
    });
  }
  const lighting = v[2] === '1', lights = v[3] ? v[3].split(',').map(Number) : [], specular = Number(v[9]) !== 0;
  const fog = Number(f[4]), alphaTest = Number(f[2]), flat = parts.length === 3;
  const layoutKey = 'f' + fvfNum;
  let stKey = '';
  for (let i = 0; i < stages.length; i++) stKey += `${stages[i].tci}/${stages[i].ttff},`;
  const vsKey = `ff:${layoutKey}:${lighting ? 1 : 0}:${lights.join(',')}:${Number(v[4])}:${Number(v[5])}:${Number(v[6])}:${Number(v[7])}:${Number(v[8])}:${specular ? 1 : 0}:${Number(v[10])}:${Number(v[11])}:${rhw ? 0 : Number(v[12])}:${Number(v[13])}:${stKey}:${Number(v[15])}`;
  const vsOpts = {
    layout, lighting, lights,
    colorVertex: Number(v[4]) !== 0, diffuseSrc: Number(v[5]), specularSrc: Number(v[6]),
    ambientSrc: Number(v[7]), emissiveSrc: Number(v[8]), specularEnable: specular,
    localViewer: Number(v[10]) !== 0, normalize: Number(v[11]) !== 0,
    fogVertex: rhw ? 0 : Number(v[12]), rangeFog: Number(v[13]) !== 0,
    stages, rhw, blend: Number(v[15]) ? (layout.blend || 1) + 1 : 0,
  };
  let canIntFF = fog === 0 && !specular;
  if (canIntFF) {
    for (let i = 0; i < stages.length; i++) {
      const s = stages[i];
      if (s.colorOp === TOP.DISABLE) break;
      if (s.fl || s.cube || s.volume || s.projected || s.resultTemp || !INT_FF_OPS.has(s.colorOp) || !INT_FF_OPS.has(s.alphaOp)
        || !INT_FF_ARGS.has(s.colorArg1 & 0xf) || !INT_FF_ARGS.has(s.colorArg2 & 0xf)
        || !INT_FF_ARGS.has(s.alphaArg1 & 0xf) || !INT_FF_ARGS.has(s.alphaArg2 & 0xf)) { canIntFF = false; break; }
    }
  }
  let texAlias = null;
  for (let i = 1; i < Math.min(MAX_STAGES, stages.length); i++) {
    const si = stages[i];
    if (!si || si.ttff !== 0) continue;
    for (let j = 0; j < i; j++) {
      const sj = stages[j];
      if (sj && sj.ttff === 0 && sj.tci === si.tci) {
        if (!texAlias) texAlias = [0, 1, 2, 3, 4, 5, 6, 7];
        texAlias[i] = j; break;
      }
    }
  }
  let sKey = '';
  for (let i = 0; i < stages.length; i++) {
    const s = stages[i];
    const fmtTag = s.fl ? (',f' + s.ch) : (s.ch < 4 ? (',' + s.ch) : '');
    sKey += `${s.colorOp},${s.colorArg1},${s.colorArg2},${s.colorArg0},${s.alphaOp},${s.alphaArg1},${s.alphaArg2},${s.alphaArg0},${s.resultTemp ? 1 : 0},${s.cube ? 1 : 0},0,${s.projected ? 1 : 0},${s.bound ? 1 : 0}${fmtTag};`;
  }
  const psCoreKey = `ff:${sKey}:${specular ? 1 : 0}:${canIntFF ? 1 : 0}`;
  return { vsKey, vsOpts, stages, canIntFF, texAlias, psCoreKey, fog, alphaTest, flat, specular, rhw };
}

/**
 * Async factory for the WASM SIMD multi-threaded software rendering backend.
 * Works with a 2D OffscreenCanvas (zero WebGL!) or headless (canvas = null, e.g. Node benchmarks).
 * @param {OffscreenCanvas|null} canvas
 * @param {(m: string) => void} [log]
 * @param {any} [dump]
 * @param {{ threads?: number, shared?: boolean }} [opts]
 */
export async function createSoftBackend(canvas, log = () => {}, dump = null, opts = {}) {
  const ctx2d = canvas ? canvas.getContext('2d', { alpha: false }) : null;
  if (canvas && !ctx2d) { log('d3d-soft: 2D canvas context unavailable'); return null; }
  const arena = new SoftArena({ shared: opts.shared, initialPages: opts.initialPages, maxPages: opts.maxPages });
  const explicitPin = opts.threads !== undefined || Number(globalThis.ORTHROS_SOFT_THREADS) >= 1;
  const autoOff = globalThis.ORTHROS_SOFT_AUTO_THREADS === 0 || globalThis.ORTHROS_SOFT_AUTO_THREADS === false || globalThis.ORTHROS_SOFT_AUTO_THREADS === '0' || globalThis.ORTHROS_SOFT_AUTO_THREADS === 'off';
  const baseThreads = opts.threads ?? defaultSoftThreads();
  const maxThreads = opts.maxThreads ?? (explicitPin ? baseThreads : defaultMaxSoftThreads(baseThreads));
  const threads = (opts.autoThreads && !explicitPin && !autoOff && maxThreads > 1) ? Math.min(2, maxThreads) : baseThreads;
  const pool = new TilePool(arena, {
    threads, maxThreads, log,
    waitTimeoutMs: opts.waitTimeoutMs, initTimeoutMs: opts.initTimeoutMs, recoverDelayMs: opts.recoverDelayMs,
    maxRecoveries: opts.maxRecoveries, workerFactory: opts.workerFactory,
  });
  await pool.start();
  const geomMod = new WebAssembly.Module(buildGeometryModule(arena.shared));
  const geomInst = new WebAssembly.Instance(geomMod, { env: { mem: arena.memory } });
  const autoCap = maxThreads > threads ? `..${maxThreads} auto` : '';
  const rendererName = `Orthros Soft (WASM SIMD, ${pool.activeThreads}${autoCap} thread${pool.maxThreads > 1 ? 's' : ''})`;
  log(`d3d-soft: ready (${rendererName}, shared=${arena.shared})`);
  const vsCache = new Map(), psCache = new Map();
  const precompiledVs = new Map(), precompiledPs = new Map();
  const seenPrecompile = new Set();
  const predictQueue = [];
  const devices = new Set();
  const owner = { open: null, inFlight: null };
  let destroyed = false;
  const hwCores = typeof navigator !== 'undefined' ? (navigator.hardwareConcurrency || 4) : 4;
  const MAX_PRECOMPILE_LIVE = hwCores <= 4 ? 1 : 4, MAX_PRECOMPILE_CACHE = 512;
  const threadTuner = (!explicitPin && !autoOff && pool.maxThreads > 1)
    ? new SoftThreadTuner(pool, { minThreads: Math.min(2, pool.maxThreads), maxThreads: pool.maxThreads, log })
    : null;
  const prewarmJobs = [];
  const programCache = {
    queue: [], ready: new Map(), learned: [], used: [],
    started: 0, pending: 0, hits: 0, resolved: 0, predicted: 0, predictStarted: 0, predictHits: 0,
    parallel: true, devices,
  };

  const kickAsyncVs = (vsKey, vsOpts, predicted = false) => {
    if (destroyed || vsCache.has(vsKey) || precompiledVs.has(vsKey) || seenPrecompile.has(vsKey)) return false;
    if (precompiledVs.size >= MAX_PRECOMPILE_CACHE) return false;
    seenPrecompile.add(vsKey);
    const bytes = compileFFVertexShader(vsOpts, arena.shared);
    programCache.started++; programCache.pending++;
    if (predicted) programCache.predictStarted++;
    WebAssembly.compile(bytes).then((mod) => {
      programCache.pending = Math.max(0, programCache.pending - 1);
      programCache.resolved++;
      if (!destroyed && !vsCache.has(vsKey)) {
        precompiledVs.set(vsKey, { mod, maxVsConst: bytes._maxVsConst ?? 256, usesConstIB: bytes._usesConstIB ?? true, vsOpts, predicted });
      }
    }).catch(() => { programCache.pending = Math.max(0, programCache.pending - 1); });
    return true;
  };

  const kickAsyncPs = (psKey, psDesc, predicted = false) => {
    if (destroyed || psCache.has(psKey) || precompiledPs.has(psKey) || seenPrecompile.has(psKey)) return false;
    if (precompiledPs.size >= MAX_PRECOMPILE_CACHE) return false;
    seenPrecompile.add(psKey);
    const compiled = compilePsPipeline(psDesc, arena.shared, null);
    programCache.started++; programCache.pending++;
    if (predicted) programCache.predictStarted++;
    WebAssembly.compile(compiled.bytes).then((mod) => {
      programCache.pending = Math.max(0, programCache.pending - 1);
      programCache.resolved++;
      if (!destroyed && !psCache.has(psKey)) {
        precompiledPs.set(psKey, { mod, bytes: compiled.bytes, analysis: compiled.analysis, predicted });
      }
    }).catch(() => { programCache.pending = Math.max(0, programCache.pending - 1); });
    return true;
  };

  const enqueuePredict = (item) => {
    if (predictQueue.length >= 64) return;
    predictQueue.push(item);
    programCache.predicted++;
  };

  const drainPrewarm = (budgetMs = 2) => {
    if (destroyed || programCache.pending >= MAX_PRECOMPILE_LIVE) return;
    const deadline = performance.now() + budgetMs;
    const runQueued = () => {
      while (prewarmJobs.length && programCache.pending < MAX_PRECOMPILE_LIVE && performance.now() < deadline) {
        const j = prewarmJobs.shift();
        if (j.kind === 'vs') kickAsyncVs(j.key, j.opts, j.predicted);
        else kickAsyncPs(j.key, j.desc, j.predicted);
      }
    };
    runQueued();
    // 1. Learned programs from /api/programs/<manifest> (fixed-function keys & DX9 shader recipes)
    while (programCache.queue.length && programCache.pending < MAX_PRECOMPILE_LIVE && prewarmJobs.length < 16 && performance.now() < deadline) {
      const e = programCache.queue.shift();
      if (!e || typeof e !== 'object') continue;
      if (typeof e.key === 'string' && ffKeyRegenerable(e.key)) {
        const parsed = parseLearnedFFEntry(e.key);
        if (!parsed) continue;
        prewarmJobs.push({ kind: 'vs', key: parsed.vsKey, opts: parsed.vsOpts, predicted: false });
        const variants = parsed.rhw
          ? [
              { zEn: false, zW: false, zF: 8, st: false, b: 1, cm: 7 },
              { zEn: false, zW: false, zF: 8, st: false, b: 0, cm: 7 },
              { zEn: false, zW: false, zF: 8, st: false, b: 0, cm: 15 },
            ]
          : [
              { zEn: true, zW: true, zF: 4, st: true, b: 0, cm: 7 },
              { zEn: true, zW: true, zF: 4, st: false, b: 0, cm: 7 },
              { zEn: true, zW: false, zF: 4, st: false, b: 1, cm: 7 },
            ];
        for (const v of variants) {
          const is2D = !v.zEn && parsed.fog === 0 && parsed.canIntFF;
          const psKey = `${parsed.psCoreKey}|f${parsed.fog}|a${parsed.alphaTest}|fl${parsed.flat ? 1 : 0}|rt0|z1${v.zEn ? 1 : 0}${v.zW ? 1 : 0}${v.zF}|st${v.st ? 1 : 0}0|b${v.b}|cm${v.cm}|sr0${parsed.texAlias ? '|ta' + parsed.texAlias.join('') : ''}${is2D ? '|2d' : ''}`;
          prewarmJobs.push({
            kind: 'ps', key: psKey, predicted: false,
            desc: {
              psCode: null, dx9: true, stages: parsed.stages, canIntFF: parsed.canIntFF, canIntSM: false, is2D,
              anySrgbTex: false, uSign: 0, texAlias: parsed.texAlias,
              cube: parsed.stages.map((s) => s.cube), volume: parsed.stages.map(() => false),
              projected: parsed.stages.map((s) => s.projected), ch: parsed.stages.map((s) => s.ch), fl: parsed.stages.map((s) => !!s.fl),
              specular: parsed.specular, flat: parsed.flat, alphaTest: parsed.alphaTest, fog: parsed.fog, rtFmt: 0,
              hasDepth: true, zEnable: v.zEn, zWrite: v.zW, zFunc: v.zF,
              stencilEnable: v.st, twoSidedStencil: false, blendMode: v.b, colorMask: v.cm, srgbWrite: false,
            },
          });
        }
      } else if (programRecipe(e.r)) {
        try {
          const psCode = codeFromText(e.r.ps);
          const usedMask = getPsUsedSamplers(psCode);
          const maxUsed = usedMask ? (32 - Math.clz32(usedMask)) : 0;
          const sm1Proj = (psCode[0] & 0xff00) < 0x0200;
          const stageCount = sm1Proj ? Math.max(MAX_STAGES, maxUsed) : maxUsed;
          const stages = [];
          let sKey = '', anyFloat = false;
          for (let i = 0; i < stageCount; i++) {
            const off = i * 2;
            const fl = off < e.r.e.length ? Number(e.r.e[off]) : 0;
            const ch = off + 1 < e.r.e.length ? Number(e.r.e[off + 1]) : 4;
            const cube = (fl & 1) !== 0, volume = (fl & 2) !== 0, projected = (fl & 4) !== 0;
            if (ch < 4) anyFloat = true;
            stages.push({ bound: !!(usedMask & (1 << i)), cube, volume, projected, ch });
            sKey += (cube ? 'c' : volume ? 'v' : projected ? 'p' : 't') + (ch < 4 ? ch : '');
          }
          const canIntSM = e.r.fog === 0 && !anyFloat;
          const psCoreKey = `ps9:${hashCode(psCode)}:${sKey}:${canIntSM ? 1 : 0}:0:u0`;
          for (const st of [false, true]) {
            const psKey = `${psCoreKey}|f${e.r.fog}|a${e.r.at}|fl${e.r.f}|rt0|z1114|st${st ? 1 : 0}0|b0|cm7|sr0`;
            prewarmJobs.push({
              kind: 'ps', key: psKey, predicted: false,
              desc: {
                psCode, dx9: true, stages, canIntFF: false, canIntSM, is2D: false, anySrgbTex: false, uSign: 0, texAlias: null,
                cube: stages.map((s) => s.cube), volume: stages.map((s) => s.volume),
                projected: stages.map((s) => s.projected), ch: stages.map((s) => s.ch), fl: stages.map((s) => s.ch < 4),
                specular: false, flat: e.r.f === 1, alphaTest: e.r.at, fog: e.r.fog, rtFmt: 0,
                hasDepth: true, zEnable: true, zWrite: true, zFunc: 4,
                stencilEnable: st, twoSidedStencil: false, blendMode: 0, colorMask: 7, srgbWrite: false,
              },
            });
          }
        } catch { /* ignore malformed learned recipe */ }
      }
      runQueued();
    }
    // 2. Effect-predicted pixel shaders from SoftDevice.predictPrograms()
    while (predictQueue.length && programCache.pending < MAX_PRECOMPILE_LIVE && prewarmJobs.length < 16 && performance.now() < deadline) {
      const p = predictQueue.shift();
      const psCode = p.psCode;
      const usedMask = getPsUsedSamplers(psCode);
      const maxUsed = usedMask ? (32 - Math.clz32(usedMask)) : 0;
      const sm1Proj = !p.dx9 || ((psCode[0] & 0xff00) < 0x0200);
      const stageCount = sm1Proj ? Math.max(MAX_STAGES, maxUsed) : maxUsed;
      const stages = [];
      let sKey = '';
      for (let i = 0; i < stageCount; i++) {
        stages.push({ bound: !!(usedMask & (1 << i)), cube: false, volume: false, projected: false, ch: 4 });
        sKey += 't';
      }
      const canIntSM = p.fog === 0;
      const psCoreKey = `ps${p.dx9 ? 9 : 8}:${hashCode(psCode)}:${sKey}:${canIntSM ? 1 : 0}:0:u0`;
      for (const st of [false, true]) {
        const psKey = `${psCoreKey}|f${p.fog}|a${p.alphaTest}|fl0|rt0|z1114|st${st ? 1 : 0}0|b0|cm7|sr0`;
        prewarmJobs.push({
          kind: 'ps', key: psKey, predicted: true,
          desc: {
            psCode, dx9: p.dx9, stages, canIntFF: false, canIntSM, is2D: false, anySrgbTex: false, uSign: 0, texAlias: null,
            cube: stages.map(() => false), volume: stages.map(() => false),
            projected: stages.map(() => false), ch: stages.map(() => 4), fl: stages.map(() => false),
            specular: false, flat: false, alphaTest: p.alphaTest, fog: p.fog, rtFmt: 0,
            hasDepth: true, zEnable: true, zWrite: true, zFunc: 4,
            stencilEnable: st, twoSidedStencil: false, blendMode: 0, colorMask: 7, srgbWrite: false,
          },
        });
      }
      runQueued();
    }
  };

  const backend = {
    isSoft: true,
    arena,
    pool,
    threadTuner,
    device: null,
    devices,
    programCache,
    renderer: rendererName,
    gl: null,
    tuneThreads(sample) { return threadTuner ? threadTuner.update(sample) : pool.activeThreads; },
    prewarm(budgetMs = 2) { drainPrewarm(budgetMs); },
    afterSlice() { drainPrewarm(1); },
    beforeSlice() {},
    wake() { if (prewarmJobs.length || programCache.queue.length || predictQueue.length) drainPrewarm(0.5); },
    finish() {
      for (const d of devices) d.flushPass(false, true);
      pool.waitPass();
    },
    createDevice(dev) {
      const d = new SoftDevice(arena, pool, geomInst.exports, dev, {
        canvas, ctx2d, log, dump, vsCache, psCache, precompiledVs, precompiledPs, programCache, enqueuePredict, owner, devices,
        maxEvictedBytes: opts.maxEvictedBytes,
      });
      devices.add(d);
      return (this.device = d);
    },
    destroy() {
      destroyed = true;
      for (const d of [...devices]) d.destroy();
      for (const r of psCache.values()) if (r.varOffsPtr) arena.free(r.varOffsPtr, r.varOffs.length * 4);
      vsCache.clear(); psCache.clear(); precompiledVs.clear(); precompiledPs.clear();
      pool.destroy();
    },
  };
  return backend;
}
