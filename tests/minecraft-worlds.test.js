// Minecraft private worlds (src/server/ports/minecraft-worlds.js, tools/minecraft/worlds.mjs): each one a JVM of the
// game's own server in offline mode on this machine — the gateway must open a world to its owner only, its server must
// listen on loopback only and let its owner's name in only, and the manager must not start more JVMs than the machine
// takes (the shared server's memory: incident of 2026-10-30).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import zlib from 'node:zlib';
import { acceptWebSocket } from '../src/server/lan.js';
import { minecraftGateway, nameRegistry, packet, varInt } from '../src/server/ports/minecraft.js';
import { admission, levelDatVersion, minecraftWorlds, offlineUuid, runningFit, serverLogProgress, serverProperties, worldRequest } from '../src/server/ports/minecraft-worlds.js';
import { readWorldUpload, WORLD_IMPORT_ZIP_MAX } from '../src/server/ports/minecraft-world-upload.js';
import { freeSlot, idleFor } from '../src/server/ports/supervisor.js';
import { wsConnect } from './ws-client.js';

const str = (t) => { const b = Buffer.from(t); return Buffer.concat([varInt(b.length), b]); };
const login = (name) => Buffer.concat([packet(0, varInt(775), str('w'), Buffer.from([1, 187]), varInt(2)), packet(0, str(name), Buffer.alloc(16, 7))]);

test('a world\'s server: loopback only, its owner\'s name only, the game\'s single-player rules; the manager\'s limits', () => {
  const props = Object.fromEntries(serverProperties({ ...worldRequest({ name: 'Été = 1', seed: 'a:b', gameMode: 'hardcore' }).world }, { port: 25881, rconPort: 25981, rconPassword: 'x' })
    .trim().split('\n').map((l) => l.split(/(?<!\\)=/)));
  for (const [k, v] of [['server-ip', '127.0.0.1'], ['online-mode', 'false'], ['white-list', 'true'], ['enforce-whitelist', 'true'], ['spawn-protection', '0'],
    ['hardcore', 'true'], ['difficulty', 'hard'], ['gamemode', 'survival'], ['level-seed', 'a\\:b'], ['motd', '\\u00c9t\\u00e9 \\= 1']]) assert.equal(props[k], v, k);
  // (the game's offline UUID: Java's UUID.nameUUIDFromBytes("OfflinePlayer:Steve_42"), as the server wrote its file)
  assert.equal(offlineUuid('Steve_42'), 'fab7127a-3f71-352a-8315-b11bad816c86');
  assert.deepEqual(worldRequest({ name: 'x', gameMode: 'creative' }).world, { name: 'x', seed: '', type: 'normal', gameMode: 'creative', difficulty: 'normal', cheats: true, structures: true, bonusChest: false });
  assert.equal(worldRequest({ name: ' ' }).error, 'worldName'); assert.equal(worldRequest({ name: 'x', type: 'debug_all_block_states' }).error, 'type');
  // (what a world is customised with reaches its server's console and properties: only what the game's names and values can be)
  const flat = { layers: [{ block: 'bedrock', height: 1 }, { block: 'stone', height: 0 }, { block: 'minecraft:dirt', height: 2 }], biome: 'plains', structure_overrides: ['villages'] };
  const made = worldRequest({ name: 'x', type: 'flat', flat, gameRules: { keep_inventory: true, random_tick_speed: 0 }, experiments: ['trade_rebalance', 'minecart_improvements'] }).world;
  assert.deepEqual(made.gameRules, { keep_inventory: true, random_tick_speed: 0 });
  const madeProps = serverProperties(made, { port: 1, rconPort: 2, rconPassword: 'x' }).split('\n');
  assert.ok(madeProps.includes('initial-enabled-packs=vanilla,minecart_improvements,trade_rebalance'));
  assert.deepEqual(JSON.parse(madeProps.find((l) => l.startsWith('generator-settings=')).slice(19).replace(/\\(.)/g, '$1')), { layers: [{ block: 'minecraft:bedrock', height: 1 }, { block: 'minecraft:dirt', height: 2 }], biome: 'minecraft:plains', features: false, lakes: false, structure_overrides: ['minecraft:villages'] });
  for (const [bad, error] of [[{ gameRules: { 'pvp true\nop': true } }, 'gameRules'], [{ gameRules: { pvp: 'true\nstop' } }, 'gameRules'], [{ experiments: ['../x'] }, 'experiments'],
    [{ biome: 'a b' }, 'biome'], [{ flat: { ...flat, layers: [{ block: 'dirt', height: 4065 }] } }, 'flat'], [{ flat: { ...flat, biome: '"}' } }, 'flat']]) assert.equal(worldRequest({ name: 'x', ...bad }).error, error);
  // (Create World's Single Biome: the game's preset of the same name — plains; another biome by a data pack of its own)
  assert.match(serverProperties(worldRequest({ name: 'x', type: 'single_biome_surface' }).world, { port: 1, rconPort: 2, rconPassword: 'x' }), /^level-type=minecraft\\:single_biome_surface$/m);
  // (at most maxRunning JVMs, none that would leave the machine under its floor, nor more than the unit's MemoryMax holds:
  // the kernel would kill one, its player's last minutes lost)
  assert.equal(admission({ running: 4, maxRunning: 4, availableMB: 64000, heapMB: 1280 }), 'full');
  assert.equal(admission({ running: 1, maxRunning: 4, availableMB: 17000, heapMB: 1280 }), 'memory');
  assert.equal(admission({ running: 1, maxRunning: 4, availableMB: 30000, heapMB: 1280 }), null);
  assert.equal(runningFit({ maxRunning: 6, heapMB: 1280, limitMB: 13312 }), 6); assert.equal(runningFit({ maxRunning: 6, heapMB: 1280, limitMB: 12288 }), 5);
  assert.equal(runningFit({ maxRunning: 4, heapMB: 1280, limitMB: Infinity }), 4);
  assert.equal(freeSlot((p) => p === 25881, 25881, 25882), 25882); assert.equal(freeSlot(() => true, 25881, 25882), null);
  const w = { idleSince: 0 };
  assert.equal(idleFor(w, 0, 300, 1000), false); assert.equal(idleFor(w, 0, 300, 301001), true); assert.equal(idleFor(w, 1, 300, 302000), false); assert.equal(w.idleSince, 0);
});

// (a world's upgrade is one-way: its version, read in its level.dat, decides whether it is copied first)
test('a world\'s version from its level.dat, and its server\'s upgrade and start read in its log', () => {
  const nbtStr = (t) => { const b = Buffer.from(t), n = Buffer.alloc(2); n.writeUInt16BE(b.length); return Buffer.concat([n, b]); };
  const int = (v) => { const b = Buffer.alloc(4); b.writeInt32BE(v); return b; };
  const tag = (type, name, payload) => Buffer.concat([Buffer.from([type]), nbtStr(name), payload]);
  const compound = (...tags) => Buffer.concat([...tags, Buffer.from([0])]);
  // (as the 26.1.2 server writes it: other tags around Data's DataVersion and Version)
  const nbt = tag(10, '', compound(tag(10, 'Data', compound(tag(4, 'LastPlayed', Buffer.alloc(8)), tag(9, 'ServerBrands', Buffer.concat([Buffer.from([8]), int(1), nbtStr('vanilla')])),
    tag(10, 'spawn', compound(tag(11, 'pos', Buffer.concat([int(3), int(96), int(136), int(-32)])), tag(5, 'yaw', Buffer.alloc(4)))),
    tag(10, 'Version', compound(tag(1, 'Snapshot', Buffer.from([0])), tag(3, 'Id', int(4790)), tag(8, 'Name', nbtStr('26.1.2')))), tag(3, 'DataVersion', int(4790))))));
  assert.deepEqual(levelDatVersion(zlib.gzipSync(nbt)), { dataVersion: 4790, name: '26.1.2', lastPlayed: 0 });
  assert.throws(() => levelDatVersion(zlib.gzipSync(nbt.subarray(0, nbt.length - 9))), /truncated/);
  assert.equal(levelDatVersion(zlib.gzipSync(tag(10, '', compound(tag(10, 'Data', compound()))))), null);
  // (the 26.3 server's own lines: its file fixer on a 26.1.2 world, then --forceUpgrade, then the world's start)
  const log = (lines) => lines.map((l) => `[19:00:55] [main/INFO]: ${l}`).join('\n');
  const upgrade = ['Starting upgrade for world "world"', 'Upgrading progress: 40%'];
  assert.deepEqual(serverLogProgress(log(upgrade)), { stage: 'upgrade', progress: 40 });
  const optimize = [...upgrade, 'Upgrade done for world "world"', 'Forcing world upgrade!', 'Counting chunks...', 'Upgrading all chunks...', '53% completed (441 / 821 chunks)...'];
  assert.deepEqual(serverLogProgress(log(optimize)), { stage: 'optimize', progress: 53, optimize: { status: 'optimizeWorld.stage.upgrading.chunks', done: 441, total: 821, percent: 53, finished: false, failed: false } });
  assert.deepEqual(serverLogProgress(log([...optimize, 'World optimization finished after 1 seconds', 'Preparing spawn area: 31%'])),
    { stage: 'spawn', progress: 31, optimize: { status: 'optimizeWorld.stage.finished', done: 821, total: 821, percent: 100, finished: true, failed: false } });
  // (an upgrader that failed — the server starts all the same —: never taken for a finished one)
  assert.deepEqual(serverLogProgress(log([...optimize, 'Error upgrading world', 'Upgrading all chunks...', 'Preparing spawn area: 31%'])).optimize,
    { status: 'optimizeWorld.stage.failed', done: 441, total: 821, percent: 53, finished: false, failed: true });
});

test('the gateway opens a private world to its owner only, running, and its token to the same account only', async (t) => {
  // (the world's server: every connection's bytes echoed back)
  const conns = [];
  const game = net.createServer((s) => { conns.push(s); s.on('data', (d) => s.write(d)); s.on('error', () => {}); });
  await new Promise((r) => game.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => game.close(r)));
  const manifest = { runtime: 'minecraft', minecraft: { servers: [{ id: 'srv', name: 'S', port: 1 }], clientVersions: ['26.1'], worlds: { control: 1 } } };
  const registry = nameRegistry();
  registry.claim('mc', 'Alice', { account: 'u:1', guest: null }); registry.claim('mc', 'Bob', { account: 'u:2', guest: null });
  // (the signed-in account from a header; the manager's answer: world 0123456789ab is u:1's and runs)
  const identify = (req) => (req.headers['x-user'] ? { id: Number(req.headers['x-user']), username: 'n' } : null);
  const worlds = { lookup: async (version, id, owner) => (version === 'mc' && id === '0123456789ab' && owner === 'u:1' ? { port: game.address().port, player: 'Alice' } : null) };
  const gw = minecraftGateway({ getManifest: (v) => { if (v === 'half') throw new Error('half written'); return v === 'mc' ? manifest : null; }, accept: acceptWebSocket, registry, identify, worlds });
  const server = http.createServer((req, res) => { if (!gw.http(req, res, new URL(req.url, 'http://x'))) { res.writeHead(404); res.end(); } });
  server.on('upgrade', (req, socket) => { if (!gw.handle(req, socket, new URL(req.url, 'http://x'))) socket.destroy(); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const connect = (host, user) => fetch(`${base}/api/vm/net/connect`, { method: 'POST', headers: { Origin: base, ...(user ? { 'X-User': user } : {}) }, body: JSON.stringify({ host, port: 443 }) });
  for (const [host, user] of [['w-0123456789ab.mc:443', null], ['w-0123456789ab.mc:443', '2'], ['w-ffffffffffff.mc:443', '1'], ['w-0123456789ab.other:443', '1']]) assert.equal((await connect(host, user)).status, 403, `${host} ${user}`);
  // (a manifest read while it is written: that request's failure, not the whole server's)
  assert.equal((await connect('srv.half:443', '1')).status, 503);
  const granted = await connect('w-0123456789ab.mc:443', '1');
  assert.equal(granted.status, 200);
  const { token, remote } = await granted.json();
  assert.equal(remote.port, game.address().port);
  // (the token in another account's hands: refused; the owner's: the world, its name checked as on any server)
  await assert.rejects(wsConnect(`${base}/api/vm/net/socket?token=${token}`, base, { 'X-User': '2' }), /403/);
  const token2 = (await (await connect('w-0123456789ab.mc:443', '1')).json()).token;
  const ws = await wsConnect(`${base}/api/vm/net/socket?token=${token2}`, base, { 'X-User': '1' });
  try { const back = ws.receive(); ws.send(login('Alice')); assert.deepEqual(await back, login('Alice')); } finally { ws.close(); }
  assert.equal(conns.length, 1);
  // (the manager still of the release before, which knows no /join — the site restarted first —: the world found all the same)
  const before = minecraftWorlds({ getManifest: () => manifest, registry, request: async (control, method) => (method === 'POST' ? [404, { error: 'none' }] : [200, { world: { state: 'running', port: 5, player: 'Alice' } }]) });
  assert.deepEqual(await before.lookup('mc', '0123456789ab', 'u:1'), { port: 5, player: 'Alice' });
});

test('a browser world upload is bounded and bound to the signed-in library account and its reserved name', async (t) => {
  const zip = Buffer.from('504b0506000000000000000000000000000000000000', 'hex');
  let arrived, reply, asked = 0;
  const observed = new Promise((resolve) => { arrived = resolve; });
  const wait = new Promise((resolve) => { reply = resolve; });
  const manager = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    asked++;
    arrived({ path: req.url, body: Buffer.concat(chunks) });
    await wait;
    res.writeHead(201, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ world: { id: '0123456789ab' } }));
  });
  await new Promise((resolve) => manager.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { reply(); manager.closeAllConnections(); manager.close(resolve); }));
  const registry = nameRegistry();
  registry.claim('mc', 'Alice', { account: 'u:1', guest: null });
  registry.claim('mc', 'Bob', { account: 'u:2', guest: null });
  registry.claim('mc', 'Carol', { account: 'u:5', guest: null });
  registry.claim('mc', 'Dave', { account: 'u:6', guest: null });
  const api = minecraftWorlds({
    getManifest: () => ({ runtime: 'minecraft', minecraft: { worlds: { control: manager.address().port } } }),
    registry, identify: (req) => req.headers['x-user'] ? { id: Number(req.headers['x-user']) } : null,
    allowed: (req) => req.headers['x-user'] !== '3',
  });
  let seen = 0;
  const server = http.createServer((req, res) => {
    seen++;
    if (!api.handle(req, res, new URL(req.url, 'http://test'))) { res.writeHead(404); res.end(); }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const url = `${base}/api/minecraft/mc/worlds/import?owner=u:999&player=Admin`;
  const upload = (user, origin = base, type = 'application/zip') => fetch(url, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': type, ...(user ? { 'X-User': user } : {}) }, body: zip,
  });
  for (const [call, status, error] of [
    [() => upload(null), 401, 'signin'],
    [() => upload('1', 'https://other.invalid'), 403, 'forbidden'],
    [() => upload('3'), 403, 'library'],
    [() => upload('4'), 409, 'name'],
    [() => upload('1', base, 'application/json'), 415, 'importType'],
  ]) {
    const res = await call();
    assert.equal(res.status, status);
    assert.deepEqual(await res.json(), { error });
  }
  const large = await new Promise((resolve, reject) => {
    const req = http.request(url, {
      method: 'POST', headers: { Origin: base, 'X-User': '1', 'Content-Type': 'application/zip', 'Content-Length': WORLD_IMPORT_ZIP_MAX + 1 },
    }, resolve);
    req.on('error', reject);
    req.end();
  });
  assert.equal(large.statusCode, 413);
  const chunks = [];
  for await (const chunk of large) chunks.push(chunk);
  assert.deepEqual(JSON.parse(Buffer.concat(chunks)), { error: 'importSize' });

  const first = upload('1');
  assert.deepEqual(await observed, { path: '/worlds/import?owner=u%3A1&player=Alice&guest=0', body: zip });
  // (someone else's, sent meanwhile: its conversion waits for its turn, not refused once sent; more than three: not sent)
  const before = seen, others = [upload('2'), upload('5')];
  while (seen < before + 2) await new Promise((resolve) => setTimeout(resolve, 5));
  const refused = await upload('6');
  assert.equal(refused.status, 409);
  assert.deepEqual(await refused.json(), { error: 'busy' });
  assert.equal(asked, 1, 'one conversion at a time');
  reply();
  for (const other of others) assert.equal((await other).status, 201);
  const completed = await first;
  assert.equal(completed.status, 201);
  assert.deepEqual(await completed.json(), { world: { id: '0123456789ab' } });
});

test('a copy that outlives its request is answered in time, goes on, and gives its answer once to its own account', async (t) => {
  let reply; const wait = new Promise((resolve) => { reply = resolve; });
  const listen = async (handler) => {
    const server = http.createServer(handler); await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); })); return server.address().port;
  };
  let cut = false;
  const control = await listen(async (req, res) => { res.on('close', () => { cut ||= !res.writableEnded; }); req.resume(); await wait; res.writeHead(422); res.end('{"error":"importUnsupported","reason":"item"}'); });
  const registry = nameRegistry(); registry.claim('mc', 'Alice', { account: 'u:1', guest: null });
  const api = minecraftWorlds({ registry, importAnswerMs: 30, getManifest: () => ({ runtime: 'minecraft', minecraft: { worlds: { control } } }), identify: (req) => ({ id: Number(req.headers['x-user'] ?? 1) }) });
  const base = `http://127.0.0.1:${await listen((req, res) => api.handle(req, res, new URL(req.url, 'http://test')))}`;
  const call = async (method, user = '1') => { const res = await fetch(`${base}/api/minecraft/mc/worlds/import`, { method, headers: { Origin: base, 'Content-Type': 'application/zip', 'X-User': user }, body: method === 'POST' ? Buffer.alloc(22) : undefined }); return [res.status, await res.json()]; };
  assert.deepEqual(await call('GET'), [404, { error: 'none' }]);
  assert.deepEqual(await call('POST'), [202, { importing: true }]);
  assert.deepEqual([await call('GET'), await call('GET', '2'), await call('POST')], [[202, { importing: true }], [404, { error: 'none' }], [409, { error: 'busy' }]]);
  assert.equal(cut, false, 'the conversion is not given up with the request');
  reply();
  let answer; do answer = await call('GET'); while (answer[0] === 202);
  assert.deepEqual([answer, await call('GET')], [[422, { error: 'importUnsupported', reason: 'item' }], [404, { error: 'none' }]]);
});

test('a slow but steady upload of a browser world ends well past the idle limit; a stalled or endless one does not', async (t) => {
  const server = http.createServer(async (req, res) => {
    const { status = 200, error, bytes } = await readWorldUpload(req, undefined, { idleMs: 250, totalMs: 1500 });
    res.writeHead(status, { Connection: 'close' }); res.end(JSON.stringify({ error, length: bytes?.length }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  const send = (total, every) => new Promise((resolve) => {
    let sent = 0, timer;
    const req = http.request({ port: server.address().port, method: 'POST', headers: { 'Content-Type': 'application/zip', 'Content-Length': total } }, async (res) => {
      clearInterval(timer); let text = ''; for await (const part of res) text += part; resolve([res.statusCode, JSON.parse(text)]);
    });
    req.on('error', () => {});
    timer = setInterval(() => { if (sent < total) { req.write(Buffer.alloc(100)); sent += 100; } }, every);
  });
  assert.deepEqual(await Promise.all([send(1000, 60), send(1000, 600), send(100_000, 60)]), [[200, { length: 1000 }], [408, { error: 'importUpload' }], [408, { error: 'importUpload' }]]);
});
