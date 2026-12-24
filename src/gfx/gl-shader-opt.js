// Generic, lossless linked VS/FS GLSL ES 3.00 optimizer:
// - Commit 5: linked varying pruning/shrinking & dead-code elimination (ORTHROS_GL_PRUNE_VARY),
//   plus empty-FS z-only stripping (ORTHROS_GL_ZONLY).
// - Commit 6: scalarization, def-constant folding, exact IEEE-754 pow() underflow guard
//   (ORTHROS_GL_SHADER_OPT), and lazy conditional textureGrad / alpha-test hoisting /
//   zero-mask early-out (ORTHROS_GL_LAZY_TEX).

const COMP_BIT = { x: 1, y: 2, z: 4, w: 8, r: 1, g: 2, b: 4, a: 8, s: 1, t: 2, p: 4, q: 8 };
const COMP_IDX = { x: 0, y: 1, z: 2, w: 3, r: 0, g: 1, b: 2, a: 3, s: 0, t: 1, p: 2, q: 3 };
const XYZW = ['x', 'y', 'z', 'w'];

const VARY_RE = /\b(v_color0|v_color1|v_fog|v_tex[0-7])\b/g;
const LOCAL_REMOVABLE_RE = /^(?:r\d+|t\d+|oPos|oD0|oD1|oFog|oPts|oT\d+|oC0|i_s\d+_\d+|posView|nView|eye|mDiffuse|mSpecular|mAmbient|mEmissive|diffuseAcc|specAcc|ambientAcc|diffuse|specular|current|temp|tex|result|_p_v_\w+|c\d+|ci\d+|a0|aL|p0)$/;

export function swizzleMask(sw) {
  let m = 0;
  for (let i = 0; i < sw.length; i++) {
    const b = COMP_BIT[sw[i]];
    if (!b) return 15;
    m |= b;
  }
  return m || 15;
}

function composeSwizzle(inner, outer) {
  let m = 0;
  for (let i = 0; i < outer.length; i++) {
    const idx = COMP_IDX[outer[i]];
    if (idx === undefined || idx >= inner.length) return 15;
    const b = COMP_BIT[inner[idx]];
    if (!b) return 15;
    m |= b;
  }
  return m || 15;
}

function popcount4(m) {
  return (m & 1) + ((m >> 1) & 1) + ((m >> 2) & 1) + ((m >> 3) & 1);
}

function maskToSwizzle(m) {
  let s = '';
  for (let i = 0; i < 4; i++) if (m & (1 << i)) s += XYZW[i];
  return s;
}

/** Split the body inside `void main() { ... }` into top-level statements (preserving `{...}` blocks and `for`/`if`). */
export function splitMainStatements(body) {
  const open = body.indexOf('{'), close = body.lastIndexOf('}');
  if (open < 0 || close <= open) return null;
  const inner = body.slice(open + 1, close);
  const stmts = [];
  let i = 0, n = inner.length;
  while (i < n) {
    while (i < n && inner.charCodeAt(i) <= 32) i++;
    if (i >= n) break;
    // Skip single-line comments
    if (inner[i] === '/' && inner[i + 1] === '/') {
      const nl = inner.indexOf('\n', i);
      i = nl < 0 ? n : nl + 1;
      continue;
    }
    const start = i;
    let depth = 0, paren = 0;
    while (i < n) {
      const ch = inner[i];
      if (ch === '/' && inner[i + 1] === '/') {
        const nl = inner.indexOf('\n', i);
        i = nl < 0 ? n : nl + 1;
        continue;
      }
      if (ch === '(') paren++;
      else if (ch === ')') paren--;
      else if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0 && paren === 0) {
          i++;
          // Attach trailing `else ...` to `if (...) { ... }`
          let j = i;
          while (j < n && inner.charCodeAt(j) <= 32) j++;
          if (inner.startsWith('else', j) && (j + 4 >= n || !/[A-Za-z0-9_]/.test(inner[j + 4]))) { i = j + 4; continue; }
          break;
        }
      } else if (ch === ';' && depth === 0 && paren === 0) {
        i++;
        break;
      }
      i++;
    }
    const s = inner.slice(start, i).trim();
    if (s) stmts.push(s);
  }
  return { prefix: body.slice(0, open + 1), stmts, suffix: body.slice(close) };
}

/**
 * Scan an expression for component read masks of identifiers.
 * Recognizes direct swizzles (`x.xy`), double swizzles (`(x.xyzw).xy`), and paren-wrapped swizzles (`(x).xyz`).
 */
function scanExprReads(expr, outMap, outerMask = 15, isCompWiseRoot = false) {
  const re = /\b([A-Za-z_]\w*)\b/g;
  let m;
  while ((m = re.exec(expr)) !== null) {
    const name = m[1];
    const end = m.index + name.length;
    // Skip function names (followed by '(') and GLSL keywords/types
    let j = end;
    while (j < expr.length && expr.charCodeAt(j) <= 32) j++;
    if (expr[j] === '(') continue;
    // Skip field accesses (preceded by '.')
    if (m.index > 0 && expr[m.index - 1] === '.') continue;
    let mask = 15;
    if (expr[end] === '.') {
      const swM = /^([xyzwrgbastpq]{1,4})\b/.exec(expr.slice(end + 1));
      if (swM) {
        const sw1 = swM[1];
        const after1 = end + 1 + sw1.length;
        // Check `(x.sw1).sw2`
        if (m.index > 0 && expr[m.index - 1] === '(' && expr[after1] === ')' && expr[after1 + 1] === '.') {
          const swM2 = /^([xyzwrgbastpq]{1,4})\b/.exec(expr.slice(after1 + 2));
          mask = swM2 ? composeSwizzle(sw1, swM2[1]) : swizzleMask(sw1);
        } else if (isCompWiseRoot && outerMask !== 15 && sw1.length === 4) {
          mask = composeSwizzle(sw1, maskToSwizzle(outerMask));
        } else {
          mask = swizzleMask(sw1);
        }
      }
    } else if (m.index > 0 && expr[m.index - 1] === '(' && expr[end] === ')' && expr[end + 1] === '.') {
      const swM2 = /^([xyzwrgbastpq]{1,4})\b/.exec(expr.slice(end + 2));
      if (swM2) mask = swizzleMask(swM2[1]);
    } else if (isCompWiseRoot && outerMask !== 15) {
      mask = outerMask;
    }
    outMap.set(name, (outMap.get(name) ?? 0) | mask);
  }
}

/** True when an expression is strictly component-wise (no dot/normalize/cross/texture/func changing lanes). */
function isComponentWiseExpr(expr) {
  return !/\b(dot|normalize|cross|length|distance|reflect|refract|texture\w*|texelFetch|dFdx|dFdy|fwidth|any|all|mat[234]|vec[234]\s*\()\b/.test(expr)
    && !/[=<>!]/.test(expr)
    && !/\bf_(mvp|wv|world|view|proj|texmat|nmat)\b/.test(expr)
    && !/\bu_(world|view|proj|texmat)\b/.test(expr);
}

/** Compute exact 4-bit component read mask per varying (`v_color0`, `v_color1`, `v_fog`, `v_tex0..7`) in `fsSrc`. */
export function analyzeFsVaryingReads(fsSrc) {
  const masks = new Map();
  const fm = fsSrc.indexOf('void main');
  if (fm < 0) return masks;
  const parsed = splitMainStatements(fsSrc.slice(fm));
  if (!parsed) return masks;
  // Track active aliases: e.g. `vec4 t0 = v_tex0;` -> t0 aliases v_tex0 until t0 is overwritten.
  const alias = new Map();
  const aliasMask = new Map(); // bits of alias still coming from varying
  const stmts = parsed.stmts;

  const recordReads = (expr, outerMask = 15, compWise = false) => {
    const reads = new Map();
    scanExprReads(expr, reads, outerMask, compWise);
    for (const [id, m] of reads) {
      if (id === 'v_color0' || id === 'v_color1' || id === 'v_fog' || /^v_tex[0-7]$/.test(id)) {
        masks.set(id, (masks.get(id) ?? 0) | (id === 'v_fog' ? 1 : m));
      } else if (alias.has(id)) {
        const still = aliasMask.get(id) ?? 0;
        const hit = m & still;
        if (hit) {
          const v = alias.get(id);
          masks.set(v, (masks.get(v) ?? 0) | hit);
        }
      }
    }
  };

  for (let i = 0; i < stmts.length; i++) {
    const s = stmts[i];
    // Handle `vec4 t0 = v_tex0;` or `vec4 diffuse = v_color0; vec4 current = diffuse; ...`
    const initM = /^vec4\s+(t[0-7]|diffuse|specular)\s*=\s*(v_tex[0-7]|v_color[01])\s*;$/.exec(s);
    if (initM) {
      alias.set(initM[1], initM[2]);
      aliasMask.set(initM[1], 15);
      continue;
    }
    // FF FS first line: `vec4 diffuse = v_color0; vec4 current = diffuse; ...`
    // (splitMainStatements already splits on ';', so `vec4 diffuse = v_color0;` is its own statement!)
    const assignM = /^([A-Za-z_]\w*)(?:\.([xyzwrgbastpq]{1,4}))?\s*=\s*([\s\S]+);$/.exec(s);
    if (assignM && !/^(if|for|while|return)\b/.test(s)) {
      const lhs = assignM[1], wsw = assignM[2], rhs = assignM[3];
      const wm = wsw ? swizzleMask(wsw) : 15;
      // Check if rhs is `(innerExpr).sw` matching `wsw`
      let effRhs = rhs, effMask = wm, cw = false;
      if (wsw && rhs.endsWith(`).${wsw}`) && rhs.startsWith('(')) {
        // Verify matching parens around the outer `(...)`
        let d = 0, ok = true;
        const innerEnd = rhs.length - wsw.length - 2;
        for (let k = 0; k <= innerEnd; k++) {
          if (rhs[k] === '(') d++;
          else if (rhs[k] === ')') { d--; if (d === 0 && k < innerEnd) { ok = false; break; } }
        }
        if (ok && d === 0) {
          const inner = rhs.slice(1, innerEnd);
          if (isComponentWiseExpr(inner)) { effRhs = inner; cw = true; }
        }
      } else if (isComponentWiseExpr(rhs)) {
        cw = true;
      }
      recordReads(effRhs, effMask, cw);
      // If an aliased register is written, clear the overwritten bits from its varying alias
      if (alias.has(lhs)) {
        const rem = (aliasMask.get(lhs) ?? 0) & ~wm;
        if (rem === 0) { alias.delete(lhs); aliasMask.delete(lhs); }
        else aliasMask.set(lhs, rem);
      }
    } else {
      // Compound statement (`if`, `for`, `{ ... }`, `discard`, declarations)
      recordReads(s, 15, false);
      // Conservatively invalidate any alias written inside a compound block
      for (const a of [...alias.keys()]) {
        if (new RegExp(`\\b${a}(?:\\.[xyzwrgbastpq]+)?\\s*=[^=]`).test(s)) {
          alias.delete(a); aliasMask.delete(a);
        }
      }
    }
  }
  return masks;
}

/**
 * Prune dead varyings and shrink partially-read vec4 varyings to float/vec2/vec3 across both VS and FS.
 * Also removes dead `v_*` assignments (including FF `{ vec4 tin = ...; v_texK = tout; }` blocks) in VS.
 */
export function pruneVaryings(vsSrc, fsSrc) {
  const vm = vsSrc.indexOf('void main'), fm = fsSrc.indexOf('void main');
  if (vm < 0 || fm < 0) return { vs: vsSrc, fs: fsSrc };
  const masks = analyzeFsVaryingReads(fsSrc);
  let vh = vsSrc.slice(0, vm), vb = vsSrc.slice(vm);
  let fh = fsSrc.slice(0, fm), fb = fsSrc.slice(fm);

  // Collect declared varyings in VS header
  const declRe = /(?:(flat)\s+)?out\s+(vec4|float)\s+(v_color0|v_color1|v_fog|v_tex[0-7])\s*;/g;
  const declared = [];
  for (const m of vh.matchAll(declRe)) declared.push({ flat: !!m[1], type: m[2], name: m[3] });
  if (!declared.length) return { vs: vsSrc, fs: fsSrc };

  const vParsed = splitMainStatements(vb);
  const fParsed = splitMainStatements(fb);
  if (!vParsed || !fParsed) return { vs: vsSrc, fs: fsSrc };
  let vStmts = vParsed.stmts.slice();
  let fStmts = fParsed.stmts.slice();

  // Process `v_fog` first so removing a dead `v_fog = v_color1.a;` frees `v_color1` for pruning too.
  declared.sort((a, b) => (a.name === 'v_fog' ? -1 : b.name === 'v_fog' ? 1 : 0));
  const hasVsRead = (stmts, nm) => {
    const useRe = new RegExp(`\\b${nm}\\b`), assignRe = new RegExp(`\\b${nm}\\s*=`, 'g');
    for (let i = 0; i < stmts.length; i++) if (useRe.test(stmts[i].replace(assignRe, ''))) return true;
    return false;
  };

  const fsReconstructs = [];
  let changed = false;

  for (const d of declared) {
    const name = d.name;
    const mask = masks.get(name) ?? 0;
    const assignStmtRe = new RegExp(`(?:^|;\\s*|\\{\\s*)${name}\\s*=`);
    const selfOnlyRe = new RegExp(`\\b${name}\\b`);
    if (d.type === 'float') {
      if (mask === 0 && !hasVsRead(vStmts, name)) {
        changed = true;
        vh = vh.replace(new RegExp(`(?:flat\\s+)?out\\s+float\\s+${name}\\s*;\\s*`), '');
        fh = fh.replace(new RegExp(`(?:flat\\s+)?in\\s+float\\s+${name}\\s*;\\s*`), '');
        vStmts = vStmts.filter((s) => !(s.startsWith('{') && assignStmtRe.test(s)) && !new RegExp(`^${name}\\s*=`).test(s));
      }
      continue;
    }
    const pop = popcount4(mask);
    if (pop === 4) continue;
    if (pop === 0) {
      // Remove statements that assign `name` (including `{ vec4 tin = ...; v_texK = tout; }` and projected divide `v_texK = vec4(v_texK...)`).
      const nextStmts = vStmts.filter((s) => !(s.startsWith('{') && assignStmtRe.test(s)) && !new RegExp(`^${name}\\s*=`).test(s));
      if (nextStmts.some((s) => selfOnlyRe.test(s))) continue; // another variable still reads `name`
      changed = true;
      vh = vh.replace(new RegExp(`(?:flat\\s+)?out\\s+vec4\\s+${name}\\s*;\\s*`), '');
      fh = fh.replace(new RegExp(`(?:flat\\s+)?in\\s+vec4\\s+${name}\\s*;\\s*`), '');
      vStmts = nextStmts;
      if (name.startsWith('v_tex')) {
        const tn = 't' + name.slice(5);
        const re = new RegExp(`^vec4\\s+${tn}\\s*=\\s*${name}\\s*;$`);
        fStmts = fStmts.map((s) => (re.test(s) ? `vec4 ${tn} = vec4(0.0);` : s));
      } else if (name === 'v_color0') {
        fStmts = fStmts.map((s) => (s === 'vec4 diffuse = v_color0;' ? 'vec4 diffuse = vec4(1.0);' : s));
      } else if (name === 'v_color1') {
        fStmts = fStmts.map((s) => (s === 'vec4 specular = v_color1;' ? 'vec4 specular = vec4(0.0);' : s));
      }
      continue;
    }
    // Partial varying: skip shrinking if VS itself reads back the varying (e.g. RHW `v_fog = v_color1.a` or projected texcoord divide)
    if (hasVsRead(vStmts, name)) continue;
    changed = true;
    const swiz = maskToSwizzle(mask);
    const ty = pop === 1 ? 'float' : pop === 2 ? 'vec2' : 'vec3';
    const flatPrefix = d.flat ? 'flat ' : '';
    vh = vh.replace(new RegExp(`(?:flat\\s+)?out\\s+vec4\\s+${name}\\s*;`), `${flatPrefix}out ${ty} ${name};`);
    fh = fh.replace(new RegExp(`(?:flat\\s+)?in\\s+vec4\\s+${name}\\s*;`), `${flatPrefix}in ${ty} ${name};`);
    const rwRe = new RegExp(`(\\b${name}\\s*=\\s*)([^;]+)(;)`, 'g');
    vStmts = vStmts.map((s) => s.replace(rwRe, `$1($2).${swiz}$3`));
    const loc = `_p_${name}`;
    const comps = [];
    let j = 0;
    for (let c = 0; c < 4; c++) {
      if (mask & (1 << c)) {
        comps.push(pop === 1 ? name : `${name}.${XYZW[j]}`);
        j++;
      } else {
        comps.push('0.0');
      }
    }
    const nmRe = new RegExp(`\\b${name}\\b`, 'g');
    fStmts = fStmts.map((s) => s.replace(nmRe, loc));
    fsReconstructs.push(`vec4 ${loc} = vec4(${comps.join(', ')});`);
  }

  if (!changed) return { vs: vsSrc, fs: fsSrc };
  if (fsReconstructs.length) fStmts = [...fsReconstructs, ...fStmts];
  const newVb = vParsed.prefix + (vStmts.length ? '\n  ' + vStmts.join('\n  ') + '\n' : '\n') + vParsed.suffix;
  const newFb = fParsed.prefix + (fStmts.length ? '\n  ' + fStmts.join('\n  ') + '\n' : '\n') + fParsed.suffix;
  return { vs: vh + newVb, fs: fh + newFb };
}

/**
 * Deduplicate identical pure varying outputs (e.g. v_tex1 = v_tex2 = v_tex3 = (vec4(a_tex0, 0.0, 1.0)).xy)
 * and fold constant varying outputs (e.g. v_color1 = (vec4(0.0)).xyz) directly into the fragment shader.
 */
export function dedupAndConstVaryings(vsSrc, fsSrc) {
  const vm = vsSrc.indexOf('void main'), fm = fsSrc.indexOf('void main');
  if (vm < 0 || fm < 0) return { vs: vsSrc, fs: fsSrc };
  let vh = vsSrc.slice(0, vm), fh = fsSrc.slice(0, fm);
  const vParsed = splitMainStatements(vsSrc.slice(vm));
  const fParsed = splitMainStatements(fsSrc.slice(fm));
  if (!vParsed || !fParsed) return { vs: vsSrc, fs: fsSrc };
  let vStmts = vParsed.stmts.slice();
  let fStmts = fParsed.stmts.slice();

  const declRe = /(?:(flat)\s+)?out\s+(float|vec2|vec3|vec4)\s+(v_color0|v_color1|v_fog|v_tex[0-7])\s*;/g;
  const declared = [];
  for (const m of vh.matchAll(declRe)) declared.push({ flat: !!m[1], type: m[2], name: m[3] });
  if (!declared.length) return { vs: vsSrc, fs: fsSrc };

  // Collect declared VS `in` attributes (guaranteed immutable across main())
  const vsInputs = new Set();
  for (const m of vh.matchAll(/\bin\s+(?:float|vec[234]|ivec[234]|uvec[234])\s+([A-Za-z_]\w*)\s*;/g)) vsInputs.add(m[1]);

  const isPureInputsExpr = (expr) => {
    const idRe = /\b([A-Za-z_]\w*)\b/g;
    let m;
    while ((m = idRe.exec(expr)) !== null) {
      const id = m[1], end = m.index + id.length;
      if (m.index > 0 && expr[m.index - 1] === '.') continue; // swizzle
      let j = end;
      while (j < expr.length && expr.charCodeAt(j) <= 32) j++;
      if (expr[j] === '(') continue; // function/constructor call (vec4, etc.)
      if (!vsInputs.has(id)) return false;
    }
    return true;
  };

  const CONST_VARY_RE = /^\(?vec[234]\(\s*(?:0\.0|1\.0)(?:\s*,\s*(?:0\.0|1\.0))*\s*\)\)?(?:\.[xyzw]{1,4})?$|^(?:0\.0|1\.0)$/;
  const seenByExpr = new Map();
  let changed = false;

  for (const d of declared) {
    const nm = d.name;
    const useRe = new RegExp(`\\b${nm}\\b`), assignRe = new RegExp(`^${nm}\\s*=\\s*([^;]+);$`);
    let assignIdx = -1, assignRhs = null, ok = true;
    for (let i = 0; i < vStmts.length; i++) {
      const s = vStmts[i];
      if (!useRe.test(s)) continue;
      const am = !s.includes('{') ? assignRe.exec(s) : null;
      if (am && assignIdx < 0 && !useRe.test(am[1])) { assignIdx = i; assignRhs = am[1].trim(); }
      else { ok = false; break; }
    }
    if (!ok || assignIdx < 0) continue;

    // 1. Constant varying -> inline constant into FS and drop varying
    if (CONST_VARY_RE.test(assignRhs)) {
      let lit;
      if (!assignRhs.includes('1.0')) lit = d.type === 'float' ? '0.0' : `${d.type}(0.0)`;
      else if (!assignRhs.includes('0.0')) lit = d.type === 'float' ? '1.0' : `${d.type}(1.0)`;
      else lit = `(${assignRhs})`;
      const nmRe = new RegExp(`\\b${nm}\\b`, 'g');
      fStmts = fStmts.map((s) => s.replace(nmRe, lit));
      vh = vh.replace(new RegExp(`(?:flat\\s+)?out\\s+${d.type}\\s+${nm}\\s*;\\s*`), '');
      fh = fh.replace(new RegExp(`(?:flat\\s+)?in\\s+${d.type}\\s+${nm}\\s*;\\s*`), '');
      vStmts[assignIdx] = '';
      changed = true;
      continue;
    }

    // 2. Pure input-attribute varying -> deduplicate identical outputs
    if (isPureInputsExpr(assignRhs)) {
      const key = `${d.flat ? '1' : '0'}|${d.type}|${assignRhs}`;
      const canon = seenByExpr.get(key);
      if (canon) {
        const nmRe = new RegExp(`\\b${nm}\\b`, 'g');
        fStmts = fStmts.map((s) => s.replace(nmRe, canon));
        vh = vh.replace(new RegExp(`(?:flat\\s+)?out\\s+${d.type}\\s+${nm}\\s*;\\s*`), '');
        fh = fh.replace(new RegExp(`(?:flat\\s+)?in\\s+${d.type}\\s+${nm}\\s*;\\s*`), '');
        vStmts[assignIdx] = '';
        changed = true;
      } else {
        seenByExpr.set(key, nm);
      }
    }
  }

  if (!changed) return { vs: vsSrc, fs: fsSrc };
  vStmts = vStmts.filter(Boolean);
  const newVb = vParsed.prefix + (vStmts.length ? '\n  ' + vStmts.join('\n  ') + '\n' : '\n') + vParsed.suffix;
  const newFb = fParsed.prefix + (fStmts.length ? '\n  ' + fStmts.join('\n  ') + '\n' : '\n') + fParsed.suffix;
  return { vs: vh + newVb, fs: fh + newFb };
}

/**
 * Conservative backward component-level dead-code elimination on `void main()` of a VS or FS,
 * plus removal of unreferenced uniform/UBO/sampler declarations.
 */
export function dceShader(src, isFs) {
  const mIdx = src.indexOf('void main');
  if (mIdx < 0) return src;
  let head = src.slice(0, mIdx);
  const body = src.slice(mIdx);
  const parsed = splitMainStatements(body);
  if (!parsed) return src;

  const stmts = parsed.stmts;
  const keep = new Uint8Array(stmts.length);
  const live = new Map();
  const used = new Set(); // variables ever read OR written by any kept statement (declarations must survive!)
  if (isFs) {
    live.set('fragColor', 15);
    live.set('gl_FragDepth', 15);
  } else {
    live.set('gl_Position', 15);
    live.set('gl_PointSize', 15);
    for (const m of head.matchAll(/\bout\s+\w+\s+(v_\w+)\s*;/g)) live.set(m[1], 15);
  }

  const markReads = (expr, outerMask = 15, compWise = false) => {
    const r = new Map();
    scanExprReads(expr, r, outerMask, compWise);
    for (const [id, mask] of r) {
      live.set(id, (live.get(id) ?? 0) | mask);
      used.add(id);
    }
  };

  for (let i = stmts.length - 1; i >= 0; i--) {
    const s = stmts[i];
    // Variable declaration line: `vec4 r0 = vec4(0.0), r1 = vec4(0.0), ...;` or `vec4 oT0 = vec4(0.0);`
    if (/^(vec4|vec3|vec2|float|ivec4|int|bvec4)\s+/.test(s) && !s.includes('{')) {
      const mDecl = /^(vec4|vec3|vec2|float|ivec4|int|bvec4)\s+([\s\S]+);$/.exec(s);
      if (mDecl) {
        const ty = mDecl[1], rest = mDecl[2];
        const parts = [];
        let p0 = 0, par = 0;
        for (let k = 0; k < rest.length; k++) {
          const ch = rest[k];
          if (ch === '(') par++; else if (ch === ')') par--;
          else if (ch === ',' && par === 0) { parts.push(rest.slice(p0, k).trim()); p0 = k + 1; }
        }
        parts.push(rest.slice(p0).trim());
        const keptParts = [];
        for (const part of parts) {
          const pm = /^([A-Za-z_]\w*)(?:\s*=\s*([\s\S]+))?$/.exec(part);
          if (!pm) { keptParts.push(part); markReads(part, 15, false); continue; }
          const nm = pm[1], init = pm[2];
          const need = live.get(nm) ?? 0;
          if (!used.has(nm) && need === 0 && LOCAL_REMOVABLE_RE.test(nm)) continue;
          keptParts.push(part);
          live.delete(nm);
          if (init) markReads(init, 15, false);
        }
        if (keptParts.length) {
          stmts[i] = `${ty} ${keptParts.join(', ')};`;
          keep[i] = 1;
        }
        continue;
      }
    }

    // Simple assignment `lhs[.sw] = rhs;`
    const am = /^([A-Za-z_]\w*)(?:\.([xyzwrgbastpq]{1,4}))?\s*=\s*([\s\S]+);$/.exec(s);
    if (am && !/^(if|for|while|return)\b/.test(s) && !s.includes('{') && !/\bdiscard\b/.test(s)) {
      const lhs = am[1], wsw = am[2], rhs = am[3];
      const wm = wsw ? swizzleMask(wsw) : 15;
      const need = live.get(lhs) ?? 0;
      if ((need & wm) === 0 && LOCAL_REMOVABLE_RE.test(lhs)) continue; // DEAD!
      keep[i] = 1;
      used.add(lhs);
      live.set(lhs, need & ~wm);
      let effRhs = rhs, effMask = wm, cw = false;
      if (wsw && rhs.endsWith(`).${wsw}`) && rhs.startsWith('(')) {
        let d = 0, ok = true;
        const innerEnd = rhs.length - wsw.length - 2;
        for (let k = 0; k <= innerEnd; k++) {
          if (rhs[k] === '(') d++;
          else if (rhs[k] === ')') { d--; if (d === 0 && k < innerEnd) { ok = false; break; } }
        }
        if (ok && d === 0) {
          const inner = rhs.slice(1, innerEnd);
          if (isComponentWiseExpr(inner)) { effRhs = inner; cw = true; }
        }
      } else if (isComponentWiseExpr(rhs)) {
        cw = true;
      }
      markReads(effRhs, effMask, cw);
      continue;
    }

    // Everything else (loops, branches, blocks, discard, return): keep and conservatively mark all identifiers live
    keep[i] = 1;
    markReads(s, 15, false);
  }

  const outStmts = [];
  for (let i = 0; i < stmts.length; i++) if (keep[i]) outStmts.push('  ' + stmts[i]);
  const newBody = parsed.prefix + (outStmts.length ? '\n' + outStmts.join('\n') + '\n' : '\n') + parsed.suffix;

  // Strip unused sampler & UBO declarations from header
  head = head.replace(/uniform\s+sampler(?:2D|Cube|3D|2DArray)\s+(u_\w+)\s*;\s*/g, (m, nm) => (newBody.includes(nm) ? m : ''));
  head = head.replace(/layout\(std140\)\s+uniform\s+UboGlobal\s*\{[^}]*\};\s*/g, (m) => (/\bg_(viewport|vpAux|depthAlpha|fog|fogColor|tfactor|ambient)\b/.test(newBody) ? m : ''));
  head = head.replace(/layout\(std140\)\s+uniform\s+UboFF\s*\{[^}]*\};\s*/g, (m) => (/\bf_(mvp|wv|nmat|world|view|proj|texmat|mat|ld|info)\b/.test(newBody) ? m : ''));
  head = head.replace(/layout\(std140\)\s+uniform\s+UboVC\s*\{[^}]*\};\s*/g, (m) => (/\bu_vc\b/.test(newBody) ? m : ''));
  head = head.replace(/layout\(std140\)\s+uniform\s+UboPC\s*\{[^}]*\};\s*/g, (m) => (/\bu_pc\b/.test(newBody) ? m : ''));
  return head + newBody;
}

/** Empty fragment shader for colorMask == 0 draws without alpha test / discard / depth write. */
export const ZONLY_FS = '#version 300 es\nprecision highp float;\nvoid main() {}\n';

/** True when a fragment shader has no side effects (discard / oDepth / gl_FragDepth) so colorMask == 0 can use ZONLY_FS. */
export function canUseZOnlyFs(fsSrc) {
  const fm = fsSrc.indexOf('void main');
  const body = fm >= 0 ? fsSrc.slice(fm) : fsSrc;
  return !/\b(discard|gl_FragDepth)\b/.test(body);
}

/** Format a numeric string cleanly as a GLSL float literal. */
function fmtConstLit(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return raw;
  if (n === 0) return '0.0';
  if (Number.isInteger(n) && Math.abs(n) <= 1e7) return n < 0 ? `(${n}.0)` : `${n}.0`;
  if (n === 0.5) return '0.5';
  if (n === -0.5) return '(-0.5)';
  if (n === 0.25) return '0.25';
  if (n === -0.25) return '(-0.25)';
  return n < 0 ? `(${raw})` : raw;
}

/** Extract the `lane`-th char from a 1..4 char swizzle (or replicated scalar). */
function pickSwizzle(sw, wsw) {
  let out = '';
  for (let i = 0; i < wsw.length; i++) {
    const idx = COMP_IDX[wsw[i]];
    if (idx === undefined || idx >= sw.length) return null;
    out += sw[idx];
  }
  return out;
}

/**
 * Scalarizer, def-constant inliner, rsq+rcp -> sqrt fusion, and exact IEEE-754 float32
 * pow() underflow guard (ORTHROS_GL_SHADER_OPT). Lossless and 100% generic.
 */
export function scalarizeAndFold(src) {
  const mIdx = src.indexOf('void main');
  if (mIdx < 0) return src;
  const head = src.slice(0, mIdx);
  const parsed = splitMainStatements(src.slice(mIdx));
  if (!parsed || !parsed.stmts.length) return src;

  const stmts = parsed.stmts.slice();
  // 1. Collect immutable `def` constants (`vec4 cN = vec4(a, b, c, d);`)
  const consts = new Map();
  for (let i = 0; i < stmts.length; i++) {
    const cm = /^vec4\s+(c\d+)\s*=\s*vec4\(\s*([^,]+),\s*([^,]+),\s*([^,]+),\s*([^)]+)\)\s*;$/.exec(stmts[i]);
    if (cm) consts.set(cm[1], [cm[2].trim(), cm[3].trim(), cm[4].trim(), cm[5].trim()]);
  }
  // Drop any cN that is mutated later (def constants never are, defensive check)
  for (let i = 0; i < stmts.length; i++) {
    if (stmts[i].startsWith('vec4 c')) continue;
    const am = /^(c\d+)(?:\.[xyzw]+)?\s*=/.exec(stmts[i]);
    if (am) consts.delete(am[1]);
  }
  const constScalar = (nm, ch) => {
    const arr = consts.get(nm);
    if (!arr) return null;
    const idx = COMP_IDX[ch];
    return idx !== undefined ? fmtConstLit(arr[idx]) : null;
  };
  const inlineScalarConsts = (expr) => {
    if (!consts.size) return expr;
    return expr.replace(/\b(c\d+)\.([xyzw])\b/g, (m, nm, ch) => constScalar(nm, ch) ?? m);
  };

  // 2. Per-statement scalarization & swizzle cleanup
  const RE_DBL_XYZW = /\(([A-Za-z_]\w*(?:\[[^[\]]+\])?)\.xyzw\)\.([xyzw]{1,4})\b/g;
  const RE_DBL_REP = /\(([A-Za-z_]\w*(?:\[[^[\]]+\])?)\.([xyzw])\2\2\2\)\.([xyzw])\b/g;
  const RE_PAREN_VAR = /\(([A-Za-z_]\w*(?:\[[^[\]]+\])?)\)\.([xyzw]{1,4})\b/g;

  for (let i = 0; i < stmts.length; i++) {
    let s = stmts[i];
    if (s.includes('{') || /^(?:for|if|while|return|vec[234]|float|int|ivec4|bvec4)\b/.test(s)) continue;
    s = s.replace(RE_DBL_XYZW, '$1.$2').replace(RE_DBL_REP, '$1.$2').replace(RE_PAREN_VAR, '$1.$2');

    // Strip redundant vec4(...) scalar/vec3 wrappers emitted by SM2 translator
    let m;
    if ((m = /^([A-Za-z_]\w*\.[xyzw])\s*=\s*\(vec4\(dot\((.+)\)\)\)\.[xyzw];$/.exec(s))) {
      s = `${m[1]} = dot(${m[2]});`;
    } else if ((m = /^([A-Za-z_]\w*\.[xyzw])\s*=\s*\(vec4\(inversesqrt\(abs\((.+)\)\)\)\)\.[xyzw];$/.exec(s))) {
      s = `${m[1]} = inversesqrt(abs(${m[2]}));`;
    } else if ((m = /^([A-Za-z_]\w*\.[xyzw])\s*=\s*\(vec4\(1\.0\s*\/\s*(.+)\)\)\.[xyzw];$/.exec(s))) {
      s = `${m[1]} = 1.0 / (${m[2]});`;
    } else if ((m = /^([A-Za-z_]\w*\.[xyzw])\s*=\s*\(vec4\(pow\(abs\(([^)]+)\),\s*([^)]+)\)\)\)\.[xyzw];$/.exec(s))) {
      s = `${m[1]} = pow(abs(${m[2]}), ${m[3]});`;
    } else if ((m = /^([A-Za-z_]\w*\.xyz)\s*=\s*\(vec4\(normalize\((.+)\),\s*1\.0\)\)\.xyz;$/.exec(s))) {
      s = `${m[1]} = normalize(${m[2]});`;
    } else if ((m = /^([A-Za-z_]\w*)\.([xyzw]{1,3})\s*=\s*\(mix\(([^,]+),\s*([^,]+),\s*vec4\(greaterThanEqual\(([^,]+),\s*vec4\(0\.0\)\)\)\)\)\.\2;$/.exec(s))) {
      // Scalar-condition cmp/select: `mix(A, B, vec4(greaterThanEqual(cond.cccc, vec4(0.0))))` -> `(cond.c >= 0.0 ? B : A)`
      const [, lhs, wsw, rawA, rawB, rawCond] = m;
      const cm = /^(\(-)?([A-Za-z_]\w*(?:\[\d+\])?)\.([xyzw])\3\3\3(\))?$/.exec(rawCond.trim());
      if (cm && (!!cm[1] === !!cm[4])) {
        const neg = !!cm[1], condS = neg ? `(-${cm[2]}.${cm[3]})` : `${cm[2]}.${cm[3]}`;
        const narrowArg = (arg) => {
          const am = /^(\(-)?([A-Za-z_]\w*(?:\[\d+\])?)\.([xyzw]{4})(\))?$/.exec(arg.trim());
          if (!am || !!am[1] !== !!am[4]) return null;
          const p = pickSwizzle(am[3], wsw);
          if (!p) return null;
          let expr = `${am[2]}.${p}`;
          if (wsw.length === 1) expr = constScalar(am[2], p) ?? expr;
          return am[1] ? `(-${expr})` : expr;
        };
        const aN = narrowArg(rawA), bN = narrowArg(rawB);
        if (aN && bN) {
          if (neg && bN === '0.0' && aN === '1.0') s = `${lhs}.${wsw} = (${cm[2]}.${cm[3]} > 0.0 ? 1.0 : 0.0);`;
          else s = `${lhs}.${wsw} = (${condS} >= 0.0 ? ${bN} : ${aN});`;
        }
      }
    } else if ((m = /^([A-Za-z_]\w*)\.([xyzw]{1,3})\s*=\s*\((.+)\)\.\2;$/.exec(s))) {
      // Narrow masked component-wise expressions `(expr).w` / `(expr).xy` / `(expr).xyz`
      const [, lhs, wsw, inner] = m;
      if (!/\b(vec[234]|dot|normalize|cross|greaterThan|lessThan|texture|mat[234])\b/.test(inner)) {
        const hasFuncSameType = inner.includes('?') || /\b(mix|max|min|clamp|step|smoothstep|mod|pow|atan)\s*\(/.test(inner);
        const tokRe = /\b([A-Za-z_]\w*(?:\[[^[\]]+\])?)\.([xyzw]{4})\b/g;
        const qIdx = inner.indexOf('?');
        // Never narrow a 4-lane swizzle inside a ternary condition (before '?'): comparisons require scalars.
        let ok = !(qIdx >= 0 && tokRe.test(inner.slice(0, qIdx)));
        tokRe.lastIndex = 0;
        // Count whether at least one operand is a genuine vector (not replicated 4-char swizzle)
        let hasVec = false;
        for (const tm of inner.matchAll(tokRe)) {
          const sw = tm[2];
          if (!(sw[0] === sw[1] && sw[0] === sw[2] && sw[0] === sw[3])) hasVec = true;
        }
        // Only narrow if every 4-lane operand is safely narrowed and no vec4 token remains
        const narrowed = ok ? inner.replace(tokRe, (full, nm, sw) => {
          const p = pickSwizzle(sw, wsw);
          if (!p) { ok = false; return full; }
          const isRep = sw[0] === sw[1] && sw[0] === sw[2] && sw[0] === sw[3];
          if (wsw.length === 1) return constScalar(nm, p) ?? `${nm}.${p}`;
          if (isRep && hasVec && !hasFuncSameType) return constScalar(nm, sw[0]) ?? `${nm}.${sw[0]}`;
          return `${nm}.${p}`;
        }) : inner;
        // Reject if any 4-char swizzle or un-swizzled vec4 register remains when wsw.length < 4
        if (ok && !/\.[xyzw]{4}\b/.test(narrowed) && !/\b(?:r\d+|t\d+|c\d+|v\d+|o(?:Pos|D[01]|T\d+|C0)|v_color[01]|v_tex[0-7]|_p_v_\w+|a_s\d+_\d+|i_s\d+_\d+|a_v\d+|diffuse|specular|current|temp|tex|result|g_(?:viewport|vpAux|depthAlpha|fog|fogColor|tfactor|ambient)|u_[vp]c\[[^[\]]+\])(?![A-Za-z0-9_.\[])/.test(narrowed)) {
          s = `${lhs}.${wsw} = ${narrowed};`;
        }
      }
    }

    s = inlineScalarConsts(s);
    // Clean `(-(-x))` -> `x` and `+ (-1.0)` / `- (-1.0)` when produced by constant inlining
    s = s.replace(/\(-\((-?\d+(?:\.\d+)?(?:e[+-]\d+)?)\)\)/g, (_, num) => (num.startsWith('-') ? num.slice(1) : `(-${num})`));
    // Exact IEEE-754 float32 pow() underflow guard for constant exponents C >= 32.0 (|x|^C < 2^-150 -> exact 0.0)
    s = s.replace(/\bpow\(abs\(([A-Za-z_]\w*(?:\.[xyzw])?)\),\s*(\d+(?:\.\d+)?(?:e[+-]\d+)?)\)/g, (full, lv, expStr) => {
      const C = Number(expStr);
      if (!(C >= 32)) return full;
      const thresh = Math.floor(Math.pow(2, -150 / C) * 1e6) / 1e6;
      return `(abs(${lv}) >= ${thresh.toFixed(6)} ? pow(abs(${lv}), ${expStr}) : 0.0)`;
    });
    stmts[i] = s;
  }

  // 3. Fuse `rA.c = inversesqrt(abs(X)); ... rB.d = 1.0 / (rA.c);` -> `rA.c = sqrt(abs(X)); ... rB.d = rA.c;`
  //    when `rA.c` has no other read before being overwritten (or end of main).
  for (let i = 0; i < stmts.length; i++) {
    const rm = /^([A-Za-z_]\w*)\.([xyzw])\s*=\s*inversesqrt\(abs\((.+)\)\);$/.exec(stmts[i]);
    if (!rm) continue;
    const reg = rm[1], ch = rm[2], arg = rm[3];
    const refRe = new RegExp(`\\b${reg}(?:\\.([xyzw]{1,4}))?\\b`, 'g');
    const compBit = COMP_BIT[ch];
    let rcpIdx = -1, rcpLhs = null, safe = true;
    for (let j = i + 1; j < stmts.length; j++) {
      const sj = stmts[j];
      if (sj.includes('{') || /^(?:for|if|while)\b/.test(sj)) { safe = false; break; }
      // Check if sj is `lhs = 1.0 / (reg.ch);` or `lhs = 1.0 / reg.ch;`
      const rcpM = /^([A-Za-z_]\w*\.[xyzw])\s*=\s*1\.0\s*\/\s*\(?([A-Za-z_]\w*)\.([xyzw])\)?;$/.exec(sj);
      if (rcpIdx < 0 && rcpM && rcpM[2] === reg && rcpM[3] === ch) {
        rcpIdx = j; rcpLhs = rcpM[1];
        if (rcpLhs === `${reg}.${ch}`) break; // overwritten in place!
        continue;
      }
      // Check reads of `reg` on `compBit`
      const am = /^([A-Za-z_]\w*)(?:\.([xyzw]{1,4}))?\s*=\s*([\s\S]+);$/.exec(sj);
      const rhs = am ? am[3] : sj;
      for (const m2 of rhs.matchAll(refRe)) {
        const msk = m2[1] ? swizzleMask(m2[1]) : 15;
        if (msk & compBit) { safe = false; break; }
      }
      if (!safe) break;
      // Check overwrite of `reg.ch`
      if (am && am[1] === reg) {
        const wm = am[2] ? swizzleMask(am[2]) : 15;
        if (wm & compBit) break; // overwritten without further read
      }
    }
    if (safe && rcpIdx >= 0) {
      stmts[i] = `${reg}.${ch} = sqrt(abs(${arg}));`;
      if (rcpLhs === `${reg}.${ch}`) stmts[rcpIdx] = '';
      else stmts[rcpIdx] = `${rcpLhs} = ${reg}.${ch};`;
    }
  }

  // 4. Guard `pReg.pCh = pow(abs(xReg.xCh), exp);` when every use of pReg.pCh is multiplied by a flag
  //    that is guaranteed 0.0 whenever xReg.xCh <= 0.0 (saves half of all dynamic specular pow() calls!).
  for (let i = 0; i < stmts.length; i++) {
    const pm = /^([A-Za-z_]\w*)\.([xyzw])\s*=\s*pow\(abs\(([A-Za-z_]\w*)\.([xyzw])\),\s*([^)]+)\);$/.exec(stmts[i]);
    if (!pm) continue;
    const [, pReg, pCh, xReg, xCh, expExpr] = pm;
    const pFull = `${pReg}.${pCh}`, xFull = `${xReg}.${xCh}`;
    const pBit = COMP_BIT[pCh], xBit = COMP_BIT[xCh];
    // Find companion `fReg.fCh = (xReg.xCh > 0.0 ? 1.0 : 0.0);` within +-3 statements without xReg.xCh clobber
    let fFull = null, fIdx = -1;
    const flagRe = new RegExp(`^([A-Za-z_]\\w*\\.[xyzw])\\s*=\\s*\\(${xReg}\\.${xCh}\\s*>\\s*0\\.0\\s*\\?\\s*1\\.0\\s*:\\s*0\\.0\\);$`);
    for (let d = 1; d <= 3 && fIdx < 0; d++) {
      for (const j of [i - d, i + d]) {
        if (j < 0 || j >= stmts.length) continue;
        const fm = flagRe.exec(stmts[j]);
        if (!fm) continue;
        const lo = Math.min(i, j), hi = Math.max(i, j);
        let xClean = true;
        for (let t = lo + 1; t < hi; t++) {
          const am = /^([A-Za-z_]\w*)(?:\.([xyzw]{1,4}))?\s*=/.exec(stmts[t]);
          if (am && am[1] === xReg && ((am[2] ? swizzleMask(am[2]) : 15) & xBit)) { xClean = false; break; }
        }
        if (xClean) { fFull = fm[1]; fIdx = j; break; }
      }
    }
    if (fIdx < 0) continue;
    // Verify every read of pFull before overwrite is multiplied by a zero-guaranteed scalar
    const zeroSet = new Set();
    if (fIdx < i) zeroSet.add(fFull);
    const pRefRe = new RegExp(`\\b${pReg}(?:\\.([xyzw]{1,4}))?\\b`, 'g');
    let safe = true, used = false;
    for (let k = i + 1; k < stmts.length; k++) {
      const sk = stmts[k];
      if (!sk) continue;
      if (k === fIdx) { zeroSet.add(fFull); continue; }
      if (sk.includes('{') || /^(?:for|if|while)\b/.test(sk)) { safe = false; break; }
      const am = /^(?:(?:vec[234]|float|int)\s+)?([A-Za-z_]\w*)(?:\.([xyzw]{1,4}))?\s*=\s*([\s\S]+);$/.exec(sk);
      if (!am) { safe = false; break; }
      const lhsReg = am[1], lhsSw = am[2], rhs = am[3].trim();
      const lhsFull = lhsSw ? `${lhsReg}.${lhsSw}` : lhsReg;
      // Check if pFull is read in rhs
      let readsP = false;
      for (const rm of rhs.matchAll(pRefRe)) {
        if ((rm[1] ? swizzleMask(rm[1]) : 15) & pBit) { readsP = true; break; }
      }
      if (readsP) {
        const mm = /^([A-Za-z_]\w*\.[xyzw])\s*\*\s*([A-Za-z_]\w*\.[xyzw])$/.exec(rhs);
        if (!mm || !((mm[1] === pFull && zeroSet.has(mm[2])) || (mm[2] === pFull && zeroSet.has(mm[1])))) { safe = false; break; }
        used = true;
      }
      // Update zeroSet on write to lhs
      const wMask = lhsSw ? swizzleMask(lhsSw) : 15;
      let lhsNowZero = false;
      if (lhsSw && lhsSw.length === 1) {
        const mm = /^([A-Za-z_]\w*\.[xyzw])\s*\*\s*([A-Za-z_]\w*\.[xyzw])$/.exec(rhs);
        if (mm && (zeroSet.has(mm[1]) || zeroSet.has(mm[2]))) lhsNowZero = true;
      }
      for (const z of [...zeroSet]) {
        const dot = z.indexOf('.');
        if (z.slice(0, dot) === lhsReg && (COMP_BIT[z.slice(dot + 1)] & wMask)) zeroSet.delete(z);
      }
      if (lhsNowZero) zeroSet.add(lhsFull);
      if (lhsReg === pReg && (wMask & pBit)) break; // pFull overwritten
    }
    if (safe && used) stmts[i] = `${pFull} = (${xFull} > 0.0 ? pow(${xFull}, ${expExpr}) : 0.0);`;
  }

  const kept = stmts.filter(Boolean);
  return head + parsed.prefix + (kept.length ? '\n  ' + kept.join('\n  ') + '\n' : '\n') + parsed.suffix;
}

/**
 * Resolve a texture UV expression to `{ uv, gradKey }` if its screen-space derivatives depend only on varyings/uniforms
 * (so `dFdx(gradKey), dFdy(gradKey)` can be hoisted into uniform control flow before a branch/discard/return).
 */
function resolvePureUv(uvExpr, stmts, limitIdx) {
  const uv = uvExpr.trim();
  const baseVaryRe = /^(t[0-7]|_p_v_tex[0-7]|v_tex[0-7]|_p_v_color[01]|v_color[01])\.[xyzw]{2}$/;
  const vm = baseVaryRe.exec(uv);
  if (vm) {
    const base = vm[1];
    const writeRe = new RegExp(`^${base}(?:\\.[xyzw]+)?\\s*=`);
    for (let i = 0; i < limitIdx; i++) if (writeRe.test(stmts[i])) return null;
    return { uv, gradKey: uv };
  }
  // Check `rK.xy` defined earlier by `rK.xy = tM.xy + u_pc[N].sw;` (varying + uniform offset: identical dFdx/dFdy!)
  const rm = /^(r\d+)\.xy$/.exec(uv);
  if (rm) {
    const rn = rm[1];
    let defIdx = -1, gradKey = null;
    const writeRe = new RegExp(`^${rn}(?:\\.([xyzw]+))?\\s*=\\s*(.+);$`);
    for (let i = 0; i < limitIdx; i++) {
      const wm = writeRe.exec(stmts[i]);
      if (!wm) continue;
      const wmask = wm[1] ? swizzleMask(wm[1]) : 15;
      if (!(wmask & 3)) continue;
      const rhs = wm[2].trim();
      const addM = /^(t[0-7]|_p_v_tex[0-7]|v_tex[0-7])\.([xyzw]{2})\s*[+-]\s*(?:\(?-?u_pc\[\d+\]\.[xyzw]{1,2}\)?|\(?-?\d+(?:\.\d+)?(?:e[+-]\d+)?\)?)$/.exec(rhs);
      if (addM) {
        const base = addM[1];
        const bWrite = new RegExp(`^${base}(?:\\.[xyzw]+)?\\s*=`);
        let clean = true;
        for (let k = 0; k < i; k++) if (bWrite.test(stmts[k])) { clean = false; break; }
        if (clean) { defIdx = i; gradKey = `${base}.${addM[2]}`; continue; }
      }
      return null;
    }
    if (defIdx >= 0 && gradKey) return { uv, gradKey };
  }
  return null;
}

/** Find the index right after leading variable declarations (`vec4`, `float`, `int`, etc.) inside `stmts`. */
function findInitEnd(stmts) {
  let i = 0;
  while (i < stmts.length && /^(?:vec[234]|float|int|ivec4|bvec4)\s+/.test(stmts[i])) i++;
  return i;
}

/**
 * Lossless lazy texture sampling & early-out passes for fragment shaders (ORTHROS_GL_LAZY_TEX):
 * 1. Mutually exclusive cmp/cnd texture select -> hoisted dFdx/dFdy + conditional textureGrad.
 * 2. Alpha-test backward-slice hoisting -> hoisted dFdx/dFdy + early discard before RGB-only texture fetches.
 * 3. Zero-mask multiplicative early-out (SM2 PS & FF PS) -> hoisted dFdx/dFdy + early return on zero shroud/mask.
 */
export function lazyTexOptimize(fsSrc) {
  const fm = fsSrc.indexOf('void main');
  if (fm < 0) return fsSrc;
  const head = fsSrc.slice(0, fm);
  const parsed = splitMainStatements(fsSrc.slice(fm));
  if (!parsed || parsed.stmts.length < 4) return fsSrc;
  const bodyStr = fsSrc.slice(fm);
  if (/\b(for|while|gl_FragDepth)\b/.test(bodyStr)) return fsSrc;

  let stmts = parsed.stmts.slice();
  let changed = false;
  const gradMap = new Map(); // gradKey -> { dx, dy }
  let gradSeq = 0;
  const ensureGrad = (gradKey) => {
    let g = gradMap.get(gradKey);
    if (!g) {
      const id = gradSeq++;
      g = { dx: `_gdx${id}`, dy: `_gdy${id}`, key: gradKey };
      gradMap.set(gradKey, g);
    }
    return g;
  };
  const isSampler2D = (nm) => head.includes(`uniform sampler2D ${nm};`);
  const TEX_RE = /^([rt]\d+)\s*=\s*texture\((u_tex\d+),\s*([^)]+)\);$/;

  // --- Sub-pass A: Mutually exclusive cmp/cnd texture select -> conditional textureGrad ---
  const texDefs = new Map(); // reg -> { idx, tex, uv, info }
  for (let i = 0; i < stmts.length; i++) {
    const tm = TEX_RE.exec(stmts[i]);
    if (!tm || !isSampler2D(tm[2])) continue;
    const reg = tm[1], tex = tm[2], uv = tm[3].trim();
    const info = resolvePureUv(uv, stmts, i);
    if (info && !texDefs.has(reg)) texDefs.set(reg, { idx: i, tex, uv: info.uv, gradKey: info.gradKey });
  }
  if (texDefs.size >= 2) {
    const SEL_RE = /^([rt]\d+)(\.[xyzw]{1,4})?\s*=\s*(clamp\()?\((.+?)\s*\?\s*([rt]\d+)(\.[xyzw]{1,4})?\s*:\s*([rt]\d+)(\.[xyzw]{1,4})?\)(,\s*-1\.0,\s*1\.0\))?;$/;
    for (let k = 0; k < stmts.length; k++) {
      const sm = SEL_RE.exec(stmts[k]);
      if (!sm) continue;
      const [, dst, dstSw, clampOpen, cond, regT, swT, regF, swF, clampClose] = sm;
      if (!!clampOpen !== !!clampClose || regT === regF) continue;
      const dT = texDefs.get(regT), dF = texDefs.get(regF);
      if (!dT || !dF || dT.idx >= k || dF.idx >= k) continue;
      // Verify regT and regF are untouched between their texture() call and statement k, and dead after k
      const checkClean = (reg, defIdx) => {
        const re = new RegExp(`\\b${reg}\\b`);
        for (let j = defIdx + 1; j < k; j++) if (re.test(stmts[j])) return false;
        // After k: check if any component of `reg` NOT written by `dst[dstSw]` is read, or if `reg !== dst` check any read before overwrite
        const dstMask = dst === reg ? (dstSw ? swizzleMask(dstSw.slice(1)) : 15) : 0;
        let deadMask = dstMask;
        for (let j = k + 1; j < stmts.length; j++) {
          const sj = stmts[j];
          const am = /^([A-Za-z_]\w*)(?:\.([xyzw]{1,4}))?\s*=\s*([\s\S]+);$/.exec(sj);
          const rhs = am ? am[3] : sj;
          for (const rm of rhs.matchAll(new RegExp(`\\b${reg}(?:\\.([xyzw]{1,4}))?\\b`, 'g'))) {
            const rmask = rm[1] ? swizzleMask(rm[1]) : 15;
            if (rmask & ~deadMask) return false;
          }
          if (am && am[1] === reg) deadMask |= am[2] ? swizzleMask(am[2]) : 15;
          if (deadMask === 15) break;
        }
        return true;
      };
      if (!checkClean(regT, dT.idx) || !checkClean(regF, dF.idx)) continue;
      const gT = ensureGrad(dT.gradKey), gF = ensureGrad(dF.gradKey);
      const wrap = (e) => (clampOpen ? `clamp(${e}, -1.0, 1.0)` : e);
      const eT = wrap(`textureGrad(${dT.tex}, ${dT.uv}, ${gT.dx}, ${gT.dy})${swT ?? ''}`);
      const eF = wrap(`textureGrad(${dF.tex}, ${dF.uv}, ${gF.dx}, ${gF.dy})${swF ?? ''}`);
      stmts[dT.idx] = '';
      stmts[dF.idx] = '';
      stmts[k] = `if (${cond}) { ${dst}${dstSw ?? ''} = ${eT}; } else { ${dst}${dstSw ?? ''} = ${eF}; }`;
      texDefs.delete(regT); texDefs.delete(regF);
      changed = true;
    }
    if (changed) stmts = stmts.filter(Boolean);
  }

  // --- Sub-pass B: Alpha-test backward-slice hoisting ---
  const AT_TEX_RE = /^([rt]\d+)\s*=\s*texture\((u_tex\d+),\s*([^,)]+)\);$/;
  const atIdx = stmts.length >= 2 && stmts[stmts.length - 1] === 'fragColor = result;'
    && /^\{ float a = floor\(clamp\(result\.a, 0\.0, 1\.0\) \* 255\.0 \+ 0\.5\);/.test(stmts[stmts.length - 2])
    ? stmts.length - 2 : -1;
  if (atIdx >= 3 && !stmts.slice(0, atIdx).some((s) => /\b(discard|if|return)\b/.test(s))) {
    const initEnd = findInitEnd(stmts);
    // Compute backward component-level slice for `result.w` (bit 8)
    const live = new Map([['result', 8]]);
    const inSlice = new Set();
    let sliceOk = true;
    for (let i = atIdx - 1; i >= initEnd; i--) {
      const s = stmts[i];
      if (s.includes('{')) { sliceOk = false; break; }
      const declM = /^vec4\s+(result)\s*=\s*([A-Za-z_]\w*);$/.exec(s);
      if (declM) {
        if ((live.get('result') ?? 0) & 8) { inSlice.add(i); live.delete('result'); live.set(declM[2], (live.get(declM[2]) ?? 0) | 8); }
        continue;
      }
      const am = /^([A-Za-z_]\w*)(?:\.([xyzw]{1,4}))?\s*=\s*([\s\S]+);$/.exec(s);
      if (!am) { sliceOk = false; break; }
      const lhs = am[1], wsw = am[2], rhs = am[3];
      const wm = wsw ? swizzleMask(wsw) : 15;
      const need = live.get(lhs) ?? 0;
      if (!(need & wm)) continue;
      inSlice.add(i);
      live.set(lhs, need & ~wm);
      // Texture statement in slice? Only exact 2-arg whole-register sampler2D fetches can be hoisted.
      if (AT_TEX_RE.test(s)) continue;
      // Must be pure scalar-w or component-wise vec4 arithmetic whose .w lane depends only on .w lanes
      if (need !== 8 || !isComponentWiseExpr(rhs)) { sliceOk = false; break; }
      const r = new Map();
      scanExprReads(rhs, r, 8, true);
      for (const [id, msk] of r) {
        // Only allow .w reads of regs or any component of read-only varyings/uniforms
        if (/^[rt]\d+$/.test(id) && msk !== 8) { sliceOk = false; break; }
        live.set(id, (live.get(id) ?? 0) | msk);
      }
      if (!sliceOk) break;
    }
    if (sliceOk) {
      const sliceTex = [], skipTex = [];
      for (let i = initEnd; i < atIdx; i++) {
        const s = stmts[i];
        const tm = AT_TEX_RE.exec(s);
        if (!tm) {
          if (/(?:^|[^A-Za-z0-9_])texture(?:Proj|Lod|Grad)?\(/.test(s)) { sliceOk = false; break; }
          continue;
        }
        if (!isSampler2D(tm[2])) { sliceOk = false; break; }
        const uvInfo = resolvePureUv(tm[3], stmts, i);
        if (!uvInfo) { sliceOk = false; break; }
        const rec = { idx: i, reg: tm[1], tex: tm[2], uv: uvInfo.uv, gradKey: uvInfo.gradKey };
        if (inSlice.has(i)) sliceTex.push(rec);
        else skipTex.push(rec);
      }
      // Hoist alpha-slice textures into fresh `_at_tK` temps and evaluate alpha slice in exact statement order
      if (sliceOk && skipTex.length >= 1 && sliceTex.length >= 1) {
        const sliceTexByIdx = new Map();
        const hoisted = [];
        for (let k = 0; k < sliceTex.length; k++) {
          const rec = sliceTex[k], tmp = `_at_t${k}`;
          sliceTexByIdx.set(rec.idx, { rec, tmp });
          hoisted.push(`vec4 ${tmp} = texture(${rec.tex}, ${rec.uv});`);
        }
        const alphaLines = [];
        const awVars = new Set();
        const VEC4_RO = /^(?:c\d+|u_pc\[\d+\]|v_color[01]|v_tex[0-7]|_p_v_\w+|diffuse|specular|current|temp|tex|g_(?:tfactor|fogColor|fog|ambient))$/;
        const mapW = (expr) => expr.replace(/\b([A-Za-z_]\w*(?:\[\d+\])?)(?:\.([xyzw]{1,4}))?\b/g, (full, nm, sw) => {
          if (nm === 'oC0' || /^[rt]\d+$/.test(nm)) {
            if (sw && sw.length > 1 && sw.length < 4) { sliceOk = false; return full; }
            if (awVars.has(nm)) return `_aw_${nm}`;
            return `${nm}.${sw ? sw[sw.length - 1] : 'w'}`;
          }
          if (sw) {
            if (sw.length === 4) return `${nm}.${sw[3]}`;
            if (sw.length > 1) { sliceOk = false; return full; }
            return full;
          }
          if (VEC4_RO.test(nm)) return `${nm}.w`;
          return full;
        });
        for (let i = initEnd; i < atIdx && sliceOk; i++) {
          if (!inSlice.has(i)) continue;
          const st = sliceTexByIdx.get(i);
          if (st) {
            const lhs = st.rec.reg;
            if (awVars.has(lhs)) alphaLines.push(`_aw_${lhs} = ${st.tmp}.w;`);
            else { awVars.add(lhs); alphaLines.push(`float _aw_${lhs} = ${st.tmp}.w;`); }
            continue;
          }
          const s = stmts[i];
          const declM = /^vec4\s+result\s*=\s*([A-Za-z_]\w*);$/.exec(s);
          if (declM) {
            const src = awVars.has(declM[1]) ? `_aw_${declM[1]}` : `${declM[1]}.w`;
            alphaLines.push(`float _at_a = ${src};`);
            continue;
          }
          const am = /^([A-Za-z_]\w*)(?:\.([xyzw]{1,4}))?\s*=\s*([\s\S]+);$/.exec(s);
          if (!am) { sliceOk = false; break; }
          const lhs = am[1], rhsW = mapW(am[3]);
          if (awVars.has(lhs)) alphaLines.push(`_aw_${lhs} = ${rhsW};`);
          else { awVars.add(lhs); alphaLines.push(`float _aw_${lhs} = ${rhsW};`); }
        }
        if (sliceOk && alphaLines.some((l) => l.startsWith('float _at_a ='))) {
          // Rewrite skipped textures to textureGrad using hoisted gradients
          for (const rec of skipTex) {
            const g = ensureGrad(rec.gradKey);
            stmts[rec.idx] = stmts[rec.idx].replace(`texture(${rec.tex}, ${rec.uv})`, `textureGrad(${rec.tex}, ${rec.uv}, ${g.dx}, ${g.dy})`);
          }
          // Replace original sliceTex fetches with cheap register copy from `_at_tK` (no double fetch, no register clash!)
          for (const { rec, tmp } of sliceTexByIdx.values()) stmts[rec.idx] = `${rec.reg} = ${tmp};`;
          const atCheck = stmts[atIdx].replace('result.a', '_at_a');
          hoisted.push(`{ ${alphaLines.join(' ')} ${atCheck.slice(1, -1).trim()} }`);
          stmts[atIdx] = '';
          stmts.splice(initEnd, 0, ...hoisted);
          stmts = stmts.filter(Boolean);
          changed = true;
        }
      }
    }
  }

  // --- Sub-pass C: Zero-mask multiplicative early-out (SM2 PS & FF PS) ---
  if (!stmts.some((s) => /\b(discard|return)\b/.test(s))) {
    const initEnd = findInitEnd(stmts);
    const n = stmts.length;
    // Case C1: SM2 PS ending in `rM.xyz = ... * mReg.{x|xyz}; rM.w = <pureAlpha>; oC0 = rM; vec4 result = oC0; fragColor = result;`
    if (n >= initEnd + 6 && stmts[n - 1] === 'fragColor = result;' && stmts[n - 2] === 'vec4 result = oC0;') {
      const ocM = /^oC0\s*=\s*(r\d+)(?:\.xyzw)?;/.exec(stmts[n - 3]);
      if (ocM) {
        const rOut = ocM[1];
        // Inspect the two statements before `oC0 = rOut;` (one writes `.xyz`, one writes `.w`)
        let xyzIdx = -1, wIdx = -1, mReg = null, mComp = null, alphaExpr = null;
        for (const idx of [n - 4, n - 5]) {
          if (idx < initEnd) continue;
          const s = stmts[idx];
          const wm = new RegExp(`^${rOut}\\.w\\s*=\\s*([^;]+);$`).exec(s);
          if (wm && wIdx < 0 && /^(?:_p_v_color[01]|v_color[01]|_p_v_tex[0-7]|v_tex[0-7]|t[0-7])\.[xyzw]$/.test(wm[1].trim())) {
            wIdx = idx; alphaExpr = wm[1].trim(); continue;
          }
          const xm = new RegExp(`^${rOut}\\.xyz\\s*=\\s*(r\\d+)\\.(x|xyz)\\s*\\*\\s*(r\\d+)\\.(x|xyz);$`).exec(s);
          if (xm && xyzIdx < 0) {
            xyzIdx = idx;
            // Candidate mask operands (prefer the one whose texture is pure varying-sampled and untouched!)
            mReg = [[xm[1], xm[2]], [xm[3], xm[4]]];
          }
        }
        if (xyzIdx >= 0 && wIdx >= 0 && mReg) {
          let chosen = null;
          for (const [candReg, candComp] of mReg) {
            // Find last texture() fetch into candReg before xyzIdx
            let fIdx = -1, fTex = null, fUv = null;
            for (let j = xyzIdx - 1; j >= initEnd; j--) {
              const tm = TEX_RE.exec(stmts[j]);
              if (tm && tm[1] === candReg && isSampler2D(tm[2])) {
                const info = resolvePureUv(tm[3], stmts, j);
                if (info) { fIdx = j; fTex = tm[2]; fUv = info.uv; }
                break;
              }
              // If candReg's candComp was overwritten by non-texture, abort candidate
              const am = /^([A-Za-z_]\w*)(?:\.([xyzw]{1,4}))?\s*=/.exec(stmts[j]);
              if (am && am[1] === candReg) {
                const wm = am[2] ? swizzleMask(am[2]) : 15;
                if (wm & swizzleMask(candComp)) break;
              }
            }
            if (fIdx >= 0) { chosen = { fIdx, fTex, fUv, reg: candReg, comp: candComp }; break; }
          }
          if (chosen) {
            // Count remaining textures and verify every plain texture() has a pure UV for gradient hoisting
            const otherPlain = [];
            let totalOtherTex = 0, ok = true;
            for (let j = initEnd; j < n; j++) {
              if (j === chosen.fIdx) continue;
              const s = stmts[j];
              if (s.includes('textureGrad(')) { totalOtherTex++; continue; }
              const tm = /(?:^|[^A-Za-z0-9_])texture\((u_tex\d+),\s*([^)]+)\)/.exec(s);
              if (!tm) continue;
              totalOtherTex++;
              if (!isSampler2D(tm[1])) { ok = false; break; }
              const info = resolvePureUv(tm[2], stmts, j);
              if (!info) { ok = false; break; }
              otherPlain.push({ idx: j, tex: tm[1], uv: info.uv, gradKey: info.gradKey });
            }
            if (ok && totalOtherTex >= 2) {
              for (const rec of otherPlain) {
                const g = ensureGrad(rec.gradKey);
                stmts[rec.idx] = stmts[rec.idx].replace(`texture(${rec.tex}, ${rec.uv})`, `textureGrad(${rec.tex}, ${rec.uv}, ${g.dx}, ${g.dy})`);
              }
              const zeroCond = chosen.comp === 'x' ? '_zmask.x == 0.0' : '_zmask.xyz == vec3(0.0)';
              stmts[chosen.fIdx] = `${chosen.reg} = _zmask;`;
              stmts.splice(initEnd, 0,
                `vec4 _zmask = texture(${chosen.fTex}, ${chosen.fUv});`,
                `if (${zeroCond}) { fragColor = vec4(0.0, 0.0, 0.0, ${alphaExpr}); return; }`,
              );
              changed = true;
            }
          }
        }
      }
    }

    // Case C2: FF PS where stage 0 sets current.rgb and all remaining stages purely modulate current.rgb without affecting alpha
    if (!changed && n >= initEnd + 6 && stmts[n - 1] === 'fragColor = result;' && stmts[n - 2] === 'vec4 result = current;'
      && !bodyStr.includes('fogColor') && !bodyStr.includes('specular.rgb')) {
      const stage0Tex = /^tex\s*=\s*texture\((u_tex\d+),\s*([^)]+)\);$/.exec(stmts[initEnd]);
      const stage0Op = stmts[initEnd + 1];
      if (stage0Tex && stage0Op === '{ vec3 c = tex.rgb; float a = current.a; current = clamp(vec4(c, a), 0.0, 1.0); }') {
        const rem = [];
        let ok = true;
        for (let j = initEnd + 2; j < n - 2; j += 2) {
          const tM = /^tex\s*=\s*texture\((u_tex\d+),\s*([^)]+)\);$/.exec(stmts[j]);
          const oS = stmts[j + 1];
          if (!tM || !isSampler2D(tM[1])
            || (oS !== '{ vec3 c = tex.rgb * current.rgb; float a = current.a; current = clamp(vec4(c, a), 0.0, 1.0); }'
              && oS !== '{ vec3 c = current.rgb * tex.rgb; float a = current.a; current = clamp(vec4(c, a), 0.0, 1.0); }')) {
            ok = false; break;
          }
          const info = resolvePureUv(tM[2], stmts, j);
          if (!info) { ok = false; break; }
          rem.push({ idx: j, tex: tM[1], uv: info.uv, gradKey: info.gradKey });
        }
        if (ok && rem.length >= 1) {
          for (const rec of rem) {
            const g = ensureGrad(rec.gradKey);
            stmts[rec.idx] = stmts[rec.idx].replace(`texture(${rec.tex}, ${rec.uv})`, `textureGrad(${rec.tex}, ${rec.uv}, ${g.dx}, ${g.dy})`);
          }
          stmts.splice(initEnd + 2, 0, 'if (current.rgb == vec3(0.0)) { fragColor = current; return; }');
          changed = true;
        }
      }
    }
  }

  if (!changed) return fsSrc;
  // Insert deduplicated dFdx/dFdy gradient declarations right after init declarations (in uniform control flow!)
  if (gradMap.size) {
    const ins = findInitEnd(stmts);
    const gLines = [];
    for (const g of gradMap.values()) gLines.push(`vec2 ${g.dx} = dFdx(${g.key}), ${g.dy} = dFdy(${g.key});`);
    stmts.splice(ins, 0, ...gLines);
  }
  return head + parsed.prefix + '\n  ' + stmts.join('\n  ') + '\n' + parsed.suffix;
}

/**
 * Resolve a UV expression to an equivalent expression valid at `initEnd` (no prior mutable writes).
 * Handles direct varying/t-reg swizzles (`t4.xy`, `_p_v_tex0.xy`) AND single-assignment copies (`r0.xy = t1.wz;`).
 */
function resolveHoistableUv(uvExpr, stmts, initEnd, limitIdx) {
  const uv = uvExpr.trim();
  const baseRe = /^(t[0-7]|_p_v_tex[0-7]|v_tex[0-7]|_p_v_color[01]|v_color[01])\.[xyzw]{2}$/;
  const bm = baseRe.exec(uv);
  if (bm) {
    const base = bm[1], wRe = new RegExp(`^${base}(?:\\.[xyzw]+)?\\s*=`);
    for (let i = initEnd; i < limitIdx; i++) if (wRe.test(stmts[i])) return null;
    return uv;
  }
  const rm = /^(r\d+)\.xy$/.exec(uv);
  if (rm) {
    const rn = rm[1], wRe = new RegExp(`^${rn}(?:\\.([xyzw]+))?\\s*=\\s*(.+);$`);
    for (let i = limitIdx - 1; i >= initEnd; i--) {
      const wm = wRe.exec(stmts[i]);
      if (!wm) continue;
      const wmBits = wm[1] ? swizzleMask(wm[1]) : 15;
      if (!(wmBits & 3)) continue;
      const rhs = wm[2].trim();
      if (baseRe.test(rhs)) {
        const base = baseRe.exec(rhs)[1], bwRe = new RegExp(`^${base}(?:\\.[xyzw]+)?\\s*=`);
        for (let k = initEnd; k < i; k++) if (bwRe.test(stmts[k])) return null;
        return rhs;
      }
      return null;
    }
  }
  return null;
}

/**
 * Zero-textureGrad quad-uniform fragment shader optimizations (ORTHROS_GL_QUAD_OPT):
 * All branches keep plain `texture()` inside 100% quad-uniform 2x2 lockstep control flow
 * (proven exact implicit derivatives, zero textureGrad penalty on SwiftShader and GPUs):
 * - Q1: Quad-uniform mutually exclusive texture select (saves 1 trilinear/aniso tap on ~98% of terrain quads).
 * - Q2: Quad-uniform alpha-test early discard (transparent tree quads skip shadow + cloud taps).
 * - Q3: Quad-uniform zero-mask shroud early-out (SM2 terrain + water + FF terrain Pass 2).
 */
export function quadOptFragment(fsSrc) {
  const fm = fsSrc.indexOf('void main');
  if (fm < 0) return fsSrc;
  const head = fsSrc.slice(0, fm);
  const parsed = splitMainStatements(fsSrc.slice(fm));
  if (!parsed || parsed.stmts.length < 4) return fsSrc;
  const bodyStr = fsSrc.slice(fm);
  if (/\b(for|while|gl_FragDepth)\b/.test(bodyStr)) return fsSrc;

  let stmts = parsed.stmts.slice();
  let changed = false;
  const isSampler2D = (nm) => head.includes(`uniform sampler2D ${nm};`);
  const TEX_RE = /^([rt]\d+)\s*=\s*texture\((u_tex\d+),\s*([^)]+)\);$/;

  // --- Sub-pass Q1: Quad-uniform mutually exclusive texture select (plain texture(), zero textureGrad) ---
  if (!stmts.some((s) => /\b(discard|return)\b/.test(s))) {
    const texDefs = new Map();
    for (let i = 0; i < stmts.length; i++) {
      const tm = TEX_RE.exec(stmts[i]);
      if (!tm || !isSampler2D(tm[2])) continue;
      if (!texDefs.has(tm[1])) texDefs.set(tm[1], { idx: i, tex: tm[2], uv: tm[3].trim() });
    }
    if (texDefs.size >= 2) {
      const SEL_RE = /^([rt]\d+)(\.[xyzw]{1,4})?\s*=\s*(clamp\()?\((.+?)\s*\?\s*([rt]\d+)(\.[xyzw]{1,4})?\s*:\s*([rt]\d+)(\.[xyzw]{1,4})?\)(,\s*-1\.0,\s*1\.0\))?;$/;
      for (let k = 0; k < stmts.length; k++) {
        if (stmts[k].includes('{')) continue;
        const sm = SEL_RE.exec(stmts[k]);
        if (!sm) continue;
        const [, dst, dstSw, clampOpen, cond, regT, swT, regF, swF, clampClose] = sm;
        if (!!clampOpen !== !!clampClose || regT === regF) continue;
        const dT = texDefs.get(regT), dF = texDefs.get(regF);
        if (!dT || !dF || dT.idx >= k || dF.idx >= k) continue;
        // Require uniform control flow before k (no prior non-uniform block/branch)
        let cfClean = true;
        for (let j = 0; j < k; j++) if (stmts[j].includes('{')) { cfClean = false; break; }
        if (!cfClean) continue;
        const uvVarsClean = (uv, defIdx) => {
          const r = new Map();
          scanExprReads(uv, r, 15, false);
          for (const [id, msk] of r) {
            const wRe = new RegExp(`^${id}(?:\\.([xyzw]{1,4}))?\\s*=`);
            for (let j = defIdx + 1; j < k; j++) {
              const wm = wRe.exec(stmts[j]);
              if (wm && ((wm[1] ? swizzleMask(wm[1]) : 15) & msk)) return false;
            }
          }
          return true;
        };
        const checkClean = (reg, defIdx) => {
          const re = new RegExp(`\\b${reg}\\b`);
          for (let j = defIdx + 1; j < k; j++) if (re.test(stmts[j])) return false;
          const dstMask = dst === reg ? (dstSw ? swizzleMask(dstSw.slice(1)) : 15) : 0;
          let deadMask = dstMask;
          for (let j = k + 1; j < stmts.length; j++) {
            const sj = stmts[j];
            const am = /^([A-Za-z_]\w*)(?:\.([xyzw]{1,4}))?\s*=\s*([\s\S]+);$/.exec(sj);
            const rhs = am ? am[3] : sj;
            for (const rm of rhs.matchAll(new RegExp(`\\b${reg}(?:\\.([xyzw]{1,4}))?\\b`, 'g'))) {
              const rmask = rm[1] ? swizzleMask(rm[1]) : 15;
              if (rmask & ~deadMask) return false;
            }
            if (am && am[1] === reg) deadMask |= am[2] ? swizzleMask(am[2]) : 15;
            if (deadMask === 15) break;
          }
          return true;
        };
        if (!uvVarsClean(dT.uv, dT.idx) || !uvVarsClean(dF.uv, dF.idx)) continue;
        if (!checkClean(regT, dT.idx) || !checkClean(regF, dF.idx)) continue;
        const wrap = (e) => (clampOpen ? `clamp(${e}, -1.0, 1.0)` : e);
        const eT = wrap(`texture(${dT.tex}, ${dT.uv})${swT ?? ''}`);
        const eF = wrap(`texture(${dF.tex}, ${dF.uv})${swF ?? ''}`);
        const eBoth = wrap(`(_qs > 0.5 ? _qa${swT ?? ''} : _qb${swF ?? ''})`);
        const lhs = `${dst}${dstSw ?? ''}`;
        stmts[dT.idx] = '';
        stmts[dF.idx] = '';
        stmts[k] = `{ float _qs = (${cond}) ? 1.0 : 0.0; float _qd = abs(dFdx(_qs)); if (_qd + abs(dFdy(_qd)) + abs(dFdy(_qs)) == 0.0) { if (_qs > 0.5) { ${lhs} = ${eT}; } else { ${lhs} = ${eF}; } } else { vec4 _qa = texture(${dT.tex}, ${dT.uv}), _qb = texture(${dF.tex}, ${dF.uv}); ${lhs} = ${eBoth}; } }`;
        texDefs.delete(regT); texDefs.delete(regF);
        changed = true;
      }
      if (changed) stmts = stmts.filter(Boolean);
    }
  }

  // --- Sub-pass Q2: Quad-uniform alpha-test early discard (plain texture(), zero textureGrad) ---
  const AT_TEX_RE = /^([rt]\d+)\s*=\s*texture\((u_tex\d+),\s*([^,)]+)\);$/;
  const AT_RE = /^\{ float a = floor\(clamp\(result\.a, 0\.0, 1\.0\) \* 255\.0 \+ 0\.5\); float r = ([^;]+); if \(!\(([^)]+)\)\) discard; \}$/;
  const atIdx = stmts.length >= 2 && stmts[stmts.length - 1] === 'fragColor = result;' ? stmts.length - 2 : -1;
  const atMatch = atIdx >= 3 ? AT_RE.exec(stmts[atIdx]) : null;
  if (atMatch && !stmts.slice(0, atIdx).some((s) => /\b(discard|if|return)\b/.test(s))) {
    const initEnd = findInitEnd(stmts);
    const live = new Map([['result', 8]]);
    const inSlice = new Set();
    let sliceOk = true;
    for (let i = atIdx - 1; i >= initEnd; i--) {
      const s = stmts[i];
      if (s.includes('{')) { sliceOk = false; break; }
      const declM = /^vec4\s+(result)\s*=\s*([A-Za-z_]\w*);$/.exec(s);
      if (declM) {
        if ((live.get('result') ?? 0) & 8) { inSlice.add(i); live.delete('result'); live.set(declM[2], (live.get(declM[2]) ?? 0) | 8); }
        continue;
      }
      const am = /^([A-Za-z_]\w*)(?:\.([xyzw]{1,4}))?\s*=\s*([\s\S]+);$/.exec(s);
      if (!am) { sliceOk = false; break; }
      const lhs = am[1], wsw = am[2], rhs = am[3];
      const wm = wsw ? swizzleMask(wsw) : 15;
      const need = live.get(lhs) ?? 0;
      if (!(need & wm)) continue;
      inSlice.add(i);
      live.set(lhs, need & ~wm);
      if (AT_TEX_RE.test(s)) continue;
      if (need !== 8 || !isComponentWiseExpr(rhs)) { sliceOk = false; break; }
      const r = new Map();
      scanExprReads(rhs, r, 8, true);
      for (const [id, msk] of r) {
        if (/^[rt]\d+$/.test(id) && msk !== 8) { sliceOk = false; break; }
        live.set(id, (live.get(id) ?? 0) | msk);
      }
      if (!sliceOk) break;
    }
    if (sliceOk) {
      const sliceTex = [];
      let skipTexCount = 0;
      for (let i = initEnd; i < atIdx; i++) {
        const s = stmts[i];
        const tm = AT_TEX_RE.exec(s);
        if (inSlice.has(i)) {
          if (!tm) continue;
          if (!isSampler2D(tm[2])) { sliceOk = false; break; }
          const hoistUv = resolveHoistableUv(tm[3], stmts, initEnd, i);
          if (!hoistUv) { sliceOk = false; break; }
          sliceTex.push({ idx: i, reg: tm[1], tex: tm[2], origUv: tm[3].trim(), hoistUv });
        } else if (/(?:^|[^A-Za-z0-9_])texture(?:Proj|Lod|Grad)?\(/.test(s)) {
          skipTexCount++;
        }
      }
      if (sliceOk && skipTexCount >= 1 && sliceTex.length >= 1) {
        const sliceTexByIdx = new Map();
        const hoisted = [];
        for (let k = 0; k < sliceTex.length; k++) {
          const rec = sliceTex[k], tmp = `_at_t${k}`;
          sliceTexByIdx.set(rec.idx, { rec, tmp });
          hoisted.push(`vec4 ${tmp} = texture(${rec.tex}, ${rec.hoistUv});`);
        }
        const alphaLines = [];
        const awVars = new Set();
        const VEC4_RO = /^(?:c\d+|u_pc\[\d+\]|v_color[01]|v_tex[0-7]|_p_v_\w+|diffuse|specular|current|temp|tex|g_(?:tfactor|fogColor|fog|ambient))$/;
        const mapW = (expr) => expr.replace(/\b([A-Za-z_]\w*(?:\[\d+\])?)(?:\.([xyzw]{1,4}))?\b/g, (full, nm, sw) => {
          if (nm === 'oC0' || /^[rt]\d+$/.test(nm)) {
            if (sw && sw.length > 1 && sw.length < 4) { sliceOk = false; return full; }
            if (awVars.has(nm)) return `_aw_${nm}`;
            return `${nm}.${sw ? sw[sw.length - 1] : 'w'}`;
          }
          if (sw) {
            if (sw.length === 4) return `${nm}.${sw[3]}`;
            if (sw.length > 1) { sliceOk = false; return full; }
            return full;
          }
          if (VEC4_RO.test(nm)) return `${nm}.w`;
          return full;
        });
        for (let i = initEnd; i < atIdx && sliceOk; i++) {
          if (!inSlice.has(i)) continue;
          const st = sliceTexByIdx.get(i);
          if (st) {
            const lhs = st.rec.reg;
            if (awVars.has(lhs)) alphaLines.push(`_aw_${lhs} = ${st.tmp}.w;`);
            else { awVars.add(lhs); alphaLines.push(`float _aw_${lhs} = ${st.tmp}.w;`); }
            continue;
          }
          const s = stmts[i];
          const declM = /^vec4\s+result\s*=\s*([A-Za-z_]\w*);$/.exec(s);
          if (declM) { alphaLines.push(`float _at_a = ${awVars.has(declM[1]) ? `_aw_${declM[1]}` : `${declM[1]}.w`};`); continue; }
          const am = /^([A-Za-z_]\w*)(?:\.([xyzw]{1,4}))?\s*=\s*([\s\S]+);$/.exec(s);
          if (!am) { sliceOk = false; break; }
          const lhs = am[1], rhsW = mapW(am[3]);
          if (awVars.has(lhs)) alphaLines.push(`_aw_${lhs} = ${rhsW};`);
          else { awVars.add(lhs); alphaLines.push(`float _aw_${lhs} = ${rhsW};`); }
        }
        if (sliceOk && alphaLines.some((l) => l.startsWith('float _at_a ='))) {
          for (const { rec, tmp } of sliceTexByIdx.values()) stmts[rec.idx] = `${rec.reg} = ${tmp};`;
          hoisted.push('float _at_alive;');
          hoisted.push(`{ ${alphaLines.join(' ')} float a = floor(clamp(_at_a, 0.0, 1.0) * 255.0 + 0.5); float r = ${atMatch[1]}; _at_alive = (${atMatch[2]}) ? 1.0 : 0.0; }`);
          hoisted.push('{ float _at_q = _at_alive + abs(dFdx(_at_alive)); _at_q += abs(dFdy(_at_q)); if (_at_q == 0.0) discard; }');
          stmts[atIdx] = 'if (_at_alive < 0.5) discard;';
          stmts.splice(initEnd, 0, ...hoisted);
          changed = true;
        }
      }
    }
  }

  // --- Sub-pass Q3: Quad-uniform zero-mask shroud early-out (SM2 terrain + water + FF terrain Pass 2) ---
  if (!stmts.some((s) => /\b(discard|return)\b/.test(s))) {
    const initEnd = findInitEnd(stmts);
    const n = stmts.length;
    // Case Q3-SM2: `rM.xyz = ... * mReg.{x|xyz}; rM.w = <pureAlpha>; oC0 = rM; vec4 result = oC0; fragColor = result;`
    if (n >= initEnd + 6 && stmts[n - 1] === 'fragColor = result;' && stmts[n - 2] === 'vec4 result = oC0;') {
      const ocM = /^oC0\s*=\s*(r\d+)(?:\.xyzw)?;/.exec(stmts[n - 3]);
      if (ocM) {
        const rOut = ocM[1];
        let xyzIdx = -1, wIdx = -1, mReg = null, alphaExpr = null;
        for (const idx of [n - 4, n - 5]) {
          if (idx < initEnd) continue;
          const s = stmts[idx];
          const wm = new RegExp(`^${rOut}\\.w\\s*=\\s*([^;]+);$`).exec(s);
          if (wm && wIdx < 0 && /^(?:_p_v_color[01]|v_color[01]|_p_v_tex[0-7]|v_tex[0-7]|t[0-7])\.[xyzw]$/.test(wm[1].trim())) {
            wIdx = idx; alphaExpr = wm[1].trim(); continue;
          }
          const xm = new RegExp(`^${rOut}\\.xyz\\s*=\\s*(r\\d+)\\.(x|xyz)\\s*\\*\\s*(r\\d+)\\.(x|xyz);$`).exec(s);
          if (xm && xyzIdx < 0) { xyzIdx = idx; mReg = [[xm[1], xm[2]], [xm[3], xm[4]]]; }
        }
        if (xyzIdx >= 0 && wIdx >= 0 && mReg) {
          let chosen = null;
          for (const [candReg, candComp] of mReg) {
            let fIdx = -1, fTex = null, hoistUv = null;
            for (let j = xyzIdx - 1; j >= initEnd; j--) {
              const tm = TEX_RE.exec(stmts[j]);
              if (tm && tm[1] === candReg && isSampler2D(tm[2])) {
                const huv = resolveHoistableUv(tm[3], stmts, initEnd, j);
                if (huv) { fIdx = j; fTex = tm[2]; hoistUv = huv; }
                break;
              }
              const am = /^([A-Za-z_]\w*)(?:\.([xyzw]{1,4}))?\s*=/.exec(stmts[j]);
              if (am && am[1] === candReg && ((am[2] ? swizzleMask(am[2]) : 15) & swizzleMask(candComp))) break;
            }
            if (fIdx >= 0) { chosen = { fIdx, fTex, hoistUv, reg: candReg, comp: candComp }; break; }
          }
          if (chosen) {
            let otherTex = 0;
            for (let j = initEnd; j < n; j++) {
              if (j === chosen.fIdx) continue;
              const hits = stmts[j].match(/(?:^|[^A-Za-z0-9_])texture\(/g);
              if (hits) otherTex += hits.length;
            }
            if (otherTex >= 2) {
              const zeroCond = chosen.comp === 'x' ? '_zmask.x == 0.0' : '_zmask.xyz == vec3(0.0)';
              stmts[chosen.fIdx] = `${chosen.reg} = _zmask;`;
              stmts.splice(initEnd, 0,
                `vec4 _zmask = texture(${chosen.fTex}, ${chosen.hoistUv});`,
                `{ float _zm = (${zeroCond}) ? 0.0 : 1.0; float _zq = _zm + abs(dFdx(_zm)); _zq += abs(dFdy(_zq)); if (_zq == 0.0) { fragColor = vec4(0.0, 0.0, 0.0, ${alphaExpr}); return; } }`,
              );
              changed = true;
            }
          }
        }
      }
    }

    // Case Q3-FF: stage 0 sets current.rgb, all remaining stages purely modulate current.rgb without affecting alpha
    if (!changed && n >= initEnd + 6 && stmts[n - 1] === 'fragColor = result;' && stmts[n - 2] === 'vec4 result = current;'
      && !bodyStr.includes('fogColor') && !bodyStr.includes('specular.rgb')) {
      const stage0Tex = /^tex\s*=\s*texture\((u_tex\d+),\s*([^)]+)\);$/.exec(stmts[initEnd]);
      const stage0Op = stmts[initEnd + 1];
      if (stage0Tex && isSampler2D(stage0Tex[1]) && stage0Op === '{ vec3 c = tex.rgb; float a = current.a; current = clamp(vec4(c, a), 0.0, 1.0); }') {
        let remTex = 0, ok = true;
        for (let j = initEnd + 2; j < n - 2; j += 2) {
          const tM = /^tex\s*=\s*texture\((u_tex\d+),\s*([^)]+)\);$/.exec(stmts[j]);
          const oS = stmts[j + 1];
          if (!tM || !isSampler2D(tM[1])
            || (oS !== '{ vec3 c = tex.rgb * current.rgb; float a = current.a; current = clamp(vec4(c, a), 0.0, 1.0); }'
              && oS !== '{ vec3 c = current.rgb * tex.rgb; float a = current.a; current = clamp(vec4(c, a), 0.0, 1.0); }')) {
            ok = false; break;
          }
          remTex++;
        }
        if (ok && remTex >= 1) {
          stmts.splice(initEnd + 2, 0, '{ float _zm = (current.rgb == vec3(0.0)) ? 0.0 : 1.0; float _zq = _zm + abs(dFdx(_zm)); _zq += abs(dFdy(_zq)); if (_zq == 0.0) { fragColor = current; return; } }');
          changed = true;
        }
      }
    }
  }

  if (!changed) return fsSrc;
  return head + parsed.prefix + '\n  ' + stmts.join('\n  ') + '\n' + parsed.suffix;
}

/**
 * Full linked-program optimization pipeline applied after UBO rewriting.
 * Controlled by opts: { pruneVary, shaderOpt, quadOpt, lazyTex }.
 */
export function optimizeProgramSources(vsSrc, fsSrc, opts = {}) {
  let vs = vsSrc, fs = fsSrc;
  if (opts.pruneVary !== false) {
    ({ vs, fs } = pruneVaryings(vs, fs));
    ({ vs, fs } = dedupAndConstVaryings(vs, fs));
    vs = dceShader(vs, false);
    fs = dceShader(fs, true);
  }
  if (opts.shaderOpt !== false) {
    vs = scalarizeAndFold(vs);
    fs = scalarizeAndFold(fs);
    vs = dceShader(vs, false);
    fs = dceShader(fs, true);
  }
  if (opts.lazyTex === true) {
    const optFs = lazyTexOptimize(fs);
    if (optFs !== fs) fs = dceShader(optFs, true);
  } else if (opts.quadOpt !== false) {
    const optFs = quadOptFragment(fs);
    if (optFs !== fs) fs = dceShader(optFs, true);
  }
  return { vs, fs };
}
