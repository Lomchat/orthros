# Start-up and first use

What Orthros does so that a game reaches its menu sooner and does not stall the first time it uses something. All
of it is generic (nothing names a game) and each part can be switched off.

## Shared first-launch profile (`src/shared/profile-seed.js`)

Some games do a long piece of work on their very first launch only — while no settings file exists in the user
profile they measure the machine, build caches, choose detail levels — and skip it at every later launch (BFME2 and
RotWK: ~70 s of computation before the first frame under Orthros). A player's browser starts with an empty emulated
profile (`C:\Users\Player`), so every new player paid it.

- **What that work was: a benchmark for a processor the game does not know (found 2026-12-24).** The SAGE games choose a
  detail level at a start without one saved; they look the processor up in a table (vendor, family, model, clock) and, when
  it is not there, time it with BYTEmark, linked into the executable (BFME1: 0xc73da0, called from 0xb17880 when the
  processor type is unknown): ten tests — sorts, bit fields, software floats, Fourier, an assignment problem, IDEA, Huffman,
  a neural net, LU — each repeated for a fixed *real* time, ~50 s on any machine. Orthros' CPUID said Core 2 (family 6,
  model 15: 2006, after their tables); it now says Pentium 4 (family 15, `src/cpu/interp.js` `defaultCpuid`), what its
  cache descriptors (leaf 2) and its 3 GHz already said, and the benchmark does not run. A start on an empty profile, Node,
  real clock, both identities at the same time (`?dbg=ORTHROS_CPUID=core2`: the former), to the first Direct3D frame: BFME
  1.08 146.9 → 12.2 s (330.6 → 11.2 G guest instructions), RotWK 2.02 147.2 → 14.8 s (273.0 → 14.5 G), Age of the Ring
  233.7 → 101.4 s (363.0 → 89.8 G: its own data, read at every start); the same detail level written, `AudioLOD` High
  where the benchmark, slowed by the machine's load, had said Low. The seed below still saves a new player the settings'
  other defaults; it no longer stands between them and a minute of benchmark — nor does a version without a seed, a game
  folder of the player's own, a mod with its own settings folder. (A Node run on a profile whose `Options.ini` is not where
  the game looks — `startbench` does not apply `profileMoves` — measured that benchmark too.)
- **Learning.** A session whose profile was empty at start watches it. At the first click that finds files in the
  profile (the game reached a screen the player acts on, its first-launch work written), or at the first character
  typed (whatever is there then), it takes a snapshot of the profile's small files: not under `Temp`, ≤ 64 KiB each,
  ≤ 128 KiB and 32 files in all (saves, previews and caches stay out). The snapshot is taken as the input arrives,
  before the game sees it: nothing the player types is in it. Once the session has gone on (600 more frames over at
  least a minute: not a launch that failed), it is posted to `POST /api/profile-seed/<manifest>` with the game
  language and the session id.
- **Consensus.** The server keeps, per manifest and game language, the distinct sets reported (identified by
  content) with the sessions that reported each. A set is offered only once `--profile-seed-quorum` distinct reporters
  (default 2) reported it identical — the most reported one wins. A reporter is a client address (behind the reverse
  proxy the first `X-Forwarded-For` hop, kept hashed): one client cannot make up the quorum with invented session
  ids; on a loopback connection without a proxy header (harness, local server) it is the session id. Identical files from independent sessions are the
  game's defaults, not one player's data. Bounded: 16 sets per manifest (least recently reported out), 32 session
  ids per set. Stored in `<learn dir>/profileseed-<manifest>.json`; a server without this feature ignores the file,
  and the page asks for it only when `/api/config` says `profileSeed: true` (old pages and servers keep working).
- **Canonical sets** (`tools/ops/profile-seed-make.mjs`, `<learn dir>/seedcanon-<manifest>.json`). What a first-launch
  benchmark writes depends on the emulated machine's speed (the load of the machine running it, the instrumentation:
  two runs wrote `AudioLOD = High` and `Low`), so independent players rarely report identical sets and the quorum
  rarely forms (live data, 2026-10-21: one reporter per set after weeks, nothing served). An operator therefore makes,
  per version and game language, one set the server offers first, with no reporter and whatever sessions report since
  (a report only adds a candidate to the learned sets). The tool iterates the catalog (no game named): `plan` lists every
  Win32 version × declared language and what the learn directory holds; `make` runs `--runs` first launches with an
  empty profile through the browser slot guard (`headless.mjs --profile-seed 0 --profile-dir`), compares their seed
  files and writes them when they agree (`--accept first`: the first run's); `put` takes a profile directory (a run's,
  possibly edited by hand: the settings it carries become every new player's default), `promote` a learned set,
  `show` / `remove`. The server reads the file again when it changes (no restart). The snapshot key's seed part is
  the served set's key: shared snapshots made with another seed are made again.
- **Use.** A session whose profile is empty (first launch in this browser) asks
  `GET /api/profile-seed/<manifest>?lang=<game language>` (3 s at most) and writes the files before the game starts;
  they are then saved to OPFS like the game's own. It does not learn (only unseeded first launches teach).
- **Off:** manifest compat flag `"profileSeed": false` (nothing offered nor learned for that game), `?profileseed=0`
  (page), `--profile-seed 0` (harness).

The files are the game's own output under Orthros (e.g. its options file with the detail level its first-launch
benchmark chose on the emulated machine); a player can change them in the game's options as usual.

## Profile moves (`src/vfs/profile-moves.js`, manifest `profileMoves`)

A manifest change can move where a game keeps its files in the player's profile — typically a registry value its
installer writes, added to the manifest later (BFME1's `UserDataLeafName`: without it the game wrote `Options.ini`,
saves and replays straight into `AppData\Roaming`; with it, into `AppData\Roaming\My Battle for Middle-earth Files`,
as on Windows). Players who played before would lose their settings and saves. The manifest then declares
`"profileMoves": [{ "from": "AppData/Roaming", "to": "AppData/Roaming/My Battle for Middle-earth Files" }]`
(optionally `names`: only those entries of `from`):

- **When.** At every start, once the profile is assembled and before the game sees it: the page's worker after the
  browser's copy (OPFS) — into which the account's copy was restored before (`cloud-sync.js` `pull`) — the harness's
  `--profile-dir` files and a shared first-launch profile (a set learned before the change is moved like the rest);
  the Node runner (`src/server/cli.js`) on its save folder. Every entry of `from` but the folder holding `to` goes to
  `to/<name>`, folders merged.
- **Never destructive.** A file whose new place already holds one stays at the old place (the new place's is the
  game's own, newer). **Idempotent** without a marker: once moved there is nothing left to move; a later start does
  nothing (the profile the game sees is its files alone).
- **Kept everywhere.** The moves are recorded as changes of the profile (`MemBackend.changes`; `rmdir` added for the
  emptied folders, keeping their original-case name): the browser's copy follows at the first flush
  (`src/vfs/profile-opfs.js`: the files written at their new place first, then removed from the old one — only once
  every write succeeded, what failed kept for the next flush, so a closed tab or a failed write never leaves a save in
  neither place —, folders removed after their files), the worker then says `profile-changed` and the page sends
  the moved profile to the account (a push from the parent it restored: no conflict). Another device restoring an
  older copy moves it the same way.
- **Snapshots.** A snapshot key includes the manifest (the registry seeded from it): the change that needs a move
  makes every snapshot of the version stale (player's and shared: made again). The moves run before the profile's
  `seen` record starts, so a snapshot taken afterwards checks the new layout.
- **What the server keeps.** Shared first-launch sets (`profileseed-*.json`, `seedcanon-*.json`) made before the
  change still carry the old paths: harmless (moved at the client), but the canonical ones should be made again with
  `tools/ops/profile-seed-make.mjs` so new players' profiles, and the snapshot key's seed part, match the new layout.

## Translated code kept across sessions (`src/cpu/jit/code-cache.js`)

The regions earlier sessions translated (the server's learned list, D056) are translated again at every launch by
the background translator (D058): ~27 000 regions, ~10 s of a core at each BFME2 start (~1.2 s of it compiling).
The background translator now keeps its translations in an OPFS file per game (`orthros-jitcache/<manifest>.bin`)
and reuses them at later launches:

- An entry is one region's WebAssembly body with what it was a function of. Before reuse the background worker runs
  the discovery pass on the code in memory now and requires the same entry and x87 mode asked, the same extent
  (blocks), the same code bytes there (compared byte for byte) and the same import slots holding the same fast-API
  thunks for the calls it runs inline. Its table index is the only other input: the body's one reference to it (the
  load of its next x87-mode version's slot, always a 5-byte LEB) is rewritten (`patchAltSlot`). The emulator's
  install then checks the bytes against memory as for any background translation.
- Code heat (`docs/jit-code-shape.md`: regions cut at cold exits, visit flags) is a translation input that varies by
  session and grows during one. It reaches a translation through two things only: the extent discovery finds (the
  cold edges cut — compared like any extent) and the blocks given a visit flag (those the heat does not know to have
  run). An entry is reused when it flags every block of it the heat of now does not know (`missHeat` otherwise);
  a block it flags that the heat learned since has its flag store sent to a byte never harvested (a "sink"), so
  the session reports the same blocks as a fresh translation would. (Until 2026-10-04 every heat answer the
  translation got was recorded and compared — branch sources included, which only matter through the extent: most
  "other heat" misses were entries that served.) Its visit flags are moved to the session's own flag bytes
  (`patchVisitSlots`, like the table index); a translation made when the flag area ran out is not kept. Batches
  translated under in-session options (`Jit.switchOpts`) are neither looked up nor kept. The learned entries skipped
  as blocks of an earlier region are those of the regions as cut by the heat of now: an entry a cut region no longer
  holds is translated on its own (a server that forgot it as covered relearns it at its next miss).
- One shape per code: the learned heat only grows, so an entry whose code is in memory now (its own extent compared
  byte for byte) but whose shape the heat of now no longer gives (another extent, or a block it leaves unflagged that
  the heat does not know) would not serve again — the translation added for that region supersedes it (its record
  marked unused in place). Other code at the same address (another program loaded there) keeps up to 4 variants.
- Shapes brought up to the heat of the session's end (`bg-translate.js` refresh). The heat grows during a session
  (visit flags harvested every 10 s): a region translated at the session's start would get another extent at the
  next launch, under the heat this session taught, and be translated again while that launch starts. Once the heat
  grew and no batch came for a second (the learned regions in place), the background worker discovers again the
  regions it answered in the session — only those whose blocks or branch successors gained heat since — and keeps a
  translation of those whose shape changed (not installed; it supersedes the earlier shape): the next launch finds
  the shape its heat gives. Passes in 10 ms slices with as long a pause after each (half a core at most; batches
  answered between them), again each time the heat grew, 20 s apart at the soonest; their translations' visit flags
  point at the sink byte (relocated at reuse).
- Measured with heat (2026-10-04, `integ-1004`, phase scenarios, one persistent browser profile and learn directory
  per game reused across runs): RotWK 2.02 run 1 (no heat yet) 12 991 entries added; run 2 (heat of run 1: 24 887
  ranges) 2 665 reused, 5 830 other extent, 3 609 other heat, the cache full and stale, emptied and refilled; run 3
  (heat 27 122 ranges) 8 122 reused, 312 other extent, 240 other heat (the rest new entries). BFME2 run 2 (heat
  24 887 ranges): 1 714 reused, 5 299 other extent, 2 413 other heat, emptied as well — a first BFME2 session alone
  writes 198 MiB of the 256 MiB, so the second one fills it (review re-run: 1 713 reused, 5 272 other extent, 2 404
  other heat, same rendering in play). While the learned heat still grows the cache mostly missed; it served again
  once the heat settled. See "Translated code cache over a game's first sessions" below for the build that followed (B there).
- The cache key is a hash of the translator's own sources — the import closure of `bg-translate.js`, `jit.js` and
  `runtime.js`, fetched by the worker like the modules themselves — plus the translation options and the defaults they complete (`JIT_DEFAULTS`: layout, cold exits, region sizes...): any change to the
  translator or its options empties the cache. Instrumented translations (profiling, block counters) are not kept.
- Records appended (~7 KiB per region, 70 % of it WebAssembly: 30 000 BFME2 regions take ~205 MiB), a cut tail
  dropped at load; each record starts with a binary index (entry, x87 mode, extent, inline-API slots) — the only part
  read at load; its meta JSON is parsed at a hit — and holds the number of the last session that added or reused
  it. 256 MiB per game: an addition past it (up to 9/8 of it) asks for room at the next idle moment of the background
  worker (3 s without a batch: the learned regions in place), so that no batch waits for it; past 9/8 the room is made
  at once. Making room: the entries of earlier sessions no session used for longest are evicted down to 3/4 of the
  bound (never this session's: a session whose own entries fill the file stops adding), then the file is compacted in
  place (the live records moved over the unused ones, in file order; the header says a compaction is under way until
  it is done — one cut short, the tab closed, starts the cache over at the next load). A game update (other code at
  the same addresses) is handled the same way: its old entries stop being used and are evicted first. Only the index
  stays in memory, a record is read back on a hit; one tab at a time (the OPFS file is opened for exclusive
  synchronous access: another tab runs without it).
- **Off:** `?codecache=0`; harness runs use it only with a persistent browser profile (`--opfs`), `--code-cache 0`.

### Translated code cache over a game's first sessions (measured 2026-10-04)

A = `main` at 5d528a8 (heat answers per entry, emptied when full and stale), B = the build above (one shape per
code, refresh under the grown heat, LRU eviction and compaction, binary index). Per game, consecutive sessions
sharing one learn directory (a copy of the live one) and one browser profile (`--opfs`, the first-launch profile
copied), A and B series side by side on the shared server, started in alternated order (run 1: A first, 4 sessions;
run 2: B first, 6 sessions); startup scenarios (`bfme2-startup.txt`, `rotwk-startup.txt`, 200 s;
`vicecity-drive.txt`, 110 s) with a mark at 60 s. "Reused" = cache hits / lookups of the learned regions translated
at startup; "bg" = the background worker's time until the learned regions are installed (of which translating);
"installed" = when the learned code is all installed (s from the page start); "index" = the cache's index read at
load; "> 100 ms" = frames over 100 ms in the first minute. Two values: run 1, run 2.

| game, session | reused A | reused B | bg A (translating) | bg B (translating) | installed A | installed B | index A | index B | > 100 ms A | > 100 ms B |
|---|---|---|---|---|---|---|---|---|---|---|
| BFME2 2 | 7 %, 7 % | 91 %, 91 % | 11.8 (6.6), 12.4 (6.9) | 7.3 (1.2), 6.7 (1.2) | 14.9, 15.6 | 10.7, 9.9 | 754, 769 ms | 227, 243 ms | 109, 101 | 103, 91 |
| BFME2 3 | 58 %, 57 % | 97 %, 97 % | 8.0 (3.0), 8.9 (3.3) | 5.5 (0.4), 6.2 (0.5) | 10.8, 11.7 | 8.8, 9.2 | 351, 370 | 246, 254 | 92, 99 | 99, 100 |
| BFME2 4 | 97 %, 97 % | 98 %, 98 % | 5.7 (0.5), 6.0 (0.6) | 6.2 (0.3), 7.7 (0.4) | 9.3, 9.3 | 9.5, 11.2 | 636, 655 | 264, 298 | 97, 99 | 100, 89 |
| RotWK 2 | 13 %, 13 % | 82 %, 82 % | 10.9 (5.9), 9.7 (5.2) | 5.5 (1.4), 5.9 (1.5) | 14.9, 13.6 | 9.3, 9.9 | 701, 605 | 158, 165 | 67, 65 | 74, 70 |
| RotWK 3 | 25 %, 23 % | 95 %, 95 % | 8.7 (4.5), 9.9 (5.0) | 4.7 (0.5), 5.5 (0.6) | 11.8, 13.1 | 8.4, 9.3 | 148, 142 | 225, 236 | 71, 67 | 69, 77 |
| RotWK 4 | 91 %, 90 % | 98 %, 98 % | 5.6 (1.1), 6.1 (1.3) | 6.1 (0.4), 6.0 (0.4) | 9.6, 9.9 | 10.0, 9.7 | 549, 556 | 262, 294 | 69, 75 | 71, 67 |
| Vice City 2 | 18 %, 18 % | 73 %, 71 % | 4.2 (2.4), 4.2 (2.4) | 2.8 (1.1), 3.0 (1.2) | 11.0, 10.9 | 10.9, 11.0 | 194, 186 | 83, 76 | 25, 22 | 22, 23 |
| Vice City 3 | 79 %, 74 % | 91 %, 95 % | 2.8 (1.0), 2.7 (1.0) | 2.8 (0.7), 2.2 (0.4) | 10.9, 10.8 | 11.0, 11.0 | 394, 412 | 143, 127 | 21, 19 | 20, 24 |
| Vice City 4 | 81 %, 86 % | 96 %, 96 % | 2.8 (1.0), 2.6 (0.8) | 2.2 (0.3), 2.2 (0.3) | 11.0, 10.9 | 11.0, 11.0 | 454, 425 | 133, 128 | 20, 22 | 22, 19 |

- The first session (no cache yet) is alike: BFME2 26 400-26 600 regions added (189-198 MiB), installed at 18.6-24.6 s
  in both builds (load-dependent); B's refresh passes then discover again the touched regions and keep the shapes the
  grown heat gives (BFME2 21 000-22 000 shapes, 18-20 s of the background worker over the 200 s, at most half a core;
  RotWK ~16 000, 12-13 s; Vice City ~4 000, 4.4 s), frames > 100 ms in the first minute 76, 65 (A) / 83, 62 (B) for
  BFME2, 63, 61 / 63, 57 for RotWK, 31, 40 / 30, 37 for Vice City.
- The second session reuses 71-91 % instead of 7-18 %: the background worker's translating time is divided by 4-6
  (BFME2 6.6-6.9 → 1.2 s, RotWK 5.2-5.9 → 1.4-1.5 s) and the learned code is installed 4-5 s earlier for BFME2 and
  RotWK (14.9-15.6 → 9.9-10.7 s, 13.6-14.9 → 9.3-9.9 s); A reaches B's level only at its fourth session. Vice City's
  learned code is installed at ~11 s in both (its install waits for other startup work, not for the translations).
- Index read at load 2.5-5 times faster (binary index; meta JSON at a hit): 130-300 ms instead of 350-770 ms for
  200-250 MiB files.
- Frames over 100 ms in the first minute: no difference beyond the runs' spread (the startup stalls are elsewhere).
- Size: A's second session empties the file (full and stale: BFME2 85 MiB and RotWK 13-17 MiB left after it); B never
  empties it. At the bound (BFME2 run 2 session 4, RotWK run 2 session 6) 3 369 and 1 249 entries of earlier sessions
  were evicted and the file compacted at an idle moment of the background worker (950 ms and 1 010 ms there, at most
  ~1 s per compaction in all runs), back to ~195 MiB; the next sessions still reused 99-100 % (BFME2 sessions 5, 6:
  25 417 / 25 608 and 25 548 / 25 668). Vice City's run 2 compacted at session 4 without evicting (superseded shapes
  only: 238 → 131 MiB, 679 ms), 96-98 % reused after.
- Rendering: the same screenshots in play (pause menu over the skirmish map) for A and B sessions 3.

## What a phase will use, prepared ahead (learned lists, D056/D058)

The server learns per manifest, in the order sessions first needed them (time since the page started, the earliest
over sessions — so menu, then map load, then play), the game file blocks read (`/api/prefetch`), the GL programs
built at a draw (`/api/programs`) and the entries of the regions translated at a miss (`/api/regions`). A new session
downloads the blocks in the background while the network is idle (the game's own reads first), compiles the programs
a few per frame without waiting for them, and has the background worker translate the regions on another core: what
a later phase needs is ready when that phase comes, without taking the game's thread. A game's dependencies (a game
mounted beside it, e.g. an expansion's base game) have lists of their own, learned from the reads of every game
mounting them.

- **Learned GL programs and translator changes** (`program-id.js`). The programs are Orthros' own GLSL: a change of
  the translators makes the learned sources useless. A fixed-function program over an FVF layout (`ff:f<fvf>:…|ff:…`
  keys, BFME1's 127 of 134) is built from its key alone (`ffProgramFromKey`, the draw path too), so a session rebuilds
  learned ones with its own translator. Every other entry carries the `PROGRAM_GLSL_VERSION` of the session that built
  or took it; a session asks `/api/programs/<manifest>?v=<its version>` and gets only those of its version (plus,
  for a few sessions, entries from before versions existed). `tests/program-version.test.js` hashes the GLSL of a
  fixed corpus: a translator change that alters it fails until the version is raised. Measured (framebench
  `--programs`, BFME1 menu, the live list of Oct 1): programs built at a draw 51 → 8, learned ones taken 1 → 44.

- **Learned entries that are blocks of an earlier learned region** (`bg-translate.js`, `Jit.bgInstallNow`). The JIT
  enters a region at any of its blocks (block hash), so a learned entry that is a block of a region installed before
  it was always dropped at install — after being translated (and, with the cache, stored). Sessions that reach code
  at different points learn such entries in numbers: 45 % of RotWK's and 42 % of Vice City's learned lists. The
  background worker now skips an entry that is a block of a region it translated before in the session (no
  translation, nothing cached); an entry whose covering region the emulator did not install (its code changed, or it
  was translated on the game thread first) is asked again once; and the worker reports the skipped entries to the
  server, which forgets them (`covered` in the POST; older servers ignore it, the file format is unchanged): their
  room in the 40 000 entries served goes to regions of later phases.

- **Borrowed entries** (`server.js` borrowedFor, 2026-10-23). A version's order holds only what its own sessions
  read: a phase none of them reached yet (a first map load after a new release, or after its order was pruned) is read
  on demand, one parked read after another. /api/prefetch now appends to the version's own order what the other
  versions' sessions read of the files it shares with them — the same file on disk (device, inode, size, time) under the
  same path: a game's versions over one base, the version another game mounts (RotWK's BFME II 1.06) —, in their own
  order, each file block once (the version's own entry first), flag 0: never in the launch set, after every entry of
  its own (at most 4096, `ORDER_MAX` in all: 24 576, 8 192 until 2026-12-25), so it comes with the network idle in the menus. Only a version
  some session marked playable borrows (the flags keep the borrowed entries out of its launch set). Made again a
  minute later at most; `--no-learn-borrow` turns it off. What it adds to a first launch with the live orders of
  2026-10-23: RotWK 2.02 +21 MiB of pieces for its own files (from 2.01) and +159 MiB for BFME II 1.06's (from 1.09),
  BFME II 1.09 +79 MiB (from 1.06), BFME 1.08 +225 MiB (from 1.03 and the original release).

### The translator follows the game (2026-12-25)

After a restored machine (docs/snapshot.md: its translated code is not kept) the background translator began again at
the head of the learned list — what the game's start needed, behind it by then — while the game thread translated what
it met itself. Measured from machines kept at the start of a map's load (startbench `--snap`, `--miss-report`): the
entries met were 7 000 / 14 000 / 40 000 places (p10 / p50 / p90, RotWK) ahead of the translator. Now:

- **`src/cpu/jit/region-feed.js`** (`RegionFeed`): the entries met before their translation (`Jit.missed`) say where in
  the learned order the game is; the next batches come from there on, then from the order's start. Offline, on the
  recorded demand of three games: −35 to −45 % misses at the same translator speed; neighbours in address instead of
  in time were worse.
- **`src/cpu/jit/translator-pool.js`** (`TranslatorPool`): three translators from 12 hardware threads on, two from 6,
  else one (`?dbg=ORTHROS_TRANSLATORS=n`). An address always belongs to the same one (its covered blocks, its OPFS cache
  file `<manifest>~<n>.bin`, the first keeps the former name; the 256 MB bound is shared).
- **The cold tier** (`Jit.runColdNow`): a callee met is asked for at once (it was once its caller's translation had come
  back and run); the address after a call belongs to the caller's entry (it was an entry of its own: 60 % of what was asked,
  mostly thrown away as covered); code whose translation is on its way goes on being interpreted up to 16 000
  instructions (`COLD_LIMIT_ASKED`; 1 500 before a translation on the game thread, ~3 ms each on a restored machine),
  its slice ended every 1 500 so that the answer comes in; the VM returns to the event loop after 2 ms while answers are
  due (`Jit.coldDue`, as for file reads); a batch of the cold tier passes the learned ones, even one begun
  (`urgentFirst` in bg-translate.js: a region translated, or one compiled, between two looks). Median answer: 37 → 15 ms.
  It refuses an instruction writing a page that holds translated code (reads of one are free), and takes MOVS / STOS when
  every page of their ranges is ordinary memory, the REP forms in one bulk operation (`Jit.coldString`; 2026-12-25:
  translations on the game thread over a map load and its loading screen, RotWK 192 → 55 and 0.47 → 0.29 s, AotR
  177 → 38 and 0.38 → 0.26 s; what is left is mostly entries that reach their 16 000 instructions before the answer.
  64 000 instead was tried: less translation, more interpretation, no gain).
  Five pairs of kept-machine runs, load + loading screen, game thread: translation −0.31 s on both games,
  interpretation +0.17 s (the copies are counted there now), together −0.15 s.

Game thread, translation + interpretation (startbench `--cold`, real clock, arms at once, server load 35-60):

| from a kept machine | before | feed | 3 translators | both | + cold tier |
|---|---|---|---|---|---|
| RotWK, map load + loading screen | 8.8 s | 7.2 s | 6.2 s | 4.6 s | **2.6 s** |
| AotR, the same | 13.0 s | 10.3 s | 7.8 s | 6.5 s | **2.6 s** |
| BFME1, map load | 7.8 s | | | | **2.3 s** |

BFME1's whole load 24.7 → 19.6 s, AotR's load and loading screen 46.4 → 25.0 s (single runs). What it does not change:
play, once the learned regions are in.

Memory: a learned list holds every session's code (24 000-44 000 entries) and one session runs about 16 % of what is
translated from it. RotWK, 28 000 regions in: 370 MB of machine code and ~500 MB of data more than without a list. No
order of the list found the useful ones (translating only within 100 to 2 000 places of the misses still made 60-95 % of
it). On a machine that reports 4 GB or less (`navigator.deviceMemory`), one translator, and the learned regions are
compiled when they first run instead of ahead (`bgCompile: 'asked'`; the cold tier's are): −170 MB of machine code, −6 s
of background work, map load + loading screen ~11 % longer (that is why others keep compiling ahead). `--feed-in-order` and `--translators 1` are the former behaviour in startbench.

What an order can and cannot give (2026-12-25, the same kept machines, two translators; the regions a run needs recorded
by installing each learned region only when the game first came to it: 4 700-4 900 of 28 300 for RotWK, 6 200-6 400 of 30 500
for AotR). Offline, the recorded demand against the translators' recorded speed, entries met before their translation
during the map load / the loading screen:

| order | RotWK | AotR |
|---|---|---|
| the list from its start | 1 933 / 3 281 | 2 181 / 464 |
| the feed as it is | 1 467 / 1 003 | 1 488 / 214 |
| the same, windows of 64 places, then up to 500 | 1 491 / 1 593 | 1 492 / 172 |
| entries three sessions or more reported last | 1 501 / 1 176 | 1 360 / 154 |
| nothing but the 500 places after a miss (never the rest) | 1 467 / 1 003 | 1 488 / 266 |
| a perfect order | 87 / 0 | 60 / 0 |

So the translators are fast enough; the list does not say what comes next. Nothing known beforehand tells the needed entries
well enough: 28-34 % of those one or two sessions reported are, 10-15 % of those three or more did; never translating the rest saves
7 to 14 % of the work, and would leave a machine kept at a menu, where nothing is missed, with nothing translated ahead.
Tried in the JIT and dropped: learned regions registered at their first run only (the game's thread gains nothing: 850 → 860-990 ms
of installs for RotWK, 830 → 810-910 for AotR), and their blocks left to the live regions that hold them (installs −8 to −22 %, but
9 to 22 % more misses in five pairs of five).

What does tell them is **an earlier run from the same kept machine**: the ~10 800 entries it needed or met, in that order,
instead of the whole list (`--regions` with such a file), three pairs a game:

| map load + loading screen | RotWK, whole list → recorded one | AotR |
|---|---|---|
| entries met before their translation (whole run) | 4 530, 6 140, 4 540 → 1 850, 2 520, 2 190 | 4 060, 4 260, 4 270 → 2 800, 2 600, 2 460 |
| resident memory of the process at the end | 1 615, 1 617, 1 577 → 1 101, 1 144, 1 143 MB | 2 088, 2 047, 2 091 → 1 584, 1 511, 1 573 MB |
| translation + interpretation (one pair, the others under a load of 75) | 2.13 → 1.41 s | 1.99 → 2.11 s |
| installs (the same pair) | 0.73 → 0.37 s | 0.91 → 0.43 s |

That is the best case: the run measured does what the recorded one did. The recorded list ahead of the whole one, instead of alone, gave
none of it (one pair: 2.13 → 2.10 s, the same memory). Not built: it needs the server's snapshot jobs to record the list, and
a measure of a session that plays something else (another map, another faction), whose code comes by the cold tier only.

### Why RotWK 2.02 and BFME II waited for data in the bench suite of 2026-10-23 (measured the same day)

The live baseline's first launches (`--suite all`, fresh browser) waited 1.5 / 4.3 / 1.7 s for game data in RotWK's
load, loading screen and play, BFME II 0.8 / 2.9 s in its load and loading screen. Every read that waited was missing
from the learned order (`?netlog=1`: learned rank `-` for all of them): no session of either version had loaded a map
with its order as it was. BFME II's map load had been learned in its mask-less entries, which the prune of 2026-10-21
(`tools/ops/learn-prune.mjs --write`) dropped (its backup holds 225 of the 230 blocks the menu-only run below waited for;
the tool now drops a mask-less entry only when proven stale, docs/slow-network.md "Mask-less learned orders");
RotWK 2.02's order (and BFME II 1.06's, which RotWK mounts) had only been taken to the menu (the snapshot jobs' and
launch sessions). The baseline session itself taught them: a fresh browser on a copy of the live learn directory of
the same morning (the baseline and one more session learned) waited 0 / 17 / 31 ms (RotWK) and 14 / 73 / 230 ms
(BFME II) in those phases; the learned orders then hold 97 % of the blocks the menu-only runs waited for. Map-load
reads repeat from one session to the next (the same map); what does not is reads of play (sounds, textures of what
comes into view: rank `-` in every run). Measured with the orders cut to their launch set (the state of the baseline)
— `tools/bench/bench-suite-check.mjs --suite <bench> --gl-discard --query netlog=1 --log <file>`, a server of this tree on a
copy of the live learn directory and br-cache, two runs side by side on the shared server (load 17-31):

| bench (orders cut to the launch set) | map load (load + loading screen) | data waits there | frames > 100 ms there |
|---|---|---|---|
| rotwk-short, the full orders (reference) | 15.0 s | 17 ms | 16 |
| rotwk-short, cut: own only (`--no-learn-borrow`) | 21.2, 21.7 s | 7 436, 7 034 ms | 37, 37 |
| rotwk-short, cut: borrowed from BFME II 1.09 | 20.3, 19.9 s | 4 632, 4 771 ms | 39, 34 |
| bfme2-short, the full orders (reference) | 17.7 s | 87 ms | 38 |
| bfme2-short, cut: own only (`--no-learn-borrow`) | 24.5, 24.9 s | 3 796, 4 236 ms | 49, 51 |
| bfme2-short, cut: borrowed from BFME II 1.06 | 21.5, 21.0 s | 1 860, 1 965 ms | 45, 43 |

(RotWK: its own order and BFME II 1.06's cut, BFME II 1.09's whole; BFME II: its order cut, 1.06's whole.) Other
predictions of these reads measured on the same logs and left aside: the blocks next to each missed one (±2 blocks)
would have held 18-25 % of the waited time for 520-630 extra MiB; the whole archives (wantWhole) are GBs.

## Learned code shared by content (`src/server/code-share.js`, 2026-11-12)

The learned heat and region entries above are recorded per version, by module name and offset. The same code bytes
appear in many versions: msvcr71.dll, mss32.dll and the Miles plugins are the same files in BFME, BFME II, RotWK and
Age of the Ring, and four versions run the same executable code under other names and files (compared page by page,
by RVA, from the files' bytes: RotWK 2.01 `game.dat` against RotWK 2.02 `lotrbfme2ep1.exe` 1 994 of 1 999 code pages
identical, BFME II 1.09 `game.dat` against them 1 994-1 996, Age of the Ring's `rotwk/game.dat` 1 977-1 979 — a patch
changed a few pages, a launcher renamed the game; BFME II 1.06 `game.dat` is another build, 0 pages in common). What one
version's sessions learned about a module now serves every version whose modules hold the same pages, from its first
session.

- **Identity: a page of code.** Every module named in a version's learned data is resolved to its file in that
  version's tree (beside its executable, in its working folder, at its root, else the shallowest file of that name —
  Miles' plugins under `mss/`); its image is cut into 4 KiB pages by RVA from the file's bytes — before relocation and
  before the manifest's `patches`, so a DLL loaded at another base or a patched executable has the same pages — and each
  page is identified by a hash of its bytes (SHA-1, 64 bits kept; a page of one repeated byte — zeroes, padding — is
  never an identity). A whole-module hash would miss the four SAGE executables above; a page also matches at another
  RVA (code moved by whole pages).
- **Lending.** For a version, each page of its modules whose hash a page of another version has with learned data
  receives that page's heat ranges (clipped to the page) and region entries, moved to the page's RVA in this version's
  module. A source page lends to one module of the version, its executable first, then the modules its own sessions
  named: RotWK 2.02 keeps 2.01's `game.dat` in its base beside its `lotrbfme2ep1.exe`, the same code — lent to the one
  it runs, not twice (entries for a module never loaded would take room in the served list).
- **Served with the version's own data, which stays the record.** `/api/heat/<manifest>` answers its own ranges and
  the lent ones merged per module (heat only grows across a version's sessions, which differ in what they play as much
  as versions do: the lent ranges are merged like another session's); `/api/regions/<manifest>` its own entries first
  (as before: by first use, the earliest 40 000), then the lent entries it lacks by their first use where they were
  learned, up to 40 000 in all — on a first session they are the whole list. The POSTs, the files (`heat-*.json`,
  `regions-*.json`) and every tool reading them are unchanged: nothing to migrate, nothing lost; the shared view is
  derived from them (index made 20 s after the start, again after 10 minutes at a request; ~0.1 s, the first one ~1.3 s
  with the pages hashed — once per file — and the trees listed; ~65 ms per version lent). The client is unchanged: it
  applies heat per loaded module name at its load base and translates the entries ahead as before.
- **Always a hint.** Heat only chooses a region's extent (exact whatever it says); a lent entry is translated ahead
  and installed only when the code bytes in memory are those it was translated from, like any learned entry.
- **Off:** `--no-code-share` (server), `?share=0` on a request (its own data only). Not shared: the browser's code
  cache (OPFS, per version — a file per game would need a shared bound; its entries are checked byte for byte, so it
  could be shared later), GL programs (not code: their own keys). `tools/dev/code-share.mjs <manifest> --learn <dir>
  [--own 0]` writes what a server would serve (`--own 0`: a first session's view) as files for `startbench --heat
  --regions`.

What the other versions predict of a version's own learned data (the live learn directory of 2026-11-12, each version's
own data left out): RotWK 2.01 — 99.8 % of its own heat bytes in `game.dat`, 99.8-100 % in the DLLs, 16 983 of its
23 732 `game.dat` entries; RotWK 2.02 — 97.2 % of `lotrbfme2ep1.exe`'s heat, 24 065 of 35 040 entries; BFME II 1.09 —
98.7 %; Age of the Ring — 84.9 % of `game.dat`'s heat, 15 728 of 30 146 entries; BFME 1.08 (the same `lotrbfme.exe` as
the original release and 1.03, learned separately until now) — 80.4 %, 5 919 of 33 005 entries (the region entries
are where sessions missed: different entries can cover the same code); BFME II 1.06 — its DLLs only (96.6-100 %), its
`game.dat` nothing; Vice City — nothing (no other version shares its code).

**Measured** (Node, `startbench --bg` with the version's canonical first-launch profile, the bench scenarios — `rotwk-short`,
`bfme1-108-short`, `bfme2-short`, `learn-aotr-skirmish` with `--child` —, a copy of the live learn directory; the three
conditions run side by side, two rounds; shared server at load 10-25). "none" = no learned data (a version new on the
server before this), "lent" = only what the other versions taught (`--own 0`: a first session now), "own" = its own
learned data (its sessions so far). Menu = the scenario's first anchor (the menu drawn), s from the start; translation
here = the regions translated on the game's thread at a miss (count, time).

| version | condition | first frame s | menu s | map load s (load + loading screen; BFME: its load phase) | translation here | play ns / instruction |
|---|---|---|---|---|---|---|
| RotWK 2.01 | none | 23.7, 26.5 | 45, 48 | 14.4, 15.1 | 17 243, 17 156 (17.0, 17.7 s) | 2.59, 2.53 |
| | lent | 14.1, 16.2 | 36, 38 | 9.2, 8.7 | 3 915, 4 254 (3.4, 4.3 s) | 2.45, 2.37 |
| | own | 13.8, 16.5 | 35, 38 | 9.2, 9.1 | 4 466, 4 615 (4.0, 4.8 s) | 2.36, 2.36 |
| BFME 1.08 | none | 22.2 | 44 | 60.5 | 16 303 (16.7 s) | 2.80 |
| | lent | 12.6, 13.9 | 34, 35 | 49.6, 48.7 | 2 532, 2 914 (2.8, 3.6 s) | 2.96, 2.79 |
| | own | 13.7, 14.8 | 35, 36 | 52.7, 49.6 | 2 645, 2 478 (2.7, 2.9 s) | 2.78, 2.85 |
| Age of the Ring 10 | none | 94.0, 94.1 | 116, 116 | 345 (1), 19.3 | 19 090, 16 809 (20.4, 17.8 s) | (2) |
| | lent | 76.5, 77.2 | 98, 99 | 13.5, 13.4 | 4 576, 4 662 (4.3, 4.4 s) | |
| | own | 78.6, 83.1 | 100, 105 | 14.1, 14.2 | 2 250, 2 262 (1.9, 2.0 s) | |
| BFME II 1.06 | none | 24.2 | 50 | 12.9 | 17 291 (18.3 s) | 2.40 |
| | lent | 24.6 | 50 | 13.7 | 16 763 (17.5 s) | 2.66 |
| | own | 14.7 | 37 | 10.7 | 4 378 (4.2 s) | 2.59 |

(1) that run's loading screen took 340 s (not reproduced: 13.6 s in the second round). (2) AotR's play phases ran
different amounts of work (4.9-8.5 G instructions in 20 s): not comparable per instruction.

- A first session with what the other versions taught reaches its menu 9-10 s (RotWK 2.01, BFME 1.08) and 17-18 s
  (Age of the Ring) earlier than with nothing, as early as with its own data; its map load is 5-6 s (RotWK), 11-12 s
  (BFME) and ~6 s (AotR) shorter; the regions translated on the game's thread at a miss fall by 3.5-6 times (13-16 s
  of the game's thread). The background worker does that work instead, on its own core (19-28 s there; own data:
  17-30 s).
- BFME II 1.06 shares only its libraries with the others (its executable is another build): 1 459 lent regions
  installed, ~500 fewer misses (0.8 s of the game's thread), menu unchanged.
- A version with its own data, given the lent data too (own + lent merged, as served now): RotWK 2.01 menu 40 s / map
  load 9.2 s / translation here 5.5 s / play 2.36 ns against own alone 40 s / 9.3 s / 5.1 s / 2.44 ns (the same round);
  BFME 1.08 menu 36, 36 s / map load 49.1, 49.6 s / play 2.71, 2.80 ns against own 35, 36 / 52.7, 49.6 / 2.78, 2.85: no
  difference beyond the spread.
- In the browser (headless Chromium through the slot guard, RotWK 2.01 first session, 70 s, the harness's own server
  on a learn directory with the other versions' files only, against one with none): the menu's Direct3D frames from
  t = 28 s against 39 s; 22 467 regions installed against 10 415; 496 translated at a miss (1.2 s) against 1 723 (4.3 s);
  the cold tier interpreted 9 485 entries (1.6 M instructions) against 29 182 (5.4 M).

Known limits (review of 2026-11-12, at integration):
- Module names come from clients' POSTs: a file is hashed only when its first 4 KiB say PE (MZ, `PE\0\0`) and it is at
  most 64 MiB, so a game archive posted as a "module" is never read whole on the server's thread. A page shared by
  several small sections (SectionAlignment < 4 KiB) is hashed with all of them.
- What a version learns from lent data is not written back to its own files: a lent region entry installed in the
  background is never a miss (not in its regions file), lent heat sets no visit flags. Turning sharing off, or removing
  the lending version, takes that knowledge away from both.
- The client's "covered" list (entries to forget) only reaches a version's own entries: a lent entry already covered
  is lent again at each session (background work only; own entries come first in the 40 000).
- A module whose own heat covers `OWN_ENOUGH` (70 %) of the bytes the others would lend gets nothing lent: mature
  versions measured 72-96 % for their executable (sessions play different content) and are served their own data,
  as before sharing (lent lists had delayed RotWK 2.02's menu by ~1 s); a first session, at 0 %, gets the whole loan.
- The heat served to a mature version changes at each index rebuild (10 min) when another version learns in shared
  pages, so its OPFS code cache sees "other extent" misses again from time to time, as its own growing heat already does.

## Measurements (2026-10-02, headless Chromium, `--gl-discard`, shared 48-core server under load)

Scenarios `tools/scenarios/{bfme2,rotwk,bfme}-first.txt` (the settings a first launch writes), one private server for
all runs (`--server-port`), A/B runs alternated or run side by side. "Menu" = the harness's `mark menu` (the menu
frames detected, intro videos skipped by Escape), seconds from the page start.

**Shared first-launch profile** (first launch, empty profile; `--memprefetch`; A `--profile-seed 0`, B seeded):

| game | first frame A → B | menu A | menu B | map load A / B | frames > 100 ms, first minute of play A / B |
|---|---|---|---|---|---|
| BFME2 | 103-105 → 32-34 s | 129, ~121 (1) | 59, 57 | 17 / 15, 14 s | 0 / 0, 0 |
| RotWK 2.02 | 114-133 → 34-36 s | 139, 157 | 59, 61 | (2) / 16, 14 s | (2) / 2, 2 |
| BFME1 | 111-118 → 33-35 s | 142, 135 | 60, 58 | 23, 32 / 22, 19 s | 0, 0 / 0, 0 |

(1) that run's first-launch benchmark chose 1024x768 3D settings (load-dependent), menu taken from its draws.
(2) the unseeded RotWK runs chose other settings than the scenario's clicks expect; their menu time stands.
Vice City: menu at 23 s on a first launch, nothing written to the profile before the first input: nothing shared.
The learned files: BFME2/RotWK/BFME1 `Options.ini` (detail level and resolution the benchmark chose, `TimesInGame =
1`), identical across sessions under the same conditions; a set chosen under another load (RotWK at 1024x768
"Medium") stayed below the quorum — the consensus rule at work.

**Translated code cache** (later launch: copies of one persistent browser profile per game made by a first session
of the same build, `--opfs`, the learned lists of the template's start; scenarios `*-startup.txt`; A `--code-cache 0`,
B the cache; runs of two games side by side, order alternated; 2026-10-03, build `aa2ebcc`):

| game | background worker A → B | translating A → B | learned code installed by A → B | menu A / B | map load A / B | frames > 100 ms, first minute A / B |
|---|---|---|---|---|---|---|
| BFME2 | 10.8, 11.1 → 4.5, 4.7 s | 7.1, 7.3 → 0.11, 0.11 s | t = 12.3, 12.6 → 7.3, 8.0 s | 48, 48 / 46, 48 s | 20.5, 19.5 / 17.1, 23.5 s | 5, 1 / 3, 0 |
| RotWK 2.02 | 10.6, 9.8 → 4.1, 4.5 s | 6.9, 6.3 → 0.13, 0.16 s | t = 14.5, 13.5 → 9.6, 9.9 s | 54, 52 / 50, 51 s | 13.2, 16.3 / 13.2, 19.3 s | 2, 3 / 0, 1 |
| BFME1 | 11.9, 12.8 → 5.2, 5.0 s | 7.9, 8.3 → 0.11, 0.12 s | t = 13.5, 14.5 → 8.9, 8.6 s | 49, 50 / 51, 49 s | 65.3, 64.1 / 65.3, 63.5 s | 0, 0 / 0, 0 |
| Vice City | 3.6, 3.1 → 1.3, 1.5 s | 2.4, 2.1 → 0.04, 0.05 s | t = 11.1, 11.0 → 10.9, 11.0 s | 20, 20 / 20, 20 s | 10.1, 10.1 / 10.1, 10.1 s | 3, 4 / 3, 4 |

99-99.6 % of the lookups hit (the rest: regions new to the session). Cache files 88-201 MiB, index read in 0.15-0.6 s
before the first batch. The saving is the background worker's time, ~6-8 s of a core at each launch of the BFME games
(~2 s for Vice City); the learned code is in place ~5 s earlier. Time to the menu, map load and the first minute's
hitches do not move beyond the run-to-run spread on this 48-core machine: the background translation has a core of its
own and finished long before the menu (map load and hitches are the game's own work: guest code, GL program builds
under SwiftShader). It matters on a client with few cores, where that core is shared with the game, the GPU process
and the DXT helpers. (An earlier measurement, before the skipped blocks above: BFME2 14.1-14.5 → 6.2 s, RotWK
15.0-17.8 → 8.9-9.7 s of the background worker; RotWK's cache then reached the 256 MiB bound with entries never
installed.)

**Skipped blocks of learned regions** (first launch in a fresh browser, `--memprefetch`, learned lists of a warm
server; A the build before, B skipping; alternated):

| game | background worker A → B | translating A → B | entries translated then dropped A → B | learned code installed by A → B |
|---|---|---|---|---|
| RotWK 2.02 | 20.6, 18.8 → 10.6, 10.8 s | 13.5, 12.4 → 6.8, 7.0 s | 19 395, 19 416 → 389, 360 | t = 24.9, 23.3 → 16.4, 16.9 s |
| Vice City | 5.2, 5.8 → 3.2, 3.2 s | 3.6, 4.0 → 2.2, 2.2 s | 4 214, 4 227 → 347, 351 | t = 11.1, 11.3 → 11.0, 11.0 s |

Nearly the same regions are installed (23 459 / 23 337; the build measured did not yet ask again the entries whose
covering region was not installed — with that, 23 358). After one RotWK session the server's list went from 39 630 to 28 650 entries (16 000 forgotten,
new ones of the session learned).

**Learned lists at a first launch in a fresh browser** (no block store, no code cache: `--memprefetch`; A the lists
of a server that had not seen these phases — no Vice City lists at all, RotWK's lists without its map loads and an
80-block list for the BFME2 1.06 it mounts — B the lists after one session went through them; build `aa2ebcc`, RotWK
B also `4bedb51`):

| game | first frame A / B | menu A / B | map load A / B | frames > 100 ms, first minute A / B |
|---|---|---|---|---|
| Vice City | 11, 11 / 11, 11 s | 23, 23 / 20, 20 s | 13.1, 13.1 / 10.1, 10.1 s | 6, 5 / 3, 5 |
| RotWK 2.02 | 28, 29 / 34, 33 s | 53, 54 / 59, 58 s | 33.1, 32.3 / 13.2, 13.2 s | 6, 2 / 2, 2 |

Vice City: its file reads at start-up and map load come from the prefetched blocks (8 MiB read on demand instead of
61 MiB, ioWait at start-up 6.6 → 2.7 s) and 33 of its 43 GL programs are compiled ahead. RotWK: the map load waited
~9 s for reads of the BFME2 1.06 archives it mounts (250 reads at ~50 ms each, one after the other: no learned order
for them); with that list learned they are prefetched. With the fuller lists RotWK's first frame and menu come 4-5 s
later (its background worker translates 23 000 regions instead of 12 000, 42 programs are compiled ahead instead of
19, 137 MB are prefetched instead of 96 MB; `late` 2.8-3.1 → 5.1-5.5 s in that phase). Each list turned off in turn,
with B's lists (menu / map load, two runs each): all 58, 60 / 13.2, 16.0 s; `--regions 0` 57, 55 / 19.8, 17.9 s;
`--prefetch 0` 58, 58 / 26.4, 27.2 s; `--programs 0` 57, 57 / 14.2, 13.2 s — the regions translated ahead cost the
start-up 1-5 s on this loaded machine (within the spread) and save 4-6 s of the map load; the prefetch saves 11-14 s
of it.

**Shared first-launch profile, final build** (`aa2ebcc`; RotWK, first launch, empty profile, the server's seed file
of the earlier measurement — old format, session ids — read as is): first frame 107 → 32 s, menu 132 → 57 s.

**Observations left open.** A game read of data not prefetched takes ~55 ms in these runs (p50 over 259 RotWK map-load
reads, the server separate from the harness: `--server-port`), while the server answers such a range in 3-12 ms
(curl): the rest is on the client side (headless Chromium on a loaded machine; not measured further) — learned lists
make these reads rare. Two failures seen once each and not reproduced in later runs of the same journeys (with or
without these changes): Vice City stopped presenting frames 1 s into a first session with a persistent profile (its
threads polling, ~900 API calls/s, no guest instruction retired), and BFME1 ended with exit code 666 after a menu
click in a first session with a persistent profile (an access violation calling address 0 at `lotrbfme.exe+0x1885e0`,
then the game's own error dialog); in that run the code cache only added entries (nothing reused).

## Game file reads on the network: short slices, block store index log (2026-10-06)

**Short slices while a read is in flight** (`src/web/worker.js` pump, `Vm.runFor`). A ReadFile of data still on
the network parks its thread while the others run; the fetch then needs several event-loop tasks of the worker (the
response, its body, the promise chain), and each waited behind a 12 ms pump slice of the other threads. While
`vm.readsInFlight > 0` the pump now asks for 2 ms slices, and `runFor` ends a slice once a read went in flight during
it and 2 ms have passed (`vm.readSliceMs`; `?dbg=ORTHROS_READ_SLICE_MS=12` restores the earlier behaviour, also
switchable within a session). This was the "~55 ms per read on the client side" left open above.

**Block store index log** (`src/vfs/opfs-store.js`). The JSON index was rewritten whole and synced, with the data
file, every 16 blocks: 55-59 times over a BFME2 first launch, 2.5-2.9 s of the game thread. The index is now an
append-only binary log (`index.bin`, format 3: fixed fields + key + record checksum), appended and flushed every 2 s
or 256 blocks and when forced (prefetch end, stop); a v2 `index.json` is read once and rewritten as a log. Most of the
old cost was the data file's flush (write-back of every block since the last one, ~4 ms per MiB at any
cadence): the data file is now flushed only at close — a block a crash lost fails its checksum at read and is fetched
again, as a damaged one already was.

Measured A = `main` (cab0b4c), B = this build, concurrent pairs on the shared server (other sessions' browsers
running), order alternated, fresh copy of the live learn dir per run, `--games-dir`, no block store (fresh browser):
RotWK 2.02 with `rotwk-startup.txt` and the `rotwk-202` profile, `--net-log`. "Parked" = fetch time of the reads that
parked their thread (`[net]` lines, ~570 per run); "ioWait" = the `ioWait` category of the load and loadscreen phases;
"match drawn" = the first second after the loadscreen mark whose frames carry > 150 draws (the loading screen draws
60-110). The scenario's `waitfps:12` (play mark) is unusable on this loaded server: the match runs at 9-14 fps in
both builds, so the play mark came 20-170 s after the match in either build at random.

| pair (first) | parked p50 / p90 ms | ioWait s | first frame s | menu s | load click → match drawn s | page start → match drawn s |
|---|---|---|---|---|---|---|
| 1 (A) | 56 / 66 → 14 / 27 | 11.9 → 3.1 | 32 → 29 | 57 → 54 | 27 → 19 | 114 → 105 |
| 2 (B) | 56 / 66 → 15 / 27 | 11.8 → 3.1 | 31 → 27 | 57 → 51 | 26 → 28 | 114 → 107 |
| 3 (A) | 56 / 66 → 15 / 29 | 12.1 → 3.5 | 31 → 28 | 57 → 52 | 30 → 28 | 117 → 109 |
| 4 (B) | 56 / 65 → 14 / 27 | 11.9 → 3.3 | 31 → 28 | 57 → 52 | 28 → 23 | 115 → 102 |
| `--net 40:100` (A) | 84 / 116 → 59 / 93 | 23.3 → 17.4 | 41 → 40 | 66 → 66 | 34 → 33 | 131 → 129 |

- The parked reads are 4 times faster and the idle time waiting for them drops by 8.5 s per run, but most of the gain
  is before the map: the first frame comes 3-4 s and the menu 5-6 s earlier (the start-up's own parked reads). The map
  load itself (click → match drawn) gains −8, +2, −2, −5 s (and −1 s at 40 ms RTT): after an earlier menu the click
  comes while more of the background work (code translated ahead, prefetch) is still pending. From page start to the
  drawn match: 7-13 s earlier in every pair, 2 s at 40 ms RTT (where the round trip itself dominates the read).
- Vice City (`vicecity-drive.txt`, 4 pairs, 2 with `--net-log`): frames > 40 ms per minute in the drive 100 → 109,
  187 → 218, 79 → 81, 128 → 78 (A → B; mean 124 → 122), 29.8-29.9 fps and 0.2 ms host per frame in both builds; 1-3
  network reads during the drive (~1 470 parked reads per run, p50 5-6 ms in both builds: answered within a slice).

Block store, BFME2 first launch, `--opfs` (fresh browser profiles), 50 s, 2 pairs (A first, B first), then a second
launch on each profile (40 s):

| pair | store writes ms (index syncs, of which ms) A | B | second launch |
|---|---|---|---|
| 3 (A first) | 3 482 (55, 2 477) | 1 141 (15, 59) | 818 / 818 blocks read back, no store emptied |
| 4 (B first) | 3 573 (59, 2 928) | 1 260 (15, 122) | 818 / 813 blocks read back, no store emptied |

An intermediate build that kept the data file's flush at each sync point: 3 218 and 3 287 ms (15 syncs, 2 153-2 167 ms)
against 3 558 and 3 846 ms for A — the syncs' cost was the data file's write-back, not the JSON. The remaining ~1.2 s is
the 1 MiB block writes themselves. No Direct3D frame came within the 50 s of a BFME2 first launch in any run (its
first-launch work), so first-frame and `late` times were not comparable there.

## Canonical first-launch profile, measured (2026-10-21)

BFME1 1.08 fr, headless Chromium (SwiftShader, `--gl-discard --memprefetch`), a fresh copy per run of the live learned
lists of `bfme1-108` (prefetch, programs, regions, heat), shared 48-core server at load 15-32.

- `profile-seed-make.mjs make --only bfme1-108:fr --runs 2`: both first launches wrote the same `Options.ini` (High,
  1024x768, the key `cb962b68271a8e3b1` of the live server's single-reporter candidate): written as the canonical set.
  Each run: 170 s, one browser slot.
- Unseeded (those two runs, `--profile-seed 0`): first Direct3D frame at 100 and 95 s, ≥ 27 fps for 3 s from 115 and
  110 s. Seeded with the canonical set (3 runs): first Direct3D frame at 16, 17, 19 s (median 17), ≥ 27 fps from 27,
  28, 30 s (median 28): −80 s to the first frame, −84 s to a steady menu.
- Where the seeded start's worker time goes (`--profile 4:20`, 34 152 samples): waiting 36.4 % (`waitEvent` 23.8 %,
  all of it called from the top-level `Scheduler.idle` — the ≤ 2 ms timer waits `runFor` blocks for — and `(idle)`
  12.6 %); guest code 41.3 % in 1 380 regions, of which `msvcr71.dll+0x505dc` 11.9 %; installing the background
  translations 3.1 % (`bgTranslator.onmessage` 2.2 %, `Jit.register` 0.9 %); `dispatchThunkBody` 5.0 % inclusive; the
  block store's `put` 1.3 %.
- Unseeded, during the benchmark (`--profile 25:20`, 35 706 samples): 97.2 % WebAssembly; the visit-flag harvest
  (`harvestVisitsStep` 0.02 %, `heatDue` + `heatStep` 0.05 %) and the transition fold (`Jit.harvest` 0.04 %) are
  negligible — the 1.7 % an audit saw for "harvest" is not there now, so its cadence was left as it is.
- Background translations installed at idle moments instead of on arrival (tried, not kept): an answered batch held
  (`Jit.bgHold`), installed in the guest's waits (`BrowserHost.waitEvent`'s idle work, the pump's sleeps), at a miss
  on one of its blocks, or after 50 ms without a wait; the feed counted held batches as answered. Seeded starts, three
  alternated pairs (`--profile 4:20`, `?dbg=ORTHROS_BG_HOLD=0` for A): `bgTranslator.onmessage` inclusive 4.1-4.2 % →
  2.6 %, but its self time stays 2.1-2.2 % in both (the message's deserialization: a WebAssembly module and the code
  bytes per region, before any handler code), and of the 1.8-1.9 % of installing that moved, 0.8 % landed in waits
  (the rest at the pump's start or at misses). First Direct3D frame 18, 17, 16 s (A) / 17, 16 s (B; the third B run
  at load 68 is not comparable), steady menu 31, 28, 28 / 30, 27 s: no difference beyond the spread. Left out (≈0.15 s
  of worker time over 20 s for added state). What would remove the 2.2 % is a cheaper message (fewer, larger batches
  or the code bytes compared in the background worker), not its timing.

## A version that exits 2 s after its start: BFME2 1.06 (traced 2026-10-21)

`bfme2-106` runs `base/game.dat` (the original 1.06 executable; `versions/1.06-vanilla` is empty) and calls
`ExitProcess(0)` 2 s after its start, before any Direct3D call, in Node (`startbench`) as in the browser (and in the
publishing session of its shared snapshot). Orthros' trace (`ORTHROS_TRACE_API=2`, `--log crash,warn,file,seh,api`)
and the code around the calls:

- After its splash screen, `WinMain` (`game.dat` VA `0x4030b0`) calls a check at `0x632bed`: `CreateMutexA(0, 0,
  name)`, `GetLastError() == ERROR_ALREADY_EXISTS (0xb7)`, `CloseHandle`. Only when the mutex **already existed** does
  it go on, to `0x632c1f`: `OpenEventA(EVENT_MODIFY_STATE)` retried (`Sleep(0)`) for 60 s at most (`timeGetTime`),
  `SetEvent`, then `PeekMessageA` for 10 s at most for a thread message `0xBEEF` whose parameter is a file-mapping
  handle it maps (`MapViewOfFileEx`, `FILE_MAP_ALL_ACCESS`, kept at `0xdfe724`). Otherwise it frees what it made and returns from `WinMain` (`profile-high.csv` written in the
  game folder at exit — refused: read-only — then the C runtime's `ExitProcess(0)`).
- That is the hand-shake of the game's launcher (`lotrbfme2.exe`, in `base/`): it creates the mutex, starts `game.dat`
  and posts it the mapping. Run alone on Windows, `game.dat` 1.06 exits the same way: the emulation is faithful
  (`WinVerifyTrust`'s "certificate table past the end of the file", logged just before, is answered the same in 1.09
  and plays no part).
- `bfme2` (1.09) runs its own `versions/1.09-v3.01/game.dat`, whose same check is patched out (`0x402c75`:
  `je` / `jmp` to the same continuation, no `jne`): it starts without the launcher.
- Started through `lotrbfme2.exe` (a copy of the manifest with `"exe": "lotrbfme2.exe"`, scratch games dir), the
  launcher reads `lotrbfme2.lcf` and `game2.dat`, then `CreateProcess(game.dat)` is refused: the Win32 runtime runs one
  process (no child processes), and the launcher gives up (`ShellExecute(errors.txt)`).

So the cure is not in the emulator's fidelity: either the runtime learns to run a child process in its own address
space (a large piece of work: a second 2 GB guest, handles and window messages across processes), or the version's
folder gets a 1.06 `game.dat` that starts without its launcher, as the 1.09 one does (a data change for the owner).

## Learn sessions made ahead (warm jobs, 2026-11-09)

A first player of a newly installed version used to be the one who taught the server its prefetch order, heat and GL
programs. `--warm-jobs` (docs/snapshot.md "Warm jobs") queues a `learn` job for a version without `prefetch-<manifest>.json`:
a headless run of its first minutes through the snapshot runner and the slot guard (bench scenario of the version if the
index has one, else a 150 s boot). No per-game script in `src/`; the scenarios are the existing ones. Numbers: see the
snapshot document's table.

Since 2026-11-11 a version can list **learn scenarios** in `tools/scenarios/bench/index.json` (`learn`: the loads a new
player meets first — Age of the Ring's MY CAPTAINS, a skirmish start): the learn job plays each of them on a fresh
browser (`tools/warm-learn.mjs`, one slot, one after the other), and the server records those played to their end
(every wait met) by name and content hash (`<learn>/snapshots/learned-scenarios.json`): a version is queued again until
each of its current learn scenarios was played, so a version whose boot was learned by its publish session still gets
its menus learned, and an edited scenario is played again (one that never reaches its end is given up after two tries). Scenario files are data; `--coords WxH` scales their pointer
steps to the game's mode (a first launch may pick another resolution than the one they were written for). Measured:
docs/snapshot.md "Warm jobs".

## Load-time work combined (measured 2026-11-12)

Four pieces of work merged together: the data worker of the Windows games (docs/slow-network.md, off by default), D3DX
texture jobs and the surface-lock fast path (docs/api-layer.md; jobs on, locks off), static frames (docs/render-worker.md
section 11, off) and the sampled frame accounting with its gap classification (docs/frame-accounting.md, on). Measured
against main (aa58cb8) in the browser harness, runs alternated main / merged / merged / main, a fresh copy of the live
learned directory (snapshots excluded) per run unless noted, headless Chromium with SwiftShader through the slot guard,
shared server (1-min load 1-6). Seconds of the phase marks; worker CPU = the emulator worker's thread over the phase.

| Case | main | merged |
|---|---|---|
| AotR MY CAPTAINS load, 800 %, `--gl-discard` | 39.8, 39.7 s (worker 30.1, 30.3 s CPU) | 37.7, 37.7 s (worker 28.4, 28.2 s CPU) |
| AotR MY CAPTAINS load, 400 %, rendering on | 178.6, 184.1, 190.5, 190.4 s (worker 43.3-45.4 s) | 202.0, 183.0, 187.2, 184.3 s (worker 43.7-48.5 s); texture jobs off: 195.2, 191.5 s |
| AotR skirmish, load + loading screen, 800 %, `--gl-discard` | 23.8, 20.7 s (worker 17.7, 16.4 s) | 22.3, 22.6 s (worker 16.5, 17.0 s) |
| AotR first visit, empty learned dir, launch to menu, 50 ms / 10 Mbit/s | 269.9, 270.9 s | 269.7, 271.0 s |
| RotWK 2.02 skirmish, load + loading screen, 800 %, `--gl-discard` | 21.8, 21.8 s (worker 12.3, 12.6 s) | 19.8, 21.0 s (worker 11.4, 12.1 s) |
| AotR skirmish, 60 s of play, 800 %, rendering on | 6.1, 6.2 fps; frame p50 88, 90 ms, p99 1514, 1124 ms | 6.1, 6.3 fps; p50 93, 90 ms, p99 1291, 1145 ms |
| same runs, load + loading screen with rendering | 24.4, 27.8 s | 27.4, 27.6 s |
| AotR launch, 50 ms / 0.68 Mbit/s, 420 s | 5.2 MB delivered, the worker held in one synchronous request, no frame | the same (default build); with `ORTHROS_DATA_WORKER=1`: 20.3 MB, the game running (2 frames, 5 threads) |

- The only gain beyond the spread: the MY CAPTAINS load at 800 %, 2 s (5 %) faster and 2 s less worker CPU in every
  run. Its frame accounting read the clock 5 215-5 402 times per frame on main, 1 780-1 793 merged; `late` fell from
  21-22 % to 9 % of the phase and `sleep` rose from 17 % to 31 % (the classification, not a speed change).
- RotWK and the AotR skirmish lean the same way within their spread; the first visit is unchanged (data path unchanged
  by default); play is GPU-bound under SwiftShader and unchanged.
- 400 %: neutral (means 186 vs 189 s, the spread ±10 s; one merged run at 202 s). With the browser capped by a CPU quota
  the load is bounded by SwiftShader's GPU process (560-640 s CPU for a 180-200 s load: the quota throttles every
  period, docs/render-worker.md section 11). Texture jobs off made it no faster (195, 192 s).

## Names found without case in a large folder (2026-12-25)

A game's files are found by name whatever the case (`src/vfs/game-tree.js`): each lookup whose case differed, or that found
nothing, walked the folder's whole list — Age of the Ring keeps 31 781 files in one folder, 5 ms a time, and opens files 12 555
times on its way to the menu. An index by lower-case name, made at the first such lookup, answers in 3-15 µs; `FindFirstFile`
of one name asks it too, instead of making the folder's listing (41 ms). 480 000 random lookups give the former answers.

## The translator's own speed (2026-12-25)

About 30 % less processor time a region on the background translators, 15 % on the emulator's thread, for the same bytes (18 000
learned regions of three games hashed, modules, hints, blocks and dependencies; four option sets): a region decoded once
instead of twice — the bytes each instruction was decoded from are kept and compared before the translation is
(`CodeLog`: the game runs meanwhile) —, one-byte LEBs written at once, one buffer for a module, tables kept from a region to the
next, analyses that allocate only when a block has something to say.
