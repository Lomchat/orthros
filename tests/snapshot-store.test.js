// Shared snapshots (src/server/snapshot-store.js, server routes /api/snapshot/<manifest>, docs/snapshot.md stage 3): a new
// player's starting point, published by the server's own session (its token), served compressed, stale once the shared
// first-launch profile changed, the older keys pruned.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { createServer } from '../src/server/server.js';
import { toBase64 } from '../src/shared/profile-seed.js';
import { SnapshotStore } from '../src/server/snapshot-store.js';

const KEY = 'a'.repeat(32), KEY2 = 'b'.repeat(32), KEY3 = 'c'.repeat(32);
const snap = (n) => { const b = Buffer.alloc(n, 7); b.writeUInt32BE(0x4f534e50, 0); return b; };

test('shared snapshots: published by the server\'s session only, served compressed, stale with another first-launch profile', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orthros-snapstore-'));
  fs.mkdirSync(path.join(dir, 'man')); fs.mkdirSync(path.join(dir, 'learn'));
  fs.writeFileSync(path.join(dir, 'man', 'g.json'), JSON.stringify({ name: 'g', folder: dir, exe: 'x.exe' }));
  // (h: a new player's settings name the display mode — its snapshots per mode, the publishing session run at the page's)
  fs.writeFileSync(path.join(dir, 'man', 'h.json'), JSON.stringify({ name: 'h', folder: dir, exe: 'x.exe', display: { width: 1024, height: 768 }, newProfileIni: { 'AppData/H/Options.ini': { '': { Resolution: '{modeWidth} {modeHeight}' } } } }));
  const wanted = [], jobs = { want: (name, lang, key, kind, o) => { wanted.push([name, lang, key, ...(o?.mode ? [o.mode] : [])].join('|')); return true; }, job: (t, name, lang, key) => (t === 'tok' && name === 'g' && lang === 'en' && [KEY, KEY2, KEY3].includes(key) ? {} : null) };
  const s = createServer({ manifests: path.join(dir, 'man'), learnDir: path.join(dir, 'learn'), learnWriteMs: 10, profileSeedQuorum: 1, snapshotJobs: jobs });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const u = (p) => `http://127.0.0.1:${s.address().port}${p}`;
  const post = (key, body, token = 'tok') => fetch(u(`/api/snapshot/g?key=${key}&lang=en&token=${token}`), { method: 'POST', body });
  try {
    // none yet: a session queued for it
    assert.equal((await fetch(u(`/api/snapshot/g?key=${KEY}&lang=en`))).status, 404);
    assert.deepEqual(wanted, [`g|en|${KEY}`]);
    assert.equal((await fetch(u('/api/snapshot/g?key=nothex&lang=en'))).status, 404);
    // per display mode: the page's own queued; one no player's machine lists, none (no session could make its key)
    assert.equal((await fetch(u(`/api/snapshot/h?key=${KEY}&lang=en&mode=2560x1440`))).status, 404);
    assert.equal((await fetch(u(`/api/snapshot/h?key=${KEY2}&lang=en&mode=9999x9999`))).status, 404);
    assert.deepEqual(wanted.splice(1), [`h|en|${KEY}|2560x1440`]);
    // published: with the job's token only, a snapshot only
    assert.equal((await post(KEY, snap(5000), 'other')).status, 403);
    assert.equal((await post(KEY, Buffer.from('not a snapshot'))).status, 400);
    assert.equal((await post(KEY, snap(300000))).status, 204);
    const r = await fetch(u(`/api/snapshot/g?key=${KEY}&lang=en`));
    assert.equal(r.status, 200); assert.equal(r.headers.get('x-snapshot-bytes'), '300000');
    assert.deepEqual(Buffer.from(await r.arrayBuffer()), snap(300000)); // (fetch decoded it)
    const raw = await new Promise((res) => fetch(u(`/api/snapshot/g?key=${KEY}&lang=en`), { headers: { 'Accept-Encoding': 'gzip' } }).then(async (x) => res([x.headers.get('content-encoding'), Number(x.headers.get('content-length'))])));
    assert.equal(raw[0], 'gzip'); assert.ok(raw[1] < 300000 / 10);
    // another shared first-launch profile since: stale (a new session wanted)
    await fetch(u('/api/profile-seed/g'), { method: 'POST', body: JSON.stringify({ lang: 'en', session: 's1', files: [{ path: 'AppData/G/a.ini', data: toBase64(new TextEncoder().encode('x')) }] }) });
    assert.equal((await fetch(u(`/api/snapshot/g?key=${KEY}&lang=en`))).status, 404);
    assert.equal(wanted.length, 2);
    // the two most recent keys kept
    assert.equal((await post(KEY2, snap(1000))).status, 204);
    await new Promise((res) => setTimeout(res, 20));
    assert.equal((await post(KEY3, snap(1000))).status, 204);
    const kept = fs.readdirSync(path.join(dir, 'learn', 'snapshots', 'g')).filter((f) => f.endsWith('.json') && !f.endsWith('.brp.json')).sort();
    assert.deepEqual(kept, [`en-${KEY2}.json`, `en-${KEY3}.json`]);
    assert.ok(zlib.gunzipSync(fs.readFileSync(path.join(dir, 'learn', 'snapshots', 'g', `en-${KEY3}.gz`))).equals(snap(1000)));
  } finally { s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a sandboxed server only queues the publishing sessions (their tokens in a file a runner reads)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orthros-snapqueue-'));
  fs.mkdirSync(path.join(dir, 'man')); fs.mkdirSync(path.join(dir, 'learn'));
  fs.writeFileSync(path.join(dir, 'man', 'g.json'), JSON.stringify({ name: 'g', folder: dir, exe: 'x.exe' }));
  const s = createServer({ manifests: path.join(dir, 'man'), learnDir: path.join(dir, 'learn'), snapshotJobs: 'queue' });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const u = (p) => `http://127.0.0.1:${s.address().port}${p}`;
  try {
    assert.equal((await fetch(u(`/api/snapshot/g?key=${KEY}&lang=fr`))).status, 404);
    assert.equal((await fetch(u(`/api/snapshot/g?key=${KEY}&lang=fr`))).status, 404); // (asked twice: queued once)
    const q = JSON.parse(fs.readFileSync(path.join(dir, 'learn', 'snapshots', 'queue.json'), 'utf8')).jobs;
    assert.equal(q.length, 1); assert.deepEqual([q[0].name, q[0].lang, q[0].key], ['g', 'fr', KEY]); assert.match(q[0].token, /^[0-9a-f]{32}$/);
    const post = (token, key = KEY) => fetch(u(`/api/snapshot/g?key=${key}&lang=fr&token=${token}`), { method: 'POST', body: snap(2000) });
    assert.equal((await post('0'.repeat(32))).status, 403);
    assert.equal((await post(q[0].token, KEY2)).status, 403); // (a token is for its own key)
    assert.equal((await post(q[0].token)).status, 204);
    assert.equal((await fetch(u(`/api/snapshot/g?key=${KEY}&lang=fr`))).status, 200);
  } finally { s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a later snapshot of the same key posted while the first is still compressed: both kept in turn, the last one stays; kept per display mode', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snapstore-'));
  try {
    const store = new SnapshotStore(dir), src = (n) => { const f = path.join(dir, `up-${n}`); fs.writeFileSync(f, snap(n)); return f; };
    const recs = await Promise.all([store.put('g', 'fr', KEY, src(300000)), store.put('g', 'fr', KEY, src(1000))]);
    assert.deepEqual(recs.map((r) => r.bytes), [300000, 1000]);
    assert.equal(store.meta('g', 'fr', KEY).bytes, 1000);
    assert.equal(zlib.gunzipSync(fs.readFileSync(store.base('g', 'fr', KEY) + '.gz')).length, 1000);
    // (per display mode, the two most recent keys: another mode's players keep theirs)
    const K4 = 'd'.repeat(32), wait = () => new Promise((r) => setTimeout(r, 20));
    await store.put('g', 'fr', KEY2, src(900), { mode: '2560x1440' }); await wait();
    await store.put('g', 'fr', KEY3, src(800), { mode: '2560x1440' }); await wait();
    await store.put('g', 'fr', K4, src(700), { mode: '2560x1440' });
    assert.deepEqual([KEY, KEY2, KEY3, K4].map((k) => !!store.meta('g', 'fr', k)), [true, false, true, true]);
    // (the warm jobs' mode kept whatever modes are published after it: two 404s at other modes dropped it, then the
    // queue's retry delay left most new players without a snapshot for hours)
    await wait(); await store.put('g', 'fr', 'e'.repeat(32), src(600), { mode: '1920x1080' });
    for (const [c, mode] of [['f', '1366x768'], ['0', '1600x900'], ['1', '1280x1024'], ['2', '1440x900']]) { await wait(); await store.put('g', 'fr', c.repeat(32), src(500), { mode }); }
    assert.ok(store.meta('g', 'fr', 'e'.repeat(32)), 'the warm mode kept');
    assert.ok(!store.meta('g', 'fr', 'f'.repeat(32)), 'MODES_KEPT modes in all');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

/** An OPFS directory in memory (the calls snapshot-fetch.js makes). */
const memDir = () => {
  const files = new Map(), dirs = new Map();
  const dir = {
    async getDirectoryHandle(n, o = {}) { if (!dirs.has(n)) { if (!o.create) throw new Error('none'); dirs.set(n, memDir()); } return dirs.get(n); },
    async getFileHandle(n, o = {}) {
      if (!files.has(n)) { if (!o.create) throw new Error('none'); files.set(n, new Blob([])); }
      return { kind: 'file', getFile: async () => files.get(n), createWritable: async () => { const parts = []; return { write: async (b) => { parts.push(typeof b === 'string' ? b : b.slice()); }, close: async () => { files.set(n, new Blob(parts)); } }; } };
    },
    async *entries() { for (const n of [...files.keys()]) yield [n, await dir.getFileHandle(n)]; },
    async *keys() { yield* [...files.keys(), ...dirs.keys()]; },
    async removeEntry(n) { files.delete(n); dirs.delete(n); },
    files,
  };
  return dir;
};

test('a snapshot whose compressed file is gone has no pieces, and the server lives on', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orthros-snapgone-'));
  try {
    const store = new SnapshotStore(dir), src = path.join(dir, 'up'); fs.writeFileSync(src, snap(9000)); await store.put('g', 'fr', KEY, src);
    const base = store.base('g', 'fr', KEY); for (const ext of ['.br', '.brp', '.brp.json']) fs.rmSync(base + ext);
    assert.equal(await store.pieces('g', 'fr', KEY), null);
    assert.deepEqual(fs.readdirSync(path.dirname(base)).filter((f) => f.endsWith('.tmp')), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a shared snapshot downloaded piece by piece into the store: resumed after a cut, put together whole; the choice against a cold start', async () => {
  const { fetchSharedSnapshot, chooseSnapshot } = await import('../src/web/snapshot-fetch.js');
  const { SNAPSHOT_PIECE: PIECE } = await import('../src/server/snapshot-store.js');
  // (the choice: 92 MB at 85 KB/s against a 57 MB launch set and 120 s of start-up — cold; the same at 1.25 MB/s — the
  // snapshot; 55 MB against 42 MB and 250 s at 85 KB/s — the snapshot)
  assert.equal(chooseSnapshot({ left: 92e6, bytes: 313e6, bw: 85e3, launchWire: 57e6, bootMs: 120e3 }).snapshot, false);
  assert.equal(chooseSnapshot({ left: 92e6, bytes: 313e6, bw: 1.25e6, launchWire: 57e6, bootMs: 120e3 }).snapshot, true);
  assert.equal(chooseSnapshot({ left: 55e6, bytes: 300e6, bw: 85e3, launchWire: 42e6, bootMs: 250e3 }).snapshot, true);
  // (BFME 1.08 fr as published: 93.6 MB, launch set 57.4 MB, start-up 59 s — at 1.25 MB/s cold reached the menu at 82 s,
  // the snapshot at 105 s; Age of the Ring's 53 MB against 170 MB and 252 s: its snapshot at 85 KB/s too)
  assert.equal(chooseSnapshot({ left: 93.6e6, bytes: 314e6, bw: 1.25e6, launchWire: 57.4e6, bootMs: 59e3 }).snapshot, false);
  assert.equal(chooseSnapshot({ left: 53.4e6, bytes: 450e6, bw: 85e3, launchWire: 170e6, bootMs: 252e3 }).snapshot, true);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orthros-snapfetch-'));
  fs.mkdirSync(path.join(dir, 'man')); fs.mkdirSync(path.join(dir, 'learn'));
  fs.writeFileSync(path.join(dir, 'man', 'g.json'), JSON.stringify({ name: 'g', folder: dir, exe: 'x.exe' }));
  const s = createServer({ manifests: path.join(dir, 'man'), learnDir: path.join(dir, 'learn'), learnWriteMs: 10, profileSeedQuorum: 1, snapshotJobs: { want: () => true, job: (t) => (t === 'tok' ? {} : null) } });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const u = (p) => `http://127.0.0.1:${s.address().port}${p}`;
  try {
    // (random bytes: they do not compress — three pieces)
    const body = Buffer.concat([snap(16), crypto.randomBytes(2 * PIECE + 12345)]);
    assert.equal((await fetch(u(`/api/snapshot/g?key=${KEY}&lang=en&token=tok&bootMs=90000`), { method: 'POST', body })).status, 204);
    const opfs = memDir(), logs = [];
    // cut after the first answers: the pieces there kept, the rest on the next visit
    let answers = 0;
    const cut = (url, init) => (++answers > 2 ? Promise.reject(new Error('link lost')) : fetch(u(url), init));
    assert.equal(await fetchSharedSnapshot({ name: 'g', key: KEY, lang: 'en', dir: async () => opfs, log: (m) => logs.push(m), fetch: cut }), null);
    const kept = (await opfs.getDirectoryHandle('shared')).files;
    assert.ok(kept.has('info.json') && [...kept.keys()].some((n) => /^\d+$/.test(n)), [...kept.keys()].join());
    const asked = [];
    const ab = await fetchSharedSnapshot({ name: 'g', key: KEY, lang: 'en', dir: async () => opfs, log: (m) => logs.push(m), fetch: (url, init) => { asked.push(url.split('piece=')[1]); return fetch(u(url), init); } });
    assert.ok(ab, logs.join('\n'));
    assert.ok(ab instanceof Blob && Buffer.from(await ab.arrayBuffer()).equals(body), 'a Blob of the stored pieces, whole and in order');
    assert.equal(ab.how.chosen, 'snapshot'); assert.ok(ab.how.resumed >= PIECE, logs.join('\n'));
    assert.ok(asked.length < 3, asked.join()); // (what was there not asked again)
    assert.equal((await fetch(u(`/api/snapshot/g?key=${KEY}&lang=en&piece=3`))).status, 416);
    // republished under the same key, larger (4 pieces), while the old one's pieces are all here: the old pieces go, never
    // an answer kept under another piece's index (piece 0 was once written as piece 2 and restored corrupted)
    await new Promise((r) => setTimeout(r, 5)); // (another `at`: the snapshot's id)
    const body2 = Buffer.concat([snap(16), crypto.randomBytes(3 * PIECE + 999)]);
    assert.equal((await fetch(u(`/api/snapshot/g?key=${KEY}&lang=en&token=tok`), { method: 'POST', body: body2 })).status, 204);
    const opfs2 = memDir(), sh2 = await opfs2.getDirectoryHandle('shared', { create: true });
    sh2.files.set('info.json', new Blob([JSON.stringify({ key: KEY, lang: 'en', id: 'older', piece: PIECE, count: 3, bytes: body.length })]));
    for (let i = 0; i < 3; i++) sh2.files.set(String(i), new Blob([body.subarray(i * PIECE, Math.min(body.length, (i + 1) * PIECE))]));
    const ab2 = await fetchSharedSnapshot({ name: 'g', key: KEY, lang: 'en', dir: async () => opfs2, log: (m) => logs.push(m), fetch: (url, init) => fetch(u(url), init) });
    assert.ok(ab2 && Buffer.from(await ab2.arrayBuffer()).equals(body2), 'the new snapshot, whole and in order');
    // a store over its quota from the second piece: the download goes on in memory, not lost
    const full = memDir(); let writes = 0;
    const real = full.getDirectoryHandle.bind(full);
    full.getDirectoryHandle = async (n, o) => { const d = await real(n, o), fh = d.getFileHandle.bind(d); d.getFileHandle = async (f, oo) => { const h = await fh(f, oo); if (/^\d+$/.test(f)) { const cw = h.createWritable; h.createWritable = async () => { if (++writes > 1) throw new Error('QuotaExceededError'); return cw(); }; } return h; }; return d; };
    const ab3 = await fetchSharedSnapshot({ name: 'g', key: KEY, lang: 'en', dir: async () => full, log: (m) => logs.push(m), fetch: (url, init) => fetch(u(url), init) });
    assert.ok(ab3 && Buffer.from(await ab3.arrayBuffer()).equals(body2), logs.slice(-3).join('\n'));
  } finally { s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the transform of the smaller pieces gives the same bytes back, every form, lengths and offsets no multiple of 4', async () => {
  const T = await import('../src/shared/snapshot-transform.js');
  const piece = crypto.randomBytes(2 * T.BLOCK + 4093);
  for (let tag = 0; tag < T.TAGS; tag++) {
    const t = T.forwardPiece(piece, () => tag);
    for (const shift of [0, 1]) { // (a Buffer at any offset, as Node's decompression gives)
      const moved = Buffer.alloc(t.length + 1).subarray(shift, shift + t.length); moved.set(t);
      assert.ok(piece.equals(T.inversePiece(moved, piece.length)), `tag ${tag}, offset ${shift}`);
    }
  }
});

test('the smaller pieces made in the background: transformed, served to a page that undoes them, the same bytes', async () => {
  const { fetchSharedSnapshot } = await import('../src/web/snapshot-fetch.js');
  const { SNAPSHOT_PIECE: PIECE } = await import('../src/server/snapshot-store.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orthros-snaptight-'));
  fs.mkdirSync(path.join(dir, 'man')); fs.mkdirSync(path.join(dir, 'learn'));
  fs.writeFileSync(path.join(dir, 'man', 'g.json'), JSON.stringify({ name: 'g', folder: dir, exe: 'x.exe' }));
  const s = createServer({ manifests: path.join(dir, 'man'), learnDir: path.join(dir, 'learn'), snapshotTighten: true, snapshotJobs: { want: () => true, job: () => ({}) } });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const u = (p) => `http://127.0.0.1:${s.address().port}${p}`;
  try {
    // (pixels of a soft picture with a little noise, then bytes that do not compress, a length no multiple of 4)
    const pixels = Buffer.alloc(PIECE);
    for (let i = 0; i < pixels.length; i += 4) { const g = ((i >> 4) + (crypto.randomInt(3))) & 255; pixels[i] = g + 9; pixels[i + 1] = g; pixels[i + 2] = g + 40; pixels[i + 3] = 255; }
    const body = Buffer.concat([snap(16), pixels, crypto.randomBytes(70001)]);
    assert.equal((await fetch(u(`/api/snapshot/g?key=${KEY}&lang=en&token=tok`), { method: 'POST', body })).status, 204);
    const base = path.join(dir, 'learn', 'snapshots', 'g', `en-${KEY}`);
    for (let i = 0; i < 600 && !fs.existsSync(base + '.brt.idx'); i++) await new Promise((r) => setTimeout(r, 50));
    assert.ok(fs.statSync(base + '.brt').size < fs.statSync(base + '.brp').size * 0.9, 'smaller');
    const heads = [];
    const got = await fetchSharedSnapshot({ name: 'g', key: KEY, lang: 'en', dir: async () => memDir(), log: () => {}, fetch: async (url, init) => { const r = await fetch(u(url), init); heads.push(r.headers.get('x-piece-transform')); return r; } });
    assert.ok(got && Buffer.from(await got.arrayBuffer()).equals(body), 'the same bytes');
    assert.deepEqual(heads, ['1', '1']);
    // (a page that does not ask keeps the first pieces)
    const plain = await fetch(u(`/api/snapshot/g?key=${KEY}&lang=en&piece=0`));
    assert.equal(plain.headers.get('x-piece-transform'), null);
    assert.ok(Buffer.from(await plain.arrayBuffer()).equals(body.subarray(0, PIECE)));
  } finally { s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
