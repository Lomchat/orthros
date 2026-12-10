// Minecraft browser ports (docs/browser-ports.md, "Minecraft ports"): a game version whose manifest says
// "runtime": "minecraft" is a Minecraft: Java Edition server that players join from their browser. Its page
// (src/ports/minecraft/) shows, under the frame every Orthros game has, a pinned third-party web client of the game's
// network protocol (minecraft-web-client, written in TypeScript — no game code), installed outside Git in
// data/engines/<release>/app/, in a frame. The player chooses a name there; the client joins the version's server
// through this server, its proxy (`minecraftGateway`, the client's proxy protocol on /api/vm/net): one WebSocket per
// player carrying the protocol's bytes, relayed to the server on 127.0.0.1:<minecraft.server.port> — never another
// destination — from a loopback address of its own. (The client's own direct WebSocket transport is not used: in its
// v3.3.0 it starts the login twice on that path, which a real server refuses.)
// The server runs in offline mode (no account of the game's publisher): a name is anyone's to type, so this server
// keeps who chose which (`nameRegistry`) and reads the name the client logs in with before anything reaches the game's
// server: a name chosen by someone else is refused there. Nothing here names a server: engine release, port, the
// client's versions and the reserved names come from the manifest.
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { engineFile, clientAddress } from './goldsrc.js';
import { sameOrigin } from '../request-origin.js';

const ID = /^[a-z0-9][a-z0-9._-]*$/;
const VERSION = /^\d{1,2}\.\d{1,2}(\.\d{1,2})?$/;
/** A player's name as the game takes it in offline mode: 3 to 16 letters, digits and underscores. */
export const NAME = /^[A-Za-z0-9_]{3,16}$/;
const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

/** What is wrong with a version's `minecraft` entry, or null. */
export function minecraftProblem(m) {
  if (!isObject(m)) return 'minecraft obligatoire pour le runtime minecraft';
  if (!ID.test(m.engine ?? '')) return 'minecraft.engine doit nommer une release de data/engines/';
  const port = m.server?.port;
  if (!isObject(m.server) || !Number.isInteger(port) || port < 1024 || port > 65535) return 'minecraft.server.port : le port du serveur sur 127.0.0.1 (1024-65535)';
  if (!Array.isArray(m.clientVersions) || !m.clientVersions.length || m.clientVersions.length > 12 || !m.clientVersions.every((v) => typeof v === 'string' && VERSION.test(v)) || new Set(m.clientVersions).size !== m.clientVersions.length)
    return 'minecraft.clientVersions : 1 à 12 versions du client (« 26.1 », « 1.21.4 »…), distinctes, la première par défaut';
  if (m.reserved !== undefined && (!Array.isArray(m.reserved) || m.reserved.length > 64 || !m.reserved.every((n) => typeof n === 'string' && NAME.test(n))))
    return 'minecraft.reserved : des noms de joueurs (3 à 16 lettres, chiffres ou _), 64 au plus';
  if (m.guests !== undefined && typeof m.guests !== 'boolean') return 'minecraft.guests doit être un booléen';
  return null;
}

/** The modes a version offers: one, its server. */
export const minecraftModes = () => ['multiplayer'];

/** The engine release the version names is installed: its release.json and the client's page. */
export const minecraftInstalled = (manifest, enginesDir) => ['release.json', 'app/index.html'].every((f) => engineFile(enginesDir, manifest.minecraft?.engine, f));

/**
 * The client's own settings (its config.json), from the manifest: no public proxies, servers or relays of its authors'
 * — the version's server only, joined by the page's address —, automatic connection allowed (the page's parameters),
 * no players' skins looked up on another site (a setting the client applies from its config only when forced).
 */
export function clientConfig(manifest, shipped = {}) {
  return {
    version: 1, defaultProxy: '', defaultProxies: [], promoteServers: [], mapsProvider: '', skinTexturesProxy: '',
    allowAutoConnect: true, pauseLinks: [], rightSideText: manifest.name ?? '', splashText: manifest.version ?? '', splashTextFallback: '',
    defaultUsername: '', mobileButtons: shipped.mobileButtons ?? [],
    defaultSettings: { loadPlayerSkins: false }, forceSettings: { loadPlayerSkins: true },
  };
}

/**
 * The client's page as players get it: without the scripts it loads from other sites (its authors' audience
 * statistics): the client needs nothing but this server.
 */
export const clientPage = (html) => html.replace(/<script\b[^>]*\bsrc=["']https?:\/\/[^"']*["'][^>]*>\s*<\/script>/gi, '');

// ---------------------------------------------------------------- the players' names
/** Two names that are the game's same player (the server tells them apart without case). */
const nameKey = (name) => String(name).toLowerCase();
const GUEST_COOKIE = 'orthros_mc';
const guestToken = (req) => {
  const raw = req.headers.cookie?.split(';').map((x) => x.trim()).find((x) => x.startsWith(`${GUEST_COOKIE}=`));
  const token = raw?.slice(GUEST_COOKIE.length + 1) ?? '';
  return /^[a-f0-9]{64}$/.test(token) ? token : null;
};
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

/**
 * Who asks, as the names are kept: the signed-in Orthros account (`u:<id>`) and this browser's guest key
 * (`g:<hash of its cookie>`), each when there is one. `user`: identify(req) — the account, null when none.
 */
export function ownersOf(req, user) {
  const token = guestToken(req);
  return { account: user ? `u:${user.id}` : null, guest: token ? `g:${sha256(token).slice(0, 32)}` : null, username: user?.username ?? null };
}

/**
 * The names players chose, per version: { <manifest>: { <name without case>: { name, owner, at } } }, kept in `file`
 * (none: in memory only). A name is its first chooser's; a reserved one (minecraft.reserved: the server's operators,
 * say) only the Orthros account of the same name's. A player keeps every name they chose (their worlds' progress is
 * the name's), 3 at most per version.
 */
export function nameRegistry(file = null, { now = () => Date.now() } = {}) {
  let names = {};
  try { if (file) names = JSON.parse(fs.readFileSync(file, 'utf8')).names ?? {}; } catch { /* none yet */ }
  const save = () => {
    if (!file) return;
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, names })); fs.renameSync(tmp, file);
  };
  const of = (version) => (names[version] ??= {});
  /** The names `who` owns in a version, as chosen. */
  const mine = (version, who) => Object.values(names[version] ?? {}).filter((r) => r.owner === who.account || r.owner === who.guest).map((r) => r.name);
  /** The record of a name, or null. */
  const get = (version, name) => names[version]?.[nameKey(name)] ?? null;
  /** `who` may log in as `name`: theirs, exactly as chosen. */
  const owns = (version, name, who) => { const r = get(version, name); return !!r && r.name === name && [who.account, who.guest].includes(r.owner) && r.owner !== null; };
  /**
   * `who` takes `name` in a version: { name } (theirs now — a guest's name moves to their account once signed in), or
   * { error }: 'name' (not a name the game takes), 'taken', 'reserved', 'many' (3 already), 'guest' (no key to keep it by).
   */
  const claim = (version, name, who, { reserved = [] } = {}) => {
    if (typeof name !== 'string' || !NAME.test(name)) return { error: 'name' };
    const owner = who.account ?? who.guest;
    if (!owner) return { error: 'guest' };
    const table = of(version), key = nameKey(name), r = table[key];
    if (r && r.owner !== who.account && r.owner !== who.guest) return { error: 'taken' };
    if (!r && reserved.some((n) => nameKey(n) === key) && nameKey(who.username ?? '') !== key) return { error: 'reserved' };
    if (!r && mine(version, who).length >= 3) return { error: 'many' };
    if (Object.keys(table).length >= 20000) return { error: 'many' };
    table[key] = { name, owner, at: r?.at ?? now() };
    save();
    return { name };
  };
  return { claim, owns, mine, get };
}

// ---------------------------------------------------------------- the game's protocol, as far as the gateway reads it
/** A VarInt at `at`: [value, bytes], or null when the buffer ends first (or it is longer than 5 bytes: [NaN, 0]). */
export function readVarInt(buf, at = 0) {
  let value = 0;
  for (let i = 0; i < 5; i++) {
    if (at + i >= buf.length) return null;
    const b = buf[at + i];
    value |= (b & 0x7f) << (7 * i);
    if (!(b & 0x80)) return [value, i + 1];
  }
  return [NaN, 0];
}
export function varInt(value) {
  const out = []; let v = value >>> 0;
  do { let b = v & 0x7f; v >>>= 7; if (v) b |= 0x80; out.push(b); } while (v);
  return Buffer.from(out);
}
const string = (text) => { const b = Buffer.from(text, 'utf8'); return Buffer.concat([varInt(b.length), b]); };
/** A packet as the game frames it before compression: its length, its id, its fields. */
export const packet = (id, ...fields) => { const body = Buffer.concat([varInt(id), ...fields]); return Buffer.concat([varInt(body.length), body]); };

/**
 * The first packets of a connection, read from the bytes the client sent so far: { state: 1 (status) | 2 (login) |
 * 3 (transfer), name (login: the name it logs in with), bytes (what was read) }, null while incomplete, { error } when
 * they are not the game's opening (a handshake, then for a login the login start).
 */
export function openingOf(buf) {
  const frame = (at) => {
    const len = readVarInt(buf, at); if (!len) return null;
    if (!(len[0] > 0 && len[0] <= 1024)) return { error: 'frame' };
    const start = at + len[1], end = start + len[0];
    if (end > buf.length) return null;
    const id = readVarInt(buf, start); if (!id || id[1] === 0 || id[0] !== 0) return { error: 'packet' };
    return { body: buf.subarray(start + id[1], end), end };
  };
  const readString = (body, at, max) => {
    const len = readVarInt(body, at); if (!len || !(len[0] >= 0 && len[0] <= max * 4) || at + len[1] + len[0] > body.length) return null;
    return [body.subarray(at + len[1], at + len[1] + len[0]).toString('utf8'), len[1] + len[0]];
  };
  // (an old client's ping, before the handshake existed: not a connection this server's clients make)
  if (buf[0] === 0xfe) return { error: 'legacy' };
  const hs = frame(0); if (!hs || hs.error) return hs;
  // (handshake: protocol version, server address, port, next state)
  let o = 0; const protocol = readVarInt(hs.body, o); if (!protocol || !protocol[1]) return { error: 'handshake' }; o += protocol[1];
  const host = readString(hs.body, o, 255); if (!host) return { error: 'handshake' }; o += host[1];
  if (o + 2 > hs.body.length) return { error: 'handshake' }; o += 2;
  const state = readVarInt(hs.body, o); if (!state || ![1, 2, 3].includes(state[0])) return { error: 'handshake' };
  if (state[0] !== 2) return { state: state[0], bytes: hs.end };
  const login = frame(hs.end); if (!login || login.error) return login;
  const name = readString(login.body, 0, 16); if (!name) return { error: 'login' };
  return { state: 2, name: name[0], bytes: login.end };
}

/** The login's refusal the client shows: the game's disconnect packet of the login state, its reason in JSON text. */
export const loginRefusal = (text) => packet(0x00, string(JSON.stringify({ text })));

/**
 * The server's state as its status answer says: { online, version, players: { online, max, names } }, asked on
 * 127.0.0.1:<port> (2 s at most).
 */
export function serverStatus(port, { host = '127.0.0.1', timeout = 2000 } = {}) {
  return new Promise((resolve) => {
    const tcp = net.connect({ host, port }); let buf = Buffer.alloc(0), done = false;
    const end = (out) => { if (done) return; done = true; tcp.destroy(); resolve(out); };
    tcp.setTimeout(timeout, () => end({ online: false }));
    tcp.on('error', () => end({ online: false }));
    tcp.on('connect', () => tcp.write(Buffer.concat([packet(0x00, varInt(-1), string(host), Buffer.from([port >> 8, port & 255]), varInt(1)), packet(0x00)])));
    tcp.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      const len = readVarInt(buf); if (!len || buf.length < len[1] + len[0]) return;
      try {
        const body = buf.subarray(len[1], len[1] + len[0]), id = readVarInt(body), slen = readVarInt(body, id[1]);
        const s = JSON.parse(body.subarray(id[1] + slen[1], id[1] + slen[1] + slen[0]).toString('utf8'));
        end({ online: true, version: String(s.version?.name ?? ''), players: { online: Number(s.players?.online) || 0, max: Number(s.players?.max) || 0, names: (s.players?.sample ?? []).map((p) => String(p.name ?? '')).filter(Boolean).slice(0, 20) } });
      } catch { end({ online: false }); }
    });
  });
}

// ---------------------------------------------------------------- the page's routes
/**
 * /api/minecraft/<manifest>/…: `status` (GET: the server's state, a few seconds old at most), `name` (GET: the names
 * this player chose; POST { name }: one taken — the page's origin only; a guest gets this browser's key as a cookie).
 * A version with `guests: false` is for signed-in players only. `handle(req, res, url)` answers or returns false.
 */
export function minecraftApi({ getManifest, registry, identify = () => undefined, status = serverStatus, now = () => Date.now() }) {
  const cache = new Map(), recent = new Map();
  const handle = (req, res, url) => {
    const m = /^\/api\/minecraft\/([^/]+)\/(status|name)$/.exec(url.pathname);
    if (!m) return false;
    const send = (code, body, extra = {}) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra }); res.end(JSON.stringify(body)); };
    const version = decodeURIComponent(m[1]), man = getManifest(version), mc = man?.runtime === 'minecraft' ? man.minecraft : null;
    if (!mc) { send(404, { error: 'none' }); return true; }
    if (m[2] === 'status') {
      const c = cache.get(version), t = now();
      if (c && t - c.at < 5000) { c.answer.then((s) => send(200, s)); return true; }
      const answer = status(mc.server.port); cache.set(version, { at: t, answer });
      answer.then((s) => send(200, s));
      return true;
    }
    const user = identify(req), who = ownersOf(req, user);
    if (req.method === 'GET') { send(200, { names: registry.mine(version, who), account: user ? user.username : null, guests: mc.guests !== false }); return true; }
    if (req.method !== 'POST') { send(405, { error: 'method' }); return true; }
    if (!sameOrigin(req)) { send(403, { error: 'forbidden' }); return true; }
    if (mc.guests === false && !user) { send(401, { error: 'signin' }); return true; }
    // (20 names asked a minute per address)
    const from = clientAddress(req), t = now(), list = (recent.get(from) ?? []).filter((at) => t - at < 60000);
    if (list.length >= 20) { send(429, { error: 'wait' }); return true; }
    list.push(t); recent.set(from, list); if (recent.size > 5000) recent.delete(recent.keys().next().value);
    let body = '';
    req.on('data', (d) => { body += d; if (body.length > 512) req.destroy(); });
    req.on('end', () => {
      let name; try { name = JSON.parse(body)?.name; } catch { send(400, { error: 'json' }); return; }
      // (a guest without this browser's key yet: one given, kept a year — sent to /api/minecraft and to the gateway's
      // /api/vm/net alike)
      const extra = {};
      if (!user && !who.guest) {
        const token = crypto.randomBytes(32).toString('hex'), secure = req.headers.origin?.startsWith('https:') || req.headers['x-forwarded-proto'] === 'https';
        who.guest = ownersOf({ headers: { cookie: `${GUEST_COOKIE}=${token}` } }, null).guest;
        extra['Set-Cookie'] = `${GUEST_COOKIE}=${token}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=31536000${secure ? '; Secure' : ''}`;
      }
      const out = registry.claim(version, name, who, { reserved: mc.reserved ?? [] });
      send(out.error ? (out.error === 'name' ? 400 : 409) : 200, out, extra);
    });
    return true;
  };
  return { handle };
}

/** Where the client's network goes (its fixed proxy path: the client asks there for a connection, then streams it). */
export const PROXY_PATH = '/api/vm/net';

/**
 * The game's connections, as the web client makes them through a proxy of its own protocol: POST
 * /api/vm/net/connect { host: <manifest>, port } gives a token (the version's server only: a host that names no Minecraft
 * version is refused — this server is nobody's proxy), then a WebSocket on /api/vm/net/socket?token=<token> becomes a
 * TCP connection to the version's server on 127.0.0.1:<minecraft.server.port> — never another destination —, from a
 * loopback address of its own (127.65.0.0/16: the server limits connections per address). The client's opening is read
 * first: a status request passes; a login passes only with a name this player chose (nameRegistry), else the client is
 * told why and nothing reaches the server. Same-origin pages only, at most `maxClients` at once, a token used within
 * 30 seconds or never. `http(req, res, url)` answers the HTTP side, `handle(req, socket, url)` the WebSocket's (each false
 * for other paths); `accept(req, socket, onMessage, onClose, log, options)` completes a WebSocket handshake and returns a
 * peer (lan.js).
 */
export function minecraftGateway({ getManifest, accept, registry, identify = () => undefined, maxClients = 64, log = () => {}, messages = {}, now = () => Date.now() }) {
  const clients = new Set(), tokens = new Map();
  let serial = 0;
  // (what the client shows when it is refused, in the page's language)
  const SAY = {
    en: { taken: 'This name is not yours: choose your name on the Orthros page.', offline: 'The server is not running right now: try again in a moment.' },
    fr: { taken: 'Ce pseudo n’est pas le tien : choisis ton pseudo sur la page d’Orthros.', offline: 'Le serveur ne tourne pas en ce moment : réessaie dans un instant.' },
  };
  const versionOf = (name) => { const man = typeof name === 'string' ? getManifest(name) : null; return man?.runtime === 'minecraft' ? man.minecraft : null; };
  const forbidden = (socket) => { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n', () => socket.destroy()); return true; };

  const http = (req, res, url) => {
    if (url.pathname !== `${PROXY_PATH}/connect`) return false;
    const send = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
    if (req.method === 'GET') { send(200, { code: 200, description: 'Orthros: its Minecraft versions\' servers', time: now() }); return true; }
    if (req.method !== 'POST' || !sameOrigin(req)) { send(403, { code: 403, error: 'You are not allowed to connect to this server' }); return true; }
    let body = '';
    req.on('data', (d) => { body += d; if (body.length > 2048) req.destroy(); });
    req.on('end', () => {
      let host; try { host = JSON.parse(body)?.host; } catch { send(400, { code: 400, error: 'No host and port specified' }); return; }
      const mc = versionOf(host);
      if (!mc) { send(403, { code: 403, error: 'Destination not allowed' }); return; }
      if (mc.guests === false && !identify(req)) { send(403, { code: 403, error: 'You are not allowed to connect to this server' }); return; }
      const t = now(); for (const [k, v] of tokens) if (t - v.at > 30000) tokens.delete(k);
      if (tokens.size >= 256) { send(503, { code: 503, error: 'Too many connections' }); return; }
      const token = crypto.randomBytes(16).toString('hex');
      tokens.set(token, { version: host, at: t });
      send(200, { token, remote: { address: '127.0.0.1', family: 'IPv4', port: mc.server.port } });
    });
    return true;
  };

  const handle = (req, socket, url) => {
    if (url.pathname === `${PROXY_PATH}/ping`) {
      // (the client's latency to this server: its pings answered)
      if (!sameOrigin(req)) return forbidden(socket);
      const peer = accept(req, socket, (msg, text) => { if (text && String(msg).startsWith('ping:')) peer?.send(`pong:${String(msg).slice(5)}:0`); }, () => {}, log, { maxMessage: 256 });
      return true;
    }
    if (url.pathname !== `${PROXY_PATH}/socket`) return false;
    const key = url.searchParams.get('token') ?? '', granted = tokens.get(key); tokens.delete(key);
    const version = granted && now() - granted.at <= 30000 ? granted.version : null, mc = versionOf(version), user = identify(req);
    if (!mc || !sameOrigin(req) || clients.size >= maxClients || (mc.guests === false && !user)) return forbidden(socket);
    const who = ownersOf(req, user), say = { ...SAY[/^fr\b/i.test(String(req.headers['accept-language'] ?? '')) ? 'fr' : 'en'], ...messages };
    const n = serial++ % 65000 + 1, address = `127.65.${n >> 8}.${n & 255}`;
    let opening = Buffer.alloc(0), tcp = null, peer = null, closed = false, refused = false;
    const refuse = (text) => { refused = true; peer?.send(loginRefusal(text)); setTimeout(() => peer?.close(), 200); };
    const open = (first) => {
      tcp = net.connect({ host: '127.0.0.1', port: mc.server.port, localAddress: address });
      tcp.setNoDelay(true);
      tcp.write(first); // (queued until connected, before anything the client sends next)
      tcp.on('connect', () => { if (closed) tcp.destroy(); });
      tcp.on('data', (d) => {
        peer?.send(d);
        // (a page that reads slower than the server sends: the server waits)
        if (socket.writableLength > 4 * 1024 * 1024 && !tcp.isPaused()) { tcp.pause(); socket.once('drain', () => tcp.resume()); }
      });
      tcp.on('error', (e) => { if (e.code === 'ECONNREFUSED') refuse(say.offline); else log(`minecraft ${version}: ${e.message}`); });
      tcp.on('close', () => { if (!closed && !refused) setTimeout(() => peer?.close(), 200); });
      tcp.setTimeout(120000, () => tcp.destroy());
    };
    peer = accept(req, socket, (msg, text) => {
      if (text) { if (String(msg).startsWith('ping:')) peer.send(`pong:${String(msg).slice(5)}`); return; }
      if (tcp) { if (!refused) tcp.write(msg); return; }
      opening = Buffer.concat([opening, msg]);
      const o = openingOf(opening);
      if (o === null) { if (opening.length > 4096) peer.close(); return; }
      if (o.error || o.state === 3) { peer.close(); return; }
      if (o.state === 2 && !registry.owns(version, o.name, who)) { log(`minecraft ${version}: login as ${o.name} refused (not this player's name)`); tcp = {}; refuse(say.taken); return; }
      open(opening); opening = null;
    }, () => { closed = true; clients.delete(peer); tcp?.destroy?.(); }, log, { maxMessage: 1024 * 1024 });
    if (!peer) return true;
    clients.add(peer);
    return true;
  };
  return { http, handle, clients };
}

/** Where the names are kept: beside the accounts (`<accounts dir>/minecraft-names.json`), else in memory. */
export const namesFile = (accountsDir) => (accountsDir ? path.join(accountsDir, 'minecraft-names.json') : null);
