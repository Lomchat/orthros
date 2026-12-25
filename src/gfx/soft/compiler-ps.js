// Fused WebAssembly SIMD Tile-Triangle Rasterizer + Pixel Shader Compiler (src/gfx/soft/):
// Compiles each unique Direct3D 8/9 pixel pipeline key (FF stages or SM1/SM2/SM3 PS bytecode,
// target format, depth/stencil/alpha-test/fog/blend states) into ONE specialized WASM SIMD
// module exporting `rast_tri(triPtr, tileBufPtr, tileX, tileY, fullCover)`:
//  - Depth/Stencil-only fast path (zero varyings, zero PS, full 4-lane SIMD stencil!)
//  - Compact single-copy 4-quad loop (fits 32 KiB L1I cache, 4x faster compile)
//  - Tile-shifted hoisted varying planes (zero TriData loads inside the quad loop!)
//  - Coarse tile-level & 4x4 block-level Hi-Z rejection + Early-Z before shading
//  - Fixed-point 8/16-bit SIMD fast path for standard Fixed-Function pipelines (+ RHW_CONST LOD hoisting!)
//  - SM1.x-3.0 Pixel Shader compiler with dead-channel elimination, direct R32F shadow sampling & inline RGBA8 unpack
//  - Fast i8x16/i16x8 SIMD hot blends (incl. ONE/INV_SRC_COLOR screen blend!) + full generic D3D8/9 blend
import { ModuleBuilder, SoftCode, T, addLog2Func, addExp2Func, addPowFunc, addSinFunc, addCosFunc } from './wasm-ext.js';
import {
  MIN_PAGES, MAX_PAGES, RT_FMT, LUT_LIN_TO_SRGB,
  TILE_COLOR_OFF, TILE_DEPTH_OFF, TILE_STENCIL_OFF, TILE_HIZ_MAX_OFF, TILE_HIZ_MIN_OFF, TILE_ZMINMAX_OFF,
} from './arena.js';
import { TOP, TA, MAX_STAGES } from '../d3d8-shaders.js';
import { OV } from './compiler-vs.js';
import { TRI, TRI_FLAG, DRAW_PS } from './geometry.js';
import { TD } from './textures.js';
import {
  addSampleLevelRgba8, addSampleLevel2dAxisRgba8, addSampleLevelPairRgba8, addSampleLevelTrilinRgba8, addSample2dRgba8Packed, addSample2dPairRgba8, addUnpackRgba8ToF32,
  addSample2dF32, addSampleR32fT4, addSampleR32f4x, addSampleCubeF32, addSampleVolF32, emitFastInlineLog2,
} from './sampler-wasm.js';

const regType = (tok) => ((tok >> 28) & 7) | ((tok >> 8) & 0x18);
const texOff = (desc, idx) => OV.TEX0 + (desc.texAlias ? desc.texAlias[idx & 7] : (idx & 7)) * 16;
const f32Tmp = new Float32Array(1), u32Tmp = new Uint32Array(f32Tmp.buffer);
const asFloat = (v) => { u32Tmp[0] = v >>> 0; return f32Tmp[0]; };
const NO_DST_OPS = new Set([25, 26, 27, 28, 29, 30, 38, 39, 40, 41, 42, 43, 44, 45, 96]);

function parsePsInstructions(code) {
  const out = [];
  let i = 1;
  while (i < code.length) {
    const t = code[i] >>> 0;
    if (t === 0x0000ffff) break;
    if ((t & 0xffff) === 0xfffe) { i += ((t >> 16) & 0x7fff) + 1; continue; }
    const op = t & 0xffff, ctrl = (t >> 16) & 0xff, len = (t >> 24) & 0xf;
    if (op === 0xfffd) { out.push({ op, ctrl: 0, args: [], coissue: false }); i++; continue; }
    const args = [];
    let j = i + 1;
    const n = len || (op === 81 || op === 48 ? 5 : op === 47 ? 2 : 0);
    if (n) { for (let k = 0; k < n; k++) args.push(code[j + k] >>> 0); j += n; }
    else { while (j < code.length && (code[j] >>> 31) === 1) { args.push(code[j] >>> 0); j++; } }
    out.push({ op, ctrl, args, coissue: (t & 0x40000000) !== 0 });
    i = j;
  }
  return out;
}

/**
 * Fast cached 16-bit bitmask of sampler slots actually referenced by a pixel shader.
 */
export function getPsUsedSamplers(psCode) {
  if (!psCode) return 0;
  if (psCode._softSamplers !== undefined) return psCode._softSamplers;
  const insns = parsePsInstructions(psCode);
  const version = psCode[0] & 0xffff, major = version >> 8;
  let mask = 0;
  for (let i = 0; i < insns.length; i++) {
    const { op, args } = insns[i];
    if (op === 31 && regType(args[1]) === 10) mask |= 1 << (args[1] & 0xf);
    else if (major >= 2) {
      if (op === 66 || op === 95 || op === 93) mask |= 1 << (args[2] & 0xf);
    } else {
      if ((op >= 66 && op <= 77) || op === 82 || op === 83 || op === 85 || op === 86) mask |= 1 << (args[0] & 0xf);
    }
  }
  psCode._softSamplers = mask;
  return mask;
}

/**
 * Extract uniform constant components `(cn, comp)` tested by scalar `cmp dst, cN.xxxx, srcT, srcF`
 * (HLSL ps_2_0 static branches lowered to `cmp`). Cached on `psCode._uCmpRegs`.
 */
export function extractUniformCmpRegs(psCode) {
  if (!psCode) return EMPTY_UCMP;
  if (psCode._uCmpRegs) return psCode._uCmpRegs;
  const insns = parsePsInstructions(psCode);
  const defs = new Set();
  for (const ins of insns) if (ins.op === 81) defs.add(ins.args[0] & 0x7ff);
  const seen = new Map();
  const out = [];
  for (const ins of insns) {
    if (ins.op !== 88 || ins.args.length < 4) continue;
    const tok = ins.args[1];
    if (regType(tok) !== 2) continue;
    if (((tok >> 24) & 0xf) !== 0) continue; // only plain unmodified cN
    const s0 = (tok >> 16) & 3;
    if (((tok >> 18) & 3) !== s0 || ((tok >> 20) & 3) !== s0 || ((tok >> 22) & 3) !== s0) continue;
    const cn = tok & 0x7ff;
    if (defs.has(cn)) continue;
    const key = (cn << 2) | s0;
    if (!seen.has(key) && out.length < 16) {
      seen.set(key, out.length);
      out.push({ cn, comp: s0, key });
    }
  }
  return (psCode._uCmpRegs = out.length ? out : EMPTY_UCMP);
}
const EMPTY_UCMP = Object.freeze([]);

/** Constant-fold uniform-sign `cmp dst, cN.xxxx, srcT, srcF` -> `mov dst, srcT|srcF` when `uSign >= 0`. */
function foldUniformCmps(insns, psCode, uSign) {
  if (uSign === undefined || uSign < 0) return insns;
  const regs = extractUniformCmpRegs(psCode);
  if (!regs.length) return insns;
  const bitOf = new Map();
  for (let i = 0; i < regs.length; i++) bitOf.set(regs[i].key, i);
  let changed = false;
  const out = insns.map((ins) => {
    if (ins.op !== 88 || ins.args.length < 4) return ins;
    const tok = ins.args[1];
    if (regType(tok) !== 2 || ((tok >> 24) & 0xf) !== 0) return ins;
    const s0 = (tok >> 16) & 3;
    if (((tok >> 18) & 3) !== s0 || ((tok >> 20) & 3) !== s0 || ((tok >> 22) & 3) !== s0) return ins;
    const bit = bitOf.get(((tok & 0x7ff) << 2) | s0);
    if (bit === undefined) return ins;
    changed = true;
    const chosen = ((uSign >>> bit) & 1) ? ins.args[2] : ins.args[3];
    return { op: 1, ctrl: 0, args: [ins.args[0], chosen], coissue: ins.coissue };
  });
  return changed ? out : insns;
}
class LocalAlloc {
  constructor(n) { this.next = n; this.types = []; }
  alloc(t) { const id = this.next++; this.types.push(t); return id; }
  i32() { return this.alloc(T.i32); }
  i64() { return this.alloc(T.i64); }
  f32() { return this.alloc(T.f32); }
  v128() { return this.alloc(T.v128); }
  vec4() { return [this.v128(), this.v128(), this.v128(), this.v128()]; }
}

/** Exact u8/u16 divide-by-255 helper on top of stack: t = x + 128; (t + (t >> 8)) >> 8 (0 ULP error for 0..65025). */
function emitDiv255(c, tmpV) {
  c.i16x8const(128).i16x8add().tee(tmpV).get(tmpV).i32(8).i16x8shr_u().i16x8add().i32(8).i16x8shr_u();
}

/**
 * Analyze a pixel pipeline descriptor to determine:
 *  - `varOffs`, `varIndex`, `depthStencilOnly`, `intFF`, `writesODepth`, `usesTexKill`,
 *  - `uses2D`, `usesR32F`, `usesGen2D`, `usesCube`, `usesVol`, `usesMath`
 */
export function analyzePsPipeline(desc) {
  const offsets = new Set();
  const varUses = new Map();
  const addVec = (base, comps = 4) => { for (let k = 0; k < comps; k++) { const o = base + k * 4; offsets.add(o); varUses.set(o, (varUses.get(o) ?? 0) + 1); } };
  let writesODepth = false, usesTexKill = false, uses2D = false, usesR32F = false, usesGen2D = false;
  let usesCube = false, usesVol = false, usesMath = false;
  let usedSamplers = 0, usesBump = false, maxPsConst = 0, usesConstIB = false;

  if (!desc.psCode) {
    // Check if depth/stencil-only (no color write, no alpha test -> skip ALL varyings & shading!)
    if ((desc.colorMask & 15) === 0 && !desc.alphaTest) {
      return {
        varOffs: new Int32Array(0), varIndex: new Map(), varUses, depthStencilOnly: true, intFF: false, intSM: false,
        writesODepth: false, usesTexKill: false, uses2D: false, usesR32F: false, usesGen2D: false,
        usesCube: false, usesVol: false, usesMath: false,
        usedSamplers: 0, usesBump: false, maxPsConst: 0, usesConstIB: false,
      };
    }
    if (desc.fog === -1) offsets.add(OV.FOG_PTS);
    if (desc.fog === 1 || desc.fog === 2) usesMath = true;
    let needSpec = !!desc.specular;
    const stages = desc.stages ?? [];
    // Only include OV.D0 (4 diffuse varyings!) when actually read by a stage or when no stages exist / alpha needs diffuse!
    // Drops BFME1 terrain pass 2 (SELECTARG1(TEX)->MODULATE->MODULATE, cm=7) from 10 -> 6 varyings (activates hoistVaryings)!
    const needAlphaOut = ((desc.colorMask & 8) !== 0) || (desc.alphaTest && desc.alphaTest !== 8) || desc.blendMode === 1 || desc.blendMode === 3 || desc.blendMode === 8;
    let needD0 = !stages.length || !stages[0] || stages[0].colorOp === TOP.DISABLE;
    if (!needD0 && needAlphaOut && stages[0].alphaOp === TOP.DISABLE) needD0 = true;
    const argReads = (op, a1, a2, a0, target, isStage0) => {
      if (op === TOP.DISABLE) return false;
      const uses = [a1];
      if (op !== TOP.SELECTARG1 && op !== TOP.PREMODULATE) uses.push(a2);
      if (op === TOP.MULTIPLYADD || op === TOP.LERP) uses.push(a0);
      if (op === TOP.BLENDDIFFUSEALPHA && target === TA.DIFFUSE) return true;
      if (op === TOP.BLENDCURRENTALPHA && isStage0 && target === TA.DIFFUSE) return true;
      for (const a of uses) {
        const s = a & TA.SELECTMASK;
        if (s === target || (isStage0 && target === TA.DIFFUSE && s === TA.CURRENT)) return true;
      }
      return false;
    };
    for (let i = 0; i < stages.length; i++) {
      const st = stages[i];
      if (!st || st.colorOp === TOP.DISABLE) break;
      if (st.colorOp === TOP.BUMPENVMAP || st.colorOp === TOP.BUMPENVMAPLUMINANCE) usesBump = true;
      if (argReads(st.colorOp, st.colorArg1, st.colorArg2, st.colorArg0, TA.DIFFUSE, i === 0)) needD0 = true;
      if (needAlphaOut && argReads(st.alphaOp, st.alphaArg1, st.alphaArg2, st.alphaArg0, TA.DIFFUSE, i === 0)) needD0 = true;
      if (st.bound) {
        usedSamplers |= 1 << i;
        const tb = texOff(desc, i);
        if (st.cube) { usesCube = true; addVec(tb, 3); }
        else if (st.volume) { usesVol = true; addVec(tb, 3); }
        else if (st.projected) { uses2D = true; if (desc.fl?.[i] || (desc.ch?.[i] ?? 4) !== 4) usesGen2D = true; addVec(tb, 4); }
        else { uses2D = true; if (!desc.canIntFF && (desc.fl?.[i] || (desc.ch?.[i] ?? 4) !== 4)) usesGen2D = true; addVec(tb, 2); }
      }
      for (const a of [st.colorArg1, st.colorArg2, st.colorArg0, st.alphaArg1, st.alphaArg2, st.alphaArg0]) {
        if ((a & TA.SELECTMASK) === TA.SPECULAR) needSpec = true;
      }
    }
    if (needD0) addVec(OV.D0, 4);
    if (needSpec) addVec(OV.D1, 4);
    const sorted = [...offsets].sort((a, b) => a - b);
    const varOffs = new Int32Array(sorted);
    const varIndex = new Map();
    for (let i = 0; i < sorted.length; i++) varIndex.set(sorted[i], i);
    return {
      varOffs, varIndex, varUses, depthStencilOnly: false, intFF: !!desc.canIntFF, intSM: false,
      writesODepth: false, usesTexKill: false, uses2D, usesR32F: false, usesGen2D, usesCube, usesVol, usesMath,
      usedSamplers, usesBump, maxPsConst: 0, usesConstIB: false,
    };
  }

  // Programmable SM 1.x / 2.x / 3.0 — uniform-cmp folding + dead-code elimination + exact per-component varying analysis!
  const insns = foldUniformCmps(parsePsInstructions(desc.psCode), desc.psCode, desc.uSign);
  const plan = computeSmPlan(insns, desc);
  const { liveOutMask } = plan;
  const version = desc.psCode[0] & 0xffff, major = version >> 8, minor = version & 0xff;
  const sm2 = major >= 2, is14 = major === 1 && minor >= 4;
  const samplerKind = new Map();
  for (const ins of insns) {
    if (ins.op === 31 && regType(ins.args[1]) === 10) {
      const t = (ins.args[0] >> 27) & 0xf;
      samplerKind.set(ins.args[1] & 0xf, t === 3 ? 'cube' : t === 4 ? 'volume' : '2d');
    }
  }
  const addMask = (base, mask) => {
    for (let m = 0; m < 4; m++) if (mask & (1 << m)) { const o = base + m * 4; offsets.add(o); varUses.set(o, (varUses.get(o) ?? 0) + 1); }
  };
  const writtenT = new Set();
  const markSrc = (tok, outMask) => {
    const rt = regType(tok), rn = tok & 0x7ff;
    if (rt !== 1 && rt !== 3) return;
    if (rt === 3 && !sm2 && !is14 && writtenT.has(rn & 7)) return; // reads sampled tReg, not varying
    const swz = [(tok >> 16) & 3, (tok >> 18) & 3, (tok >> 20) & 3, (tok >> 22) & 3];
    const mod = (tok >> 24) & 0xf;
    let rawMask = 0;
    for (let m = 0; m < 4; m++) if (outMask & (1 << m)) rawMask |= 1 << swz[m];
    if (mod === 9) rawMask |= 4;
    if (mod === 10) rawMask |= 8;
    addMask(rt === 1 ? ((rn & 1) ? OV.D1 : OV.D0) : texOff(desc, rn), rawMask);
  };
  const getSamplerKind = (sn) => samplerKind.get(sn) ?? (desc.cube?.[sn] ? 'cube' : desc.volume?.[sn] ? 'volume' : '2d');
  const markSampler = (sn, needsGen = false) => {
    usedSamplers |= 1 << (sn & 0xf);
    const k = getSamplerKind(sn);
    if (k === 'cube') usesCube = true;
    else if (k === 'volume') usesVol = true;
    else {
      const ch = desc.ch?.[sn] ?? 4;
      const isFl = !!desc.fl?.[sn] || ch < 4;
      if (isFl && ch === 1 && !needsGen) usesR32F = true;
      else if (isFl) { uses2D = true; usesGen2D = true; }
      else uses2D = true;
    }
  };
  for (let idx = 0; idx < insns.length; idx++) {
    const { op, ctrl, args } = insns[idx];
    if (op === 0 || op === 31 || op === 0xfffd || op === 81 || op === 48 || op === 47) continue;
    if (!NO_DST_OPS.has(op) && op !== 65 && op !== 87 && !liveOutMask[idx]) continue;
    if (op === 38 || op === 40) usesConstIB = true;
    for (let k = (NO_DST_OPS.has(op) ? 0 : 1); k < args.length; k++) {
      const tok = args[k], rt = regType(tok);
      if (rt === 2) {
        const cn = tok & 0x7ff;
        const extra = (op >= 20 && op <= 24 && k === 2) ? 4 : 1;
        maxPsConst = Math.max(maxPsConst, Math.min(32, (tok & (1 << 13)) ? 32 : cn + extra));
      } else if (rt === 7 || rt === 14) usesConstIB = true;
    }
    if (op === 65) {
      usesTexKill = true;
      const km = sm2 ? 15 : 7;
      if (args.length > 1) markSrc(args[1], km);
      else if (regType(args[0]) === 3 && !writtenT.has(args[0] & 7)) addMask(texOff(desc, args[0]), km);
      continue;
    }
    if (op === 87) { writesODepth = true; markSrc(args[0], 3); continue; }
    if (op === 14 || op === 15 || op === 32 || op === 37) usesMath = true;
    if (args.length && !NO_DST_OPS.has(op) && regType(args[0]) === 9) writesODepth = true;

    const dstTok = args[0] ?? 0, dn = dstTok & 0x7ff, dm = ((dstTok >> 16) & 0xf) || 0xf;
    if (op === 66) {
      if (sm2) {
        const sn = args[2] & 0xf, k = getSamplerKind(sn), proj = (ctrl & 1) !== 0, bias = (ctrl & 2) !== 0;
        markSampler(sn, bias);
        markSrc(args[1], k !== '2d' ? 7 : (proj || bias) ? 11 : 3);
      } else if (is14) {
        const sn = dn & 0xf, k = getSamplerKind(sn), cMask = k !== '2d' ? 7 : (desc.projected?.[sn] ? 11 : 3);
        markSampler(sn);
        if (args.length > 1) markSrc(args[1], cMask);
        else addMask(texOff(desc, dn), cMask);
      } else {
        const sn = dn & 0xf, k = getSamplerKind(sn), cMask = k !== '2d' ? 7 : (desc.projected?.[sn] ? 11 : 3);
        markSampler(sn);
        addMask(texOff(desc, dn), cMask);
        writtenT.add(dn & 7);
      }
      continue;
    }
    if (op === 95) { const sn = args[2] & 0xf; markSampler(sn, true); markSrc(args[1], getSamplerKind(sn) !== '2d' ? 15 : 11); continue; }
    if (op === 93) { const sn = args[2] & 0xf; markSampler(sn); markSrc(args[1], getSamplerKind(sn) !== '2d' ? 7 : 3); continue; }
    if (op === 64) {
      if (is14 || sm2) {
        if (args.length > 1) markSrc(args[1], dm);
        else addMask(texOff(desc, dn), dm);
      } else {
        addMask(texOff(desc, dn), 15);
        writtenT.add(dn & 7);
      }
      continue;
    }
    if (op === 67 || op === 68) { usesBump = true; markSampler(dn & 0xf); markSrc(args[1], 3); addMask(texOff(desc, dn), 3); writtenT.add(dn & 7); continue; }
    if (op === 69) { markSampler(dn & 0xf); markSrc(args[1], 9); writtenT.add(dn & 7); continue; }
    if (op === 70) { markSampler(dn & 0xf); markSrc(args[1], 6); writtenT.add(dn & 7); continue; }
    if (op === 82) { markSampler(dn & 0xf); markSrc(args[1], 7); writtenT.add(dn & 7); continue; }
    if ((op >= 71 && op <= 77) || op === 83 || op === 85 || op === 86) {
      if (op === 72 || op === 74 || op === 83) markSampler(dn & 0xf);
      markSrc(args[1], 7);
      addMask(texOff(desc, dn), 7);
      if (op === 72 || op === 74 || op === 83 || op === 85 || op === 86) writtenT.add(dn & 7);
      continue;
    }
    if (op === 40 || op === 41 || op === 45) {
      for (const a of args) markSrc(a, 1);
      continue;
    }
    if (NO_DST_OPS.has(op)) continue;

    // General ALU ops with exact per-operand read masks
    if (op === 6 || op === 7 || op === 14 || op === 15 || op === 37) markSrc(args[1], 1);
    else if (op === 32) { markSrc(args[1], 1); markSrc(args[2], 1); }
    else if (op === 8 || op === 33) { markSrc(args[1], 7); markSrc(args[2], 7); }
    else if (op === 9) { markSrc(args[1], 15); markSrc(args[2], 15); }
    else if (op === 36) markSrc(args[1], 7);
    else if (op === 90) { markSrc(args[1], 3); markSrc(args[2], 3); markSrc(args[3], 1); }
    else if (op === 80) { markSrc(args[1], 1); markSrc(args[2], dm); markSrc(args[3], dm); }
    else if (op >= 20 && op <= 24) { markSrc(args[1], (op === 20 || op === 21) ? 15 : 7); markSrc(args[2], (op === 20 || op === 21) ? 15 : 7); }
    else { for (let k = 1; k < args.length; k++) markSrc(args[k], dm); }
    if (!sm2 && !is14 && regType(dstTok) === 3) writtenT.add(dn & 7);
  }

  // Depth/stencil-only SM shader (e.g. shadow pass with colorMask=0, no texkill, no alphaTest, no oDepth)
  if ((desc.colorMask & 15) === 0 && !desc.alphaTest && !writesODepth && !usesTexKill) {
    return {
      varOffs: new Int32Array(0), varIndex: new Map(), varUses, depthStencilOnly: true, intFF: false, intSM: false,
      writesODepth: false, usesTexKill: false, uses2D: false, usesR32F: false, usesGen2D: false,
      usesCube: false, usesVol: false, usesMath: false,
      usedSamplers: 0, usesBump: false, maxPsConst: 0, usesConstIB: false,
    };
  }

  // Check if eligible for Q15 signed 16-bit packed SIMD execution (ps_1_1..ps_1_3 register combiners!)
  const INT_SM_OPS = new Set([0, 1, 2, 3, 4, 5, 8, 18, 31, 66, 80, 81, 0xfffd]);
  const INT_SM_MODS = new Set([0, 1, 2, 3, 4, 5, 6, 13]);
  let intSM = !!desc.canIntSM && major === 1 && minor <= 3 && !writesODepth && !usesTexKill && !usesCube && !usesVol && !usesGen2D && !usesR32F;
  if (intSM) {
    for (const ins of insns) {
      const { op, args } = ins;
      if (!INT_SM_OPS.has(op)) { intSM = false; break; }
      if (op === 66) {
        const sn = args[0] & 0xf;
        if (desc.projected?.[sn]) { intSM = false; break; }
      } else if (op !== 0 && op !== 31 && op !== 81 && op !== 0xfffd) {
        const shRaw = (args[0] >> 24) & 0xf, sh = shRaw > 7 ? shRaw - 16 : shRaw;
        if (sh !== 0 && sh !== 1 && sh !== 2 && sh !== -1) { intSM = false; break; }
        for (let k = 1; k < args.length; k++) {
          const mod = (args[k] >> 24) & 0xf;
          if (!INT_SM_MODS.has(mod)) { intSM = false; break; }
        }
        if (!intSM) break;
      }
    }
  }

  const fuseMulCount = intSM && desc.fuseMulCount > 0 ? Math.min(4, desc.fuseMulCount) : 0;
  const fuseAlias0 = !!(fuseMulCount > 0 && desc.fuseAlias0);
  if (fuseMulCount > 0) {
    uses2D = true;
    for (let fm = 0; fm < fuseMulCount; fm++) {
      const sn = 4 + fm;
      usedSamplers |= 1 << sn;
      if (fm === 0 && fuseAlias0) addMask(OV.TEX0, 3);
      else addMask(OV.TEX0 + sn * 16, 3);
    }
  }

  if (desc.fog === -1) offsets.add(OV.FOG_PTS);
  if (desc.fog === 1 || desc.fog === 2) usesMath = true;

  const sorted = [...offsets].sort((a, b) => a - b);
  const varOffs = new Int32Array(sorted);
  const varIndex = new Map();
  for (let i = 0; i < sorted.length; i++) varIndex.set(sorted[i], i);
  return {
    varOffs, varIndex, varUses, depthStencilOnly: false, intFF: false, intSM,
    usesPair: plan.pairMap.size > 0,
    usesPcf4: plan.pcf4Map.size > 0,
    fuseMulCount,
    writesODepth, usesTexKill, uses2D, usesR32F, usesGen2D, usesCube, usesVol, usesMath,
    usedSamplers, usesBump, maxPsConst, usesConstIB,
  };
}

/**
 * General straight-line SM1/SM2/SM3 optimizer:
 *  1) Backward dead-channel liveness (`liveOutMask[idx]`)
 *  2) Guarded conditional `texld` sinking into `cnd`/`cmp` (`sinkMap`, `sunkSet`)
 *  3) Same-UV `texld` pairing (`pairMap`, `pairedSecondSet`) for diffuse+normal/spec pairs
 *  4) Fused 4-tap R32F shadow PCF grouping (`pcf4Map`, `pcf4SkipSet`)
 */
function computeSmPlan(insns, desc) {
  const version = desc.psCode[0] & 0xffff, major = version >> 8, minor = version & 0xff;
  const sm2 = major >= 2, is14 = major === 1 && minor >= 4;
  const regKey = (tok) => (regType(tok) << 12) | (tok & 0x7ff);
  const dstWriteMask = (tok) => ((tok >> 16) & 0xf) || 0xf;
  const n = insns.length;
  const liveOutMask = new Int32Array(n).fill(15);
  const sinkMap = new Map();
  const sunkSet = new Set();
  const pairMap = new Map();
  const pairedSecondSet = new Set();
  const pcf4Map = new Map();
  const pcf4SkipSet = new Set();

  // Bail out cleanly on dynamic control flow (rep/if/break)
  for (const ins of insns) {
    if (ins.op >= 38 && ins.op <= 45) return { liveOutMask, sinkMap, sunkSet, pairMap, pairedSecondSet, pcf4Map, pcf4SkipSet, straightLine: false };
  }

  // Co-issue pair tracking
  const coInvolved = new Set();
  for (let i = 0; i + 1 < n; i++) {
    if (insns[i + 1].coissue) { coInvolved.add(i); coInvolved.add(i + 1); }
  }

  const samplerKind = new Map();
  for (const ins of insns) {
    if (ins.op === 31 && regType(ins.args[1]) === 10) {
      const t = (ins.args[0] >> 27) & 0xf;
      samplerKind.set(ins.args[1] & 0xf, t === 3 ? 'cube' : t === 4 ? 'volume' : '2d');
    }
  }
  const getKind = (sn) => samplerKind.get(sn) ?? (desc.cube?.[sn] ? 'cube' : desc.volume?.[sn] ? 'volume' : '2d');

  // 1) Backward liveness pass (records `liveAfter[i]` snapshot for sinking verification!)
  // Drop output alpha (.w) when COLORWRITEENABLE has no alpha, no alphaTest, and blend doesn't read srcA!
  const live = new Map();
  const outKey = sm2 ? (8 << 12) : 0; // oC0 for SM2+, r0 for SM1
  const outAlphaLive = ((desc.colorMask & 8) !== 0) || (desc.alphaTest && desc.alphaTest !== 8) || desc.blendMode === 1 || desc.blendMode === 3 || desc.blendMode === 8;
  live.set(outKey, outAlphaLive ? 15 : 7);
  const liveAfter = new Array(n);

  const markSrcLive = (tok, outMask) => {
    const rt = regType(tok);
    if (rt !== 0 && rt !== 3 && rt !== 8) return;
    const swz = [(tok >> 16) & 3, (tok >> 18) & 3, (tok >> 20) & 3, (tok >> 22) & 3];
    const mod = (tok >> 24) & 0xf;
    let rm = 0;
    for (let m = 0; m < 4; m++) if (outMask & (1 << m)) rm |= 1 << swz[m];
    if (mod === 9) rm |= 4;
    if (mod === 10) rm |= 8;
    const k = regKey(tok);
    live.set(k, (live.get(k) ?? 0) | rm);
  };

  for (let i = n - 1; i >= 0; i--) {
    liveAfter[i] = new Map(live);
    const { op, ctrl, args } = insns[i];
    if (op === 0 || op === 31 || op === 0xfffd || op === 81 || op === 48 || op === 47) continue;
    if (op === 65) {
      const km = sm2 ? 15 : 7;
      if (args.length > 1) markSrcLive(args[1], km);
      else markSrcLive(args[0], km);
      continue;
    }
    if (op === 87) { markSrcLive(args[0], 3); continue; }
    if (NO_DST_OPS.has(op)) continue;

    const dstTok = args[0], dk = regKey(dstTok), dm = (op === 66 && !sm2 && !is14) ? 15 : dstWriteMask(dstTok);
    const isDepthOut = regType(dstTok) === 9;
    const used = isDepthOut ? 1 : ((live.get(dk) ?? 0) & dm);
    liveOutMask[i] = used;
    if (!isDepthOut && !coInvolved.has(i)) {
      const rem = (live.get(dk) ?? 0) & ~dm;
      if (rem) live.set(dk, rem); else live.delete(dk);
    }
    if (!used) continue;

    if (op === 66) {
      if (sm2) {
        const sn = args[2] & 0xf, k = getKind(sn), proj = (ctrl & 1) !== 0, bias = (ctrl & 2) !== 0;
        markSrcLive(args[1], k !== '2d' ? 7 : (proj || bias) ? 11 : 3);
      } else if (is14 && args.length > 1) {
        const sn = dstTok & 0xf, k = getKind(sn);
        markSrcLive(args[1], k !== '2d' ? 7 : (desc.projected?.[sn] ? 11 : 3));
      }
      continue;
    }
    if (op === 95) { markSrcLive(args[1], 15); continue; }
    if (op === 93) { markSrcLive(args[1], 7); continue; }
    if (op === 64) { if (args.length > 1) markSrcLive(args[1], used); continue; }
    if (op === 67 || op === 68) { markSrcLive(args[1], 3); continue; }
    if (op === 69) { markSrcLive(args[1], 9); continue; }
    if (op === 70) { markSrcLive(args[1], 6); continue; }
    if (op === 82 || (op >= 71 && op <= 77) || op === 83 || op === 85 || op === 86) { markSrcLive(args[1], 7); continue; }

    if (op === 6 || op === 7 || op === 14 || op === 15 || op === 37) markSrcLive(args[1], 1);
    else if (op === 32) { markSrcLive(args[1], 1); markSrcLive(args[2], 1); }
    else if (op === 8 || op === 33) { markSrcLive(args[1], 7); markSrcLive(args[2], 7); }
    else if (op === 9) { markSrcLive(args[1], 15); markSrcLive(args[2], 15); }
    else if (op === 36) markSrcLive(args[1], 7);
    else if (op === 90) { markSrcLive(args[1], 3); markSrcLive(args[2], 3); markSrcLive(args[3], 1); }
    else if (op === 80) { markSrcLive(args[1], 1); markSrcLive(args[2], used); markSrcLive(args[3], used); }
    else if (op >= 20 && op <= 24) { markSrcLive(args[1], (op === 20 || op === 21) ? 15 : 7); markSrcLive(args[2], (op === 20 || op === 21) ? 15 : 7); }
    else { for (let k = 1; k < args.length; k++) markSrcLive(args[k], used); }
  }

  // 2) Guarded conditional texld sinking into cnd (80) / cmp (88)!
  // Exact 2x2-quad-safe: a texld is sunk ONLY when its sole consumer is one branch of a scalar-condition cnd/cmp
  // and its coord is an immutable input varying (t# or v#), guarded by (condMask & liveMask).v128anytrue()!
  const isReplicated = (tok) => {
    const s0 = (tok >> 16) & 3;
    return ((tok >> 18) & 3) === s0 && ((tok >> 20) & 3) === s0 && ((tok >> 22) & 3) === s0;
  };
  const touchesKey = (ins, key) => {
    if (ins.op === 0 || ins.op === 31 || ins.op === 0xfffd || ins.op === 81 || ins.op === 48 || ins.op === 47) return false;
    for (const a of ins.args) if (regKey(a) === key) return true;
    return false;
  };
  const findSinkableTex = (k, tok, otherTok, condTok, dstK, dstDm) => {
    const rt = regType(tok);
    if (rt !== 0 && rt !== 3) return -1;
    const key = regKey(tok);
    if (key === regKey(otherTok) || key === regKey(condTok)) return -1;
    // Must not be live after instruction k (except overwritten channels if dstK === key!)
    const la = liveAfter[k].get(key) ?? 0;
    if ((dstK === key ? (la & ~dstDm) : la) !== 0) return -1;
    // Scan backward for the single reaching definition; must be a pure 2D/cube/vol texld with immutable coords
    for (let j = k - 1; j >= 0; j--) {
      const ins = insns[j];
      if (ins.op === 0 || ins.op === 31 || ins.op === 0xfffd || ins.op === 81 || ins.op === 48 || ins.op === 47) continue;
      if (ins.op === 66 && !ins.coissue && regKey(ins.args[0]) === key) {
        if (sunkSet.has(j)) return -1;
        // Coord must be immutable (in sm1.1-1.3 always OV.TEX#; in sm2 must be rt===3 or rt===1)
        if (sm2 && regType(ins.args[1]) !== 3 && regType(ins.args[1]) !== 1) return -1;
        if (is14 && ins.args.length > 1 && regType(ins.args[1]) !== 3 && regType(ins.args[1]) !== 1) return -1;
        return j;
      }
      if (touchesKey(ins, key)) return -1;
    }
    return -1;
  };

  for (let k = 0; k < n; k++) {
    const ins = insns[k];
    if ((ins.op !== 80 && ins.op !== 88) || !liveOutMask[k] || ins.coissue) continue;
    // Require replicated/scalar condition (cnd always tests lane 0; cmp checks replicated swizzle like r1.wwww)
    if (ins.op === 88 && !isReplicated(ins.args[1])) continue;
    // If co-issued with next instruction that READS our dst, skip to keep snap simple
    if (k + 1 < n && insns[k + 1].coissue) {
      const nextSrcs = NO_DST_OPS.has(insns[k + 1].op) ? insns[k + 1].args : insns[k + 1].args.slice(1);
      if (nextSrcs.some((a) => regKey(a) === regKey(ins.args[0]))) continue;
    }
    const dstK = regKey(ins.args[0]), dstDm = dstWriteMask(ins.args[0]);
    const tIdx = findSinkableTex(k, ins.args[2], ins.args[3], ins.args[1], dstK, dstDm);
    const fIdx = findSinkableTex(k, ins.args[3], ins.args[2], ins.args[1], dstK, dstDm);
    if (tIdx >= 0 || fIdx >= 0) {
      if (tIdx >= 0) sunkSet.add(tIdx);
      if (fIdx >= 0) sunkSet.add(fIdx);
      sinkMap.set(k, { trueTexIdx: tIdx, falseTexIdx: fIdx });
    }
  }

  // 3) Same-UV 2D RGBA8 texld pairing (e.g. diffuse + normal map in SM2/3, or aliased SM1.1 terrain base+blend!)
  if (sm2) {
    const canonCoord = (tok) => desc.texAlias ? ((tok & ~7) | desc.texAlias[tok & 7]) : tok;
    const isPairable = (i) => {
      const ins = insns[i];
      if (ins.op !== 66 || ins.coissue || !liveOutMask[i] || sunkSet.has(i) || pairedSecondSet.has(i) || pairMap.has(i)) return false;
      if ((ins.ctrl & 3) !== 0) return false; // no proj/bias
      if (regType(ins.args[1]) !== 3) return false; // immutable t# coord
      const sn = ins.args[2] & 0xf;
      return getKind(sn) === '2d' && !desc.fl?.[sn] && (desc.ch?.[sn] ?? 4) === 4;
    };
    for (let i = 0; i < n; i++) {
      if (!isPairable(i)) continue;
      const coordA = canonCoord(insns[i].args[1]), dstA = regKey(insns[i].args[0]);
      for (let j = i + 1; j < n; j++) {
        if (!isPairable(j)) continue;
        if (canonCoord(insns[j].args[1]) !== coordA) continue;
        const dstB = regKey(insns[j].args[0]);
        if (dstB === dstA) continue;
        // Safe to move texld[j] up to texld[i] iff nothing in [i+1..j-1] reads or writes dstB!
        let ok = true;
        for (let m = i + 1; m < j; m++) {
          if (touchesKey(insns[m], dstB)) { ok = false; break; }
        }
        if (ok) {
          pairMap.set(i, j);
          pairedSecondSet.add(j);
          break;
        }
      }
    }
    // 4) Fused 4-tap R32F shadow PCF grouping (matches all BFME2/RotWK/AotR 2x2 shadow PCF shaders!)
    const isR32fTex = (i) => {
      const ins = insns[i];
      if (ins.op !== 66 || ins.coissue || !liveOutMask[i] || sunkSet.has(i) || pairedSecondSet.has(i) || pairMap.has(i)) return false;
      if ((ins.ctrl & 3) !== 0) return false;
      const sn = ins.args[2] & 0xf;
      return getKind(sn) === '2d' && (desc.ch?.[sn] ?? 4) === 1;
    };
    for (let i = 0; i + 3 < n; i++) {
      if (!isR32fTex(i) || !isR32fTex(i + 1) || !isR32fTex(i + 2) || !isR32fTex(i + 3)) continue;
      const sn = insns[i].args[2] & 0xf;
      if ((insns[i + 1].args[2] & 0xf) !== sn || (insns[i + 2].args[2] & 0xf) !== sn || (insns[i + 3].args[2] & 0xf) !== sn) continue;
      // Ensure distinct destinations and no earlier destination read as a later tap's coord
      const dsts = [regKey(insns[i].args[0]), regKey(insns[i + 1].args[0]), regKey(insns[i + 2].args[0]), regKey(insns[i + 3].args[0])];
      if (new Set(dsts).size !== 4) continue;
      const coords = [regKey(insns[i].args[1]), regKey(insns[i + 1].args[1]), regKey(insns[i + 2].args[1]), regKey(insns[i + 3].args[1])];
      let hazard = false;
      for (let a = 0; a < 4; a++) for (let b = a + 1; b < 4; b++) if (dsts[a] === coords[b]) hazard = true;
      if (hazard) continue;
      pcf4Map.set(i, [i + 1, i + 2, i + 3]);
      pcf4SkipSet.add(i + 1); pcf4SkipSet.add(i + 2); pcf4SkipSet.add(i + 3);
      i += 3;
    }
  } else if (!is14 && desc.texAlias) {
    const isPairable1 = (i) => {
      const ins = insns[i];
      if (ins.op !== 66 || ins.coissue || !liveOutMask[i] || sunkSet.has(i) || pairedSecondSet.has(i) || pairMap.has(i)) return false;
      const sn = ins.args[0] & 7;
      return !desc.projected?.[sn] && getKind(sn) === '2d' && !desc.fl?.[sn] && (desc.ch?.[sn] ?? 4) === 4;
    };
    for (let i = 0; i < n; i++) {
      if (!isPairable1(i)) continue;
      const snA = insns[i].args[0] & 7, aliasA = desc.texAlias[snA], dstA = regKey(insns[i].args[0]);
      for (let j = i + 1; j < n; j++) {
        if (!isPairable1(j)) continue;
        const snB = insns[j].args[0] & 7;
        if (desc.texAlias[snB] !== aliasA) continue;
        const dstB = regKey(insns[j].args[0]);
        if (dstB === dstA) continue;
        let ok = true;
        for (let m = i + 1; m < j; m++) {
          if (touchesKey(insns[m], dstB)) { ok = false; break; }
        }
        if (ok) {
          pairMap.set(i, j);
          pairedSecondSet.add(j);
          break;
        }
      }
    }
  }

  // 5) Early zero-multiplier hoist (e.g. BFME2/RotWK/AotR shroud `texld r0, t4, s2; mul r0.xyz, r1, r0.xxxx; mov oC0, r0`):
  // When final oC0.rgb is multiplied by an immutable-t# 2D RGBA8 texture and all 4 lanes of the sampled mask are 0,
  // skip ALL other textures (aniso 8x, 4-tap PCF, trilinear) and ALL ALU ops — 100% bit-exact!
  let earlyZeroMul = null;
  if (sm2 && (!desc.alphaTest || desc.alphaTest === 8)) {
    let hasKillOrDepth = false, lastOutIdx = -1, outWriteCount = 0;
    for (let i = 0; i < n; i++) {
      const ins = insns[i];
      if (ins.op === 65 || ins.op === 87) { hasKillOrDepth = true; break; }
      if (!NO_DST_OPS.has(ins.op) && ins.op !== 31 && ins.op !== 81 && ins.op !== 48 && ins.op !== 47 && ins.op !== 0 && liveOutMask[i]) {
        const dt = ins.args[0];
        if (regType(dt) === 9) { hasKillOrDepth = true; break; }
        if (regKey(dt) === outKey) { lastOutIdx = i; outWriteCount++; }
      }
    }
    if (!hasKillOrDepth && outWriteCount === 1 && lastOutIdx >= 0) {
      const outIns = insns[lastOutIdx];
      const outDm = dstWriteMask(outIns.args[0]);
      let mulIdx = -1, alphaTok = -1, okAlpha = !outAlphaLive;
      if (outIns.op === 5 && (outDm & 7) === 7 && !outAlphaLive) {
        mulIdx = lastOutIdx;
      } else if (outIns.op === 1 && (outDm & 7) === 7 && regType(outIns.args[1]) === 0 && ((outIns.args[1] >> 24) & 0xf) === 0
        && ((outIns.args[1] >> 16) & 0x3f) === 0x24) {
        const rOutK = regKey(outIns.args[1]);
        for (let i = lastOutIdx - 1; i >= 0; i--) {
          const ins = insns[i];
          if (NO_DST_OPS.has(ins.op) || ins.op === 31 || ins.op === 81 || ins.op === 48 || ins.op === 47 || ins.op === 0 || !liveOutMask[i]) continue;
          if (regKey(ins.args[0]) !== rOutK) continue;
          const dm = dstWriteMask(ins.args[0]);
          if (mulIdx < 0 && (dm & 7)) {
            if (ins.op === 5 && (dm & 7) === 7) mulIdx = i;
            else break;
          }
          if (!okAlpha && (dm & 8)) {
            const aSwz = (outIns.args[1] >> 22) & 3;
            if (aSwz === 3 && ins.op === 1 && (regType(ins.args[1]) === 1 || regType(ins.args[1]) === 2)) {
              alphaTok = ins.args[1]; okAlpha = true;
            } else break;
          }
        }
      }
      if (mulIdx >= 0 && okAlpha) {
        const mIns = insns[mulIdx];
        for (const cand of [mIns.args[1], mIns.args[2]]) {
          if (regType(cand) !== 0) continue;
          const mod = (cand >> 24) & 0xf;
          if (mod !== 0 && mod !== 1 && mod !== 11) continue;
          const cKey = regKey(cand);
          let texIdx = -1;
          for (let j = mulIdx - 1; j >= 0; j--) {
            const ins = insns[j];
            if (NO_DST_OPS.has(ins.op) || ins.op === 31 || ins.op === 81 || ins.op === 48 || ins.op === 47 || ins.op === 0 || !liveOutMask[j]) continue;
            if (regKey(ins.args[0]) !== cKey) continue;
            if (ins.op === 66 && (ins.ctrl & 3) === 0 && regType(ins.args[1]) === 3
              && !sunkSet.has(j) && !pairMap.has(j) && !pairedSecondSet.has(j) && !pcf4Map.has(j) && !pcf4SkipSet.has(j)) {
              const sn = ins.args[2] & 0xf;
              if (getKind(sn) === '2d' && !desc.fl?.[sn] && (desc.ch?.[sn] ?? 4) === 4) texIdx = j;
            }
            break;
          }
          if (texIdx >= 0) {
            const tIns = insns[texIdx];
            const swz = [(cand >> 16) & 3, (cand >> 18) & 3, (cand >> 20) & 3];
            let checkMask = 0;
            for (let m = 0; m < 3; m++) checkMask |= 0xff << (swz[m] * 8);
            earlyZeroMul = { texIdx, sn: tIns.args[2] & 0xf, coordTok: tIns.args[1], checkMask: checkMask | 0, outAlphaLive, alphaTok };
            break;
          }
        }
      }
    }
  }

  return { liveOutMask, sinkMap, sunkSet, pairMap, pairedSecondSet, pcf4Map, pcf4SkipSet, earlyZeroMul, straightLine: true };
}

function emitCmpF32x4(c, cmpFn, emitA, emitB) {
  switch (cmpFn) {
    case 1: c.i32x4const(0); break;
    case 2: emitA(); emitB(); c.f32x4lt(); break;
    case 3: emitA(); emitB(); c.f32x4eq(); break;
    case 4: emitA(); emitB(); c.f32x4le(); break;
    case 5: emitA(); emitB(); c.f32x4gt(); break;
    case 6: emitA(); emitB(); c.f32x4ne(); break;
    case 7: emitA(); emitB(); c.f32x4ge(); break;
    default: c.i32x4const(-1); break;
  }
}

function emitCmpI32x4(c, cmpFn, emitA, emitB) {
  switch (cmpFn) {
    case 1: c.i32x4const(0); break;
    case 2: emitA(); emitB(); c.i32x4lt_s(); break;
    case 3: emitA(); emitB(); c.i32x4eq(); break;
    case 4: emitA(); emitB(); c.i32x4le_s(); break;
    case 5: emitA(); emitB(); c.i32x4gt_s(); break;
    case 6: emitA(); emitB(); c.i32x4ne(); break;
    case 7: emitA(); emitB(); c.i32x4ge_s(); break;
    default: c.i32x4const(-1); break;
  }
}

/**
 * Compile a complete fused pixel pipeline WASM module (`rast_tri`).
 */
export function compilePsPipeline(desc, shared, log = null) {
  const analysis = analyzePsPipeline(desc);
  const { varOffs, varIndex, varUses, depthStencilOnly, intFF, intSM, usesPair, usesPcf4, writesODepth, usesTexKill, uses2D, usesR32F, usesGen2D, usesCube, usesVol, usesMath } = analysis;

  const mod = new ModuleBuilder();
  mod.importMemory('env', 'mem', MIN_PAGES, MAX_PAGES, shared);

  let fnLog2 = -1, fnExp2 = -1, fnPow = -1, fnSin = -1, fnCos = -1;
  if (usesMath) {
    fnLog2 = addLog2Func(mod);
    fnExp2 = addExp2Func(mod);
    fnPow = addPowFunc(mod, fnLog2, fnExp2);
    fnSin = addSinFunc(mod);
    fnCos = addCosFunc(mod, fnSin);
  }
  let fnLevel = -1, fnLevelAxis = -1, fnLvlPair = -1, fnTrilin = -1, fnPacked2D = -1, fnPackedPair = -1, fnUnpack = -1, fnSample2D = -1, fnSampleR32f = -1, fnSampleR32f4x = -1, fnSampleCube = -1, fnSampleVol = -1;
  const intFFCanPair01 = intFF && desc.stages?.length >= 2 && desc.stages[0]?.bound && desc.stages[1]?.bound && desc.stages[1].colorOp !== TOP.DISABLE;
  const intFFAliasPair01 = intFFCanPair01 && desc.texAlias?.[1] === 0;
  if (uses2D || usesCube || usesVol) {
    if ((!intFF && !intSM) || usesCube || usesVol) fnUnpack = addUnpackRgba8ToF32(mod);
    if (uses2D) {
      fnLevel = addSampleLevelRgba8(mod);
      if (desc.is2D && (intFF || intSM)) fnLevelAxis = addSampleLevel2dAxisRgba8(mod);
      fnTrilin = addSampleLevelTrilinRgba8(mod, fnLevel);
      fnPacked2D = addSample2dRgba8Packed(mod, fnLevel, fnTrilin);
      if (intFFCanPair01 || (usesPair && !intFF)) fnLvlPair = addSampleLevelPairRgba8(mod, fnLevel);
      if (intFFAliasPair01 || (usesPair && !intFF)) fnPackedPair = addSample2dPairRgba8(mod, fnLevel, fnPacked2D, fnLvlPair);
      if (usesGen2D) fnSample2D = addSample2dF32(mod, fnPacked2D, fnUnpack);
    }
    if (usesCube) fnSampleCube = addSampleCubeF32(mod, fnUnpack);
    if (usesVol) fnSampleVol = addSampleVolF32(mod, fnUnpack);
  }
  if (usesR32F) {
    fnSampleR32f = addSampleR32fT4(mod);
    if (usesPcf4 && !intFF && !intSM) fnSampleR32f4x = addSampleR32f4x(mod, fnSampleR32f);
  }

  // ---- Main exported function: rast_tri(triPtr, tileBufPtr, tileX, tileY, fullCover)
  const c = new SoftCode(8192);
  // Params: 0:triPtr, 1:tileBuf, 2:tileX, 3:tileY, 4:fullCover
  const L = new LocalAlloc(5);
  const dsPtr = L.i32(), flags = L.i32();
  const minX = L.i32(), minY = L.i32(), maxX = L.i32(), maxY = L.i32();
  const bx0 = L.i32(), bx1 = L.i32(), by0 = L.i32(), by1 = L.i32(), bx = L.i32(), by = L.i32();
  const qdx = L.i32(), qdy = L.i32(), qx = L.i32(), qy = L.i32(), px = L.i32(), py = L.i32(), qIdx = L.i32();
  const x0_4 = L.i32(), y0_4 = L.i32(), x1_4 = L.i32(), y1_4 = L.i32(), x2_4 = L.i32(), y2_4 = L.i32();
  const stepX0 = L.i32(), stepY0 = L.i32(), stepX1 = L.i32(), stepY1 = L.i32(), stepX2 = L.i32(), stepY2 = L.i32();
  const e0Tile = L.i32(), e1Tile = L.i32(), e2Tile = L.i32();
  const blkMax0 = L.i32(), blkMin0 = L.i32(), blkMax1 = L.i32(), blkMin1 = L.i32(), blkMax2 = L.i32(), blkMin2 = L.i32();
  const e0B = L.i32(), e1B = L.i32(), e2B = L.i32(), blkFull = L.i32();
  const eStep0 = L.v128(), eStep1 = L.v128(), eStep2 = L.v128();
  const baseOffX = L.f32(), baseOffY = L.f32();
  const zTile = L.f32(), dzdx = L.f32(), dzdy = L.f32();
  const rhwTile = L.f32(), drhwdx = L.f32(), drhwdy = L.f32(), triMinZ = L.f32(), triMaxZ = L.f32();
  const e64 = L.i64(), tmpI = L.i32(), tmpF = L.f32(), bIdx = L.i32(), blockZChanged = L.i32();
  const blkInBbox = L.i32(), isRhwConst = L.i32();
  const covMask = L.v128(), liveMask = L.v128(), z4 = L.v128(), oldZ4 = L.v128();
  const ox4 = L.v128(), oy4 = L.v128(), rhw4 = L.v128(), w4 = L.v128(), w4Const = L.v128();
  const resR = L.v128(), resG = L.v128(), resB = L.v128(), resA = L.v128();
  const t0 = L.v128(), t1 = L.v128(), t2 = L.v128(), t3 = L.v128();
  const srcPk = L.v128(), dstPk = L.v128(), cAddr = L.i32(), zAddr = L.i32();
  const zTileV = L.v128(), dzdxV = L.v128(), dzdyV = L.v128();
  const rhwTileV = L.v128(), drhwdxV = L.v128(), drhwdyV = L.v128();
  // Only hoist varying planes into v128 locals when small (<= 8, incl. 4-tap bloom), intFF, or fused intSM (<= 12)!
  const hoistVaryings = intFF || varOffs.length <= 8 || (analysis.fuseMulCount > 0 && varOffs.length <= 12);
  const ox4Ref = hoistVaryings ? -1 : L.v128();
  const oy4Ref = hoistVaryings ? -1 : L.v128();
  const wMul4 = hoistVaryings ? -1 : L.v128();
  const varEvalTmp = hoistVaryings ? -1 : L.v128();
  // In lazy mode (!hoistVaryings), cache ONLY multi-use varyings (e.g. t0.xy, t7.xy in gob4ki) up to 6 locals!
  const cachedVars = new Map();
  if (!hoistVaryings && !depthStencilOnly) {
    const multi = [...varUses.entries()].filter(([off, cnt]) => cnt >= 2 && varIndex.has(off))
      .sort((a, b) => b[1] - a[1]).slice(0, 6);
    for (const [off] of multi) cachedVars.set(off, L.v128());
  }

  const canEarlyZ = desc.hasDepth && desc.zEnable && !writesODepth;
  const zLessLike = desc.zFunc === 2 || desc.zFunc === 4;
  const zGreaterLike = desc.zFunc === 5 || desc.zFunc === 7;
  const useHiZ = canEarlyZ && (zLessLike || zGreaterLike);
  const stCanHiZ = desc.stencilEnable ? L.i32() : -1;
  const stFastZPass = desc.stencilEnable ? L.i32() : -1;

  // Load TriData min/max Z for coarse tile Hi-Z reject
  c.get(0).f32load(TRI.MIN_Z).set(triMinZ);
  c.get(0).f32load(TRI.MAX_Z).set(triMaxZ);
  c.get(0).i32load(TRI.DRAW_STATE).set(dsPtr);
  c.get(0).i32load(TRI.FLAGS).set(flags);

  // Pre-decode SIMD Stencil state ONCE (before Hi-Z reject so Z-pass shadow volumes get Hi-Z culling too!)
  let stAddr, stOldV, stNewV, stRefV, stMaskV, stRefMaskedV, stWMaskV, stInvWMaskV;
  let stFunc, stSFail, stZFail, stZPass, stOps;
  if (desc.stencilEnable) {
    stAddr = L.i32(); stOldV = L.v128(); stNewV = L.v128();
    stRefV = L.v128(); stMaskV = L.v128(); stRefMaskedV = L.v128(); stWMaskV = L.v128(); stInvWMaskV = L.v128();
    stFunc = L.i32(); stSFail = L.i32(); stZFail = L.i32(); stZPass = L.i32(); stOps = L.i32();
    if (desc.twoSidedStencil) {
      c.get(flags).i32(TRI_FLAG.BACKFACE).and().if_(T.i32);
      c.get(dsPtr).i32load(DRAW_PS.CCW_STENCIL);
      c.else_();
      c.get(dsPtr).i32load(DRAW_PS.STENCIL_OPS);
      c.end().set(stOps);
    } else {
      c.get(dsPtr).i32load(DRAW_PS.STENCIL_OPS).set(stOps);
    }
    c.get(stOps).i32(0xff).and().set(stFunc);
    c.get(stOps).i32(8).shr_u().i32(0xff).and().set(stSFail);
    c.get(stOps).i32(16).shr_u().i32(0xff).and().set(stZFail);
    c.get(stOps).i32(24).shr_u().i32(0xff).and().set(stZPass);
    // Hi-Z rejection is 100% exact when neither sFail nor zFail modifies stencil (e.g. Z-pass shadow volumes)!
    c.get(stSFail).i32(1).eq().get(stZFail).i32(1).eq().and().set(stCanHiZ);
    c.get(stCanHiZ).get(stFunc).i32(8).eq().and().set(stFastZPass);
  }

  const HIZ_EPS = 1e-5; // Conservative margin so FMA vs non-FMA plane rounding never falsely rejects second passes!
  if (useHiZ) {
    if (desc.stencilEnable) c.get(stCanHiZ).if_();
    if (zLessLike) {
      c.get(triMinZ).f32c(HIZ_EPS).f32sub().get(1).f32load(TILE_ZMINMAX_OFF);
      if (desc.zFunc === 2) c.f32ge(); else c.f32gt();
      c.if_(); c.return_(); c.end();
    } else {
      c.get(triMaxZ).f32c(HIZ_EPS).f32add().get(1).f32load(TILE_ZMINMAX_OFF + 4);
      if (desc.zFunc === 5) c.f32le(); else c.f32lt();
      c.if_(); c.return_(); c.end();
    }
    if (desc.stencilEnable) c.end();
  }

  c.get(0).i32load16u(TRI.MIN_XY).set(minX);
  c.get(0).i32load16u(TRI.MIN_XY + 2).set(minY);
  c.get(0).i32load16u(TRI.MAX_XY).set(maxX);
  c.get(0).i32load16u(TRI.MAX_XY + 2).set(maxY);

  // Clamp triangle bbox to this 32x32 tile -> 4x4 block bounds [0..7]
  c.get(minX).get(2).sub().tee(tmpI).i32(0).lt_s().if_(); c.i32(0).set(tmpI); c.end();
  c.get(tmpI).i32(2).shr_s().set(bx0);
  c.get(maxX).get(2).sub().tee(tmpI).i32(31).gt_s().if_(); c.i32(31).set(tmpI); c.end();
  c.get(tmpI).i32(2).shr_s().set(bx1);
  c.get(bx0).get(bx1).gt_s().if_(); c.return_(); c.end();

  c.get(minY).get(3).sub().tee(tmpI).i32(0).lt_s().if_(); c.i32(0).set(tmpI); c.end();
  c.get(tmpI).i32(2).shr_s().set(by0);
  c.get(maxY).get(3).sub().tee(tmpI).i32(31).gt_s().if_(); c.i32(31).set(tmpI); c.end();
  c.get(tmpI).i32(2).shr_s().set(by1);
  c.get(by0).get(by1).gt_s().if_(); c.return_(); c.end();

  // Pre-shift plane equations to tile origin (tileX, tileY) ONCE per tile-tri!
  c.get(2).f32convert_i32_s().get(0).f32load(TRI.REF_X).f32sub().set(baseOffX);
  c.get(3).f32convert_i32_s().get(0).f32load(TRI.REF_Y).f32sub().set(baseOffY);

  if (desc.hasDepth) {
    c.get(0).f32load(TRI.DZDX).set(dzdx);
    c.get(0).f32load(TRI.DZDY).set(dzdy);
    c.get(0).f32load(TRI.Z0)
      .get(baseOffX).get(dzdx).f32mul().f32add()
      .get(baseOffY).get(dzdy).f32mul().f32add().set(zTile);
    c.get(zTile).f32x4splat().set(zTileV);
    c.get(dzdx).f32x4splat().set(dzdxV);
    c.get(dzdy).f32x4splat().set(dzdyV);
  }

  const needW = !depthStencilOnly && (varOffs.length > 0 || (desc.fog >= 1 && desc.fog <= 3));
  if (needW) {
    c.get(flags).i32(TRI_FLAG.RHW_CONST).and().i32(0).ne().set(isRhwConst);
    c.get(0).f32load(TRI.DRHWDX).set(drhwdx);
    c.get(0).f32load(TRI.DRHWDY).set(drhwdy);
    c.get(0).f32load(TRI.RHW0)
      .get(baseOffX).get(drhwdx).f32mul().f32add()
      .get(baseOffY).get(drhwdy).f32mul().f32add().set(rhwTile);
    c.get(rhwTile).f32x4splat().set(rhwTileV);
    c.get(drhwdx).f32x4splat().set(drhwdxV);
    c.get(drhwdy).f32x4splat().set(drhwdyV);
    c.get(isRhwConst).if_();
      c.f32c(1.0).get(0).f32load(TRI.RHW0).f32div().f32x4splat().set(w4Const);
    c.end();
  }

  // Hoist varying plane coefficients ONLY when small (<= 6) or intFF; larger SM shaders stream directly from TriData!
  const varTileV = [], varDxV = [], varDyV = [], varDxF = [], varDyF = [], varLocs = [];
  if (hoistVaryings) {
    for (let k = 0; k < varOffs.length; k++) {
      const pBase = TRI.HEADER_BYTES + k * 12;
      const isFlatColor = desc.flat && varOffs[k] >= 16 && varOffs[k] < 48;
      const vt = L.v128(), vdx = L.v128(), vdy = L.v128(), vl = L.v128();
      const sdx = L.f32(), sdy = L.f32();
      varTileV.push(vt); varDxV.push(vdx); varDyV.push(vdy); varDxF.push(sdx); varDyF.push(sdy); varLocs.push(vl);
      if (isFlatColor) {
        c.get(0).v128load32splat(pBase).set(vt);
        c.f32c(0).set(sdx); c.f32c(0).set(sdy);
      } else {
        c.get(0).f32load(pBase + 4).set(sdx);
        c.get(0).f32load(pBase + 8).set(sdy);
        c.get(0).f32load(pBase)
          .get(baseOffX).get(sdx).f32mul().f32add()
          .get(baseOffY).get(sdy).f32mul().f32add()
          .f32x4splat().set(vt);
        c.get(sdx).f32x4splat().set(vdx);
        c.get(sdy).f32x4splat().set(vdy);
      }
    }
  }

  // Setup exact i64->clamped-i32 edge equations at tile origin + 4x4 block reject/full deltas (skip if fullCover!)
  c.get(4).eqz().if_();
    c.get(0).i32load(TRI.X0_4).set(x0_4); c.get(0).i32load(TRI.Y0_4).set(y0_4);
    c.get(0).i32load(TRI.X1_4).set(x1_4); c.get(0).i32load(TRI.Y1_4).set(y1_4);
    c.get(0).i32load(TRI.X2_4).set(x2_4); c.get(0).i32load(TRI.Y2_4).set(y2_4);
    const setupEdge = (xa, ya, xb, yb, biasBit, sX, sY, eTile, eStep, bMax, bMin) => {
      c.get(ya).get(yb).sub().i32(4).shl().set(sX);
      c.get(xb).get(xa).sub().i32(4).shl().set(sY);
      c.get(xb).get(xa).sub().extend_s().get(3).i32(4).shl().get(ya).sub().extend_s().i64mul()
        .get(ya).get(yb).sub().extend_s().get(2).i32(4).shl().get(xa).sub().extend_s().i64mul().i64add();
      c.get(flags).i32(biasBit).and().if_(T.i64); c.i64(-1); c.else_(); c.i64(0); c.end().i64add().tee(e64);
      c.i64(0x20000000).i64gt_s().if_(); c.i64(0x20000000).set(e64); c.end();
      c.get(e64).i64(-0x20000000).i64lt_s().if_(); c.i64(-0x20000000).set(e64); c.end();
      c.get(e64).wrap().set(eTile);
      c.i32x4const(0).get(sX).i32x4replacelane(1).get(sY).i32x4replacelane(2)
        .get(sX).get(sY).add().i32x4replacelane(3).set(eStep);
      // 4x4 block corner deltas: max/min of dx*sX + dy*sY for dx,dy in {0, 3}
      c.get(sX).i32(3).mul().tee(tmpI).i32(0).gt_s().if_(T.i32); c.get(tmpI); c.else_(); c.i32(0); c.end()
        .get(sY).i32(3).mul().tee(tmpI).i32(0).gt_s().if_(T.i32); c.get(tmpI); c.else_(); c.i32(0); c.end()
        .add().set(bMax);
      c.get(sX).i32(3).mul().tee(tmpI).i32(0).lt_s().if_(T.i32); c.get(tmpI); c.else_(); c.i32(0); c.end()
        .get(sY).i32(3).mul().tee(tmpI).i32(0).lt_s().if_(T.i32); c.get(tmpI); c.else_(); c.i32(0); c.end()
        .add().set(bMin);
    };
    setupEdge(x0_4, y0_4, x1_4, y1_4, TRI_FLAG.BIAS0, stepX0, stepY0, e0Tile, eStep0, blkMax0, blkMin0);
    setupEdge(x1_4, y1_4, x2_4, y2_4, TRI_FLAG.BIAS1, stepX1, stepY1, e1Tile, eStep1, blkMax1, blkMin1);
    setupEdge(x2_4, y2_4, x0_4, y0_4, TRI_FLAG.BIAS2, stepX2, stepY2, e2Tile, eStep2, blkMax2, blkMin2);
  c.end();

  const getVar = (off, defVal = 0.0) => {
    const idx = varIndex.get(off);
    if (idx === undefined) { c.f32x4const(defVal); return; }
    if (hoistVaryings) { c.get(varLocs[idx]); return; }
    const cached = cachedVars.get(off);
    if (cached !== undefined) { c.get(cached); return; }
    const pBase = TRI.HEADER_BYTES + idx * 12;
    const isFlatColor = desc.flat && off >= 16 && off < 48;
    if (isFlatColor) { c.get(0).v128load32splat(pBase); return; }
    c.fma(() => c.get(ox4Ref), () => c.get(0).v128load32splat(pBase + 4), () => c.get(0).v128load32splat(pBase)).set(varEvalTmp);
    c.fma(() => c.get(oy4Ref), () => c.get(0).v128load32splat(pBase + 8), () => c.get(varEvalTmp)).get(wMul4).f32x4mul();
  };

  // Pre-allocate pixel shader locals & hoist constant diffuse / RHW_CONST per-stage LOD / Q15 SM constants!
  const psRes = depthStencilOnly ? null
    : intFF ? prepareIntFFLocals(desc, L, c, dsPtr, isRhwConst, varIndex, varTileV, varDxF, varDyF)
    : intSM ? prepareIntSMLocals(desc, L, c, dsPtr, isRhwConst, varIndex, hoistVaryings ? varTileV : null, varDxF, varDyF)
    : preparePsLocals(desc, L, c, dsPtr);

  // Pre-splat SIMD Stencil masks ONCE outside the block/quad loops!
  if (desc.stencilEnable) {
    c.get(dsPtr).i32load(DRAW_PS.STENCIL_REF).tee(tmpI).i32x4splat().set(stRefV);
    c.get(dsPtr).i32load(DRAW_PS.STENCIL_MASK).i32x4splat().set(stMaskV);
    c.get(stRefV).get(stMaskV).v128and().set(stRefMaskedV);
    c.get(dsPtr).i32load(DRAW_PS.STENCIL_WMASK).tee(tmpI).i32x4splat().set(stWMaskV);
    c.get(tmpI).i32(-1).xor().i32x4splat().set(stInvWMaskV);
  }

  // ---- 4x4 Block Loops (by0..by1, bx0..bx1)
  c.get(by0).set(by);
  const lpBy = c.loop();
  c.get(bx0).set(bx);
  const lpBx = c.loop();

  const skipBlock = c.block();
  // 4x4 Block Edge Trivial-Reject + Full-Cover detection (rejects ~60-75% of diagonal/shadow-volume blocks!)
  c.get(4).if_();
    c.i32(1).set(blkFull);
    c.i32(1).set(blkInBbox);
  c.else_();
    c.get(e0Tile).get(bx).i32(2).shl().get(stepX0).mul().add().get(by).i32(2).shl().get(stepY0).mul().add().tee(e0B)
      .get(blkMax0).add().i32(0).lt_s().br_if(skipBlock);
    c.get(e1Tile).get(bx).i32(2).shl().get(stepX1).mul().add().get(by).i32(2).shl().get(stepY1).mul().add().tee(e1B)
      .get(blkMax1).add().i32(0).lt_s().br_if(skipBlock);
    c.get(e2Tile).get(bx).i32(2).shl().get(stepX2).mul().add().get(by).i32(2).shl().get(stepY2).mul().add().tee(e2B)
      .get(blkMax2).add().i32(0).lt_s().br_if(skipBlock);
    c.get(2).get(bx).i32(2).shl().add().tee(px).get(minX).ge_s()
      .get(px).i32(3).add().get(maxX).le_s().and()
      .get(3).get(by).i32(2).shl().add().tee(py).get(minY).ge_s().and()
      .get(py).i32(3).add().get(maxY).le_s().and()
      .tee(blkInBbox)
      .get(e0B).get(blkMin0).add()
      .get(e1B).get(blkMin1).add().or()
      .get(e2B).get(blkMin2).add().or()
      .i32(0).ge_s().and().set(blkFull);
  c.end();

  c.get(by).i32(3).shl().get(bx).or().i32(2).shl().set(bIdx);

  // Block-level Hi-Z reject using pre-shifted zTile!
  if (useHiZ) {
    if (desc.stencilEnable) c.get(stCanHiZ).if_();
    c.get(zTile)
      .get(bx).i32(2).shl().f32convert_i32_s().get(dzdx).f32mul().f32add()
      .get(by).i32(2).shl().f32convert_i32_s().get(dzdy).f32mul().f32add()
      .set(tmpF);
    if (zLessLike) {
      c.get(tmpF)
        .get(dzdx).f32c(3.0).f32mul().f32c(0.0).f32min().f32add()
        .get(dzdy).f32c(3.0).f32mul().f32c(0.0).f32min().f32add()
        .get(triMinZ).f32max().f32c(HIZ_EPS).f32sub()
        .get(1).get(bIdx).add().f32load(TILE_HIZ_MAX_OFF);
      if (desc.zFunc === 2) c.f32ge(); else c.f32gt();
      c.br_if(skipBlock);
    } else {
      c.get(tmpF)
        .get(dzdx).f32c(3.0).f32mul().f32c(0.0).f32max().f32add()
        .get(dzdy).f32c(3.0).f32mul().f32c(0.0).f32max().f32add()
        .get(triMaxZ).f32min().f32c(HIZ_EPS).f32add()
        .get(1).get(bIdx).add().f32load(TILE_HIZ_MIN_OFF);
      if (desc.zFunc === 5) c.f32le(); else c.f32lt();
      c.br_if(skipBlock);
    }
    if (desc.stencilEnable) c.end();
  }

  if (desc.hasDepth && desc.zWrite) c.i32(0).set(blockZChanged);

  // ---- Compact 2x2 Quad Loop inside 4x4 Block (1 copy of PS body -> fits Zen 2's 32 KiB L1I cache!)
  c.i32(0).set(qdy);
  const lpQy = c.loop();
  c.i32(0).set(qdx);
  const lpQx = c.loop();

  const skipQuad = c.block();
  c.get(bx).i32(1).shl().get(qdx).add().set(qx);
  c.get(by).i32(1).shl().get(qdy).add().set(qy);
  c.get(qy).i32(4).shl().get(qx).or().set(qIdx);

  // 1. Coverage mask (instant -1 on full-cover 4x4 blocks; incremental from e0B/e1B/e2B otherwise!)
  c.get(blkFull).if_();
    c.i32x4const(-1).set(covMask);
  c.else_();
    c.get(blkInBbox).eqz().if_();
      c.get(2).get(qx).i32(1).shl().add().set(px);
      c.get(3).get(qy).i32(1).shl().add().set(py);
      c.get(px).i32(1).add().get(minX).lt_s()
        .get(px).get(maxX).gt_s().or()
        .get(py).i32(1).add().get(minY).lt_s().or()
        .get(py).get(maxY).gt_s().or().br_if(skipQuad);
    c.end();
    const evalEdgeQ = (eBlk, sX, sY, eStep) => {
      c.get(eBlk).get(qdx).get(sX).mul().get(qdy).get(sY).mul().add().i32(1).shl().add()
        .i32x4splat().get(eStep).i32x4add();
    };
    evalEdgeQ(e0B, stepX0, stepY0, eStep0);
    evalEdgeQ(e1B, stepX1, stepY1, eStep1); c.v128or();
    evalEdgeQ(e2B, stepX2, stepY2, eStep2); c.v128or();
    c.i32x4const(0).i32x4ge_s().set(covMask);
    c.get(blkInBbox).eqz().if_();
      c.get(px).i32x4splat().i32x4const(0, 1, 0, 1).i32x4add().tee(t0)
        .get(minX).i32x4splat().i32x4ge_s()
        .get(t0).get(maxX).i32x4splat().i32x4le_s().v128and()
        .get(py).i32x4splat().i32x4const(0, 0, 1, 1).i32x4add().tee(t1)
        .get(minY).i32x4splat().i32x4ge_s().v128and()
        .get(t1).get(maxY).i32x4splat().i32x4le_s().v128and()
        .get(covMask).v128and().set(covMask);
    c.end();
    c.get(covMask).v128anytrue().eqz().br_if(skipQuad);
  c.end();

  // Local tile-relative quad pixel offsets (ox4, oy4 in [0..31])
  if (desc.hasDepth || !depthStencilOnly) {
    c.get(qx).i32(1).shl().f32convert_i32_s().f32x4splat().f32x4const(0, 1, 0, 1).f32x4add().set(ox4);
    c.get(qy).i32(1).shl().f32convert_i32_s().f32x4splat().f32x4const(0, 0, 1, 1).f32x4add().set(oy4);
  }

  // 2. Depth evaluation & Early-Z / SIMD Stencil test
  c.get(covMask).set(liveMask);
  if (desc.hasDepth) {
    c.get(1).i32(TILE_DEPTH_OFF).add().get(qIdx).i32(4).shl().add().set(zAddr);
    c.fma(() => c.get(ox4), () => c.get(dzdxV), () => c.get(zTileV)).set(z4);
    c.fma(() => c.get(oy4), () => c.get(dzdyV), () => c.get(z4)).f32x4sat().set(z4);
    if (desc.zEnable || desc.zWrite) c.get(zAddr).v128load(0).set(oldZ4);
  }

  // Defer stencil test/write until after texkill & alphaTest whenever either can discard fragments (or PS writes oDepth)!
  const deferStencil = desc.stencilEnable && ((desc.alphaTest && desc.alphaTest !== 8) || usesTexKill || writesODepth);
  const emitApplyStencilOp = (opLoc, maskEmit) => {
    c.get(opLoc).i32(1).ne().if_();
      maskEmit(); c.tee(t3).v128anytrue().if_();
        c.get(opLoc).i32(2).eq().if_(T.v128); c.i32x4const(0);
        c.else_(); c.get(opLoc).i32(3).eq().if_(T.v128); c.get(stRefV);
        c.else_(); c.get(opLoc).i32(4).eq().if_(T.v128); c.get(stOldV).i32x4const(1).i32x4add().i32x4const(255).i32x4min_s();
        c.else_(); c.get(opLoc).i32(5).eq().if_(T.v128); c.get(stOldV).i32x4const(1).i32x4sub().i32x4const(0).i32x4max_s();
        c.else_(); c.get(opLoc).i32(6).eq().if_(T.v128); c.get(stOldV).i32x4const(0xff).v128xor();
        c.else_(); c.get(opLoc).i32(7).eq().if_(T.v128); c.get(stOldV).i32x4const(1).i32x4add().i32x4const(0xff).v128and();
        c.else_(); c.get(stOldV).i32x4const(1).i32x4sub().i32x4const(0xff).v128and();
        c.end().end().end().end().end().end();
        c.get(stNewV).get(t3).i32x4select().set(stNewV);
      c.end();
    c.end();
  };
  const emitEvalStencilFunc = (dstMask) => {
    c.get(stOldV).get(stMaskV).v128and().set(t2);
    c.get(stFunc).i32(8).eq().if_(T.v128); c.i32x4const(-1);
    c.else_(); c.get(stFunc).i32(1).eq().if_(T.v128); c.i32x4const(0);
    c.else_(); c.get(stFunc).i32(3).eq().if_(T.v128); c.get(stRefMaskedV).get(t2).i32x4eq();
    c.else_(); c.get(stFunc).i32(6).eq().if_(T.v128); c.get(stRefMaskedV).get(t2).i32x4ne();
    c.else_(); c.get(stFunc).i32(2).eq().if_(T.v128); c.get(stRefMaskedV).get(t2).i32x4lt_s();
    c.else_(); c.get(stFunc).i32(4).eq().if_(T.v128); c.get(stRefMaskedV).get(t2).i32x4le_s();
    c.else_(); c.get(stFunc).i32(5).eq().if_(T.v128); c.get(stRefMaskedV).get(t2).i32x4gt_s();
    c.else_(); c.get(stRefMaskedV).get(t2).i32x4ge_s();
    c.end().end().end().end().end().end().end().set(dstMask);
  };
  const emitStencilTestAndWrite = (maskLocal, testDepth) => {
    c.get(stCanHiZ).if_();
      if (testDepth) {
        emitCmpF32x4(c, desc.zFunc, () => c.get(z4), () => c.get(oldZ4));
        c.get(maskLocal).v128and().tee(liveMask);
        c.v128anytrue().eqz().br_if(skipQuad);
      } else if (maskLocal !== liveMask) {
        c.get(maskLocal).set(liveMask);
      }
      c.get(stFunc).i32(8).ne().get(stZPass).i32(1).ne().or().if_();
        c.get(1).i32(TILE_STENCIL_OFF).add().get(qIdx).i32(2).shl().add().set(stAddr);
        c.get(stAddr).v128load32zero(0).i16x8extend_low_i8x16_u().i32x4extend_low_i16x8_u().set(stOldV);
        c.get(stFunc).i32(8).ne().if_();
          emitEvalStencilFunc(t0);
          c.get(liveMask).get(t0).v128and().tee(liveMask);
          c.v128anytrue().eqz().br_if(skipQuad);
        c.end();
        c.get(stZPass).i32(1).ne().if_();
          c.get(stOldV).set(stNewV);
          emitApplyStencilOp(stZPass, () => c.get(liveMask));
          c.get(stOldV).get(stInvWMaskV).v128and().get(stNewV).get(stWMaskV).v128and().v128or().set(stNewV);
          c.get(stAddr).get(stNewV).get(stNewV).i16x8narrow_i32x4_u().tee(t2).get(t2).i8x16narrow_i16x8_u().i32x4extractlane(0).i32store(0);
        c.end();
      c.end();
    c.else_();
      c.get(1).i32(TILE_STENCIL_OFF).add().get(qIdx).i32(2).shl().add().set(stAddr);
      c.get(stAddr).v128load32zero(0).i16x8extend_low_i8x16_u().i32x4extend_low_i16x8_u().set(stOldV);
      const sPass = t0, zPass = t1;
      emitEvalStencilFunc(sPass);
      if (testDepth) {
        emitCmpF32x4(c, desc.zFunc, () => c.get(z4), () => c.get(oldZ4));
        c.set(zPass);
      } else {
        c.i32x4const(-1).set(zPass);
      }
      c.get(stSFail).i32(1).ne().get(stZFail).i32(1).ne().or().get(stZPass).i32(1).ne().or().if_();
        c.get(stOldV).set(stNewV);
        emitApplyStencilOp(stSFail, () => c.get(maskLocal).get(sPass).v128andnot());
        emitApplyStencilOp(stZFail, () => c.get(maskLocal).get(sPass).v128and().get(zPass).v128andnot());
        emitApplyStencilOp(stZPass, () => c.get(maskLocal).get(sPass).v128and().get(zPass).v128and());
        c.get(stOldV).get(stInvWMaskV).v128and().get(stNewV).get(stWMaskV).v128and().v128or().set(stNewV);
        c.get(stAddr).get(stNewV).get(stNewV).i16x8narrow_i32x4_u().tee(t2).get(t2).i8x16narrow_i16x8_u().i32x4extractlane(0).i32store(0);
      c.end();
      c.get(maskLocal).get(sPass).v128and().get(zPass).v128and().tee(liveMask);
      c.v128anytrue().eqz().br_if(skipQuad);
    c.end();
  };

  if (desc.stencilEnable && !deferStencil) {
    emitStencilTestAndWrite(covMask, canEarlyZ);
  } else if (deferStencil) {
    // Conservative read-only Early-Z reject BEFORE PS when sFail==KEEP && zFail==KEEP (never touches stencil!)
    if (canEarlyZ) {
      c.get(stCanHiZ).if_();
        emitCmpF32x4(c, desc.zFunc, () => c.get(z4), () => c.get(oldZ4));
        c.get(liveMask).v128and().v128anytrue().eqz().br_if(skipQuad);
      c.end();
    }
  } else if (canEarlyZ) {
    emitCmpF32x4(c, desc.zFunc, () => c.get(z4), () => c.get(oldZ4));
    c.get(liveMask).v128and().tee(liveMask);
    c.v128anytrue().eqz().br_if(skipQuad);
  }

  // ---- FAST PATH: Depth/Stencil-Only (colorMask == 0 && !alphaTest && !writesODepth)!
  if (depthStencilOnly) {
    if (desc.hasDepth && desc.zWrite) {
      c.get(zAddr).get(z4).get(oldZ4).get(liveMask).i32x4select().v128store(0);
      c.i32(1).set(blockZChanged);
    }
  } else {
    // Early-reject quads where DESTALPHA==0 for blendMode==9 (DESTALPHA/INVDESTALPHA, e.g. BFME1 water bump reflection!)
    // Exact when !zWrite && !stencilEnable && !alphaTest && !writesODepth && !usesTexKill (dstA==0 leaves color/Z/S unchanged!).
    if (desc.blendMode === 9 && desc.rtFmt <= RT_FMT.RGBA8_T4 && !desc.zWrite && !desc.stencilEnable
      && (!desc.alphaTest || desc.alphaTest === 8) && !writesODepth && !usesTexKill) {
      c.get(1).i32(TILE_COLOR_OFF).add().get(qIdx).i32(4).shl().add().v128load(0)
        .i32(24).i32x4shr_u().i32x4const(0).i32x4ne().get(liveMask).v128and().tee(liveMask);
      c.v128anytrue().eqz().br_if(skipQuad);
    }

    // 3. Interpolate active varyings (hoisted when <=6 or intFF; lazy on-demand from TriData otherwise!)
    if (needW) {
      if (hoistVaryings) {
        const skipD0 = intFF && psRes.difConst;
        c.get(isRhwConst).if_();
          c.get(w4Const).set(w4);
          c.get(rhwTileV).set(rhw4);
          for (let k = 0; k < varOffs.length; k++) {
            const isFlatColor = desc.flat && varOffs[k] >= 16 && varOffs[k] < 48;
            if (isFlatColor) {
              c.get(varTileV[k]).set(varLocs[k]);
            } else {
              if (skipD0 && varOffs[k] >= 16 && varOffs[k] < 32) continue;
              c.fma(() => c.get(ox4), () => c.get(varDxV[k]), () => c.get(varTileV[k])).set(varLocs[k]);
              c.fma(() => c.get(oy4), () => c.get(varDyV[k]), () => c.get(varLocs[k])).set(varLocs[k]);
            }
          }
          if (skipD0) {
            c.get(psRes.difConst).eqz().if_();
              for (let k = 0; k < varOffs.length; k++) {
                if (varOffs[k] >= 16 && varOffs[k] < 32) {
                  c.fma(() => c.get(ox4), () => c.get(varDxV[k]), () => c.get(varTileV[k])).set(varLocs[k]);
                  c.fma(() => c.get(oy4), () => c.get(varDyV[k]), () => c.get(varLocs[k])).set(varLocs[k]);
                }
              }
            c.end();
          }
        c.else_();
          c.fma(() => c.get(ox4), () => c.get(drhwdxV), () => c.get(rhwTileV)).set(rhw4);
          c.fma(() => c.get(oy4), () => c.get(drhwdyV), () => c.get(rhw4)).set(rhw4);
          c.f32x4const(1.0).get(rhw4).f32x4div().set(w4);
          for (let k = 0; k < varOffs.length; k++) {
            const isFlatColor = desc.flat && varOffs[k] >= 16 && varOffs[k] < 48;
            if (isFlatColor) {
              c.get(varTileV[k]).set(varLocs[k]);
            } else {
              c.fma(() => c.get(ox4), () => c.get(varDxV[k]), () => c.get(varTileV[k])).set(varLocs[k]);
              c.fma(() => c.get(oy4), () => c.get(varDyV[k]), () => c.get(varLocs[k])).get(w4).f32x4mul().set(varLocs[k]);
            }
          }
        c.end();
      } else {
        // Lazy mode: compute ox4Ref, oy4Ref, w4, wMul4 once; getVar() streams planes directly from L1-hot TriData!
        c.get(ox4).get(baseOffX).f32x4splat().f32x4add().set(ox4Ref);
        c.get(oy4).get(baseOffY).f32x4splat().f32x4add().set(oy4Ref);
        c.get(isRhwConst).if_();
          c.get(w4Const).set(w4);
          c.get(rhwTileV).set(rhw4);
          c.f32x4const(1.0).set(wMul4);
        c.else_();
          c.fma(() => c.get(ox4), () => c.get(drhwdxV), () => c.get(rhwTileV)).set(rhw4);
          c.fma(() => c.get(oy4), () => c.get(drhwdyV), () => c.get(rhw4)).set(rhw4);
          c.f32x4const(1.0).get(rhw4).f32x4div().tee(w4).set(wMul4);
        c.end();
        // Evaluate only the hot multi-use varyings once per quad
        for (const [off, loc] of cachedVars) {
          const idx = varIndex.get(off);
          const pBase = TRI.HEADER_BYTES + idx * 12;
          const isFlatColor = desc.flat && off >= 16 && off < 48;
          if (isFlatColor) { c.get(0).v128load32splat(pBase).set(loc); }
          else {
            c.fma(() => c.get(ox4Ref), () => c.get(0).v128load32splat(pBase + 4), () => c.get(0).v128load32splat(pBase)).set(varEvalTmp);
            c.fma(() => c.get(oy4Ref), () => c.get(0).v128load32splat(pBase + 8), () => c.get(varEvalTmp)).get(wMul4).f32x4mul().set(loc);
          }
        }
      }
    }

    // 4. Pixel Shader Body
    if (intFF || intSM) {
      // ---- 8-bit/16-bit PACKED SIMD FAST PATH (FF or Q15 ps_1_1..1_3 — ZERO float unpack/pack!)
      if (intFF) {
        emitIntFFPixelShader(desc, {
          c, dsPtr, getVar, srcPk, t0, t1, t2, t3, fnLevel, fnLevelAxis, fnLvlPair, fnTrilin, fnPacked2D, fnPackedPair, psRes,
        });
      } else {
        emitIntSMPixelShader(desc, {
          c, L, dsPtr, getVar, liveMask, srcPk, t0, t1, t2, t3, fnLevel, fnLevelAxis, fnTrilin, fnPacked2D, fnPackedPair, psRes,
        });
      }
      // Alpha test directly on packed alpha byte (srcPk >> 24)!
      if (desc.alphaTest && desc.alphaTest !== 8) {
        c.get(srcPk).i32(24).i32x4shr_u().set(t0);
        emitCmpI32x4(c, desc.alphaTest, () => c.get(t0), () => c.get(dsPtr).v128load32splat(DRAW_PS.ALPHA_REF));
        c.get(liveMask).v128and().tee(liveMask);
        c.v128anytrue().eqz().br_if(skipQuad);
      }
      if (deferStencil) {
        emitStencilTestAndWrite(liveMask, desc.hasDepth && desc.zEnable);
      }
      if (desc.hasDepth && desc.zWrite) {
        c.get(zAddr).get(z4).get(oldZ4).get(liveMask).i32x4select().v128store(0);
        c.i32(1).set(blockZChanged);
      }
      if (desc.colorMask !== 0) {
        emitColorBlendAndWrite(desc, {
          c, L, dsPtr, tileBuf: 1, qIdx, liveMask, resR, resG, resB, resA, srcPk, dstPk, cAddr, t0, t1, t2, t3, prePacked: true,
        });
      }
    } else {
      // ---- Full Float32 SIMD Pixel Shader (FF general or SM1/SM2/SM3)
      const psEnv = {
        c, L, dsPtr, getVar, liveMask, skipQuad, z4, resR, resG, resB, resA, t0, t1, t2, t3,
        fnLevel, fnPacked2D, fnPackedPair, fnUnpack, fnSample2D, fnSampleR32f, fnSampleR32f4x, fnSampleCube, fnSampleVol, fnLog2, fnExp2, fnPow, fnSin, fnCos, psRes, log,
      };
      if (!desc.psCode) emitFFPixelShader(desc, psEnv);
      else emitSMPixelShader(desc, psEnv);

      if (desc.alphaTest && desc.alphaTest !== 8) {
        c.get(resA).f32x4sat().f32x4const(255.0).f32x4mul().f32x4const(0.5).f32x4add().i32x4ftrunc_s().set(t0);
        emitCmpI32x4(c, desc.alphaTest, () => c.get(t0), () => c.get(dsPtr).v128load32splat(DRAW_PS.ALPHA_REF));
        c.get(liveMask).v128and().tee(liveMask);
        c.v128anytrue().eqz().br_if(skipQuad);
      }
      if (deferStencil) {
        emitStencilTestAndWrite(liveMask, desc.hasDepth && desc.zEnable);
      } else if (writesODepth && desc.hasDepth && desc.zEnable) {
        emitCmpF32x4(c, desc.zFunc, () => c.get(z4), () => c.get(oldZ4));
        c.get(liveMask).v128and().tee(liveMask);
        c.v128anytrue().eqz().br_if(skipQuad);
      }
      if (desc.fog !== 0) {
        if (desc.fog === -1) {
          getVar(OV.FOG_PTS, 1.0); c.f32x4sat().set(t0);
        } else {
          c.get(w4).get(z4).get(rhw4).f32x4const(1.0).f32x4ne().i32x4select().set(t1);
          if (desc.fog === 1) {
            c.get(t1).get(dsPtr).v128load32splat(DRAW_PS.FOG_DENSITY).f32x4mul()
              .f32x4const(-1.4426950409).f32x4mul().call(fnExp2).f32x4sat().set(t0);
          } else if (desc.fog === 2) {
            c.get(t1).get(dsPtr).v128load32splat(DRAW_PS.FOG_DENSITY).f32x4mul().tee(t2)
              .get(t2).f32x4mul().f32x4const(-1.4426950409).f32x4mul().call(fnExp2).f32x4sat().set(t0);
          } else {
            c.get(dsPtr).v128load32splat(DRAW_PS.FOG_END).get(t1).f32x4sub()
              .get(dsPtr).v128load32splat(DRAW_PS.FOG_INV_RANGE).f32x4mul().f32x4sat().set(t0);
          }
        }
        const fogCh = [resR, resG, resB];
        for (let ch = 0; ch < 3; ch++) {
          c.get(dsPtr).v128load32splat(DRAW_PS.FOG_COLOR + ch * 4).set(t1);
          c.fma(() => c.get(t0), () => c.get(fogCh[ch]).get(t1).f32x4sub(), () => c.get(t1)).set(fogCh[ch]);
        }
      }
      if (desc.hasDepth && desc.zWrite) {
        c.get(zAddr).get(z4).get(oldZ4).get(liveMask).i32x4select().v128store(0);
        c.i32(1).set(blockZChanged);
      }
      if (desc.colorMask !== 0) {
        emitColorBlendAndWrite(desc, {
          c, L, dsPtr, tileBuf: 1, qIdx, liveMask, resR, resG, resB, resA, srcPk, dstPk, cAddr, t0, t1, t2, t3, prePacked: false,
        });
      }
    }
  }

  c.end(); // skipQuad
  c.get(qdx).i32(1).add().tee(qdx).i32(2).lt_s().br_if(lpQx);
  c.end();
  c.get(qdy).i32(1).add().tee(qdy).i32(2).lt_s().br_if(lpQy);
  c.end();

  // Update 4x4 block Hi-Z max/min AND tile Z bounds whenever ANY depth is written (incl. ZFUNC=ALWAYS/NOTEQUAL & oDepth!)
  if (desc.hasDepth && desc.zWrite) {
    c.get(blockZChanged).if_();
      const q00 = L.i32(), vMax = t0, vMin = t1;
      c.get(by).i32(1).shl().i32(4).shl().get(bx).i32(1).shl().or().i32(4).shl().set(q00);
      c.get(1).i32(TILE_DEPTH_OFF).add().get(q00).add().tee(zAddr).v128load(0).tee(vMax).set(vMin);
      c.get(zAddr).v128load(16).tee(t2);
      c.get(vMax).f32x4fmax().set(vMax); c.get(vMin).get(t2).f32x4fmin().set(vMin);
      c.get(zAddr).v128load(256).tee(t2);
      c.get(vMax).f32x4fmax().set(vMax); c.get(vMin).get(t2).f32x4fmin().set(vMin);
      c.get(zAddr).v128load(272).tee(t2);
      c.get(vMax).f32x4fmax().set(vMax); c.get(vMin).get(t2).f32x4fmin().set(vMin);
      c.get(vMax).get(vMax).get(vMax).i32x4shuffle(2, 3, 0, 1).f32x4fmax().set(t2);
      c.get(t2).get(t2).get(t2).i32x4shuffle(1, 0, 3, 2).f32x4fmax().f32x4extractlane(0).set(tmpF);
      c.get(1).get(bIdx).add().get(tmpF).f32store(TILE_HIZ_MAX_OFF);
      c.get(1).get(1).f32load(TILE_ZMINMAX_OFF).get(tmpF).f32max().f32store(TILE_ZMINMAX_OFF);
      c.get(vMin).get(vMin).get(vMin).i32x4shuffle(2, 3, 0, 1).f32x4fmin().set(t2);
      c.get(t2).get(t2).get(t2).i32x4shuffle(1, 0, 3, 2).f32x4fmin().f32x4extractlane(0).set(tmpF);
      c.get(1).get(bIdx).add().get(tmpF).f32store(TILE_HIZ_MIN_OFF);
      c.get(1).get(1).f32load(TILE_ZMINMAX_OFF + 4).get(tmpF).f32min().f32store(TILE_ZMINMAX_OFF + 4);
    c.end();
  }

  c.end(); // skipBlock
  c.get(bx).i32(1).add().tee(bx).get(bx1).le_s().br_if(lpBx);
  c.end();
  c.get(by).i32(1).add().tee(by).get(by1).le_s().br_if(lpBy);
  c.end();

  const fnRast = mod.func([T.i32, T.i32, T.i32, T.i32, T.i32], [], L.types, c, 'rast_tri');
  mod.exportFunc('rast_tri', fnRast);
  return { bytes: mod.build(), analysis };
}

// ============================================================================
// Fixed-Point 8-bit/16-bit SIMD Fixed-Function Pixel Shader (ZERO float unpack/pack!)
// ============================================================================
function prepareIntFFLocals(desc, L, c, dsPtr, isRhwConst, varIndex, varTileV, varDxF, varDyF) {
  const difPk = L.v128(), curPk = L.v128(), texPk = L.v128(), tfPk = L.v128();
  const a1Pk = L.v128(), a2Pk = L.v128(), rgbOut = L.v128(), aOut = L.v128();
  const difConst = L.i32(), difWhite = desc.is2D ? L.i32() : -1;

  // Pre-splat TFACTOR once outside the loop
  c.get(dsPtr).v128load32splat(DRAW_PS.TFACTOR_U32).set(tfPk);

  // Hoist constant diffuse (or skip completely when OV.D0 is unused — e.g. BFME1 terrain pass 2!)
  const d0Idx = [varIndex.get(OV.D0), varIndex.get(OV.D0 + 4), varIndex.get(OV.D0 + 8), varIndex.get(OV.D0 + 12)];
  const anyD0 = d0Idx.some((x) => x !== undefined);
  if (!anyD0) {
    c.i32(1).set(difConst);
    c.i32x4const(-1).set(difPk);
    if (difWhite >= 0) c.i32(1).set(difWhite);
  } else {
    if (difWhite >= 0) c.i32(0).set(difWhite);
    c.get(isRhwConst).if_();
      c.i32(1).set(difConst);
      for (let m = 0; m < 4; m++) {
        if (d0Idx[m] !== undefined) {
          c.get(difConst)
            .get(varDxF[d0Idx[m]]).f32abs().f32c(1e-7).f32lt().and()
            .get(varDyF[d0Idx[m]]).f32abs().f32c(1e-7).f32lt().and().set(difConst);
        }
      }
      c.get(difConst).if_();
        const packConstCh = (m) => {
          if (d0Idx[m] !== undefined) c.get(varTileV[d0Idx[m]]).f32x4sat().f32x4const(255.0).f32x4mul().f32x4const(0.5).f32x4add().i32x4ftrunc_s();
          else c.i32x4const(255);
        };
        packConstCh(0);
        packConstCh(1); c.i32(8).i32x4shl().v128or();
        packConstCh(2); c.i32(16).i32x4shl().v128or();
        packConstCh(3); c.i32(24).i32x4shl().v128or().set(difPk);
        if (difWhite >= 0) {
          c.get(difPk).i32x4extractlane(0).i32(-1).eq().set(difWhite);
        }
      c.end();
    c.else_();
      c.i32(0).set(difConst);
    c.end();
  }

  // Hoist per-stage constant level descriptor when RHW_CONST (uses compact 5-arg fnLevel!)
  const stages = desc.stages ?? [];
  const stageFast = [];
  const tmpD = L.i32(), tmpF = L.i32(), tmpLogI = L.i32(), tmpLogF = L.f32();
  const fW0 = L.f32(), fH0 = L.f32(), px2 = L.f32(), py2 = L.f32(), fLod = L.f32();
  const sL0 = L.i32(), sMinL = L.i32(), sMaxL = L.i32(), sMipF = L.i32(), sAniso = L.i32(), sLin = L.i32();

  for (let i = 0; i < Math.min(MAX_STAGES, stages.length); i++) {
    const st = stages[i];
    if (!st || st.colorOp === TOP.DISABLE) break;
    if (!st.bound) { stageFast.push(null); continue; }
    // Compact 6-local descriptor: fm(0/1/2), lOff0, lOff1, flagsW(au|av<<3|po2<<6|isLin<<7), border, fracQ15
    const fm = L.i32(), lOff0 = L.i32(), lOff1 = L.i32(), flagsW = L.i32(), border = L.i32(), fracQ15 = L.v128();
    stageFast.push({ fm, lOff0, lOff1, flagsW, border, fracQ15 });

    c.i32(0).set(fm);
    const tb = texOff(desc, i), uIdx = varIndex.get(tb), vIdx = varIndex.get(tb + 4);
    const stOff = DRAW_PS.STAGES + i * 16;
    c.get(isRhwConst).if_();
      c.get(dsPtr).i32load(stOff).set(tmpD);
      c.get(dsPtr).i32load(stOff + 4).set(tmpF);
      c.get(dsPtr).i32load(stOff + 12).set(border);
      c.get(tmpF).i32(13).shr_u().i32(3).and().set(sMipF);
      c.get(tmpF).i32(15).shr_u().i32(31).and().set(sAniso);
      c.get(tmpD).i32load(TD.MAX_LEVEL).set(sMaxL);
      // Only hoist isotropic (aniso <= 1) — covers 99.9% of RHW_CONST (UI, bloom, clouds, sky!)
      c.get(sAniso).i32(1).le_s().if_();
        // Compute constant LOD ONCE for the whole triangle (also when minF != magF without mipmaps!)
        c.f32c(0.0).set(fLod);
        c.get(sMaxL).i32(0).gt_s().get(sMipF).i32(0).gt_s().and()
          .get(tmpF).i32(9).shr_u().i32(3).and().i32(2).ge_s()
          .get(tmpF).i32(11).shr_u().i32(3).and().i32(2).ge_s().ne()
          .or().if_();
          c.get(tmpD).i32load(TD.W0).f32convert_i32_s().set(fW0);
          c.get(tmpD).i32load(TD.H0).f32convert_i32_s().set(fH0);
          if (uIdx !== undefined) c.get(varDxF[uIdx]).get(fW0).f32mul().tee(tmpLogF).get(tmpLogF).f32mul(); else c.f32c(0);
          if (vIdx !== undefined) c.get(varDxF[vIdx]).get(fH0).f32mul().tee(tmpLogF).get(tmpLogF).f32mul(); else c.f32c(0);
          c.f32add().set(px2);
          if (uIdx !== undefined) c.get(varDyF[uIdx]).get(fW0).f32mul().tee(tmpLogF).get(tmpLogF).f32mul(); else c.f32c(0);
          if (vIdx !== undefined) c.get(varDyF[vIdx]).get(fH0).f32mul().tee(tmpLogF).get(tmpLogF).f32mul(); else c.f32c(0);
          c.f32add().set(py2);
          c.get(px2).get(py2).f32max().f32c(1e-20).f32max();
          emitFastInlineLog2(c, tmpLogI, tmpLogF);
          c.f32c(0.5).f32mul().get(dsPtr).f32load(stOff + 8).f32add().set(fLod);
        c.end();
        // isLin = lod <= 0 ? (magF >= 2) : (minF >= 2)
        c.get(fLod).f32c(0.0).f32le().if_(T.i32);
          c.get(tmpF).i32(11).shr_u().i32(3).and().i32(2).ge_s();
        c.else_();
          c.get(tmpF).i32(9).shr_u().i32(3).and().i32(2).ge_s();
        c.end().set(sLin);
        // Pack flagsW = au(0..2) | av(3..5) | po2(6) | isLin(7)
        c.get(tmpF).i32(0x3f).and()
          .get(tmpD).i32load(TD.FLAGS).i32(1).and().i32(6).shl().or()
          .get(sLin).i32(7).shl().or().set(flagsW);
        // Pick l0 & optional trilinear l1
        c.get(sMaxL).eqz().get(sMipF).eqz().or().if_();
          c.i32(0).set(sL0);
          c.i32(1).set(fm);
        c.else_();
          c.get(tmpF).i32(20).shr_u().i32(15).and().tee(sMinL);
          c.get(sMaxL).gt_s().if_(); c.get(sMaxL).set(sMinL); c.end();
          c.get(fLod).get(sMinL).f32convert_i32_s().f32max().get(sMaxL).f32convert_i32_s().f32min().set(fLod);
          c.get(sMipF).i32(1).eq().if_();
            c.get(fLod).f32c(0.5).f32add().f32floor().i32trunc_sat_f32_s().tee(sL0);
            c.get(sMaxL).gt_s().if_(); c.get(sMaxL).set(sL0); c.end();
            c.i32(1).set(fm);
          c.else_();
            c.get(fLod).f32floor().i32trunc_sat_f32_s().set(sL0);
            c.get(sL0).get(sMaxL).lt_s().if_();
              c.get(fLod).get(sL0).f32convert_i32_s().f32sub().f32c(32767.0).f32mul().i32trunc_sat_f32_s().set(tmpLogI);
              c.get(tmpLogI).i32(128).le_s().if_();
                c.i32(1).set(fm);
              c.else_(); c.get(tmpLogI).i32(32639).ge_s().if_();
                c.get(sL0).i32(1).add().set(sL0);
                c.i32(1).set(fm);
              c.else_();
                c.get(tmpLogI).i16x8splat().set(fracQ15);
                c.get(tmpD).i32(TD.LEVELS).add().get(sL0).i32(1).add().i32(5).shl().add().set(lOff1);
                c.i32(2).set(fm);
              c.end().end();
            c.else_();
              c.i32(1).set(fm);
            c.end();
          c.end();
        c.end();
        c.get(tmpD).i32(TD.LEVELS).add().get(sL0).i32(5).shl().add().set(lOff0);
      c.end();
    c.end();
  }

  // Detect identical-UV 2-stage hoisted single-mip pairing (e.g. BFME1 P#7 fullscreen clouds -> 1.79x faster!)
  let pair01 = -1, tex1Pk = -1;
  if (stageFast.length >= 2 && stageFast[0] && stageFast[1]) {
    const tb0 = texOff(desc, 0), tb1 = texOff(desc, 1);
    const u0i = varIndex.get(tb0), v0i = varIndex.get(tb0 + 4);
    const u1i = varIndex.get(tb1), v1i = varIndex.get(tb1 + 4);
    if (u0i !== undefined && v0i !== undefined && u1i !== undefined && v1i !== undefined) {
      pair01 = L.i32(); tex1Pk = L.v128();
      const s0 = stageFast[0], s1 = stageFast[1];
      c.i32(0).set(pair01);
      c.get(s0.fm).i32(1).eq().get(s1.fm).i32(1).eq().and()
        .get(s0.flagsW).get(s1.flagsW).eq().and()
        .get(s0.lOff0).i32load(4).get(s1.lOff0).i32load(4).eq().and()
        .get(s0.lOff0).i32load(8).get(s1.lOff0).i32load(8).eq().and()
        .get(s0.lOff0).i32load(12).get(s1.lOff0).i32load(12).eq().and()
        .get(varTileV[u0i]).f32x4extractlane(0).get(varTileV[u1i]).f32x4extractlane(0).f32eq().and()
        .get(varDxF[u0i]).get(varDxF[u1i]).f32eq().and()
        .get(varDyF[u0i]).get(varDyF[u1i]).f32eq().and()
        .get(varTileV[v0i]).f32x4extractlane(0).get(varTileV[v1i]).f32x4extractlane(0).f32eq().and()
        .get(varDxF[v0i]).get(varDxF[v1i]).f32eq().and()
        .get(varDyF[v0i]).get(varDyF[v1i]).f32eq().and()
        .if_();
        c.i32(1).set(pair01);
      c.end();
    }
  }

  return { difPk, curPk, texPk, tex1Pk, pair01, tfPk, a1Pk, a2Pk, rgbOut, aOut, difConst, difWhite, stageFast };
}

function emitIntFFPixelShader(desc, env) {
  const { c, dsPtr, getVar, srcPk, t0, t1, t2, t3, fnLevel, fnLevelAxis, fnLvlPair, fnTrilin, fnPacked2D, fnPackedPair, psRes } = env;
  const { difPk, curPk, texPk, tex1Pk, pair01, tfPk, a1Pk, a2Pk, rgbOut, aOut, difConst, difWhite, stageFast } = psRes;
  const aliasPair01 = fnPackedPair >= 0 && desc.texAlias?.[1] === 0 && stageFast.length >= 2 && stageFast[0] && stageFast[1];

  // Pack diffuse D0 only when not constant-hoisted!
  c.get(difConst).eqz().if_();
    getVar(OV.D0, 1.0); c.f32x4sat().f32x4const(255.0).f32x4mul().f32x4const(0.5).f32x4add().i32x4ftrunc_s();
    getVar(OV.D0 + 4, 1.0); c.f32x4sat().f32x4const(255.0).f32x4mul().f32x4const(0.5).f32x4add().i32x4ftrunc_s().i32(8).i32x4shl().v128or();
    getVar(OV.D0 + 8, 1.0); c.f32x4sat().f32x4const(255.0).f32x4mul().f32x4const(0.5).f32x4add().i32x4ftrunc_s().i32(16).i32x4shl().v128or();
    getVar(OV.D0 + 12, 1.0); c.f32x4sat().f32x4const(255.0).f32x4mul().f32x4const(0.5).f32x4add().i32x4ftrunc_s().i32(24).i32x4shl().v128or().set(difPk);
  c.end();
  c.get(difPk).set(curPk);

  const ALPHA_SPLAT = [3, 3, 3, 3, 7, 7, 7, 7, 11, 11, 11, 11, 15, 15, 15, 15];
  const emitReadArgPk = (arg, dstReg) => {
    const sel = arg & TA.SELECTMASK;
    const comp = (arg & TA.COMPLEMENT) !== 0;
    const arep = (arg & TA.ALPHAREPLICATE) !== 0;
    switch (sel) {
      case TA.DIFFUSE: c.get(difPk); break;
      case TA.CURRENT: c.get(curPk); break;
      case TA.TEXTURE: c.get(texPk); break;
      case TA.TFACTOR: c.get(tfPk); break;
      default: c.get(curPk); break;
    }
    if (arep) { c.tee(dstReg).get(dstReg).i8x16shuffle(ALPHA_SPLAT); }
    if (comp) { c.set(dstReg); c.i8x16const(255).get(dstReg).i8x16sub(); }
    c.set(dstReg);
  };

  const emitOpPk = (op, arg1, arg2, dstReg) => {
    if (op === TOP.SELECTARG1) { emitReadArgPk(arg1, dstReg); return; }
    if (op === TOP.SELECTARG2) { emitReadArgPk(arg2, dstReg); return; }
    emitReadArgPk(arg1, a1Pk);
    emitReadArgPk(arg2, a2Pk);
    if (op === TOP.ADD) { c.get(a1Pk).get(a2Pk).i8x16add_sat_u().set(dstReg); return; }
    if (op === TOP.SUBTRACT) { c.get(a1Pk).get(a2Pk).i8x16sub_sat_u().set(dstReg); return; }
    if (op === TOP.MODULATE || op === TOP.MODULATE2X || op === TOP.MODULATE4X) {
      // 2D fast bypass: MODULATE(tex, DIFFUSE) when DIFFUSE == 0xffffffff (bloom upsample P#36!)
      if (op === TOP.MODULATE && difWhite >= 0 && ((arg1 === TA.TEXTURE && arg2 === TA.DIFFUSE) || (arg1 === TA.DIFFUSE && arg2 === TA.TEXTURE))) {
        c.get(difWhite).if_();
          c.get(texPk).set(dstReg);
        c.else_();
          c.get(a1Pk).i16x8extend_low_i8x16_u().get(a2Pk).i16x8extend_low_i8x16_u().i16x8mul();
          emitDiv255(c, t0); c.set(t0);
          c.get(a1Pk).i16x8extend_high_i8x16_u().get(a2Pk).i16x8extend_high_i8x16_u().i16x8mul();
          emitDiv255(c, t1); c.set(t1);
          c.get(t0).get(t1).i8x16narrow_i16x8_u().set(dstReg);
        c.end();
        return;
      }
      const sh = op === TOP.MODULATE2X ? 1 : op === TOP.MODULATE4X ? 2 : 0;
      c.get(a1Pk).i16x8extend_low_i8x16_u().get(a2Pk).i16x8extend_low_i8x16_u().i16x8mul();
      emitDiv255(c, t0); if (sh) c.i32(sh).i16x8shl(); c.set(t0);
      c.get(a1Pk).i16x8extend_high_i8x16_u().get(a2Pk).i16x8extend_high_i8x16_u().i16x8mul();
      emitDiv255(c, t1); if (sh) c.i32(sh).i16x8shl(); c.set(t1);
      c.get(t0).get(t1).i8x16narrow_i16x8_u().set(dstReg);
      return;
    }
    if (op === TOP.ADDSMOOTH) {
      c.get(a1Pk).i16x8extend_low_i8x16_u().get(a2Pk).i16x8extend_low_i8x16_u().i16x8mul();
      emitDiv255(c, t0); c.set(t0);
      c.get(a1Pk).i16x8extend_high_i8x16_u().get(a2Pk).i16x8extend_high_i8x16_u().i16x8mul();
      emitDiv255(c, t1); c.set(t1);
      c.get(a1Pk).get(a2Pk).get(t0).get(t1).i8x16narrow_i16x8_u().i8x16sub().i8x16add_sat_u().set(dstReg);
      return;
    }
    // BLEND*ALPHA: (a1 * alpha + a2 * (255 - alpha)) / 255
    const aSrc = op === TOP.BLENDDIFFUSEALPHA ? difPk : op === TOP.BLENDTEXTUREALPHA ? texPk : op === TOP.BLENDFACTORALPHA ? tfPk : curPk;
    c.get(aSrc).get(aSrc).i8x16shuffle(ALPHA_SPLAT).set(t3);
    c.get(t3).i16x8extend_low_i8x16_u().set(t2);
    c.get(a1Pk).i16x8extend_low_i8x16_u().get(t2).i16x8mul()
      .get(a2Pk).i16x8extend_low_i8x16_u().i16x8const(255).get(t2).i16x8sub().i16x8mul().i16x8add();
    emitDiv255(c, t0); c.set(t0);
    c.get(t3).i16x8extend_high_i8x16_u().set(t2);
    c.get(a1Pk).i16x8extend_high_i8x16_u().get(t2).i16x8mul()
      .get(a2Pk).i16x8extend_high_i8x16_u().i16x8const(255).get(t2).i16x8sub().i16x8mul().i16x8add();
    emitDiv255(c, t1); c.set(t1);
    c.get(t0).get(t1).i8x16narrow_i16x8_u().set(dstReg);
  };

  const stages = desc.stages ?? [];
  for (let i = 0; i < Math.min(MAX_STAGES, stages.length); i++) {
    const st = stages[i];
    if (!st || st.colorOp === TOP.DISABLE) break;
    if (st.bound) {
      const tb = texOff(desc, i);
      const sf = stageFast[i];
      if (i === 0 && pair01 >= 0 && fnLvlPair >= 0) {
        const sf1 = stageFast[1];
        getVar(tb, 0); c.set(t0);
        getVar(tb + 4, 0); c.set(t1);
        c.get(pair01).if_();
          c.get(sf.lOff0).get(sf1.lOff0).get(sf.flagsW).get(sf.border).get(sf1.border).get(t0).get(t1).call(fnLvlPair);
          c.set(tex1Pk).set(texPk);
        c.else_();
          if (aliasPair01) {
            c.get(sf.fm).eqz().if_();
              c.get(dsPtr).i32(DRAW_PS.STAGES).add().get(dsPtr).i32(DRAW_PS.STAGES + 16).add().get(t0).get(t1).call(fnPackedPair);
              c.set(tex1Pk).set(texPk);
            c.else_();
              c.get(sf.fm).i32(1).eq().if_(T.v128);
                c.get(sf.lOff0).get(sf.flagsW).get(sf.border).get(t0).get(t1).call(fnLevel);
              c.else_();
                c.get(sf.lOff0).get(sf.lOff1).get(sf.flagsW).get(sf.border).get(sf.fracQ15).get(t0).get(t1).call(fnTrilin);
              c.end().set(texPk);
            c.end();
          } else {
            c.get(sf.fm).i32(1).eq().if_(T.v128);
              c.get(sf.lOff0).get(sf.flagsW).get(sf.border).get(t0).get(t1).call(fnLevel);
            c.else_(); c.get(sf.fm).i32(2).eq().if_(T.v128);
              c.get(sf.lOff0).get(sf.lOff1).get(sf.flagsW).get(sf.border).get(sf.fracQ15).get(t0).get(t1).call(fnTrilin);
            c.else_();
              c.get(dsPtr).i32(DRAW_PS.STAGES + i * 16).add().get(t0).get(t1).f32c(0.0).i32(0).call(fnPacked2D);
            c.end().end().set(texPk);
          }
        c.end();
      } else if (i === 1 && pair01 >= 0 && fnLvlPair >= 0) {
        c.get(pair01);
        if (aliasPair01) c.get(stageFast[0].fm).eqz().or();
        c.if_();
          c.get(tex1Pk).set(texPk);
        c.else_();
          getVar(tb, 0); c.set(t0);
          getVar(tb + 4, 0); c.set(t1);
          c.get(sf.fm).i32(1).eq().if_(T.v128);
            c.get(sf.lOff0).get(sf.flagsW).get(sf.border).get(t0).get(t1).call(fnLevel);
          c.else_(); c.get(sf.fm).i32(2).eq().if_(T.v128);
            c.get(sf.lOff0).get(sf.lOff1).get(sf.flagsW).get(sf.border).get(sf.fracQ15).get(t0).get(t1).call(fnTrilin);
          c.else_();
            c.get(dsPtr).i32(DRAW_PS.STAGES + i * 16).add().get(t0).get(t1).f32c(0.0).i32(0).call(fnPacked2D);
          c.end().end().set(texPk);
        c.end();
      } else {
        getVar(tb, 0); c.set(t0);
        getVar(tb + 4, 0); c.set(t1);
        c.get(sf.fm).i32(1).eq().if_(T.v128);
          c.get(sf.lOff0).get(sf.flagsW).get(sf.border).get(t0).get(t1).call(fnLevel);
        c.else_(); c.get(sf.fm).i32(2).eq().if_(T.v128);
          c.get(sf.lOff0).get(sf.lOff1).get(sf.flagsW).get(sf.border).get(sf.fracQ15).get(t0).get(t1).call(fnTrilin);
        c.else_();
          c.get(dsPtr).i32(DRAW_PS.STAGES + i * 16).add().get(t0).get(t1).f32c(0.0).i32(0).call(fnPacked2D);
        c.end().end().set(texPk);
      }
    } else {
      c.i32x4const(0xff000000 | 0).set(texPk);
    }

    const sameAlpha = st.alphaOp === st.colorOp && st.alphaArg1 === st.colorArg1 && st.alphaArg2 === st.colorArg2;
    if (sameAlpha) {
      emitOpPk(st.colorOp, st.colorArg1, st.colorArg2, curPk);
    } else if (st.alphaOp === TOP.DISABLE) {
      emitOpPk(st.colorOp, st.colorArg1, st.colorArg2, rgbOut);
      c.get(rgbOut).get(curPk).i32x4const(0x00ffffff).v128bitselect().set(curPk);
    } else {
      emitOpPk(st.colorOp, st.colorArg1, st.colorArg2, rgbOut);
      emitOpPk(st.alphaOp, st.alphaArg1, st.alphaArg2, aOut);
      c.get(rgbOut).get(aOut).i32x4const(0x00ffffff).v128bitselect().set(curPk);
    }
  }
  c.get(curPk).set(srcPk);
}

// ============================================================================
// Q15 Signed 16-bit Packed SIMD Compiler for ps_1_1..ps_1_3 (intSM)
// Matches D3D8 [-1, 1] fixed-point register combiners bit-for-bit (0 ULP error!),
// with hoisted constants, singleMipFast bypass, and guarded conditional texld sinking!
// ============================================================================
function prepareIntSMLocals(desc, L, c, dsPtr, isRhwConst, varIndex, varTileV, varDxF, varDyF) {
  const insns = parsePsInstructions(desc.psCode);
  const usedR = new Set([0]), usedT = new Set(), usedC = new Set(), usedV = new Set();
  const defsF = new Map();
  for (const ins of insns) {
    const { op, args } = ins;
    if (op === 81) {
      const n = args[0] & 0x7ff;
      defsF.set(n, [asFloat(args[1]), asFloat(args[2]), asFloat(args[3]), asFloat(args[4])].map((v) => Math.max(-1, Math.min(1, v))));
      continue;
    }
    if (op === 0 || op === 31 || op === 0xfffd) continue;
    if (op === 66) { usedT.add(args[0] & 7); continue; }
    for (const tok of args) {
      const rt = regType(tok), n = tok & 0x7ff;
      if (rt === 0) usedR.add(n & 7);
      else if (rt === 3) usedT.add(n & 7);
      else if (rt === 2) usedC.add(n & 31);
      else if (rt === 1) usedV.add(n & 1);
    }
  }
  const rReg = new Map(), tReg = new Map(), cReg = new Map(), cZeroMap = new Map(), vReg = new Map();
  for (const r of usedR) rReg.set(r, [L.v128(), L.v128()]);
  for (const t of usedT) tReg.set(t, [L.v128(), L.v128()]);
  for (const v of usedV) vReg.set(v, [L.v128(), L.v128()]);

  const psConstPtr = L.i32(), sFlagsTmp = L.i32(), tmpV = L.v128();
  c.get(dsPtr).i32load(DRAW_PS.PS_CONST_PTR).set(psConstPtr);
  // Hoist all non-def c# constants ONCE at the top of rast_tri into Q15 [r,g,b,a, r,g,b,a]!
  for (const cn of usedC) {
    if (defsF.has(cn)) continue;
    const cl = L.v128();
    cReg.set(cn, cl);
    c.get(psConstPtr).v128load(cn * 16).f32x4clamp(-1.0, 1.0).f32x4const(32767.0).f32x4mul()
      .f32x4nearest().i32x4ftrunc_s().tee(tmpV).get(tmpV).i16x8narrow_i32x4_s().set(cl);
    if (desc.is2D) {
      const cz = L.i32();
      c.get(cl).v128anytrue().eqz().set(cz);
      cZeroMap.set(cn, cz);
    }
  }
  // Hoist singleMipFast sampler metadata ONCE per triangle for each sampled stage (plus 2D axisMode ONLY when desc.is2D!)
  const sFastMap = new Map();
  const tmpF = desc.is2D ? L.f32() : -1, tmpF2 = desc.is2D ? L.f32() : -1;
  for (const sn of usedT) {
    const singleFast = L.i32(), lOff0 = L.i32(), flagsW = L.i32(), border = L.i32();
    const axisMode = desc.is2D ? L.i32() : -1;
    const stOff = DRAW_PS.STAGES + sn * 16;
    if (axisMode >= 0) c.i32(0).set(axisMode);
    c.get(dsPtr).i32load(stOff + 4).tee(sFlagsTmp).i32(1 << 25).and().tee(singleFast).if_();
      c.get(dsPtr).i32load(stOff).i32(TD.LEVELS).add().set(lOff0);
      c.get(sFlagsTmp).i32(0x3f).and().get(sFlagsTmp).i32(20).shr_u().i32(192).and().or().set(flagsW);
      c.get(dsPtr).i32load(stOff + 12).set(border);
      if (axisMode >= 0 && varTileV) {
        // Detect separable 1D axis-aligned CLAMP+LINEAR (bloom H-blur wy==0, V-blur wx==0, or exact 1:1 copy!)
        const tb = texOff(desc, sn), uIdx = varIndex.get(tb), vIdx = varIndex.get(tb + 4);
        if (uIdx !== undefined && vIdx !== undefined) {
          c.get(isRhwConst)
            .get(flagsW).i32(0xbf).and().i32(0x9b).eq().and()
            .get(lOff0).i32load(28).i32(1).and().i32(0).ne().and()
            .get(varDyF[uIdx]).f32abs().f32c(1e-6).f32lt().and()
            .get(varDxF[vIdx]).f32abs().f32c(1e-6).f32lt().and().if_();
            c.get(varDyF[vIdx]).get(lOff0).i32load(8).f32convert_i32_s().f32mul().f32c(1.0).f32sub().f32abs().f32c(1e-4).f32lt()
              .get(varTileV[vIdx]).f32x4extractlane(0).get(lOff0).i32load(8).f32convert_i32_s().f32mul().f32c(0.5).f32sub().tee(tmpF)
              .get(tmpF).f32nearest().f32sub().f32abs().f32c(0.004).f32lt().and().if_();
              c.i32(1).set(axisMode);
            c.end();
            c.get(varDxF[uIdx]).get(lOff0).i32load(4).f32convert_i32_s().f32mul().f32c(1.0).f32sub().f32abs().f32c(1e-4).f32lt()
              .get(varTileV[uIdx]).f32x4extractlane(0).get(lOff0).i32load(4).f32convert_i32_s().f32mul().f32c(0.5).f32sub().tee(tmpF2)
              .get(tmpF2).f32nearest().f32sub().f32abs().f32c(0.004).f32lt().and().if_();
              c.get(axisMode).i32(2).or().set(axisMode);
            c.end();
          c.end();
        }
      }
    c.end();
    sFastMap.set(sn, { singleFast, lOff0, flagsW, border, axisMode });
  }
  const plan = computeSmPlan(insns, desc);
  const madSkipMap = new Map();
  const madSunkTex = new Set();
  if (desc.is2D) {
    const texDefIdx = new Map(), texUses = new Map();
    for (let i = 0; i < insns.length; i++) {
      const { op, args } = insns[i];
      if (op === 66) { texDefIdx.set(args[0] & 7, i); continue; }
      if (op === 0 || op === 31 || op === 0xfffd || op === 81) continue;
      for (let k = 1; k < args.length; k++) {
        if (regType(args[k]) === 3) {
          const tn = args[k] & 7;
          texUses.set(tn, (texUses.get(tn) ?? 0) + 1);
        }
      }
    }
    for (let i = 0; i < insns.length; i++) {
      const { op, args } = insns[i];
      if (op !== 4 || args.length < 4) continue;
      if ((regType(args[0]) !== regType(args[3])) || ((args[0] & 7) !== (args[3] & 7))) continue;
      if (((args[3] >> 24) & 0xf) !== 0 || (((args[3] >> 16) & 0xff) !== 0xe4)) continue;
      if (((args[0] >> 20) & 0xff) !== 0) continue;
      const isT0 = regType(args[1]) === 3 && regType(args[2]) === 2 && !defsF.has(args[2] & 31) && ((args[2] >> 24) & 0xf) === 0;
      const isT1 = regType(args[2]) === 3 && regType(args[1]) === 2 && !defsF.has(args[1] & 31) && ((args[1] >> 24) & 0xf) === 0;
      if (!isT0 && !isT1) continue;
      const tn = (isT0 ? args[1] : args[2]) & 7;
      const cn = (isT0 ? args[2] : args[1]) & 31;
      const tIdx = texDefIdx.get(tn);
      if (tIdx !== undefined && texUses.get(tn) === 1 && !plan.sunkSet.has(tIdx) && !plan.pairMap.has(tIdx) && !plan.pairedSecondSet.has(tIdx) && cZeroMap.has(cn)) {
        madSkipMap.set(i, { texIdx: tIdx, cn });
        madSunkTex.add(tIdx);
      }
    }
  }
  const fuseMulCount = desc.fuseMulCount > 0 ? Math.min(4, desc.fuseMulCount) : 0;
  const fuseAlias0 = !!(fuseMulCount > 0 && desc.fuseAlias0);
  const fuseFast = [];
  if (fuseMulCount > 0) {
    const tmpD = L.i32(), tmpF = L.i32(), tmpLogI = L.i32(), tmpLogF = L.f32();
    const fW0 = L.f32(), fH0 = L.f32(), px2 = L.f32(), py2 = L.f32(), fLod = L.f32();
    const sL0 = L.i32(), sMinL = L.i32(), sMaxL = L.i32(), sMipF = L.i32(), sAniso = L.i32(), sLin = L.i32();
    for (let fmIdx = 0; fmIdx < fuseMulCount; fmIdx++) {
      const sn = 4 + fmIdx;
      const fm = L.i32(), lOff0 = L.i32(), lOff1 = L.i32(), flagsW = L.i32(), border = L.i32(), fracQ15 = L.v128();
      const stOff = DRAW_PS.STAGES + sn * 16;
      const tb = (fmIdx === 0 && fuseAlias0) ? OV.TEX0 : (OV.TEX0 + sn * 16);
      const uIdx = varIndex.get(tb), vIdx = varIndex.get(tb + 4);
      c.i32(0).set(fm);
      c.get(dsPtr).i32load(stOff).set(tmpD);
      c.get(dsPtr).i32load(stOff + 4).set(tmpF);
      c.get(dsPtr).i32load(stOff + 12).set(border);
      // Fast singleMipFast path (valid for both 3D and RHW_CONST!)
      c.get(tmpF).i32(1 << 25).and().if_();
        c.get(tmpD).i32(TD.LEVELS).add().set(lOff0);
        c.get(tmpF).i32(0x3f).and().get(tmpF).i32(20).shr_u().i32(192).and().or().set(flagsW);
        c.i32(1).set(fm);
      c.else_();
        // Match prepareIntFFLocals bit-for-bit on RHW_CONST triangles (fm = 1 single-level or 2 trilinear)
        c.get(isRhwConst).if_();
          c.get(tmpF).i32(13).shr_u().i32(3).and().set(sMipF);
          c.get(tmpF).i32(15).shr_u().i32(31).and().set(sAniso);
          c.get(tmpD).i32load(TD.MAX_LEVEL).set(sMaxL);
          c.get(sAniso).i32(1).le_s().if_();
            c.f32c(0.0).set(fLod);
            c.get(sMaxL).i32(0).gt_s().get(sMipF).i32(0).gt_s().and()
              .get(tmpF).i32(9).shr_u().i32(3).and().i32(2).ge_s()
              .get(tmpF).i32(11).shr_u().i32(3).and().i32(2).ge_s().ne()
              .or().if_();
              c.get(tmpD).i32load(TD.W0).f32convert_i32_s().set(fW0);
              c.get(tmpD).i32load(TD.H0).f32convert_i32_s().set(fH0);
              const emitDx = (idx) => { if (varTileV) c.get(varDxF[idx]); else c.get(0).f32load(TRI.HEADER_BYTES + idx * 12 + 4); };
              const emitDy = (idx) => { if (varTileV) c.get(varDyF[idx]); else c.get(0).f32load(TRI.HEADER_BYTES + idx * 12 + 8); };
              if (uIdx !== undefined) { emitDx(uIdx); c.get(fW0).f32mul().tee(tmpLogF).get(tmpLogF).f32mul(); } else c.f32c(0);
              if (vIdx !== undefined) { emitDx(vIdx); c.get(fH0).f32mul().tee(tmpLogF).get(tmpLogF).f32mul(); } else c.f32c(0);
              c.f32add().set(px2);
              if (uIdx !== undefined) { emitDy(uIdx); c.get(fW0).f32mul().tee(tmpLogF).get(tmpLogF).f32mul(); } else c.f32c(0);
              if (vIdx !== undefined) { emitDy(vIdx); c.get(fH0).f32mul().tee(tmpLogF).get(tmpLogF).f32mul(); } else c.f32c(0);
              c.f32add().set(py2);
              c.get(px2).get(py2).f32max().f32c(1e-20).f32max();
              emitFastInlineLog2(c, tmpLogI, tmpLogF);
              c.f32c(0.5).f32mul().get(dsPtr).f32load(stOff + 8).f32add().set(fLod);
            c.end();
            c.get(fLod).f32c(0.0).f32le().if_(T.i32);
              c.get(tmpF).i32(11).shr_u().i32(3).and().i32(2).ge_s();
            c.else_();
              c.get(tmpF).i32(9).shr_u().i32(3).and().i32(2).ge_s();
            c.end().set(sLin);
            c.get(tmpF).i32(0x3f).and()
              .get(tmpD).i32load(TD.FLAGS).i32(1).and().i32(6).shl().or()
              .get(sLin).i32(7).shl().or().set(flagsW);
            c.get(sMaxL).eqz().get(sMipF).eqz().or().if_();
              c.i32(0).set(sL0); c.i32(1).set(fm);
            c.else_();
              c.get(tmpF).i32(20).shr_u().i32(15).and().tee(sMinL);
              c.get(sMaxL).gt_s().if_(); c.get(sMaxL).set(sMinL); c.end();
              c.get(fLod).get(sMinL).f32convert_i32_s().f32max().get(sMaxL).f32convert_i32_s().f32min().set(fLod);
              c.get(sMipF).i32(1).eq().if_();
                c.get(fLod).f32c(0.5).f32add().f32floor().i32trunc_sat_f32_s().tee(sL0);
                c.get(sMaxL).gt_s().if_(); c.get(sMaxL).set(sL0); c.end();
                c.i32(1).set(fm);
              c.else_();
                c.get(fLod).f32floor().i32trunc_sat_f32_s().set(sL0);
                c.get(sL0).get(sMaxL).lt_s().if_();
                  c.get(fLod).get(sL0).f32convert_i32_s().f32sub().f32c(32767.0).f32mul().i32trunc_sat_f32_s().set(tmpLogI);
                  c.get(tmpLogI).i32(128).le_s().if_();
                    c.i32(1).set(fm);
                  c.else_(); c.get(tmpLogI).i32(32639).ge_s().if_();
                    c.get(sL0).i32(1).add().set(sL0); c.i32(1).set(fm);
                  c.else_();
                    c.get(tmpLogI).i16x8splat().set(fracQ15);
                    c.get(tmpD).i32(TD.LEVELS).add().get(sL0).i32(1).add().i32(5).shl().add().set(lOff1);
                    c.i32(2).set(fm);
                  c.end().end();
                c.else_();
                  c.i32(1).set(fm);
                c.end();
              c.end();
            c.end();
            c.get(tmpD).i32(TD.LEVELS).add().get(sL0).i32(5).shl().add().set(lOff0);
          c.end();
        c.end();
      c.end();
      fuseFast.push({ sn, tb, stOff, fm, lOff0, lOff1, flagsW, border, fracQ15 });
    }
  }
  const mulPk = fuseMulCount > 0 ? L.v128() : -1;
  return {
    insns, defsF, rReg, tReg, cReg, cZeroMap, vReg, sFastMap, plan, madSkipMap, madSunkTex, psConstPtr, sFlagsTmp, fuseMulCount, fuseFast, mulPk,
    S0: [L.v128(), L.v128()], S1: [L.v128(), L.v128()], S2: [L.v128(), L.v128()], RES: [L.v128(), L.v128()],
    coSnap: [L.v128(), L.v128()], cMask: [L.v128(), L.v128()], liveQ: [L.v128(), L.v128()],
  };
}

function emitIntSMPixelShader(desc, env) {
  const { c, dsPtr, getVar, liveMask, srcPk, t0, t1, t2, t3, fnLevel, fnLevelAxis, fnTrilin, fnPacked2D, fnPackedPair, psRes } = env;
  const { insns, defsF, rReg, tReg, cReg, cZeroMap, vReg, sFastMap, plan, madSkipMap, madSunkTex, fuseMulCount, fuseFast, mulPk, S0, S1, S2, RES, coSnap, cMask, liveQ } = psRes;
  const { liveOutMask, sinkMap, sunkSet, pairMap, pairedSecondSet } = plan;

  const emitFuseSample = (fmIdx, dstReg) => {
    const sf = fuseFast[fmIdx];
    getVar(sf.tb, 0); c.set(t0);
    getVar(sf.tb + 4, 0); c.set(t1);
    c.get(sf.fm).i32(1).eq().if_(T.v128);
      c.get(sf.lOff0).get(sf.flagsW).get(sf.border).get(t0).get(t1).call(fnLevel);
    c.else_(); c.get(sf.fm).i32(2).eq().if_(T.v128);
      c.get(sf.lOff0).get(sf.lOff1).get(sf.flagsW).get(sf.border).get(sf.fracQ15).get(t0).get(t1).call(fnTrilin);
    c.else_();
      c.get(dsPtr).i32(sf.stOff).add().get(t0).get(t1).f32c(0.0).i32(0).call(fnPacked2D);
    c.end().end().set(dstReg);
  };

  if (fuseMulCount > 0) {
    // Evaluate stage 4 (shroud) FIRST; if all 4 lanes are 0 (black shroud), skip ALL of Pass 1 and stages 5..6!
    emitFuseSample(0, mulPk);
    const keepMask = (desc.colorMask & 8) ? -1 : 0x00ffffff;
    c.get(mulPk);
    if (keepMask !== -1) c.i32x4const(keepMask).v128and();
    c.v128anytrue().eqz().if_();
      c.i32x4const(0).set(srcPk);
    c.else_();
  }

  const regKey = (tok) => (regType(tok) << 12) | (tok & 0x7ff);
  const dstWriteMask = (tok) => ((tok >> 16) & 0xf) || 0xf;
  const needsSnapBefore = new Set(), useSnapIn = new Map();
  for (let i = 0; i + 1 < insns.length; i++) {
    const a = insns[i], b = insns[i + 1];
    if (!b.coissue || !a.args.length || NO_DST_OPS.has(a.op) || a.op === 81 || a.op === 31 || a.op === 0) continue;
    const dk = regKey(a.args[0]);
    const bSrcs = NO_DST_OPS.has(b.op) ? b.args : b.args.slice(1);
    if (bSrcs.some((t) => regKey(t) === dk)) { needsSnapBefore.add(i); useSnapIn.set(i + 1, dk); }
  }

  for (const v of rReg.values()) { c.i16x8const(0).set(v[0]); c.i16x8const(0).set(v[1]); }
  // Convert any used v0/v1 vertex color ONCE per quad from SoA f32x4 -> AoS Q15 [lo, hi]!
  const TRANS_LO = [0, 1, 8, 9, 16, 17, 24, 25, 2, 3, 10, 11, 18, 19, 26, 27];
  const TRANS_HI = [4, 5, 12, 13, 20, 21, 28, 29, 6, 7, 14, 15, 22, 23, 30, 31];
  for (const [vi, dst] of vReg) {
    const base = vi ? OV.D1 : OV.D0;
    const f2i = (off, def) => { getVar(off, def); c.f32x4sat().f32x4const(32767.0).f32x4mul().f32x4nearest().i32x4ftrunc_s(); };
    f2i(base, 1.0); c.set(t0); f2i(base + 4, 1.0); c.set(t1);
    f2i(base + 8, 1.0); c.set(t2); f2i(base + 12, 1.0); c.set(t3);
    c.get(t0).get(t1).i16x8narrow_i32x4_s().set(t0); // [R0,R1,R2,R3, G0,G1,G2,G3]
    c.get(t2).get(t3).i16x8narrow_i32x4_s().set(t1); // [B0,B1,B2,B3, A0,A1,A2,A3]
    c.get(t0).get(t1).i8x16shuffle(TRANS_LO).set(dst[0]);
    c.get(t0).get(t1).i8x16shuffle(TRANS_HI).set(dst[1]);
  }
  if (sinkMap.size > 0) {
    const L_LO = [0, 1, 0, 1, 0, 1, 0, 1, 4, 5, 4, 5, 4, 5, 4, 5];
    const L_HI = [8, 9, 8, 9, 8, 9, 8, 9, 12, 13, 12, 13, 12, 13, 12, 13];
    c.get(liveMask).get(liveMask).i8x16shuffle(L_LO).set(liveQ[0]);
    c.get(liveMask).get(liveMask).i8x16shuffle(L_HI).set(liveQ[1]);
  }

  const emitTexldQ15 = (idx) => {
    const sn = insns[idx].args[0] & 7;
    const tv = tReg.get(sn);
    const sf = sFastMap.get(sn);
    const stageOff = DRAW_PS.STAGES + sn * 16;
    const tb = texOff(desc, sn);
    getVar(tb, 0); c.set(t0);
    getVar(tb + 4, 0); c.set(t1);
    if (sf.axisMode >= 0 && fnLevelAxis >= 0) {
      c.get(sf.axisMode).if_(T.v128);
        c.get(sf.lOff0).get(sf.axisMode).get(t0).get(t1).call(fnLevelAxis);
      c.else_(); c.get(sf.singleFast).if_(T.v128);
        c.get(sf.lOff0).get(sf.flagsW).get(sf.border).get(t0).get(t1).call(fnLevel);
      c.else_();
        c.get(dsPtr).i32(stageOff).add().get(t0).get(t1).f32c(0.0).i32(0).call(fnPacked2D);
      c.end().end().set(t0);
    } else {
      c.get(sf.singleFast).if_(T.v128);
        c.get(sf.lOff0).get(sf.flagsW).get(sf.border).get(t0).get(t1).call(fnLevel);
      c.else_();
        c.get(dsPtr).i32(stageOff).add().get(t0).get(t1).f32c(0.0).i32(0).call(fnPacked2D);
      c.end().set(t0);
    }
    // Exact 0..255 -> 0..32767 Q15 unpack: (x << 7) | (x >> 1) (0 -> 0, 255 -> 32767!)
    c.get(t0).i16x8extend_low_i8x16_u().tee(t1).i32(7).i16x8shl().get(t1).i32(1).i16x8shr_u().v128or().set(tv[0]);
    c.get(t0).i16x8extend_high_i8x16_u().tee(t1).i32(7).i16x8shl().get(t1).i32(1).i16x8shr_u().v128or().set(tv[1]);
  };

  const emitReadSrcQ15 = (tok, dst, snapKey) => {
    const rt = regType(tok), n = tok & 0x7ff;
    const s0 = (tok >> 16) & 3, s1 = (tok >> 18) & 3, s2 = (tok >> 20) & 3, s3 = (tok >> 22) & 3;
    const identSwz = s0 === 0 && s1 === 1 && s2 === 2 && s3 === 3;
    const shuf = identSwz ? null : [
      s0 * 2, s0 * 2 + 1, s1 * 2, s1 * 2 + 1, s2 * 2, s2 * 2 + 1, s3 * 2, s3 * 2 + 1,
      8 + s0 * 2, 8 + s0 * 2 + 1, 8 + s1 * 2, 8 + s1 * 2 + 1, 8 + s2 * 2, 8 + s2 * 2 + 1, 8 + s3 * 2, 8 + s3 * 2 + 1,
    ];
    const mod = (tok >> 24) & 0xf;
    let srcPair = null, constSingle = -1, defVals = null;
    if (snapKey !== undefined && regKey(tok) === snapKey) srcPair = coSnap;
    else if (rt === 0) srcPair = rReg.get(n & 7);
    else if (rt === 3) srcPair = tReg.get(n & 7);
    else if (rt === 1) srcPair = vReg.get(n & 1);
    else if (rt === 2) {
      if (defsF.has(n)) defVals = defsF.get(n);
      else constSingle = cReg.get(n & 31);
    }

    for (let h = 0; h < 2; h++) {
      if (defVals) {
        const q = (v) => Math.max(-32767, Math.min(32767, Math.round(v * 32767)));
        const a0 = q(defVals[s0]), a1 = q(defVals[s1]), a2 = q(defVals[s2]), a3 = q(defVals[s3]);
        c.i16x8const(a0, a1, a2, a3, a0, a1, a2, a3);
      } else {
        const reg = constSingle >= 0 ? constSingle : srcPair ? srcPair[h] : -1;
        if (reg < 0) c.i16x8const(0);
        else if (identSwz) c.get(reg);
        else c.get(reg).get(reg).i8x16shuffle(shuf);
      }
      if (mod === 1) { c.set(t0); c.i16x8const(0).get(t0).i16x8sub_sat_s(); }
      else if (mod === 2) c.i16x8const(16384).i16x8sub_sat_s();
      else if (mod === 3) { c.set(t0); c.i16x8const(16384).get(t0).i16x8sub_sat_s(); }
      else if (mod === 4) { c.i16x8const(16384).i16x8sub_sat_s().tee(t0).get(t0).i16x8add_sat_s(); }
      else if (mod === 5) { c.set(t0); c.i16x8const(16384).get(t0).i16x8sub_sat_s().tee(t0).get(t0).i16x8add_sat_s(); }
      else if (mod === 6 || mod === 13) { c.set(t0); c.i16x8const(32767).get(t0).i16x8sub_sat_s(); }
      c.set(dst[h]);
    }
  };

  const emitWriteDstQ15 = (tok, srcPair) => {
    const rt = regType(tok), n = tok & 0x7ff;
    const dm = dstWriteMask(tok);
    const sat = ((tok >> 20) & 0xf) === 1;
    const shRaw = (tok >> 24) & 0xf, sh = shRaw > 7 ? shRaw - 16 : shRaw;
    const target = rt === 0 ? rReg.get(n & 7) : rt === 3 ? tReg.get(n & 7) : null;
    if (!target) return;
    const m0 = (dm & 1) ? -1 : 0, m1 = (dm & 2) ? -1 : 0, m2 = (dm & 4) ? -1 : 0, m3 = (dm & 8) ? -1 : 0;
    for (let h = 0; h < 2; h++) {
      c.get(srcPair[h]);
      if (sh === 1) c.tee(t0).get(t0).i16x8add_sat_s();
      else if (sh === 2) c.tee(t0).get(t0).i16x8add_sat_s().tee(t0).get(t0).i16x8add_sat_s();
      else if (sh === -1) c.i32(1).i16x8shr_s();
      if (sat) c.i16x8const(0).i16x8max_s();
      if (dm === 15) c.set(target[h]);
      else c.get(target[h]).i16x8const(m0, m1, m2, m3, m0, m1, m2, m3).i16x8select().set(target[h]);
    }
  };

  for (let idx = 0; idx < insns.length; idx++) {
    const { op, args } = insns[idx];
    if (op === 0 || op === 31 || op === 0xfffd || op === 81) continue;
    if (!liveOutMask[idx] || sunkSet.has(idx) || pairedSecondSet.has(idx) || madSunkTex.has(idx)) continue;

    if (needsSnapBefore.has(idx)) {
      const rt = regType(args[0]), n = args[0] & 0x7ff;
      const sp = rt === 0 ? rReg.get(n & 7) : rt === 3 ? tReg.get(n & 7) : null;
      if (sp) { c.get(sp[0]).set(coSnap[0]); c.get(sp[1]).set(coSnap[1]); }
    }
    const snapKey = useSnapIn.get(idx);
    const dstTok = args[0];

    switch (op) {
      case 66: {
        const jPair = pairMap.get(idx);
        if (jPair !== undefined && fnPackedPair >= 0) {
          const snA = args[0] & 7, snB = insns[jPair].args[0] & 7;
          const tvA = tReg.get(snA), tvB = tReg.get(snB);
          const tb = texOff(desc, snA);
          getVar(tb, 0); c.set(t0);
          getVar(tb + 4, 0); c.set(t1);
          c.get(dsPtr).i32(DRAW_PS.STAGES + snA * 16).add()
            .get(dsPtr).i32(DRAW_PS.STAGES + snB * 16).add()
            .get(t0).get(t1).call(fnPackedPair).set(t3).set(t2);
          c.get(t2).i16x8extend_low_i8x16_u().tee(t1).i32(7).i16x8shl().get(t1).i32(1).i16x8shr_u().v128or().set(tvA[0]);
          c.get(t2).i16x8extend_high_i8x16_u().tee(t1).i32(7).i16x8shl().get(t1).i32(1).i16x8shr_u().v128or().set(tvA[1]);
          c.get(t3).i16x8extend_low_i8x16_u().tee(t1).i32(7).i16x8shl().get(t1).i32(1).i16x8shr_u().v128or().set(tvB[0]);
          c.get(t3).i16x8extend_high_i8x16_u().tee(t1).i32(7).i16x8shl().get(t1).i32(1).i16x8shr_u().v128or().set(tvB[1]);
        } else {
          emitTexldQ15(idx);
        }
        break;
      }
      case 1: emitReadSrcQ15(args[1], RES, snapKey); emitWriteDstQ15(dstTok, RES); break;
      case 2:
        emitReadSrcQ15(args[1], S0, snapKey); emitReadSrcQ15(args[2], S1, snapKey);
        for (let h = 0; h < 2; h++) c.get(S0[h]).get(S1[h]).i16x8add_sat_s().set(RES[h]);
        emitWriteDstQ15(dstTok, RES); break;
      case 3:
        emitReadSrcQ15(args[1], S0, snapKey); emitReadSrcQ15(args[2], S1, snapKey);
        for (let h = 0; h < 2; h++) c.get(S0[h]).get(S1[h]).i16x8sub_sat_s().set(RES[h]);
        emitWriteDstQ15(dstTok, RES); break;
      case 5:
        emitReadSrcQ15(args[1], S0, snapKey); emitReadSrcQ15(args[2], S1, snapKey);
        for (let h = 0; h < 2; h++) c.get(S0[h]).get(S1[h]).i16x8q15mulr_sat_s().set(RES[h]);
        emitWriteDstQ15(dstTok, RES); break;
      case 4: {
        const ms = madSkipMap.get(idx);
        if (ms) {
          c.get(cZeroMap.get(ms.cn)).eqz().if_();
            emitTexldQ15(ms.texIdx);
            emitReadSrcQ15(args[1], S0, snapKey); emitReadSrcQ15(args[2], S1, snapKey); emitReadSrcQ15(args[3], S2, snapKey);
            for (let h = 0; h < 2; h++) c.get(S0[h]).get(S1[h]).i16x8q15mulr_sat_s().get(S2[h]).i16x8add_sat_s().set(RES[h]);
            emitWriteDstQ15(dstTok, RES);
          c.end();
        } else {
          emitReadSrcQ15(args[1], S0, snapKey); emitReadSrcQ15(args[2], S1, snapKey); emitReadSrcQ15(args[3], S2, snapKey);
          for (let h = 0; h < 2; h++) c.get(S0[h]).get(S1[h]).i16x8q15mulr_sat_s().get(S2[h]).i16x8add_sat_s().set(RES[h]);
          emitWriteDstQ15(dstTok, RES);
        }
        break;
      }
      case 18:
        emitReadSrcQ15(args[1], S0, snapKey); emitReadSrcQ15(args[2], S1, snapKey); emitReadSrcQ15(args[3], S2, snapKey);
        for (let h = 0; h < 2; h++) {
          c.get(S1[h]).get(S0[h]).i16x8q15mulr_sat_s()
            .get(S2[h]).i16x8const(32767).get(S0[h]).i16x8sub_sat_s().i16x8q15mulr_sat_s()
            .i16x8add_sat_s().set(RES[h]);
        }
        emitWriteDstQ15(dstTok, RES); break;
      case 8: {
        emitReadSrcQ15(args[1], S0, snapKey); emitReadSrcQ15(args[2], S1, snapKey);
        const BCAST = [0, 1, 0, 1, 0, 1, 0, 1, 4, 5, 4, 5, 4, 5, 4, 5];
        for (let h = 0; h < 2; h++) {
          c.get(S0[h]).i16x8const(-1, -1, -1, 0, -1, -1, -1, 0).v128and().i32(1).i16x8shr_s()
            .get(S1[h]).i32x4dot_i16x8_s().tee(t0)
            .get(t0).get(t0).i32x4shuffle(1, 0, 3, 2).i32x4add()
            .i32x4const(8192).i32x4add().i32(14).i32x4shr_s().tee(t0)
            .get(t0).i16x8narrow_i32x4_s().tee(t0).get(t0).i8x16shuffle(BCAST).set(RES[h]);
        }
        emitWriteDstQ15(dstTok, RES); break;
      }
      case 80: {
        emitReadSrcQ15(args[1], S0, snapKey);
        c.get(S0[0]).i16x8const(16384).i16x8gt_s().set(cMask[0]);
        c.get(S0[1]).i16x8const(16384).i16x8gt_s().set(cMask[1]);
        const sk = sinkMap.get(idx);
        if (sk) {
          if (sk.trueTexIdx >= 0) {
            c.get(cMask[0]).get(liveQ[0]).v128and().get(cMask[1]).get(liveQ[1]).v128and().v128or().v128anytrue().if_();
              emitTexldQ15(sk.trueTexIdx);
            c.end();
          }
          if (sk.falseTexIdx >= 0) {
            c.get(liveQ[0]).get(cMask[0]).v128andnot().get(liveQ[1]).get(cMask[1]).v128andnot().v128or().v128anytrue().if_();
              emitTexldQ15(sk.falseTexIdx);
            c.end();
          }
        }
        emitReadSrcQ15(args[2], S1, snapKey); emitReadSrcQ15(args[3], S2, snapKey);
        for (let h = 0; h < 2; h++) c.get(S1[h]).get(S2[h]).get(cMask[h]).i16x8select().set(RES[h]);
        emitWriteDstQ15(dstTok, RES); break;
      }
    }
  }

  // Pack r0 Q15 -> RGBA8 srcPk in 4 SIMD ops!
  const outR0 = rReg.get(0);
  c.get(outR0[0]).i16x8const(0).i16x8max_s().i16x8const(255).i16x8q15mulr_sat_s().set(t0);
  c.get(outR0[1]).i16x8const(0).i16x8max_s().i16x8const(255).i16x8q15mulr_sat_s().set(t1);
  c.get(t0).get(t1).i8x16narrow_i16x8_u().set(srcPk);
  if (fuseMulCount > 0) {
    // Evaluate remaining P2 multiplicative stages AFTER P1 (reduces register pressure during P1),
    // keeping exact unfused rounding order: mulPk = div255(div255(s4*s5)*s6), srcPk = div255(P1 * mulPk)!
    for (let fmIdx = 1; fmIdx < fuseMulCount; fmIdx++) {
      emitFuseSample(fmIdx, t2);
      c.get(mulPk).i16x8extend_low_i8x16_u().get(t2).i16x8extend_low_i8x16_u().i16x8mul();
      emitDiv255(c, t0); c.set(t0);
      c.get(mulPk).i16x8extend_high_i8x16_u().get(t2).i16x8extend_high_i8x16_u().i16x8mul();
      emitDiv255(c, t1); c.set(t1);
      c.get(t0).get(t1).i8x16narrow_i16x8_u().set(mulPk);
    }
    c.get(srcPk).i16x8extend_low_i8x16_u().get(mulPk).i16x8extend_low_i8x16_u().i16x8mul();
    emitDiv255(c, t0); c.set(t0);
    c.get(srcPk).i16x8extend_high_i8x16_u().get(mulPk).i16x8extend_high_i8x16_u().i16x8mul();
    emitDiv255(c, t1); c.set(t1);
    c.get(t0).get(t1).i8x16narrow_i16x8_u().set(srcPk);
    c.end();
  }
}

// ============================================================================
// Float32 Pixel Shader Local Allocator (shared across FF general and SM1/2/3)
// ============================================================================
function preparePsLocals(desc, L, c, dsPtr) {
  if (!desc.psCode) {
    const stages = desc.stages ?? [];
    let usesBump = false, usesTemp = false, usesSpec = !!desc.specular;
    for (let i = 0; i < Math.min(MAX_STAGES, stages.length); i++) {
      const st = stages[i];
      if (!st || st.colorOp === TOP.DISABLE) break;
      if (st.colorOp === TOP.BUMPENVMAP || st.colorOp === TOP.BUMPENVMAPLUMINANCE) usesBump = true;
      if (st.resultTemp) usesTemp = true;
      for (const a of [st.colorArg1, st.colorArg2, st.colorArg0, st.alphaArg1, st.alphaArg2, st.alphaArg0]) {
        if ((a & TA.SELECTMASK) === TA.TEMP) usesTemp = true;
        if ((a & TA.SELECTMASK) === TA.SPECULAR) usesSpec = true;
      }
    }
    const bumpPtr = usesBump ? L.i32() : -1;
    if (usesBump) c.get(dsPtr).i32load(DRAW_PS.BUMP_ENV_PTR).set(bumpPtr);
    return {
      dif: L.vec4(), spec: usesSpec ? L.vec4() : null,
      cur: L.vec4(), tmp: usesTemp ? L.vec4() : null, tex: L.vec4(),
      a1: L.vec4(), a2: L.vec4(), a0: L.vec4(),
      bump: usesBump ? Array.from({ length: 8 }, () => [L.v128(), L.v128()]) : null,
      bumpPtr,
      sFlagsTmp: L.i32(),
    };
  }
  const insns = foldUniformCmps(parsePsInstructions(desc.psCode), desc.psCode, desc.uSign);
  const plan = computeSmPlan(insns, desc);
  const { liveOutMask, sinkMap, pairMap, pcf4Map, straightLine } = plan;
  const version = desc.psCode[0] & 0xffff, major = version >> 8, minor = version & 0xff;
  const sm2 = major >= 2, sm1Only = major < 2 && minor < 4;
  const usedR = new Set(), usedT = new Set(), initT = new Set(), usedM3 = new Set();
  let hasCoissue = false;
  for (let idx = 0; idx < insns.length; idx++) {
    const { op, args, coissue } = insns[idx];
    if (coissue) hasCoissue = true;
    if (op === 0 || op === 0xfffd || op === 81 || op === 48 || op === 47 || op === 31) continue;
    if (!NO_DST_OPS.has(op) && op !== 65 && op !== 87 && !liveOutMask[idx]) continue;
    if (op >= 71 && op <= 77) usedM3.add(args[0] & 7);
    if (sm1Only) {
      if (op === 65 && args.length === 1 && regType(args[0]) === 3 && !usedT.has(args[0] & 7)) initT.add(args[0] & 7);
      if ((op >= 64 && op <= 77) || op === 82 || op === 83 || op === 85 || op === 86) usedT.add(args[0] & 7);
      else if (args.length && !NO_DST_OPS.has(op) && regType(args[0]) === 3) usedT.add(args[0] & 7);
    }
    for (const tok of args) {
      const rt = regType(tok), n = tok & 0x7ff;
      if (rt === 0) usedR.add(n & 31);
      if (sm1Only && rt === 3 && !usedT.has(n & 7)) { usedT.add(n & 7); initT.add(n & 7); }
    }
  }
  if (major < 2) usedR.add(0);

  // Compute exact per-channel live intervals & zero-init set for straight-line SM2/3 shaders:
  // colors non-overlapping (r, ch) lifetimes into minimal physical v128 locals (cuts P#31 from 44 -> ~17 locals!)
  // and skips zero-initializing channels that are unconditionally written before first read!
  const rReg = new Map(), tReg = new Map(), m3Reg = new Map();
  let needZeroInitLocs = null; // Set<localId> or null (null => zero-init all rReg)
  let oC0NeedsZeroInit = true;
  if (sm2 && straightLine && !hasCoissue) {
    // Effective execution position of each instruction (accounts for sunk, paired, and pcf4 moves!)
    const eff = new Int32Array(insns.length);
    for (let i = 0; i < insns.length; i++) eff[i] = i;
    for (const [k, sk] of sinkMap) {
      if (sk.trueTexIdx >= 0) eff[sk.trueTexIdx] = k;
      if (sk.falseTexIdx >= 0) eff[sk.falseTexIdx] = k;
    }
    for (const [i, j] of pairMap) eff[j] = i;
    for (const [i, rest] of pcf4Map) for (const j of rest) eff[j] = i;

    const firstDef = new Map(), firstUse = new Map(), lastTouch = new Map();
    const touch = (ck, pos, isWrite) => {
      if (isWrite) {
        if (!firstDef.has(ck) || pos < firstDef.get(ck)) firstDef.set(ck, pos);
      } else {
        if (!firstUse.has(ck) || pos < firstUse.get(ck)) firstUse.set(ck, pos);
      }
      if (!lastTouch.has(ck) || pos > lastTouch.get(ck)) lastTouch.set(ck, pos);
    };
    const markSrcRead = (tok, outMask, pos) => {
      if (regType(tok) !== 0) return;
      const r = tok & 31, mod = (tok >> 24) & 0xf;
      const swz = [(tok >> 16) & 3, (tok >> 18) & 3, (tok >> 20) & 3, (tok >> 22) & 3];
      let rm = 0;
      for (let m = 0; m < 4; m++) if (outMask & (1 << m)) rm |= 1 << swz[m];
      if (mod === 9) rm |= 4;
      if (mod === 10) rm |= 8;
      for (let m = 0; m < 4; m++) if (rm & (1 << m)) touch((r << 2) | m, pos, false);
    };
    let oC0WrittenMask = 0;
    for (let i = 0; i < insns.length; i++) {
      const { op, ctrl, args } = insns[i];
      if (op === 0 || op === 0xfffd || op === 81 || op === 48 || op === 47 || op === 31) continue;
      if (!NO_DST_OPS.has(op) && op !== 65 && op !== 87 && !liveOutMask[i]) continue;
      const pos = eff[i];
      if (op === 65) { markSrcRead(args.length > 1 ? args[1] : args[0], 7, pos); continue; }
      if (op === 87) { markSrcRead(args[0], 3, pos); continue; }
      if (NO_DST_OPS.has(op)) continue;
      const dstTok = args[0], dm = ((dstTok >> 16) & 0xf) || 0xf, used = liveOutMask[i] & dm;
      if (op === 66) {
        const sn = args[2] & 0xf, k = desc.cube?.[sn] ? 'cube' : desc.volume?.[sn] ? 'volume' : '2d';
        markSrcRead(args[1], k !== '2d' ? 7 : (ctrl & 3) ? 11 : 3, pos);
      } else if (op === 95) markSrcRead(args[1], 15, pos);
      else if (op === 93) markSrcRead(args[1], 7, pos);
      else if (op === 6 || op === 7 || op === 14 || op === 15 || op === 37) markSrcRead(args[1], 1, pos);
      else if (op === 32) { markSrcRead(args[1], 1, pos); markSrcRead(args[2], 1, pos); }
      else if (op === 8 || op === 33) { markSrcRead(args[1], 7, pos); markSrcRead(args[2], 7, pos); }
      else if (op === 9) { markSrcRead(args[1], 15, pos); markSrcRead(args[2], 15, pos); }
      else if (op === 36) markSrcRead(args[1], 7, pos);
      else if (op === 90) { markSrcRead(args[1], 3, pos); markSrcRead(args[2], 3, pos); markSrcRead(args[3], 1, pos); }
      else if (op === 80) { markSrcRead(args[1], 1, pos); markSrcRead(args[2], used, pos); markSrcRead(args[3], used, pos); }
      else if (op >= 20 && op <= 24) { markSrcRead(args[1], (op === 20 || op === 21) ? 15 : 7, pos); markSrcRead(args[2], (op === 20 || op === 21) ? 15 : 7, pos); }
      else { for (let k = 1; k < args.length; k++) markSrcRead(args[k], used, pos); }
      if (regType(dstTok) === 0) {
        const r = dstTok & 31;
        for (let m = 0; m < 4; m++) if (used & (1 << m)) touch((r << 2) | m, pos, true);
      } else if (regType(dstTok) === 8) {
        oC0WrittenMask |= dm;
      }
    }
    oC0NeedsZeroInit = (oC0WrittenMask & 15) !== 15;

    // Build intervals and greedily color into physical v128 locals!
    const intervals = [];
    const zeroInitCks = new Set();
    for (const ck of lastTouch.keys()) {
      const fd = firstDef.get(ck) ?? Infinity;
      const fu = firstUse.get(ck) ?? Infinity;
      const needZ = fu <= fd;
      if (needZ) zeroInitCks.add(ck);
      intervals.push({ ck, start: needZ ? -1 : fd, end: lastTouch.get(ck) });
    }
    intervals.sort((a, b) => a.start - b.start || a.end - b.end);
    const poolEnd = [];
    const poolLoc = [];
    const ckToLoc = new Map();
    needZeroInitLocs = new Set();
    for (const iv of intervals) {
      let slot = -1;
      for (let s = 0; s < poolEnd.length; s++) {
        if (poolEnd[s] < iv.start) { slot = s; break; }
      }
      if (slot < 0) { slot = poolLoc.length; poolLoc.push(L.v128()); poolEnd.push(-2); }
      poolEnd[slot] = iv.end;
      ckToLoc.set(iv.ck, poolLoc[slot]);
      if (zeroInitCks.has(iv.ck)) needZeroInitLocs.add(poolLoc[slot]);
    }
    const deadDummy = L.v128();
    for (const r of usedR) {
      rReg.set(r, [0, 1, 2, 3].map((m) => ckToLoc.get((r << 2) | m) ?? deadDummy));
    }
  } else {
    for (const r of usedR) rReg.set(r, L.vec4());
  }
  for (const t of usedT) tReg.set(t, L.vec4());
  for (const m of usedM3) m3Reg.set(m, [L.v128(), L.v128(), L.v128()]);
  const psConstPtr = L.i32(), bumpPtr = L.i32(), sFlagsTmp = L.i32();
  const cMaskV = L.v128();
  let earlyPk = -1, earlyFast = null;
  if (plan.earlyZeroMul) {
    earlyPk = L.v128();
    const singleFast = L.i32(), lOff0 = L.i32(), flagsW = L.i32(), border = L.i32();
    const stOff = DRAW_PS.STAGES + plan.earlyZeroMul.sn * 16;
    c.get(dsPtr).i32load(stOff + 4).tee(sFlagsTmp).i32(1 << 25).and().tee(singleFast).if_();
      c.get(dsPtr).i32load(stOff).i32(TD.LEVELS).add().set(lOff0);
      c.get(sFlagsTmp).i32(0x3f).and().get(sFlagsTmp).i32(20).shr_u().i32(192).and().or().set(flagsW);
      c.get(dsPtr).i32load(stOff + 12).set(border);
    c.end();
    earlyFast = { singleFast, lOff0, flagsW, border };
  }
  // Hoist psConstPtr & bumpPtr ONCE outside the block/quad loops!
  c.get(dsPtr).i32load(DRAW_PS.PS_CONST_PTR).set(psConstPtr);
  c.get(dsPtr).i32load(DRAW_PS.BUMP_ENV_PTR).set(bumpPtr);
  return {
    insns, rReg, tReg, initT, m3Reg, plan, needZeroInitLocs, oC0NeedsZeroInit,
    S0: L.vec4(), S1: L.vec4(), S2: L.vec4(), RES: L.vec4(),
    coSnap: hasCoissue ? L.vec4() : null, psConstPtr, bumpPtr, sFlagsTmp, cMaskV, earlyPk, earlyFast,
  };
}

// ============================================================================
// Float32 Fixed-Function Pixel Shader Emitter (all 26 D3DTOP ops, fog, specular, bump, cube/vol!)
// ============================================================================
function emitFFPixelShader(desc, env) {
  const { c, dsPtr, getVar, resR, resG, resB, resA, t0, t1, t2, t3, fnLevel, fnPacked2D, fnUnpack, fnSample2D, fnSampleCube, fnSampleVol, psRes } = env;
  const { dif, spec, cur, tmp, tex, a1, a2, a0, bump, bumpPtr, sFlagsTmp } = psRes;
  const inv255 = 1 / 255;

  for (let m = 0; m < 4; m++) { getVar(OV.D0 + m * 4, 1.0); c.tee(dif[m]).set(cur[m]); }
  if (spec) for (let m = 0; m < 4; m++) { getVar(OV.D1 + m * 4, 0.0); c.set(spec[m]); }
  if (tmp) for (let m = 0; m < 4; m++) c.f32x4const(0).set(tmp[m]);

  const emitReadArg = (arg, alphaOnly, dst) => {
    const sel = arg & TA.SELECTMASK;
    const comp = (arg & TA.COMPLEMENT) !== 0;
    const arep = (arg & TA.ALPHAREPLICATE) !== 0;
    const loadSrc = (ch) => {
      const k = arep ? 3 : ch;
      switch (sel) {
        case TA.DIFFUSE: c.get(dif[k]); break;
        case TA.CURRENT: c.get(cur[k]); break;
        case TA.TEXTURE: c.get(tex[k]); break;
        case TA.TFACTOR: c.get(dsPtr).v128load32splat(DRAW_PS.TFACTOR + k * 4); break;
        case TA.SPECULAR: if (spec) c.get(spec[k]); else c.f32x4const(0); break;
        case TA.TEMP: c.get(tmp[k]); break;
        default: c.get(cur[k]); break;
      }
      if (comp) c.f32x4neg().f32x4const(1.0).f32x4add();
    };
    if (alphaOnly) { loadSrc(3); c.set(dst[3]); }
    else { for (let m = 0; m < 3; m++) { loadSrc(m); c.set(dst[m]); } }
  };

  const emitStageOp = (op, arg1, arg2, arg0, alphaOnly, dst) => {
    const lo = alphaOnly ? 3 : 0, hi = alphaOnly ? 4 : 3;
    emitReadArg(arg1, alphaOnly, a1);
    const needA2 = op !== TOP.SELECTARG1 && op !== TOP.PREMODULATE;
    const needA0 = op === TOP.MULTIPLYADD || op === TOP.LERP;
    if (needA2) emitReadArg(arg2, alphaOnly, a2);
    if (needA0) emitReadArg(arg0, alphaOnly, a0);

    if (op === TOP.DOTPRODUCT3) {
      emitReadArg(arg1, false, a1);
      emitReadArg(arg2, false, a2);
      c.get(a1[0]).f32x4const(0.5).f32x4sub().get(a2[0]).f32x4const(0.5).f32x4sub().f32x4mul().set(t0);
      c.fma(() => c.get(a1[1]).f32x4const(0.5).f32x4sub(), () => c.get(a2[1]).f32x4const(0.5).f32x4sub(), () => c.get(t0)).set(t0);
      c.fma(() => c.get(a1[2]).f32x4const(0.5).f32x4sub(), () => c.get(a2[2]).f32x4const(0.5).f32x4sub(), () => c.get(t0))
        .f32x4const(4.0).f32x4mul().f32x4sat().set(t0);
      for (let m = 0; m < 4; m++) c.get(t0).set(dst[m]);
      return;
    }

    for (let m = lo; m < hi; m++) {
      switch (op) {
        case TOP.SELECTARG1: case TOP.PREMODULATE: c.get(a1[m]); break;
        case TOP.SELECTARG2: c.get(a2[m]); break;
        case TOP.MODULATE: c.get(a1[m]).get(a2[m]).f32x4mul(); break;
        case TOP.MODULATE2X: c.get(a1[m]).get(a2[m]).f32x4mul().f32x4const(2.0).f32x4mul(); break;
        case TOP.MODULATE4X: c.get(a1[m]).get(a2[m]).f32x4mul().f32x4const(4.0).f32x4mul(); break;
        case TOP.ADD: c.get(a1[m]).get(a2[m]).f32x4add(); break;
        case TOP.ADDSIGNED: c.get(a1[m]).get(a2[m]).f32x4add().f32x4const(0.5).f32x4sub(); break;
        case TOP.ADDSIGNED2X: c.get(a1[m]).get(a2[m]).f32x4add().f32x4const(0.5).f32x4sub().f32x4const(2.0).f32x4mul(); break;
        case TOP.SUBTRACT: c.get(a1[m]).get(a2[m]).f32x4sub(); break;
        case TOP.ADDSMOOTH:
          c.fma(() => c.get(a2[m]), () => c.f32x4const(1.0).get(a1[m]).f32x4sub(), () => c.get(a1[m])); break;
        case TOP.BLENDDIFFUSEALPHA:
          c.fma(() => c.get(dif[3]), () => c.get(a1[m]).get(a2[m]).f32x4sub(), () => c.get(a2[m])); break;
        case TOP.BLENDTEXTUREALPHA:
          c.fma(() => c.get(tex[3]), () => c.get(a1[m]).get(a2[m]).f32x4sub(), () => c.get(a2[m])); break;
        case TOP.BLENDFACTORALPHA:
          c.fma(() => c.get(dsPtr).v128load32splat(DRAW_PS.TFACTOR + 12), () => c.get(a1[m]).get(a2[m]).f32x4sub(), () => c.get(a2[m])); break;
        case TOP.BLENDTEXTUREALPHAPM:
          c.fma(() => c.get(a2[m]), () => c.f32x4const(1.0).get(tex[3]).f32x4sub(), () => c.get(a1[m])); break;
        case TOP.BLENDCURRENTALPHA:
          c.fma(() => c.get(cur[3]), () => c.get(a1[m]).get(a2[m]).f32x4sub(), () => c.get(a2[m])); break;
        case TOP.MODULATEALPHA_ADDCOLOR:
          if (alphaOnly) c.get(a1[3]);
          else { emitReadArg(arg1, true, a1); c.fma(() => c.get(a1[3]), () => c.get(a2[m]), () => c.get(a1[m])); }
          break;
        case TOP.MODULATECOLOR_ADDALPHA:
          if (alphaOnly) c.get(a1[3]);
          else { emitReadArg(arg1, true, a1); c.fma(() => c.get(a1[m]), () => c.get(a2[m]), () => c.get(a1[3])); }
          break;
        case TOP.MODULATEINVALPHA_ADDCOLOR:
          if (alphaOnly) c.get(a1[3]);
          else { emitReadArg(arg1, true, a1); c.fma(() => c.f32x4const(1.0).get(a1[3]).f32x4sub(), () => c.get(a2[m]), () => c.get(a1[m])); }
          break;
        case TOP.MODULATEINVCOLOR_ADDALPHA:
          if (alphaOnly) c.get(a1[3]);
          else { emitReadArg(arg1, true, a1); c.fma(() => c.f32x4const(1.0).get(a1[m]).f32x4sub(), () => c.get(a2[m]), () => c.get(a1[3])); }
          break;
        case TOP.MULTIPLYADD:
          c.fma(() => c.get(a1[m]), () => c.get(a2[m]), () => c.get(a0[m])); break;
        case TOP.LERP:
          c.fma(() => c.get(a1[m]), () => c.get(a0[m]).get(a2[m]).f32x4sub(), () => c.get(a2[m])); break;
        default: c.get(a1[m]); break;
      }
      c.f32x4sat().set(dst[m]);
    }
  };

  const stages = desc.stages ?? [];
  for (let i = 0; i < Math.min(MAX_STAGES, stages.length); i++) {
    const st = stages[i];
    if (!st || st.colorOp === TOP.DISABLE) break;
    if (st.bound) {
      const tb = texOff(desc, i);
      getVar(tb, 0); c.set(t0);
      getVar(tb + 4, 0); c.set(t1);
      if (i > 0 && bump && (stages[i - 1].colorOp === TOP.BUMPENVMAP || stages[i - 1].colorOp === TOP.BUMPENVMAPLUMINANCE)) {
        c.get(bumpPtr).if_();
          const bo = (i - 1) * 16;
          c.fma(() => c.get(bumpPtr).v128load32splat(bo), () => c.get(bump[i - 1][0]), () => c.get(t0)).set(t0);
          c.fma(() => c.get(bumpPtr).v128load32splat(bo + 4), () => c.get(bump[i - 1][1]), () => c.get(t0)).set(t0);
          c.fma(() => c.get(bumpPtr).v128load32splat(bo + 8), () => c.get(bump[i - 1][0]), () => c.get(t1)).set(t1);
          c.fma(() => c.get(bumpPtr).v128load32splat(bo + 12), () => c.get(bump[i - 1][1]), () => c.get(t1)).set(t1);
        c.end();
      }
      const stageOff = DRAW_PS.STAGES + i * 16;
      if (st.cube) {
        getVar(tb + 8, 0); c.set(t2);
        c.get(dsPtr).i32(stageOff).add().get(t0).get(t1).get(t2).call(fnSampleCube);
        c.set(tex[3]).set(tex[2]).set(tex[1]).set(tex[0]);
      } else if (st.volume) {
        getVar(tb + 8, 0); c.set(t2);
        c.get(dsPtr).i32(stageOff).add().get(t0).get(t1).get(t2).call(fnSampleVol);
        c.set(tex[3]).set(tex[2]).set(tex[1]).set(tex[0]);
      } else {
        if (st.projected) {
          getVar(tb + 12, 1.0); c.set(t2);
          c.f32x4const(1.0).get(t2).f32x4const(1e-6).f32x4fmax().f32x4div().set(t3);
          c.get(t0).get(t3).f32x4mul().set(t0);
          c.get(t1).get(t3).f32x4mul().set(t1);
        }
        const ch = desc.ch?.[i] ?? 4;
        const isFl = !!desc.fl?.[i] || ch < 4;
        const isBumpSt = st.colorOp === TOP.BUMPENVMAP || st.colorOp === TOP.BUMPENVMAPLUMINANCE;
        if (!isFl && ch === 4 && fnPacked2D >= 0) {
          if (fnLevel >= 0) {
            c.get(dsPtr).i32load(stageOff + 4).tee(sFlagsTmp).i32(1 << 25).and().if_(T.v128);
              c.get(dsPtr).i32load(stageOff).i32(TD.LEVELS).add()
                .get(sFlagsTmp).i32(0x3f).and().get(sFlagsTmp).i32(20).shr_u().i32(192).and().or()
                .get(dsPtr).i32load(stageOff + 12)
                .get(t0).get(t1).call(fnLevel);
            c.else_();
              c.get(dsPtr).i32(stageOff).add().get(t0).get(t1).f32c(0.0).i32(0).call(fnPacked2D);
            c.end().set(t0);
          } else {
            c.get(dsPtr).i32(stageOff).add().get(t0).get(t1).f32c(0.0).i32(0).call(fnPacked2D).set(t0);
          }
          if (isBumpSt) {
            c.f32x4const(2 / 255).set(t1);
            c.get(t0).i32x4const(0xff).v128and().f32x4convert_i32x4_s().get(t1).f32x4mul().f32x4const(1.0).f32x4sub().set(bump[i][0]);
            c.get(t0).i32(8).i32x4shr_u().i32x4const(0xff).v128and().f32x4convert_i32x4_s().get(t1).f32x4mul().f32x4const(1.0).f32x4sub().set(bump[i][1]);
            continue;
          }
          const unpackLin = () => {
            c.f32x4const(inv255).set(t1);
            c.get(t0).i32x4const(0xff).v128and().f32x4convert_i32x4_s().get(t1).f32x4mul().set(tex[0]);
            c.get(t0).i32(8).i32x4shr_u().i32x4const(0xff).v128and().f32x4convert_i32x4_s().get(t1).f32x4mul().set(tex[1]);
            c.get(t0).i32(16).i32x4shr_u().i32x4const(0xff).v128and().f32x4convert_i32x4_s().get(t1).f32x4mul().set(tex[2]);
            c.get(t0).i32(24).i32x4shr_u().f32x4convert_i32x4_s().get(t1).f32x4mul().set(tex[3]);
          };
          if (!desc.anySrgbTex) {
            unpackLin();
          } else {
            c.get(dsPtr).i32load(stageOff + 4).i32(1 << 24).and().eqz().if_();
              unpackLin();
            c.else_();
              c.get(t0).i32(1).call(fnUnpack).set(tex[3]).set(tex[2]).set(tex[1]).set(tex[0]);
            c.end();
          }
        } else {
          c.get(dsPtr).i32(stageOff).add().get(t0).get(t1).f32c(0.0).i32(0).call(fnSample2D);
          c.set(tex[3]).set(tex[2]).set(tex[1]).set(tex[0]);
        }
      }
    } else {
      c.f32x4const(0).set(tex[0]); c.f32x4const(0).set(tex[1]); c.f32x4const(0).set(tex[2]); c.f32x4const(1).set(tex[3]);
    }

    if (st.colorOp === TOP.BUMPENVMAP || st.colorOp === TOP.BUMPENVMAPLUMINANCE) {
      c.get(tex[0]).f32x4const(2.0).f32x4mul().f32x4const(1.0).f32x4sub().set(bump[i][0]);
      c.get(tex[1]).f32x4const(2.0).f32x4mul().f32x4const(1.0).f32x4sub().set(bump[i][1]);
      continue;
    }

    const dst = st.resultTemp ? tmp : cur;
    emitStageOp(st.colorOp, st.colorArg1, st.colorArg2, st.colorArg0, false, dst);
    if (st.colorOp !== TOP.DOTPRODUCT3 && st.alphaOp !== TOP.DISABLE) {
      emitStageOp(st.alphaOp, st.alphaArg1, st.alphaArg2, st.alphaArg0, true, dst);
    }
  }

  c.get(cur[0]).set(resR); c.get(cur[1]).set(resG); c.get(cur[2]).set(resB); c.get(cur[3]).set(resA);
  if (desc.specular && spec) {
    c.get(resR).get(spec[0]).f32x4add().f32x4sat().set(resR);
    c.get(resG).get(spec[1]).f32x4add().f32x4sat().set(resG);
    c.get(resB).get(spec[2]).f32x4add().f32x4sat().set(resB);
  }
}

// ============================================================================
// Programmable SM 1.x / 2.x / 3.0 Pixel Shader Emitter (with Dead-Channel Elimination + Direct R32F/RGBA8 Sampling!)
// ============================================================================
function emitSMPixelShader(desc, env) {
  const { c, L, dsPtr, getVar, liveMask, skipQuad, z4, resR, resG, resB, resA, t0, t1, t2, t3,
    fnLevel, fnPacked2D, fnPackedPair, fnUnpack, fnSample2D, fnSampleR32f, fnSampleR32f4x, fnSampleCube, fnSampleVol, fnLog2, fnExp2, fnPow, fnSin, fnCos, psRes, log } = env;
  const { insns, rReg, tReg, initT, m3Reg, plan, needZeroInitLocs, oC0NeedsZeroInit, S0, S1, S2, RES, coSnap, psConstPtr, bumpPtr, sFlagsTmp, cMaskV, earlyPk, earlyFast } = psRes;
  const oC0 = [resR, resG, resB, resA];
  const { liveOutMask, sinkMap, sunkSet, pairMap, pairedSecondSet, pcf4Map, pcf4SkipSet, earlyZeroMul } = plan;
  const version = desc.psCode[0] & 0xffff, major = version >> 8, minor = version & 0xff;
  const sm2 = major >= 2, is14 = major === 1 && minor >= 4;
  const clampRange = sm2 ? 0 : is14 ? 8.0 : 1.0;

  const samplerKind = new Map();
  const defsF = new Map(), defsI = new Map(), defsB = new Map();
  for (const ins of insns) {
    if (ins.op === 31 && regType(ins.args[1]) === 10) {
      const t = (ins.args[0] >> 27) & 0xf;
      samplerKind.set(ins.args[1] & 0xf, t === 3 ? 'cube' : t === 4 ? 'volume' : '2d');
    } else if (ins.op === 81) {
      const n = ins.args[0] & 0x7ff;
      const vals = [asFloat(ins.args[1]), asFloat(ins.args[2]), asFloat(ins.args[3]), asFloat(ins.args[4])];
      if (!sm2) for (let k = 0; k < 4; k++) vals[k] = Math.max(-1, Math.min(1, vals[k]));
      defsF.set(n, vals);
    } else if (ins.op === 48) {
      defsI.set(ins.args[0] & 15, [ins.args[1] | 0, ins.args[2] | 0, ins.args[3] | 0, ins.args[4] | 0]);
    } else if (ins.op === 47) {
      defsB.set(ins.args[0] & 15, ins.args[1] ? 1 : 0);
    }
  }

  const regKey = (tok) => (regType(tok) << 12) | (tok & 0x7ff);
  const needsSnapBefore = new Set();
  const useSnapIn = new Map();
  for (let i = 0; i + 1 < insns.length; i++) {
    const a = insns[i], b = insns[i + 1];
    if (!b.coissue || !a.args.length || NO_DST_OPS.has(a.op) || a.op === 81 || a.op === 31 || a.op === 0) continue;
    const dk = regKey(a.args[0]);
    const bSrcs = NO_DST_OPS.has(b.op) ? b.args : b.args.slice(1);
    if (bSrcs.some((t) => regKey(t) === dk)) {
      needsSnapBefore.add(i);
      useSnapIn.set(i + 1, dk);
    }
  }

  /** Load ONLY the raw channels specified in `rawMask` (1..15) — avoids loading unused constant channels! */
  const loadRawReg = (tok, raw, snapKey, rawMask = 15) => {
    const rt = regType(tok), n = tok & 0x7ff;
    if (snapKey !== undefined && regKey(tok) === snapKey) {
      for (let m = 0; m < 4; m++) if (rawMask & (1 << m)) c.get(coSnap[m]).set(raw[m]);
      return;
    }
    if (rt === 0) { const v = rReg.get(n & 31); for (let m = 0; m < 4; m++) if (rawMask & (1 << m)) c.get(v[m]).set(raw[m]); }
    else if (rt === 1) { const base = (n & 1) ? OV.D1 : OV.D0; for (let m = 0; m < 4; m++) if (rawMask & (1 << m)) { getVar(base + m * 4, m === 3 ? 1 : 0); c.set(raw[m]); } }
    else if (rt === 2) {
      if (defsF.has(n)) {
        const vals = defsF.get(n);
        for (let m = 0; m < 4; m++) if (rawMask & (1 << m)) c.f32x4const(vals[m]).set(raw[m]);
      } else {
        const off = (n & 31) * 16;
        for (let m = 0; m < 4; m++) if (rawMask & (1 << m)) {
          c.get(psConstPtr).v128load32splat(off + m * 4);
          if (!sm2) c.f32x4clamp(-1.0, 1.0);
          c.set(raw[m]);
        }
      }
    }
    else if (rt === 3) {
      const v = tReg.get(n & 7);
      if (v) { for (let m = 0; m < 4; m++) if (rawMask & (1 << m)) c.get(v[m]).set(raw[m]); }
      else { for (let m = 0; m < 4; m++) if (rawMask & (1 << m)) { getVar(texOff(desc, n) + m * 4, m === 3 ? 1 : 0); c.set(raw[m]); } }
    }
    else if (rt === 8) { for (let m = 0; m < 4; m++) if (rawMask & (1 << m)) c.get(oC0[m]).set(raw[m]); }
    else if (rt === 9) { for (let m = 0; m < 4; m++) if (rawMask & (1 << m)) c.get(z4).set(raw[m]); }
    else if (rt === 7) {
      const ci = n & 15;
      if (defsI.has(ci)) { const iv = defsI.get(ci); for (let m = 0; m < 4; m++) if (rawMask & (1 << m)) c.f32x4const(iv[m]).set(raw[m]); }
      else for (let m = 0; m < 4; m++) if (rawMask & (1 << m)) c.get(psConstPtr).v128load32splat(512 + ci * 16 + m * 4).f32x4convert_i32x4_s().set(raw[m]);
    }
    else if (rt === 14) {
      const cb = n & 15;
      if (defsB.has(cb)) { for (let m = 0; m < 4; m++) if (rawMask & (1 << m)) c.f32x4const(defsB.get(cb) ? 1 : 0).set(raw[m]); }
      else {
        c.get(psConstPtr).i32load(768 + cb * 4).eqz().if_(T.f32); c.f32c(0); c.else_(); c.f32c(1); c.end().f32x4splat().set(raw[0]);
        for (let m = 1; m < 4; m++) if (rawMask & (1 << m)) c.get(raw[0]).set(raw[m]);
      }
    }
    else { for (let m = 0; m < 4; m++) if (rawMask & (1 << m)) c.f32x4const(0).set(raw[m]); }
  };

  /** Read ONLY the output lanes in `outMask` (1..15), bypassing t0..t3 for direct r#/c# loads! */
  const emitReadSrc = (tok, dst, snapKey, outMask = 15) => {
    const rt = regType(tok), n = tok & 0x7ff;
    const swz = [(tok >> 16) & 3, (tok >> 18) & 3, (tok >> 20) & 3, (tok >> 22) & 3];
    const mod = (tok >> 24) & 0xf;
    if ((mod === 0 || mod === 1) && (snapKey === undefined || regKey(tok) !== snapKey)) {
      if (rt === 0) {
        const v = rReg.get(n & 31);
        for (let m = 0; m < 4; m++) if (outMask & (1 << m)) {
          c.get(v[swz[m]]); if (mod === 1) c.f32x4neg(); c.set(dst[m]);
        }
        return;
      }
      if (rt === 2) {
        if (defsF.has(n)) {
          const vals = defsF.get(n);
          for (let m = 0; m < 4; m++) if (outMask & (1 << m)) {
            const val = mod === 1 ? -vals[swz[m]] : vals[swz[m]];
            c.f32x4const(val).set(dst[m]);
          }
          return;
        } else if (sm2) {
          const off = (n & 31) * 16;
          for (let m = 0; m < 4; m++) if (outMask & (1 << m)) {
            c.get(psConstPtr).v128load32splat(off + swz[m] * 4);
            if (mod === 1) c.f32x4neg();
            c.set(dst[m]);
          }
          return;
        }
      }
    }
    const raw = [t0, t1, t2, t3];
    let rawMask = 0;
    for (let m = 0; m < 4; m++) if (outMask & (1 << m)) rawMask |= 1 << swz[m];
    if (mod === 9) rawMask |= 4;  // _dz needs raw[2]
    if (mod === 10) rawMask |= 8; // _dw needs raw[3]
    loadRawReg(tok, raw, snapKey, rawMask);
    for (let m = 0; m < 4; m++) {
      if (!(outMask & (1 << m))) continue;
      c.get(raw[swz[m]]);
      switch (mod) {
        case 1: c.f32x4neg(); break;
        case 2: c.f32x4const(0.5).f32x4sub(); break;
        case 3: c.f32x4neg().f32x4const(0.5).f32x4add(); break;
        case 4: c.f32x4const(2.0).f32x4mul().f32x4const(1.0).f32x4sub(); break;
        case 5: c.f32x4const(-2.0).f32x4mul().f32x4const(1.0).f32x4add(); break;
        case 6: case 13: c.f32x4neg().f32x4const(1.0).f32x4add(); break;
        case 7: c.f32x4const(2.0).f32x4mul(); break;
        case 8: c.f32x4const(-2.0).f32x4mul(); break;
        case 9: c.get(raw[2]).f32x4div(); break;
        case 10: c.get(raw[3]).f32x4div(); break;
        case 11: c.f32x4abs(); break;
        case 12: c.f32x4abs().f32x4neg(); break;
      }
      c.set(dst[m]);
    }
  };

  const dstWriteMask = (tok) => ((tok >> 16) & 0xf) || 0xf;

  const emitWriteDst = (tok, srcVec, liveMask = 15) => {
    const rt = regType(tok), n = tok & 0x7ff;
    const mask = dstWriteMask(tok) & (liveMask || 15);
    const sat = ((tok >> 20) & 0xf) === 1;
    const shRaw = (tok >> 24) & 0xf, sh = shRaw > 7 ? shRaw - 16 : shRaw;
    const scale = sh ? Math.pow(2, sh) : 1.0;

    const emitVal = (m) => {
      c.get(srcVec[m]);
      if (scale !== 1.0) c.f32x4const(scale).f32x4mul();
      if (sat) c.f32x4sat();
      else if (clampRange) c.f32x4clamp(-clampRange, clampRange);
    };
    if (rt === 9) { emitVal(0); c.f32x4sat().set(z4); return; }
    let target = null;
    if (rt === 0) target = rReg.get(n & 31);
    else if (rt === 3) target = tReg.get(n & 7);
    else if (rt === 8) target = oC0;
    if (!target) return;
    for (let m = 0; m < 4; m++) if (mask & (1 << m)) { emitVal(m); c.set(target[m]); }
  };

  const inv255 = 1 / 255;
  const emitSample = (sn, coordVec, dstVec, proj = false, lodMode = 0, outMask = 15) => {
    const kind = samplerKind.get(sn) ?? (desc.cube?.[sn] ? 'cube' : desc.volume?.[sn] ? 'volume' : '2d');
    const stageOff = DRAW_PS.STAGES + sn * 16;
    if (kind === 'cube') {
      c.get(dsPtr).i32(stageOff).add().get(coordVec[0]).get(coordVec[1]).get(coordVec[2]).call(fnSampleCube);
      c.set(dstVec[3]).set(dstVec[2]).set(dstVec[1]).set(dstVec[0]);
      return;
    }
    if (kind === 'volume') {
      c.get(dsPtr).i32(stageOff).add().get(coordVec[0]).get(coordVec[1]).get(coordVec[2]).call(fnSampleVol);
      c.set(dstVec[3]).set(dstVec[2]).set(dstVec[1]).set(dstVec[0]);
      return;
    }
    c.get(coordVec[0]).set(t0);
    c.get(coordVec[1]).set(t1);
    if (proj || (!sm2 && desc.projected?.[sn])) {
      c.f32x4const(1.0).get(coordVec[3]).f32x4const(1e-6).f32x4fmax().f32x4div().set(t2);
      c.get(t0).get(t2).f32x4mul().set(t0);
      c.get(t1).get(t2).f32x4mul().set(t1);
    }
    const ch = desc.ch?.[sn] ?? 4;
    const isFl = !!desc.fl?.[sn] || ch < 4;
    if (isFl && ch === 1 && lodMode === 0 && fnSampleR32f >= 0) {
      // Dedicated fast R32F shadow-map fetch (15 SIMD ops, ZERO format dispatch!)
      c.get(dsPtr).i32(stageOff).add().get(t0).get(t1).call(fnSampleR32f).set(dstVec[0]);
      if (outMask & 2) c.f32x4const(1.0).set(dstVec[1]);
      if (outMask & 4) c.f32x4const(1.0).set(dstVec[2]);
      if (outMask & 8) c.f32x4const(1.0).set(dstVec[3]);
    } else if (!isFl && ch === 4 && fnPacked2D >= 0) {
      // Direct singleMipFast bypass (saves fnPacked2D call frame on all 1-mip textures!) + inline linear unpack!
      if (lodMode === 0 && fnLevel >= 0) {
        c.get(dsPtr).i32load(stageOff + 4).tee(sFlagsTmp).i32(1 << 25).and().if_(T.v128);
          c.get(dsPtr).i32load(stageOff).i32(TD.LEVELS).add()
            .get(sFlagsTmp).i32(0x3f).and().get(sFlagsTmp).i32(20).shr_u().i32(192).and().or()
            .get(dsPtr).i32load(stageOff + 12)
            .get(t0).get(t1).call(fnLevel);
        c.else_();
          c.get(dsPtr).i32(stageOff).add().get(t0).get(t1).f32c(0.0).i32(0).call(fnPacked2D);
        c.end().set(t0);
      } else {
        c.get(dsPtr).i32(stageOff).add().get(t0).get(t1);
        if (lodMode !== 0) c.get(coordVec[3]).f32x4extractlane(0); else c.f32c(0.0);
        c.i32(lodMode).call(fnPacked2D).set(t0);
      }
      const unpackLin = () => {
        c.f32x4const(inv255).set(t1);
        if (outMask & 1) c.get(t0).i32x4const(0xff).v128and().f32x4convert_i32x4_s().get(t1).f32x4mul().set(dstVec[0]);
        if (outMask & 2) c.get(t0).i32(8).i32x4shr_u().i32x4const(0xff).v128and().f32x4convert_i32x4_s().get(t1).f32x4mul().set(dstVec[1]);
        if (outMask & 4) c.get(t0).i32(16).i32x4shr_u().i32x4const(0xff).v128and().f32x4convert_i32x4_s().get(t1).f32x4mul().set(dstVec[2]);
        if (outMask & 8) c.get(t0).i32(24).i32x4shr_u().f32x4convert_i32x4_s().get(t1).f32x4mul().set(dstVec[3]);
      };
      if (!desc.anySrgbTex) {
        unpackLin();
      } else {
        c.get(dsPtr).i32load(stageOff + 4).i32(1 << 24).and().eqz().if_();
          unpackLin();
        c.else_();
          c.get(t0).i32(1).call(fnUnpack).set(dstVec[3]).set(dstVec[2]).set(dstVec[1]).set(dstVec[0]);
        c.end();
      }
    } else {
      c.get(dsPtr).i32(stageOff).add().get(t0).get(t1);
      if (lodMode !== 0) c.get(coordVec[3]).f32x4extractlane(0); else c.f32c(0.0);
      c.i32(lodMode).call(fnSample2D);
      c.set(dstVec[3]).set(dstVec[2]).set(dstVec[1]).set(dstVec[0]);
    }
  };

  const emitTexldInsn = (j) => {
    const { ctrl: cJ, args: aJ } = insns[j];
    const dTok = aJ[0], dN = dTok & 0x7ff, lMask = liveOutMask[j] || 15;
    if (sm2) {
      const sn = aJ[2] & 0xf, proj = (cJ & 1) !== 0, bias = (cJ & 2) !== 0;
      const kind = samplerKind.get(sn) ?? (desc.cube?.[sn] ? 'cube' : desc.volume?.[sn] ? 'volume' : '2d');
      const cMask = (kind !== '2d') ? 7 : (proj || bias) ? 11 : 3;
      emitReadSrc(aJ[1], S0, undefined, cMask);
      emitSample(sn, S0, RES, proj, bias ? 1 : 0, lMask);
      emitWriteDst(dTok, RES, lMask);
    } else if (is14) {
      const sn = dN & 0xf, kind = samplerKind.get(sn) ?? (desc.cube?.[sn] ? 'cube' : desc.volume?.[sn] ? 'volume' : '2d');
      const cMask = kind !== '2d' ? 7 : (desc.projected?.[sn] ? 11 : 3);
      if (aJ.length > 1) emitReadSrc(aJ[1], S0, undefined, cMask);
      else for (let m = 0; m < 4; m++) if (cMask & (1 << m)) { getVar(texOff(desc, dN) + m * 4, m === 3 ? 1 : 0); c.set(S0[m]); }
      emitSample(sn, S0, RES, false, 0, lMask);
      emitWriteDst(dTok, RES, lMask);
    } else {
      const sn = dN & 0xf, kind = samplerKind.get(sn) ?? (desc.cube?.[sn] ? 'cube' : desc.volume?.[sn] ? 'volume' : '2d');
      const cMask = kind !== '2d' ? 7 : (desc.projected?.[sn] ? 11 : 3);
      for (let m = 0; m < 4; m++) if (cMask & (1 << m)) { getVar(texOff(desc, dN) + m * 4, m === 3 ? 1 : 0); c.set(S0[m]); }
      emitSample(sn, S0, tReg.get(dN & 7), false, 0, lMask);
    }
  };

  const cfStack = [];
  // Early zero-multiplier shroud guard with hoisted singleMipFast fnLevel bypass!
  if (earlyZeroMul) {
    const ez = earlyZeroMul;
    emitReadSrc(ez.coordTok, S0, undefined, 3);
    c.get(earlyFast.singleFast).if_(T.v128);
      c.get(earlyFast.lOff0).get(earlyFast.flagsW).get(earlyFast.border).get(S0[0]).get(S0[1]).call(fnLevel);
    c.else_();
      c.get(dsPtr).i32(DRAW_PS.STAGES + ez.sn * 16).add().get(S0[0]).get(S0[1]).f32c(0.0).i32(0).call(fnPacked2D);
    c.end().tee(earlyPk);
    if (ez.checkMask !== -1) c.i32x4const(ez.checkMask).v128and();
    c.v128anytrue().eqz().if_();
      c.f32x4const(0).set(resR).f32x4const(0).set(resG).f32x4const(0).set(resB);
      if (ez.outAlphaLive && ez.alphaTok >= 0) {
        emitReadSrc(ez.alphaTok, S0, undefined, 8);
        c.get(S0[3]).set(resA);
      } else {
        c.f32x4const(1).set(resA);
      }
    c.else_();
  }

  // Initialize ONLY registers/channels that can be read before first write (0 out of 44 in BFME2/RotWK/AotR terrain!)
  if (needZeroInitLocs) {
    for (const loc of needZeroInitLocs) c.f32x4const(0).set(loc);
  } else {
    for (const v of rReg.values()) for (let m = 0; m < 4; m++) c.f32x4const(0).set(v[m]);
  }
  if (oC0NeedsZeroInit) for (let m = 0; m < 4; m++) c.f32x4const(0).set(oC0[m]);
  for (const ti of initT) {
    const v = tReg.get(ti);
    if (v) for (let m = 0; m < 4; m++) { getVar(texOff(desc, ti) + m * 4, m === 3 ? 1 : 0); c.set(v[m]); }
  }

  const unsupported = new Set();

  for (let idx = 0; idx < insns.length; idx++) {
    const { op, ctrl, args } = insns[idx];
    if (op === 0 || op === 31 || op === 0xfffd || op === 81 || op === 48 || op === 47) continue;
    if (sunkSet.has(idx) || pairedSecondSet.has(idx) || pcf4SkipSet.has(idx)) continue;
    if (!NO_DST_OPS.has(op) && op !== 65 && op !== 87 && !liveOutMask[idx]) continue;

    if (needsSnapBefore.has(idx)) loadRawReg(args[0], coSnap, undefined, 15);
    const snapKey = useSnapIn.get(idx);

    if (op === 38) {
      const cn = args[0] & 15, cntL = L.i32(), limL = L.i32();
      if (defsI.has(cn)) c.i32(defsI.get(cn)[0]).set(limL);
      else c.get(psConstPtr).i32load(512 + cn * 16).set(limL);
      const blk = c.block();
      c.get(limL).i32(0).le_s().br_if(blk);
      c.i32(0).set(cntL);
      const lp = c.loop();
      cfStack.push({ blk, lp, cntL, limL });
      continue;
    }
    if (op === 39) { const f = cfStack.pop(); if (f) { c.get(f.cntL).i32(1).add().tee(f.cntL).get(f.limL).lt_s().br_if(f.lp); c.end().end(); } continue; }
    if (op === 40) { emitReadSrc(args[0], S0, snapKey, 1); c.get(S0[0]).f32x4extractlane(0).f32c(0).f32ne().if_(); cfStack.push({}); continue; }
    if (op === 41) {
      emitReadSrc(args[0], S0, snapKey, 1); emitReadSrc(args[1], S1, snapKey, 1);
      c.get(S0[0]).f32x4extractlane(0).get(S1[0]).f32x4extractlane(0);
      const cc = ctrl & 7;
      if (cc === 1) c.f32gt(); else if (cc === 2) c.f32eq(); else if (cc === 3) c.f32ge();
      else if (cc === 4) c.f32lt(); else if (cc === 5) c.f32ne(); else c.f32le();
      c.if_(); cfStack.push({}); continue;
    }
    if (op === 42) { c.else_(); continue; }
    if (op === 43) { cfStack.pop(); c.end(); continue; }
    if (op === 44) { const f = [...cfStack].reverse().find((x) => x.blk); if (f) c.br(f.blk); continue; }
    if (op === 45) {
      emitReadSrc(args[0], S0, snapKey, 1); emitReadSrc(args[1], S1, snapKey, 1);
      const f = [...cfStack].reverse().find((x) => x.blk);
      if (f) {
        c.get(S0[0]).f32x4extractlane(0).get(S1[0]).f32x4extractlane(0);
        const cc = ctrl & 7;
        if (cc === 1) c.f32gt(); else if (cc === 2) c.f32eq(); else if (cc === 3) c.f32ge();
        else if (cc === 4) c.f32lt(); else if (cc === 5) c.f32ne(); else c.f32le();
        c.br_if(f.blk);
      }
      continue;
    }

    const dstTok = args[0], dn = dstTok & 0x7ff, dm = dstWriteMask(dstTok) & (liveOutMask[idx] || 15);
    const emitDst = (v) => emitWriteDst(dstTok, v, dm);
    switch (op) {
      case 1: emitReadSrc(args[1], RES, snapKey, dm); emitDst(RES); break;
      case 2: emitReadSrc(args[1], S0, snapKey, dm); emitReadSrc(args[2], S1, snapKey, dm); for (let m = 0; m < 4; m++) if (dm & (1 << m)) c.get(S0[m]).get(S1[m]).f32x4add().set(RES[m]); emitDst(RES); break;
      case 3: emitReadSrc(args[1], S0, snapKey, dm); emitReadSrc(args[2], S1, snapKey, dm); for (let m = 0; m < 4; m++) if (dm & (1 << m)) c.get(S0[m]).get(S1[m]).f32x4sub().set(RES[m]); emitDst(RES); break;
      case 4: emitReadSrc(args[1], S0, snapKey, dm); emitReadSrc(args[2], S1, snapKey, dm); emitReadSrc(args[3], S2, snapKey, dm); for (let m = 0; m < 4; m++) if (dm & (1 << m)) c.fma(() => c.get(S0[m]), () => c.get(S1[m]), () => c.get(S2[m])).set(RES[m]); emitDst(RES); break;
      case 5: emitReadSrc(args[1], S0, snapKey, dm); emitReadSrc(args[2], S1, snapKey, dm); for (let m = 0; m < 4; m++) if (dm & (1 << m)) c.get(S0[m]).get(S1[m]).f32x4mul().set(RES[m]); emitDst(RES); break;
      case 6:
        emitReadSrc(args[1], S0, snapKey, 1);
        c.f32x4const(1.0).get(S0[0]).f32x4div().set(RES[0]);
        for (let m = 1; m < 4; m++) if (dm & (1 << m)) c.get(RES[0]).set(RES[m]);
        emitDst(RES); break;
      case 7:
        emitReadSrc(args[1], S0, snapKey, 1);
        c.f32x4const(1.0).get(S0[0]).f32x4abs().f32x4const(1e-30).f32x4fmax().f32x4sqrt().f32x4div().set(RES[0]);
        for (let m = 1; m < 4; m++) if (dm & (1 << m)) c.get(RES[0]).set(RES[m]);
        emitDst(RES); break;
      case 8:
        emitReadSrc(args[1], S0, snapKey, 7); emitReadSrc(args[2], S1, snapKey, 7);
        c.get(S0[0]).get(S1[0]).f32x4mul().set(t0);
        c.fma(() => c.get(S0[1]), () => c.get(S1[1]), () => c.get(t0)).set(t0);
        c.fma(() => c.get(S0[2]), () => c.get(S1[2]), () => c.get(t0)).set(RES[0]);
        for (let m = 1; m < 4; m++) if (dm & (1 << m)) c.get(RES[0]).set(RES[m]);
        emitDst(RES); break;
      case 9:
        emitReadSrc(args[1], S0, snapKey, 15); emitReadSrc(args[2], S1, snapKey, 15);
        c.get(S0[0]).get(S1[0]).f32x4mul().set(t0);
        c.fma(() => c.get(S0[1]), () => c.get(S1[1]), () => c.get(t0)).set(t0);
        c.fma(() => c.get(S0[2]), () => c.get(S1[2]), () => c.get(t0)).set(t0);
        c.fma(() => c.get(S0[3]), () => c.get(S1[3]), () => c.get(t0)).set(RES[0]);
        for (let m = 1; m < 4; m++) if (dm & (1 << m)) c.get(RES[0]).set(RES[m]);
        emitDst(RES); break;
      case 10: emitReadSrc(args[1], S0, snapKey, dm); emitReadSrc(args[2], S1, snapKey, dm); for (let m = 0; m < 4; m++) if (dm & (1 << m)) c.get(S0[m]).get(S1[m]).f32x4fmin().set(RES[m]); emitDst(RES); break;
      case 11: emitReadSrc(args[1], S0, snapKey, dm); emitReadSrc(args[2], S1, snapKey, dm); for (let m = 0; m < 4; m++) if (dm & (1 << m)) c.get(S0[m]).get(S1[m]).f32x4fmax().set(RES[m]); emitDst(RES); break;
      case 14: emitReadSrc(args[1], S0, snapKey, 1); c.get(S0[0]).call(fnExp2).set(RES[0]); for (let m = 1; m < 4; m++) if (dm & (1 << m)) c.get(RES[0]).set(RES[m]); emitDst(RES); break;
      case 15: emitReadSrc(args[1], S0, snapKey, 1); c.get(S0[0]).call(fnLog2).set(RES[0]); for (let m = 1; m < 4; m++) if (dm & (1 << m)) c.get(RES[0]).set(RES[m]); emitDst(RES); break;
      case 18:
        emitReadSrc(args[1], S0, snapKey, dm); emitReadSrc(args[2], S1, snapKey, dm); emitReadSrc(args[3], S2, snapKey, dm);
        for (let m = 0; m < 4; m++) if (dm & (1 << m)) c.fma(() => c.get(S0[m]), () => c.get(S1[m]).get(S2[m]).f32x4sub(), () => c.get(S2[m])).set(RES[m]);
        emitDst(RES); break;
      case 19: emitReadSrc(args[1], S0, snapKey, dm); for (let m = 0; m < 4; m++) if (dm & (1 << m)) c.get(S0[m]).get(S0[m]).f32x4floor().f32x4sub().set(RES[m]); emitDst(RES); break;
      case 20: case 21: case 22: case 23: case 24: {
        const rows = { 20: 4, 21: 3, 22: 4, 23: 3, 24: 2 }[op], full = op === 20 || op === 21;
        emitReadSrc(args[1], S0, snapKey, full ? 15 : 7);
        const mTok = args[2], base = mTok & 0x7ff;
        for (let r = 0; r < rows; r++) {
          if (!(dm & (1 << r))) continue;
          emitReadSrc((mTok & ~0x7ff) | ((base + r) & 0x7ff), S1, snapKey, full ? 15 : 7);
          c.get(S0[0]).get(S1[0]).f32x4mul().set(t0);
          c.fma(() => c.get(S0[1]), () => c.get(S1[1]), () => c.get(t0)).set(t0);
          c.fma(() => c.get(S0[2]), () => c.get(S1[2]), () => c.get(t0)).set(t0);
          if (full) c.fma(() => c.get(S0[3]), () => c.get(S1[3]), () => c.get(t0)).set(t0);
          c.get(t0).set(RES[r]);
        }
        for (let r = rows; r < 4; r++) if (dm & (1 << r)) c.f32x4const(r === 3 ? 1 : 0).set(RES[r]);
        emitDst(RES); break;
      }
      case 32: {
        emitReadSrc(args[1], S0, snapKey, 1);
        // Fast exact guard when exponent is a large def constant (e.g. pow(NdotH, 1200) on BFME2/RotWK/AotR terrain):
        // if all 4 lanes have |x| < 2^(-26/Y), |x|^Y < 1.5e-8 (< 4e-6/255) -> 0.0 without calling log2+exp2!
        let constExp = null;
        if (regType(args[2]) === 2 && ((args[2] >> 24) & 0xf) === 0 && defsF.has(args[2] & 0x7ff)) {
          const yv = defsF.get(args[2] & 0x7ff)[(args[2] >> 16) & 3];
          if (yv >= 16.0) constExp = yv;
        }
        if (constExp !== null) {
          const thresh = Math.pow(2, -26 / constExp);
          c.get(S0[0]).f32x4abs().f32x4const(thresh).f32x4ge().v128anytrue().if_(T.v128);
            c.get(S0[0]).f32x4const(constExp).call(fnPow);
          c.else_();
            c.f32x4const(0.0);
          c.end().set(RES[0]);
        } else {
          emitReadSrc(args[2], S1, snapKey, 1);
          c.get(S0[0]).get(S1[0]).call(fnPow).set(RES[0]);
        }
        for (let m = 1; m < 4; m++) if (dm & (1 << m)) c.get(RES[0]).set(RES[m]);
        emitDst(RES); break;
      }
      case 33:
        emitReadSrc(args[1], S0, snapKey, 7); emitReadSrc(args[2], S1, snapKey, 7);
        c.get(S0[1]).get(S1[2]).f32x4mul().get(S0[2]).get(S1[1]).f32x4mul().f32x4sub().set(RES[0]);
        c.get(S0[2]).get(S1[0]).f32x4mul().get(S0[0]).get(S1[2]).f32x4mul().f32x4sub().set(RES[1]);
        c.get(S0[0]).get(S1[1]).f32x4mul().get(S0[1]).get(S1[0]).f32x4mul().f32x4sub().set(RES[2]);
        c.f32x4const(1.0).set(RES[3]);
        emitDst(RES); break;
      case 34:
        emitReadSrc(args[1], S0, snapKey, dm);
        for (let m = 0; m < 4; m++) if (dm & (1 << m)) c.f32x4const(1.0).get(S0[m]).f32x4const(0).f32x4gt().v128and().f32x4const(1.0).get(S0[m]).f32x4const(0).f32x4lt().v128and().f32x4sub().set(RES[m]);
        emitDst(RES); break;
      case 35: emitReadSrc(args[1], S0, snapKey, dm); for (let m = 0; m < 4; m++) if (dm & (1 << m)) c.get(S0[m]).f32x4abs().set(RES[m]); emitDst(RES); break;
      case 36:
        emitReadSrc(args[1], S0, snapKey, 7);
        c.get(S0[0]).get(S0[0]).f32x4mul().set(t0);
        c.fma(() => c.get(S0[1]), () => c.get(S0[1]), () => c.get(t0)).set(t0);
        c.fma(() => c.get(S0[2]), () => c.get(S0[2]), () => c.get(t0)).f32x4const(1e-20).f32x4fmax().f32x4sqrt().set(t0);
        c.f32x4const(1.0).get(t0).f32x4div().set(t0);
        for (let m = 0; m < 3; m++) if (dm & (1 << m)) c.get(S0[m]).get(t0).f32x4mul().set(RES[m]);
        if (dm & 8) c.f32x4const(1.0).set(RES[3]);
        emitDst(RES); break;
      case 37:
        emitReadSrc(args[1], S0, snapKey, 1);
        if (dm & 1) c.get(S0[0]).call(fnCos).set(RES[0]);
        if (dm & 2) c.get(S0[0]).call(fnSin).set(RES[1]);
        if (dm & 4) c.f32x4const(0).set(RES[2]);
        if (dm & 8) c.f32x4const(0).set(RES[3]);
        emitDst(RES); break;
      case 80: {
        emitReadSrc(args[1], S0, snapKey, 1);
        c.get(S0[0]).f32x4const(0.5).f32x4gt().set(cMaskV);
        const sk = sinkMap.get(idx);
        if (sk) {
          if (sk.trueTexIdx >= 0) { c.get(cMaskV).get(liveMask).v128and().v128anytrue().if_(); emitTexldInsn(sk.trueTexIdx); c.end(); }
          if (sk.falseTexIdx >= 0) { c.get(liveMask).get(cMaskV).v128andnot().v128anytrue().if_(); emitTexldInsn(sk.falseTexIdx); c.end(); }
        }
        emitReadSrc(args[2], S1, snapKey, dm); emitReadSrc(args[3], S2, snapKey, dm);
        for (let m = 0; m < 4; m++) if (dm & (1 << m)) c.get(S1[m]).get(S2[m]).get(cMaskV).i32x4select().set(RES[m]);
        emitDst(RES); break;
      }
      case 88: {
        const sk = sinkMap.get(idx);
        if (sk) {
          emitReadSrc(args[1], S0, snapKey, 1);
          c.get(S0[0]).f32x4const(0).f32x4ge().set(cMaskV);
          if (sk.trueTexIdx >= 0) { c.get(cMaskV).get(liveMask).v128and().v128anytrue().if_(); emitTexldInsn(sk.trueTexIdx); c.end(); }
          if (sk.falseTexIdx >= 0) { c.get(liveMask).get(cMaskV).v128andnot().v128anytrue().if_(); emitTexldInsn(sk.falseTexIdx); c.end(); }
          emitReadSrc(args[2], S1, snapKey, dm); emitReadSrc(args[3], S2, snapKey, dm);
          for (let m = 0; m < 4; m++) if (dm & (1 << m)) c.get(S1[m]).get(S2[m]).get(cMaskV).i32x4select().set(RES[m]);
        } else {
          emitReadSrc(args[1], S0, snapKey, dm); emitReadSrc(args[2], S1, snapKey, dm); emitReadSrc(args[3], S2, snapKey, dm);
          for (let m = 0; m < 4; m++) if (dm & (1 << m)) c.get(S1[m]).get(S2[m]).get(S0[m]).f32x4const(0).f32x4ge().i32x4select().set(RES[m]);
        }
        emitDst(RES); break;
      }
      case 90:
        emitReadSrc(args[1], S0, snapKey, 3); emitReadSrc(args[2], S1, snapKey, 3); emitReadSrc(args[3], S2, snapKey, 1);
        c.get(S0[0]).get(S1[0]).f32x4mul().set(t0);
        c.fma(() => c.get(S0[1]), () => c.get(S1[1]), () => c.get(t0)).get(S2[0]).f32x4add().set(RES[0]);
        for (let m = 1; m < 4; m++) if (dm & (1 << m)) c.get(RES[0]).set(RES[m]);
        emitDst(RES); break;
      case 91:
        emitReadSrc(args[1], S0, snapKey, dm);
        for (let m = 0; m < 4; m++) if (dm & (1 << m)) c.get(S0[m]).get(S0[m]).i32x4shuffle(1, 1, 3, 3).get(S0[m]).get(S0[m]).i32x4shuffle(0, 0, 2, 2).f32x4sub().set(RES[m]);
        emitDst(RES); break;
      case 92:
        emitReadSrc(args[1], S0, snapKey, dm);
        for (let m = 0; m < 4; m++) if (dm & (1 << m)) c.get(S0[m]).get(S0[m]).i32x4shuffle(2, 3, 2, 3).get(S0[m]).get(S0[m]).i32x4shuffle(0, 1, 0, 1).f32x4sub().set(RES[m]);
        emitDst(RES); break;
      case 64:
        if (is14 || sm2) {
          if (args.length > 1) emitReadSrc(args[1], RES, snapKey, dm);
          else for (let m = 0; m < 4; m++) if (dm & (1 << m)) { getVar(texOff(desc, dn) + m * 4, m === 3 ? 1 : 0); c.set(RES[m]); }
          emitDst(RES);
        } else {
          const tv = tReg.get(dn & 7);
          for (let m = 0; m < 4; m++) { getVar(texOff(desc, dn) + m * 4, m === 3 ? 1 : 0); c.f32x4sat().set(tv[m]); }
        }
        break;
      case 65: {
        const km = sm2 ? 15 : 7;
        if (args.length > 1) emitReadSrc(args[1], S0, snapKey, km);
        else loadRawReg(dstTok, S0, snapKey, km);
        c.get(S0[0]).f32x4const(0).f32x4ge()
          .get(S0[1]).f32x4const(0).f32x4ge().v128and()
          .get(S0[2]).f32x4const(0).f32x4ge().v128and();
        if (sm2) c.get(S0[3]).f32x4const(0).f32x4ge().v128and();
        c.get(liveMask).v128and().tee(liveMask);
        c.v128anytrue().eqz().br_if(skipQuad);
        break;
      }
      case 66: {
        const pcfRest = pcf4Map.get(idx);
        const jPair = pairMap.get(idx);
        if (pcfRest && fnSampleR32f4x >= 0) {
          // Fused 4-tap linear R32F shadow PCF: single call + hoisted descriptor/clamp setup!
          const sn = args[2] & 0xf, stOff = DRAW_PS.STAGES + sn * 16;
          const all4 = [idx, pcfRest[0], pcfRest[1], pcfRest[2]];
          const uLocs = [S0[0], S0[2], S1[0], S1[2]];
          const vLocs = [S0[1], S0[3], S1[1], S1[3]];
          for (let q = 0; q < 4; q++) {
            emitReadSrc(insns[all4[q]].args[1], S2, undefined, 3);
            c.get(S2[0]).set(uLocs[q]); c.get(S2[1]).set(vLocs[q]);
          }
          c.get(dsPtr).i32(stOff).add();
          for (let q = 0; q < 4; q++) c.get(uLocs[q]).get(vLocs[q]);
          c.call(fnSampleR32f4x).set(t3).set(t2).set(t1).set(t0);
          const res4 = [t0, t1, t2, t3];
          for (let q = 0; q < 4; q++) {
            const qi = all4[q], dTok = insns[qi].args[0], lMask = liveOutMask[qi] || 15;
            c.get(res4[q]).set(RES[0]);
            if (lMask & 2) c.f32x4const(1.0).set(RES[1]);
            if (lMask & 4) c.f32x4const(1.0).set(RES[2]);
            if (lMask & 8) c.f32x4const(1.0).set(RES[3]);
            emitWriteDst(dTok, RES, lMask);
          }
        } else if (jPair !== undefined && fnPackedPair >= 0) {
          const insB = insns[jPair];
          const snA = sm2 ? (args[2] & 0xf) : (args[0] & 7), snB = sm2 ? (insB.args[2] & 0xf) : (insB.args[0] & 7);
          const stA = DRAW_PS.STAGES + snA * 16, stB = DRAW_PS.STAGES + snB * 16;
          if (sm2) emitReadSrc(args[1], S0, undefined, 3);
          else { const tb = texOff(desc, snA); getVar(tb, 0); c.set(S0[0]); getVar(tb + 4, 0); c.set(S0[1]); }
          c.get(dsPtr).i32(stA).add().get(dsPtr).i32(stB).add().get(S0[0]).get(S0[1]).call(fnPackedPair);
          c.set(t3).set(t2); // t2 = pkA, t3 = pkB
          const unpackOne = (pkLoc, stOff, dTok, outMask, sn) => {
            const doLin = () => {
              c.f32x4const(inv255).set(t1);
              if (outMask & 1) c.get(pkLoc).i32x4const(0xff).v128and().f32x4convert_i32x4_s().get(t1).f32x4mul().set(RES[0]);
              if (outMask & 2) c.get(pkLoc).i32(8).i32x4shr_u().i32x4const(0xff).v128and().f32x4convert_i32x4_s().get(t1).f32x4mul().set(RES[1]);
              if (outMask & 4) c.get(pkLoc).i32(16).i32x4shr_u().i32x4const(0xff).v128and().f32x4convert_i32x4_s().get(t1).f32x4mul().set(RES[2]);
              if (outMask & 8) c.get(pkLoc).i32(24).i32x4shr_u().f32x4convert_i32x4_s().get(t1).f32x4mul().set(RES[3]);
            };
            if (!desc.anySrgbTex) doLin();
            else {
              c.get(dsPtr).i32load(stOff + 4).i32(1 << 24).and().eqz().if_();
                doLin();
              c.else_();
                c.get(pkLoc).i32(1).call(fnUnpack).set(RES[3]).set(RES[2]).set(RES[1]).set(RES[0]);
              c.end();
            }
            if (sm2) emitWriteDst(dTok, RES, outMask);
            else { const tv = tReg.get(sn & 7); for (let m = 0; m < 4; m++) if (outMask & (1 << m)) c.get(RES[m]).set(tv[m]); }
          };
          unpackOne(t2, stA, dstTok, liveOutMask[idx] || 15, snA);
          unpackOne(t3, stB, insB.args[0], liveOutMask[jPair] || 15, snB);
        } else if (earlyZeroMul && idx === earlyZeroMul.texIdx) {
          const outMask = liveOutMask[idx] || 15;
          const stOff = DRAW_PS.STAGES + earlyZeroMul.sn * 16;
          const doLin = () => {
            c.f32x4const(inv255).set(t1);
            if (outMask & 1) c.get(earlyPk).i32x4const(0xff).v128and().f32x4convert_i32x4_s().get(t1).f32x4mul().set(RES[0]);
            if (outMask & 2) c.get(earlyPk).i32(8).i32x4shr_u().i32x4const(0xff).v128and().f32x4convert_i32x4_s().get(t1).f32x4mul().set(RES[1]);
            if (outMask & 4) c.get(earlyPk).i32(16).i32x4shr_u().i32x4const(0xff).v128and().f32x4convert_i32x4_s().get(t1).f32x4mul().set(RES[2]);
            if (outMask & 8) c.get(earlyPk).i32(24).i32x4shr_u().f32x4convert_i32x4_s().get(t1).f32x4mul().set(RES[3]);
          };
          if (!desc.anySrgbTex) doLin();
          else {
            c.get(dsPtr).i32load(stOff + 4).i32(1 << 24).and().eqz().if_();
              doLin();
            c.else_();
              c.get(earlyPk).i32(1).call(fnUnpack).set(RES[3]).set(RES[2]).set(RES[1]).set(RES[0]);
            c.end();
          }
          emitWriteDst(dstTok, RES, outMask);
        } else {
          emitTexldInsn(idx);
        }
        break;
      }
      case 95: {
        emitReadSrc(args[1], S0, snapKey, 11);
        emitSample(args[2] & 0xf, S0, RES, false, 2, dm);
        emitDst(RES); break;
      }
      case 93: {
        emitReadSrc(args[1], S0, snapKey, 3);
        emitSample(args[2] & 0xf, S0, RES, false, 0, dm);
        emitDst(RES); break;
      }
      case 67: case 68: {
        emitReadSrc(args[1], S0, snapKey, 3);
        for (let m = 0; m < 4; m++) { getVar(texOff(desc, dn) + m * 4, m === 3 ? 1 : 0); c.set(S1[m]); }
        c.get(bumpPtr).if_();
          const bo = Math.max(0, (dn & 7) - 1) * 16;
          c.fma(() => c.get(bumpPtr).v128load32splat(bo), () => c.get(S0[0]), () => c.get(S1[0])).set(S1[0]);
          c.fma(() => c.get(bumpPtr).v128load32splat(bo + 4), () => c.get(S0[1]), () => c.get(S1[0])).set(S1[0]);
          c.fma(() => c.get(bumpPtr).v128load32splat(bo + 8), () => c.get(S0[0]), () => c.get(S1[1])).set(S1[1]);
          c.fma(() => c.get(bumpPtr).v128load32splat(bo + 12), () => c.get(S0[1]), () => c.get(S1[1])).set(S1[1]);
        c.end();
        emitSample(dn & 0xf, S1, tReg.get(dn & 7), false, 0, 15);
        break;
      }
      case 69:
        emitReadSrc(args[1], S0, snapKey, 9);
        c.get(S0[3]).set(S1[0]); c.get(S0[0]).set(S1[1]); c.f32x4const(0).set(S1[2]); c.f32x4const(1).set(S1[3]);
        emitSample(dn & 0xf, S1, tReg.get(dn & 7), false, 0, 15); break;
      case 70:
        emitReadSrc(args[1], S0, snapKey, 6);
        c.get(S0[1]).set(S1[0]); c.get(S0[2]).set(S1[1]); c.f32x4const(0).set(S1[2]); c.f32x4const(1).set(S1[3]);
        emitSample(dn & 0xf, S1, tReg.get(dn & 7), false, 0, 15); break;
      case 82:
        emitReadSrc(args[1], S0, snapKey, 7);
        c.f32x4const(1).set(S0[3]);
        emitSample(dn & 0xf, S0, tReg.get(dn & 7), false, 0, 15); break;
      case 85: case 83: {
        emitReadSrc(args[1], S0, snapKey, 7);
        for (let m = 0; m < 3; m++) { getVar(texOff(desc, dn) + m * 4, 0); c.set(S1[m]); }
        c.get(S0[0]).get(S1[0]).f32x4mul().set(t0);
        c.fma(() => c.get(S0[1]), () => c.get(S1[1]), () => c.get(t0)).set(t0);
        c.fma(() => c.get(S0[2]), () => c.get(S1[2]), () => c.get(t0)).set(t0);
        if (op === 85) { const tv = tReg.get(dn & 7); for (let m = 0; m < 4; m++) c.get(t0).set(tv[m]); }
        else { c.get(t0).set(S1[0]); c.f32x4const(0).set(S1[1]); c.f32x4const(0).set(S1[2]); c.f32x4const(1).set(S1[3]); emitSample(dn & 0xf, S1, tReg.get(dn & 7), false, 0, 15); }
        break;
      }
      case 71: case 73: {
        emitReadSrc(args[1], S0, snapKey, 7);
        for (let m = 0; m < 3; m++) { getVar(texOff(desc, dn) + m * 4, 0); c.set(S1[m]); }
        c.get(S0[0]).get(S1[0]).f32x4mul().set(t0);
        c.fma(() => c.get(S0[1]), () => c.get(S1[1]), () => c.get(t0)).set(t0);
        c.fma(() => c.get(S0[2]), () => c.get(S1[2]), () => c.get(t0)).set(t0);
        const curM = m3Reg.get(dn & 7), prevM = dn > 0 ? m3Reg.get((dn - 1) & 7) : null;
        if (op === 71 || !prevM) { c.get(t0).set(curM[0]); c.f32x4const(0).set(curM[1]); c.f32x4const(0).set(curM[2]); }
        else { c.get(prevM[0]).set(curM[0]); c.get(t0).set(curM[1]); c.f32x4const(0).set(curM[2]); }
        break;
      }
      case 72: {
        emitReadSrc(args[1], S0, snapKey, 7);
        for (let m = 0; m < 3; m++) { getVar(texOff(desc, dn) + m * 4, 0); c.set(S1[m]); }
        c.get(S0[0]).get(S1[0]).f32x4mul().set(t0);
        c.fma(() => c.get(S0[1]), () => c.get(S1[1]), () => c.get(t0)).set(t0);
        c.fma(() => c.get(S0[2]), () => c.get(S1[2]), () => c.get(t0)).set(S1[1]);
        const prevM = m3Reg.get((dn - 1) & 7);
        c.get(prevM[0]).set(S1[0]); c.f32x4const(0).set(S1[2]); c.f32x4const(1).set(S1[3]);
        emitSample(dn & 0xf, S1, tReg.get(dn & 7), false, 0, 15); break;
      }
      case 74: case 86: {
        emitReadSrc(args[1], S0, snapKey, 7);
        for (let m = 0; m < 3; m++) { getVar(texOff(desc, dn) + m * 4, 0); c.set(S1[m]); }
        c.get(S0[0]).get(S1[0]).f32x4mul().set(t0);
        c.fma(() => c.get(S0[1]), () => c.get(S1[1]), () => c.get(t0)).set(t0);
        c.fma(() => c.get(S0[2]), () => c.get(S1[2]), () => c.get(t0)).set(S1[2]);
        const prevM = m3Reg.get((dn - 1) & 7);
        c.get(prevM[0]).set(S1[0]); c.get(prevM[1]).set(S1[1]); c.f32x4const(1).set(S1[3]);
        if (op === 74) emitSample(dn & 0xf, S1, tReg.get(dn & 7), false, 0, 15);
        else { const tv = tReg.get(dn & 7); for (let m = 0; m < 4; m++) c.get(S1[m]).set(tv[m]); }
        break;
      }
      case 87:
        emitReadSrc(args[0], S0, snapKey, 3);
        c.get(S0[0]).get(S0[1]).f32x4const(1e-6).f32x4fmax().f32x4div().f32x4sat().set(z4);
        break;
      default:
        unsupported.add(op);
        break;
    }
  }
  if (unsupported.size && log) log(`d3d-soft: unsupported PS opcodes: ${[...unsupported].join(',')}`);

  if (!sm2) {
    const outV = rReg.get(0);
    c.get(outV[0]).set(resR); c.get(outV[1]).set(resG); c.get(outV[2]).set(resB); c.get(outV[3]).set(resA);
  }
  if (earlyZeroMul) c.end();
}

// ============================================================================
// Color Packing, Blending (8 Fast i8x16/i16x8 SIMD Modes + Full Generic Blend), and L1 Tile Store
// ============================================================================
function emitGenericFloatBlend(c, L, dsPtr, srcArr, dstArr, oC, clampOut) {
  const sF = L.vec4(), dF = L.vec4();
  const bCode = L.i32(), opCode = L.i32(), sep = L.i32();
  const evalFactor = (codeLoc, ch, outReg) => {
    const done = c.block();
    c.get(codeLoc).i32(1).eq().if_(); c.f32x4const(0).set(outReg); c.br(done); c.end();
    c.get(codeLoc).i32(2).eq().if_(); c.f32x4const(1).set(outReg); c.br(done); c.end();
    c.get(codeLoc).i32(3).eq().if_(); c.get(srcArr[ch]).set(outReg); c.br(done); c.end();
    c.get(codeLoc).i32(4).eq().if_(); c.f32x4const(1).get(srcArr[ch]).f32x4sub().set(outReg); c.br(done); c.end();
    c.get(codeLoc).i32(5).eq().if_(); c.get(srcArr[3]).set(outReg); c.br(done); c.end();
    c.get(codeLoc).i32(6).eq().if_(); c.f32x4const(1).get(srcArr[3]).f32x4sub().set(outReg); c.br(done); c.end();
    c.get(codeLoc).i32(7).eq().if_(); c.get(dstArr[3]).set(outReg); c.br(done); c.end();
    c.get(codeLoc).i32(8).eq().if_(); c.f32x4const(1).get(dstArr[3]).f32x4sub().set(outReg); c.br(done); c.end();
    c.get(codeLoc).i32(9).eq().if_(); c.get(dstArr[ch]).set(outReg); c.br(done); c.end();
    c.get(codeLoc).i32(10).eq().if_(); c.f32x4const(1).get(dstArr[ch]).f32x4sub().set(outReg); c.br(done); c.end();
    c.get(codeLoc).i32(11).eq().if_();
      if (ch === 3) c.f32x4const(1).set(outReg);
      else c.get(srcArr[3]).f32x4const(1).get(dstArr[3]).f32x4sub().f32x4fmin().set(outReg);
      c.br(done); c.end();
    c.get(codeLoc).i32(14).eq().if_(); c.get(dsPtr).v128load32splat(DRAW_PS.BLEND_FACTOR + ch * 4).set(outReg); c.br(done); c.end();
    c.get(codeLoc).i32(15).eq().if_(); c.f32x4const(1).get(dsPtr).v128load32splat(DRAW_PS.BLEND_FACTOR + ch * 4).f32x4sub().set(outReg); c.br(done); c.end();
    c.f32x4const(1).set(outReg);
    c.end();
  };
  const evalBlendOp = (opLoc, ch) => {
    c.get(opLoc).i32(4).eq().if_(T.v128);
      c.get(srcArr[ch]).get(dstArr[ch]).f32x4fmin();
    c.else_(); c.get(opLoc).i32(5).eq().if_(T.v128);
      c.get(srcArr[ch]).get(dstArr[ch]).f32x4fmax();
    c.else_(); c.get(opLoc).i32(2).eq().if_(T.v128);
      c.get(srcArr[ch]).get(sF[ch]).f32x4mul().get(dstArr[ch]).get(dF[ch]).f32x4mul().f32x4sub();
    c.else_(); c.get(opLoc).i32(3).eq().if_(T.v128);
      c.get(dstArr[ch]).get(dF[ch]).f32x4mul().get(srcArr[ch]).get(sF[ch]).f32x4mul().f32x4sub();
    c.else_();
      c.fma(() => c.get(srcArr[ch]), () => c.get(sF[ch]), () => c.get(dstArr[ch]).get(dF[ch]).f32x4mul());
    c.end().end().end().end();
    if (clampOut) c.f32x4sat();
    c.set(oC[ch]);
  };
  c.get(dsPtr).i32load8u(DRAW_PS.BLEND_RGB).set(bCode);
  for (let ch = 0; ch < 3; ch++) evalFactor(bCode, ch, sF[ch]);
  c.get(dsPtr).i32load8u(DRAW_PS.BLEND_RGB + 1).set(bCode);
  for (let ch = 0; ch < 3; ch++) evalFactor(bCode, ch, dF[ch]);
  c.get(dsPtr).i32load8u(DRAW_PS.BLEND_RGB + 2).set(opCode);
  for (let ch = 0; ch < 3; ch++) evalBlendOp(opCode, ch);

  c.get(dsPtr).i32load8u(DRAW_PS.BLEND_RGB + 3).set(sep);
  c.get(sep).if_();
    c.get(dsPtr).i32load8u(DRAW_PS.BLEND_ALPHA).set(bCode); evalFactor(bCode, 3, sF[3]);
    c.get(dsPtr).i32load8u(DRAW_PS.BLEND_ALPHA + 1).set(bCode); evalFactor(bCode, 3, dF[3]);
    c.get(dsPtr).i32load8u(DRAW_PS.BLEND_ALPHA + 2).set(opCode); evalBlendOp(opCode, 3);
  c.else_();
    c.get(dsPtr).i32load8u(DRAW_PS.BLEND_RGB).set(bCode); evalFactor(bCode, 3, sF[3]);
    c.get(dsPtr).i32load8u(DRAW_PS.BLEND_RGB + 1).set(bCode); evalFactor(bCode, 3, dF[3]);
    evalBlendOp(opCode, 3);
  c.end();
}

function emitColorBlendAndWrite(desc, env) {
  const { c, L, dsPtr, tileBuf, qIdx, liveMask, resR, resG, resB, resA, srcPk, dstPk, cAddr, t0, t1, t2, t3, prePacked } = env;
  const cw = desc.colorMask & 15;

  if (desc.rtFmt >= RT_FMT.R32F_LIN) {
    const ch = desc.rtFmt <= RT_FMT.R32F_T4 ? 1 : desc.rtFmt === RT_FMT.RG32F_T4 ? 2 : 4;
    const shift = ch === 1 ? 4 : ch === 2 ? 5 : 6;
    c.get(tileBuf).i32(TILE_COLOR_OFF).add().get(qIdx).i32(shift).shl().add().set(cAddr);
    const resCh = [resR, resG, resB, resA];
    if (desc.blendMode === 0) {
      for (let k = 0; k < ch; k++) {
        if (!(cw & (1 << k))) continue;
        c.get(cAddr).get(resCh[k]).get(cAddr).v128load(k * 16).get(liveMask).i32x4select().v128store(k * 16);
      }
      return;
    }
    if (desc.blendMode === 2) {
      for (let k = 0; k < ch; k++) {
        if (!(cw & (1 << k))) continue;
        c.get(cAddr).v128load(k * 16).set(t0);
        c.get(cAddr).get(resCh[k]).get(t0).f32x4add().get(t0).get(liveMask).i32x4select().v128store(k * 16);
      }
      return;
    }
    // Full generic unclamped float D3D8/9 blend (all factors, ops, and separate alpha, NO [0,1] clamping!)
    const dstCh = L.vec4(), outCh = L.vec4();
    for (let k = 0; k < 4; k++) {
      if (k < ch) c.get(cAddr).v128load(k * 16).set(dstCh[k]);
      else c.f32x4const(k === 3 ? 1.0 : 0.0).set(dstCh[k]);
    }
    emitGenericFloatBlend(c, L, dsPtr, resCh, dstCh, outCh, false);
    for (let k = 0; k < ch; k++) {
      if (!(cw & (1 << k))) continue;
      c.get(cAddr).get(outCh[k]).get(dstCh[k]).get(liveMask).i32x4select().v128store(k * 16);
    }
    return;
  }

  c.get(tileBuf).i32(TILE_COLOR_OFF).add().get(qIdx).i32(4).shl().add().set(cAddr);

  const packSrc = () => {
    if (prePacked) return;
    if (desc.srgbWrite) {
      const chs = [resR, resG, resB];
      const outCh = [t0, t1, t2];
      for (let m = 0; m < 3; m++) {
        c.get(chs[m]).f32x4sat().f32x4const(1023.0).f32x4mul().f32x4const(0.5).f32x4add().i32x4ftrunc_s().set(t3);
        c.i32x4const(0).set(outCh[m]);
        for (let lane = 0; lane < 4; lane++) {
          c.get(outCh[m]).i32(LUT_LIN_TO_SRGB).get(t3).i32x4extractlane(lane).add().i32load8u(0).i32x4replacelane(lane).set(outCh[m]);
        }
      }
      c.get(resA).f32x4sat().f32x4const(255.0).f32x4mul().f32x4const(0.5).f32x4add().i32x4ftrunc_s().set(t3);
      c.get(t0).get(t1).i32(8).i32x4shl().v128or().get(t2).i32(16).i32x4shl().v128or().get(t3).i32(24).i32x4shl().v128or().set(srcPk);
    } else {
      const needPackA = (cw & 8) !== 0 || desc.blendMode === 1 || desc.blendMode === 3 || desc.blendMode === 8;
      c.get(resR).f32x4sat().f32x4const(255.0).f32x4mul().f32x4const(0.5).f32x4add().i32x4ftrunc_s()
        .get(resG).f32x4sat().f32x4const(255.0).f32x4mul().f32x4const(0.5).f32x4add().i32x4ftrunc_s().i32(8).i32x4shl().v128or()
        .get(resB).f32x4sat().f32x4const(255.0).f32x4mul().f32x4const(0.5).f32x4add().i32x4ftrunc_s().i32(16).i32x4shl().v128or();
      if (needPackA) {
        c.get(resA).f32x4sat().f32x4const(255.0).f32x4mul().f32x4const(0.5).f32x4add().i32x4ftrunc_s().i32(24).i32x4shl().v128or();
      }
      c.set(srcPk);
    }
  };

  const cwWord = ((cw & 1) ? 0x000000ff : 0) | ((cw & 2) ? 0x0000ff00 : 0) | ((cw & 4) ? 0x00ff0000 : 0) | ((cw & 8) ? 0xff000000 : 0);
  const storeFinal = (valReg) => {
    if (cw === 15) {
      c.get(cAddr).get(valReg).get(dstPk).get(liveMask).i32x4select().v128store(0);
    } else {
      c.get(cAddr).get(valReg).get(dstPk).get(liveMask).i32x4const(cwWord).v128and().v128bitselect().v128store(0);
    }
  };

  if (desc.blendMode === 0) {
    packSrc();
    if (cw === 15) {
      c.get(liveMask).i32x4alltrue().if_();
        c.get(cAddr).get(srcPk).v128store(0);
      c.else_();
        c.get(cAddr).v128load(0).set(dstPk);
        c.get(cAddr).get(srcPk).get(dstPk).get(liveMask).i32x4select().v128store(0);
      c.end();
    } else {
      c.get(cAddr).v128load(0).set(dstPk);
      storeFinal(srcPk);
    }
    return;
  }

  if (desc.blendMode === 2) {
    packSrc();
    c.get(srcPk); if (cw !== 15) c.i32x4const(cwWord).v128and();
    c.v128anytrue().if_();
      c.get(cAddr).v128load(0).set(dstPk);
      c.get(srcPk).get(dstPk).i8x16add_sat_u().set(t0);
      storeFinal(t0);
    c.end();
    return;
  }

  if (desc.blendMode === 1) {
    c.get(cAddr).v128load(0).set(dstPk);
    packSrc();
    c.get(srcPk).get(srcPk).i8x16shuffle([3, 3, 3, 3, 7, 7, 7, 7, 11, 11, 11, 11, 15, 15, 15, 15]).set(t3);
    c.get(t3).i16x8extend_low_i8x16_u().set(t2);
    c.get(srcPk).i16x8extend_low_i8x16_u().get(t2).i16x8mul()
      .get(dstPk).i16x8extend_low_i8x16_u().i16x8const(255).get(t2).i16x8sub().i16x8mul().i16x8add();
    emitDiv255(c, t0); c.set(t0);
    c.get(t3).i16x8extend_high_i8x16_u().set(t2);
    c.get(srcPk).i16x8extend_high_i8x16_u().get(t2).i16x8mul()
      .get(dstPk).i16x8extend_high_i8x16_u().i16x8const(255).get(t2).i16x8sub().i16x8mul().i16x8add();
    emitDiv255(c, t1); c.set(t1);
    c.get(t0).get(t1).i8x16narrow_i16x8_u().set(t0);
    storeFinal(t0);
    return;
  }

  if (desc.blendMode === 3) {
    packSrc();
    c.get(srcPk); if (cw !== 15) c.i32x4const(cwWord).v128and();
    c.v128anytrue().if_();
      c.get(cAddr).v128load(0).set(dstPk);
      c.get(srcPk).get(srcPk).i8x16shuffle([3, 3, 3, 3, 7, 7, 7, 7, 11, 11, 11, 11, 15, 15, 15, 15]).set(t3);
      c.get(srcPk).i16x8extend_low_i8x16_u().get(t3).i16x8extend_low_i8x16_u().i16x8mul();
      emitDiv255(c, t0); c.set(t0);
      c.get(srcPk).i16x8extend_high_i8x16_u().get(t3).i16x8extend_high_i8x16_u().i16x8mul();
      emitDiv255(c, t1); c.set(t1);
      c.get(t0).get(t1).i8x16narrow_i16x8_u().get(dstPk).i8x16add_sat_u().set(t0);
      storeFinal(t0);
    c.end();
    return;
  }

  if (desc.blendMode === 4 || desc.blendMode === 5) {
    c.get(cAddr).v128load(0).set(dstPk);
    packSrc();
    c.get(srcPk).i16x8extend_low_i8x16_u().get(dstPk).i16x8extend_low_i8x16_u().i16x8mul();
    emitDiv255(c, t0); c.set(t0);
    c.get(srcPk).i16x8extend_high_i8x16_u().get(dstPk).i16x8extend_high_i8x16_u().i16x8mul();
    emitDiv255(c, t1); c.set(t1);
    c.get(t0).get(t1).i8x16narrow_i16x8_u().set(t0);
    storeFinal(t0);
    return;
  }

  if (desc.blendMode === 6 || desc.blendMode === 7) {
    // ONE/INV_SRC_COLOR or INV_DEST_COLOR/ONE screen blend: skip completely when written channels of srcPk == 0!
    packSrc();
    c.get(srcPk); if (cw !== 15) c.i32x4const(cwWord).v128and();
    c.v128anytrue().if_();
      c.get(cAddr).v128load(0).set(dstPk);
      c.get(srcPk).i16x8extend_low_i8x16_u().get(dstPk).i16x8extend_low_i8x16_u().i16x8mul();
      emitDiv255(c, t0); c.set(t0);
      c.get(srcPk).i16x8extend_high_i8x16_u().get(dstPk).i16x8extend_high_i8x16_u().i16x8mul();
      emitDiv255(c, t1); c.set(t1);
      c.get(srcPk).get(dstPk).get(t0).get(t1).i8x16narrow_i16x8_u().i8x16sub().i8x16add_sat_u().set(t0);
      storeFinal(t0);
    c.end();
    return;
  }

  if (desc.blendMode === 9) {
    // DESTALPHA / INVDESTALPHA (BFME1 water bump reflection!): dstA==0 leaves dst untouched!
    c.get(cAddr).v128load(0).set(dstPk);
    packSrc();
    c.get(dstPk).get(dstPk).i8x16shuffle([3, 3, 3, 3, 7, 7, 7, 7, 11, 11, 11, 11, 15, 15, 15, 15]).set(t3);
    c.get(t3).i16x8extend_low_i8x16_u().set(t2);
    c.get(srcPk).i16x8extend_low_i8x16_u().get(t2).i16x8mul()
      .get(dstPk).i16x8extend_low_i8x16_u().i16x8const(255).get(t2).i16x8sub().i16x8mul().i16x8add();
    emitDiv255(c, t0); c.set(t0);
    c.get(t3).i16x8extend_high_i8x16_u().set(t2);
    c.get(srcPk).i16x8extend_high_i8x16_u().get(t2).i16x8mul()
      .get(dstPk).i16x8extend_high_i8x16_u().i16x8const(255).get(t2).i16x8sub().i16x8mul().i16x8add();
    emitDiv255(c, t1); c.set(t1);
    c.get(t0).get(t1).i8x16narrow_i16x8_u().set(t0);
    storeFinal(t0);
    return;
  }

  c.get(cAddr).v128load(0).set(dstPk);

  // ---- Full Generic Direct3D 8/9 Blend (blendMode == 8)
  const dR = L.v128(), dG = L.v128(), dB = L.v128(), dA = L.v128();
  const oC = L.vec4();
  const inv255 = 1 / 255;

  c.get(resR).f32x4sat().set(resR); c.get(resG).f32x4sat().set(resG);
  c.get(resB).f32x4sat().set(resB); c.get(resA).f32x4sat().set(resA);
  c.get(dstPk).i32x4const(0xff).v128and().f32x4convert_i32x4_s().f32x4const(inv255).f32x4mul().set(dR);
  c.get(dstPk).i32(8).i32x4shr_u().i32x4const(0xff).v128and().f32x4convert_i32x4_s().f32x4const(inv255).f32x4mul().set(dG);
  c.get(dstPk).i32(16).i32x4shr_u().i32x4const(0xff).v128and().f32x4convert_i32x4_s().f32x4const(inv255).f32x4mul().set(dB);
  c.get(dstPk).i32(24).i32x4shr_u().f32x4convert_i32x4_s().f32x4const(inv255).f32x4mul().set(dA);

  emitGenericFloatBlend(c, L, dsPtr, [resR, resG, resB, resA], [dR, dG, dB, dA], oC, true);

  c.get(oC[0]).set(resR); c.get(oC[1]).set(resG); c.get(oC[2]).set(resB); c.get(oC[3]).set(resA);
  packSrc();
  storeFinal(srcPk);
}
