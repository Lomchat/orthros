// Development/serving host: static files (the page, the ES modules of the emulator), manifests,
// and the game folder served read-only with HTTP range requests + a JSON directory listing.
// Sends the COOP/COEP headers required for SharedArrayBuffer and Atomics.wait in the page.
// Usage: node src/server/server.js [--port 8080] [--manifests <dir>] [--games-dir <dir>] [--engines-dir <dir>] [--default <manifest>] [--telemetry <dir>] [--learn <dir>] [--br-cache <dir>|off] [--covers <dir>|off] [--br-cache-bytes N] [--accounts <dir>] [--mmo <dir>] [--profile-seed-quorum N] [--snapshot-jobs | --snapshot-queue] [--no-learn-borrow] [--no-code-share] [--builds <dir>|off]
//   --engines-dir: the installed engine releases of the browser ports (default data/engines/, docs/browser-ports.md)
//   --default: the page starts that game directly (the picker stays reachable with ?menu)
//   --telemetry: the page's per-second measurements (frame rate, frame times, emulated CPU) are appended to
//                <dir>/telemetry-<date>.jsonl, one line per batch, to study the slowdowns seen by a player
//   --learn: the order in which sessions read the game's file blocks is kept there (the prefetch list of later sessions),
//            the GL programs they built and the code regions they translated (both prepared ahead by later sessions),
//            and the small profile files first sessions wrote (shared first-launch profile; --profile-seed-quorum: the
//            distinct sessions that must report a set identical before it is offered, default 2; an operator-made set,
//            seedcanon-<manifest>.json written by tools/ops/profile-seed-make.mjs, is offered first), and the shared snapshots
//            of the games' machines new players start from (docs/snapshot.md, stage 3); --no-learn-borrow: a version's
//            prefetch order without the entries borrowed from other versions' orders for the files they share (borrowedFor);
//            --no-code-share: a version's learned heat and regions without what other versions learned of the same code
//            pages (code-share.js)
//   --br-cache: where /gamez keeps its precompressed transport units (br-cache.js; default <learn>/../brcache, none
//            without --learn; `off`: none), at most --br-cache-bytes of them (default: 1.5 GiB grown to hold the launch sets)
//   --snapshot-jobs: when a page asks for a shared snapshot there is none of, a headless browser session of a new
//            player makes it (tools/snapshot-publish.mjs, one at a time, through the project's browser slots);
//            --snapshot-queue: the request is only queued, in <learn>/snapshots/queue.json, for tools/snapshot-jobs.mjs
//            (a sandboxed server: no browser from it)
//   --warm-jobs: (with --snapshot-jobs or --snapshot-queue) the same jobs queued ahead, one at a time, for every installed
//            Win32 version in each language its players use (then its default one) whose current key has no shared snapshot
//            (a version whose settings name the display mode: at 1920x1080, then at the modes its new players asked for),
//            then a learn session for a version with no learned list (warm-jobs.js); --warm-langs <l,...>: those languages
//            first, wherever a version declares them; --warm-only <manifest,...>: only those versions; --warm-delay <s> (20)
//            before the first look, --warm-every <s> (600) between looks, --warm-poll <s> (60) while a job runs
//   --builds: where the frozen builds of the page's code are kept (build-store.js, docs/builds.md: every page loads all
//            its code from one immutable build, /b/<id>/src/..., picked at its load — the live tree's latest, or the
//            stable one tools/ops/build-channel.mjs pinned); default <learn>/../builds, none without --learn (`off`: none,
//            the pages load the live tree's /src/ as they are)
//   --mmo: where the shared worlds of the versions with an `mmo` entry keep their characters and world state
//            (default <accounts>/mmo; without --accounts there is no shared world: the Orthros account is its identity)
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { BLOCK as LEARN_BLOCK, CHUNK as LEARN_CHUNK, unitOf, HttpBackend } from '../vfs/http-backend.js';
import { launchSummary, launchSet, entryPieces, contentLight, PRE_PLAYABLE, CONTENT_REAL, RELOAD_EXPORT, CONTENT_EXPORT } from '../vfs/launch-set.js';
import { createBrCache } from './br-cache.js';
import { moduleGraph, withPreloads, withEngineModules } from './module-graph.js';
import { PERF_MAX_BYTES, sanitizePerfRecord } from '../shared/perf-record.js';
import { sanitizeGlOverrides } from '../gfx/gl-overrides.js';
import { CAPTURE_POST_MAX_BYTES, sanitizeFlickerRecord } from '../shared/flicker-record.js';
import { REPORT_POST_MAX_BYTES, REPORT_GAP_MS, sanitizeDisplayReport } from '../shared/display-report.js';
import { DRAW_PROBE_POST_MAX_BYTES, sanitizeDrawProbe } from '../shared/draw-probe.js';
import { fromThisMachine } from './request-origin.js';
import { createAccountApi } from './accounts.js';
import { accountBridge, playerScope } from '../ports/openmw/account-bridge.js';
import { portProfileDb } from '../vfs/profile-share.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withDefaults } from './manifest.js';
import { DirWatch } from './dir-watch.js';
import { listGameTree, resolveGameFile, resolveLightFile, DirListings } from './game-files.js';
import { LIGHT_DIR, readLight } from './light-copies.js';
import { isLightContent } from '../vfs/game-tree.js';
import { lightCovers } from './light-covers.js';
import { loadGameCatalog, profileGroups, baseManifests, versionOwners, DEFAULT_GAMES_DIR } from './game-catalog.js';
import { lanUpgrades, acceptWebSocket } from './lan.js';
import { DEFAULT_ENGINES_DIR, engineFile, GOLDSRC_MODULE_TREE, goldsrcEngineFiles, goldsrcInstalled, goldsrcPageFiles, goldsrcModes, goldsrcMapPrecache, mapImageFile, portLaunchUrl, roomsApi, udpRelay } from './ports/goldsrc.js';
import { openmwEngineFiles, openmwInstalled, openmwModes, openmwProxy, openmwWebText, withEngineUrls, withFrameMeter, withInputKeys, withProgressiveView, withQualityTier, withSettingsDefaults, withSharedEngine, withStreaming, withWasmStream } from './ports/openmw.js';
import { CONTENT_PREFIX, engineContent } from './engine-content.js';
import { leanPackages, withLeanPackage } from './ports/openmw-lean.js';
import { re3EngineFiles, re3Installed, re3Modes, re3Module } from './ports/re3.js';
import { clientConfig, clientPage, minecraftApi, minecraftGateway, minecraftInstalled, minecraftModes, minecraftPacks, nameRegistry, namesFile, PROXY_PATH, soundPackFile } from './ports/minecraft.js';
import { minecraftWorlds } from './ports/minecraft-worlds.js';
import { UPLOAD_TOTAL_MS } from './ports/minecraft-world-upload.js';
import { minecraftLan } from './ports/minecraft-lan.js';
import { mmoApi } from './mmo.js';
import { SimLink } from './sim-link.js';
import { programSourceId, ffKeyRegenerable, programRecipe } from '../gfx/program-id.js';
import { SEED_LIMITS, seedPathOk, seedSelect, seedKey, toBase64, fromBase64, seedCanonFile, canonSets } from '../shared/profile-seed.js';
import { RangeHeat } from '../cpu/jit/heat.js';
import { CodeShare, servedHeat, servedRegions } from './code-share.js';
import { snapshotSourcesHash } from './snapshot-sources.js';
import { BuildStore, pageInBuild } from './build-store.js';
import { HotCodeStore, MAX_WIRE, BUSY } from './hot-code-store.js';
/** the longest a browser may take to send its hot pack (~5 MB, one at a time) */
const HOT_PUT_MS = 60_000;
import { BUILD_ID, buildOf, buildUrl } from '../shared/build-path.js';
import { ContentTwins, treePlaces } from './content-twins.js';
import { SnapshotStore, SnapshotJobs, SnapshotQueue, SNAPSHOT_KEY, publishMode } from './snapshot-store.js';
import { Warmer, LearnedScenarios, ModeUse, learnScenarios } from './warm-jobs.js';
import { pipeline } from 'node:stream/promises';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MIME = { '.ttf': 'font/ttf', '.woff2': 'font/woff2', '.woff': 'font/woff', '.zip': 'application/zip', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.bmp': 'image/bmp', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.wasm': 'application/wasm', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8', '.lua': 'text/plain; charset=utf-8' };

export const listTree = (dir) => listGameTree({ folder: dir });
/** A file version's validator (weak: the same for its encoded answers — a brotli body decodes to the same bytes). */
const etagOf = (st) => `W/"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
/** the page's own text files (src/): sent brotli 11 once made (srcBrotli) */
const SRC_TEXT = /\.(m?js|html|css|json|svg|txt)$/;
/** The size of the file at `rel` ('/'-separated, exact names) in a tree of listGameTree, or null. */
const treeFileSize = (tree, rel) => {
  const parts = rel.split('/'), light = parts[0] === LIGHT_DIR; // (a light copy's: its size the file's `light`)
  if (light) parts.shift();
  let node = tree;
  for (let i = 0; i < parts.length - 1; i++) { node = Object.hasOwn(node.dirs, parts[i]) ? node.dirs[parts[i]] : null; if (!node) return null; }
  const f = Object.hasOwn(node.files, parts.at(-1)) ? node.files[parts.at(-1)] : null;
  return !f ? null : light ? f.light ?? null : f.size;
};

export function loadManifests(dir, extra = null) {
  const out = new Map();
  if (fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.json')) continue;
      const m = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      m.folder = path.resolve(dir, m.folder ?? '.');
      if (m.baseFolder) m.baseFolder = path.resolve(dir, m.baseFolder);
      out.set(f.slice(0, -5), withDefaults(m));
    }
  }
  for (const [name, m] of extra ?? []) out.set(name, m); // (manifests given by the caller: `orthros run <folder>`)
  return out;
}

/**
 * Flicker captures the telemetry takes (src/gfx/flicker-capture.js: a session sends one at most): one per session a day,
 * FLICKER_CAPTURES_PER_CLIENT per client network in FLICKER_CLIENT_WINDOW_MS (the address kept in memory for that long
 * only, as the accounts' rate limits do — src/web/privacy.html), FLICKER_CAPTURES_PER_DAY in all (~40 MB): one client
 * cannot spend the day's captures of the others in a burst.
 */
const FLICKER_CAPTURES_PER_DAY = 100, FLICKER_CAPTURES_PER_CLIENT = 2, FLICKER_CLIENT_WINDOW_MS = 15 * 60_000;
/**
 * Draw probes the telemetry takes (src/gfx/draw-probe.js: a session sends one at most, up to DRAW_PROBE_POST_MAX_BYTES):
 * the flicker captures' rules with their own counts — one per session a day, DRAW_PROBES_PER_CLIENT per client network
 * in FLICKER_CLIENT_WINDOW_MS, DRAW_PROBES_PER_DAY in all (~25 MB). A display report's own probe (trigger `report`, the
 * player asked) is counted apart, with the reports' limits: one per report, DISPLAY_REPORTS_PER_CLIENT per client network
 * in that window, DISPLAY_REPORTS_PER_DAY in all.
 */
const DRAW_PROBES_PER_DAY = 100, DRAW_PROBES_PER_CLIENT = 2;
/**
 * Display reports the telemetry takes (a player's "report a display problem": src/shared/display-report.js, up to
 * REPORT_POST_MAX_BYTES each): one per session in REPORT_GAP_MS, DISPLAY_REPORTS_PER_CLIENT per client network in
 * FLICKER_CLIENT_WINDOW_MS (the address kept in memory for that long only), DISPLAY_REPORTS_PER_DAY in all (~60 MB).
 */
const DISPLAY_REPORTS_PER_DAY = 60, DISPLAY_REPORTS_PER_CLIENT = 4;
/** `data` packed by one of zlib's asynchronous calls (null when it fails: sent as it is). */
const compressed = (pack, data, options = {}) => new Promise((resolve) => { pack(data, options, (e, out) => resolve(e ? null : out)); });
/**
 * The build the server serves, for telemetry: the git commit of the tree, '+' when tracked files under src/ differ
 * from it, and the newest modification time of the runtime's files (the page loads src/ directly: an edited tree
 * serves new code without a new commit). Recomputed at most once a minute (`maxAgeMs`: a frozen build's, at its cut).
 */
let versionCache = null;
export function buildVersion(root = ROOT, maxAgeMs = 60000) {
  const now = Date.now();
  if (versionCache && versionCache.root === root && now - versionCache.at < maxAgeMs) return versionCache.value;
  let commit = 'nogit', dirty = false, newest = 0;
  // (--no-optional-locks: the status never writes the index nor takes its lock — the tree may be edited meanwhile)
  const vcs = (...a) => execFileSync('git', ['--no-optional-locks', ...a], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim();
  try { commit = vcs('rev-parse', '--short', 'HEAD') || 'nogit'; dirty = vcs('status', '--porcelain', '--untracked-files=no', '--', 'src') !== ''; } catch { /* not a checkout */ }
  const walk = (d) => {
    let es; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of es) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else if (/\.(m?js|html|css)$/.test(e.name)) { try { const t = fs.statSync(f).mtimeMs; if (t > newest) newest = t; } catch { /* gone */ } }
    }
  };
  walk(path.join(root, 'src'));
  const value = `${commit}${dirty ? '+' : ''}@${newest ? new Date(newest).toISOString().slice(0, 19) + 'Z' : '?'}`;
  versionCache = { root, at: now, value };
  return value;
}

/**
 * A request's path, decoded, when it is safe to route: never a '..' or '.' segment, a backslash or a NUL once decoded
 * (WHATWG URL folds a literal '/../' but leaves '..%2f' and '%5c' encoded, so a decoded path could climb out of the
 * directory a route serves), else null — malformed escapes too.
 */
export function requestPath(pathname) {
  let p; try { p = decodeURIComponent(pathname); } catch { return null; }
  if (p.includes('\\') || p.includes('\0') || p.split('/').some((s) => s === '..' || s === '.')) return null;
  return p;
}

/** `file` is inside the directory `dir` (resolved, a trailing separator: '/srv/orthros2' is not under '/srv/orthros'). */
export const isUnder = (dir, file) => path.resolve(file).startsWith(path.resolve(dir) + path.sep);

export function createServer(opts = {}) {
  const manifestDir = opts.manifests ? path.resolve(opts.manifests) : null;
  const gamesDir = path.resolve(opts.gamesDir ?? DEFAULT_GAMES_DIR);
  const enginesDir = path.resolve(opts.enginesDir ?? DEFAULT_ENGINES_DIR);
  // (the folders' listings the requests resolve paths with, each checked by a stat of its folder: DirListings — the
  // catalog's too: read again at each /api/manifests, it listed Morrowind's and its mods' folders each time, and the home
  // held every player of the server 0.65 s)
  const listings = new DirListings(opts.listingNames);
  const readCatalog = () => manifestDir ? loadManifests(manifestDir, opts.extra) : loadGameCatalog(gamesDir, opts.extra, { enginesDir, memo: listings });
  let manifests = readCatalog();
  // (the game folders' shared bases, `<game>@base`: their files served and listed — /gamez, /game, /api/tree: dataManifest
  // — never a version of the home, of the learned orders or of the jobs that go through `manifests`)
  let bases = baseManifests(manifests);
  /** flicker captures written today (/api/telemetry): their count and sessions; the client networks of the last minutes */
  let flickerCaptures = { day: null, n: 0, sessions: new Set() };
  const flickerClients = new Map(); // (client network -> { n, until })
  /** draw probes written today (/api/telemetry): their count and sessions; the client networks of the last minutes */
  let drawProbes = { day: null, n: 0, sessions: new Set() };
  const drawProbeClients = new Map(); // (client network -> { n, until })
  /** draw probes of display reports (trigger `report`) written today: their count and `session:report id` keys; the client networks */
  let reportProbes = { day: null, n: 0, keys: new Set() };
  const reportProbeClients = new Map(); // (client network -> { n, until })
  /** display reports written today, the sessions' last report times, the client networks of the last minutes */
  let displayReports = { day: null, n: 0 };
  const reportSessions = new Map(), reportClients = new Map(); // (session -> time; client network -> { n, until })
  /** A version's manifest, or a shared base's (game-catalog.js baseManifests). */
  const anyManifest = (id) => manifests.get(id) ?? bases.get(id);
  const trees = new Map(), treeObjs = new Map(), written = new WeakMap();
  // (the catalog read again — at each /api/manifests: a game added appears —, the trees of the manifests that say the
  // same kept: listing a game's tree is a stat of each of its files, all of them ~0.5 s that held every request)
  const refreshCatalog = () => {
    const before = manifests, beforeBases = bases; manifests = readCatalog(); bases = baseManifests(manifests);
    // (a tree marks the files of the versions it requires and of its shared base by their owner — listGameTree: one of
    // those changed, it too)
    const was = (id) => before.get(id) ?? beforeBases.get(id);
    // (each manifest object written out once: 18 versions compared several times a request, 5 ms)
    const text = (m) => { if (!m) return undefined; let t = written.get(m); if (t === undefined) written.set(m, t = JSON.stringify(m)); return t; };
    const same = (id) => !!anyManifest(id) && text(anyManifest(id)) === text(was(id));
    for (const id of [...treeObjs.keys()]) {
      const m = anyManifest(id);
      if (same(id) && (!m.baseOwner || same(m.baseOwner)) && (m.underlayOwners ?? []).every((o) => same(o.manifest) && (!manifests.get(o.manifest)?.baseOwner || same(manifests.get(o.manifest).baseOwner)))) continue;
      forgetTree(id);
    }
  };
  // (the trees' folders watched: dir-watch.js)
  const dirWatch = new DirWatch(opts.dirWatch);
  const forgetTree = (id) => { treeObjs.get(id)?.follow.close(); treeObjs.delete(id); trees.delete(id); };
  // (a game's tree, listed once: again when one of the folders it was listed from changed — a file added, removed or
  // renamed there, a version, a map, an re3 engine release installed, removed or rebuilt while the server runs: its
  // gamefiles/, whose files /game/ and /gamez/ resolve at each request —; told by the file system, dir-watch.js)
  const gameTree = (id, man) => {
    const cached = treeObjs.get(id), contentLight = engineContentLight(man);
    if (cached && cached.contentLight === contentLight && !cached.follow.changed()) return cached.tree;
    // (the files of the versions it requires marked with their owner: the browsers store and fetch them under it; its
    // content files' light copies marked when its engine reads them so — engineContentLight)
    const dirs = [], tree = listGameTree(man, dirs, anyManifest, { contentLight });
    const follow = dirWatch.follow(dirs); // (before the old one is let go: the watches they share stay)
    forgetTree(id);
    treeObjs.set(id, { tree, follow, contentLight });
    return tree;
  };
  /** A tree's bytes (its files', every folder's), summed once per tree object (a tree listed again is a new one). */
  const treeSizes = new WeakMap();
  const treeBytes = (t) => {
    let n = treeSizes.get(t);
    if (n === undefined) { n = 0; for (const f of Object.values(t.files)) n += f.size; for (const d of Object.values(t.dirs)) n += treeBytes(d); treeSizes.set(t, n); }
    return n;
  };
  /** The tree as /api/tree sends it. */
  const gameTreeJson = (id, man) => { const tree = gameTree(id, man); if (!trees.has(id)) trees.set(id, JSON.stringify(tree)); return trees.get(id); };
  /**
   * The tree, brotli or gzip when the browser takes it (a page fetches it at every start and Prepare: 289 KB for
   * Half-Life, 1.3 MB for Morrowind — 2.9 and 13 s at 100 KB/s; brotli 9: 43 KB for Half-Life), made once per tree.
   */
  const treeEncoded = new Map(); // id -> { json, br, gz }
  const sendTree = (req, res, id, man) => sendJsonEncoded(req, res, id, gameTreeJson(id, man), true);
  /**
   * A JSON answer, brotli or gzip when the browser takes it, each made once per text under `key` (sendTree's), off this
   * thread (Morrowind's tree in brotli held every player 0.1 s): who asks meanwhile waits for the same one. Its ETag is
   * the text's: a browser that has it gets a 304. `best`: brotli 11 once made (brotliBest), 9 meanwhile.
   */
  const sendJsonEncoded = async (req, res, key, json, best = false) => {
    const accept = String(req.headers['accept-encoding'] ?? '');
    const c = encodedJson(key, json);
    const type = { 'Content-Type': 'application/json', 'Vary': 'Accept-Encoding', 'ETag': c.etag };
    if (String(req.headers['if-none-match'] ?? '').split(',').some((t) => t.trim() === c.etag)) return send(res, 304, '', type);
    const enc = /\bbr\b/.test(accept) ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : null;
    if (!enc) return send(res, 200, json, type);
    const made = enc === 'br' ? c.br ??= compressed(zlib.brotliCompress, json, brotliOf(json, 9)) : c.gz ??= compressed(zlib.gzip, json);
    if (best && enc === 'br') brotliBest(c);
    const body = await made;
    return !body ? send(res, 200, json, type) : send(res, 200, body, { ...type, 'Content-Encoding': enc, 'Content-Length': body.length });
  };
  const encodedJson = (key, json) => {
    let c = treeEncoded.get(key);
    if (c?.json !== json) treeEncoded.set(key, c = { key, json, br: null, gz: null, best: false, etag: `W/"${crypto.createHash('sha1').update(json).digest('base64url')}"` });
    return c;
  };
  const brotliOf = (json, quality) => ({ params: { [zlib.constants.BROTLI_PARAM_QUALITY]: quality, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: json.length } });
  // (brotli 11 takes ~2 s for 1 MB, off this thread: one at a time — libuv's pool left to the game data —, a text
  // replaced meanwhile skipped)
  let bestTurn = Promise.resolve();
  const brotliBest = (c) => {
    if (c.best) return; c.best = true;
    bestTurn = bestTurn.then(async () => { if (treeEncoded.get(c.key) !== c) return; const out = await compressed(zlib.brotliCompress, c.json, brotliOf(c.json, 11)); if (out) c.br = Promise.resolve(out); });
  };
  /**
   * Files identical by content (content-twins.js, /api/twins): opts.contentTwins — true, or { rate, delayMs, everyMs } —,
   * the hashes kept in opts.learnDir/content-hashes.json. A pass over every version's tree (its files' places: owner
   * marks, the files served — resolved with a listing memo of its own, not the requests') delayMs after the start, then
   * every everyMs: a file added, changed or removed found at the next one.
   */
  const twinOpts = opts.contentTwins ? (typeof opts.contentTwins === 'object' ? opts.contentTwins : {}) : null;
  const twins = twinOpts ? new ContentTwins({ file: opts.learnDir ? path.join(opts.learnDir, 'content-hashes.json') : null, rate: twinOpts.rate, busy: twinOpts.busy, log: twinOpts.log ?? ((m) => console.log(`orthros: ${m}`)) }) : null;
  /** the trees the last pass read, by version: a pass whose trees are all the same objects (none listed again) is skipped */
  const twinTrees = new Map();
  const twinPlaces = function* () {
    const memo = new Map(); twinTrees.clear();
    for (const [id, man] of manifests) { let tree; try { tree = gameTree(id, man); } catch { continue; } twinTrees.set(id, tree); yield* treePlaces(id, tree, (rel) => resolveGameFile(man, rel, memo)); }
  };
  const twinsChanged = async () => {
    if (!twins.passes || twinTrees.size !== manifests.size) return true;
    for (const [id, man] of manifests) { await new Promise((r) => setImmediate(r)); let t = null; try { t = gameTree(id, man); } catch { /* none */ } if (t !== twinTrees.get(id)) return true; }
    return false;
  };
  let twinTimer = null;
  const twinPass = () => {
    twinTimer = null;
    twinsChanged().then((c) => (c ? twins.update(twinPlaces) : null)).catch((e) => console.warn(`orthros: content twins: ${e?.message ?? e}`))
      .finally(() => { if (!twins.stopped) { twinTimer = setTimeout(twinPass, twinOpts.everyMs ?? 30 * 60_000); twinTimer.unref?.(); } });
  };
  const getManifest = (id) => { if (!manifests.has(id) && !manifestDir) refreshCatalog(); return manifests.get(id); };
  // (the players' profiles, one a game unless a version keeps its own — docs/profiles.md: key -> its versions, made once
  // per catalog)
  const profileMaps = new WeakMap();
  const profiles = () => { let g = profileMaps.get(manifests); if (!g) profileMaps.set(manifests, g = profileGroups(manifests)); return g; };
  /**
   * The versions whose copies kept before under their own name a version's profile takes once (profile-share.js):
   * [{ name, saveKey }], the version itself first.
   */
  const profileSourcesOf = (name, man) => {
    const members = profiles().get(man.profileKey ?? name) ?? [name];
    return [name, ...members.filter((n) => n !== name)].map((n) => ({ name: n, saveKey: manifests.get(n)?.saveKey ?? null }));
  };
  /** A manifest whose files are served (/gamez, /game, /api/tree): a version's, or a game's shared base's. */
  // (a base looked up first: getManifest reads the catalog again for an id it does not know)
  const dataManifest = (id) => bases.get(id) ?? getManifest(id) ?? bases.get(id);
  /** A version's owners and the stores they may be in before (/api/manifest(s) `owners`, `ownerLegacy`). */
  const ownersOf = (id, m) => (manifestDir ? { owners: (m.underlayOwners ?? []).map((o) => o.manifest), ownerLegacy: {} } : versionOwners(manifests, id));
  const coverFile = (man) => man.coverPath ?? (man.cover && resolveGameFile(man, man.cover, listings));
  // (the cover's version, in its address: a changed image is fetched again though the browser keeps covers a day)
  const coverStamp = (man) => { try { const f = coverFile(man); if (!f) return null; const st = fs.statSync(f); return `${Math.round(st.mtimeMs).toString(36)}${st.size.toString(36)}`; } catch { return null; } };
  const runtimeOf = (man) => man.runtime ?? 'win32';
  const headers = (extra = {}) => ({
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Cache-Control': 'no-cache',
    ...extra,
  });
  // testing: a slower network (opts.net = { delayMs, bytesPerSec }): each range answered after a round trip, its bytes
  // crossing one link shared by the answers in flight (see SimLink)
  const link = opts.net ? new SimLink(opts.net) : null;
  const viaLink = (res, bytes, go, onStart = null, onProgress = null) => { const cancel = link.send(bytes, go, onStart, onProgress); res.on('close', cancel); };
  const send = (res, code, body, extra) => { res.writeHead(code, headers({ 'Content-Type': 'text/plain; charset=utf-8', ...extra })); res.end(body); };
  /**
   * A whole file's answer when the browser has it already (its validators, revalidated: Cache-Control no-cache): 304,
   * no body. The Win32 page's workers each load their module graph (380 fetches of 150 modules, 8.3 MB per visit,
   * measured): every one of them a revalidation once the browser has the module.
   */
  const notModified = (req, st, etag) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return false;
    const inm = req.headers['if-none-match'];
    if (inm !== undefined) return String(inm).split(',').some((t) => { t = t.trim(); return t === '*' || t.replace(/^W\//, '') === etag.replace(/^W\//, ''); });
    const ims = Date.parse(String(req.headers['if-modified-since'] ?? ''));
    return Number.isFinite(ims) && Math.floor(st.mtimeMs / 1000) * 1000 <= ims;
  };
  const sendNotModified = (res, h) => { const { 'Content-Length': _l, 'Content-Range': _r, ...rest } = h; res.writeHead(304, rest); res.end(); };
  /**
   * A file's bytes piped into a response: a read that fails (a file unreadable for the server's user, one gone between its
   * stat and its open) ends that response, never the process — an unhandled stream error used to bring the whole server
   * down for every game.
   */
  const pipeFile = (res, file, opts) => {
    const s = fs.createReadStream(file, opts);
    s.on('error', (e) => { console.warn(`[serve] ${file}: ${e.code ?? e.message}`); if (!res.headersSent) send(res, 500, 'unreadable'); else res.destroy(); });
    return s.pipe(res);
  };
  const sendFile = (req, res, file, mime, extra = {}) => {
    let st; try { st = fs.statSync(file); } catch { return send(res, 404, 'not found'); }
    if (!st.isFile()) return send(res, 404, 'not found');
    const range = req.headers.range, etag = extra.ETag ?? etagOf(st); // (a frozen build's file: its content's, sendSource)
    const h = headers({ 'Content-Type': mime, 'Accept-Ranges': 'bytes', 'Last-Modified': st.mtime.toUTCString(), 'ETag': etag, ...extra });
    if (!range && notModified(req, st, etag)) return sendNotModified(res, h);
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!m) return send(res, 416, 'bad range', { 'Content-Range': `bytes */${st.size}` });
      let start = m[1] === '' ? Math.max(0, st.size - Number(m[2])) : Number(m[1]);
      let end = m[1] === '' || m[2] === '' ? st.size - 1 : Math.min(Number(m[2]), st.size - 1);
      if (start > end || start >= st.size) return send(res, 416, 'bad range', { 'Content-Range': `bytes */${st.size}` });
      res.writeHead(206, { ...h, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
      if (req.method === 'HEAD') return res.end();
      if (link) { viaLink(res, end - start + 1, () => pipeFile(res, file, { start, end })); return; }
      pipeFile(res, file, { start, end });
      return;
    }
    res.writeHead(200, { ...h, 'Content-Length': st.size });
    if (req.method === 'HEAD') return res.end();
    pipeFile(res, file);
  };
  /**
   * A brotli file sent whole as its decoded content (Content-Encoding: br). No Content-Length: a loader counting the
   * decoded bytes against it (Emscripten's package download) falls back to the decoded size it knows. Its sizes said
   * instead, for a client counting the transfer (download-worker.js fetchEngine: the body comes decoded):
   * X-Orthros-Wire-Length (the brotli bytes) and X-Orthros-Decoded-Length (`decoded`, when known).
   */
  const sendBrotli = (req, res, br, mime, extra = {}, decoded = null) => {
    let st; try { st = fs.statSync(br); } catch { return send(res, 404, 'not found'); }
    const etag = etagOf(st), h = headers({ 'Content-Type': mime, 'Content-Encoding': 'br', 'Last-Modified': st.mtime.toUTCString(), 'ETag': etag, ...extra,
      'X-Orthros-Wire-Length': String(st.size), ...(decoded > 0 ? { 'X-Orthros-Decoded-Length': String(decoded) } : {}) });
    if (notModified(req, st, etag)) return sendNotModified(res, h);
    res.writeHead(200, h);
    if (req.method === 'HEAD') return res.end();
    pipeFile(res, br);
  };
  /**
   * An OpenMW lean package (openmw-lean.js: its brotli file `file`, `decoded` bytes), immutable: brotli only — a browser
   * that takes none gets it decoded here. A range asked is not honored (a 200 is a valid answer to one): the brotli
   * body whole when the client takes br — until 2026-10-28 a range went down the decoding way, 204 MB from the origin
   * for a `Range: bytes=0-0` where the br body is 7.9 MB —, else the decoded package whole (a 206 would still decode up
   * to the range's end; nothing in the tree asks one: the loaders and the download worker fetch it whole).
   */
  const sendLean = (req, res, file, decoded) => {
    const cache = 'public, max-age=31536000, immutable';
    if (/\bbr\b/.test(String(req.headers['accept-encoding'] ?? ''))) return sendBrotli(req, res, file, 'application/octet-stream', { 'Cache-Control': cache, 'Vary': 'Accept-Encoding' }, decoded);
    res.writeHead(200, headers({ 'Content-Type': 'application/octet-stream', 'Cache-Control': cache, 'Vary': 'Accept-Encoding' }));
    if (req.method === 'HEAD') return res.end();
    return void pipeline(fs.createReadStream(file), zlib.createBrotliDecompress(), res).catch(() => res.destroy());
  };
  /**
   * The page's own files (src/, and the pages: no build step, the browser loads the modules as they are): revalidated
   * at each load (Cache-Control no-cache: a new tree is new code at once), 304 when unchanged (sendFile), and a text
   * file sent brotli 11 once made — 0.90 MB for the Win32 page's 3.26 MB of modules where the reverse proxy's gzip
   * makes 1.03 MB (measured, docs/slow-network.md). Made in the background at its first request (brotli 11: a few
   * hundred ms of a core for the largest modules, on libuv's pool), that one sent as it is; kept in memory by the
   * file's size and mtime (the tree's text is ~4 MB, its brotli ~1 MB), checked again once made. A frozen build's file
   * under its content's key (`key`, '#<hash>'): made once for every build that holds those bytes.
   */
  const srcBr = new Map(); // key (file | '#<hash>') -> { size, mtimeMs, br (Buffer | null: not worth it | undefined: being made) }
  let srcBrBytes = 0;
  const SRC_BR_MAX = 64 << 20;
  // (at most SRC_BR_JOBS made at once: a first load's ~150 modules would otherwise fill libuv's 4-thread pool, the game
  // data's reads — /gamez, /api ranges — waiting behind them)
  const SRC_BR_JOBS = 2, srcBrJobs = [];
  let srcBrRunning = 0, srcBrPeak = 0;
  const srcBrPump = () => {
    while (srcBrRunning < SRC_BR_JOBS && srcBrJobs.length) {
      srcBrRunning++; srcBrPeak = Math.max(srcBrPeak, srcBrRunning);
      let once = false;
      srcBrJobs.shift()(() => { if (once) return; once = true; srcBrRunning--; srcBrPump(); });
    }
  };
  const srcBrotli = (file, st, key = file) => {
    const c = srcBr.get(key);
    if (c && c.size === st.size && c.mtimeMs === st.mtimeMs) return c.br ?? null;
    if (c) { srcBrBytes -= c.br?.length ?? 0; srcBr.delete(key); }
    if (st.size > 8 << 20 || st.size < 512) return null; // (small: brotli's gain under a header's size)
    const e = { size: st.size, mtimeMs: st.mtimeMs, br: undefined };
    srcBr.set(key, e);
    srcBrJobs.push((done) => fs.readFile(file, (err, buf) => {
      if (err || buf.length !== st.size) { if (srcBr.get(key) === e) srcBr.delete(key); return done(); }
      zlib.brotliCompress(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length } }, (err2, out) => {
        done();
        let now = null; try { now = fs.statSync(file); } catch { /* gone */ }
        if (err2 || srcBr.get(key) !== e || !now || now.size !== e.size || now.mtimeMs !== e.mtimeMs) { if (srcBr.get(key) === e) srcBr.delete(key); return; }
        e.br = out.length <= buf.length * 0.92 ? out : null;
        srcBrBytes += e.br?.length ?? 0;
        for (const [k, v] of srcBr) { if (srcBrBytes <= SRC_BR_MAX) break; if (v.br) { srcBrBytes -= v.br.length; srcBr.delete(k); } } // (oldest out)
      });
    }));
    srcBrPump();
    return null;
  };
  /**
   * The frozen builds of the page's code (build-store.js, docs/builds.md; opts.buildsDir — null: none, the pages load the
   * live tree's /src/ as they are): every page picks one at its load and loads all its code from it, /b/<id>/src/...,
   * immutable. opts.buildRoot: the tree they are cut from (this server's own; a test's), opts.buildsOptions: the
   * store's (keepMs, settleMs, checkMs...). A store that cannot be made (its folder not writable…) leaves the pages on
   * the live tree, as without one: the server starts all the same.
   */
  let builds = null;
  if (opts.buildsDir) {
    try { builds = new BuildStore({ root: opts.buildRoot ?? ROOT, dir: opts.buildsDir, version: () => buildVersion(opts.buildRoot ?? ROOT, 0), log: opts.buildsLog ?? ((m) => console.log(`orthros: ${m}`)), ...opts.buildsOptions }); } catch (e) { console.warn(`orthros: no frozen builds (${opts.buildsDir}): ${e.message}`); }
  }
  if (builds) setInterval(() => { try { builds.prune(); } catch (e) { console.warn(`orthros: builds: ${e.message}`); } }, 3600e3).unref();
  /** The channel a page asks: ?channel=main (kept in a cookie for the next pages) or ?channel=stable, else the cookie's — 'main' or null (the default). */
  const channelOf = (req, url) => {
    const q = url.searchParams.get('channel');
    if (q === 'main' || q === 'stable') return q === 'main' ? 'main' : null;
    return /(?:^|;\s*)orthros_channel=main(?:;|$)/.test(String(req.headers.cookie ?? '')) ? 'main' : null;
  };
  const channelCookie = (url) => {
    const q = url.searchParams.get('channel');
    return q === 'main' ? { 'Set-Cookie': 'orthros_channel=main; Path=/; Max-Age=2592000; SameSite=Lax' } : q === 'stable' ? { 'Set-Cookie': 'orthros_channel=; Path=/; Max-Age=0; SameSite=Lax' } : {};
  };
  /** The build a page loaded now runs (null without builds). */
  const pageBuild = (req, url) => builds?.served(channelOf(req, url)) ?? null;
  /** A build players can be handed now: the live tree's, the start's, the stable pin. */
  const currentBuild = (b) => !!b && !!builds && (b.id === builds.live?.id || b.id === builds.startBuild?.id || b.id === builds.pin.stable);
  /** The build an /api/ request names (`build=`, src/shared/build-path.js withBuild): undefined when none, null when not kept. */
  const namedBuild = (url) => (!builds || !url.searchParams.has('build') ? undefined : builds.get(url.searchParams.get('build')));
  /** The state-owning sources' hash (/api/snapshot-sources) of build `b` (fixed: computed once), or of the live tree. */
  const sourcesOf = (b) => (b ? (b.sources ??= snapshotSourcesHash(b.dir)) : snapshotSourcesHash(ROOT));
  const IMMUTABLE = 'public, max-age=31536000, immutable';
  // (opts.prewarmSrc: every text file of src/ — of the build pages pick — made at start, in the background two at a time
  // — after a deployment, a restart, the first visitors got the page's modules as they are: the Win32 page's 5.0 MB
  // instead of ~0.85 MB in brotli, measured; the ports' 0.8 MB)
  if (opts.prewarmSrc) setImmediate(() => {
    if (builds) {
      const b = builds.served();
      for (const [rel, hash] of b.files) if (SRC_TEXT.test(rel)) { const f = path.join(b.dir, rel); try { srcBrotli(f, fs.statSync(f), '#' + hash); } catch { /* gone */ } }
      return;
    }
    const walk = (dir) => { let names = []; try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; } for (const d of names) { const f = path.join(dir, d.name); if (d.isDirectory()) walk(f); else if (SRC_TEXT.test(d.name)) { try { srcBrotli(f, fs.statSync(f)); } catch { /* gone */ } } } };
    walk(path.join(ROOT, 'src'));
  });
  /** A file of the page's code: `extra` headers over sendFile's, `key` its brotli's (srcBrotli: a build's file by its content). */
  const sendSource = (req, res, file, mime, extra = {}, key = file) => {
    let st; try { st = fs.statSync(file); } catch { return send(res, 404, 'not found'); }
    if (!st.isFile() || req.headers.range || !SRC_TEXT.test(file)) return sendFile(req, res, file, mime, extra);
    const etag = extra.ETag ?? etagOf(st), vary = { 'Vary': 'Accept-Encoding', ...extra };
    const br = /\bbr\b/.test(String(req.headers['accept-encoding'] ?? '')) && !notModified(req, st, etag) ? srcBrotli(file, st, key) : null;
    if (!br) return sendFile(req, res, file, mime, vary);
    res.writeHead(200, headers({ 'Content-Type': mime, 'Content-Encoding': 'br', 'Content-Length': br.length, 'Last-Modified': st.mtime.toUTCString(), 'ETag': etag, ...vary }));
    res.end(req.method === 'HEAD' ? undefined : br);
  };
  /**
   * The home (src/web/index.html) with a <link rel="modulepreload"> for every module of its static graph's levels 2
   * and deeper (module-graph.js withPreloads): a returning player's browser revalidates each module (no-cache), and
   * found the next level's only once the one before had arrived — 7 levels, a round trip each, before /api/config
   * (the owner's homes of 10-26: 2.1-3.8 s). Measured (tools/check/home-check.mjs --warm, CDP round trip, median of 5, the
   * same tree with --no-home-preload): /api/config asked 4.56 → 3.65 s and the library drawn 5.84 → 4.86 s at 450 ms,
   * 2.10 → 1.66 s and 2.66 → 2.58 s at 200 ms; a first visit at 85 KB/s not slower (3.58 → 3.43 s, drawn 4.50 → 3.99
   * s). The home only: the ports' pages were slower with them (docs/platform-health.md).
   * Its validator is its content's (a module's new import changes the list, not the page's file); recomputed when one
   * of the graph's files changed. opts.homePreload false: the page as it is (a trial's other arm).
   */
  let home = null; // { stamp, files, body, br, etag, mtimeMs }
  const homeStamp = (files) => files.map((f) => { try { const s = fs.statSync(f); return `${s.size}:${s.mtimeMs}`; } catch { return '-'; } }).join(',');
  // (its brotli made at the first request that takes it, off this thread, one for all who wait: pageBrotli)
  const pageBody = (text, mtimeMs) => { const body = Buffer.from(text); return { body, br: null, etag: `W/"h${crypto.createHash('sha1').update(body).digest('hex').slice(0, 20)}"`, mtimeMs }; };
  const pageBrotli = (h) => h.br ??= compressed(zlib.brotliCompress, h.body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT } });
  const homePage = () => {
    if (home && homeStamp(home.files) === home.stamp) return home;
    const file = path.join(ROOT, 'src/web/index.html'), g = moduleGraph(ROOT, file), files = [file, ...g.level.keys()];
    const stamp = homeStamp(files), mtimeMs = Math.max(...files.map((f) => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } }));
    home = { stamp, files, ...pageBody(withPreloads(ROOT, g.text, g.level), mtimeMs) };
    return home;
  };
  /**
   * A frozen build's page `rel` (its home with its preloads, a port's page, a legal page), its code's addresses in the
   * build (pageInBuild): made once per build (the last 32 kept).
   */
  const builtPages = new Map(); // `${id}|${rel}` -> { body, br, etag, mtimeMs }
  const builtPage = (b, rel) => {
    const k = `${b.id}|${rel}`;
    let pg = builtPages.get(k);
    if (!pg) {
      const file = path.join(b.dir, rel), isHome = rel === 'src/web/index.html' && opts.homePreload !== false;
      const g = isHome ? moduleGraph(b.dir, file) : null, text = g ? withEngineModules(b.dir, withPreloads(b.dir, g.text, g.level), g.level) : fs.readFileSync(file, 'utf8');
      builtPages.set(k, pg = pageBody(pageInBuild(text, b.id), Date.parse(b.at) || 0));
      if (builtPages.size > 32) builtPages.delete(builtPages.keys().next().value);
    }
    return pg;
  };
  const sendPageBody = async (req, res, h, extra = {}) => {
    const hd = headers({ 'Content-Type': MIME['.html'], 'Last-Modified': new Date(h.mtimeMs).toUTCString(), 'ETag': h.etag, 'Vary': 'Accept-Encoding', ...extra }), encoded = { ...hd, 'Content-Encoding': 'br' };
    const takes = /\bbr\b/.test(String(req.headers['accept-encoding'] ?? ''));
    if (notModified(req, { mtimeMs: h.mtimeMs }, h.etag)) return sendNotModified(res, takes ? encoded : hd);
    const br = takes ? await pageBrotli(h) : null, body = br ?? h.body;
    res.writeHead(200, { ...(br ? encoded : hd), 'Content-Length': body.length });
    res.end(req.method === 'HEAD' ? undefined : body);
  };
  /**
   * A Minecraft port's client entry page: its release's index.html with Orthros' patch in it (clientPage; pageInBuild for
   * build `b`), made once per release file and build as the other pages (pageBody, sent by sendPageBody), and what the
   * port's page (play.js) brings ahead while the player chooses a name: `preload`, the files that page loads (its scripts,
   * style sheets and font), and `joinPreload`, the code a join loads before its world shows (the client build's
   * join-files.json, then the WebAssembly mesher) — none for a release without that list.
   */
  const mcIndexCache = new Map();
  const mcClientIndex = (f, b) => {
    let st; try { st = fs.statSync(f); } catch { return null; }
    const joinList = path.join(path.dirname(f), 'join-files.json');
    let js = null; try { js = fs.statSync(joinList); } catch { /* a release before r21 */ }
    const k = `${f}|${st.size}:${st.mtimeMs}|${js ? `${js.size}:${js.mtimeMs}` : '-'}|${b?.id ?? ''}`;
    let entry = mcIndexCache.get(k);
    if (!entry) {
      let page = clientPage(fs.readFileSync(f, 'utf8'));
      if (b) page = pageInBuild(page, b.id);
      const preload = [...new Set([...page.matchAll(/(?:src|href)="(?:\.\/)?(static\/[^"]+\.(?:js|css|ttf|woff2))"/g)].map(([, file]) => file))];
      let joinPreload = [];
      try {
        const listed = JSON.parse(fs.readFileSync(joinList, 'utf8'));
        const files = [...(listed.imports ?? []).flatMap(([, , list]) => list), ...listed.files ?? [], 'mesherWasm.js', 'wasm_mesher_bg.wasm'];
        joinPreload = [...new Set(files)].filter((x) => typeof x === 'string' && /^[\w./-]+$/.test(x) && !x.includes('..') && !preload.includes(x) && fs.existsSync(path.join(path.dirname(f), x)));
      } catch { /* none */ }
      entry = { ...pageBody(page, b ? Math.max(st.mtimeMs, Date.parse(b.at) || 0) : st.mtimeMs), preload, joinPreload };
      mcIndexCache.set(k, entry);
      if (mcIndexCache.size > 16) mcIndexCache.delete(mcIndexCache.keys().next().value);
    }
    return entry;
  };
  const mcClientPreload = (man) => {
    const f = engineFile(enginesDir, man.minecraft?.engine, 'app/index.html'), entry = f ? mcClientIndex(f, null) : null;
    return entry ? { preload: entry.preload, joinPreload: entry.joinPreload } : null;
  };
  /** A page of the tree (`rel`, 'src/...'): build `b`'s (null: the live tree's, as it is), `extra` headers. */
  const sendPage = (req, res, rel, b, extra = {}) => {
    if (!b) return sendSource(req, res, path.join(ROOT, rel), MIME['.html'], extra);
    if (!b.files.has(rel)) return send(res, 404, 'not found');
    return sendPageBody(req, res, builtPage(b, rel), extra);
  };
  const sendHome = (req, res, b = null, extra = {}) => {
    if (b) return sendPage(req, res, 'src/web/index.html', b, extra);
    const file = path.join(ROOT, 'src/web/index.html');
    if (opts.homePreload === false || req.headers.range) return sendSource(req, res, file, MIME['.html'], extra);
    let h; try { h = homePage(); } catch { return sendSource(req, res, file, MIME['.html'], extra); }
    return sendPageBody(req, res, h, extra);
  };
  /**
   * An engine release's file, or its precompressed sibling (<file>.br, as releases ship them: OpenMW's 204 MB package is
   * 33 MB) when the browser takes brotli and asks for the whole file (sendBrotli).
   */
  const sendEngineFile = (req, res, file, cache) => {
    const mime = MIME[path.extname(file)] ?? 'application/octet-stream';
    let br = null, st = null;
    try { st = fs.statSync(file); if (fs.statSync(file + '.br').mtimeMs >= st.mtimeMs) br = file + '.br'; } catch { /* none */ }
    if (!br) return sendFile(req, res, file, mime, { 'Cache-Control': cache });
    if (req.headers.range || !/\bbr\b/.test(String(req.headers['accept-encoding'] ?? ''))) return sendFile(req, res, file, mime, { 'Cache-Control': cache, 'Vary': 'Accept-Encoding' });
    sendBrotli(req, res, br, mime, { 'Cache-Control': cache, 'Vary': 'Accept-Encoding' }, st.size);
  };

  /**
   * Learned prefetch order, per manifest: the 1 MiB blocks the game read synchronously in earlier sessions, with the
   * earliest time since its session's first read it was needed ('s' parameter of /gamez requests; prefetch requests,
   * 'p=1', are not counted). /api/prefetch/<manifest> lists them in that order: a new session downloads them in the
   * background (network otherwise idle while the game computes) before the game asks for them. Kept in
   * opts.learnDir/prefetch-<manifest>.json when set. Each block also carries the mask of the 64 KiB pieces sessions
   * read in it (bit i: piece i; absent for blocks learned before masks): a session fetches those pieces ahead of the
   * game — a few pieces of each block is what a run of small random reads needs, not whole blocks. A page marks the
   * moment its game is first playable (a report's `mark`: { kind: 'playable' }, GameData.mark): each block that session
   * had read by then counts it (`pre`), the version the marking sessions (`marks`, kept in playable-<manifest>.json); once
   * one marked, each listed block carries flags (bit 0, launch-set.js PRE_PLAYABLE: read before playable in at least
   * half of them) — the launch set.
   */
  const learned = new Map(); // manifest -> Map("path#block" -> { t, n, mask, pre })
  /** mask of the 64 KiB pieces of a block covered by [a, b) (offsets within the block) */
  const pieceBits = (a, b) => { let m = 0; for (let c = Math.floor(a / LEARN_CHUNK); c * LEARN_CHUNK < b; c++) m |= 1 << c; return m >>> 0; };
  const sessions = new Map(); // session id -> { start, last, seen: Set, marked? }, least recently active first
  const SESSIONS_MAX = opts.sessionsMax ?? 256;
  /**
   * Session `sid`, made if new (each session's `seen` holds a key per block it read — thousands: bounded, the least
   * recently active out — those idle an hour first —, the 6-hour sweep at a thousand sessions let a day of visitors keep
   * hundreds of MB); the most recently active last. Every path that makes a session goes through here.
   */
  const sessionOf = (sid, now = Date.now()) => {
    let ss = sessions.get(sid);
    if (!ss) {
      if (sessions.size >= SESSIONS_MAX) {
        for (const [k, v] of sessions) if (!(now - v.last <= 3600e3)) sessions.delete(k);
        for (const k of sessions.keys()) { if (sessions.size < SESSIONS_MAX) break; sessions.delete(k); }
      }
      sessions.set(sid, ss = { start: now, last: now, seen: new Set() });
    } else { ss.last = now; sessions.delete(sid); sessions.set(sid, ss); }
    return ss;
  };
  const learnFile = (name) => opts.learnDir && path.join(opts.learnDir, `prefetch-${name.replace(/[^A-Za-z0-9._-]/g, '_')}.json`);
  const learnedOf = (name) => {
    let m = learned.get(name);
    if (!m) {
      m = new Map(); learned.set(name, m);
      const f = learnFile(name);
      if (f) try { for (const [k, t, n, mask, pre, by, ph, np, cpre] of JSON.parse(fs.readFileSync(f, 'utf8'))) m.set(k, { t, n, mask: mask ?? undefined, pre: pre || 0, ...(by && typeof by === 'object' ? { by } : {}), ...(ph && typeof ph === 'object' ? { ph } : {}), ...(Number.isFinite(np) ? { np } : {}), ...(cpre > 0 ? { cpre } : {}) }); } catch { /* none yet */ }
    }
    return m;
  };
  // (`cmarks`: the marking sessions whose engine read the content files light — engineContentLight —, the entries' `cpre`
  // those of them that read the block as the file itself before: launch-set.js CONTENT_REAL)
  const playable = new Map(); // manifest -> { marks, by: { [game language]: marks }, cmarks }
  const playableFile = (name) => opts.learnDir && path.join(opts.learnDir, `playable-${name.replace(/[^A-Za-z0-9._-]/g, '_')}.json`);
  const playableOf = (name) => {
    let p = playable.get(name);
    if (!p) {
      p = { marks: 0, by: {}, cmarks: 0 }; playable.set(name, p);
      const f = playableFile(name);
      if (f) try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); p.marks = Number(j.marks) || 0; p.cmarks = Number(j.cmarks) || 0; if (j.by && typeof j.by === 'object') p.by = j.by; } catch { /* none yet */ }
    }
    return p;
  };
  /**
   * The phases of a version's sessions (a page's GameData.phase: a map, a level): each phase's start in the sessions that
   * entered it (ms from their start; the last PHASE_STARTS kept), in phases-<manifest>.json. A block read first in a phase
   * keeps, by phase, the earliest time it was needed from that phase's start (the entry's `ph`): prefetchList places it
   * at its phase's usual start plus that time — each phase's reads together, in the order its load reads them.
   */
  // (clients tell the phases: bounded — PHASES_REPORT per report, PHASES_MAX per version, a new one past it not counted —,
  // and an entry keeps PH_KEYS of them, a known phase each)
  const PHASE_STARTS = 31, PHASES_REPORT = 64, PHASES_MAX = opts.phasesMax ?? 256, PH_KEYS = 16;
  const phaseStarts = new Map(); // manifest -> Map(phase -> [start ms, ...])
  const phasesFile = (name) => opts.learnDir && path.join(opts.learnDir, `phases-${name.replace(/[^A-Za-z0-9._-]/g, '_')}.json`);
  const phasesOf = (name) => {
    let q = phaseStarts.get(name);
    if (!q) {
      q = new Map(); phaseStarts.set(name, q);
      const f = phasesFile(name);
      if (f) try { for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(f, 'utf8')))) if (Array.isArray(v) && q.size < PHASES_MAX) q.set(k, v.filter(Number.isFinite).slice(-PHASE_STARTS)); } catch { /* none yet */ }
    }
    return q;
  };
  /** A phase's usual start: the median of its sessions' starts (a session that jumps to it at once does not move it alone). */
  const phaseStart = (q, phase) => { const s = q.get(phase); if (!s?.length) return null; const o = [...s].sort((a, b) => a - b); return o[Math.floor((o.length - 1) / 2)]; };
  let learnDirty = new Set(), learnTimer = null;
  // (`read`: a session's read changed the order — the launch summaries made from it are made again LAUNCH_STALE_MS later:
  // with players in a game each of their reads made /api/manifests summarize its launch set again, ~100 ms of the
  // server's thread at every home under 20 players, measured; a mark, which makes the launch set, makes them due at once.
  // Either way they go on serving until made again in the background: ownLaunchOf)
  const learnSave = (name, read = false) => {
    for (const c of launches.get(name)?.values() ?? []) { c.stale = true; if (!read) c.at = 0; }
    if (!learnFile(name)) return;
    learnDirty.add(name);
    armLearnTimer();
  };
  // (one timer writes every learned file of the versions changed since the last write: the orders, phases and marks of
  // learnDirty, the places of placesDirty — placeAnnounce)
  let placesDirty = new Set();
  const armLearnTimer = () => {
    learnTimer ??= setTimeout(() => {
      learnTimer = null;
      for (const n of learnDirty) {
        const f = learnFile(n);
        try { fs.writeFileSync(f + '.tmp', JSON.stringify([...learnedOf(n)].map(([k, v]) => (v.cpre ? [k, v.t, v.n, v.mask ?? null, v.pre ?? 0, v.by ?? null, v.ph ?? null, v.np ?? null, v.cpre] : v.ph ? [k, v.t, v.n, v.mask ?? null, v.pre ?? 0, v.by ?? null, v.ph, ...(v.np !== undefined ? [v.np] : [])] : v.pre ? [k, v.t, v.n, v.mask ?? null, v.pre, ...(v.by ? [v.by] : [])] : v.mask === undefined ? [k, v.t, v.n] : [k, v.t, v.n, v.mask])))); fs.renameSync(f + '.tmp', f); } catch { /* next time */ }
        const qf = phasesFile(n), q = phaseStarts.get(n);
        if (qf && q?.size) try { fs.writeFileSync(qf + '.tmp', JSON.stringify(Object.fromEntries(q))); fs.renameSync(qf + '.tmp', qf); } catch { /* next time */ }
        const pf = playableFile(n), pm = playable.get(n);
        if (pm?.marks) try { fs.writeFileSync(pf + '.tmp', JSON.stringify({ marks: pm.marks, ...(Object.keys(pm.by).length ? { by: pm.by } : {}), ...(pm.cmarks ? { cmarks: pm.cmarks } : {}) })); fs.renameSync(pf + '.tmp', pf); } catch { /* next time */ }
      }
      learnDirty = new Set();
      const dirty = placesDirty; placesDirty = new Set();
      for (const n of dirty) placesWrite(n);
    }, opts.learnWriteMs ?? 20000);
    learnTimer.unref?.(); // (does not keep a finished process alive)
  };
  // (`at`: the read's time as the page measured it — a page reporting the reads it served itself, e.g. a browser port)
  const learnRead = (name, rel, start, end, sid, at = null) => {
    if (!sid || sid.length > 40) return;
    const now = Date.now(), ss = sessionOf(sid, now);
    const m = learnedOf(name), t = at ?? now - ss.start;
    // (the session's phase at t: the last one started by then — learnPhases —, one the version counts)
    let ph = null; for (const p of ss.phases ?? []) { if (p[1] <= t) ph = p; else break; }
    const known = ph && phasesOf(name).has(ph[0]);
    // (a content file read as itself by a session whose engine reads it light at its content load — those reads learned
    // under the light copy's path, data-client.js —: a read after that load, its blocks counted apart at the mark —
    // learnMark's cpre, launch-set.js CONTENT_REAL)
    const creal = isLightContent(rel) && !rel.startsWith(LIGHT_DIR + '/') && engineContentLight(getManifest(name) ?? {});
    for (let b = Math.floor(start / LEARN_BLOCK); b * LEARN_BLOCK < end; b++) {
      const k = `${rel}#${b}`;
      const bits = pieceBits(Math.max(start, b * LEARN_BLOCK) - b * LEARN_BLOCK, Math.min(end, (b + 1) * LEARN_BLOCK) - b * LEARN_BLOCK);
      let e = m.get(k);
      if (!e) m.set(k, e = { t, n: 0, mask: 0 });
      e.mask = (e.mask ?? 0) | bits; // (every session's pieces, first read of the block or not)
      const sk = `${name}\0${k}`; // (a session reads the versions its game requires too: each one's blocks its own)
      if (creal) (ss.creal ??= new Set()).add(sk);
      if (ss.seen.has(sk)) continue;
      ss.seen.add(sk);
      e.t = Math.min(e.t, t); e.n++;
      // (`np`: its earliest read before any phase of its session — a block some session needed before a phase began is
      // not placed in that phase: prefetchList)
      if (!ph) e.np = Math.min(e.np ?? Infinity, t);
      else if (known && (e.ph?.[ph[0]] ?? Infinity) > t - ph[1] && (e.ph?.[ph[0]] !== undefined || Object.keys(e.ph ?? {}).length < PH_KEYS)) (e.ph ??= {})[ph[0]] = t - ph[1];
    }
    learnSave(name, true);
  };
  /**
   * Session `sid` of version `name` told its phases so far ([[phase, start]…], a report's `phases`, GameData.phase): kept
   * for its reads (learnRead), each new one's start counted for the version.
   */
  const learnPhases = (name, sid, phases) => {
    if (!sid || sid.length > 40 || !Array.isArray(phases)) return;
    const list = phases.filter((p) => Array.isArray(p) && typeof p[0] === 'string' && p[0].length > 0 && p[0].length <= 64 && Number.isFinite(p[1]) && p[1] >= 0 && p[1] <= 6 * 3600e3)
      .slice(0, PHASES_REPORT).map(([p, t]) => [p, Math.round(t)]).sort((a, b) => a[1] - b[1]);
    if (!list.length) return;
    const ss = sessionOf(sid);
    ss.phases = list;
    const q = phasesOf(name), counted = (ss.phasesCounted ??= new Set());
    for (const [p, t] of list) {
      const key = `${name}\0${p}\0${t}`; if (counted.has(key) || counted.size >= 4 * PHASES_REPORT) continue;
      if (!q.has(p) && q.size >= PHASES_MAX) continue;
      counted.add(key);
      const s = q.get(p) ?? []; s.push(t); q.set(p, s.slice(-PHASE_STARTS));
    }
    learnSave(name, true);
  };
  /**
   * Session `sid` marked version `name` (`kind`): 'playable' counts the blocks it read until now, once a session — and
   * for its game language (`lang`, when the page tells it: a language's own files, e.g. a game's translated texts, are
   * read before playable by that language's sessions only).
   */
  const learnMark = (name, sid, kind, lang = null) => {
    const ss = sessions.get(sid), own = `${name}\0`;
    if (kind !== 'playable' || !ss || ss.marked?.has(name)) return false;
    const keys = [...ss.seen].filter((sk) => sk.startsWith(own));
    if (!keys.length) return false;
    (ss.marked ??= new Set()).add(name); // (once per version: a Windows game marks the versions it requires too)
    const m = learnedOf(name), p = playableOf(name), clight = engineContentLight(getManifest(name) ?? {});
    for (const sk of keys) {
      const e = m.get(sk.slice(own.length)); if (!e) continue;
      e.pre = (e.pre ?? 0) + 1;
      if (lang) { e.by ??= {}; e.by[lang] = (e.by[lang] ?? 0) + 1; }
      if (clight && ss.creal?.has(sk)) e.cpre = (e.cpre ?? 0) + 1;
    }
    p.marks++;
    if (clight) p.cmarks = (p.cmarks ?? 0) + 1;
    if (lang) p.by[lang] = (p.by[lang] ?? 0) + 1;
    learnSave(name);
    return true;
  };
  // (each entry: [path, block, mask (0: unknown), t (ms from its earliest session's first read)], and once a session
  // marked the version playable, flags: bit 0 read before playable in at least half the marking sessions — those of
  // game language `lang` when some of them told it, else all of them)
  // (ORDER_MAX entries: 8192 until 2026-12-25 — a game of 64 000 loose files was at 8 081, what a new session read in play pushed
  // others out of the order's end)
  const ORDER_MAX = 24576;
  const prefetchList = (name, lang = null) => {
    const p = playableOf(name), own = lang && p.by[lang] > 0 ? p.by[lang] : 0, marks = own || p.marks;
    // (a block learned in phases: in the phase of them that usually starts first — learnPhases —, the phases in the
    // order of their usual starts, each one's blocks together in the order its load read them; its time, that start plus
    // its time in the phase. Others: their time)
    const q = phasesOf(name), when = new Map();
    for (const [k, v] of learnedOf(name)) {
      let key = [v.t, '', 0];
      // (only if no session read it before the phase: its earliest read before any phase, `np` — else, learned before
      // `np` was, a time earlier than the phase's first start in any session)
      if (v.ph) for (const [ph, d] of Object.entries(v.ph)) {
        const s = phaseStart(q, ph); if (s === null) continue;
        const before = v.np ?? (v.t < Math.min(...q.get(ph)) ? v.t : Infinity);
        if (before >= s + d && (key[1] === '' || s < key[0] || (s === key[0] && ph < key[1]))) key = [s, ph, d];
      }
      when.set(k, key);
    }
    const order = (a, b) => { const x = when.get(a[0]), y = when.get(b[0]); return x[0] - y[0] || (x[1] < y[1] ? -1 : x[1] > y[1] ? 1 : 0) || x[2] - y[2]; };
    return [...learnedOf(name)].sort(order).slice(0, ORDER_MAX).map(([k, v]) => {
      const w = when.get(k), i = k.lastIndexOf('#'), e = [k.slice(0, i), Number(k.slice(i + 1)), v.mask ?? 0, Math.round(w[0] + w[2])];
      const pre = own ? v.by?.[lang] ?? 0 : v.pre;
      if (marks) e.push((pre && pre * 2 >= marks ? PRE_PLAYABLE : 0) | (v.cpre && p.cmarks && v.cpre * 2 >= p.cmarks ? CONTENT_REAL : 0));
      return e;
    });
  };
  /**
   * Entries borrowed from the learned orders of the other versions, for the files a version shares with them (the same
   * file on disk under the same path: a game's versions over one base, the version another game mounts), appended to
   * the version's own order by /api/prefetch: a phase none of its own sessions reached yet (a first map load after its
   * order was made, a release new on the server) is prefetched from what the other versions' sessions read of the same
   * files there, while the network is idle in the menus. Measured (2026-10-23, docs/startup.md "Borrowed entries"): of
   * the reads a RotWK 2.02 map load waited for in BFME II 1.06's files with no session of its own past the menu, the
   * blocks BFME II 1.09's sessions had read held 35 %; of BFME II 1.09's own, the blocks of BFME II 1.06's order 34 %.
   * Each borrowed entry: [path, block, mask, t (its own version's time), 0] — never in the launch set (a version none of
   * whose sessions marked it playable borrows nothing: its order has no flags to keep the borrowed ones out), after the
   * version's own entries (the most learned first, BORROW_MAX at most, ORDER_MAX with them), each one's file and
   * block once (its own entries' first). Made again after BORROW_STALE_MS (the lists learn meanwhile).
   */
  const BORROW_MAX = 4096, BORROW_STALE_MS = opts.borrowStaleMs ?? 60000;
  const borrowedLists = new Map(); // `${manifest}\0${lang}` -> { at, list }
  // (each version's paths resolved to their file's identity on disk — device, inode, size, time —, kept as long as the
  // lists made with them)
  let fileIds = { at: 0, memo: new Map(), ids: new Map() };
  const fileId = (v, m, rel) => {
    const k = `${v}\0${rel}`; if (fileIds.ids.has(k)) return fileIds.ids.get(k);
    let id = null;
    try { const f = resolveGameFile(m, rel, fileIds.memo); if (f) { const st = fs.statSync(f); id = `${st.dev}:${st.ino}:${st.size}:${st.mtimeMs}`; } } catch { id = null; }
    fileIds.ids.set(k, id); return id;
  };
  const borrowedFor = (name, man, own, lang) => {
    if (opts.learnBorrow === false || !own.some((e) => typeof e[4] === 'number')) return [];
    const key = `${name}\0${lang ?? ''}`, c = borrowedLists.get(key), now = Date.now();
    if (c && now - c.at < BORROW_STALE_MS) return c.list;
    if (now - fileIds.at >= BORROW_STALE_MS) fileIds = { at: now, memo: new Map(), ids: new Map() };
    const seen = new Set();
    for (const [p, b] of own) { const id = !p.startsWith(LIGHT_DIR + '/') && fileId(name, man, p); if (id) seen.add(`${id}#${b}`); }
    const room = Math.min(BORROW_MAX, Math.max(0, ORDER_MAX - own.length)), found = [];
    for (const [other, om] of manifests) {
      // (a version no session taught, here or before: nothing to lend — its order not loaded for nothing)
      if (other === name || !om || !learned.has(other) && !(learnFile(other) && fs.existsSync(learnFile(other)))) continue;
      // (its order made only when it read a file this version shares: the files of its entries compared first)
      const shared = new Map();
      for (const k of learnedOf(other).keys()) {
        const p = k.slice(0, k.lastIndexOf('#'));
        if (shared.has(p)) continue;
        const id = p.startsWith(LIGHT_DIR + '/') ? null : fileId(other, om, p);
        shared.set(p, id && fileId(name, man, p) === id ? id : null);
      }
      if (![...shared.values()].some(Boolean)) continue;
      const list = prefetchList(other, markLang(om, lang));
      for (let i = 0; i < list.length; i++) {
        const [p, b, mask, t] = list[i], id = shared.get(p);
        if (!id) continue;
        const k = `${id}#${b}`; if (seen.has(k)) continue;
        seen.add(k); found.push({ e: [p, b, mask, t, 0], rank: i / list.length });
      }
    }
    // (several versions lending: the entries in the order of their own lists, interleaved by rank — none behind all of
    // another's)
    const list = found.sort((x, y) => x.rank - y.rank).slice(0, room).map((x) => x.e);
    borrowedLists.set(key, { at: now, list });
    return list;
  };
  /**
   * What a version's launch costs (launch-set.js launchSummary: its launch set's bytes, with and without light copies,
   * and their wire bytes — the precompressed units' when made, br-cache.js), for the home: null until a session marked
   * it playable. Made again in the background once its learned order changed, or ten minutes later (the units made
   * meanwhile; ownLaunchOf), the home served the one kept meanwhile. The versions it
   * requires (manifest.extraMounts: the game reads them too) add their own launch sets, each learned from its own
   * sessions (a version none of whose sessions was marked playable adds nothing). Each game language whose sessions
   * marked it has its own (`langs`: the launch set of that language's sessions, prefetchList). A browser port's engine
   * release, downloaded at a first launch, is told apart: `engine` (its wire bytes) and `engineFiles` (its URLs, which
   * "Prepare" fetches too: download-worker.js).
   */
  const launches = new Map(); // manifest -> Map(game language | '' -> { at, tree, v, stale, marks })
  const LAUNCH_STALE_MS = opts.launchStaleMs ?? 30000, LAUNCH_REFRESH_MS = opts.launchRefreshMs ?? 600e3;
  /** Make version `name`'s launch summary for game language `lang` (null: all its sessions'), keep it, return it. */
  const makeLaunch = (name, man, lang, tree = gameTree(name, man)) => {
    let byLang = launches.get(name); if (!byLang) launches.set(name, byLang = new Map());
    let v = null; const marks = playableOf(name).marks;
    try {
      if (marks) {
        const at = unitFile(man);
        v = launchSummary(new HttpBackend(`/game/${name}/`, tree), prefetchList(name, lang), brCache && ((rel, unit) => {
          const f = at(rel); return f ? brCache.size(f.file, f.st, f.light, unit) : null;
        }));
      }
    } catch { v = null; }
    byLang.set(lang ?? '', { at: Date.now(), tree, v, marks });
    return v;
  };
  // (the summaries due, made one version × language per turn of the event loop: a home's request, the br-cache seeder's
  // pass or a /gamez read waits for one at most, not for all — live until 2026-10-27, /api/manifests made them all on
  // its request after ten idle minutes: 0.44-0.67 s median, up to 3.2 s, the requests meanwhile stalled as long)
  const launchesDue = new Map(); // `${name}\0${lang}` -> [name, man, lang, missing: only if none is kept by then]
  let launchTurn = null;
  const launchStep = () => {
    launchTurn = null;
    const first = launchesDue.entries().next().value; if (!first) return;
    launchesDue.delete(first[0]);
    const [name, man, lang, missing] = first[1];
    if (!(missing && launches.get(name)?.has(lang ?? ''))) {
      try { makeLaunch(name, man, lang); } catch { /* left as it was: due again at its next read */ }
    }
    if (launchesDue.size) launchTurn = setImmediate(launchStep);
  };
  /**
   * Version `name`'s launch summary for game language `lang`, as kept: stale-while-revalidate — one older than ten
   * minutes (LAUNCH_REFRESH_MS: the compressed sizes the server comes to know meanwhile), than LAUNCH_STALE_MS after a
   * session's read, at once after a mark (learnSave) or of another tree of the game is served all the same and made
   * again in the background (launchStep). Made on the caller's turn only when there is none yet, or when it is null and
   * the version was marked since (a version just marked playable shows its figure at the next home).
   */
  const ownLaunchOf = (name, man, lang = null) => {
    const c = launches.get(name)?.get(lang ?? ''), tree = gameTree(name, man);
    if (!c || (c.v === null && c.marks !== playableOf(name).marks)) return makeLaunch(name, man, lang, tree);
    if (c.tree !== tree || Date.now() - c.at >= (c.stale ? Math.min(LAUNCH_STALE_MS, LAUNCH_REFRESH_MS) : LAUNCH_REFRESH_MS)) {
      launchesDue.set(`${name}\0${lang ?? ''}`, [name, man, lang]);
      launchTurn ??= setImmediate(launchStep);
    }
    return c.v;
  };
  /** The versions version `name` requires (manifest.extraMounts) that this server has: [[name, manifest]]. */
  const requiredOf = (name, man) => (Array.isArray(man.extraMounts) ? man.extraMounts : []).map((d) => (d?.manifest && d.manifest !== name ? [d.manifest, manifests.get(d.manifest)] : null)).filter((r) => r?.[1]);
  // (the languages some marking sessions told, of this version or of one it requires — those the version declares:
  // markLang; marks kept from before it are left out)
  const marksLangs = (name, man, required) => new Set([name, ...required.map(([rn]) => rn)].flatMap((n) => Object.keys(playableOf(n).by)).filter((l) => markLang(man, l) === l));
  /**
   * Make in the background (launchStep) the summaries launchOf asks for that none is kept of yet — version `name`'s and
   * its required versions', for all sessions and for each marked language: the br-cache seeder's pass (at the start and
   * hourly) calls it, so the first home after a restart finds them all kept instead of making each on its request
   * (1.23 s cold on the live state, 2026-10-27).
   */
  const queueLaunches = (name, man) => {
    if (!playableOf(name).marks) return; // (launchOf asks for nothing more: null)
    const required = requiredOf(name, man);
    for (const lang of [null, ...marksLangs(name, man, required)]) {
      for (const [n, m] of [[name, man], ...required]) {
        if (!launches.get(n)?.has(lang ?? '')) launchesDue.set(`${n}\0${lang ?? ''}`, [n, m, lang, true]);
      }
    }
    if (launchesDue.size) launchTurn ??= setImmediate(launchStep);
  };
  const launchOf = (name, man) => {
    const required = requiredOf(name, man);
    const summed = (lang) => {
      const v = ownLaunchOf(name, man, lang);
      if (!v) return v;
      const sum = { ...v };
      for (const [rn, rm] of required) {
        const r = ownLaunchOf(rn, rm, lang);
        if (r) for (const k of ['bytes', 'lightBytes', 'wire', 'lightWire', 'entries']) sum[k] += r[k];
      }
      return sum;
    };
    const sum = summed(null);
    if (!sum) return sum;
    const langs = marksLangs(name, man, required);
    if (langs.size) sum.langs = Object.fromEntries([...langs].sort().map((l) => [l, summed(l)]));
    // (the engine's own download at a first launch: told apart, a browser that ran it before has it)
    const engine = engineOf(man), reloads = engineReloads(man);
    sum.engine = engine.wire; sum.engineFiles = engine.urls;
    if (reloads) sum.reloads = true;
    if (sum.langs) for (const l of Object.values(sum.langs)) { l.engine = engine.wire; l.engineFiles = engine.urls; if (reloads) l.reloads = true; }
    return sum;
  };
  /**
   * A browser port's engine release: { release, files (what its page loads at a first launch: the home's engine bytes,
   * "Prepare"), page (every file its page may load), tree (its ES module graph's directory, or null) } — none for a
   * Win32 game.
   */
  const portEngine = (man) => {
    if (man.runtime === 'goldsrc' && man.goldsrc) return { release: man.goldsrc.engine, files: goldsrcEngineFiles(man, enginesDir), page: goldsrcPageFiles(man, enginesDir), tree: GOLDSRC_MODULE_TREE };
    if (man.runtime === 're3' && man.re3) { const files = re3EngineFiles(man, enginesDir); return { release: man.re3.engine, files, page: files, tree: null }; }
    if (man.runtime === 'openmw' && man.openmw) { const files = openmwEngineFiles(man, enginesDir); return { release: man.openmw.engine, files, page: files, tree: null }; }
    return { release: null, files: [], page: [], tree: null };
  };
  /**
   * The content URLs of a port's engine files (engine-content.js): { release path: /engines/_c/<sha256>/<name> } for
   * those whose sha256 is known (the others' hashing started: their release URL meanwhile) — what its page
   * (/api/manifest engineUrls, OpenMW's withEngineUrls) and the home's "Prepare" (engineOf) are given alike.
   */
  const engineUrlsOf = (man) => {
    const { release, page, tree } = portEngine(man);
    return release && page.length ? contentFiles.pageUrls(release, page, tree) : {};
  };
  /**
   * A browser port's engine loads a file again in place once it is here (its release.json exports RELOAD_EXPORT): its
   * launch is the light one on every link (launch-set.js lightLaunch; /api/manifests launch.reloads).
   */
  const engineReloads = (man) => { const { release } = portEngine(man); return !!release && contentFiles.exports(release).has(RELOAD_EXPORT); };
  /**
   * A browser port's engine reads its content files light while it loads its content (its release.json exports
   * CONTENT_EXPORT, launch-set.js): its tree marks their light copies (gameTree).
   */
  // (false before the engine files' index exists — a tree listed while the server starts: listed again once it does)
  const engineContentLight = (man) => { if (man.baseOf) return man.baseOf.some((id) => engineContentLight(manifests.get(id) ?? {})); const release = man[man.runtime]?.engine; try { return man.runtime !== 'win32' && typeof release === 'string' && contentFiles.exports(release).has(CONTENT_EXPORT); } catch { return false; } };
  /**
   * A browser port's engine release as its page downloads it at a first launch: { wire (bytes, brotli when served so —
   * sendEngineFile), urls } — none for a Win32 game.
   */
  const engineOf = (man) => {
    const { release, files } = portEngine(man), byContent = engineUrlsOf(man);
    let wire = 0; const urls = [];
    for (const rel of files) {
      const f = engineFile(enginesDir, release, rel); if (!f) continue;
      // (a game of its own loads OpenMW's package without the example world once this server made it: openmw-lean.js)
      const leanable = man.runtime === 'openmw' && rel.endsWith('/openmw.data') && !man.openmw.example;
      const leanUrl = leanable ? lean?.url(release) : null;
      const leanBytes = leanUrl ? lean.size(release) : null;
      if (leanBytes) { wire += leanBytes; urls.push(leanUrl + 'openmw.data'); continue; }
      // (while it is being made: none — "Prepare" would cache the release's own package, which the page stops asking for
      // once the lean one is there; it comes at the first launch, or with a later "Prepare")
      if (leanable && lean?.pending(release)) continue;
      try {
        const st = fs.statSync(f); let n = st.size;
        try { const br = fs.statSync(f + '.br'); if (br.mtimeMs >= st.mtimeMs) n = br.size; } catch { /* none */ }
        wire += n; urls.push(byContent[rel] ?? `/engines/${encodeURIComponent(release)}/${rel}`);
      } catch { /* gone */ }
    }
    return { wire, urls };
  };

  /**
   * Precompressed transport units (br-cache.js, docs/slow-network.md "Precompressed units"): opts.brCacheDir, at most
   * opts.brCacheBytes. Made first for the requests that missed them, then from each manifest's learned order (its
   * earliest reads first: the launch sets, pinned) — the browser ports' first, a listed texture's light copy before
   * the file. A learned block whose pieces are all known (or not known) is a block unit, else its pieces are.
   */
  /** The files of a version's paths (a light copy's too), resolved once: rel -> { file, st, light, size } | null. */
  const unitFile = (man) => {
    const files = new Map(), memo = listings; // (the folders' listings: a launch set's paths resolved in a row)
    // (a content file's light copy only for an engine that reads it so: engineContentLight)
    const contentLight = engineContentLight(man);
    return (rel) => {
      if (!files.has(rel)) {
        let v = null;
        try {
          const light = rel.startsWith(LIGHT_DIR + '/') ? resolveLightFile(man, rel, memo, { contentLight }) : null;
          const file = light ? light.file : !rel.startsWith(LIGHT_DIR + '/') && resolveGameFile(man, rel, memo);
          if (file) { const st = light?.st ?? fs.statSync(file); v = { file, st, light, size: light ? light.copy.size : st.size }; }
        } catch { /* gone */ }
        files.set(rel, v);
      }
      return files.get(rel);
    };
  };
  /** A learned order, its launch set first (the entries flagged PRE_PLAYABLE), each part in its order: what is pinned. */
  const launchFirst = (list) => { const first = [], rest = []; for (const e of list) ((e[4] & PRE_PLAYABLE) !== 0 ? first : rest).push(e); return [first, rest]; };
  // (`lights`: the light copies yielded already — one walk's, in parts)
  const brSeedUnits = function* (man, list, lights = new Set()) {
    const at = unitFile(man);
    for (const [rel, block, mask, , flags] of list) {
      const f = at(rel), b0 = block * LEARN_BLOCK;
      // (a light copy is read on a link that is not fast, by pieces: its pieces — one block when it is one piece; a
      // copy of its file's size and offsets — a WAD's, a TES3 file's (its engine reading it light: unitFile) — stands
      // for the same pieces, launch-set.js forLink: its pieces of the entry, and the entry's block when all its pieces
      // were read (the shape a link that asks whole blocks reads: the content load reads its copy on every link); a
      // content file's entry read before playable (or in an order without flags) is its light copy's only, on every link
      // — contentLight: not when read so by sessions whose engine read the copy, CONTENT_REAL)
      const l = man.lightCopies && !rel.startsWith(LIGHT_DIR + '/') ? at(`${LIGHT_DIR}/${rel}`) : null, same = !!(l && f && l.size === f.size);
      const lightOnly = same && contentLight(rel, flags);
      if (l && !same && !lights.has(rel)) {
        lights.add(rel);
        for (let c = 0; c * LEARN_CHUNK < l.size; c++) yield { file: l.file, st: l.st, light: l.light, unit: l.size <= LEARN_CHUNK ? { kind: 'b', index: 0 } : { kind: 'p', index: c } };
      }
      if (!f || b0 >= f.size) continue;
      const pieces = Math.ceil(Math.min(LEARN_BLOCK, f.size - b0) / LEARN_CHUNK), all = pieces >= 32 ? 0xffffffff : (2 ** pieces - 1);
      const whole = !mask || ((mask & all) >>> 0) === all;
      const piecesOf = (x) => Array.from({ length: pieces }, (_, c) => c).filter((c) => whole || mask & (1 << c)).map((c) => ({ file: x.file, st: x.st, light: x.light, unit: { kind: 'p', index: block * (LEARN_BLOCK / LEARN_CHUNK) + c } }));
      const blockOf = (x) => ({ file: x.file, st: x.st, light: x.light, unit: { kind: 'b', index: block } });
      if (same) { yield* piecesOf(l); if (whole) yield blockOf(l); }
      if (!lightOnly) { if (whole) yield blockOf(f); else yield* piecesOf(f); }
    }
    // (not the blocks learned by pieces whole as well, the shape a fast link asks for them — measured, Half-Life on a
    // fast link: 59 % of the bytes it asked: 1473 of Morrowind's 1830 learned blocks are known by pieces, which would
    // make its order about three times the brotli work; a fast link's misses ask for them, made after the launch sets —
    // and those of the launch sets only by brWholeUnits, after the pinned pass)
  };
  /**
   * The blocks of a launch set (`list`) learned by pieces, whole: the shape a fast link asks for them (?launch=1's
   * fast.madeBytes against fast.bytes), the first of br-cache's second pass — after the pinned launch sets and the live
   * misses, unpinned: a first fast device per file version gets them precompressed instead of on the fly (brotli 11
   * against the dynamic path's), without pushing a thin link's launch set out of the pinned part.
   */
  const brWholeUnits = function* (man, list) {
    const at = unitFile(man);
    for (const [rel, block, mask] of list) {
      if (!mask || rel.startsWith(LIGHT_DIR + '/')) continue; // (a whole block: brSeedUnits made it)
      const f = at(rel), b0 = block * LEARN_BLOCK;
      if (!f || b0 >= f.size) continue;
      const pieces = Math.ceil(Math.min(LEARN_BLOCK, f.size - b0) / LEARN_CHUNK), all = pieces >= 32 ? 0xffffffff : (2 ** pieces - 1);
      if (((mask & all) >>> 0) !== all) yield { file: f.file, st: f.st, light: f.light, unit: { kind: 'b', index: block } };
    }
  };
  /**
   * Places learned from announcements (docs/slow-network.md "Places learned from announcements"): what an engine said a
   * place's load reads (its announced reads, GameData.want — the engine's own computation, exact and complete, unlike
   * the demand reads a session happened to wait for), per version, game language and place, so that a page fetches the
   * place a save will load while the player is still in the menu. POST /api/places/<manifest> { session, place, kind,
   * lang?, records: [[path, start, end]] } (a batch's ranges: tree paths, end -1 to the file's end) — only for a runtime
   * whose engine announces (PLACE_RUNTIMES) —; GET /api/places/<manifest>?place=<key>[&lang=] → { place, lang, sessions,
   * at, bytes, list: [[path, start, end, kind]] }: its meshes, then terrain, then textures, each kind in the order the
   * last session announced it, then what earlier sessions announced and it did not, cut at placeServeBytes. Without
   * `place`: the places known, most recently announced first.
   * Who announced is the reporter, as for the profile seeds (seedReporter: one client network — one localhost session),
   * not the session string a page picks: a place's `n` counts its reporters, a generation is a reporter's session.
   * A place's records are the union of its generations' (an engine's list varies a little between loads: the NPCs met,
   * the page's own bytes it leaves out), bounded with recency: a record no generation of the last PLACE_KEEP announced is
   * dropped — once those came from two reporters at least (one network's sessions do not wipe what others taught) —,
   * then the oldest past PLACE_RECORDS records or PLACE_BYTES bytes. Bounds: PLACES_MAX places a version, PLACES_RECORDS
   * records a version and PLACES_RECORDS_ALL in all (memory, and the file written at each learn tick: a place out —
   * the fewest reporters first, then the least recently announced: a flood of one-report places evicts its own kind
   * before a place several players taught), PLACE_NEW_HOUR places a reporter makes in an hour, PLACE_REPORT records a
   * report (and PLACE_BODY bytes of body), a place key of up to 64 printable characters, a kind of PLACE_KINDS, paths of
   * the version's tree only (a light copy's path is its file's whole: the page picks light or real by its link). Kept
   * in opts.learnDir/places-<manifest>.json (armLearnTimer, written in slices: placesWrite).
   */
  const PLACE_KINDS = ['meshes', 'terrain', 'textures'], PLACES_MAX = opts.placesMax ?? 2048, PLACE_RECORDS = opts.placeRecords ?? 4096;
  // (sized for real use — about 200 places of ~1000 records a version: Ald'ruhn's load names 790 —; a record's memory is
  // a few hundred bytes, the version's file ~60 B a record)
  const PLACES_RECORDS = opts.placesRecords ?? 200000, PLACES_RECORDS_ALL = opts.placesRecordsAll ?? 400000;
  const PLACE_RUNTIMES = new Set(opts.placeRuntimes ?? ['openmw']), PLACE_NEW_HOUR = opts.placeNewPerHour ?? 240;
  // (PLACE_BYTES: the files' own bytes — Ald'ruhn's load names 790 records of 134 MB with a mod's textures, 8 MB on a slow
  // link that takes their light copies —: a bound against nonsense, not a budget; a list served is cut at PLACE_SERVE
  // times the version's median place, PLACE_SERVE_MIN at least: what one reporter added past what places weigh, out)
  const PLACE_BYTES = 512 * 1024 * 1024, PLACE_KEEP = 4, PLACE_REPORT = 8192, PLACE_BODY = 2 * 1024 * 1024, PLACES_SEED = 32;
  const PLACE_SERVE = 4, PLACE_SERVE_MIN = opts.placeServeMin ?? 64 * 1024 * 1024, PLACE_HIST = 32, PLACE_BY = 16;
  const placeName = (p) => (typeof p === 'string' && p.length > 0 && p.length <= 64 && !/[\x00-\x1f\x7f]/.test(p) ? p : null);
  const places = new Map(); // manifest -> Map(`${lang}\0${place}` -> P), the least recently announced first
  const placeCounts = new Map(); // manifest -> records held (placesOf's map), for the bounds
  const placeMakers = new Map(); // reporter -> { t (the hour's start), n (places made in it) }, the least recent first
  const placesWriting = new Set(); // manifests whose file is being written (placesWrite)
  const placesFile = (name) => opts.learnDir && path.join(opts.learnDir, `places-${name.replace(/[^A-Za-z0-9._-]/g, '_')}.json`);
  const placeBytes = (P) => { let b = 0; for (const r of P.recs.values()) b += r[3] - r[2]; return b; };
  /**
   * A version's places, read from its file the first time. P: { lang ('' when not told), place, at (last announced,
   * ms since the epoch), n (reporters that announced it), by (the last PLACE_BY of them), gen (its generations' count,
   * each record's last), hist ([first gen, last gen, reporter]: the last PLACE_HIST runs of one reporter's generations), sid (the last generation's reporter
   * and session, not kept: its batches of one load are one generation), bytes (its records' bytes), recs:
   * Map(`${kind}\0${path}\0${start}\0${end}` -> R) }, R: [kind index, path, start, end, gen, ord (its rank in that
   * generation's announcements)].
   */
  const placesOf = (name) => {
    let m = places.get(name);
    if (!m) {
      m = new Map(); places.set(name, m);
      const f = placesFile(name);
      let count = 0;
      if (f) try {
        for (const [lang, place, at, n, gen, recs, hist, by] of JSON.parse(fs.readFileSync(f, 'utf8'))) {
          if (typeof lang !== 'string' || !placeName(place) || !Array.isArray(recs) || m.size >= PLACES_MAX || count >= PLACES_RECORDS) continue;
          const P = { lang, place, at: Number(at) || 0, n: Number(n) || 1, gen: Number(gen) || 1, sid: null, recs: new Map(),
            hist: Array.isArray(hist) ? hist.filter((h) => Array.isArray(h) && Number.isInteger(h[0]) && Number.isInteger(h[1]) && typeof h[2] === 'string').slice(-PLACE_HIST) : [],
            by: Array.isArray(by) ? by.filter((x) => typeof x === 'string').slice(-PLACE_BY) : [] };
          for (const r of recs.slice(0, Math.min(PLACE_RECORDS, PLACES_RECORDS - count))) if (Array.isArray(r) && PLACE_KINDS[r[0]] && typeof r[1] === 'string') P.recs.set(`${r[0]}\0${r[1]}\0${r[2]}\0${r[3]}`, r);
          P.bytes = placeBytes(P); count += P.recs.size;
          m.set(`${lang}\0${place}`, P);
        }
      } catch { /* none yet */ }
      placeCounts.set(name, count);
    }
    return m;
  };
  /**
   * Version `name`'s places written to its file: serialized a slice of places at a time between the server's other
   * work (a version near its bounds is a few MB of JSON), written asynchronously; one write at a time a version (one
   * asked meanwhile: the next learn tick's).
   */
  const placesWrite = async (name) => {
    const f = placesFile(name), m = places.get(name); if (!f || !m) return;
    if (placesWriting.has(name)) { placesDirty.add(name); armLearnTimer(); return; }
    placesWriting.add(name);
    try {
      const parts = [], all = [...m.values()];
      for (let i = 0; i < all.length; i++) {
        const P = all[i];
        parts.push(JSON.stringify([P.lang, P.place, P.at, P.n, P.gen, [...P.recs.values()], P.hist, P.by]));
        if (i % 64 === 63) await new Promise((r) => setImmediate(r));
      }
      await fs.promises.writeFile(f + '.tmp', '[' + parts.join(',') + ']');
      await fs.promises.rename(f + '.tmp', f);
    } catch { /* next time */ } finally { placesWriting.delete(name); }
  };
  /** A place's records in its list's order: by kind, the latest generation's first in their order, then the older ones'. */
  const placeOrder = (P) => [...P.recs.values()].sort((a, b) => a[0] - b[0] || b[4] - a[4] || a[5] - b[5]);
  /** The place to let go first among `m`'s (a version's map) — the fewest reporters, then the least recently announced — not `keep`. */
  const placeVictim = (m, keep) => {
    let v = null;
    for (const P of m.values()) if (P !== keep && (!v || P.n < v.n || (P.n === v.n && P.at < v.at))) v = P;
    return v;
  };
  /** Places let go until version `name` and all of them are within their bounds (`keep`: the place just announced, last). */
  const placesBound = (name, keep) => {
    const m = places.get(name), total = () => { let t = 0; for (const c of placeCounts.values()) t += c; return t; };
    const drop = (n, M, P) => { M.delete(`${P.lang}\0${P.place}`); placeCounts.set(n, placeCounts.get(n) - P.recs.size); if (placesFile(n)) placesDirty.add(n); };
    while (m.size > PLACES_MAX || (placeCounts.get(name) > PLACES_RECORDS && m.size > 1)) drop(name, m, placeVictim(m, keep) ?? keep);
    // (over the bound of all versions: the worst place of any version — the version just announced's last of all)
    while (total() > PLACES_RECORDS_ALL) {
      let at = null;
      const rank = (n, v) => [n === name ? 1 : 0, v.n, v.at];
      const before = (a, b) => { for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i]; return false; };
      for (const [n, M] of places) {
        const v = placeVictim(M, keep);
        if (v && (!at || before(rank(n, v), rank(at.n, at.v)))) at = { n, M, v };
      }
      if (!at) break;
      drop(at.n, at.M, at.v);
    }
  };
  /** Reporter `who` may make a place (PLACE_NEW_HOUR an hour): counted, true; else false. */
  const placeMake = (who) => {
    const now = Date.now();
    let c = placeMakers.get(who);
    if (!c || now - c.t > 3600e3) c = { t: now, n: 0 };
    placeMakers.delete(who); placeMakers.set(who, c);
    while (placeMakers.size > 4096) placeMakers.delete(placeMakers.keys().next().value);
    return ++c.n <= PLACE_NEW_HOUR;
  };
  /**
   * Version `name` (`man`): session `sid` of reporter `who` (seedReporter) announced `records` of `kind` for `place`
   * (game language `lang`, markLang's). Returns the records kept of the report (the others: not in the tree, malformed),
   * null for a malformed report, -1 when the reporter made too many places this hour.
   */
  const placeAnnounce = (name, man, sid, who, place, kind, lang, records) => {
    const k = PLACE_KINDS.indexOf(kind);
    if (typeof sid !== 'string' || !sid || sid.length > 40 || !placeName(place) || k < 0 || !Array.isArray(records)) return null;
    who = typeof who === 'string' && who ? who : 's:' + sid;
    const tree = gameTree(name, man), ok = [];
    for (const r of records.slice(0, PLACE_REPORT)) {
      if (!Array.isArray(r) || typeof r[0] !== 'string' || r[0].length > 512) continue;
      let [rel, start, end] = r;
      // (a light copy's path: its file, whole — the light copy's ranges are not the file's)
      if (rel.startsWith(LIGHT_DIR + '/')) { rel = rel.slice(LIGHT_DIR.length + 1); start = 0; end = -1; }
      const size = rel.split('/')[0] === LIGHT_DIR ? null : treeFileSize(tree, rel);
      if (size === null || !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= size) continue;
      if (end === -1) end = size;
      if (end <= start || end > size) continue;
      ok.push([rel, start, end]);
    }
    netStats.places.records += ok.length; netStats.places.dropped += Math.min(records.length, PLACE_REPORT) - ok.length;
    if (!ok.length) return 0; // (nothing of the tree: no place made of it, no session counted)
    const m = placesOf(name), key = `${lang ?? ''}\0${place}`, now = Date.now();
    let P = m.get(key);
    if (!P) {
      if (!placeMake(who)) return -1;
      P = { lang: lang ?? '', place, at: now, n: 0, by: [], gen: 0, hist: [], sid: null, bytes: 0, recs: new Map() };
    }
    m.delete(key); m.set(key, P); // (the most recently announced last)
    const before = P.recs.size;
    // (a new session's load: a generation — its batches of the same load, and of any later visit, are one; its
    // reporter counted once whatever the sessions it claims)
    const gid = `${who}\0${sid}`;
    if (P.sid !== gid) {
      P.sid = gid; P.gen++; P.ord = 0;
      const run = P.hist[P.hist.length - 1];
      if (run?.[2] === who) run[1] = P.gen;
      else { P.hist.push([P.gen, P.gen, who]); if (P.hist.length > PLACE_HIST) P.hist.splice(0, P.hist.length - PLACE_HIST); }
      if (!P.by.includes(who)) { P.n++; P.by.push(who); if (P.by.length > PLACE_BY) P.by.shift(); }
    }
    P.at = now;
    for (const [rel, start, end] of ok) {
      const rk = `${k}\0${rel}\0${start}\0${end}`, r = P.recs.get(rk);
      if (r && r[4] === P.gen) continue; // (announced again in the same generation: its first rank)
      P.recs.delete(rk); P.recs.set(rk, [k, rel, start, end, P.gen, P.ord = (P.ord ?? 0) + 1]);
    }
    // (bounded with recency: what its last PLACE_KEEP generations did not announce out — when those came from two
    // reporters at least: the runs ending past the record's generation; runs out of hist are past 32 runs of
    // alternating reporters, the ones kept tell already)
    const since = (g) => { const s = new Set(); for (const [, last, hw] of P.hist) if (last > g) s.add(hw); return s.size; };
    for (const [rk, r] of P.recs) if (r[4] <= P.gen - PLACE_KEEP && since(r[4]) >= 2) P.recs.delete(rk);
    if (P.recs.size > PLACE_RECORDS || placeBytes(P) > PLACE_BYTES) {
      const keep = new Set(); let bytes = 0;
      // (the most recent generations' first, in their order — kinds not before recency: a bound drops the oldest)
      for (const r of [...P.recs.values()].sort((a, b) => b[4] - a[4] || a[0] - b[0] || a[5] - b[5])) {
        if (keep.size >= PLACE_RECORDS || bytes + r[3] - r[2] > PLACE_BYTES) break;
        keep.add(r); bytes += r[3] - r[2];
      }
      for (const [rk, r] of P.recs) if (!keep.has(r)) P.recs.delete(rk);
    }
    P.bytes = placeBytes(P);
    placeCounts.set(name, (placeCounts.get(name) ?? 0) + P.recs.size - before);
    placesBound(name, P);
    if (placesFile(name)) { placesDirty.add(name); armLearnTimer(); }
    return ok.length;
  };
  /**
   * Version `name`'s place `place` for game language `lang` (markLang's; another language's when this one has none —
   * an exterior's files are mostly the same —, the most recent), its records checked against the version's tree again
   * (a release's files may have changed since), cut at PLACE_SERVE times the version's median place (PLACE_SERVE_MIN at
   * least, PLACE_BYTES at most: a place one reporter swelled is not all fetched by every player predicted there), or null.
   */
  const placeList = (name, man, place, lang) => {
    const m = placesOf(name);
    let P = m.get(`${lang ?? ''}\0${place}`) ?? null;
    if (!P) for (const Q of m.values()) if (Q.place === place) P = Q; // (the most recent last)
    if (!P) return null;
    const sizes = [...m.values()].map((Q) => Q.bytes ?? 0).sort((a, b) => a - b), median = sizes[sizes.length >> 1] ?? 0;
    const cap = Math.min(PLACE_BYTES, Math.max(PLACE_SERVE_MIN, PLACE_SERVE * median));
    const tree = gameTree(name, man), list = []; let bytes = 0;
    for (const [k, rel, start, end] of placeOrder(P)) {
      const size = treeFileSize(tree, rel);
      if (size === null || start >= size) continue;
      const e = Math.min(end, size);
      if (bytes + e - start > cap) break;
      list.push([rel, start, e, PLACE_KINDS[k]]); bytes += e - start;
    }
    return { place: P.place, lang: P.lang || null, sessions: P.n, at: P.at, bytes, list };
  };
  /**
   * The units the announced reads of a version's most announced places ask (PLACES_SEED of them, the most sessions
   * first): each range as HttpBackend.wantRange asks it with none of it here — a block the range covers whole as the
   * block, else its pieces —, a file's light copy first (whole: a texture is read whole) when it has one.
   */
  const placeSeedUnits = function* (name, man) {
    const at = unitFile(man), m = places.has(name) || (placesFile(name) && fs.existsSync(placesFile(name))) ? placesOf(name) : null;
    if (!m?.size) return;
    const ranges = function* (f, start, end) {
      for (let b = Math.floor(start / LEARN_BLOCK); b * LEARN_BLOCK < end && b * LEARN_BLOCK < f.size; b++) {
        const b0 = b * LEARN_BLOCK, b1 = Math.min(f.size, b0 + LEARN_BLOCK), a = Math.max(start, b0), z = Math.min(end, b1);
        if (a === b0 && z === b1) { yield { file: f.file, st: f.st, light: f.light, unit: { kind: 'b', index: b } }; continue; }
        for (let c = Math.floor(a / LEARN_CHUNK); c * LEARN_CHUNK < z; c++) yield { file: f.file, st: f.st, light: f.light, unit: unitOf(c * LEARN_CHUNK, Math.min(f.size, (c + 1) * LEARN_CHUNK), f.size) };
      }
    };
    const top = [...m.values()].sort((a, b) => b.n - a.n || b.at - a.at).slice(0, PLACES_SEED);
    for (const P of top) for (const [, rel, start, end] of placeOrder(P)) {
      const l = man.lightCopies ? at(`${LIGHT_DIR}/${rel}`) : null;
      if (l) yield* ranges(l, 0, l.size);
      const f = at(rel);
      if (f) yield* ranges(f, start, Math.min(end, f.size));
    }
  };
  /**
   * How much of each version's launch set the precompressed units cover, in the shapes the links ask for it
   * (`/api/netstats?launch=1`, the generation backlog an operator reads): per manifest { marked, entries, fast: { units,
   * made, bytes, madeBytes } — its entries' blocks whole, as a fast link asks them —, light: { … } — the launch set as a
   * link that is not fast reads it (light copies, no media), by pieces —, lightBlocks: { … } — the same, the blocks whose
   * pieces are all wanted asked whole }. A version no session marked: its first pause (launch-set.js startupHead).
   */
  const launchCoverage = () => {
    const out = {};
    for (const [name, man] of manifests) {
      if (!learnFile(name) || !fs.existsSync(learnFile(name)) || !brCache) continue;
      try {
        const tree = gameTree(name, man), files = new HttpBackend(`/game/${name}/`, tree), at = unitFile(man), list = prefetchList(name);
        const count = (set, shape) => {
          const c = { units: 0, made: 0, bytes: 0, madeBytes: 0 };
          const add = (rel, unit, raw) => { const f = at(rel); if (!f) return; c.units++; c.bytes += raw; const w = brCache.size(f.file, f.st, f.light, unit); if (w !== null) { c.made++; c.madeBytes += raw; } };
          for (const e of set) {
            const p = entryPieces(files, e); if (!p) continue;
            const blockRaw = Math.min(LEARN_BLOCK, p.size - p.block * LEARN_BLOCK);
            if (shape === 'fast' || (shape === 'blocks' && p.whole) || p.size <= LEARN_CHUNK) add(p.path, { kind: 'b', index: p.block }, blockRaw);
            else for (const i of p.pieces) add(p.path, { kind: 'p', index: i }, Math.min(LEARN_CHUNK, p.size - i * LEARN_CHUNK));
          }
          return c;
        };
        const fastSet = launchSet(files, list, true), lightSet = launchSet(files, list, false);
        out[name] = { marked: playableOf(name).marks, entries: fastSet.length, fast: count(fastSet, 'fast'), light: count(lightSet, 'pieces'), lightBlocks: count(lightSet, 'blocks') };
      } catch (e) { out[name] = { error: String(e?.message ?? e) }; }
    }
    return out;
  };
  const brCache = opts.brCacheDir ? createBrCache({
    dir: opts.brCacheDir, maxBytes: opts.brCacheBytes, log: opts.brCacheLog ?? ((m) => console.log(m)), ...opts.brCacheOptions,
    // (each launch set's pinned part from its size, the home's: its own and its light copies' units, both made; the
    // versions without one — no session marked them — an equal part, after those with one. The summaries as kept: this
    // pass, at the start and hourly, makes again in the background those due, as a home does — ownLaunchOf —, and those
    // the home will ask for that none is kept of yet, each language's: queueLaunches)
    sources: () => [...manifests].filter(([name]) => learnFile(name) && fs.existsSync(learnFile(name)))
      .map(([name, man]) => { let l = null; try { l = ownLaunchOf(name, man); queueLaunches(name, man); } catch { /* none */ } return [name, man, l ? l.wire + (man.lightCopies ? l.lightWire : 0) : null]; })
      .sort(([, a, wa], [, b, wb]) => (wa === null) - (wb === null) || (runtimeOf(a) === 'win32') - (runtimeOf(b) === 'win32'))
      // (its launch set, then the units of its most announced places, then the rest of its order)
      .map(([name, man, want]) => ({ name, want, units: function* () {
        const [first, rest] = launchFirst(prefetchList(name)), lights = new Set();
        yield* brSeedUnits(man, first, lights); yield* placeSeedUnits(name, man); yield* brSeedUnits(man, rest, lights);
      }, whole: function* () { yield* brWholeUnits(man, launchFirst(prefetchList(name))[0]); } })),
  }) : null;
  // (the launch summaries made before its index was read counted every unit at WIRE_RATIO — BFME1 1.08: 127 MB instead
  // of 57 —, and were kept ten minutes: made again at their next request once it is read)
  let brCacheReady = false;
  brCache?.ready.then(() => { brCacheReady = true; launches.clear(); }, () => { brCacheReady = true; });
  /** The home's light covers (light-covers.js): opts.coverDir, none without it. */
  const covers = opts.coverDir ? lightCovers({ dir: opts.coverDir, log: opts.brCacheLog ?? ((m) => console.log(m)) }) : null;
  // (made from the start, one at a time in the background: the first home after a deploy already has most of them)
  if (covers) setImmediate(() => { for (const man of manifests.values()) { let f = null; try { f = coverFile(man); } catch { /* none */ } if (f) covers.make(f); } });
  /** The engine files by content (engine-content.js): their sha256s indexed from the start, those to hash hashed then. */
  const contentFiles = engineContent({ enginesDir, log: opts.brCacheLog ?? ((m) => console.log(m)) });
  // (again at a request of a content address not indexed, at most every few seconds — and once after each hashing such
  // requests waited for, `force` —: a flood of unknown ones costs nothing)
  let indexedAt = 0;
  const indexEngines = (force = false) => {
    if (!force && Date.now() - indexedAt < 5000) return;
    indexedAt = Date.now();
    for (const m of manifests.values()) { try { engineUrlsOf(m); } catch { /* not installed */ } }
  };
  setImmediate(indexEngines);
  /** OpenMW engine packages without the example world (openmw-lean.js), kept beside the units: none without them. */
  const lean = opts.brCacheDir ? leanPackages({ dir: path.join(opts.brCacheDir, 'engines'), enginesDir, content: contentFiles, log: opts.brCacheLog ?? ((m) => console.log(m)) }) : null;
  // (made from the start for the installed games of their own: not first at a card or a page, the window without it short)
  if (lean) for (const m of manifests.values()) if (m.runtime === 'openmw' && !m.openmw?.example && openmwInstalled(m, enginesDir)) lean.url(m.openmw.engine);

  /**
   * Learned GL programs, per manifest: the programs sessions had to build at a draw (key, GLSL sources, attribute
   * names, earliest time since the page started), posted by the worker. /api/programs/<manifest> lists them in that
   * order: a new session compiles them in the background before the game draws with them (no build hitch in a match).
   * They are identified by their sources (programSourceId), not by their key: a key names shader objects by handle,
   * which varies between sessions, and several keys can build the same sources. The sources are Orthros' own
   * translations: those of an older translator are never drawn with again, so an entry no session has built or used
   * (the worker reports the learned programs it took, `used`) for PROGRAMS_KEEP_SESSIONS sessions is dropped, and
   * the least recently used one makes room when the list is full. Kept in opts.learnDir/programs2-<manifest>.json;
   * programs-<manifest>.json, the list of the first format (by key), is only read: its programs missing from the new
   * list are added at each start (a server of the first format may still run on the same directory: neither server
   * rewrites the other's file).
   * Each entry carries the translator version (program-id.js PROGRAM_GLSL_VERSION) of the last session that built or
   * used it: a session asking with ?v=<its version> gets the entries of that version only, plus the fixed-function
   * ones it regenerates from their key (ffKeyRegenerable) and, for PROGRAMS_UNSTAMPED_SESSIONS sessions after their
   * last use, entries learned before versions existed — the sources an older translator made are not compiled ahead
   * for nothing (a session that builds the same sources again at a draw stamps them with its version). A Direct3D 9
   * shader program learned with its recipe (`r`: its shader codes and states, program-id.js programRecipe) is listed to
   * every version, as a fixed-function one: the session rebuilds its sources from the recipe.
   */
  const programsLearned = new Map(); // manifest -> { sessions, m: Map(id -> { key, vs, fs, attrs, t, n, s, v, r }) }
  const glOvCache = { key: null, val: null };
  const glOvFile = opts.glOverridesFile ?? (opts.learnDir ? path.join(opts.learnDir, 'gl-overrides.json') : null);
  const readGlOverrides = () => {
    if (opts.glOverrides !== undefined) return sanitizeGlOverrides(opts.glOverrides);
    if (!glOvFile) return null;
    try {
      const st = fs.statSync(glOvFile);
      const key = `${st.mtimeMs}:${st.size}`;
      if (glOvCache.key === key) return glOvCache.val;
      glOvCache.key = key; // (a file that does not parse is told once, and the last good one stays: a stray comma must not turn everything back on)
      try {
        const parsed = sanitizeGlOverrides(JSON.parse(fs.readFileSync(glOvFile, 'utf8')));
        if (!parsed) console.error(`orthros: ${glOvFile} sets nothing: no GL override`);
        glOvCache.val = parsed;
      } catch (e) { console.error(`orthros: ${glOvFile} unreadable (${e.message}): ${glOvCache.val ? 'the previous GL overrides stay' : 'no GL override'}`); }
      return glOvCache.val;
    } catch { // (no file)
      glOvCache.key = null; glOvCache.val = null;
      return null;
    }
  };
  const learnName = (name) => name.replace(/[^A-Za-z0-9._-]/g, '_');
  const programsFile = (name) => opts.learnDir && path.join(opts.learnDir, `programs2-${learnName(name)}.json`);
  const programsFileV1 = (name) => opts.learnDir && path.join(opts.learnDir, `programs-${learnName(name)}.json`);
  const PROGRAMS_MAX = 4096, PROGRAM_SRC_MAX = 64 * 1024, PROGRAMS_KEEP_SESSIONS = 64, PROGRAMS_UNSTAMPED_SESSIONS = 4;
  const versionOf = (v) => (Number.isInteger(v) && v > 0 ? v : null);
  const programsOf = (name) => {
    let L = programsLearned.get(name);
    if (!L) {
      L = { sessions: 0, m: new Map() }; programsLearned.set(name, L);
      const read = (f) => { try { return f ? JSON.parse(fs.readFileSync(f, 'utf8')) : null; } catch { return null; } };
      const add = (id0, key, vs, fs2, attrs, t, n, s, v = null, r = null) => {
        if (typeof vs !== 'string' || typeof fs2 !== 'string' || !Array.isArray(attrs) || !attrs.every((a) => typeof a === 'string')) return;
        const id = typeof id0 === 'string' ? id0 : programSourceId(vs, fs2, attrs), old = L.m.get(id);
        t = Number.isFinite(t) ? t : 1e9; n = Number.isFinite(n) ? n : 1; s = Number.isFinite(s) ? s : L.sessions;
        if (old) { old.t = Math.min(old.t, t); old.n = Math.max(old.n, n); old.s = Math.max(old.s, s); old.v ??= versionOf(v); old.r ??= programRecipe(r) ? r : null; }
        else if (L.m.size < PROGRAMS_MAX) L.m.set(id, { key: typeof key === 'string' ? key : '', vs, fs: fs2, attrs, t, n, s, v: versionOf(v), r: programRecipe(r) ? r : null });
      };
      const j = read(programsFile(name));
      if (j && Array.isArray(j.programs)) {
        L.sessions = Number(j.sessions) || 0;
        for (const r of j.programs) if (Array.isArray(r)) add(...r);
      }
      // (the first format: an array of [key, vs, fs, attrs, t, n] by key, imported when it changed since the last
      // import — `v1`, its size and time — so that entries aged out here do not come back at every start. Entries of
      // the same sources merged, those already listed left as they are)
      let st = null; try { st = programsFileV1(name) ? fs.statSync(programsFileV1(name)) : null; } catch { /* none */ }
      L.v1 = st ? `${st.size}:${Math.round(st.mtimeMs)}` : j?.v1 ?? null;
      const v1 = st && L.v1 !== j?.v1 ? read(programsFileV1(name)) : null;
      if (Array.isArray(v1)) {
        for (const r of v1) if (Array.isArray(r)) { const [key, vs, fs2, attrs, t, n] = r; add(null, key, vs, fs2, attrs, t, n, L.sessions); }
        programsChanged(name);
      }
    }
    return L;
  };
  let programsDirty = new Set(), programsTimer = null;
  const programsChanged = (name) => {
    if (!programsFile(name)) return;
    programsDirty.add(name);
    programsTimer ??= setTimeout(() => {
      programsTimer = null;
      for (const n of programsDirty) {
        const f = programsFile(n), L = programsOf(n);
        try { fs.writeFileSync(f + '.tmp', JSON.stringify({ sessions: L.sessions, v1: L.v1 ?? null, programs: [...L.m].map(([id, v]) => (v.r ? [id, v.key, v.vs, v.fs, v.attrs, v.t, v.n, v.s, v.v, v.r] : [id, v.key, v.vs, v.fs, v.attrs, v.t, v.n, v.s, v.v])) })); fs.renameSync(f + '.tmp', f); } catch { /* next time */ }
      }
      programsDirty = new Set();
    }, opts.learnWriteMs ?? 20000); // (tests: sooner)
    programsTimer.unref?.();
  };
  const learnPrograms = (name, list, used, version) => {
    const L = programsOf(name), m = L.m, ver = versionOf(version);
    for (const e of Array.isArray(list) ? list : []) {
      if (!e || typeof e.key !== 'string' || typeof e.vs !== 'string' || typeof e.fs !== 'string' || !Array.isArray(e.attrs) || !e.attrs.every((a) => typeof a === 'string')) continue;
      if (e.key.length > 4096 || e.vs.length > PROGRAM_SRC_MAX || e.fs.length > PROGRAM_SRC_MAX || e.attrs.length > 32) continue;
      const t = Number.isFinite(e.t) ? Math.max(0, e.t) : 1e9, id = programSourceId(e.vs, e.fs, e.attrs), old = m.get(id), r = programRecipe(e.r) ? e.r : null;
      if (old) { old.t = Math.min(old.t, t); old.n++; old.s = L.sessions; if (ver) old.v = ver; if (r) old.r = r; continue; } // (the latest recipe: a wrong one is replaced by the next session that builds these sources)
      if (m.size >= PROGRAMS_MAX) { // (full: the least recently used one leaves, unless all were used this session)
        let lru = null;
        for (const [k, v] of m) if (!lru || v.s < lru[1].s) lru = [k, v];
        if (lru[1].s >= L.sessions) continue;
        m.delete(lru[0]);
      }
      m.set(id, { key: e.key, vs: e.vs, fs: e.fs, attrs: e.attrs, t, n: 1, s: L.sessions, v: ver, r });
    }
    // (a learned program a session took was found by its exact sources: they are those of its version — except a
    // fixed-function one, regenerated from its key whatever sources it carries)
    for (const id of Array.isArray(used) ? used.slice(0, PROGRAMS_MAX) : []) { const v = typeof id === 'string' ? m.get(id) : null; if (v) { v.s = L.sessions; if (ver && !ffKeyRegenerable(v.key)) v.v = ver; } }
    programsChanged(name);
  };
  /**
   * The list a new session compiles ahead (a session starts: the entries unused for too long are dropped first);
   * `version`: the session's translator version (none: every entry, as before versions existed).
   */
  const programsList = (name, version = null) => {
    const L = programsOf(name), ver = versionOf(version);
    L.sessions++;
    for (const [id, v] of L.m) if (v.s < L.sessions - PROGRAMS_KEEP_SESSIONS) L.m.delete(id);
    programsChanged(name);
    const keep = (v) => !ver || v.v === ver || ffKeyRegenerable(v.key) || v.r || (v.v === null && v.s >= L.sessions - PROGRAMS_UNSTAMPED_SESSIONS);
    // (a recipe's entry without its sources: the session rebuilds them — about as many bytes as the sources)
    return [...L.m].filter(([, v]) => keep(v)).sort((a, b) => a[1].t - b[1].t).map(([id, v]) => (v.r ? { id, key: v.key, v: v.v, r: v.r } : { id, key: v.key, vs: v.vs, fs: v.fs, attrs: v.attrs, v: v.v }));
  };

  /**
   * Learned code regions, per manifest: the entries of the regions the JIT translated at a miss (module, offset in it,
   * x87 mode), with the earliest time since the page started, posted by the worker. /api/regions/<manifest> lists them
   * in that order: a new session translates them while the game is idle (menus) instead of in the middle of a match.
   * Kept in opts.learnDir/regions-<manifest>.json when set.
   */
  const regionsLearned = new Map(); // manifest -> Map("module:rva:fpc" -> { t, n })
  const regionsFile = (name) => opts.learnDir && path.join(opts.learnDir, `regions-${name.replace(/[^A-Za-z0-9._-]/g, '_')}.json`);
  const regionsOf = (name) => {
    let m = regionsLearned.get(name);
    if (!m) {
      m = new Map(); regionsLearned.set(name, m);
      const f = regionsFile(name);
      if (f) try { for (const [k, t, n] of JSON.parse(fs.readFileSync(f, 'utf8'))) m.set(k, { t, n }); } catch { /* none yet */ }
    }
    return m;
  };
  let regionsDirty = new Set(), regionsTimer = null;
  const REGIONS_MAX = 100000;
  const regionKey = (e) => (!Array.isArray(e) || typeof e[0] !== 'string' || e[0].length > 64 || !Number.isInteger(e[1]) || e[1] < 0 || !(e[2] === null || Number.isInteger(e[2])) ? null : `${e[0].toLowerCase()}:${e[1]}:${e[2] ?? ''}`);
  /**
   * A session's report: `list` the entries it translated at a miss ([module, rva, fpc, t]); `covered` learned entries
   * its background translator found to be blocks of learned regions listed before them ([module, rva, fpc]: never
   * installed as regions of their own) — forgotten, which leaves their room in the served list to regions of later
   * phases; one a session misses again is learned again.
   */
  const learnRegions = (name, list, covered) => {
    const m = regionsOf(name);
    for (const e of Array.isArray(list) ? list : []) {
      const k = regionKey(e); if (!k) continue;
      const t = Number.isFinite(e[3]) ? Math.max(0, e[3]) : 1e9, old = m.get(k);
      if (old) { old.t = Math.min(old.t, t); old.n++; } else if (m.size < REGIONS_MAX) m.set(k, { t, n: 1 });
    }
    for (const e of Array.isArray(covered) ? covered : []) { const k = regionKey(e); if (k) m.delete(k); }
    if (regionsFile(name)) {
      regionsDirty.add(name);
      regionsTimer ??= setTimeout(() => {
        regionsTimer = null;
        for (const n of regionsDirty) { const f = regionsFile(n); try { fs.writeFileSync(f + '.tmp', JSON.stringify([...regionsOf(n)].map(([k, v]) => [k, v.t, v.n]))); fs.renameSync(f + '.tmp', f); } catch { /* next time */ } }
        regionsDirty = new Set();
      }, 20000);
      regionsTimer.unref?.();
    }
  };
  /** [module, rva, fpc] by earliest use: its own, then what other versions' sessions learned of the same code (codeShare) */
  const regionsList = (name, share = true) => servedRegions(regionsOf(name), share ? lentTo(name) : null);

  /**
   * Shared first-launch profile, per manifest and game language (see profile-seed.js): the sets of small profile files
   * first sessions reported (identical sets merged by content: `key`), with the distinct sessions that reported each.
   * /api/profile-seed/<manifest>?lang= gives a new player's empty profile the set at least `profileSeedQuorum`
   * (default 2) distinct sessions reported identical — the most reported one — or nothing. Bounded: a set within
   * SEED_LIMITS, SEED_SETS_MAX sets per manifest (the least recently reported one makes room), SEED_SESSIONS_MAX session
   * ids per set. Kept in opts.learnDir/profileseed-<manifest>.json (a server without it ignores the file). The manifest
   * compat flag "profileSeed": false turns it off for a game.
   */
  const seedsLearned = new Map(); // manifest -> { sets: [{ lang, key, files: [[path, b64]], sessions: [], at }] }
  const seedFile = (name) => opts.learnDir && path.join(opts.learnDir, `profileseed-${learnName(name)}.json`);
  const SEED_SETS_MAX = 16, SEED_SESSIONS_MAX = 32, seedQuorum = Math.max(1, opts.profileSeedQuorum ?? 2);
  const seedsOf = (name) => {
    let L = seedsLearned.get(name);
    if (!L) {
      L = { sets: [] }; seedsLearned.set(name, L);
      try {
        const j = JSON.parse(fs.readFileSync(seedFile(name), 'utf8'));
        for (const s of Array.isArray(j?.sets) ? j.sets.slice(0, SEED_SETS_MAX) : []) {
          if (s && typeof s.lang === 'string' && typeof s.key === 'string' && Array.isArray(s.files) && Array.isArray(s.sessions)) L.sets.push({ lang: s.lang, key: s.key, files: s.files, sessions: s.sessions.slice(0, SEED_SESSIONS_MAX), at: Number(s.at) || 0 });
        }
      } catch { /* none yet */ }
    }
    return L;
  };
  let seedsDirty = new Set(), seedsTimer = null;
  const seedsChanged = (name) => {
    if (!seedFile(name)) return;
    seedsDirty.add(name);
    seedsTimer ??= setTimeout(() => {
      seedsTimer = null;
      for (const n of seedsDirty) { const f = seedFile(n); try { fs.writeFileSync(f + '.tmp', JSON.stringify({ v: 1, sets: seedsOf(n).sets })); fs.renameSync(f + '.tmp', f); } catch { /* next time */ } }
      seedsDirty = new Set();
    }, opts.learnWriteMs ?? 20000);
    seedsTimer.unref?.();
  };
  const seedLang = (l) => (typeof l === 'string' && /^[A-Za-z-]{0,16}$/.test(l) ? l.toLowerCase() : null);
  /**
   * A game language a page told for version `man` (a playable mark, a launch set asked for): one the manifest declares
   * (its `languages`), lowercased, else null — not any word a client makes up (each one a stored count and a launch set
   * summed on every list of the versions).
   */
  const markLang = (man, l) => {
    const s = seedLang(l ?? '');
    return s && (Array.isArray(man?.languages) ? man.languages : []).some((x) => String(x).toLowerCase() === s) ? s : null;
  };
  /**
   * Who reported a set, for the quorum: the client's address (behind the reverse proxy, the first X-Forwarded-For hop;
   * hashed, not stored as such), so that one client cannot make up the quorum with invented session ids; on a loopback
   * connection without a proxy header (the harness, a local server: one machine for every session) the session id.
   */
  /**
   * One client's network: an IPv4 address as is (an IPv4-mapped IPv6 one as IPv4); an IPv6 address by its /64 prefix
   * (one host is handed a whole /64 and picks addresses in it at will).
   */
  const clientNet = (addr) => {
    const a = addr.toLowerCase().replace(/^\[|\](:\d+)?$/g, '').replace(/%.*$/, '');
    const v4 = /^(?:::ffff:)?(\d+\.\d+\.\d+\.\d+)$/.exec(a);
    if (v4) return v4[1];
    if (!a.includes(':')) return a;
    const [head, tail = ''] = a.split('::');
    const h = head ? head.split(':') : [], t = tail ? tail.split(':') : [];
    if (t.length && t[t.length - 1].includes('.')) t.splice(-1, 1, '0', '0'); // (embedded IPv4: past the /64)
    const groups = a.includes('::') ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h;
    return groups.slice(0, 4).map((g) => (parseInt(g, 16) || 0).toString(16)).join(':') + '::/64';
  };
  const seedReporter = (req, sid) => {
    const fwd = String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim();
    const addr = fwd || String(req.socket.remoteAddress ?? '');
    if (!fwd && /^(127\.|::1$|::ffff:127\.)/.test(addr)) return 's:' + sid;
    return 'a:' + seedKey([{ path: clientNet(addr), data: new Uint8Array(0) }]);
  };
  /** a first session's report: { lang, session, files: [{ path, data (base64) }] } from `reporter` — false when refused */
  const learnSeed = (name, rec, reporter) => {
    const lang = seedLang(rec?.lang ?? ''), sid = rec?.session;
    if (lang === null || typeof sid !== 'string' || !sid || sid.length > 40 || !Array.isArray(rec.files) || rec.files.length > SEED_LIMITS.files) return false;
    const files = [];
    for (const f of rec.files) { const data = fromBase64(f?.data); if (!data || !seedPathOk(f?.path)) return false; files.push({ path: f.path, data }); }
    const sel = seedSelect(files);
    if (!sel.length || sel.length !== files.length) return false; // (over the limits: refused as a whole)
    const L = seedsOf(name), key = seedKey(sel);
    let set = L.sets.find((s) => s.lang === lang && s.key === key);
    if (!set) {
      if (L.sets.length >= SEED_SETS_MAX) L.sets.splice(L.sets.reduce((o, s, i) => (s.at < L.sets[o].at ? i : o), 0), 1);
      L.sets.push(set = { lang, key, files: sel.map((f) => [f.path, toBase64(f.data)]), sessions: [], at: 0 });
    }
    const who = reporter ?? 's:' + sid;
    if (!set.sessions.includes(who) && set.sessions.length < SEED_SESSIONS_MAX) set.sessions.push(who);
    set.at = Date.now();
    seedsChanged(name);
    return true;
  };
  // shared snapshots (snapshot-store.js, docs/snapshot.md stage 3): kept with the learned data; their publishing
  // sessions started by this server only when asked (--snapshot-jobs: headless browsers on this machine)
  const snapshots = opts.learnDir ? new SnapshotStore(path.join(opts.learnDir, 'snapshots'), { tighten: !!opts.snapshotTighten }) : null;
  // (an upload the last restart cut: its file of a few hundred MB is nobody's)
  if (snapshots) try { for (const f of fs.readdirSync(snapshots.dir)) if (/^upload-\d+-\d+\.tmp$/.test(f)) fs.rmSync(path.join(snapshots.dir, f), { force: true }); } catch { /* no store yet */ }
  // (the pieces of the snapshots kept before them, made a minute after the start, one at a time: ~20 s of libuv threads each)
  if (snapshots) setTimeout(() => snapshots.piecesAll(), 60000).unref?.();
  // (opts.snapshotJobs: 'queue' — requests left in a file for tools/snapshot-jobs.mjs —, true — sessions started here —,
  // or, in tests, an object of the same interface: want, job)
  const snapshotJobs = !snapshots || !opts.snapshotJobs ? null
    : opts.snapshotJobs === 'queue' ? new SnapshotQueue(path.join(snapshots.dir, 'queue.json'))
      : opts.snapshotJobs === true ? new SnapshotJobs({ root: ROOT, url: () => `http://127.0.0.1:${server.address().port}`, logDir: path.join(opts.learnDir, 'snapshots') })
        : opts.snapshotJobs;
  // (the warm jobs' learn scenarios played on this server, warm-jobs.js)
  const learnedScenarios = snapshots ? new LearnedScenarios(path.join(snapshots.dir, 'learned-scenarios.json')) : null;
  // (the display modes new players ask their shared snapshot at: the warm jobs make those too, warm-jobs.js)
  const modeUse = snapshots ? new ModeUse(path.join(snapshots.dir, 'mode-use.json')) : null;
  // operator-made sets (seedcanon-<manifest>.json, tools/ops/profile-seed-make.mjs): offered first, whatever the sessions
  // report (a first launch's settings depend on the emulated machine's speed, so independent reports rarely agree);
  // read again when the file changes (written by the tool while this server runs)
  const canonCache = new Map(); // manifest -> { mtime, sets }
  const canonFor = (name, lang) => {
    if (!opts.learnDir) return null;
    const f = path.join(opts.learnDir, seedCanonFile(name));
    let mtime = 0; try { const st = fs.statSync(f); mtime = `${st.mtimeMs}:${st.size}:${st.ino}`; } catch { /* none */ }
    let c = canonCache.get(name);
    if (!c || c.mtime !== mtime) {
      let sets = [];
      if (mtime) { try { sets = canonSets(JSON.parse(fs.readFileSync(f, 'utf8'))); } catch { /* damaged: none */ } }
      canonCache.set(name, c = { mtime, sets });
    }
    return c.sets.find((s) => s.lang === lang) ?? null;
  };
  const seedFor = (name, lang) => {
    const canon = canonFor(name, lang);
    if (canon) return { key: canon.key, files: canon.files.map(([p, d]) => ({ path: p, data: d })) };
    let best = null;
    for (const s of seedsOf(name).sets) if (s.lang === lang && s.sessions.length >= seedQuorum && (!best || s.sessions.length > best.sessions.length || (s.sessions.length === best.sessions.length && s.at > best.at))) best = s;
    return best ? { key: best.key, files: best.files.map(([p, d]) => ({ path: p, data: d })) } : { files: [] };
  };

  /**
   * Learned code heat, per manifest: the code ranges (module, offset, length) that ran in the sessions' translations
   * (their visit flags), posted by the worker; /api/heat/<manifest> returns them merged per module ({ module: [rva, len,
   * ...] }) for the JIT's region formation (src/cpu/jit/heat.js: a region leaves out the successors that never ran).
   * Kept in opts.learnDir/heat-<manifest>.json when set.
   */
  const heatLearned = new Map(); // manifest -> Map(module -> RangeHeat of offsets)
  const heatFile = (name) => opts.learnDir && path.join(opts.learnDir, `heat-${learnName(name)}.json`);
  const heatOf = (name) => {
    let m = heatLearned.get(name);
    if (!m) {
      m = new Map(); heatLearned.set(name, m);
      const f = heatFile(name);
      if (f) try { for (const [mod, list] of Object.entries(JSON.parse(fs.readFileSync(f, 'utf8')))) { const h = new RangeHeat(); for (let i = 0; i + 1 < list.length; i += 2) h.add(list[i], list[i] + list[i + 1]); h.merge(); m.set(mod, h); } } catch { /* none yet */ }
    }
    return m;
  };
  const heatJson = (name) => { const o = Object.create(null); for (const [mod, h] of heatOf(name)) { const p = h.pairs(), l = []; for (let i = 0; i < p.length; i += 2) l.push(p[i], p[i + 1] - p[i]); o[mod] = l; } return o; };
  let heatDirty = new Set(), heatTimer = null;
  // (bounds per manifest: modules, and merged ranges over all its modules — a client posting scattered ranges cannot grow
  // the file or the answers past ~HEAT_RANGES pairs)
  const HEAT_MODULES = 256, HEAT_RANGES = 400000;
  const learnHeat = (name, list) => {
    const m = heatOf(name);
    let total = 0; for (const h of m.values()) total += h.size;
    for (const e of Array.isArray(list) ? list : []) {
      if (total >= HEAT_RANGES) break;
      if (!Array.isArray(e) || typeof e[0] !== 'string' || e[0].length > 64 || !Number.isInteger(e[1]) || e[1] < 0 || e[1] >= 0x40000000 || !Number.isInteger(e[2]) || e[2] <= 0 || e[2] > 0x100000) continue;
      const mod = e[0].toLowerCase();
      let h = m.get(mod);
      if (!h) { if (m.size >= HEAT_MODULES) continue; h = new RangeHeat(); m.set(mod, h); }
      h.add(e[1], e[1] + e[2]); total++;
    }
    for (const h of m.values()) h.merge();
    if (heatFile(name)) {
      heatDirty.add(name);
      heatTimer ??= setTimeout(() => {
        heatTimer = null;
        for (const n of heatDirty) { const f = heatFile(n); try { fs.writeFileSync(f + '.tmp', JSON.stringify(heatJson(n))); fs.renameSync(f + '.tmp', f); } catch { /* next time */ } }
        heatDirty = new Set();
      }, opts.learnWriteMs ?? 20000);
      heatTimer.unref?.();
    }
  };

  /**
   * Learned code shared by content (code-share.js, docs/startup.md "Learned code shared by content"): what the other
   * Win32 versions' sessions learned (heat, region entries) about the code pages a version's modules share with theirs
   * — the same libraries in every game, the same executable under several releases — served with its own: a version
   * new on the server starts with it. Derived from the versions' own files (the record, unchanged), again after
   * CODE_SHARE_STALE_MS; `--no-code-share` (opts.codeShare false) or `?share=0` on a request: its own only.
   */
  const CODE_SHARE_STALE_MS = opts.codeShareStaleMs ?? 600e3;
  const codeShare = opts.codeShare === false || !opts.learnDir ? null : new CodeShare({
    staleMs: CODE_SHARE_STALE_MS,
    versions: () => [...manifests.keys()].filter((id) => runtimeOf(manifests.get(id)) === 'win32'),
    manifestOf: (id) => manifests.get(id),
    tree: (id) => { const man = manifests.get(id); return man ? gameTree(id, man) : null; },
    resolve: (id, rel) => { const man = manifests.get(id); return man ? resolveGameFile(man, rel, listings) : null; },
    heatOf, regionsOf,
    hasData: (id) => heatLearned.has(id) || regionsLearned.has(id) || fs.existsSync(heatFile(id)) || fs.existsSync(regionsFile(id)),
  });
  /** what the other versions lend `name` (null: sharing off, or it failed — its own data is served as before) */
  const lentTo = (name) => { try { return codeShare?.lend(name) ?? null; } catch (e) { console.warn(`[orthros] code share: ${e.message}`); return null; } };
  // (the index made once ahead of the first session's request: hashing the libraries' pages takes a moment)
  if (codeShare) setTimeout(() => { try { codeShare.build(); } catch { /* at the first request */ } }, opts.codeShareWarmMs ?? 20000).unref?.();

  /**
   * The text of /api/regions or /api/heat, made again only once a session added to it or the code share's index was made
   * again (`rev`: the reports taken). Sorting and writing 1 MB at each game's start held the thread.
   */
  const learnedRev = new Map(), learnedTexts = new Map(), learnedDue = new Map();
  const learnedText = (kind, name, share) => {
    const key = `${kind}\n${name}\n${share ? 1 : 0}`, rev = learnedRev.get(name) ?? 0, shared = share ? codeShare : null;
    const t = learnedTexts.get(key);
    if (t && t.rev === rev && (!shared || (shared.index && t.at === shared.index.at && Date.now() - t.at < shared.staleMs))) return t.json;
    const json = JSON.stringify(kind === 'regions' ? regionsList(name, share) : share ? servedHeat(heatOf(name), lentTo(name)) : heatJson(name));
    learnedTexts.set(key, { rev, at: shared?.index?.at, json });
    return json;
  };
  /** A session added to `name`'s learned lists: the ones asked for before compressed again ahead of the next one. */
  const learnedChanged = (kind, name) => {
    learnedRev.set(name, (learnedRev.get(name) ?? 0) + 1);
    const key = `${kind}\n${name}`;
    if (learnedDue.has(key) || !treeEncoded.has(`${key}\n1`)) return;
    learnedDue.set(key, setTimeout(() => {
      learnedDue.delete(key);
      try { brotliBest(encodedJson(`${key}\n1`, learnedText(kind, name, true))); } catch (e) { console.warn(`orthros: ${kind} of ${name}: ${e.message}`); }
    }, opts.learnedPackMs ?? 30_000).unref());
  };

  /** compressed range transport totals (requests, bytes read, bytes sent, encoding time) */
  // (split by kind: `demand` the game's own reads (&s=), `bg` the background downloads (&p=1); `ms` the time from the
  // request to the last byte handed to the socket, simulated link included)
  // (testing: opts.netTrace, a file — one line per compressed range answered: start s, duration s, kind, file, range, bytes sent,
  // and how the units saw it: hit / raw / miss / none, pcm1 for an audio unit)
  const netTrace = opts.netTrace ? (line) => { try { fs.appendFileSync(opts.netTrace, line + '\n'); } catch { /* no trace */ } } : null;
  const netStats = { requests: 0, raw: 0, sent: 0, encodeMs: 0, cacheHits: 0, brHits: 0, joined: 0, demand: { requests: 0, sent: 0, ms: 0 }, want: { requests: 0, sent: 0, ms: 0, aborted: 0 }, places: { posts: 0, records: 0, dropped: 0, gets: 0, found: 0 }, bg: { requests: 0, sent: 0, ms: 0, aborted: 0 } };
  /** encoded ranges kept for the next players (key: file, mtime, range, encoding), least recently used first out */
  const encodedCache = new Map(); let encodedBytes = 0;
  const ENCODED_CACHE_MAX = opts.encodedCacheBytes ?? 256 * 1024 * 1024;
  /** ranges being encoded: key -> { joined: the requests of the same range waiting for it, job: its queued job, kind } */
  const encoding = new Map();
  /**
   * The ranges encoded on the fly, at most ENCODE_JOBS at once, the game's own reads (demand) before the background
   * ones: each takes a thread of libuv's pool (4) for its read and its compression, which the other requests' file
   * reads share — under 20 players ~120 compressions waited there at once, each with its range and its encoder's
   * state (the server's resident memory 180 MB -> 1.6 GB, measured), the game's reads behind the downloads. A request
   * whose client left before its turn is not encoded (`wanted` false: `drop` instead).
   */
  // (the pool's size less two, its other requests' reads; every third job a background one when both wait: the
  // downloads that make a game's next reads local go on under a busy server. Between the two, `want`: the ranges an
  // engine announced it reads next (&w=1, docs/slow-network.md "Announced reads") — its load waits for them, after the
  // game's reads of the moment)
  const ENCODE_JOBS = opts.encodeJobs ?? Math.max(2, (Number(process.env.UV_THREADPOOL_SIZE) || 4) - 2);
  const encodeQueue = { demand: [], want: [], bg: [] };
  let encodeRunning = 0, encodePicks = 0;
  const encodePump = () => {
    while (encodeRunning < ENCODE_JOBS) {
      const bgTurn = ++encodePicks % 3 === 0 && encodeQueue.bg.length > 0;
      const j = (bgTurn ? encodeQueue.bg.shift() : encodeQueue.demand.shift() ?? encodeQueue.want.shift() ?? encodeQueue.bg.shift()); if (!j) return;
      if (!j.wanted()) { j.drop(); continue; }
      encodeRunning++;
      let once = false;
      j.run(() => { if (once) return; once = true; encodeRunning--; encodePump(); });
    }
  };
  /** a job queued in `kind`'s queue (returned: a demand request joining it may move it to the demand queue) */
  const encodeSlot = (kind, wanted, run, drop) => { const j = { wanted, run, drop }; (encodeQueue[kind] ?? encodeQueue.demand).push(j); encodePump(); return j; };
  /** brotli's window for `n` bytes: the smallest that holds them (10..24 bits; the ring is 2^lgwin - 16) */
  const brWindow = (n) => { let w = 10; while (w < 24 && (1 << w) - 16 < n) w++; return w; };
  // (`light`: a light copy of `file` — resolveLightFile — its bytes instead of the file's)
  const sendRangeEncoded = (req, res, file, r, kind = 'demand', light = null) => {
    const tReq = performance.now();
    let st = light?.st; if (!st) try { st = fs.statSync(file); } catch { return send(res, 404, 'not found'); }
    const rm = /^(\d+)-(\d+)$/.exec(r);
    if (!rm) return send(res, 400, 'bad range');
    const start = Number(rm[1]), end = Math.min(Number(rm[2]), light ? light.copy.size : st.size);
    if (!(start < end) || end - start > 64 * 1024 * 1024) return send(res, 416, 'bad range');
    const accept = String(req.headers['accept-encoding'] ?? '');
    // (on the fly: zstd, else brotli at a quality that costs about gzip's time — Cloudflare forwards gzip and br only —,
    // else gzip)
    const br = /\bbr\b/.test(accept);
    let enc = zlib.zstdCompress && /\bzstd\b/.test(accept) ? 'zstd' : br ? 'br' : /\bgzip\b/.test(accept) ? 'gzip' : null;
    // (&pad=1: one byte (0) before the range — a page that reads it as text, the only synchronous binary read of a
    // window, x-user-defined, drops it; without it a range starting with a byte-order mark would be decoded as UTF-8/16)
    const pad = /[?&]pad=1(&|$)/.test(req.url) ? 1 : 0;
    const reply = (body, encoding) => {
      netStats.requests++; netStats.raw += end - start; netStats.sent += body.length;
      const k = netStats[kind]; k.requests++;
      let finished = false;
      res.on('finish', () => { finished = true; k.sent += body.length; k.ms += performance.now() - tReq; netTrace?.(`${(tReq / 1000).toFixed(1)} ${((performance.now() - tReq) / 1000).toFixed(2)} ${kind === 'bg' && /[?&]a=1/.test(req.url) ? 'ahead' : kind} ${path.basename(file)} ${start}-${end} ${body.length}${unitSeen ? ' ' + unitSeen : ''}${codec ? ' ' + codec : ''}`); });
      res.on('close', () => { if (!finished && k.aborted !== undefined) k.aborted++; });
      const h = headers({ 'Content-Type': 'application/octet-stream', 'Content-Length': body.length, 'X-Orthros-Raw': end - start });
      // (X-Orthros-Unit: how the precompressed units saw the request — hit, raw (kept as is), miss, or none: not a unit)
      if (unitSeen) h['X-Orthros-Unit'] = unitSeen;
      if (codec) h['X-Orthros-Codec'] = codec;
      if (encoding) h['Content-Encoding'] = encoding;
      const go = () => { if (!res.headersSent) res.writeHead(200, h); res.end(body); };
      // (simulated link: the headers after the round trip, the body once it crossed — the client's time to the first
      // byte is the round trip, as on a real connection)
      if (link) viaLink(res, body.length, go, () => { res.writeHead(200, h); res.flushHeaders(); }); else go();
    };
    // a unit made ahead (br-cache.js: a whole block or a single piece, brotli 11) when the request is one and takes br;
    // missed, it is asked for (made in the background) and this request goes the dynamic way
    const unit = brCache && br && !pad ? unitOf(start, end, light ? light.copy.size : st.size) : null;
    // (&pc=1: the page decodes the audio units — a PCM transport container, X-Orthros-Codec: pcm1, src/vfs/pcm-codec.js —;
    // one made is sent before the brotli unit, its bytes fewer)
    let codec = null, unitSeen = null;
    const pcm = unit && /[?&]pc=1(&|$)/.test(req.url) ? brCache.lookupPcm(file, st, light, unit) : null;
    if (pcm) {
      return fs.readFile(pcm.path, (err, body) => {
        if (!err && body.length === pcm.bytes) { netStats.pcmHits = (netStats.pcmHits ?? 0) + 1; codec = 'pcm1'; unitSeen = 'hit'; return reply(body, 'br'); }
        brCache.dropPcm(file, st, light, unit); brUnit();
      });
    }
    return brUnit();
    function brUnit() {
      const pre = unit && brCache.lookup(file, st, light, unit);
      unitSeen = brCache && br && !pad ? (unit ? (pre ? (pre.raw ? 'raw' : 'hit') : 'miss') : 'none') : null;
      if (unit) brCache.want(file, st, light, unit); // (made when missing — the unit, or its audio form)
      if (pre?.raw) enc = null; // (brotli saves too little there: as it is)
      else if (pre) {
        return fs.readFile(pre.path, (err, body) => {
          if (!err && body.length === pre.bytes) { netStats.brHits++; return reply(body, 'br'); }
          brCache.drop(file, st, light, unit); unitSeen = 'miss'; brCache.want(file, st, light, unit); dynamic();
        });
      }
      dynamic();
    }
    function dynamic() {
      const key = `${light ? LIGHT_DIR + '|' : ''}${file}|${st.mtimeMs}|${start}-${end}|${enc}|${pad}`;
      const hit = encodedCache.get(key);
      if (hit) { encodedCache.delete(key); encodedCache.set(key, hit); netStats.cacheHits++; return reply(hit.body, hit.encoding); }
      // (the same range being encoded for another player — a launch set's blocks, asked by every new one —: its answer)
      const waiting = encoding.get(key);
      if (waiting) {
        netStats.joined++;
        // (a game's read joining a background request still queued: the job moves to the demand queue — else the read
        // would wait behind the downloads; an announced one joining a download, to the want queue)
        const rank = { bg: 0, want: 1, demand: 2 };
        if (rank[kind] > rank[waiting.kind]) {
          const q = encodeQueue[waiting.kind], i = q.indexOf(waiting.job);
          if (i >= 0) { q.splice(i, 1); encodeQueue[kind].push(waiting.job); }
          waiting.kind = kind;
        }
        // (its res kept: the job is still wanted while any of its clients is)
        const cb = (err, entry) => (err ? send(res, 500, String(err)) : reply(entry.body, entry.encoding)); cb.res = res;
        waiting.joined.push(cb); return;
      }
      const read = (buf, done) => (light ? readLight(file, light.copy, start, end, buf, pad, done) : fs.open(file, 'r', (err, fd) => {
        if (err) return done(err);
        fs.read(fd, buf, pad, end - start, start, (err2, n) => { fs.close(fd, () => {}); done(err2 ?? (n === end - start ? null : new Error('short read'))); });
      }));
      if (!enc) { const buf = Buffer.alloc(end - start + pad); return read(buf, (err) => (err ? send(res, 500, String(err)) : reply(buf, null))); }
      const pending = { joined: [], job: null, kind }; encoding.set(key, pending);
      const finish = (err, entry) => { encoding.delete(key); if (err) send(res, 500, String(err)); else reply(entry.body, entry.encoding); for (const f of pending.joined) f(err, entry); };
      pending.job = encodeSlot(kind, () => !res.destroyed || pending.joined.some((f) => !f.res.destroyed), (release) => {
        const buf = Buffer.alloc(end - start + pad);
        read(buf, (err) => {
          if (err) { release(); return finish(err); }
          const t0 = performance.now();
          const done = (err3, out) => {
            release();
            netStats.encodeMs += performance.now() - t0;
            // (not worth it: sent as is — the encoded form is still cached, as the raw bytes)
            const entry = !err3 && out.length < buf.length * 0.92 ? { body: out, encoding: enc } : { body: buf, encoding: null };
            encodedCache.set(key, entry); encodedBytes += entry.body.length;
            for (const [k, v] of encodedCache) { if (encodedBytes <= ENCODED_CACHE_MAX) break; encodedCache.delete(k); encodedBytes -= v.body.length; }
            finish(null, entry);
          };
          if (enc === 'zstd') zlib.zstdCompress(buf, { params: { [zlib.constants.ZSTD_c_compressionLevel]: 3 } }, done);
          // (a window no larger than the range: brotli's encoder state is sized by it — 4 MiB rings for 64 KiB pieces)
          else if (enc === 'br') zlib.brotliCompress(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length, [zlib.constants.BROTLI_PARAM_LGWIN]: brWindow(buf.length) } }, done);
          else zlib.gzip(buf, { level: 4 }, done);
        });
      }, () => finish(new Error('gone')));
    }
  };

  /**
   * Batched ranges (docs/slow-network.md "Batched requests"): POST /gamezb/<manifest>?p=1 (or w=1: announced), the body
   * a JSON array [[path, start, end], ...] (end exclusive; paths as /gamez's, light copies' under LIGHT_DIR too). The
   * answer is the ranges one after another, in the body's order, each framed — its length (u32 little-endian), then its
   * bytes: the client checks every length against the range it asked before taking the bytes —, compressed together as
   * one stream (brotli q5
   * with a window holding the whole batch, else zstd, else gzip — Content-Encoding: the browser decodes it). One round
   * trip for many small pieces, and the pieces' common bytes compressed once: a mod's .ini files 0.076 of their bytes
   * on the wire against 0.199 as precompressed 64 KiB units, its near-identical .bse files 0.003 against 0.32 (Age of the
   * Ring's launch set, measured). Never learned (background or announced only). `items`: [{ file, light, start, end }].
   */
  const BATCH_ITEMS = 1024, BATCH_BYTES = 16 << 20;
  const sendBatchEncoded = (req, res, items, kind) => {
    const tReq = performance.now();
    let total = 0;
    for (const [i, it] of items.entries()) {
      let st = it.light?.st; if (!st) try { st = fs.statSync(it.file); } catch { return send(res, 404, 'batch item not found'); }
      // (a range past the file's end is refused, never cut: the file changed since the client's tree was read — a game
      // updated —, and a shorter item would have shifted the next ones' bytes into it. 416: the client asks each run alone)
      if (it.end > (it.light ? it.light.copy.size : st.size)) return send(res, 416, 'batch item out of range');
      it.at = total + 4 * (i + 1); total += it.end - it.start;
    }
    if (total > BATCH_BYTES) return send(res, 413, 'batch too large');
    // (the stream: each item's u32 length, then its bytes)
    const streamBytes = total + 4 * items.length;
    const accept = String(req.headers['accept-encoding'] ?? '');
    const enc = /\bbr\b/.test(accept) ? 'br' : zlib.zstdCompress && /\bzstd\b/.test(accept) ? 'zstd' : /\bgzip\b/.test(accept) ? 'gzip' : null;
    const reply = (body, encoding) => {
      netStats.requests++; netStats.raw += total; netStats.sent += body.length;
      netStats.batches = (netStats.batches ?? 0) + 1; netStats.batchItems = (netStats.batchItems ?? 0) + items.length;
      const k = netStats[kind]; k.requests++;
      let finished = false;
      res.on('finish', () => { finished = true; k.sent += body.length; k.ms += performance.now() - tReq; netTrace?.(`${(tReq / 1000).toFixed(1)} ${((performance.now() - tReq) / 1000).toFixed(2)} ${kind === 'want' ? 'want' : 'bg'} batch:${items.length} ${path.basename(items[0].file)} 0-${total} ${body.length} batch ${items.map((it) => `${path.basename(it.file)}:${it.start}-${it.end}`).join(',')}`); });
      res.on('close', () => { if (!finished && k.aborted !== undefined) k.aborted++; });
      // (X-Orthros-Wire-Length: the encoded size, for the client's accounting of the link — a proxy may recode the
      // answer or drop its Content-Length)
      const h = headers({ 'Content-Type': 'application/octet-stream', 'Content-Length': body.length, 'X-Orthros-Raw': total, 'X-Orthros-Items': items.length, 'X-Orthros-Wire-Length': String(body.length) });
      if (encoding) h['Content-Encoding'] = encoding;
      // (simulated link: the body written as it crosses — a batch is read as it arrives, its first runs before its last)
      let sent = 0;
      const go = () => { if (!res.headersSent) res.writeHead(200, h); res.end(body.subarray(sent)); };
      if (link) viaLink(res, body.length, go, () => { res.writeHead(200, h); res.flushHeaders(); }, (n) => { const upto = n - (n % 16384); if (upto > sent) { res.write(body.subarray(sent, upto)); sent = upto; } }); else go();
    };
    const readAll = (buf, done) => {
      let left = items.length, failed = null;
      const one = (err) => { failed ??= err; if (--left === 0) done(failed); };
      for (const it of items) {
        if (it.light) { readLight(it.file, it.light.copy, it.start, it.end, buf, it.at, one); continue; }
        fs.open(it.file, 'r', (err, fd) => {
          if (err) return one(err);
          fs.read(fd, buf, it.at, it.end - it.start, it.start, (err2, n) => { fs.close(fd, () => {}); one(err2 ?? (n === it.end - it.start ? null : new Error('short read'))); });
        });
      }
    };
    encodeSlot(kind, () => !res.destroyed, (release) => {
      const buf = Buffer.alloc(streamBytes);
      for (const it of items) buf.writeUInt32LE(it.end - it.start, it.at - 4);
      readAll(buf, (err) => {
        if (err) { release(); return send(res, 500, String(err)); }
        if (!enc) { release(); return reply(buf, null); }
        const t0 = performance.now();
        const done = (err3, out) => {
          release(); netStats.encodeMs += performance.now() - t0;
          if (!err3 && out.length < buf.length * 0.92) reply(out, enc); else reply(buf, null);
        };
        if (enc === 'br') zlib.brotliCompress(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length, [zlib.constants.BROTLI_PARAM_LGWIN]: brWindow(buf.length) } }, done);
        else if (enc === 'zstd') zlib.zstdCompress(buf, { params: { [zlib.constants.ZSTD_c_compressionLevel]: 3 } }, done);
        else zlib.gzip(buf, { level: 4 }, done);
      });
    }, () => {});
  };

  // (a game's saves on the account under its versions' profile keys — and, readable, under the versions' names the
  // copies of before; nothing else)
  const accountApi = opts.accountsDir ? createAccountApi(opts.accountsDir, { publicOrigin: opts.accountOrigin, allowedGame: (game) => manifests.has(game) || profiles().has(game) || !!getManifest(game),
    // (the catalog as loaded: a profile key that is no version's name never reloads it — every save request names one)
    profileKeyOf: (game) => manifests.get(game)?.profileKey ?? null,
    // (a game a player can star: one of the catalog's — /api/manifests' gameId)
    knownGame: (id) => { for (const [name, m] of manifests) if ((m.gameId ?? name) === id) return true; return false; },
    // (the players' libraries, library.js: the games — /api/manifests' gameId — and their versions; the administration)
    catalog: () => libraryCatalog(), admins: opts.admins ?? [], shareOrigin: opts.shareOrigin ?? null, notice: opts.ownerNotice ?? null,
    ...(opts.accountMaxUserBytes ? { maxUserBytes: opts.accountMaxUserBytes } : {}), ...(opts.accountGoogle ? { google: opts.accountGoogle } : {}) }) : null;
  // (the players' copies kept per version, merged once into their game's profile: before any request)
  if (accountApi) {
    try {
      const settingsOf = (key) => [...new Set((profiles().get(key) ?? []).flatMap((n) => manifests.get(n)?.profileSettings ?? []))];
      const done = accountApi.migrateProfiles(profiles(), { settingsOf });
      if (done.merged || done.skipped) console.log(`account saves: ${done.merged} shared profile(s) made from the versions' copies, ${done.skipped} left as they were`);
    } catch (e) { console.error('account saves: the shared profiles were not made:', e); }
  }
  // (the Orthros account is a player's only identity: undefined on a server without accounts, null when nobody is signed in —
  // nor a guest account, which has no name to show in a game yet: D173)
  const identify = (req) => (accountApi ? accountApi.namedSession(req) ?? null : undefined);
  // (the same, a guest account too: what a player has of their own without a name to show)
  const identifyAny = (req) => (accountApi ? accountApi.session(req) ?? null : undefined);
  // ---- the players' libraries (DECISIONS.md D170, library.js): on a server with accounts, a version's data, pages,
  // learned data and multiplayer only for a player whose library has its game (opts.access false, `--open`: for all).
  // The server's own jobs — a request from this machine that did not come through the front proxy, which always says
  // X-Forwarded-For (the snapshot sessions, the test tools) — read every game.
  const access = !!accountApi && opts.access !== false;
  const internal = fromThisMachine;
  /** The catalog's games for the libraries: { id, title, versions: [{ name, version, runtime, hidden }] }. */
  function libraryCatalog() {
    const out = new Map();
    for (const [name, m] of manifests) {
      const id = m.gameId ?? name;
      if (!out.has(id)) out.set(id, { id, title: m.name ?? name, versions: [] });
      out.get(id).versions.push({ name, version: m.version ?? null, runtime: runtimeOf(m), hidden: !!m.hidden });
    }
    return [...out.values()];
  }
  // (the versions a set of games reads: theirs, their shared bases, the versions they mount or sit on — versionOwners —
  // and the versions their languages run; by set and catalog)
  const reachable = new Map();
  function versionsOf(games) {
    const key = [...games].sort().join('\n'), hit = reachable.get(key);
    if (hit?.manifests === manifests) return hit.names;
    const names = new Set();
    const add = (n) => {
      if (names.has(n)) return; names.add(n);
      const m = anyManifest(n); if (!m) return;
      for (const o of versionOwners(manifests, n).owners) add(o);
      for (const d of m.extraMounts ?? []) if (d?.manifest) add(d.manifest);
      for (const v of Object.values(m.openmw?.languageVersions ?? {})) add(v);
    };
    for (const [n, m] of manifests) if (games.has(m.gameId ?? n)) add(n);
    for (const [n, b] of bases) if (games.has(b.gameId)) add(n);
    if (reachable.size > 200) reachable.clear();
    reachable.set(key, { manifests, names });
    return names;
  }
  // (who a request is, kept a few seconds by its cookies: a game's loading asks hundreds of ranges)
  const players = new Map();
  function playerOf(req) {
    const c = String(req.headers.cookie ?? ''), t = Date.now(), hit = players.get(c);
    if (hit && hit.until > t) return hit.user;
    const user = accountApi.session(req) ?? null;
    if (players.size > 2000) players.clear();
    players.set(c, { user, until: t + 10_000 });
    return user;
  }
  /** The games request `req` may list — its player's, a guest account's too: a Set of game ids, or null: all of them. */
  const gamesFor = (req) => (!access || internal(req) ? null : accountApi.library.gamesOf(playerOf(req)));
  /** Request `req` may read version `name`'s data and pages. */
  const mayPlay = (req, name) => { const games = gamesFor(req); return games === null || versionsOf(games).has(name); };
  // (the paths that are a version's: its data, its manifest, tree and learned data, its multiplayer, its port's page)
  const VERSION_PATH = /^\/(?:gamez|game)\/([^/]+)\/|^\/gamezb\/([^/]+)$|^\/api\/(?:manifest|tree|twins|regions|heat|hotcode|programs|snapshot|warm-learned|profile-seed|prefetch|places|rooms|udp|map-image|mmo)\/([^/]+)|^\/ports\/[a-z0-9]+\/([^/]+)\//;
  const versionOfPath = (p) => { const m = p === null ? null : VERSION_PATH.exec(p); return m ? m[1] ?? m[2] ?? m[3] ?? m[4] : null; };
  // the shared worlds of the versions whose manifest has an `mmo` entry (src/server/mmo.js): none without accounts
  const mmoDir = accountApi ? path.resolve(opts.mmoDir ?? path.join(opts.accountsDir, 'mmo')) : null;
  const mmo = mmoApi({ getManifest, identify, dir: mmoDir, log: opts.mmoLog ?? ((m) => console.log(m)), ...(opts.mmoNow ? { now: opts.mmoNow } : {}) });
  // Localized OpenMW masters need separate simulations, caches and save histories.
  // (`ok`: openmwInstalled's answers by version, kept for one answer — /api/manifests asks it of each version for each
  // of its languages)
  const openmwOk = (target, man, memo, ok) => {
    if (!ok) return openmwInstalled(man, enginesDir, memo ?? listings);
    if (!ok.has(target)) ok.set(target, openmwInstalled(man, enginesDir, memo));
    return ok.get(target);
  };
  function portLanguages(man, id, memo = null, ok = null) {
    if (man.runtime !== 'openmw' || !man.openmw.languageVersions) return {};
    const languageLaunchUrls = {}, languageVersions = {};
    for (const [code, target] of Object.entries(man.openmw.languageVersions)) {
      const other = getManifest(target);
      if (other?.runtime === 'openmw' && other.gameId === man.gameId && other.languages?.includes(code) && openmwOk(target, other, memo, ok)) {
        languageLaunchUrls[code] = portLaunchUrl(target, other);
        if (target !== id) languageVersions[code] = target; // (the version a language runs: the home's card prepares and downloads it)
      }
    }
    // Keep the current language visible even while another localization is incomplete.
    for (const code of man.languages ?? []) languageLaunchUrls[code] ??= portLaunchUrl(id, man);
    return { languages: Object.keys(languageLaunchUrls), contentLanguages: man.languages ?? [], languageLaunchUrls, languageVersions };
  }
  const mapImages = new Map(); // (the lobby's map pictures, compressed: file|mtime -> { raw, gzip, zstd })
  const rooms = roomsApi({ getManifest, identify, ...(opts.roomsRequest ? { request: opts.roomsRequest } : {}) });
  // (the Minecraft ports: the names players chose — kept beside the accounts —, their server's state, their connections)
  const mcNames = nameRegistry(namesFile(opts.accountsDir));
  const minecraft = minecraftApi({ getManifest, registry: mcNames, identify, player: identifyAny, ...(opts.minecraftStatus ? { status: opts.minecraftStatus } : {}) });
  // (the resource packs the Minecraft servers send, kept and served by this site: opts.minecraftPacksDir)
  let hotCode = null; if (opts.hotCodeDir) try { hotCode = new HotCodeStore(opts.hotCodeDir); } catch (e) { console.log(`hot packs not kept: ${e.message}`); } // (the browsers': hot-code-store.js)
  const mcPacks = minecraftPacks({ getManifest, dir: opts.minecraftPacksDir ?? null, ...(opts.minecraftPacksFetch ? { fetchImpl: opts.minecraftPacksFetch } : {}) });
  // (an account's private worlds, a guest's too, on the game's own server: their manager's routes, and the gateway's way to them)
  const mcWorlds = minecraftWorlds({ getManifest, registry: mcNames, identify: identifyAny, allowed: (req, version) => !access || mayPlay(req, version), ...(opts.minecraftWorldsRequest ? { request: opts.minecraftWorldsRequest } : {}) });
  // (Open to LAN: a player's world opened to the version's other players — a private world, or one of the browser's own)
  const mcLan = minecraftLan({ getManifest, accept: acceptWebSocket, registry: mcNames, identify, player: identifyAny, allowed: (req, version) => !access || mayPlay(req, version), worlds: mcWorlds, log: (m) => console.log(m) });
  const mcGateway = minecraftGateway({ getManifest, accept: acceptWebSocket, registry: mcNames, identify, player: identifyAny, worlds: mcWorlds, lan: mcLan, log: (m) => console.log(m) });
  // (an account merged into another or deleted: its names and its private worlds follow — those of before this start too)
  if (accountApi) {
    const names = () => { for (const { from, into } of accountApi.gone.all()) mcNames.follow(`u:${from}`, into && `u:${into}`); };
    names(); mcNames.purge((owner) => accountApi.exists(owner.slice(2)));
    const follow = mcWorlds.followAccounts(accountApi.gone, () => [...manifests.keys()], { retryMs: opts.minecraftWorldsRetryMs });
    accountApi.gone.listen(() => { names(); follow(); });
    follow();
  }
  const openmw = openmwProxy({ getManifest, session: accountApi?.namedSession, ownsToken: accountApi?.ownsPortToken });
  const openmwAccounts = accountBridge({ accountsDir: opts.accountsDir, accountApi, getManifest });
  const server = http.createServer((req, res) => {
    let url; try { url = new URL(req.url, 'http://x'); } catch { return send(res, 400, 'bad path'); }
    const p = requestPath(url.pathname);
    if (p === null) return send(res, 400, 'bad path');
    try {
      // (a game not in the player's library: its port's page leads home, the rest is refused)
      if (access) {
        const name = versionOfPath(p);
        if (name !== null && !mayPlay(req, name)) {
          if (/^\/ports\/[a-z0-9]+\/[^/]+\/$/.test(p)) { res.writeHead(302, headers({ Location: '/', 'Cache-Control': 'no-store' })); return res.end(); }
          return send(res, 403, 'not in your library', { 'Cache-Control': 'no-store' });
        }
      }
      if (openmwAccounts.handle(req, res, url) || openmw.handle(req, res, url) || mmo.handle(req, res, url)) return;
      // (the multiplayer rooms of a browser port, from its server manager)
      if (p.startsWith('/api/rooms/') && rooms.handle(req, res, url)) return;
      if (p.startsWith('/api/minecraft/') && (minecraft.handle(req, res, url) || mcWorlds.handle(req, res, url) || mcLan.handle(req, res, url))) return;
      if (p.startsWith(PROXY_PATH + '/') && mcGateway.http(req, res, url)) return;
      // (a map's picture for the lobby: the game's own overview, multiplayer.mapImage)
      { const m = /^\/api\/map-image\/([^/]+)\/([^/]+)$/.exec(p);
        if (m) {
          const file = mapImageFile(getManifest(m[1]), m[2]); if (!file) return send(res, 404, 'no picture');
          // (compressed once, kept: an 8-bit bitmap of the game shrinks several times; the browser draws it)
          let st; try { st = fs.statSync(file); } catch { return send(res, 404, 'no picture'); }
          const key = `${file}|${st.mtimeMs}`, accept = String(req.headers['accept-encoding'] ?? ''); let packed = mapImages.get(key);
          if (!packed) {
            packed = fs.promises.readFile(file).then(async (raw) => ({ raw, gzip: await compressed(zlib.gzip, raw, { level: 9 }), zstd: zlib.zstdCompress ? await compressed(zlib.zstdCompress, raw) : null }), () => null);
            mapImages.set(key, packed); if (mapImages.size > 200) mapImages.delete(mapImages.keys().next().value);
          }
          return void packed.then((done) => {
            if (!done) { mapImages.delete(key); return send(res, 404, 'no picture'); }
            const enc = done.zstd && /\bzstd\b/.test(accept) ? 'zstd' : done.gzip && /\bgzip\b/.test(accept) ? 'gzip' : null;
            const body = enc ? done[enc] : done.raw;
            res.writeHead(200, headers({ 'Content-Type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream', 'Cache-Control': 'public, max-age=86400', 'Vary': 'Accept-Encoding', 'Content-Length': body.length, ...(enc ? { 'Content-Encoding': enc } : {}) }));
            res.end(req.method === 'HEAD' ? undefined : body);
          });
        } }
      if (p === '/api/account' || p.startsWith('/api/account/') || p === '/api/cloud' || p.startsWith('/api/cloud/') || p.startsWith('/api/admin/')) {
        if (!accountApi) return send(res, 503, 'accounts unavailable');
        accountApi(req, res).catch((e) => { console.error('account API:', e); if (!res.headersSent) send(res, e.status ?? 500, 'account API error'); else res.destroy(); });
        return;
      }
      // (the version: of the build the page names — withBuild —, else of the one a page loaded now gets; `build` its id)
      if (p === '/api/config') { const b = namedBuild(url) ?? pageBuild(req, url); const glOverrides = readGlOverrides(); return send(res, 200, JSON.stringify({ version: b ? `${b.version ?? '?'}/${b.id}` : buildVersion(), build: b?.id ?? null, defaultManifest: opts.defaultManifest ?? null, telemetry: !!opts.telemetryDir, accounts: !!accountApi, library: access, google: !!accountApi?.googleEnabled(), mmo: !!mmoDir, encodedRanges: true, prefetch: true, programCache: true, regionCache: true, profileSeed: true, ...(glOverrides ? { glOverrides } : {}) }), { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); }
      // (the sources snapshots depend on, docs/snapshot.md: a page keeps its snapshot of a game only while they are the same
      // — the sources of the build it runs, `build=`: a page of a build no longer kept gets none, no snapshot of another
      // version's machine restored)
      if (p === '/api/snapshot-sources') {
        const named = namedBuild(url);
        if (named === null) return send(res, 410, 'build no longer served', { 'Cache-Control': 'no-store' });
        return send(res, 200, JSON.stringify(sourcesOf(named ?? pageBuild(req, url))), { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' });
      }
      // (the build a page loaded now gets, the live tree's and the stable pin: tools/ops/build-channel.mjs, docs/builds.md)
      if (p === '/api/build') {
        const b = pageBuild(req, url);
        return send(res, 200, JSON.stringify(b ? { build: b.id, version: b.version, live: builds.live.id, start: builds.startBuild.id, stable: builds.pin.stable, mode: builds.pin.mode, channel: channelOf(req, url) ?? 'default' } : { build: null, version: buildVersion() }), { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      }
      if (p === '/api/telemetry' && req.method === 'POST') {
        if (!opts.telemetryDir) return send(res, 404, 'telemetry off');
        // (256 KB per batch; a flicker capture — one per session, src/shared/flicker-record.js — up to CAPTURE_POST_MAX_BYTES,
        // within the day's limits: FLICKER_CAPTURES_PER_DAY; a display report — src/shared/display-report.js — up to
        // REPORT_POST_MAX_BYTES, within its own: DISPLAY_REPORTS_PER_DAY; a draw probe — src/shared/draw-probe.js — up to
        // DRAW_PROBE_POST_MAX_BYTES: DRAW_PROBES_PER_DAY)
        const POST_MAX = Math.max(CAPTURE_POST_MAX_BYTES, REPORT_POST_MAX_BYTES);
        const chunks = []; let size = 0;
        req.on('data', (d) => { size += d.length; if (size <= POST_MAX) chunks.push(d); });
        req.on('end', () => {
          // (a body the record's handling cannot take — JSON nested deeper than JSON.stringify's stack, a sanitizer's
          // throw — is refused, never thrown out of this event handler: that would end the process)
          try {
            if (size > POST_MAX) return send(res, 413, 'too large');
            let rec; try { rec = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(res, 400, 'bad json'); }
            let line;
            if (rec?.event !== 'display-report' && size > CAPTURE_POST_MAX_BYTES) return send(res, 413, 'too large');
            if (rec?.event === 'display-report') {
              if (size > REPORT_POST_MAX_BYTES) return send(res, 413, 'too large');
              const v = sanitizeDisplayReport(rec); if (!v.ok) return send(res, 400, v.error);
              line = JSON.stringify({ at: new Date().toISOString(), ...v.rec }) + '\n'; // (before it is counted: one that cannot be written takes no place)
              const now = Date.now(), day = new Date(now).toISOString().slice(0, 10), c = displayReports.day === day ? displayReports : (displayReports = { day, n: 0 });
              for (const [k, x] of reportClients) if (x.until <= now) reportClients.delete(k);
              for (const [k, at] of reportSessions) if (now - at >= REPORT_GAP_MS) reportSessions.delete(k);
              const fwd = String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim(), client = clientNet(fwd || String(req.socket.remoteAddress ?? ''));
              const cl = reportClients.get(client);
              if (reportSessions.has(v.rec.session)) return send(res, 429, 'one display report a minute');
              if ((cl?.n ?? 0) >= DISPLAY_REPORTS_PER_CLIENT) return send(res, 429, 'too many display reports, try later');
              if (c.n >= DISPLAY_REPORTS_PER_DAY) return send(res, 429, 'enough display reports today');
              c.n++; reportSessions.set(v.rec.session, now);
              if (cl) cl.n++; else reportClients.set(client, { n: 1, until: now + FLICKER_CLIENT_WINDOW_MS });
            } else if (rec?.event === 'draw-probe') {
              if (size > DRAW_PROBE_POST_MAX_BYTES) return send(res, 413, 'too large');
              const v = sanitizeDrawProbe(rec); if (!v.ok) return send(res, 400, v.error);
              line = JSON.stringify({ at: new Date().toISOString(), ...v.rec }) + '\n'; // (before it is counted: one that cannot be written takes no place)
              const now = Date.now(), day = new Date(now).toISOString().slice(0, 10);
              const fwd = String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim(), client = clientNet(fwd || String(req.socket.remoteAddress ?? ''));
              // (a display report's probe — the player asked, src/gfx/flicker-probe.js reportStep —: one per report, within
              // the reports' own limits, beside the session's own probe)
              const rid = v.rec.trigger?.why === 'report' ? Number(v.rec.trigger.id) : NaN;
              if (Number.isInteger(rid)) {
                const c = reportProbes.day === day ? reportProbes : (reportProbes = { day, n: 0, keys: new Set() }), key = `${v.rec.session}:${rid}`;
                for (const [k, x] of reportProbeClients) if (x.until <= now) reportProbeClients.delete(k);
                const cl = reportProbeClients.get(client);
                if (c.keys.has(key)) return send(res, 429, 'this display report sent its draw probe');
                if ((cl?.n ?? 0) >= DISPLAY_REPORTS_PER_CLIENT) return send(res, 429, 'too many draw probes, try later');
                if (c.n >= DISPLAY_REPORTS_PER_DAY) return send(res, 429, 'enough draw probes today');
                c.n++; c.keys.add(key);
                if (cl) cl.n++; else reportProbeClients.set(client, { n: 1, until: now + FLICKER_CLIENT_WINDOW_MS });
              } else {
                const c = drawProbes.day === day ? drawProbes : (drawProbes = { day, n: 0, sessions: new Set() });
                for (const [k, x] of drawProbeClients) if (x.until <= now) drawProbeClients.delete(k);
                const cl = drawProbeClients.get(client);
                if (c.sessions.has(v.rec.session)) return send(res, 429, 'this session sent its draw probe');
                if ((cl?.n ?? 0) >= DRAW_PROBES_PER_CLIENT) return send(res, 429, 'too many draw probes, try later');
                if (c.n >= DRAW_PROBES_PER_DAY) return send(res, 429, 'enough draw probes today');
                c.n++; c.sessions.add(v.rec.session);
                if (cl) cl.n++; else drawProbeClients.set(client, { n: 1, until: now + FLICKER_CLIENT_WINDOW_MS });
              }
            } else if (rec?.event === 'flicker-capture') {
              const v = sanitizeFlickerRecord(rec); if (!v.ok) return send(res, 400, v.error);
              line = JSON.stringify({ at: new Date().toISOString(), ...v.rec }) + '\n'; // (before it is counted: one that cannot be written takes no place)
              const now = Date.now(), day = new Date(now).toISOString().slice(0, 10), c = flickerCaptures.day === day ? flickerCaptures : (flickerCaptures = { day, n: 0, sessions: new Set() });
              for (const [k, x] of flickerClients) if (x.until <= now) flickerClients.delete(k);
              const fwd = String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim(), client = clientNet(fwd || String(req.socket.remoteAddress ?? ''));
              const cl = flickerClients.get(client);
              if (c.sessions.has(v.rec.session)) return send(res, 429, 'this session sent its capture');
              if ((cl?.n ?? 0) >= FLICKER_CAPTURES_PER_CLIENT) return send(res, 429, 'too many captures, try later');
              if (c.n >= FLICKER_CAPTURES_PER_DAY) return send(res, 429, 'enough captures today');
              c.n++; c.sessions.add(v.rec.session);
              if (cl) cl.n++; else flickerClients.set(client, { n: 1, until: now + FLICKER_CLIENT_WINDOW_MS });
            } else if (size > 256 * 1024) return send(res, 413, 'too large');
            // (a passive session record, perf-record.js: its own size limit, checked and rebuilt from its known fields)
            if (rec?.event === 'perf') {
              if (size > PERF_MAX_BYTES) return send(res, 413, 'too large');
              const v = sanitizePerfRecord(rec); if (!v.ok) return send(res, 400, v.error);
              rec = v.rec;
            }
            line ??= JSON.stringify({ at: new Date().toISOString(), ...rec }) + '\n';
            const day = new Date().toISOString().slice(0, 10);
            fs.appendFile(path.join(opts.telemetryDir, `telemetry-${day}.jsonl`), line, () => {});
            send(res, 204, '');
          } catch { if (!res.headersSent) send(res, 400, 'bad record'); }
        });
        return;
      }
      // (a page picks its build at its load — the stable one, or with ?channel=main the live tree's: docs/builds.md)
      if (p === '/' || p === '/index.html') return sendHome(req, res, pageBuild(req, url), channelCookie(url));
      // (the privacy policy and the terms of use, at public addresses: the home screen, the account window and Google's sign-in link to them)
      if (p === '/privacy' || p === '/terms') return sendPage(req, res, `src/web/${p.slice(1)}.html`, pageBuild(req, url));
      if (p === '/api/manifests') {
        refreshCatalog();
        const memo = listings, ok = new Map(); // (the folders' listings, the OpenMW versions' checks: shared by the versions)
        const games = gamesFor(req); // (the player's library: its games' versions only — nobody signed in: none)
        const describe = ([name, m]) => {
          let bytes = null;
          try { if (fs.existsSync(m.folder) && (!m.baseFolder || fs.existsSync(m.baseFolder))) bytes = treeBytes(gameTree(name, m)); } catch { /* folder missing */ }
          const runtime = runtimeOf(m), port = runtime !== 'win32';
          return { name, title: m.name ?? name, gameId: m.gameId ?? name, version: m.version ?? null,
            versionOrder: m.versionOrder ?? 0, languages: m.languages ?? [], ...portLanguages(m, name, memo, ok), runtime, exe: port ? null : m.exe,
            modes: runtime === 'goldsrc' ? goldsrcModes(m.goldsrc) : runtime === 'openmw' ? openmwModes(m.openmw) : runtime === 're3' ? re3Modes(m.re3) : runtime === 'minecraft' ? minecraftModes(m.minecraft) : null, launchUrl: port ? portLaunchUrl(name, m) : null,
            description: m.description ?? null, descriptionFr: m.descriptionFr ?? null,
            hidden: !!m.hidden, modified: !!m.modified, cover: !!coverFile(m), coverV: coverStamp(m), bytes, owners: ownersOf(name, m).owners, launch: bytes === null ? null : launchOf(name, m), saveKey: port ? m.saveKey ?? null : null, mmo: !!m.mmo,
            profileKey: m.profileKey ?? name, // (the player's profile: shared by the versions of the game — docs/profiles.md)
            available: bytes !== null && (runtime !== 'goldsrc' || goldsrcInstalled(m, enginesDir)) && (runtime !== 'openmw' || openmwOk(name, m, memo, ok)) && (runtime !== 're3' || re3Installed(m, enginesDir)) && (runtime !== 'minecraft' || minecraftInstalled(m, enginesDir)) };
        };
        // (a few ms of them a turn of the event loop: the players' connections go on between two)
        const due = [...manifests].filter(([name, m]) => games === null || games.has(m.gameId ?? name)), out = [];
        const step = () => {
          for (const until = performance.now() + 5; out.length < due.length && performance.now() < until;) out.push(describe(due[out.length]));
          if (out.length < due.length) return void setImmediate(next);
          return send(res, 200, JSON.stringify(out), { 'Content-Type': 'application/json', ...(access ? { 'Cache-Control': 'private, no-store' } : {}) });
        };
        const next = () => { try { step(); } catch (e) { console.error('/api/manifests:', e); if (!res.headersSent) send(res, 500, 'the games could not be listed'); } };
        // (two turns: the file system's word of a change made before this request is read first — dir-watch.js)
        return void setImmediate(() => setImmediate(next));
      }
      // the administration's page (library.js): its administrators only, the others sent home
      if (p === '/admin') {
        if (!accountApi?.library.isAdmin(accountApi.session(req))) { res.writeHead(302, headers({ Location: '/', 'Cache-Control': 'no-store' })); return res.end(); }
        return sendPage(req, res, 'src/web/admin.html', pageBuild(req, url), { 'Cache-Control': 'private, no-store' });
      }
      let m = /^\/api\/manifest\/([^/]+)$/.exec(p);
      if (m) {
        const man = getManifest(m[1]); if (!man) return send(res, 404, 'no such manifest');
        const launchUrl = runtimeOf(man) !== 'win32' ? portLaunchUrl(m[1], man) : undefined;
        // (an re3 port: the engine module its page imports, a path of its release — the manifest's, else the release's own)
        const re3 = runtimeOf(man) === 're3' ? { re3: { ...man.re3, module: re3Module(man, enginesDir) } } : {};
        // (a port's engine files by content: the page loads those, its release's own address for the others)
        const engineUrls = runtimeOf(man) !== 'win32' ? { engineUrls: engineUrlsOf(man) } : {};
        // (a GoldSrc port: what its game server precaches at every map's load, its release says — announced with the map)
        const mapPrecache = runtimeOf(man) === 'goldsrc' ? { mapPrecache: goldsrcMapPrecache(man, enginesDir) } : {};
        // (a Minecraft port: the client's first-load static files from its index.html, so play.js prefetches without fetching index.html twice)
        const mcPreload = runtimeOf(man) === 'minecraft' ? mcClientPreload(man) : null;
        const minecraft = mcPreload ? { minecraft: { ...man.minecraft, ...mcPreload } } : {};
        return send(res, 200, JSON.stringify({ ...man, ...minecraft, folder: undefined, baseFolder: undefined, underlays: undefined, underlayOwners: undefined, ...ownersOf(m[1], man), overlays: undefined, dataMounts: undefined, saveDir: undefined, coverPath: undefined, coverV: coverStamp(man), launchUrl, ...re3, ...engineUrls, ...mapPrecache, ...portLanguages(man, m[1]),
          // (its profile's key, and the versions whose copies of before it takes once: profile-share.js)
          profileKey: man.profileKey ?? m[1], profileSources: profileSourcesOf(m[1], man) }), { 'Content-Type': 'application/json' });
      }
      m = /^\/api\/cover\/([^/]+)$/.exec(p);
      if (m) { // the game's own image named by its manifest (a splash screen), found whatever the case of its path
        const man = getManifest(m[1]), f = man && coverFile(man);
        if (!f) return send(res, 404, 'no cover');
        // (the home's: a light copy once made, light-covers.js — ?full: the image itself)
        const light = covers && !url.searchParams.has('full') ? covers.file(f) : null;
        if (light) return sendFile(req, res, light, 'image/webp', { 'Cache-Control': 'public, max-age=86400' });
        const ext = path.extname(f).toLowerCase();
        // (the light copy still being made: the full image under the same address, not kept for a day by the browser or a proxy)
        const pending = !!covers && !url.searchParams.has('full') && covers.pending(f);
        res.writeHead(200, { 'Content-Type': MIME[ext]?.startsWith('image/') ? MIME[ext] : 'image/jpeg', 'Cache-Control': pending ? 'no-cache' : 'public, max-age=86400', 'Cross-Origin-Resource-Policy': 'same-origin',
          ...(ext === '.svg' ? { 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" } : {}) }); // (an SVG opened by itself runs nothing)
        pipeFile(res, f);
        return;
      }
      m = /^\/api\/tree\/([^/]+)$/.exec(p);
      if (m) { const man = dataManifest(m[1]); if (!man) return send(res, 404, 'no such manifest'); return sendTree(req, res, m[1], man); }
      // (the groups of files identical by content the version reads: content-twins.js — none known yet, or off: empty)
      m = /^\/api\/twins\/([^/]+)$/.exec(p);
      if (m) { if (!getManifest(m[1])) return send(res, 404, 'no such manifest'); return sendJsonEncoded(req, res, 'twins\n' + m[1], twins ? twins.twinsJson(m[1]) : '{"v":1,"groups":[],"passes":0}'); }
      // compressed ranges: /gamez/<manifest>/<path>?r=<start>-<end> (end exclusive), the bytes encoded with zstd, brotli
      // or gzip when that saves enough (a unit made ahead at brotli 11 when there is one: br-cache.js) (Content-Encoding: the browser decodes before the page sees them), else sent as they are;
      // /gamez/<manifest>/.light/<path>: the file's light copy (light-copies.js), when the version has them
      m = /^\/gamez\/([^/]+)\/(.*)$/.exec(p);
      if (m) {
        const man = dataManifest(m[1]); if (!man) return send(res, 404, 'no such manifest');
        const light = m[2].startsWith(LIGHT_DIR + '/') ? resolveLightFile(man, m[2], listings, { contentLight: engineContentLight(man) }) : null;
        const file = light ? light.file : resolveGameFile(man, m[2], listings); if (!file) return send(res, 404, 'not found');
        const r = url.searchParams.get('r') ?? '', rm = /^(\d+)-(\d+)$/.exec(r);
        // (&w=1: a range the engine announced it reads next — not a read, not learned; queued between the game's reads
        // and the background's, counted apart: netStats.want)
        const announced = !!url.searchParams.get('w');
        if (rm && !url.searchParams.get('p') && !announced && !man.baseOf) learnRead(m[1], m[2], Number(rm[1]), Number(rm[2]), url.searchParams.get('s'));
        return sendRangeEncoded(req, res, file, r, announced ? 'want' : url.searchParams.get('p') || url.searchParams.get('a') ? 'bg' : 'demand', light);
      }
      // batched ranges: POST /gamezb/<manifest>?p=1|w=1, body [[path, start, end], ...] (sendBatchEncoded)
      m = /^\/gamezb\/([^/]+)$/.exec(p);
      if (m) {
        if (req.method !== 'POST') return send(res, 405, 'POST only');
        const man = dataManifest(m[1]); if (!man) return send(res, 404, 'no such manifest');
        let body = '', size = 0;
        req.on('data', (d) => { size += d.length; if (size <= 1 << 20) body += d; });
        req.on('end', () => {
          if (size > 1 << 20) return send(res, 413, 'too large');
          let list; try { list = JSON.parse(body); } catch { return send(res, 400, 'bad json'); }
          if (!Array.isArray(list) || !list.length || list.length > BATCH_ITEMS) return send(res, 400, 'bad batch');
          const items = [];
          for (const e of list) {
            if (!Array.isArray(e) || typeof e[0] !== 'string' || !Number.isSafeInteger(e[1]) || !Number.isSafeInteger(e[2]) || e[1] < 0 || e[2] <= e[1]) return send(res, 400, 'bad item');
            const light = e[0].startsWith(LIGHT_DIR + '/') ? resolveLightFile(man, e[0], listings, { contentLight: engineContentLight(man) }) : null;
            const file = light ? light.file : resolveGameFile(man, e[0], listings); if (!file) return send(res, 404, 'batch item not found');
            items.push({ file, light, start: e[1], end: e[2] });
          }
          sendBatchEncoded(req, res, items, url.searchParams.get('w') ? 'want' : 'bg');
        });
        return;
      }
      m = /^\/api\/regions\/([^/]+)$/.exec(p);
      if (m) {
        if (!getManifest(m[1])) return send(res, 404, 'no such manifest');
        if (req.method === 'POST') {
          let body = '', size = 0;
          req.on('data', (d) => { size += d.length; if (size <= 8 * 1024 * 1024) body += d; });
          req.on('end', () => {
            if (size > 8 * 1024 * 1024) return send(res, 413, 'too large');
            let rec; try { rec = JSON.parse(body); } catch { return send(res, 400, 'bad json'); }
            learnRegions(m[1], rec?.regions, rec?.covered);
            learnedChanged('regions', m[1]);
            send(res, 204, '');
          });
          return;
        }
        const share = url.searchParams.get('share') !== '0';
        return sendJsonEncoded(req, res, `regions\n${m[1]}\n${share ? 1 : 0}`, learnedText('regions', m[1], share), true);
      }
      // (the hot pack a browser made of a game's code, left here and read back at its next visits: hot-code-store.js. Its own
      // cache keeps it — the browser ties the machine code to that answer —; private: no copy on the way)
      m = /^\/api\/hotcode\/([^/]+)\/([0-9a-f]{64})\.wasm$/.exec(p);
      if (m) {
        if (!hotCode || !getManifest(m[1])) return send(res, 404, 'none', { 'Cache-Control': 'no-store' });
        if (req.method === 'POST') {
          const who = (accountApi && playerOf(req)?.id) ?? clientNet(String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() || String(req.socket.remoteAddress ?? ''));
          if (!hotCode.take(who)) { req.resume(); return send(res, BUSY, 'later', { 'Connection': 'close' }); }
          const parts = []; let size = 0, over = false;
          const free = () => { if (!over) { over = true; clearTimeout(slow); hotCode.release(); } }, slow = setTimeout(() => req.destroy(), HOT_PUT_MS);
          req.on('close', () => { if (!req.complete) free(); });
          req.on('data', (d) => { size += d.length; if (size <= MAX_WIRE) parts.push(d); else { parts.length = 0; free(); req.destroy(); } });
          req.on('end', () => { if (!over) hotCode.put(m[2], Buffer.concat(parts)).then((code) => send(res, code, ''), (e) => send(res, 500, String(e.message ?? e))).finally(free); });
          return;
        }
        const br = hotCode.get(m[2]); if (!br) return send(res, 404, 'none', { 'Cache-Control': 'no-store' });
        const plain = !/\bbr\b/.test(String(req.headers['accept-encoding'] ?? ''));
        const answer = (e, body) => {
          if (e) return send(res, 500, String(e.message));
          res.writeHead(200, headers({ 'Content-Type': 'application/wasm', 'Content-Length': body.length, ...(plain ? {} : { 'Content-Encoding': 'br' }), 'Vary': 'Accept-Encoding', 'Cache-Control': 'private, max-age=31536000, immutable' }));
          res.end(req.method === 'HEAD' ? undefined : body);
        };
        return plain ? zlib.brotliDecompress(br, answer) : answer(null, br);
      }
      m = /^\/api\/heat\/([^/]+)$/.exec(p);
      if (m) {
        if (!getManifest(m[1])) return send(res, 404, 'no such manifest');
        if (req.method === 'POST') {
          let body = '', size = 0;
          req.on('data', (d) => { size += d.length; if (size <= 16 * 1024 * 1024) body += d; });
          req.on('end', () => {
            if (size > 16 * 1024 * 1024) return send(res, 413, 'too large');
            let rec; try { rec = JSON.parse(body); } catch { return send(res, 400, 'bad json'); }
            learnHeat(m[1], rec?.heat);
            learnedChanged('heat', m[1]);
            send(res, 204, '');
          });
          return;
        }
        const share = url.searchParams.get('share') !== '0';
        return sendJsonEncoded(req, res, `heat\n${m[1]}\n${share ? 1 : 0}`, learnedText('heat', m[1], share), true);
      }
      m = /^\/api\/programs\/([^/]+)$/.exec(p);
      if (m) {
        if (!getManifest(m[1])) return send(res, 404, 'no such manifest');
        if (req.method === 'POST') {
          let body = '', size = 0;
          req.on('data', (d) => { size += d.length; if (size <= 8 * 1024 * 1024) body += d; });
          req.on('end', () => {
            if (size > 8 * 1024 * 1024) return send(res, 413, 'too large');
            let rec; try { rec = JSON.parse(body); } catch { return send(res, 400, 'bad json'); }
            learnPrograms(m[1], rec?.programs, rec?.used, rec?.v);
            send(res, 204, '');
          });
          return;
        }
        const v = url.searchParams.has('v') ? Number(url.searchParams.get('v')) : null;
        return sendJsonEncoded(req, res, `programs\n${m[1]}`, JSON.stringify(programsList(m[1], v))); // (one key whatever `v`, a client's word: never `best`, two pages of different versions would have it made again at each request)
      }
      // a new player's starting point (snapshot-store.js): the shared snapshot of this key, language and first-launch
      // profile; none yet: a publishing session queued — at the page's display mode when the version's new-player
      // settings name it (publishMode). Published by that session only (its token).
      m = /^\/api\/snapshot\/([^/]+)$/.exec(p);
      if (m) {
        const man = getManifest(m[1]); if (!man) return send(res, 404, 'no such manifest');
        const key = url.searchParams.get('key') ?? '', lang = seedLang(url.searchParams.get('lang') ?? '');
        if (!snapshots || !SNAPSHOT_KEY.test(key) || lang === null || runtimeOf(man) !== 'win32') return send(res, 404, 'none');
        const seed = man.profileSeed === false ? null : (seedFor(m[1], lang).key ?? null);
        if (req.method === 'POST') {
          const job = snapshotJobs?.job(url.searchParams.get('token') ?? '', m[1], lang, key);
          if (!job) return send(res, 403, 'not a publishing session of this server');
          fs.mkdirSync(snapshots.dir, { recursive: true });
          const tmp = path.join(snapshots.dir, `upload-${process.pid}-${Date.now()}.tmp`);
          let size = 0;
          req.on('data', (d) => { size += d.length; if (size > 1 << 30) req.destroy(new Error('too large')); });
          pipeline(req, fs.createWriteStream(tmp)).then(async () => {
            const fd = fs.openSync(tmp, 'r'), head = Buffer.alloc(4); fs.readSync(fd, head, 0, 4, 0); fs.closeSync(fd);
            if (head.readUInt32BE(0) !== 0x4f534e50) { fs.rmSync(tmp, { force: true }); return send(res, 400, 'not a snapshot'); }
            const bootMs = Number(url.searchParams.get('bootMs')); // (the publishing session's start-up to the snapshot: the cost a slow link weighs, snapshot-fetch.js)
            await snapshots.put(m[1], lang, key, tmp, { seed, ...(job.mode ? { mode: job.mode } : {}), ...(bootMs > 0 && bootMs < 36e5 ? { bootMs: Math.round(bootMs) } : {}) });
            send(res, 204, '');
          }).catch(() => { fs.rmSync(tmp, { force: true }); if (!res.headersSent) send(res, 500, 'not kept'); });
          return;
        }
        // (?piece=i: piece i of the snapshot, compressed alone — snapshot-store.js pieces —, the page downloading it into
        // its store, resumable: snapshot-fetch.js; else the whole snapshot, as before)
        const piece = url.searchParams.get('piece'), accept = String(req.headers['accept-encoding'] ?? ''), f = snapshots.open(m[1], lang, key, accept);
        const mode = publishMode(man, url.searchParams.get('mode')); // (null: a mode no publishing session can run at)
        // (a page's first request — the whole snapshot, or its first piece: a resumed download asks from a later one — at
        // a display mode of the key's: counted for the warm jobs, which make the modes new players use, warm-jobs.js ModeUse)
        // (only in a language the version declares — markLang —, or its language-less key: not any word a client makes up,
        // each one kept in mode-use.json)
        const declared = markLang(man, lang) === lang || (lang === '' && !(man.languages ?? []).length);
        if (mode && declared && (piece === null || piece === '0')) try { modeUse.add(m[1], lang, mode, seedReporter(req, '')); } catch { /* not counted */ }
        if (!f || (f.meta.seed ?? null) !== seed) {
          if (mode !== null) snapshotJobs?.want(m[1], lang, key, 'publish', { mode });
          return send(res, 404, 'none yet');
        }
        // (what the page weighs the snapshot against on a slow link: the launch set's wire bytes in this language — light
        // and whole, launch-set.js — and the machine's start-up time the publishing session saw, when known; the units'
        // index read first — a server just started: up to 10 s —, else the units count at WIRE_RATIO)
        if (brCache && !brCacheReady) { Promise.race([brCache.ready, new Promise((r) => setTimeout(r, 10000))]).then(() => { brCacheReady = true; server.emit('request', req, res); }); return; }
        const launch = launchOf(m[1], man), ll = launch?.langs?.[lang] ?? launch;
        const h = headers({ 'Content-Type': 'application/octet-stream', 'X-Snapshot-Bytes': String(f.meta.bytes), 'Cache-Control': 'no-cache',
          ...(ll ? { 'X-Launch-Wire': String(ll.lightWire), 'X-Launch-Full-Wire': String(ll.wire) } : {}), ...(f.meta.bootMs > 0 ? { 'X-Boot-Ms': String(Math.round(f.meta.bootMs)) } : {}) });
        /** `body` sent (testing, the simulated link: crossing it as the game's files do, written as it crosses) */
        const reply = (body) => {
          h['Content-Length'] = String(body.length);
          if (!link) { res.writeHead(200, h); res.end(body); return; }
          let sent = 0;
          viaLink(res, body.length, () => { if (!res.headersSent) res.writeHead(200, h); res.end(body.subarray(sent)); }, () => { res.writeHead(200, h); res.flushHeaders(); },
            (n) => { const upto = n - (n % 16384); if (upto > sent) { res.write(body.subarray(sent, upto)); sent = upto; } });
        };
        if (piece === null) {
          h['Content-Encoding'] = f.encoding;
          if (!link) { h['Content-Length'] = String(f.size); res.writeHead(200, h); pipeFile(res, f.file); return; }
          return reply(fs.readFileSync(f.file));
        }
        snapshots.pieces(m[1], lang, key).then(async (pc) => {
          const i = Number(piece), n = (pc?.offsets.length ?? 1) - 1;
          if (!pc) return send(res, 404, 'none yet');
          // (?x=1: a page that undoes the transform takes the smaller pieces once made — asked for here when they are not)
          const tight = url.searchParams.get('x') === '1' ? snapshots.tight(snapshots.base(m[1], lang, key), pc.meta.at) : null;
          if (!tight) snapshots.tighten(m[1], lang, key);
          const from = tight ?? pc;
          if (!Number.isInteger(i) || i < 0 || i >= n) return send(res, 416, 'no such piece');
          const fd = await fs.promises.open(from.file, 'r'), body = Buffer.alloc(from.offsets[i + 1] - from.offsets[i]);
          try { await fd.read(body, 0, body.length, from.offsets[i]); } finally { await fd.close(); }
          // (every piece's wire bytes, the snapshot's id: the page's choice and its resume — a browser that does not
          // take brotli, plain http in a harness, gets the piece gzipped)
          // (X-Piece-Sum: this piece's CRC-32 of its decoded bytes, checked by the page before it keeps the piece)
          Object.assign(h, { 'X-Snapshot-Id': f.meta.at, 'X-Piece-Bytes': String(pc.piece), 'X-Piece-Wire': from.offsets.slice(1).map((o, k) => o - from.offsets[k]).join(','), 'X-Piece-Sum': String(pc.sums[i] >>> 0), ...(tight ? { 'X-Piece-Transform': '1' } : {}) });
          if (/\bbr\b/.test(accept)) { h['Content-Encoding'] = 'br'; return reply(body); }
          h['Content-Encoding'] = 'gzip';
          reply(await snapshots.gzipPiece({ file: from.file, meta: pc.meta }, i, body));
        }).catch(() => { if (!res.headersSent) send(res, 500, 'not served'); });
        return;
      }
      // a warm job's learn session (tools/warm-learn.mjs, its job's token): the learn scenarios it played to their end, and
      // those that did not reach it
      // (the runner of the queued sessions says where one is: tools/snapshot-jobs.mjs, its job's token)
      if (p === '/api/warm-job' && req.method === 'POST') return send(res, snapshotJobs?.report?.(url.searchParams.get('token') ?? '', url.searchParams.get('state')) ? 204 : 403, '');
      m = /^\/api\/warm-learned\/([^/]+)$/.exec(p);
      if (m && req.method === 'GET') return send(res, 200, JSON.stringify(learnedScenarios?.doneIds(m[1]) ?? []), { 'Content-Type': 'application/json' }); // (the ones played already, or given up: skipped)
      if (m && req.method === 'POST') {
        if (!snapshots || !snapshotJobs?.learnJob?.(url.searchParams.get('token') ?? '', m[1])) return send(res, 403, 'not a learn session of this server');
        const ids = (k) => (url.searchParams.get(k) ?? '').split(',').filter((x) => /^[\w.-]{1,80}:[0-9a-f]{12}$/.test(x)).slice(0, 32);
        learnedScenarios.add(m[1], ids('ids'), ids('failed'));
        return send(res, 204, '');
      }
      m = /^\/api\/profile-seed\/([^/]+)$/.exec(p);
      if (m) {
        const man = getManifest(m[1]);
        if (!man) return send(res, 404, 'no such manifest');
        if (req.method === 'POST') {
          let body = '', size = 0;
          req.on('data', (d) => { size += d.length; if (size <= 512 * 1024) body += d; });
          req.on('end', () => {
            if (size > 512 * 1024) return send(res, 413, 'too large');
            let rec; try { rec = JSON.parse(body); } catch { return send(res, 400, 'bad json'); }
            if (man.profileSeed === false) return send(res, 204, '');
            send(res, learnSeed(m[1], rec, seedReporter(req, rec?.session)) ? 204 : 400, '');
          });
          return;
        }
        const lang = seedLang(url.searchParams.get('lang') ?? '');
        return send(res, 200, JSON.stringify(man.profileSeed === false || lang === null ? { files: [] } : seedFor(m[1], lang)), { 'Content-Type': 'application/json' });
      }
      m = /^\/api\/prefetch\/([^/]+)$/.exec(p);
      if (m) {
        const man = getManifest(m[1]); if (!man) return send(res, 404, 'no such manifest');
        // a page that serves the game's reads itself (a browser port) reports them: { session, reads: [[path, start,
        // end, t (ms since the game started)]] }, learned as the demand reads of the Windows games are
        if (req.method === 'POST') {
          let body = '', size = 0;
          req.on('data', (d) => { size += d.length; if (size <= 2 * 1024 * 1024) body += d; });
          req.on('end', () => {
            if (size > 2 * 1024 * 1024) return send(res, 413, 'too large');
            let rec; try { rec = JSON.parse(body); } catch { return send(res, 400, 'bad json'); }
            if (typeof rec?.session !== 'string' || !rec.session || rec.session.length > 40 || !Array.isArray(rec.reads)) return send(res, 400, 'bad report');
            const tree = gameTree(m[1], man);
            if (rec.phases !== undefined) learnPhases(m[1], 'r:' + rec.session, rec.phases);
            for (const r of rec.reads.slice(0, 50000)) {
              if (!Array.isArray(r) || typeof r[0] !== 'string' || r[0].length > 512) continue;
              const [rel, start, end, t] = r, size2 = treeFileSize(tree, rel);
              if (size2 === null || !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > size2 || !Number.isFinite(t) || t < 0 || t > 6 * 3600e3) continue;
              learnRead(m[1], rel, start, end, 'r:' + rec.session, Math.round(t));
            }
            if (rec.mark && typeof rec.mark === 'object') learnMark(m[1], 'r:' + rec.session, rec.mark.kind, markLang(man, rec.mark.lang));
            send(res, 204, '');
          });
          return;
        }
        // (its own order, then what other versions' sessions read of the files it shares with them: borrowedFor)
        const lang = markLang(man, url.searchParams.get('lang')), own = prefetchList(m[1], lang);
        // (brotli 9, made again once the order changed — every session's reads move it —; 304 for the browser that has it)
        return sendJsonEncoded(req, res, `prefetch\n${m[1]}\n${lang ?? ''}`, JSON.stringify(own.concat(borrowedFor(m[1], man, own, url.searchParams.get('lang')))));
      }
      m = /^\/api\/places\/([^/]+)$/.exec(p);
      if (m) {
        const man = getManifest(m[1]); if (!man) return send(res, 404, 'no such manifest');
        // a page tells what its engine announced for a place's load: { session, place, kind, lang?, records: [[path,
        // start, end]] } (placeAnnounce)
        if (req.method === 'POST') {
          // (only a runtime whose engine announces its loads: the others' places would be anyone's invention)
          if (!PLACE_RUNTIMES.has(runtimeOf(man))) { req.resume(); return send(res, 404, 'no places for this runtime'); }
          let body = '', size = 0;
          req.on('data', (d) => { size += d.length; if (size <= PLACE_BODY) body += d; });
          req.on('end', () => {
            if (size > PLACE_BODY) return send(res, 413, 'too large');
            let rec; try { rec = JSON.parse(body); } catch { return send(res, 400, 'bad json'); }
            const kept = placeAnnounce(m[1], man, rec?.session, seedReporter(req, rec?.session), rec?.place, rec?.kind, markLang(man, rec?.lang), rec?.records);
            if (kept === null) return send(res, 400, 'bad report');
            if (kept === -1) return send(res, 429, 'too many places');
            netStats.places.posts++;
            send(res, 200, JSON.stringify({ kept }), { 'Content-Type': 'application/json' });
          });
          return;
        }
        const lang = markLang(man, url.searchParams.get('lang')), place = url.searchParams.get('place');
        if (place === null) {
          // (the places known: [place, lang, sessions, at, records], the most recently announced first)
          const all = [...placesOf(m[1]).values()].reverse().map((P) => [P.place, P.lang || null, P.n, P.at, P.recs.size]);
          return send(res, 200, JSON.stringify(all), { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        }
        netStats.places.gets++;
        const out = placeName(place) ? placeList(m[1], man, place, lang) : null;
        if (out) netStats.places.found++;
        return send(res, 200, JSON.stringify(out ?? { place, lang, sessions: 0, at: 0, bytes: 0, list: [] }), { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      }
      if (p === '/api/netstats') {
        // (the server's own state too: its memory and what its caches hold — a long-running server's growth seen)
        const mem = process.memoryUsage();
        const state = { rss: mem.rss, heapUsed: mem.heapUsed, external: mem.external, arrayBuffers: mem.arrayBuffers,
          encodedCache: { entries: encodedCache.size, bytes: encodedBytes }, encodeQueue: { running: encodeRunning, demand: encodeQueue.demand.length, want: encodeQueue.want.length, bg: encodeQueue.bg.length },
          srcBr: { entries: srcBr.size, bytes: srcBrBytes }, sessions: sessions.size, listings: listings.size };
        return send(res, 200, JSON.stringify({ ...netStats, server: state, ...(brCache ? { brCache: brCache.stats() } : {}), ...(url.searchParams.has('launch') ? { launch: launchCoverage() } : {}) }), { 'Content-Type': 'application/json' });
      }
      m = /^\/game\/([^/]+)\/(.*)$/.exec(p);
      if (m) { const man = dataManifest(m[1]); if (!man) return send(res, 404, 'no such manifest'); const file = resolveGameFile(man, m[2], listings); if (!file) return send(res, 404, 'not found'); return sendFile(req, res, file, 'application/octet-stream'); }
      // browser ports: the version's page (its runtime's own, src/ports/<runtime>/), and the engine releases they name,
      // immutable under their release id
      m = /^\/ports\/openmw\/([^/]+)\/app\/(.*)$/.exec(p);
      if (m) {
        const man = getManifest(m[1]); if (man?.runtime !== 'openmw') return send(res, 404, 'no such port');
        const rel = m[2] || (man.openmw.multiplayer ? 'play' : 'launcher.html'), base = `/ports/openmw/${encodeURIComponent(m[1])}/app`;
        if (rel === 'clientlog' && req.method === 'POST' && !man.openmw.multiplayer) { req.resume(); return send(res, 204, ''); }
        // The upstream operator dashboard is local only. No arbitrary files from a server installation.
        if (!/^(index\.html|launcher\.html|join|play|admin\/static\/(play\.js|providers\.js)|e\/[a-f0-9]+\/(openmw\.(js|wasm|data)(\.br)?|streamfs\.js)|moddata\/openmw-web-assets\.bsa|LICENSE|NOTICE|AUTHORS\.md|THIRD-PARTY-LICENSES\.md|CREDITS-DEMO-DATA\.txt)$/.test(rel)) return send(res, 404, 'not found');
        if (accountApi && (rel === 'play' || rel === 'join' && !accountApi.namedSession(req))) { res.writeHead(302, headers({ Location: `/ports/openmw/${encodeURIComponent(m[1])}/`, 'Cache-Control': 'no-store' })); return res.end(); }
        const asset = rel === 'join' ? 'launcher.html' : rel === 'play' ? 'portal/play.html' : rel.startsWith('admin/static/') ? 'portal/' + rel.split('/').at(-1) : rel;
        const f = engineFile(enginesDir, man.openmw.engine, asset);
        if (!f) return send(res, 404, 'engine not installed');
        if (asset.endsWith('.html') || asset.startsWith('portal/')) {
          const user = accountApi?.session(req), scope = user ? playerScope(user) : null;
          const saveKey = scope ? `${man.saveKey}:user:${scope}` : man.saveKey;
          // (the player's /userdata: the game's profile, with the versions' databases of before — docs/profiles.md)
          const key = man.profileKey ?? m[1], sources = profileSourcesOf(m[1], man);
          const profile = { db: portProfileDb(key, scope), migrate: { key, scope, settings: man.profileSettings ?? [],
            sources: sources.filter((s) => s.saveKey).map((s) => ({ name: s.name, db: scope ? `${s.saveKey}:user:${scope}` : s.saveKey })) } };
          let page = openmwWebText(fs.readFileSync(f, 'utf8'), base, saveKey, profile);
          if (asset.endsWith('.html')) page = withFrameMeter(page);
          if (asset === 'index.html') {
            // (its engine files by content, by their names in the build directory: engine-content.js)
            const byName = Object.fromEntries(Object.entries(engineUrlsOf(man)).map(([rel, u]) => [path.posix.basename(rel), u]));
            page = withWasmStream(withInputKeys(withQualityTier(withProgressiveView(withStreaming(withEngineUrls(withLeanPackage(withSharedEngine(page, man.openmw.engine), man.openmw.example ? null : lean?.url(man.openmw.engine)), byName), url.searchParams.get('sfs') === 'upstream')))));
            // (its settings defaults: the version's language first in OpenMW's locales, dialogue topics coloured)
            page = withSettingsDefaults(page, man);
          }
          if (asset === 'index.html' && scope) {
            page = page.replace('<head>', '<head><script src="/src/ports/openmw/cloud.js"></script>');
            // (under the profile's key; the versions it takes, for its first sync — cloud.js)
            page = page.replace("FS.mount(IDBFS, {}, '/userdata');", `FS.mount(IDBFS, {}, '/userdata');window.orthrosCloudInstall(FS, ${JSON.stringify(key)}, ${JSON.stringify(scope)}, ${JSON.stringify({ shared: sources.some((s) => s.name !== key), settings: man.profileSettings ?? [] })});`);
          }
          // (Orthros' code in it from the build of the Orthros page around it — ?b=, play.js —, else from the one a page
          // loaded now gets)
          // (?b= only for a build players can be handed now — live, start, stable —: an old build's page, its fixed
          // client-side bugs included, is never served by a link; a session opened just before a deploy whose engine
          // page loads after it gets the build served now)
          const asked = builds?.get(url.searchParams.get('b')), b = builds ? (currentBuild(asked) ? asked : pageBuild(req, url)) : null;
          if (b) { builds.touch(b); page = pageInBuild(page, b.id); }
          return send(res, 200, page, { 'Content-Type': MIME[path.extname(asset)], 'Cache-Control': 'private, no-store', 'Vary': 'Cookie' });
        }
        // (e/<hash>/: the engine build's own content-versioned directory)
        const cache = rel.startsWith('e/') ? 'public, max-age=31536000, immutable' : 'public, max-age=86400';
        if (f.endsWith('.br')) {
          const mime = MIME[path.extname(f.slice(0, -3))] ?? 'application/octet-stream';
          if (req.headers.range) return sendFile(req, res, f, mime, { 'Content-Encoding': 'br', 'Cache-Control': cache });
          let decoded = null; try { decoded = fs.statSync(f.slice(0, -3)).size; } catch { /* the release ships the brotli only */ }
          return sendBrotli(req, res, f, mime, { 'Cache-Control': cache }, decoded);
        }
        return sendEngineFile(req, res, f, cache);
      }
      // (a Minecraft port's web client, its release's app/, under the release's id — app/<release>/…: a new release's files
      // are new addresses, its files cached for good —; app/… without it, the current release's, revalidated (a page of
      // before). Its settings, config.json, from the manifest; no service worker of its own: the page's code comes from
      // this server, never from a cache it keeps)
      m = /^\/ports\/minecraft\/([^/]+)\/app\/(.+)$/.exec(p);
      if (m) {
        const man = getManifest(m[1]); if (man?.runtime !== 'minecraft') return send(res, 404, 'no such port');
        // (a page still open on an earlier release, after the manifest moved on, goes on with that release's files: any
        // installed release of the web client, its release.json read, under its own id)
        const asked = /^(minecraft-web-client-[\w.-]+)\//.exec(m[2])?.[1];
        const release = asked && asked !== man.minecraft.engine && engineFile(enginesDir, asked, 'release.json') ? asked : man.minecraft.engine;
        const versioned = m[2].startsWith(`${release}/`), rel = versioned ? m[2].slice(release.length + 1) : m[2];
        // (its entry page, though, is always the current release's: a client that reloads itself comes back on that one)
        if (rel === 'index.html' && release !== man.minecraft.engine) {
          return send(res, 302, '', { Location: `/ports/minecraft/${encodeURIComponent(m[1])}/app/${man.minecraft.engine}/index.html${url.search}`, 'Cache-Control': 'no-store' });
        }
        if (rel === 'config.json') {
          let shipped = {}; try { shipped = JSON.parse(fs.readFileSync(engineFile(enginesDir, release, 'app/config.json'), 'utf8')); } catch { /* none */ }
          return send(res, 200, JSON.stringify(clientConfig(m[1], man, shipped)), { 'Content-Type': 'application/json' });
        }
        if (rel === 'service-worker.js') return send(res, 404, 'not served');
        // (the third-party worldgen datapack — Terralith — the upstream release ships: not served, so single player
        // generates the game's own terrain — the client looks for it and does without; Orthros' builds ship none)
        if (rel === 'gendata-ext.zip') return send(res, 404, 'not served');
        if (rel === 'index.html') {
          const f = engineFile(enginesDir, release, 'app/index.html'); if (!f) return send(res, 404, 'engine not installed');
          // (Orthros' patch in it from the build of the Orthros page around it — ?b= —, else from the one a page loaded now
          // gets: as the OpenMW engine page's)
          const asked = builds?.get(url.searchParams.get('b')), b = builds ? (currentBuild(asked) ? asked : pageBuild(req, url)) : null;
          if (b) builds.touch(b);
          const entry = mcClientIndex(f, b); if (!entry) return send(res, 404, 'engine not installed');
          return sendPageBody(req, res, entry, { 'Cache-Control': 'private, no-store' });
        }
        const f = engineFile(enginesDir, release, `app/${rel}`); if (!f) return send(res, 404, 'not found');
        return sendEngineFile(req, res, f, rel.endsWith('.html') ? 'no-cache' : versioned ? 'public, max-age=31536000, immutable' : 'no-cache');
      }
      // (a Minecraft port's game sounds: a sound pack of the engines folder, by its id — its files never change —, read by
      // the client's sound map, sounds.js)
      m = /^\/ports\/minecraft\/([^/]+)\/sounds\/([^/]+)\/(.+)$/.exec(p);
      if (m) {
        if (getManifest(m[1])?.runtime !== 'minecraft') return send(res, 404, 'no such port');
        const f = soundPackFile(enginesDir, m[2], m[3]); if (!f) return send(res, 404, 'not found');
        return sendFile(req, res, f, 'audio/ogg', { 'Cache-Control': 'public, max-age=31536000, immutable' });
      }
      // (a Minecraft server's resource pack the manifest declares, by its SHA-1: kept by this site — its address never
      // changes —, the client's only source of it: minecraft.js minecraftPacks)
      m = /^\/ports\/minecraft\/([^/]+)\/packs\/([0-9a-f]{40})\.zip$/.exec(p);
      if (m) {
        if (getManifest(m[1])?.runtime !== 'minecraft') return send(res, 404, 'no such port');
        mcPacks.file(m[1], m[2])
          .then((f) => (f ? sendFile(req, res, f, 'application/zip', { 'Cache-Control': 'public, max-age=31536000, immutable' }) : send(res, 404, 'not found')))
          .catch((e) => { console.warn(`minecraft pack ${m[2]}: ${e.message}`); if (!res.headersSent) send(res, 502, 'pack unavailable'); else res.destroy(); });
        return;
      }
      m = /^\/ports\/([a-z0-9]+)\/([^/]+)\/$/.exec(p);
      if (m) { const man = getManifest(m[2]); if (!man || runtimeOf(man) !== m[1] || m[1] === 'win32') return send(res, 404, 'no such port'); return sendPage(req, res, `src/ports/${m[1]}/play.html`, pageBuild(req, url), channelCookie(url)); }
      // (an engine file by its content — engine-content.js: every release with those bytes shares its address —, or an
      // OpenMW engine package's lean copy, made by this server and keyed by the package's content — openmw-lean.js)
      m = p.startsWith(CONTENT_PREFIX) && /^\/engines\/_c\/([^/]+)\/(.+)$/.exec(p);
      if (m) {
        const c = lean?.contentFile(m[1], m[2]);
        if (c) return sendLean(req, res, c.file, c.decoded);
        // (not indexed yet — a request while the start's hashing runs, an address the previous process gave, or of a
        // release installed since —: indexed now, the hashing waited for)
        const file = contentFiles.lookup(m[1], m[2]);
        if (file) return sendEngineFile(req, res, file, 'public, max-age=31536000, immutable');
        contentFiles.served(m[1], m[2], { reindex: indexEngines })
          .then((f) => (f ? sendEngineFile(req, res, f, 'public, max-age=31536000, immutable') : send(res, 404, 'not found')))
          .catch((e) => { if (!res.headersSent) send(res, 500, String(e.stack || e)); else res.destroy(); });
        return;
      }
      m = /^\/engines\/([^/]+)\/(.+)$/.exec(p);
      if (m) {
        if (![...manifests.values()].some((man) => man.goldsrc?.engine === m[1] || man.openmw?.engine === m[1] || (man.runtime === 're3' && man.re3?.engine === m[1]))) return send(res, 404, 'no such engine');
        // (a lean package's release-keyed address, an earlier server's: for the pages still open with it)
        const leanFile = lean?.file(m[1], m[2]);
        if (leanFile) return sendLean(req, res, leanFile, lean.decoded(m[1]));
        const file = engineFile(enginesDir, m[1], m[2]); if (!file) return send(res, 404, 'not found');
        return sendEngineFile(req, res, file, 'public, max-age=31536000, immutable');
      }
      // (a frozen build's file: its bytes for ever — immutable —; a build no longer kept: 410, never another version's file)
      m = /^\/b\/([^/]+)\/(src\/.+)$/.exec(p);
      if (m) {
        const b = builds?.get(m[1]);
        if (!b) return send(res, builds && BUILD_ID.test(m[1]) ? 410 : 404, 'this version of Orthros is no longer served: reload the page', { 'Cache-Control': 'no-store' });
        const hash = b.files.get(m[2]);
        if (!hash) return send(res, 404, 'not found');
        // (a page — a document — only of a build players can be handed now: no page needs another's, and an old build's
        // must not be loadable by a link — nor kept alive by one)
        if (m[2].endsWith('.html')) return currentBuild(b) ? sendPageBody(req, res, builtPage(b, m[2]), { 'Cache-Control': IMMUTABLE }) : send(res, 404, 'not a page of a current build', { 'Cache-Control': 'no-store' });
        builds.touch(b);
        const file = path.join(b.dir, m[2]);
        // (weak: the same tag for the brotli and the plain bytes — a strong one must differ per content coding)
        return sendSource(req, res, file, MIME[path.extname(file)] ?? 'application/octet-stream', { 'Cache-Control': IMMUTABLE, 'ETag': `W/"${hash}"` }, '#' + hash);
      }
      // (the live tree's code asked by a frozen build's own — a module or worker of /b/<id>/ naming an absolute /src/
      // address: the Referer says its build —: answered from that build, a session never mixes two versions' code)
      if (p.startsWith('/src/') && builds) {
        const b = builds.get(buildOf(req.headers.referer));
        if (b?.files.has(p.slice(1))) { res.writeHead(307, headers({ Location: `/b/${b.id}${url.pathname}${url.search}`, 'Cache-Control': 'no-store' })); return res.end(); }
      }
      if (p.startsWith('/src/') || p.startsWith('/tools/') || p.startsWith('/tests/')) {
        // (under the tree's own top directory, its real path too: no symlink out of it)
        const top = path.join(ROOT, p.split('/')[1]), file = path.join(ROOT, p);
        let real = null; try { real = fs.realpathSync(file); } catch { /* none: 404 below */ }
        if (!isUnder(top, file) || real && !isUnder(fs.realpathSync(top), real)) return send(res, 403, 'forbidden');
        return sendSource(req, res, file, MIME[path.extname(file)] ?? 'application/octet-stream');
      }
      return send(res, 404, 'not found');
    } catch (e) {
      return send(res, 500, String(e.stack || e));
    }
  });
  // (a whole request may take as long as a browser world's upload on a slow line: Node's own limit, 5 minutes, cut it)
  server.requestTimeout = UPLOAD_TOTAL_MS + 60_000;
  // WebSockets: the virtual LAN of the Win32 games (/api/lan), the multiplayer relay of the ports (/api/udp/<manifest>),
  // the Minecraft gateway and its LAN worlds' hosts (/api/minecraft/<manifest>/lan/host) and the shared worlds
  // (/api/mmo/<version>/ws) (on a server with accounts, multiplayer is for signed-in players)
  const upgrades = [lanUpgrades(opts.lanLog ?? ((m) => console.log(m)), { identify }), udpRelay({ getManifest, accept: acceptWebSocket, identify, log: (m) => console.log(m) }),
    mcGateway, { handle: (req, socket, url) => mcLan.upgrade(req, socket, url) },
    { handle: (req, socket, url) => mmo.upgrade(req, socket, url) }];
  server.on('upgrade', (req, socket, head) => {
    let url; try { url = new URL(req.url, 'http://x'); } catch { socket.destroy(); return; }
    if (access) { const name = versionOfPath(requestPath(url.pathname)); if (name !== null && !mayPlay(req, name)) { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n', () => socket.destroy()); return; } }
    if (openmw.upgrade(req, socket, url, head)) return;
    if (!upgrades.some((u) => u.handle(req, socket, url))) socket.destroy();
  });
  // proactive start-up jobs (warm-jobs.js, docs/snapshot.md "Warm jobs"): at start, then every few minutes, one queued at a
  // time for the version whose default-language snapshot or learned list is missing (opts.warmJobs: true, or { everyMs, delayMs })
  if (opts.warmJobs && snapshotJobs && snapshots) {
    const get = async (p) => (await fetch(`http://127.0.0.1:${server.address().port}${p}`)).json();
    server.warmer = new Warmer({
      ...(typeof opts.warmJobs === 'object' ? { everyMs: opts.warmJobs.everyMs, delayMs: opts.warmJobs.delayMs, pollMs: opts.warmJobs.pollMs } : {}),
      versions: () => { refreshCatalog(); return [...manifests].filter(([n, m]) => (!opts.warmJobs.only || opts.warmJobs.only.includes(n)) && runtimeOf(m) === 'win32' && !m.hidden && m.exe && fs.existsSync(m.folder)).map(([name, man]) => ({ name, man })); },
      fetchVersion: async (name) => ({ manifest: await get(`/api/manifest/${name}`), tree: await get(`/api/tree/${name}`) }),
      // (the sources of the build players get: their pages' snapshot keys)
      sources: () => sourcesOf(builds?.served() ?? null),
      snapshotReady: (name, lang, key) => { const f = snapshots.meta(name, lang, key); return !!f && (f.seed ?? null) === (getManifest(name)?.profileSeed === false ? null : (seedFor(name, lang).key ?? null)); },
      hasLearned: (name) => learnedOf(name).size > 0,
      scenariosLearned: (name) => learnScenarios(ROOT, name).every((sc) => !sc.required || learnedScenarios.done(name, sc.id)),
      // (the languages its players used: the sessions that marked it playable and those that reported a first-launch
      // profile, by language — a French player's first sessions count before any snapshot of theirs exists)
      langUse: (name) => {
        const use = {}, man = getManifest(name);
        for (const [l, n] of Object.entries(playableOf(name).by ?? {})) { const k = markLang(man, l); if (k) use[k] = (use[k] ?? 0) + (Number(n) || 0); }
        for (const st of seedsOf(name).sets) { const k = markLang(man, st.lang); if (k) use[k] = (use[k] ?? 0) + st.sessions.length; }
        return use;
      },
      prefer: typeof opts.warmJobs === 'object' && Array.isArray(opts.warmJobs.langs) ? opts.warmJobs.langs : [],
      modesUsed: (name, lang) => modeUse.used(name, lang),
      jobs: snapshotJobs, log: (l) => console.log(`orthros: ${l}`),
    });
    server.on('listening', () => server.warmer.start());
    server.on('close', () => server.warmer.stop());
  }
  server.snapshotJobs = snapshotJobs; // (tools/check/snapshot-shared-check.mjs: waits for the publishing sessions)
  // (opts.prewarmHome: the games' list made once at start — every folder of the library listed, 4 to 6 s when the system
  // no longer has them in memory: the first visitor after a restart waited for it)
  if (opts.prewarmHome) server.on('listening', () => { fetch(`http://127.0.0.1:${server.address().port}/api/manifests`).then((r) => r.arrayBuffer()).catch(() => {}); });
  // (the shared worlds saved and their connections closed when the server closes — first: close() waits for the upgraded
  // sockets, which closeAllConnections() leaves open)
  server.mmo = mmo;
  const closeServer = server.close.bind(server);
  server.close = (cb) => { mmo.close(); brCache?.close(); return closeServer(cb); };
  server.on('close', () => { dirWatch.close(); mmo.close(); brCache?.close(); if (launchTurn) clearImmediate(launchTurn); launchTurn = null; launchesDue.clear(); twins?.stop(); clearTimeout(twinTimer); });
  if (twins) server.on('listening', () => { if (!twinTimer && !twins.running) { twinTimer = setTimeout(twinPass, twinOpts.delayMs ?? 20_000); twinTimer.unref?.(); } });
  server.contentTwins = twins; server.twinPass = () => twins?.update(twinPlaces); // (tests, tools: a pass now, its groups)
  server.brCache = brCache; // (tests: its state, drain)
  server.simLink = link; // (testing: the simulated link of opts.net — tools/headless.mjs `net:<ms>,<Mbit/s>` changes it during a run)
  server.launchesKept = () => [...launches].flatMap(([n, byLang]) => [...byLang.keys()].map((l) => `${n}:${l}`)).sort(); // (tests: the summaries kept)
  server.srcBrJobs = () => ({ running: srcBrRunning, queued: srcBrJobs.length, peak: srcBrPeak }); // (tests: the src brotli queue)
  return server;
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  // (libuv's pool, 4 threads by default, does every file read and on-the-fly compression of the game data: 8, set
  // before its first use, unless the environment says otherwise)
  process.env.UV_THREADPOOL_SIZE ??= '8';
  const args = process.argv.slice(2);
  const port = Number(args[args.indexOf('--port') + 1] || 8080) || 8080;
  const arg = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
  const telemetryDir = arg('--telemetry'), learnDir = arg('--learn'), accountsDir = arg('--accounts'), mmoDir = arg('--mmo');
  for (const d of [telemetryDir, learnDir, accountsDir, mmoDir]) if (d) fs.mkdirSync(d, { recursive: true });
  // (--br-cache <dir>: the precompressed units, default <learn>/../brcache — off without --learn, or with `off`;
  // --br-cache-bytes: their budget — unset, 1.5 GiB grown to hold the launch sets, br-cache.js fitBudget)
  const brArg = arg('--br-cache'), brCacheDir = brArg === 'off' ? null : brArg ?? (learnDir ? path.join(learnDir, '..', 'brcache') : null);
  const brBytesArg = arg('--br-cache-bytes'), brCacheBytes = brBytesArg === undefined ? undefined : Number(brBytesArg);
  if (brBytesArg !== undefined && !(Number.isFinite(brCacheBytes) && brCacheBytes > 0)) { console.error(`--br-cache-bytes ${brBytesArg}: expected a positive number of bytes`); process.exit(2); }
  // (--covers <dir>: the home's light covers, default <learn>/../covers — off without --learn, or with `off`)
  const coverArg = arg('--covers'), coverDir = coverArg === 'off' ? null : coverArg ?? (learnDir ? path.join(learnDir, '..', 'covers') : null);
  // (--no-home-preload: the home without its modulepreload links — a trial's other arm, sendHome)
  // (--br-cache-frozen: the units served as they are, none made — a measurement's copy of another server's)
  const brCacheOptions = args.includes('--br-cache-frozen') ? { generate: false } : undefined;
  // (--builds <dir>: the frozen builds of the page's code, default <learn>/../builds — off without --learn, or with `off`)
  const buildsArg = arg('--builds'), buildsDir = buildsArg === 'off' ? null : buildsArg ?? (learnDir ? path.join(learnDir, '..', 'builds') : null);
  // (--minecraft-packs <dir>: the Minecraft servers' resource packs this site keeps, default <learn>/../minecraft-packs —
  // off without --learn, or with `off`)
  const mcPacksArg = arg('--minecraft-packs'), minecraftPacksDir = mcPacksArg === 'off' ? null : mcPacksArg ?? (learnDir ? path.join(learnDir, '..', 'minecraft-packs') : null);
  // (--hot-code <dir>: the hot packs browsers leave, default <learn>/../hotcode — off without --learn, or with `off`)
  const hotArg = arg('--hot-code'), hotCodeDir = hotArg === 'off' ? null : hotArg ?? (learnDir ? path.join(learnDir, '..', 'hotcode') : null);
  const server = createServer({ prewarmSrc: true, prewarmHome: true, snapshotTighten: true, hotCodeDir, buildsDir, coverDir, minecraftPacksDir, brCacheDir, brCacheBytes, brCacheOptions, manifests: arg('--manifests'), gamesDir: arg('--games-dir'), enginesDir: arg('--engines-dir'), defaultManifest: arg('--default'), telemetryDir, learnDir, accountsDir, mmoDir, profileSeedQuorum: arg('--profile-seed-quorum') ? Number(arg('--profile-seed-quorum')) : undefined, snapshotJobs: args.includes('--snapshot-jobs') || (args.includes('--snapshot-queue') && 'queue'), warmJobs: args.includes('--warm-jobs') ? { ...(arg('--warm-only') ? { only: arg('--warm-only').split(',') } : {}), ...(arg('--warm-delay') ? { delayMs: Number(arg('--warm-delay')) * 1000 } : {}), ...(arg('--warm-every') ? { everyMs: Number(arg('--warm-every')) * 1000 } : {}), ...(arg('--warm-poll') ? { pollMs: Number(arg('--warm-poll')) * 1000 } : {}), ...(arg('--warm-langs') ? { langs: arg('--warm-langs').split(',').filter(Boolean) } : {}) } : false, learnBorrow: !args.includes('--no-learn-borrow'), codeShare: !args.includes('--no-code-share'), homePreload: !args.includes('--no-home-preload'),
    // (--no-content-twins: files identical by content not looked for, /api/twins empty)
    contentTwins: !args.includes('--no-content-twins'),
    // (--admins <name,...>: the accounts of the administration, D170; --open: every game for everyone, no library)
    admins: (arg('--admins') ?? '').split(',').map((a) => a.trim()).filter(Boolean), access: !args.includes('--open'),
    // (--share-origin <https://name>: the address the administration's invitation links name — a front's, D170)
    shareOrigin: arg('--share-origin') ?? null,
    // (the owner told of new accounts and codes used, owner-notice.js: the settings from the environment — a key is no argument)
    ownerNotice: { url: process.env.ORTHROS_SIGNUP_NOTICE_URL, key: process.env.ORTHROS_SIGNUP_NOTICE_KEY, chat: process.env.ORTHROS_SIGNUP_NOTICE_CHAT } });
  server.listen(port, '127.0.0.1', () => console.log(`orthros: http://127.0.0.1:${port}/`));
  // (a restart — every deployment — saves the shared worlds' last changes and the units' miss queue first: they are
  // written a few seconds after)
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { try { server.brCache?.flush(); server.mmo.flush(); server.contentTwins?.save(true); } catch (e) { console.error('flush:', e); } finally { process.exit(0); } });
}
