// Generic WebGL2 batching pools: static geometry mega-VB/IB pooling (ORTHROS_GL_STATIC_POOL),
// TEXTURE_2D_ARRAY batching for identical-format immutable 2D textures (ORTHROS_GL_TEX_ARRAY),
// and UBO-backed auto-instancing for vsConst-only and FF world[0]-only runs (ORTHROS_GL_INST).
// All transforms are lossless and pixel-exact; mutated or destroyed resources invalidate cleanly.
import { FMT, FLOAT_FORMATS, surfaceBytes } from '../win32/d3d8.js';

const DYNAMIC = 0x200;
const STATIC_SLAB_BYTES = 4 << 20; // 4 MiB per static VB slab
const MAX_SLABS_PER_STRIDE = 8;
const MAX_POOLED_VB = 524288; // 512 KiB max single VB copied into static pool
const MAX_MERGED_IBS = 256;
const MAX_TEX_ARR_LAYERS = 256;
const MAX_TEX_ARR_DIM = 512;
export const UBO_INST_VEC4S = 1024; // 16 KiB (legacy UboInst size)
export const INST_UNIFORM_VEC4S = 64; // compact default-block uniform vec4 u_inst[] (1 KiB, low ANGLE staging copy)
export const UBO_INST_DECL = `layout(std140) uniform UboInst { vec4 u_inst[${UBO_INST_VEC4S}]; };`;

const isDxt = (f) => f === FMT.DXT1 || f === FMT.DXT2 || f === FMT.DXT3 || f === FMT.DXT4 || f === FMT.DXT5;

/** Replace `texture(u_tex<s>, <uv>)` and `textureGrad(u_tex<s>, <uv>, <dx>, <dy>)` with sampler2DArray `vec3(<uv>, v_texArrL.<comp>)`. */
export function rewriteTex2DCallsToArray(src, stage, comp) {
  const re = new RegExp(`\\b(texture|textureGrad)\\(u_tex${stage},`, 'g');
  let out = '', pos = 0, m;
  while ((m = re.exec(src)) !== null) {
    const idx = m.index, fn = m[1], argStart = idx + m[0].length;
    out += src.slice(pos, argStart) + ' vec3(';
    let i = argStart, depth = 1, uvEnd = -1;
    while (i < src.length && depth > 0) {
      const ch = src.charCodeAt(i);
      if (ch === 40) depth++; // '('
      else if (ch === 41) { depth--; if (depth === 0) { if (uvEnd < 0) uvEnd = i; break; } } // ')'
      else if (ch === 44 && depth === 1 && fn === 'textureGrad' && uvEnd < 0) { uvEnd = i; break; } // ','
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
  let fs = fsSrc;
  const fBody = fs.slice(fm);
  for (const s of varStages) {
    if (!fs.includes(`uniform sampler2D u_tex${s};`)) return null;
    if (new RegExp(`\\b(textureProj|textureLod|texelFetch)\\s*\\(\\s*u_tex${s}\\b`).test(fBody)) return null;
    if (!new RegExp(`\\b(texture|textureGrad)\\(u_tex${s},`).test(fBody)) return null;
  }
  const vEnd = vsSrc.lastIndexOf('}');
  if (vEnd < vm) return null;
  const vs = vsSrc.slice(0, vm) + 'in vec2 a_texArrL;\nflat out vec2 v_texArrL;\n' + vsSrc.slice(vm, vEnd) + '  v_texArrL = a_texArrL;\n' + vsSrc.slice(vEnd);
  let fh = fs.slice(0, fm), fb = fs.slice(fm);
  for (let k = 0; k < varStages.length; k++) {
    const s = varStages[k], comp = k === 0 ? 'x' : 'y';
    fh = fh.replace(`uniform sampler2D u_tex${s};`, `uniform sampler2DArray u_tex${s};`);
    fb = rewriteTex2DCallsToArray(fb, s, comp);
    if (!fb) return null;
  }
  const vline = fh.indexOf('\n');
  if (vline >= 0) fh = fh.slice(0, vline + 1) + 'precision highp sampler2DArray;\n' + fh.slice(vline + 1);
  else fh = 'precision highp sampler2DArray;\n' + fh;
  fs = fh + 'flat in vec2 v_texArrL;\n' + fb;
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
 * into 4 MiB slabs, caches merged Uint32 index buffers per exact draw sequence, and optionally
 * maintains a parallel per-vertex (layer0, layer1) Uint16 buffer for TEXTURE_2D_ARRAY batches.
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
      for (const s of list) {
        if (gl) {
          gl.deleteBuffer(s.vb);
          if (s.layerBuf) gl.deleteBuffer(s.layerBuf);
          for (const v of s.vaos.values()) gl.deleteVertexArray(v.vao);
          for (const rec of s.ibOrder) gl.deleteBuffer(rec.buf);
        }
      }
    }
    this.slabsByStride.clear();
    this.byBuf = new WeakMap();
    this.byBufId.clear();
    this.byIbId.clear();
    this.gen++;
  }
  invalidateBuf(gl, id, markNoPool, res) {
    const e = this.byBufId.get(id);
    const ibSet = this.byIbId.get(id);
    if (markNoPool && res && (e || ibSet)) this.noPool.add(res);
    if (e) {
      e.dead = true;
      e.slab.rev++;
      this.byBufId.delete(id);
      if (res) this.byBuf.delete(res);
      this.evictSlabIbs(gl, e.slab);
    }
    if (ibSet) {
      for (const ref of ibSet) this.deleteMergedIb(gl, ref.slab, ref.rec);
      this.byIbId.delete(id);
    }
  }
  evictSlabIbs(gl, slab) {
    for (const rec of slab.ibOrder) {
      if (gl) gl.deleteBuffer(rec.buf);
      for (const ibId of rec.ibIds) this.byIbId.get(ibId)?.delete(rec.ref);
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
    return !!vb && !this.noPool.has(vb) && !(vb.usage & DYNAMIC) && !!(vb.shadow || vb.mem) && vb.length > 0 && vb.length <= MAX_POOLED_VB && stride > 0 && (vb.length % stride) === 0;
  }
  canPoolIb(ib) {
    return !!ib && !this.noPool.has(ib) && !(ib.usage & DYNAMIC) && !!(ib.shadow || ib.mem) && ib.length > 0;
  }
  ensureVb(dev, vb, stride) {
    const cur = this.byBuf.get(vb);
    if (cur && cur.gen === this.gen && !cur.dead && cur.stride === stride) return cur;
    if (!this.canPoolVb(vb, stride)) return null;
    const numVerts = (vb.length / stride) | 0;
    let list = this.slabsByStride.get(stride);
    if (!list) this.slabsByStride.set(stride, (list = []));
    let slab = list.length ? list[list.length - 1] : null;
    if (!slab || slab.usedVerts + numVerts > slab.capVerts) {
      if (list.length >= MAX_SLABS_PER_STRIDE) return null;
      const gl = dev.gl;
      const capVerts = Math.max(numVerts, Math.floor(STATIC_SLAB_BYTES / stride));
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, capVerts * stride, gl.STATIC_DRAW);
      slab = { id: this.nextSlabId++, stride, capVerts, usedVerts: 0, vb: buf, layerBuf: null, layerU16: null, rev: 1, vaos: new Map(), ibs: new Map(), ibOrder: [] };
      list.push(slab);
    }
    const vertOff = slab.usedVerts;
    slab.usedVerts += numVerts;
    const gl = dev.gl;
    const src = vb.shadow ?? dev.mem.u8, at = vb.shadow ? 0 : vb.mem >>> 0;
    gl.bindBuffer(gl.ARRAY_BUFFER, slab.vb);
    dev.uploadBufSubData(gl.ARRAY_BUFFER, vertOff * stride, src, at, vb.length);
    dev.ackRes?.(vb);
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
      slab.layerU16 = new Uint16Array(slab.capVerts * 2);
      gl.bindBuffer(gl.ARRAY_BUFFER, slab.layerBuf);
      gl.bufferData(gl.ARRAY_BUFFER, slab.layerU16.byteLength, gl.STATIC_DRAW);
    }
    const u16 = slab.layerU16, start = entry.vertOff * 2, end = start + entry.numVerts * 2;
    for (let i = start; i < end; i += 2) { u16[i] = l0; u16[i + 1] = l1; }
    gl.bindBuffer(gl.ARRAY_BUFFER, slab.layerBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, entry.vertOff * 4, u16, start, entry.numVerts * 2);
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
          slab.layerU16 = new Uint16Array(slab.capVerts * 2);
          gl.bindBuffer(gl.ARRAY_BUFFER, slab.layerBuf);
          gl.bufferData(gl.ARRAY_BUFFER, slab.layerU16.byteLength, gl.STATIC_DRAW);
        } else gl.bindBuffer(gl.ARRAY_BUFFER, slab.layerBuf);
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, 2, gl.UNSIGNED_SHORT, false, 4, 0);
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
    const dst = this.tmpIdx, memU8 = dev.mem.u8;
    const ibIds = new Set();
    let p = 0;
    for (let i = 0; i < count; i++) {
      const it = items[i], ib = it.ib, bias = it.vertBias, vc = it.vc, start = it.start;
      ibIds.add(ib.id);
      dev.ackRes?.(ib);
      const srcU8 = ib.shadow ?? memU8, byteBase = ib.shadow ? 0 : ib.mem >>> 0;
      if (ib.fmt === FMT.INDEX16) {
        const off = byteBase + start * 2;
        if (((srcU8.byteOffset + off) & 1) === 0) {
          const u16 = new Uint16Array(srcU8.buffer, srcU8.byteOffset + off, vc);
          for (let j = 0; j < vc; j++) dst[p++] = u16[j] + bias;
        } else {
          for (let j = 0, o = off; j < vc; j++, o += 2) dst[p++] = (srcU8[o] | (srcU8[o + 1] << 8)) + bias;
        }
      } else {
        const off = byteBase + start * 4;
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
 * mipLevels, glInternalFormat) into WebGL2 2D texture array slabs for zero-switch tile batching.
 */
export class TexArrayPool {
  constructor(gl) {
    this.maxLayers = Math.min(MAX_TEX_ARR_LAYERS, (gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS) | 0) || 0);
    this.slabsBySpec = new Map();
    this.byTex = new WeakMap(); // tex object -> entry (never mutates guest resource objects)
    this.byTexId = new Map();
    this.gen = 1;
    this.s3tcArrayBroken = false;
  }
  reset(gl) {
    for (const list of this.slabsBySpec.values()) {
      for (const s of list) if (gl) gl.deleteTexture(s.tex);
    }
    this.slabsBySpec.clear();
    this.byTex = new WeakMap();
    this.byTexId.clear();
    this.gen++;
  }
  invalidateTex(id, tex) {
    const e = this.byTexId.get(id);
    if (!e) return;
    e.dead = true;
    this.byTexId.delete(id);
    if (tex) this.byTex.delete(tex);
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
    for (let i = 0; i < lv.length; i++) if (!lv[i].mem) return null;
    const dxt = isDxt(tex.fmt) && dev.s3tc && !this.s3tcArrayBroken;
    const ext = dev.s3tc;
    const glf = !dxt ? dev.gl.RGBA8 : tex.fmt === FMT.DXT1 ? ext.COMPRESSED_RGBA_S3TC_DXT1_EXT : (tex.fmt === FMT.DXT2 || tex.fmt === FMT.DXT3) ? ext.COMPRESSED_RGBA_S3TC_DXT3_EXT : ext.COMPRESSED_RGBA_S3TC_DXT5_EXT;
    return { key: `${tex.width}x${tex.height}:${lv.length}:${dxt ? glf : 'rgba8'}`, w: tex.width, h: tex.height, levels: lv.length, glf, dxt };
  }
  uploadLayer(dev, slab, layer, tex, surfaceToRgba) {
    const gl = dev.gl, lv = tex.levels;
    dev.bindForUpload(gl.TEXTURE_2D_ARRAY, slab.tex);
    if (!slab.dxt) gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    for (let i = 0; i < lv.length; i++) {
      const s = lv[i];
      if (slab.dxt) {
        const data = dev.mem.bytes(s.mem, surfaceBytes(s.fmt, s.width, s.height));
        const shared = typeof SharedArrayBuffer !== 'undefined' && data.buffer instanceof SharedArrayBuffer;
        const send = (d) => gl.compressedTexSubImage3D(gl.TEXTURE_2D_ARRAY, i, 0, 0, layer, s.width, s.height, 1, slab.glf, d);
        if (shared && dev.glCtx.texUploadCopy) send(dev.copyToScratch(data, 0, data.length));
        else {
          try { send(data); }
          catch (err) { if (!shared || !(err instanceof TypeError || err instanceof RangeError)) throw err; dev.glCtx.texUploadCopy = true; send(dev.copyToScratch(data, 0, data.length)); }
        }
      } else {
        const n = s.width * s.height * 4;
        if (n <= (1 << 22) && !(dev.rgbaScratch?.length >= n)) dev.rgbaScratch = new Uint8Array(Math.min(1 << 22, Math.max(n, 2 * (dev.rgbaScratch?.length ?? 0))));
        const rgba = surfaceToRgba(dev.mem, s.fmt, s.mem, s.width, s.height, s.pitch, n <= (1 << 22) ? dev.rgbaScratch : null);
        gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, i, 0, 0, layer, s.width, s.height, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
      }
    }
    dev.ackRes?.(tex);
  }
  ensureLayer(dev, tex, surfaceToRgba) {
    const cur = this.byTex.get(tex);
    if (cur && cur.gen === this.gen && !cur.dead) {
      if (tex.texJob) { tex.settleJobs(); cur.dirty = true; }
      const mem0 = tex.levels?.[0]?.mem ?? 0;
      if (cur.dirty || cur.texGen !== (tex.gen | 0) || cur.mem0 !== mem0) {
        this.uploadLayer(dev, cur.slab, cur.layer, tex, surfaceToRgba);
        cur.dirty = false; cur.texGen = tex.gen | 0; cur.mem0 = mem0;
      }
      return cur;
    }
    if (tex.texJob) tex.settleJobs();
    const spec = this.specOf(dev, tex);
    if (!spec) return null;
    let list = this.slabsBySpec.get(spec.key);
    if (!list) this.slabsBySpec.set(spec.key, (list = []));
    let slab = list.length ? list[list.length - 1] : null;
    const slabCap = Math.min(64, this.maxLayers);
    if (!slab || slab.used >= slab.cap) {
      if (list.length >= 4) return null;
      const gl = dev.gl, arrTex = gl.createTexture();
      dev.bindForUpload(gl.TEXTURE_2D_ARRAY, arrTex);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAX_LEVEL, spec.levels - 1);
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, spec.levels, spec.glf, spec.w, spec.h, slabCap);
      // Verify S3TC 2D-array storage on first compressed slab (fallback to decoded RGBA8 if driver rejects it)
      if (spec.dxt && !this.s3tcChecked) {
        this.s3tcChecked = true;
        if (gl.getError()) {
          gl.deleteTexture(arrTex);
          this.s3tcArrayBroken = true;
          return this.ensureLayer(dev, tex, surfaceToRgba);
        }
      }
      slab = { tex: arrTex, specKey: spec.key, w: spec.w, h: spec.h, levels: spec.levels, glf: spec.glf, dxt: spec.dxt, cap: slabCap, used: 0 };
      list.push(slab);
    }
    const layer = slab.used++;
    this.uploadLayer(dev, slab, layer, tex, surfaceToRgba);
    const entry = { gen: this.gen, slab, layer, texGen: tex.gen | 0, mem0: tex.levels[0].mem, dirty: false, dead: false };
    this.byTex.set(tex, entry);
    this.byTexId.set(tex.id, entry);
    return entry;
  }
}
