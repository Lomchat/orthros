// Open to LAN for the Minecraft ports (docs/browser-ports.md, "Minecraft ports", "Open to LAN"): the game's pause-menu
// button, through Orthros instead of a local network. A player opens the world they play to the other players of the
// version — this site's players who may play it (D170 libraries): the version's "local network" —, who see it in their
// multiplayer list (GET /api/minecraft/<manifest>/lan: the game's "Scanning for games on your local network") or join
// it with its code (Direct Connection), through the gateway (minecraft.js), as any server. Two kinds of world:
// - a private world (minecraft-worlds.js: Mojang's own server on 127.0.0.1): POST /api/minecraft/<manifest>/lan
//   { world, gameMode, commands } — its manager (tools/minecraft/worlds.mjs) lets the guests in (their names on its
//   whitelist), gives them the chosen game mode at each join and, with commands, makes every player an operator, as the
//   game's integrated server does; the gateway connects a guest to the world's port;
// - a world of the browser's own single player (the client's Space Squid): its page holds a WebSocket to
//   /api/minecraft/<manifest>/lan/host, and each guest's connection is a channel of it (binary messages: a 4-byte
//   channel id, big-endian, then the game's bytes; text: { type: 'hello', code } once open, { type: 'open', id, name }
//   and { type: 'close', id } either way), within limits: one world a host, `maxGuests` connections a world, `rate`
//   bytes a second a world (bursts of 4 s), a host that stops answering pings closed.
// Nothing goes to another site: no WebRTC, no STUN, no outside relay (the client's own sharing used its authors').
// A world's address: `lan-<code>.<manifest>:443`, or its code alone; the world is closed when its host leaves it.
import crypto from 'node:crypto';
import net from 'node:net';
import { Duplex } from 'node:stream';
import { sameOrigin } from '../request-origin.js';
import { ownersOf } from './minecraft.js';
import { WORLD_ID } from './minecraft-worlds.js';

/** A world's code: 6 letters and digits, none that reads as another (0/o, 1/i/l). */
const CODE_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789';
export const LAN_CODE = /^[a-hj-km-np-z2-9]{6}$/;
/** The game modes the game's Open to LAN offers, in its order. */
export const LAN_GAME_MODES = ['survival', 'spectator', 'creative', 'adventure'];
const CLIENT_VERSION = /^\d{1,2}\.\d{1,2}(\.\d{1,2})?$/;
/** Plain text a player gave: trimmed, without control characters, at most `max` characters, or null. */
const text = (v, max) => (typeof v === 'string' && !/\p{C}/u.test(v) && v.trim().length <= max ? v.trim() : null);

/** The code an address names — `lan-<code>.<manifest>` or the code alone, a port or not, any case —, and its manifest (or null), else null. */
export function lanAddress(host) {
  const m = /^(?:lan-([a-z0-9]{6})\.([a-z0-9][a-z0-9._-]*?)|([a-z0-9]{6}))(?::\d{1,5})?$/.exec(typeof host === 'string' ? host.trim().toLowerCase() : '');
  const code = m?.[1] ?? m?.[3];
  return code && LAN_CODE.test(code) ? { code, version: m[2] ?? null } : null;
}

/**
 * The LAN worlds of the Minecraft versions: `handle(req, res, url)` (the HTTP routes, false for other paths),
 * `upgrade(req, socket, url)` (the browser host's channel, false for other paths), and for the gateway `at(host)` (the open
 * world an address names, or null), `mayJoin(req, room)` and `dial(room, name, localAddress)` (a promise of the guest's
 * connection: a socket to the private world's port, or a channel of the browser host's; rejected with the reason the
 * client is told: 'closed', 'full', 'host' — the name of the world's own player).
 * `identify(req)`: the named account that asks, `player(req)` a guest one too. `allowed(req, version)`: the player may play the version (D170 libraries). `worlds`: minecraftWorlds' world(),
 * publish() and admit() (the private worlds' manager).
 */
export function minecraftLan({ getManifest, accept, registry, identify = () => undefined, player = identify, allowed = () => true, worlds = null,
  maxRooms = 64, maxGuests = 8, rate = 4 * 1024 * 1024, pingMs = 30000, now = () => Date.now(), log = () => {} }) {
  /** @type {Map<string, any>} the open worlds by code */
  const rooms = new Map();
  const mcOf = (version) => { const man = getManifest(version); return man?.runtime === 'minecraft' ? man.minecraft : null; };
  const newCode = () => { let c; do c = Array.from(crypto.randomBytes(6), (b) => CODE_CHARS[b % CODE_CHARS.length]).join(''); while (rooms.has(c)); return c; };
  // (whose names and rooms: the account, a guest's too)
  const ownerOf = (req) => { const who = ownersOf(req, player(req)); return { who, owner: who.account ?? who.guest }; };
  const close = (room, why) => {
    if (rooms.get(room.code) !== room) return;
    rooms.delete(room.code);
    clearInterval(room.pinger);
    for (const link of room.conns?.values() ?? []) link.destroy();
    room.peer?.close();
    log(`minecraft ${room.version}: LAN world ${room.code} of ${room.host} closed (${why})`);
  };
  /** A private world's room still open: its world running and published, asked of the manager (5 s at most old). */
  const alive = async (room) => {
    if (room.kind !== 'world') return !!room.peer && !room.peer.closed;
    if (room.checked && now() - room.checked.at < 5000) return room.checked.ok;
    const w = await worlds?.world(room.version, room.world, room.owner).catch(() => null);
    const ok = w?.state === 'running' && !!w.lan;
    room.checked = { at: now(), ok };
    if (!ok) close(room, 'its world stopped');
    return ok;
  };
  const view = (room, who) => ({ code: room.code.toUpperCase(), address: `lan-${room.code}.${room.version}:443`, motd: room.motd, host: room.host, version: room.clientVersion, own: room.owner === who.account || room.owner === who.guest });

  /** The bytes a world may send now: the wait in ms before more (its bucket: `rate` a second, 4 s of it at once). */
  const spend = (room, n) => {
    const t = now(), b = room.bucket;
    b.tokens = Math.min(rate * 4, b.tokens + ((t - b.at) * rate) / 1000); b.at = t;
    b.tokens -= n;
    return b.tokens < 0 ? Math.ceil((-b.tokens / rate) * 1000) : 0;
  };

  const handle = (req, res, url) => {
    const m = /^\/api\/minecraft\/([^/]+)\/lan$/.exec(url.pathname);
    if (!m) return false;
    const send = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
    const version = decodeURIComponent(m[1]), mc = mcOf(version);
    if (!mc) { send(404, { error: 'none' }); return true; }
    const user = identify(req), { who, owner } = ownerOf(req);
    if (!allowed(req, version) || (mc.guests === false && !user)) { send(403, { error: 'library' }); return true; }
    if (req.method === 'GET') {
      const list = [...rooms.values()].filter((r) => r.version === version);
      Promise.all(list.map(alive)).then((ok) => send(200, { worlds: list.filter((_, i) => ok[i]).map((r) => view(r, who)) }));
      return true;
    }
    if (req.method !== 'POST') { send(405, { error: 'method' }); return true; }
    if (!sameOrigin(req)) { send(403, { error: 'forbidden' }); return true; }
    // (a private world: a signed-in player's, on Orthros' server)
    if (!user || !worlds || !mc.worlds) { send(401, { error: 'signin' }); return true; }
    let body = '';
    req.on('data', (d) => { body += d; if (body.length > 512) req.destroy(); });
    req.on('end', async () => {
      let b; try { b = JSON.parse(body || '{}'); } catch { send(400, { error: 'json' }); return; }
      const id = b?.world, gameMode = b?.gameMode ?? 'survival', commands = b?.commands ?? false;
      if (typeof id !== 'string' || !WORLD_ID.test(id) || !LAN_GAME_MODES.includes(gameMode) || typeof commands !== 'boolean') { send(400, { error: 'request' }); return; }
      const mine = [...rooms.values()].find((r) => r.kind === 'world' && r.world === id && r.owner === owner);
      // (open already: the game says on which port — here, which code)
      if (mine && await alive(mine)) { send(200, { ...view(mine, who), already: true }); return; }
      const names = registry.mine(version, who);
      if (!names.length) { send(409, { error: 'name' }); return; }
      if (rooms.size >= maxRooms) { send(503, { error: 'full' }); return; }
      // (its host is who plays in it: the name its server was started for, one of this player's still — not a guest
      // account's of before it was named, nor a name given up since: the world played again takes the new one first)
      let status, out, host;
      try {
        host = (await worlds.world(version, id, owner))?.player ?? names[0];
        if (!names.includes(host)) { send(409, { error: 'renamed' }); return; }
        [status, out] = await worlds.publish(version, id, owner, { gameMode, commands });
      } catch { send(503, { error: 'offline' }); return; }
      if (status !== 200 || !out?.world) { send(status === 200 ? 502 : status, out ?? { error: 'offline' }); return; }
      for (const r of rooms.values()) if (r.owner === owner) close(r, 'its host opened another world');
      // (its guests join with the version of the server that runs it, as its manager says — the manifest's only from a
      // manager that does not say)
      const clientVersion = CLIENT_VERSION.test(out.world.clientVersion ?? '') ? out.world.clientVersion : mc.worlds.clientVersion;
      const room = { code: newCode(), version, kind: 'world', world: id, owner, host, motd: `${host} - ${out.world.name}`, clientVersion, gameMode, commands, at: now(), checked: { at: now(), ok: true } };
      rooms.set(room.code, room);
      log(`minecraft ${version}: LAN world ${room.code} opened by ${host} (private world ${id}, ${gameMode}${commands ? ', commands' : ''})`);
      send(200, view(room, who));
    });
    return true;
  };

  /** The browser host's channel: its world open while it lasts. */
  const upgrade = (req, socket, url) => {
    const m = /^\/api\/minecraft\/([^/]+)\/lan\/host$/.exec(url.pathname);
    if (!m) return false;
    const version = decodeURIComponent(m[1]), mc = mcOf(version), user = identify(req), { who, owner } = ownerOf(req);
    const q = url.searchParams, host = mc ? registry.mine(version, who)[0] : null;
    const clientVersion = q.get('version') ?? '', world = text(q.get('world') ?? '', 64) || 'world', gameMode = q.get('gameMode') ?? 'survival';
    let refused = !mc ? 'none' : !sameOrigin(req) ? 'forbidden' : !allowed(req, version) || (mc.guests === false && !user) ? 'library'
      : !owner || !host ? 'name' : !CLIENT_VERSION.test(clientVersion) || !LAN_GAME_MODES.includes(gameMode) ? 'request' : null;
    // (a host opens one world: a page reloaded closes the one it had)
    if (!refused) for (const r of rooms.values()) if (r.owner === owner) close(r, 'its host opened another world');
    if (!refused && rooms.size >= maxRooms) refused = 'full';
    if (refused) {
      if (refused === 'forbidden' || refused === 'none') { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n', () => socket.destroy()); return true; }
      const ws = accept(req, socket, () => {}, () => {}, log, { maxMessage: 256 });
      ws?.send(JSON.stringify({ type: 'refused', reason: refused })); ws?.close();
      return true;
    }
    const room = { code: newCode(), version, kind: 'browser', owner, host, motd: `${host} - ${world}`, clientVersion, gameMode, commands: q.get('commands') === '1',
      at: now(), conns: new Map(), serial: 0, peer: null, bucket: { tokens: rate * 4, at: now() }, pong: now() };
    room.peer = accept(req, socket, (msg, isText) => {
      if (isText) {
        let c; try { c = JSON.parse(String(msg)); } catch { return; }
        if (c?.type === 'close') room.conns.get(c.id)?.end();
        return;
      }
      if (msg.length < 4) return;
      const link = room.conns.get(msg.readUInt32BE(0)); if (!link) return;
      const data = msg.subarray(4), wait = spend(room, data.length);
      link.push(data);
      // (more than the guest takes in: its connection dropped; more than the rate: the host's channel waits)
      if (link.readableLength > 8 * 1024 * 1024) link.destroy();
      if (wait && !socket.isPaused()) { socket.pause(); setTimeout(() => socket.resume(), wait); }
    }, () => close(room, room.peer?.why ?? 'its channel closed'), log, { maxMessage: 1024 * 1024 + 4, onPong: () => { room.pong = now(); } });
    if (!room.peer) return true;
    rooms.set(room.code, room);
    room.pinger = setInterval(() => { if (now() - room.pong > pingMs * 3) close(room, 'its host stopped answering'); else room.peer.ping(); }, pingMs);
    room.pinger.unref?.();
    room.peer.send(JSON.stringify({ type: 'hello', code: room.code.toUpperCase(), address: `lan-${room.code}.${version}:443` }));
    log(`minecraft ${version}: LAN world ${room.code} opened by ${host} (this browser's world, ${clientVersion}, ${room.gameMode}${room.commands ? ', commands' : ''})`);
    return true;
  };

  /** A guest's connection to a browser host: one channel of its WebSocket, as a socket (the gateway's side). */
  class Channel extends Duplex {
    constructor(room, id) { super({ allowHalfOpen: false }); this.room = room; this.id = id; this.idle = null; }
    _read() {}
    _write(chunk, encoding, done) {
      const { room } = this;
      if (!rooms.has(room.code)) { done(new Error('closed')); return; }
      this.touch();
      room.peer.send(Buffer.concat([Buffer.from([this.id >>> 24, (this.id >>> 16) & 255, (this.id >>> 8) & 255, this.id & 255]), chunk]));
      // (the host's page reading slower than the guest sends: dropped rather than kept in memory)
      if (room.peer.socket.writableLength > 8 * 1024 * 1024) { done(new Error('host too slow')); return; }
      const wait = spend(room, chunk.length);
      if (wait) setTimeout(done, wait); else done();
    }
    push(data) { if (data !== null) this.touch(); return super.push(data); }
    end(...a) { this.remote = true; return super.end(...a); }
    _final(done) { this.push(null); done(); }
    _destroy(err, done) {
      clearTimeout(this.idle);
      if (this.room.conns.get(this.id) === this) {
        this.room.conns.delete(this.id);
        if (!this.remote) this.room.peer?.send(JSON.stringify({ type: 'close', id: this.id }));
      }
      done(err);
    }
    setNoDelay() { return this; }
    /** As a socket's: `onIdle` after `ms` without bytes either way. */
    setTimeout(ms, onIdle) { this.idleMs = ms; if (onIdle) this.once('timeout', onIdle); this.touch(); return this; }
    touch() { if (!this.idleMs) return; clearTimeout(this.idle); this.idle = setTimeout(() => this.emit('timeout'), this.idleMs); this.idle.unref?.(); }
  }

  return {
    rooms, handle, upgrade,
    /** The open world `host` (an address the client joins) names, or null. */
    at(host) {
      const a = lanAddress(host), room = a ? rooms.get(a.code) : null;
      return room && (!a.version || a.version === room.version) ? room : null;
    },
    /** The room of a code, while it is open. */
    room: (code) => rooms.get(code) ?? null,
    /** `req` may join `room`: a player of its version (its library), signed in where the version wants it. */
    mayJoin(req, room) { const mc = mcOf(room.version); return !!mc && allowed(req, room.version) && !(mc.guests === false && !identify(req)); },
    mcOf,
    /** A guest's connection to `room` as `name` (null: the game's status request, no player), from `localAddress`. */
    async dial(room, name, localAddress) {
      if (!await alive(room)) throw new Error('closed');
      if (room.kind === 'world') {
        const { port, error } = await worlds.admit(room.version, room.world, room.owner, name).catch(() => ({ error: 'closed' }));
        if (error === 'host') throw new Error('host');
        // (not let in: its world stopped or no longer open — asked again now, the room closed then; never "full": the
        // world's own server tells a guest that, in its words)
        if (!port) { room.checked = null; await alive(room); throw new Error('closed'); }
        return net.connect({ host: '127.0.0.1', port, localAddress });
      }
      if (room.conns.size >= maxGuests) throw new Error('full');
      const id = ++room.serial >>> 0, link = new Channel(room, id);
      room.conns.set(id, link);
      room.peer.send(JSON.stringify({ type: 'open', id, name }));
      return link;
    },
  };
}
