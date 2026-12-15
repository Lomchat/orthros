// Minecraft's Open to LAN (src/server/ports/minecraft-lan.js): a player's world opened to the other players of its
// version through Orthros — what must hold: only players who may play the version (D170 libraries) see and join it, a
// guest joins with a name of their own, a browser host's guests go through its channel only, a private world's through
// its manager (the guest let in by name), and a host has one open world.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { acceptWebSocket } from '../src/server/lan.js';
import { minecraftGateway, nameRegistry, packet, varInt } from '../src/server/ports/minecraft.js';
import { lanAddress, minecraftLan } from '../src/server/ports/minecraft-lan.js';
import { wsConnect } from './ws-client.js';

const str = (t) => { const b = Buffer.from(t); return Buffer.concat([varInt(b.length), b]); };
const login = (name) => Buffer.concat([packet(0, varInt(775), str('w'), Buffer.from([1, 187]), varInt(2)), packet(0, str(name), Buffer.alloc(16, 7))]);
const channel = (id, bytes) => Buffer.concat([Buffer.from([id >>> 24, (id >>> 16) & 255, (id >>> 8) & 255, id & 255]), Buffer.from(bytes)]);

test('a world opened to LAN: its version\'s players only, a name of their own; a browser host\'s guests through its channel, a private world\'s through its manager', async (t) => {
  // (the private world's server: every connection's bytes echoed back)
  const game = net.createServer((s) => { s.on('data', (d) => s.write(d)); s.on('error', () => {}); });
  await new Promise((r) => game.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => game.close(r)));
  const manifest = { runtime: 'minecraft', minecraft: { servers: [{ id: 'srv', name: 'S', port: 1 }], clientVersions: ['26.1'], worlds: { control: 1, clientVersion: '26.1' } } };
  const registry = nameRegistry();
  for (const [n, name] of [[1, 'Alice'], [2, 'Bob'], [3, 'Carol']]) registry.claim('mc', name, { account: `u:${n}`, guest: null });
  // (the signed-in account from a header; Carol's library has not the game)
  const identify = (req) => (req.headers['x-user'] ? { id: Number(req.headers['x-user']), username: 'n' } : null);
  const allowed = (req) => req.headers['x-user'] !== '3';
  const admitted = [];
  const worlds = {
    world: async (version, id, owner) => (id === '0123456789ab' && owner === 'u:1' ? { name: 'Base', state: 'running', lan: { gameMode: 'survival', commands: true } } : null),
    publish: async (version, id, owner) => (id === '0123456789ab' && owner === 'u:1' ? [200, { world: { name: 'Base' } }] : [404, { error: 'none' }]),
    admit: async (version, id, owner, player) => { admitted.push(player); return { port: game.address().port }; },
  };
  const lan = minecraftLan({ getManifest: (v) => (v === 'mc' ? manifest : null), accept: acceptWebSocket, registry, identify, allowed, worlds });
  const gw = minecraftGateway({ getManifest: (v) => (v === 'mc' ? manifest : null), accept: acceptWebSocket, registry, identify, lan });
  const server = http.createServer((req, res) => { const url = new URL(req.url, 'http://x'); if (!gw.http(req, res, url) && !lan.handle(req, res, url)) { res.writeHead(404); res.end(); } });
  server.on('upgrade', (req, socket) => { const url = new URL(req.url, 'http://x'); if (!gw.handle(req, socket, url) && !lan.upgrade(req, socket, url)) socket.destroy(); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const list = (user) => fetch(`${base}/api/minecraft/mc/lan`, { headers: { 'X-User': user } });
  const connect = (host, user) => fetch(`${base}/api/vm/net/connect`, { method: 'POST', headers: { Origin: base, 'X-User': user }, body: JSON.stringify({ host, port: 443 }) });
  const join = async (host, user) => wsConnect(`${base}/api/vm/net/socket?token=${(await (await connect(host, user)).json()).token}`, base, { 'X-User': user });

  // (a browser host: another site's page cannot open one; Alice's world opened, its code given)
  const hostUrl = `${base}/api/minecraft/mc/lan/host?version=1.21.4&world=Mon%20monde&gameMode=creative&commands=0`;
  await assert.rejects(wsConnect(hostUrl, 'http://elsewhere.example', { 'X-User': '1' }), /403/);
  const host = await wsConnect(hostUrl, base, { 'X-User': '1' });
  const hello = JSON.parse(await host.receiveText());
  assert.equal(hello.type, 'hello'); assert.deepEqual(lanAddress(hello.code), { code: hello.code.toLowerCase(), version: null });
  // (listed for Bob, not for Carol — nor can she join it —)
  const [world] = (await (await list('2')).json()).worlds;
  assert.deepEqual([world.motd, world.version, world.address], ['Alice - Mon monde', '1.21.4', `lan-${hello.code.toLowerCase()}.mc:443`]);
  assert.equal((await list('3')).status, 403);
  assert.equal((await connect(world.address, '3')).status, 403);
  // (Bob joins as Bob: his bytes reach the host's channel, the host's come back; as Alice: refused before the host hears)
  const bob = await join(world.address, '2');
  bob.send(login('Bob'));
  const open = JSON.parse(await host.receiveText());
  assert.deepEqual([open.type, open.name], ['open', 'Bob']);
  assert.deepEqual(await host.receive(), channel(open.id, login('Bob')));
  const back = bob.receive(); host.send(channel(open.id, 'world bytes')); assert.equal(String(await back), 'world bytes');
  bob.close();
  assert.deepEqual(JSON.parse(await host.receiveText()), { type: 'close', id: open.id });
  const fake = await join(hello.code, '2'); const refusal = fake.receive(); fake.send(login('Alice'));
  assert.match(String(await refusal), /Orthros/); fake.close();

  // (Alice opens her private world instead: her browser world closed — one a host —, Bob joins it with its code alone)
  const opened = await fetch(`${base}/api/minecraft/mc/lan`, { method: 'POST', headers: { Origin: base, 'X-User': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ world: '0123456789ab', gameMode: 'survival', commands: true }) });
  assert.equal(opened.status, 200);
  const { code } = await opened.json();
  assert.equal((await connect(world.address, '2')).status, 403);
  const guest = await join(code, '2');
  try { const echo = guest.receive(); guest.send(login('Bob')); assert.deepEqual(await echo, login('Bob')); } finally { guest.close(); }
  assert.deepEqual(admitted, ['Bob']);
  assert.deepEqual((await (await list('2')).json()).worlds.map((w) => w.motd), ['Alice - Base']);
});
