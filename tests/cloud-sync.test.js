// The saves on the player's Orthros account (src/web/cloud-sync.js): what is decided before a game starts, what is
// sent, and that nothing is overwritten without the player's choice — against a fake account API.
import test from 'node:test';
import assert from 'node:assert/strict';
import { gunzipSync, gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { decide, CloudSave, encodeProfile, contentHash } from '../src/web/cloud-sync.js';

test('decide: restore, send, compare or ask, from what this device knows', () => {
  const known = { parent: 'A', local: 'L' };
  assert.equal(decide({ known: null, remoteHash: null, localEmpty: true, localUnchanged: false }), 'none');
  assert.equal(decide({ known: null, remoteHash: null, localEmpty: false, localUnchanged: false }), 'push', 'a first copy');
  assert.equal(decide({ known, remoteHash: 'A', localEmpty: false, localUnchanged: true }), 'same');
  assert.equal(decide({ known, remoteHash: 'A', localEmpty: false, localUnchanged: false }), 'push', 'played here since');
  assert.equal(decide({ known, remoteHash: 'B', localEmpty: false, localUnchanged: true }), 'restore', 'played elsewhere since');
  assert.equal(decide({ known, remoteHash: 'B', localEmpty: false, localUnchanged: false }), 'conflict', 'played on both');
  assert.equal(decide({ known: null, remoteHash: 'B', localEmpty: true, localUnchanged: false }), 'restore', 'a new device');
  assert.equal(decide({ known: null, remoteHash: 'B', localEmpty: false, localUnchanged: false }), 'compare', 'played here signed out');
});

/** The account's API for one game (PUT with the parent check, GET of the latest), a browser's storage, a profile. */
function world(remoteFiles = null) {
  const sha = (b) => createHash('sha256').update(b).digest('hex');
  let head = null, puts = 0;
  const asides = []; // (copies sent into the history without becoming the latest: X-Orthros-Aside)
  if (remoteFiles) { const gz = gzipSync(Buffer.from(encodeProfile('g', remoteFiles))); head = { gz, hash: sha(gz) }; }
  let downloads = 0;
  const fetchImpl = async (url, o = {}) => {
    if (url === '/api/cloud') return new Response(JSON.stringify({ games: head ? [{ game: 'g', hash: head.hash }] : [] }));
    if (o.method === 'PUT') {
      const parent = o.headers['X-Orthros-Parent-Hash'], actual = head?.hash ?? 'none';
      if (parent !== actual) return new Response(JSON.stringify({ error: 'Une autre sauvegarde existe en ligne.', remoteHash: actual }), { status: 409 });
      if (o.headers['X-Orthros-Aside'] === '1') { asides.push(Buffer.from(o.body)); return new Response(JSON.stringify({ hash: head.hash }), { status: 201 }); }
      const gz = Buffer.from(o.body); head = { gz, hash: sha(gz) }; puts++;
      return new Response(JSON.stringify({ hash: head.hash, version: puts }), { status: 201 });
    }
    if (head) downloads++;
    return head ? new Response(head.gz, { headers: { 'X-Orthros-Backup-Hash': head.hash } }) : new Response('{}', { status: 404 });
  };
  const store = new Map(), storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
  const device = { files: [] };
  const save = (user = 'ana') => new CloudSave({ game: 'g', user, storage, fetchImpl, read: async () => device.files.map((f) => ({ ...f })), write: async (files) => { device.files = files; } });
  return { save, device, store, asides: () => asides.map((gz) => JSON.parse(gunzipSync(gz)).files.map((f) => [...Buffer.from(f.data, 'base64')])), get head() { return head; }, get puts() { return puts; }, get downloads() { return downloads; }, remote: () => JSON.parse(gunzipSync(head.gz)).files.map((f) => f.path) };
}
const file = (path, ...bytes) => ({ path, data: new Uint8Array(bytes) });

test('CloudSave: a new device gets the account\'s saves before the game starts, then sends only changes', async () => {
  const w = world([file('save/a.sav', 1, 2)]);
  const c = w.save();
  assert.equal(await c.pull(), 'restore');
  assert.deepEqual(w.device.files.map((f) => f.path), ['save/a.sav']);
  assert.equal((await c.push()).state, 'saved'); assert.equal(w.puts, 0, 'nothing new: nothing sent');
  assert.equal(await w.save().pull(), 'same'); assert.equal(w.downloads, 1, 'in step: the account\'s copy not downloaded again');
  w.device.files.push(file('save/b.sav', 3));
  const st = await c.push();
  assert.equal(st.state, 'saved'); assert.equal(st.version, 1); assert.deepEqual(w.remote(), ['save/a.sav', 'save/b.sav']);
});

test('CloudSave: played on two devices — a conflict, settled by the player, never overwritten silently', async () => {
  const w = world();
  w.device.files = [file('s', 1)];
  const a = w.save(); assert.equal(await a.pull(), 'push'); assert.equal(w.puts, 1);
  const before = w.head.hash;
  w.device.files = [file('s', 9)];
  // the account moves on from elsewhere: simulated by a second CloudSave with its own knowledge
  const store2 = new Map(); const b = new CloudSave({ game: 'g', user: 'ana', storage: { getItem: (k) => store2.get(k) ?? null, setItem: (k, v) => store2.set(k, v) }, fetchImpl: (u, o) => w.save().fetchImpl(u, o), read: async () => [file('s', 5)], write: async () => {} });
  store2.set('orthros.sync.ana.g', JSON.stringify({ parent: before, local: 'x' }));
  assert.equal((await b.push()).state, 'saved'); assert.equal(w.puts, 2);
  // this device changed too: its send is refused, the account's copy is untouched
  assert.equal((await a.push()).state, 'conflict'); assert.equal(w.puts, 2);
  assert.equal(await a.pull(), 'conflict');
  await a.resolve('account');
  assert.deepEqual([...w.device.files[0].data], [5], 'the account\'s copy put in place');
  assert.deepEqual(w.asides(), [[[9]]], 'this browser\'s copy sent into the account\'s history first');
  w.device.files = [file('s', 7)];
  assert.equal((await a.push()).state, 'saved'); assert.equal(w.puts, 3);
});

test('CloudSave: a profile played signed out is compared, the same content is not a conflict', async () => {
  const w = world([file('s', 4)]);
  w.device.files = [file('s', 4)];
  assert.equal(await w.save().pull(), 'same');
  w.device.files = [file('s', 6)];
  const c = w.save('bob'); // (another account on this browser: this profile was ana's)
  w.store.set('orthros.owner.g', 'ana');
  assert.equal(await c.pull(), 'restore', 'another account\'s profile is not sent to this one');
});

test('CloudSave: signed out, nothing leaves the browser', async () => {
  const w = world(); w.device.files = [file('s', 1)];
  const c = w.save(null);
  assert.equal(await c.pull(), 'none'); assert.equal((await c.push()).state, 'off'); assert.equal(w.puts, 0);
});

test('CloudSave: a profile now shared by a game\'s versions — no question for copies in step, nothing lost otherwise', async () => {
  const sha = (b) => createHash('sha256').update(b).digest('hex');
  // (the account after its merge: the game's key holds both versions' copies — accounts.js migrateProfiles)
  const accountFiles = [file('save/a.sav', 1), file('save/b.sav', 2)];
  const shared = (deviceFiles, records) => {
    let head = { gz: gzipSync(Buffer.from(encodeProfile('game', accountFiles))) }; head.hash = sha(head.gz);
    const puts = [];
    const fetchImpl = async (url, o = {}) => {
      if (url === '/api/cloud') return new Response(JSON.stringify({ games: [{ game: 'game', hash: head.hash, updatedAt: 1, merged: ['v1', 'v2'] }] }));
      if (o.method === 'PUT') {
        if (o.headers['X-Orthros-Parent-Hash'] !== head.hash) return new Response('{}', { status: 409 });
        head = { gz: Buffer.from(o.body) }; head.hash = sha(head.gz); puts.push(head);
        return new Response(JSON.stringify({ hash: head.hash, version: 2 }), { status: 201 });
      }
      return new Response(head.gz, { headers: { 'X-Orthros-Backup-Hash': head.hash } });
    };
    const store = new Map(Object.entries(records)), storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
    const device = { files: deviceFiles };
    return { device, puts, store, remote: () => JSON.parse(gunzipSync(head.gz)).files.map((f) => f.path),
      save: (marker) => new CloudSave({ game: 'game', user: 'ana', storage, fetchImpl, shared: { marker: () => marker }, read: async () => device.files, write: async (files) => { device.files = files; } }) };
  };
  // (this browser's two per-version copies, both in step with the account before: merged here into the same files)
  const v1 = [file('save/a.sav', 1)], v2 = [file('save/b.sav', 2)], merged = [...v1, ...v2];
  const marker = { sources: [{ name: 'v1', files: 1, hash: await contentHash('v1', v1) }, { name: 'v2', files: 1, hash: await contentHash('v2', v2) }], merged: await contentHash('game', merged) };
  const inStep = { 'orthros.sync.ana.v1': JSON.stringify({ parent: 'p1', local: marker.sources[0].hash }), 'orthros.sync.ana.v2': JSON.stringify({ parent: 'p2', local: marker.sources[1].hash }), 'orthros.owner.v1': 'ana', 'orthros.owner.v2': 'ana' };
  const a = shared(merged, inStep), ca = a.save(marker);
  assert.equal(await ca.pull(), 'restore', 'the account\'s merged copy taken, no question');
  assert.equal(a.puts.length, 0); assert.equal(ca.known.shared, true);
  assert.equal(await a.save(marker).pull(), 'same', 'then in step as any profile');
  // (a copy never sent from here — v2 played signed out —: both merged, sent over the account's head, nothing lost)
  const local = [file('save/a.sav', 1), file('save/c.sav', 3)];
  const b = shared(local, { 'orthros.sync.ana.v1': inStep['orthros.sync.ana.v1'], 'orthros.owner.v1': 'ana' });
  const markerB = { sources: [marker.sources[0], { name: 'v2', files: 1, hash: await contentHash('v2', [file('save/c.sav', 3)]) }], merged: await contentHash('game', local) };
  const cb = b.save(markerB);
  assert.equal(await cb.pull(), 'merge');
  assert.equal(cb.status.state, 'saved'); assert.equal(b.puts.length, 1, 'sent once, with the head as its parent');
  assert.deepEqual(b.remote(), ['save/a.sav', 'save/b.sav', 'save/c.sav']); assert.deepEqual(b.device.files.map((f) => f.path), ['save/a.sav', 'save/b.sav', 'save/c.sav']);
  // (this profile holding all the account has and more: the merge adds nothing here, the account's copy still gets it)
  const c = shared([...merged, file('save/d.sav', 4)], {}), cc = c.save(markerB);
  assert.equal(await cc.pull(), 'merge'); assert.equal(c.puts.length, 1);
  assert.deepEqual(c.remote(), ['save/a.sav', 'save/b.sav', 'save/d.sav']);
});

test('CloudSave: a guest account named while its game runs — the sync goes on as the named player, no false conflict', async () => {
  const w = world();
  w.device.files = [file('s', 1)];
  const c = w.save('~0a1b2c3d4e'); assert.equal(await c.pull(), 'push');
  // (account.js rekey: this browser's records follow the new name)
  for (const [k, v] of [...w.store]) if (k.startsWith('orthros.sync.~0a1b2c3d4e.')) { w.store.set(k.replace('~0a1b2c3d4e', 'ana'), v); w.store.delete(k); }
  c.follow({ username: 'ana' });
  w.device.files = [file('s', 2)];
  assert.equal((await c.push()).state, 'saved');
  assert.equal(c.key, 'orthros.sync.ana.g');
});
