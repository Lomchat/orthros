// The private worlds of a Minecraft version (docs/browser-ports.md, "Minecraft ports", "Private worlds"), run by
// systemd (tools/minecraft/orthros-minecraft@.service, instance = the manifest id): each Orthros account's single-player
// worlds on Mojang's own dedicated server of the game (minecraft.worlds.server: tools/minecraft/install-server.mjs), one
// JVM per world, on 127.0.0.1 only — players reach a world through the Orthros server's gateway, its owner only
// (src/server/ports/minecraft-worlds.js). A world starts when its owner plays it (one of an account's at a time, at most
// `maxRunning` in all — fewer when the unit's memory limit holds fewer: runningFit —, none while the machine's free
// memory is under its floor; one nobody is in gives its place up to a player who asks for one), pauses by itself once
// nobody is in it (the server's pause-when-empty-seconds) and stops `idleSeconds` later, saved. Its files — the game's own world folder
// and the server's — are in $STATE_DIRECTORY/worlds/<account>/<world id>/ (or --state <dir>), in the backups
// (tools/backup.sh). A world last played on an older release of the server (its level.dat's DataVersion) is upgraded
// by this one at its next start, as the game opens an older world — its files by the game's file fixer, its chunks as
// they load —, after a copy kept beside it (backups/<date>_world.zip, the game's backup name; outside the account's
// quota, within its margin up to QUOTA_STOP times it: its oldest copies removed for it, and one the margin cannot hold even
// so made all the same, then removed a week later); a world of a newer release is not started (409 newer).
// An account is a guest's (D173) when the Orthros server says so (`guest`, with each request it makes for a player:
// 1 / 0 in an address, true / false in a body): fewer worlds and less disk (minecraft.worlds.guest). Its worlds follow it
// (/accounts).
// The Orthros server lists, creates and plays them over HTTP on 127.0.0.1:<minecraft.worlds.control>, for an account:
//   GET  /worlds?owner=           { worlds: [world], usage: { bytes, quota }, maxWorlds, running, maxRunning, clientVersion,
//                                 experiments (those a new world may have: this manager takes worldRequest's customisations) }
//   POST /worlds { owner, world } 201 { world } (worldRequest's settings)
//   GET  /worlds/<id>?owner=      { world } — state: stopped, starting, running, stopping, failed (+ error), optimizing;
//                                 while it starts its `stage` (backup: its copy; upgrade: an older world's files
//                                 upgraded; optimize) and `progress`; `clientVersion` (the version that joins it) and
//                                 `versionStatus` (older, newer: its data's release against this server's); while its
//                                 server runs, `player`: the name it was started for, `paused` when it is held; `error`
//                                 once stopped: crashed (its server died), hung (it did not answer any more: stopped),
//                                 quota
//   GET  /worlds/<id>/options?owner=   { flat | biome, gameRules, experiments, bonusChest }: what Re-Create takes of it
//   GET  /worlds/<id>/icon?owner=      { icon } (its icon.png, base64; 404 without one); POST { owner, icon }: kept, or
//                                              removed (null) — its world's `icon` is the time it was taken
//   POST /worlds/<id>/simulation { owner, distance }   its simulation distance, now (its server's management protocol)
//   POST /worlds/<id>/play { owner, player, simulation, language }   202 { world } (started — with the player's simulation
//                                              distance —, or running already: its pause ended, no stop counted any more —
//                                              one being stopped is started again), 503 { error: full | memory | offline },
//                                              409 { error: quota } (the account's worlds far over its quotaMB), newer, busy
//                                              (optimizing, being put back from a backup)
//   POST /worlds/<id>/join { owner }           its player's client connects (the gateway): { port, player }, its pause
//                                              ended, no stop counted any more; 409 when not running
//   POST /worlds/<id>/pause { owner, paused, page, n }   the game's pause menu: its server held (`hold`: nothing ticks), or let
//                                              go; `page` and `n`, a page's requests in order: one overtaken is ignored;
//                                              409 when not running; never held while open to LAN; closed, saved, after
//                                              PAUSE_CLOSE s
//   POST /worlds/<id>/save { owner, quit }     saved; quit: stopped a minute later unless joined again — at once when it
//                                              is open to LAN (its guests leave with its host, as in the game)
//   POST /worlds/<id>/lan { owner, gameMode, commands }   opened to LAN (the game's Open to LAN, minecraft-lan.js): its
//                                              guests get `gameMode` at each join (a new one from the start: the
//                                              server's default mode), every player an operator with `commands` — of
//                                              the server's op-permission-level 2, the game's gameplay commands: no
//                                              /ban, /op, /whitelist, /stop, /transfer for a guest (the owner's own
//                                              ops.json entry keeps level 4), and the ban lists emptied at each start —;
//                                              it stays open while it runs, and stops once its owner has been away a minute
//   POST /worlds/<id>/admit { owner, player }  a guest let into a world open to LAN (its name on the whitelist):
//                                              { port }; player null: the game's status request; 409 host: the name
//                                              its owner plays it with, whoever has it now
//   POST /worlds/<id>/optimize { owner, backup, eraseCache }   the game's Optimize World (EditWorldScreen →
//                                              OptimizeWorldScreen): the world stopped, saved, if it runs, a copy kept
//                                              first with `backup` (as before an upgrade), then its server run once with
//                                              --forceUpgrade [--eraseCache] — every chunk upgraded to its version — and
//                                              stopped once it has started: 202 { world }, its state `optimizing` and its
//                                              `optimize` progress (the server's log) until then; 409 busy (an export,
//                                              an optimization or a start under way), room, newer
//   POST /worlds/<id>/rename { owner, name }, POST /worlds/<id>/delete { owner }
//   POST /accounts { from, into }              account `from` merged into `into` (its worlds are `into`'s, all of them,
//                                              whatever its limits), or deleted (into null: its worlds too)
//   GET  /worlds/<id>/export?owner=            the world folder as a zip (409 busy: one export of a world at a time)
// and for whoever looks after them (docs/backups.md):
//   GET  /inventory                            every world: whose, its player's name, its folder, its state
//   POST /backup { hold }                      the running worlds' saves held while tools/backup.sh reads them, given back
//   POST /restore/<id> { begin }               one world closed while its folder is put back from a backup (409 busy to all that
//                                              starts, writes, reads or removes there meanwhile), then taken in
// Its port is written in $STATE_DIRECTORY/control.json.
// A world's console is its RCON on 127.0.0.1:<its port + 100> (a new password at each start).
// Usage: node tools/minecraft/worlds.mjs <manifest> [--games-dir <dir>] [--engines-dir <dir>] [--state <dir>] [--java <path>]
//   [--report]: each world's version against the server's — upgraded at its next start, or not started — and whether
//   its account's margin holds its copy, then out: nothing started, nothing written (before a server version's change)
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadGameCatalog, DEFAULT_GAMES_DIR } from '../../src/server/game-catalog.js';
import { DEFAULT_ENGINES_DIR, engineFile } from '../../src/server/ports/goldsrc.js';
import { admission, backupFileName, JVM_SHARE, levelDatVersion, offlineUuid, rconClient, runningFit, serverLogProgress, serverProperties, worldRequest, worldsSettings, WORLD_ID, WORLD_PLAYER } from '../../src/server/ports/minecraft-worlds.js';
import { readWorldUpload, WORLD_IMPORT_MS } from '../../src/server/ports/minecraft-world-upload.js';
import { dropBiomePack, EXPERIMENTS, isWorldIcon, managementCall, managementPort, readWorldOptions, simulationDistance, writeBiomePack } from '../../src/server/ports/minecraft-world-options.js';
import { LAN_GAME_MODES } from '../../src/server/ports/minecraft-lan.js';
import { dropPipe, holdServer, makePipe } from '../../src/server/ports/minecraft-world-hold.js';
import { finishMove, forgetMove, movePlayer, STAGE } from '../../src/server/ports/minecraft-world-player.js';
import { worldLanguage, worldText } from '../../src/server/ports/minecraft-world-texts.js';
import { importsInto } from './world-import.mjs';
import { controlServer, freeSlot, idleFor, onShutdown, readJson, stopChild } from '../../src/server/ports/supervisor.js';

const args = process.argv.slice(2), arg = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
const id = args[0], stateArg = arg('--state') ?? process.env.STATE_DIRECTORY;
if (!id || !stateArg) { console.error('usage: worlds.mjs <manifest> [--games-dir d] [--engines-dir d] [--state d] [--java path]'); process.exit(2); }
const state = path.resolve(stateArg), root = path.join(state, 'worlds');
const engines = path.resolve(arg('--engines-dir') ?? DEFAULT_ENGINES_DIR);
const man = loadGameCatalog(path.resolve(arg('--games-dir') ?? DEFAULT_GAMES_DIR), null, { enginesDir: engines }).get(id);
const W = man?.runtime === 'minecraft' && man.minecraft.worlds ? worldsSettings(man.minecraft.worlds) : null;
if (!W) { console.error(`${id}: no Minecraft version with private worlds (minecraft.worlds)`); process.exit(2); }
const releaseFile = engineFile(engines, W.server, 'release.json');
if (!releaseFile) { console.error(`${W.server}: the game's server is not installed (tools/minecraft/install-server.mjs)`); process.exit(1); }
const release = JSON.parse(fs.readFileSync(releaseFile, 'utf8')), releaseDir = path.dirname(releaseFile);
const classpath = release.classpath.map((c) => path.join(releaseDir, c));
for (const c of classpath) if (!fs.existsSync(c)) { console.error(`${c}: missing from the release`); process.exit(1); }
// (the Java the version needs: its major version checked at the start — `java -version` writes on stderr)
const java = arg('--java') ?? process.env.ORTHROS_MINECRAFT_JAVA ?? [`/usr/lib/jvm/java-${release.javaMajor}-openjdk-amd64/bin/java`].find((j) => fs.existsSync(j)) ?? 'java';
{
  const r = spawnSync(java, ['-version'], { encoding: 'utf8' }), major = Number(/version "(\d+)/.exec(`${r.stderr ?? ''}${r.stdout ?? ''}`)?.[1]);
  if (major !== release.javaMajor) { console.error(`${java}: Java ${major || '?'}, the server needs Java ${release.javaMajor} (--java <path>)`); process.exit(1); }
}

const IDLE = W.idleSeconds, QUIT_GRACE = 60; // (seconds: a world without players stopped after IDLE — after QUIT_GRACE once its player saved and quit)
const FLOOR_MB = Number(process.env.ORTHROS_MINECRAFT_FLOOR_MB ?? 16384); // (the machine's free memory left to the other services)
// (a world played on past QUOTA_STOP times its account's disk is stopped — once it has grown by QUOTA_STEP of it when it
// was past already: it opens all the same, never a world its player cannot get back into —; none is played past QUOTA_MOST)
const QUOTA_STOP = 1.5, QUOTA_STEP = 0.05, QUOTA_MOST = 3;
const PAUSE_CLOSE = Number(process.env.ORTHROS_MINECRAFT_PAUSE_CLOSE ?? 600); // (seconds: a world paused this long is closed, saved, its place given back)
const HUNG = Number(process.env.ORTHROS_MINECRAFT_HUNG ?? 300); // (seconds without an answer of its console: a server that hangs, stopped)
const NOTICE = Number(process.env.ORTHROS_MINECRAFT_NOTICE ?? 10); // (seconds between the chat's word and the worlds' stop, when this manager stops)
const TURN_WAIT = 30; // (seconds a stop waits for a pause under way)
const EMPTY_FIRST = 60; // (seconds a world must have been empty to give its place to another, unless its player quit it)
const BACKUP_HOLD = 900; // (seconds the saves are held for a backup at most, whatever becomes of it)
const DISK_FLOOR = 10 * 1073741824; // (the disk left free by a world's copy)
/** The memory limit of this process' cgroup and its parents (the unit's MemoryMax), in MB: Infinity without one. */
const cgroupLimitMB = () => {
  let limit = Infinity;
  try {
    let dir = /^0::(\/.*)$/m.exec(fs.readFileSync('/proc/self/cgroup', 'utf8'))?.[1];
    for (; dir; dir = dir === '/' ? null : path.dirname(dir)) {
      const max = fs.readFileSync(path.join('/sys/fs/cgroup', dir, 'memory.max'), 'utf8').trim();
      if (/^\d+$/.test(max)) limit = Math.min(limit, Number(max) / 1048576);
    }
  } catch { /* none readable: no limit known */ }
  return limit;
};
// (as many JVMs as the unit's MemoryMax holds — a JVM the kernel kills for memory loses its player's last minutes)
const LIMIT_MB = cgroupLimitMB();
const MAX_RUNNING = runningFit({ maxRunning: W.maxRunning, heapMB: W.heapMB, limitMB: LIMIT_MB });
if (MAX_RUNNING < W.maxRunning) console.error(`${id}: ${MAX_RUNNING} worlds at most, not ${W.maxRunning}: the memory limit (${Math.round(LIMIT_MB)} MB) holds no more of ${W.heapMB} MB heaps (× ${JVM_SHARE}, + 512 MB)`);
// The converter's JVM, validation process and the upload buffers share the unit with running worlds.
const IMPORT_MB = 3072;
const MAX_DURING_IMPORT = runningFit({ maxRunning: W.maxRunning, heapMB: W.heapMB, limitMB: LIMIT_MB - IMPORT_MB });
const BROWSER_IMPORT = importsInto(release) && LIMIT_MB >= IMPORT_MB + 512;
const IMPORT_RUNNER = fileURLToPath(new URL('./world-import-run.mjs', import.meta.url));
const IMPORT_DIR = /^\.import-[a-zA-Z0-9]{6}$/;
const META = 'orthros-world.json';
/**
 * @type {Map<string, any>} the worlds by id: { id, owner, dir, meta, state, child, port, rcon, error, idleSince, players,
 * size, level — its level.dat's version —, stage, optimizing, optimize, wantHeld — its pause menu open —, held — its
 * server held: { at, saved, gone, release, drop } —, quiet — how many read its files: its saves off —, heard — when its
 * console last answered —, warned — the last word on its account's space — }
 */
const worlds = new Map();
let shuttingDown = false;
let importing = null;
/** A backup reading the worlds: { worlds — those whose saves it holds —, timer }, or null (holdForBackup). */
let backup = null;
/** The worlds being put back from a backup by hand, by id: until when they are not started (restoreWorld). */
const restoring = new Map();
const beingRestored = (w) => (restoring.get(w.id) ?? 0) > Date.now();
/** The world each account asked for last (play, optimize): the only one of its own that starts. */
const lastAsked = new Map();

const ownerDir = (owner) => owner.replace(/[^a-zA-Z0-9]/g, '-');
const readMeta = (dir) => JSON.parse(fs.readFileSync(path.join(dir, META), 'utf8'));
const writeMeta = (w) => {
  const f = path.join(w.dir, META), tmp = `${f}.tmp`;
  try { fs.writeFileSync(tmp, JSON.stringify(w.meta, null, 2)); fs.renameSync(tmp, f); } catch (e) { console.error(`${f}: ${e.message}`); }
};
/**
 * A world's folder under its account's: moved there when its account was merged into another (orthros-world.json's owner
 * is the one that counts), once nothing runs or reads in it.
 */
const settle = (w) => {
  const dir = path.join(root, ownerDir(w.owner), w.id), from = path.dirname(w.dir);
  if (w.dir === dir || w.child || w.pending || w.quiet || w.optimizing || beingRestored(w)) return;
  try { fs.mkdirSync(path.dirname(dir), { recursive: true }); fs.renameSync(w.dir, dir); w.dir = dir; } catch (e) { console.error(`${w.dir}: ${e.message}`); return; }
  try { fs.rmdirSync(from); } catch { /* other worlds in it */ }
};
/**
 * The game's version of a world's data (its level.dat: levelDatVersion) — null when it has none (never played); a
 * level.dat that cannot be read counts as older than any (dataVersion -1: copied before a server writes in it).
 */
const readLevel = (w) => {
  let gz; try { gz = fs.readFileSync(path.join(w.dir, 'world', 'level.dat')); } catch { return null; }
  try { return levelDatVersion(gz) ?? { dataVersion: -1, name: null }; } catch (e) { console.error(`world ${w.id}: level.dat: ${e.message}`); return { dataVersion: -1, name: null }; }
};
/** The world in folder `dir`, stopped, as its files have it, taken in. */
const takeIn = (wid, dir) => { if (!args.includes('--report')) dropPipe(dir); const meta = readMeta(dir), w = { id: wid, owner: meta.owner, dir, meta, state: 'stopped', child: null, size: null, quiet: 0 }; w.level = readLevel(w); worlds.set(wid, w); return w; };
for (const o of fs.existsSync(root) ? fs.readdirSync(root) : []) {
  for (const wid of fs.readdirSync(path.join(root, o))) {
    const dir = path.join(root, o, wid);
    if (!WORLD_ID.test(wid)) {
      if (!args.includes('--report') && (/\.deleted-\d+$/.test(wid) || IMPORT_DIR.test(wid))) fs.rmSync(dir, { recursive: true, force: true });
      continue;
    }
    try { takeIn(wid, dir); } catch (e) { console.error(`${dir}: ${e.message}`); }
    // (a copy left half-written by a manager stopped while it zipped: not a copy, and not counted in the margin)
    if (!args.includes('--report')) for (const f of (() => { try { return fs.readdirSync(path.join(dir, 'backups')); } catch { return []; } })()) if (f.endsWith('.part')) fs.rmSync(path.join(dir, 'backups', f), { force: true });
  }
}
if (!args.includes('--report')) for (const w of worlds.values()) settle(w);
const older = [...worlds.values()].filter((w) => w.level && w.level.dataVersion < release.dataVersion).length;
console.log(`${id}: ${worlds.size} worlds${older ? ` (${older} of an older version: upgraded at their next start, after a copy)` : ''}, Minecraft ${release.version} (${W.server}), ports ${W.ports[0]}-${W.ports[1]}, at most ${MAX_RUNNING} running`);

/** A world's copies (the game's backups: backups/<date>_world.zip), beside its world folder, out of its size. */
const BACKUPS = 'backups';
/** The bytes of a folder's files (`skip`: names left out at its top). */
const sizeOf = (dir, skip) => { let n = 0; for (const e of fs.readdirSync(dir, { withFileTypes: true })) { if (skip?.has(e.name)) continue; const p = path.join(dir, e.name); if (e.isDirectory()) n += sizeOf(p); else if (e.isFile()) n += fs.statSync(p).size; } return n; };
const worldSize = (w) => { if (w.size === null || w.child) { try { w.size = sizeOf(w.dir, new Set([BACKUPS, STAGE])); } catch { w.size = 0; } } return w.size; };
const backupsSize = (w) => { try { return sizeOf(path.join(w.dir, BACKUPS)); } catch { return 0; } };
const usage = (owner) => [...worlds.values()].filter((w) => w.owner === owner).reduce((n, w) => n + worldSize(w), 0);
const running = () => [...worlds.values()].filter((w) => w.child);
/** The accounts that are guests' (the Orthros server says it with each request; kept in their worlds' orthros-world.json). */
const guests = new Set([...worlds.values()].filter((w) => w.meta.guest).map((w) => w.owner));
function noteGuest(owner, guest) {
  if (typeof owner !== 'string' || typeof guest !== 'boolean' || guests.has(owner) === guest) return;
  if (guest) guests.add(owner); else guests.delete(owner);
  for (const w of worlds.values()) if (w.owner === owner && !!w.meta.guest !== guest && !beingRestored(w)) { w.meta.guest = guest || undefined; writeMeta(w); }
}
/** An account's most worlds and its disk, in bytes. */
const limitsOf = (owner) => { const l = guests.has(owner) ? W.guest : W; return { maxWorlds: l.maxWorlds, quota: l.quotaMB * 1048576 }; };
const availableMB = () => Number(/^MemAvailable:\s+(\d+)/m.exec(fs.readFileSync('/proc/meminfo', 'utf8'))?.[1] ?? 0) / 1024;

/** The time a world's icon was taken (its icon.png's), or undefined without one. */
const iconOf = (w) => { try { return Math.round(fs.statSync(path.join(w.dir, 'world', 'icon.png')).mtimeMs); } catch { return undefined; } };
const view = (w) => ({
  // (its version: the release its data was last saved by, as the game's world list shows it — a world never played is
  // made by this server at its first start: this server's)
  id: w.id, name: w.meta.name, created: w.meta.created, lastPlayed: w.meta.lastPlayed ?? null, version: w.level ? w.level.name ?? w.meta.version : release.version, size: worldSize(w),
  gameMode: w.meta.settings.gameMode, difficulty: w.meta.difficulty ?? w.meta.settings.difficulty, cheats: w.meta.settings.cheats, type: w.meta.settings.type,
  // (what the game's Re-Create takes: the seed its server made — the one asked for until it started —, structures, bonus chest)
  seed: w.meta.seed ?? (w.meta.settings.seed || null), structures: w.meta.settings.structures !== false, bonusChest: !!w.meta.settings.bonusChest,
  ...(w.meta.settings.experiments?.length ? { experiments: w.meta.settings.experiments } : {}), icon: iconOf(w),
  // (the client version that joins it: its server's; and how its data compares with that server's — older: upgraded at
  // its next start, after a copy; newer: not started —, as the game's list marks such a world's version)
  clientVersion: W.clientVersion, ...(w.level && w.level.dataVersion !== release.dataVersion ? { versionStatus: w.level.dataVersion < release.dataVersion ? 'older' : 'newer' } : {}),
  state: w.optimizing ? 'optimizing' : w.pending ? 'starting' : w.state, ...(w.error ? { error: w.error } : {}), ...(w.held ? { paused: true } : {}), ...(w.child && w.state === 'running' && !w.optimizing ? { port: w.port, player: w.meta.player } : {}),
  ...(w.progress !== undefined ? { progress: w.progress } : {}), ...(w.stage ? { stage: w.stage } : {}),
  ...(w.optimize ? { optimize: { state: w.optimize.state, status: w.optimize.status, done: w.optimize.done, total: w.optimize.total, percent: w.optimize.percent } } : {}),
  ...(w.lan ? { lan: { gameMode: w.lan.gameMode, commands: w.lan.commands } } : {}),
});

const worldFolderSize = (w) => { try { return sizeOf(path.join(w.dir, 'world')); } catch { return 0; } };
/**
 * The room for one more copy of `w`'s world folder in its account's margin — its worlds, their copies and this one under
 * QUOTA_STOP times its quota (the copies are out of the quota, not out of its margin) —: 'room'; 'stale' when it is there
 * once the account's oldest copies are gone (`oldest`: those); 'over' when it is not even then.
 */
function backupRoom(w) {
  const mine = [...worlds.values()].filter((o) => o.owner === w.owner);
  let over = mine.reduce((n, o) => n + worldSize(o) + backupsSize(o), 0) + worldFolderSize(w) - QUOTA_STOP * limitsOf(w.owner).quota;
  if (over <= 0) return { is: 'room', oldest: [] };
  const oldest = [];
  for (const c of mine.flatMap((o) => copiesOf(o).map((copy) => ({ world: o, copy }))).sort((a, b) => a.copy.at - b.copy.at)) { if (over <= 0) break; oldest.push(c); over -= c.copy.bytes; }
  return { is: over <= 0 ? 'stale' : 'over', oldest };
}
/** A world's copies still there, as orthros-world.json has them. */
const copiesOf = (w) => (w.meta.backups ?? []).filter((b) => fs.existsSync(path.join(w.dir, b.file)));
function dropCopy(w, copy, why) {
  fs.rmSync(path.join(w.dir, copy.file), { force: true });
  w.meta.backups = w.meta.backups.filter((b) => b !== copy); writeMeta(w);
  console.log(`world ${w.id} "${w.meta.name}": its copy ${copy.file} (${copy.version ?? '?'}, ${(copy.bytes / 1048576).toFixed(1)} MB) removed: ${why}`);
}

/**
 * A copy of a stopped world's folder kept beside it, as the game's backup (LevelStorageAccess.makeWorldBackup: a zip of
 * the folder, named <date>_world.zip, in backups/), recorded in its orthros-world.json; written under another name
 * until whole. Throws on a failure (nothing kept).
 */
async function makeBackup(w, reason) {
  const room = backupRoom(w), disk = fs.statfsSync(w.dir);
  if (disk.bavail * disk.bsize - worldFolderSize(w) < DISK_FLOOR) throw Object.assign(new Error('backup: the disk is short of space'), { error: 'disk' });
  for (const { world, copy } of room.oldest) dropCopy(world, copy, `the account's margin holds "${w.meta.name}"'s next one in its place`);
  const dir = path.join(w.dir, BACKUPS), name = backupFileName('world'), file = path.join(dir, name), part = `${file}.part`;
  // (the world's folder must be there: a deleted world's is never made again)
  if (!fs.existsSync(w.dir)) throw Object.assign(new Error('backup: the world was deleted'), { error: 'none' });
  fs.mkdirSync(dir, { recursive: true });
  const level = readLevel(w), started = Date.now();
  const code = await new Promise((resolve) => {
    const zip = spawn('zip', ['-q', '-r', part, 'world', '-x', 'world/session.lock'], { cwd: w.dir, stdio: 'ignore' });
    zip.on('error', (e) => { console.error(`world ${w.id}: backup: ${e.message}`); resolve(-1); });
    zip.on('close', (c) => resolve(c));
  });
  if (code !== 0) { fs.rmSync(part, { force: true }); throw Object.assign(new Error(`backup: zip ${code}`), { error: 'backup' }); }
  fs.renameSync(part, file);
  const bytes = fs.statSync(file).size;
  (w.meta.backups ??= []).push({ file: `${BACKUPS}/${name}`, at: Date.now(), reason, version: level?.name ?? null, dataVersion: level?.dataVersion ?? null, lastPlayed: level?.lastPlayed ?? null, bytes, ...(room.is === 'over' ? { over: true } : {}) });
  writeMeta(w);
  console.log(`world ${w.id} "${w.meta.name}": copied (${reason}, ${level?.name ?? '?'}) into ${BACKUPS}/${name}, ${(bytes / 1048576).toFixed(1)} MB in ${((Date.now() - started) / 1000).toFixed(1)} s`);
}
if (args.includes('--report')) {
  for (const w of worlds.values()) {
    const c = versionCheck(w);
    const status = !w.level ? 'never played' : c.error === 'newer' ? 'NEWER: not started (409 newer)' : c.upgrade ? `older: ${c.upgradeCopy ? `copied${{ stale: ' (the account\'s oldest copies removed for it)', over: ' (over the account\'s margin: kept a week)' }[backupRoom(w).is] ?? ''}, then` : 'its copy made already,'} upgraded at its next start` : 'current';
    console.log(`${w.id} ${w.owner} "${w.meta.name}": ${w.level?.name ?? w.meta.version} (data ${w.level?.dataVersion ?? '-'}), ${(worldSize(w) / 1048576).toFixed(1)} MB — ${status}`);
  }
  process.exit(0);
}

/** The owner's world, or a 404 thrown. */
const own = (wid, owner) => { const w = worlds.get(wid); if (!w || typeof owner !== 'string' || w.owner !== owner) throw Object.assign(new Error('none'), { status: 404, error: 'none' }); return w; };

/**
 * A stopped world's player moved to the name it is played with now (an account that changed its name, a guest's named or
 * merged into another): all that names their old UUID names the new one (minecraft-world-player.js) — a move the manager
 * was stopped in ended first.
 */
async function rename(w, player) {
  const done = await finishMove(w.dir);
  if (done) { w.meta.player = done.to; writeMeta(w); }
  if (!w.meta.player || w.meta.player === player) return;
  const started = Date.now(), { changed } = await movePlayer(w.dir, w.meta.player, player);
  console.log(`world ${w.id} "${w.meta.name}": its player ${w.meta.player} is now ${player} (${changed} files, ${((Date.now() - started) / 1000).toFixed(1)} s)`);
  w.meta.player = player; writeMeta(w);
}

/**
 * A world's server started for `player` (its port, files and JVM); its state followed by the probe. `upgrade`: its data
 * is of an older release (copied already), which the server upgrades as it loads it; `optimize` { eraseCache }: the
 * game's Optimize World — the server run with --forceUpgrade [--eraseCache] (every chunk upgraded before the world
 * loads), stopped by the probe once it has started, nobody let in, the world's last player and play time unchanged.
 */
function launch(w, player, { upgrade = false, optimize = null } = {}) {
  const port = freeSlot((p) => running().some((o) => o.port === p), W.ports[0], W.ports[1]);
  if (port === null) throw Object.assign(new Error('no port'), { status: 503, error: 'full' });
  if (!optimize) {
    w.meta.player = player; w.meta.lastPlayed = Date.now(); writeMeta(w);
  }
  const password = randomBytes(18).toString('hex'), managementSecret = randomBytes(20).toString('hex'), uuid = player ? offlineUuid(player) : null;
  // (a world's first start: its server makes it, with what it was asked to be — server.properties' generator settings and
  // packs; a single biome's, by its data pack; the bonus chest, the game's own at the spawn it chooses: not placed again)
  const fresh = !fs.existsSync(path.join(w.dir, 'world', 'level.dat')), settings = w.meta.settings, bonusChest = fresh && settings.bonusChest;
  if (bonusChest) { w.meta.bonusChest = Date.now(); writeMeta(w); }
  if (fresh && settings.type === 'single_biome_surface' && settings.biome) writeBiomePack(path.join(w.dir, 'world'), settings.biome);
  fs.writeFileSync(path.join(w.dir, 'eula.txt'), 'eula=true\n');
  fs.writeFileSync(path.join(w.dir, 'server.properties'), serverProperties({ ...w.meta.settings, difficulty: w.meta.difficulty ?? w.meta.settings.difficulty, name: w.meta.name }, { port, rconPort: port + 100, rconPassword: password, viewDistance: W.viewDistance, simulation: w.simulation, managementSecret }), { mode: 0o600 });
  // (first of all: what a pause cut short may have left under the whitelist's name)
  dropPipe(w.dir);
  fs.writeFileSync(path.join(w.dir, 'whitelist.json'), JSON.stringify(player && !optimize ? [{ uuid, name: player }] : [], null, 2));
  fs.writeFileSync(path.join(w.dir, 'ops.json'), JSON.stringify(player && w.meta.settings.cheats ? [{ uuid, name: player, level: 4, bypassesPlayerLimit: false }] : [], null, 2));
  // (no ban outlives a session: an operator's /ban or /ban-ip — a LAN guest's, its owner's — forgotten at the next start)
  for (const f of ['banned-players.json', 'banned-ips.json']) fs.writeFileSync(path.join(w.dir, f), '[]\n');
  makePipe(w.dir);
  const heap = W.heapMB;
  // (measured 2026-12-24, two explorers on new land, then four worlds at once — docs/browser-ports.md "Private worlds", "What a
  // player feels of the server" —: ZGC, whose pauses are under 0.2 ms where G1's stopped the game for 0.2 s; two threads for new land
  // at most, which left the game's own none of the unit's CPU; the heap whole from the start)
  const child = spawn(java, [`-Xms${heap}M`, `-Xmx${heap}M`, '-XX:+UseCompactObjectHeaders', '-XX:+UseZGC', '-Dmax.bg.threads=2',
    '-XX:+DisableExplicitGC', '-XX:+PerfDisableSharedMem', '-Djava.awt.headless=true', '--enable-native-access=ALL-UNNAMED', '--sun-misc-unsafe-memory-access=allow',
    '-cp', classpath.join(':'), release.mainClass, '--nogui', ...(bonusChest ? ['--bonusChest'] : []), ...(optimize ? ['--forceUpgrade', ...(optimize.eraseCache ? ['--eraseCache'] : [])] : [])], { cwd: w.dir, stdio: ['ignore', 'ignore', 'pipe'] });
  Object.assign(w, { child, port, password, management: { secret: managementSecret, port: null }, state: 'starting', error: null, rcon: null, players: 0, wantHeld: false, held: null, silent: false, heard: Date.now(), warned: 0, startUsage: usage(w.owner), quitAt: 0, idleSince: Date.now(), since: Date.now(), progress: 0, lan: null,
    stage: upgrade ? 'upgrade' : optimize ? 'optimize' : null, advanced: '', advancedAt: Date.now() });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
  child.on('error', (e) => { console.error(`world ${w.id}: ${e.message}`); if (child.pid === undefined) finish(e.message); });
  child.on('exit', (code, signal) => finish(code ?? signal));
  function finish(why) {
    if (w.child !== child) return;
    const failed = w.state === 'starting', died = !failed && !w.stopping;
    // (another turn of the world under way — a play or an optimization that stopped this server first —: its stage and
    // progress are that turn's)
    const next = w.pending || (w.optimizing && !optimize);
    w.rcon?.close(); w.aside?.close(); w.aside = null; w.held?.drop(); dropPipe(w.dir); Object.assign(w, { child: null, rcon: null, port: null, management: null, players: 0, wantHeld: false, held: null, size: null, lan: null, ...(next ? {} : { progress: undefined, stage: null }) });
    w.state = failed && !w.stopping ? 'failed' : 'stopped'; w.stopping = false;
    // (the release its data is in now: this server's once it has loaded it)
    w.level = readLevel(w);
    if (w.state === 'failed') { w.error = 'start'; console.error(`world ${w.id}: stopped while starting (${why}) ${stderr.trim().split('\n').slice(-3).join(' | ')}`); } else if (died) {
      // (a server that died under its player: told to them — the world is as its last save —, and kept with it)
      w.error = 'crashed'; w.meta.ended = { at: Date.now(), reason: 'crashed', why };
      console.error(`world ${w.id} "${w.meta.name}": its server died (${why}) ${stderr.trim().split('\n').slice(-3).join(' | ')}`);
    } else console.log(`world ${w.id} "${w.meta.name}" stopped (${why})`);
    // (an optimization ends with its own server — not the one stopped for it —: done once it had started after its
    // upgrader logged its end — every chunk gone through —, else failed: an upgrader that failed lets the server start
    // all the same, the game's "Failed! :(")
    if (optimize && w.optimizing) {
      w.optimizing = false;
      const last = progressOf(w)?.optimize; if (last) Object.assign(w.optimize, last);
      Object.assign(w.optimize, w.optimize.ready && w.optimize.finished && !w.optimize.failed ? { state: 'done', status: 'optimizeWorld.stage.finished', percent: 100 } : { state: 'failed', status: 'optimizeWorld.stage.failed' });
      console.log(`world ${w.id} "${w.meta.name}": optimization ${w.optimize.state} (${w.optimize.done} / ${w.optimize.total} chunks)`);
    }
    writeMeta(w); settle(w);
  }
  console.log(`world ${w.id} "${w.meta.name}" (${w.owner}) ${optimize ? `optimizing on ${port}${optimize.eraseCache ? ', its cached data erased' : ''}` : `starting on ${port} for ${player}${upgrade ? `, upgraded from ${w.level?.name ?? '?'} to ${release.version}` : ''}`}`);
}

/**
 * The start's progress from the server's log of this start (serverLogProgress: its file fixer's, its --forceUpgrade's
 * and its spawn area's), until it answers; null before the server has written it (an older log is the last start's).
 */
const progressOf = (w) => { const log = logOf(w); return log === null ? null : serverLogProgress(log); };
/** The server's log of this start, or null. */
function logOf(w) {
  try {
    const file = path.join(w.dir, 'logs', 'latest.log');
    return fs.statSync(file).mtimeMs < w.since ? null : fs.readFileSync(file, 'utf8');
  } catch { return null; }
}

/**
 * A world's server stopped, saved: its difficulty kept (the game's /difficulty), `stop` by its console, else SIGTERM (the
 * server saves on it too). `farewell`: why, to whoever plays in it (worldText's key and values). A paused one, saved to
 * the disk as it was paused, is not run again for it: killed as it is — no tick more for its player —; one that could not
 * be saved then goes on to save. `save` false: killed, whatever it has not saved lost.
 */
async function halt(w, why, { save = true, farewell = null } = {}) {
  const { child } = w; if (!child || w.stopping) return;
  w.stopping = true; w.state = 'stopping';
  console.log(`world ${w.id} "${w.meta.name}": ${why}, stopping`);
  // (a pause under way ends first: it sees the stop and goes no further — unless its server hangs: the signal then)
  if (save && w.turning) {
    let late; const ended = await Promise.race([w.turning.then(() => true), new Promise((r) => { late = setTimeout(r, TURN_WAIT * 1000, false); })]); clearTimeout(late);
    if (!ended) { await stopChild(child, { graceMs: 60000 }); return; }
  }
  const { rcon, held } = w;
  if (held) {
    if (save && !held.saved) { held.release('stop').catch(() => {}); await exited(child, 60000); }
    // (its pipe closed once it is gone — finish —: it would go on at once)
    await stopChild(child, { signal: 'SIGKILL' });
    return;
  }
  if (save && rcon) {
    // (an export or a backup under way turned its saving off)
    if (w.silent) await rcon.command('save-on').catch(() => {});
    try { keepDifficulty(w, await rcon.command('difficulty')); } catch { /* kept */ }
    // (open to LAN: the world's own default game mode back in its level.dat — the game's LAN mode is never the world's)
    if (w.lan && w.meta.settings.gameMode !== 'hardcore') await rcon.command(`defaultgamemode ${w.meta.settings.gameMode === 'creative' ? 'creative' : 'survival'}`).catch(() => {});
    if (farewell) await rcon.command(`kick @a ${worldText(w.language, ...farewell)}`).catch(() => {});
    // (its console lost: the signal at once)
    const told = await rcon.command('stop').then(() => true, () => false);
    if (told) await exited(child, 60000);
  }
  await stopChild(child, { signal: save ? 'SIGTERM' : 'SIGKILL', graceMs: save ? 60000 : 1000 });
}
/** Once `child` has exited, `ms` at most when given. */
const exited = (child, ms) => (child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise((resolve) => { const t = ms && setTimeout(resolve, ms); child.once('exit', () => { clearTimeout(t); resolve(); }); }));
function keepDifficulty(w, answer) { const d = /difficulty is (\w+)/i.exec(answer)?.[1]?.toLowerCase(); if (d && ['peaceful', 'easy', 'normal', 'hard'].includes(d)) w.meta.difficulty = d; }
/** A line of the chat for a world's player, in their language (worldText's key and values). */
const tell = (w, ...text) => (w.rcon && !w.held ? w.rcon.command(`tellraw @a[name=${w.meta.player}] ${JSON.stringify({ text: worldText(w.language, ...text), color: 'yellow' })}`).catch(() => {}) : undefined);

/**
 * A world's server held while its pause menu is open (minecraft-world-hold.js: nothing ticks, its player neither), its
 * world saved to the disk first, as the game does; let go when it closes. One turn at a time, the last wish wins: a
 * request that crosses another leaves the world as the last one asked.
 */
function pause(w, wanted) {
  // (never one open to LAN, nor being opened)
  w.wantHeld = wanted && !w.lan;
  const { child } = w;
  w.turning ??= (async () => {
    try {
      while (w.child && w.rcon && !w.stopping && w.wantHeld !== !!w.held) if (w.wantHeld) await hold(w); else await letGo(w);
    } catch (e) {
      w.wantHeld = !!w.held; console.error(`world ${w.id}: pause: ${e.message}`);
      if (w.child && w.child === child && Date.now() - w.heard >= HUNG * 1000) hung(w, e.message);
    }
  })().finally(() => { w.turning = null; });
  return w.turning;
}
async function hold(w) {
  const { child, rcon } = w, wanted = () => w.wantHeld && !w.stopping && w.child === child;
  if (!w.aside || w.aside.closed) w.aside = await consoleOf(w);
  keepDifficulty(w, await rcon.command('difficulty'));
  // (its files being read, by an export or a backup: nothing written now; it saves when it closes)
  const saved = !w.quiet && /Saved the game/i.test(await rcon.command('save-all flush'));
  w.heard = Date.now();
  if (!wanted()) return;
  const held = await holdServer({ dir: w.dir, console: rcon, aside: w.aside, wanted, limit: HUNG * 1000 });
  if (held && w.child === child) w.held = { at: Date.now(), saved, gone: 0, ...held }; else held?.drop();
}
async function letGo(w) {
  const { release } = w.held;
  await release();
  w.held = null; w.heard = Date.now();
  await silence(w);
  if (w.asked) { w.asked = false; await simulate(w); }
}
const consoleOf = async (w) => rconClient({ port: w.port + 100, password: w.password, timeout: 5000, commandTimeout: HUNG * 1000 });

/**
 * A world's files read by an export or a backup: its saves off, all of it on the disk first, until each reader is done
 * (`unquiet`). A held world writes nothing: it is not waited for — its saves off, or on again, when it goes on.
 */
async function quiet(w) { w.quiet++; await w.turning; await silence(w); }
async function unquiet(w) { w.quiet--; await w.turning; await silence(w); }
async function silence(w) {
  const want = w.quiet > 0;
  if (!w.child || !w.rcon || w.held || w.stopping || w.state !== 'running' || w.silent === want) return;
  w.silent = want;
  try { await w.rcon.command(want ? 'save-off' : 'save-on'); if (want) await w.rcon.command('save-all flush'); } catch (e) { console.error(`world ${w.id}: saves ${want ? 'off' : 'on'}: ${e.message}`); }
}
/** Whether a connection to a world's port is up (its player's: a held server cannot say who is in it), or null when it cannot be read. */
function connected(port) {
  let read = false; const hex = port.toString(16).toUpperCase().padStart(4, '0');
  for (const f of ['tcp', 'tcp6']) {
    try { const text = fs.readFileSync(`/proc/net/${f}`, 'utf8'); read = true; if (new RegExp(`^ *\\d+: [0-9A-F]+:${hex} [0-9A-F]+:[0-9A-F]{4} 01 `, 'm').test(text)) return true; } catch { /* the other one */ }
  }
  return read ? false : null;
}

/**
 * Every second, a starting world: running once its console answers (the server opens it once its world is loaded — its
 * game port answers before; its player waits on it). Every 5 s, each running world's players (its console's `list`);
 * idle ones stopped. What goes wrong with one world is its own: the others are followed all the same, never waiting for it.
 */
let ticks = 0;
const poll = setInterval(() => {
  ticks++;
  for (const w of running()) {
    // (a probe under way as it was held waits in its console until it goes on)
    if (w.held) { if (ticks % 5 === 0) followHeld(w); continue; }
    if (w.probing || !(w.state === 'starting' || w.lan || ticks % 5 === 0)) continue;
    w.probing = true;
    (async () => { if (w.state === 'starting' || ticks % 5 === 0) await probe(w); if (w.lan) await lanProbe(w); })()
      .catch((e) => console.error(`world ${w.id}: ${e.message}`)).finally(() => { w.probing = false; });
  }
}, 1000);

/**
 * Every second, a world open to LAN: its players (its console's `list`); a guest just in gets the world's LAN game mode
 * — at each join, as the game forces it on a LAN world's players, a hardcore world's aside — and, with commands, made an
 * operator (by a selector: no name looked up); the world stopped once its owner has been away QUIT_GRACE s (the game's
 * LAN world ends with its host).
 */
async function lanProbe(w) {
  const { rcon } = w; if (!rcon || w.stopping || w.state !== 'running') return;
  let online; try { online = playersOf(await rcon.command('list')); } catch { return; }
  const lan = w.lan; if (!lan) return;
  for (const name of lan.applied) if (!online.includes(name)) lan.applied.delete(name);
  for (const name of online) {
    if (name === w.meta.player || lan.applied.has(name)) continue;
    lan.applied.add(name);
    if (w.meta.settings.gameMode !== 'hardcore') await rcon.command(`gamemode ${lan.gameMode} ${name}`).catch(() => {});
    if (lan.commands) await rcon.command(`op @a[name=${name},limit=1]`).catch(() => {});
  }
  if (online.includes(w.meta.player)) lan.away = 0;
  else if (!lan.away) lan.away = Date.now();
  else if (Date.now() - lan.away > QUIT_GRACE * 1000) halt(w, 'its owner left it while it was open to LAN');
}
/** The names in the answer of a console's `list`. */
const playersOf = (out) => (/online:(.*)$/s.exec(out)?.[1] ?? '').split(',').map((n) => n.trim()).filter((n) => /^[A-Za-z0-9_]{3,16}$/.test(n));
/**
 * A world just made, before its player is let in: the game rules it was made with (each by the game's own command: one it
 * does not know is left at its default), its biome's data pack gone (its own settings have the biome). Given up at once
 * when its console is lost (thrown) or its server `gone` — deleted by its player, crashed, stopped —: done again, whole,
 * at its next start.
 */
async function firstStart(w, rcon, gone) {
  const rules = Object.entries(w.meta.settings.gameRules ?? {});
  for (const [rule, value] of rules) {
    const out = await rcon.command(`gamerule ${rule} ${value}`);
    if (gone()) return;
    if (!out.includes(`set to ${value}`)) console.error(`world ${w.id}: gamerule ${rule} ${value}: ${out}`);
  }
  // (on disk at once: set this one time only)
  if (rules.length) await rcon.command('save-all');
  if (!gone()) dropBiomePack(path.join(w.dir, 'world'));
}
async function probe(w) {
  const { child } = w, gone = () => w.child !== child || w.stopping;
  if (!child || w.stopping) return;
  if (w.state === 'starting') {
    // (its stage — an older world's files upgraded, an optimization's chunks, the spawn area — and its percentage; the
    // optimization's counts for the game's OptimizeWorldScreen)
    const p = progressOf(w);
    if (p) {
      w.progress = p.progress;
      if (p.stage === 'upgrade' || p.stage === 'optimize') w.stage = p.stage;
      else if (p.stage === 'spawn' && !w.optimizing) w.stage = null;
      if (w.optimizing && p.optimize) Object.assign(w.optimize, p.optimize);
      const key = `${p.stage} ${p.progress} ${p.optimize?.done ?? ''} ${p.optimize?.status ?? ''}`;
      if (key !== w.advanced) { w.advanced = key; w.advancedAt = Date.now(); }
    }
    let rcon = null;
    try {
      rcon = await consoleOf(w);
      if (gone()) { rcon.close(); return; }
      w.rcon = rcon;
      if (!w.meta.started && !w.optimizing) await firstStart(w, rcon, gone);
    } catch (e) {
      if (rcon) { if (!gone()) console.error(`world ${w.id}: first start: ${e.message}`); rcon.close(); if (w.rcon === rcon) w.rcon = null; }
      // (not ready 5 min after its start — or after its upgrade's last step: a big world's takes longer)
      if (!gone() && Date.now() - Math.max(w.since, w.advancedAt ?? 0) > 300000) { w.error = 'start'; halt(w, 'not ready 5 min after its start or its last progress', { save: false }); }
      return;
    }
    if (gone()) return;
    w.management.port = managementPort(logOf(w) ?? '');
    // (empty from now on, not from its launch: its player, who waits for it, is on their way in)
    w.state = 'running'; w.progress = undefined; w.stage = null; w.heard = w.idleSince = Date.now();
    // (its data in this server's release now: the server saved its level.dat once it had loaded it)
    w.level = readLevel(w);
    console.log(`world ${w.id} "${w.meta.name}" running on ${w.port} (${((Date.now() - w.since) / 1000).toFixed(1)} s)`);
    // (an optimization: every chunk upgraded before its world loaded — stopped now, saved)
    if (w.optimizing) { w.optimize.ready = true; halt(w, w.optimize.failed ? 'its upgrader failed' : 'optimized'); return; }
    if (!w.meta.started) { w.meta.started = Date.now(); writeMeta(w); }
    // (it runs on its files: those of before its player's change of name are no longer needed, nor, a week old, a copy
    // that its account's margin did not hold)
    forgetMove(w.dir);
    for (const b of copiesOf(w)) if (b.over && Date.now() - b.at > 7 * 86400000) dropCopy(w, b, 'over the account\'s margin, a week old');
    // (its files being read already: a backup's or an export's saves held for it too)
    if (backup && !backup.worlds.has(w)) { backup.worlds.add(w); await quiet(w); } else await silence(w);
    // (its seed as its server made it — a blank or a word seed is its number only there —, kept for the game's
    // Re-Create: its console's `seed`, "Seed: [<n>]", once)
    if (w.meta.seed === undefined) {
      const seed = /\[(-?\d+)\]/.exec(await rcon.command('seed').catch(() => ''))?.[1];
      if (seed) { w.meta.seed = seed; writeMeta(w); }
    }
    return;
  }
  // (its console: the server's own thread answers it, where its status is its network's — a server that hangs has one. A
  // tick as long as it takes is waited for — a large blast —, HUNG s without a word is a server that will not come back)
  let players;
  try {
    if (!w.rcon || w.rcon.closed) w.rcon = await consoleOf(w);
    players = playersOf(await w.rcon.command('list')).length;
  } catch (e) {
    if (gone() || w.held) return;
    w.rcon?.close(); w.rcon = null;
    if (Date.now() - w.heard > HUNG * 1000) hung(w, e.message);
    return;
  }
  w.heard = Date.now();
  if (gone() || w.held) return;
  w.players = players;
  // (the bonus chest of a world made before its server placed it itself (launch), its player never in yet: beside the
  // world's spawn — where the console's commands run —, once its player is there: the server keeps no chunk loaded before)
  if (w.players > 0 && w.meta.settings.bonusChest && !w.meta.bonusChest) {
    const out = await w.rcon.command('place feature minecraft:bonus_chest').catch((e) => e.message);
    if (/^Placed/i.test(out)) { w.meta.bonusChest = Date.now(); writeMeta(w); }
    console.log(`world ${w.id}: bonus chest: ${out}`);
    if (gone()) return;
  }
  // (back in after a quit: not stopped)
  if (w.players > 0) { w.meta.lastPlayed = Date.now(); if (w.quitAt && Date.now() - w.quitAt > 15000) w.quitAt = 0; }
  if (ticks % 60 < 5) { if (w.players) await followSpace(w); if (gone()) return; }
  // (stopped IDLE s after its last player left; QUIT_GRACE s after its player saved and quit; not while a backup reads it)
  const quit = !!w.quitAt && !w.players, idle = idleFor(w, w.players, IDLE);
  if (backup) return;
  if (quit ? Date.now() - w.quitAt > QUIT_GRACE * 1000 : idle) halt(w, quit ? 'its player saved and quit' : `${IDLE} s without players`);
}

/**
 * A paused world: a held server says nothing. Its player gone — the page closed, the link lost —, it waits for them as a
 * quit world does, then it is closed as it was saved; PAUSE_CLOSE s after the pause too: "Back to Game" opens it again.
 */
function followHeld(w) {
  const { held } = w;
  if (connected(w.port) !== false) held.gone = 0; else held.gone ||= Date.now();
  if (backup || w.stopping) return;
  if (held.gone && Date.now() - held.gone > QUIT_GRACE * 1000) halt(w, 'its player left it paused');
  else if (Date.now() - held.at > PAUSE_CLOSE * 1000) halt(w, `paused for ${PAUSE_CLOSE} s`);
}

/**
 * An account's space while its world is played — it grows: flights over new land —, its files' size read every minute:
 * said in the chat at 80, 100 and 140 % of its quota, once each; the world saved and closed, with the reason, past its
 * ceiling (QUOTA_STOP).
 */
async function followSpace(w) {
  const used = usage(w.owner), { quota } = limitsOf(w.owner), sizes = [{ bytes: used }, { bytes: quota }];
  if (used > Math.max(QUOTA_STOP * quota, w.startUsage + QUOTA_STEP * quota)) { w.error = 'quota'; halt(w, `its account is over ${QUOTA_STOP} × its disk quota`, { farewell: ['quota', ...sizes] }); return; }
  const level = [0.8, 1, 1.4].filter((part) => used >= part * quota).length;
  if (level > w.warned) { w.warned = level; await tell(w, ['space80', 'space100', 'space140'][level - 1], ...sizes); }
}

/** A server whose own thread has not answered for HUNG s: stopped (what it can still save, saved), the reason kept with its world. */
function hung(w, why) {
  w.error = 'hung'; w.meta.ended = { at: Date.now(), reason: 'hung', why }; writeMeta(w);
  console.error(`world ${w.id} "${w.meta.name}": its server has not answered for ${Math.round((Date.now() - w.heard) / 1000)} s (${why})`);
  w.stopping = true; w.state = 'stopping';
  stopChild(w.child, { graceMs: 20000 });
}

/** Why one more JVM may not start, `minus` of the running ones stopped first ('full', 'memory'), or null. */
const room = (minus) => admission({
  running: running().length - minus,
  maxRunning: importing ? MAX_DURING_IMPORT : MAX_RUNNING,
  // (a JVM that ran a world gives back its heap at least)
  availableMB: availableMB() + minus * W.heapMB - (importing ? IMPORT_MB : 0),
  heapMB: W.heapMB, floorMB: FLOOR_MB,
});
/** Since when nobody is in a running world that may be closed for another player, or null: quit, or empty for EMPTY_FIRST s. */
const emptySince = (w) => {
  if (!w.child || w.state !== 'running' || w.stopping || w.pending || w.optimizing || w.quiet || (w.lan && w.players)) return null;
  const since = w.held ? w.held.gone : w.players ? 0 : w.quitAt || w.idleSince;
  return since && (w.quitAt || Date.now() - since > EMPTY_FIRST * 1000) ? since : null;
};
/**
 * The worlds to stop so that one more may start, `others` — the player's own — first, then, while there is no room, those
 * nobody is in, the one empty the longest first: { stop, why } (`why`: no room even so).
 */
function roomFor(w, others) {
  const own = others.length + (w.child ? 1 : 0), stop = [...others];
  const empty = running().filter((o) => o !== w && !others.includes(o) && emptySince(o) !== null).sort((a, b) => emptySince(a) - emptySince(b));
  let why = room(own), taken = 0;
  while (why && taken < empty.length) { stop.push(empty[taken++]); why = room(own + taken); }
  return why ? { stop: others, why } : { stop, why };
}

/**
 * How a stopped world's data compares with this server's release, for a start: { level, upgrade, upgradeCopy } —
 * `upgrade` when it is of an older release (upgraded by this server), `upgradeCopy` when it has no copy of that data
 * yet (made first) —, or { error }: 'newer' (a world of a newer release: the game refuses a downgrade's risk here,
 * nothing started), 'room' (no room for a copy its player asked for: `copy`; an upgrade's is made all the same).
 */
function versionCheck(w, { copy = false } = {}) {
  const level = w.child ? null : readLevel(w);
  if (level && level.dataVersion > release.dataVersion) return { error: 'newer', level };
  const upgrade = !!level && level.dataVersion < release.dataVersion;
  // (one copy of an older world's data before its upgrade: a start that failed or was given up — its level.dat not
  // saved since, the same release and last play — makes none again, the margin not filled by copies of one state)
  const upgradeCopy = upgrade && !(w.meta.backups ?? []).some((b) => b.reason === 'upgrade' && b.dataVersion === level.dataVersion
    && (b.lastPlayed ?? null) === (level.lastPlayed ?? null) && fs.existsSync(path.join(w.dir, b.file)));
  // (a copy of a world that has a folder — a running one has —: its room in the account's margin, its oldest copies gone if
  // they must. An upgrade's copy has none to refuse it: its world could not be opened any more)
  if (copy && !upgradeCopy && (level || w.child) && backupRoom(w).is === 'over') return { error: 'room', level };
  return { level, upgrade, upgradeCopy };
}

/** The account's other worlds that run. */
const othersOf = (w) => running().filter((o) => o.owner === w.owner && o !== w);
/**
 * A world's turn to run (play's and optimize's), `steps` one after the other — a copy kept first, its player's files moved,
 * then its server's start. Before each: the account's other worlds, those empty that leave it their place — and this one,
 * if it runs — stopped, saved; and room, since others start meanwhile: a world being stopped for this one may be asked for
 * again by its player; the first of the two to start has the place, the other takes another's or is refused (`full`), never
 * left waiting for that player to leave. Its failures end in the world's state and error.
 */
function startTurn(w, { steps, why, failed }) {
  const { owner } = w, end = (error) => { if (error) { w.error = error; console.log(`world ${w.id}: not started (${error})`); } failed(); };
  (async () => {
    for (const step of steps) {
      for (;;) {
        // (deleted meanwhile: its folder is gone, not made again by its copy or its start; another of its player's asked for since)
        if (shuttingDown || worlds.get(w.id) !== w) { end(); return; }
        if (lastAsked.get(owner) !== w) { end('busy'); return; }
        const going = [...roomFor(w, othersOf(w)).stop, ...(w.child ? [w] : [])], children = going.map((o) => o.child);
        if (!going.length) break;
        await Promise.all(going.map((o) => halt(o, o === w ? why : o.owner === w.owner ? 'its owner plays another world' : 'empty, its place given to a player who asks for one')));
        // (the servers there were: one of these worlds may run again by now)
        await Promise.all(children.map((child) => exited(child)));
        await w.turning;
      }
      const none = room(0);
      if (none) { end(none); return; }
      await step();
    }
  })().catch((e) => { w.state = 'failed'; w.error = e.error ?? 'start'; console.error(`world ${w.id}: ${e.message}`); failed(); })
    .finally(() => { w.pending = false; if (!w.child) w.stage = null; });
}

/**
 * A world started (202) for its owner's `player`, once another of theirs is stopped and there is room — a world of an
 * older release copied first, then upgraded by this server as it loads it (the game's own open of an older world).
 */
async function play(w, player, simulation, language) {
  if (typeof player !== 'string' || !/^[A-Za-z0-9_]{3,16}$/.test(player)) return [400, { error: 'player' }];
  if (shuttingDown) return [503, { error: 'offline' }];
  if (w.optimizing || beingRestored(w)) return [409, { error: 'busy' }];
  if (language) w.language = worldLanguage(language);
  // (the player's Simulation Distance: its server's from its start, or now when it runs already)
  if (Number.isInteger(simulation)) { w.simulation = simulation; if (w.child && w.state === 'running') await simulate(w); }
  // (the one its account wants from here on, only once it is accepted: a world refused below leaves the one asked before it on its way)
  if (w.pending) { lastAsked.set(w.owner, w); return [202, { world: view(w) }]; }
  // (running: its player comes back — no stop any more, whatever was counted since they left; one being stopped is started again below)
  if (w.child && !w.stopping && w.meta.player === player) { lastAsked.set(w.owner, w); await comeBack(w); return [w.state === 'running' ? 200 : 202, { world: view(w) }]; }
  // (an account far over its disk quota plays none of its worlds until it frees room: a played world grows — followSpace)
  if (usage(w.owner) >= QUOTA_MOST * limitsOf(w.owner).quota) return [409, { error: 'quota' }];
  const { error, upgrade, upgradeCopy } = versionCheck(w);
  if (error) { console.log(`world ${w.id}: not started (${error})`); return [409, { error }]; }
  // (one of an account's worlds at a time: the game runs one; another of its own stopped first, saved)
  const { why } = roomFor(w, othersOf(w));
  if (why) { console.log(`world ${w.id}: not started (${why})`); return [503, { error: why }]; }
  lastAsked.set(w.owner, w);
  w.pending = true; w.error = null; w.progress = 0; w.optimize = undefined;
  startTurn(w, { steps: [...(upgradeCopy ? [copyStep(w, 'upgrade')] : []), () => rename(w, player), () => launch(w, player, { upgrade })], why: 'its player changed names', failed: () => {} });
  return [202, { world: view(w) }];
}
const copyStep = (w, reason) => () => { w.stage = 'backup'; return makeBackup(w, reason); };
/** A running world's player on their way into it: its pause ended, no stop under way of being counted. */
async function comeBack(w) {
  w.quitAt = 0; w.idleSince = Date.now(); if (w.lan) w.lan.away = 0;
  await pause(w, false);
}

/** A running world's simulation distance set to its player's, at once (as the game's integrated server takes the option). */
async function simulate(w) {
  if (!w.management?.port) return false;
  // (held: once it goes on)
  if (w.held || w.turning) { w.asked = true; return true; }
  const distance = simulationDistance(w.simulation, W.viewDistance);
  try { await managementCall({ ...w.management, method: 'serversettings/simulation_distance/set', params: [distance] }); return true; } catch (e) { console.error(`world ${w.id}: simulation distance: ${e.message}`); return false; }
}

/**
 * The game's Optimize World (202): the world stopped, saved, if it runs, a copy kept first with `backup` (always for a
 * world of an older release, as before its upgrade), then its server run with --forceUpgrade [--eraseCache] and stopped
 * once it has started (launch's `optimize`); its `optimize` { state: running | done | failed, status, done, total,
 * percent } in its view. A world never played has nothing to optimize: done at once.
 */
function optimizeWorld(w, { backup, eraseCache }) {
  if (w.pending || w.optimizing || w.exporting || beingRestored(w) || shuttingDown) return [409, { error: 'busy' }];
  const { error, level, upgrade, upgradeCopy } = versionCheck(w, { copy: backup });
  if (error) return [409, { error }];
  if (!w.child && !level) { w.optimize = { state: 'done', status: 'optimizeWorld.stage.finished', done: 0, total: 0, percent: 100 }; return [200, { world: view(w) }]; }
  const { why } = roomFor(w, othersOf(w));
  if (why) return [503, { error: why }];
  lastAsked.set(w.owner, w);
  const copy = backup || upgradeCopy;
  w.pending = true; w.optimizing = true; w.error = null; w.progress = 0; w.stage = copy ? 'backup' : 'optimize';
  w.optimize = { state: 'running', status: 'optimizeWorld.stage.counting', done: 0, total: 0, percent: 0 };
  console.log(`world ${w.id} "${w.meta.name}": optimization asked (${copy ? 'copied first' : 'no copy'}${eraseCache ? ', cached data erased' : ''})`);
  startTurn(w, {
    steps: [...(copy ? [copyStep(w, upgradeCopy ? 'upgrade' : 'optimize')] : []), () => launch(w, w.meta.player, { upgrade, optimize: { eraseCache: eraseCache === true } })], why: 'its owner optimizes it',
    failed: () => { if (w.optimizing) { w.optimizing = false; Object.assign(w.optimize, { state: 'failed', status: 'optimizeWorld.stage.failed' }); } },
  });
  return [202, { world: view(w) }];
}

/**
 * The world's folder as a zip (`zip` of the game's world folder) streamed to `res`, saved first — a running world's
 * saving off while it is read, and on again whatever happens: the download given up, zip failing —; one export of a
 * world at a time. [status, json] when it could not start, else undefined once `res` is answered.
 */
async function exportZip(w, res) {
  // (an optimization rewrites its files, a restore replaces them: not read meanwhile)
  if (w.exporting || w.optimizing || beingRestored(w)) return [409, { error: 'busy' }];
  w.exporting = true;
  // (the download given up — the player's browser, or the Orthros server's timeout —, at any moment: zip stopped, not left
  // blocked on its full pipe)
  let zip = null;
  const gone = () => res.closed || res.destroyed, stop = () => { if (zip && zip.exitCode === null && zip.signalCode === null) zip.kill('SIGKILL'); };
  res.once('close', stop);
  try {
    await quiet(w);
    if (gone()) return undefined;
    zip = spawn('zip', ['-q', '-r', '-', 'world', '-x', 'world/session.lock'], { cwd: w.dir, stdio: ['ignore', 'pipe', 'ignore'] });
    const closed = new Promise((resolve) => { zip.once('close', resolve); });
    const started = await new Promise((resolve) => {
      zip.once('spawn', () => resolve(true));
      zip.on('error', (e) => { console.error(`world ${w.id}: export: ${e.message}`); resolve(false); });
    });
    if (!started) return [500, { error: 'export' }];
    if (gone()) { stop(); await closed; return undefined; }
    const file = `${w.meta.name.replace(/[^\p{L}\p{N} _-]/gu, '').trim().slice(0, 48) || 'world'}.zip`;
    res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="world.zip"; filename*=UTF-8''${encodeURIComponent(file)}` });
    zip.stdout.pipe(res, { end: false });
    // (a zip that failed midway: the download fails too, not a truncated file taken for the world)
    if (await closed === 0) res.end(); else res.destroy();
    return undefined;
  } finally {
    w.exporting = false;
    await unquiet(w);
    settle(w);
  }
}

/** Run validation and conversion in a killable process group (Node and its JVM): after the worlds being played, which
 * share the unit's processors (nice). */
function convertBrowserWorld(archive, worldDir, player, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn('nice', [
      '-n', '15', process.execPath, '--max-old-space-size=512', IMPORT_RUNNER, archive, worldDir, player, java, releaseFile,
    ], { detached: true, cwd: path.dirname(archive), stdio: ['ignore', 'pipe', 'pipe'] });
    const stop = () => {
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') console.error(error); }
      }
    };
    let output = '', stderr = '', failure;
    const timer = setTimeout(() => {
      failure = Object.assign(new Error('world conversion timed out'), { status: 504, error: 'importTimeout' });
      stop();
    }, WORLD_IMPORT_MS + 10_000);
    signal.addEventListener('abort', stop, { once: true });
    child.stdout.on('data', (data) => {
      output += data;
      if (output.length > 16_384) { failure = new Error('invalid world conversion response'); stop(); }
    });
    child.stderr.on('data', (data) => { stderr = (stderr + data).slice(-2000); });
    child.on('error', (error) => { failure ??= error; });
    child.once('close', (code) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      if (failure) reject(failure);
      else if (signal.aborted) reject(signal.reason);
      else if (code !== 0) reject(new Error(`world conversion exited (${code}): ${stderr.trim()}`));
      else {
        try { resolve(JSON.parse(output)); } catch (error) { reject(error); }
      }
    });
  });
}

function importQuota(owner, bytes) {
  const { maxWorlds, quota } = limitsOf(owner);
  if ([...worlds.values()].filter((w) => w.owner === owner).length >= maxWorlds) return 'many';
  return usage(owner) + bytes >= quota ? 'quota' : null;
}

/** Publish a private world only once its data and the original archive are on disk. */
async function importBrowserWorld(req, res, owner, player) {
  if (!BROWSER_IMPORT) return [422, { error: 'importUnsupported' }];
  if (!/^u:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(owner ?? '') || !WORLD_PLAYER.test(player ?? '')) return [400, { error: 'name' }];
  if (shuttingDown) return [503, { error: 'offline' }];
  if (importing) return [409, { error: 'busy' }];
  if (running().length > MAX_DURING_IMPORT) return [503, { error: 'full' }];
  if (availableMB() - IMPORT_MB < FLOOR_MB) return [503, { error: 'memory' }];
  const cancel = new AbortController();
  importing = Object.assign(cancel, { owner });
  const abort = () => cancel.abort();
  res.once('close', abort);
  let stage;
  try {
    const quota = importQuota(owner, 0);
    if (quota) return [409, { error: quota }];
    const { error, status, bytes } = await readWorldUpload(req, cancel.signal);
    if (error) return [status, { error }];
    cancel.signal.throwIfAborted();
    const accountDir = path.join(root, ownerDir(owner));
    fs.mkdirSync(accountDir, { recursive: true, mode: 0o700 });
    stage = fs.mkdtempSync(path.join(accountDir, '.import-'));
    const archive = path.join(stage, 'browser-source.zip');
    await fs.promises.writeFile(archive, bytes, { flag: 'wx', mode: 0o600, signal: cancel.signal });
    const result = await convertBrowserWorld(archive, path.join(stage, 'world'), player, cancel.signal);
    cancel.signal.throwIfAborted();
    if (result.failed) throw Object.assign(new Error('world conversion out of time'), { status: 504, error: result.failed });
    if (result.refused) {
      console.log(`browser world import refused for ${owner}: ${result.refused} ${JSON.stringify(result.detail)}`);
      // (why, for the player: refusalReason, and what it names — an item, a block, a file of the archive)
      return result.reason === 'size' ? [413, { error: 'importSize', reason: 'world' }] : [422, { error: 'importUnsupported', reason: result.reason, detail: result.detail }];
    }
    for (const who of result.leftOut ?? []) console.log(`browser world import for ${owner}: ${who}`);
    const checked = worldRequest(result.settings);
    if (checked.error) throw new Error(`imported world settings: ${checked.error}`);
    let wid, dir;
    do {
      wid = randomBytes(6).toString('hex');
      dir = path.join(accountDir, wid);
    } while (worlds.has(wid) || fs.existsSync(dir));
    const meta = { id: wid, owner, guest: guests.has(owner) || undefined, player, name: checked.world.name, created: Date.now(), version: release.version, settings: checked.world };
    const w = { id: wid, owner, dir: stage, meta, state: 'stopped', child: null, size: null, quiet: 0 };
    w.level = readLevel(w);
    if (w.level?.dataVersion !== release.dataVersion) throw new Error('imported world has an unexpected data version');
    fs.writeFileSync(path.join(stage, META), JSON.stringify(meta, null, 2), { flag: 'wx', mode: 0o600 });
    w.size = sizeOf(stage);
    const finalQuota = importQuota(owner, w.size);
    if (finalQuota) return [409, { error: finalQuota }];
    fs.renameSync(stage, dir);
    stage = undefined;
    w.dir = dir;
    worlds.set(wid, w);
    console.log(`world ${wid} imported from browser for ${owner}`);
    return [201, { world: view(w) }];
  } catch (error) {
    if (cancel.signal.aborted) return [503, { error: 'offline' }];
    console.error(`browser world import for ${owner}: ${error.message}`);
    return [error.status ?? 500, { error: error.error ?? 'storage' }];
  } finally {
    res.removeListener('close', abort);
    if (stage) await fs.promises.rm(stage, { recursive: true, force: true }).catch((error) => console.error(`browser world cleanup: ${error.message}`));
    importing = null;
  }
}

/** A world gone, files and all: its server stopped at once, its folder out of the way, removed next. */
async function removeWorld(w) {
  if (w.child) await halt(w, 'deleted', { save: false });
  // (stopping already, its world being saved: not waited for, nor left writing in a folder being removed)
  if (w.child) await stopChild(w.child, { signal: 'SIGKILL' });
  worlds.delete(w.id);
  const gone = `${w.dir}.deleted-${Date.now()}`; fs.renameSync(w.dir, gone);
  fs.promises.rm(gone, { recursive: true, force: true }).then(() => fs.promises.rmdir(path.dirname(gone)).catch(() => { /* other worlds in it */ }), (e) => console.error(`${gone}: ${e.message}`));
  console.log(`world ${w.id} "${w.meta.name}" deleted`);
}

/**
 * Account `from` merged into `into`: its worlds are `into`'s — one being played goes on, its folder moved once it has
 * stopped (settle), its player's files at its next start when the name changes (movePlayer) —, or deleted (`into` null),
 * its worlds with it. Asked again, nothing is left to do.
 */
async function goneAccount(from, into) {
  const account = (o) => typeof o === 'string' && /^u:[\w-]{1,64}$/.test(o);
  if (!account(from) || (into !== null && (!account(into) || into === from))) return [400, { error: 'account' }];
  // (a browser world on its way into it: not published for an account that is gone)
  if (importing?.owner === from) importing.abort();
  const mine = [...worlds.values()].filter((w) => w.owner === from);
  for (const w of mine) {
    if (into === null) { await removeWorld(w); continue; }
    w.owner = into; Object.assign(w.meta, { owner: into, guest: guests.has(into) || undefined }); writeMeta(w); settle(w);
  }
  guests.delete(from);
  if (mine.length) console.log(`${from} ${into === null ? 'deleted' : `merged into ${into}`}: ${mine.length} worlds ${into === null ? 'deleted' : 'moved'}`);
  return [200, { worlds: mine.length }];
}

/**
 * The worlds' files left still for a backup (tools/backup.sh, around its snapshot), POST /backup { hold: true | false }: every
 * running world's saves off, all of it on the disk — a paused one's are there already —, a world that starts meanwhile the
 * same, none stopped for want of players; its players play on. Given back when told to, or BACKUP_HOLD s later whatever
 * became of the backup. A server that does not answer is not waited for more than 20 s.
 */
async function holdForBackup(on) {
  if (on) {
    backup ??= { worlds: new Set(), timer: null };
    clearTimeout(backup.timer); backup.timer = setTimeout(() => { console.error(`a backup held the worlds for ${BACKUP_HOLD} s: given back`); holdForBackup(false); }, BACKUP_HOLD * 1000); backup.timer.unref();
    const { worlds: held } = backup, late = [];
    await Promise.all(running().filter((w) => w.state === 'running' && !w.stopping && !held.has(w)).map((w) => { held.add(w); return Promise.race([quiet(w), new Promise((r) => { setTimeout(() => { late.push(w.id); r(); }, 20000).unref(); })]); }));
    return [200, { held: held.size, late: late.filter((id) => worlds.get(id)?.silent === false && !worlds.get(id)?.held) }];
  }
  if (!backup) return [200, { held: 0 }];
  const { worlds: held, timer } = backup; backup = null; clearTimeout(timer);
  await Promise.race([Promise.all([...held].map(unquiet)), new Promise((r) => { setTimeout(r, 20000).unref(); })]);
  return [200, { held: 0 }];
}

/**
 * One world put back from a backup by hand, the others played on (docs/backups.md), POST /restore/<id>: { begin: true } — it
 * is closed, saved, its player told why, and not started for half an hour —, its folder replaced, then { begin: false } — it
 * is taken in as its files have it now, one the manager did not have (deleted since) too. Both answer its folder.
 */
async function restoreWorld(wid, begin) {
  if (begin) {
    const w = worlds.get(wid); if (!w) return [404, { error: 'none' }];
    if (w.pending || w.optimizing || w.quiet) return [409, { error: 'busy' }];
    restoring.set(wid, Date.now() + 30 * 60000);
    if (w.child) { const { child } = w; await halt(w, 'to be put back from a backup', { farewell: ['restore'] }); await exited(child, 60000); }
    // (still there: its folder is not free)
    if (w.child) { restoring.delete(wid); return [409, { error: 'running' }]; }
    return [200, { dir: w.dir, name: w.meta.name, player: w.meta.player ?? null }];
  }
  if (worlds.get(wid)?.child) return [409, { error: 'running' }];
  const dir = fs.readdirSync(root).map((o) => path.join(root, o, wid)).find((d) => fs.existsSync(path.join(d, META)));
  if (!dir) return [404, { error: 'none' }];
  // (files restored as root, or by an older number of this service: it could not play them)
  try { for (const f of [path.dirname(dir), dir, path.join(dir, META), path.join(dir, 'world')]) if (fs.existsSync(f)) fs.accessSync(f, fs.constants.W_OK); } catch { return [409, { error: 'owner', dir }]; }
  // (its owner is who has it now: the account it was of in that backup may have been merged since)
  const known = worlds.get(wid), w = takeIn(wid, dir);
  if (known && known.owner !== w.owner) { w.owner = known.owner; Object.assign(w.meta, { owner: w.owner, guest: guests.has(w.owner) || undefined }); writeMeta(w); }
  if (w.meta.guest) guests.add(w.owner);
  restoring.delete(wid); settle(w);
  console.log(`world ${wid} "${w.meta.name}" (${w.owner}) put back from a backup`);
  return [200, { world: view(w), dir: w.dir }];
}
/** Every world this manager has (GET /inventory), for whoever looks after them: whose it is, its player's name, its folder. */
const inventory = () => [...worlds.values()].map((w) => ({ id: w.id, name: w.meta.name, owner: w.owner, player: w.meta.player ?? null, state: view(w).state, paused: !!w.held, players: w.players ?? 0, lastPlayed: w.meta.lastPlayed ?? null, size: worldSize(w), dir: w.dir, ...(w.meta.ended ? { ended: w.meta.ended } : {}) }));

const control = controlServer(W.control, async (req, url, res) => {
  const owner = url.searchParams.get('owner'), guest = url.searchParams.get('guest');
  if (owner && guest !== null) noteGuest(owner, guest === '1');
  if (url.pathname === '/accounts' && req.method === 'POST') { const body = await readJson(req, 1024); return goneAccount(body?.from, body?.into); }
  if (url.pathname === '/inventory' && req.method === 'GET') return [200, { worlds: inventory() }];
  if (url.pathname === '/backup' && req.method === 'POST') return holdForBackup((await readJson(req, 1024))?.hold === true);
  const back = /^\/restore\/([0-9a-f]{12})$/.exec(url.pathname);
  if (back && req.method === 'POST') return restoreWorld(back[1], (await readJson(req, 1024))?.begin === true);
  if (url.pathname === '/worlds' && req.method === 'GET') {
    if (!owner) return [400, { error: 'owner' }];
    const mine = [...worlds.values()].filter((w) => w.owner === owner).map(view).sort((a, b) => (b.lastPlayed ?? b.created) - (a.lastPlayed ?? a.created));
    const { maxWorlds, quota } = limitsOf(owner);
    return [200, { worlds: mine, usage: { bytes: mine.reduce((n, w) => n + w.size, 0), quota }, maxWorlds, running: running().length, maxRunning: MAX_RUNNING, clientVersion: W.clientVersion, browserImport: BROWSER_IMPORT, experiments: EXPERIMENTS }];
  }
  if (url.pathname === '/worlds/import' && req.method === 'POST') {
    const result = await importBrowserWorld(req, res, owner, url.searchParams.get('player'));
    if (!req.complete) res.setHeader('Connection', 'close');
    return result;
  }
  if (url.pathname === '/worlds' && req.method === 'POST') {
    const body = await readJson(req, 65536), checked = worldRequest(body?.world);
    if (typeof body?.owner !== 'string' || !body.owner) return [400, { error: 'owner' }];
    if (checked.error) return [400, checked];
    noteGuest(body.owner, body.guest);
    const mine = [...worlds.values()].filter((w) => w.owner === body.owner), { maxWorlds, quota } = limitsOf(body.owner);
    if (mine.length >= maxWorlds) return [409, { error: 'many' }];
    if (usage(body.owner) >= quota) return [409, { error: 'quota' }];
    let wid; do wid = randomBytes(6).toString('hex'); while (worlds.has(wid));
    const dir = path.join(root, ownerDir(body.owner), wid);
    fs.mkdirSync(dir, { recursive: true });
    const w = { id: wid, owner: body.owner, dir, meta: { id: wid, owner: body.owner, guest: guests.has(body.owner) || undefined, name: checked.world.name, created: Date.now(), version: release.version, settings: checked.world }, state: 'stopped', child: null, size: null, quiet: 0 };
    writeMeta(w); worlds.set(wid, w);
    console.log(`world ${wid} "${w.meta.name}" created for ${body.owner}`);
    return [201, { world: view(w) }];
  }
  const m = /^\/worlds\/([0-9a-f]{12})(?:\/(play|join|pause|save|rename|delete|export|lan|admit|optimize|options|icon|simulation))?$/.exec(url.pathname);
  if (!m) return [404, { error: 'none' }];
  const [, wid, action] = m;
  if (req.method === 'GET' && !action) return [200, { world: view(own(wid, owner)) }];
  if (req.method === 'GET' && action === 'export') {
    const w = own(wid, owner);
    // (a world never played has no folder yet)
    if (!fs.existsSync(path.join(w.dir, 'world', 'level.dat'))) return [404, { error: 'empty' }];
    return exportZip(w, res);
  }
  if (req.method === 'GET' && action === 'options') {
    // (as its files have it; a world never played: as it was asked for)
    const w = own(wid, owner), asked = w.meta.settings, files = readWorldOptions(path.join(w.dir, 'world')), { flat, biome, gameRules, experiments } = { ...asked, ...files };
    // (a chest placed by the console, before r18, is not in the world's own settings)
    return [200, { flat, biome, gameRules, experiments, bonusChest: !!(asked.bonusChest || files.bonusChest) }];
  }
  if (req.method === 'GET' && action === 'icon') {
    const w = own(wid, owner);
    try { return [200, { icon: fs.readFileSync(path.join(w.dir, 'world', 'icon.png')).toString('base64') }]; } catch { return [404, { error: 'none' }]; }
  }
  if (req.method !== 'POST' || !action || action === 'export' || action === 'options') return [405, { error: 'method' }];
  const body = await readJson(req, action === 'icon' ? 131072 : 1024), w = own(wid, body?.owner);
  noteGuest(w.owner, body.guest);
  // (its folder being put back from a backup: nothing starts, writes nor is removed there)
  if (beingRestored(w)) return [409, { error: 'busy' }];
  if (action === 'play') return play(w, body.player, body.simulation, body.language);
  if (action === 'icon') {
    // (icon.png in the world's folder, as the game keeps it: exported and copied with it)
    const file = path.join(w.dir, 'world', 'icon.png'), png = typeof body.icon === 'string' ? Buffer.from(body.icon, 'base64') : null;
    if (png ? !isWorldIcon(png) : body.icon !== null) return [400, { error: 'icon' }];
    if (!png) fs.rmSync(file, { force: true });
    else if (!fs.existsSync(path.dirname(file))) return [409, { error: 'stopped' }];
    else { fs.writeFileSync(`${file}.tmp`, png); fs.renameSync(`${file}.tmp`, file); }
    return [200, { world: view(w) }];
  }
  if (action === 'optimize') return optimizeWorld(w, { backup: body.backup === true, eraseCache: body.eraseCache === true });
  if (action === 'rename') {
    const name = typeof body.name === 'string' && !/\p{C}/u.test(body.name) ? body.name.trim().slice(0, 64) : '';
    if (!name) return [400, { error: 'worldName' }];
    w.meta.name = name; writeMeta(w); return [200, { world: view(w) }];
  }
  if (action === 'delete') { await removeWorld(w); return [200, { deleted: wid }]; }
  if (!w.child || w.state !== 'running' || w.optimizing) return [409, { error: 'stopped' }];
  // (its player's client connects: the gateway's question)
  if (action === 'join') { await comeBack(w); return w.child && !w.stopping ? [200, { port: w.port, player: w.meta.player }] : [409, { error: 'stopped' }]; }
  if (action === 'pause') {
    // (the game's pause menu in single player: all of it stopped while it is open — not a world open to LAN. `page`, `n`: a
    // page's requests in their order: one overtaken by the next on the way changes nothing)
    const { page = '', n = 0 } = body;
    if (w.lan) { await pause(w, false); return [200, { paused: !!w.held }]; }
    if (page && w.pausePage === page && n <= w.pauseN) return [200, { paused: w.wantHeld }];
    w.pausePage = page; w.pauseN = n;
    // (nobody in it: a page that closes says so last)
    if (body.paused === true && connected(w.port) === false) return [200, { paused: false }];
    await pause(w, body.paused === true); return [200, { paused: !!w.held }];
  }
  if (action === 'lan') {
    // (the game's Open to LAN: once — its settings kept until the world stops —, its guests' game mode the server's default
    // from now on (a new guest starts in it), commands for its owner too, its pause menu no longer stopping it: open from
    // this request on, for a pause that crosses it)
    if (!LAN_GAME_MODES.includes(body.gameMode) || typeof body.commands !== 'boolean') return [400, { error: 'request' }];
    if (!w.lan) {
      const lan = w.lan = { gameMode: body.gameMode, commands: body.commands, applied: new Set(), away: 0 };
      await pause(w, false);
      if (!w.rcon || w.held || w.lan !== lan) { if (w.lan === lan) w.lan = null; return [409, { error: 'stopped' }]; }
      if (w.meta.settings.gameMode !== 'hardcore') await w.rcon.command(`defaultgamemode ${body.gameMode}`).catch(() => {});
      if (body.commands && !w.meta.settings.cheats) await w.rcon?.command(`op @a[name=${w.meta.player},limit=1]`).catch(() => {});
      console.log(`world ${w.id} "${w.meta.name}" open to LAN (${body.gameMode}${body.commands ? ', commands' : ''})`);
    }
    return [200, { world: view(w) }];
  }
  // (paused, it is saved already, and goes on only if it is played again)
  if (action === 'save' && w.held?.saved) { if (body.quit === true) w.quitAt = Date.now(); return [200, { saved: true }]; }
  // (its Simulation Distance, set from the pause menu's options: once it goes on)
  if (action !== 'simulation') await pause(w, false);
  if (!w.rcon) return [409, { error: 'stopped' }];
  if (action === 'simulation') {
    if (!Number.isInteger(body.distance)) return [400, { error: 'request' }];
    w.simulation = body.distance;
    return await simulate(w) ? [200, { simulationDistance: simulationDistance(w.simulation, W.viewDistance) }] : [503, { error: 'offline' }];
  }
  if (action === 'admit') {
    // (a guest of a world open to LAN, its name checked by the Orthros server: on the whitelist — written at each start
    // with its owner alone. Never under the name the world is played with — given up since, another player may have chosen
    // it —: offline, the game would take them for its owner, inventory, operator and all)
    if (!w.lan) return [409, { error: 'closed' }];
    const player = body.player;
    if (player !== null && (typeof player !== 'string' || !/^[A-Za-z0-9_]{3,16}$/.test(player))) return [400, { error: 'player' }];
    if (player !== null && player.toLowerCase() === w.meta.player?.toLowerCase()) return [409, { error: 'host' }];
    if (player !== null) {
      const file = path.join(w.dir, 'whitelist.json');
      let list = []; try { list = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* none */ }
      if (!list.some((e) => e?.name === player)) {
        list.push({ uuid: offlineUuid(player), name: player });
        fs.writeFileSync(file, JSON.stringify(list, null, 2));
        await w.rcon.command('whitelist reload').catch(() => {});
      }
    }
    return [200, { port: w.port }];
  }
  // (save: its chunks written now — not while a backup or an export reads its files, `save-all` writes even after `save-off`:
  // that one had it all saved first, and its saves go on once it is done —; quit — the game's "Save and Quit to Title" —:
  // stopped soon after, unless joined again)
  if (!w.quiet) await w.rcon.command('save-all');
  // (open to LAN: its guests leave with their host, the world stopped now — the server's "Server closed" to them)
  if (body.quit === true && w.lan) { halt(w, 'its player saved and quit, its LAN guests with it'); return [200, { saved: true }]; }
  if (body.quit === true) w.quitAt = Date.now();
  return [200, { saved: true }];
});
control.on('listening', () => { try { fs.mkdirSync(state, { recursive: true }); fs.writeFileSync(path.join(state, 'control.json'), JSON.stringify({ port: W.control })); } catch (e) { console.error(`control.json: ${e.message}`); } });
control.on('error', (e) => { console.error(`control: ${e.message}`); process.exit(1); });

/**
 * The manager stopped (systemd: a new release, the machine): the worlds nobody is in and the paused ones closed at once;
 * the others' players told in the chat, their worlds saved and closed NOTICE s later.
 */
async function stopWorlds() {
  // (whoever just came in too: the players' count is up to 5 s old)
  const played = running().filter((w) => w.state === 'running' && (w.players || connected(w.port)) && !w.held && !w.stopping), why = 'the manager stops';
  for (const w of running()) if (!played.includes(w)) halt(w, why);
  if (played.length) { for (const w of played) tell(w, 'restart', NOTICE); await new Promise((r) => { setTimeout(r, NOTICE * 1000); }); }
  for (const w of played) halt(w, why, { farewell: ['restarted'] });
}
onShutdown({
  before: () => { shuttingDown = true; importing?.abort(); clearInterval(poll); },
  stopAll: stopWorlds,
  alive: () => running().length > 0 || importing !== null,
  killAll: () => { for (const w of running()) w.child?.kill('SIGKILL'); },
  graceMs: 90000 + NOTICE * 1000,
});
