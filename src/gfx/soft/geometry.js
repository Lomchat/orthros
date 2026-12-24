// WASM Geometry Frontend (src/gfx/soft/):
//  - scan_indices: fast u16/u32 index range scanner for single-pass unique-vertex shading
//  - setup_and_bin: 3D frustum/guard-band Sutherland-Hodgman clipping, viewport transform,
//    28.4 fixed-point snapping, CW/CCW backface culling, Direct3D top-left fill bias,
//    perspective-correct (and flat/rhw-const fast) varying plane setup, depth bias,
//    point sprite & line expansion, and 32x32 tile chunk binning with FULL_COVER tagging.
import { ModuleBuilder, SoftCode, T } from './wasm-ext.js';
import { MIN_PAGES, MAX_PAGES, TILE_SHIFT, TILE_SIZE, FRAME_ARENA_END } from './arena.js';
import { OUT_VERT_BYTES, OV } from './compiler-vs.js';

// ---- TriData layout in Frame Arena (96-byte header + varCount * 12 bytes, 16-byte aligned)
export const TRI = Object.freeze({
  PIPE_IDX: 0,       // i32: index in worker WebAssembly.Table
  DRAW_STATE: 4,     // i32: byte offset of DrawPSState in Frame Arena
  FLAGS: 8,          // i32: bit0=backFace, bit1=rhwConst, bit2=flatShade, bit3..5=bias0..2 (1 => -1)
  MIN_XY: 12,        // u16 minX | (u16 minY << 16)
  MAX_XY: 16,        // u16 maxX | (u16 maxY << 16)
  PROV_MASK: 20,     // reserved
  X0_4: 24, Y0_4: 28,
  X1_4: 32, Y1_4: 36,
  X2_4: 40, Y2_4: 44,
  REF_X: 48, REF_Y: 52, // f32 sx0, sy0
  Z0: 56, DZDX: 60, DZDY: 64,
  RHW0: 68, DRHWDX: 72, DRHWDY: 76,
  MIN_Z: 80, MAX_Z: 84,
  VAR_COUNT: 88,
  HEADER_BYTES: 96,
});

export const TRI_FLAG = Object.freeze({
  BACKFACE: 1,
  RHW_CONST: 2,
  FLAT: 4,
  BIAS0: 8,
  BIAS1: 16,
  BIAS2: 32,
});

// ---- DrawPSState layout in Frame Arena (384 bytes fixed + optional psConst/bumpEnv)
export const DRAW_PS = Object.freeze({
  TFACTOR: 0,        // 4 x f32 (16B)
  TFACTOR_U32: 16,   // u32 packed RGBA8
  ALPHA_REF: 20,     // i32 0..255
  FOG_START: 24,     // f32
  FOG_END: 28,       // f32
  FOG_DENSITY: 32,   // f32
  FOG_INV_RANGE: 36, // f32
  COLOR_MASK: 40,    // i32 0..15
  STENCIL_REF: 44,   // i32 0..255
  FOG_COLOR: 48,     // 4 x f32 (16B)
  BLEND_FACTOR: 64,  // 4 x f32 (16B)
  STENCIL_MASK: 80,  // i32
  STENCIL_WMASK: 84, // i32
  STENCIL_OPS: 88,   // u8 func | fail<<8 | zfail<<16 | pass<<24
  CCW_STENCIL: 92,   // u8 func | fail<<8 | zfail<<16 | pass<<24
  BLEND_RGB: 96,     // u8 src | dst<<8 | op<<16 | sepAlpha<<24
  BLEND_ALPHA: 100,  // u8 srcA | dstA<<8 | opA<<16 | srgbWrite<<24
  Z_FUNC: 104,       // i32 1..8
  Z_WRITE: 108,      // i32 0|1
  PS_CONST_PTR: 112, // i32 ptr to [psConst 512B, psConstI 256B, psConstB 64B]
  BUMP_ENV_PTR: 116, // i32 ptr to 8 x 16B bump env matrices
  STAGES: 128,       // 16 stages x 16 bytes: [texDescPtr, sampFlags, lodBiasF32, borderColorU32]
  BYTES: 384,
});

// ---- Bin chunk layout in Frame Arena (256 bytes = 4 cache lines)
export const BIN_CHUNK_CAP = 62;
export const BIN_CHUNK_BYTES = 8 + BIN_CHUNK_CAP * 4; // 256 bytes

// ---- SetupParams struct passed in memory to `setup_and_bin(paramsPtr)` (128 bytes)
export const SP = Object.freeze({
  VERTS_PTR: 0,      // i32: base of transformed vertices (stride OUT_VERT_BYTES)
  IDX_PTR: 4,        // i32: 0 if sequential, else index buffer ptr (or remapped u32 ptr)
  IDX_MODE: 8,       // i32: 0=sequential, 1=u16, 2=u32, 3=u32 remapped
  IDX_START: 12,     // i32: start index in index buffer
  IDX_SUB: 16,       // i32: loIdx subtracted from raw index to index VERTS_PTR
  PRIM_TYPE: 20,     // i32: 1=POINTLIST..6=TRIANGLEFAN
  PRIM_START: 24,    // i32: starting primitive index (for resume after arena flush)
  PRIM_COUNT: 28,    // i32: total primitive count
  PIPE_IDX: 32,      // i32
  DRAW_STATE: 36,    // i32
  VP_X: 40, VP_Y: 44, VP_W: 48, VP_H: 52, // f32
  VP_MINZ: 56, VP_MAXZ: 60,               // f32
  CLIP_L: 64, CLIP_T: 68, CLIP_R: 72, CLIP_B: 76, // i32 pixel clip rect (viewport ∩ scissor ∩ target)
  RHW: 80,           // i32 0|1
  CULL: 84,          // i32 1=NONE, 2=CW, 3=CCW
  FLAT: 88,          // i32 0|1
  DEPTH_BIAS: 92,    // f32
  SLOPE_BIAS: 96,    // f32
  POINT_SPRITE: 100, // i32 0|1
  VAR_OFFS_PTR: 104, // i32 ptr to i32[varCount] byte offsets in OUT_VERT_BYTES
  VAR_COUNT: 108,    // i32
  TILE_COLS: 112,
  TILE_ROWS: 116,
  BIN_HEADS: 120,    // i32 ptr to i32[totalTiles]
  BIN_TAILS: 124,    // i32 ptr to i32[totalTiles]
  TILE_ACTIVE: 128,  // i32 ptr to u8[totalTiles]
  ARENA_PTR_LOC: 132,// i32 address holding current framePtr (read & updated by WASM!)
  CLIP_BUF: 136,     // i32 address of 32 KB scratch buffer for Sutherland-Hodgman polygon vertices
  TRIS_EMITTED: 140, // i32 output: number of triangles binned
  ARENA_END: 144,    // i32 end byte offset of active double-buffered Frame Arena slot
  BYTES: 148,
});

class LocalAlloc {
  constructor(n) { this.next = n; this.types = []; }
  alloc(t) { const id = this.next++; this.types.push(t); return id; }
  i32() { return this.alloc(T.i32); }
  i64() { return this.alloc(T.i64); }
  f32() { return this.alloc(T.f32); }
  v128() { return this.alloc(T.v128); }
}

/**
 * Build the WASM Geometry Frontend module (`scan_indices`, `setup_and_bin`).
 * @param {boolean} shared
 */
export function buildGeometryModule(shared) {
  const mod = new ModuleBuilder();
  mod.importMemory('env', 'mem', MIN_PAGES, MAX_PAGES, shared);

  // ---- 1. scan_indices(idxPtr, is32, startIdx, count, outMinMaxPtr)
  const fnScan = (() => {
    const c = new SoftCode(512);
    const L = new LocalAlloc(5);
    const i = L.i32(), lo = L.i32(), hi = L.i32(), v = L.i32(), ptr = L.i32();
    c.i32(0x7fffffff).set(lo);
    c.i32(0).set(hi);
    c.i32(0).set(i);
    c.get(3).i32(0).gt_s().if_();
    // ptr = idxPtr + (startIdx << (is32 ? 2 : 1))
    c.get(0).get(2).get(1).if_(T.i32); c.i32(2); c.else_(); c.i32(1); c.end().shl().add().set(ptr);
    const lp = c.loop();
    c.get(1).if_(T.i32);
    c.get(ptr).i32load(0);
    c.else_();
    c.get(ptr).i32load16u(0);
    c.end().tee(v);
    c.get(lo).lt_u().if_(); c.get(v).set(lo); c.end();
    c.get(v).get(hi).gt_u().if_(); c.get(v).set(hi); c.end();
    c.get(ptr).get(1).if_(T.i32); c.i32(4); c.else_(); c.i32(2); c.end().add().set(ptr);
    c.get(i).i32(1).add().tee(i).get(3).lt_s().br_if(lp);
    c.end();
    c.end();
    c.get(4).get(lo).i32store(0);
    c.get(4).get(hi).i32store(4);
    return mod.func([T.i32, T.i32, T.i32, T.i32, T.i32], [], L.types, c, 'scan_indices');
  })();
  mod.exportFunc('scan_indices', fnScan);

  // ---- 2. Helper: clip_plane(inPtr, inCount, outPtr, planeId) -> outCount
  // Clips a convex polygon of 192-byte clip-space vertices (CLIP_STRIDE = OV.SCR) against one plane:
  //   plane 0: z >= 0          (d = z)
  //   plane 1: z <= w          (d = w - z)
  //   plane 2: x >= -4*w       (d = x + 4*w)
  //   plane 3: x <=  4*w       (d = 4*w - x)
  //   plane 4: y >= -4*w       (d = y + 4*w)
  //   plane 5: y <=  4*w       (d = 4*w - y)
  const CLIP_STRIDE = OV.SCR; // 192 bytes (excludes pre-projected OV.SCR which is recomputed for clipped fans)
  const fnClipPlane = (() => {
    const c = new SoftCode(2048);
    // Params: 0:inPtr, 1:inCount, 2:outPtr, 3:planeId
    const L = new LocalAlloc(4);
    const outN = L.i32(), i = L.i32(), prevPtr = L.i32(), curPtr = L.i32(), dstPtr = L.i32();
    const dPrev = L.f32(), dCur = L.f32(), t = L.f32(), k = L.i32();
    const px = L.f32(), py = L.f32(), pz = L.f32(), pw = L.f32();

    // Helper to evaluate signed distance to plane 3 for vertex at `vPtr`
    const evalDist = (vPtr) => {
      c.get(vPtr).f32load(0).set(px);
      c.get(vPtr).f32load(4).set(py);
      c.get(vPtr).f32load(8).set(pz);
      c.get(vPtr).f32load(12).set(pw);
      c.get(3).eqz().if_(T.f32);
      c.get(pz);
      c.else_(); c.get(3).i32(1).eq().if_(T.f32);
      c.get(pw).get(pz).f32sub();
      c.else_(); c.get(3).i32(2).eq().if_(T.f32);
      c.get(px).get(pw).f32c(4.0).f32mul().f32add();
      c.else_(); c.get(3).i32(3).eq().if_(T.f32);
      c.get(pw).f32c(4.0).f32mul().get(px).f32sub();
      c.else_(); c.get(3).i32(4).eq().if_(T.f32);
      c.get(py).get(pw).f32c(4.0).f32mul().f32add();
      c.else_();
      c.get(pw).f32c(4.0).f32mul().get(py).f32sub();
      c.end().end().end().end().end();
    };

    c.get(1).i32(3).lt_s().if_(); c.i32(0).return_(); c.end();
    c.i32(0).set(outN);
    // prev = inPtr + (inCount - 1) * CLIP_STRIDE
    c.get(0).get(1).i32(1).sub().i32(CLIP_STRIDE).mul().add().set(prevPtr);
    evalDist(prevPtr); c.set(dPrev);
    c.get(0).set(curPtr);
    c.get(2).set(dstPtr);
    c.i32(0).set(i);

    const lp = c.loop();
    evalDist(curPtr); c.set(dCur);
    // If (dPrev >= 0) != (dCur >= 0): emit interpolated intersection vertex!
    c.get(dPrev).f32c(0).f32ge().get(dCur).f32c(0).f32ge().ne().if_();
    // t = dPrev / (dPrev - dCur)
    c.get(dPrev).get(dPrev).get(dCur).f32sub().f32div().set(t);
    // Interpolate all 48 floats (12 v128s) of CLIP_STRIDE using f32x4 SIMD!
    c.i32(0).set(k);
    const ilp = c.loop();
    c.get(dstPtr).get(k).add();
    c.get(prevPtr).get(k).add().v128load(0);
    c.get(curPtr).get(k).add().v128load(0);
    c.get(prevPtr).get(k).add().v128load(0).f32x4sub();
    c.get(t).f32x4splat().f32x4mul().f32x4add();
    c.v128store(0);
    c.get(k).i32(16).add().tee(k).i32(CLIP_STRIDE).lt_s().br_if(ilp);
    c.end();
    c.get(dstPtr).i32(CLIP_STRIDE).add().set(dstPtr);
    c.get(outN).i32(1).add().set(outN);
    c.end();

    // If dCur >= 0: copy cur vertex
    c.get(dCur).f32c(0).f32ge().if_();
    c.get(dstPtr).get(curPtr).i32(CLIP_STRIDE).memcopy();
    c.get(dstPtr).i32(CLIP_STRIDE).add().set(dstPtr);
    c.get(outN).i32(1).add().set(outN);
    c.end();

    c.get(curPtr).set(prevPtr);
    c.get(dCur).set(dPrev);
    c.get(curPtr).i32(CLIP_STRIDE).add().set(curPtr);
    c.get(i).i32(1).add().tee(i).get(1).lt_s().br_if(lp);
    c.end();

    c.get(outN);
    return mod.func([T.i32, T.i32, T.i32, T.i32], [T.i32], L.types, c, 'clip_plane');
  })();

  // ---- 3. Helper: emit_tri(pPtr, v0Ptr, v1Ptr, v2Ptr, provPtr, preProj) -> i32 (1=ok, 0=culled, -1=arena full)
  // When preProj==1 (99%+ unclipped triangles): reads pre-projected x_4/y_4 from OV.SCR, performs
  // backface + bbox + 1x1 culling BEFORE loading sz/rhw, then uses single-tile direct append or
  // incremental i64 edge stepping (ZERO i64.mul inside tile loop!).
  const fnEmitTri = (() => {
    const c = new SoftCode(4096);
    // Params: 0:pPtr, 1:v0Ptr, 2:v1Ptr, 3:v2Ptr, 4:provPtr, 5:preProj
    const L = new LocalAlloc(6);
    const sx0 = L.f32(), sy0 = L.f32(), sz0 = L.f32(), rhw0 = L.f32();
    const sx1 = L.f32(), sy1 = L.f32(), sz1 = L.f32(), rhw1 = L.f32();
    const sx2 = L.f32(), sy2 = L.f32(), sz2 = L.f32(), rhw2 = L.f32();
    const x0_4 = L.i32(), y0_4 = L.i32(), x1_4 = L.i32(), y1_4 = L.i32(), x2_4 = L.i32(), y2_4 = L.i32();
    const area64 = L.i64();
    const flags = L.i32(), tmpI = L.i32();
    const minX = L.i32(), minY = L.i32(), maxX = L.i32(), maxY = L.i32();
    const dx1 = L.f32(), dy1 = L.f32(), dx2 = L.f32(), dy2 = L.f32(), invArea = L.f32();
    const dzdx = L.f32(), dzdy = L.f32(), drhwdx = L.f32(), drhwdy = L.f32(), bias = L.f32();
    const minZ = L.f32(), maxZ = L.f32();
    const varCount = L.i32(), triBytes = L.i32(), triPtr = L.i32(), arenaPtr = L.i32();
    const k = L.i32(), off = L.i32(), dstOff = L.i32(), varOffsPtr = L.i32();
    const q0 = L.f32(), q1 = L.f32(), q2 = L.f32(), dq1 = L.f32(), dq2 = L.f32(), dvdx = L.f32(), dvdy = L.f32();
    const dy2Inv = L.f32(), dy1Inv = L.f32(), dx1Inv = L.f32(), dx2Inv = L.f32();
    const dy2InvV = L.v128(), dy1InvV = L.v128(), dx1InvV = L.v128(), dx2InvV = L.v128();
    const rhw0V = L.v128(), rhw1V = L.v128(), rhw2V = L.v128();
    const q0V = L.v128(), q1V = L.v128(), q2V = L.v128(), dq1V = L.v128(), dq2V = L.v128(), dvdxV = L.v128(), dvdyV = L.v128();
    // Binning locals
    const tx0 = L.i32(), ty0 = L.i32(), tx1 = L.i32(), ty1 = L.i32(), tx = L.i32(), ty = L.i32();
    const tileCols = L.i32(), tileIdx = L.i32(), multiTile = L.i32(), fullCover = L.i32();
    const inTx0 = L.i32(), inTx1 = L.i32(), inTy0 = L.i32(), inTy1 = L.i32(), rowInClip = L.i32();
    const a0 = L.i64(), b0 = L.i64(), a1 = L.i64(), b1 = L.i64(), a2 = L.i64(), b2 = L.i64();
    const stepX0 = L.i64(), stepY0 = L.i64(), stepX1 = L.i64(), stepY1 = L.i64(), stepX2 = L.i64(), stepY2 = L.i64();
    const e0Row = L.i64(), e1Row = L.i64(), e2Row = L.i64();
    const dMax0 = L.i64(), dMin0 = L.i64(), dMax1 = L.i64(), dMin1 = L.i64(), dMax2 = L.i64(), dMin2 = L.i64();
    const e0 = L.i64(), e1 = L.i64(), e2 = L.i64(), dMax = L.i64(), dMin = L.i64();
    const tailPtr = L.i32(), cnt = L.i32(), newChunk = L.i32(), tmpF = L.f32();
    const arenaEnd = L.i32(), needChunks = L.i32();

    const projectVert = (vPtr, sx, sy, sz, rhw) => {
      c.get(0).i32load(SP.RHW).if_();
      c.get(vPtr).f32load(0).set(sx);
      c.get(vPtr).f32load(4).set(sy);
      c.get(vPtr).f32load(8).set(sz);
      c.get(vPtr).f32load(12).set(rhw);
      c.else_();
      c.f32c(1.0).get(vPtr).f32load(12).f32div().set(rhw);
      c.get(0).f32load(SP.VP_X)
        .get(vPtr).f32load(0).get(rhw).f32mul().f32c(0.5).f32mul().f32c(0.5).f32add()
        .get(0).f32load(SP.VP_W).f32mul().f32add().set(sx);
      c.get(0).f32load(SP.VP_Y)
        .f32c(0.5).get(vPtr).f32load(4).get(rhw).f32mul().f32c(0.5).f32mul().f32sub()
        .get(0).f32load(SP.VP_H).f32mul().f32add().set(sy);
      c.get(0).f32load(SP.VP_MINZ)
        .get(vPtr).f32load(8).get(rhw).f32mul()
        .get(0).f32load(SP.VP_MAXZ).get(0).f32load(SP.VP_MINZ).f32sub().f32mul().f32add().set(sz);
      c.end();
    };
    const snap = (s, o) => { c.get(s).f32c(16.0).f32mul().f32nearest().i32trunc_sat_f32_s().set(o); };

    c.get(5).if_();
      // Fast pre-projected path: load ONLY 6 integers before backface/bbox/1x1 culling!
      c.get(1).i32load(OV.SCR).set(x0_4); c.get(1).i32load(OV.SCR + 4).set(y0_4);
      c.get(2).i32load(OV.SCR).set(x1_4); c.get(2).i32load(OV.SCR + 4).set(y1_4);
      c.get(3).i32load(OV.SCR).set(x2_4); c.get(3).i32load(OV.SCR + 4).set(y2_4);
    c.else_();
      projectVert(1, sx0, sy0, sz0, rhw0);
      projectVert(2, sx1, sy1, sz1, rhw1);
      projectVert(3, sx2, sy2, sz2, rhw2);
      snap(sx0, x0_4); snap(sy0, y0_4);
      snap(sx1, x1_4); snap(sy1, y1_4);
      snap(sx2, x2_4); snap(sy2, y2_4);
    c.end();

    // Signed area in 28.4 (i64): > 0 is D3D CW front face in Y-down screen space
    c.get(x1_4).get(x0_4).sub().extend_s().get(y2_4).get(y0_4).sub().extend_s().i64mul()
      .get(y1_4).get(y0_4).sub().extend_s().get(x2_4).get(x0_4).sub().extend_s().i64mul()
      .i64sub().set(area64);

    c.get(area64).i64eqz().if_(); c.i32(0).return_(); c.end();

    c.i32(0).set(flags);
    c.get(area64).i64(0).i64lt_s().if_();
    // Back face (CCW): cull if CULL == 3 (D3DCULL_CCW)
    c.get(0).i32load(SP.CULL).i32(3).eq().if_(); c.i32(0).return_(); c.end();
    // Swap v1 <-> v2 so rasterizer always sees positive area!
    c.get(flags).i32(TRI_FLAG.BACKFACE).or().set(flags);
    c.get(2).set(tmpI); c.get(3).set(2); c.get(tmpI).set(3);
    c.get(x1_4).set(tmpI); c.get(x2_4).set(x1_4); c.get(tmpI).set(x2_4);
    c.get(y1_4).set(tmpI); c.get(y2_4).set(y1_4); c.get(tmpI).set(y2_4);
    c.get(5).eqz().if_();
      c.get(sz1).set(tmpF); c.get(sz2).set(sz1); c.get(tmpF).set(sz2);
      c.get(rhw1).set(tmpF); c.get(rhw2).set(rhw1); c.get(tmpF).set(rhw2);
    c.end();
    c.else_();
    // Front face (CW): cull if CULL == 2 (D3DCULL_CW)
    c.get(0).i32load(SP.CULL).i32(2).eq().if_(); c.i32(0).return_(); c.end();
    c.end();

    // Compute pixel bbox clamped to clip rect [CLIP_L..CLIP_R-1] x [CLIP_T..CLIP_B-1]
    c.get(x0_4).set(minX);
    c.get(x1_4).get(minX).lt_s().if_(); c.get(x1_4).set(minX); c.end();
    c.get(x2_4).get(minX).lt_s().if_(); c.get(x2_4).set(minX); c.end();
    c.get(minX).i32(15).add().i32(4).shr_s().set(minX);
    c.get(0).i32load(SP.CLIP_L).tee(tmpI).get(minX).gt_s().if_(); c.get(tmpI).set(minX); c.end();

    c.get(x0_4).set(maxX);
    c.get(x1_4).get(maxX).gt_s().if_(); c.get(x1_4).set(maxX); c.end();
    c.get(x2_4).get(maxX).gt_s().if_(); c.get(x2_4).set(maxX); c.end();
    c.get(maxX).i32(4).shr_s().set(maxX);
    c.get(0).i32load(SP.CLIP_R).i32(1).sub().tee(tmpI).get(maxX).lt_s().if_(); c.get(tmpI).set(maxX); c.end();
    c.get(minX).get(maxX).gt_s().if_(); c.i32(0).return_(); c.end();

    c.get(y0_4).set(minY);
    c.get(y1_4).get(minY).lt_s().if_(); c.get(y1_4).set(minY); c.end();
    c.get(y2_4).get(minY).lt_s().if_(); c.get(y2_4).set(minY); c.end();
    c.get(minY).i32(15).add().i32(4).shr_s().set(minY);
    c.get(0).i32load(SP.CLIP_T).tee(tmpI).get(minY).gt_s().if_(); c.get(tmpI).set(minY); c.end();

    c.get(y0_4).set(maxY);
    c.get(y1_4).get(maxY).gt_s().if_(); c.get(y1_4).set(maxY); c.end();
    c.get(y2_4).get(maxY).gt_s().if_(); c.get(y2_4).set(maxY); c.end();
    c.get(maxY).i32(4).shr_s().set(maxY);
    c.get(0).i32load(SP.CLIP_B).i32(1).sub().tee(tmpI).get(maxY).lt_s().if_(); c.get(tmpI).set(maxY); c.end();
    c.get(minY).get(maxY).gt_s().if_(); c.i32(0).return_(); c.end();

    // Top-left fill biases (computed BEFORE allocating TriData so empty 1x1 sub-pixel triangles reject early!)
    const setBias = (xa, ya, xb, yb, bit) => {
      c.get(yb).get(ya).lt_s().get(yb).get(ya).eq().get(xb).get(xa).gt_s().and().or().eqz().if_();
      c.get(flags).i32(bit).or().set(flags);
      c.end();
    };
    setBias(x0_4, y0_4, x1_4, y1_4, TRI_FLAG.BIAS0);
    setBias(x1_4, y1_4, x2_4, y2_4, TRI_FLAG.BIAS1);
    setBias(x2_4, y2_4, x0_4, y0_4, TRI_FLAG.BIAS2);
    c.get(0).i32load(SP.FLAT).if_(); c.get(flags).i32(TRI_FLAG.FLAT).or().set(flags); c.end();

    // Early 1x1 sub-pixel triangle reject
    c.get(minX).get(maxX).eq().get(minY).get(maxY).eq().and().if_();
      const test1px = (xa, ya, xb, yb, bit) => {
        c.get(xb).get(xa).sub().extend_s().get(minY).i32(4).shl().get(ya).sub().extend_s().i64mul()
          .get(ya).get(yb).sub().extend_s().get(minX).i32(4).shl().get(xa).sub().extend_s().i64mul().i64add();
        c.get(flags).i32(bit).and().if_(T.i64); c.i64(-1); c.else_(); c.i64(0); c.end().i64add()
          .i64(0).i64lt_s().if_(); c.i32(0).return_(); c.end();
      };
      test1px(x0_4, y0_4, x1_4, y1_4, TRI_FLAG.BIAS0);
      test1px(x1_4, y1_4, x2_4, y2_4, TRI_FLAG.BIAS1);
      test1px(x2_4, y2_4, x0_4, y0_4, TRI_FLAG.BIAS2);
    c.end();

    // Surviving triangle! Now load pre-projected sz & rhw (using post-swap v1/v2 pointers!)
    c.get(5).if_();
      c.get(1).f32load(OV.SCR + 8).set(sz0); c.get(1).f32load(OV.SCR + 12).set(rhw0);
      c.get(2).f32load(OV.SCR + 8).set(sz1); c.get(2).f32load(OV.SCR + 12).set(rhw1);
      c.get(3).f32load(OV.SCR + 8).set(sz2); c.get(3).f32load(OV.SCR + 12).set(rhw2);
    c.end();

    // Allocate TriData + pre-reserve ALL required tile bin chunks atomically BEFORE touching any tile bin!
    // Guarantees zero partial triangles and zero double-blending when Frame Arena fills mid-draw.
    c.get(minX).i32(TILE_SHIFT).shr_s().set(tx0);
    c.get(maxX).i32(TILE_SHIFT).shr_s().set(tx1);
    c.get(minY).i32(TILE_SHIFT).shr_s().set(ty0);
    c.get(maxY).i32(TILE_SHIFT).shr_s().set(ty1);
    c.get(0).i32load(SP.TILE_COLS).set(tileCols);
    c.get(0).i32load(SP.ARENA_END).set(arenaEnd);

    c.get(0).i32load(SP.VAR_COUNT).set(varCount);
    c.i32(TRI.HEADER_BYTES).get(varCount).i32(12).mul().add().i32(15).add().i32(-16).and().set(triBytes);
    c.get(0).i32load(SP.ARENA_PTR_LOC).i32load(0).i32(15).add().i32(-16).and().set(triPtr);
    c.get(triPtr).get(triBytes).add().set(arenaPtr);
    c.get(arenaPtr).get(arenaEnd).gt_u().if_(); c.i32(-1).return_(); c.end();

    // Fast worst-case check: (arenaPtr + bboxTiles * BIN_CHUNK_BYTES <= arenaEnd) -> guaranteed to fit (2 ops!)
    c.get(tx1).get(tx0).sub().i32(1).add().get(ty1).get(ty0).sub().i32(1).add().mul().set(tmpI);
    c.get(arenaPtr).get(tmpI).i32(BIN_CHUNK_BYTES).mul().add().get(arenaEnd).gt_u().if_();
      // Near end of Frame Arena: count exact chunks needed across bbox tiles before mutating anything!
      c.i32(0).set(needChunks);
      c.get(ty0).set(ty);
      const cly = c.loop();
      c.get(tx0).set(tx);
      const clx = c.loop();
      c.get(0).i32load(SP.BIN_TAILS).get(ty).get(tileCols).mul().get(tx).add().i32(2).shl().add().i32load(0).tee(tailPtr);
      c.eqz().if_(T.i32); c.i32(1);
      c.else_(); c.get(tailPtr).i32load(4).i32(BIN_CHUNK_CAP).ge_s();
      c.end().if_();
        c.get(needChunks).i32(1).add().set(needChunks);
      c.end();
      c.get(tx).i32(1).add().tee(tx).get(tx1).le_s().br_if(clx);
      c.end();
      c.get(ty).i32(1).add().tee(ty).get(ty1).le_s().br_if(cly);
      c.end();
      c.get(arenaPtr).get(needChunks).i32(BIN_CHUNK_BYTES).mul().add().get(arenaEnd).gt_u().if_();
        c.i32(-1).return_();
      c.end();
    c.end();

    // Float plane equation basis using snapped coordinates (matches exact rasterized coverage!)
    // Use snapped sx0 = x0_4 * (1/16) so barycentric weights match edge equations at subpixel boundaries
    c.get(x0_4).f32convert_i32_s().f32c(0.0625).f32mul().set(sx0);
    c.get(y0_4).f32convert_i32_s().f32c(0.0625).f32mul().set(sy0);
    c.get(x1_4).get(x0_4).sub().f32convert_i32_s().f32c(0.0625).f32mul().set(dx1);
    c.get(y1_4).get(y0_4).sub().f32convert_i32_s().f32c(0.0625).f32mul().set(dy1);
    c.get(x2_4).get(x0_4).sub().f32convert_i32_s().f32c(0.0625).f32mul().set(dx2);
    c.get(y2_4).get(y0_4).sub().f32convert_i32_s().f32c(0.0625).f32mul().set(dy2);
    c.f32c(1.0).get(dx1).get(dy2).f32mul().get(dy1).get(dx2).f32mul().f32sub().f32div().set(invArea);

    // Depth plane + depth bias
    const plane = (v0, v1, v2, outDx, outDy) => {
      c.get(v1).get(v0).f32sub().set(dq1);
      c.get(v2).get(v0).f32sub().set(dq2);
      c.get(dq1).get(dy2).f32mul().get(dq2).get(dy1).f32mul().f32sub().get(invArea).f32mul().set(outDx);
      c.get(dx1).get(dq2).f32mul().get(dx2).get(dq1).f32mul().f32sub().get(invArea).f32mul().set(outDy);
    };
    plane(sz0, sz1, sz2, dzdx, dzdy);
    c.get(0).f32load(SP.DEPTH_BIAS).get(0).f32load(SP.SLOPE_BIAS)
      .get(dzdx).f32abs().get(dzdy).f32abs().f32max().f32mul().f32add().set(bias);
    c.get(sz0).get(bias).f32add().set(sz0);
    c.get(sz1).get(bias).f32add().set(sz1);
    c.get(sz2).get(bias).f32add().set(sz2);
    c.get(sz0).get(sz1).f32min().get(sz2).f32min().f32c(0.0).f32max().set(minZ);
    c.get(sz0).get(sz1).f32max().get(sz2).f32max().f32c(1.0).f32min().set(maxZ);

    // RHW plane + constant-RHW detection
    plane(rhw0, rhw1, rhw2, drhwdx, drhwdy);
    c.get(drhwdx).f32abs().f32c(1e-9).f32lt().get(drhwdy).f32abs().f32c(1e-9).f32lt().and().if_();
    c.get(flags).i32(TRI_FLAG.RHW_CONST).or().set(flags);
    c.end();

    // Store TriData header
    c.get(triPtr).get(0).i32load(SP.PIPE_IDX).i32store(TRI.PIPE_IDX);
    c.get(triPtr).get(0).i32load(SP.DRAW_STATE).i32store(TRI.DRAW_STATE);
    c.get(triPtr).get(flags).i32store(TRI.FLAGS);
    c.get(triPtr).get(minX).get(minY).i32(16).shl().or().i32store(TRI.MIN_XY);
    c.get(triPtr).get(maxX).get(maxY).i32(16).shl().or().i32store(TRI.MAX_XY);
    c.get(triPtr).get(x0_4).i32store(TRI.X0_4); c.get(triPtr).get(y0_4).i32store(TRI.Y0_4);
    c.get(triPtr).get(x1_4).i32store(TRI.X1_4); c.get(triPtr).get(y1_4).i32store(TRI.Y1_4);
    c.get(triPtr).get(x2_4).i32store(TRI.X2_4); c.get(triPtr).get(y2_4).i32store(TRI.Y2_4);
    c.get(triPtr).get(sx0).f32store(TRI.REF_X); c.get(triPtr).get(sy0).f32store(TRI.REF_Y);
    c.get(triPtr).get(sz0).f32store(TRI.Z0); c.get(triPtr).get(dzdx).f32store(TRI.DZDX); c.get(triPtr).get(dzdy).f32store(TRI.DZDY);
    c.get(triPtr).get(rhw0).f32store(TRI.RHW0); c.get(triPtr).get(drhwdx).f32store(TRI.DRHWDX); c.get(triPtr).get(drhwdy).f32store(TRI.DRHWDY);
    c.get(triPtr).get(minZ).f32store(TRI.MIN_Z); c.get(triPtr).get(maxZ).f32store(TRI.MAX_Z);
    c.get(triPtr).get(varCount).i32store(TRI.VAR_COUNT);

    // Pack active varying planes at TRI.HEADER_BYTES + k * 12 (4-wide f32x4 SIMD when !FLAT!)
    c.get(varCount).i32(0).gt_s().if_();
      c.get(0).i32load(SP.VAR_OFFS_PTR).set(varOffsPtr);
      c.get(dy2).get(invArea).f32mul().set(dy2Inv);
      c.get(dy1).get(invArea).f32mul().set(dy1Inv);
      c.get(dx1).get(invArea).f32mul().set(dx1Inv);
      c.get(dx2).get(invArea).f32mul().set(dx2Inv);
      c.i32(0).set(k);
      c.get(triPtr).i32(TRI.HEADER_BYTES).add().set(dstOff);

      c.get(flags).i32(TRI_FLAG.FLAT).and().eqz().get(varCount).i32(4).ge_s().and().if_();
        // Fast 4-wide f32x4 SIMD varying plane loop (4 varyings per iteration — 99.9% of all triangles!)
        c.get(dy2Inv).f32x4splat().set(dy2InvV);
        c.get(dy1Inv).f32x4splat().set(dy1InvV);
        c.get(dx1Inv).f32x4splat().set(dx1InvV);
        c.get(dx2Inv).f32x4splat().set(dx2InvV);
        c.get(flags).i32(TRI_FLAG.RHW_CONST).and().eqz().if_();
          c.get(rhw0).f32x4splat().set(rhw0V);
          c.get(rhw1).f32x4splat().set(rhw1V);
          c.get(rhw2).f32x4splat().set(rhw2V);
        c.end();
        const vlp4 = c.loop();
          // varOffs is strictly sorted (multiples of 4): off3 - off0 == 12 iff 4 contiguous floats -> 1 v128load per vertex!
          c.get(varOffsPtr).get(k).i32(2).shl().add().tee(tmpI).i32load(0).set(off);
          c.get(tmpI).i32load(12).get(off).sub().i32(12).eq().if_();
            c.get(1).get(off).add().v128load(0).set(q0V);
            c.get(2).get(off).add().v128load(0).set(q1V);
            c.get(3).get(off).add().v128load(0).set(q2V);
          c.else_();
            for (let lane = 0; lane < 4; lane++) {
              if (lane > 0) c.get(tmpI).i32load(lane * 4).set(off);
              if (lane === 0) {
                c.get(1).get(off).add().v128load32zero(0).set(q0V);
                c.get(2).get(off).add().v128load32zero(0).set(q1V);
                c.get(3).get(off).add().v128load32zero(0).set(q2V);
              } else {
                c.get(1).get(off).add().get(q0V).v128load32lane(0, lane).set(q0V);
                c.get(2).get(off).add().get(q1V).v128load32lane(0, lane).set(q1V);
                c.get(3).get(off).add().get(q2V).v128load32lane(0, lane).set(q2V);
              }
            }
          c.end();
          c.get(flags).i32(TRI_FLAG.RHW_CONST).and().eqz().if_();
            c.get(q0V).get(rhw0V).f32x4mul().set(q0V);
            c.get(q1V).get(rhw1V).f32x4mul().set(q1V);
            c.get(q2V).get(rhw2V).f32x4mul().set(q2V);
          c.end();
          c.get(q1V).get(q0V).f32x4sub().set(dq1V);
          c.get(q2V).get(q0V).f32x4sub().set(dq2V);
          c.get(dq1V).get(dy2InvV).f32x4mul().get(dq2V).get(dy1InvV).f32x4mul().f32x4sub().set(dvdxV);
          c.get(dq2V).get(dx1InvV).f32x4mul().get(dq1V).get(dx2InvV).f32x4mul().f32x4sub().set(dvdyV);
          for (let lane = 0; lane < 4; lane++) {
            c.get(dstOff).get(q0V).v128store32lane(lane * 12, lane);
            c.get(dstOff).get(dvdxV).v128store32lane(lane * 12 + 4, lane);
            c.get(dstOff).get(dvdyV).v128store32lane(lane * 12 + 8, lane);
          }
          c.get(dstOff).i32(48).add().set(dstOff);
          c.get(k).i32(4).add().tee(k).i32(4).add().get(varCount).le_s().br_if(vlp4);
        c.end();
      c.end();

      // Scalar tail (or FLAT shader)
      c.get(k).get(varCount).lt_s().if_();
        const vlp = c.loop();
        c.get(varOffsPtr).get(k).i32(2).shl().add().i32load(0).set(off);
        c.get(flags).i32(TRI_FLAG.FLAT).and().i32(0).ne().get(off).i32(16).ge_s().and().get(off).i32(48).lt_s().and().if_();
          c.get(4).get(off).add().f32load(0).set(q0);
          c.get(dstOff).get(q0).f32store(0);
          c.get(dstOff).f32c(0).f32store(4);
          c.get(dstOff).f32c(0).f32store(8);
        c.else_();
          c.get(1).get(off).add().f32load(0).set(q0);
          c.get(2).get(off).add().f32load(0).set(q1);
          c.get(3).get(off).add().f32load(0).set(q2);
          c.get(flags).i32(TRI_FLAG.RHW_CONST).and().eqz().if_();
            c.get(q0).get(rhw0).f32mul().set(q0);
            c.get(q1).get(rhw1).f32mul().set(q1);
            c.get(q2).get(rhw2).f32mul().set(q2);
          c.end();
          c.get(q1).get(q0).f32sub().set(dq1);
          c.get(q2).get(q0).f32sub().set(dq2);
          c.get(dq1).get(dy2Inv).f32mul().get(dq2).get(dy1Inv).f32mul().f32sub().set(dvdx);
          c.get(dq2).get(dx1Inv).f32mul().get(dq1).get(dx2Inv).f32mul().f32sub().set(dvdy);
          c.get(dstOff).get(q0).f32store(0);
          c.get(dstOff).get(dvdx).f32store(4);
          c.get(dstOff).get(dvdy).f32store(8);
        c.end();
        c.get(dstOff).i32(12).add().set(dstOff);
        c.get(k).i32(1).add().tee(k).get(varCount).lt_s().br_if(vlp);
        c.end();
      c.end();
    c.end();

    // Helper: append `(triPtr | fullCover)` to tile `tileIdx`
    const emitAppendTile = () => {
      c.get(0).i32load(SP.BIN_TAILS).get(tileIdx).i32(2).shl().add().i32load(0).set(tailPtr);
      c.get(tailPtr).eqz().if_(T.i32); c.i32(1);
      c.else_(); c.get(tailPtr).i32load(4).i32(BIN_CHUNK_CAP).ge_s();
      c.end().if_();
      c.get(arenaPtr).set(newChunk);
      c.get(arenaPtr).i32(BIN_CHUNK_BYTES).add().set(arenaPtr);
      c.get(arenaPtr).get(arenaEnd).gt_u().if_(); c.i32(-1).return_(); c.end();
      c.get(newChunk).i32(0).i32store(0); // next = 0
      c.get(newChunk).i32(0).i32store(4); // count = 0
      c.get(tailPtr).eqz().if_();
      c.get(0).i32load(SP.BIN_HEADS).get(tileIdx).i32(2).shl().add().get(newChunk).i32store(0);
      c.else_();
      c.get(tailPtr).get(newChunk).i32store(0);
      c.end();
      c.get(0).i32load(SP.BIN_TAILS).get(tileIdx).i32(2).shl().add().get(newChunk).i32store(0);
      c.get(newChunk).set(tailPtr);
      c.end();

      c.get(tailPtr).i32load(4).set(cnt);
      c.get(tailPtr).i32(8).add().get(cnt).i32(2).shl().add().get(triPtr).get(fullCover).or().i32store(0);
      c.get(tailPtr).get(cnt).i32(1).add().i32store(4);
      c.get(0).i32load(SP.TILE_ACTIVE).get(tileIdx).add().i32(1).i32store8(0);
    };

    // Fast path: 1x1 single-tile triangle (~60% of 3D mesh tris!) -> direct append, zero loops!
    c.get(tx0).get(tx1).eq().get(ty0).get(ty1).eq().and().if_();
      c.i32(0).set(fullCover);
      c.get(ty0).get(tileCols).mul().get(tx0).add().set(tileIdx);
      emitAppendTile();
    c.else_();
      // multiTile = (tx1 - tx0 + 1) * (ty1 - ty0 + 1) > 2
      c.get(tx1).get(tx0).sub().i32(1).add().get(ty1).get(ty0).sub().i32(1).add().mul().i32(2).gt_s().set(multiTile);

      // Precompute incremental i64 tile-edge start + steps + inner-clip tile bounds ONCE (ZERO i64.mul inside loops!)
      c.get(multiTile).if_();
        const prepEdgeInc = (xa, ya, xb, yb, ea, eb, oMax, oMin, sX, sY, biasBit, eRowOut) => {
          c.get(ya).get(yb).sub().extend_s().set(ea);
          c.get(xb).get(xa).sub().extend_s().set(eb);
          c.get(ea).i64(496).i64mul().tee(dMax).i64(0).i64lt_s().if_(); c.i64(0).set(dMax); c.end();
          c.get(eb).i64(496).i64mul().tee(dMin).i64(0).i64gt_s().if_(); c.get(dMax).get(dMin).i64add().set(dMax); c.end();
          c.get(dMax).set(oMax);
          c.get(ea).i64(496).i64mul().tee(dMin).i64(0).i64gt_s().if_(); c.i64(0).set(dMin); c.end();
          c.get(eb).i64(496).i64mul().tee(dMax).i64(0).i64lt_s().if_(); c.get(dMin).get(dMax).i64add().set(dMin); c.end();
          c.get(dMin).set(oMin);
          c.get(ea).i64(TILE_SHIFT + 4).i64shl().set(sX);
          c.get(eb).i64(TILE_SHIFT + 4).i64shl().set(sY);
          // Initial edge value at tile (tx0, ty0)
          c.get(eb).get(ty0).i32(TILE_SHIFT + 4).shl().get(yb === y1_4 && xa === x0_4 ? ya : ya).sub().extend_s().i64mul()
            .get(ea).get(tx0).i32(TILE_SHIFT + 4).shl().get(xa).sub().extend_s().i64mul().i64add();
          c.get(flags).i32(biasBit).and().if_(T.i64); c.i64(-1); c.else_(); c.i64(0); c.end().i64add().set(eRowOut);
        };
        prepEdgeInc(x0_4, y0_4, x1_4, y1_4, a0, b0, dMax0, dMin0, stepX0, stepY0, TRI_FLAG.BIAS0, e0Row);
        prepEdgeInc(x1_4, y1_4, x2_4, y2_4, a1, b1, dMax1, dMin1, stepX1, stepY1, TRI_FLAG.BIAS1, e1Row);
        prepEdgeInc(x2_4, y2_4, x0_4, y0_4, a2, b2, dMax2, dMin2, stepX2, stepY2, TRI_FLAG.BIAS2, e2Row);
        // Precompute inner tile range fully contained in [CLIP_L..CLIP_R] x [CLIP_T..CLIP_B]
        c.get(0).i32load(SP.CLIP_L).i32(31).add().i32(TILE_SHIFT).shr_s().set(inTx0);
        c.get(0).i32load(SP.CLIP_R).i32(TILE_SHIFT).shr_s().i32(1).sub().set(inTx1);
        c.get(0).i32load(SP.CLIP_T).i32(31).add().i32(TILE_SHIFT).shr_s().set(inTy0);
        c.get(0).i32load(SP.CLIP_B).i32(TILE_SHIFT).shr_s().i32(1).sub().set(inTy1);
      c.end();

      c.get(ty0).set(ty);
      const tly = c.loop();
      c.get(multiTile).if_();
        c.get(e0Row).set(e0); c.get(e1Row).set(e1); c.get(e2Row).set(e2);
        c.get(ty).get(inTy0).ge_s().get(ty).get(inTy1).le_s().and().set(rowInClip);
      c.end();
      c.get(ty).get(tileCols).mul().get(tx0).add().set(tileIdx);
      c.get(tx0).set(tx);
      const tlx = c.loop();
      c.i32(0).set(fullCover);

      const skipTile = c.block();
      c.get(multiTile).if_();
        c.get(e0).get(dMax0).i64add().i64(0).i64lt_s().br_if(skipTile);
        c.get(e1).get(dMax1).i64add().i64(0).i64lt_s().br_if(skipTile);
        c.get(e2).get(dMax2).i64add().i64(0).i64lt_s().br_if(skipTile);
        c.get(rowInClip)
          .get(tx).get(inTx0).ge_s().and()
          .get(tx).get(inTx1).le_s().and()
          .get(e0).get(dMin0).i64add().i64(0).i64ge_s().and()
          .get(e1).get(dMin1).i64add().i64(0).i64ge_s().and()
          .get(e2).get(dMin2).i64add().i64(0).i64ge_s().and().set(fullCover);
      c.end();

      emitAppendTile();
      c.end(); // skipTile

      c.get(multiTile).if_();
        c.get(e0).get(stepX0).i64add().set(e0);
        c.get(e1).get(stepX1).i64add().set(e1);
        c.get(e2).get(stepX2).i64add().set(e2);
      c.end();
      c.get(tileIdx).i32(1).add().set(tileIdx);
      c.get(tx).i32(1).add().tee(tx).get(tx1).le_s().br_if(tlx);
      c.end();
      c.get(multiTile).if_();
        c.get(e0Row).get(stepY0).i64add().set(e0Row);
        c.get(e1Row).get(stepY1).i64add().set(e1Row);
        c.get(e2Row).get(stepY2).i64add().set(e2Row);
      c.end();
      c.get(ty).i32(1).add().tee(ty).get(ty1).le_s().br_if(tly);
      c.end();
    c.end();

    // Commit updated arenaPtr and increment TRIS_EMITTED
    c.get(0).i32load(SP.ARENA_PTR_LOC).get(arenaPtr).i32store(0);
    c.get(0).get(0).i32load(SP.TRIS_EMITTED).i32(1).add().i32store(SP.TRIS_EMITTED);
    c.i32(1);
    return mod.func([T.i32, T.i32, T.i32, T.i32, T.i32, T.i32], [T.i32], L.types, c, 'emit_tri');
  })();

  // ---- 3b. Atomic reservation helper for multi-triangle primitives (clipped polygon fans, points, lines):
  // reserve_multi(pPtr, vertsBase, vCount, kTris, isRhw) -> 1 if all kTris + chunks fit, 0 if arena must flush first.
  const fnReserveMulti = (() => {
    const c = new SoftCode(1536);
    // Params: 0:pPtr, 1:vertsBase, 2:vCount, 3:kTris, 4:isRhw
    const L = new LocalAlloc(5);
    const i = L.i32(), vp = L.i32(), triBytes = L.i32(), needTri = L.i32(), arenaEnd = L.i32();
    const minX = L.i32(), maxX = L.i32(), minY = L.i32(), maxY = L.i32(), ix = L.i32(), iy = L.i32();
    const tx0 = L.i32(), tx1 = L.i32(), ty0 = L.i32(), ty1 = L.i32(), tx = L.i32(), ty = L.i32();
    const tileCols = L.i32(), tailPtr = L.i32(), needChunks = L.i32(), tmpI = L.i32();
    const sx = L.f32(), sy = L.f32(), rhw = L.f32();

    c.get(0).i32load(SP.ARENA_END).set(arenaEnd);
    c.i32(TRI.HEADER_BYTES).get(0).i32load(SP.VAR_COUNT).i32(12).mul().add().i32(15).add().i32(-16).and().set(triBytes);
    c.get(0).i32load(SP.ARENA_PTR_LOC).i32load(0).i32(15).add().i32(-16).and()
      .get(3).get(triBytes).mul().add().set(needTri);
    c.get(needTri).get(arenaEnd).gt_u().if_(); c.i32(0).return_(); c.end();

    // Compute screen bbox over vertsBase[0..vCount-1] (bufA stride = CLIP_STRIDE = 192B)
    c.i32(0x7fffffff).set(minX); c.i32(-0x7fffffff).set(maxX);
    c.i32(0x7fffffff).set(minY); c.i32(-0x7fffffff).set(maxY);
    c.i32(0).set(i);
    const vlp = c.loop();
    c.get(1).get(i).i32(CLIP_STRIDE).mul().add().set(vp);
    c.get(4).if_();
      c.get(vp).f32load(0).set(sx);
      c.get(vp).f32load(4).set(sy);
    c.else_();
      c.f32c(1.0).get(vp).f32load(12).f32c(1e-7).f32max().f32div().set(rhw);
      c.get(0).f32load(SP.VP_X).get(vp).f32load(0).get(rhw).f32mul().f32c(0.5).f32mul().f32c(0.5).f32add().get(0).f32load(SP.VP_W).f32mul().f32add().set(sx);
      c.get(0).f32load(SP.VP_Y).f32c(0.5).get(vp).f32load(4).get(rhw).f32mul().f32c(0.5).f32mul().f32sub().get(0).f32load(SP.VP_H).f32mul().f32add().set(sy);
    c.end();
    c.get(sx).f32floor().i32trunc_sat_f32_s().set(ix);
    c.get(sy).f32floor().i32trunc_sat_f32_s().set(iy);
    c.get(ix).get(minX).lt_s().if_(); c.get(ix).set(minX); c.end();
    c.get(ix).i32(1).add().get(maxX).gt_s().if_(); c.get(ix).i32(1).add().set(maxX); c.end();
    c.get(iy).get(minY).lt_s().if_(); c.get(iy).set(minY); c.end();
    c.get(iy).i32(1).add().get(maxY).gt_s().if_(); c.get(iy).i32(1).add().set(maxY); c.end();
    c.get(i).i32(1).add().tee(i).get(2).lt_s().br_if(vlp);
    c.end();

    c.get(0).i32load(SP.CLIP_L).tee(tmpI).get(minX).gt_s().if_(); c.get(tmpI).set(minX); c.end();
    c.get(0).i32load(SP.CLIP_R).i32(1).sub().tee(tmpI).get(maxX).lt_s().if_(); c.get(tmpI).set(maxX); c.end();
    c.get(0).i32load(SP.CLIP_T).tee(tmpI).get(minY).gt_s().if_(); c.get(tmpI).set(minY); c.end();
    c.get(0).i32load(SP.CLIP_B).i32(1).sub().tee(tmpI).get(maxY).lt_s().if_(); c.get(tmpI).set(maxY); c.end();
    c.get(minX).get(maxX).gt_s().get(minY).get(maxY).gt_s().or().if_(); c.i32(1).return_(); c.end();

    c.get(minX).i32(TILE_SHIFT).shr_s().set(tx0);
    c.get(maxX).i32(TILE_SHIFT).shr_s().set(tx1);
    c.get(minY).i32(TILE_SHIFT).shr_s().set(ty0);
    c.get(maxY).i32(TILE_SHIFT).shr_s().set(ty1);
    c.get(tx1).get(tx0).sub().i32(1).add().get(ty1).get(ty0).sub().i32(1).add().mul().set(tmpI);
    c.get(needTri).get(tmpI).i32(BIN_CHUNK_BYTES).mul().add().get(arenaEnd).le_u().if_(); c.i32(1).return_(); c.end();

    // Near end of Frame Arena: count tiles whose current tail chunk cannot hold all kTris (at most 1 chunk per tile since kTris <= 10 << 62!)
    c.get(0).i32load(SP.TILE_COLS).set(tileCols);
    c.i32(0).set(needChunks);
    c.get(ty0).set(ty);
    const cly = c.loop();
    c.get(tx0).set(tx);
    const clx = c.loop();
    c.get(0).i32load(SP.BIN_TAILS).get(ty).get(tileCols).mul().get(tx).add().i32(2).shl().add().i32load(0).tee(tailPtr);
    c.eqz().if_(T.i32); c.i32(1);
    c.else_(); c.get(tailPtr).i32load(4).get(3).add().i32(BIN_CHUNK_CAP).gt_s();
    c.end().if_();
      c.get(needChunks).i32(1).add().set(needChunks);
    c.end();
    c.get(tx).i32(1).add().tee(tx).get(tx1).le_s().br_if(clx);
    c.end();
    c.get(ty).i32(1).add().tee(ty).get(ty1).le_s().br_if(cly);
    c.end();
    c.get(needTri).get(needChunks).i32(BIN_CHUNK_BYTES).mul().add().get(arenaEnd).le_u();
    return mod.func([T.i32, T.i32, T.i32, T.i32, T.i32], [T.i32], L.types, c, 'reserve_multi');
  })();

  // ---- 4. setup_and_bin(paramsPtr) -> nextPrimIndex (== PRIM_COUNT if all finished, < PRIM_COUNT if arena full!)
  const fnSetup = (() => {
    const c = new SoftCode(4096);
    // Param 0: pPtr
    const L = new LocalAlloc(1);
    const p = L.i32(), pEnd = L.i32(), pType = L.i32();
    const idxMode = L.i32(), idxPtr = L.i32(), idxStart = L.i32(), idxSub = L.i32(), vertsPtr = L.i32();
    const i0 = L.i32(), i1 = L.i32(), i2 = L.i32();
    const v0 = L.i32(), v1 = L.i32(), v2 = L.i32();
    const c0 = L.i32(), c1 = L.i32(), c2 = L.i32();
    const bufA = L.i32(), bufB = L.i32(), polyN = L.i32(), f = L.i32(), res = L.i32();
    const rhw = L.i32(), cx = L.f32(), cy = L.f32(), cz = L.f32(), cw = L.f32();
    const half = L.f32(), dx = L.f32(), dy = L.f32(), len = L.f32();
    const z0L = L.f32(), z1L = L.f32(), tL = L.f32(), kL = L.i32();

    // Fetch vertex index from hoisted locals (zero per-vertex SP memory reloads!)
    const fetchIdx = (slotEmit, outLoc) => {
      c.get(idxMode).eqz().if_(T.i32);
      slotEmit();
      c.else_(); c.get(idxMode).i32(1).eq().if_(T.i32);
      c.get(idxPtr).get(idxStart); slotEmit(); c.add().i32(1).shl().add().i32load16u(0).get(idxSub).sub();
      c.else_(); c.get(idxMode).i32(2).eq().if_(T.i32);
      c.get(idxPtr).get(idxStart); slotEmit(); c.add().i32(2).shl().add().i32load(0).get(idxSub).sub();
      c.else_();
      c.get(idxPtr); slotEmit(); c.i32(2).shl().add().i32load(0);
      c.end().end().end().set(outLoc);
    };

    const vertAddr = (idxLoc, outAddr) => {
      c.get(vertsPtr).get(idxLoc).i32(OUT_VERT_BYTES).mul().add().set(outAddr);
    };

    // Submit triangle (v0, v1, v2) using precomputed OV.CLIP & pre-projected OV.SCR!
    const submitTri = (onFull) => {
      c.get(rhw).if_();
      c.get(0).get(v0).get(v1).get(v2).get(v0).i32(1).call(fnEmitTri).i32(-1).eq().br_if(onFull);
      c.else_();
      // Read precomputed 11-bit clipCode from OV.CLIP (3 integer loads instead of 12 f32loads + 33 compares!)
      c.get(v0).i32load(OV.CLIP).set(c0);
      c.get(v1).i32load(OV.CLIP).set(c1);
      c.get(v2).i32load(OV.CLIP).set(c2);
      // Trivial reject: all 3 outside same frustum plane (bits 0..5) or all w <= 0 (bit 10)
      c.get(c0).get(c1).and().get(c2).and().i32(0x43f).and().eqz().if_();
      // Need clip only if any vertex violates z<0, z>w, |x|>4w, |y|>4w, or w<=0 (bits 0,1,6,7,8,9,10 = 0x7c3)
      c.get(c0).get(c1).or().get(c2).or().i32(0x7c3).and().eqz().if_();
      // Fast path: 0 clipping, pre-projected OV.SCR!
      c.get(0).get(v0).get(v1).get(v2).get(v0).i32(1).call(fnEmitTri).i32(-1).eq().br_if(onFull);
      c.else_();
      // Copy 3 vertices (192B CLIP_STRIDE) into bufA, clip against 6 planes ping-ponging bufA <-> bufB
      c.get(bufA).get(v0).i32(CLIP_STRIDE).memcopy();
      c.get(bufA).i32(CLIP_STRIDE).add().get(v1).i32(CLIP_STRIDE).memcopy();
      c.get(bufA).i32(CLIP_STRIDE * 2).add().get(v2).i32(CLIP_STRIDE).memcopy();
      c.i32(3).set(polyN);
      c.get(bufA).get(polyN).get(bufB).i32(0).call(fnClipPlane).set(polyN);
      c.get(bufB).get(polyN).get(bufA).i32(1).call(fnClipPlane).set(polyN);
      c.get(bufA).get(polyN).get(bufB).i32(2).call(fnClipPlane).set(polyN);
      c.get(bufB).get(polyN).get(bufA).i32(3).call(fnClipPlane).set(polyN);
      c.get(bufA).get(polyN).get(bufB).i32(4).call(fnClipPlane).set(polyN);
      c.get(bufB).get(polyN).get(bufA).i32(5).call(fnClipPlane).set(polyN);
      // Triangulate clipped fan from bufA[0], reserving ALL (polyN-2) sub-tris atomically first!
      c.get(polyN).i32(3).ge_s().if_();
      c.get(0).get(bufA).get(polyN).get(polyN).i32(2).sub().i32(0).call(fnReserveMulti).eqz().br_if(onFull);
      c.i32(1).set(f);
      const flp = c.loop();
      c.get(0).get(bufA)
        .get(bufA).get(f).i32(CLIP_STRIDE).mul().add()
        .get(bufA).get(f).i32(1).add().i32(CLIP_STRIDE).mul().add()
        .get(v0).i32(0).call(fnEmitTri).i32(-1).eq().br_if(onFull);
      c.get(f).i32(1).add().tee(f).get(polyN).i32(1).sub().lt_s().br_if(flp);
      c.end();
      c.end();
      c.end();
      c.end();
      c.end();
    };

    c.get(0).i32load(SP.PRIM_START).set(p);
    c.get(0).i32load(SP.PRIM_COUNT).set(pEnd);
    c.get(0).i32load(SP.PRIM_TYPE).set(pType);
    c.get(0).i32load(SP.IDX_MODE).set(idxMode);
    c.get(0).i32load(SP.IDX_PTR).set(idxPtr);
    c.get(0).i32load(SP.IDX_START).set(idxStart);
    c.get(0).i32load(SP.IDX_SUB).set(idxSub);
    c.get(0).i32load(SP.VERTS_PTR).set(vertsPtr);
    c.get(0).i32load(SP.RHW).set(rhw);
    c.get(0).i32load(SP.CLIP_BUF).set(bufA);
    c.get(bufA).i32(16384).add().set(bufB);

    const done = c.block();
    c.get(p).get(pEnd).ge_s().br_if(done);

    const lp = c.loop();
    c.get(pType).i32(4).eq().if_(); // TRIANGLELIST
      fetchIdx(() => c.get(p).i32(3).mul(), i0);
      fetchIdx(() => c.get(p).i32(3).mul().i32(1).add(), i1);
      fetchIdx(() => c.get(p).i32(3).mul().i32(2).add(), i2);
      vertAddr(i0, v0); vertAddr(i1, v1); vertAddr(i2, v2);
      submitTri(done);
    c.else_(); c.get(pType).i32(5).eq().if_(); // TRIANGLESTRIP
      fetchIdx(() => c.get(p), i0);
      fetchIdx(() => c.get(p).i32(1).add(), i1);
      fetchIdx(() => c.get(p).i32(2).add(), i2);
      // Odd triangles flip winding (i1 <-> i2) while keeping i0 as provoking vertex
      c.get(p).i32(1).and().if_();
      vertAddr(i0, v0); vertAddr(i2, v1); vertAddr(i1, v2);
      c.else_();
      vertAddr(i0, v0); vertAddr(i1, v1); vertAddr(i2, v2);
      c.end();
      submitTri(done);
    c.else_(); c.get(pType).i32(6).eq().if_(); // TRIANGLEFAN
      fetchIdx(() => c.i32(0), i0);
      fetchIdx(() => c.get(p).i32(1).add(), i1);
      fetchIdx(() => c.get(p).i32(2).add(), i2);
      vertAddr(i0, v0); vertAddr(i1, v1); vertAddr(i2, v2);
      submitTri(done);
    c.else_(); c.get(pType).i32(1).eq().if_(); // POINTLIST -> screen-aligned quad (2 triangles)
      fetchIdx(() => c.get(p), i0);
      vertAddr(i0, v0);
      // Expand point at v0 into 4 RHW vertices in bufA[0..3] with size = max(1, oPts)
      c.get(v0).f32load(OV.FOG_PTS + 4).f32c(1.0).f32max().f32c(0.5).f32mul().set(half);
      c.get(rhw).if_();
      c.get(v0).f32load(0).set(cx); c.get(v0).f32load(4).set(cy); c.get(v0).f32load(8).set(cz); c.get(v0).f32load(12).set(cw);
      c.else_();
      c.get(v0).f32load(12).set(cw);
      // reject if w <= 0 or z < 0 or z > w
      c.get(cw).f32c(1e-7).f32le().get(v0).f32load(8).f32c(0).f32lt().or().get(v0).f32load(8).get(cw).f32gt().or().if_();
      c.f32c(-1e9).set(cx);
      c.else_();
      c.f32c(1.0).get(cw).f32div().set(cw); // cw now holds rhw
      c.get(0).f32load(SP.VP_X).get(v0).f32load(0).get(cw).f32mul().f32c(0.5).f32mul().f32c(0.5).f32add().get(0).f32load(SP.VP_W).f32mul().f32add().set(cx);
      c.get(0).f32load(SP.VP_Y).f32c(0.5).get(v0).f32load(4).get(cw).f32mul().f32c(0.5).f32mul().f32sub().get(0).f32load(SP.VP_H).f32mul().f32add().set(cy);
      c.get(0).f32load(SP.VP_MINZ).get(v0).f32load(8).get(cw).f32mul().get(0).f32load(SP.VP_MAXZ).get(0).f32load(SP.VP_MINZ).f32sub().f32mul().f32add().set(cz);
      c.end();
      c.end();
      c.get(cx).f32c(-1e8).f32gt().if_();
      // Build 4 corners in bufA[0..3] (stride CLIP_STRIDE) as RHW coords (temporarily force SP.RHW=1, SP.CULL=1 for emit)
      for (let q = 0; q < 4; q++) {
        const dst = q * CLIP_STRIDE;
        c.get(bufA).i32(dst).add().get(v0).i32(CLIP_STRIDE).memcopy();
        c.get(bufA).i32(dst).add().get(cx).get(half); if (q === 0 || q === 3) c.f32sub(); else c.f32add(); c.f32store(0);
        c.get(bufA).i32(dst).add().get(cy).get(half); if (q === 0 || q === 1) c.f32sub(); else c.f32add(); c.f32store(4);
        c.get(bufA).i32(dst).add().get(cz).f32store(8);
        c.get(bufA).i32(dst).add().get(cw).f32store(12);
        c.get(0).i32load(SP.POINT_SPRITE).if_();
        c.get(bufA).i32(dst).add().f32c(q === 0 || q === 3 ? 0.0 : 1.0).f32store(OV.TEX0);
        c.get(bufA).i32(dst).add().f32c(q === 0 || q === 1 ? 0.0 : 1.0).f32store(OV.TEX0 + 4);
        c.end();
      }
      c.get(0).get(bufA).i32(4).i32(2).i32(1).call(fnReserveMulti).eqz().br_if(done);
      c.get(0).i32load(SP.CULL).set(res);
      c.get(0).i32(1).i32store(SP.RHW);
      c.get(0).i32(1).i32store(SP.CULL);
      c.get(0).get(bufA).get(bufA).i32(CLIP_STRIDE).add().get(bufA).i32(CLIP_STRIDE * 2).add().get(bufA).i32(0).call(fnEmitTri).set(c0);
      c.get(0).get(bufA).get(bufA).i32(CLIP_STRIDE * 2).add().get(bufA).i32(CLIP_STRIDE * 3).add().get(bufA).i32(0).call(fnEmitTri).set(c1);
      c.get(0).get(rhw).i32store(SP.RHW);
      c.get(0).get(res).i32store(SP.CULL);
      c.get(c0).i32(-1).eq().get(c1).i32(-1).eq().or().br_if(done);
      c.end();
    c.else_(); // LINELIST (2) or LINESTRIP (3) -> 1px screen-space quad (2 triangles)
      c.get(pType).i32(2).eq().if_();
      fetchIdx(() => c.get(p).i32(1).shl(), i0);
      fetchIdx(() => c.get(p).i32(1).shl().i32(1).add(), i1);
      c.else_();
      fetchIdx(() => c.get(p), i0);
      fetchIdx(() => c.get(p).i32(1).add(), i1);
      c.end();
      vertAddr(i0, v0); vertAddr(i1, v1);
      // Clip 3D line segment in bufB[0..1] (stride CLIP_STRIDE) against near plane (z >= 0) and w >= 1e-5!
      const lerpVert = (dstOff, srcOff, tLoc) => {
        c.i32(0).set(kL);
        const ilp = c.loop();
        c.get(bufB).i32(dstOff).add().get(kL).add();
        c.get(bufB).i32(dstOff).add().get(kL).add().v128load(0);
        c.get(bufB).i32(srcOff).add().get(kL).add().v128load(0)
          .get(bufB).i32(dstOff).add().get(kL).add().v128load(0).f32x4sub();
        c.get(tLoc).f32x4splat().f32x4mul().f32x4add();
        c.v128store(0);
        c.get(kL).i32(16).add().tee(kL).i32(CLIP_STRIDE).lt_s().br_if(ilp);
        c.end();
      };
      c.get(bufB).get(v0).i32(CLIP_STRIDE).memcopy();
      c.get(bufB).i32(CLIP_STRIDE).add().get(v1).i32(CLIP_STRIDE).memcopy();
      c.i32(1).set(res); // res = lineVisible
      c.get(rhw).eqz().if_();
        c.get(bufB).f32load(8).set(z0L);
        c.get(bufB).i32(CLIP_STRIDE).add().f32load(8).set(z1L);
        c.get(z0L).f32c(0.0).f32lt().get(z1L).f32c(0.0).f32lt().and().if_();
          c.i32(0).set(res);
        c.else_(); c.get(z0L).f32c(0.0).f32lt().if_();
          c.get(z0L).get(z0L).get(z1L).f32sub().f32div().set(tL);
          lerpVert(0, CLIP_STRIDE, tL);
        c.else_(); c.get(z1L).f32c(0.0).f32lt().if_();
          c.get(z1L).get(z1L).get(z0L).f32sub().f32div().set(tL);
          lerpVert(CLIP_STRIDE, 0, tL);
        c.end().end().end();
        c.get(res).if_();
          c.get(bufB).f32load(12).set(z0L);
          c.get(bufB).i32(CLIP_STRIDE).add().f32load(12).set(z1L);
          c.get(z0L).f32c(1e-5).f32lt().get(z1L).f32c(1e-5).f32lt().and().if_();
            c.i32(0).set(res);
          c.else_(); c.get(z0L).f32c(1e-5).f32lt().if_();
            c.f32c(1e-5).get(z0L).f32sub().get(z1L).get(z0L).f32sub().f32div().set(tL);
            lerpVert(0, CLIP_STRIDE, tL);
          c.else_(); c.get(z1L).f32c(1e-5).f32lt().if_();
            c.f32c(1e-5).get(z1L).f32sub().get(z0L).get(z1L).f32sub().f32div().set(tL);
            lerpVert(CLIP_STRIDE, 0, tL);
          c.end().end().end();
        c.end();
      c.end();
      const projLineEnd = (srcOff, dstOff) => {
        c.get(bufA).i32(dstOff).add().get(bufB).i32(srcOff).add().i32(CLIP_STRIDE).memcopy();
        c.get(rhw).eqz().if_();
        c.get(bufB).i32(srcOff).add().f32load(12).set(cw);
        c.f32c(1.0).get(cw).f32c(1e-7).f32max().f32div().set(cw);
        c.get(bufA).i32(dstOff).add().get(0).f32load(SP.VP_X).get(bufB).i32(srcOff).add().f32load(0).get(cw).f32mul().f32c(0.5).f32mul().f32c(0.5).f32add().get(0).f32load(SP.VP_W).f32mul().f32add().f32store(0);
        c.get(bufA).i32(dstOff).add().get(0).f32load(SP.VP_Y).f32c(0.5).get(bufB).i32(srcOff).add().f32load(4).get(cw).f32mul().f32c(0.5).f32mul().f32sub().get(0).f32load(SP.VP_H).f32mul().f32add().f32store(4);
        c.get(bufA).i32(dstOff).add().get(0).f32load(SP.VP_MINZ).get(bufB).i32(srcOff).add().f32load(8).get(cw).f32mul().get(0).f32load(SP.VP_MAXZ).get(0).f32load(SP.VP_MINZ).f32sub().f32mul().f32add().f32store(8);
        c.get(bufA).i32(dstOff).add().get(cw).f32store(12);
        c.end();
      };
      c.get(res).if_();
      projLineEnd(0, 0);
      projLineEnd(CLIP_STRIDE, CLIP_STRIDE);
      c.get(bufA).i32(CLIP_STRIDE).add().f32load(0).get(bufA).f32load(0).f32sub().set(dx);
      c.get(bufA).i32(CLIP_STRIDE).add().f32load(4).get(bufA).f32load(4).f32sub().set(dy);
      c.get(dx).get(dx).f32mul().get(dy).get(dy).f32mul().f32add().f32sqrt().set(len);
      c.get(len).f32c(1e-5).f32gt().if_();
      c.get(dy).f32neg().get(len).f32div().f32c(0.5).f32mul().set(cx);
      c.get(dx).get(len).f32div().f32c(0.5).f32mul().set(cy);
      c.get(bufA).i32(CLIP_STRIDE * 2).add().get(bufA).i32(CLIP_STRIDE).add().i32(CLIP_STRIDE).memcopy();
      c.get(bufA).i32(CLIP_STRIDE * 3).add().get(bufA).i32(CLIP_STRIDE).memcopy();
      c.get(bufA).get(bufA).f32load(0).get(cx).f32sub().f32store(0);
      c.get(bufA).get(bufA).f32load(4).get(cy).f32sub().f32store(4);
      c.get(bufA).i32(CLIP_STRIDE).add().get(bufA).i32(CLIP_STRIDE).add().f32load(0).get(cx).f32sub().f32store(0);
      c.get(bufA).i32(CLIP_STRIDE).add().get(bufA).i32(CLIP_STRIDE).add().f32load(4).get(cy).f32sub().f32store(4);
      c.get(bufA).i32(CLIP_STRIDE * 2).add().get(bufA).i32(CLIP_STRIDE * 2).add().f32load(0).get(cx).f32add().f32store(0);
      c.get(bufA).i32(CLIP_STRIDE * 2).add().get(bufA).i32(CLIP_STRIDE * 2).add().f32load(4).get(cy).f32add().f32store(4);
      c.get(bufA).i32(CLIP_STRIDE * 3).add().get(bufA).i32(CLIP_STRIDE * 3).add().f32load(0).get(cx).f32add().f32store(0);
      c.get(bufA).i32(CLIP_STRIDE * 3).add().get(bufA).i32(CLIP_STRIDE * 3).add().f32load(4).get(cy).f32add().f32store(4);
      c.get(0).get(bufA).i32(4).i32(2).i32(1).call(fnReserveMulti).eqz().br_if(done);
      c.get(0).i32load(SP.CULL).set(res);
      c.get(0).i32(1).i32store(SP.RHW); c.get(0).i32(1).i32store(SP.CULL);
      c.get(0).get(bufA).get(bufA).i32(CLIP_STRIDE).add().get(bufA).i32(CLIP_STRIDE * 2).add().get(bufA).i32(0).call(fnEmitTri).set(c0);
      c.get(0).get(bufA).get(bufA).i32(CLIP_STRIDE * 2).add().get(bufA).i32(CLIP_STRIDE * 3).add().get(bufA).i32(0).call(fnEmitTri).set(c1);
      c.get(0).get(rhw).i32store(SP.RHW); c.get(0).get(res).i32store(SP.CULL);
      c.get(c0).i32(-1).eq().get(c1).i32(-1).eq().or().br_if(done);
      c.end();
      c.end();
    c.end().end().end().end();

    c.get(p).i32(1).add().tee(p).get(pEnd).lt_s().br_if(lp);
    c.end();
    c.end(); // done

    c.get(p);
    return mod.func([T.i32], [T.i32], L.types, c, 'setup_and_bin');
  })();
  mod.exportFunc('setup_and_bin', fnSetup);

  return mod.build();
}
