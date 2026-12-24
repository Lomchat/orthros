// The Minecraft ports' private worlds (docs/browser-ports.md, "Minecraft ports", "Private worlds"): an Orthros
// account's single player runs on Mojang's own dedicated server of the game — vanilla, the version the web client speaks —
// one JVM per world, started when its owner plays it and stopped once they have left it (tools/minecraft/worlds.mjs,
// unit tools/minecraft/orthros-minecraft@.service), its files kept by Orthros for that account. The client lists,
// creates and joins them through this server (`minecraftWorlds`: /api/minecraft/<manifest>/worlds…, asked of the
// worlds' manager on 127.0.0.1), and joins one as it joins any server, through the gateway (minecraft.js), at the
// address `w-<world id>.<manifest>:443` — which the gateway opens for the world's owner only. A guest account (D173: no
// name yet) has its own too, fewer (the manifest's `worlds.guest`; without it, none: the client's own single player in
// the browser), played under a name made of its id (`guestPlayer`). The worlds follow the account: named, it keeps
// them; merged into another, they are the other's; deleted, they are gone (`followAccounts`). Nothing here names a
// world, a server or a game version: the manifest's `minecraft.worlds` does.
import crypto from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import zlib from 'node:zlib';
import { managerRequest } from './goldsrc.js';
import { sameOrigin } from '../request-origin.js';
import { ownersOf } from './minecraft.js';
import { worldLanguage } from './minecraft-world-texts.js';
import { readWorldUpload, WORLD_IMPORT_MS } from './minecraft-world-upload.js';
import { creationProperties, ICON_BYTES, isWorldIcon, managementProperties, simulationDistance, worldOptions } from './minecraft-world-options.js';

const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const ID = /^[a-z0-9][a-z0-9._-]*$/;
/** A world's id: 12 hexadecimal digits. */
export const WORLD_ID = /^[0-9a-f]{12}$/;
/** A player's name as the game takes it in offline mode (minecraft.js NAME). */
export const WORLD_PLAYER = /^[A-Za-z0-9_]{3,16}$/;
/** The world types the game's own world creation offers (its `level-type`), the debug one aside. */
export const WORLD_TYPES = { normal: 'minecraft:normal', flat: 'minecraft:flat', large_biomes: 'minecraft:large_biomes', amplified: 'minecraft:amplified', single_biome_surface: 'minecraft:single_biome_surface' };
export const GAME_MODES = ['survival', 'hardcore', 'creative'];
export const DIFFICULTIES = ['peaceful', 'easy', 'normal', 'hard'];
/** The most worlds running at once a manifest may ask for (one JVM each: ~2 GB of the shared machine). */
export const MAX_RUNNING = 6;

/**
 * What is wrong with a version's `minecraft.worlds` (absent: no private worlds), or null: `server` (the dedicated
 * server's release in data/engines/, tools/minecraft/install-server.mjs), `clientVersion` (the client's version that
 * joins it: its protocol), `control` (the manager's HTTP port on 127.0.0.1), `ports` [first, last] (the running worlds'
 * game ports; each one's console, RCON, on its port + 100), `maxRunning`, `maxWorlds` (an account's), `quotaMB` (an
 * account's disk), `heapMB` (each JVM's heap), `idleSeconds`, `viewDistance`, `guest` { maxWorlds, quotaMB } (a guest
 * account's, in their place; absent: no private world for guests), `browserWorlds` (false: single player here only — the
 * client offers no world of the browser, minecraft.js clientConfig; true when absent).
 */
export function worldsProblem(w, servers = []) {
  if (w === undefined) return null;
  const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
  if (!isObject(w) || !ID.test(w.server ?? '')) return 'minecraft.worlds.server doit nommer la release du serveur dans data/engines/ (tools/minecraft/install-server.mjs)';
  if (typeof w.clientVersion !== 'string' || !/^\d{1,2}\.\d{1,2}(\.\d{1,2})?$/.test(w.clientVersion)) return 'minecraft.worlds.clientVersion : la version du client qui rejoint ce serveur (« 26.1 » : son protocole)';
  const [first, last] = Array.isArray(w.ports) ? w.ports : [];
  if (!int(w.control, 1024, 65535) || !int(first, 1024, 65435) || !int(last, first, first + 63) || (w.control >= first && w.control <= last + 100)
    || servers.some((s) => (s.port >= first && s.port <= last) || (s.port >= first + 100 && s.port <= last + 100) || s.port === w.control))
    return 'minecraft.worlds : control (port du gestionnaire) et ports [premier, dernier] (64 au plus ; leurs consoles RCON sur port + 100), distincts des serveurs';
  if (!int(w.maxRunning ?? 4, 1, MAX_RUNNING) || !int(w.maxWorlds ?? 10, 1, 100) || !int(w.quotaMB ?? 2048, 64, 65536) || !int(w.heapMB ?? 1280, 512, 4096)
    || !int(w.idleSeconds ?? 300, 30, 3600) || !int(w.viewDistance ?? 8, 3, 32))
    return `minecraft.worlds : maxRunning (1-${MAX_RUNNING}), maxWorlds (1-100), quotaMB (64-65536), heapMB (512-4096), idleSeconds (30-3600), viewDistance (3-32)`;
  if (w.browserWorlds !== undefined && typeof w.browserWorlds !== 'boolean') return 'minecraft.worlds.browserWorlds : true ou false (false : pas de monde dans le navigateur)';
  if (w.guest !== undefined && !(isObject(w.guest) && int(w.guest.maxWorlds ?? GUEST_WORLDS.maxWorlds, 1, 100) && int(w.guest.quotaMB ?? GUEST_WORLDS.quotaMB, 64, 65536)))
    return 'minecraft.worlds.guest : { maxWorlds (1-100), quotaMB (64-65536) }, ceux d’un compte invité (absent : pas de monde privé pour les invités)';
  return null;
}

/** A guest account's worlds and disk, where `worlds.guest` says none. */
const GUEST_WORLDS = { maxWorlds: 3, quotaMB: 512 };
/** The worlds' settings a manifest gives, its defaults filled in. */
export const worldsSettings = (w) => ({ maxRunning: 4, maxWorlds: 10, quotaMB: 2048, heapMB: 1280, idleSeconds: 300, viewDistance: 8, ...w, guest: { ...GUEST_WORLDS, ...w.guest } });

/**
 * The name a guest account (D173: it has none) plays its private worlds with — "Invite" and 10 digits and letters made of
 * the account's id: the game's (WORLD_PLAYER), always the same, so its inventory stays its own. Only there: on a server
 * a player has the name they chose (minecraft.js nameRegistry). A guest account named since plays with its chosen name,
 * its inventory moved to it (tools/minecraft/worlds.mjs movePlayer, as after any change of name).
 */
export const guestPlayer = (userId) => {
  const n = BigInt(`0x${crypto.createHash('sha256').update(`orthros-guest:${userId}`).digest('hex')}`) % 36n ** 10n;
  return `Invite${n.toString(36).padStart(10, '0')}`;
};
/** Whether `name` has a `guestPlayer`'s form (the game's same player whatever the case): nobody's to choose (minecraft.js nameRegistry). */
export const isGuestPlayer = (name) => /^invite[0-9a-z]{10}$/i.test(name);

/**
 * The version and world an address names — `w-<id>.<version>`, a port or not: a world's address as the client joins it
 * (`w-<id>.<version>:443`, the gateway's name for it, as a server's) — on a version with private worlds, or null.
 */
export function worldAt(getManifest, host) {
  const m = /^w-([0-9a-f]{12})\.([a-z0-9][a-z0-9._-]*?)(?::\d{1,5})?$/.exec(typeof host === 'string' ? host : '');
  if (!m) return null;
  const man = getManifest(m[2]), mc = man?.runtime === 'minecraft' ? man.minecraft : null;
  return mc?.worlds ? { version: m[2], mc, id: m[1] } : null;
}

/** Plain text a player gave: trimmed, without control characters, at most `max` characters, or null. */
const text = (v, max) => (typeof v === 'string' && !/\p{C}/u.test(v) && v.trim().length <= max ? v.trim() : null);

/**
 * A new world as a player asks for it (the game's world creation): { world: { name, seed, type, gameMode, difficulty,
 * cheats, structures, bonusChest } } — the game's defaults where a field is absent: survival, normal, commands allowed
 * in creative only, structures, no bonus chest; hardcore is hard, without commands nor bonus chest —, and what it is
 * customised with (worldOptions: flat, biome, gameRules, experiments), or { error }.
 */
export function worldRequest(body) {
  if (!isObject(body)) return { error: 'json' };
  const name = text(body.name ?? '', 64), seed = text(body.seed ?? '', 64);
  // ('worldName': not 'name', the account's want of a player name)
  if (!name) return { error: 'worldName' };
  if (seed === null) return { error: 'seed' };
  const type = body.type ?? 'normal', gameMode = body.gameMode ?? 'survival';
  if (!Object.hasOwn(WORLD_TYPES, type)) return { error: 'type' };
  if (!GAME_MODES.includes(gameMode)) return { error: 'gameMode' };
  const difficulty = gameMode === 'hardcore' ? 'hard' : body.difficulty ?? 'normal';
  if (!DIFFICULTIES.includes(difficulty)) return { error: 'difficulty' };
  for (const k of ['cheats', 'structures', 'bonusChest']) if (body[k] !== undefined && typeof body[k] !== 'boolean') return { error: k };
  const { options, error } = worldOptions(body);
  if (error) return { error };
  return { world: { name, seed, type, gameMode, difficulty, ...options, cheats: gameMode === 'hardcore' ? false : body.cheats ?? gameMode === 'creative', structures: body.structures ?? true, bonusChest: gameMode === 'hardcore' ? false : body.bonusChest ?? false } };
}

/** The game's UUID of a player in offline mode: Java's UUID.nameUUIDFromBytes("OfflinePlayer:" + name) (MD5, version 3). */
export function offlineUuid(name) {
  const b = crypto.createHash('md5').update(`OfflinePlayer:${name}`, 'utf8').digest();
  b[6] = (b[6] & 0x0f) | 0x30; b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * A string of an NBT document: Java's "modified UTF-8" (a character above U+FFFF as two surrogates of three bytes each,
 * U+0000 as C0 80), which the client writes since r18; plain 4-byte UTF-8, as earlier worlds have it, is read as well.
 */
export function decodeModifiedUtf8(buf, from, to) {
  let plain = true;
  for (let i = from; i < to; i++) if (buf[i] === 0xc0 || buf[i] === 0xed) { plain = false; break; }
  if (plain) return buf.toString('utf8', from, to);
  let out = '';
  for (let i = from; i < to;) {
    const b = buf[i];
    if (b < 0x80) { out += String.fromCharCode(b); i++; }
    else if ((b & 0xe0) === 0xc0 && i + 1 < to) { out += String.fromCharCode((b & 0x1f) << 6 | buf[i + 1] & 0x3f); i += 2; }
    else if ((b & 0xf0) === 0xe0 && i + 2 < to) { out += String.fromCharCode((b & 0x0f) << 12 | (buf[i + 1] & 0x3f) << 6 | buf[i + 2] & 0x3f); i += 3; }
    else { const n = (b & 0xf8) === 0xf0 ? 4 : 1; out += buf.toString('utf8', i, Math.min(i + n, to)); i += n; }
  }
  return out;
}

/**
 * A document of the game's Named Binary Tags (NBT: big-endian, uncompressed), its root compound as plain values —
 * compounds objects, lists arrays, longs BigInts, byte arrays Buffers, int and long arrays arrays. A truncated or
 * malformed one throws.
 */
export function readNbt(buf) {
  let at = 0;
  const take = (n) => { if (n < 0 || at + n > buf.length) throw new Error('nbt: truncated'); const from = at; at += n; return from; };
  const str = () => { const n = buf.readUInt16BE(take(2)); const from = take(n); return decodeModifiedUtf8(buf, from, at); };
  const payload = (type, depth) => {
    if (depth > 512) throw new Error('nbt: too deep');
    switch (type) {
      case 1: return buf.readInt8(take(1));
      case 2: return buf.readInt16BE(take(2));
      case 3: return buf.readInt32BE(take(4));
      case 4: return buf.readBigInt64BE(take(8));
      case 5: return buf.readFloatBE(take(4));
      case 6: return buf.readDoubleBE(take(8));
      case 7: { const n = buf.readInt32BE(take(4)); return buf.subarray(take(n), at); }
      case 8: return str();
      case 9: { const t = buf.readUInt8(take(1)), n = buf.readInt32BE(take(4)), out = []; for (let i = 0; i < n; i++) out.push(payload(t, depth + 1)); return out; }
      case 10: { const out = {}; for (let t = buf.readUInt8(take(1)); t !== 0; t = buf.readUInt8(take(1))) { const name = str(); out[name] = payload(t, depth + 1); } return out; }
      case 11: { const n = buf.readInt32BE(take(4)), out = []; for (let i = 0; i < n; i++) out.push(buf.readInt32BE(take(4))); return out; }
      case 12: { const n = buf.readInt32BE(take(4)), out = []; for (let i = 0; i < n; i++) out.push(buf.readBigInt64BE(take(8))); return out; }
      default: throw new Error(`nbt: tag type ${type}`);
    }
  };
  if (buf.readUInt8(take(1)) !== 10) throw new Error('nbt: the root is not a compound');
  str();
  return payload(10, 0);
}

/**
 * The game's version of a world from its level.dat (gzipped NBT, as the game writes it): { dataVersion, name,
 * lastPlayed } — its Data.DataVersion, the version a world's data is in (DataFixers upgrade anything older when they
 * read it), Data.Version.Name, the release it was last played on (the game's world list shows it), and Data.LastPlayed
 * (ms, written at each save: null without it) —, or null when it has none.
 */
export function levelDatVersion(gz) {
  const data = readNbt(zlib.gunzipSync(gz)).Data;
  if (!isObject(data) || !Number.isInteger(data.DataVersion)) return null;
  return { dataVersion: data.DataVersion, name: typeof data.Version?.Name === 'string' ? data.Version.Name : null,
    lastPlayed: typeof data.LastPlayed === 'bigint' ? Number(data.LastPlayed) : null };
}

/**
 * The dedicated server's own status lines while it upgrades a world (--forceUpgrade: its log's `{}`, the WorldUpgrader
 * status in the server's language, en_us) and the game's keys of them (OptimizeWorldScreen shows the same status, in
 * the player's language).
 */
export const UPGRADE_STATUS = {
  'Counting chunks...': 'optimizeWorld.stage.counting',
  'Failed! :(': 'optimizeWorld.stage.failed',
  'Finishing up...': 'optimizeWorld.stage.finished',
  'Upgrading all chunks...': 'optimizeWorld.stage.upgrading.chunks',
  'Upgrading all entities...': 'optimizeWorld.stage.upgrading.entities',
  'Upgrading all points of interest...': 'optimizeWorld.stage.upgrading.poi',
  'Finishing up upgrading chunks...': 'optimizeWorld.stage.finished.chunks',
  'Finishing up upgrading entities...': 'optimizeWorld.stage.finished.entities',
  'Finishing up upgrading points of interest...': 'optimizeWorld.stage.finished.poi',
};

/**
 * Where a world's server is in its start, from its log (logs/latest.log of this start): { stage, progress, optimize }
 * — stage 'upgrade' while the game's file fixer upgrades an older world's files (its "Upgrading progress: N%"),
 * 'optimize' while --forceUpgrade upgrades every chunk (`optimize`: { status — the game's key —, done, total, percent,
 * finished, failed }: its "N% completed (done / total chunks)..."; `finished` once the upgrader has logged its end, which
 * it does only when it went through — its failure is "Error upgrading world", after which the server starts all the
 * same —), 'spawn' while it prepares the spawn area ("Preparing spawn area: N%"), null before any of them; `progress`
 * the stage's percentage.
 */
export function serverLogProgress(log) {
  let stage = null, progress = 0, optimize;
  for (const line of String(log).split('\n')) {
    const text = /\]: (.*?)\r?$/.exec(line)?.[1];
    if (text === undefined) continue;
    let m;
    if (/^Starting upgrade for world /.test(text)) { stage = 'upgrade'; progress = 0; }
    else if (stage === 'upgrade' && (m = /^Upgrading progress: (\d+)%$/.exec(text))) progress = Number(m[1]);
    else if (text === 'Forcing world upgrade!') { stage = 'optimize'; progress = 0; optimize = { status: 'optimizeWorld.stage.counting', done: 0, total: 0, percent: 0, finished: false, failed: false }; }
    else if ((m = /^Preparing spawn area: (\d+)%$/.exec(text))) { stage = 'spawn'; progress = Number(m[1]); }
    // (a failed upgrader's later lines change nothing)
    else if (optimize?.failed) continue;
    // (WorldUpgrader's thread died — its uncaught exception's handler: status FAILED, finished —; --forceUpgrade's loop
    // leaves without logging that status)
    else if (optimize && (text === 'Error upgrading world' || text === 'Failed! :(')) Object.assign(optimize, { failed: true, status: 'optimizeWorld.stage.failed' });
    else if (stage === 'optimize' && Object.hasOwn(UPGRADE_STATUS, text)) optimize.status = UPGRADE_STATUS[text];
    else if (stage === 'optimize' && (m = /^(\d+)% completed \((\d+) \/ (\d+) chunks\)\.\.\.$/.exec(text))) {
      Object.assign(optimize, { percent: Number(m[1]), done: Number(m[2]), total: Number(m[3]) });
      progress = optimize.percent;
    } else if (optimize && /^World optimization finished after /.test(text)) {
      // (every chunk gone through: its last count is not logged)
      Object.assign(optimize, { finished: true, status: 'optimizeWorld.stage.finished', done: optimize.total, percent: 100 });
      progress = 100;
    }
  }
  return { stage, progress, ...(optimize ? { optimize } : {}) };
}

/** The game's name of a world's backup (LevelStorageAccess.makeWorldBackup): yyyy-MM-dd_HH-mm-ss_<folder>.zip, local time. */
export const backupFileName = (folder, date = new Date()) => {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}_${folder}.zip`;
};

/** A Java .properties file: each value escaped as Properties.store does (backslashes, separators, non-ASCII as \uXXXX). */
export const propertiesText = (entries) => Object.entries(entries).map(([k, v]) => `${k}=${String(v).replace(/[\\:=#!]/g, (c) => `\\${c}`).replace(/^ /, '\\ ')
  .replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)}`).join('\n') + '\n';

/** A player who does nothing this long gives their world's place back (the server's own "You have been idle for too long!"). */
const IDLE_MINUTES = 60;

/**
 * A world's server.properties: the dedicated server as close to the game's own single player as it goes — on
 * 127.0.0.1 only (the gateway is the way in), offline mode (Orthros checks the name), no spawn protection, no flight
 * kick, command blocks working, the world paused once nobody is in it, its console (RCON) on loopback for the manager —,
 * with the world's own settings (seed, type, mode, difficulty, structures). `cheats` is ops.json's, not a property:
 * the owner's entry there is of level 4; a player made an operator otherwise (Open to LAN's guests, /op) gets
 * `op-permission-level` 2, the game's gameplay commands — not the dedicated server's /ban, /op, /whitelist, /stop,
 * /transfer, which the game's own LAN world never has. `simulation`: the player's Simulation Distance, in chunks;
 * `managementSecret`: the server's management protocol on, for a change of it while it runs (minecraft-world-options.js).
 */
export function serverProperties(world, { port, rconPort, rconPassword, viewDistance = 8, motd = world.name, simulation, managementSecret }) {
  return propertiesText({
    'server-ip': '127.0.0.1', 'server-port': port, 'online-mode': false, 'enforce-secure-profile': false, 'prevent-proxy-connections': false,
    'enable-rcon': true, 'rcon.port': rconPort, 'rcon.password': rconPassword, 'broadcast-rcon-to-ops': false, 'broadcast-console-to-ops': false,
    'enable-status': true, 'hide-online-players': false, 'log-ips': false, 'enable-query': false,
    ...(managementSecret ? managementProperties(managementSecret) : { 'management-server-enabled': false }),
    'level-name': 'world', 'level-seed': world.seed ?? '', 'level-type': WORLD_TYPES[world.type] ?? WORLD_TYPES.normal, 'generate-structures': world.structures !== false,
    ...creationProperties(world),
    gamemode: world.gameMode === 'creative' ? 'creative' : 'survival', 'force-gamemode': false, hardcore: world.gameMode === 'hardcore',
    difficulty: world.gameMode === 'hardcore' ? 'hard' : world.difficulty ?? 'normal',
    'spawn-protection': 0, 'allow-flight': true, 'enable-command-block': true, 'op-permission-level': 2, 'player-idle-timeout': IDLE_MINUTES,
    // (no watchdog: it kills a server whose tick lasts 60 s — a large TNT blast —, where the game's own single player
    // freezes and goes on; a server that hangs for good is the manager's to stop)
    'max-tick-time': -1,
    'max-players': 8, 'white-list': true, 'enforce-whitelist': true, 'pause-when-empty-seconds': 60,
    'view-distance': viewDistance, 'simulation-distance': simulationDistance(simulation, viewDistance), motd: motd.slice(0, 59),
  });
}

/** A JVM's resident memory counted for a heap of `heapMB`: its heap and 60 % more (ZGC, all of the heap from the start: 1.98 GB measured with 1280 MB after 15 minutes over new land). */
export const JVM_SHARE = 1.6;
const jvmMB = (heapMB) => heapMB * JVM_SHARE;

/** Whether one more world may start: null, or why not — 'full' (`maxRunning` running), 'memory' (the machine's floor). */
export function admission({ running, maxRunning, availableMB, heapMB, floorMB = 16384 }) {
  if (running >= maxRunning) return 'full';
  if (availableMB - jvmMB(heapMB) < floorMB) return 'memory';
  return null;
}

/**
 * How many worlds may run at once under a memory limit of `limitMB` (the manager's unit's MemoryMax; Infinity: none):
 * `maxRunning`, or fewer when their JVMs — and 512 MB for the manager and zip — would not fit (the kernel would kill one).
 */
export const runningFit = ({ maxRunning, heapMB, limitMB }) => Math.max(0, Math.min(maxRunning, Math.floor((limitMB - 512) / jvmMB(heapMB))));

/**
 * A console of the game's server (its RCON protocol: little-endian length, id, type, text, two zero bytes) on
 * `host`:`port`: a promise of { command(text) → promise of its answer, close(), closed }, logged in with `password`.
 * Commands go one at a time; one not answered `commandTimeout` ms after it was sent (its own `wait`; the login:
 * `timeout`) ends the connection; a connection lost fails them, and each one asked after it.
 */
export function rconClient({ port, password, host = '127.0.0.1', timeout = 10000, commandTimeout = timeout }) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    let buf = Buffer.alloc(0), id = 0, waiting = null, chain = Promise.resolve(), ready = false, closed = false;
    const frame = (rid, type, body) => { const b = Buffer.from(body, 'utf8'), out = Buffer.alloc(14 + b.length); out.writeInt32LE(10 + b.length, 0); out.writeInt32LE(rid, 4); out.writeInt32LE(type, 8); b.copy(out, 12); return out; };
    const fail = (error) => { closed = true; const w = waiting; waiting = null; w?.reject(error); if (!ready) reject(error); };
    socket.setTimeout(timeout, () => { if (!ready) socket.destroy(new Error('rcon: no answer')); });
    socket.on('error', fail);
    socket.on('close', () => fail(new Error('rcon: closed')));
    socket.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 4 && buf.length >= 4 + buf.readInt32LE(0)) {
        const len = buf.readInt32LE(0), rid = buf.readInt32LE(4), body = buf.subarray(12, 4 + len - 2).toString('utf8');
        buf = buf.subarray(4 + len);
        const w = waiting; waiting = null;
        if (w) { if (rid === -1) w.reject(new Error('rcon: refused')); else w.resolve(body); }
      }
    });
    const send = (type, body, wait) => new Promise((ok, ko) => {
      if (closed) { ko(new Error('rcon: closed')); return; }
      const late = wait === Infinity ? null : setTimeout(() => socket.destroy(new Error('rcon: no answer')), wait);
      waiting = { resolve: (v) => { clearTimeout(late); ok(v); }, reject: (e) => { clearTimeout(late); ko(e); } }; socket.write(frame(++id, type, body));
    });
    socket.on('connect', () => {
      send(3, password, timeout).then(() => {
        ready = true;
        resolve({
          command: (cmd, wait = commandTimeout) => (chain = chain.catch(() => {}).then(() => send(2, cmd, wait))),
          close: () => socket.destroy(),
          get closed() { return closed; },
        });
      }, reject);
    });
  });
}

/** A streamed answer of the worlds' manager (an export): its status and headers, its body piped to `res`. */
export function managerStream(port, where, res) {
  return new Promise((resolve, reject) => {
    let ended = false;
    const req = http.get({ host: '127.0.0.1', port, path: where, timeout: 60000 }, (up) => {
      const headers = { 'Cache-Control': 'no-store' };
      for (const h of ['content-type', 'content-disposition']) if (up.headers[h]) headers[h] = up.headers[h];
      res.writeHead(up.statusCode ?? 502, headers);
      up.pipe(res); up.on('end', () => { ended = true; resolve(); }); up.on('error', reject);
    });
    // (the download given up, before the manager's answer or during it: the manager's request ended too — it stops its
    // zip and turns the world's saving back on)
    res.on('close', () => { if (!ended) req.destroy(); });
    req.on('timeout', () => req.destroy(new Error('timeout'))); req.on('error', reject);
  });
}

/** Upload to the manager on loopback. A conversion can take longer than a JSON request. */
function managerImport(port, params, bytes, signal) {
  const query = new URLSearchParams(params);
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, path: `/worlds/import?${query}`, method: 'POST', timeout: WORLD_IMPORT_MS + 30_000, signal,
      headers: { 'Content-Type': 'application/zip', 'Content-Length': bytes.length },
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        body += chunk;
        if (body.length > 16_384) res.destroy(new Error('world import: invalid manager response'));
      });
      res.on('error', reject);
      res.on('end', () => {
        try { resolve([res.statusCode, JSON.parse(body)]); } catch (error) { reject(error); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('world import: manager timeout')));
    req.on('error', reject);
    req.end(bytes);
  });
}

/**
 * /api/minecraft/<manifest>/worlds…, for a signed-in player (`identify`: an Orthros account, a guest one — `guest` —
 * where the manifest's `worlds.guest` says so; else 401 — the client's own single player is theirs), asked of the
 * version's worlds' manager (tools/minecraft/worlds.mjs, on 127.0.0.1:<worlds.control>) for that account — told each time
 * whether it is a guest's, whose limits are its own —, the game in its library:
 *   GET    worlds                  { worlds: [...], usage, maxWorlds, running, maxRunning, clientVersion }
 *   POST   worlds { name, seed, type, gameMode, difficulty, cheats, structures, bonusChest, flat, biome, gameRules,
 *                  experiments }   201 { world } (worldRequest)
 *   POST   worlds/import           a browser world's application/zip export, copied into a new private world: 201 { world },
 *                                  or 422 { error: importUnsupported, reason, detail } (what stands in the way and its
 *                                  name: tools/minecraft/world-import.mjs refusalReason), 413 importSize, 408 importUpload;
 *                                  202 { importing: true } when it takes longer than `importAnswerMs` (a proxy on the way
 *                                  gives a request up after 100 s): the copy goes on, then
 *   GET    worlds/import           that copy: 202 { importing: true } while it lasts, its answer as above (once), 404 none
 *   GET    worlds/<id>             { world } (its state while it starts: starting, running, stopped, failed)
 *   PATCH  worlds/<id> { name }    renamed
 *   DELETE worlds/<id>             gone, files and all
 *   GET    worlds/<id>/options     { flat, biome, gameRules, experiments, bonusChest }: what Re-Create takes of it, as its
 *                                  files have it (minecraft-world-options.js readWorldOptions)
 *   GET, PUT, DELETE worlds/<id>/icon   its icon (image/png, 64 × 64), as the game keeps one: taken by the client at its
 *                                  first play; its world says the time it was taken (`icon`)
 *   POST   worlds/<id>/simulation { distance }   the player's Simulation Distance, at once while it runs
 *   POST   worlds/<id>/play { simulationDistance, language }   its server started for the player's name (202, then GET until
 *                                  running), or 503 { error: full | memory }, 409 { error: quota } (the account's disk);
 *                                  `language`: the client's, for what the world's manager says in the chat
 *   POST   worlds/<id>/pause { paused, page, n }   the game's pause menu: the world stopped, its player too, while open — not
 *                                  while it is open to LAN (the game pauses no world others play) —; `page`, `n`: a page's
 *                                  requests in order
 *   POST   worlds/<id>/save { quit }      saved (save-all); quit: stopped a minute later unless joined again
 *   POST   worlds/<id>/optimize { backup, eraseCache }   the game's Optimize World: every chunk upgraded to the
 *                                  server's version (202, then GET: its `optimize` progress until it is stopped again)
 *   GET    worlds/<id>/export      the world as a zip (the game's own folder; 409 busy while another export of it runs)
 * Changes need the page's origin. `lookup(version, id, owner)`: the owner's running world, { port, player } — the name it
 * was started for, the one its server lets in — (the gateway's question, its player on their way in: its pause ends, and
 * no stop is counted any more), or null. `followAccounts(gone, versions)`: the
 * worlds of the accounts merged or deleted. Open to LAN (minecraft-lan.js): `world(version, id, owner)` (the world as the manager tells it,
 * null when it cannot), `publish(version, id, owner, { gameMode, commands })` ([status, answer] of the manager's
 * /worlds/<id>/lan) and `admit(version, id, owner, player)` (a guest let in — its name on the world's whitelist —: { port },
 * or { error } — 'host': the name its own player has there, 'closed' —; player null: the game's status request).
 * `handle(req, res, url)` answers or returns false.
 */
export function minecraftWorlds({ getManifest, registry, identify = () => undefined, allowed = () => true, request = managerRequest, stream = managerStream, now = () => Date.now(), importAnswerMs = 45_000 }) {
  const busy = new Set(), recent = new Map();
  // (the browser worlds being sent or waiting: each holds its ZIP in memory; converted one at a time, in turn — a slow
  // upload keeps no one else's waiting)
  const MAX_UPLOADS = 3;
  let uploads = 0, converting = Promise.resolve();
  // (the copies that outlived their request, by manifest and account: { answer: null until it is there })
  const copies = new Map();
  const handle = (req, res, url) => {
    const m = /^\/api\/minecraft\/([^/]+)\/worlds(?:\/(import)|\/([0-9a-f]{12})(?:\/(play|pause|save|export|optimize|options|icon|simulation))?)?$/.exec(url.pathname);
    if (!m) return false;
    const [, versionId, upload, id, action] = m;
    const send = (code, body) => {
      if (res.destroyed) return;
      const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
      if (upload && !req.complete) headers.Connection = 'close';
      res.writeHead(code, headers);
      res.end(JSON.stringify(body));
    };
    const version = decodeURIComponent(versionId), man = getManifest(version), mc = man?.runtime === 'minecraft' ? man.minecraft : null;
    if (!mc?.worlds) { send(404, { error: 'none' }); return true; }
    const user = identify(req);
    if (!user || (user.guest && (!mc.worlds.guest || mc.guests === false))) { send(401, { error: 'signin' }); return true; }
    // (a game in the player's library only: a world costs this machine a JVM and its disk)
    if (!allowed(req, version)) { send(403, { error: 'library' }); return true; }
    const owner = `u:${user.id}`, guest = !!user.guest, w = mc.worlds, q = `owner=${encodeURIComponent(owner)}&guest=${guest ? 1 : 0}`;
    // (the name the account plays with: the one it chose on the page — or that this browser chose before the account had a
    // name —, a guest account's its own; the world's server lets that one in only)
    const playerName = () => (guest ? guestPlayer(user.id) : registry.mine(version, { account: owner, guest: null })[0] ?? registry.mine(version, ownersOf(req, user))[0]);
    const ask = (method, where, body) => request(w.control, method, body, where).then(([status, out]) => send(status, out), () => send(503, { error: 'offline' }));
    const withBody = (max, then) => {
      let body = '';
      req.on('data', (d) => { body += d; if (body.length > max) req.destroy(); });
      req.on('end', () => { let v = null; try { v = body ? JSON.parse(body) : {}; } catch { send(400, { error: 'json' }); return; } then(v); });
    };
    if (req.method === 'GET') {
      // (the version its worlds join with: the one of the server its manager runs — the manifest's only from a manager
      // that does not say, while the manifest may already name the next one)
      const copy = upload && copies.get(`${version} ${owner}`);
      if (copy?.answer) { copies.delete(`${version} ${owner}`); send(...copy.answer); }
      else if (upload) send(...copy ? [202, { importing: true }] : [404, { error: 'none' }]);
      else if (!id) request(w.control, 'GET', null, `/worlds?${q}`).then(([status, out]) => send(status, status === 200 ? { ...out, clientVersion: out?.clientVersion ?? w.clientVersion } : out), () => send(503, { error: 'offline' }));
      else if (action === 'export') stream(w.control, `/worlds/${id}/export?${q}`, res).catch(() => { if (!res.headersSent) send(503, { error: 'offline' }); else res.destroy(); });
      else if (!action) ask('GET', `/worlds/${id}?${q}`);
      else if (action === 'options') ask('GET', `/worlds/${id}/options?${q}`);
      else if (action === 'icon') {
        request(w.control, 'GET', null, `/worlds/${id}/icon?${q}`).then(([status, out]) => {
          if (status !== 200 || typeof out?.icon !== 'string') { send(status === 200 ? 502 : status, out); return; }
          // (its address changes with it: ?v=<the time it was taken>)
          res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': url.searchParams.has('v') ? 'private, max-age=31536000, immutable' : 'no-store', 'X-Content-Type-Options': 'nosniff' });
          res.end(Buffer.from(out.icon, 'base64'));
        }).catch(() => { if (!res.headersSent) send(503, { error: 'offline' }); });
      }
      else send(405, { error: 'method' });
      return true;
    }
    if (!sameOrigin(req)) { send(403, { error: 'forbidden' }); return true; }
    // (an account's changes one at a time, 30 a minute; the pause menu's pause and save, a world's icon and its simulation
    // distance beside them, 120 a minute)
    const light = ['pause', 'save', 'icon', 'simulation'].includes(action), key = light ? `${owner} light` : owner;
    const t = now(), list = (recent.get(key) ?? []).filter((at) => t - at < 60000);
    if ((!light && busy.has(owner)) || list.length >= (light ? 120 : 30)) { send(429, { error: 'wait' }); return true; }
    list.push(t); recent.set(key, list); if (recent.size > 5000) recent.delete(recent.keys().next().value);
    if (!light) { busy.add(owner); res.on('close', () => busy.delete(owner)); }
    if (upload) {
      if (req.method !== 'POST') { send(405, { error: 'method' }); return true; }
      const player = playerName();
      if (!player || !WORLD_PLAYER.test(player)) { send(409, { error: 'name' }); return true; }
      const copyKey = `${version} ${owner}`;
      if (uploads >= MAX_UPLOADS || (copies.has(copyKey) && !copies.get(copyKey).answer)) { send(409, { error: 'busy' }); return true; }
      uploads++;
      const cancel = new AbortController(), givenUp = () => cancel.abort();
      res.once('close', givenUp);
      readWorldUpload(req, cancel.signal).then(async ({ status, error, bytes }) => {
        if (error) { send(status, { error }); return; }
        const turn = converting.then(async () => {
          for (let tries = 0; ; tries++) {
            cancel.signal.throwIfAborted();
            // (its account merged or deleted while the copy waited: no world published for an account that is gone)
            if (identify(req)?.id !== user.id) return [401, { error: 'signin' }];
            const answer = await managerImport(w.control, { owner, player, guest: guest ? 1 : 0 }, bytes, cancel.signal);
            // (busy: still ending one given up)
            if (answer[1]?.error !== 'busy' || tries >= 10) return answer;
            await new Promise((resolve) => { setTimeout(resolve, 1000); });
          }
        });
        converting = turn.catch(() => {});
        // (answered before a proxy gives the request up: the copy goes on without it)
        let late;
        const first = await Promise.race([turn, new Promise((resolve) => { late = setTimeout(resolve, importAnswerMs, null); })]).finally(() => clearTimeout(late));
        if (first) { send(...first); return; }
        const copy = { answer: null }; copies.set(copyKey, copy);
        res.removeListener('close', givenUp);
        send(202, { importing: true });
        copy.answer = await turn.catch(() => [503, { error: 'offline' }]);
        setTimeout(() => { if (copies.get(copyKey) === copy) copies.delete(copyKey); }, 15 * 60_000).unref();
      }).catch(() => send(503, { error: 'offline' })).finally(() => { uploads--; });
    } else if (!id && req.method === 'POST') {
      // (a superflat world's layers, its rules)
      withBody(32768, (body) => {
        const checked = worldRequest(body);
        if (checked.error) { send(400, checked); return; }
        ask('POST', '/worlds', { owner, guest, world: checked.world });
      });
    } else if (id && !action && req.method === 'PATCH') {
      withBody(512, (body) => { const name = text(body?.name ?? '', 64); if (!name) send(400, { error: 'worldName' }); else ask('POST', `/worlds/${id}/rename`, { owner, guest, name }); });
    } else if (id && !action && req.method === 'DELETE') {
      ask('POST', `/worlds/${id}/delete`, { owner });
    } else if (id && action === 'play' && req.method === 'POST') {
      const player = playerName();
      if (!player || !WORLD_PLAYER.test(player)) { send(409, { error: 'name' }); return true; }
      withBody(256, (body) => ask('POST', `/worlds/${id}/play`, { owner, guest, player, simulation: body?.simulationDistance, language: worldLanguage(body?.language ?? req.headers['accept-language']) }));
    } else if (id && action === 'simulation' && req.method === 'POST') {
      withBody(256, (body) => ask('POST', `/worlds/${id}/simulation`, { owner, distance: body?.distance }));
    } else if (id && action === 'icon' && req.method === 'DELETE') {
      ask('POST', `/worlds/${id}/icon`, { owner, icon: null });
    } else if (id && action === 'icon' && req.method === 'PUT') {
      const parts = []; let size = 0;
      req.on('data', (d) => { size += d.length; if (size > ICON_BYTES) req.destroy(); else parts.push(d); });
      req.on('end', () => {
        const png = Buffer.concat(parts);
        if (!isWorldIcon(png)) send(400, { error: 'icon' }); else ask('POST', `/worlds/${id}/icon`, { owner, icon: png.toString('base64') });
      });
    } else if (id && action === 'optimize' && req.method === 'POST') {
      withBody(256, (body) => ask('POST', `/worlds/${id}/optimize`, { owner, guest, backup: body?.backup === true, eraseCache: body?.eraseCache === true }));
    } else if (id && (action === 'pause' || action === 'save') && req.method === 'POST') {
      withBody(256, (body) => ask('POST', `/worlds/${id}/${action}`, { owner, paused: body?.paused === true, quit: body?.quit === true, ...(typeof body?.page === 'string' && body.page.length <= 40 && Number.isSafeInteger(body.n) ? { page: body.page, n: body.n } : {}) }));
    } else send(405, { error: 'method' });
    return true;
  };
  /** `owner`'s world `id` while it runs, { port, player }, or null. */
  const lookup = async (version, id, owner) => {
    const w = getManifest(version)?.minecraft?.worlds;
    if (!w || !owner || !WORLD_ID.test(id)) return null;
    try {
      const [status, out] = await request(w.control, 'POST', { owner }, `/worlds/${id}/join`);
      if (status === 200) return Number.isInteger(out?.port) ? { port: out.port, player: out.player ?? null } : null;
      // (a manager still of a release before r25, which has no such question — this server restarted first, or it alone gone
      // back —: its world as it tells it)
      const known = status === 404 ? await world(version, id, owner) : null;
      return known?.state === 'running' && Number.isInteger(known.port) ? { port: known.port, player: known.player ?? null } : null;
    } catch { return null; }
  };
  const control = (version) => getManifest(version)?.minecraft?.worlds?.control;
  /** The owner's world `id` as the manager tells it, or null. */
  const world = async (version, id, owner) => {
    if (!control(version) || !owner || !WORLD_ID.test(id)) return null;
    const [status, out] = await request(control(version), 'GET', null, `/worlds/${id}?owner=${encodeURIComponent(owner)}`);
    return status === 200 ? out?.world ?? null : null;
  };
  const publish = async (version, id, owner, { gameMode, commands }) => {
    if (!control(version) || !WORLD_ID.test(id)) return [404, { error: 'none' }];
    return request(control(version), 'POST', { owner, gameMode, commands }, `/worlds/${id}/lan`);
  };
  const admit = async (version, id, owner, player) => {
    if (!control(version) || !WORLD_ID.test(id) || (player !== null && !WORLD_PLAYER.test(player ?? ''))) return { error: 'closed' };
    const [status, out] = await request(control(version), 'POST', { owner, player }, `/worlds/${id}/admit`);
    return status === 200 && Number.isInteger(out?.port) ? { port: out.port } : { error: out?.error === 'host' ? 'host' : 'closed' };
  };
  /**
   * The accounts merged into another or deleted — accounts.js `gone`, kept there until done: `next()` the oldest one left,
   * { id, from, into } (`into` null: deleted), `done(id)` — followed by their worlds: the manager of each of `versions()`
   * told (its /accounts), one account after the other; a manager that does not answer (it restarts) is asked again every
   * `retryMs`, and so is the catalogue while no version of it has private worlds (a manifest being changed, its game's
   * folder away for a moment): no world is left to an account nobody can sign in to. Returns what to call when an account
   * has gone.
   */
  const followAccounts = (gone, versions, { retryMs = 60000 } = {}) => {
    let running = false, timer = null;
    const tell = async ({ from, into }) => {
      const managers = new Set(versions().map(control).filter(Boolean));
      if (!managers.size) throw new Error('no manager');
      for (const c of managers) {
        const [status, out] = await request(c, 'POST', { from: `u:${from}`, into: into === null ? null : `u:${into}` }, '/accounts');
        if (status !== 200) throw new Error(`${status} ${out?.error ?? ''}`);
      }
    };
    const run = async () => {
      if (running) return;
      running = true; clearTimeout(timer); timer = null;
      try { for (let g = gone.next(); g; g = gone.next()) { await tell(g); gone.done(g.id); } } catch {
        timer = setTimeout(run, retryMs); timer.unref?.();
      } finally { running = false; }
    };
    return run;
  };
  return { handle, lookup, world, publish, admit, followAccounts };
}
