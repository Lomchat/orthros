#!/usr/bin/env node
// The game's block sound tables the Minecraft client plays its own block sounds from (steps, breaking, placing, mining
// hits, falls: their sound events, volume and pitch, and the block tags the game's step and fall sounds read), for each
// game version of lock.json `client.blockSounds`, read from its vanilla server (official-server.mjs: Mojang's own jar, its
// registries built by its own bootstrap) by DumpBlockSounds.java. Generated once per game version and kept in the client's
// patches (src/sounds/blockSounds.json, 26.3's and every older version's; blockSounds-26.4.json, loaded by itself on a
// 26.4 server), checked by the SHA-256 of the lock — no player's browser fetches anything, a build needs no jar.
//
//   node tools/minecraft/block-sounds.mjs --out <client tree>/src/sounds [--versions 26.3,26.4]   writes the tables, checks
//                                                                                them against the lock
//   node tools/minecraft/block-sounds.mjs --check <client tree>/src/sounds       only checks the tables against the lock
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { javaFor, officialServer } from './official-server.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2), arg = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const { versions } = JSON.parse(fs.readFileSync(path.join(here, 'lock.json'), 'utf8')).client.blockSounds;
const out = arg('--out') ?? arg('--check');
if (!out) { console.error('usage: block-sounds.mjs --out <dir> [--versions 26.3,26.4] | --check <dir>'); process.exit(2); }

for (const version of (arg('--versions') ?? Object.keys(versions).join(',')).split(',')) {
  const pin = versions[version];
  if (!pin) throw new Error(`lock.json client.blockSounds.versions has no ${version}`);
  const file = path.join(path.resolve(out), pin.file);
  if (!args.includes('--check')) {
    const { classpath, javaMajor } = officialServer(version, pin);
    // (the game writes its log in its working folder: a scratch one)
    const work = fs.mkdtempSync(path.join(fs.existsSync('/tmp/orthros-scratch') ? '/tmp/orthros-scratch' : '/tmp', 'block-sounds-'));
    try {
      execFileSync(javaFor(javaMajor), ['-Xmx1g', '-XX:ActiveProcessorCount=2', '-cp', classpath.join(':'), path.join(here, 'DumpBlockSounds.java'), file],
        { cwd: work, stdio: ['ignore', 'ignore', 'inherit'] });
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }
  const got = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  if (got !== pin.sha256) {
    console.error(`${file}: SHA-256 ${got}, lock.json client.blockSounds says ${pin.sha256} for ${version} (a new game version: update the lock and the client's patch)`);
    process.exitCode = 1;
  } else console.log(`${file}: the block sound table of ${version} (lock.json client.blockSounds)`);
}
