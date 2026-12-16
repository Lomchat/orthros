import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { gzipSync, deflateSync, inflateSync, gunzipSync } from 'node:zlib';
import { readNbt } from '../src/server/ports/minecraft-worlds.js';
import { importsInto, inspectBrowserWorldZip, stageBrowserWorldSource, repairBrowserChunkNbt, WorldImportError } from '../tools/minecraft/world-import.mjs';

import { string, nbt, region, zip, entries, level } from './fixtures/minecraft-world-import.js';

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

test('browser worlds are copied for the server lock.json pins: another one, and the button would go without a word', async () => {
  const { server } = JSON.parse(await fs.readFile(new URL('../tools/minecraft/lock.json', import.meta.url), 'utf8'));
  assert.ok(importsInto(server), 'world-import-blocks.mjs run again for lock.json `server`');
  assert.ok(!server.earlier.some(importsInto));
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

test('a section whose palette grew past 32 blocks once reloaded — one long too many, which the game refuses the chunk for — is packed as the game reads it', () => {
  const longs = Array.from({ length: 411 }, (_, i) => i === 410 ? 0n : BigInt(i) * 0x0123456789n + 1n), palette = Array.from({ length: 33 }, (_, i) => ({ Name: [8, `minecraft:b${i}🎮`] }));
  const section = (data) => ({ sections: [9, [10, [{ Y: [1, 4], block_states: [10, { data: [12, data], palette: [9, [10, palette]] }], SkyLight: [8, 'after'] }]]] });
  const read = (longs) => { const r = inspectBrowserWorldZip(zip(entries(region(section(longs))))).convertedRegions.get('region/r.0.0.mca'); return readNbt(inflateSync(r.subarray(8197, 8196 + r.readUInt32BE(8192)))); };
  const [{ block_states: { data, palette: names }, SkyLight }] = read(longs).sections;
  assert.deepEqual([data, names.length, names[32].Name, SkyLight], [longs.slice(0, 410), 33, 'minecraft:b32🎮', 'after']);
  // (longs that say something are no defect of that writer: left for the game to judge)
  assert.equal(read([...longs.slice(0, 410), 7n]).sections[0].block_states.data.length, 411);
});

test('an emoji world name reads the same in plain UTF-8 (worlds before r18) and in modified UTF-8 (the client since r18)', () => {
  const doc = (nameBytes) => Buffer.concat([Buffer.from([10, 0, 0, 8, 0, 1, 0x4e, nameBytes.length >> 8, nameBytes.length & 255]), nameBytes, Buffer.from([0])]);
  const name = 'Monde 🎮 é';
  const plain = Buffer.from(name, 'utf8');
  const modified = Buffer.concat([...name].flatMap((c) => c.length === 1 ? [Buffer.from(c)] : [0, 1].map((i) => { const u = c.charCodeAt(i); return Buffer.from([0xe0 | u >> 12, 0x80 | u >> 6 & 63, 0x80 | u & 63]); })));
  assert.equal(readNbt(doc(plain)).N, name);
  assert.equal(readNbt(doc(modified)).N, name);
});
