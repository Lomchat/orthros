#!/usr/bin/env node
// Installs the Minecraft ports' web client (docs/browser-ports.md, "Minecraft ports") from tools/minecraft/lock.json:
// the release's self-host archive, checked by its SHA-256, its built client (dist/) as data/engines/<id>/app/ with
// Orthros' textual patches applied (lock.json `patches`: tools/minecraft/patches.json — each a regular expression and
// the number of matches it must have), a brotli copy beside each file that compresses (brotli-copies.mjs: scripts, game
// data, fonts…; the server sends it to browsers that take it: the client is ~12 MB of scripts), release.json, and the
// pinned sources as data/engines/src/<id>.tar.gz. Nothing is run from the archives: they are read with bsdtar into a
// new, empty folder.
// Or a client built here from its sources (tools/minecraft/build.sh: --dist <its dist/> --id <release id>
// --patches-dir <its source patches>): installed the same way, release.json naming the source patches and their
// digests; the textual patches of patches.json are for the upstream archive only. A build without its sound map
// (dist/sounds.js) is refused: the client would play no sound. Its map names the sound pack (lock.json sounds: the
// game's sound files, served by Orthros), installed here beside the release when it is not yet (tools/minecraft/sounds.mjs
// install), and named in release.json.
// The renderer's pinned sources (lock.json renderer: its worker build scripts, for a build that patches it) are kept
// beside the client's, as data/engines/src/minecraft-renderer-<version>.tar.gz. Both archives (given, or downloaded) are
// put in place before the release: a release in place always has them (a second run stops at "installed already").
// So is the client's minecraft-data with the newer versions (lock.json minecraftData: made here from an open pull
// request's data, build.sh gives it, --minecraft-data): data/engines/src/<its file>, where lib.sh takes it for the next builds.
// The game's texts in other languages than its English (lock.json `languages`: Mojang's lang files, with ViaBackwards'
// English texts of newer keys mapped back — lang.mjs) go in as app/lang/<locale>.json, listed in its config.json: the
// servers' ViaBackwards jar given (--viabackwards-jar; build.sh gives it when it is on this machine), downloads kept in
// --lang-cache (default lang.mjs LANG_CACHE) by their digests.
// Mojang's files the client reads and does not carry (lock.json vanillaAssets: the bitmap fonts of text components —
// minecraft:alt, the enchanting table's galactic alphabet, and minecraft:illageralt —, the End Poem and the credits, the
// title screen's splash texts and edition logo, the game's pack icon — pack.png, at the jar's root) are taken from the game's official client jar into app/vanilla-assets/
// (their paths under assets/), each checked by its SHA-256 (vanilla-assets.mjs): from the pinned jar (downloaded from
// Mojang, checked by its SHA-1), or from --client-jar (any client jar holding the same files, or a file the lock lists
// the digest of for it: 26.3's credits and splashes). So is the title screen's panorama (lock.json panorama: its six faces, objects of the
// version's asset index, each checked by its SHA-1, kept in --lang-cache), as WebP (panorama.mjs), and the game's default
// font (lock.json fonts: its sheets and definitions from the same jar, GNU Unifont from the asset index), made into
// TrueType fonts in app/fonts/ (fonts.mjs), and the game's built-in resource packs (lock.json builtInPacks: Programmer
// Art and High Contrast, asset index objects, each checked by its SHA-1) in app/vanilla-assets/resourcepacks/
// (builtin-packs.mjs).
// Players' browsers get them from this server only.
//
//   node tools/minecraft/install-engine.mjs [--engines-dir <dir>] [--archive <self-host.zip>] [--sources <tar.gz>]
//     [--renderer-sources <tar.gz>] [--viabackwards-jar <jar>] [--lang-cache <dir>]
//   node tools/minecraft/install-engine.mjs --dist <dir> --id <release id> [--patches-dir <dir>] [--engines-dir <dir>]
//     [--sources <tar.gz>] [--renderer-sources <tar.gz>] [--minecraft-data <tgz>] [--viabackwards-jar <jar>] [--lang-cache <dir>]
//     [--client-jar <client.jar>]                          (build.sh gives the archives and the jars it has)
//
// An installed release is left as it is (its id is new for a new release).
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCopies } from './brotli-copies.mjs';
import { install as installSounds } from './sounds.mjs';
import { installLanguages, LANG_CACHE } from './lang.mjs';
import { extractVanillaAssets } from './vanilla-assets.mjs';
import { installPanorama } from './panorama.mjs';
import { installFonts } from './fonts.mjs';
import { installBuiltInPacks } from './builtin-packs.mjs';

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
const sha1 = (file) => crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex');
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
  // (a build of ours: Mojang's text assets from a client jar, each file checked; the upstream build does not read them)
  const assets = lock.vanillaAssets;
  let fonts = null;
  if (built) {
    const jar = fetched(arg('--client-jar'), assets.jar.source, 'client.jar');
    if (!arg('--client-jar') && sha1(jar) !== assets.jar.sha1) throw new Error(`${jar}: SHA-1 ${sha1(jar)}, the lock says ${assets.jar.sha1}`);
    extractVanillaAssets(jar, app, assets.files, scratch);
    // (the game's font as TrueType in app/fonts/: its sheets from the same jar, Unifont from the asset index — fonts.mjs)
    if (lock.fonts) fonts = installFonts(app, { pin: lock.fonts, jar, cache: arg('--lang-cache') ?? LANG_CACHE });
  }
  // (a build of ours: the title screen's panorama, WebP faces in app/vanilla-assets/ — panorama.mjs)
  const panorama = built && lock.panorama ? installPanorama(app, { pin: lock.panorama, cache: arg('--lang-cache') ?? LANG_CACHE }) : null;
  // (a build of ours: the game's built-in resource packs in app/vanilla-assets/resourcepacks/ — builtin-packs.mjs)
  const builtInPacks = built && lock.builtInPacks ? installBuiltInPacks(app, { pin: lock.builtInPacks, cache: arg('--lang-cache') ?? LANG_CACHE }) : null;
  // (every file of the built client a plain file inside it: no link out)
  const files = [];
  const walk = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) walk(p); else if (e.isFile()) files.push(p); else throw new Error(`${p}: not a plain file`); } };
  walk(app);
  if (!files.includes(path.join(app, 'index.html'))) throw new Error('the archive has no dist/index.html');
  if (!files.includes(path.join(app, 'sounds.js'))) throw new Error('no sounds.js (the sound map) in the client: it would play no sound');
  const soundsMap = sha256(path.join(app, 'sounds.js'));
  // (a build of ours: its map plays the sound pack's files, served from this engines folder — installed now if it is not)
  if (built && !fs.readFileSync(path.join(app, 'sounds.js'), 'utf8').includes(`"sounds/${lock.sounds.id}/"`)) throw new Error(`sounds.js is not the sound map of ${lock.sounds.id} (tools/minecraft/sounds.mjs map)`);
  if (built) await installSounds(engines);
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
  // (the game's texts in other languages: app/lang/, before the brotli copies)
  const languages = lock.languages ? installLanguages(app, { langLock: lock.languages, viaBackwardsJar: arg('--viabackwards-jar'), cache: arg('--lang-cache') ?? LANG_CACHE }) : null;
  for (const f of languages?.files ?? []) if (!files.includes(f)) files.push(f);
  const { raw, br } = await brotliCopies(files);
  // (a build of ours: the source patches it was made with, each with its digest)
  const sourcePatches = built && arg('--patches-dir') ? fs.readdirSync(arg('--patches-dir')).filter((f) => f.endsWith('.patch')).sort().map((f) => ({ file: f, sha256: sha256(path.join(arg('--patches-dir'), f)) })) : undefined;
  const release = { id, upstream: lock.upstream, tag: lock.tag, commit: lock.commit, license: lock.license, ...(built ? { builtFromSources: true, sourcePatches, vanillaAssets: { version: assets.version, files: assets.files } } : { artifact: lock.artifact, patches: applied }), soundsMap: { sha256: soundsMap }, ...(built ? { sounds: lock.sounds.id } : {}), ...(languages ? { languages: languages.release } : {}), ...(panorama ? { panorama: panorama.release } : {}), ...(fonts ? { fonts: fonts.release } : {}), ...(builtInPacks ? { builtInPacks: builtInPacks.release } : {}), installed: new Date().toISOString() };
  // (the pinned sources, for reference and the licence, and the renderer's: data/engines/src/ — in place first)
  const archives = [
    { file: `minecraft-web-client-${lock.tag.replace(/^v/, '')}.tar.gz`, given: arg('--sources'), pin: lock.sources, what: `the sources at ${lock.commit}` },
    { file: `minecraft-renderer-${lock.renderer.version}.tar.gz`, given: arg('--renderer-sources'), pin: lock.renderer.sources, what: `the renderer's sources at ${lock.renderer.commit}` },
    // (no address to download it from: only when given)
    ...(built && arg('--minecraft-data') ? [{ file: lock.minecraftData.output.file, given: arg('--minecraft-data'), pin: { sha256: lock.minecraftData.output.sha256, note: 'tools/minecraft/minecraft-data.mjs build' }, what: `the client's minecraft-data ${lock.minecraftData.output.version}` }] : []),
  ].filter((a) => !fs.existsSync(path.join(engines, 'src', a.file)));
  for (const a of archives) {
    a.tgz = fetched(a.given, a.pin.source, a.file);
    const got = sha256(a.tgz);
    if (got !== a.pin.sha256) console.warn(`${a.file}: SHA-256 ${got}, the lock says ${a.pin.sha256} (${a.pin.note})`);
  }
  for (const a of archives) {
    const to = path.join(engines, 'src', a.file);
    fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(a.tgz, `${to}.part`); fs.renameSync(`${to}.part`, to);
    console.log(`${to}: ${a.what}`);
  }
  // (the release: release.json and app/ — the built client —, staged, then copied into place)
  const staged = path.join(scratch, id); fs.mkdirSync(staged);
  fs.writeFileSync(path.join(staged, 'release.json'), JSON.stringify(release, null, 2) + '\n');
  fs.renameSync(app, path.join(staged, 'app'));
  fs.mkdirSync(engines, { recursive: true });
  // (under another name until whole: a copy cut short is never taken for an installed release)
  fs.rmSync(`${dest}.part`, { recursive: true, force: true });
  execFileSync('cp', ['-a', staged, `${dest}.part`]);
  fs.renameSync(`${dest}.part`, dest);
  console.log(`${dest}: ${files.length} files; brotli copies ${(raw / 1e6).toFixed(1)} MB → ${(br / 1e6).toFixed(1)} MB`);
} finally { fs.rmSync(scratch, { recursive: true, force: true }); }
