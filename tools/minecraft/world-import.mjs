// Validate the current Space Squid 1.21.4 export: its Overworld, Nether and End. Offline inspection and staging keep the
// original archive and all source files. The private-world manager uses the same validation before materializing a copy.
import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { crc32, gunzipSync, inflateSync, inflateRawSync, gzipSync, deflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { readNbt, decodeModifiedUtf8 } from '../../src/server/ports/minecraft-worlds.js';
import { WORLD_IMPORT_ZIP_MAX } from '../../src/server/ports/minecraft-world-upload.js';

// (a Space Squid chunk is 38 KB of NBT in a superflat world, 150-190 KB elsewhere: the total holds `chunks` of them. They
// are decoded one at a time)
export const IMPORT_LIMITS = Object.freeze({ zipBytes: WORLD_IMPORT_ZIP_MAX, expandedBytes: 192 * 1024 * 1024,
  fileBytes: 32 * 1024 * 1024, entries: 4096, nbtBytes: 2 * 1024 * 1024, totalNbtBytes: 2048 * 1024 * 1024, chunks: 10_240 });
const SOURCE_VERSION = '1.21.4', SOURCE_DATA_VERSION = 4189;
/** What world-import-blocks.mjs says: the server the copies are made for (`target`), the blocks and the biomes a browser world showed as another (`shown`, `newerBiomes`) or had not (`laterBiomes`). */
export const BLOCKS = JSON.parse(readFileSync(new URL('./world-import-blocks.json', import.meta.url), 'utf8'));
/** Whether `release` (a server's release.json) is the one these tools copy browser worlds for. */
export const importsInto = (release) => release?.version === BLOCKS.target.version && release.dataVersion === BLOCKS.target.dataVersion;
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
export class WorldImportError extends Error {
  constructor(code, detail = '') { super(`world import: ${code}${detail ? ` (${detail})` : ''}`); this.code = code; this.detail = String(detail); }
}
const REASONS = { size: ['zip-size', 'zip-expanded', 'region-nbt-limit', 'region-chunk-limit', 'region-output-size'],
  version: ['source-version', 'source-target-version'], terrain: ['source-generator', 'source-custom-generation', 'source-flat-layout'],
  dimensions: ['source-dimension', 'source-dimensions', 'source-extra-worlds'], entities: ['source-entities'],
  item: ['source-item'], block: ['source-block-state', 'source-block-entity'], lost: ['source-lost-section'], player: ['source-player', 'source-player-name', 'source-player-extraction'],
  settings: ['source-rules', 'source-settings', 'source-spawn', 'source-game-mode'] };
/** What a refusal's code means for the player — the client has a text for each (worldImportRefusal.ts) —; anything else is
 * an archive that is damaged or not one of this client's (`archive`). */
export const refusalReason = (code) => Object.keys(REASONS).find((reason) => REASONS[reason].includes(code)) ?? 'archive';
const refuse = (code, detail) => { throw new WorldImportError(code, detail); };
const need = (condition, code, detail) => { if (!condition) refuse(code, detail); };
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const worldFile = new RegExp(`^(level\\.dat(_old)?|icon\\.png|session\\.lock|(DIM-1/|DIM1/)?(region|entities)/r\\.-?\\d+\\.-?\\d+\\.mca|playerdata/${uuid}\\.dat|stats/${uuid}\\.json)$`);
// (Space Squid's own: the portals it lit — the game finds them by their blocks —, the End's fight, the warps of /warp)
const auxiliaryFile = new RegExp(`^(flyingsquid-(worlds|portals|end)\\.json|playerdata/${uuid}\\.json|Warp files/[^/]+\\.yml)$`);
// The exporter creates the dimensions' folders even before visiting them. Older ZIPs duplicate the prefix. A world made
// with /mv create (dimensions/flyingsquid/) is none of the game's.
const worldDir = /^((region|entities|playerdata|stats|Warp files)\/|dimensions\/(.*\/)?)$/, extraWorldFile = /^dimensions\/.*[^/]$/;
const dimensionDir = /^(DIM-1\/(?:DIM-1\/)?|DIM1\/(?:DIM1\/)?)((region|entities)\/)?$/;
/** The dimensions of a save of the game before 26.1, by the folder of their chunks. */
export const DIMENSIONS = Object.freeze({ '': 'overworld', 'DIM-1/': 'the_nether', 'DIM1/': 'the_end' });
const DIMENSION_NUMBERS = { 0: 'overworld', '-1': 'the_nether', 1: 'the_end' };
/** The world types Space Squid's noise generator and superflat make, by level.dat's generatorName (the game's own before 1.16). */
const TERRAINS = { flat: 'flat', superflat: 'flat', default: 'normal', normal: 'normal', noise: 'normal', largeBiomes: 'large_biomes', large_biomes: 'large_biomes', amplified: 'amplified', buffet: 'single_biome_surface' };

/** ZIP32 only, STORE or DEFLATE, no descriptors/encryption/links/duplicates/hidden local records. JSZip's current
 * export uses these forms. Reject unknown paths and dimensions rather than guessing how to repair a damaged export. */
export function readBrowserWorldZip(input) {
  need(Buffer.isBuffer(input) && input.length >= 22 && input.length <= IMPORT_LIMITS.zipBytes, 'zip-size');
  const zip = Buffer.from(input); // callers cannot change the bytes during later asynchronous staging
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65535); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50 && i + 22 + zip.readUInt16LE(i + 20) === zip.length) { end = i; break; }
  }
  need(end >= 0, 'zip-end');
  const entries = zip.readUInt16LE(end + 10), size = zip.readUInt32LE(end + 12), offset = zip.readUInt32LE(end + 16);
  need(zip.readUInt16LE(end + 4) === 0 && zip.readUInt16LE(end + 6) === 0 && zip.readUInt16LE(end + 8) === entries, 'zip-disks');
  need(entries > 0 && entries < 65535 && entries <= IMPORT_LIMITS.entries && offset + size === end, 'zip-directory');
  let at = offset, expanded = 0;
  const files = new Map(), names = new Set(), ranges = [], directories = [];
  for (let i = 0; i < entries; i++) {
    need(at + 46 <= end && zip.readUInt32LE(at) === 0x02014b50, 'zip-entry');
    const flags = zip.readUInt16LE(at + 8), method = zip.readUInt16LE(at + 10), sum = zip.readUInt32LE(at + 16);
    const compressed = zip.readUInt32LE(at + 20), length = zip.readUInt32LE(at + 24);
    const n = zip.readUInt16LE(at + 28), extra = zip.readUInt16LE(at + 30), comment = zip.readUInt16LE(at + 32);
    const external = zip.readUInt32LE(at + 38), local = zip.readUInt32LE(at + 42), mode = external >>> 16;
    need(n > 0 && n <= 200 && at + 46 + n + extra + comment <= end, 'zip-name');
    need(extra === 0 && zip.readUInt16LE(at + 6) <= 20, 'zip-extra-or-version');
    const rawName = zip.subarray(at + 46, at + 46 + n), name = rawName.toString('utf8');
    need(Buffer.from(name).equals(rawName) && /^[\x20-\x7e]+$/.test(name) && !name.includes('\\'), 'zip-name');
    need(!extraWorldFile.test(name), 'source-dimensions', name);
    need((worldFile.test(name) || auxiliaryFile.test(name) || worldDir.test(name) || dimensionDir.test(name)) && !names.has(name), 'zip-path', name);
    need((mode & 0xf000) === 0 || (mode & 0xf000) === (name.endsWith('/') ? 0x4000 : 0x8000), 'zip-link', name);
    need(zip.readUInt16LE(at + 34) === 0 && (flags & ~0x800) === 0 && (method === 0 || method === 8), 'zip-method', name);
    need(compressed !== 0xffffffff && length <= IMPORT_LIMITS.fileBytes && (expanded += length) <= IMPORT_LIMITS.expandedBytes, 'zip-expanded');
    need(local + 30 <= offset && zip.readUInt32LE(local) === 0x04034b50, 'zip-local');
    const ln = zip.readUInt16LE(local + 26), lx = zip.readUInt16LE(local + 28), start = local + 30 + ln + lx;
    need(lx === 0 && zip.readUInt16LE(local + 4) <= 20, 'zip-extra-or-version');
    need(start + compressed <= offset && zip.subarray(local + 30, local + 30 + ln).equals(rawName) &&
      zip.readUInt16LE(local + 6) === flags && zip.readUInt16LE(local + 8) === method &&
      zip.readUInt32LE(local + 14) === sum && zip.readUInt32LE(local + 18) === compressed && zip.readUInt32LE(local + 22) === length, 'zip-local-mismatch');
    const packed = zip.subarray(start, start + compressed);
    let data;
    try { data = method === 0 ? Buffer.from(packed) : inflateRawSync(packed, { maxOutputLength: Math.max(1, length), info: true }); }
    catch { refuse('zip-deflate', name); }
    if (method === 8) { need(data.engine.bytesWritten === compressed, 'zip-deflate-trailing'); data = data.buffer; }
    need(data.length === length && crc32(data) === sum, 'zip-crc', name);
    if (name.endsWith('/')) { need(length === 0, 'zip-directory-data'); directories.push(name); }
    else files.set(name, data);
    names.add(name); ranges.push([local, start + compressed]);
    at += 46 + n + extra + comment;
  }
  need(at === end, 'zip-directory-size');
  ranges.sort((a, b) => a[0] - b[0]);
  let next = 0;
  for (const [start, stop] of ranges) { need(start === next, 'zip-overlap-or-gap'); next = stop; }
  need(next === offset && files.has('level.dat'), 'zip-level');
  return { zip, files, directories };
}

/** Validate NBT before the existing shared value reader sees it: bounded nodes/depth/counts, unique names, exact end.
 * Retain the embedded player's raw compound, so extracting it changes neither inventory tag types nor stack data.
 * `foreign`: the strings Java cannot read as they are written; `surplus`: a chunk's sections whose blocks are packed in
 * more longs than the game reads, the last ones empty (javaNbt). */
function nbtDocument(buf) {
  need(buf.length > 3 && buf.length <= IMPORT_LIMITS.nbtBytes, 'nbt-size');
  let at = 0, nodes = 0, playerPayload;
  const foreign = [], surplus = [];
  let blocks = {}; // (of the section being read: its palette's size, its packed array)
  const take = (n) => { need(Number.isSafeInteger(n) && n >= 0 && at + n <= buf.length, 'nbt-truncated'); const from = at; at += n; return from; };
  const byte = () => buf.readUInt8(take(1));
  const count = () => { const n = buf.readInt32BE(take(4)); need(n >= 0 && n <= IMPORT_LIMITS.nbtBytes, 'nbt-count'); return n; };
  const text = () => {
    const n = buf.readUInt16BE(take(2)), from = take(n);
    for (let i = from; i < at; i++) if (buf[i] === 0 || buf[i] >= 0xf0) { foreign.push([from, at]); break; }
    return decodeModifiedUtf8(buf, from, at);
  };
  const payload = (type, depth, where) => {
    need(depth <= 64 && ++nodes <= 200_000, 'nbt-complexity');
    if (type >= 1 && type <= 6) { take([0, 1, 2, 4, 8, 4, 8][type]); return; }
    if (type === 7 || type === 11 || type === 12) {
      const n = count();
      if (where === 'sections[].block_states.data' && type === 12) blocks.data = [at, n];
      take(n * (type === 7 ? 1 : type === 11 ? 4 : 8)); return;
    }
    if (type === 8) { text(); return; }
    if (type === 9) {
      const child = byte(), n = count();
      need(child <= 12 && n <= 200_000 && (child !== 0 || n === 0), 'nbt-list');
      if (where === 'sections[].block_states.palette') blocks.palette = n;
      for (let i = 0; i < n; i++) payload(child, depth + 1, where && `${where}[]`);
      return;
    }
    need(type === 10, 'nbt-type');
    const start = at, names = new Set();
    if (where === 'sections[].block_states') blocks = {};
    for (let child = byte(); child !== 0; child = byte()) {
      const name = text();
      need(!names.has(name) && !['__proto__', 'constructor', 'prototype'].includes(name), 'nbt-duplicate-or-unsafe-name');
      names.add(name); payload(child, depth + 1, where ? `${where}.${name}` : name);
    }
    if (where === 'Data.Player') playerPayload = buf.subarray(start, at);
    if (where === 'sections[].block_states' && blocks.data && blocks.palette > 1) {
      const [from, n] = blocks.data, kept = Math.ceil(4096 / Math.floor(64 / Math.max(4, Math.ceil(Math.log2(blocks.palette)))));
      if (n > kept && buf.subarray(from + kept * 8, from + n * 8).every((b) => b === 0)) surplus.push([from, kept, n]);
    }
  };
  need(byte() === 10, 'nbt-root'); text(); payload(10, 0, '');
  need(at === buf.length, 'nbt-trailing', `${at}/${buf.length}`);
  return { value: readNbt(buf), playerPayload, foreign, surplus };
}
/** The same document as the game reads it (untouched, the same buffer, when it is already):
 * - its strings as Java writes them: prismarine-nbt writes UTF-8, the game reads its "modified UTF-8" (DataInput.readUTF: a
 *   character above U+FFFF as its two surrogates, U+0000 in two bytes) — one emoji in a name and it reads nothing of the document;
 * - a section's blocks in as many longs as their palette asks: prismarine-chunk writes one too many (or a few) once the
 *   palette of a section read from a file has grown past 32 blocks (4096 values of 5 bits fill 341 longs and a third, it
 *   counted the whole last one's), and the game refuses the chunk for it. */
export function javaNbt(buf, { foreign, surplus } = nbtDocument(buf)) {
  if (!foreign.length && !surplus.length) return buf;
  const edits = []; // ([from, to, the bytes in their place])
  for (const [start, end] of foreign) {
    const units = [...decodeModifiedUtf8(buf, start, end)].flatMap((c) => c === '\0' ? [Buffer.from([0xc0, 0x80])] : c.length === 1 ? [Buffer.from(c)]
      : [0, 1].map((i) => { const u = c.charCodeAt(i); return Buffer.from([0xe0 | u >> 12, 0x80 | u >> 6 & 63, 0x80 | u & 63]); }));
    const bytes = Buffer.concat(units), length = Buffer.alloc(2);
    need(bytes.length <= 65535, 'nbt-size');
    length.writeUInt16BE(bytes.length);
    edits.push([start - 2, end, Buffer.concat([length, bytes])]);
  }
  for (const [from, kept, n] of surplus) {
    const count = Buffer.alloc(4); count.writeInt32BE(kept);
    edits.push([from - 4, from, count], [from + kept * 8, from + n * 8, Buffer.alloc(0)]);
  }
  const parts = []; let from = 0;
  for (const [start, end, bytes] of edits.sort((a, b) => a[0] - b[0])) { parts.push(buf.subarray(from, start), bytes); from = end; }
  return Buffer.concat([...parts, buf.subarray(from)]);
}
const decompress = (compressed, kind) => {
  try { return (kind === 'gzip' ? gunzipSync : inflateSync)(compressed, { maxOutputLength: IMPORT_LIMITS.nbtBytes }); }
  catch { refuse('nbt-compression'); }
};

const nbtName = (name) => { const b = Buffer.from(name), n = Buffer.alloc(2); n.writeUInt16BE(b.length); return Buffer.concat([n, b]); };
const emptyList = (name) => Buffer.concat([Buffer.from([9]), nbtName(name), Buffer.alloc(5)]);
// prismarine-provider-anvil's current 1.18 writer calls nbt.bool(false), an unsupported type in this NBT encoder.
// It writes a zero type byte (= compound END), then the name, no payload, and these exact three empty lists.
const brokenLightTail = Buffer.concat([nbtName('isLightOn'), emptyList('block_ticks'), emptyList('PostProcessing'), emptyList('fluid_ticks'), Buffer.from([0])]);

/** Repair only the observed writer defect, never arbitrary trailing NBT. The complete prefix must independently
 * parse as a root compound; the entire suffix must match the writer's three empty lists. No block data is changed. */
export function repairBrowserChunkNbt(raw) {
  try { nbtDocument(raw); return { data: raw, repaired: false }; }
  catch (error) {
    if (!(error instanceof WorldImportError) || error.code !== 'nbt-trailing') throw error;
    const end = raw.length - brokenLightTail.length;
    need(end > 0 && raw[end - 1] === 0 && raw.subarray(end).equals(brokenLightTail), 'chunk-unknown-trailing');
    nbtDocument(raw.subarray(0, end));
    const name = nbtName('isLightOn');
    const fixed = Buffer.concat([raw.subarray(0, end - 1), Buffer.from([1]), name, Buffer.from([0]), raw.subarray(end + name.length)]);
    nbtDocument(fixed);
    return { data: fixed, repaired: true };
  }
}

/** Inspect a region and produce an optional separate repair. Original records remain in source/; palette and block-entity bytes are untouched.
 * `kind`: 'region' (the blocks' chunks) or 'entities' (their creatures, dropped stacks…: EntityStorage's { DataVersion, Position, Entities }). */
export function inspectBrowserRegion(buf, regionX, regionZ, budget = { chunks: 0, nbtBytes: 0 }, kind = 'region') {
  need(buf.length >= 8192 && buf.length % 4096 === 0 && buf.length <= IMPORT_LIMITS.fileBytes, 'region-size');
  const used = new Uint8Array(buf.length / 4096); used[0] = used[1] = 1;
  const chunks = [], records = [];
  let outputSector = 2, changed = false;
  const header = Buffer.from(buf.subarray(0, 8192));
  for (let slot = 0; slot < 1024; slot++) {
    const loc = buf.readUInt32BE(slot * 4), sector = loc >>> 8, sectors = loc & 255;
    if (loc === 0) continue;
    need(sector >= 2 && sectors > 0 && sector + sectors <= used.length, 'region-sector');
    for (let s = sector; s < sector + sectors; s++) { need(!used[s], 'region-overlap'); used[s] = 1; }
    const start = sector * 4096, length = buf.readUInt32BE(start);
    need(length > 1 && length <= sectors * 4096 - 4 && buf[start + 4] === 2, 'region-compression');
    need(kind !== 'region' || ++budget.chunks <= IMPORT_LIMITS.chunks, 'region-chunk-limit');
    const raw = decompress(buf.subarray(start + 5, start + 4 + length), 'zlib');
    need((budget.nbtBytes += raw.length) <= IMPORT_LIMITS.totalNbtBytes, 'region-nbt-limit');
    const normalized = kind === 'region' ? repairBrowserChunkNbt(raw) : { data: raw, repaired: false };
    const read = nbtDocument(normalized.data), { value: chunk } = read, data = javaNbt(normalized.data, read);
    const x = regionX * 32 + slot % 32, z = regionZ * 32 + Math.floor(slot / 32);
    need(chunk.DataVersion === SOURCE_DATA_VERSION, 'source-version', chunk.DataVersion);
    if (kind === 'region') {
      need(chunk.xPos === x && chunk.zPos === z, 'region-position');
      need((chunk.Status === 'full' || chunk.Status === 'minecraft:full') && Array.isArray(chunk.sections) && Array.isArray(chunk.block_entities), 'region-format');
      chunks.push({ x, z, dataVersion: chunk.DataVersion, sections: chunk.sections.length, blockEntities: chunk.block_entities.length,
        sourceNbtSha256: sha256(raw), nbtSha256: sha256(data), repairedLightTag: normalized.repaired });
    } else {
      need(Array.isArray(chunk.Position) && chunk.Position[0] === x && chunk.Position[1] === z, 'region-position');
      need(Array.isArray(chunk.Entities), 'region-format');
      chunks.push({ x, z, entities: chunk.Entities.length });
    }
    changed ||= data !== raw;
    const packed = data !== raw ? deflateSync(data) : buf.subarray(start + 5, start + 4 + length);
    const sectorsNeeded = Math.ceil((packed.length + 5) / 4096);
    need(sectorsNeeded <= 255 && outputSector + sectorsNeeded <= 0xffffff, 'region-output-size');
    const record = Buffer.alloc(sectorsNeeded * 4096);
    record.writeUInt32BE(packed.length + 1); record[4] = 2; packed.copy(record, 5);
    header.writeUInt32BE((outputSector * 256) + sectorsNeeded, slot * 4);
    outputSector += sectorsNeeded;
    need(outputSector * 4096 <= IMPORT_LIMITS.fileBytes, 'region-output-size');
    records.push(record);
  }
  return { chunks, data: changed ? Buffer.concat([header, ...records]) : buf };
}

const blockOrBiome = (id) => typeof id === 'string' && /^minecraft:[a-z0-9_]{1,64}$/.test(id);
/** The world type and what its generatorOptions say (the game's form before 1.16): a Single Biome world's biome ("buffet"),
 * a customised superflat one's settings — the game's FlatLevelGeneratorSettings —, its layers [height, block] from the
 * bottom up. Without them a superflat world is Space Squid's own (world-import-materialize.mjs flatLayers). */
function terrainOf(level) {
  const terrain = Object.hasOwn(TERRAINS, level.generatorName) ? TERRAINS[level.generatorName] : undefined;
  need(terrain, 'source-generator', level.generatorName);
  need(!level.WorldGenSettings, 'source-custom-generation');
  const options = level.generatorOptions;
  if (terrain === 'flat' && Array.isArray(options?.layers)) { // (no layer at all: a world of air, which the game makes too)
    const { layers, biome = 'minecraft:plains', features = 0, lakes = 0, structure_overrides: structures } = options;
    need(layers.length <= 512 && layers.every((l) => blockOrBiome(l?.block) && Number.isInteger(l.height) && l.height >= 0) && layers.reduce((n, l) => n + l.height, 0) <= 4064 && blockOrBiome(biome), 'source-custom-generation', 'layers');
    need(structures === undefined || (Array.isArray(structures) && structures.length <= 64 && structures.every((s) => typeof s === 'string' && /^#?[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(s))), 'source-custom-generation', 'structures');
    return { terrain, flat: { layers: layers.filter((l) => l.height).map((l) => [l.height, l.block]), biome, features: !!features, lakes: !!lakes, structures } };
  }
  if (terrain !== 'single_biome_surface') return { terrain };
  const biome = options?.biome_source?.options?.biomes?.[0] ?? 'minecraft:plains';
  need(blockOrBiome(biome), 'source-custom-generation', biome);
  return { terrain, biome };
}

/** The dimension a player of Space Squid's is in ('overworld', 'the_nether', 'the_end'), or undefined: a number in its first save, a name since. */
export const playerDimension = (player) => DIMENSION_NUMBERS[player.Dimension] ?? Object.values(DIMENSIONS).find((id) => player.Dimension === `minecraft:${id}`);

/** What Space Squid saves, checked: a 1.21.4 world of any of its types, its three dimensions, versioned complete Anvil chunks.
 * A source-player.dat is a lossless extraction, NOT a vanilla-ready converted player. No UUID/slot/type is guessed.
 * `playerId`: the UUID of who copies it, whose own file stands for a level.dat without its player. */
export function inspectBrowserWorldZip(input, playerId) {
  const { zip, files, directories } = readBrowserWorldZip(input);
  const levelRaw = decompress(files.get('level.dat'), 'gzip');
  const { value: level, playerPayload } = nbtDocument(levelRaw), data = level.Data;
  need(data && data.Version?.Name === SOURCE_VERSION &&
    (data.DataVersion === undefined || data.DataVersion === SOURCE_DATA_VERSION), 'source-version', data?.Version?.Name);
  need(typeof data.RandomSeed === 'bigint', 'source-generator', data.generatorName);
  const { terrain, biome, flat } = terrainOf(data);
  // (Space Squid writes level.dat, then its player in it: a page closed in between leaves the player in playerdata/ alone)
  let playerNbt;
  if (!data.Player) {
    const saved = [...files.keys()].filter((name) => /^playerdata\/.*\.dat$/.test(name));
    const own = saved.find((name) => name === `playerdata/${playerId}.dat`) ?? (saved.length === 1 ? saved[0] : undefined);
    need(own, 'source-player', 'level.dat');
    playerNbt = decompress(files.get(own), 'gzip'); data.Player = nbtDocument(playerNbt).value;
  }
  need(data.Player && Array.isArray(data.Player.Pos) && data.Player.Pos.length === 3 &&
    data.Player.Pos.every(Number.isFinite), 'source-player');
  need(playerDimension(data.Player), 'source-dimension', data.Player.Dimension);
  const budget = { chunks: 0, nbtBytes: levelRaw.length }, regions = [], convertedRegions = new Map();
  for (const [name, content] of files) {
    const m = /^((?:DIM-1\/|DIM1\/)?(region|entities)\/)r\.(-?\d+)\.(-?\d+)\.mca$/.exec(name);
    if (m) {
      const [x, z] = m.slice(3).map(Number);
      need(Number.isSafeInteger(x) && Number.isSafeInteger(z) && Math.abs(x) <= 58594 && Math.abs(z) <= 58594, 'region-name');
      need(name === `${m[1]}r.${x}.${z}.mca`, 'region-name');
      // (a file opened and never written, as a page closed at once leaves one: no chunk in it)
      const converted = content.length ? inspectBrowserRegion(content, x, z, budget, m[2]) : { chunks: [], data: content };
      convertedRegions.set(name, converted.data);
      regions.push({ name, sha256: sha256(content), convertedSha256: sha256(converted.data), chunks: converted.chunks });
    } else if (name.endsWith('.dat') || name === 'level.dat_old') {
      const raw = decompress(content, 'gzip');
      need((budget.nbtBytes += raw.length) <= IMPORT_LIMITS.totalNbtBytes, 'region-nbt-limit');
      nbtDocument(raw);
    }
    else if (name.endsWith('.json')) {
      let json;
      try { json = JSON.parse(content.toString('utf8')); } catch { refuse('source-json'); }
      if (name === 'flyingsquid-worlds.json') need(Array.isArray(json) && json.length === 0, 'source-extra-worlds');
    }
  }
  // (a world left untouched: the client leaves such land out of a large archive, the game makes it again)
  need(budget.chunks > 0 || terrain !== 'flat' || flat, 'source-no-chunks');
  playerNbt ??= Buffer.concat([Buffer.from([10, 0, 0]), playerPayload]);
  need(JSON.stringify(nbtDocument(playerNbt).value, (_, v) => typeof v === 'bigint' ? String(v) : v) ===
    JSON.stringify(data.Player, (_, v) => typeof v === 'bigint' ? String(v) : v), 'source-player-extraction');
  return { zip, files, directories, convertedRegions, level: data, playerNbt, terrain, biome, flat, report: {
    status: 'validated-source-only', playable: false, sourceVersion: SOURCE_VERSION, dataVersion: SOURCE_DATA_VERSION, sourceGenerator: data.generatorName,
    zipSha256: sha256(zip), bytes: zip.length, expandedBytes: [...files.values()].reduce((n, b) => n + b.length, 0),
    files: [...files].map(([name, b]) => ({ name, bytes: b.length, sha256: sha256(b) })), regions,
    player: { position: data.Player.Pos, inventoryEntries: data.Player.Inventory?.length ?? 0 },
    requiredBeforeActivation: [`materialize it with the ${BLOCKS.target.version} server: file and player fixers, terrain generated with the changed blocks`,
      'publish the complete copy through the private-world manager under its owner and quota'],
  } };
}

/** Explicit offline staging only: exclusive NEW directory, mode 0700, original ZIP + byte-identical source + raw
 * embedded player. No orthros-world.json or world/ is made, so the existing manager cannot discover/start it. */
export async function stageBrowserWorldSource(input, destination) {
  const checked = inspectBrowserWorldZip(input); // finish validation before the first write
  await fs.mkdir(destination, { mode: 0o700 }); // no recursive creation or overwrite of existing data
  try {
    await fs.writeFile(path.join(destination, 'original.zip'), checked.zip, { flag: 'wx', mode: 0o600 });
    await fs.mkdir(path.join(destination, 'source'), { mode: 0o700 });
    for (const dir of checked.directories) await fs.mkdir(path.join(destination, 'source', dir), { recursive: true, mode: 0o700 });
    for (const [name, bytes] of checked.files) {
      const target = path.join(destination, 'source', name);
      await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      await fs.writeFile(target, bytes, { flag: 'wx', mode: 0o600 });
    }
    for (const [name, bytes] of checked.convertedRegions) {
      const target = path.join(destination, 'converted-regions', name);
      await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      await fs.writeFile(target, bytes, { flag: 'wx', mode: 0o600 });
    }
    await fs.writeFile(path.join(destination, 'source-player.dat'), gzipSync(checked.playerNbt), { flag: 'wx', mode: 0o600 });
    await fs.writeFile(path.join(destination, 'REVIEW_REQUIRED.json'), JSON.stringify(checked.report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    return checked.report;
  } catch (error) {
    // Our exclusive new staging directory only; the input and every other world remain untouched.
    await fs.rm(destination, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [archive, flag, destination] = process.argv.slice(2);
  try {
    need(archive && (!flag || (flag === '--stage' && destination)) && process.argv.length <= 5, 'usage', 'world-import.mjs archive.zip [--stage NEW-directory]');
    need((await fs.stat(archive)).size <= IMPORT_LIMITS.zipBytes, 'zip-size');
    const input = await fs.readFile(archive);
    const report = destination ? await stageBrowserWorldSource(input, destination) : inspectBrowserWorldZip(input).report;
    console.log(JSON.stringify(report, null, 2));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
