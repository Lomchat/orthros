// What a player of a Minecraft private world would lose (tools/minecraft/worlds.mjs, src/server/ports/minecraft-world-player.js,
// minecraft-world-hold.js): their pets at a change of name, their life in a paused world, their world at a click too soon
// after leaving it, a whole copy of it in a backup; and every player's worlds, after a manager killed at the wrong moment.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { finishMove, forgetMove, movePlayer, STAGE } from '../src/server/ports/minecraft-world-player.js';
import { offlineUuid } from '../src/server/ports/minecraft-worlds.js';

const scratch = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orthros-minecraft-world-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
const bytesOf = (name) => Buffer.from(offlineUuid(name).replaceAll('-', ''), 'hex');

/** A region file of `chunks` { index: { data, type, sectors } } (data: as stored), one after the other. */
function region(chunks) {
  const head = Buffer.alloc(8192), parts = [head]; let at = 2;
  for (const [i, { data, type = 2, sectors = Math.ceil((data.length + 5) / 4096), length = data.length + 1 }] of Object.entries(chunks)) {
    head.writeUInt32BE(at << 8 | sectors, i * 4); head.writeUInt32BE(1000 + Number(i), 4096 + i * 4);
    const b = Buffer.alloc(sectors * 4096); b.writeUInt32BE(length, 0); b[4] = type; data.copy(b, 5); parts.push(b); at += sectors;
  }
  return Buffer.concat(parts);
}
/** Its chunks as the game reads them. */
function chunksOf(file) {
  const b = fs.readFileSync(file), out = {};
  for (let i = 0; i < 1024; i++) {
    const place = b.readUInt32BE(i * 4); if (!place) continue;
    const at = (place >>> 8) * 4096, length = b.readUInt32BE(at), type = b[at + 4];
    assert.ok(type & 128 || at + 4 + length <= b.length && length + 4 <= (place & 255) * 4096, `chunk ${i} within its sectors`);
    out[i] = type & 128 ? 'external' : b.subarray(at + 5, at + 4 + length);
  }
  return out;
}

test('a change of name: whatever names the old player names the new one, nothing else moves, and a move cut short ends whole', async (t) => {
  const dir = scratch(t), world = path.join(dir, 'world'), a = offlineUuid('Alice'), b = offlineUuid('Bob'), A = bytesOf('Alice'), B = bytesOf('Bob');
  const noise = (n) => { const r = Buffer.alloc(n); for (let i = 0, x = 7; i < n; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; r[i] = x >> 16; } return r; };
  const wolf = (u, fill = Buffer.from('wolf')) => Buffer.concat([Buffer.from('Owner'), Buffer.from([0, 0, 0, 4]), u, fill, u]);
  // (a chunk whose sector the new name's no longer fits in — most of the old one's bytes were there already to deflate it —: it
  // moves to the end of the file)
  const snug = (u, n) => Buffer.concat([noise(n).map((x) => x & 63), A.subarray(0, 15), Buffer.from('!'), u]);
  let n = 4000; while (zlib.deflateSync(snug(B, n)).length + 5 <= 4096) n++;
  const tight = zlib.deflateSync(snug(A, n)); assert.ok(tight.length + 5 <= 4096);
  const damaged = Buffer.from('not a chunk'), far = zlib.deflateSync(wolf(A, noise(9000)));
  const files = {
    'entities/r.-1.0.mca': region({ 0: { data: zlib.deflateSync(wolf(A)) }, 5: { data: tight }, 6: { data: zlib.gzipSync(wolf(A)), type: 1 }, 7: { data: wolf(A), type: 3 }, 8: { data: damaged }, 9: { data: zlib.deflateSync(wolf(bytesOf('Carol'))) }, 33: { data: Buffer.alloc(0), type: 130, length: 1 } }),
    'entities/c.-31.1.mcc': far,
    'region/r.0.0.mca': region({ 3: { data: zlib.deflateSync(Buffer.from('stone')) } }),
    [`players/data/${a}.dat`]: zlib.gzipSync(wolf(A)), [`players/data/${b}.dat`]: zlib.gzipSync(Buffer.from('a guest who came once')),
    [`players/stats/${a}.json`]: '{"stats":{}}', 'data/raids.dat': zlib.gzipSync(wolf(A)), 'data/other.dat': zlib.gzipSync(Buffer.from('other')), 'level.dat': zlib.gzipSync(Buffer.from('level')),
  };
  for (const [f, data] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(world, f)), { recursive: true }); fs.writeFileSync(path.join(world, f), data); }
  const read = (f) => fs.readFileSync(path.join(world, f));
  // (cut short once its journal is written: a file cannot be moved in; what was there is whole, and the next call ends it)
  const rename = fs.renameSync; let moved = 0;
  fs.renameSync = (from, to) => { if (String(from).includes(`${STAGE}/new/`) && ++moved === 3) throw new Error('the manager killed'); return rename(from, to); };
  try { await assert.rejects(movePlayer(dir, 'Alice', 'Bob'), /killed/); } finally { fs.renameSync = rename; }
  assert.deepEqual(await finishMove(dir), { from: 'Alice', to: 'Bob' });
  const chunks = chunksOf(path.join(world, 'entities/r.-1.0.mca'));
  assert.deepEqual(zlib.inflateSync(chunks[0]), wolf(B)); assert.deepEqual(zlib.inflateSync(chunks[5]), snug(B, n));
  assert.deepEqual(zlib.gunzipSync(chunks[6]), wolf(B)); assert.deepEqual(chunks[7], wolf(B));
  assert.deepEqual(chunks[8], damaged); assert.deepEqual(zlib.inflateSync(chunks[9]), wolf(bytesOf('Carol'))); assert.equal(chunks[33], 'external');
  assert.deepEqual(zlib.inflateSync(read('entities/c.-31.1.mcc')), wolf(B, noise(9000)));
  assert.equal(read('entities/r.-1.0.mca').readUInt32BE(4096 + 5 * 4), 1005);
  for (const f of ['region/r.0.0.mca', 'data/other.dat', 'level.dat']) assert.deepEqual(read(f), files[f], f);
  assert.deepEqual(zlib.gunzipSync(read(`players/data/${b}.dat`)), wolf(B)); assert.deepEqual(zlib.gunzipSync(read('data/raids.dat')), wolf(B));
  assert.deepEqual([...fs.readdirSync(path.join(world, 'players/data')), ...fs.readdirSync(path.join(world, 'players/stats'))], [`${b}.dat`, `${b}.json`]);
  // (the files as they were, until the world has started on the new ones)
  assert.deepEqual(fs.readFileSync(path.join(dir, STAGE, 'old', `players/data/${a}.dat`)), files[`players/data/${a}.dat`]);
  forgetMove(dir); assert.ok(!fs.existsSync(path.join(dir, STAGE)));
});

/** A range of free ports: the first of `n` that nobody listens on. */
async function freePorts(n) {
  const free = (port) => new Promise((resolve) => { const s = net.createServer(); s.once('error', () => resolve(false)); s.listen(port, '127.0.0.1', () => s.close(() => resolve(true))); });
  for (let base = 21000 + process.pid % 30000; ; base += 211) if ((await Promise.all(Array.from({ length: n }, (_, i) => free(base + i)))).every(Boolean)) return base;
}

test('a private world\'s manager: a pause saves, then holds the server, and lets it go in order; a world being stopped is played again; a backup holds the saves and gives them back; a place taken back leaves nobody waiting; a manager killed as it takes a pause starts again', async (t) => {
  const root = scratch(t), at = (...p) => path.join(root, ...p), base = await freePorts(110);
  fs.mkdirSync(at('games/mc/base'), { recursive: true }); fs.mkdirSync(at('games/mc/versions/v'), { recursive: true }); fs.mkdirSync(at('engines/server'), { recursive: true });
  fs.writeFileSync(at('games/mc/manifest.json'), JSON.stringify({ schemaVersion: 1, id: 'mc', name: 'MC', defaultVersion: 'mc-v', defaults: { runtime: 'minecraft' }, versions: [{ id: 'mc-v', dir: 'v', version: 'V',
    minecraft: { engine: 'client', servers: [{ id: 'srv', name: 'S', port: 25565 }], clientVersions: ['26.4'], worlds: { server: 'server', clientVersion: '26.4', maxRunning: 1, control: base, ports: [base + 1, base + 2] } } }] }));
  fs.writeFileSync(at('engines/server/release.json'), JSON.stringify({ version: '26.4', dataVersion: 1, javaMajor: 25, mainClass: 'Main', classpath: [] }));
  let said = '', manager = null;
  const manage = () => {
    manager = spawn(process.execPath, ['tools/minecraft/worlds.mjs', 'mc-v', '--games-dir', at('games'), '--engines-dir', at('engines'), '--state', at('state'), '--java', path.resolve('tests/fixtures/minecraft-server.mjs')],
      { env: { ...process.env, ORTHROS_MINECRAFT_FLOOR_MB: '-1000000', ORTHROS_MINECRAFT_NOTICE: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const s of [manager.stdout, manager.stderr]) s.on('data', (d) => { said += d; });
    return until('the manager', () => ask('GET', '/inventory'));
  };
  t.after(() => { if (manager.exitCode === null) manager.kill('SIGKILL'); });
  const ask = async (method, where, body) => { const res = await fetch(`http://127.0.0.1:${base}${where}`, { method, signal: AbortSignal.timeout(10000), ...(body ? { body: JSON.stringify(body) } : {}) }); return res.json(); };
  const until = async (what, ok) => { for (let i = 0; i < 400; i++) { if (await ok().catch(() => false)) return; await new Promise((r) => { setTimeout(r, 25); }); } throw new Error(`never: ${what}\n${said}`); };
  await manage();
  const make = async (name, owner = 'u:1') => { const { world } = await ask('POST', '/worlds', { owner, world: { name } }); return { id: world.id, owner, dir: at('state/worlds', owner.replace(':', '-'), world.id) }; };
  const one = await make('one'), two = await make('two');
  const { owner } = one, play = (w) => ask('POST', `/worlds/${w.id}/play`, { owner: w.owner, player: 'Alice' }), view = async (w) => (await ask('GET', `/worlds/${w.id}?owner=${w.owner}`)).world, state = async (w) => (await view(w)).state;
  const commands = (w) => fs.readFileSync(path.join(w.dir, 'commands.log'), 'utf8').trim().split('\n').filter((c) => c !== 'list'), last = (w, n) => commands(w).slice(-n);
  await play(one); await until('the first world', async () => await state(one) === 'running');
  // (its player there: the pause of a world nobody is in is no pause)
  const player = net.connect(base + 1, '127.0.0.1'), game = net.createServer(() => {}); player.on('error', () => {}); t.after(() => { player.destroy(); game.close(); });
  await new Promise((r) => { game.listen(base + 1, '127.0.0.1', r); }); player.destroy(); const there = net.connect(base + 1, '127.0.0.1'); await new Promise((r) => { there.once('connect', r); }); t.after(() => there.destroy());
  const pause = (paused, n) => ask('POST', `/worlds/${one.id}/pause`, { owner, paused, page: 'p', n });
  assert.deepEqual(await pause(true, 1), { paused: true });
  assert.deepEqual(last(one, 3), ['difficulty', 'save-all flush', 'whitelist reload'], 'saved, then held');
  // (a request the next one overtook; a backup, which does not wait for a held world)
  await Promise.all([pause(false, 2), pause(true, 3)]); assert.deepEqual(await pause(false, 2), { paused: true });
  const before = commands(one).length;
  assert.equal((await ask('POST', '/backup', { hold: true })).held, 1); assert.equal(commands(one).length, before);
  assert.deepEqual(await pause(false, 4), { paused: false });
  assert.deepEqual(commands(one).slice(before), ['read Alice', 'tick sprint 1', 'save-off', 'save-all flush'], 'let go: its clock first, its saves still held for the backup');
  await ask('POST', '/backup', { hold: false }); assert.deepEqual(last(one, 1), ['save-on']);
  // (another world of the player's played: this one is being stopped when it is asked for again)
  await play(two); await until('the stop asked', async () => last(one, 1)[0] === 'stop');
  await play(one); await until('the first world again', async () => await state(one) === 'running');
  assert.deepEqual(last(one, 40).filter((c) => /^(stop|start)/.test(c)), ['start Alice', 'stop', 'stopped', 'start Alice']);
  // (its place given to another player's, who asks for it, and taken back by its own meanwhile: the other is told so)
  const other = await make('other', 'u:2');
  await ask('POST', `/worlds/${one.id}/save`, { owner, quit: true }); assert.equal((await play(other)).world.state, 'starting');
  await until('its place given', async () => last(one, 1)[0] === 'stop'); await play(one);
  await until('the first world, a third time', async () => await state(one) === 'running'); await until('the other refused', async () => (await view(other)).error === 'full' && await state(other) === 'stopped');
  // (the manager stopped while a world is paused: closed as it was saved, not run again for it)
  assert.deepEqual(await pause(true, 5), { paused: true }); const saved = commands(one);
  const ended = () => new Promise((r) => { manager.once('exit', r); });
  manager.kill('SIGTERM'); await ended();
  assert.deepEqual(commands(one), saved);
  // (killed while it takes a pause — the world's whitelist is the pipe then —, its server with it as systemd does)
  await manage(); await play(one); await until('the first world, the manager started again', async () => await state(one) === 'running');
  const list = path.join(one.dir, 'whitelist.json'); fs.writeFileSync(path.join(one.dir, 'busy'), ''); pause(true, 1).catch(() => {});
  await until('the pause under way', async () => fs.statSync(list).isFIFO()); manager.kill('SIGKILL'); await ended();
  for (const p of fs.readdirSync('/proc')) { try { if (/^\d+$/.test(p) && fs.readlinkSync(`/proc/${p}/cwd`) === one.dir) process.kill(Number(p), 'SIGKILL'); } catch { /* not ours */ } }
  fs.rmSync(path.join(one.dir, 'busy')); assert.ok(fs.statSync(list).isFIFO());
  await manage(); await play(one); await until('the world the pause was cut short in', async () => await state(one) === 'running');
  // (one a newer game saved asked for while another of the player's waits its turn: refused, and the other still opens)
  const newer = await make('newer'), tag = (type, name) => Buffer.concat([Buffer.from([type, 0, name.length]), Buffer.from(name)]);
  fs.mkdirSync(path.join(newer.dir, 'world'), { recursive: true });
  fs.writeFileSync(path.join(newer.dir, 'world/level.dat'), zlib.gzipSync(Buffer.concat([tag(10, ''), tag(10, 'Data'), tag(3, 'DataVersion'), Buffer.from([0, 0, 0, 2, 0, 0])])));
  await play(two); assert.deepEqual(await play(newer), { error: 'newer' }); await until('the world asked for before it', async () => await state(two) === 'running');
  // (a world being put back from a backup: nothing starts in its folder)
  await ask('POST', `/restore/${one.id}`, { begin: true });
  assert.deepEqual([await play(one), await ask('POST', `/worlds/${one.id}/optimize`, { owner })], [{ error: 'busy' }, { error: 'busy' }]);
  manager.kill('SIGTERM'); await ended();
});
