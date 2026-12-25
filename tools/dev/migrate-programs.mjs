#!/usr/bin/env node
// Migrate learned GL program lists (programs2-<manifest>.json) to the current PROGRAM_GLSL_VERSION so players do not
// pay first-session shader compilation hitches after a translator/optimizer upgrade.
//
// How each entry is upgraded (using the exact backend passes in d3d8-webgl.js):
//   1. Recipe (`r`): rebuilt from the stored D3D9 shader bytecode via recipeSources(r), then upgraded to v3.
//   2. Fixed-function (`ffKeyRegenerable(key)`): rebuilt via ffProgramFromKey(key), then upgraded to v3 (also emits
//      the `|z0` depth-only variant for untextured non-alpha-tested FF passes such as stencil shadow volumes).
//   3. Legacy shader entry without a recipe (`v < PROGRAM_GLSL_VERSION`): upgrades its stored raw GLSL through
//      upgradeProgramSources (skipped when it contains the pre-fix `texkill` pattern, which requires bytecode/replay).
//   4. Optional `--corpus <file-or-dir>`: replays captured `.corpus` files headless in Node (no browser) to collect any
//      missing v3 programs together with their full D3D9 recipes `r` (including fixed `texkill` and `|z0` shaders).
//
// Usage:
//   node tools/dev/migrate-programs.mjs <learn-dir> [--manifest <name>] [--corpus <path> ...] [--write] [--verify <corpus-dir>]
import fs from 'node:fs';
import path from 'node:path';
import { createWebGLBackend, recipeSources, upgradeProgramSources } from '../../src/gfx/d3d8-webgl.js';
import { ffProgramFromKey } from '../../src/gfx/d3d8-shaders.js';
import { canUseZOnlyFs } from '../../src/gfx/gl-shader-opt.js';
import { PROGRAM_GLSL_VERSION, programSourceId, programSourceKey, ffKeyRegenerable, programRecipe } from '../../src/gfx/program-id.js';
import { Replayer } from '../../src/gfx/d3d-mirror.js';
import { GuestMemory } from '../../src/cpu/memory.js';
import { noopGl } from '../bench/noop-gl.mjs';

const PROGRAMS_MAX = 4096;
const MEMW = 255;
// Pre-fix texkill emitted `if (any(lessThan((t#).xyz, vec3(0.0)))) discard;` (commit 4a584a0c fixed it to test the
// destination register r#/t# with its SM2 mask). Without a bytecode recipe or corpus replay, skip stale texkill entries.
const OLD_TEXKILL_RE = /if\s*\(\s*any\s*\(\s*lessThan\s*\(\s*\(/;

/** Build a WebGL2 noop context with realistic UBO/array caps so backend replay emits exact v3 sources & recipes. */
function makeReplayGl(w, h) {
  const gl = noopGl(w, h);
  const origParam = gl.getParameter;
  gl.getParameter = (p) => {
    if (p === gl.MAX_UNIFORM_BUFFER_BINDINGS) return 16;
    if (p === gl.MAX_ARRAY_TEXTURE_LAYERS) return 256;
    if (p === gl.MAX_VERTEX_UNIFORM_VECTORS) return 256;
    return origParam(p);
  };
  gl.getUniformBlockIndex = (_prog, name) => (['UboGlobal', 'UboFF', 'UboInst', 'UboVC', 'UboPC'].includes(name) ? 0 : (gl.INVALID_INDEX ?? 0xffffffff));
  return gl;
}

/** Parse an ORCP corpus file (tools/bench/corpus-capture.mjs). */
export function parseCorpusFile(file) {
  const buf = fs.readFileSync(file);
  const u8 = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (String.fromCharCode(...u8.subarray(0, 4)) !== 'ORCP') throw new Error(`not a corpus file: ${file}`);
  const n = dv.getUint32(8, true);
  const head = JSON.parse(new TextDecoder().decode(u8.subarray(12, 12 + n)));
  const at = 12 + n, bits = Math.ceil(Math.log2(head.words + 1));
  const ring = new Int32Array(2 ** bits);
  ring.set(new Int32Array(buf.buffer, buf.byteOffset + at, head.words));
  return { head, ring, blob: u8.subarray(at + head.words * 4) };
}

/** Replay `maxFrames` frames of a corpus in headless Node and return the learned v3 programs (with recipes). */
export function extractCorpusPrograms(corpusFile, maxFrames = 5) {
  const { head, ring, blob } = parseCorpusFile(corpusFile);
  const mem = new GuestMemory();
  const gl = makeReplayGl(head.display[0], head.display[1]);
  const backend = createWebGLBackend({ getContext: () => gl, width: head.display[0], height: head.display[1] }, () => {});
  let dev = null, frames = 0;
  const replayer = new Replayer(ring, {
    mem, ack: null,
    createBackend: (m) => (dev = backend.createDevice(m)),
    onPresent: () => { frames++; },
  });
  const r = replayer.reader;
  while (r.consumed < head.words && frames < maxFrames) {
    r.next();
    if (r.op === MEMW) {
      const I = r.I, p = r.p, at = I[p + 2] >>> 0;
      mem.u8.set(blob.subarray(at, at + (I[p + 1] >>> 0)), I[p] >>> 0);
      continue;
    }
    replayer.apply(r);
  }
  const learned = backend.programCache.learned.slice();
  const usedSrcKeys = new Map();
  if (dev) for (const [sk, rec] of dev.programsBySrc) usedSrcKeys.set(sk, rec);
  dev?.destroy?.();
  return { learned, usedSrcKeys };
}

/**
 * Migrate an in-memory `programs2` JSON object `{ sessions, v1, programs }` to `PROGRAM_GLSL_VERSION`.
 * Existing entries are preserved (for rolling compatibility) while converted `v3` entries are merged up to PROGRAMS_MAX.
 * Optional `corpusEntries`: learned entries extracted from corpus/session replays (`{ key, vs, fs, attrs, t, r }`).
 */
export function migrateProgramsData(data, corpusEntries = []) {
  const sessions = Number(data?.sessions) || 0;
  const map = new Map();
  const put = (id, key, vs, fs2, attrs, t, n, s, v, r = null) => {
    if (typeof vs !== 'string' || typeof fs2 !== 'string' || !Array.isArray(attrs)) return false;
    const old = map.get(id);
    if (old) {
      old.t = Math.min(old.t, t); old.n = Math.max(old.n, n); old.s = Math.max(old.s, s);
      if (v && (!old.v || v > old.v)) old.v = v;
      if (programRecipe(r)) old.r = r;
      return false;
    }
    if (map.size >= PROGRAMS_MAX) return false;
    map.set(id, { id, key: typeof key === 'string' ? key : '', vs, fs: fs2, attrs, t, n, s, v: Number.isInteger(v) ? v : null, r: programRecipe(r) ? r : null });
    return true;
  };

  const rows = Array.isArray(data?.programs) ? data.programs : [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const [id0, key, vs, fs2, attrs, t = 1e9, n = 1, s = sessions, v = null, r = null] = row;
    const id = typeof id0 === 'string' ? id0 : programSourceId(vs, fs2, attrs);
    put(id, key, vs, fs2, attrs, Number.isFinite(t) ? t : 1e9, Number.isFinite(n) ? n : 1, Number.isFinite(s) ? s : sessions, v, r);
  }

  const stats = {
    beforeTotal: map.size,
    fromRecipe: 0,
    fromFf: 0,
    fromFfZ0: 0,
    fromLegacySrc: 0,
    skippedTexkill: 0,
    fromCorpus: 0,
    v3Served: 0,
  };

  // Snapshot existing rows before upgrading/inserting v3 entries.
  // Entries with a recipe (`r`) or regenerable FF key are updated in place (server.js serves them to every version and
  // clients rebuild their sources, so updating in place avoids sending duplicates). Non-recipe legacy shader entries
  // keep their v1/v2 row alongside the new v3 row so rolling v2 clients remain unaffected while v3 clients only receive v3.
  const existing = [...map.values()];
  for (const e of existing) {
    if (e.v === PROGRAM_GLSL_VERSION) continue;
    const isZ0 = e.key.endsWith('|z0');
    if (programRecipe(e.r)) {
      const rebuilt = recipeSources(e.r);
      if (rebuilt) {
        const up = upgradeProgramSources(rebuilt.vs, rebuilt.fs);
        const nid = programSourceId(up.vs, up.fs, rebuilt.attrs);
        map.delete(e.id);
        put(nid, e.key, up.vs, up.fs, rebuilt.attrs, e.t, e.n, e.s, PROGRAM_GLSL_VERSION, e.r);
        stats.fromRecipe++;
      }
      continue;
    }
    if (ffKeyRegenerable(e.key)) {
      const baseKey = isZ0 ? e.key.slice(0, -3) : e.key;
      const ff = ffProgramFromKey(baseKey);
      if (ff) {
        const up = upgradeProgramSources(ff.vs, ff.fs, { zOnly: isZ0 });
        const nid = programSourceId(up.vs, up.fs, ff.attrs);
        map.delete(e.id);
        put(nid, e.key, up.vs, up.fs, ff.attrs, e.t, e.n, e.s, PROGRAM_GLSL_VERSION);
        stats.fromFf++;
        // Untextured, non-alpha-tested FF passes (e.g. stencil shadow volumes / depth prepass) also run with colorMask=0 (|z0)
        if (!isZ0 && canUseZOnlyFs(ff.fs) && /\|ff:[^|]*,0(?:;\d[^|]*)?:0:0:0(?:\|flat)?$/.test(baseKey)) {
          const upZ = upgradeProgramSources(ff.vs, ff.fs, { zOnly: true });
          const nidZ = programSourceId(upZ.vs, upZ.fs, ff.attrs);
          if (put(nidZ, baseKey + '|z0', upZ.vs, upZ.fs, ff.attrs, e.t, e.n, e.s, PROGRAM_GLSL_VERSION)) stats.fromFfZ0++;
        }
      }
      continue;
    }
    // Legacy v1/v2 shader entry without recipe: transform raw GLSL directly when it does not contain pre-fix texkill
    if (e.vs.includes('UboGlobal') || e.fs.includes('UboGlobal')) continue;
    if (OLD_TEXKILL_RE.test(e.fs)) { stats.skippedTexkill++; continue; }
    const up = upgradeProgramSources(e.vs, e.fs, { zOnly: isZ0 });
    const nid = programSourceId(up.vs, up.fs, e.attrs);
    if (put(nid, e.key, up.vs, up.fs, e.attrs, e.t, e.n, e.s, PROGRAM_GLSL_VERSION)) stats.fromLegacySrc++;
  }

  for (const ce of corpusEntries) {
    if (!ce || typeof ce.vs !== 'string' || typeof ce.fs !== 'string' || !Array.isArray(ce.attrs)) continue;
    const nid = programSourceId(ce.vs, ce.fs, ce.attrs);
    if (put(nid, ce.key ?? '', ce.vs, ce.fs, ce.attrs, Number.isFinite(ce.t) ? ce.t : 0, 1, sessions, PROGRAM_GLSL_VERSION, ce.r ?? null)) {
      stats.fromCorpus++;
    }
  }

  // Count entries that server.js programsList(name, PROGRAM_GLSL_VERSION) will serve to v3 clients
  for (const e of map.values()) {
    if (e.v === PROGRAM_GLSL_VERSION || ffKeyRegenerable(e.key) || e.r) stats.v3Served++;
  }

  const outPrograms = [...map.values()].map((v) => (
    v.r ? [v.id, v.key, v.vs, v.fs, v.attrs, v.t, v.n, v.s, v.v, v.r] : [v.id, v.key, v.vs, v.fs, v.attrs, v.t, v.n, v.s, v.v]
  ));
  return {
    data: { sessions, v1: data?.v1 ?? null, programs: outPrograms },
    stats,
  };
}

/** Collect the exact set of v3 programSourceKeys that prewarmPrograms() would compile for `data`. */
export function prewarmSrcKeysForV3(data) {
  const keys = new Set();
  const rows = Array.isArray(data?.programs) ? data.programs : [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 5) continue;
    const [, key, vs0, fs0, attrs0, , , , v, r] = row;
    const isZ0 = typeof key === 'string' && key.endsWith('|z0');
    const isFf = ffKeyRegenerable(key);
    const hasR = programRecipe(r);
    if (v !== PROGRAM_GLSL_VERSION && !isFf && !hasR) continue;
    let vs = vs0, fs2 = fs0, attrs = attrs0;
    if (isFf) {
      const ff = ffProgramFromKey(isZ0 ? key.slice(0, -3) : key);
      if (!ff) continue;
      ({ vs, fs: fs2 } = upgradeProgramSources(ff.vs, ff.fs, { zOnly: isZ0 }));
      attrs = ff.attrs;
    } else if (hasR) {
      const rr = recipeSources(r);
      if (!rr) continue;
      ({ vs, fs: fs2 } = upgradeProgramSources(rr.vs, rr.fs));
      attrs = rr.attrs;
    }
    keys.add(programSourceKey(vs, fs2, attrs));
  }
  return keys;
}

function collectCorpusFiles(paths) {
  const out = [];
  for (const p of paths) {
    if (!fs.existsSync(p)) continue;
    const st = fs.statSync(p);
    if (st.isDirectory()) {
      for (const f of fs.readdirSync(p).sort()) if (f.endsWith('.corpus')) out.push(path.join(p, f));
    } else if (p.endsWith('.corpus')) out.push(p);
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const learnDir = args.find((a) => !a.startsWith('--'));
  if (!learnDir) {
    console.error('Usage: node tools/dev/migrate-programs.mjs <learn-dir> [--manifest <name>] [--corpus <path> ...] [--verify <corpus-dir>] [--write]');
    process.exit(2);
  }
  const write = args.includes('--write');
  const onlyManifest = (() => { const i = args.indexOf('--manifest'); return i >= 0 ? args[i + 1] : null; })();
  const corpusPaths = [];
  for (let i = 0; i < args.length; i++) if (args[i] === '--corpus' && args[i + 1]) corpusPaths.push(args[i + 1]);
  const verifyDir = (() => { const i = args.indexOf('--verify'); return i >= 0 ? args[i + 1] : null; })();
  const corpusFiles = collectCorpusFiles(corpusPaths);
  const verifyFiles = verifyDir ? collectCorpusFiles([verifyDir]) : [];

  const files = fs.readdirSync(learnDir)
    .filter((f) => f.startsWith('programs2-') && f.endsWith('.json'))
    .sort();

  for (const f of files) {
    const manifest = f.slice('programs2-'.length, -'.json'.length);
    if (onlyManifest && manifest !== onlyManifest) continue;
    const full = path.join(learnDir, f);
    const raw = JSON.parse(fs.readFileSync(full, 'utf8'));
    const matchingCorpuses = corpusFiles.filter((c) => path.basename(c).startsWith(manifest + '-'));
    const corpusEntries = [];
    for (const cf of matchingCorpuses) corpusEntries.push(...extractCorpusPrograms(cf).learned);
    const beforeKeys = prewarmSrcKeysForV3(raw);
    const { data: migrated, stats } = migrateProgramsData(raw, corpusEntries);
    const afterKeys = prewarmSrcKeysForV3(migrated);

    let verifyText = '';
    const vMatch = verifyFiles.filter((c) => path.basename(c).startsWith(manifest + '-') && path.basename(c).includes('play'));
    if (vMatch.length) {
      const used = new Set();
      for (const vf of vMatch) for (const sk of extractCorpusPrograms(vf, 3).usedSrcKeys.keys()) used.add(sk);
      let hitBefore = 0, hitAfter = 0;
      for (const sk of used) { if (beforeKeys.has(sk)) hitBefore++; if (afterKeys.has(sk)) hitAfter++; }
      verifyText = ` | play prewarm: ${hitBefore} -> ${hitAfter} / ${used.size}`;
    }

    console.log(`${manifest.padEnd(28)} | entries ${stats.beforeTotal} -> ${migrated.programs.length} (v3 served: ${stats.v3Served}; recipe:${stats.fromRecipe} ff:${stats.fromFf} +ffZ0:${stats.fromFfZ0} +v2src:${stats.fromLegacySrc} +corpus:${stats.fromCorpus} skipTexkill:${stats.skippedTexkill})${verifyText}`);
    if (write) {
      fs.writeFileSync(full + '.tmp', JSON.stringify(migrated));
      fs.renameSync(full + '.tmp', full);
    }
  }
  if (!write) console.log('(dry-run: pass --write to update files in place)');
}
