#!/usr/bin/env node
// Where the browser's single player (Space Squid, the client's dependency @zardoy/flying-squid, Orthros' patch of it: its
// vehicles, dist/lib/vehicles/riding.js) seats a rider, and what a fall does to one (dist/lib/fallDamage.js): each entity
// type's attachments, safe fall distance and share of the damage, read from the vanilla server of
// lock.json `client.ridingTables` by DumpRidingTables.java (Mojang's own jar, its names given back from its mappings:
// official-server.mjs namedServer) — read, never served. Generated once and kept in the dependency patch
// (dist/lib/vehicles/entityTables.json), checked by the SHA-256 of the lock: a build needs no jar.
//   node tools/minecraft/riding-tables.mjs --out <dir>     writes <dir>/entityTables.json, checks it against the lock
//   node tools/minecraft/riding-tables.mjs --check <dir>   only checks the table against the lock
//   (dir: Space Squid's dist/lib/vehicles, e.g. an editable copy of dev.sh dep-patch)
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { javaFor, namedServer } from './official-server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2), arg = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const { client } = JSON.parse(fs.readFileSync(path.join(here, 'lock.json'), 'utf8'));
const pin = client.ridingTables;
// (the same server as the redstone tables')
const source = client[pin.server];
const out = arg('--out') ?? arg('--check');
if (!out) { console.error('usage: riding-tables.mjs --out <dir> | --check <dir>'); process.exit(2); }
const file = path.join(path.resolve(out), pin.file);
if (!args.includes('--check')) {
  const { classpath } = namedServer(source.version, source);
  // (the game writes its log in its working folder: a scratch one)
  const work = fs.mkdtempSync(path.join(fs.existsSync('/tmp/orthros-scratch') ? '/tmp/orthros-scratch' : '/tmp', 'riding-tables-'));
  try {
    execFileSync(javaFor(source.javaMajor), ['-Xmx1g', '-XX:ActiveProcessorCount=2', '-cp', classpath, path.join(here, 'DumpRidingTables.java'), file], { cwd: work, stdio: ['ignore', 'ignore', 'inherit'] });
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
const got = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
if (got !== pin.sha256) {
  console.error(`${file}: SHA-256 ${got}, lock.json client.ridingTables says ${pin.sha256} for ${source.version} (a new game version: update the lock and the dependency patch)`);
  process.exitCode = 1;
} else console.log(`${file}: the riding tables of ${source.version} (lock.json client.ridingTables)`);
