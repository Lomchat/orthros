// WebAssembly SIMD Vertex Shader compiler (src/gfx/soft/):
// Compiles both Direct3D 8/9 Fixed-Function vertex pipelines (RHW, 3D transforms, skinning blend,
// unrolled Directional/Point/Spot lighting with specular, vertex fog, texcoord gen & transform)
// and programmable SM 1.x / 2.x / 3.0 vertex shader bytecode into 4-vertex-wide SoA f32x4 WASM
// batch functions.
import { ModuleBuilder, SoftCode, T, addLog2Func, addExp2Func, addPowFunc, addSinFunc, addCosFunc } from './wasm-ext.js';
import { MIN_PAGES, MAX_PAGES } from './arena.js';
import { semName } from '../d3d9-shaders.js';

/** Output vertex struct size in bytes (13 vec4s: oPos, oD0, oD1, oFog/oPts/clipCode, oT0..oT7, pre-projected scr). */
export const OUT_VERT_BYTES = 208;
export const OV = Object.freeze({
  POS: 0,
  D0: 16,
  D1: 32,
  FOG_PTS: 48,
  CLIP: 56,  // i32 precomputed 11-bit frustum/guard-band clip code
  TEX0: 64,  // oT[k] at 64 + k * 16
  SCR: 192,  // [x_4 (i32), y_4 (i32), sz (f32), rhw (f32)] pre-projected in 4-wide SIMD
});

// Fixed-function uniform block byte offsets (packed once per draw by SoftDevice)
export const FFU = Object.freeze({
  WORLD0: 0,     // 4 * 64B = 256B
  VIEW: 256,     // 64B
  PROJ: 320,     // 64B
  WVP: 384,      // 64B (premultiplied world0 * view * proj)
  WV: 448,       // 64B (premultiplied world0 * view)
  NMAT: 512,     // 48B (3 vec4 rows of inverse-transpose(mat3(WV)) or mat3(WV))
  TEXMAT0: 560,  // 8 * 64B = 512B
  MAT: 1072,     // 5 * 16B = 80B (diffuse, ambient, specular, emissive, [power,0,0,0])
  AMBIENT: 1152, // 16B
  FOG: 1168,     // 16B (start, end, density, invRange)
  VIEWPORT: 1184,// 32B (x, y, w, h, minZ, maxZ, pointSize, 0)
  LIGHTS: 1216,  // 8 * 112B = 896B (7 vec4s per light, view space)
  BYTES: 2112,
});

// Programmable VS uniform block byte offsets
export const SHU = Object.freeze({
  VC: 0,         // 256 * 16B = 4096B
  VCI: 4096,     // 16 * 16B = 256B
  VCB: 4352,     // 16 * 4B = 64B
  VIEWPORT: 4416,// 32B (x, y, w, h, minZ, maxZ, pointSize, 0)
  BYTES: 4448,
});

const FVF_SEM = { pos: semName(0, 0), blendweight: semName(1, 0), blendindices: semName(2, 0), normal: semName(3, 0), psize: semName(4, 0), diffuse: semName(10, 0), specular: semName(10, 1) };
for (let i = 0; i < 8; i++) FVF_SEM['tex' + i] = semName(5, i);

const LIGHT_POINT = 1, LIGHT_SPOT = 2, LIGHT_DIR = 3;

// ---- Bytecode iterator (matches src/gfx/d3d9-shaders.js)
const regType = (tok) => ((tok >> 28) & 7) | ((tok >> 8) & 0x18);
const f32Tmp = new Float32Array(1), u32Tmp = new Uint32Array(f32Tmp.buffer);
const asFloat = (v) => { u32Tmp[0] = v >>> 0; return f32Tmp[0]; };
const NO_DST_OPS = new Set([25, 26, 27, 28, 29, 30, 38, 39, 40, 41, 42, 43, 44, 45, 96]);

function parseVsInstructions(code) {
  const out = [];
  let i = 1;
  while (i < code.length) {
    const t = code[i] >>> 0;
    if (t === 0x0000ffff) break;
    if ((t & 0xffff) === 0xfffe) { i += ((t >> 16) & 0x7fff) + 1; continue; }
    const op = t & 0xffff, ctrl = (t >> 16) & 0xff, len = (t >> 24) & 0xf;
    if (op === 0xfffd) { i++; continue; }
    const args = [];
    let j = i + 1;
    const n = len || (op === 81 || op === 48 ? 5 : op === 47 ? 2 : 0);
    if (n) { for (let k = 0; k < n; k++) args.push(code[j + k] >>> 0); j += n; }
    else { while (j < code.length && (code[j] >>> 31) === 1) { args.push(code[j] >>> 0); j++; } }
    out.push({ op, ctrl, args });
    i = j;
  }
  return out;
}

/**
 * Helper: local allocator for a SoftCode function body.
 * Tracks typed locals beyond the function parameters.
 */
class LocalAlloc {
  constructor(numParams) {
    this.next = numParams;
    this.types = [];
  }
  alloc(type) { const id = this.next++; this.types.push(type); return id; }
  i32() { return this.alloc(T.i32); }
  f32() { return this.alloc(T.f32); }
  v128() { return this.alloc(T.v128); }
  vec4() { return [this.v128(), this.v128(), this.v128(), this.v128()]; }
}

/**
 * Precompute base vertex byte addresses for the 4 active lanes of each referenced stream ONCE per batch.
 * Eliminates redundant `base + vi[lane] * stride` multiplies across all attributes & components.
 */
function prepareStreamAddrs(c, L, streamSet, vi, streamPtrsPtr, streamStridesPtr, tmpBase, tmpStride) {
  const sAddrs = new Map();
  for (const sn of streamSet) {
    const valid = L.i32();
    const a = [L.i32(), L.i32(), L.i32(), L.i32()];
    c.get(streamPtrsPtr).i32load(sn * 4).tee(tmpBase).i32(0).ne().tee(valid).if_();
      c.get(streamStridesPtr).i32load(sn * 4).set(tmpStride);
      for (let lane = 0; lane < 4; lane++) {
        c.get(tmpBase).get(vi[lane]).get(tmpStride).mul().add().set(a[lane]);
      }
    c.end();
    sAddrs.set(sn, { valid, a });
  }
  return sAddrs;
}

/**
 * Emit loading 4 vertices' attribute `attr` using precomputed stream addresses `sAddr` into 4 SoA v128 locals `dst[0..3]`.
 * Uses 64-bit/128-bit vector loads + SIMD transpose for float2/float3/float4 (2x-4x fewer loads!).
 */
function emitLoadAttr4(c, L, attr, sAddr, dst, tmpVal, t0, t1, t2, t3) {
  const comps = Math.min(4, attr.comps);
  const kind = attr.type;
  const off = attr.offset;
  const { valid, a } = sAddr;

  const initDefaults = (fromComp) => {
    for (let k = fromComp; k < 4; k++) {
      c.f32x4const(k === 3 ? 1.0 : 0.0).set(dst[k]);
    }
  };

  c.get(valid).eqz().if_();
    initDefaults(0);
  c.else_();
  if (kind === 'float') {
    if (comps === 4) {
      // 4 x v128load + 4x4 transpose (4 loads instead of 16!)
      c.get(a[0]).v128load(off).set(t0);
      c.get(a[1]).v128load(off).set(t1);
      c.get(a[2]).v128load(off).set(t2);
      c.get(a[3]).v128load(off).set(t3);
      c.get(t0).get(t1).i32x4shuffle(0, 4, 1, 5).set(dst[0]); // x0,x1,y0,y1
      c.get(t2).get(t3).i32x4shuffle(0, 4, 1, 5).set(dst[1]); // x2,x3,y2,y3
      c.get(t0).get(t1).i32x4shuffle(2, 6, 3, 7).set(dst[2]); // z0,z1,w0,w1
      c.get(t2).get(t3).i32x4shuffle(2, 6, 3, 7).set(dst[3]); // z2,z3,w2,w3
      c.get(dst[0]).get(dst[1]).i32x4shuffle(0, 1, 4, 5).set(t0);
      c.get(dst[0]).get(dst[1]).i32x4shuffle(2, 3, 6, 7).set(t1);
      c.get(dst[2]).get(dst[3]).i32x4shuffle(0, 1, 4, 5).set(t2);
      c.get(dst[2]).get(dst[3]).i32x4shuffle(2, 3, 6, 7).set(t3);
      c.get(t0).set(dst[0]); c.get(t1).set(dst[1]); c.get(t2).set(dst[2]); c.get(t3).set(dst[3]);
    } else if (comps === 3) {
      // Exact 12-byte safe load: 4 x load64 (xy) + 4 x load32 (z) (8 loads instead of 12!)
      c.get(a[0]).v128load64zero(off).set(t0);
      c.get(a[1]).get(t0).v128load64lane(off, 1).set(t0); // [x0,y0,x1,y1]
      c.get(a[2]).v128load64zero(off).set(t1);
      c.get(a[3]).get(t1).v128load64lane(off, 1).set(t1); // [x2,y2,x3,y3]
      c.get(t0).get(t1).i32x4shuffle(0, 2, 4, 6).set(dst[0]);
      c.get(t0).get(t1).i32x4shuffle(1, 3, 5, 7).set(dst[1]);
      c.get(a[0]).v128load32zero(off + 8).set(dst[2]);
      c.get(a[1]).get(dst[2]).v128load32lane(off + 8, 1).set(dst[2]);
      c.get(a[2]).get(dst[2]).v128load32lane(off + 8, 2).set(dst[2]);
      c.get(a[3]).get(dst[2]).v128load32lane(off + 8, 3).set(dst[2]);
      c.f32x4const(1.0).set(dst[3]);
    } else if (comps === 2) {
      // 4 x load64 + 2 shuffles (4 loads instead of 8!)
      c.get(a[0]).v128load64zero(off).set(t0);
      c.get(a[1]).get(t0).v128load64lane(off, 1).set(t0);
      c.get(a[2]).v128load64zero(off).set(t1);
      c.get(a[3]).get(t1).v128load64lane(off, 1).set(t1);
      c.get(t0).get(t1).i32x4shuffle(0, 2, 4, 6).set(dst[0]);
      c.get(t0).get(t1).i32x4shuffle(1, 3, 5, 7).set(dst[1]);
      c.f32x4const(0.0).set(dst[2]);
      c.f32x4const(1.0).set(dst[3]);
    } else {
      c.get(a[0]).v128load32zero(off).set(dst[0]);
      c.get(a[1]).get(dst[0]).v128load32lane(off, 1).set(dst[0]);
      c.get(a[2]).get(dst[0]).v128load32lane(off, 2).set(dst[0]);
      c.get(a[3]).get(dst[0]).v128load32lane(off, 3).set(dst[0]);
      initDefaults(1);
    }
  } else if (kind === 'color') {
    c.get(a[0]).v128load32zero(off).set(t0);
    c.get(a[1]).get(t0).v128load32lane(off, 1).set(t0);
    c.get(a[2]).get(t0).v128load32lane(off, 2).set(t0);
    c.get(a[3]).get(t0).v128load32lane(off, 3).set(t0);
    const inv255 = 1 / 255;
    c.get(t0).i32(16).i32x4shr_u().i32x4const(0xff).v128and().f32x4convert_i32x4_u().f32x4const(inv255).f32x4mul().set(dst[0]);
    c.get(t0).i32(8).i32x4shr_u().i32x4const(0xff).v128and().f32x4convert_i32x4_u().f32x4const(inv255).f32x4mul().set(dst[1]);
    c.get(t0).i32x4const(0xff).v128and().f32x4convert_i32x4_u().f32x4const(inv255).f32x4mul().set(dst[2]);
    c.get(t0).i32(24).i32x4shr_u().f32x4convert_i32x4_u().f32x4const(inv255).f32x4mul().set(dst[3]);
  } else if (kind === 'ubyte4' || kind === 'ubyte4n') {
    c.get(a[0]).v128load32zero(off).set(t0);
    c.get(a[1]).get(t0).v128load32lane(off, 1).set(t0);
    c.get(a[2]).get(t0).v128load32lane(off, 2).set(t0);
    c.get(a[3]).get(t0).v128load32lane(off, 3).set(t0);
    const scale = kind === 'ubyte4n' ? (1 / 255) : 1.0;
    for (let k = 0; k < 4; k++) {
      c.get(t0);
      if (k > 0) c.i32(k * 8).i32x4shr_u();
      if (k < 3) c.i32x4const(0xff).v128and();
      c.f32x4convert_i32x4_u();
      if (scale !== 1.0) c.f32x4const(scale).f32x4mul();
      c.set(dst[k]);
    }
  } else if (kind === 'short' || kind === 'shortn' || kind === 'ushortn') {
    const scale = kind === 'shortn' ? (1 / 32767) : kind === 'ushortn' ? (1 / 65535) : 1.0;
    for (let k = 0; k < comps; k++) {
      c.f32x4const(0).set(dst[k]);
      for (let lane = 0; lane < 4; lane++) {
        c.get(dst[k]).get(a[lane]);
        if (kind === 'ushortn') c.i32load16u(off + k * 2).f32convert_i32_u();
        else c.i32load16s(off + k * 2).f32convert_i32_s();
        if (scale !== 1.0) c.f32c(scale).f32mul();
        c.f32x4replacelane(lane).set(dst[k]);
      }
    }
    initDefaults(comps);
  } else if (kind === 'half') {
    for (let k = 0; k < comps; k++) {
      c.f32x4const(0).set(dst[k]);
      for (let lane = 0; lane < 4; lane++) {
        c.get(dst[k]).get(a[lane]).i32load16u(off + k * 2).set(tmpVal);
        c.get(tmpVal).i32(0x7c00).and().eqz().if_(T.f32);
        c.f32c(0.0);
        c.else_();
        c.get(tmpVal).i32(0x8000).and().i32(16).shl()
          .get(tmpVal).i32(10).shr_u().i32(31).and().i32(112).add().i32(23).shl().or()
          .get(tmpVal).i32(1023).and().i32(13).shl().or()
          .f32reinterpret_i32();
        c.end();
        c.f32x4replacelane(lane).set(dst[k]);
      }
    }
    initDefaults(comps);
  } else {
    initDefaults(0);
  }
  c.end();
}

/**
 * Compute 11-bit frustum/guard-band clip code & pre-projected screen coords (x_4, y_4, sz, rhw)
 * in 4-wide SIMD while oPos is still hot in XMM registers!
 * Stores clipCode in OV.CLIP (via OV.FOG_PTS) and [x_4, y_4, sz, rhw] in OV.SCR.
 */
function emitClipAndPreProject(c, oPos, oFog, oPts, isRhw, uPtr, vpOff, outPtr, t0, t1, t2, t3, p0, p1, p2, p3) {
  if (isRhw) {
    c.i32x4const(0).set(p0); // clipCode = 0
    emitStoreVec4Transposed(c, [oFog, oPts, p0, p0], outPtr, OV.FOG_PTS, t0, t1, t2, t3);
    c.get(oPos[0]).f32x4const(16.0).f32x4mul().f32x4nearest().i32x4trunc_sat_f32x4_s().set(p0);
    c.get(oPos[1]).f32x4const(16.0).f32x4mul().f32x4nearest().i32x4trunc_sat_f32x4_s().set(p1);
    emitStoreVec4Transposed(c, [p0, p1, oPos[2], oPos[3]], outPtr, OV.SCR, t0, t1, t2, t3);
    return;
  }
  const cx = oPos[0], cy = oPos[1], cz = oPos[2], cw = oPos[3];
  // 11-bit clipCode across 4 vertices simultaneously (zero scalar branches!)
  c.get(cw).f32x4const(4.0).f32x4mul().set(t0); // 4*w
  c.get(cw).f32x4neg().set(t1);                 // -w
  c.get(t0).f32x4neg().set(t2);                 // -4*w
  c.get(cz).f32x4const(0.0).f32x4lt().i32x4const(1).v128and()
    .get(cz).get(cw).f32x4gt().i32x4const(2).v128and().v128or()
    .get(cx).get(t1).f32x4lt().i32x4const(4).v128and().v128or()
    .get(cx).get(cw).f32x4gt().i32x4const(8).v128and().v128or()
    .get(cy).get(t1).f32x4lt().i32x4const(16).v128and().v128or()
    .get(cy).get(cw).f32x4gt().i32x4const(32).v128and().v128or()
    .get(cx).get(t2).f32x4lt().i32x4const(64).v128and().v128or()
    .get(cx).get(t0).f32x4gt().i32x4const(128).v128and().v128or()
    .get(cy).get(t2).f32x4lt().i32x4const(256).v128and().v128or()
    .get(cy).get(t0).f32x4gt().i32x4const(512).v128and().v128or()
    .get(cw).f32x4const(1e-7).f32x4le().i32x4const(1024).v128and().v128or()
    .set(p0);
  c.i32x4const(0).set(p1);
  emitStoreVec4Transposed(c, [oFog, oPts, p0, p1], outPtr, OV.FOG_PTS, t0, t1, t2, t3);

  // Bit-exact IEEE-754 viewport transform & 28.4 fixed-point snapping (matches geometry.js projectVert!)
  c.f32x4const(1.0).get(cw).f32x4div().set(p3); // rhw
  c.get(uPtr).v128load32splat(vpOff)
    .get(cx).get(p3).f32x4mul().f32x4const(0.5).f32x4mul().f32x4const(0.5).f32x4add()
    .get(uPtr).v128load32splat(vpOff + 8).f32x4mul().f32x4add()
    .f32x4const(16.0).f32x4mul().f32x4nearest().i32x4trunc_sat_f32x4_s().set(p0); // x_4
  c.get(uPtr).v128load32splat(vpOff + 4)
    .f32x4const(0.5).get(cy).get(p3).f32x4mul().f32x4const(0.5).f32x4mul().f32x4sub()
    .get(uPtr).v128load32splat(vpOff + 12).f32x4mul().f32x4add()
    .f32x4const(16.0).f32x4mul().f32x4nearest().i32x4trunc_sat_f32x4_s().set(p1); // y_4
  c.get(uPtr).v128load32splat(vpOff + 16)
    .get(cz).get(p3).f32x4mul()
    .get(uPtr).v128load32splat(vpOff + 20).get(uPtr).v128load32splat(vpOff + 16).f32x4sub().f32x4mul().f32x4add()
    .set(p2); // sz
  emitStoreVec4Transposed(c, [p0, p1, p2, p3], outPtr, OV.SCR, t0, t1, t2, t3);
}

/**
 * Store a SoA vec4 (4 v128s: x[4], y[4], z[4], w[4]) transposed into 4 consecutive
 * output vertex structs at `outPtr + lane * OUT_VERT_BYTES + fieldOff`.
 * Uses 4x4 v128 transpose via i8x16.shuffle (only 8 shuffle ops + 4 aligned v128.stores!).
 */
function emitStoreVec4Transposed(c, vec, outPtr, fieldOff, t0, t1, t2, t3) {
  // vec = [vx, vy, vz, vw] where vx = [x0, x1, x2, x3], etc.
  // Step 1: interleave pairs:
  //   t0 = [x0, y0, x1, y1], t1 = [x2, y2, x3, y3]
  //   t2 = [z0, w0, z1, w1], t3 = [z2, w2, z3, w3]
  c.get(vec[0]).get(vec[1]).i32x4shuffle(0, 4, 1, 5).set(t0);
  c.get(vec[0]).get(vec[1]).i32x4shuffle(2, 6, 3, 7).set(t1);
  c.get(vec[2]).get(vec[3]).i32x4shuffle(0, 4, 1, 5).set(t2);
  c.get(vec[2]).get(vec[3]).i32x4shuffle(2, 6, 3, 7).set(t3);
  // Step 2: combine into AoS rows for vertex 0..3 and store!
  c.get(outPtr).get(t0).get(t2).i32x4shuffle(0, 1, 4, 5).v128store(fieldOff);
  c.get(outPtr).get(t0).get(t2).i32x4shuffle(2, 3, 6, 7).v128store(OUT_VERT_BYTES + fieldOff);
  c.get(outPtr).get(t1).get(t3).i32x4shuffle(0, 1, 4, 5).v128store(OUT_VERT_BYTES * 2 + fieldOff);
  c.get(outPtr).get(t1).get(t3).i32x4shuffle(2, 3, 6, 7).v128store(OUT_VERT_BYTES * 3 + fieldOff);
}

/** Emit mat4 * vec4 (column-major D3D/GLSL matrix at `uPtr + matOff` in memory: col j is at matOff + j*16). */
function emitMat4MulVec4(c, uPtr, matOff, v, dst, hasW = true) {
  // result[r] = m[0*4+r]*vx + m[1*4+r]*vy + m[2*4+r]*vz + m[3*4+r]*(hasW ? vw : 1)
  for (let r = 0; r < 4; r++) {
    c.get(uPtr).v128load32splat(matOff + r * 4).get(v[0]).f32x4mul().set(dst[r]);
    c.fma(() => c.get(uPtr).v128load32splat(matOff + 16 + r * 4), () => c.get(v[1]), () => c.get(dst[r])).set(dst[r]);
    c.fma(() => c.get(uPtr).v128load32splat(matOff + 32 + r * 4), () => c.get(v[2]), () => c.get(dst[r])).set(dst[r]);
    if (hasW) {
      c.fma(() => c.get(uPtr).v128load32splat(matOff + 48 + r * 4), () => c.get(v[3]), () => c.get(dst[r])).set(dst[r]);
    } else {
      c.get(dst[r]).get(uPtr).v128load32splat(matOff + 48 + r * 4).f32x4add().set(dst[r]);
    }
  }
}

/** Emit mat3 * vec3 (3 rows at `uPtr + matOff` where row r has 3 floats at `matOff + r*16`, OR column-major col j at `matOff + j*16`). */
function emitMat3MulVec3Col(c, uPtr, matOff, v, dst) {
  for (let r = 0; r < 3; r++) {
    c.get(uPtr).v128load32splat(matOff + r * 4).get(v[0]).f32x4mul().set(dst[r]);
    c.fma(() => c.get(uPtr).v128load32splat(matOff + 16 + r * 4), () => c.get(v[1]), () => c.get(dst[r])).set(dst[r]);
    c.fma(() => c.get(uPtr).v128load32splat(matOff + 32 + r * 4), () => c.get(v[2]), () => c.get(dst[r])).set(dst[r]);
  }
}

/** Emit dot3(a, b) -> top of stack (v128). */
function emitDot3(c, a, b, tmp) {
  c.get(a[0]).get(b[0]).f32x4mul().set(tmp);
  c.fma(() => c.get(a[1]), () => c.get(b[1]), () => c.get(tmp)).set(tmp);
  c.fma(() => c.get(a[2]), () => c.get(b[2]), () => c.get(tmp));
}

/** Emit normalize3(v) in-place (zero-safe: returns v if len^2 <= 1e-20). */
function emitNorm3(c, v, tmp) {
  emitDot3(c, v, v, tmp);
  c.f32x4const(1e-20).f32x4fmax().f32x4sqrt();
  c.f32x4const(1.0).set(tmp);
  // 1 / sqrt(len2)
  const inv = tmp;
  // stack currently has sqrt(len2); put 1/sqrt into inv
  // easier: compute len2 -> sqrt -> inv
  // Re-emit cleanly:
  c.drop();
  c.f32x4const(1.0);
  emitDot3(c, v, v, tmp);
  c.f32x4const(1e-20).f32x4fmax().f32x4sqrt().f32x4div().set(inv);
  for (let k = 0; k < 3; k++) c.get(v[k]).get(inv).f32x4mul().set(v[k]);
}

/**
 * Emit batch index setup loop wrapper common to both FF and Shader VS compilers.
 * Params: (0:streamPtrs, 1:streamStrides, 2:idxPtr, 3:idxMode, 4:baseVert, 5:startIdx, 6:count, 7:uPtr, 8:outPtr)
 * Calls `emitBody(vi, uPtr, outPtr, streamPtrs, streamStrides)` inside the 4-vertex loop.
 */
function buildVsBatchModule(shared, emitSetup) {
  const mod = new ModuleBuilder();
  mod.importMemory('env', 'mem', MIN_PAGES, MAX_PAGES, shared);
  const fnLog2 = addLog2Func(mod);
  const fnExp2 = addExp2Func(mod);
  const fnPow = addPowFunc(mod, fnLog2, fnExp2);
  const fnSin = addSinFunc(mod);
  const fnCos = addCosFunc(mod, fnSin);
  const math = { fnLog2, fnExp2, fnPow, fnSin, fnCos };

  const c = new SoftCode(4096);
  // Params: 0:streamPtrs, 1:streamStrides, 2:idxPtr, 3:idxMode, 4:baseVert, 5:startIdx, 6:count, 7:uPtr, 8:outPtr
  const L = new LocalAlloc(9);
  const i = L.i32(), end = L.i32(), curOut = L.i32();
  const vi = [L.i32(), L.i32(), L.i32(), L.i32()];
  const k = L.i32(), idx = L.i32();

  // if (count <= 0) return
  c.get(6).i32(0).le_s().if_();
  c.return_().end();
  c.i32(0).set(i);
  c.get(6).set(end);
  c.get(8).set(curOut);

  const loopL = c.loop();
  // Resolve 4 vertex indices vi[0..3] (clamp tail lanes to count-1 so out-of-bounds memory is never read!)
  for (let lane = 0; lane < 4; lane++) {
    c.get(i).i32(lane).add().tee(k);
    c.get(end).ge_s().if_();
    c.get(end).i32(1).sub().set(k);
    c.end();
    // idxMode: 0=sequential (startIdx+k), 1=u16 index buffer (baseVert + u16[idxPtr + (startIdx+k)*2]),
    //          2=u32 index buffer (baseVert + i32[idxPtr + (startIdx+k)*4]), 3=u32 direct vertex-id list (i32[idxPtr + k*4])
    c.get(3).eqz().if_(T.i32);
    c.get(5).get(k).add();
    c.else_();
    c.get(3).i32(1).eq().if_(T.i32);
    c.get(2).get(5).get(k).add().i32(1).shl().add().i32load16u(0).get(4).add();
    c.else_();
    c.get(3).i32(2).eq().if_(T.i32);
    c.get(2).get(5).get(k).add().i32(2).shl().add().i32load(0).get(4).add();
    c.else_();
    c.get(2).get(k).i32(2).shl().add().i32load(0);
    c.end().end().end();
    // Clamp negative indices to 0
    c.tee(idx).i32(0).lt_s().if_();
    c.i32(0).set(idx).end();
    c.get(idx).set(vi[lane]);
  }

  emitSetup(c, L, { streamPtrs: 0, streamStrides: 1, vi, uPtr: 7, outPtr: curOut, math });

  c.get(curOut).i32(OUT_VERT_BYTES * 4).add().set(curOut);
  c.get(i).i32(4).add().tee(i).get(end).lt_s().br_if(loopL);
  c.end();

  const fn = mod.func([T.i32, T.i32, T.i32, T.i32, T.i32, T.i32, T.i32, T.i32, T.i32], [], L.types, c, 'vs_batch');
  mod.exportFunc('vs_batch', fn);
  return mod.build();
}

/**
 * Compile a Fixed-Function vertex shader into a WASM SIMD 4-vertex batch module.
 * @param {object} k fixed-function VS key (same fields as d3d8-shaders.js ffVertexShader)
 * @param {boolean} shared whether WebAssembly.Memory is shared
 */
export function compileFFVertexShader(k, shared) {
  const layout = k.layout;
  const attrMap = new Map();
  if (layout.streams) {
    for (const [sn, st] of layout.streams) for (const a of st.attrs) attrMap.set(a.name, { attr: a, stream: sn });
  } else {
    for (const a of layout.attrs ?? []) attrMap.set(a.name, { attr: a, stream: 0 });
  }
  const has = (n) => attrMap.has(n);

  return buildVsBatchModule(shared, (c, L, ctx) => {
    const { streamPtrs, streamStrides, vi, uPtr, outPtr, math } = ctx;
    const tmpPtr = L.i32(), tmpAddr = L.i32(), tmpVal = L.i32();
    const t0 = L.v128(), t1 = L.v128(), t2 = L.v128(), t3 = L.v128();
    const oPos = L.vec4(), oD0 = L.vec4(), oD1 = L.vec4();
    const oFog = L.v128(), oPts = L.v128();

    const needTexGen = (k.stages ?? []).some((st) => st && (st.tci & 0xffff0000) !== 0);
    const needViewPos = !k.rhw && (k.lighting || k.fogVertex !== 0 || needTexGen || k.blend > 0);
    const needNormal = !k.rhw && (k.lighting || needTexGen);
    const usedStreams = new Set();
    for (const e of attrMap.values()) usedStreams.add(e.stream);
    const sAddrs = prepareStreamAddrs(c, L, usedStreams, vi, streamPtrs, streamStrides, tmpPtr, tmpVal);

    // Load position
    const aPos = L.vec4();
    if (has('pos')) {
      const e = attrMap.get('pos');
      emitLoadAttr4(c, L, e.attr, sAddrs.get(e.stream), aPos, tmpAddr, t0, t1, t2, t3);
    } else {
      for (let m = 0; m < 4; m++) c.f32x4const(m === 3 ? 1 : 0).set(aPos[m]);
    }
    // Load diffuse / specular if present
    const aDif = has('diffuse') ? L.vec4() : null;
    if (aDif) { const e = attrMap.get('diffuse'); emitLoadAttr4(c, L, e.attr, sAddrs.get(e.stream), aDif, tmpAddr, t0, t1, t2, t3); }
    const aSpec = has('specular') ? L.vec4() : null;
    if (aSpec) { const e = attrMap.get('specular'); emitLoadAttr4(c, L, e.attr, sAddrs.get(e.stream), aSpec, tmpAddr, t0, t1, t2, t3); }

    const posView = needViewPos ? L.vec4() : null;
    const nView = needNormal ? [L.v128(), L.v128(), L.v128()] : null;

    if (k.rhw) {
      // Pre-transformed screen-space vertex: (sx, sy, sz, rhw)
      c.get(aPos[0]).set(oPos[0]);
      c.get(aPos[1]).set(oPos[1]);
      c.get(aPos[2]).set(oPos[2]);
      // rhw = p.w == 0 ? 1 : p.w
      c.f32x4const(1.0).get(aPos[3]).get(aPos[3]).f32x4const(0.0).f32x4eq().i32x4select().set(oPos[3]);
      if (aDif) for (let m = 0; m < 4; m++) c.get(aDif[m]).set(oD0[m]);
      else for (let m = 0; m < 4; m++) c.f32x4const(1.0).set(oD0[m]);
      if (aSpec) for (let m = 0; m < 4; m++) c.get(aSpec[m]).set(oD1[m]);
      else for (let m = 0; m < 4; m++) c.f32x4const(0.0).set(oD1[m]);
      c.get(oD1[3]).set(oFog);
    } else {
      // 3D transform
      const aNorm = needNormal && has('normal') ? L.vec4() : null;
      if (aNorm) { const e = attrMap.get('normal'); emitLoadAttr4(c, L, e.attr, sAddrs.get(e.stream), aNorm, tmpAddr, t0, t1, t2, t3); }

      if (k.blend > 0 && has('blendweight')) {
        const bwEntry = attrMap.get('blendweight');
        const aBw = L.vec4();
        emitLoadAttr4(c, L, bwEntry.attr, sAddrs.get(bwEntry.stream), aBw, tmpAddr, t0, t1, t2, t3);
        const nw = Math.min(4, bwEntry.attr.comps), n = Math.min(4, k.blend);
        const wp = L.vec4(), wn = aNorm ? [L.v128(), L.v128(), L.v128()] : null;
        const wTmp = L.vec4(), wnTmp = aNorm ? [L.v128(), L.v128(), L.v128()] : null, wLast = L.v128();
        for (let m = 0; m < 4; m++) c.f32x4const(0).set(wp[m]);
        if (wn) for (let m = 0; m < 3; m++) c.f32x4const(0).set(wn[m]);
        // last weight = 1 - sum(weights[0..nw-1])
        c.f32x4const(1.0).set(wLast);
        for (let m = 0; m < Math.min(nw, n - 1); m++) c.get(wLast).get(aBw[m]).f32x4sub().set(wLast);
        for (let b = 0; b < n; b++) {
          const wLoc = b < nw && b < n - 1 ? aBw[b] : wLast;
          emitMat4MulVec4(c, uPtr, FFU.WORLD0 + b * 64, aPos, wTmp, false);
          for (let m = 0; m < 4; m++) c.fma(() => c.get(wTmp[m]), () => c.get(wLoc), () => c.get(wp[m])).set(wp[m]);
          if (aNorm) {
            emitMat3MulVec3Col(c, uPtr, FFU.WORLD0 + b * 64, aNorm, wnTmp);
            for (let m = 0; m < 3; m++) c.fma(() => c.get(wnTmp[m]), () => c.get(wLoc), () => c.get(wn[m])).set(wn[m]);
          }
        }
        emitMat4MulVec4(c, uPtr, FFU.VIEW, wp, posView, true);
        emitMat4MulVec4(c, uPtr, FFU.PROJ, posView, oPos, true);
        if (nView) {
          if (aNorm) emitMat3MulVec3Col(c, uPtr, FFU.VIEW, wn, nView);
          else { c.f32x4const(0).set(nView[0]); c.f32x4const(0).set(nView[1]); c.f32x4const(1).set(nView[2]); }
        }
      } else {
        // Position invariance: ALWAYS compute clip-space oPos through the single WVP path so
        // multi-pass draws (plain vs lighting / vertex fog / texgen) produce bit-identical depth!
        emitMat4MulVec4(c, uPtr, FFU.WVP, aPos, oPos, false);
        if (needViewPos) {
          emitMat4MulVec4(c, uPtr, FFU.WV, aPos, posView, false);
          if (nView) {
            if (aNorm) emitMat3MulVec3Col(c, uPtr, FFU.NMAT, aNorm, nView);
            else { c.f32x4const(0).set(nView[0]); c.f32x4const(0).set(nView[1]); c.f32x4const(1).set(nView[2]); }
          }
        }
      }
      if (nView && k.normalize) emitNorm3(c, nView, t0);

      // Lighting
      if (k.lighting) {
        const emitMatSrc = (srcMode, matIdx, out) => {
          if (srcMode === 1 && k.colorVertex && aDif) { for (let m = 0; m < 4; m++) c.get(aDif[m]).set(out[m]); }
          else if (srcMode === 2 && k.colorVertex && aSpec) { for (let m = 0; m < 4; m++) c.get(aSpec[m]).set(out[m]); }
          else { for (let m = 0; m < 4; m++) c.get(uPtr).v128load32splat(FFU.MAT + matIdx * 16 + m * 4).set(out[m]); }
        };
        const mDif = L.vec4(), mAmb = L.vec4(), mSpec = k.specularEnable ? L.vec4() : null, mEmis = L.vec4();
        emitMatSrc(k.diffuseSrc, 0, mDif);
        emitMatSrc(k.ambientSrc, 1, mAmb);
        if (mSpec) emitMatSrc(k.specularSrc, 2, mSpec);
        emitMatSrc(k.emissiveSrc, 3, mEmis);

        const difAcc = [L.v128(), L.v128(), L.v128()], ambAcc = [L.v128(), L.v128(), L.v128()];
        const specAcc = k.specularEnable ? [L.v128(), L.v128(), L.v128()] : null;
        for (let m = 0; m < 3; m++) {
          c.f32x4const(0).set(difAcc[m]);
          c.get(uPtr).v128load32splat(FFU.AMBIENT + m * 4).set(ambAcc[m]);
          if (specAcc) c.f32x4const(0).set(specAcc[m]);
        }
        const eye = k.specularEnable ? [L.v128(), L.v128(), L.v128()] : null;
        if (eye) {
          if (k.localViewer) {
            for (let m = 0; m < 3; m++) c.get(posView[m]).f32x4neg().set(eye[m]);
            emitNorm3(c, eye, t0);
          } else {
            c.f32x4const(0).set(eye[0]); c.f32x4const(0).set(eye[1]); c.f32x4const(-1).set(eye[2]);
          }
        }

        const ldir = [L.v128(), L.v128(), L.v128()], att = L.v128(), ndl = L.v128();
        const halfV = k.specularEnable ? [L.v128(), L.v128(), L.v128()] : null;
        const lights = k.lights ?? [];
        for (let li = 0; li < Math.min(8, lights.length); li++) {
          const lt = lights[li], base = FFU.LIGHTS + li * 112;
          // 7 vec4s per light: 0=diffuse, 16=specular, 32=ambient, 48=pos+type, 64=dir+range, 80=atten+falloff, 96=theta+phi
          if (lt === LIGHT_DIR) {
            for (let m = 0; m < 3; m++) c.get(uPtr).v128load32splat(base + 64 + m * 4).f32x4neg().set(ldir[m]);
            emitNorm3(c, ldir, t0);
            c.f32x4const(1.0).set(att);
          } else {
            // Point or Spot light
            for (let m = 0; m < 3; m++) c.get(uPtr).v128load32splat(base + 48 + m * 4).get(posView[m]).f32x4sub().set(ldir[m]);
            const dist = t1;
            emitDot3(c, ldir, ldir, t0);
            c.f32x4sqrt().set(dist);
            c.f32x4const(1.0).get(dist).f32x4const(1e-6).f32x4fmax().f32x4div().set(t0);
            for (let m = 0; m < 3; m++) c.get(ldir[m]).get(t0).f32x4mul().set(ldir[m]);
            // att = (dist <= range) ? 1 / max(a0 + a1*dist + a2*dist^2, 1e-6) : 0
            c.get(uPtr).v128load32splat(base + 80).set(t2);
            c.fma(() => c.get(uPtr).v128load32splat(base + 84), () => c.get(dist), () => c.get(t2)).set(t2);
            c.get(dist).get(dist).f32x4mul().set(t3);
            c.fma(() => c.get(uPtr).v128load32splat(base + 88), () => c.get(t3), () => c.get(t2)).set(t2);
            c.f32x4const(1.0).get(t2).f32x4const(1e-6).f32x4fmax().f32x4div()
              .get(dist).get(uPtr).v128load32splat(base + 76).f32x4le().v128and().set(att);
            if (lt === LIGHT_SPOT) {
              // spot cone factor
              const sdir = [t0, t1, t2]; // reuse temp? need separate locals
              const sd = [L.v128(), L.v128(), L.v128()];
              for (let m = 0; m < 3; m++) c.get(uPtr).v128load32splat(base + 64 + m * 4).set(sd[m]);
              emitNorm3(c, sd, t0);
              // rho = dot(-ldir, sd)
              emitDot3(c, ldir, sd, t0);
              c.f32x4neg().set(t1); // rho
              // ct = cos(theta*0.5), cp = cos(phi*0.5)
              c.get(uPtr).v128load32splat(base + 96).f32x4const(0.5).f32x4mul().call(math.fnCos).set(t2); // ct
              c.get(uPtr).v128load32splat(base + 100).f32x4const(0.5).f32x4mul().call(math.fnCos).set(t3); // cp
              // spotFactor = rho <= cp ? 0 : rho >= ct ? 1 : pow((rho - cp) / max(ct - cp, 1e-6), falloff)
              c.get(t1).get(t3).f32x4sub().f32x4const(0).f32x4fmax()
                .get(t2).get(t3).f32x4sub().f32x4const(1e-6).f32x4fmax().f32x4div().f32x4sat()
                .get(uPtr).v128load32splat(base + 92).call(math.fnPow)
                .get(t1).get(t3).f32x4gt().v128and()
                .get(att).f32x4mul().set(att);
            }
          }
          // ambientAcc += light.ambient * att
          for (let m = 0; m < 3; m++) c.fma(() => c.get(uPtr).v128load32splat(base + 32 + m * 4), () => c.get(att), () => c.get(ambAcc[m])).set(ambAcc[m]);
          // ndl = max(dot(nView, ldir), 0)
          emitDot3(c, nView, ldir, t0);
          c.f32x4const(0).f32x4fmax().set(ndl);
          c.get(ndl).get(att).f32x4mul().set(t2);
          for (let m = 0; m < 3; m++) c.fma(() => c.get(uPtr).v128load32splat(base + m * 4), () => c.get(t2), () => c.get(difAcc[m])).set(difAcc[m]);
          if (k.specularEnable) {
            for (let m = 0; m < 3; m++) c.get(ldir[m]).get(eye[m]).f32x4add().set(halfV[m]);
            emitNorm3(c, halfV, t0);
            emitDot3(c, nView, halfV, t0);
            c.f32x4const(0).f32x4fmax()
              .get(uPtr).v128load32splat(FFU.MAT + 64).f32x4const(1e-4).f32x4fmax().call(math.fnPow)
              .get(att).f32x4mul()
              .get(ndl).f32x4const(0).f32x4gt().v128and().set(t2);
            for (let m = 0; m < 3; m++) c.fma(() => c.get(uPtr).v128load32splat(base + 16 + m * 4), () => c.get(t2), () => c.get(specAcc[m])).set(specAcc[m]);
          }
        }
        // oD0 = vec4(clamp(mEmis + mAmb * ambAcc + mDif * difAcc, 0, 1), mDif.a)
        for (let m = 0; m < 3; m++) {
          c.fma(() => c.get(mAmb[m]), () => c.get(ambAcc[m]), () => c.get(mEmis[m])).set(t0);
          c.fma(() => c.get(mDif[m]), () => c.get(difAcc[m]), () => c.get(t0)).f32x4sat().set(oD0[m]);
        }
        c.get(mDif[3]).set(oD0[3]);
        if (k.specularEnable) {
          for (let m = 0; m < 3; m++) c.get(mSpec[m]).get(specAcc[m]).f32x4mul().f32x4sat().set(oD1[m]);
          c.f32x4const(0).set(oD1[3]);
        } else {
          for (let m = 0; m < 4; m++) c.f32x4const(0).set(oD1[m]);
        }
      } else {
        if (aDif) for (let m = 0; m < 4; m++) c.get(aDif[m]).set(oD0[m]);
        else for (let m = 0; m < 4; m++) c.f32x4const(1.0).set(oD0[m]);
        if (aSpec) for (let m = 0; m < 4; m++) c.get(aSpec[m]).set(oD1[m]);
        else for (let m = 0; m < 4; m++) c.f32x4const(0.0).set(oD1[m]);
      }

      // Vertex fog
      if (k.fogVertex >= 1 && k.fogVertex <= 3) {
        if (k.rangeFog) {
          emitDot3(c, posView, posView, t0);
          c.f32x4sqrt().set(t0);
        } else {
          c.get(posView[2]).f32x4abs().set(t0);
        }
        if (k.fogVertex === 1) {
          // exp(-d * density) = exp2(-d * density * LOG2E)
          c.get(t0).get(uPtr).v128load32splat(FFU.FOG + 8).f32x4mul().f32x4const(-1.4426950409).f32x4mul().call(math.fnExp2).f32x4sat().set(oFog);
        } else if (k.fogVertex === 2) {
          c.get(t0).get(uPtr).v128load32splat(FFU.FOG + 8).f32x4mul().tee(t1).get(t1).f32x4mul().f32x4const(-1.4426950409).f32x4mul().call(math.fnExp2).f32x4sat().set(oFog);
        } else {
          // LINEAR: clamp((end - d) * invRange, 0, 1)
          c.get(uPtr).v128load32splat(FFU.FOG + 4).get(t0).f32x4sub().get(uPtr).v128load32splat(FFU.FOG + 12).f32x4mul().f32x4sat().set(oFog);
        }
      } else {
        c.f32x4const(1.0).set(oFog);
      }
    }

    // Point size
    if (has('psize')) {
      const psVec = L.vec4(), e = attrMap.get('psize');
      emitLoadAttr4(c, L, e.attr, sAddrs.get(e.stream), psVec, tmpAddr, t0, t1, t2, t3);
      c.get(psVec[0]).set(oPts);
    } else {
      c.get(uPtr).v128load32splat(FFU.VIEWPORT + 24).set(oPts);
    }

    // Store oPos, oD0, oD1, [oFog, oPts, clipCode, 0], and pre-projected [x_4, y_4, sz, rhw]
    const p0 = L.v128(), p1 = L.v128(), p2 = L.v128(), p3 = L.v128();
    emitStoreVec4Transposed(c, oPos, outPtr, OV.POS, t0, t1, t2, t3);
    emitStoreVec4Transposed(c, oD0, outPtr, OV.D0, t0, t1, t2, t3);
    emitStoreVec4Transposed(c, oD1, outPtr, OV.D1, t0, t1, t2, t3);
    emitClipAndPreProject(c, oPos, oFog, oPts, !!k.rhw, uPtr, FFU.VIEWPORT, outPtr, t0, t1, t2, t3, p0, p1, p2, p3);

    // Texture coordinates per active stage (cache loaded input texcoord channels)
    const loadedTex = new Map();
    const getTexIn = (idx) => {
      let v = loadedTex.get(idx);
      if (!v) {
        v = L.vec4();
        const e = attrMap.get('tex' + idx);
        if (e) emitLoadAttr4(c, L, e.attr, sAddrs.get(e.stream), v, tmpAddr, t0, t1, t2, t3);
        else { c.f32x4const(0).set(v[0]); c.f32x4const(0).set(v[1]); c.f32x4const(0).set(v[2]); c.f32x4const(1).set(v[3]); }
        loadedTex.set(idx, v);
      }
      return v;
    };
    const tin = L.vec4(), tout = L.vec4();
    const stages = k.stages ?? [];
    for (let s = 0; s < Math.min(8, stages.length); s++) {
      const st = stages[s];
      if (!st) continue;
      const gen = st.tci & 0xffff0000, idx = st.tci & 0xffff;
      let srcVec;
      if (gen === 0x10000 && nView) {
        c.get(nView[0]).set(tin[0]); c.get(nView[1]).set(tin[1]); c.get(nView[2]).set(tin[2]); c.f32x4const(1).set(tin[3]);
        srcVec = tin;
      } else if (gen === 0x20000 && posView) {
        c.get(posView[0]).set(tin[0]); c.get(posView[1]).set(tin[1]); c.get(posView[2]).set(tin[2]); c.f32x4const(1).set(tin[3]);
        srcVec = tin;
      } else if (gen === 0x30000 && posView && nView) {
        // reflect(normalize(posView), nView) = I - 2 * dot(N, I) * N
        const pvN = [L.v128(), L.v128(), L.v128()];
        for (let m = 0; m < 3; m++) c.get(posView[m]).set(pvN[m]);
        emitNorm3(c, pvN, t0);
        emitDot3(c, nView, pvN, t0);
        c.f32x4const(-2.0).f32x4mul().set(t1);
        for (let m = 0; m < 3; m++) c.fma(() => c.get(t1), () => c.get(nView[m]), () => c.get(pvN[m])).set(tin[m]);
        c.f32x4const(1).set(tin[3]);
        srcVec = tin;
      } else {
        srcVec = getTexIn(idx);
      }
      const count = st.ttff & 0xff;
      if (count) {
        // Pad input components: D3D pads with 1.0 in the component after input size (already done for comps 1..3 in tin/texIn except 2-comp has z=0,w=1 -> D3D puts 1 in z for 2D texmat!)
        // Wait: match d3d8-shaders.js ffVertexShader which uses src = vec4(a_tex, 0.0, 1.0) and u_texmat * tin!
        emitMat4MulVec4(c, uPtr, FFU.TEXMAT0 + s * 64, srcVec, tout, true);
        if (st.ttff & 0x100) {
          const divIdx = Math.max(0, Math.min(3, count - 1));
          c.f32x4const(1.0).get(tout[divIdx]).f32x4const(1e-6).f32x4fmax().f32x4div().set(t0);
          for (let m = 0; m < 3; m++) c.get(tout[m]).get(t0).f32x4mul().set(tout[m]);
          c.f32x4const(1.0).set(tout[3]);
        }
        emitStoreVec4Transposed(c, tout, outPtr, OV.TEX0 + s * 16, t0, t1, t2, t3);
      } else {
        emitStoreVec4Transposed(c, srcVec, outPtr, OV.TEX0 + s * 16, t0, t1, t2, t3);
      }
    }
  });
}

/**
 * Compile a Direct3D 8/9 Vertex Shader (vs_1_1, vs_2_0, vs_3_0) into a WASM SIMD 4-vertex batch module.
 * @param {Uint32Array} code bytecode tokens
 * @param {object} layout vertex layout (FVF or DX8/DX9 declLayout)
 * @param {boolean} dx9 true for DX9 semantics (dcl inputs), false for DX8 register indices
 * @param {boolean} shared whether WebAssembly.Memory is shared
 * @param {(msg: string) => void} [log]
 */
export function compileShaderVertexShader(code, layout, dx9, shared, log = null) {
  const insns = parseVsInstructions(code);
  const version = code[0] & 0xffff, major = version >> 8;

  // Map v# -> { attr, stream }
  const inputAttr = new Map();
  const bySem = new Map(), byReg = new Map();
  if (layout.streams) {
    for (const [sn, st] of layout.streams) for (const a of st.attrs) {
      byReg.set(a.reg, { attr: a, stream: sn });
      const s = a.sem ?? FVF_SEM[a.name] ?? a.name;
      bySem.set(s, { attr: a, stream: sn });
    }
  } else {
    for (const a of layout.attrs ?? []) {
      byReg.set(a.reg, { attr: a, stream: 0 });
      const s = a.sem ?? FVF_SEM[a.name] ?? a.name;
      bySem.set(s, { attr: a, stream: 0 });
    }
  }
  const dclRegs = new Set();
  if (dx9) {
    for (const ins of insns) {
      if (ins.op === 31 && regType(ins.args[1]) === 1) {
        const usage = ins.args[0] & 0x1f, index = (ins.args[0] >> 16) & 0xf, reg = ins.args[1] & 0x7ff;
        dclRegs.add(reg);
        const found = bySem.get(semName(usage, index));
        if (found) inputAttr.set(reg, found);
      }
    }
    if (major < 2 && dclRegs.size === 0) {
      for (let r = 0; r < 16; r++) if (byReg.has(r)) { dclRegs.add(r); inputAttr.set(r, byReg.get(r)); }
    }
  } else {
    for (const [r, e] of byReg) { dclRegs.add(r); inputAttr.set(r, e); }
  }

  // Scan used temp registers r#, written outputs, constant bounds, and actually-read input registers
  const usedR = new Set(), usedV = new Set(), writtenT = new Set();
  const defsF = new Map(), defsI = new Map(), defsB = new Map();
  let usesA0 = false, usesAL = false, wroteD0 = false, wroteD1 = false;
  let maxVsConst = 0, usesConstIB = false;
  for (const ins of insns) {
    if (ins.op === 81) { const n = ins.args[0] & 0x7ff; defsF.set(n, [asFloat(ins.args[1]), asFloat(ins.args[2]), asFloat(ins.args[3]), asFloat(ins.args[4])]); continue; }
    if (ins.op === 48) { const n = ins.args[0] & 15; defsI.set(n, [ins.args[1] | 0, ins.args[2] | 0, ins.args[3] | 0, ins.args[4] | 0]); continue; }
    if (ins.op === 47) { defsB.set(ins.args[0] & 15, ins.args[1] ? 1 : 0); continue; }
    if (ins.op === 31 || ins.op === 0) continue;
    if (ins.op === 46) usesA0 = true;
    if (ins.op === 27 || ins.op === 38) { usesAL = usesAL || ins.op === 27; usesConstIB = true; }
    if (ins.op === 40) usesConstIB = true;
    for (let k = 0; k < ins.args.length; k++) {
      const tok = ins.args[k], rt = regType(tok), n = tok & 0x7ff;
      if (rt === 0) usedR.add(n & 31);
      if (rt === 1) usedV.add(n);
      if (rt === 3) usesA0 = true;
      if (rt === 5 && k === 0 && !NO_DST_OPS.has(ins.op)) { if (n & 1) wroteD1 = true; else wroteD0 = true; }
      if (rt === 6 && k === 0 && !NO_DST_OPS.has(ins.op)) writtenT.add(n & 7);
      if (rt === 7 || rt === 14) usesConstIB = true;
      if (rt === 15) usesAL = true;
      if (rt === 2) {
        if (tok & 0x2000) {
          usesA0 = true; maxVsConst = 256;
          if (major >= 2) k++;
        } else {
          const extra = (ins.op >= 20 && ins.op <= 24 && k >= 2) ? 4 : 1;
          maxVsConst = Math.max(maxVsConst, Math.min(256, n + extra));
        }
      }
    }
  }

  const wasmBytes = buildVsBatchModule(shared, (c, L, ctx) => {
    const { streamPtrs, streamStrides, vi, uPtr, outPtr, math } = ctx;
    const tmpPtr = L.i32(), tmpAddr = L.i32(), tmpVal = L.i32();
    const t0 = L.v128(), t1 = L.v128(), t2 = L.v128(), t3 = L.v128();
    const S0 = L.vec4(), S1 = L.vec4(), S2 = L.vec4(), RES = L.vec4();

    // Precompute stream base addresses ONCE for only the streams actually read by this VS!
    const usedStreams = new Set();
    for (const r of usedV) { const e = inputAttr.get(r); if (e) usedStreams.add(e.stream); }
    const sAddrs = prepareStreamAddrs(c, L, usedStreams, vi, streamPtrs, streamStrides, tmpPtr, tmpVal);

    // Allocate locals for actually-used inputs, temps, outputs, address registers
    const vReg = new Map();
    for (const r of usedV) {
      const dst = L.vec4();
      vReg.set(r, dst);
      const e = inputAttr.get(r);
      if (e) emitLoadAttr4(c, L, e.attr, sAddrs.get(e.stream), dst, tmpAddr, t0, t1, t2, t3);
      else for (let m = 0; m < 4; m++) c.f32x4const(m === 3 ? 1 : 0).set(dst[m]);
    }
    const rReg = new Map();
    for (const r of usedR) {
      const v = L.vec4(); rReg.set(r, v);
      for (let m = 0; m < 4; m++) c.f32x4const(0).set(v[m]);
    }
    const oPos = L.vec4(), oD0 = L.vec4(), oD1 = L.vec4(), oFog = L.v128(), oPts = L.v128();
    for (let m = 0; m < 4; m++) {
      c.f32x4const(0).set(oPos[m]);
      if (wroteD0) c.f32x4const(1).set(oD0[m]);
      if (wroteD1) c.f32x4const(0).set(oD1[m]);
    }
    c.f32x4const(1).set(oFog); c.f32x4const(1).set(oPts);
    const oT = new Map();
    for (const t of writtenT) {
      const v = L.vec4(); oT.set(t, v);
      for (let m = 0; m < 4; m++) c.f32x4const(0).set(v[m]);
    }
    const a0 = usesA0 ? L.vec4() : null; // stored as i32x4 per component (4 vertices' a0.x in a0[0], etc.)
    if (a0) for (let m = 0; m < 4; m++) c.i32x4const(0).set(a0[m]);
    const aL = usesAL ? L.i32() : -1;
    if (aL >= 0) c.i32(0).set(aL);

    const applyMod = (mod) => {
      switch (mod) {
        case 1: c.f32x4neg(); break;
        case 2: c.f32x4const(0.5).f32x4sub(); break;
        case 3: c.f32x4neg().f32x4const(0.5).f32x4add(); break;
        case 4: c.f32x4const(2.0).f32x4mul().f32x4const(1.0).f32x4sub(); break;
        case 5: c.f32x4const(-2.0).f32x4mul().f32x4const(1.0).f32x4add(); break;
        case 6: case 13: c.f32x4neg().f32x4const(1.0).f32x4add(); break;
        case 7: c.f32x4const(2.0).f32x4mul(); break;
        case 8: c.f32x4const(-2.0).f32x4mul(); break;
        case 11: c.f32x4abs(); break;
        case 12: c.f32x4abs().f32x4neg(); break;
      }
    };

    // Emit reading ONLY `compMask` components of source operand `args[k]` directly into `dst[m]` (zero intermediate copies!)
    // Uses SIMD uniform-bone fast path + 4x v128load transpose for divergent skinned bone matrices!
    const emitReadSrc = (args, k, dst, compMask = 0xf) => {
      const tok = args[k], rt = regType(tok), n = tok & 0x7ff, rel = (tok & 0x2000) !== 0;
      const swz = [(tok >> 16) & 3, (tok >> 18) & 3, (tok >> 20) & 3, (tok >> 22) & 3];
      const mod = (tok >> 24) & 0xf;

      // Direct-read fast paths (zero copies through t0..t3!)
      let directVec = null;
      if (rt === 0) directVec = rReg.get(n & 31);
      else if (rt === 1) directVec = vReg.get(n);
      else if (rt === 4 && n === 0) directVec = oPos;
      else if (rt === 5) directVec = (n & 1) ? oD1 : oD0;
      else if (rt === 6) directVec = oT.get(n & 7);

      if (directVec) {
        for (let m = 0; m < 4; m++) if (compMask & (1 << m)) { c.get(directVec[swz[m]]); applyMod(mod); c.set(dst[m]); }
        return 1;
      }
      if (rt === 2 && !rel) {
        if (defsF.has(n)) {
          const vals = defsF.get(n);
          for (let m = 0; m < 4; m++) if (compMask & (1 << m)) { c.f32x4const(vals[swz[m]]); applyMod(mod); c.set(dst[m]); }
        } else {
          const off = SHU.VC + (n & 255) * 16;
          for (let m = 0; m < 4; m++) if (compMask & (1 << m)) { c.get(uPtr).v128load32splat(off + swz[m] * 4); applyMod(mod); c.set(dst[m]); }
        }
        return 1;
      }
      if (rt === 2 && rel) {
        const addrTok = major >= 2 ? args[k + 1] : 0;
        const isAL = major >= 2 && regType(addrTok) === 15;
        if (isAL) {
          c.get(aL).i32(n).add().tee(tmpAddr);
          c.i32(0).lt_s().if_(); c.i32(0).set(tmpAddr).end();
          c.get(tmpAddr).i32(255).gt_s().if_(); c.i32(255).set(tmpAddr).end();
          c.get(uPtr).get(tmpAddr).i32(4).shl().add().set(tmpPtr);
          for (let m = 0; m < 4; m++) if (compMask & (1 << m)) { c.get(tmpPtr).v128load32splat(SHU.VC + swz[m] * 4); applyMod(mod); c.set(dst[m]); }
        } else {
          // Skinned bone matrix row lookup c[n + a0.ac]:
          // Fast uniform-bone check (all 4 verts share 1 bone ~75% of time -> 4 load32splat, 0 transpose!)
          // Divergent fallback: branchless SIMD clamp + 4 x v128load + 4x4 transpose (4 loads instead of 16 + 8 branches!)
          const ac = major < 2 ? 0 : ((addrTok >> 16) & 3);
          c.get(a0[ac]).get(a0[ac]).i32x4shuffle(0, 0, 0, 0).get(a0[ac]).i32x4eq().i32x4alltrue().if_();
            c.get(a0[ac]).i32x4extractlane(0).i32(n).add().tee(tmpAddr);
            c.i32(0).lt_s().if_(); c.i32(0).set(tmpAddr).end();
            c.get(tmpAddr).i32(255).gt_s().if_(); c.i32(255).set(tmpAddr).end();
            c.get(uPtr).get(tmpAddr).i32(4).shl().add().set(tmpPtr);
            for (let m = 0; m < 4; m++) if (compMask & (1 << m)) { c.get(tmpPtr).v128load32splat(SHU.VC + swz[m] * 4); applyMod(mod); c.set(dst[m]); }
          c.else_();
            c.get(a0[ac]).i32(n).i32x4splat().i32x4add()
              .i32x4const(0).i32x4max_s().i32x4const(255).i32x4min_s()
              .i32(4).i32x4shl().get(uPtr).i32(SHU.VC).add().i32x4splat().i32x4add().set(t0);
            c.get(t0).i32x4extractlane(0).v128load(0).set(dst[0]);
            c.get(t0).i32x4extractlane(1).v128load(0).set(dst[1]);
            c.get(t0).i32x4extractlane(2).v128load(0).set(dst[2]);
            c.get(t0).i32x4extractlane(3).v128load(0).set(dst[3]);
            // Transpose 4 vertex vec4s into raw [t0, t1, t2, t3]
            c.get(dst[0]).get(dst[1]).i32x4shuffle(0, 4, 1, 5).set(t0);
            c.get(dst[2]).get(dst[3]).i32x4shuffle(0, 4, 1, 5).set(t1);
            c.get(dst[0]).get(dst[1]).i32x4shuffle(2, 6, 3, 7).set(t2);
            c.get(dst[2]).get(dst[3]).i32x4shuffle(2, 6, 3, 7).set(t3);
            c.get(t0).get(t1).i32x4shuffle(0, 1, 4, 5).set(dst[0]); // raw X
            c.get(t0).get(t1).i32x4shuffle(2, 3, 6, 7).set(dst[1]); // raw Y
            c.get(t2).get(t3).i32x4shuffle(0, 1, 4, 5).set(dst[2]); // raw Z
            c.get(t2).get(t3).i32x4shuffle(2, 3, 6, 7).set(dst[3]); // raw W
            const needSwz = (swz[0] !== 0 || swz[1] !== 1 || swz[2] !== 2 || swz[3] !== 3);
            if (needSwz) {
              c.get(dst[0]).set(t0); c.get(dst[1]).set(t1); c.get(dst[2]).set(t2); c.get(dst[3]).set(t3);
              const raw = [t0, t1, t2, t3];
              for (let m = 0; m < 4; m++) if (compMask & (1 << m)) { c.get(raw[swz[m]]); applyMod(mod); c.set(dst[m]); }
            } else if (mod !== 0) {
              for (let m = 0; m < 4; m++) if (compMask & (1 << m)) { c.get(dst[m]); applyMod(mod); c.set(dst[m]); }
            }
          c.end();
        }
        return major >= 2 ? 2 : 1;
      }

      // Rare register types: a0, oFog/oPts, i#, b#, aL, or undeclared v#/oT#
      const raw = [t0, t1, t2, t3];
      if (rt === 3 && a0) { for (let m = 0; m < 4; m++) c.get(a0[m]).f32x4convert_i32x4_s().set(raw[m]); }
      else if (rt === 4) { const src = n === 1 ? oFog : oPts; for (let m = 0; m < 4; m++) c.get(src).set(raw[m]); }
      else if (rt === 7) {
        const ci = n & 15;
        if (defsI.has(ci)) { const iv = defsI.get(ci); for (let m = 0; m < 4; m++) c.f32x4const(iv[m]).set(raw[m]); }
        else { for (let m = 0; m < 4; m++) c.get(uPtr).v128load32splat(SHU.VCI + ci * 16 + m * 4).f32x4convert_i32x4_s().set(raw[m]); }
      } else if (rt === 14) {
        const cb = n & 15;
        if (defsB.has(cb)) { for (let m = 0; m < 4; m++) c.f32x4const(defsB.get(cb) ? 1 : 0).set(raw[m]); }
        else { c.get(uPtr).i32load(SHU.VCB + cb * 4).eqz().if_(T.f32); c.f32c(0).else_().f32c(1).end().f32x4splat().set(raw[0]); for (let m = 1; m < 4; m++) c.get(raw[0]).set(raw[m]); }
      } else if (rt === 15 && aL >= 0) {
        c.get(aL).f32convert_i32_s().f32x4splat().set(raw[0]); for (let m = 1; m < 4; m++) c.get(raw[0]).set(raw[m]);
      } else {
        for (let m = 0; m < 4; m++) c.f32x4const(0).set(raw[m]);
      }
      for (let m = 0; m < 4; m++) if (compMask & (1 << m)) { c.get(raw[swz[m]]); applyMod(mod); c.set(dst[m]); }
      return 1;
    };

    const emitWriteDst = (tok, srcVec) => {
      const rt = regType(tok), n = tok & 0x7ff;
      let mask = (tok >> 16) & 0xf;
      if (mask === 0) mask = 0xf;
      const sat = ((tok >> 20) & 0xf) === 1;
      const emitVal = (m) => { c.get(srcVec[m]); if (sat) c.f32x4sat(); };

      if (rt === 3 && a0) {
        for (let m = 0; m < 4; m++) if (mask & (1 << m)) { emitVal(m); c.f32x4floor().i32x4ftrunc_s().set(a0[m]); }
        return;
      }
      let target = null;
      if (rt === 0) target = rReg.get(n & 31);
      else if (rt === 4) {
        if (n === 0) target = oPos;
        else if (n === 1) { if (mask & 1) { emitVal(0); c.set(oFog); } return; }
        else { if (mask & 1) { emitVal(0); c.set(oPts); } return; }
      }
      else if (rt === 5) target = (n & 1) ? oD1 : oD0;
      else if (rt === 6) target = oT.get(n & 7);
      if (!target) return;
      for (let m = 0; m < 4; m++) if (mask & (1 << m)) { emitVal(m); c.set(target[m]); }
    };

    // Control flow stack for rep / loop / if
    const cfStack = [];
    const unsupported = new Set();

    for (const ins of insns) {
      const { op, ctrl, args } = ins;
      if (op === 0 || op === 31 || op === 81 || op === 48 || op === 47) continue;

      if (op === 38) { // rep i#
        const cn = args[0] & 15;
        const cntL = L.i32(), limL = L.i32();
        if (defsI.has(cn)) c.i32(defsI.get(cn)[0]).set(limL);
        else c.get(uPtr).i32load(SHU.VCI + cn * 16).set(limL);
        const blk = c.block();
        c.get(limL).i32(0).le_s().br_if(blk);
        c.i32(0).set(cntL);
        const lp = c.loop();
        cfStack.push({ kind: 'rep', blk, lp, cntL, limL });
        continue;
      }
      if (op === 39) { // endrep
        const f = cfStack.pop();
        if (f) { c.get(f.cntL).i32(1).add().tee(f.cntL).get(f.limL).lt_s().br_if(f.lp); c.end().end(); }
        continue;
      }
      if (op === 27) { // loop aL, i#
        const cn = args[1] & 15;
        const cntL = L.i32(), limL = L.i32(), stepL = L.i32();
        if (defsI.has(cn)) {
          const iv = defsI.get(cn);
          c.i32(iv[0]).set(limL); c.i32(iv[1]).set(aL); c.i32(iv[2]).set(stepL);
        } else {
          c.get(uPtr).i32load(SHU.VCI + cn * 16).set(limL);
          c.get(uPtr).i32load(SHU.VCI + cn * 16 + 4).set(aL);
          c.get(uPtr).i32load(SHU.VCI + cn * 16 + 8).set(stepL);
        }
        const blk = c.block();
        c.get(limL).i32(0).le_s().br_if(blk);
        c.i32(0).set(cntL);
        const lp = c.loop();
        cfStack.push({ kind: 'loop', blk, lp, cntL, limL, stepL });
        continue;
      }
      if (op === 29) { // endloop
        const f = cfStack.pop();
        if (f) { c.get(aL).get(f.stepL).add().set(aL); c.get(f.cntL).i32(1).add().tee(f.cntL).get(f.limL).lt_s().br_if(f.lp); c.end().end(); }
        continue;
      }
      if (op === 40) { // if b# (uniform bool -> scalar branch across all 4 vertices)
        emitReadSrc(args, 0, S0);
        c.get(S0[0]).f32x4extractlane(0).f32c(0).f32ne().if_();
        cfStack.push({ kind: 'if' });
        continue;
      }
      if (op === 41) { // ifc
        let k = emitReadSrc(args, 0, S0);
        emitReadSrc(args, k, S1);
        c.get(S0[0]).f32x4extractlane(0).get(S1[0]).f32x4extractlane(0);
        const cc = ctrl & 7;
        if (cc === 1) c.f32gt(); else if (cc === 2) c.f32eq(); else if (cc === 3) c.f32ge();
        else if (cc === 4) c.f32lt(); else if (cc === 5) c.f32ne(); else c.f32le();
        c.if_();
        cfStack.push({ kind: 'if' });
        continue;
      }
      if (op === 42) { c.else_(); continue; }
      if (op === 43) { cfStack.pop(); c.end(); continue; }
      if (op === 44) {
        const lp = [...cfStack].reverse().find((x) => x.blk);
        if (lp) c.br(lp.blk);
        continue;
      }
      if (op === 45) { // breakc
        let k = emitReadSrc(args, 0, S0);
        emitReadSrc(args, k, S1);
        const lp = [...cfStack].reverse().find((x) => x.blk);
        if (lp) {
          c.get(S0[0]).f32x4extractlane(0).get(S1[0]).f32x4extractlane(0);
          const cc = ctrl & 7;
          if (cc === 1) c.f32gt(); else if (cc === 2) c.f32eq(); else if (cc === 3) c.f32ge();
          else if (cc === 4) c.f32lt(); else if (cc === 5) c.f32ne(); else c.f32le();
          c.br_if(lp.blk);
        }
        continue;
      }

      // Standard dst + src ops (masked to ONLY compute/read actually-written components!)
      const dstTok = args[0];
      const dm = ((dstTok >> 16) & 0xf) || 0xf;
      let argIdx = 1;
      const readNext = (dst, mask = 0xf) => { argIdx += emitReadSrc(args, argIdx, dst, mask); };

      switch (op) {
        case 1: readNext(RES, dm); emitWriteDst(dstTok, RES); break; // mov
        case 2: readNext(S0, dm); readNext(S1, dm); for (let m = 0; m < 4; m++) if (dm & (1 << m)) c.get(S0[m]).get(S1[m]).f32x4add().set(RES[m]); emitWriteDst(dstTok, RES); break; // add
        case 3: readNext(S0, dm); readNext(S1, dm); for (let m = 0; m < 4; m++) if (dm & (1 << m)) c.get(S0[m]).get(S1[m]).f32x4sub().set(RES[m]); emitWriteDst(dstTok, RES); break; // sub
        case 4: readNext(S0, dm); readNext(S1, dm); readNext(S2, dm); for (let m = 0; m < 4; m++) if (dm & (1 << m)) c.fma(() => c.get(S0[m]), () => c.get(S1[m]), () => c.get(S2[m])).set(RES[m]); emitWriteDst(dstTok, RES); break; // mad
        case 5: readNext(S0, dm); readNext(S1, dm); for (let m = 0; m < 4; m++) if (dm & (1 << m)) c.get(S0[m]).get(S1[m]).f32x4mul().set(RES[m]); emitWriteDst(dstTok, RES); break; // mul
        case 6: { // rcp
          const lane = dx9 ? 0 : 3;
          readNext(S0, 1 << lane);
          c.f32x4const(1.0).get(S0[lane]).f32x4div().set(RES[0]);
          for (let m = 1; m < 4; m++) if (dm & (1 << m)) c.get(RES[0]).set(RES[m]);
          emitWriteDst(dstTok, RES); break;
        }
        case 7: { // rsq
          const lane = dx9 ? 0 : 3;
          readNext(S0, 1 << lane);
          c.f32x4const(1.0).get(S0[lane]).f32x4abs().f32x4const(1e-30).f32x4fmax().f32x4sqrt().f32x4div().set(RES[0]);
          for (let m = 1; m < 4; m++) if (dm & (1 << m)) c.get(RES[0]).set(RES[m]);
          emitWriteDst(dstTok, RES); break;
        }
        case 8: // dp3
          readNext(S0, 7); readNext(S1, 7);
          emitDot3(c, S0, S1, t0); c.set(RES[0]);
          for (let m = 1; m < 4; m++) if (dm & (1 << m)) c.get(RES[0]).set(RES[m]);
          emitWriteDst(dstTok, RES); break;
        case 9: // dp4
          readNext(S0, 15); readNext(S1, 15);
          c.get(S0[0]).get(S1[0]).f32x4mul().set(t0);
          c.fma(() => c.get(S0[1]), () => c.get(S1[1]), () => c.get(t0)).set(t0);
          c.fma(() => c.get(S0[2]), () => c.get(S1[2]), () => c.get(t0)).set(t0);
          c.fma(() => c.get(S0[3]), () => c.get(S1[3]), () => c.get(t0)).set(RES[0]);
          for (let m = 1; m < 4; m++) if (dm & (1 << m)) c.get(RES[0]).set(RES[m]);
          emitWriteDst(dstTok, RES); break;
        case 10: readNext(S0, dm); readNext(S1, dm); for (let m = 0; m < 4; m++) if (dm & (1 << m)) c.get(S0[m]).get(S1[m]).f32x4fmin().set(RES[m]); emitWriteDst(dstTok, RES); break; // min
        case 11: readNext(S0, dm); readNext(S1, dm); for (let m = 0; m < 4; m++) if (dm & (1 << m)) c.get(S0[m]).get(S1[m]).f32x4fmax().set(RES[m]); emitWriteDst(dstTok, RES); break; // max
        case 12: // slt: S0 < S1 ? 1.0 : 0.0
          readNext(S0, dm); readNext(S1, dm);
          for (let m = 0; m < 4; m++) if (dm & (1 << m)) c.f32x4const(1.0).get(S0[m]).get(S1[m]).f32x4lt().v128and().set(RES[m]);
          emitWriteDst(dstTok, RES); break;
        case 13: // sge: S0 >= S1 ? 1.0 : 0.0
          readNext(S0, dm); readNext(S1, dm);
          for (let m = 0; m < 4; m++) if (dm & (1 << m)) c.f32x4const(1.0).get(S0[m]).get(S1[m]).f32x4ge().v128and().set(RES[m]);
          emitWriteDst(dstTok, RES); break;
        case 14: case 78: { // exp / expp
          const lane = dx9 ? 0 : 3;
          readNext(S0, 1 << lane);
          const x = S0[lane];
          if (op === 78 && major < 2) {
            c.get(x).f32x4floor().tee(t0).call(math.fnExp2).set(RES[0]);
            c.get(x).get(t0).f32x4sub().set(RES[1]);
            c.get(x).call(math.fnExp2).set(RES[2]);
            c.f32x4const(1.0).set(RES[3]);
          } else {
            c.get(x).call(math.fnExp2).set(RES[0]);
            for (let m = 1; m < 4; m++) if (dm & (1 << m)) c.get(RES[0]).set(RES[m]);
          }
          emitWriteDst(dstTok, RES); break;
        }
        case 15: case 79: { // log / logp
          const lane = dx9 ? 0 : 3;
          readNext(S0, 1 << lane);
          const x = S0[lane];
          c.get(x).call(math.fnLog2).set(RES[0]);
          for (let m = 1; m < 4; m++) if (dm & (1 << m)) c.get(RES[0]).set(RES[m]);
          emitWriteDst(dstTok, RES); break;
        }
        case 16: // lit
          readNext(S0, 11);
          c.f32x4const(1.0).set(RES[0]);
          c.get(S0[0]).f32x4const(0).f32x4fmax().set(RES[1]);
          c.get(S0[1]).f32x4const(0).f32x4fmax().get(S0[3]).f32x4clamp(-128, 128).call(math.fnPow)
            .get(S0[0]).f32x4const(0).f32x4gt().v128and().set(RES[2]);
          c.f32x4const(1.0).set(RES[3]);
          emitWriteDst(dstTok, RES); break;
        case 17: // dst: (1, S0.y*S1.y, S0.z, S1.w)
          readNext(S0, 6); readNext(S1, 10);
          c.f32x4const(1.0).set(RES[0]);
          c.get(S0[1]).get(S1[1]).f32x4mul().set(RES[1]);
          c.get(S0[2]).set(RES[2]);
          c.get(S1[3]).set(RES[3]);
          emitWriteDst(dstTok, RES); break;
        case 18: // lrp: S0 * (S1 - S2) + S2
          readNext(S0, dm); readNext(S1, dm); readNext(S2, dm);
          for (let m = 0; m < 4; m++) if (dm & (1 << m)) c.fma(() => c.get(S0[m]), () => c.get(S1[m]).get(S2[m]).f32x4sub(), () => c.get(S2[m])).set(RES[m]);
          emitWriteDst(dstTok, RES); break;
        case 19: // frc: x - floor(x)
          readNext(S0, dm);
          for (let m = 0; m < 4; m++) if (dm & (1 << m)) c.get(S0[m]).get(S0[m]).f32x4floor().f32x4sub().set(RES[m]);
          emitWriteDst(dstTok, RES); break;
        case 20: case 21: case 22: case 23: case 24: { // m4x4, m4x3, m3x4, m3x3, m3x2
          const rows = { 20: 4, 21: 3, 22: 4, 23: 3, 24: 2 }[op];
          const full = op === 20 || op === 21;
          readNext(S0, full ? 15 : 7);
          const mTok = args[argIdx];
          const base = mTok & 0x7ff, ct = regType(mTok);
          for (let r = 0; r < rows; r++) {
            if (!(dm & (1 << r))) continue;
            const rowTok = (mTok & ~0x7ff) | ((base + r) & 0x7ff);
            emitReadSrc([rowTok, args[argIdx + 1] ?? 0], 0, S1, full ? 15 : 7);
            c.get(S0[0]).get(S1[0]).f32x4mul().set(t0);
            c.fma(() => c.get(S0[1]), () => c.get(S1[1]), () => c.get(t0)).set(t0);
            c.fma(() => c.get(S0[2]), () => c.get(S1[2]), () => c.get(t0)).set(t0);
            if (full) c.fma(() => c.get(S0[3]), () => c.get(S1[3]), () => c.get(t0)).set(t0);
            c.get(t0).set(RES[r]);
          }
          for (let r = rows; r < 4; r++) if (dm & (1 << r)) c.f32x4const(r === 3 ? 1 : 0).set(RES[r]);
          emitWriteDst(dstTok, RES); void ct; break;
        }
        case 32: // pow
          readNext(S0, 1); readNext(S1, 1);
          c.get(S0[0]).get(S1[0]).call(math.fnPow).set(RES[0]);
          for (let m = 1; m < 4; m++) if (dm & (1 << m)) c.get(RES[0]).set(RES[m]);
          emitWriteDst(dstTok, RES); break;
        case 33: // crs
          readNext(S0, 7); readNext(S1, 7);
          if (dm & 1) c.get(S0[1]).get(S1[2]).f32x4mul().get(S0[2]).get(S1[1]).f32x4mul().f32x4sub().set(RES[0]);
          if (dm & 2) c.get(S0[2]).get(S1[0]).f32x4mul().get(S0[0]).get(S1[2]).f32x4mul().f32x4sub().set(RES[1]);
          if (dm & 4) c.get(S0[0]).get(S1[1]).f32x4mul().get(S0[1]).get(S1[0]).f32x4mul().f32x4sub().set(RES[2]);
          if (dm & 8) c.f32x4const(1.0).set(RES[3]);
          emitWriteDst(dstTok, RES); break;
        case 34: // sgn
          readNext(S0, dm);
          for (let m = 0; m < 4; m++) if (dm & (1 << m)) {
            c.f32x4const(1.0).get(S0[m]).f32x4const(0).f32x4gt().v128and()
              .f32x4const(1.0).get(S0[m]).f32x4const(0).f32x4lt().v128and().f32x4sub().set(RES[m]);
          }
          emitWriteDst(dstTok, RES); break;
        case 35: readNext(S0, dm); for (let m = 0; m < 4; m++) if (dm & (1 << m)) c.get(S0[m]).f32x4abs().set(RES[m]); emitWriteDst(dstTok, RES); break; // abs
        case 36: // nrm
          readNext(S0, 7);
          for (let m = 0; m < 3; m++) c.get(S0[m]).set(RES[m]);
          emitNorm3(c, RES, t0);
          if (dm & 8) c.f32x4const(1.0).set(RES[3]);
          emitWriteDst(dstTok, RES); break;
        case 37: // sincos
          readNext(S0, 1);
          if (dm & 1) c.get(S0[0]).call(math.fnCos).set(RES[0]);
          if (dm & 2) c.get(S0[0]).call(math.fnSin).set(RES[1]);
          if (dm & 4) c.f32x4const(0).set(RES[2]);
          if (dm & 8) c.f32x4const(0).set(RES[3]);
          emitWriteDst(dstTok, RES); break;
        case 46: // mova
          readNext(S0, dm);
          if (a0) {
            for (let m = 0; m < 4; m++) if (dm & (1 << m)) c.get(S0[m]).f32x4const(0.5).f32x4add().f32x4floor().i32x4ftrunc_s().set(a0[m]);
          }
          break;
        case 90: // dp2add
          readNext(S0, 3); readNext(S1, 3); readNext(S2, 1);
          c.get(S0[0]).get(S1[0]).f32x4mul().set(t0);
          c.fma(() => c.get(S0[1]), () => c.get(S1[1]), () => c.get(t0)).get(S2[0]).f32x4add().set(RES[0]);
          for (let m = 1; m < 4; m++) if (dm & (1 << m)) c.get(RES[0]).set(RES[m]);
          emitWriteDst(dstTok, RES); break;
        default:
          unsupported.add(op);
          break;
      }
    }
    if (unsupported.size && log) log(`d3d-soft: unsupported VS opcodes: ${[...unsupported].join(',')}`);

    // Store outputs + precomputed clipCode + pre-projected screen coords (x_4, y_4, sz, rhw)
    emitStoreVec4Transposed(c, oPos, outPtr, OV.POS, t0, t1, t2, t3);
    if (wroteD0) {
      emitStoreVec4Transposed(c, oD0, outPtr, OV.D0, t0, t1, t2, t3);
    } else {
      c.f32x4const(1.0).set(t0);
      for (let lane = 0; lane < 4; lane++) c.get(outPtr).get(t0).v128store(OUT_VERT_BYTES * lane + OV.D0);
    }
    if (wroteD1) {
      emitStoreVec4Transposed(c, oD1, outPtr, OV.D1, t0, t1, t2, t3);
    } else {
      c.f32x4const(0.0).set(t0);
      for (let lane = 0; lane < 4; lane++) c.get(outPtr).get(t0).v128store(OUT_VERT_BYTES * lane + OV.D1);
    }
    emitClipAndPreProject(c, oPos, oFog, oPts, false, uPtr, SHU.VIEWPORT, outPtr, t0, t1, t2, t3, RES[0], RES[1], RES[2], RES[3]);
    for (const [ti, tv] of oT) emitStoreVec4Transposed(c, tv, outPtr, OV.TEX0 + ti * 16, t0, t1, t2, t3);
  });

  wasmBytes._maxVsConst = maxVsConst;
  wasmBytes._usesConstIB = usesConstIB;
  return wasmBytes;
}
