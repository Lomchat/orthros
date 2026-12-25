# The hot pack: a game's hottest code kept with its machine code (2026-12-25)

A session translates a game's code again and again into WebAssembly modules built in memory. The bodies come back quickly from
one visit to the next (docs/startup.md "Translated code kept across sessions"), the machine code does not: V8 compiles every
region with its baseline compiler, runs it at about a quarter of the speed until its optimizing compiler has made it again,
and does so at each visit, beside the game that is starting. V8 keeps optimized code from one visit to the next for one kind
of module only: those `WebAssembly.compileStreaming` compiled from a network answer or an entry of the browser's Cache Storage.

So the page keeps one such module per game, of the regions the game spends its time in:

- **What is hot** (`HotCounts`, hot-pack.js): one time slice out of four, where it ends, counts the region there
  (`Vm.sliceEnd` → `Jit.hotSample`, ~50 ns). Every half second the counts become shares of that half second and add up: a
  minute of play weighs a minute, whatever the billions of instructions a map's load runs through.
- **Making it**: after two minutes of a game running, then every two minutes, the emulator looks at the share of the time
  spent in the pack in use or made since (`Jit.makePack`); under 85 % it asks its first translator for another (three a
  session at most): the regions seen, the most time first, then the former pack's, up to 4 096 regions or 28 MiB.
  `PackBuilder` translates them a region at a time once nothing else waits there (2 700 regions: 3.3 s of that thread).
- **Keeping it** (`hot-store.js`): Cache Storage `orthros-hotcode`, `/hotcode/<manifest>.json` (what each region is: module,
  offset, x87 mode, blocks, a hash of its code bytes, the fast APIs run inline) and `/hotcode/<manifest>.<id>.wasm`. Counted
  and cleared with the game's cache in the storage screen (web/data-store.js).
- **Using it**: the first translator loads it as it starts (same translator sources and options, else none) and hands the
  module over; its regions are installed as their modules load (`Jit.packStep`), each checked: the module at the same base,
  the same code bytes, the same fast API behind each thunk. What differs is left out and translated as usual. Table indexes:
  4 096 kept for it from the first (`Jit.packBase`: a body names its own index).
- Off: `?dbg=ORTHROS_HOTPACK=0`, `?codecache=0`; on machines that report 4 GB or less (it costs ~80 MB of memory).
- Tests: `tests/hot-pack.test.js`. In Node: `startbench --hot-pack <dir>` (hot-store-node.mjs keeps V8's code itself).
