// Turn a Space Squid save into a NEW private-world directory, what is in it checked by the game itself (the
// WorldImport*.java helpers, on the pinned server's classes): a superflat Overworld of Space Squid's own generator, its
// chunks as they are, with the layers it makes; every other terrain — the other world types, the Nether, the End — generated again by the
// game from the same seed, with what the player changed (WorldImportTerrain.java).
// Authentication, original ZIP retention, quotas and admission belong to the manager. This module never changes any
// existing world.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, inflateSync, gzipSync } from 'node:zlib';
import { spawn } from 'node:child_process';
import { BLOCKS, DIMENSIONS, importsInto, inspectBrowserWorldZip, javaNbt, WorldImportError } from './world-import.mjs';
import { readNbt, offlineUuid, worldRequest } from '../../src/server/ports/minecraft-worlds.js';
import { WORLD_IMPORT_MS } from '../../src/server/ports/minecraft-world-upload.js';
const here = path.dirname(fileURLToPath(import.meta.url));
const need = (condition, code, detail) => { if (!condition) throw new WorldImportError(code, detail); };

/** The chunks of `kind` ('region', 'entities') in the folder `dimension` ('', 'DIM-1/', 'DIM1/'), as plain values. */
function* chunksOf(checked, dimension, kind) {
  for (const [name, region] of checked.convertedRegions) {
    if (!name.startsWith(`${dimension}${kind}/`) || !region.length) continue;
    for (let i = 0; i < 1024; i++) {
      const loc = region.readUInt32BE(i * 4); if (!loc) continue;
      const at = (loc >>> 8) * 4096, length = region.readUInt32BE(at);
      yield readNbt(inflateSync(region.subarray(at + 5, at + 4 + length), { maxOutputLength: 2 * 1024 * 1024 }));
    }
  }
}
/** The entry at `index` of a section's palette container (`min` bits at least: 4 for blocks, 1 for biomes). */
const entryAt = (container, index, min) => {
  const palette = container?.palette;
  need(Array.isArray(palette) && palette.length > 0, 'source-flat-layout');
  if (palette.length === 1) return palette[0];
  const bits = Math.max(min, Math.ceil(Math.log2(palette.length))), perLong = Math.floor(64 / bits);
  const word = container.data?.[Math.floor(index / perLong)];
  need(typeof word === 'bigint', 'source-flat-layout');
  const value = Number((BigInt.asUintN(64, word) >> BigInt((index % perLong) * bits)) & ((1n << BigInt(bits)) - 1n));
  need(palette[value], 'source-flat-layout'); return palette[value];
};
const AIR = 'minecraft:air', SQUID_FLAT = { biome: 'minecraft:plains', features: false, lakes: false, structures: [], layers: [[64, AIR], [1, 'minecraft:bedrock'], [3, 'minecraft:dirt'], [1, 'minecraft:grass_block']] };
/**
 * The layers and the biome of a superflat chunk (`sections` by Y) as its generator made it — every layer one block — or
 * null: one built in. The layers [height, block] from y -64 up to the last one that is not air; the biome is read there:
 * the sections under y 0 keep Space Squid's default one, which says nothing.
 */
function flatLayers(sections) {
  const layers = []; let top = -65;
  for (let y = -64; y < 320; y++) {
    const blocks = sections.get(y >> 4)?.block_states;
    const name = blocks ? entryAt(blocks, (y & 15) * 256, 4).Name : AIR;
    if (blocks && blocks.palette.length > 1) for (let i = 1; i < 256; i++) if (entryAt(blocks, (y & 15) * 256 + i, 4).Name !== name) return null;
    if (layers.at(-1)?.[1] === name) layers.at(-1)[0]++; else layers.push([1, name]);
    if (name !== AIR) top = y;
  }
  if (top < -64) return null;
  if (layers.at(-1)[1] === AIR) layers.pop();
  const biomes = sections.get(top >> 4).biomes, row = ((top & 15) >> 2) * 16, biome = entryAt(biomes, row, 1);
  for (let i = 1; i < 16; i++) if (entryAt(biomes, row + i, 1) !== biome) return null;
  return typeof biome === 'string' && /^minecraft:[a-z0-9_]+$/.test(biome) ? { biome, layers } : null;
}
const uuidOfPlayer = (p) => {
  need(typeof p.UUIDMost === 'bigint' && typeof p.UUIDLeast === 'bigint', 'source-player');
  const h = BigInt.asUintN(64, p.UUIDMost).toString(16).padStart(16, '0') + BigInt.asUintN(64, p.UUIDLeast).toString(16).padStart(16, '0');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};

/** Exported for small source-refusal tests; no filesystem or JVM side effects. */
export function browserWorldMaterializationPlan(inputBuffer, player) {
  need(typeof player === 'string' && /^[A-Za-z0-9_]{3,16}$/.test(player), 'source-player-name');
  const uuid = offlineUuid(player), checked = inspectBrowserWorldZip(inputBuffer, uuid), { level } = checked;
  // (a world saved before its mode, difficulty or structures were written: its player's mode, the game's own defaults)
  const gameType = level.GameType ?? level.Player.playerGameType ?? 0, difficulty = level.Difficulty ?? 2;
  need([0, 1, 2, 3].includes(gameType), 'source-game-mode', gameType);
  need([0, 1, 2, 3].includes(difficulty) && [0, 1].includes(level.allowCommands) && [0, 1, undefined].includes(level.MapFeatures) && [0, 1, undefined].includes(level.hardcore), 'source-settings');
  const hasSpawn = ['SpawnX', 'SpawnY', 'SpawnZ'].filter(k => level[k] !== undefined);
  need(hasSpawn.length === 0 || (hasSpawn.length === 3 && hasSpawn.every(k => Number.isInteger(level[k])) && Math.abs(level.SpawnX) <= 30_000_000 && Math.abs(level.SpawnZ) <= 30_000_000 && level.SpawnY >= -64 && level.SpawnY < 320), 'source-spawn');
  need(level.SpawnAngle === undefined || Number.isFinite(level.SpawnAngle), 'source-spawn');
  need(level.SpawnDimension === undefined || level.SpawnDimension === 'minecraft:overworld', 'source-spawn');
  need(level.GameRules && Object.keys(level.GameRules).length <= 128 && Object.entries(level.GameRules).every(([key, value]) =>
    /^[A-Za-z][A-Za-z0-9_]{0,80}$/.test(key) && typeof value === 'string' && /^(true|false|-?\d{1,10})$/.test(value)), 'source-rules');
  // (a name without what the private worlds' names leave out: the joiners of a family emoji are format characters)
  const name = [...String(level.LevelName ?? '').replace(/\p{C}/gu, '').trim()].slice(0, 32).join('').trim() || 'New World';
  const requested = worldRequest({ name, seed: String(level.RandomSeed), type: checked.terrain,
    gameMode: level.hardcore ? 'hardcore' : gameType === 1 ? 'creative' : 'survival', difficulty: ['peaceful', 'easy', 'normal', 'hard'][difficulty],
    cheats: !!level.allowCommands, structures: level.MapFeatures !== 0, bonusChest: false });
  need(requested.world, 'source-settings', requested.error);
  // The player of level.dat is the world's owner, whatever name they had when it was made. The other files: their name's before
  // (its inventory is an old one), and the guests of a world open to LAN, kept under their own.
  const sourceUuid = uuidOfPlayer(level.Player);
  const idsIn = (folder) => [...checked.files.keys()].flatMap((name) => new RegExp(`^${folder}/([^/]+)\\.(?:json|dat)$`).exec(name)?.[1] ?? []);
  const others = idsIn('playerdata').filter((id) => id !== uuid && id !== sourceUuid && checked.files.has(`playerdata/${id}.dat`));
  need(others.length <= 64, 'source-player', `${others.length} players`);
  const withStats = idsIn('stats'), ownStats = [uuid, sourceUuid].find((id) => withStats.includes(id)) ?? (withStats.length === 1 ? withStats[0] : undefined);
  const stats = [...ownStats ? [[uuid, ownStats]] : [], ...others.filter((id) => id !== ownStats && withStats.includes(id)).map((id) => [id, id])]
    .map(([id, from]) => [id, checked.files.get(`stats/${from}.json`)]);
  const squidFlat = checked.terrain === 'flat' && !checked.flat;
  const states = new Map(), flats = new Map(), copied = []; // (copied: a superflat Overworld's chunks, kept as they are)
  // (the chunks whose generator's entities Space Squid put in its world: entityStore.js; those whose animals are among them; the
  // chest minecarts there are. The animals say it too — `flyingsquidBorn`: the chunk of the Overworld each was born with, wherever
  // it is now —: a client before r24 that saved the world again wrote its chunks' records back without their herds' mark)
  const generated = {}, herds = new Set(), carts = [];
  const bornIn = ({ flyingsquidBorn: at, Passengers: riders }) => {
    if (at?.length === 3) herds.add(`${Number(at[0])},${Number(at[1])}`);
    if (Array.isArray(riders)) riders.forEach(bornIn);
  };
  if (level.Player.RootVehicle?.Entity) bornIn(level.Player.RootVehicle.Entity);
  for (const dimension of Object.keys(DIMENSIONS)) {
    // (one saved as it walked into the next chunk is in the file of the one it left: the game puts it where it stands)
    for (const { Entities, Position, flyingsquidGenerated } of chunksOf(checked, dimension, 'entities')) {
      for (const entity of Entities) {
        need(typeof entity?.id === 'string' && /^[a-z0-9_.:/-]{1,128}$/.test(entity.id) && entity.Pos?.length === 3 && entity.Pos.every(Number.isFinite), 'source-entities', entity?.id);
        if (entity.id === 'minecraft:chest_minecart' && entity.UUID?.length === 4) carts.push([...entity.UUID]);
        bornIn(entity);
      }
      if (flyingsquidGenerated) (generated[DIMENSIONS[dimension]] ??= []).push([...Position]);
      if (flyingsquidGenerated > 1 && dimension === '') herds.add([...Position].join());
    }
    const asItIs = dimension === '' && squidFlat;
    for (const chunk of chunksOf(checked, dimension, 'region')) {
      const sections = new Map(chunk.sections.map(s => [s.Y, s]));
      // (a section past 256 blocks, or 8 biomes, saved by the client before r19 as one without a name: the world played once there has its land again)
      const lost = chunk.sections.find((s) => s.block_states?.palette?.some((state) => state?.Name === 'minecraft:') || s.biomes?.palette?.includes('minecraft:undefined'));
      need(!lost, 'source-lost-section', lost && [chunk.xPos, lost.Y, chunk.zPos].map((at) => at * 16 + 8).join(' ') + (dimension && ` (${DIMENSIONS[dimension]})`));
      for (const section of chunk.sections) for (const state of section.block_states?.palette ?? []) {
        need(typeof state.Name === 'string' && Object.keys(state).every(k => ['Name', 'Properties'].includes(k)) &&
          (!state.Properties || (typeof state.Properties === 'object' && Object.values(state.Properties).every(v => typeof v === 'string'))), 'source-block-state', state?.Name);
        states.set(JSON.stringify(state), state);
      }
      const made = asItIs && flatLayers(sections), key = made && JSON.stringify(made);
      if (made) flats.set(key, { made, chunks: (flats.get(key)?.chunks ?? 0) + 1 });
      for (const entity of chunk.block_entities) {
        need(Number.isInteger(entity?.x) && Number.isInteger(entity.y) && Number.isInteger(entity.z) &&
          Math.floor(entity.x / 16) === chunk.xPos && Math.floor(entity.z / 16) === chunk.zPos && entity.y >= -64 && entity.y < 320, 'source-block-entity', entity?.id);
      }
      if (asItIs) copied.push({ at: [chunk.xPos, chunk.zPos], entities: chunk.block_entities.length > 0, names: new Set(chunk.sections.flatMap((s) => (s.block_states?.palette ?? []).map((state) => state.Name))) });
    }
  }
  // the layers most of the untouched chunks have: the generator's (its own when every chunk was built in)
  const flat = checked.flat ?? { ...SQUID_FLAT, ...[...flats.values()].sort((a, b) => b.chunks - a.chunks)[0]?.made }, made = new Set([AIR, ...flat.layers.map(([, name]) => name)]);
  // (those the game's code reads: with block entities, or a block that may miss its own)
  const chunks = copied.filter((c) => c.entities || [...c.names].some((name) => !made.has(name))).map((c) => c.at);
  // (the End's fight as Space Squid keeps it: won, or still to come)
  const end = checked.files.get('flyingsquid-end.json'), dragonKilled = !!end && JSON.parse(end.toString('utf8'))?.dragonKilled === true;
  const born = herds.size ? { overworld: [...herds].map((at) => at.split(',').map(Number)) } : {};
  return { checked, level, uuid, dragonKilled, gameType, states: [...states.values()], chunks, others, generated, born, carts, stats, settings: requested.world,
    terrain: checked.terrain, biome: checked.biome, flat: checked.terrain === 'flat' ? flat : undefined, squidFlat };
}

/** The conversion out of time: a loaded machine, not the world nor the disk. */
export class WorldImportTimeout extends Error { constructor() { super('world import timeout'); } }
function run(command, args, { signal, deadline, cwd }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new Error('world import aborted')); return; }
    const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '', stopped = false;
    const append = b => { log = (log + b.toString()).slice(-65536); };
    child.stdout.on('data', append); child.stderr.on('data', append);
    const kill = () => { stopped = true; child.kill('SIGKILL'); };
    const timer = setTimeout(kill, Math.max(1, deadline - Date.now()));
    signal?.addEventListener('abort', kill, { once: true });
    child.once('error', error => reject(error));
    child.once('close', code => {
      clearTimeout(timer); signal?.removeEventListener('abort', kill);
      const refused = code === 3 && /^REFUSED ([a-z-]+) (.*)$/m.exec(log);
      if (stopped) reject(signal?.aborted ? new Error('world import aborted') : new WorldImportTimeout());
      else if (refused) reject(new WorldImportError(refused[1], refused[2].slice(0, 120)));
      else if (code !== 0) reject(new Error(`world import helper failed (${code}): ${log}`));
      else resolve(log);
    });
  });
}

/** Destination must not exist. Parent retains input ZIP outside this world and admits only authenticated `player`.
 * Java heap 1500m, three workers for the terrain (the unit's processors are shared with the worlds being played); compiler heap256m; one deadline (WorldImportTimeout), AbortSignal stops the current child. */
export async function materializeBrowserWorld(inputBuffer, stagingWorldDir, { player, java, serverDir, release, signal, deadlineMs = WORLD_IMPORT_MS } = {}) {
  const deadline = Date.now() + deadlineMs;
  need(importsInto(release), 'source-target-version', release?.version);
  if (signal?.aborted) throw new Error('world import aborted');
  const plan = browserWorldMaterializationPlan(inputBuffer, player);
  if (signal?.aborted) throw new Error('world import aborted');
  if (typeof java !== 'string' || !Array.isArray(release.classpath) || !path.isAbsolute(serverDir)) throw new Error('world import helper configuration');
  const cp = release.classpath.map(file => {
    const full = path.resolve(serverDir, file);
    if (!full.startsWith(path.resolve(serverDir) + path.sep)) throw new Error('world import classpath outside server');
    return full;
  }).join(path.delimiter);
  const destination = path.resolve(stagingWorldDir);
  const work = await fs.mkdtemp(path.join(path.dirname(destination), '.import-work-'));
  let created = false;
  try {
    await fs.chmod(work, 0o700);
    // (gunzipped, its strings as Java reads them, gzipped again)
    const forJava = (gz) => gzipSync(javaNbt(gunzipSync(gz)));
    await fs.writeFile(path.join(work, 'source-level.dat'), forJava(plan.checked.files.get('level.dat')), { mode: 0o600 });
    await fs.writeFile(path.join(work, 'source-player.dat'), gzipSync(javaNbt(plan.checked.playerNbt)), { mode: 0o600 });
    for (const id of plan.others) await fs.writeFile(path.join(work, `${id}.dat`), forJava(plan.checked.files.get(`playerdata/${id}.dat`)), { mode: 0o600 });
    const { settings, uuid, terrain, biome, flat, squidFlat, dragonKilled, gameType, states, chunks, others, generated, born, carts } = plan;
    await fs.writeFile(path.join(work, 'config.json'), JSON.stringify({ ...settings, uuid, terrain, biome, flat, squidFlat, dragonKilled, gameType, states, chunks, others, generated, born, carts, ...BLOCKS }), { mode: 0o600 });
    const options = { signal, deadline, cwd: work };
    await run(java, ['-Xmx256m', '-XX:ActiveProcessorCount=2', '-m', 'jdk.compiler/com.sun.tools.javac.Main', '-cp', cp, '-d', work,
      ...['WorldImportItems', 'WorldImportPlayerFix', 'WorldImportTerrain', 'WorldImportMaterialize'].map((name) => path.join(here, `${name}.java`))], options);
    await fs.mkdir(destination, { mode: 0o700 }); created = true;
    for (const [name, content] of plan.checked.convertedRegions) {
      if (signal?.aborted) throw new Error('world import aborted');
      if (!content.length) continue;
      // the creatures, and a superflat Overworld's chunks, in the world; the other chunks beside, for WorldImportTerrain
      const [, folder, kind, file] = /^(.*\/)?(region|entities)\/(.*)$/.exec(name), dimension = DIMENSIONS[folder ?? ''];
      const target = kind === 'entities' || (dimension === 'overworld' && squidFlat) ? path.join(destination, name) : path.join(work, 'regions', dimension, file);
      await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      await fs.writeFile(target, content, { flag: 'wx', mode: 0o600 });
    }
    // (the picture the world list shows: the game's own file)
    const icon = plan.checked.files.get('icon.png');
    if (icon && icon.length <= 256 * 1024 && icon.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) await fs.writeFile(path.join(destination, 'icon.png'), icon, { flag: 'wx', mode: 0o600 });
    if (plan.stats.length) await fs.mkdir(path.join(destination, 'stats'));
    for (const [id, json] of plan.stats) await fs.writeFile(path.join(destination, 'stats', `${id}.json`), json, { flag: 'wx', mode: 0o600 });
    const log = await run(java, ['-Xmx1500m', '-XX:ActiveProcessorCount=4', '-cp', work + path.delimiter + cp, 'WorldImportMaterialize', work, destination], options);
    return { settings: plan.settings, leftOut: [...log.matchAll(/^LEFT OUT (.*)$/gm)].map((m) => m[1].slice(0, 200)) };
  } catch (error) {
    if (created) await fs.rm(destination, { recursive: true, force: true }).catch(() => {});
    throw error;
  } finally { await fs.rm(work, { recursive: true, force: true }).catch(() => {}); }
}
