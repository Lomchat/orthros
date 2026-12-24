// The land behind the answers (docs/browser-ports.md, "The answers before the land"). A server that sends no
// chunk batches — Paper whatever the version, the game's own before 1.20.2 — sends its chunks at its own pace (Paper: 75 a
// second), whatever the link carries, and all it answers waits behind them. The gateway holds the chunks the page has not
// had yet, lets everything else through at once, and sends a chunk whenever the link takes one: what is on its way to the
// page is known from the page's receipts.
//
// The page says what it needs (src/mineflayer/landReceipts.ts in the client; text messages, its game's bytes are binary):
//   land:{"finish": <id>, "options": <id>, "play": {"<id>": "<kind>", …}}   before its first byte: the packets, by number
//     in its version of the game, that say something of the land (KINDS below); `finish`: finish_configuration's (from
//     1.20.2 on); `options`: the login's apply_options' (from 26.4 on: it starts the compression the server announced)
//   got:<bytes>:<ms>                                       what it received since the connection opened, and how long ago
// A page that says nothing, a server that sends batches (its pace is the page's to ask for: landPace), an encrypted
// connection: all goes through as it comes.
//
// The order the page sees is the server's, but for this: a chunk held, and what the server says after it of that chunk's
// blocks, light and block entities, come later than the rest. A chunk the page already has is never held (sent again, it
// comes in its place): what is acknowledged of the player's own digging is always said of land the page has. A chunk the
// server takes back before its turn is never sent at all.
import zlib from 'node:zlib';

/** Where each packet says its chunk ([x, z]), from the first byte after its number. */
const place = {
  xz: (b) => [b.readInt32BE(0), b.readInt32BE(4)],
  zx: (b) => [b.readInt32BE(4), b.readInt32BE(0)],
  varints: (b) => { const x = varint(b, 0), z = varint(b, x[1]); return [x[0], z[0]]; },
  // (a block's: x 26 bits, z 26, y 12 — before 1.14 x, y, z —, and a section's: x 22 bits, z 22, y 20)
  block: (b) => { const h = b.readInt32BE(0), l = b.readInt32BE(4); return [h >> 10, (((h & 63) << 20 | l >>> 12) << 6) >> 10]; },
  oldBlock: (b) => [b.readInt32BE(0) >> 10, (b.readInt32BE(4) << 6) >> 10],
  section: (b) => { const h = b.readInt32BE(0), l = b.readInt32BE(4); return [h >> 10, ((h & 1023) << 12 | l >>> 20) << 10 >> 10]; },
};
/**
 * The kinds of packets: `does`, and where its chunk is said.
 * land: a chunk; light: a chunk's light (it may come before its chunk: 1.14 to 1.17); change: something of a chunk's
 * blocks; unload; centre: the player's chunk; all: everything held goes first (of several chunks at once); login,
 * configuration, respawn: the page leaves its world, and what is held of it is dropped (in a respawn, when it is another
 * world: the server sends the land again); batch: this server sends batches; bundle.
 */
const KINDS = {
  land: { does: 'land', at: place.xz }, light: { does: 'light', at: place.varints }, unload: { does: 'unload', at: place.zx }, unloadXZ: { does: 'unload', at: place.xz },
  block: { does: 'change', at: place.block }, oldBlock: { does: 'change', at: place.oldBlock }, section: { does: 'change', at: place.section }, chunk: { does: 'change', at: place.xz },
  centre: { does: 'centre', at: place.varints }, all: { does: 'all' }, login: { does: 'login' }, respawn: { does: 'respawn' }, configuration: { does: 'configuration' }, batch: { does: 'batch' }, bundle: { does: 'bundle' },
};

/** A VarInt at `at`: [value (signed, 32 bits), the place after it], or null when it is not whole. */
function varint(b, at) {
  let value = 0;
  for (let i = 0; i < 5; i++) {
    if (at + i >= b.length) return null;
    const byte = b[at + i]; value |= (byte & 127) << (7 * i);
    if (byte < 128) return [value, at + i + 1];
  }
  return [NaN, at + 5];
}

const START = 64 * 1024; // on its way at first: what follows a login, and some ten chunks
const NEAR = 9; // chunks never held on an arrival
const LEAST = 6 * 1024;
const MOST = 2 * 1024 * 1024;
const QUEUE_MS = 100; // how long the land may make an answer wait on a full link (a chunk more: they are sent whole)
const RATE_MS = 1500; // the link takes the best it did for that long: the land not sent says nothing of it
const PROBE_MS = 10000, EMPTY_MS = 400; // a link always full: every so often left to empty, that long at most, for the time of its bare round trip
const SILENCE_MS = 5000; // no receipt: a chunk now and then all the same

/**
 * `send(bytes)`: to the page. `read(bytes)`: from the server, in place of sending them. `told(text)`: the page's text
 * messages (true when it was one of these). `bytes`: what is held and waits for the link; none while a bundle is open:
 * nothing goes before its end, for which the server must be read on.
 */
export function landValve({ send, now = () => performance.now() }) {
  let state = 'login', table = null, threshold = -1, announced = -1, rest = null, bundle = false, centre = null, world = null;
  const held = new Map(), has = new Set(); // (the chunks held, and those the page has, by key)
  let bytes = 0;
  // the link
  let sent = 0, got = 0, window = START, starting = true, base = Infinity, baseNow = Infinity, baseAt = now(), bareAt = now(), emptying = 0, cutAt = -Infinity, heardAt = now(), size = 0; // (size: the last chunk sent's)
  const rates = []; // [when, bytes a ms the page received while its last bytes were on their way]
  let log = []; // what is on its way: [bytes sent with it, when, bytes received by then, when they were]

  const give = (data) => { const t = now(); if (sent === got) heardAt = t; sent += data.length; if (state !== 'off') log.push([sent, t, got, heardAt]); send(data); };
  const keyOf = ([x, z]) => (x + 2097152) * 4194304 + z + 2097152;
  const release = (key, chunk) => { held.delete(key); bytes -= chunk.bytes; size = chunk.bytes; if (chunk.whole) has.add(key); give(chunk.parts.length > 1 ? Buffer.concat(chunk.parts) : chunk.parts[0]); };
  const flush = () => { for (const [key, chunk] of held) release(key, chunk); };
  const off = () => { flush(); state = 'off'; log = []; has.clear(); };
  const hold = (key, at, frame, whole) => {
    let chunk = held.get(key);
    if (!chunk) held.set(key, chunk = { at, parts: [], bytes: 0, whole: false });
    chunk.parts.push(frame); chunk.bytes += frame.length; chunk.whole ||= whole; bytes += frame.length;
  };
  /** The next chunk to send: the nearest to the player's, else the first come. */
  const next = () => {
    let best = null, least = Infinity;
    for (const entry of held) {
      if (!centre) return entry;
      const d = (entry[1].at[0] - centre[0]) ** 2 + (entry[1].at[1] - centre[1]) ** 2;
      if (d < least) { least = d; best = entry; }
    }
    return best;
  };
  const pump = () => {
    if (bundle || !held.size) return;
    const t = now();
    if (sent - got <= Math.max(LEAST / 2, window / 4) || (emptying && t - emptying > EMPTY_MS)) { emptying = 0; bareAt = t; } else if (!emptying && t - bareAt > PROBE_MS) emptying = t;
    if (t - heardAt > SILENCE_MS) { heardAt = t - SILENCE_MS + 1000; release(...next()); }
    while (held.size && !emptying && sent - got < window) release(...next());
  };

  /** What a packet's first bytes are, its number read: { id, body }; null when it cannot be read. */
  const open = (frame, at, whole = false) => {
    let body = frame.subarray(at);
    if (threshold >= 0) {
      const size = varint(body, 0); if (!size) return null;
      body = body.subarray(size[1]);
      // (compressed: its first bytes are enough)
      if (size[0]) { try { body = zlib.inflateSync(whole || body.length <= 512 ? body : body.subarray(0, 512), { finishFlush: zlib.constants.Z_SYNC_FLUSH, chunkSize: 1024 }); } catch { return null; } }
    }
    const id = varint(body, 0);
    return id ? { id: id[0], body: body.subarray(id[1]) } : null;
  };
  /** A packet from the server: true when it is held (or gone), false when it goes now; what must go before it has gone (`before`). */
  const take = (frame, at, before) => {
    if (state === 'configuration' && frame.length > 8) return false; // (finish_configuration says nothing more)
    const p = open(frame, at, state === 'login');
    if (!p) { before(); off(); return false; }
    if (state === 'login') {
      if (p.id === 1) { before(); off(); } // (encrypted from here on)
      else if (p.id === 3) { announced = varint(p.body, 0)?.[0] ?? -1; if (table.options === null) threshold = announced; }
      // (its options, one byte, and the login's end's last one: 2, the compression)
      else if (table.options !== null && (p.id === table.options || p.id === 2) && p.body.at(-1) & 2) threshold = announced;
      if (p.id === 2) state = table.finish === null ? 'play' : 'configuration';
      return false;
    }
    if (state === 'configuration') { if (p.id === table.finish) state = 'play'; return false; }
    const kind = table.play[p.id]; if (!kind) return false;
    if (!kind.at) {
      if (kind.does === 'bundle') { bundle = !bundle; return false; }
      before();
      if (kind.does === 'batch') { off(); return false; }
      // (a world's kind and name begin a respawn, and are in the login as they are there: the same bytes, the same world — or, before
      // 1.20.2, one that may be: what is held then goes first)
      if (kind.does !== 'all' && !(kind.does === 'respawn' && world?.includes(p.body.subarray(0, 20)))) { held.clear(); bytes = 0; }
      flush(); if (kind.does === 'all') return false;
      has.clear(); centre = null; if (kind.does !== 'respawn') bundle = false; world = Buffer.from(open(frame, at, true)?.body ?? p.body);
      if (kind.does === 'configuration') state = 'configuration';
      return false;
    }
    let where; try { where = kind.at(p.body); } catch { before(); off(); return false; }
    if (kind.does === 'centre') { centre = where; return false; }
    const key = keyOf(where);
    if (kind.does === 'unload') {
      const chunk = held.get(key); if (!chunk) { has.delete(key); return false; }
      // (the page is told all the same: after a respawn in the same world it still has what it had before)
      held.delete(key); bytes -= chunk.bytes; return false;
    }
    if (kind.does === 'change' ? !held.has(key) : has.has(key)) return false;
    // (the first ones, those under the player's feet, go as they come: nothing is seen nor done before them)
    if (has.size < NEAR && !held.has(key)) { if (kind.does === 'land') has.add(key); return false; }
    hold(key, where, frame, kind.does === 'land'); return true;
  };

  const read = (data) => {
    if (!table) state = 'off'; // (told before the page's first byte, or never)
    if (state === 'off') { give(data); return; }
    const b = rest ? Buffer.concat([rest, data]) : data; rest = null;
    let from = 0, at = 0; // (what goes now is sent in one piece, up to the next chunk held)
    const before = () => { if (at > from) give(b.subarray(from, at)); from = at; };
    while (state !== 'off') {
      const size = varint(b, at); if (!size) break;
      if (!(size[0] >= 0 && size[0] < 2 ** 21)) { before(); off(); break; }
      const end = size[1] + size[0]; if (end > b.length) break;
      if (take(b.subarray(at, end), size[1] - at, before)) { before(); from = end; }
      at = end;
    }
    if (state === 'off') { if (b.length > from) give(b.subarray(from)); return; }
    before(); if (at < b.length) rest = b.subarray(at);
    pump();
  };

  /** A receipt: how long the page's last bytes waited on the way, and so what the link takes. */
  const received = (total, ago) => {
    if (!(total > got && total <= sent)) return;
    const t = now(), full = sent - got >= window * 0.7, news = total - got;
    let last = null; while (log.length && log[0][0] <= total) last = log.shift();
    if (!last || last[0] < total) last = log[0]; // (part of a message)
    got = total; heardAt = t;
    const took = Math.max(1, t - last[1] - ago);
    if (t - baseAt > 60000) { base = baseNow; baseNow = Infinity; baseAt = t; }
    base = Math.min(base, took); baseNow = Math.min(baseNow, took);
    // (what the link takes: the best of the last while, first in the list — one less than a later one is never the best again)
    const did = (total - last[2]) / Math.max(1, t - last[3]); while (rates.length && rates.at(-1)[1] <= did) rates.pop();
    rates.push([t, did]); while (rates[0][0] < t - RATE_MS) rates.shift();
    // (a chunk goes whole: its own passage is no queue — counted as one, the land of heavy chunks was cut for less than the link takes)
    const rate = rates[0][1], wait = Math.max(0, took - base - size / rate);
    if (wait > QUEUE_MS * 1.5) {
      // (once a round trip: what it carries for that long, and the wait allowed; never less than a quarter at once — a page
      // that stood still is not a slow link)
      if (t > cutAt) {
        window = Math.max(LEAST, window / 4, Math.min(window, rate * (base + QUEUE_MS))); cutAt = t + took; starting = false;
      }
    } else if (full) window = Math.max(LEAST, Math.min(MOST, window + news * (starting ? 1 : 0.5) * (1 - wait / QUEUE_MS)));
    // (late by a little, less; but never nothing: nothing would go, and no receipt come)
  };
  const told = (text) => {
    if (text.startsWith('got:')) {
      const [, total, ago] = text.split(':').map(Number);
      if (state !== 'off') { received(total, Math.min(1000, Math.max(0, ago || 0))); pump(); }
      return true;
    }
    if (!text.startsWith('land:')) return false;
    try {
      const { finish = null, options = null, play } = JSON.parse(text.slice(5)), byId = [];
      if (![finish, options].every((id) => id === null || Number.isInteger(id))) return true;
      for (const [id, kind] of Object.entries(play)) if (/^\d{1,3}$/.test(id) && Object.hasOwn(KINDS, kind)) byId[id] = KINDS[kind];
      if (state === 'login' && !table) table = { finish, options, play: byId };
    } catch { /* not a table: as without one */ }
    return true;
  };
  return { read, told, get bytes() { return bundle ? 0 : bytes; }, get state() { return state; } };
}
