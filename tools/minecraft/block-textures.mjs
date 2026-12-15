#!/usr/bin/env node
// The block textures the client's assets package has smaller than the game: its atlas holds every one at 16 x 16, where the
// game's shelves, dried ghasts' tentacles and shelf mushrooms are 32 x 32 and its straw beds 64 x 64 (its flowing water and
// lava too, whose 32 x 32 frames the package has beside its atlas). Taken from the client jar the entity models are read
// from (lock.json client.entityModels) into a folder the client's bundler copies to the release's textures/block/; the
// renderer fetches them once a world has shown (minecraft-renderer lib/blockEntityTextures.ts). Each is checked by its
// SHA-256 (client.blockTextures.files); none is in Git. No requests from a player's browser but to Orthros.
//   node tools/minecraft/block-textures.mjs --out <folder> [--jar <client.jar>] [--cache <models cache>]
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { modelsClientJar } from './biome-colormaps.mjs';

const args = process.argv.slice(2), arg = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const out = arg('--out');
if (!out) { console.error('usage: block-textures.mjs --out <folder> [--jar <client.jar>] [--cache <models cache>]'); process.exit(2); }
const lock = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'lock.json'), 'utf8')).client;
const jar = await modelsClientJar(lock.entityModels, path.resolve(arg('--cache') ?? '/tmp/orthros-scratch/mcbuild/cache/mc-models'), arg('--jar'));
fs.mkdirSync(out, { recursive: true });
for (const [name, want] of Object.entries(lock.blockTextures.files)) {
  const png = execFileSync('unzip', ['-p', jar, `assets/minecraft/textures/block/${name}.png`]);
  const got = crypto.createHash('sha256').update(png).digest('hex');
  if (got !== want) throw new Error(`${name}.png: SHA-256 ${got}, lock.json client.blockTextures says ${want}`);
  fs.writeFileSync(path.join(out, `${name}.png`), png);
}
console.log(`block textures: ${Object.keys(lock.blockTextures.files).length} in ${out}`);
