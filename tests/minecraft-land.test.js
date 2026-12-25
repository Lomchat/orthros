// The land behind the answers (src/server/ports/minecraft-land.js): what a page sees must be the world the server told,
// whatever was held, dropped or passed before it; and on a slow link an answer must not wait for the land.
import assert from 'node:assert/strict';
import test from 'node:test';
import zlib from 'node:zlib';
import { packet as raw, varInt } from '../src/server/ports/minecraft.js';
import { landValve } from '../src/server/ports/minecraft-land.js';

const ID = { ack: 4, block: 8, batch: 12, unload: 0x26, land: 0x2e, light: 0x31, login: 0x30, respawn: 0x52, section: 0x56, centre: 0x60 };
const table = (options) => `land:${JSON.stringify({ finish: 3, options, play: { 0: 'bundle', 8: 'block', 12: 'batch', 0x26: 'unload', 0x2e: 'land', 0x30: 'login', 0x31: 'light', 0x52: 'respawn', 0x56: 'section', 0x60: 'centre' } })}`, TABLE = table(null);
const i32 = (...l) => { const b = Buffer.alloc(4 * l.length); l.forEach((v, i) => b.writeInt32BE(v, 4 * i)); return b; };
const long = (v) => { const b = Buffer.alloc(8); b.writeBigInt64BE(BigInt.asIntN(64, v)); return b; };
const bits = (v, n) => BigInt.asUintN(n, BigInt(v));
const blockAt = (x, y, z) => long(bits(x, 26) << 38n | bits(z, 26) << 12n | bits(y, 12));
const sectionAt = (x, y, z) => long(bits(x, 22) << 42n | bits(z, 22) << 20n | bits(y, 20));
/** A packet of a connection whose packets of 64 bytes or more are compressed. */
const packet = (id, ...fields) => {
  const body = Buffer.concat([varInt(id), ...fields]), rest = body.length < 64 ? [varInt(0), body] : [varInt(body.length), zlib.deflateSync(body)];
  const all = Buffer.concat(rest); return Buffer.concat([varInt(all.length), all]);
};
const worldOf = (n) => [varInt(0), varInt(17), Buffer.from(`minecraft:world_${n}`), Buffer.alloc(12)];
// (from 26.4 on the compression announced starts with the login's options: a packet more)
const openingOf = (options) => Buffer.concat([raw(3, varInt(64)), ...(options ? [raw(options, Buffer.from([2]))] : []), packet(2, Buffer.alloc(20)), packet(7, Buffer.alloc(300, 'registry')), packet(3), packet(ID.login, Buffer.alloc(700, 'before'), ...worldOf(0))]), opening = openingOf(null);
/** What a page reads of the bytes it gets. */
function reader(onPacket, first = 5) {
  let b = Buffer.alloc(0), opened = 0;
  const num = (at) => { let v = 0; for (let i = 0; ; i++) { if (at + i >= b.length) return null; v |= (b[at + i] & 127) << (7 * i); if (b[at + i] < 128) return [v, at + i + 1]; } };
  return (d) => {
    b = Buffer.concat([b, d]);
    for (let size; (size = num(0)) && b.length >= size[0] + size[1]; b = b.subarray(size[0] + size[1])) {
      if (opened++ < first) continue;
      const len = num(size[1]); let body = b.subarray(len[1], size[0] + size[1]); if (len[0]) body = zlib.inflateSync(body);
      onPacket(body[0], body.subarray(1));
    }
  };
}
/** The world as a page keeps it: each chunk's version and what changed in it since. */
function world(first) {
  const chunks = new Map(), others = [], strays = []; let dimension = 0;
  const change = (x, z, what) => { const c = chunks.get(`${x},${z}`); if (c) c.push(what); else strays.push(`${x},${z} ${what}`); };
  const read = reader((id, b) => {
    if (id === ID.land) chunks.set(`${b.readInt32BE(0)},${b.readInt32BE(4)}`, [b.readInt32BE(8)]);
    else if (id === ID.unload) chunks.delete(`${b.readInt32BE(4)},${b.readInt32BE(0)}`);
    else if (id === ID.block) { const v = b.readBigInt64BE(0); change(Number(v >> 42n), Number(BigInt.asIntN(26, v >> 12n) >> 4n), b.readInt32BE(8)); }
    else if (id === ID.section) { const v = b.readBigInt64BE(0); change(Number(v >> 42n), Number(BigInt.asIntN(22, v >> 20n)), b.readInt32BE(8)); }
    else if (id === ID.respawn) { const to = b[18] - 48; if (to !== dimension) chunks.clear(); dimension = to; }
    else others.push(b.readInt32BE(0));
  }, first);
  return { chunks, others, strays, read };
}
/** Numbers by turns, the same every time. */
const dice = (a) => (n) => { a = a + 0x6d2b79f5 | 0; let r = Math.imul(a ^ a >>> 15, 1 | a); r = r + Math.imul(r ^ r >>> 7, 61 | r) ^ r; return Math.floor(((r ^ r >>> 14) >>> 0) / 4294967296 * n); };
const noise = (() => { const roll = dice(7); return Buffer.from(Array.from({ length: 16384 }, () => roll(256))); })();

test('a page sees the world the server told: each change of a chunk after it, a chunk taken back never, all the rest in its order', () => {
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 56]) { // (56: a chunk sent again after a respawn in the same world, then taken back)
    const options = seed % 2 ? null : 6, roll = dice(seed), page = world(options ? 6 : 5), told = world(options ? 6 : 5), sentTo = new Set();
    let t = 0, sent = 0, got = 0, held = 0, n = 0, late = [], dimension = 0;
    const valve = landValve({ now: () => t, send: (d) => { sent += d.length; late.push(d); } });
    assert.ok(valve.told(table(options)));
    let stream = openingOf(options); const tell = (p) => { stream = Buffer.concat([stream, p]); };
    for (let i = 0; i < 1500; i++) {
      const x = roll(9) - 4, z = roll(9) - 4, key = `${x},${z}`, dig = roll(12);
      if (dig < 4) { if (!sentTo.has(key) || !roll(6)) { sentTo.add(key); tell(packet(ID.land, i32(x, z, ++n), noise.subarray(roll(4000), 4400 + roll(12000)))); } }
      else if (dig < 6) { if (sentTo.has(key)) tell(packet(ID.block, blockAt(x * 16 + roll(16), roll(300) - 60, z * 16 + roll(16)), i32(++n))); }
      else if (dig < 7) { if (sentTo.has(key)) tell(packet(ID.section, sectionAt(x, roll(20) - 4, z), i32(++n), Buffer.alloc(roll(200)))); }
      else if (dig < 8) { if (sentTo.delete(key)) tell(packet(ID.unload, i32(z, x))); }
      else if (dig < 11) tell(packet(ID.ack, i32(++n)));
      // (another world, or the same said again: its land stays)
      else if (!roll(40)) { const to = roll(3); if (to !== dimension) sentTo.clear(); dimension = to; tell(packet(ID.respawn, ...worldOf(to))); }
      else tell(packet(ID.centre, varInt(x >>> 0), varInt(z >>> 0), Buffer.alloc(3)));
      // (read in pieces of any size; the page gets what was sent a while after)
      if (!roll(4)) { const cut = roll(stream.length + 1); told.read(stream.subarray(0, cut)); valve.read(stream.subarray(0, cut)); stream = stream.subarray(cut); t += roll(60); held = Math.max(held, valve.bytes); }
      if (!roll(100)) { for (const d of late) { page.read(d); got += d.length; } late = []; valve.told(`got:${got}:0`); }
    }
    told.read(stream); valve.read(stream);
    while (got < sent) { t += 50; for (const d of late) { page.read(d); got += d.length; } late = []; valve.told(`got:${got}:0`); }
    assert.equal(valve.state, 'play'); assert.equal(valve.bytes, 0); assert.ok(held > 20000, `seed ${seed} held ${held}`);
    assert.deepEqual([...page.chunks].sort(), [...told.chunks].sort()); assert.deepEqual(page.others, told.others); assert.deepEqual(page.strays, []);
  }
});

/** A link of `kbps`, 80 ms there and back; a server that sends 75 chunks of `size` bytes a second and answers four times a second. */
function play(kbps, { managed = true, chunks = 329, batch = false, frozen = 0, size = 6200, piece = 4096 } = {}) {
  let t = 0, free = 0, got = 0, land = chunks; const down = [], up = [], waits = [], came = [];
  const read = reader((id, b) => { if (id === ID.land) came.push(t); else if (id === ID.ack) waits.push(t - b.readInt32BE(0)); });
  // (a page gets 4 KB at a time, as the gateway cuts them, or what fills a TLS record at once)
  const valve = landValve({ now: () => t, send: (d) => { for (let i = 0; i < d.length; i += piece) { const p = d.subarray(i, i + piece); free = Math.max(free, t) + p.length / (kbps * 1.024); down.push([free + 40, p]); } } });
  if (managed) valve.told(TABLE);
  valve.read(opening); if (batch) valve.read(packet(ID.batch));
  for (; t < 60000 && (land || down.length || valve.bytes || t < 8000); t++) {
    if (t % 40 < 3 && land) { const i = chunks - land--; valve.read(packet(ID.land, i32(i % 20, Math.floor(i / 20), i), noise.subarray(0, size))); }
    if (t % 250 === 0) valve.read(packet(ID.ack, i32(t)));
    if (t < frozen || t > frozen + 3000 || !frozen) while (down.length && down[0][0] <= t) { const p = down.shift()[1]; read(p); got += p.length; up.push([t + 40, `got:${got}:0`]); }
    while (up.length && up[0][0] <= t) valve.told(up.shift()[1]);
  }
  waits.sort((a, b) => a - b); return { median: waits[waits.length >> 1], p95: waits[Math.floor(waits.length * 0.95)], near: came[48], all: came[chunks - 1], waits, came };
}

test('on a slow link the answers go before the land, which comes as fast as the link carries it; a fast one loses nothing', () => {
  const before = play(85, { managed: false }), after = play(85), fast = play(4096), was = play(4096, { managed: false });
  assert.ok(before.median > 5000, `${before.median}`);
  assert.ok(after.median < 250 && after.p95 < 500, `${after.median} ${after.p95}`);
  assert.ok(after.all < before.all * 1.05, `${after.all} ${before.all}`);
  assert.ok(fast.all < was.all + 100 && fast.near < was.near + 60, `${fast.near} ${fast.all}, ${was.near} ${was.all}`);
  // (chunks heavy for the link: what may be on its way once fell below nothing, and the land stopped for good)
  const heavy = play(85, { size: 12000, piece: 16384 });
  assert.ok(heavy.all < play(85, { size: 12000, managed: false }).all * 1.05 && heavy.p95 < 500, `${heavy.all} ${heavy.p95}`);
  // (a page that stood still for 3 s is not taken for a slow link)
  assert.ok(play(4096, { frozen: 1000 }).all < 6000);
  // (a server that paces its own batches: nothing held)
  assert.ok(play(85, { batch: true }).median > 5000);
});

test('while a bundle is open the server is not held back for the land: nothing goes before the bundle\'s end, which must be read', () => {
  let out = 0; const valve = landValve({ send: (d) => { out += d.length; } }), land = Buffer.concat(Array.from({ length: 40 }, (_, i) => packet(ID.land, i32(i, 0, i), noise.subarray(0, 12000))));
  valve.told(TABLE); valve.read(opening); valve.read(Buffer.concat([land, packet(0)])); const before = out;
  assert.equal(valve.bytes, 0); valve.told(`got:${out}:0`); assert.equal(out, before);
  valve.read(packet(0)); assert.ok(valve.bytes > 0 && out > before + 12000);
});
