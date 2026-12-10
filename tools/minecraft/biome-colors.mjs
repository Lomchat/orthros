#!/usr/bin/env node
// The biome colour table of the Minecraft ports' web client (docs/browser-ports.md, "Minecraft ports"): the module
// src/mesher-shared/biomeColorTable.ts of Orthros' patch of its renderer (minecraft-renderer), which colours grass,
// leaves, leaf litter and water by biome as vanilla does. Generated once from Mojang's files of the client's version,
// read here and never fetched by a player's browser:
//   - the colormaps grass.png, foliage.png and dry_foliage.png (assets/minecraft/textures/colormap/ of the client jar):
//     vanilla takes a colour from them by a biome's temperature and downfall (net.minecraft.world.level.
//     ColorMapColorUtil.get: column (int)((1 - t) * 255), row (int)((1 - t * d) * 255), t and d clamped floats);
//   - every biome's temperature, downfall and colour effects (data/minecraft/worldgen/biome/*.json): water_color,
//     grass_color, foliage_color, dry_foliage_color, grass_color_modifier (none, dark_forest, swamp).
// The client speaks 26.1 (its jar gives the colormaps and its biomes); the shared server runs a newer release whose
// extra biomes reach the client in the server's registry, so its server jar is read as well (--biomes-jar): their
// climates are in the table, and the client takes their colour effects from the registry.
//   node tools/minecraft/biome-colors.mjs --jar <26.1 client.jar> [--biomes-jar <server jar>]... [--out <file>]
// The jars are checked against tools/minecraft/lock.json (client.biomeColors.from: SHA-1 as Mojang's version
// manifests give them; a bundler server jar's inner jar by its own SHA-1), and the output's SHA-256 printed for it.
// Only `unzip` and Node are used; nothing from the jars is run.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const all = (k) => args.flatMap((a, i) => (a === k ? [args[i + 1]] : []));
const jar = all('--jar')[0], extra = all('--biomes-jar'), out = all('--out')[0];
if (!jar) { console.error('usage: biome-colors.mjs --jar <client.jar> [--biomes-jar <server.jar>]... [--out <file>]'); process.exit(2); }
const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools/minecraft/lock.json'), 'utf8')).client.biomeColors;
const sha = (algo, buf) => crypto.createHash(algo).update(buf).digest('hex');
const known = new Set((lock?.from ?? []).map((f) => f.sha1));
for (const f of [jar, ...extra]) {
  const s = sha('sha1', fs.readFileSync(f));
  if (!known.has(s)) { console.error(`${f}: SHA-1 ${s} is not one of lock.json client.biomeColors.from`); process.exit(1); }
}

const list = (zip) => execFileSync('unzip', ['-Z1', zip], { maxBuffer: 1 << 28 }).toString().split('\n').filter(Boolean);
const read = (zip, entry) => execFileSync('unzip', ['-p', zip, entry], { maxBuffer: 1 << 28 });

/** An 8-bit, non-interlaced RGB(A) PNG's pixels as 0xRRGGBB. */
function png(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let off = 8, w = 0, h = 0, type = 0; const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off), kind = buf.toString('latin1', off + 4, off + 8), data = buf.subarray(off + 8, off + 8 + len);
    if (kind === 'IHDR') {
      w = data.readUInt32BE(0); h = data.readUInt32BE(4); type = data[9];
      if (data[8] !== 8 || data[12] !== 0 || (type !== 2 && type !== 6)) throw new Error('unsupported PNG');
    } else if (kind === 'IDAT') idat.push(data);
    off += 12 + len;
  }
  const bpp = type === 6 ? 4 : 3, stride = w * bpp, raw = zlib.inflateSync(Buffer.concat(idat)), px = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), row = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[row + x - bpp] : 0, b = y ? px[row - stride + x] : 0, c = x >= bpp && y ? px[row - stride + x - bpp] : 0;
      let v = src[x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      px[row + x] = v & 0xff;
    }
  }
  const pixels = new Int32Array(w * h);
  for (let i = 0; i < w * h; i++) pixels[i] = (px[i * bpp] << 16) | (px[i * bpp + 1] << 8) | px[i * bpp + 2];
  return pixels;
}

const colormap = (name) => png(read(jar, `assets/minecraft/textures/colormap/${name}.png`));
const maps = { grass: colormap('grass'), foliage: colormap('foliage'), dry: colormap('dry_foliage') };
const f32 = Math.fround, clamp01 = (v) => f32(Math.min(1, Math.max(0, f32(v))));
/** ColorMapColorUtil.get with Biome's clamped float temperature and downfall (the fallbacks are vanilla's). */
function fromMap(pixels, t, d, fallback) {
  const temperature = clamp01(t), downfall = clamp01(d) * temperature;
  const k = (Math.trunc((1 - downfall) * 255) << 8) | Math.trunc((1 - temperature) * 255);
  return k >= pixels.length ? fallback : pixels[k];
}
const color = (v) => (v === undefined ? -1 : typeof v === 'number' ? v & 0xffffff : parseInt(String(v).replace('#', ''), 16));
const MODIFIERS = { none: 0, dark_forest: 1, swamp: 2 };

const biomes = new Map(), climates = new Map();
for (const zip of [jar, ...extra]) {
  for (const entry of list(zip)) {
    const m = /^data\/minecraft\/worldgen\/biome\/([a-z0-9_]+)\.json$/.exec(entry);
    if (!m || biomes.has(m[1])) continue;
    const b = JSON.parse(read(zip, entry).toString('utf8')), e = b.effects ?? {};
    const modifier = MODIFIERS[e.grass_color_modifier ?? 'none'];
    if (modifier === undefined) throw new Error(`${m[1]}: grass_color_modifier ${e.grass_color_modifier}`);
    biomes.set(m[1], [b.temperature, b.downfall, color(e.water_color ?? 0x3f76e4), color(e.grass_color), color(e.foliage_color), color(e.dry_foliage_color), modifier]);
    const key = `${f32(b.temperature)},${f32(b.downfall)}`;
    if (!climates.has(key)) {
      climates.set(key, [b.temperature, b.downfall,
        fromMap(maps.grass, b.temperature, b.downfall, 0xff00ff), fromMap(maps.foliage, b.temperature, b.downfall, 0x48b518),
        fromMap(maps.dry, b.temperature, b.downfall, 0x5c3c32)]);
    }
  }
}
if (!biomes.has('plains')) throw new Error('no biome read from the jars');

const hex = (v) => (v < 0 ? '-1' : `0x${v.toString(16).padStart(6, '0')}`);
const names = [...biomes.keys()].sort();
const text = `// Generated by Orthros' tools/minecraft/biome-colors.mjs from Mojang's files (do not edit): the colormaps and
// biomes of Minecraft ${lock.version} (client jar), and the biomes of ${(lock.from ?? []).filter((f) => f.role === 'biomes').map((f) => f.version).join(', ') || 'no other release'}.
// ${names.length} biomes, ${climates.size} climates.

/**
 * Each vanilla biome by name: [temperature, downfall, water colour, grass colour, foliage colour, dry foliage colour,
 * grass colour modifier] — the colours are the biome's own effects, -1 where it has none (the colormaps' then, by its
 * climate: CLIMATE_COLORS); the modifier is 0 none, 1 dark_forest, 2 swamp.
 */
export const VANILLA_BIOMES: Readonly<Record<string, readonly number[]>> = {
${names.map((n) => { const [t, d, ...c] = biomes.get(n); return `  ${n}: [${t}, ${d}, ${c.slice(0, 4).map(hex).join(', ')}, ${c[4]}]`; }).join(',\n')}
}

/** The colormaps' colours of every climate a vanilla biome has: [temperature, downfall, grass, foliage, dry foliage]. */
export const CLIMATE_COLORS: ReadonlyArray<readonly number[]> = [
${[...climates.values()].map(([t, d, ...c]) => `  [${t}, ${d}, ${c.map(hex).join(', ')}]`).join(',\n')}
]
`;
if (out) fs.writeFileSync(out, text); else process.stdout.write(text);
console.error(`biome colours: ${names.length} biomes, ${climates.size} climates; output SHA-256 ${sha('sha256', Buffer.from(text))}`);
