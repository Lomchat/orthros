// WASM Tile Engine module (src/gfx/soft/):
// Runs on EVERY participating thread (main render worker + N-1 helper tile workers) completely
// inside WebAssembly with ZERO JS calls per tile, draw, or triangle!
//  - Claims 32x32 tiles atomically via CTL.NEXT_TILE
//  - Initializes L1 tile buffers (fast SIMD clear OR load from target/depth/stencil memory)
//  - Initializes 8x8 Hi-Z pyramid (maxZ / minZ per 4x4 block + tileMaxZ / tileMinZ)
//  - Walks the tile's bin chunk list in exact draw order, dispatching each triangle via
//    call_indirect(pipeIdx, triPtr, tileBufPtr, tileX, tileY, fullCover)
//  - Flushes finished 32x32 tile back to target color (linear RGBA8 with optional gamma LUT,
//    4x4 micro-tiled RGBA8, or R32F/RG32F/RGBA32F float formats) and depth/stencil memory.
import { ModuleBuilder, SoftCode, T } from './wasm-ext.js';
import {
  INITIAL_PAGES, MAX_PAGES, CTL, PASS, RT_FMT, TILE_SHIFT, TILE_SIZE,
  WORKER_BASE, WORKER_STRIDE, TILE_COLOR_OFF, TILE_DEPTH_OFF, TILE_STENCIL_OFF,
  TILE_HIZ_MAX_OFF, TILE_HIZ_MIN_OFF, TILE_ZMINMAX_OFF,
} from './arena.js';
import { TRI } from './geometry.js';

export const PIPE_TABLE_SIZE = 4096;

class LocalAlloc {
  constructor(n) { this.next = n; this.types = []; }
  alloc(t) { const id = this.next++; this.types.push(t); return id; }
  i32() { return this.alloc(T.i32); }
  f32() { return this.alloc(T.f32); }
  v128() { return this.alloc(T.v128); }
}

/**
 * Build the WASM Tile Engine module.
 * Imports: env.mem (shared memory), env.tbl (WebAssembly.Table of compiled rast_tri functions).
 * Exports: `run_tiles(workerId)`
 * @param {boolean} shared
 */
export function buildTileEngineModule(shared) {
  const mod = new ModuleBuilder();
  mod.importMemory('env', 'mem', INITIAL_PAGES, MAX_PAGES, shared);
  mod.importTable('env', 'tbl', PIPE_TABLE_SIZE, PIPE_TABLE_SIZE);
  // Signature of every compiled rast_tri pipeline function in env.tbl:
  // (triPtr: i32, tileBufPtr: i32, tileX: i32, tileY: i32, fullCover: i32) -> ()
  const rastType = mod.type([T.i32, T.i32, T.i32, T.i32, T.i32], []);

  const c = new SoftCode(8192);
  // Param 0: workerId (0..MAX_WORKERS-1)
  const L = new LocalAlloc(1);
  const tileBuf = L.i32(), totalTiles = L.i32(), tileCols = L.i32();
  const tileId = L.i32(), tx = L.i32(), ty = L.i32(), tileX = L.i32(), tileY = L.i32();
  const w = L.i32(), h = L.i32(), tw = L.i32(), th = L.i32();
  const dw = L.i32(), dh = L.i32(), dtw = L.i32(), dth = L.i32();
  const clrFlags = L.i32(), colorFmt = L.i32(), colorPtr = L.i32(), colorStride = L.i32();
  const depthPtr = L.i32(), depthStride = L.i32(), stencilPtr = L.i32(), stencilStride = L.i32();
  const qx = L.i32(), qy = L.i32(), qOff = L.i32(), px = L.i32(), py = L.i32(), pOff = L.i32();
  const i = L.i32(), chunk = L.i32(), cnt = L.i32(), entry = L.i32(), triPtr = L.i32();
  const v = L.v128(), v2 = L.v128(), vMax = L.v128(), vMin = L.v128();
  const bx = L.i32(), by = L.i32(), bIdx = L.i32();
  const tMax = L.f32(), tMin = L.f32(), fTmp = L.f32();
  const gammaPtr = L.i32(), pix = L.i32();

  // tileBuf = WORKER_BASE + workerId * WORKER_STRIDE
  c.i32(WORKER_BASE).get(0).i32(WORKER_STRIDE).mul().add().set(tileBuf);
  c.i32(0).i32load(PASS.TOTAL_TILES * 4).set(totalTiles);
  c.i32(0).i32load(PASS.TILE_COLS * 4).set(tileCols);
  c.i32(0).i32load(PASS.W * 4).set(w);
  c.i32(0).i32load(PASS.H * 4).set(h);
  c.i32(0).i32load(PASS.CLEAR_FLAGS * 4).set(clrFlags);
  c.i32(0).i32load(PASS.COLOR_FMT * 4).set(colorFmt);
  c.i32(0).i32load(PASS.COLOR_PTR * 4).set(colorPtr);
  c.i32(0).i32load(PASS.COLOR_STRIDE * 4).set(colorStride);
  c.i32(0).i32load(PASS.DEPTH_PTR * 4).set(depthPtr);
  c.i32(0).i32load(PASS.DEPTH_STRIDE * 4).set(depthStride);
  c.i32(0).i32load(PASS.DEPTH_W * 4).tee(dw).get(w).gt_s().if_(); c.get(w).set(dw); c.end();
  c.i32(0).i32load(PASS.DEPTH_H * 4).tee(dh).get(h).gt_s().if_(); c.get(h).set(dh); c.end();
  c.i32(0).i32load(PASS.STENCIL_PTR * 4).set(stencilPtr);
  c.i32(0).i32load(PASS.STENCIL_STRIDE * 4).set(stencilStride);
  c.i32(0).i32load(PASS.GAMMA_PTR * 4).set(gammaPtr);

  const doneAll = c.block();
  const tileLoop = c.loop();

  // Claim next tile (atomic if shared, plain load/store if single-threaded)
  if (shared) {
    c.i32(CTL.NEXT_TILE * 4).i32(1).i32atomicAdd(0).tee(tileId);
  } else {
    c.i32(CTL.NEXT_TILE * 4).i32load(0).tee(tileId);
    c.i32(CTL.NEXT_TILE * 4).get(tileId).i32(1).add().i32store(0);
    c.get(tileId);
  }
  c.get(totalTiles).ge_s().br_if(doneAll);

  // Skip untouched tile if no clear AND no triangles binned AND no gamma pass needed
  c.get(clrFlags).eqz().get(gammaPtr).eqz().and().if_();
  c.i32(0).i32load(PASS.TILE_ACTIVE_PTR * 4).get(tileId).add().i32load8u(0).eqz().br_if(tileLoop);
  c.end();

  // tx = tileId % tileCols, ty = tileId / tileCols
  c.get(tileId).get(tileCols).div_u().set(ty);
  c.get(tileId).get(ty).get(tileCols).mul().sub().set(tx);
  c.get(tx).i32(TILE_SHIFT).shl().set(tileX);
  c.get(ty).i32(TILE_SHIFT).shl().set(tileY);
  // Clamped tile extent (tw, th in 1..32) and depth-clamped extent (dtw, dth in 0..32)
  c.get(w).get(tileX).sub().tee(tw).i32(TILE_SIZE).gt_s().if_(); c.i32(TILE_SIZE).set(tw); c.end();
  c.get(h).get(tileY).sub().tee(th).i32(TILE_SIZE).gt_s().if_(); c.i32(TILE_SIZE).set(th); c.end();
  c.get(dw).get(tileX).sub().tee(dtw).i32(0).lt_s().if_(); c.i32(0).set(dtw); c.end();
  c.get(dtw).i32(TILE_SIZE).gt_s().if_(); c.i32(TILE_SIZE).set(dtw); c.end();
  c.get(dh).get(tileY).sub().tee(dth).i32(0).lt_s().if_(); c.i32(0).set(dth); c.end();
  c.get(dth).i32(TILE_SIZE).gt_s().if_(); c.i32(TILE_SIZE).set(dth); c.end();

  // Fast shortcut: empty tile with depth/stencil clear ONLY (no color clear, no draws, no gamma)
  // Avoids loading/storing color & building Hi-Z on hundreds of untouched tiles (e.g. stencil clear before UI)!
  c.get(clrFlags).i32(1).and().eqz()
    .get(gammaPtr).eqz().and()
    .i32(0).i32load(PASS.TILE_ACTIVE_PTR * 4).get(tileId).add().i32load8u(0).eqz().and().if_();
    c.get(clrFlags).i32(2).and().i32(0).ne().get(depthPtr).i32(0).ne().and().get(dtw).i32(0).gt_s().and().get(dth).i32(0).gt_s().and().if_();
      c.i32(0).i32load(PASS.CLEAR_Z * 4).set(pix);
      c.i32(0).set(qy);
      const dzLp = c.loop();
      c.get(tileY).get(qy).add().set(py);
      c.get(depthPtr).get(py).get(depthStride).mul().get(tileX).add().i32(2).shl().add().set(pOff);
      c.i32(0).set(qx);
      const dzLx = c.loop();
      c.get(pOff).get(qx).i32(2).shl().add().get(pix).i32store(0);
      c.get(qx).i32(1).add().tee(qx).get(dtw).lt_s().br_if(dzLx);
      c.end();
      c.get(qy).i32(1).add().tee(qy).get(dth).lt_s().br_if(dzLp);
      c.end();
    c.end();
    c.get(clrFlags).i32(4).and().i32(0).ne().get(stencilPtr).i32(0).ne().and().get(dtw).i32(0).gt_s().and().get(dth).i32(0).gt_s().and().if_();
      c.i32(0).i32load(PASS.CLEAR_STENCIL * 4).set(pix);
      c.i32(0).set(qy);
      const dsLp = c.loop();
      c.get(tileY).get(qy).add().set(py);
      c.get(stencilPtr).get(py).get(stencilStride).mul().get(tileX).add().add().get(pix).get(dtw).memfill();
      c.get(qy).i32(1).add().tee(qy).get(dth).lt_s().br_if(dsLp);
      c.end();
    c.end();
    c.br(tileLoop);
  c.end();

  // ================================================================
  // 1. INITIALIZE L1 TILE COLOR BUFFER (256 2x2 quads at tileBuf + TILE_COLOR_OFF)
  // Quad (qx, qy) at index q = qy*16 + qx holds [TL, TR, BL, BR]:
  //   - RGBA8 / R32F: 16 bytes/quad (q * 16)
  //   - RG32F: 32 bytes/quad (q * 32)
  //   - RGBA32F: 64 bytes/quad (q * 64: [R4, G4, B4, A4] in SoA!)
  // ================================================================
  c.get(clrFlags).i32(1).and().if_();
    // Clear color in L1
    c.get(colorFmt).i32(RT_FMT.RGBA8_T4).le_s().if_();
      // RGBA8 (LIN or T4): splat CLEAR_COLOR across 256 quads (4096 bytes)
      c.i32(0).v128load32splat(PASS.CLEAR_COLOR * 4).set(v);
      c.i32(0).set(i);
      const clp = c.loop();
      c.get(tileBuf).get(i).add().get(v).v128store(TILE_COLOR_OFF);
      c.get(tileBuf).get(i).add().get(v).v128store(TILE_COLOR_OFF + 16);
      c.get(tileBuf).get(i).add().get(v).v128store(TILE_COLOR_OFF + 32);
      c.get(tileBuf).get(i).add().get(v).v128store(TILE_COLOR_OFF + 48);
      c.get(i).i32(64).add().tee(i).i32(4096).lt_s().br_if(clp);
      c.end();
    c.else_(); c.get(colorFmt).i32(RT_FMT.R32F_T4).le_s().if_();
      // R32F (LIN or T4): splat CLEAR_R across 256 quads (4096 bytes)
      c.i32(0).v128load32splat(PASS.CLEAR_R * 4).set(v);
      c.i32(0).set(i);
      const clpR = c.loop();
      c.get(tileBuf).get(i).add().get(v).v128store(TILE_COLOR_OFF);
      c.get(tileBuf).get(i).add().get(v).v128store(TILE_COLOR_OFF + 16);
      c.get(i).i32(32).add().tee(i).i32(4096).lt_s().br_if(clpR);
      c.end();
    c.else_(); c.get(colorFmt).i32(RT_FMT.RG32F_T4).eq().if_();
      // RG32F: SoA per quad [R4, G4] = 32 bytes * 256 = 8192 bytes
      c.i32(0).v128load32splat(PASS.CLEAR_R * 4).set(v);
      c.i32(0).v128load32splat(PASS.CLEAR_G * 4).set(v2);
      c.i32(0).set(i);
      const clpRG = c.loop();
      c.get(tileBuf).get(i).add().get(v).v128store(TILE_COLOR_OFF);
      c.get(tileBuf).get(i).add().get(v2).v128store(TILE_COLOR_OFF + 16);
      c.get(i).i32(32).add().tee(i).i32(8192).lt_s().br_if(clpRG);
      c.end();
    c.else_();
      // RGBA32F: SoA per quad [R4, G4, B4, A4] = 64 bytes * 256 = 16384 bytes
      c.i32(0).set(i);
      const clp4 = c.loop();
      c.get(tileBuf).get(i).add().i32(0).v128load32splat(PASS.CLEAR_R * 4).v128store(TILE_COLOR_OFF);
      c.get(tileBuf).get(i).add().i32(0).v128load32splat(PASS.CLEAR_G * 4).v128store(TILE_COLOR_OFF + 16);
      c.get(tileBuf).get(i).add().i32(0).v128load32splat(PASS.CLEAR_B * 4).v128store(TILE_COLOR_OFF + 32);
      c.get(tileBuf).get(i).add().i32(0).v128load32splat(PASS.CLEAR_A * 4).v128store(TILE_COLOR_OFF + 48);
      c.get(i).i32(64).add().tee(i).i32(16384).lt_s().br_if(clp4);
      c.end();
    c.end().end().end();
  c.else_();
    // LOAD existing color from target into L1 quad-interleaved buffer
    c.i32(0).i32load(PASS.LOAD_COLOR * 4).if_();
      c.get(colorFmt).i32(RT_FMT.RGBA8_LIN).eq().get(colorFmt).i32(RT_FMT.R32F_LIN).eq().or().if_();
        c.get(tw).i32(32).eq().get(th).i32(32).eq().and().if_();
          // Full interior 32x32 tile fast path: 128-bit 2-quad SIMD transpose (4x fewer ops, 0 branches!)
          c.get(tileBuf).i32(TILE_COLOR_OFF).add().set(qOff);
          c.get(colorPtr).get(tileY).get(colorStride).mul().add().get(tileX).i32(2).shl().add().set(pOff);
          c.i32(0).set(qy);
          const flly = c.loop();
          for (let rx = 0; rx < 8; rx++) {
            c.get(pOff).v128load(rx * 16).set(v);
            c.get(pOff).get(colorStride).add().v128load(rx * 16).set(v2);
            c.get(qOff).get(v).get(v2).i32x4shuffle(0, 1, 4, 5).v128store(rx * 32);
            c.get(qOff).get(v).get(v2).i32x4shuffle(2, 3, 6, 7).v128store(rx * 32 + 16);
          }
          c.get(qOff).i32(256).add().set(qOff);
          c.get(pOff).get(colorStride).i32(1).shl().add().set(pOff);
          c.get(qy).i32(1).add().tee(qy).i32(16).lt_s().br_if(flly);
          c.end();
        c.else_();
        // Boundary tile: linear 4B/px -> quad-interleaved [TL, TR, BL, BR]
        c.i32(0).set(qy);
        const lly = c.loop();
        c.get(tileY).get(qy).i32(1).shl().add().set(py);
        c.get(py).get(h).lt_s().if_();
        c.i32(0).set(qx);
        const llx = c.loop();
        c.get(tileX).get(qx).i32(1).shl().add().set(px);
        c.get(px).get(w).lt_s().if_();
        c.get(tileBuf).i32(TILE_COLOR_OFF).add().get(qy).i32(4).shl().get(qx).or().i32(4).shl().add().set(qOff);
        c.get(colorPtr).get(py).get(colorStride).mul().add().get(px).i32(2).shl().add().set(pOff);
        c.get(px).i32(1).add().get(w).lt_s().get(py).i32(1).add().get(h).lt_s().and().if_();
          c.get(qOff);
          c.get(pOff).get(colorStride).add();
          c.get(pOff).v128load64zero(0);
          c.v128load64lane(0, 1).v128store(0);
        c.else_();
          c.get(qOff).get(pOff).i32load(0).i32store(0);
          c.get(px).i32(1).add().get(w).lt_s().if_(); c.get(qOff).get(pOff).i32load(4).i32store(4); c.end();
          c.get(py).i32(1).add().get(h).lt_s().if_();
            c.get(qOff).get(pOff).get(colorStride).add().i32load(0).i32store(8);
            c.get(px).i32(1).add().get(w).lt_s().if_(); c.get(qOff).get(pOff).get(colorStride).add().i32load(4).i32store(12); c.end();
          c.end();
        c.end();
        c.end();
        c.get(qx).i32(1).add().tee(qx).i32(16).lt_s().br_if(llx);
        c.end();
        c.end();
        c.get(qy).i32(1).add().tee(qy).i32(16).lt_s().br_if(lly);
        c.end();
        c.end();
      c.else_();
        // T4 tiled target (RGBA8_T4, R32F_T4, RG32F_T4, RGBA32F_T4): each 4x4 block holds 2x2 quads!
        c.i32(0).set(qy);
        const lty = c.loop();
        c.get(tileY).get(qy).i32(1).shl().add().set(py);
        c.get(py).get(h).lt_s().if_();
        c.i32(0).set(qx);
        const ltx = c.loop();
        c.get(tileX).get(qx).i32(1).shl().add().set(px);
        c.get(px).get(w).lt_s().if_();
        // Micro-tile address for TL pixel (px, py) (which is always 2-pixel aligned inside its 4x4 block!)
        // In a 4x4 block: top-left quad has offsets (0,1,4,5), top-right (2,3,6,7), bot-left (8,9,12,13), bot-right (10,11,14,15)
        c.get(py).i32(2).shr_u().get(colorStride).mul().get(px).i32(2).shr_u().add().i32(4).shl()
          .get(py).i32(3).and().i32(2).shl().or().get(px).i32(3).and().or().set(i); // texel index of TL
        c.get(colorFmt).i32(RT_FMT.RGBA8_T4).eq().get(colorFmt).i32(RT_FMT.R32F_T4).eq().or().if_();
          c.get(tileBuf).i32(TILE_COLOR_OFF).add().get(qy).i32(4).shl().get(qx).or().i32(4).shl().add().set(qOff);
          c.get(colorPtr).get(i).i32(2).shl().add().set(pOff);
          // 2x2 quad inside 4x4 block: TL,TR at pOff+0..7; BL,BR at pOff+16..23!
          c.get(qOff).get(pOff).i32(16).add().get(pOff).v128load64zero(0).v128load64lane(0, 1).v128store(0);
        c.else_(); c.get(colorFmt).i32(RT_FMT.RG32F_T4).eq().if_();
          c.get(tileBuf).i32(TILE_COLOR_OFF).add().get(qy).i32(4).shl().get(qx).or().i32(5).shl().add().set(qOff);
          c.get(colorPtr).get(i).i32(3).shl().add().set(pOff);
          // De-interleave 4 RG pairs into SoA [R4, G4]
          c.get(pOff).v128load(0).set(v);     // [R0, G0, R1, G1]
          c.get(pOff).v128load(32).set(v2);   // [R2, G2, R3, G3]
          c.get(qOff).get(v).get(v2).i32x4shuffle(0, 2, 4, 6).v128store(0);
          c.get(qOff).get(v).get(v2).i32x4shuffle(1, 3, 5, 7).v128store(16);
        c.else_();
          // RGBA32F_T4: 4 pixels x 16B -> transpose to SoA [R4, G4, B4, A4]
          c.get(tileBuf).i32(TILE_COLOR_OFF).add().get(qy).i32(4).shl().get(qx).or().i32(6).shl().add().set(qOff);
          c.get(colorPtr).get(i).i32(4).shl().add().set(pOff);
          for (let ch = 0; ch < 4; ch++) {
            c.get(qOff).get(pOff).f32load(ch * 4).f32store(ch * 16);
            c.get(qOff).get(pOff).f32load(16 + ch * 4).f32store(ch * 16 + 4);
            c.get(qOff).get(pOff).f32load(64 + ch * 4).f32store(ch * 16 + 8);
            c.get(qOff).get(pOff).f32load(80 + ch * 4).f32store(ch * 16 + 12);
          }
        c.end().end();
        c.end();
        c.get(qx).i32(1).add().tee(qx).i32(16).lt_s().br_if(ltx);
        c.end();
        c.end();
        c.get(qy).i32(1).add().tee(qy).i32(16).lt_s().br_if(lty);
        c.end();
      c.end();
    c.end();
  c.end();

  // ================================================================
  // 2. INITIALIZE L1 DEPTH BUFFER & 8x8 HI-Z PYRAMID
  // ================================================================
  c.get(depthPtr).if_();
    c.get(clrFlags).i32(2).and().if_();
      // Fast SIMD clear of depth (4096 bytes) + Hi-Z max/min (256B each) + tileMaxZ/tileMinZ
      c.i32(0).v128load32splat(PASS.CLEAR_Z * 4).set(v);
      c.i32(0).set(i);
      const zclp = c.loop();
      c.get(tileBuf).get(i).add().get(v).v128store(TILE_DEPTH_OFF);
      c.get(tileBuf).get(i).add().get(v).v128store(TILE_DEPTH_OFF + 16);
      c.get(tileBuf).get(i).add().get(v).v128store(TILE_DEPTH_OFF + 32);
      c.get(tileBuf).get(i).add().get(v).v128store(TILE_DEPTH_OFF + 48);
      c.get(i).i32(64).add().tee(i).i32(4096).lt_s().br_if(zclp);
      c.end();
      c.i32(0).set(i);
      const hclp = c.loop();
      c.get(tileBuf).get(i).add().get(v).v128store(TILE_HIZ_MAX_OFF);
      c.get(tileBuf).get(i).add().get(v).v128store(TILE_HIZ_MIN_OFF);
      c.get(i).i32(16).add().tee(i).i32(256).lt_s().br_if(hclp);
      c.end();
      c.get(tileBuf).i32(0).f32load(PASS.CLEAR_Z * 4).f32store(TILE_ZMINMAX_OFF);
      c.get(tileBuf).i32(0).f32load(PASS.CLEAR_Z * 4).f32store(TILE_ZMINMAX_OFF + 4);
    c.else_();
      c.i32(0).i32load(PASS.LOAD_DEPTH * 4).if_();
        // Load linear f32 depth into L1 quad buffer AND build 8x8 Hi-Z max/min simultaneously!
        c.f32c(0.0).set(tMax); c.f32c(1.0).set(tMin);
        c.i32(0).set(by);
        const hby = c.loop();
        c.i32(0).set(bx);
        const hbx = c.loop();
        c.f32x4const(0.0).set(vMax); c.f32x4const(1.0).set(vMin);
        // 4 quads per 4x4 block: (bx*2 + 0..1, by*2 + 0..1)
        for (let dy = 0; dy < 2; dy++) for (let dx = 0; dx < 2; dx++) {
          c.get(bx).i32(1).shl().i32(dx).add().set(qx);
          c.get(by).i32(1).shl().i32(dy).add().set(qy);
          c.get(tileX).get(qx).i32(1).shl().add().set(px);
          c.get(tileY).get(qy).i32(1).shl().add().set(py);
          c.get(tileBuf).i32(TILE_DEPTH_OFF).add().get(qy).i32(4).shl().get(qx).or().i32(4).shl().add().set(qOff);
          c.get(px).get(dw).lt_s().get(py).get(dh).lt_s().and().if_();
            c.get(depthPtr).get(py).get(depthStride).mul().get(px).add().i32(2).shl().add().set(pOff);
            c.get(px).i32(1).add().get(dw).lt_s().get(py).i32(1).add().get(dh).lt_s().and().if_();
              c.get(pOff).get(depthStride).i32(2).shl().add().get(pOff).v128load64zero(0).v128load64lane(0, 1).set(v);
            c.else_();
              c.f32x4const(1.0).set(v);
              c.get(pOff).get(v).v128load32lane(0, 0).set(v);
              c.get(px).i32(1).add().get(dw).lt_s().if_(); c.get(pOff).get(v).v128load32lane(4, 1).set(v); c.end();
              c.get(py).i32(1).add().get(dh).lt_s().if_();
                c.get(pOff).get(depthStride).i32(2).shl().add().get(v).v128load32lane(0, 2).set(v);
                c.get(px).i32(1).add().get(dw).lt_s().if_(); c.get(pOff).get(depthStride).i32(2).shl().add().get(v).v128load32lane(4, 3).set(v); c.end();
              c.end();
            c.end();
            c.get(qOff).get(v).v128store(0);
            c.get(vMax).get(v).f32x4fmax().set(vMax);
            c.get(vMin).get(v).f32x4fmin().set(vMin);
          c.else_();
            c.get(qOff).f32x4const(1.0).v128store(0);
            c.f32x4const(1.0).set(vMax);
          c.end();
        }
        // Horizontal reduce vMax / vMin (4 lanes -> 1 scalar)
        c.get(vMax).get(vMax).get(vMax).i32x4shuffle(2, 3, 0, 1).f32x4fmax().set(v);
        c.get(v).get(v).get(v).i32x4shuffle(1, 0, 3, 2).f32x4fmax().f32x4extractlane(0).set(fTmp);
        c.get(by).i32(3).shl().get(bx).or().i32(2).shl().set(bIdx);
        c.get(tileBuf).get(bIdx).add().get(fTmp).f32store(TILE_HIZ_MAX_OFF);
        c.get(tMax).get(fTmp).f32max().set(tMax);

        c.get(vMin).get(vMin).get(vMin).i32x4shuffle(2, 3, 0, 1).f32x4fmin().set(v);
        c.get(v).get(v).get(v).i32x4shuffle(1, 0, 3, 2).f32x4fmin().f32x4extractlane(0).set(fTmp);
        c.get(tileBuf).get(bIdx).add().get(fTmp).f32store(TILE_HIZ_MIN_OFF);
        c.get(tMin).get(fTmp).f32min().set(tMin);

        c.get(bx).i32(1).add().tee(bx).i32(8).lt_s().br_if(hbx);
        c.end();
        c.get(by).i32(1).add().tee(by).i32(8).lt_s().br_if(hby);
        c.end();
        c.get(tileBuf).get(tMax).f32store(TILE_ZMINMAX_OFF);
        c.get(tileBuf).get(tMin).f32store(TILE_ZMINMAX_OFF + 4);
      c.end();
    c.end();
  c.end();

  // ================================================================
  // 3. INITIALIZE L1 STENCIL BUFFER (1024 bytes)
  // ================================================================
  c.get(stencilPtr).if_();
    c.get(clrFlags).i32(4).and().if_();
      c.i32(0).i32load(PASS.CLEAR_STENCIL * 4).i8x16splat().set(v);
      c.i32(0).set(i);
      const sclp = c.loop();
      c.get(tileBuf).get(i).add().get(v).v128store(TILE_STENCIL_OFF);
      c.get(i).i32(16).add().tee(i).i32(1024).lt_s().br_if(sclp);
      c.end();
    c.else_();
      c.i32(0).i32load(PASS.LOAD_STENCIL * 4).if_();
        c.get(dtw).i32(32).eq().get(dth).i32(32).eq().and().if_();
          // Full 32x32 stencil load: 16 rows x 2 halves of 16 bytes -> 2 v128 shuffles (64x fewer ops!)
          const ST_LO = [0, 1, 16, 17, 2, 3, 18, 19, 4, 5, 20, 21, 6, 7, 22, 23];
          const ST_HI = [8, 9, 24, 25, 10, 11, 26, 27, 12, 13, 28, 29, 14, 15, 30, 31];
          c.get(tileBuf).i32(TILE_STENCIL_OFF).add().set(qOff);
          c.get(stencilPtr).get(tileY).get(stencilStride).mul().get(tileX).add().add().set(pOff);
          c.i32(0).set(qy);
          const fsly = c.loop();
          for (let half = 0; half < 2; half++) {
            c.get(pOff).v128load(half * 16).set(v);
            c.get(pOff).get(stencilStride).add().v128load(half * 16).set(v2);
            c.get(qOff).get(v).get(v2).i8x16shuffle(ST_LO).v128store(half * 32);
            c.get(qOff).get(v).get(v2).i8x16shuffle(ST_HI).v128store(half * 32 + 16);
          }
          c.get(qOff).i32(64).add().set(qOff);
          c.get(pOff).get(stencilStride).i32(1).shl().add().set(pOff);
          c.get(qy).i32(1).add().tee(qy).i32(16).lt_s().br_if(fsly);
          c.end();
        c.else_();
        c.get(tileBuf).i32(TILE_STENCIL_OFF).add().i32(0).i32(1024).memfill();
        c.i32(0).set(qy);
        const sly = c.loop();
        c.get(tileY).get(qy).i32(1).shl().add().set(py);
        c.get(py).get(dh).lt_s().if_();
        c.i32(0).set(qx);
        const slx = c.loop();
        c.get(tileX).get(qx).i32(1).shl().add().set(px);
        c.get(px).get(dw).lt_s().if_();
        c.get(tileBuf).i32(TILE_STENCIL_OFF).add().get(qy).i32(4).shl().get(qx).or().i32(2).shl().add().set(qOff);
        c.get(stencilPtr).get(py).get(stencilStride).mul().get(px).add().add().set(pOff);
        c.get(qOff).get(pOff).i32load8u(0).i32store8(0);
        c.get(px).i32(1).add().get(dw).lt_s().if_(); c.get(qOff).get(pOff).i32load8u(1).i32store8(1); c.end();
        c.get(py).i32(1).add().get(dh).lt_s().if_();
          c.get(qOff).get(pOff).get(stencilStride).add().i32load8u(0).i32store8(2);
          c.get(px).i32(1).add().get(dw).lt_s().if_(); c.get(qOff).get(pOff).get(stencilStride).add().i32load8u(1).i32store8(3); c.end();
        c.end();
        c.end();
        c.get(qx).i32(1).add().tee(qx).i32(16).lt_s().br_if(slx);
        c.end();
        c.end();
        c.get(qy).i32(1).add().tee(qy).i32(16).lt_s().br_if(sly);
        c.end();
        c.end();
      c.end();
    c.end();
  c.end();

  // ================================================================
  // 4. RASTERIZE ALL TRIANGLES BINNED TO THIS TILE IN EXACT ORDER
  // ================================================================
  c.i32(0).i32load(PASS.BIN_HEADS_PTR * 4).get(tileId).i32(2).shl().add().i32load(0).set(chunk);
  const doneChunks = c.block();
  const chunkLoop = c.loop();
  c.get(chunk).eqz().br_if(doneChunks);
  c.get(chunk).i32load(4).set(cnt);
  c.i32(0).set(i);
  c.get(cnt).i32(0).gt_s().if_();
  const triLoop = c.loop();
  c.get(chunk).i32(8).add().get(i).i32(2).shl().add().i32load(0).set(entry);
  c.get(entry).i32(-2).and().set(triPtr);
  // call_indirect(triPtr, tileBuf, tileX, tileY, fullCover, pipeIdx)
  c.get(triPtr).get(tileBuf).get(tileX).get(tileY).get(entry).i32(1).and()
    .get(triPtr).i32load(TRI.PIPE_IDX).call_indirect(rastType, 0);
  c.get(i).i32(1).add().tee(i).get(cnt).lt_s().br_if(triLoop);
  c.end();
  c.end();
  c.get(chunk).i32load(0).set(chunk);
  c.br(chunkLoop);
  c.end();
  c.end(); // doneChunks

  // ================================================================
  // 5. FLUSH L1 TILE COLOR, DEPTH, AND STENCIL BACK TO TARGET MEMORY
  // ================================================================
  c.get(colorFmt).i32(RT_FMT.RGBA8_LIN).eq().get(colorFmt).i32(RT_FMT.R32F_LIN).eq().or().if_();
    c.get(tw).i32(32).eq().get(th).i32(32).eq().and()
      .get(gammaPtr).eqz().get(colorFmt).i32(RT_FMT.R32F_LIN).eq().or().and().if_();
      // Full interior 32x32 flush (no gamma): 128-bit contiguous row stores (4x fewer ops, write-combined!)
      c.get(tileBuf).i32(TILE_COLOR_OFF).add().set(qOff);
      c.get(colorPtr).get(tileY).get(colorStride).mul().add().get(tileX).i32(2).shl().add().set(pOff);
      c.i32(0).set(qy);
      const ffly = c.loop();
      for (let rx = 0; rx < 8; rx++) {
        c.get(qOff).v128load(rx * 32).set(v);
        c.get(qOff).v128load(rx * 32 + 16).set(v2);
        c.get(pOff).get(v).get(v2).i32x4shuffle(0, 1, 4, 5).v128store(rx * 16);
        c.get(pOff).get(colorStride).add().get(v).get(v2).i32x4shuffle(2, 3, 6, 7).v128store(rx * 16);
      }
      c.get(qOff).i32(256).add().set(qOff);
      c.get(pOff).get(colorStride).i32(1).shl().add().set(pOff);
      c.get(qy).i32(1).add().tee(qy).i32(16).lt_s().br_if(ffly);
      c.end();
    c.else_();
    // Flush to linear 4B/px target (applying optional gamma LUT when RGBA8_LIN & gammaPtr != 0)
    c.i32(0).set(qy);
    const fly = c.loop();
    c.get(tileY).get(qy).i32(1).shl().add().set(py);
    c.get(py).get(h).lt_s().if_();
    c.i32(0).set(qx);
    const flx = c.loop();
    c.get(tileX).get(qx).i32(1).shl().add().set(px);
    c.get(px).get(w).lt_s().if_();
    c.get(tileBuf).i32(TILE_COLOR_OFF).add().get(qy).i32(4).shl().get(qx).or().i32(4).shl().add().set(qOff);
    c.get(colorPtr).get(py).get(colorStride).mul().add().get(px).i32(2).shl().add().set(pOff);
    c.get(gammaPtr).eqz().get(colorFmt).i32(RT_FMT.R32F_LIN).eq().or().if_();
      // Fast path: no gamma -> 2 x 64-bit stores for interior quads!
      c.get(px).i32(1).add().get(w).lt_s().get(py).i32(1).add().get(h).lt_s().and().if_();
        c.get(qOff).v128load(0).set(v);
        c.get(pOff).get(v).v128store64lane(0, 0);
        c.get(pOff).get(colorStride).add().get(v).v128store64lane(0, 1);
      c.else_();
        c.get(pOff).get(qOff).i32load(0).i32store(0);
        c.get(px).i32(1).add().get(w).lt_s().if_(); c.get(pOff).get(qOff).i32load(4).i32store(4); c.end();
        c.get(py).i32(1).add().get(h).lt_s().if_();
          c.get(pOff).get(colorStride).add().get(qOff).i32load(8).i32store(0);
          c.get(px).i32(1).add().get(w).lt_s().if_(); c.get(pOff).get(colorStride).add().get(qOff).i32load(12).i32store(4); c.end();
        c.end();
      c.end();
    c.else_();
      // Gamma LUT pass inline during back-buffer flush (zero extra memory pass!)
      const storeGammaPix = (srcOff, dstEmit) => {
        c.get(qOff).i32load(srcOff).set(pix);
        dstEmit();
        c.get(gammaPtr).get(pix).i32(0xff).and().i32(2).shl().add().i32load8u(0)
          .get(gammaPtr).get(pix).i32(8).shr_u().i32(0xff).and().i32(2).shl().add().i32load8u(1).i32(8).shl().or()
          .get(gammaPtr).get(pix).i32(16).shr_u().i32(0xff).and().i32(2).shl().add().i32load8u(2).i32(16).shl().or()
          .get(pix).i32(0xff000000).and().or()
          .i32store(0);
      };
      storeGammaPix(0, () => c.get(pOff));
      c.get(px).i32(1).add().get(w).lt_s().if_(); storeGammaPix(4, () => c.get(pOff).i32(4).add()); c.end();
      c.get(py).i32(1).add().get(h).lt_s().if_();
        storeGammaPix(8, () => c.get(pOff).get(colorStride).add());
        c.get(px).i32(1).add().get(w).lt_s().if_(); storeGammaPix(12, () => c.get(pOff).get(colorStride).add().i32(4).add()); c.end();
      c.end();
    c.end();
    c.end();
    c.get(qx).i32(1).add().tee(qx).i32(16).lt_s().br_if(flx);
    c.end();
    c.end();
    c.get(qy).i32(1).add().tee(qy).i32(16).lt_s().br_if(fly);
    c.end();
    c.end();
  c.else_();
    // Flush to 4x4 micro-tiled render-target texture (ZERO copy needed before sampling!)
    c.i32(0).set(qy);
    const fty = c.loop();
    c.get(tileY).get(qy).i32(1).shl().add().set(py);
    c.get(py).get(h).lt_s().if_();
    c.i32(0).set(qx);
    const ftx = c.loop();
    c.get(tileX).get(qx).i32(1).shl().add().set(px);
    c.get(px).get(w).lt_s().if_();
    c.get(py).i32(2).shr_u().get(colorStride).mul().get(px).i32(2).shr_u().add().i32(4).shl()
      .get(py).i32(3).and().i32(2).shl().or().get(px).i32(3).and().or().set(i);
    c.get(colorFmt).i32(RT_FMT.RGBA8_T4).eq().get(colorFmt).i32(RT_FMT.R32F_T4).eq().or().if_();
      c.get(tileBuf).i32(TILE_COLOR_OFF).add().get(qy).i32(4).shl().get(qx).or().i32(4).shl().add().set(qOff);
      c.get(colorPtr).get(i).i32(2).shl().add().set(pOff);
      c.get(qOff).v128load(0).set(v);
      c.get(pOff).get(v).v128store64lane(0, 0);
      c.get(pOff).i32(16).add().get(v).v128store64lane(0, 1);
    c.else_(); c.get(colorFmt).i32(RT_FMT.RG32F_T4).eq().if_();
      c.get(tileBuf).i32(TILE_COLOR_OFF).add().get(qy).i32(4).shl().get(qx).or().i32(5).shl().add().set(qOff);
      c.get(colorPtr).get(i).i32(3).shl().add().set(pOff);
      c.get(qOff).v128load(0).set(v);    // R4
      c.get(qOff).v128load(16).set(v2);  // G4
      c.get(pOff).get(v).get(v2).i32x4shuffle(0, 4, 1, 5).v128store(0);
      c.get(pOff).get(v).get(v2).i32x4shuffle(2, 6, 3, 7).v128store(32);
    c.else_();
      // RGBA32F_T4: transpose SoA [R4, G4, B4, A4] -> 4 AoS vec4s in 4x4 micro-tile
      c.get(tileBuf).i32(TILE_COLOR_OFF).add().get(qy).i32(4).shl().get(qx).or().i32(6).shl().add().set(qOff);
      c.get(colorPtr).get(i).i32(4).shl().add().set(pOff);
      for (let ch = 0; ch < 4; ch++) {
        c.get(pOff).get(qOff).f32load(ch * 16).f32store(ch * 4);
        c.get(pOff).get(qOff).f32load(ch * 16 + 4).f32store(16 + ch * 4);
        c.get(pOff).get(qOff).f32load(ch * 16 + 8).f32store(64 + ch * 4);
        c.get(pOff).get(qOff).f32load(ch * 16 + 12).f32store(80 + ch * 4);
      }
    c.end().end();
    c.end();
    c.get(qx).i32(1).add().tee(qx).i32(16).lt_s().br_if(ftx);
    c.end();
    c.end();
    c.get(qy).i32(1).add().tee(qy).i32(16).lt_s().br_if(fty);
    c.end();
  c.end();

  // Flush Depth back if STORE_DEPTH (strictly clamped to [0..dw) x [0..dh)!)
  c.get(depthPtr).i32(0).ne().i32(0).i32load(PASS.STORE_DEPTH * 4).and()
    .get(dtw).i32(0).gt_s().and().get(dth).i32(0).gt_s().and().if_();
    c.get(dtw).i32(32).eq().get(dth).i32(32).eq().and().if_();
      c.get(tileBuf).i32(TILE_DEPTH_OFF).add().set(qOff);
      c.get(depthPtr).get(tileY).get(depthStride).mul().get(tileX).add().i32(2).shl().add().set(pOff);
      c.i32(0).set(qy);
      const ffzy = c.loop();
      for (let rx = 0; rx < 8; rx++) {
        c.get(qOff).v128load(rx * 32).set(v);
        c.get(qOff).v128load(rx * 32 + 16).set(v2);
        c.get(pOff).get(v).get(v2).i32x4shuffle(0, 1, 4, 5).v128store(rx * 16);
        c.get(pOff).get(depthStride).i32(2).shl().add().get(v).get(v2).i32x4shuffle(2, 3, 6, 7).v128store(rx * 16);
      }
      c.get(qOff).i32(256).add().set(qOff);
      c.get(pOff).get(depthStride).i32(3).shl().add().set(pOff);
      c.get(qy).i32(1).add().tee(qy).i32(16).lt_s().br_if(ffzy);
      c.end();
    c.else_();
    c.i32(0).set(qy);
    const fzy = c.loop();
    c.get(tileY).get(qy).i32(1).shl().add().set(py);
    c.get(py).get(dh).lt_s().if_();
    c.i32(0).set(qx);
    const fzx = c.loop();
    c.get(tileX).get(qx).i32(1).shl().add().set(px);
    c.get(px).get(dw).lt_s().if_();
    c.get(tileBuf).i32(TILE_DEPTH_OFF).add().get(qy).i32(4).shl().get(qx).or().i32(4).shl().add().set(qOff);
    c.get(depthPtr).get(py).get(depthStride).mul().get(px).add().i32(2).shl().add().set(pOff);
    c.get(px).i32(1).add().get(dw).lt_s().get(py).i32(1).add().get(dh).lt_s().and().if_();
      c.get(qOff).v128load(0).set(v);
      c.get(pOff).get(v).v128store64lane(0, 0);
      c.get(pOff).get(depthStride).i32(2).shl().add().get(v).v128store64lane(0, 1);
    c.else_();
      c.get(pOff).get(qOff).i32load(0).i32store(0);
      c.get(px).i32(1).add().get(dw).lt_s().if_(); c.get(pOff).get(qOff).i32load(4).i32store(4); c.end();
      c.get(py).i32(1).add().get(dh).lt_s().if_();
        c.get(pOff).get(depthStride).i32(2).shl().add().get(qOff).i32load(8).i32store(0);
        c.get(px).i32(1).add().get(dw).lt_s().if_(); c.get(pOff).get(depthStride).i32(2).shl().add().get(qOff).i32load(12).i32store(4); c.end();
      c.end();
    c.end();
    c.end();
    c.get(qx).i32(1).add().tee(qx).i32(16).lt_s().br_if(fzx);
    c.end();
    c.end();
    c.get(qy).i32(1).add().tee(qy).i32(16).lt_s().br_if(fzy);
    c.end();
    c.end();
  c.end();

  // Flush Stencil back if STORE_STENCIL (strictly clamped to [0..dw) x [0..dh)!)
  c.get(stencilPtr).i32(0).ne().i32(0).i32load(PASS.STORE_STENCIL * 4).and()
    .get(dtw).i32(0).gt_s().and().get(dth).i32(0).gt_s().and().if_();
    c.get(dtw).i32(32).eq().get(dth).i32(32).eq().and().if_();
      const ST_R0 = [0, 1, 4, 5, 8, 9, 12, 13, 16, 17, 20, 21, 24, 25, 28, 29];
      const ST_R1 = [2, 3, 6, 7, 10, 11, 14, 15, 18, 19, 22, 23, 26, 27, 30, 31];
      c.get(tileBuf).i32(TILE_STENCIL_OFF).add().set(qOff);
      c.get(stencilPtr).get(tileY).get(stencilStride).mul().get(tileX).add().add().set(pOff);
      c.i32(0).set(qy);
      const ffsy = c.loop();
      for (let half = 0; half < 2; half++) {
        c.get(qOff).v128load(half * 32).set(v);
        c.get(qOff).v128load(half * 32 + 16).set(v2);
        c.get(pOff).get(v).get(v2).i8x16shuffle(ST_R0).v128store(half * 16);
        c.get(pOff).get(stencilStride).add().get(v).get(v2).i8x16shuffle(ST_R1).v128store(half * 16);
      }
      c.get(qOff).i32(64).add().set(qOff);
      c.get(pOff).get(stencilStride).i32(1).shl().add().set(pOff);
      c.get(qy).i32(1).add().tee(qy).i32(16).lt_s().br_if(ffsy);
      c.end();
    c.else_();
    c.i32(0).set(qy);
    const fsy = c.loop();
    c.get(tileY).get(qy).i32(1).shl().add().set(py);
    c.get(py).get(dh).lt_s().if_();
    c.i32(0).set(qx);
    const fsx = c.loop();
    c.get(tileX).get(qx).i32(1).shl().add().set(px);
    c.get(px).get(dw).lt_s().if_();
    c.get(tileBuf).i32(TILE_STENCIL_OFF).add().get(qy).i32(4).shl().get(qx).or().i32(2).shl().add().set(qOff);
    c.get(stencilPtr).get(py).get(stencilStride).mul().get(px).add().add().set(pOff);
    c.get(pOff).get(qOff).i32load8u(0).i32store8(0);
    c.get(px).i32(1).add().get(dw).lt_s().if_(); c.get(pOff).get(qOff).i32load8u(1).i32store8(1); c.end();
    c.get(py).i32(1).add().get(dh).lt_s().if_();
      c.get(pOff).get(stencilStride).add().get(qOff).i32load8u(2).i32store8(0);
      c.get(px).i32(1).add().get(dw).lt_s().if_(); c.get(pOff).get(stencilStride).add().get(qOff).i32load8u(3).i32store8(1); c.end();
    c.end();
    c.end();
    c.get(qx).i32(1).add().tee(qx).i32(16).lt_s().br_if(fsx);
    c.end();
    c.end();
    c.get(qy).i32(1).add().tee(qy).i32(16).lt_s().br_if(fsy);
    c.end();
    c.end();
  c.end();

  c.br(tileLoop);
  c.end(); // tileLoop
  c.end(); // doneAll

  const fnRun = mod.func([T.i32], [], L.types, c, 'run_tiles');
  mod.exportFunc('run_tiles', fnRun);
  return mod.build();
}
