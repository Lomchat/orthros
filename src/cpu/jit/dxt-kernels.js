// The DXT block encoder of D3DX (the static library of the DirectX 8 / 9.0 SDK, linked into the games' executables) as
// WebAssembly SIMD functions: what libkernels.js runs in place of the library's x87 code. A game that compresses its
// textures while it loads spends most of the load there (The Battle for Middle-earth: 84 % of a skirmish's map load).
//
// The same method step by step as the library's code — read from its machine code, written from scratch here: the texels
// quantized to 565 with Floyd-Steinberg error diffusion inside the block, the endpoints found by Newton's method on the
// sum of squares (from the bounding box's best diagonal, at most eight steps), the indices chosen by projection, again
// with error diffusion; the alpha of DXT5 fitted the same way in one dimension. What differs is the arithmetic: the
// library runs most of it on the x87 with results cut toward zero (its float-to-integer conversions set that rounding for
// whole loops), these functions in single precision rounded to nearest, four texels at a time. An endpoint can differ by
// one step of 565 where a sum falls next to a rounding boundary; the error of the blocks is the same
// (tests/dxt-kernels.test.js compares both with the texels). A texture's content, not something a game computes with.
import { Code, T } from './wasm.js';

// ---- expressions: functions that emit the code leaving one value on the stack
const op = (name, ...a) => (c) => { for (const x of a) x(c); c[name](); };
const add = (a, b) => op('f32x4add', a, b), sub = (a, b) => op('f32x4sub', a, b), mul = (a, b) => op('f32x4mul', a, b), div = (a, b) => op('f32x4div', a, b);
const vmin = (a, b) => op('f32x4pmin', a, b), vmax = (a, b) => op('f32x4pmax', a, b);
const f4 = (a, b = a, d = a, e = a) => { const v = new Uint8Array(new Float32Array([a, b, d, e]).buffer); return (c) => c.v128const(v); };
const splat = (e, i) => shuf(e, e, [i, i, i, i]);
/** lanes of a, then of b (0-7) */
const shuf = (a, b, l) => (c) => { a(c); b(c); c.i8x16shuffle(l.flatMap((k) => [4 * k, 4 * k + 1, 4 * k + 2, 4 * k + 3])); };
/** toward zero, as the library's conversions */
const cut = (a) => op('f32x4convert_i32x4_s', op('i32x4trunc_sat_f32x4_s', a));
const lane0 = (a) => (c) => { a(c); c.f32x4extractlane(0); };

/** A function body's locals: `v()` a v128, `i()` an i32 (declared after the parameters). */
class Locals {
  constructor(params) { this.n = params; this.types = []; }
  v() { this.types.push(T.v128); return new L(this.n++); }
  i() { this.types.push(T.i32); return new L(this.n++); }
  vs(k) { return Array.from({ length: k }, () => this.v()); }
}
class L {
  constructor(i) { this.i = i; this.e = (c) => c.get(i); }
  set(c, e) { e(c); c.set(this.i); }
}
const e = (l) => l.e;

// the library's channel weights (its luminance: 0.2125 / 0.7154, 1, 0.0721 / 0.7154) and their inverses
const LUM = f4(0.29703664779663086, 1, 0.10078278183937073, 0), LUM_INV = f4(3.3665881156921387, 1, 9.922329902648926, 0);
const Q565 = f4(31, 63, 31, 0), Q565_INV = f4(0.032258063554763794, 0.01587301678955555, 0.032258063554763794, 0), HALF = f4(0.5), ZERO = f4(0), ONE = f4(1);
const SEVEN = f4(7 / 16), THREE = f4(3 / 16), FIVE = f4(5 / 16), SIXTEENTH = f4(1 / 16);

/** The error `d` of texel i of a 4 x 4 block given to the texels after it in the block (E: 16 locals). */
function diffuse(c, E, i, d) {
  const x = i & 3, give = (j, w) => E[j].set(c, add(e(E[j]), mul(d, w)));
  if (x !== 3) give(i + 1, SEVEN);
  if (i >= 12) return;
  if (x) give(i + 3, THREE);
  give(i + 4, FIVE);
  if (x !== 3) give(i + 5, SIXTEENTH);
}
/** a . b over the first three lanes, in lane 0 (the others: whatever) */
const dot3 = (c, tmp, a, b) => { tmp.set(c, mul(a, b)); return add(add(e(tmp), splat(e(tmp), 1)), splat(e(tmp), 2)); };
/** [sum a, sum b, sum c, sum d] of the lanes of four vectors (t0, t1: scratch) */
function sums(c, t0, t1, a, b, x, y) {
  t0.set(c, add(shuf(a, b, [0, 4, 1, 5]), shuf(a, b, [2, 6, 3, 7])));
  t1.set(c, add(shuf(x, y, [0, 4, 1, 5]), shuf(x, y, [2, 6, 3, 7])));
  return add(shuf(e(t0), e(t1), [0, 1, 4, 5]), shuf(e(t0), e(t1), [2, 3, 6, 7]));
}
const isBelow = (a, k) => (c) => { lane0(a)(c); c.f32c(k).f32lt(); };

/**
 * color(px, out, colorKey, dither, a0, a1, a2, a3): one 8-byte color block at `out` of the 16 RGBA float texels at px,
 * their alphas in a0..a3 (rows). colorKey: texels with alpha below 0.5 transparent (the 3-color mode).
 */
function colorBlock(dither) {
  const c = new Code(), lo = new Locals(8), PX = 0, OUT = 1, KEY = 2, A = [4, 5, 6, 7];
  const P = [lo.vs(4), lo.vs(4), lo.vs(4)], E = lo.vs(16), X = lo.v(), Y = lo.v(), D = lo.v(), M = lo.v(), t = lo.v(), u = lo.v(), w = lo.v(), q = lo.v(), len = lo.v();
  const steps = lo.i(), n = lo.i(), wa = lo.i(), wb = lo.i(), bits = lo.i(), it = lo.i(), code = lo.i();
  const S = lo.v(), INV = lo.v(), keyMask = lo.i();
  const Q = lo.vs(4);
  const texel = (i) => (cc) => cc.get(PX).v128load(16 * i);
  // the transparent texels (their mask), 3 or 4 colors
  steps.set(c, (cc) => cc.i32(4));
  c.get(KEY); const key = c.if_();
  c.i32(0); for (let k = 0; k < 4; k++) { c.get(A[k]); HALF(c); c.f32x4lt().i32x4bitmask().i32(4 * k).shl().or(); } c.tee(keyMask.i);
  c.i32(0xffff).eq(); const all = c.if_();
  c.get(OUT).i32(0xffff0000 | 0).i32store(0); c.get(OUT).i32(-1).i32store(4); c.return_();
  c.end(); void all;
  c.get(keyMask.i); const some = c.if_(); steps.set(c, (cc) => cc.i32(3)); c.end(); void some;
  c.end(); void key;
  // texels as 565 will hold them, in the weighted space the fit works in, by channel
  if (dither) for (const x of E) x.set(c, ZERO);
  for (let r = 0; r < 4; r++) {
    for (let x = 0; x < 4; x++) {
      const i = 4 * r + x;
      t.set(c, dither ? add(texel(i), e(E[i])) : texel(i));
      q.set(c, mul(cut(add(mul(e(t), Q565), HALF)), Q565_INV));
      if (dither) { u.set(c, sub(e(t), e(q))); diffuse(c, E, i, e(u)); }
      Q[x].set(c, mul(e(q), LUM));
    }
    t.set(c, shuf(e(Q[0]), e(Q[1]), [0, 4, 1, 5])); u.set(c, shuf(e(Q[2]), e(Q[3]), [0, 4, 1, 5]));
    P[0][r].set(c, shuf(e(t), e(u), [0, 1, 4, 5])); P[1][r].set(c, shuf(e(t), e(u), [2, 3, 6, 7]));
    P[2][r].set(c, shuf(shuf(e(Q[0]), e(Q[1]), [2, 6, 2, 6]), shuf(e(Q[2]), e(Q[3]), [2, 6, 2, 6]), [0, 1, 4, 5]));
  }
  // ---- the endpoints X, Y (r, g, b, -)
  const bound = (f, ch, init) => { // the least / greatest of a channel, with the library's starting value, in lane 0
    t.set(c, f(f(f(e(P[ch][0]), e(P[ch][1])), f(e(P[ch][2]), e(P[ch][3]))), f4(init)));
    t.set(c, f(e(t), shuf(e(t), e(t), [2, 3, 2, 3])));
    return f(e(t), splat(e(t), 1));
  };
  const LUMS = [0.29703664779663086, 1, 0.10078278183937073];
  const box = (f, dst, init) => { for (let ch = 0; ch < 3; ch++) Q[ch].set(c, bound(f, ch, init[ch])); dst.set(c, shuf(shuf(e(Q[0]), e(Q[1]), [0, 4, 0, 4]), e(Q[2]), [0, 1, 4, 4])); };
  box(vmin, X, LUMS); box(vmax, Y, [0, 0, 0]);
  const fitted = c.block();
  D.set(c, sub(e(Y), e(X)));
  len.set(c, dot3(c, t, e(D), e(D)));
  isBelow(e(len), 1.1754943508222875e-38)(c); c.br_if(fitted); // (one color)
  // which of the box's four diagonals fits the texels
  w.set(c, mul(e(D), div(ONE, splat(e(len), 0))));
  M.set(c, mul(add(e(X), e(Y)), HALF));
  for (const x of Q) x.set(c, ZERO);
  for (let k = 0; k < 4; k++) {
    const pt = (ch) => mul(sub(e(P[ch][k]), splat(e(M), ch)), splat(e(w), ch));
    t.set(c, pt(0)); u.set(c, pt(1)); q.set(c, pt(2));
    const f = [add(add(e(u), e(q)), e(t)), sub(add(e(u), e(t)), e(q)), add(sub(e(t), e(u)), e(q)), sub(sub(e(t), e(u)), e(q))];
    f.forEach((x, j) => { S.set(c, x); Q[j].set(c, add(e(Q[j]), mul(e(S), e(S)))); });
  }
  q.set(c, sums(c, t, u, e(Q[0]), e(Q[1]), e(Q[2]), e(Q[3]))); // (the four sums; the first of the greatest)
  t.set(c, vmax(e(q), shuf(e(q), e(q), [2, 3, 2, 3]))); t.set(c, vmax(e(t), splat(e(t), 1)));
  e(q)(c); splat(e(t), 0)(c); c.f32x4ge().i32x4bitmask().i32(16).or().ctz().tee(n.i); // (16: a NaN — none)
  c.i32(2).and(); const flipG = c.if_();
  t.set(c, e(X)); X.set(c, shuf(e(t), e(Y), [0, 5, 2, 3])); Y.set(c, shuf(e(t), e(Y), [4, 1, 6, 7]));
  c.end(); void flipG;
  c.get(n.i).i32(1).and(); const flipB = c.if_();
  t.set(c, e(X)); X.set(c, shuf(e(t), e(Y), [0, 1, 6, 3])); Y.set(c, shuf(e(t), e(Y), [4, 5, 2, 7]));
  c.end(); void flipB;
  isBelow(e(len), 1 / 4096)(c); c.br_if(fitted); // (two neighbouring colors: the box's corners are the answer)
  // Newton's method: the texels projected on the segment, each at the nearest step; the endpoints moved to the least squares
  c.get(steps.i).i32(4).eq(); const four = c.if_(); S.set(c, f4(3)); INV.set(c, f4(0.3333333432674408)); c.else_(); S.set(c, f4(2)); INV.set(c, HALF); c.end(); void four;
  c.i32(8).set(it.i);
  const done = c.block(), loop = c.loop();
  D.set(c, sub(e(Y), e(X)));
  len.set(c, dot3(c, t, e(D), e(D)));
  isBelow(e(len), 1 / 4096)(c); c.br_if(done);
  D.set(c, mul(e(D), div(e(S), splat(e(len), 0))));
  // (E's locals are free here: the sums by channel of both derivatives, and of their own derivatives)
  const G = E; for (let k = 0; k < 8; k++) G[k].set(c, ZERO);
  const xs = [G[8], G[9], G[10]], ys = [G[11], G[12], G[13]], ds = [Q[0], Q[1], Q[2]];
  for (let ch = 0; ch < 3; ch++) { xs[ch].set(c, splat(e(X), ch)); ys[ch].set(c, splat(e(Y), ch)); ds[ch].set(c, splat(e(D), ch)); }
  for (let k = 0; k < 4; k++) {
    t.set(c, add(add(mul(sub(e(P[1][k]), e(xs[1])), e(ds[1])), mul(sub(e(P[0][k]), e(xs[0])), e(ds[0]))), mul(sub(e(P[2][k]), e(xs[2])), e(ds[2]))));
    t.set(c, vmax(vmin(cut(add(e(t), HALF)), e(S)), ZERO));
    u.set(c, mul(sub(e(S), e(t)), e(INV))); w.set(c, mul(e(t), e(INV)));          // the step's weights of X and Y
    q.set(c, mul(e(u), f4(0.125))); M.set(c, mul(e(w), f4(0.125)));
    G[3].set(c, add(e(G[3]), mul(e(q), e(u)))); G[7].set(c, add(e(G[7]), mul(e(M), e(w))));
    for (let ch = 0; ch < 3; ch++) {
      t.set(c, sub(add(mul(e(xs[ch]), e(u)), mul(e(ys[ch]), e(w))), e(P[ch][k])));
      G[ch].set(c, add(e(G[ch]), mul(e(q), e(t)))); G[4 + ch].set(c, add(e(G[4 + ch]), mul(e(M), e(t))));
    }
  }
  q.set(c, sums(c, t, u, e(G[0]), e(G[1]), e(G[2]), e(G[3]))); M.set(c, sums(c, t, u, e(G[4]), e(G[5]), e(G[6]), e(G[7])));
  const move = (V, g) => { splat(e(g), 3)(c); c.f32x4extractlane(0).f32c(0).f32gt(); const pos = c.if_(); V.set(c, add(e(V), mul(e(g), div(f4(-1), splat(e(g), 3))))); c.end(); void pos; };
  move(X, q); move(Y, M);
  vmax(mul(e(q), e(q)), mul(e(M), e(M)))(c); f4(1 / 65536)(c); c.f32x4lt().i32x4bitmask().i32(7).and().i32(7).eq().br_if(done);
  c.get(it.i).i32(1).sub().tee(it.i).br_if(loop);
  c.end(); void loop; c.end(); void done;
  c.end(); void fitted;
  // ---- the endpoints in 565, back to colors
  const to565 = (V, dst) => {
    op('i32x4trunc_sat_f32x4_s', add(mul(vmin(vmax(mul(e(V), LUM_INV), ZERO), ONE), Q565), HALF))(c); c.set(t.i);
    c.get(t.i).i32x4extractlane(0).i32(11).shl().get(t.i).i32x4extractlane(1).i32(5).shl().or().get(t.i).i32x4extractlane(2).or().set(dst.i);
  };
  const from565 = (src, V) => {
    ZERO(c); c.get(src.i).i32(11).shr_u().i32x4replacelane(0).get(src.i).i32(5).shr_u().i32(63).and().i32x4replacelane(1).get(src.i).i32(31).and().i32x4replacelane(2).f32x4convert_i32x4_s(); Q565_INV(c); c.f32x4mul(); LUM(c); c.f32x4mul().set(V.i);
  };
  to565(X, wa); to565(Y, wb);
  c.get(steps.i).i32(4).eq().get(wa.i).get(wb.i).eq().and(); const one = c.if_();
  c.get(OUT).get(wa.i).get(wb.i).i32(16).shl().or().i32store(0); c.get(OUT).i32(0).i32store(4); c.return_();
  c.end(); void one;
  from565(wa, X); from565(wb, Y);
  // (the order of the two words says the mode: the first greater, four colors)
  c.get(steps.i).i32(3).eq().get(wa.i).get(wb.i).le_u().ne(); const swap = c.if_();
  t.set(c, e(X)); X.set(c, e(Y)); Y.set(c, e(t)); c.get(wa.i).set(n.i).get(wb.i).set(wa.i).get(n.i).set(wb.i);
  c.end(); void swap;
  c.get(OUT).get(wa.i).get(wb.i).i32(16).shl().or().i32store(0);
  // ---- the indices
  c.get(steps.i).i32(4).eq(); const f2 = c.if_(); S.set(c, f4(3)); INV.set(c, f4(0.3333333432674408)); c.else_(); S.set(c, f4(2)); INV.set(c, HALF); c.end(); void f2;
  M.set(c, sub(e(Y), e(X))); // (the segment; D: it scaled so that a projection counts steps)
  c.get(wa.i).get(wb.i).ne(); const seg = c.if_(T.v128); mul(e(M), div(e(S), splat(dot3(c, t, e(M), e(M)), 0)))(c); c.else_(); ZERO(c); c.end(); void seg; c.set(D.i);
  if (dither) for (const x of E) x.set(c, ZERO);
  c.i32(0).set(bits.i);
  for (let i = 0; i < 16; i++) {
    const opaque = c.block();
    const keyed = c.block();
    c.get(steps.i).i32(3).eq().get(keyMask.i).i32(1 << i).and().i32(0).ne().and().eqz().br_if(keyed);
    c.i32(3).set(code.i).br(opaque);
    c.end(); void keyed;
    u.set(c, dither ? add(mul(texel(i), LUM), e(E[i])) : mul(texel(i), LUM));
    q.set(c, vmax(vmin(cut(add(dot3(c, t, sub(e(u), e(X)), e(D)), HALF)), e(S)), ZERO));
    // step 0, the last, or between: the code 0, 1, 1 + step
    c.get(q.i).i32x4trunc_sat_f32x4_s().i32x4extractlane(0).set(n.i);
    c.i32(1).get(n.i).i32(1).add().i32(0).get(n.i).select().get(n.i).get(steps.i).i32(1).sub().eq().select().set(code.i);
    if (dither) { w.set(c, sub(e(u), add(e(X), mul(e(M), mul(splat(e(q), 0), e(INV)))))); diffuse(c, E, i, e(w)); }
    c.end(); void opaque;
    c.get(bits.i).get(code.i).i32(2 * i).shl().or().set(bits.i);
  }
  c.get(OUT).get(bits.i).i32store(4);
  return { c, types: lo.types };
}

const quarter = (rows, i) => (c) => { const k = i & 3; rows[i >> 2](c); rows[i >> 2](c); c.i8x16shuffle([0, 1, 2, 3].flatMap(() => [4 * k, 4 * k + 1, 4 * k + 2, 4 * k + 3])); };
/** the alphas of the 16 texels at px, by rows, in A (t0, t1: scratch) */
function loadAlphas(c, px, A, t0, t1) {
  const texel = (i) => (cc) => cc.get(px).v128load(16 * i);
  for (let r = 0; r < 4; r++) {
    t0.set(c, shuf(texel(4 * r), texel(4 * r + 1), [3, 7, 3, 7])); t1.set(c, shuf(texel(4 * r + 2), texel(4 * r + 3), [3, 7, 3, 7]));
    A[r].set(c, shuf(e(t0), e(t1), [0, 1, 4, 5]));
  }
}

/** bc1(out, px, flags): DXT1, its alpha one bit (texels under 0.5 transparent), diffused as well with `flags` */
function bc1(color, colorDither) {
  const c = new Code(), lo = new Locals(3), OUT = 0, PX = 1, FLAGS = 2;
  const A = lo.vs(4), t0 = lo.v(), t1 = lo.v(), E = lo.vs(16), t = lo.v(), q = lo.v();
  loadAlphas(c, PX, A, t0, t1);
  const args = () => { c.get(PX).get(OUT).i32(1).get(FLAGS); for (const a of A) c.get(a.i); };
  c.get(FLAGS).eqz(); const plain = c.if_(); args(); c.call(color).return_(); c.end(); void plain;
  for (const x of E) x.set(c, ZERO);
  const Z = lo.vs(4);
  for (let i = 0; i < 16; i++) {
    t.set(c, add(quarter(A.map(e), i), e(E[i])));
    q.set(c, cut(add(e(t), HALF)));
    diffuse(c, E, i, sub(e(t), e(q)));
    Z[i & 3].set(c, e(q));
    if ((i & 3) === 3) A[i >> 2].set(c, shuf(shuf(e(Z[0]), e(Z[1]), [0, 4, 0, 4]), shuf(e(Z[2]), e(Z[3]), [0, 4, 0, 4]), [0, 1, 4, 5]));
  }
  args(); c.call(colorDither);
  return { c, types: lo.types };
}

/** bc2(out, px, flags): DXT3, four bits of alpha a texel, then the color block */
function bc2(color, colorDither) {
  const c = new Code(), lo = new Locals(3), OUT = 0, PX = 1, FLAGS = 2;
  const A = lo.vs(4), t0 = lo.v(), t1 = lo.v(), E = lo.vs(16), t = lo.v(), q = lo.v(), bits = lo.i();
  loadAlphas(c, PX, A, t0, t1);
  c.get(FLAGS); const d = c.if_();
  for (const x of E) x.set(c, ZERO);
  for (let half = 0; half < 2; half++) {
    c.i32(0).set(bits.i);
    for (let i = 8 * half; i < 8 * half + 8; i++) {
      t.set(c, add(quarter(A.map(e), i), e(E[i])));
      q.set(c, cut(add(mul(e(t), f4(15)), HALF)));
      c.get(bits.i).get(q.i).i32x4trunc_sat_f32x4_s().i32x4extractlane(0).i32(28).shl().i32(28 - 4 * (i & 7)).shr_u().or().set(bits.i);
      diffuse(c, E, i, sub(e(t), mul(e(q), f4(0.06666667014360428))));
    }
    c.get(OUT).get(bits.i).i32store(4 * half);
  }
  c.else_();
  for (let half = 0; half < 2; half++) {
    c.i32(0);
    for (let r = 0; r < 2; r++) {
      op('i32x4trunc_sat_f32x4_s', add(mul(e(A[2 * half + r]), f4(15)), HALF))(c); c.set(t.i);
      for (let x = 0; x < 4; x++) c.get(t.i).i32x4extractlane(x).i32(15).and().i32(4 * (4 * r + x)).shl().or();
    }
    c.set(bits.i).get(OUT).get(bits.i).i32store(4 * half);
  }
  c.end(); void d;
  c.get(FLAGS); const k = c.if_();
  for (const f of [colorDither, color]) { c.get(PX).get(OUT).i32(8).add().i32(0).get(FLAGS); for (const a of A) c.get(a.i); c.call(f); if (f === colorDither) c.else_(); }
  c.end(); void k;
  return { c, types: lo.types };
}

/** bc3(out, px, flags): DXT5, two alphas and three bits a texel, then the color block */
function bc3(color, colorDither) {
  const c = new Code(), lo = new Locals(3), OUT = 0, PX = 1, FLAGS = 2;
  const A = lo.vs(4), P = lo.vs(4), t0 = lo.v(), t1 = lo.v(), E = lo.vs(16), Z = lo.vs(4), t = lo.v(), q = lo.v(), u = lo.v(), w = lo.v(), X = lo.v(), Y = lo.v(), S = lo.v(), INV = lo.v(), sc = lo.v(), g = lo.v();
  const steps = lo.i(), n = lo.i(), ba = lo.i(), bb = lo.i(), bits = lo.i(), it = lo.i(), code = lo.i(), six = lo.v();
  const G = E.slice(0, 4);
  loadAlphas(c, PX, A, t0, t1);
  c.get(FLAGS); const k = c.if_();
  for (const f of [colorDither, color]) { c.get(PX).get(OUT).i32(8).add().i32(0).get(FLAGS); for (const a of A) c.get(a.i); c.call(f); if (f === colorDither) c.else_(); }
  c.end(); void k;
  // the alphas in 8 bits
  const q255 = (x) => mul(cut(add(mul(x, f4(255)), HALF)), f4(0.003921568859368563));
  c.get(FLAGS); const d = c.if_();
  for (const x of E) x.set(c, ZERO);
  for (let i = 0; i < 16; i++) {
    t.set(c, add(quarter(A.map(e), i), e(E[i])));
    q.set(c, q255(e(t)));
    diffuse(c, E, i, sub(e(t), e(q)));
    Z[i & 3].set(c, e(q));
    if ((i & 3) === 3) P[i >> 2].set(c, shuf(shuf(e(Z[0]), e(Z[1]), [0, 4, 0, 4]), shuf(e(Z[2]), e(Z[3]), [0, 4, 0, 4]), [0, 1, 4, 5]));
  }
  c.else_(); for (let r = 0; r < 4; r++) P[r].set(c, q255(e(A[r]))); c.end(); void d;
  // the least and greatest (with the first texel's own alpha, as the library starts from it)
  const ends = (f, rows) => { t.set(c, f(f(rows[0], rows[1]), f(rows[2], rows[3]))); t.set(c, f(e(t), shuf(e(t), e(t), [2, 3, 2, 3]))); return splat(f(e(t), splat(e(t), 1)), 0); };
  X.set(c, vmin(ends(vmin, P.map(e)), splat(e(A[0]), 0))); Y.set(c, vmax(ends(vmax, P.map(e)), splat(e(A[0]), 0)));
  const flat = (a, b) => { c.get(OUT); a(); c.i32store8(0); c.get(OUT); b(); c.i32store8(1); c.get(OUT).i32(0).i32store16(2); c.get(OUT).i32(0).i32store(4); };
  lane0(e(X))(c); c.f32c(1).f32eq(); const solid = c.if_(); flat(() => c.i32(255), () => c.i32(255)); c.return_(); c.end(); void solid;
  // a block reaching 0 or 1: six levels between its own extremes, 0 and 1 beside them; else eight
  lane0(e(X))(c); c.f32c(0).f32eq(); lane0(e(Y))(c); c.f32c(1).f32eq().or().set(n.i);
  c.i32(6).i32(8).get(n.i).select().set(steps.i);
  c.get(n.i); const s6 = c.if_();
  S.set(c, f4(5)); INV.set(c, f4(0.20000000298023224)); six.set(c, (cc) => cc.v128const(new Uint8Array(16).fill(255)));
  // (the extremes strictly between 0 and 1; 1 and 0 when there are none)
  const inside = (r, out) => (cc) => { f4(out)(cc); e(P[r])(cc); e(P[r])(cc); ZERO(cc); cc.f32x4le(); e(P[r])(cc); ONE(cc); cc.f32x4ge().v128or().v128bitselect(); };
  X.set(c, vmin(ends(vmin, [0, 1, 2, 3].map((r) => inside(r, 1))), ONE)); Y.set(c, vmax(ends(vmax, [0, 1, 2, 3].map((r) => inside(r, 0))), ZERO));
  c.else_();
  S.set(c, f4(7)); INV.set(c, f4(0.1428571492433548)); six.set(c, ZERO);
  X.set(c, vmin(ends(vmin, P.map(e)), ONE)); Y.set(c, vmax(ends(vmax, P.map(e)), ZERO));
  c.end(); void s6;
  // The library's step toward the least squares, in one dimension. It has two mistakes, kept so that a texture is the one
  // the library makes: the difference is taken the wrong way round (texel less level: the ends move apart a little instead of
  // together, and the test below ends the search after that step), and the weight of Y at the last of eight levels is 8 / 7.
  c.i32(8).set(it.i);
  const done = c.block(), loop = c.loop();
  g.set(c, sub(e(Y), e(X)));
  isBelow(e(g), 1 / 256)(c); c.br_if(done);
  sc.set(c, div(e(S), e(g)));
  for (const x of G) x.set(c, ZERO);
  for (let r = 0; r < 4; r++) {
    t.set(c, vmax(vmin(cut(add(mul(sub(e(P[r]), e(X)), e(sc)), HALF)), e(S)), ZERO));
    u.set(c, mul(sub(e(S), e(t)), e(INV)));
    w.set(c, mul(e(t), e(INV)));
    // (8 / 7 at level 7)
    w.set(c, (cc) => { f4(1.1428571939468384)(cc); e(w)(cc); e(t)(cc); f4(7)(cc); cc.f32x4eq().v128bitselect(); });
    // the texels that count: with six levels, not those nearer to 0 or to 1
    q.set(c, (cc) => { // (left out)
      e(P[r])(cc); e(X)(cc); cc.f32x4le(); e(P[r])(cc); mul(e(X), HALF)(cc); cc.f32x4le().v128and();
      mul(sub(e(P[r]), e(X)), e(sc))(cc); e(S)(cc); cc.f32x4ge(); e(P[r])(cc); mul(add(e(Y), ONE), HALF)(cc); cc.f32x4ge().v128and().v128or(); e(six)(cc); cc.v128and();
    });
    const kept = (x) => (cc) => { x(cc); e(q)(cc); cc.v128andnot(); };
    u.set(c, kept(e(u))); w.set(c, kept(e(w)));
    q.set(c, sub(e(P[r]), add(mul(e(u), e(X)), mul(e(w), e(Y)))));
    G[0].set(c, add(e(G[0]), mul(e(u), e(q)))); G[1].set(c, add(e(G[1]), mul(e(u), e(u))));
    G[2].set(c, add(e(G[2]), mul(e(w), e(q)))); G[3].set(c, add(e(G[3]), mul(e(w), e(w))));
  }
  q.set(c, sums(c, t, u, e(G[0]), e(G[1]), e(G[2]), e(G[3])));
  for (const [V, a, b] of [[X, 0, 1], [Y, 2, 3]]) { lane0(splat(e(q), b))(c); c.f32c(0).f32gt(); const pos = c.if_(); V.set(c, sub(e(V), div(splat(e(q), a), splat(e(q), b)))); c.end(); void pos; }
  lane0(e(X))(c); lane0(e(Y))(c); c.f32gt(); const cross = c.if_(); t.set(c, e(X)); X.set(c, e(Y)); Y.set(c, e(t)); c.end(); void cross;
  mul(e(q), e(q))(c); f4(1 / 64)(c); c.f32x4lt().i32x4bitmask().i32(5).and().i32(5).eq().br_if(done);
  c.get(it.i).i32(1).sub().tee(it.i).br_if(loop);
  c.end(); void loop; c.end(); void done;
  const byte = (V) => (cc) => { op('i32x4trunc_sat_f32x4_s', add(mul(vmin(vmax(e(V), ZERO), ONE), f4(255)), HALF))(cc); cc.i32x4extractlane(0); };
  byte(X)(c); c.set(ba.i); byte(Y)(c); c.set(bb.i);
  c.get(steps.i).i32(8).eq().get(ba.i).get(bb.i).eq().and(); const same = c.if_(); flat(() => c.get(ba.i), () => c.get(bb.i)); c.return_(); c.end(); void same;
  // (eight levels: the greater byte first)
  c.get(steps.i).i32(8).eq(); const sw = c.if_(); c.get(ba.i).set(n.i).get(bb.i).set(ba.i).get(n.i).set(bb.i); c.end(); void sw;
  c.get(OUT).get(ba.i).i32store8(0); c.get(OUT).get(bb.i).i32store8(1);
  const level = (b) => (cc) => { cc.get(b.i).i32x4splat().f32x4convert_i32x4_s(); f4(0.003921568859368563)(cc); cc.f32x4mul(); };
  X.set(c, level(ba)); Y.set(c, level(bb)); g.set(c, sub(e(Y), e(X)));
  c.get(ba.i).get(bb.i).ne(); const seg = c.if_(T.v128); div(e(S), e(g))(c); c.else_(); ZERO(c); c.end(); void seg; c.set(sc.i);
  for (const x of E) x.set(c, ZERO);
  for (let half = 0; half < 2; half++) {
    c.i32(0).set(bits.i);
    for (let i = 8 * half; i < 8 * half + 8; i++) {
      t.set(c, add(quarter(A.map(e), i), e(E[i])));
      u.set(c, mul(sub(e(t), e(X)), e(sc)));
      q.set(c, vmax(vmin(cut(add(e(u), HALF)), e(S)), ZERO));
      c.get(q.i).i32x4trunc_sat_f32x4_s().i32x4extractlane(0).set(n.i);
      c.i32(1).get(n.i).i32(1).add().i32(0).get(n.i).select().get(n.i).get(steps.i).i32(1).sub().eq().select().set(code.i);
      w.set(c, add(e(X), mul(e(g), mul(e(q), e(INV)))));
      c.get(steps.i).i32(6).eq(); const lev = c.if_();
      lane0(e(u))(c); c.f32c(0).f32le(); lane0(e(t))(c); lane0(mul(e(X), HALF))(c); c.f32le().and(); const z = c.if_(); c.i32(6).set(code.i); w.set(c, ZERO); c.end(); void z;
      lane0(e(u))(c); lane0(e(S))(c); c.f32ge(); lane0(e(t))(c); lane0(mul(add(e(Y), ONE), HALF))(c); c.f32ge().and(); const o = c.if_(); c.i32(7).set(code.i); w.set(c, ONE); c.end(); void o;
      c.end(); void lev;
      c.get(bits.i).get(code.i).i32(3 * (i & 7)).shl().or().set(bits.i);
      c.get(FLAGS); const df = c.if_(); w.set(c, sub(e(t), e(w))); diffuse(c, E, i, e(w)); c.end(); void df;
    }
    c.get(OUT).get(bits.i).i32store16(2 + 3 * half); c.get(OUT).get(bits.i).i32(16).shr_u().i32store8(4 + 3 * half);
  }
  return { c, types: lo.types };
}

/**
 * Add the encoder's functions to module `m` (ModuleBuilder, its memory imported): the function indices of bc1, bc2 and
 * bc3, each (out, px, flags): the block at `out` (8 or 16 bytes) of the 16 RGBA float texels at `px`; flags non-zero:
 * with error diffusion.
 */
export function addDxtFunctions(m) {
  const COLOR = [T.i32, T.i32, T.i32, T.i32, T.v128, T.v128, T.v128, T.v128], ENTRY = [T.i32, T.i32, T.i32];
  const make = (params, f, name) => m.func(params, [], f.types, f.c, name);
  const color = make(COLOR, colorBlock(false), 'dxt_color'), colorDither = make(COLOR, colorBlock(true), 'dxt_color_dither');
  return { bc1: make(ENTRY, bc1(color, colorDither), 'dxt_bc1'), bc2: make(ENTRY, bc2(color, colorDither), 'dxt_bc2'), bc3: make(ENTRY, bc3(color, colorDither), 'dxt_bc3') };
}
