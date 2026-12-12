#!/usr/bin/env node
// Check the browser client's prismarine-chunk decoder from a prepared source tree.
// node tools/minecraft/check-chunks-26.4.mjs <web client tree>
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';

const client = process.argv[2];
if (!client) throw new Error('Provide the prepared web client tree');
const requireClient = createRequire(path.resolve(client, 'package.json'));
const chunkOf = requireClient('prismarine-chunk');
const minecraftData = requireClient('minecraft-data');

for (const version of ['26.3', '26.4']) {
  const perBlock = version === '26.4';
  const Chunk = chunkOf(version);
  const block = minecraftData(version).blocksByName.stone.defaultState;
  const options = { minY: -64, worldHeight: 32 };
  const column = new Chunk(options);
  const single = value => Buffer.from([0, value]);
  const bits = perBlock ? 4 : 1;
  const palette = Buffer.from([bits, ...(perBlock ? [9, 0, 1, 2, 3, 4, 5, 6, 7, 8] : [2, 0, 1])]);
  const biomeData = Buffer.alloc(perBlock ? 2048 : 8);
  // In 26.4 x=1 and x=2 are distinct; in 26.3 x=0 through x=3 occupy the first quart.
  biomeData[7] = perBlock ? 0x80 : 1;
  if (perBlock) biomeData[6] = 0x01;
  const vanillaBiomeSections = Buffer.concat([palette, biomeData, single(2)]);
  // Two sections: air, then stone. A palette reader that under-consumes biome data misaligns the second section.
  const air = Buffer.from([0, 0, 0, 0]); // block count and fluid count; the block palette follows
  const stone = Buffer.from([0x10, 0, 0, 0]);
  column.load(Buffer.concat([air, single(0), palette, biomeData, stone, single(block), single(2)]));
  assert.equal(column.getBlockStateId({ x: 0, y: -48, z: 0 }), block, `${version} second section`);
  assert.equal(column.getBiome({ x: 1, y: -64, z: 0 }), perBlock ? 8 : 1);
  assert.equal(column.getBiome({ x: 2, y: -64, z: 0 }), 1);
  assert.equal(column.getBiome({ x: 3, y: -64, z: 0 }), perBlock ? 0 : 1);
  const updated = new Chunk(options);
  updated.loadBiomes(vanillaBiomeSections);
  assert.equal(updated.getBiome({ x: 1, y: -64, z: 0 }), perBlock ? 8 : 1);
  assert.deepEqual(updated.dumpBiomes(), vanillaBiomeSections);
  const restored = Chunk.fromJson(column.toJson());
  assert.equal(restored.getBiome({ x: 1, y: -64, z: 0 }), perBlock ? 8 : 1);
  console.log(`${version}: mixed biome palette, next chunk section, biome update, serialized coordinates`);
}
