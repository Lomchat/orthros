#!/usr/bin/env node
// Installs the dedicated server of Minecraft: Java Edition that runs the Minecraft ports' private single-player worlds
// (docs/browser-ports.md, "Minecraft ports", tools/minecraft/worlds.mjs), from tools/minecraft/lock.json `server` — or
// one of the releases it replaced, `server.earlier`, with --version <v> (the tables read in an older server's classes):
// Mojang's server.jar of the version (downloaded from its pinned address, or --jar <file>), checked by its SHA-1 — the
// one Mojang's version manifest gives — and its SHA-256, size included. The jar is a bundle: its libraries and the
// server itself are extracted (bsdtar, into a new empty folder) as data/engines/<id>/libraries/ and versions/, each
// checked against the SHA-256 the bundle lists for it, so the worlds run them directly (a class path, the bundle's main
// class) and nothing is ever written in the release. release.json gives the class path, the main class and the Java the
// version needs. Closed source under the Minecraft EULA: never served to browsers (the Orthros server serves no file of
// it: /engines/ only for the GoldSrc, OpenMW and re3 ports' releases, /ports/minecraft/…/app/ only the client's app/).
//
//   node tools/minecraft/install-server.mjs [--version <v>] [--engines-dir <dir>] [--jar <server.jar>]
//
// An installed release is left as it is (its id names its version).
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2), arg = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const pins = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools/minecraft/lock.json'), 'utf8')).server;
const lock = arg('--version') ? [pins, ...(pins.earlier ?? [])].find((s) => s.version === arg('--version')) : pins;
if (!lock) { console.error(`lock.json server: no release ${arg('--version')} (${[pins, ...(pins.earlier ?? [])].map((s) => s.version).join(', ')})`); process.exit(2); }
const engines = path.resolve(arg('--engines-dir') ?? path.join(ROOT, 'data/engines'));
const dest = path.join(engines, lock.id);
if (fs.existsSync(dest)) { console.log(`${dest}: installed already`); process.exit(0); }

const scratch = fs.mkdtempSync(path.join(fs.existsSync('/tmp/orthros-scratch') ? '/tmp/orthros-scratch' : os.tmpdir(), 'minecraft-server-install-'));
const digest = (algo, file) => crypto.createHash(algo).update(fs.readFileSync(file)).digest('hex');
/** A list of the bundle (META-INF/<name>.list): [{ sha256, id, path }], its lines `<sha256>\t<id>\t<path>`. */
const listOf = (file) => fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => {
  const [sha256, id, rel] = line.split('\t');
  if (!/^[0-9a-f]{64}$/.test(sha256 ?? '') || !rel || rel.startsWith('/') || rel.split('/').includes('..')) throw new Error(`${path.basename(file)}: unexpected line ${JSON.stringify(line)}`);
  return { sha256, id, path: rel };
});
try {
  let jar = arg('--jar') ? path.resolve(arg('--jar')) : null;
  if (!jar) {
    jar = path.join(scratch, 'server.jar');
    execFileSync('curl', ['-sfL', '--max-time', '600', '-o', jar, lock.jar.url], { stdio: 'inherit' });
  }
  const size = fs.statSync(jar).size, sha1 = digest('sha1', jar), sha256 = digest('sha256', jar);
  if (size !== lock.jar.size || sha1 !== lock.jar.sha1 || sha256 !== lock.jar.sha256) throw new Error(`${jar}: ${size} bytes, SHA-1 ${sha1}, SHA-256 ${sha256} — the lock says ${lock.jar.size}, ${lock.jar.sha1}, ${lock.jar.sha256}`);
  // (the bundle read, nothing of it run: its lists, its main class, its class path, then its files)
  const out = path.join(scratch, 'x'); fs.mkdirSync(out);
  execFileSync('bsdtar', ['-xf', jar, '-C', out, 'META-INF', 'version.json'], { stdio: 'inherit' });
  const meta = path.join(out, 'META-INF');
  const version = JSON.parse(fs.readFileSync(path.join(out, 'version.json'), 'utf8'));
  if (version.id !== lock.version || version.protocol_version !== lock.protocol || version.world_version !== lock.dataVersion || version.java_version !== lock.javaMajor)
    throw new Error(`version.json: ${version.id}, protocol ${version.protocol_version}, data ${version.world_version}, Java ${version.java_version} — the lock says ${lock.version}, ${lock.protocol}, ${lock.dataVersion}, ${lock.javaMajor}`);
  const mainClass = fs.readFileSync(path.join(meta, 'main-class'), 'utf8').trim();
  if (!/^[A-Za-z_$][\w$.]*$/.test(mainClass)) throw new Error(`main-class: ${JSON.stringify(mainClass)}`);
  const entries = [...listOf(path.join(meta, 'libraries.list')).map((e) => ({ ...e, from: `libraries/${e.path}` })), ...listOf(path.join(meta, 'versions.list')).map((e) => ({ ...e, from: `versions/${e.path}` }))];
  // (the class path the bundle would run: its order, every member one of the files checked below)
  const classpath = fs.readFileSync(path.join(meta, 'classpath-joined'), 'utf8').trim().split(';');
  const known = new Set(entries.map((e) => e.from));
  for (const c of classpath) if (!known.has(c)) throw new Error(`classpath-joined: ${c} is not a listed file of the bundle`);
  const staged = path.join(scratch, lock.id); fs.mkdirSync(staged);
  execFileSync('bsdtar', ['-xf', jar, '-C', out, 'META-INF/libraries', 'META-INF/versions']);
  for (const e of entries) {
    const to = path.join(staged, e.from), from = path.join(meta, e.from);
    if (!fs.lstatSync(from).isFile()) throw new Error(`${e.from}: not a plain file in the bundle`);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.renameSync(from, to);
    const got = digest('sha256', to);
    if (got !== e.sha256) throw new Error(`${e.from}: SHA-256 ${got}, the bundle lists ${e.sha256}`);
  }
  // (the bundle itself kept beside its contents: the pinned artifact, as Mojang gives it)
  fs.copyFileSync(jar, path.join(staged, 'server.jar'));
  const release = {
    id: lock.id, version: lock.version, protocol: lock.protocol, dataVersion: lock.dataVersion, javaMajor: lock.javaMajor,
    license: 'Minecraft EULA (https://aka.ms/MinecraftEULA): closed source, never served to browsers',
    jar: { url: lock.jar.url, sha1, sha256, size }, mainClass, classpath,
    files: entries.map((e) => ({ path: e.from, sha256: e.sha256 })), installed: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(staged, 'release.json'), JSON.stringify(release, null, 2) + '\n');
  fs.mkdirSync(engines, { recursive: true });
  // (under another name until whole: a copy cut short is never taken for an installed release)
  fs.rmSync(`${dest}.part`, { recursive: true, force: true });
  execFileSync('cp', ['-a', staged, `${dest}.part`]);
  fs.renameSync(`${dest}.part`, dest);
  console.log(`${dest}: Minecraft ${lock.version} dedicated server, ${entries.length} files checked (${classpath.length} on its class path), Java ${lock.javaMajor}`);
} finally { fs.rmSync(scratch, { recursive: true, force: true }); }
