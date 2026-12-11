// Minecraft private worlds (src/server/ports/minecraft-worlds.js, tools/minecraft/worlds.mjs): each one a JVM of the
// game's own server in offline mode on this machine — the gateway must open a world to its owner only, its server must
// listen on loopback only and let its owner's name in only, and the manager must not start more JVMs than the machine
// takes (the shared server's memory: incident of 2026-10-30).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { acceptWebSocket } from '../src/server/lan.js';
import { minecraftGateway, nameRegistry, packet, varInt } from '../src/server/ports/minecraft.js';
import { admission, offlineUuid, runningFit, serverProperties, worldRequest } from '../src/server/ports/minecraft-worlds.js';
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
  // (Create World's Single Biome: the game's preset of the same name — plains, its customizer aside)
  assert.match(serverProperties(worldRequest({ name: 'x', type: 'single_biome_surface' }).world, { port: 1, rconPort: 2, rconPassword: 'x' }), /^level-type=minecraft\\:single_biome_surface$/m);
  // (at most maxRunning JVMs, none that would leave the machine under its floor, nor more than the unit's MemoryMax holds:
  // the kernel would kill one, its player's last minutes lost)
  assert.equal(admission({ running: 4, maxRunning: 4, availableMB: 64000, heapMB: 1280 }), 'full');
  assert.equal(admission({ running: 1, maxRunning: 4, availableMB: 17000, heapMB: 1280 }), 'memory');
  assert.equal(admission({ running: 1, maxRunning: 4, availableMB: 30000, heapMB: 1280 }), null);
  assert.equal(runningFit({ maxRunning: 4, heapMB: 1280, limitMB: 8192 }), 4); assert.equal(runningFit({ maxRunning: 4, heapMB: 1280, limitMB: 7168 }), 3);
  assert.equal(runningFit({ maxRunning: 4, heapMB: 1280, limitMB: Infinity }), 4);
  assert.equal(freeSlot((p) => p === 25881, 25881, 25882), 25882); assert.equal(freeSlot(() => true, 25881, 25882), null);
  const w = { idleSince: 0 };
  assert.equal(idleFor(w, 0, 300, 1000), false); assert.equal(idleFor(w, 0, 300, 301001), true); assert.equal(idleFor(w, 1, 300, 302000), false); assert.equal(w.idleSince, 0);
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
  const worlds = { lookup: async (version, id, owner) => (version === 'mc' && id === '0123456789ab' && owner === 'u:1' ? game.address().port : null) };
  const gw = minecraftGateway({ getManifest: (v) => (v === 'mc' ? manifest : null), accept: acceptWebSocket, registry, identify, worlds });
  const server = http.createServer((req, res) => { if (!gw.http(req, res, new URL(req.url, 'http://x'))) { res.writeHead(404); res.end(); } });
  server.on('upgrade', (req, socket) => { if (!gw.handle(req, socket, new URL(req.url, 'http://x'))) socket.destroy(); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const connect = (host, user) => fetch(`${base}/api/vm/net/connect`, { method: 'POST', headers: { Origin: base, ...(user ? { 'X-User': user } : {}) }, body: JSON.stringify({ host, port: 443 }) });
  for (const [host, user] of [['w-0123456789ab.mc:443', null], ['w-0123456789ab.mc:443', '2'], ['w-ffffffffffff.mc:443', '1'], ['w-0123456789ab.other:443', '1']]) assert.equal((await connect(host, user)).status, 403, `${host} ${user}`);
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
});
