// What a Minecraft port's private world is made with beyond its type (docs/browser-ports.md, "Minecraft ports", "Private
// worlds"; minecraft-worlds.js, tools/minecraft/worlds.mjs): the Create New World screen's customisations — a superflat
// world's layers, a single biome world's biome —, its game rules and experiments, each given to the game's dedicated
// server by its own means at the world's first start; what the game's Re-Create reads back from the world's files; its
// icon; and a running world's simulation distance, set through the server's own management protocol.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { readNbt } from './minecraft-worlds.js';

const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
/** An identifier of the game (its namespace optional: `minecraft:`). */
const ID = /^(?:[a-z0-9_.-]{1,64}:)?[a-z0-9_./-]{1,128}$/;
const fullId = (id) => (id.includes(':') ? id : `minecraft:${id}`);
/** The experiments of the game's server (its built-in feature packs, data/minecraft/datapacks/: the same in 26.3 and 26.4), in the game's order. */
export const EXPERIMENTS = ['minecart_improvements', 'redstone_experiments', 'trade_rebalance'];
/** The highest a superflat world's layers may be together (the game's DimensionType.Y_SIZE), and the most layers kept: more than a
 * preset's code has room for (its field: 1230 characters). */
const FLAT_HEIGHT = 4064, FLAT_LAYERS = 512;

/**
 * A new world's options as a player asks for them, checked: { options: { flat, biome, gameRules, experiments } } — only
 * those given —, or { error }. `flat` (a superflat world's): the game's FlatLevelGeneratorSettings { layers: [{ block,
 * height }] from the bottom up, biome, features, lakes, structure_overrides: [structure set ids] }; `biome` (a single
 * biome world's); `gameRules` { <id>: true | false | whole number }, the ones that are not the game's default;
 * `experiments`, among EXPERIMENTS. The names are the game's to know: the server drops what it does not.
 */
export function worldOptions(body) {
  const options = {};
  if (body.flat !== undefined && body.flat !== null) {
    // (no layer at all: a world of air, which the game makes too)
    const f = body.flat, layers = isObject(f) && Array.isArray(f.layers) ? f.layers : null;
    if (!layers || layers.length > FLAT_LAYERS || !layers.every((l) => isObject(l) && typeof l.block === 'string' && ID.test(l.block) && Number.isInteger(l.height) && l.height >= 0 && l.height <= FLAT_HEIGHT)
      || layers.reduce((n, l) => n + l.height, 0) > FLAT_HEIGHT || typeof f.biome !== 'string' || !ID.test(f.biome)
      || !['features', 'lakes'].every((k) => f[k] === undefined || typeof f[k] === 'boolean')
      || !(f.structure_overrides === undefined || (Array.isArray(f.structure_overrides) && f.structure_overrides.length <= 64 && f.structure_overrides.every((s) => typeof s === 'string' && ID.test(s))))) return { error: 'flat' };
    // (a layer of height 0, which the game takes in a preset's code, is none)
    options.flat = { layers: layers.filter((l) => l.height).map((l) => ({ block: fullId(l.block), height: l.height })), biome: fullId(f.biome), features: !!f.features, lakes: !!f.lakes,
      ...(f.structure_overrides ? { structure_overrides: f.structure_overrides.map(fullId) } : {}) };
  }
  if (body.biome !== undefined && body.biome !== null) {
    if (typeof body.biome !== 'string' || !ID.test(body.biome)) return { error: 'biome' };
    options.biome = fullId(body.biome);
  }
  if (body.gameRules !== undefined && body.gameRules !== null) {
    const rules = isObject(body.gameRules) ? Object.entries(body.gameRules) : null;
    if (!rules || rules.length > 200 || !rules.every(([id, v]) => /^[a-z0-9_]{1,64}$/.test(id) && (typeof v === 'boolean' || (Number.isInteger(v) && Math.abs(v) <= 2147483647)))) return { error: 'gameRules' };
    if (rules.length) options.gameRules = Object.fromEntries(rules);
  }
  if (body.experiments !== undefined && body.experiments !== null) {
    if (!Array.isArray(body.experiments) || !body.experiments.every((e) => EXPERIMENTS.includes(e))) return { error: 'experiments' };
    const chosen = EXPERIMENTS.filter((e) => body.experiments.includes(e));
    if (chosen.length) options.experiments = chosen;
  }
  return { options };
}

/**
 * The properties of server.properties that make a world so, read by the server when it makes it (its first start):
 * `generator-settings` (a superflat world's), `initial-enabled-packs` (its experiments).
 */
export const creationProperties = (world) => ({
  ...(world.type === 'flat' && world.flat ? { 'generator-settings': JSON.stringify(world.flat) } : {}),
  ...(world.experiments?.length ? { 'initial-enabled-packs': ['vanilla', ...world.experiments].join(',') } : {}),
});

/** The data pack a single biome world is made with (below): its folder in the world's datapacks/. */
const BIOME_PACK = 'orthros-single-biome';
/**
 * The dedicated server makes a single biome world of plains, and has no property for another: the world's first start
 * reads the biome from a data pack of its own, the game's world preset `single_biome_surface` with that biome (as the
 * game's PresetEditor.fixedBiomeConfigurator makes it) — kept by the world in its own settings from then on, the pack
 * removed once it has started (`dropBiomePack`).
 */
export function writeBiomePack(worldDir, biome) {
  const dir = path.join(worldDir, 'datapacks', BIOME_PACK), preset = path.join(dir, 'data', 'minecraft', 'worldgen', 'world_preset');
  fs.mkdirSync(preset, { recursive: true });
  fs.writeFileSync(path.join(dir, 'pack.mcmeta'), JSON.stringify({ pack: { description: 'Single Biome', min_format: 121, max_format: 9999 } }));
  const noise = (settings, biomeSource) => ({ type: 'minecraft:noise', settings, biome_source: biomeSource });
  fs.writeFileSync(path.join(preset, 'single_biome_surface.json'), JSON.stringify({ dimensions: {
    'minecraft:overworld': { type: 'minecraft:overworld', generator: noise('minecraft:overworld', { type: 'minecraft:fixed', biome }) },
    'minecraft:the_nether': { type: 'minecraft:the_nether', generator: noise('minecraft:nether', { type: 'minecraft:multi_noise', preset: 'minecraft:nether' }) },
    'minecraft:the_end': { type: 'minecraft:the_end', generator: noise('minecraft:end', { type: 'minecraft:the_end' }) },
  } }));
}
export const dropBiomePack = (worldDir) => fs.rmSync(path.join(worldDir, 'datapacks', BIOME_PACK), { recursive: true, force: true });

/**
 * What the game's Re-Create takes of a world from its files (CreateWorldScreen.createFromExisting: its dimensions,
 * options, rules and experiments): { flat | biome, bonusChest, gameRules: { <id>: number (a flag: 0 or 1) },
 * experiments } — only what its files say: nothing of a world never played.
 */
export function readWorldOptions(worldDir) {
  const read = (...file) => { try { return readNbt(zlib.gunzipSync(fs.readFileSync(path.join(worldDir, ...file)))); } catch { return null; } };
  const out = {}, settings = read('data', 'minecraft', 'world_gen_settings.dat')?.data, generator = settings?.dimensions?.['minecraft:overworld']?.generator;
  if (generator?.type === 'minecraft:flat' && isObject(generator.settings)) {
    // (a list the game's NBT mixes: an element in a compound of its own, its name empty; one set alone: its name)
    const s = generator.settings, sets = s.structure_overrides;
    out.flat = { layers: (s.layers ?? []).map((l) => ({ block: String(l.block), height: Number(l.height) })), biome: s.biome ?? 'minecraft:plains', features: !!s.features, lakes: !!s.lakes,
      ...(sets === undefined ? {} : { structure_overrides: [sets].flat().map((e) => e?.[''] ?? e) }) };
  } else if (generator?.biome_source?.type === 'minecraft:fixed') out.biome = generator.biome_source.biome;
  if (settings) out.bonusChest = !!settings.bonus_chest;
  const rules = read('data', 'minecraft', 'game_rules.dat')?.data;
  if (isObject(rules)) out.gameRules = Object.fromEntries(Object.entries(rules).filter(([, v]) => typeof v === 'number').map(([id, v]) => [id.replace(/^minecraft:/, ''), v]));
  const packs = read('level.dat')?.Data?.DataPacks?.Enabled;
  if (Array.isArray(packs)) out.experiments = EXPERIMENTS.filter((e) => packs.includes(e));
  return out;
}

/** A world's icon as the game takes it: a PNG of 64 × 64, 64 KB at most. */
export const ICON_BYTES = 65536;
export const isWorldIcon = (png) => png.length >= 33 && png.length <= ICON_BYTES && png.readUInt32BE(0) === 0x89504e47 && png.readUInt32BE(4) === 0x0d0a1a0a
  && png.toString('latin1', 12, 16) === 'IHDR' && png.readUInt32BE(16) === 64 && png.readUInt32BE(20) === 64;

/** The simulation distance a world runs with, in chunks: the player's (the game's option: 5 to 32), within the view distance its server sends. */
export const simulationDistance = (asked, viewDistance) => Math.min(Number.isInteger(asked) && asked >= 2 ? asked : 10, viewDistance);

/**
 * The properties of the server's management protocol (JSON-RPC over a WebSocket), on loopback, on a port it picks —
 * its log says which (`managementPort`) —: the only way to change a running server's simulation distance. `secret`: 40
 * letters and digits.
 */
export const managementProperties = (secret) => ({ 'management-server-enabled': true, 'management-server-host': '127.0.0.1', 'management-server-port': 0, 'management-server-secret': secret, 'management-server-tls-enabled': false });
export const managementPort = (log) => Number(/^Json-RPC Management connection listening on 127\.0\.0\.1:(\d+)\r?$/m.exec(String(log).replace(/^.*?\]: /gm, ''))?.[1]) || null;

/** One call of a running server's management protocol, its result; fails without an answer in `timeout` ms. */
export function managementCall({ port, secret, method, params, timeout = 5000 }) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/`, { headers: { Authorization: `Bearer ${secret}` } });
    const end = (fn, value) => { clearTimeout(timer); fn(value); ws.close(); };
    const timer = setTimeout(() => end(reject, new Error('management: no answer')), timeout);
    ws.onerror = () => end(reject, new Error('management: refused'));
    ws.onclose = () => reject(new Error('management: closed'));
    ws.onopen = () => ws.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method: `minecraft:${method}`, params }));
    ws.onmessage = ({ data }) => {
      // (the server's notifications come on the same connection)
      let answer; try { answer = JSON.parse(data); } catch { return; }
      if (answer?.id !== 1) return;
      if (answer.error) end(reject, new Error(`management: ${answer.error.message}`)); else end(resolve, answer.result);
    };
  });
}
