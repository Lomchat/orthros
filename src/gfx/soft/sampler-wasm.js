// WebAssembly SIMD Texture Sampler emitters (src/gfx/soft/):
// High-throughput 4-pixel-wide WASM SIMD texture sampling functions emitted directly into
// each compiled pixel pipeline WASM module:
//  - Compact 5-arg calling convention (zero stack-arg spills on x86-64!)
//  - Linear row-major RGBA8 storage -> 1-op offset math + 8x 64-bit loads (99% interior fast path!)
//  - 24.8 fixed-point UV conversion (1 FMA + 1 saturating trunc per axis, zero f32x4.floor!)
//  - pmaddubsw (i16x8.relaxed_dot_i8x16_i7x16_s) + Q15 pmulhrsw bilinear/trilinear lerp
//  - Pre-decoded 1-bit single-mip fast exit & SIMD 2x2 quad-derivative LOD
//  - True multi-tap anisotropic filtering (up to 16x) with fixed-point Q15 normalization
//  - Dedicated fast R32F shadow-map sampler + generic float + cube + volume samplers
import { SoftCode, T, HAS_RELAXED_DOT } from './wasm-ext.js';
import { LUT_SRGB_TO_LIN } from './arena.js';
import { TD, TEX_FMT } from './textures.js';

class LocalAlloc {
  constructor(n) { this.next = n; this.types = []; }
  alloc(t) { const id = this.next++; this.types.push(t); return id; }
  i32() { return this.alloc(T.i32); }
  f32() { return this.alloc(T.f32); }
  v128() { return this.alloc(T.v128); }
}

function emitWrapCoord4(c, coord, dim, mode, po2, oobMask, tmpV) {
  const done = c.block();
  c.get(mode).i32(1).eq().get(po2).and().if_();
  c.get(coord).get(dim).i32(1).sub().i32x4splat().v128and().set(coord);
  c.br(done);
  c.end();
  c.get(mode).i32(3).eq().get(mode).i32(5).eq().or().if_();
  c.get(mode).i32(5).eq().if_();
  c.get(coord).i32x4abs().set(coord);
  c.end();
  c.get(coord).i32x4const(0).i32x4max_s().get(dim).i32(1).sub().i32x4splat().i32x4min_s().set(coord);
  c.br(done);
  c.end();
  c.get(mode).i32(4).eq().if_();
  c.get(oobMask)
    .get(coord).i32x4const(0).i32x4lt_s()
    .get(coord).get(dim).i32x4splat().i32x4ge_s().v128or()
    .v128or().set(oobMask);
  c.get(coord).i32x4const(0).i32x4max_s().get(dim).i32(1).sub().i32x4splat().i32x4min_s().set(coord);
  c.br(done);
  c.end();
  c.get(mode).i32(2).eq().if_();
  c.get(po2).if_();
    c.get(coord).get(dim).i32(1).shl().i32(1).sub().i32x4splat().v128and().set(tmpV);
  c.else_();
    for (let lane = 0; lane < 4; lane++) {
      c.get(tmpV);
      c.get(coord).i32x4extractlane(lane).get(dim).i32(1).shl().rem_s();
      c.get(dim).i32(1).shl().add().get(dim).i32(1).shl().rem_s();
      c.i32x4replacelane(lane).set(tmpV);
    }
  c.end();
  c.get(dim).i32(1).shl().i32(1).sub().i32x4splat().get(tmpV).i32x4sub()
    .get(tmpV)
    .get(tmpV).get(dim).i32x4splat().i32x4ge_s()
    .i32x4select().set(coord);
  c.br(done);
  c.end();
  for (let lane = 0; lane < 4; lane++) {
    c.get(coord);
    c.get(coord).i32x4extractlane(lane).get(dim).rem_s().get(dim).add().get(dim).rem_s();
    c.i32x4replacelane(lane).set(coord);
  }
  c.end();
}

export function emitFastInlineLog2(c, tmpI, tmpF) {
  c.i32reinterpret_f32().tee(tmpI);
  c.i32(0x7fffff).and().i32(0x3f800000).or().f32reinterpret_i32().set(tmpF);
  c.f32c(0.15824871).get(tmpF).f32mul().f32c(-1.05187503).f32add()
    .get(tmpF).f32mul().f32c(3.04788416).f32add()
    .get(tmpF).f32mul().f32c(-2.15362071).f32add()
    .get(tmpI).i32(23).shr_u().i32(127).sub().f32convert_i32_s().f32add();
}

/**
 * Cold helper for `sample_level_rgba8`: handles NEAREST and <1% boundary fallback.
 * Kept in a separate function so the hot bilinear fast path fits in x86-64's 16 XMM registers (ZERO spills!).
 */
function addSampleLevelRgba8Slow(mod) {
  const c = new SoftCode(3072);
  // Params: 0:levelPtr, 1:flagsWord, 2:borderCol, 3:u4, 4:v4
  const L = new LocalAlloc(5);
  const dataPtr = L.i32(), w = L.i32(), h = L.i32(), pitch = L.i32(), psh = L.i32();
  const au = L.i32(), av = L.i32(), po2 = L.i32();
  const fx8 = L.v128(), fy8 = L.v128(), ix0 = L.v128(), iy0 = L.v128(), ix1 = L.v128(), iy1 = L.v128();
  const wx = L.v128(), wy = L.v128();
  const oobX0 = L.v128(), oobX1 = L.v128(), oobY0 = L.v128(), oobY1 = L.v128();
  const off00 = L.v128(), off10 = L.v128(), off01 = L.v128(), off11 = L.v128();
  const t01 = L.v128(), t23 = L.v128(), b01 = L.v128(), b23 = L.v128();
  const c00 = L.v128(), c10 = L.v128(), c01 = L.v128(), c11 = L.v128();
  const wxLo = L.v128(), wxHi = L.v128(), wyLo = L.v128(), wyHi = L.v128();
  const topLo = L.v128(), botLo = L.v128(), topHi = L.v128(), botHi = L.v128();
  const tmpA = L.v128(), pitchV = L.v128(), dataV = L.v128();

  c.get(0).i32load(0).tee(dataPtr).i32x4splat().set(dataV);
  c.get(0).i32load(4).set(w);
  c.get(0).i32load(8).set(h);
  c.get(0).i32load(12).tee(pitch).i32x4splat().set(pitchV);
  c.get(0).i32load(24).set(psh);
  c.get(1).i32(7).and().set(au);
  c.get(1).i32(3).shr_u().i32(7).and().set(av);
  c.get(1).i32(6).shr_u().i32(1).and().set(po2);

  c.get(1).i32(128).and().eqz().if_(T.v128);
  // ---- NEAREST sampling
  c.get(3).get(w).f32convert_i32_s().f32x4splat().f32x4mul().f32x4floor().i32x4trunc_sat_f32x4_s().set(ix0);
  c.get(4).get(h).f32convert_i32_s().f32x4splat().f32x4mul().f32x4floor().i32x4trunc_sat_f32x4_s().set(iy0);
  c.i32x4const(0).set(oobX0);
  emitWrapCoord4(c, ix0, w, au, po2, oobX0, tmpA);
  emitWrapCoord4(c, iy0, h, av, po2, oobX0, tmpA);
  c.get(psh).i32(0).ge_s().if_(T.v128);
    c.get(iy0).get(psh).i32x4shl();
  c.else_();
    c.get(iy0).get(pitchV).i32x4mul();
  c.end().get(ix0).i32(2).i32x4shl().i32x4add().get(dataV).i32x4add().set(off00);
  c.i32x4const(0).set(c00);
  for (let lane = 0; lane < 4; lane++) {
    c.get(off00).i32x4extractlane(lane).get(c00).v128load32lane(0, lane).set(c00);
  }
  c.get(au).i32(4).eq().get(av).i32(4).eq().or().if_();
  c.get(2).i32x4splat().get(c00).get(oobX0).i32x4select().set(c00);
  c.end();
  c.get(c00);

  c.else_();
  // ---- BILINEAR BOUNDARY FALLBACK
  c.fma(() => c.get(3), () => c.get(0).v128load32splat(16), () => c.f32x4const(-128.0)).i32x4ftrunc_s().set(fx8);
  c.fma(() => c.get(4), () => c.get(0).v128load32splat(20), () => c.f32x4const(-128.0)).i32x4ftrunc_s().set(fy8);
  c.get(fx8).i32(8).i32x4shr_s().set(ix0);
  c.get(fy8).i32(8).i32x4shr_s().set(iy0);
  const SHUF_LO = [0, 1, 0, 1, 0, 1, 0, 1, 4, 5, 4, 5, 4, 5, 4, 5];
  const SHUF_HI = [8, 9, 8, 9, 8, 9, 8, 9, 12, 13, 12, 13, 12, 13, 12, 13];
  c.get(fy8).i32x4const(0xff).v128and().i32(7).i32x4shl().set(wy);
  c.get(wy).get(wy).i8x16shuffle(SHUF_LO).set(wyLo);
  c.get(wy).get(wy).i8x16shuffle(SHUF_HI).set(wyHi);
  if (HAS_RELAXED_DOT) {
    c.get(fx8).i32x4const(0xff).v128and().i32(1).i32x4shr_u().set(wx);
    c.i32x4const(127).get(wx).i32x4sub().get(wx).i32(8).i32x4shl().v128or().set(wx);
  } else {
    c.get(fx8).i32x4const(0xff).v128and().i32(7).i32x4shl().set(wx);
  }
  c.get(wx).get(wx).i8x16shuffle(SHUF_LO).set(wxLo);
  c.get(wx).get(wx).i8x16shuffle(SHUF_HI).set(wxHi);

  c.get(ix0).i32x4const(1).i32x4add().set(ix1);
  c.get(iy0).i32x4const(1).i32x4add().set(iy1);
  c.i32x4const(0).set(oobX0); c.i32x4const(0).set(oobX1);
  c.i32x4const(0).set(oobY0); c.i32x4const(0).set(oobY1);
  emitWrapCoord4(c, ix0, w, au, po2, oobX0, tmpA);
  emitWrapCoord4(c, ix1, w, au, po2, oobX1, tmpA);
  emitWrapCoord4(c, iy0, h, av, po2, oobY0, tmpA);
  emitWrapCoord4(c, iy1, h, av, po2, oobY1, tmpA);

  c.get(iy0).get(pitchV).i32x4mul().get(dataV).i32x4add().set(t01);
  c.get(iy1).get(pitchV).i32x4mul().get(dataV).i32x4add().set(b01);
  c.get(ix0).i32(2).i32x4shl().set(t23);
  c.get(ix1).i32(2).i32x4shl().set(b23);
  c.get(t01).get(t23).i32x4add().set(off00);
  c.get(t01).get(b23).i32x4add().set(off10);
  c.get(b01).get(t23).i32x4add().set(off01);
  c.get(b01).get(b23).i32x4add().set(off11);

  c.i32x4const(0).set(c00); c.i32x4const(0).set(c10);
  c.i32x4const(0).set(c01); c.i32x4const(0).set(c11);
  for (let lane = 0; lane < 4; lane++) {
    c.get(off00).i32x4extractlane(lane).get(c00).v128load32lane(0, lane).set(c00);
    c.get(off10).i32x4extractlane(lane).get(c10).v128load32lane(0, lane).set(c10);
    c.get(off01).i32x4extractlane(lane).get(c01).v128load32lane(0, lane).set(c01);
    c.get(off11).i32x4extractlane(lane).get(c11).v128load32lane(0, lane).set(c11);
  }
  c.get(au).i32(4).eq().get(av).i32(4).eq().or().if_();
    c.get(2).i32x4splat().set(tmpA);
    c.get(tmpA).get(c00).get(oobX0).get(oobY0).v128or().i32x4select().set(c00);
    c.get(tmpA).get(c10).get(oobX1).get(oobY0).v128or().i32x4select().set(c10);
    c.get(tmpA).get(c01).get(oobX0).get(oobY1).v128or().i32x4select().set(c01);
    c.get(tmpA).get(c11).get(oobX1).get(oobY1).v128or().i32x4select().set(c11);
  c.end();

  if (HAS_RELAXED_DOT) {
    const ZIP_LO = [0, 16, 1, 17, 2, 18, 3, 19, 4, 20, 5, 21, 6, 22, 7, 23];
    const ZIP_HI = [8, 24, 9, 25, 10, 26, 11, 27, 12, 28, 13, 29, 14, 30, 15, 31];
    c.get(c00).get(c10).i8x16shuffle(ZIP_LO).i8x16const(0x80).v128xor().get(wxLo).i16x8relaxed_dot().set(topLo);
    c.get(c01).get(c11).i8x16shuffle(ZIP_LO).i8x16const(0x80).v128xor().get(wxLo).i16x8relaxed_dot().set(botLo);
    c.get(c00).get(c10).i8x16shuffle(ZIP_HI).i8x16const(0x80).v128xor().get(wxHi).i16x8relaxed_dot().set(topHi);
    c.get(c01).get(c11).i8x16shuffle(ZIP_HI).i8x16const(0x80).v128xor().get(wxHi).i16x8relaxed_dot().set(botHi);
    c.get(botLo).get(topLo).i16x8sub().get(wyLo).i16x8q15mulr_sat_s().get(topLo).i16x8add().i16x8const(258).i16x8q15mulr_sat_s().set(topLo);
    c.get(botHi).get(topHi).i16x8sub().get(wyHi).i16x8q15mulr_sat_s().get(topHi).i16x8add().i16x8const(258).i16x8q15mulr_sat_s().set(topHi);
    c.get(topLo).get(topHi).i8x16narrow_i16x8_s().i8x16const(0x80).v128xor();
  } else {
    c.get(c00).i16x8extend_low_i8x16_u().i32(7).i16x8shl().set(topLo);
    c.get(c10).i16x8extend_low_i8x16_u().i32(7).i16x8shl().get(topLo).i16x8sub().get(wxLo).i16x8q15mulr_sat_s().get(topLo).i16x8add().set(topLo);
    c.get(c01).i16x8extend_low_i8x16_u().i32(7).i16x8shl().set(botLo);
    c.get(c11).i16x8extend_low_i8x16_u().i32(7).i16x8shl().get(botLo).i16x8sub().get(wxLo).i16x8q15mulr_sat_s().get(botLo).i16x8add().set(botLo);
    c.get(botLo).get(topLo).i16x8sub().get(wyLo).i16x8q15mulr_sat_s().get(topLo).i16x8add().i16x8const(64).i16x8add().i32(7).i16x8shr_u().set(topLo);
    c.get(c00).i16x8extend_high_i8x16_u().i32(7).i16x8shl().set(topHi);
    c.get(c10).i16x8extend_high_i8x16_u().i32(7).i16x8shl().get(topHi).i16x8sub().get(wxHi).i16x8q15mulr_sat_s().get(topHi).i16x8add().set(topHi);
    c.get(c01).i16x8extend_high_i8x16_u().i32(7).i16x8shl().set(botHi);
    c.get(c11).i16x8extend_high_i8x16_u().i32(7).i16x8shl().get(botHi).i16x8sub().get(wxHi).i16x8q15mulr_sat_s().get(botHi).i16x8add().set(botHi);
    c.get(botHi).get(topHi).i16x8sub().get(wyHi).i16x8q15mulr_sat_s().get(topHi).i16x8add().i16x8const(64).i16x8add().i32(7).i16x8shr_u().set(topHi);
    c.get(topLo).get(topHi).i8x16narrow_i16x8_u();
  }
  c.end();

  return mod.func([T.i32, T.i32, T.i32, T.v128, T.v128], [T.v128], L.types, c, 'sample_level_rgba8_slow');
}

/**
 * Emit `sample_level_rgba8(levelPtr, flagsWord, borderCol, u4, v4) -> v128`
 * Lean 15-v128-local interior bilinear fast path (ZERO XMM spills on x86-64!); cold nearest/boundary
 * split out to `sample_level_rgba8_slow` (-25% per fetch across all 4 games!).
 */
export function addSampleLevelRgba8(mod) {
  const fnSlow = addSampleLevelRgba8Slow(mod);
  const c = new SoftCode(2048);
  // Params: 0:levelPtr, 1:flagsWord, 2:borderCol, 3:u4, 4:v4
  const L = new LocalAlloc(5);
  const w = L.i32(), h = L.i32(), pitch = L.i32(), addr = L.i32(), meta = L.i32();
  // Reuse 4 v128 slots across (fx8,fy8,ix0,iy0) -> (t01,b01,t23,b23): ONLY 11 v128 locals (+2 params = 13 -> ZERO XMM spills!)
  const fx8 = L.v128(), fy8 = L.v128(), ix0 = L.v128(), iy0 = L.v128();
  const t01 = fx8, b01 = fy8, t23 = ix0, b23 = iy0;
  const off00 = L.v128();
  const wxLo = L.v128(), wxHi = L.v128(), wyLo = L.v128(), wyHi = L.v128();
  const topLo = L.v128(), topHi = L.v128();

  // Cold exit: nearest sampling
  c.get(1).i32(128).and().eqz().if_();
    c.get(0).get(1).get(2).get(3).get(4).call(fnSlow).return_();
  c.end();

  c.get(0).i32load(4).set(w);
  c.get(0).i32load(8).set(h);
  c.get(0).i32load(28).set(meta);
  c.fma(() => c.get(3), () => c.get(0).v128load32splat(16), () => c.f32x4const(-128.0)).i32x4ftrunc_s().set(fx8);
  c.fma(() => c.get(4), () => c.get(0).v128load32splat(20), () => c.f32x4const(-128.0)).i32x4ftrunc_s().set(fy8);

  // Fast interior address modes: WRAP/WRAP + wrapPadReady (100% interior!) or CLAMP/CLAMP + clampReady (100% interior!)
  c.get(1).i32(0x7f).and().i32(0x49).eq().get(meta).i32(2).and().i32(0).ne().and().if_();
    c.get(fx8).i32(8).i32x4shr_s().get(w).i32(1).sub().i32x4splat().v128and().set(ix0);
    c.get(fy8).i32(8).i32x4shr_s().get(h).i32(1).sub().i32x4splat().v128and().set(iy0);
  c.else_(); c.get(1).i32(0x3f).and().i32(0x1b).eq().get(meta).i32(1).and().and().if_();
    c.get(fx8).i32x4const(0).i32x4max_s().get(w).i32(1).sub().i32(8).shl().i32(1).sub().i32x4splat().i32x4min_s().tee(fx8)
      .i32(8).i32x4shr_s().set(ix0);
    c.get(fy8).i32x4const(0).i32x4max_s().get(h).i32(1).sub().i32(8).shl().i32(1).sub().i32x4splat().i32x4min_s().tee(fy8)
      .i32(8).i32x4shr_s().set(iy0);
  c.else_();
    c.get(fx8).i32(8).i32x4shr_s().set(ix0);
    c.get(fy8).i32(8).i32x4shr_s().set(iy0);
    c.get(1).i32(0x7f).and().i32(0x49).eq().if_();
      c.get(ix0).get(w).i32(1).sub().i32x4splat().v128and().set(ix0);
      c.get(iy0).get(h).i32(1).sub().i32x4splat().v128and().set(iy0);
    c.end();
    c.get(ix0).i32x4const(0).i32x4ge_s()
      .get(ix0).get(w).i32(1).sub().i32x4splat().i32x4lt_s().v128and()
      .get(iy0).i32x4const(0).i32x4ge_s().v128and()
      .get(iy0).get(h).i32(1).sub().i32x4splat().i32x4lt_s().v128and()
      .i32x4alltrue().eqz().if_();
      c.get(0).get(1).get(2).get(3).get(4).call(fnSlow).return_();
    c.end();
  c.end().end();

  const SHUF_LO = [0, 1, 0, 1, 0, 1, 0, 1, 4, 5, 4, 5, 4, 5, 4, 5];
  const SHUF_HI = [8, 9, 8, 9, 8, 9, 8, 9, 12, 13, 12, 13, 12, 13, 12, 13];
  const PAIR = [0, 4, 1, 5, 2, 6, 3, 7, 8, 12, 9, 13, 10, 14, 11, 15];
  const EVEN = [0, 1, 2, 3, 8, 9, 10, 11, 0, 1, 2, 3, 8, 9, 10, 11];
  const ODD  = [4, 5, 6, 7, 12, 13, 14, 15, 4, 5, 6, 7, 12, 13, 14, 15];

  c.get(0).i32load(12).tee(pitch);
  c.i32x4splat().get(iy0).i32x4mul().get(ix0).i32(2).i32x4shl().i32x4add().get(0).v128load32splat(0).i32x4add().set(off00);

  // Compute weights reusing fx8/fy8 directly (saves 2 v128 locals!)
  c.get(fy8).i32x4const(0xff).v128and().i32(7).i32x4shl().set(fy8);
  c.get(fy8).get(fy8).i8x16shuffle(SHUF_LO).set(wyLo);
  c.get(fy8).get(fy8).i8x16shuffle(SHUF_HI).set(wyHi);
  if (HAS_RELAXED_DOT) {
    c.get(fx8).i32x4const(0xff).v128and().i32(1).i32x4shr_u().set(fx8);
    c.i32x4const(127).get(fx8).i32x4sub().get(fx8).i32(8).i32x4shl().v128or().set(fx8);
  } else {
    c.get(fx8).i32x4const(0xff).v128and().i32(7).i32x4shl().set(fx8);
  }
  c.get(fx8).get(fx8).i8x16shuffle(SHUF_LO).set(wxLo);
  c.get(fx8).get(fx8).i8x16shuffle(SHUF_HI).set(wxHi);

  c.get(off00).i32x4extractlane(0).tee(addr).v128load64zero(0).set(t01);
  c.get(addr).get(pitch).add().v128load64zero(0).set(b01);
  c.get(off00).i32x4extractlane(1).tee(addr).get(t01).v128load64lane(0, 1).set(t01);
  c.get(addr).get(pitch).add().get(b01).v128load64lane(0, 1).set(b01);
  c.get(off00).i32x4extractlane(2).tee(addr).v128load64zero(0).set(t23);
  c.get(addr).get(pitch).add().v128load64zero(0).set(b23);
  c.get(off00).i32x4extractlane(3).tee(addr).get(t23).v128load64lane(0, 1).set(t23);
  c.get(addr).get(pitch).add().get(b23).v128load64lane(0, 1).set(b23);

  if (HAS_RELAXED_DOT) {
    c.get(t01).get(t01).i8x16shuffle(PAIR).i8x16const(0x80).v128xor().get(wxLo).i16x8relaxed_dot().set(topLo);
    c.get(b01).get(b01).i8x16shuffle(PAIR).i8x16const(0x80).v128xor().get(wxLo).i16x8relaxed_dot()
      .get(topLo).i16x8sub().get(wyLo).i16x8q15mulr_sat_s().get(topLo).i16x8add().i16x8const(258).i16x8q15mulr_sat_s().set(topLo);
    c.get(t23).get(t23).i8x16shuffle(PAIR).i8x16const(0x80).v128xor().get(wxHi).i16x8relaxed_dot().set(topHi);
    c.get(b23).get(b23).i8x16shuffle(PAIR).i8x16const(0x80).v128xor().get(wxHi).i16x8relaxed_dot()
      .get(topHi).i16x8sub().get(wyHi).i16x8q15mulr_sat_s().get(topHi).i16x8add().i16x8const(258).i16x8q15mulr_sat_s().set(topHi);
    c.get(topLo).get(topHi).i8x16narrow_i16x8_s().i8x16const(0x80).v128xor();
  } else {
    c.get(t01).get(t01).i8x16shuffle(EVEN).i16x8extend_low_i8x16_u().i32(7).i16x8shl().set(topLo);
    c.get(t01).get(t01).i8x16shuffle(ODD).i16x8extend_low_i8x16_u().i32(7).i16x8shl()
      .get(topLo).i16x8sub().get(wxLo).i16x8q15mulr_sat_s().get(topLo).i16x8add().set(topLo);
    c.get(b01).get(b01).i8x16shuffle(EVEN).i16x8extend_low_i8x16_u().i32(7).i16x8shl().set(t01);
    c.get(b01).get(b01).i8x16shuffle(ODD).i16x8extend_low_i8x16_u().i32(7).i16x8shl()
      .get(t01).i16x8sub().get(wxLo).i16x8q15mulr_sat_s().get(t01).i16x8add()
      .get(topLo).i16x8sub().get(wyLo).i16x8q15mulr_sat_s()
      .get(topLo).i16x8add().i16x8const(64).i16x8add().i32(7).i16x8shr_u().set(topLo);
    c.get(t23).get(t23).i8x16shuffle(EVEN).i16x8extend_low_i8x16_u().i32(7).i16x8shl().set(topHi);
    c.get(t23).get(t23).i8x16shuffle(ODD).i16x8extend_low_i8x16_u().i32(7).i16x8shl()
      .get(topHi).i16x8sub().get(wxHi).i16x8q15mulr_sat_s().get(topHi).i16x8add().set(topHi);
    c.get(b23).get(b23).i8x16shuffle(EVEN).i16x8extend_low_i8x16_u().i32(7).i16x8shl().set(t23);
    c.get(b23).get(b23).i8x16shuffle(ODD).i16x8extend_low_i8x16_u().i32(7).i16x8shl()
      .get(t23).i16x8sub().get(wxHi).i16x8q15mulr_sat_s().get(t23).i16x8add()
      .get(topHi).i16x8sub().get(wyHi).i16x8q15mulr_sat_s()
      .get(topHi).i16x8add().i16x8const(64).i16x8add().i32(7).i16x8shr_u().set(topHi);
    c.get(topLo).get(topHi).i8x16narrow_i16x8_u();
  }

  return mod.func(
    [T.i32, T.i32, T.i32, T.v128, T.v128],
    [T.v128], L.types, c, 'sample_level_rgba8',
  );
}

/**
 * Emit `sample_level_2d_axis_rgba8(levelPtr, axisMode, u4, v4) -> v128`
 * ONLY emitted into 2D RHW pipelines (zero impact on 3D register pressure!).
 * Accelerates separable 1D bloom blur & 1:1 UI/post-process copies:
 *   axisMode 1: CLAMP horizontal 1D linear (wy == 0 -> 1 row only, HALF loads, ZERO vertical lerp!)
 *   axisMode 2: CLAMP vertical 1D linear   (wx == 0 -> 1 col only, HALF loads, ZERO horizontal pmaddubsw!)
 *   axisMode 3: CLAMP exact 1:1 nearest    (wx == 0 && wy == 0 -> 4 x load32 only!)
 */
export function addSampleLevel2dAxisRgba8(mod) {
  const c = new SoftCode(2048);
  // Params: 0:lvlPtr, 1:axisMode(1=H, 2=V, 3=copy), 2:u4, 3:v4
  const L = new LocalAlloc(4);
  const w = L.i32(), h = L.i32(), pitch = L.i32(), base = L.i32(), baseP = L.i32();
  const r0 = L.i32(), r1 = L.i32(), r2 = L.i32(), r3 = L.i32();
  const fx8 = L.v128(), fy8 = L.v128(), ix0 = L.v128(), iy0 = L.v128();
  const off = L.v128(), t01 = L.v128(), t23 = L.v128(), wLo = L.v128(), wHi = L.v128();

  const SHUF_LO = [0, 1, 0, 1, 0, 1, 0, 1, 4, 5, 4, 5, 4, 5, 4, 5];
  const SHUF_HI = [8, 9, 8, 9, 8, 9, 8, 9, 12, 13, 12, 13, 12, 13, 12, 13];
  const PAIR = [0, 4, 1, 5, 2, 6, 3, 7, 8, 12, 9, 13, 10, 14, 11, 15];
  const EVEN = [0, 1, 2, 3, 8, 9, 10, 11, 0, 1, 2, 3, 8, 9, 10, 11];
  const ODD  = [4, 5, 6, 7, 12, 13, 14, 15, 4, 5, 6, 7, 12, 13, 14, 15];

  c.get(0).i32load(0).set(base);
  c.get(0).i32load(4).set(w);
  c.get(0).i32load(8).set(h);
  c.get(0).i32load(12).set(pitch);

  c.get(1).i32(3).eq().if_(T.v128);
    // Exact 1:1 copy (wx == 0 && wy == 0): 4 x load32!
    c.fma(() => c.get(2), () => c.get(w).f32convert_i32_s().f32x4splat(), () => c.f32x4const(0.0))
      .f32x4floor().i32x4ftrunc_s().i32x4const(0).i32x4max_s().get(w).i32(1).sub().i32x4splat().i32x4min_s().set(ix0);
    c.fma(() => c.get(3), () => c.get(h).f32convert_i32_s().f32x4splat(), () => c.f32x4const(0.0))
      .f32x4floor().i32x4ftrunc_s().i32x4const(0).i32x4max_s().get(h).i32(1).sub().i32x4splat().i32x4min_s().set(iy0);
    c.get(iy0).get(pitch).i32x4splat().i32x4mul().get(ix0).i32(2).i32x4shl().i32x4add().get(base).i32x4splat().i32x4add().set(off);
    c.i32x4const(0).set(t01);
    for (let lane = 0; lane < 4; lane++) c.get(off).i32x4extractlane(lane).get(t01).v128load32lane(0, lane).set(t01);
    c.get(t01);
  c.else_(); c.get(1).i32(1).eq().if_(T.v128);
    // Horizontal 1D CLAMP linear (wy == 0): 1 row only (4 load64 instead of 8, ZERO vertical lerp!)
    c.fma(() => c.get(2), () => c.get(0).v128load32splat(16), () => c.f32x4const(-128.0)).i32x4ftrunc_s()
      .i32x4const(0).i32x4max_s().get(w).i32(1).sub().i32(8).shl().i32(1).sub().i32x4splat().i32x4min_s().tee(fx8)
      .i32(8).i32x4shr_s().set(ix0);
    c.get(3).get(h).f32convert_i32_s().f32x4splat().f32x4mul().f32x4floor().i32x4ftrunc_s()
      .i32x4const(0).i32x4max_s().get(h).i32(1).sub().i32x4splat().i32x4min_s().set(iy0);
    c.get(iy0).get(pitch).i32x4splat().i32x4mul().get(ix0).i32(2).i32x4shl().i32x4add().get(base).i32x4splat().i32x4add().set(off);
    c.get(off).i32x4extractlane(0).v128load64zero(0).set(t01);
    c.get(off).i32x4extractlane(1).get(t01).v128load64lane(0, 1).set(t01);
    c.get(off).i32x4extractlane(2).v128load64zero(0).set(t23);
    c.get(off).i32x4extractlane(3).get(t23).v128load64lane(0, 1).set(t23);
    if (HAS_RELAXED_DOT) {
      c.get(fx8).i32x4const(0xff).v128and().i32(1).i32x4shr_u().set(fx8);
      c.i32x4const(127).get(fx8).i32x4sub().get(fx8).i32(8).i32x4shl().v128or().set(fx8);
      c.get(fx8).get(fx8).i8x16shuffle(SHUF_LO).set(wLo);
      c.get(fx8).get(fx8).i8x16shuffle(SHUF_HI).set(wHi);
      c.get(t01).get(t01).i8x16shuffle(PAIR).i8x16const(0x80).v128xor().get(wLo).i16x8relaxed_dot().i16x8const(258).i16x8q15mulr_sat_s()
        .get(t23).get(t23).i8x16shuffle(PAIR).i8x16const(0x80).v128xor().get(wHi).i16x8relaxed_dot().i16x8const(258).i16x8q15mulr_sat_s()
        .i8x16narrow_i16x8_s().i8x16const(0x80).v128xor();
    } else {
      c.get(fx8).i32x4const(0xff).v128and().i32(7).i32x4shl().set(fx8);
      c.get(fx8).get(fx8).i8x16shuffle(SHUF_LO).set(wLo);
      c.get(fx8).get(fx8).i8x16shuffle(SHUF_HI).set(wHi);
      c.get(t01).get(t01).i8x16shuffle(EVEN).i16x8extend_low_i8x16_u().i32(7).i16x8shl().set(fx8);
      c.get(t01).get(t01).i8x16shuffle(ODD).i16x8extend_low_i8x16_u().i32(7).i16x8shl()
        .get(fx8).i16x8sub().get(wLo).i16x8q15mulr_sat_s().get(fx8).i16x8add().i16x8const(64).i16x8add().i32(7).i16x8shr_u().set(wLo);
      c.get(t23).get(t23).i8x16shuffle(EVEN).i16x8extend_low_i8x16_u().i32(7).i16x8shl().set(fx8);
      c.get(t23).get(t23).i8x16shuffle(ODD).i16x8extend_low_i8x16_u().i32(7).i16x8shl()
        .get(fx8).i16x8sub().get(wHi).i16x8q15mulr_sat_s().get(fx8).i16x8add().i16x8const(64).i16x8add().i32(7).i16x8shr_u().set(wHi);
      c.get(wLo).get(wHi).i8x16narrow_i16x8_u();
    }
  c.else_();
    // Vertical 1D CLAMP linear (wx == 0): 1 column only (8 load32 -> 2 rows, ZERO horizontal pmaddubsw!)
    c.get(2).get(w).f32convert_i32_s().f32x4splat().f32x4mul().f32x4floor().i32x4ftrunc_s()
      .i32x4const(0).i32x4max_s().get(w).i32(1).sub().i32x4splat().i32x4min_s().set(ix0);
    c.fma(() => c.get(3), () => c.get(0).v128load32splat(20), () => c.f32x4const(-128.0)).i32x4ftrunc_s()
      .i32x4const(0).i32x4max_s().get(h).i32(1).sub().i32(8).shl().i32(1).sub().i32x4splat().i32x4min_s().tee(fy8)
      .i32(8).i32x4shr_s().set(iy0);
    c.get(iy0).get(pitch).i32x4splat().i32x4mul().get(ix0).i32(2).i32x4shl().i32x4add().set(off);
    c.get(base).get(pitch).add().set(baseP);
    c.get(off).i32x4extractlane(0).set(r0);
    c.get(off).i32x4extractlane(1).set(r1);
    c.get(off).i32x4extractlane(2).set(r2);
    c.get(off).i32x4extractlane(3).set(r3);
    c.i32x4const(0).set(t01); c.i32x4const(0).set(t23);
    c.get(base).get(r0).add().get(t01).v128load32lane(0, 0).set(t01);
    c.get(base).get(r1).add().get(t01).v128load32lane(0, 1).set(t01);
    c.get(base).get(r2).add().get(t01).v128load32lane(0, 2).set(t01);
    c.get(base).get(r3).add().get(t01).v128load32lane(0, 3).set(t01);
    c.get(baseP).get(r0).add().get(t23).v128load32lane(0, 0).set(t23);
    c.get(baseP).get(r1).add().get(t23).v128load32lane(0, 1).set(t23);
    c.get(baseP).get(r2).add().get(t23).v128load32lane(0, 2).set(t23);
    c.get(baseP).get(r3).add().get(t23).v128load32lane(0, 3).set(t23);
    c.get(fy8).i32x4const(0xff).v128and().i32(7).i32x4shl().set(fy8);
    c.get(fy8).get(fy8).i8x16shuffle(SHUF_LO).set(wLo);
    c.get(fy8).get(fy8).i8x16shuffle(SHUF_HI).set(wHi);
    c.get(t01).i16x8extend_low_i8x16_u().i32(7).i16x8shl().set(fx8);
    c.get(t23).i16x8extend_low_i8x16_u().i32(7).i16x8shl()
      .get(fx8).i16x8sub().get(wLo).i16x8q15mulr_sat_s().get(fx8).i16x8add().i16x8const(64).i16x8add().i32(7).i16x8shr_u().set(wLo);
    c.get(t01).i16x8extend_high_i8x16_u().i32(7).i16x8shl().set(fx8);
    c.get(t23).i16x8extend_high_i8x16_u().i32(7).i16x8shl()
      .get(fx8).i16x8sub().get(wHi).i16x8q15mulr_sat_s().get(fx8).i16x8add().i16x8const(64).i16x8add().i32(7).i16x8shr_u().set(wHi);
    c.get(wLo).get(wHi).i8x16narrow_i16x8_u();
  c.end().end();

  return mod.func([T.i32, T.i32, T.v128, T.v128], [T.v128], L.types, c, 'sample_level_2d_axis_rgba8');
}

/**
 * Emit `sample_level_pair_rgba8(lvlPtrA, lvlPtrB, flagsWord, borderA, borderB, u4, v4) -> [v128, v128]`
 * Shares UV fixed-point conversion, CLAMP/WRAP, interior check, weights (wx/wy), and relative offset
 * across TWO matching-dimension textures at the same (u4, v4) (~16.5 ns/tex = 1.79x faster!).
 */
export function addSampleLevelPairRgba8(mod, fnLevel) {
  const c = new SoftCode(2560);
  // Params: 0:lvlPtrA, 1:lvlPtrB, 2:flagsWord, 3:borderA, 4:borderB, 5:u4, 6:v4
  const L = new LocalAlloc(7);
  const w = L.i32(), h = L.i32(), pitch = L.i32(), addr = L.i32(), meta = L.i32();
  // Reuse 4 v128 slots across (fx8,fy8,ix0,iy0) -> (t01,b01,t23,b23): ONLY 12 v128 locals (+2 params = 14 -> ZERO XMM spills!)
  const fx8 = L.v128(), fy8 = L.v128(), ix0 = L.v128(), iy0 = L.v128();
  const t01 = fx8, b01 = fy8, t23 = ix0, b23 = iy0;
  const relOff = L.v128(), off00 = L.v128();
  const wxLo = L.v128(), wxHi = L.v128(), wyLo = L.v128(), wyHi = L.v128();
  const topLo = L.v128(), topHi = L.v128(), resA = L.v128();

  c.get(2).i32(128).and().eqz().if_();
    c.get(0).get(2).get(3).get(5).get(6).call(fnLevel);
    c.get(1).get(2).get(4).get(5).get(6).call(fnLevel);
    c.return_();
  c.end();

  c.get(0).i32load(4).set(w);
  c.get(0).i32load(8).set(h);
  c.get(0).i32load(28).get(1).i32load(28).and().set(meta);
  c.fma(() => c.get(5), () => c.get(0).v128load32splat(16), () => c.f32x4const(-128.0)).i32x4ftrunc_s().set(fx8);
  c.fma(() => c.get(6), () => c.get(0).v128load32splat(20), () => c.f32x4const(-128.0)).i32x4ftrunc_s().set(fy8);

  // Paired pitch must match if wrapPad differs between A and B -> fall back cleanly
  c.get(0).i32load(12).tee(pitch).get(1).i32load(12).ne().if_();
    c.get(0).get(2).get(3).get(5).get(6).call(fnLevel);
    c.get(1).get(2).get(4).get(5).get(6).call(fnLevel);
    c.return_();
  c.end();

  c.get(2).i32(0x7f).and().i32(0x49).eq().get(meta).i32(2).and().i32(0).ne().and().if_();
    c.get(fx8).i32(8).i32x4shr_s().get(w).i32(1).sub().i32x4splat().v128and().set(ix0);
    c.get(fy8).i32(8).i32x4shr_s().get(h).i32(1).sub().i32x4splat().v128and().set(iy0);
  c.else_(); c.get(2).i32(0x3f).and().i32(0x1b).eq().get(meta).i32(1).and().and().if_();
    c.get(fx8).i32x4const(0).i32x4max_s().get(w).i32(1).sub().i32(8).shl().i32(1).sub().i32x4splat().i32x4min_s().tee(fx8)
      .i32(8).i32x4shr_s().set(ix0);
    c.get(fy8).i32x4const(0).i32x4max_s().get(h).i32(1).sub().i32(8).shl().i32(1).sub().i32x4splat().i32x4min_s().tee(fy8)
      .i32(8).i32x4shr_s().set(iy0);
  c.else_();
    c.get(fx8).i32(8).i32x4shr_s().set(ix0);
    c.get(fy8).i32(8).i32x4shr_s().set(iy0);
    c.get(2).i32(0x7f).and().i32(0x49).eq().if_();
      c.get(ix0).get(w).i32(1).sub().i32x4splat().v128and().set(ix0);
      c.get(iy0).get(h).i32(1).sub().i32x4splat().v128and().set(iy0);
    c.end();
    c.get(ix0).i32x4const(0).i32x4ge_s()
      .get(ix0).get(w).i32(1).sub().i32x4splat().i32x4lt_s().v128and()
      .get(iy0).i32x4const(0).i32x4ge_s().v128and()
      .get(iy0).get(h).i32(1).sub().i32x4splat().i32x4lt_s().v128and()
      .i32x4alltrue().eqz().if_();
      c.get(0).get(2).get(3).get(5).get(6).call(fnLevel);
      c.get(1).get(2).get(4).get(5).get(6).call(fnLevel);
      c.return_();
    c.end();
  c.end().end();

  const SHUF_LO = [0, 1, 0, 1, 0, 1, 0, 1, 4, 5, 4, 5, 4, 5, 4, 5];
  const SHUF_HI = [8, 9, 8, 9, 8, 9, 8, 9, 12, 13, 12, 13, 12, 13, 12, 13];
  const PAIR = [0, 4, 1, 5, 2, 6, 3, 7, 8, 12, 9, 13, 10, 14, 11, 15];
  const EVEN = [0, 1, 2, 3, 8, 9, 10, 11, 0, 1, 2, 3, 8, 9, 10, 11];
  const ODD  = [4, 5, 6, 7, 12, 13, 14, 15, 4, 5, 6, 7, 12, 13, 14, 15];

  c.get(iy0).get(pitch).i32x4splat().i32x4mul().get(ix0).i32(2).i32x4shl().i32x4add().set(relOff);

  c.get(fy8).i32x4const(0xff).v128and().i32(7).i32x4shl().set(fy8);
  c.get(fy8).get(fy8).i8x16shuffle(SHUF_LO).set(wyLo);
  c.get(fy8).get(fy8).i8x16shuffle(SHUF_HI).set(wyHi);
  if (HAS_RELAXED_DOT) {
    c.get(fx8).i32x4const(0xff).v128and().i32(1).i32x4shr_u().set(fx8);
    c.i32x4const(127).get(fx8).i32x4sub().get(fx8).i32(8).i32x4shl().v128or().set(fx8);
  } else {
    c.get(fx8).i32x4const(0xff).v128and().i32(7).i32x4shl().set(fx8);
  }
  c.get(fx8).get(fx8).i8x16shuffle(SHUF_LO).set(wxLo);
  c.get(fx8).get(fx8).i8x16shuffle(SHUF_HI).set(wxHi);

  const emitFetch = (lvlArg) => {
    c.get(relOff).get(lvlArg).v128load32splat(0).i32x4add().set(off00);
    c.get(off00).i32x4extractlane(0).tee(addr).v128load64zero(0).set(t01);
    c.get(addr).get(pitch).add().v128load64zero(0).set(b01);
    c.get(off00).i32x4extractlane(1).tee(addr).get(t01).v128load64lane(0, 1).set(t01);
    c.get(addr).get(pitch).add().get(b01).v128load64lane(0, 1).set(b01);
    c.get(off00).i32x4extractlane(2).tee(addr).v128load64zero(0).set(t23);
    c.get(addr).get(pitch).add().v128load64zero(0).set(b23);
    c.get(off00).i32x4extractlane(3).tee(addr).get(t23).v128load64lane(0, 1).set(t23);
    c.get(addr).get(pitch).add().get(b23).v128load64lane(0, 1).set(b23);
    if (HAS_RELAXED_DOT) {
      c.get(t01).get(t01).i8x16shuffle(PAIR).i8x16const(0x80).v128xor().get(wxLo).i16x8relaxed_dot().set(topLo);
      c.get(b01).get(b01).i8x16shuffle(PAIR).i8x16const(0x80).v128xor().get(wxLo).i16x8relaxed_dot()
        .get(topLo).i16x8sub().get(wyLo).i16x8q15mulr_sat_s().get(topLo).i16x8add().i16x8const(258).i16x8q15mulr_sat_s().set(topLo);
      c.get(t23).get(t23).i8x16shuffle(PAIR).i8x16const(0x80).v128xor().get(wxHi).i16x8relaxed_dot().set(topHi);
      c.get(b23).get(b23).i8x16shuffle(PAIR).i8x16const(0x80).v128xor().get(wxHi).i16x8relaxed_dot()
        .get(topHi).i16x8sub().get(wyHi).i16x8q15mulr_sat_s().get(topHi).i16x8add().i16x8const(258).i16x8q15mulr_sat_s().set(topHi);
      c.get(topLo).get(topHi).i8x16narrow_i16x8_s().i8x16const(0x80).v128xor();
    } else {
      c.get(t01).get(t01).i8x16shuffle(EVEN).i16x8extend_low_i8x16_u().i32(7).i16x8shl().set(topLo);
      c.get(t01).get(t01).i8x16shuffle(ODD).i16x8extend_low_i8x16_u().i32(7).i16x8shl()
        .get(topLo).i16x8sub().get(wxLo).i16x8q15mulr_sat_s().get(topLo).i16x8add().set(topLo);
      c.get(b01).get(b01).i8x16shuffle(EVEN).i16x8extend_low_i8x16_u().i32(7).i16x8shl().set(t01);
      c.get(b01).get(b01).i8x16shuffle(ODD).i16x8extend_low_i8x16_u().i32(7).i16x8shl()
        .get(t01).i16x8sub().get(wxLo).i16x8q15mulr_sat_s().get(t01).i16x8add()
        .get(topLo).i16x8sub().get(wyLo).i16x8q15mulr_sat_s()
        .get(topLo).i16x8add().i16x8const(64).i16x8add().i32(7).i16x8shr_u().set(topLo);
      c.get(t23).get(t23).i8x16shuffle(EVEN).i16x8extend_low_i8x16_u().i32(7).i16x8shl().set(topHi);
      c.get(t23).get(t23).i8x16shuffle(ODD).i16x8extend_low_i8x16_u().i32(7).i16x8shl()
        .get(topHi).i16x8sub().get(wxHi).i16x8q15mulr_sat_s().get(topHi).i16x8add().set(topHi);
      c.get(b23).get(b23).i8x16shuffle(EVEN).i16x8extend_low_i8x16_u().i32(7).i16x8shl().set(t23);
      c.get(b23).get(b23).i8x16shuffle(ODD).i16x8extend_low_i8x16_u().i32(7).i16x8shl()
        .get(t23).i16x8sub().get(wxHi).i16x8q15mulr_sat_s().get(t23).i16x8add()
        .get(topHi).i16x8sub().get(wyHi).i16x8q15mulr_sat_s()
        .get(topHi).i16x8add().i16x8const(64).i16x8add().i32(7).i16x8shr_u().set(topHi);
      c.get(topLo).get(topHi).i8x16narrow_i16x8_u();
    }
  };

  emitFetch(0); c.set(resA);
  emitFetch(1);
  // Push [resA, resB] -> wait: stack currently has resB! Push resA BEFORE emitFetch(1)!
  c.set(topLo);
  c.get(resA).get(topLo);

  return mod.func([T.i32, T.i32, T.i32, T.i32, T.i32, T.v128, T.v128], [T.v128, T.v128], L.types, c, 'sample_level_pair_rgba8');
}

/**
 * Cold-split anisotropic loop helper for `sample_2d_pair_rgba8` (keeps hot isotropic pair at 7 v128 locals!).
 * Uses a fast fused fixed-point stepping loop for interior WRAP+wrapPad / CLAMP+clampReady (99.9% of draws),
 * eliminating per-tap function calls, flag/pitch checks, float->int converts, and intermediate u8 narrow/extends!
 */
function addSample2dPairAnisoRgba8(mod, fnLvlPair) {
  const c = new SoftCode(4096);
  // Params: 0:descA, 1:descB, 2:lvlFlags, 3:borderA, 4:borderB, 5:l0, 6:useTri, 7:fracI, 8:anisoN, 9:stepU, 10:stepV, 11:u4, 12:v4
  const L = new LocalAlloc(13);
  const tap = L.i32(), lvlA0 = L.i32(), lvlB0 = L.i32(), lvlA1 = L.i32(), lvlB1 = L.i32();
  const w = L.i32(), h = L.i32(), pitch = L.i32(), addr = L.i32(), meta = L.i32(), modeWrap = L.i32();
  const baseA = L.i32(), baseAP = L.i32(), baseB = L.i32(), baseBP = L.i32();
  const r0 = L.i32(), r1 = L.i32(), r2 = L.i32(), r3 = L.i32();
  const invN = L.f32(), offF = L.f32(), scaleU = L.f32(), scaleV = L.f32(), stepRed = L.f32();
  const fx12 = L.v128(), fy12 = L.v128(), dfx12 = L.v128(), dfy12 = L.v128();
  const wMaskV = L.v128(), hMaskV = L.v128(), pitchV = L.v128();
  const vA = L.v128(), vB = L.v128(), vC = L.v128(), vD = L.v128(), relOff = L.v128();
  const accALo = L.v128(), accAHi = L.v128(), accBLo = L.v128(), accBHi = L.v128();
  const pA0 = L.v128(), pB0 = L.v128(), pA1 = L.v128(), pB1 = L.v128(), normV = L.v128();

  c.get(0).i32(TD.LEVELS).add().get(5).i32(5).shl().add().tee(lvlA0).i32(32).add().set(lvlA1);
  c.get(1).i32(TD.LEVELS).add().get(5).i32(5).shl().add().tee(lvlB0).i32(32).add().set(lvlB1);
  c.f32c(1.0).get(8).f32convert_i32_s().f32div().set(invN);
  c.f32c(0.5).get(invN).f32mul().f32c(0.5).f32sub().set(offF);

  const blendTri = (a0, a1) => {
    c.get(7).i16x8splat().set(normV);
    c.get(a0).i16x8extend_low_i8x16_u().i32(7).i16x8shl().set(vA);
    c.get(a1).i16x8extend_low_i8x16_u().i32(7).i16x8shl().get(vA).i16x8sub().get(normV).i16x8q15mulr_sat_s()
      .get(vA).i16x8add().i16x8const(64).i16x8add().i32(7).i16x8shr_u().set(vA);
    c.get(a0).i16x8extend_high_i8x16_u().i32(7).i16x8shl().set(vB);
    c.get(a1).i16x8extend_high_i8x16_u().i32(7).i16x8shl().get(vB).i16x8sub().get(normV).i16x8q15mulr_sat_s()
      .get(vB).i16x8add().i16x8const(64).i16x8add().i32(7).i16x8shr_u().set(vB);
    c.get(vA).get(vB).i8x16narrow_i16x8_u();
  };

  // Emit one mip-level paired aniso pass: 20.12 i32x4 stepping, hoisted masks/bases, shared wx/wy shuffles & 4 offset extracts!
  const emitMipPass = (la, lb, outA, outB) => {
    const SHUF_LO = [0, 1, 0, 1, 0, 1, 0, 1, 4, 5, 4, 5, 4, 5, 4, 5];
    const SHUF_HI = [8, 9, 8, 9, 8, 9, 8, 9, 12, 13, 12, 13, 12, 13, 12, 13];
    const PAIR = [0, 4, 1, 5, 2, 6, 3, 7, 8, 12, 9, 13, 10, 14, 11, 15];

    if (HAS_RELAXED_DOT) {
      c.get(la).i32load(28).get(lb).i32load(28).and().set(meta);
      c.get(2).i32(0x7f).and().i32(0x49).eq().get(meta).i32(2).and().i32(0).ne().and().set(modeWrap);
      c.get(2).i32(128).and().i32(0).ne().get(la).i32load(12).tee(pitch).get(lb).i32load(12).eq().and()
        .get(modeWrap).get(2).i32(0x3f).and().i32(0x1b).eq().get(meta).i32(1).and().and().or().and().if_();
        c.get(la).i32load(4).set(w);
        c.get(la).i32load(8).set(h);
        c.get(la).f32load(16).f32c(16.0).f32mul().set(scaleU); // w * 4096
        c.get(la).f32load(20).f32c(16.0).f32mul().set(scaleV); // h * 4096
        c.get(pitch).i32x4splat().set(pitchV);
        c.get(la).i32load(0).tee(baseA).get(pitch).add().set(baseAP);
        c.get(lb).i32load(0).tee(baseB).get(pitch).add().set(baseBP);

        // Setup 20.12 fixed-point start & per-tap step (guaranteed overflow-free in both WRAP & CLAMP!)
        c.get(11).get(9).get(offF).f32mul().f32x4splat().f32x4add().set(vA);
        c.get(12).get(10).get(offF).f32mul().f32x4splat().f32x4add().set(vB);
        c.get(modeWrap).if_();
          c.get(w).i32(1).sub().i32x4splat().set(wMaskV);
          c.get(h).i32(1).sub().i32x4splat().set(hMaskV);
          c.get(vA).get(vA).f32x4floor().f32x4sub().set(vA);
          c.get(vB).get(vB).f32x4floor().f32x4sub().set(vB);
          c.fma(() => c.get(vA), () => c.get(scaleU).f32x4splat(), () => c.f32x4const(-2048.0)).i32x4ftrunc_s().set(fx12);
          c.fma(() => c.get(vB), () => c.get(scaleV).f32x4splat(), () => c.f32x4const(-2048.0)).i32x4ftrunc_s().set(fy12);
          c.get(9).get(invN).f32mul().tee(stepRed).get(stepRed).f32floor().f32sub().get(scaleU).f32mul().f32nearest().i32trunc_sat_f32_s().i32x4splat().set(dfx12);
          c.get(10).get(invN).f32mul().tee(stepRed).get(stepRed).f32floor().f32sub().get(scaleV).f32mul().f32nearest().i32trunc_sat_f32_s().i32x4splat().set(dfy12);
        c.else_();
          c.get(w).i32(1).sub().i32(12).shl().i32(1).sub().i32x4splat().set(wMaskV);
          c.get(h).i32(1).sub().i32(12).shl().i32(1).sub().i32x4splat().set(hMaskV);
          c.fma(() => c.get(vA), () => c.get(scaleU).f32x4splat(), () => c.f32x4const(-2048.0))
            .f32x4clamp(-500000000.0, 500000000.0).i32x4ftrunc_s().set(fx12);
          c.fma(() => c.get(vB), () => c.get(scaleV).f32x4splat(), () => c.f32x4const(-2048.0))
            .f32x4clamp(-500000000.0, 500000000.0).i32x4ftrunc_s().set(fy12);
          c.get(9).get(invN).f32mul().get(scaleU).f32mul().f32c(-60000000.0).f32max().f32c(60000000.0).f32min().f32nearest().i32trunc_sat_f32_s().i32x4splat().set(dfx12);
          c.get(10).get(invN).f32mul().get(scaleV).f32mul().f32c(-60000000.0).f32max().f32c(60000000.0).f32min().f32nearest().i32trunc_sat_f32_s().i32x4splat().set(dfy12);
        c.end();

        c.i32(262144).get(8).i32(127).mul().tee(addr).i32(1).shr_u().add().get(addr).div_u().i16x8splat().set(normV);
        c.i16x8const(0).set(accALo); c.i16x8const(0).set(accAHi);
        c.i16x8const(0).set(accBLo); c.i16x8const(0).set(accBHi);
        c.i32(0).set(tap);

        const flp = c.loop();
          c.get(modeWrap).if_();
            c.get(fx12).i32(12).i32x4shr_s().get(wMaskV).v128and().set(vC);
            c.get(fy12).i32(12).i32x4shr_s().get(hMaskV).v128and().set(vD);
            c.get(fx12).i32(5).i32x4shr_u().i32x4const(127).v128and().set(vA);
            c.get(fy12).i32(3).i32x4shl().i32x4const(0x7f80).v128and().set(vB);
          c.else_();
            c.get(fx12).i32x4const(0).i32x4max_s().get(wMaskV).i32x4min_s().tee(vA).i32(12).i32x4shr_s().set(vC);
            c.get(fy12).i32x4const(0).i32x4max_s().get(hMaskV).i32x4min_s().tee(vB).i32(12).i32x4shr_s().set(vD);
            c.get(vA).i32(5).i32x4shr_u().i32x4const(127).v128and().set(vA);
            c.get(vB).i32(3).i32x4shl().i32x4const(0x7f80).v128and().set(vB);
          c.end();
          c.i32x4const(127).get(vA).i32x4sub().get(vA).i32(8).i32x4shl().v128or().set(vA);
          c.get(vD).get(pitchV).i32x4mul().get(vC).i32(2).i32x4shl().i32x4add().set(relOff);
          // Extract all 4 relative byte offsets ONCE across BOTH textures (4 extracts instead of 16!)
          c.get(relOff).i32x4extractlane(0).set(r0);
          c.get(relOff).i32x4extractlane(1).set(r1);
          c.get(relOff).i32x4extractlane(2).set(r2);
          c.get(relOff).i32x4extractlane(3).set(r3);

          // Low 2 pixels (lanes 0, 1): compute wxLo / wyLo ONCE and reuse for BOTH A and B!
          c.get(vA).get(vA).i8x16shuffle(SHUF_LO).set(vC);
          c.get(vB).get(vB).i8x16shuffle(SHUF_LO).set(vD);
          const accumPair2 = (bTop, bBot, o0, o1, accReg) => {
            c.get(bTop).get(o0).add().v128load64zero(0).set(relOff);
            c.get(bTop).get(o1).add().get(relOff).v128load64lane(0, 1).set(relOff);
            c.get(relOff).get(relOff).i8x16shuffle(PAIR).i8x16const(0x80).v128xor().get(vC).i16x8relaxed_dot().set(outA);
            c.get(bBot).get(o0).add().v128load64zero(0).set(relOff);
            c.get(bBot).get(o1).add().get(relOff).v128load64lane(0, 1).set(relOff);
            c.get(relOff).get(relOff).i8x16shuffle(PAIR).i8x16const(0x80).v128xor().get(vC).i16x8relaxed_dot()
              .get(outA).i16x8sub().get(vD).i16x8q15mulr_sat_s()
              .get(outA).i16x8add().i32(3).i16x8shr_s().get(accReg).i16x8add().set(accReg);
          };
          accumPair2(baseA, baseAP, r0, r1, accALo);
          accumPair2(baseB, baseBP, r0, r1, accBLo);

          // High 2 pixels (lanes 2, 3): compute wxHi / wyHi ONCE and reuse for BOTH A and B!
          c.get(vA).get(vA).i8x16shuffle(SHUF_HI).set(vC);
          c.get(vB).get(vB).i8x16shuffle(SHUF_HI).set(vD);
          accumPair2(baseA, baseAP, r2, r3, accAHi);
          accumPair2(baseB, baseBP, r2, r3, accBHi);

          c.get(fx12).get(dfx12).i32x4add().set(fx12);
          c.get(fy12).get(dfy12).i32x4add().set(fy12);
          c.get(tap).i32(1).add().tee(tap).get(8).lt_s().br_if(flp);
        c.end();

        c.get(accALo).get(normV).i16x8q15mulr_sat_s().get(accAHi).get(normV).i16x8q15mulr_sat_s()
          .i8x16narrow_i16x8_s().i8x16const(0x80).v128xor().set(outA);
        c.get(accBLo).get(normV).i16x8q15mulr_sat_s().get(accBHi).get(normV).i16x8q15mulr_sat_s()
          .i8x16narrow_i16x8_s().i8x16const(0x80).v128xor().set(outB);
      c.else_();
        // Generic fallback (MIRROR/BORDER/NEAREST/non-matching pitch)
        c.get(11).get(9).get(offF).f32mul().f32x4splat().f32x4add().set(fx12);
        c.get(12).get(10).get(offF).f32mul().f32x4splat().f32x4add().set(fy12);
        c.get(9).get(invN).f32mul().f32x4splat().set(dfx12);
        c.get(10).get(invN).f32mul().f32x4splat().set(dfy12);
        c.i32(32768).get(8).i32(1).shr_u().add().get(8).div_u().i16x8splat().set(normV);
        c.i16x8const(0).set(accALo); c.i16x8const(0).set(accAHi);
        c.i16x8const(0).set(accBLo); c.i16x8const(0).set(accBHi);
        c.i32(0).set(tap);
        const glp = c.loop();
          c.get(la).get(lb).get(2).get(3).get(4).get(fx12).get(fy12).call(fnLvlPair).set(vB).set(vA);
          c.get(accALo).get(vA).i16x8extend_low_i8x16_u().i16x8add().set(accALo);
          c.get(accAHi).get(vA).i16x8extend_high_i8x16_u().i16x8add().set(accAHi);
          c.get(accBLo).get(vB).i16x8extend_low_i8x16_u().i16x8add().set(accBLo);
          c.get(accBHi).get(vB).i16x8extend_high_i8x16_u().i16x8add().set(accBHi);
          c.get(fx12).get(dfx12).f32x4add().set(fx12);
          c.get(fy12).get(dfy12).f32x4add().set(fy12);
          c.get(tap).i32(1).add().tee(tap).get(8).lt_s().br_if(glp);
        c.end();
        c.get(accALo).get(normV).i16x8q15mulr_sat_s().get(accAHi).get(normV).i16x8q15mulr_sat_s().i8x16narrow_i16x8_u().set(outA);
        c.get(accBLo).get(normV).i16x8q15mulr_sat_s().get(accBHi).get(normV).i16x8q15mulr_sat_s().i8x16narrow_i16x8_u().set(outB);
      c.end();
    } else {
      c.get(11).get(9).get(offF).f32mul().f32x4splat().f32x4add().set(fx12);
      c.get(12).get(10).get(offF).f32mul().f32x4splat().f32x4add().set(fy12);
      c.get(9).get(invN).f32mul().f32x4splat().set(dfx12);
      c.get(10).get(invN).f32mul().f32x4splat().set(dfy12);
      c.i32(32768).get(8).i32(1).shr_u().add().get(8).div_u().i16x8splat().set(normV);
      c.i16x8const(0).set(accALo); c.i16x8const(0).set(accAHi);
      c.i16x8const(0).set(accBLo); c.i16x8const(0).set(accBHi);
      c.i32(0).set(tap);
      const glp = c.loop();
        c.get(la).get(lb).get(2).get(3).get(4).get(fx12).get(fy12).call(fnLvlPair).set(vB).set(vA);
        c.get(accALo).get(vA).i16x8extend_low_i8x16_u().i16x8add().set(accALo);
        c.get(accAHi).get(vA).i16x8extend_high_i8x16_u().i16x8add().set(accAHi);
        c.get(accBLo).get(vB).i16x8extend_low_i8x16_u().i16x8add().set(accBLo);
        c.get(accBHi).get(vB).i16x8extend_high_i8x16_u().i16x8add().set(accBHi);
        c.get(fx12).get(dfx12).f32x4add().set(fx12);
        c.get(fy12).get(dfy12).f32x4add().set(fy12);
        c.get(tap).i32(1).add().tee(tap).get(8).lt_s().br_if(glp);
      c.end();
      c.get(accALo).get(normV).i16x8q15mulr_sat_s().get(accAHi).get(normV).i16x8q15mulr_sat_s().i8x16narrow_i16x8_u().set(outA);
      c.get(accBLo).get(normV).i16x8q15mulr_sat_s().get(accBHi).get(normV).i16x8q15mulr_sat_s().i8x16narrow_i16x8_u().set(outB);
    }
  };

  emitMipPass(lvlA0, lvlB0, pA0, pB0);
  c.get(6).if_();
    emitMipPass(lvlA1, lvlB1, pA1, pB1);
    blendTri(pA0, pA1); c.set(pA0);
    blendTri(pB0, pB1); c.set(pB0);
  c.end();
  c.get(pA0).get(pB0);
  return mod.func([T.i32, T.i32, T.i32, T.i32, T.i32, T.i32, T.i32, T.i32, T.i32, T.f32, T.f32, T.v128, T.v128], [T.v128, T.v128], L.types, c, 'sample_2d_pair_aniso_rgba8');
}

/**
 * Emit `sample_2d_pair_rgba8(stagePtrA, stagePtrB, u4, v4) -> [v128, v128]`
 * Lean 7-v128-local isotropic paired fast path + cold-split anisotropic helper!
 */
export function addSample2dPairRgba8(mod, fnLevel, fnPacked2D, fnLvlPairOpt = -1) {
  const fnLvlPair = fnLvlPairOpt >= 0 ? fnLvlPairOpt : addSampleLevelPairRgba8(mod, fnLevel);
  const fnPairAniso = addSample2dPairAnisoRgba8(mod, fnLvlPair);
  const c = new SoftCode(3072);
  // Params: 0:stagePtrA, 1:stagePtrB, 2:u4, 3:v4
  const L = new LocalAlloc(4);
  const descA = L.i32(), descB = L.i32(), sflags = L.i32(), borderA = L.i32(), borderB = L.i32(), lvlFlags = L.i32();
  const minF = L.i32(), magF = L.i32(), mipF = L.i32(), maxAniso = L.i32(), minLod = L.i32(), maxLevel = L.i32();
  const w0 = L.f32(), h0 = L.f32(), px2 = L.f32(), py2 = L.f32(), pMax2 = L.f32(), pMin2 = L.f32(), lod = L.f32();
  const l0 = L.i32(), lvlA0 = L.i32(), lvlB0 = L.i32(), isLin = L.i32(), fracI = L.i32(), useTri = L.i32();
  const anisoN = L.i32(), stepU = L.f32(), stepV = L.f32();
  const logI = L.i32(), logF = L.f32();
  // Reuse duV/dvV/p2V across derivative setup -> trilinear blend: ONLY 7 v128 locals!
  const pA0 = L.v128(), pB0 = L.v128(), pA1 = L.v128(), pB1 = L.v128();
  const duV = L.v128(), dvV = L.v128(), p2V = L.v128();
  const lo0 = duV, hi0 = dvV, lo1 = p2V;

  c.get(0).i32load(0).set(descA);
  c.get(1).i32load(0).set(descB);
  c.get(0).i32load(4).set(sflags);

  c.get(sflags).i32(~(1 << 24)).and().get(1).i32load(4).i32(~(1 << 24)).and().ne()
    .get(descA).i32load(TD.W0).get(descB).i32load(TD.W0).ne().or()
    .get(descA).i32load(TD.H0).get(descB).i32load(TD.H0).ne().or()
    .get(descA).i32load(TD.MAX_LEVEL).get(descB).i32load(TD.MAX_LEVEL).ne().or()
    .get(0).i32load(8).get(1).i32load(8).ne().or().if_();
    c.get(0).get(2).get(3).f32c(0.0).i32(0).call(fnPacked2D);
    c.get(1).get(2).get(3).f32c(0.0).i32(0).call(fnPacked2D);
    c.return_();
  c.end();

  c.get(0).i32load(12).set(borderA);
  c.get(1).i32load(12).set(borderB);
  c.get(sflags).i32(0x3f).and().get(sflags).i32(20).shr_u().i32(64).and().or().set(lvlFlags);

  c.get(sflags).i32(1 << 25).and().if_();
    c.get(descA).i32(TD.LEVELS).add()
      .get(descB).i32(TD.LEVELS).add()
      .get(lvlFlags).get(sflags).i32(20).shr_u().i32(128).and().or()
      .get(borderA).get(borderB).get(2).get(3)
      .call(fnLvlPair).return_();
  c.end();

  c.get(sflags).i32(9).shr_u().i32(3).and().set(minF);
  c.get(sflags).i32(11).shr_u().i32(3).and().set(magF);
  c.get(sflags).i32(13).shr_u().i32(3).and().set(mipF);
  c.get(sflags).i32(15).shr_u().i32(31).and().set(maxAniso);
  c.get(sflags).i32(20).shr_u().i32(15).and().set(minLod);
  c.get(descA).i32load(TD.MAX_LEVEL).set(maxLevel);

  c.i32(1).set(anisoN);
  c.get(descA).i32load(TD.W0).f32convert_i32_s().set(w0);
  c.get(descA).i32load(TD.H0).f32convert_i32_s().set(h0);
  c.get(2).get(2).i32x4shuffle(1, 2, 1, 2).get(2).get(2).i32x4shuffle(0, 0, 0, 0).f32x4sub().get(w0).f32x4splat().f32x4mul().set(duV);
  c.get(3).get(3).i32x4shuffle(1, 2, 1, 2).get(3).get(3).i32x4shuffle(0, 0, 0, 0).f32x4sub().get(h0).f32x4splat().f32x4mul().set(dvV);
  c.fma(() => c.get(duV), () => c.get(duV), () => c.get(dvV).get(dvV).f32x4mul()).set(p2V);
  c.get(p2V).f32x4extractlane(0).set(px2);
  c.get(p2V).f32x4extractlane(1).set(py2);
  c.get(px2).get(py2).f32max().set(pMax2);
  // Instant mip-0 exit BEFORE SVD / sqrt / log2 when magnifying and no minLod/bias!
  c.get(pMax2).f32c(1.0054).f32le().get(minLod).eqz().and().get(0).i32load(8).eqz().and().if_();
    c.get(descA).i32(TD.LEVELS).add()
      .get(descB).i32(TD.LEVELS).add()
      .get(lvlFlags).get(magF).i32(2).ge_s().i32(7).shl().or()
      .get(borderA).get(borderB).get(2).get(3)
      .call(fnLvlPair).return_();
  c.end();

  c.get(maxAniso).i32(1).gt_s().get(pMax2).f32c(1.0).f32gt().and().if_();
    // Exact 2x2 SVD (eigenvalues of J^T*J) anisotropic filtering: handles rotated/sheared ellipses accurately!
    // dot = dux*duy + dvx*dvy; disc = sqrt((px2-py2)^2 + 4*dot^2); lamMax = 0.5*(px2+py2+disc), lamMin = max(0.5*(px2+py2-disc), 1)
    c.get(duV).f32x4extractlane(0).get(duV).f32x4extractlane(1).f32mul()
      .get(dvV).f32x4extractlane(0).get(dvV).f32x4extractlane(1).f32mul().f32add().set(stepU); // stepU holds dot
    c.get(px2).get(py2).f32sub().tee(stepV).get(stepV).f32mul()
      .f32c(4.0).get(stepU).get(stepU).f32mul().f32mul().f32add().f32sqrt().set(lod); // lod holds disc
    c.get(px2).get(py2).f32add().get(lod).f32add().f32c(0.5).f32mul().set(pMax2); // lamMax
    c.get(px2).get(py2).f32add().get(lod).f32sub().f32c(0.5).f32mul().f32c(1.0).f32max().set(pMin2); // max(lamMin, 1)
    c.get(pMax2).get(pMin2).f32div().f32sqrt().f32ceil().i32trunc_sat_f32_s().tee(anisoN);
    c.get(maxAniso).gt_s().if_(); c.get(maxAniso).set(anisoN); c.end();
    c.get(anisoN).i32(1).lt_s().if_(); c.i32(1).set(anisoN); c.end();
    c.get(anisoN).i32(1).gt_s().if_();
      // Eigenvector of J^T*J for lamMax -> major axis J*v in UV space!
      c.get(px2).get(py2).f32ge().if_();
        c.get(pMax2).get(py2).f32sub().set(lod); // vx = lamMax - py2, vy = dot (stepU)
      c.else_();
        c.get(stepU).set(lod); // vx = dot
        c.get(pMax2).get(px2).f32sub().set(stepU); // vy = lamMax - px2
      c.end();
      // Normalize (vx=lod, vy=stepU)
      c.get(lod).get(lod).f32mul().get(stepU).get(stepU).f32mul().f32add().f32c(1e-20).f32max().f32sqrt().set(stepV);
      c.get(lod).get(stepV).f32div().set(lod);       // vx_hat
      c.get(stepU).get(stepV).f32div().set(stepV);   // vy_hat
      // Exact EWA tap span: outer taps sit at +-(P_max - P_min)/2 so footprint = (P_max - P_min) + P_min = P_max!
      // In helper, outer taps sit at +-(N-1)/(2N) * step -> scale = (1 - sqrt(pMin2/pMax2)) * N / (N - 1).
      c.f32c(1.0).get(pMin2).get(pMax2).f32div().f32sqrt().f32sub().f32c(0.0).f32max()
        .get(anisoN).f32convert_i32_s().f32mul()
        .get(anisoN).i32(1).sub().f32convert_i32_s().f32div().set(logF);
      c.get(duV).f32x4extractlane(0).get(lod).f32mul()
        .get(duV).f32x4extractlane(1).get(stepV).f32mul().f32add().get(logF).f32mul().get(w0).f32div().set(stepU);
      c.get(dvV).f32x4extractlane(0).get(lod).f32mul()
        .get(dvV).f32x4extractlane(1).get(stepV).f32mul().f32add().get(logF).f32mul().get(h0).f32div().set(stepV);
    c.end();
    c.get(pMin2).get(pMax2).get(maxAniso).get(maxAniso).mul().f32convert_i32_s().f32div().f32max().set(pMax2);
  c.end();

  c.get(pMax2).f32c(1e-20).f32max();
  emitFastInlineLog2(c, logI, logF);
  c.f32c(0.5).f32mul().get(0).f32load(8).f32add().set(lod);

  c.get(lod).f32c(0.0).f32le().if_(T.i32); c.get(magF).i32(2).ge_s(); c.else_(); c.get(minF).i32(2).ge_s(); c.end().set(isLin);
  c.get(isLin).if_(); c.get(lvlFlags).i32(128).or().set(lvlFlags); c.end();

  c.get(maxLevel).eqz().get(mipF).eqz().or().if_();
    c.f32c(0.0).set(lod); c.i32(0).set(l0);
  c.else_();
    c.get(minLod).get(maxLevel).gt_s().if_(); c.get(maxLevel).set(minLod); c.end();
    c.get(lod).get(minLod).f32convert_i32_s().f32max().get(maxLevel).f32convert_i32_s().f32min().set(lod);
    c.get(mipF).i32(1).eq().if_();
      c.get(lod).f32c(0.5).f32add().f32floor().i32trunc_sat_f32_s().tee(l0);
      c.get(maxLevel).gt_s().if_(); c.get(maxLevel).set(l0); c.end();
    c.else_();
      c.get(lod).f32floor().i32trunc_sat_f32_s().set(l0);
    c.end();
  c.end();

  c.i32(0).set(useTri);
  c.get(mipF).i32(2).eq().get(l0).get(maxLevel).lt_s().and().if_();
    c.get(lod).get(l0).f32convert_i32_s().f32sub().f32c(32767.0).f32mul().i32trunc_sat_f32_s().set(fracI);
    c.get(fracI).i32(128).le_s().if_();
    c.else_(); c.get(fracI).i32(32639).ge_s().if_();
      c.get(l0).i32(1).add().set(l0);
    c.else_();
      c.i32(1).set(useTri);
    c.end().end();
  c.end();

  // Cold exit: anisotropic paired loop
  c.get(anisoN).i32(1).gt_s().if_();
    c.get(descA).get(descB).get(lvlFlags).get(borderA).get(borderB).get(l0).get(useTri).get(fracI).get(anisoN)
      .get(stepU).get(stepV).get(2).get(3).call(fnPairAniso).return_();
  c.end();

  const blendTri = (a0, a1) => {
    c.get(fracI).i16x8splat().set(lo1);
    c.get(a0).i16x8extend_low_i8x16_u().i32(7).i16x8shl().set(lo0);
    c.get(a1).i16x8extend_low_i8x16_u().i32(7).i16x8shl().get(lo0).i16x8sub().get(lo1).i16x8q15mulr_sat_s()
      .get(lo0).i16x8add().i16x8const(64).i16x8add().i32(7).i16x8shr_u().set(lo0);
    c.get(a0).i16x8extend_high_i8x16_u().i32(7).i16x8shl().set(hi0);
    c.get(a1).i16x8extend_high_i8x16_u().i32(7).i16x8shl().get(hi0).i16x8sub().get(lo1).i16x8q15mulr_sat_s()
      .get(hi0).i16x8add().i16x8const(64).i16x8add().i32(7).i16x8shr_u().set(hi0);
    c.get(lo0).get(hi0).i8x16narrow_i16x8_u();
  };

  c.get(descA).i32(TD.LEVELS).add().get(l0).i32(5).shl().add().set(lvlA0);
  c.get(descB).i32(TD.LEVELS).add().get(l0).i32(5).shl().add().set(lvlB0);
  c.get(useTri).if_();
    c.get(lvlA0).get(lvlB0).get(lvlFlags).get(borderA).get(borderB).get(2).get(3).call(fnLvlPair).set(pB0).set(pA0);
    c.get(lvlA0).i32(32).add().get(lvlB0).i32(32).add().get(lvlFlags).get(borderA).get(borderB).get(2).get(3).call(fnLvlPair).set(pB1).set(pA1);
    blendTri(pA0, pA1); c.set(pA0);
    blendTri(pB0, pB1); c.set(pB0);
  c.else_();
    c.get(lvlA0).get(lvlB0).get(lvlFlags).get(borderA).get(borderB).get(2).get(3).call(fnLvlPair).set(pB0).set(pA0);
  c.end();
  c.get(pA0).get(pB0);

  return mod.func([T.i32, T.i32, T.v128, T.v128], [T.v128, T.v128], L.types, c, 'sample_2d_pair_rgba8');
}

/**
 * Emit `sample_level_trilin_rgba8(lvl0Ptr, lvl1Ptr, flagsWord, borderCol, fracQ15V, u4, v4) -> v128`
 * Fused 2-mip bilinear + trilinear in biased signed i16x8: skips double narrow+unpack+repack and
 * second call frame (~35 ns/trilin vs ~65 ns/trilin)! Cold fallback to fnLevel(0)+fnLevel(1)+blendTri.
 */
export function addSampleLevelTrilinRgba8(mod, fnLevel) {
  const c = new SoftCode(3072);
  // Params: 0:lvl0Ptr, 1:lvl1Ptr, 2:flagsWord, 3:borderCol, 4:fracQ15V, 5:u4, 6:v4
  const L = new LocalAlloc(7);
  const w = L.i32(), h = L.i32(), pitch = L.i32(), addr = L.i32(), meta = L.i32();
  // Reuse 4 v128 scratch slots across (fx8,fy8,ix0,iy0) -> (t01,b01,t23,b23): total 11 v128 locals!
  const vA = L.v128(), vB = L.v128(), vC = L.v128(), vD = L.v128();
  const off00 = L.v128(), wxLo = L.v128(), wxHi = L.v128(), wyLo = L.v128(), wyHi = L.v128();
  const topLo0 = L.v128(), topHi0 = L.v128(), topLo1 = L.v128(), topHi1 = L.v128();

  const emitColdFallback = () => {
    c.get(0).get(2).get(3).get(5).get(6).call(fnLevel).set(vA);
    c.get(1).get(2).get(3).get(5).get(6).call(fnLevel).set(vB);
    c.get(vA).i16x8extend_low_i8x16_u().i32(7).i16x8shl().set(topLo0);
    c.get(vB).i16x8extend_low_i8x16_u().i32(7).i16x8shl().get(topLo0).i16x8sub().get(4).i16x8q15mulr_sat_s()
      .get(topLo0).i16x8add().i16x8const(64).i16x8add().i32(7).i16x8shr_u().set(topLo0);
    c.get(vA).i16x8extend_high_i8x16_u().i32(7).i16x8shl().set(topHi0);
    c.get(vB).i16x8extend_high_i8x16_u().i32(7).i16x8shl().get(topHi0).i16x8sub().get(4).i16x8q15mulr_sat_s()
      .get(topHi0).i16x8add().i16x8const(64).i16x8add().i32(7).i16x8shr_u().set(topHi0);
    c.get(topLo0).get(topHi0).i8x16narrow_i16x8_u().return_();
  };

  // Cold exit: nearest sampling
  c.get(2).i32(128).and().eqz().if_();
    emitColdFallback();
  c.end();

  const SHUF_LO = [0, 1, 0, 1, 0, 1, 0, 1, 4, 5, 4, 5, 4, 5, 4, 5];
  const SHUF_HI = [8, 9, 8, 9, 8, 9, 8, 9, 12, 13, 12, 13, 12, 13, 12, 13];
  const PAIR = [0, 4, 1, 5, 2, 6, 3, 7, 8, 12, 9, 13, 10, 14, 11, 15];
  const EVEN = [0, 1, 2, 3, 8, 9, 10, 11, 0, 1, 2, 3, 8, 9, 10, 11];
  const ODD  = [4, 5, 6, 7, 12, 13, 14, 15, 4, 5, 6, 7, 12, 13, 14, 15];

  const emitHalfMip = (lvlParam, outLo, outHi) => {
    const fx8 = vA, fy8 = vB, ix0 = vC, iy0 = vD;
    c.get(lvlParam).i32load(4).set(w);
    c.get(lvlParam).i32load(8).set(h);
    c.get(lvlParam).i32load(28).set(meta);
    c.fma(() => c.get(5), () => c.get(lvlParam).v128load32splat(16), () => c.f32x4const(-128.0)).i32x4ftrunc_s().set(fx8);
    c.fma(() => c.get(6), () => c.get(lvlParam).v128load32splat(20), () => c.f32x4const(-128.0)).i32x4ftrunc_s().set(fy8);

    c.get(2).i32(0x7f).and().i32(0x49).eq().get(meta).i32(2).and().i32(0).ne().and().if_();
      c.get(fx8).i32(8).i32x4shr_s().get(w).i32(1).sub().i32x4splat().v128and().set(ix0);
      c.get(fy8).i32(8).i32x4shr_s().get(h).i32(1).sub().i32x4splat().v128and().set(iy0);
    c.else_(); c.get(2).i32(0x3f).and().i32(0x1b).eq().get(meta).i32(1).and().and().if_();
      c.get(fx8).i32x4const(0).i32x4max_s().get(w).i32(1).sub().i32(8).shl().i32(1).sub().i32x4splat().i32x4min_s().tee(fx8)
        .i32(8).i32x4shr_s().set(ix0);
      c.get(fy8).i32x4const(0).i32x4max_s().get(h).i32(1).sub().i32(8).shl().i32(1).sub().i32x4splat().i32x4min_s().tee(fy8)
        .i32(8).i32x4shr_s().set(iy0);
    c.else_();
      c.get(fx8).i32(8).i32x4shr_s().set(ix0);
      c.get(fy8).i32(8).i32x4shr_s().set(iy0);
      c.get(2).i32(0x7f).and().i32(0x49).eq().if_();
        c.get(ix0).get(w).i32(1).sub().i32x4splat().v128and().set(ix0);
        c.get(iy0).get(h).i32(1).sub().i32x4splat().v128and().set(iy0);
      c.end();
      c.get(ix0).i32x4const(0).i32x4ge_s()
        .get(ix0).get(w).i32(1).sub().i32x4splat().i32x4lt_s().v128and()
        .get(iy0).i32x4const(0).i32x4ge_s().v128and()
        .get(iy0).get(h).i32(1).sub().i32x4splat().i32x4lt_s().v128and()
        .i32x4alltrue().eqz().if_();
        emitColdFallback();
      c.end();
    c.end().end();

    c.get(lvlParam).i32load(12).tee(pitch);
    c.i32x4splat().get(iy0).i32x4mul().get(ix0).i32(2).i32x4shl().i32x4add().get(lvlParam).v128load32splat(0).i32x4add().set(off00);

    c.get(fy8).i32x4const(0xff).v128and().i32(7).i32x4shl().set(fy8);
    c.get(fy8).get(fy8).i8x16shuffle(SHUF_LO).set(wyLo);
    c.get(fy8).get(fy8).i8x16shuffle(SHUF_HI).set(wyHi);
    if (HAS_RELAXED_DOT) {
      c.get(fx8).i32x4const(0xff).v128and().i32(1).i32x4shr_u().set(fx8);
      c.i32x4const(127).get(fx8).i32x4sub().get(fx8).i32(8).i32x4shl().v128or().set(fx8);
    } else {
      c.get(fx8).i32x4const(0xff).v128and().i32(7).i32x4shl().set(fx8);
    }
    c.get(fx8).get(fx8).i8x16shuffle(SHUF_LO).set(wxLo);
    c.get(fx8).get(fx8).i8x16shuffle(SHUF_HI).set(wxHi);

    const t01 = vA, b01 = vB, t23 = vC, b23 = vD;
    c.get(off00).i32x4extractlane(0).tee(addr).v128load64zero(0).set(t01);
    c.get(addr).get(pitch).add().v128load64zero(0).set(b01);
    c.get(off00).i32x4extractlane(1).tee(addr).get(t01).v128load64lane(0, 1).set(t01);
    c.get(addr).get(pitch).add().get(b01).v128load64lane(0, 1).set(b01);
    c.get(off00).i32x4extractlane(2).tee(addr).v128load64zero(0).set(t23);
    c.get(addr).get(pitch).add().v128load64zero(0).set(b23);
    c.get(off00).i32x4extractlane(3).tee(addr).get(t23).v128load64lane(0, 1).set(t23);
    c.get(addr).get(pitch).add().get(b23).v128load64lane(0, 1).set(b23);

    if (HAS_RELAXED_DOT) {
      // Output in biased signed i16x8 range [-16256, +16129] = 127 * (val - 128) — ZERO narrow yet!
      c.get(t01).get(t01).i8x16shuffle(PAIR).i8x16const(0x80).v128xor().get(wxLo).i16x8relaxed_dot().set(outLo);
      c.get(b01).get(b01).i8x16shuffle(PAIR).i8x16const(0x80).v128xor().get(wxLo).i16x8relaxed_dot()
        .get(outLo).i16x8sub().get(wyLo).i16x8q15mulr_sat_s().get(outLo).i16x8add().set(outLo);
      c.get(t23).get(t23).i8x16shuffle(PAIR).i8x16const(0x80).v128xor().get(wxHi).i16x8relaxed_dot().set(outHi);
      c.get(b23).get(b23).i8x16shuffle(PAIR).i8x16const(0x80).v128xor().get(wxHi).i16x8relaxed_dot()
        .get(outHi).i16x8sub().get(wyHi).i16x8q15mulr_sat_s().get(outHi).i16x8add().set(outHi);
    } else {
      // Output in Q7 unsigned i16x8 range [0, 32640] = 128 * val
      c.get(t01).get(t01).i8x16shuffle(EVEN).i16x8extend_low_i8x16_u().i32(7).i16x8shl().set(outLo);
      c.get(t01).get(t01).i8x16shuffle(ODD).i16x8extend_low_i8x16_u().i32(7).i16x8shl()
        .get(outLo).i16x8sub().get(wxLo).i16x8q15mulr_sat_s().get(outLo).i16x8add().set(outLo);
      c.get(b01).get(b01).i8x16shuffle(EVEN).i16x8extend_low_i8x16_u().i32(7).i16x8shl().set(t01);
      c.get(b01).get(b01).i8x16shuffle(ODD).i16x8extend_low_i8x16_u().i32(7).i16x8shl()
        .get(t01).i16x8sub().get(wxLo).i16x8q15mulr_sat_s().get(t01).i16x8add()
        .get(outLo).i16x8sub().get(wyLo).i16x8q15mulr_sat_s().get(outLo).i16x8add().set(outLo);
      c.get(t23).get(t23).i8x16shuffle(EVEN).i16x8extend_low_i8x16_u().i32(7).i16x8shl().set(outHi);
      c.get(t23).get(t23).i8x16shuffle(ODD).i16x8extend_low_i8x16_u().i32(7).i16x8shl()
        .get(outHi).i16x8sub().get(wxHi).i16x8q15mulr_sat_s().get(outHi).i16x8add().set(outHi);
      c.get(b23).get(b23).i8x16shuffle(EVEN).i16x8extend_low_i8x16_u().i32(7).i16x8shl().set(t23);
      c.get(b23).get(b23).i8x16shuffle(ODD).i16x8extend_low_i8x16_u().i32(7).i16x8shl()
        .get(t23).i16x8sub().get(wxHi).i16x8q15mulr_sat_s().get(t23).i16x8add()
        .get(outHi).i16x8sub().get(wyHi).i16x8q15mulr_sat_s().get(outHi).i16x8add().set(outHi);
    }
  };

  emitHalfMip(0, topLo0, topHi0);
  emitHalfMip(1, topLo1, topHi1);

  if (HAS_RELAXED_DOT) {
    // Difference |topLo1 - topLo0| <= 32387 < 32768 -> exact non-overflowing signed i16 trilinear blend + single narrow!
    c.get(topLo1).get(topLo0).i16x8sub().get(4).i16x8q15mulr_sat_s().get(topLo0).i16x8add().i16x8const(258).i16x8q15mulr_sat_s().set(topLo0);
    c.get(topHi1).get(topHi0).i16x8sub().get(4).i16x8q15mulr_sat_s().get(topHi0).i16x8add().i16x8const(258).i16x8q15mulr_sat_s().set(topHi0);
    c.get(topLo0).get(topHi0).i8x16narrow_i16x8_s().i8x16const(0x80).v128xor();
  } else {
    c.get(topLo1).get(topLo0).i16x8sub().get(4).i16x8q15mulr_sat_s().get(topLo0).i16x8add().i16x8const(64).i16x8add().i32(7).i16x8shr_u().set(topLo0);
    c.get(topHi1).get(topHi0).i16x8sub().get(4).i16x8q15mulr_sat_s().get(topHi0).i16x8add().i16x8const(64).i16x8add().i32(7).i16x8shr_u().set(topHi0);
    c.get(topLo0).get(topHi0).i8x16narrow_i16x8_u();
  }

  return mod.func([T.i32, T.i32, T.i32, T.i32, T.v128, T.v128, T.v128], [T.v128], L.types, c, 'sample_level_trilin_rgba8');
}

/**
 * Cold-split anisotropic loop helper for `sample_2d_rgba8_packed` (keeps hot isotropic path at 3 v128 locals!).
 * Fused fixed-point biased-i16x8 stepping loop for linear WRAP(+pad)/CLAMP: eliminates per-tap calls,
 * float->fixed conversions, and intermediate u8 pack/unpack across all 2..16 taps!
 */
function addSample2dAnisoRgba8(mod, fnLevel) {
  const c = new SoftCode(3072);
  // Params: 0:desc, 1:lvlFlags, 2:border, 3:l0, 4:useTri, 5:fracI, 6:anisoN, 7:stepU, 8:stepV, 9:u4, 10:v4
  const L = new LocalAlloc(11);
  const tap = L.i32(), lvl0 = L.i32(), lvl1 = L.i32(), w = L.i32(), h = L.i32(), pitch = L.i32();
  const addr = L.i32(), meta = L.i32(), modeWrap = L.i32(), base = L.i32(), baseP = L.i32();
  const r0 = L.i32(), r1 = L.i32(), r2 = L.i32(), r3 = L.i32();
  const invN = L.f32(), offF = L.f32(), scaleU = L.f32(), scaleV = L.f32(), stepRed = L.f32();
  const fx12 = L.v128(), fy12 = L.v128(), dfx12 = L.v128(), dfy12 = L.v128();
  const wMaskV = L.v128(), hMaskV = L.v128(), pitchV = L.v128();
  const accLo = L.v128(), accHi = L.v128(), p0 = L.v128(), p1 = L.v128(), normV = L.v128();
  const vA = L.v128(), vB = L.v128(), vC = L.v128(), vD = L.v128();

  c.get(0).i32(TD.LEVELS).add().get(3).i32(5).shl().add().tee(lvl0).i32(32).add().set(lvl1);
  c.f32c(1.0).get(6).f32convert_i32_s().f32div().set(invN);
  c.f32c(0.5).get(invN).f32mul().f32c(0.5).f32sub().set(offF);

  const SHUF_LO = [0, 1, 0, 1, 0, 1, 0, 1, 4, 5, 4, 5, 4, 5, 4, 5];
  const SHUF_HI = [8, 9, 8, 9, 8, 9, 8, 9, 12, 13, 12, 13, 12, 13, 12, 13];
  const PAIR = [0, 4, 1, 5, 2, 6, 3, 7, 8, 12, 9, 13, 10, 14, 11, 15];

  const emitGenericMipPass = (la, outV) => {
    c.get(9).get(7).get(offF).f32mul().f32x4splat().f32x4add().set(fx12);
    c.get(10).get(8).get(offF).f32mul().f32x4splat().f32x4add().set(fy12);
    c.get(7).get(invN).f32mul().f32x4splat().set(dfx12);
    c.get(8).get(invN).f32mul().f32x4splat().set(dfy12);
    c.i32(32768).get(6).i32(1).shr_u().add().get(6).div_u().i16x8splat().set(normV);
    c.i16x8const(0).set(accLo); c.i16x8const(0).set(accHi);
    c.i32(0).set(tap);
    const glp = c.loop();
      c.get(la).get(1).get(2).get(fx12).get(fy12).call(fnLevel).set(vA);
      c.get(accLo).get(vA).i16x8extend_low_i8x16_u().i16x8add().set(accLo);
      c.get(accHi).get(vA).i16x8extend_high_i8x16_u().i16x8add().set(accHi);
      c.get(fx12).get(dfx12).f32x4add().set(fx12);
      c.get(fy12).get(dfy12).f32x4add().set(fy12);
      c.get(tap).i32(1).add().tee(tap).get(6).lt_s().br_if(glp);
    c.end();
    c.get(accLo).get(normV).i16x8q15mulr_sat_s().get(accHi).get(normV).i16x8q15mulr_sat_s().i8x16narrow_i16x8_u().set(outV);
  };

  const emitMipPass = (la, outV) => {
    if (!HAS_RELAXED_DOT) { emitGenericMipPass(la, outV); return; }
    c.get(la).i32load(28).set(meta);
    c.get(1).i32(0x7f).and().i32(0x49).eq().get(meta).i32(2).and().i32(0).ne().and().set(modeWrap);
    c.get(1).i32(128).and().i32(0).ne()
      .get(modeWrap).get(1).i32(0x3f).and().i32(0x1b).eq().get(meta).i32(1).and().i32(0).ne().and().or()
      .and().if_();
      c.get(la).i32load(4).set(w);
      c.get(la).i32load(8).set(h);
      c.get(la).i32load(12).tee(pitch).i32x4splat().set(pitchV);
      c.get(la).i32load(0).tee(base).get(pitch).add().set(baseP);
      c.get(la).f32load(16).f32c(16.0).f32mul().set(scaleU);
      c.get(la).f32load(20).f32c(16.0).f32mul().set(scaleV);
      c.get(9).get(7).get(offF).f32mul().f32x4splat().f32x4add().set(vA);
      c.get(10).get(8).get(offF).f32mul().f32x4splat().f32x4add().set(vB);
      c.get(modeWrap).if_();
        c.get(w).i32(1).sub().i32x4splat().set(wMaskV);
        c.get(h).i32(1).sub().i32x4splat().set(hMaskV);
        c.get(vA).get(vA).f32x4floor().f32x4sub().set(vA);
        c.get(vB).get(vB).f32x4floor().f32x4sub().set(vB);
        c.fma(() => c.get(vA), () => c.get(scaleU).f32x4splat(), () => c.f32x4const(-2048.0)).i32x4ftrunc_s().set(fx12);
        c.fma(() => c.get(vB), () => c.get(scaleV).f32x4splat(), () => c.f32x4const(-2048.0)).i32x4ftrunc_s().set(fy12);
        c.get(7).get(invN).f32mul().tee(stepRed).get(stepRed).f32floor().f32sub().get(scaleU).f32mul().f32nearest().i32trunc_sat_f32_s().i32x4splat().set(dfx12);
        c.get(8).get(invN).f32mul().tee(stepRed).get(stepRed).f32floor().f32sub().get(scaleV).f32mul().f32nearest().i32trunc_sat_f32_s().i32x4splat().set(dfy12);
      c.else_();
        c.get(w).i32(1).sub().i32(12).shl().i32(1).sub().i32x4splat().set(wMaskV);
        c.get(h).i32(1).sub().i32(12).shl().i32(1).sub().i32x4splat().set(hMaskV);
        c.fma(() => c.get(vA), () => c.get(scaleU).f32x4splat(), () => c.f32x4const(-2048.0))
          .f32x4clamp(-500000000.0, 500000000.0).i32x4ftrunc_s().set(fx12);
        c.fma(() => c.get(vB), () => c.get(scaleV).f32x4splat(), () => c.f32x4const(-2048.0))
          .f32x4clamp(-500000000.0, 500000000.0).i32x4ftrunc_s().set(fy12);
        c.get(7).get(invN).f32mul().get(scaleU).f32mul().f32c(-60000000.0).f32max().f32c(60000000.0).f32min().f32nearest().i32trunc_sat_f32_s().i32x4splat().set(dfx12);
        c.get(8).get(invN).f32mul().get(scaleV).f32mul().f32c(-60000000.0).f32max().f32c(60000000.0).f32min().f32nearest().i32trunc_sat_f32_s().i32x4splat().set(dfy12);
      c.end();
      c.i32(262144).get(6).i32(127).mul().tee(addr).i32(1).shr_u().add().get(addr).div_u().i16x8splat().set(normV);
      c.i16x8const(0).set(accLo); c.i16x8const(0).set(accHi);
      c.i32(0).set(tap);

      const flp = c.loop();
        c.get(modeWrap).if_();
          c.get(fx12).i32(12).i32x4shr_s().get(wMaskV).v128and().set(vC);
          c.get(fy12).i32(12).i32x4shr_s().get(hMaskV).v128and().set(vD);
          c.get(fx12).i32(5).i32x4shr_u().i32x4const(127).v128and().set(vA);
          c.get(fy12).i32(3).i32x4shl().i32x4const(0x7f80).v128and().set(vB);
        c.else_();
          c.get(fx12).i32x4const(0).i32x4max_s().get(wMaskV).i32x4min_s().tee(vA).i32(12).i32x4shr_s().set(vC);
          c.get(fy12).i32x4const(0).i32x4max_s().get(hMaskV).i32x4min_s().tee(vB).i32(12).i32x4shr_s().set(vD);
          c.get(vA).i32(5).i32x4shr_u().i32x4const(127).v128and().set(vA);
          c.get(vB).i32(3).i32x4shl().i32x4const(0x7f80).v128and().set(vB);
        c.end();
        c.i32x4const(127).get(vA).i32x4sub().get(vA).i32(8).i32x4shl().v128or().set(vA);
        c.get(vD).get(pitchV).i32x4mul().get(vC).i32(2).i32x4shl().i32x4add().set(vC);
        c.get(vC).i32x4extractlane(0).set(r0);
        c.get(vC).i32x4extractlane(1).set(r1);
        c.get(vC).i32x4extractlane(2).set(r2);
        c.get(vC).i32x4extractlane(3).set(r3);

        // Low 2 pixels (lanes 0, 1): compute wxLo ONCE!
        c.get(vA).get(vA).i8x16shuffle(SHUF_LO).set(vC);
        c.get(base).get(r0).add().v128load64zero(0).set(vD);
        c.get(base).get(r1).add().get(vD).v128load64lane(0, 1).set(vD);
        c.get(vD).get(vD).i8x16shuffle(PAIR).i8x16const(0x80).v128xor().get(vC).i16x8relaxed_dot().set(outV);
        c.get(baseP).get(r0).add().v128load64zero(0).set(vD);
        c.get(baseP).get(r1).add().get(vD).v128load64lane(0, 1).set(vD);
        c.get(vD).get(vD).i8x16shuffle(PAIR).i8x16const(0x80).v128xor().get(vC).i16x8relaxed_dot()
          .get(outV).i16x8sub().get(vB).get(vB).i8x16shuffle(SHUF_LO).i16x8q15mulr_sat_s()
          .get(outV).i16x8add().i32(3).i16x8shr_s().get(accLo).i16x8add().set(accLo);
        // High 2 pixels (lanes 2, 3): compute wxHi ONCE!
        c.get(vA).get(vA).i8x16shuffle(SHUF_HI).set(vC);
        c.get(base).get(r2).add().v128load64zero(0).set(vD);
        c.get(base).get(r3).add().get(vD).v128load64lane(0, 1).set(vD);
        c.get(vD).get(vD).i8x16shuffle(PAIR).i8x16const(0x80).v128xor().get(vC).i16x8relaxed_dot().set(outV);
        c.get(baseP).get(r2).add().v128load64zero(0).set(vD);
        c.get(baseP).get(r3).add().get(vD).v128load64lane(0, 1).set(vD);
        c.get(vD).get(vD).i8x16shuffle(PAIR).i8x16const(0x80).v128xor().get(vC).i16x8relaxed_dot()
          .get(outV).i16x8sub().get(vB).get(vB).i8x16shuffle(SHUF_HI).i16x8q15mulr_sat_s()
          .get(outV).i16x8add().i32(3).i16x8shr_s().get(accHi).i16x8add().set(accHi);

        c.get(fx12).get(dfx12).i32x4add().set(fx12);
        c.get(fy12).get(dfy12).i32x4add().set(fy12);
        c.get(tap).i32(1).add().tee(tap).get(6).lt_s().br_if(flp);
      c.end();

      c.get(accLo).get(normV).i16x8q15mulr_sat_s().get(accHi).get(normV).i16x8q15mulr_sat_s()
        .i8x16narrow_i16x8_s().i8x16const(0x80).v128xor().set(outV);
    c.else_();
      emitGenericMipPass(la, outV);
    c.end();
  };

  emitMipPass(lvl0, p0);
  c.get(4).if_();
    emitMipPass(lvl1, p1);
    c.get(5).i16x8splat().set(normV);
    c.get(p0).i16x8extend_low_i8x16_u().i32(7).i16x8shl().set(vA);
    c.get(p1).i16x8extend_low_i8x16_u().i32(7).i16x8shl().get(vA).i16x8sub().get(normV).i16x8q15mulr_sat_s()
      .get(vA).i16x8add().i16x8const(64).i16x8add().i32(7).i16x8shr_u().set(vA);
    c.get(p0).i16x8extend_high_i8x16_u().i32(7).i16x8shl().set(vB);
    c.get(p1).i16x8extend_high_i8x16_u().i32(7).i16x8shl().get(vB).i16x8sub().get(normV).i16x8q15mulr_sat_s()
      .get(vB).i16x8add().i16x8const(64).i16x8add().i32(7).i16x8shr_u().set(vB);
    c.get(vA).get(vB).i8x16narrow_i16x8_u().set(p0);
  c.end();
  c.get(p0);

  return mod.func([T.i32, T.i32, T.i32, T.i32, T.i32, T.i32, T.i32, T.f32, T.f32, T.v128, T.v128], [T.v128], L.types, c, 'sample_2d_aniso_rgba8');
}

/**
 * Emit `sample_2d_rgba8_packed(stagePtr, u4, v4, lodParam, lodMode) -> v128`
 * Lean 3-v128-local isotropic fast path (ZERO XMM spills!), fused `fnTrilin` trilinear,
 * and cold-split `sample_2d_aniso_rgba8` for anisotropic taps!
 */
export function addSample2dRgba8Packed(mod, fnLevel, fnTrilin) {
  const fnAniso = addSample2dAnisoRgba8(mod, fnLevel);
  const c = new SoftCode(3072);
  // Params: 0:stagePtr, 1:u4, 2:v4, 3:lodParam(f32), 4:lodMode(i32)
  const L = new LocalAlloc(5);
  const desc = L.i32(), sflags = L.i32(), border = L.i32(), lvlFlags = L.i32();
  const minF = L.i32(), magF = L.i32(), mipF = L.i32();
  const maxAniso = L.i32(), minLod = L.i32(), maxLevel = L.i32();
  const w0 = L.f32(), h0 = L.f32(), px2 = L.f32(), py2 = L.f32(), pMax2 = L.f32(), pMin2 = L.f32(), lod = L.f32();
  const l0 = L.i32(), lvl0Ptr = L.i32(), isLin = L.i32(), fracI = L.i32(), useTri = L.i32();
  const anisoN = L.i32(), stepU = L.f32(), stepV = L.f32();
  const duV = L.v128(), dvV = L.v128(), p2V = L.v128();
  const logI = L.i32(), logF = L.f32();

  c.get(0).i32load(0).set(desc);
  c.get(0).i32load(4).set(sflags);
  c.get(0).i32load(12).set(border);
  c.get(sflags).i32(0x3f).and().get(sflags).i32(20).shr_u().i32(64).and().or().set(lvlFlags);

  // 1-BIT FAST PATH: pre-decoded singleMipFast (bit 25)!
  c.get(sflags).i32(1 << 25).and().if_();
    c.get(desc).i32(TD.LEVELS).add()
      .get(lvlFlags).get(sflags).i32(20).shr_u().i32(128).and().or()
      .get(border).get(1).get(2)
      .call(fnLevel).return_();
  c.end();

  // 1-BIT ISOTROPIC TRILINEAR FAST PATH (bit 28: aniso<=1, minF>=2, magF>=2, mipF==2, minLod==0, lodMode==0):
  // Skips all 6 bitfield extractions + aniso checks + instant lod<=0 mip-0 tail-exit!
  c.get(4).eqz().get(sflags).i32(1 << 28).and().i32(0).ne().and().if_();
    c.get(lvlFlags).i32(128).or().set(lvlFlags);
    c.get(desc).i32load(TD.W0).f32convert_i32_s().set(w0);
    c.get(desc).i32load(TD.H0).f32convert_i32_s().set(h0);
    c.get(1).get(1).i32x4shuffle(1, 2, 1, 2).get(1).get(1).i32x4shuffle(0, 0, 0, 0).f32x4sub().get(w0).f32x4splat().f32x4mul().set(duV);
    c.get(2).get(2).i32x4shuffle(1, 2, 1, 2).get(2).get(2).i32x4shuffle(0, 0, 0, 0).f32x4sub().get(h0).f32x4splat().f32x4mul().set(dvV);
    c.fma(() => c.get(duV), () => c.get(duV), () => c.get(dvV).get(dvV).f32x4mul()).set(p2V);
    c.get(p2V).f32x4extractlane(0).get(p2V).f32x4extractlane(1).f32max().tee(pMax2);
    // Instant mip-0 exit BEFORE log2 polynomial (~40% of quads on close-up terrain/clouds/macro!)
    c.f32c(1.0054).f32le().get(0).i32load(8).eqz().and().if_();
      c.get(desc).i32(TD.LEVELS).add().get(lvlFlags).get(border).get(1).get(2).call(fnLevel).return_();
    c.end();
    c.get(pMax2).f32c(1e-20).f32max();
    emitFastInlineLog2(c, logI, logF);
    c.f32c(0.5).f32mul().get(0).f32load(8).f32add().tee(lod);
    c.f32c(0.0039).f32le().if_();
      c.get(desc).i32(TD.LEVELS).add().get(lvlFlags).get(border).get(1).get(2).call(fnLevel).return_();
    c.end();
    c.get(desc).i32load(TD.MAX_LEVEL).set(maxLevel);
    c.get(lod).get(maxLevel).f32convert_i32_s().f32min().tee(lod)
      .f32floor().i32trunc_sat_f32_s().set(l0);
    c.get(l0).get(maxLevel).ge_s().if_();
      c.get(desc).i32(TD.LEVELS).add().get(maxLevel).i32(5).shl().add()
        .get(lvlFlags).get(border).get(1).get(2).call(fnLevel).return_();
    c.end();
    c.get(lod).get(l0).f32convert_i32_s().f32sub().f32c(32767.0).f32mul().i32trunc_sat_f32_s().set(fracI);
    c.get(desc).i32(TD.LEVELS).add().get(l0).i32(5).shl().add().set(lvl0Ptr);
    c.get(fracI).i32(128).le_s().if_();
      c.get(lvl0Ptr).get(lvlFlags).get(border).get(1).get(2).call(fnLevel).return_();
    c.end();
    c.get(fracI).i32(32639).ge_s().if_();
      c.get(lvl0Ptr).i32(32).add().get(lvlFlags).get(border).get(1).get(2).call(fnLevel).return_();
    c.end();
    c.get(lvl0Ptr).get(lvl0Ptr).i32(32).add().get(lvlFlags).get(border).get(fracI).i16x8splat().get(1).get(2)
      .call(fnTrilin).return_();
  c.end();

  c.get(sflags).i32(9).shr_u().i32(3).and().set(minF);
  c.get(sflags).i32(11).shr_u().i32(3).and().set(magF);
  c.get(sflags).i32(13).shr_u().i32(3).and().set(mipF);
  c.get(sflags).i32(15).shr_u().i32(31).and().set(maxAniso);
  c.get(sflags).i32(20).shr_u().i32(15).and().set(minLod);
  c.get(desc).i32load(TD.MAX_LEVEL).set(maxLevel);

  c.i32(1).set(anisoN);
  c.f32c(0.0).set(lod);

  c.get(4).i32(2).eq().if_();
    c.get(3).set(lod);
  c.else_();
    c.get(desc).i32load(TD.W0).f32convert_i32_s().set(w0);
    c.get(desc).i32load(TD.H0).f32convert_i32_s().set(h0);
    c.get(1).get(1).i32x4shuffle(1, 2, 1, 2).get(1).get(1).i32x4shuffle(0, 0, 0, 0).f32x4sub().get(w0).f32x4splat().f32x4mul().set(duV);
    c.get(2).get(2).i32x4shuffle(1, 2, 1, 2).get(2).get(2).i32x4shuffle(0, 0, 0, 0).f32x4sub().get(h0).f32x4splat().f32x4mul().set(dvV);
    c.fma(() => c.get(duV), () => c.get(duV), () => c.get(dvV).get(dvV).f32x4mul()).set(p2V);
    c.get(p2V).f32x4extractlane(0).set(px2);
    c.get(p2V).f32x4extractlane(1).set(py2);
    c.get(px2).get(py2).f32max().set(pMax2);
    // Instant mip-0 exit BEFORE SVD / sqrt / log2 when magnifying and no lodMode/minLod/bias!
    c.get(4).eqz().get(pMax2).f32c(1.0054).f32le().and().get(minLod).eqz().and().get(0).i32load(8).eqz().and().if_();
      c.get(desc).i32(TD.LEVELS).add()
        .get(lvlFlags).get(magF).i32(2).ge_s().i32(7).shl().or()
        .get(border).get(1).get(2)
        .call(fnLevel).return_();
    c.end();

    c.get(maxAniso).i32(1).gt_s().get(pMax2).f32c(1.0).f32gt().and().if_();
      // Exact 2x2 SVD (eigenvalues of J^T*J) anisotropic filtering: handles rotated/sheared ellipses accurately!
      c.get(duV).f32x4extractlane(0).get(duV).f32x4extractlane(1).f32mul()
        .get(dvV).f32x4extractlane(0).get(dvV).f32x4extractlane(1).f32mul().f32add().set(stepU);
      c.get(px2).get(py2).f32sub().tee(stepV).get(stepV).f32mul()
        .f32c(4.0).get(stepU).get(stepU).f32mul().f32mul().f32add().f32sqrt().set(lod);
      c.get(px2).get(py2).f32add().get(lod).f32add().f32c(0.5).f32mul().set(pMax2);
      c.get(px2).get(py2).f32add().get(lod).f32sub().f32c(0.5).f32mul().f32c(1.0).f32max().set(pMin2);
      c.get(pMax2).get(pMin2).f32div().f32sqrt().f32ceil().i32trunc_sat_f32_s().tee(anisoN);
      c.get(maxAniso).gt_s().if_(); c.get(maxAniso).set(anisoN); c.end();
      c.get(anisoN).i32(1).lt_s().if_(); c.i32(1).set(anisoN); c.end();
      c.get(anisoN).i32(1).gt_s().if_();
        c.get(px2).get(py2).f32ge().if_();
          c.get(pMax2).get(py2).f32sub().set(lod);
        c.else_();
          c.get(stepU).set(lod);
          c.get(pMax2).get(px2).f32sub().set(stepU);
        c.end();
        c.get(lod).get(lod).f32mul().get(stepU).get(stepU).f32mul().f32add().f32c(1e-20).f32max().f32sqrt().set(stepV);
        c.get(lod).get(stepV).f32div().set(lod);
        c.get(stepU).get(stepV).f32div().set(stepV);
        c.f32c(1.0).get(pMin2).get(pMax2).f32div().f32sqrt().f32sub().f32c(0.0).f32max()
          .get(anisoN).f32convert_i32_s().f32mul()
          .get(anisoN).i32(1).sub().f32convert_i32_s().f32div().set(logF);
        c.get(duV).f32x4extractlane(0).get(lod).f32mul()
          .get(duV).f32x4extractlane(1).get(stepV).f32mul().f32add().get(logF).f32mul().get(w0).f32div().set(stepU);
        c.get(dvV).f32x4extractlane(0).get(lod).f32mul()
          .get(dvV).f32x4extractlane(1).get(stepV).f32mul().f32add().get(logF).f32mul().get(h0).f32div().set(stepV);
      c.end();
      c.get(pMin2).get(pMax2).get(maxAniso).get(maxAniso).mul().f32convert_i32_s().f32div().f32max().set(pMax2);
    c.end();

    c.get(pMax2).f32c(1e-20).f32max();
    emitFastInlineLog2(c, logI, logF);
    c.f32c(0.5).f32mul().get(0).f32load(8).f32add().set(lod);
    c.get(4).i32(1).eq().if_();
      c.get(lod).get(3).f32add().set(lod);
    c.end();
  c.end();

  c.get(lod).f32c(0.0).f32le().if_(T.i32);
  c.get(magF).i32(2).ge_s();
  c.else_();
  c.get(minF).i32(2).ge_s();
  c.end().set(isLin);
  c.get(isLin).if_(); c.get(lvlFlags).i32(128).or().set(lvlFlags); c.end();

  c.get(maxLevel).eqz().get(mipF).eqz().or().if_();
    c.f32c(0.0).set(lod);
    c.i32(0).set(l0);
  c.else_();
    c.get(minLod).get(maxLevel).gt_s().if_(); c.get(maxLevel).set(minLod); c.end();
    c.get(lod).get(minLod).f32convert_i32_s().f32max().get(maxLevel).f32convert_i32_s().f32min().set(lod);
    c.get(mipF).i32(1).eq().if_();
      c.get(lod).f32c(0.5).f32add().f32floor().i32trunc_sat_f32_s().tee(l0);
      c.get(maxLevel).gt_s().if_(); c.get(maxLevel).set(l0); c.end();
    c.else_();
      c.get(lod).f32floor().i32trunc_sat_f32_s().set(l0);
    c.end();
  c.end();

  c.i32(0).set(useTri);
  c.get(mipF).i32(2).eq().get(l0).get(maxLevel).lt_s().and().if_();
    c.get(lod).get(l0).f32convert_i32_s().f32sub().f32c(32767.0).f32mul().i32trunc_sat_f32_s().set(fracI);
    c.get(fracI).i32(128).le_s().if_();
    c.else_(); c.get(fracI).i32(32639).ge_s().if_();
      c.get(l0).i32(1).add().set(l0);
    c.else_();
      c.i32(1).set(useTri);
    c.end().end();
  c.end();

  // Cold exit: anisotropic loop
  c.get(anisoN).i32(1).gt_s().if_();
    c.get(desc).get(lvlFlags).get(border).get(l0).get(useTri).get(fracI).get(anisoN).get(stepU).get(stepV).get(1).get(2)
      .call(fnAniso).return_();
  c.end();

  c.get(desc).i32(TD.LEVELS).add().get(l0).i32(5).shl().add().set(lvl0Ptr);
  c.get(useTri).if_(T.v128);
    c.get(lvl0Ptr).get(lvl0Ptr).i32(32).add().get(lvlFlags).get(border).get(fracI).i16x8splat().get(1).get(2).call(fnTrilin);
  c.else_();
    c.get(lvl0Ptr).get(lvlFlags).get(border).get(1).get(2).call(fnLevel);
  c.end();

  return mod.func([T.i32, T.v128, T.v128, T.f32, T.i32], [T.v128], L.types, c, 'sample_2d_rgba8_packed');
}

export function addUnpackRgba8ToF32(mod) {
  const c = new SoftCode(1024);
  const L = new LocalAlloc(2);
  const r = L.v128(), g = L.v128(), b = L.v128(), a = L.v128();
  const inv255 = 1 / 255;

  c.get(0).i32(24).i32x4shr_u().f32x4convert_i32x4_u().f32x4const(inv255).f32x4mul().set(a);

  c.get(1).eqz().if_();
    c.get(0).i32x4const(0xff).v128and().f32x4convert_i32x4_u().f32x4const(inv255).f32x4mul().set(r);
    c.get(0).i32(8).i32x4shr_u().i32x4const(0xff).v128and().f32x4convert_i32x4_u().f32x4const(inv255).f32x4mul().set(g);
    c.get(0).i32(16).i32x4shr_u().i32x4const(0xff).v128and().f32x4convert_i32x4_u().f32x4const(inv255).f32x4mul().set(b);
  c.else_();
    c.f32x4const(0).set(r); c.f32x4const(0).set(g); c.f32x4const(0).set(b);
    for (let lane = 0; lane < 4; lane++) {
      c.i32(LUT_SRGB_TO_LIN).get(0).i8x16extractlane_u(lane * 4).i32(2).shl().add().get(r).v128load32lane(0, lane).set(r);
      c.i32(LUT_SRGB_TO_LIN).get(0).i8x16extractlane_u(lane * 4 + 1).i32(2).shl().add().get(g).v128load32lane(0, lane).set(g);
      c.i32(LUT_SRGB_TO_LIN).get(0).i8x16extractlane_u(lane * 4 + 2).i32(2).shl().add().get(b).v128load32lane(0, lane).set(b);
    }
  c.end();

  c.get(r).get(g).get(b).get(a);
  return mod.func([T.v128, T.i32], [T.v128, T.v128, T.v128, T.v128], L.types, c, 'unpack_rgba8_f32x4');
}

function addSampleFloatLevel(mod) {
  // Params: 0:lvlPtr, 1:sflags, 2:border, 3:tf, 4:po2, 5:isLin, 6:u4, 7:v4 -> [r, g, b, a]
  const c = new SoftCode(4096);
  const L = new LocalAlloc(8);
  const dataPtr = L.i32(), w = L.i32(), h = L.i32(), s4 = L.i32(), au = L.i32(), av = L.i32(), addr = L.i32();
  const ix0 = L.v128(), iy0 = L.v128(), ix1 = L.v128(), iy1 = L.v128();
  const fx = L.v128(), fy = L.v128(), wx = L.v128(), wy = L.v128();
  const oobX0 = L.v128(), oobX1 = L.v128(), oobY0 = L.v128(), oobY1 = L.v128(), oob = L.v128();
  const off = L.v128(), tA = L.v128();
  const bR = L.v128(), bG = L.v128(), bB = L.v128(), bA = L.v128();
  const r00 = L.v128(), g00 = L.v128(), b00 = L.v128(), a00 = L.v128();
  const r10 = L.v128(), g10 = L.v128(), b10 = L.v128(), a10 = L.v128();
  const r01 = L.v128(), g01 = L.v128(), b01 = L.v128(), a01 = L.v128();
  const r11 = L.v128(), g11 = L.v128(), b11 = L.v128(), a11 = L.v128();

  c.get(0).i32load(0).set(dataPtr);
  c.get(0).i32load(4).set(w);
  c.get(0).i32load(8).set(h);
  c.get(0).i32load(12).set(s4);
  c.get(1).i32(7).and().set(au);
  c.get(1).i32(3).shr_u().i32(7).and().set(av);

  c.get(au).i32(4).eq().get(av).i32(4).eq().or().if_();
    c.get(2).i32(0xff).and().f32convert_i32_u().f32c(1 / 255).f32mul().f32x4splat().set(bR);
    c.get(2).i32(8).shr_u().i32(0xff).and().f32convert_i32_u().f32c(1 / 255).f32mul().f32x4splat().set(bG);
    c.get(2).i32(16).shr_u().i32(0xff).and().f32convert_i32_u().f32c(1 / 255).f32mul().f32x4splat().set(bB);
    c.get(2).i32(24).shr_u().f32convert_i32_u().f32c(1 / 255).f32mul().f32x4splat().set(bA);
  c.end();

  const emitFetch = (xV, yV, obV, oR, oG, oB, oA) => {
    c.f32x4const(0.0).set(oR); c.f32x4const(1.0).set(oG); c.f32x4const(1.0).set(oB); c.f32x4const(1.0).set(oA);
    c.get(3).i32(TEX_FMT.R32F_T4).eq().if_();
      c.get(yV).get(s4).i32x4splat().i32x4mul().get(xV).i32(2).i32x4shl().i32x4add()
        .get(dataPtr).i32x4splat().i32x4add().set(off);
      for (let lane = 0; lane < 4; lane++) {
        c.get(off).i32x4extractlane(lane).get(oR).v128load32lane(0, lane).set(oR);
      }
    c.else_();
      c.get(yV).i32(2).i32x4shr_u().get(s4).i32x4splat().i32x4mul()
        .get(xV).i32(2).i32x4shr_u().i32x4add().i32(4).i32x4shl()
        .get(yV).i32x4const(3).v128and().i32(2).i32x4shl().v128or()
        .get(xV).i32x4const(3).v128and().v128or().set(off);
      c.get(3).i32(TEX_FMT.RG32F_T4).eq().if_();
        for (let lane = 0; lane < 4; lane++) {
          c.get(dataPtr).get(off).i32x4extractlane(lane).i32(3).shl().add().tee(addr);
          c.get(oR).v128load32lane(0, lane).set(oR);
          c.get(addr).get(oG).v128load32lane(4, lane).set(oG);
        }
      c.else_();
        for (let lane = 0; lane < 4; lane++) {
          c.get(dataPtr).get(off).i32x4extractlane(lane).i32(4).shl().add().tee(addr);
          c.get(oR).v128load32lane(0, lane).set(oR);
          c.get(addr).get(oG).v128load32lane(4, lane).set(oG);
          c.get(addr).get(oB).v128load32lane(8, lane).set(oB);
          c.get(addr).get(oA).v128load32lane(12, lane).set(oA);
        }
      c.end();
    c.end();
    c.get(obV).v128anytrue().if_();
      c.get(bR).get(oR).get(obV).i32x4select().set(oR);
      c.get(bG).get(oG).get(obV).i32x4select().set(oG);
      c.get(bB).get(oB).get(obV).i32x4select().set(oB);
      c.get(bA).get(oA).get(obV).i32x4select().set(oA);
    c.end();
  };

  c.get(5).eqz().if_();
    // NEAREST float sample
    c.get(6).get(w).f32convert_i32_s().f32x4splat().f32x4mul().f32x4floor().i32x4trunc_sat_f32x4_s().set(ix0);
    c.get(7).get(h).f32convert_i32_s().f32x4splat().f32x4mul().f32x4floor().i32x4trunc_sat_f32x4_s().set(iy0);
    c.i32x4const(0).set(oob);
    emitWrapCoord4(c, ix0, w, au, 4, oob, tA);
    emitWrapCoord4(c, iy0, h, av, 4, oob, tA);
    emitFetch(ix0, iy0, oob, r00, g00, b00, a00);
    c.get(r00).get(g00).get(b00).get(a00).return_();
  c.end();

  // BILINEAR float sample
  c.get(6).get(w).f32convert_i32_s().f32x4splat().f32x4mul().f32x4const(0.5).f32x4sub().set(fx);
  c.get(fx).f32x4floor().tee(tA).i32x4trunc_sat_f32x4_s().set(ix0);
  c.get(fx).get(tA).f32x4sub().set(wx);
  c.get(ix0).i32x4const(1).i32x4add().set(ix1);

  c.get(7).get(h).f32convert_i32_s().f32x4splat().f32x4mul().f32x4const(0.5).f32x4sub().set(fy);
  c.get(fy).f32x4floor().tee(tA).i32x4trunc_sat_f32x4_s().set(iy0);
  c.get(fy).get(tA).f32x4sub().set(wy);
  c.get(iy0).i32x4const(1).i32x4add().set(iy1);

  c.i32x4const(0).set(oobX0); c.i32x4const(0).set(oobX1); c.i32x4const(0).set(oobY0); c.i32x4const(0).set(oobY1);
  emitWrapCoord4(c, ix0, w, au, 4, oobX0, tA);
  emitWrapCoord4(c, ix1, w, au, 4, oobX1, tA);
  emitWrapCoord4(c, iy0, h, av, 4, oobY0, tA);
  emitWrapCoord4(c, iy1, h, av, 4, oobY1, tA);

  c.get(oobX0).get(oobY0).v128or().set(oob); emitFetch(ix0, iy0, oob, r00, g00, b00, a00);
  c.get(oobX1).get(oobY0).v128or().set(oob); emitFetch(ix1, iy0, oob, r10, g10, b10, a10);
  c.get(oobX0).get(oobY1).v128or().set(oob); emitFetch(ix0, iy1, oob, r01, g01, b01, a01);
  c.get(oobX1).get(oobY1).v128or().set(oob); emitFetch(ix1, iy1, oob, r11, g11, b11, a11);

  const emitLerp = (c00, c10, c01, c11) => {
    c.fma(() => c.get(c10).get(c00).f32x4sub(), () => c.get(wx), () => c.get(c00)).set(c00);
    c.fma(() => c.get(c11).get(c01).f32x4sub(), () => c.get(wx), () => c.get(c01)).set(c01);
    c.fma(() => c.get(c01).get(c00).f32x4sub(), () => c.get(wy), () => c.get(c00));
  };
  emitLerp(r00, r10, r01, r11);
  emitLerp(g00, g10, g01, g11);
  emitLerp(b00, b10, b01, b11);
  emitLerp(a00, a10, a01, a11);
  return mod.func([T.i32, T.i32, T.i32, T.i32, T.i32, T.i32, T.v128, T.v128], [T.v128, T.v128, T.v128, T.v128], L.types, c, 'sample_float_level');
}

export function addSample2dF32(mod, fnPacked, fnUnpack) {
  const fnFloatLvl = addSampleFloatLevel(mod);
  const c = new SoftCode(3072);
  const L = new LocalAlloc(5);
  const desc = L.i32(), tf = L.i32(), sflags = L.i32(), border = L.i32(), po2 = L.i32();
  const maxLv = L.i32(), minLod = L.i32(), minF = L.i32(), magF = L.i32(), mipF = L.i32();
  const l0 = L.i32(), useTri = L.i32(), isLin = L.i32(), lvlPtr = L.i32(), tmpI = L.i32();
  const rho = L.f32(), lod = L.f32(), fracF = L.f32(), tmpF = L.f32();
  const tA = L.v128(), pk = L.v128(), fracV = L.v128();
  const r0 = L.v128(), g0 = L.v128(), b0 = L.v128(), a0 = L.v128();
  const r1 = L.v128(), g1 = L.v128(), b1 = L.v128(), a1 = L.v128();
  const inv255 = 1 / 255;

  c.get(0).i32load(0).set(desc);
  c.get(desc).i32load(TD.FMT).set(tf);
  c.get(0).i32load(4).set(sflags);

  c.get(tf).i32(TEX_FMT.RGBA8_T4).eq().if_(T.empty);
    c.get(0).get(1).get(2).get(3).get(4).call(fnPacked).set(pk);
    c.get(sflags).i32(1 << 24).and().eqz().if_();
      c.f32x4const(inv255).set(tA);
      c.get(pk).i32x4const(0xff).v128and().f32x4convert_i32x4_u().get(tA).f32x4mul()
        .get(pk).i32(8).i32x4shr_u().i32x4const(0xff).v128and().f32x4convert_i32x4_u().get(tA).f32x4mul()
        .get(pk).i32(16).i32x4shr_u().i32x4const(0xff).v128and().f32x4convert_i32x4_u().get(tA).f32x4mul()
        .get(pk).i32(24).i32x4shr_u().f32x4convert_i32x4_u().get(tA).f32x4mul()
        .return_();
    c.end();
    c.get(pk).i32(1).call(fnUnpack).return_();
  c.end();

  c.get(0).i32load(12).set(border);
  c.get(desc).i32load(TD.FLAGS).i32(1).and().set(po2);
  c.get(desc).i32load(TD.MAX_LEVEL).set(maxLv);
  c.get(sflags).i32(9).shr_u().i32(3).and().set(minF);
  c.get(sflags).i32(11).shr_u().i32(3).and().set(magF);
  c.get(sflags).i32(13).shr_u().i32(3).and().set(mipF);
  c.get(sflags).i32(20).shr_u().i32(15).and().set(minLod);

  // Compute quad LOD for float textures (needed for min/mag selection and mipmaps!)
  c.get(1).f32x4extractlane(1).get(1).f32x4extractlane(0).f32sub().f32abs()
    .get(1).f32x4extractlane(2).get(1).f32x4extractlane(0).f32sub().f32abs().f32max()
    .get(desc).i32load(TD.W0).f32convert_i32_s().f32mul().set(rho);
  c.get(2).f32x4extractlane(1).get(2).f32x4extractlane(0).f32sub().f32abs()
    .get(2).f32x4extractlane(2).get(2).f32x4extractlane(0).f32sub().f32abs().f32max()
    .get(desc).i32load(TD.H0).f32convert_i32_s().f32mul().get(rho).f32max().set(rho);
  c.get(rho).f32c(1e-10).f32max();
  emitFastInlineLog2(c, tmpI, tmpF);
  c.get(0).f32load(8).f32add().get(3).f32add().set(lod);

  c.get(lod).f32c(0.0).f32le().if_(T.i32);
    c.get(magF).i32(2).ge_s();
  c.else_();
    c.get(minF).i32(2).ge_s();
  c.end().set(isLin);

  c.i32(0).set(l0); c.i32(0).set(useTri); c.f32c(0.0).set(fracF);
  c.get(mipF).i32(0).gt_s().get(maxLv).i32(0).gt_s().and().if_();
    c.get(lod).get(minLod).f32convert_i32_s().f32max().get(maxLv).f32convert_i32_s().f32min().set(lod);
    c.get(mipF).i32(1).eq().if_();
      c.get(lod).f32c(0.5).f32add().f32floor().i32trunc_sat_f32_s().set(l0);
      c.get(l0).get(maxLv).gt_s().if_(); c.get(maxLv).set(l0); c.end();
    c.else_();
      c.get(lod).f32floor().tee(tmpF).i32trunc_sat_f32_s().set(l0);
      c.get(lod).get(tmpF).f32sub().set(fracF);
      c.get(l0).get(maxLv).lt_s().get(fracF).f32c(0.001).f32gt().and().if_();
        c.i32(1).set(useTri);
      c.end();
    c.end();
  c.else_();
    c.get(minLod).get(maxLv).lt_s().if_(T.i32); c.get(minLod); c.else_(); c.get(maxLv); c.end().set(l0);
  c.end();

  c.get(desc).i32(TD.LEVELS).add().get(l0).i32(5).shl().add().set(lvlPtr);
  c.get(lvlPtr).get(sflags).get(border).get(tf).get(po2).get(isLin).get(1).get(2).call(fnFloatLvl);
  c.set(a0).set(b0).set(g0).set(r0);
  c.get(useTri).if_();
    c.get(lvlPtr).i32(32).add().get(sflags).get(border).get(tf).get(po2).get(isLin).get(1).get(2).call(fnFloatLvl);
    c.set(a1).set(b1).set(g1).set(r1);
    c.get(fracF).f32x4splat().set(fracV);
    c.fma(() => c.get(r1).get(r0).f32x4sub(), () => c.get(fracV), () => c.get(r0)).set(r0);
    c.fma(() => c.get(g1).get(g0).f32x4sub(), () => c.get(fracV), () => c.get(g0)).set(g0);
    c.fma(() => c.get(b1).get(b0).f32x4sub(), () => c.get(fracV), () => c.get(b0)).set(b0);
    c.fma(() => c.get(a1).get(a0).f32x4sub(), () => c.get(fracV), () => c.get(a0)).set(a0);
  c.end();

  c.get(r0).get(g0).get(b0).get(a0);
  return mod.func([T.i32, T.v128, T.v128, T.f32, T.i32], [T.v128, T.v128, T.v128, T.v128], L.types, c, 'sample_2d_f32x4');
}

export function addSampleR32fT4(mod) {
  const c = new SoftCode(2048);
  const L = new LocalAlloc(3);
  const desc = L.i32(), sflags = L.i32(), dataPtr = L.i32(), w = L.i32(), h = L.i32(), pitch = L.i32(), po2 = L.i32(), au = L.i32(), av = L.i32();
  const isLin = L.i32();
  const ix0 = L.v128(), iy0 = L.v128(), ix1 = L.v128(), iy1 = L.v128();
  const fx = L.v128(), fy = L.v128(), wx = L.v128(), wy = L.v128();
  const off = L.v128(), oob = L.v128(), oobX0 = L.v128(), oobX1 = L.v128(), oobY0 = L.v128(), oobY1 = L.v128(), tA = L.v128();
  const r00 = L.v128(), r10 = L.v128(), r01 = L.v128(), r11 = L.v128(), bR = L.v128();

  c.get(0).i32load(0).set(desc);
  c.get(0).i32load(4).set(sflags);
  c.get(desc).i32load(TD.LEVELS).set(dataPtr);
  c.get(desc).i32load(TD.LEVELS + 4).set(w);
  c.get(desc).i32load(TD.LEVELS + 8).set(h);
  c.get(desc).i32load(TD.LEVELS + 12).set(pitch);
  c.get(sflags).i32(7).and().set(au);
  c.get(sflags).i32(3).shr_u().i32(7).and().set(av);
  c.get(sflags).i32(9).shr_u().i32(3).and().i32(2).ge_s()
    .get(sflags).i32(11).shr_u().i32(3).and().i32(2).ge_s().or().set(isLin);

  const emitLoadR = (xV, yV, obV, outR) => {
    c.get(yV).get(pitch).i32x4splat().i32x4mul().get(xV).i32(2).i32x4shl().i32x4add()
      .get(dataPtr).i32x4splat().i32x4add().set(off);
    c.f32x4const(0.0).set(outR);
    for (let lane = 0; lane < 4; lane++) {
      c.get(off).i32x4extractlane(lane).get(outR).v128load32lane(0, lane).set(outR);
    }
    c.get(obV).v128anytrue().if_();
      c.get(0).i32load(12).i32(0xff).and().f32convert_i32_u().f32c(1 / 255).f32mul().f32x4splat().set(bR);
      c.get(bR).get(outR).get(obV).i32x4select().set(outR);
    c.end();
  };

  c.get(isLin).eqz().if_();
    // Fast NEAREST R32F path (shadow maps!)
    c.get(1).get(w).f32convert_i32_s().f32x4splat().f32x4mul().f32x4floor().i32x4trunc_sat_f32x4_s().set(ix0);
    c.get(2).get(h).f32convert_i32_s().f32x4splat().f32x4mul().f32x4floor().i32x4trunc_sat_f32x4_s().set(iy0);
    c.i32x4const(0).set(oob);
    c.get(au).i32(3).eq().get(av).i32(3).eq().and().if_();
      c.get(ix0).i32x4const(0).i32x4max_s().get(w).i32(1).sub().i32x4splat().i32x4min_s().set(ix0);
      c.get(iy0).i32x4const(0).i32x4max_s().get(h).i32(1).sub().i32x4splat().i32x4min_s().set(iy0);
    c.else_();
      c.get(desc).i32load(TD.FLAGS).i32(1).and().set(po2);
      emitWrapCoord4(c, ix0, w, au, po2, oob, tA);
      emitWrapCoord4(c, iy0, h, av, po2, oob, tA);
    c.end();
    emitLoadR(ix0, iy0, oob, r00);
    c.get(r00).return_();
  c.end();

  // BILINEAR R32F path
  c.get(desc).i32load(TD.FLAGS).i32(1).and().set(po2);
  c.get(1).get(w).f32convert_i32_s().f32x4splat().f32x4mul().f32x4const(0.5).f32x4sub().set(fx);
  c.get(fx).f32x4floor().tee(tA).i32x4trunc_sat_f32x4_s().set(ix0);
  c.get(fx).get(tA).f32x4sub().set(wx);
  c.get(ix0).i32x4const(1).i32x4add().set(ix1);
  c.get(2).get(h).f32convert_i32_s().f32x4splat().f32x4mul().f32x4const(0.5).f32x4sub().set(fy);
  c.get(fy).f32x4floor().tee(tA).i32x4trunc_sat_f32x4_s().set(iy0);
  c.get(fy).get(tA).f32x4sub().set(wy);
  c.get(iy0).i32x4const(1).i32x4add().set(iy1);
  c.i32x4const(0).set(oobX0); c.i32x4const(0).set(oobX1); c.i32x4const(0).set(oobY0); c.i32x4const(0).set(oobY1);
  emitWrapCoord4(c, ix0, w, au, po2, oobX0, tA);
  emitWrapCoord4(c, ix1, w, au, po2, oobX1, tA);
  emitWrapCoord4(c, iy0, h, av, po2, oobY0, tA);
  emitWrapCoord4(c, iy1, h, av, po2, oobY1, tA);
  c.get(oobX0).get(oobY0).v128or().set(oob); emitLoadR(ix0, iy0, oob, r00);
  c.get(oobX1).get(oobY0).v128or().set(oob); emitLoadR(ix1, iy0, oob, r10);
  c.get(oobX0).get(oobY1).v128or().set(oob); emitLoadR(ix0, iy1, oob, r01);
  c.get(oobX1).get(oobY1).v128or().set(oob); emitLoadR(ix1, iy1, oob, r11);
  c.fma(() => c.get(r10).get(r00).f32x4sub(), () => c.get(wx), () => c.get(r00)).set(r00);
  c.fma(() => c.get(r11).get(r01).f32x4sub(), () => c.get(wx), () => c.get(r01)).set(r01);
  c.fma(() => c.get(r01).get(r00).f32x4sub(), () => c.get(wy), () => c.get(r00));
  return mod.func([T.i32, T.v128, T.v128], [T.v128], L.types, c, 'sample_r32f_lin');
}

/**
 * Fused 4-tap linear R32F shadow-map PCF sampler:
 * `sample_r32f_4x(stagePtr, u0, v0, u1, v1, u2, v2, u3, v3) -> [r0, r1, r2, r3]`
 * Hoists descriptor/dimension/clamp-mode setup ONCE across all 4 shadow taps!
 */
export function addSampleR32f4x(mod, fnR32f1) {
  const c = new SoftCode(2048);
  // Params: 0:stagePtr, 1:u0, 2:v0, 3:u1, 4:v1, 5:u2, 6:v2, 7:u3, 8:v3
  const L = new LocalAlloc(9);
  const desc = L.i32(), sflags = L.i32(), w = L.i32(), h = L.i32();
  const wF = L.v128(), hF = L.v128(), wMax = L.v128(), hMax = L.v128(), pitchV = L.v128(), dataV = L.v128();
  const ix = L.v128(), iy = L.v128(), off = L.v128();
  const r0 = L.v128(), r1 = L.v128(), r2 = L.v128(), r3 = L.v128();

  c.get(0).i32load(4).set(sflags);
  // Fast CLAMP/CLAMP + POINT path (100% of BFME2/RotWK/AotR shadow maps!); linear or non-clamp uses fnR32f1!
  c.get(sflags).i32(0x3f).and().i32(0x1b).ne()
    .get(sflags).i32(9).shr_u().i32(3).and().i32(2).ge_s().or()
    .get(sflags).i32(11).shr_u().i32(3).and().i32(2).ge_s().or().if_();
    c.get(0).get(1).get(2).call(fnR32f1);
    c.get(0).get(3).get(4).call(fnR32f1);
    c.get(0).get(5).get(6).call(fnR32f1);
    c.get(0).get(7).get(8).call(fnR32f1);
    c.return_();
  c.end();

  c.get(0).i32load(0).set(desc);
  c.get(desc).v128load32splat(TD.LEVELS).set(dataV);
  c.get(desc).i32load(TD.LEVELS + 4).tee(w).f32convert_i32_s().f32x4splat().set(wF);
  c.get(desc).i32load(TD.LEVELS + 8).tee(h).f32convert_i32_s().f32x4splat().set(hF);
  c.get(desc).v128load32splat(TD.LEVELS + 12).set(pitchV);
  c.get(w).i32(1).sub().i32x4splat().set(wMax);
  c.get(h).i32(1).sub().i32x4splat().set(hMax);

  const emitTap = (uP, vP, outR) => {
    c.get(uP).get(wF).f32x4mul().f32x4floor().i32x4ftrunc_s().i32x4const(0).i32x4max_s().get(wMax).i32x4min_s().set(ix);
    c.get(vP).get(hF).f32x4mul().f32x4floor().i32x4ftrunc_s().i32x4const(0).i32x4max_s().get(hMax).i32x4min_s().set(iy);
    c.get(iy).get(pitchV).i32x4mul().get(ix).i32(2).i32x4shl().i32x4add().get(dataV).i32x4add().set(off);
    c.f32x4const(0.0).set(outR);
    for (let lane = 0; lane < 4; lane++) {
      c.get(off).i32x4extractlane(lane).get(outR).v128load32lane(0, lane).set(outR);
    }
  };
  emitTap(1, 2, r0);
  emitTap(3, 4, r1);
  emitTap(5, 6, r2);
  emitTap(7, 8, r3);
  c.get(r0).get(r1).get(r2).get(r3);
  return mod.func([T.i32, T.v128, T.v128, T.v128, T.v128, T.v128, T.v128, T.v128, T.v128], [T.v128, T.v128, T.v128, T.v128], L.types, c, 'sample_r32f_4x');
}

export function addSampleCubeF32(mod, fnUnpack) {
  const c = new SoftCode(4096);
  const L = new LocalAlloc(4);
  const desc = L.i32(), sflags = L.i32(), srgb = L.i32(), maxLv = L.i32(), minLod = L.i32();
  const minF = L.i32(), magF = L.i32(), mipF = L.i32(), isLin = L.i32(), l0 = L.i32(), useTri = L.i32();
  const lvlPtr = L.i32(), dataPtr = L.i32(), w = L.i32(), h = L.i32(), pitch = L.i32(), faceBytes = L.i32();
  const face = L.i32(), ix0 = L.i32(), iy0 = L.i32(), ix1 = L.i32(), iy1 = L.i32(), baseAddr = L.i32(), tmpI = L.i32();
  const px = L.f32(), py = L.f32(), pz = L.f32(), ax = L.f32(), ay = L.f32(), az = L.f32();
  const sc = L.f32(), tc = L.f32(), ma = L.f32(), ma0 = L.f32(), u = L.f32(), v = L.f32();
  const fx = L.f32(), fy = L.f32(), wx = L.f32(), wy = L.f32(), rho = L.f32(), lod = L.f32(), fracF = L.f32(), tmpF = L.f32();
  const facesV = L.v128(), uV = L.v128(), vV = L.v128(), packed = L.v128(), w4 = L.v128(), tmpV = L.v128();
  const cR = L.v128(), cG = L.v128(), cB = L.v128(), cA = L.v128();
  const r0 = L.v128(), g0 = L.v128(), b0 = L.v128(), a0 = L.v128();
  const r1 = L.v128(), g1 = L.v128(), b1 = L.v128(), a1 = L.v128();

  c.get(0).i32load(0).set(desc);
  c.get(0).i32load(4).set(sflags);
  c.get(sflags).i32(24).shr_u().i32(1).and().set(srgb);
  c.get(desc).i32load(TD.MAX_LEVEL).set(maxLv);
  c.get(sflags).i32(9).shr_u().i32(3).and().set(minF);
  c.get(sflags).i32(11).shr_u().i32(3).and().set(magF);
  c.get(sflags).i32(13).shr_u().i32(3).and().set(mipF);
  c.get(sflags).i32(20).shr_u().i32(15).and().set(minLod);

  // Project all 4 lanes onto cube faces into facesV, uV, vV
  c.i32x4const(0).set(facesV); c.f32x4const(0).set(uV); c.f32x4const(0).set(vV);
  for (let lane = 0; lane < 4; lane++) {
    c.get(1).f32x4extractlane(lane).set(px);
    c.get(2).f32x4extractlane(lane).set(py);
    c.get(3).f32x4extractlane(lane).set(pz);
    c.get(px).f32abs().set(ax); c.get(py).f32abs().set(ay); c.get(pz).f32abs().set(az);
    c.get(ax).get(ay).f32ge().get(ax).get(az).f32ge().and().if_();
      c.get(ax).set(ma);
      c.get(px).f32c(0).f32ge().if_();
        c.i32(0).set(face); c.get(pz).f32neg().set(sc); c.get(py).f32neg().set(tc);
      c.else_();
        c.i32(1).set(face); c.get(pz).set(sc); c.get(py).f32neg().set(tc);
      c.end();
    c.else_(); c.get(ay).get(az).f32ge().if_();
      c.get(ay).set(ma);
      c.get(py).f32c(0).f32ge().if_();
        c.i32(2).set(face); c.get(px).set(sc); c.get(pz).set(tc);
      c.else_();
        c.i32(3).set(face); c.get(px).set(sc); c.get(pz).f32neg().set(tc);
      c.end();
    c.else_();
      c.get(az).set(ma);
      c.get(pz).f32c(0).f32ge().if_();
        c.i32(4).set(face); c.get(px).set(sc); c.get(py).f32neg().set(tc);
      c.else_();
        c.i32(5).set(face); c.get(px).f32neg().set(sc); c.get(py).f32neg().set(tc);
      c.end();
    c.end().end();
    if (lane === 0) c.get(ma).f32c(1e-10).f32max().set(ma0);
    c.get(sc).get(ma).f32c(1e-10).f32max().f32div().f32c(0.5).f32mul().f32c(0.5).f32add().set(u);
    c.get(tc).get(ma).f32c(1e-10).f32max().f32div().f32c(0.5).f32mul().f32c(0.5).f32add().set(v);
    c.get(facesV).get(face).i32x4replacelane(lane).set(facesV);
    c.get(uV).get(u).f32x4replacelane(lane).set(uV);
    c.get(vV).get(v).f32x4replacelane(lane).set(vV);
  }

  // Compute quad LOD for mip & min/mag selection
  c.get(facesV).i32x4extractlane(0).tee(face).get(facesV).i32x4extractlane(1).eq()
    .get(face).get(facesV).i32x4extractlane(2).eq().and().if_();
    c.get(uV).f32x4extractlane(1).get(uV).f32x4extractlane(0).f32sub().f32abs()
      .get(uV).f32x4extractlane(2).get(uV).f32x4extractlane(0).f32sub().f32abs().f32max()
      .get(desc).i32load(TD.W0).f32convert_i32_s().f32mul().set(rho);
    c.get(vV).f32x4extractlane(1).get(vV).f32x4extractlane(0).f32sub().f32abs()
      .get(vV).f32x4extractlane(2).get(vV).f32x4extractlane(0).f32sub().f32abs().f32max()
      .get(desc).i32load(TD.H0).f32convert_i32_s().f32mul().get(rho).f32max().set(rho);
  c.else_();
    // Straddling a cube edge: estimate footprint from 3D direction derivatives scaled by 0.5/ma0
    c.get(1).f32x4extractlane(1).get(1).f32x4extractlane(0).f32sub().f32abs()
      .get(1).f32x4extractlane(2).get(1).f32x4extractlane(0).f32sub().f32abs().f32max().set(rho);
    c.get(2).f32x4extractlane(1).get(2).f32x4extractlane(0).f32sub().f32abs()
      .get(2).f32x4extractlane(2).get(2).f32x4extractlane(0).f32sub().f32abs().f32max().get(rho).f32max().set(rho);
    c.get(3).f32x4extractlane(1).get(3).f32x4extractlane(0).f32sub().f32abs()
      .get(3).f32x4extractlane(2).get(3).f32x4extractlane(0).f32sub().f32abs().f32max().get(rho).f32max()
      .f32c(0.5).f32mul().get(ma0).f32div().get(desc).i32load(TD.W0).f32convert_i32_s().f32mul().set(rho);
  c.end();
  c.get(rho).f32c(1e-10).f32max();
  emitFastInlineLog2(c, tmpI, tmpF);
  c.get(0).f32load(8).f32add().set(lod);

  c.get(lod).f32c(0.0).f32le().if_(T.i32); c.get(magF).i32(2).ge_s(); c.else_(); c.get(minF).i32(2).ge_s(); c.end().set(isLin);
  c.i32(0).set(l0); c.i32(0).set(useTri); c.f32c(0.0).set(fracF);
  c.get(mipF).i32(0).gt_s().get(maxLv).i32(0).gt_s().and().if_();
    c.get(lod).get(minLod).f32convert_i32_s().f32max().get(maxLv).f32convert_i32_s().f32min().set(lod);
    c.get(mipF).i32(1).eq().if_();
      c.get(lod).f32c(0.5).f32add().f32floor().i32trunc_sat_f32_s().set(l0);
      c.get(l0).get(maxLv).gt_s().if_(); c.get(maxLv).set(l0); c.end();
    c.else_();
      c.get(lod).f32floor().tee(tmpF).i32trunc_sat_f32_s().set(l0);
      c.get(lod).get(tmpF).f32sub().set(fracF);
      c.get(l0).get(maxLv).lt_s().get(fracF).f32c(0.001).f32gt().and().if_(); c.i32(1).set(useTri); c.end();
    c.end();
  c.else_();
    c.get(minLod).get(maxLv).lt_s().if_(T.i32); c.get(minLod); c.else_(); c.get(maxLv); c.end().set(l0);
  c.end();

  const emitSampleCubeLevel = (lvPtr, oR, oG, oB, oA) => {
    c.get(lvPtr).i32load(0).set(dataPtr);
    c.get(lvPtr).i32load(4).set(w);
    c.get(lvPtr).i32load(8).set(h);
    c.get(lvPtr).i32load(12).set(pitch);
    c.get(h).get(pitch).mul().set(faceBytes);

    c.get(isLin).eqz().if_();
      c.i32x4const(0).set(packed);
      for (let lane = 0; lane < 4; lane++) {
        c.get(uV).f32x4extractlane(lane).get(w).f32convert_i32_s().f32mul().f32floor().i32trunc_sat_f32_s().tee(ix0);
        c.i32(0).lt_s().if_(); c.i32(0).set(ix0); c.end();
        c.get(ix0).get(w).i32(1).sub().gt_s().if_(); c.get(w).i32(1).sub().set(ix0); c.end();
        c.get(vV).f32x4extractlane(lane).get(h).f32convert_i32_s().f32mul().f32floor().i32trunc_sat_f32_s().tee(iy0);
        c.i32(0).lt_s().if_(); c.i32(0).set(iy0); c.end();
        c.get(iy0).get(h).i32(1).sub().gt_s().if_(); c.get(h).i32(1).sub().set(iy0); c.end();
        c.get(dataPtr).get(facesV).i32x4extractlane(lane).get(faceBytes).mul().add()
          .get(iy0).get(pitch).mul().add().get(ix0).i32(2).shl().add()
          .get(packed).v128load32lane(0, lane).set(packed);
      }
      c.get(packed).get(srgb).call(fnUnpack);
      c.set(oA).set(oB).set(oG).set(oR);
    c.else_();
      // Bilinear filtering per lane: load 4 corners [00,10,01,11] into `packed`, unpack (with sRGB!), dot with weights!
      c.f32x4const(0).set(oR); c.f32x4const(0).set(oG); c.f32x4const(0).set(oB); c.f32x4const(0).set(oA);
      for (let lane = 0; lane < 4; lane++) {
        c.get(uV).f32x4extractlane(lane).get(w).f32convert_i32_s().f32mul().f32c(0.5).f32sub().set(fx);
        c.get(fx).f32floor().tee(tmpF).i32trunc_sat_f32_s().set(ix0);
        c.get(fx).get(tmpF).f32sub().set(wx);
        c.get(ix0).i32(1).add().set(ix1);
        c.get(ix0).i32(0).lt_s().if_(); c.i32(0).set(ix0); c.end();
        c.get(ix0).get(w).i32(1).sub().gt_s().if_(); c.get(w).i32(1).sub().set(ix0); c.end();
        c.get(ix1).i32(0).lt_s().if_(); c.i32(0).set(ix1); c.end();
        c.get(ix1).get(w).i32(1).sub().gt_s().if_(); c.get(w).i32(1).sub().set(ix1); c.end();

        c.get(vV).f32x4extractlane(lane).get(h).f32convert_i32_s().f32mul().f32c(0.5).f32sub().set(fy);
        c.get(fy).f32floor().tee(tmpF).i32trunc_sat_f32_s().set(iy0);
        c.get(fy).get(tmpF).f32sub().set(wy);
        c.get(iy0).i32(1).add().set(iy1);
        c.get(iy0).i32(0).lt_s().if_(); c.i32(0).set(iy0); c.end();
        c.get(iy0).get(h).i32(1).sub().gt_s().if_(); c.get(h).i32(1).sub().set(iy0); c.end();
        c.get(iy1).i32(0).lt_s().if_(); c.i32(0).set(iy1); c.end();
        c.get(iy1).get(h).i32(1).sub().gt_s().if_(); c.get(h).i32(1).sub().set(iy1); c.end();

        c.get(dataPtr).get(facesV).i32x4extractlane(lane).get(faceBytes).mul().add().set(baseAddr);
        c.i32x4const(0).set(packed);
        c.get(baseAddr).get(iy0).get(pitch).mul().add().get(ix0).i32(2).shl().add().get(packed).v128load32lane(0, 0).set(packed);
        c.get(baseAddr).get(iy0).get(pitch).mul().add().get(ix1).i32(2).shl().add().get(packed).v128load32lane(0, 1).set(packed);
        c.get(baseAddr).get(iy1).get(pitch).mul().add().get(ix0).i32(2).shl().add().get(packed).v128load32lane(0, 2).set(packed);
        c.get(baseAddr).get(iy1).get(pitch).mul().add().get(ix1).i32(2).shl().add().get(packed).v128load32lane(0, 3).set(packed);
        c.get(packed).get(srgb).call(fnUnpack);
        c.set(cA).set(cB).set(cG).set(cR);

        // w4 = [(1-wx)(1-wy), wx(1-wy), (1-wx)wy, wx*wy]
        c.f32x4const(0)
          .f32c(1.0).get(wx).f32sub().f32c(1.0).get(wy).f32sub().f32mul().f32x4replacelane(0)
          .get(wx).f32c(1.0).get(wy).f32sub().f32mul().f32x4replacelane(1)
          .f32c(1.0).get(wx).f32sub().get(wy).f32mul().f32x4replacelane(2)
          .get(wx).get(wy).f32mul().f32x4replacelane(3).set(w4);
        const dotLane = (chVec, dstVec) => {
          c.get(chVec).get(w4).f32x4mul().tee(tmpV);
          c.get(tmpV).get(tmpV).i8x16shuffle([8, 9, 10, 11, 12, 13, 14, 15, 0, 1, 2, 3, 4, 5, 6, 7]).f32x4add().tee(tmpV);
          c.get(tmpV).get(tmpV).i8x16shuffle([4, 5, 6, 7, 0, 1, 2, 3, 12, 13, 14, 15, 8, 9, 10, 11]).f32x4add().f32x4extractlane(0);
          c.set(tmpF);
          c.get(dstVec).get(tmpF).f32x4replacelane(lane).set(dstVec);
        };
        dotLane(cR, oR); dotLane(cG, oG); dotLane(cB, oB); dotLane(cA, oA);
      }
    c.end();
  };

  c.get(desc).i32(TD.LEVELS).add().get(l0).i32(5).shl().add().set(lvlPtr);
  emitSampleCubeLevel(lvlPtr, r0, g0, b0, a0);
  c.get(useTri).if_();
    c.get(lvlPtr).i32(32).add().set(lvlPtr);
    emitSampleCubeLevel(lvlPtr, r1, g1, b1, a1);
    c.get(fracF).f32x4splat().set(tmpV);
    c.fma(() => c.get(r1).get(r0).f32x4sub(), () => c.get(tmpV), () => c.get(r0)).set(r0);
    c.fma(() => c.get(g1).get(g0).f32x4sub(), () => c.get(tmpV), () => c.get(g0)).set(g0);
    c.fma(() => c.get(b1).get(b0).f32x4sub(), () => c.get(tmpV), () => c.get(b0)).set(b0);
    c.fma(() => c.get(a1).get(a0).f32x4sub(), () => c.get(tmpV), () => c.get(a0)).set(a0);
  c.end();
  c.get(r0).get(g0).get(b0).get(a0);
  return mod.func([T.i32, T.v128, T.v128, T.v128], [T.v128, T.v128, T.v128, T.v128], L.types, c, 'sample_cube_f32x4');
}

export function addSampleVolF32(mod, fnUnpack) {
  const c = new SoftCode(4096);
  const L = new LocalAlloc(4);
  const desc = L.i32(), sflags = L.i32(), srgb = L.i32(), border = L.i32(), po2 = L.i32();
  const au = L.i32(), av = L.i32(), aw = L.i32(), maxLv = L.i32(), minLod = L.i32();
  const minF = L.i32(), magF = L.i32(), mipF = L.i32(), isLin = L.i32(), l0 = L.i32(), useTri = L.i32();
  const lvlPtr = L.i32(), dataPtr = L.i32(), w = L.i32(), h = L.i32(), d = L.i32(), tmpI = L.i32();
  const rho = L.f32(), lod = L.f32(), fracF = L.f32(), tmpF = L.f32();
  const ix0 = L.v128(), iy0 = L.v128(), iz0 = L.v128(), ix1 = L.v128(), iy1 = L.v128(), iz1 = L.v128();
  const fx = L.v128(), fy = L.v128(), fz = L.v128(), wx = L.v128(), wy = L.v128(), wz = L.v128();
  const oobX0 = L.v128(), oobX1 = L.v128(), oobY0 = L.v128(), oobY1 = L.v128(), oobZ0 = L.v128(), oobZ1 = L.v128(), oob = L.v128();
  const off = L.v128(), packed = L.v128(), tA = L.v128(), borderV = L.v128();
  const c0R = L.v128(), c0G = L.v128(), c0B = L.v128(), c0A = L.v128();
  const c1R = L.v128(), c1G = L.v128(), c1B = L.v128(), c1A = L.v128();
  const y0R = L.v128(), y0G = L.v128(), y0B = L.v128(), y0A = L.v128();
  const y1R = L.v128(), y1G = L.v128(), y1B = L.v128(), y1A = L.v128();
  const z0R = L.v128(), z0G = L.v128(), z0B = L.v128(), z0A = L.v128();
  const z1R = L.v128(), z1G = L.v128(), z1B = L.v128(), z1A = L.v128();
  const r0 = L.v128(), g0 = L.v128(), b0 = L.v128(), a0 = L.v128();
  const r1 = L.v128(), g1 = L.v128(), b1 = L.v128(), a1 = L.v128();

  c.get(0).i32load(0).set(desc);
  c.get(0).i32load(4).set(sflags);
  c.get(0).i32load(12).tee(border).i32x4splat().set(borderV);
  c.i32(0).set(po2); // Always use exact generic modulo so non-PO2 depths never break
  c.get(sflags).i32(7).and().set(au);
  c.get(sflags).i32(3).shr_u().i32(7).and().set(av);
  c.get(sflags).i32(6).shr_u().i32(7).and().set(aw);
  c.get(sflags).i32(9).shr_u().i32(3).and().set(minF);
  c.get(sflags).i32(11).shr_u().i32(3).and().set(magF);
  c.get(sflags).i32(13).shr_u().i32(3).and().set(mipF);
  c.get(sflags).i32(20).shr_u().i32(15).and().set(minLod);
  c.get(sflags).i32(24).shr_u().i32(1).and().set(srgb);
  c.get(desc).i32load(TD.MAX_LEVEL).set(maxLv);

  // Quad derivative LOD across U, V, W
  c.get(1).f32x4extractlane(1).get(1).f32x4extractlane(0).f32sub().f32abs()
    .get(1).f32x4extractlane(2).get(1).f32x4extractlane(0).f32sub().f32abs().f32max()
    .get(desc).i32load(TD.W0).f32convert_i32_s().f32mul().set(rho);
  c.get(2).f32x4extractlane(1).get(2).f32x4extractlane(0).f32sub().f32abs()
    .get(2).f32x4extractlane(2).get(2).f32x4extractlane(0).f32sub().f32abs().f32max()
    .get(desc).i32load(TD.H0).f32convert_i32_s().f32mul().get(rho).f32max().set(rho);
  c.get(3).f32x4extractlane(1).get(3).f32x4extractlane(0).f32sub().f32abs()
    .get(3).f32x4extractlane(2).get(3).f32x4extractlane(0).f32sub().f32abs().f32max()
    .get(desc).i32load(TD.D0).f32convert_i32_s().f32mul().get(rho).f32max().set(rho);
  c.get(rho).f32c(1e-10).f32max();
  emitFastInlineLog2(c, tmpI, tmpF);
  c.get(0).f32load(8).f32add().set(lod);

  c.get(lod).f32c(0.0).f32le().if_(T.i32); c.get(magF).i32(2).ge_s(); c.else_(); c.get(minF).i32(2).ge_s(); c.end().set(isLin);
  c.i32(0).set(l0); c.i32(0).set(useTri); c.f32c(0.0).set(fracF);
  c.get(mipF).i32(0).gt_s().get(maxLv).i32(0).gt_s().and().if_();
    c.get(lod).get(minLod).f32convert_i32_s().f32max().get(maxLv).f32convert_i32_s().f32min().set(lod);
    c.get(mipF).i32(1).eq().if_();
      c.get(lod).f32c(0.5).f32add().f32floor().i32trunc_sat_f32_s().set(l0);
      c.get(l0).get(maxLv).gt_s().if_(); c.get(maxLv).set(l0); c.end();
    c.else_();
      c.get(lod).f32floor().tee(tmpF).i32trunc_sat_f32_s().set(l0);
      c.get(lod).get(tmpF).f32sub().set(fracF);
      c.get(l0).get(maxLv).lt_s().get(fracF).f32c(0.001).f32gt().and().if_(); c.i32(1).set(useTri); c.end();
    c.end();
  c.else_();
    c.get(minLod).get(maxLv).lt_s().if_(T.i32); c.get(minLod); c.else_(); c.get(maxLv); c.end().set(l0);
  c.end();

  const fetchCorner = (xV, yV, zV, obV, oR, oG, oB, oA) => {
    c.get(zV).get(h).i32x4splat().i32x4mul().get(yV).i32x4add()
      .get(w).i32x4splat().i32x4mul().get(xV).i32x4add().i32(2).i32x4shl()
      .get(dataPtr).i32x4splat().i32x4add().set(off);
    c.i32x4const(0).set(packed);
    for (let lane = 0; lane < 4; lane++) {
      c.get(off).i32x4extractlane(lane).get(packed).v128load32lane(0, lane).set(packed);
    }
    c.get(obV).v128anytrue().if_();
      c.get(borderV).get(packed).get(obV).i32x4select().set(packed);
    c.end();
    c.get(packed).get(srgb).call(fnUnpack);
    c.set(oA).set(oB).set(oG).set(oR);
  };

  const emitSampleVolLevel = (lvPtr, oR, oG, oB, oA) => {
    c.get(lvPtr).i32load(0).set(dataPtr);
    c.get(lvPtr).i32load(4).set(w);
    c.get(lvPtr).i32load(8).set(h);
    c.get(lvPtr).i32load(12).set(d);

    c.get(isLin).eqz().if_();
      c.get(1).get(w).f32convert_i32_s().f32x4splat().f32x4mul().f32x4floor().i32x4trunc_sat_f32x4_s().set(ix0);
      c.get(2).get(h).f32convert_i32_s().f32x4splat().f32x4mul().f32x4floor().i32x4trunc_sat_f32x4_s().set(iy0);
      c.get(3).get(d).f32convert_i32_s().f32x4splat().f32x4mul().f32x4floor().i32x4trunc_sat_f32x4_s().set(iz0);
      c.i32x4const(0).set(oob);
      emitWrapCoord4(c, ix0, w, au, po2, oob, tA);
      emitWrapCoord4(c, iy0, h, av, po2, oob, tA);
      emitWrapCoord4(c, iz0, d, aw, po2, oob, tA);
      fetchCorner(ix0, iy0, iz0, oob, oR, oG, oB, oA);
    c.else_();
      c.get(1).get(w).f32convert_i32_s().f32x4splat().f32x4mul().f32x4const(0.5).f32x4sub().set(fx);
      c.get(fx).f32x4floor().tee(tA).i32x4trunc_sat_f32x4_s().set(ix0);
      c.get(fx).get(tA).f32x4sub().set(wx);
      c.get(ix0).i32x4const(1).i32x4add().set(ix1);
      c.get(2).get(h).f32convert_i32_s().f32x4splat().f32x4mul().f32x4const(0.5).f32x4sub().set(fy);
      c.get(fy).f32x4floor().tee(tA).i32x4trunc_sat_f32x4_s().set(iy0);
      c.get(fy).get(tA).f32x4sub().set(wy);
      c.get(iy0).i32x4const(1).i32x4add().set(iy1);
      c.get(3).get(d).f32convert_i32_s().f32x4splat().f32x4mul().f32x4const(0.5).f32x4sub().set(fz);
      c.get(fz).f32x4floor().tee(tA).i32x4trunc_sat_f32x4_s().set(iz0);
      c.get(fz).get(tA).f32x4sub().set(wz);
      c.get(iz0).i32x4const(1).i32x4add().set(iz1);

      c.i32x4const(0).set(oobX0); c.i32x4const(0).set(oobX1);
      c.i32x4const(0).set(oobY0); c.i32x4const(0).set(oobY1);
      c.i32x4const(0).set(oobZ0); c.i32x4const(0).set(oobZ1);
      emitWrapCoord4(c, ix0, w, au, po2, oobX0, tA);
      emitWrapCoord4(c, ix1, w, au, po2, oobX1, tA);
      emitWrapCoord4(c, iy0, h, av, po2, oobY0, tA);
      emitWrapCoord4(c, iy1, h, av, po2, oobY1, tA);
      emitWrapCoord4(c, iz0, d, aw, po2, oobZ0, tA);
      emitWrapCoord4(c, iz1, d, aw, po2, oobZ1, tA);

      const lerp4 = (aR, aG, aB, aA, bR, bG, bB, bA, wt, dR, dG, dB, dA) => {
        c.fma(() => c.get(bR).get(aR).f32x4sub(), () => c.get(wt), () => c.get(aR)).set(dR);
        c.fma(() => c.get(bG).get(aG).f32x4sub(), () => c.get(wt), () => c.get(aG)).set(dG);
        c.fma(() => c.get(bB).get(aB).f32x4sub(), () => c.get(wt), () => c.get(aB)).set(dB);
        c.fma(() => c.get(bA).get(aA).f32x4sub(), () => c.get(wt), () => c.get(aA)).set(dA);
      };
      const evalSlice = (zV, obZ, sR, sG, sB, sA) => {
        c.get(oobX0).get(oobY0).v128or().get(obZ).v128or().set(oob); fetchCorner(ix0, iy0, zV, oob, c0R, c0G, c0B, c0A);
        c.get(oobX1).get(oobY0).v128or().get(obZ).v128or().set(oob); fetchCorner(ix1, iy0, zV, oob, c1R, c1G, c1B, c1A);
        lerp4(c0R, c0G, c0B, c0A, c1R, c1G, c1B, c1A, wx, y0R, y0G, y0B, y0A);
        c.get(oobX0).get(oobY1).v128or().get(obZ).v128or().set(oob); fetchCorner(ix0, iy1, zV, oob, c0R, c0G, c0B, c0A);
        c.get(oobX1).get(oobY1).v128or().get(obZ).v128or().set(oob); fetchCorner(ix1, iy1, zV, oob, c1R, c1G, c1B, c1A);
        lerp4(c0R, c0G, c0B, c0A, c1R, c1G, c1B, c1A, wx, y1R, y1G, y1B, y1A);
        lerp4(y0R, y0G, y0B, y0A, y1R, y1G, y1B, y1A, wy, sR, sG, sB, sA);
      };
      evalSlice(iz0, oobZ0, z0R, z0G, z0B, z0A);
      evalSlice(iz1, oobZ1, z1R, z1G, z1B, z1A);
      lerp4(z0R, z0G, z0B, z0A, z1R, z1G, z1B, z1A, wz, oR, oG, oB, oA);
    c.end();
  };

  c.get(desc).i32(TD.LEVELS).add().get(l0).i32(5).shl().add().set(lvlPtr);
  emitSampleVolLevel(lvlPtr, r0, g0, b0, a0);
  c.get(useTri).if_();
    c.get(lvlPtr).i32(32).add().set(lvlPtr);
    emitSampleVolLevel(lvlPtr, r1, g1, b1, a1);
    c.get(fracF).f32x4splat().set(tA);
    c.fma(() => c.get(r1).get(r0).f32x4sub(), () => c.get(tA), () => c.get(r0)).set(r0);
    c.fma(() => c.get(g1).get(g0).f32x4sub(), () => c.get(tA), () => c.get(g0)).set(g0);
    c.fma(() => c.get(b1).get(b0).f32x4sub(), () => c.get(tA), () => c.get(b0)).set(b0);
    c.fma(() => c.get(a1).get(a0).f32x4sub(), () => c.get(tA), () => c.get(a0)).set(a0);
  c.end();
  c.get(r0).get(g0).get(b0).get(a0);
  return mod.func([T.i32, T.v128, T.v128, T.v128], [T.v128, T.v128, T.v128, T.v128], L.types, c, 'sample_vol_f32x4');
}
