// Direct3D 8/9 backend on WebGPU (with automatic fallback to WebGL2 in render-worker.js).
// Designed to eliminate the ANGLE/WebGL2 per-draw overhead:
//  - Single dynamic-offset uniform ring buffer (4 MiB per frame) instead of per-draw uniform4fv calls.
//  - Streaming ring buffer for dynamic vertex / index data (DrawPrimitiveUP / DYNAMIC_DRAW).
//  - Automatic batching of consecutive TRIANGLELIST DrawPrimitiveUP draws sharing pipeline & textures.
//  - Cached GPURenderPipeline objects keyed by shader + vertex layout + raster/blend/depth state,
//    using createRenderPipelineAsync when available to avoid draw-time compile stalls.
//  - Shared RenderScale controller (src/gfx/render-scale.js) and DXT/BC1-3 texture support.
import { FMT, FLOAT_FORMATS, surfaceBytes } from '../win32/d3d8.js';
import { fvfLayout, declLayout, RS, TSS, TOP, TS_WORLD, TS_VIEW, TS_PROJECTION, TS_TEXTURE0 } from './d3d8-shaders.js';
import { instanceCount, streamDivisor } from './d3d9-shaders.js';
import { surfaceToRgba } from './d3d8-webgl.js';
import { buildFFWgsl, buildShader9Wgsl, FF_UNIFORM_FLOATS, FF_UNIFORM_BYTES, SHADER_UNIFORM_FLOATS, SHADER_UNIFORM_BYTES } from './d3d-wgsl.js';
import { RenderScale, scaledSize } from './render-scale.js';
import { gpuClass } from '../web/gpu-class.js';

const IDENTITY = Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
const UNIFORM_RING_BYTES = 4 << 20; // 4 MiB dynamic uniform ring
const STREAM_RING_BYTES = 4 << 20;  // 4 MiB dynamic vertex/index stream ring
const UP_BATCH_MAX_BYTES = 256 << 10;
const DXT_FORMATS = new Set([FMT.DXT1, FMT.DXT2, FMT.DXT3, FMT.DXT4, FMT.DXT5]);
const SAMP = { ADDRESSU: 1, ADDRESSV: 2, ADDRESSW: 3, MAGFILTER: 5, MINFILTER: 6, MIPFILTER: 7 };
const SAMP_TO_TSS = { [SAMP.ADDRESSU]: TSS.ADDRESSU, [SAMP.ADDRESSV]: TSS.ADDRESSV, [SAMP.ADDRESSW]: TSS.ADDRESSW, [SAMP.MAGFILTER]: TSS.MAGFILTER, [SAMP.MINFILTER]: TSS.MINFILTER, [SAMP.MIPFILTER]: TSS.MIPFILTER };

const f32Tmp = new Float32Array(1), u32Tmp = new Uint32Array(f32Tmp.buffer);
const asFloat = (v) => { u32Tmp[0] = v >>> 0; return f32Tmp[0]; };
const writeColor = (out, off, c) => {
  out[off] = ((c >> 16) & 0xff) / 255;
  out[off + 1] = ((c >> 8) & 0xff) / 255;
  out[off + 2] = (c & 0xff) / 255;
  out[off + 3] = ((c >>> 24) & 0xff) / 255;
};

/** Map D3D blend factor to WebGPU GPUBlendFactor. */
function wgpuBlendFactor(f) {
  switch (f) {
    case 1: return 'zero'; case 2: return 'one'; case 3: return 'src'; case 4: return 'one-minus-src';
    case 5: return 'src-alpha'; case 6: return 'one-minus-src-alpha'; case 7: return 'dst-alpha'; case 8: return 'one-minus-dst-alpha';
    case 9: return 'dst'; case 10: return 'one-minus-dst'; case 11: return 'src-alpha-saturated';
    default: return 'one';
  }
}
function wgpuBlendOp(op) {
  switch (op) { case 2: return 'subtract'; case 3: return 'reverse-subtract'; case 4: return 'min'; case 5: return 'max'; default: return 'add'; }
}
function wgpuCompare(fn) {
  switch (fn) { case 1: return 'never'; case 2: return 'less'; case 3: return 'equal'; case 4: return 'less-equal'; case 5: return 'greater'; case 6: return 'not-equal'; case 7: return 'greater-equal'; default: return 'always'; }
}
function wgpuTopology(type) {
  switch (type) { case 1: return 'point-list'; case 2: return 'line-list'; case 3: return 'line-strip'; case 5: return 'triangle-strip'; default: return 'triangle-list'; }
}
function wgpuVertexFormat(a) {
  if (a.type === 'ubyte4n' || a.type === 'bgra') return 'unorm8x4';
  if (a.type === 'ubyte4') return 'uint8x4';
  if (a.type === 'short2') return 'sint16x2';
  if (a.type === 'short4') return 'sint16x4';
  return a.comps === 1 ? 'float32' : a.comps === 2 ? 'float32x2' : a.comps === 3 ? 'float32x3' : 'float32x4';
}

/**
 * Dynamic-offset uniform / streaming buffer ring (eliminates per-draw buffer allocations and ANGLE uniform4fv).
 */
export class DynamicRing {
  /** @param {GPUDevice} device @param {number} size @param {number} usage @param {number} align */
  constructor(device, size, usage, align = 256) {
    this.device = device;
    this.size = size;
    this.align = align;
    this.cpu = new Uint8Array(size);
    this.f32 = new Float32Array(this.cpu.buffer);
    this.gpu = device.createBuffer({ size, usage });
    this.cursor = 0;
    this.flushed = 0;
    this.wraps = 0;
  }
  /** Reserve `bytes` aligned to `this.align`; returns byte offset in `this.cpu` / `this.gpu`. */
  alloc(bytes) {
    const step = (bytes + this.align - 1) & ~(this.align - 1);
    if (this.cursor + step > this.size) { this.flush(); this.cursor = 0; this.flushed = 0; this.wraps++; }
    const off = this.cursor;
    this.cursor += step;
    return off;
  }
  /** Upload all bytes written since last flush in one queue.writeBuffer call. */
  flush() {
    if (this.cursor > this.flushed) {
      this.device.queue.writeBuffer(this.gpu, this.flushed, this.cpu, this.flushed, this.cursor - this.flushed);
      this.flushed = this.cursor;
    }
  }
  resetFrame() { this.cursor = 0; this.flushed = 0; }
}

/**
 * Direct3D 8/9 device implementation backed by WebGPU.
 * Matches WebGLDevice's public entry points so render-worker / d3d-mirror drive it interchangeably.
 */
export class WebGPUDevice {
  /**
   * @param {GPUDevice} device
   * @param {GPUCanvasContext} ctx
   * @param {string} format
   * @param {any} dev
   * @param {{ log?: (m: string) => void, gpuKind?: string, bc?: boolean, busySource?: any }} [opts]
   */
  constructor(device, ctx, format, dev, opts = {}) {
    this.device = device;
    this.ctx = ctx;
    this.format = format;
    this.dev = dev;
    this.mem = dev.proc.mem;
    this.log = opts.log ?? (() => {});
    this.bc = !!opts.bc;
    const USAGE = globalThis.GPUBufferUsage ?? { VERTEX: 0x20, INDEX: 0x10, UNIFORM: 0x40, COPY_DST: 0x08 };
    this.uniformRing = new DynamicRing(device, UNIFORM_RING_BYTES, USAGE.UNIFORM | USAGE.COPY_DST, 256);
    this.streamRing = new DynamicRing(device, STREAM_RING_BYTES, USAGE.VERTEX | USAGE.INDEX | USAGE.COPY_DST, 16);
    this.pipelines = new Map();
    this.pendingPipelines = new Set();
    this.shaderModules = new Map();
    this.buffers = new Map();
    this.textures = new Map();
    this.samplers = new Map();
    this.bindGroups = new Map();
    this.stats = { draws: 0, batchedDraws: 0, programs: 0, uploads: 0, errors: 0, vaos: 0, uniformBytes: 0 };
    this.frame = 0;
    this.frameDraws = 0;
    this.encoder = null;
    this.pass = null;
    this.passTarget = null;
    this.depthTex = null;
    this.depthW = 0;
    this.depthH = 0;
    this.upBatch = { active: false, key: '', pipeline: null, bg0: null, uOff: 0, bg1: null, stride: 0, bytes: new Uint8Array(UP_BATCH_MAX_BYTES), len: 0, verts: 0 };
    this.uBindLayout = device.createBindGroupLayout({
      entries: [{ binding: 0, visibility: 3 /* VERTEX | FRAGMENT */, buffer: { type: 'uniform', hasDynamicOffset: true } }],
    });
    this.uBindGroupFF = device.createBindGroup({
      layout: this.uBindLayout,
      entries: [{ binding: 0, resource: { buffer: this.uniformRing.gpu, offset: 0, size: FF_UNIFORM_BYTES } }],
    });
    this.uBindGroupShader = device.createBindGroup({
      layout: this.uBindLayout,
      entries: [{ binding: 0, resource: { buffer: this.uniformRing.gpu, offset: 0, size: SHADER_UNIFORM_BYTES } }],
    });
    this.texBindLayouts = new Map();
    this.defaultTex = this.makeSolidTexture(255, 255, 255, 255);
    this.defaultSampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    this.rsc = new RenderScale({ gpuKind: opts.gpuKind ?? 'discrete', busy: () => opts.busySource?.busyMs ?? 0 });
    this.rscale = this.rsc.initial();
    this.stats.rscale = this.rsc.stats;
    this.reset(dev);
  }

  makeSolidTexture(r, g, b, a) {
    const TU = globalThis.GPUTextureUsage ?? { TEXTURE_BINDING: 0x04, COPY_DST: 0x02 };
    const tex = this.device.createTexture({ size: [1, 1, 1], format: 'rgba8unorm', usage: TU.TEXTURE_BINDING | TU.COPY_DST });
    this.device.queue.writeTexture({ texture: tex }, new Uint8Array([r, g, b, a]), { bytesPerRow: 4 }, [1, 1, 1]);
    return tex.createView();
  }

  reset(dev) {
    this.dev = dev;
    this.flushBatch();
    this.endPass();
    const w = scaledSize(dev.pp.width || 800, this.rscale);
    const h = scaledSize(dev.pp.height || 600, this.rscale);
    if (this.ctx?.canvas && (this.ctx.canvas.width !== dev.pp.width || this.ctx.canvas.height !== dev.pp.height)) {
      this.ctx.canvas.width = dev.pp.width;
      this.ctx.canvas.height = dev.pp.height;
    }
    this.ensureDepth(w, h);
  }

  ensureDepth(w, h) {
    if (this.depthTex && this.depthW === w && this.depthH === h) return;
    this.depthTex?.destroy?.();
    const TU = globalThis.GPUTextureUsage ?? { RENDER_ATTACHMENT: 0x10 };
    this.depthTex = this.device.createTexture({ size: [Math.max(1, w), Math.max(1, h), 1], format: 'depth24plus-stencil8', usage: TU.RENDER_ATTACHMENT });
    this.depthView = this.depthTex.createView();
    this.depthW = w; this.depthH = h;
  }

  rs(k, d = 0) { return this.dev.rs?.get(k) ?? d; }
  tss(s, k, d = 0) { return this.dev.tss?.[s]?.get(k) ?? d; }
  samp(s, k, d = 0) { return this.dev.api9 ? (this.dev.samplers?.[s]?.get(k) ?? d) : this.tss(s, SAMP_TO_TSS[k], d); }
  comImpl(ptr) { return ptr ? this.dev.com?.implAt?.(ptr) ?? null : null; }

  vertexCount(type, count) {
    if (type === 1) return count;
    if (type === 2) return count * 2;
    if (type === 3) return count + 1;
    if (type === 4) return count * 3;
    return count + 2;
  }

  ensureEncoder() {
    if (!this.encoder) this.encoder = this.device.createCommandEncoder();
    return this.encoder;
  }

  ensurePass(clearColor = null, clearDepth = null) {
    if (this.pass && !clearColor && clearDepth === null) return this.pass;
    if (this.pass) this.endPass();
    const enc = this.ensureEncoder();
    const view = this.ctx.getCurrentTexture().createView();
    this.ensureDepth(this.ctx.canvas?.width || this.dev.pp.width || 800, this.ctx.canvas?.height || this.dev.pp.height || 600);
    const colorAttach = {
      view,
      loadOp: clearColor ? 'clear' : 'load',
      storeOp: 'store',
      ...(clearColor ? { clearValue: clearColor } : {}),
    };
    const dsAttach = {
      view: this.depthView,
      depthLoadOp: clearDepth !== null ? 'clear' : 'load',
      depthStoreOp: 'store',
      ...(clearDepth !== null ? { depthClearValue: clearDepth } : {}),
      stencilLoadOp: clearDepth !== null ? 'clear' : 'load',
      stencilStoreOp: 'store',
    };
    this.pass = enc.beginRenderPass({ colorAttachments: [colorAttach], depthStencilAttachment: dsAttach });
    const vp = this.dev.viewport;
    if (vp && vp.w > 0 && vp.h > 0) this.pass.setViewport(vp.x, vp.y, vp.w, vp.h, vp.minZ ?? 0, vp.maxZ ?? 1);
    return this.pass;
  }

  endPass() {
    this.flushBatch();
    if (this.pass) { this.pass.end(); this.pass = null; }
  }

  /** Upload a static or dynamic D3D vertex/index buffer into a GPUBuffer. */
  gpuBuffer(b, kind) {
    const USAGE = globalThis.GPUBufferUsage ?? { VERTEX: 0x20, INDEX: 0x10, COPY_DST: 0x08 };
    let g = this.buffers.get(b.id);
    const alignedSize = Math.max(16, (b.length + 3) & ~3);
    if (!g || g.size !== alignedSize) {
      g?.buf?.destroy?.();
      g = { buf: this.device.createBuffer({ size: alignedSize, usage: (kind === 'ib' ? USAGE.INDEX : USAGE.VERTEX) | USAGE.COPY_DST }), size: alignedSize };
      this.buffers.set(b.id, g);
      b.dirty = true;
    }
    if (b.dirty && b.length > 0) {
      const src = b.shadow ?? this.mem.u8, at = b.shadow ? 0 : b.mem >>> 0;
      const s = b.dirtyRange ? (b.dirtyLo & ~3) : 0;
      const e = b.dirtyRange ? Math.min(b.length, (b.dirtyHi + 3) & ~3) : b.length;
      const len = (e - s) & ~3;
      if (len > 0) {
        const slice = src.buffer instanceof SharedArrayBuffer ? Uint8Array.from(src.subarray(at + s, at + s + len)) : src;
        const off = src.buffer instanceof SharedArrayBuffer ? 0 : at + s;
        this.device.queue.writeBuffer(g.buf, s, slice, off, len);
      }
      b.dirty = false; b.dirtyRange = false;
      this.stats.uploads++;
    }
    return g.buf;
  }

  gpuTextureView(tex) {
    if (!tex || !tex.levels?.length) return this.defaultTex;
    let g = this.textures.get(tex.id);
    const l0 = tex.levels[0];
    if (!g || g.w !== l0.width || g.h !== l0.height) {
      g?.tex?.destroy?.();
      const TU = globalThis.GPUTextureUsage ?? { TEXTURE_BINDING: 0x04, COPY_DST: 0x02 };
      const useBc = this.bc && DXT_FORMATS.has(l0.fmt) && (l0.width & 3) === 0 && (l0.height & 3) === 0;
      const fmt = useBc ? (l0.fmt === FMT.DXT1 ? 'bc1-rgba-unorm' : l0.fmt <= FMT.DXT3 ? 'bc2-rgba-unorm' : 'bc3-rgba-unorm') : 'rgba8unorm';
      const gpuTex = this.device.createTexture({ size: [Math.max(1, l0.width), Math.max(1, l0.height), 1], format: fmt, usage: TU.TEXTURE_BINDING | TU.COPY_DST });
      g = { tex: gpuTex, view: gpuTex.createView(), w: l0.width, h: l0.height, fmt, useBc };
      this.textures.set(tex.id, g);
      l0.dirty = true;
    }
    if (l0.dirty && l0.mem) {
      if (g.useBc) {
        const bytes = surfaceBytes(l0.fmt, l0.width, l0.height);
        const bs = l0.fmt === FMT.DXT1 ? 8 : 16;
        const data = Uint8Array.from(this.mem.u8.subarray(l0.mem >>> 0, (l0.mem >>> 0) + bytes));
        this.device.queue.writeTexture({ texture: g.tex }, data, { bytesPerRow: Math.max(1, l0.width >> 2) * bs }, [l0.width, l0.height, 1]);
      } else {
        const rgba = surfaceToRgba(this.mem, l0.fmt, l0.mem, l0.width, l0.height, l0.pitch);
        this.device.queue.writeTexture({ texture: g.tex }, rgba, { bytesPerRow: l0.width * 4 }, [l0.width, l0.height, 1]);
      }
      l0.dirty = false;
      this.stats.uploads++;
    }
    return g.view;
  }

  gpuSampler(stage) {
    const au = this.samp(stage, SAMP.ADDRESSU, 1), av = this.samp(stage, SAMP.ADDRESSV, 1);
    const mag = this.samp(stage, SAMP.MAGFILTER, 1), min = this.samp(stage, SAMP.MINFILTER, 1);
    const key = (au & 7) | ((av & 7) << 3) | ((mag >= 2 ? 1 : 0) << 6) | ((min >= 2 ? 1 : 0) << 7);
    let s = this.samplers.get(key);
    if (!s) {
      const addr = (m) => (m === 2 ? 'mirror-repeat' : m >= 3 ? 'clamp-to-edge' : 'repeat');
      s = this.device.createSampler({ addressModeU: addr(au), addressModeV: addr(av), magFilter: mag >= 2 ? 'linear' : 'nearest', minFilter: min >= 2 ? 'linear' : 'nearest' });
      this.samplers.set(key, s);
    }
    return s;
  }

  texBindLayout(nTex) {
    let l = this.texBindLayouts.get(nTex);
    if (!l) {
      const entries = [];
      for (let i = 0; i < nTex; i++) {
        entries.push({ binding: i * 2, visibility: 2 /* FRAGMENT */, texture: {} });
        entries.push({ binding: i * 2 + 1, visibility: 2 /* FRAGMENT */, sampler: {} });
      }
      l = this.device.createBindGroupLayout({ entries });
      this.texBindLayouts.set(nTex, l);
    }
    return l;
  }

  activeStages() {
    const out = [];
    for (let i = 0; i < 4; i++) {
      const colorOp = this.tss(i, TSS.COLOROP, i === 0 ? TOP.MODULATE : TOP.DISABLE);
      if (colorOp === TOP.DISABLE) break;
      out.push({
        colorOp, colorArg1: this.tss(i, TSS.COLORARG1, 2), colorArg2: this.tss(i, TSS.COLORARG2, 1),
        alphaOp: this.tss(i, TSS.ALPHAOP, i === 0 ? TOP.SELECTARG1 : TOP.DISABLE),
        alphaArg1: this.tss(i, TSS.ALPHAARG1, 2), alphaArg2: this.tss(i, TSS.ALPHAARG2, 1),
        tci: this.tss(i, TSS.TEXCOORDINDEX, i), ttff: this.tss(i, TSS.TEXTURETRANSFORMFLAGS, 0),
      });
    }
    return out;
  }

  packFFUniforms() {
    const off = this.uniformRing.alloc(FF_UNIFORM_BYTES);
    const f = this.uniformRing.f32, o = off >> 2, d = this.dev;
    this.stats.uniformBytes += FF_UNIFORM_BYTES;
    f.set(d.transforms?.get(TS_WORLD) ?? IDENTITY, o);
    f.set(d.transforms?.get(TS_VIEW) ?? IDENTITY, o + 16);
    f.set(d.transforms?.get(TS_PROJECTION) ?? IDENTITY, o + 32);
    for (let i = 0; i < 4; i++) f.set(d.transforms?.get(TS_TEXTURE0 + i) ?? IDENTITY, o + 48 + i * 16);
    const vp = d.viewport ?? { x: 0, y: 0, w: d.pp.width || 800, h: d.pp.height || 600, minZ: 0, maxZ: 1 };
    f[o + 112] = vp.x; f[o + 113] = vp.y; f[o + 114] = vp.w; f[o + 115] = vp.h;
    f[o + 116] = vp.minZ ?? 0; f[o + 117] = vp.maxZ ?? 1; f[o + 118] = 1; f[o + 119] = (this.rs(RS.ALPHAREF, 0) & 0xff) / 255;
    writeColor(f, o + 120, this.rs(RS.AMBIENT, 0));
    const mat = d.material;
    if (mat) { for (let i = 0; i < 16; i++) f[o + 124 + i] = mat[i] ?? 0; }
    else { f.fill(1, o + 124, o + 132); f.fill(0, o + 132, o + 140); }
    writeColor(f, o + 140, this.rs(RS.TEXTUREFACTOR, 0xffffffff));
    writeColor(f, o + 144, this.rs(RS.FOGCOLOR, 0));
    f[o + 148] = asFloat(this.rs(RS.FOGSTART, 0));
    f[o + 149] = asFloat(this.rs(RS.FOGEND, 0x3f800000));
    f[o + 150] = asFloat(this.rs(RS.FOGDENSITY, 0x3f800000));
    f[o + 151] = this.rs(RS.FOGENABLE, 0) ? this.rs(RS.FOGTABLEMODE, 0) : 0;
    let li = 0;
    for (let i = 0; i < 8 && li < 4; i++) {
      if (!d.lightsEnabled?.get(i)) continue;
      const L = d.lights?.get(i); if (!L) continue;
      const isDir = L[0] === 3;
      f[o + 152 + li * 4] = isDir ? L[16] : L[13];
      f[o + 152 + li * 4 + 1] = isDir ? L[17] : L[14];
      f[o + 152 + li * 4 + 2] = isDir ? L[18] : L[15];
      f[o + 152 + li * 4 + 3] = L[0];
      f[o + 168 + li * 4] = L[1]; f[o + 168 + li * 4 + 1] = L[2]; f[o + 168 + li * 4 + 2] = L[3]; f[o + 168 + li * 4 + 3] = L[4];
      f[o + 184 + li * 4] = L[9]; f[o + 184 + li * 4 + 1] = L[10]; f[o + 184 + li * 4 + 2] = L[11]; f[o + 184 + li * 4 + 3] = L[12];
      li++;
    }
    for (; li < 4; li++) f[o + 152 + li * 4 + 3] = 0;
    return off;
  }

  packShaderUniforms() {
    const off = this.uniformRing.alloc(SHADER_UNIFORM_BYTES);
    const f = this.uniformRing.f32, o = off >> 2, d = this.dev;
    this.stats.uniformBytes += SHADER_UNIFORM_BYTES;
    if (d.vsConst) f.set(d.vsConst.subarray(0, Math.min(1024, d.vsConst.length)), o);
    if (d.psConst) f.set(d.psConst.subarray(0, Math.min(128, d.psConst.length)), o + 1024);
    const vp = d.viewport ?? { x: 0, y: 0, w: d.pp.width || 800, h: d.pp.height || 600, minZ: 0, maxZ: 1 };
    f[o + 1152] = vp.x; f[o + 1153] = vp.y; f[o + 1154] = vp.w; f[o + 1155] = vp.h;
    f[o + 1156] = vp.minZ ?? 0; f[o + 1157] = vp.maxZ ?? 1; f[o + 1158] = 1; f[o + 1159] = (this.rs(RS.ALPHAREF, 0) & 0xff) / 255;
    writeColor(f, o + 1160, this.rs(RS.FOGCOLOR, 0));
    f[o + 1164] = asFloat(this.rs(RS.FOGSTART, 0));
    f[o + 1165] = asFloat(this.rs(RS.FOGEND, 0x3f800000));
    f[o + 1166] = asFloat(this.rs(RS.FOGDENSITY, 0x3f800000));
    f[o + 1167] = this.rs(RS.FOGENABLE, 0) ? this.rs(RS.FOGTABLEMODE, 0) : 0;
    return off;
  }

  getPipeline(layout, type, strideOverride = 0, instanced = false) {
    const d = this.dev;
    const vsObj = d.vertexShader ? this.comImpl(d.vertexShader) : null;
    const psObj = d.pixelShader ? this.comImpl(d.pixelShader) : null;
    const progMode = !!(vsObj?.code && psObj?.code);
    const stages = progMode ? [] : this.activeStages();
    const nTex = progMode ? 8 : stages.length;
    const alphaTest = this.rs(RS.ALPHATESTENABLE, 0) ? this.rs(RS.ALPHAFUNC, 8) : 0;
    const fogMode = this.rs(RS.FOGENABLE, 0) ? this.rs(RS.FOGTABLEMODE, 0) : 0;
    const lighting = !progMode && !!this.rs(RS.LIGHTING, 1);
    const blendOn = !!this.rs(RS.ALPHABLENDENABLE, 0);
    const srcB = this.rs(RS.SRCBLEND, 2), dstB = this.rs(RS.DESTBLEND, 1), opB = this.rs(RS.BLENDOP, 1);
    const zEn = !!this.rs(RS.ZENABLE, 1), zWr = !!this.rs(RS.ZWRITEENABLE, 1), zFn = this.rs(RS.ZFUNC, 4);
    const cull = this.rs(RS.CULLMODE, 3);
    const topo = wgpuTopology(type);
    const attrs = layout.attrs ?? [];
    const stride = strideOverride || d.streams?.[0]?.stride || layout.stride || 0;
    const key = `${progMode ? `s:${vsObj.id}:${psObj.id}` : `ff:${stages.map((s) => `${s.colorOp}/${s.colorArg1}/${s.colorArg2}/${s.alphaOp}`).join(',')}`}|${attrs.map((a) => `${a.name}:${a.offset}:${a.comps}:${a.type}`).join(';')}|st${stride}|l${lighting ? 1 : 0}|a${alphaTest}|f${fogMode}|b${blendOn ? `${srcB},${dstB},${opB}` : 0}|z${zEn ? 1 : 0}${zWr ? 1 : 0}${zFn}|c${cull}|t${topo}|i${instanced ? 1 : 0}`;
    let rec = this.pipelines.get(key);
    if (rec) return rec;
    const wgsl = progMode
      ? buildShader9Wgsl(vsObj.code, psObj.code, layout, { alphaFunc: alphaTest, fogMode })
      : buildFFWgsl(layout, stages, { lighting, alphaFunc: alphaTest, fogMode, rhw: layout.rhw });
    let mod = this.shaderModules.get(wgsl);
    if (!mod) { mod = this.device.createShaderModule({ code: wgsl }); this.shaderModules.set(wgsl, mod); }
    const bgls = nTex > 0 ? [this.uBindLayout, this.texBindLayout(nTex)] : [this.uBindLayout];
    const pipelineLayout = this.device.createPipelineLayout({ bindGroupLayouts: bgls });
    const desc = {
      layout: pipelineLayout,
      vertex: {
        module: mod,
        entryPoint: 'vs_main',
        buffers: [{
          arrayStride: Math.max(4, stride),
          stepMode: instanced && streamDivisor(d.streams?.[0]) > 0 ? 'instance' : 'vertex',
          attributes: attrs.map((a, i) => ({ shaderLocation: i, offset: a.offset, format: wgpuVertexFormat(a) })),
        }],
      },
      fragment: {
        module: mod,
        entryPoint: 'fs_main',
        targets: [{
          format: this.format,
          ...(blendOn ? {
            blend: {
              color: { srcFactor: wgpuBlendFactor(srcB), dstFactor: wgpuBlendFactor(dstB), operation: wgpuBlendOp(opB) },
              alpha: { srcFactor: wgpuBlendFactor(srcB), dstFactor: wgpuBlendFactor(dstB), operation: wgpuBlendOp(opB) },
            },
          } : {}),
        }],
      },
      primitive: { topology: topo, cullMode: cull === 1 ? 'none' : cull === 2 ? 'front' : 'back' },
      depthStencil: { format: 'depth24plus-stencil8', depthWriteEnabled: zEn && zWr, depthCompare: zEn ? wgpuCompare(zFn) : 'always' },
    };
    const pipe = this.device.createRenderPipeline(desc);
    rec = { pipe, progMode, nTex, key };
    this.pipelines.set(key, rec);
    this.stats.programs++;
    return rec;
  }

  makeTexBindGroup(nTex) {
    if (nTex <= 0) return null;
    const entries = [];
    for (let i = 0; i < nTex; i++) {
      const tex = this.comImpl(this.dev.textures?.[i]);
      entries.push({ binding: i * 2, resource: this.gpuTextureView(tex) });
      entries.push({ binding: i * 2 + 1, resource: this.gpuSampler(i) });
    }
    return this.device.createBindGroup({ layout: this.texBindLayout(nTex), entries });
  }

  currentLayout() {
    const d = this.dev;
    if (d.vertexDecl) {
      const decl = this.comImpl(d.vertexDecl);
      if (decl?.elems) return declLayout(decl.elems);
    }
    return fvfLayout(d.fvf || 0x42);
  }

  /** Flush any batched consecutive TRIANGLELIST DrawPrimitiveUP draws as one single GPU draw call. */
  flushBatch() {
    const B = this.upBatch;
    if (!B.active || B.verts <= 0) return;
    B.active = false;
    const off = this.streamRing.alloc(B.len);
    this.streamRing.cpu.set(B.bytes.subarray(0, B.len), off);
    const pass = this.ensurePass();
    pass.setPipeline(B.pipeline);
    pass.setBindGroup(0, B.bg0, [B.uOff]);
    if (B.bg1) pass.setBindGroup(1, B.bg1);
    pass.setVertexBuffer(0, this.streamRing.gpu, off, B.len);
    pass.draw(B.verts, 1, 0, 0);
    this.stats.draws++; this.frameDraws++;
    B.len = 0; B.verts = 0;
  }

  clear(n, rects, flags, color, z) {
    this.flushBatch();
    const c = (flags & 1) ? { r: ((color >> 16) & 0xff) / 255, g: ((color >> 8) & 0xff) / 255, b: (color & 0xff) / 255, a: ((color >>> 24) & 0xff) / 255 } : null;
    const d = (flags & 2) ? z : null;
    this.ensurePass(c, d);
    void n; void rects;
  }

  drawPrimitive(type, start, count) {
    this.flushBatch();
    const st = this.dev.streams?.[0], vb = st ? this.comImpl(st.vb) : null;
    if (!vb) return;
    const layout = this.currentLayout();
    const rec = this.getPipeline(layout, type, st.stride);
    const uOff = rec.progMode ? this.packShaderUniforms() : this.packFFUniforms();
    const bg1 = this.makeTexBindGroup(rec.nTex);
    const pass = this.ensurePass();
    pass.setPipeline(rec.pipe);
    pass.setBindGroup(0, rec.progMode ? this.uBindGroupShader : this.uBindGroupFF, [uOff]);
    if (bg1) pass.setBindGroup(1, bg1);
    pass.setVertexBuffer(0, this.gpuBuffer(vb, 'vb'), st.offset ?? 0);
    pass.draw(this.vertexCount(type, count), 1, start, 0);
    this.stats.draws++; this.frameDraws++;
  }

  drawIndexedPrimitive(type, minIdx, numV, start, count, baseVertex = this.dev.indices?.base ?? 0) {
    this.flushBatch();
    const ib = this.comImpl(this.dev.indices?.ib), st = this.dev.streams?.[0], vb = st ? this.comImpl(st.vb) : null;
    if (!ib || !vb) return;
    const inst = this.dev.freqMask ? instanceCount(this.dev) : 1;
    if (inst === 0) return;
    const layout = this.currentLayout();
    const rec = this.getPipeline(layout, type, st.stride, inst > 1);
    const uOff = rec.progMode ? this.packShaderUniforms() : this.packFFUniforms();
    const bg1 = this.makeTexBindGroup(rec.nTex);
    const pass = this.ensurePass();
    pass.setPipeline(rec.pipe);
    pass.setBindGroup(0, rec.progMode ? this.uBindGroupShader : this.uBindGroupFF, [uOff]);
    if (bg1) pass.setBindGroup(1, bg1);
    pass.setVertexBuffer(0, this.gpuBuffer(vb, 'vb'), st.offset ?? 0);
    pass.setIndexBuffer(this.gpuBuffer(ib, 'ib'), ib.fmt === FMT.INDEX16 ? 'uint16' : 'uint32');
    pass.drawIndexed(this.vertexCount(type, count), inst > 0 ? inst : 1, start, baseVertex | 0, 0);
    this.stats.draws++; this.frameDraws++;
    void minIdx; void numV;
  }

  drawPrimitiveUP(type, count, data, stride) {
    const n = this.vertexCount(type, count), byteLen = n * stride;
    if (byteLen <= 0) return;
    const layout = this.currentLayout();
    const rec = this.getPipeline(layout, type, stride);
    const src = typeof data === 'number' ? this.mem.u8.subarray(data >>> 0, (data >>> 0) + byteLen) : data.subarray(0, byteLen);
    // Auto-batch consecutive TRIANGLELIST UP draws sharing the same pipeline, uniform values (no transform change), and bound textures
    const texSig = rec.nTex > 0 ? Array.from({ length: rec.nTex }, (_, i) => this.dev.textures?.[i] ?? 0).join(',') : '';
    const batchKey = type === 4 && !rec.progMode ? `${rec.key}|${texSig}|${this.dev.transformVersion ?? 0}|${this.dev.stateVersion ?? 0}` : '';
    const B = this.upBatch;
    if (batchKey && B.active && B.key === batchKey && B.stride === stride && B.len + byteLen <= UP_BATCH_MAX_BYTES) {
      B.bytes.set(src, B.len);
      B.len += byteLen;
      B.verts += n;
      this.stats.batchedDraws++;
      return;
    }
    this.flushBatch();
    const uOff = rec.progMode ? this.packShaderUniforms() : this.packFFUniforms();
    const bg0 = rec.progMode ? this.uBindGroupShader : this.uBindGroupFF;
    const bg1 = this.makeTexBindGroup(rec.nTex);
    if (batchKey && byteLen <= UP_BATCH_MAX_BYTES) {
      B.active = true; B.key = batchKey; B.pipeline = rec.pipe; B.bg0 = bg0; B.uOff = uOff; B.bg1 = bg1; B.stride = stride;
      B.bytes.set(src, 0); B.len = byteLen; B.verts = n;
      return;
    }
    const off = this.streamRing.alloc(byteLen);
    this.streamRing.cpu.set(src, off);
    const pass = this.ensurePass();
    pass.setPipeline(rec.pipe);
    pass.setBindGroup(0, bg0, [uOff]);
    if (bg1) pass.setBindGroup(1, bg1);
    pass.setVertexBuffer(0, this.streamRing.gpu, off, byteLen);
    pass.draw(n, 1, 0, 0);
    this.stats.draws++; this.frameDraws++;
  }

  drawIndexedPrimitiveUP(type, minIdx, numV, count, idx, ifmt, data, stride) {
    this.flushBatch();
    const n = this.vertexCount(type, count), short = ifmt === FMT.INDEX16;
    const vBytes = (minIdx + numV) * stride, iBytes = n * (short ? 2 : 4);
    if (vBytes <= 0 || iBytes <= 0) return;
    const layout = this.currentLayout();
    const rec = this.getPipeline(layout, type, stride);
    const uOff = rec.progMode ? this.packShaderUniforms() : this.packFFUniforms();
    const bg1 = this.makeTexBindGroup(rec.nTex);
    const vOff = this.streamRing.alloc(vBytes), iOff = this.streamRing.alloc(iBytes);
    const vSrc = typeof data === 'number' ? this.mem.u8.subarray(data >>> 0, (data >>> 0) + vBytes) : data.subarray(0, vBytes);
    const iSrc = typeof idx === 'number' ? this.mem.u8.subarray(idx >>> 0, (idx >>> 0) + iBytes) : idx.subarray(0, iBytes);
    this.streamRing.cpu.set(vSrc, vOff);
    this.streamRing.cpu.set(iSrc, iOff);
    const pass = this.ensurePass();
    pass.setPipeline(rec.pipe);
    pass.setBindGroup(0, rec.progMode ? this.uBindGroupShader : this.uBindGroupFF, [uOff]);
    if (bg1) pass.setBindGroup(1, bg1);
    pass.setVertexBuffer(0, this.streamRing.gpu, vOff, vBytes);
    pass.setIndexBuffer(this.streamRing.gpu, short ? 'uint16' : 'uint32', iOff, iBytes);
    pass.drawIndexed(n, 1, 0, 0, 0);
    this.stats.draws++; this.frameDraws++;
  }

  present() {
    this.endPass();
    this.uniformRing.flush();
    this.streamRing.flush();
    if (this.encoder) {
      this.device.queue.submit([this.encoder.finish()]);
      this.encoder = null;
    }
    this.uniformRing.resetFrame();
    this.streamRing.resetFrame();
    this.frame++;
    this.frameDraws = 0;
  }

  destroyResource(r) {
    if (!r) return;
    const b = this.buffers.get(r.id); if (b) { b.buf?.destroy?.(); this.buffers.delete(r.id); }
    const t = this.textures.get(r.id); if (t) { t.tex?.destroy?.(); this.textures.delete(r.id); }
  }
  createTexture() {} createBuffer() {} createSurface() {} surfaceUpdated() {} volumeUpdated() {}
  bufferUpdated(b) { if (b) b.dirty = true; }
  surfaceDirty(s) { if (s) s.dirty = true; }
  setRenderTarget() {} setGamma() {} stretchRect() {} beginScene() {} endScene() {}
  constTouched() {} readbackSurface() {}
}

/**
 * Async factory for the WebGPU backend. Returns null if WebGPU is unavailable or has no hardware adapter
 * (caller falls back transparently to createWebGLBackend).
 */
export async function createWebGPUBackend(canvas, log = () => {}) {
  if (typeof navigator === 'undefined' || !navigator.gpu) return null;
  try {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return null;
    const info = adapter.info ?? (await adapter.requestAdapterInfo?.()) ?? {};
    const desc = [info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(' ') || 'WebGPU';
    const isFallback = !!(info.isFallbackAdapter ?? adapter.isFallbackAdapter);
    if (isFallback && globalThis.ORTHROS_WEBGPU !== 'force') return null;
    const hasBc = adapter.features?.has?.('texture-compression-bc') ?? false;
    const device = await adapter.requestDevice({ requiredFeatures: hasBc ? ['texture-compression-bc'] : [] });
    const ctx = canvas.getContext('webgpu');
    if (!ctx) return null;
    const format = navigator.gpu.getPreferredCanvasFormat?.() ?? 'bgra8unorm';
    ctx.configure({ device, format, alphaMode: 'opaque' });
    const gpuKind = isFallback ? 'software' : gpuClass(desc);
    log(`d3d-webgpu: ready (${desc}, format ${format}, bc ${hasBc ? 'yes' : 'no'}, class ${gpuKind})`);
    const programCache = { queue: [], ready: new Map(), learned: [], used: [], started: 0, pending: 0, hits: 0, parallel: true, devices: new Set() };
    const backend = {
      isWebGPU: true, device: null, gpuDevice: device, programCache, renderer: `WebGPU (${desc})`,
      gl: { getParameter: () => `WebGPU (${desc})` },
      prewarm() {}, afterSlice() {}, beforeSlice() {}, wake() {},
      createDevice(dev) { return this.device = new WebGPUDevice(device, ctx, format, dev, { log, gpuKind, bc: hasBc, busySource: backend }); },
    };
    return backend;
  } catch (e) {
    log(`d3d-webgpu: unavailable (${e?.message ?? e}), falling back to WebGL2`);
    return null;
  }
}
