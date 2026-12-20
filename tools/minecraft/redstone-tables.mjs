#!/usr/bin/env node
// What the browser's single player (Space Squid, the client's dependency @zardoy/flying-squid: its redstone, from Orthros'
// dependency patch of it) needs to know of each block of its game version to run redstone as the game does: which
// states conduct redstone, what their faces hold up, which are signal sources or have a comparator output, a note
// block's instrument under them, the materials of doors, trapdoors, buttons and plates (opened by hand or not, their
// sounds, a button's time, a plate's sensitivity), each block's class and what a piston does to it (its push reaction,
// unbreakable, with a block entity). Read from the vanilla server of lock.json
// `client.redstoneTables` by DumpRedstoneTables.java (Mojang's own jar, its registries built by its own bootstrap; a
// version before 26.1 is obfuscated: its names come from Mojang's mappings, pinned beside the jar), downloaded once into
// the builds' cache (official-server.mjs) — read, never served. Generated once per game version and kept in the
// dependency patch (dist/lib/redstone/blockTables.json), checked by the SHA-256 of the lock: no player's browser fetches
// anything, a build needs no jar.
//
//   node tools/minecraft/redstone-tables.mjs --out <dir>     writes <dir>/blockTables.json, checks it against the lock
//   node tools/minecraft/redstone-tables.mjs --check <dir>   only checks the table against the lock
//   (dir: Space Squid's dist/lib/redstone, e.g. an editable copy of dev.sh dep-patch)
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SERVERS_CACHE, javaFor, officialServer } from './official-server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2), arg = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const { client } = JSON.parse(fs.readFileSync(path.join(here, 'lock.json'), 'utf8'));
const pin = client.redstoneTables;
const out = arg('--out') ?? arg('--check');
if (!out) { console.error('usage: redstone-tables.mjs --out <dir> | --check <dir>'); process.exit(2); }
const file = path.join(path.resolve(out), pin.file);
const digest = (algo, f) => crypto.createHash(algo).update(fs.readFileSync(f)).digest('hex');

if (!args.includes('--check')) {
  const { classpath, javaMajor } = officialServer(pin.version, { server: pin.server, javaMajor: pin.javaMajor });
  // (Mojang's names for the obfuscated classes: the version's server mappings, checked by their SHA-1 and size)
  const mappings = path.join(SERVERS_CACHE, pin.version, 'server.txt');
  if (!fs.existsSync(mappings) || digest('sha1', mappings) !== pin.mappings.sha1) {
    execFileSync('curl', ['-sfL', '--max-time', '300', '-o', mappings, pin.mappings.url], { stdio: 'inherit' });
  }
  const size = fs.statSync(mappings).size, sha1 = digest('sha1', mappings);
  if (size !== pin.mappings.size || sha1 !== pin.mappings.sha1) throw new Error(`${mappings}: ${size} bytes, SHA-1 ${sha1} — the lock says ${pin.mappings.size}, ${pin.mappings.sha1}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // (the game writes its log in its working folder: a scratch one)
  const work = fs.mkdtempSync(path.join(fs.existsSync('/tmp/orthros-scratch') ? '/tmp/orthros-scratch' : '/tmp', 'redstone-tables-'));
  try {
    execFileSync(javaFor(javaMajor), ['-Xmx1g', '-XX:ActiveProcessorCount=2', '-cp', classpath.join(':'), path.join(here, 'DumpRedstoneTables.java'), mappings, file],
      { cwd: work, stdio: ['ignore', 'ignore', 'inherit'] });
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
const got = digest('sha256', file);
if (got !== pin.sha256) {
  console.error(`${file}: SHA-256 ${got}, lock.json client.redstoneTables says ${pin.sha256} for ${pin.version} (a new game version: update the lock and the dependency patch)`);
  process.exitCode = 1;
} else console.log(`${file}: the redstone tables of ${pin.version} (lock.json client.redstoneTables)`);
