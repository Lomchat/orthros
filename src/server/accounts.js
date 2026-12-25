// Optional accounts and versioned cloud backups for the browser runtime.
// Browser ports can also use the session resolver for their multiplayer identity.
import { createHash, randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { googleClient, suggestUsername, resultPage, choosePage, pageText } from './google-signin.js';
import { forwardedOrigin, fromThisMachine, sameOrigin } from './request-origin.js';
import { mergeProfiles, sameData } from '../vfs/profile-merge.js';
import { createLibrary } from './library.js';
import { createOwnerNotice } from './owner-notice.js';

const scrypt = promisify(scryptCallback);
const COOKIE = 'orthros_session';
const OAUTH_COOKIE = 'orthros_oauth', SIGNUP_COOKIE = 'orthros_google'; // (a Google sign-in under way; a new player choosing a name)
const FLOW_MS = 10 * 60 * 1000;
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;
// (a guest account's session: its browser is its only way in — the longest a browser keeps a cookie, renewed at each
// visit; D173)
const GUEST_SESSION_MS = 400 * 24 * 60 * 60 * 1000;
const MAX_BACKUP = 64 * 1024 * 1024;
const MAX_HISTORY = 20;
const MAX_USER_BYTES = 512 * 1024 * 1024;
const MAX_SITE_BYTES = 8 * 1024 * 1024 * 1024;
const MAX_FILES = 10000;
const MAX_FAVORITES = 500;
const USERNAME = /^[a-z0-9][a-z0-9._-]{2,31}$/;
const GAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const HASH = /^[a-f0-9]{64}$/;
const DEFAULT_ORIGIN = 'https://orthros.chalco.website';

function sha256(value) { return createHash('sha256').update(value).digest('hex'); }
function reply(res, status, value, headers = {}) {
  const body = JSON.stringify(value);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}
function cookie(token, secure, maxAge = Math.floor(SESSION_MS / 1000)) {
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}
function requestToken(req, name = COOKIE) {
  const raw = req.headers.cookie?.split(';').map((x) => x.trim()).find((x) => x.startsWith(`${name}=`));
  const token = raw?.slice(name.length + 1) ?? '';
  return /^[a-f0-9]{64}$/.test(token) ? token : null;
}
function html(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', ...headers });
  res.end(body);
}
/** A page's own address to come back to (a path of this site), or the home screen. */
const backPath = (value) => (typeof value === 'string' && value.length <= 2048 && value.startsWith('/') && !value.startsWith('//') && !value.includes('\\') ? value : '/');
function sendBytes(res, row) {
  res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': row.data.length,
    'Cache-Control': 'private, no-store', 'X-Orthros-Backup-Hash': row.hash,
    'Content-Disposition': `attachment; filename="${row.game_id}-v${row.version}.orthros-save"` });
  res.end(row.data);
}
async function readBody(req, max) {
  const chunks = []; let n = 0;
  for await (const chunk of req) {
    n += chunk.length;
    if (n > max) { const error = new Error('too large'); error.status = 413; throw error; }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
function clientIp(req) {
  return String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '').split(',')[0].trim();
}
/** A backup's content (gzip bytes): { format, version, game, files: [{ path, data (base64), mtime? }] }, checked; else null. */
function readBackup(bytes) {
  try {
    const raw = gunzipSync(bytes, { maxOutputLength: 128 * 1024 * 1024 });
    const data = JSON.parse(raw.toString('utf8'));
    if (data?.format !== 'orthros-profile' || data.version !== 1 || typeof data.game !== 'string' ||
        !Array.isArray(data.files) || data.files.length > MAX_FILES) return null;
    const seen = new Set();
    for (const file of data.files) {
      if (typeof file.path !== 'string' || !file.path || file.path.length > 1024 ||
          file.path.startsWith('/') || file.path.includes('\\') ||
          file.path.split('/').some((part) => !part || part === '.' || part === '..') ||
          typeof file.data !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(file.data) ||
          (file.mtime !== undefined && !Number.isFinite(file.mtime)) ||
          seen.has(file.path)) return null;
      seen.add(file.path);
    }
    return data;
  } catch { return null; }
}
const validBackup = (bytes, game) => readBackup(bytes)?.game === game;

/**
 * `allowedGame(key)`: a key the account keeps saves under — a version's name, or a profile key of the catalog;
 * `profileKeyOf(name)`: the profile key of version `name` (null: none), for the copies kept per version before
 * (migrateProfiles below, docs/profiles.md); `knownGame(id)`: a game of the catalog, one a player can star; `catalog()`:
 * the catalog's games for the players' libraries (library.js), `admins`: the usernames of the administration;
 * `notice`: the owner told of new accounts and codes used (owner-notice.js) — a guest account counts once it takes a name,
 * one made from this machine (the test tools) never does.
 */
export function createAccountApi(dir, { publicOrigin = DEFAULT_ORIGIN, allowedGame = () => true, profileKeyOf = () => null, knownGame = () => true, maxUserBytes = MAX_USER_BYTES, google: googleSettings = null, catalog = () => [], admins = [], shareOrigin = null, notice = null } = {}) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path.join(dir, 'accounts.sqlite'));
  db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS port_tokens (
      token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      installation TEXT NOT NULL, expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
    CREATE TABLE IF NOT EXISTS backups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      game_id TEXT NOT NULL, version INTEGER NOT NULL, hash TEXT NOT NULL,
      size INTEGER NOT NULL, created_at INTEGER NOT NULL, data BLOB NOT NULL,
      UNIQUE(user_id, game_id, version)
    );
    CREATE INDEX IF NOT EXISTS backups_latest ON backups(user_id, game_id, version DESC);
    -- (other ways to sign in to an account: Google, its subject; an account made with Google has no password, '')
    CREATE TABLE IF NOT EXISTS identities (
      provider TEXT NOT NULL, subject TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      email TEXT, created_at INTEGER NOT NULL, PRIMARY KEY(provider, subject)
    );
    CREATE INDEX IF NOT EXISTS identities_user ON identities(user_id);
    -- (a player's copies kept per version merged into a game's shared profile, once: the key, when, and from what —
    -- { <version or key>: { version, hash } } — migrateProfiles)
    CREATE TABLE IF NOT EXISTS profile_migrations (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, profile_key TEXT NOT NULL,
      done_at INTEGER NOT NULL, sources TEXT NOT NULL, PRIMARY KEY(user_id, profile_key)
    );
    -- (the games a player starred on the home screen: the catalog's game ids, shown first in the library)
    CREATE TABLE IF NOT EXISTS favorites (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, game_id TEXT NOT NULL,
      created_at INTEGER NOT NULL, PRIMARY KEY(user_id, game_id)
    );
    -- (accounts merged into another or deleted — into_id null —, kept until what their players have outside this database
    -- has followed: api.gone)
    CREATE TABLE IF NOT EXISTS gone_accounts (id INTEGER PRIMARY KEY AUTOINCREMENT, from_id TEXT NOT NULL, into_id TEXT, at INTEGER NOT NULL);
  `);
  // (a guest account, D173: made for a visitor who gets a game without an account — no name ('~' and hex: no
  // username can be typed so), no password —, until it is named or signed in to another account)
  if (!db.prepare("SELECT 1 FROM pragma_table_info('users') WHERE name='guest'").get()) db.exec('ALTER TABLE users ADD COLUMN guest INTEGER NOT NULL DEFAULT 0');
  // (an account made from this machine, not through the site: a test tool's — no player, for the owner's notice)
  if (!db.prepare("SELECT 1 FROM pragma_table_info('users') WHERE name='internal'").get()) db.exec('ALTER TABLE users ADD COLUMN internal INTEGER NOT NULL DEFAULT 0');
  // (the games each player may play, hidden, the codes and groups: library.js)
  const library = createLibrary(db, { catalog, admins, shareOrigin });
  const favoritesOf = (userId) => db.prepare('SELECT game_id FROM favorites WHERE user_id=? ORDER BY created_at, game_id').all(userId).map((r) => r.game_id);
  const markerOf = (userId, key) => db.prepare('SELECT sources FROM profile_migrations WHERE user_id=? AND profile_key=?').get(userId, key);
  /**
   * The names whose copies a player's profile `key` took (its own included), as `sources` records them — those still
   * keeping their profile under it (a version given its own since — `ownProfile` — is its own again: its copies too).
   */
  const stillIn = (key, sources) => Object.keys(JSON.parse(sources)).filter((n) => n === key || profileKeyOf(n) === key);
  const mergedInto = (userId, key) => { const m = markerOf(userId, key); return m ? stillIn(key, m.sources) : []; };
  /** A player's merges: key -> the names merged into it. */
  const mergesOf = (userId) => new Map(db.prepare('SELECT profile_key, sources FROM profile_migrations WHERE user_id=?').all(userId)
    .map((m) => [m.profile_key, stillIn(m.profile_key, m.sources)]));
  const google = googleClient(dir, googleSettings);
  const flows = new Map(), signups = new Map(); // (Google sign-ins under way: by state; new players choosing a name: by cookie)
  const keep = (map, key, value) => {
    const now = Date.now();
    if (map.size > 500) for (const [k, v] of map) if (v.expires <= now) map.delete(k);
    if (map.size > 2000) map.delete(map.keys().next().value);
    map.set(key, { ...value, expires: now + FLOW_MS });
  };
  const take = (map, key) => { const v = key ? map.get(key) : null; if (key) map.delete(key); return v && v.expires > Date.now() ? v : null; };
  const limits = new Map();
  const sessionStmt = db.prepare(`SELECT u.id, u.username, u.guest FROM sessions s JOIN users u ON u.id=s.user_id
    WHERE s.token_hash=? AND s.expires_at>?`);
  function session(req) {
    const token = requestToken(req);
    return token ? sessionStmt.get(sha256(token), Date.now()) : null;
  }
  /** The request's player when they have a name — not a guest account: who plays multiplayer (their name in the game). */
  const namedSession = (req) => { const user = session(req); return user && !user.guest ? user : null; };
  function limited(req, action, max, windowMs) { return limitedKey(clientIp(req), action, max, windowMs); }
  /** `limited` by another key than the address (a player: library.js). */
  function limitedKey(who, action, max, windowMs) {
    const now = Date.now(), key = `${who}:${action}`;
    const rec = limits.get(key);
    if (!rec || now >= rec.until) { limits.set(key, { count: 1, until: now + windowMs }); return false; }
    rec.count++;
    if (limits.size > 10000) for (const [k, v] of limits) if (v.until <= now) limits.delete(k);
    return rec.count > max;
  }
  async function passwordHash(password, salt = randomBytes(16).toString('hex')) {
    const hash = await scrypt(password, Buffer.from(salt, 'hex'), 64);
    return `${salt}:${hash.toString('hex')}`;
  }
  async function verifyPassword(password, stored) {
    if (!stored) { await passwordHash('no-password'); return false; } // (an account made with Google: no password yet)
    const [salt, expected] = stored.split(':');
    const hash = await passwordHash(password, salt);
    return timingSafeEqual(Buffer.from(hash.split(':')[1], 'hex'), Buffer.from(expected, 'hex'));
  }
  async function jsonBody(req, max = 4096) {
    const bytes = await readBody(req, max);
    try { return JSON.parse(bytes.toString('utf8')); } catch { return null; }
  }
  /**
   * What a page knows of its player: the name, the Google address linked (or null), whether a password is set, whether
   * it administers, whether it is a guest account (no name yet: the page says "Guest").
   */
  function publicUser(user) {
    const g = db.prepare("SELECT email FROM identities WHERE user_id=? AND provider='google'").get(user.id);
    const record = db.prepare('SELECT password_hash, guest FROM users WHERE id=?').get(user.id);
    return { username: user.username, google: g ? g.email || true : null, password: !!record?.password_hash, ...(library.isAdmin(user) ? { admin: true } : {}), ...(record?.guest ? { guest: true } : {}) };
  }
  /** A new session for `user` (a guest's: the long one): its cookies, the older /api-scoped one cleared. */
  function newSession(user, secure) {
    const token = randomBytes(32).toString('hex'), ms = user.guest ? GUEST_SESSION_MS : SESSION_MS;
    db.prepare('DELETE FROM sessions WHERE expires_at<=?').run(Date.now());
    db.prepare('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)').run(sha256(token), user.id, Date.now() + ms);
    return [cookie(token, secure, Math.floor(ms / 1000)), `${COOKIE}=; Path=/api; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`];
  }
  /**
   * A sign-in's session cookies: a guest account signed in to another account (the request's session, or `guestId` —
   * a Google sign-in's, kept with its flow: the session cookie does not come back from Google) gives it its games,
   * saves and lists first (mergeGuest).
   */
  function sessionCookies(user, secure, req = null, guestId = null) {
    const from = guestId ?? (req ? session(req)?.id : null);
    if (from && from !== user.id) mergeGuest(from, user.id);
    return newSession(user, secure);
  }
  let onGone = () => {};
  const tellOwner = createOwnerNotice({ ...notice, site: publicOrigin }, { count: () => db.prepare('SELECT COUNT(*) AS n FROM users WHERE guest=0 AND internal=0').get().n });
  /** Account `user` has just been made, or a guest's named: the owner told, unless the request came from this machine (a test's). */
  function signedUp(req, user, how) {
    if (fromThisMachine(req)) db.prepare('UPDATE users SET internal=1 WHERE id=?').run(user.id);
    else tellOwner.account(user.username, how);
  }
  /** Player `user` has just used an access code for the first time (`use`: library.js redeem): the owner told, unless it is a test's. */
  function codeUsed(req, user, use) {
    if (fromThisMachine(req) || db.prepare('SELECT internal FROM users WHERE id=?').get(user.id)?.internal) return;
    tellOwner.code({ ...use, username: user.guest ? null : user.username });
  }
  /** Account `fromId` deleted, its things now account `intoId`'s or nobody's (null): inside the caller's transaction. */
  function removeAccount(fromId, intoId = null) {
    db.prepare('INSERT INTO gone_accounts(from_id,into_id,at) VALUES(?,?,?)').run(fromId, intoId, Date.now());
    db.prepare('DELETE FROM users WHERE id=?').run(fromId);
  }
  /** A guest account for a visitor without one (library.js: a code entered): { user, cookies }. */
  function createGuest(secure) {
    let username;
    do username = '~' + randomBytes(5).toString('hex'); while (db.prepare('SELECT 1 FROM users WHERE username=?').get(username));
    const user = { id: randomUUID(), username, guest: 1 };
    db.prepare('INSERT INTO users(id,username,password_hash,created_at,guest) VALUES(?,?,?,?,1)').run(user.id, username, '', Date.now());
    return { user, cookies: newSession(user, secure) };
  }
  /**
   * Guest account `guestId` signed in to account `toId`: everything it has becomes the account's, then it is deleted.
   * Its saves: a game the account has no copy of, its versions become the account's; one it has, the guest's latest
   * goes into the account's history — the account's copy staying its latest (a conflict's rule: nothing lost, the
   * player restores the other from the history). Its favourites, games given, groups, codes used and hidden games
   * (library.js mergeInto). Not made — the guest account left as it is, told in the log — when the account's space
   * cannot take its saves.
   */
  function mergeGuest(guestId, toId) {
    if (!db.prepare('SELECT 1 FROM users WHERE id=? AND guest=1').get(guestId)) return;
    db.exec('BEGIN IMMEDIATE');
    try {
      const latest = db.prepare('SELECT hash, data FROM backups WHERE user_id=? AND game_id=? ORDER BY version DESC LIMIT 1');
      for (const { game_id: game } of db.prepare('SELECT DISTINCT game_id FROM backups WHERE user_id=?').all(guestId)) {
        const mine = latest.get(toId, game);
        if (!mine) { db.prepare('UPDATE backups SET user_id=? WHERE user_id=? AND game_id=?').run(toId, guestId, game); continue; }
        const theirs = latest.get(guestId, game);
        if (theirs.hash === mine.hash) continue;
        const stored = storeVersion(toId, game, theirs.data, theirs.hash), again = stored.error ? stored : storeVersion(toId, game, mine.data, mine.hash);
        if (again.error) { db.exec('ROLLBACK'); console.error(`accounts: guest ${guestId} not merged into ${toId}: ${again.error}`); return; }
      }
      db.prepare('INSERT OR IGNORE INTO favorites(user_id,game_id,created_at) SELECT ?, game_id, created_at FROM favorites WHERE user_id=?').run(toId, guestId);
      library.mergeInto(guestId, toId);
      removeAccount(guestId, toId);
      db.exec('COMMIT');
    } catch (e) { try { db.exec('ROLLBACK'); } catch { /* none open */ } console.error(`accounts: guest ${guestId} not merged into ${toId}:`, e); return; }
    library.changed(); onGone();
  }
  function signIn(req, res, user, secure) {
    reply(res, 200, { user: publicUser(user) }, { 'Set-Cookie': sessionCookies(user, secure, req) });
  }
  const flowCookie = (name, value, secure, sameSite, maxAge = FLOW_MS / 1000) =>
    `${name}=${value}; Path=/api/account/google; HttpOnly; SameSite=${sameSite}; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
  const linkGoogle = (userId, { sub, email }) => db.prepare("INSERT INTO identities(provider,subject,user_id,email,created_at) VALUES('google',?,?,?,?)")
    .run(sub, userId, typeof email === 'string' ? email.slice(0, 320) : null, Date.now());

  // ---------------------------------------------------------------- Google (google-signin.js)
  // start: the window goes to Google, a cookie binding the flow to this browser; callback: the player known — signed
  // in —, Google added to the signed-in account (link), or a new player choosing a name (complete: a new account, or an
  // existing one with its password); unlink: an account with a password only.
  const SAY_EN = { 'Trop de tentatives. Réessaie plus tard.': 'Too many attempts. Try again later.', 'Identifiant ou mot de passe incorrect.': 'Wrong username or password.',
    'Identifiant : 3 à 32 caractères, lettres, chiffres, point, tiret ou souligné.': 'Username: 3 to 32 characters, letters, digits, dot, dash or underscore.', 'Cet identifiant est déjà pris.': 'This username is already taken.' };
  async function googleRoute(req, res, url, secure) {
    // (the window comes back to the origin it left from: its redirection, kept with the flow for the code's exchange, is
    // that origin's — each name the site is served under registered in the Google client)
    const p = url.pathname, origin = forwardedOrigin(req, publicOrigin), webSecure = origin.startsWith('https:');
    if (p === '/api/account/google/unlink' && req.method === 'POST') {
      const user = session(req); if (!user) return reply(res, 401, { error: 'Connexion requise.' });
      if (!publicUser(user).password) return reply(res, 409, { error: 'Définis d’abord un mot de passe : sans Google, ce sera ta seule façon de te connecter.' });
      db.prepare("DELETE FROM identities WHERE provider='google' AND user_id=?").run(user.id);
      return reply(res, 200, { user: publicUser(user) });
    }
    if (!google.enabled()) return reply(res, 404, { error: 'Connexion avec Google indisponible.' });
    const browserLang = /^fr\b/i.test(String(req.headers['accept-language'] ?? '')) ? 'fr' : 'en';
    if (p === '/api/account/google/start' && req.method === 'GET') {
      const q = url.searchParams, lang = q.get('lang') === 'fr' || q.get('lang') === 'en' ? q.get('lang') : browserLang;
      const ctx = { popup: q.get('popup') === '1', back: backPath(q.get('back')), flow: /^[a-z0-9]{8,32}$/.test(q.get('flow') ?? '') ? q.get('flow') : null };
      if (limited(req, 'google', 30, 10 * 60_000)) return html(res, 429, resultPage(lang, { ...ctx, result: 'failed', ok: false }));
      let link = null;
      if (q.get('link') === '1') {
        const user = session(req); if (!user) return html(res, 401, resultPage(lang, { ...ctx, result: 'needSession', ok: false }));
        link = user.id;
      }
      const state = randomBytes(24).toString('hex'), binding = randomBytes(32).toString('hex'), verifier = randomBytes(32).toString('base64url'), nonce = randomBytes(16).toString('hex');
      const redirectUri = `${origin}/api/account/google/callback`;
      // (a guest account signing in: kept with the flow — the session cookie, Strict, does not come back from Google)
      const guest = session(req)?.guest ? session(req).id : null;
      keep(flows, state, { binding: sha256(binding), verifier, nonce, link, lang, redirectUri, guest, ...ctx });
      const challenge = createHash('sha256').update(verifier).digest('base64url');
      // (Lax: the cookie comes back with Google's redirection, a navigation from another site)
      res.writeHead(302, { Location: google.authUrl({ state, nonce, challenge, redirectUri, lang }), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
        'Set-Cookie': flowCookie(OAUTH_COOKIE, binding, webSecure, 'Lax') });
      return res.end();
    }
    if (p === '/api/account/google/callback' && req.method === 'GET') {
      const q = url.searchParams, state = q.get('state') ?? '';
      const st = take(flows, /^[a-f0-9]{48}$/.test(state) ? state : null), binding = requestToken(req, OAUTH_COOKIE), lang = st?.lang ?? browserLang;
      const ctx = { popup: !!st?.popup, back: st?.back ?? '/', flow: st?.flow ?? null };
      const clear = flowCookie(OAUTH_COOKIE, '', webSecure, 'Lax', 0);
      const done = (status, outcome, cookies = []) => html(res, status, resultPage(lang, { ...ctx, ...outcome }), { 'Set-Cookie': [clear, ...cookies] });
      if (!st || !binding || sha256(binding) !== st.binding) return done(400, { result: 'expired', ok: false });
      if (q.get('error')) return done(200, { result: 'cancelled', ok: false });
      let claims;
      try { claims = await google.exchange({ code: q.get('code') ?? '', verifier: st.verifier, redirectUri: st.redirectUri, nonce: st.nonce }); }
      catch (e) { console.error('Google sign-in:', e.message); return done(502, { result: 'failed', ok: false }); }
      const email = typeof claims.email === 'string' ? claims.email.slice(0, 320) : null;
      const known = db.prepare("SELECT user_id FROM identities WHERE provider='google' AND subject=?").get(claims.sub);
      if (known) db.prepare("UPDATE identities SET email=? WHERE provider='google' AND subject=?").run(email, claims.sub);
      if (st.link) {
        if (known && known.user_id !== st.link) return done(409, { result: 'taken', ok: false });
        if (!known) {
          if (!db.prepare('SELECT 1 FROM users WHERE id=?').get(st.link)) return done(400, { result: 'expired', ok: false });
          if (db.prepare("SELECT 1 FROM identities WHERE provider='google' AND user_id=?").get(st.link)) return done(409, { result: 'hasOther', ok: false });
          linkGoogle(st.link, claims);
        }
        return done(200, { result: 'linked', ok: true });
      }
      if (known) {
        const user = db.prepare('SELECT id, username FROM users WHERE id=?').get(known.user_id);
        return done(200, { result: 'signed-in', ok: true, username: user.username }, sessionCookies(user, webSecure, req, st.guest));
      }
      const token = randomBytes(32).toString('hex');
      keep(signups, sha256(token), { sub: claims.sub, email, lang, guest: st.guest, ...ctx });
      const suggestion = suggestUsername(claims, (name) => !!db.prepare('SELECT 1 FROM users WHERE username=?').get(name));
      return html(res, 200, choosePage(lang, { name: typeof claims.given_name === 'string' ? claims.given_name.slice(0, 64) : '', email, suggestion, ...ctx }),
        { 'Set-Cookie': [clear, flowCookie(SIGNUP_COOKIE, token, webSecure, 'Strict')] });
    }
    if (p === '/api/account/google/complete' && req.method === 'POST') {
      const token = requestToken(req, SIGNUP_COOKIE), key = token ? sha256(token) : null, pending = key ? signups.get(key) : null;
      const S = pageText(pending?.lang ?? browserLang), say = (fr) => (pending?.lang === 'fr' ? fr : SAY_EN[fr] ?? fr);
      if (!pending || pending.expires <= Date.now()) return reply(res, 400, { error: S.expired });
      const body = await jsonBody(req), username = String(body?.username ?? '').trim().toLowerCase();
      let user, created = false, renamed = false;
      if (body?.mode === 'existing') {
        if (limited(req, 'login', 10, 60_000)) return reply(res, 429, { error: say('Trop de tentatives. Réessaie plus tard.') });
        const record = USERNAME.test(username) ? db.prepare('SELECT * FROM users WHERE username=?').get(username) : null;
        const valid = typeof body.password === 'string' && body.password.length <= 128 && await verifyPassword(body.password, record?.password_hash ?? await passwordHash('invalid-password'));
        if (!record || !valid) return reply(res, 401, { error: say('Identifiant ou mot de passe incorrect.') });
        user = { id: record.id, username: record.username };
      } else {
        if (limited(req, 'register', 5, 15 * 60_000)) return reply(res, 429, { error: say('Trop de tentatives. Réessaie plus tard.') });
        if (!USERNAME.test(username)) return reply(res, 400, { error: say('Identifiant : 3 à 32 caractères, lettres, chiffres, point, tiret ou souligné.') });
        // (a guest account: named — the same account, its games and saves kept —; else a new one)
        const guest = pending.guest && db.prepare('SELECT id FROM users WHERE id=? AND guest=1').get(pending.guest);
        user = { id: guest ? guest.id : randomUUID(), username }; created = !guest; renamed = !!guest;
      }
      db.exec('BEGIN IMMEDIATE');
      try {
        if (db.prepare("SELECT 1 FROM identities WHERE provider='google' AND subject=?").get(pending.sub)) { db.exec('ROLLBACK'); signups.delete(key); return reply(res, 409, { error: S.taken }); }
        if (!created && db.prepare("SELECT 1 FROM identities WHERE provider='google' AND user_id=?").get(user.id)) { db.exec('ROLLBACK'); return reply(res, 409, { error: S.hasOther }); }
        if ((created || renamed) && db.prepare('SELECT 1 FROM users WHERE username=?').get(username)) { db.exec('ROLLBACK'); return reply(res, 409, { error: say('Cet identifiant est déjà pris.') }); }
        if (created) db.prepare('INSERT INTO users(id,username,password_hash,created_at) VALUES(?,?,?,?)').run(user.id, username, '', Date.now());
        if (renamed) db.prepare('UPDATE users SET username=?, guest=0 WHERE id=?').run(username, user.id);
        linkGoogle(user.id, pending);
        db.exec('COMMIT');
      } catch (e) { db.exec('ROLLBACK'); throw e; }
      signups.delete(key);
      if (created || renamed) signedUp(req, user, 'google');
      return reply(res, 200, { user: publicUser(user), title: S.title, message: S.signedIn(user.username) },
        { 'Set-Cookie': [...sessionCookies(user, secure, req, renamed ? null : pending.guest), flowCookie(SIGNUP_COOKIE, '', secure, 'Strict', 0)] });
    }
    return reply(res, 404, { error: 'Introuvable.' });
  }

  const api = async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;
    // (a change comes from a page of the origin the request was addressed to — the public one, or another name a front
    // proxy serves the site under: request-origin.js)
    if (req.method !== 'GET' && req.headers.origin && req.headers.origin !== publicOrigin &&
        !sameOrigin(req) && !/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(req.headers.origin))
      return reply(res, 403, { error: 'Origine refusée.' });
    if (req.method !== 'GET' && !req.headers.origin) return reply(res, 403, { error: 'Origine requise.' });
    const secure = req.headers.origin?.startsWith('https:') || req.headers['x-forwarded-proto'] === 'https';
    if (p === '/api/account' && req.method === 'GET') {
      const user = session(req);
      // Migrate older cookies scoped to /api before entering a browser port.
      const token = requestToken(req);
      if (user) library.touch(user);
      // (a guest account's session renewed at each visit: its browser is its only way in)
      if (user?.guest) db.prepare('UPDATE sessions SET expires_at=? WHERE token_hash=? AND expires_at<?').run(Date.now() + GUEST_SESSION_MS, sha256(token), Date.now() + GUEST_SESSION_MS - 24 * 60 * 60 * 1000);
      // (the player's lists come with the answer — the library is ordered at once —, and whether the page shows the
      // administration's button)
      return reply(res, 200, { user: user ? publicUser(user) : null, ...(user ? { favorites: favoritesOf(user.id), hidden: library.hiddenOf(user.id) } : {}) }, user ? { 'Set-Cookie': [cookie(token, secure, Math.floor((user.guest ? GUEST_SESSION_MS : SESSION_MS) / 1000)), `${COOKIE}=; Path=/api; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`] } : {});
    }
    if (p.startsWith('/api/account/google/')) return googleRoute(req, res, url, secure);
    // the player's favourite games: listed, starred (PUT) and unstarred (DELETE) one by one; each answer is the list
    const fav = /^\/api\/account\/favorites(?:\/([^/]+))?$/.exec(p);
    if (fav) {
      const user = session(req); if (!user) return reply(res, 401, { error: 'Connexion requise.' });
      if (!fav[1] && req.method === 'GET') return reply(res, 200, { favorites: favoritesOf(user.id) });
      if (!fav[1] || !['PUT', 'DELETE'].includes(req.method)) return reply(res, 405, { error: 'Méthode refusée.' });
      if (limited(req, 'favorite', 120, 60_000)) return reply(res, 429, { error: 'Trop de tentatives. Réessaie plus tard.' });
      const game = fav[1]; // (a game id needs no escaping: GAME)
      if (!GAME.test(game)) return reply(res, 404, { error: 'Jeu introuvable.' });
      if (req.method === 'DELETE') db.prepare('DELETE FROM favorites WHERE user_id=? AND game_id=?').run(user.id, game);
      else {
        // (a game no longer in the catalog stays removable; only the catalog's can be added, a few hundred at most)
        if (!knownGame(game)) return reply(res, 404, { error: 'Jeu introuvable.' });
        if (db.prepare('SELECT COUNT(*) n FROM favorites WHERE user_id=?').get(user.id).n >= MAX_FAVORITES) return reply(res, 409, { error: 'Trop de favoris.' });
        db.prepare('INSERT OR IGNORE INTO favorites(user_id,game_id,created_at) VALUES(?,?,?)').run(user.id, game, Date.now());
        library.starred(user.id, game);
      }
      return reply(res, 200, { favorites: favoritesOf(user.id) });
    }
    if (p === '/api/account/register' && req.method === 'POST') {
      if (limited(req, 'register', 5, 15 * 60_000)) return reply(res, 429, { error: 'Trop de tentatives. Réessaie plus tard.' });
      const body = await jsonBody(req), username = String(body?.username ?? '').trim().toLowerCase(), password = body?.password;
      if (!USERNAME.test(username)) return reply(res, 400, { error: 'Identifiant : 3 à 32 caractères, lettres, chiffres, point, tiret ou souligné.' });
      if (typeof password !== 'string' || password.length < 10 || password.length > 128) return reply(res, 400, { error: 'Le mot de passe doit contenir de 10 à 128 caractères.' });
      // (a guest account: named — the same account, its games and saves kept —; else a new one)
      const me = session(req), guest = !!me?.guest;
      const hash = await passwordHash(password), user = { id: guest ? me.id : randomUUID(), username };
      try {
        if (guest) db.prepare('UPDATE users SET username=?, password_hash=?, guest=0 WHERE id=?').run(username, hash, me.id);
        else db.prepare('INSERT INTO users(id,username,password_hash,created_at) VALUES(?,?,?,?)').run(user.id, username, hash, Date.now());
      } catch (e) { if (e.code === 'ERR_SQLITE_ERROR' || String(e).includes('UNIQUE')) return reply(res, 409, { error: 'Cet identifiant est déjà pris.' }); throw e; }
      signedUp(req, user, 'password');
      return signIn(req, res, user, secure);
    }
    if (p === '/api/account/login' && req.method === 'POST') {
      if (limited(req, 'login', 10, 60_000)) return reply(res, 429, { error: 'Trop de tentatives. Réessaie plus tard.' });
      const body = await jsonBody(req), username = String(body?.username ?? '').trim().toLowerCase(), password = body?.password;
      const user = USERNAME.test(username) ? db.prepare('SELECT * FROM users WHERE username=?').get(username) : null;
      const valid = typeof password === 'string' && password.length <= 128 && await verifyPassword(password, user?.password_hash ?? await passwordHash('invalid-password'));
      if (!user || !valid) return reply(res, 401, { error: 'Identifiant ou mot de passe incorrect.' });
      return signIn(req, res, user, secure);
    }
    if (p === '/api/account/logout' && req.method === 'POST') {
      const token = requestToken(req);
      if (token) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(sha256(token));
      return reply(res, 200, { ok: true }, { 'Set-Cookie': [cookie('', secure, 0), `${COOKIE}=; Path=/api; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`] });
    }
    if (p === '/api/account/password' && req.method === 'POST') {
      const user = session(req); if (!user) return reply(res, 401, { error: 'Connexion requise.' });
      if (user.guest) return reply(res, 409, { error: 'Choisis d’abord un nom pour ton compte.' });
      if (limited(req, 'password', 5, 15 * 60_000)) return reply(res, 429, { error: 'Trop de tentatives.' });
      const body = await jsonBody(req), oldPassword = body?.oldPassword, newPassword = body?.newPassword;
      if (typeof newPassword !== 'string' || newPassword.length < 10 || newPassword.length > 128) return reply(res, 400, { error: 'Le nouveau mot de passe doit contenir de 10 à 128 caractères.' });
      const record = db.prepare('SELECT password_hash FROM users WHERE id=?').get(user.id);
      // (an account made with Google sets its first password without one)
      if (!record || (record.password_hash && (typeof oldPassword !== 'string' || !await verifyPassword(oldPassword, record.password_hash)))) return reply(res, 403, { error: 'Mot de passe actuel incorrect.' });
      db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(await passwordHash(newPassword), user.id);
      db.prepare('DELETE FROM sessions WHERE user_id=? AND token_hash<>?').run(user.id, sha256(requestToken(req)));
      return reply(res, 200, { ok: true });
    }
    if (p === '/api/account' && req.method === 'DELETE') {
      const user = session(req); if (!user) return reply(res, 401, { error: 'Connexion requise.' });
      const body = await jsonBody(req);
      const record = db.prepare('SELECT password_hash FROM users WHERE id=?').get(user.id);
      if (!record) return reply(res, 403, { error: 'Mot de passe incorrect.' });
      // (without a password — an account made with Google — its name typed again confirms; a guest account, which has no
      // name the player knows, its own word: `guest`)
      if (user.guest ? body?.guest !== true : !record.password_hash ? body?.username !== user.username : typeof body?.password !== 'string' || !await verifyPassword(body.password, record.password_hash))
        return reply(res, 403, { error: record.password_hash ? 'Mot de passe incorrect.' : 'Saisis ton identifiant pour confirmer.' });
      db.exec('BEGIN IMMEDIATE');
      try { removeAccount(user.id); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
      library.changed(); onGone();
      return reply(res, 200, { ok: true }, { 'Set-Cookie': [cookie('', secure, 0), `${COOKIE}=; Path=/api; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`] });
    }
    // (hidden games, a code entered, the administration: library.js)
    if (await library.route(req, res, p, { session, reply, limited, limitedKey, readJson: jsonBody, sendBackup: sendBytes, secure, createGuest: () => createGuest(secure), publicUser, codeUsed })) return;
    if (!p.startsWith('/api/cloud')) return reply(res, 404, { error: 'Introuvable.' });
    const user = session(req); if (!user) return reply(res, 401, { error: 'Connexion requise.' });
    const scope = req.headers['x-orthros-player-scope'];
    if (scope && scope !== sha256(user.id).slice(0, 24)) return reply(res, 401, { error: 'Le compte actif a changé. Relance le jeu depuis ton compte.' });
    if (p === '/api/cloud' && req.method === 'GET') {
      const rows = db.prepare(`SELECT b.game_id game, b.version, b.hash, b.size, b.created_at updatedAt
        FROM backups b JOIN (SELECT game_id, MAX(version) version FROM backups WHERE user_id=? GROUP BY game_id) h
        ON h.game_id=b.game_id AND h.version=b.version WHERE b.user_id=? ORDER BY b.game_id`).all(user.id, user.id);
      // (a shared profile's row says which copies it merged — `merged`: the page's first sync under it, cloud-sync.js —,
      // a merged per-version copy's, the profile it went into — `migratedTo`: kept, readable, no longer written)
      const merges = mergesOf(user.id), into = new Map();
      for (const [key, names] of merges) for (const n of names) if (n !== key) into.set(n, key);
      return reply(res, 200, { games: rows.map((r) => ({ ...r, ...(merges.has(r.game) ? { merged: merges.get(r.game) } : {}), ...(into.has(r.game) ? { migratedTo: into.get(r.game) } : {}) })) });
    }
    const m = /^\/api\/cloud\/([^/]+)(?:\/(history|[0-9]+)(?:\/(restore))?)?$/.exec(p);
    if (!m || !GAME.test(m[1]) || !allowedGame(m[1]) || (m[3] && m[2] === 'history')) return reply(res, 404, { error: 'Jeu introuvable.' });
    const game = m[1], tail = m[2], action = m[3];
    // (a version's own copy, merged into its game's profile: no longer written or deleted under its old key — a page of
    // before, still open, is told where its saves went)
    const movedTo = profileKeyOf(game);
    if (((['PUT', 'DELETE'].includes(req.method) && !tail) || action) && movedTo && movedTo !== game && mergedInto(user.id, movedTo).includes(game)) return reply(res, 410, { error: 'migrated', profileKey: movedTo });
    // (an older version made the account's latest again: copied as its next version — the history keeps every one in
    // between; `X-Orthros-Parent-Hash`, when given, the latest the page knew: another save since, a conflict)
    if (action === 'restore') {
      if (req.method !== 'POST') return reply(res, 405, { error: 'Méthode refusée.' });
      if (limited(req, 'upload', 20, 60_000)) return reply(res, 429, { error: 'Trop d’envois. Réessaie dans une minute.' });
      const parent = req.headers['x-orthros-parent-hash'] === undefined ? null : String(req.headers['x-orthros-parent-hash']);
      db.exec('BEGIN IMMEDIATE');
      try {
        const head = db.prepare('SELECT hash,version FROM backups WHERE user_id=? AND game_id=? ORDER BY version DESC LIMIT 1').get(user.id, game);
        const row = db.prepare('SELECT hash,data FROM backups WHERE user_id=? AND game_id=? AND version=?').get(user.id, game, Number(tail));
        if (!row || !head) { db.exec('ROLLBACK'); return reply(res, 404, { error: 'Sauvegarde introuvable.' }); }
        if (parent !== null && parent !== head.hash) { db.exec('ROLLBACK'); return reply(res, 409, { error: 'Une autre sauvegarde existe en ligne.', remoteHash: head.hash }); }
        if (head.hash === row.hash) { db.exec('ROLLBACK'); return reply(res, 200, { hash: row.hash, version: head.version, unchanged: true }); }
        const stored = storeVersion(user.id, game, row.data, row.hash);
        if (stored.error) { db.exec('ROLLBACK'); return reply(res, stored.status, { error: stored.error }); }
        db.exec('COMMIT');
        return reply(res, 201, { hash: row.hash, version: stored.version, from: Number(tail) });
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    }
    if (req.method === 'GET' && tail === 'history') {
      const rows = db.prepare('SELECT version,hash,size,created_at createdAt FROM backups WHERE user_id=? AND game_id=? ORDER BY version DESC LIMIT 20').all(user.id, game);
      return reply(res, 200, { versions: rows });
    }
    if (req.method === 'GET') {
      const row = tail ? db.prepare('SELECT * FROM backups WHERE user_id=? AND game_id=? AND version=?').get(user.id, game, Number(tail))
        : db.prepare('SELECT * FROM backups WHERE user_id=? AND game_id=? ORDER BY version DESC LIMIT 1').get(user.id, game);
      return row ? sendBytes(res, row) : reply(res, 404, { error: 'Sauvegarde introuvable.' });
    }
    if (req.method === 'DELETE' && !tail) {
      // (a shared profile: the versions' copies merged into it go with it)
      for (const n of mergedInto(user.id, game)) db.prepare('DELETE FROM backups WHERE user_id=? AND game_id=?').run(user.id, n);
      db.prepare('DELETE FROM backups WHERE user_id=? AND game_id=?').run(user.id, game);
      return reply(res, 200, { ok: true });
    }
    if (req.method === 'PUT' && !tail) {
      if (limited(req, 'upload', 20, 60_000)) return reply(res, 429, { error: 'Trop d’envois. Réessaie dans une minute.' });
      const parent = String(req.headers['x-orthros-parent-hash'] ?? '');
      if (parent !== 'none' && !HASH.test(parent)) return reply(res, 400, { error: 'Version de départ invalide.' });
      if (Number(req.headers['content-length'] ?? 0) > MAX_BACKUP) return reply(res, 413, { error: 'Sauvegarde trop volumineuse.' });
      const bytes = await readBody(req, MAX_BACKUP);
      if (bytes.length < 20 || bytes[0] !== 0x1f || bytes[1] !== 0x8b) return reply(res, 400, { error: 'Fichier de sauvegarde invalide.' });
      if (!validBackup(bytes, game)) return reply(res, 400, { error: 'Contenu de sauvegarde invalide.' });
      const hash = sha256(bytes);
      // (X-Orthros-Aside: this copy kept in the history, the account's latest staying its latest — a browser's copy about
      // to be replaced by the account's, sent first so that it is never lost: cloud-sync.js keepAside)
      const aside = req.headers['x-orthros-aside'] === '1';
      db.exec('BEGIN IMMEDIATE');
      try {
        const head = db.prepare('SELECT hash,version FROM backups WHERE user_id=? AND game_id=? ORDER BY version DESC LIMIT 1').get(user.id, game);
        const actual = head?.hash ?? 'none';
        if (actual !== parent) { db.exec('ROLLBACK'); return reply(res, 409, { error: 'Une autre sauvegarde existe en ligne.', remoteHash: actual }); }
        if (actual === hash) { db.exec('ROLLBACK'); return reply(res, 200, { hash, unchanged: true }); }
        const stored = storeVersion(user.id, game, bytes, hash);
        if (stored.error) { db.exec('ROLLBACK'); return reply(res, stored.status, { error: stored.error }); }
        let out = { hash, version: stored.version };
        if (aside && head) {
          const latest = db.prepare('SELECT hash,data FROM backups WHERE user_id=? AND game_id=? AND version=?').get(user.id, game, head.version);
          const again = storeVersion(user.id, game, latest.data, latest.hash);
          if (again.error) { db.exec('ROLLBACK'); return reply(res, again.status, { error: again.error }); }
          out = { hash: latest.hash, version: again.version, aside: stored.version };
        }
        db.exec('COMMIT');
        return reply(res, 201, out);
      } catch (e) { db.exec('ROLLBACK'); throw e; }
    }
    return reply(res, 405, { error: 'Méthode refusée.' });
  };
  /**
   * `bytes` (hash `hash`) stored as player `userId`'s next version of `game`, inside the caller's transaction: the
   * account's space made first — its oldest versions go, never a game's latest; the saves are sent automatically while
   * playing, the history is the part that can give way —, the history kept to MAX_HISTORY. { version } or { status, error }.
   */
  function storeVersion(userId, game, bytes, hash) {
    const head = db.prepare('SELECT version FROM backups WHERE user_id=? AND game_id=? ORDER BY version DESC LIMIT 1').get(userId, game);
    const version = (head?.version ?? 0) + 1;
    let bytesUsed = db.prepare('SELECT COALESCE(SUM(size),0) total FROM backups WHERE user_id=?').get(userId).total;
    if (bytesUsed + bytes.length > maxUserBytes) {
      // (the versions' copies merged into a shared profile: history too, their latest included)
      const merged = new Set([...mergesOf(userId)].flatMap(([key, names]) => names.filter((n) => n !== key)));
      const old = db.prepare(`SELECT b.id, b.size, b.game_id, b.version < (SELECT MAX(version) FROM backups x WHERE x.user_id=b.user_id AND x.game_id=b.game_id) older FROM backups b WHERE b.user_id=? ORDER BY b.created_at`).all(userId)
        .filter((r) => r.older || merged.has(r.game_id));
      for (const row of old) {
        if (bytesUsed + bytes.length <= maxUserBytes) break;
        db.prepare('DELETE FROM backups WHERE id=?').run(row.id); bytesUsed -= row.size;
      }
    }
    if (bytesUsed + bytes.length > maxUserBytes) return { status: 413, error: 'Espace cloud plein (512 Mo). Supprime une ancienne copie en ligne.' };
    const siteBytes = db.prepare('SELECT COALESCE(SUM(size),0) total FROM backups').get().total;
    if (siteBytes + bytes.length > MAX_SITE_BYTES) return { status: 507, error: 'L’espace cloud du site est plein.' };
    db.prepare('INSERT INTO backups(user_id,game_id,version,hash,size,created_at,data) VALUES(?,?,?,?,?,?,?)').run(userId, game, version, hash, bytes.length, Date.now(), bytes);
    db.prepare('DELETE FROM backups WHERE user_id=? AND game_id=? AND version<=?').run(userId, game, version - MAX_HISTORY);
    return { version };
  }
  /**
   * The copies each player kept per version, merged into their game's shared profile (docs/profiles.md): once per
   * player, key and copy (profile_migrations records each name's version merged — a version joining the group later, or
   * a copy written since under a name that was not refused, is merged then), at the server's start. `groups`: profile key -> the versions keeping
   * their profile under it (game-catalog.js profileGroups); `settingsOf(key)`: the manifests' profileSettings. For each
   * player with a copy under one of a key's versions (another name than the key's): the latest copy of each version, and
   * the key's own latest when there is one, merged (profile-merge.js — the account's dates: each file's when the copy
   * has it, else the copy's) into the key's next version. The versions' copies stay, readable (the list tells them
   * `migratedTo`), no longer written (410). A merge the account's limits refuse (64 MB, 10,000 files, the player's
   * space, the site's) is not made: told, the versions' copies kept usable, tried again at the next start.
   * @returns {{ merged: number, skipped: number }}
   */
  api.migrateProfiles = (groups, { settingsOf = () => undefined, log = (m) => console.log(m) } = {}) => {
    const out = { merged: 0, skipped: 0 };
    for (const [key, members] of groups) {
      const legacy = members.filter((n) => n !== key);
      if (!legacy.length || !GAME.test(key)) continue;
      // (the players with a copy under one of its versions newer than the one their merge took, or not taken yet)
      const done = new Map(db.prepare('SELECT user_id, sources FROM profile_migrations WHERE profile_key=?').all(key).map((r) => [r.user_id, JSON.parse(r.sources)]));
      const users = new Set(db.prepare(`SELECT user_id, game_id, MAX(version) version FROM backups WHERE game_id IN (${legacy.map(() => '?').join(',')}) GROUP BY user_id, game_id`)
        .all(...legacy).filter((r) => r.version > (done.get(r.user_id)?.[r.game_id]?.version ?? 0)).map((r) => r.user_id));
      for (const userId of users) {
        const why = migrateOne(userId, key, legacy, settingsOf(key));
        if (why) { out.skipped++; log(`account saves: ${key} of user ${userId} not merged (${why}): its versions' copies stay as they are`); } else out.merged++;
      }
    }
    return out;
  };
  /** One player's copies of key's versions (`legacy`) not merged yet merged into it (null), or why not. */
  function migrateOne(userId, key, legacy, settings) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const skip = (why) => { db.exec('ROLLBACK'); return why; };
      const marker = markerOf(userId, key), before = marker ? JSON.parse(marker.sources) : {};
      const latest = db.prepare('SELECT * FROM backups WHERE user_id=? AND game_id=? ORDER BY version DESC LIMIT 1');
      // (the key's latest — the profile as it is —, and each version's copy newer than the one merged before)
      const fresh = legacy.map((n) => latest.get(userId, n)).filter((r) => r && r.version > (before[r.game_id]?.version ?? 0));
      if (!fresh.length) return skip(null);
      const head = latest.get(userId, key) ?? null, rows = [...(head ? [head] : []), ...fresh];
      const sources = [], from = { ...before };
      for (const row of rows) {
        const doc = readBackup(row.data);
        if (!doc) return skip(`${row.game_id} v${row.version} unreadable`);
        sources.push({ label: row.game_id, at: row.created_at, files: doc.files });
        from[row.game_id] = { version: row.version, hash: row.hash };
      }
      const merged = mergeProfiles(sources, { settings }).files;
      const headFiles = head ? sources[rows.indexOf(head)].files : null;
      // (the key's latest holds it all already: nothing to add)
      const same = headFiles && headFiles.length === merged.length && merged.every((f) => { const h = headFiles.find((x) => x.path === f.path); return h && sameData(h.data, f.data); });
      if (!same) {
        if (merged.length > MAX_FILES) return skip(`${merged.length} files`);
        const bytes = gzipSync(JSON.stringify({ format: 'orthros-profile', version: 1, game: key, files: merged.map((f) => ({ path: f.path, data: f.data, ...(Number.isFinite(f.mtime) ? { mtime: f.mtime } : {}) })) }));
        if (bytes.length > MAX_BACKUP) return skip(`${bytes.length} bytes`);
        const used = db.prepare('SELECT COALESCE(SUM(size),0) total FROM backups WHERE user_id=?').get(userId).total;
        if (used + bytes.length > maxUserBytes) return skip('the player\'s space is full');
        if (db.prepare('SELECT COALESCE(SUM(size),0) total FROM backups').get().total + bytes.length > MAX_SITE_BYTES) return skip('the site\'s space is full');
        const version = (head?.version ?? 0) + 1;
        db.prepare('INSERT INTO backups(user_id,game_id,version,hash,size,created_at,data) VALUES(?,?,?,?,?,?,?)').run(userId, key, version, sha256(bytes), bytes.length, Date.now(), bytes);
        db.prepare('DELETE FROM backups WHERE user_id=? AND game_id=? AND version<=?').run(userId, key, version - MAX_HISTORY);
      }
      db.prepare('INSERT INTO profile_migrations(user_id,profile_key,done_at,sources) VALUES(?,?,?,?) ON CONFLICT(user_id,profile_key) DO UPDATE SET done_at=excluded.done_at, sources=excluded.sources').run(userId, key, Date.now(), JSON.stringify(from));
      db.exec('COMMIT');
      return null;
    } catch (e) { try { db.exec('ROLLBACK'); } catch { /* none open */ } return e.message; }
  }
  api.session = session;
  api.namedSession = namedSession;
  /** Whether account `id` still exists, a guest's too. */
  api.exists = (id) => !!db.prepare('SELECT 1 FROM users WHERE id=?').get(id);
  api.library = library;
  /**
   * The accounts merged into another or deleted, for what their players have outside this database (the Minecraft private
   * worlds: minecraft-worlds.js followAccounts; their names: minecraft.js nameRegistry): `all()` those left, `next()` the
   * oldest one, { id, from, into } (null: deleted) —
   * `done(id)` once it has followed —, `listen(fn)`: called when there is a new one.
   */
  api.gone = {
    all: () => db.prepare('SELECT from_id "from", into_id "into" FROM gone_accounts ORDER BY id').all(),
    next: () => db.prepare('SELECT id, from_id "from", into_id "into" FROM gone_accounts ORDER BY id LIMIT 1').get(),
    done: (id) => { db.prepare('DELETE FROM gone_accounts WHERE id=?').run(id); },
    listen: (fn) => { onGone = fn; },
  };
  api.googleEnabled = () => google.enabled();
  api.registerPortToken = (user, installation, token) => {
    db.prepare('DELETE FROM port_tokens WHERE expires_at<=?').run(Date.now());
    db.prepare('INSERT OR REPLACE INTO port_tokens VALUES(?,?,?,?)').run(sha256(token), user.id, installation, Date.now() + SESSION_MS);
  };
  api.ownsPortToken = (user, installation, token) => !!db.prepare('SELECT 1 FROM port_tokens WHERE token_hash=? AND user_id=? AND installation=? AND expires_at>?')
    .get(sha256(token), user.id, installation, Date.now());
  return api;
}
