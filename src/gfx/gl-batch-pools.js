// Generic WebGL2 batching pools: static geometry mega-VB/IB pooling (ORTHROS_GL_STATIC_POOL),
// TEXTURE_2D_ARRAY batching for identical-format immutable 2D textures (ORTHROS_GL_TEX_ARRAY),
// and auto-instancing for vsConst-only and FF world[0]-only runs (ORTHROS_GL_INST).
// All transforms are lossless and pixel-exact, never re-read guest memory after resource ack,
// and reclaim slabs, spans, merged IBs and array layers cleanly on resource destruction.
import { FMT, FLOAT_FORMATS } from '../win32/d3d8.js';

const DYNAMIC = 0x200;
const STATIC_SLAB_BYTES = 2 << 20; // 2 MiB per static VB slab (reclaimed when empty)
const MAX_SLABS_PER_STRIDE = 16;
export const MAX_POOLED_BUF = 524288; // 512 KiB max single static VB/IB pooled
const MAX_MERGED_IBS = 256;
const MAX_TEX_ARR_LAYERS = 256;
export const MAX_TEX_ARR_DIM = 512;
export const UBO_INST_VEC4S = 1024; // 16 KiB (legacy UboInst size)
export const INST_UNIFORM_VEC4S = 64; // compact default-block uniform vec4 u_inst[] (1 KiB, low ANGLE staging copy)
export const UBO_INST_DECL = `layout(std140) uniform UboInst { vec4 u_inst[${UBO_INST_VEC4S}]; };`;

const isDxt = (f) => f === FMT.DXT1 || f === FMT.DXT2 || f === FMT.DXT3 || f === FMT.DXT4 || f === FMT.DXT5;

/** Replace `texture(u_tex<s>, <uv>[, bias])` and `textureGrad(u_tex<s>, <uv>, <dx>, <dy>)` with sampler2DArray `vec3(<uv>, v_texArrL.<comp>)`. */
export function rewriteTex2DCallsToArray(src, stage, comp) {
  const re = new RegExp(`\\b(texture|textureGrad)\\(u_tex${stage},`, 'g');
  let out = '', pos = 0, m;
  while ((m = re.exec(src)) !== null) {
    const idx = m.index, argStart = idx + m[0].length;
    out += src.slice(pos, argStart) + ' vec3(';
    let i = argStart, depth = 1, uvEnd = -1;
    while (i < src.length && depth > 0) {
      const ch = src.charCodeAt(i);
      if (ch === 40) depth++; // '('
      else if (ch === 41) { depth--; if (depth === 0) { if (uvEnd < 0) uvEnd = i; break; } } // ')'
      else if (ch === 44 && depth === 1 && uvEnd < 0) { uvEnd = i; break; } // ',' (handles both textureGrad and 3-arg texture bias / texldb)
      i++;
    }
    if (uvEnd < 0) return null;
    out += src.slice(argStart, uvEnd).trim() + `, v_texArrL.${comp})`;
    pos = uvEnd;
    re.lastIndex = uvEnd;
  }
  out += src.slice(pos);
  return out;
}

/** Build a TEXTURE_2D_ARRAY variant of program P where `varStages` (1 or 2 stages) sample from sampler2DArray using per-vertex a_texArrL. */
export function buildTexArraySources(vsSrc, fsSrc, varStages) {
  const vm = vsSrc.indexOf('void main'), fm = fsSrc.indexOf('void main');
  if (vm < 0 || fm < 0) return null;
  const fBody = fsSrc.slice(fm);
  for (const s of varStages) {
    if (!fsSrc.includes(`uniform sampler2D u_tex${s};`)) return null;
    if (new RegExp(`\\b(textureProj|textureLod|texelFetch)\\s*\\(\\s*u_tex${s}\\b`).test(fBody)) return null;
    if (!new RegExp(`\\b(texture|textureGrad)\\(u_tex${s},`).test(fBody)) return null;
  }
  const vEnd = vsSrc.lastIndexOf('}');
  if (vEnd < vm) return null;
  const vs = vsSrc.slice(0, vm) + 'in vec2 a_texArrL;\nflat out vec2 v_texArrL;\n' + vsSrc.slice(vm, vEnd) + '  v_texArrL = a_texArrL;\n' + vsSrc.slice(vEnd);
  let fh = fsSrc.slice(0, fm), fb = fsSrc.slice(fm);
  for (let k = 0; k < varStages.length; k++) {
    const s = varStages[k], comp = k === 0 ? 'x' : 'y';
    fh = fh.replace(`uniform sampler2D u_tex${s};`, `uniform sampler2DArray u_tex${s};`);
    fb = rewriteTex2DCallsToArray(fb, s, comp);
    if (!fb) return null;
  }
  const vline = fh.indexOf('\n');
  if (vline >= 0) fh = fh.slice(0, vline + 1) + 'precision highp sampler2DArray;\n' + fh.slice(vline + 1);
  else fh = 'precision highp sampler2DArray;\n' + fh;
  const fs = fh + 'flat in vec2 v_texArrL;\n' + fb;
  return { vs, fs };
}

/** Build an auto-instanced VS variant reading u_vc[r0 .. r0 + K - 1] from uniform vec4 u_inst[gl_InstanceID * K + (r - r0)]. */
export function buildInstVcSources(vsSrc, r0, K, maxVec4s = INST_UNIFORM_VEC4S) {
  const vm = vsSrc.indexOf('void main');
  if (vm < 0) return null;
  let vh = vsSrc.slice(0, vm);
  const vb = vsSrc.slice(vm);
  let replaced = 0, usedDyn = false;
  const vb2 = vb.replace(/\bu_vc\[([^[\]]+)\]/g, (m, expr) => {
    const t = expr.trim();
    if (/^\d+$/.test(t)) {
      const r = Number(t);
      if (r >= r0 && r < r0 + K) { replaced++; return `u_inst[gl_InstanceID * ${K} + ${r - r0}]`; }
      return m;
    }
    usedDyn = true; replaced++;
    return `_vc(${t})`;
  });
  if (!replaced) return null;
  if (!usedDyn && !/\bu_vc\b/.test(vb2)) {
    vh = vh
      .replace(/layout\(std140\)\s+uniform\s+UboVC\s*\{[^}]*\};\s*/g, '')
      .replace(/uniform\s+vec4\s+u_vc\[\d+\]\s*;\s*/g, '');
  }
  const helper = usedDyn ? `vec4 _vc(int _i) { return (_i >= ${r0} && _i < ${r0 + K}) ? u_inst[gl_InstanceID * ${K} + (_i - ${r0})] : u_vc[_i]; }\n` : '';
  return vh + `uniform vec4 u_inst[${maxVec4s}];\n` + helper + vb2;
}

/** Build an auto-instanced FF VS variant reading f_world[0] or u_world[0] per instance from uniform vec4 u_inst[] (0.0 ULP exact gl_Position). */
export function buildInstFfSources(vsSrc, maxVec4s = INST_UNIFORM_VEC4S) {
  const vm = vsSrc.indexOf('void main');
  if (vm < 0) return null;
  const wName = vsSrc.includes('f_world[0]') ? 'f_world[0]' : vsSrc.includes('u_world[0]') ? 'u_world[0]' : null;
  if (!wName) return null;
  const vh = vsSrc.slice(0, vm);
  let vb = vsSrc.slice(vm);
  const brace = vb.indexOf('{');
  if (brace < 0) return null;
  const init = '\n  int _ib = gl_InstanceID * 4;\n  mat4 _iw0 = mat4(u_inst[_ib], u_inst[_ib + 1], u_inst[_ib + 2], u_inst[_ib + 3]);';
  vb = vb.slice(0, brace + 1) + init + vb.slice(brace + 1);
  vb = vb.replace(wName === 'f_world[0]' ? /\bf_world\[0\]/g : /\bu_world\[0\]/g, '_iw0');
  return vh + `uniform vec4 u_inst[${maxVec4s}];\n` + vb;
}

/**
 * Static geometry mega-VB/IB pool per WebGLDevice. Packs immutable static VBs of identical stride
 * into 2 MiB slabs via GPU-to-GPU copyBufferSubData (never re-reading guest memory after ack),
 * caches merged Uint32 index buffers from render-side ibCopy bytes, and maintains a parallel
 * per-vertex Float32 (layer0, layer1) buffer for TEXTURE_2D_ARRAY batches.
 * Freed vertex spans, empty slabs and evicted merged IBs are reclaimed immediately.
 */
export class StaticGeoPool {
  constructor() {
    this.slabsByStride = new Map();
    this.byBuf = new WeakMap(); // vb object -> entry (never mutates guest resource objects)
    this.byBufId = new Map(); // vb id -> entry
    this.byIbId = new Map(); // ib id -> Set<{ slab, rec }>
    this.noPool = new WeakSet(); // buffers mutated after being pooled
    this.nextSlabId = 1;
    this.gen = 1;
    this.tmpIdx = new Uint32Array(65536);
    this.tmpSig = new Uint32Array(2048);
  }
  reset(gl) {
    for (const list of this.slabsByStride.values()) {
      for (const s of list) this.deleteSlabGl(gl, s, null);
    }
    this.slabsByStride.clear();
    this.byBuf = new WeakMap();
    this.byBufId.clear();
    this.byIbId.clear();
    this.gen++;
  }
  deleteSlabGl(gl, slab, dev) {
    if (!gl) return;
    if (dev?.gs) {
      for (const v of slab.vaos.values()) {
        if (dev.gs.vao === v.vao) { gl.bindVertexArray(dev.vao); dev.gs.vao = dev.vao; }
      }
    }
    gl.deleteBuffer(slab.vb);
    if (slab.layerBuf) gl.deleteBuffer(slab.layerBuf);
    for (const v of slab.vaos.values()) gl.deleteVertexArray(v.vao);
    for (const rec of slab.ibOrder) gl.deleteBuffer(rec.buf);
  }
  invalidateBuf(gl, id, markNoPool, res, dev = null) {
    const e = this.byBufId.get(id);
    const ibSet = this.byIbId.get(id);
    if (markNoPool && res && (e || ibSet)) this.noPool.add(res);
    if (e) {
      const slab = e.slab;
      e.dead = true;
      slab.rev++;
      this.byBufId.delete(id);
      if (res) this.byBuf.delete(res);
      this.evictSlabIbs(gl, slab);
      slab.liveVerts -= e.numVerts;
      if (slab.liveVerts <= 0) {
        slab.liveVerts = 0;
        slab.usedVerts = 0;
        slab.freeSpans.length = 0;
        const list = this.slabsByStride.get(slab.stride);
        if (list) {
          const idx = list.indexOf(slab);
          if (idx >= 0) list.splice(idx, 1);
          if (!list.length) this.slabsByStride.delete(slab.stride);
        }
        this.deleteSlabGl(gl, slab, dev);
      } else {
        this.freeSpan(slab, e.vertOff, e.numVerts);
      }
    }
    if (ibSet) {
      for (const ref of [...ibSet]) this.deleteMergedIb(gl, ref.slab, ref.rec);
      this.byIbId.delete(id);
    }
  }
  /** Insert and coalesce a freed vertex span [off, off + len) inside `slab`. */
  freeSpan(slab, off, len) {
    const spans = slab.freeSpans;
    let i = 0;
    while (i < spans.length && spans[i].off < off) i++;
    let start = off, end = off + len;
    if (i > 0 && spans[i - 1].off + spans[i - 1].len === start) {
      start = spans[i - 1].off;
      spans.splice(i - 1, 1);
      i--;
    }
    if (i < spans.length && end === spans[i].off) {
      end = spans[i].off + spans[i].len;
      spans.splice(i, 1);
    }
    if (end === slab.usedVerts) slab.usedVerts = start;
    else spans.splice(i, 0, { off: start, len: end - start });
  }
  /** Allocate `numVerts` from `slab` free spans (first-fit) or tail; returns vertex offset or -1. */
  allocSpan(slab, numVerts) {
    const spans = slab.freeSpans;
    for (let i = 0; i < spans.length; i++) {
      const sp = spans[i];
      if (sp.len >= numVerts) {
        const off = sp.off;
        if (sp.len === numVerts) spans.splice(i, 1);
        else { sp.off += numVerts; sp.len -= numVerts; }
        return off;
      }
    }
    if (slab.usedVerts + numVerts <= slab.capVerts) {
      const off = slab.usedVerts;
      slab.usedVerts += numVerts;
      return off;
    }
    return -1;
  }
  evictSlabIbs(gl, slab) {
    for (const rec of slab.ibOrder) {
      rec.dead = true;
      if (gl) gl.deleteBuffer(rec.buf);
      for (const ibId of rec.ibIds) {
        const set = this.byIbId.get(ibId);
        if (set) { set.delete(rec.ref); if (!set.size) this.byIbId.delete(ibId); }
      }
    }
    for (const v of slab.vaos.values()) v.ib = null;
    slab.ibs.clear();
    slab.ibOrder.length = 0;
  }
  deleteMergedIb(gl, slab, rec) {
    if (rec.dead) return;
    rec.dead = true;
    for (const v of slab.vaos.values()) if (v.ib === rec.buf) v.ib = null;
    if (gl) gl.deleteBuffer(rec.buf);
    for (const ibId of rec.ibIds) {
      const set = this.byIbId.get(ibId);
      if (set) { set.delete(rec.ref); if (!set.size) this.byIbId.delete(ibId); }
    }
    const bucket = slab.ibs.get(rec.h1);
    if (bucket) { const i = bucket.indexOf(rec); if (i >= 0) bucket.splice(i, 1); if (!bucket.length) slab.ibs.delete(rec.h1); }
    const oi = slab.ibOrder.indexOf(rec);
    if (oi >= 0) slab.ibOrder.splice(oi, 1);
  }
  dropProgramVaos(dev, P) {
    const gl = dev.gl;
    for (const list of this.slabsByStride.values()) {
      for (const s of list) {
        for (const [k, v] of s.vaos) {
          if (v.P !== P) continue;
          if (gl) {
            if (dev.gs?.vao === v.vao) { gl.bindVertexArray(dev.vao); dev.gs.vao = dev.vao; }
            gl.deleteVertexArray(v.vao);
          }
          s.vaos.delete(k);
        }
      }
    }
  }
  canPoolVb(vb, stride) {
    return !!vb && !this.noPool.has(vb) && !(vb.usage & DYNAMIC) && vb.length > 0 && vb.length <= MAX_POOLED_BUF && stride > 0 && (vb.length % stride) === 0;
  }
  canPoolIb(ib) {
    return !!ib && !this.noPool.has(ib) && !(ib.usage & DYNAMIC) && ib.length > 0 && ib.length <= MAX_POOLED_BUF;
  }
  ensureVb(dev, vb, stride) {
    const cur = this.byBuf.get(vb);
    if (cur && cur.gen === this.gen && !cur.dead) {
      if (cur.stride === stride) return cur;
      // Buffer read with a different stride: reclaim the old span and stop pooling it so alternating strides never leak slabs.
      this.invalidateBuf(dev.gl, vb.id, true, vb, dev);
      return null;
    }
    if (!this.canPoolVb(vb, stride)) return null;
    // Upload/ensure the VB's own GL buffer first (acknowledges guest memory once via glBuffer; we never re-read guest memory).
    const g = dev.glBuffer(vb, 'vb');
    if (!g || g.size !== vb.length) return null;
    const numVerts = (vb.length / stride) | 0;
    let list = this.slabsByStride.get(stride);
    if (!list) this.slabsByStride.set(stride, (list = []));
    let slab = null, vertOff = -1;
    for (let i = 0; i < list.length; i++) {
      const off = this.allocSpan(list[i], numVerts);
      if (off >= 0) { slab = list[i]; vertOff = off; break; }
    }
    const gl = dev.gl;
    if (!slab) {
      if (list.length >= MAX_SLABS_PER_STRIDE) return null;
      const capVerts = Math.max(numVerts, Math.floor(STATIC_SLAB_BYTES / stride));
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, capVerts * stride, gl.STATIC_DRAW);
      slab = { id: this.nextSlabId++, stride, capVerts, usedVerts: numVerts, liveVerts: 0, freeSpans: [], vb: buf, layerBuf: null, layerF32: null, rev: 1, vaos: new Map(), ibs: new Map(), ibOrder: [] };
      list.push(slab);
      vertOff = 0;
    }
    slab.liveVerts += numVerts;
    gl.bindBuffer(gl.COPY_READ_BUFFER, g.buf);
    gl.bindBuffer(gl.COPY_WRITE_BUFFER, slab.vb);
    gl.copyBufferSubData(gl.COPY_READ_BUFFER, gl.COPY_WRITE_BUFFER, 0, vertOff * stride, vb.length);
    gl.bindBuffer(gl.COPY_READ_BUFFER, null);
    gl.bindBuffer(gl.COPY_WRITE_BUFFER, null);
    const entry = { gen: this.gen, slab, stride, vertOff, numVerts, l0: -1, l1: -1, dead: false };
    this.byBuf.set(vb, entry);
    this.byBufId.set(vb.id, entry);
    return entry;
  }
  ensureLayers(dev, entry, l0, l1) {
    if (entry.l0 === l0 && entry.l1 === l1) return;
    const gl = dev.gl, slab = entry.slab;
    if (!slab.layerBuf) {
      slab.layerBuf = gl.createBuffer();
      slab.layerF32 = new Float32Array(slab.capVerts * 2);
      gl.bindBuffer(gl.ARRAY_BUFFER, slab.layerBuf);
      gl.bufferData(gl.ARRAY_BUFFER, slab.layerF32.byteLength, gl.STATIC_DRAW);
    }
    const f32 = slab.layerF32, start = entry.vertOff * 2, end = start + entry.numVerts * 2;
    for (let i = start; i < end; i += 2) { f32[i] = l0; f32[i + 1] = l1; }
    gl.bindBuffer(gl.ARRAY_BUFFER, slab.layerBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, entry.vertOff * 8, f32, start, entry.numVerts * 2);
    entry.l0 = l0; entry.l1 = l1;
  }
  getVao(dev, slab, P, L, s0Attrs, withLayers) {
    const vid = P.vid ?? (P.vid = (dev.nextVid = (dev.nextVid ?? 0) + 1));
    const key = `${vid}|${L.layout.vaoSig ?? ''}|${withLayers ? 1 : 0}`;
    let v = slab.vaos.get(key);
    if (v) return v;
    const gl = dev.gl, vao = gl.createVertexArray();
    gl.bindVertexArray(vao); dev.gs.vao = vao;
    gl.bindBuffer(gl.ARRAY_BUFFER, slab.vb);
    const sp = dev.attrSpecs(P, L, s0Attrs);
    for (let i = 0; i < sp.length; i += 5) {
      gl.enableVertexAttribArray(sp[i]);
      gl.vertexAttribPointer(sp[i], sp[i + 1], sp[i + 2], sp[i + 3] !== 0, slab.stride, sp[i + 4]);
    }
    if (withLayers) {
      const loc = P.attrNames.indexOf('a_texArrL');
      if (loc >= 0) {
        if (!slab.layerBuf) {
          slab.layerBuf = gl.createBuffer();
          slab.layerF32 = new Float32Array(slab.capVerts * 2);
          gl.bindBuffer(gl.ARRAY_BUFFER, slab.layerBuf);
          gl.bufferData(gl.ARRAY_BUFFER, slab.layerF32.byteLength, gl.STATIC_DRAW);
        } else gl.bindBuffer(gl.ARRAY_BUFFER, slab.layerBuf);
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 8, 0);
      }
    }
    v = { vao, ib: null, P };
    slab.vaos.set(key, v);
    dev.stats.vaos++;
    return v;
  }
  /** Get or build a cached merged Uint32 index buffer for `items[0..count-1]` belonging to `slab` (`poolVao` must be bound). */
  getMergedIb(dev, slab, poolVao, items, count) {
    const sigLen = count * 4;
    if (this.tmpSig.length < sigLen) this.tmpSig = new Uint32Array(Math.max(sigLen, this.tmpSig.length * 2));
    const sig = this.tmpSig;
    let h1 = 0x811c9dc5 ^ slab.rev, h2 = 0x9e3779b1 ^ count, totalIndices = 0;
    for (let i = 0; i < count; i++) {
      const it = items[i], a = it.ib.id >>> 0, b = it.start >>> 0, c = it.vc >>> 0, d = it.vertBias >>> 0;
      const o = i << 2;
      sig[o] = a; sig[o + 1] = b; sig[o + 2] = c; sig[o + 3] = d;
      h1 = Math.imul(h1 ^ a, 0x01000193); h1 = Math.imul(h1 ^ b, 0x01000193);
      h1 = Math.imul(h1 ^ c, 0x01000193); h1 = Math.imul(h1 ^ d, 0x01000193);
      h2 = Math.imul(h2 ^ (a + 31 * b), 0x85ebca6b); h2 = Math.imul(h2 ^ (c + 17 * d), 0xc2b2ae35);
      totalIndices += c;
    }
    h1 >>>= 0; h2 >>>= 0;
    let bucket = slab.ibs.get(h1);
    if (bucket) {
      for (let k = 0; k < bucket.length; k++) {
        const rec = bucket[k];
        if (rec.h2 === h2 && rec.rev === slab.rev && rec.sig.length === sigLen && rec.totalIndices === totalIndices) {
          let eq = true;
          for (let j = 0; j < sigLen; j++) if (rec.sig[j] !== sig[j]) { eq = false; break; }
          if (eq) return rec;
        }
      }
    }
    if (this.tmpIdx.length < totalIndices) this.tmpIdx = new Uint32Array(Math.max(totalIndices, this.tmpIdx.length * 2));
    const dst = this.tmpIdx;
    const ibIds = new Set();
    let p = 0;
    for (let i = 0; i < count; i++) {
      const it = items[i], ib = it.ib, bias = it.vertBias, vc = it.vc, start = it.start;
      ibIds.add(ib.id);
      const srcU8 = dev.buffers.get(ib.id)?.ibCopy;
      const idxBytes = ib.fmt === FMT.INDEX16 ? 2 : 4;
      if (!srcU8 || start < 0 || vc <= 0 || (start + vc) * idxBytes > srcU8.byteLength) return null;
      if (ib.fmt === FMT.INDEX16) {
        const off = start * 2;
        if (((srcU8.byteOffset + off) & 1) === 0) {
          const u16 = new Uint16Array(srcU8.buffer, srcU8.byteOffset + off, vc);
          for (let j = 0; j < vc; j++) dst[p++] = u16[j] + bias;
        } else {
          for (let j = 0, o = off; j < vc; j++, o += 2) dst[p++] = (srcU8[o] | (srcU8[o + 1] << 8)) + bias;
        }
      } else {
        const off = start * 4;
        if (((srcU8.byteOffset + off) & 3) === 0) {
          const u32 = new Uint32Array(srcU8.buffer, srcU8.byteOffset + off, vc);
          for (let j = 0; j < vc; j++) dst[p++] = (u32[j] + bias) >>> 0;
        } else {
          for (let j = 0, o = off; j < vc; j++, o += 4) dst[p++] = ((srcU8[o] | (srcU8[o + 1] << 8) | (srcU8[o + 2] << 16) | (srcU8[o + 3] << 24)) + bias) >>> 0;
        }
      }
    }
    const gl = dev.gl;
    if (slab.ibOrder.length >= MAX_MERGED_IBS) this.deleteMergedIb(gl, slab, slab.ibOrder[0]);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buf);
    poolVao.ib = buf;
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, dst.subarray(0, totalIndices), gl.STATIC_DRAW);
    const rec = { buf, totalIndices, h1, h2, rev: slab.rev, sig: sig.slice(0, sigLen), ibIds, dead: false, ref: null };
    rec.ref = { slab, rec };
    if (!bucket) slab.ibs.set(h1, (bucket = []));
    bucket.push(rec);
    slab.ibOrder.push(rec);
    for (const id of ibIds) { let set = this.byIbId.get(id); if (!set) this.byIbId.set(id, (set = new Set())); set.add(rec.ref); }
    return rec;
  }
}

/**
 * TEXTURE_2D_ARRAY pool per WebGLDevice. Packs immutable 2D textures sharing (width, height,
 * mipLevels, glInternalFormat) into WebGL2 2D texture array slabs that grow in steps (4/8 -> 64),
 * recycle layers and delete empty slabs on destroy, and never re-read guest memory after glTexture ack
 * (RGBA8 copies GPU-to-GPU via copyTexSubImage3D; S3TC uploads from render-side g.dxtCopy).
 */
export class TexArrayPool {
  constructor(gl) {
    this.maxLayers = Math.min(MAX_TEX_ARR_LAYERS, (gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS) | 0) || 0);
    this.slabsBySpec = new Map();
    this.byTex = new WeakMap(); // tex object -> entry (never mutates guest resource objects)
    this.byTexId = new Map();
    this.copyFbo = null;
    this.gen = 1;
    this.s3tcArrayBroken = false;
  }
  reset(gl) {
    for (const list of this.slabsBySpec.values()) {
      for (const s of list) if (gl) gl.deleteTexture(s.tex);
    }
    if (gl && this.copyFbo) gl.deleteFramebuffer(this.copyFbo);
    this.copyFbo = null;
    this.slabsBySpec.clear();
    this.byTex = new WeakMap();
    this.byTexId.clear();
    this.gen++;
  }
  invalidateTex(gl, gs, id, tex) {
    const e = this.byTexId.get(id);
    if (!e) return;
    e.dead = true;
    this.byTexId.delete(id);
    if (tex) this.byTex.delete(tex);
    const slab = e.slab;
    slab.layerEntry[e.layer] = null;
    slab.freeLayers.push(e.layer);
    slab.liveCount--;
    if (slab.liveCount <= 0) {
      slab.liveCount = 0;
      if (gl) {
        if (gs?.tex) for (let i = 0; i < gs.tex.length; i++) if (gs.tex[i] === slab.tex) gs.tex[i] = null;
        gl.deleteTexture(slab.tex);
      }
      const list = this.slabsBySpec.get(slab.specKey);
      if (list) {
        const idx = list.indexOf(slab);
        if (idx >= 0) list.splice(idx, 1);
        if (!list.length) this.slabsBySpec.delete(slab.specKey);
      }
    }
  }
  markDirty(tex) {
    if (!tex) return;
    const e = this.byTex.get(tex);
    if (e && e.gen === this.gen && !e.dead) e.dirty = true;
  }
  specOf(dev, tex) {
    if (this.maxLayers < 16 || !tex || tex.faces || tex.depth || (tex.usage & 3) || FLOAT_FORMATS.has(tex.fmt)) return null;
    const lv = tex.levels;
    if (!lv || !lv.length || tex.width < 4 || tex.height < 4 || tex.width > MAX_TEX_ARR_DIM || tex.height > MAX_TEX_ARR_DIM) return null;
    const wantsDxt = isDxt(tex.fmt) && !!dev.s3tc;
    if (wantsDxt && this.s3tcArrayBroken) return null;
    const ext = dev.s3tc;
    const glf = !wantsDxt ? dev.gl.RGBA8 : tex.fmt === FMT.DXT1 ? ext.COMPRESSED_RGBA_S3TC_DXT1_EXT : (tex.fmt === FMT.DXT2 || tex.fmt === FMT.DXT3) ? ext.COMPRESSED_RGBA_S3TC_DXT3_EXT : ext.COMPRESSED_RGBA_S3TC_DXT5_EXT;
    return { key: `${tex.width}x${tex.height}:${lv.length}:${wantsDxt ? glf : 'rgba8'}`, w: tex.width, h: tex.height, levels: lv.length, glf, dxt: wantsDxt };
  }
  uploadLayer(dev, slab, layer, tex, g) {
    const gl = dev.gl, lv = tex.levels;
    dev.bindForUpload(gl.TEXTURE_2D_ARRAY, slab.tex);
    if (slab.dxt) {
      const copies = g.dxtCopy;
      if (!copies || copies.length < lv.length) return false;
      for (let i = 0; i < lv.length; i++) {
        const s = lv[i], data = copies[i];
        if (!data) return false;
        gl.compressedTexSubImage3D(gl.TEXTURE_2D_ARRAY, i, 0, 0, layer, s.width, s.height, 1, slab.glf, data);
      }
      return true;
    }
    const fbo = this.copyFbo ?? (this.copyFbo = gl.createFramebuffer());
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fbo);
    for (let i = 0; i < lv.length; i++) {
      const s = lv[i];
      gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, g.tex, i);
      gl.copyTexSubImage3D(gl.TEXTURE_2D_ARRAY, i, 0, 0, layer, 0, 0, s.width, s.height);
    }
    gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, dev.gs.fbo ?? null);
    return true;
  }
  growSlab(dev, slab, newCap) {
    const gl = dev.gl;
    // Verify all live compressed layers still have their render-side dxtCopy before reallocating
    if (slab.dxt) {
      for (let l = 0; l < slab.used; l++) {
        const e = slab.layerEntry[l];
        if (e && (!e.g?.dxtCopy || e.g.dxtCopy.length < slab.levels)) return false;
      }
    }
    const newTex = gl.createTexture();
    dev.bindForUpload(gl.TEXTURE_2D_ARRAY, newTex);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAX_LEVEL, slab.levels - 1);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, slab.levels, slab.glf, slab.w, slab.h, newCap);
    if (slab.dxt) {
      for (let l = 0; l < slab.used; l++) {
        const e = slab.layerEntry[l];
        if (!e) continue;
        for (let i = 0; i < slab.levels; i++) {
          const s = e.tex.levels[i];
          gl.compressedTexSubImage3D(gl.TEXTURE_2D_ARRAY, i, 0, 0, l, s.width, s.height, 1, slab.glf, e.g.dxtCopy[i]);
        }
      }
    } else {
      const fbo = this.copyFbo ?? (this.copyFbo = gl.createFramebuffer());
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fbo);
      for (let i = 0; i < slab.levels; i++) {
        const lw = Math.max(1, slab.w >> i), lh = Math.max(1, slab.h >> i);
        for (let l = 0; l < slab.used; l++) {
          if (!slab.layerEntry[l]) continue;
          gl.framebufferTextureLayer(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, slab.tex, i, l);
          gl.copyTexSubImage3D(gl.TEXTURE_2D_ARRAY, i, 0, 0, l, 0, 0, lw, lh);
        }
      }
      gl.framebufferTextureLayer(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, null, 0, 0);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, dev.gs.fbo ?? null);
    }
    const oldTex = slab.tex;
    slab.tex = newTex;
    slab.cap = newCap;
    if (slab.dxt && slab.cap >= slab.maxCap) {
      for (let l = 0; l < slab.used; l++) {
        const e = slab.layerEntry[l];
        if (e?.g) dev.freeDxtCopy?.(e.g);
      }
    }
    if (dev.gs?.tex) for (let u = 0; u < dev.gs.tex.length; u++) if (dev.gs.tex[u] === oldTex) dev.gs.tex[u] = null;
    gl.deleteTexture(oldTex);
    return true;
  }
  ensureLayer(dev, tex) {
    // Ensure the 2D GL texture is uploaded and acked once through glTexture; TexArrayPool never reads guest memory.
    const spec = this.specOf(dev, tex);
    if (!spec) return null;
    const g = dev.glTexture(tex);
    if (!g || g.scale !== 1) return null;
    const cur = this.byTex.get(tex);
    if (cur && cur.gen === this.gen && !cur.dead) {
      const mem0 = tex.levels?.[0]?.mem ?? 0;
      if (cur.dirty || cur.texGen !== (tex.gen | 0) || cur.mem0 !== mem0 || cur.g !== g) {
        if (spec.dxt && (!g.dxtCopy || g.dxtCopy.length < spec.levels)) return null;
        cur.g = g;
        if (!this.uploadLayer(dev, cur.slab, cur.layer, tex, g)) return null;
        cur.dirty = false; cur.texGen = tex.gen | 0; cur.mem0 = mem0;
        if (spec.dxt) dev.promoteDxtCopy?.(g, cur.slab.cap < cur.slab.maxCap);
      }
      return cur;
    }
    if (spec.dxt && (!g.dxtCopy || g.dxtCopy.length < spec.levels)) return null;
    let list = this.slabsBySpec.get(spec.key);
    if (!list) this.slabsBySpec.set(spec.key, (list = []));
    const maxSlabCap = Math.min(spec.dxt ? 64 : (spec.w * spec.h >= 262144 ? 32 : 64), this.maxLayers);
    const initCap = Math.min(spec.dxt ? 8 : 4, maxSlabCap);
    let slab = null, layer = -1;
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      if (s.freeLayers.length) { slab = s; layer = s.freeLayers.pop(); break; }
      if (s.used < s.cap) { slab = s; layer = s.used++; break; }
    }
    if (!slab) {
      for (let i = 0; i < list.length; i++) {
        const s = list[i];
        if (s.cap < maxSlabCap) {
          const nextCap = Math.min(maxSlabCap, s.cap * 2);
          if (this.growSlab(dev, s, nextCap)) { slab = s; layer = s.used++; break; }
        }
      }
    }
    if (!slab) {
      if (list.length >= 4) return null;
      const gl = dev.gl, arrTex = gl.createTexture();
      dev.bindForUpload(gl.TEXTURE_2D_ARRAY, arrTex);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAX_LEVEL, spec.levels - 1);
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, spec.levels, spec.glf, spec.w, spec.h, initCap);
      // Verify S3TC 2D-array storage on first compressed slab (disable S3TC arrays cleanly if driver rejects it)
      if (spec.dxt && !this.s3tcChecked) {
        this.s3tcChecked = true;
        if (gl.getError()) {
          gl.deleteTexture(arrTex);
          this.s3tcArrayBroken = true;
          return null;
        }
      }
      slab = { tex: arrTex, specKey: spec.key, w: spec.w, h: spec.h, levels: spec.levels, glf: spec.glf, dxt: spec.dxt, cap: initCap, maxCap: maxSlabCap, used: 1, liveCount: 0, freeLayers: [], layerEntry: [] };
      list.push(slab);
      layer = 0;
    }
    if (!this.uploadLayer(dev, slab, layer, tex, g)) {
      if (layer === slab.used - 1) slab.used--;
      else slab.freeLayers.push(layer);
      return null;
    }
    if (spec.dxt) dev.promoteDxtCopy?.(g, slab.cap < slab.maxCap);
    const entry = { gen: this.gen, slab, layer, tex, g, texGen: tex.gen | 0, mem0: tex.levels[0].mem, dirty: false, dead: false };
    slab.layerEntry[layer] = entry;
    slab.liveCount++;
    this.byTex.set(tex, entry);
    this.byTexId.set(tex.id, entry);
    return entry;
  }
}
