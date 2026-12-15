#!/usr/bin/env node
// What a piston does to each block (moves it, breaks it, only pushes it, leaves it), which the Minecraft client resolves
// the blocks a piston's event moves with, as the game's client does (its src/pistonStructure.ts): read from the vanilla
// server of lock.json `client.pushReactions` (official-server.mjs: Mojang's own jar, its registries built by its own
// bootstrap; lock.json `client.blockSounds` pins that version's jar) by DumpPushReactions.java. Generated once per game
// version and kept in the client's patches (src/pistonPushReactions.json), checked by the SHA-256 of the lock — no
// player's browser fetches anything, a build needs no jar.
//
//   node tools/minecraft/push-reactions.mjs --out <client tree>/src     writes the table, checks it against the lock
//   node tools/minecraft/push-reactions.mjs --check <client tree>/src   only checks the table against the lock
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { javaFor, officialServer } from './official-server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2), arg = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const { client } = JSON.parse(fs.readFileSync(path.join(here, 'lock.json'), 'utf8'));
const { version, file: name, sha256 } = client.pushReactions;
const out = arg('--out') ?? arg('--check');
if (!out) { console.error('usage: push-reactions.mjs --out <dir> | --check <dir>'); process.exit(2); }
const file = path.join(path.resolve(out), name);

if (!args.includes('--check')) {
  const { classpath, javaMajor } = officialServer(version, client.blockSounds.versions[version]);
  // (the game writes its log in its working folder: a scratch one)
  const work = fs.mkdtempSync(path.join(fs.existsSync('/tmp/orthros-scratch') ? '/tmp/orthros-scratch' : '/tmp', 'push-reactions-'));
  try {
    execFileSync(javaFor(javaMajor), ['-Xmx1g', '-XX:ActiveProcessorCount=2', '-cp', classpath.join(':'), path.join(here, 'DumpPushReactions.java'), file],
      { cwd: work, stdio: ['ignore', 'ignore', 'inherit'] });
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
const got = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
if (got !== sha256) {
  console.error(`${file}: SHA-256 ${got}, lock.json client.pushReactions says ${sha256} for ${version} (a new game version: update the lock and the client's patch)`);
  process.exitCode = 1;
} else console.log(`${file}: the push reactions of ${version} (lock.json client.pushReactions)`);
