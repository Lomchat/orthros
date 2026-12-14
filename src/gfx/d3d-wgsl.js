// Direct3D 8/9 -> WGSL shader translator for the WebGPU backend (src/gfx/d3d-webgpu.js).
// Translates fixed-function FVF pipelines and Direct3D 9 vertex/pixel shaders (SM 1.x–2.x) to WGSL,
// sharing the same uniform buffer layout (dynamic offset ring buffer) so every draw binds one uniform
// slice with zero per-draw uniform4fv calls.
import { TOP, MAX_STAGES, MAX_LIGHTS } from './d3d8-shaders.js';
import { semName } from './d3d9-shaders.js';

/** Size in bytes of the per-draw uniform block (aligned to 256 B for WebGPU minUniformBufferOffsetAlignment). */
export const FF_UNIFORM_FLOATS = 256; // 1024 bytes: matrices, material, lights, fog, viewport, tfactor
export const FF_UNIFORM_BYTES = FF_UNIFORM_FLOATS * 4;
/** Programmable shader uniform block: 256 vs vec4 + 32 ps vec4 + 4 header vec4 = 292 vec4 = 4672 B -> padded to 4864 B (19 * 256). */
export const SHADER_UNIFORM_FLOATS = 1216;
export const SHADER_UNIFORM_BYTES = SHADER_UNIFORM_FLOATS * 4;

/** Fixed-function uniform struct in WGSL (matches packFFUniforms in d3d-webgpu.js). */
const FF_UNIFORM_WGSL = `
struct FFUniforms {
  world: mat4x4<f32>,
  view: mat4x4<f32>,
  proj: mat4x4<f32>,
  texMat: array<mat4x4<f32>, 4>,
  viewport: vec4<f32>,    // x, y, w, h
  depthFlip: vec4<f32>,   // minZ, maxZ, flipY, alphaRef
  ambient: vec4<f32>,
  matDiff: vec4<f32>,
  matAmb: vec4<f32>,
  matSpec: vec4<f32>,
  matEmis: vec4<f32>,
  tfactor: vec4<f32>,
  fogColor: vec4<f32>,
  fogParams: vec4<f32>,   // start, end, density, mode
  lightDir: array<vec4<f32>, 4>, // xyz = dir/pos, w = type (0=off,1=point,2=spot,3=dir)
  lightDiff: array<vec4<f32>, 4>,
  lightAmb: array<vec4<f32>, 4>,
};
@group(0) @binding(0) var<uniform> U: FFUniforms;
`;

/** Programmable shader uniform struct in WGSL (matches packShaderUniforms in d3d-webgpu.js). */
const SHADER_UNIFORM_WGSL = `
struct ShaderUniforms {
  vc: array<vec4<f32>, 256>,
  pc: array<vec4<f32>, 32>,
  viewport: vec4<f32>,    // x, y, w, h
  depthFlip: vec4<f32>,   // minZ, maxZ, flipY, alphaRef
  fogColor: vec4<f32>,
  fogParams: vec4<f32>,   // start, end, density, mode
};
@group(0) @binding(0) var<uniform> U: ShaderUniforms;
`;

function alphaTestWgsl(af) {
  switch (af) {
    case 1: return 'discard;';
    case 2: return 'if (!(outColor.a < U.depthFlip.w)) { discard; }';
    case 3: return 'if (!(abs(outColor.a - U.depthFlip.w) < 0.002)) { discard; }';
    case 4: return 'if (!(outColor.a <= U.depthFlip.w)) { discard; }';
    case 5: return 'if (!(outColor.a > U.depthFlip.w)) { discard; }';
    case 6: return 'if (!(abs(outColor.a - U.depthFlip.w) >= 0.002)) { discard; }';
    case 7: return 'if (!(outColor.a >= U.depthFlip.w)) { discard; }';
    default: return '';
  }
}

function fogWgsl(fogMode) {
  if (!fogMode) return '';
  if (fogMode === 3) {
    return `
  let fogF = clamp((U.fogParams.y - v.fogDist) / max(U.fogParams.y - U.fogParams.x, 1e-5), 0.0, 1.0);
  outColor = vec4<f32>(mix(U.fogColor.rgb, outColor.rgb, fogF), outColor.a);`;
  }
  if (fogMode === 1) {
    return `
  let fogF = clamp(exp(-U.fogParams.z * v.fogDist), 0.0, 1.0);
  outColor = vec4<f32>(mix(U.fogColor.rgb, outColor.rgb, fogF), outColor.a);`;
  }
  if (fogMode === 2) {
    return `
  let fd = U.fogParams.z * v.fogDist;
  let fogF = clamp(exp(-(fd * fd)), 0.0, 1.0);
  outColor = vec4<f32>(mix(U.fogColor.rgb, outColor.rgb, fogF), outColor.a);`;
  }
  return '';
}

function stageArgWgsl(arg, stageIdx, isAlpha) {
  const base = arg & 0xf, comp = (arg & 0x10) !== 0, aRep = (arg & 0x20) !== 0;
  let expr = 'cur';
  if (base === 0) expr = 'v.color0';
  else if (base === 1) expr = 'cur';
  else if (base === 2) expr = `tex${stageIdx}`;
  else if (base === 3) expr = 'U.tfactor';
  else if (base === 4) expr = 'v.color1';
  else if (base === 5) expr = 'temp';
  if (isAlpha) {
    let a = `(${expr}).a`;
    return comp ? `(1.0 - ${a})` : a;
  }
  let c = aRep ? `vec3<f32>((${expr}).a)` : `(${expr}).rgb`;
  return comp ? `(vec3<f32>(1.0) - ${c})` : c;
}

function stageOpWgsl(op, a1, a2, isAlpha) {
  const one = isAlpha ? '1.0' : 'vec3<f32>(1.0)';
  switch (op) {
    case TOP.SELECTARG1: return a1;
    case TOP.SELECTARG2: return a2;
    case TOP.MODULATE: return `(${a1} * ${a2})`;
    case TOP.MODULATE2X: return `clamp(${a1} * ${a2} * 2.0, ${isAlpha ? '0.0' : 'vec3<f32>(0.0)'}, ${one})`;
    case TOP.MODULATE4X: return `clamp(${a1} * ${a2} * 4.0, ${isAlpha ? '0.0' : 'vec3<f32>(0.0)'}, ${one})`;
    case TOP.ADD: return `clamp(${a1} + ${a2}, ${isAlpha ? '0.0' : 'vec3<f32>(0.0)'}, ${one})`;
    case TOP.ADDSIGNED: return `clamp(${a1} + ${a2} - ${isAlpha ? '0.5' : 'vec3<f32>(0.5)'}, ${isAlpha ? '0.0' : 'vec3<f32>(0.0)'}, ${one})`;
    case TOP.SUBTRACT: return `clamp(${a1} - ${a2}, ${isAlpha ? '0.0' : 'vec3<f32>(0.0)'}, ${one})`;
    case TOP.BLENDDIFFUSEALPHA: return `mix(${a2}, ${a1}, v.color0.a)`;
    case TOP.BLENDTEXTUREALPHA: return `mix(${a2}, ${a1}, cur.a)`;
    case TOP.BLENDFACTORALPHA: return `mix(${a2}, ${a1}, U.tfactor.a)`;
    case TOP.BLENDCURRENTALPHA: return `mix(${a2}, ${a1}, cur.a)`;
    default: return a1;
  }
}

/**
 * Generate a complete WGSL module (vertex + fragment entry points) for a Direct3D fixed-function pipeline.
 * @param {any} layout fvfLayout / declLayout result
 * @param {any[]} stages active texture stages (colorOp != DISABLE)
 * @param {{ lighting?: boolean, numLights?: number, alphaFunc?: number, fogMode?: number, hasNormal?: boolean, hasDiffuse?: boolean, hasSpecular?: boolean, rhw?: boolean }} env
 */
export function buildFFWgsl(layout, stages, env = {}) {
  const attrs = layout.attrs ?? [];
  const hasPos = attrs.some((a) => a.name === 'pos');
  const hasNormal = env.hasNormal ?? attrs.some((a) => a.name === 'normal');
  const hasDiffuse = env.hasDiffuse ?? attrs.some((a) => a.name === 'diffuse');
  const hasSpecular = env.hasSpecular ?? attrs.some((a) => a.name === 'specular');
  const rhw = !!(env.rhw ?? layout.rhw);
  const nTex = Math.min(4, stages.length);

  const vIn = attrs.map((a, i) => {
    const t = a.comps === 1 ? 'f32' : a.comps === 2 ? 'vec2<f32>' : a.comps === 3 ? 'vec3<f32>' : 'vec4<f32>';
    return `  @location(${i}) a_${a.name}: ${t},`;
  });
  const vOut = [
    '  @builtin(position) pos: vec4<f32>,',
    '  @location(0) color0: vec4<f32>,',
    '  @location(1) color1: vec4<f32>,',
    '  @location(2) fogDist: f32,',
  ];
  for (let i = 0; i < nTex; i++) vOut.push(`  @location(${3 + i}) tex${i}: vec4<f32>,`);

  const texBindings = [];
  for (let i = 0; i < nTex; i++) {
    texBindings.push(`@group(1) @binding(${i * 2}) var t_tex${i}: texture_2d<f32>;`);
    texBindings.push(`@group(1) @binding(${i * 2 + 1}) var s_tex${i}: sampler;`);
  }

  const vsBody = ['  var o: VOut;'];
  if (!hasPos) {
    vsBody.push('  o.pos = vec4<f32>(0.0, 0.0, 0.0, 1.0); o.fogDist = 0.0;');
  } else if (rhw) {
    vsBody.push(`  let p = in.a_pos;`);
    vsBody.push(`  let nx = ((p.x - U.viewport.x) / max(U.viewport.z, 1.0)) * 2.0 - 1.0;`);
    vsBody.push(`  let ny = (1.0 - ((p.y - U.viewport.y) / max(U.viewport.w, 1.0)) * 2.0) * U.depthFlip.z;`);
    vsBody.push(`  let nz = clamp(p.z, 0.0, 1.0);`);
    vsBody.push(`  o.pos = vec4<f32>(nx, ny, nz, 1.0); o.fogDist = p.z;`);
  } else {
    const pExpr = attrs.find((a) => a.name === 'pos')?.comps === 4 ? 'in.a_pos' : 'vec4<f32>(in.a_pos.xyz, 1.0)';
    vsBody.push(`  let wp = U.world * ${pExpr};`);
    vsBody.push(`  let vp = U.view * wp;`);
    vsBody.push(`  var cp = U.proj * vp;`);
    vsBody.push(`  cp.y = cp.y * U.depthFlip.z;`);
    vsBody.push(`  o.pos = cp; o.fogDist = abs(vp.z);`);
  }

  if (hasDiffuse) vsBody.push('  var col = in.a_diffuse.bgra;');
  else vsBody.push('  var col = vec4<f32>(1.0);');

  if (env.lighting && !rhw) {
    vsBody.push(hasNormal ? '  let nrm = normalize((U.world * vec4<f32>(in.a_normal.xyz, 0.0)).xyz);' : '  let nrm = vec3<f32>(0.0, 1.0, 0.0);');
    vsBody.push('  var lit = U.matEmis.rgb + U.ambient.rgb * U.matAmb.rgb;');
    const nl = Math.min(4, env.numLights ?? MAX_LIGHTS);
    for (let i = 0; i < nl; i++) {
      vsBody.push(`  if (U.lightDir[${i}].w > 0.5) {`);
      vsBody.push(`    let ldir = select(normalize(U.lightDir[${i}].xyz - wp.xyz), normalize(-U.lightDir[${i}].xyz), U.lightDir[${i}].w > 2.5);`);
      vsBody.push(`    let ndl = max(dot(nrm, ldir), 0.0);`);
      vsBody.push(`    lit = lit + U.lightAmb[${i}].rgb * U.matAmb.rgb + U.lightDiff[${i}].rgb * U.matDiff.rgb * ndl;`);
      vsBody.push('  }');
    }
    vsBody.push('  col = vec4<f32>(clamp(lit, vec3<f32>(0.0), vec3<f32>(1.0)), U.matDiff.a);');
  }
  vsBody.push('  o.color0 = col;');
  vsBody.push(hasSpecular ? '  o.color1 = in.a_specular.bgra;' : '  o.color1 = vec4<f32>(0.0);');

  for (let i = 0; i < nTex; i++) {
    const ti = stages[i].tci & 7;
    const ta = attrs.find((a) => a.name === `tex${ti}`);
    const tcExpr = !ta ? 'vec4<f32>(0.0, 0.0, 0.0, 1.0)'
      : ta.comps === 1 ? `vec4<f32>(in.a_tex${ti}, 0.0, 0.0, 1.0)`
        : ta.comps === 2 ? `vec4<f32>(in.a_tex${ti}, 0.0, 1.0)`
          : ta.comps === 3 ? `vec4<f32>(in.a_tex${ti}, 1.0)` : `in.a_tex${ti}`;
    if (stages[i].ttff & 0xff) vsBody.push(`  o.tex${i} = U.texMat[${i}] * ${tcExpr};`);
    else vsBody.push(`  o.tex${i} = ${tcExpr};`);
  }
  vsBody.push('  return o;');

  const fsBody = ['  var cur = v.color0;', '  var temp = vec4<f32>(0.0);'];
  for (let i = 0; i < nTex; i++) {
    const st = stages[i];
    fsBody.push(`  let tex${i} = textureSample(t_tex${i}, s_tex${i}, v.tex${i}.xy);`);
    const c1 = stageArgWgsl(st.colorArg1, i, false), c2 = stageArgWgsl(st.colorArg2, i, false);
    const rgb = stageOpWgsl(st.colorOp, c1, c2, false);
    let a = 'cur.a';
    if (st.alphaOp && st.alphaOp !== TOP.DISABLE) {
      const a1 = stageArgWgsl(st.alphaArg1, i, true), a2 = stageArgWgsl(st.alphaArg2, i, true);
      a = stageOpWgsl(st.alphaOp, a1, a2, true);
    }
    fsBody.push(`  cur = vec4<f32>(${rgb}, ${a});`);
  }
  fsBody.push('  var outColor = cur;');
  const at = alphaTestWgsl(env.alphaFunc ?? 0);
  if (at) fsBody.push(`  ${at}`);
  const fg = fogWgsl(env.fogMode ?? 0);
  if (fg) fsBody.push(fg);
  fsBody.push('  return outColor;');

  return `${FF_UNIFORM_WGSL}
${texBindings.join('\n')}
struct VIn {
${vIn.join('\n')}
};
struct VOut {
${vOut.join('\n')}
};
@vertex fn vs_main(in: VIn) -> VOut {
${vsBody.join('\n')}
}
@fragment fn fs_main(v: VOut) -> @location(0) vec4<f32> {
${fsBody.join('\n')}
}`;
}

/**
 * Simple D3D9 bytecode (SM 1.x–2.x) to WGSL shader generator for the WebGPU backend.
 * Covers the standard arithmetic / texture instructions used by Direct3D 9 games.
 */
export function buildShader9Wgsl(vsCode, psCode, layout, env = {}) {
  const attrs = layout.attrs ?? [];
  const vIn = attrs.map((a, i) => {
    const t = a.comps === 1 ? 'f32' : a.comps === 2 ? 'vec2<f32>' : a.comps === 3 ? 'vec3<f32>' : 'vec4<f32>';
    return `  @location(${i}) a_${a.name}: ${t},`;
  });
  const texBindings = [];
  for (let i = 0; i < 8; i++) {
    texBindings.push(`@group(1) @binding(${i * 2}) var t_tex${i}: texture_2d<f32>;`);
    texBindings.push(`@group(1) @binding(${i * 2 + 1}) var s_tex${i}: sampler;`);
  }
  const vsBody = translateD3d9BodyWgsl(vsCode, true, attrs);
  const psBody = translateD3d9BodyWgsl(psCode, false, attrs);
  const at = alphaTestWgsl(env.alphaFunc ?? 0);
  const fg = fogWgsl(env.fogMode ?? 0);
  return `${SHADER_UNIFORM_WGSL}
${texBindings.join('\n')}
struct VIn {
${vIn.join('\n')}
};
struct VOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) color0: vec4<f32>,
  @location(1) color1: vec4<f32>,
  @location(2) fogDist: f32,
  @location(3) tex0: vec4<f32>,
  @location(4) tex1: vec4<f32>,
  @location(5) tex2: vec4<f32>,
  @location(6) tex3: vec4<f32>,
};
@vertex fn vs_main(in: VIn) -> VOut {
${vsBody}
}
@fragment fn fs_main(v: VOut) -> @location(0) vec4<f32> {
${psBody}
  var outColor = oC0;
  ${at}
  ${fg}
  return outColor;
}`;
}

function decodeBytecode(code) {
  const out = [];
  let i = 1;
  while (i < code.length) {
    const tok = code[i++] >>> 0;
    const op = tok & 0xffff;
    if (op === 0xffff) break;
    if (op === 0xfffe) { i += (tok >>> 16) & 0x7fff; continue; }
    let n = (tok >>> 24) & 0xf;
    if (!n) {
      if (op === 81) n = 5;
      else if (op === 31) n = 2;
      else if (op === 1 || op === 4 || op === 5 || op === 6 || op === 7 || op === 8 || op === 11 || op === 12 || op === 15 || op === 16 || op === 17 || op === 19) n = 2;
      else if (op === 2 || op === 3 || op === 9 || op === 10 || op === 13 || op === 14 || op === 18 || op === 20 || op === 66) n = 3;
      else if (op === 21 || op === 22 || op === 23) n = 4;
    }
    const args = [];
    for (let k = 0; k < n && i < code.length; k++) args.push(code[i++] >>> 0);
    out.push({ op, args });
  }
  return out;
}

const SWIZ_CH = 'xyzw';
function swizStr(tok) {
  const s = (tok >>> 16) & 0xff;
  return SWIZ_CH[s & 3] + SWIZ_CH[(s >> 2) & 3] + SWIZ_CH[(s >> 4) & 3] + SWIZ_CH[(s >> 6) & 3];
}
function maskStr(tok) {
  const m = (tok >>> 16) & 0xf;
  let s = '';
  if (m & 1) s += 'x'; if (m & 2) s += 'y'; if (m & 4) s += 'z'; if (m & 8) s += 'w';
  return s || 'xyzw';
}
function regType(tok) { return (((tok >>> 28) & 7) | (((tok >>> 11) & 3) << 3)); }
function f32Bits(u) { const b = new ArrayBuffer(4); new Uint32Array(b)[0] = u >>> 0; return new Float32Array(b)[0]; }

function translateD3d9BodyWgsl(code, isVs, attrs) {
  const insns = decodeBytecode(code);
  const lines = [];
  lines.push('  var r: array<vec4<f32>, 16>;');
  if (isVs) {
    lines.push('  var oPos = vec4<f32>(0.0, 0.0, 0.0, 1.0); var oD0 = vec4<f32>(1.0); var oD1 = vec4<f32>(0.0); var oFog = 0.0;');
    lines.push('  var oT0 = vec4<f32>(0.0); var oT1 = vec4<f32>(0.0); var oT2 = vec4<f32>(0.0); var oT3 = vec4<f32>(0.0);');
    lines.push('  var a0 = vec4<i32>(0);');
  } else {
    lines.push('  var oC0 = vec4<f32>(0.0);');
  }
  const defs = new Map();
  const vInputs = new Map();
  if (isVs) {
    for (const ins of insns) {
      if (ins.op === 31 && regType(ins.args[1]) === 1) {
        const usage = ins.args[0] & 0x1f, ui = (ins.args[0] >>> 16) & 0xf;
        const name = semName(usage, ui);
        const a = attrs.find((x) => x.name === name);
        vInputs.set(ins.args[1] & 0x7ff, a ?? null);
      }
    }
  }
  const regExpr = (tok) => {
    const t = regType(tok), n = tok & 0x7ff;
    if (t === 0) return `r[${n & 15}]`;
    if (t === 2) return defs.has(n) ? `c_${n}` : (isVs ? `U.vc[${n & 255}]` : `U.pc[${n & 31}]`);
    if (isVs) {
      if (t === 1) {
        const a = vInputs.get(n) ?? attrs[n];
        if (!a) return 'vec4<f32>(0.0, 0.0, 0.0, 1.0)';
        if (a.comps === 4) return `in.a_${a.name}`;
        if (a.comps === 3) return `vec4<f32>(in.a_${a.name}, 1.0)`;
        if (a.comps === 2) return `vec4<f32>(in.a_${a.name}, 0.0, 1.0)`;
        return `vec4<f32>(in.a_${a.name}, 0.0, 0.0, 1.0)`;
      }
      if (t === 3) return 'a0';
      if (t === 4) return 'oPos';
      if (t === 5) return n === 1 ? 'oD1' : 'oD0';
      if (t === 6) return `oT${n & 3}`;
      return 'vec4<f32>(0.0)';
    }
    if (t === 1) return n === 1 ? 'v.color1' : 'v.color0';
    if (t === 3) return `v.tex${n & 3}`;
    if (t === 8) return 'oC0';
    return 'vec4<f32>(0.0)';
  };
  const srcExpr = (tok) => {
    let e = `(${regExpr(tok)}).${swizStr(tok)}`;
    const mod = (tok >>> 24) & 0xf;
    if (mod === 1) e = `(-${e})`;
    else if (mod === 11) e = `abs(${e})`;
    else if (mod === 12) e = `(-abs(${e}))`;
    return e;
  };
  const writeDst = (tok, expr) => {
    const sat = ((tok >>> 20) & 0xf) === 1;
    const val = sat ? `clamp(${expr}, vec4<f32>(0.0), vec4<f32>(1.0))` : expr;
    const m = maskStr(tok), dst = regExpr(tok);
    if (m === 'xyzw') lines.push(`  ${dst} = ${val};`);
    else lines.push(`  ${dst}.${m} = (${val}).${m};`);
  };
  for (const ins of insns) {
    const { op, args } = ins;
    if (op === 81 && args.length >= 5) {
      const n = args[0] & 0x7ff;
      defs.set(n, true);
      lines.push(`  let c_${n} = vec4<f32>(${f32Bits(args[1])}, ${f32Bits(args[2])}, ${f32Bits(args[3])}, ${f32Bits(args[4])});`);
      continue;
    }
    if (op === 1) writeDst(args[0], srcExpr(args[1]));
    else if (op === 2) writeDst(args[0], `(${srcExpr(args[1])} + ${srcExpr(args[2])})`);
    else if (op === 3) writeDst(args[0], `(${srcExpr(args[1])} - ${srcExpr(args[2])})`);
    else if (op === 4) writeDst(args[0], `(${srcExpr(args[1])} * ${srcExpr(args[2])} + ${srcExpr(args[3])})`);
    else if (op === 5) writeDst(args[0], `(${srcExpr(args[1])} * ${srcExpr(args[2])})`);
    else if (op === 6) writeDst(args[0], `(vec4<f32>(1.0) / max(abs(${srcExpr(args[1])}), vec4<f32>(1e-12)))`);
    else if (op === 7) writeDst(args[0], `inverseSqrt(max(abs(${srcExpr(args[1])}), vec4<f32>(1e-12)))`);
    else if (op === 8) writeDst(args[0], `vec4<f32>(dot((${srcExpr(args[1])}).xyz, (${srcExpr(args[2])}).xyz))`);
    else if (op === 9) writeDst(args[0], `vec4<f32>(dot(${srcExpr(args[1])}, ${srcExpr(args[2])}))`);
    else if (op === 10) writeDst(args[0], `min(${srcExpr(args[1])}, ${srcExpr(args[2])})`);
    else if (op === 11) writeDst(args[0], `max(${srcExpr(args[1])}, ${srcExpr(args[2])})`);
    else if (op === 18) writeDst(args[0], `mix(${srcExpr(args[3])}, ${srcExpr(args[2])}, ${srcExpr(args[1])})`);
    else if (op === 66 && !isVs) {
      const s = args[2] & 7;
      writeDst(args[0], `textureSample(t_tex${s}, s_tex${s}, (${srcExpr(args[1])}).xy)`);
    }
  }
  if (isVs) {
    lines.push('  var o: VOut;');
    lines.push('  o.pos = vec4<f32>(oPos.x, oPos.y * U.depthFlip.z, oPos.z, oPos.w);');
    lines.push('  o.color0 = oD0; o.color1 = oD1; o.fogDist = oFog;');
    lines.push('  o.tex0 = oT0; o.tex1 = oT1; o.tex2 = oT2; o.tex3 = oT3;');
    lines.push('  return o;');
  }
  return lines.join('\n');
}
