# The hot pack: a game's hottest code kept with its machine code (2026-12-25)

A session translates a game's code again and again into WebAssembly modules built in memory. The bodies come back quickly from
one visit to the next (docs/startup.md "Translated code kept across sessions"), the machine code does not: V8 compiles every
region with its baseline compiler, runs it at about a quarter of the speed until its optimizing compiler has made it again,
and does so at each visit, beside the game that is starting. V8 keeps optimized code from one visit to the next for one kind
of module only: those `WebAssembly.compileStreaming` compiled from a server's answer that the browser's HTTP cache holds.
Measured (Chromium 1255, a module of 1 200 functions, its first calls at the second and third visits): from the HTTP cache
4.1 → 0.97 ns; an entry of the Cache Storage compiled directly 3.4 → 3.4, 3.9; the same entry answered to a fetch by a
service worker 3.8 → 4.1, 3.9; a buffer never.

So the page keeps one such module per game, of the regions the game spends its time in:

- **What is hot** (`HotCounts`, hot-pack.js): one time slice out of four, where it ends, counts the region there
  (`Vm.sliceEnd` → `Jit.hotSample`, ~50 ns). Every half second the counts become shares of that half second and add up: a
  minute of play weighs a minute, whatever the billions of instructions a map's load runs through.
- **Making it**: after two minutes of a game running, then every two minutes, the emulator looks at the share of the time
  spent in the pack in use or made since (`Jit.makePack`); under 85 % it asks its first translator for another (three a
  session at most): the regions that hold 99 % of the time seen (`PACK_SHARE`), the most first, then the former pack's, up to
  20 MiB (`PACK_BYTES`). `PackBuilder` translates them a region at a time once nothing else waits there (1 800 regions: 1.7 s
  of that thread).
- **Keeping it** (`hot-store.js`): the page leaves the pack on the server, at `/api/hotcode/<manifest>/<SHA-256>.wasm`, and
  reads it back once, which puts it in its HTTP cache. The server (`src/server/hot-code-store.js`, `--hot-code <dir>`, default
  `<learn>/../hotcode`) keeps it only when its bytes have that SHA-256 and start as a module: what a page asks for is what it
  left. 1 GB in all, the least asked for removed first; one taken at a time, ten an hour from one player (else 429: the copy
  below serves, left again later); the paths are the version's (a player without the game has no access). Not left over a thin link (under 3 Mbit/s by the browser's estimate, or its data saver).
- **Its machine code, written once** (`finishPack`, `warmPack`, bg-translate.js): the first translator runs the pack's functions
  one after the other, the hottest first, every 40 ms, on that thread's state page and with a block index that returns at once
  (the "Off-thread ... pre-warming" there), until V8 has optimized them in the background: 1 508 regions (15.2 MiB) take 2.3 s of
  the translator, 12 s of processor in all, 26.6 MiB of machine code, over about a minute. V8 writes the machine code of a module
  compiled from the HTTP cache beside it, but all of it again for each MiB more: a pack of 25 MiB optimized that way left 24
  files and 436 MB in Chrome's wasm code cache, which keeps ~450 MB for all games — each game would have pushed the others' out.
  So all but the last three regions are optimized in a module of the same bytes compiled from memory, of which nothing is
  written; then the kept one is opened from the HTTP cache — the same machine code, V8 having one copy of a module's — and its
  last regions make V8 write it, once (a module of 13 MiB: 1 file instead of 12). Only then does the page note the address: the
  next visit starts from there. A visit too short to finish it, or one without the HTTP cache's: finished three minutes into
  the next one. `packWarm: false`: not optimized ahead (the machine code comes from the next visit's own play).
- **A copy here**: Cache Storage `orthros-hotcode`, `/hotcode/<manifest>.json` (what each region is: module, offset, x87 mode,
  blocks, a hash of its code bytes, the fast APIs run inline; the module's SHA-256, its address on the server) and
  `/hotcode/<manifest>.<SHA-256>.wasm`: a module is never read with the metadata of another.
  Counted and cleared with the game's cache in the storage screen (web/data-store.js).
- **Reading it back**: from the HTTP cache alone (`only-if-cached`: at the start the network is the game's), with its machine
  code. Not finished yet, or no longer there: the copy, compiled from a buffer in V8's baseline code — still one module, in
  place from the start.
- With its machine code, the general pre-warming of the learned regions (jit.js warmConfig) is off: 96-98 % of the time is in
  the pack, and what it would spend belongs to the game that is starting.
- **Using it**: the first translator loads it as it starts (same translator sources and options, else none) and hands the
  module over; its regions are installed as their modules load (`Jit.packStep`), each checked: the module at the same base,
  the same code bytes, the same fast API behind each thunk. What differs is left out and translated as usual. Table indexes:
  4 096 kept for it from the first (`Jit.packBase`: a body names its own index).
- Off: `?dbg=ORTHROS_HOTPACK=0`, `?codecache=0`; on machines that report 4 GB or less (it costs ~80 MB of memory).
- Tests: `tests/hot-pack.test.js`, `tests/hot-code-store.test.js`. In Node: `startbench --hot-pack <dir>` (hot-store-node.mjs keeps V8's code itself).

## Measured (Node, 2026-12-25)

BFME1 1.08 from a machine kept at the start of a map's load (startbench `--snap`), the learned regions and heat as in the
page, two translators, V8 limited to two compiler threads (`--v8-pool-size=2`, a laptop's share), both arms at once on a
busy server, two rounds; the pack made by an earlier run, its machine code kept at the end of another (24-31 MB):

| | without | with |
|---|---|---|
| the map's load | 15.8, 15.8 s | 14.6, 14.3 s (−8 to −10 %) |
| the whole process's CPU during it | 68.5, 68.4 s | 56.7, 54.1 s |
| first 5 s of play: frames over 40 ms | 20, 19 | 5, 9 |
| ... the whole process's CPU | 19.1, 18.0 s | 7.8, 7.0 s |
| the next 35 s: frames over 40 ms | 43, 37 | 46, 31 |
| time spent in the pack | — | 98.9 % |

The pack optimized as soon as it is made (warmPack; the branch with bfme-neon's translator, two pairs of runs, both arms at
once): the map's load 14.4, 14.3 → 12.3, 12.8 s, the process's CPU during it 62.8, 63.1 → 50.3, 52.2 s; the first 5 s of play
13.6, 11.7 → 8.6, 7.8 s of CPU; the next 35 s the same; 96 % of the time in the pack.

RotWK 2.02 and Age of the Ring 1.0, the same way (one pair each; their packs: 1 965 and 2 014 regions, 32.5 and 33.8 MiB of
machine code, 15.5 s of processor to optimize):

| | without | with |
|---|---|---|
| RotWK: the map's load and its screen | 13.0 s | 9.8 s |
| ... the process's CPU | 60.8 s | 42.4 s |
| ... 40 s of play: frames over 40 ms, p99 | 42, 54.9 ms | 22, 40.9 ms |
| AotR: the map's load and its screen | 22.2 s | 18.7 s |
| ... the process's CPU | 95.2 s | 70.1 s |
| ... 30 s of play: frames over 40 ms | 81 | 84 |

Before the last change a learned region installed later took over the blocks it shared with the pack: 56 % of the time in it.
Blocks a pack's region holds now stay there (`Jit.register`).

In Chrome (BFME1 1.08, the page's bench `bfme1-108-short`, 4 cores, nothing drawn, one profile from visit to visit, 2026-12-25): the
first visit made its pack two minutes in (2 723 regions, 25.7 MiB, 2.7 s of the translator; 2.0 MiB kept by the server), and
Chrome its machine code (46.8 MB). The next visits, 5 with the pack and 3 without (`ORTHROS_HOTPACK=0`; both with the
translated code cache):

| | without | with |
|---|---|---|
| a cold start, to the main menu | 33.4, 33.7, 33.7 s | 30.2, 30.5, 30.8, 31.2, 31.5 s |
| ... the guest's code per frame | 21.4-21.9 ms | 16.8-17.7 ms |
| the map's load, after 50 s of menus | 11.8, 12.7, 12.7 s | 12.0, 12.2, 12.8, 13.0, 13.0 s |
| 40 s of play: p99 | 41.7-43.4 ms | 40.0-41.5 ms |

That was the whole pack, its machine code written as V8 went (24 files, 436 MB in the cache). As it is now — 99 % of the time, written
once —, three visits of the same bench: a pack of 1 826 regions (17.1 MiB), 4.5 s of the translator to optimize it, one file of
29.9 MiB, the same after the third visit; the start 37.6 s, then 30.8 and 31.2. In Node (a kept machine, one pair each, a pack of
99 % / 95 % / all of the time): RotWK's load − / 13.4 → 10.3 s / 13.0 → 9.8; AotR's 19.7 → 18.4 / 18.0 → 17.4 / 22.2 → 18.7.

The map's load gains nothing there: 50 s in the menus are enough for the translators and V8 to be ready. The gain in Node above
is that of a player who starts the map at once (a machine kept at the setup screen).

Tried before (2026-12-24): the pack made on the server from a recorded session and served as a file: the same gain, one more
job to run at every change of the translator, the same code for every player; the page's own needs neither.
