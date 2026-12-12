// Turn only the proved Space Squid subset into a NEW private-world directory. Authentication, original ZIP
// retention, quotas and admission belong to the manager. This module never changes any existing world.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, inflateSync, gzipSync } from 'node:zlib';
import { spawn } from 'node:child_process';
import { inspectBrowserWorldZip, WorldImportError } from './world-import.mjs';
import { readNbt, offlineUuid, worldRequest } from '../../src/server/ports/minecraft-worlds.js';
const here = path.dirname(fileURLToPath(import.meta.url));
const need = (condition, code) => { if (!condition) throw new WorldImportError(code); };

function* chunksOf(checked) {
  for (const region of checked.convertedRegions.values()) {
    for (let i = 0; i < 1024; i++) {
      const loc = region.readUInt32BE(i * 4); if (!loc) continue;
      const at = (loc >>> 8) * 4096, length = region.readUInt32BE(at);
      yield readNbt(inflateSync(region.subarray(at + 5, at + 4 + length), { maxOutputLength: 2 * 1024 * 1024 }));
    }
  }
}
const blockAt = (section, index) => {
  const blocks = section?.block_states, palette = blocks?.palette;
  need(Array.isArray(palette) && palette.length > 0, 'source-flat-layout');
  if (palette.length === 1) return palette[0].Name;
  const bits = Math.max(4, Math.ceil(Math.log2(palette.length))), perLong = Math.floor(64 / bits);
  const word = blocks.data?.[Math.floor(index / perLong)];
  need(typeof word === 'bigint', 'source-flat-layout');
  const value = Number((BigInt.asUintN(64, word) >> BigInt((index % perLong) * bits)) & ((1n << BigInt(bits)) - 1n));
  need(palette[value], 'source-flat-layout'); return palette[value].Name;
};
function validateChest(entity) {
  need(entity.id === 'minecraft:chest' && Object.keys(entity).every(k => ['id', 'x', 'y', 'z', 'Items'].includes(k)), 'source-block-entity');
  need(Array.isArray(entity.Items) && entity.Items.length <= 27, 'source-block-entity');
  const slots = new Set();
  for (const item of entity.Items) {
    need(Object.keys(item).every(k => ['id', 'Slot', 'count'].includes(k)) && typeof item.id === 'string' && /^minecraft:[a-z0-9_]+$/.test(item.id), 'source-block-entity-item');
    need(Number.isInteger(item.count) && item.count > 0 && item.count <= 99 /* absolute format bound; vanilla's per-item bound is checked by Java */ &&
      Number.isInteger(item.Slot) && item.Slot >= 0 && item.Slot < 27 && !slots.has(item.Slot), 'source-block-entity-item');
    slots.add(item.Slot);
  }
}
const uuidOfPlayer = (p) => {
  need(typeof p.UUIDMost === 'bigint' && typeof p.UUIDLeast === 'bigint', 'source-player');
  const h = BigInt.asUintN(64, p.UUIDMost).toString(16).padStart(16, '0') + BigInt.asUintN(64, p.UUIDLeast).toString(16).padStart(16, '0');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};

/** Exported for small source-refusal tests; no filesystem or JVM side effects. */
export function browserWorldMaterializationPlan(inputBuffer, player) {
  need(typeof player === 'string' && /^[A-Za-z0-9_]{3,16}$/.test(player), 'source-player-name');
  const checked = inspectBrowserWorldZip(inputBuffer), level = readNbt(gunzipSync(checked.files.get('level.dat'))).Data;
  need(level.generatorName === 'flat', 'source-generator');
  need(level.GameType === 0 || level.GameType === 1, 'source-game-mode');
  need([0, 1, 2, 3].includes(level.Difficulty) && [0, 1].includes(level.allowCommands) && [0, 1].includes(level.MapFeatures), 'source-settings');
  need(level.hardcore === undefined || [0, 1].includes(level.hardcore), 'source-settings');
  need(!level.hardcore || (level.GameType === 0 && level.Difficulty === 3 && !level.allowCommands), 'source-game-mode');
  const hasSpawn = ['SpawnX', 'SpawnY', 'SpawnZ'].filter(k => level[k] !== undefined);
  need(hasSpawn.length === 0 || (hasSpawn.length === 3 && hasSpawn.every(k => Number.isInteger(level[k])) && Math.abs(level.SpawnX) <= 30_000_000 && Math.abs(level.SpawnZ) <= 30_000_000 && level.SpawnY >= -64 && level.SpawnY < 320), 'source-spawn');
  need(level.SpawnAngle === undefined || Number.isFinite(level.SpawnAngle), 'source-spawn');
  need(level.SpawnDimension === undefined || level.SpawnDimension === 'minecraft:overworld', 'source-spawn');
  need(level.GameRules && Object.keys(level.GameRules).length <= 128 && Object.entries(level.GameRules).every(([key, value]) =>
    /^[A-Za-z][A-Za-z0-9_]{0,80}$/.test(key) && typeof value === 'string' && /^(true|false|-?\d{1,10})$/.test(value)), 'source-rules');
  const requested = worldRequest({ name: level.LevelName, seed: String(level.RandomSeed), type: 'flat',
    gameMode: level.hardcore ? 'hardcore' : level.GameType === 1 ? 'creative' : 'survival', difficulty: ['peaceful', 'easy', 'normal', 'hard'][level.Difficulty],
    cheats: !!level.allowCommands, structures: !!level.MapFeatures, bonusChest: false });
  need(requested.world, 'source-settings');
  const sourceUuid = uuidOfPlayer(level.Player), uuid = offlineUuid(player);
  for (const name of checked.files.keys()) {
    const m = /^(?:playerdata|stats)\/([^/]+)\.(?:json|dat)$/.exec(name);
    need(!m || m[1] === sourceUuid, 'source-extra-players');
  }
  const portals = checked.files.get('flyingsquid-portals.json');
  need(!portals || Object.keys(JSON.parse(portals.toString('utf8'))).length === 0, 'source-portals');
  let biome, playerChunk = false, witnessChunks = 0;
  const states = new Map(), stacks = new Map();
  const px = Math.floor(level.Player.Pos[0] / 16), pz = Math.floor(level.Player.Pos[2] / 16);
  for (const chunk of chunksOf(checked)) {
    if (chunk.xPos === px && chunk.zPos === pz) playerChunk = true;
    need(!(chunk.entities?.length || chunk.Entities?.length), 'source-entities');
    const sections = new Map(chunk.sections.map(s => [s.Y, s]));
    for (const section of chunk.sections) for (const state of section.block_states?.palette ?? []) {
      need(typeof state.Name === 'string' && Object.keys(state).every(k => ['Name', 'Properties'].includes(k)) &&
        (!state.Properties || (typeof state.Properties === 'object' && Object.values(state.Properties).every(v => typeof v === 'string'))), 'source-block-state');
      states.set(JSON.stringify(state), state);
    }
    let witness = true, witnessBiome;
    for (let y = -4; y < 0; y++) {
      const section = sections.get(y), palette = section?.block_states?.palette, biomes = section?.biomes?.palette;
      if (!(palette?.length === 1 && palette[0].Name === 'minecraft:air' && biomes?.length === 1 && ['minecraft:badlands', 'minecraft:plains'].includes(biomes[0]))) witness = false;
      else { witnessBiome ??= biomes[0]; if (witnessBiome !== biomes[0]) witness = false; }
    }
    const floor = sections.get(0);
    for (let y = 0; y < 5; y++) for (let i = 0; i < 256; i++) {
      if (blockAt(floor, y * 256 + i) !== (y === 0 ? 'minecraft:bedrock' : y === 4 ? 'minecraft:grass_block' : 'minecraft:dirt')) witness = false;
    }
    if (witness) { biome ??= witnessBiome; need(biome === witnessBiome, 'source-flat-layout'); witnessChunks++; } // changed columns remain untouched; they do not redefine the source generator
    for (const entity of chunk.block_entities) {
      need(Number.isInteger(entity.x) && Number.isInteger(entity.y) && Number.isInteger(entity.z) &&
        Math.floor(entity.x / 16) === chunk.xPos && Math.floor(entity.z / 16) === chunk.zPos && entity.y >= -64 && entity.y < 320, 'source-block-entity');
      need(blockAt(sections.get(Math.floor(entity.y / 16)), (entity.y & 15) * 256 + (entity.z & 15) * 16 + (entity.x & 15)) === 'minecraft:chest', 'source-block-entity');
      validateChest(entity);
      for (const { id, count } of entity.Items) stacks.set(`${id}/${count}`, { id, count });
    }
  }
  need(playerChunk, 'source-player-chunk');
  need(witnessChunks > 0, 'source-flat-layout');
  return { checked, level, sourceUuid, uuid, biome, states: [...states.values()], stacks: [...stacks.values()], settings: requested.world };
}

function run(command, args, { signal, deadline, cwd }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new Error('world import aborted')); return; }
    const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '', stopped = false;
    const append = b => { log = (log + b.toString()).slice(-16384); };
    child.stdout.on('data', append); child.stderr.on('data', append);
    const kill = () => { stopped = true; child.kill('SIGKILL'); };
    const timer = setTimeout(kill, Math.max(1, deadline - Date.now()));
    signal?.addEventListener('abort', kill, { once: true });
    child.once('error', error => reject(error));
    child.once('close', code => {
      clearTimeout(timer); signal?.removeEventListener('abort', kill);
      if (stopped) reject(new Error(signal?.aborted ? 'world import aborted' : 'world import timeout'));
      else if (code !== 0) {
        if (/unsupported browser player:/.test(log)) reject(new WorldImportError('source-player'));
        else if (/unsupported browser block state:/.test(log)) reject(new WorldImportError('source-block-state'));
        else if (/unsupported browser rules:/.test(log)) reject(new WorldImportError('source-rules'));
        else reject(new Error(`world import helper failed (${code}): ${log}`));
      } else resolve(log);
    });
  });
}

/** Destination must not exist. Parent retains input ZIP outside this world and admits only authenticated `player`.
 * Java heap 1500m, two active processors; compiler heap256m; one 90s deadline, AbortSignal stops the current child. */
export async function materializeBrowserWorld(inputBuffer, stagingWorldDir, { player, java, serverDir, release, signal } = {}) {
  const deadline = Date.now() + 90_000;
  need(release?.version === '26.3' && release.dataVersion === 5023, 'source-target-version');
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
    await fs.writeFile(path.join(work, 'source-level.dat'), plan.checked.files.get('level.dat'), { mode: 0o600 });
    await fs.writeFile(path.join(work, 'source-player.dat'), gzipSync(plan.checked.playerNbt), { mode: 0o600 });
    await fs.writeFile(path.join(work, 'config.json'), JSON.stringify({ ...plan.settings, uuid: plan.uuid, biome: plan.biome, states: plan.states, stacks: plan.stacks }), { mode: 0o600 });
    const options = { signal, deadline, cwd: work };
    await run(java, ['-Xmx256m', '-XX:ActiveProcessorCount=2', '-m', 'jdk.compiler/com.sun.tools.javac.Main', '-cp', cp, '-d', work,
      path.join(here, 'WorldImportPlayerFix.java'), path.join(here, 'WorldImportMaterialize.java')], options);
    await fs.mkdir(destination, { mode: 0o700 }); created = true;
    await fs.mkdir(path.join(destination, 'region'), { mode: 0o700 });
    for (const [name, content] of plan.checked.convertedRegions) {
      if (signal?.aborted) throw new Error('world import aborted');
      await fs.writeFile(path.join(destination, name), content, { flag: 'wx', mode: 0o600 });
    }
    const stats = plan.checked.files.get(`stats/${plan.sourceUuid}.json`);
    if (stats) { await fs.mkdir(path.join(destination, 'stats')); await fs.writeFile(path.join(destination, 'stats', `${plan.uuid}.json`), stats, { flag: 'wx', mode: 0o600 }); }
    await run(java, ['-Xmx1500m', '-XX:ActiveProcessorCount=2', '-cp', work + path.delimiter + cp, 'WorldImportMaterialize',
      path.join(work, 'source-level.dat'), path.join(work, 'source-player.dat'), path.join(work, 'config.json'), destination], options);
    return { settings: plan.settings };
  } catch (error) {
    if (created) await fs.rm(destination, { recursive: true, force: true }).catch(() => {});
    throw error;
  } finally { await fs.rm(work, { recursive: true, force: true }).catch(() => {}); }
}
