#!/usr/bin/env node
// Mojang's files a build of ours reads and does not carry (lock.json client.vanillaAssets: the bitmap fonts of text
// components; the End Poem, its closing words and the credits of the win screen; the game's own pack icon, pack.png at the
// jar's root — a key starting with / —), taken from the game's client jar into a release's app/vanilla-assets/<path under
// assets/, or at the jar's root>, each checked by its SHA-256 — the lock gives one digest, or the
// list of the jars' own when the file differs between the client jars accepted (the credits of 26.1 and 26.3).
// install-engine.mjs does it for every release built from source; dev.sh serve for its dev release, from the client jar
// the builds cached (optional there: without it the client goes without these files). Read with bsdtar into a new,
// empty folder; players' browsers get the files from Orthros' server only.
//   node tools/minecraft/vanilla-assets.mjs --jar <client.jar> --app <the release's app folder>
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** A lock's file in the jar: under assets/, or at the jar's root when it starts with / (the game's own pack.png). */
const inJar = (f) => (f.startsWith('/') ? f.slice(1) : `assets/${f}`);

/** The lock's vanilla assets of `jar` written into `app`/vanilla-assets/ (new files), each checked; `scratch`: a folder of ours. */
export function extractVanillaAssets(jar, app, files, scratch) {
  const fromJar = fs.mkdtempSync(path.join(scratch, 'jar-'));
  execFileSync('bsdtar', ['-xf', jar, '-C', fromJar, ...Object.keys(files).map(inJar)], { stdio: 'inherit' });
  for (const [f, want] of Object.entries(files)) {
    const from = path.join(fromJar, inJar(f)), to = path.join(app, 'vanilla-assets', f.replace(/^\//, ''));
    const got = fs.lstatSync(from).isFile() ? sha256(from) : 'not a file';
    if (![want].flat().includes(got)) throw new Error(`${jar}: ${inJar(f)} is not the lock's (SHA-256 ${got})`);
    fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), arg = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
  if (!arg('--jar') || !arg('--app')) { console.error('usage: vanilla-assets.mjs --jar <client.jar> --app <app folder>'); process.exit(2); }
  const lock = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'lock.json'), 'utf8')).client;
  const scratch = fs.mkdtempSync(path.join(fs.existsSync('/tmp/orthros-scratch') ? '/tmp/orthros-scratch' : os.tmpdir(), 'minecraft-vanilla-assets-'));
  try {
    extractVanillaAssets(path.resolve(arg('--jar')), path.resolve(arg('--app')), lock.vanillaAssets.files, scratch);
    console.log(`vanilla assets: ${Object.keys(lock.vanillaAssets.files).length} files in ${path.resolve(arg('--app'))}/vanilla-assets`);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}
