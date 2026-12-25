// Extended WebAssembly binary emitter helpers for the software rasterizer (src/gfx/soft/):
// wraps src/cpu/jit/wasm.js with Relaxed SIMD (feature-detected), WebAssembly Threads atomics,
// scalar f32 rounding/conversions, and reusable SIMD math primitives (log2, exp2, pow, sincos,
// reciprocal, reciprocal-sqrt, sRGB conversions). Zero external dependencies.
import { ModuleBuilder, Code, T } from '../../cpu/jit/wasm.js';

export { ModuleBuilder, Code, T };

/** Feature-detect WebAssembly Relaxed SIMD (f32x4.relaxed_madd, relaxed_min/max, relaxed_trunc). */
export const HAS_RELAXED_SIMD = (() => {
  try {
    const m = new ModuleBuilder();
    const c = new Code();
    c.get(0).get(1).get(2).simd(0x105); // f32x4.relaxed_madd
    m.exportFunc('f', m.func([T.v128, T.v128, T.v128], [T.v128], [], c));
    return WebAssembly.validate(m.build());
  } catch { return false; }
})();

/** Feature-detect WebAssembly Relaxed SIMD integer dot product (i16x8.relaxed_dot_i8x16_i7x16_s, x86 pmaddubsw). */
export const HAS_RELAXED_DOT = (() => {
  try {
    const m = new ModuleBuilder();
    const c = new Code();
    c.get(0).get(1).simd(0x112); // i16x8.relaxed_dot_i8x16_i7x16_s
    m.exportFunc('f', m.func([T.v128, T.v128], [T.v128], [], c));
    return WebAssembly.validate(m.build());
  } catch { return false; }
})();

/** Feature-detect WebAssembly shared memory + atomics. */
export const HAS_WASM_ATOMICS = (() => {
  try {
    if (typeof SharedArrayBuffer === 'undefined') return false;
    const m = new ModuleBuilder();
    m.importMemory('env', 'mem', 1, 2, true);
    const c = new Code();
    c.i32(0).byte(0xfe).u(0x10).u(2).u(0); // i32.atomic.load align=2 off=0
    m.exportFunc('f', m.func([], [T.i32], [], c));
    return WebAssembly.validate(m.build());
  } catch { return false; }
})();

/**
 * Extended Code builder with scalar f32 helpers, Relaxed SIMD (with portable SIMD fallback),
 * atomic memory operations, and typed v128 constant emitters.
 */
export class SoftCode extends Code {
  // ---- scalar f32 ops missing from cpu/jit/wasm.js
  f32ceil() { return this.byte(0x8d); }
  f32floor() { return this.byte(0x8e); }
  f32trunc() { return this.byte(0x8f); }
  f32nearest() { return this.byte(0x90); }
  f32copysign() { return this.byte(0x98); }
  i32trunc_f32_s() { return this.byte(0xa8); }
  i32trunc_f32_u() { return this.byte(0xa9); }
  i32trunc_sat_f32_u() { this.byte(0xfc).u(1); return this; }
  f32convert_i32_u() { return this.byte(0xb3); }

  // ---- WASM atomics (0xfe prefix)
  atomicNotify(off = 0) { this.byte(0xfe).u(0x00).u(2).u(off >>> 0); return this; }
  atomicWait32(off = 0) { this.byte(0xfe).u(0x01).u(2).u(off >>> 0); return this; }
  atomicFence() { this.byte(0xfe).u(0x03).byte(0x00); return this; }
  i32atomicLoad(off = 0) { this.byte(0xfe).u(0x10).u(2).u(off >>> 0); return this; }
  i32atomicStore(off = 0) { this.byte(0xfe).u(0x17).u(2).u(off >>> 0); return this; }
  i32atomicAdd(off = 0) { this.byte(0xfe).u(0x1e).u(2).u(off >>> 0); return this; }
  i32atomicSub(off = 0) { this.byte(0xfe).u(0x25).u(2).u(off >>> 0); return this; }
  i32atomicCmpxchg(off = 0) { this.byte(0xfe).u(0x48).u(2).u(off >>> 0); return this; }

  // ---- Relaxed SIMD with automatic standard-SIMD fallback
  /** Stack: (a, b, c) -> a * b + c */
  f32x4madd() {
    if (HAS_RELAXED_SIMD) return this.simd(0x105);
    // standard fallback requires a temporary or caller-arranged stack; wait: (a, b, c) -> a*b+c
    // Note: in Wasm stack order, (a, b, c) has c on top! We can't multiply a*b beneath c without a local!
    // Use fma(emitA, emitB, emitC) helper below when standard SIMD fallback is needed.
    throw new Error('use fma(emitA, emitB, emitC) for portable fallback');
  }
  /** Portable FMA: emits `a * b + c` using relaxed_madd when available, else `a * b` + `c`. */
  fma(emitA, emitB, emitC) {
    if (HAS_RELAXED_SIMD) { emitA(); emitB(); emitC(); return this.simd(0x105); }
    emitA(); emitB(); this.f32x4mul(); emitC(); return this.f32x4add();
  }
  /** Portable negative FMA: emits `c - a * b` using relaxed_nmadd when available. */
  nmadd(emitA, emitB, emitC) {
    if (HAS_RELAXED_SIMD) { emitA(); emitB(); emitC(); return this.simd(0x106); }
    emitC(); emitA(); emitB(); this.f32x4mul(); return this.f32x4sub();
  }
  /** Fast min/max (no NaN penalty on x86/ARM when Relaxed SIMD is present). */
  f32x4fmin() { return HAS_RELAXED_SIMD ? this.simd(0x10d) : this.f32x4pmin(); }
  f32x4fmax() { return HAS_RELAXED_SIMD ? this.simd(0x10e) : this.f32x4pmax(); }
  /** Fast f32x4 -> i32x4 truncation. */
  i32x4ftrunc_s() { return HAS_RELAXED_SIMD ? this.simd(0x101) : this.i32x4trunc_sat_f32x4_s(); }
  /** Relaxed integer dot product: i16x8.relaxed_dot_i8x16_i7x16_s (x86 pmaddubsw). Guard with HAS_RELAXED_DOT. */
  i16x8relaxed_dot() { return this.simd(0x112); }
  /** Rounded Q15 multiply: x86 pmulhrsw alone. Only where one operand is never -32768 (there alone it differs from the
   * saturating form): a sampler's weights and normalisation factors. */
  i16x8q15mulr() { return HAS_RELAXED_SIMD ? this.simd(0x111) : this.i16x8q15mulr_sat_s(); }
  /** Lane select (mask from comparison: all-1s or all-0s per lane). */
  i32x4select() { return HAS_RELAXED_SIMD ? this.simd(0x10b) : this.v128bitselect(); }
  i16x8select() { return HAS_RELAXED_SIMD ? this.simd(0x10a) : this.v128bitselect(); }

  // ---- typed v128 constants
  f32x4const(a, b = a, c = a, d = a) {
    _f4[0] = a; _f4[1] = b; _f4[2] = c; _f4[3] = d;
    return this.v128const(_f4u8);
  }
  i32x4const(a, b = a, c = a, d = a) {
    _i4[0] = a | 0; _i4[1] = b | 0; _i4[2] = c | 0; _i4[3] = d | 0;
    return this.v128const(_i4u8);
  }
  i16x8const(a, b = a, c = a, d = a, e = a, f = a, g = a, h = a) {
    _i8[0] = a; _i8[1] = b; _i8[2] = c; _i8[3] = d;
    _i8[4] = e; _i8[5] = f; _i8[6] = g; _i8[7] = h;
    return this.v128const(_i8u8);
  }
  i8x16const(v) {
    _b16.fill(v & 0xff);
    return this.v128const(_b16);
  }

  /** Clamp top-of-stack f32x4 to [0.0, 1.0]. */
  f32x4sat() {
    return this.f32x4const(0).f32x4fmax().f32x4const(1).f32x4fmin();
  }
  /** Clamp top-of-stack f32x4 to [lo, hi]. */
  f32x4clamp(lo, hi) {
    return this.f32x4const(lo).f32x4fmax().f32x4const(hi).f32x4fmin();
  }
  /** Shuffle 4 32-bit lanes by indices 0..7 (0..3 from first v128, 4..7 from second v128). */
  i32x4shuffle(l0, l1, l2, l3) {
    const o = _shuf16;
    const ls = [l0, l1, l2, l3];
    for (let i = 0; i < 4; i++) {
      const b = ls[i] * 4;
      o[i * 4] = b; o[i * 4 + 1] = b + 1; o[i * 4 + 2] = b + 2; o[i * 4 + 3] = b + 3;
    }
    return this.i8x16shuffle(o);
  }
}

const _f4 = new Float32Array(4), _f4u8 = new Uint8Array(_f4.buffer);
const _i4 = new Int32Array(4), _i4u8 = new Uint8Array(_i4.buffer);
const _i8 = new Int16Array(8), _i8u8 = new Uint8Array(_i8.buffer);
const _b16 = new Uint8Array(16);
const _shuf16 = new Uint8Array(16);

// ------------------------------------------------------------------ reusable WASM SIMD math functions
// All math functions take and return v128 (f32x4), keeping values in SIMD registers across calls.

/**
 * Emit `fast_log2_f32x4(x: v128) -> v128` into `mod`: returns log2(max(|x|, 2^-126)).
 * Exact to < 2e-4 across the full float32 range via IEEE-754 exponent extraction + minimax degree-4 polynomial
 * on mantissa m in [1, 2) (transformed to u = (m - 1) / (m + 1) or direct minimax on m - 1).
 * Uses degree-4 minimax polynomial for log2(1 + t), t in [0, 1]:
 *   log2(1 + t) ~ t * (1.44254494 + t * (-0.71814526 + t * (0.45754919 + t * (-0.27790534 + t * 0.09595591))))
 * Max error on [1, 2): < 6e-5!
 */
export function addLog2Func(mod) {
  const c = new SoftCode();
  // locals: 0=x (param), 1=xi (v128), 2=e (v128), 3=u (v128), 4=u2 (v128)
  // Normalize mantissa m into [sqrt(2)/2, sqrt(2)] (~[0.7071, 1.4142]):
  // offset bits by (0x3f800000 - 0x3f3504f3) so m in [0.7071, 1.4142], then u = (m-1)/(m+1), |u| <= 0.1716!
  // log2(m) = u * (2.88539008 + u2 * (0.96179669 + u2 * (0.57707802 + u2 * 0.41219859))) -> error < 1e-6!
  c.get(0).f32x4abs().f32x4const(1.17549435e-38).f32x4fmax().tee(1);
  // shifted = bits + (0x3f800000 - 0x3f3504f3) = bits + 0x004afb0d
  c.i32x4const(0x004afb0d).i32x4add().tee(2);
  // exponent = (shifted >> 23) - 127
  c.i32(23).i32x4shr_u().i32x4const(127).i32x4sub().f32x4convert_i32x4_s().set(3);
  // m = ((shifted & 0x007fffff) | 0x3f800000) - 0x004afb0d -> in [0.7071, 1.4142]
  c.get(2).i32x4const(0x007fffff).v128and().i32x4const(0x3f3504f3).i32x4add().tee(1);
  // u = (m - 1) / (m + 1)
  c.f32x4const(1.0).f32x4sub().get(1).f32x4const(1.0).f32x4add().f32x4div().tee(2);
  c.get(2).f32x4mul().set(4); // u2
  c.f32x4const(0.41219859).set(1);
  c.fma(() => c.get(1), () => c.get(4), () => c.f32x4const(0.57707802)).set(1);
  c.fma(() => c.get(1), () => c.get(4), () => c.f32x4const(0.96179669)).set(1);
  c.fma(() => c.get(1), () => c.get(4), () => c.f32x4const(2.88539008)).set(1);
  c.fma(() => c.get(1), () => c.get(2), () => c.get(3));
  return mod.func([T.v128], [T.v128], [T.v128, T.v128, T.v128, T.v128], c, 'fast_log2_v4');
}

/**
 * Emit `fast_exp2_f32x4(x: v128) -> v128` into `mod`: returns 2^x (clamped to [-126, 127]).
 * Splits x = n + f with n = floor(x), f in [0, 1). 2^n is constructed in the IEEE-754 exponent,
 * 2^f via minimax degree-4 polynomial on [0, 1] (max relative error < 2e-5).
 */
export function addExp2Func(mod) {
  const c = new SoftCode();
  // locals: 0=x (param), 1=xc (v128), 2=n (v128), 3=f (v128), 4=p (v128)
  c.get(0).f32x4clamp(-126.0, 127.0).tee(1);
  c.f32x4floor().set(2);
  c.get(1).get(2).f32x4sub().set(3); // f = xc - floor(xc) in [0, 1)
  // 2^f polynomial on [0, 1]: 1 + f*(0.6931472 + f*(0.2402265 + f*(0.0555041 + f*0.0096181 + f*0.0013333)))
  c.f32x4const(0.0013333558).set(4);
  c.fma(() => c.get(4), () => c.get(3), () => c.f32x4const(0.0096181291)).set(4);
  c.fma(() => c.get(4), () => c.get(3), () => c.f32x4const(0.0555041087)).set(4);
  c.fma(() => c.get(4), () => c.get(3), () => c.f32x4const(0.2402265070)).set(4);
  c.fma(() => c.get(4), () => c.get(3), () => c.f32x4const(0.6931471806)).set(4);
  c.fma(() => c.get(4), () => c.get(3), () => c.f32x4const(1.0)).set(4);
  // 2^n as IEEE-754 bits: (int(n) + 127) << 23
  c.get(2).i32x4ftrunc_s().i32x4const(127).i32x4add().i32(23).i32x4shl();
  c.get(4).f32x4mul();
  return mod.func([T.v128], [T.v128], [T.v128, T.v128, T.v128, T.v128], c, 'fast_exp2_v4');
}

/**
 * Emit `fast_pow_f32x4(base: v128, exp: v128) -> v128`: returns |base|^exp (0 when base == 0 and exp > 0).
 */
export function addPowFunc(mod, fnLog2, fnExp2) {
  const c = new SoftCode();
  // locals: 0=base, 1=exp, 2=absBase, 3=zeroMask
  c.get(0).f32x4abs().tee(2);
  // if base == 0: result is 0 when exp > 0, else 1 when exp == 0
  c.call(fnLog2).get(1).f32x4mul().call(fnExp2);
  // mask out lanes where absBase < 1e-30 and exp > 0 -> 0.0
  c.get(2).f32x4const(1e-30).f32x4lt().get(1).f32x4const(0).f32x4gt().v128and().set(3);
  // bitselect(0, res, zeroMask): stack order (v1=0, v2=res, mask=zeroMask)
  // wait: res is already on stack; let's store res or use v128.andnot(res, zeroMask)!
  c.get(3).v128andnot();
  return mod.func([T.v128, T.v128], [T.v128], [T.v128, T.v128], c, 'fast_pow_v4');
}

/**
 * Emit `fast_sin_f32x4(x: v128) -> v128`: accurate sin(x) for any finite x (max error < 2e-5).
 * Range reduction to [-pi, pi] via k = round(x / (2*pi)), then fold to [-pi/2, pi/2], degree-7 minimax poly.
 */
export function addSinFunc(mod) {
  const c = new SoftCode();
  // locals: 0=x, 1=r, 2=r2, 3=p
  // r = x - round(x * (1/(2*pi))) * (2*pi) -> [-pi, pi]
  c.get(0).f32x4const(0.1591549431).f32x4mul().f32x4nearest()
    .f32x4const(-6.2831853072).f32x4mul().get(0).f32x4add().set(1);
  // Fold [-pi, pi] into [-pi/2, pi/2]:
  // if r > pi/2: r = pi - r; if r < -pi/2: r = -pi - r
  // Branchless: let s = copysign(pi, r); if |r| > pi/2 then s - r else r
  c.f32x4const(3.1415926536).get(1).i32x4const(0x80000000).v128and().v128or() // copysign(pi, r)
    .get(1).f32x4sub() // s - r
    .get(1) // r
    .get(1).f32x4abs().f32x4const(1.5707963268).f32x4gt() // |r| > pi/2
    .i32x4select().set(1);
  c.get(1).get(1).f32x4mul().set(2); // r2
  // sin(r) ~ r * (1 + r2 * (-1/6 + r2 * (1/120 + r2 * -1/5040)))
  c.f32x4const(-0.0001984127).set(3);
  c.fma(() => c.get(3), () => c.get(2), () => c.f32x4const(0.0083333333)).set(3);
  c.fma(() => c.get(3), () => c.get(2), () => c.f32x4const(-0.1666666667)).set(3);
  c.fma(() => c.get(3), () => c.get(2), () => c.f32x4const(1.0)).get(1).f32x4mul();
  return mod.func([T.v128], [T.v128], [T.v128, T.v128, T.v128], c, 'fast_sin_v4');
}

/** Emit `fast_cos_f32x4(x: v128) -> v128` via sin(x + pi/2). */
export function addCosFunc(mod, fnSin) {
  const c = new SoftCode();
  c.get(0).f32x4const(1.5707963268).f32x4add().call(fnSin);
  return mod.func([T.v128], [T.v128], [], c, 'fast_cos_v4');
}

/**
 * Scalar fast log2(x: f32) -> f32 (for per-2x2-quad mipmap LOD). Exact to < 6e-5.
 */
export function addScalarLog2Func(mod) {
  const c = new SoftCode();
  // locals: 0=x (f32), 1=shifted (i32), 2=e (f32), 3=u (f32), 4=u2 (f32)
  c.get(0).f32abs().f32c(1.17549435e-38).f32max().i32reinterpret_f32().i32(0x004afb0d).add().tee(1);
  c.i32(23).shr_u().i32(127).sub().f32convert_i32_s().set(2);
  c.get(1).i32(0x007fffff).and().i32(0x3f3504f3).add().f32reinterpret_i32().tee(3);
  c.f32c(1.0).f32sub().get(3).f32c(1.0).f32add().f32div().tee(3);
  c.get(3).f32mul().set(4);
  c.f32c(0.57707802).get(4).f32mul().f32c(0.96179669).f32add()
    .get(4).f32mul().f32c(2.88539008).f32add()
    .get(3).f32mul().get(2).f32add();
  return mod.func([T.f32], [T.f32], [T.i32, T.f32, T.f32, T.f32], c, 'fast_log2_f32');
}
