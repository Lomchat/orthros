// Turn a Space Squid superflat save into a NEW private-world directory: what is in it checked by the game itself (the
// WorldImport*.java helpers, on the pinned server's classes), the terrain by the layers its generator makes.
// Authentication, original ZIP retention, quotas and admission belong to the manager. This module never changes any
// existing world.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, inflateSync, gzipSync } from 'node:zlib';
import { spawn } from 'node:child_process';
import { inspectBrowserWorldZip, javaNbt, WorldImportError } from './world-import.mjs';
import { readNbt, offlineUuid, worldRequest } from '../../src/server/ports/minecraft-worlds.js';
const here = path.dirname(fileURLToPath(import.meta.url));
const need = (condition, code, detail) => { if (!condition) throw new WorldImportError(code, detail); };

function* chunksOf(checked) {
  for (const region of checked.convertedRegions.values()) {
    for (let i = 0; i < 1024; i++) {
      const loc = region.readUInt32BE(i * 4); if (!loc) continue;
      const at = (loc >>> 8) * 4096, length = region.readUInt32BE(at);
      yield readNbt(inflateSync(region.subarray(at + 5, at + 4 + length), { maxOutputLength: 2 * 1024 * 1024 }));
    }
  }
}
/** Entry `index` of a section's palette container (`min` bits at least: 4 for blocks, 1 for biomes). */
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
/**
 * The biome of Space Squid's superflat generator, read from a chunk as it made it (`sections` by Y), or null: a chunk
 * played since, or another terrain. The layers: bedrock at y 0, dirt 1-3, grass 4, air below and above; the biome is
 * the one it set at the grass — the sections under y 0 keep the default one, which says nothing.
 */
function superflatBiome(sections) {
  for (let y = -4; y < 0; y++) {
    const palette = sections.get(y)?.block_states?.palette;
    if (palette?.length !== 1 || palette[0].Name !== 'minecraft:air') return null;
  }
  const floor = sections.get(0);
  for (let y = 0; y < 5; y++) for (let i = 0; i < 256; i++) {
    if (entryAt(floor?.block_states, y * 256 + i, 4).Name !== (y === 0 ? 'minecraft:bedrock' : y === 4 ? 'minecraft:grass_block' : 'minecraft:dirt')) return null;
  }
  const biome = entryAt(floor.biomes, 16, 1);
  for (let i = 17; i < 32; i++) if (entryAt(floor.biomes, i, 1) !== biome) return null;
  return typeof biome === 'string' && /^minecraft:[a-z0-9_]+$/.test(biome) ? biome : null;
}
/** A superflat world's own settings (its level.dat's generatorOptions, since r18), as worldRequest takes them; undefined for an older one. */
const flatSettings = ({ generatorOptions: o }) => (o ? {
  layers: o.layers.map(({ block, height }) => ({ block, height })).filter(({ height }) => height !== 0), biome: o.biome ?? 'minecraft:plains', features: !!o.features, lakes: !!o.lakes,
  ...(Array.isArray(o.structure_overrides) ? { structure_overrides: o.structure_overrides } : {}),
} : undefined);
const uuidOfPlayer = (p) => {
  need(typeof p.UUIDMost === 'bigint' && typeof p.UUIDLeast === 'bigint', 'source-player');
  const h = BigInt.asUintN(64, p.UUIDMost).toString(16).padStart(16, '0') + BigInt.asUintN(64, p.UUIDLeast).toString(16).padStart(16, '0');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};

/** Exported for small source-refusal tests; no filesystem or JVM side effects. */
export function browserWorldMaterializationPlan(inputBuffer, player) {
  need(typeof player === 'string' && /^[A-Za-z0-9_]{3,16}$/.test(player), 'source-player-name');
  const uuid = offlineUuid(player), checked = inspectBrowserWorldZip(inputBuffer, uuid), { level } = checked;
  need(level.generatorName === 'flat', 'source-generator', level.generatorName);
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
  const flat = flatSettings(level);
  const requested = worldRequest({ name, seed: String(level.RandomSeed), type: 'flat', flat,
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
  // (an older world's layers are its generator's, its biome read where it made them; a world with its own settings says both)
  let biome = flat?.biome, witnessChunks = flat ? 1 : 0;
  const states = new Map(), chunks = []; // (chunks: those with block entities, their stacks and kinds checked by the game)
  for (const chunk of chunksOf(checked)) {
    need(!(chunk.entities?.length || chunk.Entities?.length), 'source-entities', chunk.entities?.[0]?.id);
    const sections = new Map(chunk.sections.map(s => [s.Y, s]));
    for (const section of chunk.sections) for (const state of section.block_states?.palette ?? []) {
      need(typeof state.Name === 'string' && Object.keys(state).every(k => ['Name', 'Properties'].includes(k)) &&
        (!state.Properties || (typeof state.Properties === 'object' && Object.values(state.Properties).every(v => typeof v === 'string'))), 'source-block-state', state?.Name);
      states.set(JSON.stringify(state), state);
    }
    const made = flat ? null : superflatBiome(sections);
    if (made) { biome ??= made; need(biome === made, 'source-flat-layout'); witnessChunks++; } // changed columns remain untouched; they do not redefine the source generator
    for (const entity of chunk.block_entities) {
      need(Number.isInteger(entity?.x) && Number.isInteger(entity.y) && Number.isInteger(entity.z) &&
        Math.floor(entity.x / 16) === chunk.xPos && Math.floor(entity.z / 16) === chunk.zPos && entity.y >= -64 && entity.y < 320, 'source-block-entity', entity?.id);
    }
    if (chunk.block_entities.length) chunks.push([chunk.xPos, chunk.zPos]);
  }
  need(witnessChunks > 0, 'source-flat-layout');
  return { checked, level, uuid, biome, gameType, states: [...states.values()], chunks, others, stats, settings: requested.world };
}

/** The conversion out of time: a loaded machine, not the world nor the disk. */
export class WorldImportTimeout extends Error { constructor() { super('world import timeout'); } }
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
      const refused = code === 3 && /^REFUSED ([a-z-]+) (.*)$/m.exec(log);
      if (stopped) reject(signal?.aborted ? new Error('world import aborted') : new WorldImportTimeout());
      else if (refused) reject(new WorldImportError(refused[1], refused[2].slice(0, 120)));
      else if (code !== 0) reject(new Error(`world import helper failed (${code}): ${log}`));
      else resolve(log);
    });
  });
}

/** Destination must not exist. Parent retains input ZIP outside this world and admits only authenticated `player`.
 * Java heap 1500m, two active processors; compiler heap256m; one 90s deadline (WorldImportTimeout), AbortSignal stops the current child. */
export async function materializeBrowserWorld(inputBuffer, stagingWorldDir, { player, java, serverDir, release, signal, deadlineMs = 90_000 } = {}) {
  const deadline = Date.now() + deadlineMs;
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
    // (gunzipped, its strings as Java reads them, gzipped again)
    const forJava = (gz) => gzipSync(javaNbt(gunzipSync(gz)));
    await fs.writeFile(path.join(work, 'source-level.dat'), forJava(plan.checked.files.get('level.dat')), { mode: 0o600 });
    await fs.writeFile(path.join(work, 'source-player.dat'), gzipSync(javaNbt(plan.checked.playerNbt)), { mode: 0o600 });
    for (const id of plan.others) await fs.writeFile(path.join(work, `${id}.dat`), forJava(plan.checked.files.get(`playerdata/${id}.dat`)), { mode: 0o600 });
    const { settings, uuid, biome, gameType, states, chunks, others } = plan;
    await fs.writeFile(path.join(work, 'config.json'), JSON.stringify({ ...settings, uuid, biome, gameType, states, chunks, others }), { mode: 0o600 });
    const options = { signal, deadline, cwd: work };
    await run(java, ['-Xmx256m', '-XX:ActiveProcessorCount=2', '-m', 'jdk.compiler/com.sun.tools.javac.Main', '-cp', cp, '-d', work,
      ...['WorldImportItems', 'WorldImportPlayerFix', 'WorldImportMaterialize'].map((name) => path.join(here, `${name}.java`))], options);
    await fs.mkdir(destination, { mode: 0o700 }); created = true;
    await fs.mkdir(path.join(destination, 'region'), { mode: 0o700 });
    for (const [name, content] of plan.checked.convertedRegions) {
      if (signal?.aborted) throw new Error('world import aborted');
      await fs.writeFile(path.join(destination, name), content, { flag: 'wx', mode: 0o600 });
    }
    if (plan.stats.length) await fs.mkdir(path.join(destination, 'stats'));
    for (const [id, json] of plan.stats) await fs.writeFile(path.join(destination, 'stats', `${id}.json`), json, { flag: 'wx', mode: 0o600 });
    await run(java, ['-Xmx1500m', '-XX:ActiveProcessorCount=2', '-cp', work + path.delimiter + cp, 'WorldImportMaterialize', work, destination], options);
    return { settings: plan.settings };
  } catch (error) {
    if (created) await fs.rm(destination, { recursive: true, force: true }).catch(() => {});
    throw error;
  } finally { await fs.rm(work, { recursive: true, force: true }).catch(() => {}); }
}
