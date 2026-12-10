// The players' libraries (D170): a game's data only for a player whose library has it, codes, the accounts of before,
// the administration's rights.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createServer } from '../src/server/server.js';

test('libraries: games by code, refused data, players of before, administration only for its own', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orthros-library-'));
  const games = fs.mkdtempSync(path.join(os.tmpdir(), 'orthros-library-games-'));
  for (const g of ['alpha', 'beta']) {
    fs.mkdirSync(path.join(games, g, 'base'), { recursive: true }); fs.mkdirSync(path.join(games, g, 'versions', 'v1'), { recursive: true });
    fs.writeFileSync(path.join(games, g, 'base', 'game.exe'), 'MZ..');
    fs.writeFileSync(path.join(games, g, 'manifest.json'), JSON.stringify({ schemaVersion: 1, id: g, name: g, defaultVersion: `${g}-1`, versions: [{ id: `${g}-1`, dir: 'v1', version: '1', exe: 'game.exe' }] }));
  }
  // an account of before the libraries, signed in
  const old = new DatabaseSync(path.join(dir, 'accounts.sqlite')), token = randomBytes(32).toString('hex');
  old.exec(`CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL);`);
  old.prepare("INSERT INTO users VALUES('11111111-1111-1111-1111-111111111111','veteran','',1)").run();
  old.prepare('INSERT INTO sessions VALUES(?,?,?)').run(createHash('sha256').update(token).digest('hex'), '11111111-1111-1111-1111-111111111111', Date.now() + 3600_000);
  old.close();

  const server = createServer({ accountsDir: dir, gamesDir: games, accountOrigin: 'http://localhost:8080', admins: ['boss'] });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  // (a player's request comes through the front proxy: X-Forwarded-For; without it, the server's own jobs)
  const ask = (route, { method = 'GET', body, cookie, internal = false } = {}) => fetch(base + route, { method, redirect: 'manual', body: body && JSON.stringify(body),
    headers: { Origin: 'http://localhost:8080', ...(internal ? {} : { 'X-Forwarded-For': '203.0.113.7' }), ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) } });
  const listed = async (cookie) => (await (await ask('/api/manifests', { cookie })).json()).map((m) => m.gameId).sort();
  const reads = async (version, cookie) => (await ask(`/gamez/${version}/game.exe?r=0-2`, { cookie })).status;
  const join = async (name) => (await ask('/api/account/register', { method: 'POST', body: { username: name, password: 'a long enough password' } })).headers.get('set-cookie').split(';')[0];
  try {
    assert.deepEqual(await listed(), [], 'nobody signed in: no game');
    assert.equal(await reads('alpha-1'), 403);
    assert.equal((await ask('/api/manifest/alpha-1')).status, 403);
    assert.equal((await ask('/gamez/alpha-1/game.exe?r=0-2', { internal: true })).status, 200, 'the server\'s own jobs read every game');

    const veteran = `orthros_session=${token}`;
    assert.deepEqual(await listed(veteran), ['alpha', 'beta'], 'an account of before keeps the games of the time');
    assert.equal(await reads('beta-1', veteran), 200);

    const newbie = await join('newbie');
    assert.deepEqual(await listed(newbie), [], 'a new account has no game');
    assert.equal(await reads('alpha-1', newbie), 403);
    assert.equal((await ask('/api/admin/state', { cookie: newbie })).status, 403, 'the administration is its own');
    assert.equal((await ask('/admin', { cookie: newbie })).status, 302);

    const boss = await join('boss');
    assert.equal((await (await ask('/api/account', { cookie: boss })).json()).user.admin, true);
    assert.deepEqual(await listed(boss), ['alpha', 'beta'], 'the administration has every game');
    const made = await (await ask('/api/admin/codes', { method: 'POST', cookie: boss, body: { games: ['alpha'], maxUses: 1, label: 'pour newbie' } })).json();
    const code = made.state.codes[0].code;
    assert.equal((await ask('/api/admin/codes', { method: 'POST', cookie: boss, body: { games: ['nope'] } })).status, 400);

    const redeemed = await (await ask('/api/account/redeem', { method: 'POST', cookie: newbie, body: { code: code.toLowerCase().replace(/(.{4})/g, '$1 ') } })).json();
    assert.deepEqual(redeemed.added, ['alpha'], 'typed any case, with spaces');
    assert.deepEqual(await listed(newbie), ['alpha']);
    assert.equal(await reads('alpha-1', newbie), 200);
    assert.equal(await reads('beta-1', newbie), 403);
    const third = await join('third');
    assert.equal((await ask('/api/account/redeem', { method: 'POST', cookie: third, body: { code } })).status, 410, 'used as many times as allowed');
    assert.equal((await ask('/api/account/redeem', { method: 'POST', cookie: third, body: { code: 'ZZZZ-ZZZZ-ZZZZ' } })).status, 404);

    // a group: its games reach its members, a game added later too
    let state = (await (await ask('/api/admin/groups', { method: 'POST', cookie: boss, body: { name: 'Amis', games: [] } })).json()).state;
    const group = state.groups.find((g) => g.name === 'Amis').id;
    state = (await (await ask('/api/admin/codes', { method: 'POST', cookie: boss, body: { code: 'amis-2026', groups: [group] } })).json()).state;
    assert.equal((await ask('/api/account/redeem', { method: 'POST', cookie: third, body: { code: 'AMIS2026' } })).status, 200);
    assert.deepEqual(await listed(third), []);
    await ask(`/api/admin/groups/${group}`, { method: 'PATCH', cookie: boss, body: { games: ['beta'] } });
    assert.deepEqual(await listed(third), ['beta']);
    state = (await (await ask('/api/admin/state', { cookie: boss })).json()).state;
    assert.equal(state.codes.find((c) => c.code === 'AMIS2026').uses.length, 1, 'who used which code');

    // taken back
    const newbieId = state.players.find((p) => p.username === 'newbie').id;
    await ask(`/api/admin/players/${newbieId}/games/alpha`, { method: 'DELETE', cookie: boss });
    assert.equal(await reads('alpha-1', newbie), 403);

    // hidden: never a favourite; starring brings it back
    await ask('/api/admin/players/' + newbieId + '/games/beta', { method: 'PUT', cookie: boss });
    assert.deepEqual((await (await ask('/api/account/hidden/beta', { method: 'PUT', cookie: newbie })).json()).hidden, ['beta']);
    await ask('/api/account/favorites/beta', { method: 'PUT', cookie: newbie });
    assert.deepEqual((await (await ask('/api/account', { cookie: newbie })).json()).hidden, []);
    assert.equal((await ask('/api/account/hidden/beta', { method: 'PUT', cookie: newbie })).status, 409);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(games, { recursive: true, force: true });
  }
});

test('libraries: a guest account — made by a code without an account, named later or merged into an existing one, nothing lost', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orthros-guest-'));
  const games = fs.mkdtempSync(path.join(os.tmpdir(), 'orthros-guest-games-'));
  for (const g of ['alpha', 'beta']) {
    fs.mkdirSync(path.join(games, g, 'base'), { recursive: true }); fs.mkdirSync(path.join(games, g, 'versions', 'v1'), { recursive: true });
    fs.writeFileSync(path.join(games, g, 'base', 'game.exe'), 'MZ..');
    fs.writeFileSync(path.join(games, g, 'manifest.json'), JSON.stringify({ schemaVersion: 1, id: g, name: g, defaultVersion: `${g}-1`, versions: [{ id: `${g}-1`, dir: 'v1', version: '1', exe: 'game.exe' }] }));
  }
  const server = createServer({ accountsDir: dir, gamesDir: games, accountOrigin: 'http://localhost:8080', admins: ['boss'] });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  let ip = 1; // (each visitor its own address: the code's tries are limited by address)
  const ask = (route, { method = 'GET', body, cookie, raw } = {}) => fetch(base + route, { method, body: raw ?? (body && JSON.stringify(body)),
    headers: { Origin: 'http://localhost:8080', 'X-Forwarded-For': `203.0.113.${ip}`, ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...(raw ? { 'X-Orthros-Parent-Hash': 'none' } : {}) } });
  const cookieOf = (r) => r.headers.get('set-cookie').split(';')[0];
  const listed = async (cookie) => (await (await ask('/api/manifests', { cookie })).json()).map((m) => m.gameId).sort();
  const save = (data) => gzipSync(JSON.stringify({ format: 'orthros-profile', version: 1, game: 'beta', files: [{ path: 'Saves/a.sav', data }] }));
  const latest = async (cookie) => gunzipSync(Buffer.from(await (await ask('/api/cloud/beta', { cookie })).arrayBuffer())).toString();
  const join = async (name) => cookieOf(await ask('/api/account/register', { method: 'POST', body: { username: name, password: 'a long enough password' } }));
  try {
    const boss = await join('boss');
    const old = await join('old_player'); // (an account made before, with a save of its own)
    await ask('/api/cloud/beta', { method: 'PUT', cookie: old, raw: save('T0xE') });
    await ask('/api/admin/codes', { method: 'POST', cookie: boss, body: { code: 'INVITE-BETA', games: ['beta'], maxUses: 2 } });

    // a visitor opens the link: a guest account, the code's games and saves on it at once
    ip = 2;
    const opened = await ask('/api/account/redeem', { method: 'POST', body: { code: 'invite-beta' } });
    const out = await opened.json();
    assert.deepEqual([out.added, out.user.guest], [['beta'], true]);
    const guest = cookieOf(opened);
    assert.deepEqual(await listed(guest), ['beta']);
    assert.equal((await ask('/gamez/alpha-1/game.exe?r=0-2', { cookie: guest })).status, 403);
    assert.equal((await ask('/api/cloud/beta', { method: 'PUT', cookie: guest, raw: save('R1VFU1Q=') })).status, 201, 'a guest\'s saves on the server');
    // named: the same account — its games and saves kept
    const named = await ask('/api/account/register', { method: 'POST', cookie: guest, body: { username: 'invited', password: 'a long enough password' } });
    assert.equal((await named.json()).user.guest, undefined);
    const account = cookieOf(named);
    assert.deepEqual(await listed(account), ['beta']);
    assert.match(await latest(account), /R1VFU1Q=/);

    // counted once: the guest named since, then one more visitor, then the limit
    ip = 3;
    const second = await ask('/api/account/redeem', { method: 'POST', body: { code: 'INVITE-BETA' } });
    const guest2 = cookieOf(second);
    await ask('/api/cloud/beta', { method: 'PUT', cookie: guest2, raw: save('R1VFU1QyCg==') });
    ip = 4; assert.equal((await ask('/api/account/redeem', { method: 'POST', body: { code: 'INVITE-BETA' } })).status, 410);

    // the second guest signs in to the account they had: its games and lists become the account's, its save goes into
    // the account's history (the account's own staying the latest), the guest account is gone
    ip = 3;
    const merged = cookieOf(await ask('/api/account/login', { method: 'POST', cookie: guest2, body: { username: 'old_player', password: 'a long enough password' } }));
    assert.deepEqual(await listed(merged), ['beta']);
    assert.match(await latest(merged), /T0xE/);
    assert.equal((await (await ask('/api/cloud/beta/history', { cookie: merged })).json()).versions.length, 3);
    const state = (await (await ask('/api/admin/state', { cookie: boss })).json()).state;
    assert.equal(state.players.filter((p) => p.guest).length, 0, 'the guest account merged and deleted');
    assert.equal(state.codes[0].uses.length, 2);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(games, { recursive: true, force: true });
  }
});
