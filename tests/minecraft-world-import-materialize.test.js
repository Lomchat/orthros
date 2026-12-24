import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import { gunzipSync, gzipSync, deflateSync, inflateSync } from 'node:zlib';
import { browserWorldMaterializationPlan, materializeBrowserWorld, WorldImportTimeout } from '../tools/minecraft/world-import-materialize.mjs';
import { BLOCKS, refusalReason } from '../tools/minecraft/world-import.mjs';
import { offlineUuid, readNbt } from '../src/server/ports/minecraft-worlds.js';
import { readWorldOptions } from '../src/server/ports/minecraft-world-options.js';
import { FULL } from './depth.js';
import { nbt, zip } from './fixtures/minecraft-world-import.js';

const B = (v) => [1, v], SH = (v) => [2, v], I = (v) => [3, v], F = (v) => [5, v], S = (v) => [8, v], C = (v) => [10, v], list = (type, v) => [9, [type, v]];
const stack = (slot, id, count = 1, components) => ({ Slot: B(slot), id: S('minecraft:' + id), count: I(count), ...(components ? { components: C(components) } : {}) });
// One untouched flat witness (chunk 1) and one played chunk (chunk 0): the hole of the real 625-chunk export and `blocks`
// on its floor, each [x, name, properties, block entity]. The biomes as Space Squid writes them: plains from y 0 up, its
// default (badlands) under it. `worked`: half of chunk 0's ground under planks, the other half dug down to the bedrock.
function source(overrides = {}, { player: playerTags = {}, blocks = [], files = [], layer = 'dirt', worked = false } = {}) {
  const player = { DataVersion: I(1343), Dimension: S('minecraft:overworld'), Pos: list(6, [0, 5, 0]), Rotation: list(5, [40, 10]), Motion: list(6, [0, 0, 0]), Health: F(20), OnGround: B(1),
    foodLevel: I(20), XpTotal: I(0), XpLevel: I(0), XpP: F(0), playerGameType: I(0), UUIDMost: [4, 1], UUIDLeast: [4, 2], Inventory: list(10, []), ...playerTags };
  const level = gzipSync(nbt({ Data: C({ Version: C({ Name: S('1.21.4') }), LevelName: S('Imported'), generatorName: S('flat'),
    RandomSeed: [4, -123], GameType: I(0), Difficulty: B(0), MapFeatures: B(1), allowCommands: B(1),
    GameRules: C({ keepInventory: S('false') }), Player: C(player), ...overrides }) }));
  const records = [];
  for (let x = 0; x < 2; x++) {
    const longs = Array.from({ length: 256 }, () => 0n), set = (at, value) => { longs[Math.floor(at / 16)] |= BigInt(value) << BigInt((at % 16) * 4); };
    for (let y = 0; y < 5; y++) for (let i = 0; i < 256; i++) {
      if (x === 0 && y === 4 && i === 2) continue; // a played column: do not infer a different generator from it
      set(y * 256 + i, y === 0 ? 1 : worked && x === 0 ? ((i & 15) > 7 ? 0 : y === 4 ? 4 : 2) : y === 4 ? 3 : 2);
    }
    const palette = ['air', 'bedrock', layer, 'grass_block', ...(worked ? ['oak_planks'] : [])].map(name => ({ Name: S('minecraft:' + name) })), entities = [];
    if (x === 0) for (const [at, name, properties = {}, entity] of blocks) {
      set(5 * 256 + at, palette.length); palette.push({ Name: S('minecraft:' + name), Properties: C(Object.fromEntries(Object.entries(properties).map(([k, v]) => [k, S(v)]))) });
      if (entity) entities.push({ id: S('minecraft:' + name), x: I(at), y: I(5), z: I(0), ...entity });
    }
    const squid = { biomes: C({ palette: list(8, ['minecraft:badlands']) }) };
    const sections = [-4, -3, -2, -1].map(y => ({ Y: B(y), block_states: C({ palette: list(10, [palette[0]]) }), ...squid }));
    sections.push({ Y: B(0), block_states: C({ palette: list(10, palette), data: [12, longs] }), biomes: C({ palette: list(8, ['minecraft:badlands', 'minecraft:plains']), data: [12, [-1n]] }) });
    records.push({ DataVersion: I(4189), xPos: I(x), zPos: I(0), yPos: I(-4), Status: S('full'), sections: list(10, sections), block_entities: list(10, entities) });
  }
  return zip([['level.dat', level], ['region/r.0.0.mca', region(records)], ...files]);
}
/** A region file of chunks' records, at x 0, 1... of z 0 (`slots`: x + z * 32 of each). */
function region(chunks, slots = chunks.map((_, x) => x)) {
  const header = Buffer.alloc(8192);
  return Buffer.concat([header, ...chunks.map((chunk, i) => {
    const packed = deflateSync(nbt(chunk)), record = Buffer.alloc(4096);
    record.writeUInt32BE(packed.length + 1); record[4] = 2; packed.copy(record, 5); header.writeUInt32BE(((2 + i) << 8) | 1, slots[i] * 4); return record;
  })]);
}
const entity = (id, pos, more = {}) => ({ id: S('minecraft:' + id), Pos: list(6, pos), Motion: list(6, [0, 0, 0]), Rotation: list(5, [0, 0]), UUID: [11, [1, 2, 3, pos[0]]], ...more });
const creatures = (x, entities) => region(Array.from({ length: x + 1 }, (_, i) => ({ DataVersion: I(4189), Position: [11, [i, 0]], Entities: list(10, i === x ? entities : []) })));

// Every rule Space Squid saves (modules/gamerules.js, r22), under the names of level.dat: fire off, which it says for 1.21.4 and
// for the later versions, and one 26.4 no longer has.
const RULES = C(Object.fromEntries([['true', `doDaylightCycle doWeatherCycle allowEnteringNetherUsingPortals doTileDrops blockExplosionDropDecay commandBlocksEnabled
  commandBlockOutput drowningDamage enderPearlsVanishOnDeath doEntityDrops fallDamage fireDamage forgiveDeadPlayers freezeDamage globalSoundEvents locatorBar
  logAdminCommands doMobLoot mobExplosionDropDecay mobGriefing naturalRegeneration projectilesCanBreakBlocks pvp sendCommandFeedback announceAdvancements
  showDeathMessages spawnerBlocksEnabled doMobSpawning spawnMonsters doPatrolSpawning doInsomnia doTraderSpawning doWardenSpawning spectatorsGenerateChunks
  doVinesSpread tntExplodes waterSourceConversion`], ['false', `disableElytraMovementCheck doImmediateRespawn keepInventory lavaSourceConversion
  doLimitedCrafting disablePlayerMovementCheck disableRaids reducedDebugInfo tntExplosionDropDecay universalAnger doFireTick`],
  ['0', 'fireSpreadRadiusAroundPlayer playersNetherPortalCreativeDelay'], ['3', 'randomTickSpeed spawnChunkRadius'], ['32768', 'commandModificationBlockLimit'],
  ['65536', 'maxCommandForkCount maxCommandChainLength'], ['24', 'maxEntityCramming'], ['8', 'minecartMaxSpeed'], ['1', 'snowAccumulationHeight'],
  ['80', 'playersNetherPortalDefaultDelay'], ['100', 'playersSleepingPercentage'], ['10', 'spawnRadius']]
  .flatMap(([value, names]) => names.split(/\s+/).map((name) => [name, S(value)]))));
const riding = (more) => ({ RootVehicle: C({ Attach: [11, [5, 6, 7, 8]], Entity: C({ id: S('minecraft:minecart'), Motion: list(6, [0, 0, 0]), Rotation: list(5, [0, 0]), UUID: [11, [5, 6, 7, 8]], ...more }) }) });

test('materialization keeps played columns, derives settings from source and binds only the authenticated destination name', () => {
  const old = '00000000-0000-3000-8000-000000000000', mine = offlineUuid('ImportDest'), stats = (n) => Buffer.from(`{"stats":${n}}`);
  const plan = browserWorldMaterializationPlan(source({ SpawnX: I(12), SpawnY: I(8), SpawnZ: I(-4) }, {
    blocks: [[2, 'chest', { facing: 'north' }, { Items: list(10, [stack(0, 'dirt', 10)]) }]],
    files: [[`playerdata/${old}.dat`, gzipSync(nbt({}))], [`stats/${old}.json`, stats(1)], [`stats/${mine}.json`, stats(2)]],
  }), 'ImportDest');
  assert.equal(plan.uuid, mine);
  assert.deepEqual(plan.settings, { name: 'Imported', seed: '-123', type: 'flat', gameMode: 'survival', difficulty: 'peaceful', cheats: true, structures: true, bonusChest: false });
  assert.deepEqual([plan.squidFlat, plan.flat], [true, { layers: [[64, 'minecraft:air'], [1, 'minecraft:bedrock'], [3, 'minecraft:dirt'], [1, 'minecraft:grass_block']], biome: 'minecraft:plains', features: false, lakes: false, structures: [] }]);
  assert.deepEqual([plan.chunks, plan.others, plan.stats.map(([id, json]) => [id, String(json)])], [[[0, 0]], [old], [[mine, '{"stats":2}'], [old, '{"stats":1}']]], "each player's file under its name, the owner's statistics those of their name now");
  // (a page closed between level.dat's write and its player's: the player's own file stands for it)
  const mineOnly = [[`playerdata/${mine}.dat`, gzipSync(nbt({ Dimension: I(0), Pos: list(6, [1, 5, 1]), UUIDMost: [4, 7], UUIDLeast: [4, 8], XpTotal: I(9) }))]];
  assert.equal(browserWorldMaterializationPlan(source({ Player: undefined }, { files: mineOnly }), 'ImportDest').level.Player.XpTotal, 9);
  assert.throws(() => browserWorldMaterializationPlan(source({ Player: undefined }), 'ImportDest'), { code: 'source-player' });
  // (a world saved before its mode, difficulty and structures were; a name the private worlds cannot have as it is)
  const older = browserWorldMaterializationPlan(source({ GameType: undefined, Difficulty: undefined, MapFeatures: undefined, LevelName: S('Famille 👨‍👩‍👧') }, { player: { playerGameType: I(1) } }), 'ImportDest').settings;
  assert.deepEqual([older.name, older.gameMode, older.difficulty, older.structures], ['Famille 👨👩👧', 'creative', 'normal', true]);
  // (the other types, and a flat world of other layers: what the game's own generator is told)
  const made = (overrides, options) => { const { terrain, biome, flat, squidFlat } = browserWorldMaterializationPlan(source(overrides, options), 'ImportDest'); return [terrain, biome ?? flat?.biome, flat?.layers[squidFlat ? 2 : 0]]; };
  assert.deepEqual([made({ generatorName: S('default') }), made({ generatorName: S('largeBiomes') }), made({}, { layer: 'sand' }),
    made({ generatorOptions: C({ layers: list(10, [{ block: S('minecraft:water'), height: I(90) }]), biome: S('minecraft:ocean'), features: B(1) }) }),
    made({ generatorOptions: C({ layers: list(10, [{ block: S('minecraft:stone'), height: I(0) }]) }) }), // (a world of air)
    made({ generatorName: S('buffet'), generatorOptions: C({ biome_source: C({ options: C({ biomes: list(8, ['minecraft:desert']) }) }) }) })],
  [['normal', undefined, undefined], ['large_biomes', undefined, undefined], ['flat', 'minecraft:plains', [3, 'minecraft:sand']], ['flat', 'minecraft:ocean', [90, 'minecraft:water']], ['flat', 'minecraft:plains', undefined], ['single_biome_surface', 'minecraft:desert', undefined]]);
  for (const [overrides, options, code, reason] of [
    [{ generatorName: S('all_the_blocks') }, {}, 'source-generator', 'terrain'], [{ GameType: I(7) }, {}, 'source-game-mode', 'settings'], [{ SpawnY: I(999) }, {}, 'source-spawn', 'settings'],
    [{}, { files: [['dimensions/flyingsquid/mine/region/r.0.0.mca', Buffer.alloc(8192)]] }, 'source-dimensions', 'dimensions'],
    [{}, { files: [['DIM-1/entities/r.0.0.mca', creatures(0, [entity('pig', [4, 5])])]] }, 'source-entities', 'entities'], [{}, { files: [['other.txt', Buffer.from('x')]] }, 'zip-path', 'archive'],
    [{}, { blocks: [[3, '']] }, 'source-lost-section', 'lost'],
  ]) assert.throws(() => browserWorldMaterializationPlan(source(overrides, options), 'ImportDest'), (error) => error.code === code && refusalReason(error.code) === reason);
});

// The whole conversion by the code of the server it is made for (world-import-blocks.json `target`): everything an ordinary survival player has, as the game
// reads it, then a world the game makes again around what was built there. JVM runs of 5-15 s: at full depth only
// (make test-full), where the server (or $ORTHROS_MC_SERVER_DIR) and its Java are installed.
const serverDir = process.env.ORTHROS_MC_SERVER_DIR ?? new URL(`../data/engines/minecraft-server-${BLOCKS.target.version}`, import.meta.url).pathname, java = '/usr/lib/jvm/java-25-openjdk-amd64/bin/java';
const installed = existsSync(`${serverDir}/release.json`) && existsSync(java);
test('the server reads all a survival player had in the browser world, and a refusal names what stands in the way', { skip: !FULL || !installed }, async () => {
  const base = '/tmp/orthros-scratch/world-import-materialize-unit'; await fs.mkdir(base, { recursive: true });
  const dir = await fs.mkdtemp(base + '/jvm-'), read = async (file) => readNbt(gunzipSync(await fs.readFile(`${dir}/world/${file}`)));
  const options = { player: 'ImportDest', java, serverDir, release: JSON.parse(readFileSync(`${serverDir}/release.json`)) };
  const worn = (slot, id, damage) => ({ Slot: B(slot), id: S('minecraft:' + id), Count: B(1), tag: C({ Damage: I(damage) }) }); // (as Space Squid saved a player's stacks until r16)
  const side = (line, color, glow) => C({ messages: list(8, [JSON.stringify(line), '""', '""', '""']), color: S(color), has_glowing_text: B(glow) });
  // (a chunk of Space Squid's plain Nether — no biome of its own —, emptied, a chest in it, its stacks above their limits)
  const nether = region([{ DataVersion: I(4189), xPos: I(0), zPos: I(0), yPos: I(0), Status: S('full'),
    sections: list(10, [{ Y: B(4), biomes: C({ palette: list(8, ['minecraft:badlands']) }), block_states: C({ palette: list(10, [{ Name: S('minecraft:air') }, { Name: S('minecraft:chest'), Properties: C({ facing: S('north'), type: S('single'), waterlogged: S('false') }) }]), data: [12, [1n, ...Array(255).fill(0n)]] }) }]),
    block_entities: list(10, [{ id: S('minecraft:chest'), x: I(0), y: I(64), z: I(0), Items: list(10, [stack(0, 'snowball', 17), ...Array.from({ length: 26 }, (_, i) => stack(i + 1, 'ender_pearl', 17))]) }]) }]);
  // (three chunks of its empty End, under one of the pillars)
  const end = region([0, 1, 2].map((x) => ({ DataVersion: I(4189), xPos: I(x), zPos: I(0), yPos: I(0), Status: S('full'), block_entities: list(10, []),
    sections: list(10, [{ Y: B(4), biomes: C({ palette: list(8, ['minecraft:badlands']) }), block_states: C({ palette: list(10, [{ Name: S('minecraft:air') }]) }) }]) })));
  try {
    await materializeBrowserWorld(source({ LevelName: S('Monde 🎮'), GameRules: RULES }, {
      files: [['entities/r.0.0.mca', creatures(1, [entity('cow', [20, 5, 3], { Health: F(7) })])]],
      player: { ...riding({ Pos: list(6, [0, 5, 1]), CustomName: S('"Wagon"') }), Dimension: I(0), XpTotal: I(1400), SpawnX: I(3), SpawnY: I(5), SpawnZ: I(3), SpawnDimension: S('minecraft:overworld'),
        active_effects: list(10, [{ id: S('minecraft:speed'), amplifier: B(1), duration: I(900), ambient: B(0), show_particles: B(1), show_icon: B(1) }]),
        EnderItems: list(10, [stack(4, 'diamond', 12)]),
        Inventory: list(10, [worn(0, 'stone_pickaxe', 1), worn(103, 'iron_helmet', 12), stack(-106, 'shield'), stack(1, 'chain', 5),
          stack(2, 'diamond_sword', 1, { 'minecraft:enchantments': C({ levels: C({ 'minecraft:sharpness': I(5) }) }), 'minecraft:custom_name': S('{"text":"Épée 🎮"}') })]) },
      blocks: [[3, 'chain', { axis: 'y', waterlogged: 'false' }],
        // (a sign written on both sides, dyed, glowing, waxed; a lectern with a signed book; a banner's patterns and name: as Space Squid saves them since r21)
        [5, 'oak_sign', { rotation: '0', waterlogged: 'false' }, { front_text: side('Bonjour', 'red', 1), back_text: side('Au dos', 'black', 0), is_waxed: B(1) }],
        [7, 'furnace', { facing: 'north', lit: 'true' }, { Items: list(10, [stack(0, 'raw_iron', 3), stack(2, 'iron_ingot', 10)]), BurnTime: SH(1234), CookTime: SH(50), CookTimeTotal: SH(200), flyingsquidXp: F(7) }],
        [9, 'white_shulker_box', { facing: 'up' }, { Items: list(10, [stack(26, 'stone_pickaxe', 1, { 'minecraft:damage': I(9) })]) }],
        [11, 'lectern', { facing: 'north', has_book: 'true', powered: 'false' }, { Book: C({ id: S('minecraft:written_book'), count: I(1), components: C({ 'minecraft:written_book_content': C({ title: C({ raw: S('Livre') }), author: S('Testeur'), pages: list(10, [{ raw: S('"Page"') }]), resolved: B(1) }) }) }), Page: I(0) }],
        [13, 'red_banner', { rotation: '0' }, { patterns: list(10, [{ pattern: S('minecraft:creeper'), color: S('black') }]), CustomName: S('"Drapeau"') }]],
    }), dir + '/world', options);
    const p = await read(`players/data/${offlineUuid('ImportDest')}.dat`);
    assert.deepEqual([p.equipment.head.components, p.equipment.offhand.id, p.Inventory.map((s) => [s.Slot, s.id, s.count])],
      [{ 'minecraft:damage': 12 }, 'minecraft:shield', [[0, 'minecraft:stone_pickaxe', 1], [1, 'minecraft:iron_chain', 5], [2, 'minecraft:diamond_sword', 1]]]);
    assert.deepEqual([p.Inventory[0].components, p.Inventory[2].components['minecraft:enchantments']], [{ 'minecraft:damage': 1 }, { 'minecraft:sharpness': 5 }]);
    assert.deepEqual([p.XpLevel, Math.round(p.XpP * 112), p.XpTotal], [30, 5, 1400], 'the level and the bar of its points');
    assert.deepEqual([p.respawn.pos, p.active_effects[0].id, p.EnderItems[0].count, p.Dimension], [[3, 5, 3], 'minecraft:speed', 12, 'minecraft:overworld']);
    assert.deepEqual([p.RootVehicle.Entity.id, p.RootVehicle.Entity.CustomName, p.RootVehicle.Attach], ['minecraft:minecart', 'Wagon', [5, 6, 7, 8]], 'the cart they were on, its name a text');
    const rules = (await read('data/minecraft/game_rules.dat')).data;
    assert.deepEqual([Object.keys(rules).length, rules['minecraft:fire_spread_radius_around_player'], rules['minecraft:max_minecart_speed'], rules['minecraft:raids']], [Object.keys(RULES[1]).length - 2, 0, 8, 1], 'each rule once');
    assert.match(JSON.stringify(await read('data/minecraft/world_gen_settings.dat'), (k, v) => typeof v === 'bigint' ? String(v) : v), /"biome":"minecraft:plains"/);
    const played = await fs.readFile(`${dir}/world/dimensions/minecraft/overworld/region/r.0.0.mca`), at = (played.readUInt32BE(0) >>> 8) * 4096;
    const copied = readNbt(inflateSync(played.subarray(at + 5, at + 4 + played.readUInt32BE(at)))).block_entities;
    const [furnace, box, sign, lectern, banner] = ['furnace', 'shulker_box', 'sign', 'lectern', 'banner'].map((id) => copied.find((e) => e.id === 'minecraft:' + id));
    assert.deepEqual([furnace.lit_time_remaining, furnace.cooking_time_spent, Object.values(furnace.RecipesUsed), box.id, box.Items[0].components], [1234, 50, [10], 'minecraft:shulker_box', { 'minecraft:damage': 9 }]);
    assert.deepEqual([sign.front_text.messages[0], sign.front_text.color, sign.front_text.has_glowing_text, sign.back_text.messages[0], sign.is_waxed, lectern.Book.components['minecraft:written_book_content'].title.raw, banner.patterns[0].pattern, banner.CustomName],
      ['"Bonjour"', 'red', 1, '"Au dos"', 1, 'Livre', 'minecraft:creeper', '"Drapeau"'], 'a sign\'s two sides, a lectern\'s book, a banner\'s patterns');
    const chunksOf = async (file, rx = 0, rz = 0) => { const data = await fs.readFile(`${dir}/world/dimensions/minecraft/${file}/r.${rx}.${rz}.mca`); return Array.from({ length: 1024 }, (_, i) => data.readUInt32BE(i * 4)).filter(Boolean).map((loc) => { const start = (loc >>> 8) * 4096; return readNbt(inflateSync(data.subarray(start + 5, start + 4 + data.readUInt32BE(start)))); }); };
    assert.deepEqual((await chunksOf('overworld/entities')).flatMap((c) => c.Entities.map((e) => [e.id, e.Health])), [['minecraft:cow', 7]]);
    await fs.rm(dir + '/world', { recursive: true });
    // Land the game makes: a flat forest, its leaf litter — air in the browser — nowhere over what was dug or under a floor; a
    // cow saved in the file of the chunk it just left, taken (the game puts it by its position); a cart the player left long
    // ago, still in their data (a client before r22), stands where it was left.
    const forest = C({ layers: list(10, [['air', 64], ['bedrock', 1], ['dirt', 3], ['grass_block', 1]].map(([block, height]) => ({ block: S('minecraft:' + block), height: I(height) }))), biome: S('minecraft:forest'), features: B(1), structure_overrides: list(8, []) });
    await materializeBrowserWorld(source({ generatorOptions: forest }, { worked: true, player: riding({ Pos: list(6, [24.5, 5, 4.5]) }), files: [['DIM-1/region/r.0.0.mca', nether], ['DIM1/region/r.0.0.mca', end], ['entities/r.0.0.mca', creatures(0, [entity('cow', [20, 5, 3], { Health: F(7) })])]] }), dir + '/world', options);
    const ground = await chunksOf('overworld/region'), litter = (x) => JSON.stringify(ground.find((c) => c.xPos === x && c.zPos === 0).sections.map((section) => section.block_states?.palette ?? []), (k, v) => typeof v === 'bigint' ? String(v) : v).includes('leaf_litter');
    assert.deepEqual([litter(1), litter(0)], [true, false]);
    assert.deepEqual((await chunksOf('overworld/entities')).flatMap((c) => c.Entities.filter((e) => e.id === 'minecraft:cow' && e.Health === 7).map((e) => e.Pos)), [[20, 5, 3]]);
    assert.deepEqual([(await chunksOf('overworld/entities')).flatMap((c) => c.Entities.filter((e) => e.id === 'minecraft:minecart').map((e) => e.Pos)), (await read(`players/data/${offlineUuid('ImportDest')}.dat`)).RootVehicle], [[[24.5, 5, 4.5]], undefined]);
    // the End: the game's island and its crystals
    assert.ok((await chunksOf('the_end/entities')).some((c) => c.Entities.some((e) => e.id === 'minecraft:end_crystal')));
    // the Nether: the chunk as it was left with the dimension's biomes, the game's own land started around it; the chest full of whole stacks, the rest lying by it
    const land = await chunksOf('the_nether/region'), made = land.find((c) => c.xPos === 0 && c.zPos === 0), names = (c, y, what = 'block_states') => c.sections.find((s) => s.Y === y)[what].palette.map((p) => p.id ?? p[''] ?? p);
    assert.deepEqual([names(made, 0), names(made, 4).toSorted(), made.status, made.isLightOn, names(made, 4, 'biomes').includes('minecraft:badlands')], [['minecraft:air'], ['minecraft:air', 'minecraft:chest'], 'minecraft:full', 1, false]);
    assert.ok(names(land.find((c) => c.xPos === 1 && c.zPos === 0), 0).includes('minecraft:bedrock'));
    const lying = (await chunksOf('the_nether/entities')).flatMap((c) => c.Entities.filter((e) => e.id === 'minecraft:item')), chest = made.block_entities.find((e) => e.id === 'minecraft:chest');
    assert.deepEqual([chest.Items.length, chest.Items[0].count, chest.Items[1].count, lying.length, lying.reduce((n, e) => n + (e.Item.count ?? 1), 0), lying[0].Age], [27, 16, 16, 27, 27, -32768]);
    await fs.rm(dir + '/world', { recursive: true });
    await assert.rejects(materializeBrowserWorld(source({}, { blocks: [[2, 'barrel', { facing: 'up', open: 'false' }, { Items: list(10, [stack(0, 'moon_cheese')]) }]] }), dir + '/world', options), { code: 'source-item', detail: 'minecraft:moon_cheese' });
    await assert.rejects(fs.stat(dir + '/world'), { code: 'ENOENT' });
    // (a superflat world with its own settings — every one made since r18 —: its new land goes on as it was made)
    const flat = { layers: [{ block: 'minecraft:bedrock', height: 1 }, { block: 'minecraft:sandstone', height: 300 }], biome: 'minecraft:desert', features: true, lakes: false, structure_overrides: ['minecraft:villages', 'minecraft:mineshafts'] };
    // (its mineshafts' chest minecarts, which this seed has in these four chunks: Space Squid has had the first, moved since, and the
    // second, broken; the third is of a world explored before r22, a cow alone in its record; the fourth's land is not in the archive, its cart taken)
    const CARTS = [[41, 0], [44, 2], [40, 4], [40, 5]], slot = ([x, z]) => x - 32 + z * 32;
    const stone = CARTS.slice(0, 3).map(([x, z]) => ({ DataVersion: I(4189), xPos: I(x), zPos: I(z), yPos: I(-4), Status: S('full'), block_entities: list(10, []),
      sections: list(10, Array.from({ length: 19 }, (_, i) => ({ Y: B(i - 4), biomes: C({ palette: list(8, ['minecraft:desert']) }), block_states: C({ palette: list(10, [{ Name: S('minecraft:sandstone') }]) }) }))) }));
    const records = CARTS.map(([x, z], i) => ({ DataVersion: I(4189), Position: [11, [x, z]], ...(i === 2 ? {} : { flyingsquidGenerated: B(1) }),
      Entities: list(10, i === 0 ? [entity('chest_minecart', [660.5, 20.5, 9.5], { LootTable: S('minecraft:chests/abandoned_mineshaft'), LootTableSeed: [4, 5] })] : i === 2 ? [entity('cow', [645, 240, 70])] : []) }));
    await materializeBrowserWorld(source({ BonusChest: B(1), generatorOptions: C({ layers: list(10, flat.layers.map((l) => ({ block: S(l.block), height: I(l.height) }))), biome: S(flat.biome), features: B(1), lakes: B(0), structure_overrides: list(8, flat.structure_overrides) }) },
      { files: [['region/r.1.0.mca', region(stone, CARTS.slice(0, 3).map(slot))], ['entities/r.1.0.mca', region(records, CARTS.map(slot))]] }), dir + '/world', options);
    const kept = readWorldOptions(dir + '/world');
    assert.deepEqual([kept.flat, kept.bonusChest, kept.gameRules.keep_inventory], [flat, true, 0]);
    const inCarts = (await chunksOf('overworld/entities', 1)).filter((c) => CARTS.some(([x, z]) => c.Position[0] === x && c.Position[1] === z))
      .flatMap((c) => c.Entities.filter((e) => e.id === 'minecraft:chest_minecart').map((e) => [Math.floor(e.Pos[0]), e.LootTable, e.LootTableSeed === 5n]));
    assert.deepEqual(inCarts.sort(), [[649, 'minecraft:chests/abandoned_mineshaft', false], [660, 'minecraft:chests/abandoned_mineshaft', true]], 'each chest minecart once, as the browser world left it');
    await fs.rm(dir + '/world', { recursive: true });
    // (the animals born with the land: a chunk whose browser world has had them, since r24 — one left —, has no other; nor
    // one r23 saved again, its mark lost, one of its herd gone next door; one marked by r23, for its carts alone, has the game's: this seed gives the three a herd)
    const HERD = [-30, 46], OTHER = [-30, 44], RESAVED = [-31, 43];
    const pig = (health, own) => entity('pig', [HERD[0] * 16 + 8, 100, HERD[1] * 16 + 8], { Health: F(health), ...own });
    const herds = [[HERD, 2, [pig(3), pig(4, { UUID: [11, [4, 4, 4, 4]], flyingsquidBorn: [11, [...RESAVED, 3]] })]], [OTHER, 1, []], [RESAVED, 1, []]].map(([at, by, all]) => ({ at, record: { DataVersion: I(4189), Position: [11, at], flyingsquidGenerated: B(by), Entities: list(10, all) } }));
    await materializeBrowserWorld(source({ generatorName: S('default'), RandomSeed: [4, 12345], MapFeatures: B(0) }, { files: [[`entities/r.${HERD[0] >> 5}.${HERD[1] >> 5}.mca`, region(herds.map(({ record }) => record), herds.map(({ at: [x, z] }) => (x & 31) + (z & 31) * 32))]] }), dir + '/world', options);
    const inHerds = (await chunksOf('overworld/entities', HERD[0] >> 5, HERD[1] >> 5)).filter((c) => herds.some(({ at }) => c.Position[0] === at[0] && c.Position[1] === at[1]));
    const herdOf = (at) => inHerds.filter((c) => c.Position[0] === at[0] && c.Position[1] === at[1]).flatMap((c) => c.Entities);
    assert.deepEqual([herdOf(HERD).map((e) => [e.id, e.Health]), herdOf(RESAVED)], [[['minecraft:pig', 3], ['minecraft:pig', 4]], []], 'the browser world\'s own, no other beside it');
    assert.ok(herdOf(OTHER).length > 1, 'the game\'s where the browser world never had any');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('abort, an existing destination and a machine too slow cannot destroy pre-existing world data', async () => {
  const base = '/tmp/orthros-scratch/world-import-materialize-unit'; await fs.mkdir(base, { recursive: true });
  const dir = await fs.mkdtemp(base + '/test-'), world = dir + '/world', fakeJava = dir + '/java';
  try {
    await fs.mkdir(world); await fs.writeFile(world + '/precious', 'preserve');
    // No real JVM is needed to exercise the ownership boundary after successful helper compilation.
    await fs.writeFile(fakeJava, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    const options = { player: 'ImportDest', java: fakeJava, serverDir: dir, release: { ...BLOCKS.target, classpath: [] } };
    // (nor one for a server these tools are not made for: its classes are others)
    await assert.rejects(materializeBrowserWorld(source(), world, { ...options, release: { ...options.release, dataVersion: BLOCKS.target.dataVersion - 1 } }), { code: 'source-target-version' });
    await assert.rejects(materializeBrowserWorld(source(), world, options), { code: 'EEXIST' });
    assert.equal(await fs.readFile(world + '/precious', 'utf8'), 'preserve');
    const controller = new AbortController(); controller.abort();
    await assert.rejects(materializeBrowserWorld(source(), dir + '/absent', { ...options, signal: controller.signal }), /aborted/);
    await fs.writeFile(fakeJava, '#!/bin/sh\nexec sleep 20\n');
    await assert.rejects(materializeBrowserWorld(source(), dir + '/absent', { ...options, deadlineMs: 200 }), WorldImportTimeout); // (told as such, not as a storage error)
    await assert.rejects(fs.stat(dir + '/absent'), { code: 'ENOENT' });
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
