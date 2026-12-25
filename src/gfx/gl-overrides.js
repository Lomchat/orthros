// Remote WebGL optimization kill-switch & flag resolver (no redeploy needed: loaded from /api/config at page start).
// All controlled flags belong to HOST_ONLY_DBG (src/gfx/gpu-probe.js), so toggling them never invalidates snapshots.

export const ALLOWED_GL_FLAGS = new Set([
  'ORTHROS_GL_BATCH',
  'ORTHROS_GL_SHADER_OPT',
  'ORTHROS_GL_PRUNE_VARY',
  'ORTHROS_GL_ZONLY',
  'ORTHROS_GL_QUAD_OPT',
  'ORTHROS_GL_LAZY_TEX',
  'ORTHROS_GL_UBO',
  'ORTHROS_GL_STATIC_POOL',
  'ORTHROS_GL_TEX_ARRAY',
  'ORTHROS_GL_INST',
  'ORTHROS_GL_DYN_SLICE',
  'ORTHROS_GL_VAO_BASE',
  'ORTHROS_GL_ACTIVE_FIRST',
  'ORTHROS_GL_INVALIDATE',
]);

const LEGACY_OFF = ['ORTHROS_GL_SHADER_OPT', 'ORTHROS_GL_PRUNE_VARY', 'ORTHROS_GL_ZONLY', 'ORTHROS_GL_QUAD_OPT', 'ORTHROS_GL_LAZY_TEX', 'ORTHROS_GL_UBO', 'ORTHROS_GL_STATIC_POOL', 'ORTHROS_GL_TEX_ARRAY', 'ORTHROS_GL_INST', 'ORTHROS_GL_DYN_SLICE'];
const OFF = new Set([false, 0, '0', 'false', 'off']), ON = new Set([true, 1, '1', 'true', 'on']);
const GPU_CLASSES = new Set(['software', 'integrated', 'discrete', 'unknown']);
const MAX_RULES = 32, MAX_PATTERN = 160;

/** Expand ergonomic shorthands (`legacy`, `batch`, `shaderOpt`, `ubo`, `staticPool`, `texArray`, `inst`, `quadOpt`) + raw `flags` into `{ ORTHROS_GL_*: 0|1 }`. */
function extractFlags(spec) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
  const out = {};
  const on = (v) => (OFF.has(v) ? 0 : ON.has(v) ? 1 : undefined);
  const set = (k, v) => { if (ALLOWED_GL_FLAGS.has(k) && on(v) !== undefined) out[k] = on(v); };
  // (`legacy: true`: the renderer as it was before 2026-12-25, plain merges of draws kept — the shaders are then the same
  // text as before; `batch: false` would be slower than that)
  if (on(spec.legacy) === 1) for (const k of LEGACY_OFF) out[k] = 0;
  if (spec.batch !== undefined) set('ORTHROS_GL_BATCH', spec.batch);
  if (spec.shaderOpt !== undefined) {
    const v = on(spec.shaderOpt);
    if (v !== undefined) {
      out.ORTHROS_GL_SHADER_OPT = v;
      out.ORTHROS_GL_PRUNE_VARY = v;
      out.ORTHROS_GL_ZONLY = v;
      if (v === 0) { out.ORTHROS_GL_QUAD_OPT = 0; out.ORTHROS_GL_LAZY_TEX = 0; }
    }
  }
  if (spec.ubo !== undefined) set('ORTHROS_GL_UBO', spec.ubo);
  if (spec.staticPool !== undefined) set('ORTHROS_GL_STATIC_POOL', spec.staticPool);
  if (spec.texArray !== undefined) set('ORTHROS_GL_TEX_ARRAY', spec.texArray);
  if (spec.inst !== undefined) set('ORTHROS_GL_INST', spec.inst);
  if (spec.quadOpt !== undefined) set('ORTHROS_GL_QUAD_OPT', spec.quadOpt);
  if (spec.flags && typeof spec.flags === 'object' && !Array.isArray(spec.flags)) {
    for (const [k, v] of Object.entries(spec.flags)) set(k, v);
  }
  for (const [k, v] of Object.entries(spec)) if (k.startsWith('ORTHROS_GL_')) set(k, v);
  return Object.keys(out).length ? out : null;
}

/** Validate and normalize a remote `gl-overrides.json` object; returns null when empty or invalid. */
export function sanitizeGlOverrides(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  const top = extractFlags(raw);
  const all = extractFlags(raw.all);
  if (top || all) out.all = { ...(top ?? {}), ...(all ?? {}) };
  if (raw.byClass && typeof raw.byClass === 'object' && !Array.isArray(raw.byClass)) {
    const bc = {};
    for (const [cls, spec] of Object.entries(raw.byClass)) {
      if (!GPU_CLASSES.has(cls)) continue;
      const f = extractFlags(spec);
      if (f) bc[cls] = f;
    }
    if (Object.keys(bc).length) out.byClass = bc;
  }
  if (Array.isArray(raw.rules)) {
    const rules = [];
    for (const r of raw.rules.slice(0, MAX_RULES)) {
      if (!r || typeof r !== 'object' || Array.isArray(r)) continue;
      const flags = extractFlags(r);
      if (!flags) continue;
      const entry = { flags };
      if (typeof r.id === 'string' && r.id.trim()) entry.id = r.id.trim().slice(0, 32);
      if (typeof r.gpuClass === 'string' && GPU_CLASSES.has(r.gpuClass)) entry.gpuClass = r.gpuClass;
      if (typeof r.match === 'string' && r.match.length > 0 && r.match.length <= MAX_PATTERN) {
        try { new RegExp(r.match, 'i'); entry.match = r.match; } catch { continue; }
      }
      if (!entry.match && !entry.gpuClass) continue;
      rules.push(entry);
    }
    if (rules.length) out.rules = rules;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * Resolve remote GL overrides for the player's GPU and browser, respecting explicit `?dbg=` flags.
 * Returns `{ dbg, matched, flags, summary }`:
 * - `dbg`: comma-separated `ORTHROS_GL_*=0|1` string to append to `opts.dbg`
 * - `matched`: rule labels applied (e.g. `['all']`, `['class:integrated']`, `['rule:intel-d3d11']`)
 * - `flags`: effective active state (`{ batch, shaderOpt, ubo, staticPool, texArray, inst, quadOpt }`)
 * - `summary`: compact telemetry string describing the effective GL settings and any matched remote overrides
 */
export function resolveGlOverrides(overrides, env = {}, existingDbg = '') {
  const explicit = new Map();
  for (const kv of String(existingDbg ?? '').split(',').filter(Boolean)) {
    const eq = kv.indexOf('=');
    if (eq <= 0) continue;
    const k = kv.slice(0, eq), v = kv.slice(eq + 1);
    if (ALLOWED_GL_FLAGS.has(k)) explicit.set(k, v === '0' ? 0 : Number(v));
  }
  const clean = sanitizeGlOverrides(overrides);
  const applied = new Map();
  const matched = [];
  if (clean) {
    const apply = (flags, label) => {
      if (!flags) return;
      let changed = false;
      for (const [k, v] of Object.entries(flags)) { applied.set(k, v); changed = true; }
      if (changed) matched.push(label);
    };
    if (clean.all) apply(clean.all, 'all');
    const cls = env.gpuClass ?? 'unknown';
    if (clean.byClass?.[cls]) apply(clean.byClass[cls], `class:${cls}`);
    const hay = `${env.renderer ?? ''} ${env.vendor ?? ''} ${env.ua ?? ''}`;
    for (let i = 0; i < (clean.rules?.length ?? 0); i++) {
      const r = clean.rules[i];
      if (r.gpuClass && r.gpuClass !== cls) continue;
      if (r.match) {
        let ok = false;
        try { ok = new RegExp(r.match, 'i').test(hay); } catch { ok = false; }
        if (!ok) continue;
      }
      apply(r.flags, r.id ? `rule:${r.id}` : `rule#${i}`);
    }
  }
  // Explicit ?dbg= flags always win over remote overrides
  const dbgParts = [];
  for (const [k, v] of applied) {
    if (!explicit.has(k)) dbgParts.push(`${k}=${v}`);
  }
  const eff = (k, def) => (explicit.has(k) ? explicit.get(k) : applied.has(k) ? applied.get(k) : def);
  const flags = {
    batch: eff('ORTHROS_GL_BATCH', 1) ? 1 : 0,
    shaderOpt: eff('ORTHROS_GL_SHADER_OPT', 1) ? 1 : 0,
    ubo: eff('ORTHROS_GL_UBO', 1) ? 1 : 0,
    staticPool: eff('ORTHROS_GL_STATIC_POOL', 1) ? 1 : 0,
    texArray: eff('ORTHROS_GL_TEX_ARRAY', 1) ? 1 : 0,
    inst: eff('ORTHROS_GL_INST', 1) ? 1 : 0,
    quadOpt: eff('ORTHROS_GL_QUAD_OPT', 0) ? 1 : 0,
  };
  const tag = `b${flags.batch}o${flags.shaderOpt}u${flags.ubo}s${flags.staticPool}t${flags.texArray}i${flags.inst}${flags.quadOpt ? 'q1' : ''}`;
  const summary = matched.length ? `${tag} [${matched.join(',')}]`.slice(0, 120) : tag;
  return { dbg: dbgParts.join(','), matched, flags, summary };
}
