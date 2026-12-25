// Texture, render-target, depth/stencil, vertex/index buffer, StretchRect and readback manager
// for the WASM SIMD software rasterizer (src/gfx/soft/).
// All 2D and cube textures (including render-target textures and float shadow maps) are stored in
// 4x4 micro-tiled layout inside SoftArena's shared WebAssembly.Memory so each 4x4 texel block fits
// in one 64-byte CPU cache line (and DXT1/3/5 decodes sequentially with zero scatter).
import { FMT, FLOAT_FORMATS, surfacePitch, surfaceBytes, readFloatTexels, writeFloatTexels, texChannels } from '../../win32/d3d8.js';
import { RT_FMT, LUT_GAMMA } from './arena.js';

export const STENCIL_FORMATS = new Set([73, 75, 79, 83]); // D15S1, D24S8, D24X4S4, D24FS8
export const isDxt = (f) => f === FMT.DXT1 || f === FMT.DXT2 || f === FMT.DXT3 || f === FMT.DXT4 || f === FMT.DXT5;

// Texture descriptor layout in WASM memory (480 bytes, 16-byte aligned)
export const TEX_DESC_BYTES = 480;
export const TEX_DESC_MAX_LEVELS = 14; // up to 8192x8192
export const TD = Object.freeze({
  KIND: 0,       // 0=2D, 1=Cube, 2=Volume
  FMT: 4,        // 0=RGBA8_T4, 1=R32F_T4, 2=RG32F_T4, 3=RGBA32F_T4, 4=RGBA8_LIN_3D
  MAX_LEVEL: 8,  // levels - 1
  FLAGS: 12,     // bit0=po2
  W0: 16,
  H0: 20,
  D0: 24,
  CH: 28,        // 1, 2, or 4 channels
  LEVELS: 32,    // 14 entries x 32 bytes: [dataPtr, w, h, stride4_or_pitch, w256(f32), h256(f32), pitchShift, clampReady]
});

export const TEX_FMT = Object.freeze({
  RGBA8_T4: 0,
  R32F_T4: 1,
  RG32F_T4: 2,
  RGBA32F_T4: 3,
  RGBA8_LIN_3D: 4,
});

/** Bytes per texel for a TEX_FMT class. */
export const texFmtBpp = (tf) => (tf === 3 ? 16 : tf === 2 ? 8 : 4);
/** log2(bytes per texel) for shift addressing. */
export const texFmtBppShift = (tf) => (tf === 3 ? 4 : tf === 2 ? 3 : 2);
/** Map a D3D format to our internal TEX_FMT class. */
export function d3dToTexFmt(fmt, isVolume = false) {
  if (isVolume) return TEX_FMT.RGBA8_LIN_3D;
  const fl = FLOAT_FORMATS.get(fmt);
  if (!fl) return TEX_FMT.RGBA8_T4;
  return fl.ch === 1 ? TEX_FMT.R32F_T4 : fl.ch === 2 ? TEX_FMT.RG32F_T4 : TEX_FMT.RGBA32F_T4;
}
/** Map TEX_FMT to RT_FMT for a render-target texture level. */
export function texFmtToRtFmt(tf) {
  return tf === TEX_FMT.R32F_T4 ? RT_FMT.R32F_LIN : tf === TEX_FMT.RG32F_T4 ? RT_FMT.RG32F_T4 : tf === TEX_FMT.RGBA32F_T4 ? RT_FMT.RGBA32F_T4 : RT_FMT.RGBA8_LIN;
}
/** Byte size of one 2D level (or one cube face of a level): linear row-major for RGBA8 & R32F, 4x4 micro-tiled for RG32F/RGBA32F. */
export function tiledLevelBytes(w, h, tf) {
  if (tf === TEX_FMT.RGBA8_T4 || tf === TEX_FMT.R32F_T4) return w * h * 4;
  const bw = Math.max(1, (w + 3) >> 2), bh = Math.max(1, (h + 3) >> 2);
  return bw * bh * 16 * texFmtBpp(tf);
}

// ---- Precomputed 8/16-bit -> RGBA8 lookup tables (packed u32 little-endian: R | G<<8 | B<<16 | A<<24)
const TABLE_BPP = {
  [FMT.R5G6B5]: 2, [FMT.X1R5G5B5]: 2, [FMT.A1R5G5B5]: 2, [FMT.A4R4G4B4]: 2, [FMT.X4R4G4B4]: 2,
  [FMT.A8L8]: 2, [FMT.V8U8]: 2, [FMT.L16]: 2, [FMT.A8]: 1, [FMT.L8]: 1, [FMT.P8]: 1, [FMT.A4L4]: 1,
};
const LUT_CACHE = new Map();
function formatLut(fmt) {
  let lut = LUT_CACHE.get(fmt);
  if (lut) return lut;
  const bpp = TABLE_BPP[fmt], count = bpp === 1 ? 256 : 65536;
  lut = new Uint32Array(count);
  for (let v = 0; v < count; v++) {
    let r = 0, g = 0, b = 0, a = 255;
    switch (fmt) {
      case FMT.R5G6B5: { const r5 = (v >> 11) & 31, g6 = (v >> 5) & 63, b5 = v & 31; r = (r5 << 3) | (r5 >> 2); g = (g6 << 2) | (g6 >> 4); b = (b5 << 3) | (b5 >> 2); break; }
      case FMT.X1R5G5B5: case FMT.A1R5G5B5: {
        const r5 = (v >> 10) & 31, g5 = (v >> 5) & 31, b5 = v & 31;
        r = (r5 << 3) | (r5 >> 2); g = (g5 << 3) | (g5 >> 2); b = (b5 << 3) | (b5 >> 2);
        a = fmt === FMT.A1R5G5B5 ? (v & 0x8000 ? 255 : 0) : 255; break;
      }
      case FMT.A4R4G4B4: case FMT.X4R4G4B4:
        r = ((v >> 8) & 15) * 17; g = ((v >> 4) & 15) * 17; b = (v & 15) * 17;
        a = fmt === FMT.A4R4G4B4 ? ((v >> 12) & 15) * 17 : 255; break;
      case FMT.A8: a = v; break;
      case FMT.L8: case FMT.P8: r = g = b = v; break;
      case FMT.L16: r = g = b = v >> 8; break;
      case FMT.A8L8: r = g = b = v & 0xff; a = v >> 8; break;
      case FMT.A4L4: r = g = b = (v & 15) * 17; a = (v >> 4) * 17; break;
      case FMT.V8U8: r = ((v & 0xff) + 128) & 0xff; g = ((v >> 8) + 128) & 0xff; b = 255; break;
    }
    lut[v] = (r | (g << 8) | (b << 16) | (a << 24)) >>> 0;
  }
  LUT_CACHE.set(fmt, lut);
  return lut;
}

/**
 * Decode a DXT1/2/3/4/5 surface directly into linear row-major RGBA8 in `dstU32` at `dstWordOff`.
 */
export function decodeDxtTiled(fmt, src, srcOff, w, h, dstU32, dstWordOff, dstPitchWords = w) {
  const bw = Math.max(1, (w + 3) >> 2), bh = Math.max(1, (h + 3) >> 2);
  const bs = fmt === FMT.DXT1 ? 8 : 16;
  const isDxt1 = fmt === FMT.DXT1, isDxt3 = fmt === FMT.DXT2 || fmt === FMT.DXT3;
  const col = new Uint32Array(4), at = new Uint8Array(8), alphas = new Uint8Array(16);
  for (let by = 0; by < bh; by++) {
    const y0 = by * 4, maxRy = Math.min(4, h - y0);
    for (let bx = 0; bx < bw; bx++) {
      let p = srcOff + (by * bw + bx) * bs;
      if (!isDxt1) {
        if (isDxt3) {
          for (let i = 0; i < 8; i++) {
            const b = src[p + i];
            alphas[i * 2] = (b & 15) * 17;
            alphas[i * 2 + 1] = (b >> 4) * 17;
          }
        } else {
          const a0 = src[p], a1 = src[p + 1];
          at[0] = a0; at[1] = a1;
          if (a0 > a1) {
            at[2] = (6 * a0 + a1 + 3) / 7 | 0; at[3] = (5 * a0 + 2 * a1 + 3) / 7 | 0; at[4] = (4 * a0 + 3 * a1 + 3) / 7 | 0;
            at[5] = (3 * a0 + 4 * a1 + 3) / 7 | 0; at[6] = (2 * a0 + 5 * a1 + 3) / 7 | 0; at[7] = (a0 + 6 * a1 + 3) / 7 | 0;
          } else {
            at[2] = (4 * a0 + a1 + 2) / 5 | 0; at[3] = (3 * a0 + 2 * a1 + 2) / 5 | 0;
            at[4] = (2 * a0 + 3 * a1 + 2) / 5 | 0; at[5] = (a0 + 4 * a1 + 2) / 5 | 0;
            at[6] = 0; at[7] = 255;
          }
          const lo = src[p + 2] | (src[p + 3] << 8) | (src[p + 4] << 16);
          const hi = src[p + 5] | (src[p + 6] << 8) | (src[p + 7] << 16);
          for (let i = 0; i < 8; i++) alphas[i] = at[(lo >>> (3 * i)) & 7];
          for (let i = 0; i < 8; i++) alphas[8 + i] = at[(hi >>> (3 * i)) & 7];
        }
        p += 8;
      }
      const c0 = src[p] | (src[p + 1] << 8), c1 = src[p + 2] | (src[p + 3] << 8);
      const r0s = (c0 >> 11) & 31, g0s = (c0 >> 5) & 63, b0s = c0 & 31;
      const r1s = (c1 >> 11) & 31, g1s = (c1 >> 5) & 63, b1s = c1 & 31;
      const r0 = (r0s << 3) | (r0s >> 2), g0 = (g0s << 2) | (g0s >> 4), b0 = (b0s << 3) | (b0s >> 2);
      const r1 = (r1s << 3) | (r1s >> 2), g1 = (g1s << 2) | (g1s >> 4), b1 = (b1s << 3) | (b1s >> 2);
      col[0] = (r0 | (g0 << 8) | (b0 << 16) | 0xff000000) >>> 0;
      col[1] = (r1 | (g1 << 8) | (b1 << 16) | 0xff000000) >>> 0;
      if (!isDxt1 || c0 > c1) {
        col[2] = ((((2 * r0 + r1 + 1) / 3 | 0)) | (((2 * g0 + g1 + 1) / 3 | 0) << 8) | (((2 * b0 + b1 + 1) / 3 | 0) << 16) | 0xff000000) >>> 0;
        col[3] = ((((r0 + 2 * r1 + 1) / 3 | 0)) | (((g0 + 2 * g1 + 1) / 3 | 0) << 8) | (((b0 + 2 * b1 + 1) / 3 | 0) << 16) | 0xff000000) >>> 0;
      } else {
        col[2] = (((r0 + r1 + 1) >> 1) | (((g0 + g1 + 1) >> 1) << 8) | (((b0 + b1 + 1) >> 1) << 16) | 0xff000000) >>> 0;
        col[3] = 0;
      }
      const idx = src[p + 4] | (src[p + 5] << 8) | (src[p + 6] << 16) | (src[p + 7] << 24);
      const x0 = bx * 4, maxRx = Math.min(4, w - x0);
      if (isDxt1) {
        for (let ry = 0; ry < maxRy; ry++) {
          const row = dstWordOff + (y0 + ry) * dstPitchWords + x0;
          const shift = ry * 8;
          for (let rx = 0; rx < maxRx; rx++) dstU32[row + rx] = col[(idx >>> (shift + rx * 2)) & 3];
        }
      } else {
        for (let ry = 0; ry < maxRy; ry++) {
          const row = dstWordOff + (y0 + ry) * dstPitchWords + x0;
          const base = ry * 4;
          for (let rx = 0; rx < maxRx; rx++) {
            const i = base + rx;
            dstU32[row + rx] = ((col[(idx >>> (2 * i)) & 3] & 0x00ffffff) | (alphas[i] << 24)) >>> 0;
          }
        }
      }
    }
  }
}

/**
 * Convert an uncompressed guest surface (or sub-rectangle) directly into linear row-major RGBA8
 * in `dstU32` at `dstWordOff`.
 */
export function uploadRgbaTiled(mem, fmt, addr, w, h, pitch, dstU32, dstWordOff, rect = null, dstPitchWords = w) {
  const x0 = rect ? Math.max(0, rect[0]) : 0, y0 = rect ? Math.max(0, rect[1]) : 0;
  const x1 = rect ? Math.min(w, rect[2]) : w, y1 = rect ? Math.min(h, rect[3]) : h;
  const u8 = mem.u8;
  const bpp = TABLE_BPP[fmt];
  if (bpp) {
    const lut = formatLut(fmt);
    if (bpp === 1) {
      for (let y = y0; y < y1; y++) {
        const dRow = dstWordOff + y * dstPitchWords, row = addr + y * pitch;
        for (let x = x0; x < x1; x++) dstU32[dRow + x] = lut[u8[row + x]];
      }
    } else {
      for (let y = y0; y < y1; y++) {
        const dRow = dstWordOff + y * dstPitchWords, row = addr + y * pitch;
        for (let x = x0; x < x1; x++) {
          const s = row + x * 2;
          dstU32[dRow + x] = lut[u8[s] | (u8[s + 1] << 8)];
        }
      }
    }
    return;
  }
  const isX8 = fmt === FMT.X8R8G8B8, isX8B = fmt === FMT.X8B8G8R8;
  // Fast 32-bit word path for A8R8G8B8 / X8R8G8B8 / A8B8G8R8 / X8B8G8R8 (eliminates 4x byte loads + shifts!)
  if ((fmt === FMT.A8R8G8B8 || isX8 || fmt === FMT.A8B8G8R8 || isX8B) && (addr & 3) === 0 && (pitch & 3) === 0) {
    const srcU32 = mem.u32, srcBase = addr >>> 2, pitchW = pitch >>> 2;
    if (fmt === FMT.A8B8G8R8) {
      for (let y = y0; y < y1; y++) {
        const sRow = srcBase + y * pitchW;
        dstU32.set(srcU32.subarray(sRow + x0, sRow + x1), dstWordOff + y * dstPitchWords + x0);
      }
      return;
    }
    if (isX8B) {
      for (let y = y0; y < y1; y++) {
        const dRow = dstWordOff + y * dstPitchWords, sRow = srcBase + y * pitchW;
        for (let x = x0; x < x1; x++) dstU32[dRow + x] = (srcU32[sRow + x] | 0xff000000) >>> 0;
      }
      return;
    }
    const alphaMask = isX8 ? 0xff000000 : 0;
    const keepMask = isX8 ? 0x0000ff00 : 0xff00ff00;
    for (let y = y0; y < y1; y++) {
      const dRow = dstWordOff + y * dstPitchWords, sRow = srcBase + y * pitchW;
      for (let x = x0; x < x1; x++) {
        const v = srcU32[sRow + x];
        dstU32[dRow + x] = ((v & keepMask) | ((v & 0xff) << 16) | ((v >>> 16) & 0xff) | alphaMask) >>> 0;
      }
    }
    return;
  }
  for (let y = y0; y < y1; y++) {
    const dRow = dstWordOff + y * dstPitchWords, row = addr + y * pitch;
    for (let x = x0; x < x1; x++) {
      let px;
      switch (fmt) {
        case FMT.A8R8G8B8: case FMT.X8R8G8B8: {
          const s = row + x * 4;
          px = (u8[s + 2] | (u8[s + 1] << 8) | (u8[s] << 16) | ((isX8 ? 255 : u8[s + 3]) << 24)) >>> 0; break;
        }
        case FMT.A8B8G8R8: case FMT.X8B8G8R8: {
          const s = row + x * 4;
          px = (u8[s] | (u8[s + 1] << 8) | (u8[s + 2] << 16) | ((isX8B ? 255 : u8[s + 3]) << 24)) >>> 0; break;
        }
        case FMT.R8G8B8: {
          const s = row + x * 3;
          px = (u8[s + 2] | (u8[s + 1] << 8) | (u8[s] << 16) | 0xff000000) >>> 0; break;
        }
        case FMT.Q8W8V8U8: {
          const s = row + x * 4;
          px = (((u8[s] + 128) & 0xff) | (((u8[s + 1] + 128) & 0xff) << 8) | (((u8[s + 2] + 128) & 0xff) << 16) | (((u8[s + 3] + 128) & 0xff) << 24)) >>> 0; break;
        }
        case FMT.V16U16: {
          const s = row + x * 4;
          px = (((u8[s + 1] + 128) & 0xff) | (((u8[s + 3] + 128) & 0xff) << 8) | 0xffff0000) >>> 0; break;
        }
        case FMT.G16R16: {
          const s = row + x * 4;
          px = (u8[s + 1] | (u8[s + 3] << 8) | 0xff000000) >>> 0; break;
        }
        case FMT.A2B10G10R10: case FMT.A2R10G10B10: {
          const s = row + x * 4;
          const v = u8[s] | (u8[s + 1] << 8) | (u8[s + 2] << 16) | (u8[s + 3] << 24);
          const r = (v & 1023) >> 2, g = ((v >> 10) & 1023) >> 2, b = ((v >> 20) & 1023) >> 2, a = ((v >>> 30) & 3) * 85;
          px = fmt === FMT.A2B10G10R10 ? (r | (g << 8) | (b << 16) | (a << 24)) >>> 0 : (b | (g << 8) | (r << 16) | (a << 24)) >>> 0; break;
        }
        default: {
          if (!uploadRgbaTiled._warned) uploadRgbaTiled._warned = new Set();
          if (!uploadRgbaTiled._warned.has(fmt)) { uploadRgbaTiled._warned.add(fmt); console.warn?.(`d3d-soft: unsupported texture format ${fmt}, treating as X8R8G8B8`); }
          const s = row + x * 4;
          px = (u8[s + 2] | (u8[s + 1] << 8) | (u8[s] << 16) | 0xff000000) >>> 0; break;
        }
      }
      dstU32[dRow + x] = px;
    }
  }
}

/** Upload a floating-point texture level (R16F/R32F/G16R16F/G32R32F/A16B16G16R16F/A32B32G32R32F) into 4x4 micro-tiled f32. */
export function uploadFloatTiled(mem, fmt, addr, w, h, pitch, dstF32, dstFloatOff, tf) {
  const rgba = readFloatTexels(mem.u8, addr, w, h, pitch, fmt);
  if (tf === TEX_FMT.R32F_T4) {
    for (let i = 0, n = w * h; i < n; i++) dstF32[dstFloatOff + i] = rgba[i * 4];
    return;
  }
  const ch = tf === TEX_FMT.RG32F_T4 ? 2 : 4;
  const bw = Math.max(1, (w + 3) >> 2);
  for (let y = 0; y < h; y++) {
    const ty = (y >> 2) * bw, ry = (y & 3) << 2;
    for (let x = 0; x < w; x++) {
      const si = (y * w + x) * 4;
      const di = dstFloatOff + (((ty + (x >> 2)) << 4) + ry + (x & 3)) * ch;
      dstF32[di] = rgba[si];
      if (ch >= 2) dstF32[di + 1] = rgba[si + 1];
      if (ch === 4) { dstF32[di + 2] = rgba[si + 2]; dstF32[di + 3] = rgba[si + 3]; }
    }
  }
}

/** Upload a 3D volume texture level linearly as RGBA8 (supports all 2D formats including DXT1-5, G16R16, A2B10G10R10, Q8W8V8U8, V16U16). */
export function uploadVolumeLinear(mem, fmt, l, dstU32, dstWordOff) {
  const w = l.width, h = l.height, d = l.depth;
  const dxt = isDxt(fmt);
  const sliceBytes = l.slice || (dxt ? Math.max(1, (h + 3) >> 2) * l.pitch : h * l.pitch);
  const base = l.mem >>> 0;
  for (let z = 0; z < d; z++) {
    const zBase = base + z * sliceBytes;
    const dBase = dstWordOff + z * w * h;
    if (dxt) decodeDxtTiled(fmt, mem.u8, zBase, w, h, dstU32, dBase, w);
    else uploadRgbaTiled(mem, fmt, zBase, w, h, l.pitch, dstU32, dBase, null, w);
  }
}

/**
 * Manages textures, render targets, depth/stencil surfaces, and vertex/index buffers inside SoftArena.
 */
export class SoftResources {
  /**
   * @param {import('./arena.js').SoftArena} arena
   * @param {any} mem
   * @param {(m: string) => void} log
   * @param {{ waitInFlight?: () => void, flushPass?: () => void, getProtectedTexIds?: () => Set<number>|null }} [hooks]
   */
  constructor(arena, mem, log, hooks = {}) {
    this.arena = arena;
    this.mem = mem;
    this.log = log;
    this.pool = hooks.pool ?? null;
    this.waitInFlight = hooks.waitInFlight ?? null;
    this.flushPass = hooks.flushPass ?? null;
    this.getProtectedTexIds = hooks.getProtectedTexIds ?? null;
    /** texture id -> SoftTexRecord */
    this.textures = new Map();
    /** surface id -> SoftTargetRecord */
    this.targets = new Map();
    /** depth surface id -> SoftDepthRecord */
    this.depths = new Map();
    /** buffer id -> SoftBufRecord */
    this.buffers = new Map();
    /** texture id -> { levels: Uint8Array[], bytes: number } detached copy of evicted WASM levels (LRU-capped) */
    this.evictedBackings = new Map();
    this.evictedBytes = 0;
    this.maxEvictedBytes = hooks.maxEvictedBytes ?? (128 << 20);
    this.useTick = 0;
    this.stats = { uploads: 0, uploadBytes: 0, texConvMs: 0, bufBytes: 0, blits: 0, readbacks: 0, evictions: 0, evictedDropped: 0 };
    // Null 1x1 black (0,0,0,255) textures for unbound stages (2D, Cube, Volume)
    this.nullAllocs = [];
    this.null2dPtr = this.createNullTexture(0);
    this.nullCubePtr = this.createNullTexture(1);
    this.nullVolPtr = this.createNullTexture(2);
  }

  storeEvictedBacking(id, savedLevels, totalBytes) {
    this.dropEvictedBacking(id);
    if (this.maxEvictedBytes <= 0 || totalBytes > this.maxEvictedBytes) {
      this.stats.evictedDropped++;
      return false;
    }
    while (this.evictedBytes + totalBytes > this.maxEvictedBytes && this.evictedBackings.size > 0) {
      const oldestKey = this.evictedBackings.keys().next().value;
      this.dropEvictedBacking(oldestKey);
      this.stats.evictedDropped++;
    }
    this.evictedBackings.set(id, { levels: savedLevels, bytes: totalBytes });
    this.evictedBytes += totalBytes;
    return true;
  }

  takeEvictedBacking(id) {
    const ent = this.evictedBackings.get(id);
    if (!ent) return null;
    this.evictedBackings.delete(id);
    this.evictedBytes -= ent.bytes;
    return ent;
  }

  dropEvictedBacking(id) {
    const ent = this.evictedBackings.get(id);
    if (!ent) return;
    this.evictedBackings.delete(id);
    this.evictedBytes -= ent.bytes;
  }

  /**
   * Allocate `bytes` from SoftArena persistent heap, evicting LRU guest-backed non-RT textures
   * when the heap approaches its maximum size so long sessions never crash on OOM.
   */
  mallocOrEvict(bytes, protectIds = null) {
    let ptr = this.arena.malloc(bytes);
    if (ptr) return ptr;

    const tryEvict = (extraProtect) => {
      const cands = [];
      for (const rec of this.textures.values()) {
        if (protectIds?.has(rec.id) || extraProtect?.has(rec.id)) continue;
        const r = rec.res;
        if (!r || (r.usage & 1)) continue; // never evict render-target textures
        const surfs = r.faces ? r.faces.flat() : (r.levels ?? []);
        let canEvict = surfs.length > 0;
        for (let i = 0; i < surfs.length; i++) {
          if (this.targets.has(surfs[i].id)) { canEvict = false; break; }
        }
        if (canEvict) cands.push(rec);
      }
      if (!cands.length) return 0;
      cands.sort((a, b) => a.lastUsed - b.lastUsed);
      this.waitInFlight?.();
      this.arena.views();
      for (let i = 0; i < cands.length; i++) {
        const rec = cands[i];
        const r = rec.res;
        // Snapshot already-decoded WASM level bytes into LRU-capped JS backing BEFORE freeing so reloading later
        // never reads guest RAM that the emulator may have overwritten or freed (and never leaks unbounded RAM!).
        let totalBytes = 0;
        for (let j = 0; j < rec.levels.length; j++) totalBytes += rec.levels[j].bytes;
        const canKeep = this.maxEvictedBytes > 0 && totalBytes <= this.maxEvictedBytes;
        const savedLevels = canKeep ? new Array(rec.levels.length) : null;
        for (let j = 0; j < rec.levels.length; j++) {
          const la = rec.levels[j];
          if (savedLevels) savedLevels[j] = this.arena.u8.slice(la.ptr, la.ptr + la.bytes);
          this.arena.free(la.ptr, la.bytes);
        }
        if (savedLevels) this.storeEvictedBacking(rec.id, savedLevels, totalBytes);
        else this.stats.evictedDropped++;
        this.arena.free(rec.descPtr, TEX_DESC_BYTES);
        this.textures.delete(rec.id);
        r.levelsClean = false;
        this.stats.evictions++;
        ptr = this.arena.malloc(bytes);
        if (ptr) return ptr;
      }
      return 0;
    };

    ptr = tryEvict(this.getProtectedTexIds?.());
    if (ptr) return ptr;
    if (this.flushPass) {
      this.flushPass();
      ptr = this.arena.malloc(bytes);
      if (ptr) return ptr;
      ptr = tryEvict(null);
      if (ptr) return ptr;
    }
    return 0;
  }

  createNullTexture(kind) {
    const A = this.arena;
    const descPtr = A.malloc(TEX_DESC_BYTES);
    const dataBytes = kind === 1 ? 6 * 64 : 64;
    const dataPtr = A.malloc(dataBytes);
    this.nullAllocs.push({ descPtr, dataPtr, dataBytes });
    A.views();
    A.u8.fill(0, descPtr, descPtr + TEX_DESC_BYTES);
    // (0, 0, 0, 255) black with opaque alpha (matches WebGLDevice.bindNullTexture)
    const u32 = A.u32;
    for (let i = 0; i < (dataBytes >> 2); i++) u32[(dataPtr >> 2) + i] = 0xff000000;
    const i32 = A.i32, di = descPtr >> 2;
    i32[di + (TD.KIND >> 2)] = kind;
    i32[di + (TD.FMT >> 2)] = kind === 2 ? TEX_FMT.RGBA8_LIN_3D : TEX_FMT.RGBA8_T4;
    i32[di + (TD.MAX_LEVEL >> 2)] = 0;
    i32[di + (TD.FLAGS >> 2)] = 1; // po2
    i32[di + (TD.W0 >> 2)] = 1;
    i32[di + (TD.H0 >> 2)] = 1;
    i32[di + (TD.D0 >> 2)] = 1;
    i32[di + (TD.CH >> 2)] = 4;
    const li = (descPtr + TD.LEVELS) >> 2;
    const f32 = A.f32;
    i32[li] = dataPtr; i32[li + 1] = 1; i32[li + 2] = 1; i32[li + 3] = kind === 2 ? 1 : 4;
    f32[li + 4] = 256.0; f32[li + 5] = 256.0; i32[li + 6] = kind === 2 ? 0 : 2; i32[li + 7] = 0;
    return descPtr;
  }

  /** Ensure a mirror/D3D texture `t` is allocated and up to date in WASM memory. Returns SoftTexRecord. */
  ensureTexture(t, protectIds = null) {
    let rec = this.textures.get(t.id);
    if (rec) {
      rec.lastUsed = ++this.useTick;
      if (t.levelsClean === true) return rec;
    }
    const A = this.arena;
    const isCube = !!t.faces, isVol = !!t.depth;
    const tf = d3dToTexFmt(t.fmt, isVol);
    const levels = isCube ? t.faces[0] : t.levels;
    const nLevels = Math.min(TEX_DESC_MAX_LEVELS, levels.length);
    if (!rec) {
      const descPtr = this.mallocOrEvict(TEX_DESC_BYTES, protectIds);
      if (!descPtr) throw new Error('SoftArena OOM allocating texture descriptor');
      const w0Raw = Math.max(1, levels[0].width), h0Raw = Math.max(1, levels[0].height);
      const po2 = (w0Raw & (w0Raw - 1)) === 0 && (h0Raw & (h0Raw - 1)) === 0 ? 1 : 0;
      // +1 wrap-edge padding on non-RT PO2 RGBA8 2D textures: eliminates ALL WRAP/WRAP boundary checks & seam fallbacks!
      const useWrapPad = !isCube && !isVol && !(t.usage & 1) && tf === TEX_FMT.RGBA8_T4 && po2 === 1;
      const evicted = this.takeEvictedBacking(t.id);
      const levelAllocs = [];
      let restoredAll = !!evicted;
      for (let i = 0; i < nLevels; i++) {
        const s = levels[i];
        const w = Math.max(1, s.width), h = Math.max(1, s.height), d = isVol ? Math.max(1, s.depth) : 1;
        const padW = useWrapPad ? w + 1 : w, padH = useWrapPad ? h + 1 : h;
        const perFace = isVol ? w * h * d * 4 : useWrapPad ? padW * padH * 4 : tiledLevelBytes(w, h, tf);
        const total = isCube ? perFace * 6 : perFace;
        const ptr = this.mallocOrEvict(total, protectIds);
        if (!ptr) {
          for (let j = 0; j < levelAllocs.length; j++) A.free(levelAllocs[j].ptr, levelAllocs[j].bytes);
          A.free(descPtr, TEX_DESC_BYTES);
          if (evicted) this.storeEvictedBacking(t.id, evicted.levels, evicted.bytes);
          throw new Error(`SoftArena OOM allocating texture #${t.id} level ${i} (${total} B)`);
        }
        A.views();
        // Restore detached backing if this texture was evicted earlier (immune to overwritten guest RAM!)
        const saved = evicted && evicted.levels[i] && evicted.levels[i].byteLength === total ? evicted.levels[i] : null;
        if (!saved) {
          restoredAll = false;
          // If snapshot was dropped by LRU cap, re-upload from guest RAM if still mapped
          if (isCube) { for (let f = 0; f < 6; f++) if (t.faces[f][i]) t.faces[f][i].uploaded = false; }
          else s.uploaded = false;
        }
        const willUpload = !isCube && !isVol && !(t.usage & 1) && !!s.mem && (s.dirty || !s.uploaded);
        if (saved) {
          A.u8.set(saved, ptr);
        } else if (!willUpload) {
          if (tf === TEX_FMT.RGBA8_T4 || tf === TEX_FMT.RGBA8_LIN_3D) {
            A.u8.fill(0, ptr, ptr + total);
          } else {
            A.f32.fill(0, ptr >> 2, (ptr + total) >> 2);
          }
        }
        levelAllocs.push({
          ptr, bytes: total, perFace, w, h, d, wrapPad: useWrapPad,
          stride4: isVol ? d : tf === TEX_FMT.RGBA8_T4 ? padW * 4 : tf === TEX_FMT.R32F_T4 ? w * 4 : Math.max(1, (w + 3) >> 2),
        });
      }
      A.views();
      const i32 = A.i32, di = descPtr >> 2;
      const w0 = levelAllocs[0].w, h0 = levelAllocs[0].h, d0 = levelAllocs[0].d;
      i32[di + (TD.KIND >> 2)] = isCube ? 1 : isVol ? 2 : 0;
      i32[di + (TD.FMT >> 2)] = tf;
      i32[di + (TD.MAX_LEVEL >> 2)] = nLevels - 1;
      i32[di + (TD.FLAGS >> 2)] = po2;
      i32[di + (TD.W0 >> 2)] = w0;
      i32[di + (TD.H0 >> 2)] = h0;
      i32[di + (TD.D0 >> 2)] = d0;
      i32[di + (TD.CH >> 2)] = texChannels(t.fmt);
      const f32 = A.f32;
      for (let i = 0; i < nLevels; i++) {
        const la = levelAllocs[i], li = (descPtr + TD.LEVELS + i * 32) >> 2;
        const p = la.stride4;
        const pShift = (p > 0 && (p & (p - 1)) === 0) ? (31 - Math.clz32(p)) : -1;
        // li+7 flags: bit0 = clampReady (w>=2 && h>=2), bit1 = wrapPadReady (+1 right/bottom wrap border)
        const meta = ((la.w >= 2 && la.h >= 2) ? 1 : 0) | (la.wrapPad ? 2 : 0);
        i32[li] = la.ptr; i32[li + 1] = la.w; i32[li + 2] = la.h; i32[li + 3] = p;
        f32[li + 4] = la.w * 256.0; f32[li + 5] = la.h * 256.0;
        i32[li + 6] = pShift; i32[li + 7] = meta;
      }
      void restoredAll;
      rec = { id: t.id, res: t, descPtr, tf, isCube, isVol, levels: levelAllocs, ch: texChannels(t.fmt), lastUsed: ++this.useTick };
      this.textures.set(t.id, rec);
    }

    // Upload any dirty levels from guest memory
    if (isVol) {
      for (let i = 0; i < nLevels; i++) {
        const l = t.levels[i];
        if ((l.dirty || !l.uploaded) && l.mem) {
          const t0 = performance.now();
          A.views();
          uploadVolumeLinear(this.mem, t.fmt, l, A.u32, rec.levels[i].ptr >> 2);
          l.dirty = false; l.uploaded = true;
          this.stats.uploads++; this.stats.uploadBytes += rec.levels[i].bytes;
          this.stats.texConvMs += performance.now() - t0;
        }
      }
    } else if (isCube) {
      for (let f = 0; f < 6; f++) {
        const fl = t.faces[f];
        for (let i = 0; i < nLevels; i++) {
          const s = fl[i];
          if ((s.dirty || !s.uploaded) && s.mem) {
            this.uploadSurfaceLevel(s, rec.levels[i], rec.tf, f * rec.levels[i].perFace);
          }
        }
      }
    } else {
      for (let i = 0; i < nLevels; i++) {
        const s = t.levels[i];
        if ((s.dirty || !s.uploaded) && s.mem) {
          this.uploadSurfaceLevel(s, rec.levels[i], rec.tf, 0);
        }
      }
    }
    t.levelsClean = true;
    return rec;
  }

  uploadSurfaceLevel(s, la, tf, faceByteOff) {
    const t0 = performance.now();
    const A = this.arena; A.views();
    const ptr = la.ptr + faceByteOff;
    const dstPitchWords = la.wrapPad ? (la.stride4 >> 2) : la.w;
    if (tf !== TEX_FMT.RGBA8_T4) {
      uploadFloatTiled(this.mem, s.fmt, s.mem >>> 0, s.width, s.height, s.pitch, A.f32, ptr >> 2, tf);
    } else if (isDxt(s.fmt)) {
      const bw = Math.max(1, (s.width + 3) >> 2), bh = Math.max(1, (s.height + 3) >> 2);
      const bs = s.fmt === FMT.DXT1 ? 8 : 16;
      const fmtCode = s.fmt === FMT.DXT1 ? 0 : (s.fmt === FMT.DXT2 || s.fmt === FMT.DXT3) ? 1 : 2;
      if (!this.pool?.decodeDxt(fmtCode, this.mem.u8, s.mem >>> 0, bw * bh * bs, ptr, s.width, s.height, dstPitchWords)) {
        A.views();
        decodeDxtTiled(s.fmt, this.mem.u8, s.mem >>> 0, s.width, s.height, A.u32, ptr >> 2, dstPitchWords);
      }
      A.views();
    } else {
      uploadRgbaTiled(this.mem, s.fmt, s.mem >>> 0, s.width, s.height, s.pitch, A.u32, ptr >> 2, s.uploaded ? s.dirtyRect : null, dstPitchWords);
    }
    if (la.wrapPad) {
      // Fill +1 right column (col w = col 0) and +1 bottom row (row h = row 0, incl. corner)
      const base = ptr >> 2, u32 = A.u32, w = la.w, h = la.h;
      for (let y = 0; y < h; y++) u32[base + y * dstPitchWords + w] = u32[base + y * dstPitchWords];
      u32.copyWithin(base + h * dstPitchWords, base, base + dstPitchWords);
    }
    s.dirty = false; s.dirtyRect = null; s.uploaded = true;
    this.stats.uploads++; this.stats.uploadBytes += la.perFace;
    this.stats.texConvMs += performance.now() - t0;
  }

  /** Ensure a render target surface (back buffer, standalone RT, or texture level) has storage. */
  ensureTarget(rt, isBack) {
    let rec = this.targets.get(rt.id);
    if (rec && rec.w === rt.width && rec.h === rt.height) return rec;
    if (rec) this.destroyTarget(rt.id);
    const A = this.arena, w = Math.max(1, rt.width), h = Math.max(1, rt.height);
    if (!isBack && rt.owner && (rt.owner.levels || rt.owner.faces)) {
      const tex = this.ensureTexture(rt.owner);
      const lvIdx = rt.level ?? 0;
      const lv = tex.levels[lvIdx];
      // If a non-RT-flagged texture is ever bound as a render target, disable wrapPad fast path on this level
      if (lv.wrapPad) {
        A.views();
        A.i32[(tex.descPtr + TD.LEVELS + lvIdx * 32 + 28) >> 2] &= ~2;
        lv.wrapPad = false;
      }
      const faceOff = rt.owner.faces ? (rt.face ?? 0) * lv.perFace : 0;
      const rtFmt = texFmtToRtFmt(tex.tf);
      rec = {
        id: rt.id, surf: rt, w, h, back: false, ownedMem: false, tex,
        ptr: lv.ptr + faceOff, bytes: lv.perFace, fmt: rtFmt, stride: lv.stride4, ch: tex.ch,
      };
    } else {
      const fl = FLOAT_FORMATS.get(rt.fmt);
      let fmt, bytes, stride;
      if (isBack || !fl) {
        fmt = RT_FMT.RGBA8_LIN; stride = w * 4; bytes = stride * h;
      } else if (fl.ch === 1) {
        fmt = RT_FMT.R32F_LIN; stride = w * 4; bytes = stride * h;
      } else {
        const tf = d3dToTexFmt(rt.fmt, false);
        fmt = texFmtToRtFmt(tf); stride = Math.max(1, (w + 3) >> 2); bytes = tiledLevelBytes(w, h, tf);
      }
      const ptr = this.mallocOrEvict(bytes);
      if (!ptr) throw new Error(`SoftArena OOM allocating render target #${rt.id} (${w}x${h})`);
      A.views(); A.u8.fill(0, ptr, ptr + bytes);
      rec = { id: rt.id, surf: rt, w, h, back: !!isBack, ownedMem: true, tex: null, ptr, bytes, fmt, stride, ch: fl ? fl.ch : 4 };
    }
    this.targets.set(rt.id, rec);
    return rec;
  }

  /** Ensure a depth/stencil surface has F32 depth (and U8 stencil if its format includes stencil). */
  ensureDepth(ds) {
    if (!ds) return null;
    let rec = this.depths.get(ds.id);
    if (rec && rec.w === ds.width && rec.h === ds.height) return rec;
    if (rec) this.destroyDepth(ds.id);
    const A = this.arena, w = Math.max(1, ds.width), h = Math.max(1, ds.height);
    const hasStencil = STENCIL_FORMATS.has(ds.fmt);
    const dBytes = w * h * 4, sBytes = hasStencil ? w * h : 0;
    const dPtr = this.mallocOrEvict(dBytes);
    if (!dPtr) throw new Error(`SoftArena OOM allocating depth #${ds.id} (${w}x${h})`);
    const sPtr = hasStencil ? this.mallocOrEvict(sBytes) : 0;
    if (hasStencil && !sPtr) {
      A.free(dPtr, dBytes);
      throw new Error(`SoftArena OOM allocating stencil #${ds.id} (${w}x${h})`);
    }
    A.views();
    A.f32.fill(1.0, dPtr >> 2, (dPtr + dBytes) >> 2);
    if (sPtr) A.u8.fill(0, sPtr, sPtr + sBytes);
    rec = { id: ds.id, w, h, dPtr, dBytes, sPtr, sBytes, hasStencil };
    this.depths.set(ds.id, rec);
    return rec;
  }

  /** Ensure a vertex/index buffer is mirrored in WASM memory (uploads only dirty ranges). */
  ensureBuffer(b) {
    let rec = this.buffers.get(b.id);
    const A = this.arena;
    if (!rec || rec.len < b.length) {
      if (rec) { A.free(rec.ptr, rec.len); this.buffers.delete(b.id); }
      const len = Math.max(64, b.length);
      const ptr = this.mallocOrEvict(len);
      if (!ptr) throw new Error(`SoftArena OOM allocating buffer #${b.id} (${len} B)`);
      rec = { id: b.id, ptr, len };
      this.buffers.set(b.id, rec);
      b.dirty = true; b.dirtyRange = false;
    }
    if (b.dirty && b.length > 0) {
      A.views();
      const src = b.shadow ?? this.mem.u8, at = b.shadow ? 0 : b.mem >>> 0;
      const lo = b.dirtyRange ? Math.max(0, b.dirtyLo) : 0;
      const hi = b.dirtyRange ? Math.min(b.length, b.dirtyHi) : b.length;
      if (hi > lo) {
        A.u8.set(src.subarray(at + lo, at + hi), rec.ptr + lo);
        this.stats.bufBytes += hi - lo;
      }
      b.dirty = false; b.dirtyRange = false;
    }
    return rec;
  }

  destroyTarget(id) {
    const rec = this.targets.get(id);
    if (!rec) return;
    if (rec.ownedMem) this.arena.free(rec.ptr, rec.bytes);
    this.targets.delete(id);
  }
  destroyDepth(id) {
    const rec = this.depths.get(id);
    if (!rec) return;
    this.arena.free(rec.dPtr, rec.dBytes);
    if (rec.sPtr) this.arena.free(rec.sPtr, rec.sBytes);
    this.depths.delete(id);
  }
  destroyResource(r) {
    if (!r) return;
    const b = this.buffers.get(r.id);
    if (b) { this.arena.free(b.ptr, b.len); this.buffers.delete(r.id); }
    this.dropEvictedBacking(r.id);
    const t = this.textures.get(r.id);
    if (t) {
      // Remove any target wrappers referencing this texture's levels
      for (const lv of r.faces ? r.faces.flat() : (r.levels ?? [])) this.targets.delete(lv.id);
      for (const la of t.levels) this.arena.free(la.ptr, la.bytes);
      this.arena.free(t.descPtr, TEX_DESC_BYTES);
      this.textures.delete(r.id);
    }
    this.destroyTarget(r.id);
    this.destroyDepth(r.id);
  }

  /** Free all targets and depths (called on device reset/destroy). */
  dropTargets() {
    for (const id of [...this.targets.keys()]) this.destroyTarget(id);
    for (const id of [...this.depths.keys()]) this.destroyDepth(id);
  }

  /** Destroy every persistent allocation (buffers, textures, targets, depths, null textures). */
  destroyAll() {
    this.dropTargets();
    for (const b of this.buffers.values()) this.arena.free(b.ptr, b.len);
    this.buffers.clear();
    for (const t of this.textures.values()) {
      for (const la of t.levels) this.arena.free(la.ptr, la.bytes);
      this.arena.free(t.descPtr, TEX_DESC_BYTES);
    }
    this.textures.clear();
    this.evictedBackings.clear();
    this.evictedBytes = 0;
    for (const n of this.nullAllocs) {
      this.arena.free(n.dataPtr, n.dataBytes);
      this.arena.free(n.descPtr, TEX_DESC_BYTES);
    }
    this.nullAllocs.length = 0;
  }

  /** Read one pixel (r,g,b,a in 0..255 or float) from a target record at (x, y). */
  readTargetRgba8(rec, out = new Uint8Array(rec.w * rec.h * 4)) {
    const A = this.arena; A.views();
    const w = rec.w, h = rec.h;
    if (rec.fmt === RT_FMT.RGBA8_LIN) {
      if (rec.stride === w * 4) out.set(A.u8.subarray(rec.ptr, rec.ptr + w * h * 4));
      else for (let y = 0; y < h; y++) out.set(A.u8.subarray(rec.ptr + y * rec.stride, rec.ptr + y * rec.stride + w * 4), y * w * 4);
      return out;
    }
    const out32 = new Uint32Array(out.buffer, out.byteOffset, w * h);
    if (rec.fmt === RT_FMT.RGBA8_T4) {
      const src32 = A.u32, base = rec.ptr >> 2, bw = rec.stride;
      for (let y = 0; y < h; y++) {
        const ty = (y >> 2) * bw, ry = (y & 3) << 2, dr = y * w;
        for (let x = 0; x < w; x++) out32[dr + x] = src32[base + ((ty + (x >> 2)) << 4) + ry + (x & 3)];
      }
      return out;
    }
    // Float targets -> clamp [0..1] to 0..255
    const f32 = this.readTargetFloat4(rec);
    for (let i = 0; i < w * h * 4; i++) { const v = f32[i]; out[i] = v >= 1 ? 255 : v > 0 ? Math.round(v * 255) : 0; }
    return out;
  }

  /** Read a float target record as linear RGBA Float32Array (top-down D3D order, missing channels = 1.0). */
  readTargetFloat4(rec) {
    const A = this.arena; A.views();
    const w = rec.w, h = rec.h, out = new Float32Array(w * h * 4), f32 = A.f32;
    if (rec.fmt === RT_FMT.R32F_LIN) {
      const base = rec.ptr >> 2;
      for (let i = 0, n = w * h; i < n; i++) { const o = i * 4; out[o] = f32[base + i]; out[o + 1] = 1; out[o + 2] = 1; out[o + 3] = 1; }
      return out;
    }
    const ch = rec.fmt === RT_FMT.R32F_T4 ? 1 : rec.fmt === RT_FMT.RG32F_T4 ? 2 : 4;
    const base = rec.ptr >> 2, bw = rec.stride;
    for (let y = 0; y < h; y++) {
      const ty = (y >> 2) * bw, ry = (y & 3) << 2;
      for (let x = 0; x < w; x++) {
        const si = base + (((ty + (x >> 2)) << 4) + ry + (x & 3)) * ch;
        const di = (y * w + x) * 4;
        out[di] = f32[si];
        out[di + 1] = ch >= 2 ? f32[si + 1] : 1;
        out[di + 2] = ch === 4 ? f32[si + 2] : 1;
        out[di + 3] = ch === 4 ? f32[si + 3] : 1;
      }
    }
    return out;
  }

  /** Pack a target's pixels into guest memory in `s.fmt` (top-down D3D order — zero flip!). */
  readbackSurface(s, proc) {
    const rec = this.targets.get(s.id);
    if (!rec) return;
    const base = s.ensureMem(proc);
    const w = Math.min(rec.w, s.width), h = Math.min(rec.h, s.height);
    if (FLOAT_FORMATS.has(s.fmt)) {
      const px = rec.fmt >= RT_FMT.R32F_LIN ? this.readTargetFloat4(rec) : this.readTargetRgba8(rec);
      writeFloatTexels(this.mem.u8, base, w, h, s.pitch, s.fmt, px, px instanceof Float32Array ? 1 : 1 / 255, (y) => y * rec.w * 4);
      this.stats.readbacks++;
      return;
    }
    const rgba = this.readTargetRgba8(rec);
    const u8 = this.mem.u8, fmt = s.fmt, bpp = isDxt(fmt) ? 0 : surfacePitch(fmt, 1);
    for (let y = 0; y < h; y++) {
      const sr = y * rec.w * 4;
      let o = base + y * s.pitch;
      for (let x = 0; x < w; x++, o += bpp) {
        const i = sr + x * 4, r = rgba[i], g = rgba[i + 1], b = rgba[i + 2], a = rgba[i + 3];
        if (bpp === 4) { u8[o] = b; u8[o + 1] = g; u8[o + 2] = r; u8[o + 3] = a; }
        else if (bpp === 2) {
          const v = fmt === FMT.R5G6B5 ? ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3)
            : fmt === FMT.X1R5G5B5 || fmt === FMT.A1R5G5B5 ? ((a >> 7) << 15) | ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)
            : fmt === FMT.A4R4G4B4 || fmt === FMT.X4R4G4B4 ? ((a >> 4) << 12) | ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4) : 0;
          u8[o] = v & 255; u8[o + 1] = v >> 8;
        } else if (bpp === 1) u8[o] = fmt === FMT.A8 ? a : r;
        else if (bpp === 3) { u8[o] = b; u8[o + 1] = g; u8[o + 2] = r; }
        else if (bpp === 8) { u8[o] = u8[o + 1] = r; u8[o + 2] = u8[o + 3] = g; u8[o + 4] = u8[o + 5] = b; u8[o + 6] = u8[o + 7] = a; }
      }
    }
    this.stats.readbacks++;
  }

  /** StretchRect between two rendered targets (supports linear/tiled, RGBA8/float, nearest/bilinear). */
  stretchRect(srcSurf, sr, dstSurf, dr, filter, isDstBack) {
    if (!this.targets.has(srcSurf.id) || (dstSurf.usage & 2)) return null;
    const fs = this.targets.get(srcSurf.id);
    const fd = this.ensureTarget(dstSurf, isDstBack);
    const rect = (p, w, h) => (!p ? [0, 0, w, h] : typeof p === 'number'
      ? [this.mem.readS32(p), this.mem.readS32(p + 4), this.mem.readS32(p + 8), this.mem.readS32(p + 12)] : p);
    const [sl, st, srr, sb] = rect(sr, fs.w, fs.h);
    const [dl, dt, drr, db] = rect(dr, fd.w, fd.h);
    const sw = srr - sl, sh = sb - st, dw = drr - dl, dh = db - dt;
    if (sw <= 0 || sh <= 0 || dw <= 0 || dh <= 0) return 0;

    const A = this.arena; A.views();
    const linear = filter === 2 && (sw !== dw || sh !== dh);
    const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

    // Fast direct WASM-memory paths for RGBA8_LIN -> RGBA8_LIN (zero temporary buffer allocation!)
    if (fs.fmt === RT_FMT.RGBA8_LIN && fd.fmt === RT_FMT.RGBA8_LIN && fs.id !== fd.id) {
      const dx0 = Math.max(0, dl), dy0 = Math.max(0, dt);
      const dx1 = Math.min(fd.w, drr), dy1 = Math.min(fd.h, db);
      if (dx0 < dx1 && dy0 < dy1) {
        const u32 = A.u32, sBase = fs.ptr >> 2, dBase = fd.ptr >> 2, sRowW = fs.stride >> 2, dRowW = fd.stride >> 2;
        if (sw === dw && sh === dh && sl >= 0 && st >= 0 && srr <= fs.w && sb <= fs.h) {
          // Direct 1:1 copy
          const u8 = A.u8, copyBytes = (dx1 - dx0) * 4;
          const sOffX = (sl + (dx0 - dl)) * 4, dOffX = dx0 * 4;
          if (copyBytes === fs.stride && fs.stride === fd.stride && sOffX === 0 && dOffX === 0) {
            u8.copyWithin(fd.ptr + dy0 * fd.stride, fs.ptr + (st + (dy0 - dt)) * fs.stride, fs.ptr + (st + (dy1 - dt)) * fs.stride);
          } else {
            for (let y = dy0; y < dy1; y++) {
              const sRow = fs.ptr + (st + (y - dt)) * fs.stride + sOffX;
              u8.copyWithin(fd.ptr + y * fd.stride + dOffX, sRow, sRow + copyBytes);
            }
          }
          this.stats.blits++;
          return 0;
        }
        const scaleX = sw / dw, scaleY = sh / dh, spanX = dx1 - dx0;
        if (!linear) {
          const xMap = new Int32Array(spanX);
          for (let i = 0; i < spanX; i++) xMap[i] = clamp(Math.floor(sl + (dx0 - dl + i + 0.5) * scaleX - 0.5), sl, srr - 1);
          for (let y = dy0; y < dy1; y++) {
            const sy = clamp(Math.floor(st + (y - dt + 0.5) * scaleY - 0.5), st, sb - 1);
            const sr0 = sBase + sy * sRowW, dr0 = dBase + y * dRowW + dx0;
            for (let i = 0; i < spanX; i++) u32[dr0 + i] = u32[sr0 + xMap[i]];
          }
          this.stats.blits++;
          return 0;
        }
        // Fast fixed-point 8-bit bilinear RGBA8_LIN -> RGBA8_LIN (no temp buffers, ~10x faster than JS float loop!)
        const ix0Arr = new Int32Array(spanX), ix1Arr = new Int32Array(spanX), wxArr = new Int32Array(spanX);
        for (let i = 0; i < spanX; i++) {
          const fx = sl + (dx0 - dl + i + 0.5) * scaleX - 0.5;
          const x0 = clamp(Math.floor(fx), sl, srr - 1);
          ix0Arr[i] = x0;
          ix1Arr[i] = clamp(x0 + 1, sl, srr - 1);
          wxArr[i] = Math.round(clamp(fx - x0, 0, 1) * 256);
        }
        for (let y = dy0; y < dy1; y++) {
          const fy = st + (y - dt + 0.5) * scaleY - 0.5;
          const y0 = clamp(Math.floor(fy), st, sb - 1);
          const y1 = clamp(y0 + 1, st, sb - 1);
          const wy = Math.round(clamp(fy - y0, 0, 1) * 256), iwy = 256 - wy;
          const sr0 = sBase + y0 * sRowW, sr1 = sBase + y1 * sRowW, dr0 = dBase + y * dRowW + dx0;
          for (let i = 0; i < spanX; i++) {
            const x0 = ix0Arr[i], x1 = ix1Arr[i], wx = wxArr[i], iwx = 256 - wx;
            const p00 = u32[sr0 + x0], p10 = u32[sr0 + x1], p01 = u32[sr1 + x0], p11 = u32[sr1 + x1];
            const rb0 = ((p00 & 0x00ff00ff) * iwx + (p10 & 0x00ff00ff) * wx + 0x00800080) >>> 8 & 0x00ff00ff;
            const ag0 = (((p00 >>> 8) & 0x00ff00ff) * iwx + ((p10 >>> 8) & 0x00ff00ff) * wx + 0x00800080) >>> 8 & 0x00ff00ff;
            const rb1 = ((p01 & 0x00ff00ff) * iwx + (p11 & 0x00ff00ff) * wx + 0x00800080) >>> 8 & 0x00ff00ff;
            const ag1 = (((p01 >>> 8) & 0x00ff00ff) * iwx + ((p11 >>> 8) & 0x00ff00ff) * wx + 0x00800080) >>> 8 & 0x00ff00ff;
            const rb = ((rb0 * iwy + rb1 * wy + 0x00800080) >>> 8) & 0x00ff00ff;
            const ag = ((ag0 * iwy + ag1 * wy + 0x00800080) >>> 8) & 0x00ff00ff;
            u32[dr0 + i] = (rb | (ag << 8)) >>> 0;
          }
        }
        this.stats.blits++;
        return 0;
      }
    }

    const isFloatSrc = fs.fmt >= RT_FMT.R32F_LIN, isFloatDst = fd.fmt >= RT_FMT.R32F_LIN;
    const srcBuf = isFloatSrc ? this.readTargetFloat4(fs) : this.readTargetRgba8(fs);
    const scaleX = sw / dw, scaleY = sh / dh;

    const writePix = (dx, dy, r, g, b, a) => {
      if (dx < 0 || dy < 0 || dx >= fd.w || dy >= fd.h) return;
      if (fd.fmt === RT_FMT.RGBA8_LIN) {
        const o = fd.ptr + (dy * fd.w + dx) * 4;
        A.u8[o] = r; A.u8[o + 1] = g; A.u8[o + 2] = b; A.u8[o + 3] = a;
      } else if (fd.fmt === RT_FMT.RGBA8_T4) {
        const o = (fd.ptr >> 2) + (((dy >> 2) * fd.stride + (dx >> 2)) << 4) + ((dy & 3) << 2) + (dx & 3);
        A.u32[o] = (r | (g << 8) | (b << 16) | (a << 24)) >>> 0;
      } else if (fd.fmt === RT_FMT.R32F_LIN) {
        A.f32[(fd.ptr >> 2) + dy * fd.w + dx] = r;
      } else {
        const ch = fd.fmt === RT_FMT.R32F_T4 ? 1 : fd.fmt === RT_FMT.RG32F_T4 ? 2 : 4;
        const o = (fd.ptr >> 2) + ((((dy >> 2) * fd.stride + (dx >> 2)) << 4) + ((dy & 3) << 2) + (dx & 3)) * ch;
        A.f32[o] = r;
        if (ch >= 2) A.f32[o + 1] = g;
        if (ch === 4) { A.f32[o + 2] = b; A.f32[o + 3] = a; }
      }
    };

    for (let y = 0; y < dh; y++) {
      const fy = st + (y + 0.5) * scaleY - 0.5;
      const iy0 = clamp(Math.floor(fy), st, sb - 1);
      const iy1 = linear ? clamp(iy0 + 1, st, sb - 1) : iy0;
      const wy = linear ? clamp(fy - iy0, 0, 1) : 0;
      for (let x = 0; x < dw; x++) {
        const fx = sl + (x + 0.5) * scaleX - 0.5;
        const ix0 = clamp(Math.floor(fx), sl, srr - 1);
        const ix1 = linear ? clamp(ix0 + 1, sl, srr - 1) : ix0;
        const wx = linear ? clamp(fx - ix0, 0, 1) : 0;
        const i00 = (iy0 * fs.w + ix0) * 4;
        let r, g, b, a;
        if (!linear) {
          r = srcBuf[i00]; g = srcBuf[i00 + 1]; b = srcBuf[i00 + 2]; a = srcBuf[i00 + 3];
        } else {
          const i10 = (iy0 * fs.w + ix1) * 4, i01 = (iy1 * fs.w + ix0) * 4, i11 = (iy1 * fs.w + ix1) * 4;
          const w00 = (1 - wx) * (1 - wy), w10 = wx * (1 - wy), w01 = (1 - wx) * wy, w11 = wx * wy;
          r = srcBuf[i00] * w00 + srcBuf[i10] * w10 + srcBuf[i01] * w01 + srcBuf[i11] * w11;
          g = srcBuf[i00 + 1] * w00 + srcBuf[i10 + 1] * w10 + srcBuf[i01 + 1] * w01 + srcBuf[i11 + 1] * w11;
          b = srcBuf[i00 + 2] * w00 + srcBuf[i10 + 2] * w10 + srcBuf[i01 + 2] * w01 + srcBuf[i11 + 2] * w11;
          a = srcBuf[i00 + 3] * w00 + srcBuf[i10 + 3] * w10 + srcBuf[i01 + 3] * w01 + srcBuf[i11 + 3] * w11;
        }
        if (isFloatDst) {
          const k = isFloatSrc ? 1 : 1 / 255;
          writePix(dl + x, dt + y, r * k, g * k, b * k, a * k);
        } else {
          const k = isFloatSrc ? 255 : 1;
          const toU8 = (v) => (v <= 0 ? 0 : v >= 255 ? 255 : (v + 0.5) | 0);
          writePix(dl + x, dt + y, toU8(r * k), toU8(g * k), toU8(b * k), toU8(a * k));
        }
      }
    }
    this.stats.blits++;
    return 0;
  }

  /** Set gamma ramp LUT in WASM memory. Returns true if non-identity gamma is active. */
  setGamma(ramp) {
    const A = this.arena; A.views();
    const u16 = new Uint16Array(ramp.buffer, ramp.byteOffset, 768);
    let identity = true;
    for (let i = 0; i < 256; i++) {
      const o = LUT_GAMMA + i * 4;
      for (let ch = 0; ch < 3; ch++) {
        const v = u16[ch * 256 + i] >> 8;
        A.u8[o + ch] = v;
        if (Math.abs(v - i) > 1) identity = false;
      }
      A.u8[o + 3] = 255;
    }
    return !identity;
  }
}
