#!/usr/bin/env node
// Full climate colormaps for the renderer: generated data only, never committed as assets.
// Shares the pinned entity-model client jar and its cache. No requests from a player's browser.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { pngRgb } from './png-rgb.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const digest = (algorithm, bytes) => crypto.createHash(algorithm).update(bytes).digest('hex');

/** The client jar the models are read from (lock.json client.entityModels): `jar`, else the cache's, fetched from Mojang once. */
export async function modelsClientJar(pin, cache, jar = path.join(cache, pin.version, 'client.jar')) {
  if (!fs.existsSync(jar)) {
    const response = await fetch(pin.clientJar);
    if (!response.ok) throw new Error(`client jar: HTTP ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (digest('sha1', bytes) !== pin.clientJarSha1) throw new Error('client jar SHA-1 mismatch');
    fs.mkdirSync(path.dirname(jar), { recursive: true });
    fs.writeFileSync(jar, bytes);
  }
  return jar;
}

export function extractBiomeColormaps(jar, pin) {
  const got = digest('sha1', fs.readFileSync(jar));
  if (got !== pin.clientJarSha1) throw new Error(`colormaps: client jar SHA-1 ${got}, expected ${pin.clientJarSha1}`);
  const result = {};
  for (const [key, file] of Object.entries({ grass: 'grass', foliage: 'foliage', dryFoliage: 'dry_foliage' })) {
    const png = execFileSync('unzip', ['-p', jar, `assets/minecraft/textures/colormap/${file}.png`]);
    const pixels = pngRgb(png);
    if (png.readUInt32BE(16) !== 256 || png.readUInt32BE(20) !== 256 || pixels.length !== 65536) throw new Error(`${file}: expected a 256x256 colormap`);
    const rgb = Buffer.alloc(pixels.length * 3);
    for (let i = 0; i < pixels.length; i++) {
      rgb[i * 3] = pixels[i] >>> 16;
      rgb[i * 3 + 1] = pixels[i] >>> 8;
      rgb[i * 3 + 2] = pixels[i];
    }
    result[key] = rgb.toString('base64');
  }
  return Buffer.from(JSON.stringify(result) + '\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const arg = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
  const lock = JSON.parse(fs.readFileSync(path.join(HERE, 'lock.json'), 'utf8')).client;
  const cache = path.resolve(arg('--cache') ?? '/tmp/orthros-scratch/mcbuild/cache/mc-models');
  const out = arg('--out');
  if (!out) throw new Error('usage: biome-colormaps.mjs --out <generated.json> [--jar <client.jar>] [--cache <models cache>]');
  const jar = await modelsClientJar(lock.entityModels, cache, arg('--jar') && path.resolve(arg('--jar')));
  const bytes = extractBiomeColormaps(jar, lock.entityModels);
  const sha256 = digest('sha256', bytes);
  if (sha256 !== lock.biomeColormaps.sha256) throw new Error(`colormaps SHA-256 ${sha256}, expected ${lock.biomeColormaps.sha256}`);
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, bytes);
  console.log(`biome colormaps: ${out} (${sha256})`);
}
