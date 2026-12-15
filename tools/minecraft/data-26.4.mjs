// Turn the pinned game's block and registry reports into a minecraft-data overlay for 26.4.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { javaFor, officialServer } from './official-server.mjs';
import { patchWorldProtocol26_4 } from './world-protocol-26.4.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const namespace = 'minecraft:';
const nameOf = key => key.replace(/^minecraft:/, '');
// minecraft-data's names of the synched entity data, from the game's constants (DATA_BABY_ID: baby).
const metadataNames = { trusted_id_0: 'trusted_0', trusted_id_1: 'trusted_1', villager_data_finalized: 'villager_finalized' };
export const metadataKey = constant => {
  const name = constant.replace(/^DATA_/, '').replace(/^ID_/, '').replace(/_ID$/, '').toLowerCase();
  return metadataNames[name] ?? name;
};

export function overlay26_4(read, work, buildProtocol) {
  const pin = JSON.parse(fs.readFileSync(path.join(here, 'experiments/login-26.4/pin.json'), 'utf8'));
  const { classpath, javaMajor } = officialServer(pin.version, pin);
  const java = javaFor(javaMajor);
  const jvm = ['-XX:ActiveProcessorCount=2', '-Xmx1500m', '-cp', classpath.join(':')];
  const run = (args, stdio) => execFileSync(java, [...jvm, ...args], { cwd: work, encoding: 'utf8', stdio, maxBuffer: 8 << 20 });
  run(['net.minecraft.data.Main', '--reports', '--output', work], ['ignore', 'ignore', 'inherit']);
  const report = file => JSON.parse(fs.readFileSync(path.join(work, 'reports', `${file}.json`), 'utf8'));
  const registries = report('registries');
  const registryNames = name => Object.entries(registries[namespace + name].entries)
    .sort(([, a], [, b]) => a.protocol_id - b.protocol_id).map(([key]) => nameOf(key));
  const blocksReport = report('blocks');
  const oldBlocks = new Map(read('blocks').map(block => [block.name, block]));
  const blockNames = registryNames('block');
  const newBlocks = blockNames.filter(name => !oldBlocks.has(name));
  const changedProperties = blockNames.filter(name => {
    const old = oldBlocks.get(name);
    const block = blocksReport[namespace + name];
    const properties = Object.keys(block.properties ?? {}).sort();
    return old && JSON.stringify(old.states.map(property => property.name).sort()) !== JSON.stringify(properties);
  });
  const stdout = run([path.join(here, 'DumpWorldData26_4.java'), ...newBlocks, ...changedProperties], ['ignore', 'pipe', 'inherit']);
  const official = JSON.parse(stdout.trim().split('\n').at(-1));
  const jar = classpath.find(file => path.basename(file) === 'server-26.4.jar');
  const zipFiles = new Set(execFileSync('unzip', ['-Z1', jar], { encoding: 'utf8', maxBuffer: 8 << 20 }).trim().split('\n'));
  const zipJson = file => JSON.parse(execFileSync('unzip', ['-p', jar, file], { encoding: 'utf8' }));

  const language = zipJson('assets/minecraft/lang/en_us.json');
  const displayName = (kinds, name) => {
    const key = kinds.map(kind => `${kind}.minecraft.${name}`).find(key => language[key]);
    if (!key) throw new Error(`No 26.4 name for ${kinds.join(' or ')} ${name}`);
    return language[key];
  };

  const items = registryNames('item');
  const itemIds = new Map(items.map((name, id) => [name, id]));
  const oldItems = read('items');
  const oldItemByName = new Map(oldItems.map(item => [item.name, item]));
  const newItemIds = new Map(oldItems.map(item => [item.id, itemIds.get(item.name)]));
  const itemId = old => {
    const id = newItemIds.get(+old);
    if (id === undefined) throw new Error(`Unknown 26.3 item id ${old}`);
    return id;
  };
  const itemData = items.map((name, id) => {
    const [stackSize, maxDurability] = official.items[name];
    const old = oldItemByName.get(name);
    const item = { displayName: old?.displayName ?? displayName(['block', 'item'], name), ...old, id, name, stackSize };
    if (maxDurability) item.maxDurability = maxDurability;
    else delete item.maxDurability;
    return item;
  });

  const collision = read('blockCollisionShapes');
  const shapeIds = new Map(Object.entries(collision.shapes).map(([id, boxes]) => [JSON.stringify(boxes), +id]));
  let nextShape = 1 + Math.max(...Object.keys(collision.shapes).map(Number));
  const shapeId = boxes => {
    const key = JSON.stringify(boxes);
    if (!shapeIds.has(key)) {
      shapeIds.set(key, nextShape);
      collision.shapes[nextShape++] = boxes;
    }
    return shapeIds.get(key);
  };
  const tools = ['axe', 'hoe', 'pickaxe', 'shovel'];
  const toolTags = Object.fromEntries(tools.map(tool => [tool, zipJson(`data/minecraft/tags/block/mineable/${tool}.json`).values]));
  const mineable = (entries, name) => entries.some(entry => {
    if (entry === namespace + name) return true;
    if (typeof entry !== 'string' || !entry.startsWith('#minecraft:')) return false;
    const tag = `data/minecraft/tags/block/${entry.slice('#minecraft:'.length)}.json`;
    return zipFiles.has(tag) && mineable(zipJson(tag).values, name);
  });
  const harvest = tool => Object.fromEntries(itemData.filter(item => item.name.endsWith(`_${tool}`)).map(item => [item.id, true]));
  const lootItems = (node) => {
    if (!node || typeof node !== 'object') return [];
    if (node.type === 'minecraft:item') return [nameOf(node.name)];
    return Object.values(node).flatMap(lootItems);
  };
  const blocks = blockNames.map((name, id) => {
    const block = blocksReport[namespace + name];
    const old = oldBlocks.get(name);
    const stateIds = block.states.map(state => state.id);
    const shape = {
      id, name,
      minStateId: Math.min(...stateIds),
      maxStateId: Math.max(...stateIds),
      defaultState: block.states.find(state => state.default).id,
      states: old && !changedProperties.includes(name) ? old.states : Object.entries(block.properties ?? {}).map(([name, values]) => {
        const type = values.join(',') === 'true,false' ? 'bool' : values.every(value => /^\d+$/.test(value)) ? 'int' : 'enum';
        return { name, type, num_values: values.length, ...(type !== 'bool' && { values }) };
      }),
    };
    if (official.blocks[name]) {
      const { requiresTool, shapes, hardness, resistance, emitLight, filterLight, transparent } = official.blocks[name];
      if (shapes.length !== stateIds.length) throw new Error(`${name}: incorrect collision shape count`);
      const perState = shapes.map(shapeId);
      collision.blocks[name] = perState.every(id => id === perState[0]) ? perState[0] : perState;
      if (!old) {
        const tool = tools.find(tool => mineable(toolTags[tool], name));
        const lootFile = `data/minecraft/loot_table/blocks/${name}.json`;
        const drops = zipFiles.has(lootFile) ? [...new Set(lootItems(zipJson(lootFile)))].filter(name => itemIds.has(name)).map(name => itemIds.get(name)) : [];
        return {
          ...shape, hardness, resistance, emitLight, filterLight, transparent, displayName: displayName(['block'], name), stackSize: itemData[itemIds.get(name)]?.stackSize ?? 64,
          diggable: hardness >= 0, material: tool ? `mineable/${tool}` : 'default', drops,
          boundingBox: shapes.some(shape => shape.length) ? 'block' : 'empty',
          ...(requiresTool && tool && { harvestTools: harvest(tool) }),
        };
      }
    }
    return { ...old, ...shape, drops: old.drops.map(itemId),
      ...(old.harvestTools && { harvestTools: Object.fromEntries(Object.entries(old.harvestTools).map(([id, yes]) => [itemId(id), yes])) }) };
  });

  const oldEntities = new Map(read('entities').map(entity => [entity.name, entity]));
  const entities = registryNames('entity_type').map((name, id) => {
    const [width, height] = official.entities[name];
    const base = oldEntities.get(name) ?? oldEntities.get(name === 'ice_ball' ? 'snowball' : 'zombie');
    const metadataKeys = official.metadata[name].map(metadataKey);
    const unknown = base.metadataKeys.filter(key => !metadataKeys.includes(key));
    if (unknown.length) throw new Error(`${name}: 26.3's synched data ${unknown} not in the 26.4 classes`);
    return { ...base, id, internalId: id, name, width, height, metadataKeys, displayName: oldEntities.get(name)?.displayName ?? displayName(['entity'], name) };
  });
  const oldBiomes = read('biomes');
  const biomes = official.biomes.map((name, id) => {
    const base = oldBiomes.find(biome => biome.name === name) ?? oldBiomes.find(biome => biome.name === 'dripstone_caves');
    const { temperature, has_precipitation, effects } = zipJson(`data/minecraft/worldgen/biome/${name}.json`);
    const waterColor = effects?.water_color;
    const color = typeof waterColor === 'string' ? parseInt(waterColor.slice(1), 16) : waterColor;
    return { ...base, id, name, temperature, has_precipitation, color: color ?? base.color, displayName: base.name === name ? base.displayName : displayName(['biome'], name) };
  });
  const recipes = read('recipes');
  const ingredient = item => item === null ? null : typeof item === 'number' ? itemId(item)
    : Array.isArray(item) ? [itemId(item[0]), ...item.slice(1)] : { ...item, id: itemId(item.id) };
  const recipe = ({ result, ingredients, inShape, outShape }) => ({
    result: ingredient(result),
    ...(ingredients && { ingredients: ingredients.map(ingredient) }),
    ...(inShape && { inShape: inShape.map(row => row.map(ingredient)) }),
    ...(outShape && { outShape: outShape.map(row => row.map(ingredient)) }),
  });
  const effects = read('effects');
  effects.push({ id: registryNames('mob_effect').indexOf('freezing'), name: 'Freezing', displayName: displayName(['effect'], 'freezing'), type: 'bad' });
  const sounds = registryNames('sound_event').map((name, id) => ({ id, name }));
  const particles = registryNames('particle_type').map((name, id) => ({ id, name }));
  const version = JSON.parse(execFileSync('unzip', ['-p', jar, 'version.json'], { encoding: 'utf8' }));
  const versionData = { version: pin.protocol, minecraftVersion: pin.version, majorVersion: pin.version, releaseType: 'release' };
  return {
    protocolVersion: { ...versionData, dataVersion: version.world_version, usesNetty: true },
    data: {
      version: versionData, blocks, items: itemData, entities, biomes, sounds, particles, effects, language,
      blockCollisionShapes: collision,
      foods: read('foods').map(food => ({ ...food, id: itemId(food.id) })),
      materials: Object.fromEntries(Object.entries(read('materials')).map(([name, tools]) => [name,
        Object.fromEntries(Object.entries(tools).map(([id, speed]) => [itemId(id), speed]))])),
      recipes: Object.fromEntries(Object.entries(recipes).map(([id, recipes]) => [itemId(id), recipes.map(recipe)])),
      protocol: patchWorldProtocol26_4(buildProtocol(read('protocol')), registryNames),
    },
  };
}
