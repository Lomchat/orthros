// Read-only VFS backend over HTTP range requests (synchronous XHR: the guest's ReadFile is
// synchronous and the emulator runs in a worker). The directory tree comes from the server's
// JSON listing so stat/readdir never hit the network; file data is fetched in blocks kept in a
// bounded LRU cache with read-ahead for sequential access.
import { acct, C as ACCT } from '../core/frame-acct.js';
import { NetLink, H1_CONNECTIONS, AHEAD_REQUESTS } from './net-link.js';
import { LIGHT_DIR, isVideoFile, isLightPicture, treeLookup, treeStat, treeReaddir, treeChildName } from './game-tree.js';
import { decodePcm, PCM_MAGIC } from './pcm-codec.js';

export const BLOCK = 1 << 20; // 1 MiB
/** A block's key in the block store (opfs-store.js): the file's path, size and date as listed, the block's index. */
export const storeKey = (path, size, mtime, index) => `${path}#${size}#${mtime}#${index}`;
/**
 * The read fast path (on by default; ?dbg=ORTHROS_READ_FAST=0 turns it off, read at each read: in-session A/B): an
 * HttpFile keeps the block of its last read in hand (no `path#index` key, cache lookup or LRU move for the reads inside
 * it — a loader's small reads, 8 to 32 bytes each, 40 000 a second in a load of loose files), and ReadFile's bytes go
 * straight into guest memory (kernel32-file.js). docs/api-layer.md "ReadFile straight into guest memory".
 */
export function readFast() { const v = globalThis.ORTHROS_READ_FAST; return v === undefined || v === '' || Number(v) !== 0; }
/**
 * A random read that misses fetches only the 64 KiB pieces it covers (a round trip plus 64 KiB instead of a whole
 * block: ~10x less waiting over the Internet while the game waits); the whole block follows in the background.
 */
export const CHUNK = 1 << 16;
const MAX_CHUNK_BYTES = 64 << 20;
/** a read covering several whole blocks none of which is here fetches at most this many of them in one request */
const COALESCE_BLOCKS = 16;
/** sequential bytes after which a file is being read whole (whole blocks ahead) rather than streamed */
const STREAM_BYTES = 1 << 20;
/** sequential bytes and reads after which a file is a stream for the learned prefetch (see doneWith) */
const STREAM_SKIP = 256 << 10, STREAM_READS = 16;
/** at most this many bytes fetched ahead of a stream's read while the game waits (the rest comes in the background) */
const STREAM_WINDOW = 256 << 10; // pieces kept in memory (the blocks fetched behind them replace them)
/**
 * A file read whole (in sequence, past STREAM_BYTES): once fewer than READ_AHEAD_LOW bytes past its reader are here or on
 * their way, its next blocks are fetched asynchronously up to READ_AHEAD_HIGH bytes past it (see readAhead) — the reader
 * finds them here instead of waiting a round trip and a transfer every few blocks.
 */
const READ_AHEAD_LOW = 2 << 20, READ_AHEAD_HIGH = 4 << 20;
/** on a link that is not fast, a sequential reader gets this many seconds of the link ahead of it (see readAheadParts) */
const READ_AHEAD_SECONDS = 2;
/** a file read whole on a link that is not fast: this many whole blocks asked past its reader's (see readAheadParts) */
const WHOLE_AHEAD_BLOCKS = 2;
/** a run this long in sequence (from anywhere in the file) or STREAM_BYTES from the file's start: a file read whole (readAheadParts) */
const WHOLE_RUN = 4 << 20;
/**
 * A read that misses a block (needs pieces not here yet) also starts the download of the whole block, at most this many
 * such downloads in flight (else the block waits for the background fill, as before): see noteMiss.
 */
const MISSED_BLOCK_FLIGHTS = 2;
/**
 * The blocks this close to a missed one (before and after it) are wanted too, at the lowest priority: downloaded by the
 * background fill once the blocks the game touched are here and the network has been quiet for NEAR_QUIET_MS (the
 * game's next misses are often next to its last ones: the parts of an archive one scene needs). At most NEAR_MAX wanted.
 */
const NEAR_BLOCKS = 2, NEAR_QUIET_MS = 500, NEAR_MAX = 64;
/** The files whose latest wait laterNext remembers (the oldest forgotten), and the rank above any file wanted whole. */
const WAITED_FILES = 256, WAITED_RANK = 2 ** 40;
/**
 * Once the learned prefetch is over, a file in which the game keeps missing blocks — WHOLE_AFTER_MISSES distinct blocks
 * read at random, not as a stream — is an archive it reads here and there as it plays (a sound bank, models, textures
 * of what comes into view): the rest of it is wanted whole (wantWhole), last of the background downloads, on a fast link
 * with a block store. The learned order cannot hold those reads: they differ from one session to the next (BFME 1.08,
 * ten minutes of play: 42-47 reads on the network, 5 of them common to two sessions).
 */
const WHOLE_AFTER_MISSES = 3;
/**
 * The archive fill (docs/slow-network.md "Archive fill on medium links"; ?dbg=ORTHROS_ARCHIVE_FILL=1 / =0: on / off,
 * default ARCHIVE_FILL_DEFAULT): on a medium link (NetLink.archiveLink) with a block store, the files the game waits on
 * at random as it plays are filled whole in the background while the link is idle — only then (NetLink.mayStart
 * `idle`), each request given up the moment a read of the game's waits (NetLink.wait) —, into the store only (not the
 * memory cache), within ARCHIVE_BUDGET bytes per store. Which files: those this session misses in WHOLE_AFTER_MISSES
 * distinct blocks once the learned prefetch is over, and from the start of a session those earlier sessions on this
 * browser waited on in ARCHIVE_MIN_MINUTES distinct minutes at least (the store's notes: per file, the distinct minutes
 * of play with a read the game was blocked on — its wait-minutes —, each session's added to the earlier ones' times
 * ARCHIVE_DECAY), the most waited on first.
 */
export const ARCHIVE_FILL_DEFAULT = false;
export const archiveFillOn = () => { const v = globalThis.ORTHROS_ARCHIVE_FILL; return v === undefined || v === '' ? ARCHIVE_FILL_DEFAULT : Number(v) !== 0; };
export const ARCHIVE_BUDGET = 1 << 30, ARCHIVE_MIN_MINUTES = 2, ARCHIVE_DECAY = 0.5, ARCHIVE_FILES = 64;
/**
 * the files whose light copy the game read (see upgrade): fetched once the game has read nothing for this long (ms) — the
 * player in an area loaded already, not between two reads of a load (an engine computes for seconds between them)
 */
const UPGRADE_QUIET_MS = 8000;
/**
 * …or this long for the files of an engine that loads them again in place (upgrade's `soon`: the player sees the file
 * replace its light copy at once, a benefit worth an earlier start)
 */
const UPGRADE_SOON_QUIET_MS = 1500;
const DEFAULT_CACHE_BLOCKS = 256; // 256 MiB
/**
 * learned pieces fetched ahead of the game (see pumpAhead): entries past its position, AHEAD_WINDOW at least and twice
 * the requests the link's budget allows (NetLink.aheadBudget)
 */
const AHEAD_WINDOW = 32;
/**
 * The game's position in the learned order is followed (L.tracked: what it reads next is what the order says — its
 * pieces ahead may go during a load, see pumpAhead) once TRACK_STEPS first touches of learned entries in a row went
 * forward by at most TRACK_WINDOW ranks each, and at least TRACK_SHARE of the last TRACK_SPAN blocks the game touched
 * first were in the order; a jump elsewhere, TRACK_MISSES blocks in a row touched outside the order (a place earlier
 * sessions did not load), or too few of them in it, and it is lost. A first touch at most TRACK_BACK ranks behind the
 * position (the engine's threads reading a few entries out of order) is neither a step nor a jump.
 */
const TRACK_STEPS = 2, TRACK_WINDOW = 64, TRACK_MISSES = 4, TRACK_SPAN = 8, TRACK_SHARE = 0.5, TRACK_BACK = 8;
/**
 * prefetch's list made again for the link's new class (see prefetch's relist) only once that class has held RELIST_HOLD_MS
 * (a rate near FAST_BPS goes back and forth), and RELISTS times at most
 */
const RELIST_HOLD_MS = 5000, RELISTS = 2;
/**
 * a media file streamed on a link that is not fast: its reader gets at most this many seconds of its own reading rate
 * ahead (MEDIA_AHEAD_MIN bytes at least), not READ_AHEAD_SECONDS of the link — a track of 20 KB/s took 4 MiB of the link
 * at once, a load's reads waiting behind it
 */
const MEDIA_AHEAD_SECONDS = 8, MEDIA_AHEAD_MIN = 256 << 10;
/** prefetch requests queued at once on a link that is not fast (see prefetch) */
const PREFETCH_PARTS = 6;
/**
 * prefetch requests in flight at once on a measured fast link while the game reads nothing from the network (one while it
 * does): one at a time left the link idle a round trip per request — BFME 1.08 through a 7 MB/s, 75 ms link (HTTP/2,
 * tools/dev/net-proxy.mjs) carried 2.3-3 MB/s of learned blocks, and a game that read faster than that waited for them
 */
const FAST_PREFETCH_PARTS = 3;
/** a pause this long (ms) between two learned entries ends a step of the game (see stepEstimate) */
const STEP_GAP_MS = 5000;
/** the download of the whole game before playing, on a link that is not fast: a request carries about this much of the link (s) */
const ALONE_SECONDS = 8;
const RETRY_WAITS = [250, 1000, 2000, 4000, 8000]; // ms before each new attempt of a failed range request
/** fetchBackground's answer for a download aborted because the game needed the network (fetched again later) */
const ABORTED = Symbol('aborted');
/** prefetchList's answer when the link's class changed from the one its list was made for (see prefetch's relist) */
const RELIST = Symbol('relist');
/**
 * Background download priorities on the shared link (NetLink.turn: lower first) and the quiet time (ms since the game's
 * last read) each waits for on a link that is not fast: the next blocks of a file read in sequence and the learned
 * pieces just ahead of the game first (its next reads), then the blocks the game touched, the learned order's launch set
 * (and a startup set), the place the page predicts the game loads next (wantList `prio: 'place'`), the rest of the
 * learned order (other places' reads), the blocks next to missed ones, the offline copy.
 */
const PRIO = { announced: [0, 0], readAhead: [1, 0], ahead: [2, 0], miss: [3, 100], fill: [4, 150], prefetch: [5, 300], place: [6, 300], learned: [7, 300], near: [8, 500], offline: [9, 500], archive: [9, 750] };
/**
 * Announced reads (wantList: the ranges an engine says its next reads take, then waits for): unit requests in flight at
 * once at most — a load's few hundred small files fetched in parallel, not one round trip each (OpenMW, Ald'ruhn on a
 * 1.8 MB/s, 90 ms link: 340 serial reads, 37 s) —, fewer on a thin link (its bytes, not its round trips, are the wait).
 */
const WANT_REQUESTS = 32, WANT_REQUESTS_THIN = 8;
/**
 * The units of lists the engine waits for through its own reads (wantList `wait` false) in flight at once at most on an
 * HTTP/1.x origin (NetLink.h1): the browser's other connections left to the engine's reads and the learned read-ahead —
 * the window's units would hold all of them, and those reads wait behind them in the browser's queue (Half-Life's c1a0,
 * a taught map, at 8 MB/s, 85 ms: every request's first byte 400-690 ms instead of 90 during the announce, the load
 * 5.25 s instead of 4.05).
 */
const WANT_REQUESTS_H1_LOOSE = H1_CONNECTIONS - 2;
/**
 * A predicted place's set (wantList `prio: 'place'`: what a page expects the game to load next, fetched while the link
 * is idle — the OpenMW page asks it once its engine's boot is over, in the menu): its unit requests registered at once
 * at most — each still waits for its background turn (PRIO.place: NetLink's count and bytes rules bound them beside
 * the game's reads) —, and only while no announced unit waits for its request. (4 at once: Ald'ruhn's 8 MB took 13 s
 * at 1.8 MB/s, 90 ms — units of ~20 KB, the round trip their bound —; 8: NetLink.maxBackground on such a link.)
 */
const PLACE_REQUESTS = 8, PLACE_REQUESTS_THIN = 2;
/** an announced unit whose request failed on the network is asked again this many times (after retryWaits' pauses) */
const WANT_RETRIES = 2;
/** pieces remembered as brought by a request the server does not learn, at most (HttpBackend.unlearned: 1 GiB of them) */
const UNLEARNED_MAX = 16384;
/** wire length of a response (its encoded body: what crossed the link), else the decoded length */
const wireOf = (len, header) => { const n = Number(header); return Number.isFinite(n) && n > 0 ? n : len; };

/**
 * Transport units (docs/slow-network.md "Precompressed units"): the server keeps some ranges of a file compressed ahead
 * at brotli's best (src/server/br-cache.js) — a whole block (the file's tail for its last one), or a single piece — and
 * answers a request of exactly that shape from them. unitOf: the unit [start, end) of a file of `size` bytes is (a
 * block first: a file or a tail of one piece is its block), or null.
 */
export function unitOf(start, end, size) {
  if (start % BLOCK === 0 && end === Math.min(size, start + BLOCK)) return { kind: 'b', index: start / BLOCK };
  if (start % CHUNK === 0 && end === Math.min(size, start + CHUNK)) return { kind: 'p', index: start / CHUNK };
  return null;
}
/**
 * On a link that is neither fast nor thin, a background run that is a whole block (every piece of it wanted, none here)
 * goes as the block — one request, one transport unit — when the link carries a block in this many seconds at most,
 * though that is more than backgroundBytes(): the server makes a block learned whole as a block unit (br-cache.js), and
 * the same bytes asked as pieces would miss it (measured, Morrowind at 1 MB/s: 82 % of the bytes the session asked were
 * of blocks the learned order makes as block units, asked as pieces). See wholeBlockFits.
 */
const WHOLE_BLOCK_SECONDS = 1.25;
/** a background request of more units than this goes as one (see rangeUnits) */
const MAX_UNIT_PARTS = 16;
/**
 * [start, end) of a file of `size` bytes cut at its units — whole blocks where they fit, else pieces —: [[a, b], ...],
 * or null when it is one unit, not aligned, or more than MAX_UNIT_PARTS of them (the last part may be no unit: a run
 * of pieces past `end`'s cut, as before).
 */
export function rangeUnits(start, end, size) {
  if (!(start < end) || end > size || start % CHUNK) return null;
  const out = [];
  for (let pos = start; pos < end;) {
    const e = pos % BLOCK === 0 && Math.min(size, pos + BLOCK) <= end ? Math.min(size, pos + BLOCK) : Math.min(end, pos + CHUNK);
    out.push([pos, e]); pos = e;
    if (out.length > MAX_UNIT_PARTS) return null;
  }
  return out.length > 1 ? out : null;
}
/**
 * Cutting a range at its units pays only when the server has them: a unit it lacks is compressed on the fly alone, and
 * independent 64 KiB pieces compress worse than the range whole (BFME2's archives, 384 KiB ranges: brotli-5 0.560 of
 * the raw bytes by pieces against 0.533 whole, zstd-3 0.586 against 0.557 — +5 %; a precompressed piece, brotli-11,
 * 0.519: -2.6 %), on as many more requests. So a backend cuts its background ranges while at least UNIT_HIT_MIN of the
 * parts it asked lately were answered from units (the server's X-Orthros-Unit; a moving share, UNIT_HIT_WEIGHT the
 * latest request's), and otherwise one request in UNIT_PROBE_EVERY only — a probe: the units it misses are made by the
 * server (br-cache.js `want`), the next probes find them.
 */
const UNIT_HIT_MIN = 0.66, UNIT_HIT_WEIGHT = 0.3, UNIT_PROBE_EVERY = 8;
/**
 * Batched requests (HttpBackend.batch, docs/slow-network.md "Batched requests"): runs of pieces of at most BATCH_ITEM_MAX
 * bytes each join a batch — larger ones go alone, as their transport units —, BATCH_RUNS of them at most (the server
 * takes 1024).
 */
const BATCH_ITEM_MAX = 256 << 10, BATCH_RUNS = 256;
/** Announced and predicted units wait this long for the others of their moment, to go as one batched request (pumpWant). */
const WANT_GATHER_MS = 2;
/** batches only on a link that never carried this many bytes/s (measured; see batching) */
const BATCH_MAX_BPS = 2 << 20;

/** Block the calling worker for `ms` (the reads are synchronous: nothing else can run meanwhile anyway). */
function pause(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
  catch { const t = performance.now() + ms; while (performance.now() < t) { /* no Atomics.wait here */ } }
}

export class HttpBackend {
  /**
   * @param {string} baseUrl e.g. "/game/bfme-vanilla/"
   * @param {{ dirs: Record<string, any>, files: Record<string, {size: number, mtime: number}> }} tree
   * @param {{ net?: NetLink, cacheBlocks?: number, store?: import('./opfs-store.js').OpfsBlockStore | null, onFetch?: (info: {url: string, start: number, end: number, ms: number}) => void, onRetry?: (info: {url: string, start: number, end: number, problem: string, attempt: number}) => void, retryWaits?: number[], encoded?: boolean, session?: string, link?: Set<HttpBackend>, budget?: { members: Set<HttpBackend>, units: number } }} [opts]
   *   store: persistent block store (OPFS) consulted before the network and filled with every fetched block
   *   link: the backends sharing the player's connection (the game's folder and the games it requires, mounted beside
   *   it): the game's reads through any of them come first for the background downloads of all of them
   *   budget: the backends whose memory caches share one budget, `units` times one backend's (game-data.js openVersion:
   *   the parts of a version — its files split by owner take no more memory than before); the largest trimmed first
   */
  constructor(baseUrl, tree, opts = {}) {
    this.base = baseUrl.endsWith('/') ? baseUrl : baseUrl + '/';
    this.tree = tree;
    this.link = opts.link ?? null; this.link?.add(this);
    /** the player's connection (shared by the backends of one link): bandwidth, demand first, background turns */
    this.net = opts.net ?? null;
    if (!this.net && this.link) for (const b of this.link) if (b !== this && b.net) { this.net = b.net; break; }
    this.net ??= new NetLink({ fixed: true }); // (no measure given: the local-network policies, as a test or a tool expects)
    this.cache = new Map(); // key "path#block" -> Uint8Array (insertion order = LRU)
    this.maxBlocks = opts.cacheBlocks ?? DEFAULT_CACHE_BLOCKS;
    this.budget = opts.budget ?? null; this.budget?.members.add(this);
    this.onFetch = opts.onFetch ?? null;
    this.onRetry = opts.onRetry ?? null;
    this.retryWaits = opts.retryWaits ?? RETRY_WAITS;
    // (`offline`: a game of the player's own — local-games.js —, every block in its store: a miss never becomes a request,
    // its folder's name and paths stay in the browser; the read fails, the folder is dropped again to refill the copy)
    this.offline = !!opts.offline;
    // the server's compressed ranges (/gamez/...?r=start-end: zstd/gzip Content-Encoding, decoded by the browser)
    this.encoded = !!opts.encoded;
    // (the audio units: a unit-shaped compressed range may come as a PCM transport container, decoded here before any
    // byte reaches the game — docs/slow-network.md "Audio units"; one that fails its check turns them off for this backend)
    this.pcm = this.encoded && opts.pcm !== false;
    // (a compressed background range cut at its transport units, see rangeUnits; false: one request as asked)
    this.unitRequests = opts.unitRequests ?? true;
    /** the share of the parts lately answered from the server's units (see UNIT_HIT_MIN), the cut requests since a probe */
    this.unitHitRate = 1; this.unitSkips = 0;
    /** batched requests (see batch): POST /gamezb/<version> — the compressed ranges of a version's folder only; asked by
     * the opener (game-data.js: every page's), off otherwise (a tool, a test's request stand-in) */
    const bm = this.encoded && opts.batch === true ? /^(.*)\/game\/([^/]+)\/$/.exec(this.base) : null;
    this.batchUrl = bm ? `${bm[1]}/gamezb/${bm[2]}` : null; this.batchOff = false;
    /** session id sent with the compressed ranges (the server learns the order blocks are needed in, see prefetch) */
    this.session = opts.session ?? '';
    this.store = opts.store ?? null;
    this.stats = { requests: 0, bytes: 0, ms: 0 };
    /** the game's reads, whatever answered them (this browser's copy, memory, the network): bytes, those of movies */
    this.reads = { bytes: 0, videoBytes: 0 };
    /** each game read, as it happens: (path, start, end, its HttpFile) — a page learning what its game read (worker.js, the mark) */
    this.onRead = opts.onRead ?? null;
    /** 64 KiB pieces of blocks not fetched whole yet: "path#chunk" -> bytes (insertion order = LRU) */
    this.chunks = new Map(); this.chunkBytes = 0;
    /** whole blocks wanted in the background (a random read touched them): "path#block" -> {path, size, mtime, index} */
    this.want = new Map(); this.filling = false;
    /** blocks next to missed ones, wanted at the lowest priority (see NEAR_BLOCKS): same entries as `want` */
    this.near = new Map();
    /** blocks of files the game wants whole (see wantWhole), after `want` and `near`: same entries (laterNext's order) */
    this.later = new Map();
    /** the files of `later` by rank (laterNext): path -> the turn of the latest wantWhole of it; path -> the turn of the
     * game's latest wait on it (a read it is blocked on that went to the network: fetchRange, HttpFile.prepare held, a page's
     * data worker's held ask — not a read the game went on past, a skipped sample: noteWait — at most WAITED_FILES) */
    this.wholeAt = new Map(); this.waitedAt = new Map(); this.fileTurn = 0;
    /** the archive fill (see ARCHIVE_FILL_DEFAULT): its state once used (archiveState), the files it wants this session,
     * whether the store's files were queued, an install of its own under way (installBlockNow: the store only) */
    this.archive = null; this.archiveFiles = new Set(); this.archiveQueued = false; this.archiveInstall = false;
    /** blocks of files whose light copy the game read (see upgrade), last of all: same entries, the latest last */
    this.upgrades = new Map();
    /** the latest upgrade was soon (an engine that reloads in place): the upgrades start after UPGRADE_SOON_QUIET_MS */
    this.upgradeSoon = false;
    /** the background downloads in flight (prefetch, block fill): their AbortControllers, aborted when the game
     * needs the network (see abortBackground) */
    this.bgAborts = new Set();
    /** the block fill's download in flight: { key, path, index, ctl, done, waiters } (waiters: parked reads waiting for it) */
    this.bgCur = null;
    /** asynchronous reads the game waits for, in flight (the background downloads wait for them to end) */
    this.fgPending = 0;
    /** learned pieces being fetched ahead of the game: "path#chunk" -> promise (see fetchPiecesAhead) */
    this.flights = new Map();
    /** whole blocks being fetched ahead of a sequential reader: "path#block" -> promise (see readAhead) */
    this.blockFlights = new Map(); this.readAheadPending = 0;
    /** the pieces a fetchAhead is fetching for a read (fetchForeground: `${path}#${piece}` → its job), joined by any other
     *  read of them meanwhile — a background ask and the forced read of the same bytes one wait limit later (data-worker
     *  bytesOf: both through fetchAhead), one request on the link instead of two */
    this.fgFlights = new Map();
    /** the latest read of any file (HttpFile.readNow): its path, end, and `runs` — counted up at each read that does not
     * continue the latest one (another file, or elsewhere in it); see readAheadParts */
    this.reader = { path: '', end: 0, runs: 0 };
    /** whole blocks downloading because a read missed them (see noteMiss) */
    this.missFlights = 0;
    /** the learned prefetch list and the game's position in it (see prefetch, noteBlock) */
    this.learned = null;
    /** open handles of the game per file: a file opened then closed again is done with for now (see doneWith) */
    this.opened = new Map();
    /** files the game reads as a stream (in sequence, past STREAM_SKIP bytes): fetched ahead of their reader only */
    this.streams = new Set();
    /** the learned prefetch pass is over (prefetch); then the blocks missed per file (path -> Set of blocks; true: wanted whole) */
    this.learnedDone = false; this.missedAfter = new Map();
    /** announced units waiting for a request (see wantList), in the order announced; the requests of them in flight */
    this.wantQ = []; this.wantInFlight = 0; this.wantLooseInFlight = 0; this.wantTimer = null;
    /** a queued unit was marked urgent since pumpWant last looked */
    this.urgentQueued = false;
    /** a predicted place's units waiting for a request (wantList `prio: 'place'`), in order; their requests in flight */
    this.placeQ = []; this.placeInFlight = 0;
    /** announced lists not all here yet (see wantList): meanwhile nothing is fetched ahead from the learned order (pumpAhead) */
    this.wantLists = 0; this.wantHeld = 0;
    /** announced lists not all here yet that the engine waits for through its own reads (wantList `wait` false) */
    this.wantLoose = 0;
    /** told every file range that arrives from the network: (path, start, bytes) — open-predict.js's referenced names */
    this.arrivals = new Set();
    /**
     * pieces ("path#chunk") brought by a request the server does not learn (`w=1`: announced, predicted) that no learned
     * request asked for since and the game did not read yet: a session that reports only the reads the server did not
     * learn (worker.js readLogUnlearnedOnly, a session restored from a snapshot) reports the game's reads of them —
     * takeUnlearned. Kept with a session only (without one the read log reports every read); UNLEARNED_MAX at most.
     */
    this.unlearned = new Set();
  }
  /** Pieces c0..c1 of `path` came by a request the server does not learn (see unlearned). */
  markUnlearned(path, c0, c1) {
    if (!this.session || !this.encoded) return;
    for (let c = c0; c <= c1; c++) this.unlearned.add(`${path}#${c}`);
    for (const k of this.unlearned) { if (this.unlearned.size <= UNLEARNED_MAX) break; this.unlearned.delete(k); }
  }
  /**
   * The game read [start, end) of `path`: the parts of it whose pieces came by a request the server does not learn, not
   * read before ([[a, b]…], each piece once), or null — the reads a session reporting only its unlearned reads reports.
   */
  takeUnlearned(path, start, end) {
    if (!this.unlearned.size || end <= start) return null;
    let out = null;
    for (let c = Math.floor(start / CHUNK), e = Math.floor((end - 1) / CHUNK); c <= e; c++) {
      if (!this.unlearned.delete(`${path}#${c}`)) continue;
      const a = Math.max(start, c * CHUNK), b = Math.min(end, (c + 1) * CHUNK), last = out?.at(-1);
      if (last && last[1] === a) last[1] = b; else (out ??= []).push([a, b]);
    }
    return out;
  }

  /** The tree walked as the guest sees it (game-tree.js treeLookup): { file | dir, name, path } or null. */
  lookup(rel) { return treeLookup(this.tree, rel); }
  stat(rel) { return treeStat(this.tree, rel); }
  readdir(rel) { return treeReaddir(this.tree, rel); }
  childName(rel, name) { return treeChildName(this.tree, rel, name); }
  open(rel, opts = {}) {
    const r = this.lookup(rel);
    if (!r || r.dir) return null;
    if (opts.write || opts.create || opts.truncate) return null; // read-only mount
    this.opened.set(r.path, (this.opened.get(r.path) ?? 0) + 1);
    const f = new HttpFile(this, r.path, r.file.size, r.file.mtime ?? 0);
    if (isVideoFile(r.path)) f.video = true;
    return f;
  }
  mkdir() { return false; }
  unlink() { return false; }
  rename() { return false; }

  /**
   * Fetch [start, end) of a file synchronously. A network error, an error status or a short answer (a connection
   * cut over the Internet) is retried after a pause, once per entry of retryWaits, before failing the read.
   */
  /** URL of [start, end) of a file: a compressed range, or the file itself (with a Range header) */
  rangeUrl(path, start, end, background = false, ahead = false, announced = false) {
    if (this.offline) throw new Error(`${path}: a block is missing from this game's copy in the browser (drop its folder again)`);
    const rel = path.split('/').map(encodeURIComponent).join('/');
    // (`ahead`: fetched ahead of the game but learned as its own read — the server counts it with the background;
    // `announced`: a background range the engine announced it reads next (wantList) — not learned either, queued by the
    // server between the game's reads and the background's)
    // (a request the server learns as the game's — a session's, not background —: its pieces no longer unlearned)
    if (this.encoded && this.session && !background && this.unlearned.size) for (let c = Math.floor(start / CHUNK), e = Math.floor((end - 1) / CHUNK); c <= e; c++) this.unlearned.delete(`${path}#${c}`);
    return this.encoded ? `${this.base.replace(/\/game\//, '/gamez/')}${rel}?r=${start}-${end}${background ? (announced ? '&w=1' : '&p=1') : this.session ? '&s=' + this.session : ''}${!background && ahead ? '&a=1' : ''}${this.pcm ? '&pc=1' : ''}` : this.base + rel;
  }
  /**
   * The bytes of an answer: `codec` its X-Orthros-Codec — pcm1: an audio unit, decoded (src/vfs/pcm-codec.js, its CRC
   * checked) —; null when it does not decode (the audio units off from then on: the request is made again without).
   * `want`: the range's length — an answer of another length that starts as a container is one whose header a proxy
   * dropped.
   */
  unitBody(data, codec, want) {
    if (codec !== 'pcm1' && !(this.pcm && data.length !== want && data.length >= 14 && (data[0] | (data[1] << 8) | (data[2] << 16) | (data[3] << 24)) === PCM_MAGIC)) return data;
    const t0 = performance.now();
    try { data = decodePcm(data); } catch { this.pcm = false; this.stats.pcmFailed = (this.stats.pcmFailed ?? 0) + 1; return null; }
    this.stats.pcmUnits = (this.stats.pcmUnits ?? 0) + 1; this.stats.pcmBytes = (this.stats.pcmBytes ?? 0) + data.length;
    this.stats.pcmMs = (this.stats.pcmMs ?? 0) + performance.now() - t0;
    return data;
  }

  /**
   * Background prefetch: download the listed blocks ([path, block index, pieces mask?], in the order earlier sessions
   * first needed them) that the store does not hold yet, one request at a time (two consecutive blocks at most),
   * yielding while the game reads from the network (its reads come first). The list is followed from the game's
   * position in it (see noteBlock): the blocks just past the last listed block the game touched first, then the rest
   * from the start — sessions of different speeds (and menu times) interleave phases in the learned order, so the head
   * of the list is often a phase this session has not reached, or has passed without needing it. Meanwhile the learned
   * pieces of the entries just past the game's position are fetched ahead (see pumpAhead). `progress` gets
   * { bytes, blocks, done, k }. `opts.learnedOnly`: the learned pieces only (not the rest of their blocks), on any link,
   * several requests at once, a block every piece of which is learned as one request (its transport unit) — what a page
   * waits for before the game starts, nothing of the game's own on the link. `opts.first`: the list's first entries are its launch
   * set (launch-set.js launchFirst): while one of them is missing, a position past them (a read the way to playable does
   * not need, e.g. a loading picture) does not send the pass on through the rest first.
   */
  async prefetch(list, progress, stop = () => false, opts = {}) {
    // (learnedOnly: its pieces kept in the store on a fast link too — that link otherwise keeps whole blocks only, and the
    // pass would fetch the pieces again and again, the memory's pieces trimmed)
    if (opts.learnedOnly) this.keepLearned = (this.keepLearned ?? 0) + 1;
    try {
      // (`opts.relist(fast)`: the list as a link of that class reads it — launch-set.js forLink: light copies or the files,
      // the media at the tail or not —, made again when the link's class changes from the one it was made for: a rate
      // kept from an earlier page said fast, the measure says otherwise)
      // (`carry`: the list it replaces — the game's position and the entries it touched kept, progress counted on)
      for (let relists = 0; ;) {
        if (await this.prefetchList(list, progress, stop, opts) !== RELIST) return;
        this.stats.relists = (this.stats.relists ?? 0) + 1;
        list = opts.relist(this.net.fast());
        opts = { ...opts, first: list.first ?? 0, carry: this.learned, relist: ++relists < RELISTS ? opts.relist : null };
      }
    } finally { if (opts.learnedOnly) this.keepLearned--; }
  }
  async prefetchList(list, progress, stop, opts) {
    const store = this.store; if (!store || typeof fetch !== 'function') return;
    if (!opts.carry) { progress.bytes = 0; progress.blocks = 0; }
    progress.done = false;
    /** @type {{path: string, size: number, mtime: number, index: number, mask: number, seen?: boolean, ahead?: boolean, skip?: boolean}[]} */
    const entries = [], rankOf = new Map();
    let first = 0; // (the launch set's entries kept: entries[0..first))
    for (let i = 0; i < list.length; i++) {
      const [p, b, mask, t] = list[i];
      const r = this.lookup(p); if (!r || !r.file || !(b * BLOCK < r.file.size)) continue;
      const k = `${r.path}#${b}`; if (rankOf.has(k)) continue;
      rankOf.set(k, entries.length);
      if (i < (opts.first ?? 0)) first++;
      // (t: when the earliest session first needed it, ms from its start — absent from older servers)
      // (tail: a media file's entry on a link that is not fast — launch-set.js forLink put it after all the others, out of
      // the game's timeline: the game streaming it says nothing of where the game is — see noteBlock)
      entries.push({ path: r.path, size: r.file.size, mtime: r.file.mtime ?? 0, index: b, mask: typeof mask === 'number' ? mask & 0xffff : 0, t: Number.isFinite(t) ? t : null, tail: !!r.file.media && !this.net.fast() });
    }
    // (tracked, steps, misses: whether the game's position is followed — see noteBlock; fast: the link's class the list
    // was made for, see prefetch's relist)
    // (hist: the last TRACK_SPAN first touches, in the order or not; changed: since when the link's class differs from
    // fast, measured: the link's then)
    const L = this.learned = { entries, rankOf, paths: new Set(entries.map((e) => e.path)), first, pos: -1, inFlight: 0, inBytes: 0, stop, tracked: false, steps: 0, misses: 0, hist: [], fast: this.net.fast(), measured: this.net.measured, changed: null };
    // (a list made again for the link's new class: what the game did with the one it replaces)
    const C = opts.carry;
    if (C) {
      for (const e of C.entries) if (e.seen) { const r = rankOf.get(`${e.path}#${e.index}`); if (r !== undefined) entries[r].seen = true; }
      const p = C.entries[C.pos]; if (p) L.pos = rankOf.get(`${p.path}#${p.index}`) ?? -1;
      if (L.pos >= 0) Object.assign(L, { tracked: C.tracked, steps: C.steps, misses: C.misses, hist: C.hist });
      L.inFlight = C.inFlight; L.inBytes = C.inBytes; C.moved = L; // (its requests still on their way count in the new one's, see fetchPiecesAhead)
    }
    const skey = (e, i = e.index) => `${e.path}#${e.size}#${e.mtime}#${i}`;
    const stored = (e) => e.skip || store.map.has(skey(e)) || this.cache.has(`${e.path}#${e.index}`);
    // (the block the fill is downloading is left to it: it stores it too)
    // (nor one whose queued download the pieces ahead took (e.dropped, see pumpAhead) while those pieces are on their way)
    const flying = (e) => { for (let c = e.index * (BLOCK / CHUNK), z = c + BLOCK / CHUNK; c < z; c++) if (this.flights.has(`${e.path}#${c}`)) return true; return false; };
    const todo = (e) => !e.pending && !stored(e) && this.bgCur?.key !== `${e.path}#${e.index}` && !this.blockFlights.has(`${e.path}#${e.index}`) && !this.flights.has(`${e.path}#${e.index * (BLOCK / CHUNK)}`) && !(e.dropped && flying(e));
    // the entry to download next: the first one past the game's position not stored yet, else the first one — the
    // launch set's first when the position is past it (opts.first)
    const next = () => {
      if (L.pos >= L.first) for (let r = 0; r < L.first; r++) if (todo(entries[r])) return r;
      for (let r = L.pos + 1; r < entries.length; r++) if (todo(entries[r])) return r;
      for (let r = 0; r <= L.pos && r < entries.length; r++) if (todo(entries[r])) return r;
      return -1;
    };
    // a link that is not fast: the pieces the earlier sessions read first (the learned masks: what the game will read),
    // in the order they needed them from the game's position, then the rest of those blocks; in background requests
    // of the link's size (see NetLink), each piece kept as it comes
    // (`after`: the job found last — a batch being filled goes on from there, not from the order's start again: the entries
    // before it have nothing more to fetch, and those on their way cost a scan each, hundreds of them in a batch's flight)
    const nextPart = (after = null) => {
      // (a thin link: the learned pieces only — whole blocks are for links that can afford them)
      for (const tier of this.net.thin() || opts.learnedOnly ? [1] : [1, 2]) {
        if (after && tier < after.tier) continue;
        // (pass 0: the launch set while the position is past it — next's order)
        for (let pass = L.pos >= L.first ? 0 : 1; pass < 3; pass++) {
          if (after && tier === after.tier && pass < after.pass) continue;
          const from0 = pass === 1 ? L.pos + 1 : 0, to = pass === 0 ? L.first : pass === 1 ? entries.length : Math.min(entries.length, L.pos + 1);
          const from = after && tier === after.tier && pass === after.pass ? Math.max(from0, after.r) : from0;
          for (let r = from; r < to; r++) {
            // (learnedOnly: an entry learned without its pieces — an older list — was read whole)
            const e = entries[r], mask = e.mask || (opts.learnedOnly ? 0xffff : 0);
            if (stored(e) || (tier === 1 && (!mask || e.maskDone)) || this.doneWith(e.path)) continue;
            // (learnedOnly — the game not started: nothing of its own on the link — a block whose learned pieces are all
            // of it goes whole on any link, the transport unit the server makes for it — br-cache.js: a block learned
            // whole is a block unit, its pieces are not —, as one request; a light copy's go by pieces, as made)
            const run = this.missingRun(e.path, e.size, e.mtime, e.index, tier === 1 ? mask : 0, !!opts.learnedOnly && !e.path.startsWith(LIGHT_DIR + '/'));
            if (run) return { r, e, run, tier, pass };
            if (tier === 1) { let fly = false; for (let c = e.index * 16; c < e.index * 16 + 16; c++) if (this.flights.has(`${e.path}#${c}`)) fly = true; if (!fly) { e.maskDone = true; progress.blocks++; } }
          }
        }
      }
      return null;
    };
    // (the launch set — and a startup set, learnedOnly — before a predicted place's set; the rest of the order, other
    // places' reads, after it: PRIO)
    const prioOf = (r) => (opts.learnedOnly || r < L.first ? PRIO.prefetch : PRIO.learned);
    const parts = new Set(); let failed = false, down = false;
    for (;;) {
      if (stop() || store.failed || down) return;
      if (opts.relist) {
        // (at once for a list made before the link was measured — a rate kept from another page —, else a class held
        // RELIST_HOLD_MS: not a rate near FAST_BPS going back and forth)
        if (this.net.fast() === L.fast) L.changed = null;
        else if (!L.measured || (L.changed ??= this.net.now()) <= this.net.now() - RELIST_HOLD_MS) return RELIST;
      }
      // (a measured fast link: requests side by side, the game's reads beside them — see FAST_PREFETCH_PARTS)
      const overlap = this.net.fast() && this.net.measured;
      // (the game's own reads first; the block fill, when it has blocks to fetch, runs beside this pass rather than
      // before it: a session whose game keeps touching new blocks keeps the fill busy for good, and waiting for it
      // starved this pass for whole sessions)
      if (!overlap) while (this.gameBusy(300)) { if (stop()) return; await new Promise((res) => setTimeout(res, 100)); }
      // (learnedOnly on a fast link too: the learned pieces — the startup set a port's engine waits for, Prepare —, not
      // their whole blocks: Half-Life's startup set at 7 MB/s and 75 ms took 3.6 s, 61 serial requests for 5.9 MB where
      // its pieces are 2.7 MB; the rest of the blocks comes with the learned order later)
      if (!this.net.fast() || opts.learnedOnly) {
        // (up to PREFETCH_PARTS requests queued at once: each waits for its turn on the link, which lets several small
        // ones run together — a run of small files is latency-bound — within the link's background bytes)
        if (parts.size >= PREFETCH_PARTS) { await Promise.race(parts); continue; }
        const job = nextPart();
        if (!job) { if (parts.size || this.flights.size) { await (parts.size ? Promise.race(parts) : new Promise((res) => setTimeout(res, 200))); if (parts.size || next() >= 0 || nextPart()) continue; } break; }
        progress.k = job.r;
        // (learnedOnly: the set a page waits for before its game — what its first load needs —; else the learned order,
        // which waits for a load under way to end: the load's own next pieces go ahead of it, see pumpAhead)
        // (batched: the next runs of small pieces with it, one request — see batch)
        const B = this.batching('pf') ? this.batch({ prio: prioOf(job.r), stop, reason: job.tier === 1 ? 'pf1' : 'pf2', forLoad: !!opts.learnedOnly }) : null;
        const settle = (j) => (r) => {
          if (r === null) failed = true;
          else if (r === undefined) j.e.skip = true;
          else if (r === true) {
            progress.bytes += Math.min(j.e.size, (j.run[1] + 1) * CHUNK) - j.run[0] * CHUNK;
            // (what came the store did not keep — full —: done with this entry, it would be asked again each time the
            // memory's copy is evicted)
            if (!this.keptInStore(j.e, j.run[0])) j.e.skip = true;
          }
        };
        let pr;
        if (B) {
          // (filled when its turn comes, with the runs due then: see sendWhenDue)
          pr = B.sendWhenDue(() => {
            const all = [];
            for (let j = nextPart(); j; j = nextPart(j)) {
              const n = Math.min(j.e.size, (j.run[1] + 1) * CHUNK) - j.run[0] * CHUNK;
              if (!B.fits(n)) break;
              all.push(B.add(j.e.path, j.e.size, j.e.mtime, j.run[0], j.run[1]).then(settle(j)));
            }
            return all;
          }).finally(() => parts.delete(pr));
        } else pr = this.fetchPartBg(job.e.path, job.e.size, job.e.mtime, job.run[0], job.run[1], prioOf(job.r), stop, false, { reason: job.tier === 1 ? 'pf1' : 'pf2', forLoad: !!opts.learnedOnly }).then(settle(job)).finally(() => parts.delete(pr));
        parts.add(pr);
        if (failed) { failed = false; if (stop()) return; await new Promise((res) => setTimeout(res, 1000)); }
        continue;
      }
      if (overlap && parts.size >= (this.gameBusy(300) ? 1 : FAST_PREFETCH_PARTS)) { await Promise.race([...parts, new Promise((res) => setTimeout(res, 100))]); continue; }
      const k = next(); progress.k = k;
      if (k < 0) { if (parts.size) { await Promise.race(parts); continue; } break; }
      const e = entries[k], f = entries[k + 1];
      const n = f && f.path === e.path && f.index === e.index + 1 && todo(f) ? 2 : 1;
      const start = e.index * BLOCK, end = Math.min(e.size, (e.index + n) * BLOCK);
      e.pending = true; if (n === 2) f.pending = true;
      // (its blocks registered as on their way, as a sequential reader's read-ahead: a parked read or an announced list
      // joins the request and makes it go first rather than ask again (job.joined); the learned pieces ahead skip it once
      // it started, and take its blocks while it still waits for its turn — job.drop, see pumpAhead)
      const w = {}, keys = n === 2 ? [`${e.path}#${e.index}`, `${f.path}#${f.index}`] : [`${e.path}#${e.index}`];
      let dropped = false;
      const unregister = () => { for (const key of keys) if (this.blockFlights.get(key) === job) this.blockFlights.delete(key); };
      const job = this.fetchBackground(e.path, start, end, null, true, false, { prio: prioOf(k), stop: () => dropped || stop(), w, reason: 'pf' }).then((data) => {
        e.pending = false; if (n === 2) f.pending = false;
        unregister();
        if (data === ABORTED || dropped) return;
        if (data === null) { down = true; return; }
        if (!data) { e.skip = true; return; } // (an answer to skip: not asked again this session)
        // (a read joined it: the blocks in memory too — the store may drop them, full or failed, and the read would then
        // ask them again after waiting for this whole request)
        for (let i = 0; i < n; i++) {
          const b = data.subarray(i * BLOCK, Math.min(data.length, (i + 1) * BLOCK));
          if (job.joined && !this.cache.has(`${e.path}#${e.index + i}`)) this.installBlock(e.path, e.index + i, b, skey(e, e.index + i)); else store.put(skey(e, e.index + i), b);
        }
        if (job.joined) this.evict();
        // (done with, stored or not: a full store drops blocks silently, and the pass would fetch them again forever)
        e.skip = true; if (n === 2) f.skip = true;
        progress.bytes += data.length; progress.blocks += n;
      }, (err) => { unregister(); throw err; });
      job.w = w;
      // (still waiting for its turn: given up — its blocks to the pieces ahead —, true; else false)
      job.drop = () => {
        if (dropped || job.joined || !this.net.waiters.includes(w)) return false; // (a read waits for it: kept)
        dropped = true; unregister(); e.pending = false; e.dropped = true; if (n === 2) { f.pending = false; f.dropped = true; }
        this.net.kick(); // (out of the queue now: its stop holds)
        return true;
      };
      for (const key of keys) this.blockFlights.set(key, job);
      if (!overlap) { await job; continue; }
      parts.add(job); job.finally(() => parts.delete(job));
    }
    store.flush?.(true); // (a sync point: the prefetch is over)
    progress.done = true; this.learnedDone = true;
    this.archiveStart();
  }

  /**
   * The file bytes the game's current step still needs from the network, by the learned order: the entries past the
   * game's position up to the first pause of STEP_GAP_MS in the earliest sessions' timeline (a step: a run of reads —
   * a loading screen, a level — the pause: the game busy with something else), their learned pieces (the whole block
   * when not known) not here yet. Null without a learned list with times.
   */
  stepEstimate() {
    const L = this.learned; if (!L || !L.entries.length || L.entries[0].t === null) return null;
    let bytes = 0, prevT = L.pos >= 0 ? L.entries[L.pos].t : null;
    for (let r = L.pos + 1, n = 0; r < L.entries.length && n < 4096; r++, n++) {
      const e = L.entries[r];
      // (an earlier time: the order starts again — its launch set first, then the rest, launch-set.js launchFirst)
      if (e.t === null || (prevT !== null && (e.t - prevT > STEP_GAP_MS || e.t < prevT))) break;
      prevT = e.t;
      if (this.peekBlockHere(e.path, e.size, e.mtime, e.index)) continue;
      const P = BLOCK / CHUNK, c0 = e.index * P, pieces = Math.ceil((Math.min(e.size, (e.index + 1) * BLOCK) - e.index * BLOCK) / CHUNK);
      for (let i = 0; i < pieces; i++) if ((!e.mask || ((e.mask >>> i) & 1)) && !this.pieceHere(e.path, e.size, e.mtime, c0 + i)) bytes += Math.min(CHUNK, e.size - (c0 + i) * CHUNK);
    }
    return { bytes };
  }

  /**
   * The game touches block `index` of `path` (a read, from here or not): its first touch of a block of the learned
   * list moves the game's position in the list there, and the pieces learned for the next entries are fetched ahead.
   */
  noteBlock(path, index) {
    const L = this.learned; if (!L) return;
    const r = L.rankOf.get(`${path}#${index}`);
    const touch = (hit) => { L.hist.push(hit); if (L.hist.length > TRACK_SPAN) L.hist.shift(); };
    const share = () => L.hist.filter(Boolean).length >= TRACK_SHARE * L.hist.length;
    // (a block outside the order: a place earlier sessions did not load — after a few in a row, or too many among the
    // last ones, the position is lost)
    if (r === undefined) { touch(false); if (++L.misses >= TRACK_MISSES || !share()) { L.tracked = false; L.steps = 0; } return; }
    const e = L.entries[r]; if (e.seen) return;
    // (a media file's entry at the order's tail does not move the position: a menu's music, streamed while the player
    // waits, sent the background pass on through every movie and track of the tail before the rest of the way to playable)
    e.seen = true;
    if (!e.tail) {
      // (followed: first touches going forward within TRACK_WINDOW ranks, TRACK_STEPS of them in a row, most of the last
      // touches in the order; one a few ranks behind the position changes nothing)
      touch(true); L.misses = 0;
      const was = L.tracked;
      if (!(L.pos >= 0 && r < L.pos && L.pos - r <= TRACK_BACK)) {
        L.steps = L.pos >= 0 && r > L.pos && r - L.pos <= TRACK_WINDOW ? L.steps + 1 : 0;
        L.pos = r;
      }
      L.tracked = L.steps >= TRACK_STEPS && share();
      // (followed now: the ahead pieces queued before go during the load too — their forLoad is read at their turn)
      if (L.tracked && !was) this.net.kick();
    }
    this.pumpAhead();
  }

  /**
   * Fetch ahead the pieces earlier sessions read (the entry's mask of 64 KiB pieces) of the learned entries just past
   * the game's position (AHEAD_WINDOW entries, twice the budget's requests on a fast link), within the link's budget
   * (NetLink.aheadBudget: requests in flight, and their bytes on a fast HTTP/2 link — L.inBytes). While the game walks a run
   * of learned blocks reading a piece or two of each (a latency-bound chain of small reads, the link mostly idle
   * between them), its next reads are already here or on their way. While the game loads (NetLink.silenced) only when
   * its position is followed (L.tracked, see noteBlock): then they are the load's own next reads (forLoad). These requests are not aborted by the game's own
   * reads (they are predictions of those reads, and small); a parked read of a piece in flight waits for it
   * (fetchAhead). Entries whose mask is unknown (learned before masks) are left to the whole-block pass, as are the
   * blocks a download already started brings (blockFlights: their pieces were asked twice at once — Half Strike's first
   * map, 441 requests and 8.7 MB twice at 8 MB/s); one of that pass's still waiting for its turn is given up instead
   * (job.drop): queued behind the game's reads on a fast link, it would hold the load's next blocks back, a parked read
   * then waiting for its 1-2 MiB rather than a piece.
   */
  pumpAhead() {
    const L = this.learned; if (!L || L.stop() || this.store?.failed || typeof fetch !== 'function') return;
    // (a load at a place the order does not follow: nothing of it ahead — another place's next reads would take the
    // link from the load's own; the next touch of a learned entry pumps again)
    if (!L.tracked && this.net.silenced()) return;
    // (nor while the engine waits for what it announced (wantList): it said what its load reads — the learned order's
    // guesses would only take the link from it (measured: 0.8-1.1 MB of a 5 s announced wait); they go once it is here.
    // Not for a list announced with `wait` false: it holds files the load reads late too, and the order's next entries
    // — the reads it cannot predict — would each wait a round trip until its last unit came)
    if (this.wantLists > 0) return;
    const P = BLOCK / CHUNK, budget = this.net.aheadBudget();
    // (within the budget: its requests, and past AHEAD_REQUESTS of them its bytes — L.inBytes, see fetchPiecesAhead: whole
    // blocks stay at about main's three on a fast link, pieces go by the bandwidth-delay product)
    const room = () => L.inFlight < budget.requests && (L.inFlight < AHEAD_REQUESTS || (L.inBytes ?? 0) < budget.bytes);
    const span = Math.max(AHEAD_WINDOW, 2 * budget.requests);
    // (batched: the runs of pieces in batches — one request each, counted as one in flight —, see batch; a large run alone)
    let B = null;
    const batched = this.batching('ahead');
    const sendB = () => { if (B) { B.send(); B = null; } };
    for (let r = L.pos + 1, lim = Math.min(L.entries.length, L.pos + 1 + span); r < lim && (B || room()); r++) {
      const e = L.entries[r];
      // (nor a media file's entry at the order's tail: the game streams it, read ahead of its reader — readAhead)
      if (e.ahead || e.seen || !e.mask || e.tail || this.doneWith(e.path)) continue;
      // (nor a block a download started brings: a parked read joins that request — fetchAhead; the whole-block pass's
      // still queued is given up, its block's pieces go ahead — job.drop)
      const bf = this.blockFlights.get(`${e.path}#${e.index}`);
      if (bf && !(bf.w && this.net.waiters.includes(bf.w) && (!bf.drop || bf.drop()))) continue;
      if (e.pending && !bf) continue;
      e.ahead = true;
      if (this.cache.has(`${e.path}#${e.index}`) || this.store?.map.has(`${e.path}#${e.size}#${e.mtime}#${e.index}`)) continue;
      const c0 = e.index * P, pieces = Math.ceil((Math.min(e.size, (e.index + 1) * BLOCK) - e.index * BLOCK) / CHUNK);
      let all = true; for (let i = 0; i < pieces; i++) if (!((e.mask >>> i) & 1)) all = false;
      const want = (i) => ((e.mask >>> i) & 1) === 1 && !this.flights.has(`${e.path}#${c0 + i}`) && !this.hasPiece(e.path, e.size, e.mtime, c0 + i);
      // (every piece of the block learned: the block as one request when the link carries it soon enough — its unit, see
      // WHOLE_BLOCK_SECONDS)
      const most = all && this.wholeBlockFits() ? pieces : Math.max(1, this.net.requestBytes() / CHUNK);
      for (let i = 0; i < pieces; i++) {
        if (!want(i)) continue;
        let j = i; while (j + 1 < pieces && want(j + 1) && j + 1 - i < most) j++;
        // (every piece of the block wanted: the block itself, stored)
        const whole = all && i === 0 && j === pieces - 1, n = Math.min(e.size, (c0 + j + 1) * CHUNK) - (c0 + i) * CHUNK;
        // (a small file's only block — whole, of a piece or a few — joins a batch too: most of a load of loose files)
        if (batched && n <= BATCH_ITEM_MAX) {
          if (B && !B.fits(n)) sendB();
          // (the entry is marked ahead: its runs all go, a new batch past the budget's count if need be — the loop's head
          // checks the budget before the next entry)
          B ??= this.aheadBatch(L);
          this.fetchPiecesAhead(e, c0 + i, c0 + j, whole, B);
        } else this.fetchPiecesAhead(e, c0 + i, c0 + j, whole);
        i = j;
      }
    }
    sendB();
  }
  /** A batch of learned pieces ahead (see pumpAhead): one request in flight for the learned order's budget. */
  aheadBatch(L0) {
    const at = () => { let L = L0; while (L.moved) L = L.moved; return L; };
    const B = this.batch({ prio: PRIO.ahead, stop: L0.stop, w: { get forLoad() { return at().tracked; } }, reason: 'ahead' });
    L0.inFlight++;
    const send = B.send, all = [];
    B.track = (p) => all.push(p);
    B.send = () => { send(); Promise.allSettled(all).then(() => { const L = at(); L.inFlight--; this.pumpAhead(); }); };
    return B;
  }
  /** Pieces m0..m1 of a learned entry, fetched ahead (see pumpAhead); `whole`: they are the whole block. */
  // (`B`: a batch the pieces join — aheadBatch: counted once in L.inFlight, its bytes per run)
  fetchPiecesAhead(e, m0, m1, whole, B = null) {
    const L0 = this.learned, at = () => { let L = L0; while (L.moved) L = L.moved; return L; }; // (see prefetchList's carry)
    const start = m0 * CHUNK, stop = Math.min(e.size, (m1 + 1) * CHUNK);
    if (!B) L0.inFlight++;
    L0.inBytes = (L0.inBytes ?? 0) + stop - start;
    this.stats.aheadRequests = (this.stats.aheadRequests ?? 0) + 1;
    const got = (d) => {
      if (!(d instanceof Uint8Array) || this.cache.has(`${e.path}#${e.index}`)) return;
      this.stats.aheadBytes = (this.stats.aheadBytes ?? 0) + d.length;
      if (whole) { this.installBlock(e.path, e.index, d, `${e.path}#${e.size}#${e.mtime}#${e.index}`); this.evict(); } else this.addPieces(e.path, m0, m1, d, e);
    };
    if (B) {
      B.track(B.add(e.path, e.size, e.mtime, m0, m1, (d) => { got(d); return true; }).finally(() => { const L = at(); L.inBytes = Math.max(0, (L.inBytes ?? 0) - (stop - start)); }));
      return;
    }
    // (the learned position followed (L.tracked): these are the load's next reads — they may go during it; read when the
    // turn is looked at, not when it was queued: tracking found or lost meanwhile)
    const w = { get forLoad() { return !e.tail && at().tracked; } };
    const done = this.fetchBackground(e.path, start, stop, null, false, false, { prio: PRIO.ahead, stop: L0.stop, w, reason: 'ahead' }).then(got).finally(() => {
      for (let c = m0; c <= m1; c++) if (this.flights.get(`${e.path}#${c}`) === done) this.flights.delete(`${e.path}#${c}`);
      const L = at(); L.inFlight--; L.inBytes = Math.max(0, (L.inBytes ?? 0) - (stop - start));
      this.pumpAhead();
    });
    done.w = w;
    for (let c = m0; c <= m1; c++) this.flights.set(`${e.path}#${c}`, done);
  }
  /**
   * Pieces c0..c1 of a file in one background request (after its turn on the link, priority `prio`), registered as on
   * their way (a parked read of one of them waits for it and makes it go first); they join the pieces here (a block
   * whose pieces are all here is installed whole). Resolves to true when they came, undefined for an answer to skip,
   * false when aborted (a synchronous read of the same bytes: try again later), null when the network failed or
   * `stop()` held. `tag`: { reason (NetLink.bgBy), forLoad (NetLink.mayStart) }.
   */
  // (`tag.archive`: the archive fill's — on an idle link only, given up when the game waits, its pieces kept in memory
  // only until their block is whole, the block into the store only)
  fetchPartBg(path, size, mtime, c0, c1, prio, stop = () => false, learn = false, tag = {}) {
    const w = {};
    const done = this.fetchBackground(path, c0 * CHUNK, Math.min(size, (c1 + 1) * CHUNK), null, false, learn, { prio, stop, w, reason: tag.reason, forLoad: tag.forLoad, idle: !!tag.archive }).then((d) => {
      if (d === ABORTED) return false;
      if (d === null) return null;
      if (!(d instanceof Uint8Array)) return undefined;
      this.stats.partBytes = (this.stats.partBytes ?? 0) + d.length;
      if (tag.archive) { this.archiveInstall = true; try { this.addPieces(path, c0, c1, d, { size, mtime, noKeep: true }); } finally { this.archiveInstall = false; } }
      else this.addPieces(path, c0, c1, d, { size, mtime });
      return true;
    }).finally(() => { for (let c = c0; c <= c1; c++) if (this.flights.get(`${path}#${c}`) === done) this.flights.delete(`${path}#${c}`); });
    done.w = w;
    for (let c = c0; c <= c1; c++) this.flights.set(`${path}#${c}`, done);
    return done;
  }
  // ---------------------------------------------------------------- batched requests

  /**
   * Batched requests are on for `use` — 'pf' the learned order's pass, 'ahead' its read-ahead (docs/slow-network.md
   * "Batched requests"; ?dbg=ORTHROS_BATCH=0: off, =pf or =ahead: that use only).
   */
  batching(use) {
    if (!this.encoded || this.batchOff || !this.batchUrl || typeof fetch !== 'function') return false;
    // (not on a link that has carried BATCH_MAX_BPS: its round trips cost little beside its bytes, and there the batches
    // made things slower — AotR's Create-a-Captain at 3.75 MB/s 61-73 s against 55-56, RotWK 2.02's skirmish 60-82
    // against 46: the round trips gone, the link measured fast sooner and the whole-block passes went sooner, into the
    // loads. Once for the session: without batches the same link measures slower again. ?dbg=ORTHROS_BATCH=all: there too)
    if (globalThis.ORTHROS_BATCH !== 'all' && (this.batchFast ||= (this.net.bw ?? 0) >= BATCH_MAX_BPS)) return false;
    const v = String(globalThis.ORTHROS_BATCH ?? '');
    return v === '' || v === use || (v !== 'pf' && v !== 'ahead' && Number(v) !== 0);
  }
  /**
   * File bytes one batch carries at most: half of what one background request may carry (NetLink.requestBytes), so that
   * two go side by side within the link's bytes rule (one alone leaves the link idle a round trip between two).
   */
  batchBytes() { return Math.max(CHUNK, Math.floor(this.net.requestBytes() / 2 / CHUNK) * CHUNK); }
  /**
   * A batch of background piece runs (docs/slow-network.md "Batched requests"): one turn on the link (`turn`: prio,
   * stop, w, reason, forLoad — fetchBackground's), one POST /gamezb request, the runs' bytes compressed together by the
   * server. `add(path, size, mtime, c0, c1)` registers pieces c0..c1 as on their way (flights: a parked read of one joins
   * the batch and makes it go first) and returns a promise with fetchPartBg's answers (true, undefined to skip, false
   * aborted, null failed) — the pieces added (addPieces) unless the run has its own `onData(bytes)`, which then decides;
   * `send()` starts it. A batch of one run is that run's ordinary request (its transport units). `fits(bytes)`: a run
   * of that many file bytes may join (BATCH_ITEM_MAX each, batchBytes() and BATCH_RUNS together).
   */
  batch(turn) {
    const runs = [], w = turn.w ?? {};
    let bytes = 0;
    const B = {
      runs, w,
      get bytes() { return bytes; },
      fits: (n) => !runs.length || (runs.length < BATCH_RUNS && n <= BATCH_ITEM_MAX && runs[0].end - runs[0].start <= BATCH_ITEM_MAX && bytes + n <= this.batchBytes()),
      add: (path, size, mtime, c0, c1, onData = null) => {
        let resolve; const done = new Promise((res) => { resolve = res; });
        const start = c0 * CHUNK, end = Math.min(size, (c1 + 1) * CHUNK);
        runs.push({ path, size, mtime, c0, c1, start, end, onData, resolve });
        bytes += end - start;
        done.w = w;
        for (let c = c0; c <= c1; c++) this.flights.set(`${path}#${c}`, done);
        // (a run settled: its flights gone, its pieces here or asked again later)
        const out = done.finally(() => { for (let c = c0; c <= c1; c++) if (this.flights.get(`${path}#${c}`) === done) this.flights.delete(`${path}#${c}`); });
        return out;
      },
      send: () => {
        if (!runs.length) return;
        const settle = (r, d) => {
          if (d === ABORTED) return r.resolve(false);
          if (d === null) return r.resolve(null);
          if (!(d instanceof Uint8Array)) return r.resolve(undefined);
          this.stats.partBytes = (this.stats.partBytes ?? 0) + d.length;
          if (r.onData) return r.resolve(r.onData(d) ?? true);
          this.addPieces(r.path, r.c0, r.c1, d, { size: r.size, mtime: r.mtime });
          r.resolve(true);
        };
        const fail = () => { for (const r of runs) r.resolve(null); };
        if (runs.length === 1) {
          const r = runs[0];
          this.fetchBackground(r.path, r.start, r.end, null, false, false, { ...turn, w }).then((d) => settle(r, d), fail);
          return;
        }
        // (each run settled as soon as its bytes are here: the answer is read as it arrives, in the runs' order)
        const total = bytes, go = (ok) => (ok ? this.fetchBatchNow(runs, { ...turn, w }, (i, d) => settle(runs[i], d)) : fail());
        const quiet = this.net.fast() ? 0 : turn.prio[1];
        if (turn.forLoad) w.forLoad = true;
        const started = this.net.tryTurn(quiet, w, total) ? go(true) : this.net.turn(turn.prio[0], quiet, turn.stop, w, total).then(go);
        Promise.resolve(started).catch(fail);
      },
      /**
       * Its turn on the link first (for batchBytes()), then `fill(B)` adds the runs due at that moment and they go: a
       * batch waiting for its turn holds no run — the pieces of a queued batch would be on their way for everyone else
       * (the learned read-ahead skips them, a read joins them) while the batch may not start (a load's silence holds the
       * learned order's pass). Resolves once its runs settled (none: at once, the turn's reservation left to expire).
       */
      sendWhenDue: async (fill) => {
        const quiet = this.net.fast() ? 0 : turn.prio[1];
        if (turn.forLoad) w.forLoad = true;
        const est = this.batchBytes();
        if (!this.net.tryTurn(quiet, w, est) && !(await this.net.turn(turn.prio[0], quiet, turn.stop, w, est))) return;
        const all = fill(B);
        if (!runs.length) return;
        const settle = (r, d) => {
          if (d === ABORTED) return r.resolve(false);
          if (d === null) return r.resolve(null);
          if (!(d instanceof Uint8Array)) return r.resolve(undefined);
          this.stats.partBytes = (this.stats.partBytes ?? 0) + d.length;
          if (r.onData) return r.resolve(r.onData(d) ?? true);
          this.addPieces(r.path, r.c0, r.c1, d, { size: r.size, mtime: r.mtime });
          r.resolve(true);
        };
        try {
          if (runs.length === 1) { const r = runs[0]; settle(r, await this.fetchBackgroundNow(r.path, r.start, r.end, null, false, false, turn.reason ?? 'other')); }
          else await this.fetchBatchNow(runs, { ...turn, w }, (i, d) => settle(runs[i], d));
        } catch { for (const r of runs) r.resolve(null); }
        await Promise.all(all);
      },
    };
    return B;
  }
  /**
   * The runs of a batch in one request, its turn on the link taken (`turn`: the batch's — prio, stop, w, reason,
   * forLoad): `deliver(i, answer)` once per run — its bytes as soon as they arrived (the answer is read as a stream, the
   * runs in order, each framed by its length: a run whose length is not the one asked is never taken), undefined for one
   * to skip, null when the network or the server failed (asked again later). A server without batches (404/405 not about
   * an item) turns them off for this backend; then, or for a run it refused (not found, past the file's end: the file
   * changed since the tree was read), the runs go one request each, each taking its turn on the link.
   */
  async fetchBatchNow(runs, turn, deliver) {
    const reason = turn.reason ?? 'other';
    const total = runs.reduce((n, r) => n + r.end - r.start, 0), stream = total + 4 * runs.length;
    const tok = this.net.begin('bg', total, null, null, reason); tok.keep = true;
    tok.wantBatch = reason === 'announced' || reason === 'predict';
    let wire = 0, ok = false, next = 0, alone = false;
    const rest = (d) => { for (; next < runs.length; next++) deliver(next, d); };
    try {
      const announced = reason === 'announced' || reason === 'predict'; // (the server's `w=1`: not learned — see unlearned)
      if (announced) { const d0 = deliver; deliver = (i, d) => { if (d instanceof Uint8Array) { const r = runs[i]; this.markUnlearned(r.path, Math.floor(r.start / CHUNK), Math.floor((r.end - 1) / CHUNK)); } d0(i, d); }; }
      if (this.offline) throw new Error('offline copy: no request');
      const res = await fetch(`${this.batchUrl}?${announced ? 'w=1' : 'p=1'}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(runs.map((r) => [r.path, r.start, r.end])) });
      this.net.firstByte(tok);
      if (res.status === 404 || res.status === 405 || res.status === 400 || res.status === 413 || res.status === 416) {
        // (not a batch server — off for this backend —, or a run it does not know or refused: each run alone, after
        // this request left the link; a file gone or changed then that run's answer only)
        const why = await res.text().catch(() => '');
        if ((res.status === 404 || res.status === 405) && !/^batch item/.test(why)) this.batchOff = true;
        this.stats.batchFallbacks = (this.stats.batchFallbacks ?? 0) + 1;
        if (tok.wantBatch) return rest(null); // (asked again one by one within their own window: runWants)
        alone = true;
        return;
      }
      // (a server error, a refusal — 5xx, 403 —: nothing learned about the runs, asked again later)
      if (res.status !== 200) return rest(null);
      wire = wireOf(0, res.headers?.get?.('x-orthros-wire-length') ?? res.headers?.get?.('content-length'));
      const data = new Uint8Array(stream);
      let got = 0, at = 0;
      // (the runs whose frame is all here: delivered — copies, the batch's buffer not held by its pieces —, each only
      // when its length is the one asked; a frame that is not stops the stream: nothing after it can be trusted)
      let bad = false;
      const flush = () => {
        while (next < runs.length && at + 4 <= got) {
          const n = runs[next].end - runs[next].start;
          const len = (data[at] | (data[at + 1] << 8) | (data[at + 2] << 16) | (data[at + 3] << 24)) >>> 0;
          if (len !== n) { bad = true; return; }
          if (at + 4 + n > got) return;
          deliver(next++, data.slice(at + 4, at + 4 + n)); at += 4 + n;
        }
      };
      const reader = res.body?.getReader?.();
      if (reader) {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (got + value.length > stream) { reader.cancel().catch(() => {}); return rest(null); }
          data.set(value, got); got += value.length; flush();
          if (bad) { reader.cancel().catch(() => {}); break; }
        }
      } else { const d = new Uint8Array(await res.arrayBuffer()); if (d.length > stream) return rest(null); data.set(d); got = d.length; flush(); }
      if (bad || got !== stream) { this.stats.batchBad = (this.stats.batchBad ?? 0) + (bad ? 1 : 0); return rest(null); }
      if (!wire) wire = stream;
      ok = true;
      this.stats.batches = (this.stats.batches ?? 0) + 1; this.stats.batchRuns = (this.stats.batchRuns ?? 0) + runs.length;
      this.stats.batchRaw = (this.stats.batchRaw ?? 0) + total; this.stats.batchWire = (this.stats.batchWire ?? 0) + wire;
    } catch { rest(null); } finally {
      this.net.end(tok, wire, total, ok);
      if (alone) {
        // (in the batch's own turn — asking the link again from inside it waited for that turn: a session without batches
        // on the server, or a proxy refusing them, never got its bytes)
        await Promise.all(runs.map((r, i) => this.fetchBackgroundNow(r.path, r.start, r.end, null, false, false, reason).then((d) => deliver(i, d), () => deliver(i, null))));
        next = runs.length;
      }
    }
  }
  // ---------------------------------------------------------------- announced reads

  /**
   * Announced reads (docs/slow-network.md "Announced reads"): an engine says which ranges its next reads take, then
   * waits for them — a load's files fetched in parallel (WANT_REQUESTS unit requests in flight, in the list's order)
   * instead of one round trip each as the engine reads them. `list`: [[path, start, end]] (end exclusive, -1: the end of
   * the file — clamped to it). Each range's missing bytes go as transport units (unitOf: the whole block when the range
   * covers all of a block none of which is here, else its 64 KiB pieces), registered as on their way (a parked read of
   * them joins the request — and makes it go first — rather than ask again), kept like any background bytes (memory,
   * the store); what is here or on its way already (the learned pieces ahead, a block read ahead, the fill's block) is
   * not asked again. The requests are `forLoad` (they pass a load's silence, NetLink.mayStart) and urgent — the engine
   * waits for them next, as for a parked read: the window bounds them, not the background's count —; the server is told
   * they are announced (`w=1`: not learned as reads, queued between the game's reads and the background's). While any
   * of them is missing the game counts as waiting (NetLink.wait) and nothing is read ahead from the learned order
   * (pumpAhead); `opts.wait` false: neither — an engine that waits through its own reads, its list holding files read
   * late in the load too (GoldSrc's map loads): the learned order's next entries go meanwhile when it follows the load
   * (still a load under way, loadUnderWay). Returns one promise per entry: true once all its bytes are here, false when one of its units failed (the
   * engine's read then asks itself, and says what failed). `opts.label`: what the load is for (kept in stats.wantLabel).
   * `opts.prio` 'place': a list the page predicts (the place a saved game will load, fetched while the player sits in
   * the menu — docs/openmw-history.md "Anticipated places"), not one the engine waits for: the same units, deduplicated the same
   * way, but each a background turn of PRIO.place (after the game's reads, the load's, the launch set; never urgent nor
   * forLoad: a load's silence holds it), PLACE_REQUESTS at once and only while no announced unit waits for its
   * request, a flight on its way joined without promoting it, no wait of the link's, the learned read-ahead not paused,
   * asked as background (`p=1`: not learned); a parked read — or an announced list — of one of its units promotes it as
   * any. Counted as `place` (NetLink.bgBy, stats.place*).
   */
  wantList(list, opts = {}) {
    const place = opts.prio === 'place', loose = !place && opts.wait === false;
    if (opts.label) this.stats[place ? 'placeLabel' : 'wantLabel'] = String(opts.label).slice(0, 80);
    // (the queues pumped once the whole list is queued: a unit started as each is queued would empty the announced queue
    // between two — a predicted place's units then starting in its idle turn, the list's own among them)
    this.wantHeld = (this.wantHeld ?? 0) + 1;
    let ranges;
    try {
      ranges = list.map(([p, start, end]) => {
        const r = this.lookup(p);
        if (!r?.file) return false;
        const size = r.file.size, stop = end < 0 ? size : Math.min(size, end);
        this.stats[place ? 'placeEntries' : 'wantEntries'] = (this.stats[place ? 'placeEntries' : 'wantEntries'] ?? 0) + 1;
        return this.wantRange(r.path, size, r.file.mtime ?? 0, Math.max(0, start), stop, false, place, loose);
      });
    } finally { this.wantHeld--; }
    this.pumpWant();
    const missing = ranges.filter((x) => typeof x !== 'boolean');
    this.stats[place ? 'placeHere' : 'wantHere'] = (this.stats[place ? 'placeHere' : 'wantHere'] ?? 0) + ranges.length - missing.length;
    if (missing.length && !place) {
      // (one wait of the link's for the whole list, while any of it is missing: the rest of the background keeps quiet;
      // the learned pieces ahead too — pumpAhead —; neither for a list the engine waits for through its reads (wait false))
      const hold = opts.wait !== false, tok = hold ? this.net.wait() : null;
      if (hold) this.wantLists++; else this.wantLoose++;
      Promise.allSettled(missing).then(() => { if (tok !== null) this.net.waitEnd(tok); if (hold) this.wantLists--; else this.wantLoose--; this.pumpAhead(); });
    }
    return ranges.map((x) => (typeof x === 'boolean' ? Promise.resolve(x) : x));
  }
  /**
   * Predicted opens (src/vfs/open-predict.js): [start, end) of `path` (as listed), a file the game is about to open,
   * fetched as an announced range the engine waits for through its own reads (wantList `wait` false: the same units,
   * window and deduplication, urgent once started — a load's own next reads), counted as `predict` (NetLink.bgBy,
   * stats.predict*), not learned as reads (the server's `w=1`: a guess is not a read) — the game's reads of it are, by
   * the page's read log (a session restored from a snapshot too: unlearned).
   * True when here already (nothing asked), else the promise of wantRange.
   */
  predict(path, start, end) {
    const r = this.lookup(path);
    if (!r?.file || typeof fetch !== 'function') return true;
    const size = r.file.size, stop = Math.min(size, end);
    this.predicting = true;
    let p;
    try { p = this.wantRange(r.path, size, r.file.mtime ?? 0, Math.max(0, start), stop, false, false, true); } finally { this.predicting = false; }
    if (p !== true) this.stats.predictRanges = (this.stats.predictRanges ?? 0) + 1;
    return p;
  }
  /**
   * [start, end) of a file (`path` as listed) here: true when it is (no promise: nothing to wait for); else a promise of
   * true once its missing units came (false: one failed). A unit on its way already is joined, and goes first
   * (NetLink.promote, as for a parked read; `joined`: this range joined one already — its missing bytes are asked now,
   * not joined again; `place`: a predicted place's — see wantList —, a flight joined as it is, not promoted).
   */
  wantRange(path, size, mtime, start, end, joined, place = false, loose = false) {
    if (!(end > start)) return true;
    const waits = [], P = BLOCK / CHUNK;
    for (let bi = Math.floor(start / BLOCK); bi * BLOCK < end; bi++) {
      if (this.peekBlockHere(path, size, mtime, bi)) continue;
      const b0 = bi * BLOCK, b1 = Math.min(size, b0 + BLOCK), a = Math.max(start, b0), b = Math.min(end, b1);
      // (the whole block on its way: read ahead of a sequential reader, or the fill's)
      const bf = this.blockFlights.get(`${path}#${bi}`) ?? (this.bgCur?.key === `${path}#${bi}` ? this.bgCur.done : null);
      // (joined, and promoted as a parked read's (NetLink.promote): one still waiting for its turn would else stay queued
      // behind the very silence this list's wait makes — a background flight that is not forLoad — until the engine's
      // timeout)
      if (bf && !joined) { if (!place) this.net.promote(bf.w); bf.joined = true; waits.push(Promise.resolve(bf).then(() => this.wantRange(path, size, mtime, a, b, true, place, loose), () => this.wantRange(path, size, mtime, a, b, true, place, loose))); continue; }
      const c0 = Math.floor(a / CHUNK), c1 = Math.floor((b - 1) / CHUNK), first = bi * P, n = Math.ceil((b1 - b0) / CHUNK);
      const missing = [];
      for (let c = c0; c <= c1; c++) {
        if (this.pieceHere(path, size, mtime, c)) continue;
        const f = this.flights.get(`${path}#${c}`);
        // (a predicted place's unit still queued, now announced: an announced unit — moved to the announced queue in this
        // list's order, under its window (pumpWant) —, not promoted: promoted, every one of a place's queued units would
        // start at once past the window and the link's rules; only a parked read's goes past them)
        // (one started already, waiting for its turn on the link: a load's own from now — PLACE_REQUESTS of them at most)
        if (f && !joined && !place && f.job?.queued && f.job.place) this.adoptPlaceUnit(f.job);
        else if (f && !joined && !place && f.job?.place) this.net.forLoad(f.w, PRIO.announced);
        else if (f && !joined && !place) this.net.promote(f.w);
        if (f && !joined) { const again = () => this.wantRange(path, size, mtime, Math.max(a, c * CHUNK), Math.min(b, (c + 1) * CHUNK), true, place, loose); waits.push(f.then(again, again)); continue; }
        missing.push(c);
      }
      // (the range covers the whole block, none of it here nor on its way: the block, one unit)
      if (missing.length === n && n > 1) { waits.push(this.wantUnit(path, size, mtime, first, first + n - 1, true, place, loose)); continue; }
      for (const c of missing) waits.push(this.wantUnit(path, size, mtime, c, c, n === 1, place, loose));
    }
    if (!waits.length) return true;
    return Promise.all(waits).then((oks) => oks.every(Boolean));
  }
  /**
   * Pieces c0..c1 of a file (a unit: one piece, or `whole`, its whole block) queued for an announced request: registered
   * as on their way at once (flights: a parked read of them waits for it — and promotes it, NetLink.promote: it goes
   * before the queue); resolves to true once they are here, false when their request failed. `place`: a predicted
   * place's unit (wantList), queued apart (placeQ), not urgent nor forLoad until promoted.
   */
  wantUnit(path, size, mtime, c0, c1, whole, place = false, loose = false) {
    const self = this;
    // (the turn's mark: urgent once a parked read waits for it — the queue starts it first, past the window)
    const w = { forLoad: !place, u: false, get urgent() { return this.u; }, set urgent(v) { this.u = !!v; if (v && job.queued) { self.urgentQueued = true; self.pumpWant(); } } };
    const job = { path, size, mtime, c0, c1, whole, w, place, loose, predict: !!this.predicting, queued: true, resolve: null };
    const done = new Promise((res) => { job.resolve = res; });
    done.w = w; done.job = job; job.done = done;
    for (let c = c0; c <= c1; c++) this.flights.set(`${path}#${c}`, done);
    (place ? this.placeQ : this.wantQ).push(job);
    this.stats[place ? 'placeUnits' : 'wantUnits'] = (this.stats[place ? 'placeUnits' : 'wantUnits'] ?? 0) + 1;
    this.pumpWant();
    return done;
  }
  /**
   * A predicted place's unit still queued (placeQ) that an announced list names: an announced unit from now (forLoad,
   * PRIO.announced, the wantQ's window — WANT_REQUESTS, WANT_REQUESTS_THIN on a thin link —, after the list's units
   * queued before it), counted as announced.
   */
  adoptPlaceUnit(job) {
    const i = this.placeQ.indexOf(job);
    if (i < 0) return;
    this.placeQ.splice(i, 1);
    job.place = false; job.w.forLoad = true;
    this.wantQ.push(job);
    this.stats.placeAdopted = (this.stats.placeAdopted ?? 0) + 1;
    this.pumpWant();
  }
  /**
   * The announced units' requests started up to the window (WANT_REQUESTS), those a parked read waits for first and past
   * it; then a predicted place's, up to theirs (PLACE_REQUESTS), once no announced unit waits for its request.
   */
  pumpWant() {
    if (this.wantHeld) return; // (a list being queued: wantList pumps once it is)
    // (looked for only once one was marked: the queues hold hundreds of units while a load's opens are predicted)
    if (this.urgentQueued) {
      this.urgentQueued = false;
      for (const q of [this.wantQ, this.placeQ]) for (let i = 0; i < q.length; i++) if (q[i].w.u) { const [job] = q.splice(i--, 1); this.runWant(job); }
    }
    const max = this.net.thin() ? WANT_REQUESTS_THIN : WANT_REQUESTS, looseMax = this.net.h1() ? Math.min(max, WANT_REQUESTS_H1_LOOSE) : max;
    // (a unit of a list the engine waits for through its reads stays queued while its own window is full — the next
    // lists' units go past it)
    for (let i = 0; this.wantInFlight < max && i < this.wantQ.length; i++) {
      if (this.wantQ[i].loose && this.wantLooseInFlight >= looseMax) continue;
      // (a small unit: left queued for flushWant; a parked read meanwhile starts it at once, alone — urgentQueued above)
      if (this.gathers(this.wantQ[i])) { this.wantTimer ??= setTimeout(() => this.flushWant(), WANT_GATHER_MS); continue; }
      const [job] = this.wantQ.splice(i--, 1); this.runWant(job);
    }
    if (this.wantQ.length) return;
    const pmax = this.net.thin() ? PLACE_REQUESTS_THIN : PLACE_REQUESTS;
    while (this.placeInFlight < pmax && this.placeQ.length) this.runWant(this.placeQ.shift());
  }
  /** A queued announced unit that waits to share its request (batched, see batch): small, not waited for, the link not thin. */
  gathers(job) {
    if (job.w.u || job.alone || job.place || Math.min(job.size, (job.c1 + 1) * CHUNK) - job.c0 * CHUNK > BATCH_ITEM_MAX) return false;
    if (!this.encoded || this.batchOff || !this.batchUrl || this.net.thin()) return false;
    const v = String(globalThis.ORTHROS_BATCH ?? '');
    return v === '' || v === 'want' || (v !== 'pf' && v !== 'ahead' && Number(v) !== 0);
  }
  /**
   * The units gathered since the first of them was queued, as batched requests in the queue's order (each one request of
   * the window): a game that opens thousands of small files makes one fetch() for those of a moment, not one each, on
   * its own thread. A batch of one is that unit's ordinary request.
   */
  flushWant() {
    this.wantTimer = null;
    const max = this.net.thin() ? WANT_REQUESTS_THIN : WANT_REQUESTS, looseMax = this.net.h1() ? Math.min(max, WANT_REQUESTS_H1_LOOSE) : max;
    const groups = new Map(); // (a list's units and predicted ones: apart, counted apart) kind -> jobs
    for (let i = 0; i < this.wantQ.length; i++) {
      const job = this.wantQ[i];
      if (!this.gathers(job)) continue;
      // (here already — a read of the game's brought them meanwhile —: settled without a request)
      let here = true; for (let c = job.c0; c <= job.c1 && here; c++) here = this.pieceHere(job.path, job.size, job.mtime, c);
      if (here) { this.wantQ.splice(i--, 1); this.runWant(job); continue; }
      const kind = `${job.loose ? 1 : 0}${job.predict ? 1 : 0}`;
      let g = groups.get(kind);
      const n = Math.min(job.size, (job.c1 + 1) * CHUNK) - job.c0 * CHUNK;
      if (g && (g.jobs.length >= BATCH_RUNS || g.bytes + n > this.batchBytes())) { this.runWants(g.jobs); g = null; groups.delete(kind); }
      if (!g) {
        if (this.wantInFlight + groups.size >= max || (job.loose && this.wantLooseInFlight + [...groups.values()].filter((x) => x.jobs[0].loose).length >= looseMax)) continue;
        groups.set(kind, g = { jobs: [], bytes: 0 });
      }
      this.wantQ.splice(i--, 1); g.jobs.push(job); g.bytes += n;
    }
    for (const g of groups.values()) this.runWants(g.jobs);
    this.pumpWant();
  }
  /** Gathered units in one batched request; those it did not bring go back to the queue, each to go alone (runWant: its retries). */
  runWants(jobs) {
    if (jobs.length === 1) { this.runWant(jobs[0]); return; }
    const w = { forLoad: true, urgent: true }, predict = jobs[0].predict, loose = jobs[0].loose;
    const B = this.batch({ prio: PRIO.announced, w, reason: predict ? 'predict' : 'announced', forLoad: true });
    this.wantInFlight++; if (loose) this.wantLooseInFlight++;
    const all = jobs.map((job) => {
      const { path, size, mtime, c0, c1, whole } = job, P = BLOCK / CHUNK;
      job.queued = false;
      // (the batch's flights replace the unit's: a read of these pieces joins them; a promotion has nothing left to do)
      return B.add(path, size, mtime, c0, c1, (d) => {
        const bi = Math.floor(c0 / P);
        if (whole && c0 % P === 0) { if (!this.cache.has(`${path}#${bi}`)) { this.installBlock(path, bi, d, `${path}#${size}#${mtime}#${bi}`); this.evict(); } }
        else this.addPieces(path, c0, c1, d, { size, mtime });
        const sk = predict ? 'predictBytes' : 'wantBytes';
        this.stats[sk] = (this.stats[sk] ?? 0) + d.length;
        return true;
      }).then((ok) => ok === true, () => false);
    });
    B.send();
    const back = [];
    jobs.forEach((job, i) => all[i].then((ok) => { if (ok) job.resolve(true); else back.push(job); }));
    Promise.all(all).then(() => {
      this.wantInFlight--; if (loose) this.wantLooseInFlight--;
      // (those it did not bring: at the head of the queue again, on their way again, each to go alone within the window —
      // all at once, a server that refuses batches or is down for a moment got hundreds of requests)
      for (const job of back) {
        job.alone = job.queued = true;
        for (let c = job.c0; c <= job.c1; c++) { const k = `${job.path}#${c}`; if (!this.flights.has(k)) this.flights.set(k, job.done); }
      }
      this.wantQ.unshift(...back);
      this.pumpWant();
    });
  }
  /** An announced (or a predicted place's) unit's request (retried on a network failure): its pieces here, true; or false. */
  async runWant(job) {
    const { path, size, mtime, c0, c1, whole, w, place, loose, predict } = job;
    job.queued = false;
    if (place) this.placeInFlight++; else this.wantInFlight++;
    if (loose) this.wantLooseInFlight++;
    if (!place) w.u = true; // (the engine waits for it next: urgent, as a parked read's turn)
    const P = BLOCK / CHUNK;
    const here = () => { for (let c = c0; c <= c1; c++) if (!this.peekBlockHere(path, size, mtime, Math.floor(c / P)) && !this.pieceHere(path, size, mtime, c)) return false; return true; };
    let ok = false;
    try {
      for (let attempt = 0; ; attempt++) {
        if (here()) { ok = true; break; }
        const d = typeof fetch === 'function' ? await this.fetchBackground(path, c0 * CHUNK, Math.min(size, (c1 + 1) * CHUNK), null, false, false, place ? { prio: PRIO.place, w, reason: 'place' } : { prio: PRIO.announced, w, reason: predict ? 'predict' : 'announced', forLoad: true }) : undefined;
        if (d instanceof Uint8Array) {
          const bi = Math.floor(c0 / P);
          if (whole && c0 % P === 0) { if (!this.cache.has(`${path}#${bi}`)) { this.installBlock(path, bi, d, `${path}#${size}#${mtime}#${bi}`); this.evict(); } }
          else this.addPieces(path, c0, c1, d, { size, mtime });
          const sk = place ? 'placeBytes' : predict ? 'predictBytes' : 'wantBytes';
          this.stats[sk] = (this.stats[sk] ?? 0) + d.length;
          ok = true; break;
        }
        // (aborted by a read of the same bytes: that read brought them; an answer refused, or the network still down: failed)
        if (here()) { ok = true; break; }
        if (d === undefined || attempt >= WANT_RETRIES) break;
        await new Promise((res) => setTimeout(res, this.retryWaits[attempt] ?? 1000));
      }
    } catch { ok = false; } finally {
      for (let c = c0; c <= c1; c++) if (this.flights.get(`${path}#${c}`)?.w === w) this.flights.delete(`${path}#${c}`);
      if (place) this.placeInFlight--; else this.wantInFlight--;
      if (loose) this.wantLooseInFlight--;
      if (!ok) this.stats[place ? 'placeFailed' : 'wantFailed'] = (this.stats[place ? 'placeFailed' : 'wantFailed'] ?? 0) + 1;
      job.resolve(ok);
      this.pumpWant();
    }
    return ok;
  }
  /**
   * The game opened `path` in this session and holds no handle on it now: what earlier sessions read further in it is
   * not fetched ahead (a movie skipped, a file parsed then closed) until the game opens it again. Nor, on a link that is
   * not fast, a file the game reads as a stream (a movie, music): its next bytes come ahead of its reader (readAhead),
   * and not at all once the game stops reading it — earlier sessions that played a movie through read all of it, this
   * one may skip it.
   */
  doneWith(path) { return this.opened.get(path) === 0 || (this.streams.has(path) && !this.net.fast()); }
  /** `path` is a media file (the tree's `media`, by format: src/vfs/game-tree.js isMediaFile — a movie, music). */
  isMedia(path) { return !!this.lookup(path)?.file?.media; }
  /**
   * Blocks of `path` may be fetched on a guess (the blocks near a missed one, the next ones of a read): not for a media
   * file the game is not streaming now — a movie skipped, a track probed — its bytes come when it is read (readAhead
   * while it is streamed), or with the offline copy, last.
   */
  speculate(path) { return this.streams.has(path) || !this.isMedia(path); }
  /** A handle of the game on `path` closed: when it was the last one, the background requests for the file go away. */
  noteClose(path) {
    const n = (this.opened.get(path) ?? 1) - 1;
    this.opened.set(path, Math.max(0, n));
    if (n <= 0 && !this.net.fast()) this.net.abortOverlap(this.base + path, 0, Infinity);
  }
  /** piece c is here or stored (not read back) */
  /** a learned entry's piece `c` (or its whole block) is in the persistent store */
  keptInStore(e, c) { return !!this.store && (this.store.map.has(`${e.path}#${e.size}#${e.mtime}#${e.index}`) || this.store.map.has(this.pieceKey(e.path, e.size, e.mtime, c))); }
  pieceHere(path, size, mtime, c) { return this.chunks.has(`${path}#${c}`) || !!this.store?.map.has(this.pieceKey(path, size, mtime, c)); }
  /**
   * The next run of pieces of block `index` to fetch in the background: missing, not on their way, among `mask` (bit i:
   * piece i of the block; 0: all), at most requestBytes() — [c0, c1], or null when none.
   */
  // (`pieces`: never the whole block as one request — the archive fill's, small enough to give up when the game waits)
  missingRun(path, size, mtime, index, mask = 0, whole = false, pieces = false) {
    const P = BLOCK / CHUNK, c0 = index * P, n = Math.ceil((Math.min(size, (index + 1) * BLOCK) - index * BLOCK) / CHUNK);
    const most = Math.max(1, this.net.requestBytes() / CHUNK);
    const need = (i) => (!mask || ((mask >>> i) & 1) === 1) && !this.flights.has(`${path}#${c0 + i}`) && !this.pieceHere(path, size, mtime, c0 + i);
    // (the whole block wanted, none of it here: the block itself, its unit, when the link carries it soon enough — or
    // `whole`: nothing of the game's own waits on the link, see prefetch's learnedOnly)
    if (n > most && !pieces && (whole || this.wholeBlockFits())) { let all = true; for (let i = 0; i < n && all; i++) all = need(i); if (all) return [c0, c0 + n - 1]; }
    for (let i = 0; i < n; i++) {
      if (!need(i)) continue;
      let j = i; while (j + 1 < n && need(j + 1) && j + 1 - i < most) j++;
      return [c0 + i, c0 + j];
    }
    return null;
  }
  /**
   * The game read from the network within the last `ms`, waits for an asynchronous read, or a sequential reader's next
   * blocks are on their way: background downloads wait.
   */
  gameBusy(ms) {
    if (!this.link) return this.ownBusy(ms);
    for (const b of this.link) if (b.ownBusy(ms)) return true;
    return false;
  }
  ownBusy(ms) { return this.fgPending > 0 || this.readAheadPending > 0 || performance.now() - (this.lastSyncFetchAt ?? -1e9) < ms; }
  /**
   * A load is under way, whatever the link: the game blocked on reads (NetLink.loading) or waiting for an announced list
   * (wantList) of this backend or one sharing its link — the upgrades of light copies wait for its end, on a fast link
   * too (a big load read light first, its files after it: GameData.bigBatch).
   */
  loadUnderWay() {
    if (this.net.loading()) return true;
    for (const b of this.link ?? [this]) if (b.wantLists > 0 || b.wantLoose > 0) return true;
    return false;
  }
  /** The game has read nothing for `ms` (from the network or not), through this backend nor those sharing its link. */
  gameQuiet(ms) {
    const now = performance.now();
    for (const b of this.link ?? [this]) if (b.fgPending > 0 || now - (b.lastReadAt ?? -1e9) < ms) return false;
    return true;
  }

  /**
   * A sequential reader of `path` (a file read whole) is at `end`: when fewer than READ_AHEAD_LOW bytes past it are here
   * (memory cache, store) or on their way, the next blocks up to READ_AHEAD_HIGH past it are fetched asynchronously
   * (consecutive missing blocks in one request). Not aborted by the game's other reads (they are its next reads); a
   * parked read of a block on its way waits for it (fetchAhead). A synchronous read of such a block fetches it again
   * (the worker cannot receive the asynchronous answer while it blocks): the bytes are the same either way.
   */
  // (`run`: the bytes its reader read in sequence so far, its first read included — `end` itself: from the file's start;
  // see readAheadParts)
  readAhead(path, size, mtime, end, rate = 0, reads = STREAM_READS, run = 0) {
    if (typeof fetch !== 'function' || end >= size) return;
    if (!this.net.fast()) { this.readAheadParts(path, size, mtime, end, rate, reads, run); return; }
    const have = (bi) => this.cache.has(`${path}#${bi}`) || this.blockFlights.has(`${path}#${bi}`) || !!this.store?.map.has(`${path}#${size}#${mtime}#${bi}`);
    let covered = end;
    while (covered < size && covered - end < READ_AHEAD_LOW && have(Math.floor(covered / BLOCK))) covered = (Math.floor(covered / BLOCK) + 1) * BLOCK;
    if (covered >= size || covered - end >= READ_AHEAD_LOW) return;
    const last = Math.min(Math.ceil(size / BLOCK), Math.ceil((end + READ_AHEAD_HIGH) / BLOCK)); // (exclusive)
    for (let b = Math.floor(covered / BLOCK); b < last; b++) {
      if (have(b)) continue;
      let e = b; while (e + 1 < last && !have(e + 1)) e++;
      this.fetchBlocksAhead(path, size, mtime, b, e);
      b = e;
    }
  }
  /**
   * readAhead on a link that is not fast: the pieces past the reader, up to what the link carries in READ_AHEAD_SECONDS
   * (at least 128 KiB, at most READ_AHEAD_HIGH), in background requests of the link's size at the read-ahead's priority
   * (the first of the background downloads: the reader comes for them next) — a stream (music, a movie) read while the
   * game plays finds its next bytes here instead of stopping the game a round trip and a transfer at a time. A file the
   * game loads goes on during a load (forLoad: its next reads); a media file gets MEDIA_AHEAD_SECONDS of its reader's
   * `rate` (bytes/s) only, and waits for a load to end. During a load, a reader of fewer than STREAM_READS reads in
   * sequence (`reads`: an archive's entry read in a few pieces, the bytes past it other entries the load may not read)
   * gets one request ahead of it, not two.
   *
   * A file read whole (not media, `reads` of STREAM_READS at least in sequence, its run past STREAM_BYTES from the file's
   * start or past WHOLE_RUN from anywhere: an engine reading its master file from start to end — a run of an archive's
   * adjacent entries rarely starts at offset 0 or lasts 4 MiB) takes whole blocks past its reader on any link — each
   * block one request, the server's block unit (precompressed at brotli 11 over 1 MiB: ~10 % fewer bytes than its
   * sixteen piece units, ~25 % fewer than pieces compressed on the fly). The blocks are counted from the first one past
   * the reader's (`end` on a block boundary: that block is the reader's own — the data worker's reads end where the
   * bytes here end): the reader's and WHOLE_AHEAD_BLOCKS more, one during a load. Only one of them waits for its turn at
   * a time (a 1 MiB request starts on a link that is not fast only when the link is free: NetLink.mayStart — a second
   * one queued would hold every later background request behind it, kick()'s strict priority), and a queued one is
   * dropped once its reader moved away (`reader`: a read elsewhere, in this file or another), so an archive's run that
   * ends leaves at most the block already on the link — kept (abortOverlap only): an abort throws its bytes away. The
   * rest of the block its reader is inside goes by pieces as before, and so does a block with a piece here or on its way
   * (its missing pieces); a block on its way whole (fetchBlocksAhead, the block fill) is counted, not asked again.
   * During a load this wins over requestBytes()'s two round trips: those keep a parked read of another file from waiting
   * behind a block it does not need, but this reader needs that block next, and the load's other reads queue behind
   * one block at most. Residual cost: the server learns these blocks as the game's reads (`a=1`) — the unread rest of a
   * block whose reader stopped inside it is learned too.
   */
  readAheadParts(path, size, mtime, end, rate = 0, reads = STREAM_READS, run = 0) {
    let want = Math.min(READ_AHEAD_HIGH, Math.max(128 << 10, Math.floor(this.net.secondsFor(1) > 0 ? READ_AHEAD_SECONDS / this.net.secondsFor(1) : READ_AHEAD_HIGH)));
    // (a media file: what its reader consumes in MEDIA_AHEAD_SECONDS — and not as part of a load: forLoad below)
    const media = this.isMedia(path), P = BLOCK / CHUNK;
    if (media) want = Math.min(want, Math.max(MEDIA_AHEAD_MIN, Math.floor(rate * MEDIA_AHEAD_SECONDS)));
    const whole = !media && reads >= STREAM_READS && (run >= STREAM_BYTES && run >= end || run >= WHOLE_RUN);
    const blocks = this.net.silenced() ? 1 : WHOLE_AHEAD_BLOCKS;
    let stop = Math.min(size, end + want);
    if (whole) stop = Math.min(size, Math.max(stop, (Math.floor(end / BLOCK) + 1 + blocks) * BLOCK));
    const last = Math.floor((stop - 1) / CHUNK), most = Math.max(1, this.net.requestBytes() / CHUNK);
    let inFlight = 0, queued = false;
    // (a file read whole: its requests counted once each — a block on its way is one request, not sixteen —, the
    // reader's block and the blocks past it)
    const ahead = whole ? 1 + blocks : !media && reads < STREAM_READS && this.net.silenced() ? 1 : 2, seen = new Set();
    /** block `bi` on its way whole outside the piece flights: the read-ahead's or a missed block's, the block fill's */
    const blockOnWay = (bi) => this.blockFlights.get(`${path}#${bi}`) ?? (this.bgCur?.key === `${path}#${bi}` ? this.bgCur.done ?? this.bgCur : null);
    /** every piece of block `bi` missing: none here, none on its way */
    const none = (bi) => { for (let k = bi * P, e = Math.min(Math.ceil(size / CHUNK), (bi + 1) * P); k < e; k++) if (this.flights.has(`${path}#${k}`) || this.pieceHere(path, size, mtime, k)) return false; return true; };
    for (let c = Math.floor(end / CHUNK); c <= last; c++) {
      const bi = Math.floor(c * CHUNK / BLOCK), piece = this.flights.get(`${path}#${c}`), f = piece ?? blockOnWay(bi);
      if (f) {
        // (a whole block — this read-ahead's, or on its way outside the piece flights — still waiting for its turn)
        if (!whole || !seen.has(f)) { inFlight++; seen.add(f); if ((f.whole || !piece) && f.w && this.net.waiters.includes(f.w)) queued = true; }
        if (!piece) c = (bi + 1) * P - 1; // (a block on its way whole: none of its pieces asked)
        continue;
      }
      if (this.peekBlockHere(path, size, mtime, bi) || this.pieceHere(path, size, mtime, c)) continue;
      if (inFlight >= ahead) return; // (two requests on their way past the reader at most, one during a load: the link stays the game's)
      // (from a block's start, the whole block in one request — its unit — when the link carries it soon enough, or for a
      // file read whole a block starting at its reader or past it, nothing of that block here or on its way)
      const big = c % P === 0 && !this.wholeBlockFits() && whole && c * CHUNK >= end && none(bi);
      if (big && queued) return; // (one whole block waiting for its turn at a time: see above)
      const n = c % P === 0 && (this.wholeBlockFits() || big) ? P : most;
      let j = c; while (j + 1 <= last && j + 1 - c < n && Math.floor((j + 1) * CHUNK / BLOCK) === bi && !this.flights.has(`${path}#${j + 1}`) && !this.pieceHere(path, size, mtime, j + 1)) j++;
      this.stats.readAheads = (this.stats.readAheads ?? 0) + 1;
      // (a whole block of a file read whole: dropped while it waits for its turn once its reader moved away — a read
      // elsewhere, or past this block — see `reader`; any other read-ahead but a media stream's too, once its reader
      // moved away, unless a read waits for it — a read-ahead queued behind a thin link's other requests went out long
      // after its reader left: a boot's, behind the boot's own reads, took the link 18 s in the middle of the next load
      // at 85 KB/s, its announced wait timing out — OpenMW, 2026-10-30, docs/openmw-history.md; nor a stream's read from inside
      // an archive, `streams` while it lasts — a read elsewhere in the file ends it —: two streams read in turn, music
      // and ambience from two archives, would else drop each other's on every read and play from synchronous reads)
      let halt = () => false, prw = null;
      const r = this.reader, runs = r.runs;
      if (big) {
        this.stats.wholeAheads = (this.stats.wholeAheads ?? 0) + 1;
        halt = () => r.path !== path || r.runs !== runs || r.end >= (bi + 1) * BLOCK;
      } else if (!media) {
        let dropped = false; // (counted once, however often the link asks)
        halt = () => {
          if (dropped) return true;
          if (prw?.urgent || this.streams.has(path) || (r.path === path && r.runs === runs)) return false;
          this.stats.aheadsDropped = (this.stats.aheadsDropped ?? 0) + 1;
          return (dropped = true);
        };
      }
      const pr = this.fetchPartBg(path, size, mtime, c, j, PRIO.readAhead, halt, true, { reason: media ? 'mediaAhead' : 'readAhead', forLoad: !media });
      prw = pr.w;
      // (a measuring harness's trace: the request, its reader — where it stood, how far it read in sequence —, whether whole)
      this.traceAhead?.({ k: 'ahead', f: path, off: c * CHUNK, len: (j + 1 - c) * CHUNK, end, run, reads, whole: big ? 1 : 0 });
      if (big) { pr.whole = true; if (pr.w && this.net.waiters.includes(pr.w)) queued = true; }
      inFlight++; c = j;
    }
  }
  /**
   * A whole block may go as one background request though it is more than backgroundBytes() (see WHOLE_BLOCK_SECONDS):
   * a measured link, not thin, that carries it in WHOLE_BLOCK_SECONDS at most, the game not loading.
   */
  // (not during a load — NetLink.silenced —: a parked read would wait for the whole block on its way)
  wholeBlockFits() { return this.net.bw > 0 && !this.net.thin() && !this.net.silenced() && this.net.secondsFor(BLOCK) <= WHOLE_BLOCK_SECONDS; }
  /**
   * How many blocks from `index` on lie whole within [index * BLOCK, end) and have nothing here (no block, no piece in
   * memory or stored, none on its way), up to COALESCE_BLOCKS: a read of them fetches them in one request (see readNow).
   */
  missingBlocks(path, size, mtime, index, end) {
    const P = BLOCK / CHUNK;
    let n = 0;
    for (let b = index; n < COALESCE_BLOCKS && b * BLOCK < size && Math.min(size, (b + 1) * BLOCK) <= end; b++, n++) {
      if (this.peekBlockHere(path, size, mtime, b) || this.blockFlights.has(`${path}#${b}`) || this.bgCur?.key === `${path}#${b}`) break;
      let any = false;
      for (let c = b * P; c < (b + 1) * P && c * CHUNK < size && !any; c++) any = this.pieceHere(path, size, mtime, c) || this.flights.has(`${path}#${c}`);
      if (any) break;
    }
    return n;
  }
  /** block `index` is in memory or stored (no read) */
  peekBlockHere(path, size, mtime, index) { return this.cache.has(`${path}#${index}`) || !!this.store?.map.has(`${path}#${size}#${mtime}#${index}`); }

  /**
   * A read of block `index` needs pieces from the network: the read fetches its pieces (the quickest answer), and the
   * whole block is downloaded beside them at once. Games read a block a little here and there (entries of an archive
   * one after the other, a file parsed piece by piece): measured over a 150 ms link, more than half the blocks missed
   * were missed again, up to 16 times, each miss a round trip the game waited for. The background block fill would
   * fetch the block too, but it waits while the game reads and gives way to each of its reads — the block came only
   * once the game had stopped reading it. The reads that follow wait for this download (fetchAhead) rather than each
   * for its own pieces. The bytes are the ones the fill would download anyway; only their priority changes.
   */
  noteMiss(path, size, mtime, index, covered = false) {
    if (typeof fetch !== 'function' || this.net.thin()) return;
    const k = `${path}#${index}`, guess = this.speculate(path);
    for (let j = Math.max(0, index - NEAR_BLOCKS); guess && j <= index + NEAR_BLOCKS && j * BLOCK < size; j++) {
      const nk = `${path}#${j}`;
      if (j === index || this.near.has(nk) || this.cache.has(nk) || this.store?.map.has(`${path}#${size}#${mtime}#${j}`)) continue;
      this.near.set(nk, { path, size, mtime, index: j });
      if (this.near.size > NEAR_MAX) this.near.delete(this.near.keys().next().value); // (the oldest go)
    }
    // (the archive fill: a file missed at random once the learned prefetch is over — and the store's files, at once)
    if (this.archiveOk()) {
      this.archiveStart();
      if (this.learnedDone && !this.isMedia(path) && !this.streams.has(path)) this.noteMissAfter(path, index, true);
    }
    // (on a link that is not fast the block waits for the background fill: it would hold the game's next reads up)
    if (!this.net.fast()) return;
    if (this.learnedDone && this.store && !this.isMedia(path) && !this.streams.has(path) && globalThis.ORTHROS_WHOLE_AFTER_MISSES === 1) this.noteMissAfter(path, index); // (off by default — measured: ~400 MB more per session for 0.6 → 0.3 frames over 100 ms a minute; ?dbg=ORTHROS_WHOLE_AFTER_MISSES=1: on)
    // (`covered`: the read's own request brings every piece of the block it misses — fetchAhead —: not asked again)
    if (covered || this.missFlights >= MISSED_BLOCK_FLIGHTS || this.blockFlights.has(k) || this.cache.has(k) || this.bgCur?.key === k || this.store?.map.has(`${path}#${size}#${mtime}#${index}`)) return;
    this.missFlights++;
    this.stats.missBlocks = (this.stats.missBlocks ?? 0) + 1;
    // (not learned as the game's own read: its pieces are, with the mask of what it read)
    this.fetchBlocksAhead(path, size, mtime, index, index, false).finally(() => { this.missFlights--; });
  }
  /** a block of `path` missed after the learned prefetch: the file wanted whole at its WHOLE_AFTER_MISSES-th distinct block */
  // (`arch`: the archive fill's — see ARCHIVE_FILL_DEFAULT)
  noteMissAfter(path, index, arch = false) {
    let m = this.missedAfter.get(path);
    if (m === true) return;
    if (m === undefined) this.missedAfter.set(path, m = new Set());
    m.add(index);
    if (m.size < WHOLE_AFTER_MISSES) return;
    this.missedAfter.set(path, true);
    this.stats.wholeAfterMisses = (this.stats.wholeAfterMisses ?? 0) + 1;
    if (arch) this.archiveFiles.add(path);
    this.wantWhole(path, arch);
  }
  /** The archive fill may run now: on, a block store with notes, a medium link, the store's budget not spent. */
  archiveOk() { return archiveFillOn() && !!this.store?.notes && !this.store.failed && this.net.archiveLink() && this.archiveBytes() < ARCHIVE_BUDGET; }
  /** the bytes the archive fill brought into this store (all sessions) */
  archiveBytes() { return this.store?.notes?.archive?.bytes ?? 0; }
  /**
   * The archive fill's notes (the store's `archive`: { files: { path: wait-minutes }, bytes }) and this session's waits:
   * { prev: Map(path -> wait-minutes of the earlier sessions), cur: Map(path -> Set of the minutes it waited on it) },
   * made at the first use; null without notes.
   */
  archiveState() {
    if (this.archive) return this.archive;
    const notes = this.store?.notes; if (!notes) return null;
    const a = notes.archive && typeof notes.archive === 'object' ? notes.archive : (notes.archive = { files: {}, bytes: 0 });
    if (!a.files || typeof a.files !== 'object') a.files = {};
    if (!Number.isFinite(a.bytes)) a.bytes = 0;
    const prev = new Map();
    for (const [p, m] of Object.entries(a.files)) if (Number.isFinite(m) && m > 0) prev.set(p, m);
    return (this.archive = { prev, cur: new Map() });
  }
  /**
   * The game is blocked on a read of `path` from the network: a wait-minute of that file when it is the first wait on it
   * in this minute of the session — the notes updated (written at the store's next sync point). Not a media file's, nor
   * a streamed file's (read as a stream: its waits are its pace, filling it whole would spend the budget on music), nor a
   * wait inside a load's burst (a load spans clock minutes: its files are the learned prefetch's, not random play waits).
   */
  noteArchiveWait(path) {
    if (!archiveFillOn() || this.isMedia(path) || this.streams.has(path) || this.net.inBurst?.()) return;
    const A = this.archiveState(); if (!A) return;
    const min = Math.floor(this.net.now() / 60000);
    let c = A.cur.get(path); if (!c) A.cur.set(path, c = new Set());
    if (c.has(min)) return;
    c.add(min);
    // (the notes: the earlier sessions' wait-minutes times ARCHIVE_DECAY plus this one's, ARCHIVE_FILES files at most)
    const all = new Map();
    for (const [p, m] of A.prev) all.set(p, m * ARCHIVE_DECAY);
    for (const [p, set] of A.cur) all.set(p, (all.get(p) ?? 0) + set.size);
    const files = {};
    for (const [p, m] of [...all].sort((x, y) => y[1] - x[1]).slice(0, ARCHIVE_FILES)) files[p] = Math.round(m * 100) / 100;
    this.store.notes.archive.files = files;
    this.store.noteChanged?.(); this.store.flush?.();
  }
  /**
   * The archive fill's files wanted whole (once each time the link allows it): the store's, waited on in
   * ARCHIVE_MIN_MINUTES of earlier sessions at least (the most first: wanted last, laterNext's latest), and those this
   * session wanted after misses (back after the link left the medium class).
   */
  archiveStart() {
    if (this.archiveQueued || !this.archiveOk()) return;
    const A = this.archiveState(); if (!A) return;
    this.archiveQueued = true;
    const list = [...A.prev].filter(([p, m]) => m >= ARCHIVE_MIN_MINUTES && this.lookup(p)?.file && !this.isMedia(p)).sort((x, y) => x[1] - y[1]);
    const files = [...list.map(([p]) => this.lookup(p).path), ...this.archiveFiles];
    for (const p of files) { this.archiveFiles.delete(p); this.archiveFiles.add(p); } // (in that order: the latest wanted last)
    for (const p of this.archiveFiles) if (!this.isWhole(p)) this.wantWhole(p, true);
    this.stats.archiveFiles = this.archiveFiles.size;
  }
  /**
   * Blocks b0..b1 of a file fetched ahead of its sequential reader (see readAhead), resolved when done. `learn`: asked as
   * the game's own read (the server learns it for later sessions' prefetch).
   */
  fetchBlocksAhead(path, size, mtime, b0, b1, learn = true) {
    const start = b0 * BLOCK, end = Math.min(size, (b1 + 1) * BLOCK);
    this.readAheadPending++;
    this.stats.readAheads = (this.stats.readAheads ?? 0) + 1;
    // (a sequential reader's next blocks are asked as its own reads: the server learns them for later sessions' prefetch)
    const w = {};
    const done = this.fetchBackground(path, start, end, null, false, learn, { prio: learn ? PRIO.readAhead : PRIO.miss, w, reason: learn ? 'readAhead' : 'miss', forLoad: learn && !this.isMedia(path) }).then((d) => {
      if (!(d instanceof Uint8Array)) return;
      this.stats.readAheadBytes = (this.stats.readAheadBytes ?? 0) + d.length;
      for (let i = b0; i <= b1; i++) if (!this.cache.has(`${path}#${i}`)) this.installBlock(path, i, d.subarray((i - b0) * BLOCK, Math.min(d.length, (i - b0 + 1) * BLOCK)), `${path}#${size}#${mtime}#${i}`);
      this.evict();
    }).finally(() => {
      this.readAheadPending--;
      for (let i = b0; i <= b1; i++) if (this.blockFlights.get(`${path}#${i}`) === done) this.blockFlights.delete(`${path}#${i}`);
    });
    done.w = w;
    for (let i = b0; i <= b1; i++) this.blockFlights.set(`${path}#${i}`, done);
    return done;
  }
  /**
   * The game needs the network: every background download in flight goes away (fetched again later), except the
   * block fill's when a parked read waits for it (`spareWaited`) — on a link not measured (the local policies). On a
   * measured link only those whose rest would hold the game's read up long (NetLink.abortLong): on a fast one with a
   * real round trip an abort threw away bytes mostly arrived, to fetch them again a round trip later, for a read that
   * shares the link with them for a few milliseconds (7 MB/s: a 2 MiB block, ~1 MB on the wire, in ~150 ms).
   */
  abortBackground(spareWaited = false) {
    if (!this.net.fast() || this.net.measured) { this.net.abortLong(); return; }
    if (this.link) { for (const b of this.link) b.abortOwn(spareWaited); } else this.abortOwn(spareWaited);
  }
  abortOwn(spareWaited) {
    for (const ctl of this.bgAborts) {
      if (spareWaited && this.bgCur?.ctl === ctl && this.bgCur.waiters > 0) continue;
      this.bgAborts.delete(ctl); ctl.abort();
    }
  }
  /**
   * [start, end) with fetch(), for the background downloads: the bytes, undefined for an answer to skip, ABORTED when
   * the game needed the network (try again later), null when the network failed. `onStart` gets the AbortController.
   */
  fetchBackground(path, start, end, onStart, abortable = true, learn = false, turn = null, reason = turn?.reason ?? 'other') {
    // (its turn on the shared link first: the game's reads come first, see NetLink; `turn`: { prio: [order, quiet ms],
    // stop, w, reason, forLoad } — w.urgent set meanwhile by a parked read waiting for this download lets it go at once;
    // forLoad: what a load under way needs, it may go during the load (NetLink.mayStart); a turn free now starts the
    // request now)
    // (the bytes a read's foreground fetch is bringing already — fgFlights —: that request joined, before any turn on the
    // link; the link asked only when it did not bring them all)
    if (turn && this.fgFlights.size) {
      const joined = this.joinForeground(path, start, end);
      if (joined) return joined.then((d) => d ?? this.fetchBackground(path, start, end, onStart, abortable, learn, turn, reason));
    }
    if (turn) {
      // (`idle`: the archive fill's quiet whatever the link — NetLink.mayStart)
      const quiet = this.net.fast() && !turn.idle ? 0 : turn.prio[1], w = turn.w ?? {};
      if (turn.forLoad) w.forLoad = true;
      if (turn.idle) w.idle = true;
      if (!this.net.tryTurn(quiet, w, end - start)) return this.net.turn(turn.prio[0], quiet, turn.stop, w, end - start).then((go) => (go ? this.fetchBackgroundNow(path, start, end, onStart, abortable, learn, reason, w) : null));
      return this.fetchBackgroundNow(path, start, end, onStart, abortable, learn, reason, w);
    }
    return this.fetchBackgroundNow(path, start, end, onStart, abortable, learn, reason);
  }
  // (`w`: its turn — an idle one's request is given up when the game waits, NetLink.wait)
  async fetchBackgroundNow(path, start, end, onStart, abortable, learn, reason = 'other', w = null) {
    // (the converse of fetchAhead's join: a background ask — an announced read, a preload's, the learned order — of bytes
    // a read's fetchAhead is fetching waits for that request instead of asking them again on the link; validation3's
    // glide at 85 KB/s, 2026-10-31: the demand read's 1 MiB blocks first, the preload's announced ask of the same
    // blocks 6-8 s later, both on the link at once)
    const joined = this.joinForeground(path, start, end);
    if (joined) { const d = await joined; if (d) return d; }
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    if (ctl && abortable) this.bgAborts.add(ctl);
    onStart?.(ctl);
    // (any background request may be aborted by a synchronous read of the same bytes, see NetLink.abortOverlap; only the
    // abortable ones by a demand read elsewhere)
    const tok = this.net.begin('bg', end - start, ctl ? () => ctl.abort() : null, { key: this.base + path, start, end }, reason);
    if (!abortable) tok.keep = true;
    if (w?.idle) { tok.idle = true; tok.w = w; }
    const announced = reason === 'announced' || reason === 'predict'; // (wantList's, predict's: the server's `w=1`)
    let wire = 0, ok = false;
    try {
      // (compressed ranges: one request per transport unit the range covers, in parallel — each answered from the
      // server's precompressed units when it has them, see rangeUnits; the parts all here or the download fails)
      // — while the server has them: see UNIT_HIT_MIN)
      let parts = this.encoded && this.unitRequests ? rangeUnits(start, end, this.lookup(path)?.file?.size ?? 0) : null;
      if (parts && this.unitHitRate < UNIT_HIT_MIN) { if (++this.unitSkips < UNIT_PROBE_EVERY) parts = null; else this.unitSkips = 0; }
      if (parts) {
        let first = true;
        const ress = await Promise.all(parts.map(([a, b]) => fetch(this.rangeUrl(path, a, b, !learn, learn, announced), { signal: ctl?.signal }).then((r) => { if (first) { first = false; this.net.firstByte(tok); } return r; })));
        if (ress.some((r) => r.status !== 206 && r.status !== 200)) return undefined;
        const bodies = await Promise.all(ress.map((r) => r.arrayBuffer()));
        const data = new Uint8Array(end - start);
        for (let i = 0; i < parts.length; i++) {
          let d = new Uint8Array(bodies[i]);
          wire += wireOf(d.length, ress[i].headers?.get?.('content-length'));
          d = this.unitBody(d, ress[i].headers?.get?.('x-orthros-codec'), parts[i][1] - parts[i][0]);
          if (!d || d.length !== parts[i][1] - parts[i][0]) return undefined;
          data.set(d, parts[i][0] - start);
        }
        const hits = ress.filter((r) => ['hit', 'raw'].includes(r.headers?.get?.('x-orthros-unit'))).length;
        this.unitHitRate += UNIT_HIT_WEIGHT * (hits / parts.length - this.unitHitRate);
        ok = true;
        if (announced) this.markUnlearned(path, Math.floor(start / CHUNK), Math.floor((end - 1) / CHUNK));
        return data;
      }
      const res = await fetch(this.rangeUrl(path, start, end, !learn, learn, announced), { ...(this.encoded ? {} : { headers: { Range: `bytes=${start}-${end - 1}` } }), signal: ctl?.signal });
      this.net.firstByte(tok);
      if (res.status !== 206 && res.status !== 200) return undefined;
      let data = new Uint8Array(await res.arrayBuffer());
      wire = wireOf(data.length, res.headers?.get?.('content-length'));
      data = this.unitBody(data, res.headers?.get?.('x-orthros-codec'), end - start);
      if (!data) return undefined;
      if (res.status === 200 && !this.encoded) data = data.subarray(start, end);
      ok = data.length === end - start;
      if (ok && announced) this.markUnlearned(path, Math.floor(start / CHUNK), Math.floor((end - 1) / CHUNK));
      return ok ? data : undefined;
    } catch { return ctl?.signal.aborted ? ABORTED : null; } finally {
      // (a failed path — a part refused, one fetch failed, a body short — cancels the requests still running: their
      // bodies would hold the link while it counts as free)
      if (ctl) { if (!ok) ctl.abort(); this.bgAborts.delete(ctl); }
      this.net.end(tok, wire, end - start, ok);
    }
  }

  fetchRange(path, start, end) {
    this.noteWait(path);
    const ap = acct.enter(ACCT.net); // (frame accounting: the game thread waits for the network)
    try { return this.fetchRangeNow(path, start, end); } finally { acct.leave(ap); }
  }
  fetchRangeNow(path, start, end) {
    // (a background download shares the connection: it goes away while the game waits, and is fetched again later — on
    // a fast link; on a slower one only those that would hold the game up long, see NetLink.abortLong)
    this.abortBackground();
    // (the game is blocked on this read: a wait, see NetLink.loading — not a media stream's, see HttpFile.prepare)
    const waitTok = this.isMedia(path) ? null : this.net.wait();
    try { return this.fetchRangeTry(path, start, end); } finally { this.net.waitEnd(waitTok); }
  }
  fetchRangeTry(path, start, end) {
    for (let attempt = 0; ; attempt++) {
      // (made at each attempt: an audio unit that failed to decode turned the codec off — asked again without it)
      const url = this.rangeUrl(path, start, end);
      const xhr = new XMLHttpRequest();
      xhr.open('GET', url, false);
      xhr.responseType = 'arraybuffer';
      if (!this.encoded) xhr.setRequestHeader('Range', `bytes=${start}-${end - 1}`);
      const t0 = performance.now();
      this.net.abortOverlap(this.base + path, start, end);
      const tok = this.net.begin('demand', end - start);
      let problem = null;
      try { xhr.send(); } catch (e) { problem = e.message; }
      const ms = performance.now() - t0;
      this.lastSyncFetchAt = performance.now(); // (a background download yields to the game's own reads)
      let data = null;
      if (!problem && xhr.status !== 206 && xhr.status !== 200) problem = `status ${xhr.status}`;
      if (!problem) {
        data = this.unitBody(new Uint8Array(xhr.response), xhr.getResponseHeader?.('X-Orthros-Codec'), end - start);
        if (!data) problem = 'audio unit not decoded';
        else if (xhr.status === 200 && !this.encoded) data = data.subarray(start, end);
        if (data && data.length !== end - start) problem = `${data.length} bytes of ${end - start}`;
      }
      this.net.end(tok, problem ? 0 : wireOf(xhr.response?.byteLength ?? 0, xhr.getResponseHeader?.('Content-Length')), end - start, !problem);
      if (!problem) {
        this.stats.requests++; this.stats.bytes += data.length; this.stats.ms += ms;
        this.onFetch?.({ url, path, start, end, ms });
        return data;
      }
      this.stats.retries = (this.stats.retries ?? 0) + 1;
      this.onRetry?.({ url, start, end, problem, attempt });
      if (attempt >= this.retryWaits.length) throw new Error(`range request failed (${problem}) ${url} ${start}-${end}`);
      pause(this.retryWaits[attempt]);
    }
  }

  /** Block `index` from the memory cache or the persistent store, or null (no network). */
  peekBlock(path, size, index, mtime = 0) {
    const key = `${path}#${index}`;
    let b = this.cache.get(key);
    if (b) { this.cache.delete(key); this.cache.set(key, b); return b; }
    // persistent store (the key names the file version: size and mtime of the listing)
    const skey = storeKey(path, size, mtime, index);
    b = this.store?.get(skey);
    // (a stored block must have the block's length: the whole block, or the file's tail for the last one)
    if (b && b.length === Math.min(BLOCK, size - index * BLOCK)) { this.cache.set(key, b); this.evict(); return b; }
    if (b) this.store.drop?.(skey);
    return null;
  }

  block(path, size, index, readAhead, mtime = 0) {
    const b0 = this.peekBlock(path, size, index, mtime);
    if (b0) return b0;
    const skey = (i) => `${path}#${size}#${mtime}#${i}`;
    // fetch this block plus up to `readAhead` following blocks in one request
    const start = index * BLOCK;
    const n = Math.max(1, Math.min(readAhead, Math.ceil((size - start) / BLOCK)));
    const end = Math.min(size, start + n * BLOCK);
    const data = this.fetchRange(path, start, end);
    for (let i = 0; i < n; i++) this.installBlock(path, index + i, data.subarray(i * BLOCK, Math.min(data.length, (i + 1) * BLOCK)), skey(index + i));
    this.evict();
    // (the block itself, not a cache lookup: a cache smaller than the read-ahead has already evicted it)
    return data.subarray(0, Math.min(data.length, BLOCK));
  }
  /** A whole block arrived: memory cache, persistent store; its pieces and its background request are dropped. */
  // (frame accounting: when it runs as an event-loop task between two pumps, its time is `task`, see acct.taskStart)
  installBlock(path, index, bytes, skey, assembled = false) { const tp = acct.taskStart(); try { this.installBlockNow(path, index, bytes, skey, assembled); } finally { acct.taskEnd(tp); } }
  installBlockNow(path, index, bytes, skey, assembled) {
    const k = `${path}#${index}`;
    if (!assembled && this.arrivals.size) for (const fn of this.arrivals) fn(path, index * BLOCK, bytes);
    // (the archive fill's block: into the store only — the memory cache keeps what the game reads — and counted against
    // the store's budget)
    if (this.archiveInstall && this.store && !this.store.failed && !this.store.map.has(skey)) {
      this.store.put(skey, bytes);
      if (this.store.map.has(skey) && this.store.notes?.archive) { this.store.notes.archive.bytes = this.archiveBytes() + bytes.length; this.store.noteChanged?.(); }
      this.stats.archiveBlocks = (this.stats.archiveBlocks ?? 0) + 1;
    } else this.cache.set(k, bytes);
    this.store?.put(skey, bytes);
    this.want.delete(k); this.near.delete(k); this.later.delete(k); this.upgrades.delete(k);
    const pk = skey.slice(0, skey.lastIndexOf('#')) + '#c';
    for (let c = (index * BLOCK) / CHUNK, e = c + BLOCK / CHUNK; c < e; c++) {
      const ck = `${path}#${c}`, p = this.chunks.get(ck); if (p) { this.chunks.delete(ck); this.chunkBytes -= p.length; }
      if (this.store?.map.has(pk + c)) this.store.drop?.(pk + c); // (the pieces kept from a slow link: the block replaces them)
    }
  }

  /** key of a 64 KiB piece kept in the persistent store (a slow link fetches pieces, not always whole blocks) */
  pieceKey(path, size, mtime, c) { return `${path}#${size}#${mtime}#c${c}`; }
  /**
   * Piece `c` of a file is here: in memory, or kept in the persistent store by an earlier session (then brought back
   * into memory).
   */
  hasPiece(path, size, mtime, c) {
    const ck = `${path}#${c}`;
    if (this.chunks.has(ck)) return true;
    const st = this.store; if (!st) return false;
    const key = this.pieceKey(path, size, mtime, c);
    if (!st.map.has(key)) return false;
    const b = st.get(key);
    if (!b || b.length !== Math.min(CHUNK, size - c * CHUNK)) { if (b) st.drop?.(key); return false; }
    this.chunks.set(ck, b); this.chunkBytes += b.length;
    this.trimPieces();
    return true;
  }
  trimPieces() {
    const g = this.budget?.units ? this.budget : null;
    if (!g) { while (this.chunkBytes > MAX_CHUNK_BYTES) { const [k, v] = this.chunks.entries().next().value; this.chunks.delete(k); this.chunkBytes -= v.length; } return; }
    let n = 0; for (const b of g.members) n += b.chunkBytes;
    while (n > MAX_CHUNK_BYTES * g.units) {
      let big = this; for (const b of g.members) if (b.chunkBytes > big.chunkBytes) big = b;
      const [k, v] = big.chunks.entries().next().value; big.chunks.delete(k); big.chunkBytes -= v.length; n -= v.length;
    }
  }
  /** pieces fetched are kept in the persistent store too: on a link that is not fast (whole blocks may never come) */
  keepPieces() { return !!this.store && (!this.net.fast() || this.keepLearned > 0); }
  /** Every piece of block `index` is here: the block is assembled from them and installed (memory, store). */
  assemble(path, size, mtime, index) {
    const k = `${path}#${index}`;
    if (this.cache.has(k)) return;
    const b0 = index * BLOCK, len = Math.min(BLOCK, size - b0), c0 = b0 / CHUNK, n = Math.ceil(len / CHUNK);
    for (let c = c0; c < c0 + n; c++) if (!this.chunks.has(`${path}#${c}`)) return;
    const out = new Uint8Array(len);
    for (let c = c0; c < c0 + n; c++) out.set(this.chunks.get(`${path}#${c}`), (c - c0) * CHUNK);
    this.installBlock(path, index, out, `${path}#${size}#${mtime}#${index}`, true);
    this.evict();
  }

  /** Pieces m0..m1 of a file from `data` (fetched from piece m0), those not here yet; the piece cache stays bounded. */
  addPieces(path, m0, m1, data, file = null) { const tp = acct.taskStart(); try { this.addPiecesNow(path, m0, m1, data, file); } finally { acct.taskEnd(tp); } }
  addPiecesNow(path, m0, m1, data, file) {
    if (this.arrivals.size) for (const fn of this.arrivals) fn(path, m0 * CHUNK, data);
    const keep = file && !file.noKeep && this.keepPieces(), added = [];
    for (let c = m0; c <= m1; c++) {
      const ck = `${path}#${c}`, piece = data.subarray((c - m0) * CHUNK, Math.min(data.length, (c - m0 + 1) * CHUNK));
      if (this.chunks.has(ck)) continue;
      if (this.cache.has(`${path}#${Math.floor(c * CHUNK / BLOCK)}`)) continue; // (its block is here whole)
      this.chunks.set(ck, piece); this.chunkBytes += piece.length;
      if (keep) added.push([c, piece]);
    }
    // (a block whose pieces are all here becomes a whole block: kept as such, its background download not needed)
    if (file) {
      const P = BLOCK / CHUNK;
      for (let bi = Math.floor(m0 / P); bi <= Math.floor(m1 / P); bi++) {
        const c0 = bi * P, n = Math.ceil((Math.min(file.size, (bi + 1) * BLOCK) - bi * BLOCK) / CHUNK);
        let all = true; for (let c = c0; c < c0 + n && all; c++) if (!this.hasPiece(path, file.size, file.mtime, c)) all = false;
        if (all) this.assemble(path, file.size, file.mtime ?? 0, bi);
      }
    }
    // (kept once their blocks are known: a piece whose block it just completed is in the store as that block — the
    // store appends, a piece put and then dropped would keep its bytes for good)
    for (const [c, piece] of added) if (!this.cache.has(`${path}#${Math.floor(c * CHUNK / BLOCK)}`)) this.store.put(this.pieceKey(path, file.size, file.mtime, c), piece);
    this.trimPieces();
  }

  /**
   * Bytes [pos, end) of one block that is neither cached nor stored (a random read): the missing 64 KiB pieces are
   * fetched in one request, the whole block is queued for the background.
   */
  readPieces(path, size, mtime, index, pos, end, out, outOff, ahead = 0, extra = 0) {
    const c0 = Math.floor(pos / CHUNK), c1 = Math.floor((end - 1) / CHUNK);
    let m0 = -1, m1 = -1;
    for (let c = c0; c <= c1; c++) if (!this.hasPiece(path, size, mtime, c)) { if (m0 < 0) m0 = c; m1 = c; }
    // (a stream: the request also covers the `extra` bytes that follow, within the block — the window grows with the
    // stream, as few round trips as whole blocks would take for a file read from start to end)
    if (m0 >= 0 && extra > 0) { const last = Math.min(Math.floor((Math.min(size, (index + 1) * BLOCK) - 1) / CHUNK), Math.floor((end - 1 + extra) / CHUNK)); while (m1 < last && !this.hasPiece(path, size, mtime, m1 + 1)) m1++; }
    if (m0 >= 0) {
      this.noteMiss(path, size, mtime, index);
      const start = m0 * CHUNK, stop = Math.min(size, (m1 + 1) * CHUNK);
      const data = this.fetchRange(path, start, stop);
      this.addPieces(path, m0, m1, data, { size, mtime });
      // (all of the block's pieces here: assembled, installed whole)
      const whole = this.cache.get(`${path}#${index}`);
      if (whole) { out.set(whole.subarray(pos - index * BLOCK, end - index * BLOCK), outOff); this.fillBackground(); return true; }
    }
    for (let c = c0; c <= c1; c++) {
      const ck = `${path}#${c}`, piece = this.chunks.get(ck);
      if (!piece) return false; // (evicted at once: a read larger than the piece cache — the caller fetches the block)
      this.chunks.delete(ck); this.chunks.set(ck, piece); // (LRU)
      const a = Math.max(pos, c * CHUNK), b = Math.min(end, c * CHUNK + piece.length);
      out.set(piece.subarray(a - c * CHUNK, b - c * CHUNK), outOff + (a - pos));
    }
    this.wantAfterPieces(path, size, mtime, index, ahead);
    return true;
  }
  /**
   * Block `index` read from its pieces: the block, and for a stream the next `ahead` ones, in the background (not on a
   * thin link: there the bandwidth goes to what the game reads and what earlier sessions read next — a whole block for a
   * piece read is 16 times the bytes; not the next ones of a media file the game is not streaming: see speculate).
   */
  wantAfterPieces(path, size, mtime, index, ahead) {
    if (ahead && !this.speculate(path)) ahead = 0;
    for (let i = index; i <= index + ahead && i * BLOCK < size && !this.net.thin(); i++) {
      const wk = `${path}#${i}`;
      if (!this.want.has(wk) && (i === index || !this.peekBlock(path, size, i, mtime))) this.want.set(wk, { path, size, mtime, index: i });
    }
    this.fillBackground();
  }

  /**
   * Fetch asynchronously what a read of [pos, end) would fetch (the missing pieces of the blocks it touches, or whole
   * blocks for a bulk read), so that the read that follows finds everything here: the reading guest thread waits
   * parked while the others run (see ReadFile). Resolves when done (failures resolve too: the read then fetches
   * synchronously and reports the error itself).
   */
  async fetchAhead(path, size, mtime, pos, end, bulk, extra = 0) {
    // pieces of the read already on their way (fetched ahead from the learned list): waited for, not asked again
    // (and whole blocks fetched ahead of a sequential reader, see readAhead); one still waiting for its turn on the link
    // goes first now (the game waits for it)
    // (and the pieces another read's fetchAhead is fetching: fgFlights — joined, never asked twice at once)
    if (this.flights.size || this.blockFlights.size || this.fgFlights.size) {
      const flying = new Set();
      if (this.flights.size) for (let c = Math.floor(pos / CHUNK); c * CHUNK < end; c++) { const f = this.flights.get(`${path}#${c}`); if (f) flying.add(f); }
      if (this.blockFlights.size) for (let bi = Math.floor(pos / BLOCK); bi * BLOCK < end; bi++) { const f = this.blockFlights.get(`${path}#${bi}`); if (f) flying.add(f); }
      if (this.fgFlights.size) for (let c = Math.floor(pos / CHUNK); c * CHUNK < end; c++) { const f = this.fgFlights.get(`${path}#${c}`); if (f) { flying.add(f); this.stats.fgJoined = (this.stats.fgJoined ?? 0) + 1; } }
      for (const f of flying) { if (f.w) this.net.promote(f.w); f.joined = true; }
      if (flying.size) await Promise.all(flying);
    }
    const jobs = [];
    // a block of the read is being downloaded in the background (a stream's read-ahead): wait for it rather than
    // abort it (marked before any fetch below aborts the background downloads)
    const cur = this.bgCur;
    const waited = cur && cur.path === path && cur.index >= Math.floor(pos / BLOCK) && cur.index * BLOCK < end && !this.peekBlock(path, size, cur.index, mtime) ? cur : null;
    if (waited) { waited.waiters++; jobs.push(waited.done); }
    for (let bi = Math.floor(pos / BLOCK); bi * BLOCK < end; bi++) {
      if (this.peekBlock(path, size, bi, mtime)) continue;
      const b0 = bi * BLOCK, b1 = Math.min(size, b0 + BLOCK);
      if (waited?.index === bi) continue;
      if (bulk) {
        // (the blocks the read covers, up to 4, not past one on its way: the reader waits for these only — the ones
        // after them follow asynchronously once it has read, see readAhead)
        let n = 1; while (n < 4 && b0 + n * BLOCK < Math.min(size, end) && !this.blockFlights.has(`${path}#${bi + n}`)) n++;
        const e = Math.min(size, b0 + n * BLOCK);
        jobs.push(this.fgFlight(path, b0, e, this.fetchForeground(path, b0, e).then((d) => { if (d) for (let i = 0; b0 + i * BLOCK < e; i++) if (!this.cache.has(`${path}#${bi + i}`)) this.installBlock(path, bi + i, d.subarray(i * BLOCK, Math.min(d.length, (i + 1) * BLOCK)), `${path}#${size}#${mtime}#${bi + i}`); this.evict(); })));
        break;
      }
      const c0 = Math.floor(Math.max(pos, b0) / CHUNK), c1 = Math.floor((Math.min(end, b1) - 1) / CHUNK);
      let m0 = -1, m1 = -1;
      for (let c = c0; c <= c1; c++) if (!this.hasPiece(path, size, mtime, c)) { if (m0 < 0) m0 = c; m1 = c; }
      if (m0 < 0) continue;
      // (a stream: the `extra` bytes past the read too, within the block, as readPieces does)
      if (extra > 0 && Math.min(end, b1) === end) { const last = Math.min(Math.floor((b1 - 1) / CHUNK), Math.floor((end - 1 + extra) / CHUNK)); while (m1 < last && !this.hasPiece(path, size, mtime, m1 + 1) && !this.flights.has(`${path}#${m1 + 1}`)) m1++; }
      // (a read covering the whole block — a small file fetched whole, HttpFile.wholeFirst — brings every piece it misses:
      // the block is assembled from them, no background request for it again; its neighbours as before)
      this.noteMiss(path, size, mtime, bi, pos <= b0 && end >= b1);
      const start = m0 * CHUNK, stop = Math.min(size, (m1 + 1) * CHUNK);
      jobs.push(this.fgFlight(path, start, stop, this.fetchForeground(path, start, stop).then((d) => {
        if (d && !this.cache.has(`${path}#${bi}`)) this.addPieces(path, m0, m1, d, { size, mtime });
      })));
    }
    try { await Promise.all(jobs); } finally { if (waited) waited.waiters--; }
  }
  /**
   * Every piece of [start, end) of `path` is on its way in a read's foreground fetch (fgFlights): a promise of those
   * bytes once the fetches settled — read back from memory (memoryRange) —, null then when they did not bring them all (a
   * request failed, or evicted already); null at once when some piece is not on its way (the caller fetches the range).
   */
  joinForeground(path, start, end) {
    if (!this.fgFlights.size || !(end > start)) return null;
    const flying = new Set();
    for (let c = Math.floor(start / CHUNK); c * CHUNK < end; c++) { const f = this.fgFlights.get(`${path}#${c}`); if (!f) return null; flying.add(f); }
    this.stats.bgJoinedFg = (this.stats.bgJoinedFg ?? 0) + 1;
    return Promise.allSettled([...flying]).then(() => {
      const d = this.memoryRange(path, start, end);
      if (!d) this.stats.bgJoinedFgMissed = (this.stats.bgJoinedFgMissed ?? 0) + 1;
      return d;
    });
  }
  /** [start, end) of `path` from the memory cache — its whole blocks, else its pieces —, a copy; null when some byte is not there. */
  memoryRange(path, start, end) {
    const out = new Uint8Array(end - start);
    for (let pos = start; pos < end;) {
      const bi = Math.floor(pos / BLOCK), b = this.cache.get(`${path}#${bi}`);
      let src = b, at = pos - bi * BLOCK;
      if (!src) { const c = Math.floor(pos / CHUNK); src = this.chunks.get(`${path}#${c}`); at = pos - c * CHUNK; }
      const n = src ? Math.min(end - pos, src.length - at) : 0;
      if (!(n > 0)) return null;
      out.set(src.subarray(at, at + n), pos - start);
      pos += n;
    }
    return out;
  }
  /** Each part of the first `size` bytes of `path` in memory — its whole blocks, else its pieces —: fn(start, bytes). */
  memoryPieces(path, size, fn) {
    for (let bi = 0; bi * BLOCK < size; bi++) {
      const b = this.cache.get(`${path}#${bi}`);
      if (b) { fn(bi * BLOCK, b); continue; }
      for (let c = bi * (BLOCK / CHUNK); c < (bi + 1) * (BLOCK / CHUNK) && c * CHUNK < size; c++) { const p = this.chunks.get(`${path}#${c}`); if (p) fn(c * CHUNK, p); }
    }
  }
  /** `job` (fetching [start, end) of `path` for a read, its bytes installed once it settles) in fgFlights while it runs. */
  fgFlight(path, start, end, job) {
    const c0 = Math.floor(start / CHUNK), c1 = Math.floor((end - 1) / CHUNK);
    const done = job.finally(() => { for (let c = c0; c <= c1; c++) if (this.fgFlights.get(`${path}#${c}`) === done) this.fgFlights.delete(`${path}#${c}`); });
    for (let c = c0; c <= c1; c++) this.fgFlights.set(`${path}#${c}`, done);
    return done;
  }
  /** [start, end) with fetch() for a read the game waits for (counted as the game's own reads; not aborted). */
  async fetchForeground(path, start, end) {
    const t0 = performance.now();
    this.abortBackground(true);
    this.fgPending++;
    const tok = this.net.begin('demand', end - start);
    let wire = 0, ok = false;
    try {
      const url = this.rangeUrl(path, start, end);
      const res = await fetch(url, this.encoded ? {} : { headers: { Range: `bytes=${start}-${end - 1}` } });
      this.net.firstByte(tok);
      if (res.status !== 206 && res.status !== 200) return null;
      let data = new Uint8Array(await res.arrayBuffer());
      wire = wireOf(data.length, res.headers?.get?.('content-length'));
      data = this.unitBody(data, res.headers?.get?.('x-orthros-codec'), end - start);
      if (!data) return null;
      if (res.status === 200 && !this.encoded) data = data.subarray(start, end);
      if (data.length !== end - start) return null;
      ok = true;
      const ms = performance.now() - t0;
      this.stats.requests++; this.stats.bytes += data.length; this.stats.ms += ms; this.stats.asyncReads = (this.stats.asyncReads ?? 0) + 1;
      this.onFetch?.({ url, path, start, end, ms, async: true });
      return data;
    } catch { return null; } finally { this.fgPending--; this.lastSyncFetchAt = performance.now(); this.net.end(tok, wire, end - start, ok); }
  }

  /**
   * The game reads `path` at random as it goes (a streaming archive, a sound bank): all of its blocks wanted, downloaded
   * by the background fill last — after the blocks the game touched and those near them, the link quiet for NEAR_QUIET_MS
   * (not on a thin link: the game's reads alone there).
   */
  // (`arch`: the archive fill's, see ARCHIVE_FILL_DEFAULT — a block a page's engine wanted whole stays the engine's)
  wantWhole(path, arch = false) {
    const r = this.lookup(path); if (!r?.file) return;
    const size = r.file.size, mtime = r.file.mtime ?? 0;
    this.wholeAt.set(r.path, ++this.fileTurn);
    for (let i = 0; i * BLOCK < size; i++) {
      const k = `${r.path}#${i}`;
      if (!this.cache.has(k) && !this.store?.map.has(`${r.path}#${size}#${mtime}#${i}`)) this.later.set(k, { path: r.path, size, mtime, index: i, arch: arch && (this.later.get(k)?.arch ?? true) });
    }
    this.fillBackground();
  }

  /**
   * The game is blocked on the network for a read of `path` (a synchronous read, a held one — HttpFile.prepare, a page's
   * data worker once the engine waits for its ask): its whole fill goes first (laterNext). Never for a read the game went
   * on past (an ask ahead, readable(), a sample skipped while missing): one would put a bank its engine skips before the
   * archive whose reads wait.
   */
  noteWait(path) {
    this.waitedAt.delete(path); this.waitedAt.set(path, ++this.fileTurn);
    if (this.waitedAt.size > WAITED_FILES) this.waitedAt.delete(this.waitedAt.keys().next().value); // (the oldest go)
    this.noteArchiveWait(path); // (a wait-minute of the file's: the archive fill's notes)
  }

  /**
   * The `later` block the fill takes next ([key, entry] or undefined), file by file, each file's blocks in their order:
   * the file the game waited on latest this session first (its next reads wait on the network again while the file is
   * not whole — reVC's gta3.img, read at random as the player moves), else the file wanted whole latest (a bank wanted
   * whole at the engine's start before an archive wanted at a new game's: the archive's streaming reads wait, a bank's
   * missing sample is skipped — measured, docs/slow-network.md "Whole files in order").
   */
  laterNext() {
    let best, bestRank = -1;
    const ranks = new Map();
    for (const e of this.later) {
      const path = e[1].path;
      let r = ranks.get(path);
      if (r === undefined) { const w = this.waitedAt.get(path); r = w !== undefined ? WAITED_RANK + w : this.wholeAt.get(path) ?? 0; ranks.set(path, r); }
      if (r > bestRank) { best = e; bestRank = r; }
    }
    return best;
  }

  /** Every block of `path` is here (memory, store): its reads need no network. */
  isWhole(path) {
    const r = this.lookup(path); if (!r?.file) return false;
    const size = r.file.size, mtime = r.file.mtime ?? 0;
    for (let i = 0; i * BLOCK < size; i++) if (!this.cache.has(`${r.path}#${i}`) && !this.store?.map.has(`${r.path}#${size}#${mtime}#${i}`)) return false;
    return true;
  }

  /**
   * The tree's bytes and those of its blocks here whole (memory or store): { bytes, total } — downloadAll's count of
   * what it skips (a block here by pieces only is fetched whole again).
   */
  storedBytes() {
    let bytes = 0, total = 0;
    const walk = (node, rel) => {
      for (const [n, f] of Object.entries(node.files ?? {})) {
        const path = rel ? `${rel}/${n}` : n, size = f.size ?? 0, mtime = f.mtime ?? 0; total += size;
        for (let i = 0; i * BLOCK < size; i++) if (this.cache.has(`${path}#${i}`) || this.store?.map.has(`${path}#${size}#${mtime}#${i}`)) bytes += Math.min(size, (i + 1) * BLOCK) - i * BLOCK;
      }
      for (const [n, d] of Object.entries(node.dirs ?? {})) walk(d, rel ? `${rel}/${n}` : n);
    };
    walk(this.tree, '');
    return { bytes, total };
  }

  /**
   * The game read `path`'s light copy (a link that is not fast: src/vfs/data-client.js): the file itself downloaded in
   * the background for its next load, last of all — after every other background download, the link quiet for
   * UPGRADE_QUIET_MS (UPGRADE_SOON_QUIET_MS when `soon`: an engine that loads it again in place), a thin link too (by
   * pieces) —, the latest files first (the player is near them: loaded again soonest). Not a picture's on a link that
   * is not fast (isLightPicture), and none while the game loads, on any link (fillBackground, loadUnderWay).
   */
  upgrade(path, { soon = false } = {}) {
    const r = this.lookup(path); if (!r?.file) return;
    // (a picture's light copy — a loading screen, a map: game-tree.js isLightPicture — on a link that is not fast: the
    // file comes with the offline copy, or read itself on a fast link; seconds of the link for a picture shown a moment)
    if (!this.net.fast() && isLightPicture(r.path)) { this.stats.pictureKept = (this.stats.pictureKept ?? 0) + 1; return; }
    const size = r.file.size, mtime = r.file.mtime ?? 0;
    for (let i = 0; i * BLOCK < size; i++) {
      const k = `${r.path}#${i}`;
      if (this.cache.has(k) || this.store?.map.has(`${r.path}#${size}#${mtime}#${i}`)) continue;
      this.upgrades.delete(k); this.upgrades.set(k, { path: r.path, size, mtime, index: i, soon });
      this.upgradeSoon = soon; // (the latest file's: the next one fetched)
    }
    this.fillBackground();
  }

  /**
   * Bytes of a file kept elsewhere before (a store an earlier page used), from offset `at` (a piece's start), into the
   * store as if downloaded: whole blocks as blocks, the rest as 64 KiB pieces (whole, or the file's tail).
   */
  keep(path, size, mtime, at, bytes) {
    const store = this.store; if (!store || at % CHUNK) return;
    const end = Math.min(size, at + bytes.length);
    for (let pos = at; pos < end;) {
      const bi = Math.floor(pos / BLOCK), bEnd = Math.min(size, (bi + 1) * BLOCK);
      if (pos === bi * BLOCK && end >= bEnd) { store.put(`${path}#${size}#${mtime}#${bi}`, bytes.subarray(pos - at, bEnd - at)); pos = bEnd; continue; }
      const c = pos / CHUNK, cEnd = Math.min(size, pos + CHUNK);
      if (end < cEnd) break; // (a piece cut short: not kept)
      if (!store.map.has(`${path}#${size}#${mtime}#${bi}`)) store.put(this.pieceKey(path, size, mtime, c), bytes.subarray(pos - at, cEnd - at));
      pos = cEnd;
    }
  }

  /** The reader gone (its data worker closed): the background fill's queues dropped — its loop ends at its next turn. */
  stopFill() { this.want.clear(); this.near.clear(); this.later.clear(); this.upgrades.clear(); }

  /** Download the wanted blocks, one at a time, while the game is not reading synchronously. */
  async fillBackground() {
    if (this.filling || typeof fetch !== 'function') return;
    this.filling = true;
    try {
      while (this.want.size || this.near.size || this.later.size || this.upgrades.size) {
        // (the blocks next to missed ones, then those of files wanted whole, after a longer quiet time, then the files
        // whose light copy the game read, after a longer one still)
        const quiet = () => (this.want.size ? 150 : this.near.size || this.later.size ? NEAR_QUIET_MS : 0);
        const reasonOf = (q) => (q === this.want ? 'want' : q === this.near ? 'near' : q === this.later ? 'later' : 'upgrade');
        const queued = () => this.want.size || this.near.size || this.later.size || this.upgrades.size;
        // (the next upgrade, the latest file's: soon or not)
        const upgradeQuiet = () => (this.upgradeSoon ? UPGRADE_SOON_QUIET_MS : UPGRADE_QUIET_MS);
        // (and none while the game loads — NetLink.loading: a dense run of reads it waits for, its engine's work between
        // them no pause —, whichever queue is next; the upgrades not during a load on a fast link either — loadUnderWay:
        // an engine waiting for its announced batch reads nothing meanwhile, the game would look quiet)
        while (queued() && (this.net.silenced() || (quiet() ? this.gameBusy(quiet()) : this.loadUnderWay() || !this.gameQuiet(upgradeQuiet())))) await new Promise((res) => setTimeout(res, 50));
        const q = this.want.size ? this.want : this.near.size ? this.near : this.later.size ? this.later : this.upgrades;
        if (!q.size) continue; // (fetched whole meanwhile by a sequential read)
        const [k, w] = q === this.upgrades ? [...q].at(-1) : q === this.later ? this.laterNext() : q.entries().next().value;
        // (here already: fetched whole by a read, or stored by the learned prefetch)
        // (or on its way, fetched ahead of a sequential reader)
        if (this.cache.has(k) || this.blockFlights.has(k) || this.store?.map.has(`${w.path}#${w.size}#${w.mtime}#${w.index}`)) { q.delete(k); continue; }
        if (q === this.later && w.arch) {
          // (the archive fill's block: only while it may run — off, a thin or fast link, the store's budget spent: its
          // blocks dropped, queued again by archiveStart once it may —, by pieces, each request on an idle link only; its
          // turn given up for the blocks the game touched — want, near: first —, fetched again after them)
          if (!this.archiveOk()) { for (const [kk, ww] of this.later) if (ww.arch) this.later.delete(kk); this.archiveQueued = false; continue; }
          const run = this.missingRun(w.path, w.size, w.mtime, w.index, 0, false, true);
          if (!run) { if (this.flights.size) await new Promise((res) => setTimeout(res, 50)); else q.delete(k); continue; }
          const yieldTo = () => !this.later.has(k) || this.want.size > 0 || this.near.size > 0 || !this.archiveOk();
          const r = await this.fetchPartBg(w.path, w.size, w.mtime, run[0], run[1], PRIO.archive, yieldTo, false, { reason: 'archive', archive: true });
          if (r === null) { if (yieldTo()) continue; break; } // (else the network is down: the next random read queues it again)
          if (r === undefined) q.delete(k);
          continue;
        }
        // (queued before the link was measured thin — the files whose light copy the game read stay: by pieces, below)
        if (this.net.thin() && q !== this.upgrades) { this.want.clear(); this.near.clear(); this.later.clear(); continue; }
        if (!this.net.fast()) {
          // (a link that is not fast: the block's missing pieces, a background request of the link's size at a time —
          // what came is kept whatever happens next, and the block is installed whole once all its pieces are here)
          const run = this.missingRun(w.path, w.size, w.mtime, w.index);
          if (!run) { if (this.flights.size) await new Promise((res) => setTimeout(res, 50)); else q.delete(k); continue; }
          const r = await this.fetchPartBg(w.path, w.size, w.mtime, run[0], run[1], q === this.want ? PRIO.fill : q === this.near ? PRIO.near : PRIO.offline, undefined, false, { reason: reasonOf(q) });
          if (r === null) break; // (network down: the next random read queues it again)
          if (r === false) continue;
          if (r === undefined) q.delete(k);
          if (this.cache.has(k)) this.stats.bgBlocks = (this.stats.bgBlocks ?? 0) + 1;
          continue;
        }
        const start = w.index * BLOCK, end = Math.min(w.size, start + BLOCK);
        const cur = { key: k, path: w.path, index: w.index, ctl: null, done: null, waiters: 0 };
        const pr = this.fetchBackground(w.path, start, end, (ctl) => { cur.ctl = ctl; }, true, false, null, reasonOf(q));
        cur.done = pr.then(() => {});
        this.bgCur = cur;
        const data = await pr;
        this.bgCur = null;
        if (data === ABORTED) continue;
        if (data === null) break; // (network down: the next random read queues it again)
        q.delete(k);
        if (!data) continue;
        this.installBlock(w.path, w.index, data, `${w.path}#${w.size}#${w.mtime}#${w.index}`);
        this.evict();
        this.stats.bgBlocks = (this.stats.bgBlocks ?? 0) + 1;
      }
    } finally { this.filling = false; }
  }
  /**
   * Offline copy: fetch every block of every file of the listing that the store does not hold yet, in the background,
   * yielding to the game's reads (its turn on the link like the other background downloads, after them). The blocks of
   * the learned list `opts.order` ([path, block, ...], the order earlier sessions needed them) come first, then the
   * rest file by file; the media files' blocks (isMedia: movies, music) after all the others, in the same order. Requests carry up to 4 blocks when the game is not running (`opts.alone`: the page downloads the
   * game before playing) or the link is fast, else the link's background size (pieces, assembled into blocks). A
   * download stopped (page closed) resumes where it was: the stored blocks are skipped. `progress` is updated
   * ({ bytes, total, stored (bytes already here at the start), done }); stops at `stop()` or when the store fails (quota).
   */
  async downloadAll(progress, stop = () => false, opts = {}) {
    const store = this.store; if (!store || typeof fetch !== 'function') return;
    const files = [], byPath = new Map();
    const walk = (node, rel) => {
      for (const [n, f] of Object.entries(node.files ?? {})) { const e = { path: rel ? `${rel}/${n}` : n, size: f.size, mtime: f.mtime ?? 0, media: !!f.media }; files.push(e); byPath.set(e.path, e); }
      for (const [n, d] of Object.entries(node.dirs ?? {})) walk(d, rel ? `${rel}/${n}` : n);
    };
    walk(this.tree, '');
    const key = (f, i) => `${f.path}#${f.size}#${f.mtime}#${i}`;
    const blockBytes = (f, i) => Math.min(f.size, (i + 1) * BLOCK) - i * BLOCK;
    // the blocks in download order: learned ones first, then every other one; media files' after all of those
    const main = [], media = [], queued = new Set();
    for (const it of opts.order ?? []) {
      const r = Array.isArray(it) && typeof it[0] === 'string' ? this.lookup(it[0]) : null, f = r?.file ? byPath.get(r.path) : null;
      if (!f || !Number.isInteger(it[1]) || it[1] < 0 || it[1] * BLOCK >= f.size || queued.has(key(f, it[1]))) continue;
      queued.add(key(f, it[1])); (r.file.media ? media : main).push([f, it[1]]);
    }
    for (const f of files) for (let i = 0; i * BLOCK < f.size; i++) if (!queued.has(key(f, i))) (f.media ? media : main).push([f, i]);
    const jobs = main.concat(media);
    progress.total = files.reduce((a, f) => a + f.size, 0); progress.done = false;
    progress.bytes = 0; for (const [f, i] of jobs) if (store.map.has(key(f, i))) progress.bytes += blockBytes(f, i);
    progress.stored = progress.bytes;
    let failures = 0;
    for (let k = 0; k < jobs.length; k++) {
      if (stop() || store.failed) return;
      const [f, b] = jobs[k];
      if (store.map.has(key(f, b))) continue;
      if (!opts.alone) while (this.gameBusy(500)) { if (stop()) return; await new Promise((r) => setTimeout(r, 200)); }
      if (opts.alone || this.net.backgroundBytes() >= BLOCK) {
        // (consecutive missing blocks of the file in one request, up to 4: those next in the order)
        // (alone on a link that is not fast: about ALONE_SECONDS of the link per request, one block until measured — a
        // 4 MiB request takes 50 s at 85 KB/s: the progress would move by jumps, and a pause would lose it)
        let n = 1; const most = this.net.fast() ? 4 : opts.alone ? Math.max(1, Math.min(4, Math.floor((this.net.bw ?? 0) * ALONE_SECONDS / this.net.ratio() / BLOCK))) : Math.max(1, Math.floor(this.net.backgroundBytes() / BLOCK));
        while (n < most && k + n < jobs.length && jobs[k + n][0] === f && jobs[k + n][1] === b + n && !store.map.has(key(f, b + n))) n++;
        const start = b * BLOCK, end = Math.min(f.size, (b + n) * BLOCK);
        const data = await this.fetchBackground(f.path, start, end, null, !opts.alone, false, { prio: PRIO.offline, stop, reason: 'offline' });
        if (data === ABORTED) { k--; continue; }
        if (data === null) { if (stop() || ++failures > 8) return; await new Promise((r) => setTimeout(r, 2000)); k--; continue; }
        failures = 0;
        if (data) for (let i = 0; i < n; i++) store.put(key(f, b + i), data.subarray(i * BLOCK, Math.min(data.length, (i + 1) * BLOCK)));
        progress.bytes += end - start; k += n - 1;
      } else {
        // (a thin link while the game runs: the block by pieces, a background request of the link's size at a time)
        const run = this.missingRun(f.path, f.size, f.mtime, b);
        if (!run) { await new Promise((r) => setTimeout(r, 100)); if (!store.map.has(key(f, b)) && !this.cache.has(`${f.path}#${b}`)) k--; else progress.bytes += blockBytes(f, b); continue; }
        const r = await this.fetchPartBg(f.path, f.size, f.mtime, run[0], run[1], PRIO.offline, stop, false, { reason: 'offline' });
        if (r === null) { if (stop() || ++failures > 8) return; await new Promise((res) => setTimeout(res, 2000)); }
        else failures = 0;
        if (r !== undefined && !store.map.has(key(f, b)) && !this.cache.has(`${f.path}#${b}`)) k--; // (the block's other pieces next)
        else progress.bytes += blockBytes(f, b);
      }
    }
    store.flush(true);
    progress.done = true;
  }
  evict() {
    const g = this.budget?.units ? this.budget : null;
    if (!g) { while (this.cache.size > this.maxBlocks) { const first = this.cache.keys().next().value; this.cache.delete(first); } return; }
    let n = 0; for (const b of g.members) n += b.cache.size;
    for (; n > this.maxBlocks * g.units; n--) { let big = this; for (const b of g.members) if (b.cache.size > big.cache.size) big = b; big.cache.delete(big.cache.keys().next().value); }
  }
}

class HttpFile {
  // (readName, readPath: the version and path the game opened it under when another's part serves it — game-data.js
  // PartsBackend —, for the reports of its reads)
  constructor(backend, path, size, mtime) { this.b = backend; this.path = path; this.len = size; this.mtime = mtime; this.lastEnd = -1; this.run = 0; this.memoIndex = -1; this.memoBlock = null; this.readName = null; this.readPath = null; }
  size() { return this.len; }
  /**
   * Debugging (?dbg=ORTHROS_VERIFY_READS=1): the bytes a read returned compared with the same range fetched straight
   * from the server, past every cache; the first difference, or null.
   */
  verify(off, bytes) {
    if (!bytes.length) return null;
    const ref = this.b.fetchRange(this.path, off, off + bytes.length);
    for (let i = 0; i < bytes.length; i++) if (bytes[i] !== ref[i]) return { at: i, got: bytes[i], want: ref[i] };
    return null;
  }
  /** The blocks of [off, end) are touched: the game's position in the learned prefetch list (see noteBlock). */
  note(off, end) {
    this.b.lastReadAt = acct.stamp(); // (the game reads: see gameQuiet — the accounting's last clock read, at most a slice old, for a quiet of seconds: no clock read per read)
    if (!this.b.learned) return;
    for (let bi = Math.floor(off / BLOCK), e = Math.floor((end - 1) / BLOCK); bi <= e; bi++) if (bi !== this.noted) { this.noted = bi; this.b.noteBlock(this.path, bi); }
  }
  /**
   * A read of [off, off + len) would need the network: a promise fetching it asynchronously (resolved when the data
   * is here), else null. Leaves the read state (sequence detection) alone. `held`: the game waits for it (see below).
   */
  // (`held`: the game is blocked until it is here — a parked read: a wait for NetLink.loading; a page's data worker counts
  // its waits itself, data-worker.js waited)
  prepare(off, len, held = false) {
    const p = this.prepareNow(off, len);
    // (nor a media stream's: its reader's misses are no load — counted as one, they silenced its own read-ahead, the
    // movie read a round trip at a time)
    if (p && held) this.b.noteWait(this.path); // (a wait for the file's whole fill too: laterNext)
    if (!p || !held || this.b.isMedia(this.path)) return p;
    const tok = this.b.net.wait();
    return p.finally(() => this.b.net.waitEnd(tok));
  }
  prepareNow(off, len) {
    const end = Math.min(off + len, this.len);
    if (off >= end || typeof fetch !== 'function') return null;
    // (inside the block of the last read, in hand: here — the read itself notes it)
    if (this.memoBlock && off >= this.memoIndex * BLOCK && end <= this.memoIndex * BLOCK + this.memoBlock.length && readFast()) return null;
    this.note(off, end);
    // (on a link that is not fast a file read whole goes by pieces too, its next bytes fetched past the read by the
    // link's measure: whole blocks of 1-4 MiB would hold the game up for seconds)
    const fast = this.b.net.fast(), sequential = off === this.lastEnd, bulk = fast && sequential && this.run + (end - off) >= STREAM_BYTES;
    let missing = false;
    for (let bi = Math.floor(off / BLOCK); bi * BLOCK < end && !missing; bi++) {
      if (this.b.peekBlock(this.path, this.len, bi, this.mtime)) continue;
      if (bulk) { missing = true; break; }
      for (let c = Math.floor(Math.max(off, bi * BLOCK) / CHUNK), e = Math.floor((Math.min(end, (bi + 1) * BLOCK) - 1) / CHUNK); c <= e; c++) if (!this.b.hasPiece(this.path, this.len, this.mtime, c)) { missing = true; break; }
    }
    if (missing && this.wholeFirst()) return this.b.fetchAhead(this.path, this.len, this.mtime, 0, this.len, false, 0);
    const extra = !fast && sequential ? this.b.net.demandExtra(Math.min(this.run + (end - off), BLOCK)) : 0;
    return missing ? this.b.fetchAhead(this.path, this.len, this.mtime, off, end, bulk, extra) : null;
  }
  /**
   * The first read of a small file that misses fetches the whole file: a loader that opens a file reads all of it (a
   * W3D model its chunk table at the end first, then the chunks), each 64 KiB piece a round trip of its own the game
   * waits for, and the background fetching the whole block again after the piece — two requests per file at least,
   * ~900 files in Age of the Ring's Create-a-Hero load. Small: one block at most, and no more than the link carries in
   * DEMAND_SECONDS (NetLink.demandExtra: on a thin link only files of a few pieces). Off by default; ?dbg=ORTHROS_WHOLE_FIRST=1: on.
   */
  wholeFirst() {
    // (not on a fast link: there the block follows the piece in the background at once — noteMiss — and a round trip is
    // short; a whole file asked for a header read only made the game wait for its bytes)
    if (this.lastEnd !== -1 || this.len > BLOCK || this.len <= CHUNK || this.b.net.fast()) return false;
    // (off by default: no gain measured on a thin link, 298 vs 301 s; ?dbg=ORTHROS_WHOLE_FIRST=1 to try it)
    const v = globalThis.ORTHROS_WHOLE_FIRST; if (v === undefined || v === '' || Number(v) === 0) return false;
    return this.b.net.demandExtra(this.len) >= this.len;
  }
  /** `into`: where the bytes go when the caller owns a destination of `len` bytes (guest memory: no second copy) */
  read(off, len, into) {
    // (frame accounting: a game file read — its network part is `net`; from guest code only a sample of them is timed)
    const kind = acct.ioTimed();
    if (!kind) return this.readNow(off, len, into);
    const ap = acct.enter(ACCT.io), a0 = acct.acc[ACCT.io];
    try { return this.readNow(off, len, into); } finally { acct.ioEnd(ap, a0, kind); }
  }
  /**
   * A read of [off, end) answered elsewhere — the emulator's copy of the blocks in shared memory (data-link.js, the
   * data worker replays it: data-worker.js w32Drain) —: its bookkeeping as readNow's, without the bytes: the learned
   * order's position, the read counters and log, the sequence and stream detection, the read-ahead it starts, and the
   * whole blocks wanted in the background for the blocks it read from their pieces (readPieces). `whole(index)`: the
   * block is whole where the read was answered (not wanted again).
   */
  seen(off, end, whole = null) {
    end = Math.min(end, this.len);
    if (off >= end) return;
    const sequential = this.track(off, end), fast = this.b.net.fast(), bulk = sequential && this.run >= STREAM_BYTES;
    for (let bi = Math.floor(off / BLOCK); bi * BLOCK < end; bi++) {
      if (this.b.peekBlockHere(this.path, this.len, this.mtime, bi) || whole?.(bi)) continue;
      this.b.wantAfterPieces(this.path, this.len, this.mtime, bi, bulk && fast ? 3 : sequential ? 2 : 0);
    }
    if (sequential && (this.run >= STREAM_BYTES || (!this.b.net.fast() && this.run >= CHUNK))) this.b.readAhead(this.path, this.len, this.mtime, end, this.run / Math.max(0.25, (performance.now() - this.runT0) / 1000), this.runReads, end - this.runFrom);
  }
  /** readNow's bookkeeping of a read of [off, end) (see seen): whether it follows the previous one. */
  track(off, end) {
    this.note(off, end);
    this.b.reads.bytes += end - off; if (this.video) this.b.reads.videoBytes += end - off;
    // (the read log keeps each 64 KiB piece's first read: a read inside the piece the last one reported is not reported
    // again — most of a loader's small reads)
    if (this.b.onRead) { const c0 = Math.floor(off / CHUNK), c1 = Math.floor((end - 1) / CHUNK); if (c0 !== this.readC0 || c1 !== c0) { this.readC0 = c1 === c0 ? c0 : -1; this.b.onRead(this.path, off, end, this); } }
    const sequential = off === this.lastEnd;
    this.lastEnd = end;
    // bytes read in sequence so far: a bulk read (loading a file whole) fetches whole blocks ahead synchronously; a
    // stream read a little at a time (audio, video while playing) goes by pieces, its next blocks in the background
    this.run = sequential ? this.run + (end - off) : 0;
    if (!sequential) { this.runT0 = performance.now(); this.runFrom = off; } // (the run's start: its reading rate and offset, see readAhead)
    // (a stream: many reads in sequence — a movie, music; an archive entry loaded in one go is not, and a read elsewhere
    // in the file ends it)
    this.runReads = sequential ? (this.runReads ?? 0) + 1 : 0;
    // (the backend's latest reader: a queued whole block of a file read whole drops once it moved away, see readAheadParts)
    const rd = this.b.reader; if (rd.path !== this.path || !sequential) rd.runs++; rd.path = this.path; rd.end = end;
    if (this.run >= STREAM_SKIP && this.runReads >= STREAM_READS) this.b.streams.add(this.path);
    else if (!sequential && this.b.streams.size) this.b.streams.delete(this.path);
    return sequential;
  }
  readNow(off, len, into) {
    const end = Math.min(off + len, this.len);
    if (off >= end) return new Uint8Array(0);
    const sequential = this.track(off, end);
    const out = into && into.length >= end - off ? into : new Uint8Array(end - off);
    const fast = this.b.net.fast(), bulk = sequential && this.run >= STREAM_BYTES;
    let pos = off;
    const memoOn = readFast();
    while (pos < end) {
      const bi = Math.floor(pos / BLOCK), bo = pos - bi * BLOCK;
      // (the block of the last read still in hand — blocks never change —: no key built, no cache lookup, no LRU move
      // for the reads that follow one another inside a block, the common case of a loader's small reads)
      if (memoOn && bi === this.memoIndex && this.memoBlock) {
        const m = this.memoBlock, n = Math.min(end - pos, m.length - bo);
        if (n <= 0) break;
        if (n === 1) out[pos - off] = m[bo]; else out.set(m.subarray(bo, bo + n), pos - off);
        pos += n;
        continue;
      }
      // (one read that covers several whole blocks none of which is here — a file read whole in one call, as a program
      // image is loaded —: those blocks in one request, as the game waits for all of them anyway; one round trip instead
      // of one per block — BFME 1.08's 16 MB executable through a 75 ms link: 16 requests, 2.6 s before)
      if (bo === 0) {
        const n = this.b.missingBlocks(this.path, this.len, this.mtime, bi, end);
        if (n >= 2) { this.b.block(this.path, this.len, bi, n, this.mtime); this.b.stats.coalesced = (this.b.stats.coalesced ?? 0) + 1; }
      }
      // a random read of a block not here yet: only its pieces now (the block follows in the background); on a link
      // that is not fast a file read whole too, with what the link carries in a moment past it (see prepare)
      if ((!bulk || !fast) && !this.b.peekBlock(this.path, this.len, bi, this.mtime)) {
        const stop = Math.min(end, (bi + 1) * BLOCK);
        const extra = !sequential ? 0 : fast ? Math.min(this.run, STREAM_WINDOW) : this.b.net.demandExtra(Math.min(this.run, BLOCK));
        if (this.b.readPieces(this.path, this.len, this.mtime, bi, pos, stop, out, pos - off, sequential ? 2 : 0, extra)) { pos = stop; continue; }
      }
      const blk = this.b.block(this.path, this.len, bi, sequential && fast ? 4 : 1, this.mtime);
      if (memoOn) { this.memoIndex = bi; this.memoBlock = blk; }
      const n = Math.min(end - pos, blk.length - bo);
      if (n <= 0) break;
      out.set(blk.subarray(bo, bo + n), pos - off);
      pos += n;
    }
    // (a file read whole: its next blocks on their way before the reader gets there)
    if (pos === end && (bulk || (!fast && sequential && this.run >= CHUNK))) this.b.readAhead(this.path, this.len, this.mtime, end, this.run / Math.max(0.25, (performance.now() - this.runT0) / 1000), this.runReads, end - this.runFrom);
    return out.length === pos - off ? out : out.subarray(0, pos - off);
  }
  write() { return 0; }
  truncate() {}
  close() { if (this.closed) return; this.closed = true; this.memoBlock = null; this.b.noteClose(this.path); }
}
