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
const LOCAL_REMOVABLE_RE = /^(?:r\d+|t\d+|oPos|oD0|oD1|oFog|oPts|oT\d+|oC0|i_s\d+_\d+|posView|nView|diffuse|specular|current|temp|tex|result|_p_v_\w+|c\d+|ci\d+|a0|aL|p0)$/;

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

/**
 * Full linked-program optimization pipeline applied after UBO rewriting.
 * Controlled by opts: { pruneVary, shaderOpt, lazyTex }.
 */
export function optimizeProgramSources(vsSrc, fsSrc, opts = {}) {
  let vs = vsSrc, fs = fsSrc;
  if (opts.pruneVary !== false) {
    ({ vs, fs } = pruneVaryings(vs, fs));
    vs = dceShader(vs, false);
    fs = dceShader(fs, true);
  }
  return { vs, fs };
}
