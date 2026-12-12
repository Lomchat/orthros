import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { gzipSync, deflateSync } from 'node:zlib';
import { browserWorldMaterializationPlan, materializeBrowserWorld } from '../tools/minecraft/world-import-materialize.mjs';
import { offlineUuid } from '../src/server/ports/minecraft-worlds.js';
import { nbt, zip } from './fixtures/minecraft-world-import.js';

// One untouched flat witness and one played chunk with the exact hole/chest case of the real 625-chunk export.
function source(overrides = {}, { oldChestCount = false, chestId = 'minecraft:dirt', chestExtra = {} } = {}) {
  const player = { Dimension: [8, 'minecraft:overworld'], Pos: [9, [6, [0, 5, 0]]], UUIDMost: [4, 1], UUIDLeast: [4, 2], Inventory: [9, [10, []]] };
  const level = gzipSync(nbt({ Data: [10, { Version: [10, { Name: [8, '1.21.4'] }], LevelName: [8, 'Imported'], generatorName: [8, 'flat'],
    RandomSeed: [4, -123], GameType: [3, 0], Difficulty: [1, 0], MapFeatures: [1, 1], allowCommands: [1, 1],
    GameRules: [10, { keepInventory: [8, 'false'] }], Player: [10, player], ...overrides }] }));
  const records = [], region = Buffer.alloc(16384);
  for (let x = 0; x < 2; x++) {
    const longs = Array.from({ length: 256 }, () => 0n);
    for (let y = 0; y < 5; y++) for (let i = 0; i < 256; i++) {
      const at = y * 256 + i, value = y === 0 ? 1 : y === 4 ? 3 : 2;
      if (x === 0 && y === 4 && i === 2) continue; // a played column: do not infer a different generator from it
      longs[Math.floor(at / 16)] |= BigInt(value) << BigInt((at % 16) * 4);
    }
    if (x === 0) longs[80] |= 4n << 8n;
    const palette = ['air', 'bedrock', 'dirt', 'grass_block', 'chest'].map(name => ({ Name: [8, 'minecraft:' + name] }));
    const sections = [-4, -3, -2, -1].map(y => ({ Y: [1, y], block_states: [10, { palette: [9, [10, [palette[0]]]] }], biomes: [10, { palette: [9, [8, ['minecraft:badlands']]] }] }));
    sections.push({ Y: [1, 0], block_states: [10, { palette: [9, [10, palette]], data: [12, longs] }], biomes: [10, { palette: [9, [8, ['minecraft:badlands']]] }] });
    const items = [{ id: [8, chestId], Slot: [1, 0], [oldChestCount ? 'Count' : 'count']: [3, 10], ...chestExtra }];
    const entities = x === 0 ? [{ id: [8, 'minecraft:chest'], x: [3, 2], y: [3, 5], z: [3, 0], Items: [9, [10, items]] }] : [];
    const raw = nbt({ DataVersion: [3, 4189], xPos: [3, x], zPos: [3, 0], Status: [8, 'full'], sections: [9, [10, sections]], block_entities: [9, [10, entities]] });
    const packed = deflateSync(raw), record = Buffer.alloc(4096);
    record.writeUInt32BE(packed.length + 1); record[4] = 2; packed.copy(record, 5);
    region.writeUInt32BE(((2 + x) << 8) | 1, x * 4); records.push(record);
  }
  records[0].copy(region, 8192); records[1].copy(region, 12288);
  return zip([['level.dat', level], ['region/r.0.0.mca', region]]);
}

test('materialization keeps played columns, derives settings from source and binds only the authenticated destination name', () => {
  const plan = browserWorldMaterializationPlan(source({ SpawnX: [3, 12], SpawnY: [3, 8], SpawnZ: [3, -4] }), 'ImportDest');
  assert.equal(plan.uuid, offlineUuid('ImportDest'));
  assert.equal(plan.biome, 'minecraft:badlands');
  assert.deepEqual(plan.settings, { name: 'Imported', seed: '-123', type: 'flat', gameMode: 'survival', difficulty: 'peaceful', cheats: true, structures: true, bonusChest: false });
  assert.deepEqual(browserWorldMaterializationPlan(source({}, { chestId: 'minecraft:snowball' }), 'ImportDest').stacks, [{ id: 'minecraft:snowball', count: 10 }]);
  for (const [overrides, options, code] of [
    [{ generatorName: [8, 'default'] }, {}, 'source-generator'], [{ GameType: [3, 3] }, {}, 'source-game-mode'],
    [{ SpawnY: [3, 999] }, {}, 'source-spawn'], [{}, { chestExtra: { components: [10, {}] } }, 'source-block-entity-item'], [{}, { oldChestCount: true }, 'source-block-entity-item'],
  ]) assert.throws(() => browserWorldMaterializationPlan(source(overrides, options), 'ImportDest'), { code });
});

test('abort and an existing destination cannot destroy pre-existing world data', async () => {
  const base = '/tmp/orthros-scratch/world-import-materialize-unit'; await fs.mkdir(base, { recursive: true });
  const dir = await fs.mkdtemp(base + '/test-'), world = dir + '/world', fakeJava = dir + '/java';
  try {
    await fs.mkdir(world); await fs.writeFile(world + '/precious', 'preserve');
    // No real JVM is needed to exercise the ownership boundary after successful helper compilation.
    await fs.writeFile(fakeJava, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    const options = { player: 'ImportDest', java: fakeJava, serverDir: dir, release: { version: '26.3', dataVersion: 5023, classpath: [] } };
    await assert.rejects(materializeBrowserWorld(source(), world, options), { code: 'EEXIST' });
    assert.equal(await fs.readFile(world + '/precious', 'utf8'), 'preserve');
    const controller = new AbortController(); controller.abort();
    await assert.rejects(materializeBrowserWorld(source(), dir + '/absent', { ...options, signal: controller.signal }), /aborted/);
    await assert.rejects(fs.stat(dir + '/absent'), { code: 'ENOENT' });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
