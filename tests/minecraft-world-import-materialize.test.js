import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import { gunzipSync, gzipSync, deflateSync, inflateSync } from 'node:zlib';
import { browserWorldMaterializationPlan, materializeBrowserWorld, WorldImportTimeout } from '../tools/minecraft/world-import-materialize.mjs';
import { refusalReason } from '../tools/minecraft/world-import.mjs';
import { offlineUuid, readNbt } from '../src/server/ports/minecraft-worlds.js';
import { readWorldOptions } from '../src/server/ports/minecraft-world-options.js';
import { FULL } from './depth.js';
import { nbt, zip } from './fixtures/minecraft-world-import.js';

const B = (v) => [1, v], SH = (v) => [2, v], I = (v) => [3, v], F = (v) => [5, v], S = (v) => [8, v], C = (v) => [10, v], list = (type, v) => [9, [type, v]];
const stack = (slot, id, count = 1, components) => ({ Slot: B(slot), id: S('minecraft:' + id), count: I(count), ...(components ? { components: C(components) } : {}) });
// One untouched flat witness (chunk 1) and one played chunk (chunk 0): the hole of the real 625-chunk export and `blocks`
// on its floor, each [x, name, properties, block entity]. The biomes as Space Squid writes them: plains from y 0 up, its
// default (badlands) under it.
function source(overrides = {}, { player: playerTags = {}, blocks = [], files = [] } = {}) {
  const player = { DataVersion: I(1343), Dimension: S('minecraft:overworld'), Pos: list(6, [0, 5, 0]), Rotation: list(5, [40, 10]), Motion: list(6, [0, 0, 0]), Health: F(20), OnGround: B(1),
    foodLevel: I(20), XpTotal: I(0), XpLevel: I(0), XpP: F(0), playerGameType: I(0), UUIDMost: [4, 1], UUIDLeast: [4, 2], Inventory: list(10, []), ...playerTags };
  const level = gzipSync(nbt({ Data: C({ Version: C({ Name: S('1.21.4') }), LevelName: S('Imported'), generatorName: S('flat'),
    RandomSeed: [4, -123], GameType: I(0), Difficulty: B(0), MapFeatures: B(1), allowCommands: B(1),
    GameRules: C({ keepInventory: S('false') }), Player: C(player), ...overrides }) }));
  const records = [], region = Buffer.alloc(8192);
  for (let x = 0; x < 2; x++) {
    const longs = Array.from({ length: 256 }, () => 0n), set = (at, value) => { longs[Math.floor(at / 16)] |= BigInt(value) << BigInt((at % 16) * 4); };
    for (let y = 0; y < 5; y++) for (let i = 0; i < 256; i++) {
      if (x === 0 && y === 4 && i === 2) continue; // a played column: do not infer a different generator from it
      set(y * 256 + i, y === 0 ? 1 : y === 4 ? 3 : 2);
    }
    const palette = ['air', 'bedrock', 'dirt', 'grass_block'].map(name => ({ Name: S('minecraft:' + name) })), entities = [];
    if (x === 0) for (const [at, name, properties = {}, entity] of blocks) {
      set(5 * 256 + at, palette.length); palette.push({ Name: S('minecraft:' + name), Properties: C(Object.fromEntries(Object.entries(properties).map(([k, v]) => [k, S(v)]))) });
      if (entity) entities.push({ id: S('minecraft:' + name), x: I(at), y: I(5), z: I(0), ...entity });
    }
    const squid = { biomes: C({ palette: list(8, ['minecraft:badlands']) }) };
    const sections = [-4, -3, -2, -1].map(y => ({ Y: B(y), block_states: C({ palette: list(10, [palette[0]]) }), ...squid }));
    sections.push({ Y: B(0), block_states: C({ palette: list(10, palette), data: [12, longs] }), biomes: C({ palette: list(8, ['minecraft:badlands', 'minecraft:plains']), data: [12, [-1n]] }) });
    const packed = deflateSync(nbt({ DataVersion: I(4189), xPos: I(x), zPos: I(0), yPos: I(-4), Status: S('full'), sections: list(10, sections), block_entities: list(10, entities) }));
    const record = Buffer.alloc(4096); record.writeUInt32BE(packed.length + 1); record[4] = 2; packed.copy(record, 5);
    region.writeUInt32BE(((2 + x) << 8) | 1, x * 4); records.push(record);
  }
  return zip([['level.dat', level], ['region/r.0.0.mca', Buffer.concat([region, ...records])], ...files]);
}

test('materialization keeps played columns, derives settings from source and binds only the authenticated destination name', () => {
  const old = '00000000-0000-3000-8000-000000000000', mine = offlineUuid('ImportDest'), stats = (n) => Buffer.from(`{"stats":${n}}`);
  const plan = browserWorldMaterializationPlan(source({ SpawnX: I(12), SpawnY: I(8), SpawnZ: I(-4) }, {
    blocks: [[2, 'chest', { facing: 'north' }, { Items: list(10, [stack(0, 'dirt', 10)]) }]],
    files: [[`playerdata/${old}.dat`, gzipSync(nbt({}))], [`stats/${old}.json`, stats(1)], [`stats/${mine}.json`, stats(2)]],
  }), 'ImportDest');
  assert.equal(plan.uuid, mine);
  assert.equal(plan.biome, 'minecraft:plains', 'the biome of the grass, not the default one under the world');
  assert.deepEqual(plan.settings, { name: 'Imported', seed: '-123', type: 'flat', gameMode: 'survival', difficulty: 'peaceful', cheats: true, structures: true, bonusChest: false });
  assert.deepEqual([plan.chunks, plan.others, plan.stats.map(([id, json]) => [id, String(json)])], [[[0, 0]], [old], [[mine, '{"stats":2}'], [old, '{"stats":1}']]], "each player's file under its name, the owner's statistics those of their name now");
  // (a page closed between level.dat's write and its player's: the player's own file stands for it)
  const mineOnly = [[`playerdata/${mine}.dat`, gzipSync(nbt({ Dimension: I(0), Pos: list(6, [1, 5, 1]), UUIDMost: [4, 7], UUIDLeast: [4, 8], XpTotal: I(9) }))]];
  assert.equal(browserWorldMaterializationPlan(source({ Player: undefined }, { files: mineOnly }), 'ImportDest').level.Player.XpTotal, 9);
  assert.throws(() => browserWorldMaterializationPlan(source({ Player: undefined }), 'ImportDest'), { code: 'source-player' });
  // (a world saved before its mode, difficulty and structures were; a name the private worlds cannot have as it is)
  const older = browserWorldMaterializationPlan(source({ GameType: undefined, Difficulty: undefined, MapFeatures: undefined, LevelName: S('Famille 👨‍👩‍👧') }, { player: { playerGameType: I(1) } }), 'ImportDest').settings;
  assert.deepEqual([older.name, older.gameMode, older.difficulty, older.structures], ['Famille 👨👩👧', 'creative', 'normal', true]);
  for (const [overrides, options, code, reason] of [
    [{ generatorName: S('default') }, {}, 'source-generator', 'terrain'], [{ GameType: I(7) }, {}, 'source-game-mode', 'settings'], [{ SpawnY: I(999) }, {}, 'source-spawn', 'settings'],
    [{}, { files: [['DIM-1/region/r.0.0.mca', Buffer.alloc(8192)]] }, 'source-dimensions', 'dimensions'], [{}, { files: [['other.txt', Buffer.from('x')]] }, 'zip-path', 'archive'],
  ]) assert.throws(() => browserWorldMaterializationPlan(source(overrides, options), 'ImportDest'), (error) => error.code === code && refusalReason(error.code) === reason);
});

// The whole conversion by the installed 26.3 server's own code: everything an ordinary survival player has, as the game
// reads it. Two JVM runs of ~10 s: at full depth only (make test-full), where the server
// (or $ORTHROS_MC_SERVER_DIR) and its Java are installed.
const serverDir = process.env.ORTHROS_MC_SERVER_DIR ?? new URL('../data/engines/minecraft-server-26.3', import.meta.url).pathname, java = '/usr/lib/jvm/java-25-openjdk-amd64/bin/java';
const installed = existsSync(`${serverDir}/release.json`) && existsSync(java);
test('the 26.3 server reads all a survival player had in the browser world, and a refusal names what stands in the way', { skip: !FULL || !installed }, async () => {
  const base = '/tmp/orthros-scratch/world-import-materialize-unit'; await fs.mkdir(base, { recursive: true });
  const dir = await fs.mkdtemp(base + '/jvm-'), read = async (file) => readNbt(gunzipSync(await fs.readFile(`${dir}/world/${file}`)));
  const options = { player: 'ImportDest', java, serverDir, release: JSON.parse(readFileSync(`${serverDir}/release.json`)) };
  const worn = (slot, id, damage) => ({ Slot: B(slot), id: S('minecraft:' + id), Count: B(1), tag: C({ Damage: I(damage) }) }); // (as Space Squid saved a player's stacks until r16)
  try {
    await materializeBrowserWorld(source({ LevelName: S('Monde 🎮') }, {
      player: { Dimension: I(0), XpTotal: I(1400), SpawnX: I(3), SpawnY: I(5), SpawnZ: I(3), SpawnDimension: S('minecraft:overworld'),
        active_effects: list(10, [{ id: S('minecraft:speed'), amplifier: B(1), duration: I(900), ambient: B(0), show_particles: B(1), show_icon: B(1) }]),
        EnderItems: list(10, [stack(4, 'diamond', 12)]),
        Inventory: list(10, [worn(0, 'stone_pickaxe', 1), worn(103, 'iron_helmet', 12), stack(-106, 'shield'), stack(1, 'chain', 5),
          stack(2, 'diamond_sword', 1, { 'minecraft:enchantments': C({ levels: C({ 'minecraft:sharpness': I(5) }) }), 'minecraft:custom_name': S('{"text":"Épée 🎮"}') })]) },
      blocks: [[3, 'chain', { axis: 'y', waterlogged: 'false' }], [5, 'oak_sign', { rotation: '0', waterlogged: 'false' }],
        [7, 'furnace', { facing: 'north', lit: 'true' }, { Items: list(10, [stack(0, 'raw_iron', 3), stack(2, 'iron_ingot', 10)]), BurnTime: SH(1234), CookTime: SH(50), CookTimeTotal: SH(200), flyingsquidXp: F(7) }],
        [9, 'white_shulker_box', { facing: 'up' }, { Items: list(10, [stack(26, 'stone_pickaxe', 1, { 'minecraft:damage': I(9) })]) }]],
    }), dir + '/world', options);
    const p = await read(`players/data/${offlineUuid('ImportDest')}.dat`);
    assert.deepEqual([p.equipment.head.components, p.equipment.offhand.id, p.Inventory.map((s) => [s.Slot, s.id, s.count])],
      [{ 'minecraft:damage': 12 }, 'minecraft:shield', [[0, 'minecraft:stone_pickaxe', 1], [1, 'minecraft:iron_chain', 5], [2, 'minecraft:diamond_sword', 1]]]);
    assert.deepEqual([p.Inventory[0].components, p.Inventory[2].components['minecraft:enchantments']], [{ 'minecraft:damage': 1 }, { 'minecraft:sharpness': 5 }]);
    assert.deepEqual([p.XpLevel, Math.round(p.XpP * 112), p.XpTotal], [30, 5, 1400], 'the level and the bar of its points');
    assert.deepEqual([p.respawn.pos, p.active_effects[0].id, p.EnderItems[0].count, p.Dimension], [[3, 5, 3], 'minecraft:speed', 12, 'minecraft:overworld']);
    assert.match(JSON.stringify(await read('data/minecraft/world_gen_settings.dat'), (k, v) => typeof v === 'bigint' ? String(v) : v), /"biome":"minecraft:plains"/);
    const region = await fs.readFile(`${dir}/world/dimensions/minecraft/overworld/region/r.0.0.mca`), at = (region.readUInt32BE(0) >>> 8) * 4096;
    const [furnace, box] = readNbt(inflateSync(region.subarray(at + 5, at + 4 + region.readUInt32BE(at)))).block_entities;
    assert.deepEqual([furnace.lit_time_remaining, furnace.cooking_time_spent, Object.values(furnace.RecipesUsed), box.id, box.Items[0].components], [1234, 50, [10], 'minecraft:shulker_box', { 'minecraft:damage': 9 }]);
    await fs.rm(dir + '/world', { recursive: true });
    await assert.rejects(materializeBrowserWorld(source({}, { blocks: [[2, 'barrel', { facing: 'up', open: 'false' }, { Items: list(10, [stack(0, 'snowball', 17)]) }]] }), dir + '/world', options), { code: 'source-item', detail: 'minecraft:snowball x17' });
    await assert.rejects(fs.stat(dir + '/world'), { code: 'ENOENT' });
    // (a superflat world with its own settings — every one made since r18 —: its new land goes on as it was made)
    const flat = { layers: [{ block: 'minecraft:bedrock', height: 1 }, { block: 'minecraft:sandstone', height: 300 }], biome: 'minecraft:desert', features: true, lakes: false, structure_overrides: ['minecraft:villages'] };
    await materializeBrowserWorld(source({ BonusChest: B(1), generatorOptions: C({ layers: list(10, flat.layers.map((l) => ({ block: S(l.block), height: I(l.height) }))), biome: S(flat.biome), features: B(1), lakes: B(0), structure_overrides: list(8, flat.structure_overrides) }) }), dir + '/world', options);
    const made = readWorldOptions(dir + '/world');
    assert.deepEqual([made.flat, made.bonusChest, made.gameRules.keep_inventory], [flat, true, 0]);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('abort, an existing destination and a machine too slow cannot destroy pre-existing world data', async () => {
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
    await fs.writeFile(fakeJava, '#!/bin/sh\nexec sleep 20\n');
    await assert.rejects(materializeBrowserWorld(source(), dir + '/absent', { ...options, deadlineMs: 200 }), WorldImportTimeout); // (told as such, not as a storage error)
    await assert.rejects(fs.stat(dir + '/absent'), { code: 'ENOENT' });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
