// Shared snapshots (docs/snapshot.md, stage 3): for a player who has none of their own, the snapshot a new player's
// session took on this server — a headless browser started for it (tools/snapshot-publish.mjs, through the browser
// slots), which published it here. Per game version, language and snapshot key (the page's: Orthros' state-owning
// sources, the version's files, the options that change the machine), with the shared first-launch profile it started
// from (a new player's profile: profile-seed.js) — another one since makes it stale — and, for a version whose new-player
// settings name the display mode (src/vfs/profile-ini.js), the mode its session ran at (a key per mode: the page asks
// with its mode, the publishing session is run at it). Stored compressed (gzip, and brotli for the browsers that take
// it), the two most recent keys per game version, language and mode (MODES_KEPT modes at most); and in pieces (`.brp`:
// PIECE bytes of the snapshot each compressed alone, brotli, their offsets in `.brp.json`) for the page that downloads
// it piece by piece into its store, resumable (src/web/snapshot-fetch.js): each piece goes with Content-Encoding (the
// browser decodes it), made at the publish, or once from the `.br` for a snapshot kept before them. Then made again
// smaller in the background (`.brt`, snapshot-tighten.js: a transform the page undoes, brotli quality 10), for the pages
// that say they can; the first pieces served meanwhile.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PARALLEL } from './snapshot-tighten.js';
import { learnCommand, learnTimeout, WARM_MODE } from './warm-jobs.js';
import { profileIniUsesMode } from '../vfs/profile-ini.js';
import { COMMON_MODES, parseMode } from '../win32/display-modes.js';
import { pipeline } from 'node:stream/promises';

const TIGHTEN = fileURLToPath(new URL('./snapshot-tighten.js', import.meta.url));
/** At a server's start, the latest snapshot of each version, language and mode is made smaller unasked when published this long ago at most. */
const TIGHTEN_AGE_MS = 3 * 86400e3;
const safe = (s) => s.replace(/[^A-Za-z0-9._-]/g, '_');
export const SNAPSHOT_KEY = /^[0-9a-f]{32}$/;
/** Bytes of the snapshot in one piece (measured on BFME1 1.08's 314 MB: 4 MiB pieces alone 92.4 MB, the whole 92.4 MB). */
export const SNAPSHOT_PIECE = 4 << 20;
/** gzipped pieces kept in memory (SnapshotStore.gzipPiece): 32 × ~4.6 MB at most */
const GZ_PIECES = 32;
const PIECE_BR = { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5, [zlib.constants.BROTLI_PARAM_LGWIN]: 22 } };
const brotli = (buf) => new Promise((res, rej) => zlib.brotliCompress(buf, PIECE_BR, (e, out) => (e ? rej(e) : res(out))));
/** Display modes whose snapshots a game version and language keep (the most recent ones). */
const MODES_KEPT = 4;

/**
 * The display mode a publishing session of version manifest `man` runs at for a page's `mode` ("WxH", snapshot-fetch.js):
 * '' when the manifest's new-player settings do not name it (src/vfs/profile-ini.js); else that mode when a player's
 * machine lists it (display-modes.js: a common mode, or the game's own display); else null — no session could make the
 * page's key.
 */
export function publishMode(man, mode) {
  if (!profileIniUsesMode(man?.newProfileIni)) return '';
  const m = parseMode(mode), d = man.display ?? {};
  return m && (COMMON_MODES.some(([w, h]) => w === m[0] && h === m[1]) || (m[0] === d.width && m[1] === d.height)) ? m.join('x') : null;
}

export class SnapshotStore {
  /** @param {string} dir where they are kept (created) */
  constructor(dir, { keep = 2, tighten = false } = {}) { this.dir = dir; this.keep = keep; this.tightening = tighten ? new Map() : null; this.tightChain = Promise.resolve(); this.puts = new Map(); this.tmpSeq = 0; this.gzPieces = new Map(); }
  /**
   * Piece `i` of `pc` (pieces()) gzipped, for a browser that does not take brotli: decoded and gzipped off the event loop
   * (libuv's threads), the last GZ_PIECES kept (~55 ms of CPU each; any client may ask, again and again).
   */
  async gzipPiece(pc, i, body) {
    const k = `${pc.file}|${pc.meta.at}|${i}`;
    let p = this.gzPieces.get(k);
    if (!p) {
      p = new Promise((res, rej) => zlib.brotliDecompress(body, (e, raw) => (e ? rej(e) : zlib.gzip(raw, { level: 6 }, (e2, gz) => (e2 ? rej(e2) : res(gz))))));
      this.gzPieces.set(k, p); p.catch(() => this.gzPieces.delete(k));
      while (this.gzPieces.size > GZ_PIECES) this.gzPieces.delete(this.gzPieces.keys().next().value);
    } else { this.gzPieces.delete(k); this.gzPieces.set(k, p); }
    return p;
  }
  base(name, lang, key) { return path.join(this.dir, safe(name), `${safe(lang || 'none')}-${key}`); }
  /** What is kept of one ({ bytes, seed, at, gz, br }), or null. */
  meta(name, lang, key) {
    try { return JSON.parse(fs.readFileSync(this.base(name, lang, key) + '.json', 'utf8')); } catch { return null; }
  }
  /**
   * Keep the snapshot in file `src` (moved away): compressed, its record written last (`extra`: what it applies to
   * besides its key — the first-launch profile it started from, the display mode). Older keys of the same game version,
   * language and mode go.
   * The puts of one key run one after the other (a session posts a later snapshot while the first is still being
   * compressed: both wrote the same .tmp files, the second failed with HTTP 500 — 3 times on the live runner in 5 days —
   * after removing the record, which could leave the key with none).
   */
  put(name, lang, key, src, extra = {}) {
    const base = this.base(name, lang, key), prev = this.puts.get(base) ?? Promise.resolve();
    const p = prev.catch(() => {}).then(() => this.putNow(name, lang, key, src, extra));
    this.puts.set(base, p);
    const forget = () => { if (this.puts.get(base) === p) this.puts.delete(base); };
    p.then(forget, forget);
    return p;
  }
  async putNow(name, lang, key, src, extra) {
    const base = this.base(name, lang, key);
    fs.mkdirSync(path.dirname(base), { recursive: true });
    fs.rmSync(base + '.json', { force: true });
    await pipeline(fs.createReadStream(src), zlib.createGzip({ level: 6 }), fs.createWriteStream(base + '.gz.tmp'));
    await pipeline(fs.createReadStream(src), zlib.createBrotliCompress({ params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5, [zlib.constants.BROTLI_PARAM_LGWIN]: 24 } }), fs.createWriteStream(base + '.br.tmp'));
    const bytes = fs.statSync(src).size;
    fs.renameSync(base + '.gz.tmp', base + '.gz'); fs.renameSync(base + '.br.tmp', base + '.br'); fs.rmSync(src, { force: true });
    const rec = { bytes, gz: fs.statSync(base + '.gz').size, br: fs.statSync(base + '.br').size, at: new Date().toISOString(), ...extra };
    fs.writeFileSync(base + '.json.tmp', JSON.stringify(rec)); fs.renameSync(base + '.json.tmp', base + '.json');
    this.prune(name, lang);
    await this.pieces(name, lang, key).catch(() => null); // (the pieces made now: the first new player does not wait for them)
    this.tighten(name, lang, key);
    return rec;
  }
  /**
   * The snapshot in pieces: { file (.brp), offsets (piece i: [offsets[i], offsets[i + 1]) of it), piece (SNAPSHOT_PIECE),
   * bytes, meta } — made from the `.br` the first time (each piece compressed alone, on libuv's threads), or null.
   */
  pieces(name, lang, key) {
    const base = this.base(name, lang, key), m = this.meta(name, lang, key);
    if (!m) return Promise.resolve(null);
    const id = `${base}|${m.at}`;
    this.making ??= new Map();
    if (this.making.has(id)) return this.making.get(id);
    // (a temporary file of its own: the start's piecesAll and a publish's put may build two `at`s of a key at once)
    const tmp = `${base}.brp.${process.pid}-${++this.tmpSeq}.tmp`;
    const done = (async () => {
      try {
        const idx = JSON.parse(fs.readFileSync(base + '.brp.json', 'utf8'));
        if (idx.at === m.at && Array.isArray(idx.sums) && fs.statSync(base + '.brp').size === idx.offsets.at(-1)) return { file: base + '.brp', offsets: idx.offsets, sums: idx.sums, piece: idx.piece, bytes: m.bytes, meta: m };
      } catch { /* not made yet */ }
      // (`sums`: each piece's CRC-32 of its decoded bytes — the page checks every piece against its index's before keeping it)
      const offsets = [0], sums = [];
      const piece = async (buf) => { sums.push(zlib.crc32(buf)); const c = await brotli(buf); offsets.push(offsets.at(-1) + c.length); return c; };
      // (pipeline: a stream's own error — its `.br` gone since its index was read, a full disk — ends this making, never the
      // process: unhandled, it brought the whole server down)
      await pipeline(fs.createReadStream(base + '.br'), zlib.createBrotliDecompress(), async function* (decoded) {
        let pending = Buffer.alloc(0);
        for await (const chunk of decoded) {
          pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
          while (pending.length >= SNAPSHOT_PIECE) { yield await piece(pending.subarray(0, SNAPSHOT_PIECE)); pending = pending.subarray(SNAPSHOT_PIECE); }
        }
        if (pending.length) yield await piece(pending);
      }, fs.createWriteStream(tmp));
      fs.renameSync(tmp, base + '.brp');
      fs.writeFileSync(base + '.brp.json.tmp', JSON.stringify({ at: m.at, piece: SNAPSHOT_PIECE, offsets, sums })); fs.renameSync(base + '.brp.json.tmp', base + '.brp.json');
      return { file: base + '.brp', offsets, sums, piece: SNAPSHOT_PIECE, bytes: m.bytes, meta: m };
    })().catch(() => { fs.rmSync(tmp, { force: true }); return null; }).finally(() => this.making.delete(id));
    this.making.set(id, done);
    return done;
  }
  /**
   * The smaller pieces of a snapshot (`.brt`, snapshot-tighten.js) made in a niced child process, one snapshot at a time;
   * a promise of it (null: a store that makes none). Asked again while queued or after it failed: nothing more.
   */
  tighten(name, lang, key) {
    const base = this.base(name, lang, key), m = this.meta(name, lang, key);
    if (!this.tightening || !m) return null;
    const id = `${base}|${m.at}`;
    let p = this.tightening.get(id);
    if (!p) {
      p = this.tightChain = this.tightChain.then(() => new Promise((res) => {
        if (this.meta(name, lang, key)?.at !== m.at || this.tight(base, m.at)) return res();
        const child = spawn('nice', ['-n', '10', process.execPath, TIGHTEN, base], { stdio: ['ignore', 'inherit', 'inherit'], env: { ...process.env, UV_THREADPOOL_SIZE: String(PARALLEL) } });
        child.on('exit', res); child.on('error', res);
      }));
      this.tightening.set(id, p);
    }
    return p;
  }
  /** The smaller pieces of the snapshot `at` at `base`, once made: { file, offsets }, or null. */
  tight(base, at) {
    try {
      const idx = JSON.parse(fs.readFileSync(base + '.brt.idx', 'utf8'));
      return idx.at === at && fs.statSync(base + '.brt').size === idx.offsets.at(-1) ? { file: base + '.brt', offsets: idx.offsets } : null;
    } catch { return null; }
  }
  /** The pieces of every snapshot kept made, one at a time (a server's start: those kept before pieces existed). */
  async piecesAll() {
    let names; try { names = fs.readdirSync(this.dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return; }
    for (const name of names) {
      let files; try { files = fs.readdirSync(path.join(this.dir, name)); } catch { continue; }
      const last = new Map(); // (language and display mode -> its latest snapshot: an older key's is a dead one, no page asks for it)
      for (const f of files) {
        const m = /^(.+)-([0-9a-f]{32})\.json$/.exec(f);
        if (!m || !(await this.pieces(name, m[1], m[2]).catch(() => null))) continue;
        const rec = this.meta(name, m[1], m[2]), at = Date.parse(rec?.at), k = `${m[1]}|${rec?.mode ?? ''}`;
        if (Date.now() - at < TIGHTEN_AGE_MS && !(last.get(k)?.at > at)) last.set(k, { at, key: m[2], lang: m[1] });
      }
      for (const l of last.values()) this.tighten(name, l.lang, l.key);
    }
  }
  /**
   * Only the `keep` most recent keys of a game version, language and display mode — of MODES_KEPT modes at most, WARM_MODE
   * always one of them (the most players' mode: two 404s at other modes would otherwise drop the warm jobs' fresh one,
   * which the queue then does not make again within its retryMs — hours of cold starts for most new players).
   */
  prune(name, lang) {
    const dir = path.join(this.dir, safe(name)), prefix = `${safe(lang || 'none')}-`;
    let recs; try { recs = fs.readdirSync(dir).filter((f) => f.startsWith(prefix) && f.endsWith('.json') && !f.endsWith('.brp.json')); } catch { return; }
    const modeOf = (f) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).mode ?? ''; } catch { return ''; } };
    const byAge = recs.map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs, mode: modeOf(f) })).sort((a, b) => (b.mode === WARM_MODE) - (a.mode === WARM_MODE) || b.t - a.t);
    const perMode = new Map();
    for (const { f, mode } of byAge) {
      const n = perMode.get(mode) ?? 0;
      if (n < this.keep && (n > 0 || perMode.size < MODES_KEPT)) { perMode.set(mode, n + 1); continue; }
      for (const ext of ['.json', '.gz', '.br', '.brp', '.brp.json', '.brt', '.brt.idx']) fs.rmSync(path.join(dir, f.slice(0, -5) + ext), { force: true });
    }
  }
  /** The file to send for an Accept-Encoding header: { file, encoding, size } (brotli when taken), or null. */
  open(name, lang, key, accept = '') {
    const m = this.meta(name, lang, key);
    if (!m) return null;
    const br = /\bbr\b/.test(accept), base = this.base(name, lang, key);
    return br ? { file: base + '.br', encoding: 'br', size: m.br, meta: m } : { file: base + '.gz', encoding: 'gzip', size: m.gz, meta: m };
  }
}

/**
 * The publishing sessions, one at a time: a headless browser opened on this server as a new player of a game version and
 * language (tools/snapshot-publish.mjs, through tools/with-browser-slot.sh: the project's browser budget and the load
 * limit), which posts each snapshot it keeps with its token. The same key is not tried again within `retryMs`.
 */
export class SnapshotJobs {
  constructor({ root, url, logDir, retryMs = 6 * 3600e3, timeoutS = 1500 }) {
    this.root = root; this.url = url; this.logDir = logDir; this.retryMs = retryMs; this.timeoutS = timeoutS;
    this.queue = []; this.running = null; this.tried = new Map(); this.tokens = new Map();
  }
  /**
   * Queue a session for (game version, language, key) unless one ran or is waiting; `mode`: the display mode it runs at
   * ("WxH", publishMode: its page told the screen — the key's own).
   */
  want(name, lang, key, kind = 'publish', { mode = '' } = {}) {
    const id = `${kind === 'publish' ? '' : kind + '|'}${name}|${lang}|${key}`, t = this.tried.get(id);
    if ((t && Date.now() - t < this.retryMs) || this.running?.id === id || this.queue.some((j) => j.id === id)) return false;
    this.queue.push({ id, name, lang, key, kind, mode }); this.next();
    return true;
  }
  /** The job a POST's token belongs to (it must name the same game version, language and key), or null. */
  job(token, name, lang, key) { const j = this.tokens.get(token); return j && j.kind === 'publish' && j.name === name && j.lang === lang && j.key === key ? j : null; }
  /** The learn job of `name` a token belongs to (tools/warm-learn.mjs reports the scenarios it played), or null. */
  learnJob(token, name) { const j = this.tokens.get(token); return j && j.kind === 'learn' && j.name === name ? j : null; }
  next() {
    if (this.running || !this.queue.length) return;
    const j = this.running = this.queue.shift(), token = crypto.randomBytes(16).toString('hex');
    this.tried.set(j.id, Date.now()); this.tokens.set(token, j);
    fs.mkdirSync(this.logDir, { recursive: true });
    const log = fs.openSync(path.join(this.logDir, `publish-${safe(j.name)}-${safe(j.lang || 'none')}.log`), 'w');
    const url = this.url(), scratch = j.kind === 'learn' ? fs.mkdtempSync(path.join(fs.existsSync('/tmp/orthros-scratch') ? '/tmp/orthros-scratch' : os.tmpdir(), 'learn-')) : null;
    const args = scratch ? learnCommand(j.name, url, token, scratch, j.lang) : ['node', 'tools/snapshot-publish.mjs', j.name, '--url', url, '--lang', j.lang, '--key', j.key, '--token', token, ...(j.mode ? ['--screen', j.mode] : [])];
    const timeoutS = scratch ? Math.max(this.timeoutS, learnTimeout(this.root, j.name)) : this.timeoutS;
    const child = spawn(path.join(this.root, 'tools/with-browser-slot.sh'), ['timeout', String(timeoutS), ...args], // (its time: from when it has its browser)
      { cwd: this.root, stdio: ['ignore', log, log] });
    let ended = false;
    const done = () => { if (ended) return; ended = true; fs.closeSync(log); if (scratch) fs.rmSync(scratch, { recursive: true, force: true }); this.tokens.delete(token); this.running = null; this.next(); };
    child.on('exit', done); child.on('error', done);
  }
}

/**
 * The same requests kept in a file for a runner outside this server (tools/snapshot-jobs.mjs): a server that may not
 * start browsers itself — a sandboxed service, with no home nor the shared /tmp of the browser slots — only queues them,
 * each with its token. A request stays two hours (the runner's session posts meanwhile), counted from when that session has
 * its browser (report); the same key is not queued again within `retryMs`, but for one whose session ended without what it was
 * for: `againMs` later, `tries` in all.
 */
export class SnapshotQueue {
  constructor(file, { retryMs = 6 * 3600e3, ttlMs = 2 * 3600e3, max = 32, waitMs = 12 * 3600e3, againMs = 15 * 60e3, tries = 3 } = {}) {
    this.file = file; this.retryMs = retryMs; this.ttlMs = ttlMs; this.max = max; this.waitMs = waitMs; this.againMs = againMs; this.tries = tries;
    try { this.jobs = JSON.parse(fs.readFileSync(file, 'utf8')).jobs ?? []; } catch { this.jobs = []; }
  }
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file + '.tmp', JSON.stringify({ v: 1, jobs: this.jobs })); fs.renameSync(this.file + '.tmp', this.file);
  }
  want(name, lang, key, kind = 'publish', { mode = '' } = {}) {
    const now = Date.now();
    // (a job past its ttl only keeps its key from being queued again within retryMs: one of the same version, language,
    // kind and display mode under another key is moot — a deploy changed the key — and goes (another mode's is not: its
    // key is another one anyway); when full, the oldest past ttl go first: a few deploys a day of 11-16 jobs each must
    // not fill the queue and refuse a player's 404 for hours)
    this.jobs = this.jobs.filter((j) => now - j.at < Math.max(this.ttlMs, this.retryMs)
      && !(this.over(j, now) && j.name === name && j.lang === lang && (j.kind ?? 'publish') === kind && (j.mode ?? '') === mode && j.key !== key));
    const same = this.jobs.find((j) => j.name === name && j.lang === lang && j.key === key && (j.kind ?? 'publish') === kind);
    if (same) { // (wanted still once its session is over — the server restarted under it, a page that crashed, nothing published —: run again, `tries` times in all)
      if (!same.ended || now - same.ended < this.againMs || (same.tries ?? 1) >= this.tries) return false;
      Object.assign(same, { token: crypto.randomBytes(16).toString('hex'), at: now, born: now, tries: (same.tries ?? 1) + 1 }); delete same.ended;
      this.save(); return true;
    }
    if (this.jobs.length >= this.max) {
      const old = this.jobs.filter((j) => this.over(j, now)).sort((a, b) => a.at - b.at);
      const drop = new Set(old.slice(0, this.jobs.length - this.max + 1));
      this.jobs = this.jobs.filter((j) => !drop.has(j));
      if (this.jobs.length >= this.max) return false;
    }
    this.jobs.push({ name, lang, key, kind, ...(mode ? { mode } : {}), token: crypto.randomBytes(16).toString('hex'), at: now, born: now });
    this.save();
    return true;
  }
  /** a job whose session is over or ran out of time */
  over(j, now = Date.now()) { return !!j.ended || now - j.at >= this.ttlMs; }
  /** Whether the job queued for `j` ({ name, lang, key, kind }) may still be done by the runner. */
  pending(j) { const x = this.jobs.find((q) => q.name === j.name && q.lang === j.lang && q.key === j.key && (q.kind ?? 'publish') === (j.kind ?? 'publish')); return !!x && !this.over(x); }
  /**
   * What the runner says of the job of `token` (tools/snapshot-jobs.mjs): 'waiting' for a browser slot — the server is busy —,
   * 'started': its time begins, 'running': as it goes on, 'ended': nothing more will come of its session, whatever it did (its
   * goal not reached, it may be wanted again). While one waits or runs, the time of those behind it has not begun (`waitMs`
   * at most). False: no such job.
   */
  report(token, state, now = Date.now()) {
    const j = this.jobs.find((x) => x.token === token); if (!j) return false;
    if (state === 'waiting' || state === 'running') { for (const x of this.jobs) { x.born ??= x.at; if (!this.over(x, now) && now - x.born < this.waitMs && !(state === 'running' && x === j)) x.at = now; } }
    else if (state === 'started') j.at = now; else if (state === 'ended') j.ended = now; else return false;
    this.save(); return true;
  }
  job(token, name, lang, key) {
    const j = this.jobs.find((x) => x.token === token);
    return j && (j.kind ?? 'publish') === 'publish' && j.name === name && j.lang === lang && j.key === key && !this.over(j) ? j : null;
  }
  learnJob(token, name) {
    const j = this.jobs.find((x) => x.token === token);
    return j && j.kind === 'learn' && j.name === name && !this.over(j) ? j : null;
  }
}
