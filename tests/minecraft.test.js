// Minecraft ports (src/server/ports/minecraft.js): the gateway is the only way into the game's server, which runs in
// offline mode — what keeps a player from logging in as another (an operator, say) is tested here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { loadGameCatalog } from '../src/server/game-catalog.js';
import { clientPage, minecraftPacks, nameRegistry, openingOf, packet, readVarInt, varInt } from '../src/server/ports/minecraft.js';
import { createServer } from '../src/server/server.js';
import { wsConnect } from './ws-client.js';

const ENGINE = 'mc-client-1';
const str = (t) => { const b = Buffer.from(t); return Buffer.concat([varInt(b.length), b]); };
/** The client's first bytes: a handshake (next state 2: login), then the login start with `name` (and a UUID). */
const loginBytes = (name, state = 2) => Buffer.concat([
  packet(0, varInt(773), str('orthros.test'), Buffer.from([0x63, 0xdd]), varInt(state)),
  ...(state !== 1 ? [packet(0, str(name), Buffer.alloc(16, 7))] : [packet(0)]),
]);

/** A games folder with one Minecraft version whose server is on `port`; its client release installed. */
function fixture(t, port, over = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orthros-minecraft-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const games = path.join(root, 'games'), engines = path.join(root, 'engines'), mc = path.join(games, 'mc');
  fs.mkdirSync(path.join(mc, 'base'), { recursive: true }); fs.mkdirSync(path.join(mc, 'versions', 'survie'), { recursive: true });
  fs.writeFileSync(path.join(mc, 'manifest.json'), JSON.stringify({ schemaVersion: 1, id: 'mc', name: 'MC', defaultVersion: 'mc-survie',
    defaults: { runtime: 'minecraft' }, versions: [{ id: 'mc-survie', dir: 'survie', version: 'Survie',
      minecraft: { engine: ENGINE, servers: [{ id: 'srv', name: 'Server', port }], clientVersions: ['26.1', '1.21.4'], reserved: ['Admin'], ...over } }] }));
  for (const f of ['release.json', 'app/index.html', 'app/config.json', 'app/service-worker.js']) {
    fs.mkdirSync(path.dirname(path.join(engines, ENGINE, f)), { recursive: true }); fs.writeFileSync(path.join(engines, ENGINE, f), f.endsWith('.json') ? '{"mobileButtons":[{"label":"S"}],"defaultProxy":"https://proxy.example"}' : f);
  }
  return { games, engines, mc };
}
async function serve(t, opts) {
  const server = createServer({ ...opts, lanLog: () => {} });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); }));
  return `http://127.0.0.1:${server.address().port}`;
}
/** A stand-in for the game's server: every connection's bytes and source address kept, echoed back. */
async function gameServer(t) {
  const conns = [];
  const srv = net.createServer((s) => { const c = { from: s.remoteAddress, bytes: Buffer.alloc(0) }; conns.push(c); s.on('data', (d) => { c.bytes = Buffer.concat([c.bytes, d]); s.write(d); }); s.on('error', () => {}); });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => srv.close(resolve)));
  return { port: srv.address().port, conns };
}

test('a Minecraft version: checked by its own rules, listed with its page, its client served with Orthros\' settings', async (t) => {
  const { games, engines, mc } = fixture(t, 25565);
  assert.equal(loadGameCatalog(games, null, { enginesDir: engines }).get('mc-survie').runtime, 'minecraft');
  const spec = JSON.parse(fs.readFileSync(path.join(mc, 'manifest.json'), 'utf8'));
  for (const [edit, error] of [
    [(m) => { m.servers[0].port = 80; }, /servers/], [(m) => { m.servers.push({ ...m.servers[0] }); }, /servers/], [(m) => { m.servers[0].public = 'not a host'; }, /servers/], [(m) => { m.clientVersions = []; }, /clientVersions/],
    [(m) => { m.clientVersions = ['latest']; }, /clientVersions/], [(m) => { m.reserved = ['no spaces'] }, /reserved/],
    // (private worlds: their ports apart from the servers', a world's address never a server's)
    [(m) => { m.worlds = { server: 'minecraft-server-26.1.2', clientVersion: '26.1.2', control: 25880, ports: [25565, 25568] }; }, /worlds/], [(m) => { m.servers[0].id = 'w-1'; }, /servers/],
  ]) {
    const copy = structuredClone(spec); edit(copy.versions[0].minecraft);
    fs.writeFileSync(path.join(mc, 'manifest.json'), JSON.stringify(copy));
    assert.throws(() => loadGameCatalog(games, null, { enginesDir: engines }), error);
  }
  fs.writeFileSync(path.join(mc, 'manifest.json'), JSON.stringify(spec));
  const base = await serve(t, { gamesDir: games, enginesDir: engines });
  const entry = (await (await fetch(`${base}/api/manifests`)).json()).find((m) => m.name === 'mc-survie');
  assert.deepEqual([entry.runtime, entry.launchUrl, entry.modes, entry.available], ['minecraft', '/ports/minecraft/mc-survie/', ['solo', 'multiplayer'], true]);
  assert.match(await (await fetch(`${base}/ports/minecraft/mc-survie/`)).text(), /src\/ports\/minecraft\/play\.js/);
  // (the client's settings: the version's servers in its list, none of its authors' public proxies; its own service
  // worker never installed)
  const config = await (await fetch(`${base}/ports/minecraft/mc-survie/app/config.json`)).json();
  assert.deepEqual([config.defaultProxy, config.defaultProxies, config.promoteServers, config.mobileButtons], ['', [], [{ ip: 'srv.mc-survie:443', name: 'Server', version: '26.1' }], [{ label: 'S' }]]);
  assert.equal((await fetch(`${base}/ports/minecraft/mc-survie/app/service-worker.js`)).status, 404);
  assert.equal((await fetch(`${base}/ports/minecraft/mc-survie/app/../release.json`)).status, 404);
  // (under its release's id, its files cached for good; without it, revalidated)
  fs.writeFileSync(path.join(engines, ENGINE, 'app', 'main.0123abcd.js'), 'x');
  assert.match((await fetch(`${base}/ports/minecraft/mc-survie/app/${ENGINE}/main.0123abcd.js`)).headers.get('cache-control'), /immutable/);
  assert.equal((await fetch(`${base}/ports/minecraft/mc-survie/app/main.0123abcd.js`)).headers.get('cache-control'), 'no-cache');
  // (a page open since before a new release goes on with its own release's files; another engine's folder, or a release not
  // installed, gives nothing)
  const before = 'minecraft-web-client-0.0.1';
  fs.mkdirSync(path.join(engines, before, 'app'), { recursive: true }); fs.writeFileSync(path.join(engines, before, 'app', 'later.js'), 'old');
  const old = () => fetch(`${base}/ports/minecraft/mc-survie/app/${before}/later.js`);
  assert.equal((await old()).status, 404);
  fs.writeFileSync(path.join(engines, before, 'release.json'), '{}');
  assert.equal(await (await old()).text(), 'old');
  assert.match((await old()).headers.get('cache-control'), /immutable/);
  // (but its entry page leads to the current release's, the address's parameters kept)
  const entryPage = await fetch(`${base}/ports/minecraft/mc-survie/app/${before}/index.html?username=A`, { redirect: 'manual' });
  assert.deepEqual([entryPage.status, entryPage.headers.get('location')], [302, `/ports/minecraft/mc-survie/app/${ENGINE}/index.html?username=A`]);
  // (the game's sounds: a sound pack's .ogg files by the pack's id, cached for good — nothing else of the engines folder)
  for (const f of ['minecraft/sounds/step/stone1.ogg', '1.12.2/minecraft/sounds/music/calm1.ogg', 'release.json']) {
    fs.mkdirSync(path.dirname(path.join(engines, 'minecraft-sounds-26.1', f)), { recursive: true }); fs.writeFileSync(path.join(engines, 'minecraft-sounds-26.1', f), 'OggS');
  }
  const sound = await fetch(`${base}/ports/minecraft/mc-survie/sounds/minecraft-sounds-26.1/1.12.2/minecraft/sounds/music/calm1.ogg`);
  assert.deepEqual([sound.status, sound.headers.get('content-type'), sound.headers.get('cache-control'), await sound.text()], [200, 'audio/ogg', 'public, max-age=31536000, immutable', 'OggS']);
  for (const p of ['minecraft-sounds-26.1/release.json', `${ENGINE}/app/main.0123abcd.js`, 'minecraft-sounds-26.1/minecraft/sounds/../../release.json']) {
    assert.equal((await fetch(`${base}/ports/minecraft/mc-survie/sounds/${p}`)).status, 404, p);
  }
  assert.equal(clientPage('<head><script defer src="https://stats.example/s.js" data-id="1"></script><script src="./main.js"></script></head>'), '<head><script src="/src/ports/minecraft/client-patch.js"></script><script src="./main.js"></script></head>');
});

test('a server\'s resource pack: given by this site only — a declared one, its SHA-1 checked —, never fetched again', async (t) => {
  const pack = Buffer.from('PK pack bytes'), sha1 = crypto.createHash('sha1').update(pack).digest('hex');
  const url = 'https://packs.example/server.zip';
  const { games, engines, mc } = fixture(t, 25565, { servers: [{ id: 'srv', name: 'Server', port: 25565, resourcePacks: [{ url, sha1 }] }] });
  const spec = JSON.parse(fs.readFileSync(path.join(mc, 'manifest.json'), 'utf8'));
  const bad = structuredClone(spec); bad.versions[0].minecraft.servers[0].resourcePacks = [{ url: 'file:///etc/passwd', sha1 }];
  fs.writeFileSync(path.join(mc, 'manifest.json'), JSON.stringify(bad));
  assert.throws(() => loadGameCatalog(games, null, { enginesDir: engines }), /resourcePacks/);
  fs.writeFileSync(path.join(mc, 'manifest.json'), JSON.stringify(spec));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orthros-mc-packs-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let body = pack;
  const asked = [];
  const base = await serve(t, { gamesDir: games, enginesDir: engines, minecraftPacksDir: dir, minecraftPacksFetch: async (u) => { asked.push(u); return new Response(body); } });
  // (the client told where the server's pack is: this site's copy)
  const config = await (await fetch(`${base}/ports/minecraft/mc-survie/app/config.json`)).json();
  assert.deepEqual(config.serverResourcePacks, [{ url, sha1, path: `/ports/minecraft/mc-survie/packs/${sha1}.zip` }]);
  // (not declared: not found, nothing fetched — this site is nobody's proxy)
  assert.equal((await fetch(`${base}/ports/minecraft/mc-survie/packs/${'0'.repeat(40)}.zip`)).status, 404);
  assert.deepEqual(asked, []);
  // (bytes that are not the pack the manifest names: refused, not kept)
  body = Buffer.from('something else');
  assert.equal((await fetch(`${base}${config.serverResourcePacks[0].path}`)).status, 502);
  assert.deepEqual(fs.readdirSync(dir), []);
  body = pack;
  for (let i = 0; i < 2; i++) {
    const got = await fetch(`${base}${config.serverResourcePacks[0].path}`);
    assert.deepEqual([got.status, got.headers.get('cache-control'), Buffer.from(await got.arrayBuffer()).equals(pack)], [200, 'public, max-age=31536000, immutable', true]);
  }
  assert.deepEqual(asked, [url, url]);
  assert.deepEqual(fs.readdirSync(dir), [`${sha1}.zip`]);
  // (a pack file that cannot be written — its folder takes no new file —: that request fails, the process stays up)
  const unwritable = minecraftPacks({ getManifest: () => ({ runtime: 'minecraft', minecraft: spec.versions[0].minecraft }), dir: '/proc/self', fetchImpl: async () => new Response(pack) });
  await assert.rejects(unwritable.file('mc-survie', sha1), /ENOENT|EACCES|EROFS|EPERM/);
});

test('names: one a player, theirs while they keep it — whatever the case —, freed when they change; a reserved one only its own account\'s', () => {
  const names = nameRegistry();
  const alice = { account: 'u:1', guest: null, username: 'alice' }, bob = { account: null, guest: 'g:b', username: null }, admin = { account: 'u:2', guest: 'g:a', username: 'ADMIN' };
  assert.deepEqual(names.claim('v', 'Steve', alice), { name: 'Steve' });
  assert.deepEqual(names.claim('v', 'steve', bob), { error: 'taken' });
  assert.equal(names.owns('v', 'Steve', alice), true); assert.equal(names.owns('v', 'Steve', bob), false);
  assert.equal(names.owns('v', 'STEVE', alice), false); // (the spelling chosen: another is another player of the game's)
  // (Alice changes: Steve is free again, hers is Alex)
  assert.deepEqual(names.claim('v', 'Alex', alice), { name: 'Alex' });
  assert.deepEqual(names.mine('v', alice), ['Alex']);
  assert.deepEqual(names.claim('v', 'Steve', bob), { name: 'Steve' });
  assert.deepEqual(names.claim('v', 'Admin', bob, { reserved: ['admin'] }), { error: 'reserved' });
  assert.deepEqual(names.claim('v', 'Admin', admin, { reserved: ['admin'] }), { name: 'Admin' });
  assert.deepEqual(names.claim('v', 'a b', bob), { error: 'name' });
  assert.deepEqual(names.claim('v', 'Steve2', { account: null, guest: null }), { error: 'guest' });
  // (a guest's name moves to their account once they take it signed in)
  assert.deepEqual(names.claim('v', 'Steve', { ...bob, account: 'u:3', username: 'bob' }), { name: 'Steve' });
  assert.equal(names.owns('v', 'Steve', { account: 'u:3', guest: null }), true);
  // (the names follow the accounts: a deleted one's is free, one merged into another is the other's unless it has one; a
  // browser's of before its player had an account is the account's, wherever they sign in)
  names.follow('u:3', null); assert.deepEqual(names.claim('v', 'steve', bob), { name: 'steve' });
  names.settle('v', { account: 'u:4', guest: 'g:b' }); assert.deepEqual([names.mine('v', { account: 'u:4', guest: null }), names.mine('v', bob)], [['steve'], []]);
  // (a guest account's stays under its browser's key for the release before r25, the only one it knows, until it is named)
  const guest = { account: 'u:6', guest: 'g:c' }; names.claim('v', 'Kevin', guest); assert.deepEqual([names.get('v', 'kevin').owner, names.mine('v', { account: 'u:7', guest: 'g:c' })], ['g:c', []]);
  names.settle('v', { ...guest, username: 'kevin' }); assert.equal(names.get('v', 'kevin').owner, 'u:6');
  names.follow('u:4', 'u:5'); assert.deepEqual(names.mine('v', { account: 'u:5', guest: null }), ['steve']);
  names.follow('u:5', 'u:1'); assert.equal(names.get('v', 'steve'), null); assert.deepEqual(names.mine('v', alice), ['Alex']);
  assert.deepEqual(openingOf(loginBytes('Steve').subarray(0, 10)), null); // (more to come)
  assert.deepEqual(openingOf(loginBytes('Steve')), { state: 2, name: 'Steve', bytes: loginBytes('Steve').length });
  // (a transfer — a login the server asked for — names its player too)
  assert.deepEqual(openingOf(loginBytes('Steve', 3)), { state: 3, name: 'Steve', bytes: loginBytes('Steve', 3).length });
  assert.ok(openingOf(Buffer.from([0xfe, 0x01, 0xfa])).error);
});

test('the gateway: a player logs in only with a name of theirs; nothing else reaches the server, from another site neither', async (t) => {
  const game = await gameServer(t);
  const { games, engines } = fixture(t, game.port);
  const base = await serve(t, { gamesDir: games, enginesDir: engines });
  // (a guest chooses a name: this browser's key in a cookie)
  const claim = await fetch(`${base}/api/minecraft/mc-survie/name`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Steve' }) });
  assert.equal(claim.status, 200);
  const cookie = claim.headers.get('set-cookie').split(';')[0];
  assert.equal((await fetch(`${base}/api/minecraft/mc-survie/name`, { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Admin' }) })).status, 409);
  // (a connection asked as the client asks its proxy: the version's server only)
  const connect = async (host, origin = base) => fetch(`${base}/api/vm/net/connect`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ host, port: 443 }) });
  for (const host of ['example.com', 'mc-survie', 'other.mc-survie']) assert.equal((await connect(host)).status, 403, host);
  // (its reason, which the client shows alone on its disconnect screen — errorLoadingScreenHelpers.ts proxyRefusal —, in
  // the page's language)
  const refused = await fetch(`${base}/api/vm/net/connect`, { method: 'POST', headers: { Origin: base, 'Accept-Language': 'fr-FR,fr;q=0.9', 'Content-Type': 'application/json' }, body: JSON.stringify({ host: 'example.com', port: 25565 }) });
  assert.match((await refused.json()).error, /^Ce serveur n’est pas accessible depuis Orthros/);
  assert.equal((await connect('srv.mc-survie', 'http://elsewhere.example')).status, 403);
  const ws = async () => `${base}/api/vm/net/socket?token=${(await (await connect('srv.mc-survie')).json()).token}`;
  await assert.rejects(wsConnect(`${base}/api/vm/net/socket?token=0123`, base), /403/);
  // (its owner: the opening reaches the server, the server's bytes come back)
  const own = await wsConnect(`${await ws()}&pieces=1`, base, { Cookie: cookie });
  try {
    const back = own.receive(); own.send(loginBytes('Steve'));
    assert.deepEqual(await back, loginBytes('Steve'));
    assert.equal(game.conns.length, 1); assert.match(game.conns[0].from, /127\.65\./);
    // (the land in messages of 4 KB at most, whole and in order: a browser hands a message over once whole, and what
    // came with 60 KB of land in one waited for all of it)
    const land = Buffer.alloc(40000, 'land of the server '), pieces = [];
    own.send(land);
    for (let n = 0; n < land.length; n += pieces.at(-1).length) pieces.push(await own.receive());
    assert.ok(Buffer.concat(pieces).equals(land)); assert.ok(pieces.every((x) => x.length <= 4096), pieces.map((x) => x.length).join());
  } finally { own.close(); }
  // (anyone else with that name: told why, nothing sent to the server)
  const other = await wsConnect(await ws(), base);
  try {
    const back = other.receive(); other.send(loginBytes('Steve'));
    const refusal = await back, len = readVarInt(refusal), id = readVarInt(refusal, len[1]);
    assert.equal(id[0], 0); assert.match(refusal.toString('utf8'), /Orthros/);
    // (nor through a transfer's opening)
    const transfer = await wsConnect(await ws(), base); const told = transfer.receive(); transfer.send(loginBytes('Steve', 3));
    assert.match((await told).toString('utf8'), /Orthros/); transfer.close();
    // (a status request needs no name)
    const status = await wsConnect(await ws(), base); const echo = status.receive(); status.send(loginBytes('', 1)); assert.deepEqual(await echo, loginBytes('', 1)); status.close();
  } finally { other.close(); }
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(game.conns.filter((c) => c.bytes.includes(Buffer.from('Steve'))).length, 1);
  await assert.rejects(wsConnect(await ws(), 'http://elsewhere.example', { Cookie: cookie }), /403/);
  await assert.rejects(fetch(`${base}/api/minecraft/mc-survie/name`, { method: 'POST', headers: { Origin: 'http://elsewhere.example' }, body: '{"name":"Evil"}' }).then((r) => { if (r.status === 403) throw new Error('403'); }), /403/);
});

test('a server that asks is told whose connection it is: the PROXY header before a login only, from the address the front proxy gives', async (t) => {
  const game = await gameServer(t);
  const { games, engines } = fixture(t, game.port, { servers: [{ id: 'srv', name: 'Server', port: game.port, proxyProtocol: true }, { id: 'plain', name: 'Plain', port: game.port }] });
  const base = await serve(t, { gamesDir: games, enginesDir: engines });
  const claim = await fetch(`${base}/api/minecraft/mc-survie/name`, { method: 'POST', headers: { Origin: base }, body: JSON.stringify({ name: 'Steve' }) });
  const Cookie = claim.headers.get('set-cookie').split(';')[0];
  /** What the server receives of a connection made from `from` (the front proxy's X-Forwarded-For). */
  const received = async (from, { server = 'srv', state = 2 } = {}) => {
    const { token } = await (await fetch(`${base}/api/vm/net/connect`, { method: 'POST', headers: { Origin: base }, body: JSON.stringify({ host: `${server}.mc-survie`, port: 443 }) })).json();
    const ws = await wsConnect(`${base}/api/vm/net/socket?token=${token}`, base, { Cookie, ...(from ? { 'X-Forwarded-For': from } : {}) });
    try { const back = ws.receive(); ws.send(loginBytes('Steve', state)); return await back; } finally { ws.close(); }
  };
  const port = game.port.toString(16).padStart(4, '0'), login = loginBytes('Steve').toString('hex');
  // (the signature, version 2 PROXY, TCP over IPv4 or IPv6, the length; the player's address, the server's; the ports —
  // the connection's number, the server's —, then the client's own bytes untouched)
  const signature = '0d0a0d0a000d0a515549540a';
  assert.equal((await received('203.0.113.7')).toString('hex'), `${signature}2111000c` + 'cb007107' + '7f000001' + `0001${port}` + login);
  assert.equal((await received('2a01:cb00:12::9')).toString('hex'), `${signature}21210024` + '2a01cb00001200000000000000000009' + '00000000000000000000000000000001' + `0002${port}` + login);
  // (no header where it says nothing or is not asked for: a status, a request of this machine, another server)
  assert.deepEqual(await received('203.0.113.7', { state: 1 }), loginBytes('', 1));
  assert.equal((await received(null)).toString('hex'), login);
  assert.equal((await received('203.0.113.7', { server: 'plain' })).toString('hex'), login);
});
