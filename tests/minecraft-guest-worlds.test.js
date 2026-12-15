// A guest account's private worlds (D173, docs/browser-ports.md "Private worlds"), from the site's requests to the
// worlds' manager (tools/minecraft/worlds.mjs, its game server a stand-in): what must hold — its own limits, a name of
// its own only in its worlds — nobody else's, in a world open to LAN above all —, and its worlds never lost nor left
// behind when the account is named, merged into another or deleted, the manager stopped at that moment included.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { randomInt } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from '../src/server/server.js';
import { packet, varInt } from '../src/server/ports/minecraft.js';
import { offlineUuid } from '../src/server/ports/minecraft-worlds.js';
import { wsConnect } from './ws-client.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const str = (t) => { const b = Buffer.from(t); return Buffer.concat([varInt(b.length), b]); };
const login = (name) => Buffer.concat([packet(0, varInt(777), str('w'), Buffer.from([1, 187]), varInt(2)), packet(0, str(name), Buffer.alloc(16, 7))]);
// (the game's server as the manager knows it: `java -version`, then — in the world's folder — its game port, bytes
// echoed back, and its console, which answers every command and ends it on `stop` — lost at the game rule `dies`, the
// process a moment after)
const JAVA = `#!${process.execPath}
const fs = require('node:fs'), net = require('node:net');
if (process.argv.includes('-version')) { console.error('openjdk version "25"'); process.exit(0); }
const p = Object.fromEntries(fs.readFileSync('server.properties', 'utf8').split('\\n').map((l) => l.split('=')));
net.createServer((s) => { s.on('data', (d) => s.write(d)); s.on('error', () => {}); }).listen(Number(p['server-port']), '127.0.0.1');
net.createServer((s) => { s.on('error', () => {}); s.on('data', (d) => {
  if (d.subarray(12).toString().startsWith('gamerule dies')) { s.destroy(); setTimeout(() => process.exit(1), 300); return; }
  const out = Buffer.alloc(14); out.writeInt32LE(10, 0); out.writeInt32LE(d.readInt32LE(4), 4); s.write(out);
  if (d.subarray(12).toString().startsWith('stop')) process.exit(0); }); }).listen(Number(p['rcon.port']), '127.0.0.1');
`;
/** The manager's port, its worlds' three after it and their consoles' (+ 100), all free now: this machine runs live ones. */
const freePorts = async () => {
  for (;;) {
    const control = 40000 + randomInt(20000), held = [];
    try {
      for (const port of [0, 1, 2, 3, 101, 102, 103].map((n) => control + n)) {
        const s = net.createServer(); held.push(s);
        await new Promise((resolve, reject) => { s.on('error', reject); s.listen(port, '127.0.0.1', resolve); });
      }
      return control;
    } catch { /* one is taken: others */ } finally { for (const s of held) await new Promise((r) => { s.close(r); }); }
  }
};

test('a guest\'s private worlds: its own limits and name, kept when it is named or merged, gone when it is deleted', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orthros-guest-worlds-')), at = (...p) => path.join(dir, ...p);
  const control = await freePorts(), port = control + 1;
  const write = (file, data, mode) => { fs.mkdirSync(path.dirname(at(file)), { recursive: true }); fs.writeFileSync(at(file), data, { mode }); };
  const manifest = { schemaVersion: 1, id: 'mc', name: 'Minecraft', defaultVersion: 'mc-1', versions: [{ id: 'mc-1', dir: 'v1', version: '1', runtime: 'minecraft', minecraft: {
    engine: 'client', servers: [{ id: 'srv', name: 'Server', port: 1025 }], clientVersions: ['26.3'],
    worlds: { server: 'game', clientVersion: '26.3', control, ports: [port, port + 2], maxWorlds: 37, guest: { maxWorlds: 2, quotaMB: 64 } } } }] };
  write('games/mc/manifest.json', JSON.stringify(manifest));
  fs.mkdirSync(at('games/mc/base')); fs.mkdirSync(at('games/mc/versions/v1'), { recursive: true });
  write('engines/game/release.json', JSON.stringify({ version: '26.3', dataVersion: 5023, javaMajor: 25, mainClass: 'Main', classpath: ['server.jar'] }));
  write('engines/game/server.jar', '');
  write('java', JAVA, 0o755);
  const until = async (what, check) => { for (let i = 0; i < 100; i++) { const v = await check(); if (v) return v; await new Promise((r) => setTimeout(r, 100)); } throw new Error(`never: ${what}`); };
  let manager = null;
  const start = async () => {
    manager = spawn(process.execPath, [path.join(ROOT, 'tools/minecraft/worlds.mjs'), 'mc-1', '--games-dir', at('games'), '--engines-dir', at('engines'), '--state', at('state'), '--java', at('java')],
      { env: { ...process.env, ORTHROS_MINECRAFT_FLOOR_MB: '0' }, stdio: ['ignore', 'pipe', 'inherit'] });
    manager.stdout.resume();
    // (it answers, and it is this one — its own limits —: nothing is asked of another manager by mistake)
    const { maxWorlds } = await until('the manager started', () => { assert.equal(manager.exitCode, null); return fetch(`http://127.0.0.1:${control}/worlds?owner=u:nobody`).then((r) => r.json(), () => null); });
    assert.equal(maxWorlds, 37); assert.equal(manager.exitCode, null);
  };
  const stop = async () => { if (manager?.exitCode !== null) return; manager.kill(); await once(manager, 'exit'); };
  await start();
  const server = createServer({ accountsDir: at('accounts'), gamesDir: at('games'), enginesDir: at('engines'), admins: ['boss'], minecraftWorldsRetryMs: 200 });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { server.closeAllConnections(); server.close(); await stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const ask = async (cookie, method, route, body) => {
    const res = await fetch(base + route, { method, headers: { Origin: base, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: body && JSON.stringify(body) });
    return { status: res.status, cookie: res.headers.get('set-cookie')?.split(';')[0], ...await res.json() };
  };
  const api = '/api/minecraft/mc-1', list = async (cookie) => ask(cookie, 'GET', `${api}/worlds`);
  const password = 'a long enough password', register = (username, cookie) => ask(cookie, 'POST', '/api/account/register', { username, password });
  const boss = (await register('boss')).cookie;
  await ask(boss, 'POST', '/api/admin/codes', { code: 'MINECRAFT', games: ['mc'] });
  const visitor = async () => (await ask(null, 'POST', '/api/account/redeem', { code: 'MINECRAFT' })).cookie;
  const create = (cookie, name) => ask(cookie, 'POST', `${api}/worlds`, { name });
  /** The first bytes that come back to a login as `name` at `host`, through the gateway. */
  const enter = async (cookie, host, name) => {
    const { token } = await ask(cookie, 'POST', '/api/vm/net/connect', { host, port: 443 });
    const ws = await wsConnect(`${base}/api/vm/net/socket?token=${token}`, base, { Cookie: cookie });
    try { const back = ws.receive(); ws.send(login(name)); return await back; } finally { ws.close(); }
  };
  /** The world played: joined through the gateway with the name its server was started for — its whitelist's. */
  const play = async (cookie, id) => {
    assert.equal((await ask(cookie, 'POST', `${api}/worlds/${id}/play`)).status, 202);
    const { player } = await until('running', async () => { const { world } = await ask(cookie, 'GET', `${api}/worlds/${id}`); return world.state === 'running' && world; });
    assert.deepEqual(await enter(cookie, `w-${id}.mc-1:443`, player), login(player));
    return player;
  };
  const folders = () => fs.readdirSync(at('state/worlds')).flatMap((o) => fs.readdirSync(at('state/worlds', o)).map((w) => `${o}/${w}`)).filter((f) => !/deleted/.test(f));
  const folderOf = (id) => at('state/worlds', folders().find((f) => f.endsWith(id)));

  assert.equal((await list(null)).error, 'signin');
  const guest = await visitor();
  const { world } = await create(guest, 'Mon monde');
  assert.equal((await create(guest, 'Deux')).status, 201);
  assert.equal((await create(guest, 'Trois')).error, 'many');
  assert.deepEqual([(await list(guest)).maxWorlds, (await list(guest)).usage.quota], [2, 64 * 1048576]);
  const name = await play(guest, world.id);
  assert.match(name, /^Invite[0-9a-z]{10}$/);
  // (that name is for its worlds only: refused on a server, and nobody's to choose, in any case)
  assert.match(String(await enter(guest, 'srv.mc-1:443', name)), /not yours/);
  const mallory = (await register('mallory', await visitor())).cookie, choose = (cookie, as) => ask(cookie, 'POST', `${api}/name`, { name: as });
  assert.equal((await choose(mallory, name.toUpperCase())).error, 'taken');

  // (named: the same worlds, under the name chosen since, its inventory with it, and an account's limits)
  const data = (player) => path.join(folderOf(world.id), 'world/players/data', `${offlineUuid(player)}.dat`);
  fs.mkdirSync(path.dirname(data(name)), { recursive: true }); fs.writeFileSync(data(name), 'inventory');
  const named = (await register('alice', guest)).cookie;
  assert.equal((await choose(named, 'Alice')).status, 200);
  assert.equal((await list(named)).maxWorlds, 37);
  const open = () => ask(named, 'POST', `${api}/lan`, { world: world.id, gameMode: 'survival', commands: false });
  assert.equal((await open()).error, 'renamed', 'still played under the guest\'s name');
  assert.equal(await play(named, world.id), 'Alice');
  assert.equal(fs.readFileSync(data('Alice'), 'utf8'), 'inventory');
  // (open to LAN: its player's name, given up while they play, makes nobody else its player)
  const { code, host } = await open();
  assert.equal(host, 'Alice');
  assert.equal((await choose(named, 'Alix')).status, 200);
  assert.equal((await choose(mallory, 'Alice')).status, 200);
  assert.match(String(await enter(mallory, code, 'Alice')), /the host's/);
  assert.equal((await choose(mallory, 'Mallory')).status, 200);
  assert.deepEqual(await enter(mallory, code, 'Mallory'), login('Mallory'));

  // (another guest signs in to that account while its world runs and the manager is not there: its world is the account's
  // once the manager is back; a guest account deleted: its worlds too)
  const other = await visitor(), gone = await visitor();
  const { world: theirs } = await create(other, 'À moi'), { world: lost } = await create(gone, 'Perdu');
  await stop();
  await ask(other, 'POST', '/api/account/login', { username: 'alice', password });
  assert.equal((await ask(gone, 'DELETE', '/api/account', { guest: true })).status, 200);
  await start();
  await until('merged', async () => (await list(named)).worlds?.some((w) => w.id === theirs.id));
  await until('deleted', () => !folders().some((f) => f.endsWith(lost.id)));
  assert.equal((await list(named)).worlds.length, 3);
  assert.equal(new Set(folders().map((f) => path.dirname(f))).size, 1, 'all in the account\'s folder');

  // (a world whose server dies while it is given its rules, before it has run — deleted just then, or a crash —: that
  // world's failure alone, the manager still starts and follows everybody else's)
  const { world: dying } = await ask(mallory, 'POST', `${api}/worlds`, { name: 'Meurt', gameRules: { dies: true, pvp: false } });
  await ask(mallory, 'POST', `${api}/worlds/${dying.id}/play`);
  await until('failed', async () => (await ask(mallory, 'GET', `${api}/worlds/${dying.id}`)).world.state === 'failed');
  await play(named, theirs.id);
});
