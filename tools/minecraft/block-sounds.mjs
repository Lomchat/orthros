#!/usr/bin/env node
// The game's block sound table the Minecraft client plays its own block sounds from (steps, breaking, placing, mining
// hits, falls: their sound events, volume and pitch, and the block tags the game's step and fall sounds read), read
// from the vanilla server of its version (tools/minecraft/lock.json `server` or `server.earlier`, installed by
// install-server.mjs [--version <v>]: Mojang's own jar,
// its registries built by its own bootstrap) by DumpBlockSounds.java. Generated once per game version and kept in the
// client's patch (src-patches/0028-gameplay-sounds.patch: src/sounds/blockSounds.json), checked by the SHA-256 of lock.json
// `client.blockSounds` — no player's browser fetches anything, a build needs no jar.
//
//   node tools/minecraft/block-sounds.mjs --out <file> [--engines-dir <dir>]   writes the table, checks it against the lock
//   node tools/minecraft/block-sounds.mjs --check <file>                         only checks a table against the lock
//
// Needs Java 25 or newer (ORTHROS_JAVA, else /usr/lib/jvm/java-25-openjdk-amd64/bin/java, else java).
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '../..');
const args = process.argv.slice(2), arg = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const lock = JSON.parse(fs.readFileSync(path.join(here, 'lock.json'), 'utf8'));
const want = lock.client.blockSounds;
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function java() {
  if (process.env.ORTHROS_JAVA) return process.env.ORTHROS_JAVA;
  const jdk25 = '/usr/lib/jvm/java-25-openjdk-amd64/bin/java';
  return fs.existsSync(jdk25) ? jdk25 : 'java';
}

function check(file) {
  const got = sha256(file);
  if (got !== want.sha256) {
    console.error(`${file}: SHA-256 ${got}, lock.json client.blockSounds says ${want.sha256} (a new game version: update the lock and the client's patch)`);
    process.exit(1);
  }
  console.log(`${file}: the block sound table of ${want.version} (lock.json client.blockSounds)`);
}

if (arg('--check')) {
  check(path.resolve(arg('--check')));
} else {
  const out = path.resolve(arg('--out') ?? '');
  if (!arg('--out')) { console.error('usage: block-sounds.mjs --out <file> [--engines-dir <dir>] | --check <file>'); process.exit(2); }
  const pin = [lock.server, ...(lock.server.earlier ?? [])].find((s) => s.version === want.version);
  if (!pin) throw new Error(`lock.json: no server of ${want.version}, the table's version (server, server.earlier)`);
  // (a worktree has no data/: the live one's, read only)
  let engines = arg('--engines-dir') ?? path.join(ROOT, 'data/engines');
  if (!arg('--engines-dir') && !fs.existsSync(path.join(engines, pin.id))) engines = '/srv/orthros/data/engines';
  const server = path.join(engines, pin.id);
  const release = JSON.parse(fs.readFileSync(path.join(server, 'release.json'), 'utf8'));
  // (the game writes its log in its working folder: a scratch one)
  const work = fs.mkdtempSync(path.join(fs.existsSync('/tmp/orthros-scratch') ? '/tmp/orthros-scratch' : '/tmp', 'block-sounds-'));
  try {
    execFileSync(java(), ['-Xmx1g', '-cp', release.classpath.map((p) => path.join(server, p)).join(':'),
      path.join(here, 'DumpBlockSounds.java'), out], { cwd: work, stdio: ['ignore', 'ignore', 'inherit'] });
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
  check(out);
}
