// Minecraft browser ports (docs/browser-ports.md, "Minecraft ports"): a game version whose manifest says
// "runtime": "minecraft" is a pinned third-party web client of Minecraft: Java Edition's protocol (minecraft-web-client,
// written in TypeScript — no game code), installed outside Git in data/engines/<release>/app/, with the version's
// Minecraft servers in its multiplayer list. Its page (src/ports/minecraft/) shows, under the frame every Orthros game
// has, the servers' state and the player's name, then the client's own page in a frame: its main menu — its own single
// player, worlds kept in the browser, and multiplayer. The client joins a server through this server, its proxy
// (`minecraftGateway`, the client's proxy protocol on /api/vm/net): one WebSocket per connection carrying the
// protocol's bytes, relayed to that server on 127.0.0.1:<its port> — never another destination — from a loopback
// address of its own. (The client's own direct WebSocket transport is not used: in its v3.3.0 it starts the login twice
// on that path, which a real server refuses.)
// The servers run in offline mode (no account of the game's publisher): a name is anyone's to type, so this server
// keeps who chose which (`nameRegistry`) and reads the name the client logs in with before anything reaches the game's
// server: a name chosen by someone else is refused there. An account's private worlds (minecraft-worlds.js) are
// joined the same way, at their own address, by their owner only; a world opened to LAN (minecraft-lan.js) by the
// players of its version. Nothing here names a server: engine release, servers,
// the client's versions and the reserved names come from the manifest.
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { engineFile, clientAddress } from './goldsrc.js';
import { sameOrigin } from '../request-origin.js';
import { isGuestPlayer, worldAt, worldsProblem } from './minecraft-worlds.js';
import { landValve } from './minecraft-land.js';
import { proxyHeader } from './proxy-protocol.js';

const ID = /^[a-z0-9][a-z0-9._-]*$/;
const SERVER_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
/** A server's address for the game's own clients: a host name, a port or not. */
const HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+(?::\d{1,5})?$/;
const VERSION = /^\d{1,2}\.\d{1,2}(\.\d{1,2})?$/;
/** A player's name as the game takes it in offline mode: 3 to 16 letters, digits and underscores. */
export const NAME = /^[A-Za-z0-9_]{3,16}$/;
const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);

/** What is wrong with a version's `minecraft` entry, or null. */
export function minecraftProblem(m) {
  if (!isObject(m)) return 'minecraft obligatoire pour le runtime minecraft';
  if (!ID.test(m.engine ?? '')) return 'minecraft.engine doit nommer une release de data/engines/';
  // (the version's servers, as the client's multiplayer list shows them: an id — its address on the gateway —, a name, a
  // port on 127.0.0.1)
  if (!Array.isArray(m.servers) || !m.servers.length || m.servers.length > 16 || new Set(m.servers.map((v) => v?.id)).size !== m.servers.length
    // (`w-…`: a private world's address — minecraft-worlds.js)
    || !m.servers.every((v) => isObject(v) && SERVER_ID.test(v.id ?? '') && !/^(w|lan)-/.test(v.id) && typeof v.name === 'string' && /^[^\p{C}]{1,32}$/u.test(v.name)
      && Number.isInteger(v.port) && v.port >= 1024 && v.port <= 65535 && (v.description === undefined || (typeof v.description === 'string' && v.description.length <= 120))
      && (v.public === undefined || (typeof v.public === 'string' && v.public.length <= 253 && HOST.test(v.public))) && (v.proxyProtocol === undefined || typeof v.proxyProtocol === 'boolean')))
    return 'minecraft.servers : 1 à 16 serveurs { id ([a-z0-9-], 32 au plus, distincts, pas en w- ni lan-), name (32 caractères au plus), port (1024-65535, sur 127.0.0.1), description, public (son adresse pour un client du jeu : nom[:port]), proxyProtocol (booléen) } ';
  if (!m.servers.every((v) => v.resourcePacks === undefined || (Array.isArray(v.resourcePacks) && v.resourcePacks.length <= 8 && v.resourcePacks.every(isServerPack))))
    return 'minecraft.servers[].resourcePacks : 8 packs au plus { url (http(s), celle que le serveur envoie), sha1 (40 chiffres hexadécimaux) }';
  if (!Array.isArray(m.clientVersions) || !m.clientVersions.length || m.clientVersions.length > 12 || !m.clientVersions.every((v) => typeof v === 'string' && VERSION.test(v)) || new Set(m.clientVersions).size !== m.clientVersions.length)
    return 'minecraft.clientVersions : 1 à 12 versions du client (« 26.1 », « 1.21.4 »…), distinctes, la première par défaut';
  if (m.reserved !== undefined && (!Array.isArray(m.reserved) || m.reserved.length > 64 || !m.reserved.every((n) => typeof n === 'string' && NAME.test(n))))
    return 'minecraft.reserved : des noms de joueurs (3 à 16 lettres, chiffres ou _), 64 au plus';
  if (m.guests !== undefined && typeof m.guests !== 'boolean') return 'minecraft.guests doit être un booléen';
  return worldsProblem(m.worlds, m.servers);
}

/** A server's resource pack as the manifest declares it: the address its server sends, and its SHA-1. */
const isServerPack = (p) => isObject(p) && typeof p.url === 'string' && p.url.length <= 2048 && /^https?:\/\/[^\s]+$/.test(p.url) && /^[0-9a-f]{40}$/.test(p.sha1 ?? '');

/** The modes a version offers: the client's own single player, and its servers. */
export const minecraftModes = () => ['solo', 'multiplayer'];

/**
 * A server's address as the client knows it: `<server id>.<version>:443` — the gateway's own name for it (the port
 * named, not the game's usual one: the client then asks no outside DNS service for the name's service record).
 */
export const serverAddress = (version, server) => `${server.id}.${version}:443`;
/** The version and server an address names (`<server id>.<version>`, a port or not), or null. */
export function serverAt(getManifest, host) {
  const m = /^([a-z0-9][a-z0-9-]{0,31})\.([a-z0-9][a-z0-9._-]*?)(?::\d{1,5})?$/.exec(typeof host === 'string' ? host : '');
  if (!m) return null;
  const man = getManifest(m[2]), mc = man?.runtime === 'minecraft' ? man.minecraft : null;
  const server = mc?.servers.find((v) => v.id === m[1]);
  return server ? { version: m[2], mc, server } : null;
}

/** The engine release the version names is installed: its release.json and the client's page. */
export const minecraftInstalled = (manifest, enginesDir) => ['release.json', 'app/index.html'].every((f) => engineFile(enginesDir, manifest.minecraft?.engine, f));

/**
 * A sound file of a sound pack installed in data/engines/ (minecraft-sounds-<version>: the game's own sounds,
 * tools/minecraft/sounds.mjs), its path in the pack (`minecraft/sounds/…ogg`, `<older version>/minecraft/sounds/…ogg`),
 * or null. A pack never changes (new sounds, a new id): its files are cached for good.
 */
export const soundPackFile = (enginesDir, pack, rel) => (/^minecraft-sounds-[a-z0-9._-]+$/.test(pack ?? '') && /^(?:[0-9][0-9.]*\/)?minecraft\/sounds\/.+\.ogg$/.test(rel ?? '')
  ? engineFile(enginesDir, pack, rel) : null);

/**
 * The client's own settings (its config.json) for a version: its servers in the multiplayer list (the client's
 * recommended ones, at the version's first client version: the page's patch puts the player's choice there, and this
 * site as the proxy — client-patch.js), none of its authors' public proxies, servers, relays or map provider; no
 * players' skins looked up on another site and no proxy for the game's texture server (skinTexturesProxy empty: the
 * client built from source then never asks textures.minecraft.net and draws such a texture as its profile's default
 * skin — docs/browser-ports.md, "Minecraft ports"), no packet recording buttons on the pause screen, no frame rate
 * counter of its own (the Orthros header has one: the owner's wish), no notes panel beside the inventory, no
 * performance numbers sent to its authors' proxies, every mouse move turning the camera (the client's hidden
 * preciseMouseInput: without it a move under 4 ms after the last one was dropped, which the releases built with
 * Orthros' controls patch never do), the game's sign editor on every sign, always the plain one (the client's markdown
 * editor for operators asked the server for its commands at each sign and wrote pre-1.20 Text1-4 with /data merge), no
 * custom channels (the client's own plugin messages, which let a server show images, videos and pages from any site
 * in the world — the game has none; off already for every address but ws://, now whatever the address)
 * (settings the client applies from its config only when forced), no client mods (its mods page and Options row: mods
 * are scripts fetched from other sites). `lockedServers`: the gateway reaches no other server than the version's (and
 * its worlds open to LAN), so the multiplayer screen offers no Add Server and lists none of the player's own
 * (src-patches' ServersList.tsx; an older release ignores it). `localWorlds: false` (the manifest's
 * minecraft.worlds.browserWorlds): single player on the private worlds only, none of the browser's (its localWorlds.ts). The game's
 * languages its release has (`supportedLanguages` of its own config.json, written at its install:
 * tools/minecraft/lang.mjs) in its Options > Language; the page language's one by default (client-patch.js). The
 * resource packs the version's servers send, as this site keeps them (`serverResourcePacks`: `minecraftPacks`), the
 * client's only source of a server's pack.
 */
export function clientConfig(version, manifest, shipped = {}) {
  const mc = manifest.minecraft;
  const languages = Array.isArray(shipped.supportedLanguages) ? shipped.supportedLanguages.filter((l) => typeof l === 'string' && /^[a-z]{2,3}_[a-z0-9]{2,4} - /.test(l)) : [];
  return {
    version: 1, defaultProxy: '', defaultProxies: [], mapsProvider: '', skinTexturesProxy: '', p2pRelayServer: '',
    promoteServers: mc.servers.map((v) => ({ ip: serverAddress(version, v), name: v.name, version: mc.clientVersions[0], ...(v.description ? { description: v.description } : {}) })),
    // (the title screen's version line, "Minecraft <the client's version>" — client-patch.js puts the player's choice there —;
    // no splash of Orthros': the game's own, picked by the client from its release's splash texts)
    lockedServers: true, allowAutoConnect: false, pauseLinks: [], showModsButton: false, rightSideText: `Minecraft ${mc.clientVersions[0]}`, splashText: '', splashTextFallback: '',
    defaultUsername: '', mobileButtons: shipped.mobileButtons ?? [],
    ...(languages.length > 1 ? { displayLanguageSelector: true, supportedLanguages: languages } : {}),
    ...(serverPacks(version, mc).length ? { serverResourcePacks: serverPacks(version, mc) } : {}),
    ...(mc.worlds?.browserWorlds === false ? { localWorlds: false } : {}),
    defaultSettings: { loadPlayerSkins: false, displayRecordButton: false, renderDebug: 'none', inventoryNotes: false, sendPerfData: false, preciseMouseInput: true, autoSignEditor: true, wysiwygSignEditor: 'never', customChannels: false },
    forceSettings: { loadPlayerSkins: true, displayRecordButton: true, renderDebug: true, inventoryNotes: true, sendPerfData: true, preciseMouseInput: true, autoSignEditor: true, wysiwygSignEditor: true, customChannels: true },
  };
}

// ---------------------------------------------------------------- the servers' resource packs
/** The game's largest server pack (its client's DownloadedPackSource: 250 MiB). */
export const MAX_PACK_BYTES = 262144000;
/** Where the client gets a server's pack this server keeps (`minecraftPacks`): this site, by the pack's SHA-1. */
export const packPath = (version, sha1) => `/ports/minecraft/${encodeURIComponent(version)}/packs/${sha1}.zip`;
/** The version's servers' declared packs, for the client (config.json serverResourcePacks: the address a server sends → this site's copy). */
const serverPacks = (version, mc) => [...new Map(mc.servers.flatMap((v) => v.resourcePacks ?? []).map((p) => [p.sha1, { url: p.url, sha1: p.sha1, path: packPath(version, p.sha1) }])).values()];

/**
 * A version's servers' resource packs, served from this site — a player's browser asks no other —: a pack the manifest
 * declares (servers[].resourcePacks: { url — the address its server sends (server.properties resource-pack) —, sha1 }) is
 * fetched once from its address by this server, its SHA-1 checked, kept in `dir` as <sha1>.zip (or put there by hand),
 * checked again once per process, then served for good (`packPath`). Nothing else: an undeclared hash is not found, and
 * this server is nobody's proxy. `file(version, sha1)` gives the file, null when there is none to give (not declared, no
 * `dir`); it throws when the download or the check fails.
 */
export function minecraftPacks({ getManifest, dir, fetchImpl = (...a) => fetch(...a), maxBytes = MAX_PACK_BYTES, timeoutMs = 120000 }) {
  const jobs = new Map(), checked = new Set();
  const sha1Of = async (file) => {
    const hash = crypto.createHash('sha1');
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
    return hash.digest('hex');
  };
  const download = async (pack, target) => {
    const res = await fetchImpl(pack.url, { redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok || !res.body) throw new Error(`${pack.url}: HTTP ${res.status}`);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${target}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    const hash = crypto.createHash('sha1');
    let size = 0;
    try {
      // (pipeline: a file that cannot be opened or written — a full disk, a folder not writable — fails this request
      // only, never the process through an unhandled stream error)
      await pipeline(res.body, async function* (body) {
        for await (const chunk of body) {
          size += chunk.length;
          if (size > maxBytes) throw new Error(`${pack.url}: more than ${maxBytes} bytes`);
          hash.update(chunk);
          yield chunk;
        }
      }, fs.createWriteStream(tmp));
      const got = hash.digest('hex');
      if (got !== pack.sha1) throw new Error(`${pack.url}: SHA-1 ${got}, the manifest says ${pack.sha1}`);
      fs.renameSync(tmp, target);
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      throw e;
    }
  };
  const fetchOnce = async (pack, target) => {
    if (!fs.existsSync(target)) await download(pack, target);
    else if (!checked.has(pack.sha1) && await sha1Of(target) !== pack.sha1) {
      fs.rmSync(target, { force: true });
      await download(pack, target);
    }
    checked.add(pack.sha1);
  };
  const file = async (version, sha1) => {
    const man = getManifest(version), mc = man?.runtime === 'minecraft' ? man.minecraft : null;
    const pack = mc && /^[0-9a-f]{40}$/.test(sha1 ?? '') ? mc.servers.flatMap((v) => v.resourcePacks ?? []).find((p) => p.sha1 === sha1) : null;
    if (!pack || !dir) return null;
    const target = path.join(dir, `${sha1}.zip`);
    if (checked.has(sha1) && fs.existsSync(target)) return target;
    let job = jobs.get(sha1);
    if (!job) {
      job = fetchOnce(pack, target).finally(() => jobs.delete(sha1));
      jobs.set(sha1, job);
    }
    await job;
    return target;
  };
  return { file };
}

/**
 * The client's page as players get it: without the scripts it loads from other sites (its authors' audience
 * statistics) — the client needs nothing but this server —, Orthros' patch first (src/ports/minecraft/client-patch.js).
 */
export const clientPage = (html) => html.replace(/<script\b[^>]*\bsrc=["']https?:\/\/[^"']*["'][^>]*>\s*<\/script>/gi, '')
  .replace(/<head>/i, '<head><script src="/src/ports/minecraft/client-patch.js"></script>');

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
 * The names players chose, per version: { <manifest>: { <name without case>: { name, owner, account, at } } }, kept in `file`
 * (none: in memory only). A player — an Orthros account, else a browser — has one name, the last they chose: theirs
 * while they keep it, nobody else may take it; choosing another frees it. The names follow the accounts: one a browser
 * chose before its player had an account becomes the account's (`settle`), one of an account merged into another the
 * other's, unless it has one, and a deleted account's is free (`follow`; `purge`: those of accounts gone before). A guest
 * account's keeps its browser's key as `owner`, whose it is said by `account`: the release before r25 knows such a player by
 * that key only, and gives them their name back should it be put back in place. A reserved one (minecraft.reserved: the
 * servers' operators, say) only the Orthros account of the same name may take (the owner's rule, 2026-12-10).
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
  /** Whose a name is. */
  const ownerOf = (r) => r.account ?? r.owner, isMine = (r, who) => [who.account, who.guest].includes(ownerOf(r));
  /** A name's owner as kept: the account — beside this browser's key for a guest account (it has no username) —, else the browser. */
  const keeper = (who) => (who.account && who.guest && !who.username ? { owner: who.guest, account: who.account } : { owner: who.account ?? who.guest });
  /** The names `who` owns in a version, as chosen, the last chosen first. */
  const mine = (version, who) => Object.values(names[version] ?? {}).filter((r) => isMine(r, who)).sort((a, b) => b.at - a.at).map((r) => r.name);
  /** The record of a name, or null. */
  const get = (version, name) => names[version]?.[nameKey(name)] ?? null;
  /** `who` may log in as `name`: theirs, exactly as chosen. */
  const owns = (version, name, who) => { const r = get(version, name); return !!r && r.name === name && isMine(r, who); };
  /**
   * `who` takes `name` in a version: { name } — theirs now, the one they had before freed (a guest's moves to their
   * account once signed in) —, or { error }: 'name' (not a name the game takes), 'taken' (another player's, or of the form
   * of a guest account's in its private worlds: whoever had one would be that player in a world open to LAN), 'reserved',
   * 'guest' (no key to keep it by), 'many' (the registry full).
   */
  const claim = (version, name, who, { reserved = [] } = {}) => {
    if (typeof name !== 'string' || !NAME.test(name)) return { error: 'name' };
    if (!who.account && !who.guest) return { error: 'guest' };
    if (isGuestPlayer(name)) return { error: 'taken' };
    const table = of(version), key = nameKey(name), r = table[key];
    if (r && !isMine(r, who)) return { error: 'taken' };
    if (!r && reserved.some((n) => nameKey(n) === key) && nameKey(who.username ?? '') !== key) return { error: 'reserved' };
    if (!r && Object.keys(table).length >= 20000) return { error: 'many' };
    for (const [k, other] of Object.entries(table)) if (k !== key && isMine(other, who)) delete table[k];
    table[key] = { name, ...keeper(who), at: now() };
    save();
    return { name };
  };
  const hasOne = (table, owner) => Object.values(table).some((r) => ownerOf(r) === owner);
  /**
   * A signed-in player's name of before they were: this browser's becomes their account's, when it has none — on every
   * computer —; a guest account's, once it is named, is kept by the account alone.
   */
  const settle = (version, who) => {
    const table = names[version]; if (!table || !who.account) return;
    if (hasOne(table, who.account)) {
      if (!who.username) return;
      const kept = Object.values(table).filter((r) => r.account === who.account); if (!kept.length) return;
      for (const r of kept) { r.owner = who.account; delete r.account; }
      save(); return;
    }
    const [last, ...older] = Object.entries(table).filter(([, r]) => who.guest && ownerOf(r) === who.guest).sort(([, a], [, b]) => b.at - a.at);
    if (!last) return;
    Object.assign(last[1], keeper(who)); for (const [k] of older) delete table[k];
    save();
  };
  /** Account `from` merged into `into`, or deleted (null). */
  const follow = (from, into) => {
    let changed = false;
    for (const table of Object.values(names)) for (const [k, r] of Object.entries(table)) {
      if (ownerOf(r) !== from) continue;
      if (into && !hasOne(table, into)) { r.owner = into; delete r.account; } else delete table[k];
      changed = true;
    }
    if (changed) save();
  };
  /** The names of accounts that are no more (`exists(owner)`), free. */
  const purge = (exists) => { for (const from of new Set(Object.values(names).flatMap((table) => Object.values(table).map(ownerOf)))) if (from?.startsWith('u:') && !exists(from)) follow(from, null); };
  return { claim, owns, mine, get, settle, follow, purge };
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
 * 3 (transfer: a login the server asked for — the game's TRANSFER intention, then its login start as for a login), name
 * (a login or a transfer: the name it logs in with), bytes (what was read) }, null while incomplete, { error } when they
 * are not the game's opening (a handshake, then for a login or a transfer the login start).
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
  if (state[0] === 1) return { state: 1, bytes: hs.end };
  const login = frame(hs.end); if (!login || login.error) return login;
  const name = readString(login.body, 0, 16); if (!name) return { error: 'login' };
  return { state: state[0], name: name[0], bytes: login.end };
}

/** The login's refusal the client shows: the game's disconnect packet of the login state, its reason in JSON text. */
export const loginRefusal = (text) => packet(0x00, string(JSON.stringify({ text })));

/** A text of the game's chat format (a string, or a component with its `extra`) as plain text with its § codes. */
const chatText = (c) => (typeof c === 'string' ? c : !c || typeof c !== 'object' ? '' : `${c.text ?? ''}${(c.extra ?? []).map(chatText).join('')}`);
/**
 * A status's description (the message of the day) as the game's text component — its colours and styles, which the
 * client's server list draws as the game does —, at most 4 KB of JSON; a larger one as its plain text (300 characters).
 */
const motdComponent = (c) => {
  const json = JSON.stringify(c ?? '');
  return json.length <= 4096 ? JSON.parse(json) : chatText(c).slice(0, 300);
};

/**
 * The server's state as its status answer says: { online, version, players: { online, max, names }, motd (plain text),
 * description (the message of the day as its text component: motdComponent), favicon }, asked on 127.0.0.1:<port> (2 s
 * at most).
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
        end({ online: true, version: String(s.version?.name ?? ''), players: { online: Number(s.players?.online) || 0, max: Number(s.players?.max) || 0, names: (s.players?.sample ?? []).map((p) => String(p.name ?? '')).filter(Boolean).slice(0, 20) },
          motd: chatText(s.description).slice(0, 300), description: motdComponent(s.description), favicon: typeof s.favicon === 'string' && s.favicon.startsWith('data:image/png;base64,') && s.favicon.length < 40000 ? s.favicon : null });
      } catch { end({ online: false }); }
    });
  });
}

// ---------------------------------------------------------------- the page's routes
/**
 * /api/minecraft/<manifest>/…: `status` (GET: { servers: [{ id, name, address, public, online, version, players,
 * motd, description, favicon }] }, at most 5 s old — 1 s with `?fresh`, the server list's Refresh —; its Server-Timing
 * `status;dur=` this server's own time, which the page takes off the round trip it measures: client-patch.js), `name`
 * (GET: { name — this player's, or null —, account, guests }; POST { name }: taken, the player's previous one freed — the
 * page's origin only; a guest gets this browser's key as a cookie). `player(req)`: who asks, a guest account too — a name
 * is that account's, and stays its own once it is named. A version with `guests: false` is for signed-in players only. `handle(req, res, url)` answers or returns false.
 */
export function minecraftApi({ getManifest, registry, identify = () => undefined, player = identify, status = serverStatus, now = () => Date.now() }) {
  const cache = new Map(), recent = new Map();
  const handle = (req, res, url) => {
    const m = /^\/api\/minecraft\/([^/]+)\/(status|name)$/.exec(url.pathname);
    if (!m) return false;
    const send = (code, body, extra = {}) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra }); res.end(JSON.stringify(body)); };
    const version = decodeURIComponent(m[1]), man = getManifest(version), mc = man?.runtime === 'minecraft' ? man.minecraft : null;
    if (!mc) { send(404, { error: 'none' }); return true; }
    if (m[2] === 'status') {
      const c = cache.get(version), t = now(), started = performance.now();
      const reply = (s) => send(200, s, { 'Server-Timing': `status;dur=${(performance.now() - started).toFixed(1)}` });
      if (c && t - c.at < (url.searchParams.has('fresh') ? 1000 : 5000)) { c.answer.then(reply); return true; }
      const answer = Promise.all(mc.servers.map(async (v) => ({ id: v.id, name: v.name, address: serverAddress(version, v), public: v.public ?? null, ...await status(v.port) }))).then((servers) => ({ servers }));
      cache.set(version, { at: t, answer });
      answer.then(reply);
      return true;
    }
    const user = identify(req), who = { ...ownersOf(req, player(req)), username: user?.username ?? null };
    registry.settle(version, who);
    if (req.method === 'GET') { send(200, { name: registry.mine(version, who)[0] ?? null, account: user ? user.username : null, guests: mc.guests !== false }); return true; }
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
      if (!who.guest && !user) {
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

/**
 * The WebSocket messages a read of the game's server is cut into (bytes): a first one small — where a batch of chunks
 * begins is then known to the page as it comes, not with the chunk's end —, then these.
 */
const FIRST_PIECE = 512, PIECE = 4096;
/** What may wait for a page before its server is read no more (bytes): in its socket, and the chunks held (minecraft-land.js). */
const MAX_WAITING = 4 * 1024 * 1024, MAX_LAND = 8 * 1024 * 1024;

/** Where the client's network goes (its fixed proxy path: the client asks there for a connection, then streams it). */
export const PROXY_PATH = '/api/vm/net';

/**
 * The game's connections, as the web client makes them through a proxy of its own protocol: POST
 * /api/vm/net/connect { host: <server id>.<manifest>, port } gives a token (a version's servers only: a host that names
 * none is refused — this server is nobody's proxy), then a WebSocket on /api/vm/net/socket?token=<token> becomes a
 * TCP connection to that server on 127.0.0.1:<its port> — never another destination —, from a
 * loopback address of its own (127.65.0.0/16: the server limits connections per address). A server whose manifest entry
 * says `proxyProtocol` is told the player's own address, before a login's first bytes (proxy-protocol.js: its plugin
 * reads it). The client's opening is read
 * first: a status request passes; a login — or a transfer's (the game's TRANSFER intention: a server sent the client to
 * this one) — passes only with a name this player chose (nameRegistry), else the client is told why and nothing reaches
 * the server. Same-origin pages only, at most `maxClients` at once, a token used within
 * 30 seconds or never. A private world's address (`w-<id>.<manifest>`, minecraft-worlds.js) is opened for its owner only
 * — an account, a guest one too (`player(req)`: who asks, named or not), the world running: `worlds.lookup(version, id,
 * owner)` gives its port and the name it was started for, which its owner logs in with (a guest account's is no chosen
 * name) —, the token kept for the same account. A world opened to LAN (`lan-<code>.<manifest>`, or its code alone: minecraft-lan.js `lan`) is opened to
 * the players of its version, its connections made by `lan.dial` once the login's name is checked. `http(req, res, url)`
 * answers the HTTP side, `handle(req, socket, url)` the WebSocket's (each false for other paths);
 * `accept(req, socket, onMessage, onClose, log, options)` completes a WebSocket handshake and returns a peer (lan.js).
 */
export function minecraftGateway({ getManifest, accept, registry, identify = () => undefined, player = identify, worlds = null, lan = null, maxClients = 64, log = () => {}, messages = {}, now = () => Date.now() }) {
  const clients = new Set(), tokens = new Map();
  let serial = 0;
  // (what the client shows when it is refused, in the page's language)
  const SAY = {
    en: { taken: 'This name is not yours: choose your name on the Orthros page.', offline: 'The server is not running right now: try again in a moment.', closed: 'Server closed', full: 'The server is full!',
      host: 'This name is the host\'s in this world: choose another one on the Orthros page.',
      busy: 'Too many connections right now: try again in a moment.', elsewhere: 'This server cannot be reached from Orthros: only the servers of this version and its worlds open to LAN can.', asleep: 'This world is not open: play it from Singleplayer.', signin: 'Sign in to Orthros to join this server.' },
    fr: { taken: 'Ce pseudo n’est pas le tien : choisis ton pseudo sur la page d’Orthros.', offline: 'Le serveur ne tourne pas en ce moment : réessaie dans un instant.', closed: 'Serveur fermé', full: 'Le serveur est complet !',
      host: 'Ce pseudo est celui de l’hôte dans ce monde : choisis-en un autre sur la page d’Orthros.',
      busy: 'Trop de connexions en ce moment : réessaie dans un instant.', elsewhere: 'Ce serveur n’est pas accessible depuis Orthros : seuls les serveurs de cette version et ses mondes ouverts au réseau local le sont.', asleep: 'Ce monde n’est pas ouvert : jouez-le depuis Solo.', signin: 'Connecte-toi à Orthros pour rejoindre ce serveur.' },
  };
  /** The texts in the language of the page that asks (its Accept-Language: French, else English). */
  const sayTo = (req) => ({ ...SAY[/^fr\b/i.test(String(req.headers['accept-language'] ?? '')) ? 'fr' : 'en'], ...messages });
  const forbidden = (socket) => { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n', () => socket.destroy()); return true; };

  const http = (req, res, url) => {
    if (url.pathname !== `${PROXY_PATH}/connect`) return false;
    const send = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
    if (req.method === 'GET') { send(200, { code: 200, description: 'Orthros: its Minecraft versions\' servers', time: now() }); return true; }
    if (req.method !== 'POST' || !sameOrigin(req)) { send(403, { code: 403, error: 'You are not allowed to connect to this server' }); return true; }
    let body = '';
    req.on('data', (d) => { body += d; if (body.length > 2048) req.destroy(); });
    // (what fails here — a manifest being written, read half way — is this request's: unhandled, it ended the server for every game)
    const failed = (e) => { log(`connect: ${e.message}`); if (!res.headersSent) send(503, { code: 503, error: sayTo(req).busy }); };
    req.on('end', () => { connect().catch(failed); });
    const connect = async () => {
      let host; try { host = JSON.parse(body)?.host; } catch { send(400, { code: 400, error: 'No host and port specified' }); return; }
      let at = serverAt(getManifest, host), owner = null, no = 'elsewhere';
      if (!at) {
        // (a private world: its owner's, running)
        const world = worlds && worldAt(getManifest, host), user = world ? player(req) : null;
        owner = user ? ownersOf(req, user).account : null;
        const runs = owner ? await worlds.lookup(world.version, world.id, owner) : null;
        if (owner) no = 'asleep';
        if (runs) at = { version: world.version, mc: world.mc, server: { id: `w-${world.id}`, port: runs.port }, player: runs.player };
      }
      // (a world opened to LAN: for the players of its version)
      const room = !at && lan ? lan.at(host) : null;
      if (room && lan.mayJoin(req, room)) at = { version: room.version, mc: lan.mcOf(room.version), server: { id: `lan-${room.code}`, port: 25565 } };
      // (another host: refused, in words the client shows as the reason the connection failed)
      if (!at) { send(403, { code: 403, error: sayTo(req)[no] }); return; }
      if (at.mc.guests === false && !identify(req)) { send(403, { code: 403, error: sayTo(req).signin }); return; }
      const t = now(); for (const [k, v] of tokens) if (t - v.at > 30000) tokens.delete(k);
      if (tokens.size >= 256) { send(503, { code: 503, error: sayTo(req).busy }); return; }
      const token = crypto.randomBytes(16).toString('hex');
      tokens.set(token, { host, at: t, ...(owner ? { world: at, owner } : {}), ...(at.server.id.startsWith('lan-') ? { lan: at.server.id.slice(4) } : {}) });
      send(200, { token, remote: { address: '127.0.0.1', family: 'IPv4', port: at.server.port } });
    };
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
    const user = identify(req), fresh = granted && now() - granted.at <= 30000;
    // (a private world's token: for the account it was given to only; a LAN world's: while it is open)
    const room = fresh && granted.lan ? lan?.room(granted.lan) : null;
    const at = !fresh ? null : granted.world ? (ownersOf(req, player(req)).account === granted.owner ? granted.world : null)
      : granted.lan ? (room && lan.mayJoin(req, room) ? { version: room.version, mc: lan.mcOf(room.version), server: { id: `lan-${room.code}` } } : null) : serverAt(getManifest, granted.host);
    if (!at || !sameOrigin(req) || clients.size >= maxClients || (at.mc.guests === false && !user)) return forbidden(socket);
    const { version, server } = at;
    const who = ownersOf(req, player(req)), say = sayTo(req);
    const pieces = url.searchParams.get('pieces') === '1';
    const n = serial++ % 65000 + 1, address = `127.65.${n >> 8}.${n & 255}`;
    let opening = Buffer.alloc(0), tcp = null, queued = null, peer = null, closed = false, refused = false, beat = null;
    const refuse = (text) => { refused = true; peer?.send(loginRefusal(text)); setTimeout(() => peer?.close(), 200); };
    // (in small messages, one system call: a browser hands over a message once whole, and an answer behind 60 KB of land in
    // the same one waited for all of it — for a page that says it takes them in their order (`pieces`: r25's client); one of
    // a release before, still open, reads each message by a reader of its own)
    const deliver = (d) => {
      if (d.length <= FIRST_PIECE || !peer || !pieces) { peer?.send(d); return; }
      socket.cork(); peer.send(d.subarray(0, FIRST_PIECE));
      for (let i = FIRST_PIECE; i < d.length; i += PIECE) peer.send(d.subarray(i, i + PIECE));
      socket.uncork();
    };
    const land = landValve({ send: deliver }); // (the chunks of a server that sends no batches, after the answers)
    // (a page that reads slower than the server sends: the server waits)
    let braked = false;
    const brake = (gone = false) => {
      if (!braked) { if ((socket.writableLength > MAX_WAITING || land.bytes > MAX_LAND) && !tcp.isPaused()) { braked = true; tcp.pause(); } } else if (land.bytes <= MAX_LAND && (gone || socket.writableLength < MAX_WAITING / 2)) { braked = false; tcp.resume(); }
    };
    const open = (first, link = net.connect({ host: '127.0.0.1', port: server.port, localAddress: address })) => {
      tcp = link;
      tcp.setNoDelay(true);
      tcp.write(first); // (queued until connected, before anything the client sends next)
      tcp.on('connect', () => { if (closed) tcp.destroy(); });
      tcp.on('data', (d) => { land.read(d); brake(); });
      socket.on('drain', () => brake(true));
      tcp.on('error', (e) => { if (e.code === 'ECONNREFUSED') refuse(say.offline); else log(`minecraft ${version}: ${e.message}`); });
      tcp.on('close', () => { if (!closed && !refused) setTimeout(() => peer?.close(), 200); });
      tcp.setTimeout(120000, () => tcp.destroy());
      // (a private world: paused, its server says nothing and its page neither — a front closes a WebSocket silent for
      // 100 s, the page a connection silent for 30 s, the game's server one it reads nothing from for 30 s —: a word to the
      // page every 10 s, which answers it with a packet of the game that says nothing)
      if (granted.world) beat = setInterval(() => peer?.send('pong:orthros-beat'), 10000);
    };
    peer = accept(req, socket, (msg, text) => {
      if (text) {
        const said = String(msg);
        if (said.startsWith('ping:')) peer.send(`pong:${said.slice(5)}`);
        else if (land.told(said) && braked) brake();
        return;
      }
      if (queued) { queued.push(msg); return; }
      if (tcp) { if (!refused) tcp.write(msg); return; }
      opening = Buffer.concat([opening, msg]);
      const o = openingOf(opening);
      if (o === null) { if (opening.length > 4096) peer.close(); return; }
      if (o.error) { peer.close(); return; }
      // (a login, or a transfer — a login the server asked for, which it accepts only with accepts-transfers —: a name of
      // this player's only, or in their private world the one it was started for)
      if (o.state !== 1 && !registry.owns(version, o.name, who) && !(granted.world && o.name === at.player)) { log(`minecraft ${version}: login as ${o.name} refused (not this player's name)`); tcp = {}; refuse(say.taken); return; }
      if (!room) {
        // (whose connection it is, for a server that asks: its logs, its bans by address. The client's own port is not
        // known here: the connection's number, so that two of one household are told apart)
        const header = server.proxyProtocol && o.state !== 1 ? proxyHeader(clientAddress(req), n, server.port) : null;
        open(header ? Buffer.concat([header, opening]) : opening); opening = null; return;
      }
      // (a LAN world: its connection made first — the guest let in by the world's server, or a channel of its host's page —,
      // what the client sends meanwhile kept)
      queued = [opening]; opening = null;
      lan.dial(room, o.state !== 1 ? o.name : null, address).then((link) => {
        const first = Buffer.concat(queued); queued = null;
        if (closed) { link.destroy(); return; }
        if (o.state !== 1) log(`minecraft ${version}: ${o.name} joins the LAN world ${room.code} of ${room.host}`);
        open(first, link);
      }, (e) => { queued = null; tcp = {}; refuse(say[e.message] ?? say.offline); });
    }, () => { closed = true; clearInterval(beat); clients.delete(peer); tcp?.destroy?.(); }, log, { maxMessage: 1024 * 1024 });
    if (!peer) return true;
    clients.add(peer);
    return true;
  };
  return { http, handle, clients };
}

/** Where the names are kept: beside the accounts (`<accounts dir>/minecraft-names.json`), else in memory. */
export const namesFile = (accountsDir) => (accountsDir ? path.join(accountsDir, 'minecraft-names.json') : null);
