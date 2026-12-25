// Direct3D 8/9 backend on WebGL2. Resources live in guest memory (see win32/d3d8.js and
// win32/d3d9.js); this module mirrors them into GL objects lazily (uploads on Unlock/dirty),
// builds fixed-function or translated shader programs from the device state at draw time, and
// maps render states, texture stage / sampler states, blending, depth/stencil, fog, scissor and
// viewport onto GL. DX8 and DX9 devices share the state model; DX9 adds vertex declarations,
// sampler states, shader objects (SM 1.x–2.x), stream offsets, base vertices, MRT/scissor.
import { FMT, FLOAT_FORMATS, surfacePitch, surfaceBytes, readFloatTexels, writeFloatTexels, floatsToRgba8, texKindOf, texChannels } from '../win32/d3d8.js';
import { fvfLayout, declLayout, ffVertexShader, ffFragmentShader, ffProgramFromKey, flatVaryings, translateVertexShader, translatePixelShader, leanShaders, RS, TSS, TOP, TS_WORLD, TS_VIEW, TS_PROJECTION, TS_TEXTURE0, MAX_STAGES, MAX_LIGHTS } from './d3d8-shaders.js';
import { translateVertexShader9, translatePixelShader9, semName, disasmShader9, OPN, instanceCount, streamDivisor, constReads9 } from './d3d9-shaders.js';
import { programSourceKey, programSourceId, PROGRAM_GLSL_VERSION, programRecipe, codeToText, codeFromText } from './program-id.js';
import { acct, C as ACCT } from '../core/frame-acct.js';
import { apiOpt } from '../core/api-opt.js';
import { GpuProbe } from './gpu-probe.js';
import { FlickerProbe } from './flicker-probe.js';
import { RenderScale, glRect, glEdgeX, glEdgeY, scaledSize, scaledLevel, resampleRgba } from './render-scale.js';
import { StaticGeoPool, TexArrayPool, INST_UNIFORM_VEC4S, UBO_INST_VEC4S, MAX_POOLED_BUF, MAX_TEX_ARR_DIM, buildTexArraySources, buildInstVcSources, buildInstFfSources } from './gl-batch-pools.js';
import { optimizeProgramSources, canUseZOnlyFs, ZONLY_FS } from './gl-shader-opt.js';
import { gpuInfo, gpuClass } from '../web/gpu-class.js';

/** the depth formats with stencil bits: D15S1, D24S8, D24X4S4, D24FS8 (83; 82 is D32F_LOCKABLE: none) */
const STENCIL_FORMATS = new Set([73, 75, 79, 83]);

const D3D_OK = 0;
const PT = { POINTLIST: 1, LINELIST: 2, LINESTRIP: 3, TRIANGLELIST: 4, TRIANGLESTRIP: 5, TRIANGLEFAN: 6 };
const SAMP = { ADDRESSU: 1, ADDRESSV: 2, ADDRESSW: 3, BORDERCOLOR: 4, MAGFILTER: 5, MINFILTER: 6, MIPFILTER: 7, MIPMAPLODBIAS: 8, MAXMIPLEVEL: 9, MAXANISOTROPY: 10, SRGBTEXTURE: 11 };
const SAMP_TO_TSS = { [SAMP.ADDRESSU]: TSS.ADDRESSU, [SAMP.ADDRESSV]: TSS.ADDRESSV, [SAMP.ADDRESSW]: TSS.ADDRESSW, [SAMP.BORDERCOLOR]: TSS.BORDERCOLOR, [SAMP.MAGFILTER]: TSS.MAGFILTER, [SAMP.MINFILTER]: TSS.MINFILTER, [SAMP.MIPFILTER]: TSS.MIPFILTER, [SAMP.MIPMAPLODBIAS]: TSS.MIPMAPLODBIAS, [SAMP.MAXMIPLEVEL]: TSS.MAXMIPLEVEL, [SAMP.MAXANISOTROPY]: TSS.MAXANISOTROPY };
/** the render states a signed frame's values record mixes beside TEXTUREFACTOR and the material (valDraw) */
const VAL_RS = [RS.AMBIENT, RS.ALPHAREF, RS.FOGCOLOR, RS.FOGSTART, RS.FOGEND, RS.FOGDENSITY];
const RS9 = { SCISSORTESTENABLE: 174, SLOPESCALEDEPTHBIAS: 175, TWOSIDEDSTENCILMODE: 185, CCW_STENCILFAIL: 186, CCW_STENCILZFAIL: 187, CCW_STENCILPASS: 188, CCW_STENCILFUNC: 189, BLENDFACTOR: 193, DEPTHBIAS: 195, SEPARATEALPHABLENDENABLE: 206, SRCBLENDALPHA: 207, DESTBLENDALPHA: 208, BLENDOPALPHA: 209 };
const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer);
const asFloat = (v) => { u32[0] = v >>> 0; return f32[0]; };
const colorToVec = (c, out = new Float32Array(4)) => { out[0] = ((c >> 16) & 0xff) / 255; out[1] = ((c >> 8) & 0xff) / 255; out[2] = (c & 0xff) / 255; out[3] = ((c >>> 24) & 0xff) / 255; return out; };
const IDENTITY = Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
/** First n floats equal (NaN placeholders never match: fresh caches always upload). */
const byNumber = (a, b) => a - b;
const sameF32 = (a, b, n) => { for (let i = 0; i < n; i++) if (a[i] !== b[i]) return false; return true; };
const isDxt = (f) => f === FMT.DXT1 || f === FMT.DXT2 || f === FMT.DXT3 || f === FMT.DXT4 || f === FMT.DXT5;
/** FVF attribute name -> DX9 semantic name (shaders used together with SetFVF) */
const FVF_SEM = { pos: semName(0, 0), blendweight: semName(1, 0), blendindices: semName(2, 0), normal: semName(3, 0), psize: semName(4, 0), diffuse: semName(10, 0), specular: semName(10, 1) };
for (let i = 0; i < 8; i++) FVF_SEM['tex' + i] = semName(5, i);

/** Decode one DXT1/3/5 surface to RGBA8. */
export function decodeDxt(fmt, src, w, h) {
  const out = new Uint8Array(w * h * 4);
  const bw = Math.max(1, (w + 3) >> 2), bh = Math.max(1, (h + 3) >> 2);
  const bs = fmt === FMT.DXT1 ? 8 : 16;
  const c = [new Uint8Array(4), new Uint8Array(4), new Uint8Array(4), new Uint8Array(4)];
  const alphas = new Uint8Array(16), at = new Uint8Array(8);
  const expand = (v, o) => { o[0] = ((v >> 11) & 31) * 255 / 31 | 0; o[1] = ((v >> 5) & 63) * 255 / 63 | 0; o[2] = (v & 31) * 255 / 31 | 0; o[3] = 255; };
  for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
    let p = (by * bw + bx) * bs;
    if (fmt !== FMT.DXT1) {
      if (fmt === FMT.DXT2 || fmt === FMT.DXT3) { for (let i = 0; i < 16; i++) { const v = (src[p + (i >> 1)] >> ((i & 1) * 4)) & 15; alphas[i] = v * 17; } }
      else {
        const a0 = src[p], a1 = src[p + 1];
        at[0] = a0; at[1] = a1;
        if (a0 > a1) for (let i = 1; i < 7; i++) at[i + 1] = ((7 - i) * a0 + i * a1) / 7 | 0; else { for (let i = 1; i < 5; i++) at[i + 1] = ((5 - i) * a0 + i * a1) / 5 | 0; at[6] = 0; at[7] = 255; }
        const lo = src[p + 2] | (src[p + 3] << 8) | (src[p + 4] << 16), hi = src[p + 5] | (src[p + 6] << 8) | (src[p + 7] << 16);
        for (let i = 0; i < 8; i++) alphas[i] = at[(lo >>> (3 * i)) & 7];
        for (let i = 0; i < 8; i++) alphas[8 + i] = at[(hi >>> (3 * i)) & 7];
      }
      p += 8;
    }
    const c0 = src[p] | (src[p + 1] << 8), c1 = src[p + 2] | (src[p + 3] << 8);
    expand(c0, c[0]); expand(c1, c[1]);
    if (fmt !== FMT.DXT1 || c0 > c1) { for (let i = 0; i < 3; i++) { c[2][i] = (2 * c[0][i] + c[1][i]) / 3 | 0; c[3][i] = (c[0][i] + 2 * c[1][i]) / 3 | 0; } c[2][3] = c[3][3] = 255; }
    else { for (let i = 0; i < 3; i++) { c[2][i] = (c[0][i] + c[1][i]) >> 1; c[3][i] = 0; } c[2][3] = 255; c[3][3] = 0; }
    const idx = src[p + 4] | (src[p + 5] << 8) | (src[p + 6] << 16) | (src[p + 7] << 24);
    for (let i = 0; i < 16; i++) {
      const x = bx * 4 + (i & 3), y = by * 4 + (i >> 2);
      if (x >= w || y >= h) continue;
      const col = c[(idx >>> (2 * i)) & 3];
      const o = (y * w + x) * 4;
      out[o] = col[0]; out[o + 1] = col[1]; out[o + 2] = col[2];
      out[o + 3] = fmt === FMT.DXT1 ? col[3] : alphas[i];
    }
  }
  return out;
}

/**
 * Convert a guest surface to RGBA8 bytes (into `out` when it is given and large enough: a view of its first w * h * 4
 * bytes — uploads reuse one buffer instead of allocating one per level).
 */
export function surfaceToRgba(mem, fmt, addr, w, h, pitch, out = null) {
  if (isDxt(fmt)) return decodeDxt(fmt, mem.bytes(addr, surfaceBytes(fmt, w, h)), w, h);
  const n = w * h * 4;
  out = out && out.length >= n ? out.subarray(0, n) : new Uint8Array(n);
  // 8- and 16-bit formats: the RGBA8 of every texel value in a table (built once per format by the per-row conversion
  // below), one lookup per texel
  const bpp = TABLE_BPP[fmt];
  if (bpp) {
    const lut = texelTable(fmt, bpp), dst = new Uint32Array(out.buffer, out.byteOffset, w * h), u8 = mem.u8;
    if (bpp === 1) { for (let y = 0; y < h; y++) for (let x = 0, s = addr + y * pitch, o = y * w; x < w; x++) dst[o + x] = lut[u8[s + x]]; }
    else if (((addr | pitch | u8.byteOffset) & 1) === 0) { const src = new Uint16Array(u8.buffer, u8.byteOffset, u8.length >>> 1); for (let y = 0; y < h; y++) for (let x = 0, s = (addr + y * pitch) >>> 1, o = y * w; x < w; x++) dst[o + x] = lut[src[s + x]]; }
    else for (let y = 0; y < h; y++) for (let x = 0, s = addr + y * pitch, o = y * w; x < w; x++, s += 2) dst[o + x] = lut[u8[s] | (u8[s + 1] << 8)];
    return out;
  }
  return convertRows(mem, fmt, addr, w, h, pitch, out);
}
/** bytes per texel of the formats converted through a table of every texel value */
const TABLE_BPP = { [FMT.R5G6B5]: 2, [FMT.X1R5G5B5]: 2, [FMT.A1R5G5B5]: 2, [FMT.A4R4G4B4]: 2, [FMT.X4R4G4B4]: 2, [FMT.A8L8]: 2, [FMT.V8U8]: 2, 81: 2, [FMT.A8]: 1, [FMT.L8]: 1, [FMT.P8]: 1, [FMT.A4L4]: 1 };
const TEXEL_TABLES = new Map();
/** RGBA8 (a little-endian word) of each value of an 8- or 16-bit format: convertRows over a row holding every value */
function texelTable(fmt, bpp) {
  let t = TEXEL_TABLES.get(fmt);
  if (!t) {
    const count = bpp === 1 ? 256 : 65536, src = new Uint8Array(count * bpp);
    for (let v = 0; v < count; v++) { src[v * bpp] = v & 255; if (bpp === 2) src[v * bpp + 1] = v >> 8; }
    const rgba = convertRows({ u8: src, u32: null }, fmt, 0, count, 1, count * bpp, new Uint8Array(count * 4));
    t = new Uint32Array(rgba.buffer, rgba.byteOffset, count);
    TEXEL_TABLES.set(fmt, t);
  }
  return t;
}
/** The per-row conversion of the uncompressed formats into `out` (w * h * 4 bytes). */
function convertRows(mem, fmt, addr, w, h, pitch, out) {
  const u8 = mem.u8;
  let out32 = null;
  for (let y = 0; y < h; y++) {
    let s = addr + y * pitch, o = y * w * 4;
    switch (fmt) {
      case FMT.A8R8G8B8: case FMT.X8R8G8B8: {
        if ((s & 3) === 0) { // whole-pixel swizzle B,G,R,A -> R,G,B,A on 32-bit lanes
          const src = mem.u32, dst = out32 ?? (out32 = new Uint32Array(out.buffer, out.byteOffset, out.length >> 2)); const alpha = fmt === FMT.X8R8G8B8 ? 0xff000000 : 0;
          for (let x = 0, si = s >> 2, oi = o >> 2; x < w; x++, si++, oi++) { const p = src[si]; dst[oi] = ((p & 0xff00ff00) | ((p & 0xff) << 16) | ((p >>> 16) & 0xff) | alpha) >>> 0; }
        } else for (let x = 0; x < w; x++, s += 4, o += 4) { out[o] = u8[s + 2]; out[o + 1] = u8[s + 1]; out[o + 2] = u8[s]; out[o + 3] = fmt === FMT.X8R8G8B8 ? 255 : u8[s + 3]; }
        break;
      }
      case FMT.A8B8G8R8: case 33: for (let x = 0; x < w; x++, s += 4, o += 4) { out[o] = u8[s]; out[o + 1] = u8[s + 1]; out[o + 2] = u8[s + 2]; out[o + 3] = fmt === 33 ? 255 : u8[s + 3]; } break;
      case FMT.R8G8B8: for (let x = 0; x < w; x++, s += 3, o += 4) { out[o] = u8[s + 2]; out[o + 1] = u8[s + 1]; out[o + 2] = u8[s]; out[o + 3] = 255; } break;
      case FMT.R5G6B5: for (let x = 0; x < w; x++, s += 2, o += 4) { const v = u8[s] | (u8[s + 1] << 8); out[o] = ((v >> 11) & 31) * 255 / 31 | 0; out[o + 1] = ((v >> 5) & 63) * 255 / 63 | 0; out[o + 2] = (v & 31) * 255 / 31 | 0; out[o + 3] = 255; } break;
      case FMT.X1R5G5B5: case FMT.A1R5G5B5: for (let x = 0; x < w; x++, s += 2, o += 4) { const v = u8[s] | (u8[s + 1] << 8); out[o] = ((v >> 10) & 31) * 255 / 31 | 0; out[o + 1] = ((v >> 5) & 31) * 255 / 31 | 0; out[o + 2] = (v & 31) * 255 / 31 | 0; out[o + 3] = fmt === FMT.A1R5G5B5 ? (v & 0x8000 ? 255 : 0) : 255; } break;
      case FMT.A4R4G4B4: case FMT.X4R4G4B4: for (let x = 0; x < w; x++, s += 2, o += 4) { const v = u8[s] | (u8[s + 1] << 8); out[o] = ((v >> 8) & 15) * 17; out[o + 1] = ((v >> 4) & 15) * 17; out[o + 2] = (v & 15) * 17; out[o + 3] = fmt === FMT.A4R4G4B4 ? ((v >> 12) & 15) * 17 : 255; } break;
      case FMT.A8: for (let x = 0; x < w; x++, s++, o += 4) { out[o] = out[o + 1] = out[o + 2] = 0; out[o + 3] = u8[s]; } break;
      case FMT.L8: case FMT.P8: for (let x = 0; x < w; x++, s++, o += 4) { out[o] = out[o + 1] = out[o + 2] = u8[s]; out[o + 3] = 255; } break;
      case 81: for (let x = 0; x < w; x++, s += 2, o += 4) { out[o] = out[o + 1] = out[o + 2] = u8[s + 1]; out[o + 3] = 255; } break; // L16
      case FMT.A8L8: for (let x = 0; x < w; x++, s += 2, o += 4) { out[o] = out[o + 1] = out[o + 2] = u8[s]; out[o + 3] = u8[s + 1]; } break;
      case FMT.A4L4: for (let x = 0; x < w; x++, s++, o += 4) { const l = (u8[s] & 15) * 17; out[o] = out[o + 1] = out[o + 2] = l; out[o + 3] = (u8[s] >> 4) * 17; } break;
      case FMT.V8U8: for (let x = 0; x < w; x++, s += 2, o += 4) { out[o] = (u8[s] + 128) & 0xff; out[o + 1] = (u8[s + 1] + 128) & 0xff; out[o + 2] = 255; out[o + 3] = 255; } break;
      case FMT.Q8W8V8U8: for (let x = 0; x < w; x++, s += 4, o += 4) { out[o] = (u8[s] + 128) & 0xff; out[o + 1] = (u8[s + 1] + 128) & 0xff; out[o + 2] = (u8[s + 2] + 128) & 0xff; out[o + 3] = (u8[s + 3] + 128) & 0xff; } break;
      case FMT.V16U16: for (let x = 0; x < w; x++, s += 4, o += 4) { out[o] = (u8[s + 1] + 128) & 0xff; out[o + 1] = (u8[s + 3] + 128) & 0xff; out[o + 2] = 255; out[o + 3] = 255; } break;
      case FMT.G16R16: for (let x = 0; x < w; x++, s += 4, o += 4) { out[o] = u8[s + 1]; out[o + 1] = u8[s + 3]; out[o + 2] = 0; out[o + 3] = 255; } break;
      case FMT.A2B10G10R10: case FMT.A2R10G10B10: for (let x = 0; x < w; x++, s += 4, o += 4) { const v = u8[s] | (u8[s + 1] << 8) | (u8[s + 2] << 16) | (u8[s + 3] << 24); const r = (v & 1023) >> 2, g = ((v >> 10) & 1023) >> 2, b = ((v >> 20) & 1023) >> 2, a = ((v >>> 30) & 3) * 85; if (fmt === FMT.A2B10G10R10) { out[o] = r; out[o + 2] = b; } else { out[o] = b; out[o + 2] = r; } out[o + 1] = g; out[o + 3] = a; } break;
      case FMT.R16F: case FMT.G16R16F: case FMT.A16B16G16R16F: case FMT.R32F: case FMT.G32R32F: case FMT.A32B32G32R32F: { // (as RGBA8, clamped: captures, diagnostics)
        out.set(floatsToRgba8(readFloatTexels(u8, s, w, 1, 0, fmt)), o);
        break;
      }
      default: for (let x = 0; x < w; x++, s += 4, o += 4) { out[o] = u8[s + 2]; out[o + 1] = u8[s + 1]; out[o + 2] = u8[s]; out[o + 3] = 255; }
    }
  }
  return out;
}

// constant uniform names (template strings built per draw would defeat the location cache)
const names = (p, n) => Array.from({ length: n }, (_, i) => `${p}[${i}]`);
const TEX_U = { tex: names('u_tex', 16).map((x) => x.replace(/\[(\d+)\]$/, '$1')), cube: names('u_cube', 16).map((x) => x.replace(/\[(\d+)\]$/, '$1')), vol: names('u_vol', 16).map((x) => x.replace(/\[(\d+)\]$/, '$1')) };
let blendOpsCache = null; const BLEND_OPS = (gl) => blendOpsCache ?? (blendOpsCache = [gl.FUNC_ADD, gl.FUNC_ADD, gl.FUNC_SUBTRACT, gl.FUNC_REVERSE_SUBTRACT, gl.MIN, gl.MAX]);
/** program signature inputs: render states with the defaults programUncached reads them with (pairs state, default) */
const SIG_RS = [RS.SHADEMODE, 2, RS.LIGHTING, 1, RS.FOGENABLE, 0, RS.FOGTABLEMODE, 0, RS.FOGVERTEXMODE, 0, RS.COLORVERTEX, 1, RS.DIFFUSEMATERIALSOURCE, 1, RS.SPECULARMATERIALSOURCE, 2,
  RS.AMBIENTMATERIALSOURCE, 0, RS.EMISSIVEMATERIALSOURCE, 0, RS.SPECULARENABLE, 0, RS.LOCALVIEWER, 1, RS.NORMALIZENORMALS, 0, RS.RANGEFOGENABLE, 0, RS.VERTEXBLEND, 0,
  RS.ALPHATESTENABLE, 0, RS.ALPHAFUNC, 8];
/** stage states of the signature besides COLOROP / ALPHAOP / TEXCOORDINDEX, whose defaults depend on the stage (pairs state, default) */
const SIG_TSS = [TSS.COLORARG1, 2, TSS.COLORARG2, 1, TSS.COLORARG0, 1, TSS.ALPHAARG1, 2, TSS.ALPHAARG2, 1, TSS.ALPHAARG0, 1, TSS.RESULTARG, 1, TSS.TEXTURETRANSFORMFLAGS, 0];
const U_VC = names('u_vc', 256), U_PC = names('u_pc', 32);
const U_WORLD = names('u_world', 4), U_TEXMAT = names('u_texmat', 8), U_VCB = names('u_vcb', 16), U_PCB = names('u_pcb', 16), U_BUMPENV = names('u_bumpEnv', 8);

// Shared std140 Uniform Buffer Objects (ORTHROS_GL_UBO=0 disables):
// Binding 0 (UboGlobal, 128 B): viewport, 1/viewport, flipY, pointSize, depthRange, alphaRef, fog, tfactor, ambient.
// Binding 1 (UboFF, 1888 B): world[4], view, proj, texmat[8], mat[5], ld[56], numLights (exact GPU transform order).
// Binding 2 (UboInst, 16384 B): per-instance constants/matrices for auto-instancing.
// Binding 3 (UboVC, 4096 B): shared D3D vertex shader float constants u_vc[256].
// Binding 4 (UboPC, 512 B): shared D3D pixel shader float constants u_pc[32].
const UBO_GLOBAL_FLOATS = 32, UBO_FF_FLOATS = 472, UBO_VC_FLOATS = 1024, UBO_PC_FLOATS = 128;
const UBO_GLOBAL_DECL = 'layout(std140) uniform UboGlobal { vec4 g_viewport; vec4 g_vpAux; vec4 g_depthAlpha; vec4 g_fog; vec4 g_fogColor; vec4 g_tfactor; vec4 g_ambient; vec4 g_pad; };';
const UBO_FF_DECL = 'layout(std140) uniform UboFF { mat4 f_world[4]; mat4 f_view; mat4 f_proj; mat4 f_texmat[8]; vec4 f_mat[5]; vec4 f_ld[56]; ivec4 f_info; };';
const UBO_VC_DECL = 'layout(std140) uniform UboVC { vec4 u_vc[256]; };';
const UBO_PC_DECL = 'layout(std140) uniform UboPC { vec4 u_pc[32]; };';
const uboAvailable = (gl) => ((gl.getParameter(gl.MAX_UNIFORM_BUFFER_BINDINGS) | 0) >= 8) && globalThis.ORTHROS_GL_UBO !== 0 && !(globalThis.ORTHROS_GL_UNIFORM_CHECK > 0);

/** Rewrite standalone shared/FF uniform declarations in VS/FS GLSL to use UboGlobal (binding 0), UboFF (binding 1), and optionally UboVC/UboPC (bindings 3/4). */
export function applyUboBlocks(vsSrc, fsSrc, useConstUbo = true) {
  let vs = vsSrc, fs = fsSrc;
  const vm = vs.indexOf('void main');
  if (vm > 0) {
    let vh = vs.slice(0, vm), vb = vs.slice(vm);
    const isFF = vh.includes('uniform mat4 u_world[4];');
    const usesGlobal = /\b(u_viewport|u_depthRange|u_flipY|u_fog|u_pointSize|u_ambient)\b/.test(vb);
    const hasVcDecl = useConstUbo && /uniform vec4 u_vc\[\d+\];/.test(vh);
    const usesVc = hasVcDecl && /\bu_vc\b/.test(vb);
    if (useConstUbo) vh = vh.replace(/uniform vec4 u_vc\[\d+\];\s*/g, '');
    vh = vh
      .replace(/uniform vec4 u_viewport;\s*/g, '')
      .replace(/uniform vec2 u_depthRange;\s*/g, '')
      .replace(/uniform float u_flipY;\s*/g, '')
      .replace(/uniform vec4 u_fog;\s*/g, '')
      .replace(/uniform float u_pointSize;\s*/g, '')
      .replace(/uniform vec4 u_ambient;\s*/g, '');
    if (isFF) {
      vh = vh
        .replace(/uniform mat4 u_world\[4\];\s*/g, '')
        .replace(/uniform mat4 u_view;\s*/g, '')
        .replace(/uniform mat4 u_proj;\s*/g, '')
        .replace(/uniform mat4 u_texmat\[8\];\s*/g, '')
        .replace(/uniform vec4 u_mat\[5\];\s*/g, '')
        .replace(/uniform vec4 u_ld\[\d+\];\s*/g, '')
        .replace(/uniform int u_numLights;\s*/g, '');
      // Keep exact GPU transform order (f_proj * (f_view * (f_world[0] * pos))) for 0.0 ULP gl_Position invariance.
      vb = vb
        .replace(/\bu_world\b/g, 'f_world')
        .replace(/\bu_view\b/g, 'f_view')
        .replace(/\bu_proj\b/g, 'f_proj')
        .replace(/\bu_texmat\b/g, 'f_texmat')
        .replace(/\bu_mat\b/g, 'f_mat')
        .replace(/\bu_ld\b/g, 'f_ld')
        .replace(/\bu_numLights\b/g, 'f_info.x');
    }
    if (usesGlobal) {
      vb = vb
        .replace(/\/\s*u_viewport\.z\b/g, '* g_vpAux.x')
        .replace(/\/\s*u_viewport\.w\b/g, '* g_vpAux.y')
        .replace(/\bu_viewport\b/g, 'g_viewport')
        .replace(/\bu_depthRange\b/g, 'g_depthAlpha.xy')
        .replace(/\bu_flipY\b/g, 'g_vpAux.z')
        .replace(/\bu_pointSize\b/g, 'g_vpAux.w')
        .replace(/\bu_fog\b/g, 'g_fog')
        .replace(/\bu_ambient\b/g, 'g_ambient');
    }
    const usesFF = isFF && /\bf_(mvp|wv|nmat|world|view|proj|texmat|mat|ld|info)\b/.test(vb);
    const decls = (usesGlobal ? UBO_GLOBAL_DECL + '\n' : '') + (usesFF ? UBO_FF_DECL + '\n' : '') + (usesVc ? UBO_VC_DECL + '\n' : '');
    vs = vh + decls + vb;
  }
  const fm = fs.indexOf('void main');
  if (fm > 0) {
    let fh = fs.slice(0, fm), fb = fs.slice(fm);
    const usesGlobal = /\b(u_tfactor|u_fogColor|u_fogParams|u_alphaRef)\b/.test(fb);
    const hasPcDecl = useConstUbo && /uniform vec4 u_pc\[\d+\];/.test(fh);
    const usesPc = hasPcDecl && /\bu_pc\b/.test(fb);
    if (useConstUbo) fh = fh.replace(/uniform vec4 u_pc\[\d+\];\s*/g, '');
    fh = fh
      .replace(/uniform vec4 u_tfactor;\s*/g, '')
      .replace(/uniform vec4 u_fogColor;\s*/g, '')
      .replace(/uniform vec4 u_fogParams;\s*/g, '')
      .replace(/uniform float u_alphaRef;\s*/g, '');
    if (usesGlobal) {
      fb = fb
        .replace(/floor\(u_alphaRef \* 255\.0 \+ 0\.5\)/g, 'g_depthAlpha.w')
        .replace(/\bu_tfactor\b/g, 'g_tfactor')
        .replace(/\bu_fogColor\b/g, 'g_fogColor')
        .replace(/\bu_fogParams\b/g, 'g_fog')
        .replace(/\bu_alphaRef\b/g, 'g_depthAlpha.z');
    }
    const fDecls = (usesGlobal ? UBO_GLOBAL_DECL + '\n' : '') + (usesPc ? UBO_PC_DECL + '\n' : '');
    fs = fh + fDecls + fb;
  }
  return { vs, fs };
}
/** a program's integer / boolean constant uniforms: locations (bools: [register, location, ...] of those it has) and what it last received */
function intBoolUniforms(U) {
  const bools = (names) => { const out = []; names.forEach((n, i) => { const l = U(n); if (l) out.push(i, l); }); return out; };
  const seen = () => ({ iSrc: null, i: new Int32Array(64), bSrc: null, b: new Int32Array(16) });
  return { vi: U('u_vci[0]'), pi: U('u_pci[0]'), vb: bools(U_VCB), pb: bools(U_PCB), v: seen(), p: seen() };
}
/** integer registers to a program when they differ from what it last received (`seen`) */
function syncInts(gl, seen, l, src) {
  let same = seen.iSrc === src && src.length <= 64;
  if (same) for (let i = 0; i < src.length; i++) if (seen.i[i] !== src[i]) { same = false; break; }
  if (same) return;
  gl.uniform4iv(l, src);
  seen.iSrc = src; if (src.length <= 64) seen.i.set(src);
}
/** boolean registers likewise, one uniform each (`list`: [register, location, ...]) */
function syncBools(gl, seen, list, src) {
  const fresh = seen.bSrc !== src; seen.bSrc = src;
  for (let k = 0; k < list.length; k += 2) { const r = list[k], v = src[r]; if (fresh || seen.b[r] !== v) { seen.b[r] = v; gl.uniform1i(list[k + 1], v); } }
}
/** constant writes remembered per stage (constTouched): a program synced fewer writes ago compares only their union */
const CLOG_N = 256;
/** the transform slots a program has a matrix uniform for, with their locations: [slot, location, ...] (applyState order) */
function transformUniforms(U) {
  const out = [], add = (slot, l) => { if (l) out.push(slot, l); };
  for (let i = 0; i < 4; i++) add(TS_WORLD + i, U(U_WORLD[i]));
  add(TS_VIEW, U('u_view')); add(TS_PROJECTION, U('u_proj'));
  for (let i = 0; i < MAX_STAGES; i++) add(TS_TEXTURE0 + i, U(U_TEXMAT[i]));
  return out;
}

export class WebGLDevice {
  /**
   * @param {WebGL2RenderingContext} gl
   * @param {any} dev the d3d8.js / d3d9.js Device
   * @param {{ log?: (m: string) => void }} [opts]
   */
  constructor(gl, dev, opts = {}) {
    this.gl = gl; this.dev = dev; this.mem = dev.proc.mem;
    this.log = opts.log ?? (() => {});
    this.pc = opts.programCache ?? null; // (shared by the devices of this GL context, see createWebGLBackend)
    this.pc?.devices?.add(this);
    // the GL state cache (`gs`, see invalidateGlState) is the context's, as the state it mirrors: one for every device of
    // the context (programCache: one per context). Each device with its own, a device drawing after another believed its
    // program, framebuffer, vertex array, textures and raster states still bound — GL had the other's, no error raised.
    this.glCtx = this.pc ? (this.pc.glCtx ??= { gs: null }) : { gs: null };
    this.s3tc = gl.getExtension('WEBGL_compressed_texture_s3tc');
    if (opts.log) opts.log(`d3d-webgl: ${gl.getParameter(gl.RENDERER)} | s3tc ${this.s3tc ? 'yes' : 'no (DXT decoded on the CPU)'} | max texture ${gl.getParameter(gl.MAX_TEXTURE_SIZE)}`);
    this.aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    this.multiDraw = gl.getExtension('WEBGL_multi_draw');
    this.hasUbo = (gl.getParameter(gl.MAX_UNIFORM_BUFFER_BINDINGS) | 0) >= 8;
    const maxVVec = (gl.getParameter(gl.MAX_VERTEX_UNIFORM_VECTORS) | 0) || 256;
    this.instMaxVec4s = maxVVec >= 256 ? INST_UNIFORM_VEC4S : 32;
    this.floatExts();
    this.uploadUnit = Math.min(gl.getParameter(gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS) || 32, 32) - 1; // (stages and shader samplers use units 0..15; see bindForUpload)
    this.firstVertexConvention();
    this.programs = new Map(); // program key -> record (several keys share a record when they build the same sources)
    this.programsBySrc = new Map(); // programSourceKey -> record: GL programs by what GL compiles (see program-id.js)
    this.textures = new Map(); // resource id -> { tex, target }
    this.dxtStaging = new Set(); // FIFO/LRU staging queue for unpooled DXT copies (bounded at 8 MiB)
    this.dxtStagingBytes = 0;
    this.dxtPooledBytes = 0; // 24 MiB budget reserved strictly for DXT textures currently pooled in growing TexArray slabs
    this.texGen = 0; // (moves when the GL textures are all dropped: records kept on resources, see glTexture)
    this.buffers = new Map(); // resource id -> { buf, size }
    this.fbos = new Map(); // surface id -> fbo
    this.depths = new Map(); // `<depth surface id>:<w>x<h>` -> a depth-stencil storage (syncDepth)
    this.samplerPool = new Map(); // parameter combination -> WebGLSampler
    this.cLog = [0, 1].map(() => ({ seq: 0, lo: new Int32Array(CLOG_N), hi: new Int32Array(CLOG_N) })); // (constant writes: constTouched)
    this.cMax = [0, 0]; this.cMaxSrc = [null, null]; // high-water mark of touched floats per stage (caps scans on relative-indexed shaders)
    this.invalidateGlState();
    this.upVbo = gl.createBuffer(); this.upIbo = gl.createBuffer();
    this.vao = gl.createVertexArray();
    this.staticPool = new StaticGeoPool();
    this.texArrPool = new TexArrayPool(gl);
    this.tmpWv = new Float32Array(16); this.tmpMvp = new Float32Array(16);
    this.stats = { draws: 0, batchedDraws: 0, shadowSkips: 0, programs: 0, uploads: 0, errors: 0, vaos: 0 };
    const instF32 = new Float32Array(UBO_INST_VEC4S * 4);
    const d0VcF32 = new Float32Array(1024), d0PcF32 = new Float32Array(256);
    this.batch = {
      kind: 0, mode: 0, d3dType: 0, idxType: 0, idxBytes: 2, n: 0,
      counts: new Int32Array(256), offsets: new Int32Array(256),
      rt: null, ds: null, vs: null, ps: null, fvf: 0, decl: null,
      sv: -1, tv: -1, cv: -1, txv: -1, vv: -1, lv: -1,
      ib: null, ibPtr: 0, vb0: null, vb0Ptr: 0, vb0Off: 0, vb0Stride: 0, base: 0,
      P: null, info: null, L: null, s0Attrs: null, stride: 0,
      rsObj: null, rsVer: -1, tssVer: new Int32Array(8),
      vsCv: -1, psCv: -1, viewVer: -1, projVer: -1, texMatVer: new Int32Array(8),
      spSlab: null, spItems: [], spCount: 0, spVbLayers: new Map(),
      varN: 0, varStages: new Int32Array(2), varSpecKey: ['', ''], varSlab: [null, null], varProg: null,
      instN: 0, instMax: 0, instR0: 0, instK: 0, instProg: null,
      instF32, instU32: new Uint32Array(instF32.buffer),
      progDeferred: false, d0VcF32, d0VcU32: new Uint32Array(d0VcF32.buffer), d0VcLim: 0, d0VcSrc: null,
      d0PcF32, d0PcU32: new Uint32Array(d0PcF32.buffer), d0PcLim: 0, d0PcSrc: null,
      upBuf: new Uint8Array(262144), upBytes: 0, upVerts: 0, upStride: 0, upP: null, upL: null,
    };
    this.swAvgRender = 0; this.swLastBusy = 0; this.swShadowPeriod = 1;
    this.probe = opts.probe ?? null; // (GPU time and GL calls per frame: gpu-probe.js, shared by the context's devices)
    this.realGl = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
    if (this.probe) {
      this.stats.gpu = this.probe.stats.gpu; this.stats.glCalls = this.probe.stats.glCalls;
      this.stats.gpu.optFallbacks ??= 0;
      this.stats.gpu.glErrors ??= 0;
      this.stats.gpu.lastGlError ??= 0;
    }
    this.tmp = { v4: new Float32Array(4) };
    this.fvfCache = new Map();
    this.frameDraws = 0; this.sinceFlush = 0; this.fakeFlicker = 0; this.fakeN = 0;
    // (the draw probe while it records this device's draws — draw-probe.js —, and `dprobe`, the hooks every draw calls
    // when set: the draw probe, or with ORTHROS_FAKE_TF a fault wrapped around it — set at each present: drawHooks)
    this.drawProbe = null; this.dprobe = null; this.fakeHook = null;
    this.dumpShaders = !!opts.dumpShaders;
    this.noCull = !!opts.noCull;
    // (measurement / tests: the draw's sampler and raster states derived again at every draw, as before their caches, and
    // its program's uniforms all sent again; dbg:ORTHROS_GL_NOCACHE=1 switches it within a session)
    this.noStateCacheOpt = !!opts.noStateCache;
    this.noBatchOpt = !!opts.noBatch;
    this.glValidate = !!globalThis.ORTHROS_GL_VALIDATE; // (debugging: cached GL state checked against GL, see validateGlState)
    if (this.glValidate) this.log('d3d-webgl: GL state cache validation on (first 3000 draws, then every 97th)');
    this.uniformCheck = globalThis.ORTHROS_GL_UNIFORM_CHECK > 0; // (debugging: the draws' uniforms read back from GL, see checkUniforms)
    this.frameSig = 0; this.sigSeq = 0; this.sigOn = false; // (the frame's command signature, made while sigOn: sigMix)
    // (and its values record, made with it: valDraw — `valFrame` the last signed frame's, read at its present)
    this.valSig = 0; this.valN = 0; this.valTf = new Uint32Array(256); this.valPrev = new Uint32Array(256); this.valPrevN = -1; this.valFrame = null;
    // (the shader constants its draws read: each draw's hash and the frame's, the registers each shader reads — valConsts)
    this.valCsig = 0; this.valC = new Uint32Array(256); this.valPrevC = new Uint32Array(256); this.valReads = new WeakMap(); this.valCw = [null, null];
    this.captureAt = opts.captureFrame ?? 0; this.frame = 0; this.capturing = false; // one-frame draw dump (like a mini PIX)
    this.dump = opts.dump ?? null; this.captureDraws = !!opts.captureDraws; this.dumpedTex = new Set(); // capture images: bound textures, target after each draw
    // adaptive internal render resolution (render-scale.js): the scale of the back buffers and of the render targets of
    // their size (1: off); its controller measures the frames when the GPU is a software rasterizer (or a scale is forced)
    this.tmpRect = [0, 0, 0, 0];
    const gpuKind = opts.software === true ? 'software' : opts.software === false ? 'discrete' : gpuClass(gpuInfo(gl).renderer);
    this.rsc = new RenderScale({ gpuKind, busy: () => opts.busySource?.busyMs ?? this.ownBusyMs() });
    this.rscale = this.autoScaleFloor(dev) ? 1 : this.rsc.initial();
    this.stats.rscale = this.rsc.stats; this.rsc.stats.s = this.rscale; this.rsc.stats.min = this.rscale; if (this.stats.gpu) { this.stats.gpu.scale = this.rscale; this.stats.gpu.scaleChanges = 0; }
    if (this.rsc.mode.mode !== 'off') this.log(`d3d-webgl: render scale ${this.rsc.mode.mode} ${this.rscale} (gpu ${gpuKind})`);
    gl.bindVertexArray(this.vao);
    this.reset(dev);
  }
  /** small back buffers (<= 400x300, e.g. legacy 2D / conformance tests) stay at native scale in auto mode */
  autoScaleFloor(dev = this.dev) {
    const pp = dev?.pp;
    return this.rsc.currentMode().mode === 'auto' && pp && pp.width * pp.height <= 400 * 300;
  }
  reset(dev) {
    if (this.glCtx?.batchDev) this.glCtx.batchDev.flushBatch();
    const gl = this.gl;
    this.dev = dev;
    const c = gl.canvas;
    if (c.width !== dev.pp.width || c.height !== dev.pp.height) { c.width = dev.pp.width; c.height = dev.pp.height; }
    if (this.rsc.currentMode().mode === 'auto') {
      const target = this.autoScaleFloor(dev) ? 1 : this.rsc.initial();
      if (target !== this.rscale) { this.rscale = target; this.rsc.stats.s = target; if (this.stats.gpu) this.stats.gpu.scale = target; }
    }
    this.dropTargets();
    this.invalidateGlState();
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.disable(gl.SCISSOR_TEST);
    gl.viewport(0, 0, dev.pp.width, dev.pp.height);
    gl.colorMask(true, true, true, true); gl.depthMask(true); gl.stencilMask(0xff);
    gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
  }
  /**
   * Floating-point formats (Direct3D 9's R16F ... A32B32G32R32F: FLOAT_FORMATS) are stored with their own channels:
   * R16F / RG16F / RGBA16F, R32F / RG32F / RGBA32F (`n`, the channels stored, = `ch`). A channel the format lacks reads
   * 1 in Direct3D (an R32F texel is (r, 1, 1, 1)): the programs that sample such a texture supply it (texelOf, the
   * channel count in their key: texKindOf), a blit from one sets it in the destination (onesAfterBlit). An R32F shadow
   * map (the SAGE games' at High: 1024x1024) thus weighs 4 MB, not 16, and every write and tap of it moves a quarter of
   * the bytes — 128-bit texels are also fetched at a fraction of the 32-bit rate on GPUs (docs/render-worker.md
   * section 12). ORTHROS_FLOAT_RGBA=1 (measurement, switchable within a session: switchFloatStorage): stored
   * as RGBA16F / RGBA32F as before, the missing channels set to 1 when the storage is made (floatOnes) and written by
   * neither draws nor clears nor StretchRect (the target's write mask `cm`). Rendering into them needs
   * EXT_color_buffer_float (without it such a target is stored as RGBA8, 8 bits per channel); linear filtering of the
   * 32-bit ones OES_texture_float_linear (without it they are point-sampled), blending into them EXT_float_blend (without
   * it a draw into one does not blend — WebGL would refuse the draw — and CheckDeviceFormat never offers it: d3d9.js
   * floatQueryOk).
   */
  floatExts() { const gl = this.gl; this.cbf = gl.getExtension('EXT_color_buffer_float'); this.f32lin = gl.getExtension('OES_texture_float_linear'); this.f32blend = gl.getExtension('EXT_float_blend'); this.floatStores = new Map(); this.onesFbo = null; this.floatRgba = !!globalThis.ORTHROS_FLOAT_RGBA; }
  /** the GL storage of a float format ({ internal, format, type, tag, half, ch, n }); null for the other formats (RGBA8) and for a render target GL cannot draw into */
  floatStore(fmt, rt) {
    const fs = FLOAT_FORMATS.get(fmt); if (!fs || (rt && !this.cbf)) return null;
    let st = this.floatStores.get(fmt);
    // (texels sent as 32-bit floats whatever the storage: the 16-bit ones take them too, converted by GL)
    if (!st) {
      const gl = this.gl, half = fs.bits === 16, n = this.floatRgba ? 4 : fs.ch;
      const internal = n === 1 ? (half ? gl.R16F : gl.R32F) : n === 2 ? (half ? gl.RG16F : gl.RG32F) : half ? gl.RGBA16F : gl.RGBA32F;
      st = { internal, format: n === 1 ? gl.RED : n === 2 ? gl.RG : gl.RGBA, type: gl.FLOAT, tag: `${['r', 'rg', '', 'rgba'][n - 1]}${half ? 16 : 32}f`, half, ch: fs.ch, n };
      this.floatStores.set(fmt, st);
    }
    return st;
  }
  /**
   * ORTHROS_FLOAT_RGBA changed (at a present): the float formats' GL textures and targets are dropped, made again in the
   * other storage at their next use (levels with contents in guest memory uploaded again; what was drawn into a target
   * is lost, as at a lost device: games redraw their shadow maps every frame).
   */
  switchFloatStorage(rgba) {
    const gl = this.gl;
    this.floatRgba = rgba; this.floatStores.clear();
    let n = 0;
    for (const [id, g] of this.textures) if (g.res && FLOAT_FORMATS.has(g.res.fmt)) { gl.deleteTexture(g.tex); this.textures.delete(id); g.res.glOwner = null; g.res.levelsClean = false; n++; }
    for (const [id, f] of this.fbos) if (f.fl) { this.deleteTarget(f); this.fbos.delete(id); }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); this.invalidateGlState(); this.smpCache = null;
    this.log(`d3d-webgl: float formats stored ${rgba ? 'as RGBA (ORTHROS_FLOAT_RGBA)' : 'with their own channels'} from frame ${this.frame} (${n} textures made again)`);
  }
  /**
   * After a blit from a float target of `n` < 3 channels (stored with just those): GL gave the destination's green
   * (n = 1) and blue 0 there, Direct3D reads them as 1 — set to 1 in the destination rectangle (GL window
   * coordinates, the destination framebuffer bound), whatever its format (a fixed-point one takes 1 as 255).
   */
  onesAfterBlit(n, x0, y0, x1, y1) {
    const gl = this.gl, gs = this.gs;
    gl.enable(gl.SCISSOR_TEST); gl.scissor(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
    gl.colorMask(false, n < 2, true, false);
    gl.clearBufferfv(gl.COLOR, 0, FLOAT_INIT);
    gl.disable(gl.SCISSOR_TEST); gs.en[gl.SCISSOR_TEST] = false; gs.scx = undefined;
    const cw = gs.cw; if (cw !== undefined) gl.colorMask((cw & 1) !== 0, (cw & 2) !== 0, (cw & 4) !== 0, (cw & 8) !== 0);
  }
  /**
   * The channels a float format lacks (`cm`: the ones it has, bits R 1, G 2, B 4, A 8) set to 1 in the float color
   * storage of the bound framebuffer: a clear of those channels alone, so the texels already there stay (uploaded before
   * a level became a render target, drawn before a blit). Storage made without contents holds zeros, which Direct3D
   * would read as (r, 0, 0, 0). Scissor and write mask set directly and put back as the cached GL state knows them.
   */
  floatOnes(cm) {
    const gl = this.gl, gs = this.gs, sc = gs.en[gl.SCISSOR_TEST], cw = gs.cw;
    if (sc !== false) gl.disable(gl.SCISSOR_TEST);
    gl.colorMask(!(cm & 1), !(cm & 2), !(cm & 4), !(cm & 8));
    gl.clearBufferfv(gl.COLOR, 0, FLOAT_INIT);
    if (sc === true) gl.enable(gl.SCISSOR_TEST); else gs.en[gl.SCISSOR_TEST] = false;
    if (cw !== undefined) gl.colorMask((cw & 1) !== 0, (cw & 2) !== 0, (cw & 4) !== 0, (cw & 8) !== 0);
  }
  /**
   * floatOnes on a texture level just specified without contents (`target`: its 2D or cube face target): through a
   * framebuffer of its own when GL can render into the format, else by uploading (0, 1, 1, 1) texels. The bound
   * framebuffer is the cached one again afterwards.
   */
  floatLevelOnes(target, tex, level, w, h, st) {
    const gl = this.gl;
    if (st.n === st.ch) return; // (stored with its own channels: none missing)
    if (!this.cbf) { const px = new Float32Array(w * h * 4); for (let i = 1; i < px.length; i += 4) { px[i] = 1; px[i + 1] = 1; px[i + 2] = 1; } gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.texSubImage2D(target, level, 0, 0, w, h, gl.RGBA, gl.FLOAT, px); return; }
    const fb = this.onesFbo ??= gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, target, tex, level);
    this.floatOnes((1 << st.ch) - 1);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, target, null, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.gs.fbo ?? null); this.gs.fbo ??= null;
  }
  /**
   * The WebGL context was lost and restored: every GL object is gone. The records are dropped so that programs,
   * textures, buffers, VAOs and targets are recreated on use and resources re-uploaded from guest memory (render
   * target contents are lost, as with a lost Direct3D device: the game redraws them).
   */
  /** Flat shading takes the first vertex's colors in Direct3D, the last one's in GL unless WEBGL_provoking_vertex says otherwise. */
  firstVertexConvention() {
    const ext = this.gl.getExtension('WEBGL_provoking_vertex');
    if (ext) ext.provokingVertexWEBGL(ext.FIRST_VERTEX_CONVENTION_WEBGL);
  }
  contextRestored() {
    if (this.batch) { this.batch.kind = 0; this.batch.n = 0; this.batch.spCount = 0; this.batch.spVbLayers?.clear(); this.batch.varN = 0; this.batch.instN = 0; this.batch.upBytes = 0; this.batch.upVerts = 0; }
    if (this.glCtx.batchDev === this) this.glCtx.batchDev = null;
    const gl = this.gl;
    this.s3tc = gl.getExtension('WEBGL_compressed_texture_s3tc'); this.aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    this.multiDraw = gl.getExtension('WEBGL_multi_draw');
    this.floatExts();
    this.firstVertexConvention();
    this.programs.clear(); this.programsBySrc.clear(); this.progBySig?.clear(); this.lastProgram = null; if (this.pc) { this.pc.ready.clear(); this.pc.pending = 0; }
    this.textures.clear(); this.dxtStaging.clear(); this.dxtStagingBytes = 0; this.dxtPooledBytes = 0; this.texGen = (this.texGen ?? 0) + 1; this.buffers.clear(); this.fbos.clear(); this.depths.clear(); this.depthTmp = null; this.depthFbos = null; this.samplerPool.clear(); this.smpCache = null; this.fullTmp = null; this.nullTex = null; this.rsc.reset();
    this.staticPool?.reset(null); this.texArrPool?.reset(null);
    this.vaos?.clear(); this.vaosByBuf?.clear(); this.vaoGen = (this.vaoGen ?? 0) + 1; this.curVao = null; this.gamma = null;
    this.glCtx.uboPool = null; this.glCtx.uboGlobal = null; this.glCtx.uboFF = null; this.glCtx.uboInst = null; this.glCtx.uboVC = null; this.glCtx.uboPC = null;
    this.glCtx.varProgs?.clear();
    this.upVbo = gl.createBuffer(); this.upIbo = gl.createBuffer(); this.vao = gl.createVertexArray();
    this.invalidateGlState(); gl.bindVertexArray(this.vao);
    this.reset(this.dev);
    this.log('d3d-webgl: context restored, resources recreated on use');
  }
  /** Iterate any compiled batching variant programs attached to base program record `p`. */
  forEachVariant(p, fn) {
    if (p.taProgs) for (const v of p.taProgs.values()) if (v) fn(v);
    if (p.instProgs) for (const v of p.instProgs.values()) if (v) fn(v);
    if (p.instFfProg) fn(p.instFfProg);
  }
  /** Release batching variants attached to base program `p`, deleting GL programs and varProgs cache entries once unreferenced. */
  releaseProgramVariants(p) {
    this.forEachVariant(p, (v) => {
      this.staticPool?.dropProgramVaos(this, v);
      v.refs = (v.refs ?? 1) - 1;
      if (v.refs <= 0) {
        if (v.varSrcKey && this.glCtx.varProgs?.get(v.varSrcKey)?.rec === v) this.glCtx.varProgs.delete(v.varSrcKey);
        if (this.gs.prog === v.prog) this.gs.prog = null;
        this.gl.deleteProgram(v.prog);
      }
    });
    p.taProgs?.clear(); p.instProgs?.clear(); p.instFfProg = undefined;
  }
  destroy() {
    if (this.glCtx?.batchDev) this.glCtx.batchDev.flushBatch();
    this.pc?.devices?.delete(this);
    const gl = this.gl;
    this.staticPool?.reset(gl); this.texArrPool?.reset(gl);
    for (const t of this.textures.values()) gl.deleteTexture(t.tex);
    this.dxtStaging.clear(); this.dxtStagingBytes = 0; this.dxtPooledBytes = 0;
    for (const n of this.nullTex ?? []) if (n) gl.deleteTexture(n.tex);
    if (this.onesFbo) gl.deleteFramebuffer(this.onesFbo);
    for (const fb of this.depthFbos ?? []) gl.deleteFramebuffer(fb);
    for (const b of this.buffers.values()) { gl.deleteBuffer(b.buf); if (b.sliceBuf) gl.deleteBuffer(b.sliceBuf); }
    this.dropTargets();
    for (const p of this.programsBySrc.values()) {
      this.releaseProgramVariants(p);
      if (this.gs.prog === p.prog) this.gs.prog = null;
      gl.deleteProgram(p.prog);
    }
  }

  // ---------------------------------------------------------------- resources
  createTexture() {} createBuffer() {} createSurface() {}
  /** True when the currently open draw batch reads buffer `b` (or pools it in StaticGeoPool). */
  batchUsesBuf(b) {
    const B = this.batch;
    if (!B || !B.kind || B.kind === 2) return false;
    if (B.kind === 3) {
      if (this.staticPool?.byBufId.has(b.id) || this.staticPool?.byIbId.has(b.id)) return true;
      for (let i = 0; i < B.spCount; i++) if (B.spItems[i].ib === b || B.spItems[i].vbId === b.id) return true;
      return false;
    }
    return B.ib === b || B.vb0 === b;
  }
  /** Flush any pending batch that reads buffer `b` before the guest writes it (in-thread Lock or mirror BUF_DATA/BUF_DIRTY). */
  lockBuffer(b, flags) { if (!(flags & 0x10) && b && this.glCtx?.batchDev === this && this.batchUsesBuf(b)) this.flushBatch(); }
  /** Pending batches never read guest surface memory (GPU textures / render-side copies are already populated). */
  beforeWrite() {}
  surfaceUpdated(s) {
    const o = s?.owner;
    if (o && this.texArrPool?.byTexId.has(o.id)) {
      if (this.glCtx?.batchDev === this && this.batch.kind === 3 && this.batch.varN > 0) this.flushBatch();
      this.texArrPool.markDirty(o);
    }
  }
  surfaceDirty(s) { this.surfaceUpdated(s); }
  volumeUpdated() {}
  /** A locked range was written: remember the union of dirty bytes so the upload can be partial. */
  bufferUpdated(b, start = 0, size = b.length) {
    const inPool = !!(this.staticPool?.byBufId.has(b.id) || this.staticPool?.byIbId.has(b.id));
    if (this.glCtx?.batchDev && (inPool || (this.glCtx.batchDev === this && this.batchUsesBuf(b)))) this.glCtx.batchDev.flushBatch();
    this.staticPool?.invalidateBuf(this.gl, b.id, true, b, this);
    const g = this.buffers.get(b.id);
    if (g) { g.sliceValid = false; if (this.staticPool?.noPool.has(b)) g.ibCopy = null; }
    const end = Math.min(b.length, start + size);
    if (!b.dirtyRange) { b.dirtyLo = start; b.dirtyHi = end; b.dirtyRange = true; } else { if (start < b.dirtyLo) b.dirtyLo = start; if (end > b.dirtyHi) b.dirtyHi = end; }
    b.dirty = true;
  }
  destroyResource(r) {
    const levels = r.levels ?? (r.faces ? r.faces.flat() : r.type === 1 ? [r] : []);
    let hasFbo = false, hasDepth = false;
    for (const l of levels) if (this.fbos.has(l.id)) { hasFbo = true; break; }
    if (this.depths.size && levels.length) {
      for (const d of this.depths.values()) {
        for (let i = 0; i < levels.length; i++) if (d.id === levels[i].id) { hasDepth = true; break; }
        if (hasDepth) break;
      }
    }
    if (!this.textures.has(r.id) && !this.buffers.has(r.id) && !hasFbo && !hasDepth
      && !this.texArrPool?.byTexId.has(r.id) && !this.staticPool?.byBufId.has(r.id) && !this.staticPool?.byIbId.has(r.id)) {
      if (r.glOwner === this) r.glOwner = null;
      return;
    }
    if (this.glCtx?.batchDev) this.glCtx.batchDev.flushBatch();
    const gl = this.gl;
    const gs = this.gs;
    this.texArrPool?.invalidateTex(gl, gs, r.id, r);
    this.staticPool?.invalidateBuf(gl, r.id, false, r, this);
    // (GL unbinds a deleted texture from every unit and a deleted framebuffer from its binding: the GL state cache too —
    // a clear no longer drops the whole cache, so such entries would otherwise stay until the next drop)
    const t = this.textures.get(r.id);
    if (t) {
      this.freeDxtCopy(t);
      gl.deleteTexture(t.tex); this.textures.delete(r.id);
      for (let i = 0; i < gs.tex.length; i++) if (gs.tex[i] === t.tex) gs.tex[i] = null;
    }
    if (r.glOwner === this) r.glOwner = null; // (glTexture's record on the resource)
    const b = this.buffers.get(r.id); if (b) { this.dropVaos(r.id); gl.deleteBuffer(b.buf); if (b.sliceBuf) { this.dropVaos(b.sliceId); gl.deleteBuffer(b.sliceBuf); } this.buffers.delete(r.id); }
    for (const l of levels) { const f = this.fbos.get(l.id); if (f) { this.deleteTarget(f); this.fbos.delete(l.id); if (gs.fbo === f.fbo) gs.fbo = null; } }
    if (hasDepth) this.dropDepths(levels.map((l) => l.id)); // (a depth surface's storages)
  }
  /** Release a texture's render-side DXT copy and return its bytes to staging or pooled budget. */
  freeDxtCopy(g) {
    if (!g) return;
    if (g.dxtCopyBytes) {
      if (g.dxtPooled) this.dxtPooledBytes = Math.max(0, this.dxtPooledBytes - g.dxtCopyBytes);
      else this.dxtStagingBytes = Math.max(0, this.dxtStagingBytes - g.dxtCopyBytes);
    }
    this.dxtStaging.delete(g);
    g.dxtCopy = null; g.dxtCopyBytes = 0; g.dxtPooled = false;
  }
  /** Keep a render-side DXT level copy: unpooled textures share an 8 MiB FIFO staging cache; pooled textures get a dedicated 24 MiB budget. */
  storeDxtLevel(g, level, data) {
    const DXT_STAGING_MAX = 8 << 20, DXT_POOLED_MAX = 24 << 20;
    const isPooled = g.dxtPooled || !!(g.res && this.texArrPool?.byTex.get(g.res));
    const prevLen = g.dxtCopy?.[level]?.length ?? 0;
    const delta = data.length - prevLen;
    if (isPooled) {
      if (!g.dxtPooled && g.dxtCopyBytes) {
        this.dxtStaging.delete(g);
        this.dxtStagingBytes = Math.max(0, this.dxtStagingBytes - g.dxtCopyBytes);
        this.dxtPooledBytes += g.dxtCopyBytes;
        g.dxtPooled = true;
      } else if (!g.dxtPooled) {
        g.dxtPooled = true;
      }
      if (this.dxtPooledBytes + delta > DXT_POOLED_MAX) return;
      g.dxtCopy ??= [];
      g.dxtCopy[level] = data.slice();
      g.dxtCopyBytes = (g.dxtCopyBytes ?? 0) + delta;
      this.dxtPooledBytes = Math.max(0, this.dxtPooledBytes + delta);
      return;
    }
    if (data.length > DXT_STAGING_MAX) return;
    while (this.dxtStagingBytes + delta > DXT_STAGING_MAX && this.dxtStaging.size > 0) {
      let victim = null;
      for (const cand of this.dxtStaging) { if (cand !== g) { victim = cand; break; } }
      if (!victim) break;
      this.freeDxtCopy(victim);
    }
    if (this.dxtStagingBytes + delta > DXT_STAGING_MAX) return;
    g.dxtCopy ??= [];
    g.dxtCopy[level] = data.slice();
    g.dxtCopyBytes = (g.dxtCopyBytes ?? 0) + delta;
    this.dxtStagingBytes = Math.max(0, this.dxtStagingBytes + delta);
    this.dxtStaging.delete(g);
    this.dxtStaging.add(g);
  }
  /** Move a DXT texture's copy from staging to the pooled budget once pooled, or drop it if its slab can no longer grow. */
  promoteDxtCopy(g, keepForGrow) {
    if (!g?.dxtCopy) return;
    if (!keepForGrow) { this.freeDxtCopy(g); return; }
    if (g.dxtPooled) return;
    const bytes = g.dxtCopyBytes ?? 0;
    this.dxtStaging.delete(g);
    this.dxtStagingBytes = Math.max(0, this.dxtStagingBytes - bytes);
    if (this.dxtPooledBytes + bytes <= (24 << 20)) {
      g.dxtPooled = true;
      this.dxtPooledBytes += bytes;
    } else {
      g.dxtCopy = null; g.dxtCopyBytes = 0; g.dxtPooled = false;
    }
  }
  /** GL texture for a texture resource, uploading dirty levels. */
  glTexture(t) {
    if (t.texJob) t.settleJobs(); // (D3DX texture jobs on its levels, d3dx9-tex-jobs.js: done before a draw reads them)
    // (a texture whose levels are all uploaded and clean, bound before by this backend: its record kept on the resource —
    // no lookup by id at each bind. glOwner / glGen: this backend, and no context loss or restore since)
    if (t.levelsClean === true && t.glOwner === this && t.glGen === this.texGen && !this.noStateCache) { if (apiOpt.glCheck) this.checkTexClean(t, t.glRec); return t.glRec; }
    const gl = this.gl;
    const cube = !!t.faces, volume = !!t.depth;
    const target = cube ? gl.TEXTURE_CUBE_MAP : volume ? gl.TEXTURE_3D : gl.TEXTURE_2D;
    let g = this.textures.get(t.id), fresh = false;
    // (res, scale: the resource, and the scale its levels are stored at — render-scale.js; set again by rescaleTexture)
    if (!g) { fresh = true; g = { tex: gl.createTexture(), target, res: t, scale: cube || volume ? 1 : this.texScale(t) }; this.textures.set(t.id, g); this.bindForUpload(target, g.tex); gl.texParameteri(target, gl.TEXTURE_MAX_LEVEL, (cube ? t.faces[0].length : t.levels?.length ?? 1) - 1); }
    if (volume) {
      for (let i = 0; i < t.levels.length; i++) { const l = t.levels[i]; if (l.uploaded && !l.dirty && !fresh) continue; this.bindForUpload(target, g.tex); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); const data = l.mem ? this.volumeToRgba(t.fmt, l) : null; gl.texImage3D(target, i, gl.RGBA8, l.width, l.height, l.depth, 0, gl.RGBA, gl.UNSIGNED_BYTE, data); l.uploaded = true; l.dirty = false; this.stats.uploads++; }
      return g;
    }
    // (every level uploaded at an earlier bind and none dirty since — Surface.dirty / markLocked clear levelsClean)
    if (!fresh && t.levelsClean === true && !this.noStateCache) { if (apiOpt.glCheck) this.checkTexClean(t, g); return g; }
    const faces = cube ? t.faces : [t.levels ?? []];
    let bound = false, owned = true;
    for (let f = 0; f < faces.length; f++) {
      const lv = faces[f];
      for (let i = 0; i < lv.length; i++) {
        const s = lv[i];
        if (s.owner !== t) owned = false; // (levelsClean is kept by the levels' owner: only such textures are skipped)
        if (!s.dirty && s.uploaded && !fresh) continue; // (a new GL texture — first use, or after a context loss — takes every level)
        if (!bound) { this.bindForUpload(target, g.tex); bound = true; }
        const ap = acct.enter(ACCT.tex), t0 = acct.stamp();
        if (s.uploaded) this.stats.reuploads = (this.stats.reuploads ?? 0) + 1; // (report: levels updated after their first upload)
        try { this.uploadLevel(cube ? gl.TEXTURE_CUBE_MAP_POSITIVE_X + f : gl.TEXTURE_2D, i, s, g, f * 32 + i); } finally { acct.leave(ap); }
        this.stats.texMs = (this.stats.texMs ?? 0) + acct.stamp() - t0; // (report: texture conversion + upload time)
        s.dirty = false; s.uploaded = true;
      }
    }
    if (owned) { t.levelsClean = true; t.glOwner = this; t.glRec = g; t.glGen = this.texGen; }
    return g;
  }
  /**
   * Bind a texture to upload into it, on a unit no stage samples (the last one): uploads happen while a draw binds
   * its stages (a stage's texture made current, then a later stage's dirty texture uploaded), and an upload through
   * the active unit replaced the binding of the stage bound just before (the cache followed, so the draw sampled the
   * uploaded texture on both units).
   */
  bindForUpload(target, tex) {
    const gl = this.gl, gs = this.gs, u = this.uploadUnit;
    if (gs.active !== u) { gl.activeTexture(gl.TEXTURE0 + u); gs.active = u; }
    gl.bindTexture(target, tex);
    gs.tex[u] = tex;
  }
  volumeToRgba(fmt, l) { const out = new Uint8Array(l.width * l.height * l.depth * 4); for (let z = 0; z < l.depth; z++) out.set(surfaceToRgba(this.mem, fmt, l.mem + z * l.slice, l.width, l.height, l.pitch), z * l.width * l.height * 4); return out; }
  /**
   * Upload a surface into `level` of the bound texture; `g.alloc[slot]` records the levels already specified (GL texture
   * record). A level already specified in the same format whose change is known to be confined to a rectangle
   * (`s.dirtyRect`: the union of the rectangles locked since the last upload) gets only that rectangle, converted and
   * sent alone (DXT: widened to whole 4x4 blocks).
   */
  uploadLevel(target, level, s, g, slot) {
    const gl = this.gl;
    const alloc = g.alloc ?? (g.alloc = []);
    const dxt = isDxt(s.fmt) && this.s3tc;
    const ext = this.s3tc;
    const glf = !dxt ? 'rgba8' : s.fmt === FMT.DXT1 ? ext.COMPRESSED_RGBA_S3TC_DXT1_EXT : s.fmt === FMT.DXT2 || s.fmt === FMT.DXT3 ? ext.COMPRESSED_RGBA_S3TC_DXT3_EXT : ext.COMPRESSED_RGBA_S3TC_DXT5_EXT;
    let x0 = 0, y0 = 0, x1 = s.width, y1 = s.height;
    // (DXT decoded on the CPU, without the s3tc extension: always the whole level — the rectangle offsets below are texels)
    const d = s.mem && alloc[slot] === glf && (dxt || !isDxt(s.fmt)) ? s.dirtyRect : null;
    if (d) {
      if (dxt) { x0 = d[0] & ~3; y0 = d[1] & ~3; x1 = Math.min(s.width, (d[2] + 3) & ~3); y1 = Math.min(s.height, (d[3] + 3) & ~3); }
      else { x0 = d[0]; y0 = d[1]; x1 = d[2]; y1 = d[3]; }
    }
    const w = x1 - x0, h = y1 - y0, whole = w === s.width && h === s.height;
    this.stats.uploads++; this.stats.texLevels = (this.stats.texLevels ?? 0) + 1;
    if (!whole) this.stats.texPartial = (this.stats.texPartial ?? 0) + 1;
    this.stats.uploadBytes = (this.stats.uploadBytes ?? 0) + w * h * 4;
    { const k = `${s.fmt}:${s.width}x${s.height}`, m = this.stats.uploadsBy ?? (this.stats.uploadsBy = new Map()); m.set(k, (m.get(k) ?? 0) + 1); } // (report)
    const fst = this.floatStore(s.fmt, ((s.owner ?? s).usage & 1) !== 0);
    if (fst) { this.uploadFloatLevel(target, level, s, g, slot, fst); return; }
    if (g.scale && g.scale !== 1 && target === gl.TEXTURE_2D) { // a scaled render-target texture (render-scale.js): its level stored smaller, whole
      const [gw, gh] = this.levelDims(g, s, level);
      const px = s.mem ? resampleRgba(surfaceToRgba(this.mem, s.fmt, s.mem, s.width, s.height, s.pitch), s.width, s.height, gw, gh) : null;
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      if (px && alloc[slot] === 'rgba8') gl.texSubImage2D(target, level, 0, 0, gw, gh, gl.RGBA, gl.UNSIGNED_BYTE, px);
      else gl.texImage2D(target, level, gl.RGBA8, gw, gh, 0, gl.RGBA, gl.UNSIGNED_BYTE, px);
      alloc[slot] = 'rgba8';
      return;
    }
    if (!s.mem) { gl.texImage2D(target, level, gl.RGBA8, s.width, s.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null); alloc[slot] = 'rgba8'; return; }
    // a level already specified in the same format is updated in place (no reallocation of GPU storage)
    if (dxt) {
      const bs = s.fmt === FMT.DXT1 ? 8 : 16;
      const keepDxt = target === gl.TEXTURE_2D && g.res && !g.res.faces && !g.res.depth && !(g.res.usage & 3)
        && g.res.width >= 4 && g.res.height >= 4 && g.res.width <= MAX_TEX_ARR_DIM && g.res.height <= MAX_TEX_ARR_DIM && !this.texArrPool?.s3tcArrayBroken;
      if (whole) {
        const data = this.mem.bytes(s.mem, surfaceBytes(s.fmt, s.width, s.height));
        this.uploadCompressedTex(alloc[slot] === glf, target, level, 0, 0, s.width, s.height, glf, data);
        alloc[slot] = glf;
        if (keepDxt) this.storeDxtLevel(g, level, data);
        return;
      }
      // rows of blocks of the rectangle: one view when they span whole block rows, else packed
      const rows = (h + 3) >> 2, rowBytes = ((w + 3) >> 2) * bs, src = s.mem + (y0 >> 2) * s.pitch + (x0 >> 2) * bs;
      let data;
      if (rowBytes === s.pitch) data = this.mem.bytes(src, rows * rowBytes);
      else { data = new Uint8Array(rows * rowBytes); const u8 = this.mem.u8; for (let y = 0; y < rows; y++) data.set(u8.subarray(src + y * s.pitch, src + y * s.pitch + rowBytes), y * rowBytes); }
      this.uploadCompressedTex(true, target, level, x0, y0, w, h, glf, data);
      if (g.dxtCopy?.[level]) {
        const dst = g.dxtCopy[level], fullRow = ((s.width + 3) >> 2) * bs, dstBase = (y0 >> 2) * fullRow + (x0 >> 2) * bs;
        for (let y = 0; y < rows; y++) dst.set(data.subarray(y * rowBytes, (y + 1) * rowBytes), dstBase + y * fullRow);
      }
      return;
    }
    const tc = performance.now();
    // (converted into a buffer kept for the uploads: texImage2D / texSubImage2D copy the pixels before returning)
    const n = w * h * 4;
    if (n <= (1 << 22) && !(this.rgbaScratch?.length >= n)) this.rgbaScratch = new Uint8Array(Math.min(1 << 22, Math.max(n, 2 * (this.rgbaScratch?.length ?? 0))));
    const rgba = surfaceToRgba(this.mem, s.fmt, s.mem + y0 * s.pitch + x0 * (whole ? 0 : surfacePitch(s.fmt, 1)), w, h, s.pitch, n <= (1 << 22) ? this.rgbaScratch : null);
    this.stats.texConvMs = (this.stats.texConvMs ?? 0) + performance.now() - tc; // (report: CPU format conversion)
    // (diagnostic on the pixels just converted — first upload of small textures; DXT levels uploaded compressed are
    // not decoded for it)
    if (level === 0 && !alloc[slot] && s.width * s.height <= 65536 && (this.placeholderLogs ?? 0) < 8) this.checkPlaceholder(s, rgba);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    if (alloc[slot] === 'rgba8') gl.texSubImage2D(target, level, x0, y0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    else gl.texImage2D(target, level, gl.RGBA8, s.width, s.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    alloc[slot] = 'rgba8';
  }
  /**
   * A stage the program samples has no texture (SetTexture(n, NULL), or a texture a game could not create): Direct3D 9
   * samples (0, 0, 0, 1) there. GL would sample whatever texture an earlier draw left on that unit — another object's,
   * changing with what was drawn before: shading that flickers as the camera moves — so the unit gets a 1x1 black
   * texture of the sampler's kind (`k`: 0 2D, 1 cube, 2 volume).
   */
  bindNullTexture(i, k) {
    const gl = this.gl, gs = this.gs, nt = this.nullTex ??= [null, null, null];
    if (!nt[k]) {
      const target = [gl.TEXTURE_2D, gl.TEXTURE_CUBE_MAP, gl.TEXTURE_3D][k], px = new Uint8Array([0, 0, 0, 255]), tex = gl.createTexture();
      this.bindForUpload(target, tex); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      if (k === 2) gl.texImage3D(target, 0, gl.RGBA8, 1, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, px);
      else for (let f = 0; f < (k ? 6 : 1); f++) gl.texImage2D(k ? gl.TEXTURE_CUBE_MAP_POSITIVE_X + f : target, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, px);
      gl.texParameteri(target, gl.TEXTURE_MAX_LEVEL, 0);
      nt[k] = { tex, target };
    }
    if (gs.tex[i] !== nt[k].tex) { if (gs.active !== i) { gl.activeTexture(gl.TEXTURE0 + i); gs.active = i; } gl.bindTexture(nt[k].target, nt[k].tex); gs.tex[i] = nt[k].tex; }
  }
  /**
   * uploadLevel of a floating-point format (floatStore `st`): the texels as RGBA floats, a missing channel 1. A level
   * without contents in guest memory is specified once (its channels the format lacks set to 1: floatLevelOnes) and then
   * left alone — what draws or blits put there stays.
   */
  uploadFloatLevel(target, level, s, g, slot, st) {
    const gl = this.gl, alloc = g.alloc;
    if (!s.mem) {
      if (alloc[slot] === st.tag) return;
      gl.texImage2D(target, level, st.internal, s.width, s.height, 0, st.format, st.type, null); alloc[slot] = st.tag;
      if (st.ch < st.n) this.floatLevelOnes(target, g.tex, level, s.width, s.height, st);
      return;
    }
    const d = alloc[slot] === st.tag ? s.dirtyRect : null; // (a level already specified in that storage: the rectangle locked since)
    const x0 = d ? d[0] : 0, y0 = d ? d[1] : 0, w = (d ? d[2] : s.width) - x0, h = (d ? d[3] : s.height) - y0;
    let px = readFloatTexels(this.mem.u8, s.mem + y0 * s.pitch + x0 * surfacePitch(s.fmt, 1), w, h, s.pitch, s.fmt);
    if (st.n < 4) { const n = st.n, q = new Float32Array(w * h * n); for (let i = 0, j = 0; j < q.length; i += 4, j += n) { q[j] = px[i]; if (n === 2) q[j + 1] = px[i + 1]; } px = q; } // (the stored channels only)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    if (d) gl.texSubImage2D(target, level, x0, y0, w, h, st.format, st.type, px);
    else gl.texImage2D(target, level, st.internal, s.width, s.height, 0, st.format, st.type, px);
    alloc[slot] = st.tag;
  }
  /** Diagnostic: flag textures that look like an engine's "missing texture" placeholder (mostly magenta). */
  checkPlaceholder(s, rgba) {
    let magenta = 0; const n = s.width * s.height;
    for (let i = 0; i < n * 4; i += 4) if (rgba[i] > 200 && rgba[i + 1] < 80 && rgba[i + 2] > 200) magenta++;
    if (magenta < n * 0.3) return;
    this.placeholderLogs = (this.placeholderLogs ?? 0) + 1;
    const t = s.owner;
    this.log(`d3d-webgl: placeholder-looking texture #${t?.id ?? s.id} ${s.width}x${s.height} fmt ${s.fmt} (${Math.round(magenta * 100 / n)}% magenta) levels ${t?.levels?.length} usage 0x${(t?.usage ?? 0).toString(16)} pool ${t?.pool} locks ${t?.lockCount ?? 0} updated ${t?.updatedFrom ? 'yes' : 'no'} created at ${t?.origin ?? '?'}${t?.apiTrail ? '\n  API calls before creation:\n  ' + t.apiTrail.join('\n  ') : ''}`);
  }
  /**
   * Non-shared scratch view holding a copy of `src[at .. at + len)` for browsers (Firefox) whose WebGL2 bindings
   * reject SharedArrayBuffer-backed or 2 GiB TypedArrays in bufferData / bufferSubData / compressedTexImage2D.
   */
  copyToScratch(src, at, len) {
    if (!this.bufScratch || this.bufScratch.length < len) this.bufScratch = new Uint8Array(Math.max(len, Math.min(4 << 20, (this.bufScratch?.length ?? 65536) * 2)));
    this.bufScratch.set(src.subarray(at, at + len), 0);
    return this.bufScratch.subarray(0, len);
  }
  /** Upload `len` bytes from `src` at `at` via gl.bufferData, falling back transparently if GL rejects SAB/2 GiB views. */
  uploadBufData(target, src, usage, at, len) {
    const gl = this.gl;
    if (len <= 0) { gl.bufferData(target, 0, usage); return; }
    const shared = typeof SharedArrayBuffer !== 'undefined' && src.buffer instanceof SharedArrayBuffer;
    const mode = shared || src.byteLength >= 0x80000000 ? (this.glCtx.bufUploadMode ?? 0) : 0;
    if (mode === 0) {
      try { gl.bufferData(target, src, usage, at, len); return; }
      catch (e) { if (!(e instanceof TypeError || e instanceof RangeError) || (!shared && src.byteLength < 0x80000000)) throw e; this.glCtx.bufUploadMode = 1; }
    }
    if ((this.glCtx.bufUploadMode ?? 0) === 1) {
      try { gl.bufferData(target, src.subarray(at, at + len), usage); return; }
      catch (e) { if (!(e instanceof TypeError || e instanceof RangeError)) throw e; this.glCtx.bufUploadMode = 2; this.log('d3d-webgl: GL rejects SharedArrayBuffer views in bufferData; copying through a staging scratch'); }
    }
    gl.bufferData(target, this.copyToScratch(src, at, len), usage);
  }
  /** Upload `len` bytes from `src` at `at` into `dstOff` via gl.bufferSubData, with the same SAB/2 GiB fallback. */
  uploadBufSubData(target, dstOff, src, at, len) {
    const gl = this.gl;
    if (len <= 0) return;
    const shared = typeof SharedArrayBuffer !== 'undefined' && src.buffer instanceof SharedArrayBuffer;
    const mode = shared || src.byteLength >= 0x80000000 ? (this.glCtx.bufUploadMode ?? 0) : 0;
    if (mode === 0) {
      try { gl.bufferSubData(target, dstOff, src, at, len); return; }
      catch (e) { if (!(e instanceof TypeError || e instanceof RangeError) || (!shared && src.byteLength < 0x80000000)) throw e; this.glCtx.bufUploadMode = 1; }
    }
    if ((this.glCtx.bufUploadMode ?? 0) === 1) {
      try { gl.bufferSubData(target, dstOff, src.subarray(at, at + len)); return; }
      catch (e) { if (!(e instanceof TypeError || e instanceof RangeError)) throw e; this.glCtx.bufUploadMode = 2; this.log('d3d-webgl: GL rejects SharedArrayBuffer views in bufferSubData; copying through a staging scratch'); }
    }
    gl.bufferSubData(target, dstOff, this.copyToScratch(src, at, len));
  }
  /** Upload compressed DXT data, copying out of SharedArrayBuffer if the browser rejects shared texture uploads. */
  uploadCompressedTex(sub, target, level, x, y, w, h, glf, data) {
    const gl = this.gl;
    const shared = typeof SharedArrayBuffer !== 'undefined' && data.buffer instanceof SharedArrayBuffer;
    const send = (d) => (sub ? gl.compressedTexSubImage2D(target, level, x, y, w, h, glf, d) : gl.compressedTexImage2D(target, level, glf, w, h, 0, d));
    if (shared && this.glCtx.texUploadCopy) { send(this.copyToScratch(data, 0, data.length)); return; }
    try { send(data); }
    catch (e) { if (!shared || !(e instanceof TypeError || e instanceof RangeError)) throw e; this.glCtx.texUploadCopy = true; send(this.copyToScratch(data, 0, data.length)); }
  }
  glBuffer(b, kind) {
    const gl = this.gl;
    let g = this.buffers.get(b.id);
    const fresh = !g;
    const target = kind === 'ib' ? gl.ELEMENT_ARRAY_BUFFER : gl.ARRAY_BUFFER;
    if (fresh) { g = { buf: gl.createBuffer(), size: 0, pendLo: 0x7fffffff, pendHi: 0, sliceBuf: null, sliceId: 0, sliceLo: 0, sliceHi: 0, sliceValid: false, ibCopy: null }; this.buffers.set(b.id, g); b.dirty = true; }
    const hasPend = g.pendHi > g.pendLo;
    if (b.dirty || hasPend) {
      // If an existing buffer is updated (or another device holds a batch), flush first; a brand-new buffer cannot be in
      // our open batch, and uploading a fresh IB switches to the scratch VAO so the open batch's VAO EBO stays intact.
      const batchOpen = this.glCtx?.batchDev === this;
      if (this.glCtx?.batchDev && (!fresh || !batchOpen)) this.glCtx.batchDev.flushBatch();
      let savedVao = null, savedIb = null;
      if (fresh && batchOpen && kind === 'ib') {
        savedVao = this.gs.vao;
        if (savedVao !== this.vao) gl.bindVertexArray(this.vao);
        else savedIb = this.curVao?.ib ?? null;
      }
      gl.bindBuffer(target, g.buf);
      if (kind === 'ib' && !savedVao && this.curVao) this.curVao.ib = g.buf; // an element array binding is state of the bound VAO
      // (uploads read the guest memory through offsets into its one view: no view object per upload; a length of 0
      // would mean "to the end of the source" to GL. A render worker's mirror buffer may hold its own copy instead.)
      const src = b.shadow ?? this.mem.u8, at = b.shadow ? 0 : b.mem >>> 0;
      const usage = b.usage & 0x200 ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW;
      const keepIbCopy = kind === 'ib' && !(b.usage & 0x200) && b.length > 0 && b.length <= MAX_POOLED_BUF && !this.staticPool?.noPool.has(b);
      if (g.size !== b.length) {
        this.uploadBufData(target, src, usage, at, b.length);
        g.size = b.length;
        g.ibCopy = keepIbCopy ? src.slice(at, at + b.length) : null;
        this.stats.bufBytes = (this.stats.bufBytes ?? 0) + b.length;
      } else {
        let s = b.dirty ? (b.dirtyRange ? b.dirtyLo : 0) : g.pendLo;
        let e = b.dirty ? (b.dirtyRange ? b.dirtyHi : b.length) : g.pendHi;
        if (b.dirty && hasPend) { if (g.pendLo < s) s = g.pendLo; if (g.pendHi > e) e = g.pendHi; }
        if (e > s) {
          // (dynamic whole-buffer rewrite: orphan the GPU store so drivers on integrated GPUs do not stall on in-flight draws)
          if ((b.usage & 0x200) && s === 0 && e === b.length && this.glCtx.orphanDynamic !== false) this.uploadBufData(target, src, usage, at, b.length);
          else this.uploadBufSubData(target, s, src, at + s, e - s);
          if (keepIbCopy && g.ibCopy && g.ibCopy.length === b.length) g.ibCopy.set(src.subarray(at + s, at + e), s);
          else if (!keepIbCopy) g.ibCopy = null;
        }
        this.stats.bufBytes = (this.stats.bufBytes ?? 0) + Math.max(0, e - s);
      }
      if (savedVao) {
        if (savedVao !== this.vao) gl.bindVertexArray(savedVao);
        else if (savedIb) gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, savedIb);
      }
      b.dirty = false; b.dirtyRange = false; g.pendLo = 0x7fffffff; g.pendHi = 0; this.stats.uploads++;
    }
    return g;
  }
  /**
   * Zero-stall orphaned-slice fast path for large DYNAMIC vertex/index ring buffers (ORTHROS_GL_DYN_SLICE):
   * avoids interleaved bufferSubData whole-buffer copies on 625-1408 KiB dynamic buffers in ANGLE Vulkan/D3D11.
   * Any deferred ranges are tracked in [g.pendLo, g.pendHi) and flushed cleanly into g.buf if a later draw reads outside the slice.
   */
  tryDynSlice(b, kind, minByte, maxByte, alignBase, alignMod) {
    if (globalThis.ORTHROS_GL_DYN_SLICE === 0 || !this.hasUbo || this.noStateCache || !(b.usage & 0x200)) return null;
    if (this.ackRes && !b.shadow) return null; // never defer ranges from uncopied guest memory under render-worker ack
    const minSize = kind === 'ib' ? 16384 : 32768;
    if (b.length < minSize || maxByte <= minByte || minByte < 0 || maxByte > b.length) return null;
    const g = this.buffers.get(b.id);
    if (!g || g.size !== b.length) return null;
    if (b.dirty) {
      if (!b.dirtyRange) return null;
      const lo = b.dirtyLo, hi = b.dirtyHi, len = hi - lo;
      if (len <= 0 || len * 4 > b.length || minByte < lo || maxByte > hi) return null;
      if (alignBase < lo || (alignMod > 1 && ((lo - alignBase) % alignMod) !== 0)) return null;
      const gl = this.gl, target = kind === 'ib' ? gl.ELEMENT_ARRAY_BUFFER : gl.ARRAY_BUFFER;
      if (!g.sliceBuf) { g.sliceBuf = gl.createBuffer(); g.sliceId = -(this.nextSliceId = (this.nextSliceId ?? 0) + 1); }
      gl.bindBuffer(target, g.sliceBuf);
      if (kind === 'ib' && this.curVao) this.curVao.ib = g.sliceBuf;
      const src = b.shadow ?? this.mem.u8, at = b.shadow ? 0 : b.mem >>> 0;
      this.uploadBufData(target, src, gl.STREAM_DRAW, at + lo, len);
      this.stats.bufBytes = (this.stats.bufBytes ?? 0) + len;
      this.stats.uploads++;
      if (lo < g.pendLo) g.pendLo = lo;
      if (hi > g.pendHi) g.pendHi = hi;
      g.sliceLo = lo; g.sliceHi = hi; g.sliceValid = true;
      b.dirty = false; b.dirtyRange = false;
      if (b.shadow) this.ackRes?.(b);
      return { buf: g.sliceBuf, id: g.sliceId, byteBias: lo };
    }
    if (g.sliceValid && minByte >= g.sliceLo && maxByte <= g.sliceHi
      && alignBase >= g.sliceLo && (alignMod <= 1 || ((g.sliceLo - alignBase) % alignMod) === 0)) {
      return { buf: g.sliceBuf, id: g.sliceId, byteBias: g.sliceLo };
    }
    return null;
  }

  // ---------------------------------------------------------------- render targets
  /**
   * Bind the current render target. Every target is a framebuffer object, including the back buffers: the
   * default framebuffer only ever receives complete frames (blitted by present), so a worker yield in the
   * middle of a frame never shows a partially drawn picture. Back buffers keep the screen orientation
   * (GL rows bottom-up); texture targets are rendered y-flipped (`flip`) so their rows match D3D order.
   */
  bindTarget() {
    const gl = this.gl, dev = this.dev;
    const rt = dev.renderTarget ?? dev.backBuffers[0];
    const back = dev.backBuffers.includes(rt);
    let f = this.fbos.get(rt.id);
    if (!f) {
      // (w, h: the GL storage's size; dw, dh: the Direct3D one — they differ on a scaled target, see render-scale.js)
      // (cm: the channels draws and clears may write — a float format's own, see floatStore —, + NO_BLEND when blending
      // into it is not available: a 32-bit float target without EXT_float_blend; fl: its float storage)
      const fl = back ? null : this.floatStore(rt.fmt, true);
      f = { fbo: gl.createFramebuffer(), w: rt.width, h: rt.height, dw: rt.width, dh: rt.height, kx: 1, ky: 1, k: 1, scaled: false, surf: rt, depth: null, dsSurf: null, dsStore: null, color: null, back, flip: !back, fl, cm: fl ? ((1 << fl.ch) - 1) | (!fl.half && !this.f32blend ? NO_BLEND : 0) : 15 };
      gl.bindFramebuffer(gl.FRAMEBUFFER, f.fbo); this.gs.fbo = f.fbo;
      if (rt.owner && (rt.owner.levels || rt.owner.faces)) {
        const g = this.glTexture(rt.owner);
        const [w, h] = this.levelDims(g, rt, rt.level); this.sizeTarget(f, w, h); f.k = g.scale ?? 1;
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, rt.owner.faces ? gl.TEXTURE_CUBE_MAP_POSITIVE_X + rt.face : gl.TEXTURE_2D, g.tex, rt.level);
      } else {
        f.k = this.targetScale(rt); this.sizeTarget(f, scaledSize(rt.width, f.k), scaledSize(rt.height, f.k));
        f.color = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, f.color); gl.renderbufferStorage(gl.RENDERBUFFER, fl ? fl.internal : gl.RGBA8, f.w, f.h);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, f.color);
      }
      // (the depth-stencil: attached by syncDepth, before the draws and clears that use it)
      // (checkFramebufferStatus is a round trip to the GPU process that waits for every command queued before it —
      // up to seconds behind a GPU backlog, for a status only logged: --gl-validate or ?dbg=ORTHROS_FBO_CHECK=1)
      if (this.glValidate || globalThis.ORTHROS_FBO_CHECK) { const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER); if (status !== gl.FRAMEBUFFER_COMPLETE) this.log(`d3d-webgl: render target FBO incomplete (${status})`); }
      if (this.fbos.size < 4 || (fl && !this.floatTargetLogged)) { this.log(`d3d-webgl: render target ${rt.width}x${rt.height}${f.scaled ? ` (stored ${f.w}x${f.h})` : ''} fmt ${rt.fmt}${fl ? ` (${fl.tag})` : ''} ${back ? 'back buffer' : rt.owner ? 'texture level ' + rt.level : 'surface'}`); if (fl) this.floatTargetLogged = true; }
      this.fbos.set(rt.id, f);
      if (f.color && fl && fl.ch < fl.n) this.floatOnes(f.cm & 15); // (stored as RGBA: ORTHROS_FLOAT_RGBA. A texture level's were set when it was specified: uploadFloatLevel)
    } else if (this.gs.fbo !== f.fbo) { gl.bindFramebuffer(gl.FRAMEBUFFER, f.fbo); this.gs.fbo = f.fbo; } // cached: every draw asks for its target
    return f; // (w, h, flip: read by every draw — the record itself, no object per call)
  }
  setRenderTarget() {}
  // ---------------------------------------------------------------- render scale (render-scale.js)
  /** a target record's GL size (w, h) set, with its scale factors from the Direct3D size */
  sizeTarget(f, w, h) { f.w = w; f.h = h; f.kx = w / f.dw; f.ky = h / f.dh; f.scaled = w !== f.dw || h !== f.dh; }
  /** the scale a color surface (not a texture level) is stored at: back buffers, screen-sized targets, and large secondary targets on light/software GPUs */
  targetScale(rt) {
    const s = this.rscale, dev = this.dev;
    if (s === 1) return 1;
    if (dev.backBuffers.includes(rt)) return s;
    const bb = dev.backBuffers[0];
    if (!(rt.usage & 1) || (rt.usage & 2) || isDxt(rt.fmt)) return 1;
    if (bb && rt.width === bb.width && rt.height === bb.height && !FLOAT_FORMATS.has(rt.fmt)) return s;
    // Secondary large render targets (shadow maps, reflection / terrain caches >= 256 px): full native size by default;
    // opt-in downscaling via ORTHROS_SCALE_RT=1 when render scaling is enabled on software/integrated GPUs.
    if ((this.rsc.software || this.rsc.integrated) && globalThis.ORTHROS_SCALE_RT === 1 && rt.width >= 256 && rt.height >= 256) {
      if (this.rsc.software && FLOAT_FORMATS.has(rt.fmt)) return Math.max(0.25, Math.round(s * 65) / 100);
      return Math.max(0.4, s);
    }
    return 1;
  }
  /** the scale a texture is stored at: render-target 2D textures (screen-sized, plus large secondary/shadow targets >= 256 px on light/software GPUs) */
  texScale(t) {
    const s = this.rscale;
    if (s === 1 || !(t.usage & 1) || (t.usage & 2) || t.faces || t.depth || !t.levels?.length || isDxt(t.fmt)) return 1;
    const l = t.levels[0], bb = this.dev.backBuffers[0];
    if (bb && l.width === bb.width && l.height === bb.height && !FLOAT_FORMATS.has(t.fmt)) return s;
    if ((this.rsc.software || this.rsc.integrated) && globalThis.ORTHROS_SCALE_RT === 1 && l.width >= 256 && l.height >= 256) {
      if (this.rsc.software && FLOAT_FORMATS.has(t.fmt)) return Math.max(0.25, Math.round(s * 65) / 100);
      return Math.max(0.4, s);
    }
    return 1;
  }
  /** GL size of a texture level (`g`: the texture's GL record) */
  levelDims(g, s, level) {
    if (!g.scale || g.scale === 1) return [s.width, s.height];
    const l0 = g.res.levels[0];
    return scaledLevel(l0.width, l0.height, g.scale, level);
  }
  /**
   * The pixels of a target at its Direct3D size (RGBA8, GL rows): a scaled target is first blitted to a full-size
   * framebuffer (nearest: the game reads its own colors back, not blends of them).
   */
  readTargetPixels(f) {
    if (this.glCtx?.batchDev) this.glCtx.batchDev.flushBatch();
    const gl = this.gl, w = f.dw, h = f.dh;
    if (f.fl) {
      const px = new Float32Array(w * h * 4);
      if (f.scaled) {
        const tmpFbo = gl.createFramebuffer(), tmpRb = gl.createRenderbuffer();
        gl.bindRenderbuffer(gl.RENDERBUFFER, tmpRb); gl.renderbufferStorage(gl.RENDERBUFFER, f.fl.internal, w, h);
        gl.bindFramebuffer(gl.FRAMEBUFFER, tmpFbo); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, tmpRb);
        this.blit(f.fbo, tmpFbo, 0, 0, f.w, f.h, 0, 0, w, h, gl.NEAREST);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, px);
        gl.bindFramebuffer(gl.FRAMEBUFFER, f.fbo); this.gs.fbo = f.fbo;
        gl.deleteFramebuffer(tmpFbo); gl.deleteRenderbuffer(tmpRb);
        return px;
      }
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, px);
      return px;
    }
    const rgba = new Uint8Array(w * h * 4);
    if (f.scaled) {
      let T = this.fullTmp;
      if (!T || T.w !== w || T.h !== h) {
        if (T) { gl.deleteFramebuffer(T.fbo); gl.deleteRenderbuffer(T.rb); }
        T = this.fullTmp = { fbo: gl.createFramebuffer(), rb: gl.createRenderbuffer(), w, h };
        gl.bindRenderbuffer(gl.RENDERBUFFER, T.rb); gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, w, h);
        gl.bindFramebuffer(gl.FRAMEBUFFER, T.fbo); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, T.rb);
      }
      this.blit(f.fbo, T.fbo, 0, 0, f.w, f.h, 0, 0, w, h, gl.NEAREST);
      this.rsc.stats.readbacks = (this.rsc.stats.readbacks ?? 0) + 1;
    }
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    return rgba;
  }
  /** a color blit between two framebuffers outside the scissor test; `dst` left bound (and cached) */
  blit(src, dst, sx0, sy0, sx1, sy1, dx0, dy0, dx1, dy1, filter) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, src); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, dst);
    const scissor = this.gs.en[gl.SCISSOR_TEST]; if (scissor) gl.disable(gl.SCISSOR_TEST);
    gl.blitFramebuffer(sx0, sy0, sx1, sy1, dx0, dy0, dx1, dy1, gl.COLOR_BUFFER_BIT, filter);
    if (scissor) gl.enable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst); this.gs.fbo = dst;
  }
  /**
   * The scale changes (at a present, after the frame's flush): every target whose storage scale changes gets new GL
   * storage of its new size, its color contents copied over (filtered) and its depth / stencil cleared (games clear them
   * at the start of a frame); scaled texture levels uploaded from guest memory are uploaded again.
   */
  applyRenderScale(s) {
    if (this.glCtx?.batchDev) this.glCtx.batchDev.flushBatch();
    const gl = this.gl, from = this.rscale;
    if (s === from) return;
    this.rscale = s;
    gl.disable(gl.SCISSOR_TEST); this.gs.en[gl.SCISSOR_TEST] = false;
    let n = 0;
    for (const g of this.textures.values()) if (g.res && g.target === gl.TEXTURE_2D && (g.scale ?? 1) !== this.texScale(g.res)) { this.rescaleTexture(g); n++; }
    for (const f of new Set(this.fbos.values())) if (f.color && f.k !== this.targetScale(f.surf)) { this.rescaleTarget(f); n++; }
    if (n) { const live = new Set([...this.fbos.values()].map((f) => `${f.w}x${f.h}`)); this.dropDepths(null, (d) => live.has(`${d.w}x${d.h}`)); } // (the storages of the sizes no target has now)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.invalidateGlState();
    const st = this.rsc.stats; st.s = s; st.changes++; if (s < st.min) st.min = s;
    if (this.stats.gpu) { this.stats.gpu.scale = s; this.stats.gpu.scaleChanges = st.changes; }
    this.log(`d3d-webgl: render scale ${from} -> ${s} at frame ${this.frame} (${n} targets resized${st.frames ? `; render ${(st.renderMs / st.frames).toFixed(1)} ms per frame so far` : ''})`);
  }
  /** The target's framebuffer made again at another size (render scale): its depth-stencil is attached by the next syncDepth. */
  newDepth(f) { f.depth = null; f.dsSurf = null; f.dsStore = null; }
  /**
   * The depth-stencil the game selected (Direct3D 9 SetDepthStencilSurface, Direct3D 8 SetRenderTarget's second surface;
   * the automatic one after CreateDevice and Reset) attached to the bound target's framebuffer `f` before a draw or a
   * clear — none when it selected none: depth and stencil tests then pass and write nothing, as a Direct3D draw without
   * a depth buffer. A depth surface's storage (`depths`) is shared by every target of its GL size drawn with it: what a
   * scene drawn into a texture left in the back buffer's depth is what the back buffer's next draws test against; a
   * flipping chain's back buffers share the depth-stencil of the frame before (it is not part of the chain:
   * D3DPRESENTFLAG_DISCARD_DEPTHSTENCIL aside, Direct3D 9 keeps it across presents).
   * Size: Direct3D draws a target smaller than its depth surface with the surface's top-left part (the SAGE games: a
   * 256x256 texture with the 1024x768 automatic depth in their menus); WebGL 2 refuses a framebuffer whose attachments
   * differ in size (FRAMEBUFFER_INCOMPLETE_DIMENSIONS: nothing drawn). So a depth surface has one storage per GL size
   * of the targets drawn with it, keyed `<surface id>:<w>x<h>` — the targets of one size share theirs, two sizes do
   * not share contents (Direct3D's top-left part: not copied between them). Render scale (render-scale.js) likewise:
   * a target stored scaled gets the storage of its stored size.
   * Orientation: back buffers are stored with GL rows going up, every other target top row first (bindTarget). A storage's
   * contents follow the target last drawn with it (`o`: 0 top row first, 1 rows going up, -1 not drawn yet); attached
   * to a target of the other orientation they are mirrored once (orientDepth) — or only relabelled when the clear about
   * to run replaces them all (`discard`); not at all for a draw that neither tests depth nor stencil (`uses` false: a
   * post-process quad drawn into the back buffer with Z off after a scene drawn into a texture would otherwise pay two
   * full-screen blits a frame) — they are mirrored at the first draw or clear of that orientation that uses them.
   */
  syncDepth(f, discard, uses = true) {
    const ds = this.dev.depthTarget ?? null;
    let rb = null;
    if (ds !== null) {
      let d = f.dsSurf === ds ? f.dsStore : null;
      if (d === null || d.dead) { d = this.depthStore(ds, f.w, f.h); f.dsSurf = ds; f.dsStore = d; }
      const o = f.flip ? 0 : 1;
      if (d.o !== o && uses) { if (d.o < 0 || discard) d.o = o; else this.orientDepth(d, o); }
      rb = d.rb;
    }
    if (f.depth !== rb) {
      const gl = this.gl; gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, rb); f.depth = rb;
      if (this.glValidate || globalThis.ORTHROS_FBO_CHECK) { const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER); if (status !== gl.FRAMEBUFFER_COMPLETE) this.log(`d3d-webgl: render target ${f.dw}x${f.dh} with depth surface ${ds ? `#${ds.id} ${ds.width}x${ds.height}` : 'none'}: FBO incomplete (${status})`); }
    }
  }
  /** a DEPTH24_STENCIL8 renderbuffer of w x h (every depth format: 24 bits of depth, 8 of stencil) */
  depthStorage(w, h) { const gl = this.gl, rb = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, rb); gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH24_STENCIL8, w, h); return rb; }
  /** the storage of depth surface `ds` for targets of GL size w x h (made: its contents no orientation yet) */
  depthStore(ds, w, h) {
    const key = `${ds.id}:${w}x${h}`;
    let d = this.depths.get(key);
    if (d === undefined) {
      d = { rb: this.depthStorage(w, h), w, h, o: -1, id: ds.id, dead: false };
      this.depths.set(key, d);
      const n = this.stats.depthStores = (this.stats.depthStores ?? 0) + 1;
      if (n <= 8) this.log(`d3d-webgl: depth-stencil surface #${ds.id} ${ds.width}x${ds.height} fmt ${ds.fmt}: storage ${w}x${h}${w !== ds.width || h !== ds.height ? ' (a target of another size: its own contents)' : ''}`);
    }
    return d;
  }
  /**
   * A depth storage's contents mirrored into orientation `o` (syncDepth): copied into a scratch renderbuffer of its size
   * with the rows reversed, then back (two depth-stencil blits: the framebuffers holding it keep it attached). The caller's
   * framebuffer is bound again.
   */
  orientDepth(d, o) {
    const gl = this.gl, gs = this.gs, w = d.w, h = d.h;
    let T = this.depthTmp;
    if (!T || T.w !== w || T.h !== h) { if (T) gl.deleteRenderbuffer(T.rb); T = this.depthTmp = { rb: this.depthStorage(w, h), w, h }; }
    const [fa, fb] = this.depthFbos ??= [gl.createFramebuffer(), gl.createFramebuffer()];
    const scissor = gs.en[gl.SCISSOR_TEST]; if (scissor !== false) gl.disable(gl.SCISSOR_TEST);
    const copy = (src, dst, flip) => {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fa); gl.framebufferRenderbuffer(gl.READ_FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, src);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, fb); gl.framebufferRenderbuffer(gl.DRAW_FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, dst);
      gl.blitFramebuffer(0, 0, w, h, 0, flip ? h : 0, w, flip ? 0 : h, gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT, gl.NEAREST);
    };
    copy(d.rb, T.rb, true); copy(T.rb, d.rb, false);
    gl.framebufferRenderbuffer(gl.READ_FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, null); gl.framebufferRenderbuffer(gl.DRAW_FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, null);
    if (scissor === true) gl.enable(gl.SCISSOR_TEST); else gs.en[gl.SCISSOR_TEST] = false;
    gl.bindFramebuffer(gl.FRAMEBUFFER, gs.fbo ?? null);
    d.o = o;
    const n = this.stats.depthFlips = (this.stats.depthFlips ?? 0) + 1;
    if ((n & (n - 1)) === 0) this.log(`d3d-webgl: depth-stencil #${d.id} (${w}x${h}) mirrored for a target of the other orientation (${n} so far, frame ${this.frame})`);
  }
  /**
   * Depth storages forgotten — those of the surfaces `ids`, or those `keep` refuses, else all —: detached from the
   * framebuffers holding them, deleted.
   */
  dropDepths(ids = null, keep = null) {
    const gl = this.gl, gone = new Set();
    for (const [key, d] of this.depths) if (ids ? ids.includes(d.id) : !keep || !keep(d)) { gone.add(d.rb); d.dead = true; this.depths.delete(key); }
    if (!gone.size) return;
    for (const f of new Set(this.fbos.values())) if (gone.has(f.depth)) { gl.bindFramebuffer(gl.FRAMEBUFFER, f.fbo); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, null); f.depth = null; }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.gs.fbo ?? null);
    for (const rb of gone) gl.deleteRenderbuffer(rb);
  }
  /** a target record's GL objects deleted (the depth storage it used kept: dropDepths deletes those) */
  deleteTarget(f) { const gl = this.gl; gl.deleteFramebuffer(f.fbo); if (f.color) gl.deleteRenderbuffer(f.color); }
  /** every target record's GL objects deleted, the depth storages with them; the records forgotten */
  dropTargets() {
    if (this.glCtx?.batchDev) this.glCtx.batchDev.flushBatch();
    for (const f of this.fbos.values()) this.deleteTarget(f);
    this.fbos.clear();
    const gl = this.gl;
    for (const d of this.depths.values()) { d.dead = true; gl.deleteRenderbuffer(d.rb); }
    this.depths.clear();
    if (this.depthTmp) { gl.deleteRenderbuffer(this.depthTmp.rb); this.depthTmp = null; }
  }
  /** a renderbuffer target (back buffer, render-target surface) at its new scale */
  rescaleTarget(f) {
    const gl = this.gl, k = this.targetScale(f.surf), w = scaledSize(f.dw, k), h = scaledSize(f.dh, k);
    const fbo = gl.createFramebuffer(), color = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, color); gl.renderbufferStorage(gl.RENDERBUFFER, f.fl ? f.fl.internal : gl.RGBA8, w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, color);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, f.fbo);
    gl.blitFramebuffer(0, 0, f.w, f.h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, f.fl ? gl.NEAREST : gl.LINEAR);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.deleteFramebuffer(f.fbo); gl.deleteRenderbuffer(f.color);
    f.fbo = fbo; f.color = color; f.k = k; f.shadowRendered = 0; this.sizeTarget(f, w, h);
    this.newDepth(f);
  }
  /** a render-target texture at its new scale: a new GL texture, the levels drawn to copied, the others uploaded again */
  rescaleTexture(g) {
    const gl = this.gl, t = g.res, old = g.tex, k = this.texScale(t);
    g.tex = gl.createTexture(); g.scale = k; g.alloc = [];
    this.bindForUpload(gl.TEXTURE_2D, g.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, t.levels.length - 1);
    for (let i = 0; i < t.levels.length; i++) {
      const s = t.levels[i], f = this.fbos.get(s.id), [w, h] = this.levelDims(g, s, i);
      this.bindForUpload(gl.TEXTURE_2D, g.tex);
      if (f) {
        const fl = f.fl;
        if (fl) { gl.texImage2D(gl.TEXTURE_2D, i, fl.internal, w, h, 0, fl.format, fl.type, null); g.alloc[i] = fl.tag; }
        else { gl.texImage2D(gl.TEXTURE_2D, i, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null); g.alloc[i] = 'rgba8'; }
        const fbo = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, g.tex, i);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, f.fbo);
        gl.blitFramebuffer(0, 0, f.w, f.h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, fl ? gl.NEAREST : gl.LINEAR);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.deleteFramebuffer(f.fbo); f.fbo = fbo; f.k = k; f.shadowRendered = 0; this.sizeTarget(f, w, h);
        this.newDepth(f);
      } else if (s.uploaded) this.uploadLevel(gl.TEXTURE_2D, i, s, g, i);
    }
    gl.deleteTexture(old);
  }
  /**
   * The backend's busy time (ms, cumulative) where no render worker loop measures it (the in-thread backend): the time
   * inside its entry points, timed from the first call (made by the scale controller in auto mode only).
   */
  ownBusyMs() {
    this.ownBusy ??= { ms: 0, depth: 0 };
    if (!this.glTime && !Object.prototype.hasOwnProperty.call(this, 'drawPrimitive')) { // (again after the GL timing probe's own wrappers are gone)
      const B = this.ownBusy, self = this;
      for (const k of ['drawPrimitive', 'drawIndexedPrimitive', 'drawPrimitiveUP', 'drawIndexedPrimitiveUP', 'clear', 'present', 'readbackSurface', 'stretchRect']) {
        const fn = Object.getPrototypeOf(this)[k];
        this[k] = function () { if (B.depth++) { try { return fn.apply(self, arguments); } finally { B.depth--; } } const t0 = performance.now(); try { return fn.apply(self, arguments); } finally { B.depth--; B.ms += performance.now() - t0; } };
      }
    }
    return this.ownBusy.ms;
  }
  readbackSurface(s) {
    if (this.glCtx?.batchDev) this.glCtx.batchDev.flushBatch();
    const dev = this.dev;
    const prev = dev.renderTarget; dev.renderTarget = s;
    const f = this.bindTarget(), w = f.dw, h = f.dh, flip = f.flip;
    let rgba;
    const ap = acct.enter(ACCT.readback), t0 = acct.stamp();
    try { rgba = this.readTargetPixels(f); } finally { acct.leave(ap); }
    // (report: synchronous readbacks — a round trip to the GPU process that waits for every command queued before it;
    // logged at powers of two so a session's count and rhythm show in the log)
    const n = this.stats.readbacks = (this.stats.readbacks ?? 0) + 1, ms = performance.now() - t0; this.stats.readbackMs = (this.stats.readbackMs ?? 0) + ms;
    if ((n & (n - 1)) === 0) this.log(`d3d-webgl: readback #${n} at frame ${this.frame}: ${w}x${h} ${dev.backBuffers.includes(s) ? 'back buffer' : s.owner ? 'texture level' : 'surface'} usage 0x${(s.usage ?? 0).toString(16)}, ${ms.toFixed(1)} ms (total ${this.stats.readbackMs.toFixed(0)} ms)`);
    dev.renderTarget = prev;
    const base = s.ensureMem(dev.proc);
    packReadback(this.mem.u8, base, s, rgba, w, h, flip);
  }
  /** The pixels of back buffer 0 (RGBA8, GL rows) — the render worker's frame comparison (?glworker=compare). */
  readBackBuffer() {
    const dev = this.dev, prev = dev.renderTarget;
    dev.renderTarget = dev.backBuffers[0];
    const f = this.bindTarget(), w = f.dw, h = f.dh;
    const px = this.readTargetPixels(f);
    dev.renderTarget = prev; this.bindTarget();
    return { w, h, px };
  }
  /**
   * StretchRect between surfaces the GPU holds (render targets, back buffers, texture levels drawn to): a framebuffer
   * blit, filtered when asked (D3DTEXF_LINEAR; point-sampled from a 32-bit float source GL cannot filter). Between a
   * float and a fixed-point surface too, either way (GL ES 3.0 blits forbid only integer / non-integer mixes): converted
   * as Direct3D converts, clamped into a fixed-point destination; a float destination keeps its missing channels at 1
   * (the blit writes all four: set again after it). Surfaces never rendered to (their contents in guest memory) return
   * null: the device copies them on the CPU. The render worker's recorder takes the same decision (d3d-recorder.js).
   */
  stretchRect(src, sr, dst, dr, filter) {
    if (this.glCtx?.batchDev) this.glCtx.batchDev.flushBatch();
    const gl = this.gl, dev = this.dev, mem = this.mem;
    if (this.sigOn) this.sigMix(src.id, dst.id, filter, -1);
    if (this.capturing) this.log(`d3d-webgl: [cap] stretchRect ${src.owner ? `tex#${src.owner.id}.${src.level ?? 0}` : `surf#${src.id}`}:${src.width}x${src.height} -> ${dst.owner ? `tex#${dst.owner.id}.${dst.level ?? 0}` : `surf#${dst.id}`}:${dst.width}x${dst.height} filter ${filter}${this.fbos.has(src.id) ? '' : ' (source never drawn to: CPU copy)'}`);
    if (!this.fbos.has(src.id) || (dst.usage & 2)) return null; // (a depth-stencil destination: not a color blit)
    const prev = dev.renderTarget;
    dev.renderTarget = src; const fs = this.bindTarget();
    dev.renderTarget = dst; const fd = this.bindTarget();
    dev.renderTarget = prev;
    // (a rectangle in guest memory, or its four values copied by a render worker's recorder)
    const rect = (p, w, h) => (!p ? [0, 0, w, h] : typeof p === 'number' ? [mem.readS32(p), mem.readS32(p + 4), mem.readS32(p + 8), mem.readS32(p + 12)] : p);
    const [sl, st, srr, sb] = rect(sr, src.width, src.height), [dl, dt, drr, db] = rect(dr, dst.width, dst.height);
    // D3D rows go down; a back buffer's GL rows go up (flip false), a texture target's match D3D (flip true); each
    // rectangle in its surface's GL storage (scaled targets: render-scale.js), filtered when the two scales differ
    const filt = (filter === 2 || fs.kx !== fd.kx || fs.ky !== fd.ky) && (!fs.fl || fs.fl.half || this.f32lin) ? gl.LINEAR : gl.NEAREST;
    this.blit(fs.fbo, fd.fbo, glEdgeX(fs, sl), glEdgeY(fs, st), glEdgeX(fs, srr), glEdgeY(fs, sb), glEdgeX(fd, dl), glEdgeY(fd, dt), glEdgeX(fd, drr), glEdgeY(fd, db), filt);
    if (fs.fl && fs.fl.n < 3) this.onesAfterBlit(fs.fl.n, glEdgeX(fd, dl), glEdgeY(fd, dt), glEdgeX(fd, drr), glEdgeY(fd, db)); // (dst bound by blit)
    if (fd.fl && fd.fl.ch < fd.fl.n) this.floatOnes(fd.cm & 15);
    this.stats.blits = (this.stats.blits ?? 0) + 1;
    return 0;
  }
  readbackFrontBuffer(s) { const b = this.dev.backBuffers[0]; this.readbackSurface(b); if (b.mem && b.fmt === s.fmt) this.mem.copy(s.ensureMem(this.dev.proc), b.mem, Math.min(b.bytes, s.bytes)); }
  copyRects(src, dst, rects, n, points) { return copyRectsCpu(this.mem, this.dev.proc, src, dst, rects, n, points, (s) => this.readbackSurface(s)); }

  // ---------------------------------------------------------------- frame
  /**
   * ORTHROS_GL_FLUSH=<draws> (debug global, 0/unset: off): a gl.flush() every that many draws, so the GL process (SwiftShader
   * on a machine without GPU: other cores) starts rasterizing while the game still builds the rest of the frame, instead of
   * receiving the whole frame's commands at present.
   */
  flushEarly() {
    if (++this.sinceFlush >= globalThis.ORTHROS_GL_FLUSH) { this.sinceFlush = 0; this.gl.flush(); this.stats.earlyFlushes = (this.stats.earlyFlushes ?? 0) + 1; }
  }
  beginScene() { this.frameDraws = 0; }
  /**
   * The frame's command signature (32 bits, reset at each present), made while `sigOn` — the flicker probe turns it on
   * for the frames it samples (flicker-probe.js), nothing is computed otherwise: every draw (sigDraw: program, the render
   * target and depth surface the game set, primitive type and count, the textures bound to the stages the program
   * samples, the vertex streams' and index buffer's resources, a hash of the raster states, viewport and scissor), clear
   * (flags, color, depth, stencil, target, viewport, rectangle count) and blit (source, destination, filter) mixed in
   * order. Left out, as they move from frame to frame by themselves: a draw's start, base vertex and vertex range (a
   * dynamic vertex ring — SAGE's — advances every frame), what is uploaded and its size, uniform and shader-constant
   * values (a camera's matrices). Two identical frames give the same signature. The probe compares it over its three
   * frames: 'same' means the same commands as far as the signature sees — a picture that alternates then comes from
   * what it leaves out (buffer or texture contents, constants) or from the GPU (undefined or implementation-dependent
   * results), not proof of either —; 'aba', commands that alternate with the picture (the game's frames, or Orthros'
   * translation of them). docs/aotr-play.md "Other GL implementations"; the flicker capture (flicker-capture.js) sees the rest.
   */
  sigMix(a, b, c, d) {
    let h = Math.imul(this.frameSig ^ a, 0x9e3779b1); h = Math.imul((h ^ (h >>> 15)) ^ b, 0x85ebca6b);
    h = Math.imul((h ^ (h >>> 13)) ^ c, 0xc2b2ae35); this.frameSig = Math.imul((h ^ (h >>> 16)) ^ d, 0x27d4eb2f);
  }
  /** a draw in the frame's signature (sigMix); `ib`: its index buffer's resource id, -1 none, -2 the UP draws' data (no stream) */
  sigDraw(P, info, type, count, ib) {
    const dev = this.dev, rt = dev.renderTarget ?? dev.backBuffers[0], v = dev.viewport;
    this.valDraw(dev);
    this.sigMix(P.sid ??= ++this.sigSeq, rt.id, dev.depthTarget?.id ?? -1, (type << 24) ^ count);
    this.sigMix(this.sigState(dev), ib, (v.x & 0xffff) | (v.y << 16), (v.w & 0xffff) | (v.h << 16));
    this.sigMix((v.minZ * 65536) | 0, (v.maxZ * 65536) | 0, -5, 0);
    if (dev.api9 && this.rs(RS9.SCISSORTESTENABLE, 0) && dev.scissor) { const s = dev.scissor; this.sigMix(s.l, s.t, s.r, s.b); }
    const st = info.stages;
    for (let i = 0; i < st.length; i++) if (st[i].bound) this.sigMix(i, this.comImpl(dev.textures[i])?.id ?? -1, -3, 0);
    if (ib === -2) return;
    const ls = info.L.layout.streams, s0 = ls ? null : dev.streams[0];
    if (s0) this.sigMix(0, s0.vb ? this.comImpl(s0.vb)?.id ?? -1 : -1, s0.stride ?? 0, -4);
    else if (ls) for (const k of ls.keys()) { const s = dev.streams[k]; this.sigMix(k, s?.vb ? this.comImpl(s.vb)?.id ?? -1 : -1, s?.stride ?? 0, -4); }
  }
  /**
   * The values a signed frame's draws read beside its commands (made with sigDraw, while `sigOn`): the color terms the
   * game sets per draw — TEXTUREFACTOR, the material, the ambient color, the alpha reference, the fog color and range —
   * mixed into `valSig`, and each draw's TEXTUREFACTOR kept (`valTf`, by draw index). At the present (valPresent) the
   * frame's record: that hash and the draws whose TEXTUREFACTOR differs from the previous signed frame's draw of the same
   * index. Matrices are left out (they move by themselves: a camera, a scrolling texture). A picture that changes
   * under one command signature then says whether the game's own values changed with it — the owner's RotWK pause
   * menu, whose darkening layer (TEXTUREFACTOR x vertex alpha) faded for one frame every third one (docs/aotr-play.md
   * "The pause menu's veil") — or not (the same commands and values: what GL makes of them).
   * The float constants a draw's shaders read (constReads9) are a record of their own — a D3DX effect's values, an
   * opacity or a color, reach the shaders there and not in TEXTUREFACTOR, but so do a camera's matrices and a clock,
   * which move in any moving picture: `valC`, each draw's hash of them, and `valCsig`, the frame's; at the present,
   * how many draws read other constants than the previous signed frame's draw of the same index, and the first of
   * them. On a still screen (a pause, a menu) a few animated draws at most differ; when most do, the materials are
   * taking turns (Age of the Ring's flicker while a building is under construction: D3DX parameter blocks applied
   * for one another, docs/aotr-play.md "Parameter blocks").
   */
  valDraw(dev) {
    const k = this.valN++;
    if (k >= this.valTf.length) { const n = new Uint32Array(this.valTf.length * 2); n.set(this.valTf); this.valTf = n; }
    if (k >= this.valC.length) { const n = new Uint32Array(this.valC.length * 2); n.set(this.valC); this.valC = n; }
    let ch = 0;
    if (dev.api9) { if (dev.vsObj) ch = this.valConsts(0x3c6ef372, 0, dev.vsObj, dev.vsConst); if (dev.psObj) ch = this.valConsts(ch ^ 0x5bd1e995, 1, dev.psObj, dev.psConst); }
    this.valC[k] = ch; this.valCsig = Math.imul((this.valCsig ^ (this.valCsig >>> 15)) ^ ch, 0x2c1b3c6d);
    const tf = this.rs(RS.TEXTUREFACTOR, 0xffffffff) >>> 0;
    this.valTf[k] = tf;
    const m = dev.material, mw = m ? (this.valMatW?.buffer === m.buffer && this.valMatW.byteOffset === m.byteOffset ? this.valMatW : (this.valMatW = new Int32Array(m.buffer, m.byteOffset, m.length))) : null;
    let h = Math.imul(this.valSig ^ tf, 0x9e3779b1);
    if (mw) for (let i = 0; i < mw.length; i++) h = Math.imul((h ^ (h >>> 15)) ^ mw[i], 0x85ebca6b);
    for (const s of VAL_RS) h = Math.imul((h ^ (h >>> 13)) ^ (this.rs(s, 0) | 0), 0xc2b2ae35);
    this.valSig = h;
  }
  /** `h` mixed with the float constants shader `sh` reads (constReads9, kept per shader) in `src`, the device's registers of `slot` (0 vertex, 1 pixel) */
  valConsts(h, slot, sh, src) {
    let reads = this.valReads.get(sh);
    if (reads === undefined) this.valReads.set(sh, reads = constReads9(sh.code, src.length >> 2));
    let w = this.valCw[slot];
    if (w === null || w.buffer !== src.buffer || w.byteOffset !== src.byteOffset || w.length !== src.length) w = this.valCw[slot] = new Int32Array(src.buffer, src.byteOffset, src.length);
    for (let i = 0; i < reads.length; i++) { const o = reads[i] << 2; h = Math.imul((h ^ (h >>> 15)) ^ w[o], 0x9e3779b1); h = Math.imul(h ^ w[o + 1], 0x85ebca6b); h = Math.imul(h ^ w[o + 2], 0xc2b2ae35); h = Math.imul(h ^ w[o + 3], 0x27d4eb2f); }
    return h;
  }
  /**
   * a signed frame's values record (valDraw), at its present: { vsig, draws, tf: [[draw, previous, now], ...] (8 at
   * most), csig, cn (draws reading other shader constants than the previous signed frame's), cd (the first 8 of them) }
   */
  valPresent() {
    const n = this.valN, prev = this.valPrev, pn = this.valPrevN, tf = [], pc = this.valPrevC, cd = [];
    let cn = 0;
    if (pn >= 0) for (let i = 0, e = Math.min(n, pn); i < e && tf.length < 8; i++) if (prev[i] !== this.valTf[i]) tf.push([i, prev[i], this.valTf[i]]);
    if (pn >= 0) for (let i = 0, e = Math.min(n, pn); i < e; i++) if (pc[i] !== this.valC[i]) { if (cn++ < 8) cd.push(i); }
    const rec = { vsig: this.valSig >>> 0, draws: n, tf, csig: this.valCsig >>> 0, cn, cd };
    this.valPrev = this.valTf; this.valTf = prev; this.valPrevN = n; // (valDraw grows it as needed)
    this.valPrevC = this.valC; this.valC = pc;
    this.valSig = 0; this.valN = 0; this.valCsig = 0;
    return rec;
  }
  /** the signature's hash of the raster states (RASTER_KEYS, what applyRaster reads), made again only after one of them was set */
  sigState(dev) {
    const t = dev.rs;
    if (this.sigRs !== t) { t.watchKeys(WATCH_RASTER, RASTER_KEYS); this.sigRs = t; this.sigRsV = -1; }
    const ver = t.wv[WATCH_RASTER];
    if (ver !== this.sigRsV) { this.sigRsV = ver; let h = 0x2545f491; for (const k of RASTER_KEYS) h = Math.imul(h ^ ((t.get(k) ?? -1) | 0), 0x01000193); this.sigRsH = h; }
    return this.sigRsH;
  }
  endScene() {}
  present() {
    if (this.glCtx.batchDev) this.glCtx.batchDev.flushBatch();
    const gl = this.gl, dev = this.dev;
    this.probe?.endRun();
    const prev = dev.renderTarget; dev.renderTarget = dev.backBuffers[0];
    const bf = this.bindTarget(), { w, h } = bf;
    dev.renderTarget = prev;
    this.glEnable(gl.SCISSOR_TEST, false);
    if (globalThis.ORTHROS_FRAME_GRAB > 0 && this.dump) this.grabFrame(bf);
    const sig = this.sigOn ? this.frameSig >>> 0 : undefined; this.frameSig = 0; // (the frame's command signature, when the probe asked for it: sigMix)
    if (this.sigOn) this.valFrame = this.valPresent(); else if (this.valPrevN >= 0 || this.valFrame) { this.valFrame = null; this.valPrevN = -1; this.valN = 0; this.valSig = 0; this.valCsig = 0; } // (its values: valDraw)
    if (this.probe?.flicker && !this.glNull && this.probe.flicker.present(bf.fbo, bf.w, bf.h, this, sig)) this.invalidateGlState(); // (telemetry: flicker-probe.js — its sample's draw set GL state directly)
    if (this.gammaLut) this.presentGamma(w, h);
    else {
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
      gl.blitFramebuffer(0, 0, w, h, 0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.COLOR_BUFFER_BIT, w === gl.drawingBufferWidth && h === gl.drawingBufferHeight ? gl.NEAREST : gl.LINEAR);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); this.gs.fbo = null;
    // (debugging, the owner's pause flicker: dbg ORTHROS_FLIP_ROTATE=0 keeps one framebuffer for back buffer 0 — every
    // frame drawn into the same GL objects; an alternation between the two framebuffers of a FLIP x2 chain then stops,
    // one that comes from the game's own commands goes on)
    if (dev.backBuffers.length > 1 && dev.pp.swap !== 3 && globalThis.ORTHROS_FLIP_ROTATE !== 0) { // flipping chain: rotate the contents, not the surfaces
      const ids = dev.backBuffers.map((b) => b.id), first = this.fbos.get(ids[0]);
      for (let i = 0; i < ids.length - 1; i++) { const f = this.fbos.get(ids[i + 1]); if (f) this.fbos.set(ids[i], f); else this.fbos.delete(ids[i]); }
      if (first) this.fbos.set(ids[ids.length - 1], first); else this.fbos.delete(ids[ids.length - 1]);
    }
    gl.flush(); this.sinceFlush = 0; this.frame++;
    // (getError waits for the GPU process to run everything queued: 10-20 ms behind an integrated GPU — the first frames, then
    // about once a minute)
    if (this.realGl && (this.frame <= 3 || this.frame === 60 || this.frame === 300 || this.frame % 1800 === 0)) {
      const e = gl.getError();
      if (e) { this.noteGlError(e); if ((this.glErrLogs = (this.glErrLogs ?? 0) + 1) <= 16) this.log(`d3d-webgl: GL error 0x${e.toString(16)} at frame ${this.frame}`); }
    }
    if (!!globalThis.ORTHROS_FLOAT_RGBA !== this.floatRgba) this.switchFloatStorage(!!globalThis.ORTHROS_FLOAT_RGBA); // (measurement: floatStore)
    // (the GL call counter keeps away from the probes that wrap or replace GL methods themselves)
    if (this.probe) this.probe.busy = !!(globalThis.ORTHROS_GL_TIME || this.glTime || this.glNull || globalThis.ORTHROS_GL_NULL || this.capturing || this.countLeft || this.captureAt > this.frame || this.glCallCounts || this.probe.flicker?.recording);
    this.fakeFlicker = globalThis.ORTHROS_FAKE_FLICKER > 0 ? globalThis.ORTHROS_FAKE_FLICKER | 0 : 0; this.fakeN = 0;
    this.uniformCheck = globalThis.ORTHROS_GL_UNIFORM_CHECK > 0;
    if (this.uniformCheck && this.frame % 150 === 0) this.log(`d3d-webgl: uniform check: ${this.stats.uniformChecks ?? 0} draws checked, ${this.stats.uniformStale ?? 0} stale (frame ${this.frame})`);
    this.dprobe = this.drawHooks(); // (the next frame's draw hooks: draw probe, fakeTfDraw)
    if (globalThis.ORTHROS_GL_TIME || this.glTime || !!globalThis.ORTHROS_GL_NULL !== !!this.glNull) this.glProbeStep();
    if (this.pc?.queue.length) this.prewarmStep();
    if (this.pc?.fx) this.predictStep(); // (predicted programs: a few started per present, beside the learned ones)
    // (ORTHROS_CAPTURE_FRAMES=<n>: that many consecutive frames captured — a frame's work compared with the next one's)
    if (this.capturing) { this.capturing = false; this.log(`d3d-webgl: capture end (${this.frameDraws} draws)${this.glCallCounts ? '; GL calls: ' + this.stopGlCount() : ''}`); if (--this.captureLeft > 0) this.captureAt = this.frame; }
    if (this.countLeft && --this.countLeft === 0) this.log(`d3d-webgl: GL calls per frame over ${this.countFrames} frames: ${this.stopGlCount(this.countFrames)}`);
    if (this.captureAt && this.frame === this.captureAt) {
      if (this.countFrames) { this.countLeft = this.countFrames; this.startGlCount(); } // (count only: no dump, no per-draw log)
      else { if (!(this.captureLeft > 0)) this.captureLeft = Number(globalThis.ORTHROS_CAPTURE_FRAMES) || 1; this.capturing = true; this.startGlCount(); this.log(`d3d-webgl: capture frame ${this.frame}`); }
    }
    this.probe?.frame();
    // (adaptive render resolution: the frame measured, the scale of the next ones — render-scale.js)
    const s = this.autoScaleFloor() ? 1 : this.rsc.present(this.rscale);
    if (s !== this.rscale) this.applyRenderScale(s);
    if (this.rsc.software) {
      // Full quality default: render every shadow map every frame; opt-in reuse via ORTHROS_SW_SHADOW_SKIP=1 (or ORTHROS_SW_ALL_SHADOWS=0)
      const swShadowSkip = (globalThis.ORTHROS_SW_SHADOW_SKIP === 1 || globalThis.ORTHROS_SW_ALL_SHADOWS === 0) && globalThis.ORTHROS_SW_ALL_SHADOWS !== 1;
      if (swShadowSkip && !this.glValidate) {
        const busyNow = this.rsc.busy?.() ?? 0, dtBusy = Math.max(0, busyNow - this.swLastBusy);
        this.swLastBusy = busyNow;
        if (this.frame > 2 && dtBusy < 2000) this.swAvgRender = this.swAvgRender ? this.swAvgRender * 0.85 + dtBusy * 0.15 : dtBusy;
        this.swShadowPeriod = this.frame > 15 ? (this.swAvgRender > 120 ? 3 : this.swAvgRender > 65 ? 2 : 1) : 1;
      } else this.swShadowPeriod = 1;
    }
  }
  /**
   * Debugging (dbg:ORTHROS_FRAME_GRAB=<n>): the back buffer of each of the next n presented frames saved as a PNG through
   * the capture path (the harness writes them to <out>/capture: grab-<frame>.png) — consecutive frames, to look at
   * flicker. A synchronous readback per frame: a diagnostic, never on by default.
   */
  grabFrame(f) {
    globalThis.ORTHROS_FRAME_GRAB--;
    const gl = this.gl, w = f.dw, h = f.dh, px = this.readTargetPixels(f), row = w * 4, out = new Uint8Array(px.length);
    gl.bindFramebuffer(gl.FRAMEBUFFER, f.fbo); this.gs.fbo = f.fbo; // (a scaled target was read through a copy: the back buffer bound again for present's blit)
    for (let y = 0; y < h; y++) out.set(px.subarray((h - 1 - y) * row, (h - y) * row), y * row); // (GL rows go up)
    this.dump(`grab-${String(this.frame).padStart(6, '0')}`, w, h, out);
  }
  /**
   * Debugging (dbg:ORTHROS_FAKE_FLICKER=<n>): on every other frame, every n-th draw is not issued (1: none of that
   * frame's draws) — a flicker made on purpose, to check the flicker probe and its capture (flicker-capture.js) end to end.
   */
  fakeSkip() { return (this.frame & 1) === 1 && this.fakeN++ % this.fakeFlicker === 0; }
  /**
   * Debugging (dbg:ORTHROS_FAKE_TF=<k>; -k: in runs of k frames out of 2k): in every k-th frame, the draws whose program reads TEXTUREFACTOR drawn with
   * its alpha x 0.3 — what GL holds then is neither the game's value nor the backend's cached one — and the true value
   * given back after the draw (`on` false): a GL-side fault made on purpose, to check the draw probe (draw-probe.js)
   * end to end — the owner's pause-menu veil, fainter one frame in three, as a stale uniform would make it.
   */
  fakeTfDraw(P, on) {
    const v = colorToVec(this.rs(RS.TEXTUREFACTOR, 0xffffffff), this.tmp.v4);
    if (on) v[3] *= 0.3;
    if (P.uboMask & 1) {
      const g = this.ensureUboGlobal();
      g.f32[20] = v[0]; g.f32[21] = v[1]; g.f32[22] = v[2]; g.f32[23] = v[3];
      this.uploadUboRange(g, 20, 24);
      return;
    }
    const l = P.u('u_tfactor'); if (!l) return;
    this.gl.uniform4fv(l, v);
  }
  /** the hooks of the next frame's draws: the draw probe recording this device, wrapped in the fault of fakeTfDraw on its frames; null: none */
  drawHooks() {
    const k = globalThis.ORTHROS_FAKE_TF | 0; // (k < 0: runs, -k frames faulty then -k not — the owner's A-A-B-B-B of 2026-11-18)
    if (!(k > 0 ? this.frame % k === 0 : k < 0 && this.frame % (-2 * k) < -k)) return this.drawProbe;
    const h = this.fakeHook ??= {
      inner: null,
      state(d, P, info, tgt) { this.inner?.state(d, P, info, tgt); },
      before(d, P, type, start, count) { this.inner?.before(d, P, type, start, count); d.fakeTfDraw(P, true); },
      after(d, P) { d.fakeTfDraw(P, false); this.inner?.after(d, P); },
    };
    h.inner = this.drawProbe;
    return h;
  }
  /** A flicker capture may wrap the GL methods: nothing else wraps or replaces them now (call counters, GL timing, null mode). */
  flickerCanRecord() { return !this.probe?.glWrapped && !this.glTime && !this.glNull && !this.glCallCounts && !globalThis.ORTHROS_GL_TIME && !globalThis.ORTHROS_GL_NULL; }
  /** The devices sharing this GL context (a capture sees all their work). */
  contextDevices() { return this.pc?.devices?.size ? [...this.pc.devices] : [this]; }
  /**
   * A flicker capture's warm-up frame: every program's uniforms sent again at its next draw (their per-program caches
   * dropped, as when the GL null mode ends), so that the capture knows their values.
   */
  flickerResend() {
    for (const d of this.contextDevices()) {
      for (const r of [...d.programsBySrc.values(), ...(d.pc ? [...d.pc.ready.values()].map((e) => e.rec).filter(Boolean) : [])]) { r.v = undefined; r.cs = null; r.ibU = undefined; r.altCs = null; d.forEachVariant(r, (v) => { v.cs = null; v.altCs = null; }); }
      if (d.glCtx?.varProgs) for (const e of d.glCtx.varProgs.values()) if (e.rec) { e.rec.cs = null; e.rec.altCs = null; }
    }
  }
  /**
   * The GL objects of this context's devices described for a flicker capture: Map object -> description (textures: the
   * guest resource, its Direct3D format and size, render-target use and scale; framebuffers: the surface they draw into
   * — back buffer, texture level or surface —, Direct3D and GL sizes, float storage, color and depth objects;
   * renderbuffers; programs: their key; samplers: their parameters; buffers; vertex arrays: their element buffer;
   * uniform locations: their names).
   */
  flickerDescribe() {
    const out = new Map(), size = (s) => (s ? `${s.width}x${s.height}` : null);
    for (const d of this.contextDevices()) {
      for (const g of d.textures.values()) { const t = g.res, l0 = t?.levels?.[0] ?? t?.faces?.[0]?.[0] ?? null; out.set(g.tex, { kind: 'tex', res: t?.id ?? null, fmt: t?.fmt ?? null, size: size(l0) ?? size(t), levels: t?.levels?.length ?? t?.faces?.[0]?.length ?? null, cube: !!t?.faces, volume: !!t?.depth, rt: !!((t?.usage ?? 0) & 1), scale: g.scale ?? 1 }); }
      for (const [id, f] of d.fbos) {
        const s = f.surf, owner = s?.owner ? d.textures.get(s.owner.id)?.tex ?? null : null;
        out.set(f.fbo, { kind: 'fb', surf: id, fmt: s?.fmt ?? null, size: `${f.dw}x${f.dh}`, gl: `${f.w}x${f.h}`, back: !!f.back, float: f.fl?.tag ?? null, tex: owner, level: s?.owner ? s.level ?? 0 : null, color: f.color ?? owner, depth: f.depth ?? null });
        if (f.color) out.set(f.color, { kind: 'rb', fmt: f.fl ? f.fl.tag : 'RGBA8', size: `${f.w}x${f.h}` });
      }
      for (const x of d.depths.values()) out.set(x.rb, { kind: 'rb', fmt: 'DEPTH24_STENCIL8', size: `${x.w}x${x.h}`, depthSurf: x.id });
      for (const r of [...d.programsBySrc.values(), ...(d.pc ? [...d.pc.ready.values()].map((e) => e.rec).filter(Boolean) : [])]) {
        out.set(r.prog, { kind: 'prog', key: String(r.key ?? '').slice(0, 200) });
        for (const n in r.locs ?? {}) { const l = r.locs[n]; if (l) out.set(l, { kind: 'loc', name: n }); }
      }
      for (const [k, smp] of d.samplerPool) out.set(smp, { kind: 'smp', key: String(k).slice(0, 80) });
      for (const [id, b] of d.buffers) out.set(b.buf, { kind: 'buf', res: id, size: b.size ?? null });
      if (d.upVbo) out.set(d.upVbo, { kind: 'buf', use: 'UP vertices' });
      if (d.upIbo) out.set(d.upIbo, { kind: 'buf', use: 'UP indices' });
      for (const v of d.vaos?.values() ?? []) if (v?.vao) out.set(v.vao, { kind: 'vao', ib: v.ib ?? null });
      if (d.vao) out.set(d.vao, { kind: 'vao', use: 'default' });
      for (const n of d.nullTex ?? []) if (n?.tex) out.set(n.tex, { kind: 'tex', use: 'stage without texture (black)' });
    }
    return out;
  }
  /** a captured frame's figures: the device's frame number, draws, render scale, swap chain */
  flickerInfo() { const dev = this.dev; return { frame: this.frame, draws: this.frameDraws, rscale: this.rscale, mode: `${dev.pp?.width}x${dev.pp?.height}`, backBuffers: dev.backBuffers?.length ?? null, swap: dev.pp?.swap ?? null, devices: this.contextDevices().length }; }
  /** Frame capture: count the WebGL calls of the captured frame per function (instance methods shadow the prototype's). */
  startGlCount() {
    const gl = this.gl, counts = this.glCallCounts = new Map();
    for (const k of Object.getOwnPropertyNames(Object.getPrototypeOf(gl))) {
      const d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(gl), k);
      if (typeof d?.value !== 'function' || k === 'constructor') continue;
      const f = d.value;
      gl[k] = function (...a) { counts.set(k, (counts.get(k) ?? 0) + 1); return f.apply(gl, a); };
    }
  }
  /** the counts (per frame over `frames` frames), most frequent first */
  stopGlCount(frames = 1) {
    const gl = this.gl, counts = this.glCallCounts; this.glCallCounts = null;
    for (const k of Object.keys(gl)) if (typeof gl[k] === 'function') delete gl[k];
    let total = 0; for (const v of counts.values()) total += v;
    const draws = frames > 1 ? (counts.get('drawElements') ?? 0) + (counts.get('drawElementsInstanced') ?? 0) + (counts.get('drawArrays') ?? 0) : this.frameDraws;
    const f = (v) => (frames > 1 ? (v / frames).toFixed(1) : v);
    return `${f(total)} (${(total / Math.max(1, draws)).toFixed(1)}/draw): ` + [...counts].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${f(v)}`).join(', ');
  }
  /**
   * Measurement probes (study of a render worker, docs/render-worker.md), switched at a present by worker debug
   * globals (harness `dbg:NAME=value`):
   * - ORTHROS_GL_TIME=<frames>[@<from frame>]: every WebGL call timed per function, the backend's entry points (what the Direct3D
   *   layer calls) timed inclusively, and the canvas hand-off, over that many frames; one report logged.
   * - ORTHROS_GL_NULL=1: the WebGL calls that return nothing (state, uniforms, uploads, draws: what a render worker
   *   would issue) become no-ops — the worker CPU they cost is the difference with a normal phase (nothing is drawn).
   *   Back to 0: every GL object is deleted and recreated on use, as after a context loss (state set while calls were
   *   dropped is unknown).
   */
  glProbeStep() {
    const gl = this.gl;
    if (this.glTime && --this.glTime.left <= 0) this.glTimeReport();
    else if (globalThis.ORTHROS_GL_TIME && !this.glTime) { // ("N", or "N@F": N frames from the device's frame F on — a player's run: ?dbg=ORTHROS_GL_TIME=300@6000)
      const [n, from] = String(globalThis.ORTHROS_GL_TIME).split('@').map(Number);
      if (!(this.frame < from)) { globalThis.ORTHROS_GL_TIME = undefined; this.glTimeStart(n || 30); }
    }
    const want = !!globalThis.ORTHROS_GL_NULL;
    if (want === !!this.glNull) return;
    if (this.glCtx?.batchDev) this.glCtx.batchDev.flushBatch();
    if (want) {
      const keep = /^(create|get|is|check|read|fenceSync|clientWaitSync|deleteSync|shaderSource|compileShader|attachShader|linkProgram|bindAttribLocation|detachShader|delete|flush|finish|makeXRCompatible|drawingBuffer)/;
      const proto = Object.getPrototypeOf(gl), noop = () => {};
      this.glNull = [];
      for (const k of Object.getOwnPropertyNames(proto)) { const d = Object.getOwnPropertyDescriptor(proto, k); if (typeof d?.value !== 'function' || k === 'constructor' || keep.test(k) || Object.prototype.hasOwnProperty.call(gl, k)) continue; gl[k] = noop; this.glNull.push(k); }
      this.log(`d3d-webgl: GL null mode on (${this.glNull.length} functions dropped)`);
    } else {
      for (const k of this.glNull) delete gl[k];
      this.glNull = null;
      // what the dropped calls specified is unknown: textures, buffers, targets, VAOs and samplers are deleted and
      // recreated on use (contents re-uploaded from guest memory); programs are kept (their builds were real) with
      // their uniforms marked unsent and their sampler units set again
      this.dropVaos();
      for (const t of this.textures.values()) gl.deleteTexture(t.tex);
      for (const b of this.buffers.values()) { gl.deleteBuffer(b.buf); if (b.sliceBuf) gl.deleteBuffer(b.sliceBuf); }
      this.dropTargets();
      for (const smp of this.samplerPool.values()) gl.deleteSampler(smp);
      this.textures.clear(); this.texGen = (this.texGen ?? 0) + 1; this.buffers.clear(); this.samplerPool.clear(); this.smpCache = null; this.gamma = null; this.gammaDirty = true;
      this.staticPool?.reset(gl); this.texArrPool?.reset(gl);
      this.glCtx.uboPool = null; this.glCtx.uboGlobal = null; this.glCtx.uboFF = null; this.glCtx.uboInst = null; this.glCtx.uboVC = null; this.glCtx.uboPC = null;
      if (this.glCtx.varProgs) for (const e of this.glCtx.varProgs.values()) if (e.rec) { e.rec.cs = null; e.rec.altCs = null; gl.useProgram(e.rec.prog); setSamplerUnits(gl, e.rec.u); }
      const recs = [...this.programsBySrc.values(), ...(this.pc ? [...this.pc.ready.values()].map((e) => e.rec).filter(Boolean) : [])];
      for (const r of recs) {
        r.v = undefined; r.cs = null; r.altCs = null;
        if (r.failed || r.building) continue;
        gl.useProgram(r.prog); setSamplerUnits(gl, r.u);
        this.forEachVariant(r, (v) => { v.altCs = null; if (!v.failed) { gl.useProgram(v.prog); setSamplerUnits(gl, v.u); } });
      }
      this.invalidateGlState(); this.curVao = null; this.lastProgram = null;
      this.reset(this.dev);
      this.log(`d3d-webgl: GL null mode off (textures, buffers, targets, VAOs and samplers recreated; ${recs.length} programs kept)`);
    }
  }
  glTimeStart(frames) {
    const gl = this.gl, now = performance.now.bind(performance), proto = Object.getPrototypeOf(gl);
    const T = this.glTime = { left: frames, frames, t0: now(), fns: new Map(), entry: new Map(), depth: 0, wrapped: [], entries: [] };
    // (timer cost: a wrapped no-op timed the same way; the clock is coarsened in isolated pages, jitter keeps sums unbiased)
    { const e = { ms: 0, n: 0 }, f = () => 0; const w = function () { const t0 = now(); const r = f.apply(gl, arguments); e.ms += now() - t0; e.n++; return r; }; const c0 = now(); for (let i = 0; i < 20000; i++) w(i); T.overheadUs = (now() - c0) * 1000 / 20000; T.innerUs = e.ms * 1000 / 20000; }
    for (const k of Object.getOwnPropertyNames(proto)) {
      const d = Object.getOwnPropertyDescriptor(proto, k);
      if (typeof d?.value !== 'function' || k === 'constructor' || Object.prototype.hasOwnProperty.call(gl, k)) continue;
      const f = d.value, e = { ms: 0, n: 0 }; T.fns.set(k, e);
      gl[k] = function () { const t0 = now(); const r = f.apply(gl, arguments); e.ms += now() - t0; e.n++; return r; };
      T.wrapped.push(k);
    }
    const c = gl.canvas;
    if (c && typeof c.transferToImageBitmap === 'function') { const f = c.transferToImageBitmap, e = { ms: 0, n: 0 }; T.fns.set('(canvas.transferToImageBitmap)', e); c.transferToImageBitmap = function () { const t0 = now(); try { return f.call(c); } finally { e.ms += now() - t0; e.n++; } }; T.canvas = c; }
    const self = this;
    for (const k of ['drawPrimitive', 'drawIndexedPrimitive', 'drawPrimitiveUP', 'drawIndexedPrimitiveUP', 'clear', 'present', 'readbackSurface', 'readbackFrontBuffer', 'stretchRect', 'copyRects', 'reset', 'destroyResource', 'deleteVertexShader', 'deletePixelShader', 'setGamma', 'bufferUpdated', 'colorFill']) {
      const f = Object.getPrototypeOf(this)[k]; if (typeof f !== 'function') continue;
      const e = { ms: 0, n: 0 }; T.entry.set(k, e); T.entries.push(k);
      this[k] = function () { if (T.depth++) { try { return f.apply(self, arguments); } finally { T.depth--; } } const t0 = now(); try { return f.apply(self, arguments); } finally { T.depth--; e.ms += now() - t0; e.n++; } };
    }
    this.glTimeBase = { draws: this.stats.draws, uploads: this.stats.uploads, uploadBytes: this.stats.uploadBytes ?? 0, texMs: this.stats.texMs ?? 0, texConvMs: this.stats.texConvMs ?? 0, programs: this.stats.programs, programMs: this.stats.programMs ?? 0, readbacks: this.stats.readbacks ?? 0, readbackMs: this.stats.readbackMs ?? 0, blits: this.stats.blits ?? 0, bufBytes: this.stats.bufBytes ?? 0, upBytes: this.stats.upBytes ?? 0 };
    this.log(`d3d-webgl: GL timing over ${frames} frames (timer: wrapped no-op ${T.overheadUs.toFixed(3)} us per call, ${T.innerUs.toFixed(3)} us inside the timed span)`);
  }
  glTimeReport() {
    const T = this.glTime, gl = this.gl; this.glTime = null;
    for (const k of T.wrapped) delete gl[k];
    for (const k of T.entries) delete this[k];
    if (T.canvas) delete T.canvas.transferToImageBitmap;
    const wall = performance.now() - T.t0, F = T.frames, b = this.glTimeBase, d = (k) => ((this.stats[k] ?? 0) - b[k]);
    // per frame: raw sums, and with the timer's own share inside the span (T.innerUs per call) taken out
    let calls = 0, ms = 0; const rows = [];
    for (const [k, e] of T.fns) { if (!e.n) continue; calls += e.n; ms += e.ms; rows.push([k, e.n, e.ms]); }
    const corr = (n, m) => Math.max(0, m - n * T.innerUs / 1000);
    const SYNC = /^(get|is|check|read|clientWaitSync|finish)/;
    let syncMs = 0, syncN = 0; for (const [k, n, m] of rows) if (SYNC.test(k)) { syncMs += corr(n, m); syncN += n; }
    let entryMs = 0; for (const e of T.entry.values()) entryMs += e.ms;
    rows.sort((x, y) => y[2] - x[2]);
    const f1 = (v) => (v / F).toFixed(2);
    this.log(`d3d-webgl: GL timing report over ${F} frames, ${(wall / F).toFixed(1)} ms per frame (wall): backend entry points ${f1(entryMs)} ms/frame (inclusive); WebGL calls ${(calls / F).toFixed(0)}/frame, ${f1(ms)} ms/frame raw, ${f1(corr(calls, ms))} ms/frame without the timer; of which synchronous kinds (get*/is*/check*/read*) ${(syncN / F).toFixed(1)} calls ${f1(syncMs)} ms/frame; draws ${(d('draws') / F).toFixed(0)}/frame; texture uploads ${(d('uploads') / F).toFixed(1)}/frame ${(d('uploadBytes') / F / 1024).toFixed(0)} KiB/frame (conversion ${f1(d('texConvMs'))} ms/frame); buffer data ${(d('bufBytes') / F / 1024).toFixed(0)} KiB/frame, UP draw data ${(d('upBytes') / F / 1024).toFixed(0)} KiB/frame; programs built ${d('programs')} (${d('programMs').toFixed(0)} ms); readbacks ${d('readbacks')} (${d('readbackMs').toFixed(1)} ms); blits ${d('blits')}`);
    this.log(`d3d-webgl: GL timing by function (calls/frame, ms/frame without the timer, us/call): ${rows.slice(0, 40).map(([k, n, m]) => `${k} ${(n / F).toFixed(1)} ${f1(corr(n, m))} ${(corr(n, m) * 1000 / n).toFixed(2)}`).join('; ')}`);
    this.log(`d3d-webgl: GL timing entry points (calls/frame, ms/frame inclusive): ${[...T.entry].filter(([, e]) => e.n).sort((x, y) => y[1].ms - x[1].ms).map(([k, e]) => `${k} ${(e.n / F).toFixed(1)} ${f1(e.ms)}`).join('; ')}`);
  }
  clear(n, rects, flags, color, z, stencil) {
    if (this.glCtx.batchDev) this.glCtx.batchDev.flushBatch();
    if (this.skipSecondaryFloat()) return;
    const gl = this.gl, dev = this.dev;
    if (this.sigOn) { const v = dev.viewport; this.sigMix(flags, color, (dev.renderTarget ?? dev.backBuffers[0]).id, n); this.sigMix((z * 16777215) | 0, stencil, (v.x & 0xffff) | (v.y << 16), (v.w & 0xffff) | (v.h << 16)); }
    if (this.capturing) { const rt = dev.renderTarget ?? dev.backBuffers[0], ds = dev.depthTarget; this.log(`d3d-webgl: [cap] clear flags ${flags} color ${(color >>> 0).toString(16)} z ${z} stencil ${stencil} target ${dev.backBuffers.includes(rt) ? 'screen' : 'FBO'} rt=${rt.owner ? `tex#${rt.owner.id}.${rt.level ?? 0}` : `surf#${rt.id}`}:${rt.width}x${rt.height} ds=${ds ? `surf#${ds.id}:${ds.width}x${ds.height}` : 'depthTarget' in dev ? 'none' : '?'} vp=${dev.viewport.x},${dev.viewport.y},${dev.viewport.w},${dev.viewport.h}${n ? ` rects ${n}` : ''}`); }
    const f = this.bindTarget(), r = this.tmpRect;
    if (f.fl) { f.shadowFrame = this.frame; f.shadowRendered = 1; }
    const v = dev.viewport, gs = this.gs;
    const wholeVp = !(n && rects) && v.x <= 0 && v.y <= 0 && v.w >= f.dw && v.h >= f.dh;
    // (a clear of the whole depth storage, and its stencil when it has one, replaces what an orientation change would mirror)
    this.syncDepth(f, (flags & 2) !== 0 && ((flags & 4) !== 0 || !STENCIL_FORMATS.has(dev.depthTarget?.fmt)) && wholeVp, (flags & 6) !== 0);
    glRect(v.x, v.y, v.x + v.w, v.y + v.h, f.dh, f.flip, f.kx, f.ky, r);
    const whole = wholeVp && r[0] === 0 && r[1] === 0 && r[2] >= f.w && r[3] >= f.h;
    if (whole) {
      this.glEnable(gl.SCISSOR_TEST, false);
    } else {
      this.glEnable(gl.SCISSOR_TEST, true);
      if (gs.scx !== r[0] || gs.scy !== r[1] || gs.scw !== r[2] || gs.sch !== r[3]) { gl.scissor(r[0], r[1], r[2], r[3]); gs.scx = r[0]; gs.scy = r[1]; gs.scw = r[2]; gs.sch = r[3]; }
    }
    let mask = 0, rseqDirty = false;
    if (flags & 1) {
      const cm = f.cm & 15;
      if (gs.cw !== cm) { gl.colorMask((cm & 1) !== 0, (cm & 2) !== 0, (cm & 4) !== 0, (cm & 8) !== 0); gs.cw = cm; rseqDirty = true; }
      const cWord = color >>> 0;
      if (gs.clearC !== cWord) { const c = colorToVec(color, this.tmp.v4); gl.clearColor(c[0], c[1], c[2], c[3]); gs.clearC = cWord; }
      mask |= gl.COLOR_BUFFER_BIT;
    }
    if (flags & 2) {
      if (gs.depthMask !== true) { gl.depthMask(true); gs.depthMask = true; rseqDirty = true; }
      if (gs.clearZ !== z) { gl.clearDepth(z); gs.clearZ = z; }
      mask |= gl.DEPTH_BUFFER_BIT;
    }
    if (flags & 4) {
      if (gs.swmask !== 0xff) { gl.stencilMask(0xff); gs.swmask = 0xff; rseqDirty = true; }
      if (gs.clearS !== stencil) { gl.clearStencil(stencil); gs.clearS = stencil; }
      mask |= gl.STENCIL_BUFFER_BIT;
    }
    // Tell tile-based GPUs (e.g. Intel Gen12/Xe) that cleared whole attachments need not be loaded from memory
    if (whole && mask && globalThis.ORTHROS_GL_INVALIDATE !== 0 && typeof gl.invalidateFramebuffer === 'function') {
      const invColor = (flags & 1) !== 0 && (f.fl ? f.fl.n === f.fl.ch : (f.cm & 15) === 15);
      const invDs = f.depth !== null ? (flags & 6) : 0;
      const invKey = (invColor ? 1 : 0) | invDs;
      if (invKey) {
        let arr = (this.invBufs ??= new Array(8))[invKey];
        if (!arr) {
          arr = [];
          if (invKey & 1) arr.push(gl.COLOR_ATTACHMENT0);
          if ((invKey & 6) === 6) arr.push(gl.DEPTH_STENCIL_ATTACHMENT);
          else if (invKey & 2) arr.push(gl.DEPTH_ATTACHMENT);
          else if (invKey & 4) arr.push(gl.STENCIL_ATTACHMENT);
          this.invBufs[invKey] = arr;
        }
        gl.invalidateFramebuffer(gl.FRAMEBUFFER, arr);
      }
    }
    // (rectangles in guest memory, or their values copied by a render worker's recorder: 4 per rectangle)
    if (n && rects) { const mem = this.mem, copied = typeof rects !== 'number'; for (let i = 0; i < n; i++) { const p = rects + 16 * i; const l = copied ? rects[4 * i] : mem.readS32(p), t = copied ? rects[4 * i + 1] : mem.readS32(p + 4), rr = copied ? rects[4 * i + 2] : mem.readS32(p + 8), b = copied ? rects[4 * i + 3] : mem.readS32(p + 12); glRect(l, t, rr, b, f.dh, f.flip, f.kx, f.ky, r); gl.scissor(r[0], r[1], r[2], r[3]); gl.clear(mask); } gs.scx = r[0]; gs.scy = r[1]; gs.scw = r[2]; gs.sch = r[3]; }
    else gl.clear(mask);
    if (!whole) this.glEnable(gl.SCISSOR_TEST, false);
    if (rseqDirty) gs.rseq++; // (depth / color / stencil masks: applyRaster compares them with the cache again, whichever device draws next)
  }
  setTransform() {} setViewport() {} setMaterial() {} setLight() {} lightEnable() {} setClipPlane() {} setRenderState() {} setTexture() {} setTextureStageState() {} setSamplerState() {}
  createVertexShader() {} setVertexShader() {} setVertexShaderConstant() {} setStreamSource() {} setIndices() {} createPixelShader() {} setPixelShader() {} setPixelShaderConstant() {}
  deleteVertexShader(sh) { this.dropProgramsOf(sh); }
  deletePixelShader(sh) { this.dropProgramsOf(sh); }
  /**
   * A shader object is gone: the programs built for it are deleted, with every key that shares them (keys of other
   * shaders with the same translated sources: rebuilt at their next draw).
   */
  dropProgramsOf(sh) {
    let hit = false;
    for (const p of this.programs.values()) if (p.shaders.has(sh)) { hit = true; break; }
    if (!hit) return;
    if (this.glCtx.batchDev) this.glCtx.batchDev.flushBatch();
    this.progBySig?.clear();
    for (const [k, p] of this.programs) {
      if (!p.shaders.has(sh)) continue;
      if (this.programsBySrc.get(p.srcKey) === p) {
        this.dropVaos(undefined, p);
        this.staticPool?.dropProgramVaos(this, p);
        this.releaseProgramVariants(p);
        if (this.gs.prog === p.prog) this.gs.prog = null;
        this.gl.deleteProgram(p.prog);
        this.programsBySrc.delete(p.srcKey);
      }
      this.programs.delete(k);
      if (this.lastProgram?.p === p) this.lastProgram = null;
    }
  }
  setCursor() {}
  /**
   * Gamma ramp (SetGammaRamp / SetDeviceGammaRamp): 3 x 256 WORDs. An identity ramp disables the pass; otherwise
   * present() maps the back buffer through a 256-entry lookup texture on its way to the screen.
   */
  setGamma(ramp) {
    const u16 = new Uint16Array(ramp.buffer, ramp.byteOffset, 768);
    let identity = true;
    const lut = new Uint8Array(256 * 4);
    for (let i = 0; i < 256; i++) {
      for (let ch = 0; ch < 3; ch++) { const v = u16[ch * 256 + i] >> 8; lut[i * 4 + ch] = v; if (Math.abs(v - i) > 1) identity = false; }
      lut[i * 4 + 3] = 255;
    }
    this.gammaLut = identity ? null : lut;
    this.gammaDirty = true;
  }
  /** Present through the gamma lookup: back buffer -> intermediate texture -> LUT pass into the default framebuffer. */
  presentGamma(w, h) {
    const gl = this.gl, G = this.gamma ?? (this.gamma = {});
    if (!G.prog) {
      const vs = '#version 300 es\nout vec2 uv; void main() { vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0); uv = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }';
      const fs = '#version 300 es\nprecision highp float; in vec2 uv; uniform sampler2D u_img; uniform sampler2D u_lut; out vec4 o; void main() { vec3 c = texture(u_img, uv).rgb; o = vec4(texture(u_lut, vec2(c.r * 255.0 / 256.0 + 0.5 / 256.0, 0.5)).r, texture(u_lut, vec2(c.g * 255.0 / 256.0 + 0.5 / 256.0, 0.5)).g, texture(u_lut, vec2(c.b * 255.0 / 256.0 + 0.5 / 256.0, 0.5)).b, 1.0); }';
      G.prog = this.compile(vs, fs, 'gamma', []).prog;
      G.lut = gl.createTexture(); G.fbo = gl.createFramebuffer(); G.tex = gl.createTexture(); G.w = 0; G.h = 0;
    }
    if (this.gammaDirty) { gl.bindTexture(gl.TEXTURE_2D, G.lut); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, this.gammaLut); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); this.gammaDirty = false; }
    if (G.w !== w || G.h !== h) { gl.bindTexture(gl.TEXTURE_2D, G.tex); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, G.fbo); gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, G.tex, 0); G.w = w; G.h = h; }
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, G.fbo);
    gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
    for (const cap of [gl.BLEND, gl.DEPTH_TEST, gl.STENCIL_TEST, gl.CULL_FACE, gl.SCISSOR_TEST, gl.POLYGON_OFFSET_FILL]) gl.disable(cap);
    gl.colorMask(true, true, true, true);
    gl.useProgram(G.prog);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, G.tex); gl.bindSampler(0, null);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, G.lut); gl.bindSampler(1, null);
    gl.uniform1i(gl.getUniformLocation(G.prog, 'u_img'), 0); gl.uniform1i(gl.getUniformLocation(G.prog, 'u_lut'), 1);
    gl.bindVertexArray(this.vao); // the default VAO has no attribute enabled
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.invalidateGlState();
  }

  // ---------------------------------------------------------------- state access
  rsF(s) { return asFloat(this.dev.rs.get(s) ?? 0); }
  rs(s, d = 0) { return this.dev.rs.get(s) ?? d; }
  tss(st, t, d = 0) { return this.dev.tss[st]?.get(t) ?? d; }
  /** sampler state: DX9 sampler states, or the DX8 texture stage equivalents */
  samp(i, type, d = 0) { if (this.dev.api9) return this.dev.samplers[i]?.get(type) ?? d; const t = SAMP_TO_TSS[type]; return t !== undefined ? this.tss(i, t, d) : d; }
  comImpl(ptr) { return ptr ? this.dev.com.implAt(ptr) : null; }
  /** current vertex layout + programmable vertex shader (if any) */
  currentLayout() {
    const dev = this.dev;
    if (dev.api9) {
      const layout = dev.vertexDecl?.layout ?? this.fvf(dev.fvf);
      return { layout, code: dev.vsObj ? dev.vsObj.code : null, shader: dev.vsObj, dx9: true };
    }
    const sh = dev.vertexShaders.get(dev.vertexShader);
    if (sh) { if (!sh.layout) sh.layout = declLayout(sh.decl); return { layout: sh.layout, code: sh.code, shader: sh, dx9: false }; }
    return { layout: this.fvf(dev.vertexShader), code: null, shader: null, dx9: false };
  }
  fvf(f) { let l = this.fvfCache.get(f); if (!l) { l = fvfLayout(f); this.fvfCache.set(f, l); } return l; }
  stageInfo(i) {
    const dev = this.dev, texPtr = dev.textures[i];
    const tex = texPtr ? this.comImpl(texPtr) : null;
    // (ch: the channels of a 1- or 2-channel float format, else 4 — its program samples it through a swizzle, see floatStore)
    return { tex, cube: !!tex?.faces, volume: !!tex?.depth, bound: !!tex, ch: tex ? texChannels(tex.fmt) : 4, tci: this.tss(i, TSS.TEXCOORDINDEX, i), ttff: this.tss(i, TSS.TEXTURETRANSFORMFLAGS, 0) };
  }

  /** True when shared UBOs (UboGlobal / UboFF) are active for this device. */
  get useUbo() { return this.hasUbo && globalThis.ORTHROS_GL_UBO !== 0 && !this.uniformCheck; }
  /** True when shared shader constant UBOs (UboVC / UboPC) are active (opt-in ORTHROS_GL_UBO_CONST=1; default uses dirty-range uniform4fv). */
  get useUboConst() { return this.useUbo && globalThis.ORTHROS_GL_UBO_CONST === 1; }
  /** Allocate a dedicated per-binding UBO bound via bindBufferBase; uploads orphan via gl.bufferData(STREAM_DRAW) to avoid whole-buffer copies/stalls. */
  createDedicatedUbo(binding, bytes) {
    const gl = this.gl, buf = gl.createBuffer();
    gl.bindBuffer(gl.UNIFORM_BUFFER, buf);
    gl.bufferData(gl.UNIFORM_BUFFER, bytes, gl.STREAM_DRAW);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, binding, buf);
    this.gs.uboBuf = buf;
    return buf;
  }
  ensureUboGlobal() {
    let g = this.glCtx.uboGlobal;
    if (!g) {
      const buf = this.createDedicatedUbo(0, UBO_GLOBAL_FLOATS * 4);
      const f32 = new Float32Array(UBO_GLOBAL_FLOATS), u32 = new Uint32Array(f32.buffer), u8 = new Uint8Array(f32.buffer);
      const gpuU32 = new Uint32Array(UBO_GLOBAL_FLOATS).fill(0xffffffff);
      g = this.glCtx.uboGlobal = { buf, f32, u32, u8, gpuU32, dev: null, vp: -1, vpo: null, flip: undefined, sv: -1, pk: NaN, ps: undefined };
    }
    return g;
  }
  ensureUboFF() {
    let f = this.glCtx.uboFF;
    if (!f) {
      const buf = this.createDedicatedUbo(1, UBO_FF_FLOATS * 4);
      const f32 = new Float32Array(UBO_FF_FLOATS), i32 = new Int32Array(f32.buffer), u32 = new Uint32Array(f32.buffer), u8 = new Uint8Array(f32.buffer);
      const gpuU32 = new Uint32Array(UBO_FF_FLOATS).fill(0xffffffff);
      f = this.glCtx.uboFF = { buf, f32, i32, u32, u8, gpuU32, dev: null, tv: -1, lv: -1, viewVer: -1, projVer: -1, slots: [], mat: new Float32Array(20).fill(NaN), texVer: new Int32Array(8).fill(-1), wVer: new Int32Array(4).fill(-1) };
    }
    return f;
  }
  ensureUboConst(slot) {
    const k = slot === 0 ? 'uboVC' : 'uboPC';
    let u = this.glCtx[k];
    if (!u) {
      const floats = slot === 0 ? UBO_VC_FLOATS : UBO_PC_FLOATS;
      const buf = this.createDedicatedUbo(slot === 0 ? 3 : 4, floats * 4);
      const gpuU32 = new Uint32Array(floats).fill(0xffffffff);
      u = this.glCtx[k] = { buf, floats, gpuU32, src: null, srcU: null, log: null, seq: 0, dirtyLo: 0, dirtyHi: floats };
    }
    return u;
  }
  /** Sync shared UboVC (slot 0, binding 3) or UboPC (slot 1, binding 4) via orphaned bufferData(STREAM_DRAW). */
  syncUboConst(slot, src, skipR0 = -1, skipK = 0) {
    const u = this.ensureUboConst(slot);
    const g = this.cLog[slot];
    const maxLen = Math.min(src.length, u.floats);
    if (u.src !== src || this.noStateCache) {
      u.src = src; u.srcU = new Uint32Array(src.buffer, src.byteOffset, src.length);
      u.log = g; u.seq = g.seq; u.dirtyLo = 0; u.dirtyHi = maxLen;
      if (this.noStateCache) u.gpuU32.fill(0xffffffff);
    } else if (u.log !== g || g.seq - u.seq > CLOG_N) {
      u.log = g; u.seq = g.seq; u.dirtyLo = 0; u.dirtyHi = maxLen;
    } else if (u.seq < g.seq) {
      let lo = u.dirtyLo, hi = u.dirtyHi;
      for (let q = u.seq; q < g.seq; q++) {
        const i = q & (CLOG_N - 1), x = g.lo[i], y = g.hi[i];
        if (x < lo) lo = x;
        if (y > hi) hi = y;
      }
      u.dirtyLo = lo; u.dirtyHi = hi > maxLen ? maxLen : hi;
      u.seq = g.seq;
    }
    if (u.dirtyLo >= u.dirtyHi) return u;
    if (slot === 0 && skipK > 0) {
      const sLo = skipR0 << 2, sHi = (skipR0 + skipK) << 2;
      if (u.dirtyLo >= sLo && u.dirtyHi <= sHi) return u;
    }
    const a = u.srcU, b = u.gpuU32;
    let lo = u.dirtyLo, end = u.dirtyHi;
    while (lo < end && a[lo] === b[lo]) lo++;
    if (lo >= end) { u.dirtyLo = maxLen; u.dirtyHi = 0; return u; }
    let hi = end - 1;
    while (hi > lo && a[hi] === b[hi]) hi--;
    for (let i = lo; i <= hi; i++) b[i] = a[i];
    const gl = this.gl, gs = this.gs;
    if (gs.uboBuf !== u.buf) { gl.bindBuffer(gl.UNIFORM_BUFFER, u.buf); gs.uboBuf = u.buf; }
    gl.bufferData(gl.UNIFORM_BUFFER, src, gl.STREAM_DRAW, 0, maxLen);
    u.dirtyLo = maxLen; u.dirtyHi = 0;
    return u;
  }
  /**
   * Build or reuse a batching variant (TexArray or Auto-Instancing) cached per GL context (this.glCtx.varProgs).
   * When KHR_parallel_shader_compile is available, compiles asynchronously in the background and returns `undefined`
   * until ready (zero frame hitch, seamless fallback to the base program `P`); returns `null` only on compile failure.
   */
  compileVariant(vsSrc, fsSrc, key, attrNames) {
    const srcKey = programSourceKey(vsSrc, fsSrc, attrNames);
    const cache = this.glCtx.varProgs ?? (this.glCtx.varProgs = new Map());
    let entry = cache.get(srcKey);
    if (entry) {
      if (entry.rec !== undefined) {
        if (entry.rec && entry.rec.ownerDev !== this) { entry.rec.cs = null; entry.rec.ownerDev = this; }
        return entry.rec;
      }
      if (entry.building) {
        if (entry.polledFrame === this.frame) return undefined;
        entry.polledFrame = this.frame;
        if (!this.buildDone(entry.building.prog)) return undefined;
        const r = resolveProgram(this.gl, entry.building, key, attrNames, vsSrc, fsSrc, this.log);
        entry.building = null;
        if (!r.ok) { this.noteGlError(0); entry.rec = null; return null; }
        r.rec.ctxShared = true; r.rec.ownerDev = this; r.rec.varSrcKey = srcKey; r.rec.refs = 0;
        this.gs.prog = r.rec.prog;
        this.stats.programs++;
        entry.rec = r.rec;
        return r.rec;
      }
    }
    const par = this.parallelExt ?? (this.parallelExt = this.gl.getExtension('KHR_parallel_shader_compile') ?? false);
    if (!par) return null; // Never compile batching variants synchronously mid-frame without parallel shader compile.
    const h = this.startProgram(vsSrc, fsSrc, attrNames);
    cache.set(srcKey, { building: h, polledFrame: this.frame, rec: undefined });
    return undefined;
  }
  /** Get or build a TEXTURE_2D_ARRAY variant of `P` for `varStages[0..varN-1]`. */
  getTexArrayProg(P, varStages, varN) {
    if (P.isFallback) return null;
    const k = varN === 1 ? varStages[0] : (1 << 10) | (varStages[0] << 5) | varStages[1];
    const map = P.taProgs ?? (P.taProgs = new Map());
    if (map.has(k)) return map.get(k);
    const stages = varN === 1 ? [varStages[0]] : [varStages[0], varStages[1]];
    const built = P.vsSrc && P.fsSrc ? buildTexArraySources(P.vsSrc, P.fsSrc, stages) : null;
    if (!built) { map.set(k, null); return null; }
    const rec = this.compileVariant(built.vs, built.fs, `${P.key}|ta:${stages.join(',')}`, [...P.attrNames, 'a_texArrL']);
    if (rec !== undefined) { map.set(k, rec); if (rec) rec.refs = (rec.refs ?? 0) + 1; }
    return rec ?? null;
  }
  /** Get or build an auto-instanced SM2 VS variant of `P` reading u_vc[r0..r0+K-1] from uniform vec4 u_inst[]. */
  getInstVcProg(P, r0, K) {
    if (P.isFallback) return null;
    const k = (r0 << 5) | K;
    const map = P.instProgs ?? (P.instProgs = new Map());
    if (map.has(k)) return map.get(k);
    const vs = P.vsSrc && P.fsSrc ? buildInstVcSources(P.vsSrc, r0, K, this.instMaxVec4s) : null;
    if (!vs) { map.set(k, null); return null; }
    const rec = this.compileVariant(vs, P.fsSrc, `${P.key}|inst:${r0}+${K}`, P.attrNames);
    if (rec !== undefined) { map.set(k, rec); if (rec) rec.refs = (rec.refs ?? 0) + 1; }
    return rec ?? null;
  }
  /** Get or build an auto-instanced FF VS variant of `P` reading per-instance world[0] from uniform vec4 u_inst[]. */
  getInstFfProg(P) {
    if (P.isFallback) return null;
    if (P.instFfProg !== undefined) return P.instFfProg;
    const vs = P.vsSrc && P.fsSrc ? buildInstFfSources(P.vsSrc, this.instMaxVec4s) : null;
    if (!vs) { P.instFfProg = null; return null; }
    const rec = this.compileVariant(vs, P.fsSrc, `${P.key}|instff`, P.attrNames);
    if (rec !== undefined) { P.instFfProg = rec; if (rec) rec.refs = (rec.refs ?? 0) + 1; }
    return rec ?? null;
  }
  /** Sync standalone u_vc/u_pc on a batching variant `P_alt` from `P_orig`'s Draw-0 constant snapshot, sharing P_alt.cs. */
  syncAltConsts(P_alt, P_orig, skipR0, skipK) {
    const gl = this.gl;
    const altCs = P_alt.cs ?? (P_alt.cs = [null, null]);
    for (let slot = 0; slot < 2; slot++) {
      const origC = P_orig.cs?.[slot];
      if (!origC) continue;
      const NAMES = slot === 0 ? U_VC : U_PC;
      const l0 = P_alt.u(NAMES[0]);
      if (!l0) continue;
      const lim = Math.min(P_alt.constLim?.[slot] ?? origC.seen.length, origC.seen.length);
      if (lim <= 0) continue;
      const srcU = origC.seen;
      const srcF = origC.seenF32 ?? (origC.seenF32 = new Float32Array(srcU.buffer, srcU.byteOffset, srcU.length));
      let c = altCs[slot];
      if (!c || c.src !== origC.src || c.seen.length < lim) {
        const fullN = Math.min(P_alt.constLim?.[slot] ?? origC.src.length, origC.src.length);
        const seen = new Uint32Array(fullN);
        if (fullN > lim) seen.fill(0xffffffff, lim);
        c = altCs[slot] = { src: origC.src, srcU: origC.srcU, seen, log: null, seq: -1 };
        gl.uniform4fv(l0, srcF, 0, lim);
        seen.set(srcU.subarray(0, lim));
        continue;
      }
      c.log = null; c.seq = -1; // next syncConsts compares against updated c.seen
      const seen = c.seen;
      const sLo = slot === 0 && skipK > 0 ? skipR0 * 4 : -1;
      const sHi = slot === 0 && skipK > 0 ? (skipR0 + skipK) * 4 : -1;
      let lo = 0;
      while (lo < lim) {
        if (lo === sLo) { lo = sHi; continue; }
        if (srcU[lo] !== seen[lo]) break;
        lo++;
      }
      if (lo >= lim) continue;
      let hi = lim - 1;
      while (hi > lo) {
        if (hi >= sLo && hi < sHi) { hi = sLo - 1; continue; }
        if (srcU[hi] !== seen[hi]) break;
        hi--;
      }
      const r0 = lo >> 2, r1 = hi >> 2;
      for (let i = r0 * 4, e = r1 * 4 + 4; i < e; i++) seen[i] = srcU[i];
      const l = r0 ? P_alt.u(NAMES[r0]) : l0;
      if (l) gl.uniform4fv(l, srcF, r0 * 4, (r1 - r0 + 1) * 4);
    }
  }
  /** Sync standalone u_vc/u_pc on `P_tgt` from a deferred Draw-0 snapshot stored on `B`, sharing P_tgt.cs. */
  syncSnapConsts(P_tgt, B, skipR0, skipK) {
    const gl = this.gl;
    const altCs = P_tgt.cs ?? (P_tgt.cs = [null, null]);
    for (let slot = 0; slot < 2; slot++) {
      if (P_tgt.uboMask & (slot === 0 ? 8 : 16)) continue;
      const srcU = slot === 0 ? B.d0VcU32 : B.d0PcU32;
      const srcF = slot === 0 ? B.d0VcF32 : B.d0PcF32;
      const devSrc = slot === 0 ? B.d0VcSrc : B.d0PcSrc;
      const snapLim = slot === 0 ? B.d0VcLim : B.d0PcLim;
      if (!devSrc || snapLim <= 0) continue;
      const NAMES = slot === 0 ? U_VC : U_PC;
      const l0 = P_tgt.u(NAMES[0]);
      if (!l0) continue;
      const lim = Math.min(P_tgt.constLim?.[slot] ?? snapLim, snapLim);
      if (lim <= 0) continue;
      let c = altCs[slot];
      if (!c || c.src !== devSrc || c.seen.length < lim) {
        const fullN = Math.min(P_tgt.constLim?.[slot] ?? devSrc.length, devSrc.length);
        const seen = new Uint32Array(fullN);
        c = altCs[slot] = { src: devSrc, srcU: new Uint32Array(devSrc.buffer, devSrc.byteOffset, devSrc.length), seen, log: null, seq: -1 };
        if (fullN > lim && fullN <= srcF.length) {
          srcF.fill(0, lim, fullN);
          gl.uniform4fv(l0, srcF, 0, fullN);
        } else {
          if (fullN > lim) seen.fill(0xffffffff, lim);
          gl.uniform4fv(l0, srcF, 0, lim);
        }
        seen.set(srcU.subarray(0, lim));
        continue;
      }
      c.log = null; c.seq = -1;
      const seen = c.seen;
      const sLo = slot === 0 && skipK > 0 ? skipR0 * 4 : -1;
      const sHi = slot === 0 && skipK > 0 ? (skipR0 + skipK) * 4 : -1;
      let lo = 0;
      while (lo < lim) {
        if (lo === sLo) { lo = sHi; continue; }
        if (srcU[lo] !== seen[lo]) break;
        lo++;
      }
      if (lo >= lim) continue;
      let hi = lim - 1;
      while (hi > lo) {
        if (hi >= sLo && hi < sHi) { hi = sLo - 1; continue; }
        if (srcU[hi] !== seen[hi]) break;
        hi--;
      }
      const r0 = lo >> 2, r1 = hi >> 2;
      for (let i = r0 * 4, e = r1 * 4 + 4; i < e; i++) seen[i] = srcU[i];
      const l = r0 ? P_tgt.u(NAMES[r0]) : l0;
      if (l) gl.uniform4fv(l, srcF, r0 * 4, (r1 - r0 + 1) * 4);
    }
  }
  /** Upload a dedicated UBO by orphaning via bufferData(STREAM_DRAW) only when [start, end) actually changed. */
  uploadUboRange(u, start, end) {
    const a = u.u32, b = u.gpuU32;
    let lo = start;
    while (lo < end && a[lo] === b[lo]) lo++;
    if (lo >= end) return;
    let hi = end - 1;
    while (hi > lo && a[hi] === b[hi]) hi--;
    for (let i = lo; i <= hi; i++) b[i] = a[i];
    const gl = this.gl, gs = this.gs;
    if (gs.uboBuf !== u.buf) { gl.bindBuffer(gl.UNIFORM_BUFFER, u.buf); gs.uboBuf = u.buf; }
    gl.bufferData(gl.UNIFORM_BUFFER, u.f32, gl.STREAM_DRAW);
  }
  /** Sync shared UboGlobal (binding 0) once per actually-read value change across all programs of the GL context. */
  syncUboGlobal(P, dev, v, flip, tgt) {
    const g = this.ensureUboGlobal(), f = g.f32, bits = P.uboGlobalBits;
    if (g.dev !== dev) {
      g.dev = dev;
      g.vp = -1; g.vpo = null; g.flip = undefined; g.pk = NaN;
      g.svPs = -1; g.svAr = -1; g.svFog = -1; g.svTf = -1; g.svAmb = -1;
    }
    const useCache = !this.noStateCache;
    if (this.noStateCache) { g.gpuU32.fill(0xffffffff); g.arWord = -1; g.fcWord = -1; g.tfWord = -1; g.ambWord = -1; g.fsWord = NaN; }
    let lo = 28, hi = -1;
    const mark = (a, b) => { if (a < lo) lo = a; if (b > hi) hi = b; };
    if ((bits & 1) && (!useCache || g.vp !== dev.viewportVersion || g.vpo !== v || g.flip !== flip || g.pk !== tgt.kx)) {
      g.vp = dev.viewportVersion; g.vpo = v; g.flip = flip; g.pk = tgt.kx;
      f[0] = v.x; f[1] = v.y; f[2] = v.w; f[3] = v.h;
      f[4] = v.w ? 1 / v.w : 0; f[5] = v.h ? 1 / v.h : 0; f[6] = flip ? -1 : 1;
      const ps = this.rs(RS.POINTSIZE, 0); g.ps = ps; f[7] = (asFloat(ps) || 1) * tgt.kx;
      f[8] = v.minZ; f[9] = v.maxZ;
      mark(0, 10);
    }
    if ((bits & 1) && (!useCache || g.svPs !== dev.stateVersion)) {
      g.svPs = dev.stateVersion;
      const ps = this.rs(RS.POINTSIZE, 0);
      if (g.ps !== ps) { g.ps = ps; f[7] = (asFloat(ps) || 1) * tgt.kx; mark(7, 8); }
    }
    if ((bits & 2) && (!useCache || g.svAr !== dev.stateVersion)) {
      g.svAr = dev.stateVersion;
      const ar = this.rs(RS.ALPHAREF, 0) & 0xff;
      if (g.arWord !== ar) { g.arWord = ar; f[10] = ar / 255; f[11] = ar; mark(10, 12); }
    }
    if ((bits & 4) && (!useCache || g.svFog !== dev.stateVersion)) {
      g.svFog = dev.stateVersion;
      const fs = this.rs(RS.FOGSTART, 0), fe = this.rs(RS.FOGEND, 0), fd = this.rs(RS.FOGDENSITY, 0);
      if (g.fsWord !== fs || g.feWord !== fe || g.fdWord !== fd) { g.fsWord = fs; g.feWord = fe; g.fdWord = fd; f[12] = asFloat(fs); f[13] = asFloat(fe); f[14] = asFloat(fd); f[15] = 0; mark(12, 16); }
      const fc = this.rs(RS.FOGCOLOR, 0);
      if (g.fcWord !== fc) { g.fcWord = fc; f[16] = ((fc >> 16) & 0xff) / 255; f[17] = ((fc >> 8) & 0xff) / 255; f[18] = (fc & 0xff) / 255; f[19] = ((fc >>> 24) & 0xff) / 255; mark(16, 20); }
    }
    if ((bits & 8) && (!useCache || g.svTf !== dev.stateVersion)) {
      g.svTf = dev.stateVersion;
      const tf = this.rs(RS.TEXTUREFACTOR, 0xffffffff);
      if (g.tfWord !== tf) { g.tfWord = tf; f[20] = ((tf >> 16) & 0xff) / 255; f[21] = ((tf >> 8) & 0xff) / 255; f[22] = (tf & 0xff) / 255; f[23] = ((tf >>> 24) & 0xff) / 255; mark(20, 24); }
    }
    if ((bits & 16) && (!useCache || g.svAmb !== dev.stateVersion)) {
      g.svAmb = dev.stateVersion;
      const amb = this.rs(RS.AMBIENT, 0);
      if (g.ambWord !== amb) { g.ambWord = amb; f[24] = ((amb >> 16) & 0xff) / 255; f[25] = ((amb >> 8) & 0xff) / 255; f[26] = (amb & 0xff) / 255; f[27] = ((amb >>> 24) & 0xff) / 255; mark(24, 28); }
    }
    if (this.noStateCache) this.uploadUboRange(g, 0, 28);
    else if (hi > lo) this.uploadUboRange(g, lo, hi);
  }
  /** Sync shared UboFF (binding 1) for fixed-function vertex shaders (exact GPU transform order). */
  syncUboFF(P, info, dev, skipWorld0 = false) {
    const u = this.ensureUboFF(), f = u.f32;
    if (u.dev !== dev) {
      u.dev = dev;
      u.tv = -1; u.lv = -1; u.lViewVer = -1; u.viewVer = -1; u.projVer = -1; u.w0Skipped = false;
      u.wVer.fill(-1); u.texVer.fill(-1);
      for (let i = 0; i < u.slots.length; i++) u.slots[i].view = -1;
    }
    const useCache = !this.noStateCache;
    if (this.noStateCache) u.gpuU32.fill(0xffffffff);
    const tsv = dev.transformSlotVersion, tall = dev.transformAllVersion;
    const viewVer = Math.max(tsv.get(TS_VIEW) ?? 0, tall);
    let dirtyWorld = false, dirtyTex = false, dirtyLight = false;
    if (!useCache || u.tv !== dev.transformVersion || (u.w0Skipped && !skipWorld0)) {
      u.tv = dev.transformVersion; u.w0Skipped = skipWorld0;
      for (let i = skipWorld0 ? 1 : 0; i < 4; i++) {
        const sv = Math.max(tsv.get(TS_WORLD + i) ?? 0, tall);
        if (!useCache || u.wVer[i] !== sv) { u.wVer[i] = sv; f.set(dev.transforms.get(TS_WORLD + i) ?? IDENTITY, i << 4); dirtyWorld = true; }
      }
      if (!useCache || u.viewVer !== viewVer) { f.set(dev.transforms.get(TS_VIEW) ?? IDENTITY, 64); dirtyWorld = true; }
      const projVer = Math.max(tsv.get(TS_PROJECTION) ?? 0, tall);
      if (!useCache || u.projVer !== projVer) { u.projVer = projVer; f.set(dev.transforms.get(TS_PROJECTION) ?? IDENTITY, 80); dirtyWorld = true; }
    }
    if (P.uboTexMask) {
      for (let m = P.uboTexMask; m !== 0; m &= m - 1) {
        const i = 31 - Math.clz32(m & -m);
        const sv = Math.max(tsv.get(TS_TEXTURE0 + i) ?? 0, tall);
        if (!useCache || u.texVer[i] !== sv) { u.texVer[i] = sv; f.set(dev.transforms.get(TS_TEXTURE0 + i) ?? IDENTITY, 96 + (i << 4)); dirtyTex = true; }
      }
    }
    if (info.lighting) {
      if (!useCache || u.lv !== dev.lightVersion || u.lViewVer !== viewVer) {
        u.lv = dev.lightVersion; u.lViewVer = viewVer;
        const m = dev.material;
        if (!useCache || !sameF32(u.mat, m, 17)) {
          for (let k = 0; k < 17; k++) { u.mat[k] = m[k]; f[224 + k] = m[k]; }
          f[241] = f[242] = f[243] = 0;
          dirtyLight = true;
        }
        let n = 0;
        const view = dev.transforms.get(TS_VIEW) ?? IDENTITY;
        for (const i of this.enabledLights()) {
          const l = dev.lights.get(i); if (!l || n >= MAX_LIGHTS) continue;
          const slot = u.slots[n] ?? (u.slots[n] = { data: new Float32Array(26).fill(NaN), view: -1 });
          if (!useCache || slot.view !== viewVer || !sameF32(slot.data, l, 26)) {
            slot.view = viewVer; for (let k = 0; k < 26; k++) slot.data[k] = l[k];
            const o = 244 + n * 28;
            for (let k = 0; k < 12; k++) f[o + k] = l[1 + k];
            const px = l[13], py = l[14], pz = l[15], dx = l[16], dy = l[17], dz = l[18];
            f[o + 12] = view[0] * px + view[4] * py + view[8] * pz + view[12]; f[o + 13] = view[1] * px + view[5] * py + view[9] * pz + view[13]; f[o + 14] = view[2] * px + view[6] * py + view[10] * pz + view[14]; f[o + 15] = l[0] | 0;
            f[o + 16] = view[0] * dx + view[4] * dy + view[8] * dz; f[o + 17] = view[1] * dx + view[5] * dy + view[9] * dz; f[o + 18] = view[2] * dx + view[6] * dy + view[10] * dz; f[o + 19] = l[19];
            f[o + 20] = l[21]; f[o + 21] = l[22]; f[o + 22] = l[23]; f[o + 23] = l[20]; f[o + 24] = l[24]; f[o + 25] = l[25]; f[o + 26] = 0; f[o + 27] = 0;
            dirtyLight = true;
          }
          n++;
        }
        if (u.i32[468] !== n) { u.i32[468] = n; dirtyLight = true; }
      }
    }
    u.viewVer = viewVer;
    if (dirtyWorld || dirtyTex || dirtyLight || this.noStateCache) {
      const hi = dirtyLight || this.noStateCache ? 472 : dirtyTex ? 224 : 96;
      const lo = dirtyWorld || this.noStateCache ? 0 : dirtyTex ? 96 : 224;
      this.uploadUboRange(u, lo, hi);
    }
  }

  /** Shader optimization flags active for this device (host-only switches; enabled on real WebGL2 contexts). */
  shaderOptFlags() {
    if (!this.hasUbo || this.uniformCheck) return { pruneVary: false, shaderOpt: false, quadOpt: false, lazyTex: false };
    return {
      pruneVary: globalThis.ORTHROS_GL_PRUNE_VARY !== 0,
      shaderOpt: globalThis.ORTHROS_GL_SHADER_OPT !== 0,
      // Opt-in only: quad-uniform shortcuts rely on fine derivatives and can diverge across D3D11 GPUs with coarse derivatives.
      quadOpt: globalThis.ORTHROS_GL_QUAD_OPT === 1,
      // Opt-in only: SwiftShader's explicit-gradient textureGrad path is ~2x slower than texture()
      lazyTex: globalThis.ORTHROS_GL_LAZY_TEX === 1,
    };
  }
  // ---------------------------------------------------------------- programs
  program() {
    const dev = this.dev;
    // (the translators' switches, debug globals that may move within a session — lean shaders, the flat-color probe,
    // shared UBOs, linked shader optimizer: programs by key are dropped, those by sources kept, so switching back costs no compile)
    const zOnlyOn = this.hasUbo && globalThis.ORTHROS_GL_ZONLY !== 0 && !this.uniformCheck;
    const mode = (leanShaders() ? 1 : 0) | (globalThis.ORTHROS_GL_FLATFS ? 2 : 0) | (this.useUbo ? 4 : 0)
      | (zOnlyOn ? 8 : 0) | (this.hasUbo && globalThis.ORTHROS_GL_PRUNE_VARY !== 0 && !this.uniformCheck ? 16 : 0)
      | (this.hasUbo && globalThis.ORTHROS_GL_SHADER_OPT !== 0 && !this.uniformCheck ? 32 : 0)
      | (this.hasUbo && globalThis.ORTHROS_GL_LAZY_TEX === 1 && !this.uniformCheck ? 64 : 0)
      | (this.useUboConst ? 128 : 0)
      | (this.hasUbo && globalThis.ORTHROS_GL_QUAD_OPT === 1 && !this.uniformCheck ? 256 : 0);
    if (this.shaderMode === undefined) this.shaderMode = mode;
    if (mode !== this.shaderMode) { this.shaderMode = mode; this.programs.clear(); this.progBySig?.clear(); this.lastProgram = null; this.log(`d3d-webgl: shader mode ${mode} (lean ${mode & 1 ? 'on' : 'off'}${mode & 2 ? ', flat-color pixel shaders' : ''}${mode & 4 ? ', ubo' : ''})`); }
    const cwZero = zOnlyOn && (this.rs(RS.COLORWRITEENABLE, 0xf) & 0xf) === 0 ? 1 : 0;
    // nothing that feeds the key changed since the last draw (programVersion: the states of the key only; the
    // stages' texture objects are read from the device at bind time)
    if (this.lastProgram && this.lastProgramVersion === dev.programVersion && this.lastProgramDev === dev && this.lastProgramCwZero === cwZero) return this.lastProgram;
    // the key inputs as integers: a combination seen before (states toggled back and forth between draws) is found by
    // hash and array comparison, without building the key strings again
    const sig = this.sigBuf ?? (this.sigBuf = new Int32Array(512));
    const n = this.programSignature(sig, cwZero);
    let h = 0x811c9dc5;
    for (let i = 0; i < n; i++) h = Math.imul(h ^ sig[i], 0x01000193);
    const bySig = this.progBySig ?? (this.progBySig = new Map());
    let list = bySig.get(h), r = null;
    if (list) for (const e of list) { if (e.dev !== dev || e.n !== n) continue; let i = 0; while (i < n && e.sig[i] === sig[i]) i++; if (i === n) { r = e.info; break; } }
    if (!r) {
      r = this.programUncached(cwZero);
      if (!list) bySig.set(h, (list = []));
      list.push({ dev, n, sig: sig.slice(0, n), info: r });
    }
    this.lastProgram = r; this.lastProgramVersion = dev.programVersion; this.lastProgramDev = dev; this.lastProgramCwZero = cwZero;
    return r;
  }
  /**
   * Every input of programUncached as integers into `sig` (the same reads, defaults and stage loop; objects by
   * identity): equal signatures give the same program and draw info. Returns the length.
   */
  programSignature(sig, cwZero = 0) {
    const dev = this.dev;
    let n = 0;
    sig[n++] = (dev.api9 ? 1 : 0) | (cwZero << 1);
    if (dev.api9) { sig[n++] = this.objId(dev.vertexDecl); sig[n++] = dev.fvf | 0; sig[n++] = this.objId(dev.vsObj); }
    else { sig[n++] = dev.vertexShader | 0; sig[n++] = this.objId(dev.vertexShaders.get(dev.vertexShader)); }
    const ps = dev.api9 ? dev.psObj : dev.pixelShaders.get(dev.pixelShader);
    sig[n++] = this.objId(ps);
    for (let k = 0; k < SIG_RS.length; k += 2) sig[n++] = this.rs(SIG_RS[k], SIG_RS[k + 1]) | 0;
    if (dev.api9 && ps && dev.vsObj) {
      // both stages programmable: of the texture stages only the textures' kinds and the projected flag reach the
      // program (programUncached: the pixel shader key), not the fixed-function operations nor the lights
      for (let i = 0; i < 16; i++) {
        const texPtr = dev.textures[i], tex = texPtr ? this.comImpl(texPtr) : null;
        sig[n++] = texKindOf(tex) | (i < MAX_STAGES && (this.tss(i, TSS.TEXTURETRANSFORMFLAGS, 0) & 0x100) ? 0x100 : 0);
      }
      return n;
    }
    const nStages = ps && dev.api9 ? 16 : MAX_STAGES;
    for (let i = 0; i < nStages; i++) {
      const texPtr = dev.textures[i], tex = texPtr ? this.comImpl(texPtr) : null;
      sig[n++] = texKindOf(tex);
      const colorOp = i < MAX_STAGES ? this.tss(i, TSS.COLOROP, i === 0 ? TOP.MODULATE : TOP.DISABLE) : TOP.DISABLE;
      sig[n++] = colorOp;
      sig[n++] = this.tss(i, TSS.ALPHAOP, i === 0 ? TOP.SELECTARG1 : TOP.DISABLE);
      sig[n++] = this.tss(i, TSS.TEXCOORDINDEX, i);
      for (let k = 0; k < SIG_TSS.length; k += 2) sig[n++] = this.tss(i, SIG_TSS[k], SIG_TSS[k + 1]) | 0;
      if (!ps && colorOp === TOP.DISABLE) break;
    }
    if (this.rs(RS.LIGHTING, 1) !== 0) { // (the enabled lights' types, in index order)
      const order = this.enabledLights();
      sig[n++] = order.length;
      for (const i of order) { const l = dev.lights.get(i); sig[n++] = l ? (l[0] | 0) : -1; }
    }
    return n;
  }
  /** the enabled light indices in increasing order (sorted again only after a light change) */
  enabledLights() {
    const dev = this.dev;
    // (the enabled set changes only with programVersion — LightEnable, state resets — or as a new set: a light's or
    // the material's data moving lightVersion leaves the order alone)
    if (this.lightOrderVersion !== dev.programVersion || this.lightOrderSet !== dev.lightEnabled || this.lightOrderDev !== dev || this.noStateCache) {
      const o = this.lightOrder ??= []; o.length = 0; // (the same array: light data re-sent per object moves the version)
      for (const i of dev.lightEnabled) o.push(i);
      if (o.length > 1) o.sort(byNumber);
      this.lightOrderVersion = dev.programVersion; this.lightOrderSet = dev.lightEnabled; this.lightOrderDev = dev;
    }
    return this.lightOrder;
  }
  /** a small integer per object (program signatures compare shaders and declarations by identity) */
  objId(o) {
    if (!o) return 0;
    const ids = this.objIds ?? (this.objIds = new WeakMap());
    let id = ids.get(o);
    if (!id) ids.set(o, (id = (this.nextObjId = (this.nextObjId ?? 0) + 1)));
    return id;
  }
  programUncached(cwZero = 0) {
    const dev = this.dev;
    const L = this.currentLayout();
    const rhw = !!L.layout.rhw;
    const lighting = this.rs(RS.LIGHTING, 1) !== 0 && !rhw && !L.code;
    const fogEnable = this.rs(RS.FOGENABLE, 0) !== 0;
    const tableMode = this.rs(RS.FOGTABLEMODE, 0), vertexMode = this.rs(RS.FOGVERTEXMODE, 0);
    const fog = !fogEnable ? 0 : tableMode ? tableMode : vertexMode || rhw || L.code ? -1 : 0;
    const ps = dev.api9 ? dev.psObj : dev.pixelShaders.get(dev.pixelShader);
    const stages = [];
    const nStages = ps && dev.api9 ? 16 : MAX_STAGES;
    for (let i = 0; i < nStages; i++) {
      const info = this.stageInfo(i);
      const colorOp = i < MAX_STAGES ? this.tss(i, TSS.COLOROP, i === 0 ? TOP.MODULATE : TOP.DISABLE) : TOP.DISABLE;
      stages.push({ colorOp, colorArg1: this.tss(i, TSS.COLORARG1, 2), colorArg2: this.tss(i, TSS.COLORARG2, 1), colorArg0: this.tss(i, TSS.COLORARG0, 1), alphaOp: this.tss(i, TSS.ALPHAOP, i === 0 ? TOP.SELECTARG1 : TOP.DISABLE), alphaArg1: this.tss(i, TSS.ALPHAARG1, 2), alphaArg2: this.tss(i, TSS.ALPHAARG2, 1), alphaArg0: this.tss(i, TSS.ALPHAARG0, 1), resultTemp: this.tss(i, TSS.RESULTARG, 1) === 5, cube: info.cube, volume: info.volume, projected: (info.ttff & 0x100) !== 0, bound: info.bound, ch: info.ch, tex: info.tex, tci: info.tci, ttff: info.ttff });
      if (!ps && colorOp === TOP.DISABLE) break;
    }
    const lightTypes = [];
    if (lighting) for (const i of [...dev.lightEnabled].sort((a, b) => a - b)) { const l = dev.lights.get(i); if (l) lightTypes.push(l[0] | 0); }
    // ('f<fvf>': an FVF layout, from the code alone; 'h<handle>': a Direct3D 8 declaration without a function)
    const layoutKey = L.layout.dx9 ? 'd' + [...L.layout.streams.entries()].map(([n, s]) => n + ':' + s.attrs.map((a) => a.name + '@' + a.offset + a.type + a.comps).join(',')).join('|') : (L.shader ? 'h' : 'f') + (dev.api9 ? dev.fvf : dev.vertexShader);
    const vsKey = L.code ? `vs${L.dx9 ? 9 : 8}:${L.shader.handle}:${layoutKey}` : `ff:${layoutKey}:${lighting ? 1 : 0}:${lightTypes.join(',')}:${this.rs(RS.COLORVERTEX, 1)}:${this.rs(RS.DIFFUSEMATERIALSOURCE, 1)}:${this.rs(RS.SPECULARMATERIALSOURCE, 2)}:${this.rs(RS.AMBIENTMATERIALSOURCE, 0)}:${this.rs(RS.EMISSIVEMATERIALSOURCE, 0)}:${this.rs(RS.SPECULARENABLE, 0)}:${this.rs(RS.LOCALVIEWER, 1)}:${this.rs(RS.NORMALIZENORMALS, 0)}:${fog === -1 ? vertexMode : 0}:${this.rs(RS.RANGEFOGENABLE, 0)}:${stages.map((s) => `${s.tci}/${s.ttff}`).join(',')}:${this.rs(RS.VERTEXBLEND, 0)}`;
    const alphaTest = this.rs(RS.ALPHATESTENABLE, 0) ? this.rs(RS.ALPHAFUNC, 8) : 0; // applies after pixel shaders too
    // (a stage's texture of 1 or 2 channels: their number after its kind letter, a 13th field of a fixed-function stage)
    const fsKey = ps ? `ps${dev.api9 ? 9 : 8}:${ps.handle}:${stages.map((s) => (s.cube ? 'c' : s.volume ? 'v' : s.projected ? 'p' : 't') + (s.ch < 4 ? s.ch : '')).join('')}:${fog}:${alphaTest}` : `ff:${stages.map((s) => `${s.colorOp},${s.colorArg1},${s.colorArg2},${s.colorArg0},${s.alphaOp},${s.alphaArg1},${s.alphaArg2},${s.alphaArg0},${s.resultTemp ? 1 : 0},${s.cube ? 1 : 0},${s.projected ? 1 : 0},${s.bound ? 1 : 0}${s.ch < 4 ? ',' + s.ch : ''}`).join(';')}:${alphaTest}:${this.rs(RS.SPECULARENABLE, 0)}:${fog}`;
    // D3DSHADE_FLAT: the colors of a triangle's first vertex (flat varyings; the first-vertex convention is set once)
    const flat = this.rs(RS.SHADEMODE, 2) === 1;
    const key = vsKey + '|' + fsKey + (flat ? '|flat' : '') + (cwZero && !alphaTest ? '|z0' : '');
    let p = this.programs.get(key);
    if (p) return { p, L, stages, lighting, fog, lightTypes, ps };
    let vsSrc, attrNames, bgra = null;
    // (fixed function over an FVF layout: the sources from the key, as a later session regenerates a learned program)
    const baseKey = cwZero && !alphaTest ? vsKey + '|' + fsKey + (flat ? '|flat' : '') : key;
    const ff = !L.code && !ps && !L.shader && !L.layout.dx9 ? ffProgramFromKey(baseKey) : null;
    if (ff) {
      vsSrc = ff.vs; attrNames = ff.attrs;
    } else if (L.code && L.dx9) {
      // (the D3DCOLOR inputs, named as attrSpecs binds them: a declaration's streams, or an FVF's attributes)
      const all = L.layout.streams ? [...L.layout.streams.values()].flatMap((s) => s.attrs) : L.layout.attrs ?? [];
      const sem = this.pc ? (this.pc.semKinds ??= new Map()) : null; // (the kinds seen per semantic: predicted programs' guesses, predictPrograms)
      if (sem) for (const a of all) sem.set(a.sem ?? FVF_SEM[a.name] ?? a.name, a.type === 'color');
      bgra = new Set(all.filter((a) => a.type === 'color').map((a) => a.sem ?? FVF_SEM[a.name] ?? a.name));
      ({ vs: vsSrc, attrs: attrNames } = vertexShader9(L.code, bgra));
    }
    else if (L.code) { vsSrc = translateVertexShader(L.code, L.layout); attrNames = [...new Set([...L.layout.streams.values()].flatMap((s) => s.attrs.map((a) => 'a_v' + a.reg)))]; }
    else {
      vsSrc = ffVertexShader({ layout: L.layout, lighting, lights: lightTypes, colorVertex: this.rs(RS.COLORVERTEX, 1) !== 0, diffuseSrc: this.rs(RS.DIFFUSEMATERIALSOURCE, 1), specularSrc: this.rs(RS.SPECULARMATERIALSOURCE, 2), ambientSrc: this.rs(RS.AMBIENTMATERIALSOURCE, 0), emissiveSrc: this.rs(RS.EMISSIVEMATERIALSOURCE, 0), specularEnable: this.rs(RS.SPECULARENABLE, 0) !== 0, localViewer: this.rs(RS.LOCALVIEWER, 1) !== 0, normalize: this.rs(RS.NORMALIZENORMALS, 0) !== 0, fogVertex: fog === -1 && !rhw ? vertexMode : 0, rangeFog: this.rs(RS.RANGEFOGENABLE, 0) !== 0, stages, rhw, blend: this.rs(RS.VERTEXBLEND, 0) ? (L.layout.blend || 1) + 1 : 0, pointSize: true });
      attrNames = L.layout.attrs.map((a) => 'a_' + a.name);
    }
    const env = { cube: stages.map((s) => s.cube), volume: stages.map((s) => s.volume), projected: stages.map((s) => s.projected), ch: stages.map((s) => s.ch), fog, alphaTest };
    let fsSrc = ff ? ff.fs : ps ? (dev.api9 ? translatePixelShader9(ps.code, env).glsl : translatePixelShader(ps.code, env)) : ffFragmentShader({ stages, alphaTest, specular: this.rs(RS.SPECULARENABLE, 0) !== 0, fog });
    if (flat && !ff) ({ vs: vsSrc, fs: fsSrc } = flatVaryings(vsSrc, fsSrc)); // (ffProgramFromKey: done)
    if (L.code || ps) this.noteUnsupported(vsSrc, fsSrc, dev.api9 ? 9 : 8);
    const rawVs = vsSrc, rawFs = fsSrc;
    let zOnlyUsed = false;
    // (measurement, dbg ORTHROS_GL_FLATFS=1: every pixel shader replaced by a constant color — what the pixels' shading,
    // texture sampling and interpolation cost a software rasterizer, against depth tests, blending and vertex work)
    if (globalThis.ORTHROS_GL_FLATFS) fsSrc = '#version 300 es\nprecision highp float;\nout vec4 fragColor;\nvoid main() { fragColor = vec4(0.5, 0.5, 0.5, 1.0); }';
    else if (cwZero && !alphaTest && canUseZOnlyFs(fsSrc)) { fsSrc = ZONLY_FS; zOnlyUsed = true; }
    if (this.useUbo) ({ vs: vsSrc, fs: fsSrc } = applyUboBlocks(vsSrc, fsSrc, this.useUboConst));
    if (!globalThis.ORTHROS_GL_FLATFS) ({ vs: vsSrc, fs: fsSrc } = optimizeProgramSources(vsSrc, fsSrc, this.shaderOptFlags()));
    const fallback = !globalThis.ORTHROS_GL_FLATFS && (vsSrc !== rawVs || fsSrc !== rawFs) ? { vs: rawVs, fs: rawFs } : null;
    // the same sources as a program built for another key (another shader object with the same code, a state the
    // key records but these sources ignore): that program, without a new compile and link
    const srcKey = programSourceKey(vsSrc, fsSrc, attrNames);
    p = this.programsBySrc.get(srcKey);
    let built = false; // (at this draw: neither shared nor compiled ahead)
    if (p) this.stats.programsShared = (this.stats.programsShared ?? 0) + 1;
    else {
      // (a Direct3D 9 shader program's inputs, learned with it: later translators rebuild it from them, recipeSources)
      const recipe = L.code && L.dx9 && ps && dev.api9 && bgra && !globalThis.ORTHROS_GL_FLATFS ? () => ({ vs: codeToText(L.code), ps: codeToText(ps.code), c: [...bgra].join(','), e: stageEnv(stages), fog, at: alphaTest, f: flat ? 1 : 0, ...(zOnlyUsed ? { z: 1 } : {}) }) : null;
      p = this.takePrewarmed(srcKey, key, vsSrc, fsSrc, attrNames, recipe, fallback) ?? ((built = true), this.compile(vsSrc, fsSrc, key, attrNames, recipe, fallback));
      p.srcKey = srcKey; p.shaders = new Set(); // (the shader objects of its keys: dropProgramsOf)
      this.programsBySrc.set(srcKey, p);
    }
    if (L.shader) p.shaders.add(L.shader);
    if (ps) p.shaders.add(ps);
    if (this.programs.size < 8) this.log(`d3d-webgl: program ${this.programs.size} key=${key.slice(0, 120)} attrs=${attrNames.join(',')}`);
    if (this.dumpShaders && this.programs.size < 64) this.log(`d3d-webgl: program ${this.programs.size} key=${key}${L.code ? `\nD3D VS\n${disasmShader9(L.code)}` : ''}${ps ? `\nD3D PS\n${disasmShader9(ps.code)}` : ''}\nGLSL VS\n${vsSrc}\nGLSL FS\n${fsSrc}`);
    this.programs.set(key, p);
    if (this.pc && dev.api9 && ps) this.notePredictable(L, ps, stages, built, fog, alphaTest);
    return { p, L, stages, lighting, fog, lightTypes, ps };
  }
  /**
   * A new program key of a Direct3D 9 pixel shader: the kinds of the textures its stages had (counted per stage: the
   * guesses of predicted programs, predictedSources) and, once predictions are registered (pc.fx), its shaders marked
   * drawn — the pairs a large pass can make of drawn shaders are predicted then (predictPrograms).
   */
  notePredictable(L, ps, stages, built, fog, alphaTest) {
    const pc = this.pc, k = pc.stageCh ??= Array.from({ length: 16 }, () => [0, 0, 0, 0, 0]);
    for (let i = 0; i < stages.length && i < 16; i++) if (stages[i].bound) k[i][stages[i].ch]++;
    if (!pc.fx || !L.code || !L.dx9) return;
    // (a program built at this draw: why no prediction had it — stats.predictMiss: its shaders named by no pass ('none'),
    // a pair no pass predicted ('pair'), predicted in this frame — a pass's first draw — ('first') or earlier but not
    // started yet ('late'), predicted with other sources ('guess'))
    if (built) {
      const P = pc.fx, v = P.codes.get(codeKeyOf(P, L.code)), p = P.codes.get(codeKeyOf(P, ps.code)), m = this.stats.predictMiss ??= { none: 0, pair: 0, first: 0, late: 0, guess: 0 };
      const q = v && p ? P.queue.find((x) => x.v === v && x.p === p && x.fog === fog && x.at === alphaTest) : null;
      if (!v || !p) m.none++;
      else if (!P.seen.has(`${v.id}:${p.id}:${fog}:${alphaTest}`)) m.pair++;
      else if (q) { if (q.step === P.steps) m.first++; else m.late++; }
      else m.guess++;
    }
    predictDrawn(pc.fx, L.code, ps.code);
  }
  /**
   * Shader instructions the translators left out (their `// unsupported vs|ps op N` lines: d3d8-shaders.js,
   * d3d9-shaders.js), at a new program key: counted in stats.unsupportedOps ('ps9 texm3x2depth': the programs that met
   * it), warned once each — compatibility telemetry (core/compat-stats.js).
   */
  noteUnsupported(vsSrc, fsSrc, sm) {
    if (!vsSrc.includes('// unsupported') && !fsSrc.includes('// unsupported')) return;
    const seen = new Set();
    for (const m of `${vsSrc}\n${fsSrc}`.matchAll(/\/\/ unsupported (vs|ps) op (\d+)/g)) {
      const op = +m[2], k = `${m[1]}${sm} ${OPN[op] ?? 'op' + op}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const u = this.stats.unsupportedOps ??= {};
      if (!u[k]) this.log(`d3d-webgl: warning: shader instruction ${k} (opcode ${op}) not translated, left out of the program`);
      u[k] = (u[k] ?? 0) + 1;
    }
  }
  /**
   * Build a program at its first draw. The build is learned (programCache.learned: the key and sources, sent to the
   * server by the worker) so that later sessions compile it in the background before it is needed (prewarmStep).
   */
  compile(vsSrc, fsSrc, key, attrNames, recipe = null, fallback = null) {
    const async = this.asyncBuildMs();
    if (async) return this.buildAsync(this.startProgram(vsSrc, fsSrc, attrNames), key, attrNames, vsSrc, fsSrc, async, true, recipe, fallback);
    const ap = acct.enter(ACCT.prog), t0 = acct.stamp();
    let p; try { p = this.finishProgram(this.startProgram(vsSrc, fsSrc, attrNames), key, attrNames, vsSrc, fsSrc); } finally { acct.leave(ap); }
    this.stats.programs++;
    { const ms = performance.now() - t0; this.stats.programMs = (this.stats.programMs ?? 0) + ms; this.stats.programMaxMs = Math.max(this.stats.programMaxMs ?? 0, ms); // (report: GL program builds, the frame hitches of first uses)
      if (ms > 100 && (this.slowProgramLogs = (this.slowProgramLogs ?? 0) + 1) <= 10) this.log(`d3d-webgl: program built in ${ms.toFixed(0)} ms: VS ${vsSrc.length} chars, FS ${fsSrc.length} chars, key ${key.slice(0, 160)}`); }
    if (p.failed && fallback) return this.compileFallback(fallback, key, attrNames);
    const pc = this.pc;
    if (pc && !p.failed && pc.learned.length < 4096) pc.learned.push({ key, vs: vsSrc, fs: fsSrc, attrs: attrNames, t: Math.round(performance.now() - pc.t0), r: recipe?.() }); // (not a program GL refused: no later session builds it ahead)
    return p;
  }
  /** Safety net: when an optimized/UBO program fails to compile or link, rebuild the plain unoptimized sources so no draw is ever skipped. */
  compileFallback(fallback, key, attrNames) {
    this.stats.optFallbacks = (this.stats.optFallbacks ?? 0) + 1;
    if (this.stats.gpu) this.stats.gpu.optFallbacks = this.stats.optFallbacks;
    this.log(`d3d-webgl: optimized program failed, falling back to unoptimized sources (key ${String(key).slice(0, 160)})`);
    const ap = acct.enter(ACCT.prog), t0 = acct.stamp();
    let p; try { p = this.finishProgram(this.startProgram(fallback.vs, fallback.fs, attrNames), key, attrNames, fallback.vs, fallback.fs); } finally { acct.leave(ap); }
    p.isFallback = true;
    p.ffCanInst = false;
    this.stats.programs++;
    const ms = performance.now() - t0;
    this.stats.programMs = (this.stats.programMs ?? 0) + ms;
    this.stats.programMaxMs = Math.max(this.stats.programMaxMs ?? 0, ms);
    return p;
  }
  /** Compile and link a program without waiting for the result (no status query: the GPU process works meanwhile). */
  startProgram(vsSrc, fsSrc, attrNames) { return startProgram(this.gl, vsSrc, fsSrc, attrNames); }
  /** The program record of a started build (resolveProgram), the GL state cache told of its useProgram (a linked one only). */
  finishProgram(h, key, attrNames, vsSrc, fsSrc) {
    const r = resolveProgram(this.gl, h, key, attrNames, vsSrc, fsSrc, this.log);
    if (!r.ok) this.noteGlError(0);
    else this.gs.prog = h.prog;
    return r.rec;
  }
  /**
   * A draw whose program GL refused to link (resolveProgram: `failed`) is not issued — GL would run the program left in
   * use, or refuse the draw: counted (stats.failedDraws), logged at the first such draw of each program (10 at most).
   */
  skipFailed(P) {
    this.stats.failedDraws = (this.stats.failedDraws ?? 0) + 1;
    if (P.failLogged) return;
    P.failLogged = true;
    if ((this.failedProgramLogs = (this.failedProgramLogs ?? 0) + 1) <= 10) this.log(`d3d-webgl: draws with a program GL did not link are skipped (key ${String(P.key).slice(0, 160)})`);
  }
  /**
   * dbg ORTHROS_GL_ASYNC_PROGRAMS=<ms> (off by default: frames then lack what those draws draw): a draw whose program the
   * GPU process is still building is not issued — for at most <ms> ms from its first draw, after which the draw waits
   * for the build as it does without the switch — instead of the whole frame waiting (ANGLE over Direct3D 11: 100-270 ms
   * per program). With KHR_parallel_shader_compile only (without it the build stops the GPU process anyway). 0: off.
   */
  asyncBuildMs() { const v = Number(globalThis.ORTHROS_GL_ASYNC_PROGRAMS); return v > 0 && (this.parallelExt ??= this.gl.getExtension('KHR_parallel_shader_compile') ?? false) ? Math.min(v, 5000) : 0; }
  /** has the GPU process finished this started build? (COMPLETION_STATUS_KHR: a query that does not wait) */
  buildDone(prog) { return !!this.gl.getProgramParameter(prog, this.parallelExt.COMPLETION_STATUS_KHR); }
  /** A program record whose build its draws do not wait for (asyncBuildMs; `learn`: built for a draw, learned once resolved, with its recipe). */
  buildAsync(h, key, attrNames, vsSrc, fsSrc, ms, learn, recipe = null, fallback = null) {
    this.stats.programsAsync = (this.stats.programsAsync ?? 0) + 1;
    return { prog: h.prog, u: () => null, attrNames, key, locs: Object.create(null), failed: false, building: { h, t0: performance.now(), ms, vsSrc, fsSrc, learn, recipe, fallback, polled: -1 } };
  }
  /**
   * A draw whose program GL refused, or is still building (asyncBuildMs): false when it is not issued — refused, or
   * building within its bound (polled once per frame); a build done, or past its bound, resolved then (resolveProgram:
   * the wait for a build not done yet, timed as a build at a draw).
   */
  drawable(P) {
    const b = P.building;
    if (!b) { this.skipFailed(P); return false; }
    if (performance.now() - b.t0 < b.ms && (b.polled === this.frame || ((b.polled = this.frame), !this.buildDone(b.h.prog)))) { this.stats.buildingDraws = (this.stats.buildingDraws ?? 0) + 1; return false; }
    const ap = acct.enter(ACCT.prog), t0 = acct.stamp();
    let r; try { r = resolveProgram(this.gl, b.h, P.key, P.attrNames, b.vsSrc, b.fsSrc, this.log); } finally { acct.leave(ap); }
    if (!r.ok) this.noteGlError(0); else this.gs.prog = b.h.prog;
    Object.assign(P, r.rec); P.building = null;
    const ms = acct.stamp() - t0, pc = this.pc;
    if (!b.learn) this.stats.prewarmTakeMs = (this.stats.prewarmTakeMs ?? 0) + ms; // (a learned or predicted one, as takePrewarmed times it)
    else { this.stats.programs++; this.stats.programMs = (this.stats.programMs ?? 0) + ms; this.stats.programMaxMs = Math.max(this.stats.programMaxMs ?? 0, ms); }
    if (P.failed && b.fallback) Object.assign(P, this.compileFallback(b.fallback, P.key, P.attrNames));
    else if (b.learn && pc && !P.failed && pc.learned.length < 4096) pc.learned.push({ key: P.key, vs: b.vsSrc, fs: b.fsSrc, attrs: P.attrNames, t: Math.round(performance.now() - pc.t0), r: b.recipe?.() });
    if (P.failed) { this.skipFailed(P); return false; }
    return true;
  }
  /** Learned programs started at a present (prewarmPrograms): a few per frame. */
  prewarmStep() { const ap = acct.enter(ACCT.prog); try { prewarmPrograms(this.gl, this.pc, this.programsBySrc); } finally { acct.leave(ap); } }
  /**
   * The prewarmed build of these sources (taken out of the cache), or null. Its use is reported to the server
   * (programCache.used: the server keeps the programs sessions still use). Programs learned from sources an older
   * translator produced are never taken (no draw builds those sources any more) and age out of the server's list.
   */
  takePrewarmed(srcKey, key, vsSrc, fsSrc, attrNames, recipe = null, fallback = null) {
    const pc = this.pc, e = pc?.ready.get(srcKey);
    if (!e) return null;
    pc.ready.delete(srcKey);
    // (resolved ahead, when the GPU process had caught up: no query at all; else the link status query waits for a
    // build the GPU process has not finished, and for the commands queued before it: timed apart from full builds)
    let p;
    if (e.rec) { p = e.rec; p.key = key; if (e.ok) pc.resolvedHits = (pc.resolvedHits ?? 0) + 1; else this.noteGlError(0); }
    else if (this.asyncBuildMs() && !this.buildDone(e.prog)) { pc.pending--; p = this.buildAsync(e, key, attrNames, vsSrc, fsSrc, this.asyncBuildMs(), false, null, fallback); }
    else {
      pc.pending--;
      const ap = acct.enter(ACCT.prog), t0 = acct.stamp();
      try { p = this.finishProgram(e, key, attrNames, vsSrc, fsSrc); } finally { acct.leave(ap); }
      this.stats.prewarmTakeMs = (this.stats.prewarmTakeMs ?? 0) + acct.stamp() - t0;
    }
    // (a program GL refused — fall back to unoptimized sources if available, and do not report the refused build as used)
    if (p.failed) return fallback ? this.compileFallback(fallback, key, attrNames) : p;
    // (a predicted one, which no earlier session built: learned as a program built at a draw — the server lists it to the
    // next sessions, compiled before the device exists — not reported as used)
    if (e.predicted) { pc.predictHits = (pc.predictHits ?? 0) + 1; if (pc.learned.length < 4096) pc.learned.push({ key, vs: vsSrc, fs: fsSrc, attrs: attrNames, t: Math.round(performance.now() - pc.t0), r: recipe?.() }); return p; }
    pc.hits++;
    if (pc.used && pc.used.length < 4096) pc.used.push(e.id ?? programSourceId(vsSrc, fsSrc, attrNames));
    // (a learned shader program listed without its recipe — learned before recipes —: sent again with it, once, so that
    // later translators rebuild it)
    if (!e.r && recipe && pc.learned.length < 4096) pc.learned.push({ key, vs: vsSrc, fs: fsSrc, attrs: attrNames, t: Math.round(performance.now() - pc.t0), r: recipe() });
    return p;
  }

  /**
   * Programs predicted before their first draw. A D3DX effect's pass names the vertex and pixel shaders it may set (an
   * array selector: every element it may pick) and the alpha test and fog states its draws will have (d3dx9-effect.js
   * predictPass, at the pass's first application): `hint` { vs, ps: shader codes, at, af, fog, table: ALPHATESTENABLE
   * (0 / 1), ALPHAFUNC, FOGENABLE (0 / 1), FOGTABLEMODE }.
   * A pass of a few pairs (PREDICT_ALL) has them all predicted; a larger one (a pixel shader per lighting case, a vertex
   * shader per skinning case: up to 18 x 288) the pairs of the shaders drawn so far — each shader the session draws
   * completes the pairs it makes with the other side's drawn ones (predictDrawn). A pair's program is guessed as a draw
   * would build it (predictedSources). A wrong guess costs a build in the GPU process's background threads, never a
   * frame: a draw finds its program by its exact sources (programsBySrc, pc.ready). Only with
   * KHR_parallel_shader_compile (without it a build stops the GPU process); dbg ORTHROS_GL_PREDICT=0 turns it off.
   */
  predictPrograms(hint) {
    const pc = this.pc;
    if (!pc?.parallel || globalThis.ORTHROS_GL_PREDICT === 0 || !hint?.vs?.length || !hint.ps?.length) return;
    const P = pc.fx ??= predictState(pc);
    if (P.passes >= PREDICT_PASSES) return;
    P.passes++;
    // (the pixel shader's fog and alpha test values as programUncached has them with a vertex shader: table fog, else vertex fog)
    const pass = { vs: [], ps: [], fog: hint.fog ? hint.table || -1 : 0, at: hint.at ? hint.af : 0, all: hint.vs.length * hint.ps.length <= PREDICT_ALL };
    for (const [list, codes] of [[pass.vs, hint.vs], [pass.ps, hint.ps]]) for (const c of codes) { const r = codeRecord(P, c); if (!list.includes(r)) { list.push(r); r.passes.push(pass); } }
    for (const v of pass.vs) for (const p of pass.ps) if (pass.all || (v.drawn && p.drawn)) predictPair(pc, P, v, p, pass);
  }
  /** Predicted programs started at a present (beside the learned ones, prewarmStep): a few at once, see predictStart. */
  predictStep() { const P = this.pc?.fx; if (!P) return; P.steps++; if (P.queue.length || P.live.length) predictStart(this, this.pc, P); }
  /**
   * The sources a draw would build for a predicted pair (predictPrograms): the vertex shader's D3DCOLOR inputs the
   * semantics this session's layouts gave as D3DCOLOR (pc.semKinds; a semantic not seen yet: colors and blend indices),
   * each stage's texture channels the most frequent ones at that stage in this session's draws (pc.stageCh), not flat.
   */
  predictedSources(q) {
    const pc = this.pc, v = q.v;
    if (!v.src) {
      const inputs = translateVertexShader9(v.code, null).inputs, sem = pc.semKinds;
      const bgra = new Set(); for (const n of inputs.values()) if (sem?.get(n) ?? /^s(?:10|2)_/.test(n)) bgra.add(n);
      v.src = vertexShader9(v.code, bgra);
    }
    const k = pc.stageCh, ch = new Array(16), no = new Array(16).fill(false);
    for (let i = 0; i < 16; i++) { const c = k?.[i]; ch[i] = !c ? 4 : c[1] > c[4] && c[1] >= c[2] ? 1 : c[2] > c[4] ? 2 : 4; }
    const s = sources9(v.src, q.p.code, { cube: no, volume: no, projected: no, ch, fog: q.fog, alphaTest: q.at }, false);
    if (this.useUbo) { const u = applyUboBlocks(s.vs, s.fs, this.useUboConst); s.vs = u.vs; s.fs = u.fs; }
    { const o = optimizeProgramSources(s.vs, s.fs, this.shaderOptFlags()); s.vs = o.vs; s.fs = o.fs; }
    return s;
  }

  /**
   * Float constant registers into a program's uniform array: compared with the copy this program last received
   * (per program: GL keeps uniform values per program), the changed span uploaded. `slot` 0 vertex, 1 pixel.
   */
  syncConsts(P, slot, src, NAMES, skipR0 = -1, skipK = 0) {
    const U = P.u, l0 = U(NAMES[0]);
    if (!l0) return;
    const cs = P.cs ?? (P.cs = [null, null]);
    let c = cs[slot];
    const g = this.cLog[slot];
    const lim = P.constLim?.[slot] ?? src.length;
    const n = lim < src.length ? lim : src.length;
    if (!c || c.src !== src) { // (first use, or the device's arrays replaced): upload only the program's active range
      c = cs[slot] = { src, srcU: new Uint32Array(src.buffer, src.byteOffset, src.length), seen: new Uint32Array(n), log: g, seq: g.seq };
      if (n < src.length) this.gl.uniform4fv(l0, src, 0, n); else this.gl.uniform4fv(l0, src);
      c.seen.set(c.srcU.subarray(0, n));
      return;
    }
    const a = c.srcU, b = c.seen;
    // only the elements written since this program's last sync can differ (the constant write log, see constTouched;
    // a log that wrapped since, or another device's: everything compared)
    let lo = 0, end = n;
    if (c.log === g && g.seq - c.seq <= CLOG_N && !this.noStateCache) {
      if (g.seq === c.seq) { if (apiOpt.glCheck) this.checkConsts(P, slot, src); return; }
      let L = n, H = 0;
      for (let q = c.seq; q < g.seq; q++) { const i = q & (CLOG_N - 1), x = g.lo[i], y = g.hi[i]; if (x < L) L = x; if (y > H) H = y; }
      lo = L; end = H < n ? H : n;
    }
    c.log = g; c.seq = g.seq;
    if (slot === 0 && skipK > 0) {
      const sLo = skipR0 << 2, sHi = (skipR0 + skipK) << 2;
      if (lo >= sLo && end <= sHi) return;
    }
    while (lo < end && a[lo] === b[lo]) lo++;
    if (lo >= end) { if (apiOpt.glCheck) this.checkConsts(P, slot, src); return; }
    let hi = end - 1; while (a[hi] === b[hi]) hi--;
    const r0 = lo >> 2, r1 = hi >> 2;
    for (let i = r0 * 4, e = r1 * 4 + 4; i < e; i++) b[i] = a[i];
    const l = r0 ? U(NAMES[r0]) : l0; // (null: registers past the ones the program uses)
    if (l) this.gl.uniform4fv(l, src, r0 * 4, (r1 - r0 + 1) * 4);
    if (apiOpt.glCheck) this.checkConsts(P, slot, src);
  }
  /**
   * A constant write of the device (`k`: CONST_FIELDS order — 0 vertex floats, 1 pixel floats, elements [lo, hi)):
   * every writer of the float arrays reports here (the Direct3D layer's Set*ShaderConstant* handlers and effect
   * writes, the render worker's replayed CONST records), so syncConsts compares only what was written.
   */
  constTouched(k, lo, hi) {
    if (k > 1) return;
    const g = this.cLog[k], i = g.seq & (CLOG_N - 1);
    g.lo[i] = lo; g.hi[i] = hi; g.seq++;
    if (hi > this.cMax[k]) this.cMax[k] = (hi + 3) & ~3;
  }
  /** Active touched float length for stage `slot` (0 vs, 1 ps), bounded by `lim`. */
  constHi(slot, src, lim) {
    if (this.cMaxSrc[slot] !== src) {
      this.cMaxSrc[slot] = src;
      let hi = src.length;
      while (hi > 0 && src[hi - 1] === 0) hi--;
      const aligned = (hi + 3) & ~3;
      if (aligned > this.cMax[slot]) this.cMax[slot] = aligned;
    }
    return Math.min(lim, this.cMax[slot], src.length);
  }
  /** A transform slot to program uniform `l`, when its version moved since this program last received it (`seen`). */
  uploadTransform(seen, slot, l, tsv, tall) {
    if (!l) return;
    const sv = Math.max(tsv.get(slot) ?? 0, tall);
    if (seen.get(slot) !== sv) { seen.set(slot, sv); this.gl.uniformMatrix4fv(l, false, this.dev.transforms.get(slot) ?? IDENTITY); }
  }

  // ---------------------------------------------------------------- state application
  /** the draw's state applied to GL; `type`, `count`, `ib`: what the frame's command signature takes of the draw (sigDraw) */
  applyState(P, info, type = 0, count = 0, ib = -1, skipVcR0 = -1, skipVcK = 0, skipFfW0 = false, deferProg = false) {
    const gl = this.gl, dev = this.dev;
    const tgt = this.bindTarget(), { h, flip } = tgt;
    if (tgt.fl) { tgt.shadowFrame = this.frame; tgt.shadowRendered = 1; }
    this.syncDepth(tgt, false, this.rs(RS.ZENABLE, 1) !== 0 || this.rs(RS.STENCILENABLE, 0) !== 0);
    if (this.sigOn) { this.sigDraw(P, info, type, count, ib); if (this.dprobe !== null) this.dprobe.state(this, P, info, tgt); } // (the frame's signature, for the flicker probe: sigMix; the draw probe's values, before the cached ones are compared)
    const v = dev.viewport, gs = this.gs;
    // (a scaled target: the viewport and scissor rectangles in its GL storage — render-scale.js; the u_viewport uniform
    // stays in Direct3D pixels, so pre-transformed vertices land at the same place of the picture)
    let vx = v.x, vy = flip ? v.y : h - v.y - v.h, vw = v.w, vh = v.h;
    if (tgt.scaled) { const r = glRect(v.x, v.y, v.x + v.w, v.y + v.h, tgt.dh, flip, tgt.kx, tgt.ky, this.tmpRect); vx = r[0]; vy = r[1]; vw = r[2]; vh = r[3]; }
    if (gs.vpx !== vx || gs.vpy !== vy || gs.vpw !== vw || gs.vph !== vh) { gl.viewport(vx, vy, vw, vh); gs.vpx = vx; gs.vpy = vy; gs.vpw = vw; gs.vph = vh; }
    if (gs.dzn !== v.minZ || gs.dzf !== v.maxZ) { gl.depthRange(v.minZ, v.maxZ); gs.dzn = v.minZ; gs.dzf = v.maxZ; }
    if (dev.api9 && this.rs(RS9.SCISSORTESTENABLE, 0) && dev.scissor) {
      const sc = dev.scissor;
      let sx = sc.l, sy = flip ? sc.t : h - sc.b, sw = Math.max(0, sc.r - sc.l), sh = Math.max(0, sc.b - sc.t);
      if (tgt.scaled) { const r = glRect(sc.l, sc.t, sc.r, sc.b, tgt.dh, flip, tgt.kx, tgt.ky, this.tmpRect); sx = r[0]; sy = r[1]; sw = Math.max(0, r[2]); sh = Math.max(0, r[3]); }
      this.glEnable(gl.SCISSOR_TEST, true);
      if (gs.scx !== sx || gs.scy !== sy || gs.scw !== sw || gs.sch !== sh) { gl.scissor(sx, sy, sw, sh); gs.scx = sx; gs.scy = sy; gs.scw = sw; gs.sch = sh; }
    } else this.glEnable(gl.SCISSOR_TEST, false);
    if (!deferProg && gs.prog !== P.prog) { gl.useProgram(P.prog); gs.prog = P.prog; }
    // (dbg:ORTHROS_GL_NOCACHE=1, measurement and A/B: the program's uniform caches dropped — every uniform sent again at
    // every draw, whatever GL is believed to hold)
    if (this.noStateCache) { P.v = undefined; P.cs = null; P.ibU = undefined; }
    const U = P.u;
    const pv = P.v ?? (P.v = { flip: undefined, t: -1, vp: -1, vpo: null, l: -1, lt: -1, ls: -1, s: -1, c: -1, pk: 1 });
    if (this.capturing) this.captureDraw(P, info, v, flip);
    const uboMask = P.uboMask | 0;
    if (uboMask & 1) {
      this.syncUboGlobal(P, dev, v, flip, tgt);
      if (this.dprobe !== null) P.tfSent = this.rs(RS.TEXTUREFACTOR, 0xffffffff);
    }
    if (uboMask & 2) this.syncUboFF(P, info, dev, skipFfW0);
    if (uboMask & 8) this.syncUboConst(0, dev.vsConst, skipVcR0, skipVcK);
    if (uboMask & 16) this.syncUboConst(1, dev.psConst, -1, 0);
    if (!(uboMask & 1)) {
      if (pv.pk !== tgt.kx) { pv.pk = tgt.kx; pv.s = -1; } // (the point size follows the target's scale: render states compared again)
      if (pv.flip !== flip) { pv.flip = flip; if (U('u_flipY')) gl.uniform1f(U('u_flipY'), flip ? -1 : 1); }
    }
    // uniform groups, uploaded only when their source changed since this program last saw it
    // transforms: a slot is re-uploaded to this program only when its own version moved (one SetTransform per draw
    // must not re-send the view, projection and texture matrices: at 12 k draws/s that was the top GL cost)
    const tsv = dev.transformSlotVersion, tall = dev.transformAllVersion;
    if (!(uboMask & 2) && pv.t !== dev.transformVersion) {
      pv.t = dev.transformVersion;
      const seen = pv.ts ?? (pv.ts = new Map());
      // (the matrices this program has a uniform for — none for most shader programs: looked up once per program)
      const xu = P.xfU ??= transformUniforms(U);
      for (let i = 0; i < xu.length; i += 2) this.uploadTransform(seen, xu[i], xu[i + 1], tsv, tall);
    }
    // (the viewport by its object as well: SetRenderTarget replaces it with the target's whole surface without moving
    // viewportVersion — a program drawing into the new target kept the previous viewport's size, which maps pre-
    // transformed vertices and the half-pixel offset; every writer of dev.viewport replaces the object, the render
    // worker's mirror too)
    if (!(uboMask & 1) && (pv.vp !== dev.viewportVersion || pv.vpo !== v)) {
      pv.vp = dev.viewportVersion; pv.vpo = v;
      if (U('u_viewport')) gl.uniform4f(U('u_viewport'), v.x, v.y, v.w, v.h);
      if (U('u_depthRange')) gl.uniform2f(U('u_depthRange'), v.minZ, v.maxZ);
    }
    // lights are transformed by the view matrix only: its slot version, not the whole transform group
    const viewVersion = info.lighting && !(uboMask & 2) ? Math.max(tsv.get(TS_VIEW) ?? 0, tall) : 0;
    // (the ambient color is a render state: looked at when the states moved; the lights and the material — every
    // change of them, and of the enabled set, moves lightVersion — when they or the view matrix moved)
    if (info.lighting && !(uboMask & 1) && pv.ls !== dev.stateVersion) {
      pv.ls = dev.stateVersion;
      const lv = pv.lv ?? (pv.lv = { mat: new Float32Array(20).fill(NaN), amb: -1, n: -1, slots: [], ld: new Float32Array(MAX_LIGHTS * 28) });
      const amb = this.rs(RS.AMBIENT, 0); if (lv.amb !== amb) { lv.amb = amb; gl.uniform4fv(U('u_ambient'), colorToVec(amb, this.tmp.v4)); }
    }
    if (info.lighting && !(uboMask & 2) && (pv.l !== dev.lightVersion || pv.lt !== viewVersion)) {
      pv.l = dev.lightVersion; pv.lt = viewVersion;
      // each block is compared with what this program last received (a light or material re-sent per object is
      // usually the same one): only the slots that really changed reach GL
      const lv = pv.lv ?? (pv.lv = { mat: new Float32Array(20).fill(NaN), amb: -1, n: -1, slots: [], ld: new Float32Array(MAX_LIGHTS * 28) });
      const m = dev.material;
      if (!sameF32(lv.mat, m, 17)) { for (let k = 0; k < 17; k++) lv.mat[k] = m[k]; lv.mat[17] = lv.mat[18] = lv.mat[19] = 0; gl.uniform4fv(U('u_mat[0]'), lv.mat); }
      let n = 0, dirty = 0;
      const view = dev.transforms.get(TS_VIEW) ?? IDENTITY;
      for (const i of this.enabledLights()) {
        const l = dev.lights.get(i); if (!l || n >= MAX_LIGHTS) continue;
        const slot = lv.slots[n] ?? (lv.slots[n] = { data: new Float32Array(26).fill(NaN), view: -1 });
        if (slot.view !== viewVersion || !sameF32(slot.data, l, 26)) {
          slot.view = viewVersion; for (let k = 0; k < 26; k++) slot.data[k] = l[k];
          // (packed as the shader reads it, see ffVertexShader: position and direction in view space)
          const d = lv.ld, o = n * 28;
          for (let k = 0; k < 12; k++) d[o + k] = l[1 + k];
          const px = l[13], py = l[14], pz = l[15], dx = l[16], dy = l[17], dz = l[18];
          d[o + 12] = view[0] * px + view[4] * py + view[8] * pz + view[12]; d[o + 13] = view[1] * px + view[5] * py + view[9] * pz + view[13]; d[o + 14] = view[2] * px + view[6] * py + view[10] * pz + view[14]; d[o + 15] = l[0] | 0;
          d[o + 16] = view[0] * dx + view[4] * dy + view[8] * dz; d[o + 17] = view[1] * dx + view[5] * dy + view[9] * dz; d[o + 18] = view[2] * dx + view[6] * dy + view[10] * dz; d[o + 19] = l[19];
          d[o + 20] = l[21]; d[o + 21] = l[22]; d[o + 22] = l[23]; d[o + 23] = l[20]; d[o + 24] = l[24]; d[o + 25] = l[25]; d[o + 26] = 0; d[o + 27] = 0;
          dirty = n + 1;
        }
        n++;
      }
      if (dirty) gl.uniform4fv(U('u_ld[0]'), lv.ld, 0, dirty * 28);
      if (lv.n !== n) { lv.n = n; gl.uniform1i(U('u_numLights'), n); }
    }
    if (pv.s !== dev.stateVersion) {
      // any render/stage state change bumps stateVersion: compare the raw state words with what this program last
      // received so an unrelated change (a blend mode, a texture op) does not re-send identical uniforms
      pv.s = dev.stateVersion;
      const sv = pv.sv ?? (pv.sv = {});
      if (!(uboMask & 1)) {
        const fs = this.rs(RS.FOGSTART, 0), fe = this.rs(RS.FOGEND, 0), fd = this.rs(RS.FOGDENSITY, 0);
        if (sv.fs !== fs || sv.fe !== fe || sv.fd !== fd) {
          sv.fs = fs; sv.fe = fe; sv.fd = fd;
          if (U('u_fog')) gl.uniform4f(U('u_fog'), asFloat(fs), asFloat(fe), asFloat(fd), 0);
          if (U('u_fogParams')) gl.uniform4f(U('u_fogParams'), asFloat(fs), asFloat(fe), asFloat(fd), 0);
        }
        const fc = this.rs(RS.FOGCOLOR, 0); if (sv.fc !== fc) { sv.fc = fc; if (U('u_fogColor')) gl.uniform4fv(U('u_fogColor'), colorToVec(fc, this.tmp.v4)); }
        const tf = this.rs(RS.TEXTUREFACTOR, 0xffffffff); if (sv.tf !== tf) { sv.tf = tf; if (U('u_tfactor')) { gl.uniform4fv(U('u_tfactor'), colorToVec(tf, this.tmp.v4)); P.tfSent = tf; } } // (tfSent: what GL was last given, for the draw probe)
        const ar = this.rs(RS.ALPHAREF, 0) & 0xff; if (sv.ar !== ar) { sv.ar = ar; if (U('u_alphaRef')) gl.uniform1f(U('u_alphaRef'), ar / 255); }
        const ps = this.rs(RS.POINTSIZE, 0); if (sv.ps !== ps || sv.pk !== tgt.kx) { sv.ps = ps; sv.pk = tgt.kx; if (U('u_pointSize')) gl.uniform1f(U('u_pointSize'), (asFloat(ps) || 1) * tgt.kx); }
      }
      const bumpU = P.bumpU ??= U_BUMPENV.map((n) => U(n)); // (locations, per program)
      for (let i = 0; i < MAX_STAGES; i++) {
        const l = bumpU[i]; if (!l) continue;
        const a = this.tss(i, TSS.BUMPENVMAT00, 0), b = this.tss(i, TSS.BUMPENVMAT01, 0), c = this.tss(i, TSS.BUMPENVMAT10, 0), d = this.tss(i, TSS.BUMPENVMAT11, 0);
        const prev = sv.bump ?? (sv.bump = new Float64Array(4 * MAX_STAGES).fill(NaN)), o = 4 * i;
        if (prev[o] !== a || prev[o + 1] !== b || prev[o + 2] !== c || prev[o + 3] !== d) { prev[o] = a; prev[o + 1] = b; prev[o + 2] = c; prev[o + 3] = d; gl.uniform4f(l, asFloat(a), asFloat(b), asFloat(c), asFloat(d)); }
      }
    }
    if (!deferProg && pv.c !== dev.constVersion) {
      pv.c = dev.constVersion;
      // only the stages whose constants changed since this program last received them (the devices' vertex / pixel
      // constant versions; a device without them — a render worker's mirror — every time): an effect changing a few
      // vertex registers per draw must not have the pixel registers compared, nor the int / bool ones looked up
      const nc = this.noStateCache, vv = nc ? undefined : dev.vsConstVersion, fv = nc ? undefined : dev.psConstVersion;
      const vsCh = vv === undefined || pv.cv !== vv, psCh = fv === undefined || pv.cf !== fv;
      pv.cv = vv; pv.cf = fv;
      // shader constants (vertex and pixel constants have distinct uniform names): only the registers that differ
      // from what this program last received (effects change a few per draw; the whole vertex array is 4 KB)
      if (vsCh && !(uboMask & 8)) this.syncConsts(P, 0, dev.vsConst, U_VC, skipVcR0, skipVcK); else if (apiOpt.glCheck && !(uboMask & 8)) this.checkConsts(P, 0, dev.vsConst);
      if (psCh && !(uboMask & 16)) this.syncConsts(P, 1, dev.psConst, U_PC); else if (apiOpt.glCheck && !(uboMask & 16)) this.checkConsts(P, 1, dev.psConst);
      if (dev.api9) {
        // (locations, per program; the integer and boolean registers sent only when they differ from what this program
        // last received — the float ones change at every draw of an effect, these rarely)
        const ib = P.ibU ??= intBoolUniforms(U);
        if (vsCh) { if (ib.vi) syncInts(gl, ib.v, ib.vi, dev.vsConstI); if (ib.vb.length) syncBools(gl, ib.v, ib.vb, dev.vsConstB); }
        if (psCh) { if (ib.pi) syncInts(gl, ib.p, ib.pi, dev.psConstI); if (ib.pb.length) syncBools(gl, ib.p, ib.pb, dev.psConstB); }
      }
    }
    if (this.uniformCheck) this.checkUniforms(P, info, flip);
    // textures + samplers
    // (locations, per program; dbg:ORTHROS_GL_NOCACHE=1: looked up by name per draw, as before — measurement)
    const texU = this.noStateCache ? null : P.texU ??= { tex: TEX_U.tex.map((n) => U(n)), cube: TEX_U.cube.map((n) => U(n)), vol: TEX_U.vol.map((n) => U(n)) };
    let actStages = null;
    if (texU !== null) {
      if (info.actP !== P) {
        const a = [];
        for (let i = 0; i < info.stages.length; i++) {
          const st = info.stages[i];
          if (st.bound) { if (st.cube ? texU.cube[i] : st.volume ? texU.vol[i] : texU.tex[i]) a.push(i); }
          else if (texU.tex[i] || texU.cube[i] || texU.vol[i]) a.push(i);
        }
        info.actStages = a; info.actP = P;
      }
      actStages = info.actStages;
    }
    const stageLen = actStages ? actStages.length : info.stages.length;
    // Active-unit-first: if gs.active is among this draw's stages, bind it first so alternating multi-stage draws
    // (e.g. stages 0 & 1 changing per draw) save half of all gl.activeTexture calls.
    const actFirst = globalThis.ORTHROS_GL_ACTIVE_FIRST !== 0 && stageLen > 1 && gs.active >= 0 && gs.active < info.stages.length;
    let firstSi = -1;
    if (actFirst) {
      if (actStages) {
        for (let k = 1; k < stageLen; k++) if (actStages[k] === gs.active) { firstSi = k; break; }
      } else if (gs.active > 0 && gs.active < stageLen) firstSi = gs.active;
    }
    const swLight = this.rsc.software && !this.glValidate && globalThis.ORTHROS_SW_LIGHT_FILTER === 1 && globalThis.ORTHROS_SW_FULL_FILTER !== 1;
    const nearestG = !!globalThis.ORTHROS_GL_NEAREST;
    for (let step = firstSi >= 0 ? -1 : 0; step < stageLen; step++) {
      if (step === firstSi) continue;
      const si = step < 0 ? firstSi : step;
      const i = actStages ? actStages[si] : si;
      const st = info.stages[i];
      if (!st.bound) { // (a stage the program samples without a texture: black, see bindNullTexture)
        const k = (texU === null ? U(TEX_U.tex[i]) : texU.tex[i]) ? 0 : (texU === null ? U(TEX_U.cube[i]) : texU.cube[i]) ? 1 : (texU === null ? U(TEX_U.vol[i]) : texU.vol[i]) ? 2 : -1;
        if (k >= 0) this.bindNullTexture(i, k);
        continue;
      }
      const l = texU === null ? U(st.cube ? TEX_U.cube[i] : st.volume ? TEX_U.vol[i] : TEX_U.tex[i]) : st.cube ? texU.cube[i] : st.volume ? texU.vol[i] : texU.tex[i];
      if (!l) continue;
      const tex = this.comImpl(dev.textures[i]); // the texture bound now (the cached program info only knows its kind)
      const g = this.glTexture(tex);
      if (gs.tex[i] !== g.tex) { if (gs.active !== i) { gl.activeTexture(gl.TEXTURE0 + i); gs.active = i; } gl.bindTexture(g.target, g.tex); gs.tex[i] = g.tex; }
      // the sampler of this stage's last draw when neither its states (the table's version) nor its texture changed
      const stbl = dev.api9 ? dev.samplers[i] : dev.tss[i], sc = this.smpCache ??= [];
      let ce = sc[i];
      const smpHit = ce !== undefined && ce.tbl === stbl && ce.ver === stbl?.ver && ce.tex === tex && ce.lod === tex.lod && ce.dev === dev && ce.nearest === nearestG && ce.swLight === swLight && !this.glValidate && !this.noStateCache;
      if (smpHit && !apiOpt.glCheck) {
        if (gs.smp[i] !== ce.smp) { gl.bindSampler(i, ce.smp); gs.smp[i] = ce.smp; }
        continue;
      }
      // sampler objects are pooled by canonical GL parameter combination: switching settings is one bindSampler
      const au = this.samp(i, SAMP.ADDRESSU, 1), av = this.samp(i, SAMP.ADDRESSV, 1), aw = this.samp(i, SAMP.ADDRESSW, 1);
      const mag = this.samp(i, SAMP.MAGFILTER, 1), min = this.samp(i, SAMP.MINFILTER, 1), mip = this.samp(i, SAMP.MIPFILTER, 0);
      const levels = st.cube ? tex.faces[0].length : tex.levels.length;
      if (this.glValidate && (au >= 4 || av >= 4 || aw >= 4 || this.samp(i, SAMP.MIPMAPLODBIAS, 0) !== 0) && (this.approxLogs ??= new Set()).size < 16) { // (--gl-validate: sampler states approximated)
        const k = `${au},${av},${aw},${this.samp(i, SAMP.MIPMAPLODBIAS, 0)}`;
        if (!this.approxLogs.has(k)) { this.approxLogs.add(k); this.log(`d3d-webgl: sampler state approximated: address ${au}/${av}/${aw} (4 border, 5 mirror once: clamped) border color ${(this.samp(i, SAMP.BORDERCOLOR, 0) >>> 0).toString(16)}, LOD bias bits 0x${(this.samp(i, SAMP.MIPMAPLODBIAS, 0) >>> 0).toString(16)} (not applied), texture ${tex.width}x${tex.height}`); }
      }
      const an = !swLight && this.aniso && (min === 3 || mag === 3) ? Math.max(1, Math.min(16, this.samp(i, SAMP.MAXANISOTROPY, 1))) : 1;
      const effMip = swLight && mip >= 2 ? 1 : mip; // (bilinear mip-nearest halves texture fetches per pixel in SwiftShader when opted in)
      // D3DSAMP_MAXMIPLEVEL / IDirect3DBaseTexture::SetLOD (managed textures): the most detailed level sampled (0: the
      // largest) — GL's minimum LOD (mipmapped sampling; the levels below it stay in use)
      const hasMip = levels > 1 && effMip > 0;
      const minLod = hasMip ? Math.min(levels - 1, Math.max(this.samp(i, SAMP.MAXMIPLEVEL, 0) >>> 0, tex.lod ?? 0)) : 0;
      // (measurement, dbg ORTHROS_GL_NEAREST=1: every sampler point-sampled from one level — the texture filtering's cost;
      // a 32-bit float texture without OES_texture_float_linear is point-sampled too: linear filtering would leave it incomplete)
      const nearest = nearestG || (!this.f32lin && FLOAT_FORMATS.get(tex.fmt)?.bits === 32);
      const wu = au === 2 ? 2 : (au >= 3 && au <= 5) ? 3 : 1;
      const wv = av === 2 ? 2 : (av >= 3 && av <= 5) ? 3 : 1;
      const ww = st.volume ? (aw === 2 ? 2 : (aw >= 3 && aw <= 5) ? 3 : 1) : 1;
      const magLin = mag >= 2 && !nearest ? 1 : 0;
      const minMode = nearest ? (hasMip ? 4 : 0) : hasMip ? (min >= 2 ? (effMip >= 2 ? 3 : 2) : (effMip >= 2 ? 5 : 4)) : (min >= 2 ? 1 : 0);
      const effAn = nearest ? 1 : an;
      const maxLod0 = levels <= 1 ? 1 : 0;
      const skey = (wu | (wv << 2) | (ww << 4) | (magLin << 6) | (minMode << 7) | (maxLod0 << 10) | ((effAn & 31) << 11)) + minLod * 0x10000;
      let smp = this.samplerPool.get(skey);
      if (!smp) {
        smp = gl.createSampler(); this.samplerPool.set(skey, smp);
        const wrap = (m) => (m === 2 ? gl.MIRRORED_REPEAT : m === 3 ? gl.CLAMP_TO_EDGE : gl.REPEAT);
        gl.samplerParameteri(smp, gl.TEXTURE_WRAP_S, wrap(wu)); gl.samplerParameteri(smp, gl.TEXTURE_WRAP_T, wrap(wv)); gl.samplerParameteri(smp, gl.TEXTURE_WRAP_R, wrap(ww));
        gl.samplerParameteri(smp, gl.TEXTURE_MAG_FILTER, magLin ? gl.LINEAR : gl.NEAREST);
        const minF = minMode === 0 ? gl.NEAREST : minMode === 1 ? gl.LINEAR : minMode === 2 ? gl.LINEAR_MIPMAP_NEAREST : minMode === 3 ? gl.LINEAR_MIPMAP_LINEAR : minMode === 4 ? gl.NEAREST_MIPMAP_NEAREST : gl.NEAREST_MIPMAP_LINEAR;
        gl.samplerParameteri(smp, gl.TEXTURE_MIN_FILTER, minF);
        if (this.aniso) gl.samplerParameterf(smp, this.aniso.TEXTURE_MAX_ANISOTROPY_EXT, effAn);
        gl.samplerParameterf(smp, gl.TEXTURE_MIN_LOD, minLod);
        if (minLod && (this.minLodLogs = (this.minLodLogs ?? 0) + 1) <= 4) this.log(`d3d-webgl: sampler from mip level ${minLod} (MAXMIPLEVEL ${this.samp(i, SAMP.MAXMIPLEVEL, 0)}, texture LOD ${tex.lod ?? 0}, ${levels} levels)`);
        if (maxLod0) gl.samplerParameterf(smp, gl.TEXTURE_MAX_LOD, 0);
      }
      if (smpHit && smp !== ce.smp) this.cacheMiss(`sampler of stage ${i}`);
      if (gs.smp[i] !== smp) { gl.bindSampler(i, smp); gs.smp[i] = smp; }
      if (ce === undefined) ce = sc[i] = { tbl: null, ver: -1, tex: null, lod: 0, dev: null, smp: null, nearest: false, swLight: false };
      ce.tbl = stbl; ce.ver = stbl?.ver; ce.tex = tex; ce.lod = tex.lod; ce.dev = dev; ce.smp = smp; ce.nearest = nearestG; ce.swLight = swLight;
    }
    // depth / stencil / blending / color mask / culling: from the render states and the target's orientation only — not
    // looked at again while none of them changed since this device's last draw (the render state table's version) and
    // the GL state cache is the one that draw filled (invalidateGlState replaces it whenever GL state is set around it),
    // with nothing written into these states since (gs.rseq: another device's draw, a clear's masks)
    // (the render states applyRaster reads are watched on the table: a change of another one — a fog color, a texture
    // factor, set by effects at every pass — leaves the cache valid)
    const rsT = dev.rs, rc = this.rasterCache ??= { gs: null, seq: -1, rs: null, ver: -1, flip: false, dev: null };
    if (rc.rs !== rsT) rsT.watchKeys(WATCH_RASTER, RASTER_KEYS);
    const wv = rsT.wv[WATCH_RASTER];
    const cm = tgt.cm;
    if (rc.gs === gs && rc.seq === gs.rseq && rc.rs === rsT && rc.ver === wv && rc.flip === flip && rc.cm === cm && rc.dev === dev && !this.glValidate && !this.noStateCache) {
      if (apiOpt.glCheck) { const before = JSON.stringify(gs); this.applyRaster(dev, gs, flip, cm); if (JSON.stringify(gs) !== before) this.cacheMiss('raster states'); }
      return;
    }
    this.applyRaster(dev, gs, flip, cm);
    rc.gs = gs; rc.seq = ++gs.rseq; rc.rs = rsT; rc.ver = wv; rc.flip = flip; rc.cm = cm; rc.dev = dev;
  }
  /**
   * Debugging (dbg:ORTHROS_GL_UNIFORM_CHECK=1, switched at a present): at each draw, once its uniforms are sent, the
   * program GL has in use and the values the per-program caches skip while unchanged (P.v: the texture factor, alpha
   * reference, fog color, ambient color, viewport and depth range, the target's orientation) read back from GL
   * (getUniform: a round trip each) and compared with the draw's own state — a value the program does not hold (a cache
   * that believes it current while GL has another: a program re-linked or swapped, values sent while another program was
   * in use) is counted (stats.uniformStale, of stats.uniformChecks) and the first ones logged with the draw. On a GPU
   * whose pictures show other values while these agree, the difference is below WebGL (the browser's GL implementation
   * or the driver).
   */
  checkUniforms(P, info, flip) {
    const gl = this.gl, st = this.stats, U = P.u, bad = [];
    st.uniformChecks = (st.uniformChecks ?? 0) + 1;
    const cur = gl.getParameter(gl.CURRENT_PROGRAM);
    if (cur !== P.prog) bad.push('another program in use than the draw\'s, which the GL state cache names');
    else {
      const want = new Float32Array(4), v = this.dev.viewport, show = (x) => (x && typeof x === 'object' ? Array.from(x).map((y) => +y.toFixed(4)).join(',') : x);
      const vec = (name, w) => { const l = U(name); if (!l) return; const got = gl.getUniform(P.prog, l); if (!got || w.some((x, i) => got[i] !== Math.fround(x))) bad.push(`${name} ${show(got)} instead of ${show(w)}`); };
      const one = (name, w) => { const l = U(name); if (!l) return; const got = gl.getUniform(P.prog, l); if (got !== Math.fround(w)) bad.push(`${name} ${got} instead of ${Math.fround(w)}`); };
      vec('u_tfactor', colorToVec(this.rs(RS.TEXTUREFACTOR, 0xffffffff), want));
      vec('u_fogColor', colorToVec(this.rs(RS.FOGCOLOR, 0), want));
      vec('u_viewport', [v.x, v.y, v.w, v.h]); vec('u_depthRange', [v.minZ, v.maxZ]);
      one('u_alphaRef', (this.rs(RS.ALPHAREF, 0) & 0xff) / 255);
      one('u_flipY', flip ? -1 : 1);
      if (info.lighting) vec('u_ambient', colorToVec(this.rs(RS.AMBIENT, 0), want));
    }
    if (!bad.length) return;
    const n = st.uniformStale = (st.uniformStale ?? 0) + 1;
    if (n <= 20 || (n & (n - 1)) === 0) this.log(`d3d-webgl: uniform check: stale at draw ${st.draws} (frame ${this.frame}, ${n} so far): ${bad.join('; ')} — program ${String(P.key).slice(0, 160)}`);
  }
  /**
   * (dbg:ORTHROS_GL_CACHE_CHECK=1: what a per-draw cache skipped is derived anyway and compared — a difference is a stale
   * cache, logged; the rendering is the uncached one's)
   */
  cacheMiss(what) {
    const n = this.stats.cacheMisses = (this.stats.cacheMisses ?? 0) + 1;
    if (n <= 20 || (n & (n - 1)) === 0) this.log(`d3d-webgl: GL cache check: stale ${what} at draw ${this.stats.draws} (${n} so far)`);
  }
  checkTexClean(t, g) {
    if (this.textures.get(t.id) !== g) this.cacheMiss(`texture record of resource ${t.id}`);
    for (const lv of t.faces ?? [t.levels ?? []]) for (const s of lv) if (s.dirty || !s.uploaded) { this.cacheMiss(`texture ${t.id}: a level not uploaded or dirty`); return; }
  }
  checkConsts(P, slot, src) {
    const c = P.cs?.[slot]; if (!c || !P.u(slot ? U_PC[0] : U_VC[0])) return;
    if (c.src !== src) { this.cacheMiss(`${slot ? 'pixel' : 'vertex'} constants (arrays replaced)`); return; }
    for (let i = 0; i < c.seen.length; i++) if (c.seen[i] !== c.srcU[i]) { this.cacheMiss(`${slot ? 'pixel' : 'vertex'} constant ${i >> 2}`); return; }
  }
  /** the depth, stencil, blend, color mask and culling states of the draw (applyState) */
  applyRaster(dev, gs, flip, cm = 15) {
    const gl = this.gl;
    // depth / stencil
    const zEnable = this.rs(RS.ZENABLE, 1) !== 0;
    this.glEnable(gl.DEPTH_TEST, zEnable);
    if (zEnable) { const f = this.cmp(this.rs(RS.ZFUNC, 4)); if (gs.depthFunc !== f) { gl.depthFunc(f); gs.depthFunc = f; } }
    const zw = this.rs(RS.ZWRITEENABLE, 1) !== 0; if (gs.depthMask !== zw) { gl.depthMask(zw); gs.depthMask = zw; }
    // D3D9 DEPTHBIAS is added to the depth value itself; GL counts units of the smallest resolvable step (2^-24 on our
    // 24-bit depth buffers), same sign. D3D8 ZBIAS 0..16: a higher bias draws in front (toward the viewer).
    const zbias = dev.api9 ? this.rsF(RS9.DEPTHBIAS) * 16777216 : -this.rs(RS.ZBIAS, 0);
    const slope = dev.api9 ? this.rsF(RS9.SLOPESCALEDEPTHBIAS) : 0;
    this.glEnable(gl.POLYGON_OFFSET_FILL, !!(zbias || slope));
    if ((zbias || slope) && (gs.poSlope !== slope || gs.poBias !== zbias)) { gl.polygonOffset(slope, zbias); gs.poSlope = slope; gs.poBias = zbias; }
    const stencil = this.rs(RS.STENCILENABLE, 0) !== 0;
    this.glEnable(gl.STENCIL_TEST, stencil);
    if (stencil) { // cached: some games set up stencil for every draw
      // the reference keeps the bits of the 8-bit stencil buffer, as in Direct3D (GL clamps it instead, as a signed int:
      // a reference of 0x80808080 became 0 — a game's shadow volumes, tested against 0x80, were never counted)
      const ref = this.rs(RS.STENCILREF, 0) & 0xff, mask = this.rs(RS.STENCILMASK, 0xffffffff), wmask = this.rs(RS.STENCILWRITEMASK, 0xffffffff);
      const two = dev.api9 && this.rs(RS9.TWOSIDEDSTENCILMODE, 0);
      const f = this.rs(RS.STENCILFUNC, 8), o1 = this.rs(RS.STENCILFAIL, 1), o2 = this.rs(RS.STENCILZFAIL, 1), o3 = this.rs(RS.STENCILPASS, 1);
      const cf = two ? this.rs(RS9.CCW_STENCILFUNC, 8) : 0, c1 = two ? this.rs(RS9.CCW_STENCILFAIL, 1) : 0, c2 = two ? this.rs(RS9.CCW_STENCILZFAIL, 1) : 0, c3 = two ? this.rs(RS9.CCW_STENCILPASS, 1) : 0;
      // (compared field by field: a key string built per draw was a top source of garbage, hence of GC pauses)
      if (gs.sf !== f || gs.so1 !== o1 || gs.so2 !== o2 || gs.so3 !== o3 || gs.sref !== ref || gs.smask !== mask || gs.swmask !== wmask || gs.scf !== cf || gs.sc1 !== c1 || gs.sc2 !== c2 || gs.sc3 !== c3) {
        gs.sf = f; gs.so1 = o1; gs.so2 = o2; gs.so3 = o3; gs.sref = ref; gs.smask = mask; gs.swmask = wmask; gs.scf = cf; gs.sc1 = c1; gs.sc2 = c2; gs.sc3 = c3;
        if (two) {
          // frontFace (below) makes GL front faces the D3D clockwise ones, so the CCW_* states are GL back
          gl.stencilFuncSeparate(gl.FRONT, this.cmp(f), ref, mask);
          gl.stencilOpSeparate(gl.FRONT, this.stencilOp(o1), this.stencilOp(o2), this.stencilOp(o3));
          gl.stencilFuncSeparate(gl.BACK, this.cmp(cf), ref, mask);
          gl.stencilOpSeparate(gl.BACK, this.stencilOp(c1), this.stencilOp(c2), this.stencilOp(c3));
        } else {
          gl.stencilFunc(this.cmp(f), ref, mask);
          gl.stencilOp(this.stencilOp(o1), this.stencilOp(o2), this.stencilOp(o3));
        }
        gl.stencilMask(wmask);
      }
    }
    // blending
    const blend = this.rs(RS.ALPHABLENDENABLE, 0) !== 0 && !(cm & NO_BLEND); // (WebGL refuses a draw that blends into a 32-bit float target without EXT_float_blend)
    this.glEnable(gl.BLEND, blend);
    if (blend) {
      let src = this.rs(RS.SRCBLEND, 2), dst = this.rs(RS.DESTBLEND, 1);
      if (src === 12) { src = 5; dst = 6; } else if (src === 13) { src = 6; dst = 5; }
      const sep = dev.api9 && this.rs(RS9.SEPARATEALPHABLENDENABLE, 0) !== 0;
      const sa = sep ? this.rs(RS9.SRCBLENDALPHA, 2) : src, da = sep ? this.rs(RS9.DESTBLENDALPHA, 1) : dst;
      const bop = this.rs(RS.BLENDOP, 1), bopA = sep ? this.rs(RS9.BLENDOPALPHA, 1) : bop;
      if (gs.bs !== src || gs.bd !== dst || gs.bsa !== sa || gs.bda !== da) { gl.blendFuncSeparate(this.blend(src), this.blend(dst), this.blend(sa), this.blend(da)); gs.bs = src; gs.bd = dst; gs.bsa = sa; gs.bda = da; }
      if (gs.bop !== bop || gs.bopA !== bopA) { gl.blendEquationSeparate(BLEND_OPS(gl)[bop] ?? gl.FUNC_ADD, BLEND_OPS(gl)[bopA] ?? gl.FUNC_ADD); gs.bop = bop; gs.bopA = bopA; }
      if (dev.api9) { const bf = this.rs(RS9.BLENDFACTOR, 0xffffffff); if (gs.bf !== bf) { const c = colorToVec(bf, this.tmp.v4); gl.blendColor(c[0], c[1], c[2], c[3]); gs.bf = bf; } }
    }
    const cw = this.rs(RS.COLORWRITEENABLE, 0xf) & cm & 15; // (cm: the target's channels, see floatStore)
    if (gs.cw !== cw) { gl.colorMask((cw & 1) !== 0, (cw & 2) !== 0, (cw & 4) !== 0, (cw & 8) !== 0); gs.cw = cw; }
    // Winding: a D3D front face is clockwise as seen on the screen. Clip space is shared, so GL window
    // space keeps that visual orientation on the screen (D3D front = GL clockwise) and mirrors it on
    // y-flipped texture targets. With frontFace set that way, D3DCULL_CCW culls GL back faces.
    const ff = flip ? gl.CCW : gl.CW; if (gs.ff !== ff) { gl.frontFace(ff); gs.ff = ff; }
    const cull = this.rs(RS.CULLMODE, 3);
    const cullOn = !(cull === 1 || this.noCull);
    this.glEnable(gl.CULL_FACE, cullOn);
    if (cullOn) { const cf = cull === 3 ? gl.BACK : gl.FRONT; if (gs.cf !== cf) { gl.cullFace(cf); gs.cf = cf; } }
  }
  /**
   * Debugging (--gl-validate): the cached GL state (this.gs) against the real one, queried from GL — a cache that
   * disagrees makes draws skip calls they need (wrong texture, blend or target). Mismatches are logged by kind.
   */
  validateGlState() {
    const gl = this.gl, gs = this.gs, bad = [];
    const check = (what, cached, actual) => { if (cached !== undefined && cached !== actual) bad.push(`${what}: cached ${cached} actual ${actual}`); };
    const name = (o) => (o === null ? 'null' : o === undefined ? 'undef' : (o.__id ??= (this.nextGlId = (this.nextGlId ?? 0) + 1)));
    if (gs.prog) check('program', name(gs.prog), name(gl.getParameter(gl.CURRENT_PROGRAM)));
    if (gs.vao !== undefined) check('vao', name(gs.vao), name(gl.getParameter(gl.VERTEX_ARRAY_BINDING)));
    if (gs.fbo !== undefined) check('framebuffer', name(gs.fbo), name(gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING)));
    if (gs.active !== undefined) check('active unit', gs.active, gl.getParameter(gl.ACTIVE_TEXTURE) - gl.TEXTURE0);
    const active = gl.getParameter(gl.ACTIVE_TEXTURE);
    for (const i of [...Array(16).keys(), this.uploadUnit]) {
      if (!gs.tex[i] && !gs.smp[i]) continue;
      gl.activeTexture(gl.TEXTURE0 + i); // (the bindings of unit i are queried through the active unit)
      if (gs.tex[i]) {
        const b = [gl.TEXTURE_BINDING_2D, gl.TEXTURE_BINDING_CUBE_MAP, gl.TEXTURE_BINDING_3D, gl.TEXTURE_BINDING_2D_ARRAY].map((q) => gl.getParameter(q));
        if (!b.includes(gs.tex[i])) bad.push(`texture unit ${i}: cached ${name(gs.tex[i])} actual ${b.map(name).join('/')}`);
      }
      if (gs.smp[i]) check(`sampler unit ${i}`, name(gs.smp[i]), name(gl.getParameter(gl.SAMPLER_BINDING)));
    }
    gl.activeTexture(active);
    for (const [cap, on] of Object.entries(gs.en)) check(`enable ${cap}`, on, gl.isEnabled(Number(cap)));
    if (gs.depthFunc !== undefined) check('depth func', gs.depthFunc, gl.getParameter(gl.DEPTH_FUNC));
    if (gs.depthMask !== undefined) check('depth mask', gs.depthMask, gl.getParameter(gl.DEPTH_WRITEMASK));
    if (gs.cw !== undefined) { const m = gl.getParameter(gl.COLOR_WRITEMASK); check('color mask', gs.cw, (m[0] ? 1 : 0) | (m[1] ? 2 : 0) | (m[2] ? 4 : 0) | (m[3] ? 8 : 0)); }
    if (gs.ff !== undefined) check('front face', gs.ff, gl.getParameter(gl.FRONT_FACE));
    if (gs.cf !== undefined) check('cull face', gs.cf, gl.getParameter(gl.CULL_FACE_MODE));
    if (gs.vpw !== undefined) { const v = gl.getParameter(gl.VIEWPORT); check('viewport', `${gs.vpx},${gs.vpy},${gs.vpw},${gs.vph}`, `${v[0]},${v[1]},${v[2]},${v[3]}`); }
    if (gs.bs !== undefined && gl.isEnabled(gl.BLEND)) check('blend src', this.blend(gs.bs), gl.getParameter(gl.BLEND_SRC_RGB));
    for (const b of bad) { this.glValidateLogs = (this.glValidateLogs ?? 0) + 1; if (this.glValidateLogs <= 40) this.log(`d3d-webgl: GL state cache mismatch (draw ${this.stats.draws}): ${b}`); }
  }
  /** enable/disable a GL capability through the state cache */
  get noStateCache() { return this.noStateCacheOpt || apiOpt.glNoCache; }
  glEnable(cap, on) { const gs = this.gs; if (gs.en[cap] === on) return; gs.en[cap] = on; if (on) this.gl.enable(cap); else this.gl.disable(cap); }
  /** the GL state cache: the context's (glCtx), shared by its devices */
  get gs() { return this.glCtx.gs; }
  /**
   * Forget every cached GL state (after code paths that set state without the cache: reset, present) — for every device
   * of the context. `rseq` moves at every write of the raster states (applyRaster, a clear's masks): a device's raster
   * cache holds while it is the one that last wrote them (applyState).
   */
  invalidateGlState() {
    const gs = this.glCtx.gs = { en: {}, tex: new Array(16).fill(null), smp: new Array(16).fill(null), prog: null, rseq: 0 };
    if (this.vao) { this.gl.bindVertexArray(this.vao); gs.vao = this.vao; } // the default VAO (cached ones keep their state)
  }
  captureDraw(P, info, v, flip) {
    const gl = this.gl;
    // (programmable pipeline: the first constant registers, with the shader listing once per program)
    if (this.dev.api9 && (this.dev.vsObj || this.dev.psObj)) {
      // (every register that is not all zero: shaders read constants anywhere in the 256)
      const regs = (arr, n) => Array.from({ length: n }, (_, r) => r).filter((r) => arr[4 * r] || arr[4 * r + 1] || arr[4 * r + 2] || arr[4 * r + 3]).map((r) => `c${r}=(${Array.from(arr.subarray(4 * r, 4 * r + 4)).map((x) => +x.toPrecision(4)).join(',')})`).join(' ');
      this.log(`d3d-webgl: [cap] constants vs ${regs(this.dev.vsConst, this.dev.vsConst.length >> 2)} | ps ${regs(this.dev.psConst, this.dev.psConst.length >> 2)}`);
      if (!(this.capListed ??= new Set()).has(P.key)) { this.capListed.add(P.key); if (this.dev.vsObj) this.log(`d3d-webgl: [cap] VS\n${disasmShader9(this.dev.vsObj.code)}`); if (this.dev.psObj) this.log(`d3d-webgl: [cap] PS\n${disasmShader9(this.dev.psObj.code)}`); }
    }
    const texStat = (t) => { const l = t.levels?.[0]; if (!l || !l.mem || l.width * l.height > 65536 || surfacePitch(t.fmt, 1) !== 4) return ''; let nz = 0, opaque = 0; const u8 = this.mem.u8; for (let y = 0; y < l.height; y++) for (let x = 0; x < l.width; x++) { const a = u8[l.mem + y * l.pitch + x * 4 + 3]; if (a) nz++; if (a === 255) opaque++; } return `,alpha>0:${nz}/opaque:${opaque}`; };
    for (let i = 0; i < info.stages.length; i++) info.stages[i].tex = this.comImpl(this.dev.textures[i]); // (capture: the textures bound now)
    if (this.dump && !globalThis.ORTHROS_CAPTURE_NO_TEX) for (const st of info.stages) if (st.bound && !this.dumpedTex.has(st.tex.id)) { this.dumpedTex.add(st.tex.id); this.dumpTexture(st.tex); }
    const texs = info.stages.map((st, i) => st.bound ? `${i}:#${st.tex.id}:${st.tex.fmt}/${st.tex.width}x${st.tex.height}${st.tex.usage & 1 ? 'RT' : ''}${st.tex.levels?.[0]?.mem ? '' : '(nomem)'}${texStat(st.tex)}[addr ${this.samp(i, SAMP.ADDRESSU, 1)}/${this.samp(i, SAMP.ADDRESSV, 1)} filt ${this.samp(i, SAMP.MINFILTER, 1)}/${this.samp(i, SAMP.MAGFILTER, 1)}/${this.samp(i, SAMP.MIPFILTER, 0)}${this.samp(i, SAMP.MAXMIPLEVEL, 0) ? ` maxmip ${this.samp(i, SAMP.MAXMIPLEVEL, 0)}` : ''}${this.samp(i, SAMP.MIPMAPLODBIAS, 0) ? ` bias ${this.samp(i, SAMP.MIPMAPLODBIAS, 0)}` : ''}]` : '').filter(Boolean).join(' ');
    // (the target and depth surface the game set — a surface by id, a texture level by its texture — and the GL error the
    // previous draw left: a draw WebGL refused, e.g. a feedback loop, shows on the next line)
    const rt = this.dev.renderTarget ?? this.dev.backBuffers[0], ds = this.dev.depthTarget, glErr = gl.getError();
    const rtName = `${rt.owner ? `tex#${rt.owner.id}.${rt.level ?? 0}` : `surf#${rt.id}`}:${rt.width}x${rt.height}`, dsName = ds ? `surf#${ds.id}:${ds.width}x${ds.height}` : 'depthTarget' in this.dev ? 'none' : '?'; // (?: a render worker's mirror does not know it)
    this.log(`d3d-webgl: [cap] ${flip ? 'FBO' : 'back'} rt=${rtName} ds=${dsName}${glErr ? ` glerr-before=0x${glErr.toString(16)}` : ''} vp=${v.x},${v.y},${v.w},${v.h} prog=${P.key.slice(0, 90)} tex=[${texs}] blend=${this.rs(RS.ALPHABLENDENABLE, 0)}:${this.rs(RS.SRCBLEND, 2)}/${this.rs(RS.DESTBLEND, 1)} atest=${this.rs(RS.ALPHATESTENABLE, 0)}:${this.rs(RS.ALPHAFUNC, 8)}/${this.rs(RS.ALPHAREF, 0)} z=${this.rs(RS.ZENABLE, 1)}/${this.rs(RS.ZWRITEENABLE, 1)}/${this.rs(RS.ZFUNC, 4)} zb=${this.dev.api9 ? this.rsF(RS9.DEPTHBIAS) + '/' + this.rsF(RS9.SLOPESCALEDEPTHBIAS) : this.rs(RS.ZBIAS, 0)} st=${this.rs(RS.STENCILENABLE, 0)}${this.rs(RS.STENCILENABLE, 0) ? `[f${this.rs(RS.STENCILFUNC, 8)} ref${this.rs(RS.STENCILREF, 0)} m${(this.rs(RS.STENCILMASK, 0xffffffff) >>> 0).toString(16)} wm${(this.rs(RS.STENCILWRITEMASK, 0xffffffff) >>> 0).toString(16)} ops${this.rs(RS.STENCILFAIL, 1)}/${this.rs(RS.STENCILZFAIL, 1)}/${this.rs(RS.STENCILPASS, 1)}${this.dev.api9 && this.rs(RS9.TWOSIDEDSTENCILMODE, 0) ? ` ccw:f${this.rs(RS9.CCW_STENCILFUNC, 8)} ops${this.rs(RS9.CCW_STENCILFAIL, 1)}/${this.rs(RS9.CCW_STENCILZFAIL, 1)}/${this.rs(RS9.CCW_STENCILPASS, 1)}` : ''}]` : ''} cull=${this.rs(RS.CULLMODE, 3)} cw=${this.rs(RS.COLORWRITEENABLE, 0xf)} tf=${(this.rs(RS.TEXTUREFACTOR, 0xffffffff) >>> 0).toString(16)} fog=${info.fog} vs=${info.L.code ? 'yes' : 'ff'} ps=${info.ps ? 'yes' : 'ff'}`);
  }
  /** Frame capture: a texture's level 0 as a PNG (render-target textures are read back from their FBO). */
  dumpTexture(t) {
    const l = t.levels?.[0] ?? t.faces?.[0]?.[0]; if (!l) return;
    const name = `f${this.frame}-tex${t.id}-${l.width}x${l.height}-fmt${t.fmt}${t.usage & 1 ? '-rt' : ''}`;
    if (l.history?.length) this.log(`d3d-webgl: [cap] texture #${t.id} level 0 history:\n  ${l.historyText().join('\n  ')}`);
    if (l.mem && !(t.usage & 1)) {
      const levels = t.levels ?? [l];
      levels.forEach((m, i) => { if (m.mem && m.width * m.height >= 4) this.dump(name + (i ? `-mip${i}` : ''), m.width, m.height, surfaceToRgba(this.mem, m.fmt ?? t.fmt, m.mem, m.width, m.height, m.pitch)); });
      if (t.levels && !isDxt(t.fmt) && !FLOAT_FORMATS.has(t.fmt)) this.checkTextureCoherence(t); // (read back as bytes: not a float texture)
      return;
    }
    const f = this.fbos.get(l.id); if (!f) return;
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, f.fbo); this.gs.fbo = f.fbo;
    const rgba = this.readRgba8(f.w, f.h, f.fl);
    this.bindTarget(); // restore the current target
    this.dump(name, f.w, f.h, rgba); // texture targets are stored with D3D row order already
  }
  /**
   * Frame capture: each level of the GL texture read back (through a framebuffer) and compared with the texels in
   * guest memory — a stale or mis-uploaded level shows here (uncompressed 2D textures, levels up to date only).
   */
  checkTextureCoherence(t) {
    const g = this.textures.get(t.id); if (!g || g.target !== this.gl.TEXTURE_2D) return;
    const gl = this.gl, fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo); this.gs.fbo = fbo;
    const report = [];
    t.levels.forEach((m, i) => {
      if (!m.mem || m.dirty || !m.uploaded) return;
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, g.tex, i);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return;
      const got = new Uint8Array(m.width * m.height * 4); gl.readPixels(0, 0, m.width, m.height, gl.RGBA, gl.UNSIGNED_BYTE, got);
      const want = surfaceToRgba(this.mem, m.fmt ?? t.fmt, m.mem, m.width, m.height, m.pitch);
      let bad = 0, first = -1;
      for (let p = 0; p < got.length; p += 4) if (Math.abs(got[p] - want[p]) > 2 || Math.abs(got[p + 1] - want[p + 1]) > 2 || Math.abs(got[p + 2] - want[p + 2]) > 2 || Math.abs(got[p + 3] - want[p + 3]) > 2) { bad++; if (first < 0) first = p; }
      if (bad) report.push(`level ${i} ${m.width}x${m.height}: ${bad} texels differ (first at ${(first / 4) % m.width},${Math.floor(first / 4 / m.width)}: gl ${got.slice(first, first + 4).join(',')} mem ${want.slice(first, first + 4).join(',')})`);
    });
    gl.deleteFramebuffer(fbo);
    this.bindTarget(); // (restores the framebuffer binding of the current target)
    this.log(`d3d-webgl: [cap] texture #${t.id} GL vs guest memory: ${report.length ? report.join('; ') : 'identical'}`);
  }
  /** Frame capture: the current render target after a draw (`--capture-draws`). */
  /** the bound framebuffer's pixels as RGBA8 (captures): a float target's read as floats, clamped */
  readRgba8(w, h, fl) {
    const gl = this.gl;
    if (fl) { const px = new Float32Array(w * h * 4); gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, px); if (fl.n < 3) for (let i = fl.n; i < px.length; i += 4) { px[i] = 1; px[i + 2 - fl.n] = 1; } return floatsToRgba8(px); } // (a compact one's missing green / blue as Direct3D reads them)
    const rgba = new Uint8Array(w * h * 4); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, rgba); return rgba;
  }
  dumpTarget(what) {
    // (debugging, dbg ORTHROS_CAPTURE_PROBE=x,y[/x,y...] (';' separates too, outside a harness --input, whose steps it
    // separates): during a frame capture, those back-buffer pixels after every draw, logged when they change — which
    // draw paints a pixel, or that none does, without dumping every target)
    const probe = globalThis.ORTHROS_CAPTURE_PROBE;
    if (probe) {
      const { h, flip } = this.bindTarget();
      this.probeSeq = (this.probeSeq ?? 0) + 1;
      if (!flip) {
        const gl = this.gl, px = new Uint8Array(4);
        for (const [i, xy] of String(probe).split(/[;/]/).entries()) {
          const [x, y] = xy.split(',').map(Number);
          gl.readPixels(x, h - 1 - y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
          const v = px.join(','), prev = (this.probeLast ??= [])[i];
          if (v !== prev) { this.probeLast[i] = v; this.log(`d3d-webgl: [probe] ${x},${y} after draw ${this.probeSeq} (${what}): ${v}`); }
        }
      }
    }
    if (!this.dump || !this.captureDraws) return;
    const { w, h, flip, fl } = this.bindTarget(), rgba = this.readRgba8(w, h, fl);
    if (!flip) { const row = w * 4, tmp = new Uint8Array(row); for (let y = 0; y < h >> 1; y++) { const a = y * row, b = (h - 1 - y) * row; tmp.set(rgba.subarray(a, a + row)); rgba.copyWithin(a, b, b + row); rgba.set(tmp, b); } }
    for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
    this.captureSeq = (this.captureSeq ?? 0) + 1; // (a frame may have several scenes: frameDraws restarts at each)
    this.dump(`f${this.frame}-draw${String(this.captureSeq).padStart(4, '0')}-${what}`, w, h, rgba);
  }
  // (the Direct3D -> GL enum tables are built once per context: these run for every draw)
  cmp(f) { const gl = this.gl; return (this.cmpTable ??= [gl.ALWAYS, gl.NEVER, gl.LESS, gl.EQUAL, gl.LEQUAL, gl.GREATER, gl.NOTEQUAL, gl.GEQUAL, gl.ALWAYS])[f] ?? gl.ALWAYS; }
  stencilOp(o) { const gl = this.gl; return (this.stencilOpTable ??= [gl.KEEP, gl.KEEP, gl.ZERO, gl.REPLACE, gl.INCR, gl.DECR, gl.INVERT, gl.INCR_WRAP, gl.DECR_WRAP])[o] ?? gl.KEEP; }
  blend(b) { const gl = this.gl; return (this.blendTable ??= [gl.ZERO, gl.ZERO, gl.ONE, gl.SRC_COLOR, gl.ONE_MINUS_SRC_COLOR, gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.DST_ALPHA, gl.ONE_MINUS_DST_ALPHA, gl.DST_COLOR, gl.ONE_MINUS_DST_COLOR, gl.SRC_ALPHA_SATURATE, gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.CONSTANT_COLOR, gl.ONE_MINUS_CONSTANT_COLOR])[b] ?? gl.ONE; }

  /**
   * Bind the vertex attributes of the current layout from the device's streams (or a UP buffer) through a cached
   * vertex array object, so a draw that repeats a known combination costs one bindVertexArray instead of a buffer
   * bind, enable/disable and pointer call per attribute. One stream (the common case): one VAO per (program, buffer,
   * stride), found by numbers, whose attribute offsets are re-pointed when the draw's base offset moves (dynamic
   * buffers filled at a moving position: a VAO per base offset was created for ~2% of all draws, then all of them
   * dropped every 8192). Several streams or a UP draw: one VAO per (program, buffers, strides, base offsets).
   * `inst`: an indexed draw on a device with stream frequencies set (hardware instancing, d3d9-shaders.js) — the
   * instance data streams' attributes advance per instance (their divisor, VAO state: in the key), from the stream's
   * offset whatever the base vertex.
   */
  bindAttributes(P, L, upStride = 0, baseVertex = 0, inst = false, vbSlice = null) {
    const gl = this.gl, dev = this.dev;
    const vaos = this.vaos ?? (this.vaos = new Map());
    // VAOs are per (program, vertex layout): keys of other layouts can share a program (their generated sources are
    // the same, e.g. one vertex shader over declarations that place or type its inputs differently), and a VAO holds
    // the attribute offsets and types of one layout. Layouts are told apart by content (layoutVaoSig), not by object:
    // declaration objects of the same elements (created per mesh, or again and again) share their VAOs. The
    // program's first layout owns its VAOs directly.
    const lsig = layoutVaoSig(L.layout);
    if (P.vid === undefined) { P.vid = this.nextVid = (this.nextVid ?? 0) + 1; P.vaoKeys = []; P.vaoLayout = lsig; P.vaoOwner = P; }
    let Q = P.vaoLayout === lsig ? P.vaoOwner : (P.vaoOwners ??= new Map([[P.vaoLayout, P]])).get(lsig);
    if (!Q) { Q = { vid: this.nextVid = this.nextVid + 1, vaoKeys: P.vaoKeys }; P.vaoOwners.set(lsig, Q); }
    P.vaoLayout = lsig; P.vaoOwner = Q;
    const streams = L.layout.streamList ?? (L.layout.streamList = L.layout.streams ? [...L.layout.streams] : [[0, { attrs: L.layout.attrs, stride: L.layout.stride }]]);
    if (!upStride && streams.length === 1 && !(inst && streamDivisor(dev.streams[streams[0][0]]) !== 0)) {
      const s0 = streams[0], s = dev.streams[s0[0]], vb = s ? this.comImpl(s.vb) : null;
      if (vb) {
        const stride = s.stride || s0[1].stride;
        const base = (s.offset ?? 0) + baseVertex * stride - (vbSlice ? vbSlice.byteBias : 0);
        const buf = vbSlice ? vbSlice.buf : this.glBuffer(vb, 'vb').buf; // uploads pending data (ARRAY_BUFFER binding is not VAO state)
        const vbId = vbSlice ? vbSlice.id : vb.id;
        const vgen = this.vaoGen ?? 0, useBaseCache = globalThis.ORTHROS_GL_VAO_BASE !== 0;
        let v = Q.lastV && Q.lastGen === vgen && Q.lastVbId === vbId && Q.lastStride === stride
          && (useBaseCache ? Q.lastBase === base : true) && vaos.get(Q.lastV.key) === Q.lastV ? Q.lastV : null;
        if (!v) {
          if (Q.vaoGen !== vgen) { Q.vaoByVb = null; Q.vaoGen = vgen; }
          const byVb = Q.vaoByVb ?? (Q.vaoByVb = new Map());
          let m = byVb.get(vbId);
          let slot = m?.get(stride);
          if (useBaseCache) {
            v = slot?.fixed?.get(base) ?? null;
            if (v && vaos.get(v.key) !== v) { slot.fixed.delete(base); v = null; }
            if (!v) {
              if (!slot) { if (!m) byVb.set(vbId, (m = new Map())); slot = { fixed: new Map(), mut: null }; m.set(stride, slot); }
              if (slot.fixed.size < 96) {
                if (vaos.size >= 8192) { this.dropVaos(); byVb.clear(); Q.vaoGen = this.vaoGen; m = new Map(); byVb.set(vbId, m); slot = { fixed: new Map(), mut: null }; m.set(stride, slot); }
                const key = `${Q.vid}|${vbId}:${stride}@${base}`;
                const sp = this.attrSpecs(P, L, s0[1].attrs);
                v = { vao: gl.createVertexArray(), ib: null, key, bufs: [vbId], P: Q, base, specs: sp };
                this.stats.vaos++;
                vaos.set(key, v); Q.vaoKeys.push(key); slot.fixed.set(base, v);
                let set = (this.vaosByBuf ??= new Map()).get(vbId); if (!set) this.vaosByBuf.set(vbId, (set = new Set())); set.add(key);
                gl.bindVertexArray(v.vao); this.gs.vao = v.vao;
                gl.bindBuffer(gl.ARRAY_BUFFER, buf);
                for (let i = 0; i < sp.length; i += 5) { gl.enableVertexAttribArray(sp[i]); gl.vertexAttribPointer(sp[i], sp[i + 1], sp[i + 2], sp[i + 3] !== 0, stride, base + sp[i + 4]); }
              } else {
                v = slot.mut;
                if (v && vaos.get(v.key) !== v) v = slot.mut = null;
                if (!v) {
                  if (vaos.size >= 8192) { this.dropVaos(); byVb.clear(); Q.vaoGen = this.vaoGen; m = new Map(); byVb.set(vbId, m); slot = { fixed: new Map(), mut: null }; m.set(stride, slot); }
                  const key = `${Q.vid}|${vbId}:${stride}`;
                  v = { vao: gl.createVertexArray(), ib: null, key, bufs: [vbId], P: Q, base: NaN, specs: this.attrSpecs(P, L, s0[1].attrs) };
                  this.stats.vaos++;
                  vaos.set(key, v); Q.vaoKeys.push(key); slot.mut = v;
                  let set = (this.vaosByBuf ??= new Map()).get(vbId); if (!set) this.vaosByBuf.set(vbId, (set = new Set())); set.add(key);
                  gl.bindVertexArray(v.vao); this.gs.vao = v.vao;
                  for (let i = 0; i < v.specs.length; i += 5) gl.enableVertexAttribArray(v.specs[i]);
                } else if (this.gs.vao !== v.vao) { gl.bindVertexArray(v.vao); this.gs.vao = v.vao; }
              }
            } else if (this.gs.vao !== v.vao) { gl.bindVertexArray(v.vao); this.gs.vao = v.vao; }
          } else {
            v = slot?.mut ?? null;
            if (v && vaos.get(v.key) !== v) v = null;
            if (!v) {
              if (vaos.size >= 8192) { this.dropVaos(); byVb.clear(); Q.vaoGen = this.vaoGen; m = null; slot = null; }
              if (!m) byVb.set(vbId, (m = new Map()));
              if (!slot) m.set(stride, (slot = { fixed: new Map(), mut: null }));
              const key = `${Q.vid}|${vbId}:${stride}`;
              v = { vao: gl.createVertexArray(), ib: null, key, bufs: [vbId], P: Q, base: NaN, specs: this.attrSpecs(P, L, s0[1].attrs) };
              this.stats.vaos++;
              vaos.set(key, v); Q.vaoKeys.push(key); slot.mut = v;
              let set = (this.vaosByBuf ??= new Map()).get(vbId); if (!set) this.vaosByBuf.set(vbId, (set = new Set())); set.add(key);
              gl.bindVertexArray(v.vao); this.gs.vao = v.vao;
              for (let i = 0; i < v.specs.length; i += 5) gl.enableVertexAttribArray(v.specs[i]);
            } else if (this.gs.vao !== v.vao) { gl.bindVertexArray(v.vao); this.gs.vao = v.vao; }
          }
        } else if (this.gs.vao !== v.vao) { gl.bindVertexArray(v.vao); this.gs.vao = v.vao; }
        Q.lastVbId = vbId; Q.lastStride = stride; Q.lastBase = base; Q.lastV = v; Q.lastGen = this.vaoGen ?? 0;
        if (v.base !== base) {
          const sp = v.specs;
          gl.bindBuffer(gl.ARRAY_BUFFER, buf);
          for (let i = 0; i < sp.length; i += 5) gl.vertexAttribPointer(sp[i], sp[i + 1], sp[i + 2], sp[i + 3] !== 0, stride, base + sp[i + 4]);
          v.base = base;
        }
        this.curVao = v;
        return true;
      }
    }
    // a UP draw (vertices from memory through the shared upVbo): its VAO found by the stride, no key string per draw
    if (upStride && streams.length === 1) {
      const v = Q.upVaos?.get(upStride);
      if (v && vaos.get(v.key) === v) { if (this.gs.vao !== v.vao) { gl.bindVertexArray(v.vao); this.gs.vao = v.vao; } this.curVao = v; return true; }
    }
    // several streams: the same buffers, strides and offsets as this program's (and layout's) last draw — its VAO
    // again, without building the key (each buffer still gets its pending data uploaded)
    const lm = upStride ? undefined : Q.lastMulti;
    if (lm !== undefined && lm.n === streams.length && vaos.get(lm.v.key) === lm.v) {
      let same = true;
      for (let k = 0; k < streams.length && same; k++) {
        const [n, st] = streams[k], s = dev.streams[n], vb = this.comImpl(s?.vb);
        if (!vb) { same = lm.ids[k] === -1; continue; }
        const div = inst ? streamDivisor(s) : 0, stride = s.stride || st.stride, base = (s.offset ?? 0) + (div !== 0 ? 0 : baseVertex * stride);
        this.glBuffer(vb, 'vb'); // (uploads pending data)
        same = lm.ids[k] === vb.id && lm.strides[k] === stride && lm.bases[k] === base && (lm.divs === null ? 0 : lm.divs[k]) === div;
      }
      if (same) { const v = lm.v; if (this.gs.vao !== v.vao) { gl.bindVertexArray(v.vao); this.gs.vao = v.vao; } this.curVao = v; return true; }
    }
    let key = upStride ? `${Q.vid}|up${upStride}` : `${Q.vid}`;
    const bound = []; // [n, attrs, stride, base, glBuffer, resource id, divisor]
    const ids = upStride ? null : new Array(streams.length).fill(-1), strides = upStride ? null : [], bases = upStride ? null : [];
    let divs = null; // (instance data streams' divisors, by layout stream: none without one)
    for (const [n, st] of streams) {
      if (upStride) { bound.push([n, st.attrs, upStride, 0, this.upVbo, -1]); continue; }
      const s = dev.streams[n], vb = this.comImpl(s?.vb), k = strides.length;
      strides.push(0); bases.push(0);
      if (!vb) continue;
      const div = inst ? streamDivisor(s) : 0, stride = s.stride || st.stride, base = (s.offset ?? 0) + (div !== 0 ? 0 : baseVertex * stride);
      const buf = this.glBuffer(vb, 'vb').buf; // uploads pending data (ARRAY_BUFFER binding is not VAO state)
      key += `|${vb.id}:${stride}:${base}`;
      if (div !== 0) { key += `/${div}`; (divs ??= new Array(streams.length).fill(0))[k] = div; }
      bound.push([n, st.attrs, stride, base, buf, vb.id, div]);
      ids[k] = vb.id; strides[k] = stride; bases[k] = base;
    }
    let v = vaos.get(key);
    if (!v) {
      if (vaos.size >= 8192) this.dropVaos();
      v = { vao: gl.createVertexArray(), ib: null, key, bufs: bound.map((b) => b[5]).filter((x) => x >= 0), P: Q };
      this.stats.vaos++;
      vaos.set(key, v); Q.vaoKeys.push(key);
      if (upStride && streams.length === 1) (Q.upVaos ??= new Map()).set(upStride, v);
      for (const id of v.bufs) { let set = (this.vaosByBuf ??= new Map()).get(id); if (!set) this.vaosByBuf.set(id, (set = new Set())); set.add(key); }
      gl.bindVertexArray(v.vao); this.gs.vao = v.vao;
      for (const [, attrs, stride, base, buf, , div] of bound) {
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        const sp = this.attrSpecs(P, L, attrs);
        for (let i = 0; i < sp.length; i += 5) { gl.enableVertexAttribArray(sp[i]); gl.vertexAttribPointer(sp[i], sp[i + 1], sp[i + 2], sp[i + 3] !== 0, stride, base + sp[i + 4]); if (div) gl.vertexAttribDivisor(sp[i], div); }
      }
    } else if (this.gs.vao !== v.vao) { gl.bindVertexArray(v.vao); this.gs.vao = v.vao; }
    this.curVao = v;
    if (!upStride) Q.lastMulti = { n: streams.length, ids, strides, bases, divs, v };
    return true;
  }
  /**
   * The attribute pointers of `attrs` (one stream's layout) for program P, flat: location, components, GL type,
   * normalized (0/1), offset in the vertex; attributes the program does not read are left out. Cached per program.
   */
  attrSpecs(P, L, attrs) {
    const cache = P.attrSpecs ?? (P.attrSpecs = new Map());
    let sp = cache.get(attrs);
    if (sp) return sp;
    const gl = this.gl, out = [];
    for (const a of attrs) {
      const name = L.code && L.dx9 ? 'a_' + (a.sem ?? FVF_SEM[a.name] ?? a.name) : L.code ? 'a_v' + a.reg : 'a_' + a.name;
      const loc = P.attrNames.indexOf(name);
      if (loc < 0) continue;
      const type = a.type === 'color' || a.type === 'ubyte4' || a.type === 'ubyte4n' ? gl.UNSIGNED_BYTE : a.type === 'short' || a.type === 'shortn' ? gl.SHORT : a.type === 'ushortn' ? gl.UNSIGNED_SHORT : a.type === 'half' ? gl.HALF_FLOAT : gl.FLOAT;
      const norm = a.type === 'color' || a.type === 'ubyte4n' || a.type === 'shortn' || a.type === 'ushortn';
      out.push(loc, a.comps, type, norm ? 1 : 0, a.offset);
    }
    sp = Int32Array.from(out); cache.set(attrs, sp);
    return sp;
  }
  /** Bind an index buffer into the current VAO (element array bindings are VAO state). */
  bindIndices(buf) { if (this.curVao.ib !== buf) { this.gl.bindBuffer(this.gl.ELEMENT_ARRAY_BUFFER, buf); this.curVao.ib = buf; } }
  /** Forget cached VAOs (all, or those of one buffer resource / one program). */
  dropVaos(bufId, P) {
    const keys = bufId !== undefined ? [...(this.vaosByBuf?.get(bufId) ?? [])] : P ? P.vaoKeys ?? [] : [...(this.vaos?.keys() ?? [])];
    for (const k of keys) { const v = this.vaos.get(k); if (!v) continue; if (this.gs.vao === v.vao) { this.gl.bindVertexArray(this.vao); this.gs.vao = this.vao; } this.gl.deleteVertexArray(v.vao); this.vaos.delete(k); if (bufId !== undefined) v.P?.vaoByVb?.delete(bufId); }
    if (bufId !== undefined) this.vaosByBuf?.delete(bufId);
    if (bufId === undefined && !P) { this.vaosByBuf?.clear(); this.vaoGen = (this.vaoGen ?? 0) + 1; }
  }
  glMode(type) { const gl = this.gl; return (this.modeTable ??= [0, gl.POINTS, gl.LINES, gl.LINE_STRIP, gl.TRIANGLES, gl.TRIANGLE_STRIP, gl.TRIANGLE_FAN])[type] ?? gl.TRIANGLES; }
  vertexCount(type, prims) { switch (type) { case PT.POINTLIST: return prims; case PT.LINELIST: return prims * 2; case PT.LINESTRIP: return prims + 1; case PT.TRIANGLELIST: return prims * 3; default: return prims + 2; } }

  /** True when the current non-backbuffer float target (shadow map) can reuse its previous frame's result on a heavily loaded software rasterizer. */
  skipSecondaryFloat() {
    if (this.swShadowPeriod <= 1) return false;
    const dev = this.dev, rt = dev.renderTarget;
    if (!rt || !FLOAT_FORMATS.has(rt.fmt) || dev.backBuffers.includes(rt)) return false;
    const f = this.fbos.get(rt.id);
    if (!f || !f.shadowRendered) return false;
    if (f.shadowFrame === this.frame) return false;
    if ((this.frame - f.shadowFrame) < this.swShadowPeriod) { this.stats.shadowSkips++; return true; }
    return false;
  }
  /** True when consecutive draws with identical GL state may be merged / multi-drawn. */
  canBatch() {
    return !this.noBatchOpt && globalThis.ORTHROS_GL_BATCH !== 0 && this.stats.draws > 64 && !this.sigOn && !this.capturing
      && !this.glValidate && !apiOpt.glCheck && this.dprobe === null && !this.noStateCache && !(globalThis.ORTHROS_GL_FLUSH > 0);
  }
  /** True when all active textures & sampler tables match the snapshot in `B`. */
  sameBatchTex(B, dev) {
    const n = B.texN, tp = B.texPtrs, to = B.texObjs, tsv = B.texSampVer, tlod = B.texLod, dt = dev.textures, sm = dev.api9 ? dev.samplers : dev.tss;
    for (let i = 0; i < n; i++) {
      const s = B.texStages[i];
      if ((dt[s] | 0) !== tp[i]) return false;
      if (((sm?.[s]?.ver) | 0) !== tsv[i]) return false;
      const o = to[i];
      if (o && (o.levelsClean !== true || o.texJob || (o.lod ?? 0) !== tlod[i])) return false;
    }
    return true;
  }
  /** True when `dev` still holds the exact device state captured in `this.batch`. */
  sameBatchState(B, dev) {
    if (this.glCtx.batchDev !== this || dev.renderTarget !== B.rt || dev.depthTarget !== B.ds || dev.programVersion !== B.pv
      || dev.stateVersion !== B.sv || dev.transformVersion !== B.tv || dev.constVersion !== B.cv
      || dev.viewportVersion !== B.vv || dev.lightVersion !== B.lv || dev.viewport !== B.vpo || dev.scissor !== B.sco
      || dev.vsObj !== B.vs || dev.psObj !== B.ps || dev.fvf !== B.fvf || dev.vertexDecl !== B.decl) return false;
    return this.sameBatchTex(B, dev);
  }
  /** Snapshot the current device state into `B` for consecutive draw batching. */
  saveBatchState(B, dev, info, P) {
    this.glCtx.batchDev = this;
    B.rt = dev.renderTarget; B.ds = dev.depthTarget; B.pv = dev.programVersion;
    B.sv = dev.stateVersion; B.tv = dev.transformVersion; B.cv = dev.constVersion;
    B.vsCv = dev.vsConstVersion; B.psCv = dev.psConstVersion;
    B.vv = dev.viewportVersion; B.lv = dev.lightVersion; B.vpo = dev.viewport; B.sco = dev.scissor;
    B.vs = dev.vsObj; B.ps = dev.psObj; B.fvf = dev.fvf; B.decl = dev.vertexDecl;
    B.P = P; B.info = info; B.L = info.L;
    const ls = info.L.layout.streams;
    B.s0Attrs = ls ? ls.get(0)?.attrs : info.L.layout.attrs;
    const s0 = dev.streams[0];
    B.stride = (s0?.stride || (ls ? ls.get(0)?.stride : info.L.layout.stride) || 0) | 0;
    B.rsObj = dev.rs; B.rsVer = dev.rs?.ver | 0;
    for (let i = 0; i < 8; i++) B.tssVer[i] = (dev.tss[i]?.ver) | 0;
    if (P.ffCanInst) {
      const tsv = dev.transformSlotVersion, tall = dev.transformAllVersion;
      B.viewVer = Math.max(tsv.get(TS_VIEW) ?? 0, tall);
      B.projVer = Math.max(tsv.get(TS_PROJECTION) ?? 0, tall);
      for (let m = P.uboTexMask; m !== 0; m &= m - 1) {
        const i = 31 - Math.clz32(m & -m);
        B.texMatVer[i] = Math.max(tsv.get(TS_TEXTURE0 + i) ?? 0, tall);
      }
    }
    const tp = B.texPtrs ?? (B.texPtrs = new Int32Array(16)), ts = B.texStages ?? (B.texStages = new Uint8Array(16)), to = B.texObjs ?? (B.texObjs = new Array(16)), tsv = B.texSampVer ?? (B.texSampVer = new Int32Array(16)), tlod = B.texLod ?? (B.texLod = new Int32Array(16));
    const sm = dev.api9 ? dev.samplers : dev.tss;
    const act = info.actStages;
    let tn = 0;
    if (act) {
      for (let k = 0; k < act.length; k++) {
        const i = act[k];
        if (!info.stages[i].bound) continue;
        ts[tn] = i; const p = dev.textures[i] | 0; tp[tn] = p; const o = p ? this.comImpl(p) : null; to[tn] = o; tsv[tn] = (sm?.[i]?.ver) | 0; tlod[tn] = o ? (o.lod ?? 0) : 0; tn++;
      }
    } else {
      for (let i = 0; i < info.stages.length; i++) {
        if (!info.stages[i].bound) continue;
        ts[tn] = i; const p = dev.textures[i] | 0; tp[tn] = p; const o = p ? this.comImpl(p) : null; to[tn] = o; tsv[tn] = (sm?.[i]?.ver) | 0; tlod[tn] = o ? (o.lod ?? 0) : 0; tn++;
      }
    }
    B.texN = tn;
  }
  /** Try extending or promoting the pending indexed batch via StaticGeoPool (+TexArray) or Auto-Instancing. */
  tryExtendIndexedBatch(B, dev, type, start, count, baseVertex) {
    const P = B.P;
    if (!P) return false;
    // Common invariant across all extended batch kinds: same target, depth, program, viewport, lights, shaders/layout
    if (dev.renderTarget !== B.rt || dev.depthTarget !== B.ds || dev.programVersion !== B.pv
      || dev.viewportVersion !== B.vv || dev.lightVersion !== B.lv || dev.viewport !== B.vpo || dev.scissor !== B.sco
      || dev.vsObj !== B.vs || dev.psObj !== B.ps || dev.fvf !== B.fvf || dev.vertexDecl !== B.decl) return false;
    const vc = this.vertexCount(type, count);
    // Branch A: StaticGeoPool + optional TEXTURE_2D_ARRAY (kind 1 -> 3 or kind 3 -> 3)
    if ((B.kind === 1 || B.kind === 3) && globalThis.ORTHROS_GL_STATIC_POOL !== 0
      && (type === PT.TRIANGLELIST || type === PT.LINELIST)
      && dev.transformVersion === B.tv && dev.constVersion === B.cv) {
      if (this.tryExtendStaticPool(B, dev, start, vc, baseVertex)) return true;
      if (B.kind === 3) return false;
    }
    // Branch B: SM2 vsConst-only same-mesh auto-instancing (kind 1 [n=1] -> 4 or kind 4 -> 4)
    if (((B.kind === 1 && B.n === 1) || B.kind === 4) && globalThis.ORTHROS_GL_INST !== 0
      && this.useUbo && !P.isFallback && dev.api9 && dev.vsObj && !P.hasIbOrBump && ((P.uboMask & 8) || P.cs?.[0] || B.progDeferred)
      && dev.stateVersion === B.sv && dev.transformVersion === B.tv && dev.psConstVersion === B.psCv) {
      if (this.tryExtendInstVc(B, dev, start, vc, baseVertex)) return true;
      if (B.kind === 4) return false;
    }
    // Branch C: FF world[0]-only same-mesh auto-instancing (kind 1 [n=1] -> 5 or kind 5 -> 5)
    if (((B.kind === 1 && B.n === 1) || B.kind === 5) && globalThis.ORTHROS_GL_INST !== 0
      && this.useUbo && !P.isFallback && P.ffCanInst
      && dev.stateVersion === B.sv && dev.constVersion === B.cv) {
      if (this.tryExtendInstFf(B, dev, start, vc, baseVertex)) return true;
    }
    return false;
  }
  /** Branch A: merge static-buffer draws of the same stride (and optionally varying identical-format 2D textures). */
  tryExtendStaticPool(B, dev, start, vc, baseVertex) {
    const P = B.P, sp = this.staticPool, ta = this.texArrPool;
    const s0 = dev.streams[0], vb = s0?.vb ? this.comImpl(s0.vb) : null, ib = dev.indices.ib ? this.comImpl(dev.indices.ib) : null;
    const stride = (s0?.stride || B.stride) | 0, vbOff = s0?.offset ?? 0;
    if (!vb || !ib || stride !== B.stride || stride <= 0 || (vbOff % stride) !== 0) return false;
    if ((vb.dirty && this.buffers.has(vb.id)) || (ib.dirty && this.buffers.has(ib.id))) return false;
    if (!sp.canPoolVb(vb, stride) || !sp.canPoolIb(ib)) return false;
    const idxBytes1 = ib.fmt === FMT.INDEX16 ? 2 : 4;
    if (start < 0 || vc <= 0 || (start + vc) * idxBytes1 > ib.length) return false;
    if (B.kind === 1) {
      if (B.vb0.dirty || B.ib.dirty || !sp.canPoolVb(B.vb0, stride) || !sp.canPoolIb(B.ib) || (B.vb0Off % stride) !== 0) return false;
      for (let k = 0; k < B.n; k++) {
        if (B.counts[k] <= 0 || B.offsets[k] < 0 || B.offsets[k] + B.counts[k] * B.idxBytes > B.ib.length) return false;
      }
    }
    const svDiff = dev.stateVersion !== B.sv;
    if (svDiff) {
      if (dev.rs !== B.rsObj || (dev.rs.ver | 0) !== B.rsVer) return false;
      for (let i = 0; i < 8; i++) if (((dev.tss[i]?.ver) | 0) !== B.tssVer[i]) return false;
    }
    const sm = dev.api9 ? dev.samplers : dev.tss, dt = dev.textures;
    const varN = B.kind === 3 ? B.varN : 0;
    const curVarTex0 = null, curVarTex1 = null;
    let vTex0 = curVarTex0, vTex1 = curVarTex1;
    let newN = 0, newS0 = -1, newS1 = -1, newKey0 = '', newKey1 = '', newT0_0 = null, newT1_0 = null, newT0_1 = null, newT1_1 = null;
    let anyTexDiff = false;
    const allowTa = globalThis.ORTHROS_GL_TEX_ARRAY !== 0 && this.useUbo && !P.isFallback && !P.hasIbOrBump && ta.maxLayers >= 16;
    for (let i = 0; i < B.texN; i++) {
      const s = B.texStages[i];
      if (((sm?.[s]?.ver) | 0) !== B.texSampVer[i]) return false;
      if (varN > 0 && B.varStages[0] === s) {
        const tex = this.comImpl(dt[s]);
        if (!tex || (tex.lod ?? 0) !== B.texLod[i]) return false;
        const spec = ta.specOf(this, tex);
        if (!spec || spec.key !== B.varSpecKey[0]) return false;
        vTex0 = tex; anyTexDiff = true;
      } else if (varN > 1 && B.varStages[1] === s) {
        const tex = this.comImpl(dt[s]);
        if (!tex || (tex.lod ?? 0) !== B.texLod[i]) return false;
        const spec = ta.specOf(this, tex);
        if (!spec || spec.key !== B.varSpecKey[1]) return false;
        vTex1 = tex; anyTexDiff = true;
      } else if ((dt[s] | 0) === B.texPtrs[i]) {
        const o = B.texObjs[i];
        if (o && (o.levelsClean !== true || o.texJob || (o.lod ?? 0) !== B.texLod[i])) return false;
      } else {
        anyTexDiff = true;
        if (!allowTa || varN + newN >= 2) return false;
        const tex = this.comImpl(dt[s]), tex0 = B.texObjs[i];
        if (!tex || !tex0 || tex0.levelsClean !== true || tex0.texJob || (tex0.lod ?? 0) !== B.texLod[i] || (tex.lod ?? 0) !== B.texLod[i]) return false;
        const spec0 = ta.specOf(this, tex0), spec1 = ta.specOf(this, tex);
        if (!spec0 || !spec1 || spec0.key !== spec1.key) return false;
        if (newN === 0) { newS0 = s; newKey0 = spec0.key; newT0_0 = tex0; newT1_0 = tex; }
        else { newS1 = s; newKey1 = spec0.key; newT0_1 = tex0; newT1_1 = tex; }
        newN++;
      }
    }
    // If stateVersion moved without any active texture changing, treat as a real state change and flush.
    if (svDiff && !anyTexDiff) return false;
    // Ensure static IB render-side copy exists and covers the requested index spans (uploads & acks fresh IB without flushing the open batch)
    if (B.kind === 1) {
      const gIb0 = this.buffers.get(B.ib.id);
      if (!gIb0?.ibCopy) return false;
      for (let k = 0; k < B.n; k++) {
        if (B.offsets[k] + B.counts[k] * B.idxBytes > gIb0.ibCopy.byteLength) return false;
      }
    }
    const gIb = this.glBuffer(ib, 'ib');
    if (!gIb?.ibCopy || (start + vc) * idxBytes1 > gIb.ibCopy.byteLength) return false;
    // Ensure static VBs in same slab
    let e0 = null, slab = B.kind === 3 ? B.spSlab : null, bias0 = 0;
    if (B.kind === 1) {
      e0 = sp.ensureVb(this, B.vb0, stride);
      if (!e0) return false;
      bias0 = e0.vertOff + ((B.vb0Off / stride) | 0) + B.base;
      if (bias0 < 0) return false;
      slab = e0.slab;
    }
    const e1 = sp.ensureVb(this, vb, stride);
    if (!e1 || e1.slab !== slab) return false;
    const bias1 = e1.vertOff + ((vbOff / stride) | 0) + baseVertex;
    if (bias1 < 0) return false;
    // Resolve TexArray layers if any stage varies (glTexture uploads & acks; TexArrayPool never reads guest memory)
    const totalVar = varN + newN;
    let l0_1 = 0, l1_1 = 0, nl0_0 = 0, nl1_0 = 0;
    let slabNew0 = null, slabNew1 = null;
    if (totalVar > 0) {
      if (varN > 0) {
        const le = ta.ensureLayer(this, vTex0);
        if (!le || le.slab !== B.varSlab[0]) return false;
        l0_1 = le.layer;
      }
      if (varN > 1) {
        const le = ta.ensureLayer(this, vTex1);
        if (!le || le.slab !== B.varSlab[1]) return false;
        l1_1 = le.layer;
      }
      if (newN > 0) {
        const le0 = ta.ensureLayer(this, newT0_0), le1 = ta.ensureLayer(this, newT1_0);
        if (!le0 || !le1 || le0.slab !== le1.slab) return false;
        slabNew0 = le0.slab;
        if (varN === 0) { nl0_0 = le0.layer; l0_1 = le1.layer; } else { nl1_0 = le0.layer; l1_1 = le1.layer; }
      }
      if (newN > 1) {
        const le0 = ta.ensureLayer(this, newT0_1), le1 = ta.ensureLayer(this, newT1_1);
        if (!le0 || !le1 || le0.slab !== le1.slab) return false;
        slabNew1 = le0.slab; nl1_0 = le0.layer; l1_1 = le1.layer;
      }
      // Guard against duplicate vb.id with conflicting per-vertex layers within one TexArray batch
      const key1 = (l0_1 << 16) | l1_1;
      if (B.kind === 1) {
        const key0 = (nl0_0 << 16) | nl1_0;
        if (vb.id === B.vb0.id && key1 !== key0) return false;
      } else if (varN === 0) {
        const key0 = (nl0_0 << 16) | nl1_0;
        if (key1 !== key0) {
          for (let j = 0; j < B.spCount; j++) if (B.spItems[j].vbId === vb.id) return false;
        }
      } else {
        const prev = B.spVbLayers.get(vb.id);
        if (prev !== undefined) {
          const updatedPrev = newN === 0 ? prev : ((prev & 0xffff0000) | nl1_0);
          if (updatedPrev !== key1) return false;
        }
      }
    }
    // Compile TexArray program variant last (only after all cheap checks passed)
    let taProg = B.kind === 3 ? B.varProg : null;
    if (newN > 0) {
      const cand = [varN > 0 ? B.varStages[0] : newS0, varN > 0 ? newS0 : newS1];
      taProg = this.getTexArrayProg(P, cand, totalVar);
      if (!taProg) return false;
    }
    // Commit promotion / append
    P.usedStaticPool = true; P.prefInst = null; P.prefInstFf = null;
    const items = B.spItems;
    const pushItem = (idx, vbId, entry, itemIb, itemStart, itemVc, itemBias, il0, il1) => {
      let it = items[idx];
      if (!it) it = items[idx] = { vbId: 0, entry: null, ib: null, start: 0, vc: 0, vertBias: 0, l0: 0, l1: 0 };
      it.vbId = vbId; it.entry = entry; it.ib = itemIb; it.start = itemStart; it.vc = itemVc; it.vertBias = itemBias; it.l0 = il0; it.l1 = il1;
    };
    if (B.kind === 1) {
      B.kind = 3; B.spSlab = slab; B.spCount = 0; B.spVbLayers.clear();
      B.varN = totalVar; B.varProg = taProg;
      if (newN > 0) { B.varStages[0] = newS0; B.varSpecKey[0] = newKey0; B.varSlab[0] = slabNew0; }
      if (newN > 1) { B.varStages[1] = newS1; B.varSpecKey[1] = newKey1; B.varSlab[1] = slabNew1; }
      const div = B.idxBytes === 2 ? 1 : 2;
      for (let j = 0; j < B.n; j++) pushItem(B.spCount++, B.vb0.id, e0, B.ib, B.offsets[j] >>> div, B.counts[j], bias0, nl0_0, nl1_0);
      if (totalVar > 0) B.spVbLayers.set(B.vb0.id, (nl0_0 << 16) | nl1_0);
    } else if (newN > 0) {
      B.varProg = taProg;
      if (varN === 0) {
        B.varStages[0] = newS0; B.varSpecKey[0] = newKey0; B.varSlab[0] = slabNew0;
        if (newN > 1) { B.varStages[1] = newS1; B.varSpecKey[1] = newKey1; B.varSlab[1] = slabNew1; }
        B.spVbLayers.clear();
        const k0 = (nl0_0 << 16) | nl1_0;
        for (let j = 0; j < B.spCount; j++) { items[j].l0 = nl0_0; items[j].l1 = nl1_0; B.spVbLayers.set(items[j].vbId, k0); }
      } else {
        B.varStages[1] = newS0; B.varSpecKey[1] = newKey0; B.varSlab[1] = slabNew0;
        for (let j = 0; j < B.spCount; j++) { items[j].l1 = nl1_0; B.spVbLayers.set(items[j].vbId, (items[j].l0 << 16) | nl1_0); }
      }
      B.varN = totalVar;
    }
    pushItem(B.spCount++, vb.id, e1, ib, start, vc, bias1, l0_1, l1_1);
    if (B.varN > 0) B.spVbLayers.set(vb.id, (l0_1 << 16) | l1_1);
    return true;
  }
  /** Branch B: auto-instance consecutive SM2 draws of the exact same mesh differing only in <= 16 vsConst vec4s. */
  tryExtendInstVc(B, dev, start, vc, baseVertex) {
    if (baseVertex !== B.base || dev.indices.ib !== B.ibPtr || dev.streams[0]?.vb !== B.vb0Ptr
      || (dev.streams[0]?.offset ?? 0) !== B.vb0Off || (dev.streams[0]?.stride ?? 0) !== B.vb0Stride
      || B.ib.dirty || (B.vb0 && B.vb0.dirty) || start * B.idxBytes !== B.offsets[0] || vc !== B.counts[0]) return false;
    if (!this.sameBatchTex(B, dev)) return false;
    const P = B.P, useUboVc = (P.uboMask & 8) !== 0;
    let origU, curU, lim;
    if (useUboVc) {
      const u = this.glCtx.uboVC;
      if (!u || u.src !== dev.vsConst) return false;
      origU = u.gpuU32; curU = u.srcU;
      lim = Math.min(P.constLim?.[0] ?? u.floats, dev.vsConst.length, u.floats);
    } else if (B.progDeferred) {
      if (B.d0VcSrc !== dev.vsConst) return false;
      origU = B.d0VcU32;
      let vu = this.vsConstU32;
      if (!vu || vu.buffer !== dev.vsConst.buffer || vu.byteOffset !== dev.vsConst.byteOffset || vu.length !== dev.vsConst.length) {
        vu = this.vsConstU32 = new Uint32Array(dev.vsConst.buffer, dev.vsConst.byteOffset, dev.vsConst.length);
      }
      curU = vu;
      lim = B.d0VcLim;
    } else {
      const origC = P.cs?.[0];
      if (!origC || origC.src !== dev.vsConst) return false;
      origU = origC.seen; curU = origC.srcU; lim = this.constHi(0, dev.vsConst, origU.length);
    }
    let rMin = lim, rMax = -1;
    for (let i = 0; i < lim; i++) {
      if (origU[i] !== curU[i]) {
        const r = i >> 2;
        if (r < rMin) rMin = r;
        if (r > rMax) rMax = r;
      }
    }
    if (rMin > rMax) {
      if (B.kind !== 4 || B.instN >= B.instMax) return false;
      const base = B.instR0 * 4, len = B.instK * 4;
      B.instU32.set(curU.subarray(base, base + len), B.instN * len);
      B.instN++;
      return true;
    }
    const maxInstV = this.instMaxVec4s;
    if (B.kind === 1) {
      const r0 = rMin & ~3, K = (((rMax - r0) >> 2) + 1) << 2;
      if (K > 16) return false;
      const P_inst = this.getInstVcProg(P, r0, K);
      if (!P_inst || !P_inst.u('u_inst[0]')) return false;
      const base = r0 * 4, len = K * 4;
      B.instU32.set(origU.subarray(base, base + len), 0);
      B.instU32.set(curU.subarray(base, base + len), len);
      B.kind = 4; B.instN = 2; B.instR0 = r0; B.instK = K; B.instMax = (maxInstV / K) | 0; B.instProg = P_inst;
      return true;
    }
    // Existing kind 4 batch: check if diff falls in [instR0 .. instR0 + instK) or widen up to K <= 16
    let r0 = B.instR0, K = B.instK;
    if (rMin < r0 || rMax >= r0 + K) {
      const nr0 = Math.min(r0, rMin) & ~3, nrMax = Math.max(r0 + K - 1, rMax);
      const nK = (((nrMax - nr0) >> 2) + 1) << 2;
      const nMax = (maxInstV / nK) | 0;
      if (nK > 16 || B.instN + 1 > nMax) return false;
      const P_inst = this.getInstVcProg(P, nr0, nK);
      if (!P_inst || !P_inst.u('u_inst[0]')) return false;
      const oldLen = K * 4, newLen = nK * 4, lead = (r0 - nr0) * 4, tail = ((nr0 + nK) - (r0 + K)) * 4;
      const dst = B.instU32;
      for (let j = B.instN - 1; j >= 0; j--) {
        const sOff = j * oldLen, dOff = j * newLen;
        dst.copyWithin(dOff + lead, sOff, sOff + oldLen);
        if (lead > 0) dst.set(origU.subarray(nr0 * 4, r0 * 4), dOff);
        if (tail > 0) dst.set(origU.subarray((r0 + K) * 4, (nr0 + nK) * 4), dOff + lead + oldLen);
      }
      r0 = B.instR0 = nr0; K = B.instK = nK; B.instMax = nMax; B.instProg = P_inst;
    }
    if (B.instN >= B.instMax) return false;
    const base = r0 * 4, len = K * 4;
    B.instU32.set(curU.subarray(base, base + len), B.instN * len);
    B.instN++;
    return true;
  }
  /** Branch C: auto-instance consecutive non-skinned FF draws of the exact same mesh differing only in TS_WORLD. */
  tryExtendInstFf(B, dev, start, vc, baseVertex) {
    if (baseVertex !== B.base || dev.indices.ib !== B.ibPtr || dev.streams[0]?.vb !== B.vb0Ptr
      || (dev.streams[0]?.offset ?? 0) !== B.vb0Off || (dev.streams[0]?.stride ?? 0) !== B.vb0Stride
      || B.ib.dirty || (B.vb0 && B.vb0.dirty) || start * B.idxBytes !== B.offsets[0] || vc !== B.counts[0]) return false;
    if (!this.sameBatchTex(B, dev)) return false;
    const P = B.P, tsv = dev.transformSlotVersion, tall = dev.transformAllVersion;
    if (Math.max(tsv.get(TS_VIEW) ?? 0, tall) !== B.viewVer || Math.max(tsv.get(TS_PROJECTION) ?? 0, tall) !== B.projVer) return false;
    for (let m = P.uboTexMask; m !== 0; m &= m - 1) {
      const i = 31 - Math.clz32(m & -m);
      if (Math.max(tsv.get(TS_TEXTURE0 + i) ?? 0, tall) !== B.texMatVer[i]) return false;
    }
    if (B.kind === 1) {
      const P_inst = this.getInstFfProg(P);
      if (!P_inst || !P_inst.u('u_inst[0]')) return false;
      const u = this.glCtx.uboFF;
      if (!u) return false;
      B.instF32.set(u.f32.subarray(0, 16), 0);
      B.kind = 5; B.instN = 1; B.instK = 4; B.instMax = (this.instMaxVec4s / 4) | 0; B.instProg = P_inst;
    }
    if (B.instN >= B.instMax) return false;
    const w0 = dev.transforms.get(TS_WORLD) ?? IDENTITY;
    B.instF32.set(w0, B.instN * 16);
    B.instN++;
    return true;
  }
  /** Emit any pending batched draw calls before a state/resource change or present. */
  flushBatch() {
    if (this.glCtx.batchDev && this.glCtx.batchDev !== this) this.glCtx.batchDev.flushBatch();
    const B = this.batch;
    if (!B || !B.kind) return;
    const kind = B.kind, n = B.n, deferred = B.progDeferred;
    const upBytes = B.upBytes, upVerts = B.upVerts;
    const spCount = B.spCount, varN = B.varN;
    const instN = B.instN;
    B.kind = 0; B.n = 0; B.progDeferred = false;
    B.upBytes = 0; B.upVerts = 0;
    B.spCount = 0; B.spVbLayers.clear(); B.varN = 0;
    B.instN = 0;
    if (this.glCtx.batchDev === this) this.glCtx.batchDev = null;
    const gl = this.gl, gs = this.gs;
    try {
      if (this.probe?.hot) this.probe.draw();
      if (kind === 1) {
        if (B.P && gs.prog !== B.P.prog) { gl.useProgram(B.P.prog); gs.prog = B.P.prog; }
        if (deferred && B.P) this.syncSnapConsts(B.P, B, -1, 0);
        if (n === 1) gl.drawElements(B.mode, B.counts[0], B.idxType, B.offsets[0]);
        else if (n > 1) this.multiDraw.multiDrawElementsWEBGL(B.mode, B.counts, 0, B.idxType, B.offsets, 0, n);
      } else if (kind === 2 && upBytes > 0) {
        gl.bindBuffer(gl.ARRAY_BUFFER, this.upVbo);
        this.streamData(gl.ARRAY_BUFFER, B.upBuf.subarray(0, upBytes), upBytes);
        if (this.bindAttributes(B.upP, B.upL, B.upStride)) gl.drawArrays(gl.TRIANGLES, 0, upVerts);
      } else if (kind === 3 && spCount > 0) {
        const items = B.spItems, slab = B.spSlab;
        const P = varN > 0 ? B.varProg : B.P;
        if (varN > 0) {
          for (let i = 0; i < spCount; i++) this.staticPool.ensureLayers(this, items[i].entry, items[i].l0, items[i].l1);
          if (gs.prog !== P.prog) { gl.useProgram(P.prog); gs.prog = P.prog; }
          if (!(P.uboMask & 24)) { if (deferred) this.syncSnapConsts(P, B, -1, 0); else this.syncAltConsts(P, B.P, -1, 0); }
          for (let k = 0; k < varN; k++) {
            const s = B.varStages[k], arrTex = B.varSlab[k].tex;
            if (gs.tex[s] !== arrTex) {
              if (gs.active !== s) { gl.activeTexture(gl.TEXTURE0 + s); gs.active = s; }
              gl.bindTexture(gl.TEXTURE_2D_ARRAY, arrTex);
              gs.tex[s] = arrTex;
            }
          }
        } else {
          if (gs.prog !== P.prog) { gl.useProgram(P.prog); gs.prog = P.prog; }
          if (deferred && !(P.uboMask & 24)) this.syncSnapConsts(P, B, -1, 0);
        }
        const poolVao = this.staticPool.getVao(this, slab, P, B.L, B.s0Attrs, varN > 0);
        if (gs.vao !== poolVao.vao) { gl.bindVertexArray(poolVao.vao); gs.vao = poolVao.vao; }
        this.curVao = poolVao;
        const rec = this.staticPool.getMergedIb(this, slab, poolVao, items, spCount);
        if (rec) {
          if (poolVao.ib !== rec.buf) { gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, rec.buf); poolVao.ib = rec.buf; }
          gl.drawElements(B.mode, rec.totalIndices, gl.UNSIGNED_INT, 0);
        }
      } else if ((kind === 4 || kind === 5) && instN > 0) {
        const floats = instN * B.instK * 4, P_inst = B.instProg;
        if (gs.prog !== P_inst.prog) { gl.useProgram(P_inst.prog); gs.prog = P_inst.prog; }
        const uInstLoc = P_inst.u('u_inst[0]');
        if (uInstLoc) gl.uniform4fv(uInstLoc, B.instF32, 0, floats);
        if (kind === 4 && !(P_inst.uboMask & 24)) {
          if (deferred) this.syncSnapConsts(P_inst, B, B.instR0, B.instK);
          else this.syncAltConsts(P_inst, B.P, B.instR0, B.instK);
        }
        if (instN === 1) gl.drawElements(B.mode, B.counts[0], B.idxType, B.offsets[0]);
        else gl.drawElementsInstanced(B.mode, B.counts[0], B.idxType, B.offsets[0], instN);
      }
    } catch (err) {
      this.noteGlError(0);
      this.log(`d3d-webgl: batch flush error: ${err?.message ?? err}`);
    }
  }
  /** Record a GL/shader/batch error in device stats and mirror it into telemetry stats.gpu. */
  noteGlError(code = 0) {
    this.stats.errors++;
    this.stats.glErrors = (this.stats.glErrors ?? 0) + 1;
    if (code) this.stats.lastGlError = code;
    if (this.stats.gpu) {
      this.stats.gpu.glErrors = this.stats.glErrors;
      if (code) this.stats.gpu.lastGlError = code;
    }
  }

  /** GL error check after the first draws (diagnostics for the log) */
  checkErrors(where) {
    if (this.stats.draws > 64) return;
    const e = this.gl.getError();
    if (e) { this.noteGlError(e); this.log(`d3d-webgl: GL error 0x${e.toString(16)} after ${where} (draw ${this.stats.draws})`); }
  }
  drawPrimitive(type, start, count) {
    if (this.glCtx.batchDev) this.glCtx.batchDev.flushBatch();
    if (this.skipSecondaryFloat()) return;
    const gl = this.gl;
    if (this.fakeFlicker && this.fakeSkip()) return; // (debugging: ORTHROS_FAKE_FLICKER)
    const info = this.program(); const P = info.p;
    if ((P.failed || P.building) && !this.drawable(P)) return;
    this.applyState(P, info, type, count, -1);
    const vc = this.vertexCount(type, count);
    let vbSlice = null, adjStart = start;
    const streams = info.L.layout.streamList ?? (info.L.layout.streamList = info.L.layout.streams ? [...info.L.layout.streams] : [[0, { attrs: info.L.layout.attrs, stride: info.L.layout.stride }]]);
    if (streams.length === 1) {
      const s0 = streams[0], s = this.dev.streams[s0[0]], vb = s ? this.comImpl(s.vb) : null;
      if (vb && (vb.usage & 0x200)) {
        const str = s.stride || s0[1].stride, off = s.offset ?? 0;
        if (str > 0) {
          vbSlice = this.tryDynSlice(vb, 'vb', off + start * str, off + (start + vc) * str, off + start * str, str);
          if (vbSlice) adjStart = start - ((vbSlice.byteBias - off) / str);
        }
      }
    }
    if (!this.bindAttributes(P, info.L, 0, vbSlice ? start - adjStart : 0, false, vbSlice)) return;
    if (this.capturing) {
      const st = this.dev.streams[0], vb = this.comImpl(st.vb);
      const stride = st.stride || info.L.layout.stride || 0;
      const vtx = (i) => { if (!vb) return '?'; const a = vb.mem + (st.offset ?? 0) + (start + i) * stride; const L = info.L.layout; const dif = L.attrs?.find((x) => x.name === 'diffuse'), t0 = L.attrs?.find((x) => x.name === 'tex0'); return Array.from({ length: 3 }, (_, k) => this.mem.readF32(a + 4 * k).toFixed(1)).join(',') + (dif ? ' c=' + (this.mem.read32(a + dif.offset) >>> 0).toString(16) : '') + (t0 ? ' uv=' + this.mem.readF32(a + t0.offset).toFixed(3) + ',' + this.mem.readF32(a + t0.offset + 4).toFixed(3) : ''); };
      const nv = Math.min(12, vc);
      this.log(`d3d-webgl: [cap] drawPrimitive type ${type} start ${start} prims ${count} ${Array.from({ length: nv }, (_, i) => `v${i}=(${vtx(i)})`).join(' ')} world=${Array.from(this.dev.transforms.get(TS_WORLD) ?? IDENTITY).map((x) => +x.toPrecision(3)).join(',')} view=${Array.from(this.dev.transforms.get(TS_VIEW) ?? IDENTITY).map((x) => +x.toPrecision(3)).join(',')} proj=${Array.from(this.dev.transforms.get(TS_PROJECTION) ?? IDENTITY).map((x) => +x.toPrecision(7)).join(',')}`);
    }
    if (this.glValidate && (this.stats.draws < 3000 || this.stats.draws % 97 === 0)) this.validateGlState();
    if (this.dprobe !== null) this.dprobe.before(this, P, type, start, count); // (the draw probe: its target copied before and after: draw-probe.js)
    if (this.probe?.hot) this.probe.draw();
    gl.drawArrays(this.glMode(type), adjStart, vc);
    if (this.dprobe !== null) this.dprobe.after(this, P);
    this.stats.draws++; this.frameDraws++; if (globalThis.ORTHROS_GL_FLUSH > 0) this.flushEarly();
    if (this.capturing) this.dumpTarget('dp');
    if (this.stats.draws <= 64) this.checkErrors(`drawPrimitive(${type}, ${start}, ${count}) program ${P.key.slice(0, 60)} attrs ${P.attrNames.join(',')}`); // (the message is built only while it is checked)
    if (this.stats.draws <= 2) this.debugDraw(P, info);
  }
  /** first-draws diagnostics: viewport, attribute setup, vertex 0, a pixel after the draw */
  debugDraw(P, info) {
    const gl = this.gl, dev = this.dev, mem = this.mem;
    const s = dev.streams[0], vb = this.comImpl(s.vb);
    const v0 = vb ? Array.from({ length: 7 }, (_, i) => mem.readF32(vb.mem + (s.offset ?? 0) + 4 * i).toFixed(2)).join(',') : '-';
    const attrs = P.attrNames.map((n, i) => `${n}:${gl.getVertexAttrib(i, gl.VERTEX_ATTRIB_ARRAY_ENABLED) ? gl.getVertexAttrib(i, gl.VERTEX_ATTRIB_ARRAY_SIZE) + '/' + gl.getVertexAttrib(i, gl.VERTEX_ATTRIB_ARRAY_STRIDE) : 'off'}`).join(' ');
    // (a float target is not read as bytes: a GL error)
    const fl = !!this.fbos.get((dev.renderTarget ?? dev.backBuffers[0])?.id)?.fl, px = new Uint8Array(4), px2 = new Uint8Array(4);
    if (!fl) gl.readPixels(60, gl.drawingBufferHeight - 61, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const vp = gl.getParameter(gl.VIEWPORT);
    if (!fl) gl.readPixels(20, 20, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px2);
    this.log(`d3d-webgl: state depth=${gl.getParameter(gl.DEPTH_TEST)}/${gl.getParameter(gl.DEPTH_FUNC)} mask=${gl.getParameter(gl.DEPTH_WRITEMASK)} cull=${gl.getParameter(gl.CULL_FACE)} blend=${gl.getParameter(gl.BLEND)} scissor=${gl.getParameter(gl.SCISSOR_TEST)} cmask=${gl.getParameter(gl.COLOR_WRITEMASK)} range=${gl.getParameter(gl.DEPTH_RANGE)} fb=${gl.getParameter(gl.FRAMEBUFFER_BINDING)} prog=${gl.getParameter(gl.CURRENT_PROGRAM) === P.prog} vao=${gl.getParameter(gl.VERTEX_ARRAY_BINDING) === this.vao} pixel(20,20gl)=${Array.from(px2).join(',')} v1=[${vb ? Array.from({ length: 4 }, (_, i) => mem.readF32(vb.mem + 28 + 4 * i).toFixed(1)).join(',') : '-'}] v2=[${vb ? Array.from({ length: 4 }, (_, i) => mem.readF32(vb.mem + 56 + 4 * i).toFixed(1)).join(',') : '-'}]`);
    this.log(`d3d-webgl: draw ${this.stats.draws}: viewport ${Array.from(vp).join(',')} buffer ${gl.drawingBufferWidth}x${gl.drawingBufferHeight} attrs ${attrs} v0=[${v0}] stride=${s.stride} pixel(60,60)=${Array.from(px).join(',')} active=${gl.getProgramParameter(P.prog, gl.ACTIVE_ATTRIBUTES)} err=${gl.getError()}`);
    void info;
  }
  drawIndexedPrimitive(type, minIdx, numV, start, count, baseVertex = this.dev.indices.base) {
    const gl = this.gl, dev = this.dev, B = this.batch;
    if (this.fakeFlicker && this.fakeSkip()) return; // (debugging: ORTHROS_FAKE_FLICKER)
    if (this.skipSecondaryFloat()) return;
    // Fast-path: merge consecutive indexed draws (identical state, static geo pool + TexArray, or auto-instancing)
    if (B.kind && this.glCtx.batchDev === this && !dev.freqMask && type === B.d3dType) {
      if (B.kind === 1 && (baseVertex | 0) === B.base
        && dev.indices.ib === B.ibPtr && dev.streams[0]?.vb === B.vb0Ptr
        && (dev.streams[0]?.offset ?? 0) === B.vb0Off && (dev.streams[0]?.stride ?? 0) === B.vb0Stride
        && !B.ib.dirty && (!B.vb0 || !B.vb0.dirty) && this.sameBatchState(B, dev)) {
        const vc = this.vertexCount(type, count), bo = start * B.idxBytes, last = B.n - 1;
        if (bo === B.offsets[last] + B.counts[last] * B.idxBytes) {
          B.counts[last] += vc;
          this.stats.draws++; this.stats.batchedDraws++; this.frameDraws++;
          return;
        }
        if (this.multiDraw && B.n < 256) {
          B.counts[B.n] = vc; B.offsets[B.n] = bo; B.n++;
          this.stats.draws++; this.stats.batchedDraws++; this.frameDraws++;
          return;
        }
      }
      if ((B.kind === 1 || B.kind >= 3) && this.tryExtendIndexedBatch(B, dev, type, start, count, baseVertex | 0)) {
        this.stats.draws++; this.stats.batchedDraws++; this.frameDraws++;
        return;
      }
    }
    if (B.kind || this.glCtx.batchDev) this.flushBatch();
    const ib = this.comImpl(dev.indices.ib); if (!ib) return;
    const info = this.program(); const P = info.p;
    if ((P.failed || P.building) && !this.drawable(P)) return;
    const inst = dev.freqMask ? instanceCount(dev) : -1; // (hardware instancing, d3d9-shaders.js: the instances drawn; -1 no stream frequency set)
    const singleStream0 = !info.L.layout.streams || (info.L.layout.streams.size === 1 && info.L.layout.streams.has(0));
    const s0Peek = singleStream0 ? dev.streams[0] : null;
    const vb0Peek = s0Peek ? this.comImpl(s0Peek.vb) : null;
    const deferProg = inst < 0 && singleStream0 && this.canBatch()
      && (type === PT.TRIANGLELIST || type === PT.LINELIST)
      && dev.api9 && dev.vsObj && this.useUbo && !P.isFallback && (P.uboMask & 1) !== 0 && (P.uboMask & 2) === 0
      && !P.hasIbOrBump && !P.usedStaticPool && P.instProgs?.size > 0
      && !(ib.usage & 0x200) && !(vb0Peek && (vb0Peek.usage & 0x200))
      && !this.noStateCache && !this.uniformCheck && !this.glValidate && this.dprobe === null && !this.capturing;
    this.applyState(P, info, type, count, ib.id, -1, 0, false, deferProg);
    const short = ib.fmt === FMT.INDEX16, idxBytes = short ? 2 : 4, vc = this.vertexCount(type, count);
    let vbSlice = null, ibSlice = null;
    if (inst < 0 && singleStream0) {
      const s0 = dev.streams[0], vb = s0 ? this.comImpl(s0.vb) : null;
      const vbG = vb && (vb.usage & 0x200) && vb.length >= 32768 ? this.buffers.get(vb.id) : null;
      if (vbG && vbG.size === vb.length && (!this.ackRes || !!vb.shadow)
        && (vb.dirty ? (vb.dirtyRange && (vb.dirtyHi - vb.dirtyLo) * 4 <= vb.length) : vbG.sliceValid)
        && vc > 0 && vc <= 12000 && !this.noStateCache && this.hasUbo && globalThis.ORTHROS_GL_DYN_SLICE !== 0) {
        const str = s0.stride || info.L.layout.stride || 0, off = s0.offset ?? 0, bv = baseVertex | 0;
        if (str > 0) {
          // Scan actual indices read from `ib`: D3D8/9 callers may understate minIdx/numV.
          // Read only from shadow/ibCopy (or un-acked in-thread mem) to uphold the render-worker ack contract.
          const ibG = !(ib.usage & 0x200) ? this.glBuffer(ib, 'ib') : this.buffers.get(ib.id);
          const ibSrc = ib.shadow ?? ibG?.ibCopy ?? (!this.ackRes ? this.mem.u8 : null);
          const ibBase = (ib.shadow || ibG?.ibCopy ? 0 : ib.mem >>> 0) + start * idxBytes;
          let loI = 0x7fffffff, hiI = -1;
          if (ibSrc && ibBase >= 0 && ibBase + vc * idxBytes <= ibSrc.length) {
            if (short) {
              for (let k = 0, p = ibBase; k < vc; k++, p += 2) { const ix = ibSrc[p] | (ibSrc[p + 1] << 8); if (ix < loI) loI = ix; if (ix > hiI) hiI = ix; }
            } else {
              for (let k = 0, p = ibBase; k < vc; k++, p += 4) { const ix = (ibSrc[p] | (ibSrc[p + 1] << 8) | (ibSrc[p + 2] << 16) | (ibSrc[p + 3] << 24)) >>> 0; if (ix < loI) loI = ix; if (ix > hiI) hiI = ix; }
            }
          }
          if (loI <= hiI && bv + loI >= 0) {
            vbSlice = this.tryDynSlice(vb, 'vb', off + (bv + loI) * str, off + (bv + hiI + 1) * str, off + bv * str, str);
          }
        }
      }
      if (ib.usage & 0x200) {
        const sb = start * idxBytes;
        ibSlice = this.tryDynSlice(ib, 'ib', sb, sb + vc * idxBytes, sb, idxBytes);
      }
    }
    if (!this.bindAttributes(P, info.L, null, baseVertex | 0, inst >= 0, vbSlice)) return;
    this.bindIndices(ibSlice ? ibSlice.buf : this.glBuffer(ib, 'ib').buf);
    if (this.capturing) {
      const st = dev.streams[0], vb = this.comImpl(st.vb), stride = st.stride || info.L.layout.stride || 0, short = ib.fmt === FMT.INDEX16;
      const idx = (i) => short ? this.mem.read16(ib.mem + 2 * (start + i)) : this.mem.read32(ib.mem + 4 * (start + i));
      const vtx = (i) => { if (!vb) return '?'; const a = vb.mem + (st.offset ?? 0) + (baseVertex + idx(i)) * stride; const L = info.L.layout; const dif = L.attrs?.find((x) => x.name === 'diffuse'); return `i${idx(i)}:` + Array.from({ length: 2 }, (_, k) => this.mem.readF32(a + 4 * k).toFixed(1)).join(',') + (dif ? ' c=' + (this.mem.read32(a + dif.offset) >>> 0).toString(16) : ''); };
      // texture coordinate ranges over the vertices referenced by the draw (flat-looking surfaces: degenerate UVs?)
      const uvr = []; const L = info.L.layout;
      for (const a of (L.attrs ?? []).filter((x) => x.name.startsWith('tex'))) { const sn = [...(L.streams?.entries() ?? [[0, { attrs: L.attrs }]])].find(([, s2]) => s2.attrs.includes(a))?.[0] ?? 0; const s2 = dev.streams[sn], vb2 = this.comImpl(s2?.vb); if (!vb2 || a.type !== 'float') continue; const str = s2.stride || L.stride || 0; let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity; const nIdx = Math.min(this.vertexCount(type, count), 30000); for (let i = 0; i < nIdx; i++) { const p = vb2.mem + (s2.offset ?? 0) + (baseVertex + idx(i)) * str + a.offset; const u = this.mem.readF32(p), v = a.comps > 1 ? this.mem.readF32(p + 4) : 0; if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v; } uvr.push(`${a.name}=[${u0.toFixed(3)}..${u1.toFixed(3)} x ${v0.toFixed(3)}..${v1.toFixed(3)}]`); }
      // full attribute dump of the first vertices (stream 0, float attributes) for offline checks
      let vdump = '';
      if (L.attrs && vb) { const str0 = st.stride || L.stride || 0; for (let i = 0; i < Math.min(6, this.vertexCount(type, count)); i++) { const a0 = vb.mem + (st.offset ?? 0) + (baseVertex + idx(i)) * str0; vdump += ` v${i}(i${idx(i)})=` + L.attrs.map((a) => a.name + ':' + (a.type === 'float' ? Array.from({ length: a.comps }, (_, k) => +this.mem.readF32(a0 + a.offset + 4 * k).toPrecision(6)).join(',') : (this.mem.read32(a0 + a.offset) >>> 0).toString(16))).join(' '); } }
      this.log(`d3d-webgl: [cap] drawIndexedPrimitive type ${type} base ${baseVertex} start ${start} prims ${count} numV ${numV} tri0=[${vtx(0)} ${vtx(1)} ${vtx(2)}] ${uvr.join(' ')} stride=${st.stride} off=${st.offset ?? 0} fvf=${this.dev.fvf}${vdump} tss=${info.stages.map((st, i) => `${i}:${st.colorOp}/${st.colorArg1},${st.colorArg2}|${st.alphaOp}/${st.alphaArg1},${st.alphaArg2} tci${st.tci} ttff${st.ttff}`).join(' ')}${info.stages.map((st, i) => (st.ttff & 0xff) ? ` texmat${i}=[${Array.from(dev.transforms.get(TS_TEXTURE0 + i) ?? IDENTITY).map((x) => +x.toPrecision(4)).join(',')}]` : '').join('')} world=[${Array.from(dev.transforms.get(TS_WORLD) ?? IDENTITY).map((x) => +x.toPrecision(4)).join(',')}] view=[${Array.from(dev.transforms.get(TS_VIEW) ?? IDENTITY).map((x) => +x.toPrecision(4)).join(',')}] proj=[${Array.from(dev.transforms.get(TS_PROJECTION) ?? IDENTITY).map((x) => +x.toPrecision(7)).join(',')}]`);
    }
    if (this.glValidate && (this.stats.draws < 3000 || this.stats.draws % 97 === 0)) this.validateGlState();
    if (this.dprobe !== null) this.dprobe.before(this, P, type, start, count);
    if (this.probe?.hot) this.probe.draw();
    const mode = this.glMode(type), idxType = short ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT;
    const drawIdxOff = start * idxBytes - (ibSlice ? ibSlice.byteBias : 0);
    if (!vbSlice && !ibSlice && inst < 0 && this.canBatch() && (type === PT.TRIANGLELIST || type === PT.LINELIST || type === PT.POINTLIST) && singleStream0) {
      B.kind = 1; B.mode = mode; B.d3dType = type; B.idxType = idxType; B.idxBytes = idxBytes; B.n = 1;
      B.counts[0] = vc; B.offsets[0] = drawIdxOff;
      B.ib = ib; B.ibPtr = dev.indices.ib;
      const s0 = dev.streams[0]; B.vb0Ptr = s0?.vb ?? 0; B.vb0 = s0?.vb ? this.comImpl(s0.vb) : null;
      B.vb0Off = s0?.offset ?? 0; B.vb0Stride = s0?.stride ?? 0; B.base = baseVertex | 0;
      if (deferProg) {
        B.progDeferred = true;
        if (!(P.uboMask & 8)) {
          const lim0 = this.constHi(0, dev.vsConst, Math.min(P.constLim?.[0] ?? dev.vsConst.length, B.d0VcF32.length));
          B.d0VcLim = lim0; B.d0VcSrc = dev.vsConst;
          if (lim0 > 0) B.d0VcF32.set(dev.vsConst.subarray(0, lim0), 0);
        } else { B.d0VcLim = 0; B.d0VcSrc = null; }
        if (!(P.uboMask & 16)) {
          const lim1 = this.constHi(1, dev.psConst, Math.min(P.constLim?.[1] ?? dev.psConst.length, B.d0PcF32.length));
          B.d0PcLim = lim1; B.d0PcSrc = dev.psConst;
          if (lim1 > 0) B.d0PcF32.set(dev.psConst.subarray(0, lim1), 0);
        } else { B.d0PcLim = 0; B.d0PcSrc = null; }
      } else B.progDeferred = false;
      this.saveBatchState(B, dev, info, P);
      this.stats.draws++; this.frameDraws++;
      return;
    }
    if (inst < 0) gl.drawElements(mode, vc, idxType, drawIdxOff);
    else {
      gl.drawElementsInstanced(mode, vc, idxType, drawIdxOff, inst);
      if (this.sigOn) for (let m = dev.freqMask; m !== 0; m &= m - 1) { const n = 31 - Math.clz32(m & -m); this.sigMix(n, dev.streams[n].freq | 0, -6, 0); } // (the frame's signature: the settings it drew with)
    }
    if (this.dprobe !== null) this.dprobe.after(this, P);
    this.stats.draws++; this.frameDraws++; if (globalThis.ORTHROS_GL_FLUSH > 0) this.flushEarly();
    if (this.capturing) this.dumpTarget('dip');
    void minIdx;
  }
  /**
   * Upload `n` bytes of guest memory at `addr` into the buffer bound to `target` (the UP draws' shared buffers); `addr`
   * may also be the bytes themselves (a Uint8Array: copied by a render worker's recorder at the draw).
   */
  streamData(target, addr, n) {
    this.stats.upBytes = (this.stats.upBytes ?? 0) + n;
    if (n <= 0) { this.gl.bufferData(target, 0, this.gl.STREAM_DRAW); return; }
    if (typeof addr === 'number') this.uploadBufData(target, this.mem.u8, this.gl.STREAM_DRAW, addr >>> 0, n);
    else this.uploadBufData(target, addr, this.gl.STREAM_DRAW, 0, n);
  }
  drawPrimitiveUP(type, count, data, stride) {
    const gl = this.gl, dev = this.dev, B = this.batch;
    if (this.fakeFlicker && this.fakeSkip()) return; // (debugging: ORTHROS_FAKE_FLICKER)
    if (this.skipSecondaryFloat()) return;
    const n = this.vertexCount(type, count), bytes = n * stride;
    if (B.kind === 2 && type === PT.TRIANGLELIST && stride === B.upStride && bytes > 0 && B.upBytes + bytes <= B.upBuf.length && this.sameBatchState(B, dev)) {
      if (typeof data === 'number') B.upBuf.set(this.mem.u8.subarray(data >>> 0, (data >>> 0) + bytes), B.upBytes);
      else B.upBuf.set(data.subarray(0, bytes), B.upBytes);
      B.upBytes += bytes; B.upVerts += n;
      this.stats.draws++; this.stats.batchedDraws++; this.frameDraws++;
      return;
    }
    if (B.kind || this.glCtx.batchDev) this.flushBatch();
    const info = this.program(); const P = info.p;
    if ((P.failed || P.building) && !this.drawable(P)) return;
    this.applyState(P, info, type, count, -2);
    if (this.canBatch() && type === PT.TRIANGLELIST && bytes > 0 && bytes <= 65536) {
      if (typeof data === 'number') B.upBuf.set(this.mem.u8.subarray(data >>> 0, (data >>> 0) + bytes), 0);
      else B.upBuf.set(data.subarray(0, bytes), 0);
      B.kind = 2; B.upBytes = bytes; B.upVerts = n; B.upStride = stride; B.upP = P; B.upL = info.L;
      this.saveBatchState(B, dev, info, P);
      this.stats.draws++; this.frameDraws++;
      return;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.upVbo);
    this.streamData(gl.ARRAY_BUFFER, data, bytes);
    if (!this.bindAttributes(P, info.L, stride)) return;
    if (this.capturing) this.log(`d3d-webgl: [cap] drawPrimitiveUP type ${type} prims ${count} stride ${stride}`);
    if (this.dprobe !== null) this.dprobe.before(this, P, type, 0, count);
    if (this.probe?.hot) this.probe.draw();
    gl.drawArrays(this.glMode(type), 0, n);
    if (this.dprobe !== null) this.dprobe.after(this, P);
    this.stats.draws++; this.frameDraws++; if (globalThis.ORTHROS_GL_FLUSH > 0) this.flushEarly();
    if (this.capturing) this.dumpTarget('dpup');
  }
  drawIndexedPrimitiveUP(type, minIdx, numV, count, idx, ifmt, data, stride) {
    if (this.glCtx.batchDev) this.glCtx.batchDev.flushBatch();
    if (this.skipSecondaryFloat()) return;
    const gl = this.gl;
    if (this.fakeFlicker && this.fakeSkip()) return; // (debugging: ORTHROS_FAKE_FLICKER)
    const info = this.program(); const P = info.p;
    if ((P.failed || P.building) && !this.drawable(P)) return;
    this.applyState(P, info, type, count, -2);
    const n = this.vertexCount(type, count);
    const short = ifmt === FMT.INDEX16;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.upVbo);
    this.streamData(gl.ARRAY_BUFFER, data, (minIdx + numV) * stride);
    if (!this.bindAttributes(P, info.L, stride)) return;
    this.bindIndices(this.upIbo);
    this.streamData(gl.ELEMENT_ARRAY_BUFFER, idx, n * (short ? 2 : 4));
    if (this.capturing) this.log(`d3d-webgl: [cap] drawIndexedPrimitiveUP type ${type} prims ${count} numV ${numV} stride ${stride}`);
    if (this.dprobe !== null) this.dprobe.before(this, P, type, 0, count);
    if (this.probe?.hot) this.probe.draw();
    gl.drawElements(this.glMode(type), n, short ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT, 0);
    if (this.dprobe !== null) this.dprobe.after(this, P);
    this.stats.draws++; this.frameDraws++; if (globalThis.ORTHROS_GL_FLUSH > 0) this.flushEarly();
    if (this.capturing) this.dumpTarget('dipup');
  }
}

/**
 * The pixels read back from a render target (RGBA8, GL rows) into the surface's memory in its own format and row
 * order: texture targets are rendered y-flipped (rows match D3D), back buffers bottom-up. Formats of 1 to 8 bytes per
 * pixel are packed (16-bit ones by their bit layout, others as their closest channels); never past the surface's rows.
 */
/** the watched key group of the render states the raster cache depends on (StateTable.watchKeys) */
const WATCH_RASTER = 0;
/** those render states: every RS / RS9 name applyRaster's source reads (kept in step with the code by construction) */
const RASTER_KEYS = (() => {
  const keys = new Set();
  for (const m of WebGLDevice.prototype.applyRaster.toString().matchAll(/\b(RS9?)\.([A-Z_0-9]+)\b/g)) {
    const k = (m[1] === 'RS9' ? RS9 : RS)[m[2]];
    if (k === undefined) throw new Error(`applyRaster reads an unknown render state ${m[0]}`);
    keys.add(k);
  }
  return [...keys];
})();

export function packReadback(u8, base, s, rgba, w, h, flip) {
  if (FLOAT_FORMATS.has(s.fmt)) { packFloatReadback(u8, base, s, rgba, w, h, flip); return; }
  const bpp = isDxt(s.fmt) ? 0 : surfacePitch(s.fmt, 1), fmt = s.fmt, cw = Math.min(w, s.width), ch = Math.min(h, s.height);
  for (let y = 0; y < ch; y++) {
    const src = (flip ? y : h - 1 - y) * w * 4;
    let o = base + y * s.pitch;
    for (let x = 0; x < cw; x++, o += bpp) {
      const i = src + x * 4, r = rgba[i], g = rgba[i + 1], b = rgba[i + 2], a = rgba[i + 3];
      if (bpp === 4) { u8[o] = b; u8[o + 1] = g; u8[o + 2] = r; u8[o + 3] = a; }
      else if (bpp === 2) {
        const v = fmt === FMT.R5G6B5 ? ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3) : fmt === FMT.X1R5G5B5 || fmt === FMT.A1R5G5B5 ? ((a >> 7) << 15) | ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)
          : fmt === FMT.A4R4G4B4 || fmt === FMT.X4R4G4B4 ? ((a >> 4) << 12) | ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4) : 0;
        u8[o] = v & 255; u8[o + 1] = v >> 8;
      } else if (bpp === 1) u8[o] = fmt === FMT.A8 ? a : r;
      else if (bpp === 3) { u8[o] = b; u8[o + 1] = g; u8[o + 2] = r; }
      else if (bpp === 8) { u8[o] = u8[o + 1] = r; u8[o + 2] = u8[o + 3] = g; u8[o + 4] = u8[o + 5] = b; u8[o + 6] = u8[o + 7] = a; }
    }
  }
}

// ---------------------------------------------------------------- floating-point formats (FLOAT_FORMATS)
/** the value a float format's missing channels are cleared to (WebGLDevice.floatOnes: the format's own channels are masked) */
const FLOAT_INIT = new Float32Array([0, 1, 1, 1]);
/** a target's `cm` bit: draws into it do not blend (a 32-bit float target without EXT_float_blend) */
const NO_BLEND = 16;
/** packReadback of a float format: RGBA floats read from GL (or bytes from an RGBA8 fallback storage) into its texels */
function packFloatReadback(u8, base, s, px, w, h, flip) {
  writeFloatTexels(u8, base, Math.min(w, s.width), Math.min(h, s.height), s.pitch, s.fmt, px, px instanceof Float32Array ? 1 : 1 / 255, (y) => (flip ? y : h - 1 - y) * w * 4);
}

/**
 * D3D8 CopyRects between surfaces in guest memory (a render target never read back yet is read back first: `readback`),
 * DXT surfaces as rows of 4x4 blocks. Shared by the backend and a render worker's recorder (which runs it on the
 * emulator's thread, where the guest memory is written).
 */
export function copyRectsCpu(mem, proc, src, dst, rects, n, points, readback) {
  if ((src.usage & 1) && !src.mem) readback(src);
  const sb = src.ensureMem(proc), db = dst.ensureMem(proc);
  const block = isDxt(src.fmt) ? 4 : 1, unit = block === 4 ? (src.fmt === FMT.DXT1 ? 8 : 16) : surfacePitch(src.fmt, 1);
  const copy = (sx, sy, w, h, dx, dy) => { if (w <= 0 || h <= 0) return; const rows = Math.ceil(h / block), cols = Math.ceil(w / block); for (let y = 0; y < rows; y++) mem.copy(db + ((dy / block | 0) + y) * dst.pitch + (dx / block | 0) * unit, sb + ((sy / block | 0) + y) * src.pitch + (sx / block | 0) * unit, cols * unit); };
  if (!rects || !n) copy(0, 0, Math.min(src.width, dst.width), Math.min(src.height, dst.height), 0, 0);
  else for (let i = 0; i < n; i++) { const r = rects + 16 * i; const l = mem.readS32(r), t = mem.readS32(r + 4), rr = mem.readS32(r + 8), b = mem.readS32(r + 12); const dx = points ? mem.readS32(points + 8 * i) : 0, dy = points ? mem.readS32(points + 8 * i + 4) : 0; copy(l, t, Math.min(rr - l, dst.width - dx), Math.min(b - t, dst.height - dy), dx, dy); }
  dst.dirty = true;
  return D3D_OK;
}

/**
 * What a VAO of a vertex layout depends on (cached on the layout object): per stream its number and default stride,
 * per attribute what attrSpecs reads (names, register, offset, type, components). Equal for two declaration objects
 * of the same elements.
 */
function layoutVaoSig(layout) {
  return layout.vaoSig ??= (layout.streams ? [...layout.streams] : [[0, { attrs: layout.attrs, stride: layout.stride }]])
    .map(([n, s]) => `${n}:${s.stride}:` + (s.attrs ?? []).map((a) => `${a.name}/${a.sem}/${a.reg}@${a.offset}${a.type}x${a.comps}`).join(',')).join('|');
}

/** A Direct3D 9 vertex shader's GLSL and attribute names, its inputs of the semantics in `bgra` read as D3DCOLOR. */
function vertexShader9(code, bgra) { const t = translateVertexShader9(code, bgra); return { vs: t.glsl, attrs: [...t.inputs.values()].map((n) => 'a_' + n) }; }
/**
 * A Direct3D 9 shader program's sources as programUncached builds them, from its vertex part (vertexShader9), its pixel
 * shader with the stages' and states' `env` (translatePixelShader9) and flat shading — a prediction's, a recipe's.
 */
function sources9(v, psCode, env, flat) {
  let vs = v.vs, fs = translatePixelShader9(psCode, env).glsl;
  if (flat) ({ vs, fs } = flatVaryings(vs, fs));
  return { vs, fs, attrs: v.attrs };
}
/** the stages' texture kinds as a recipe keeps them (program-id.js programRecipe `e`): per stage a digit of flags (1 cube, 2 volume, 4 projected), then its channels */
const stageEnv = (stages) => stages.map((s) => `${(s.cube ? 1 : 0) | (s.volume ? 2 : 0) | (s.projected ? 4 : 0)}${s.ch}`).join('');
/** Apply the v3 backend source passes (optional Z-only FS, UBO block rewrite, GLSL optimizer) to raw translated sources. */
export function upgradeProgramSources(vs, fs, { zOnly = false, useUbo = true, useUboConst = false, opt = null } = {}) {
  if (zOnly && canUseZOnlyFs(fs)) fs = ZONLY_FS;
  if (useUbo) ({ vs, fs } = applyUboBlocks(vs, fs, useUboConst));
  if (opt !== false) {
    ({ vs, fs } = optimizeProgramSources(vs, fs, opt ?? { pruneVary: true, shaderOpt: true, quadOpt: false, lazyTex: false }));
  }
  return { vs, fs };
}

/** a learned program's sources rebuilt from its recipe (`r`) by this translator, or null (none, or one that does not parse) */
export function recipeSources(r) {
  if (!programRecipe(r)) return null;
  try {
    const cube = [], volume = [], projected = [], ch = [];
    for (let i = 0; i < r.e.length; i += 2) { const f = +r.e[i]; cube.push((f & 1) !== 0); volume.push((f & 2) !== 0); projected.push((f & 4) !== 0); ch.push(+r.e[i + 1]); }
    const s = sources9(vertexShader9(codeFromText(r.vs), new Set(r.c ? r.c.split(',') : [])), codeFromText(r.ps), { cube, volume, projected, ch, fog: r.fog, alphaTest: r.at }, r.f === 1);
    if (r.z === 1 && !r.at && canUseZOnlyFs(s.fs)) s.fs = ZONLY_FS;
    return s;
  } catch { return null; }
}

// Predicted programs (WebGLDevice.predictPrograms): pairs of at most PREDICT_ALL predicted whole at a pass's first
// application (a larger pass: a drawn shader with the other side's drawn ones, or with all of them when they are at most
// PREDICT_SIDE), at most PREDICT_MAX pairs and PREDICT_PASSES passes per GL context, at most PREDICT_LIVE builds started
// and not finished at once (a build a draw needs must not wait behind many predicted ones in the GPU process's compile
// threads), started within PREDICT_STEP_MS per present
const PREDICT_ALL = 16, PREDICT_SIDE = 4, PREDICT_MAX = 1024, PREDICT_PASSES = 4096, PREDICT_LIVE = 3, PREDICT_STEP_MS = 2, PREDICT_LOGS = 12;
/** a GL context's predictions (programCache.fx): shader codes by content, pairs queued, builds started and not finished */
function predictState(pc) { return { pc, codes: new Map(), keys: new WeakMap(), seen: new Set(), queue: [], live: [], passes: 0, next: 1, steps: 0 }; }
/** a shader code's content key (FNV-1a of its words, and its length) */
function codeKeyOf(P, code) {
  let k = P.keys.get(code);
  if (k === undefined) { let h = 0x811c9dc5; for (let i = 0; i < code.length; i++) h = Math.imul(h ^ code[i], 0x01000193); k = `${(h >>> 0).toString(36)}.${code.length}`; P.keys.set(code, k); }
  return k;
}
/** the record of a shader code a prediction named (one per content): { id, code, passes, drawn, src (its GLSL, once guessed) } */
function codeRecord(P, code) {
  const k = codeKeyOf(P, code);
  let r = P.codes.get(k);
  if (!r) P.codes.set(k, (r = { id: P.next++, code, passes: [], drawn: false, src: null }));
  return r;
}
/** a pair queued for a build (once per pair and states) */
function predictPair(pc, P, v, p, pass) {
  const k = `${v.id}:${p.id}:${pass.fog}:${pass.at}`;
  if (P.seen.has(k)) return;
  P.seen.add(k);
  if (P.seen.size > PREDICT_MAX) { pc.predictDropped = (pc.predictDropped ?? 0) + 1; return; }
  P.queue.push({ v, p, fog: pass.fog, at: pass.at, step: P.steps });
  pc.predicted = (pc.predicted ?? 0) + 1;
}
/**
 * A draw built a program of these shader codes: those a prediction named are drawn — in the larger passes that name
 * them, their pairs with the other side's shaders are predicted: all of them when that side has at most PREDICT_SIDE
 * (a vertex shader per skinning case: a new pixel shader is soon drawn with each), else its drawn ones.
 */
function predictDrawn(P, vsCode, psCode) {
  const v = P.codes.get(codeKeyOf(P, vsCode)), p = P.codes.get(codeKeyOf(P, psCode));
  for (const [r, side] of [[v, 'ps'], [p, 'vs']]) {
    if (!r || r.drawn) continue;
    r.drawn = true;
    for (const pass of r.passes) if (!pass.all) for (const o of pass[side]) if (o.drawn || pass[side].length <= PREDICT_SIDE) predictPair(P.pc, P, side === 'ps' ? r : o, side === 'ps' ? o : r, pass);
  }
}
/**
 * Predicted pairs built: their sources guessed (WebGLDevice.predictedSources), those of a program already built or
 * started skipped, the others started as learned ones are (pc.ready: a draw takes them, resolvePrewarmed resolves them
 * when the GPU process has caught up) — while fewer than PREDICT_LIVE started ones are unfinished (COMPLETION_STATUS_KHR,
 * a query that does not wait).
 */
function predictStart(d, pc, P) {
  const gl = d.gl, ext = pc.parallelExt ??= gl.getExtension('KHR_parallel_shader_compile');
  if (!ext) return;
  const t0 = performance.now();
  P.live = P.live.filter((e) => e.rec === null && pc.ready.get(e.srcKey) === e && !gl.getProgramParameter(e.prog, ext.COMPLETION_STATUS_KHR));
  while (P.live.length < PREDICT_LIVE && P.queue.length && performance.now() - t0 < PREDICT_STEP_MS) {
    const src = d.predictedSources(P.queue.shift());
    const srcKey = programSourceKey(src.vs, src.fs, src.attrs);
    let known = pc.ready.has(srcKey);
    if (!known) for (const x of pc.devices ?? [d]) if (x.programsBySrc.has(srcKey)) { known = true; break; }
    if (known) { pc.predictKnown = (pc.predictKnown ?? 0) + 1; continue; }
    const e = { ...startProgram(gl, src.vs, src.fs, src.attrs), id: null, vsSrc: src.vs, fsSrc: src.fs, attrs: src.attrs, rec: null, ok: false, predicted: true, srcKey };
    pc.ready.set(srcKey, e); pc.pending = (pc.pending ?? 0) + 1; pc.predictStarted = (pc.predictStarted ?? 0) + 1;
    P.live.push(e);
  }
  pc.predictMs = (pc.predictMs ?? 0) + performance.now() - t0;
  // (the queue drained: a line for the session's report and telemetry, the first PREDICT_LOGS times)
  if (P.queue.length) P.busy = true;
  else if (P.busy && (P.busy = false, (P.logs = (P.logs ?? 0) + 1) <= PREDICT_LOGS)) d.log(`d3d-webgl: programs predicted from ${P.passes} effect passes (${P.codes.size} shaders): ${pc.predicted ?? 0} pairs, ${pc.predictStarted ?? 0} built ahead, ${pc.predictKnown ?? 0} already built, ${pc.predictHits ?? 0} taken at their first draw; builds at a draw since predictions began: ${JSON.stringify(d.stats.predictMiss ?? {})} (none: shaders of no pass, pair: a pair not predicted, first: a pass's first draw, late: not started yet, guess: other sources)`);
}

/** Compile and link a program without waiting for the result (no status query: the GPU process works meanwhile). */
function startProgram(gl, vsSrc, fsSrc, attrNames) {
  const mk = (type, src) => { const sh = gl.createShader(type); gl.shaderSource(sh, src); gl.compileShader(sh); return sh; };
  const prog = gl.createProgram();
  const vs = mk(gl.VERTEX_SHADER, vsSrc), fs = mk(gl.FRAGMENT_SHADER, fsSrc);
  gl.attachShader(prog, vs); gl.attachShader(prog, fs);
  attrNames.forEach((n, i) => gl.bindAttribLocation(prog, i, n));
  gl.linkProgram(prog);
  return { prog, vs, fs };
}

/**
 * The program record of a started build: link status (compile logs on failure), uniforms, sampler units (the program
 * left in use). The first query waits until the GPU process has linked it.
 * A program GL refused to link stops there: deleted, never made current (useProgram would fail and leave the previous
 * program in use: a draw then ran that one, or none), its record marked `failed` — the draws that need it are not
 * issued (WebGLDevice.skipFailed).
 * @returns {{ rec: { prog: WebGLProgram, u: (name: string) => WebGLUniformLocation|null, attrNames: string[], key: string, locs: object, failed: boolean, building: object|null }, ok: boolean }}
 * (`building`: a build its draws do not wait for yet — WebGLDevice.buildAsync —, null once resolved)
 * (`locs`: the locations by uniform name, u's cache — a flicker capture names the uniforms it records with it)
 */
function resolveProgram(gl, h, key, attrNames, vsSrc, fsSrc, log) {
  const prog = h.prog, ok = !!gl.getProgramParameter(prog, gl.LINK_STATUS);
  if (!ok) {
    for (const [sh, src] of [[h.vs, vsSrc], [h.fs, fsSrc]]) if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) log(`d3d-webgl: shader compile error: ${gl.getShaderInfoLog(sh)}\n${src.split('\n').map((l, i) => `${i + 1}: ${l}`).join('\n')}`);
    log(`d3d-webgl: link error: ${gl.getProgramInfoLog(prog)}`);
    gl.deleteShader(h.vs); gl.deleteShader(h.fs); gl.deleteProgram(prog);
    return { rec: { prog, u: () => null, attrNames, key, locs: Object.create(null), failed: true, building: null }, ok };
  }
  gl.deleteShader(h.vs); gl.deleteShader(h.fs);
  const loc = Object.create(null); // uniform name -> location (null when absent), filled from the active uniforms then on demand
  const nu = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
  let vcLim = 0, pcLim = 0;
  for (let i = 0; i < nu; i++) {
    const info = gl.getActiveUniform(prog, i);
    loc[info.name] = gl.getUniformLocation(prog, info.name);
    if (info.name === 'u_vc[0]' && info.size > 0) vcLim = info.size * 4;
    else if (info.name === 'u_pc[0]' && info.size > 0) pcLim = info.size * 4;
  }
  const scanLim = (src, arr, fallback) => {
    const body = src.indexOf('void main') >= 0 ? src.slice(src.indexOf('void main')) : src;
    let hi = -1;
    const re = new RegExp(`\\b${arr}\\[([^\\]]+)\\]`, 'g');
    for (const m of body.matchAll(re)) {
      if (!/^\d+$/.test(m[1].trim())) return fallback;
      const idx = Number(m[1]); if (idx > hi) hi = idx;
    }
    return hi >= 0 ? (hi + 1) * 4 : fallback;
  };
  const constLim = [
    vcLim > 0 ? Math.min(vcLim, scanLim(vsSrc, 'u_vc', vcLim)) : scanLim(vsSrc, 'u_vc', 1024),
    pcLim > 0 ? Math.min(pcLim, scanLim(fsSrc, 'u_pc', pcLim)) : scanLim(fsSrc, 'u_pc', 128),
  ];
  const u = (name) => { let l = loc[name]; if (l === undefined) { l = gl.getUniformLocation(prog, name); loc[name] = l; } return l; };
  // samplers: stage i always reads texture unit i (uniform values persist in the program: set once here)
  gl.useProgram(prog);
  setSamplerUnits(gl, u);
  let uboMask = 0;
  if (typeof gl.getUniformBlockIndex === 'function' && typeof gl.uniformBlockBinding === 'function') {
    const inv = gl.INVALID_INDEX ?? 0xffffffff;
    if (vsSrc.includes('UboGlobal') || fsSrc.includes('UboGlobal')) {
      const bi = gl.getUniformBlockIndex(prog, 'UboGlobal');
      if (typeof bi === 'number' && bi >= 0 && bi !== inv) { gl.uniformBlockBinding(prog, bi, 0); uboMask |= 1; }
    }
    if (vsSrc.includes('UboFF')) {
      const bi = gl.getUniformBlockIndex(prog, 'UboFF');
      if (typeof bi === 'number' && bi >= 0 && bi !== inv) { gl.uniformBlockBinding(prog, bi, 1); uboMask |= 2; }
    }
    if (vsSrc.includes('UboInst')) {
      const bi = gl.getUniformBlockIndex(prog, 'UboInst');
      if (typeof bi === 'number' && bi >= 0 && bi !== inv) { gl.uniformBlockBinding(prog, bi, 2); uboMask |= 4; }
    }
    if (vsSrc.includes('UboVC')) {
      const bi = gl.getUniformBlockIndex(prog, 'UboVC');
      if (typeof bi === 'number' && bi >= 0 && bi !== inv) { gl.uniformBlockBinding(prog, bi, 3); uboMask |= 8; }
    }
    if (fsSrc.includes('UboPC')) {
      const bi = gl.getUniformBlockIndex(prog, 'UboPC');
      if (typeof bi === 'number' && bi >= 0 && bi !== inv) { gl.uniformBlockBinding(prog, bi, 4); uboMask |= 16; }
    }
  }
  const vsBody = vsSrc.indexOf('void main') >= 0 ? vsSrc.slice(vsSrc.indexOf('void main')) : vsSrc;
  const fsBody = fsSrc.indexOf('void main') >= 0 ? fsSrc.slice(fsSrc.indexOf('void main')) : fsSrc;
  const bothBody = vsBody + '\n' + fsBody;
  let uboGlobalBits = 0;
  if (uboMask & 1) {
    if (/\bg_(viewport|vpAux|depthAlpha\.xy)\b/.test(bothBody)) uboGlobalBits |= 1;
    if (/\bg_depthAlpha\.[zw]\b/.test(bothBody)) uboGlobalBits |= 2;
    if (/\bg_fog(Color)?\b/.test(bothBody)) uboGlobalBits |= 4;
    if (/\bg_tfactor\b/.test(bothBody)) uboGlobalBits |= 8;
    if (/\bg_ambient\b/.test(bothBody)) uboGlobalBits |= 16;
  }
  const uboMultiWorld = (uboMask & 2) !== 0 && /\bf_world\[[123]\]/.test(vsBody);
  let uboTexMask = 0;
  if (uboMask & 2) {
    for (const m of vsBody.matchAll(/\bf_texmat\[(\d+)\]/g)) uboTexMask |= 1 << Number(m[1]);
  }
  const hasRelVc = /\bu_vc\[(?!\d+\])/.test(vsBody);
  const hasIbOrBump = /\bu_(?:vci|pci|vcb|pcb|bumpEnv)\b/.test(bothBody)
    && !!(u('u_vci[0]') || u('u_pci[0]') || U_VCB.some((n) => u(n)) || U_PCB.some((n) => u(n)) || U_BUMPENV.some((n) => u(n)));
  const ffCanInst = (uboMask & 2) !== 0 && !uboMultiWorld && /\bf_world\[0\]/.test(vsBody);
  return { rec: { prog, u, attrNames, key, locs: loc, vsSrc, fsSrc, constLim, uboMask, uboGlobalBits, uboMultiWorld, uboTexMask, hasRelVc, hasIbOrBump, ffCanInst, failed: false, building: null }, ok };
}
/** The sampler uniforms of the program in use: stage i reads texture unit i. */
function setSamplerUnits(gl, u) {
  for (let i = 0; i < 16; i++) for (const n of [TEX_U.tex[i], TEX_U.cube[i], TEX_U.vol[i]]) { const l = u(n); if (l) gl.uniform1i(l, i); }
}

/**
 * Learned programs resolved (resolveProgram) ahead of their first draw, so that the draw makes no query at all.
 * Resolving issues synchronous queries (link status, uniforms: a round trip to the GPU process, which first executes
 * every command queued before them — builds, a frame's draws), so it is only done when the GPU process has caught up
 * (backend.beforeSlice: a fence found signaled): every build started is then done, except those
 * KHR_parallel_shader_compile runs on other threads — only those COMPLETION_STATUS_KHR (a query that does not wait)
 * reports finished are resolved. Within `budgetMs`; a resolve that took longer (the GPU process was busy after all)
 * holds the next ones back for RESOLVE_BACKOFF_MS. Returns the program left in use, or null.
 */
const RESOLVE_BACKOFF_MS = 500, COMPLETION_CHECKS = 4;
function resolvePrewarmed(gl, pc, log, budgetMs) {
  const t0 = performance.now(), end = t0 + budgetMs;
  if (!pc.pending || t0 < (pc.resolveHoldUntil ?? 0)) return null;
  const ext = pc.parallel ? pc.parallelExt ??= gl.getExtension('KHR_parallel_shader_compile') : null;
  let checks = COMPLETION_CHECKS, used = null;
  for (const e of pc.ready.values()) {
    if (e.rec) continue;
    if (ext) {
      const c0 = performance.now(), done = gl.getProgramParameter(e.prog, ext.COMPLETION_STATUS_KHR);
      pc.polls = (pc.polls ?? 0) + 1; pc.pollMs = (pc.pollMs ?? 0) + performance.now() - c0;
      if (!done) { if (--checks === 0) break; continue; }
    }
    const r0 = performance.now(), r = resolveProgram(gl, e, '', e.attrs, e.vsSrc, e.fsSrc, log), r1 = performance.now();
    e.rec = r.rec; e.ok = r.ok; if (r.ok) used = e.prog; pc.pending--; // (a refused one was not made current)
    pc.resolved = (pc.resolved ?? 0) + 1; pc.resolveMs = (pc.resolveMs ?? 0) + r1 - r0; pc.resolveMaxMs = Math.max(pc.resolveMaxMs ?? 0, r1 - r0);
    if (r1 - r0 > budgetMs) { pc.resolveHoldUntil = r1 + RESOLVE_BACKOFF_MS; break; }
    if (r1 >= end) break;
  }
  return used;
}

/**
 * Programs of earlier sessions (programCache.queue, from the server, by earliest first use) started a few at a time:
 * the GPU process builds them while the game computes (before its window, loading screens), on its own threads with
 * KHR_parallel_shader_compile. They are found by their sources (programSourceKey), not by the key they had: keys name
 * shader objects by handle, and handles follow the order a session creates them in. `built`: a device's programs by
 * sources (those need no build ahead), or null.
 */
function prewarmPrograms(gl, pc, built) {
  const t0 = performance.now();
  for (let n = pc.parallel ? 8 : 2; n > 0 && pc.queue.length; n--) {
    const e = pc.queue.shift();
    // (a fixed-function program: rebuilt from its key by this translator, whatever sources it was learned with; a shader
    // program learned with its recipe: rebuilt from it; any other: its sources, unless another translator version made
    // them — no draw builds those any more)
    const isZ0 = typeof e.key === 'string' && e.key.endsWith('|z0');
    const ff = ffProgramFromKey(isZ0 ? e.key.slice(0, -3) : e.key) ?? recipeSources(e.r);
    let vs = ff ? ff.vs : e.vs, fs = ff ? ff.fs : e.fs; const attrs = ff ? ff.attrs : e.attrs;
    if (typeof vs !== 'string' || typeof fs !== 'string' || !Array.isArray(attrs)) continue;
    if (!ff && e.v != null && e.v !== PROGRAM_GLSL_VERSION) { pc.stale = (pc.stale ?? 0) + 1; continue; }
    if (ff) {
      pc.regenerated = (pc.regenerated ?? 0) + 1;
      const hasUbo = (gl.getParameter(gl.MAX_UNIFORM_BUFFER_BINDINGS) | 0) >= 8;
      ({ vs, fs } = upgradeProgramSources(vs, fs, {
        zOnly: isZ0 && hasUbo && globalThis.ORTHROS_GL_ZONLY !== 0 && !(globalThis.ORTHROS_GL_UNIFORM_CHECK > 0),
        useUbo: uboAvailable(gl),
        useUboConst: globalThis.ORTHROS_GL_UBO_CONST === 1,
        opt: hasUbo && !(globalThis.ORTHROS_GL_UNIFORM_CHECK > 0) ? {
          pruneVary: globalThis.ORTHROS_GL_PRUNE_VARY !== 0,
          shaderOpt: globalThis.ORTHROS_GL_SHADER_OPT !== 0,
          quadOpt: globalThis.ORTHROS_GL_QUAD_OPT === 1,
          lazyTex: globalThis.ORTHROS_GL_LAZY_TEX === 1,
        } : false,
      }));
    }
    const srcKey = programSourceKey(vs, fs, attrs);
    if (pc.ready.has(srcKey) || built?.has(srcKey)) continue;
    pc.ready.set(srcKey, { ...startProgram(gl, vs, fs, attrs), id: typeof e.id === 'string' ? e.id : null, vsSrc: vs, fsSrc: fs, attrs, rec: null, ok: false, r: !!e.r });
    pc.started++; pc.pending = (pc.pending ?? 0) + 1;
  }
  pc.startMs = (pc.startMs ?? 0) + performance.now() - t0;
}

/** Host-side factory: `host.gfx = createWebGLBackend(canvas, log)`. */
export function createWebGLBackend(canvas, log, dump) {
  // (no depth or stencil buffer on the canvas: every draw goes to a framebuffer object with its own, the canvas only
  // receives finished frames — present's blit or gamma pass, neither depth- nor stencil-tested. One at the canvas's size
  // would be allocated for nothing and cleared by the browser at every frame it hands over: 14.7 MB per frame at
  // 2560x1440, docs/render-worker.md section 12)
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false, premultipliedAlpha: false, powerPreference: 'high-performance' });
  if (!gl) return null;
  // benchmark mode (--gl-discard): every GL call is still issued but nothing is rasterized, so a software GPU
  // (headless SwiftShader) no longer bounds the frame rate and CPU-side changes become measurable
  if (globalThis.ORTHROS_GL_DISCARD) gl.enable(gl.RASTERIZER_DISCARD);
  // a lost context (GPU reset, driver update, memory pressure) is restored by the browser when allowed
  // (preventDefault); the device then recreates its GL objects
  canvas.addEventListener?.('webglcontextlost', (e) => { e.preventDefault(); log('d3d-webgl: WebGL context lost'); });
  canvas.addEventListener?.('webglcontextrestored', () => { if (globalThis.ORTHROS_GL_DISCARD) gl.enable(gl.RASTERIZER_DISCARD); programCache.ready.clear(); programCache.pending = 0; programCache.fence = null; if (programCache.fx) programCache.fx.live = []; probe?.reset(); probe?.flicker?.reset(); backend.device?.contextRestored(); });
  // programs learned by earlier sessions, compiled ahead (queue: from the server; ready: started builds by key) and the
  // programs this session had to build at a draw (learned: sent to the server by the worker)
  // GPU time per frame and GL calls per frame for telemetry (gpu-probe.js; dbg ORTHROS_GL_PROBES=0: off)
  const probe = globalThis.ORTHROS_GL_PROBES === 0 ? null : new GpuProbe(gl);
  // (and the frames' flicker and the WebGL errors: flicker-probe.js, its counters in the GPU stats)
  // (its capture of a session's first strong flicker travels to the page on the log channel, as an object the page
  // takes apart — src/web/main.js: no new message type through the emulator's worker, src/web/worker.js being one of
  // the sources a snapshot depends on)
  if (probe && (globalThis.ORTHROS_FLICKER === 1 || (globalThis.ORTHROS_FLICKER !== 0 && gpuClass(gpuInfo(gl).renderer) === 'discrete'))) { probe.flicker = new FlickerProbe(gl, { log, errors: gpuClass(gpuInfo(gl).renderer) !== 'software', send: (rec) => log(rec) }); probe.stats.gpu.flk = probe.flicker.stats; }
  const programCache = { queue: [], ready: new Map(), learned: [], t0: performance.now(), parallel: !!gl.getExtension('KHR_parallel_shader_compile'), used: [], started: 0, pending: 0, hits: 0, devices: new Set() };
  // prewarm(): learned programs started before the game has a device when every guest thread waits (the worker calls
  // it then; nothing is queried), not while the game computes (a first launch's long single-threaded startup: the GPU
  // process stays out of its way); once the device exists, at presents.
  // afterSlice() / beforeSlice(budgetMs): called by the worker when it yields and when it comes back — a fence placed
  // at the first and found signaled at the second (a query that does not wait; nothing was issued in between) means
  // the GPU process has executed every command: the started programs are resolved then, at the cost of a round trip
  // each (resolvePrewarmed). A GPU process behind (a heavy frame, a software rasterizer) leaves them to a later slice,
  // or to their first draw.
  const backend = {
    gl, device: null, programCache,
    prewarm() { if (!this.device && programCache.queue.length) prewarmPrograms(gl, programCache, null); },
    afterSlice() {
      if (!programCache.pending) return;
      if (programCache.fence) gl.deleteSync(programCache.fence);
      programCache.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush();
    },
    /** Back from the event loop: the GPU probe's fences signaled meanwhile are read (gpu-probe.js wake). */
    wake() { probe?.wake(); },
    beforeSlice(budgetMs) {
      probe?.wake();
      const f = programCache.fence;
      if (!f) return;
      if (!programCache.pending) { gl.deleteSync(f); programCache.fence = null; return; }
      if (gl.getSyncParameter(f, gl.SYNC_STATUS) !== gl.SIGNALED) return;
      gl.deleteSync(f); programCache.fence = null; programCache.caughtUp = (programCache.caughtUp ?? 0) + 1;
      const prog = resolvePrewarmed(gl, programCache, log, budgetMs);
      if (prog && programCache.glCtx?.gs) programCache.glCtx.gs.prog = prog; // (resolveProgram left it in use: the context's GL state cache, every device's)
    },
    createDevice(dev) { return this.device = new WebGLDevice(gl, dev, { log, dumpShaders: globalThis.ORTHROS_DUMP_SHADERS, captureFrame: globalThis.ORTHROS_CAPTURE_FRAME, captureDraws: globalThis.ORTHROS_CAPTURE_DRAWS, dump, noCull: globalThis.ORTHROS_NO_CULL, programCache, probe, busySource: backend }); },
  };
  return backend;
}
