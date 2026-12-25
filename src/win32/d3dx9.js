// D3DX 9 (d3dx9_24.dll ... d3dx9_43.dll): the helper library of the DirectX SDK that games ship against — math,
// texture loading from image files in memory, shader helpers, buffers and the effect framework (d3dx9-effect.js).
// One implementation answers to every numbered DLL name (the export sets differ only by additions).
import { snapClass } from '../core/snapshot.js';
import { FMT, FLOAT_FORMATS, floatFormat, surfaceBytes, surfacePitch, readShaderTokens, readFloatTexels, writeFloatTexels } from './d3d8.js';
import { fvfLayout } from '../gfx/d3d8-shaders.js';
import { defineD3DXMath } from './d3dx9-math.js';
import { parseImage, parseImageForTexture, parseImageInfo, toRgba, fromRgba, resizeRgba, resizeRgbaF, applyColorKey, isDxt, isDdsFile } from './d3dx9-image.js';
import { runJob } from './d3dx9-tex-jobs.js';
import { FILTER_POINT, encodable, levelData, fillChainFromImage, blitInto, blitKeepsRgba, sourceRgba, sourceSpan, filterChain, filledFrom } from './d3dx9-texwork.js';
import { defineEffects } from './d3dx9-effect.js';
import { assembleShader } from './d3dx9-asm.js';
import { unshared } from './strings.js';
import { resAlloc, resFree, outOfAddressSpace, OutOfAddressSpace } from './res-mem.js';

const D3D_OK = 0, D3DERR_INVALIDCALL = 0x8876086c, D3DXERR_INVALIDDATA = 0x88760b59, E_OUTOFMEMORY = 0x8007000e, E_NOTIMPL = 0x80004001;
const D3DX_DEFAULT = 0xffffffff, D3DX_DEFAULT_NONPOW2 = 0xfffffffe, D3DX_FROM_FILE = 0xfffffffd;

/**
 * @param {import('./api.js').ApiRegistry} api
 * @param {import('../core/vm.js').Vm} vm
 */
export function registerD3DX9(api, vm) {
  const mem = vm.mem, com = vm.com;
  const X = {};
  defineD3DXMath(X, mem);

  // ---------------------------------------------------------------- ID3DXBuffer
  com.interface('ID3DXBuffer', '8ba5fb08-5195-40e2-ac58-0d989c3a0102', 'IUnknown', [['GetBufferPointer', 0], ['GetBufferSize', 0]]);
  class DxBuffer {
    constructor(proc, n) { this.proc = proc; this.size = n; this.addr = resAlloc(proc, n, 'd3dx:buffer'); if (!this.addr) throw outOfAddressSpace(proc, 'ID3DXBuffer', n); }
    GetBufferPointer() { return this.addr; }
    GetBufferSize() { return this.size; }
    destroy() { resFree(this.proc, this.addr); }
  }
  for (const C of [DxBuffer]) snapClass(vm, C, { name: `d3dx9.${C.name}` }); // (snapshots: core/vm-snapshot.js)
  /** a new ID3DXBuffer holding `bytes` (Uint8Array) or `n` zero bytes */
  const newBuffer = (c, bytes, n = bytes?.length ?? 0) => { const b = new DxBuffer(c.proc, n); if (bytes) mem.writeBytes(b.addr, bytes); return com.create(c.proc, 'ID3DXBuffer', b); };
  const textBuffer = (c, s) => newBuffer(c, Uint8Array.from(s + '\0', (ch) => ch.charCodeAt(0) & 0xff));
  // (no room left in the address space: the error Windows' D3DX returns, the process goes on)
  X.D3DXCreateBuffer = [2, (c) => { if (!c.arg(1)) return D3DERR_INVALIDCALL; let b; try { b = newBuffer(c, null, c.arg(0)); } catch (e) { if (e instanceof OutOfAddressSpace) return E_OUTOFMEMORY; throw e; } mem.write32(c.arg(1), b); return D3D_OK; }];
  vm.d3dx = { newBuffer, textBuffer };

  // ---------------------------------------------------------------- calling device methods from D3DX
  /** A context for a COM method called by D3DX itself: arguments laid out on a scratch stack in guest memory. */
  const callMethod = (c, thisPtr, method, args) => {
    const impl = com.implAt(thisPtr);
    if (!impl || typeof impl[method] !== 'function') return D3DERR_INVALIDCALL;
    const scratch = c.proc.d3dxScratch ?? (c.proc.d3dxScratch = c.proc.processHeap.alloc(256));
    mem.write32(scratch, c.retAddr); mem.write32(scratch + 4, thisPtr);
    for (let i = 0; i < args.length; i++) mem.write32(scratch + 8 + 4 * i, args[i] >>> 0);
    const cc = Object.create(Object.getPrototypeOf(c)); Object.assign(cc, c); cc.sp = scratch;
    const r = impl[method](cc, com.objectAt(thisPtr));
    return r === undefined ? D3D_OK : r;
  };
  const outSlot = (c) => (c.proc.d3dxOut ??= c.proc.processHeap.alloc(16));

  // ---------------------------------------------------------------- misc
  X.D3DXGetFVFVertexSize = [1, (c) => fvfLayout(c.arg(0)).stride];
  X.D3DXGetDeclVertexSize = [2, (c) => { let size = 0; for (let p = c.arg(0); mem.read16(p) !== 0xff; p += 8) { if (mem.read16(p) !== c.arg(1)) continue; size = Math.max(size, mem.read16(p + 2) + DECLTYPE_SIZE[mem.read8(p + 4)]); } return size; }];
  X.D3DXGetDeclLength = [1, (c) => { let n = 0; for (let p = c.arg(0); mem.read16(p) !== 0xff && n < 64; p += 8) n++; return n; }];
  X.D3DXDeclaratorFromFVF = [2, (c) => { const L = fvfLayout(c.arg(0)), p = c.arg(1); let n = 0; for (const a of L.attrs) { const d = p + 8 * n++; mem.write16(d, 0); mem.write16(d + 2, a.offset); mem.write8(d + 4, a.type === 'color' ? 4 : a.comps - 1); mem.write8(d + 5, 0); const [u, i] = FVF_USAGE(a.name); mem.write8(d + 6, u); mem.write8(d + 7, i); } const e = p + 8 * n; mem.write16(e, 0xff); mem.write16(e + 2, 0); mem.write32(e + 4, 17); return D3D_OK; }];
  // shader bytecode helpers (the token stream of vs/ps 1.x-3.0)
  const shaderTokens = (p) => readShaderTokens(mem, p);
  const semantics = (p, input) => {
    const t = shaderTokens(p), ps = (t[0] >>> 16) === 0xffff, major = (t[0] >> 8) & 0xff, res = [];
    for (let i = 1; i < t.length && t[i] !== 0x0000ffff;) {
      const tok = t[i], op = tok & 0xffff;
      if (op === 0xfffe) { i += 1 + ((tok >>> 16) & 0x7fff); continue; } // comment
      const len = major >= 2 ? (tok >>> 24) & 0x0f : null;
      if (op === 0x1f) { // dcl
        const u = t[i + 1], reg = t[i + 2], rtype = ((reg >> 28) & 7) | ((reg >> 8) & 0x18);
        if ((input && rtype === (ps && major < 3 ? 3 : 1)) || (!input && rtype === 6)) res.push([u & 0x1f, (u >> 16) & 0xf]);
        i += 3; continue;
      }
      if (len !== null) { i += 1 + len; continue; }
      i++; while (i < t.length && (t[i] & 0x80000000) && t[i] !== 0x0000ffff) i++; // (1.x: parameter tokens have bit 31 set)
    }
    return res;
  };
  const getSemantics = (c, input) => { const out = c.arg(1), s = semantics(c.arg(0), input); if (out) s.forEach(([u, i], k) => { mem.write32(out + 8 * k, u); mem.write32(out + 8 * k + 4, i); }); if (c.arg(2)) mem.write32(c.arg(2), s.length); return D3D_OK; };
  X.D3DXGetShaderInputSemantics = [3, (c) => getSemantics(c, true)];
  X.D3DXGetShaderOutputSemantics = [3, (c) => getSemantics(c, false)];
  X.D3DXGetShaderVersion = [1, (c) => (c.arg(0) ? mem.read32(c.arg(0)) : 0)];
  X.D3DXGetShaderSize = [1, (c) => 4 * shaderTokens(c.arg(0)).length];
  X.D3DXGetVertexShaderProfile = [1, () => profileString(vm, 'vs_2_0')];
  X.D3DXGetPixelShaderProfile = [1, () => profileString(vm, 'ps_2_0')];

  // ---------------------------------------------------------------- textures
  /** D3DXIMAGE_INFO: Width, Height, Depth, MipLevels, Format, ResourceType, ImageFileFormat */
  const writeInfo = (p, im) => { if (!p) return; mem.write32(p, im.width); mem.write32(p + 4, im.height); mem.write32(p + 8, im.depth); mem.write32(p + 12, im.mips); mem.write32(p + 16, im.infoFmt ?? im.fmt); mem.write32(p + 20, im.kind === 'cube' ? 5 : im.kind === 'volume' ? 4 : 3); mem.write32(p + 24, im.fileFormat); };
  /** the image file at guest [a, a+n) (infoOnly: its D3DXIMAGE_INFO fields, pixels decoded only when that needs them) */
  // (information only: the file read in place — its header, or a copy when it has to be decoded. A DDS file is parsed in
  // place too: its levels are views of the guest's buffer, read before the call returns — the guest memory never moves)
  // (texture: for createFromImage, which decodes what parseImageForTexture leaves undecoded)
  const imageAt = (c, a, n, infoOnly = false, texture = false) => {
    if (!a || !n) return null;
    try { const b = mem.bytes(a, n); return infoOnly ? parseImageInfo(b, true) : (texture ? parseImageForTexture : parseImage)(isDdsFile(b) ? b : b.slice()); } catch (e) { vm.log('gfx', `d3dx: image decode failed: ${e.message}`); return null; }
  };
  X.D3DXGetImageInfoFromFileInMemory = [3, (c) => { const im = imageAt(c, c.arg(0), c.arg(1), true); if (!im) return D3DXERR_INVALIDDATA; writeInfo(c.arg(2), im); return D3D_OK; }];
  const TEXTURE_OK = new Set([FMT.A8R8G8B8, FMT.X8R8G8B8, FMT.R5G6B5, FMT.X1R5G5B5, FMT.A1R5G5B5, FMT.A4R4G4B4, FMT.A8, FMT.L8, FMT.A8L8, FMT.DXT1, FMT.DXT2, FMT.DXT3, FMT.DXT4, FMT.DXT5, FMT.V8U8, FMT.Q8W8V8U8]);
  /**
   * the texture format D3DX picks for a requested one and the file's: a format the device takes (R8G8B8 -> X8R8G8B8...);
   * `float`: it may be a floating-point one, the device offering them (2D and cube textures, not volumes) — D3DX's image
   * paths write them (fromRgba: each 8-bit channel / 255; float to float in floats)
   */
  const pickFormat = (req, file, float = false) => {
    let f = req === 0 || req === D3DX_FROM_FILE ? file : req;
    if (float && floatFormat(f)) return f;
    if (!TEXTURE_OK.has(f)) f = f === FMT.R8G8B8 || f === 33 || f === FMT.P8 ? FMT.X8R8G8B8 : f === FMT.A8B8G8R8 || f === FMT.A2B10G10R10 ? FMT.A8R8G8B8 : f === FMT.X4R4G4B4 ? FMT.A4R4G4B4 : TEXTURE_OK.has(file) ? file : FMT.A8R8G8B8;
    return f;
  };
  const fullChain = (...dims) => { let n = 1, s = Math.max(...dims); while (s > 1) { s >>= 1; n++; } return n; };
  /** write level data into a Direct3D surface / volume level of a created resource and tell the backend */
  const fillSurface = (c, s, data) => { s.rgbaCache = null; const a = s.ensureMem(c.proc, data.length >= s.bytes); mem.writeBytes(a, data.subarray(0, Math.min(data.length, s.bytes))); s.dirty = true; s.dev.gfx?.surfaceUpdated?.(s); };
  // ---- D3DX's pixel work on a texture helper (d3dx9-tex-jobs.js, docs/api-layer.md "D3DX texture jobs")
  /** the texture helpers, when they take D3DX's pixel work (?dbg=ORTHROS_TEX_ASYNC=0: never) */
  const texJobs = () => { const j = vm.host?.texJobs; return j && !j.broken && globalThis.ORTHROS_TEX_ASYNC !== 0 ? j : null; };
  /** a texture level a job may write: no render target, no depth surface */
  const jobLevel = (s) => !!s.owner && !(s.usage & 3);
  /** a level as a job sees it */
  const levelInfo = (s) => ({ mem: s._mem, bytes: s.bytes, fmt: s.fmt, width: s.width, height: s.height, pitch: s.pitch });
  /** the memory of a level a job writes, as ensureMem — without waiting for a job of the texture's that only reads it */
  const jobMem = (c, s) => { s.dev.gfx?.beforeWrite?.(s); if (!s._mem) s.ensureMem(c.proc); };
  /** a written level, as fillSurface leaves it (its bytes to come) */
  const markFilled = (s) => { s.rgbaCache = null; s.dirty = true; s.dev.gfx?.surfaceUpdated?.(s); };
  /** hand a job to the texture's helper: the levels it reads or writes wait for it (Surface.mem), the texture too */
  const handOut = (J, owner, levels, job) => { const f = J.submit(J.helperOf(owner.id), job, mem); for (const l of levels) { l.texJob = f; l.disarm?.(); } owner.texJob = f; if (globalThis.ORTHROS_TEX_WAIT) J.wait(f); if (globalThis.ORTHROS_TEX_VERIFY) verifyJob(J, f, job); return f; };
  // (debugging, ORTHROS_TEX_VERIFY=1: each job waited for, run again here, the bytes compared — not for a blit into a part of a level, which reads what it wrote)
  const verifyJob = (J, f, job) => {
    J.wait(f);
    if (job.kind === 'blit' && !(job.dr.l === 0 && job.dr.t === 0 && job.dr.r === job.dst.width && job.dr.b === job.dst.height)) return;
    const outs = job.kind === 'blit' ? [job.dst] : job.levels, got = outs.map((l) => (l.mem ? mem.bytes(l.mem, l.bytes).slice() : null));
    runJob(mem, job);
    outs.forEach((l, i) => { if (!l.mem) return; const b = mem.bytes(l.mem, l.bytes); let k = 0; while (k < b.length && b[k] === got[i][k]) k++; if (k < b.length && (vm.texVerifyLogs = (vm.texVerifyLogs ?? 0) + 1) <= 20) vm.log('warn', `d3dx texture job ${job.kind} level ${i} fmt ${l.fmt} ${l.width}x${l.height}: helper's bytes differ at ${k} (${got[i][k]} vs ${b[k]}; helper's nonzero ${got[i].some((v) => v !== 0)})`); });
  }; // (ORTHROS_TEX_WAIT=1, debugging: each job waited for at once)
  /** an image's bytes a job takes: a copy when they are guest memory (a DDS file parsed in place) */
  const ownBytes = (b) => (b.buffer instanceof SharedArrayBuffer || b.buffer === mem.buffer ? b.slice() : b);
  const fillVolume = (c, t, i, data) => { const l = t.levels[i]; const a = l.ensureMem(c.proc); mem.writeBytes(a, data.subarray(0, Math.min(data.length, l.bytes))); l.updated(); };
  /** a volume level's contents as RGBA8, slice after slice */
  const volumeRgba = (l) => { const n = l.width * l.height * 4, out = new Uint8Array(n * l.depth); for (let z = 0; z < l.depth; z++) out.set(toRgba(l.fmt, mem.bytes(l.mem + z * l.slice, l.slice), l.width, l.height), z * n); return out; };
  /**
   * RGBA8 volume w x h x d resized to nw x nh x nd: each texel the mean of the source box it covers (a 2 x 2 x 2 box
   * for a mip level, fewer along an axis already at 1), or its first texel with `point`
   */
  const resizeVolumeRgba = (src, w, h, d, nw, nh, nd, point) => {
    const out = new Uint8Array(nw * nh * nd * 4);
    for (let z = 0; z < nd; z++) {
      const z0 = Math.floor(z * d / nd), z1 = point ? z0 + 1 : Math.max(z0 + 1, Math.floor((z + 1) * d / nd));
      for (let y = 0; y < nh; y++) {
        const y0 = Math.floor(y * h / nh), y1 = point ? y0 + 1 : Math.max(y0 + 1, Math.floor((y + 1) * h / nh));
        for (let x = 0; x < nw; x++) {
          const x0 = Math.floor(x * w / nw), x1 = point ? x0 + 1 : Math.max(x0 + 1, Math.floor((x + 1) * w / nw));
          let r = 0, g = 0, b = 0, a = 0, n = 0;
          for (let zz = z0; zz < z1; zz++) for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { const i = ((zz * h + yy) * w + xx) * 4; r += src[i]; g += src[i + 1]; b += src[i + 2]; a += src[i + 3]; n++; }
          const o = ((z * nh + y) * nw + x) * 4;
          out[o] = (r + (n >> 1)) / n; out[o + 1] = (g + (n >> 1)) / n; out[o + 2] = (b + (n >> 1)) / n; out[o + 3] = (a + (n >> 1)) / n;
        }
      }
    }
    return out;
  };
  /** RGBA8 volume data encoded slice by slice into `fmt` (null when the format has no encoder) */
  const encodeVolume = (fmt, rgba, w, h, d) => {
    const n = w * h * 4, sb = surfaceBytes(fmt, w, h), out = new Uint8Array(sb * d);
    for (let z = 0; z < d; z++) { const e = fromRgba(fmt, rgba.subarray(z * n, (z + 1) * n), w, h); if (!e) return null; out.set(e.subarray(0, sb), z * sb); }
    return out;
  };

  /**
   * Create a texture of kind 'tex' | 'cube' | 'volume' from an image in memory (the ...FromFileInMemoryEx family).
   * dims: requested width/height/depth (D3DX_DEFAULT...), levels, usage, fmt, pool, filter, mipFilter, colorKey.
   */
  const createFromImage = (c, kind, dev, im, o) => {
    const fileW = im.width, fileH = im.height, fileD = im.depth;
    const pick = (v, file) => (v === 0 || v === D3DX_DEFAULT || v === D3DX_DEFAULT_NONPOW2 || v === D3DX_FROM_FILE ? file : v);
    const w = pick(o.w, fileW), h = kind === 'cube' ? w : pick(o.h, fileH), d = kind === 'volume' ? pick(o.d, fileD) : 1;
    const levels = o.levels === D3DX_FROM_FILE ? im.mips : o.levels === 0 || o.levels === D3DX_DEFAULT ? fullChain(w, h, d) : Math.min(o.levels, fullChain(w, h, d));
    let fmt = pickFormat(o.fmt, im.fmt, kind !== 'volume');
    const pp = outSlot(c);
    let r;
    if (kind === 'tex') r = callMethod(c, dev, 'CreateTexture', [w, h, levels, o.usage, fmt, o.pool, pp, 0]);
    else if (kind === 'cube') r = callMethod(c, dev, 'CreateCubeTexture', [w, levels, o.usage, fmt, o.pool, pp, 0]);
    else r = callMethod(c, dev, 'CreateVolumeTexture', [w, h, d, levels, o.usage, fmt, o.pool, pp, 0]);
    if (r) return [r, 0];
    const ptr = mem.read32(pp), t = com.implAt(ptr);
    const faces = kind === 'cube' ? 6 : 1, o2 = { filter: o.filter, mipFilter: o.mipFilter, colorKey: o.colorKey }, tp = profOn() ? performance.now() : 0;
    const J = kind === 'tex' ? texJobs() : null;
    if (J && encodable(fmt)) { // (every level written: allocated and marked now, their bytes from the helper)
      const lv = t.levels;
      for (const l of lv) jobMem(c, l);
      const im0 = im.jpeg ? { jpeg: im.jpeg } : { width: im.width, height: im.height, depth: im.depth, mips: im.mips, fmt: im.fmt, images: [im.images[0].slice(0, im.mips).map(ownBytes)] };
      handOut(J, t, lv, { kind: 'image', im: im0, fmt, levels: lv.map(levelInfo), w, h, o: o2 });
      for (const l of lv) markFilled(l);
      if (tp) prof(`CreateTexture levels handed out fmt ${im.fmt} -> ${fmt}`, tp);
      return [D3D_OK, ptr];
    }
    if (im.jpeg) im = parseImage(im.jpeg); // (no helper took it: decoded here)
    for (let f = 0; f < faces; f++) {
      const srcFace = Math.min(f, im.images.length - 1);
      if (kind !== 'volume') { const lv = kind === 'cube' ? t.faces[f] : t.levels; fillChainFromImage(mem, im, srcFace, fmt, lv, w, h, o2, (i, data) => fillSurface(c, lv[i], data)); continue; }
      for (let i = 0; i < t.levels.length; i++) {
        const lw = Math.max(1, w >> i), lh = Math.max(1, h >> i), ld = Math.max(1, d >> i);
        const data = levelData(im, srcFace, Math.min(i, im.mips - 1), fmt, lw, lh, ld, o.filter, o.colorKey);
        if (data) fillVolume(c, t, i, data);
      }
    }
    if (tp) prof(`CreateTexture levels fmt ${im.fmt} -> ${fmt}`, tp);
    return [D3D_OK, ptr];
  };
  const fromMemoryEx = (kind) => (c) => {
    // tex: (dev, src, size, w, h, levels, usage, fmt, pool, filter, mipFilter, key, info, palette, pp)
    // cube: (dev, src, size, size, levels, usage, fmt, pool, filter, mipFilter, key, info, palette, pp)
    // volume: (dev, src, size, w, h, d, levels, usage, fmt, pool, filter, mipFilter, key, info, palette, pp)
    const a = (i) => c.arg(i);
    const tp = profOn() ? performance.now() : 0;
    const im = imageAt(c, a(1), a(2), false, true);
    if (tp && im) prof(`CreateTexture parse file format ${im.fileFormat} fmt ${im.fmt}`, tp);
    const outIdx = kind === 'tex' ? 14 : kind === 'cube' ? 13 : 15;
    if (!im) { if (a(outIdx)) mem.write32(a(outIdx), 0); vm.log('gfx', `d3dx: ${kind} from memory: not a supported image (${a(2)} bytes)`); return D3DXERR_INVALIDDATA; }
    const o = kind === 'tex' ? { w: a(3), h: a(4), levels: a(5), usage: a(6), fmt: a(7), pool: a(8), filter: a(9), mipFilter: a(10), colorKey: a(11), info: a(12) }
      : kind === 'cube' ? { w: a(3), h: a(3), levels: a(4), usage: a(5), fmt: a(6), pool: a(7), filter: a(8), mipFilter: a(9), colorKey: a(10), info: a(11) }
        : { w: a(3), h: a(4), d: a(5), levels: a(6), usage: a(7), fmt: a(8), pool: a(9), filter: a(10), mipFilter: a(11), colorKey: a(12), info: a(13) };
    writeInfo(o.info, im);
    const [r, ptr] = createFromImage(c, kind, a(0), im, o);
    if (a(outIdx)) mem.write32(a(outIdx), ptr);
    return r;
  };
  X.D3DXCreateTextureFromFileInMemoryEx = [15, fromMemoryEx('tex')];
  X.D3DXCreateCubeTextureFromFileInMemoryEx = [14, fromMemoryEx('cube')];
  X.D3DXCreateVolumeTextureFromFileInMemoryEx = [16, fromMemoryEx('volume')];
  X.D3DXCreateTextureFromFileInMemory = [4, (c) => { const im = imageAt(c, c.arg(1), c.arg(2), false, true); if (!im) return D3DXERR_INVALIDDATA; const [r, ptr] = createFromImage(c, 'tex', c.arg(0), im, { w: D3DX_DEFAULT, h: D3DX_DEFAULT, levels: D3DX_DEFAULT, usage: 0, fmt: 0, pool: 1, filter: 5, mipFilter: 5, colorKey: 0 }); if (c.arg(3)) mem.write32(c.arg(3), ptr); return r; }];
  X.D3DXCreateCubeTextureFromFileInMemory = [4, (c) => { const im = imageAt(c, c.arg(1), c.arg(2), false, true); if (!im) return D3DXERR_INVALIDDATA; const [r, ptr] = createFromImage(c, 'cube', c.arg(0), im, { w: D3DX_DEFAULT, h: D3DX_DEFAULT, levels: D3DX_DEFAULT, usage: 0, fmt: 0, pool: 1, filter: 5, mipFilter: 5, colorKey: 0 }); if (c.arg(3)) mem.write32(c.arg(3), ptr); return r; }];
  X.D3DXCreateVolumeTextureFromFileInMemory = [4, (c) => { const im = imageAt(c, c.arg(1), c.arg(2), false, true); if (!im) return D3DXERR_INVALIDDATA; const [r, ptr] = createFromImage(c, 'volume', c.arg(0), im, { w: D3DX_DEFAULT, h: D3DX_DEFAULT, d: D3DX_DEFAULT, levels: D3DX_DEFAULT, usage: 0, fmt: 0, pool: 1, filter: 5, mipFilter: 5, colorKey: 0 }); if (c.arg(3)) mem.write32(c.arg(3), ptr); return r; }];
  // from files: read through the VFS, then as from memory
  const readFile = (c, name) => { const st = vm.vfs.stat(c.proc.path(name)); if (!st || st.isDir) return null; const f = vm.vfs.open(c.proc.path(name)); return f ? f.read(0, st.size) : null; };
  const fromFile = (kind, wide, ex) => (c) => {
    const name = wide ? c.wstr(1) : c.str(1), data = name ? readFile(c, name) : null;
    if (!data) { vm.log('gfx', `d3dx: texture file ${name} not found`); return D3DXERR_INVALIDDATA; }
    const im = parseImage(data); if (!im) return D3DXERR_INVALIDDATA;
    const a = (i) => c.arg(i);
    const o = !ex ? { w: D3DX_DEFAULT, h: D3DX_DEFAULT, d: D3DX_DEFAULT, levels: D3DX_DEFAULT, usage: 0, fmt: 0, pool: 1, filter: 5, mipFilter: 5, colorKey: 0 }
      : kind === 'tex' ? { w: a(2), h: a(3), levels: a(4), usage: a(5), fmt: a(6), pool: a(7), filter: a(8), mipFilter: a(9), colorKey: a(10), info: a(11) }
        : kind === 'cube' ? { w: a(2), h: a(2), levels: a(3), usage: a(4), fmt: a(5), pool: a(6), filter: a(7), mipFilter: a(8), colorKey: a(9), info: a(10) }
          : { w: a(2), h: a(3), d: a(4), levels: a(5), usage: a(6), fmt: a(7), pool: a(8), filter: a(9), mipFilter: a(10), colorKey: a(11), info: a(12) };
    writeInfo(o.info, im);
    const [r, ptr] = createFromImage(c, kind, a(0), im, o);
    const outIdx = !ex ? 2 : kind === 'tex' ? 13 : kind === 'cube' ? 12 : 14;
    if (a(outIdx)) mem.write32(a(outIdx), ptr);
    return r;
  };
  for (const [sfx, wide] of [['A', false], ['W', true]]) {
    X['D3DXCreateTextureFromFile' + sfx] = [3, fromFile('tex', wide, false)];
    X['D3DXCreateTextureFromFileEx' + sfx] = [14, fromFile('tex', wide, true)];
    X['D3DXCreateCubeTextureFromFile' + sfx] = [3, fromFile('cube', wide, false)];
    X['D3DXCreateCubeTextureFromFileEx' + sfx] = [13, fromFile('cube', wide, true)];
    X['D3DXCreateVolumeTextureFromFile' + sfx] = [3, fromFile('volume', wide, false)];
    X['D3DXCreateVolumeTextureFromFileEx' + sfx] = [15, fromFile('volume', wide, true)];
    X['D3DXGetImageInfoFromFile' + sfx] = [2, (c) => { const n = wide ? c.wstr(0) : c.str(0), d = n ? readFile(c, n) : null, im = d ? parseImageInfo(d) : null; if (!im) return D3DXERR_INVALIDDATA; writeInfo(c.arg(1), im); return D3D_OK; }];
  }
  // plain creation with D3DX's defaults and checks
  const checkReq = (c, kind) => { // (dev, *w, *h, [*d], *levels, usage, *fmt, pool)
    const a = (i) => c.arg(i), off = kind === 'volume' ? 1 : 0;
    const pw = a(1), ph = kind === 'cube' ? 0 : a(2), pd = kind === 'volume' ? a(3) : 0, pl = a(kind === 'cube' ? 2 : 3 + off), pf = a(kind === 'cube' ? 4 : 5 + off);
    let w = pw ? mem.read32(pw) : 256, h = ph ? mem.read32(ph) : w, d = pd ? mem.read32(pd) : 1;
    if (w === 0 || w === D3DX_DEFAULT) w = 256; if (h === 0 || h === D3DX_DEFAULT) h = w; if (d === 0 || d === D3DX_DEFAULT) d = 1;
    const max = fullChain(w, h, d);
    let l = pl ? mem.read32(pl) : 0; l = l === 0 || l === D3DX_DEFAULT ? max : Math.min(l, max);
    let f = pf ? mem.read32(pf) : FMT.A8R8G8B8; f = pickFormat(f === 0 || f === D3DX_DEFAULT ? FMT.A8R8G8B8 : f, FMT.A8R8G8B8, kind !== 'volume');
    if (pw) mem.write32(pw, w); if (ph) mem.write32(ph, h); if (pd) mem.write32(pd, d); if (pl) mem.write32(pl, l); if (pf) mem.write32(pf, f);
    return { w, h, d, l, f };
  };
  X.D3DXCheckTextureRequirements = [7, (c) => { checkReq(c, 'tex'); return D3D_OK; }];
  X.D3DXCheckCubeTextureRequirements = [6, (c) => { checkReq(c, 'cube'); return D3D_OK; }];
  X.D3DXCheckVolumeTextureRequirements = [8, (c) => { checkReq(c, 'volume'); return D3D_OK; }];
  const norm = (v, dflt) => (v === 0 || v === D3DX_DEFAULT ? dflt : v);
  X.D3DXCreateTexture = [8, (c) => { const a = (i) => c.arg(i), w = norm(a(1), 256), h = norm(a(2), w), l = a(3) === D3DX_DEFAULT ? 0 : a(3); const r = callMethod(c, a(0), 'CreateTexture', [w, h, l, a(4), pickFormat(norm(a(5), FMT.A8R8G8B8), FMT.A8R8G8B8, true), a(6), a(7), 0]); return r; }];
  X.D3DXCreateCubeTexture = [7, (c) => { const a = (i) => c.arg(i), l = a(2) === D3DX_DEFAULT ? 0 : a(2); return callMethod(c, a(0), 'CreateCubeTexture', [norm(a(1), 256), l, a(3), pickFormat(norm(a(4), FMT.A8R8G8B8), FMT.A8R8G8B8, true), a(5), a(6), 0]); }];
  X.D3DXCreateVolumeTexture = [9, (c) => { const a = (i) => c.arg(i), l = a(4) === D3DX_DEFAULT ? 0 : a(4); return callMethod(c, a(0), 'CreateVolumeTexture', [norm(a(1), 256), norm(a(2), 256), norm(a(3), 1), l, a(5), pickFormat(norm(a(6), FMT.A8R8G8B8), FMT.A8R8G8B8), a(7), a(8), 0]); }];

  // surfaces / volumes: loading into existing resources
  const surfaceOf = (ptr) => com.implAt(ptr);
  /** (diagnostics, harness --api-times: time of D3DX image work by kind of operation, reported at phase marks) */
  const prof = (key, t0) => { const m = vm.d3dxProf ?? (vm.d3dxProf = new Map()), e = m.get(key) ?? { n: 0, ms: 0 }; e.n++; e.ms += performance.now() - t0; m.set(key, e); };
  const profOn = () => !!vm.apiTimes;
  const rectOf = (p, w, h) => (p ? { l: mem.readS32(p), t: mem.readS32(p + 4), r: mem.readS32(p + 8), b: mem.readS32(p + 12) } : { l: 0, t: 0, r: w, b: h });
  /**
   * RGBA8 pixels (rw x rh) into `dst` at rectangle dr (resized to it), converted to its format (d3dx9-texwork.js
   * blitInto) — by a texture helper for a texture level (`src`: the pixels' source for the job, { rgba } or a copy of the
   * guest bytes sourceRgba reads), else here (`rgba`: the pixels, or null to read them from `src` here)
   */
  const blitRgba = (c, dst, dr, rgba, rw, rh, filter, colorKey, src = null) => {
    const dw = dr.r - dr.l, dh = dr.b - dr.t;
    if (dw <= 0 || dh <= 0) return D3DERR_INVALIDCALL;
    const tp = profOn() ? performance.now() : 0, pk = tp ? `blit ${dw}x${dh} into fmt ${dst.fmt} ${dst.width}x${dst.height}` : '';
    const J = jobLevel(dst) ? texJobs() : null;
    if (J && encodable(dst.fmt)) {
      jobMem(c, dst);
      const keep = blitKeepsRgba(dst, dr) ? new Uint8Array(new SharedArrayBuffer(dst.width * dst.height * 4)) : null;
      handOut(J, dst.owner, [dst], { kind: 'blit', dst: levelInfo(dst), dr, src: src ?? { rgba, sw: rw, sh: rh }, filter, colorKey, keep });
      markFilled(dst);
      if (keep) rememberRgba(dst, keep); // (filled by the job: read after its fence, Surface.mem)
      if (tp) prof(pk + ' (handed out)', tp);
      return D3D_OK;
    }
    if (!rgba) rgba = sourceRgba({ bytes: (a, n) => src.bytes.subarray(a, a + n) }, src.fmt, -src.start, src.sr, src.pitch, src.sw, src.sh);
    dst.ensureMem(c.proc);
    const r = blitInto(mem, dst, dr, rgba, rw, rh, filter, colorKey);
    if (!r) { vm.log('gfx', `d3dx: surface format ${dst.fmt} not writable`); return D3DERR_INVALIDCALL; }
    markFilled(dst);
    if (r.rgba) rememberRgba(dst, r.rgba); // (D3DXFilterTexture, typically next, builds the mips from it)
    if (tp) prof(pk, tp);
    return D3D_OK;
  };
  /**
   * The RGBA a block-compressed surface was just encoded from, for the few surfaces loaded last: the mip levels
   * D3DXFilterTexture builds right after start from it instead of decoding the compressed level. Any other write
   * to the surface (fillSurface, a lock) drops it.
   */
  // snapshot: cache (decoded surfaces)
  const recentRgba = [];
  // (a snapshot, after the jobs are done: the RGBA a job kept, in shared memory, copied into the heap — snapshots refuse shared buffers)
  vm.d3dx.unshareRgba = () => { for (const s of recentRgba) if (s.rgbaCache?.buffer instanceof SharedArrayBuffer) s.rgbaCache = s.rgbaCache.slice(); };
  const rememberRgba = (s, rgba) => { s.rgbaCache = rgba; recentRgba.push(s); if (recentRgba.length > 4) { const old = recentRgba.shift(); if (!recentRgba.includes(old)) old.rgbaCache = null; } };
  /**
   * A float format's texels (RGBA floats `f32`, sw x sh) into the rectangle dr of a float surface: converted in floats, as
   * D3DX converts between float formats (through RGBA8 their values would be clamped to [0, 1] and quantized), resized
   * by a box filter (point: D3DX_FILTER_POINT / NONE).
   */
  const blitFloat = (c, dst, dr, f32, sw, sh, filter) => {
    const dw = dr.r - dr.l, dh = dr.b - dr.t; if (dw <= 0 || dh <= 0) return D3DERR_INVALIDCALL;
    const px = resizeRgbaF(f32, sw, sh, dw, dh, (filter & 0xff) === FILTER_POINT || (filter & 0xff) === 1);
    writeFloatTexels(mem.u8, dst.ensureMem(c.proc) + dr.t * dst.pitch + dr.l * surfacePitch(dst.fmt, 1), dw, dh, dst.pitch, dst.fmt, px);
    markFilled(dst);
    return D3D_OK;
  };
  X.D3DXLoadSurfaceFromFileInMemory = [9, (c) => { // (dst, dstPal, dstRect, src, size, srcRect, filter, key, info)
    const dst = surfaceOf(c.arg(0)), im = imageAt(c, c.arg(3), c.arg(4));
    if (!dst || !im) return im ? D3DERR_INVALIDCALL : D3DXERR_INVALIDDATA;
    writeInfo(c.arg(8), im);
    const sr = rectOf(c.arg(5), im.width, im.height), full = toRgba(im.fmt, im.images[0][0], im.width, im.height);
    const sw = sr.r - sr.l, sh = sr.b - sr.t, sub = new Uint8Array(sw * sh * 4);
    for (let y = 0; y < sh; y++) sub.set(full.subarray(((sr.t + y) * im.width + sr.l) * 4, ((sr.t + y) * im.width + sr.r) * 4), y * sw * 4);
    return blitRgba(c, dst, rectOf(c.arg(2), dst.width, dst.height), sub, sw, sh, c.arg(6), c.arg(7));
  }];
  // snapshot: diagnostics
  let loadLogs = 0; // (--log d3dx: the first calls described)
  X.D3DXLoadSurfaceFromMemory = [10, (c) => { // (dst, dstPal, dstRect, src, srcFmt, srcPitch, srcPal, srcRect, filter, key)
    const dst = surfaceOf(c.arg(0)); if (!dst || !c.arg(7)) return D3DERR_INVALIDCALL;
    const fmt = c.arg(4), pitch = c.arg(5), sr = rectOf(c.arg(7), 0, 0), sw = sr.r - sr.l, sh = sr.b - sr.t;
    if (sw <= 0 || sh <= 0) return D3DERR_INVALIDCALL;
    if (vm.logKinds?.has('d3dx') && (loadLogs = (loadLogs ?? 0) + 1) <= 64) { const d = rectOf(c.arg(2), dst.width, dst.height); vm.log('d3dx', `D3DXLoadSurfaceFromMemory fmt ${fmt} [${sr.l},${sr.t},${sr.r},${sr.b}] pitch ${pitch} -> fmt ${dst.fmt} ${dst.width}x${dst.height} [${d.l},${d.t},${d.r},${d.b}] filter 0x${(c.arg(8) >>> 0).toString(16)} key 0x${(c.arg(9) >>> 0).toString(16)}`); }
    // (same format and size, no key: a straight copy of rows — of 4x4 blocks for compressed formats — keeps the data as is)
    const dr = rectOf(c.arg(2), dst.width, dst.height);
    if (fmt === dst.fmt && !c.arg(9) && dr.r - dr.l === sw && dr.b - dr.t === sh) {
      const base = dst.ensureMem(c.proc), dxt = isDxt(fmt), blk = dxt ? 4 : 1, unit = dxt ? (fmt === FMT.DXT1 ? 8 : 16) : surfacePitch(fmt, 1);
      const rows = Math.ceil(sh / blk), rowBytes = Math.ceil(sw / blk) * unit; dst.rgbaCache = null;
      for (let y = 0; y < rows; y++) mem.copy(base + ((dr.t / blk | 0) + y) * dst.pitch + (dr.l / blk | 0) * unit, c.arg(3) + ((sr.t / blk | 0) + y) * pitch + (sr.l / blk | 0) * unit, rowBytes);
      dst.dirty = true; dst.dev.gfx?.surfaceUpdated?.(dst); return D3D_OK;
    }
    // (float to float: in floats)
    if (FLOAT_FORMATS.has(fmt) && FLOAT_FORMATS.has(dst.fmt) && !c.arg(9)) return blitFloat(c, dst, dr, readFloatTexels(mem.u8, c.arg(3) + sr.t * pitch + sr.l * surfacePitch(fmt, 1), sw, sh, pitch, fmt), sw, sh, c.arg(8));
    // (by a texture helper: the source's bytes copied — the guest may reuse its buffer at once —, decoded where the job runs)
    if (jobLevel(dst) && texJobs() && encodable(dst.fmt)) { const [start, n] = sourceSpan(fmt, sr, pitch, sw, sh); return blitRgba(c, dst, dr, null, sw, sh, c.arg(8), c.arg(9), { fmt, bytes: mem.bytes(c.arg(3) + start, n).slice(), start, pitch, sr, sw, sh }); }
    const tp = profOn() ? performance.now() : 0;
    const rgba = sourceRgba(mem, fmt, c.arg(3), sr, pitch, sw, sh);
    if (tp) prof(`LoadSurfaceFromMemory source fmt ${fmt} ${sw}x${sh}`, tp);
    return blitRgba(c, dst, dr, rgba, sw, sh, c.arg(8), c.arg(9));
  }];
  X.D3DXLoadSurfaceFromSurface = [8, (c) => { // (dst, dstPal, dstRect, src, srcPal, srcRect, filter, key)
    const dst = surfaceOf(c.arg(0)), src = surfaceOf(c.arg(3)); if (!dst || !src) return D3DERR_INVALIDCALL;
    if (src.usage & 1 && src.dev?.gfx?.readbackSurface) src.dev.gfx.readbackSurface(src); // (a render target: its GPU contents)
    if (FLOAT_FORMATS.has(src.fmt) && FLOAT_FORMATS.has(dst.fmt) && !c.arg(7)) { // (float to float: in floats)
      const sr = rectOf(c.arg(5), src.width, src.height), sw = sr.r - sr.l, sh = sr.b - sr.t; if (sw <= 0 || sh <= 0) return D3DERR_INVALIDCALL;
      return blitFloat(c, dst, rectOf(c.arg(2), dst.width, dst.height), readFloatTexels(mem.u8, src.ensureMem(c.proc) + sr.t * src.pitch + sr.l * surfacePitch(src.fmt, 1), sw, sh, src.pitch, src.fmt), sw, sh, c.arg(6));
    }
    const full = toRgba(src.fmt, mem.bytes(src.ensureMem(c.proc), src.bytes), src.width, src.height), sr = rectOf(c.arg(5), src.width, src.height);
    const sw = sr.r - sr.l, sh = sr.b - sr.t, sub = new Uint8Array(sw * sh * 4);
    for (let y = 0; y < sh; y++) sub.set(full.subarray(((sr.t + y) * src.width + sr.l) * 4, ((sr.t + y) * src.width + sr.r) * 4), y * sw * 4);
    return blitRgba(c, dst, rectOf(c.arg(2), dst.width, dst.height), sub, sw, sh, c.arg(6), c.arg(7));
  }];
  /** the Volume (IDirect3DVolume8 / 9 level) at a guest pointer, or null */
  const volumeOf = (ptr) => { const v = com.implAt(ptr); return v && v.depth !== undefined && v.owner && v.slice !== undefined ? v : null; };
  /** a D3DBOX { Left, Top, Right, Bottom, Front, Back } at `p`, clamped to w x h x d (null pointer: the whole volume) */
  const boxAt = (p, w, h, d) => { if (!p) return { l: 0, t: 0, r: w, b: h, f: 0, k: d }; const v = [0, 1, 2, 3, 4, 5].map((i) => mem.read32(p + 4 * i)); return { l: Math.min(v[0], w), t: Math.min(v[1], h), r: Math.min(v[2], w), b: Math.min(v[3], h), f: Math.min(v[4], d), k: Math.min(v[5], d) }; };
  /** RGBA8 of a box of volume data in `fmt` (rows `rowPitch`, slices `slicePitch` apart) read by `bytesAt(offset, n)` */
  const boxRgba = (fmt, bytesAt, rowPitch, slicePitch, bx, colorKey) => {
    const sw = bx.r - bx.l, sh = bx.b - bx.t, sd = bx.k - bx.f, dxt = isDxt(fmt), rows = dxt ? (sh + 3) >> 2 : sh, rowBytes = surfacePitch(fmt, sw), n = sw * sh * 4, out = new Uint8Array(n * sd);
    for (let z = 0; z < sd; z++) {
      const slice = new Uint8Array(rowBytes * rows), base = (bx.f + z) * slicePitch + (dxt ? (bx.t >> 2) * rowPitch + (bx.l >> 2) * (fmt === FMT.DXT1 ? 8 : 16) : bx.t * rowPitch + bx.l * (surfacePitch(fmt, 1)));
      for (let y = 0; y < rows; y++) slice.set(bytesAt(base + y * rowPitch, rowBytes), y * rowBytes);
      let px = toRgba(fmt, slice, sw, sh); if (colorKey) px = applyColorKey(px.slice(), colorKey);
      out.set(px, z * n);
    }
    return out;
  };
  /**
   * RGBA8 volume data (sw x sh x sd) into a box of a volume level: resized to the box (box or point filter), encoded in the
   * level's format slice by slice and written at the box's place; the level marked updated. DXT: a box on 4 x 4 blocks.
   */
  const writeVolumeBox = (c, v, bx, rgba, sw, sh, sd, filter) => {
    const bw = bx.r - bx.l, bh = bx.b - bx.t, bd = bx.k - bx.f;
    if (bw <= 0 || bh <= 0 || bd <= 0) return D3DERR_INVALIDCALL;
    const dxt = isDxt(v.fmt);
    if (dxt && ((bx.l | bx.t) & 3 || (bw & 3 && bx.r !== v.width) || (bh & 3 && bx.b !== v.height))) return D3DERR_INVALIDCALL;
    const sized = sw === bw && sh === bh && sd === bd ? rgba : resizeVolumeRgba(rgba, sw, sh, sd, bw, bh, bd, (filter & 0xff) === FILTER_POINT);
    const enc = encodeVolume(v.fmt, sized, bw, bh, bd); if (!enc) return D3DERR_INVALIDCALL;
    const base = v.ensureMem(c.proc), rows = dxt ? (bh + 3) >> 2 : bh, rowBytes = surfacePitch(v.fmt, bw), sliceBytes = surfaceBytes(v.fmt, bw, bh);
    const col = dxt ? (bx.l >> 2) * (v.fmt === FMT.DXT1 ? 8 : 16) : bx.l * surfacePitch(v.fmt, 1), row0 = dxt ? bx.t >> 2 : bx.t;
    for (let z = 0; z < bd; z++) for (let y = 0; y < rows; y++) mem.writeBytes(base + (bx.f + z) * v.slice + (row0 + y) * v.pitch + col, enc.subarray(z * sliceBytes + y * rowBytes, z * sliceBytes + (y + 1) * rowBytes));
    v.updated();
    return D3D_OK;
  };
  X.D3DXLoadVolumeFromFileInMemory = [9, (c) => { // (dstVolume, pal, dstBox, src, size, srcBox, filter, key, info)
    const v = volumeOf(c.arg(0)); if (!v) return D3DERR_INVALIDCALL;
    const im = imageAt(c, c.arg(3), c.arg(4)); if (!im) return D3DXERR_INVALIDDATA;
    writeInfo(c.arg(8), im);
    const db = boxAt(c.arg(2), v.width, v.height, v.depth), sbx = boxAt(c.arg(5), im.width, im.height, im.depth);
    // (an empty or inverted source box: refused, as D3DXLoadVolumeFromMemory does)
    const sw = sbx.r - sbx.l, sh = sbx.b - sbx.t, sd = sbx.k - sbx.f; if (sw <= 0 || sh <= 0 || sd <= 0) return D3DERR_INVALIDCALL;
    // (the whole file into the whole level: its first level as is when the formats and sizes agree, else converted)
    if (!c.arg(2) && !c.arg(5)) {
      const data = levelData(im, 0, 0, v.fmt, v.width, v.height, v.depth, c.arg(6), c.arg(7));
      if (data) { mem.writeBytes(v.ensureMem(c.proc), data.subarray(0, Math.min(data.length, v.bytes))); v.updated(); return D3D_OK; }
    }
    // (a box of the file into a box of the level, e.g. one 2D image per slice of a volume)
    const src = im.images[0][0], rowPitch = surfacePitch(im.fmt, im.width), slicePitch = surfaceBytes(im.fmt, im.width, im.height);
    const rgba = boxRgba(im.fmt, (o, n) => src.subarray(o, o + n), rowPitch, slicePitch, sbx, c.arg(7));
    const r = writeVolumeBox(c, v, db, rgba, sw, sh, sd, c.arg(6));
    if (r) vm.log('gfx', `d3dx: D3DXLoadVolumeFromFileInMemory: format ${im.fmt} into format ${v.fmt} box ${JSON.stringify(db)} -> 0x${(r >>> 0).toString(16)}`);
    return r;
  }];
  X.D3DXLoadVolumeFromMemory = [11, (c) => { // (dstVolume, dstPal, dstBox, src, srcFmt, srcRowPitch, srcSlicePitch, srcPal, srcBox, filter, key)
    const v = volumeOf(c.arg(0)), sb = c.arg(8), src = c.arg(3); if (!v || !src || !sb) return D3DERR_INVALIDCALL;
    const sbx = boxAt(sb, 0x7fffffff, 0x7fffffff, 0x7fffffff), sw = sbx.r - sbx.l, sh = sbx.b - sbx.t, sd = sbx.k - sbx.f; if (sw <= 0 || sh <= 0 || sd <= 0) return D3DERR_INVALIDCALL;
    const rgba = boxRgba(c.arg(4), (o, n) => mem.bytes(src + o, n), c.arg(5), c.arg(6), sbx, c.arg(10));
    return writeVolumeBox(c, v, boxAt(c.arg(2), v.width, v.height, v.depth), rgba, sw, sh, sd, c.arg(9));
  }];
  X.D3DXFilterTexture = [4, (c) => { // (texture, palette, srcLevel, filter): levels below srcLevel regenerated
    const t = com.implAt(c.arg(0)); if (!t) return D3DERR_INVALIDCALL;
    const src = c.arg(2) === D3DX_DEFAULT ? 0 : c.arg(2), point = (c.arg(3) & 0xff) === FILTER_POINT;
    if (t.depth && t.levels) { // a volume texture: each level from the one above it, through RGBA8, 2 x 2 x 2 boxes
      let rgba = null;
      for (let i = src + 1; i < t.levels.length; i++) {
        const p = t.levels[i - 1], s = t.levels[i];
        if (!rgba && !p.mem) continue;
        rgba = resizeVolumeRgba(rgba ?? volumeRgba(p), p.width, p.height, p.depth, s.width, s.height, s.depth, point);
        const enc = encodeVolume(s.fmt, rgba, s.width, s.height, s.depth);
        if (enc) fillVolume(c, t, i, enc); else rgba = null;
      }
      return D3D_OK;
    }
    const chains = t.faces ?? (t.levels ? [t.levels] : null);
    if (!chains) return D3D_OK;
    const J = texJobs();
    for (const lv of chains) {
      // (d3dx9-texwork.js filterChain: it writes lv[first..], from lv[first - 1] — by the texture's helper when every one
      // of their formats is writable, else here)
      const first = filledFrom(lv, src);
      if (first >= lv.length) continue;
      const tp = profOn() ? performance.now() : 0, from = lv[first - 1];
      // (a source RGBA a job keeps: that job's helper reads it, even with ORTHROS_TEX_ASYNC=0 — then waited for at once)
      const jobs = J ?? (from.rgbaCache?.buffer instanceof SharedArrayBuffer ? vm.host?.texJobs ?? null : null);
      if (jobs && jobLevel(from) && lv.slice(first).every((l) => jobLevel(l) && encodable(l.fmt))) {
        for (const l of lv.slice(first)) jobMem(c, l);
        const levels = lv.map((l, i) => ({ ...levelInfo(l), cache: i === first - 1 ? l.rgbaCache ?? null : null }));
        const f = handOut(jobs, t, lv.slice(first - 1), { kind: 'filter', levels, src, point });
        for (const l of lv.slice(first)) markFilled(l);
        if (!J) jobs.wait(f);
        if (tp) prof(`FilterTexture chain fmt ${from.fmt} from ${from.width}x${from.height} (handed out)`, tp);
        continue;
      }
      // (Surface.mem first: a kept RGBA a job fills is read once the job is done)
      filterChain(mem, lv, src, point, (l) => (l.mem, l.rgbaCache ?? null), (l, data) => fillSurface(c, l, data));
      if (tp) prof(`FilterTexture chain fmt ${from.fmt} from ${from.width}x${from.height}`, tp);
    }
    return D3D_OK;
  }];
  X.D3DXSaveTextureToFileA = [4, () => E_NOTIMPL];
  X.D3DXSaveSurfaceToFileA = [5, () => E_NOTIMPL];

  // ---------------------------------------------------------------- shaders and effects (d3dx9-effect.js)
  /** macros of a D3DXMACRO array (Name, Definition pairs, NULL-terminated) */
  const macrosAt = (p) => { const m = new Map(); for (let i = 0; p && i < 256; i++) { const n = mem.read32(p + 8 * i); if (!n) break; const d = mem.read32(p + 8 * i + 4); m.set(mem.readCString(n), { params: null, body: d ? mem.readCString(d) : '' }); } return m; };
  /** #include through the application's ID3DXInclude (Open / Close: a plain vtable, no IUnknown), else the VFS */
  const includer = (c, pInclude, baseDir) => (name) => {
    if (pInclude) {
      const vt = mem.read32(pInclude), outs = c.proc.processHeap.alloc(8), nameA = c.proc.processHeap.alloc(name.length + 1);
      mem.writeCString(nameA, name);
      const r = vm.callGuest(c.thread, mem.read32(vt), [pInclude, 0, nameA, 0, outs, outs + 4]);
      let text = null;
      if (!(r >>> 31)) { const data = mem.read32(outs), n = mem.read32(outs + 4); text = mem.readCStringN(data, n); vm.callGuest(c.thread, mem.read32(vt + 4), [pInclude, data]); }
      c.proc.processHeap.free_(outs); c.proc.processHeap.free_(nameA);
      return text;
    }
    const path = c.proc.path((baseDir ? baseDir + '\\' : '') + name), st = vm.vfs.stat(path);
    return st ? new TextDecoder('latin1').decode(unshared(vm.vfs.open(path).read(0, st.size))) : null;
  };
  const assemble = (c, text, pDefines, pInclude, ppShader, ppErrors, baseDir) => {
    if (ppShader) mem.write32(ppShader, 0);
    if (ppErrors) mem.write32(ppErrors, 0);
    try {
      const toks = assembleShader(text, macrosAt(pDefines), includer(c, pInclude, baseDir));
      if (ppShader) mem.write32(ppShader, newBuffer(c, new Uint8Array(toks.buffer)));
      return D3D_OK;
    } catch (e) {
      vm.log('gfx', `d3dx: shader assembly failed: ${e.message}`);
      if (ppErrors) mem.write32(ppErrors, textBuffer(c, `(orthros) ${e.message}`));
      return D3DXERR_INVALIDDATA;
    }
  };
  // (src, len, defines, include, flags, ppShader, ppErrors)
  X.D3DXAssembleShader = [7, (c) => { dumpBlob('asm', c.arg(0), c.arg(1)); return assemble(c, mem.readCStringN(c.arg(0), c.arg(1)), c.arg(2), c.arg(3), c.arg(5), c.arg(6), ''); }];
  const asmFile = (wide) => (c) => { const name = wide ? c.wstr(0) : c.str(0), d = name ? readFile(c, name) : null; if (!d) return D3DXERR_INVALIDDATA; return assemble(c, new TextDecoder('latin1').decode(unshared(d)), c.arg(1), c.arg(2), c.arg(4), c.arg(5), name.replace(/[\\/][^\\/]*$/, '')); };
  X.D3DXAssembleShaderFromFileA = [6, asmFile(false)];
  X.D3DXAssembleShaderFromFileW = [6, asmFile(true)];
  // (debugging, Node: ORTHROS_DUMP_D3DX=<dir> keeps the effect and shader-assembly inputs as files)
  const dumpBlob = (kind, a, n) => { const dir = globalThis.process?.env?.ORTHROS_DUMP_D3DX; if (!dir || !a) return; const data = mem.bytes(a, n).slice(), k = vm.d3dxDumps = (vm.d3dxDumps ?? 0) + 1; import('node:fs').then((fs) => fs.writeFileSync(`${dir}/${kind}-${String(k).padStart(3, '0')}.bin`, data)); };
  defineEffects(X, vm, { callMethod, textBuffer });
  { const create = X.D3DXCreateEffect[1]; X.D3DXCreateEffect = [9, (c) => { dumpBlob('fx', c.arg(1), c.arg(2)); return create(c); }]; }

  for (let n = 24; n <= 43; n++) api.define(`d3dx9_${n}.dll`, X);
  api.define('d3dx9d.dll', X);
}

/** vertex declaration type sizes by D3DDECLTYPE */
const DECLTYPE_SIZE = [4, 8, 12, 16, 4, 4, 4, 8, 4, 4, 4, 4, 4, 4, 4, 8, 4, 8];
/** D3DDECLUSAGE and index of an FVF attribute name */
const FVF_USAGE = (name) => ({ pos: [0, 0], position: [0, 0], normal: [3, 0], diffuse: [10, 0], specular: [10, 1], psize: [4, 0], rhw: [9, 0] })[name] ?? (/^tex(\d)/.test(name) ? [5, +name.slice(3)] : /^weight/.test(name) ? [1, 0] : [0, 0]);
/** a static profile string in guest memory (D3DXGet*ShaderProfile) */
function profileString(vm, s) {
  vm.d3dxProfiles ??= new Map();
  let a = vm.d3dxProfiles.get(s);
  if (!a) { a = vm.proc.processHeap.alloc(16); vm.mem.writeCString(a, s); vm.d3dxProfiles.set(s, a); }
  return a;
}
