# API layer and draw submission: what keeps them cheap

The JavaScript API layer (Win32 / Direct3D / D3DX handlers) and the Direct3D draw submission are the `api` and `draw`
categories of the frame accounting (docs/frame-accounting.md). This page lists the mechanisms that keep their cost per
frame down, all generic (no game-specific code), and how to switch them off within a session to measure them.

## Calls that never leave the translated code (src/cpu/jit/runtime.js, fastApi)

- **Pure D3DX math** (`fast-d3dx.js`): `D3DXMatrixInverse` and `D3DXVec{2,3,4}CatmullRom` for every `d3dx9_NN.dll`, in
  WASM with the JavaScript handlers' f64 operations in the same order (bit-exact results; only a NaN's sign and payload
  may differ, as they already do between the handler's interpreted and optimized runs). Test: `jit-fast-d3dx.test.js`.
- **`ID3DXEffect::GetParameterDesc`** (`FID_PARAM_DESC`): the handler keeps the 44-byte description of a parameter asked by
  handle in a direct-mapped cache after the effect's handle block; later calls with that handle are a copy. Test:
  `jit-param-desc.test.js`.
- **`ID3DXEffect::SetRawValue`** joins the deferred queue (`DEFER_RAW`): a copy of its bytes (whole words, up to 1 KiB) is
  taken at the call. Test: `jit-defer-raw.test.js`.
- **`ID3DXEffect::SetTechnique`, `Begin` and `End`** join the deferred queue (`DEFER_TECH / DEFER_BEGIN / DEFER_END`).
  An engine calls them around every object it draws, and each call that reached JavaScript first ran the queue: in BFME2
  play (Node, per call) `SetTechnique` took 5.7 µs draining ~32 queued device setters and 1 µs of its own, `Begin`
  9.4 µs draining ~32 effect setters and 0.9 µs of its own — the work of the queue, plus a JavaScript round trip per
  call. The effect keeps a 16-byte block after its description cache (`FX_SLOTS`, `FX_SLOT_BYTES`): two words, then at
  +8 the effect's own COM object (`FX_OWNER`, see the stale-pointer fix below). The two words: the pass count of its technique as of
  every call issued (written by its handlers, and by a queued `SetTechnique` from the technique handle's word, which
  holds its pass count — 0 at every other handle), and the restore list of its open `Begin` (each shadow entry its
  `End` sets — render and stage states, textures — with the value `Begin` saved; published by `Begin` when it runs). A
  queued `Begin` writes the pass count where its pointer points at once (the record's pointer is cleared: the handler,
  run later, must not write there again) and clears the list (an earlier `Begin`'s). A queued `End` takes the list and
  gives those shadow entries the values the restore will leave — the issued state, so the game's redundant sets of
  them stay filtered; textures are forgotten instead (a texture released meanwhile is not bound again); no list (its
  `Begin` still queued) or a state block recording: the filter off until the queue has run. A first version made `End`
  forget every entry: the redundant sets that followed then reached JavaScript, and the in-session A/B showed no gain
  (api +0.0 to +0.5 ms per frame with the queue on, Node). JavaScript keeps the rest: a technique by name, a parameter's
  handle, a technique without passes, an effect with a state manager. Test: `jit-defer-technique.test.js` (random
  engine-shaped sequences through the JIT against executing every call in order — the results, the pass counts written,
  the device state at every draw and at the end, every shadow entry the filter trusts against the device —, `Begin`
  twice without `End`, a restore list missing a state caught, the switch).
- **Fix** (found with the above): a queued setter carrying a structure (`SetTransform`, `SetMaterial`, `SetLight`,
  `SetViewport`, `SetScissorRect`, an effect's `SetVector` / `SetMatrix` / `SetMatrixTranspose` / `SetRawValue`) copied it
  through the local holding its spec, and the flags read after the copy were the copy's address bits: each such call
  passed as one that changes device states — an effect forgot its commit list, a device (no list) had its issued-state
  filter switched off until the next drain. The copy has a local of its own now.
- **`IDirect3DSurface8/9::GetDesc`** (`FID_SURF_DESC`): a surface's description never changes; its COM object carries
  the 32 bytes the handler writes right after itself (`Com.create`'s `extra` bytes, address at +12, written by
  `Surface.ptrOf`), and the call is a copy. Map loads that write textures texel by texel ask it ~130 k times per load
  (BFME2), with a `LockRect` / `UnlockRect` pair each. A null output, a released object (marker cleared) or an object
  without a description go to JavaScript. Switched with the D3DX fast paths (`ORTHROS_D3DX_FAST_OFF`). Test:
  `jit-surface-desc.test.js` (every kind of surface, D3D8 and D3D9, against the handler).
- **Surface locks** (`FID_SURF_LOCK`, `FID_SURF_UNLOCK`, 2026-11-11): `IDirect3DSurface8/9::LockRect` / `UnlockRect`.
  Age of the Ring's skirmish load writes its terrain textures in small rectangles — 133 k lock / unlock pairs of
  `IDirect3DSurface9` (from `GetSurfaceLevel`), ~4 per surface between two other calls; MY CAPTAINS ~260 k. The lock
  state moves into a lock entry after the surface's description (`SURF_LOCK_BYTES`, written by `Surface.ptrOf`;
  `Surface.locked` reads it): +0 state (`LK_LOCKED`, `LK_ARMED`, `LK_PEND`), the memory, pitch, size, bytes per texel
  (or per DXT block), the lock's flags and rectangle, and the union of the rectangles unlocked since the last drain.
  JavaScript *arms* a surface at the end of each of its lock / unlock (`Surface.arm`) when a lock has nothing to do but
  write the pointer: memory allocated, no render target / depth surface (readback), no resource the render worker's
  recorder knows (its `beforeWrite` copy or wait — `newRec` disarms the levels, `Surface.recorded`), no GDI device
  context, no D3DX texture job pending (below), no frame capture / `--watch-tex` / lock log. The fast `LockRect` takes an
  armed unlocked surface, a null rectangle or one inside the surface, while the deferred queue holds nothing but surface
  unlocks (`DEFER_QUEUE` +12 counts their bytes: a queued draw must not see the guest's writes before its turn); it
  writes the pitch and pointer as the handler does, the flags and rectangle into the entry. The fast `UnlockRect` of a
  locked armed surface clears the lock, merges the rectangle into the entry's union (read-only locks add none) and, the
  first time since the last drain, queues one record — the `UnlockRect` call itself (`LK_PEND`); `Vm.drainDeferred`
  replays it in order with the other queued calls and `Surface.unlockQueued` does what the JavaScript unlocks would have
  done, once over the union (`markLocked` of the union marks what `markLocked` of each rectangle does: dirty flag, the
  union of dirty rectangles, `levelsClean`, `surfaceDirty`), the D3DX RGBA cache dropped as `lock` drops it. Everything
  else — a null output, an unlocked or locked surface, a rectangle outside, a full queue, an unarmed surface — goes to
  JavaScript, which reads and writes the same entry (`Surface.setLock` / `loadLock`), so the two paths interleave freely.
  The lock patterns of the phase report (`locks: whole / rect`) count only the locks JavaScript handles.
  **Off by default**: no load measured faster (below, "Measured"). Switch: `ORTHROS_LOCK_FAST=1` on (`Jit.setLockFast`,
  in-session through `dbg:`). Test: `jit-surface-lock.test.js`
  (random locks / unlocks of DXT and plain levels — rectangles inside, across and outside, null outputs, double locks,
  unlocks of unlocked surfaces, read-only locks, runs on one surface — through translated code with the fast path and
  its queued records against the handlers alone: the same results, pointers, pitches, and at every JavaScript call the
  same lock state, dirty flags and dirty rectangles).
- **Bindings that change nothing** (`DEFER_F_TEX / STREAM / IB`): a Direct3D 9 `SetTexture`, `SetStreamSource` or
  `SetIndices` of what is bound already is dropped, as redundant render / stage / sampler states were (BFME2 play: ~17 k such
  calls/s reached JavaScript). The device keeps their shadow entries; an effect's commit list names the textures a
  queued `CommitChanges` may bind. Test: `jit-defer-filter.test.js` (randomized, against executing every call), and
  `d3dx9-effect-commit-list.test.js`.
- **Fixed-function lights, material, FVF that change nothing** (`DEFER_FX_*`): `LightEnable` of lights 0..7, `SetLight` of
  lights 0..7 and `SetMaterial` compared word for word with the structure they point to, Direct3D 9 `SetFVF` — Direct3D 8
  and 9. Engines re-send their lights before every object: BFME1's 3D menu issued ~2 100 `LightEnable` and ~2 100
  `SetLight` per frame (830 draws), 98-100 % of them no-ops, each one queued, copied (26 words) and run in JavaScript.
  The shadow entries are known only for words with which the call is a no-op of its handler (a light's type below 2^24,
  stored in a float; a member compared as a float not a NaN). Test: `jit-defer-filter-fx.test.js` (randomized sequences
  through the JIT against the real Direct3D 8 / 9 devices executing every call: -0 for +0, NaN members, odd types, null
  pointers, lights 8+, odd BOOLs, declarations resetting the FVF, state blocks, Reset, an effect commit setting lights
  and the FVF; the devices agree at every draw, version counters included).
- **SetTransform that changes nothing** (`DEFER_FX_XFORM`, switch `ORTHROS_XFORM_FILTER=1`, **off by default**): the device
  shadow holds 16 words per matrix slot (view, projection, texture 0..7, world 0..3: `SHADOW_XFORM`, `xformSlot`), a word
  known unless it is a NaN; a Direct3D 8 / 9 `SetTransform` whose 16 words equal the entries is dropped before it is
  queued (the handler already dropped it after the round trip). The handlers (`SetTransform`, `MultiplyTransform`,
  `ApplyStateBlock`, `Reset`) keep the entries; a queued effect `CommitChanges` forgets all of them (a pass may set a
  matrix). Test: `jit-defer-filter-fx.test.js` (random matrices through the JIT against executing every call, `-0`, NaN,
  unslotted states, a commit setting a matrix, the switch flipped at random points). Not enabled: the in-session A/B on
  the three games could not be completed (the 3 browser slots stayed taken by other jobs, load average 35-80; the two runs
  that started, rotwk-202 and bfme1-108, ended abnormally at the skirmish load — a process exit and a stalled worker —
  without a control run to say whether the change is involved), so no number is claimed. Scenarios:
  `tools/scenarios/{rotwk,bfme1-108,vicecity}-xform-ab.txt`.
- **ReadFile straight into guest memory** (**on by default since 2026-11-10**, `?dbg=ORTHROS_READ_FAST=0`: off; it was
  opt-in, not validated in play): `File.read(off, len, into)`
  (HttpFile, NodeFile, MemFile) fills the guest buffer itself instead of returning a new array that `ReadFile` copies, and an
  HttpFile keeps the block of its last read in hand (no `path#index` key, cache lookup and LRU move for the reads inside
  one block); the recent-reads ring for crash reports holds numbers and is formatted only by `seh.js`. Micro-benchmark
  (Node, blocks cached, per read, OFF / ON): 16 B 0.9-1.2 / 0.65 us, 256 B 2.5 / 0.8 us, 4 KiB 5.5-5.8 / 1.3-1.4 us,
  64 KiB 40-54 / 2.8 us. Measured in the game (2026-11-10, docs/slow-network.md "A load of loose files"): Age of the
  Ring's Create-a-Hero load makes ~1.94 M `ReadFile` calls of 8-32 bytes; with the memo also checked first by
  `HttpFile.prepare` (called before every read that may park) and the read log told once per piece, `ReadFile` went from
  6.5-7.3 to 3.1-5.0 µs a call (accounting estimate), the emulator thread's CPU in that load from 45-46 to 35-42 s.
  Validated there and in RotWK 2.02 and BFME 1.08 loads (same document), and by tests/http-backend-fuzz.test.js.
- **Draws from buffers are queued** (`DEFER_DRAWS`: `DrawIndexedPrimitive`, `DrawPrimitive`, Direct3D 8 and 9): they
  always return `D3D_OK`, and what they read changes only through queued calls (run before them) or calls handled in
  JavaScript (which run the queue first: a buffer lock, a texture lock, `Present`, a query's `GetData`...). A frame's
  draws and state setters then reach JavaScript in batches, at the next call handled there, instead of one round trip
  out of the translated code per draw. (The UP draws read the caller's memory at the call: not queued.) Consequences
  for the measurements: a draw's time is now part of the JavaScript call that runs the queue (in the per-API ranking,
  `[apitop]`, `DrawIndexedPrimitive` no longer appears: its time is in `Lock`, `Unlock`, `Present`...). Jit option
  `deferDraws: false` (Node: `ORTHROS_JIT_OPTS`) handles them at the call again.
- **AddRef / Release while bindings are queued** (`REFS_SET`): COM `AddRef` / `Release` stay on the fast path only while no
  queued call may change the object's count. That was "no queued binding at all"; with the draws queued the queue holds
  bindings much longer, and in BFME1's play `IDirect3DTexture9::Release` became a JavaScript call 1.4 M times in 270 s
  (against 0.28 M), each running the queue. A queued Direct3D 9 `SetTexture` / `SetStreamSource` / `SetIndices` whose
  shadow entry was known now records +1 for the object it binds and −1 (a release) for the one it replaces, per object
  (16 entries; any other binding call — Direct3D 8, effects — or more objects: anyone, as before). `AddRef` / `Release`
  then stay on the fast path: the count in memory moves at once, the queued calls move it later, and the value returned
  is the count once both have (the immediate execution's). A `Release` goes to JavaScript (which runs the queue first)
  when the count could reach 0 at the queue's lowest point — all of the object's queued releases before its bindings —
  so that no queued release destroys an object still referenced. Test: `jit-defer-filter.test.js` (randomized bindings,
  `AddRef` / `Release` with counts kept low, and bindings made behind the shadow's back: every result and final count as
  executing every call, and no count reaching 0 on the way).
- The queued COM calls run straight on their object's method (`Com.callQueued`), `dispatch` only for unusual cases.
- Fixed (2026-10-06): a queued call carrying a structure (`SetTransform`, `SetViewport`, `SetLight`, `SetMaterial`, the
  effect `SetVector` / `SetMatrix` / `SetRawValue`) overwrote the local holding its spec with the address of the copy, so
  the spec's `DEFER_STATES` test read a bit of that address (always set: the queue lives at 0x7fdb0000) and switched the
  issued-state filter off until the next call handled in JavaScript. Every redundant state, texture, stream or index set
  after a transform (in practice: after the first object's world matrix of every draw) reached JavaScript.

## A mutex stays on the fast paths (MX_WAITERS, 2026-12-25)

`WaitForSingleObject` / `ReleaseMutex` leave the translated code when a mutex's `MX_WAITERS` flag is set. A release in
JavaScript recomputed it as "some thread is parked in a wait on *a* mutex, or in any multiple wait": one thread parked
in a `WaitForMultipleObjects` on its events (a worker, for the whole run) kept every mutex it met off the fast paths
for good. It now asks whether a parked thread waits on *this* mutex (`mutexParked`, kernel32.js; `Thread.waitObjs`,
`MsgWaitForMultipleObjects` included). Age of the Ring, `startbench --virtual` from boot, 300 virtual s, same guest
instructions (60 061 M) and `--gfx-hash` (six words only: the boot draws almost nothing) in both arms: JavaScript `WaitForSingleObject` 333 990 → 91 454,
`ReleaseMutex` 243 489 → 952; API time, two simultaneous pairs, 0.51 → 0.25 and 0.38 → 0.24 s (first 150 s), 2.56 → 2.19 and 2.26 → 2.09 s (next 150 s). Test:
`mutex-waiters.test.js`.

## Sleep(0): pacing, not work

In play, `Sleep` is the second item of the API time ranking (BFME2: 1.1-1.4 s of API time per 20 s, 30-40 k calls/s).
Those calls are a frame limiter polling the clock with `Sleep(0)` until its next frame (the main thread: millions of
`Sleep(0)`, its other calls `timeGetTime` on the fast path) — pacing that the accounting cannot tell from work. Making the
call cheaper was tried (a `Sleep(0)` with no other thread runnable returning at once without ending the slice): the poll
then ran more often, and the time charged to `Sleep` grew (per 20 s, on vs off in one session: 1438 / 1124 ms, 846 k /
677 k calls) with no frame-time effect; it was reverted. The existing throttle (32 back-to-back `Sleep(0)` with nothing
else to run park the thread 1 ms) is what bounds it.

**The throttled sleep keeps the streak (2026-10-21).** The streak was measured from the end of the previous call: the
throttled call's re-execution after its 1 ms park found 1 ms since the previous `Sleep(0)` and reset it, so every
throttle was followed by 32 more unthrottled turns (BFME1 play: one throttle per ~62 `Sleep(0)`, 700-800 `Sleep` and
~1 900 scheduling decisions per frame). The re-executed call now completes the sleep and the streak goes on from the
wake-up: a throttled spin parks 1 ms at each `Sleep(0)` until work or other calls come between — the same 1 ms pacing
step as before. `tools/bench/sleepspin-bench.mjs` (tools/pe/sleepspin.c: per 16 ms frame some work, then `Sleep(0)` +
`timeGetTime` until the next frame, beside a `Sleep(1)` thread; 5 runs): `Sleep(0)` per frame 483 → 48, scheduling
decisions 1 008 → 137, process CPU per frame 1.35-1.48 → 1.07 ms (medians), frame interval mean 15.98 ms both, p99
16.76 → 16.46 ms. `?dbg=ORTHROS_SLEEP0_KEEP_STREAK=0` restores the former behaviour (read at each call: in-session A/B,
tools/scenarios/bfme-sleep0-ab.txt). tests/sleep-throttle.test.js.
BFME1 play in Node (`startbench bfme-vanilla --bg --input tools/scenarios/bfme-sleep0-ab.txt`, warm profile at 800x600 —
the scenario's clicks are 800x600 coordinates —, four 30 s rounds on / off in one session, load 20-30): `Sleep` calls
per frame 712-757 → 356-395, scheduling decisions per frame 1 645-1 774 → 972-1 085, `Sleep`'s API time 0.30-0.36 →
0.17-0.19 ms per frame; frames identical (p50 26.0-26.1 ms, p99 29.0-30.2 on / 29.3-31.1 off); emulator thread CPU per
30 s 12.8-13.6 s on / 12.8-15.0 s off (medians 13.2 / 13.6: within the noise of the loaded machine). The remaining
`Sleep(0)` are probably turns where another thread was runnable (a yield, not a throttle) or the streak was not yet
built (not verified).

**On a coarse host timer (2026-10-22).** The throttle's 1 ms park is a host wait: on Windows it can last up to a timer
tick (15.625 ms), and the park crossing a frame limiter's deadline then lengthens the frame by that much (BFME1 on the
owner's laptop: frame p90 46.8 ms). The waits of a pacing loop's end are now spun to their deadline when the host is
measured coarse; docs/thread-scheduling.md "Host wake-up overshoot".

**Only a lower priority ready: the spin is throttled too (2026-10-22).** RotWK 2.02's main thread paces its menu with
`Sleep(0)` + `timeGetTime` (lotrbfme2ep1.exe 0x63a1dc: `push 0; call Sleep; call timeGetTime; sub last; cmp period; jb`)
beside a `THREAD_PRIORITY_BELOW_NORMAL` thread that is ready most of the time. The throttle required no *runnable*
thread at all (`hasRunnable`), so that ready lower thread kept it off — yet `Sleep(0)` does not hand the processor to a
lower priority (the pick takes the spinning thread again; the lower one ran only when starved, every STARVE_PICKS = 1 000
picks). The main thread spun ~2 700 `Sleep(0)` per frame in the menu, each ending a slice for nothing (2.58 M in a
195 s `rotwk-quick` run, 99.7 % at that one call site). The throttle now asks whether the yield would run another thread
(`Scheduler.hasYieldTarget`: ready with a priority at least the caller's, a starved one counting as higher — what the
top-level pick after the yield does); with only lower priorities ready the spin is throttled and the lower thread runs
during the 1 ms wait, as it would on another core of a Windows machine. `yieldFrom` answers false in that case too, as
it did in nested runs. `?dbg=ORTHROS_SLEEP0_ANY_READY=1` restores the former condition (read at each call).
`startbench --sleeps` reports per thread the `Sleep(0)` with only lower priorities ready, the call sites and each
thread's priority and state. Measured (`startbench rotwk-202 --bench rotwk-quick --cold`, seeded first launch, the two arms
at the same time, two pairs, load 30-70): main thread `Sleep(0)` 2.58 M / 2.09 M → 298 k / 293 k; menu (28 s): `Sleep(0)`
per frame 2 578 → 118, scheduling decisions per frame 3 182 → ~200, API time 4.45 / 5.89 → 1.54 / 2.48 s, emulator thread
CPU 15.4 / 21.2 → 10.7 / 16.7 s (19.3 / 29.0 → 13.5 / 23.3 ms per frame), frame p50 33.1-33.3 ms in every run; play
(120 s, where the spin was already mostly throttled: 148 → 56 `Sleep(0)` per frame): emulator thread CPU per frame 20.9 /
21.6 → 21.4 / 21.7 ms, frame p50 33.1-33.2 ms, p99 48.5 / 55.0 → 55.4 / 58.1 ms, frames over 40 ms 122 / 157 → 145 / 157
(within the spread of this loaded machine: the play frames' p99 is the game's own heavy frames). tests/sleep-throttle.test.js
(tools/pe/sleepspin_lower.c: 100 paced frames beside a busy BELOW_NORMAL thread, `Sleep(0)` 1 998 801 → 4 200, scheduling
decisions 2 002 004 → 7 403, same run length), tests/sched-priority.test.js.

**Sleep(0) between units of work is not a spin (2026-11-12).** BFME 1.08's skirmish load froze its loading screen on
its first frame for 12-16 s in Node (one frame of 13.6-16.4 s, `wait` 12-16 s of the 51-54 s `load` phase), 21.7 s of
a 23.6 s frame on the owner's laptop. `startbench --stall-report 2500` (once a second while no frame comes: each
thread's calls with their callers, and the threads' states) showed the main thread *working*, not waiting: a loader
that calls `Sleep(0)` at the start of its item functions (lotrbfme.exe 0x5038d0, 0x503450, three more around 0x758500)
and `PeekMessageA` between them, ~9 000 `Sleep(0)` a second, with a `THREAD_PRIORITY_BELOW_NORMAL` thread ready —
only ~30 M guest instructions a second. The throttle took it for a spin: 32 calls within 50 µs with at most two API
calls between, and only a lower priority ready (the 2026-10-22 rule above): each `Sleep(0)` parked 1 ms (`throttled`
179-267 per frame, 12.7-15.5 k over the phase ≈ its `wait`). On Windows `Sleep(0)` returns at once when no thread of
its priority is ready: an emulator artifact. The streak now also requires at most `SLEEP0_SPIN_INSNS` = 128 guest
instructions since the previous `Sleep(0)` (kernel32.js): `?dbg=ORTHROS_SLEEP0_INSNS_HIST=1` with `startbench --sleeps`
gives the gaps per thread, log2 buckets — every frame limiter seen spins under 32 (BFME 1.08 menu and play; RotWK,
BFME II and Age of the Ring below); the BFME 1.08 load phase's main thread 75 % over 256 (most 512-2 048), 20 % under
128 — short runs among the long ones, which no longer reach 32. `?dbg=ORTHROS_SLEEP0_SPIN_INSNS=0`:
the former rule (read at each call).
Measured in Node (`startbench bfme1-108 --bench <name> --sleeps`, warm, one run at a time, load phase = Start click to
the first play frame; same guest work: 34.7-34.9 G instructions in every run):

| bench | before (`=0`) | after | longest frame before → after | main thread throttles per frame |
|---|---|---|---|---|
| bfme1-108-quick | 50.9, 53.9 s | 36.3, 36.7 s | 13.6, 16.4 → 1.8, 2.1 s | 179, 267 → 11, 9 |
| bfme1-108-skirmish | 52.4, 51.4 s | 38.3, 37.3 s | 15.4, 14.7 → 1.8, 1.9 s | 226, 167 → 8, 8 |

A last quick run of the committed code (the yield rule below included): 35.8 s, longest frame 1.8 s, 9.9 throttles per
frame, 1 208 streaks per frame ended by work. `wait` in the phase 14.3-16.2 → 0.7-0.8 s. Menu and play unchanged (quick, play 120 s: 3 592 / 3 591 frames, frame p50
33.0 ms both, p99 44.0 / 44.6 ms, main thread `Sleep(0)` gaps all under 32 instructions, throttles 17.3 per frame).
tests/sleep-throttle.test.js (tools/pe/sleepwork.c: 3 000 units of ~1 500 instructions, each followed by `Sleep(0)`:
no throttle, against > 2 000 with the former rule).
`vm.guestInsns` counts every thread of the machine: after a `Sleep(0)` whose yield ran another thread, the next gap
holds that thread's work and is not taken as the caller's (`sleepStats.yielded`). The other games' loads, one run per
arm (load + loading screen; the machine at load 30-48, so seconds are noisy): RotWK 2.02 `rotwk-quick` 3.5 + 7.7 s
after / 6.1 + 11.5 s before (that run's menu was 3x slower: the machine, not the rule — its loading screen's gaps are
under 32 instructions but 3); BFME II `bfme2-quick` 2.5 + 12.2 / 2.5 + 12.1 s; Age of the Ring `learn-aotr-skirmish`
(`--child`) 5.0 + 12.9 / 5.0 + 12.3, 5.0 + 12.8 s — there the new rule never ended a streak (`work 0.0` in `--sleeps`,
every gap under 32). Their frame limiters (menu, loading screen, play) spin under 32 instructions per `Sleep(0)`. (Two
earlier Age of the Ring runs stayed 316-370 s in `loadscreen`: the skirmish had started, at 387 draws per frame, under
the scenario's 400 — the same in a run where no decision of the rule differed; a variance of the scenario's last
anchor, not of the load.)

**On a virtual clock** (`startbench --virtual`, `ab-virtual`) the rule changes the run: that clock advances only by
sleeps, so the 1 ms throttles were what moved BFME 1.08's map load forward — its loader thread (BELOW_NORMAL) sleeps
1-2 ms at a time and only wakes when time passes. Unthrottled, the main thread's work-and-yield loop never lets the
virtual clock advance: in `ab-virtual bfme1-108 fixes-bfme1-play` (integration of 2026-11-13) the load ran 530 G guest
instructions in 900 s without ending (main: 127 G, done). Age of the Ring's load screen ran other work (7 916 → 5 608 M
instructions) and its play diverged. A real clock (the browser, Node without `--virtual`) is not concerned: time passes
while the thread works. Virtual-clock A/B runs of a load compare with `--dbg ORTHROS_SLEEP0_SPIN_INSNS=0` in both arms
(the former rule: the same guest work).

**The deferred queue's drain has its own accounting entry.** The calls the JIT queued (Direct3D state setters, D3DX
parameter setters) run in JavaScript before the next call handled there (`Vm.drainDeferred`); the drain ran inside that
call's timed window, so whichever call followed a batch (`IDirect3DTexture9::Release`, `GetTransform`...) carried the
batch's cost in the per-API table. `Vm.dispatchThunk` now drains first, timed on a sample like an API call of its own
(`Vm.drainAcctIdx`, named `(deferred queue drain)` in the `[apitop]` / phase reports through `Vm.acctApiName`); the
order of the calls is unchanged. tests/drain-acct.test.js. BFME1 in Node: the drain is the largest API entry, 0.66-0.75 ms
per frame for 148 drains per frame in play (5 µs each), 0.86 ms per frame (172 drains) in the menu — time the per-API
table used to spread over the calls that followed the batches. Dispatch cost unchanged (tools/bench/apicall-bench.mjs, 2×7
runs alternated: 278 / 269 ns before, 279 / 277 ns after).

**The drain, profiled (2026-10-22).** BFME 1.08 play, Node (`startbench --cpu-prof <file> --cpu-prof-window
play:60:120`: a V8 sampling profile of one minute of play): the drain is 1.6-1.7 ms per frame by the accounting, 152
drains of ~15 calls (~2 200 queued calls per frame reach JavaScript: state sets that change something — the issued-state
filter drops the others on the fast path — and draws), ~0.7 µs per call. Inside it: the queue loop itself (records,
`Ctx` binding, `Com.callQueued`) 14 %, the recorder's work for the draws (buffer bytes copied into the ring 13 %, `flush`
6 %, the vertex ranges a draw reads 6.5 %, textures and streams 5.5 %), the state handlers (SetRenderState 6 %,
SetTexture 6 %, SetTextureStageState 5 %, the state-use report's `noteState` 3 %, the state tables 2.5 %, the
bindings 5 %). No single waste: the Direct3D work of the game itself. Slow frames (> 40 ms) drain 2.2-2.5 ms against 1.65
on average: more draws, not a stall. (Measured again 2026-11-12 along a High-detail skirmish: the drain 0.87 → 1.17 ms per
frame, the pure setters 0.17-0.19 ms of it — sending them raw to the render worker could not reach −0.3 ms: no-go,
docs/frame-accounting.md "CPU margin along a skirmish".) What the profile did find was outside the queue:

- **Refused buffer locks.** ~290 `IDirect3DVertexBuffer9::Lock` per frame failed with D3DERR_INVALIDCALL: the game locks
  one dynamic vertex buffer once with DISCARD, never unlocks it, then locks it again ~290 times per frame with
  NOOVERWRITE (never unlocked either; nothing is drawn from it). Direct3D 8/9 buffer locks nest (each Unlock ends one;
  surface locks do not): `Buffer.Lock` now accepts a buffer already locked — the earlier locks wait under the latest
  (`lockStack`, past 16 the oldest two merge into one wider range: bounded for a program that never unlocks), each Unlock
  ends the latest and writes its range back. Lock 1.2-1.4 → 0.6-0.8 µs per call. The game now does what follows a
  successful lock — it fills those vertices — so this fidelity fix costs it guest time: ten minutes of play in Node
  (the whole branch against the tree before, run at the same time) 83.6 → 108.9 G guest instructions, guest 12.4 → 13.8 ms
  per frame, API 2.33 → 1.94 ms per frame; frames over 40 ms 23 → 24 per minute. tests/d3d-buffer-lock-nest.test.js.
- **Failure reports.** Every failed COM call built its report key (`Interface::Method=code`, a string) to look it up:
  0.23 ms per frame for those locks alone. `Com.failed` first looks the code up in a per-method set (`failedSeen`,
  transient): 490 → 51 ns per failing call (tools: a dispatch loop of one failing method, 5 alternated runs).
  tests/com-object-refs.test.js.

## PeekMessage polling: pacing that now waits (src/win32/poll-idle.js since 2026-11-18; user32.js peekIdle before)

Vice City's `api` time (19.5 ms per frame on the owner's PC, 17-19 ms here, 60 % of the emulator thread) was not
Direct3D work: its frame limiter calls `PeekMessage` (and `QueryPerformanceCounter`, on the WASM fast path) in a loop
until its clock reaches the next frame — ~24 000 empty `PeekMessage` calls per frame, nothing else between them
(`tools/bench/startbench.mjs --api-seq 600@45 --jit-profile`: `PeekMessageA [+1 fast timer] x599`). In Node, per frame of the
drive: `PeekMessageA` 9.6 ms (24 k calls, 0.4 µs each), `DrawIndexedPrimitive` (with the queued setters it runs) 0.6 ms,
everything else < 0.5 ms. The game's state setters reach JavaScript non-redundant (counted over a drive: 120 render /
stage states the filter dropped, 23 of 960 k `SetTexture`, 1 of 660 k `SetIndices` changing nothing): filtering more
would not pay there. Windows would burn a core the same way; here it burns the emulator thread, and the frame
accounting charged it as work.

**Decision.** An empty `PeekMessage` that is part of such polling waits instead of spinning: after 64 empty calls in a
row (each within 50 µs of the previous one, at most one other JavaScript API call of the thread and 4096 guest
instructions between them — Vice City's polling runs 64-127; a loop pumping messages between small chunks of computation
with no API call is work, not polling, and is not slowed down) with no
other thread runnable, the call parks the thread (woken early by a message), and again every 8 calls while the
polling goes on — to the guest, an OS preempting a spinning thread. So that it is never made late: the times at which
the thread's bouts of polling ended (its next frame) give the shortest interval between them; the thread waits (at most
2 ms at a time: the browser worker stays in `Atomics.wait`) until 0.4 ms plus the latest overshoot of its waits before
the expected end, then spins until shortly after it — a limiter polling at a steady rate, relative or absolute
deadline, sees its clock reach the deadline at full speed. Without an estimate, or past it, the waits are 0.25 ms. A
bout that ended right after a wait counts up to the start of that wait (shorter: more spinning, never later); waits
that last longer than asked (a host whose timed waits follow a coarse system timer, as Windows timed waits may, other
threads run after the wake-up) widen the margin by their
overshoot. The time waited is `wait` in the frame accounting (pacing). `?dbg=ORTHROS_PEEK_IDLE_MS=0` (or the harness
input `dbg:ORTHROS_PEEK_IDLE_MS=0`) turns it off; `=<ms>` sets the short waits. Test: `peek-idle.test.js` (a frame
loop on the virtual clock: calls per frame, frames on time once learned, absolute deadlines, a higher rate, waits
rounded to 1 ms and to a 15.625 ms timer, no wait with other calls between or with a message).

Also: `dueTimer` (every `PeekMessage`) reads the clock only when the thread has a timer; DirectSound logs its
diagnostic lines (creation, first plays and unlocks with a scan of the contents) for the first 32 buffers only (Vice
City creates or duplicates a buffer per sound: ~11 log lines, each posted to the page, per frame) and copies 3D
parameters without `structuredClone`.

Measured (2026-10-06, `tools/scenarios/vicecity-drive.txt`, this tree against main, both at once, launch order
alternated, `--gl-discard`; 4 pairs, the 22 s drive and the 38 s after it), per frame: `api` 4.1 / 3.5 ms against 16.4 /
17.5 ms (-75 / -80 %), `guest` 11.2 / 10.1 against 14.8 / 14.4 ms (the polling loop's own code); 29.8 / 30.0 fps both;
frames > 40 ms 49 / 14 per minute against 69 / 24, > 50 ms 12 / 4 against 20 / 7 (fewer in every pair); p99 40-48 ms
against 45-58 ms. Emulator worker CPU over the drive: 10-11 s against 21-22 s of 22 s. With SwiftShader drawing (2 pairs)
the same `api` figures (3.7 / 3.0 against 17.2 / 18.4 ms). Node (`startbench.mjs --input vicecity-drive.txt`, on vs
`dbg:ORTHROS_PEEK_IDLE_MS=0` at once): `api` 1.5 against 11.2 ms per frame, thread CPU 8.0 against 22.0 s, 654 / 656
frames, p50 33.3 both. What remains of `api` in the browser: `DrawIndexedPrimitive` with the setters it runs and the
render-worker recording (~2.4 ms; recording 1.3 ms of it by `ORTHROS_REC_TIME`), `PeekMessage` spinning near the
expected end (~1 ms), buffer locks, DirectSound. BFME2 play (no such polling: no wait taken): unchanged (30.2 fps both,
`api` 4.4 / 4.3 ms).

## DirectInput polling waits too (src/win32/poll-idle.js, 2026-11-18)

An audit of the owner's telemetry (2026-11-18): Age of the Ring's intro movies (1024x640 Bink, 24-25 fps) kept the
emulator worker busy 91 % (work 38.6 ms per frame: guest 24.0, `api` 12.9), no wait. In Node (`startbench.mjs aotr-10
--child`, a scenario of the intro: phases +4..+14 s and +14..+24 s after the first frame) the main thread re-acquires and
reads the keyboard — game.dat+0x984b4: `Acquire`, then `GetDeviceData` of one event, nothing there — ~12 300 times per
frame, 2-4 K guest instructions and a `timeGetTime` (JIT fast path) per pair, until the next picture is due; no other
call between: PeekMessage's polling detection never saw it.

**Decision.** PeekMessage's detection (user32.js `peekIdle`) became a module shared by every polling API,
`poll-idle.js` (`pollIdle`, `pollWait`, `pollFound`; the thread's `pollIdle` state): an empty poll of a thread — a
PeekMessage without a message, and DirectInput's `Acquire` of an acquired device, `GetDeviceData` without data,
`GetDeviceState` of an unchanged state, `Poll` (which now answers DI_NOEFFECT, as DirectInput does for keyboards and
mice) — counts, and the polls of all of them make one chain; a DirectInput wait ends at once on the device's input.
Three changes to the shared logic, each found on this intro:
- no wait only while a ready thread of the poller's priority or above (`hasYieldTarget`, as the Sleep(0) throttle) would
  get the processor: the intro has a THREAD_PRIORITY_BELOW_NORMAL worker ready most of the time, and counted
  (`hasRunnable`) it refused 5.5 M waits in 12 s — it now runs during the waits, as on Windows (this holds for every
  game polling PeekMessage too: `?dbg=ORTHROS_POLL_ANY_READY=1` puts the old rule back alone, for an A/B);
- the call after a wait goes on with the streak however late it comes (that worker keeps the processor until its slice
  ends, 0.25-0.5 ms: every wait broke the streak; the lateness feeds the overshoot margin instead);
- a poll that finds something (a message) restarts the timing chain only within a bout of polling: the intro takes a
  message every frame among its frame's other calls, which erased each bout's end — no frame interval was ever learned.

Measured (Node, this server, the intro, main then this tree back to back, load 16-34; per frame of the two 10 s phases,
240 frames each in both): `Acquire` + `GetDeviceData` 12 700 + 12 700 → 476 + 476 calls; emulator thread CPU 41.7 →
20.0 ms (10.0 → 4.8 s per phase); `wait` 0 → 22.3 ms; guest 31.6 → 17.7 ms; `api` 10.0 → 1.6 ms; frame time p50 41.7 /
41.8 → 41.7 / 41.6 ms, but p90 43.0 / 43.3 → 50.0 / 49.7, p99 45.9 / 48.9 → 54.5 / 54.0, frames over 50 ms 1 / 0 → 24 /
19 per phase (see below). The bouts of polling end on the movie's own grid: no picture is skipped or added.

The frame times spread more in Node, and that is this host: the polling's bouts end on the movie's grid (intervals of
41 and 42 ms on the 1 ms timer, predicted ends met within 0-1.6 ms), but the frame's own work (Bink decoding, 29 M guest
instructions) runs slower after the waits — 10-29 ms against 9-13 ms with the same tree spinning (the waits turned off,
the bookkeeping on) — because this server's CPU clock drops while the thread sleeps (AMD EPYC VPS, `schedutil`): a fixed
4.8 ms compute chunk takes 14.5 ms right after 30 ms of 2 ms `Atomics.wait` (scratch micro-benchmark). Not measured on
the owner's laptop. `?dbg=ORTHROS_PEEK_IDLE_MS=0` turns every polling wait off. Test: `peek-idle.test.js` (a loop
re-acquiring and reading a keyboard waits, a key ends the wait at once).

## Effects (src/win32/d3dx9-effect.js)

- Shader constants are compared per stage: a pass's bindings are compared with the device's registers only when that
  stage's constants changed (`vsConstVersion` / `psConstVersion` on the devices, recorded for the render worker too).
- A pass state (render / stage / sampler state, shader) the device already holds is not sent again, at `BeginPass`
  and at `End`'s restore (the device handler would do nothing).
- A sampler parameter whose states are constants is not compared again at each commit while its register's state
  table is unchanged since they were applied (`StateTable.ver`).
- How a pass state picks its shader is resolved once per pass; a texture parameter set to the texture it holds does
  not take and drop a reference.
- A parameter's version moves only when a setter changed one of its words: BFME2 play sets ~1 600 parameters per frame,
  three in four to the value they hold, and an unmoved version leaves the shader bindings (and preshaders) reading it
  alone. Parameter blocks still record such writes.
- Float constants are moved as raw words: a binding whose components are all float words (or zeros) is gathered from
  the parameter's words and compared with the registers' words in one pass (no copy, no float decode / encode); the
  float setters store the words they are given. Bits are kept (-0, NaN payloads): -0 against +0 counts as a change (one
  upload more), never the other way round. Other bindings (integers or bools in float registers, integer / bool
  registers) go through fillers specialised by output type.
- A shader's sampler binding keeps the register state table it applied its constant states to: while that table is
  unchanged only the texture is compared. Device methods are resolved once per effect (no lookup by name per call);
  parameter handles index a slot array.
- Measured (2026-10-06): `tools/bench/effect-bind-bench.mjs` 1.4-1.8 ms -> 0.65-0.7 ms per frame of 300 objects; BFME2
  play in Node, in-session A/B with `dbg:ORTHROS_FX_BIND_OFF` (5 pairs of 20 s phases, 2 runs): api -0.25 and -0.37 ms
  per frame, every pair lower; RotWK -0.14 / -0.16 ms. Browser (`--gl-discard`), in-session `*-fxbind-ab.txt`: BFME2
  api -0.33 / -0.33 ms per frame (every on phase below the next off one), RotWK -0.27 / -0.27 ms; concurrent BFME2
  phase runs against the previous build: api -0.8 ms per frame (every 20 s phase -0.7 to -1.0) and -0.3 to -1.1 ms in a
  second pair; `BeginPass` (which also runs the queued setters) -0.12 to -0.3 ms. Frame rate and >33 / >40 ms frames:
  no difference beyond the noise (play at 30 fps either way on this server).
- Not kept: register ownership (each register remembering the binding that wrote it, so that a binding left unchanged
  but on a stage changed by others needs no comparison). BFME2 play: 79 % of shader binds find their stage unchanged,
  the bindings of the others changed with their parameters; unchanged bindings on a changed stage were 0.25 % of the
  visits, 3 % of those still owned — less than the bookkeeping cost.

### Per pass and per object (2026-10-06)

Where the time went (BFME2 play in Node, 60 s, base build; frame accounting per API call, the queue's drain measured
apart, and a V8 profile): per object drawn the game calls `SetTechnique`, ~32 parameter setters, `Begin(flags 6)`,
`BeginPass(0)`, ~3.7 x (setters, `CommitChanges`, a draw), `EndPass`, `End` — 33 objects, 38 passes per frame in that
profile's scene (the play phase of the later measurements draws 25-29 objects of one pass each per frame, below). Of
`BeginPass`'s 15.7 µs (all its own: nothing queued before it), the shader states took 70 % (`bindShader` 45 %, the
array selector picking the vertex shader 7 %), render states 18 %; the time of `SetTechnique` / `Begin` was the queue
(above). `End` restores ~4.5 render states per object that the next `BeginPass` sets again (350 k + 366 k
`SetRenderState` per minute: real changes, the game's own state calls come between them).

- **One shape per record**: parameter nodes (with their handle, version, leaf type, compiled sampler states),
  techniques, passes, shader records and effect objects get every field at creation. Fields added at first use made
  the nodes of different parameters different hidden classes, and the sites reading them in the setters, the bindings
  (`b.top.version`) and the preshaders' input checks megamorphic. `version ?? 0` is gone with it.
- **Pass operations**: the plain device (`plainDev`) taken once per pass applied, not per operation; a state whose value
  is a constant read once at compile time; a shader an expression picks in an array kept per element on the state's
  resolution (no map lookup per commit); the device's shader compared by object (`sh.impl`) instead of through its COM
  record; `BeginPass` lists of all / dynamic operations' functions. The commit list is not rewritten when the same pass is
  begun again on the same device shadow (only `publishCommit` writes it).
- `SetBool` / `SetInt` / `SetFloat` set one number without an array per call.
- **Parameter blocks**: an entry is compared and written only when the version of its top-level parameter moved since
  the block last wrote it (recorded or applied) — any write changing one of its words moves it, through an element, a
  member, the whole array or raw bytes. Test: `d3dx9-effect-bind.test.js` (each way, and a block recorded while
  another is applied).
- Measured (2026-10-06 and 2026-10-14; this tree, with the queued technique calls of the section above, against the
  wave's base ca01ae8 or its pre-rewrite equivalent; base and branch run at the same time, launch order alternated;
  `api` = mean API time per frame of the play phase; Node `startbench --bg`, `bfme2-startup.txt` /
  `rotwk-startup.txt`):
  - `tools/bench/effect-object-bench.mjs` (instructions per frame, `perf stat`, 2 runs each): JavaScript calls 3.75 M ->
    3.19 M (-15 %); `--jit` (guest code, deferred queue) 6.34-6.62 M -> 5.70-5.85 M (-11 %). In that bench the queued
    technique calls themselves are a wash (`--no-defer` 5.68-5.77 M): the gain is the per-object work in JavaScript.
  - Node, BFME2, 5 pairs: api 6.58 -> 6.09, 9.07 -> 8.18, 7.38 -> 8.31, 10.88 -> 9.30, 5.88 -> 5.54 ms per frame
    (-0.3 to -1.6; one pair +0.9 where the branch's guest code also ran 11 % slower: a loaded server); the effect calls
    (`SetTechnique` + `Begin` + `BeginPass` + `End` + `ApplyParameterBlock`, queue drains included) -0.27 to -1.04 ms
    per frame in the four others. RotWK, 4 pairs: api 3.53 -> 2.98, 3.68 -> 2.97, 8.61 -> 7.68, 3.18 -> 2.68 (every
    pair lower, -0.5 to -0.9); effect calls -0.31 to -0.71.
  - Node, BFME2, the queued technique calls alone in session (`dbg:ORTHROS_FX_DEFER_OFF`, 20 s phases, 2 runs in each
    order): every on phase below its off neighbour, api -0.09 to -1.14 ms per frame (median -0.5).
  - Browser (`--gl-discard`), BFME2, 4 pairs: api 4.9 -> 4.4, 4.3 -> 4.0, 5.7 -> 5.5, 4.5 -> 3.8 ms per frame; effect
    calls 1.89 -> 1.34, 1.42 -> 1.15, 2.17 -> 1.57, 1.49 -> 1.04. In session (`bfme2-fxdefer-ab.txt`, one run): effect calls -0.08 to -0.26
    ms per frame, api within the noise (-0.2 / +0.2 / -0.1). Frame rate: 30 fps either way (the game's own cap on
    this server). The draws per frame of these pairs were not kept: BFME2's play lands on a light view (~134
    `DrawIndexedPrimitive` per frame) or, in other runs, a heavier one (~210), and a pair compares only when both sides
    land on the same one (an outside review saw the branch on the heavy view with api +0.1 under a load of 40-57, and
    -1.0 ms per frame on a heavy / heavy pair).
  - Browser, RotWK, 2 pairs: api 4.4 -> 3.9, 3.4 -> 3.1 ms per frame; effect calls 1.21 -> 0.92, 0.74 -> 0.53; fps
    27.3 -> 28.1 (a loaded server) and 29.6 -> 29.7. RotWK's play alternates between two views (~158 draws / 20 passes
    and ~175 draws / 19 passes per frame): either tree lands on either one (the Node pairs had both ways round), so the
    per-call figures of a pair are not always the same scene; the branch had the heavier one in both browser pairs.
  - Re-measured 2026-10-14 after the review (this tree with the review fixes against a fresh ca01ae8 worktree, run at
    the same time, launch order alternated; no warm profile: the scenarios create the profile; load average 8-16;
    draws = `DrawIndexedPrimitive` per frame of the play phase, passes = `BeginPass` per frame):
    - Browser (`--gl-discard`), BFME2, 3 pairs, all on the light view (134 / 134 draws): api 4.1 -> 3.8, 3.6 -> 3.2,
      4.1 -> 3.7 ms per frame (-0.3 to -0.4); calls reaching JavaScript 5143-5304 -> 4334-4398 per frame; guest
      12.0-12.6 -> 12.2-12.8 ms; 30.1 fps either way.
    - Browser, RotWK, 4 pairs: same view in two — 233 / 235 draws: api 4.4 -> 3.6; 235 / 234: 4.0 -> 3.7 —; in the
      two others the views differed (274 base / 235 branch: 4.0 -> 3.7; 234 base / 275 branch: 4.0 -> 3.5, lower with
      the heavier view); calls reaching JavaScript 5931-6265 -> 4945-5236 per frame; 29.7-29.8 fps either way.
    - Node (`startbench --bg`), BFME2, 2 pairs (134 draws per frame each side; "29 passes per frame" was first written
      here, a figure no log of these runs keeps; later Node runs counted 25 or 29, the browser 25-28.5): api 5.23 -> 4.70, 5.30 ->
      4.82 ms per frame; effect calls (`SetTechnique`, `Begin`, `BeginPass`, `EndPass`, `End`, `CommitChanges`,
      `ApplyParameterBlock`, queue drains included) 1.07 -> 0.72, 1.06 -> 0.76. RotWK, 2 pairs (234-236 draws, 23
      passes): api 3.27 -> 2.68, 2.82 -> 2.32; effect calls 0.96 -> 0.62, 0.78 -> 0.51. Guest time within ±0.4 ms.
    - The BFME2 heavy view did not occur in these runs.
  - Re-measured 2026-10-14 after merging main (fd93b77: queued draws, light / material / FVF filter, snapshots) and the
    stale-pointer fix below, against a fd93b77 worktree; run at the same time, launch order alternated; warm profiles
    (copies); load average 14-30 (one spike to 87, the run it hit discarded). Passes = `BeginPass` calls per frame of the
    play phase ([apitop] in Node, the phase's call counts in the browser); objects = `SetTechnique` per frame:
    - Node (`startbench --bg`), BFME2, 2 pairs, 25 objects / 25 passes per frame each side: api 6.17 -> 5.48, 6.09 -> 5.60
      ms per frame (-0.69, -0.49); effect calls (`SetTechnique`, `Begin`, `BeginPass`, `End`, `ApplyParameterBlock`,
      queue drains included) 1.79 -> 1.19, 1.76 -> 1.29. These two pairs are the high end: a review reproduced -0.30 and
      -0.36 in its like-for-like pairs, and a further 5 pairs (after the review fixes, 1-minute load 2-27) gave, passes
      per frame base / branch in brackets: 4.46 -> 4.07 and 4.46 -> 4.11 (29 / 29: -0.39, -0.35, the only like-for-like
      ones; effect calls 1.34 -> 0.98, 1.37 -> 0.96), 4.82 -> 4.58, 5.40 -> 5.15, 4.27 -> 4.07 (25 / 29: -0.24, -0.25,
      -0.20, the branch drawing 4 more passes per frame). The gain in BFME2 Node play is therefore about -0.3 to -0.4 ms
      per frame like for like, -0.5 to -0.7 at most. Passes per frame in Node are 25 or 29 (not always 25), and the two
      sides of one pair can differ: a pair is compared like for like only when both sides have the same count. RotWK, 4 pairs, 22 objects / 23 passes per frame each side: api
      3.90 -> 3.23, 3.84 -> 4.40, 3.86 -> 3.32, 3.09 -> 2.71 (-0.67, +0.56, -0.54, -0.38); effect calls 1.94 -> 1.30,
      1.95 -> 2.17, 1.91 -> 1.25, 1.65 -> 1.07. The +0.56 pair: the branch's `BeginPass` (which runs the queue: the setters
      and draws queued before it) took 82 µs per call against 36-45 in every other run of either tree, the same guest
      instructions per frame within 3 %; not reproduced in the two pairs run after it.
    - Browser (`--gl-discard`), BFME2, 3 pairs, all 134-135 draws per frame: api 5.4 -> 4.5, 4.3 -> 3.9, 4.2 -> 3.8 ms per
      frame (-0.9, -0.4, -0.4); fps 27.5 -> 28.0 (the loaded pair), 29.8 -> 30.0, 30.0 / 30.0. Objects (= passes) per
      frame 28.5 base / 25.0 branch in the first pair, 25.1 / 25.1 in the third: the number of objects the game draws for
      the same 134 draws varies between runs — the "25-29" seen across these documents.
    - Browser, RotWK, 4 pairs: one on the same view (235 / 234 draws): api 3.9 -> 3.5; in the three others the base landed
      on the heavy view (275 draws) and the branch on the light one (229-235): 3.8 -> 3.5, 4.4 -> 3.8, 4.2 -> 4.2 — not a
      like-for-like comparison. That the branch was on the light view in all three was checked for a fidelity effect: a
      branch run of `rotwk-fxdefer-ab.txt` (the queued technique calls switched off and on every 20 s) stayed on the heavy
      view (274-283 draws per frame) in every on and off phase alike.
    - Snapshot oracle (`snapshot-check.mjs bfme2 --at 180 --then 30000 --jit`): identical after 30 000 slices.
- **Release**: an effect frees its process-heap blocks when its last reference goes (the handle block with its
  description cache and technique slots, the commit list, the restore lists of its techniques, the empty list of
  `D3DXFX_DONOTSAVESTATE`); the queue has run by then (every call handled in JavaScript drains it first). Before, every
  effect released kept them, a few hundred bytes to a few KiB per effect created. Test: `d3dx9-effect-bind.test.js`.
- **A pointer kept after the Release** (fixed after a review of the above): `Effect.destroy` freed the handle block, the
  commit list and the restore lists, but the object's +12 / +20 words still pointed at them, and the queued effect
  calls' guard (`DEFER_HANDLE` / `DEFER_OBJ`) checked only that +12 was non-zero — not `COM_MARKER`: a call through a
  stale pointer (undefined behaviour on Windows, but no reason for Orthros to write into memory the heap has handed to
  someone else) made the fast path write the technique slots, the pass count, the restore list's and the commit list's
  shadow entries into reused memory. Now: `Com.dispose` clears +12 and +20 of every released object (after its
  `destroy`); the queued effect calls and `GetParameterDesc` require a live object (`COM_MARKER`) whose handle block
  names it back (`FX_OWNER`, written by `createEffect`, cleared by `destroy`); the device's state shadow names its device
  too (`SHADOW_OWNER`, +4 of the block); `IDirect3DSurface::GetDesc` requires its description right after the object
  (+12 == this + 24). A live object of another kind at a stale pointer's address therefore never passes for an effect,
  a device or a surface either: the call goes to JavaScript, which reports the unknown object (E_POINTER) or calls the
  object found there by method name. The other fast paths reading COM words already checked the marker (AddRef /
  Release, the issued-state filter, the surface description). Tests: `jit-defer-technique.test.js` (a released effect
  with its stale words and freed blocks reused: every call to JavaScript, nothing written — failed before the fix: all
  six calls on the fast path; run three ways: the stale words alone, with the COM marker put back too so that
  `FX_OWNER` is the only guard left, and with the handle block naming the object again so that `COM_MARKER` is — each
  guard removed on its own makes its variant fail), `jit-param-desc.test.js` (`GetParameterDesc` with the marker
  cleared, then with the block not naming the object: JavaScript each time), `com-object-refs.test.js`, `jit-defer-filter.test.js`, `jit-surface-desc.test.js`.
- **Spec bits** (merge with the draw work): the technique-call flags moved to bits 14, 15 and 31 (`DEFER_FX_*` uses 27-29);
  a spec's structure-words field is 6 bits (`DEFER_WORDS`, the largest structure a light's 26 words; `deferSpecs`
  rejects a field out of range).
- Test of the shaders picked in an array (the per-element cache, the device's shader compared by object):
  `d3dx9-effect-bind.test.js` — passes indexing a shader array by `round(Sel)` and `round(Sel + 1)` with indexes out of
  range (clamped, ±1e9 included), the device's shader set directly between commits (to none or another element),
  against the reference path after every call.

### Effect pass plan (2026-11-18): measured, not kept

An outside audit of main cf698a2 (Node, Age of the Ring, 29.2 fps) found 1.53 ms per frame of V8 samples in
d3dx9-effect.js, the pass application first (117 `BeginPass` per frame in its scene), and proposed applying each pass
as a precomputed plan in one call. Measured here first — AotR skirmish (`fixes-aotr-play`'s start), Node, virtual clock,
`--gfx recorder`, play +25 to +45 s: 30 `BeginPass` and 185 `CommitChanges` per frame in that window, 488 frames:

- `BeginPass` ~11 µs (frame accounting, its own work: the queue's drain is timed apart): its two shader bindings
  ~5.7 µs — the stage's constants compared again after another object's shaders wrote it, sampler states walked again
  after `End` and other objects changed their tables (~1.4 µs of `SetSamplerState` / `SetTexture`), preshaders —, render
  states ~2.6 µs (half of them a real change: `End` restored them, ~5.3 per object), ~11 device calls per pass. A commit
  ~1.1 µs: 92 % of its shader bindings find their stage unchanged, 85 % of the constant bindings are skipped, 95 % of the
  sampler bindings take the texture-only shortcut. In all ~0.6 ms per frame of a thread at ~20 ms per frame; about
  1 M user instructions per frame in d3dx9-effect.js (perf).
- Tried (not kept, not in the public repository: two commits 7359c58 and d0be6c4 on c8e0d4c, local branch
  `d3dx-pass-plan-experiment`; its patch kept as evidence under `data/proof/d3dx-pass-plan/` when saved there): (1) each pass compiled into typed arrays
  (kind, arguments, constant values, value functions, objects) applied by one loop in state order, sampler parameters
  likewise, the top-level parameters' versions side by side for the bindings' and programs' checks; (2) on top, a
  commit applying only the operations that read a parameter changed since the pass was last applied, when the device
  changed nothing the pass sets meanwhile (state version, each stage's constant version, its shaders, the version of
  each of its registers' sampler tables; never with two operations setting one state from different sources, nor with a
  rarer operation). Both exact: the same device calls, in order and with their arguments, as the base on the bind
  test's random sessions and on a session covering every pass-state kind (a shader picked by an expression, states
  from parameters and expressions, stage / sampler / pass sampler / texture / FVF / light / transform states, state
  blocks recording, a state manager) — 93 000 steps, ~110 000 device calls —, nine mutations of (2) each caught; and the
  same render command stream in AotR play (`startbench --gfx-hash`: 149 816 745 words, hash d97d40d5, in every run of
  the base and of each variant) and in RotWK play with (1) (`rotwk-short`'s start, play +20 to +40 s: 91 755 938 words).
- Not faster. Instructions (perf stat, one process per variant): `effect-object-bench` 11.19-11.28 G → (1) 11.29-11.35 G,
  (2) 11.49-11.50 G; `effect-pass-bench` 2.29-2.38 G → (1) 2.40-2.45 G, (2) 2.54 G. AotR play: user instructions per
  frame outside the guest's code and the compilers 23.3 / 21.7 M (two base runs) → (1) 21.7 / 23.0 M, (2) 24.1 M — the
  base's own spread (1.6 M between its two runs) is larger than the whole pass application; `BeginPass` 12.7-13.8 → 12.2-14.2 µs per call.
  RotWK play (19 `BeginPass` per frame): 9.9 → (1) 11.4 M per frame, `BeginPass` 11.1 → 11.0 µs. (2)'s bookkeeping (a
  changed-parameter list kept by every setter, the device's versions noted after every application) costs more than it
  saves: a commit binds its shaders again anyway whenever the world matrix moved — nearly always —, and what it skips
  is cheap. What `BeginPass` spends is the device's work (states `End` restored, constants and samplers other objects
  changed), not the closure dispatch a plan removes.
- Kept: the tools — `startbench --gfx-hash` (the recorder's command words hashed at every scenario mark: an API-layer
  change compared word for word with its base on the same guest work) and `Math.random` seeded under `--virtual` (the
  guest's random bytes — CryptGenRandom, RtlGenRandom, CoCreateGuid — made two unseeded runs of one tree differ from
  the main menu on).
- For measurements of this size: the V8 profile's and perf's attribution by file moves with V8's inlining from run to
  run (d3dx9-effect.js 0.26 or 0.98 M instructions per frame in two runs of one tree, the rest in its callers), so
  compare the API path as a whole, and in-process A/B (dbg switches) rather than separate runs.

## A big battle (2026-11-18): the API layer measured, its structural routes judged

An outside audit (Node, Age of the Ring at High: API 4.1 ms per frame, the drain 3.25 ms in 288 drains, `BeginPass` 0.86
ms) asked whether the Direct3D layer should run in WebAssembly (setters and draw recording writing the command ring
without JavaScript dispatch) or on another worker fed by a guest-memory queue, the earlier no-go (raw setters to the
ring, docs/frame-accounting.md "CPU margin along a skirmish": at most 0.29 ms per frame) having been measured on BFME1,
whose drain is ~3x smaller. The owner's telemetry agrees on the share: Age of the Ring play on his laptop (render
worker, 350-530 draws per frame) spends 4.2-6.1 ms of `api` in 21-23 ms of work per frame (19-28 %).

**The battle.** `tools/scenarios/aotr-battle.txt`: aotr-endurance's skirmish (the player and a Death March AI against a
Death March AI, the fixed start position), a mark every minute of play for 15 min. Node, virtual clock (the same guest
work in every run), `--gfx recorder --gfx-hash`, the profile at StaticGameLOD High, 1024x768. The armies come from the
6th minute; from the 11th the enemy takes the player's fortress in view. Per frame (`startbench --queued-hist`: the calls
per frame by API, the drained ones included):

| phase | draws | queued calls | drains | api ms | drain ms | `BeginPass` ms | guest ms | thread CPU ms | ring words |
|---|---|---|---|---|---|---|---|---|---|
| play, minutes 1-5 | 424-428 | 8 500-8 600 | 297-301 | 3.8-4.0 | 2.9-3.1 | 0.82-0.86 | 14-18 | 19-23 | 84 k |
| battle, minutes 12-15 | 1 850-2 490 | 30 000-35 300 | 832-863 | 15.0-17.6 | 13.2-16.4 | 2.0-2.1 | 45-52 | 64-76 | 1.15-1.62 M |

In the battle the API is 22 % of the emulator thread; the guest's own code is 70 %. Per queued call the drain stays
~0.45 µs: the work grows with the draws (each drawn unit: its parameters, a commit, a draw), not per call.

**Where the drain goes** (V8 profile, 30 s windows, ms per frame, play minute 1 → battle minute 12): effect commits
(`CommitChanges`) 0.50 → 5.0, of it `bindShader` 3.4 — 78 % of that in one line, the compare-and-copy of a binding's
float words into the registers (`setFloatPlan`); draws 0.70 → 3.6, of it the recorder's `syncConsts` 1.7 (the copy of
the changed constants into the ring: 92 % one line); the queue loop itself 0.44 → 1.5 (~50 ns per record); the effect
parameter setters 0.43 → 1.8; the device setters 0.39 → 1.0; `Begin` / `End` / `SetTechnique` 0.14 → 0.5. Outside the
drain, `BeginPass` 0.75 → 1.9 (its own `bindShader` 0.5) and `ApplyParameterBlock` 0.14 → 0.85. **Shader constants are
~45 % of the battle's API time** — the parameters written (1.3 ms), bound to the registers (3.9), copied into the ring
(1.7): 1.2 M words compared per frame in 5 800 bindings, 97 % of them in contiguous plans (2 430 bindings of ~470 words:
the units' bone palettes, set by `SetRawValue`), 1 840 bindings finding their parameter unchanged and the registers
equal. Dispatch is not the cost: the queue loop and `Com.callQueued` are 1.7 ms of the battle's 16.

**Kept: contiguous bindings copied as runs** (`setFloatPlan`; `planOf` notes `run`, the first parameter word, when every
component takes the next word). Compared up to the first difference, then one typed-array copy of the rest: the same
registers and the same changed flag as the word loop, so the same `constTouched` ranges, versions and commands. Battle
minute 13 (identical frames, same profile window): `bindShader` 4.09 → 2.03 ms per frame, the drain 11.45 → 9.71 ms;
control minute 12 (both arms off) 4.70 / 4.71 and 13.59 / 13.29. Play minute 1: 0.73 → 0.69 (nothing to see: 19 k
contiguous words per frame). Command stream identical (`--gfx-hash` at all 22 marks, 4.66 G words, the switch flipped
every minute). Micro-benchmark (one binding of 144 contiguous words, changed / unchanged): word loop 376 / 370 ns, runs
94 / 196 ns. `dbg:ORTHROS_FX_RUNS=0` (or `ORTHROS_FX_BIND_OFF`): the word loop. The randomized binding test
(`d3dx9-effect-bind.test.js`: row matrices, vector arrays, a binding clipped at the last register) catches a run copied
one word short and a wrong changed flag.

**Route 1, the API layer in WebAssembly: no-go.** What it could remove without moving the device, the effects and the
recorder into guest memory is the dispatch (1.7 ms in the battle) and the setters' own JavaScript (2.8 ms); the commits
and passes (7 ms) and the draw recording (3.6 ms) read JavaScript state — the effect system, the device's tables, the
recorder's resources — and would have to be ported whole (weeks, every Direct3D 8 / 9 and D3DX path twice). The part
where WebAssembly measurably beats JavaScript is the constants' data movement, over guest memory: a binding's v128
compare-and-copy 34 / 47 ns against the runs' 94 / 196 ns (144 words), `memory.copy` inside a shared memory 0.4-0.9 ns
per word against 1.1-2.5 ns for a JavaScript copy into the ring's SharedArrayBuffer. That needs the effect parameters,
the device's constant registers and the command ring in the guest's memory (a ring of 16-64 MiB taken from the 2 GiB the
game also needs, docs/address-space.md): about −2 ms per frame in this battle (3 % of the thread), nothing in normal play.
Not started.

**Route 2, the Direct3D layer on another worker: no-go now.** Every call handled in JavaScript that touches the device
must wait for that worker to catch up: the battle makes ~1 130 such calls per frame (`BeginPass` 363,
`ApplyParameterBlock` 341, buffer and surface locks 400), and a round trip between two threads (`Atomics.wait` /
`notify`, Node on this server) takes 23 µs (p50; 0.5 µs spinning, which burns a core) — ~26 ms per frame to save 16.
Prerequisite, if ever: make those calls asynchronous first — `BeginPass` and `ApplyParameterBlock` queued as `Begin`
already is (both return D3D_OK once the pass or block is valid, which the effect's slots can answer), then the buffer
locks (their pointer answered from the buffer's memory, the unlocked bytes taken into the queue) — and measure again:
below ~20 synchronous calls per frame a Direct3D worker could take the 16 ms off the emulator thread.

Tools kept: `startbench --queued-hist` (the [queued] lines), `tools/scenarios/aotr-battle.txt`.

## WebGL backend (src/gfx/d3d8-webgl.js, applyState)

- The GL state cache (`gs`: program, framebuffer, vertex array, units' textures and samplers, capabilities, raster
  functions) is the context's, shared by every device of the context (`programCache.glCtx`; both render paths make the
  devices of a context from one `createWebGLBackend`): with one per device, a device drawing after another believed its
  own bindings still in place (2026-11-18 audit: device A's draw ran with device B's program and framebuffer, no GL error).
  A switch costs only the states that differ (GL calls per frame with two devices alternating every 30 draws: +1.5 to
  +3.4 per switch, against +17 to +20 for a cache dropped at every switch).
- The depth / stencil / blend / color mask / culling block is skipped while the render state table's version, the target's
  orientation and the GL state cache are those of the previous draw (`StateTable.ver`) and nothing wrote these states
  since (`gs.rseq`: another device's draw, a clear's masks).
- A program GL does not link is never made current nor drawn with: its record is marked `failed`, the draws that need it
  are skipped (`stats.failedDraws`, logged once per program), it is neither learned nor reported as used (a learned one
  that fails ages out of the server's list).
- A stage's sampler object is kept while its sampler (DX8: stage) states and its texture did not change.
- A texture whose levels are all uploaded and clean is not scanned at each bind (`levelsClean`, cleared by
  `Surface.dirty` / `markLocked`); its GL record is kept on the resource (`glOwner` / `glRec` / `glGen`: no lookup by
  id; a context loss or restore moves the backend's `texGen`, a destroyed resource drops it).
- Texture / cube / volume sampler uniform locations are resolved once per program (`P.texU`), not by name per stage
  and draw.
- Vertex and pixel constants are synced per stage only when that stage's constants changed; integer / boolean constant
  and bump-environment uniform locations are cached per program.
- A program's uniforms are sent only when their source changed since that program last received them (`P.v`: per
  group, by the device's versions). The viewport and depth range (`u_viewport`, `u_depthRange`) are keyed on
  `viewportVersion` and on the viewport object: SetRenderTarget (Direct3D 8 and 9) replaces the viewport with the new
  target's surface without moving the version, and every writer of `dev.viewport` replaces the object (the render
  worker's mirror too). Before 2026-11-18 a program drawing into the new target kept the previous target's size (58 of
  1 784 draws of 16 random Direct3D 8 / 9 sessions, uniform check on; none since).

Test: `gl-state-cache.test.js` drives random Direct3D 8 / 9 sessions over a GL that tracks its effective state and checks
that every draw sees the same GL state — the programs' uniform values included —, and every upload the same data, with
and without these caches (`dbg:ORTHROS_GL_NOCACHE=1`, the reference run, sends every uniform at every draw);
`gl-uniforms.test.js`, the viewport after SetRenderTarget and two devices on one context, in both render paths.

## D3DX image work during map loads (src/win32/d3dx9-image.js, d3dx9-image-wasm.js)

BFME2's map load loads ~1 225 textures with `D3DXLoadSurfaceFromMemory` (X8R8G8B8 256 x 256 into DXT1) and builds their
mip chains with `D3DXFilterTexture` (DXT1 from the RGBA the load keeps, A1R5G5B5 from the level the game wrote with
locks); RotWK's creates ~270 textures with `D3DXCreateTextureFromFileInMemoryEx` from DDS files, converting DXT levels
through RGBA (decoded, resized, re-encoded). Before this work these were the most expensive APIs of the load screens
(browser, BFME2: FilterTexture 1.3 s and LoadSurfaceFromMemory 1.0 s of its ~21 s; RotWK: CreateTexture 1.0 s), the
DXT encoder (`colorBlock`) alone 17 % of the BFME2 load screen's Node profile.

- **WebAssembly SIMD kernels written here** (`d3dx9-image-wasm.js`, built with the JIT's module builder, one module):
  the DXT1/3/5 block encoder and decoder, the 32-bit red/blue swizzle (A8R8G8B8 / X8R8G8B8 <-> RGBA8), the 2:1 mip box
  filter, and unpack / pack of the 16-bit formats (R5G6B5, X1R5G5B5, A1R5G5B5, A4R4G4B4, X4R4G4B4). **Bit-exact** with the
  JavaScript they replace: the DXT encoder takes every decision on the same values computed the same way — integer
  luminance for the endpoints, the palette and each texel's projection on the endpoint axis in f64 with the same
  operations in the same order (two texels per f64x2 lane pair), the same thresholds; DXT5 alpha levels and distances
  in f64 with the same strict "nearer than every earlier level" scan; no fused multiply-add. The decoder builds each
  block's palette with the same truncating integer divisions and gathers a row's texels with `i8x16.swizzle`. 16-bit
  expansion uses tables made by the JavaScript expression (`i8x16.swizzle`), quantization the exact integer form of
  `Math.round(v * m / 255)` (`floor((v m + 127) / 255)`, checked for every value). Small images (< 1024 texels,
  `WASM_MIN_TEXELS`) stay in JavaScript for the swizzle, the 16-bit unpack / pack, the DXT decoder and the 2:1 filter;
  the DXT encoder (`encodeDxt` / `encodeDxtRows`) and `mipChain` use the kernels at every size, down to 1 x 1 levels
  (the same bytes: the exactness tests cover every size from 1 x 1). Single thread, Node, interleaved with the base (`d3dx-image-bench.mjs --vs`, loaded server): X8R8G8B8
  256 x 256 -> DXT1 load 2.1-3.4 -> 0.5-1.3 ms, DXT1 mip chain from 256 0.80-0.97 -> 0.20-0.23 ms, A1R5G5B5 chain from
  its level 0.36-0.77 -> 0.11-0.20 ms, DXT1 / DXT5 decode 0.80 / 1.13 -> 0.19 / 0.30 ms, TGA image information 0.5-0.9 ms
  -> 2 µs; the same bytes from both trees.
- The kernels run on a private memory of the emulator thread (grown to the largest image met, never shrunk; the
  largest user is `mipChain`, which reserves two RGBA regions of the largest level plus every encoded level: from a
  2048 x 2048 source ~35 MiB for a DXT1 chain, up to ~53 MiB for a 32-bit chain that includes its top level) — and in the DXT helper workers (D062), which now share one `WebAssembly.Memory` (shared)
  with the emulator thread and encode their block rows in place (the JavaScript encoder where SIMD is missing). With a
  4x faster encoder the hand-off pays only for larger images: the pool now takes images from 2048 blocks (was 1024).
  Measured in Node with 4 helper threads on the loaded server (`DxtPool` against the local encoder, interleaved): 128 x
  128 92 µs through the pool against 77-84 µs alone, 256 x 128 155 µs both, 256 x 256 274-329 against 314-441 µs, 512 x
  512 787 against 1 248 µs.
- **`D3DXFilterTexture` builds the whole chain at once** (`mipChain`): the source level's RGBA (kept by the load) or its
  own data (16/32-bit: unpacked by the kernels) is copied in once, each level filtered and encoded inside the kernel
  memory, the encoded levels copied out together; large DXT levels still go to the helpers. Formats without kernels, the
  point filter and missing source data take the level-by-level loop as before.
- `D3DXGetImageInfoFromFileInMemory` no longer copies the file nor decodes TGA / BMP pixels to report their header (the
  same fields and the same rejections as the parsers: tested on generated headers of every type, depth, color map and
  truncation); a DDS file is parsed in place (its levels are views of the guest's buffer, read before the call returns;
  the guest memory never moves) instead of being copied whole; a surface filled whole by D3DX is not zero-filled first; `QueryInterface` keeps the strings of the GUIDs
  it met by their four words and the normalized IIDs of each object (it formatted a GUID string per call: 3.1 -> 0.4 µs
  per call in Node); `LockRect` no longer builds a `--watch-tex` key string per call.
- Exactness tests: `d3dx9-image-exact.test.js` compares everything with `tests/fixtures/d3dx9-image-base.js` (the file
  before this work, verbatim): DXT1-5 of random images of every size and alpha pattern (both encoders, block rows
  apart, the helper pool with the encoder switched per job), mip chains (box / point, odd sizes, general resize steps),
  every 16-bit value and channel value with tails, pitches and alignments, random DXT blocks decoded, image information;
  `d3dx9-filter-texture.test.js` drives `D3DXLoadSurfaceFromMemory` + `D3DXFilterTexture` and
  `D3DXCreateTextureFromFileInMemoryEx` (DDS levels as is, converted to a smaller size, generated, color key, another
  format; the file's buffer overwritten afterwards) on Direct3D 9 textures against the base computation.
- Switch: `?dbg=ORTHROS_DXT_WASM=0` (harness input `dbg:ORTHROS_DXT_WASM=0`) puts every conversion back on the
  JavaScript code (the same bytes). Tools: `tools/bench/d3dx-image-bench.mjs --vs <base tree>/src/win32` times both trees'
  kernels interleaved in one process and checks they give the same bytes; `tools/bench/startbench.mjs --d3dx-prof` prints the
  D3DX work by kind of operation and the surface lock patterns at each scenario mark.

Measured (2026-10-06, this server heavily loaded by other sessions — 1-minute load 25-65 —, base `bc34f7b` and this
work run at the same time, launch order alternated; "load + loadscreen" is the time from the click that starts the map
to the first playable frame, the two phases added because their boundary moves with the timing):

| Run (pair, first launched) | load + loadscreen | API time | per call |
| --- | --- | --- | --- |
| Browser BFME2 (`--gl-discard`), pair 1, base first | 35.2 -> 32.8 s | 6 413 -> 4 172 ms | FilterTexture 1 665 -> 600 ms, LoadSurfaceFromMemory 1 231 -> 652 ms |
| Browser BFME2, earlier build (`dbb1319`: pool from 1 024 blocks, no DXT decoder), base first | 41.3 -> 34.3 s | 7 467 -> 4 208 ms | FilterTexture 1 788 -> 591, LoadSurfaceFromMemory 1 364 -> 696 |
| Browser BFME2, `dbb1319`, variant first | 27.3 -> 22.8 s | 5 440 -> 3 331 ms | FilterTexture 1 432 -> 425, LoadSurfaceFromMemory 1 059 -> 489 |
| Browser RotWK, pair 1, base first | 32.4 -> 28.0 s | 3 398 -> 2 399 ms | CreateTextureFromFileInMemoryEx 3.5 -> 2.0 ms per call |
| Browser RotWK, `dbb1319` (before the DXT decoder and the fused level conversions), base first | 28.9 -> 31.1 s | 3 218 -> 2 986 ms | CreateTextureFromFileInMemoryEx 998 -> 958 ms in all: no gain until the decoder |
| Browser BFME1 (map load: guest-bound, no D3DX images), base first | 72.1 -> 72.5 s | 2 813 -> 2 882 ms | GetDesc 157 -> 0 ms (fast path); no difference beyond the noise |
| Node BFME2 (`startbench`, bfme2-startup), base first | 25.5 -> 21.9 s | 6.46 -> 3.24 s | LoadSurfaceFromMemory 2.07 -> 0.67 ms, FilterTexture 0.71 -> 0.21 ms; thread CPU 24.1 -> 20.6 s |
| Node BFME2, variant first | 22.8 -> 19.2 s | 6.01 -> 2.57 s | 1.93 -> 0.59 ms, 0.65 -> 0.18 ms; thread CPU 22.4 -> 18.9 s |
| Node RotWK (rotwk-startup), base first | 19.2 -> 17.3 s | 2.32 -> 1.34 s | CreateTextureFromFileInMemoryEx 2.85 -> 1.72 ms; thread CPU 18.6 -> 16.8 s |
| Node RotWK, variant first | 27.3 -> 25.3 s | 3.38 -> 2.28 s | 3.68 -> 2.18 ms; thread CPU 25.0 -> 23.1 s |

In the BFME2 load the API calls of the map's texture writes stay: `LockRect` / `UnlockRect` ~130 k each (the game writes
textures texel by texel), 0.4-0.6 s of the browser's load; `GetDesc` (as many) is gone from JavaScript, `QueryInterface`
(31 k) 0.2-0.3 s -> 0.03-0.06 s, `D3DXGetImageInfoFromFileInMemory` 0.11-0.15 s -> 0. In the browser the emulator then
waits more for the render worker during the BFME2 load screen (`render` 2.4 -> 2.8 s in pair 1; the textures are
uploaded there), which takes back part of the gain in time to play. The helper pool's work in the BFME2 load: 2 465 jobs,
608 ms waited for the helpers (base) -> 1 233 jobs (256 x 256 loads only), 383 ms waited.

Re-measured (2026-10-14, after the rebase: base `ca01ae8` and this branch at the same time in two browser slots,
`--gl-discard`, launch order alternated, 1-minute load 20-56; "API" is the API time of the load + loadscreen phases,
"per frame" that time over their frames):

| Run (pair, first launched) | load + loadscreen | API time (per frame) | FilterTexture / LoadSurfaceFromMemory |
| --- | --- | --- | --- |
| BFME2 bfme2-startup, base first | 33.1 -> 30.3 s | 6 520 -> 3 879 ms (28.3 -> 16.3) | 1 624 -> 535 / 1 201 -> 593 ms |
| BFME2, variant first (no learned GL programs on either side) | 31.6 -> 27.1 s | 5 504 -> 3 164 ms (24.7 -> 15.9) | 1 403 -> 521 / 1 062 -> 548 ms |
| RotWK rotwk-startup, variant first | 37.0 -> 33.0 s | 4 167 -> 2 914 ms (16.7 -> 13.7) | LoadSurfaceFromMemory 125 -> 43 ms |
| RotWK, base first | 32.3 -> 31.8 s | 3 730 -> 2 786 ms (21.3 -> 13.9) | 112 -> 42 ms |
| RotWK, base first (no learned GL programs on either side) | 28.0 -> 35.4 s (variant: I/O wait 2.8 -> 8.8 s) | 3 034 -> 2 291 ms (15.8 -> 12.3) | 382 -> 148 / 528 -> 246 ms |
| BFME1 bfme-phases (map load), base first | 72.7 -> 73.5 s | 2 627 -> 2 686 ms | (none; GetDesc 158 -> 0 ms) |
| BFME1, variant first | 68.1 -> 71.2 s | 2 444 -> 2 454 ms | (none; GetDesc 141 -> 0 ms) |

The API time of the BFME2 and RotWK load screens drops by 25-45 % in every pair (the spread between pairs is smaller
than the gain); the time to play follows in four pairs of five (the fifth lost on I/O wait, not API time). BFME1's map
load is guest-bound and uses no D3DX image work: the same time within the spread (the `GetDesc` fast path removes
~150 ms of API time, lost in the noise). Runs not counted: one BFME2 pair and one BFME1 pair where the menu was too
slow under the server's load for the scenario's clicks to start the map (both sides), and a BFME1 variant that hit the
intermittent access violation in the game's heap code during the menu, which base `main` also shows (the race under
investigation in the green-thread scheduler; no D3DX image call there).

Re-measured after review (2026-10-14, code unchanged — only tests and this text —, Node `startbench` with a fresh
profile each side, base `ca01ae8` and this branch at the same time, launch order alternated, 1-minute load 17-25; "API"
is the API time of the load + loadscreen phases):

| Run (pair, first launched) | load + loadscreen | API time | FilterTexture / LoadSurfaceFromMemory | thread CPU |
| --- | --- | --- | --- | --- |
| BFME2 bfme2-startup, base first | 21.8 -> 17.7 s | 5 237 -> 2 201 ms (-58 %) | 1 471 -> 393 / 2 097 -> 619 ms | 21.7 -> 17.6 s |
| BFME2, variant first | 22.3 -> 18.7 s | 5 593 -> 2 326 ms (-58 %) | 1 571 -> 450 / 2 301 -> 616 ms | 22.1 -> 18.6 s |
| RotWK rotwk-startup, base first | 21.1 -> 19.2 s | 3 193 -> 2 082 ms (-35 %) | 560 -> 618 / 1 174 -> 308 ms | 20.4 -> 18.7 s |
| RotWK, variant first | 17.7 -> 15.6 s | 2 838 -> 1 126 ms (-60 %) | 517 -> 126 / 1 058 -> 273 ms | 17.0 -> 15.0 s |
| RotWK, base first | 20.1 -> 18.2 s | 3 012 -> 1 305 ms (-57 %) | 543 -> 91 / 1 093 -> 302 ms | 19.5 -> 17.5 s |

Every pair gains in time to play (2-4 s) and API time; the gain is well beyond the spread between pairs. One outlier:
in the first RotWK pair the variant's `D3DXFilterTexture` took 618 ms for its 592 calls (91-126 ms in the two other
variant runs) — a stall of one run (the large DXT levels go to the helper pool, which waits for helpers on a loaded
server), not reproduced.

The 16-bit decode alone (`toRgba` of an R5G6B5 / A4R4G4B4 256 x 256 image, `d3dx-image-bench.mjs`) is the one operation
where the kernels barely help: it is a table lookup per texel in JavaScript already, and the kernel adds a copy in and
a copy out. A verification run on the loaded server (1-minute load 30-59, 9 runs) found it slower than the base (A/B
1.10-2.02 for R5G6B5, 1.07-1.39 for A4R4G4B4, +0.03-0.5 ms per image); re-run at load 17-22 with 15 runs it was faster
in each of 6 runs (A/B 0.62-0.86 and 0.60-0.89), and in-process against the same tree's JavaScript path
(`ORTHROS_DXT_WASM=0` toggled, 200 interleaved calls) 0.18-0.23 against 0.20-0.27 ms (R5G6B5, one run of three slower
by 6 %) and 0.10 against 0.14-0.15 ms (A4R4G4B4). Within the noise of a loaded server, so kept: the same kernel feeds
the in-memory mip chains of 16-bit sources (A1R5G5B5 chain 0.35 -> 0.12 ms), and no game run shows a 16-bit decode on
its own among the costly calls.

## D3DX texture jobs (src/win32/d3dx9-tex-jobs.js, d3dx9-texwork.js; 2026-11-11)

After the kernels above, D3DX's texture work was still on the game thread, ~6 % of Age of the Ring's skirmish load
(`--api-times`, 8 cores: `D3DXCreateTextureFromFileInMemoryEx` 591 ms for 189 calls, `D3DXLoadSurfaceFromMemory` 529 ms
for 1 225, `D3DXFilterTexture` 236 ms for 1 236, of a 22.6 s load) while other cores idled. The pixel work now goes to
**texture helpers** (`d3dx9-tex-helper.js` workers, `min(2, cores - 3)`; `ORTHROS_TEX_HELPERS=N`), the call returning
at once with its exact result:

- **What stays on the game thread**: parsing the file (and decoding JPEG / PNG / TGA / BMP: a corrupt file still fails the
  call), every check and error code (`encodable(fmt)`: whether the format can be written is decided before the job, as
  its result would), the texture's creation, the levels' memory (allocated, the render worker's `beforeWrite` fence
  passed) and their marks (`dirty`, `surfaceUpdated`, the D3DX RGBA cache dropped or kept). D3DX's straight copy
  (`D3DXLoadSurfaceFromMemory` of the same format and size) stays here: a copy of rows.
- **What a job does** (`runJob`): `image` — the levels of a 2D texture created from a file (`fillChainFromImage`: levels
  the file has converted from it, the others generated from the level above); `blit` — a rectangle of RGBA written into
  a level (`blitInto`), its source a copy of the guest bytes `sourceRgba` reads (`sourceSpan`: the game may reuse its
  buffer at once; DDS levels parsed in place are copied too); `filter` — `D3DXFilterTexture`'s chain (`filterChain`).
  These are the very functions the synchronous path calls (`d3dx9-texwork.js`, moved out of `d3dx9.js`): the same bytes
  on any thread. The RGBA a whole DXT write keeps for the next `D3DXFilterTexture` is a shared array the job fills
  (`keep`): the filter job of the same texture, on the same helper, reads it after it.
- **Fences**: a texture's jobs go to one helper (`id % helpers`), in order; each level a job reads or writes carries its
  fence (`Surface.texJob`), the texture its latest one. `Surface.mem` waits for the level's fence (`Atomics.wait` on the
  helper's done counter): a lock, a copy (`UpdateTexture`, `UpdateSurface`, `StretchRect` on the CPU), a D3DX call reading
  the level, its release (the memory freed after the job: a release waits rather than cancels), a device reset. A draw
  binding the texture waits for the texture's fence (`Resource.settleJobs` in the recorder's `syncTexture` and the WebGL
  backend's `glTexture`; a job's dirty mark on a bound texture makes the recorder look at every binding again,
  `texHook = -1`). `GetDesc` / `GetLevelDesc` never wait (the description is exact at return). A snapshot settles every job
  first (`captureVm`) and copies the kept RGBA out of shared memory. A level with a pending job is disarmed for the
  fast lock path (above).
- **Every guest memory of the page**: one set of helpers serves every machine (Age of the Ring's launcher and its game are
  two processes, each its own guest memory): a job names its memory (`memId`), handed to the helpers the first time it
  is used and dropped once collected (`FinalizationRegistry`). (The first version handed the helpers the first machine's
  memory only: the game's textures came out black in the browser while the Node tests, one machine, passed — found with
  `ORTHROS_TEX_VERIFY`; `d3dx9-tex-jobs.test.js` now runs its sessions, a memory each, on one set of helpers.)
- **Debugging**: `ORTHROS_TEX_WAIT=1` waits for each job at once (a missing fence or a wrong result?);
  `ORTHROS_TEX_VERIFY=1` waits, runs the job again on the game thread and logs the first bytes that differ; a job that
  throws on a helper is reported back (`d3dx texture job failed on helper N`).
- **A helper that stops answering** (`timeouts`: 15 s for the first job, 5 s later): the helpers are terminated and the
  jobs not done run on the game thread, in order, from their kept inputs (`takeOver`, `stats.local`).
- Guest memory must be shared (a render worker or the background translator: the default); otherwise, and with
  `ORTHROS_TEX_ASYNC=0` (in-session through `dbg:`), the work runs here as before. Phase reports: `D3DX texture jobs N,
  waits for them M (ms)`; the waits are frame accounting's `tex`.
- Tests: `d3dx9-filter-texture.test.js` runs every case twice, the second time with helpers (worker threads on the
  shared guest memory) against the base implementation's bytes; `d3dx9-tex-jobs.test.js` plays random sessions — loads
  into levels (rectangles aligned or not, converted formats, color keys, filters), filters, textures from DDS files,
  locks reading and writing a level, draws, releases, the game's buffers overwritten after each call — with and without
  helpers (every lock, draw and the end see the same bytes), then with helpers that never answer.

**Measured** (2026-11-11, browser harness, `--gl-discard`, 800 % CPU unless noted, the server shared and loaded — 1-minute
load 15-55 —, base = the tree before this work, runs alternated, a fresh copy of the learned data per run; the load is the
click to the first frame of play, `load` + `loadscreen` phases; MY CAPTAINS: the click to the Create-a-Hero screen):

| Load | base (s) | texture jobs + fast locks (s) | texture jobs only | fast locks only |
|---|---|---|---|---|
| Age of the Ring skirmish | 22.0, 22.0 | 20.7, 22.3 | 20.9 | 22.1 |
| Age of the Ring skirmish, 400 % | 27.1, 23.1 | 23.1, 23.1 | | |
| Age of the Ring MY CAPTAINS | 39.2, 39.4 | 38.2, 39.3, 39.1 | 39.3, 39.3 | |
| BFME II skirmish | 21.8, 22.1 | 20.9, 21.0 | | |
| RotWK 2.02 skirmish | 21.1, 19.4, 21.0 | 21.2, 20.8 (a third, 25.6, on a contended machine: menu guest 6.0 against 3.2 ms per M instructions) | 17.9 (marks shifted), 20.7 | |

Game-thread time (frame accounting, seconds over the load): `tex` 0.3-0.5 -> 0-0.1 everywhere (the jobs' waits: 7-13
per load, 20-100 ms in all); `api` AotR skirmish 3.0 / 3.3 -> 2.4 / 2.7, BFME II 2.5 / 2.6 -> 2.1 / 2.0, MY CAPTAINS
6.3 / 6.4 -> 5.9-6.2 (6.6 / 6.4 with the locks in JavaScript). With `--api-times` (AotR skirmish): `D3DXLoadSurfaceFromMemory`
529 ms, `D3DXCreateTextureFromFileInMemoryEx` 591 ms and `D3DXFilterTexture` 236 ms of game thread before; the locks
133 k `LockRect` + 133 k `UnlockRect` in JavaScript (~320 ms estimated) -> 6 k (the others answered in WASM, their
unlocks replayed one per surface and drain).
Reading: the texture jobs win beyond the spread on BFME II (both runs below both bases) and on two of three AotR skirmish
runs, and lose nowhere — **on by default**. The fast locks take ~0.3-0.4 s of `api` off a load but no wall clock time
comes out of it on any load (AotR skirmish 22.1 with them alone, MY CAPTAINS the same with and without, RotWK 20.7 without /
20.8 with): **off by default**, kept behind `ORTHROS_LOCK_FAST=1`. No thin-link run: neither change touches the game data's
path (the files, their reads and their order are the same).

## Measuring within a session

Harness inputs (tools/headless.mjs): `dbg:ORTHROS_API_OPT_OFF=1` switches all of the above off (`=` back on) except
the D3DX image work: of that section, `ORTHROS_API_OPT_OFF` and `ORTHROS_D3DX_FAST_OFF` cover only the surface `GetDesc`
fast path, `dbg:ORTHROS_DXT_WASM=0` puts the image kernels (and the helpers' encoder) back on JavaScript, and the GUID
string cache, the header-only TGA / BMP information, DDS files read in place and the lighter `LockRect` have no switch;
`dbg:ORTHROS_GL_NOCACHE=1` only the backend's caches (its per-program uniform caches included);
`dbg:ORTHROS_D3DX_FAST_OFF=1` only the JIT fast paths; `dbg:ORTHROS_FX_BIND_OFF=1` only the effect binding above (raw words, versions, sampler shortcut, resolved methods);
`dbg:ORTHROS_FX_RUNS=0` only the contiguous bindings copied as runs ("A big battle");
`dbg:ORTHROS_FX_DEFER_OFF=1` only the queued `SetTechnique` / `Begin` / `End` (also off with the D3DX fast paths).
Scenarios `tools/scenarios/{bfme2,rotwk}-apiopt-{ab,ba}.txt` alternate 20 s phases on / off in play (both orders),
`{bfme2,rotwk}-fxbind-ab.txt` the same for the effect binding, `{bfme2,rotwk}-fxdefer-{ab,ba}.txt` for the queued
technique calls (both orders). Tools: `tools/bench/draw-bench.mjs` (device + backend per draw over a counting GL), `tools/bench/setter-bench.mjs` (the
queued setters), `tools/bench/effect-bind-bench.mjs` (effect setters and binds, `--base <tree>` against another checkout),
`tools/bench/effect-object-bench.mjs` (the effect calls of an engine drawing objects — technique, ~15 parameters, Begin,
BeginPass, commits, End — over 6 effects with array-selected shaders, preshaders and expression states; `--jit`: as
guest code through the JIT and the deferred queue; `--base <tree>`; best read as instructions under `perf stat -e
instructions:u`, insensitive to the server's load). Test of the effect binding: `d3dx9-effect-bind.test.js` (random
sessions against the reference path, registers bit for bit).
`dbg:ORTHROS_LOCK_FAST=1` puts surface locks on the fast path (`=`: off again, the default); `dbg:ORTHROS_TEX_ASYNC=0` keeps D3DX's
texture work on the game thread (jobs already handed out still finish on their helper).
`dbg:ORTHROS_DRAW_OPT_OFF=1` handles the draws at their call again and switches the lights / material / FVF filter off
(`=`: back on, the filter once the queue has run): `Jit.setDrawOpt`. (The fix of the clobbered spec, section 1, has no
switch.)

## Draw submission per draw (2026-10-06)

**Where it went.** BFME1's 3D main menu in Node (`tools/bench/framebench.mjs --gfx recorder`, the render worker's recording
with its commands dropped; 830-890 draws per frame), V8 profile of 300 frames, per frame: the JavaScript API calls 5.0
ms, of which `IDirect3DVertexBuffer9::Unlock` 1.1 ms (all of it the copy of the written ranges into the command ring,
2.5-2.7 MB per frame), `DrawIndexedPrimitive` 0.7 ms (the recorder's `flush` 0.6), the queued calls 1.3 ms (7 000-8 000 per
frame: `LightEnable` 2 100, `SetLight` 2 100, `SetTransform` 750, `SetTextureStageState` 630, `SetRenderState` 420,
`SetIndices` 350...), the dispatcher's own work 0.6 ms (2 700 calls handled in JavaScript per frame: 840 draws, 165 + 145
vertex / index buffer Lock / Unlock pairs, heap calls). Counted per queued method, the calls that changed the device:
`SetLight` 0 of 2 078, `LightEnable` 33 of 2 095, `SetSamplerState` / `SetTextureStageState` / `SetIndices` hundreds that
the filter should have dropped — the clobbered spec of section 1.

**Changes** (section 1): the spec kept (the filter stays on after a queued structure), lights / material / FVF in the
filter, draws queued.

**Measured.**
- Deterministic in-session A/B (Node, `startbench --virtual`: the same guest work in both runs; BFME1 3D main menu, 40 s
  of virtual time in 8 phases of 5 s, `dbg:ORTHROS_DRAW_OPT_OFF` alternated, run A starting on, run B off, both at
  once, the render worker's recording as backend): `api` on − off = −2.63 ms per frame (every phase lower: −1.35 to
  −4.02; api off 6.8-12.9 ms per frame in this slow virtual run); the emulator thread's CPU −0.96 ms per frame with a
  spread of ±5 ms per phase between the runs (warm-up, V8 tiering), host instructions of the thread −6.8 M per frame
  (spread ±15 M): within the noise of whole-thread measures.
- Base against this branch (same deterministic run, both at once, everything included): BFME1 menu phase of
  `bfme-phases.txt` (1 046 frames, 28.13 G guest instructions in both) `api` 6.88 → 5.92 ms per frame, thread CPU 62.6 →
  60.2 ms per frame; Node `framebench` pairs before the queued draws (filter only): `api` 4.38 → 3.97 and 3.66 → 3.45 ms per
  frame, wall per frame −1.4 / +0.7 ms (noise).

**Measured again with every change (2026-10-14; base = the tree before them, both runs at once, launch order alternated,
per frame base → branch).**
- Node, virtual clock (the same guest work in both runs, identical guest instruction counts): BFME1 3D menu `api` 4.34 →
  3.25 ms (two pairs, identical), emulator thread CPU 65.6-67.5 → 62.7-63.7; BFME1 menu `api` 3.58-3.65 → 3.05-3.11, thread
  CPU 37.6-38.2 → 36.3-36.4; BFME2 (`bfme2-startup.txt`, one pair) menu `api` 4.28 → 3.97, play 5.03 → 4.87 (thread CPU
  16.75 → 16.83: within the noise).
- Node, real clock: BFME1 play `api` 2.67 → 2.38 and 3.59 → 3.25 (fps 33.9 → 34.3, 30.4 → 30.8); Vice City drive `api`
  1.96 → 1.45 and 2.23 → 1.72, thread CPU 14.4 → 12.6 and 16.9 → 14.9. BFME2 play: `api` 5.82 → 6.60 and 6.76 → 8.12, but
  not the same work: in both real-clock pairs the branch's runs drew more per frame (46 effect `Begin` / `SetTechnique` per
  frame against 33, +6 % guest instructions), while in the virtual-clock pair (identical work) both run 33 — the game
  renders more when it has the time; per-frame figures do not compare there.
- Browser (`--gl-discard`, three BFME1 pairs, `bfme-phases.txt` with a 3D-menu phase; one pair on a machine at load
  30-40): 3D menu `api` 12.1 → 10.4, 5.7 → 4.4, 5.3 → 4.1 ms, fps 7.7 → 7.8, 18.0 → 18.1, 18.7 → 19.5; menu `api` 4.4 →
  4.1, 4.0 → 3.5, 4.0 → 3.3, fps 22.6 → 22.6, 24.2 → 24.5, 25.1 → 26.1; play `api` 5.9 → 4.9, 2.9 → 2.5, 3.5 → 3.0, fps
  23.8 → 24.7 (loaded), 38.3 → 38.3 twice (the frame pacing's cap); map load (loadscreen) 75.2 → 69.6, 61.9 → 61.6, 62.1
  → 62.1 s. BFME2 (two pairs, `bfme2-startup.txt`): menu `api` 5.2 → 4.3 and 5.2 → 4.6, play 30.2 / 30.1 fps in all four
  runs (`api` 4.7 → 5.0 and 4.9 → 6.0: the same "more drawn" effect as in Node).
- Fidelity: `?glworker=compare-worker` on the branch, BFME1 menu to play (35 frames compared, 0 differing) and Vice City
  drive (220-1 460 frames compared, 0 differing); the randomized suites (`jit-defer-filter*.test.js`) against executing
  every call.

**Measured, not done.** Of the 2.5 MB per frame copied into the ring at `Unlock` in that menu, a whole-buffer lock of a
dynamic vertex buffer without flags (1 per frame, 0.5-0.63 MB) never changes a byte, and the `NOOVERWRITE` / `DISCARD`
ranges change 30-50 % of their bytes but 70-85 % of their 256-byte blocks (a shadow copy compared at each `Unlock`). Sending
only the changed ranges would read twice the bytes it saves writing (the comparison against the shadow, then the shadow
updated); in JavaScript the comparison is slower than the copy (~1-2 GB/s against 5-6 GB/s for a typed-array copy into
shared memory, this machine). Only the unchanged whole-buffer lock would gain, ~0.1-0.2 ms per frame: not done.

## Win32 heap (src/win32/heap.js)

`HeapAlloc` was BFME1's costliest API call outside play. In Node (`startbench`, the runs below): 7-16 µs per call in
the menu (100-320 calls per frame), 25-150 µs in the seconds after the skirmish click (`load`: 11-65 ms per frame),
9-57 µs in the map load (`loadscreen`: 4-30 ms per frame); an earlier V8 profile gave `Heap.chunkOf` 10 % of the load
phase.
Counted (instrumented run): the game's own heap (`HeapCreate`, then `HeapAlloc` with `HEAP_ZERO_MEMORY`, 1 MB growth)
holds ~730 chunks in the menu and ~960 after the map load (~200 growths in the 10 s after the click), and `chunkOf`
scanned them one by one (~640 comparisons per call on average) — for every free block an allocation visits
(`freeBlockOk`: 1-4.6 per allocation on average, up to ~620 when a power-of-two class holds many smaller blocks), for
every `HeapFree` and `HeapSize`.

- **Chunk lookup in O(1)**: past 8 chunks, a heap keeps a map of the 64 KB granules of the 32-bit space (a `Uint16Array`
  of 65 536 entries, 128 KiB, only for heaps that large) giving the index + 1 of the chunk covering each granule. Chunks
  come from `VMem` 64 KB aligned and sized, so a granule belongs to one chunk at most; one shared by two chunks all the
  same (`SHARED`) is looked up by the linear scan, as are heaps of fewer chunks. `chunkOf` returns the chunk object the
  scan returns, for any number.
- **The allocation walk** checks each free block inline (`freeBlockOk`'s conditions, in the same order) with aligned
  `Uint32Array` reads instead of a method call and `DataView` reads per word. The walk, its order and its robustness
  checks are unchanged: the same block comes back for every request (which block a game gets back decides its reuse
  patterns, docs/thread-scheduling.md), the same lists are cut (`brokenLists`), the same links ignored (`plausible`).
- **`HEAP_ZERO_MEMORY`** (`zeroFill`): with the lookup fixed, zeroing was 55-85 % of `HeapAlloc`'s remaining time (the game
  zeroes every block: 13-100 MB per 10 s in the menu, ~40 MB per 10 s in the map load). On a shared guest memory (the
  browser with the background translator or the render worker, `startbench --bg`) a typed array's `fill` stores one
  element at a time: through the byte view 2.4 GB/s, through `Uint32Array` 5.3, `Float64Array` 6.6 (8.0-8.4 for all three
  on an unshared buffer); a 256-byte fill 0.197 against 0.056 µs. An 8-aligned range inside the memory is now filled as
  doubles (+0: eight zero bytes), anything else as before — the same bytes.
  Since 2026-12-25 `GuestMemory.fill` and `GuestMemory.copy` themselves are WebAssembly's `memory.fill` / `memory.copy`
  (`openBulk`: a module of two functions on the guest memory), and `HEAP_ZERO_MEMORY` uses them. On a shared memory, Node
  24, ns per call: 4 KB zeroed 1 570 as bytes, 316 as doubles, 70 now; 64 KB 20 458 / 3 829 / 1 357; 16 bytes 31 / 37 / 12;
  4 KB copied 549 → 95, 64 bytes 36 → 15. (Age of the Ring's start spent 2.5 % of a 22 s window in those fills.)
- **Looping free lists**: the randomized test below found programs whose writes into freed blocks turn a free list into
  a loop of valid free blocks too small for the request — the walk never ended (the emulator hung). Brent's cycle
  detection (one comparison per step: a mark moved to the current block after 1, 2, 4... steps) finds the loop, and
  `cutLoop` ends the list at the last block of the loop (each block stays in the list once; `stats.loopedLists`). A
  walk that ends is not affected: nothing is written during a walk, so meeting a visited block again means it would
  repeat forever.

Tests: `heap-lookup.test.js` — `chunkOf` against the linear scan for boundary and random addresses (interleaved heaps,
granules shared by unaligned chunks, after `destroy`), and a differential run of random programs (allocations zeroed or
not, frees, reallocations in place or moved, zeroed or not, double frees, frees of non-blocks, the program's data in its
blocks, writes into freed blocks — links into the other heap, into nothing, unaligned, fake free blocks inside freed
blocks and against the chunk's end sentinel, sizes — and past the end of live blocks) on this heap and on the linear-scan
heap it replaced (old walk, old reallocation, byte fills), each in its own guest memory: same results, same contents read
back from every block handed out, same chunks, same bytes in every chunk, same list heads and counters. Each of 14 single
mutations of the new code (a check dropped or loosened, an off-by-one in the map or in a zeroed range) makes it fail.
`heap-corruption.test.js`: a two-block loop and a self-linked block behind another are cut, their blocks still found (2
more mutations of `cutLoop`).

**Measured (2026-10-06).** Microbenchmark (a heap grown to 900 chunks, alloc / free of mixed sizes, half zeroed;
concurrent pairs, two each): 15.3-15.4 → 0.72-0.79 µs per operation on an unshared memory, 18.3-18.5 → 0.93-1.03 µs on a
shared one; a heap of 22 chunks (small blocks, no zeroing, shared): 0.17-0.19 → 0.12-0.13 µs.

BFME1 in Node (`startbench --bg`, `tools/scenarios/bfme-phases.txt`; base and branch at the same time, launch order
alternated). The server's load average was 23-65 during these runs (other projects): in two pairs neither run reached
the skirmish (clicks timed in wall-clock seconds landing before the menus were ready), so pairs 4-8 used a copy of the
scenario with the menu's step times doubled (menu phase 270 s). Final code (pairs 7 and 8, launched branch first / base
first):

| phase | measure | pair 7 base → branch | pair 8 base → branch |
|---|---|---|---|
| menu (270 s) | `HeapAlloc` µs per call | 9.4 → 1.4 | 9.0 → 1.6 |
| | `HeapFree` µs per call | 2.9 → 1.1 | 3.2 → 1.1 |
| | `api` ms per frame | 3.37 → 2.59 | 3.30 → 2.78 |
| | frames | 6262 → 6404 | 6376 → 6492 |
| load (4-6 s after the click) | `HeapAlloc` µs per call (ms per frame) | 50.0 → 3.4 (23.5 → 1.7) | 77.0 → 2.8 (33.3 → 1.3) |
| loadscreen (map load) | duration | 60.3 → 60.8 s | 66.5 → 62.8 s |
| | `HeapAlloc` µs per call (ms per frame) | 11.3 → 2.0 (6.1 → 1.0) | 8.6 → 2.4 (4.2 → 1.1) |
| | `api` ms per frame | 16.4 → 10.8 | 16.1 → 10.4 |
| play (160 s) | `HeapAlloc` µs per call | 3.6 → 1.7 | 2.7 → 1.1 |

The chunk lookup alone (without the zero fill; pair 2 on the original scenario, pairs 4 and 5 on the slower one, plus
two pairs that only completed the menu): menu `HeapAlloc` 7.2-16.4 → 2.5-6.8 µs, `api` -0.6 to -2.3 ms per frame;
load 27-150 → 4.0-10.7 µs; loadscreen 9.6-56.7 → 5.3-8.6 µs (4.3-30.4 → 2.7-4.5 ms per frame). Across all seven pairs
whose menu phase completed, the branch drew more menu frames in every pair (+0.4 to +2.5 %: the menu is CPU-bound and
`api` is 8-9 % of its frame). The map load's duration did not move beyond its spread (differences +0.6, -2.5, -1.5,
+0.5, -3.7 s on loads of 54-73 s): the time saved in `HeapAlloc` there is 0.1-2 s per load. In a third final pair the
branch's run ended right after the skirmish-setup click: the game exited by itself (no Orthros crash report), as in
the known BFME1 race at that click, where the game's crash handler ends the process (docs/thread-scheduling.md, "The
BFME1 investigation": a few percent of runs, more under load; the load average was 44 then); that pair is not counted.

Browser (headless Chromium, `--gl-discard`, `bfme-phases.txt`, one pair at the same time, branch launched first; final
code), base → branch: boot to the menu (64 s) `HeapAlloc` 7.5 → 2.7 µs per call (1455 → 520 ms in total), `HeapFree`
2.5 → 1.4 µs; menu (134 s) `HeapAlloc` 4.8 → 1.9 µs (1632 → 642 ms), `HeapFree` 2.8 → 1.5 µs (1013 → 549 ms), `api`
5.4 → 4.8 ms per frame, 18.9 → 19.1 fps; load (5.5 s) `HeapAlloc` 45 → 4.9 µs (21.7 → 2.3 ms per frame), `api` 59 →
34 ms per frame; map load 66.2 s in both (its end is polled once a second), `HeapAlloc` 8.1 → 2.1 µs (323 → 79 ms);
play 31.8 → 32.0 fps, `api` 4.0 → 3.8 ms per frame (`HeapFree` 1641 ms, 8.3 µs per call, before; below the 12
costliest calls, under 754 ms, after). A single pair: the per-call figures are far outside any noise, the frame rates are not.

Not done: after a growth, `alloc` walks the size classes again although the first pass found nothing. Taking the new
chunk's block directly would return the same block in every case: the first pass only cut lists (broken or looping
ones, the rest of every list it walked holds blocks too small), and `grow` links the new block at the head of its class,
which is at least `classIndex(size)`, so the second pass reaches it after classes that still hold nothing large enough.
The lists could differ only in a forged corner case: `link` writes the back link of the old head of the new block's
class, and when the program built a fake free block whose header is that word, the second walk cuts the list holding
it. Growth happens once per new chunk (1 MB or more), so the saved walk is not measurable; left as it is.

The crash / hang report of `vm.js` lists every heap with overwritten boundary tags, broken free lists or looping free
lists (`stats.badTags`, `brokenLists`, `loopedLists`).

## Volume textures (2026-10-22)

Found by the survey of the Windows games (Node `startbench --bench`, COM failure reports): RotWK 2.01 creates a volume
texture (`D3DXCreateVolumeTexture`), takes its level 0 (`IDirect3DVolumeTexture9::GetVolumeLevel`), reads its
description, loads a DDS file into it (`D3DXLoadVolumeFromFileInMemory`) and builds its mips (`D3DXFilterTexture`).
`GetVolumeLevel` answered `E_NOTIMPL` (the game skipped the load: the texture stayed zero), the D3DX volume loads did
nothing, `D3DXFilterTexture` left a volume's mips empty, and a level written after the texture's first use was never
uploaded again (in-thread nor in the render worker). Now (d3d8.js `Volume`, shared by Direct3D 8 and 9):

- A volume texture's levels are `Volume` objects (IDirect3DVolume8 / 9: GetDevice, private data, GetContainer,
  GetDesc, LockBox, UnlockBox), one COM object per level, the same at each `GetVolumeLevel`, alive while the texture
  lives (as a texture's surface levels). `LockBox` with a box returns the pointer at its corner (front slice, top row,
  left column; 4 x 4 blocks for DXT), with the level's row and slice pitches.
- An unlock, a D3DX load or `UpdateTexture` (now between volume textures too) marks the level dirty: the backend
  uploads it again at the texture's next use. With the render worker, `VOL_MEM` carries a new generation (as
  `SURF_DIRTY`), so a later write to the texture waits for the commands that still read its old contents until the
  render worker acknowledges the upload (without it, a write made before the upload was replayed reached the GPU: the
  randomized replay tests, which lock volume levels, caught it).
- `D3DXLoadVolumeFromFileInMemory` (the file's first level, as is when the formats and sizes agree) and
  `D3DXLoadVolumeFromMemory` load a source box into a destination box of the level: converted through RGBA8, resized
  to the box (2 x 2 x 2 means or point), encoded slice by slice and written at the box's place (DXT: boxes on 4 x 4
  blocks). RotWK 2.01 loads 2D images into single slices of a 32 x 32 x 32 volume (box 0,0,32,32,z,z+1). `D3DXFilterTexture`
  of a volume texture computes each level from the one above, as RGBA8, each texel the mean of the 2 x 2 x 2 source box
  (fewer along an axis already at 1).

Tests: `tests/d3d-volume.test.js` (Direct3D 8 and 9 levels, descriptions, boxes, the D3DX loads — a slice box among kept slices — and
the mips against a direct computation, UpdateTexture; a destination box ignored fails one; a mutation restoring `E_NOTIMPL` fails 5 of 6, the box offset or the volume mips one
each), the render-worker replay tests (a mirror that does not mark the level dirty fails 4).

## Hardware instancing (2026-11-18)

`IDirect3DDevice9::SetStreamSourceFreq` answered `D3D_OK` and kept the setting, but nothing read it: the backend made
an ordinary draw, so a game drawing N instances of a mesh saw one, its instance data read per vertex (out of the
instance buffer's range: garbage geometry, black under robust buffer access). Now (d3d9-shaders.js `FREQ_*`,
`instanceCount`, `streamDivisor`):

- Stream 0 with `D3DSTREAMSOURCE_INDEXEDDATA | n` draws an indexed draw's geometry n times (0: nothing); a stream with
  `D3DSTREAMSOURCE_INSTANCEDATA | d` is read once per instance, advancing every d instances, from the stream's offset
  (the draw's BaseVertexIndex moves only the indexed data). Only `DrawIndexedPrimitive` instances, as Direct3D 9: the
  other draws, and a plain divider without a flag (the vs_3_0 vertex frequency divider — the device reports vertex
  shaders 2.0), read every stream per vertex. `SetStreamSourceFreq` refuses what Direct3D 9 refuses: a setting of 0,
  both flags at once, instance data on stream 0.
- The device's `freqMask` (bit n: stream n's setting is not the default 1) is zero for a game that never sets a
  frequency: its draws take the paths they took before (one field read per indexed draw). Otherwise the backend issues
  `drawElementsInstanced` and gives the instance data streams' attributes their divisor (`vertexAttribDivisor`, VAO
  state: the divisor is part of the VAO's key, the instance streams' base offset leaves out the base vertex).
- Render worker: `STREAM_FREQ` carries a setting to the mirror (sent when it changes, a plain setter for static
  frames); a dynamic instance buffer whose bytes travel in the ring is copied from its first element to the last one the
  instances read (Recorder.readBuffers), not by the index range.

Tests: `tools/pe/dx9.c` draws a quad as four instances (offsets per instance from a dynamic buffer refilled with
DISCARD between two draws, colors per two instances, BaseVertexIndex 4 over a decoy) and reads the pixels back:
`tests/browser.test.js` checks them in Chromium in the four render modes, `tests/render-worker.test.js` the same WebGL
calls and reads in-thread and replayed (a recorder copying instance data by the index range fails it;
`tests/render-worker-host.test.js` compares exact calls, so its render worker copies buffer bytes at Unlock), `tests/pe.test.js`
the refused settings; the randomized replay sessions set frequencies too. Before the change, the same program in
Chromium: none of the four instances, and the instance data read per vertex drew black triangles over the textured one.

No change for games that never set a frequency: Node `startbench --virtual --gfx backend --until-insns 40000` with
every WebGL call hashed (names, arguments, buffer and uniform bytes), base commit and this change — BFME 1.08
(`bfme1-108-quick`: menu, setup, load) 1,755 presents, 135,535 draws, 1.64 M calls; RotWK 2.02 (`rotwk-quick`: menu,
load, loading screen, play) 1,741 presents, 253,059 draws, 2.47 M calls: the same hash at every 250th present and at
the end, the same guest instructions per phase, no stream frequency ever set (`freqMask` 0 throughout). Per draw (`backend-draw-bench.mjs
d3d9 300 100`, two alternated runs each): backend 5.45 / 5.48 us base, 5.42 / 5.65 us after; recorder 4.53 / 4.74,
4.41 / 4.85 (the machine's noise).

## Buffer contents into the ring by one WebAssembly copy (2026-12-25)

The bytes of the dynamic buffers travel in the command ring (docs/render-worker.md): shared memory to shared memory, which a
typed array copies one element at a time. The ring is a WebAssembly memory of its own now and `ringCopier` (`src/gfx/ring-copy.js`) a function
of a module that imports both (`memory.copy` from one to the other; Chrome 120 on; without it, the typed arrays as before):
Node 24, `set` / a loop over words / this: 256 bytes 144 / 99 / 18 ns, 1 KB 356 / 235 / 26, 16 KB 3 814 / 3 896 / 245.

In play it is worth less than that, the guest's bytes being seldom in the cache: BFME1 1.08, 25 s of a kept machine's play, both
at once: `bufDataRaw` 249 ms → 8, and 143 in the copy: −0.13 ms per frame, 0.7 % of the thread's work; frames the same. Kept
for its size. (`ORTHROS_RING_COPY=0`: startbench without it.)
