// The hot packs browsers leave on the server (src/server/hot-code-store.js, docs/hot-pack.md): kept only under the SHA-256 of
// their bytes and only when they are WebAssembly — what one browser leaves can never be another's code —, given back whole,
// the ones not asked for removed first when the room is short.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { createServer } from '../src/server/server.js';
import { HotCodeStore } from '../src/server/hot-code-store.js';

const wasm = (n, fill) => { const b = Buffer.alloc(n, fill); b.writeUInt32LE(0x6d736100, 0); b.writeUInt32LE(1, 4); return b; };
const shaOf = (b) => crypto.createHash('sha256').update(b).digest('hex');

test('hot packs: under their own SHA-256 only, given back whole, the least asked for removed first', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orthros-hotcode-')), kept = path.join(dir, 'hot');
  fs.mkdirSync(path.join(dir, 'man')); fs.writeFileSync(path.join(dir, 'man', 'g.json'), JSON.stringify({ name: 'g', folder: dir, exe: 'x.exe' }));
  const s = createServer({ manifests: path.join(dir, 'man'), hotCodeDir: kept });
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const u = (sha, g = 'g') => `http://127.0.0.1:${s.address().port}/api/hotcode/${g}/${sha}.wasm`;
  const post = (sha, body, g) => fetch(u(sha, g), { method: 'POST', body: zlib.gzipSync(body) }).then((r) => r.status);
  try {
    const a = wasm(100_000, 3), sha = shaOf(a);
    assert.equal((await fetch(u(sha))).status, 404);
    assert.equal(await post(sha, wasm(100_000, 4)), 400, 'other bytes than the address says');
    const text = Buffer.from('not a module'); assert.equal(await post(shaOf(text), text), 400);
    const bomb = wasm(33 << 20, 0); assert.equal(await post(shaOf(bomb), bomb), 400, 'too large once unpacked');
    assert.equal(await post(sha, a, 'none'), 404, 'no such game');
    assert.deepEqual(fs.readdirSync(kept), []);
    assert.equal(await post(sha, a), 204, 'the store is free again after each refusal');
    const r = await fetch(u(sha));
    assert.equal(r.headers.get('content-type'), 'application/wasm'); assert.match(r.headers.get('cache-control'), /private.*immutable/);
    assert.ok(a.equals(Buffer.from(await r.arrayBuffer())));
  } finally { s.close(); s.closeAllConnections(); }

  const one = (i) => Buffer.concat([wasm(8, 0), crypto.randomBytes(5000 + i)]), packs = [0, 1, 2].map(one);
  const st = new HotCodeStore(path.join(dir, 'small'), { maxBytes: 11_000, puts: 2 }), t0 = Date.now();
  for (const p of packs.slice(0, 2)) assert.equal(await st.put(shaOf(p), zlib.gzipSync(p)), 204);
  fs.utimesSync(st.file(shaOf(packs[0])), t0 / 1000 - 9000, t0 / 1000 - 9000); fs.utimesSync(st.file(shaOf(packs[1])), t0 / 1000 - 8000, t0 / 1000 - 8000);
  assert.ok(st.get(shaOf(packs[0]))); // (asked for: the other one goes)
  assert.equal(await st.put(shaOf(packs[2]), zlib.gzipSync(packs[2])), 204);
  assert.deepEqual(packs.map((p) => st.get(shaOf(p)) !== null), [true, false, true]);
  // one at a time (tens of MB each), so many an hour from one player, the others' own count
  assert.equal(st.take('a'), true); assert.equal(st.take('b'), false); st.release();
  assert.equal(st.take('a'), true); st.release(); assert.equal(st.take('a'), false); assert.equal(st.take('b'), true); st.release();
  assert.equal(st.take('a', t0 + 3700_000), true);
  fs.rmSync(dir, { recursive: true, force: true });
});
