import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { gzipSync, deflateSync, inflateSync, deflateRawSync, gunzipSync, crc32 } from 'node:zlib';
import { readNbt } from '../src/server/ports/minecraft-worlds.js';
import { inspectBrowserWorldZip, stageBrowserWorldSource, repairBrowserChunkNbt, WorldImportError } from '../tools/minecraft/world-import.mjs';

// Synthetic save: one placed stone section and a chest with a stack, plus an embedded player's inventory/position.
const string = (s) => { const b = Buffer.from(s), n = Buffer.alloc(2); n.writeUInt16BE(b.length); return Buffer.concat([n, b]); };
const int = (n) => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b; };
const payload = ([type, value]) => {
  if (type === 1) return Buffer.from([value & 255]);
  if (type === 3) return int(value);
  if (type === 4) { const b = Buffer.alloc(8); b.writeBigInt64BE(BigInt(value)); return b; }
  if (type === 6) { const b = Buffer.alloc(8); b.writeDoubleBE(value); return b; }
  if (type === 8) return string(value);
  if (type === 9) return Buffer.concat([Buffer.from([value[0]]), int(value[1].length), ...value[1].map(v => payload([value[0], v]))]);
  if (type === 10) return Buffer.concat([...Object.entries(value).map(([name, tag]) => Buffer.concat([Buffer.from([tag[0]]), string(name), payload(tag)])), Buffer.from([0])]);
  throw Error('fixture tag');
};
const nbt = (value) => Buffer.concat([Buffer.from([10, 0, 0]), payload([10, value])]);
const item = { id: [8, 'minecraft:stone'], Count: [1, 7], Slot: [1, 0] };
const player = { Dimension: [8, 'minecraft:overworld'], Pos: [9, [6, [1.5, 65, 2.5]]], Inventory: [9, [10, [item]]] };
const level = gzipSync(nbt({ Data: [10, { Version: [10, { Name: [8, '1.21.4'] }], generatorName: [8, 'default'], RandomSeed: [4, 123], Player: [10, player] }] }));
function region(overrides = {}) {
  const raw = nbt({ DataVersion: [3, 4189], xPos: [3, 0], zPos: [3, 0], Status: [8, 'full'],
    sections: [9, [10, [{ Y: [1, 4], block_states: [10, { palette: [9, [10, [{ Name: [8, 'minecraft:stone'] }]]] }] }]]],
    block_entities: [9, [10, [{ id: [8, 'minecraft:chest'], x: [3, 1], y: [3, 65], z: [3, 2], Items: [9, [10, [item]]] }]]], ...overrides });
  const packed = deflateSync(raw), out = Buffer.alloc(12288);
  out.writeUInt32BE((2 << 8) | 1, 0); out.writeUInt32BE(packed.length + 1, 8192); out[8196] = 2; packed.copy(out, 8197);
  return out;
}
function zip(entries, method = 0) {
  const locals = [], centrals = []; let offset = 0;
  for (const [name, data, mode = 0] of entries) {
    const n = Buffer.from(name), compressed = method === 8 ? deflateRawSync(data) : data, sum = crc32(data);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt16LE(method, 8);
    local.writeUInt32LE(sum, 14); local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10); central.writeUInt32LE(sum, 16); central.writeUInt32LE(compressed.length, 20); central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(n.length, 28); central.writeUInt32LE((mode * 65536) >>> 0, 38); central.writeUInt32LE(offset, 42);
    locals.push(local, n, compressed); centrals.push(central, n); offset += local.length + n.length + compressed.length;
  }
  const cd = Buffer.concat(centrals), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16); return Buffer.concat([...locals, cd, end]);
}
const entries = (r = region()) => [['level.dat', level], ['region/r.0.0.mca', r]];

test('offline staging preserves the ZIP, region sectors, chest and player tags, and never overwrites or registers a world', async () => {
  const input = zip(entries(), 8), original = Buffer.from(input), checked = inspectBrowserWorldZip(input);
  assert.equal(checked.report.regions[0].chunks[0].blockEntities, 1);
  assert.equal(checked.report.dataVersion, 4189);
  assert.deepEqual(readNbt(checked.playerNbt), readNbt(gunzipSync(level)).Data.Player);
  const base = '/tmp/orthros-scratch/world-import-unit'; await fs.mkdir(base, { recursive: true });
  const scratch = await fs.mkdtemp(`${base}/test-`), destination = `${scratch}/prepared`;
  try {
    const report = await stageBrowserWorldSource(input, destination);
    assert.equal(report.playable, false);
    assert.deepEqual(await fs.readFile(`${destination}/original.zip`), original);
    assert.deepEqual(await fs.readFile(`${destination}/source/region/r.0.0.mca`), region());
    assert.deepEqual(readNbt(gunzipSync(await fs.readFile(`${destination}/source-player.dat`))), readNbt(checked.playerNbt));
    await assert.rejects(fs.stat(`${destination}/world`), { code: 'ENOENT' });
    await assert.rejects(fs.stat(`${destination}/orthros-world.json`), { code: 'ENOENT' });
    await assert.rejects(stageBrowserWorldSource(input, destination), { code: 'EEXIST' });
    assert.deepEqual(input, original);
    assert.deepEqual(await fs.readFile(`${destination}/original.zip`), original);
  } finally { await fs.rm(scratch, { recursive: true, force: true }); }
});

test('hostile ZIP paths, symlinks, duplicate records, header ambiguity and forged sizes/CRC are refused', () => {
  const good = zip(entries());
  const badCrc = Buffer.from(good); badCrc[40] ^= 1;
  const badFlags = Buffer.from(good); badFlags.writeUInt16LE(1, 6);
  const huge = Buffer.from(good), cd = huge.readUInt32LE(huge.length - 6); huge.writeUInt32LE(0x7fffffff, cd + 24);
  for (const input of [zip([['../level.dat', level]]), zip([['level.dat', level, 0xa000]]), zip([...entries(), ['level.dat', level]]),
    zip([['level.dat', level], ['/region/r.0.0.mca', region()]]), zip([['level.dat', level], ['region\\r.0.0.mca', region()]]), badCrc, badFlags, huge]) {
    assert.throws(() => inspectBrowserWorldZip(input), WorldImportError);
  }
});

test('ambiguous sector ownership, wrong chunk positions or source versions are refused before staging', async () => {
  const overlap = region(); overlap.writeUInt32BE(overlap.readUInt32BE(0), 4);
  for (const r of [overlap, region({ xPos: [3, 1] }), region({ DataVersion: [3, 3700] }), Buffer.alloc(8191)]) {
    assert.throws(() => inspectBrowserWorldZip(zip(entries(r))), WorldImportError);
  }
  const broken = zip([['level.dat', gzipSync(Buffer.from([10, 0, 0, 9, 0, 1, 120, 0, 0, 0, 0, 1, 0]))], ['region/r.0.0.mca', region()]]);
  assert.throws(() => inspectBrowserWorldZip(broken), WorldImportError);
});


test('only the exact observed Squid light-tag defect is repaired, preserving block/chest bytes and all other chunks', () => {
  const valid = region();
  const length = valid.readUInt32BE(8192);
  const raw = inflateSync(valid.subarray(8197, 8192 + 4 + length));
  const emptyList = name => Buffer.concat([Buffer.from([9]), string(name), Buffer.alloc(5)]);
  const tail = Buffer.concat([string('isLightOn'), emptyList('block_ticks'), emptyList('PostProcessing'), emptyList('fluid_ticks'), Buffer.from([0])]);
  const broken = Buffer.concat([raw, tail]);
  const fixed = repairBrowserChunkNbt(broken);
  assert.equal(fixed.repaired, true);
  assert.deepEqual(fixed.data.subarray(0, raw.length - 1), raw.subarray(0, -1));
  const before = readNbt(raw), after = readNbt(fixed.data);
  assert.deepEqual(after.sections, before.sections);
  assert.deepEqual(after.block_entities, before.block_entities);
  assert.equal(after.isLightOn, 0);
  assert.deepEqual(after.block_ticks, []);
  assert.equal(repairBrowserChunkNbt(fixed.data).repaired, false);
  const damaged = Buffer.from(broken); damaged[damaged.length - 2] = 1;
  assert.throws(() => repairBrowserChunkNbt(damaged), WorldImportError);
  const packed = deflateSync(broken), badRegion = Buffer.alloc(16384);
  const second = region({ xPos: [3, 1] });
  second.copy(badRegion, 12288, 8192);
  badRegion.writeUInt32BE((3 << 8) | 1, 4);
  badRegion.writeUInt32BE(123, 4096);
  badRegion.writeUInt32BE((2 << 8) | 1); badRegion.writeUInt32BE(packed.length + 1, 8192); badRegion[8196] = 2; packed.copy(badRegion, 8197);
  const checked = inspectBrowserWorldZip(zip(entries(badRegion)));
  assert.deepEqual(checked.files.get('region/r.0.0.mca'), badRegion);
  const converted = checked.convertedRegions.get('region/r.0.0.mca');
  assert.notDeepEqual(converted, badRegion);
  assert.equal(checked.report.regions[0].chunks[0].repairedLightTag, true);
  assert.equal(checked.report.regions[0].chunks[1].repairedLightTag, false);
  assert.equal(checked.report.regions[0].chunks[1].sourceNbtSha256, checked.report.regions[0].chunks[1].nbtSha256);
  assert.equal(converted.readUInt32BE(4096), 123);
  assert.deepEqual(converted.subarray(12288), second.subarray(8192));
  const again = inspectBrowserWorldZip(zip(entries(converted)));
  assert.equal(again.report.regions[0].chunks[0].repairedLightTag, false);
});
