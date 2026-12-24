import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from '../src/server/server.js';
import { createOwnerNotice } from '../src/server/owner-notice.js';

test('the owner is told of a new account, not of one a test makes from this machine; a bot that does not answer never holds a sign-up', async () => {
  const got = [], bot = http.createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { got.push({ path: req.url, auth: req.headers.authorization, ...JSON.parse(b) }); /* no answer */ }); });
  bot.listen(0, '127.0.0.1'); await once(bot, 'listening');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orthros-notice-')), games = path.join(dir, 'games'); fs.mkdirSync(games);
  const server = createServer({ accountsDir: path.join(dir, 'accounts'), gamesDir: games, accountOrigin: 'http://localhost:8080',
    ownerNotice: { url: `http://127.0.0.1:${bot.address().port}`, key: 'k', chat: 'c@g.us' } });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  // (a player comes through the front proxy, which says X-Forwarded-For)
  const register = (username, from = { 'X-Forwarded-For': '203.0.113.7' }) => fetch(`http://127.0.0.1:${server.address().port}/api/account/register`, { method: 'POST', signal: AbortSignal.timeout(5000),
    headers: { ...from, Origin: 'http://localhost:8080', 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password: 'long secret password' }) });
  try {
    assert.equal((await register('qa-check-1', {})).status, 200); // (no message, nor counted in the next one's total)
    assert.equal((await register('new_player')).status, 200);
    assert.equal((await register('new_player')).status, 409); // (taken: no account, no message)
    for (let i = 0; i < 40 && !got.length; i++) await wait(25);
    assert.equal(got.length, 1);
    assert.deepEqual([got[0].path, got[0].auth, got[0].chatId], ['/api/send', 'Bearer k', 'c@g.us']);
    assert.match(got[0].text, /Nouveau compte :\n- \*new_player\* \(mot de passe\)\n\n1 comptes? en tout/);
  } finally { server.close(); server.closeAllConnections(); bot.close(); bot.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the owner is told of a code used: once a player, a visitor without an account included, not of a refused one nor of a test from this machine', async () => {
  const got = [], bot = http.createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { got.push(JSON.parse(b).text); res.end('{}'); }); });
  bot.listen(0, '127.0.0.1'); await once(bot, 'listening');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orthros-notice-')), games = path.join(dir, 'games'); fs.mkdirSync(games);
  const server = createServer({ accountsDir: path.join(dir, 'accounts'), gamesDir: games, accountOrigin: 'http://localhost:8080',
    ownerNotice: { url: `http://127.0.0.1:${bot.address().port}`, key: 'k', chat: 'c@g.us', every: 50 } });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const db = new DatabaseSync(path.join(dir, 'accounts', 'accounts.sqlite'));
  db.prepare("INSERT INTO access_codes(id,code,label,created_at,max_uses) VALUES('c1','AMIS2026','Les amis',1,3)").run(); db.close();
  const post = (route, body, { cookie, from = { 'X-Forwarded-For': '203.0.113.7' } } = {}) => fetch(`http://127.0.0.1:${server.address().port}/api/account/${route}`, { method: 'POST', signal: AbortSignal.timeout(5000),
    headers: { ...from, ...(cookie ? { Cookie: cookie } : {}), Origin: 'http://localhost:8080', 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const cookieOf = (res) => res.headers.getSetCookie().find((c) => /^orthros_session=[^;]/.test(c)).split(';')[0];
  const alive = setInterval(() => {}, 1000);
  try {
    assert.equal((await post('redeem', { code: 'amis-2026' }, { from: {} })).status, 200); // (a test's: no message)
    assert.equal((await post('redeem', { code: 'nope-2026' })).status, 404);
    const visitor = await post('redeem', { code: 'amis-2026' });
    assert.equal(visitor.status, 200);
    assert.equal((await post('redeem', { code: 'amis-2026' }, { cookie: cookieOf(visitor) })).status, 200); // (the same link opened again)
    await wait(200);
    assert.equal(got.length, 1);
    assert.match(got[0], /\n\nCode utilisé :\n- \*AMIS2026\* \(Les amis\) par un visiteur sans compte, 2e utilisation sur 3\n\n/);
    const player = cookieOf(await post('register', { username: 'pierre', password: 'long secret password' }));
    await wait(200);
    assert.equal((await post('redeem', { code: 'amis-2026' }, { cookie: player })).status, 200);
    await wait(200);
    assert.equal(got.length, 3);
    assert.match(got[2], /\(Les amis\) par \*pierre\*, 3e utilisation sur 3/);
  } finally { clearInterval(alive); server.close(); server.closeAllConnections(); bot.close(); bot.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('accounts made in a row are one message', async () => {
  const sent = [], notice = createOwnerNotice({ url: 'http://bot', key: 'k', chat: 'c', every: 60 }, { post: async (_url, { body }) => { sent.push(JSON.parse(body).text); return { ok: true }; } });
  const alive = setInterval(() => {}, 1000); // (the notice's timer does not hold the process)
  for (let i = 0; i < 40; i++) notice.account(`robot_${i}`, 'password');
  await wait(200); clearInterval(alive);
  assert.equal(sent.length, 2); // (the first at once, the 39 others together)
  assert.match(sent[1], /39 nouveaux comptes[^]*… et 24 autres/);
});
