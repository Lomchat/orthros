// The players' libraries (DECISIONS.md D170): the games each account may play — given by access codes, by groups, or by
// the administrator —, the games a player hid from the home screen, and the administration's API (/api/admin/*, the
// page src/web/admin.html). In the accounts' database (accounts.js hands it over); the server gates the games' data
// with `gamesOf` (server.js `mayPlay`).
//
// A group: a named set of games and its members — a game added to a group later reaches every member. A code: games
// and/or groups, given to whoever enters it (at most `max_uses` players, until `expires_at`, unless disabled); its
// uses are kept (who, when). An administrator (the server's `admins`, by username) has every game.
//
// An invitation link (/?code=…): a visitor without an account gets the code's games in that browser — a guest, known by
// a cookie (`orthros_guest`) that keeps them —, and when they sign in or make an account the guest's codes are entered
// on it, as if typed. A code's `max_uses` counts people: each account, each guest browser not yet signed in (a guest
// who makes an account is not counted twice).
import { randomBytes, randomUUID } from 'node:crypto';

const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // (no 0/O, 1/I/L: read aloud or copied by hand)
const CODE = /^[A-Z0-9]{4,32}$/;
const ID = /^[a-f0-9-]{36}$/;
const GAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const MAX_JSON = 64 * 1024;
const SEEN_EVERY_MS = 5 * 60 * 1000;
const GUEST_COOKIE = 'orthros_guest', GUEST = /^[a-f0-9]{32}$/;
const GUEST_MAX_AGE = 400 * 24 * 60 * 60; // (the longest a browser keeps a cookie)
/** The guest id a request's browser carries (an invitation link's), or null. */
export function guestOf(req) {
  const raw = String(req.headers?.cookie ?? '').split(';').map((x) => x.trim()).find((x) => x.startsWith(`${GUEST_COOKIE}=`));
  const id = raw?.slice(GUEST_COOKIE.length + 1) ?? '';
  return GUEST.test(id) ? id : null;
}
const guestCookie = (id, secure) => `${GUEST_COOKIE}=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${GUEST_MAX_AGE}${secure ? '; Secure' : ''}`;

/** A code as players type it — any case, spaces or dashes — reduced to its letters and digits. */
export const normCode = (s) => String(s ?? '').toUpperCase().replace(/[\s-]+/g, '');
/** A new code: 12 characters of CODE_ALPHABET, shown in groups of four (normCode removes the dashes). */
export function newCode() {
  const bytes = randomBytes(12);
  const chars = [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8)}`;
}

/**
 * @param {import('node:sqlite').DatabaseSync} db the accounts' database
 * @param {{ catalog: () => { id: string, title: string, versions: object[] }[], admins?: string[], shareOrigin?: string | null, now?: () => number }} o
 *   `catalog`: the server's games (their ids, the home's `gameId`), read at each use — a game added appears;
 *   `shareOrigin`: the address invitation links name (the administration's page; else the page's own).
 */
export function createLibrary(db, { catalog, admins = [], shareOrigin = null, now = () => Date.now() }) {
  db.exec(`
    -- (the games a player hid from the home screen: shown only under "Hidden")
    CREATE TABLE IF NOT EXISTS hidden_games (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, game_id TEXT NOT NULL,
      created_at INTEGER NOT NULL, PRIMARY KEY(user_id, game_id)
    );
    -- (a game given to one player: source 'admin', 'code:<code id>')
    CREATE TABLE IF NOT EXISTS user_games (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, game_id TEXT NOT NULL,
      granted_at INTEGER NOT NULL, source TEXT NOT NULL, PRIMARY KEY(user_id, game_id)
    );
    CREATE TABLE IF NOT EXISTS game_groups (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS group_games (
      group_id TEXT NOT NULL REFERENCES game_groups(id) ON DELETE CASCADE, game_id TEXT NOT NULL, PRIMARY KEY(group_id, game_id)
    );
    CREATE TABLE IF NOT EXISTS group_members (
      group_id TEXT NOT NULL REFERENCES game_groups(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      added_at INTEGER NOT NULL, source TEXT NOT NULL, PRIMARY KEY(group_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS group_members_user ON group_members(user_id);
    -- (code: normCode's form, unique; max_uses / expires_at: null, no limit)
    CREATE TABLE IF NOT EXISTS access_codes (
      id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE, label TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL,
      max_uses INTEGER, expires_at INTEGER, disabled INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS code_games (code_id TEXT NOT NULL REFERENCES access_codes(id) ON DELETE CASCADE, game_id TEXT NOT NULL, PRIMARY KEY(code_id, game_id));
    CREATE TABLE IF NOT EXISTS code_groups (
      code_id TEXT NOT NULL REFERENCES access_codes(id) ON DELETE CASCADE, group_id TEXT NOT NULL REFERENCES game_groups(id) ON DELETE CASCADE,
      PRIMARY KEY(code_id, group_id)
    );
    CREATE TABLE IF NOT EXISTS code_uses (
      code_id TEXT NOT NULL REFERENCES access_codes(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      used_at INTEGER NOT NULL, PRIMARY KEY(code_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS library_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    -- (a guest browser's codes, from an invitation link; adopted_by: the account it became — no longer counted apart)
    CREATE TABLE IF NOT EXISTS guest_codes (
      guest_id TEXT NOT NULL, code_id TEXT NOT NULL REFERENCES access_codes(id) ON DELETE CASCADE,
      added_at INTEGER NOT NULL, seen_at INTEGER NOT NULL, adopted_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      PRIMARY KEY(guest_id, code_id)
    );
    CREATE INDEX IF NOT EXISTS guest_codes_code ON guest_codes(code_id);
  `);
  // (when each player was last seen: the administration's list)
  if (!db.prepare("SELECT 1 FROM pragma_table_info('users') WHERE name='last_seen_at'").get()) db.exec('ALTER TABLE users ADD COLUMN last_seen_at INTEGER');
  const adminNames = new Set(admins.map((a) => String(a).trim().toLowerCase()).filter(Boolean));
  const isAdmin = (user) => !!user && adminNames.has(user.username);
  const gameIds = () => new Set(catalog().map((g) => g.id));

  // The accounts that existed before the libraries keep every game of the time (the owner, 2026-12-10): a group of
  // them, once — the administration can take a player out of it, or add a game to it.
  if (!db.prepare("SELECT 1 FROM library_meta WHERE key='migrated'").get()) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const users = db.prepare('SELECT id FROM users').all(), at = now();
      if (users.length) {
        const gid = randomUUID();
        db.prepare('INSERT INTO game_groups(id,name,note,created_at) VALUES(?,?,?,?)').run(gid, 'Premiers joueurs', 'Les comptes créés avant les codes d’accès : tous les jeux de l’époque.', at);
        for (const id of gameIds()) db.prepare('INSERT INTO group_games(group_id,game_id) VALUES(?,?)').run(gid, id);
        for (const u of users) db.prepare("INSERT INTO group_members(group_id,user_id,added_at,source) VALUES(?,?,?,'migration')").run(gid, u.id, at);
      }
      db.prepare("INSERT INTO library_meta(key,value) VALUES('migrated',?)").run(String(at));
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
  }

  // (each player's games, kept until the libraries change — `generation` — or a minute passes)
  let generation = 0;
  const cache = new Map();
  const changed = () => { generation++; cache.clear(); };
  const gamesStmt = db.prepare(`SELECT game_id FROM user_games WHERE user_id=?
    UNION SELECT gg.game_id FROM group_members gm JOIN group_games gg ON gg.group_id=gm.group_id WHERE gm.user_id=?`);
  /** The games player `user` may play: a Set of game ids, or null — every game (an administrator). */
  function gamesOf(user) {
    if (!user) return new Set();
    if (isAdmin(user)) return null;
    const hit = cache.get(user.id), t = now();
    if (hit && hit.until > t) return hit.games;
    const games = new Set(gamesStmt.all(user.id, user.id).map((r) => r.game_id));
    if (cache.size > 5000) cache.clear();
    cache.set(user.id, { games, until: t + 60_000 });
    return games;
  }
  const guestStmt = db.prepare(`SELECT cg.game_id FROM guest_codes g JOIN access_codes c ON c.id=g.code_id JOIN code_games cg ON cg.code_id=c.id
      WHERE g.guest_id=? AND c.disabled=0 AND (c.expires_at IS NULL OR c.expires_at>?)
    UNION SELECT gg.game_id FROM guest_codes g JOIN access_codes c ON c.id=g.code_id JOIN code_groups cr ON cr.code_id=c.id JOIN group_games gg ON gg.group_id=cr.group_id
      WHERE g.guest_id=? AND c.disabled=0 AND (c.expires_at IS NULL OR c.expires_at>?)`);
  /** The games guest `id`'s codes give (codes still valid: not disabled, not expired). */
  function guestGames(id) {
    const key = `guest:${id}`, hit = cache.get(key), t = now();
    if (hit && hit.until > t) return hit.games;
    const games = new Set(guestStmt.all(id, t, id, t).map((r) => r.game_id));
    if (cache.size > 5000) cache.clear();
    cache.set(key, { games, until: t + 60_000 });
    return games;
  }
  /**
   * The games request `req` may play: its player's (`user`, signed in) and its browser's invitation codes' — a Set, or
   * null: every game (an administrator).
   */
  function accessFor(req, user) {
    const own = user ? gamesOf(user) : new Set();
    if (own === null) return null;
    const g = guestOf(req); if (!g) return own;
    const guest = guestGames(g); if (!guest.size) return own;
    touchGuest(g);
    return new Set([...own, ...guest]);
  }
  const guestSeen = new Map();
  function touchGuest(id) {
    const t = now(); if ((guestSeen.get(id) ?? 0) > t - SEEN_EVERY_MS) return;
    if (guestSeen.size > 5000) guestSeen.clear();
    guestSeen.set(id, t); db.prepare('UPDATE guest_codes SET seen_at=? WHERE guest_id=?').run(t, id);
  }
  const hiddenOf = (userId) => db.prepare('SELECT game_id FROM hidden_games WHERE user_id=? ORDER BY created_at, game_id').all(userId).map((r) => r.game_id);
  const seen = new Map();
  /** Player `user` seen now (written at most every few minutes). */
  function touch(user) {
    const t = now(); if ((seen.get(user.id) ?? 0) > t - SEEN_EVERY_MS) return;
    seen.set(user.id, t); db.prepare('UPDATE users SET last_seen_at=? WHERE id=?').run(t, user.id);
  }

  // ---------------------------------------------------------------- codes
  const codeRow = (code) => db.prepare('SELECT * FROM access_codes WHERE code=?').get(normCode(code));
  const findCode = (code) => (CODE.test(normCode(code)) ? codeRow(code) : null);
  /** The people a code served: its accounts, and its guest browsers not signed in since. */
  const usesOf = (codeId) => db.prepare('SELECT COUNT(*) n FROM code_uses WHERE code_id=?').get(codeId).n
    + db.prepare('SELECT COUNT(*) n FROM guest_codes WHERE code_id=? AND adopted_by IS NULL').get(codeId).n;
  /** Why code row `c` cannot be entered now (`already`: this person has it — not counted again), or null. */
  function refusal(c, already) {
    if (!c) return { status: 404, error: 'Code inconnu.' };
    if (c.disabled) return { status: 410, error: 'Ce code n’est plus valable.' };
    if (c.expires_at && c.expires_at <= now()) return { status: 410, error: 'Ce code a expiré.' };
    if (!already && c.max_uses !== null && usesOf(c.id) >= c.max_uses) return { status: 410, error: 'Ce code a déjà servi autant de fois que prévu.' };
    return null;
  }
  const guestHas = (guestId, codeId) => !!guestId && !!db.prepare('SELECT 1 FROM guest_codes WHERE guest_id=? AND code_id=?').get(guestId, codeId);
  /**
   * Player `user` enters `code`: its games and groups added to the library (`guestId`: their browser's invitation, the
   * same person — not counted again, the guest's use becomes theirs). Resolves to { added: [game ids new to the
   * library], groups: [group names joined] }, or { error, status } (the message in French, as the accounts API's).
   */
  function redeem(user, code, guestId = null) {
    const c = findCode(code), t = now();
    const why = refusal(c, !!c && (!!db.prepare('SELECT 1 FROM code_uses WHERE code_id=? AND user_id=?').get(c.id, user.id) || guestHas(guestId, c.id)));
    if (why) return why;
    const before = gamesOf(user) ?? gameIds();
    const groups = db.prepare('SELECT g.id, g.name FROM code_groups cg JOIN game_groups g ON g.id=cg.group_id WHERE cg.code_id=?').all(c.id);
    db.exec('BEGIN IMMEDIATE');
    try {
      db.prepare('INSERT OR IGNORE INTO code_uses(code_id,user_id,used_at) VALUES(?,?,?)').run(c.id, user.id, t);
      if (guestHas(guestId, c.id)) db.prepare('UPDATE guest_codes SET adopted_by=? WHERE guest_id=? AND code_id=?').run(user.id, guestId, c.id);
      for (const r of db.prepare('SELECT game_id FROM code_games WHERE code_id=?').all(c.id)) db.prepare('INSERT OR IGNORE INTO user_games(user_id,game_id,granted_at,source) VALUES(?,?,?,?)').run(user.id, r.game_id, t, `code:${c.id}`);
      for (const g of groups) db.prepare('INSERT OR IGNORE INTO group_members(group_id,user_id,added_at,source) VALUES(?,?,?,?)').run(g.id, user.id, t, `code:${c.id}`);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    changed();
    const after = gamesOf(user) ?? gameIds(), known = gameIds();
    return { added: [...after].filter((id) => !before.has(id) && known.has(id)), groups: groups.map((g) => g.name) };
  }

  /**
   * A visitor without an account enters `code` (an invitation link, or the home's window): the code's games for their
   * browser — guest `guestId`, a new one when null. Resolves to { guestId, added, groups } or { error, status }.
   */
  function claim(guestId, code) {
    const c = findCode(code), why = refusal(c, !!c && guestHas(guestId, c.id));
    if (why) return why;
    const id = guestId ?? randomBytes(16).toString('hex'), t = now(), before = guestGames(id);
    db.prepare('INSERT INTO guest_codes(guest_id,code_id,added_at,seen_at) VALUES(?,?,?,?) ON CONFLICT(guest_id,code_id) DO UPDATE SET seen_at=excluded.seen_at').run(id, c.id, t, t);
    changed();
    const known = gameIds(), groups = db.prepare('SELECT g.name FROM code_groups cg JOIN game_groups g ON g.id=cg.group_id WHERE cg.code_id=?').all(c.id).map((g) => g.name);
    return { guestId: id, added: [...guestGames(id)].filter((g) => !before.has(g) && known.has(g)), groups };
  }
  /** Player `user` just signed in (or made their account): their browser's invitation codes entered on the account. */
  function adoptGuest(req, user) {
    const g = guestOf(req); if (!g || !user) return;
    for (const r of db.prepare('SELECT c.code FROM guest_codes gc JOIN access_codes c ON c.id=gc.code_id WHERE gc.guest_id=? AND gc.adopted_by IS NULL').all(g)) {
      try { redeem(user, r.code, g); } catch (e) { console.error('library: an invitation\'s code not entered on the account:', e.message); }
    }
  }

  // ---------------------------------------------------------------- the administration's view
  /** Everything the administration page shows, at once (a few dozen players and codes: one answer). */
  function adminState(me) {
    const players = db.prepare(`SELECT u.id, u.username, u.created_at createdAt, u.last_seen_at lastSeenAt, u.password_hash<>'' password,
        (SELECT email FROM identities i WHERE i.user_id=u.id AND i.provider='google') google,
        (SELECT COUNT(*) FROM sessions s WHERE s.user_id=u.id AND s.expires_at>?) sessions
      FROM users u ORDER BY u.created_at`).all(now());
    const direct = db.prepare('SELECT user_id, game_id, granted_at grantedAt, source FROM user_games').all();
    const members = db.prepare('SELECT group_id, user_id, added_at addedAt, source FROM group_members').all();
    const saves = db.prepare(`SELECT user_id, COUNT(DISTINCT game_id) games, COALESCE(SUM(size),0) bytes, MAX(created_at) latestAt FROM backups GROUP BY user_id`).all();
    const favs = db.prepare('SELECT user_id, COUNT(*) n FROM favorites GROUP BY user_id').all();
    const hidden = db.prepare('SELECT user_id, COUNT(*) n FROM hidden_games GROUP BY user_id').all();
    const uses = db.prepare('SELECT code_id, user_id, used_at usedAt FROM code_uses ORDER BY used_at').all();
    const by = (rows, key) => { const m = new Map(); for (const r of rows) { if (!m.has(r[key])) m.set(r[key], []); m.get(r[key]).push(r); } return m; };
    const directBy = by(direct, 'user_id'), membersBy = by(members, 'user_id'), membersOf = by(members, 'group_id'), usesBy = by(uses, 'code_id'), usesOf = by(uses, 'user_id');
    const one = (rows) => new Map(rows.map((r) => [r.user_id, r]));
    const savesBy = one(saves), favsBy = one(favs), hiddenBy = one(hidden);
    const groupGames = by(db.prepare('SELECT group_id, game_id FROM group_games').all(), 'group_id');
    const codeGames = by(db.prepare('SELECT code_id, game_id FROM code_games').all(), 'code_id');
    const codeGroups = by(db.prepare('SELECT code_id, group_id FROM code_groups').all(), 'code_id');
    const guests = new Map(db.prepare('SELECT code_id, SUM(adopted_by IS NULL) n, SUM(adopted_by IS NOT NULL) adopted, MAX(seen_at) lastAt FROM guest_codes GROUP BY code_id').all().map((r) => [r.code_id, r]));
    return {
      me: me.username, shareOrigin,
      admins: [...adminNames],
      games: catalog(),
      players: players.map((p) => ({ ...p, password: !!p.password, admin: adminNames.has(p.username),
        games: (directBy.get(p.id) ?? []).map((r) => ({ game: r.game_id, grantedAt: r.grantedAt, source: r.source })),
        groups: (membersBy.get(p.id) ?? []).map((r) => ({ group: r.group_id, addedAt: r.addedAt, source: r.source })),
        codes: (usesOf.get(p.id) ?? []).map((r) => ({ code: r.code_id, usedAt: r.usedAt })),
        saves: { games: savesBy.get(p.id)?.games ?? 0, bytes: savesBy.get(p.id)?.bytes ?? 0, latestAt: savesBy.get(p.id)?.latestAt ?? null },
        favorites: favsBy.get(p.id)?.n ?? 0, hidden: hiddenBy.get(p.id)?.n ?? 0 })),
      groups: db.prepare('SELECT id, name, note, created_at createdAt FROM game_groups ORDER BY created_at').all().map((g) => ({ ...g,
        games: (groupGames.get(g.id) ?? []).map((r) => r.game_id), members: (membersOf.get(g.id) ?? []).map((r) => ({ user: r.user_id, addedAt: r.addedAt, source: r.source })) })),
      codes: db.prepare('SELECT id, code, label, created_at createdAt, max_uses maxUses, expires_at expiresAt, disabled FROM access_codes ORDER BY created_at DESC').all().map((c) => ({ ...c,
        disabled: !!c.disabled, games: (codeGames.get(c.id) ?? []).map((r) => r.game_id), groups: (codeGroups.get(c.id) ?? []).map((r) => r.group_id),
        uses: (usesBy.get(c.id) ?? []).map((r) => ({ user: r.user_id, usedAt: r.usedAt })),
        // (the browsers that opened its link without an account — `adopted`: of them, those that made one since)
        guests: { count: guests.get(c.id)?.n ?? 0, adopted: guests.get(c.id)?.adopted ?? 0, lastAt: guests.get(c.id)?.lastAt ?? null } })),
    };
  }
  /** One player's saves and lists (the page's player panel). */
  function playerDetail(id) {
    const user = db.prepare('SELECT id, username FROM users WHERE id=?').get(id); if (!user) return null;
    const saves = db.prepare(`SELECT b.game_id game, b.version, b.size, b.created_at updatedAt, (SELECT COUNT(*) FROM backups x WHERE x.user_id=b.user_id AND x.game_id=b.game_id) versions
      FROM backups b JOIN (SELECT game_id, MAX(version) version FROM backups WHERE user_id=? GROUP BY game_id) h ON h.game_id=b.game_id AND h.version=b.version
      WHERE b.user_id=? ORDER BY b.created_at DESC`).all(id, id);
    const favorites = db.prepare('SELECT game_id FROM favorites WHERE user_id=? ORDER BY created_at').all(id).map((r) => r.game_id);
    return { id, username: user.username, saves, favorites, hidden: hiddenOf(id), access: (() => { const g = gamesOf(user); return g === null ? null : [...g]; })() };
  }

  // ---------------------------------------------------------------- checks of the administration's changes
  const bad = (error, status = 400) => { const e = new Error(error); e.status = status; return e; };
  function gamesList(value) {
    if (value === undefined) return undefined;
    if (!Array.isArray(value) || value.length > 500) throw bad('Liste de jeux invalide.');
    const known = gameIds(), out = [...new Set(value.map(String))];
    for (const g of out) if (!known.has(g)) throw bad(`Jeu inconnu : ${g}`);
    return out;
  }
  function groupsList(value) {
    if (value === undefined) return undefined;
    if (!Array.isArray(value) || value.length > 200) throw bad('Liste de groupes invalide.');
    const out = [...new Set(value.map(String))];
    for (const g of out) if (!db.prepare('SELECT 1 FROM game_groups WHERE id=?').get(g)) throw bad('Groupe inconnu.');
    return out;
  }
  const text = (value, max, what) => {
    if (value === undefined) return undefined;
    if (typeof value !== 'string' || value.trim().length > max) throw bad(`${what} : ${max} caractères au plus.`);
    return value.trim();
  };
  const limit = (value) => {
    if (value === undefined) return undefined;
    if (value === null || value === '') return null;
    const n = Number(value); if (!Number.isInteger(n) || n < 1 || n > 1_000_000) throw bad('Nombre d’utilisations : un entier de 1 à 1 000 000, ou aucune limite.');
    return n;
  };
  const date = (value) => {
    if (value === undefined) return undefined;
    if (value === null || value === '') return null;
    const n = Number(value); if (!Number.isFinite(n) || n <= 0) throw bad('Date d’expiration invalide.');
    return Math.round(n);
  };
  const tx = (fn) => { db.exec('BEGIN IMMEDIATE'); try { const r = fn(); db.exec('COMMIT'); changed(); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } };
  const setGames = (table, key, id, games) => { db.prepare(`DELETE FROM ${table} WHERE ${key}=?`).run(id); for (const g of games) db.prepare(`INSERT INTO ${table}(${key},game_id) VALUES(?,?)`).run(id, g); };

  function createGroup(body) {
    const name = text(body?.name, 48, 'Nom'), note = text(body?.note, 300, 'Note') ?? '', games = gamesList(body?.games ?? []);
    if (!name) throw bad('Donne un nom au groupe.');
    if (db.prepare('SELECT 1 FROM game_groups WHERE name=?').get(name)) throw bad('Un groupe porte déjà ce nom.', 409);
    const id = randomUUID();
    tx(() => { db.prepare('INSERT INTO game_groups(id,name,note,created_at) VALUES(?,?,?,?)').run(id, name, note, now()); setGames('group_games', 'group_id', id, games); });
    return id;
  }
  function updateGroup(id, body) {
    if (!db.prepare('SELECT 1 FROM game_groups WHERE id=?').get(id)) throw bad('Groupe introuvable.', 404);
    const name = text(body?.name, 48, 'Nom'), note = text(body?.note, 300, 'Note'), games = gamesList(body?.games);
    if (name === '') throw bad('Donne un nom au groupe.');
    if (name && db.prepare('SELECT 1 FROM game_groups WHERE name=? AND id<>?').get(name, id)) throw bad('Un groupe porte déjà ce nom.', 409);
    tx(() => {
      if (name !== undefined) db.prepare('UPDATE game_groups SET name=? WHERE id=?').run(name, id);
      if (note !== undefined) db.prepare('UPDATE game_groups SET note=? WHERE id=?').run(note, id);
      if (games) setGames('group_games', 'group_id', id, games);
    });
  }
  function createCode(body) {
    const wanted = body?.code ? normCode(body.code) : null;
    if (wanted !== null && !CODE.test(wanted)) throw bad('Code : 4 à 32 lettres ou chiffres.');
    const games = gamesList(body?.games ?? []), groups = groupsList(body?.groups ?? []);
    if (!games.length && !groups.length) throw bad('Un code donne au moins un jeu ou un groupe.');
    const label = text(body?.label, 120, 'Note') ?? '', maxUses = limit(body?.maxUses) ?? null, expiresAt = date(body?.expiresAt) ?? null;
    let code = wanted;
    for (let i = 0; !code && i < 10; i++) { const c = normCode(newCode()); if (!codeRow(c)) code = c; }
    if (codeRow(code)) throw bad('Ce code existe déjà.', 409);
    const id = randomUUID();
    tx(() => {
      db.prepare('INSERT INTO access_codes(id,code,label,created_at,max_uses,expires_at,disabled) VALUES(?,?,?,?,?,?,0)').run(id, code, label, now(), maxUses, expiresAt);
      setGames('code_games', 'code_id', id, games);
      for (const g of groups) db.prepare('INSERT INTO code_groups(code_id,group_id) VALUES(?,?)').run(id, g);
    });
    return id;
  }
  function updateCode(id, body) {
    if (!db.prepare('SELECT 1 FROM access_codes WHERE id=?').get(id)) throw bad('Code introuvable.', 404);
    const label = text(body?.label, 120, 'Note'), maxUses = limit(body?.maxUses), expiresAt = date(body?.expiresAt), games = gamesList(body?.games), groups = groupsList(body?.groups);
    tx(() => {
      if (label !== undefined) db.prepare('UPDATE access_codes SET label=? WHERE id=?').run(label, id);
      if (maxUses !== undefined) db.prepare('UPDATE access_codes SET max_uses=? WHERE id=?').run(maxUses, id);
      if (expiresAt !== undefined) db.prepare('UPDATE access_codes SET expires_at=? WHERE id=?').run(expiresAt, id);
      if (body?.disabled !== undefined) db.prepare('UPDATE access_codes SET disabled=? WHERE id=?').run(body.disabled ? 1 : 0, id);
      if (games) setGames('code_games', 'code_id', id, games);
      if (groups) { db.prepare('DELETE FROM code_groups WHERE code_id=?').run(id); for (const g of groups) db.prepare('INSERT INTO code_groups(code_id,group_id) VALUES(?,?)').run(id, g); }
    });
  }

  /**
   * The library's routes: the player's hidden games and code (/api/account/hidden[/<game>], /api/account/redeem), and the
   * administration's (/api/admin/...). `io`: the accounts API's { session, reply, readJson, limited, limitedKey, sendBackup, secure }.
   * Returns true when it answered (a promise: the answer may come later).
   */
  async function route(req, res, p, io) {
    const { reply } = io;
    const hid = /^\/api\/account\/hidden(?:\/([^/]+))?$/.exec(p);
    if (hid) {
      const user = io.session(req); if (!user) return reply(res, 401, { error: 'Connexion requise.' }), true;
      if (!hid[1] && req.method === 'GET') return reply(res, 200, { hidden: hiddenOf(user.id) }), true;
      if (!hid[1] || !['PUT', 'DELETE'].includes(req.method)) return reply(res, 405, { error: 'Méthode refusée.' }), true;
      if (io.limited(req, 'hidden', 120, 60_000)) return reply(res, 429, { error: 'Trop de tentatives. Réessaie plus tard.' }), true;
      const game = hid[1];
      if (!GAME.test(game)) return reply(res, 404, { error: 'Jeu introuvable.' }), true;
      if (req.method === 'DELETE') db.prepare('DELETE FROM hidden_games WHERE user_id=? AND game_id=?').run(user.id, game);
      else {
        if (!gameIds().has(game)) return reply(res, 404, { error: 'Jeu introuvable.' }), true;
        // (a favourite is never hidden: un-starred first)
        if (db.prepare('SELECT 1 FROM favorites WHERE user_id=? AND game_id=?').get(user.id, game)) return reply(res, 409, { error: 'Retire d’abord ce jeu de tes favoris.' }), true;
        db.prepare('INSERT OR IGNORE INTO hidden_games(user_id,game_id,created_at) VALUES(?,?,?)').run(user.id, game, now());
      }
      return reply(res, 200, { hidden: hiddenOf(user.id) }), true;
    }
    if (p === '/api/account/redeem') {
      if (req.method !== 'POST') return reply(res, 405, { error: 'Méthode refusée.' }), true;
      const user = io.session(req);
      // (guessing codes: a few tries a quarter of an hour, by address and by player)
      if (io.limited(req, 'redeem', 10, 15 * 60_000) || (user && io.limitedKey(`user:${user.id}`, 'redeem', 20, 60 * 60_000))) return reply(res, 429, { error: 'Trop de tentatives. Réessaie plus tard.' }), true;
      const body = await io.readJson(req, 4096);
      // (a signed-in player: on the account; a visitor: on their browser, kept by its cookie — an invitation link)
      if (user) { const out = redeem(user, body?.code, guestOf(req)); return out.error ? reply(res, out.status, { error: out.error }) : reply(res, 200, out), true; }
      const out = claim(guestOf(req), body?.code);
      if (out.error) return reply(res, out.status, { error: out.error }), true;
      return reply(res, 200, { added: out.added, groups: out.groups, guest: true }, { 'Set-Cookie': guestCookie(out.guestId, io.secure) }), true;
    }
    if (!p.startsWith('/api/admin/') && p !== '/api/admin') return false;
    const me = io.session(req);
    if (!isAdmin(me)) return reply(res, me ? 403 : 401, { error: me ? 'Réservé à l’administration.' : 'Connexion requise.' }), true;
    try {
      const done = () => reply(res, 200, { state: adminState(me) });
      if (p === '/api/admin/state' && req.method === 'GET') return done(), true;
      let m = /^\/api\/admin\/players\/([^/]+)(?:\/(games|saves|groups)\/([^/]+)|\/(logout))?$/.exec(p);
      if (m && ID.test(m[1])) {
        const userId = m[1];
        if (!db.prepare('SELECT 1 FROM users WHERE id=?').get(userId)) return reply(res, 404, { error: 'Joueur introuvable.' }), true;
        if (!m[2] && !m[4] && req.method === 'GET') return reply(res, 200, { player: playerDetail(userId) }), true;
        if (m[4] === 'logout' && req.method === 'POST') { db.prepare('DELETE FROM sessions WHERE user_id=?').run(userId); return done(), true; }
        if (m[2] === 'saves' && req.method === 'GET') {
          const row = db.prepare('SELECT * FROM backups WHERE user_id=? AND game_id=? ORDER BY version DESC LIMIT 1').get(userId, m[3]);
          return row ? io.sendBackup(res, row) : reply(res, 404, { error: 'Sauvegarde introuvable.' }), true;
        }
        if (m[2] === 'games' && ['PUT', 'DELETE'].includes(req.method)) {
          if (req.method === 'PUT') { gamesList([m[3]]); tx(() => db.prepare("INSERT OR IGNORE INTO user_games(user_id,game_id,granted_at,source) VALUES(?,?,?,'admin')").run(userId, m[3], now())); }
          else tx(() => db.prepare('DELETE FROM user_games WHERE user_id=? AND game_id=?').run(userId, m[3]));
          return done(), true;
        }
        if (m[2] === 'groups' && ['PUT', 'DELETE'].includes(req.method)) {
          if (!ID.test(m[3]) || !db.prepare('SELECT 1 FROM game_groups WHERE id=?').get(m[3])) return reply(res, 404, { error: 'Groupe introuvable.' }), true;
          if (req.method === 'PUT') tx(() => db.prepare("INSERT OR IGNORE INTO group_members(group_id,user_id,added_at,source) VALUES(?,?,?,'admin')").run(m[3], userId, now()));
          else tx(() => db.prepare('DELETE FROM group_members WHERE group_id=? AND user_id=?').run(m[3], userId));
          return done(), true;
        }
        return reply(res, 405, { error: 'Méthode refusée.' }), true;
      }
      if (p === '/api/admin/groups' && req.method === 'POST') { createGroup(await io.readJson(req, MAX_JSON)); return done(), true; }
      m = /^\/api\/admin\/groups\/([^/]+)$/.exec(p);
      if (m && ID.test(m[1])) {
        if (req.method === 'PATCH') { updateGroup(m[1], await io.readJson(req, MAX_JSON)); return done(), true; }
        if (req.method === 'DELETE') { tx(() => db.prepare('DELETE FROM game_groups WHERE id=?').run(m[1])); return done(), true; }
        return reply(res, 405, { error: 'Méthode refusée.' }), true;
      }
      if (p === '/api/admin/codes' && req.method === 'POST') { createCode(await io.readJson(req, MAX_JSON)); return done(), true; }
      if (p === '/api/admin/code' && req.method === 'GET') return reply(res, 200, { code: newCode() }), true; // (a suggestion for the form)
      m = /^\/api\/admin\/codes\/([^/]+)$/.exec(p);
      if (m && ID.test(m[1])) {
        if (req.method === 'PATCH') { updateCode(m[1], await io.readJson(req, MAX_JSON)); return done(), true; }
        if (req.method === 'DELETE') { tx(() => db.prepare('DELETE FROM access_codes WHERE id=?').run(m[1])); return done(), true; }
        return reply(res, 405, { error: 'Méthode refusée.' }), true;
      }
      return reply(res, 404, { error: 'Introuvable.' }), true;
    } catch (e) {
      if (e.status && e.status < 500) return reply(res, e.status, { error: e.message }), true;
      throw e;
    }
  }

  return {
    gamesOf, accessFor, adoptGuest, isAdmin, hiddenOf, touch, route, redeem, claim,
    /** A game starred: no longer hidden (a favourite is never hidden). */
    starred: (userId, game) => db.prepare('DELETE FROM hidden_games WHERE user_id=? AND game_id=?').run(userId, game),
    /** The libraries changed outside this module (an account deleted): the kept answers dropped. */
    changed,
  };
}
