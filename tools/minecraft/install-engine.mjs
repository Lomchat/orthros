#!/usr/bin/env node
// Installs the Minecraft ports' web client (docs/browser-ports.md, "Minecraft ports") from tools/minecraft/lock.json:
// the release's self-host archive, checked by its SHA-256, its built client (dist/) as data/engines/<id>/app/ with
// Orthros' textual patches applied (lock.json `patches`: tools/minecraft/patches.json — each a regular expression and
// the number of matches it must have), a brotli copy beside each text and WebAssembly file (the server sends it to browsers that take it: the client is
// ~12 MB of scripts), release.json, and the pinned sources as data/engines/src/<id>.tar.gz. Nothing is run from the
// archives: they are read with bsdtar into a new, empty folder.
// Or a client built here from its sources (tools/minecraft/build.sh: --dist <its dist/> --id <release id>
// --patches-dir <its source patches>): installed the same way, release.json naming the source patches and their
// digests; the textual patches of patches.json are for the upstream archive only. A build without its sound map
// (dist/sounds.js: build.sh puts the pinned one in, lock.json soundsMap) is refused: the client would play no sound.
// The renderer's pinned sources (lock.json renderer: its worker build scripts, for a build that patches it) are kept
// beside the client's, as data/engines/src/minecraft-renderer-<version>.tar.gz.
//
//   node tools/minecraft/install-engine.mjs [--engines-dir <dir>] [--archive <self-host.zip>] [--sources <tar.gz>]
//   node tools/minecraft/install-engine.mjs --dist <dir> --id <release id> [--patches-dir <dir>] [--engines-dir <dir>]
//
// An installed release is left as it is (its id is new for a new release).
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2), arg = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools/minecraft/lock.json'), 'utf8')).client;
const engines = path.resolve(arg('--engines-dir') ?? path.join(ROOT, 'data/engines'));
const built = arg('--dist') ? path.resolve(arg('--dist')) : null, id = built ? arg('--id') : lock.id;
if (built && !/^minecraft-web-client-[a-z0-9.-]+$/.test(id ?? '')) { console.error('--dist needs --id minecraft-web-client-…'); process.exit(2); }
const dest = path.join(engines, id);
if (fs.existsSync(dest)) { console.log(`${dest}: installed already`); process.exit(0); }

const scratch = fs.mkdtempSync(path.join(fs.existsSync('/tmp/orthros-scratch') ? '/tmp/orthros-scratch' : os.tmpdir(), 'minecraft-install-'));
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
/** A file of the lock: the one given, else downloaded into the scratch folder. */
function fetched(given, url, name) {
  if (given) return path.resolve(given);
  const file = path.join(scratch, name);
  execFileSync('curl', ['-sfL', '--max-time', '600', '-o', file, url], { stdio: 'inherit' });
  return file;
}
try {
  const out = path.join(scratch, 'x'); fs.mkdirSync(out);
  let app;
  if (built) {
    // (a build of ours: its dist/ copied — the build tree stays as it is)
    app = path.join(out, 'dist'); execFileSync('cp', ['-a', built, app]);
  } else {
    const zip = fetched(arg('--archive'), lock.artifact.source, 'self-host.zip');
    if (sha256(zip) !== lock.artifact.sha256) throw new Error(`${zip}: SHA-256 ${sha256(zip)}, the lock says ${lock.artifact.sha256}`);
    execFileSync('bsdtar', ['-xf', zip, '-C', out, lock.artifact.take], { stdio: 'inherit' });
    app = path.join(out, lock.artifact.take);
  }
  // (every file of the built client a plain file inside it: no link out)
  const files = [];
  const walk = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) walk(p); else if (e.isFile()) files.push(p); else throw new Error(`${p}: not a plain file`); } };
  walk(app);
  if (!files.includes(path.join(app, 'index.html'))) throw new Error('the archive has no dist/index.html');
  if (!files.includes(path.join(app, 'sounds.js'))) throw new Error('no sounds.js (the sound map) in the client: it would play no sound');
  const soundsMap = sha256(path.join(app, 'sounds.js'));
  if (built && soundsMap !== lock.soundsMap.sha256) console.warn(`sounds.js: SHA-256 ${soundsMap}, not the lock's sound map`);
  // (Orthros' patches of the built files: every one matching exactly as many times as it expects, or nothing installed)
  const applied = [];
  if (lock.patches && !built) {
    const { patches } = JSON.parse(fs.readFileSync(path.join(ROOT, lock.patches), 'utf8'));
    for (const p of patches) {
      const [dir, glob] = [path.dirname(p.files), path.basename(p.files)];
      const pattern = new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
      let count = 0;
      for (const f of files.filter((f) => path.dirname(path.relative(app, f)) === dir && pattern.test(path.basename(f)))) {
        const text = fs.readFileSync(f, 'utf8'), matches = text.match(new RegExp(p.find, 'g'))?.length ?? 0;
        if (matches) { fs.writeFileSync(f, text.replace(new RegExp(p.find, 'g'), p.replace)); count += matches; }
      }
      if (count !== p.expect) throw new Error(`patch "${p.why.slice(0, 60)}…": ${count} matches, ${p.expect} expected`);
      applied.push({ why: p.why, matches: count });
    }
  }
  let raw = 0, br = 0;
  for (const f of files) {
    if (!/\.(js|json|html|css|wasm|svg|txt)$/.test(f) || f.endsWith('.map')) continue;
    const bytes = fs.readFileSync(f); if (bytes.length < 1024) continue;
    const packed = zlib.brotliCompressSync(bytes, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: bytes.length } });
    if (packed.length < bytes.length * 0.9) { fs.writeFileSync(f + '.br', packed); raw += bytes.length; br += packed.length; }
  }
  // (a build of ours: the source patches it was made with, each with its digest)
  const sourcePatches = built && arg('--patches-dir') ? fs.readdirSync(arg('--patches-dir')).filter((f) => f.endsWith('.patch')).sort().map((f) => ({ file: f, sha256: sha256(path.join(arg('--patches-dir'), f)) })) : undefined;
  const release = { id, upstream: lock.upstream, tag: lock.tag, commit: lock.commit, license: lock.license, ...(built ? { builtFromSources: true, sourcePatches } : { artifact: lock.artifact, patches: applied }), soundsMap: { sha256: soundsMap }, installed: new Date().toISOString() };
  // (the release: release.json and app/ — the built client —, staged, then copied into place)
  const staged = path.join(scratch, id); fs.mkdirSync(staged);
  fs.writeFileSync(path.join(staged, 'release.json'), JSON.stringify(release, null, 2) + '\n');
  fs.renameSync(app, path.join(staged, 'app'));
  fs.mkdirSync(engines, { recursive: true });
  execFileSync('cp', ['-a', staged, dest]);
  console.log(`${dest}: ${files.length} files; brotli copies ${(raw / 1e6).toFixed(1)} MB → ${(br / 1e6).toFixed(1)} MB`);
  // (the pinned sources, for reference and the licence: data/engines/src/)
  const srcFile = path.join(engines, 'src', `minecraft-web-client-${lock.tag.replace(/^v/, '')}.tar.gz`);
  if (!fs.existsSync(srcFile)) {
    const tgz = fetched(arg('--sources'), lock.sources.source, 'sources.tar.gz'), got = sha256(tgz);
    if (got !== lock.sources.sha256) console.warn(`sources: SHA-256 ${got}, the lock says ${lock.sources.sha256} (${lock.sources.note})`);
    fs.mkdirSync(path.dirname(srcFile), { recursive: true }); fs.copyFileSync(tgz, srcFile);
    console.log(`${srcFile}: the sources at ${lock.commit}`);
  }
  const rendererFile = path.join(engines, 'src', `minecraft-renderer-${lock.renderer.version}.tar.gz`);
  if (!fs.existsSync(rendererFile)) {
    const tgz = fetched(undefined, lock.renderer.sources.source, 'renderer.tar.gz'), got = sha256(tgz);
    if (got !== lock.renderer.sources.sha256) console.warn(`renderer sources: SHA-256 ${got}, the lock says ${lock.renderer.sources.sha256} (${lock.renderer.sources.note})`);
    fs.copyFileSync(tgz, rendererFile);
    console.log(`${rendererFile}: the renderer's sources at ${lock.renderer.commit}`);
  }
} finally { fs.rmSync(scratch, { recursive: true, force: true }); }
