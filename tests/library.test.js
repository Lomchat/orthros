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

test('libraries: an invitation link — games for a visitor without an account, kept when they make one, counted once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orthros-invite-'));
  const games = fs.mkdtempSync(path.join(os.tmpdir(), 'orthros-invite-games-'));
  for (const g of ['alpha', 'beta']) {
    fs.mkdirSync(path.join(games, g, 'base'), { recursive: true }); fs.mkdirSync(path.join(games, g, 'versions', 'v1'), { recursive: true });
    fs.writeFileSync(path.join(games, g, 'base', 'game.exe'), 'MZ..');
    fs.writeFileSync(path.join(games, g, 'manifest.json'), JSON.stringify({ schemaVersion: 1, id: g, name: g, defaultVersion: `${g}-1`, versions: [{ id: `${g}-1`, dir: 'v1', version: '1', exe: 'game.exe' }] }));
  }
  const server = createServer({ accountsDir: dir, gamesDir: games, accountOrigin: 'http://localhost:8080', admins: ['boss'] });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  let ip = 1; // (each visitor its own address: the code's tries are limited by address)
  const ask = (route, { method = 'GET', body, cookie } = {}) => fetch(base + route, { method, body: body && JSON.stringify(body),
    headers: { Origin: 'http://localhost:8080', 'X-Forwarded-For': `203.0.113.${ip}`, ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) } });
  const cookieOf = (r) => r.headers.get('set-cookie').split(';')[0];
  const listed = async (cookie) => (await (await ask('/api/manifests', { cookie })).json()).map((m) => m.gameId).sort();
  try {
    const boss = cookieOf(await ask('/api/account/register', { method: 'POST', body: { username: 'boss', password: 'a long enough password' } }));
    await ask('/api/admin/codes', { method: 'POST', cookie: boss, body: { code: 'INVITE-BETA', games: ['beta'], maxUses: 2 } });

    ip = 2;
    const opened = await ask('/api/account/redeem', { method: 'POST', body: { code: 'invite-beta' } });
    assert.deepEqual((await opened.json()).added, ['beta']);
    const guest = cookieOf(opened);
    assert.deepEqual(await listed(guest), ['beta'], 'the link\'s games, without an account');
    assert.equal((await ask('/gamez/beta-1/game.exe?r=0-2', { cookie: guest })).status, 200);
    assert.equal((await ask('/gamez/alpha-1/game.exe?r=0-2', { cookie: guest })).status, 403);

    // the guest makes an account: the code entered on it, as if typed — the account has it without the browser's cookie
    const account = cookieOf(await ask('/api/account/register', { method: 'POST', cookie: guest, body: { username: 'invited', password: 'a long enough password' } }));
    assert.deepEqual(await listed(account), ['beta']);

    // counted once: the guest who became an account, then one more visitor, then the limit
    ip = 3; assert.equal((await ask('/api/account/redeem', { method: 'POST', body: { code: 'INVITE-BETA' } })).status, 200);
    ip = 4; assert.equal((await ask('/api/account/redeem', { method: 'POST', body: { code: 'INVITE-BETA' } })).status, 410);
    const code = (await (await ask('/api/admin/state', { cookie: boss })).json()).state.codes[0];
    assert.deepEqual([code.uses.length, code.guests.count, code.guests.adopted], [1, 1, 1]);

    // disabled: the guests' access goes with it
    await ask(`/api/admin/codes/${code.id}`, { method: 'PATCH', cookie: boss, body: { disabled: true } });
    assert.deepEqual(await listed(guest), []);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(games, { recursive: true, force: true });
  }
});
